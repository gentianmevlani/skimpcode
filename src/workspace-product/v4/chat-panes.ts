/* Chat panes: up to six conversations side by side in Work. The list holds conversation ids in screen order;
 * the focused pane is the client's active conversation, so the side pane, model picker and Stop follow it. */

export const MAX_PANES = 6;
/** A column narrower than this stops being readable, so panes stack two high instead. */
export const PANE_FIT = 340;
/** The least a column may shrink to; past that the row scrolls sideways. */
export const PANE_MIN = 280;
export const PANE_DRAG_TYPE = 'application/x-islx-conversation';

const uniq = (ids: readonly string[]) => ids.filter((id, i) => id && ids.indexOf(id) === i);

/**
 * The panes to show: drops conversations that no longer exist (or are archived), and makes sure the active one
 * is on screen, putting it in the slot the user last focused when it is not.
 */
export function settlePanes(panes: readonly string[], active: string | null, live: ReadonlySet<string>, focusSlot: number): string[] {
  // Gone conversations keep their slot for now, so "the slot last focused" still points at the right pane.
  const ids = uniq(panes);
  // Past the limit, prefer the threads that still exist.
  const slots: (string | null)[] = (ids.length > MAX_PANES ? ids.filter((id) => live.has(id)) : ids)
    .slice(0, MAX_PANES)
    .map((id) => (live.has(id) ? id : null));
  if (active && !slots.includes(active)) {
    if (!slots.length) return [active];
    slots[Math.min(Math.max(focusSlot, 0), slots.length - 1)] = active;
  }
  const kept = slots.filter((id): id is string => id !== null);
  return kept.length ? kept : active ? [active] : [];
}

/** A conversation dropped onto pane `slot`: swaps places if it is already shown, otherwise takes that pane. */
export function dropOnPane(panes: readonly string[], id: string, slot: number): string[] {
  if (slot < 0 || slot >= panes.length || slot >= MAX_PANES) return [...panes];
  const from = panes.indexOf(id);
  if (from === slot) return [...panes];
  const next = [...panes];
  if (from >= 0) [next[from], next[slot]] = [next[slot]!, next[from]!];
  else next[slot] = id;
  return next;
}

/** A conversation dropped on the "new pane" edge: added at the end (moved there if already shown). */
export function addPane(panes: readonly string[], id: string): string[] {
  const without = panes.filter((p) => p !== id);
  return without.length >= MAX_PANES ? [...panes] : [...without, id];
}

export const closePane = (panes: readonly string[], id: string): string[] => (panes.length > 1 ? panes.filter((p) => p !== id) : [...panes]);

export interface PaneGrid {
  readonly cols: number;
  readonly rows: number;
  /** Where each pane sits, in pane order: down each column, then on to the next. */
  readonly spots: readonly { readonly col: number; readonly row: number; readonly span: number }[];
}

/** Full-height columns while they fit in `width`; the panes that do not fit stack two high, from the right. */
export function paneGrid(n: number, width: number): PaneGrid {
  const count = Math.min(MAX_PANES, Math.max(1, n));
  // Two always sit side by side, and nothing stacks more than two high.
  const cols = Math.min(count, Math.max(2, Math.floor(width / PANE_FIT), Math.ceil(count / 2)));
  const stacked = count - cols;
  const rows = stacked ? 2 : 1;
  const spots = Array.from({ length: cols }, (_, col) =>
    col < cols - stacked ? [{ col, row: 0, span: rows }] : [{ col, row: 0, span: 1 }, { col, row: 1, span: 1 }]).flat();
  return { cols, rows, spots };
}
