// @ts-nocheck
/**
 * What Customize offers to add, and in which groups (owner, 2026-11-15: "i want your mac first and that will be Clock, (no
 * world clock just one clock) focus timer, calender, agenda, calculator, notes, and tidy up. then do media, and then add
 * apple music, spotify, news, markets, reddit, X, Linkedin, Facebook, and then do your project, which will be your apps,
 * summarize my day, memory, what's next, schedule, and then start a task..then do Services and put codex, claude,
 * composio, slack, square, quickbooks, google workspace, twilio, github, calendly, and thats it remove everything else").
 *
 * Each item is a widget that already does it, under the owner's name for it. Summarize my day and Start a task have no
 * widget that does them, so they are not offered (no card that only looks like one). Everything else stays a widget: it
 * is under "Add a custom widget" (owner, later the same day: "list everything that we left out like all the developer
 * widgets, terminal, weather, etc"), Morf can still turn into it, and a desktop that has one keeps it.
 */
import { WIDGET_CATALOG, type WidgetKind } from '../../lib/home-layout';

export interface CustomizeItem {
  readonly kind: WidgetKind;
  /** The owner's name for it, when it is not the widget's own. */
  readonly label?: string;
}

export interface CustomizeGroup {
  readonly id: 'mac' | 'business' | 'media' | 'project' | 'services';
  readonly label: string;
  readonly items: readonly CustomizeItem[];
}

// ISLX: Studio's groups (src/workspace-product/v4/home/home-layout.ts). Services are not a group: they sit under
// "Add a custom widget" with everything else, beside Add an app.
export const CUSTOMIZE_GROUPS: readonly CustomizeGroup[] = [
  {
    id: 'mac',
    label: 'Your computer',
    items: [{ kind: 'focus-timer' }, { kind: 'calendar' }, { kind: 'calendar-agenda' }, { kind: 'calendar-week' }, { kind: 'calculator' }, { kind: 'notes' }, { kind: 'date' }, { kind: 'world-clock' }],
  },
  {
    id: 'project',
    label: 'Your project',
    items: [
      { kind: 'threads', label: 'Memory' }, { kind: 'health' }, { kind: 'decisions' }, { kind: 'approvals' },
      { kind: 'repo' }, { kind: 'efficiency' }, { kind: 'usage' }, { kind: 'projects' },
    ],
  },
  {
    id: 'media',
    label: 'Media',
    items: [
      { kind: 'spotify' }, { kind: 'music' }, { kind: 'hackertube' }, { kind: 'ai-news' }, { kind: 'news' }, { kind: 'hackathons' }, { kind: 'bounties' },
      { kind: 'markets' }, { kind: 'social-x' }, { kind: 'social-reddit' }, { kind: 'social-linkedin' }, { kind: 'feed-youtube' },
    ],
  },
];

/** Every kind in the four groups. */
export const GROUPED_KINDS: ReadonlySet<WidgetKind> = new Set(CUSTOMIZE_GROUPS.flatMap((g) => g.items.map((i) => i.kind)));

export const itemLabel = (item: CustomizeItem): string => item.label ?? WIDGET_CATALOG[item.kind].label;

/** "Add a custom widget": everything left out of the four groups, grouped by what it is. */
export const CUSTOM_CATEGORIES = [
  { id: 'services', label: 'Services' },
  { id: 'small', label: 'Small widgets' },
  { id: 'other', label: 'Other' },
] as const;
export type CustomCategoryId = (typeof CUSTOM_CATEGORIES)[number]['id'];

const CUSTOM_OF: Partial<Record<WidgetKind, CustomCategoryId>> = {
  'world-clock': 'small', date: 'small', weather: 'small', numbers: 'small', 'next-up': 'small',
  email: 'mail',
  'project-health': 'developer', 'promise-tracker': 'developer', 'stack-pulse': 'developer', terminal: 'developer',
  'site-github-pulls': 'developer', 'site-github-issues': 'developer', 'site-github-trending': 'developer', 'site-cursor': 'developer',
  'site-vscode': 'developer', 'site-opencode': 'developer', 'site-vercel': 'developer', 'site-linear': 'developer',
  'site-stackoverflow': 'developer', 'site-npm': 'developer', 'site-mdn': 'developer',
  'usage-claude': 'ai', 'usage-codex': 'ai', 'claude-accounts': 'ai', 'ai-subscriptions': 'ai',
  'search-perplexity': 'web', 'search-google': 'web',
  'hn-videos': 'world',
  launcher: 'mac', 'business-folders': 'mac', shop: 'mac', 'card-deck': 'mac', 'layered-stack': 'mac', 'screenshot-slideshow': 'mac',
};

export function customCategory(kind: WidgetKind): CustomCategoryId {
  if (kind.startsWith('feed-') || kind === 'stack-pulse') return 'services';
  return CUSTOM_OF[kind] === 'small' ? 'small' : 'other';
}
