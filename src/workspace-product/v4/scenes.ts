/** Shots in the video editor's strip: where each one goes, and how its camera move is asked for. */
import { CAMERA_MOVES, type CameraMove } from '../../../shared/storyboard';

/** A shot the generator is still making. `id` is its board item, and becomes the clip's id when it lands. */
export interface Making {
  readonly id: string;
  readonly prompt: string;
  /** The clip or shot it follows. Missing for the first one. */
  readonly after?: string;
  /** The storyboard clip whose place it takes. */
  readonly replaces?: string;
  /** Asked for with others: the first of the takes. They land as one clip. */
  readonly takes?: string;
  /** A song or a voice, which goes under the film at this time and is no shot. */
  readonly sound?: { readonly at: number };
}
/** What the strip needs to know of a clip. `plan`: the storyboard shot it is. `still`: the picture its video was made from. */
interface StripClip {
  readonly id: string; readonly path?: string; readonly kind?: string;
  readonly start?: number; readonly end?: number; readonly sourceDuration?: number;
  readonly plan?: { readonly film: string; readonly seconds?: number }; readonly still?: string;
  /** A motion graphics clip's recipe. */
  readonly motion?: unknown;
  readonly takes?: readonly { readonly path: string; readonly kind: 'video' | 'image'; readonly seconds: number }[]; readonly takesOf?: string;
}
interface Strip<C extends { readonly id: string }> { readonly clips: readonly C[]; readonly making?: readonly Making[] }

/** The spot after `after`. A shot that has not landed stands in for the one before it; a deleted clip means last. */
function slot(ids: readonly string[], after: string | undefined, making: readonly Making[]): number {
  let at = after;
  for (let n = 0; n <= making.length; n += 1) {
    if (!at) return 0;
    const i = ids.indexOf(at);
    if (i >= 0) return i + 1;
    const waiting = making.find((m) => m.id === at);
    if (!waiting) break;
    at = waiting.after;
  }
  return ids.length;
}

export type StripTile<C> = { readonly id: string; readonly clip: C; /** What is about to take its place. */ readonly making?: Making } | { readonly id: string; readonly clip?: undefined; readonly making: Making };
/** Clips and shots being made, in the order they will play. */
export function shotStrip<C extends { readonly id: string; readonly takesOf?: string }>({ clips, making: all = [] }: Strip<C>): StripTile<C>[] {
  // Takes show as one shot, and not at all once one of them is a clip.
  const making = all.filter((m, i) => !m.sound && (!m.takes || (!clips.some((c) => c.takesOf === m.takes) && all.findIndex((o) => o.takes === m.takes) === i)));
  const over = (id: string) => making.find((m) => m.replaces === id);
  const tiles: StripTile<C>[] = clips.map((clip) => { const m = over(clip.id); return { id: clip.id, clip, ...(m ? { making: m } : {}) }; });
  for (const m of making) if (!clips.some((c) => c.id === m.replaces)) tiles.splice(slot(tiles.map((t) => t.id), m.after, making), 0, { id: m.id, making: m });
  return tiles;
}

/** A new picture or video for a storyboard clip: its place, name and everything set on it stay, words typed meanwhile too. */
function swap<C extends StripClip>(old: C, next: C): C {
  const { still, path: _path, kind: _kind, start: _start, end: _end, sourceDuration: _length, ...kept } = old;
  const { path, kind, sourceDuration, motion } = next;
  // A shot made again is another take of it.
  const take = (c: C) => ({ path: c.path!, kind: 'video' as const, seconds: c.sourceDuration ?? c.end! });
  const takes = !motion && old.kind === 'video' && kind === 'video' && old.path && path ? { takes: [...(old.takes ?? [take(old)]), take(next)] } : {};
  // A motion clip made again at the same length keeps its trim.
  const cut = motion && Math.abs((old.sourceDuration ?? 0) - (sourceDuration ?? 0)) < 0.2 ? { start: old.start, end: Math.min(old.end!, next.end!) } : next;
  const { start, end } = cut;
  return {
    ...next, ...kept, ...takes, path, kind, start, sourceDuration,
    ...(kind === 'image' ? { end: old.plan?.seconds ?? end } : motion ? { end, motion } : { end, still: still ?? old.path }),
  } as C;
}

/** Puts a finished shot in its place. One that was opened from the board first is already there. */
export function landShot<C extends StripClip, E extends Strip<C>>(edit: E, id: string, clip: C): E {
  const making = edit.making ?? [];
  const m = making.find((x) => x.id === id);
  if (!m) return edit;
  const old = edit.clips.find((c) => c.id === m.replaces);
  if (old) {
    return {
      ...edit, making: making.filter((x) => x !== m),
      clips: edit.clips.filter((c) => c === old || !clip.path || c.path !== clip.path).map((c) => (c === old ? swap(old, clip) : c)),
    };
  }
  const mine = m.takes ? edit.clips.find((c) => c.takesOf === m.takes) : undefined;
  if (mine) {
    const take = (c: C) => ({ path: c.path!, kind: c.kind === 'image' ? 'image' as const : 'video' as const, seconds: c.sourceDuration ?? c.end! });
    return { ...edit, making: making.filter((x) => x !== m), clips: edit.clips.map((c) => (c === mine ? { ...c, takes: [...(c.takes ?? [take(c)]), take(clip)] } : c)) };
  }
  const clips = [...edit.clips];
  if (m.takes) clip = { ...clip, takesOf: m.takes };
  if (!clip.path || !clips.some((c) => c.path === clip.path)) clips.splice(slot(clips.map((c) => c.id), m.after, making), 0, clip);
  return { ...edit, clips, making: making.filter((x) => x !== m) };
}

/** A planned film's tile becomes one tile per shot, in film order. */
export function expandFilm<E extends Strip<{ readonly id: string }>>(edit: E, film: string, shots: readonly Making[]): E {
  const making = edit.making ?? [];
  const last = shots.at(-1);
  if (!last || !making.some((m) => m.id === film)) return edit;
  return {
    ...edit,
    making: making.flatMap((m) => {
      if (m.id !== film) return [m.after === film ? { ...m, after: last.id } : m];
      return shots.map(({ id, prompt }, n) => { const after = n ? shots[n - 1]!.id : m.after; return { id, prompt, ...(after ? { after } : {}) }; });
    }),
  };
}

/** A picture of the same film for a redrawn shot to match: the first drawn one that is not the shot itself. */
export function matchFor(clips: readonly StripClip[], film: string, id: string): string | undefined {
  const other = clips.find((c) => c.plan?.film === film && c.id !== id);
  return other?.still ?? other?.path;
}

/** Forgets a shot. What was to follow it follows the one before. */
export function dismissShot<E extends Strip<{ readonly id: string }>>(edit: E, id: string): E {
  const making = edit.making ?? [];
  const gone = making.find((m) => m.id === id);
  if (!gone) return edit;
  return {
    ...edit,
    making: making.filter((m) => m !== gone).map((m) => {
      if (m.after !== id) return m;
      const { after: _, ...rest } = m;
      return gone.after ? { ...rest, after: gone.after } : rest;
    }),
  };
}

export function cameraPrompt(prompt: string, move: CameraMove): string {
  const say = CAMERA_MOVES.find((m) => m.id === move)?.say;
  return say ? `${prompt.trim().replace(/[.\s]+$/, '')}. Camera: ${say}.` : prompt.trim();
}
