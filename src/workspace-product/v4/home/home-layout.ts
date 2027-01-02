/**
 * Studio Home's widget layout, ported from Morf's lib/home-layout.ts: which widgets the owner keeps and the cells each
 * occupies on a fine 48-column grid (free-layout.ts). Kept in localStorage; anything unreadable falls back to the default.
 */
import type { WidgetSize } from './draggable-widget-grid';
import { FEED_DESCRIPTIONS, isFeedId, WIDGET_FEED_IDS, type FeedId } from '../../../../shared/feeds/integration-feeds';
import { getIntegration } from '../../../../shared/feeds/integrations';
import { autoPlace, clampLayoutToBounds, compact, FINER, firstFit, firstFitInBounds, moveFreeInBounds, moveInLayout, overlaps, resizeFreeInBounds, GRID_COLUMNS, MIN_H, MIN_W, PRESETS, sizeFor, type Box, type Placed } from './free-layout';

/** X and LinkedIn have a widget of their own that shows the owner's feed, not the analytics behind a developer key. */
type WidgetFeedId = Exclude<FeedId, 'x' | 'linkedin'>;
const isWidgetFeed = (id: unknown): id is WidgetFeedId => isFeedId(id) && id !== 'x' && id !== 'linkedin';
const RENAMED: Readonly<Record<string, WidgetKind>> = { 'feed-x': 'social-x', 'feed-linkedin': 'social-linkedin' };

export type WidgetKind =
  | `feed-${WidgetFeedId}`
  | 'stack-pulse'
  | 'threads'
  | 'health'
  | 'decisions'
  | 'approvals'
  | 'repo'
  | 'efficiency'
  | 'usage'
  | 'projects'
  | 'date'
  | 'world-clock'
  | 'focus-timer'
  | 'notes'
  | 'calculator'
  | 'calendar'
  | 'calendar-agenda'
  | 'calendar-week'
  | 'spotify'
  | 'music'
  | 'hackertube'
  | 'news'
  | 'ai-news'
  | 'hackathons'
  | 'bounties'
  | 'markets'
  | 'social-x'
  | 'social-reddit'
  | 'social-linkedin'
  | 'apps'
  | 'insights'
  | 'accounts'
  | 'open-models'
  | 'frontier-models';

export interface HomeWidget extends Placed {
  readonly kind: WidgetKind;
  readonly label: string;
}

export interface WidgetSpec {
  readonly label: string;
  readonly description: string;
  /** Sizes the widget reads well at; the first is what it is added at. */
  readonly sizes: readonly WidgetSize[];
  /** `apps` is the pinned-apps row: added by Customize's Add an app, never from a list. */
  readonly group: 'studio' | 'services' | 'glance' | 'media' | 'apps';
}

// One widget per service Morf's feed readers know (shared/feeds), as in Omega.
const FEED_WIDGET_CATALOG = WIDGET_FEED_IDS.filter(isWidgetFeed).reduce((catalog, id) => {
  catalog[`feed-${id}`] = { label: getIntegration(id).name, description: FEED_DESCRIPTIONS[id], sizes: ['lg', 'wide', 'xl', 'tall', 'sm'], group: 'services' };
  return catalog;
}, {} as Record<`feed-${WidgetFeedId}`, WidgetSpec>);

/** The service a widget reads, or null for every other widget. */
export const feedOf = (kind: WidgetKind): WidgetFeedId | null => {
  const id = kind.startsWith('feed-') ? kind.slice(5) : '';
  return isWidgetFeed(id) ? id : null;
};

export const WIDGET_CATALOG: { readonly [K in WidgetKind]: WidgetSpec } = {
  // Omega's defaults (wholestack-core HomeView), on ISLX's own data.
  threads: { label: 'Project memory', description: 'What the agents did lately: recent threads, ready to pick up', sizes: ['wide', 'lg', 'tall', 'xl', 'sm'], group: 'studio' },
  health: { label: 'Project health', description: 'Sentinel state and the latest Vibecheck verdict for the open project', sizes: ['wide', 'lg', 'sm', 'tall'], group: 'studio' },
  decisions: { label: 'Decisions', description: 'The ledger: every transition, who made it and under what authority', sizes: ['xl', 'wide', 'lg', 'tall'], group: 'studio' },
  approvals: { label: 'Govern', description: 'Writes and commands waiting for your yes', sizes: ['lg', 'wide', 'tall', 'sm'], group: 'studio' },
  repo: { label: 'Repo findings', description: 'Worst Vibecheck findings in the open project', sizes: ['wide', 'lg', 'tall', 'sm'], group: 'studio' },
  efficiency: { label: 'Efficiency', description: 'Runs, reuse and tokens from verified receipts', sizes: ['wide', 'lg', 'sm', 'tall'], group: 'studio' },
  usage: { label: 'Plan usage', description: 'How much of each subscription window is used', sizes: ['wide', 'sm', 'lg'], group: 'studio' },
  projects: { label: 'Workspaces', description: 'Projects opened on this machine', sizes: ['tall', 'lg', 'wide', 'sm'], group: 'studio' },
  date: { label: 'Date', description: 'Today: the day of the week and a big day number', sizes: ['sm', 'tall', 'lg', 'wide'], group: 'glance' },
  'world-clock': { label: 'World clock', description: 'Compare local time with up to three cities', sizes: ['wide', 'sm', 'lg', 'tall'], group: 'glance' },
  'focus-timer': { label: 'Focus timer', description: 'A 15, 25, 45 or 60 minute countdown', sizes: ['sm', 'wide', 'lg', 'tall'], group: 'glance' },
  notes: { label: 'Notes', description: 'A pad to type on, kept as you type', sizes: ['lg', 'tall', 'wide', 'sm'], group: 'glance' },
  calculator: { label: 'Calculator', description: 'Add, subtract, multiply and divide', sizes: ['tall', 'sm', 'lg'], group: 'glance' },
  calendar: { label: 'Calendar', description: 'This month, synced with Google, Outlook, iCloud, Calendly or Cal.com', sizes: ['lg', 'tall', 'wide', 'sm'], group: 'glance' },
  'calendar-agenda': { label: 'Agenda', description: 'What is coming over the next two weeks, day by day', sizes: ['tall', 'lg', 'wide', 'sm'], group: 'glance' },
  'calendar-week': { label: 'Week', description: 'This week, seven days side by side with what is on each', sizes: ['wide', 'xl', 'lg', 'tall', 'sm'], group: 'glance' },
  spotify: { label: 'Spotify', description: 'Play and control Spotify on this Mac', sizes: ['lg', 'wide', 'tall', 'sm'], group: 'media' },
  music: { label: 'Apple Music', description: 'Play and control Apple Music on this Mac', sizes: ['lg', 'wide', 'tall', 'sm'], group: 'media' },
  hackertube: { label: 'HackerTube', description: 'The best YouTube videos posted to Hacker News this month', sizes: ['wide', 'xl', 'lg', 'tall'], group: 'media' },
  news: { label: 'Hacker News', description: 'The front page of Hacker News', sizes: ['lg', 'tall', 'wide', 'xl'], group: 'media' },
  'ai-news': { label: 'AI news', description: 'The week’s most discussed AI stories on Hacker News', sizes: ['lg', 'tall', 'wide', 'xl'], group: 'media' },
  hackathons: { label: 'Hackathons', description: 'Open hackathons on Devpost: dates, prizes and how to enter', sizes: ['lg', 'tall', 'wide', 'xl'], group: 'media' },
  bounties: { label: 'Bug bounties', description: 'Programs that pay bounties, newest first (disclose.io)', sizes: ['lg', 'tall', 'wide', 'xl'], group: 'media' },
  markets: { label: 'Markets', description: 'Indexes, a few stocks and crypto, with charts', sizes: ['lg', 'tall', 'wide', 'sm'], group: 'media' },
  'social-x': { label: 'X', description: 'Your X feed. Sign in once, right in the widget', sizes: ['tall', 'lg', 'wide', 'xl'], group: 'media' },
  'social-reddit': { label: 'Reddit', description: 'Your Reddit feed. Sign in once, right in the widget', sizes: ['tall', 'lg', 'wide', 'xl'], group: 'media' },
  'social-linkedin': { label: 'LinkedIn', description: 'Your LinkedIn feed. Sign in once, right in the widget', sizes: ['tall', 'lg', 'wide', 'xl'], group: 'media' },
  apps: { label: 'Apps', description: 'Apps from this computer, one click to open', sizes: ['wide', 'sm', 'lg'], group: 'apps' },
  accounts: { label: 'Accounts', description: 'Your agent and API accounts with this week’s plan use', sizes: ['wide', 'lg', 'xl', 'tall'], group: 'studio' },
  insights: { label: 'Usage insights', description: 'Tokens saved, cache share, top model and runs this week, in one bar', sizes: ['wide', 'xl', 'lg'], group: 'studio' },
  'open-models': { label: 'Open-weight models', description: 'Smartest and newest open-weight models on OpenRouter, with scores and prices', sizes: ['wide', 'lg', 'tall', 'xl'], group: 'media' },
  'frontier-models': { label: 'Frontier models', description: 'Smartest and newest closed models on OpenRouter: intelligence, engineering and coding scores', sizes: ['wide', 'lg', 'tall', 'xl'], group: 'media' },
  'stack-pulse': { label: 'Stack pulse', description: 'One headline number per connected service', sizes: ['lg', 'tall', 'wide', 'sm', 'xl'], group: 'services' },
  ...FEED_WIDGET_CATALOG,
};

export const WIDGET_KINDS = Object.keys(WIDGET_CATALOG) as WidgetKind[];

const labelOf = (kind: WidgetKind): string => WIDGET_CATALOG[kind].label;
const make = (kind: WidgetKind, box: { col: number; row: number; w: number; h: number }): HomeWidget => ({ id: kind, kind, label: labelOf(kind), ...box });
/** A box given in cells of the old 12-column grid. */
const coarse = (kind: WidgetKind, box: { col: number; row: number; w: number; h: number }): HomeWidget =>
  make(kind, { col: box.col * FINER, row: box.row * FINER, w: box.w * FINER, h: box.h * FINER });

/**
 * What used to be fixed in and under the top card, now widgets, each set laid out from row 0. A 12-column layout gets each set
 * once, on top with everything else moved down (v1: insights and model boards; v2: accounts and music); removal then sticks.
 */
const TOP_SETS: readonly { readonly key: string; readonly widgets: readonly HomeWidget[] }[] = [
  {
    key: 'islx.v4.home.top-widgets.v1',
    widgets: [coarse('insights', { col: 0, row: 0, w: 12, h: 3 }), coarse('open-models', { col: 0, row: 3, w: 6, h: 5 }), coarse('frontier-models', { col: 6, row: 3, w: 6, h: 5 })],
  },
  {
    key: 'islx.v4.home.top-widgets.v2',
    widgets: [coarse('accounts', { col: 0, row: 0, w: 8, h: 4 }), coarse('spotify', { col: 8, row: 0, w: 4, h: 4 })],
  },
];

/** `top` above `rest`, with `rest` moved down by the rows `top` takes. */
const stack = (top: readonly HomeWidget[], rest: readonly HomeWidget[]): HomeWidget[] => {
  const h = Math.max(...top.map((w) => w.row + w.h));
  return [...top, ...rest.map((w) => ({ ...w, row: w.row + h }))];
};

// Fresh profiles and Reset layout use the same 48-column board. Saved layouts take precedence.
export const DEFAULT_LAYOUT: readonly HomeWidget[] = [
  make('hackertube', { col: 0, row: 0, w: 12, h: 88 }),
  make('hackathons', { col: 12, row: 0, w: 12, h: 28 }),
  make('news', { col: 24, row: 0, w: 12, h: 28 }),
  make('markets', { col: 36, row: 0, w: 12, h: 28 }),
  make('calendar', { col: 12, row: 28, w: 20, h: 28 }),
  make('feed-posthog', { col: 32, row: 28, w: 16, h: 32 }),
  make('feed-github', { col: 12, row: 56, w: 20, h: 32 }),
  make('notes', { col: 32, row: 60, w: 16, h: 28 }),
  make('social-linkedin', { col: 0, row: 88, w: 48, h: 52 }),
];

/**
 * Single-screen, zero-scroll Desktop Mode default layout.
 * Leaves the center wallpaper and right-edge Finder folder strip open and directly clickable,
 * and fits comfortably within one Mac screen without scrolling.
 */
export const DESKTOP_DEFAULT_LAYOUT: readonly HomeWidget[] = [
  make('date', { col: 0, row: 0, w: 10, h: 10 }),
  make('notes', { col: 0, row: 10, w: 10, h: 14 }),
  make('calendar', { col: 28, row: 0, w: 12, h: 14 }),
  make('threads', { col: 28, row: 14, w: 12, h: 10 }),
];

const STORAGE_KEY = 'islx.v4.home.widgets.v5';
export const DESKTOP_STORAGE_KEY = 'islx.v4.desktop.widgets.v1';
/** Layouts saved on the 12-column grid. */
const COARSE_KEY = 'islx.v4.home.widgets.v4';
/** The old default board, as saved: someone who never touched it gets the new one. */
const OLD_DEFAULT = 'accounts:0,0,8,4 approvals:6,17,6,8 decisions:0,25,12,8 efficiency:6,33,6,5 feed-github:0,42,6,8 feed-posthog:0,17,6,8 feed-sentry:6,42,6,8 frontier-models:6,7,6,5 health:6,12,6,5 insights:0,4,12,3 open-models:0,7,6,5 projects:6,38,6,4 repo:0,33,6,5 spotify:8,0,4,4 threads:0,12,6,5 usage:0,38,6,4';
const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Keeps known kinds once each, with a rectangle the grid can hold; repairs or places the rest. */
export function sanitizeLayout(raw: unknown): HomeWidget[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<WidgetKind>();
  const entries: { id: string; kind: WidgetKind; w: number; h: number; col?: number; row?: number }[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const { kind: saved, col, row, w, h } = entry as Record<string, unknown>;
    const kind = typeof saved === 'string' && Object.hasOwn(RENAMED, saved) ? RENAMED[saved] : saved;
    if (typeof kind !== 'string' || !(kind in WIDGET_CATALOG)) continue;
    const k = kind as WidgetKind;
    if (seen.has(k)) continue;
    seen.add(k);
    const sized = int(w) && int(h) && w >= MIN_W && h >= MIN_H && w <= GRID_COLUMNS;
    const preset = PRESETS[WIDGET_CATALOG[k].sizes[0]!];
    const wanted: (typeof entries)[number] = { id: k, kind: k, w: sized ? (w as number) : preset.w, h: sized ? (h as number) : preset.h };
    if (sized && int(col) && int(row) && col >= 0 && row >= 0) {
      wanted.col = col;
      wanted.row = row;
    }
    entries.push(wanted);
  }
  return autoPlace(entries).map((p) => ({ ...p, label: labelOf(p.kind) }));
}

export function withTopWidgets(layout: readonly HomeWidget[], store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): HomeWidget[] {
  let out = [...layout];
  for (const set of TOP_SETS) {
    if (store.getItem(set.key)) continue;
    store.setItem(set.key, '1');
    const missing = set.widgets.filter((t) => !out.some((w) => w.kind === t.kind));
    if (missing.length) out = stack(missing, out);
  }
  return out;
}

/**
 * Evens out the board: every widget rises into empty rows above it, and a gap beside it too narrow for any widget is
 * closed. Wider gaps stay, so a widget keeps the size its owner gave it. Runs on load and when a gesture ends.
 */
export function tidyLayout(layout: readonly HomeWidget[]): HomeWidget[] {
  const placed = compact(layout);
  for (const [i, w] of placed.entries()) {
    const others = placed.filter((_, j) => j !== i);
    const free = (from: number, to: number) => from >= 0 && to <= GRID_COLUMNS && !others.some((o) => overlaps(o, { col: from, row: w.row, w: to - from, h: w.h }));
    let right = w.col + w.w;
    while (free(right, right + 1)) right++;
    if (right - w.col - w.w < MIN_W) placed[i] = { ...w, w: right - w.col };
  }
  return placed;
}

/** A 12-column layout on the fine grid, or the new default when it is the old one untouched. */
export function fromCoarse(raw: unknown, store: Pick<Storage, 'getItem' | 'setItem'> = localStorage): HomeWidget[] | null {
  if (!Array.isArray(raw)) return null;
  const rows = raw.filter((e) => e && typeof e === 'object');
  if (rows.map((e) => `${e.kind}:${e.col},${e.row},${e.w},${e.h}`).sort().join(' ') === OLD_DEFAULT) return [...DEFAULT_LAYOUT];
  const layout = sanitizeLayout(rows.map(({ kind, col, row, w, h }) => ({ kind, col: col * FINER, row: row * FINER, w: w * FINER, h: h * FINER })));
  return layout && withTopWidgets(layout, store);
}

export function loadLayout(): HomeWidget[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const old = raw ? null : localStorage.getItem(COARSE_KEY);
    const saved = raw ? sanitizeLayout(JSON.parse(raw)) : old ? fromCoarse(JSON.parse(old)) : null;
    if (saved) return tidyLayout(saved);
  } catch {
    // unreadable or storage blocked: fall back to the default
  }
  return [...DEFAULT_LAYOUT];
}

export function saveLayout(layout: readonly HomeWidget[]): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout.map(({ kind, col, row, w, h }) => ({ kind, col, row, w, h }))));
    return true;
  } catch {
    return false;
  }
}

/** Adds a widget in the first free spot, at the first size it supports. */
export function addWidget(layout: readonly HomeWidget[], kind: WidgetKind): HomeWidget[] {
  if (layout.some((w) => w.kind === kind)) return [...layout];
  const preset = PRESETS[WIDGET_CATALOG[kind].sizes[0]!];
  return [...layout, make(kind, firstFit(layout, preset.w, preset.h))];
}

export function removeWidget(layout: readonly HomeWidget[], id: string): HomeWidget[] {
  return layout.filter((w) => w.id !== id);
}

export function loadDesktopLayout(): HomeWidget[] {
  try {
    const raw = localStorage.getItem(DESKTOP_STORAGE_KEY);
    if (raw) {
      const parsed = sanitizeLayout(JSON.parse(raw));
      if (parsed) return parsed;
    }
  } catch {
    // unreadable or storage blocked: fall back to the desktop default
  }
  return [...DESKTOP_DEFAULT_LAYOUT];
}

export function saveDesktopLayout(layout: readonly HomeWidget[]): boolean {
  try {
    localStorage.setItem(DESKTOP_STORAGE_KEY, JSON.stringify(layout.map(({ kind, col, row, w, h }) => ({ kind, col, row, w, h }))));
    return true;
  } catch {
    return false;
  }
}

export function addDesktopWidget(layout: readonly HomeWidget[], kind: WidgetKind, maxRows: number): HomeWidget[] {
  if (layout.some((w) => w.kind === kind)) return [...layout];
  const preset = PRESETS[WIDGET_CATALOG[kind].sizes[0]!];
  return [...layout, make(kind, firstFitInBounds(layout, preset.w, preset.h, maxRows))];
}

export const moveDesktopWidget = (layout: readonly HomeWidget[], id: string, col: number, row: number, maxRows: number): HomeWidget[] =>
  moveFreeInBounds(layout, id, col, row, maxRows);

export const resizeDesktopWidget = (layout: readonly HomeWidget[], id: string, box: Box, maxRows: number): HomeWidget[] =>
  resizeFreeInBounds(layout, id, box, maxRows);

export const clampDesktopLayout = (layout: readonly HomeWidget[], maxRows: number): HomeWidget[] =>
  clampLayoutToBounds(layout, maxRows);

export function nudgeDesktopWidget(layout: readonly HomeWidget[], id: string, dx: number, dy: number, maxRows: number): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me) return [...layout];
  return moveFreeInBounds(layout, id, me.col + dx, me.row + dy, maxRows);
}

/** Next preset size that fits inside the visible desktop bounds without applying upward gravity. */
export function cycleDesktopSize(layout: readonly HomeWidget[], id: string, maxRows: number): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me) return [...layout];
  const sizes = WIDGET_CATALOG[me.kind].sizes;
  const current = sizes.findIndex((s) => PRESETS[s].w === me.w && PRESETS[s].h === me.h);
  for (let step = 1; step <= sizes.length; step++) {
    const preset = PRESETS[sizes[(current + step) % sizes.length]!];
    const h = Math.min(preset.h, Math.max(MIN_H, Math.floor(maxRows)));
    const next = resizeFreeInBounds(layout, id, { col: me.col, row: me.row, w: preset.w, h }, maxRows);
    const updated = next.find((w) => w.id === id);
    if (updated && (updated.w !== me.w || updated.h !== me.h)) return next;
  }
  return [...layout];
}

/** Moves a widget to a cell; neighbours make room (moveInLayout). */
export const moveWidget = (layout: readonly HomeWidget[], id: string, col: number, row: number): HomeWidget[] => moveInLayout(layout, id, col, row);

/** One keyboard step: the nearest place in that direction that changes anything. */
export function nudgeWidget(layout: readonly HomeWidget[], id: string, dx: number, dy: number): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me) return [...layout];
  const reach = dx ? GRID_COLUMNS : Math.max(...layout.map((w) => w.row + w.h));
  for (let n = 1; n <= reach; n++) {
    const next = moveWidget(layout, id, me.col + dx * n, me.row + dy * n);
    const now = next.find((w) => w.id === id)!;
    if (dx ? (now.col - me.col) * dx > 0 : (now.row - me.row) * dy > 0) return next;
  }
  return [...layout];
}

/** Gives the resized widget priority, pushing only colliding neighbours down, including cascades. */
export function resizeWidget(layout: readonly HomeWidget[], id: string, w: number, h: number, origin?: { col: number; row: number }): HomeWidget[] {
  const me = layout.find((widget) => widget.id === id);
  if (!me || ![w, h, origin?.col ?? me.col, origin?.row ?? me.row].every(Number.isFinite)) return [...layout];
  const width = Math.min(GRID_COLUMNS, Math.max(MIN_W, Math.round(w)));
  const resized = {
    ...me,
    col: Math.min(GRID_COLUMNS - width, Math.max(0, Math.round(origin?.col ?? me.col))),
    row: Math.max(0, Math.round(origin?.row ?? me.row)),
    w: width,
    h: Math.max(MIN_H, Math.round(h)),
  };
  const placed = new Map<string, HomeWidget>([[id, resized]]);
  const neighbours = layout.filter((widget) => widget.id !== id).sort((a, b) => a.row - b.row || a.col - b.col);
  for (const widget of neighbours) {
    let next = widget;
    for (;;) {
      const collisions = [...placed.values()].filter((obstacle) => overlaps(next, obstacle));
      if (!collisions.length) break;
      next = { ...next, row: Math.max(...collisions.map((obstacle) => obstacle.row + obstacle.h)) };
    }
    placed.set(widget.id, next);
  }
  return layout.map((widget) => placed.get(widget.id)!);
}

/** The next preset size this widget supports, wrapping around. */
export function cycleSize(layout: readonly HomeWidget[], id: string): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me) return [...layout];
  const sizes = WIDGET_CATALOG[me.kind].sizes;
  const current = sizes.findIndex((s) => PRESETS[s].w === me.w && PRESETS[s].h === me.h);
  const next = PRESETS[sizes[(current + 1) % sizes.length]!];
  return resizeWidget(layout, id, next.w, next.h);
}

export const sizeOfWidget = (w: HomeWidget): WidgetSize => sizeFor(w.w, w.h);
