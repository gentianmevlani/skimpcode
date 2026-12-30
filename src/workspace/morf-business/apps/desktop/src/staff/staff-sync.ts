/**
 * The owner's Mac's half of staff access: it is where the records are, so it builds the staff board and sends it to
 * trymorf.com for the staff's devices, and it is where every staff tap is done.
 *
 *  - The board (readStaffBoard: no money, no customer phone numbers) goes up every STAFF_UPLOAD_EVERY_MS and soon after a
 *    write, only when it changed. Only the signed-in owner's own business: a sample or a guest never uploads.
 *  - Taps come down every STAFF_TAPS_EVERY_MS. Each is done only if the board as it is now still offers exactly that
 *    action (offeredAction, the second screen's rule), so a stale or forged tap does nothing; every tap taken is
 *    acknowledged, done or refused, so none comes back. Morf says who did what on the desktop.
 *
 * Runs on the first desktop only (DesktopCanvas mounts StaffSync there), the one window that holds the store.
 */
import { useEffect, useRef, useState } from 'react';

import type { TradeId } from '../../shared/home-feeds';
import type { StaffTap } from '../../shared/staff-api';
import { ymd } from '../answers/sample/plumbline';
import { isSampleStore } from '../answers/sample/mode';
import { useBusinessTrade } from '../components/home-widgets/use-business-trade';
import type { LocalStore } from '../data/local-store';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../data/StoreProvider';
import { useBoardScope } from '../desktop-canvas/use-board-scope';
import { businessName } from '../widget-runtime/shop';
import { ownerStaffClient, type OwnerStaffClient } from './staff-api-client';
import { applyStaffRecord, loadTicks, readStaffBoard, toggleTick, withPostedSchedule, type StaffAction, type StaffBoard, type StaffTask } from './staff-board';
import { STAFF_BOARD_CHANGED, staffUpload, type StaffUploadOutcome } from '../workspace/schedule/schedule-post';
import { offeredAction } from './staff-screen';

export const STAFF_UPLOAD_EVERY_MS = 60_000;
export const STAFF_AFTER_WRITE_MS = 4_000;
export const STAFF_TAPS_EVERY_MS = 15_000;
const FIRST_MS = 5_000;

type Store = Pick<LocalStore, 'query' | 'tenantId'>;
type Ticks = Pick<Storage, 'getItem' | 'setItem'> | null;

export interface StaffSyncContext {
  readonly store: Store;
  /** True for a sample business's store: nothing of it ever leaves the Mac. */
  readonly sample: boolean;
  readonly trade: TradeId;
  readonly scope: string;
  readonly storage: Ticks;
  readonly client: OwnerStaffClient;
  readonly businessName: string;
}

export type UploadOutcome = StaffUploadOutcome;

/** One upload turn: build the board, and send it when it differs from `lastSent` (its JSON). */
export async function uploadStaffBoard(ctx: StaffSyncContext, lastSent: string | null, now: Date = new Date()): Promise<{ outcome: UploadOutcome; sent: string | null }> {
  if (ctx.sample) return { outcome: 'sample', sent: lastSent };
  // The posted schedule rides on the board (workspace/schedule/schedule-post.ts): every person on staff sees it.
  const board = withPostedSchedule(await readStaffBoard(ctx.store, ctx.trade, now, loadTicks(ctx.storage, ctx.scope, ymd(now))), ctx.scope, now);
  const json = JSON.stringify({ businessName: ctx.businessName, board });
  if (json === lastSent) return { outcome: 'unchanged', sent: lastSent };
  const r = await ctx.client.putBoard({ businessName: ctx.businessName, board, builtAt: now.toISOString() });
  if (r.ok) return { outcome: 'sent', sent: json };
  return { outcome: r.reason === 'signed-out' ? 'signed-out' : 'failed', sent: lastSent };
}

export interface AppliedTap { readonly tap: StaffTap; readonly task: StaffTask; readonly action: StaffAction }

/** What Morf says on the desktop for a tap done: "Dana marked Bay 2 brake job ready". */
export function tapLine(done: AppliedTap): string {
  const who = done.tap.staffName || 'Someone';
  if (done.action.label === 'Undo') return `${who} took back ${done.task.title}.`;
  return `${who} marked ${done.task.title} ${done.action.label.toLowerCase()}.`;
}

/**
 * One taps turn: takes the taps waiting, does each the board still offers (re-reading the board after each one done, so
 * two taps on one task are checked against what the first did), and acknowledges all of them.
 */
export async function applyStaffTaps(ctx: StaffSyncContext, now: Date = new Date()): Promise<{ applied: AppliedTap[]; refused: StaffTap[] } | null> {
  if (ctx.sample) return null;
  const got = await ctx.client.taps();
  if (!got.ok || !got.value.length) return got.ok ? { applied: [], refused: [] } : null;
  const today = ymd(now);
  const read = (): Promise<StaffBoard> => readStaffBoard(ctx.store, ctx.trade, now, loadTicks(ctx.storage, ctx.scope, today));
  let board = await read();
  const applied: AppliedTap[] = [];
  const refused: StaffTap[] = [];
  for (const tap of got.value) {
    const action = offeredAction(board, tap.key, tap.actionKey);
    const task = board.sections.flatMap((s) => s.tasks).find((t) => t.key === tap.key);
    if (!action || !task) { refused.push(tap); continue; }
    try {
      if (action.type === 'tick') toggleTick(ctx.storage, ctx.scope, today, action.key);
      else if (!(await applyStaffRecord(ctx.store, action))) { refused.push(tap); continue; }
      applied.push({ tap, task, action });
      board = await read();
    } catch {
      refused.push(tap);
    }
  }
  // Every tap taken is acknowledged: one this Mac could not do now would only be refused again.
  await ctx.client.ack([...applied, ...refused].map((x) => ('tap' in x ? x.tap.id : x.id)));
  return { applied, refused };
}

function defaultStorage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

/** The owner's client over the Mac's bridge (main adds the token), or null outside the Mac app. */
export function bridgeClient(): OwnerStaffClient | null {
  const bridge = typeof window === 'undefined' ? undefined : window.morfStaff;
  return bridge ? ownerStaffClient((method, path, init) => bridge.request(method, path, init?.body)) : null;
}

/**
 * Keeps the staff's board on trymorf.com current and does the staff's taps, while `account` (the signed-in owner, null
 * for a guest) has their own business open. Draws nothing.
 */
export function useStaffSync({ account, onSay, client: given }: { account: string | null; onSay?: (line: string) => void; client?: OwnerStaffClient | null }): void {
  const store = useLocalStore();
  const revision = useStoreRevision();
  const refresh = useRefreshStore();
  const trade = useBusinessTrade();
  const scope = useBoardScope();
  // Made once: a new client every render would restart the turns.
  const [client] = useState(() => (given === undefined ? bridgeClient() : given));
  const latest = useRef({ onSay, refresh, trade, scope });
  latest.current = { onSay, refresh, trade, scope };
  const upload = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!store || !account || !client || isSampleStore(store as LocalStore)) { upload.current = null; return undefined; }
    let live = true;
    let lastSent: string | null = null;
    let uploading = false;
    let tapping = false;
    const storage = defaultStorage();
    const ctx = (): StaffSyncContext => ({
      store, sample: isSampleStore(store as LocalStore), trade: latest.current.trade, scope: latest.current.scope, storage, client,
      businessName: businessName() ?? 'Your business',
    });
    const sendBoard = async () => {
      if (!live || uploading) return;
      uploading = true;
      // Each send's outcome is kept for the Schedule's posted line (schedule-post.ts postedLine).
      let outcome: UploadOutcome = 'failed';
      try { const r = await uploadStaffBoard(ctx(), lastSent); lastSent = r.sent; outcome = r.outcome; } catch { /* the store closing under the turn; the next one tries again */ } finally { uploading = false; }
      if (live) staffUpload.set({ running: true, outcome, at: Date.now() });
    };
    const takeTaps = async () => {
      if (!live || tapping) return;
      tapping = true;
      try {
        const r = await applyStaffTaps(ctx());
        if (live && r?.applied.length) {
          latest.current.refresh();
          const line = r.applied.length === 1 ? tapLine(r.applied[0]!) : `${tapLine(r.applied[r.applied.length - 1]!)} (${r.applied.length} updates from your staff)`;
          latest.current.onSay?.(line);
          void sendBoard();
        }
      } catch { /* next turn */ } finally { tapping = false; }
    };
    upload.current = () => void sendBoard();
    staffUpload.set({ running: true, outcome: null, at: 0 });
    const first = setTimeout(() => { void sendBoard(); void takeTaps(); }, FIRST_MS);
    const every = setInterval(() => void sendBoard(), STAFF_UPLOAD_EVERY_MS);
    const taps = setInterval(() => void takeTaps(), STAFF_TAPS_EVERY_MS);
    return () => { live = false; upload.current = null; staffUpload.set({ running: false, outcome: null, at: 0 }); clearTimeout(first); clearInterval(every); clearInterval(taps); };
  }, [store, account, client]);

  // Soon after a write (the owner's, or a tap's): one upload, once the burst settles.
  useEffect(() => {
    if (revision === 0) return undefined;
    const t = setTimeout(() => upload.current?.(), STAFF_AFTER_WRITE_MS);
    return () => clearTimeout(t);
  }, [revision]);

  // A week posted or taken down in the Schedule maker: up soon, not at the next minute's turn.
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(t); t = setTimeout(() => upload.current?.(), 500); };
    window.addEventListener(STAFF_BOARD_CHANGED, soon);
    return () => { clearTimeout(t); window.removeEventListener(STAFF_BOARD_CHANGED, soon); };
  }, []);
}
