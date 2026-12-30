/**
 * QuickBooks, Shopify and Stripe in the desktop (shared/connected-apps.ts), the way src/square/sync.ts runs Square:
 * connect (Composio's sign-in, or the Stripe key already in Connections), pull through main, write into the owner's
 * store with the same apply step. One sync at a time per store and app; a sample business's store is never written.
 */
import type { LocalStore } from '../data/local-store';
import { isSampleStore } from '../answers/sample/mode';
import { CONNECTED_SOURCES, CONNECTED_SPECS, connectFirst, needsComposio, SHOPIFY_OWN_APP, signInFirst, STRIPE_KEY_NEEDED, type ConnectedBridge, type ConnectedSource, type ConnectedState } from '../../shared/connected-apps';
import { createStore } from '../widget-runtime/registry';
import { applyConnectedBatch, readConnectedSync, type SquareSyncState } from '../square/apply';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export const connectedBridge = (): ConnectedBridge | null => (typeof window !== 'undefined' && window.morfConnected ? window.morfConnected : null);

export interface ConnectedView {
  readonly state: ConnectedState | null;
  readonly connecting: boolean;
  readonly syncing: boolean;
  readonly last: SquareSyncState | null;
  readonly said: string | null;
}
const EMPTY: ConnectedView = { state: null, connecting: false, syncing: false, last: null, said: null };
export const connected = createStore<Readonly<Record<ConnectedSource, ConnectedView>>>(
  Object.fromEntries(CONNECTED_SOURCES.map((s) => [s, EMPTY])) as Record<ConnectedSource, ConnectedView>,
);
const patch = (source: ConnectedSource, f: (v: ConnectedView) => ConnectedView) => connected.set((all) => ({ ...all, [source]: f(all[source]) }));

const missing = (source: ConnectedSource, state: ConnectedState): string =>
  state === 'needs-key' ? (source === 'stripe' ? STRIPE_KEY_NEEDED : needsComposio(CONNECTED_SPECS[source].name)) : state === 'needs-app' ? SHOPIFY_OWN_APP
    : state === 'signed-out' ? signInFirst(CONNECTED_SPECS[source].name) : connectFirst(CONNECTED_SPECS[source].name);

export async function checkConnected(source: ConnectedSource, bridge: ConnectedBridge | null = connectedBridge()): Promise<ConnectedState | null> {
  if (!bridge) return null;
  try {
    const s = await bridge.status(source);
    patch(source, (v) => ({ ...v, state: s.state, said: s.state === 'unavailable' ? s.message ?? v.said : v.said }));
    return s.state;
  } catch {
    patch(source, (v) => ({ ...v, state: 'unavailable' }));
    return 'unavailable';
  }
}

export async function loadConnectedState(source: ConnectedSource, store: Store | null): Promise<SquareSyncState | null> {
  if (!store || isSampleStore(store as LocalStore)) { patch(source, (v) => ({ ...v, last: null })); return null; }
  const last = await readConnectedSync(store, source).catch(() => null);
  patch(source, (v) => ({ ...v, last }));
  return last;
}

export interface ConnectedOutcome { readonly ok: boolean; readonly say: string; readonly state?: SquareSyncState }

const running = new Map<string, Promise<ConnectedOutcome>>();
const storeKeys = new WeakMap<object, string>();
let nextKey = 0;
const keyOf = (store: object, source: ConnectedSource) => { let k = storeKeys.get(store); if (!k) { k = String(nextKey++); storeKeys.set(store, k); } return `${k}:${source}`; };
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Pulls what changed since this store's last sync of `source` (the last 120 days on the first) and writes it in. */
export function syncConnected(source: ConnectedSource, store: Store | null, bridge: ConnectedBridge | null = connectedBridge()): Promise<ConnectedOutcome> {
  const name = CONNECTED_SPECS[source].name;
  const refuse = (say: string): Promise<ConnectedOutcome> => { patch(source, (v) => ({ ...v, said: say })); return Promise.resolve({ ok: false, say }); };
  if (!store) return refuse('Your business data is still opening. Try Sync now again in a moment.');
  if (isSampleStore(store as LocalStore)) return refuse(`${name} brings in your own sales, not the sample business. Switch to your own data first.`);
  if (!bridge) return refuse(connectFirst(name));
  const key = keyOf(store, source);
  const going = running.get(key);
  if (going) return going;
  const run = (async (): Promise<ConnectedOutcome> => {
    patch(source, (v) => ({ ...v, syncing: true }));
    try {
      const before = await readConnectedSync(store, source);
      const pulled = await bridge.pull(source, { since: before?.cursor ?? null, merchant: before?.merchant ?? null });
      if (!pulled.ok) {
        const lost = pulled.reason === 'not-connected' || pulled.reason === 'needs-key' || pulled.reason === 'needs-app' || pulled.reason === 'signed-out' ? pulled.reason : null;
        const say = lost ? missing(source, lost) : pulled.message;
        patch(source, (v) => ({ ...v, said: say, state: lost ?? v.state }));
        return { ok: false, say };
      }
      const b = pulled.batch;
      const state = await applyConnectedBatch(store, source, b);
      const noun = source === 'quickbooks' ? 'invoice or receipt' : source === 'stripe' ? 'payment' : 'order';
      const nouns = source === 'quickbooks' ? 'invoices and receipts' : `${noun}s`;
      const say = b.full
        ? `${name} is in: ${plural(b.orders.length, noun, nouns)}, ${plural(b.clients.length, 'customer')}${b.products.length ? ` and ${plural(b.products.length, 'item')}` : ''}.`
        : b.orders.length || b.returns.length ? `${name} synced: ${plural(b.orders.length, noun, nouns)} new or changed${b.returns.length ? `, ${plural(b.returns.length, 'refund')}` : ''}.` : `${name} synced. Nothing new since last time.`;
      patch(source, (v) => ({ ...v, state: 'connected', last: state, said: say }));
      return { ok: true, say, state };
    } catch (error) {
      const say = error instanceof Error && /closed/i.test(error.message) ? `${name} sync stopped: the business store closed.` : `${name} sync didn't finish. Nothing is lost; try Sync now again.`;
      patch(source, (v) => ({ ...v, said: say }));
      return { ok: false, say };
    } finally {
      patch(source, (v) => ({ ...v, syncing: false }));
      running.delete(key);
    }
  })();
  running.set(key, run);
  return run;
}

/** Connect (sign in through Composio in the browser; Stripe only checks its saved key), then bring the sales in. */
export async function connectConnected(source: ConnectedSource, store: Store | null, bridge: ConnectedBridge | null = connectedBridge()): Promise<ConnectedOutcome> {
  const name = CONNECTED_SPECS[source].name;
  if (!bridge) return { ok: false, say: connectFirst(name) };
  patch(source, (v) => ({ ...v, connecting: true, said: source === 'stripe' ? null : `Finish signing in to ${name} in your browser. SkimpCode only asks to read.` }));
  try {
    const r = await bridge.connect(source);
    if (!r.ok) { patch(source, (v) => ({ ...v, state: r.state, said: r.message })); return { ok: false, say: r.message }; }
    patch(source, (v) => ({ ...v, state: 'connected', said: `${name} is connected. Bringing your sales in…` }));
  } catch {
    const say = `${name} sign-in didn't finish. Try Connect again.`;
    patch(source, (v) => ({ ...v, said: say }));
    return { ok: false, say };
  } finally {
    patch(source, (v) => ({ ...v, connecting: false }));
  }
  return syncConnected(source, store, bridge);
}

/** Tests only. */
export function resetConnected(): void {
  connected.set(Object.fromEntries(CONNECTED_SOURCES.map((s) => [s, EMPTY])) as Record<ConnectedSource, ConnectedView>);
  running.clear();
}
