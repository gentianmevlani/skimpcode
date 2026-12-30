/**
 * Which business Morf is working in: the store its records are read from, the ledger its invoices are kept in, and
 * whether it is the DEMO business (owner, 2026-11-11: "If sample data is needed, an explicitly labeled DEMO
 * workspace/data set separate from live data"). The desktop sets it when the account's store (or the sample's) opens; the
 * Plumbline capabilities and the invoice capability read it. Switching business clears what was read for the last one,
 * so nothing from one business is shown in another.
 */
import { createStore } from '../widget-runtime/registry';
import { readDirectory, type Directory } from './records';
import { business, type Business } from './business-context';
export { business, type Business } from './business-context';

export const DEMO_SCOPE = 'demo:plumbline';

/** Every job and customer of the business in hand, by name. Empty until read. */
export const directory = createStore<Directory>({ jobs: [], customers: [] });

/** The job Morf and the owner are on: the job card used last, so "prepare an invoice for this job" knows which. */
export const selectedJob = createStore<string | null>(null);

/** Where invoices are kept; tests put a Storage of their own here. */
export const ledger: { storage: () => Storage | null } = {
  storage: () => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } },
};
/** The clock invoices are dated by; tests pin it. */
export const clock: { now: () => Date } = { now: () => new Date() };

const listeners = new Set<() => void>();
/** Called when the business changes, so the capabilities forget what they read for the last one. */
export const onBusinessChange = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn); };

let reading = 0;
/** The desktop's one call: this business is open now. Resolves once its directory is read. */
export async function setBusiness(next: Business): Promise<void> {
  const before = business.get();
  if (before.store === next.store && before.scope === next.scope && before.demo === next.demo) return;
  business.set(next);
  directory.set({ jobs: [], customers: [] });
  selectedJob.set(null);
  for (const fn of [...listeners]) fn();
  const mine = ++reading;
  if (!next.store) return;
  try {
    const dir = await readDirectory(next.store);
    if (mine === reading) directory.set(dir);
  } catch { /* names are not known: the owner opens jobs from the list instead */ }
}

export const scope = (): string => business.get().scope;

/**
 * Resolves true once the business open is the DEMO sample (or not, with `demo` false) and its records can be read, false
 * if that has not happened within `ms`. For an ask that switches to the sample first: it runs on the sample's records,
 * never on the store that was open a moment before.
 */
export function whenOpen(demo: boolean, ms = 15_000): Promise<boolean> {
  const ready = () => { const b = business.get(); return b.demo === demo && b.store !== null; };
  if (ready()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const off = business.subscribe(() => { if (ready()) { off(); clearTimeout(timer); resolve(true); } });
    const timer = setTimeout(() => { off(); resolve(false); }, ms);
  });
}
