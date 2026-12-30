/**
 * Home › Social's Pulse strip and Drop Zone: what one item is, how reads are merged, and what fits each site. Pure.
 * Main's side, which reads the owner's signed-in pages: electron/feeds/social-pulse.ts.
 */
import { MAIL_WEB_SITES, mailPartition, mailSiteDestination, type MailWebProvider } from './feeds/mail-sites.js';
import { SOCIAL_SITES, socialCompose, socialDestination, socialPartition } from './feeds/social-sites.js';
import { POST_LIMIT, type SocialDraft } from './social-write.js';

export const DROP_NETWORKS = ['x', 'reddit', 'discord', 'facebook'] as const;
export type DropNetwork = (typeof DROP_NETWORKS)[number];
export const PULSE_SOURCES = [...DROP_NETWORKS, 'gmail', 'outlook'] as const;
export type PulseSource = (typeof PULSE_SOURCES)[number];

export const isPulseSource = (v: unknown): v is PulseSource => (PULSE_SOURCES as readonly unknown[]).includes(v);
export const isDropNetwork = (v: unknown): v is DropNetwork => (DROP_NETWORKS as readonly unknown[]).includes(v);
export const isMailSource = (s: PulseSource): s is MailWebProvider => s === 'gmail' || s === 'outlook';
export const pulseName = (s: PulseSource): string => (isMailSource(s) ? MAIL_WEB_SITES[s].name : SOCIAL_SITES[s].name);
export const pulsePartition = (s: PulseSource): string => (isMailSource(s) ? mailPartition(s) : socialPartition(s));
export const pulseDestination = (s: PulseSource, url: string) => (isMailSource(s) ? mailSiteDestination(s, url) : socialDestination(s, url));

/** Where an item with no page of its own opens. */
export const INBOX: Readonly<Record<PulseSource, string>> = {
  x: 'https://x.com/messages', reddit: 'https://www.reddit.com/notifications', discord: 'https://discord.com/channels/@me',
  facebook: 'https://www.facebook.com/messages/', gmail: MAIL_WEB_SITES.gmail.home, outlook: MAIL_WEB_SITES.outlook.home,
};

export type PulseKind = 'dm' | 'mention' | 'mail';
export interface PulseItem {
  readonly id: string;
  readonly source: PulseSource;
  readonly kind: PulseKind;
  readonly who: string;
  readonly text: string;
  readonly url: string;
  readonly at: number;
  readonly important: boolean;
  /** Pulse can put a reply in this item's own reply box. */
  readonly canReply: boolean;
  /** Unread on the site right now: gone from the page means it was read there. The rest stay until they are handled. */
  readonly live: boolean;
}
export type PulseState = 'off' | 'reading' | 'ok' | 'unreadable';
export interface PulseView { readonly items: readonly PulseItem[]; readonly sources: Readonly<Record<PulseSource, PulseState>> }

const DAY = 86_400_000;
const KEEP = 3 * DAY;

/** "5m", "3 hours ago", an ISO date. Null when it is none of these. */
export function parseWhen(raw: string, now: number): number | null {
  const ago = /(?:^|\s)(\d{1,3})\s*(m|h|d|w|min|mins|minutes?|hr|hrs|hours?|days?|weeks?)(?=$|[\s.·,])/i.exec(raw);
  if (ago) return now - Number(ago[1]) * { m: 60_000, h: 3_600_000, d: DAY, w: 7 * DAY }[ago[2]![0]!.toLowerCase() as 'm' | 'h' | 'd' | 'w'];
  const at = /\d{4}/.test(raw) ? Date.parse(raw.replace(/\u202f/g, ' ')) : NaN;
  return Number.isNaN(at) ? null : Math.min(at, now);
}

/** What a page's reader found, cut down to what the strip may show. A link off the site becomes the site's inbox. */
export function cleanItems(source: PulseSource, raw: unknown, now: number): PulseItem[] {
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
  const seen = new Set<string>();
  const out: PulseItem[] = [];
  for (const r of (Array.isArray(raw) ? raw : []).slice(0, 60) as Record<string, unknown>[]) {
    const key = str(r?.key, 300), who = str(r?.who, 80), text = str(r?.text, 280);
    if (!key || seen.has(key) || (!who && !text)) continue;
    seen.add(key);
    const url = str(r.url, 1000), own = pulseDestination(source, url) === 'widget', live = r.live === true;
    const at = parseWhen(str(r.when, 80), now);
    if (!live && at !== null && now - at > KEEP) continue;
    out.push({
      id: `${source}:${key}`, source, kind: isMailSource(source) ? 'mail' : r.kind === 'dm' ? 'dm' : 'mention',
      who: who || pulseName(source), text, url: own ? url : INBOX[source], at: at ?? now,
      important: r.important === true, canReply: own && r.canReply === true, live,
    });
  }
  return out;
}

/** One site's new read laid over what the strip already holds. */
export function mergeRead(held: readonly PulseItem[], source: PulseSource, fresh: readonly PulseItem[], done: ReadonlySet<string>, now: number): PulseItem[] {
  const before = new Map(held.map((i) => [i.id, i]));
  const ids = new Set(fresh.map((i) => i.id));
  // The first sight of an item with no time of its own is its time.
  const next = fresh.map((i) => { const old = before.get(i.id); return old && old.at < i.at ? { ...i, at: old.at } : i; });
  const kept = held.filter((i) => i.source !== source || (!i.live && !ids.has(i.id) && now - i.at <= KEEP));
  return order([...kept, ...next].filter((i) => !done.has(i.id)));
}

/** Important mail first, then newest. */
export const order = (items: readonly PulseItem[]): PulseItem[] => [...items].sort((a, b) => Number(b.important) - Number(a.important) || b.at - a.at);

/** X counts every link as 23 and most emoji, Chinese, Japanese and Korean characters as 2. */
export function postLength(network: DropNetwork, text: string): number {
  if (network !== 'x') return text.length;
  let n = 0;
  for (const { segment } of new Intl.Segmenter().segment(text.replace(/https?:\/\/\S+/g, 'x'.repeat(23)))) {
    const c = segment.codePointAt(0)!;
    n += /\p{Extended_Pictographic}/u.test(segment) || !(c <= 0x10ff || (c >= 0x2000 && c <= 0x200d) || (c >= 0x2010 && c <= 0x201f) || (c >= 0x2032 && c <= 0x2037)) ? 2 : segment.length;
  }
  return n;
}

/** Why a card cannot be staged yet, or null. */
export function stageProblem(network: DropNetwork, draft: SocialDraft, picture: boolean): string | null {
  if (network === 'reddit' && !draft.title?.trim()) return 'Reddit needs a title.';
  if (network === 'reddit' && draft.title!.length > 300) return 'Reddit titles stop at 300 characters.';
  if (!draft.text.trim() && !picture && network !== 'reddit') return 'Nothing to post yet.';
  const over = postLength(network, draft.text) - POST_LIMIT[network];
  return over > 0 ? `${over} over ${SOCIAL_SITES[network].name}'s limit.` : null;
}

/** The page a card is staged on. Discord is null: the channel open in its tab is the one the owner wants. */
export function stageUrl(network: DropNetwork, draft: SocialDraft, picture: boolean): string | null {
  if (network === 'discord') return null;
  if (network === 'facebook') return SOCIAL_SITES.facebook.home;
  if (network === 'reddit' && picture) return `https://www.reddit.com/submit?type=IMAGE&title=${encodeURIComponent(draft.title ?? '')}`;
  return socialCompose(network, draft.text, draft.title);
}

/** The same words on every card, for when no agent is there to adapt them. */
export function plainDrafts(idea: string): Record<DropNetwork, SocialDraft> {
  const text = idea.trim(), first = text.split('\n').find((l) => l.trim() && !l.startsWith('```'))?.trim() ?? '';
  return { x: { text }, reddit: { text, title: first.slice(0, 120) }, discord: { text }, facebook: { text } };
}

export type StageResult = 'staged' | 'no-box' | 'not-empty' | 'no-picture' | 'signed-out';
export interface Picture { readonly name: string; readonly type: string; readonly data: string }
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] as const;
export const PICTURE_MAX = 8 * 1024 * 1024;
