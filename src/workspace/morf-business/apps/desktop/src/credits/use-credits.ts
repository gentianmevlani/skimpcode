/** Morf with AI's credits in the page (window.morfCredits, electron/ai-credits-preload.ts). */
import { useEffect, useState } from 'react';

import type { AiCredits } from '../../shared/credits';

const bridge = () => (typeof window === 'undefined' ? undefined : window.morfCredits);

/** The credits now, kept current; null on any other plan, signed out, or outside the app (a browser, a test). */
export function useAiCredits(): AiCredits | null {
  const [credits, setCredits] = useState<AiCredits | null>(null);
  useEffect(() => {
    const b = bridge();
    if (!b) return undefined;
    let live = true;
    let heard = false;
    const off = b.onChange((next) => {
      heard = true;
      if (live) setCredits(next);
    });
    // A change heard while the first read was on its way is newer than that read.
    b.read().then((first) => { if (live && !heard) setCredits(first); }, () => undefined);
    return () => { live = false; off(); };
  }, []);
  return credits;
}

/**
 * Credits answers on Morf's AI have used since Morf opened (AiCredits.spent), or null outside Morf with AI. Read before
 * and after a piece of work, the difference is what that work used.
 */
export async function creditsSpentNow(): Promise<number | null> {
  try {
    const credits = await bridge()?.read();
    return credits ? credits.spent : null;
  } catch {
    return null;
  }
}

/** What a piece of work used, from two readings; undefined when it used none or the readings are not known. */
export function creditsBetween(before: number | null, after: number | null): number | undefined {
  return before !== null && after !== null && after > before ? after - before : undefined;
}
