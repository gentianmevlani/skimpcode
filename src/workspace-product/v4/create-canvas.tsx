/**
 * The Create board as a spatial canvas (after Morf's): a fine kinetic grid, cards at absolute positions on a plane
 * the camera pans and zooms, and the editing a canvas needs to feel real:
 *  - select: click, Shift+click, marquee on empty board, ⌘A; Esc clears
 *  - move: drag a card (or the whole selection) with snapping and alignment guides (hold Alt to place freely)
 *  - frames: ⌘G wraps the selection in a named section; drag its title to move it with what is inside
 *  - tidy: re-packs the selection (or the whole board) into columns
 *  - undo/redo (⌘Z / ⌘⇧Z): moves, tidy, frames (add, rename, remove) and card deletes (restored from the trash)
 *  - zoomed out below 40%, card captions and controls hide so the board reads as a moodboard
 *  - pan: Hand tool (H), hold Space, middle-click drag, or the wheel; ⌘/Ctrl+wheel or pinch zooms at the pointer
 * Layout (positions and frames) is saved per project in localStorage; cards never placed keep a masonry slot.
 */
import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Frame as FrameIcon, Hand, LayoutGrid, Maximize2, Minus, MousePointer2, Plus, Redo2, Undo2 } from 'lucide-react';
import { KineticGrid } from '../../workspace/morf/apps/desktop/src/canvas/KineticGrid';

export const CARD_W = 280;
const GAP = 16;
const COLS = 4;
/** Left inset that clears the floating toolbar. */
const EDGE = 68;
const SNAP_PX = 6;
/** Breathing room above the content when the board is fitted. */
const TOP = 28;
const FAR_ZOOM = 0.4;
/** What the photo tools take on the right, and how wide a picture should be to work on it. */
const TOOLS_W = 340;
const WORK_W = 420;
const FRAME_PAD = 24;
const FRAME_HEAD = 30;
/** Gutter inside a cluster, wide enough for its lineage threads to read. */
const CLUSTER_GAP = 48;
const INTERACTIVE = 'button, a, input, select, textarea, audio, video';

type Pt = { readonly x: number; readonly y: number };
type Rect = { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
type Cam = { readonly x: number; readonly y: number; readonly z: number };
export interface CanvasFrame extends Rect { readonly id: string; readonly name: string }
interface Layout { readonly pos: Readonly<Record<string, Pt>>; readonly frames: readonly CanvasFrame[] }
type Op =
  | { readonly kind: 'layout'; readonly before: Layout; readonly after: Layout }
  | { readonly kind: 'delete'; readonly ids: readonly string[]; readonly before: Layout; readonly after: Layout };
type Guides = { readonly xs: readonly { x: number; y1: number; y2: number }[]; readonly ys: readonly { y: number; x1: number; x2: number }[] };

const EMPTY: Layout = { pos: {}, frames: [] };
const layoutKey = (root: string) => `islx.create.layout:${root}`;
const readLayout = (root: string): Layout => {
  try {
    const raw = JSON.parse(localStorage.getItem(layoutKey(root)) ?? 'null') as Partial<Layout> | null;
    return { pos: raw?.pos ?? {}, frames: Array.isArray(raw?.frames) ? raw.frames : [] };
  } catch { return EMPTY; }
};
const right = (r: Rect) => r.x + r.w;
const bottom = (r: Rect) => r.y + r.h;
const hits = (a: Rect, b: Rect) => a.x < right(b) && right(a) > b.x && a.y < bottom(b) && bottom(a) > b.y;
const bbox = (rs: readonly Rect[]): Rect | null => {
  if (rs.length === 0) return null;
  const x = Math.min(...rs.map((r) => r.x)); const y = Math.min(...rs.map((r) => r.y));
  return { x, y, w: Math.max(...rs.map(right)) - x, h: Math.max(...rs.map(bottom)) - y };
};
const sameLayout = (a: Layout, b: Layout) => JSON.stringify(a) === JSON.stringify(b);

/** Masonry into COLS columns from `origin`, in the given order; returns a slot per id. */
export function pack(ids: readonly string[], height: (id: string) => number, origin: Pt = { x: 0, y: 0 }, width: (id: string) => number = () => CARD_W): Record<string, Pt> {
  const cols = Array<number>(COLS).fill(origin.y);
  const out: Record<string, Pt> = {};
  for (const id of ids) {
    // A wide card (a website or deck) spans several columns: take the span whose tallest column is lowest.
    const span = Math.min(COLS, Math.max(1, Math.round((width(id) + GAP) / (CARD_W + GAP))));
    let c = 0;
    for (let k = 1; k + span <= COLS; k++) if (Math.max(...cols.slice(k, k + span)) < Math.max(...cols.slice(c, c + span))) c = k;
    const top = Math.max(...cols.slice(c, c + span));
    out[id] = { x: origin.x + c * (CARD_W + GAP), y: top };
    for (let k = c; k < c + span; k++) cols[k] = top + height(id) + GAP;
  }
  return out;
}

/** A lineage thread: from the parent's facing edge to the child's, sideways when the child is beside it, else down. */
export function threadPath(a: Rect, b: Rect): string {
  const beside = b.x >= right(a) || right(b) <= a.x;
  if (beside) {
    const dir = b.x >= right(a) ? 1 : -1;
    const x0 = dir > 0 ? right(a) : a.x; const y0 = a.y + Math.min(a.h, b.h) / 2;
    const x3 = dir > 0 ? b.x : right(b); const y3 = b.y + Math.min(a.h, b.h) / 2;
    const k = Math.max(24, Math.abs(x3 - x0) / 2) * dir;
    return `M${x0},${y0} C${x0 + k},${y0} ${x3 - k},${y3} ${x3},${y3}`;
  }
  const dir = b.y >= bottom(a) ? 1 : -1;
  const x0 = a.x + a.w / 2; const y0 = dir > 0 ? bottom(a) : a.y;
  const x3 = b.x + b.w / 2; const y3 = dir > 0 ? b.y : bottom(b);
  const k = Math.max(24, Math.abs(y3 - y0) / 2) * dir;
  return `M${x0},${y0} C${x0},${y0 + k} ${x3},${y3 - k} ${x3},${y3}`;
}

/** Snap the moving box to other boxes' edges and centres; returns the correction and the guide lines to draw. */
function snap(moving: Rect, others: readonly Rect[], threshold: number): { dx: number; dy: number; guides: Guides } {
  let best = { dx: Infinity, dy: Infinity };
  const mx = [moving.x, moving.x + moving.w / 2, right(moving)];
  const my = [moving.y, moving.y + moving.h / 2, bottom(moving)];
  for (const o of others) {
    for (const ox of [o.x, o.x + o.w / 2, right(o)]) for (const m of mx) if (Math.abs(ox - m) < Math.abs(best.dx)) best = { ...best, dx: ox - m };
    for (const oy of [o.y, o.y + o.h / 2, bottom(o)]) for (const m of my) if (Math.abs(oy - m) < Math.abs(best.dy)) best = { ...best, dy: oy - m };
  }
  const dx = Math.abs(best.dx) <= threshold ? best.dx : 0;
  const dy = Math.abs(best.dy) <= threshold ? best.dy : 0;
  const snapped = { ...moving, x: moving.x + dx, y: moving.y + dy };
  const xs: { x: number; y1: number; y2: number }[] = [];
  const ys: { y: number; x1: number; x2: number }[] = [];
  const near = (a: number, b: number) => Math.abs(a - b) < 0.5;
  for (const o of others) {
    if (dx || Math.abs(best.dx) <= threshold) for (const ox of [o.x, o.x + o.w / 2, right(o)]) if ([snapped.x, snapped.x + snapped.w / 2, right(snapped)].some((m) => near(m, ox))) xs.push({ x: ox, y1: Math.min(o.y, snapped.y), y2: Math.max(bottom(o), bottom(snapped)) });
    if (dy || Math.abs(best.dy) <= threshold) for (const oy of [o.y, o.y + o.h / 2, bottom(o)]) if ([snapped.y, snapped.y + snapped.h / 2, bottom(snapped)].some((m) => near(m, oy))) ys.push({ y: oy, x1: Math.min(o.x, snapped.x), x2: Math.max(right(o), right(snapped)) });
  }
  return { dx, dy, guides: { xs, ys } };
}

/** `cluster`: cards that arrive together (a Studio Drop) land as one group, in its columns and rows (stacked by real height). */
/** `width`: world width when wider than a regular card (a website or deck). */
export interface CanvasNode { readonly id: string; readonly estimate: number; readonly width?: number; readonly cluster?: { readonly group: string; readonly col: number; readonly row: number } }
export interface CanvasLink { readonly from: string; readonly to: string; readonly live: boolean }
/** `hand`: the board is being panned, so a press on the card is not for the card. */
export interface CardApi { readonly remove: () => void; readonly removeIds: (ids: readonly string[]) => void; readonly selected: boolean; readonly hand: boolean }

export function CreateCanvas({ root, loaded = true, nodes, render, empty, onRemove, onRestore, onSelect, focus, anchors = {}, links = [] }: {
  readonly root: string;
  /** False while the initial board IPC is still loading, so loaded cards masonry-pack instead of spawning at center. */
  readonly loaded?: boolean;
  /** Cards in board order (newest first), with an estimated height used until the card is measured. */
  readonly nodes: readonly CanvasNode[];
  readonly render: (id: string, api: CardApi) => ReactNode;
  /** Shown instead of the board when there are no cards. */
  readonly empty: ReactNode | null;
  readonly onRemove: (ids: readonly string[]) => Promise<void>;
  readonly onRestore: (ids: readonly string[]) => Promise<void>;
  readonly onSelect?: (ids: readonly string[]) => void;
  /** Selects this card and brings it to a size to work on, clear of the photo tools. A new object asks again. */
  readonly focus?: { readonly id: string } | null;
  /** New card id → the card whose spot it takes (a retry, or an agent result replacing its placeholder). */
  readonly anchors?: Readonly<Record<string, string>>;
  /** Lineage threads drawn between cards (a drop's parent → child). */
  readonly links?: readonly CanvasLink[];
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ w: 1200, h: 800 });
  const [cam, setCam] = useState<Cam>({ x: EDGE, y: TOP, z: 1 });
  const [tool, setTool] = useState<'select' | 'hand'>('select');
  const [space, setSpace] = useState(false);
  const [panning, setPanning] = useState(false);
  const [layout, setLayoutState] = useState<Layout>(() => readLayout(root));
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [frameSel, setFrameSel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  const [guides, setGuides] = useState<Guides | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [dragging, setDragging] = useState(false);
  const history = useRef<{ past: Op[]; future: Op[] }>({ past: [], future: [] });
  const [, bump] = useState(0);
  const nodeRO = useRef<ResizeObserver | null>(null);
  const fitted = useRef(false);

  // Write on change (not in an effect), so switching projects can never save one project's layout under another.
  const setLayout = (next: Layout) => { localStorage.setItem(layoutKey(root), JSON.stringify(next)); setLayoutState(next); };
  const commit = (op: Op) => { history.current.past.push(op); history.current.future = []; bump((n) => n + 1); };
  const changeLayout = (next: Layout, before: Layout = layout) => { if (sameLayout(before, next)) return; setLayout(next); commit({ kind: 'layout', before, after: next }); };
  useEffect(() => { setLayoutState(readLayout(root)); history.current = { past: [], future: [] }; setSelected(new Set()); fitted.current = false; known.current = null; lastPos.current = {}; }, [root]);

  const ids = nodes.map((n) => n.id);
  const height = (id: string) => heights[id] ?? nodes.find((n) => n.id === id)?.estimate ?? 300;
  const width = (id: string) => nodes.find((n) => n.id === id)?.width ?? CARD_W;
  // Placed cards keep their spot; the rest pack into columns below them (or from the top on a fresh board).
  const placed = ids.filter((id) => layout.pos[id]);
  const placedBox = bbox(placed.map((id) => ({ ...layout.pos[id]!, w: width(id), h: height(id) })));
  const slots = pack(ids.filter((id) => !layout.pos[id]), height, placedBox ? { x: placedBox.x, y: bottom(placedBox) + GAP * 3 } : { x: 0, y: 0 }, width);
  const posOf = (id: string): Pt => layout.pos[id] ?? slots[id]!;
  // Last spot of every card, so a card that replaces one that is already gone can take its place.
  const lastPos = useRef<Record<string, Pt>>({});
  const known = useRef<Set<string> | null>(null);
  useEffect(() => { for (const id of ids) lastPos.current[id] = posOf(id); });
  // Kept until the card is on the board. Runs before new cards get their spot (below), so it never looks at a card's old one.
  const focused = useRef<typeof focus>(null);
  useEffect(() => {
    if (!focus || focused.current === focus || !fitted.current || heights[focus.id] === undefined || (!layout.pos[focus.id] && known.current?.has(focus.id) === false)) return;
    focused.current = focus;
    setSelected(new Set([focus.id]));
    setFrameSel(null);
    const r = rectOf(focus.id);
    const room = { w: size.w - EDGE - TOOLS_W, h: size.h - TOP - 150 };
    const left = r.x * cam.z + cam.x; const top = r.y * cam.z + cam.y;
    const clear = left >= EDGE && top >= 0 && left + r.w * cam.z <= EDGE + room.w && top + r.h * cam.z <= TOP + room.h;
    if (clear && r.w * cam.z >= WORK_W) return;
    const z = Math.min(2.2, Math.max(0.15, Math.min(room.w / r.w, room.h / r.h)));
    setCam({ z, x: EDGE + (room.w - r.w * z) / 2 - r.x * z, y: TOP + (room.h - r.h * z) / 2 - r.y * z });
  });
  // A card that appears after the board loaded goes where the user is looking (or to its anchor), not to the bottom.
  useEffect(() => {
    if (!loaded) return;
    if (known.current === null) { if (ids.length && fitted.current) known.current = new Set(ids); else if (!ids.length) known.current = new Set(); return; }
    const fresh = ids.filter((id) => !known.current!.has(id) && !layout.pos[id]);
    // Wait one pass for new cards to be measured, so a cluster is laid out with real heights.
    if (fresh.some((id) => heights[id] === undefined)) return;
    for (const id of ids) known.current.add(id);
    if (fresh.length === 0) return;
    const placedIds = new Set(ids.filter((k) => !fresh.includes(k)));
    const pos: Record<string, Pt> = { ...allPos(), ...layout.pos };
    const spotFree = (r: Rect) =>
      ![...placedIds].some((k) => pos[k] && hits(r, { x: pos[k]!.x, y: pos[k]!.y, w: width(k), h: height(k) }));
    // Clustered cards: place the whole group at the view centre, stepping down until it overlaps nothing.
    const byGroup = new Map<string, { id: string; col: number; row: number }[]>();
    for (const id of fresh) {
      const c = nodes.find((n) => n.id === id)?.cluster;
      if (c) byGroup.set(c.group, [...(byGroup.get(c.group) ?? []), { id, col: c.col, row: c.row }]);
    }
    for (const cells of byGroup.values()) {
      const members = cells.map((m) => ({
        id: m.id,
        dx: m.col * (CARD_W + CLUSTER_GAP),
        dy: cells.filter((o) => o.col === m.col && o.row < m.row).reduce((sum, o) => sum + height(o.id) + CLUSTER_GAP, 0),
      }));
      const w = Math.max(...members.map((m) => m.dx)) + CARD_W;
      const h = Math.max(...members.map((m) => m.dy + height(m.id)));
      const x = (size.w / 2 - cam.x) / cam.z - w / 2;
      let y = Math.max((TOP - cam.y) / cam.z, (size.h / 2 - cam.y) / cam.z - h / 2);
      for (let n = 0; n < 40 && !spotFree({ x, y, w, h }); n++) y += 120;
      for (const m of members) { pos[m.id] = { x: x + m.dx, y: y + m.dy }; placedIds.add(m.id); }
    }
    fresh.forEach((id) => {
      if (pos[id] && placedIds.has(id)) return;
      const anchor = anchors[id] ? lastPos.current[anchors[id]!] : undefined;
      if (anchor) { pos[id] = anchor; placedIds.add(id); return; }
      const h = height(id);
      const w = width(id);
      const x0 = (size.w / 2 - cam.x) / cam.z - w / 2;
      const y0 = (size.h / 2 - cam.y) / cam.z - h / 2;
      let x = x0;
      let y = y0;
      if (!spotFree({ x, y, w, h })) {
        const cols = [0, 1, -1, 2, -2];
        outer: for (let row = 0; row < 6; row++) {
          for (const col of cols) {
            const cx = x0 + col * (w + GAP);
            const cy = y0 + row * (Math.max(h, 300) + GAP);
            if (spotFree({ x: cx, y: cy, w, h })) { x = cx; y = cy; break outer; }
          }
        }
      }
      pos[id] = { x, y };
      placedIds.add(id);
    });
    setLayout({ ...layout, pos });
  });
  const rectOf = (id: string): Rect => ({ ...posOf(id), w: width(id), h: height(id) });
  const allPos = (): Record<string, Pt> => Object.fromEntries(ids.map((id) => [id, posOf(id)]));

  // Size and per-card heights come from the DOM.
  useEffect(() => {
    const el = host.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    const next: Record<string, number> = {};
    let changed = false;
    el.querySelectorAll<HTMLElement>('.cx-node').forEach((n) => {
      const id = n.dataset.id!;
      next[id] = n.offsetHeight;
      if (heights[id] !== n.offsetHeight) changed = true;
    });
    if (changed) setHeights((h) => ({ ...h, ...next }));
    // A card can change height on its own (media loads at its real aspect), so watch the nodes and re-measure.
    nodeRO.current ??= new ResizeObserver(() => bump((x) => x + 1));
    el.querySelectorAll('.cx-node').forEach((n) => nodeRO.current!.observe(n));
  });
  useEffect(() => () => nodeRO.current?.disconnect(), []);

  const fit = (only?: readonly string[]) => {
    const box = bbox([...(only ?? ids).map(rectOf), ...(only ? [] : layout.frames)]);
    if (!box) { setCam({ x: EDGE, y: TOP, z: 1 }); return; }
    const z = Math.min(1, Math.max(0.15, Math.min((size.w - EDGE * 2) / box.w, (size.h - TOP - 130) / box.h)));
    setCam({ z, x: (size.w - box.w * z) / 2 - box.x * z, y: TOP - box.y * z });
  };
  useEffect(() => { onSelect?.([...selected]); }, [selected]);
  // First time cards are measured, frame the board.
  useEffect(() => {
    if (fitted.current || ids.length === 0 || ids.some((id) => heights[id] === undefined) || size.w < 100) return;
    fitted.current = true;
    fit();
  });

  const zoomAt = (factor: number, px = size.w / 2, py = size.h / 2) =>
    setCam((c) => {
      const z = Math.min(2.5, Math.max(0.15, c.z * factor));
      return { z, x: px - ((px - c.x) * z) / c.z, y: py - ((py - c.y) * z) / c.z };
    });
  const toPlane = (clientX: number, clientY: number): Pt => {
    const r = host.current!.getBoundingClientRect();
    return { x: (clientX - r.left - cam.x) / cam.z, y: (clientY - r.top - cam.y) / cam.z };
  };

  useEffect(() => {
    const el = host.current;
    if (!el || empty) return undefined;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.cx-tools')) return;
      e.preventDefault();
      if (e.metaKey || e.ctrlKey) {
        const r = el.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
      } else setCam((c) => ({ ...c, x: c.x - e.deltaX, y: c.y - e.deltaY }));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  /* ---- edits ---- */
  const remove = async (del: readonly string[]) => {
    if (del.length === 0) return;
    const before = { ...layout, pos: allPos() };
    const after = { ...before, pos: Object.fromEntries(Object.entries(before.pos).filter(([id]) => !del.includes(id))) };
    try { await onRemove(del); } catch { return; }
    setLayout(after);
    commit({ kind: 'delete', ids: del, before, after });
    setSelected(new Set());
  };
  const undo = async () => {
    const op = history.current.past.pop();
    if (!op) return;
    if (op.kind === 'delete') { try { await onRestore(op.ids); } catch { history.current.past.push(op); return; } }
    setLayout(op.before);
    history.current.future.push(op);
    bump((n) => n + 1);
  };
  const redo = async () => {
    const op = history.current.future.pop();
    if (!op) return;
    if (op.kind === 'delete') { try { await onRemove(op.ids); } catch { history.current.future.push(op); return; } }
    setLayout(op.after);
    history.current.past.push(op);
    bump((n) => n + 1);
  };
  const tidy = () => {
    const sel = ids.filter((id) => selected.has(id));
    if (sel.length >= 2) {
      const box = bbox(sel.map(rectOf))!;
      changeLayout({ ...layout, pos: { ...allPos(), ...pack(sel, height, box, width) } });
    } else changeLayout({ ...layout, pos: {} });
  };
  const frameSelection = () => {
    const box = bbox(ids.filter((id) => selected.has(id)).map(rectOf));
    if (!box) return;
    const frame: CanvasFrame = {
      id: `f${Date.now().toString(36)}`, name: `Section ${layout.frames.length + 1}`,
      x: box.x - FRAME_PAD, y: box.y - FRAME_PAD - FRAME_HEAD, w: box.w + FRAME_PAD * 2, h: box.h + FRAME_PAD * 2 + FRAME_HEAD,
    };
    changeLayout({ pos: allPos(), frames: [...layout.frames, frame] });
    setFrameSel(frame.id);
    setRenaming(frame.id);
  };
  const renameFrame = (id: string, name: string) => {
    setRenaming(null);
    const clean = name.trim();
    if (clean) changeLayout({ ...layout, frames: layout.frames.map((f) => (f.id === id ? { ...f, name: clean.slice(0, 60) } : f)) });
  };

  /* ---- keyboard: only while not typing ---- */
  useEffect(() => {
    if (empty) return undefined;
    const typing = () => /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? '') || Boolean((document.activeElement as HTMLElement | null)?.isContentEditable);
    const down = (e: globalThis.KeyboardEvent) => {
      if (typing()) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (e.code === 'Space' && !e.repeat) { e.preventDefault(); setSpace(true); }
      else if (mod && k === 'z') { e.preventDefault(); void (e.shiftKey ? redo() : undo()); }
      else if (mod && k === 'y') { e.preventDefault(); void redo(); }
      else if (mod && k === 'a') { e.preventDefault(); setSelected(new Set(ids)); }
      else if (mod && k === 'g') { e.preventDefault(); frameSelection(); }
      else if (mod && e.key === '0') { e.preventDefault(); setCam((c) => ({ ...c, z: 1 })); }
      else if (e.key === 'Backspace' || e.key === 'Delete') {
        if (frameSel) { e.preventDefault(); changeLayout({ ...layout, frames: layout.frames.filter((f) => f.id !== frameSel) }); setFrameSel(null); }
        else if (selected.size) { e.preventDefault(); void remove([...selected]); }
      }
      else if (e.key === 'Escape') { setSelected(new Set()); setFrameSel(null); }
      else if (!mod && k === 'v') setTool('select');
      else if (!mod && k === 'h') setTool('hand');
      else if (e.shiftKey && e.code === 'Digit1') fit();
      else if (e.shiftKey && e.code === 'Digit2' && selected.size) fit([...selected]);
    };
    const up = (e: globalThis.KeyboardEvent) => { if (e.code === 'Space') setSpace(false); };
    addEventListener('keydown', down);
    addEventListener('keyup', up);
    return () => { removeEventListener('keydown', down); removeEventListener('keyup', up); };
  });

  /* ---- pointer ---- */
  const hand = tool === 'hand' || space;
  const track = (move: (ev: PointerEvent) => void, end: (ev: PointerEvent) => void) => {
    const up = (ev: PointerEvent) => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); end(ev); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };
  const startPan = (e: ReactPointerEvent) => {
    const from = { x: e.clientX, y: e.clientY };
    const c0 = { x: cam.x, y: cam.y };
    setPanning(true);
    track((ev) => setCam((c) => ({ ...c, x: c0.x + ev.clientX - from.x, y: c0.y + ev.clientY - from.y })), () => setPanning(false));
  };
  /** Moves `moveIds` (and frames in `moveFrames`) with the pointer; snaps the group box to the other cards and frames. */
  const startMove = (e: ReactPointerEvent, moveIds: readonly string[], moveFrames: readonly string[], onClick?: () => void) => {
    const from = { x: e.clientX, y: e.clientY };
    const before: Layout = { ...layout, pos: allPos() };
    const startRects = moveIds.map(rectOf);
    const startFrames = layout.frames.filter((f) => moveFrames.includes(f.id));
    const group = bbox([...startRects, ...startFrames])!;
    const others = [...ids.filter((id) => !moveIds.includes(id)).map(rectOf), ...layout.frames.filter((f) => !moveFrames.includes(f.id))];
    let moved = false;
    let latest = before;
    track((ev) => {
      let dx = (ev.clientX - from.x) / cam.z;
      let dy = (ev.clientY - from.y) / cam.z;
      if (!moved && Math.hypot(dx * cam.z, dy * cam.z) < 3) return;
      if (!moved) { moved = true; setDragging(true); }
      if (!ev.altKey) {
        const s = snap({ ...group, x: group.x + dx, y: group.y + dy }, others, SNAP_PX / cam.z);
        dx += s.dx; dy += s.dy;
        setGuides(s.guides);
      } else setGuides(null);
      latest = {
        pos: { ...before.pos, ...Object.fromEntries(moveIds.map((id, n) => [id, { x: startRects[n]!.x + dx, y: startRects[n]!.y + dy }])) },
        frames: before.frames.map((f) => { const s0 = startFrames.find((s) => s.id === f.id); return s0 ? { ...f, x: s0.x + dx, y: s0.y + dy } : f; }),
      };
      setLayoutState(latest);
    }, () => {
      setGuides(null);
      setDragging(false);
      if (moved) changeLayout(latest, before);
      else onClick?.();
    });
  };
  const startMarquee = (e: ReactPointerEvent) => {
    const a = toPlane(e.clientX, e.clientY);
    const base = e.shiftKey ? new Set(selected) : new Set<string>();
    let moved = false;
    track((ev) => {
      const b = toPlane(ev.clientX, ev.clientY);
      if (!moved && Math.hypot((b.x - a.x) * cam.z, (b.y - a.y) * cam.z) < 3) return;
      moved = true;
      const r = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
      setMarquee(r);
      setSelected(new Set([...base, ...ids.filter((id) => hits(rectOf(id), r))]));
    }, () => {
      setMarquee(null);
      if (!moved && !e.shiftKey) { setSelected(new Set()); setFrameSel(null); }
    });
  };
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (empty) return;
    const target = e.target as HTMLElement;
    if (target.closest('.cx-tools, .cx-frame-name input')) return;
    if (e.button === 1 || (e.button === 0 && hand)) { e.preventDefault(); startPan(e); return; }
    if (e.button !== 0) return;
    const head = target.closest<HTMLElement>('.cx-frame-head');
    if (head) {
      e.preventDefault();
      const f = layout.frames.find((x) => x.id === head.dataset.frame)!;
      const inside = ids.filter((id) => { const r = rectOf(id); return r.x + r.w / 2 > f.x && r.x + r.w / 2 < right(f) && r.y + r.h / 2 > f.y && r.y + r.h / 2 < bottom(f); });
      setFrameSel(f.id);
      setSelected(new Set());
      startMove(e, inside, [f.id]);
      return;
    }
    const node = target.closest<HTMLElement>('.cx-node');
    if (node) {
      if (target.closest(INTERACTIVE)) return;
      e.preventDefault(); // no text selection or native image drag
      const id = node.dataset.id!;
      setFrameSel(null);
      if (e.shiftKey) { const s = new Set(selected); if (s.has(id)) s.delete(id); else s.add(id); setSelected(s); return; }
      const group = selected.has(id) ? [...selected] : [id];
      if (!selected.has(id)) setSelected(new Set([id]));
      startMove(e, group, [], () => setSelected(new Set([id])));
      return;
    }
    e.preventDefault();
    startMarquee(e);
  };

  const far = cam.z < FAR_ZOOM;
  const { past, future } = history.current;
  return (
    <div
      ref={host}
      className={`cx-board cx-canvas tool-${hand ? 'hand' : 'select'} ${panning ? 'is-panning' : ''} ${dragging ? 'is-dragging' : ''} ${far ? 'is-far' : ''} ${empty ? 'is-empty' : ''}`}
      data-testid="create-board"
      onPointerDown={onPointerDown}
    >
      <KineticGrid gap={12 * cam.z} x={cam.x} y={cam.y} />
      {empty ?? (
        <>
          <div className="cx-plane" style={{ transform: `translate3d(${cam.x}px, ${cam.y}px, 0) scale(${cam.z})` }}>
            {layout.frames.map((f) => (
              <section key={f.id} className={`cx-frame ${frameSel === f.id ? 'selected' : ''}`} style={{ left: f.x, top: f.y, width: f.w, height: f.h }}>
                <header className="cx-frame-head" data-frame={f.id} onDoubleClick={() => setRenaming(f.id)} style={{ fontSize: Math.max(12, 12 / cam.z) }}>
                  {renaming === f.id ? (
                    <span className="cx-frame-name">
                      <input autoFocus defaultValue={f.name} aria-label="Section name" onBlur={(e) => renameFrame(f.id, e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setRenaming(null); }} />
                    </span>
                  ) : <span className="cx-frame-name">{f.name}</span>}
                </header>
              </section>
            ))}
            {links.length ? (
              <svg className="cx-threads" aria-hidden="true">
                {links.filter((l) => ids.includes(l.from) && ids.includes(l.to)).map((l) => {
                  return <path key={`${l.from}-${l.to}`} className={l.live ? 'live' : ''} d={threadPath(rectOf(l.from), rectOf(l.to))} style={{ strokeWidth: 1.25 / cam.z }} />;
                })}
              </svg>
            ) : null}
            {ids.map((id) => {
              const p = posOf(id);
              const sel = selected.has(id);
              return (
                <div key={id} className={`cx-node ${sel ? 'selected' : ''}`} data-id={id} style={{ left: p.x, top: p.y, width: width(id) }}>
                  {render(id, { selected: sel, hand, remove: () => void remove([id]), removeIds: (del) => void remove(del) })}
                </div>
              );
            })}
            {guides ? (
              <>
                {guides.xs.map((g, n) => <i key={`x${n}`} className="cx-guide" style={{ left: g.x, top: g.y1, width: 1 / cam.z, height: g.y2 - g.y1 }} />)}
                {guides.ys.map((g, n) => <i key={`y${n}`} className="cx-guide" style={{ left: g.x1, top: g.y, width: g.x2 - g.x1, height: 1 / cam.z }} />)}
              </>
            ) : null}
            {marquee ? <i className="cx-marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.w, height: marquee.h, borderWidth: 1 / cam.z }} /> : null}
          </div>
          <div className="cx-tools" role="toolbar" aria-label="Canvas tools">
            <button type="button" className={!hand ? 'active' : ''} aria-pressed={!hand} title="Select and move (V)" aria-label="Select and move" onClick={() => setTool('select')}><MousePointer2 size={15} strokeWidth={1.7} /></button>
            <button type="button" className={hand ? 'active' : ''} aria-pressed={hand} title="Hand: pan the board (H, hold Space, or middle-click drag)" aria-label="Hand" onClick={() => setTool('hand')}><Hand size={15} strokeWidth={1.7} /></button>
            <i className="cx-tools-sep" aria-hidden="true" />
            <button type="button" title={selected.size >= 2 ? 'Tidy the selection into columns' : 'Tidy the whole board into columns'} aria-label="Tidy" onClick={tidy}><LayoutGrid size={15} strokeWidth={1.7} /></button>
            <button type="button" title="Group selection into a section (⌘G)" aria-label="Group into section" disabled={selected.size === 0} onClick={frameSelection}><FrameIcon size={15} strokeWidth={1.7} /></button>
            <button type="button" title="Fit the board (Shift+1)" aria-label="Fit board" onClick={() => fit()}><Maximize2 size={15} strokeWidth={1.7} /></button>
            <i className="cx-tools-sep" aria-hidden="true" />
            <button type="button" title="Undo (⌘Z)" aria-label="Undo" disabled={past.length === 0} onClick={() => void undo()}><Undo2 size={15} strokeWidth={1.7} /></button>
            <button type="button" title="Redo (⌘⇧Z)" aria-label="Redo" disabled={future.length === 0} onClick={() => void redo()}><Redo2 size={15} strokeWidth={1.7} /></button>
            <i className="cx-tools-sep" aria-hidden="true" />
            <button type="button" title="Zoom out" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2)}><Minus size={15} strokeWidth={1.7} /></button>
            <button type="button" className="cx-tools-level" title="Zoom to 100% (⌘0)" aria-label="Zoom to 100%" onClick={() => setCam((c) => ({ ...c, z: 1 }))}>{Math.round(cam.z * 100)}%</button>
            <button type="button" title="Zoom in" aria-label="Zoom in" onClick={() => zoomAt(1.2)}><Plus size={15} strokeWidth={1.7} /></button>
          </div>
          {selected.size > 1 ? <div className="cx-selbar" role="status">{selected.size} selected · ⌘G section · ⌫ delete</div> : null}
        </>
      )}
    </div>
  );
}
