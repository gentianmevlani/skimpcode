/**
 * Morf's business workspace inside SkimpCode, with no Morf account. It runs as one fixed local account, so the records
 * live in this Mac's own database (IndexedDB through PGlite) and never leave it. Only what My Business needs is
 * provided; every other Morf service is absent, which Morf's code already treats as "not available".
 */
import type { AuthState, HubBridge } from './apps/desktop/shared/hub-api';
import type { WriteAuthorizer } from './apps/desktop/src/data/local-writer';
import type { LocalStore } from './apps/desktop/src/data/store-plan';

/** The one local account: a scope name, not a person. */
export const LOCAL_ACCOUNT = 'skimpcode-local';
const SIGNED_IN = { status: 'signed-in', user: { id: LOCAL_ACCOUNT } } as unknown as AuthState;
const OPEN = { state: 'open', tier: 'founder', ownerPass: false } as const;

export const localBridge = {
  getAuthState: async () => SIGNED_IN,
  onAuthChanged: () => () => undefined,
  getAppAccess: async () => OPEN,
  onAppAccessChanged: () => () => undefined,
  recheckAppAccess: async () => OPEN,
} as unknown as HubBridge;

/**
 * Writes the owner already confirmed in the workspace ("Yes, do it") go through, for this local account only.
 * ponytail: a fixed allow for the local tenant; route through SkimpCode's Authority rules when My Business gets shared data.
 */
export const localAuthorizer: WriteAuthorizer = async (_delta, ctx) =>
  ctx.tenantId ? { allowed: true } : { allowed: false, reason: 'No business is open.' };

/**
 * The store opens once per window and stays open: closing Morf's shared database engine and opening it again in the
 * same window never finishes, and the page unmounts whenever the owner goes to another page or tab.
 */
const stores = new Map<string, Promise<LocalStore>>();
export const openKeptStore = (account: string): Promise<LocalStore> => {
  let open = stores.get(account);
  if (!open) {
    open = import('./apps/desktop/src/data/store-plan').then((m) => m.openBusinessStore(account)).then((store) => ({ ...store, close: async () => undefined }));
    // A store that failed to open is tried again next time.
    open.catch(() => stores.delete(account));
    stores.set(account, open);
  }
  return open;
};
