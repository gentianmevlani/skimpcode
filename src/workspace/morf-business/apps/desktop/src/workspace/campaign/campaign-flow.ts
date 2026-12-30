/**
 * The Campaign maker's rules, without its look (owner, 2026-11-15, wave 1): the owner says the goal ("fill Tuesday
 * slots", "launch the fall menu") and the dates; Morf plans a short run, a few dated posts on the networks the owner has
 * connected (X, LinkedIn, Reddit) and, if they want, one email to the customers, and writes their words on the owner's AI
 * plan. The run is laid out on the board as a timeline of cards the owner edits; each post goes out only on the owner's
 * press (Post now, which main confirms), or becomes a reminder (Remind me). Nothing is ever posted on a timer.
 *
 * The plan's shape (which day, which network) is Morf's own and certain; the words come from the document Morf drafts,
 * one `<section data-post="…">` per post, read back into the cards (comms-flow.ts `documentParts`), never over a card the
 * owner already changed. Kept per business. Pure, apart from that storage.
 */
import type { SocialDraft, SocialNetwork } from '../../../shared/social-feeds';
import { factLines } from '../newsletter/comms-flow';
import { networkName, POST_NETWORKS, postLimit } from './posting';

export type Moment = 'start' | 'middle' | 'last';

export interface CampaignPost {
  /** `<network>-<moment>`: the id Morf's words come back under. */
  readonly id: string;
  readonly network: SocialNetwork;
  /** The day it is meant for (YYYY-MM-DD). Nothing posts by itself on it. */
  readonly day: string;
  readonly moment: Moment;
  readonly text: string;
  /** Reddit only: the community and the title. */
  readonly subreddit: string;
  readonly title: string;
  /** The owner changed it: Morf's words never replace it. */
  readonly edited: boolean;
  /** When it was posted (ISO), and where, when the network said. */
  readonly posted: string | null;
  readonly url: string | null;
  readonly reminded: boolean;
}

export interface CampaignEmail {
  readonly day: string;
  readonly subject: string;
  readonly body: string;
  readonly edited: boolean;
}

export interface Campaign {
  readonly goal: string;
  /** What Morf should know, in the owner's words (an offer, a price, how to book); '' when none. */
  readonly details: string;
  readonly start: string;
  readonly end: string;
  readonly networks: readonly SocialNetwork[];
  readonly posts: readonly CampaignPost[];
  readonly email: CampaignEmail | null;
  /** When Morf was last asked to write the words (ISO), and which of his documents was read into the cards. */
  readonly asked: string | null;
  readonly used: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const dateOf = (day: string): Date => { const [y, m, d] = day.split('-').map(Number); return new Date(y!, m! - 1, d!); };
export const isoDay = (d: Date): string => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (day: string, n: number): string => { const d = dateOf(day); d.setDate(d.getDate() + n); return isoDay(d); };
const daysBetween = (a: string, b: string): number => Math.round((dateOf(b).getTime() - dateOf(a).getTime()) / 86_400_000);
const realDay = (day: string): boolean => DAY.test(day) && isoDay(dateOf(day)) === day;

/** "Tue, Nov 18": how the cards and Morf's prompt say a day. */
export const dayLabel = (day: string): string => dateOf(day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

export const MOMENT_WORDS: Readonly<Record<Moment, string>> = { start: 'Opens it', middle: 'A reminder halfway', last: 'Last call' };

/** The run's moments: the first day; the last day too when there is room; and a reminder halfway in a longer run. */
export function momentsOf(start: string, end: string): { readonly moment: Moment; readonly day: string }[] {
  const span = daysBetween(start, end);
  if (span <= 0) return [{ moment: 'start', day: start }];
  if (span < 3) return [{ moment: 'start', day: start }, { moment: 'last', day: end }];
  return [{ moment: 'start', day: start }, { moment: 'middle', day: addDays(start, Math.floor(span / 2)) }, { moment: 'last', day: end }];
}

/** The longest run Morf plans, in days. */
export const MAX_RUN_DAYS = 60;

export interface PlanAsk {
  readonly goal: string;
  readonly details?: string;
  readonly start: string;
  readonly end: string;
  readonly networks: readonly SocialNetwork[];
  readonly email: boolean;
}

/** The run, dated and empty of words (Morf writes them, or the owner does), or the one thing in the way. */
export function planRun(a: PlanAsk, today: string): Campaign | { readonly problem: string } {
  const goal = a.goal.replace(/\s+/g, ' ').trim();
  if (!goal) return { problem: 'Say what the campaign is for, like “fill Tuesday slots”.' };
  if (!realDay(a.start) || !realDay(a.end)) return { problem: 'Pick the days it starts and ends.' };
  if (a.end < a.start) return { problem: 'It has to end on or after the day it starts.' };
  if (a.end < today) return { problem: 'Those days are past. Pick days from today on.' };
  if (daysBetween(a.start, a.end) > MAX_RUN_DAYS) return { problem: `Keep a campaign to ${MAX_RUN_DAYS} days or less.` };
  const networks = POST_NETWORKS.filter((n) => a.networks.includes(n));
  if (!networks.length && !a.email) return { problem: 'Pick at least one place to post, or an email to your customers.' };
  const start = a.start < today ? today : a.start;
  const moments = momentsOf(start, a.end);
  const posts: CampaignPost[] = moments.flatMap(({ moment, day }) => networks.map((network) => ({
    id: `${network}-${moment}`, network, day, moment, text: '', subreddit: '', title: '', edited: false, posted: null, url: null, reminded: false,
  })));
  return { goal: goal.slice(0, 200), details: (a.details ?? '').trim().slice(0, 800), start, end: a.end, networks, posts, email: a.email ? { day: start, subject: '', body: '', edited: false } : null, asked: null, used: null };
}

const HEX = /^#[0-9a-f]{6}$/i;

/** What Morf is asked to draft: the plan as a dated document, each post's exact words in its own marked section. */
export function campaignPrompt(c: Campaign, a: { readonly businessName: string; readonly kind: string | null; readonly accent: string | null }): string {
  const name = a.businessName.trim() || 'the business';
  const details = factLines(c.details, 800);
  const line = (p: CampaignPost) => {
    const limit = p.network === 'x' ? 'At most 260 characters.' : p.network === 'linkedin' ? 'At most 1,200 characters.' : 'A short title and a few friendly lines; no hard sell (Reddit communities dislike ads).';
    return `- ${p.id}: ${networkName(p.network)}, ${dayLabel(p.day)}, ${MOMENT_WORDS[p.moment].toLowerCase()}. ${limit}`;
  };
  return [
    `A one-page campaign plan from ${name}${a.kind ? ` (${a.kind.trim()})` : ''}. The goal: ${c.goal}. It runs ${dayLabel(c.start)} to ${dayLabel(c.end)}.`,
    details ? `Facts from the owner, to use and not go beyond:\n${details}` : '',
    'Write the exact words of each post below, ready to publish as they are, in the owner’s own voice: plain, friendly, about the goal. Invent no prices, discounts, dates or offers the owner didn’t give. At most two hashtags in a post.',
    'Put each one in its own <section data-post="ID"> (the ID exactly as below): a small heading saying where and when, then the words in <p> elements. For Reddit and the email, put the title or subject in an element with data-title.',
    [...c.posts.map(line), ...(c.email ? [`- email: an email to the customers, sent ${dayLabel(c.email.day)}: a subject, and 80 to 150 words. No greeting, no unsubscribe line and no address: those are added when it is sent.`] : [])].join('\n'),
    `Lay it out as a simple dated timeline on white${a.accent && HEX.test(a.accent) ? `, with ${a.accent} as the brand colour` : ''}. No photos, image links or icons from the web.`,
  ].filter(Boolean).join('\n\n');
}

/**
 * Morf's words, read from his document, into the cards he planned: only cards the owner has not changed, and only parts
 * that fit (an X post over the limit is cut at a word). How many were filled.
 */
export function applyWords(c: Campaign, parts: ReadonlyMap<string, { readonly title: string | null; readonly text: string }>, used: string): { readonly campaign: Campaign; readonly filled: number } {
  let filled = 0;
  const posts = c.posts.map((p) => {
    const part = parts.get(p.id);
    if (!part || p.edited || p.posted) return p;
    filled += 1;
    const max = postLimit(p.network);
    const text = part.text.length > max ? `${part.text.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : part.text;
    return { ...p, text, title: p.network === 'reddit' ? (part.title ?? p.title).slice(0, 300) : p.title };
  });
  const part = parts.get('email');
  let email = c.email;
  if (email && part && !email.edited) {
    filled += 1;
    email = { ...email, subject: (part.title ?? email.subject).replace(/\s+/g, ' ').trim().slice(0, 200), body: part.text };
  }
  return { campaign: { ...c, posts, email, used }, filled };
}

/** The owner changed a card: kept as theirs. */
export const editPost = (c: Campaign, id: string, patch: Partial<Pick<CampaignPost, 'text' | 'subreddit' | 'title'>>): Campaign =>
  ({ ...c, posts: c.posts.map((p) => (p.id === id ? { ...p, ...patch, edited: true } : p)) });
export const editEmail = (c: Campaign, patch: Partial<Pick<CampaignEmail, 'subject' | 'body'>>): Campaign =>
  (c.email ? { ...c, email: { ...c.email, ...patch, edited: true } } : c);
export const markPosted = (c: Campaign, id: string, url: string | null, at: string): Campaign =>
  ({ ...c, posts: c.posts.map((p) => (p.id === id ? { ...p, posted: at, url } : p)) });
export const markReminded = (c: Campaign, id: string): Campaign =>
  ({ ...c, posts: c.posts.map((p) => (p.id === id ? { ...p, reminded: true } : p)) });

/** What the network gets when the owner presses Post now. */
export const postDraft = (p: CampaignPost): SocialDraft =>
  (p.network === 'reddit' ? { network: 'reddit', subreddit: p.subreddit.trim().replace(/^r\//i, ''), title: p.title.trim(), text: p.text.trim() } : { network: p.network, text: p.text.trim() });

/** The reminder Remind me adds: which network, which day, and the words to post. */
export const reminderFor = (c: Campaign, p: CampaignPost): { readonly title: string; readonly body: string } => ({
  title: `Post on ${networkName(p.network)} ${dayLabel(p.day)}: ${c.goal}`.slice(0, 200),
  body: [p.network === 'reddit' && p.subreddit ? `r/${p.subreddit.replace(/^r\//i, '')}: ${p.title}` : '', p.text.trim()].filter(Boolean).join('\n\n'),
});

/** The run's days in order, each with its cards. */
export function timeline(c: Campaign): { readonly day: string; readonly posts: readonly CampaignPost[]; readonly email: boolean }[] {
  const days = [...new Set([...c.posts.map((p) => p.day), ...(c.email ? [c.email.day] : [])])].sort();
  return days.map((day) => ({ day, posts: c.posts.filter((p) => p.day === day), email: c.email?.day === day }));
}

// ── Kept per business ────────────────────────────────────────────────────────────────────────────────────────────────

const KEY = 'morf.workspace.campaign.v1';
const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const isNetwork = (v: unknown): v is SocialNetwork => (POST_NETWORKS as readonly unknown[]).includes(v);
const isMoment = (v: unknown): v is Moment => v === 'start' || v === 'middle' || v === 'last';

/** A kept campaign with every field checked, or null. */
export function parseCampaign(raw: unknown): Campaign | null {
  const r = raw as Partial<Record<keyof Campaign, unknown>> | null;
  if (!r || typeof r !== 'object' || !realDay(str(r.start, 10)) || !realDay(str(r.end, 10)) || !str(r.goal, 200).trim()) return null;
  const posts = Array.isArray(r.posts) ? r.posts.flatMap((x): CampaignPost[] => {
    const p = x as Record<string, unknown>;
    if (!p || !isNetwork(p.network) || !isMoment(p.moment) || !realDay(str(p.day, 10))) return [];
    return [{
      id: `${p.network}-${p.moment}`, network: p.network, moment: p.moment, day: str(p.day, 10), text: str(p.text, 40_000), subreddit: str(p.subreddit, 30), title: str(p.title, 300),
      edited: p.edited === true, posted: typeof p.posted === 'string' ? p.posted : null, url: typeof p.url === 'string' && /^https:\/\//.test(p.url) ? p.url : null, reminded: p.reminded === true,
    }];
  }) : [];
  const e = r.email as Record<string, unknown> | null;
  const email = e && typeof e === 'object' && realDay(str(e.day, 10)) ? { day: str(e.day, 10), subject: str(e.subject, 200), body: str(e.body, 18_000), edited: e.edited === true } : null;
  return {
    goal: str(r.goal, 200).trim(), details: str(r.details, 800), start: str(r.start, 10), end: str(r.end, 10),
    networks: Array.isArray(r.networks) ? POST_NETWORKS.filter((n) => (r.networks as unknown[]).includes(n)) : [],
    posts, email, asked: typeof r.asked === 'string' ? r.asked : null, used: typeof r.used === 'string' ? r.used : null,
  };
}

export function loadCampaign(storage: Pick<Storage, 'getItem'> | null, scope: string): Campaign | null {
  try { return parseCampaign(JSON.parse(storage?.getItem(`${KEY}:${scope}`) ?? 'null')); } catch { return null; }
}
export function saveCampaign(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, scope: string, c: Campaign | null): void {
  try { if (c) storage?.setItem(`${KEY}:${scope}`, JSON.stringify(c)); else storage?.removeItem(`${KEY}:${scope}`); } catch { /* the board keeps it this session */ }
}
