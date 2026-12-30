/**
 * Mounts the local store once for the app and hands the surfaces a ViewFetcher.
 * Opening PGlite + provisioning the schema is async (~1s cold); the provider
 * paints immediately in `provisioning` so the window never blocks, then flips to
 * `ready` (fetcher available) or `error`. The opener is injectable for tests.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import type { ViewFetcher } from '../../../../packages/widgets/src/index';

import type { LocalStore } from './local-store';
import { createLocalViewFetcher } from './local-view-fetcher';

/** Lazy so PGlite and the plan stay out of the first paint — tests inject their own opener. */
const defaultOpen = async (): Promise<LocalStore> => {
  const { loadBundledPlan, openStoreFromPlan } = await import('./store-plan');
  return openStoreFromPlan(await loadBundledPlan());
};

export type StoreStatus = 'provisioning' | 'ready' | 'error';

/** What a surface says when the store will not open; it must not keep saying loading. */
export const STORE_FAILED = 'Couldn’t open your business data on this Mac.';

interface StoreContextValue {
  status: StoreStatus;
  fetcher: ViewFetcher | null;
  store: LocalStore | null;
  /** Bumped after a write so mounted views re-read (the change appears). */
  revision: number;
  /** Bump the revision (after a successful write). */
  refresh: () => void;
}

const StoreContext = createContext<StoreContextValue>({ status: 'provisioning', fetcher: null, store: null, revision: 0, refresh: () => undefined });

export function StoreProvider({
  children,
  open = defaultOpen,
}: {
  children: ReactNode;
  /** Injectable for tests; defaults to the real local PGlite store. */
  open?: () => Promise<LocalStore>;
}) {
  const [status, setStatus] = useState<StoreStatus>('provisioning');
  const [fetcher, setFetcher] = useState<ViewFetcher | null>(null);
  const [store, setStore] = useState<LocalStore | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);

  useEffect(() => {
    let live = true;
    let opened: LocalStore | null = null;
    // A different opener is a different store (the sample business, another account): nothing of the last one may be
    // read while this one opens, or after it fails to.
    setStatus('provisioning');
    setFetcher(null);
    setStore(null);
    open()
      .then((s) => {
        if (!live) {
          void s.close();
          return;
        }
        opened = s;
        setStore(s);
        setFetcher(() => createLocalViewFetcher(s));
        setStatus('ready');
      })
      .catch(() => {
        if (live) setStatus('error');
      });
    return () => {
      live = false;
      if (opened) void opened.close();
    };
  }, [open]);

  return <StoreContext.Provider value={{ status, fetcher, store, revision, refresh }}>{children}</StoreContext.Provider>;
}

/**
 * A store someone else already opened and keeps (Morf on iPhone holds its own copy of the business), handed to the
 * surfaces that read through useLocalStore. Read only from here: it is never opened, refreshed or closed by this.
 */
export function HeldStore({ store, revision = 0, children }: { store: LocalStore; revision?: number; children: ReactNode }) {
  const value = useMemo<StoreContextValue>(() => ({ status: 'ready', fetcher: null, store, revision, refresh: () => undefined }), [store, revision]);
  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStoreStatus(): StoreStatus {
  return useContext(StoreContext).status;
}

/** The live ViewFetcher, or null while the store is still provisioning. */
export function useViewFetcher(): ViewFetcher | null {
  return useContext(StoreContext).fetcher;
}

/** The open local store, for the write path. Null while provisioning. */
export function useLocalStore(): LocalStore | null {
  return useContext(StoreContext).store;
}

/** Incremented after a write; pass as a key to force views to re-read. */
export function useStoreRevision(): number {
  return useContext(StoreContext).revision;
}

/** Re-read the store by bumping the revision (call after a successful write). */
export function useRefreshStore(): () => void {
  return useContext(StoreContext).refresh;
}
