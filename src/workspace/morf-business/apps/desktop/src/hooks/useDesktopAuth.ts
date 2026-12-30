import { useEffect, useState } from 'react';

import type { DesktopAuthSnapshot } from '../../shared/desktop-auth-api';

/**
 * The Morf account sign-in (window.wholestackAuth), live. Null in the
 * browser preview, where there is no preload.
 */
export function useDesktopAuth(): DesktopAuthSnapshot | null {
  const api = typeof window === 'undefined' ? undefined : window.wholestackAuth;
  const [snap, setSnap] = useState<DesktopAuthSnapshot | null>(null);
  useEffect(() => {
    if (!api) return;
    let live = true;
    void api.getAccount().then((s) => {
      if (live) setSnap(s);
    });
    const off = api.onAuthChanged((s) => setSnap(s));
    return () => {
      live = false;
      off();
    };
  }, [api]);
  return snap;
}
