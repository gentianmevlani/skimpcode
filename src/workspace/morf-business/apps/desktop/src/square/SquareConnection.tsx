/**
 * Square in Connected apps: an app that runs through Composio (like Slack), so it needs the Composio key first. Connect
 * opens Square's sign-in (Composio's hosted page) in the browser, waits for it, and brings the sales in. Once connected
 * the row says when it last synced and offers Sync now. Nothing is shown where there is no app bridge (a browser, a test).
 *
 * `useSquareAutoSync` keeps a store that already holds Square current: on open, and every half hour while Morf runs,
 * it reads only what changed. It never connects anything by itself and never touches a sample business.
 */
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';

import { isSampleStore } from '../answers/sample/mode';
import { ServiceGlyph, serviceColor } from '../components/ServiceMark';
import { SignInCodeLine } from '../components/SignInGate';
import { openConnections } from '../connections/manager';
import { useLocalStore, useRefreshStore } from '../data/StoreProvider';
import { useDesktopAuth } from '../hooks/useDesktopAuth';
import { freshness, NEEDS_COMPOSIO, SIGN_IN_FOR_SQUARE } from '../../shared/square';
import { checkSquare, connectSquare, loadSquareState, square, squareBridge, syncSquare } from './sync';
import { saidForRow, THROUGH_MORF } from '../connected/row-words';

const useSquare = () => useSyncExternalStore(square.subscribe, square.get, square.get);

/** How stale a store's Square data may get before Morf reads what changed. */
export const AUTO_SYNC_MS = 30 * 60_000;

/** Re-renders every half minute, so "synced 2 min ago" stays true. */
export function useMinuteClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setNow(new Date()), 30_000); return () => clearInterval(id); }, []);
  return now;
}

export function useSquareAutoSync(): void {
  const store = useLocalStore();
  const refresh = useRefreshStore();
  useEffect(() => {
    if (!store || isSampleStore(store) || !squareBridge()) return;
    let live = true;
    const tick = async () => {
      const last = await loadSquareState(store);
      // Only a store that already holds Square is kept current: connecting is always the owner's own step.
      if (!live || !last || Date.now() - Date.parse(last.syncedAt) < AUTO_SYNC_MS) return;
      const r = await syncSquare(store);
      if (live && r.ok) refresh();
    };
    void tick();
    const id = setInterval(() => void tick(), AUTO_SYNC_MS);
    return () => { live = false; clearInterval(id); };
  }, [store, refresh]);
}

export function SquareRow(): ReactElement | null {
  const store = useLocalStore();
  const refresh = useRefreshStore();
  const view = useSquare();
  const now = useMinuteClock();
  const bridge = squareBridge();
  // Without a Composio key, Square goes through Morf: signing in or out of Morf changes what Connect can do.
  const morfAccount = useDesktopAuth()?.status;
  /** Sign in was pressed on this row: its code line shows while the browser waits. */
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!bridge) return undefined;
    const recheck = () => { void checkSquare(bridge); };
    recheck();
    window.addEventListener('my-business:keys-updated', recheck);
    return () => window.removeEventListener('my-business:keys-updated', recheck);
  }, [bridge, morfAccount]);
  useEffect(() => { void loadSquareState(store); }, [store]);
  if (!bridge) return null;

  const sample = store ? isSampleStore(store) : false;
  const busy = view.connecting || view.syncing;
  const state = view.connecting ? 'connecting' : view.state === 'connected' ? 'connected' : view.state === 'unavailable' ? 'failed' : view.state === null ? 'connecting' : 'available';
  const pill = view.connecting ? 'Connecting' : view.state === 'connected' ? 'Connected' : view.state === 'needs-key' ? 'Needs Composio' : view.state === 'signed-out' ? 'Sign in to SkimpCode' : view.state === 'unavailable' ? "Couldn't check" : view.state === null ? 'Checking' : 'Not connected';
  const line = view.state === 'connected'
    ? view.syncing ? 'Read only · syncing…' : view.last ? `Read only · ${freshness(view.last.syncedAt, now)}` : 'Read only · not synced yet'
    : THROUGH_MORF;
  const said = saidForRow(view.said, view.state === 'not-connected');
  const run = (p: Promise<{ ok: boolean }>) => void p.then((r) => { if (r.ok) refresh(); });

  return (
    <li className="morf-conn__row" data-service="square" data-state={state}>
      <div className="morf-conn__main">
        <span className="morf-conn__tile" data-service-logo="square" style={{ width: 32, height: 32, background: serviceColor('square') }} aria-hidden="true">
          <ServiceGlyph id="square" size={17} />
        </span>
        <div className="morf-conn__who">
          <span className="morf-conn__name">Square <span className={`morf-conn__pill morf-conn__pill--${state}`}>{pill}</span></span>
          <span className="morf-conn__account">{line}</span>
          {view.state === 'needs-key' ? <span className="morf-conn__detail">{NEEDS_COMPOSIO}</span> : null}
          {view.state === 'signed-out' && view.said !== SIGN_IN_FOR_SQUARE ? <span className="morf-conn__detail">{SIGN_IN_FOR_SQUARE}</span> : null}
          {sample && (view.state === 'connected' || view.state === 'not-connected') ? <span className="morf-conn__detail">The sample business is open: Square syncs into your own data.</span> : null}
          {said ? <span className="morf-conn__detail" role="status">{said}</span> : null}
          {/* Sign in was pressed on this row: the browser asks for a code only this Mac knows. */}
          {asked && view.state === 'signed-out' ? <SignInCodeLine className="morf-conn__detail" /> : null}
        </div>
        <div className="morf-conn__actions">
          {view.state === 'needs-key' ? <button type="button" onClick={() => openConnections('composio')}>Connect Composio</button> : null}
          {view.state === 'signed-out' && typeof window !== 'undefined' && window.wholestackAuth ? <button type="button" aria-label="Sign in to SkimpCode" onClick={() => { setAsked(true); void window.wholestackAuth?.signIn().catch(() => undefined); }}>Sign in</button> : null}
          {view.state === 'not-connected' ? <button type="button" aria-label="Connect Square" disabled={busy || sample} onClick={() => run(connectSquare(store))}>Connect</button> : null}
          {view.state === 'unavailable' ? <button type="button" aria-label="Check Square again" onClick={() => void checkSquare()}>Check again</button> : null}
          {view.state === 'connected' ? <button type="button" aria-label="Sync Square now" disabled={busy || sample} onClick={() => run(syncSquare(store))}>{view.syncing ? 'Syncing…' : 'Sync now'}</button> : null}
        </div>
      </div>
    </li>
  );
}
