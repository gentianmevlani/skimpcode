import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import type {
  InvoiceCandidates, InvoiceCreditInput, InvoiceDebitInput, InvoiceDepositInput, InvoiceFundsAdjustmentPlan,
  InvoiceHeaderInput, InvoiceIssuePreview, InvoiceItemInput, InvoiceState,
  InvoiceVersion, InvoiceView, NativeInvoicesTool, PrepareCreditInput, PrepareDebitInput, PrepareInvoiceInput,
} from '../../data/native-invoice-contract';
import type { AvailableFundsPlan, FundsBalance, FundsRef, InvoiceSettlements, InvoiceSettlementState, LegacyPaymentClaim, LegacyPaymentReview, RecordedInvoiceFunds } from '../../data/invoice-settlements';
import { invoiceDocumentBytes } from '../../data/native-invoice-documents';
import { centsToMajor, majorToCents } from '../../data/money';
import { formatUsdCents as usd } from '../../data/money-format';
import { textInvoiceMatches, type TextInvoiceReview } from '../../data/text-invoice-review';
import { localCalendarDay } from './JobFollowups';
import './extras-tool.css';
import './native-invoices.css';

interface Props { invoices: NativeInvoicesTool; settlements: InvoiceSettlements; textReview?: TextInvoiceReview }
interface Data { invoices: InvoiceState; funds: InvoiceSettlementState; candidates: InvoiceCandidates }
type Run = (operation: string, payload: unknown, perform: (requestId: string) => Promise<unknown>, notice: string) => Promise<boolean>;
interface OwnerUi extends Data { invoicesTool: NativeInvoicesTool; settlementsTool: InvoiceSettlements; customerId: string; busy: boolean; run: Run }
type Kind = 'invoice' | 'credit_note' | 'debit_note';
const kindLabel = (kind: Kind) => kind === 'invoice' ? 'Invoice' : kind === 'credit_note' ? 'Credit note' : 'Debit note';
const keyOf = (ref: FundsRef) => `${ref.kind}:${ref.id}`;
const current = (doc: InvoiceView) => doc.versions.find((version) => version.id === doc.currentVersionId)!;
function moneyInput(value: string, positive = true): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) throw new Error('Enter an exact USD amount with at most two decimal places.');
  const cents = majorToCents(value.trim());
  if (cents < (positive ? 1 : 0)) throw new Error(positive ? 'Enter a positive USD amount.' : 'Enter zero or a positive USD amount.');
  return cents;
}
const projectLabel = (ui: OwnerUi, projectId: string) => ui.candidates.items.find((item) => item.projectId === projectId)?.projectLabel ?? 'Recorded project';
const versionLabel = (ui: OwnerUi, versionId: string) => {
  const document = ui.invoices.documents.find((doc) => doc.versions.some((version) => version.id === versionId));
  const version = document?.versions.find((item) => item.id === versionId);
  return document && version ? `${kindLabel(document.kind)} ${document.number} · version ${version.revision}` : 'Original invoice';
};
const fundsLabel = (funds: FundsBalance) => `${funds.fact.source} · ${funds.fact.transactionReference}${funds.ref.kind === 'job_deposit' ? ' · project deposit' : ''}`;

/** Owner controls over the coupled invoice and funds kernels supplied by the host. */
export function NativeInvoicesWorkspace({ invoices, settlements, textReview }: Props) {
  const revision = useStoreRevision(), refresh = useRefreshStore();
  const [data, setData] = useState<Data | null>(null), [pickedCustomer, setCustomerId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const live = useRef(true), generation = useRef(0), lock = useRef(false), requests = useRef(new Map<string, { payload: string; key: string }>());
  const load = useCallback(async () => {
    const [invoiceState, funds, candidates] = await Promise.all([invoices.read(), settlements.read(), invoices.candidates()]);
    return { invoices: invoiceState, funds, candidates };
  }, [invoices, settlements]);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  useEffect(() => { generation.current++; requests.current.clear(); setData(null); setCustomerId(null); setError(''); setNotice(''); }, [invoices, settlements]);
  useEffect(() => {
    let active = true; const ticket = generation.current;
    void load().then((next) => { if (active && ticket === generation.current) { setData(next); setError(''); } }, (cause: unknown) => {
      if (active && ticket === generation.current) { setData(null); setError(cause instanceof Error ? cause.message : 'Invoice records could not be read.'); }
    });
    return () => { active = false; };
  }, [load, revision]);
  const run: Run = useCallback(async (operation, payload, perform, message) => {
    if (lock.current) return false;
    const ticket = generation.current, encoded = JSON.stringify(payload), prior = requests.current.get(operation);
    const key = prior?.payload === encoded ? prior.key : crypto.randomUUID();
    requests.current.set(operation, { payload: encoded, key });
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await perform(key); const next = await load();
      if (live.current && ticket === generation.current) { setData(next); setNotice(message); refresh(); }
      return true;
    } catch (cause) { if (live.current && ticket === generation.current) setError(cause instanceof Error ? cause.message : 'The invoice action could not finish.'); return false; }
    finally { lock.current = false; if (live.current) setBusy(false); }
  }, [load, refresh]);
  const customerId = pickedCustomer ?? data?.candidates.customers.find((customer) => customer.id === textReview?.customerId)?.id ?? '';
  const matches = textReview && data && textReview.customerId === customerId ? textInvoiceMatches(textReview, data.candidates.items) : [];
  const match = matches.length === 1 ? matches[0] : undefined;
  const ui: OwnerUi | null = data ? { ...data, invoicesTool: invoices, settlementsTool: settlements, customerId, busy, run } : null;
  return <section className="extras native-invoices" aria-label="Invoices">
    <header className="extras__header"><div><h1>Invoices</h1><p>Invoice the work you finished for a customer. Money you record against it shows here too.</p></div>
      <button className="morf__btn" type="button" disabled={busy} onClick={() => void run('refresh', [], async () => undefined, 'Invoices refreshed from current business records.')}>Refresh invoices</button></header>
    {error ? <p className="native-invoices__alert" role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    {!data || !ui ? <p role="status">{error ? 'Review the saved records before continuing.' : 'Reading invoices and recorded funds…'}</p> : <>
      {textReview ? <p className="extras__quiet"><strong>{textReview.work} · {usd(textReview.grossCents)} quoted</strong><br />
        {matches.length > 0 ? `${matches.length} completed ${matches.length === 1 ? 'job matches' : 'jobs match'} the customer and quoted amount. Check the original work before invoicing.` : 'No completed job matches the customer and quoted amount. Review the job in Jobs or choose the original work below.'}
      </p> : null}
      <label>Customer<select aria-label="Invoice customer" value={customerId} disabled={busy} onChange={(event) => setCustomerId(event.target.value)}><option value="">Choose an existing customer</option>{data.candidates.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
      <LegacyClaims ui={ui} />
      <SourceIntake key={`intake:${customerId}`} ui={ui} suggestedDraft={match && !match.adoptedSourceId ? `${match.kind}:${match.draftId}` : undefined} />
      {customerId ? <CustomerInvoices key={customerId} ui={ui} matchedSource={match?.adoptedSourceId ?? undefined} /> : <p className="extras__empty">Choose a customer to prepare invoices and review their funds.</p>}
    </>}
  </section>;
}

function Text({ label, value, onChange, busy, required = true, type = 'text', multiline = false, maxLength }: { label: string; value: string; onChange: (value: string) => void; busy: boolean; required?: boolean; type?: string; multiline?: boolean; maxLength?: number }) {
  return <label>{label}{multiline ? <textarea aria-label={label} value={value} required={required} disabled={busy} maxLength={maxLength} onChange={(event) => onChange(event.target.value)} /> : <input aria-label={label} type={type} value={value} required={required} disabled={busy} maxLength={maxLength} inputMode={label.includes('USD') ? 'decimal' : undefined} onChange={(event) => onChange(event.target.value)} />}</label>;
}
function Check({ label, checked, onChange, busy }: { label: string; checked: boolean; onChange: (value: boolean) => void; busy: boolean }) {
  return <label className="extras__check"><input aria-label={label} type="checkbox" checked={checked} disabled={busy} onChange={(event) => onChange(event.target.checked)} />{label}</label>;
}

function SourceIntake({ ui, suggestedDraft }: { ui: OwnerUi; suggestedDraft?: string }) {
  const [chosen, setChoice] = useState<string | null>(null), [reference, setReference] = useState(''), [customerReference, setCustomerReference] = useState(''), [completion, setCompletion] = useState(''), [confirmed, setConfirmed] = useState(false);
  const choice = chosen ?? suggestedDraft ?? '';
  useEffect(() => { setConfirmed(false); }, [choice, reference, customerReference, completion]);
  const candidate = ui.candidates.items.find((item) => `${item.kind}:${item.draftId}` === choice);
  const items = ui.candidates.items.filter((item) => !item.adoptedSourceId && (item.customerId === null || !ui.customerId || item.customerId === ui.customerId));
  return <details className="extras__panel" open={suggestedDraft ? true : undefined}><summary>Bring completed work into invoicing</summary>
    <p>Check the original customer approval, completed work and earlier external billing before using a saved job or extra-work draft here.</p>
    <form aria-label="Choose completed work" onSubmit={(event) => {
      event.preventDefault(); if (!candidate || !confirmed) return;
      const input = { kind: candidate.kind, draftId: candidate.draftId, adoptionReference: reference, confirmed: true as const, ...(candidate.requiresLegacyBinding ? { legacyBinding: { customerId: ui.customerId, customerReference, completionReference: completion, confirmed: true as const } } : {}) };
      void (async () => { if (await ui.run('bring-work', [input, ui.candidates.stateHash], (key) => ui.invoicesTool.adoptSource(input, key, ui.candidates.stateHash), 'Completed work linked for invoicing. Review its current work and funds before preparing a document.')) { setChoice(''); setReference(''); setConfirmed(false); } })();
    }}>
      <label>Saved work<select aria-label="Saved completed work" required value={choice} disabled={ui.busy} onChange={(event) => { setChoice(event.target.value); setConfirmed(false); }}><option value="">Choose a saved draft</option>{items.map((item) => <option key={`${item.kind}:${item.draftId}`} value={`${item.kind}:${item.draftId}`}>{item.projectLabel} · {item.title} · {usd(item.grossCents)}</option>)}</select></label>
      {!items.length ? <p>No unlinked drafts yet. Prepare completed, accepted work in Jobs or Extras first.</p> : null}
      {candidate ? <><p>{candidate.projectLabel} · {candidate.customerLabel ?? 'Original customer needs your evidence'} · {usd(candidate.grossCents)}</p>{candidate.hold ? <p role="status">{candidate.hold}</p> : null}
        {candidate.requiresLegacyBinding ? <fieldset><legend>Confirm the original customer and completion</legend><p>This older extra-work draft has no saved original customer or completion. Select the actual customer above and reference the evidence you checked.</p>
          <Text label="Original customer evidence" value={customerReference} onChange={setCustomerReference} busy={ui.busy} maxLength={500} /><Text label="Completed work evidence" value={completion} onChange={setCompletion} busy={ui.busy} maxLength={500} /></fieldset> : null}
        <Text label="Earlier billing review evidence" value={reference} onChange={setReference} busy={ui.busy} maxLength={500} />
        <Check label="I checked this completed work, its customer and any earlier billing" checked={confirmed} onChange={setConfirmed} busy={ui.busy} />
        <button className="morf__btn" type="submit" disabled={ui.busy || !candidate.eligible || !confirmed || candidate.requiresLegacyBinding && !ui.customerId}>Use this completed work</button></> : null}
    </form>
  </details>;
}

function CustomerInvoices({ ui, matchedSource }: { ui: OwnerUi; matchedSource?: string }) {
  const sources = ui.invoices.sources.filter((source) => source.customerId === ui.customerId), documents = ui.invoices.documents.filter((document) => document.customerId === ui.customerId);
  return <>
    <section className="extras__panel" aria-label="Current invoice balances"><h2>Current balances</h2>
      {ui.funds.invoices.filter((invoice) => invoice.customerId === ui.customerId).map((invoice) => <p key={invoice.versionId}><strong>{versionLabel(ui, invoice.versionId)}</strong> · {usd(invoice.outstandingCents)} outstanding · {usd(invoice.appliedCents)} funds applied{invoice.hold ? <><br />{invoice.hold}</> : null}</p>)}
      {!ui.funds.invoices.some((invoice) => invoice.customerId === ui.customerId) ? <p>No issued invoices yet.</p> : null}
      <p className="extras__quiet">Outstanding follows issued charges, credits and actual funds allocations. An issued document does not establish delivery or customer payment.</p>
    </section>
    <details className="extras__panel" open={matchedSource ? true : undefined}><summary>Review completed work · {sources.length}</summary>{sources.map((source) => <SourceReview key={source.id} ui={ui} sourceId={source.id} />)}{!sources.length ? <p>Bring completed work into invoicing above.</p> : null}</details>
    <details className="extras__panel" open={matchedSource ? true : undefined}><summary>Prepare an invoice</summary><DocumentEditor key={`new:${ui.customerId}:${matchedSource ?? ''}`} ui={ui} kind="invoice" suggestedSource={matchedSource} /></details>
    <section className="extras__panel" aria-label="Saved invoice documents"><h2>Documents and revisions</h2>{documents.map((document) => <DocumentRow key={document.id} ui={ui} document={document} />)}{!documents.length ? <p>No saved documents for this customer.</p> : null}</section>
    <ReplacementBundles ui={ui} />
    <FundsWorkspace ui={ui} />
  </>;
}

function SourceReview({ ui, sourceId }: { ui: OwnerUi; sourceId: string }) {
  const source = ui.invoices.sources.find((item) => item.id === sourceId)!, status = ui.invoices.sourceStatus.find((item) => item.sourceId === sourceId);
  const [reference, setReference] = useState('');
  return <section className="native-invoices__row"><h3>{source.title}</h3><p>{projectLabel(ui, source.projectId)} · {usd(source.grossCents)} accepted gross</p><p>Customer approval: {source.evidence.acceptanceReference}<br />Completion: {source.evidence.completionReference}</p>
    {status ? <p>Available to invoice: <strong>{usd(status.availableGrossCents)}</strong><br />Prepared reservations: {usd(status.reservedGrossCents)} · Issued charges: {usd(status.activeIssuedGrossCents)} · Permanently credited work: {usd(status.retiredGrossCents)}</p> : null}
    <details><summary>Original customer and earlier billing review</summary><p>{source.customerBindingBasis === 'original-quote' ? 'Customer retained from the accepted quote.' : 'Original customer confirmed by the owner from actual evidence.'}<br />Customer evidence: {source.customerBindingReference}<br />Earlier billing review: {source.adoptionReference}</p></details>
    {status?.hold ? <p role="status">{status.hold}</p> : null}<p>{status?.reviewFresh ? 'Work and current deposit history reviewed.' : 'Review current work and deposit history before preparing or issuing.'}</p>
    <form onSubmit={(event) => { event.preventDefault(); void ui.run(`review-work:${source.id}`, [reference, ui.invoices.stateHash], (key) => ui.invoicesTool.reviewSource(source.id, reference, key, ui.invoices.stateHash), 'Current work and funds review saved.'); }}>
      <Text label={`Current work review for ${source.title}`} value={reference} onChange={setReference} busy={ui.busy} maxLength={500} /><button className="morf__btn" type="submit" disabled={ui.busy || status?.eligible === false}>Save current work review</button>
    </form>
  </section>;
}

const legacyDecision: Record<LegacyPaymentReview['decision'], string> = { unverified: 'Still unverified', linked_funds: 'Linked to actual recorded funds', duplicate_claim: 'Duplicate reported claim', recorded_in_error: 'Recorded in error' };
function LegacyClaims({ ui }: { ui: OwnerUi }) {
  if (!ui.funds.legacyClaims.length) return null;
  return <details className="extras__panel" aria-label="Older reported payments"><summary>Older reported payments · {ui.funds.legacyClaims.length}</summary>
    <p>These older records report a paid status. They remain outside native collected totals. Review the original customer and evidence explicitly; a review creates no receipt, allocation or returned funds.</p>
    {ui.funds.legacyClaims.map((claim, index) => <LegacyClaim key={claim.id} ui={ui} claim={claim} label={claim.number || `Older claim ${index + 1}`} />)}
  </details>;
}
function LegacyClaim({ ui, claim, label }: { ui: OwnerUi; claim: LegacyPaymentClaim; label: string }) {
  const [customerId, setCustomerId] = useState(''), [decision, setDecision] = useState<LegacyPaymentReview['decision'] | ''>(''), [evidence, setEvidence] = useState(''), [links, setLinks] = useState<Record<string, string>>({}), [confirmed, setConfirmed] = useState(false);
  const history = ui.funds.legacyReviews.filter((review) => review.payApplicationId === claim.id);
  const tip = history.find((review) => !history.some((other) => other.supersedesReviewId === review.id));
  const funds = ui.funds.funds.filter((source) => source.fact.customerId === customerId);
  useEffect(() => { setConfirmed(false); }, [customerId, decision, evidence, links, claim.snapshotHash, ui.funds.stateHash]);
  return <section className="native-invoices__row"><h3>{label}</h3><p>{claim.currency === 'USD' && claim.amountCents !== null ? usd(claim.amountCents) : 'Reported amount needs supported-currency review'} · Reported period ending {claim.periodEndDate}</p>
    <p>{claim.review ? `${legacyDecision[claim.review.decision]} · ${claim.review.evidenceReference}` : 'Original customer and funds are unverified until an explicit evidence-backed review.'}</p>
    <form aria-label={`Review older payment ${label}`} onSubmit={(event) => {
      event.preventDefault(); if (!decision || !confirmed) return;
      void ui.run(`legacy-review:${claim.id}`, [customerId, decision, evidence, links, claim.snapshotHash, tip?.id, ui.funds.stateHash], (key) => ui.settlementsTool.reconcileLegacyPayment({ payApplicationId: claim.id, customerId, expectedSnapshotHash: claim.snapshotHash, decision, evidenceReference: evidence, fundsLinks: decision === 'linked_funds' ? Object.entries(links).filter(([, amount]) => amount.trim()).map(([ref, amount]) => {
        const source = funds.find((item) => keyOf(item.ref) === ref); if (!source) throw new Error('Choose the actual original funds for this customer.');
        return { ...source.ref, amountCents: moneyInput(amount), stateHash: source.fact.stateHash };
      }) : [], supersedesReviewId: tip?.id ?? null, confirmed: true }, ui.funds.stateHash, key), 'Older payment review saved. No receipt, allocation, return or native invoice settlement was created.');
    }}>
      <label>Original customer<select aria-label={`Original customer for ${label}`} required disabled={ui.busy || claim.currency !== 'USD'} value={customerId} onChange={(event) => { setCustomerId(event.target.value); setLinks({}); }}><option value="">Choose the customer established by original evidence</option>{ui.candidates.customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name}</option>)}</select></label>
      <label>Review decision<select aria-label={`Payment review decision for ${label}`} required disabled={ui.busy || claim.currency !== 'USD'} value={decision} onChange={(event) => { const value = event.target.value; setDecision(Object.hasOwn(legacyDecision, value) ? value as LegacyPaymentReview['decision'] : ''); setLinks({}); }}><option value="">Choose an explicit outcome</option>{Object.entries(legacyDecision).map(([value, text]) => <option key={value} value={value}>{text}</option>)}</select></label>
      {decision === 'linked_funds' ? <fieldset><legend>Actual funds supporting this historical claim</legend><p>Enter exact portions of existing funds. This links evidence; it does not receive or apply money.</p>{funds.map((source) => <Text key={keyOf(source.ref)} label={`Historical amount USD from ${fundsLabel(source)} for ${label}`} value={links[keyOf(source.ref)] ?? ''} onChange={(amount) => setLinks({ ...links, [keyOf(source.ref)]: amount })} busy={ui.busy} required={false} />)}{!funds.length ? <p>No actual recorded funds for the selected customer. Keep the claim unverified until actual evidence is recorded separately.</p> : null}</fieldset> : null}
      <Text label={`Original payment review evidence for ${label}`} value={evidence} onChange={setEvidence} busy={ui.busy || claim.currency !== 'USD'} maxLength={500} /><Check label={`I checked the original claim, customer and selected evidence for ${label}`} checked={confirmed} onChange={setConfirmed} busy={ui.busy || claim.currency !== 'USD'} /><button className="morf__btn" type="submit" disabled={ui.busy || claim.currency !== 'USD' || !customerId || !decision || !confirmed}>Save original payment review</button>
    </form>
    {history.length ? <details><summary>Earlier reviews</summary><ol>{history.map((review) => <li key={review.id}>{legacyDecision[review.decision]} · {review.current ? 'Current record reviewed' : 'Historical review'}<br />Customer: {ui.candidates.customers.find((customer) => customer.id === review.customerId)?.name ?? 'Original customer record'}<br />{review.evidenceReference}<br /><time dateTime={review.recordedAt}>{new Date(review.recordedAt).toLocaleString()}</time></li>)}</ol></details> : null}
  </section>;
}

interface HeaderForm { number: string; sellerName: string; sellerAddress: string; sellerEmail: string; sellerReference: string; customerName: string; customerAddress: string; customerEmail: string; customerReference: string; issuedOn: string; dueOn: string; terms: string; note: string }
function initialHeader(ui: OwnerUi, base?: InvoiceHeaderInput, newNumber = false): HeaderForm {
  const name = ui.candidates.customers.find((customer) => customer.id === ui.customerId)?.name ?? '';
  return { number: newNumber ? '' : base?.number ?? '', sellerName: base?.seller.name ?? '', sellerAddress: base?.seller.addressLines.join('\n') ?? '', sellerEmail: base?.seller.email ?? '', sellerReference: base?.seller.reference ?? '', customerName: base?.customer.name ?? name, customerAddress: base?.customer.addressLines.join('\n') ?? '', customerEmail: base?.customer.email ?? '', customerReference: base?.customer.reference ?? '', issuedOn: base?.issuedOn ?? localCalendarDay(), dueOn: base?.dueOn ?? '', terms: base?.terms ?? '', note: base?.note ?? '' };
}
function headerInput(header: HeaderForm, customerId: string): InvoiceHeaderInput {
  return { number: header.number, customerId, seller: { name: header.sellerName, addressLines: header.sellerAddress.split('\n').filter((line) => line.trim()), email: header.sellerEmail, reference: header.sellerReference }, customer: { name: header.customerName, addressLines: header.customerAddress.split('\n').filter((line) => line.trim()), email: header.customerEmail, reference: header.customerReference }, issuedOn: header.issuedOn, dueOn: header.dueOn, terms: header.terms, note: header.note };
}
function HeaderFields({ value, set, busy, prefix = '', fixedNumber = false }: { value: HeaderForm; set: (value: HeaderForm) => void; busy: boolean; prefix?: string; fixedNumber?: boolean }) {
  const field = (name: keyof HeaderForm, label: string, options: { required?: boolean; multiline?: boolean; type?: string; maxLength?: number } = {}) => <Text key={name} label={`${prefix}${label}`} value={value[name]} onChange={(next) => set({ ...value, [name]: next })} busy={busy || name === 'number' && fixedNumber} {...options} />;
  return <><div className="native-invoices__grid">{field('number', 'Document number', { maxLength: 80 })}{field('issuedOn', 'Issue date', { type: 'date' })}{field('dueOn', 'Due date', { type: 'date' })}</div>
    <details open><summary>Seller and customer details saved on this version</summary><div className="native-invoices__grid"><fieldset><legend>Seller</legend>{field('sellerName', 'Seller name', { maxLength: 200 })}{field('sellerAddress', 'Seller address', { multiline: true, required: false })}{field('sellerEmail', 'Seller email', { type: 'email', required: false, maxLength: 254 })}{field('sellerReference', 'Seller business reference', { maxLength: 200 })}</fieldset>
      <fieldset><legend>Customer</legend>{field('customerName', 'Customer name on document', { maxLength: 200 })}{field('customerAddress', 'Customer address', { multiline: true, required: false })}{field('customerEmail', 'Customer email on document', { type: 'email', required: false, maxLength: 254 })}{field('customerReference', 'Customer reference on document', { maxLength: 200 })}</fieldset></div></details>
    {field('terms', 'Payment terms', { multiline: true, maxLength: 2000 })}{field('note', 'Document note', { multiline: true, required: false, maxLength: 2000 })}</>;
}
interface AmountForm { gross: string; net: string; tax: string; taxReference: string }
const emptyAmounts = (): AmountForm => ({ gross: '', net: '', tax: '', taxReference: '' });
const amountForm = (value: { grossCents: number; netCents: number; taxCents: number; taxReference: string }): AmountForm => ({ gross: centsToMajor(value.grossCents), net: centsToMajor(value.netCents), tax: centsToMajor(value.taxCents), taxReference: value.taxReference });
const amountInput = (value: AmountForm) => ({ grossCents: moneyInput(value.gross), netCents: moneyInput(value.net, false), taxCents: moneyInput(value.tax, false), taxReference: value.taxReference });
function AmountFields({ value, set, label, busy }: { value: AmountForm; set: (value: AmountForm) => void; label: string; busy: boolean }) {
  return <><div className="native-invoices__grid"><Text label={`${label} gross USD`} value={value.gross} onChange={(gross) => set({ ...value, gross })} busy={busy} /><Text label={`${label} net USD`} value={value.net} onChange={(net) => set({ ...value, net })} busy={busy} /><Text label={`${label} included tax USD`} value={value.tax} onChange={(tax) => set({ ...value, tax })} busy={busy} /></div><Text label={`${label} tax treatment evidence`} value={value.taxReference} onChange={(taxReference) => set({ ...value, taxReference })} busy={busy} maxLength={500} /></>;
}
interface ItemForm extends AmountForm { sourceId: string; description: string }
function WorkLines({ ui, items, set, prefix = '', revising = false, replacing = false }: { ui: OwnerUi; items: ItemForm[]; set: (items: ItemForm[]) => void; prefix?: string; revising?: boolean; replacing?: boolean }) {
  return <fieldset><legend>{prefix}Completed work and billing portions</legend><p>Use a full or partial amount of completed work. Net plus included tax must equal its agreed gross portion. Enter a tax treatment reference even when tax is zero.</p>
    {ui.invoices.sources.filter((source) => source.customerId === ui.customerId).map((source) => {
      const row = items.find((item) => item.sourceId === source.id), label = `${prefix}${source.title}`, status = ui.invoices.sourceStatus.find((item) => item.sourceId === source.id);
      return <section key={source.id} className="native-invoices__line"><Check label={`Include ${label}`} checked={!!row} busy={ui.busy || !row && !revising && !replacing && (!status?.eligible || status.availableGrossCents === 0)} onChange={(checked) => set(checked ? [...items, { sourceId: source.id, description: source.title, ...emptyAmounts(), gross: status && status.availableGrossCents > 0 ? centsToMajor(status.availableGrossCents) : '' }] : items.filter((item) => item.sourceId !== source.id))} />
        <p className="extras__quiet">{projectLabel(ui, source.projectId)} · Original accepted gross {usd(source.grossCents)}{status ? ` · Currently available ${usd(status.availableGrossCents)}` : ''}. {revising ? 'Saving a revision releases only this document’s earlier reservation.' : replacing ? 'A linked replacement can reuse only the exact work covered by its reviewed credit.' : 'Existing reservations and issued amounts are checked again when saved.'}</p>
        {row ? <><Text label={`${label} description`} value={row.description} onChange={(description) => set(items.map((item) => item === row ? { ...row, description } : item))} busy={ui.busy} multiline maxLength={2000} /><AmountFields label={label} value={row} set={(amounts) => set(items.map((item) => item === row ? { ...row, ...amounts } : item))} busy={ui.busy} /></> : null}
      </section>;
    })}
  </fieldset>;
}
function DepositFields({ ui, selected, set, prefix = '' }: { ui: OwnerUi; selected: Record<string, string>; set: (value: Record<string, string>) => void; prefix?: string }) {
  return <details><summary>{prefix}Apply recorded project deposits on the document</summary><p>Enter each reviewed deposit portion explicitly. Original project restrictions and current remaining funds are checked before issue.</p>{ui.invoices.depositBudgets.filter((budget) => budget.customerId === ui.customerId).map((budget, index) => {
    const source = ui.invoices.sources.find((item) => item.id === budget.sourceId), funds = ui.funds.funds.find((item) => item.ref.kind === 'job_deposit' && item.ref.id === budget.depositId);
    return <div key={budget.id}><p>{source?.title ?? 'Completed work'} · {projectLabel(ui, budget.projectId)} · Original budget {usd(budget.originalAmountCents)}{funds ? ` · ${fundsLabel(funds)} · Currently unapplied ${usd(funds.unappliedCents)}` : ''}</p><Text label={`${prefix}Printed deposit ${index + 1} for ${source?.title ?? 'completed work'} in USD`} value={selected[budget.id] ?? ''} onChange={(value) => set({ ...selected, [budget.id]: value })} required={false} busy={ui.busy} /></div>;
  })}</details>;
}
const depositInput = (selected: Record<string, string>): InvoiceDepositInput[] => Object.entries(selected).filter(([, value]) => value.trim()).map(([budgetId, value]) => ({ budgetId, amountCents: moneyInput(value) }));

interface AdjustmentForm extends AmountForm { targetId: string; versionId: string }
function AdjustmentLines({ ui, kind, rows, set, target, replacement = false }: { ui: OwnerUi; kind: 'credit_note' | 'debit_note'; rows: AdjustmentForm[]; set: (rows: AdjustmentForm[]) => void; target?: InvoiceView; replacement?: boolean }) {
  const documents = ui.invoices.documents.filter((doc) => doc.customerId === ui.customerId && doc.state === 'issued' && doc.kind === (kind === 'credit_note' ? 'invoice' : 'credit_note') && (!target || doc.id === target.id));
  return <fieldset><legend>{replacement ? 'Charges being replaced' : kind === 'credit_note' ? 'Charges to credit' : 'Permanent credits to correct'}</legend>
    <p>{replacement ? 'This linked credit offsets only the reviewed replacement documents. Any credited work left out of the replacement is retired from further billing. No money is returned.' : kind === 'credit_note' ? 'A permanent credit reduces the charge and retires that work from further billing. It does not return money.' : 'A debit note restores a mistaken permanent credit within the original accepted charge. Earlier documents stay in history.'}</p>
    {documents.map((document) => { const version = current(document); const parts = kind === 'credit_note' ? version.payload.items : version.payload.credits.filter((credit) => credit.disposition === 'permanent-relief');
      return parts.map((part) => { const row = rows.find((item) => item.targetId === part.id), label = `${document.number} · ${part.description}`;
        return <section className="native-invoices__line" key={part.id}><Check label={`Adjust ${label}`} checked={!!row} busy={ui.busy} onChange={(checked) => set(checked ? [...rows, { targetId: part.id, versionId: version.id, ...emptyAmounts() }] : rows.filter((item) => item.targetId !== part.id))} /><p>Original portion {usd(part.grossCents)}; remaining credit and tax capacity are checked when saved.</p>{row ? <AmountFields label={label} value={row} set={(value) => set(rows.map((item) => item === row ? { ...row, ...value } : item))} busy={ui.busy} /> : null}</section>;
      });
    })}
  </fieldset>;
}

function DocumentEditor({ ui, kind, document, target, replacement = false, suggestedSource }: { ui: OwnerUi; kind: Kind; document?: InvoiceView; target?: InvoiceView; replacement?: boolean; suggestedSource?: string }) {
  const prior = document ? current(document).payload : target ? current(target).payload : undefined;
  const [header, setHeader] = useState(() => initialHeader(ui, prior, !document)), [replacementHeader, setReplacementHeader] = useState(() => initialHeader(ui, prior, true));
  const [items, setItems] = useState<ItemForm[]>(() => {
    if (document) return current(document).payload.items.map((item) => ({ sourceId: item.sourceId, description: item.description, ...amountForm(item) }));
    const source = ui.invoices.sources.find((item) => item.id === suggestedSource && item.customerId === ui.customerId);
    const status = ui.invoices.sourceStatus.find((item) => item.sourceId === source?.id);
    return source && status?.eligible && status.availableGrossCents > 0 ? [{ ...emptyAmounts(), sourceId: source.id, description: source.title, gross: centsToMajor(status.availableGrossCents) }] : [];
  });
  const [replacementItems, setReplacementItems] = useState<ItemForm[]>([]), [deposits, setDeposits] = useState<Record<string, string>>(() => document ? Object.fromEntries(current(document).payload.deposits.map((part) => [part.budgetId, centsToMajor(part.amountCents)])) : {});
  const [replacementDeposits, setReplacementDeposits] = useState<Record<string, string>>({}), [release, setRelease] = useState<Record<string, string>>(() => document ? Object.fromEntries(current(document).payload.depositReleases.map((part) => [part.depositPortionId, centsToMajor(part.amountCents)])) : {}), [reference, setReference] = useState('');
  const [adjustments, setAdjustments] = useState<AdjustmentForm[]>(() => !document ? [] : kind === 'credit_note' ? current(document).payload.credits.map((part) => ({ targetId: part.targetItemId, versionId: part.targetVersionId, ...amountForm(part) })) : current(document).payload.debits.map((part) => ({ targetId: part.creditPortionId, versionId: part.targetVersionId, ...amountForm(part) })));
  const toItems = (values: ItemForm[]): InvoiceItemInput[] => values.map((item) => ({ sourceId: item.sourceId, description: item.description, ...amountInput(item) }));
  return <form aria-label={document ? `Revise ${document.number}` : replacement ? 'Prepare replacement invoice' : `Prepare ${kindLabel(kind).toLowerCase()}`} onSubmit={(event) => {
    event.preventDefault();
    void ui.run(document ? `revise:${document.id}` : replacement ? 'prepare-replacement' : `prepare:${kind}`, [header, items, deposits, adjustments, release, replacementHeader, replacementItems, replacementDeposits, reference, ui.invoices.stateHash], async (key) => {
      const base = headerInput(header, ui.customerId);
      if (kind === 'invoice') {
        const input: PrepareInvoiceInput = { ...base, items: toItems(items), deposits: depositInput(deposits) };
        return document ? ui.invoicesTool.revisePreparedInvoice(document.id, input, key, ui.invoices.stateHash) : ui.invoicesTool.prepareInvoice(input, key, ui.invoices.stateHash);
      }
      if (kind === 'credit_note') {
        const credits: InvoiceCreditInput[] = adjustments.map((row) => ({ targetVersionId: row.versionId, targetItemId: row.targetId, ...amountInput(row), disposition: 'permanent-relief' }));
        const input: PrepareCreditInput = { ...base, credits, depositReleases: Object.entries(release).filter(([, value]) => value.trim()).map(([depositPortionId, value]) => ({ depositPortionId, amountCents: moneyInput(value) })) };
        if (replacement) return ui.invoicesTool.prepareReplacement({ credits: { ...input, credits: input.credits.map(({ disposition: _disposition, ...credit }) => credit) }, invoices: [{ ...headerInput(replacementHeader, ui.customerId), items: toItems(replacementItems), deposits: depositInput(replacementDeposits) }], reference }, key, ui.invoices.stateHash);
        return document ? ui.invoicesTool.revisePreparedInvoice(document.id, input, key, ui.invoices.stateHash) : ui.invoicesTool.prepareCredit(input, key, ui.invoices.stateHash);
      }
      const debits: InvoiceDebitInput[] = adjustments.map((row) => ({ creditPortionId: row.targetId, ...amountInput(row) })), input: PrepareDebitInput = { ...base, debits };
      return document ? ui.invoicesTool.revisePreparedInvoice(document.id, input, key, ui.invoices.stateHash) : ui.invoicesTool.prepareDebitReversal(input, key, ui.invoices.stateHash);
    }, replacement ? 'Replacement documents saved together for review. Original issued documents remain unchanged.' : 'Document version saved. Inspect its exact text before issuing.');
  }}>
    <HeaderFields value={header} set={setHeader} busy={ui.busy} fixedNumber={!!document} prefix={replacement ? 'Credit ' : ''} />
    {kind === 'invoice' ? <><WorkLines ui={ui} items={items} set={setItems} revising={!!document} /><DepositFields ui={ui} selected={deposits} set={setDeposits} /></> : <AdjustmentLines ui={ui} kind={kind} rows={adjustments} set={setAdjustments} target={target} replacement={replacement} />}
    {kind === 'credit_note' ? <details><summary>Release original printed deposit portions</summary><p>This releases document deposit capacity for the correction. It creates no returned funds and preserves the original printed document.</p>{ui.invoices.documents.filter((doc) => doc.customerId === ui.customerId && doc.state === 'issued' && doc.kind === 'invoice' && (!target || target.id === doc.id)).flatMap((doc) => current(doc).payload.deposits.map((portion, index) => <Text key={portion.id} label={`Release deposit ${index + 1} from ${doc.number} in USD`} value={release[portion.id] ?? ''} onChange={(value) => setRelease({ ...release, [portion.id]: value })} required={false} busy={ui.busy} />))}</details> : null}
    {replacement ? <fieldset><legend>Replacement invoice</legend><HeaderFields value={replacementHeader} set={setReplacementHeader} busy={ui.busy} prefix="Replacement " /><WorkLines ui={ui} items={replacementItems} set={setReplacementItems} prefix="Replacement " replacing /><DepositFields ui={ui} selected={replacementDeposits} set={setReplacementDeposits} prefix="Replacement " /><Text label="Reason and evidence for replacement" value={reference} onChange={setReference} busy={ui.busy} maxLength={500} /></fieldset> : null}
    <button className="morf__btn" type="submit" disabled={ui.busy || (kind === 'invoice' ? !items.length : !adjustments.length) || replacement && !replacementItems.length}>{document ? 'Save new prepared revision' : replacement ? 'Prepare linked replacement documents' : `Save prepared ${kindLabel(kind).toLowerCase()}`}</button>
  </form>;
}

function StoredDocument({ version }: { version: InvoiceVersion }) {
  const bytes = useMemo(() => invoiceDocumentBytes(version), [version]), html = useMemo(() => new TextDecoder().decode(bytes), [bytes]);
  const download = () => {
    const blob = new Blob([Uint8Array.from(bytes)], { type: version.mediaType }), url = URL.createObjectURL(blob), anchor = document.createElement('a');
    anchor.href = url; anchor.download = `${version.payload.number.replace(/[^A-Za-z0-9._-]/g, '-')}-v${version.revision}.html`; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return <div className="native-invoices__document"><p>{kindLabel(version.payload.kind)} {version.payload.number} · Version {version.revision} · Gross {usd(version.payload.grossCents)}{version.payload.kind === 'invoice' ? ` · Saved amount after listed deposits ${usd(version.payload.balanceAtIssueCents)}` : ''}</p><button className="morf__btn" type="button" onClick={download}>Download saved document</button><iframe title={`Saved ${kindLabel(version.payload.kind).toLowerCase()} ${version.payload.number} version ${version.revision}`} loading="lazy" sandbox="" srcDoc={html} /></div>;
}

interface PlanRow { key: string; versionId: string; projectId: string; fundsKey: string; portionId: string; amount: string }
interface PlanForm { reversals: Record<string, string>; allocations: PlanRow[]; evidence: string; remainders: Record<string, string> }
const emptyPlan = (): PlanForm => ({ reversals: {}, allocations: [], evidence: '', remainders: {} });
function planInput(ui: OwnerUi, plan: PlanForm): InvoiceFundsAdjustmentPlan {
  return { reversals: Object.entries(plan.reversals).filter(([, amount]) => amount.trim()).map(([allocationId, amount]) => ({ allocationId, amountCents: moneyInput(amount), evidenceReference: plan.evidence })), allocations: plan.allocations.map((row) => {
    const source = ui.funds.funds.find((funds) => keyOf(funds.ref) === row.fundsKey);
    if (!source) throw new Error('Choose the original recorded funds for each application.');
    return { invoiceVersionId: row.versionId, projectId: row.projectId, ...(source.ref.kind === 'receipt' ? { receiptId: source.ref.id } : { depositId: source.ref.id }), ...(row.portionId ? { depositPortionId: row.portionId } : {}), amountCents: moneyInput(row.amount), evidenceReference: plan.evidence };
  }) };
}
function affectedFunds(ui: OwnerUi, plan: PlanForm, extra: FundsRef[] = []): FundsBalance[] {
  const keys = new Set([...extra.map(keyOf), ...plan.allocations.map((row) => row.fundsKey)]);
  for (const [id, amount] of Object.entries(plan.reversals)) if (amount.trim()) {
    const allocation = ui.funds.allocations.find((item) => item.id === id);
    if (allocation) keys.add(keyOf({ kind: allocation.receiptId ? 'receipt' : 'job_deposit', id: allocation.receiptId ?? allocation.depositId! }));
  }
  return ui.funds.funds.filter((funds) => keys.has(keyOf(funds.ref)));
}
function availablePlan(ui: OwnerUi, form: PlanForm, extra: FundsRef[] = []): AvailableFundsPlan {
  return { ...planInput(ui, form), unappliedAfter: affectedFunds(ui, form, extra).map((funds) => ({ funds: funds.ref, amountCents: moneyInput(form.remainders[keyOf(funds.ref)] ?? '', false) })) };
}
function PlanFields({ ui, value, set, remainders = false, extra = [], includePrepared = false }: { ui: OwnerUi; value: PlanForm; set: (value: PlanForm) => void; remainders?: boolean; extra?: FundsRef[]; includePrepared?: boolean }) {
  const funds = ui.funds.funds.filter((item) => item.fact.customerId === ui.customerId), documents = ui.invoices.documents.filter((doc) => doc.customerId === ui.customerId && doc.kind === 'invoice' && (doc.state === 'issued' || includePrepared && doc.state === 'prepared'));
  const allocations = ui.funds.allocations.filter((allocation) => allocation.activeCents > 0 && ui.funds.invoices.some((invoice) => invoice.versionId === allocation.invoiceVersionId && invoice.customerId === ui.customerId));
  const updateRow = (row: PlanRow, patch: Partial<PlanRow>) => set({ ...value, allocations: value.allocations.map((item) => item === row ? { ...row, ...patch } : item) });
  return <details className="native-invoices__plan"><summary>Review funds applications and releases</summary><p>Choose exact applications to release or add. A release leaves money on the original customer receipt or restricted project deposit; it is not a bank refund.</p>
    {allocations.length ? <details><summary>Release existing applications</summary>{allocations.map((allocation) => {
      const source = funds.find((item) => item.ref.id === (allocation.receiptId ?? allocation.depositId));
      return <div key={allocation.id}><p>{versionLabel(ui, allocation.invoiceVersionId)} · {projectLabel(ui, allocation.projectId)} · {source ? fundsLabel(source) : 'Original funds'} · {usd(allocation.activeCents)} currently applied</p><Text label={`Release application to ${versionLabel(ui, allocation.invoiceVersionId)} from ${source ? fundsLabel(source) : 'original funds'}`} value={value.reversals[allocation.id] ?? ''} onChange={(amount) => set({ ...value, reversals: { ...value.reversals, [allocation.id]: amount } })} busy={ui.busy} required={false} /></div>;
    })}</details> : null}
    {value.allocations.map((row, index) => {
      const document = documents.find((doc) => current(doc).id === row.versionId), version = document ? current(document) : null;
      const projects = [...new Set(version?.payload.items.map((item) => item.projectId) ?? [])], selectedFunds = funds.find((item) => keyOf(item.ref) === row.fundsKey);
      return <fieldset key={row.key}><legend>New funds application {index + 1}</legend><label>Invoice<select aria-label={`Application ${index + 1} invoice`} required value={row.versionId} disabled={ui.busy} onChange={(event) => updateRow(row, { versionId: event.target.value, projectId: '', portionId: '' })}><option value="">Choose an invoice version</option>{documents.map((doc) => <option key={doc.id} value={current(doc).id}>{doc.number} · version {current(doc).revision} · {doc.state}</option>)}</select></label>
        <label>Project<select aria-label={`Application ${index + 1} project`} required value={row.projectId} disabled={ui.busy} onChange={(event) => updateRow(row, { projectId: event.target.value, portionId: '' })}><option value="">Choose the billed project</option>{projects.map((id) => <option key={id} value={id}>{projectLabel(ui, id)}</option>)}</select></label>
        <label>Recorded funds<select aria-label={`Application ${index + 1} funds`} required value={row.fundsKey} disabled={ui.busy} onChange={(event) => updateRow(row, { fundsKey: event.target.value, portionId: '' })}><option value="">Choose original funds</option>{funds.map((source) => <option key={keyOf(source.ref)} value={keyOf(source.ref)}>{fundsLabel(source)} · {usd(source.unappliedCents)} unapplied</option>)}</select></label>
        {selectedFunds?.ref.kind === 'job_deposit' ? <label>Printed deposit portion<select aria-label={`Application ${index + 1} printed deposit portion`} value={row.portionId} disabled={ui.busy} onChange={(event) => updateRow(row, { portionId: event.target.value })}><option value="">Additional restricted funds without a printed portion</option>{version?.payload.deposits.filter((portion) => portion.depositId === selectedFunds.ref.id && portion.projectId === row.projectId).map((portion, n) => <option key={portion.id} value={portion.id}>Declared deposit {n + 1} · {usd(portion.amountCents)}</option>)}</select></label> : null}
        <Text label={`Application ${index + 1} amount USD`} value={row.amount} onChange={(amount) => updateRow(row, { amount })} busy={ui.busy} /><button className="morf__btn" type="button" disabled={ui.busy} onClick={() => set({ ...value, allocations: value.allocations.filter((item) => item !== row) })}>Remove application</button>
      </fieldset>;
    })}
    <button className="morf__btn" type="button" disabled={ui.busy || !funds.length || !documents.length} onClick={() => set({ ...value, allocations: [...value.allocations, { key: crypto.randomUUID(), versionId: '', projectId: '', fundsKey: '', portionId: '', amount: '' }] })}>Add funds application</button>
    <Text label="Funds application review evidence" value={value.evidence} onChange={(evidence) => set({ ...value, evidence })} busy={ui.busy} required={value.allocations.length > 0 || Object.values(value.reversals).some((amount) => amount.trim())} maxLength={500} />
    {remainders ? affectedFunds(ui, value, extra).map((source) => <Text key={keyOf(source.ref)} label={`Unapplied USD after this change for ${fundsLabel(source)}`} value={value.remainders[keyOf(source.ref)] ?? ''} onChange={(amount) => set({ ...value, remainders: { ...value.remainders, [keyOf(source.ref)]: amount } })} busy={ui.busy} />) : null}
  </details>;
}

function DocumentRow({ ui, document }: { ui: OwnerUi; document: InvoiceView }) {
  const [versionId, setVersionId] = useState(document.currentVersionId), [reference, setReference] = useState('');
  const version = document.versions.find((item) => item.id === versionId) ?? current(document);
  useEffect(() => { setVersionId(document.currentVersionId); }, [document.currentVersionId]);
  return <details className="native-invoices__row"><summary>{kindLabel(document.kind)} {document.number} · {document.state} · {usd(current(document).payload.grossCents)}</summary>
    <label>Saved version<select aria-label={`Saved version of ${document.number}`} value={version.id} onChange={(event) => setVersionId(event.target.value)}>{document.versions.map((item) => <option key={item.id} value={item.id}>Version {item.revision} · {new Date(item.createdAt).toLocaleString()}</option>)}</select></label>
    <StoredDocument version={version} />
    <details><summary>Document history</summary><ol>{document.history.map((event, index) => <li key={index}>{({ prepared: 'Prepared', revised: 'Saved revision', cancelled: 'Cancelled', issued: 'Issued' } as Record<string, string>)[event.kind] ?? 'Recorded action'} · Version {document.versions.find((item) => item.id === event.versionId)?.revision}<br />{event.reference}<br /><time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time></li>)}</ol></details>
    {document.issue ? <p>Issued version {current(document).revision} · Evidence: {document.issue.evidenceReference}. Delivery and payment are recorded separately.</p> : null}
    {document.state === 'prepared' && !version.payload.replacementId ? <>{version.id === document.currentVersionId ? <IssueDocument ui={ui} version={version} /> : <p>Select the current prepared version to review and issue it.</p>}<details><summary>Revise this prepared document</summary><DocumentEditor key={document.currentVersionId} ui={ui} kind={document.kind} document={document} /></details><form onSubmit={(event) => { event.preventDefault(); void ui.run(`cancel:${document.id}`, [reference, ui.invoices.stateHash], (key) => ui.invoicesTool.cancelPrepared(document.id, reference, key, ui.invoices.stateHash), 'Prepared document cancelled. Its number, saved versions and history remain retained.'); }}><Text label={`Cancellation evidence for ${document.number}`} value={reference} onChange={setReference} busy={ui.busy} maxLength={500} /><button className="morf__btn" type="submit" disabled={ui.busy}>Cancel prepared document</button></form></> : null}
    {document.state === 'issued' && document.kind === 'invoice' ? <><details><summary>Prepare a permanent credit</summary><DocumentEditor ui={ui} kind="credit_note" target={document} /></details><details><summary>Correct with a replacement invoice</summary><DocumentEditor ui={ui} kind="credit_note" target={document} replacement /></details></> : null}
    {document.state === 'issued' && document.kind === 'credit_note' ? <details><summary>Correct a mistaken permanent credit</summary><DocumentEditor ui={ui} kind="debit_note" target={document} /></details> : null}
  </details>;
}
function IssueDocument({ ui, version }: { ui: OwnerUi; version: InvoiceVersion }) {
  const [preview, setPreview] = useState<InvoiceIssuePreview | null>(null), [reference, setReference] = useState(''), [confirmed, setConfirmed] = useState(false), [plan, setPlan] = useState<PlanForm>(emptyPlan);
  useEffect(() => { setPreview(null); setConfirmed(false); }, [version.id, ui.invoices.stateHash, ui.funds.stateHash, plan]);
  useEffect(() => { setConfirmed(false); }, [reference]);
  return <section aria-label={`Issue ${version.payload.number}`}>
    <PlanFields ui={ui} value={plan} set={setPlan} includePrepared />
    <button className="morf__btn" type="button" disabled={ui.busy} onClick={() => void ui.run(`preview:${version.id}`, [], async () => { setPreview(await ui.invoicesTool.previewIssue(version.id)); }, 'Exact saved version checked. Review its document and funds plan before issuing.')}>Review exact version for issue</button>
    {preview ? <div className="native-invoices__review"><h3>Issue {preview.version.payload.number}, version {preview.version.revision}</h3><p>{usd(preview.version.payload.grossCents)} gross · {usd(preview.version.payload.balanceAtIssueCents)} saved balance at issue</p>{preview.holds.map((hold, index) => <p role="status" key={index}>{hold}</p>)}
      <form onSubmit={(event) => { event.preventDefault(); if (!confirmed || !preview.eligible) return; void ui.run(`issue:${version.id}`, [reference, plan, preview.stateHash, preview.fundsStateHash], (key) => ui.invoicesTool.issue({ versionId: preview.version.id, expectedFundsStateHash: preview.fundsStateHash, evidenceReference: reference, confirmed: true, fundsPlan: planInput(ui, plan) }, key, preview.stateHash), 'Exact reviewed version issued. The saved document and prior versions remain unchanged.'); }}>
        <Text label={`Issue evidence for ${version.payload.number}`} value={reference} onChange={setReference} busy={ui.busy} maxLength={500} /><Check label={`I reviewed saved version ${version.revision} of ${version.payload.number} and its funds plan`} checked={confirmed} onChange={setConfirmed} busy={ui.busy} /><button className="morf__btn morf__btn--primary" type="submit" disabled={ui.busy || !preview.eligible || !confirmed}>Issue exact reviewed version</button>
      </form>
    </div> : null}
  </section>;
}

function ReplacementBundles({ ui }: { ui: OwnerUi }) {
  return <>{ui.invoices.replacements.filter((bundle) => [...bundle.creditVersionIds, ...bundle.invoiceVersionIds].some((id) => ui.invoices.documents.some((doc) => doc.customerId === ui.customerId && doc.versions.some((version) => version.id === id)))).map((bundle) => <ReplacementReview key={bundle.id} ui={ui} replacementId={bundle.id} />)}</>;
}
function ReplacementReview({ ui, replacementId }: { ui: OwnerUi; replacementId: string }) {
  const bundle = ui.invoices.replacements.find((item) => item.id === replacementId)!, ids = [...bundle.creditVersionIds, ...bundle.invoiceVersionIds];
  const versions = ids.flatMap((id) => ui.invoices.documents.flatMap((doc) => doc.versions.filter((version) => version.id === id)));
  const prepared = ids.every((id) => ui.invoices.documents.some((doc) => doc.state === 'prepared' && doc.currentVersionId === id));
  const cancelled = ids.every((id) => ui.invoices.documents.some((doc) => doc.state === 'cancelled' && doc.currentVersionId === id));
  const [reference, setReference] = useState(''), [cancellation, setCancellation] = useState(''), [confirmed, setConfirmed] = useState(false), [plan, setPlan] = useState<PlanForm>(emptyPlan), [previews, setPreviews] = useState<InvoiceIssuePreview[]>([]);
  useEffect(() => { setConfirmed(false); setPreviews([]); }, [ui.invoices.stateHash, ui.funds.stateHash, plan]);
  useEffect(() => { setConfirmed(false); }, [reference]);
  const reviewReady = previews.length === ids.length && previews.every((preview) => preview.eligible && preview.stateHash === ui.invoices.stateHash && preview.fundsStateHash === previews[0]!.fundsStateHash);
  return <details className="extras__panel"><summary>Linked replacement · {versions.map((version) => version.payload.number).join(' + ')} · {prepared ? 'Prepared' : cancelled ? 'Cancelled' : 'Issued'}</summary><p>Reason: {bundle.reference}</p>{versions.map((version) => <StoredDocument key={version.id} version={version} />)}
    {prepared ? <form onSubmit={(event) => { event.preventDefault(); if (!confirmed || !reviewReady) return; void ui.run(`commit-replacement:${replacementId}`, [reference, plan, previews[0]!.stateHash, previews[0]!.fundsStateHash], (key) => ui.invoicesTool.commitReplacement({ replacementId, expectedFundsStateHash: previews[0]!.fundsStateHash, evidenceReference: reference, confirmed: true, fundsPlan: planInput(ui, plan) }, key, previews[0]!.stateHash), 'Linked credit and replacement issued together. Original documents and funds history remain retained.'); }}><PlanFields ui={ui} value={plan} set={setPlan} includePrepared />
      <button className="morf__btn" type="button" disabled={ui.busy} onClick={() => void ui.run(`preview-replacement:${replacementId}`, [], async () => setPreviews(await Promise.all(ids.map((id) => ui.invoicesTool.previewIssue(id)))), 'Every saved replacement member checked against current work and funds.')}>Review exact replacement versions</button>
      {previews.flatMap((preview) => preview.holds).map((hold, index) => <p role="status" key={index}>{hold}</p>)}
      <Text label="Replacement issue evidence" value={reference} onChange={setReference} busy={ui.busy} maxLength={500} /><Check label="I reviewed every saved replacement document and the exact funds transfer plan" checked={confirmed} onChange={setConfirmed} busy={ui.busy || !reviewReady} /><button className="morf__btn" type="submit" disabled={ui.busy || !reviewReady || !confirmed}>Issue linked replacement documents</button></form> : null}
    {prepared ? <form onSubmit={(event) => { event.preventDefault(); void ui.run(`cancel-replacement:${replacementId}`, [cancellation, ui.invoices.stateHash], (key) => ui.invoicesTool.cancelPrepared(versions[0]!.documentId, cancellation, key, ui.invoices.stateHash), 'Prepared replacement cancelled together. All saved documents and reserved numbers remain in history.'); }}><Text label="Prepared replacement cancellation evidence" value={cancellation} onChange={setCancellation} busy={ui.busy} maxLength={500} /><button className="morf__btn" type="submit" disabled={ui.busy}>Cancel prepared replacement together</button></form> : null}
  </details>;
}

interface ActualForm { amount: string; source: string; transactionReference: string; evidenceReference: string; date: string; confirmed: boolean }
const emptyActual = (): ActualForm => ({ amount: '', source: '', transactionReference: '', evidenceReference: '', date: '', confirmed: false });
function actualInput(value: ActualForm): RecordedInvoiceFunds { return { amountCents: moneyInput(value.amount), source: value.source, transactionReference: value.transactionReference, evidenceReference: value.evidenceReference, date: value.date, confirmed: value.confirmed }; }
function ActualFields({ value, set, busy, prefix, correction = false }: { value: ActualForm; set: (value: ActualForm) => void; busy: boolean; prefix: string; correction?: boolean }) {
  const change = (patch: Partial<ActualForm>) => set({ ...value, ...patch, confirmed: false });
  return <><div className="native-invoices__grid"><Text label={`${prefix} amount USD`} value={value.amount} onChange={(amount) => change({ amount })} busy={busy} /><Text label={`${prefix} actual date`} value={value.date} onChange={(date) => change({ date })} busy={busy} type="date" /></div><Text label={`${prefix} bank or service`} value={value.source} onChange={(source) => change({ source })} busy={busy} maxLength={120} /><Text label={`${prefix} transaction reference`} value={value.transactionReference} onChange={(transactionReference) => change({ transactionReference })} busy={busy} maxLength={200} /><Text label={`${prefix} evidence reference`} value={value.evidenceReference} onChange={(evidenceReference) => change({ evidenceReference })} busy={busy} maxLength={500} /><Check label={correction ? 'I checked that these corrected details match the actual evidence' : `I checked the evidence: this money was actually ${prefix === 'Received funds' ? 'received' : 'returned'}`} checked={value.confirmed} onChange={(confirmed) => set({ ...value, confirmed })} busy={busy} /></>;
}

function FundsWorkspace({ ui }: { ui: OwnerUi }) {
  const funds = ui.funds.funds.filter((source) => source.fact.customerId === ui.customerId), facts = ui.funds.facts.filter((fact) => fact.customerId === ui.customerId);
  return <section className="extras__panel" aria-label="Customer funds"><h2>Customer funds</h2><p>Record money already received or returned. These are owner-recorded facts; no payment, refund or bank verification is performed here.</p>
    <h3>Unapplied customer credit</h3>{funds.filter((source) => source.ref.kind === 'receipt').map((source) => <p key={source.ref.id}>{fundsLabel(source)} · <strong>{usd(source.unappliedCents)} available</strong> · {usd(source.appliedCents)} applied · {usd(source.returnedCents)} returned</p>)}{!funds.some((source) => source.ref.kind === 'receipt') ? <p>No ordinary customer receipts recorded.</p> : null}
    <details><summary>Restricted project deposits</summary>{funds.filter((source) => source.ref.kind === 'job_deposit').map((source) => <p key={source.ref.id}>{fundsLabel(source)} · {projectLabel(ui, source.fact.projectId!)} · {usd(source.unappliedCents)} unapplied · {usd(source.appliedCents)} applied</p>)}</details>
    <details><summary>Record money received</summary><ReceiptEntry ui={ui} /></details>
    {funds.length ? <><details><summary>Apply or move recorded funds</summary><ApplyFunds ui={ui} /></details><details><summary>Record money actually returned</summary><ReturnFunds ui={ui} /></details><details><summary>Correct a recorded receipt or return</summary><CorrectFunds ui={ui} /></details></> : null}
    <details><summary>Receipt, return and correction history</summary>{facts.map((fact) => <section className="native-invoices__row" key={`${fact.kind}:${fact.id}`}><h3>{fact.kind.endsWith('refund') ? 'Returned' : 'Received'} · {fact.source} · {fact.transactionReference}</h3><p>{usd(fact.amountCents)} on {fact.date} · Owner recorded<br />Evidence: {fact.evidenceReference}</p>{fact.corrections.length ? <><p>Originally recorded: {usd(fact.original.amountCents)} on {fact.original.date} · {fact.original.source} · {fact.original.transactionReference}</p><ol>{fact.corrections.map((correction) => <li key={correction.id}>{correction.mode === 'void' ? 'Voided as an entry error' : 'Corrected entry'} · {usd(correction.value.amountCents)} · {correction.value.date}<br />{correction.reasonEvidence}<br />Evidence: {correction.value.evidenceReference}</li>)}</ol></> : null}</section>)}</details>
    <details><summary>Funds application history</summary>{ui.funds.allocations.filter((allocation) => ui.funds.invoices.some((invoice) => invoice.versionId === allocation.invoiceVersionId && invoice.customerId === ui.customerId)).map((allocation) => <section className="native-invoices__row" key={allocation.id}><p>{versionLabel(ui, allocation.invoiceVersionId)} · {projectLabel(ui, allocation.projectId)} · Originally {usd(allocation.amountCents)} · Still applied {usd(allocation.activeCents)}<br />Evidence: {allocation.evidenceReference}</p>{ui.funds.reversals.filter((reversal) => reversal.allocationId === allocation.id).map((reversal) => <p key={reversal.id}>Released {usd(reversal.amountCents)} · {reversal.reason.replace(/_/g, ' ')} · {reversal.evidenceReference}</p>)}</section>)}</details>
  </section>;
}
function ReceiptEntry({ ui }: { ui: OwnerUi }) {
  const [value, setValue] = useState<ActualForm>(emptyActual);
  return <form aria-label="Record actual received funds" onSubmit={(event) => { event.preventDefault(); void (async () => {
    if (await ui.run('record-receipt', [value, ui.customerId, ui.funds.stateHash], (key) => { const input = actualInput(value); return ui.settlementsTool.recordReceipt(ui.customerId, input, [], input.amountCents, ui.funds.stateHash, key); }, 'Actual receipt recorded once as unapplied customer credit. Choose its invoice applications separately.')) setValue(emptyActual());
  })(); }}><p>For a deposit required before booking, record it on its job in Jobs.</p><ActualFields value={value} set={setValue} busy={ui.busy} prefix="Received funds" /><p>The full received amount will remain unapplied until you explicitly apply it to invoices.</p><button className="morf__btn" type="submit" disabled={ui.busy || !value.confirmed}>Record actual receipt</button></form>;
}
function ApplyFunds({ ui }: { ui: OwnerUi }) {
  const [plan, setPlan] = useState<PlanForm>(emptyPlan), [confirmed, setConfirmed] = useState(false);
  useEffect(() => setConfirmed(false), [plan, ui.funds.stateHash]);
  return <form aria-label="Apply existing customer funds" onSubmit={(event) => { event.preventDefault(); if (!confirmed) return; void ui.run('apply-funds', [plan, ui.funds.stateHash], (key) => Object.values(plan.reversals).some((amount) => amount.trim()) ? ui.settlementsTool.reallocateFunds(availablePlan(ui, plan), ui.funds.stateHash, key) : ui.settlementsTool.allocateAvailableFunds(availablePlan(ui, plan), ui.funds.stateHash, key), 'Funds applications saved. No new money was received or returned.'); }}><PlanFields ui={ui} value={plan} set={setPlan} remainders /><Check label="I reviewed the applications and the remaining unapplied funds" checked={confirmed} onChange={setConfirmed} busy={ui.busy} /><button className="morf__btn" type="submit" disabled={ui.busy || !confirmed}>Save reviewed funds applications</button></form>;
}
function FundChoice({ ui, value, set, label }: { ui: OwnerUi; value: string; set: (value: string) => void; label: string }) {
  return <label>{label}<select aria-label={label} required value={value} disabled={ui.busy} onChange={(event) => set(event.target.value)}><option value="">Choose original received funds</option>{ui.funds.funds.filter((source) => source.fact.customerId === ui.customerId).map((source) => <option key={keyOf(source.ref)} value={keyOf(source.ref)}>{fundsLabel(source)} · {usd(source.netCents)} remains after returns</option>)}</select></label>;
}
function ReturnFunds({ ui }: { ui: OwnerUi }) {
  const [selected, setSelected] = useState(''), [value, setValue] = useState<ActualForm>(emptyActual), [plan, setPlan] = useState<PlanForm>(emptyPlan), [reviewed, setReviewed] = useState(false);
  const source = ui.funds.funds.find((funds) => keyOf(funds.ref) === selected);
  useEffect(() => setReviewed(false), [selected, value, plan, ui.funds.stateHash]);
  return <form aria-label="Record actual returned funds" onSubmit={(event) => { event.preventDefault(); if (!source || !value.confirmed || !reviewed) return; void ui.run('record-return', [selected, value, plan, ui.funds.stateHash], (key) => ui.settlementsTool.recordReturnedFunds(source.ref, actualInput(value), availablePlan(ui, plan, [source.ref]), ui.funds.stateHash, key), 'Actual returned funds recorded with their evidence. Any released applications and reopened balances remain in history.'); }}><FundChoice ui={ui} value={selected} set={(next) => { setSelected(next); setValue(emptyActual()); setPlan(emptyPlan()); }} label="Original funds being returned" /><ActualFields value={value} set={setValue} busy={ui.busy} prefix="Returned funds" /><PlanFields ui={ui} value={plan} set={setPlan} remainders extra={source ? [source.ref] : []} /><Check label="I reviewed the actual return and its allocation effects" checked={reviewed} onChange={setReviewed} busy={ui.busy} /><button className="morf__btn" type="submit" disabled={ui.busy || !source || !value.confirmed || !reviewed}>Record actual returned funds</button></form>;
}
function CorrectFunds({ ui }: { ui: OwnerUi }) {
  const [selected, setSelected] = useState(''), [mode, setMode] = useState<'replace' | 'void'>('replace'), [value, setValue] = useState<ActualForm>(emptyActual), [plan, setPlan] = useState<PlanForm>(emptyPlan), [reason, setReason] = useState(''), [confirmed, setConfirmed] = useState(false);
  const fact = ui.funds.facts.find((item) => `${item.kind}:${item.id}` === selected), parent = fact ? ui.funds.funds.find((funds) => funds.ref.id === (fact.parentId ?? fact.id)) : null;
  useEffect(() => setConfirmed(false), [selected, mode, value, plan, reason, ui.funds.stateHash]);
  return <form aria-label="Correct recorded funds" onSubmit={(event) => { event.preventDefault(); if (!fact || !confirmed) return; void ui.run('correct-funds', [selected, mode, value, plan, reason, fact.revisionId, ui.funds.stateHash], (key) => ui.settlementsTool.correctFundsEntry({ kind: fact.kind, id: fact.id }, fact.revisionId, { ...(mode === 'void' ? { void: true as const } : { replacement: actualInput(value) }), reasonEvidence: reason }, availablePlan(ui, plan, parent ? [parent.ref] : []), ui.funds.stateHash, key), 'Evidence-backed entry correction saved. Original facts, earlier revisions and transaction references remain retained.'); }}>
    <label>Recorded entry<select aria-label="Recorded funds entry to correct" value={selected} required disabled={ui.busy} onChange={(event) => { const next = ui.funds.facts.find((item) => `${item.kind}:${item.id}` === event.target.value); setSelected(event.target.value); setValue(next ? { amount: centsToMajor(next.amountCents), source: next.source, transactionReference: next.transactionReference, evidenceReference: next.evidenceReference, date: next.date, confirmed: false } : emptyActual()); setPlan(emptyPlan()); }}><option value="">Choose the recorded receipt or return</option>{ui.funds.facts.filter((item) => item.customerId === ui.customerId).map((item) => <option key={`${item.kind}:${item.id}`} value={`${item.kind}:${item.id}`}>{item.kind.endsWith('refund') ? 'Return' : 'Receipt'} · {item.source} · {item.transactionReference} · {usd(item.amountCents)}</option>)}</select></label>
    <label>Correction<select aria-label="Funds entry correction type" value={mode} disabled={ui.busy} onChange={(event) => setMode(event.target.value === 'void' ? 'void' : 'replace')}><option value="replace">Correct the recorded details</option><option value="void">Void an entry recorded in error</option></select></label>
    <p>This changes the effective owner-recorded entry and retains its earlier history. It creates no bank transaction or returned-funds fact.</p>
    {mode === 'replace' ? <ActualFields value={value} set={setValue} busy={ui.busy} prefix="Corrected funds" correction /> : null}<Text label="Correction reason and evidence" value={reason} onChange={setReason} busy={ui.busy} maxLength={500} /><PlanFields ui={ui} value={plan} set={setPlan} remainders extra={parent ? [parent.ref] : []} /><Check label="I reviewed this entry correction and its exact allocation effects" checked={confirmed} onChange={setConfirmed} busy={ui.busy} /><button className="morf__btn" type="submit" disabled={ui.busy || !fact || !confirmed || mode === 'replace' && !value.confirmed}>Save evidence-backed entry correction</button>
  </form>;
}
