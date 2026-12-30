// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
export type CanvasTool = 'select' | 'pan' | 'pen' | 'marker' | 'eraser' | 'rectangle' | 'ellipse' | 'diamond' | 'triangle' | 'line' | 'arrow' | 'text' | 'note';
import { parseImageAdjustments, type CanvasImageAdjustments } from '../../shared/canvas-images';
export type ObjectKind = 'rectangle' | 'ellipse' | 'diamond' | 'triangle' | 'line' | 'arrow' | 'text' | 'note' | 'image';
/** Outline pattern for shapes, lines and arrows. */
export type DashStyle = 'solid' | 'dashed' | 'dotted';
export const DASH_STYLES: readonly DashStyle[] = ['solid', 'dashed', 'dotted'];
export interface Pos { readonly x: number; readonly y: number }
export interface Bounds extends Pos { readonly w: number; readonly h: number }
export interface Stroke {
  readonly id: string;
  readonly tool: 'pen' | 'marker';
  readonly points: readonly number[];
  readonly color?: string;
  readonly width?: number;
  readonly locked?: boolean;
}
export interface DrawingStyle { readonly color: string; readonly fill: string; readonly width: number; readonly fontSize: number }
export interface BoardObject extends Bounds, DrawingStyle {
  readonly id: string;
  readonly kind: ObjectKind;
  readonly text: string;
  readonly locked: boolean;
  readonly flipX?: boolean;
  readonly flipY?: boolean;
  readonly imageId?: string;
  readonly adjustments?: CanvasImageAdjustments;
  /** Outline pattern; solid when absent. */
  readonly dash?: DashStyle;
  /** 0..1; fully opaque when absent. */
  readonly opacity?: number;
}
export interface CardPosition extends Pos { readonly w?: number }
export interface BoardDocument {
  readonly version: 1;
  readonly strokes: readonly Stroke[];
  readonly objects: readonly BoardObject[];
  readonly layers: readonly string[];
  readonly moved: Readonly<Record<string, CardPosition>>;
  readonly adjustments: Readonly<Record<string, CanvasImageAdjustments>>;
}
export interface BoardHistory { readonly past: readonly BoardDocument[]; readonly present: BoardDocument; readonly future: readonly BoardDocument[] }
export const BOARD_KEY = 'wholestack.canvas.board.v1';
export const DEFAULT_STYLE: DrawingStyle = { color: '#737373', fill: 'transparent', width: 3, fontSize: 24 };
export const EMPTY_BOARD: BoardDocument = { version: 1, strokes: [], objects: [], layers: [], moved: {}, adjustments: {} };
export const strokeWidth = (stroke: Stroke) => stroke.width ?? (stroke.tool === 'marker' ? 16 : 3);
export const newId = () => `drawing-${crypto.randomUUID()}`;
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1_000_000;
export const validColor = (value: unknown): value is string => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const kinds: readonly string[] = ['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'arrow', 'text', 'note', 'image'];

/** Local board data is validated before it reaches SVG or geometry calculations. */
export function parseBoard(raw: unknown): BoardDocument {
  if (!record(raw) || raw.version !== 1) return EMPTY_BOARD;
  const used = new Set<string>();
  const claim = (id: unknown) => typeof id === 'string' && id.length > 0 && id.length < 150 && !used.has(id) && (used.add(id), true);
  const strokes: Stroke[] = [];
  for (const value of Array.isArray(raw.strokes) ? raw.strokes : []) {
    if (!record(value) || !['pen', 'marker'].includes(String(value.tool)) || !Array.isArray(value.points) || value.points.length < 2 || value.points.length % 2 || !value.points.every(finite) || !claim(value.id)) continue;
    strokes.push({ id: value.id as string, tool: value.tool as Stroke['tool'], points: value.points,
      ...(validColor(value.color) ? { color: value.color } : {}),
      ...(finite(value.width) ? { width: Math.max(1, Math.min(40, value.width)) } : {}), locked: value.locked === true });
  }
  const objects: BoardObject[] = [];
  for (const value of Array.isArray(raw.objects) ? raw.objects : []) {
    if (!record(value) || !kinds.includes(String(value.kind)) || ![value.x, value.y, value.w, value.h].every(finite) || !claim(value.id)) continue;
    if (value.kind === 'image' && (typeof value.imageId !== 'string' || !/^[a-z0-9-]{8,80}$/i.test(value.imageId))) continue;
    objects.push({ id: value.id as string, kind: value.kind as ObjectKind, x: value.x as number, y: value.y as number,
      w: Math.max(8, Math.min(10000, value.w as number)), h: Math.max(8, Math.min(10000, value.h as number)),
      color: validColor(value.color) ? value.color : DEFAULT_STYLE.color,
      fill: validColor(value.fill) ? value.fill : 'transparent',
      width: finite(value.width) ? Math.max(1, Math.min(40, value.width)) : 3,
      fontSize: finite(value.fontSize) ? Math.max(8, Math.min(120, value.fontSize)) : 24,
      text: typeof value.text === 'string' ? value.text.slice(0, 10000) : '', locked: value.locked === true,
      flipX: value.flipX === true, flipY: value.flipY === true,
      ...(DASH_STYLES.includes(value.dash as DashStyle) && value.dash !== 'solid' ? { dash: value.dash as DashStyle } : {}),
      ...(finite(value.opacity) && value.opacity >= 0 && value.opacity < 1 ? { opacity: value.opacity } : {}),
      ...(value.kind === 'image' ? { imageId: value.imageId as string, adjustments: parseImageAdjustments(value.adjustments) ?? undefined } : {}) });
  }
  const moved: Record<string, CardPosition> = {};
  for (const [id, value] of Object.entries(record(raw.moved) ? raw.moved : {})) {
    if (id === '__proto__' || id === 'constructor' || !record(value) || !finite(value.x) || !finite(value.y)) continue;
    moved[id] = { x: value.x, y: value.y, ...(finite(value.w) ? { w: Math.max(100, Math.min(2000, value.w)) } : {}) };
  }
  const ids = new Set([...strokes, ...objects].map(item => item.id));
  const layers = [...new Set([...(Array.isArray(raw.layers) ? raw.layers.filter((id): id is string => typeof id === 'string' && ids.has(id)) : []), ...ids])];
  const adjustments: Record<string, CanvasImageAdjustments> = {};
  for (const [id, value] of Object.entries(record(raw.adjustments) ? raw.adjustments : {})) { const parsed = parseImageAdjustments(value); if (parsed && /^[a-z0-9-]{8,80}$/i.test(id)) adjustments[id] = parsed; }
  return { version: 1, strokes, objects, layers, moved, adjustments };
}

export function loadBoard(storage: Pick<Storage, 'getItem'>, key: string = BOARD_KEY): BoardDocument {
  const read = (name: string): unknown => { try { return JSON.parse(storage.getItem(name) ?? 'null'); } catch { return null; } };
  const stored = read(key);
  if (record(stored) && stored.version === 1) return parseBoard(stored);
  // A tab other than the first starts empty; only the first one carries the boards saved before there were tabs.
  if (key !== BOARD_KEY) return EMPTY_BOARD;
  return parseBoard({ version: 1, strokes: read('wholestack.canvas.strokes'), moved: read('wholestack.canvas.positions') });
}

/** Cards moving to another canvas keep their image edits. They take a fresh place there, clear of that canvas's own cards. */
export function carryAdjustments(from: BoardDocument, to: BoardDocument, cardIds: readonly string[]): BoardDocument {
  const carried = Object.fromEntries(cardIds.filter((id) => from.adjustments[id] && !to.adjustments[id]).map((id) => [id, from.adjustments[id]!]));
  return Object.keys(carried).length ? { ...to, adjustments: { ...to.adjustments, ...carried } } : to;
}

export function commit(history: BoardHistory, next: BoardDocument): BoardHistory {
  if (next === history.present) return history;
  const ids = new Set([...next.strokes, ...next.objects].map(item => item.id));
  const layers = [...new Set([...next.layers.filter(id => ids.has(id)), ...ids])];
  return { past: [...history.past.slice(-79), history.present], present: { ...next, layers }, future: [] };
}
export function undo(history: BoardHistory): BoardHistory {
  const previous = history.past.at(-1);
  return previous ? { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] } : history;
}
export function redo(history: BoardHistory): BoardHistory {
  const next = history.future[0];
  return next ? { past: [...history.past, history.present], present: next, future: history.future.slice(1) } : history;
}

/** Holding Shift while drawing: squares and circles stay square, lines and arrows snap to 45 degrees. */
export function constrainDrag(kind: ObjectKind, start: Pos, end: Pos): Pos {
  const dx = end.x - start.x, dy = end.y - start.y;
  if (kind === 'line' || kind === 'arrow') {
    const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), length = Math.hypot(dx, dy);
    return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
  }
  const size = Math.max(Math.abs(dx), Math.abs(dy));
  return { x: start.x + Math.sign(dx || 1) * size, y: start.y + Math.sign(dy || 1) * size };
}
/** The dash pattern for an outline width, as SVG and Canvas2D both take it. */
export function dashArray(dash: DashStyle | undefined, width: number): number[] {
  return dash === 'dashed' ? [width * 4, width * 3] : dash === 'dotted' ? [Math.max(.5, width * .1), width * 2.2] : [];
}
export function objectFromDrag(kind: ObjectKind, start: Pos, end: Pos, style: DrawingStyle, id = newId()): BoardObject {
  const simple = kind === 'text' || kind === 'note';
  return { ...style, id, kind, x: simple ? start.x : Math.min(start.x, end.x), y: simple ? start.y : Math.min(start.y, end.y),
    w: simple ? 240 : Math.max(8, Math.abs(end.x - start.x)), h: simple ? (kind === 'note' ? 180 : 72) : Math.max(8, Math.abs(end.y - start.y)),
    fill: kind === 'note' ? '#fef3c7' : style.fill,
    color: kind === 'note' ? '#292524' : style.color,
    text: kind === 'note' ? 'Write a note…' : kind === 'text' ? 'Your text' : '', locked: false,
    flipX: end.x < start.x, flipY: end.y < start.y };
}
export function strokeBounds(stroke: Stroke): Bounds {
  let x = Infinity, y = Infinity, right = -Infinity, bottom = -Infinity;
  for (let i = 0; i < stroke.points.length; i += 2) {
    x = Math.min(x, stroke.points[i]!); y = Math.min(y, stroke.points[i + 1]!);
    right = Math.max(right, stroke.points[i]!); bottom = Math.max(bottom, stroke.points[i + 1]!);
  }
  return { x, y, w: Math.max(1, right - x), h: Math.max(1, bottom - y) };
}
export const translateStroke = (stroke: Stroke, dx: number, dy: number): Stroke => ({ ...stroke, points: stroke.points.map((value, i) => value + (i % 2 === 0 ? dx : dy)) });

export function strokeNear(stroke: Stroke, point: Pos, radius: number): boolean {
  const points = stroke.points;
  const distance = radius + strokeWidth(stroke) / 2;
  if (Math.hypot(points[0]! - point.x, points[1]! - point.y) <= distance) return true;
  for (let i = 2; i < points.length; i += 2) {
    const ax = points[i - 2]!, ay = points[i - 1]!, dx = points[i]! - ax, dy = points[i + 1]! - ay;
    const t = Math.max(0, Math.min(1, ((point.x - ax) * dx + (point.y - ay) * dy) / (dx * dx + dy * dy || 1)));
    if (Math.hypot(point.x - ax - t * dx, point.y - ay - t * dy) <= distance) return true;
  }
  return false;
}

export function strokePath(points: readonly number[]): string {
  if (points.length < 4) return points.length === 2 ? `M${points[0]},${points[1]} l0.01,0` : '';
  let path = `M${points[0]},${points[1]}`;
  for (let i = 2; i < points.length - 2; i += 2) path += ` Q${points[i]},${points[i + 1]} ${(points[i]! + points[i + 2]!) / 2},${(points[i + 1]! + points[i + 3]!) / 2}`;
  return `${path} L${points[points.length - 2]},${points[points.length - 1]}`;
}

export function drawingBounds(strokes: readonly Stroke[], objects: readonly BoardObject[]): Bounds | null {
  const boxes = [...strokes.map(s => { const b = strokeBounds(s), pad = strokeWidth(s) / 2; return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 }; }), ...objects.map(o => ({ x: o.x - o.width, y: o.y - o.width, w: o.w + o.width * 2, h: o.h + o.width * 2 }))];
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
  return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
}

export function textLines(object: BoardObject): string[] {
  const count = Math.max(1, Math.floor((object.w - (object.kind === 'note' ? 28 : 0)) / (object.fontSize * 0.6)));
  const lines: string[] = [];
  for (const paragraph of object.text.split('\n')) {
    let rest = paragraph;
    while (rest.length > count) {
      const space = rest.lastIndexOf(' ', count);
      const cut = space > 0 ? space : count;
      lines.push(rest.slice(0, cut)); rest = rest.slice(cut).replace(/^ /, '');
    }
    lines.push(rest);
  }
  return lines.slice(0, Math.max(1, Math.floor((object.h - (object.kind === 'note' ? 24 : 0)) / (object.fontSize * 1.3))));
}
