/**
 * QuickBooks, Shopify and Stripe in Connected apps, beside Square (src/square/SquareConnection.tsx, which these copy):
 * each says how it signs in, Connect brings the sales in, and once connected the row says when it last synced and
 * offers Sync now. `useConnectedAutoSync` keeps a store that already holds an app current, every half hour, and never
 * connects anything by itself.
 */
import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react';

import { isSampleStore } from '../answers/sample/mode';
import { ServiceGlyph, serviceColor } from '../components/ServiceMark';
import { SignInCodeLine } from '../components/SignInGate';
import { openConnections } from '../connections/manager';
import { useLocalStore, useRefreshStore } from '../data/StoreProvider';
import { useDesktopAuth } from '../hooks/useDesktopAuth';
import { CONNECTED_SOURCES, CONNECTED_SPECS, signInFirst, type ConnectedSource } from '../../shared/connected-apps';
import { freshness } from '../../shared/square';
import { AUTO_SYNC_MS, useMinuteClock } from '../square/SquareConnection';
import { checkConnected, connectConnected, connected, connectedBridge, loadConnectedState, syncConnected } from './sync';
import { saidForRow, THROUGH_MORF } from './row-words';

const useConnected = () => useSyncExternalStore(connected.subscribe, connected.get, connected.get);

export function useConnectedAutoSync(): void {
  const store = useLocalStore();
  const refresh = useRefreshStore();
  useEffect(() => {
    if (!store || isSampleStore(store) || !connectedBridge()) return;
    let live = true;
    const tick = async () => {
      for (const source of CONNECTED_SOURCES) {
        const last = await loadConnectedState(source, store);
        if (!live) return;
        if (!last || Date.now() - Date.parse(last.syncedAt) < AUTO_SYNC_MS) continue;
        const r = await syncConnected(source, store);
        if (live && r.ok) refresh();
      }
    };
    void tick();
    const id = setInterval(() => void tick(), AUTO_SYNC_MS);
    return () => { live = false; clearInterval(id); };
  }, [store, refresh]);
}


function ConnectedRow({ source }: { source: ConnectedSource }): ReactElement | null {
  const store = useLocalStore();
  const refresh = useRefreshStore();
  const view = useConnected()[source];
  const now = useMinuteClock();
  const bridge = connectedBridge();
  const spec = CONNECTED_SPECS[source];
  // Without a Composio key, QuickBooks and Shopify go through Morf: signing in or out of Morf changes what Connect can do.
  const morfAccount = useDesktopAuth()?.status;
  /** Sign in was pressed on this row: its code line shows while the browser waits. */
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    if (!bridge) return undefined;
    const recheck = () => { void checkConnected(source, bridge); };
    recheck();
    window.addEventListener('my-business:keys-updated', recheck);
    return () => window.removeEventListener('my-business:keys-updated', recheck);
  }, [bridge, source, morfAccount]);
  useEffect(() => { void loadConnectedState(source, store); }, [source, store]);
  if (!bridge) return null;

  const sample = store ? isSampleStore(store) : false;
  const busy = view.connecting || view.syncing;
  // Stripe's key being saved is not the same as its sales being in: until the first sync it offers Bring in.
  const inHere = view.state === 'connected' && (source !== 'stripe' || view.last !== null);
  const state = view.connecting ? 'connecting' : inHere ? 'connected' : view.state === 'unavailable' ? 'failed' : view.state === null ? 'connecting' : 'available';
  const pill = view.connecting ? 'Connecting' : inHere ? 'Connected' : view.state === 'needs-key' ? (source === 'stripe' ? 'Needs key' : 'Needs Composio') : view.state === 'needs-app' ? 'Needs your Shopify app' : view.state === 'signed-out' ? 'Sign in to SkimpCode' : view.state === 'unavailable' ? "Couldn't check" : view.state === null ? 'Checking' : 'Not connected';
  const how = spec.via === 'key' ? 'Your Stripe key · read only' : THROUGH_MORF;
  const offersConnect = view.state === 'not-connected' || view.state === 'needs-app' || (view.state === 'connected' && !inHere);
  const said = saidForRow(view.said, offersConnect);
  const line = inHere ? (view.syncing ? 'Read only · syncing…' : view.last ? `Read only · ${freshness(view.last.syncedAt, now)}` : 'Read only · not synced yet') : how;
  const run = (p: Promise<{ ok: boolean }>) => void p.then((r) => { if (r.ok) refresh(); });

  return (
    <li className="morf-conn__row" data-service={source} data-state={state}>
      <div className="morf-conn__main">
        <span className="morf-conn__tile" data-service-logo={source} style={{ width: 32, height: 32, background: serviceColor(source), display: 'grid', placeItems: 'center' }} aria-hidden="true"><ServiceGlyph id={source} size={17} /></span>
        <div className="morf-conn__who">
          <span className="morf-conn__name">{spec.name} <span className={`morf-conn__pill morf-conn__pill--${state}`}>{pill}</span></span>
          <span className="morf-conn__account">{line}</span>
          {!inHere && view.state !== 'needs-key' && view.state !== 'needs-app' ? <span className="morf-conn__detail">{spec.brings}</span> : null}
          {view.state === 'signed-out' && view.said !== signInFirst(spec.name) ? <span className="morf-conn__detail">{signInFirst(spec.name)}</span> : null}
          {said ? <span className="morf-conn__detail" role="status">{said}</span> : null}
          {/* Sign in was pressed on this row: the browser asks for a code only this Mac knows. */}
          {asked && view.state === 'signed-out' ? <SignInCodeLine className="morf-conn__detail" /> : null}
          {sample && inHere ? <span className="morf-conn__detail">The sample business is open: {spec.name} syncs into your own data.</span> : null}
        </div>
        <div className="morf-conn__actions">
          {view.state === 'needs-key' ? <button type="button" onClick={() => openConnections(source === 'stripe' ? 'stripe' : 'composio')}>{source === 'stripe' ? 'Add Stripe key' : 'Connect Composio'}</button> : null}
          {offersConnect ? (
            <button type="button" aria-label={`Connect ${spec.name}`} disabled={busy || sample} onClick={() => run(connectConnected(source, store))}>{source === 'stripe' ? 'Bring in' : 'Connect'}</button>
          ) : null}
          {view.state === 'signed-out' && typeof window !== 'undefined' && window.wholestackAuth ? <button type="button" aria-label="Sign in to SkimpCode" onClick={() => { setAsked(true); void window.wholestackAuth?.signIn().catch(() => undefined); }}>Sign in</button> : null}
          {view.state === 'unavailable' ? <button type="button" aria-label={`Check ${spec.name} again`} onClick={() => void checkConnected(source)}>Check again</button> : null}
          {inHere ? <button type="button" aria-label={`Sync ${spec.name} now`} disabled={busy || sample} onClick={() => run(syncConnected(source, store))}>{view.syncing ? 'Syncing…' : 'Sync now'}</button> : null}
        </div>
      </div>
    </li>
  );
}

export function ConnectedRows(): ReactElement {
  return <>{CONNECTED_SOURCES.map((s) => <ConnectedRow key={s} source={s} />)}</>;
}
