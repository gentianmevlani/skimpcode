/** A motion graphics clip: the recipe EOMD's engine plays (electron/eomd), what an agent is asked for one, and what counts as an answer. */
import '../electron/eomd/index.js';

type Params = Readonly<Record<string, unknown>>;
type Path = readonly (string | number)[];
export interface MotionShot { readonly layer: string; readonly dur: number; readonly params: Params; readonly transition?: MotionCut }
interface MotionCut { readonly type: string; readonly dur: number }
export interface MotionPalette { readonly bg: string; readonly ink: string; readonly accent: string; readonly dim: string }
export interface MotionRecipe {
  readonly aspect: string;
  /** How fast things move, 1 as written. Words arrive at the same moment at any speed. */
  readonly speed: number;
  readonly seed: number; readonly bpm: number; readonly palette: MotionPalette; readonly transition: MotionCut;
  readonly shots: readonly MotionShot[];
}
interface MotionStage { setCart(cart: MotionCart, keepTime?: boolean): void; renderAt(t: number): void; advanceTo(t: number): void; info(): { readonly shot: number; readonly local: number; readonly total: number; readonly transition: number } }
type MotionCart = Pick<MotionRecipe, 'seed' | 'bpm' | 'palette' | 'transition' | 'shots'> & { readonly hud: false };
interface Engine {
  readonly layers: Readonly<Record<string, { readonly knobs: Params }>>;
  readonly m3d: { readonly surfaces: Params };
  readonly typeScript: { readonly FX: readonly string[]; readonly ALIAS: Readonly<Record<string, string>>; colorOf(s: unknown): string | null };
  stage(canvas: unknown, cart: MotionCart, options?: { readonly makeCanvas?: (w: number, h: number) => unknown }): MotionStage;
}
export const GEN = (globalThis as unknown as { GEN: Engine }).GEN;

export const MOTION_MODEL = 'eomd-motion';
export const MOTION_SECONDS = [5, 10, 15, 30] as const;
export const MOTION_ASPECTS = ['16:9', '9:16', '1:1'];
/** The engine plays no shot shorter than a second, and half speed doubles that. */
const MIN_SHOT = 2;
const CUTS = ['fade', 'wipe', 'iris', 'cut'];
const BLENDS = ['source-over', 'screen', 'multiply', 'overlay', 'difference', 'lighter'];
export const MOTION_PALETTES: readonly (MotionPalette & { readonly name: string })[] = [
  { name: 'Ember', bg: '#101012', ink: '#efece4', accent: '#ff6b4a', dim: '#5a5a62' },
  { name: 'Paper', bg: '#f1ece1', ink: '#1c1b19', accent: '#e0452b', dim: '#a59f92' },
  { name: 'Survey', bg: '#0c2340', ink: '#e6f0ff', accent: '#ffd100', dim: '#3d5d85' },
  { name: 'Neon', bg: '#07070c', ink: '#dfe6ff', accent: '#ff3d7f', dim: '#2b2f4a' },
  { name: 'Moss', bg: '#050b07', ink: '#b8ffd0', accent: '#3bff8a', dim: '#1f5a35' },
  { name: 'Riso', bg: '#f4efe4', ink: '#1d3fbb', accent: '#ff4f6d', dim: '#b9b2a4' },
];
/** The looks a person can pick. The ones that do not draw words themselves get big words on top. */
export const MOTION_STYLES: readonly { readonly id: string; readonly label: string; /** Nothing to show without words. */ readonly needsWords?: true }[] = [
  { id: 'type', label: 'Big words', needsWords: true },
  { id: 'swarm', label: '3D dots' }, { id: 'tunnel', label: 'Tunnel' }, { id: 'truchet', label: 'Tiles' }, { id: 'halftone', label: 'Print dots' }, { id: 'dust', label: 'Dust', needsWords: true },
  { id: 'depth', label: '3D shapes' }, { id: 'contour', label: 'Map lines' }, { id: 'field', label: 'Flow' }, { id: 'tree', label: 'Branches' },
  { id: 'harmonograph', label: 'Pen drawing' }, { id: 'julia', label: 'Fractal' }, { id: 'reaction', label: 'Coral' },
];

const plain = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const hold = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round = (n: number) => Math.round(n * 1000) / 1000;
const number = (v: unknown, lo: number, hi: number, otherwise: number) => (typeof v === 'number' && Number.isFinite(v) ? hold(v, lo, hi) : otherwise);
const hex = (v: unknown, otherwise: string) => {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return /^#[\da-f]{6}$/.test(s) ? s : /^#[\da-f]{3}$/.test(s) ? `#${[...s.slice(1)].map((c) => c + c).join('')}` : otherwise;
};
const kept = (entries: readonly (readonly [string, unknown])[]) => Object.fromEntries(entries.filter(([, v]) => v !== undefined));

/** One entry of a script, a word list or a timeline: known kinds of values only. */
function readEntry(raw: Record<string, unknown>): Record<string, unknown> {
  const { FX, ALIAS, colorOf } = GEN.typeScript;
  return kept(Object.entries(raw).slice(0, 24).map(([key, v]) => {
    if (TIMES.has(key)) return [key, typeof v === 'number' && Number.isFinite(v) ? hold(v, 0, 60) : key === 't' ? 0 : undefined];
    if (key === 'text') return [key, typeof v === 'string' ? v.slice(0, 120) : undefined];
    if (key === 'fx') { const s = String(v).toLowerCase(); return [key, FX.includes(s) ? s : ALIAS[s]]; }
    if (key === 'color' || key === 'bg') return [key, (key === 'bg' && v === 'none' ? 'none' : colorOf(v)) ?? undefined];
    if (key === 'arrive') return [key, (GEN.layers.letters!.knobs.arrive as { options: unknown[] }).options.includes(v) ? v : undefined];
    if (key === 'caseMode') return [key, v === 'caps' || v === 'lower' ? v : undefined];
    if (key === 'shape') return [key, typeof v === 'string' && (v in GEN.m3d.surfaces || ['warp', 'cloud', 'burst', 'floor', 'word'].includes(v)) ? v : undefined];
    if (key === 'words') return [key, Array.isArray(v) ? v.filter((n) => typeof n === 'number' && Number.isFinite(n)).slice(0, 40).map((n) => hold(n, 0, 60)) : undefined];
    if (key === 'parts') return [key, Array.isArray(v) ? v.filter(plain).slice(0, 4).map(readEntry) : undefined];
    return [key, typeof v === 'number' && Number.isFinite(v) ? hold(v, -20, 20) : undefined];
  }));
}
/** Entries hold their times under these names, in seconds from the start of the shot. */
const TIMES = new Set(['t', 'dur', 'out', 'reveal', 'hold', 'approach', 'pass']);
const LISTS = new Set(['script', 'words', 'keys']);

/** A shot's settings, each held to the range its layer gives it. Null when the shot would show the engine's sample words or nothing. */
function readParams(layer: string, raw: unknown, inStack = false): Params | null {
  const given = plain(raw) ? raw : {};
  if (layer === 'stack') {
    if (inStack || !Array.isArray(given.layers) || !given.layers.length || given.layers.length > 3) return null;
    const layers = given.layers.map((k, i) => {
      const params = plain(k) && typeof k.layer === 'string' && Object.hasOwn(GEN.layers, k.layer) ? readParams(k.layer, k.params, true) : null;
      // Words over a picture must not paint over it.
      const clear = i && params && 'backdrop' in GEN.layers[k.layer]!.knobs;
      return params && { layer: k.layer, params: clear ? { ...params, backdrop: 0 } : params, ...(BLENDS.includes(k.blend) ? { blend: k.blend } : {}), ...(typeof k.alpha === 'number' ? { alpha: number(k.alpha, 0, 1, 1) } : {}) };
    });
    return layers.every(Boolean) ? { layers } : null;
  }
  const params = kept(Object.entries(GEN.layers[layer]!.knobs).map(([name, spec]) => {
    const v = given[name];
    if (name === 'font' || v === undefined || v === null) return [name, undefined];
    if (LISTS.has(name)) return [name, Array.isArray(v) ? v.filter(plain).slice(0, 40).map((e) => ({ t: 0, ...readEntry(e) })) : undefined];
    if (Array.isArray(spec) && typeof spec[0] === 'number') return [name, typeof v === 'boolean' ? Number(v) : typeof v === 'number' && Number.isFinite(v) ? hold(v, spec[1], spec[2]) : undefined];
    if (Array.isArray(spec)) return [name, Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s in GEN.m3d.surfaces).slice(0, 8) : undefined];
    if (plain(spec)) return [name, (spec.options as unknown[]).includes(v) ? v : undefined];
    // Only these two do not start a new line at a slash.
    return [name, typeof v === 'string' ? (layer === 'dust' || layer === 'halftone' ? v.replaceAll('/', ' ') : v).slice(0, 120) : undefined];
  }));
  const blank = (v: unknown) => !String(v ?? '').replace(/[/\s]/g, '');
  const empty = layer === 'type' || layer === 'letters' ? !((params.script as Params[]) ?? []).some((e) => !blank(e.text))
    : layer === 'swarm' ? !(params.keys as unknown[] | undefined)?.length || (params.keys as Params[]).some((k) => [k, ...((k.parts as Params[]) ?? [])].some((p) => p.shape === 'word' && blank(p.text)))
    : layer === 'dust' ? blank(params.word) : layer === 'army' ? blank(params.text)
    : layer === 'halftone' && params.field === 'text' && blank(params.text);
  return empty ? null : params;
}

/** The same settings with every moment in them `by` times as late. */
function stretch(params: Params, by: number): Params {
  if (by === 1) return params;
  const entry = (e: Params): Params => Object.fromEntries(Object.entries(e).map(([k, v]) => [k,
    TIMES.has(k) ? round((v as number) * by) : k === 'words' ? (v as number[]).map((n) => round(n * by)) : v]));
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k,
    LISTS.has(k) ? (v as Params[]).map(entry) : k === 'layers' ? (v as MotionShot[]).map((l) => ({ ...l, params: stretch(l.params, by) })) : v]));
}

/** Makes the shots last `seconds` together, each long enough to play. Null when there are too many. */
function fit(shots: readonly MotionShot[], seconds: number): MotionShot[] | null {
  if (shots.length * MIN_SHOT > seconds) return null;
  const total = shots.reduce((n, s) => n + s.dur, 0);
  const lengths = shots.map((s) => Math.max(MIN_SHOT, round((s.dur * seconds) / total)));
  // What the short ones were given comes off the longest.
  for (let over = round(lengths.reduce((a, b) => a + b, 0) - seconds); over; over = round(lengths.reduce((a, b) => a + b, 0) - seconds)) {
    const i = lengths.indexOf(Math.max(...lengths));
    lengths[i] = Math.max(MIN_SHOT, round(lengths[i]! - over));
  }
  return shots.map((s, i) => (lengths[i] === s.dur ? s : { ...s, dur: lengths[i]!, params: stretch(s.params, lengths[i]! / s.dur) }));
}

/** An agent's answer, a saved recipe or one a page sent, or null when it is not one that plays. */
export function readMotion(raw: unknown, seconds?: number, aspect?: string): MotionRecipe | null {
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch { return null; }
  }
  if (!plain(raw) || !Array.isArray(raw.shots) || !raw.shots.length) return null;
  const cut = (v: unknown): MotionCut | undefined => (plain(v) && CUTS.includes(String(v.type)) ? { type: String(v.type), dur: number(v.dur, 0, 2, 0.8) } : undefined);
  const shots = raw.shots.map((s): MotionShot | null => {
    if (!plain(s) || typeof s.layer !== 'string' || !Object.hasOwn(GEN.layers, s.layer)) return null;
    const params = readParams(s.layer, s.params);
    const transition = cut(s.transition);
    return params && { layer: s.layer, dur: number(s.dur, 0.1, 60, 4), params, ...(transition ? { transition } : {}) };
  });
  if (shots.some((s) => !s)) return null;
  const total = shots.reduce((n, s) => n + s!.dur, 0);
  const fitted = fit(shots as MotionShot[], seconds ?? MOTION_SECONDS.reduce((a, b) => (Math.abs(b - total) < Math.abs(a - total) ? b : a)));
  if (!fitted) return null;
  const colors = plain(raw.palette) ? raw.palette : {};
  const { name: _name, ...standard } = MOTION_PALETTES[0]!;
  return {
    aspect: [aspect, raw.aspect].find((a): a is string => MOTION_ASPECTS.includes(a as string)) ?? '16:9',
    speed: number(raw.speed, 0.5, 2, 1), seed: Math.round(number(raw.seed, 0, 9999, 1)), bpm: number(raw.bpm, 50, 180, 110),
    palette: { bg: hex(colors.bg, standard.bg), ink: hex(colors.ink, standard.ink), accent: hex(colors.accent, standard.accent), dim: hex(colors.dim, standard.dim) },
    transition: cut(raw.transition) ?? { type: 'fade', dur: 0.8 }, shots: fitted,
  };
}

export const motionSeconds = (r: Pick<MotionRecipe, 'shots'>) => Math.round(r.shots.reduce((n, s) => n + s.dur, 0));
/** The lengths a recipe can be given. */
export const motionLengths = (r: MotionRecipe) => MOTION_SECONDS.filter((s) => r.shots.length * MIN_SHOT <= s);
export const withSeconds = (r: MotionRecipe, seconds: number): MotionRecipe => ({ ...r, shots: fit(r.shots, seconds) ?? r.shots });

/** What the engine plays: the clip begins on its first picture and ends on its last, with no labels drawn over it. */
export function toCart(r: MotionRecipe): MotionCart {
  return {
    hud: false, seed: r.seed, bpm: r.bpm, palette: r.palette, transition: r.transition,
    shots: r.shots.map((s, i) => ({ ...s, dur: s.dur * r.speed, params: stretch(s.params, r.speed), ...(i ? {} : { transition: { type: 'cut', dur: 0 } }) })),
  };
}

/** Every piece of text a clip shows, and where it is in the recipe. */
export function motionWords(r: Pick<MotionRecipe, 'shots'>): { readonly path: Path; readonly text: string }[] {
  const found: { path: Path; text: string }[] = [];
  const look = (v: unknown, path: Path) => {
    if (Array.isArray(v)) v.forEach((x, i) => look(x, [...path, i]));
    else if (plain(v)) for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string') { if (k === 'word' || (k === 'text' && (v.field === undefined || v.field === 'text'))) found.push({ path: [...path, k], text: x }); } else look(x, [...path, k]);
    }
  };
  look(r.shots, []);
  return found;
}
export function setMotionWord(r: MotionRecipe, path: Path, text: string): MotionRecipe {
  const put = (v: unknown, [key, ...rest]: Path): unknown => {
    if (key === undefined) return text;
    if (Array.isArray(v)) return v.map((x, i) => (i === key ? put(x, rest) : x));
    return { ...(v as Params), [key]: put((v as Params)[key], rest) };
  };
  return { ...r, shots: put(r.shots, path) as MotionShot[] };
}

/** The look of a shot. Words laid over a picture are not a look of their own. */
export const styleOf = (s: MotionShot): string => (s.layer === 'stack' ? (s.params.layers as MotionShot[])[0]!.layer : s.layer);

/** The same shot in another look, saying `said`. */
export function restyle(shot: MotionShot, style: string, said: readonly string[]): MotionShot {
  const words = said.length || !MOTION_STYLES.find((s) => s.id === style)?.needsWords ? said : ['YOUR WORDS'];
  const each = shot.dur / Math.max(1, words.length);
  const at = (n: number, late = 0.3) => round(n * each + late);
  const script = words.map((text, n) => ({ t: at(n), dur: round(each - 0.6), text, fx: ['slam', 'cascade', 'zoom', 'spin'][n % 4]! }));
  const own: Readonly<Record<string, () => Params>> = {
    type: () => ({ script }),
    letters: () => ({ script: words.map((text, n) => ({ t: at(n), dur: round(each - 0.6), text, arrive: ['rise', 'flip', 'drop', 'spin'][n % 4]! })) }),
    army: () => ({ text: words.join('/') }),
    swarm: () => ({ keys: [{ t: 0, shape: 'warp' }, ...(words.length ? words.map((text, n) => ({ t: at(n, 0.5), shape: 'word', text })) : [{ t: 0.5, shape: 'sphere' }])] }),
    tunnel: () => (words.length ? { words: words.map((text, n) => ({ text, t: at(n, Math.min(1.4, each * 0.4)), approach: 1.2, hold: round(each * 0.35) })) } : {}),
    truchet: () => (words.length ? { cell: 48, words: words.map((text, n) => ({ text, t: at(n), out: at(n + 1, -0.3), reveal: 0.7 })) } : {}),
    halftone: () => (words.length ? { field: 'text', text: words[0]!.replaceAll('/', ' '), cell: 16 } : {}),
    // It holds 14 letters: whole words when they fit.
    dust: () => ({ word: /^.{1,14}(?!\S)/.exec(words[0]!.replaceAll('/', ' '))?.[0].trim() || words[0]!.slice(0, 14), mode: 'explode', hold: 0.8, burst: 3 }),
  };
  const { transition } = shot;
  const make = (layer: string, params: Params): MotionShot => ({ layer, dur: shot.dur, params, ...(transition ? { transition } : {}) });
  if (own[style]) return make(style, own[style]());
  return words.length ? make('stack', { layers: [{ layer: style, params: {} }, { layer: 'type', params: { backdrop: 0, script } }] }) : make(style, {});
}

export const motionPrompt = (idea: string, seconds: number, aspect: string) => `You design short motion graphics clips. A program draws them from a JSON recipe. Write the recipe of a ${seconds} second, ${aspect} clip for this request: ${JSON.stringify(idea)}.
Reply with only JSON: {"palette": {"bg": "#hex", "ink": "#hex", "accent": "#hex", "dim": "#hex"}, "bpm": 60-160, "seed": 0-999, "transition": {"type": "fade" | "wipe" | "iris" | "cut", "dur": 0.4-1.2}, "shots": [{"layer": string, "dur": seconds, "params": {}}]}
- 1 to ${Math.min(5, Math.floor(seconds / 3))} shots whose "dur" add up to ${seconds}, each at least ${MIN_SHOT}. One strong idea beats many. End on the picture or words that matter most.
- "ink" and "accent" stand out clearly from "bg". Follow colors the request names.
- Words come from the request. Never invent prices, dates, names or claims. Show 1 to 3 short words at a time, spelled exactly. "/" starts a new line.
- Every "t" is in seconds from the start of its own shot, and words stay up long enough to read: 1.2 seconds or more, and 1.5 after they arrive at the end of the clip.
Layers and their params (leave a param out for its default):
- type: big moving words. {"script": [{"t": 0.3, "dur": 1.6, "text": "BIG/NEWS", "fx": "slam", "bg": "#hex"}]}. "bg" floods the screen with a color. fx: slam, whisper, stretch, cascade, scatter, type (typewriter), wave, spin, zoom, stack (lines), orbit, shake, line (word by word), outline, drip.
- swarm: thousands of 3D dots that fly from one formation to the next. {"keys": [{"t": 0, "shape": "warp"}, {"t": 1, "shape": "word", "text": "HELLO"}], "links": 0-1, "orbit": degrees a second}. shapes: warp (stars rushing past), cloud, burst, floor, word, sphere, torus, knot, vase, cylinder, sheet, curl. Dots need 1.9 seconds to arrive, so leave 3 or more between keys.
- tunnel: flying down a tunnel. {"style": "wire" | "dots" | "checker", "sides": 3-64, "speed": 1-6, "words": [{"text": "FAST", "t": 1.6, "approach": 1.4, "hold": 1.4}]}. A word is in front of you at "t".
- truchet: a maze of curved tiles that flip to spell words. {"cell": 40-60, "words": [{"text": "PLAY", "t": 0.6, "out": 4, "reveal": 0.8}]}. Short words only.
- halftone: printed dots. {"field": "text" | "ripples" | "rings" | "noise", "text": "SALE", "cell": 14-26}
- dust: a word bursts into colored powder, or powder gathers into it. {"word": "up to 14 letters", "mode": "explode" | "assemble"}. Needs 8 seconds.
- depth: a turning 3D mesh. {"shapes": ["sphere", "torus", "knot"], "hold": 2.5, "morph": 1.5, "spinY": -60 to 60}. Also vase, sheet, curl, plane, cylinder.
- contour: map lines. {"levels": 8-30, "scale": 1-5, "speed": 0.05-0.3}
- field: streams of particles. {"count": 1000-3000, "speed": 60-200, "scale": 1-5, "swirl": 1-4}
- tree: a branching tree that grows, or a mandala. {"arms": 1-12, "depth": 8-11, "grow": seconds, "leaves": 0-1}
- harmonograph: a pen drawing. {"period": the shot's dur, "rotary": 0-3}
- julia: a folding fractal. {"speed": 0.05-0.3, "bands": 2-8}
- reaction: living patterns. {"pattern": "coral" | "mitosis" | "maze" | "worms" | "spots" | "waves" | "fingerprint"}
- stack: words over a picture. {"layers": [{"layer": "contour", "params": {}}, {"layer": "type", "params": {"backdrop": 0, "script": [...]}}]}`;
