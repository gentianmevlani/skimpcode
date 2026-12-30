/**
 * Which kind of business the News and Videos cards are about (owner, 2026-11-12: "relevant articles of their actual
 * business as well as recommended youtube videos"). A sample's trade is known from the sample; the owner's own business
 * from the onboarding: the trade it read from his words (onboardingTrade), else the business_kind fact. The card
 * follows the board it is on
 * (use-board-scope.ts), so switching business switches both cards.
 */
import { useEffect, useState } from 'react';

import { SAMPLE_TRADES, tradeOfKind, type TradeId } from '../../../shared/home-feeds';
import { readFacts } from '../../data/business-facts';
import { useLocalStore, useStoreRevision } from '../../data/StoreProvider';
import { useBoardScope } from '../../desktop-canvas/use-board-scope';
import { onboardingTrade } from '../../onboarding/profile';

/** The sample a board scope belongs to (`demo:rosas-cocina`), or null for the owner's own business. */
export function sampleIdOfScope(scope: string): string | null {
  if (!scope.startsWith('demo:')) return null;
  const id = scope.slice('demo:'.length);
  return Object.prototype.hasOwnProperty.call(SAMPLE_TRADES, id) ? id : null;
}

/**
 * The trade of the business behind a scope: a sample's own; else the onboarding's trade; else what the business_kind fact
 * says the business is.
 */
export function tradeOf(scope: string, kind: { text: string; contractor: boolean } | null, onboarding: TradeId | null = null): TradeId {
  const sample = sampleIdOfScope(scope);
  if (sample) return SAMPLE_TRADES[sample]!;
  if (onboarding) return onboarding;
  return tradeOfKind(kind?.text ?? null, kind?.contractor ?? false);
}

export function useBusinessTrade(): TradeId {
  const scope = useBoardScope();
  const sample = sampleIdOfScope(scope);
  const store = useLocalStore();
  const revision = useStoreRevision();
  const [kind, setKind] = useState<{ text: string; contractor: boolean } | null>(null);
  useEffect(() => {
    if (sample || !store) return undefined;
    let live = true;
    readFacts(store).then(
      (facts) => { if (live) setKind(facts.business_kind?.value ?? null); },
      () => { if (live) setKind(null); }, // not known: a small business until it is
    );
    return () => { live = false; };
  }, [sample, store, revision]);
  return tradeOf(scope, sample ? null : kind, sample ? null : onboardingTrade());
}
