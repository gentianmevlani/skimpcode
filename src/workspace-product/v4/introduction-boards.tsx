/* The walkthrough's boards for the app builder, My Business and the rest of Home. */
import { useEffect, useState, type CSSProperties } from 'react';
import type { ConnectedBridge, ConnectedState } from '../../workspace/morf-business/apps/desktop/shared/connected-apps';
import { KeyForm, useFeedCatalog } from './home/service-widgets';
import { errText } from './model';
import { BUSINESS_RAIL } from './my-business';
import { Sketch } from './sign-in-gate';
import { Icon } from './ui';

const PARTS = [
  ['Plan', 'A model writes a short plan of what the business needs.'],
  ['Database', 'Your Mac compiles the rest, starting with tables and demo data.'],
  ['Sign-in', 'Accounts and who may see what.'],
  ['API', 'Wired to the database.'],
  ['Screens', 'A page for everything the app tracks.'],
  ['Running', 'Open in the preview. Say what to change next.'],
] as const;
/** The figures are from the filmed roofing app, the same ones the site gives. */

const connectedApps = () => (window as { morfConnected?: ConnectedBridge }).morfConnected;
/** QuickBooks signs in through the owner's own Composio key: the key first, then QuickBooks' own page in the browser. */
function QuickBooks() {
  const [state, setState] = useState<ConnectedState | null>(null);
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [catalog, publish] = useFeedCatalog();
  const composio = catalog?.find((c) => c.id === 'composio');
  const look = () => connectedApps()?.status('quickbooks').then((s) => setState(s.state), () => setState('unavailable'));
  useEffect(() => { void look(); }, []);

  const connect = async () => {
    setBusy(true);
    setTrouble(null);
    try {
      const r = await connectedApps()!.connect('quickbooks');
      if (r.ok) setState('connected');
      else { setState(r.state); setTrouble(r.message); }
    } catch (e) { setTrouble(errText(e)); } finally { setBusy(false); }
  };
  return <section className="ow__books">
    <Sketch />
    <div>
      <b>QuickBooks</b>
      <small>{state === 'connected' ? 'QuickBooks is connected. Open Home › My Business and press Sync now to bring in your records.'
        : 'Brings in invoices, sales, expenses, customers and items. Read only: SkimpCode never changes your books.'}</small>
      {state === 'needs-key' && !adding ? <small>It signs in through Composio, so it needs a Composio key first.</small> : null}
    </div>
    {!connectedApps() || state === 'connected' ? null : state === 'needs-key'
      ? composio && !adding ? <button type="button" onClick={() => setAdding(true)}>Add Composio key</button> : null
      : <button type="button" disabled={busy || state === null} onClick={() => void connect()}>{busy ? 'Finish in your browser…' : 'Connect QuickBooks'}</button>}
    {adding && composio ? <div className="ow__sheet"><KeyForm entry={composio} note={null} onCancel={() => setAdding(false)} onDone={(next) => { publish(next); setAdding(false); void look(); }} /></div> : null}
    {trouble ? <p className="ow__trouble" role="alert">{trouble}</p> : null}
  </section>;
}

export function BusinessBoard() {
  return <div className="ow__business">
    <QuickBooks />
    <dl>{BUSINESS_RAIL.filter(([group]) => group && group !== 'Records').map(([group, items]) => <div key={group}>
      <dt>{group}</dt>
      <dd>{items.map(([id, label]) => <span key={id}>{label}</span>)}</dd>
    </div>)}</dl>
    <p className="ow__note"><Icon name="spark" /> Stripe, Square, Shopify and spreadsheets work too. Your records stay in a database on this Mac.</p>
  </div>;
}

const STUDIO = [
  ['image', 'Canvas', 'Make photos, logos, videos, songs and documents from a sentence, using your own AI keys.'],
  ['film', 'Editors', 'Photos with layers, brushes and looks. Videos on a timeline with transitions.'],
  ['commons', 'Social', 'Your networks in one place, one tab each.'],
  ['chart', 'Analytics', 'What went up or down this week across the services you connect.'],
  ['monitor', 'Latest', 'A daily briefing written by your own agent, then new repositories, skills, plugins and apps, with Hacker News, hackathons and bug bounties.'],
  ['create', 'Tools', 'Live components, a folder for ideas you find, and your app online with Railway.'],
  ['home', 'Dashboard', 'Calendar, music, markets, world clocks and more, arranged your way.'],
  ['moon', 'Night Shift', 'Leave tasks for your agents overnight and read the report in the morning.'],
] as const;
export function StudioBoard() {
  return <ul className="ow__studio">{STUDIO.map(([icon, title, body]) => <li key={title}><Icon name={icon} /><span><b>{title}</b><small>{body}</small></span></li>)}</ul>;
}
