/**
 * Home's widget layout: which widgets the owner keeps, and the exact cells each one occupies on a
 * free grid (lib/free-layout.ts): gaps are allowed; resizing pushes neighbours out of the way. Kept in localStorage;
 * anything unreadable falls back to the default.
 */
import { WIDGET_FEED_IDS, FEED_DESCRIPTIONS, isFeedId, type FeedId } from '../../shared/integration-feeds';
import { getIntegration, isDeveloperIntegration } from '../../shared/integrations';

export const HOME_LAYOUT_CHANGED_EVENT = 'wholestack:home-layout-changed';

import type { WidgetSize } from '../components/ui/draggable-widget-grid';
import { autoPlace, canPlace, firstFit, overlaps, GRID_COLUMNS, MIN_H, MIN_W, PRESETS, sizeFor, type Placed } from './free-layout';

export const AGENT_WORKSPACE_WIDGET_KINDS = ['agent-rooms', 'agent-conversation', 'agent-inspector'] as const;
export type AgentWorkspaceWidgetKind = (typeof AGENT_WORKSPACE_WIDGET_KINDS)[number];
export const isAgentWorkspaceWidget = (kind: string): kind is AgentWorkspaceWidgetKind =>
  AGENT_WORKSPACE_WIDGET_KINDS.some((widget) => widget === kind);

/**
 * Small glanceable widgets (owner, 2026-11-11: "add the clock component we can put in and other small widgets like that"):
 * a clock, a world clock, today's date, the weather and a focus timer. Each starts at a small widget's size and reads at
 * any size it is pulled to (desktop-canvas/GlanceWidgets.tsx). Since 2026-11-12 ("bring back ... a notes widget, and
 * anything else we were missing") also Notes, and the top card's Your numbers and Next up.
 */
export const GLANCE_KINDS = ['clock', 'world-clock', 'date', 'weather', 'focus-timer', 'notes', 'numbers', 'next-up'] as const;
export type GlanceKind = (typeof GLANCE_KINDS)[number];
export const isGlanceKind = (kind: string): kind is GlanceKind => (GLANCE_KINDS as readonly string[]).includes(kind);

export type WidgetKind =
  | 'apps'
  | 'calendar'
  | 'calendar-agenda'
  | 'calendar-week'
  | GlanceKind
  | 'calculator'
  | 'launcher'
  | 'terminal'
  | 'email'
  | 'card-deck'
  | 'layered-stack'
  | 'screenshot-slideshow'
  | 'spotify'
  | 'music'
  | 'next-action'
  | 'project-memory'
  | 'project-health'
  | 'promise-tracker'
  | 'stack-pulse'
  | 'ai-subscriptions'
  | 'usage-claude'
  | 'usage-codex'
  | 'claude-accounts'
  | 'tidy-up'
  | 'business-folders'
  // Morf's newer features as widgets (owner, 2026-11-16): desktop-canvas/FeatureWidgets.tsx.
  | 'time-warp'
  | 'invoices'
  | 'staff-schedule'
  | 'morf-phone'
  | 'shop'
  | 'news'
  | 'hn-videos'
  | 'markets'
  | 'social-reddit'
  | 'social-x'
  | 'social-linkedin'
  | 'site-claude'
  | 'site-codex'
  | 'search-perplexity'
  | 'site-github'
  | 'site-github-pulls'
  | 'site-github-issues'
  | 'site-github-trending'
  | 'site-facebook'
  | 'search-google'
  | 'site-cursor'
  | 'site-vscode'
  | 'site-opencode'
  | 'site-vercel'
  | 'site-linear'
  | 'site-stackoverflow'
  | 'site-npm'
  | 'site-mdn'
  | 'site-square'
  | 'site-quickbooks'
  | 'site-calendly'
  | 'create'
  | 'canvas'
  | AgentWorkspaceWidgetKind
  | `feed-${FeedId}`;

export interface HomeWidget extends Placed {
  readonly kind: WidgetKind;
  readonly label: string;
}

export interface WidgetSpec {
  readonly label: string;
  readonly description: string;
  /** Sizes the widget reads well at; the first is what it is added at. */
  readonly sizes: readonly WidgetSize[];
  /** Where Add widget lists it; ungrouped widgets come first. Grouped ones sit outside the cap on Morf's own widgets. */
  readonly group?: 'apps' | 'services' | 'world' | 'glance';
}

const FEED_WIDGET_CATALOG = WIDGET_FEED_IDS.reduce((catalog, id) => {
  catalog[`feed-${id}`] = { label: getIntegration(id).name, description: FEED_DESCRIPTIONS[id], sizes: ['lg', 'wide', 'xl', 'tall', 'sm'], group: 'services' };
  return catalog;
}, {} as Record<`feed-${FeedId}`, WidgetSpec>);

export const WIDGET_CATALOG: { readonly [K in WidgetKind]: WidgetSpec } = {
  calendar: { label: 'Calendar', description: 'This month at a glance', sizes: ['sm', 'tall', 'lg', 'wide'] },
  'calendar-agenda': { label: 'Agenda', description: 'What is coming over the next two weeks, day by day', sizes: ['tall', 'lg', 'wide', 'sm'] },
  'calendar-week': { label: 'Week', description: 'This week, seven days side by side with what is on each', sizes: ['wide', 'xl', 'lg', 'tall', 'sm'] },
  // The small ones (GLANCE_KINDS), listed apart and outside the dozen like the outside world. World clock first, so its
  // words are heard before the plain clock's.
  'world-clock': { label: 'World clock', description: 'The time in two or three cities, with how far ahead or behind each is', sizes: ['wide', 'lg', 'sm', 'tall'], group: 'glance' },
  clock: { label: 'Clock', description: 'The time now, as a digital, analog, big, lens, flip or disc clock; each clock on the desktop keeps its own', sizes: ['sm', 'lg', 'tall', 'wide'], group: 'glance' },
  date: { label: 'Date', description: 'Today: the day of the week and a big day number', sizes: ['sm', 'lg', 'tall', 'wide'], group: 'glance' },
  weather: { label: 'Weather', description: 'The temperature now and today’s high and low, for the city you choose', sizes: ['sm', 'lg', 'wide', 'tall'], group: 'glance' },
  'focus-timer': { label: 'Focus timer', description: 'A 15, 25, 45 or 60 minute countdown to stay on one thing', sizes: ['sm', 'lg', 'tall', 'wide'], group: 'glance' },
  // Back from the top card (owner, 2026-11-12): its Notes pad, now one per business, and its Your numbers and Next up.
  notes: { label: 'Notes', description: 'A pad to type on, kept as you type, one for each business', sizes: ['lg', 'sm', 'tall', 'wide'], group: 'glance' },
  numbers: { label: 'Your numbers', description: 'What you sold or billed this month and how it compares, from your own records', sizes: ['wide', 'lg', 'sm', 'tall'], group: 'glance' },
  'next-up': { label: 'Next up', description: 'The next event on your calendars, counting down', sizes: ['sm', 'lg', 'wide', 'tall'], group: 'glance' },
  // On the desktop since 2026-11-11 (Morf's and the app grid's); in Edit Widgets since 2026-11-12.
  calculator: { label: 'Calculator', description: 'Add, subtract, multiply and divide, by hand or by asking SkimpCode', sizes: ['sm', 'tall', 'lg'], group: 'glance' },
  'card-deck': { label: 'Card deck', description: 'Your Desktop screenshots as a deck of prints: throw the top one and it tucks under the pile', sizes: ['tall', 'lg', 'xl', 'wide', 'sm'], group: 'apps' },
  'layered-stack': { label: 'Layered stack', description: 'Your Desktop screenshots piled up, fanning out when the pointer is over them', sizes: ['lg', 'tall', 'wide', 'xl', 'sm'], group: 'apps' },
  'screenshot-slideshow': { label: 'Screenshot slideshow', description: 'Every screenshot you take, newest first, tumbling one after another. Click one to open it', sizes: ['wide', 'lg', 'xl', 'tall', 'sm'], group: 'apps' },
  email: { label: 'Email', description: 'Your inbox, whichever mail app you use: Gmail, Outlook, Superhuman, iCloud, Proton, Fastmail, Yahoo, HEY or Resend, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  terminal: { label: 'Terminal', description: 'A shell in your project folder, run through SkimpCode’s governed execution engine', sizes: ['wide', 'lg', 'xl', 'tall', 'sm'], group: 'apps' },
  launcher: { label: 'Apps on this computer', description: 'Pin apps and open them from Home', sizes: ['wide', 'lg', 'tall', 'sm', 'xl'] },
  spotify: { label: 'Spotify', description: 'A playlist, album or podcast player', sizes: ['lg', 'wide', 'sm', 'tall'] },
  music: { label: 'Music', description: 'Native Apple Music and Spotify controls', sizes: ['lg', 'tall', 'wide', 'sm'], group: 'services' },
  apps: { label: 'Your apps', description: 'Operations chart and every app', sizes: ['xl', 'lg', 'wide', 'sm'] },
  // Project Intelligence (LOCK-P1-HOME-01): project health, memory, requirements, impact, next action.
  'next-action': { label: 'Recommended next action', description: 'One prioritized next step backed by actual project conditions', sizes: ['wide', 'lg', 'sm', 'tall', 'xl'] },
  'project-health': { label: 'Project health', description: 'Blockers, broken journeys, dependency findings, runtime errors', sizes: ['lg', 'wide', 'xl', 'tall', 'sm'] },
  'promise-tracker': { label: 'Verified requirements', description: 'Track implemented, exercised, and verified requirements', sizes: ['wide', 'lg', 'xl', 'tall', 'sm'] },
  'project-memory': { label: 'Project memory', description: 'Recorded project activity, decisions, and unfinished items', sizes: ['wide', 'lg', 'xl', 'tall', 'sm'] },
  // Your services: live reads with the keys in Settings › Integrations (home-widgets/IntegrationWidgets.tsx).
  'stack-pulse': { label: 'Stack pulse', description: 'One headline number per connected service', sizes: ['lg', 'tall', 'wide', 'sm', 'xl'], group: 'services' },
  'usage-claude': { label: 'Claude usage', description: 'Your Claude plan: the 5-hour session and the week, and when each resets', sizes: ['sm', 'wide', 'lg'], group: 'services' },
  'usage-codex': { label: 'Codex usage', description: 'Your Codex plan: the 5-hour session and the week, and when each resets', sizes: ['sm', 'wide', 'lg'], group: 'services' },
  'claude-accounts': { label: 'Claude accounts', description: 'Every Claude account you saved: switch in a click, or automatically at the limit', sizes: ['lg', 'wide', 'tall', 'xl', 'sm'], group: 'services' },
  // Tidy Up (owner, 2026-11-07, Morf's own since "make the clean my mac ours"): what the usual clutter takes, measured in main.
  // The business's own folders (owner, 2026-11-12): Invoices, Schedules, Receipts, Documents, kept apart for each business.
  'business-folders': { label: 'Business folders', description: 'Folders for your business: invoices, customers, spreadsheets, receipts, contracts, schedules, documents, and any you make. Drop files on one to keep a copy', sizes: ['lg', 'tall', 'wide', 'xl', 'sm'], group: 'apps' },
  'time-warp': { label: 'Time warp', description: 'Replay your last year with one change, and the best change SkimpCode found last night', sizes: ['sm', 'lg', 'wide', 'tall'], group: 'apps' },
  invoices: { label: 'Invoices', description: 'What customers owe on the invoices you sent, and a new invoice in one click', sizes: ['sm', 'lg', 'wide', 'tall'], group: 'apps' },
  'staff-schedule': { label: 'This week’s schedule', description: 'Who works today, from the week you posted to your staff', sizes: ['sm', 'lg', 'wide', 'tall'], group: 'apps' },
  'morf-phone': { label: 'SkimpCode on your phone', description: 'Whether your iPhone has today’s copy of your business, and a way to send it now', sizes: ['sm', 'lg', 'wide', 'tall'], group: 'apps' },
  'tidy-up': { label: 'Tidy Up', description: 'How much room caches, logs, build files and the Trash take, and a checked way to move them to the Trash', sizes: ['lg', 'sm', 'wide', 'tall'], group: 'services' },
  'ai-subscriptions': { label: 'AI subscriptions', description: 'Your ChatGPT and Claude connections and agent selection', sizes: ['lg', 'tall', 'wide', 'sm'], group: 'services' },
  // The Shop door, off the sidebar since 2026-10-29 (owner): the shelf that ships with Morf (src/supply/items).
  shop: { label: 'Shop', description: 'Pages, sections, shaders and icons to start from, included with SkimpCode', sizes: ['wide', 'xl', 'lg', 'tall', 'sm'] },
  // Your world (owner, 2026-11-02): the outside world on Home, so Morf is a place to stay. Like services, these are
  // listed apart in Add widget and sit outside the cap on Morf's own widgets. Public reads, no keys (home-feeds.ts).
  // News took the Shop's place across the top of Home; the Shop sits beside the rest again since 2026-11-09.
  news: { label: 'News', description: 'News for your kind of business; Hacker News and the startup sources one tap away', sizes: ['wide', 'xl', 'lg', 'tall', 'sm'], group: 'world' },
  'hn-videos': { label: 'Videos', description: 'Recommended YouTube videos for your kind of business', sizes: ['wide', 'xl', 'lg', 'sm'], group: 'world' },
  markets: { label: 'Markets', description: 'Live crypto and stock prices with animated charts', sizes: ['lg', 'tall', 'wide', 'sm', 'xl'], group: 'world' },
  // Social through the owner's Composio key (social-feeds.ts): each network's own rules on reading and posting apply.
  'social-reddit': { label: 'Reddit', description: 'Reddit itself: your front page, posts and comments, signed in once', sizes: ['tall', 'lg', 'wide', 'sm', 'xl'], group: 'world' },
  'social-x': { label: 'X', description: 'X itself: your timeline and posting, signed in once', sizes: ['tall', 'lg', 'wide', 'sm', 'xl'], group: 'world' },
  'social-linkedin': { label: 'LinkedIn', description: 'LinkedIn itself: your feed and posting, signed in once', sizes: ['lg', 'wide', 'sm', 'tall'], group: 'world' },
  'site-claude': { label: 'Claude', description: 'Claude itself: your chats and projects, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'search-perplexity': { label: 'Perplexity', description: 'A search bar: ask Perplexity anything and read the answer in your browser', sizes: ['sm', 'wide', 'lg'], group: 'world' },
  'site-github': { label: 'GitHub', description: 'GitHub itself: your feed, repositories and notifications, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-github-pulls': { label: 'GitHub pull requests', description: 'Your pull requests on GitHub: yours, assigned to you and waiting on your review', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-github-issues': { label: 'GitHub issues', description: 'Your issues on GitHub: assigned to you, created by you and mentioning you', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-github-trending': { label: 'GitHub trending', description: 'The top trending repositories on GitHub today, with stars and languages', sizes: ['tall', 'xl', 'lg', 'wide', 'sm'], group: 'world' },
  'site-facebook': { label: 'Facebook', description: 'Facebook itself: your feed, pages and messages, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'world' },
  'search-google': { label: 'Google', description: 'A search bar: search Google and read the results in your browser', sizes: ['sm', 'wide', 'lg'], group: 'world' },
  'site-cursor': { label: 'Cursor', description: 'Cursor itself: your agents and dashboard, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-vscode': { label: 'VS Code', description: 'VS Code in the browser (vscode.dev): open a repository and edit, signed in with GitHub once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-opencode': { label: 'OpenCode', description: 'OpenCode itself: your sessions and account, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-vercel': { label: 'Vercel', description: 'Vercel itself: your projects, deployments and logs, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-linear': { label: 'Linear', description: 'Linear itself: your issues and cycles, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-stackoverflow': { label: 'Stack Overflow', description: 'Stack Overflow itself: questions and answers, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'world' },
  'site-npm': { label: 'npm', description: 'npm itself: search packages and read their pages, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'world' },
  'site-mdn': { label: 'MDN Web Docs', description: 'MDN Web Docs: the web platform reference, searched in place', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'world' },
  'site-codex': { label: 'Codex', description: 'Codex itself: your tasks and repositories, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  // Customize's Services (owner, 2026-11-15): the real dashboards, signed in once inside the card, like Claude and Codex.
  'site-square': { label: 'Square', description: 'Square itself: your sales, items and payments dashboard, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-quickbooks': { label: 'QuickBooks', description: 'QuickBooks Online itself: your invoices, expenses and reports, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  'site-calendly': { label: 'Calendly', description: 'Calendly itself: your scheduled meetings and booking links, signed in once', sizes: ['xl', 'lg', 'tall', 'wide', 'sm'], group: 'services' },
  // Morf's own apps as widgets (owner, 2026-11-08): the whole app in the card, as the desktop draws it
  // (components/app-widgets). Listed apart, outside the cap on Morf's own widgets, like services.
  create: { label: 'Create', description: 'Videos, ads and landing pages, in one place', sizes: ['xl', 'lg', 'wide', 'tall', 'sm'], group: 'apps' },
  canvas: { label: 'Canvas', description: 'The free board for images, layouts and ideas', sizes: ['xl', 'lg', 'wide', 'tall', 'sm'], group: 'apps' },
  'agent-rooms': { label: 'Agent rooms', description: 'Choose a room and see its agent status', sizes: ['tall', 'lg', 'xl', 'sm'], group: 'apps' },
  'agent-conversation': { label: 'Agent conversation', description: 'Read the selected room and open it in Workspace', sizes: ['xl', 'wide', 'lg', 'sm'], group: 'apps' },
  'agent-inspector': { label: 'Workspace inspector', description: 'Inspect the selected scope, files and proof', sizes: ['tall', 'lg', 'xl', 'sm'], group: 'apps' },
  ...FEED_WIDGET_CATALOG,
};

/** The integration a service widget reads, or null for every other widget. */
export const feedOf = (kind: WidgetKind): import('../../shared/integration-feeds').FeedId | null =>
  isFeedId(kind.slice(5)) && kind.startsWith('feed-') ? kind.slice(5) as FeedId : null;

export const WIDGET_KINDS = Object.keys(WIDGET_CATALOG) as WidgetKind[];

const DEVELOPER_WIDGETS: ReadonlySet<string> = new Set([
  'terminal', 'project-memory', 'project-health', 'next-action', 'promise-tracker', 'stack-pulse',
  'tech-stack', 'hn-videos', 'ai-subscriptions', 'usage-claude', 'usage-codex', 'claude-accounts',
  'site-codex', 'site-claude', 'site-github', 'site-github-pulls', 'site-github-issues', 'site-github-trending',
  'site-cursor', 'site-vscode', 'site-opencode', 'site-vercel', 'site-linear', 'site-stackoverflow',
  'site-npm', 'site-mdn', ...AGENT_WORKSPACE_WIDGET_KINDS,
]);

export function isDeveloperWidget(kind: string): boolean {
  const feed = kind.startsWith('feed-') ? kind.slice(5) : null;
  return feed && isFeedId(feed) ? isDeveloperIntegration(feed) : DEVELOPER_WIDGETS.has(kind);
}

const labelOf = (kind: WidgetKind) => WIDGET_CATALOG[kind].label;

/** A widget with a position still to be found: the form layouts are written in before placement. */
interface Wanted {
  id: string;
  kind: WidgetKind;
  w: number;
  h: number;
  col?: number;
  row?: number;
}

const want = (kind: WidgetKind, size?: WidgetSize, at?: { col: number; row: number; w?: number; h?: number }): Wanted => {
  const preset = PRESETS[size ?? WIDGET_CATALOG[kind].sizes[0]!];
  return { id: kind, kind, w: at?.w ?? preset.w, h: at?.h ?? preset.h, ...(at ? { col: at.col, row: at.row } : {}) };
};

const place = (entries: readonly Wanted[]): HomeWidget[] => autoPlace(entries).map((e) => ({ id: e.id, kind: e.kind, label: labelOf(e.kind), col: e.col, row: e.row, w: e.w, h: e.h }));

/**
 * Home as it ships (owner, 2026-10-24: "arrange the widgets to look aesthetically pleasing and make it the default look"):
 * the story first (since your last session, project health) in two halves; then verified requirements left with the
 * services beside it: Sentry and Vercel, Twilio, and PostHog right. Volition, ShipGate and VibeCheck no longer have
 * widgets (owner, 2026-11-09). The bright Recommended next action tile stays off (see withPulseWidgets). Your apps,
 * personal extras (calendar, launcher, music) and the deeper developer charts start in Add widget. The owner moves any of it.
 */
export const DEFAULT_KINDS: readonly WidgetKind[] = [
  'project-memory', 'project-health', 'promise-tracker',
  'feed-sentry', 'feed-vercel', 'feed-twilio', 'feed-posthog',
];

export const DEFAULT_LAYOUT: readonly HomeWidget[] = place([
  want('project-memory', undefined, { col: 0, row: 0, w: 6, h: 5 }),
  want('project-health', undefined, { col: 6, row: 0, w: 6, h: 5 }),
  want('promise-tracker', undefined, { col: 0, row: 5, w: 6, h: 5 }),
  want('feed-posthog', undefined, { col: 6, row: 5, w: 6, h: 15 }),
  want('feed-sentry', undefined, { col: 0, row: 10, w: 3, h: 5 }),
  want('feed-vercel', undefined, { col: 3, row: 10, w: 3, h: 5 }),
  want('feed-twilio', undefined, { col: 0, row: 15, w: 6, h: 5 }),
]);

const STORAGE_KEY = 'wholestack.home.widgets.v2';
/** The sequence-and-size layout this replaced; read once so an owner keeps their widgets. */
const LEGACY_KEY = 'wholestack.home.widgets.v1';

/** Kinds that were renamed: a layout saved under the old name keeps its widget, in the same place. */
export const RENAMED_KINDS: Readonly<Record<string, WidgetKind>> = {
  // Owner, 2026-11-07: CleanMyMac became Morf's own Tidy Up.
  cleanmymac: 'tidy-up',
};

const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Keeps known kinds once each, with a rectangle the grid can hold; repairs or places the rest. */
export function sanitizeLayout(raw: unknown): HomeWidget[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<WidgetKind>();
  const entries: Wanted[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const { kind: saved, size, col, row, w, h } = entry as Record<string, unknown>;
    const kind = typeof saved === 'string' ? (RENAMED_KINDS[saved] ?? saved) : saved;
    if (typeof kind !== 'string' || !(kind in WIDGET_CATALOG) || isAgentWorkspaceWidget(kind)) continue;
    const k = kind as WidgetKind;
    if (seen.has(k)) continue;
    seen.add(k);
    const sized = int(w) && int(h) && w >= MIN_W && h >= MIN_H && w <= GRID_COLUMNS;
    const preset = PRESETS[WIDGET_CATALOG[k].sizes.includes(size as WidgetSize) ? (size as WidgetSize) : WIDGET_CATALOG[k].sizes[0]!];
    const wanted: Wanted = { id: k, kind: k, w: sized ? (w as number) : preset.w, h: sized ? (h as number) : preset.h };
    if (sized && int(col) && int(row) && col >= 0 && row >= 0) {
      wanted.col = col;
      wanted.row = row;
    }
    entries.push(wanted);
  }
  return place(entries);
}

function storage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadLayout(): HomeWidget[] {
  const store = storage();
  for (const key of [STORAGE_KEY, LEGACY_KEY]) {
    const raw = store?.getItem(key);
    if (!raw) continue;
    try {
      const layout = sanitizeLayout(JSON.parse(raw));
      if (layout) return withShopShelf(withNewsForShop(withShopCarousel(withShopWidget(withPulseWidgets(layout, store), store), store), store), store);
    } catch {
      /* try the next key */
    }
  }
  // News across the top (2026-11-02), and the Shop back on Home beside the rest (2026-11-09).
  return shopBeside(newsForShop(shopOnTop(DEFAULT_LAYOUT)));
}

/** News in the Shop's place and size. */
function newsForShop(layout: readonly HomeWidget[]): HomeWidget[] {
  if (layout.some((w) => w.kind === 'news')) return [...layout];
  return layout.map((w) => (w.kind === 'shop' ? make('news', { col: w.col, row: w.row, w: w.w, h: w.h }) : w));
}

/** Owner, 2026-11-02: a saved layout trades its Shop for News once; putting the Shop back later sticks. */
export function withNewsForShop(layout: HomeWidget[], store: Pick<Storage, 'getItem' | 'setItem'> | null): HomeWidget[] {
  const key = 'morf.home.news-for-shop.v1';
  if (!store || store.getItem(key)) return layout;
  try { store.setItem(key, '1'); } catch { return layout; }
  return newsForShop(layout);
}

/**
 * Owner, 2026-11-09: the Shop now holds the shelf that ships with Morf, so it is back on Home. A saved layout gets it
 * once, in the first free spot, and nothing the owner arranged moves; taking it off later sticks.
 */
export function withShopShelf(layout: HomeWidget[], store: Pick<Storage, 'getItem' | 'setItem'> | null): HomeWidget[] {
  const key = 'morf.home.shop-shelf.v1';
  if (!store || store.getItem(key)) return layout;
  try { store.setItem(key, '1'); } catch { return layout; }
  return shopBeside(layout);
}

/** The Shop in the first free spot, half the width and tall enough for its row of previews. */
function shopBeside(layout: readonly HomeWidget[]): HomeWidget[] {
  if (layout.some((w) => w.kind === 'shop')) return [...layout];
  return [...layout, make('shop', firstFit(layout, GRID_COLUMNS / 2, SHOP_H))];
}

/** Set once a saved layout has been given the Shop; removing it later sticks. */
const SHOP_KEY = 'wholestack.home.shop.v1';
const SHOP_H = 7;

/** The Shop across the top, everything else one band lower. */
function shopOnTop(layout: readonly HomeWidget[]): HomeWidget[] {
  // News holds the Shop's place since 2026-11-02: a layout with either one is already topped.
  if (layout.some((w) => w.kind === 'shop' || w.kind === 'news')) return [...layout];
  return [make('shop', { col: 0, row: 0, w: GRID_COLUMNS, h: SHOP_H }), ...layout.map((w) => ({ ...w, row: w.row + SHOP_H }))];
}

/**
 * Owner, 2026-10-29: the sidebar is gone and the Shop is a widget. A layout saved before that gets
 * it once, across the top; the owner's own arrangement keeps its order below it.
 */
export function withShopWidget(layout: HomeWidget[], store: Pick<Storage, 'getItem' | 'setItem'> | null): HomeWidget[] {
  if (!store || store.getItem(SHOP_KEY)) return layout;
  try {
    store.setItem(SHOP_KEY, '1');
  } catch {
    return layout;
  }
  return shopOnTop(layout);
}

/** Give the former text-only Shop enough height for its previews once; later resizing sticks. */
export function withShopCarousel(layout: HomeWidget[], store: Pick<Storage, 'getItem' | 'setItem'> | null): HomeWidget[] {
  const key = 'wholestack.home.shop-carousel.v1';
  if (!store || store.getItem(key)) return layout;
  try { store.setItem(key, '1'); } catch { return layout; }
  const shop = layout.find((widget) => widget.kind === 'shop');
  return shop && shop.h < SHOP_H ? resizeWidget(layout, shop.id, shop.w, SHOP_H) : layout;
}

/** Set once a saved layout has been offered Stack pulse. */
const SERVICES_KEY = 'wholestack.home.services.v1';
/** Set once Recommended next action has been taken off a saved layout (v1 took it off without closing the hole it left). */
const NO_NEXT_ACTION_KEY = 'wholestack.home.no-next-action.v2';
const NO_NEXT_ACTION_V1 = 'wholestack.home.no-next-action.v1';

/**
 * One-time offers to a saved layout, each made once and kept off if the owner removes it: Stack pulse, and taking
 * Recommended next action off. The owner's own arrangement is left where it is.
 */
export function withPulseWidgets(layout: HomeWidget[], store: Pick<Storage, 'getItem' | 'setItem'> | null): HomeWidget[] {
  if (!store) return layout;
  // Owner, 2026-10-24: the bright Recommended next action tile leaves Home once; adding it back later sticks.
  if (!store.getItem(NO_NEXT_ACTION_KEY)) {
    try {
      store.setItem(NO_NEXT_ACTION_KEY, '1');
      if (layout.some((w) => w.kind === 'next-action') || store.getItem(NO_NEXT_ACTION_V1)) layout = floatUp(removeWidget(layout, 'next-action'));
    } catch {
      /* storage blocked: try next time */
    }
  }
  if (!store.getItem(SERVICES_KEY)) {
    try {
      store.setItem(SERVICES_KEY, '1');
      layout = addWidget(layout, 'stack-pulse');
    } catch {
      /* storage blocked: offer it next time */
    }
  }
  return layout;
}

export function saveLayout(layout: readonly HomeWidget[]): void {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(layout.map(({ kind, col, row, w, h }) => ({ kind, col, row, w, h }))));
  } catch {
    // Storage full or blocked: the layout still holds for this session.
  }
}

const make = (kind: WidgetKind, box: { col: number; row: number; w: number; h: number }): HomeWidget => ({ id: kind, kind, label: labelOf(kind), ...box });

/** Adds a widget in the first free spot, at the first size it supports. */
export function addWidget(layout: readonly HomeWidget[], kind: WidgetKind): HomeWidget[] {
  if (layout.some((w) => w.kind === kind)) return [...layout];
  const preset = PRESETS[WIDGET_CATALOG[kind].sizes[0]!];
  return [...layout, make(kind, firstFit(layout, preset.w, preset.h))];
}

export function removeWidget(layout: readonly HomeWidget[], id: string): HomeWidget[] {
  return layout.filter((w) => w.id !== id);
}

/** Slides every widget straight up into free rows, top ones first, so a removal leaves no hole. Columns stay put. */
export function floatUp(layout: readonly HomeWidget[]): HomeWidget[] {
  const out = [...layout].sort((a, b) => a.row - b.row || a.col - b.col);
  for (let i = 0; i < out.length; i++) {
    const w = out[i]!;
    let row = w.row;
    while (row > 0 && canPlace(out, { col: w.col, row: row - 1, w: w.w, h: w.h }, w.id)) row--;
    out[i] = { ...w, row };
  }
  return out;
}

/** Moves a widget to a cell, or leaves it where it is when the spot is taken. */
export function moveWidget(layout: readonly HomeWidget[], id: string, col: number, row: number): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me || !canPlace(layout, { col, row, w: me.w, h: me.h }, id)) return [...layout];
  return layout.map((w) => (w.id === id ? { ...w, col, row } : w));
}

/** Give the resized widget priority, pushing only colliding neighbours down, including cascades. */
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
  // Settle neighbours in their original reading order. Each only moves past already settled
  // obstacles, so cascades cannot push one another back and forth.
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

/** Sets a widget to a named size, making room around it. */
export function setWidgetSize(layout: readonly HomeWidget[], id: string, size: WidgetSize): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me || !WIDGET_CATALOG[me.kind].sizes.includes(size)) return [...layout];
  return resizeWidget(layout, id, PRESETS[size].w, PRESETS[size].h);
}

/** The next size this widget supports, wrapping around. */
export function cycleSize(layout: readonly HomeWidget[], id: string): HomeWidget[] {
  const me = layout.find((w) => w.id === id);
  if (!me) return [...layout];
  const sizes = WIDGET_CATALOG[me.kind].sizes;
  const current = sizes.findIndex((s) => PRESETS[s].w === me.w && PRESETS[s].h === me.h);
  const next = sizes[(current + 1) % sizes.length]!;
  return setWidgetSize(layout, id, next);
}

/** The named size closest to what a widget is now, for labels. */
export const sizeOfWidget = (w: HomeWidget): WidgetSize => sizeFor(w.w, w.h);
