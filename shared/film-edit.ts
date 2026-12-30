/**
 * The film in the video editor (`.islx/creative/edit.json`): what it is made of, and every change to it that needs no screen.
 * Clips play one after another. Layers (words, shapes, pictures, videos) lie over them and sounds under them, each at its own time.
 */
import { readMotion, type MotionRecipe } from './motion';
import type { ShotPlan } from './storyboard';

export const TRANSITIONS = [
  { id: 'none', label: 'Cut', hint: 'Hard cut' },
  { id: 'fade', label: 'Dissolve', hint: 'Cross fade' },
  { id: 'dip', label: 'Dip Black', hint: 'Fade through black' },
  { id: 'flash', label: 'Flash', hint: 'Fade through white' },
  { id: 'slide-left', label: 'Slide Left', hint: 'Push left' },
  { id: 'slide-right', label: 'Slide Right', hint: 'Push right' },
  { id: 'slide-up', label: 'Slide Up', hint: 'Push up' },
  { id: 'slide-down', label: 'Slide Down', hint: 'Push down' },
  { id: 'zoom', label: 'Zoom In', hint: 'Punch scale' },
  { id: 'wipe', label: 'Wipe', hint: 'Linear sweep' },
  { id: 'circle', label: 'Circle', hint: 'Opens from the middle' },
  { id: 'blur', label: 'Blur', hint: 'Out of focus and back' },
  { id: 'spin', label: 'Spin', hint: 'Turns into the next' },
] as const;
export type TransitionKind = (typeof TRANSITIONS)[number]['id'];

export const LOOKS = [
  { id: 'none', label: 'Original', css: '', swatch: 'linear-gradient(135deg,#38414e,#1f242c)' },
  { id: 'vivid', label: 'Vivid', css: 'contrast(114%) saturate(138%)', swatch: 'linear-gradient(135deg,#f06449,#3a86ff)' },
  { id: 'cinematic', label: 'Cinematic', css: 'contrast(112%) saturate(90%) sepia(14%) hue-rotate(-6deg)', swatch: 'linear-gradient(135deg,#2b4c59,#c78b52)' },
  { id: 'noir', label: 'Noir', css: 'contrast(132%) saturate(0%) brightness(96%)', swatch: 'linear-gradient(135deg,#666,#111)' },
  { id: 'warm', label: 'Warm', css: 'saturate(112%) sepia(24%) brightness(104%)', swatch: 'linear-gradient(135deg,#e09f3e,#9e2a2b)' },
  { id: 'cool', label: 'Cool', css: 'saturate(108%) hue-rotate(-14deg) brightness(102%)', swatch: 'linear-gradient(135deg,#48cae4,#023e8a)' },
  { id: 'fade', label: 'Matte Fade', css: 'brightness(108%) contrast(82%) saturate(82%)', swatch: 'linear-gradient(135deg,#8d99ae,#4a4e69)' },
  { id: 'moody', label: 'Moody', css: 'brightness(90%) contrast(124%) saturate(76%)', swatch: 'linear-gradient(135deg,#2b2d42,#161a24)' },
  { id: 'golden', label: 'Golden', css: 'brightness(106%) contrast(106%) saturate(124%) sepia(20%)', swatch: 'linear-gradient(135deg,#f4a261,#e76f51)' },
  { id: 'bleach', label: 'Bleach', css: 'contrast(138%) saturate(48%) brightness(106%)', swatch: 'linear-gradient(135deg,#d9d9d2,#5d6470)' },
  { id: 'old', label: 'Old Film', css: 'sepia(62%) contrast(94%) brightness(102%) saturate(82%)', swatch: 'linear-gradient(135deg,#d8b98a,#5a4330)' },
  { id: 'dream', label: 'Dream', css: 'brightness(114%) contrast(88%) saturate(118%) hue-rotate(8deg)', swatch: 'linear-gradient(135deg,#ffd6e8,#a5b4ff)' },
] as const;
export type LookId = (typeof LOOKS)[number]['id'];

/** Slow movement inside a clip, for pictures most of all. */
export const CLIP_MOVES = [
  { id: 'none', label: 'Still' }, { id: 'in', label: 'Push in' }, { id: 'out', label: 'Pull back' },
  { id: 'left', label: 'Drift left' }, { id: 'right', label: 'Drift right' }, { id: 'up', label: 'Drift up' }, { id: 'down', label: 'Drift down' },
] as const;
export const ARRIVALS = [
  { id: 'none', label: 'None' }, { id: 'fade', label: 'Fade' }, { id: 'rise', label: 'Rise' }, { id: 'drop', label: 'Drop' }, { id: 'left', label: 'From left' }, { id: 'right', label: 'From right' },
  { id: 'pop', label: 'Pop' }, { id: 'zoom', label: 'Zoom' }, { id: 'blur', label: 'Focus' }, { id: 'spin', label: 'Spin' }, { id: 'wipe', label: 'Wipe' },
  { id: 'type', label: 'Typed', words: true }, { id: 'words', label: 'Word by word', words: true }, { id: 'letters', label: 'Letter by letter', words: true },
] as const satisfies readonly { readonly id: string; readonly label: string; /** For words only. */ readonly words?: true }[];
export const LOOPS = [{ id: 'none', label: 'Still' }, { id: 'float', label: 'Float' }, { id: 'pulse', label: 'Pulse' }, { id: 'shake', label: 'Shake' }, { id: 'spin', label: 'Spin' }] as const;
export const EASES = [{ id: 'smooth', label: 'Smooth' }, { id: 'linear', label: 'Even' }, { id: 'in', label: 'Speed up' }, { id: 'out', label: 'Slow down' }, { id: 'spring', label: 'Spring' }, { id: 'hold', label: 'Jump' }] as const;
export const FONTS = [
  { id: 'sans', label: 'Geist', css: 'Geist, Inter, -apple-system, sans-serif' }, { id: 'display', label: 'Montserrat', css: 'GenDisplay, Geist, sans-serif' },
  { id: 'soft', label: 'Fraunces', css: 'GenArmy, Georgia, serif' }, { id: 'serif', label: 'Georgia', css: 'Georgia, serif' },
  { id: 'loud', label: 'Impact', css: 'Impact, Haettenschweiler, sans-serif' }, { id: 'mono', label: 'Geist Mono', css: '"Geist Mono", ui-monospace, monospace' },
  { id: 'script', label: 'Script', css: '"Brush Script MT", cursive' },
] as const;
export const BLENDS = [{ id: 'normal', label: 'Normal' }, { id: 'screen', label: 'Screen (black goes)' }, { id: 'multiply', label: 'Multiply (white goes)' }, { id: 'overlay', label: 'Overlay' }, { id: 'lighter', label: 'Add light' }, { id: 'difference', label: 'Difference' }] as const;
export const SHAPES = [{ id: 'box', label: 'Box' }, { id: 'round', label: 'Rounded box' }, { id: 'circle', label: 'Circle' }, { id: 'ring', label: 'Ring' }, { id: 'line', label: 'Line' }] as const;
export const FILM_SHAPES = { '16:9': [16, 9], '9:16': [9, 16], '1:1': [1, 1], '4:5': [4, 5] } as const;
export type FilmShape = keyof typeof FILM_SHAPES;

type Id<T extends readonly { readonly id: string }[]> = T[number]['id'];
export type Ease = Id<typeof EASES>;
export interface ClipAdjust { readonly brightness: number; readonly contrast: number; readonly saturate: number; readonly warmth: number; readonly blur?: number; readonly vignette?: number }
export interface Take { readonly path: string; readonly kind: 'video' | 'image'; readonly seconds: number }
export interface Clip {
  readonly id: string;
  readonly path: string;
  readonly kind: 'video' | 'image';
  readonly start: number;
  readonly end: number;
  readonly sourceDuration?: number;
  readonly speed?: number;
  readonly volume?: number;
  readonly muted?: boolean;
  readonly transition?: TransitionKind;
  readonly transitionDuration?: number;
  readonly filter?: LookId;
  readonly adjust?: Partial<ClipAdjust>;
  /** `fill` cuts the sides off instead of leaving bars. */
  readonly fit?: 'fit' | 'fill';
  readonly zoom?: number;
  /** Where to look when zoomed or filled, -1 to 1 from the middle. */
  readonly x?: number;
  readonly y?: number;
  readonly flip?: boolean;
  readonly move?: Id<typeof CLIP_MOVES>;
  /** Other versions of this shot, this one included. */
  readonly takes?: readonly Take[];
  /** The takes it was made with. */
  readonly takesOf?: string;
  /** The storyboard shot this is, and the picture its video was made from. */
  readonly plan?: ShotPlan;
  readonly still?: string;
  /** The recipe a motion graphics clip was recorded from. */
  readonly motion?: MotionRecipe;
}
/** Where a layer is: its middle as a part of the frame, its size against its own, degrees, and how solid. */
export interface Place { readonly x: number; readonly y: number; readonly scale: number; readonly turn: number; readonly opacity: number }
/** A place at a time, in seconds from the start of the layer. `ease`: how it goes on to the next one. */
export interface Key extends Place { readonly at: number; readonly ease?: Ease }
export interface Layer extends Place {
  readonly id: string;
  readonly kind: 'text' | 'shape' | 'picture' | 'video';
  /** 0 is the lowest, right over the film. */
  readonly row: number;
  readonly at: number;
  readonly seconds: number;
  /** Layers that move together. */
  readonly group?: string;
  readonly caption?: boolean;
  readonly text?: string;
  readonly font?: Id<typeof FONTS>;
  /** Height of the letters as a part of the frame's short side. */
  readonly size?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly caps?: boolean;
  readonly align?: 'left' | 'center' | 'right';
  readonly color?: string;
  readonly backing?: string;
  readonly shadow?: boolean;
  readonly outline?: boolean;
  readonly shape?: Id<typeof SHAPES>;
  /** Width and height as parts of the frame. A picture or video needs only its width. */
  readonly w?: number;
  readonly h?: number;
  readonly path?: string;
  readonly start?: number;
  readonly volume?: number;
  readonly round?: number;
  readonly in?: Id<typeof ARRIVALS>;
  readonly inFor?: number;
  readonly out?: Id<typeof ARRIVALS>;
  readonly outFor?: number;
  readonly loop?: Id<typeof LOOPS>;
  readonly blend?: Id<typeof BLENDS>;
  readonly keys?: readonly Key[];
}
export interface Sound {
  readonly id: string; readonly path: string; readonly row: number;
  readonly at: number; readonly start: number; readonly end: number; readonly sourceDuration?: number;
  readonly volume: number; readonly muted?: boolean; readonly fadeIn?: number; readonly fadeOut?: number;
  /** Repeats to the end of the film. */
  readonly loop?: boolean;
}
export interface RowState { readonly off?: boolean; readonly locked?: boolean }
/** Something the generator is still making: a shot, one of several takes of it, or a sound. */
export interface MakingItem {
  readonly id: string; readonly prompt: string; readonly after?: string; readonly replaces?: string;
  /** The first of the takes asked for together. */
  readonly takes?: string;
  readonly sound?: { readonly at: number };
}
interface LandingBrief { readonly product: string; readonly what: string; readonly audience: string; readonly cta: string; readonly tone: string; readonly where: string }
export interface CreativeEdit {
  readonly version: 1; readonly clips: readonly Clip[];
  /** Where music was kept before sounds had tracks. Always null once read. */
  readonly music: null;
  readonly layers: readonly Layer[]; readonly sounds: readonly Sound[];
  readonly shape?: FilmShape; readonly background?: string; readonly rows?: Readonly<Record<string, RowState>>;
  readonly landing?: LandingBrief; readonly making?: readonly MakingItem[];
}
export const EMPTY_EDIT: CreativeEdit = { version: 1, clips: [], music: null, layers: [], sounds: [] };

/* ---------------- Reading: the edit is a file in the project, which anyone may have written ---------------- */

const LONGEST = 3600;
const plain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const hold = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const tidy = (n: number) => Math.round(n * 1000) / 1000;
const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? hold(v, lo, hi) : undefined);
const flag = (v: unknown) => (v === true ? true : undefined);
const words = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
const color = (v: unknown) => (typeof v === 'string' && /^#([\da-f]{6}|[\da-f]{8})$/i.test(v) ? v : undefined);
const of = <T extends string>(options: readonly { readonly id: T }[], v: unknown): T | undefined => options.find((o) => o.id === v)?.id;
/** Without the settings that are not set, so what is read twice is the same. */
const set = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

export function readClip(raw: unknown): Clip | null {
  if (!plain(raw) || typeof raw.path !== 'string' || (raw.kind !== 'video' && raw.kind !== 'image')) return null;
  const sourceDuration = num(raw.sourceDuration, 0.1, 1e6);
  const longest = raw.kind === 'video' ? sourceDuration ?? LONGEST : LONGEST;
  const end = num(raw.end, 0.1, longest), start = num(raw.start, 0, LONGEST);
  if (end === undefined || start === undefined) return null;
  const a = plain(raw.adjust) ? raw.adjust : {};
  const adjust = set({ brightness: num(a.brightness, 0, 200), contrast: num(a.contrast, 0, 200), saturate: num(a.saturate, 0, 300), warmth: num(a.warmth, 0, 100), blur: num(a.blur, 0, 40), vignette: num(a.vignette, 0, 100) });
  const takes = list(raw.takes).flatMap((t): Take[] => (plain(t) && typeof t.path === 'string' && (t.kind === 'video' || t.kind === 'image') && num(t.seconds, 0.1, 1e6) ? [{ path: t.path, kind: t.kind, seconds: t.seconds as number }] : [])).slice(0, 24);
  return set<Clip>({
    id: typeof raw.id === 'string' ? raw.id : '', path: raw.path, kind: raw.kind, start: Math.min(start, end - 0.1), end, sourceDuration,
    speed: num(raw.speed, 0.25, 4), volume: num(raw.volume, 0, 2), muted: flag(raw.muted),
    transition: of(TRANSITIONS, raw.transition), transitionDuration: num(raw.transitionDuration, 0.1, 3), filter: of(LOOKS, raw.filter),
    adjust: Object.keys(adjust).length ? adjust as Partial<ClipAdjust> : undefined,
    fit: raw.fit === 'fill' ? 'fill' : undefined, zoom: num(raw.zoom, 1, 5), x: num(raw.x, -1, 1), y: num(raw.y, -1, 1), flip: flag(raw.flip), move: of(CLIP_MOVES, raw.move),
    takes: takes.length > 1 ? takes : undefined, takesOf: words(raw.takesOf, 80),
    plan: plain(raw.plan) ? raw.plan as unknown as ShotPlan : undefined, still: words(raw.still, 1000), motion: raw.motion ? readMotion(raw.motion) ?? undefined : undefined,
  });
}

const readPlace = (raw: Record<string, unknown>): Place => ({
  x: num(raw.x, -2, 3) ?? 0.5, y: num(raw.y, -2, 3) ?? 0.5, scale: num(raw.scale, 0.02, 20) ?? 1, turn: num(raw.turn, -3600, 3600) ?? 0, opacity: num(raw.opacity, 0, 1) ?? 1,
});
export function readLayer(raw: unknown): Layer | null {
  if (!plain(raw) || typeof raw.id !== 'string') return null;
  const kind = (['text', 'shape', 'picture', 'video'] as const).find((k) => k === raw.kind);
  if (!kind || ((kind === 'picture' || kind === 'video') && typeof raw.path !== 'string')) return null;
  const seen = kind === 'picture' || kind === 'video';
  const keys = list(raw.keys).filter(plain).slice(0, 60).map((k): Key => set({ ...readPlace(k), at: num(k.at, -LONGEST, LONGEST) ?? 0, ease: of(EASES, k.ease) })).sort((a, b) => a.at - b.at);
  return set<Layer>({
    id: raw.id, kind, row: Math.round(num(raw.row, 0, 60) ?? 0), at: num(raw.at, 0, LONGEST) ?? 0, seconds: num(raw.seconds, 0.1, LONGEST) ?? 3, ...readPlace(raw),
    group: words(raw.group, 80), caption: flag(raw.caption),
    ...(kind === 'text' ? {
      text: words(raw.text, 2000) ?? '', font: of(FONTS, raw.font), size: num(raw.size, 0.01, 1), bold: flag(raw.bold), italic: flag(raw.italic), caps: flag(raw.caps),
      align: raw.align === 'left' || raw.align === 'right' ? raw.align : undefined, backing: color(raw.backing), shadow: flag(raw.shadow), outline: flag(raw.outline),
    } : {}),
    color: seen ? undefined : color(raw.color),
    ...(kind === 'shape' ? { shape: of(SHAPES, raw.shape) ?? 'box', h: num(raw.h, 0.002, 4) } : {}),
    w: kind === 'text' ? undefined : num(raw.w, 0.002, 4), round: num(raw.round, 0, 0.5),
    ...(seen ? { path: raw.path as string } : {}),
    ...(kind === 'video' ? { start: num(raw.start, 0, 1e6), volume: num(raw.volume, 0, 2) } : {}),
    in: of(ARRIVALS, raw.in), inFor: num(raw.inFor, 0.05, 10), out: of(ARRIVALS, raw.out), outFor: num(raw.outFor, 0.05, 10), loop: of(LOOPS, raw.loop), blend: of(BLENDS, raw.blend),
    keys: keys.length ? keys : undefined,
  });
}
export function readSound(raw: unknown): Sound | null {
  if (!plain(raw) || typeof raw.id !== 'string' || typeof raw.path !== 'string') return null;
  const sourceDuration = num(raw.sourceDuration, 0.05, 1e6);
  const end = num(raw.end, 0.1, sourceDuration ?? LONGEST) ?? sourceDuration ?? 10;
  return set<Sound>({
    id: raw.id, path: raw.path, row: Math.round(num(raw.row, 0, 60) ?? 0), at: num(raw.at, 0, LONGEST) ?? 0, start: Math.min(num(raw.start, 0, LONGEST) ?? 0, end - 0.1), end, sourceDuration,
    volume: num(raw.volume, 0, 2) ?? 1, muted: flag(raw.muted), fadeIn: num(raw.fadeIn, 0, 30), fadeOut: num(raw.fadeOut, 0, 30), loop: flag(raw.loop),
  });
}

export function readEdit(raw: unknown): CreativeEdit {
  if (!plain(raw)) return EMPTY_EDIT;
  const clips: Clip[] = [];
  const layers = list(raw.layers).map(readLayer).filter((l) => l !== null);
  let at = 0;
  for (const c of list(raw.clips)) {
    const clip = readClip(c);
    if (!clip) continue;
    clips.push(clip);
    // Words over a clip used to be the clip's own.
    const title = (c as { title?: unknown }).title;
    if (typeof title === 'string' && title.trim()) {
      const y = { top: 0.12, center: 0.5 }[String((c as { titlePos?: unknown }).titlePos)] ?? 0.88;
      layers.push({ id: `title-${clip.id}`, kind: 'text', text: title, row: freeRow(layers, at, clipLen(clip)), at: tidy(at), seconds: tidy(clipLen(clip)), x: 0.5, y, scale: 1, turn: 0, opacity: 1, size: 0.061, bold: true, color: '#ffffff', backing: '#0000007a' });
    }
    at += clipLen(clip);
  }
  const sounds = list(raw.sounds).map(readSound).filter((s) => s !== null);
  // Music used to be one song under the whole film. Its real length is not known until it is opened.
  if (plain(raw.music) && typeof raw.music.path === 'string') sounds.push({ id: 'music', path: raw.music.path, row: 0, at: 0, start: 0, end: LONGEST, volume: num(raw.music.volume, 0, 2) ?? 0.6, loop: true });
  const rows = plain(raw.rows) ? Object.fromEntries(Object.entries(raw.rows).slice(0, 200).map(([k, v]) => [k, set({ off: flag((v as RowState)?.off), locked: flag((v as RowState)?.locked) })])) : undefined;
  return set<CreativeEdit>({
    version: 1, clips, music: null, layers, sounds,
    shape: typeof raw.shape === 'string' && Object.hasOwn(FILM_SHAPES, raw.shape) ? raw.shape as FilmShape : undefined, background: color(raw.background), rows,
    landing: raw.landing as LandingBrief | undefined,
    making: Array.isArray(raw.making) ? raw.making.filter((m) => typeof m?.id === 'string' && typeof m.prompt === 'string') as MakingItem[] : undefined,
  });
}

/* ---------------- Time ---------------- */

export const clipLen = (c: Pick<Clip, 'start' | 'end' | 'speed'>) => Math.max(0.1, (c.end - c.start) / (c.speed ?? 1));
export function clipBegins(clips: readonly Clip[]): number[] {
  let at = 0;
  return clips.map((c) => { const begin = at; at = tidy(at + clipLen(c)); return begin; });
}
const clipsLength = (clips: readonly Clip[]) => (clips.length ? tidy(clipBegins(clips).at(-1)! + clipLen(clips.at(-1)!)) : 0);
/** Sounds end with the film. Only a film with no picture at all is as long as its sounds. */
export function filmLength(e: CreativeEdit): number {
  const seen = Math.max(clipsLength(e.clips), 0, ...e.layers.map((l) => l.at + l.seconds));
  return tidy(seen || Math.max(0, ...e.sounds.map((s) => s.at + s.end - s.start)));
}
/** The clip playing at a time. At the very end it is the last one. */
export function clipAt(clips: readonly Clip[], t: number): { readonly index: number; readonly clip: Clip; readonly begin: number; readonly offset: number } | null {
  const begins = clipBegins(clips);
  const index = begins.findLastIndex((b) => b <= t);
  const clip = clips[index];
  if (!clip || t > begins[index]! + clipLen(clip) + 0.002) return null;
  return { index, clip, begin: begins[index]!, offset: hold(t - begins[index]!, 0, clipLen(clip)) };
}
export const transitionLen = (c: Clip) => ((c.transition ?? 'none') === 'none' ? 0 : Math.min(c.transitionDuration ?? 0.5, clipLen(c) * 0.8));

/** Layers and sounds stay with the clip they start on when clips move, change length or go. */
export function follow(before: CreativeEdit, after: CreativeEdit): CreativeEdit {
  if (before.clips === after.clips || !before.clips.length) return after;
  const was = clipBegins(before.clips), now = clipBegins(after.clips);
  const total = clipsLength(before.clips), shift = clipsLength(after.clips) - total;
  /** How much later a moment is now, and whether the clip it was on is gone. */
  const moved = (at: number): { readonly by: number; readonly gone?: number } => {
    if (at >= total) return { by: shift };
    const i = was.findLastIndex((b) => b <= at + 0.001);
    const j = after.clips.findIndex((c) => c.id === before.clips[i]!.id);
    if (j >= 0) return { by: now[j]! - was[i]! };
    const next = before.clips.slice(i + 1).map((c) => after.clips.findIndex((k) => k.id === c.id)).find((k) => k >= 0);
    return { by: (next === undefined ? clipsLength(after.clips) : now[next]!) - at, gone: was[i]! + clipLen(before.clips[i]!) };
  };
  const place = <T extends { readonly at: number }>(x: T, by: number): T => (Math.abs(by) < 0.001 ? x : { ...x, at: tidy(Math.max(0, x.at + by)) });
  return {
    ...after,
    layers: after.layers.flatMap((l) => { const { by, gone } = moved(l.at); return gone !== undefined && l.at + l.seconds <= gone + 0.05 ? [] : [place(l, by)]; }),
    // Music that starts with the film stays there.
    sounds: after.sounds.map((s) => (s.at === 0 ? s : place(s, moved(s.at).by))),
  };
}

export function snapTo(t: number, points: readonly number[], within: number): number {
  let best = t, near = within;
  for (const p of points) if (Math.abs(p - t) <= near) { best = p; near = Math.abs(p - t); }
  return best;
}
const overlaps = (at: number, seconds: number, o: { readonly at: number }, long: number) => o.at < at + seconds - 0.001 && at < o.at + long - 0.001;
/** The lowest row with room for something at this time. */
export function freeRow(items: readonly (Layer | Sound)[], at: number, seconds: number): number {
  for (let row = 0; ; row += 1) if (!items.some((i) => i.row === row && overlaps(at, seconds, i, 'seconds' in i ? i.seconds : i.loop ? LONGEST : i.end - i.start))) return row;
}

/* ---------------- Cutting ---------------- */

const EDGE = 0.05;
const laterKeys = (l: Layer, by: number) => (l.keys ? { keys: l.keys.map((k) => ({ ...k, at: tidy(k.at - by) })) } : {});
/** Cuts the chosen layer or sound where the playhead is, or the clip there. */
export function splitAt(e: CreativeEdit, t: number, id: string | null, uid: () => string): CreativeEdit {
  const layer = e.layers.find((l) => l.id === id && t > l.at + EDGE && t < l.at + l.seconds - EDGE);
  if (layer) {
    const cut = tidy(t - layer.at);
    const { out, outFor, ...left } = layer, { in: _in, inFor: _inFor, ...right } = layer;
    return { ...e, layers: e.layers.flatMap((l) => (l !== layer ? [l] : [{ ...left, seconds: cut }, { ...right, id: uid(), at: tidy(t), seconds: tidy(l.seconds - cut), ...laterKeys(l, cut), ...(l.kind === 'video' ? { start: tidy((l.start ?? 0) + cut) } : {}) }])) };
  }
  const sound = e.sounds.find((s) => s.id === id && !s.loop && t > s.at + EDGE && t < s.at + s.end - s.start - EDGE);
  if (sound) {
    const cut = tidy(sound.start + t - sound.at);
    const { fadeOut, ...left } = sound, { fadeIn, ...right } = sound;
    return { ...e, sounds: e.sounds.flatMap((s) => (s !== sound ? [s] : [{ ...left, end: cut }, { ...right, id: uid(), at: tidy(t), start: cut }])) };
  }
  const here = clipAt(e.clips, t);
  if (!here || here.offset <= EDGE || here.offset >= clipLen(here.clip) - EDGE) return e;
  const cut = tidy(here.clip.start + here.offset * (here.clip.speed ?? 1));
  return { ...e, clips: e.clips.flatMap((c) => (c !== here.clip ? [c] : [{ ...c, end: cut }, { ...c, id: uid(), start: cut, transition: 'none' as const }])) };
}
/** Drops everything before (or after) the playhead in the chosen layer or sound, or in the clip there. */
export function trimAt(e: CreativeEdit, t: number, id: string | null, side: 'start' | 'end'): CreativeEdit {
  let n = 0;
  const cut = splitAt(e, t, id, () => `cut${(n += 1)}`);
  if (cut === e) return e;
  /** Of the two halves, only the kept one, under the old name. */
  const keep = <T extends { readonly id: string }>(was: readonly T[], now: readonly T[]): readonly T[] => {
    if (was.length === now.length) return was;
    const i = now.findIndex((x) => x.id === 'cut1');
    return now.flatMap((x, k) => (k === (side === 'start' ? i - 1 : i) ? [] : k === i ? [{ ...x, id: now[i - 1]!.id }] : [x]));
  };
  return { ...e, clips: keep(e.clips, cut.clips), layers: keep(e.layers, cut.layers), sounds: keep(e.sounds, cut.sounds) };
}

/* ---------------- Movement ---------------- */

export function eased(kind: Ease | undefined, t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  switch (kind) {
    case 'linear': return t;
    case 'in': return t ** 3;
    case 'out': return 1 - (1 - t) ** 3;
    case 'spring': return 1 + 2 ** (-9 * t) * Math.sin((t * 8 - 0.75) * ((2 * Math.PI) / 3));
    case 'hold': return 0;
    default: return t * t * (3 - 2 * t);
  }
}
const PLACE = ['x', 'y', 'scale', 'turn', 'opacity'] as const;
/** Where a layer is, some seconds after it starts. */
export function placeAt(l: Layer, t: number): Place {
  const keys = l.keys;
  if (!keys?.length) return l;
  const next = keys.findIndex((k) => k.at > t);
  if (next <= 0) return next === 0 ? keys[0]! : keys.at(-1)!;
  const a = keys[next - 1]!, b = keys[next]!, by = eased(a.ease, (t - a.at) / (b.at - a.at));
  return Object.fromEntries(PLACE.map((p) => [p, a[p] + (b[p] - a[p]) * by])) as unknown as Place;
}
/** Puts a layer somewhere. One with keyframes gets one at this moment. */
export function movedTo(l: Layer, t: number, to: Partial<Place>): Layer {
  if (!l.keys?.length) return { ...l, ...to };
  const at = tidy(hold(t, 0, l.seconds));
  const here = l.keys.find((k) => Math.abs(k.at - at) < 0.05);
  const { x, y, scale, turn, opacity } = placeAt(l, at);
  const key: Key = { x, y, scale, turn, opacity, ...(here ?? {}), ...to, at: here?.at ?? at };
  return { ...l, keys: [...l.keys.filter((k) => k !== here), key].sort((a, b) => a.at - b.at) };
}

/** Adds a keyframe at this moment, or takes the one that is there away. The last one to go leaves the layer where it was. */
export function toggleKey(l: Layer, t: number): Layer {
  const at = tidy(hold(t, 0, l.seconds)), here = l.keys?.find((k) => Math.abs(k.at - at) < 0.05);
  const { x, y, scale, turn, opacity } = placeAt(l, here?.at ?? at), place = { x, y, scale, turn, opacity };
  if (!here) return { ...l, keys: [...(l.keys ?? []), { ...place, at }].sort((a, b) => a.at - b.at) };
  const { keys, ...rest } = l, left = keys!.filter((k) => k !== here);
  return left.length ? { ...l, keys: left } : { ...rest, ...place };
}

/* ---------------- Title blocks ---------------- */

interface BlockSpot { readonly at: number; readonly seconds: number; readonly accent: string; /** Length of the film. */ readonly film: number }
type Draft = Omit<Layer, 'id' | 'row'>;
const say = (s: BlockSpot, text: string, more: Partial<Layer>): Draft => ({ kind: 'text', text, at: s.at, seconds: s.seconds, x: 0.5, y: 0.5, scale: 1, turn: 0, opacity: 1, size: 0.08, color: '#ffffff', ...more });
const block = (s: BlockSpot, shape: Layer['shape'], w: number, h: number, more: Partial<Layer>): Draft => ({ kind: 'shape', shape, w, h, at: s.at, seconds: s.seconds, x: 0.5, y: 0.5, scale: 1, turn: 0, opacity: 1, color: s.accent, ...more });
/** Ready made titles. A part that comes a little later is still the same length of time on screen at the end. */
export const TITLE_BLOCKS: readonly { readonly id: string; readonly label: string; make(s: BlockSpot): Draft[] }[] = [
  { id: 'title', label: 'Title', make: (s) => [say(s, 'Your title', { size: 0.15, font: 'display', bold: true, shadow: true, in: 'rise', out: 'fade' })] },
  { id: 'title-sub', label: 'Title and line', make: (s) => [
    say(s, 'Your title', { y: 0.45, size: 0.14, font: 'display', bold: true, shadow: true, in: 'words', inFor: 0.8, out: 'fade' }),
    say(s, 'A line that says more', { y: 0.6, size: 0.055, shadow: true, in: 'fade', inFor: 1.2, out: 'fade' }),
  ] },
  { id: 'lower', label: 'Name', make: (s) => [
    block(s, 'box', 0.006, 0.13, { x: 0.07, y: 0.83, in: 'rise', out: 'fade' }),
    say(s, 'Full name', { x: 0.09, y: 0.805, align: 'left', size: 0.062, bold: true, shadow: true, in: 'left', out: 'fade' }),
    say(s, 'What they do', { x: 0.09, y: 0.87, align: 'left', size: 0.038, shadow: true, in: 'left', inFor: 0.9, out: 'fade' }),
  ] },
  { id: 'loud', label: 'Loud', make: (s) => [say(s, 'Say it loud', { size: 0.24, font: 'loud', caps: true, color: s.accent, in: 'pop', out: 'zoom', outFor: 0.3 })] },
  { id: 'typed', label: 'Typed', make: (s) => [say(s, 'Typed as you watch', { size: 0.07, font: 'mono', shadow: true, in: 'type', inFor: Math.min(2, s.seconds / 2), out: 'fade' })] },
  { id: 'quote', label: 'Quote', make: (s) => [
    say(s, '“They fixed it the same day.”', { y: 0.46, size: 0.085, font: 'serif', italic: true, shadow: true, in: 'words', inFor: 1.4, out: 'fade' }),
    say(s, 'A happy customer', { y: 0.62, size: 0.04, shadow: true, in: 'fade', inFor: 1.6, out: 'fade' }),
  ] },
  { id: 'caption', label: 'Subtitle', make: (s) => [say(s, 'What is being said', { y: 0.88, size: 0.052, bold: true, backing: '#000000b3' })] },
  { id: 'letters', label: 'Letters', make: (s) => [say(s, 'Letter by letter', { size: 0.12, font: 'soft', shadow: true, in: 'letters', inFor: 1.1, out: 'letters', outFor: 0.8 })] },
  { id: 'badge', label: 'Badge', make: (s) => [
    block(s, 'round', 0.2, 0.13, { x: 0.83, y: 0.16, turn: -6, in: 'pop', out: 'fade', loop: 'pulse' }),
    say(s, 'New', { x: 0.83, y: 0.16, turn: -6, size: 0.075, bold: true, caps: true, color: '#101214', in: 'pop', out: 'fade', loop: 'pulse' }),
  ] },
  { id: 'chapter', label: 'Chapter', make: (s) => [
    say(s, '01', { x: 0.08, y: 0.43, align: 'left', size: 0.06, font: 'mono', color: s.accent, in: 'fade', out: 'fade' }),
    block(s, 'line', 0.3, 0.004, { x: 0.23, y: 0.49, in: 'wipe', inFor: 0.8, out: 'fade' }),
    say(s, 'How it starts', { x: 0.08, y: 0.57, align: 'left', size: 0.1, bold: true, shadow: true, in: 'rise', inFor: 0.8, out: 'fade' }),
  ] },
  { id: 'end', label: 'End card', make: (s) => [
    block(s, 'box', 1, 1, { color: '#0b0d10', in: 'fade' }),
    say(s, 'Come and see us', { y: 0.42, size: 0.12, font: 'display', bold: true, in: 'rise', inFor: 0.8 }),
    block(s, 'round', 0.34, 0.12, { y: 0.63, in: 'pop', inFor: 1 }),
    say(s, 'yourshop.com', { y: 0.63, size: 0.055, bold: true, color: '#101214', in: 'pop', inFor: 1 }),
  ] },
  { id: 'bars', label: 'Cinema bars', make: (s) => [-1, 1].map((side) => block({ ...s, at: 0, seconds: Math.max(1, s.film) }, 'box', 1, 0.12, { y: 0.5 + side * 0.44, color: '#000000' })) },
];

/* ---------------- Sound ---------------- */

/** Where a sound's file is at a moment of the film and how loud, or null when it is not playing. */
export function soundAt(s: Sound, t: number, film: number): { readonly from: number; readonly volume: number } | null {
  const long = s.end - s.start, end = s.loop ? film : Math.min(film, s.at + long), since = t - s.at;
  if (since < 0 || t >= end) return null;
  const fade = Math.min(1, s.fadeIn ? since / s.fadeIn : 1, s.fadeOut ? (end - t) / s.fadeOut : 1);
  return { from: s.start + (s.loop ? since % long : since), volume: s.muted ? 0 : s.volume * fade };
}

const RATE = 16_000, WINDOW = RATE / 10;
/** The parts of a 16 kHz recording where someone talks, in seconds, none longer than a caption or two. */
export function speechParts(pcm: Int16Array, longest = 6): { readonly from: number; readonly to: number }[] {
  const loud = Array.from({ length: Math.floor(pcm.length / WINDOW) }, (_, w) => {
    let sum = 0;
    for (let i = w * WINDOW; i < (w + 1) * WINDOW; i += 1) sum += pcm[i]! ** 2;
    return Math.sqrt(sum / WINDOW);
  });
  const parts: [number, number][] = [];
  // The level hasSound uses. A breath shorter than four tenths does not end a part.
  loud.forEach((v, w) => { if (v > 164) { const last = parts.at(-1); if (last && w - last[1] <= 4) last[1] = w + 1; else parts.push([w, w + 1]); } });
  const cut = ([a, b]: [number, number]): [number, number][] => {
    const max = longest * 10;
    if (b - a <= max) return [[a, b]];
    let at = a + max;
    for (let w = a + max / 2; w < a + max && w < b; w += 1) if (loud[w]! < loud[Math.min(at, loud.length - 1)]!) at = w;
    return [[a, at], ...cut([at, b])];
  };
  return parts.filter(([a, b]) => b - a >= 2).flatMap(cut).map(([a, b]) => ({ from: Math.max(0, a - 1) / 10, to: Math.min(loud.length, b + 1) / 10 }));
}
/** What was heard, as captions short enough to read. */
export function captionLayers(heard: readonly { readonly at: number; readonly seconds: number; readonly text: string }[], uid: () => string, row: number): Layer[] {
  return heard.flatMap(({ at, seconds, text }) => {
    const lines: string[] = [];
    for (const word of text.trim().split(/\s+/).filter(Boolean)) {
      const last = lines.at(-1);
      if (last !== undefined && last.length + word.length < 42) lines[lines.length - 1] = `${last} ${word}`; else lines.push(word);
    }
    const letters = lines.reduce((n, l) => n + l.length, 0);
    let begin = at;
    return lines.map((line): Layer => {
      const long = (seconds * line.length) / letters;
      const l: Layer = { id: uid(), kind: 'text', caption: true, text: line, row, at: tidy(begin), seconds: tidy(long), x: 0.5, y: 0.88, scale: 1, turn: 0, opacity: 1, size: 0.052, bold: true, color: '#ffffff', backing: '#000000b3' };
      begin += long;
      return l;
    });
  });
}
/** Puts a finished song or voice where it was asked for. */
export function landSound(e: CreativeEdit, id: string, made: { readonly path: string; readonly seconds: number }): CreativeEdit {
  const m = e.making?.find((x) => x.id === id && x.sound);
  if (!m) return e;
  const end = tidy(made.seconds);
  return { ...e, making: e.making!.filter((x) => x !== m), sounds: [...e.sounds, { id, path: made.path, row: freeRow(e.sounds, m.sound!.at, end), at: m.sound!.at, start: 0, end, sourceDuration: end, volume: 1 }] };
}
/** Shows another take of a shot. Everything set on the clip stays but its trim. */
export function pickTake(e: CreativeEdit, id: string, path: string): CreativeEdit {
  return { ...e, clips: e.clips.map((c) => {
    const take = c.id === id && c.path !== path ? c.takes?.find((t) => t.path === path) : undefined;
    if (!take) return c;
    const { sourceDuration: _, ...rest } = c;
    return { ...rest, path, kind: take.kind, start: 0, end: take.seconds, ...(take.kind === 'video' ? { sourceDuration: take.seconds } : {}) };
  }) };
}

/* ---------------- Changing the film by typing ---------------- */

export type FilmChange = Readonly<Record<string, unknown>> & { readonly do: string };
export interface FilmAnswer { readonly say: string; readonly changes: readonly FilmChange[]; /** A new shot it would add. Making one can cost money, so it only goes in the box. */ readonly shot?: string }

/** The film as a signed-in agent sees it. File names say something about what is in a clip; folders are none of its business. */
export function filmOutline(e: CreativeEdit): string {
  const begins = clipBegins(e.clips);
  const file = (p: string | undefined) => p?.split('/').pop();
  return JSON.stringify({
    seconds: filmLength(e), shape: e.shape ?? 'of the first clip',
    clips: e.clips.map(({ path, plan, still: _s, motion, takes: _t, takesOf: _o, adjust, ...c }, i) => ({ ...c, ...adjust, begins: begins[i], file: file(path), ...(plan ? { shows: `${plan.picture} ${plan.action}`.slice(0, 300) } : motion ? { shows: 'motion graphics' } : {}) })),
    layers: e.layers.map(({ path, ...l }) => ({ ...l, ...(path ? { file: file(path) } : {}) })),
    sounds: e.sounds.map(({ path, ...s }) => ({ ...s, file: file(path) })),
  });
}
const ids = (o: readonly { readonly id: string }[]) => o.map((x) => x.id).join(', ');
export const directPrompt = (ask: string, e: CreativeEdit, seen: boolean) => `You are the editor of a short film. Change it the way this request asks, and nothing else: "${ask}"

The film now: ${filmOutline(e)}
${seen ? 'The picture shows one frame of each clip, in order, each with its number.\n' : ''}
Reply with only JSON: {"say": string, "changes": [change]}
"say": one short, plain sentence on what you did, or why it cannot be done. "changes" is empty when it cannot.
Each change is one of these. They happen in order. Times are seconds of the film.
- {"do":"clip","id":string,"set":{...}} set any of: start, end (seconds of its own file), speed 0.25-4, volume 0-2, muted, filter (${ids(LOOKS)}), brightness/contrast/saturate (100 is unchanged), warmth 0-100, blur 0-40, vignette 0-100, transition into it (${ids(TRANSITIONS)}), transitionDuration, fit (fit, fill), zoom 1-5, x/y -1 to 1, flip, move (${ids(CLIP_MOVES)}).
- {"do":"order","ids":[every clip id in its new order]}
- {"do":"split","at":number}
- {"do":"remove","id":string} a clip, layer or sound.
- {"do":"text","set":{...}} new words on screen. text, at, seconds, and any of: x, y (0-1, the middle of the words), size (0.05 small, 0.15 big), scale, turn, opacity, font (${ids(FONTS)}), bold, italic, caps, align, color (#rrggbb), backing (#rrggbbaa), shadow, outline, in and out (${ids(ARRIVALS)}), inFor, outFor, loop (${ids(LOOPS)}), keys ([{at, x, y, scale, turn, opacity, ease}], at from the start of the layer).
- {"do":"shape","set":{...}} a new shape: shape (${ids(SHAPES)}), w, h (parts of the frame), color, and the rest as for text.
- {"do":"layer","id":string,"set":{...}} changes a layer, with the same settings.
- {"do":"sound","id":string,"set":{at, start, end, volume 0-2, muted, fadeIn, fadeOut, loop}}
- {"do":"film","set":{shape (${Object.keys(FILM_SHAPES).join(', ')}), background (#rrggbb)}}
- {"do":"shot","prompt":string} a new shot is needed: describe it for a video model. It is only suggested to the person.
Keep words inside the frame and off each other. Use ids from the film; never invent one.`;

export function readChanges(answer: string): FilmAnswer | null {
  let raw: unknown;
  try { raw = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)); } catch { return null; }
  if (!plain(raw) || typeof raw.say !== 'string' || !raw.say.trim()) return null;
  const all = list(raw.changes).filter((c): c is FilmChange => plain(c) && typeof c.do === 'string').slice(0, 200);
  const shot = all.find((c) => c.do === 'shot' && typeof c.prompt === 'string')?.prompt as string | undefined;
  return { say: raw.say.trim().slice(0, 400), changes: all.filter((c) => c.do !== 'shot'), ...(shot ? { shot: shot.slice(0, 2000) } : {}) };
}

const ADJUSTS = ['brightness', 'contrast', 'saturate', 'warmth', 'blur', 'vignette'] as const;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Makes the changes it can. What a change says about files, ids and kinds is not listened to. */
export function applyChanges(edit: CreativeEdit, changes: readonly FilmChange[], uid: () => string): { readonly edit: CreativeEdit; readonly done: number } {
  let e = edit, done = 0;
  for (const c of changes) {
    const to = plain(c.set) ? c.set : {};
    const next = ((): CreativeEdit => {
      switch (c.do) {
        case 'clip': return { ...e, clips: e.clips.map((k) => {
          if (k.id !== c.id) return k;
          const adjust = Object.fromEntries(ADJUSTS.flatMap((a) => (a in to ? [[a, to[a]]] : [])));
          const made = readClip({ ...k, ...to, id: k.id, path: k.path, kind: k.kind, sourceDuration: k.sourceDuration, plan: k.plan, still: k.still, motion: k.motion, takes: k.takes, takesOf: k.takesOf, adjust: { ...k.adjust, ...adjust } });
          return !made || same(made, readClip(k)) ? k : made;
        }) };
        case 'order': {
          const order = list(c.ids);
          const clips = order.flatMap((id) => e.clips.filter((k) => k.id === id));
          return clips.length === e.clips.length && new Set(order).size === clips.length ? { ...e, clips } : e;
        }
        case 'split': return typeof c.at === 'number' ? splitAt(e, c.at, null, uid) : e;
        case 'remove': return { ...e, clips: e.clips.filter((k) => k.id !== c.id), layers: e.layers.filter((l) => l.id !== c.id), sounds: e.sounds.filter((s) => s.id !== c.id) };
        case 'text': case 'shape': {
          const base = c.do === 'text' ? { size: 0.1, bold: true, shadow: true, color: '#ffffff', in: 'rise', out: 'fade' } : { w: 0.3, h: 0.3, color: '#ffffff', in: 'fade', out: 'fade' };
          const made = readLayer({ ...base, ...to, id: uid(), kind: c.do, row: 0, group: undefined, caption: undefined });
          return !made || (made.kind === 'text' && !made.text?.trim()) ? e : { ...e, layers: [...e.layers, { ...made, row: freeRow(e.layers, made.at, made.seconds) }] };
        }
        case 'layer': return { ...e, layers: e.layers.map((l) => { const made = l.id === c.id ? readLayer({ ...l, ...to, id: l.id, kind: l.kind, path: l.path, row: l.row, group: l.group, caption: l.caption }) : null; return !made || same(made, readLayer(l)) ? l : made; }) };
        case 'sound': return { ...e, sounds: e.sounds.map((s) => { const made = s.id === c.id ? readSound({ ...s, ...to, id: s.id, path: s.path, row: s.row, sourceDuration: s.sourceDuration }) : null; return !made || same(made, readSound(s)) ? s : made; }) };
        case 'film': { const { shape, background } = readEdit({ shape: to.shape, background: to.background }); return { ...e, ...(shape ? { shape } : {}), ...(background ? { background } : {}) }; }
        default: return e;
      }
    })();
    if (same(next, e)) continue;
    e = follow(e, next.clips.every((k, i) => k === e.clips[i]) && next.clips.length === e.clips.length ? { ...next, clips: e.clips } : next);
    done += 1;
  }
  return { edit: e, done };
}
