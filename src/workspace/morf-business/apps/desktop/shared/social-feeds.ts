/**
 * Home's social widgets (owner, 2026-11-02): Reddit, X and LinkedIn on Home through the owner's Composio key, the one
 * door to their apps. Main does every call (electron/social-feeds.ts); posting publishes publicly, so main asks in its
 * own dialog first. What each network allows is the network's own rule, stated in the widget:
 *  - Reddit: front page and posting (Composio-managed sign-in).
 *  - X: home timeline and posting; X needs the owner's own X developer app in Composio (no managed sign-in since 2026).
 *  - LinkedIn: posting only; LinkedIn lets no app read the feed.
 * Tool slugs and arguments are Composio's documented ones; responses are documented only as `data`, so the parsers
 * look for the shape inside whatever wrapper comes back and keep only the fields a widget shows.
 */

export const SOCIAL_CHANNELS = Object.freeze({
  status: 'social:status',
  timeline: 'social:timeline',
  connect: 'social:connect',
  post: 'social:post',
  open: 'social:open',
} as const);

export type SocialNetwork = 'reddit' | 'x' | 'linkedin';
export interface SocialNetworkSpec {
  readonly id: SocialNetwork;
  readonly name: string;
  /** Composio's toolkit slug. */
  readonly toolkit: 'reddit' | 'twitter' | 'linkedin';
  readonly canRead: boolean;
  readonly site: string;
  /** Said under the feed: what this network allows, so a missing feed is never a mystery. */
  readonly note: string;
}
export const SOCIAL_NETWORKS: readonly SocialNetworkSpec[] = [
  { id: 'reddit', name: 'Reddit', toolkit: 'reddit', canRead: true, site: 'https://www.reddit.com', note: 'Your Reddit front page, best first.' },
  { id: 'x', name: 'X', toolkit: 'twitter', canRead: true, site: 'https://x.com', note: 'Your home timeline. X needs your own X developer app connected in Composio.' },
  { id: 'linkedin', name: 'LinkedIn', toolkit: 'linkedin', canRead: false, site: 'https://www.linkedin.com/feed/', note: 'LinkedIn lets apps post for you but not read your feed.' },
];
export const isSocialNetwork = (v: unknown): v is SocialNetwork => SOCIAL_NETWORKS.some((n) => n.id === v);
export const networkSpec = (id: SocialNetwork): SocialNetworkSpec => SOCIAL_NETWORKS.find((n) => n.id === id)!;

/** The Composio user whose connected accounts Morf uses: the same one Morf's tool actions use. */
export const COMPOSIO_USER_ID = 'wholestack-owner';
export const COMPOSIO_DASHBOARD = 'https://platform.composio.dev';

export const SOCIAL_TOOLS = Object.freeze({
  redditFeed: 'REDDIT_GET',
  redditPost: 'REDDIT_CREATE_REDDIT_POST',
  xMe: 'TWITTER_USER_LOOKUP_ME',
  xTimeline: 'TWITTER_USER_HOME_TIMELINE_BY_USER_ID',
  xPost: 'TWITTER_CREATION_OF_A_POST',
  linkedinMe: 'LINKEDIN_GET_MY_INFO',
  linkedinPost: 'LINKEDIN_CREATE_LINKED_IN_POST',
} as const);

/**
 * `needs-key`: no Composio key in Settings. `needs-setup`: Composio has no sign-in set up for this app yet (made in
 * the Composio dashboard). `not-connected`: ready to sign in. `connected`: reads and posts work.
 */
export type SocialState = 'needs-key' | 'needs-setup' | 'not-connected' | 'connected' | 'unavailable';
export interface SocialStatus { readonly network: SocialNetwork; readonly state: SocialState; readonly message?: string }

export interface SocialItem {
  readonly id: string;
  readonly network: SocialNetwork;
  readonly author: string;
  readonly title: string | null;
  readonly text: string;
  readonly at: number | null;
  /** Where the item lives on the network (opens in the browser). */
  readonly url: string;
  readonly where?: string;
  readonly score?: number;
  readonly comments?: number;
}

export const POST_LIMITS = { reddit: { title: 300, text: 40_000 }, x: { text: 280 }, linkedin: { text: 3_000 } } as const;
export type SocialDraft =
  | { readonly network: 'reddit'; readonly subreddit: string; readonly title: string; readonly text: string }
  | { readonly network: 'x'; readonly text: string }
  | { readonly network: 'linkedin'; readonly text: string };

export type SocialResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

export interface SocialBridge {
  status(network: SocialNetwork): Promise<SocialStatus>;
  timeline(network: SocialNetwork, force?: boolean): Promise<SocialResult<readonly SocialItem[]>>;
  /** Opens the network's sign-in (through Composio) in the browser. */
  connect(network: SocialNetwork): Promise<SocialResult<null>>;
  /** Main asks in its own dialog, naming the network and showing the text, before anything is published. */
  post(draft: SocialDraft): Promise<SocialResult<{ url: string | null }>>;
  open(url: string): Promise<void>;
}
declare global { interface Window { morfSocial?: SocialBridge } }

/** A draft that is complete and within the network's limits, or why not. */
export function checkDraft(d: SocialDraft): string | null {
  const text = d.text.trim();
  if (d.network === 'reddit') {
    if (!/^[A-Za-z0-9_]{3,21}$/.test(d.subreddit.replace(/^r\//i, ''))) return 'Name a subreddit (letters, numbers and underscores).';
    if (!d.title.trim()) return 'A Reddit post needs a title.';
    if (d.title.length > POST_LIMITS.reddit.title) return `Titles are at most ${POST_LIMITS.reddit.title} characters.`;
    // Composio's text post needs a body (REDDIT_CREATE_REDDIT_POST: text is required for kind "self").
    if (!text) return 'Write the post text.';
    if (text.length > POST_LIMITS.reddit.text) return 'That post is too long for Reddit.';
    return null;
  }
  if (!text) return 'Write something to post.';
  const max = POST_LIMITS[d.network].text;
  return text.length > max ? `${networkSpec(d.network).name} posts are at most ${max} characters.` : null;
}

const MAX_ITEMS = 25;
const str = (v: unknown, max = 600): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Composio documents `data` only (sometimes as JSON text): unwrap strings and look a few levels down for `pick`. */
export function find<T>(value: unknown, pick: (v: unknown) => T | null, depth = 5): T | null {
  if (typeof value === 'string' && depth > 0 && /^\s*[[{]/.test(value)) {
    try { return find(JSON.parse(value), pick, depth - 1); } catch { return null; }
  }
  const hit = pick(value);
  if (hit !== null) return hit;
  if (depth <= 0 || !value || typeof value !== 'object') return null;
  for (const v of Array.isArray(value) ? value : Object.values(value)) {
    const r = find(v, pick, depth - 1);
    if (r !== null) return r;
  }
  return null;
}

/** A Reddit listing (`children[].data`) anywhere in the response. */
export function parseRedditListing(raw: unknown): SocialItem[] {
  const children = find(raw, (v) => {
    const c = (v as { children?: unknown } | null)?.children;
    return Array.isArray(c) && c.some((x) => (x as { data?: { title?: unknown } })?.data?.title) ? (c as { data?: Record<string, unknown> }[]) : null;
  });
  const out: SocialItem[] = [];
  for (const child of children ?? []) {
    const d = child?.data ?? {};
    const id = str(d.name, 40) || str(d.id, 40);
    const title = str(d.title, 300);
    const permalink = str(d.permalink, 600);
    if (!id || !title || !permalink.startsWith('/r/')) continue;
    const created = num(d.created_utc);
    out.push({
      id: `reddit-${id}`, network: 'reddit', author: str(d.author, 60) ? `u/${str(d.author, 60)}` : 'Reddit', title,
      text: str(d.selftext, 400), at: created === null ? null : created * 1000, url: `https://www.reddit.com${permalink}`,
      where: str(d.subreddit_name_prefixed, 60) || undefined, score: num(d.score) ?? undefined, comments: num(d.num_comments) ?? undefined,
    });
    if (out.length === MAX_ITEMS) break;
  }
  return out;
}

/** An X timeline (`data: [{id, text, author_id}]` with `includes.users`) anywhere in the response. */
export function parseXTimeline(raw: unknown): SocialItem[] {
  const tweets = find(raw, (v) => (Array.isArray(v) && v.length && v.every((t) => typeof (t as { id?: unknown })?.id === 'string' && typeof (t as { text?: unknown })?.text === 'string') ? v as Record<string, unknown>[] : null));
  const users = find(raw, (v) => {
    const u = (v as { users?: unknown } | null)?.users;
    return Array.isArray(u) ? (u as Record<string, unknown>[]) : null;
  }) ?? [];
  const byId = new Map(users.map((u) => [str(u.id, 30), u]));
  const out: SocialItem[] = [];
  for (const t of tweets ?? []) {
    const id = str(t.id, 30);
    if (!/^\d{1,30}$/.test(id)) continue;
    const user = byId.get(str(t.author_id, 30));
    const handle = str(user?.username, 30);
    const at = Date.parse(str(t.created_at, 40));
    const metrics = (t.public_metrics ?? {}) as Record<string, unknown>;
    out.push({
      id: `x-${id}`, network: 'x', author: handle ? `${str(user?.name, 60) || handle} @${handle}` : 'X', title: null, text: str(t.text, 600),
      at: Number.isFinite(at) ? at : null, url: handle ? `https://x.com/${handle}/status/${id}` : `https://x.com/i/web/status/${id}`,
      score: num(metrics.like_count) ?? undefined, comments: num(metrics.reply_count) ?? undefined,
    });
    if (out.length === MAX_ITEMS) break;
  }
  return out;
}

/** The numeric id X calls "me" (TWITTER_USER_LOOKUP_ME). */
export const parseXMe = (raw: unknown): string | null =>
  find(raw, (v) => { const id = (v as { id?: unknown; username?: unknown } | null)?.id; return typeof id === 'string' && /^\d{1,19}$/.test(id) && typeof (v as { username?: unknown }).username === 'string' ? id : null; });

/** The LinkedIn author URN for the signed-in member (LINKEDIN_GET_MY_INFO: an `id` or OpenID `sub`, or a URN). */
export function parseLinkedInAuthor(raw: unknown): string | null {
  const urn = find(raw, (v) => (typeof v === 'string' && /^urn:li:person:[A-Za-z0-9_-]{3,64}$/.test(v) ? v : null));
  if (urn) return urn;
  const id = find(raw, (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const o = v as Record<string, unknown>;
    const c = typeof o.sub === 'string' ? o.sub : typeof o.id === 'string' ? o.id : null;
    return c && /^[A-Za-z0-9_-]{3,64}$/.test(c) ? c : null;
  });
  return id ? `urn:li:person:${id}` : null;
}

/** Where a new post landed, when the network said (a Reddit `url`, an X post `id`). */
export function parsePostedUrl(network: SocialNetwork, raw: unknown): string | null {
  if (network === 'reddit') return find(raw, (v) => (typeof v === 'string' && /^https:\/\/(www\.)?reddit\.com\/r\/[^\s]+$/.test(v) ? v : null));
  if (network === 'x') {
    const id = find(raw, (v) => { const id = (v as { id?: unknown } | null)?.id; return typeof id === 'string' && /^\d{5,30}$/.test(id) ? id : null; });
    return id ? `https://x.com/i/web/status/${id}` : null;
  }
  return null;
}
