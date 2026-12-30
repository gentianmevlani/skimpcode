/**
 * The whole widget collection, once, for the picker and for Morf alike (owner, 2026-11-11: "Register the existing widget
 * collection with accurate capability coverage, including read-only widgets ... Return an inventory showing which widgets
 * are fully operable by Morf, which have partial support, and what remains missing"; and, prompt 11: "Make the widget
 * picker and Morf's routing use the same catalog, with descriptions and example requests so routing doesn't depend on a
 * few exact phrases ... Opening alone must not be reported as complete support.").
 *
 * Each widget's name and description come from the picker's own list (lib/home-layout WIDGET_CATALOG, the connected
 * tools' names); this file adds what Morf needs on top: the other words people use for it, example requests, what one
 * card is about (its scope), whether it only shows things, and what Morf cannot do with it. A widget with a capability of
 * its own (calculator, markets, news, calendar, music, invoices, Slack messages, the connected tools' feeds) says what it
 * does there; `inventory` puts the two together and grades each widget on the four support levels, honestly: a widget
 * Morf can only open is `open-only`, never `read-only` or `full`.
 */
import { FEED_DESCRIPTIONS, WIDGET_FEED_IDS, type FeedId } from '../../shared/integration-feeds';
import { getIntegration } from '../../shared/integrations';
import { baseWidgetId, homeTitle, isHomeWidgetId, MORF_WIDGET_IDS } from '../desktop-canvas/home-widget-ids';
import { WIDGET_CATALOG, type WidgetKind } from '../lib/home-layout';
import { capabilityList, levelOf, type ConnectionState, type Coverage, type SupportLevel, type WidgetCapability } from './registry';

/** How far Morf can operate a widget. `read-only`: it only shows things, and Morf reads all of it. `open-only`: Morf can put it on the desktop and nothing more. */
export type Support = Coverage | 'open-only';

export interface CatalogEntry {
  /** It only shows things: Morf reading it is all there is to do, and it never changes anything. */
  readonly display: boolean;
  /** Other words people use for it, beyond its name. */
  readonly words?: RegExp;
  /** Requests the owner can make, in their words. The first is shown in the picker. */
  readonly examples: readonly string[];
  /** What one card of it is about. */
  readonly scope: string;
  /** What its own controls (or the owner) can do that Morf cannot. */
  readonly missing: readonly string[];
  /** Accounts, permissions or links it needs. */
  readonly needs?: readonly string[];
  /** Its name is an everyday word ("Week", "Music"): asked for by name only as "the week widget". */
  readonly plain?: boolean;
}

const THIS_MAC = 'This Mac: one card, no account.';
const site = (name: string, words: RegExp, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
  display: false,
  words,
  examples: [`Open ${name}`, `Show me ${name}`],
  scope: `The owner's own ${name} account, signed in once inside the card.`,
  missing: [`Navigating, reading or posting inside ${name} (the page is the owner's to drive)`],
  needs: [`A ${name} sign-in inside the card`],
  ...extra,
});
const searchBar = (name: string, words: RegExp): CatalogEntry => ({
  display: false,
  words,
  examples: [`Open the ${name} search bar`],
  scope: 'No account: each search opens in the browser.',
  missing: ['Typing a search into the bar for the owner'],
});

/** Keyed by widget kind (`home:<kind>`). Kinds with a capability of their own are listed too, for their words and examples. */
export const CATALOG: Readonly<Record<string, CatalogEntry>> = {
  calculator: { display: false, words: /\bcalculator\b/, examples: ["What's 12 × 12?", 'Divide that by three', 'Clear the calculator'], scope: 'One shared calculator.', missing: [] },
  // The small ones (desktop-canvas/GlanceWidgets). Morf puts them on the desktop; what they show, the card shows.
  'world-clock': { display: true, words: /\bworld ?clocks?\b|\btime ?zones?\b|\bwhat time is it (?:in|over in)\b|\bwhat(?:'s| is) the time in\b/, examples: ['Show me the world clock', 'What time is it in London?'], scope: 'Two or three cities, chosen on the card; no account.', missing: ["Saying a city's time out loud", 'Choosing the cities (on the card)'] },
  clock: { display: true, words: /\b(?<!world |on the )clocks?\b(?![ -](?:in|out)\b)|\bwhat time is it\b(?! (?:in|over)\b)|\bwhat(?:'s| is) the time\b(?! in\b)/, examples: ['Show me a clock', 'What time is it?'], scope: "This Mac's own time; no account.", missing: ['Saying the time out loud', 'Changing its face (the button on the card does)'] },
  date: { display: true, words: /\bwhat(?:'s| is) (?:the date|today's date)(?: today)?\s*[?.!]*$|\bwhat day is (?:it|today)\b|\btoday's date\b|\bdate widget\b/, examples: ["What's today's date?", 'Show the date'], scope: 'Today on this Mac; no account.', missing: ['Saying the date out loud'] },
  weather: { display: true, words: /\bweather\b|\b(?:is it|will it|is it going to) (?:rain|snow)\b|\btemperature outside\b/, examples: ["What's the weather?", 'Show the weather'], scope: 'The city chosen on the card (the top card shares it), read from Open-Meteo; no account.', missing: ['Saying the temperature out loud (the card shows it)', 'Choosing the city (typed on the card)'] },
  // Back from the top card (owner, 2026-11-12). Notes is typed by hand; the other two only show what they read.
  notes: { display: false, words: /\bnotes? (?:widget|card|pad)\b|\bnote ?pad\b|\bscratch ?pad\b|\bsticky notes?\b|\btake a note\b|\bjot (?:this|that|it|something) down\b|^(?:hey morf[,\s]+)?(?:please\s+)?(?:add|make|start|write) a (?:new )?note[.!?]*$/, examples: ['Add a notes widget', 'Take a note'], scope: 'One pad for each business, on this Mac; no account.', missing: ['Writing into it for the owner (it is typed on the card)', 'Reading it out'] },
  numbers: { display: true, words: /\b(?:my|your|our) numbers\b(?! (?:on|in|from|for)\b)|\bnumbers widget\b/, examples: ['Show my numbers'], scope: "The open business's own records: sold or billed this month, and two more.", missing: ['Reading the numbers out (ask "how is business" for the whole answer)'] },
  'next-up': { display: true, words: /\bnext up\b/, examples: ['Show next up'], scope: "The owner's calendars: the next event, counting down.", missing: ['Reading the event out (ask the Calendar: "what\'s on my calendar today")', 'Adding or removing a calendar link (pasted on the card)'], needs: ['A calendar link (Google, Outlook, Apple) pasted on the card'] },
  'focus-timer': { display: false, words: /\bfocus (?:timer|session)\b|\bpomodoro\b|\b(?:a|the) timer\b|\b\d+[- ]?min(?:ute)?s? timer\b/, examples: ['Add a focus timer', 'Show me a timer'], scope: 'This Mac: one countdown on the card, no account.', missing: ['Starting, pausing or resetting it (its own buttons do)', 'Choosing the length by voice'] },
  markets: { display: true, words: /\b(?:stocks|stock market|stock prices?|markets?|crypto(?:currency|currencies)?|bitcoin|btc|ethereum|ether|solana|share prices?)\b/, examples: ["What's Bitcoin at?", 'Show me the stocks', 'Show the Nvidia chart', 'Make the chart bars'], scope: 'Public prices: CoinGecko and delayed stock quotes, no account.', missing: ['Choosing which tickers are listed (the widget has a fixed list)', 'Buying or selling (SkimpCode never trades)'] },
  news: { display: true, words: /\b(?:hacker news|tech news|startup news|headlines|the news|news|techcrunch|y ?combinator blog|startup fortune)\b/, examples: ["What's on Hacker News?", 'Switch the news to TechCrunch', 'Open the second story'], scope: 'Public feeds, no account: one source shown at a time.', missing: ['Commenting or voting (the story opens in the browser for that)'] },
  calendar: { display: false, words: /\b(?:calendar|agenda for|my schedule|appointments?|meetings?)\b/, examples: ["What's on my calendar today?", "What's on my calendar Friday?", 'Show next month on the calendar'], scope: "The owner's calendars, each read from its ICS link; one month card.", missing: ['Creating, moving or answering events (calendar links are read-only)', 'Adding or removing a calendar link (pasted on the card)'], needs: ['A calendar link (Google, Outlook, Apple) pasted on the card'] },
  'calendar-agenda': { display: true, plain: true, words: /\bagenda widget\b|\btwo weeks ahead\b/, examples: ['Open the agenda widget'], scope: "The owner's calendars, the next two weeks.", missing: ['Reading it out (ask the Calendar: "what\'s on this week")'], needs: ['A calendar link pasted on the card'] },
  'calendar-week': { display: true, plain: true, words: /\bweek widget\b|\bweek view\b/, examples: ['Open the week view'], scope: "The owner's calendars, this week.", missing: ['Reading it out (ask the Calendar: "what\'s on this week")'], needs: ['A calendar link pasted on the card'] },
  music: { display: false, plain: true, words: /\b(?:music|apple music|spotify|songs?|track|playing)\b/, examples: ['Play music', 'Pause the music', 'Skip this song', "What's playing?", 'Turn the music down'], scope: 'Apple Music or Spotify on this Mac, whichever is chosen on the card.', missing: ['Choosing a song, album or playlist by name (paste a Spotify link on the card)', 'Shuffle and repeat by voice'], needs: ['Apple Music or Spotify on this Mac, allowed once on the card'] },
  'card-deck': { display: true, words: /\bcard deck\b|\bscreenshots? (?:as a )?deck\b/, examples: ['Show my screenshots as a deck'], scope: "The Desktop folder's screenshots on this Mac.", missing: ['Reading which screenshots are in it'] },
  'layered-stack': { display: true, words: /\blayered stack\b|\bscreenshots? (?:stack|pile)\b/, examples: ['Show the screenshot pile'], scope: "The Desktop folder's screenshots on this Mac.", missing: ['Reading which screenshots are in it'] },
  'screenshot-slideshow': { display: true, words: /\bscreenshot slide ?show\b|\bslide ?show of (?:my )?screenshots\b|\bscreenshots? (?:as a )?slide ?show\b/, examples: ['Show my screenshots as a slideshow'], scope: "The Desktop folder's screenshots on this Mac.", missing: ['Reading which screenshots are in it'] },
  email: { display: false, words: /\b(?:e-?mail|inbox|gmail|outlook (?:mail|inbox)|superhuman|mail app)\b/, examples: ['Open my inbox', 'Show my email'], scope: "The owner's own mail app, signed in inside the card.", missing: ['Reading, searching, replying to or sending mail (the mail page is the owner\'s to drive)'], needs: ['A sign-in to the mail app inside the card'] },
  terminal: { display: false, words: /\bterminal\b|\bshell\b|\bcommand line\b/, examples: ['Open a terminal'], scope: 'The project folder on this Mac.', missing: ['Running commands for the owner from the desktop card'] },
  launcher: { display: false, words: /\bapps on this (?:computer|mac)\b|\blauncher\b|\bpinned apps\b/, examples: ['Show my pinned apps'], scope: THIS_MAC, missing: ['Pinning apps, launching an app by name'] },
  spotify: { display: false, words: /\bspotify (?:player|embed|playlist widget)\b/, examples: ['Open the Spotify player'], scope: 'One Spotify playlist, album or podcast, embedded.', missing: ['Choosing what plays, play and pause (ask Music: "play music")'] },
  apps: { display: false, plain: true, words: /\byour apps widget\b|\boperations chart\b/, examples: ['Show the operations chart'], scope: "The owner's apps.", missing: ['Opening an app from the card'] },
  'next-action': { display: true, words: /\b(?:recommended )?next action\b/, examples: ['What is the recommended next action?'], scope: 'The open project.', missing: ['Reading the step out'] },
  'project-health': { display: true, words: /\bproject health\b/, examples: ['Show project health'], scope: 'The open project.', missing: ['Reading blockers and errors out'] },
  'promise-tracker': { display: true, words: /\b(?:verified requirements|promise tracker)\b/, examples: ['Show verified requirements'], scope: 'The open project.', missing: ['Reading the requirements out'] },
  'project-memory': { display: true, words: /\bproject memory\b|\bdecisions log\b/, examples: ['Show project memory'], scope: 'The open project.', missing: ['Reading recorded activity out'] },
  'stack-pulse': { display: true, plain: true, words: /\bstack pulse\b|\bheadline numbers\b/, examples: ['Show stack pulse'], scope: 'Every connected service, one number each.', missing: ['Reading the numbers out (ask the tool by name: "show my Stripe numbers")'], needs: ['your apps connected'] },
  'usage-claude': { display: true, words: /\bclaude (?:usage|plan|limits?)\b|\bhow much claude\b/, examples: ['Show my Claude usage', 'How much Claude have I used?'], scope: "The owner's Claude plan.", missing: ['Reading the usage out'] },
  'usage-codex': { display: true, words: /\bcodex usage\b|\bcodex (?:plan|limits?)\b/, examples: ['Show my Codex usage'], scope: "The owner's Codex plan.", missing: ['Reading the usage out'] },
  'claude-accounts': { display: false, words: /\bclaude accounts?\b/, examples: ['Show my Claude accounts'], scope: 'Saved Claude accounts on this Mac.', missing: ['Switching accounts (it restarts Claude; the owner does it on the card)'] },
  'business-folders': { display: false, words: /\b(?:business folders?|my folders|my (?:saved |business )?files|(?:invoices?|receipts?|schedules?|scheduling|documents?) folder)\b/, examples: ['Show my business folders', 'Open my invoices folder'], scope: "The business open now: its own folders on this Mac.", missing: ['Adding files (the owner drops them on a folder)', 'Reading what is inside a file'] },
  // The newer features' widgets (owner, 2026-11-16). Their words stay narrow: "invoice Dana…" and "post the schedule" are the makers'.
  'time-warp': { display: false, words: /\btime warp (?:widget|card)\b/, examples: ['Show the time warp widget'], scope: "The business open now: its last year, replayed with one change.", missing: ['Choosing the change on the card (SkimpCode asks the best one found last night)'] },
  invoices: { display: false, words: /\b(?:invoices? (?:widget|card)|show my invoices)\b/, examples: ['Show my invoices'], scope: 'The business open now: the invoices made in SkimpCode.', missing: ['Marking an invoice paid from the card'] },
  // "Who is working today?" stays the crew's answer (crew:today); this card is the posted week.
  'staff-schedule': { display: false, words: /\b(?:this week'?s schedule|posted schedule|staff schedule)\b/, examples: ['Show this week’s schedule'], scope: 'The business open now: the week posted to the staff board.', missing: ['Changing shifts on the card (the Schedule maker does)'] },
  'morf-phone': { display: false, words: /\b(?:morf on (?:my|your) (?:i?phone)|(?:my )?phone (?:copy|sync))\b/, examples: ['Is SkimpCode on my phone up to date?'], scope: "The signed-in account's copy of the business, for the owner's iPhone.", missing: ['Anything on the phone itself (it is read-only)'] },
  'tidy-up': { display: false, words: /\b(?:tidy up|disk space|storage|clean up my mac|clutter)\b/, examples: ['How much space is the clutter taking?', 'Open Tidy Up'], scope: THIS_MAC, missing: ['Moving files to the Trash (the owner confirms on the card)'] },
  'ai-subscriptions': { display: false, words: /\bai subscriptions?\b|\bchatgpt connection\b/, examples: ['Show my AI subscriptions'], scope: "The owner's ChatGPT and Claude connections.", missing: ['Connecting or choosing an agent'] },
  shop: { display: false, words: /\bmorf(?:'s)? shop\b|\bshop widget\b|\bthe shelf\b/, examples: ['Open the shop'], scope: 'The shelf that ships with SkimpCode.', missing: ['Adding an item from the shelf'] },
  'hn-videos': { display: true, words: /\b(?:hn|hacker news|contractor|construction|building) videos\b|\bhackertube\b/, examples: ['Show contractor videos'], scope: 'Public feed, no account.', missing: ['Reading the videos out, choosing order or topic'] },
  'tech-stack': { display: true, words: /\btech stack\b/, examples: ['Show our tech stack'], scope: 'The business.', missing: ['Reading the tools out'] },
  'social-x': site('X', /\b(?:on|in|from|my)\s+(?:x|twitter)\b|\b(?:twitter|tweets?|x notifications)\b/, { missing: ['Jumping to Notifications, reading or posting'] }),
  'social-reddit': site('Reddit', /\breddit\b/),
  'social-linkedin': site('LinkedIn', /\blinked ?in\b/),
  'site-claude': site('Claude', /\bclaude(?:\.ai| chats?| website)\b/),
  'site-github': site('GitHub', /\bgithub (?:website|site)\b|\bgithub\.com\b/, { examples: ['Open the GitHub website'] }),
  'site-github-pulls': { display: true, words: /\bpull requests?\b|\bprs\b/, examples: ['Show my pull requests'], scope: "The owner's GitHub account.", missing: ['Reading the list out', 'Reviewing or merging'], needs: ['A GitHub sign-in inside the card'] },
  'site-github-issues': { display: true, words: /\bgithub issues\b/, examples: ['Open the GitHub issues page'], scope: "The owner's GitHub account.", missing: ['Reading the list out', 'Opening or closing issues'], needs: ['A GitHub sign-in inside the card'] },
  'site-github-trending': { display: true, words: /\btrending (?:repos|repositories)\b|\bgithub trending\b/, examples: ['Show trending repos', 'Open the GitHub trending page'], scope: 'Public, no account.', missing: ['Reading the list out'] },
  'site-facebook': site('Facebook', /\bfacebook\b/),
  'site-cursor': site('Cursor', /\bcursor (?:dashboard|agents?|website|app)\b/),
  'site-vscode': site('VS Code', /\bvs ?code\b|\bvscode\.dev\b/),
  'site-opencode': site('OpenCode', /\bopen ?code\b/),
  'site-vercel': site('Vercel', /\bvercel (?:website|site|dashboard)\b/, { examples: ['Open the Vercel website'] }),
  'site-linear': site('Linear', /\blinear (?:website|site|app)\b/, { examples: ['Open the Linear website'] }),
  'site-stackoverflow': site('Stack Overflow', /\bstack ?overflow\b/),
  'site-npm': site('npm', /\bnpm\b/),
  'site-mdn': site('MDN', /\bmdn\b/),
  'site-codex': site('Codex', /\bcodex\b/),
  // Words that name the dashboard, never the app's records: "my Square sales" stays a business answer, and "my Calendly
  // events" an app card (shared/app-widgets.ts).
  'site-square': site('Square', /\bsquare (?:dashboard|website|site)\b/, { plain: true, examples: ['Open the Square dashboard'] }),
  'site-quickbooks': site('QuickBooks', /\bquickbooks(?: online)? (?:dashboard|website|site)\b/, { plain: true, examples: ['Open the QuickBooks website'] }),
  'site-calendly': site('Calendly', /\bcalendly (?:dashboard|website|site)\b/, { plain: true, examples: ['Open the Calendly website'] }),
  'search-perplexity': searchBar('Perplexity', /\bperplexity\b/),
  'search-google': searchBar('Google', /\bgoogle search\b|\bsearch google\b/),
};

/** A connected tool's card: named by the tool, scoped to the account the owner connected. */
/** Tools whose full name ("Google (Workspace & Analytics)") nobody says. */
const FEED_WORDS: Partial<Record<FeedId, RegExp>> = { google: /\bgoogle (?:workspace|analytics|numbers)\b/, gemini: /\bgemini\b|\bgoogle ai\b/ };

function feedEntry(id: FeedId): CatalogEntry {
  const name = getIntegration(id).name;
  const short = name.replace(/\s*\(.*\)$/, '');
  return {
    display: true,
    words: FEED_WORDS[id] ?? new RegExp(`\\b${short.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, ' ?')}\\b`),
    examples: [`Show my ${short} numbers`, `${short} numbers for the last 30 days`],
    scope: `The ${name} account you connected${id === 'posthog' ? ', one project per card' : ''}.`,
    missing: [],
    needs: [`your ${name} account connected`],
  };
}

const kindOf = (widgetId: string): string => baseWidgetId(widgetId).slice('home:'.length);

/** One widget as both the picker and Morf name it. */
export interface WidgetEntry extends CatalogEntry {
  readonly widgetId: string;
  readonly title: string;
  readonly description: string;
}

/** The catalog entry for a card id (any instance of it), or null for a card that isn't one of the collection's. */
export function catalogEntry(widgetId: string): WidgetEntry | null {
  if (!widgetId.startsWith('home:')) return null;
  const base = baseWidgetId(widgetId);
  const kind = kindOf(widgetId);
  const feed = kind.startsWith('feed-') ? (kind.slice('feed-'.length) as FeedId) : null;
  const entry = feed && WIDGET_FEED_IDS.includes(feed) ? feedEntry(feed) : CATALOG[kind];
  if (!entry) return null;
  const spec = WIDGET_CATALOG[kind as WidgetKind];
  const title = isHomeWidgetId(base) ? homeTitle(base) : spec?.label ?? kind;
  const description = feed ? FEED_DESCRIPTIONS[feed] : spec?.description ?? title;
  return { ...entry, widgetId: base, title, description };
}

/** Every widget in Morf's toolbox, in the picker's order. */
export const catalogEntries = (): WidgetEntry[] => [...new Set(MORF_WIDGET_IDS)].map(catalogEntry).filter((e): e is WidgetEntry => e !== null);

/** What the picker shows for a tile: its name, what it shows, and one thing to ask Morf. */
export function pickerEntry(widgetId: string): { title: string; description: string; example: string | null } {
  const entry = catalogEntry(widgetId);
  if (!entry) return { title: widgetId, description: '', example: null };
  return { title: entry.title, description: entry.description, example: entry.examples[0] ?? null };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The words that only ask for a widget ("open", "show me", "add"): what follows them is its name. */
export const OPENING = /^(?:hey morf[,\s]+)?(?:please\s+)?(?:open|show(?: me)?|bring up|pull up|put up|add|get|give me)\s+(?:up\s+)?(?:the |my |a |an |our )?/i;

/**
 * The widget some words ask for, from the same catalog the picker lists: its other words first (in the picker's order),
 * then its name after "open", "show me" … ("open the shop"). An everyday name ("week", "music") counts only as "the week
 * widget". Null when nothing in the collection is named, so a business question goes on to the answers.
 */
export function matchWidget(said: string, opts: { lenient?: boolean } = {}): WidgetEntry | null {
  const text = said.toLowerCase().replace(/[’']/g, "'").trim();
  if (!text) return null;
  const entries = catalogEntries();
  for (const entry of entries) if (entry.words?.test(text)) return entry;
  const rest = opts.lenient ? text.replace(OPENING, '') : OPENING.test(text) ? text.replace(OPENING, '') : null;
  if (rest === null) return null;
  const name = rest.replace(/[?.!]+$/, '').trim();
  for (const entry of entries) {
    const title = escape(entry.title.toLowerCase());
    const re = entry.plain && !opts.lenient ? new RegExp(`^${title} (?:widget|card)$`) : new RegExp(`^${title}(?: (?:widget|card))?$`);
    if (re.test(name)) return entry;
  }
  return null;
}

// ── The inventory: what Morf can do with each widget, graded on the four support levels ────────────────────────────

export interface Levels { readonly open: true; readonly read: boolean; readonly local: boolean; readonly external: boolean }

/** Capabilities written before support levels: what they read, which their action names don't say. */
const READS: ReadonlySet<string> = new Set(['calculator', 'invoice', ...WIDGET_FEED_IDS.map((id) => `feed:${id}`)]);

export function levelsOf(capability: WidgetCapability): Levels {
  const levels = new Set<SupportLevel>(Object.entries(capability.actions).map(([name, spec]) => levelOf(name, spec)));
  return { open: true, read: levels.has('read') || READS.has(capability.id), local: levels.has('local'), external: levels.has('external') };
}

/** The grade a widget earns: open-only when Morf can do nothing but open it, whatever the widget itself is. */
export function supportOf(levels: Levels, display: boolean, coverage: Coverage | null, missing: readonly string[]): Support {
  if (!levels.read && !levels.local && !levels.external) return 'open-only';
  if (display) return missing.length ? 'partial' : 'read-only';
  if (coverage === 'full' && missing.length === 0) return 'full';
  return 'partial';
}

export interface InventoryRow {
  readonly widgetId: string;
  readonly title: string;
  readonly support: Support;
  readonly levels: Levels;
  /** What one card is about. */
  readonly scope: string;
  /** What Morf can do with it, each with its level. */
  readonly can: readonly string[];
  readonly missing: readonly string[];
  readonly needs: readonly string[];
  readonly examples: readonly string[];
}

/** Cards that are not in the fixed collection but that Morf makes: one row each for their kind. */
const MADE_KINDS: readonly { widgetId: string; probe: string; title: string }[] = [
  { widgetId: 'invoice:<id>', probe: 'invoice:abc', title: 'Invoice' },
  { widgetId: 'message:slack', probe: 'message:slack', title: 'Slack message' },
];

const LEVEL_WORDS: Readonly<Record<SupportLevel, string>> = { open: 'open', read: 'read', local: 'change', external: 'outside' };

/** The capability a card belongs to (not the catch-all opener). */
export const ownCapability = (widgetId: string): WidgetCapability | undefined => capabilityList().find((c) => c.id !== 'open' && !c.first && c.owns(widgetId));

/** One row: the capability's own account when it has one, else the catalog's (and then Morf can only open it). */
export function inventoryRow(widgetId: string, probe = widgetId): InventoryRow {
  const cap = ownCapability(probe);
  const entry = catalogEntry(widgetId);
  const made = MADE_KINDS.find((m) => m.widgetId === widgetId);
  if (cap) {
    const levels = levelsOf(cap);
    return {
      widgetId,
      title: entry?.title ?? cap.title,
      support: supportOf(levels, entry?.display ?? false, cap.coverage, cap.missing),
      levels,
      scope: cap.scope ?? entry?.scope ?? '',
      can: Object.entries(cap.actions).map(([name, spec]) => `${LEVEL_WORDS[levelOf(name, spec)]}: ${spec.describe}`),
      missing: cap.missing,
      needs: cap.needs,
      examples: cap.examples ?? entry?.examples ?? [],
    };
  }
  const levels: Levels = { open: true, read: false, local: false, external: false };
  return {
    widgetId,
    title: entry?.title ?? made?.title ?? widgetId,
    support: 'open-only',
    levels,
    scope: entry?.scope ?? '',
    can: ['open: Put it on the desktop, or point to it when it is already there.'],
    missing: entry ? [...(entry.display ? [] : ['Reading what it shows']), ...entry.missing] : ['Not described yet'],
    needs: entry?.needs ?? [],
    examples: entry?.examples ?? [],
  };
}

/** Every widget in Morf's toolbox, with how far Morf can operate it. */
export function inventory(): InventoryRow[] {
  const ids = [...new Set([...MORF_WIDGET_IDS, ...MADE_KINDS.map((m) => m.widgetId)])];
  return ids.map((widgetId) => inventoryRow(widgetId, MADE_KINDS.find((m) => m.widgetId === widgetId)?.probe ?? widgetId));
}

// ── "What can you do with …": the answer, in plain words, for the connection as it is now ──────────────────────────

const sentence = (items: readonly string[]): string => {
  const parts = items.map((s) => s.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase()));
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join('; ')}; and ${parts[parts.length - 1]}`;
};

/**
 * What Morf can do with one widget, grouped by kind of support and fitted to its connection now: not connected, it says
 * what works anyway and what the connection would add. Opening alone is said to be opening alone.
 */
export function describeWidget(row: InventoryRow, connection: ConnectionState | null, actions?: WidgetCapability['actions']): string {
  const lines: string[] = [];
  const by = (level: SupportLevel) => (actions ? Object.entries(actions).filter(([name, spec]) => levelOf(name, spec) === level).map(([, spec]) => spec.describe) : []);
  if (row.support === 'open-only') {
    lines.push(`${row.title}: I can open it, but I can't read it or work its controls yet.`);
  } else {
    const reads = by('read');
    const local = by('local');
    const external = by('external');
    const offline = connection && !connection.ready;
    lines.push(`${row.title}${row.support === 'read-only' ? ' (it only shows things)' : ''}:`);
    if (reads.length) lines.push(`I can read it: ${sentence(reads)}.`);
    if (local.length) lines.push(`I can change it, the same as its own controls: ${sentence(local)}.`);
    if (external.length) lines.push(offline ? `Once it's connected I can also ${sentence(external)}.` : `With your account I can ${sentence(external)}.`);
  }
  if (connection) lines.push(connection.ready ? `${connection.say}.` : `Not ready yet: ${connection.say.replace(/^./, (c) => c.toLowerCase())}.`);
  else if (row.needs.length) lines.push(`It needs ${sentence(row.needs)}.`);
  if (row.missing.length) lines.push(`I can't: ${sentence(row.missing)}.`);
  if (row.examples.length) lines.push(`Try “${row.examples[0]}”.`);
  return lines.join(' ');
}

