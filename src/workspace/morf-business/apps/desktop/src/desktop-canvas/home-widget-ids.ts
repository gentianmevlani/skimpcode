/**
 * The old Home's widgets on the desktop canvas (owner, 2026-11-06): ids, names, sizes and where the first set goes.
 * Pure data and placement, so the layout code and tests never load the widgets themselves.
 */
import { interestColumns } from '../lib/desktop-interests';
import { WIDGET_FEED_IDS, type FeedId } from '../../shared/integration-feeds';
import { getIntegration } from '../../shared/integrations';
import { AGENT_WORKSPACE_WIDGET_KINDS, GLANCE_KINDS, isAgentWorkspaceWidget, isGlanceKind, WIDGET_KINDS } from '../lib/home-layout';
import { CLOCK_ID, isClockCard } from './glance';
import type { DisplaySize, Placement } from './layout';

export const HOME_KINDS = ['news', 'hn-videos', 'stack-pulse', 'markets', 'calendar', 'music', 'social-x', 'social-reddit', 'calculator', 'tech-stack', ...GLANCE_KINDS] as const;
export type HomeKind = (typeof HOME_KINDS)[number];

export const homeId = (kind: string): string => `home:${kind}`;
export const feedWidgetId = (id: FeedId): string => homeId(`feed-${id}`);

/** Every home widget a saved layout may hold: the fixed ones, plus one per connectable tool. */
export const HOME_WIDGET_IDS: readonly string[] = [...HOME_KINDS.map(homeId), ...WIDGET_FEED_IDS.map(feedWidgetId)];

/** A second (third …) card of one connected tool, showing another project: `home:feed-posthog#2`. */
export const FEED_INSTANCE = /^(home:feed-[a-z0-9-]+)#([a-z0-9-]{1,24})$/;
export const feedInstanceId = (id: FeedId, instance: string): string => `${feedWidgetId(id)}#${instance}`;
/**
 * The card id without its instance: what its title, size and kind come from. A second Clock is an instance too
 * (`home:clock#2`, glance.ts): each Clock card keeps its own choice of clock.
 */
export const baseWidgetId = (id: string): string => FEED_INSTANCE.exec(id)?.[1] ?? (isClockCard(id) ? CLOCK_ID : id);

export const isHomeWidgetId = (id: string): boolean => HOME_WIDGET_IDS.includes(baseWidgetId(id));
export const isAgentWorkspaceWidgetId = (id: string): boolean => id.startsWith('home:') && isAgentWorkspaceWidget(id.slice('home:'.length));
/** The clock, the date and the other small ones: they come at their own small size, also when Morf is asked for one. */
export const isGlanceWidgetId = (id: string): boolean => id.startsWith('home:') && isGlanceKind(baseWidgetId(id).slice('home:'.length));
/**
 * The owner's own small widgets: the glance ones and the Calculator. They can sit on a desktop Morf lays out whole, each
 * at its own size (dashboard.ts fillFor).
 */
export const isSmallWidgetId = (id: string): boolean => isGlanceWidgetId(id) || id === homeId('calculator');

/** Morf's main card: on the board like any widget, moved and sized the same way. */
export const MAIN_CARD_ID = homeId('main');
/**
 * Everything Home's board can hold. The Folders card and the Screenshots deck (`home:folders`, `home:screenshots`) are
 * not in it: the Desktop is drawn as Finder icons now (owner, 2026-11-10), so a layout saved with those cards drops
 * them when it is read, and they never stand in the way of the cards that are left.
 */
export const BOARD_WIDGET_IDS: readonly string[] = [MAIN_CARD_ID, ...WIDGET_KINDS.map(homeId), ...HOME_WIDGET_IDS];

/**
 * What Morf can turn into on the desktop (owner, 2026-11-11: "morf should be able to morph into any of the widgets we
 * have", and "you actually shouldnt be able to make your own dashboard by picking widgets instead morf uses those widgets
 * when you ask him"). Every widget is in his toolbox; none is picked from a list. Not in it: the old main card (Morf is
 * the notch now) and the apps that were cut (Canvas, Create, Director Studio, the Agent Workspace cards). A saved desktop
 * drops anything outside it when it is read.
 */
const NOT_MORF = new Set<string>([MAIN_CARD_ID, ...['canvas', 'create', ...AGENT_WORKSPACE_WIDGET_KINDS].map(homeId)]);
export const MORF_WIDGET_IDS: readonly string[] = BOARD_WIDGET_IDS.filter((id) => !NOT_MORF.has(id));
export const isMorfWidget = (id: string): boolean => MORF_WIDGET_IDS.includes(id);

/** What a home widget id names: one of the fixed kinds, or a connected tool's feed. */
export function homeKindOf(id: string): { kind: HomeKind } | { feed: FeedId; instance: string | null } | null {
  if (!isHomeWidgetId(id)) return null;
  const instance = FEED_INSTANCE.exec(id)?.[2] ?? null;
  const rest = baseWidgetId(id).slice('home:'.length);
  if (rest.startsWith('feed-')) return { feed: rest.slice('feed-'.length) as FeedId, instance };
  return { kind: rest as HomeKind };
}

const TITLES: Record<HomeKind, string> = {
  'tech-stack': 'Tech stack',
  news: 'News',
  'hn-videos': 'Videos',
  // "Your numbers" is the top card's compact piece again (`numbers`, 2026-11-12); this card has its Edit Widgets name.
  'stack-pulse': 'Stack pulse',
  markets: 'Markets',
  calendar: 'Calendar',
  music: 'Music',
  'social-x': 'X',
  'social-reddit': 'Reddit',
  calculator: 'Calculator',
  clock: 'Clock',
  'world-clock': 'World clock',
  date: 'Date',
  weather: 'Weather',
  'focus-timer': 'Focus timer',
  notes: 'Notes',
  numbers: 'Your numbers',
  'next-up': 'Next up',
};

export function homeTitle(id: string): string {
  const what = homeKindOf(id);
  if (!what) return id;
  return 'feed' in what ? getIntegration(what.feed).name : TITLES[what.kind];
}

const SIZES: Record<HomeKind, { w: number; h: number }> = {
  'tech-stack': { w: 880, h: 1200 },
  news: { w: 360, h: 420 },
  'hn-videos': { w: 360, h: 300 },
  'stack-pulse': { w: 320, h: 240 },
  markets: { w: 320, h: 280 },
  calendar: { w: 300, h: 300 },
  music: { w: 320, h: 180 },
  'social-x': { w: 320, h: 420 },
  'social-reddit': { w: 320, h: 420 },
  calculator: { w: 232, h: 320 },
  // A Mac's small widget is about 170 points square: the clock and the date are one, the rest as wide as they need.
  clock: { w: 176, h: 176 },
  'world-clock': { w: 360, h: 176 },
  date: { w: 176, h: 176 },
  weather: { w: 240, h: 176 },
  'focus-timer': { w: 240, h: 220 },
  // A pad to type on, three figures side by side, and one event with its countdown.
  notes: { w: 260, h: 240 },
  numbers: { w: 320, h: 176 },
  'next-up': { w: 240, h: 176 },
};
const FEED_SIZE = { w: 320, h: 240 };
/** Widgets of the old Home that need more than a feed's room when first added. */
const KIND_SIZES: Readonly<Record<string, { w: number; h: number }>> = {
  'claude-accounts': { w: 520, h: 380 },
  'tidy-up': { w: 360, h: 260 },
  // Four folders two by two, with the room a glass folder fans its files into.
  'business-folders': { w: 560, h: 480 },
  // The newer features' small widgets (FeatureWidgets.tsx): a label, one value, one line and one action, like Your numbers.
  'time-warp': { w: 320, h: 196 },
  invoices: { w: 300, h: 196 },
  'staff-schedule': { w: 320, h: 196 },
  'morf-phone': { w: 320, h: 196 },
  // The Shop's row of previews: three cards wide.
  shop: { w: 640, h: 300 },
  'social-linkedin': { w: 320, h: 420 },
  terminal: { w: 560, h: 340 },
  email: { w: 520, h: 640 },
  'card-deck': { w: 380, h: 460 },
  'layered-stack': { w: 380, h: 340 },
  'screenshot-slideshow': { w: 560, h: 360 },
  'calendar-agenda': { w: 320, h: 420 },
  'calendar-week': { w: 640, h: 300 },
  'site-claude': { w: 520, h: 640 },
  'site-codex': { w: 520, h: 640 },
  'search-perplexity': { w: 420, h: 132 },
  'site-github': { w: 520, h: 640 },
  'site-github-pulls': { w: 520, h: 520 },
  'site-github-issues': { w: 520, h: 520 },
  'site-github-trending': { w: 440, h: 640 },
  'site-facebook': { w: 520, h: 640 },
  'search-google': { w: 420, h: 88 },
  'site-cursor': { w: 520, h: 640 },
  'site-vscode': { w: 520, h: 640 },
  'site-opencode': { w: 520, h: 640 },
  'site-vercel': { w: 520, h: 640 },
  'site-linear': { w: 520, h: 640 },
  'site-stackoverflow': { w: 520, h: 640 },
  'site-npm': { w: 520, h: 640 },
  'site-mdn': { w: 520, h: 640 },
  'site-square': { w: 520, h: 640 },
  'site-quickbooks': { w: 520, h: 640 },
  'site-calendly': { w: 520, h: 640 },
  // Morf's apps come in at a size their whole window reads at; the owner sizes them from there.
  create: { w: 760, h: 580 },
  canvas: { w: 880, h: 620 },
  'agent-rooms': { w: 320, h: 460 },
  'agent-conversation': { w: 520, h: 460 },
  'agent-inspector': { w: 360, h: 460 },
  // A video editor and a landing director need a timeline's width; without this it would come in at a feed's 320x240.
};

export function homeSize(rawId: string): { w: number; h: number } {
  const id = baseWidgetId(rawId);
  const own = KIND_SIZES[id.slice('home:'.length)];
  if (id.startsWith('home:') && own) return own;
  const what = homeKindOf(id);
  return what && 'kind' in what ? SIZES[what.kind] : FEED_SIZE;
}

type Size = DisplaySize;
interface Rect { x: number; y: number; w: number; h: number }

const GUTTER = 16;
const STEP = 8;

const hits = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w + GUTTER && b.x < a.x + a.w + GUTTER && a.y < b.y + b.h + GUTTER && b.y < a.y + a.h + GUTTER;

/** No card is added smaller than a standard one, or under half the size it asked for. */
const ADD_MIN = { w: 280, h: 136 };
const ADD_STEPS = [0.9, 0.8, 0.7, 0.6, 0.5];

/**
 * The sizes a new card tries, largest first: its own, then smaller, keeping its shape. A board with no hole as big as
 * Create or the Canvas still takes it, smaller, rather than leave the owner's click doing nothing (2026-11-08).
 */
export function addSizes(size: { w: number; h: number }): { w: number; h: number }[] {
  const smaller = ADD_STEPS.map((s) => ({ w: Math.round(size.w * s), h: Math.round(size.h * s) })).filter((s) => s.w >= ADD_MIN.w && s.h >= ADD_MIN.h);
  return [size, ...smaller];
}

/**
 * The strip kept clear for Morf's conversation bar, bottom centre (MORF_BUDDY_TALK: 640x156, 24 above the Dock edge):
 * 680 wide with its margins, and 196 high, the tightest that still clears it (156 + 24 + 16). freeSpot and the whole-
 * desktop layout (dashboard.ts) both keep out of it.
 */
export const MORF_BAR = { w: 680, h: 196 } as const;

/** The first free spot reading down each column from the left, below the page bar's room (TOP); null when nothing fits. */
export function freeSpot(display: Size, size: { w: number; h: number }, taken: readonly Rect[]): { x: number; y: number } | null {
  // Morf's conversation bar sits bottom centre while he listens (MORF_BUDDY_TALK, 640x156, 24 above the Dock edge): a new
  // card never lands under him (owner, 2026-11-11: "move morf out of the way so you can see the entire invoice").
  const bar = { x: Math.round((display.width - MORF_BAR.w) / 2), y: display.height - MORF_BAR.h, ...MORF_BAR };
  for (let x = GUTTER; x + size.w <= display.width - GUTTER; x += STEP) {
    for (let y = TOP; y + size.h <= display.height - GUTTER; y += STEP) {
      const at = { x, y, w: size.w, h: size.h };
      if (!taken.some((b) => hits(at, b)) && !hits(at, bar)) return { x, y };
    }
  }
  return null;
}

/** Room above the widgets for the date range and Edit Widgets, and the desktop's edge and gaps, as the window draws them. */
const TOP = 64;
const MARGIN = 24;
const GAP = 20;
const COLUMN_GAP = 32;
/** Apple's small widget at its largest and smallest: the window's own unit, eight across. */
const CELL_MAX = 176;
const CELL_MIN = 104;
const MAIN_H = 548;
/** Below this a widget at the foot of a column is left for Edit Widgets, not squeezed in. */
const SHORTEST = 160;

/** Rows are fractions of a cell so each card gets the height its content needs (measured 2026-11-09 on a 3440x1409 screen):
 *  the Music player, the month grid and the Markets list were all cut off at whole rows, and Stack pulse sat mostly empty. */
// No Tidy Up here: it lists Xcode and npm caches, which a bakery or garage owner's first board must not show; the "A tidy Mac" interest and the This Mac page still bring it (real app, 2026-11-17).
const LEFT_COLUMN: readonly (readonly [string, number])[] = [['stack-pulse', 1.4], ['feed-stripe', 1.6]];
const UNDER_MAIN: readonly (readonly [string, number])[] = [['email', 2.4]];

/**
 * Home as it starts (owner, 2026-11-07, "make the desktop version match the window version"): the window's two columns
 * centred the way it centres them, the main card top middle, and the right side left clear for the Desktop's own icons,
 * where a Mac shows them. What does not fit stays in Edit Widgets. `interests` (the onboarding interview, 2026-11-09)
 * pick the cards of the two stacks; with none, the stacks are the shipped ones.
 */
export function arrangeHome(display: Size, interests: readonly string[] = []): Placement[] {
  const { left: leftCards, under: underCards } = interestColumns(interests, { left: LEFT_COLUMN, under: UNDER_MAIN });
  const cell = Math.min(CELL_MAX, Math.max(CELL_MIN, Math.floor((display.width - 2 * MARGIN - 2 * COLUMN_GAP - 5 * GAP) / 8)));
  const side = 2 * cell + GAP;
  const mid = 4 * cell + 3 * GAP;
  const left = Math.max(MARGIN, Math.round((display.width - (2 * side + mid + 2 * COLUMN_GAP)) / 2));
  const middle = left + side + COLUMN_GAP;
  const floor = display.height - MARGIN;
  const place = (x: number, w: number, from: number, items: readonly (readonly [string, number])[]): Placement[] => {
    const out: Placement[] = [];
    let y = from;
    for (const [kind, rows] of items) {
      const full = rows * cell + (rows - 1) * GAP;
      const h = Math.min(full, floor - y);
      if (h < Math.min(full, SHORTEST)) break;
      out.push({ widgetId: homeId(kind), x, y, w, h });
      y += h + GAP;
    }
    return out;
  };
  // Cards take the height their content needs. On a screen too short to show the first three that way, whole rows keep
  // them on the board (cut-off content scrolls) rather than leaving them for Edit Widgets.
  const stack = (x: number, w: number, from: number, items: readonly (readonly [string, number])[]): Placement[] => {
    const fitted = place(x, w, from, items);
    if (fitted.length >= Math.min(3, items.length)) return fitted;
    const whole = place(x, w, from, items.map(([kind, rows]) => [kind, Math.max(1, Math.floor(rows))] as const));
    return whole.length > fitted.length ? whole : fitted;
  };
  // No main card since 2026-11-11 (Morf is the notch): the middle column starts at the top.
  return [
    ...stack(left, side, TOP, leftCards),
    ...stack(middle, mid, TOP, underCards),
  ];
}

/** What Home has no room for: the rest of what the owner asked to see on the desktop, on the monitors beside the first. */
const EXTRA_MONITOR_IDS: readonly string[] = [feedWidgetId('posthog'), homeId('card-deck')];

export function arrangeExtraMonitor(display: Size): Placement[] {
  const out: Placement[] = [];
  for (const widgetId of EXTRA_MONITOR_IDS) {
    const size = homeSize(widgetId);
    const spot = freeSpot(display, size, out);
    if (spot) out.push({ widgetId, ...spot, ...size });
  }
  return out;
}

/**
 * What a new page can start as (owner, 2026-11-09: "more pages ... a news page, discover, create, etc"). Each is only a
 * first arrangement: every card on it moves, resizes and goes like any other, and Blank is an empty page.
 */
export const PAGE_TEMPLATES = [
  { id: 'blank', name: 'Blank', cards: [] },
  { id: 'money', name: 'Money', cards: ['feed-stripe', 'stack-pulse', 'feed-posthog'] },
  { id: 'inbox', name: 'Inbox', cards: ['email', 'feed-twilio', 'feed-slack'] },
  { id: 'mac', name: 'This Mac', cards: ['tidy-up', 'card-deck', 'layered-stack'] },
] as const;
export type PageTemplateId = (typeof PAGE_TEMPLATES)[number]['id'];

/** A template's cards on `display`, each at the first free spot that fits it, smaller if it has to be; a card with no room is left off. */
export function arrangeTemplate(display: Size, id: PageTemplateId): Placement[] {
  const template = PAGE_TEMPLATES.find((t) => t.id === id);
  const out: Placement[] = [];
  for (const kind of template?.cards ?? []) {
    const widgetId = homeId(kind);
    for (const size of addSizes(homeSize(widgetId))) {
      const spot = freeSpot(display, size, out);
      if (spot) { out.push({ widgetId, ...spot, ...size }); break; }
    }
  }
  return out;
}
