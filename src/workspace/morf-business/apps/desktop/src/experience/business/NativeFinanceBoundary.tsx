/** Both entry points use the same business identity and preserve source history without adopting it. */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useNativeFinanceScope } from '../../data/native-finance-scope';
import { useLocalStore, useStoreRevision } from '../../data/StoreProvider';
import type { LocalStore } from '../../data/store-plan';
import { sampleOf, useSampleBusiness } from '../../answers/sample/mode';
import { business } from '../../plumbline/business-context';
import { hasUnassignedInvoiceSource, INVOICES_CHANGED, ledgerKey, loadInvoices, UNASSIGNED_INVOICE_SOURCE_NOTICE } from '../../invoices/model';
import { ledger } from '../../plumbline/source';
import { InvoiceSheet } from '../../invoices/InvoiceView';
import { LegacyBusinessInvoices } from './LegacyBusinessInvoices';

function readLegacy(scope: string | null) {
  if (!scope) return null;
  try {
    const raw = window.localStorage.getItem(ledgerKey(scope));
    const original: unknown = raw === null ? [] : JSON.parse(raw);
    if (!Array.isArray(original)) return null;
    const invoices = loadInvoices(window.localStorage, scope);
    return { scope, invoices, incomplete: invoices.length !== original.length };
  } catch { return null; }
}

function LegacyHistory({ scope }: { scope: string | null }) {
  const [read, setRead] = useState(() => readLegacy(scope));
  useEffect(() => {
    const reread = () => setRead(readLegacy(scope));
    reread();
    window.addEventListener(INVOICES_CHANGED, reread);
    window.addEventListener('storage', reread);
    return () => { window.removeEventListener(INVOICES_CHANGED, reread); window.removeEventListener('storage', reread); };
  }, [scope]);
  // An effect from the previous business may still hold a result for one render.
  const legacy = read?.scope === scope ? read : null;
  // Owner words, not source-record terms (real app, 2026-11-17: "Legacy invoice source history · read-only").
  return <details className="native-finance__history">
    <summary>Older invoices · view only</summary>
    <p>Invoices saved before this version of SkimpCode. They stay as they were and don’t count toward balances or money received.</p>
    {legacy === null ? <p>Older invoices show once this business’s records are open. Nothing was changed.</p>
      : <>{legacy.incomplete ? <p>Some older invoices need a look and can’t be shown here. Nothing was changed.</p> : null}
        {legacy.invoices.map(invoice => <InvoiceSheet key={invoice.id} invoice={invoice} compact legacy />)}
        {!legacy.invoices.length && !legacy.incomplete ? <p>No older invoices for this business.</p> : null}</>}
  </details>;
}

type CapturedInvoice = { id: string; customer_name: string; invoice_number: string | null; amount: string; invoice_date: string | null; status: string; currency: string };
function CapturedHistory({ store, scope }: { store: LocalStore; scope: string }) {
  const revision = useStoreRevision();
  const [read, setRead] = useState<{ store: LocalStore; scope: string; rows: readonly CapturedInvoice[] } | null>(null);
  const [failure, setFailure] = useState<{ store: LocalStore; scope: string } | null>(null);
  useEffect(() => {
    let active = true;
    setRead(null); setFailure(null);
    void store.query<CapturedInvoice>(
      'SELECT id::text, customer_name, invoice_number, amount::text, invoice_date::text, status, currency FROM invoices WHERE organization_id=$1 ORDER BY invoice_date, id', [store.tenantId],
    ).then(rows => { if (active) setRead({ store, scope, rows }); }).catch(() => { if (active) setFailure({ store, scope }); });
    return () => { active = false; };
  }, [store, scope, revision]);
  const captured = read?.store === store && read.scope === scope ? read.rows : null;
  const failed = failure?.store === store && failure.scope === scope;
  return <details className="native-finance__history">
    <summary>Invoices from your files · view only</summary>
    <p>Invoices SkimpCode read from your files and records, as they were written. They don’t create a balance or count as money received.</p>
    {failed ? <p role="status">SkimpCode couldn’t read these just now. No balances were worked out from them.</p> : captured === null ? <p role="status">Reading the invoices from your files…</p>
      : captured.length ? captured.map(record => <section key={record.id}><h3>{record.invoice_number || 'Captured invoice'} · {record.customer_name}</h3><p>{record.currency} {record.amount} · {record.invoice_date || 'Date not recorded'} · Reported {record.status}</p></section>)
        : <p>No invoices from your files.</p>}
  </details>;
}

export function NativeFinanceBoundary({ store, children, legacyInvoices = false }: { store: LocalStore; children?: ReactNode; legacyInvoices?: boolean }) {
  const currentStore = useLocalStore();
  const source = useSyncExternalStore(business.subscribe, business.get, business.get);
  const scope = useNativeFinanceScope(currentStore);
  const sample = useSampleBusiness() !== null || source.demo || (currentStore !== null && sampleOf(currentStore) !== null);
  const [unassigned, setUnassigned] = useState(() => hasUnassignedInvoiceSource(ledger.storage()));
  useEffect(() => {
    const read = () => setUnassigned(hasUnassignedInvoiceSource(ledger.storage()));
    read(); window.addEventListener(INVOICES_CHANGED, read); window.addEventListener('storage', read);
    return () => { window.removeEventListener(INVOICES_CHANGED, read); window.removeEventListener('storage', read); };
  }, [source]);
  const unassignedNotice = unassigned ? <p role="note" data-unassigned-invoice-source>{UNASSIGNED_INVOICE_SOURCE_NOTICE}</p> : null;
  if (sample || currentStore !== store) return <p role="status">Business changed. Open Invoices or Money again for the current business.</p>;
  if (legacyInvoices && scope.state === 'unmapped') return <>{unassignedNotice}<LegacyBusinessInvoices key={source.scope} /></>;
  if (!scope.nativeAllowed) return <section aria-label="Financial business context">
    <h2>Financial records for the open business</h2>
    {unassignedNotice}
    <p role="status">This business’s money records aren’t open here. Open the business itself, then record money for it. Older invoices stay as they were; nothing was moved.</p>
    <LegacyHistory scope={scope.legacyScope} />
  </section>;
  return <>{unassignedNotice}{children}<CapturedHistory store={store} scope={scope.legacyScope!} /><LegacyHistory scope={scope.legacyScope} /></>;
}
