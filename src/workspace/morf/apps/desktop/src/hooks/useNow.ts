// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useSettingsSnapshot } from '../settings/store';

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

export function usePrefersReducedMotion(): boolean {
  const os = useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION).matches,
    () => false,
  );
  // Settings → Appearance → Reduce motion overrides the OS unless it is on "System".
  const pref = useSettingsSnapshot().settings.appearance.motion;
  return pref === 'reduce' ? true : pref === 'full' ? false : os;
}

/**
 * The current time, re-read every `intervalMs` while `enabled`. Only components
 * that show a countdown use it, so the ticking re-render stays local to them.
 */
export function useNow(intervalMs: number, enabled = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return undefined;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, enabled]);
  return now;
}
