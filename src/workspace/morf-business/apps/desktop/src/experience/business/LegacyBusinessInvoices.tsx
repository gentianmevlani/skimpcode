/** The existing invoice maker remains the sole writer for an explicitly unmapped business ledger. */
import { useEffect, useMemo, useState, useSyncExternalStore, type FormEvent } from 'react';
import { useLocalStore } from '../../data/StoreProvider';
import { useNativeFinanceScope } from '../../data/native-finance-scope';
import { centsToMajor, majorToCents } from '../../data/money';
import { business, businesses, currentUnmappedBusiness } from '../../plumbline/business-context';
import { ledger } from '../../plumbline/source';
import { balance, INVOICES_CHANGED, invoiceWidgetId, readInvoiceLedger, type Invoice } from '../../invoices/model';
import { InvoiceSheet } from '../../invoices/InvoiceView';
import { loadPayLine } from '../../messages/state';
import { invoke } from '../../widget-runtime/runtime';
import { makerOf, type MakerContext } from '../../workspace/makers';
import '../../workspace/invoice/invoice-maker';

export function LegacyBusinessInvoices() {
  const source = useSyncExternalStore(business.subscribe, business.get, business.get);
  useSyncExternalStore(businesses.subscribe, businesses.get, businesses.get);
  const finance = useNativeFinanceScope(useLocalStore());
  const definition = currentUnmappedBusiness();
  const [opened] = useState(source);
  const [notice, setNotice] = useState('');
  const [history, setHistory] = useState<{ scope: string; invoices: readonly Invoice[]; requiresReview: boolean } | null>(null);
  const current = () => business.get() === opened && currentUnmappedBusiness()?.id === definition?.id;
  useEffect(() => {
    const read = () => setHistory({ scope: opened.scope, ...readInvoiceLedger(ledger.storage(), opened.scope) });
    read();
    window.addEventListener(INVOICES_CHANGED, read); window.addEventListener('storage', read);
    return () => { window.removeEventListener(INVOICES_CHANGED, read); window.removeEventListener('storage', read); };
  }, [opened]);
  const context = useMemo<MakerContext>(() => ({
    scope: opened.scope, sample: opened.demo, store: null, brand: null,
    businessName: definition?.name ?? '', payLine: loadPayLine(opened.scope),
    canvas: (globalThis as { morfCanvas?: MakerContext['canvas'] }).morfCanvas,
    say: line => { if (business.get() === opened) setNotice(line); },
    draft: () => { throw new Error('Generic document generation is unavailable in this invoice workspace. Use the invoice controls.'); },
  }), [opened, definition?.name]);
  if (!definition || !current() || finance.state !== 'unmapped' || finance.legacyScope !== opened.scope) return <p role="status">Business changed. Open Invoices again for the current business.</p>;
  const { Panel, Document } = makerOf('invoice');
  if (!Panel || !Document) return <p role="alert">The invoice maker could not open. Original invoice records remain saved.</p>;
  const invoices = history?.scope === opened.scope ? history.invoices : [];
  const reviewed = history?.scope === opened.scope && !history.requiresReview;
  return <section aria-label="Business invoice ledger" data-legacy-business-invoices>
    <h1>Invoices · {definition.name}</h1>
    <p role="note">This business keeps its own invoices here. Payments you note on them stay with these invoices and aren’t counted in Money. Nothing was moved.</p>
    {opened.demo ? <p role="note">DEMO business · no customer messages are sent.</p> : null}
    {reviewed ? <><Panel ctx={context} /><Document ctx={context} /></> : <p role="status">Some saved invoices need a look before they can be changed here. Nothing was fixed, rounded or removed.</p>}
    {notice ? <p role="status">{notice}</p> : null}
    <section aria-label="Saved business invoice source records">
      <h2>Saved invoices and reported payments</h2>
      {invoices.map(invoice => <section key={invoice.id}>
        <InvoiceSheet invoice={invoice} compact reported legacy={!reviewed} />
        {reviewed && invoice.status === 'issued' && balance(invoice) > 0 ? <ReportedPayment invoice={invoice} current={current} onResult={setNotice} /> : null}
      </section>)}
      {reviewed && !invoices.length ? <p>No invoices saved in this business ledger yet.</p> : null}
    </section>
  </section>;
}

function ReportedPayment({ invoice, current, onResult }: { invoice: Invoice; current(): boolean; onResult(message: string): void }) {
  const [amount, setAmount] = useState(() => centsToMajor(balance(invoice)));
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !current()) return;
    let amountCents: number;
    try { amountCents = majorToCents(amount); } catch { onResult('Enter a supported amount with at most two decimal places.'); return; }
    setBusy(true);
    try {
      const result = await invoke('invoice', 'recordPayment', { id: invoice.id, amount: amountCents }, { origin: 'hand', widgetId: invoiceWidgetId(invoice.id) });
      if (current()) onResult(result.ok ? `Reported payment saved in this business ledger. ${result.say} Native recorded cash is unchanged.` : result.say);
    } finally { setBusy(false); }
  };
  return <form aria-label={`Reported payment for ${invoice.number}`} onSubmit={event => void submit(event)}>
    <label>Reported payment amount<input aria-label={`Reported payment amount for ${invoice.number}`} inputMode="decimal" value={amount} disabled={busy} onChange={event => setAmount(event.target.value)} /></label>
    <button type="submit" disabled={busy}>Record reported payment</button>
  </form>;
}
