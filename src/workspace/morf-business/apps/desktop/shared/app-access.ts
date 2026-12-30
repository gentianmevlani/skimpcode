/**
 * What this Morf may do right now (first-run paywall spec, 2026-11-08). Main decides it from the server's answer and
 * sends it to every window; renderers only draw it. Every string here reaches the customer.
 */

export type AccessState = 'checking' | 'open' | 'first-run' | 'wall' | 'signed-out' | 'unconfirmed';
/** Wire-compatible AI tier: `app` is BYO-key/legacy App; `app_ai` includes Morf's hosted frontier LLM. */
export type PlanTier = 'app' | 'app_ai';
/** Checkout plans openable on trymorf.com/pricing. */
export type CheckoutPlanId = PlanTier | 'solo' | 'business' | 'growth';
/** Normalized commercial plan name for feature gating across desktop and server. */
export type CommercialTier = 'discover' | 'solo' | 'business' | 'growth' | 'founder';

export interface TierCapabilities {
  readonly readOnlyDiagnostic: boolean;
  readonly textToPaid: boolean;
  readonly continuousMoneyFinder: boolean;
  readonly stripePaymentMatching: boolean;
  readonly roiLedger: boolean;
  readonly liveSite: boolean;
  readonly staffAccess: boolean;
  readonly businessConstitution: boolean;
  readonly timeWarp: boolean;
}

/** Deterministic capability map for Discover, Solo, Business, Growth, and legacy/founder accounts. */
export function capabilitiesForPlan(tierName: string | null | undefined, entitled: boolean, status?: string | null): TierCapabilities {
  if (!entitled) {
    return {
      readOnlyDiagnostic: true,
      textToPaid: false,
      continuousMoneyFinder: false,
      stripePaymentMatching: false,
      roiLedger: false,
      liveSite: false,
      staffAccess: false,
      businessConstitution: false,
      timeWarp: false,
    };
  }
  const normalized = (tierName ?? '').trim().toLowerCase();
  if (status === 'founder' || normalized === 'founder' || normalized === 'growth' || normalized === 'enterprise') {
    return {
      readOnlyDiagnostic: true,
      textToPaid: true,
      continuousMoneyFinder: true,
      stripePaymentMatching: true,
      roiLedger: true,
      liveSite: true,
      staffAccess: true,
      businessConstitution: true,
      timeWarp: true,
    };
  }
  if (normalized === 'business' || normalized === 'run') {
    return {
      readOnlyDiagnostic: true,
      textToPaid: true,
      continuousMoneyFinder: true,
      stripePaymentMatching: true,
      roiLedger: true,
      liveSite: true,
      staffAccess: false,
      businessConstitution: false,
      timeWarp: false,
    };
  }
  // Solo, legacy App, legacy Build, or unknown entitled legacy plan
  return {
    readOnlyDiagnostic: true,
    textToPaid: true,
    continuousMoneyFinder: false,
    stripePaymentMatching: false,
    roiLedger: false,
    liveSite: false,
    staffAccess: false,
    businessConstitution: false,
    timeWarp: false,
  };
}

export interface AppAccess {
  readonly state: AccessState;
  readonly tier: PlanTier | null;
  readonly ownerPass: boolean;
  readonly firstRunDone: boolean;
  /** Whether a local BYO AI configuration is available on this Mac. */
  readonly hasPlan: boolean;
  /** The walkthrough's one build: not started, running, or finished. */
  readonly build: 'none' | 'started' | 'done';
  /** When the free days after the first run end, or ended. Absent for an account that has none (paid, or trial off). */
  readonly trialEndsAt?: string | null;
  /** Commercial tier label reported by the server (e.g., Solo, Business, Growth, Founder). */
  readonly tierName?: string | null;
}

/** `build`: the walkthrough build started (marks the first run done on the server). `finish`: the wall may show. */
export type FirstRunMark = 'build' | 'finish';

export const PAYWALL_CODE = 'PAYWALL';

export const ACCESS_WORDS: Readonly<Record<Exclude<AccessState, 'open'>, string>> = Object.freeze({
  checking: 'SkimpCode is checking your plan.',
  'first-run': 'Finish setting up on your desktop first.',
  wall: 'Choose a SkimpCode plan to keep going.',
  'signed-out': 'Sign in to SkimpCode to keep going.',
  unconfirmed: 'SkimpCode could not confirm your plan. Connect to the internet and try again.',
});

/** Word for word the server's AI_NEEDS_AI_PLAN message (apps/site/lib/ai/limits.ts). */
export const APP_TIER_NO_PLAN = 'SkimpCode runs on your Claude or ChatGPT plan. Sign in to it in Agents, or choose SkimpCode with AI.';

/** What every surface starts from before main answers: closed. */
export const CHECKING_ACCESS: AppAccess = Object.freeze({
  state: 'checking', tier: null, ownerPass: false, firstRunDone: false, hasPlan: false, build: 'none',
});

/** Whole free days left, rounded up, while Morf is open on them; null on a paid plan, at the wall, or with none. */
export function trialDaysLeft(access: AppAccess, now: Date = new Date()): number | null {
  if (access.state !== 'open' || !access.trialEndsAt) return null;
  const left = new Date(access.trialEndsAt).getTime() - now.getTime();
  return left > 0 ? Math.ceil(left / (24 * 60 * 60 * 1000)) : null;
}

/** The walkthrough runs live: a plan is signed in, or the account paid for Morf with AI (or has the owner pass). */
export function liveAi(access: AppAccess): boolean {
  return access.ownerPass || access.hasPlan || (access.state === 'open' && access.tier === 'app_ai');
}
