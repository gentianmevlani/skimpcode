/**
 * Credits on Morf with AI (owner, 2026-11-15): the plan's $6 a month of Morf's frontier LLM is shown as 10,000 credits,
 * and a usage bar under every answer says what it used and what is left. The gateway counts them (apps/site
 * lib/ai/credits.ts); main reads them from the plan answer and from each answer's headers (electron/ai-credits.ts) and
 * the page shows them (src/credits/UsageBar.tsx). Plans on the owner's own Claude or ChatGPT have none.
 */

export const AI_CREDITS_CHANNELS = {
  /** The credits now, or null when this account is not on Morf with AI (or they are not known yet). */
  read: 'ai-credits:read',
  /** main → page: the credits changed (an answer spent some, or the plan was read again). Payload: AiCredits | null. */
  changed: 'ai-credits:changed',
} as const;

/** One credit is $0.0006 of model cost, 600 micro-dollars (apps/site lib/ai/credits.ts). */
export const MICRO_USD_PER_CREDIT = 600;

/** Morf with AI's credits this month, as the page shows them. */
export interface AiCredits {
  /** Of this month's included credits, how many are used. */
  readonly creditsUsed: number;
  /** 10,000 on the plan. */
  readonly creditsIncluded: number;
  /** Credits from packs still to spend. */
  readonly creditsExtra: number;
  /** When the month's credits come back, `YYYY-MM-DD`, or null when not known. */
  readonly resetsAt: string | null;
  /** What the last answer on Morf's AI used, or null before one. */
  readonly lastCall: number | null;
  /**
   * Credits answers on Morf's AI have used since Morf opened. Two readings taken around a piece of work (an answer Morf
   * worked out in several turns) differ by what that work used.
   */
  readonly spent: number;
}

export interface AiCreditsBridge {
  read(): Promise<AiCredits | null>;
  onChange(listener: (credits: AiCredits | null) => void): () => void;
}

declare global {
  interface Window { morfCredits?: AiCreditsBridge }
}

/** Everything still to spend: what is left of the month's, then the extra. */
export function creditsLeft(c: Pick<AiCredits, 'creditsUsed' | 'creditsIncluded' | 'creditsExtra'>): number {
  return Math.max(0, c.creditsIncluded - c.creditsUsed) + c.creditsExtra;
}

/** "8,333". */
export function creditCount(n: number): string {
  return Math.max(0, Math.round(n)).toLocaleString('en-US');
}

/** "1 credit", "140 credits". */
export function creditsWord(n: number): string {
  return `${creditCount(n)} ${Math.round(n) === 1 ? 'credit' : 'credits'}`;
}

/**
 * A pack's credits: half its price is AI, counted down so it never shows more than it adds (apps/site
 * lib/billing/credit-packs.ts). $10 → 8,333.
 */
export function packCredits(usd: number): number {
  return Math.floor(((usd / 2) * 1_000_000) / MICRO_USD_PER_CREDIT);
}

/** The headers the gateway answers with (apps/site lib/ai/credits.ts CREDIT_HEADERS). */
export const CREDIT_HEADERS = {
  used: 'x-morf-credits-used',
  left: 'x-morf-credits-left',
  included: 'x-morf-credits-included',
  extra: 'x-morf-credits-extra',
  resets: 'x-morf-credits-resets',
} as const;

/** One answer's credits, and the plan's after it. */
export interface CallCredits {
  readonly used: number;
  readonly creditsUsed: number;
  readonly creditsIncluded: number;
  readonly creditsExtra: number;
  readonly resetsAt: string | null;
}

const MAX = 1_000_000_000;
const whole = (raw: unknown): number | null => {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 0 && raw <= MAX ? raw : null;
  if (typeof raw !== 'string' || !/^\d{1,10}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n <= MAX ? n : null;
};
const day = (raw: unknown): string | null => (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.trim()) ? raw.trim() : null);

/** An answer's credits from its headers; null when the answer did not spend credits (another plan, a look, the free model). */
export function creditsFromHeaders(headers: Pick<Headers, 'get'>): CallCredits | null {
  const used = whole(headers.get(CREDIT_HEADERS.used));
  const left = whole(headers.get(CREDIT_HEADERS.left));
  const included = whole(headers.get(CREDIT_HEADERS.included));
  const extra = whole(headers.get(CREDIT_HEADERS.extra));
  if (used === null || left === null || included === null || extra === null || extra > left) return null;
  const monthLeft = Math.min(included, left - extra);
  return { used, creditsUsed: included - monthLeft, creditsIncluded: included, creditsExtra: extra, resetsAt: day(headers.get(CREDIT_HEADERS.resets)) };
}

/** The plan answer's `credits` (GET /api/desktop/me), or null when it has none or it is not well formed. */
export function creditsFromPlan(raw: unknown): Pick<AiCredits, 'creditsUsed' | 'creditsIncluded' | 'creditsExtra' | 'resetsAt'> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  // JSON numbers only: a header is text, a plan answer is not.
  const count = (v: unknown) => (typeof v === 'number' ? whole(v) : null);
  const creditsUsed = count(r.creditsUsed);
  const creditsIncluded = count(r.creditsIncluded);
  const creditsExtra = count(r.creditsExtra);
  if (creditsUsed === null || creditsIncluded === null || creditsExtra === null) return null;
  return { creditsUsed: Math.min(creditsUsed, creditsIncluded), creditsIncluded, creditsExtra, resetsAt: day(r.resetsAt) };
}

/**
 * The bar's words: "Used 140 credits · 9,860 of 10,000 left this month", with the extra after it when there is any,
 * or without "Used" when no one answer is meant (Settings).
 */
export function usageLine(c: Pick<AiCredits, 'creditsUsed' | 'creditsIncluded' | 'creditsExtra'>, used?: number | null): string {
  const monthLeft = Math.max(0, c.creditsIncluded - c.creditsUsed);
  const parts = [
    ...(typeof used === 'number' && used > 0 ? [`Used ${creditsWord(used)}`] : []),
    `${creditCount(monthLeft)} of ${creditCount(c.creditsIncluded)} left this month`,
    ...(c.creditsExtra > 0 ? [`${creditCount(c.creditsExtra)} extra`] : []),
  ];
  return parts.join(' · ');
}
