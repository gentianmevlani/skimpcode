import { useSyncExternalStore } from 'react';
import { businesses, currentBusinessHost, ledgerScopeOf } from '../business/businesses';
import { business, type Business } from '../plumbline/source';
import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';

export interface NativeFinanceScope {
  nativeAllowed: boolean;
  legacyScope: string | null;
  state: 'ready' | 'unmapped' | 'unavailable';
}

/** Identity only: never infer a canonical customer, tenant or cash fact from a label or short id. */
export function nativeFinanceScope(
  store: LocalStore | null,
  host: ReturnType<typeof currentBusinessHost>,
  source: Business,
  expectedBusinessScope: string,
): NativeFinanceScope {
  if (!store || host.store !== store || host.demo || !host.scope.startsWith('account:') || host.scope.length === 'account:'.length
    || source.scope !== expectedBusinessScope || !expectedBusinessScope) return { nativeAllowed: false, legacyScope: null, state: 'unavailable' };
  if (source.store === store && !source.demo && source.scope === host.scope) return { nativeAllowed: true, legacyScope: source.scope, state: 'ready' };
  if (source.store === null && source.scope.startsWith('business:')) return { nativeAllowed: false, legacyScope: source.scope, state: 'unmapped' };
  return { nativeAllowed: false, legacyScope: null, state: 'unavailable' };
}

export function useNativeFinanceScope(store: LocalStore | null): NativeFinanceScope {
  const source = useSyncExternalStore(business.subscribe, business.get, business.get);
  const registry = useSyncExternalStore(businesses.subscribe, businesses.get, businesses.get);
  const host = currentBusinessHost();
  const selected = registry.list.find(definition => definition.id === registry.activeId) ?? null;
  return nativeFinanceScope(store, host, source, selected ? ledgerScopeOf(selected) : registry.activeId === null ? host.scope : '');
}

export function nativeFinanceContextCurrent(store: LocalStore, source: Business): boolean {
  const registry = businesses.get();
  const host = currentBusinessHost();
  const selected = registry.list.find(definition => definition.id === registry.activeId) ?? null;
  return business.get() === source
    && nativeFinanceScope(store, host, source, selected ? ledgerScopeOf(selected) : registry.activeId === null ? host.scope : '').nativeAllowed;
}

export const BUSINESS_STORE_REQUIRED = 'Account-backed records are not bound to this business. Use its scoped local tools and invoice ledger.';

/** A prompt may still use Mac tools; only this captured store's SQL is gated. */
export function businessStoreLease(original: LocalStore | null, source: Business) {
  const current = (): boolean => {
    if (!original || business.get() !== source || source.store !== original) return false;
    const host = currentBusinessHost();
    return source.demo
      ? source.scope.startsWith('demo:') && host.store === original && host.demo && host.scope === source.scope
      : nativeFinanceContextCurrent(original, source);
  };
  const assertCurrent = (): void => { if (!current()) throw new Error(BUSINESS_STORE_REQUIRED); };
  if (!original) return { store: null, current, assertCurrent };
  const transact = original.transaction;
  const schemaHealth = original.schemaHealth;
  const transaction = async <T,>(perform: (tx: Pick<LocalStore, 'query' | 'tenantId'>) => Promise<T>): Promise<T> => {
    assertCurrent();
    if (!transact) throw new Error('Scoped business SQL requires an atomic store. No query was run.');
    return transact(async tx => {
      assertCurrent();
      const guarded: Pick<LocalStore, 'query' | 'tenantId'> = {
        tenantId: original.tenantId,
        async query<R>(sql: string, params?: unknown[]): Promise<R[]> {
          assertCurrent(); const result = await tx.query<R>(sql, params); assertCurrent(); return result;
        },
      };
      const result = await perform(guarded);
      // This check is inside the real transaction: a switch rolls back mutations.
      assertCurrent();
      return result;
    });
  };
  const store: LocalStore = {
    ...original,
    query: <T,>(sql: string, params?: unknown[]) => transaction(tx => tx.query<T>(sql, params)),
    transaction,
    schemaHealth: schemaHealth ? async () => { assertCurrent(); const result = await schemaHealth(); assertCurrent(); return result; } : undefined,
    close: async () => { throw new Error('The store provider owns this store lifetime.'); },
  };
  return { store, current, assertCurrent };
}

/** An authorization response arriving after a business switch cannot authorize a stale control's write. */
export function financeScopeAuthorizer(store: LocalStore, authorize: WriteAuthorizer): WriteAuthorizer {
  const source = business.get();
  const host = currentBusinessHost();
  const current = () => {
    return currentBusinessHost().scope === host.scope && nativeFinanceContextCurrent(store, source);
  };
  const denied = { allowed: false, reason: 'Business changed. Open Invoices or Money again for the current business.' };
  return async (delta, context) => {
    if (!current()) return denied;
    const result = await authorize(delta, context);
    return current() ? result : denied;
  };
}
