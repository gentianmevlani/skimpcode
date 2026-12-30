/**
 * The Canvas's tabs (owner, 2026-11-09: "tabs at the top"): each tab is its own canvas, with its own drawing and its own
 * cards that Morf made in it. The first tab keeps the board the Canvas had before there were tabs, under the same key, so
 * nothing already drawn is lost; every other tab keeps its board under its own key. Pure functions over plain data, kept in
 * localStorage; anything unreadable falls back to one tab.
 */
import { BOARD_KEY } from './board-model';

export const TABS_KEY = 'wholestack.canvas.tabs.v1';
export const MAIN_TAB = 'main';
export const MAX_TABS = 10;
export const MAX_TAB_NAME = 24;

export interface CanvasTab { readonly id: string; readonly name: string }
export interface TabsState {
  readonly tabs: readonly CanvasTab[];
  readonly active: string;
  /** Which tab a card Morf made belongs to, by artifact id. A card with no entry is on the first tab. */
  readonly owner: Readonly<Record<string, string>>;
}

export const DEFAULT_TABS: TabsState = { tabs: [{ id: MAIN_TAB, name: 'Canvas' }], active: MAIN_TAB, owner: {} };

/**
 * Where a tab's board is kept: the first tab's under the Canvas's original key. A business's Workspace (src/workspace,
 * owner 2026-11-15) keeps its own boards apart, under its scope (`account:<id>`, `demo:<sample>`), so two businesses never
 * share a board and the Canvas's own board is left as it was.
 */
export const boardKeyFor = (id: string, scope?: string | null): string => {
  const base = scope ? `${BOARD_KEY}:${scope}` : BOARD_KEY;
  return id === MAIN_TAB ? base : `${base}.tab.${id}`;
};
/** Where the tabs are kept: the Canvas's own list, or one business's Workspace list. */
export const tabsKeyFor = (scope?: string | null): string => (scope ? `${TABS_KEY}:${scope}` : TABS_KEY);

const cleanName = (raw: string, fallback: string): string => raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TAB_NAME) || fallback;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function parseTabs(raw: unknown): TabsState {
  if (!isRecord(raw) || !Array.isArray(raw.tabs)) return DEFAULT_TABS;
  const tabs: CanvasTab[] = [];
  for (const t of raw.tabs) {
    if (!isRecord(t) || typeof t.id !== 'string' || !/^[\w-]{1,40}$/.test(t.id) || tabs.some((x) => x.id === t.id)) continue;
    tabs.push({ id: t.id, name: cleanName(typeof t.name === 'string' ? t.name : '', 'Canvas') });
    if (tabs.length === MAX_TABS) break;
  }
  if (!tabs.length) return DEFAULT_TABS;
  const owner: Record<string, string> = {};
  if (isRecord(raw.owner)) for (const [id, tab] of Object.entries(raw.owner)) if (typeof tab === 'string' && tabs.some((t) => t.id === tab)) owner[id] = tab;
  return { tabs, active: typeof raw.active === 'string' && tabs.some((t) => t.id === raw.active) ? raw.active : tabs[0]!.id, owner };
}

export function loadTabs(storage: Pick<Storage, 'getItem'> | null, scope?: string | null): TabsState {
  try { return parseTabs(JSON.parse(storage?.getItem(tabsKeyFor(scope)) ?? 'null')); } catch { return DEFAULT_TABS; }
}

export function saveTabs(storage: Pick<Storage, 'setItem'> | null, state: TabsState, scope?: string | null): void {
  try { storage?.setItem(tabsKeyFor(scope), JSON.stringify(state)); } catch { /* the tabs last this session */ }
}

/** A new tab after the last, opened. Past MAX_TABS nothing is added. */
export function addTab(state: TabsState, name = ''): TabsState {
  if (state.tabs.length >= MAX_TABS) return state;
  let n = state.tabs.length + 1;
  while (state.tabs.some((t) => t.id === `tab-${n}`)) n++;
  const tab = { id: `tab-${n}`, name: cleanName(name, `Canvas ${state.tabs.length + 1}`) };
  return { ...state, tabs: [...state.tabs, tab], active: tab.id };
}

/**
 * A tab with this id, made after the last if there is none, and opened: a maker's own tab in the Workspace ("invoice").
 * `made` says whether it is new, so its template is laid out only the first time. Past MAX_TABS nothing changes.
 */
export function ensureTab(state: TabsState, id: string, name: string): { state: TabsState; made: boolean } {
  if (state.tabs.some((t) => t.id === id)) return { state: setActiveTab(state, id), made: false };
  if (!/^[\w-]{1,40}$/.test(id) || state.tabs.length >= MAX_TABS) return { state, made: false };
  return { state: { ...state, tabs: [...state.tabs, { id, name: cleanName(name, 'Canvas') }], active: id }, made: true };
}

export function setActiveTab(state: TabsState, id: string): TabsState {
  return state.active === id || !state.tabs.some((t) => t.id === id) ? state : { ...state, active: id };
}

export function renameTab(state: TabsState, id: string, name: string): TabsState {
  const tab = state.tabs.find((t) => t.id === id);
  const next = cleanName(name, tab?.name ?? '');
  if (!tab || !next || next === tab.name) return state;
  return { ...state, tabs: state.tabs.map((t) => (t.id === id ? { ...t, name: next } : t)) };
}

/** Closes a tab with its drawing; the last tab cannot be closed. Its cards go to the first tab left, and the open tab moves to its neighbour. */
export function closeTab(state: TabsState, id: string): TabsState {
  const at = state.tabs.findIndex((t) => t.id === id);
  if (at < 0 || state.tabs.length === 1) return state;
  const tabs = state.tabs.filter((t) => t.id !== id);
  const owner = Object.fromEntries(Object.entries(state.owner).filter(([, tab]) => tab !== id));
  return { tabs, owner, active: state.active === id ? tabs[Math.max(0, at - 1)]!.id : state.active };
}

/** Which tab a card is on. */
export const tabOf = (state: TabsState, artifactId: string): string => state.owner[artifactId] ?? state.tabs[0]!.id;

/** A card Morf just made belongs to the open tab. One already placed keeps its tab. */
export function claim(state: TabsState, artifactId: string): TabsState {
  return state.owner[artifactId] ? state : { ...state, owner: { ...state.owner, [artifactId]: state.active } };
}
