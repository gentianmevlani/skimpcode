import { isTradeId, type TradeId } from '../../shared/home-feeds';
import type { SampleBusiness } from '../answers/sample/mode';
import { cleanInterests } from '../lib/desktop-interests';
import type { BusinessType, KeepTrack } from './business-answer';

/** What the owner told Morf during onboarding, kept on this Mac for the app to start from. */
export const PROFILE_KEY = 'wholestack.zeta.onboarding.profile';

export interface OnboardingProfile {
  /** What the owner asked to be called (the name page): shown in the greeting on Home. */
  readonly name?: string;
  /** What the owner said they are into (INTERESTS ids): decides the cards the first desktop starts with. */
  readonly interests?: readonly string[];
  /** The look the owner picked (FIRST_LOOKS id): applied to Home when the interview finishes. */
  readonly look?: string;
  /** What the owner calls their business (the name page). */
  readonly businessName?: string;
  /** Tools the owner said they use (ToolsPanel ids), connected or not. */
  readonly tools?: readonly string[];
  /** What the owner said the business is, in their words ("I run a taco truck in Austin"; the about page). */
  readonly about?: string;
  /** The first question's answer: starting a business, or already running one (new-business.ts). */
  readonly stage?: 'new' | 'running';
  /** What Morf read from it (business-answer.ts): the type picks the look, the sample and the first questions. */
  readonly businessType?: BusinessType;
  readonly city?: string | null;
  /** The News and Videos trade (shared/home-feeds.ts), read by onboardingTrade(). */
  readonly trade?: TradeId;
  /** How they keep track today (the track page). */
  readonly tracks?: readonly KeepTrack[];
  /** Just the owner, or a team, and how many people (the team page, 2026-11-14). */
  readonly team?: 'solo' | 'team';
  readonly teamSize?: number;
  /** The look kept for the business: a SAMPLE_LOOKS id (lib/business-look.ts), proposed for the type. */
  readonly businessLook?: string;
  /** Where the numbers come from: a sample of their type, their own empty desktop, Square once it is connected, their spreadsheet, or a connected app. */
  readonly numbers?: 'sample' | 'empty' | 'square' | 'spreadsheet' | 'connect';
  /** The sample opened when `numbers` is 'sample'. */
  readonly sample?: SampleBusiness;
  /** The first question, asked on the desktop when the owner lands there. */
  readonly firstAsk?: string;
  /** The AI Morf runs on (owner, 2026-11-15): the owner's own ChatGPT or Claude plan, or Morf's own (the plan wall after the onboarding). */
  readonly ai?: 'plan' | 'morf';
  /** The accounts signed in to on the onboarding (AccountsPanel ids), and whether the owner said None, starting fresh. */
  readonly accounts?: readonly string[];
  readonly fresh?: boolean;
  /** How many files the owner brought in on the onboarding (LearnPanel). */
  readonly files?: number;
  /** The first screen asked for when nothing was signed in to or brought in (StarterPanel). */
  readonly starter?: { readonly first: string; readonly does: string };
  readonly business?: {
    /** Runs a business today, or is starting one. */
    readonly stage: 'running' | 'starting';
    /** A web-interview family id (src/studio/catalog.ts) and, once picked, one of its subcategory ids. */
    readonly family: string | null;
    readonly kind: string | null;
  };
}

export function readProfile(): OnboardingProfile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? (parsed as OnboardingProfile) : {};
  } catch {
    return {};
  }
}

export function saveProfile(patch: Partial<OnboardingProfile>): void {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify({ ...readProfile(), ...patch }));
  } catch {
    /* storage full or off: the answers just are not remembered */
  }
}

/** The interests saved in `store`, for the board's first arrangement; none when nothing was asked. */
export function savedInterests(store: Pick<Storage, 'getItem'> | null): string[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(PROFILE_KEY) ?? 'null');
    return parsed && typeof parsed === 'object' ? cleanInterests((parsed as { interests?: unknown }).interests) : [];
  } catch {
    return [];
  }
}

/**
 * The trade of the owner's own business, from the onboarding: the hook the News and Videos cards read for an owner's
 * business (a sample has its own, SAMPLE_TRADES in shared/home-feeds.ts). Null when the owner never said.
 */
export function onboardingTrade(store: Pick<Storage, 'getItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): TradeId | null {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(PROFILE_KEY) ?? 'null');
    const trade = parsed && typeof parsed === 'object' ? (parsed as { trade?: unknown }).trade : undefined;
    return isTradeId(trade) ? trade : null;
  } catch {
    return null;
  }
}
