import { useCallback, useEffect, useState } from 'react';

import { CHECKING_ACCESS, type AppAccess } from '../../shared/app-access';
import type { HubBridge } from '../../shared/hub-api';

/**
 * Whether the owner's pass may skip the wall in this window: only when main says so and `?gate=1` is not set, so the
 * owner can preview the real wall. Never decided from anything the renderer stores.
 */
export function ownerPassAllowed(mainSays: boolean, forceRealGate: boolean): boolean {
  return mainSays && !forceRealGate;
}

const previewGate = (): boolean => {
  try { return new URLSearchParams(window.location.search).get('gate') === '1'; } catch { return false; }
};

/** The owner previewing the real wall sees it; main stays open for them either way. */
const shown = (access: AppAccess): AppAccess =>
  access.ownerPass && !ownerPassAllowed(true, previewGate()) ? { ...access, state: 'wall', tier: null } : access;

/**
 * What main says this Morf may do (shared/app-access.ts). Starts closed, and stays closed on a bridge that cannot say,
 * so a surface never opens by mistake.
 */
export function useAppAccess(bridge: HubBridge): { access: AppAccess; recheck(): Promise<void> } {
  const [access, setAccess] = useState<AppAccess>(CHECKING_ACCESS);

  useEffect(() => {
    let live = true;
    const off = bridge.onAppAccessChanged?.((next) => { if (live) setAccess(shown(next)); });
    bridge.getAppAccess?.().then((next) => { if (live) setAccess(shown(next)); }, () => undefined);
    return () => { live = false; off?.(); };
  }, [bridge]);

  const recheck = useCallback(async () => {
    const next = await bridge.recheckAppAccess?.().catch(() => null);
    if (next) setAccess(shown(next));
  }, [bridge]);

  return { access, recheck };
}
