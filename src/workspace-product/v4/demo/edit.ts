/**
 * The edit SkimpCode keeps for a take between Stop and Export: trim, cuts, the zoom shots and the captions. Pure: no DOM, no
 * clock. The editor (DemoEditor.tsx) changes it; render.ts plays the take through it.
 *
 * Times are seconds on the take's own timeline (the source). The finished video plays the kept parts back to back, so a
 * source time has an output time only when it is kept.
 */
import { zoomShots, type TakeEvent, type ZoomShot } from './production';

export interface Span { readonly start: number; readonly end: number }

/** One line of burned-in captions, on the source timeline. */
export interface Caption { readonly start: number; readonly end: number; readonly text: string }

export interface DemoEdit {
  readonly trimStart: number;
  readonly trimEnd: number;
  /** Parts removed from the middle. Sorted, never overlapping, always inside the trim. */
  readonly cuts: readonly Span[];
  /** Click shots, found from the take and then changed by hand. Sorted, never overlapping. */
  readonly shots: readonly ZoomShot[];
  readonly captions: readonly Caption[];
}

/** Shortest part the editor keeps, cuts or zooms: shorter ones are refused. */
export const MIN_SPAN = 0.3;

export function initialEdit(events: readonly TakeEvent[], duration: number): DemoEdit {
  return { trimStart: 0, trimEnd: duration, cuts: [], shots: zoomShots(events).map(s => ({ ...s, end: Math.min(s.end, duration) })), captions: [] };
}

/** The parts of the take the finished video plays, in order. */
export function keptSpans(edit: DemoEdit): Span[] {
  const out: Span[] = [];
  let at = edit.trimStart;
  for (const c of edit.cuts) {
    if (c.end <= at || c.start >= edit.trimEnd) continue;
    if (c.start > at) out.push({ start: at, end: Math.min(c.start, edit.trimEnd) });
    at = Math.max(at, c.end);
  }
  if (edit.trimEnd > at) out.push({ start: at, end: edit.trimEnd });
  return out.filter(s => s.end - s.start > 1e-3);
}

export function outputDuration(edit: DemoEdit): number {
  return keptSpans(edit).reduce((sum, s) => sum + (s.end - s.start), 0);
}

/** Output seconds for a source time; a removed time maps to where the video picks up again. */
export function toOutput(edit: DemoEdit, t: number): number {
  let out = 0;
  for (const s of keptSpans(edit)) {
    if (t < s.start) return out;
    if (t <= s.end) return out + (t - s.start);
    out += s.end - s.start;
  }
  return out;
}

/** Where playback should be at source time `t`: `t` itself when kept, else the start of the next kept part (null: the end). */
export function nextKept(edit: DemoEdit, t: number): number | null {
  for (const s of keptSpans(edit)) {
    if (t < s.start) return s.start;
    if (t < s.end - 1e-3) return t;
  }
  return null;
}

export function isKept(edit: DemoEdit, t: number): boolean {
  return keptSpans(edit).some(s => t >= s.start && t < s.end);
}

export function setTrim(edit: DemoEdit, start: number, end: number, duration: number): DemoEdit {
  const s = clamp(start, 0, duration - MIN_SPAN);
  const e = clamp(end, s + MIN_SPAN, duration);
  return { ...edit, trimStart: s, trimEnd: e, cuts: normaliseSpans(edit.cuts, s, e) };
}

/** Cut `length` seconds starting at `at` (inside the trim). Merges with cuts it touches. */
export function addCut(edit: DemoEdit, at: number, length = 2): DemoEdit {
  const start = clamp(at, edit.trimStart, edit.trimEnd - MIN_SPAN);
  const end = Math.min(edit.trimEnd, start + Math.max(MIN_SPAN, length));
  const next = { ...edit, cuts: normaliseSpans([...edit.cuts, { start, end }], edit.trimStart, edit.trimEnd) };
  // A cut may not leave nothing to export.
  return outputDuration(next) < MIN_SPAN ? edit : next;
}

/** Moves or resizes cut `index`; it may not leave the trim, shrink under MIN_SPAN, or run over a neighbour. */
export function setCut(edit: DemoEdit, index: number, start: number, end: number): DemoEdit {
  const lo = index > 0 ? edit.cuts[index - 1]!.end : edit.trimStart;
  const hi = index < edit.cuts.length - 1 ? edit.cuts[index + 1]!.start : edit.trimEnd;
  const span = fitSpan(start, end, lo, hi);
  if (!span) return edit;
  return { ...edit, cuts: edit.cuts.map((c, i) => (i === index ? span : c)) };
}

export function removeCut(edit: DemoEdit, index: number): DemoEdit {
  return { ...edit, cuts: edit.cuts.filter((_, i) => i !== index) };
}

/** A zoom shot at `at`, 2.5 s long, opening where the cursor is (or the middle). Refused where a shot already is. */
export function addShot(edit: DemoEdit, at: number, where: { x: number; y: number } | null, duration: number): DemoEdit {
  const lo = edit.shots.filter(s => s.end <= at).reduce((m, s) => Math.max(m, s.end), 0);
  const next = edit.shots.find(s => s.start > at);
  const hi = next ? next.start : duration;
  if (edit.shots.some(s => at >= s.start && at < s.end)) return edit;
  const span = fitSpan(at, at + 2.5, lo, hi);
  if (!span) return edit;
  const shot: ZoomShot = { ...span, x: where?.x ?? 0.5, y: where?.y ?? 0.5 };
  return { ...edit, shots: [...edit.shots, shot].sort((a, b) => a.start - b.start) };
}

export function setShot(edit: DemoEdit, index: number, patch: Partial<ZoomShot>): DemoEdit {
  const shot = edit.shots[index];
  if (!shot) return edit;
  const lo = index > 0 ? edit.shots[index - 1]!.end : 0;
  const hi = index < edit.shots.length - 1 ? edit.shots[index + 1]!.start : Infinity;
  const span = fitSpan(patch.start ?? shot.start, patch.end ?? shot.end, lo, hi);
  if (!span) return edit;
  const next: ZoomShot = {
    ...shot, ...patch, ...span,
    x: clamp(patch.x ?? shot.x, 0, 1), y: clamp(patch.y ?? shot.y, 0, 1),
    ...(patch.scale !== undefined ? { scale: clamp(patch.scale, 1.1, 4) } : {}),
  };
  return { ...edit, shots: edit.shots.map((s, i) => (i === index ? next : s)) };
}

export function removeShot(edit: DemoEdit, index: number): DemoEdit {
  return { ...edit, shots: edit.shots.filter((_, i) => i !== index) };
}

/** The caption showing at source time `t`, if any. */
export function captionAt(captions: readonly Caption[], t: number): Caption | null {
  for (const c of captions) if (t >= c.start && t < c.end) return c;
  return null;
}

/**
 * Captions from timed words: lines of up to `maxChars`, broken at a pause over 0.6 s or after a full stop, each held until
 * the next starts (at most 1.2 s past its last word). Words the owner cut away are dropped.
 */
export function captionsFromWords(words: readonly { text: string; start: number; end: number }[], maxChars = 42): Caption[] {
  const lines: Caption[] = [];
  let text = '', start = 0, end = 0;
  const flush = () => { if (text.trim()) lines.push({ start, end, text: text.trim() }); text = ''; };
  for (const w of words) {
    const word = w.text.trim();
    if (!word) continue;
    const pause = text && w.start - end > 0.6;
    if (text && (pause || (text + ' ' + word).length > maxChars)) flush();
    if (!text) start = w.start;
    text = text ? `${text} ${word}` : word;
    end = w.end;
    if (/[.!?]$/.test(word)) flush();
  }
  flush();
  return lines.map((c, i) => ({ ...c, end: Math.min(lines[i + 1]?.start ?? Infinity, c.end + 1.2) }));
}

/** Replaces one caption's words (blank removes it). */
export function setCaptionText(edit: DemoEdit, index: number, text: string): DemoEdit {
  const t = text.replace(/\s+/g, ' ').trim().slice(0, 160);
  return { ...edit, captions: t ? edit.captions.map((c, i) => (i === index ? { ...c, text: t } : c)) : edit.captions.filter((_, i) => i !== index) };
}

function normaliseSpans(spans: readonly Span[], lo: number, hi: number): Span[] {
  const sorted = spans.map(s => ({ start: Math.max(lo, s.start), end: Math.min(hi, s.end) })).filter(s => s.end - s.start >= MIN_SPAN - 1e-6).sort((a, b) => a.start - b.start);
  const out: Span[] = [];
  for (const s of sorted) {
    const prev = out[out.length - 1];
    if (prev && s.start <= prev.end) out[out.length - 1] = { start: prev.start, end: Math.max(prev.end, s.end) };
    else out.push(s);
  }
  return out;
}

/** The span moved/shrunk to sit inside [lo, hi], keeping its length when it is only moved; null when it cannot fit. */
function fitSpan(start: number, end: number, lo: number, hi: number): Span | null {
  if (hi - lo < MIN_SPAN) return null;
  let s = Math.max(lo, start), e = Math.min(hi, end);
  if (e - s < MIN_SPAN) {
    if (start < lo) e = Math.min(hi, s + Math.max(MIN_SPAN, end - start));
    else s = Math.max(lo, e - Math.max(MIN_SPAN, end - start));
  }
  if (e - s < MIN_SPAN) return null;
  return { start: s, end: e };
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo));
