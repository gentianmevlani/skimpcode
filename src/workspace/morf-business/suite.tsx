/**
 * Every part of My Business behind one rail item each, over one open store. Morf shows some of these as panels that
 * float over its desktop; here each is a page, so a panel opens with its page and closing it goes back to the dashboard.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from 'react';

import { HOME_GRID_CSS } from './packages/widgets/src/index';
import type { HubBridge } from './apps/desktop/shared/hub-api';
import type { CanvasBridge } from './apps/desktop/shared/desktop-canvas';
import { BillingPanel } from './apps/desktop/src/billing/BillingLayer';
import { ClosingPanel } from './apps/desktop/src/closing/ClosingPanel';
import { closeClosing, closingPanel, openClosing } from './apps/desktop/src/closing/state';
import { ConnectedRows, useConnectedAutoSync } from './apps/desktop/src/connected/ConnectedRows';
import { closeConnections, panel as connectionsPanel } from './apps/desktop/src/connections/manager';
import { StoreProvider, useLocalStore, useStoreRevision, useStoreStatus } from './apps/desktop/src/data/StoreProvider';
import { TEXT_INVOICE_REVIEW_EVENT, type TextInvoiceReview } from './apps/desktop/src/data/text-invoice-review';
import { AccountBusinessBinding, Workspace, type RailItem } from './apps/desktop/src/experience/business/MorfWorkspace';
import { GrowLayer } from './apps/desktop/src/grow/GrowPanel';
import { closeGrowPanel, focusGrow, growPanel } from './apps/desktop/src/grow/grow-panel-state';
import { ImportPanel } from './apps/desktop/src/import/ImportPanel';
import { closeImport, importPanel, openImport } from './apps/desktop/src/import/state';
import { NATIVE_FINANCE_REVIEW_EVENT } from './apps/desktop/src/invoices/model';
import { saveBrand, useBusinessBrand } from './apps/desktop/src/lib/business-brand';
import { MessagesPanel } from './apps/desktop/src/messages/MessagesPanel';
import { closeMessages, loadPayLine, messagesPanel, openTextToPaid } from './apps/desktop/src/messages/state';
import { business } from './apps/desktop/src/plumbline/business-context';
import { invoiceContext } from './apps/desktop/src/widget-runtime/invoices';
import { SquareRow, useSquareAutoSync } from './apps/desktop/src/square/SquareConnection';
import { loadTabs, saveTabs } from './apps/desktop/src/canvas/canvas-tabs';
import { makerOf, type MakerContext, type MakerId } from './apps/desktop/src/workspace/makers';
import './apps/desktop/src/workspace/announcement/announcement-maker';
import './apps/desktop/src/workspace/campaign/campaign-maker';
import './apps/desktop/src/workspace/newsletter/newsletter-maker';
import './apps/desktop/src/workspace/payroll/payroll-maker';
import './apps/desktop/src/workspace/schedule/schedule-maker';
import './apps/desktop/src/workspace/invoice/invoice-maker.css';
import { Dashboard } from './Dashboard';
import { hasRecords } from './figures';
import { LOCAL_ACCOUNT, localAuthorizer, localBridge, openKeptStore } from './local';
import { TimeWarpPage } from './TimeWarp';

export type SuiteItem = 'dashboard' | Exclude<RailItem, 'overview'> | 'text' | 'bill' | 'shifts' | 'payroll' | 'timewarp' | 'autopilot'
  | 'newsletter' | 'announcement' | 'campaign' | 'closing' | 'connect' | 'import';

export interface MyBusinessSuiteProps {
  readonly item: SuiteItem;
  onItem(item: SuiteItem): void;
  /** A service needs its key: SkimpCode asks for it in its own form. */
  onConnect(service: string): void;
  /** Whether there is a business to show yet, said again whenever the records change. */
  onStarted(started: boolean): void;
}

const MAKERS: Partial<Record<SuiteItem, MakerId>> = { shifts: 'schedule', payroll: 'payroll', newsletter: 'newsletter', announcement: 'announcement', campaign: 'campaign' };
const canvas = (): CanvasBridge | undefined => (window as { morfCanvas?: CanvasBridge }).morfCanvas;
const useValue = <T,>(store: { get(): T; subscribe(fn: () => void): () => void }): T => useSyncExternalStore(store.subscribe, store.get, store.get);

/** A panel of Morf's as a page: opened when the page shows, and left when the owner closes it. */
function PanelPage({ store, open, close, onLeave, children }: { store: { get(): { readonly open: boolean }; subscribe(fn: () => void): () => void }; open(): void; close(): void; onLeave(): void; children: ReactNode }): ReactElement {
  const showing = useValue(store).open;
  const opened = useRef(false);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => { open(); return close; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (showing) opened.current = true; else if (opened.current) { opened.current = false; leave.current(); } }, [showing]);
  return <div className="biz-panel">{children}</div>;
}

function MakerPage({ id, say }: { id: MakerId; say(line: string): void }): ReactElement {
  const store = useLocalStore();
  const brand = useBusinessBrand();
  const active = useValue(business);
  const maker = makerOf(id);
  const ctx: MakerContext = {
    scope: active.scope, sample: false, store, brand, businessName: brand?.name ?? '', payLine: loadPayLine(active.scope), canvas: canvas(), say,
    draft: (prompt, kind) => {
      // The document belongs to this maker's tab from the moment it starts, which is how the maker finds it again.
      if (kind !== 'document' && kind !== 'page') return;
      const draft = (window as { morfDocs?: { draft(prompt: string): Promise<string> } }).morfDocs?.draft;
      if (!draft) { say('Drafting needs SkimpCode’s desktop app.'); return; }
      void draft(prompt).then((made) => {
        const tabs = loadTabs(localStorage, active.scope);
        const known = tabs.tabs.some((t) => t.id === id) ? tabs.tabs : [...tabs.tabs, { id, name: maker.title }];
        saveTabs(localStorage, { ...tabs, tabs: known, owner: { ...tabs.owner, [made]: id } }, active.scope);
        window.dispatchEvent(new Event('my-business:draft-kept'));
      }).catch((e: unknown) => say(e instanceof Error ? e.message : 'That could not be drafted.'));
    },
  };
  // A draft the agent could not write is said; the maker itself only shows finished ones.
  useEffect(() => {
    const docs = (window as { morfDocs?: Pick<HubBridge, 'canvasList' | 'onCanvasEvent'> }).morfDocs;
    const told = new Set<string>();
    const look = (tell: boolean) => void docs?.canvasList().then((list) => {
      for (const d of list) if (d.error && !told.has(`${d.id}:${d.lastRequest}`)) { told.add(`${d.id}:${d.lastRequest}`); if (tell) say(d.error); }
    }, () => undefined);
    look(false);
    return docs?.onCanvasEvent(() => look(true));
  }, [say]);
  const { Panel, Document } = maker;
  return (
    <div className="biz-maker" data-maker={id} data-doc={Document ? '' : undefined}>
      {Document ? <div className="biz-maker__doc"><Document ctx={ctx} /></div> : null}
      <div className="biz-maker__panel">{Panel ? <Panel ctx={ctx} /> : null}</div>
    </div>
  );
}

function Connect({ go }: { go(item: SuiteItem): void }): ReactElement {
  const brand = useBusinessBrand();
  const [name, setName] = useState(brand?.name ?? '');
  const keep = () => saveBrand({ ...brand, name: name.trim() || undefined });
  return (
    <div className="biz-page">
      <header className="biz-head"><h1>Connect your books</h1><p>SkimpCode reads from these and never changes them. What it brings in stays on this Mac.</p></header>
      <ul className="biz-card biz-connect"><ConnectedRows /><SquareRow /></ul>
      <section className="biz-card biz-line"><span><strong>A spreadsheet</strong><small>Customers, items and stock, or sales, from CSV or Excel</small></span><button type="button" className="biz-btn" onClick={() => go('import')}>Bring in a file</button></section>
      <label className="biz-card biz-line"><span><strong>Business name</strong><small>Signs your texts, emails and pay sheets</small></span><input value={name} maxLength={80} placeholder="Your business" onChange={(e) => setName(e.target.value)} onBlur={keep} onKeyDown={(e) => { if (e.key === 'Enter') keep(); }} /></label>
    </div>
  );
}

function Inside({ item, onItem, onConnect, onStarted }: MyBusinessSuiteProps): ReactElement {
  const store = useLocalStore();
  const revision = useStoreRevision();
  useEffect(() => {
    if (!store) return undefined;
    let live = true;
    // Records that cannot be read leave the page as it was; the page itself says what is wrong.
    void hasRecords(store).then((any) => { if (live) onStarted(any); }, () => undefined);
    return () => { live = false; };
  }, [store, revision, onStarted]);
  const [said, setSaid] = useState<string | null>(null);
  const [review, setReview] = useState<TextInvoiceReview | undefined>();
  const connections = useValue(connectionsPanel);
  const say = useCallback((line: string) => setSaid(line), []);
  const go = useRef(onItem);
  go.current = onItem;
  const home = useCallback(() => go.current('dashboard'), []);
  const name = useBusinessBrand()?.name ?? '';
  // Morf's texts, emails and campaigns read the name from here.
  useEffect(() => { invoiceContext.from = name; }, [name]);
  useConnectedAutoSync();
  useSquareAutoSync();

  useEffect(() => { if (!said) return undefined; const id = setTimeout(() => setSaid(null), 6_000); return () => clearTimeout(id); }, [said]);
  useEffect(() => { if (connections.open) { onConnect(connections.service ?? 'composio'); closeConnections(); } }, [connections, onConnect]);
  useEffect(() => { if (item !== 'invoices') setReview(undefined); }, [item]);
  useEffect(() => {
    const fromTexts = (e: Event) => { setReview((e as CustomEvent<TextInvoiceReview>).detail); go.current('invoices'); };
    const toInvoices = () => go.current('invoices');
    window.addEventListener(TEXT_INVOICE_REVIEW_EVENT, fromTexts);
    window.addEventListener(NATIVE_FINANCE_REVIEW_EVENT, toInvoices);
    return () => { window.removeEventListener(TEXT_INVOICE_REVIEW_EVENT, fromTexts); window.removeEventListener(NATIVE_FINANCE_REVIEW_EVENT, toInvoices); };
  }, []);

  const c = canvas();
  const maker = MAKERS[item];
  let page: ReactElement;
  if (item === 'dashboard') page = <Dashboard go={onItem} authorizer={localAuthorizer} />;
  else if (item === 'timewarp') page = <TimeWarpPage say={say} />;
  else if (item === 'connect') page = <Connect go={onItem} />;
  else if (maker) page = <MakerPage key={maker} id={maker} say={say} />;
  else if (item === 'bill') page = <div className="biz-page"><header className="biz-head"><h1>Ready to bill</h1></header><BillingPanel onSay={say} empty={<p className="biz-quiet">Nothing finished is waiting for a bill.</p>} /></div>;
  else if (item === 'text') {
    page = (
      <PanelPage key="text" store={messagesPanel} open={openTextToPaid} close={closeMessages} onLeave={home}>
        {c?.readMessages ? <MessagesPanel source={c.readMessages as never} onOpenSettings={() => void c.openFullDiskAccess?.()} onSay={say} pick={c.pickMessages as never} send={c.sendMessage as never} calls={c.readCalls as never} mail={c.readMail as never} whatsApp={c.readWhatsApp as never} />
          : <p className="biz-quiet">Reading your texts needs SkimpCode’s Mac app.</p>}
      </PanelPage>
    );
  } else if (item === 'import') page = <PanelPage key="import" store={importPanel} open={openImport} close={closeImport} onLeave={() => go.current('connect')}><ImportPanel onSay={say} /></PanelPage>;
  else if (item === 'closing') page = <PanelPage key="closing" store={closingPanel} open={() => openClosing()} close={closeClosing} onLeave={home}><ClosingPanel onSay={say} /></PanelPage>;
  else if (item === 'autopilot') page = <span hidden />;
  else page = <><style>{HOME_GRID_CSS}</style><Workspace bridge={localBridge} authorizer={localAuthorizer} item={item} textReview={review} /></>;

  return (
    <>
      {page}
      {/* Always here: its timer sends what the owner set to automatic. The panel itself only draws on its own page. */}
      {item === 'autopilot'
        ? <PanelPage key="autopilot" store={growPanel} open={() => { focusGrow(null); growPanel.set({ ...growPanel.get(), open: true, seq: growPanel.get().seq + 1 }); }} close={closeGrowPanel} onLeave={home}><GrowLayer onSay={say} /><p className="biz-quiet biz-foot">Automatic messages go out only while My Business is open.</p></PanelPage>
        : <GrowLayer onSay={say} />}
      {said ? <p className="biz-said" role="status">{said}</p> : null}
    </>
  );
}

function Opened(props: MyBusinessSuiteProps): ReactElement {
  const status = useStoreStatus();
  if (status === 'error') return <p className="biz-quiet" role="alert">Couldn’t open your business data on this Mac. Close My Business and open it again.</p>;
  if (status !== 'ready') return <p className="biz-quiet" role="status">Opening your business…</p>;
  return <AccountBusinessBinding account={LOCAL_ACCOUNT}><Inside {...props} /></AccountBusinessBinding>;
}

export function MyBusinessSuite(props: MyBusinessSuiteProps): ReactElement {
  const open = useMemo(() => () => openKeptStore(LOCAL_ACCOUNT), []);
  return <StoreProvider open={open}><Opened {...props} /></StoreProvider>;
}
