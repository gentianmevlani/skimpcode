/**
 * How SkimpCode produces a demo from a raw take and its input log. Pure: no DOM, no clock. render.ts draws what this decides.
 *
 * Camera: clicks that come close together form one shot. The camera eases in a little before the first click, follows the
 * cursor while the shot lasts (typing right after a click holds it), and eases back out to the whole screen. Motion is a
 * critically damped spring integrated at a fixed step, so the same take always produces the same video.
 */
import type { DemoEvent, KeySound } from '../../../../shared/demo-recorder';

export type CursorStyle = 'system' | 'halo' | 'large';
/** The shape of the finished video: the take's own, widescreen, vertical (phones) or square. */
export type DemoAspect = 'source' | 'wide' | 'tall' | 'square';
/** The wallpaper behind the framed screen. */
export type DemoBackground = 'aurora' | 'dusk' | 'ocean' | 'graphite' | 'paper';
/** The webcam bubble: none, a circle in a corner, or a rounded square in a corner. */
export type DemoCamera = 'off' | 'circle' | 'square';

export interface DemoSettings {
  readonly zoomOnClick: boolean;
  /** How far a click shot zooms in (1.2 to 3). */
  readonly zoomScale: number;
  readonly clickSounds: boolean;
  readonly typingSounds: boolean;
  /** Dim everything but a soft circle around the cursor. */
  readonly spotlight: boolean;
  /** 'system': the cursor as it was recorded. 'halo': a ring under it, a ripple on each click. 'large': a big cursor drawn over it. */
  readonly cursor: CursorStyle;
  /** Wallpaper, padding, rounded corners and a shadow around the screen. */
  readonly frame: boolean;
  /** Record the microphone as narration. */
  readonly narration: boolean;
  readonly aspect: DemoAspect;
  readonly background: DemoBackground;
  /** Space around the framed screen, as a share of the shorter side (0 to 0.15). */
  readonly padding: number;
  /** Corner rounding of the framed screen, as a share of the padding-free size (0 to 0.05). */
  readonly corners: number;
  /** Burn the narration's captions into the video. */
  readonly captions: boolean;
  /** Record the webcam and show it as a bubble. Off unless the owner turns it on before the take. */
  readonly camera: DemoCamera;
  /** Show keyboard shortcuts (⌘C, ⌥⇧K) on screen. Plain typing is never shown or recorded. */
  readonly showKeys: boolean;
}

export const DEFAULT_DEMO_SETTINGS: DemoSettings = {
  zoomOnClick: true, zoomScale: 1.8, clickSounds: true, typingSounds: true, spotlight: false, cursor: 'halo', frame: true, narration: false,
  aspect: 'source', background: 'aurora', padding: 0.06, corners: 0.012, captions: false, camera: 'off', showKeys: false,
};

/** An instruction that asks SkimpCode to shoot a demo ("record a demo video", "shoot a walkthrough", "screen record this"). */
export function isDemoRequest(text: string): boolean {
  const t = text.toLowerCase().replace(/\s+/g, ' ').trim();
  if (/\bscreen ?(record|recording|cast)\b/.test(t)) return true;
  if (/\b(start|begin) (a |the )?recording\b/.test(t)) return true;
  return /\b(shoot|record|film|make|create|capture|produce|cut)\b.*\b(demo|walkthrough|walk-through|screencast|product video|tutorial video|video demo)\b/.test(t);
}

/** An event with `t` in seconds from the start of the take. */
export type TakeEvent =
  | { readonly kind: 'move'; readonly t: number; readonly x: number; readonly y: number }
  | { readonly kind: 'click'; readonly t: number; readonly x: number; readonly y: number; readonly button: 'left' | 'right' }
  | { readonly kind: 'key'; readonly t: number; readonly sound: KeySound; readonly combo?: string };

/** Main's epoch-stamped log, on the take's own timeline (seconds after the recorder started), sorted, inside the take. */
export function onTakeTimeline(events: readonly DemoEvent[], startedAt: number, duration: number): TakeEvent[] {
  const out: TakeEvent[] = [];
  for (const e of events) {
    const t = (e.t - startedAt) / 1000;
    if (!(t >= 0 && t <= duration)) continue;
    out.push(e.kind === 'key' ? { ...e, t } : { ...e, t, x: clamp01(e.x), y: clamp01(e.y) });
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface ZoomShot {
  readonly start: number;
  readonly end: number;
  /** Where the shot opens (the first click). The camera then follows the cursor. */
  readonly x: number;
  readonly y: number;
  /** Zoom for this shot alone; the take's zoom strength when absent. */
  readonly scale?: number;
}

export interface ShotOptions {
  /** Clicks closer than this (seconds) are one shot. */
  readonly cluster?: number;
  /** The camera starts moving this long before the first click. */
  readonly lead?: number;
  /** How long a shot holds after its last click or key. */
  readonly hold?: number;
}

/** Click shots. A key pressed during a shot, or soon after it, keeps it open (the owner is typing into what they clicked). */
export function zoomShots(events: readonly TakeEvent[], options: ShotOptions = {}): ZoomShot[] {
  const cluster = options.cluster ?? 2.2;
  const lead = options.lead ?? 0.45;
  const hold = options.hold ?? 1.6;
  const shots: { start: number; last: number; x: number; y: number }[] = [];
  for (const e of events) {
    const open = shots[shots.length - 1];
    if (e.kind === 'click') {
      if (open && e.t - open.last <= cluster) open.last = e.t;
      else shots.push({ start: Math.max(0, e.t - lead), last: e.t, x: e.x, y: e.y });
    } else if (e.kind === 'key' && open && e.t - open.last <= cluster) {
      open.last = e.t;
    }
  }
  const merged: ZoomShot[] = [];
  for (const s of shots) {
    const end = s.last + hold;
    const prev = merged[merged.length - 1];
    if (prev && s.start <= prev.end) merged[merged.length - 1] = { ...prev, end: Math.max(prev.end, end) };
    else merged.push({ start: s.start, end, x: s.x, y: s.y });
  }
  return merged;
}

export interface CameraFrame { readonly scale: number; readonly x: number; readonly y: number }

/** Keeps the zoomed view inside the screen: the centre can come no closer to an edge than half the view. */
export function clampCentre(scale: number, x: number, y: number): { x: number; y: number } {
  const half = 0.5 / scale;
  return { x: Math.min(1 - half, Math.max(half, x)), y: Math.min(1 - half, Math.max(half, y)) };
}

/**
 * The camera for every frame of the take, at `fps`. Inside a shot the target is the zoom scale and a point between where
 * the shot opened and the cursor (so it drifts with the work, not with every twitch); outside, the whole screen.
 */
export function cameraTrack(events: readonly TakeEvent[], shots: readonly ZoomShot[], duration: number, scale: number, fps = 60): CameraFrame[] {
  const frames: CameraFrame[] = [];
  const dt = 1 / fps;
  // Critically damped spring: ω = 7 rad/s settles a shot in about 0.6 s without overshoot.
  const omega = 7;
  let s = 1, x = 0.5, y = 0.5, vs = 0, vx = 0, vy = 0;
  let shot = 0;
  const n = Math.max(1, Math.ceil(duration * fps));
  const cursor = cursorWalker(events);
  for (let i = 0; i < n; i++) {
    const t = i * dt;
    while (shot < shots.length && shots[shot]!.end < t) shot++;
    const active = shot < shots.length && shots[shot]!.start <= t ? shots[shot]! : null;
    let ts = 1, tx = 0.5, ty = 0.5;
    if (active) {
      const c = cursor(t) ?? active;
      ts = active.scale ?? scale;
      const target = clampCentre(ts, active.x * 0.4 + c.x * 0.6, active.y * 0.4 + c.y * 0.6);
      tx = target.x; ty = target.y;
    }
    // Semi-implicit Euler on x'' = ω²(target − x) − 2ω x'.
    vs += (omega * omega * (ts - s) - 2 * omega * vs) * dt; s += vs * dt;
    vx += (omega * omega * (tx - x) - 2 * omega * vx) * dt; x += vx * dt;
    vy += (omega * omega * (ty - y) - 2 * omega * vy) * dt; y += vy * dt;
    const sc = Math.max(1, s);
    const c = clampCentre(sc, x, y);
    frames.push({ scale: sc, x: c.x, y: c.y });
  }
  return frames;
}

export function cameraAt(track: readonly CameraFrame[], t: number, fps = 60): CameraFrame {
  if (!track.length) return { scale: 1, x: 0.5, y: 0.5 };
  return track[Math.min(track.length - 1, Math.max(0, Math.round(t * fps)))]!;
}

/**
 * Cursor position at `t`, interpolated between logged points (clicks are points too); across a gap over half a second it
 * holds still. Built for increasing `t` (render and camera both sweep the take forward): each call is amortised constant time.
 */
export function cursorWalker(events: readonly TakeEvent[]): (t: number) => { x: number; y: number } | null {
  const points = events.filter((e): e is Exclude<TakeEvent, { kind: 'key' }> => e.kind !== 'key');
  let i = 0;
  return (t) => {
    if (!points.length) return null;
    if (i > 0 && points[i - 1]!.t > t) i = 0; // a seek backwards
    while (i < points.length && points[i]!.t <= t) i++;
    const before = points[i - 1];
    const after = points[i];
    if (!before) return { x: after!.x, y: after!.y };
    if (!after || after.t - before.t > 0.5) return { x: before.x, y: before.y };
    const k = (t - before.t) / (after.t - before.t);
    return { x: before.x + (after.x - before.x) * k, y: before.y + (after.y - before.y) * k };
  };
}

/** Clicks still rippling at `t` (a ripple lasts `life` seconds), with how far along each is (0..1). */
export function ripplesAt(events: readonly TakeEvent[], t: number, life = 0.5): { x: number; y: number; progress: number }[] {
  const out: { x: number; y: number; progress: number }[] = [];
  for (const e of events) {
    if (e.kind !== 'click') continue;
    if (e.t > t) break;
    const age = t - e.t;
    if (age <= life) out.push({ x: e.x, y: e.y, progress: age / life });
  }
  return out;
}

export type SoundCue = { readonly t: number; readonly sound: 'click' | KeySound };

/** Sounds to lay under the take. Keys closer than 30 ms apart are one sound (a chord, or key repeat). */
export function soundCues(events: readonly TakeEvent[], settings: Pick<DemoSettings, 'clickSounds' | 'typingSounds'>): SoundCue[] {
  const cues: SoundCue[] = [];
  let lastKey = -Infinity;
  for (const e of events) {
    if (e.kind === 'click' && settings.clickSounds) cues.push({ t: e.t, sound: 'click' });
    if (e.kind === 'key' && settings.typingSounds && e.t - lastKey >= 0.03) { cues.push({ t: e.t, sound: e.sound }); lastKey = e.t; }
  }
  return cues;
}

export interface Layout {
  readonly width: number;
  readonly height: number;
  /** Where the screen sits in the output, in output pixels. */
  readonly screen: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly radius: number;
}

/** Output pixel size for an aspect, with the take's own shape capped to 1920 wide. */
export function outputSize(sourceWidth: number, sourceHeight: number, aspect: DemoAspect = 'source'): { width: number; height: number } {
  if (aspect === 'wide') return { width: 1920, height: 1080 };
  if (aspect === 'tall') return { width: 1080, height: 1920 };
  if (aspect === 'square') return { width: 1080, height: 1080 };
  const scale = Math.min(1, 1920 / Math.max(1, sourceWidth));
  return { width: even(sourceWidth * scale), height: even(sourceHeight * scale) };
}

/**
 * Where the screen sits in the output. With a frame, it sits inset on a wallpaper; in another aspect than the take's own,
 * it is fitted inside (letterboxed on the wallpaper, or on black without a frame) and never cropped or stretched.
 */
export function layoutFor(
  sourceWidth: number, sourceHeight: number, frame: boolean,
  look: Partial<Pick<DemoSettings, 'aspect' | 'padding' | 'corners'>> = {},
): Layout {
  const { width, height } = outputSize(sourceWidth, sourceHeight, look.aspect);
  const pad = frame ? Math.round(Math.min(width, height) * clamp(look.padding ?? 0.06, 0, 0.15)) : 0;
  const boxW = width - pad * 2, boxH = height - pad * 2;
  const fit = Math.min(boxW / Math.max(1, sourceWidth), boxH / Math.max(1, sourceHeight));
  const sw = Math.round(sourceWidth * fit), sh = Math.round(sourceHeight * fit);
  const screen = { x: Math.round((width - sw) / 2), y: Math.round((height - sh) / 2), width: sw, height: sh };
  const radius = frame ? Math.round(Math.min(sw, sh) * clamp(look.corners ?? 0.012, 0, 0.05) * 2) : 0;
  return { width, height, screen, radius };
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
