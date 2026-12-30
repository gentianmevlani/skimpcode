/**
 * Produces a finished demo from a raw take, in the page: the take plays once into a canvas that draws the camera, cursor,
 * click ripples, spotlight, frame, captions, shortcuts and webcam bubble (production.ts and edit.ts decide each one), while
 * the narration and SkimpCode's synthesised click and typing sounds are mixed into the same recording. Real time: a one-minute
 * take takes about a minute to produce. Cuts are skipped with the recorder paused, so they leave no gap.
 * Nothing leaves the page; the result is a Blob the owner can watch, then save.
 *
 * The editor's live preview draws with the same drawFrame, so what the owner sees before Export is what Export makes.
 */
import {
  cameraAt, cameraTrack, cursorWalker, layoutFor, ripplesAt, soundCues,
  type CameraFrame, type DemoSettings, type Layout, type SoundCue, type TakeEvent,
} from './production';
import { captionAt, initialEdit, keptSpans, outputDuration, toOutput, type DemoEdit } from './edit';
import { loadSoundBank, scheduleCues } from './sounds';

export interface Produced { readonly blob: Blob; readonly extension: 'mp4' | 'webm' | 'gif'; readonly width: number; readonly height: number }

export interface ProduceOptions {
  readonly take: Blob;
  readonly events: readonly TakeEvent[];
  /** Seconds, as measured while recording (a recorded WebM often reports no duration of its own). */
  readonly duration: number;
  readonly settings: DemoSettings;
  /** Trim, cuts, shots and captions; the whole take with its found shots when absent. */
  readonly edit?: DemoEdit;
  /** The webcam, recorded beside the take, and how many seconds after the take it started. */
  readonly camera?: { readonly blob: Blob; readonly offset: number } | null;
  readonly onProgress?: (fraction: number) => void;
  readonly signal?: AbortSignal;
}

const OUTPUT_TYPES: readonly [string, 'mp4' | 'webm'][] = [
  ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'mp4'],
  ['video/mp4', 'mp4'],
  ['video/webm;codecs=vp9,opus', 'webm'],
  ['video/webm', 'webm'],
];

export function outputType(supported: (type: string) => boolean = (t) => MediaRecorder.isTypeSupported(t)): { mime: string; extension: 'mp4' | 'webm' } {
  for (const [mime, extension] of OUTPUT_TYPES) if (supported(mime)) return { mime, extension };
  return { mime: '', extension: 'webm' };
}

/** Cancellation must cover media loading and playback setup as well as the render loop. */
function untilAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException('Producing was cancelled.', 'AbortError'));
    if (signal.aborted) { void work.catch(() => undefined); abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    work.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

/** Resolves once the element has its first frame. A MediaRecorder WebM has no duration until it has been seeked once to the end. */
export async function loadMedia(video: HTMLVideoElement): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    if (video.readyState >= 2) { resolve(); return; }
    video.onloadeddata = () => resolve();
    video.onerror = () => reject(new Error('The recording could not be read back.'));
  });
  if (Number.isFinite(video.duration)) return;
  await new Promise<void>((resolve) => {
    const done = () => { video.removeEventListener('durationchange', done); clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, 1500);
    video.addEventListener('durationchange', done);
    video.currentTime = 1e9;
  });
  await seekTo(video, 0);
}

export function seekTo(video: HTMLVideoElement, t: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - t) < 1e-3 && !video.seeking) { resolve(); return; }
    const done = () => { video.removeEventListener('seeked', done); clearTimeout(timer); resolve(); };
    const timer = setTimeout(done, 2000);
    video.addEventListener('seeked', done);
    video.currentTime = t;
  });
}

/** What every frame of one edit needs, worked out once. */
export interface Scene {
  readonly settings: DemoSettings;
  readonly edit: DemoEdit;
  readonly track: readonly CameraFrame[];
  readonly cursor: (t: number) => { x: number; y: number } | null;
  readonly cues: readonly SoundCue[];
  readonly events: readonly TakeEvent[];
}

export function prepareScene(events: readonly TakeEvent[], duration: number, settings: DemoSettings, edit: DemoEdit = initialEdit(events, duration)): Scene {
  const track = settings.zoomOnClick ? cameraTrack(events, edit.shots, duration, settings.zoomScale) : [];
  return { settings, edit, track, cursor: cursorWalker(events), cues: soundCues(events, settings), events };
}

/** Shortcuts still on screen at `t` (each shows for 1.4 s; the newest last, at most three). */
export function shortcutsAt(events: readonly TakeEvent[], t: number, life = 1.4): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (e.t > t) break;
    if (e.kind === 'key' && e.combo && t - e.t <= life) out.push(e.combo);
  }
  return out.slice(-3);
}

/** Draws source time `t` of the take onto `g` (sized to `layout`), with `cam` the webcam element when there is one. */
export function drawScene(g: CanvasRenderingContext2D, video: HTMLVideoElement, layout: Layout, scene: Scene, t: number, cam?: HTMLVideoElement | null): void {
  const s = scene.settings;
  drawFrame(g, video, layout, s, cameraAt(scene.track, t), scene.cursor(t), ripplesAt(scene.events, t), {
    caption: s.captions ? captionAt(scene.edit.captions, t)?.text ?? null : null,
    keys: s.showKeys ? shortcutsAt(scene.events, t) : [],
    camera: s.camera !== 'off' && cam && cam.readyState >= 2 ? cam : null,
  });
}

export async function produceDemo(o: ProduceOptions): Promise<Produced> {
  if (o.signal?.aborted) throw new DOMException('Producing was cancelled.', 'AbortError');
  const url = URL.createObjectURL(o.take);
  const camUrl = o.camera && o.settings.camera !== 'off' ? URL.createObjectURL(o.camera.blob) : null;
  const video = document.createElement('video');
  video.src = url;
  video.playsInline = true;
  video.preload = 'auto';
  const cam = camUrl ? document.createElement('video') : null;
  if (cam && camUrl) { cam.src = camUrl; cam.muted = true; cam.playsInline = true; cam.preload = 'auto'; }
  let audioCleanup: AudioContext | null = null;
  let outputStream: MediaStream | null = null;
  let outputRecorder: MediaRecorder | null = null;
  let cancelSounds = () => {};
  let stopDrawing = () => {};
  try {
    const audio = new AudioContext(); audioCleanup = audio;
    await untilAbort(loadMedia(video), o.signal);
    if (cam) await untilAbort(loadMedia(cam).catch(() => undefined), o.signal);
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh) throw new Error('The recording has no picture.');
    const layout = layoutFor(vw, vh, o.settings.frame, o.settings);
    const canvas = document.createElement('canvas');
    canvas.width = layout.width; canvas.height = layout.height;
    const g = canvas.getContext('2d', { alpha: false });
    if (!g) throw new Error('This Mac could not draw the video.');

    const edit = o.edit ?? initialEdit(o.events, o.duration);
    const scene = prepareScene(o.events, o.duration, o.settings, edit);
    const spans = keptSpans(edit);
    if (!spans.length) throw new Error('Nothing is left to export. Undo a cut or widen the trim.');
    const total = outputDuration(edit);
    const camOffset = o.camera?.offset ?? 0;
    const syncCam = (play: boolean) => {
      if (!cam) return;
      const want = video.currentTime - camOffset;
      if (want < 0 || (Number.isFinite(cam.duration) && want > cam.duration)) { cam.pause(); return; }
      if (Math.abs(cam.currentTime - want) > 0.15) cam.currentTime = want;
      if (play && cam.paused) void cam.play().catch(() => undefined);
      if (!play && !cam.paused) cam.pause();
    };

    // Narration (the take's own audio) and the sounds go into one stream; nothing plays out loud while producing.
    const mix = audio.createMediaStreamDestination();
    const takeAudio = audio.createMediaElementSource(video);
    takeAudio.connect(mix);
    const bank = scene.cues.length ? await loadSoundBank(audio) : null;
    const cuesFor = (span: { start: number; end: number }) => scene.cues.filter(c => c.t >= span.start && c.t < span.end);

    const stream = canvas.captureStream(60);
    outputStream = stream;
    for (const t of mix.stream.getAudioTracks()) stream.addTrack(t);
    const type = outputType();
    const recorder = new MediaRecorder(stream, { ...(type.mime ? { mimeType: type.mime } : {}), videoBitsPerSecond: 12_000_000 });
    outputRecorder = recorder;
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const finished = new Promise<void>((resolve) => { recorder.onstop = () => resolve(); });

    const draw = () => drawScene(g, video, layout, scene, Math.min(video.currentTime, o.duration), cam);
    let index = 0;
    await untilAbort(seekTo(video, spans[0]!.start), o.signal);
    syncCam(false);
    if (cam) await seekTo(cam, Math.max(0, video.currentTime - camOffset));
    draw();
    await untilAbort(audio.resume(), o.signal);
    recorder.start(1000);
    await untilAbort(video.play(), o.signal);
    syncCam(true);
    const startSounds = () => { cancelSounds(); cancelSounds = bank ? scheduleCues(audio, bank, cuesFor(spans[index]!), audio.currentTime - video.currentTime, mix) : () => {}; };
    startSounds();

    await untilAbort(new Promise<void>((resolve, reject) => {
      let stopped = false;
      let jumping = false;
      stopDrawing = () => { stopped = true; };
      const end = (err?: Error) => {
        if (stopped) return;
        stopped = true;
        cancelSounds();
        video.pause(); cam?.pause();
        if (err) reject(err); else resolve();
      };
      // Into the next kept part: the recorder pauses while the take seeks, so the cut leaves no frozen frames.
      const jump = async () => {
        jumping = true;
        recorder.pause(); video.pause(); cam?.pause(); cancelSounds();
        index++;
        await seekTo(video, spans[index]!.start);
        if (cam) await seekTo(cam, Math.max(0, video.currentTime - camOffset));
        if (stopped) return;
        draw();
        recorder.resume();
        try { await video.play(); } catch { end(new Error('The recording stopped playing.')); return; }
        syncCam(true);
        startSounds();
        jumping = false;
        tick();
      };
      video.onended = () => { if (jumping) return; draw(); if (index < spans.length - 1) void jump(); else end(); };
      video.onerror = () => end(new Error('The recording stopped playing.'));
      recorder.onerror = () => end(new Error('The produced video could not be recorded.'));
      const tick = () => {
        if (stopped || jumping) return;
        const span = spans[index]!;
        draw();
        syncCam(true);
        o.onProgress?.(Math.min(1, toOutput(edit, Math.min(video.currentTime, span.end)) / Math.max(0.001, total)));
        if (video.currentTime >= span.end - 1 / 120) {
          if (index < spans.length - 1) { void jump(); return; }
          end(); return;
        }
        // A take with no duration of its own ends by our clock.
        if (video.currentTime >= o.duration + 0.25) { end(); return; }
        if ('requestVideoFrameCallback' in video) video.requestVideoFrameCallback(tick); else requestAnimationFrame(tick);
      };
      tick();
    }), o.signal);
    recorder.stop();
    await untilAbort(finished, o.signal);
    o.onProgress?.(1);
    return { blob: new Blob(chunks, { type: type.mime.split(';')[0] || 'video/webm' }), extension: type.extension, width: layout.width, height: layout.height };
  } finally {
    stopDrawing(); cancelSounds();
    if (outputRecorder && outputRecorder.state !== 'inactive') outputRecorder.stop();
    for (const track of outputStream?.getTracks() ?? []) track.stop();
    for (const el of cam ? [video, cam] : [video]) {
      el.pause(); el.onloadeddata = null; el.onended = null; el.onerror = null;
      el.removeAttribute('src');
      el.load();
    }
    URL.revokeObjectURL(url);
    if (camUrl) URL.revokeObjectURL(camUrl);
    if (audioCleanup) void audioCleanup.close().catch(() => undefined);
  }
}

/** Wallpapers for the frame: gradient stops from top left to bottom right. */
export const BACKGROUNDS: Readonly<Record<DemoSettings['background'], readonly [string, string, string]>> = {
  aurora: ['#1b1440', '#3b1f7a', '#0f2a4a'],
  dusk: ['#3a1035', '#b8475f', '#f0a35e'],
  ocean: ['#04213a', '#0a5a7a', '#3fc1c9'],
  graphite: ['#16181d', '#2a2e36', '#3c414b'],
  paper: ['#f4efe6', '#e9e2d4', '#d9d0bf'],
};

export interface FrameExtras {
  readonly caption?: string | null;
  readonly keys?: readonly string[];
  readonly camera?: HTMLVideoElement | null;
}

export function drawFrame(
  g: CanvasRenderingContext2D, video: HTMLVideoElement, layout: Layout, settings: DemoSettings, cam: CameraFrame,
  pointer: { x: number; y: number } | null, ripples: readonly { x: number; y: number; progress: number }[], extras: FrameExtras = {},
): void {
  const { screen } = layout;
  const vw = video.videoWidth, vh = video.videoHeight;
  const sw = vw / cam.scale, sh = vh / cam.scale;
  const sx = cam.x * vw - sw / 2, sy = cam.y * vh - sh / 2;
  // A 0..1 point of the take → output pixels, through the camera.
  const at = (p: { x: number; y: number }) => ({ x: screen.x + ((p.x * vw - sx) / sw) * screen.width, y: screen.y + ((p.y * vh - sy) / sh) * screen.height });
  // Overlays grow with the zoom so a cursor reads the same size as the screen under it.
  const unit = (screen.height / 1080) * Math.sqrt(cam.scale);
  // Captions, shortcuts and the webcam keep one size whatever the zoom.
  const ui = Math.min(layout.width, layout.height) / 1080;

  if (settings.frame) {
    const stops = BACKGROUNDS[settings.background] ?? BACKGROUNDS.aurora;
    const bg = g.createLinearGradient(0, 0, layout.width, layout.height);
    bg.addColorStop(0, stops[0]); bg.addColorStop(0.55, stops[1]); bg.addColorStop(1, stops[2]);
    g.fillStyle = bg;
    g.fillRect(0, 0, layout.width, layout.height);
    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.45)';
    g.shadowBlur = Math.max(12, layout.radius * 3);
    g.shadowOffsetY = Math.max(4, layout.radius);
    g.fillStyle = '#000';
    roundRect(g, screen.x, screen.y, screen.width, screen.height, layout.radius);
    g.fill();
    g.restore();
  } else if (screen.width !== layout.width || screen.height !== layout.height) {
    g.fillStyle = '#000';
    g.fillRect(0, 0, layout.width, layout.height);
  }

  g.save();
  roundRect(g, screen.x, screen.y, screen.width, screen.height, layout.radius);
  g.clip();
  g.drawImage(video, sx, sy, sw, sh, screen.x, screen.y, screen.width, screen.height);

  const p = pointer ? at(pointer) : null;
  if (settings.spotlight && p) {
    const r = 220 * unit;
    const shade = g.createRadialGradient(p.x, p.y, r * 0.55, p.x, p.y, r * 1.35);
    shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
    shade.addColorStop(1, 'rgba(0, 0, 0, 0.55)');
    g.fillStyle = shade;
    g.fillRect(screen.x, screen.y, screen.width, screen.height);
  }

  if (settings.cursor !== 'system') {
    for (const r of ripples) {
      const c = at(r);
      g.beginPath();
      g.arc(c.x, c.y, (14 + 46 * easeOut(r.progress)) * unit, 0, Math.PI * 2);
      g.strokeStyle = `rgba(255, 255, 255, ${0.85 * (1 - r.progress)})`;
      g.lineWidth = 3 * unit;
      g.stroke();
    }
  }
  if (p && settings.cursor === 'halo') {
    g.beginPath();
    g.arc(p.x, p.y, 26 * unit, 0, Math.PI * 2);
    g.fillStyle = 'rgba(255, 214, 102, 0.28)';
    g.fill();
    g.strokeStyle = 'rgba(255, 214, 102, 0.75)';
    g.lineWidth = 2 * unit;
    g.stroke();
  }
  if (p && settings.cursor === 'large') drawArrow(g, p.x, p.y, 2.4 * unit);
  g.restore();

  if (extras.camera) drawCamera(g, extras.camera, layout, settings.camera, ui);
  if (extras.keys?.length) drawKeys(g, extras.keys, layout, ui, Boolean(extras.caption));
  if (extras.caption) drawCaption(g, extras.caption, layout, ui);
}

/** The webcam bubble, bottom right, cropped to a circle or a rounded square from the middle of the camera picture. */
function drawCamera(g: CanvasRenderingContext2D, cam: HTMLVideoElement, layout: Layout, shape: DemoSettings['camera'], ui: number): void {
  const cw = cam.videoWidth, ch = cam.videoHeight;
  if (!cw || !ch) return;
  const size = Math.round(260 * ui);
  const margin = Math.round(40 * ui);
  const x = layout.width - size - margin, y = layout.height - size - margin;
  const side = Math.min(cw, ch);
  g.save();
  g.shadowColor = 'rgba(0, 0, 0, 0.4)'; g.shadowBlur = 24 * ui; g.shadowOffsetY = 8 * ui;
  g.beginPath();
  if (shape === 'circle') g.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); else g.roundRect(x, y, size, size, 28 * ui);
  g.fillStyle = '#000'; g.fill();
  g.shadowColor = 'transparent';
  g.clip();
  // Mirrored, as people expect to see themselves.
  g.translate(x + size, y); g.scale(-1, 1);
  g.drawImage(cam, (cw - side) / 2, (ch - side) / 2, side, side, 0, 0, size, size);
  g.restore();
  g.save();
  g.beginPath();
  if (shape === 'circle') g.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); else g.roundRect(x, y, size, size, 28 * ui);
  g.lineWidth = 4 * ui; g.strokeStyle = 'rgba(255, 255, 255, 0.85)'; g.stroke();
  g.restore();
}

/** Keycaps for the shortcuts just pressed, centred low on the video, above the caption line when there is one. */
function drawKeys(g: CanvasRenderingContext2D, keys: readonly string[], layout: Layout, ui: number, aboveCaption: boolean): void {
  const font = Math.round(40 * ui);
  g.save();
  g.font = `600 ${font}px -apple-system, "SF Pro Display", system-ui, sans-serif`;
  g.textBaseline = 'middle'; g.textAlign = 'center';
  const padX = 22 * ui, h = 72 * ui, gap = 14 * ui;
  const widths = keys.map(k => g.measureText(k).width + padX * 2);
  const total = widths.reduce((a, b) => a + b, 0) + gap * (keys.length - 1);
  let x = (layout.width - total) / 2;
  const y = layout.height - (aboveCaption ? 230 : 120) * ui - h;
  keys.forEach((k, i) => {
    const w = widths[i]!;
    g.shadowColor = 'rgba(0, 0, 0, 0.35)'; g.shadowBlur = 18 * ui; g.shadowOffsetY = 6 * ui;
    g.fillStyle = 'rgba(18, 18, 22, 0.86)';
    g.beginPath(); g.roundRect(x, y, w, h, 16 * ui); g.fill();
    g.shadowColor = 'transparent';
    g.strokeStyle = 'rgba(255, 255, 255, 0.18)'; g.lineWidth = 2 * ui; g.stroke();
    g.fillStyle = i === keys.length - 1 ? '#fff' : 'rgba(255, 255, 255, 0.6)';
    g.fillText(k, x + w / 2, y + h / 2 + 1);
    x += w + gap;
  });
  g.restore();
}

/** One caption line (wrapped to two at most), white on a dark pill, near the bottom. */
function drawCaption(g: CanvasRenderingContext2D, text: string, layout: Layout, ui: number): void {
  const size = Math.round(46 * ui);
  g.save();
  g.font = `600 ${size}px -apple-system, "SF Pro Display", system-ui, sans-serif`;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const maxW = layout.width * 0.84;
  const lines = wrap(g, text, maxW).slice(0, 2);
  const lineH = size * 1.3, padX = 28 * ui, padY = 16 * ui;
  const w = Math.max(...lines.map(l => g.measureText(l).width)) + padX * 2;
  const h = lines.length * lineH + padY * 2;
  const x = (layout.width - w) / 2, y = layout.height - h - 64 * ui;
  g.fillStyle = 'rgba(0, 0, 0, 0.72)';
  g.beginPath(); g.roundRect(x, y, w, h, 18 * ui); g.fill();
  g.fillStyle = '#fff';
  lines.forEach((l, i) => g.fillText(l, layout.width / 2, y + padY + lineH * (i + 0.5)));
  g.restore();
}

function wrap(g: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && g.measureText(next).width > maxW) { lines.push(line); line = word; } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

/** A macOS-style arrow with its tip at (x, y), drawn over the recorded cursor. */
function drawArrow(g: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  g.save();
  g.translate(x, y);
  g.scale(s, s);
  g.beginPath();
  g.moveTo(0, 0); g.lineTo(0, 17); g.lineTo(4, 13); g.lineTo(7, 20); g.lineTo(10, 19); g.lineTo(7, 12); g.lineTo(12, 12);
  g.closePath();
  g.shadowColor = 'rgba(0, 0, 0, 0.35)'; g.shadowBlur = 3; g.shadowOffsetY = 1;
  g.fillStyle = '#111'; g.fill();
  g.shadowColor = 'transparent';
  g.lineWidth = 1.4; g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.stroke();
  g.restore();
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  if (r <= 0) { g.rect(x, y, w, h); return; }
  g.roundRect(x, y, w, h, r);
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;
