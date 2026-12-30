/** Identity shared by source readers and invoice policy; no adoption or data-reading side effects. */
import { createStore } from '../widget-runtime/registry';
import type { Store } from './records';
import type { BusinessDefinition } from '../business/schema';

export interface Business {
  readonly store: Store | null;
  /** Account, explicitly labeled demo, or business ledger scope; empty before initialization. */
  readonly scope: string;
  readonly demo: boolean;
}

export const business = createStore<Business>({ store: null, scope: '', demo: false });

export interface Businesses { readonly list: readonly BusinessDefinition[]; readonly activeId: string | null }
/** The existing registry singleton lives here so invoice policy never imports source adoption. */
export const businesses = createStore<Businesses>({ list: [], activeId: null });

export function currentUnmappedBusiness(): BusinessDefinition | null {
  const registry = businesses.get();
  const selected = registry.list.find(definition => definition.id === registry.activeId);
  const source = business.get();
  if (!selected || source.store !== null || source.scope !== `business:${selected.id}`
    || Object.values(selected.sources).some(value => value?.kind === 'store')) return null;
  return selected;
}
