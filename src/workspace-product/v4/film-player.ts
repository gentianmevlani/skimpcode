/** Draws and plays the film. The preview and the export are the same player, so what is exported is what was seen. */
import { useSyncExternalStore } from 'react';
import {
  CLIP_MOVES, FILM_SHAPES, FONTS, LOOKS, clipAt, clipLen, eased, filmLength, placeAt, soundAt, transitionLen, type Clip, type CreativeEdit, type FilmShape, type Layer, type TransitionKind,
} from '../../../shared/film-edit';
import { islxDesktop, mediaUrl } from './desktop';

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
export const frameSize = (shape: FilmShape, short: number): readonly [number, number] => {
  const [w, h] = FILM_SHAPES[shape], by = short / Math.min(w, h);
  return [Math.round((w * by) / 2) * 2, Math.round((h * by) / 2) * 2];
};
export function clipCssFilter(c: Pick<Clip, 'filter' | 'adjust'>, px = 1): string {
  const { brightness = 100, contrast = 100, saturate = 100, warmth = 0, blur = 0 } = c.adjust ?? {};
  return [
    LOOKS.find((f) => f.id === c.filter)?.css, brightness !== 100 && `brightness(${brightness}%)`, contrast !== 100 && `contrast(${contrast}%)`,
    saturate !== 100 && `saturate(${saturate}%)`, warmth && `sepia(${warmth}%)`, blur && `blur(${blur * px}px)`,
  ].filter(Boolean).join(' ') || 'none';
}

/* ---------------- Painting ---------------- */

type G = CanvasRenderingContext2D;
interface Seen { readonly el: CanvasImageSource; readonly w: number; readonly h: number }
/** A layer on screen: its middle, size and turn, in parts of the frame. */
export interface Box { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly turn: number }

function paintClip(g: G, W: number, H: number, seen: Seen | null, clip: Clip, offset: number, background: string) {
  g.save();
  g.fillStyle = background; g.fillRect(0, 0, W, H);
  if (seen?.w && seen.h) {
    const along = offset / clipLen(clip), move = clip.move ?? CLIP_MOVES[0].id;
    let zoom = clip.zoom ?? 1, x = clip.x ?? 0, y = clip.y ?? 0;
    if (move === 'in') zoom *= 1 + 0.16 * along;
    else if (move === 'out') zoom *= 1.16 - 0.16 * along;
    else if (move !== 'none') {
      zoom *= 1.16;
      const to = (move === 'left' || move === 'up' ? 1 : -1) * (0.8 - 1.6 * along);
      if (move === 'left' || move === 'right') x = clamp(x + to, -1, 1); else y = clamp(y + to, -1, 1);
    }
    const by = (clip.fit === 'fill' ? Math.max : Math.min)(W / seen.w, H / seen.h) * zoom, w = seen.w * by, h = seen.h * by;
    if (clip.flip) { g.translate(W, 0); g.scale(-1, 1); }
    g.filter = clipCssFilter(clip, Math.min(W, H) / 720);
    g.drawImage(seen.el, ((W - w) / 2) * (1 + x), ((H - h) / 2) * (1 + y), w, h);
    g.filter = 'none';
  }
  if (clip.adjust?.vignette) {
    const shade = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.55);
    shade.addColorStop(0, 'rgba(0,0,0,0)'); shade.addColorStop(1, `rgba(0,0,0,${clip.adjust.vignette / 100})`);
    g.fillStyle = shade; g.fillRect(0, 0, W, H);
  }
  g.restore();
}

/** One clip turning into the next. `t`: 0 is all of `prev`, 1 all of `next`. */
function paintTransition(g: G, W: number, H: number, kind: TransitionKind, t: number, prev: CanvasImageSource, next: CanvasImageSource) {
  const by = eased('smooth', t);
  const middle = (turn: number, scale: number) => { g.translate(W / 2, H / 2); g.rotate(turn); g.scale(scale, scale); g.translate(-W / 2, -H / 2); };
  g.save();
  if (kind === 'dip' || kind === 'flash') {
    g.fillStyle = kind === 'dip' ? '#000' : '#fff'; g.fillRect(0, 0, W, H);
    g.globalAlpha = Math.abs(by * 2 - 1);
    g.drawImage(by < 0.5 ? prev : next, 0, 0);
  } else if (kind.startsWith('slide')) {
    const [dx, dy] = { 'slide-left': [-1, 0], 'slide-right': [1, 0], 'slide-up': [0, -1], 'slide-down': [0, 1] }[kind as 'slide-left'] as [number, number];
    g.drawImage(prev, dx * W * by, dy * H * by);
    g.drawImage(next, dx * W * (by - 1), dy * H * (by - 1));
  } else {
    g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
    if (kind === 'blur') g.filter = `blur(${(1 - Math.abs(by * 2 - 1)) * Math.min(W, H) * 0.03}px)`;
    if (kind === 'spin') middle(by * 0.9, 1 + by * 0.7);
    g.drawImage(prev, 0, 0);
    if (kind === 'spin') { g.setTransform(1, 0, 0, 1, 0, 0); middle((by - 1) * 0.9, 1.7 - by * 0.7); }
    if (kind === 'zoom') middle(0, 1.22 - 0.22 * by);
    if (kind === 'wipe' || kind === 'circle') {
      g.beginPath();
      if (kind === 'wipe') g.rect(0, 0, W * by, H); else g.arc(W / 2, H / 2, (Math.hypot(W, H) / 2) * by, 0, 7);
      g.clip();
    } else g.globalAlpha = by;
    g.drawImage(next, 0, 0);
  }
  g.restore();
}

const fontOf = (l: Layer, px: number) => `${l.italic ? 'italic ' : ''}${l.bold ? 700 : 400} ${px}px ${(FONTS.find((f) => f.id === l.font) ?? FONTS[0]).css}`;
const GAP = 1.18;
function linesOf(g: G, l: Layer, widest: number): string[] {
  const text = l.caps ? (l.text ?? '').toUpperCase() : l.text ?? '';
  return text.split('\n').flatMap((para) => {
    const lines = [''];
    for (const word of para.split(' ')) {
      const longer = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
      if (lines.at(-1) && g.measureText(longer).width > widest) lines.push(word); else lines[lines.length - 1] = longer;
    }
    return lines;
  });
}
/** How a layer comes or goes. `p`: 0 is away, 1 is there. */
function arriving(kind: Layer['in'], p: number, W: number, H: number) {
  const by = eased('out', p), away = 1 - by;
  switch (kind) {
    case 'fade': return { alpha: p };
    case 'rise': return { alpha: by, y: away * H * 0.09 };
    case 'drop': return { alpha: by, y: -away * H * 0.09 };
    case 'left': return { alpha: by, x: -away * W * 0.12 };
    case 'right': return { alpha: by, x: away * W * 0.12 };
    case 'pop': return { alpha: Math.min(1, p * 3), scale: Math.max(0.01, eased('spring', p)) };
    case 'zoom': return { alpha: by, scale: 1 + away * 0.6 };
    case 'blur': return { alpha: by, blur: away * 0.03 };
    case 'spin': return { alpha: by, scale: Math.max(0.01, by), turn: away * -180 };
    case 'wipe': return { cut: by };
    case 'type': case 'words': case 'letters': return { say: { kind, p } };
    default: return {};
  }
}
interface Pose { readonly alpha?: number; readonly x?: number; readonly y?: number; readonly scale?: number; readonly turn?: number; readonly blur?: number; readonly cut?: number; readonly say?: { readonly kind: 'type' | 'words' | 'letters'; readonly p: number } }

/** Draws a layer some seconds after it starts, and says where it is. Its box is where it rests, not where its arrival has it. */
export function paintLayer(g: G, W: number, H: number, l: Layer, t: number, seen: Seen | null): Box {
  const short = Math.min(W, H), at = placeAt(l, t);
  const px = (l.size ?? 0.1) * short, pad = l.backing ? px * 0.34 : 0;
  g.save();
  let lines: string[] = [], widths: number[] = [], w = (l.w ?? 0.3) * W, h = (l.h ?? 0.3) * H;
  if (l.kind === 'text') {
    g.font = fontOf(l, px);
    lines = linesOf(g, l, W * 0.92);
    widths = lines.map((line) => g.measureText(line).width);
    w = Math.max(px * 0.4, ...widths) + pad * 2; h = lines.length * px * GAP + pad * 1.2;
  } else if (l.kind !== 'shape') h = seen?.w ? (w * seen.h) / seen.w : w * 0.5625;
  // Words sit by the side they line up on.
  const side = l.kind !== 'text' ? 0 : l.align === 'left' ? 0.5 : l.align === 'right' ? -0.5 : 0;
  const cx = at.x * W + side * w * at.scale * Math.cos((at.turn * Math.PI) / 180), cy = at.y * H + side * w * at.scale * Math.sin((at.turn * Math.PI) / 180);
  const box: Box = { x: cx / W, y: cy / H, w: (w * at.scale) / W, h: (h * at.scale) / H, turn: at.turn };

  const inFor = l.inFor ?? 0.6, outFor = l.outFor ?? 0.5, left = l.seconds - t;
  const come: Pose = t < inFor ? arriving(l.in, clamp(t / inFor, 0, 1), W, H) : {}, go: Pose = left < outFor ? arriving(l.out, clamp(left / outFor, 0, 1), W, H) : {};
  const wave = (every: number) => Math.sin((t / every) * Math.PI * 2);
  const loop: Pose = l.loop === 'float' ? { y: wave(3) * H * 0.014 } : l.loop === 'pulse' ? { scale: 1 + wave(1.2) * 0.045 } : l.loop === 'shake' ? { x: wave(0.11) * W * 0.003, turn: wave(0.17) * 1.4 } : l.loop === 'spin' ? { turn: t * 90 } : {};
  const all = [come, go, loop], sum = (k: 'x' | 'y' | 'turn' | 'blur') => all.reduce((n, p) => n + (p[k] ?? 0), 0), times = (k: 'alpha' | 'scale') => all.reduce((n, p) => n * (p[k] ?? 1), 1);
  g.globalAlpha = clamp(at.opacity * times('alpha'), 0, 1);
  if (l.blend && l.blend !== 'normal') g.globalCompositeOperation = l.blend;
  if (sum('blur')) g.filter = `blur(${sum('blur') * short}px)`;
  g.translate(cx + sum('x'), cy + sum('y'));
  g.rotate(((at.turn + sum('turn')) * Math.PI) / 180);
  g.scale(at.scale * times('scale'), at.scale * times('scale'));
  const cut = Math.min(come.cut ?? 1, go.cut ?? 1);
  if (cut < 1) { g.beginPath(); g.rect(-w / 2 - px, -h / 2 - px, (w + px * 2) * cut, h + px * 2); g.clip(); }

  if (l.kind === 'shape') {
    g.fillStyle = g.strokeStyle = l.color ?? '#ffffff';
    g.beginPath();
    if (l.shape === 'circle') g.ellipse(0, 0, w / 2, h / 2, 0, 0, 7);
    else if (l.shape === 'ring') { g.lineWidth = Math.min(w, h) * 0.08; g.ellipse(0, 0, Math.max(1, w / 2 - g.lineWidth / 2), Math.max(1, h / 2 - g.lineWidth / 2), 0, 0, 7); }
    else g.roundRect(-w / 2, -h / 2, w, h, Math.min(w, h) * (l.round ?? (l.shape === 'round' ? 0.28 : 0)));
    if (l.shape === 'ring') g.stroke(); else g.fill();
  } else if (l.kind === 'text') {
    if (l.backing) { g.fillStyle = l.backing; g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, px * 0.2); g.fill(); }
    g.textBaseline = 'middle';
    g.fillStyle = l.color ?? '#ffffff';
    if (l.outline) { g.strokeStyle = '#000000'; g.lineWidth = px * 0.14; g.lineJoin = 'round'; }
    if (l.shadow) { g.shadowColor = 'rgba(0,0,0,.6)'; g.shadowBlur = px * 0.22 * at.scale; g.shadowOffsetY = px * 0.05 * at.scale; }
    const put = (s: string, x: number, y: number) => { if (l.outline) g.strokeText(s, x, y); g.fillText(s, x, y); };
    const said = go.say ?? come.say, parts = lines.map((line) => (said?.kind === 'words' ? line.split(/(?<= )/) : [...line]));
    const count = parts.reduce((n, p) => n + p.length, 0), alpha = g.globalAlpha;
    let i = 0;
    lines.forEach((line, n) => {
      const x = l.align === 'left' ? -w / 2 + pad : l.align === 'right' ? w / 2 - pad - widths[n]! : -widths[n]! / 2, y = (n - (lines.length - 1) / 2) * px * GAP;
      if (!said) { put(line, x, y); return; }
      if (said.kind === 'type') { put(line.slice(0, clamp(Math.round(said.p * count) - i, 0, line.length)), x, y); i += line.length; return; }
      let before = '';
      for (const part of parts[n]!) {
        // Each part takes a third of the time to arrive, one after another.
        const q = eased('out', clamp((said.p * 1.34 - (i / count)) / 0.34, 0, 1));
        g.globalAlpha = alpha * q;
        if (q > 0) put(part, x + g.measureText(before).width, y + (1 - q) * px * 0.45);
        before += part; i += 1;
      }
    });
  } else if (seen?.w) {
    if (l.round) { g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, Math.min(w, h) * l.round); g.clip(); }
    g.drawImage(seen.el, -w / 2, -h / 2, w, h);
  }
  g.restore();
  return box;
}

/* ---------------- Playing ---------------- */

type Kind = 'video' | 'image' | 'audio';
interface Media { readonly kind: Kind; readonly path: string; readonly el: HTMLVideoElement | HTMLAudioElement | HTMLImageElement; gain?: GainNode; broken?: boolean }
interface Want { readonly kind: Kind; readonly path: string; readonly from?: number; readonly speed?: number; readonly volume?: number; /** On screen or heard at this moment, not only loaded for soon. */ readonly now: boolean; readonly held?: boolean }
const SOON = 2.5;

export class FilmPlayer {
  private edit: CreativeEdit | null = null;
  private media = new Map<string, Media>();
  private canvas: HTMLCanvasElement | null = null;
  private buffers: readonly HTMLCanvasElement[] = [];
  private audio: AudioContext | null = null;
  private out: MediaStreamAudioDestinationNode | null = null;
  private listeners = new Set<() => void>();
  private frame = 0;
  private last = 0;
  time = 0;
  playing = false;
  /** Waiting for a file to load. */
  stalled = false;
  loop = false;
  boxes = new Map<string, Box>();
  /** Counts the pictures drawn, for what lies over them. */
  drawn = 0;
  private held: string | null = null;
  /** The layer being worked on. While the film stands still it shows as it is once it has arrived, or a new title would be invisible. */
  hold(id: string | null) { this.held = id; this.draw(); this.tell(); }

  constructor(private readonly root: string, private readonly recording = false) {}

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private tell() { for (const fn of this.listeners) fn(); }

  show(canvas: HTMLCanvasElement | null) { this.canvas = canvas; this.draw(); }
  load(edit: CreativeEdit) {
    this.edit = edit;
    const length = filmLength(edit);
    if (this.time > length) this.time = length;
    if (this.playing && !length) this.pause();
    // The words are drawn on a canvas, which does not wait for a font.
    for (const f of new Set(edit.layers.map((l) => l.font))) { const css = FONTS.find((x) => x.id === f)?.css; if (css) void document.fonts?.load(`700 20px ${css}`).then(() => this.draw(), () => undefined); }
    if (!this.playing) this.sync();
    this.draw();
    this.tell();
  }
  seek(t: number) {
    this.time = clamp(t, 0, this.edit ? filmLength(this.edit) : 0);
    if (!this.playing) this.sync();
    this.draw();
    this.tell();
  }
  play() {
    if (this.playing || !this.edit || !filmLength(this.edit)) return;
    if (this.time >= filmLength(this.edit) - 0.03) this.time = 0;
    this.sound();
    this.playing = true; this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
    this.tell();
  }
  pause() {
    if (!this.playing) return;
    this.playing = this.stalled = false;
    cancelAnimationFrame(this.frame);
    this.sync(); this.draw(); this.tell();
  }
  close() {
    cancelAnimationFrame(this.frame);
    this.playing = false;
    for (const key of [...this.media.keys()]) this.drop(key);
    void this.audio?.close().catch(() => undefined);
    this.audio = this.out = null;
  }
  /** The sound of the film, for a recorder. */
  sound(): MediaStream | null {
    if (!this.audio && typeof AudioContext !== 'undefined') {
      this.audio = new AudioContext();
      if (this.recording) this.out = this.audio.createMediaStreamDestination();
    }
    void this.audio?.resume().catch(() => undefined);
    return this.out?.stream ?? null;
  }
  /** A file the film needs that cannot be opened. */
  get broken(): string | null { return [...this.media.values()].find((m) => m.broken)?.path ?? null; }
  /** Everything on screen now is loaded and at its place. */
  get ready(): boolean {
    return [...this.wanted(this.time)].every(([key, w]) => {
      const m = this.media.get(key);
      return !w.now || (m && (m.broken || (m.el instanceof HTMLImageElement ? m.el.complete : m.el.readyState >= 2 && !m.el.seeking)));
    });
  }

  private wanted(t: number): Map<string, Want> {
    const e = this.edit!, want = new Map<string, Want>(), off = (row: string) => Boolean(e.rows?.[row]?.off);
    const here = clipAt(e.clips, t);
    const clip = (c: Clip | undefined, from: number, more: Partial<Want>) => { if (c) want.set(`clip:${c.id}`, { kind: c.kind, path: c.path, from, speed: c.speed ?? 1, volume: c.muted || off('film') ? 0 : c.volume ?? 1, now: true, ...more }); };
    if (here) {
      const next = e.clips[here.index + 1];
      if (clipLen(here.clip) - here.offset < SOON) clip(next, next?.start ?? 0, { now: false });
      const prev = e.clips[here.index - 1];
      if (prev && here.offset < transitionLen(here.clip)) clip(prev, prev.end - 0.05, { held: true });
      clip(here.clip, here.clip.start + here.offset * (here.clip.speed ?? 1), {});
    }
    for (const l of e.layers) {
      if (!l.path || off(`L${l.row}`) || t < l.at - SOON || t >= l.at + l.seconds) continue;
      const now = t >= l.at;
      want.set(`layer:${l.id}`, { kind: l.kind === 'video' ? 'video' : 'image', path: l.path, from: (l.start ?? 0) + Math.max(0, t - l.at), volume: l.volume ?? 0, now });
    }
    const length = filmLength(e);
    for (const s of e.sounds) {
      const playing = off(`S${s.row}`) ? null : soundAt(s, t, length);
      if (playing) want.set(`sound:${s.id}`, { kind: 'audio', path: s.path, from: playing.from, volume: playing.volume, now: true });
      else if (t < s.at && t >= s.at - SOON) want.set(`sound:${s.id}`, { kind: 'audio', path: s.path, from: s.start, now: false });
    }
    return want;
  }
  private open(key: string, w: Want): Media {
    const old = this.media.get(key);
    if (old?.path === w.path && old.kind === w.kind) return old;
    if (old) this.drop(key);
    const el = w.kind === 'image' ? new Image() : document.createElement(w.kind);
    const m: Media = { kind: w.kind, path: w.path, el };
    // Shown again as soon as there is something new to show.
    const redraw = () => { if (this.media.get(key) !== m || this.playing) return; this.sync(); this.draw(); this.tell(); };
    el.crossOrigin = 'anonymous';
    el.addEventListener('error', () => { if (this.media.get(key) !== m) return; m.broken = true; redraw(); });
    if (el instanceof HTMLImageElement) el.addEventListener('load', redraw);
    else {
      el.preload = 'auto';
      if (el instanceof HTMLVideoElement) el.playsInline = true;
      for (const event of ['loadeddata', 'seeked'] as const) el.addEventListener(event, redraw);
    }
    el.src = mediaUrl(this.root, w.path);
    this.media.set(key, m);
    return m;
  }
  private drop(key: string) {
    const m = this.media.get(key);
    this.media.delete(key);
    if (!m) return;
    if (m.el instanceof HTMLMediaElement) { m.el.pause(); m.el.removeAttribute('src'); m.el.load(); }
    m.gain?.disconnect();
  }

  /** Brings every file to where the film is. */
  private sync() {
    if (!this.edit) return;
    const want = this.wanted(this.time), run = this.playing && !this.stalled;
    for (const [key, w] of want) {
      const m = this.open(key, w), el = m.el;
      if (!(el instanceof HTMLMediaElement) || m.broken) continue;
      if (this.audio && !m.gain) {
        m.gain = this.audio.createGain();
        this.audio.createMediaElementSource(el).connect(m.gain).connect(this.out ?? this.audio.destination);
      }
      if (m.gain) m.gain.gain.value = w.volume ?? 0;
      if (el.readyState < 1) continue;
      if (el.playbackRate !== (w.speed ?? 1)) el.playbackRate = w.speed ?? 1;
      const apart = Math.abs(el.currentTime - w.from!);
      if (run && w.now && !w.held) {
        if (el.paused) { if (apart > 0.06) el.currentTime = w.from!; void el.play().catch(() => undefined); }
        // A clip tells the time itself; what lies over it and under it keeps up.
        else if (apart > 0.25 && !el.seeking && !key.startsWith('clip:')) el.currentTime = w.from!;
      } else {
        if (!el.paused) el.pause();
        if (apart > 0.02 && !el.seeking) el.currentTime = w.from!;
      }
    }
    for (const [key, m] of this.media) if (!want.has(key)) { if (m.el instanceof HTMLMediaElement && !m.el.paused) m.el.pause(); if (this.media.size > 14) this.drop(key); }
  }

  private tick = (now: number) => {
    if (!this.playing || !this.edit) return;
    const passed = Math.min(0.25, (now - this.last) / 1000), here = clipAt(this.edit.clips, this.time), length = filmLength(this.edit);
    this.last = now;
    const m = here && this.media.get(`clip:${here.clip.id}`), v = m?.el;
    const waiting = Boolean(here && (!m || (!m.broken && (v instanceof HTMLImageElement ? !v.complete : (v as HTMLMediaElement).readyState < 3 && !(v as HTMLMediaElement).ended))));
    if (waiting !== this.stalled) { this.stalled = waiting; this.tell(); }
    if (!waiting) {
      if (here && v instanceof HTMLVideoElement && !m!.broken) {
        const { clip, begin } = here, at = begin + (v.currentTime - clip.start) / (clip.speed ?? 1);
        // The clip after it starts from here, so the last frame counts as the end.
        if (!v.paused && !v.seeking) this.time = v.ended || v.currentTime >= clip.end - 0.02 ? begin + clipLen(clip) + 0.0011 : Math.max(this.time, at);
      } else this.time += passed;
    }
    if (this.time >= length) {
      if (!this.loop || this.recording) { this.time = length; this.pause(); return; }
      this.time = 0;
    }
    this.sync(); this.draw(); this.tell();
    this.frame = requestAnimationFrame(this.tick);
  };

  private seen(key: string): Seen | null {
    const el = this.media.get(key)?.el;
    if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth ? { el, w: el.naturalWidth, h: el.naturalHeight } : null;
    return el instanceof HTMLVideoElement && el.readyState >= 2 ? { el, w: el.videoWidth, h: el.videoHeight } : null;
  }
  draw() {
    const e = this.edit, canvas = this.canvas, g = canvas?.getContext('2d');
    if (!e || !canvas || !g) return;
    const { width: W, height: H } = canvas, background = e.background ?? '#000000', t = this.time;
    const here = e.rows?.film?.off ? null : clipAt(e.clips, t);
    const prev = here ? e.clips[here.index - 1] : undefined, turning = here ? transitionLen(here.clip) : 0;
    const key = here ? `clip:${here.clip.id}` : '', now = here && this.seen(key);
    // Until the next picture is there, the last one stays: better than a black blink.
    if (here && !now && !this.media.get(key)?.broken && this.playing) return;
    if (!here) { g.fillStyle = background; g.fillRect(0, 0, W, H); }
    else if (prev && here.offset < turning) {
      if (this.buffers[0]?.width !== W || this.buffers[0].height !== H) this.buffers = [0, 1].map(() => Object.assign(document.createElement('canvas'), { width: W, height: H }));
      const [a, b] = this.buffers as [HTMLCanvasElement, HTMLCanvasElement];
      paintClip(a.getContext('2d')!, W, H, this.seen(`clip:${prev.id}`), prev, clipLen(prev), background);
      paintClip(b.getContext('2d')!, W, H, now, here.clip, here.offset, background);
      paintTransition(g, W, H, here.clip.transition!, here.offset / turning, a, b);
    } else paintClip(g, W, H, now, here.clip, here.offset, background);
    this.boxes = new Map();
    this.drawn += 1;
    const captions = e.layers.filter((l) => l.caption && t >= l.at - 0.0005 && t < l.at + l.seconds);
    const held = this.held ? e.layers.find((l) => l.id === this.held) : undefined;
    for (const l of [...e.layers].sort((a, b) => a.row - b.row)) {
      if (t < l.at - 0.0005 || t >= l.at + l.seconds || e.rows?.[`L${l.row}`]?.off) continue;
      // Two captions at once cannot be read: the one that began last stays.
      if (l.caption && captions.some((o) => o !== l && o.row === l.row && (o.at > l.at || (o.at === l.at && captions.indexOf(o) > captions.indexOf(l))))) continue;
      const still = !this.playing && held && (l === held || (l.group && l.group === held.group));
      this.boxes.set(l.id, paintLayer(g, W, H, still ? { ...l, in: undefined, out: undefined } : l, Math.max(0, t - l.at), l.path ? this.seen(`layer:${l.id}`) : null));
    }
  }
}
/** The playhead, for the few parts of the page that move with it. */
export const useFilmTime = (p: FilmPlayer) => useSyncExternalStore(p.subscribe, () => p.time);
/** Again after every picture, also when the film stands still and something in it moved. */
export const useFilmDrawn = (p: FilmPlayer) => useSyncExternalStore(p.subscribe, () => p.drawn);
export const useFilmPlaying = (p: FilmPlayer) => useSyncExternalStore(p.subscribe, () => p.playing);
export const useFilmStalled = (p: FilmPlayer) => useSyncExternalStore(p.subscribe, () => p.playing && p.stalled);

/* ---------------- One picture of a file ---------------- */

/** A picture or a moment of a video, at its own size or no wider than `wide`. */
export async function frameOf(root: string, file: { readonly path: string; readonly kind: 'video' | 'image' }, at: number, wide = Infinity): Promise<HTMLCanvasElement> {
  const el = file.kind === 'image' ? new Image() : document.createElement('video');
  const when = (event: string) => new Promise<void>((done, fail) => {
    const timer = setTimeout(() => fail(new Error('That clip took too long to open.')), 15_000);
    el.addEventListener(event, () => { clearTimeout(timer); done(); }, { once: true });
    el.addEventListener('error', () => { clearTimeout(timer); fail(new Error('Could not open that clip.')); }, { once: true });
  });
  try {
    el.crossOrigin = 'anonymous';
    const open = when(el instanceof HTMLVideoElement ? 'loadeddata' : 'load');
    if (el instanceof HTMLVideoElement) { el.muted = true; el.preload = 'auto'; }
    el.src = mediaUrl(root, file.path);
    await open;
    if (el instanceof HTMLVideoElement) { const there = when('seeked'); el.currentTime = Math.max(0, at); await there; }
    const [w, h] = el instanceof HTMLVideoElement ? [el.videoWidth, el.videoHeight] : [el.naturalWidth, el.naturalHeight];
    const by = Math.min(1, wide / w), canvas = document.createElement('canvas');
    canvas.width = Math.round(w * by); canvas.height = Math.round(h * by);
    canvas.getContext('2d')!.drawImage(el, 0, 0, canvas.width, canvas.height);
    return canvas;
  } finally { if (el instanceof HTMLVideoElement) { el.removeAttribute('src'); el.load(); } }
}
export async function savePicture(root: string, canvas: HTMLCanvasElement): Promise<string> {
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new Error('Could not read that picture.');
  return islxDesktop()!.creativeSaveFile!(root, 'attachments', `frame-${Date.now()}.png`, new Uint8Array(await blob.arrayBuffer()));
}
/** One numbered frame of each clip, for an agent to see the film by. */
export async function contactSheet(root: string, clips: readonly Clip[]): Promise<string | undefined> {
  const some = clips.slice(0, 16), W = 320, H = 180, across = Math.min(4, some.length);
  if (!some.length) return undefined;
  const sheet = document.createElement('canvas'), g = sheet.getContext('2d')!;
  sheet.width = W * across; sheet.height = H * Math.ceil(some.length / across);
  for (const [i, c] of some.entries()) {
    const x = (i % across) * W, y = Math.floor(i / across) * H;
    const seen = await frameOf(root, c, (c.start + c.end) / 2, W).catch(() => null);
    if (seen) { const by = Math.min(W / seen.width, H / seen.height); g.drawImage(seen, x + (W - seen.width * by) / 2, y + (H - seen.height * by) / 2, seen.width * by, seen.height * by); }
    g.fillStyle = '#000'; g.fillRect(x, y, 34, 26); g.fillStyle = '#fff'; g.font = '700 18px sans-serif'; g.fillText(String(i + 1), x + 7, y + 20);
  }
  return sheet.toDataURL('image/jpeg', 0.75);
}

/* ---------------- Export ---------------- */

/** A film with no shape of its own takes the first clip's, so upright shots are not boxed in black. */
export async function shapeOfFile(root: string, clip: Pick<Clip, 'path' | 'kind'> | undefined): Promise<FilmShape> {
  if (!clip) return '16:9';
  const [w, h] = await new Promise<[number, number]>((done) => {
    const src = mediaUrl(root, clip.path);
    if (clip.kind === 'image') { const img = new Image(); img.onload = () => done([img.naturalWidth, img.naturalHeight]); img.onerror = () => done([16, 9]); img.src = src; return; }
    const v = document.createElement('video'); v.onloadedmetadata = () => done([v.videoWidth, v.videoHeight]); v.onerror = () => done([16, 9]); v.preload = 'metadata'; v.src = src;
  });
  const shape = w / (h || 1);
  return shape < 0.8 ? '9:16' : shape < 1.25 ? '1:1' : '16:9';
}
/** MP4 plays everywhere; WebM is for a browser engine that cannot write it. */
export const exportFormat = () => {
  const mp4 = ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.640028,mp4a.40.2'].find((t) => MediaRecorder.isTypeSupported(t));
  return mp4 ? { type: mp4, ext: 'mp4', label: 'MP4' } : { type: 'video/webm;codecs=vp9,opus', ext: 'webm', label: 'WebM' };
};
/** Plays the film once into a recorder. ponytail: takes as long as the film; write frames with WebCodecs and a muxer if long films need to go faster. */
export async function renderFilm(root: string, edit: CreativeEdit, shape: FilmShape, short: number, progress: (p: number) => void, stop: AbortSignal): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = frameSize(shape, short);
  const player = new FilmPlayer(root, true), length = filmLength(edit);
  try {
    player.show(canvas); player.load(edit);
    const waited = performance.now();
    while (!player.ready) {
      if (stop.aborted) throw new Error('Stopped.');
      if (performance.now() - waited > 20_000) throw new Error('The first clip took too long to open.');
      await new Promise((r) => setTimeout(r, 40));
    }
    if (player.broken) throw new Error(`Could not open ${player.broken}.`);
    player.draw();
    const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...(player.sound()?.getAudioTracks() ?? [])]);
    const { type } = exportFormat(), chunks: Blob[] = [];
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: { 720: 8e6, 1080: 16e6, 2160: 45e6 }[short] ?? 16e6 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    let away = false;
    // A window that is out of sight draws nothing: the film waits for it.
    const look = () => {
      if (document.hidden && player.playing) { away = true; player.pause(); if (rec.state === 'recording') rec.pause(); }
      else if (!document.hidden && away) { away = false; if (rec.state === 'paused') rec.resume(); player.play(); }
    };
    document.addEventListener('visibilitychange', look);
    await new Promise<void>((done, fail) => {
      const end = (why?: string) => { rec.onstop = () => (why ? fail(new Error(why)) : done()); player.pause(); if (rec.state === 'inactive') { if (why) fail(new Error(why)); else done(); } else rec.stop(); };
      rec.onerror = () => end('The recorder stopped.');
      stop.addEventListener('abort', () => end('Stopped.'), { once: true });
      player.subscribe(() => {
        if (rec.state === 'inactive' || away) return;
        if (player.broken) { end(`Could not open ${player.broken}.`); return; }
        // Waiting for a file is not part of the film.
        if (player.stalled && rec.state === 'recording') rec.pause();
        else if (!player.stalled && rec.state === 'paused') rec.resume();
        progress(Math.min(1, player.time / length));
        if (!player.playing) end();
      });
      rec.start(500);
      player.play();
    }).finally(() => document.removeEventListener('visibilitychange', look));
    return new Uint8Array(await new Blob(chunks, { type }).arrayBuffer());
  } finally { player.close(); }
}
