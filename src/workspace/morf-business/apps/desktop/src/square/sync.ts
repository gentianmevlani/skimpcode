/**
 * Square in the desktop (shared/square.ts): connect through Composio, pull through main, write into the owner's store
 * (apply.ts). One sync at a time per store; a sample business's store is never written. What it says to the owner is one
 * plain line, the way the Slack composer says a missing connection.
 */
import type { LocalStore } from '../data/local-store';
import { isSampleStore } from '../answers/sample/mode';
import { CONNECT_SQUARE, NEEDS_COMPOSIO, type SquareBridge, type SquareState } from '../../shared/square';
import { createStore } from '../widget-runtime/registry';
import { applySquareBatch, readSquareSync, type SquareSyncState } from './apply';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export const squareBridge = (): SquareBridge | null => (typeof window !== 'undefined' && window.morfSquare ? window.morfSquare : null);

export interface SquareView {
  /** What main last said about the connection; null until asked. */
  readonly state: SquareState | null;
  readonly connecting: boolean;
  readonly syncing: boolean;
  /** The open store's last sync, if it has one. */
  readonly last: SquareSyncState | null;
  /** The last thing said about Square, in one line. */
  readonly said: string | null;
}

export const square = createStore<SquareView>({ state: null, connecting: false, syncing: false, last: null, said: null });

/** Ask main how the Square connection stands. */
export async function checkSquare(bridge: SquareBridge | null = squareBridge()): Promise<SquareState | null> {
  if (!bridge) return null;
  try {
    const s = await bridge.status();
    square.set((v) => ({ ...v, state: s.state, said: s.state === 'unavailable' ? s.message ?? v.said : v.said }));
    return s.state;
  } catch {
    square.set((v) => ({ ...v, state: 'unavailable' }));
    return 'unavailable';
  }
}

/** What the open store holds from Square, read again (after an account switch, or on mount). */
export async function loadSquareState(store: Store | null): Promise<SquareSyncState | null> {
  if (!store || isSampleStore(store as LocalStore)) { square.set((v) => ({ ...v, last: null })); return null; }
  const last = await readSquareSync(store).catch(() => null);
  square.set((v) => ({ ...v, last }));
  return last;
}

export interface SyncOutcome { readonly ok: boolean; readonly say: string; readonly state?: SquareSyncState }

const running = new WeakMap<object, Promise<SyncOutcome>>();
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * Pulls what changed in Square since this store's last sync (everything from the last 120 days on the first) and
 * writes it in. A second call while one runs joins it.
 */
export function syncSquare(store: Store | null, bridge: SquareBridge | null = squareBridge()): Promise<SyncOutcome> {
  const refuse = (say: string): Promise<SyncOutcome> => { square.set((v) => ({ ...v, said: say })); return Promise.resolve({ ok: false, say }); };
  if (!store) return refuse('Your business data is still opening. Try Sync now again in a moment.');
  if (isSampleStore(store as LocalStore)) return refuse('Square brings in your own sales, not the sample business. Switch to your own data first.');
  if (!bridge) return refuse(CONNECT_SQUARE);
  const going = running.get(store);
  if (going) return going;
  const run = (async (): Promise<SyncOutcome> => {
    square.set((v) => ({ ...v, syncing: true }));
    try {
      const before = await readSquareSync(store);
      const pulled = await bridge.pull({ since: before?.cursor ?? null, merchant: before?.merchant ?? null });
      if (!pulled.ok) {
        const say = pulled.reason === 'not-connected' ? CONNECT_SQUARE : pulled.reason === 'needs-key' ? NEEDS_COMPOSIO : pulled.message;
        const lost: SquareState | null = pulled.reason === 'not-connected' || pulled.reason === 'needs-key' || pulled.reason === 'signed-out' ? pulled.reason : null;
        square.set((v) => ({ ...v, said: say, state: lost ?? v.state }));
        return { ok: false, say };
      }
      const b = pulled.batch;
      const state = await applySquareBatch(store, b);
      const say = b.full
        ? `Square is in: ${plural(state.counts.orders, 'sale')}, ${plural(state.counts.items, 'item')} and ${plural(state.counts.customers, 'customer')}.`
        : b.orders.length || b.returns.length ? `Square synced: ${plural(b.orders.length, 'sale')} new or changed${b.returns.length ? `, ${plural(b.returns.length, 'refund')}` : ''}.` : 'Square synced. Nothing new since last time.';
      square.set((v) => ({ ...v, state: 'connected', last: state, said: say }));
      return { ok: true, say, state };
    } catch (error) {
      const say = error instanceof Error && /closed/i.test(error.message) ? 'Square sync stopped: the business store closed.' : "Square sync didn't finish. Nothing is lost; try Sync now again.";
      square.set((v) => ({ ...v, said: say }));
      return { ok: false, say };
    } finally {
      square.set((v) => ({ ...v, syncing: false }));
      running.delete(store);
    }
  })();
  running.set(store, run);
  return run;
}

/** Connect Square (Composio's sign-in in the browser), then bring its sales in. */
export async function connectSquare(store: Store | null, bridge: SquareBridge | null = squareBridge()): Promise<SyncOutcome> {
  if (!bridge) return { ok: false, say: CONNECT_SQUARE };
  square.set((v) => ({ ...v, connecting: true, said: 'Finish signing in to Square in your browser. SkimpCode only asks to read.' }));
  try {
    const r = await bridge.connect();
    if (!r.ok) {
      square.set((v) => ({ ...v, state: r.state, said: r.message }));
      return { ok: false, say: r.message };
    }
    square.set((v) => ({ ...v, state: 'connected', said: 'Square is connected. Bringing your sales in…' }));
  } catch {
    const say = "Square sign-in didn't finish. Try Connect again.";
    square.set((v) => ({ ...v, said: say }));
    return { ok: false, say };
  } finally {
    square.set((v) => ({ ...v, connecting: false }));
  }
  return syncSquare(store, bridge);
}

/** Tests only. */
export function resetSquare(): void {
  square.set({ state: null, connecting: false, syncing: false, last: null, said: null });
}
