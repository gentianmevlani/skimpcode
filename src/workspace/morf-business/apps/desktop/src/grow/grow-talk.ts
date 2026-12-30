/**
 * Talking to Morf about Grow (owner rule: the owner talks, Morf morphs into the tool; no settings walls). What the
 * owner says is read here into one ask, and done to the saved campaigns in one pure step that also gives Morf's one
 * plain sentence back.
 */
import {
  CAMPAIGN_KINDS, dollars, HAPPY_ONLY_REFUSAL, offerWords, pauseAll, safeLink, withCampaign,
  type CampaignKind, type GrowState, type Offer,
} from './grow-model';

export type GrowAsk =
  | { readonly do: 'refuse'; readonly say: string }
  | { readonly do: 'campaign'; readonly kind: CampaignKind; readonly windowMonths?: number; readonly questions?: readonly string[]; readonly giveCents?: number; readonly getCents?: number; readonly offer?: Offer; readonly lapsedDays?: number }
  | { readonly do: 'link'; readonly link: string }
  | { readonly do: 'auto'; readonly on: boolean; readonly kind: CampaignKind | null }
  | { readonly do: 'stop'; readonly kind: CampaignKind }
  | { readonly do: 'pause' }
  | { readonly do: 'resume' }
  | { readonly do: 'who'; readonly kind: CampaignKind }
  | { readonly do: 'count'; readonly what: 'referrals' | 'reviews' | 'answers' | 'sent'; readonly days: number }
  | { readonly do: 'open' };

const norm = (w: string): string => w.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim()
  .replace(/^(?:(?:hey |hi |ok |okay )?morf[,: ]+)?(?:please |can you |could you )?/, '');

const KIND_WORDS: readonly [CampaignKind, RegExp][] = [
  ['review', /\b(?:for|a|leave|leaving|write|writing|more|google|yelp|online|our|my) reviews?\b|\breviews\b|\breview (?:requests?|links?|pages?)\b/],
  ['survey', /\bsurveys?\b|\bfeedback\b/],
  ['referral', /\breferr(?:al|als|ers?|ed|ing)\b|\brefer\b/],
  ['coupon', /\bcoupons?\b|\bwin[- ]?back\b/],
];
const kindIn = (n: string): CampaignKind | null => KIND_WORDS.find(([, re]) => re.test(n))?.[0] ?? null;

const NUM_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const num = (s: string): number => NUM_WORDS[s] ?? Number(s);

/** "6 months", "a year", "90 days" → days. */
function spanDays(n: string): number | null {
  const m = /\b(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (day|week|month|year)s?\b/.exec(n);
  if (!m) return null;
  const k = num(m[1]!);
  return Math.round(k * { day: 1, week: 7, month: 30.4, year: 365 }[m[2] as 'day' | 'week' | 'month' | 'year']);
}
const money = (s: string | undefined): number | null => (s ? Math.round(Number(s.replace(/,/g, '')) * 100) : null);

/** What the owner asked of Grow, or null when it isn't about Grow. */
export function readGrowTalk(words: string): GrowAsk | null {
  const n = norm(words);
  if (!n) return null;

  // Never selective: asking only the happy ones is refused, whatever the wording.
  if (/\b(?:only|just|but only)\b.*\b(?:happy|satisfied|pleased|good|great|positive|5[- ]?star|five[- ]?star|loyal|best|nice|liked us|love us)\b.*\b(?:customers?|clients?|people|ones|reviews?)\b/.test(n)
    || /\b(?:happy|satisfied|positive|5[- ]?star|five[- ]?star) (?:customers?|clients?|people|ones) only\b/.test(n)
    || /\b(?:filter|screen|skip|leave out|exclude|don't ask|do not ask)\b.*\b(?:unhappy|angry|bad|negative|complain\w*|low[- ]?rat\w*|1[- ]?star|one[- ]?star|upset)\b/.test(n)
    || /\b(?:gate|gating)\b.*\breviews?\b/.test(n)) {
    return { do: 'refuse', say: HAPPY_ONLY_REFUSAL };
  }

  const url = /https:\/\/\S+/.exec(words)?.[0];
  if (url && (/\breviews?\b|\bgoogle\b|\byelp\b/.test(n) || /g\.page\/|google\.[a-z.]+\/|yelp\.[a-z.]+\//i.test(url))) {
    const link = safeLink(url);
    if (link) return { do: 'link', link };
  }

  if (/^(?:pause|stop|hold) (?:everything|all|it all|all (?:of )?(?:the )?(?:grow|campaigns?|messages|texts|asks))\b/.test(n) || /\bpause all\b/.test(n)) return { do: 'pause' };
  if (/^(?:resume|unpause|restart|start again|carry on)\b/.test(n) && (/\b(?:grow|campaigns?|everything|all|it)\b/.test(n) || n.split(' ').length <= 2)) return { do: 'resume' };

  const kind = kindIn(n);

  // Questions about what went out.
  if (/^(?:who|which customers?|which people)\b.*\b(?:got|get|received|was sent|were sent|have i asked|did (?:you|we|i) (?:ask|send|text))\b/.test(n) && kind) return { do: 'who', kind };
  if (/^how many\b/.test(n)) {
    const days = /\btoday\b/.test(n) ? 1 : /\bthis week\b/.test(n) ? 7 : /\bthis year\b/.test(n) ? 365 : 30;
    if (/\breferr/.test(n)) return { do: 'count', what: 'referrals', days };
    if (/\bsurvey|\banswers?\b|\breplies\b/.test(n)) return { do: 'count', what: 'answers', days };
    if (/\breview/.test(n)) return { do: 'count', what: 'reviews', days };
    if (/\b(?:grow|messages|texts|asks)\b.*\bsent\b|\bsent\b.*\b(?:grow|today)\b/.test(n)) return { do: 'count', what: 'sent', days };
  }

  // Turning things on and off.
  if (/\b(?:automatic(?:ally)?|on autopilot|by (?:it|your)self|on (?:its|it's) own|keep (?:doing|sending) (?:it|them)|every time)\b/.test(n)
    && /\b(?:do|send|run|keep|make|turn on|set|ask|switch on|go)\b/.test(n) && !/\b(?:don't|do not|stop|turn off|no longer|never)\b/.test(n)
    // Without a campaign named, only a short "do it automatically", never another tool's ("send invoices automatically").
    && (kind !== null || (n.split(' ').length <= 6 && !/\b(?:invoices?|bills?|schedules?|shifts?|payroll|pay|reminders?|routines?|tasks?|backups?|updates?)\b/.test(n)))) {
    return { do: 'auto', on: true, kind };
  }
  if (/\b(?:stop|turn off|switch off|end|cancel|no more|kill|pause)\b/.test(n) && kind) {
    if (/\bautomatic/.test(n)) return { do: 'auto', on: false, kind };
    return { do: 'stop', kind };
  }

  // Setting a campaign up.
  if (kind === 'review' && /\b(?:ask|send|text|email|request|get|collect|want)\b/.test(n) && !/\bhow many\b/.test(n)) {
    const months = /\blast year\b|\bpast year\b|\bthis year\b/.test(n) ? 12 : (() => { const d = spanDays(n); return d ? Math.max(1, Math.round(d / 30.4)) : undefined; })();
    return { do: 'campaign', kind: 'review', ...(months ? { windowMonths: months } : {}) };
  }
  if (kind === 'survey' && /\b(?:send|ask|run|do|start|make|text|email)\b/.test(n)) {
    const asked = /\basking (?:them |customers |people )?(.+)$/.exec(n)?.[1]?.trim();
    const raw = asked ? asked.replace(/^(?:if|whether)\s+/, '').replace(/[?.!]+$/, '') : '';
    const q = /^how (?:we|i) did$/.test(raw) ? 'how did we do' : /^how (?:we|i) (?:are )?doing$/.test(raw) ? 'how are we doing' : raw;
    return { do: 'campaign', kind: 'survey', ...(q ? { questions: [q.charAt(0).toUpperCase() + q.slice(1) + '?'] } : {}) };
  }
  if (kind === 'referral' || (/\breferr|\brefer\b/.test(n))) {
    const amounts = [...n.matchAll(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/g)].map((m) => money(m[1]));
    if (/\b(?:give|offer|pay|start|set up|run|bonus|program)\b/.test(n)) {
      return { do: 'campaign', kind: 'referral', ...(amounts[0] ? { giveCents: amounts[0] } : {}), ...(amounts[1] ?? amounts[0] ? { getCents: (amounts[1] ?? amounts[0])! } : {}) };
    }
  }
  const lapsed = /\b(?:haven't seen|have not seen|not seen|haven't been|stopped coming|lapsed|lost|inactive|didn't come back|haven't come back|haven't had)\b/.test(n);
  if (kind === 'coupon' || (lapsed && /\b(?:offer|give|send|coupon|%|\$|off)\b/.test(n))) {
    const pct = /(\d{1,2})\s?(?:%|percent)/.exec(n);
    const amt = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s*off\b|\$\s?(\d[\d,]*(?:\.\d{1,2})?)/.exec(n);
    const offer: Offer | undefined = pct ? { kind: 'percent', value: Number(pct[1]) } : amt ? { kind: 'amount', value: money(amt[1] ?? amt[2])! } : undefined;
    const days = lapsed ? spanDays(n) : null;
    return { do: 'campaign', kind: 'coupon', ...(offer ? { offer } : {}), ...(days ? { lapsedDays: days } : {}) };
  }
  if (/^(?:open |show )?(?:grow|my campaigns|reviews and referrals)$/.test(n)) return { do: 'open' };
  return null;
}

export const claimsGrowTalk = (words: string): boolean => readGrowTalk(words) !== null;

const NAMES: Readonly<Record<CampaignKind, string>> = { review: 'review requests', survey: 'the survey', referral: 'referrals', coupon: 'the coupons' };
const within = (t: number, now: number, days: number): boolean => t > now - days * 86_400_000;

/**
 * Does the ask to the saved Grow, and says what happened in one sentence. `focus` is the campaign showing, for "do it
 * automatically". Turning automatic on starts a campaign's first send, so the owner has seen the queue: the panel shows
 * it first.
 */
export function applyGrowTalk(state: GrowState, ask: GrowAsk, now: number, focus: CampaignKind | null): { state: GrowState; say: string; focus: CampaignKind | null } {
  switch (ask.do) {
    case 'refuse': return { state, say: ask.say, focus };
    case 'open': return { state, say: 'Here are your campaigns.', focus };
    case 'pause': return { state: pauseAll(state, true), say: 'Paused, and nothing goes out until you say go.', focus };
    case 'resume': return { state: pauseAll(state, false), say: 'Back on. I send within your limits.', focus };
    case 'link': {
      const next = withCampaign(state, 'review', { link: ask.link, on: true });
      return { state: next, say: 'Got your review link, and here is who I would ask.', focus: 'review' };
    }
    case 'campaign': {
      const { kind } = ask;
      const change = {
        on: true,
        ...(ask.windowMonths ? { windowMonths: ask.windowMonths } : {}),
        ...(ask.questions ? { questions: ask.questions } : {}),
        ...(ask.giveCents !== undefined ? { giveCents: ask.giveCents } : {}),
        ...(ask.getCents !== undefined ? { getCents: ask.getCents } : {}),
        ...(ask.offer ? { offer: ask.offer } : {}),
        ...(ask.lapsedDays ? { lapsedDays: ask.lapsedDays } : {}),
      };
      const next = withCampaign(state, kind, change);
      const c = next.campaigns[kind];
      const say = kind === 'review' ? (c.link ? 'Here is everyone I would ask for a review.' : 'Paste your Google or Yelp review link and I will ask everyone.')
        : kind === 'survey' ? 'Here is the survey and who gets it.'
          : kind === 'referral' ? `Referrers get ${dollars(c.giveCents)} and their friends get ${dollars(c.getCents)} off, and here is who I would tell.`
            : `Here is who gets ${offerWords(c.offer)}: customers you haven't seen in ${Math.round(c.lapsedDays / 30.4)} months.`;
      return { state: next, say, focus: kind };
    }
    case 'auto': {
      const kind = ask.kind ?? focus ?? CAMPAIGN_KINDS.find((k) => state.campaigns[k].on) ?? null;
      if (!kind) return { state, say: 'Tell me which campaign first, like reviews or referrals.', focus };
      if (!ask.on) return { state: withCampaign(state, kind, { auto: false }), say: `${cap(NAMES[kind])} stop going out by themselves.`, focus: kind };
      const next = withCampaign(state, kind, { on: true, auto: true, startedAt: state.campaigns[kind].startedAt ?? now });
      return { state: next, say: `I'll send ${NAMES[kind]} by myself, within your limits.`, focus: kind };
    }
    case 'stop': return { state: withCampaign(state, ask.kind, { on: false, auto: false }), say: `${cap(NAMES[ask.kind])} are off.`, focus: ask.kind };
    case 'who': {
      const got = state.log.filter((l) => l.kind === ask.kind && l.ok);
      const names = [...new Set(got.map((l) => l.who))];
      const what = ask.kind === 'review' ? 'a review request' : ask.kind === 'survey' ? 'the survey' : ask.kind === 'referral' ? 'a referral code' : 'a coupon';
      const say = !names.length ? `Nobody has gotten ${what} yet.`
        : names.length <= 3 ? `${list(names)} got ${what}.` : `${names.length} customers got ${what}, most recently ${list(names.slice(-2))}.`;
      return { state, say, focus: ask.kind };
    }
    case 'count': {
      const period = ask.days === 1 ? 'today' : ask.days === 7 ? 'this week' : ask.days === 365 ? 'this year' : 'this month';
      if (ask.what === 'referrals') {
        const n = state.referrals.filter((r) => within(r.at, now, ask.days)).length;
        return { state, say: `${n} ${n === 1 ? 'referral' : 'referrals'} ${period}.`, focus: 'referral' };
      }
      if (ask.what === 'answers') {
        const n = state.answers.filter((a) => within(a.at, now, ask.days)).length;
        return { state, say: `${n} survey ${n === 1 ? 'answer' : 'answers'} ${period}.`, focus: 'survey' };
      }
      const kind = ask.what === 'reviews' ? 'review' : null;
      const n = state.log.filter((l) => l.ok && (!kind || l.kind === kind) && within(l.at, now, ask.days)).length;
      return { state, say: kind ? `I asked ${n} ${n === 1 ? 'customer' : 'customers'} for a review ${period}.` : `${n} sent ${period}.`, focus };
    }
  }
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const list = (names: readonly string[]): string => (names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);
