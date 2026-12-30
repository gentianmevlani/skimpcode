/**
 * Grow (owner, 2026-11-18): Morf goes back through the business's past customers and asks them for a review or a short
 * survey, offers a coupon to the ones who stopped coming, and runs a referral bonus. Texts go through Messages from the
 * owner's own iPhone number, emails through Mail from the owner's own address.
 *
 * Pure: the campaigns, who each one is for, the words, and the rules every send obeys. Kept per business in this Mac's
 * storage (`morf.grow.v1:<scope>`); the parser takes whatever is there and keeps only what makes sense.
 *
 * The rules, each with a test (tests/grow-guardrails.test.ts):
 * - A review request goes to EVERY customer with a job in the window. There is no filter by how happy they were: Google
 *   forbids asking selectively, and the FTC's 2024 rule bans review suppression.
 * - No reward is ever tied to a review or a survey. Coupons and referrals are separate campaigns.
 * - Every text ends "Reply STOP to opt out."; a STOP reply opts that number out for good, checked before every send.
 *   Emails carry main's unsubscribe footer and always name the business.
 * - One Grow message per customer per 30 days (14–180), never the same campaign twice.
 * - Texts only 8:00–21:00 local time; 20 a day by default, 100 at most; one-to-one chats only.
 * - A failed send is retried once, the next day, never in a loop.
 */
import { phoneDigits, samePhone } from '../messages/threads';
import { ONE_TO_ONE, type Channel, type PastCustomer } from './contacts';

export const GROW_KEY = 'morf.grow.v1';
export const growKey = (scope: string): string => `${GROW_KEY}:${scope}`;

export const DAY = 86_400_000;
export const CAMPAIGN_KINDS = ['review', 'survey', 'referral', 'coupon'] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];

export const CAP_DAYS = { min: 14, max: 180, initial: 30 } as const;
export const DAILY_LIMIT = { min: 1, max: 100, initial: 20 } as const;
export const QUIET = { from: 21, to: 8 } as const;
export const STOP_LINE = 'Reply STOP to opt out.';
export const HAPPY_ONLY_REFUSAL = "I ask everyone. Picking only happy customers breaks Google's rules and the FTC's fake-review rule.";
export const REWARD_REFUSAL = "I can't offer anything for a review or a survey answer. That breaks Google's rules and the FTC's rule, so I'll keep coupons and referrals separate.";

export interface Offer { readonly kind: 'percent' | 'amount'; /** Percent, or cents. */ readonly value: number }

export interface Campaign {
  readonly kind: CampaignKind;
  /** The owner set it up. */
  readonly on: boolean;
  /** Morf keeps sending it by himself. Off until the owner turns it on. */
  readonly auto: boolean;
  /** The words, with merge fields. Empty: the default. */
  readonly message: string;
  /** The owner pressed Send now or Turn on automatic at least once. */
  readonly startedAt: number | null;
  /** Who it is for: customers with a job in the last N months (review, survey, referral). */
  readonly windowMonths: number;
  /** review: asked N days after an invoice is paid, once automatic. */
  readonly afterPaidDays: number;
  /** review: the owner's Google or Yelp review page. */
  readonly link: string;
  /** survey: one to three short questions. */
  readonly questions: readonly string[];
  /** referral: cents the referrer gets, and cents off for the friend. */
  readonly giveCents: number;
  readonly getCents: number;
  /** coupon: who counts as lapsed, the offer, and for how long it holds. */
  readonly lapsedDays: number;
  readonly offer: Offer;
  readonly validDays: number;
}

export interface SendLog {
  readonly id: string;
  readonly key: string;
  readonly who: string;
  readonly at: number;
  readonly channel: 'text' | 'email';
  readonly kind: CampaignKind;
  readonly code: string | null;
  readonly ok: boolean;
  readonly reason: string | null;
  /** Who pressed: the owner, or the autopilot. */
  readonly by: 'owner' | 'auto';
}

export interface Referral {
  readonly code: string;
  readonly referrerKey: string;
  readonly referrer: string;
  readonly friendKey: string;
  readonly friend: string;
  readonly at: number;
  readonly from: 'text' | 'invoice';
  /** The owner gave the referrer their credit (Morf never moves money). */
  readonly done: boolean;
}

export interface SurveyAnswer { readonly key: string; readonly who: string; readonly at: number; readonly text: string; readonly channel: 'text' | 'email' }

export interface GrowState {
  readonly campaigns: Readonly<Record<CampaignKind, Campaign>>;
  readonly paused: boolean;
  readonly capDays: number;
  readonly dailyLimit: number;
  /** Numbers (digits) and emails that replied STOP. */
  readonly optOuts: readonly string[];
  /** Each customer's own referral code, by contact key. */
  readonly referralCodes: Readonly<Record<string, string>>;
  readonly log: readonly SendLog[];
  readonly referrals: readonly Referral[];
  readonly answers: readonly SurveyAnswer[];
}

// ── Defaults ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export const DEFAULT_MESSAGES: Readonly<Record<CampaignKind, string>> = {
  review: "Hi {first}, thanks for choosing {business}. If you have a minute, a quick review would mean a lot to us: {link}",
  survey: "Hi {first}, it's {business}. Could you tell us how we did? Just reply here.",
  referral: "Hi {first}, thanks for being a {business} customer. If you send a friend our way, they get {get} off their first visit and we'll give you {give}. Just have them mention code {code}.",
  coupon: "Hi {first}, we miss you at {business}! Here's {offer} your next visit. Use code {code} by {expires}.",
};

const campaign = (kind: CampaignKind): Campaign => ({
  kind, on: false, auto: false, message: '', startedAt: null, windowMonths: 12, afterPaidDays: 2, link: '',
  questions: kind === 'survey' ? ['How did we do?'] : [], giveCents: 2500, getCents: 2500, lapsedDays: 180,
  offer: { kind: 'percent', value: 15 }, validDays: 30,
});

export const emptyGrow = (): GrowState => ({
  campaigns: { review: campaign('review'), survey: campaign('survey'), referral: campaign('referral'), coupon: campaign('coupon') },
  paused: false, capDays: CAP_DAYS.initial, dailyLimit: DAILY_LIMIT.initial, optOuts: [], referralCodes: {}, log: [], referrals: [], answers: [],
});

// ── Reading and keeping ──────────────────────────────────────────────────────────────────────────────────────────────

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const str = (v: unknown, max = 2000): string => (typeof v === 'string' ? v.slice(0, max) : '');
const int = (v: unknown, min: number, max: number, fallback: number): number =>
  (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : fallback);
const ms = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
const bool = (v: unknown): boolean => v === true;
const isKind = (v: unknown): v is CampaignKind => typeof v === 'string' && (CAMPAIGN_KINDS as readonly string[]).includes(v);

function parseCampaign(kind: CampaignKind, raw: unknown): Campaign {
  const r = obj(raw), d = campaign(kind), o = obj(r.offer);
  const questions = Array.isArray(r.questions) ? r.questions.map((q) => str(q, 200).trim()).filter(Boolean).slice(0, 3) : d.questions;
  return {
    kind, on: bool(r.on), auto: bool(r.auto), message: str(r.message), startedAt: ms(r.startedAt),
    windowMonths: int(r.windowMonths, 1, 60, d.windowMonths), afterPaidDays: int(r.afterPaidDays, 0, 60, d.afterPaidDays),
    link: safeLink(str(r.link, 500)) ?? '', questions: kind === 'survey' && !questions.length ? d.questions : questions,
    giveCents: int(r.giveCents, 0, 100_000, d.giveCents), getCents: int(r.getCents, 0, 100_000, d.getCents),
    lapsedDays: int(r.lapsedDays, 30, 1000, d.lapsedDays),
    offer: o.kind === 'amount' ? { kind: 'amount', value: int(o.value, 100, 100_000, 1000) } : { kind: 'percent', value: int(o.value, 1, 90, d.offer.value) },
    validDays: int(r.validDays, 1, 365, d.validDays),
  };
}

/** Whatever was kept, as a state; anything broken is left out, never thrown. */
export function parseGrow(raw: unknown): GrowState {
  const r = obj(raw), c = obj(r.campaigns), d = emptyGrow();
  const list = <T>(v: unknown, one: (x: Record<string, unknown>) => T | null, max: number): T[] =>
    (Array.isArray(v) ? v.map((x) => one(obj(x))).filter((x): x is T => x !== null).slice(-max) : []);
  const codes: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(r.referralCodes))) if (typeof v === 'string' && CODE.test(v)) codes[k] = v;
  return {
    campaigns: { review: parseCampaign('review', c.review), survey: parseCampaign('survey', c.survey), referral: parseCampaign('referral', c.referral), coupon: parseCampaign('coupon', c.coupon) },
    paused: bool(r.paused),
    capDays: int(r.capDays, CAP_DAYS.min, CAP_DAYS.max, d.capDays),
    dailyLimit: int(r.dailyLimit, DAILY_LIMIT.min, DAILY_LIMIT.max, d.dailyLimit),
    optOuts: Array.isArray(r.optOuts) ? [...new Set(r.optOuts.map((x) => str(x, 200)).filter(Boolean))] : [],
    referralCodes: codes,
    log: list(r.log, (x) => (str(x.key) && ms(x.at) && isKind(x.kind) && (x.channel === 'text' || x.channel === 'email')
      ? { id: str(x.id, 80) || `${str(x.key)}:${ms(x.at)}`, key: str(x.key, 200), who: str(x.who, 200), at: ms(x.at)!, channel: x.channel, kind: x.kind,
        code: typeof x.code === 'string' && CODE.test(x.code) ? x.code : null, ok: bool(x.ok), reason: typeof x.reason === 'string' ? x.reason.slice(0, 300) : null, by: x.by === 'auto' ? 'auto' : 'owner' }
      : null), 5000),
    referrals: list(r.referrals, (x) => (CODE.test(str(x.code)) && str(x.referrerKey) && str(x.friendKey) && ms(x.at)
      ? { code: str(x.code), referrerKey: str(x.referrerKey, 200), referrer: str(x.referrer, 200), friendKey: str(x.friendKey, 200), friend: str(x.friend, 200),
        at: ms(x.at)!, from: x.from === 'invoice' ? 'invoice' : 'text', done: bool(x.done) }
      : null), 2000),
    answers: list(r.answers, (x) => (str(x.key) && ms(x.at) && str(x.text).trim()
      ? { key: str(x.key, 200), who: str(x.who, 200), at: ms(x.at)!, text: str(x.text, 1000), channel: x.channel === 'email' ? 'email' : 'text' }
      : null), 2000),
  };
}

type Store = Pick<Storage, 'getItem' | 'setItem'> | null;
export function loadGrow(storage: Store, scope: string): GrowState {
  try { return parseGrow(JSON.parse(storage?.getItem(growKey(scope)) ?? 'null')); } catch { return emptyGrow(); }
}
export function saveGrow(storage: Store, scope: string, state: GrowState): boolean {
  try { storage?.setItem(growKey(scope), JSON.stringify(state)); return Boolean(storage); } catch { return false; }
}

export const withCampaign = (state: GrowState, kind: CampaignKind, change: Partial<Omit<Campaign, 'kind'>>): GrowState =>
  ({ ...state, campaigns: { ...state.campaigns, [kind]: { ...state.campaigns[kind], ...change } } });
export const withCap = (state: GrowState, days: number): GrowState => ({ ...state, capDays: int(days, CAP_DAYS.min, CAP_DAYS.max, state.capDays) });
export const withDailyLimit = (state: GrowState, n: number): GrowState => ({ ...state, dailyLimit: int(n, DAILY_LIMIT.min, DAILY_LIMIT.max, state.dailyLimit) });
/** "Pause all": nothing goes out, from any campaign, by anyone, until the owner says go. */
export const pauseAll = (state: GrowState, paused = true): GrowState => ({ ...state, paused });

/** A review page link: https only, nothing that could hide words. */
export function safeLink(raw: string): string | null {
  const s = raw.trim().replace(/[.,;)]+$/, '');
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password && s.length <= 500 ? u.toString() : null;
  } catch { return null; }
}

// ── Codes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** No I, L, O, 0 or 1: nothing a customer can misread. */
export const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE = /^(?:REF|CPN)-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5}$/;
const usedCodes = (state: GrowState): Set<string> =>
  new Set([...Object.values(state.referralCodes), ...state.log.map((l) => l.code).filter((c): c is string => !!c)]);

export function newCode(prefix: 'REF' | 'CPN', taken: ReadonlySet<string>, random: () => number = Math.random): string {
  for (let tries = 0; tries < 1000; tries += 1) {
    let s = '';
    for (let i = 0; i < 5; i += 1) s += CODE_LETTERS[Math.floor(random() * CODE_LETTERS.length) % CODE_LETTERS.length];
    const code = `${prefix}-${s}`;
    if (!taken.has(code)) return code;
  }
  throw new Error('No free code left.');
}

/** This customer's referral code, made once and kept. */
export function referralCodeFor(state: GrowState, key: string, random?: () => number): { state: GrowState; code: string } {
  const had = state.referralCodes[key];
  if (had) return { state, code: had };
  const code = newCode('REF', usedCodes(state), random);
  return { state: { ...state, referralCodes: { ...state.referralCodes, [key]: code } }, code };
}

// ── The words ────────────────────────────────────────────────────────────────────────────────────────────────────────

const REWARD = /\b(?:coupons?|discounts?|gifts?|free|rewards?|entry|entries|raffles?|giveaways?|prizes?)\b|%\s*off\b|\$\s*\d*\s*off\b|\boff\s+your\b|\{(?:offer|code|give|get)\}/i;

/** Why these words can't go out for this campaign, or null when they can. */
export function messageProblem(kind: CampaignKind, words: string): string | null {
  const w = words.trim();
  if (!w) return 'Say what the message should say.';
  if ((kind === 'review' || kind === 'survey') && REWARD.test(w)) return REWARD_REFUSAL;
  if (kind === 'review' && !w.includes('{link}') && !/https:\/\//.test(w)) return 'The review message needs your review link in it.';
  if (kind === 'referral' && !w.includes('{code}')) return 'The referral message needs the code in it, so I can tell who sent the friend.';
  if (kind === 'coupon' && !w.includes('{code}')) return 'The coupon message needs the code in it.';
  return null;
}

export const dollars = (cents: number): string => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
export const offerWords = (o: Offer): string => (o.kind === 'percent' ? `${o.value}% off` : `${dollars(o.value)} off`);
const dateWords = (t: number): string => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

export interface Merge { readonly first: string; readonly business: string; readonly code?: string | null; readonly now: number }

/** The message with its fields filled. A text ends with the STOP line; an email always names the business. */
export function renderMessage(c: Campaign, m: Merge, channel: 'text' | 'email'): string {
  const fields: Record<string, string> = {
    first: m.first.trim() || 'there', business: m.business.trim() || 'us', link: c.link, code: m.code ?? '',
    give: dollars(c.giveCents), get: dollars(c.getCents), offer: offerWords(c.offer), expires: dateWords(m.now + c.validDays * DAY),
  };
  let body = (c.message.trim() || DEFAULT_MESSAGES[c.kind]).replace(/\{(\w+)\}/g, (all, f: string) => fields[f] ?? all).replace(/[ \t]+/g, ' ').trim();
  if (c.kind === 'survey' && c.questions.length) body += `\n${c.questions.map((q, i) => (c.questions.length > 1 ? `${i + 1}. ${q}` : q)).join('\n')}`;
  if (channel === 'text') return body.endsWith(STOP_LINE) ? body : `${body}\n${STOP_LINE}`;
  return m.business.trim() && body.includes(m.business.trim()) ? body : `${body}\n\n${m.business.trim() || 'Your business'}`;
}

export const SUBJECTS: Readonly<Record<CampaignKind, string>> = {
  review: 'Thanks from {business}', survey: 'How did we do?', referral: 'A thank-you from {business}', coupon: 'We miss you at {business}',
};
export const subjectFor = (kind: CampaignKind, business: string): string => SUBJECTS[kind].replace('{business}', business.trim() || 'us');

// ── STOP ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const STOP_WORDS = new Set(['stop', 'unsubscribe', 'cancel', 'end', 'quit', 'stop all', 'stopall']);
/** A reply that is just STOP (or UNSUBSCRIBE, CANCEL, END, QUIT, STOP ALL), any case, with or without punctuation. */
export const isStop = (text: string): boolean => STOP_WORDS.has(text.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim());

/** A handle as kept on the opt-out list: phone digits, or the email. */
export const handleKey = (handle: string | null | undefined): string | null => {
  const h = (handle ?? '').trim().toLowerCase();
  if (h.includes('@')) return h;
  return phoneDigits(h);
};

/** Every STOP reply in these texts, opted out for good. */
export function withStops(state: GrowState, rows: readonly { handle: string; fromMe: boolean; text: string }[]): GrowState {
  const add = rows.filter((r) => !r.fromMe && isStop(r.text)).map((r) => handleKey(r.handle)).filter((k): k is string => !!k && !state.optOuts.includes(k));
  return add.length ? { ...state, optOuts: [...new Set([...state.optOuts, ...add])] } : state;
}

export function optedOut(state: GrowState, c: Pick<PastCustomer, 'phone' | 'email' | 'chat'>, emailOptOuts: ReadonlySet<string> = new Set()): boolean {
  const chatHandle = c.chat?.split(';-;')[1] ?? null;
  const email = c.email?.toLowerCase() ?? null;
  return state.optOuts.some((o) => (o.includes('@') ? o === email || o === chatHandle?.toLowerCase() : samePhone(o, c.phone) || samePhone(o, chatHandle)))
    || (email !== null && emailOptOuts.has(email));
}

// ── Who each campaign is for ─────────────────────────────────────────────────────────────────────────────────────────

/** Months back, as a day count close enough for "the last 12 months". */
const monthsAgo = (now: number, months: number): number => { const d = new Date(now); d.setMonth(d.getMonth() - months); return d.getTime(); };

/**
 * Who a campaign is for, before the rules. Review, survey and referral: everyone with an issued or paid job in the
 * window, with no other filter. Coupon: only customers with no job in `lapsedDays`.
 */
export function audience(c: Campaign, contacts: readonly PastCustomer[], now: number): PastCustomer[] {
  if (c.kind === 'coupon') return contacts.filter((p) => p.lastJob !== null && p.lastJob < now - c.lapsedDays * DAY);
  const since = monthsAgo(now, c.windowMonths);
  return contacts.filter((p) => p.jobDates.some((t) => t >= since && t <= now));
}

// ── The rules for one send ───────────────────────────────────────────────────────────────────────────────────────────

export type Hold = 'paused' | 'opted-out' | 'no-way' | 'already' | 'failed' | 'retry-tomorrow' | 'cap' | 'quiet' | 'limit' | 'too-soon';
export const HOLD_WORDS: Readonly<Record<Hold, string>> = {
  paused: 'Paused', 'opted-out': 'Opted out', 'no-way': 'No number or email', already: 'Already asked', failed: "Couldn't send twice",
  'retry-tomorrow': 'Trying again tomorrow', cap: 'Heard from you recently', quiet: 'Waiting until 8:00', limit: "Today's limit reached", 'too-soon': 'Waiting a couple of days after payment',
};

const dayStart = (t: number): number => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
export const sentToday = (state: GrowState, now: number): number => state.log.filter((l) => l.at >= dayStart(now)).length;
export const isQuiet = (now: number, hourOf: (t: number) => number = (t) => new Date(t).getHours()): boolean => {
  const h = hourOf(now);
  return h >= QUIET.from || h < QUIET.to;
};

export interface SendCheck {
  readonly emailOptOuts?: ReadonlySet<string>;
  readonly hourOf?: (t: number) => number;
  /** Planned in this same batch, not yet in the log. */
  readonly planned?: number;
  /** The autopilot honours the review's wait after payment; the owner's press does not need to. */
  readonly auto?: boolean;
}

/** Why this customer can't get this campaign now, or null when they can. Checked again right before every send. */
export function holdFor(state: GrowState, c: PastCustomer, kind: CampaignKind, now: number, o: SendCheck = {}): Hold | null {
  if (state.paused) return 'paused';
  if (optedOut(state, c, o.emailOptOuts)) return 'opted-out';
  const channel = channelOf(c);
  if (channel === 'none') return 'no-way';
  const mine = state.log.filter((l) => l.key === c.key);
  if (mine.some((l) => l.kind === kind && l.ok)) return 'already';
  const failures = mine.filter((l) => l.kind === kind && !l.ok);
  if (failures.length >= 2) return 'failed';
  if (failures.length === 1 && dayStart(failures[0]!.at) >= dayStart(now)) return 'retry-tomorrow';
  if (mine.some((l) => l.ok && l.at > now - state.capDays * DAY)) return 'cap';
  if (o.auto && kind === 'review') {
    const camp = state.campaigns.review;
    if (c.lastPaid !== null && c.lastPaid > now - camp.afterPaidDays * DAY) return 'too-soon';
  }
  if (sentToday(state, now) + (o.planned ?? 0) >= state.dailyLimit) return 'limit';
  if (channel === 'text' && isQuiet(now, o.hourOf)) return 'quiet';
  return null;
}

/** Text only into a one-to-one Messages chat; never a group. */
export const channelOf = (c: Pick<PastCustomer, 'chat' | 'email'>): Channel =>
  (c.chat && ONE_TO_ONE.test(c.chat) ? 'text' : c.email ? 'email' : 'none');

// ── The queue ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface QueueItem { readonly contact: PastCustomer; readonly channel: 'text' | 'email'; readonly hold: Hold | null }
export interface Queue {
  readonly kind: CampaignKind;
  /** Everyone it will reach, now or once a rule lets it. */
  readonly items: readonly QueueItem[];
  readonly byText: number;
  readonly byEmail: number;
  /** Left out for good: opted out, no way to reach, already asked, failed twice. */
  readonly left: number;
}

const FOR_GOOD: readonly Hold[] = ['opted-out', 'no-way', 'already', 'failed'];

export function queueOf(state: GrowState, kind: CampaignKind, contacts: readonly PastCustomer[], now: number, o: SendCheck = {}): Queue {
  const all = audience(state.campaigns[kind], contacts, now);
  const items: QueueItem[] = [];
  let left = 0;
  for (const contact of all) {
    const hold = holdFor({ ...state, paused: false }, contact, kind, now, { ...o, planned: 0 });
    if (hold && FOR_GOOD.includes(hold)) { left += 1; continue; }
    items.push({ contact, channel: channelOf(contact) as 'text' | 'email', hold });
  }
  return { kind, items, byText: items.filter((i) => i.channel === 'text').length, byEmail: items.filter((i) => i.channel === 'email').length, left };
}

/** "23 customers, 18 by text, 5 by email." */
export function queueLine(q: Pick<Queue, 'items' | 'byText' | 'byEmail'>): string {
  const n = q.items.length;
  if (!n) return 'Nobody to ask right now.';
  const ways = [q.byText ? `${q.byText} by text` : '', q.byEmail ? `${q.byEmail} by email` : ''].filter(Boolean);
  return `${n} ${n === 1 ? 'customer' : 'customers'}, ${ways.join(', ')}.`;
}

/**
 * What goes out next: one message per customer, within every rule, at most what is left of today's limit. `kinds` in
 * order; a customer due two campaigns gets the first and the cap holds the other.
 */
export function plan(state: GrowState, kinds: readonly CampaignKind[], contacts: readonly PastCustomer[], now: number, o: SendCheck = {}): { kind: CampaignKind; contact: PastCustomer; channel: 'text' | 'email' }[] {
  const out: { kind: CampaignKind; contact: PastCustomer; channel: 'text' | 'email' }[] = [];
  const taken = new Set<string>();
  for (const kind of kinds) {
    for (const contact of audience(state.campaigns[kind], contacts, now)) {
      if (taken.has(contact.key)) continue;
      const hold = holdFor(state, contact, kind, now, { ...o, planned: out.length });
      if (hold === 'limit' || hold === 'paused') return out;
      if (hold) continue;
      taken.add(contact.key);
      out.push({ kind, contact, channel: channelOf(contact) as 'text' | 'email' });
    }
  }
  return out;
}

/** The campaigns the autopilot may send: set up, started by the owner, automatic. */
export const autoKinds = (state: GrowState): CampaignKind[] =>
  CAMPAIGN_KINDS.filter((k) => state.campaigns[k].on && state.campaigns[k].auto && state.campaigns[k].startedAt !== null);

export function logSend(state: GrowState, entry: Omit<SendLog, 'id'>): GrowState {
  return { ...state, log: [...state.log, { ...entry, id: `${entry.key}:${entry.kind}:${entry.at}` }].slice(-5000) };
}

/** "Sent today: 7 · Next at 9:00", or "Paused". */
export function statusLine(state: GrowState, now: number, hourOf?: (t: number) => number): string {
  const sent = `Sent today: ${sentToday(state, now)}`;
  if (state.paused) return `${sent} · Paused`;
  if (!autoKinds(state).length) return sent;
  let next: number;
  if (sentToday(state, now) >= state.dailyLimit) next = dayStart(now) + DAY + QUIET.to * 3_600_000;
  else if (isQuiet(now, hourOf)) next = (new Date(now).getHours() >= QUIET.from ? dayStart(now) + DAY : dayStart(now)) + QUIET.to * 3_600_000;
  else next = Math.ceil((now + 1) / 600_000) * 600_000;
  const at = new Date(next);
  return `${sent} · Next at ${at.getHours()}:${String(at.getMinutes()).padStart(2, '0')}`;
}

// ── Referrals ────────────────────────────────────────────────────────────────────────────────────────────────────────

const CODE_IN_TEXT = /\b(REF)[-\s]?([ABCDEFGHJKMNPQRSTUVWXYZ23456789]{5})\b/gi;
export function codesIn(text: string): string[] {
  return [...text.matchAll(CODE_IN_TEXT)].map((m) => `REF-${m[2]!.toUpperCase()}`);
}

export interface ReferralSources {
  /** Texts from Messages: a friend texting the code. */
  readonly rows: readonly { handle: string; fromMe: boolean; text: string; at: number }[];
  /** Invoices: the code in who it's billed to, or its note. */
  readonly invoices: readonly { billTo: string; note: string; issued: string; customer: { id: string; name: string; contact: string | null; email: string | null } | null }[];
  /** Who sent each handle, when Morf knows them. */
  readonly whoIs: (handle: string) => { key: string; name: string; firstJob: number | null } | null;
  /** A referrer's name by contact key, when Morf knows it. */
  readonly nameOf?: (key: string) => string | null;
}

/** Every code that turned up from someone new, credited to the customer it belongs to. Each friend counts once. */
export function withReferrals(state: GrowState, s: ReferralSources): GrowState {
  const owner = new Map(Object.entries(state.referralCodes).map(([key, code]) => [code, key]));
  const names = new Map(state.log.map((l) => [l.key, l.who]));
  const found: Referral[] = [];
  const seen = new Set(state.referrals.map((r) => `${r.code}|${r.friendKey}`));
  const credit = (code: string, friendKey: string, friend: string, at: number, from: Referral['from'], firstJob: number | null) => {
    const referrerKey = owner.get(code);
    if (!referrerKey || referrerKey === friendKey || seen.has(`${code}|${friendKey}`)) return;
    // Someone who was already a customer before this code went out isn't a new customer.
    const given = state.log.find((l) => l.key === referrerKey && l.code === code && l.ok)?.at ?? 0;
    if (firstJob !== null && firstJob < given) return;
    seen.add(`${code}|${friendKey}`);
    found.push({ code, referrerKey, referrer: s.nameOf?.(referrerKey) || names.get(referrerKey) || 'A customer', friendKey, friend, at, from, done: false });
  };
  for (const r of s.rows) {
    if (r.fromMe) continue;
    for (const code of codesIn(r.text)) {
      const who = s.whoIs(r.handle);
      credit(code, who?.key ?? `phone:${handleKey(r.handle) ?? r.handle}`, who?.name ?? r.handle, r.at, 'text', who?.firstJob ?? null);
    }
  }
  for (const inv of s.invoices) {
    for (const code of codesIn(`${inv.billTo} ${inv.note}`)) {
      const name = (inv.customer?.name || inv.billTo).replace(CODE_IN_TEXT, '').replace(/[()\-–,]+\s*$/, '').trim();
      const key = inv.customer?.id ? `client:${inv.customer.id}` : `name:${name.toLowerCase()}`;
      credit(code, key, name || 'A new customer', Date.parse(inv.issued) || Date.now(), 'invoice', null);
    }
  }
  return found.length ? { ...state, referrals: [...state.referrals, ...found] } : state;
}

/** "Rivera referred Okafor: give Rivera $25". */
export const referralLine = (r: Referral, giveCents: number): string => `${r.referrer} referred ${r.friend}: give ${r.referrer} ${dollars(giveCents)}`;

// ── Survey answers ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Replies that came in within two weeks of a survey, kept as answers. STOP isn't an answer. */
export function withAnswers(state: GrowState, rows: readonly { handle: string; fromMe: boolean; text: string; at: number }[], contacts: readonly PastCustomer[], channel: 'text' | 'email'): GrowState {
  const surveys = state.log.filter((l) => l.kind === 'survey' && l.ok);
  if (!surveys.length) return state;
  const have = new Set(state.answers.map((a) => `${a.key}|${a.at}`));
  const add: SurveyAnswer[] = [];
  for (const r of rows) {
    if (r.fromMe || isStop(r.text) || !r.text.trim()) continue;
    const k = handleKey(r.handle);
    const who = contacts.find((c) => (k?.includes('@') ? c.email === k : samePhone(c.phone, r.handle) || samePhone(c.chat?.split(';-;')[1], r.handle)));
    if (!who) continue;
    const asked = surveys.find((l) => l.key === who.key && r.at > l.at && r.at < l.at + 14 * DAY);
    if (!asked || have.has(`${who.key}|${r.at}`)) continue;
    have.add(`${who.key}|${r.at}`);
    add.push({ key: who.key, who: who.name, at: r.at, text: r.text.trim().slice(0, 1000), channel });
  }
  return add.length ? { ...state, answers: [...state.answers, ...add] } : state;
}
