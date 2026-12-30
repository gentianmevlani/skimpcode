/**
 * The owner's businesses and the one open now (owner, 2026-11-11: "A user can manage more than one business. Switching
 * between them must not mix customers, messages, invoices, account defaults, or pending actions"). Each business is a
 * validated definition with its own record set (records.ts) and its own invoice ledger (`business:<id>`); its workspaces
 * are views of those records, never copies.
 *
 * Plumbline's field-service business reads the account's own store, which the desktop opens: `setHost` hands it here, and
 * the open business decides what the invoice and Plumbline capabilities read (plumbline/source.ts `setBusiness`). Only one
 * business may read that store, so two never share its customers.
 */
import { ledger, setBusiness as setSource } from '../plumbline/source';
import type { Store } from '../plumbline/records';
import { createStore } from '../widget-runtime/registry';
import { businesses } from '../plumbline/business-context';
export { businesses, type Businesses } from '../plumbline/business-context';
import { METRIC_IDS } from './metrics';
import { EMPTY_RECORDS, loadRecords, saveRecords, type BusinessRecords } from './records';
import { migrateDefinition, validateDefinition, type BusinessDefinition } from './schema';

export const BUSINESSES_KEY = 'morf.businesses.v1';

/** The open business's records. Every change goes through `commit`, which keeps them and tells the cards. */
export const records = createStore<BusinessRecords>(EMPTY_RECORDS);

/** What the desktop opened for this account: its store, the ledger scope it uses, and whether it is the DEMO sample. */
interface Host { readonly store: Store | null; readonly scope: string; readonly demo: boolean }
let host: Host = { store: null, scope: '', demo: false };

/** Financial surfaces can compare identities without exposing mutable host state. */
export const currentBusinessHost = (): Readonly<Host> => Object.freeze({ ...host });

const usesStore = (def: BusinessDefinition): boolean => Object.values(def.sources).some((s) => s?.kind === 'store');

export const active = (): BusinessDefinition | null => {
  const { list, activeId } = businesses.get();
  return list.find((b) => b.id === activeId) ?? null;
};
export const ledgerScopeOf = (def: BusinessDefinition | null): string => (!def || usesStore(def) ? host.scope : `business:${def.id}`);

function persist(): void {
  const s = ledger.storage();
  try { s?.setItem(BUSINESSES_KEY, JSON.stringify(businesses.get())); } catch { /* kept for this session */ }
}

/** Reads the owner's businesses, bringing older definitions up to date and leaving out any that no longer validate. */
export function loadBusinesses(): { dropped: number } {
  const s = ledger.storage();
  let raw: unknown = null;
  try { raw = JSON.parse(s?.getItem(BUSINESSES_KEY) ?? 'null'); } catch { raw = null; }
  const r = raw && typeof raw === 'object' ? (raw as { list?: unknown; activeId?: unknown }) : {};
  const list: BusinessDefinition[] = [];
  let dropped = 0;
  for (const d of Array.isArray(r.list) ? r.list : []) {
    const checked = validateDefinition(migrateDefinition(d), METRIC_IDS);
    if (checked.ok && !list.some((x) => x.id === checked.value.id)) list.push(checked.value); else dropped++;
  }
  const activeId = typeof r.activeId === 'string' && list.some((b) => b.id === r.activeId) ? r.activeId : list[0]?.id ?? null;
  businesses.set({ list, activeId });
  records.set(activeId ? loadRecords(s, activeId) : EMPTY_RECORDS);
  void sync();
  return { dropped };
}

/** Points the invoice and Plumbline capabilities at the open business: the account's store, or this business's own ledger. */
function sync(): Promise<void> {
  const def = active();
  if (!def || usesStore(def)) return setSource(host);
  return setSource({ store: null, scope: ledgerScopeOf(def), demo: records.get().demo !== null });
}

/** The desktop's call: this account's store is open (or the DEMO sample's). */
export function setHost(next: Host): Promise<void> {
  host = next;
  return sync();
}

export type Added = { ok: true; def: BusinessDefinition } | { ok: false; say: string };

/** Adds a business (validated again here) and opens it. Its records start as given: empty, or a labeled DEMO set. */
export function addBusiness(raw: unknown, start: BusinessRecords = EMPTY_RECORDS): Added {
  const checked = validateDefinition(migrateDefinition(raw), METRIC_IDS);
  if (!checked.ok) return { ok: false, say: checked.problems.join(' ') };
  let def = checked.value;
  const { list } = businesses.get();
  if (usesStore(def) && list.some(usesStore)) return { ok: false, say: 'Your business store is already used by another business here; one business reads it.' };
  let id = def.id;
  for (let n = 2; list.some((b) => b.id === id); n++) id = `${def.id}-${n}`;
  def = { ...def, id };
  saveRecords(ledger.storage(), id, start);
  businesses.set({ list: [...list, def], activeId: id });
  records.set(start);
  persist();
  void sync();
  return { ok: true, def };
}

/** Opens another business. What the last one had in hand (its records, its directory, its selected job) is let go. */
export function switchTo(id: string): boolean {
  const { list, activeId } = businesses.get();
  if (!list.some((b) => b.id === id)) return false;
  if (activeId === id) return true;
  businesses.set({ list, activeId: id });
  records.set(loadRecords(ledger.storage(), id));
  persist();
  void sync();
  return true;
}

/**
 * Changes the open business's definition (terms, capabilities, policies) through the validator. Records are untouched:
 * renaming a booking "appointment" or turning products on keeps every record and every piece of work in progress.
 */
export function updateDefinition(id: string, change: (d: BusinessDefinition) => unknown): Added {
  const { list, activeId } = businesses.get();
  const current = list.find((b) => b.id === id);
  if (!current) return { ok: false, say: 'That business is not here.' };
  const checked = validateDefinition(change(current), METRIC_IDS);
  if (!checked.ok) return { ok: false, say: checked.problems.join(' ') };
  if (checked.value.id !== id) return { ok: false, say: "A business's id doesn't change." };
  businesses.set({ list: list.map((b) => (b.id === id ? checked.value : b)), activeId });
  persist();
  return { ok: true, def: checked.value };
}

/**
 * Keeps a change to the open business's records. `forId` is the business the change was worked out for: if another one
 * was opened meanwhile, the change is dropped rather than written into the wrong business.
 */
export function commit(forId: string, next: BusinessRecords): boolean {
  if (businesses.get().activeId !== forId) return false;
  if (!saveRecords(ledger.storage(), forId, next)) return false;
  records.set(next);
  return true;
}
