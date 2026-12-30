// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
/**
 * Selection on the board as pure functions over the document: what a marquee catches, where a group sits, how it
 * moves, aligns and distributes, and the smart guides a drag snaps to. CanvasView calls these; nothing here touches DOM.
 */
import { newId, strokeBounds, translateStroke, type BoardDocument, type BoardObject, type Bounds, type Pos, type Stroke } from './board-model';

export type Element = Stroke | BoardObject;
export const isStroke = (item: Element): item is Stroke => 'points' in item;
export const elementBounds = (item: Element): Bounds => (isStroke(item) ? strokeBounds(item) : item);

export function elementsById(doc: BoardDocument): Map<string, Element> {
  return new Map<string, Element>([...doc.strokes, ...doc.objects].map(item => [item.id, item]));
}

/** The box around several elements, or null when none of the ids exist. */
export function selectionBounds(doc: BoardDocument, ids: readonly string[]): Bounds | null {
  const byId = elementsById(doc), boxes = ids.flatMap(id => { const item = byId.get(id); return item ? [elementBounds(item)] : []; });
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}

const overlaps = (a: Bounds, b: Bounds) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Every element the marquee touches, in layer order. A corner-to-corner drag in either direction works. */
export function marqueeHits(doc: BoardDocument, from: Pos, to: Pos): string[] {
  const box: Bounds = { x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), w: Math.abs(to.x - from.x), h: Math.abs(to.y - from.y) };
  const byId = elementsById(doc);
  return doc.layers.filter(id => { const item = byId.get(id); return !!item && overlaps(box, elementBounds(item)); });
}

export function translateMany(doc: BoardDocument, ids: readonly string[], dx: number, dy: number): BoardDocument {
  if (!ids.length || (!dx && !dy)) return doc;
  const set = new Set(ids);
  return { ...doc,
    objects: doc.objects.map(o => set.has(o.id) && !o.locked ? { ...o, x: o.x + dx, y: o.y + dy } : o),
    strokes: doc.strokes.map(s => set.has(s.id) && !s.locked ? translateStroke(s, dx, dy) : s) };
}

export function deleteMany(doc: BoardDocument, ids: readonly string[]): BoardDocument {
  const set = new Set(ids);
  return { ...doc, objects: doc.objects.filter(o => !set.has(o.id) || o.locked), strokes: doc.strokes.filter(s => !set.has(s.id) || s.locked) };
}

/** Copies of the elements, offset so they show, unlocked and selectable; the new ids come back in the same order. */
export function duplicateMany(doc: BoardDocument, ids: readonly string[], offset = 24): { doc: BoardDocument; ids: string[] } {
  const byId = elementsById(doc), made: string[] = [], objects: BoardObject[] = [], strokes: Stroke[] = [];
  for (const id of doc.layers.filter(id => ids.includes(id))) {
    const item = byId.get(id); if (!item) continue;
    const copy = newId(); made.push(copy);
    if (isStroke(item)) strokes.push({ ...translateStroke(item, offset, offset), id: copy, locked: false });
    else objects.push({ ...item, id: copy, x: item.x + offset, y: item.y + offset, locked: false });
  }
  return { doc: { ...doc, objects: [...doc.objects, ...objects], strokes: [...doc.strokes, ...strokes] }, ids: made };
}

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';

/** Line the elements up on one edge or centre of their shared box. Locked ones stay and still count toward the box. */
export function alignMany(doc: BoardDocument, ids: readonly string[], mode: AlignMode): BoardDocument {
  const box = selectionBounds(doc, ids); if (!box || ids.length < 2) return doc;
  const byId = elementsById(doc);
  let next = doc;
  for (const id of ids) {
    const item = byId.get(id); if (!item || item.locked) continue;
    const b = elementBounds(item);
    const dx = mode === 'left' ? box.x - b.x : mode === 'center' ? box.x + box.w / 2 - (b.x + b.w / 2) : mode === 'right' ? box.x + box.w - (b.x + b.w) : 0;
    const dy = mode === 'top' ? box.y - b.y : mode === 'middle' ? box.y + box.h / 2 - (b.y + b.h / 2) : mode === 'bottom' ? box.y + box.h - (b.y + b.h) : 0;
    next = translateMany(next, [id], dx, dy);
  }
  return next;
}

/** Even gaps between three or more elements along one axis; the outermost two stay where they are. */
export function distributeMany(doc: BoardDocument, ids: readonly string[], axis: 'x' | 'y'): BoardDocument {
  const byId = elementsById(doc), items = ids.flatMap(id => { const item = byId.get(id); return item ? [{ id, box: elementBounds(item), locked: item.locked === true }] : []; });
  if (items.length < 3) return doc;
  const size = axis === 'x' ? 'w' : 'h';
  const sorted = [...items].sort((a, b) => a.box[axis] - b.box[axis]);
  const first = sorted[0]!, last = sorted[sorted.length - 1]!;
  const span = last.box[axis] + last.box[size] - first.box[axis], used = sorted.reduce((sum, item) => sum + item.box[size], 0);
  const gap = (span - used) / (sorted.length - 1);
  let at = first.box[axis], next = doc;
  for (const item of sorted) {
    if (!item.locked && item !== first && item !== last) next = translateMany(next, [item.id], axis === 'x' ? at - item.box.x : 0, axis === 'y' ? at - item.box.y : 0);
    at += item.box[size] + gap;
  }
  return next;
}

export interface Guide { readonly axis: 'x' | 'y'; readonly at: number; readonly from: number; readonly to: number }
export interface Snap { readonly dx: number; readonly dy: number; readonly guides: readonly Guide[] }

/**
 * Where a moving box wants to land: its edges and centre snap to the edges and centres of the other boxes when within
 * `threshold`, with a guide line drawn across both. One correction per axis, the closest wins.
 */
export function smartSnap(moving: Bounds, others: readonly Bounds[], threshold: number): Snap {
  const lines = (b: Bounds, axis: 'x' | 'y') => axis === 'x' ? [b.x, b.x + b.w / 2, b.x + b.w] : [b.y, b.y + b.h / 2, b.y + b.h];
  let dx = 0, dy = 0, bestX = threshold + 1e-9, bestY = threshold + 1e-9;
  const guides: Guide[] = [];
  let guideX: Guide | null = null, guideY: Guide | null = null;
  for (const other of others) {
    for (const mine of lines(moving, 'x')) for (const theirs of lines(other, 'x')) {
      const d = Math.abs(theirs - mine);
      if (d < bestX) { bestX = d; dx = theirs - mine; guideX = { axis: 'x', at: theirs, from: Math.min(moving.y, other.y), to: Math.max(moving.y + moving.h, other.y + other.h) }; }
    }
    for (const mine of lines(moving, 'y')) for (const theirs of lines(other, 'y')) {
      const d = Math.abs(theirs - mine);
      if (d < bestY) { bestY = d; dy = theirs - mine; guideY = { axis: 'y', at: theirs, from: Math.min(moving.x, other.x), to: Math.max(moving.x + moving.w, other.x + other.w) }; }
    }
  }
  if (guideX) guides.push({ ...guideX, from: Math.min(guideX.from, moving.y + dy), to: Math.max(guideX.to, moving.y + moving.h + dy) });
  if (guideY) guides.push({ ...guideY, from: Math.min(guideY.from, moving.x + dx), to: Math.max(guideY.to, moving.x + moving.w + dx) });
  return { dx, dy, guides };
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
export const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** A box resized from one of eight handles by a pointer delta; Shift keeps the proportions. Never thinner than 8. */
export function resizeFrom(from: Bounds, handle: Handle, dx: number, dy: number, lockAspect = false): Bounds {
  let { x, y, w, h } = from;
  if (handle.includes('e')) w = from.w + dx;
  if (handle.includes('s')) h = from.h + dy;
  if (handle.includes('w')) { w = from.w - dx; x = from.x + dx; }
  if (handle.includes('n')) { h = from.h - dy; y = from.y + dy; }
  if (lockAspect && from.w > 0 && from.h > 0) {
    const ratio = from.w / from.h, corner = handle.length === 2;
    if (corner ? Math.abs(w - from.w) >= Math.abs(h - from.h) * ratio : handle === 'e' || handle === 'w') h = w / ratio; else w = h * ratio;
    if (handle.includes('w')) x = from.x + from.w - w;
    if (handle.includes('n')) y = from.y + from.h - h;
    if (handle === 'n' || handle === 's') x = from.x + (from.w - w) / 2;
    if (handle === 'e' || handle === 'w') y = from.y + (from.h - h) / 2;
  }
  if (w < 8) { if (handle.includes('w')) x = from.x + from.w - 8; w = 8; }
  if (h < 8) { if (handle.includes('n')) y = from.y + from.h - 8; h = 8; }
  return { x, y, w, h };
}

/** Clipboard payload for copy and paste inside the board (and between its tabs). */
export interface BoardClipboard { readonly version: 1; readonly objects: readonly BoardObject[]; readonly strokes: readonly Stroke[] }
export function copyMany(doc: BoardDocument, ids: readonly string[]): BoardClipboard {
  const set = new Set(ids), byId = elementsById(doc), ordered = doc.layers.filter(id => set.has(id)).map(id => byId.get(id)!).filter(Boolean);
  return { version: 1, objects: ordered.filter((item): item is BoardObject => !isStroke(item)), strokes: ordered.filter(isStroke) };
}
/** Pasted elements get fresh ids and sit `offset` from where they were copied; the ids come back for selection. */
export function pasteMany(doc: BoardDocument, clip: BoardClipboard, offset = 24): { doc: BoardDocument; ids: string[] } {
  const ids: string[] = [];
  const objects = clip.objects.map(o => { const id = newId(); ids.push(id); return { ...o, id, x: o.x + offset, y: o.y + offset, locked: false }; });
  const strokes = clip.strokes.map(s => { const id = newId(); ids.push(id); return { ...translateStroke(s, offset, offset), id, locked: false }; });
  return { doc: { ...doc, objects: [...doc.objects, ...objects], strokes: [...doc.strokes, ...strokes] }, ids };
}
