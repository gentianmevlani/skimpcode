/**
 * Live feeds for Home's integration widgets: Stripe revenue, PostHog traffic, Sentry issues,
 * Resend email, Twilio messages and Vercel deploys, read with the keys already saved in
 * Settings › Integrations.
 *
 * Every call is made in the main process with the vault's credentials and is read-only (GETs,
 * plus PostHog's HogQL query POST, which only reads). What crosses IPC is the parsed summary
 * below: numbers, short labels and provider links, never a key or a raw response body.
 */
import { INTEGRATION_IDS, type IntegrationId } from './integrations';

export const FEED_IDS = INTEGRATION_IDS;
/** Integrations whose feed has no widget of its own (Resend's inbox moved into the Email widget, owner 2026-11-09; AI model
 * providers are keys, not dashboards, owner 2026-12-11); their keys and feed reads stay. */
const NO_FEED_WIDGET: readonly string[] = ['resend', 'openai', 'anthropic', 'gemini', 'openrouter', 'cerebras', 'together'];
export type FeedId = (typeof FEED_IDS)[number];
/** The feeds that get a widget on the board. */
export const WIDGET_FEED_IDS: readonly FeedId[] = FEED_IDS.filter((id) => !NO_FEED_WIDGET.includes(id));

/** These endpoints report current resources or a provider billing period, not an arbitrary date range. */
export function isSnapshotFeed(id: FeedId): boolean {
  return !['stripe', 'posthog', 'sentry', 'resend', 'twilio', 'vercel', 'x', 'youtube', 'linkedin', 'cloudflare', 'npm', 'pypi', 'gsc', 'bing', 'pulse'].includes(id);
}

export const FEED_DESCRIPTIONS: Readonly<Record<FeedId, string>> = {
  stripe: 'Revenue, MRR, balance and recent payments', posthog: 'Traffic, unique users and top pages',
  sentry: 'Unresolved issues, events and users hit', resend: 'Emails sent, delivery, opens and bounces',
  twilio: 'Messages sent and received, failures and spend', vercel: 'Deploys, failures and what is building',
  github: 'Recently pushed repositories, open issues and visibility', linear: 'Your assigned issues, priorities and progress',
  slack: 'Public channels, membership and channel topics', supabase: 'Database projects, regions and health',
  neon: 'Postgres projects, regions and recent updates', google: 'Google Analytics accounts and properties',
  cloudflare: 'Visitors, requests and blocked threats for your domains', composio: 'Tools available to your agents',
  e2b: 'Sandboxes running now (they cost money while they run)', deepgram: 'Speech projects available to your key',
  elevenlabs: 'Voice credits used, allowance and voice slots', openrouter: 'API spend and remaining key allowance',
  openai: 'Models available through your OpenAI API key', anthropic: 'Claude models available through your API key',
  cerebras: 'Available fast inference models', gemini: 'Available Gemini models and context limits',
  together: 'Available open models and their context limits',
  x: 'Followers and how your recent posts land', youtube: 'Subscribers, views and your latest videos',
  linkedin: 'Company page followers, impressions and engagement',
  npm: 'Downloads of every package you publish', pypi: 'Downloads of your Python packages',
  openvsx: 'Downloads and ratings of your extensions', vsmarketplace: 'Installs and ratings of your extensions',
  gsc: 'Clicks, impressions and searches on Google', bing: 'Clicks, searches and pages indexed on Bing',
  pulse: 'Views, downloads and revenue of every app you run',
};

export const FEED_RANGES = ['24h', '7d', '30d'] as const;
export type FeedRange = (typeof FEED_RANGES)[number];

export const RANGE_DAYS: Readonly<Record<FeedRange, number>> = { '24h': 1, '7d': 7, '30d': 30 };

export interface FeedOptions {
  readonly range: FeedRange;
  /** A per-provider narrowing: a Sentry search, a PostHog event, a Twilio direction, a Vercel project. */
  readonly filter: string;
  /**
   * A saved view at the provider. PostHog only: `project:dashboard` ids, `events` for the event view, or '' for the dashboard
   * opened most recently (the event view when there is none).
   */
  readonly view: string;
}

/** PostHog's view option: a project and dashboard id pair, or the event view. */
const VIEW_PATTERN = /^(\d{1,12}:\d{1,12}|events(:\d{1,12})?)$/;
/** What the others narrow to: a package, an extension, a site or a domain, as the feed itself listed it. */
const RESOURCE_FEEDS: readonly FeedId[] = ['npm', 'pypi', 'openvsx', 'vsmarketplace', 'gsc', 'bing', 'cloudflare', 'pulse'];
const RESOURCE_PATTERN = /^[\w@./:-]{1,200}$/;

export interface FeedFilterSpec {
  readonly label: string;
  readonly placeholder: string;
  readonly help: string;
  /** Checked in main and in the form; the empty string always passes. */
  readonly pattern: string;
  /** A fixed list instead of free text. */
  readonly choices?: readonly { readonly value: string; readonly label: string }[];
}

export const FEED_FILTERS: Readonly<Partial<Record<FeedId, FeedFilterSpec>>> = {
  sentry: { label: 'Search', placeholder: 'project:web level:error', help: 'Added to is:unresolved, as in Sentry’s issue search.', pattern: '^[A-Za-z0-9_:.\\-" !*/]{0,120}$' },
  posthog: { label: 'Event', placeholder: '$pageview', help: 'The event charted and counted. Defaults to $pageview.', pattern: '^[A-Za-z0-9_$.: -]{0,100}$' },
  twilio: {
    label: 'Direction', placeholder: '', help: 'Which messages to list.', pattern: '^(|inbound|outbound)$',
    choices: [{ value: '', label: 'All' }, { value: 'outbound', label: 'Sent' }, { value: 'inbound', label: 'Received' }],
  },
  vercel: { label: 'Project', placeholder: 'my-app', help: 'Only deployments of this project.', pattern: '^[A-Za-z0-9._-]{0,100}$' },
};

export type FeedFormat = 'money' | 'count' | 'percent';
export type FeedTone = 'good' | 'warn' | 'bad' | 'neutral';

export interface FeedMetric {
  readonly key: string;
  readonly label: string;
  /** Null when the provider would not say (a missing scope); shown as a dash, never as zero. */
  readonly value: number | null;
  readonly format: FeedFormat;
  /** ISO currency for money, in major units (12.5 = $12.50). */
  readonly currency?: string;
  readonly tone?: FeedTone;
  /** Shown under the number: "of the last 100", "+3 new". */
  readonly note?: string;
  /** The number over time, oldest first, when the provider charts it (a PostHog trend tile). */
  readonly spark?: readonly number[];
}

export interface FeedPoint {
  /** Bucket start, epoch ms. */
  readonly t: number;
  readonly v: number;
}

export interface FeedSeries {
  readonly label: string;
  readonly format: FeedFormat;
  readonly currency?: string;
  /** Hours for 24h, days otherwise. */
  readonly bucket: 'hour' | 'day';
  readonly points: readonly FeedPoint[];
}

export interface FeedItem {
  readonly id: string;
  readonly title: string;
  readonly subtitle?: string;
  /** A right-aligned value: an amount, a count. */
  readonly value?: string;
  readonly tone?: FeedTone;
  /** A short status word: "succeeded", "error", "bounced". */
  readonly badge?: string;
  readonly at?: string;
  /** Opens at the provider; checked against FEED_LINK_HOSTS before it leaves the app. */
  readonly url?: string;
}

/** One app on a Pulse server. Money is in dollars. */
export interface PulseApp {
  readonly id: string; readonly name: string; readonly site: string;
  readonly views: number; readonly visitors: number; readonly cli: number; readonly mcp: number; readonly desktop: number;
  readonly subscriptions: number; readonly mrr: number; readonly revenue: number;
}

export interface FeedData {
  readonly ok: true;
  readonly id: FeedId;
  readonly fetchedAt: string;
  readonly account: string | null;
  readonly metrics: readonly FeedMetric[];
  readonly series: FeedSeries | null;
  readonly items: readonly FeedItem[];
  readonly itemsLabel: string;
  /** The provider page this widget stands in for. */
  readonly dashboardUrl: string;
  /** Some reads failed (a missing scope) but the rest are shown. */
  readonly partial?: string;
  /** The views this feed can show (PostHog's dashboards), and which one this is. */
  readonly views?: readonly { readonly value: string; readonly label: string }[];
  readonly view?: string;
  /** What only Pulse has: every app side by side, and what happened last. */
  readonly pulse?: {
    readonly series: Readonly<Record<'views' | 'downloads' | 'revenue', FeedSeries>> & { readonly visitors?: FeedSeries };
    readonly apps: readonly PulseApp[]; readonly sales: readonly FeedItem[]; readonly downloads: readonly FeedItem[];
    /** One app's pages, referrers, packages and installers, when the read is for that app. */
    readonly detail: readonly { readonly title: string; readonly items: readonly FeedItem[] }[];
  };
  /** Made-up sample data (SKIMPCODE_SEED_FEEDS, electron/feeds/seed-feeds.ts), never an account's numbers. */
  readonly sample?: boolean;
}

export type FeedFailureReason = 'disconnected' | 'auth' | 'scope' | 'rate' | 'network' | 'error';

export interface FeedFailure {
  readonly ok: false;
  readonly id: FeedId;
  readonly reason: FeedFailureReason;
  /** A human sentence; never contains a secret. */
  readonly message: string;
}

export type FeedResult = FeedData | FeedFailure;

/** Hosts a feed link may open. Self-hosted PostHog / Sentry also allow the saved host. */
export const FEED_LINK_HOSTS: Readonly<Record<FeedId, readonly string[]>> = {
  stripe: ['dashboard.stripe.com'],
  posthog: ['us.posthog.com', 'eu.posthog.com', 'app.posthog.com'],
  sentry: ['sentry.io'],
  resend: ['resend.com'],
  twilio: ['console.twilio.com'],
  vercel: ['vercel.com'],
  github: ['github.com'], linear: ['linear.app'], slack: ['app.slack.com'],
  supabase: ['supabase.com'], neon: ['console.neon.tech'], google: ['analytics.google.com'],
  cloudflare: ['dash.cloudflare.com'], composio: ['platform.composio.dev'], e2b: ['e2b.dev'], deepgram: ['console.deepgram.com'], elevenlabs: ['elevenlabs.io'],
  openrouter: ['openrouter.ai'], openai: ['platform.openai.com', 'developers.openai.com'],
  anthropic: ['console.anthropic.com', 'platform.claude.com'], cerebras: ['cloud.cerebras.ai'],
  gemini: ['aistudio.google.com', 'ai.google.dev'], together: ['api.together.ai'],
  x: ['x.com', 'twitter.com'], youtube: ['youtube.com', 'studio.youtube.com'], linkedin: ['linkedin.com'],
  npm: ['www.npmjs.com'], pypi: ['pypi.org'], openvsx: ['open-vsx.org'], vsmarketplace: ['marketplace.visualstudio.com'],
  gsc: ['search.google.com', 'console.cloud.google.com'], bing: ['bing.com'],
  /** Only the server the owner saved (feeds-host adds it). */
  pulse: [],
};

export function isFeedId(v: unknown): v is FeedId {
  return typeof v === 'string' && (FEED_IDS as readonly string[]).includes(v);
}

/** Normalizes options from IPC or storage; anything unreadable becomes the default. */
export function normalizeFeedOptions(id: FeedId, raw: unknown): FeedOptions {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const range = (FEED_RANGES as readonly unknown[]).includes(r.range) ? (r.range as FeedRange) : '7d';
  const spec = FEED_FILTERS[id];
  const f = typeof r.filter === 'string' ? r.filter.trim() : '';
  const pattern = id === 'posthog' ? VIEW_PATTERN : RESOURCE_FEEDS.includes(id) ? RESOURCE_PATTERN : null;
  const view = pattern && typeof r.view === 'string' && pattern.test(r.view) ? r.view : '';
  return { range, filter: spec && new RegExp(spec.pattern).test(f) ? f : '', view };
}

/** True for an https link on one of the feed's hosts (or a subdomain of one), or on `extraHost`. */
export function feedLinkAllowed(id: FeedId, raw: string, extraHost?: string | null): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const hosts = [...FEED_LINK_HOSTS[id], ...(extraHost ? [extraHost] : [])];
  return hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`));
}

export const FEED_CHANNELS = Object.freeze({
  read: 'ws-feeds:read',
  open: 'ws-feeds:open',
  /** The last good result of each connected feed (any range), for the copy ISLX on iPhone shows. */
  latest: 'ws-feeds:latest',
} as const);

/** A feed result older than this is not sent to the iPhone. */
export const LATEST_FEED_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export interface FeedsBridge {
  read(id: FeedId, options: FeedOptions, force?: boolean): Promise<FeedResult>;
  /** Opens a provider link from a feed (only allowed hosts). */
  open(id: FeedId, url: string): Promise<void>;
  /** The last good result of each connected feed this Mac has read, newest data only (for the iPhone's copy). */
  latest?(): Promise<readonly FeedData[]>;
}
