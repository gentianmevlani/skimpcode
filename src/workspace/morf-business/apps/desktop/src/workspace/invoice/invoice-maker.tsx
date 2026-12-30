/**
 * The Invoice maker (owner, 2026-11-15, wave 1; made professional 2026-11-16: "lets do a way more proffesional invoice
 * generator ... you should be able to talk to morf about the whole thing and it gets its done, lets have different style
 * templates to choose from as well").
 *
 * On the board: the invoice as a full page (InvoicePage.tsx) in the business's chosen style, brand and details, from the
 * real ledger, typed on directly. Beside it: Tell Morf (one sentence can start it, fill it, restyle it, save a PDF and
 * get it ready to send), the style picker, picking a customer and the work not billed, the business's details printed on
 * every invoice, and Save, Export PDF, Send by email or text. Every send is shown first and goes only on the owner's
 * press; a sample business never sends. The rules are in invoice-flow.ts and invoice-talk.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactElement } from 'react';
import { Receipt } from 'lucide-react';

import { useInvoice, type InvoiceEdits } from '../../invoices/InvoiceView';
import { InvoicePage, type InvoicePageLook } from '../../invoices/InvoicePage';
import { INVOICE_PAGE_CSS } from '../../invoices/invoice-page-css';
import { defaultTermsOf, INVOICE_STYLES, invoiceLookTick, invoiceStyleName, isInvoiceStyle, loadInvoiceDetails, loadInvoiceStyle, saveInvoiceDetails, saveInvoiceStyle, type InvoiceDetails } from '../../invoices/invoice-styles';
import { brandTone } from '../../lib/business-brand';
import { allInvoices } from '../../widget-runtime/invoices';
import { balance, displayDate, invoiceWidgetId, legacyInvoiceWritesAllowed, money, reportedInvoiceSource, stateOf, totals, type Invoice, type JobLink } from '../../invoices/model';
import { DEFAULT_NUMBERING, nextNumber } from '../../invoices/numbering';
import { ROUNDING_STEPS, type RoundingMethod, type RoundingStep } from '../../invoices/rounding';
import { repeatsDue } from '../../invoices/series';
import { cleanTerms, presetOf, TERMS_PRESETS, termsPreset, type PaymentTerms, type TermsDelay, type TermsLine } from '../../invoices/terms';
import { RoutineShelf } from '../../routines/RoutineShelf';
import { routineInWords } from '../../routines/routines';
import { useRoutines, type RoutinesApi } from '../../routines/use-routines';
import { asAct, customerNamed, doInvoiceAct, invoiceExecutor, startWithDetails, type ActDone, type InvoiceActEnv } from './invoice-acts';
import { ledger } from '../../plumbline/source';
import { business } from '../../plumbline/business-context';
import { createStore } from '../../widget-runtime/registry';
import { invoke } from '../../widget-runtime/runtime';
import { findInvoice, invoiceSession, type MadeLine } from '../../widget-runtime/invoices';
import { useMakerAsks } from '../maker-talk';
import { StylePicker, TalkBox } from '../maker-kit';
import { makerOf, registerMaker, type MakerContext, type MakerViewProps } from '../makers';
import { emailPlan, exportPdf, loadCurrent, makeInvoice, readCustomers, saveCurrent, saveInvoiceDraft, sendByEmail, sendByText, textPlan, today, typedLine, unbilledFor, type MakerCustomer, type SuggestedLine, type TextPlan } from './invoice-flow';
import { readInvoiceTalk, type InvoiceAct } from './invoice-talk';

export { customerNamed } from './invoice-acts';
import './invoice-maker.css';

/** How wide the document is on the board: a Letter page. */
export const INVOICE_DOCUMENT_WIDTH = 816;

export const INVOICE_EXAMPLES = ['Invoice Dana Rivera for 3 hours at $85', 'add $120 in materials', 'net 15, plus 8% tax', 'use the classic style', 'save it as a PDF', 'email it'];

const BUSINESS_CHANGED = 'Business changed. Reopen the invoice in its original business before making another change.';
/**
 * A business with its own records keeps its invoices in Invoices on the desktop (native finance), where this maker may
 * not write. Said as that, not as "Business changed": the walk of 2026-11-17 saw a new Tartine Bakery invoice refused
 * with "Business changed" though nothing had changed.
 */
export const NATIVE_INVOICES_ONLY = 'This business keeps its invoices in Invoices on your desktop. Ask SkimpCode there, or open Invoices. Nothing was changed here.';
const REFUSALS: ReadonlySet<string> = new Set([BUSINESS_CHANGED, NATIVE_INVOICES_ONLY]);
/** Why this maker may not write for `ctx` against the business it opened with (`original`), or null when it may. */
export function invoiceMakerRefusal(ctx: Pick<MakerContext, 'scope' | 'store' | 'sample'>, original = business.get()): string | null {
  if (business.get() !== original || original.scope !== ctx.scope || original.store !== ctx.store || original.demo !== ctx.sample) return BUSINESS_CHANGED;
  return legacyInvoiceWritesAllowed(ctx.scope) ? null : NATIVE_INVOICES_ONLY;
}
function invoiceContextLease(ctx: MakerContext): () => void {
  const original = business.get();
  return () => {
    const refusal = invoiceMakerRefusal(ctx, original);
    if (refusal) throw new Error(refusal);
  };
}
const refusalOf = (error: unknown): string => (error instanceof Error && REFUSALS.has(error.message) ? error.message : BUSINESS_CHANGED);

// ── The invoice in hand, per business: the panel and the document read the same one ──────────────────────────────────

const inHand = createStore<Readonly<Record<string, string | null>>>({});
function useInHand(scope: string): [string | null, (id: string | null) => void] {
  const all = useSyncExternalStore(inHand.subscribe, inHand.get, inHand.get);
  const id = scope in all ? all[scope]! : loadCurrent(ledger.storage(), scope);
  const set = useCallback((next: string | null) => {
    saveCurrent(ledger.storage(), scope, next);
    inHand.set((now) => ({ ...now, [scope]: next }));
  }, [scope]);
  return [id, set];
}

/** A send Morf was asked for in words: the panel opens its step for the owner's press. */
const stepAsked = createStore<{ readonly seq: number; readonly scope: string; readonly step: 'email' | 'text' } | null>(null);
let stepSeq = 0;
/** The last ask a panel opened: an ask made while the invoice was being made opens on the panel that shows it next. */
let stepTaken = 0;
/** A routine waiting on the owner's press in the send step: settled with what was sent, or null on Cancel. */
const sendWaiters = new Map<string, (sent: ActDone | null) => void>();
function settleSend(scope: string, sent: ActDone | null): void {
  const waiter = sendWaiters.get(scope);
  sendWaiters.delete(scope);
  waiter?.(sent);
}
/** Opens the send step and waits for the owner's press (a routine's email or text). */
function askSend(scope: string, step: 'email' | 'text'): Promise<ActDone | null> {
  settleSend(scope, null);
  return new Promise((resolve) => {
    sendWaiters.set(scope, resolve);
    stepAsked.set({ seq: ++stepSeq, scope, step });
  });
}

/** The business's look for its invoices, read again whenever its style or details change. */
function useInvoiceLook(ctx: MakerContext): InvoicePageLook {
  const tick = useSyncExternalStore(invoiceLookTick.subscribe, invoiceLookTick.get, invoiceLookTick.get);
  return useMemo(
    () => ({ brand: ctx.brand, payLine: ctx.payLine, businessName: ctx.businessName || ctx.brand?.name || '', style: loadInvoiceStyle(ctx.scope), details: loadInvoiceDetails(ctx.scope) }),
    // `tick` re-reads the style and details when either changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ctx.brand, ctx.payLine, ctx.businessName, ctx.scope, tick],
  );
}

// ── The document on the board ─────────────────────────────────────────────────────────────────────────────────────────

function InvoiceDocument({ ctx }: MakerViewProps): ReactElement {
  const [id] = useInHand(ctx.scope);
  const invoice = useInvoice(ledger.storage(), id);
  const look = useInvoiceLook(ctx);
  // The owner's own typing on the page: the invoice card's own actions, with the same checks Morf's words get.
  const run = async (action: string, input: Record<string, unknown> = {}): Promise<boolean> => {
    const current = invoiceContextLease(ctx);
    try {
      current();
      if (!invoice) return false;
      const result = await invoke('invoice', action, { id: invoice.id, ...input }, { origin: 'hand', widgetId: invoiceWidgetId(invoice.id) });
      current();
      return result.ok;
    } catch { return false; }
  };
  const edit: InvoiceEdits = {
    billTo: (name) => run('setBillTo', { name }),
    line: (lineId, patch) => run('setLine', { lineId, patch }),
    removeLine: (lineId) => run('removeLine', { lineId }),
    addLine: () => run('addLine'),
  };
  return (
    <div className="wsinv" data-invoice-document={invoice?.id ?? ''} data-style={look.style ?? ''}>
      <style>{INVOICE_PAGE_CSS}</style>
      <InvoicePage key={invoice?.id ?? 'empty'} invoice={invoice} look={look} edit={edit} creditForNumber={invoice?.creditFor ? findInvoice(invoice.creditFor)?.number : undefined} />
    </div>
  );
}

// ── The panel beside the board ────────────────────────────────────────────────────────────────────────────────────────

function InvoicePanel({ ctx }: MakerViewProps): ReactElement {
  const [id, setId] = useInHand(ctx.scope);
  const invoice = useInvoice(ledger.storage(), id);
  const look = useInvoiceLook(ctx);
  const [customers, setCustomers] = useState<MakerCustomer[] | null>(null);
  // Said up front for a business whose invoices live in native finance, before the owner types into a box that cannot save.
  const [morf, setMorf] = useState<string | null>(() => (legacyInvoiceWritesAllowed(ctx.scope) ? null : NATIVE_INVOICES_ONLY));
  const [talking, setTalking] = useState(false);
  useEffect(() => {
    let live = true;
    readCustomers(ctx.store).then((c) => { if (live) setCustomers(c); }, () => { if (live) setCustomers([]); });
    return () => { live = false; };
  }, [ctx.store]);

  // What Morf works on, read fresh at each step: a step changes the invoice under the next.
  const now = useRef({ ctx, look, customers, id });
  now.current = { ctx, look, customers, id };

  /** The invoice the routine watch is on ('' while one is being started): a new watch starts with each new invoice. */
  const watching = useRef<string | null>(null);
  // The invoice in hand as acts change it, before the panel draws again.
  const held = useRef<string | null>(id);
  held.current = id;
  const env = useMemo<InvoiceActEnv>(() => ({
    scope: ctx.scope,
    customers: async () => now.current.customers ?? await readCustomers(now.current.ctx.store),
    look: () => ({ ...now.current.look, style: loadInvoiceStyle(now.current.ctx.scope), details: loadInvoiceDetails(now.current.ctx.scope) }),
    current: () => (held.current ? findInvoice(held.current) : null),
    setCurrent: (next) => { held.current = next; if (watching.current === '' && next) watching.current = next; setId(next); },
    lease: () => invoiceContextLease(now.current.ctx)(),
    openStep: (step) => stepAsked.set({ seq: ++stepSeq, scope: now.current.ctx.scope, step }),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [ctx.scope, setId]);
  const executor = useMemo(() => invoiceExecutor(env, (step) => askSend(ctx.scope, step)), [env, ctx.scope]);
  const routines = useRoutines(ctx.scope, 'invoice', executor);
  const beginFor = useCallback((invoiceId: string | null, billTo: string) => {
    watching.current = invoiceId ?? '';
    routines.begin({ inputs: { customer: { label: 'Customer', value: billTo } } });
  }, [routines]);
  useEffect(() => {
    if (invoice && watching.current !== invoice.id) beginFor(invoice.id, invoice.billTo);
  }, [invoice, beginFor]);

  const talk = useCallback(async (words: string) => {
    const { ctx: c } = now.current;
    const currentContext = invoiceContextLease(c);
    try { currentContext(); } catch (error) { setMorf(refusalOf(error)); return false; }
    // A kept routine, by name or "like last time": it runs with the customer said.
    const routine = routineInWords(words, routines.routines, 'invoice');
    if (routine) {
      const missing = routine.routine.inputs.filter((i) => !routine.values[i.id]?.trim());
      if (missing.length) { setMorf(`Who is it for? Say “${words.replace(/[.!?]+$/, '')} for” and the ${missing.map((i) => i.label.toLowerCase()).join(' and ')}.`); return; }
      setTalking(true);
      try {
        const report = await routines.run(routine.routine, routine.values);
        const line = [...report.said, ...(report.stopped ? [report.stopped] : [])].join(' ') || (report.ok ? 'Done.' : 'That routine stopped.');
        setMorf(line);
        c.say(line);
      } finally { setTalking(false); }
      return;
    }
    const acts = readInvoiceTalk(words);
    if (!acts.length) {
      setMorf('I didn’t follow that. Try “invoice Dana Rivera for 3 hours at $85”, “add $120 in materials”, “net 15”, “use the classic style” or “email it”.');
      return;
    }
    setTalking(true);
    const lines: string[] = [];
    try {
      for (const a of acts) {
        if (a.kind === 'start') beginFor(null, a.billTo);
        const done = await doInvoiceAct(a, env);
        lines.push(done.say);
        // What the owner asked for, for a routine; sending is seen when they press Send.
        if (done.ok && a.kind !== 'email' && a.kind !== 'text') routines.saw(asAct(a));
        if (done.stop) break;
      }
      const current = env.current();
      const created = acts[0]?.kind === 'start' && current && !current.lines.length && !acts.some((a) => a.kind === 'change');
      if (created) lines.push('What did you charge, and for what?');
    } catch (error) {
      if (error instanceof Error && REFUSALS.has(error.message)) return false;
      lines.push(error instanceof Error ? error.message : 'This invoice operation could not finish.');
    } finally {
      setTalking(false);
    }
    const line = lines.join(' ');
    try { currentContext(); } catch { return false; }
    setMorf(line);
    if (line) c.say(line);
  }, [env, routines, beginFor]);
  useMakerAsks('invoice', (words) => void talk(words));

  const tone = ctx.brand?.accent ? brandTone(ctx.brand.accent, 'light').fill : null;
  return (
    <div className="wsmk" data-maker-panel="invoice">
      <RoutineShelf api={routines} />
      <TalkBox placeholder="“Invoice Dana for 3 hours at $85, classic style”" examples={INVOICE_EXAMPLES} said={morf} busy={talking} onTalk={talk} />
      <RepeatsDue ctx={ctx} onMade={(made) => setId(made)} />
      {invoice
        ? <InvoiceSteps key={invoice.id} ctx={ctx} invoice={invoice} look={look} customers={customers ?? []} routines={routines} onNew={() => setId(null)} onOpen={(next) => setId(next)} />
        : <NewInvoice ctx={ctx} customers={customers} onMade={(made) => {
          startWithDetails(made, loadInvoiceDetails(ctx.scope));
          const billTo = findInvoice(made)?.billTo ?? '';
          beginFor(made, billTo);
          routines.saw(asAct({ kind: 'start', billTo }));
          setId(made);
        }} />}
      <StylePicker title="Style" kind="invoice" styles={INVOICE_STYLES} value={look.style ?? 'modern'} accent={tone} onPick={(s) => { try { invoiceContextLease(ctx)(); if (isInvoiceStyle(s)) { saveInvoiceStyle(ctx.scope, s); routines.saw(asAct({ kind: 'style', style: s })); } } catch (error) { setMorf(refusalOf(error)); } }} />
      <DetailsSection ctx={ctx} />
    </div>
  );
}

const plain = ({ description, quantity, unit, rate }: MadeLine): MadeLine => ({ description, quantity, unit, rate });

function NewInvoice({ ctx, customers, onMade }: { ctx: MakerContext; customers: readonly MakerCustomer[] | null; onMade(id: string): void }): ReactElement {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<MakerCustomer | null>(null);
  const [billTo, setBillTo] = useState('');
  const [suggested, setSuggested] = useState<SuggestedLine[] | null>(null);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [typed, setTyped] = useState<MadeLine[]>([]);
  const [draft, setDraft] = useState({ description: '', quantity: '1', price: '' });
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Work done for the customer and not billed, from the records: offered ticked, to untick what isn't billed now.
  useEffect(() => {
    if (!picked) { setSuggested(null); return undefined; }
    let live = true;
    setSuggested(null);
    unbilledFor(ctx.store, picked.id, today()).then(
      (lines) => { if (live) { setSuggested(lines); setChosen(new Set(lines.map((l) => l.key))); } },
      () => { if (live) setSuggested([]); },
    );
    return () => { live = false; };
  }, [ctx.store, picked]);

  const query = search.trim().toLowerCase();
  const matches = useMemo(() => (customers ?? []).filter((c) => !query || `${c.name} ${c.email ?? ''} ${c.contact ?? ''}`.toLowerCase().includes(query)).slice(0, 8), [customers, query]);
  const fromRecords = (suggested ?? []).filter((l) => chosen.has(l.key));
  const lines = [...fromRecords.map(plain), ...typed];
  // One job's work keeps its link to the job; work from several jobs is billed without one.
  const jobs = [...new Map(fromRecords.flatMap((l) => (l.job ? [[l.job.id, l.job] as const] : []))).values()];
  const job: JobLink | null = jobs.length === 1 ? jobs[0]! : null;
  const who = picked?.name ?? billTo.trim();

  const addTyped = () => {
    const line = typedLine(draft.description, draft.quantity, draft.price);
    if (!line) { setSaid('A line needs words and a price, like “Labor”, 3, $85.'); return; }
    setTyped((now) => [...now, line]);
    setDraft({ description: '', quantity: '1', price: '' });
    setSaid(null);
  };
  const layOut = async () => {
    if (!who || busy) return;
    const current = invoiceContextLease(ctx);
    try { current(); } catch (error) { setSaid(refusalOf(error)); return; }
    setBusy(true);
    setSaid(null);
    const { result, id } = await makeInvoice(picked, who, lines, job);
    setBusy(false);
    try { current(); } catch (error) { setSaid(refusalOf(error)); return; }
    if (result.ok) onMade(id);
    else setSaid(result.say);
  };

  return (
    <>
      <header className="wsmk__head">
        <h2 className="wsmk__title">New invoice</h2>
        {ctx.sample ? <p className="wsmk__note">A sample business with made-up customers: you can make and save invoices here, but nothing is sent.</p> : null}
      </header>
      <section className="wsmk__section" aria-labelledby="wsinv-who">
        <h3 id="wsinv-who" className="wsmk__label">Who is it for?</h3>
        {picked ? (
          <div className="wsmk__picked" data-picked={picked.id}>
            <span><strong>{picked.name}</strong><small>{picked.email ?? picked.phone ?? 'No email or phone on file'}</small></span>
            <button type="button" className="wsmk__link" onClick={() => setPicked(null)}>Change</button>
          </div>
        ) : (
          <>
            {customers === null ? <p className="wsmk__hint">Reading your customers…</p> : null}
            {customers?.length ? (
              <>
                <input className="wsmk__input" type="search" aria-label="Find a customer" placeholder="Find a customer" value={search} onChange={(e) => setSearch(e.target.value)} />
                <ul className="wsmk__customers" aria-label="Customers">
                  {matches.map((c) => (
                    <li key={c.id}>
                      <button type="button" data-customer={c.id} onClick={() => { setPicked(c); setBillTo(''); }}>
                        <strong>{c.name}</strong>
                        <small>{c.email ?? c.phone ?? ''}</small>
                      </button>
                    </li>
                  ))}
                  {!matches.length ? <li className="wsmk__hint">No customer by that name.</li> : null}
                </ul>
              </>
            ) : null}
            {customers !== null ? (
              <label className="wsmk__field">
                <span>{customers.length ? 'Or type who it’s for' : 'No customers in your records yet. Who is it for?'}</span>
                <input className="wsmk__input" aria-label="Bill to" value={billTo} maxLength={200} onChange={(e) => setBillTo(e.target.value)} />
              </label>
            ) : null}
          </>
        )}
      </section>
      <section className="wsmk__section" aria-labelledby="wsinv-what">
        <h3 id="wsinv-what" className="wsmk__label">What are you billing?</h3>
        {picked && suggested === null ? <p className="wsmk__hint">Looking for work not billed yet…</p> : null}
        {suggested?.length ? (
          <ul className="wsmk__lines" aria-label="Work not billed yet">
            {suggested.map((l) => (
              <li key={l.key}>
                <label className="wsmk__check">
                  <input type="checkbox" checked={chosen.has(l.key)} onChange={() => setChosen((now) => { const next = new Set(now); if (!next.delete(l.key)) next.add(l.key); return next; })} />
                  <span>{l.description}</span>
                  <b>{money(l.rate)}</b>
                </label>
                {l.notes.length ? <small className="wsmk__hint">{l.notes.join(' ')}</small> : null}
              </li>
            ))}
          </ul>
        ) : picked && suggested?.length === 0 ? <p className="wsmk__hint">No work waiting to be billed for {picked.name}. Add what you’re billing below.</p> : null}
        {typed.length ? (
          <ul className="wsmk__lines" aria-label="Lines you added">
            {typed.map((l, i) => (
              <li key={`${l.description}-${i}`} className="wsmk__typed-line">
                <span>{l.description}{l.quantity !== 1 ? ` × ${l.quantity}` : ''}</span>
                <b>{money(Math.round(l.quantity * l.rate))}</b>
                <button type="button" className="wsmk__link" aria-label={`Remove ${l.description}`} onClick={() => setTyped((now) => now.filter((_, j) => j !== i))}>Remove</button>
              </li>
            ))}
          </ul>
        ) : null}
        <form className="wsmk__add" onSubmit={(e: FormEvent) => { e.preventDefault(); addTyped(); }}>
          <input className="wsmk__input" aria-label="What it's for" placeholder="What it’s for" value={draft.description} maxLength={200} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} />
          <input className="wsmk__input wsmk__input--num" aria-label="How many" inputMode="decimal" value={draft.quantity} onChange={(e) => setDraft((d) => ({ ...d, quantity: e.target.value }))} />
          <input className="wsmk__input wsmk__input--num" aria-label="Price each" inputMode="decimal" placeholder="$0" value={draft.price} onChange={(e) => setDraft((d) => ({ ...d, price: e.target.value }))} />
          <button type="submit" className="wsmk__button">Add</button>
        </form>
      </section>
      <footer className="wsmk__foot">
        <button type="button" className="wsmk__button wsmk__button--primary" data-step="lay-out" disabled={!who || busy} onClick={() => void layOut()}>
          {busy ? 'Laying it out…' : 'Lay it out'}
        </button>
        {said ? <p className="wsmk__said" role="status">{said}</p> : null}
      </footer>
    </>
  );
}

type Confirm =
  | { readonly kind: 'email'; readonly to: string; readonly subject: string }
  | { readonly kind: 'text'; readonly plan: Extract<TextPlan, { ok: true }>; readonly words: string };

function InvoiceSteps({ ctx, invoice, look, customers, routines, onNew, onOpen }: { ctx: MakerContext; invoice: Invoice; look: InvoicePageLook; customers: readonly MakerCustomer[]; routines: RoutinesApi; onNew(): void; onOpen(id: string): void }): ReactElement {
  const [said, setSaid] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // The customer as the records have them now: the phone a text goes to is not kept on the invoice.
  const customer = customers.find((c) => c.id === invoice.customer?.id)
    ?? (invoice.customer ? { id: invoice.customer.id, name: invoice.customer.name, contact: invoice.customer.contact, email: invoice.customer.email, phone: null } : null);
  const state = stateOf(invoice);

  const step = async (name: string, work: () => Promise<string>) => {
    if (busy) return;
    const current = invoiceContextLease(ctx);
    setBusy(name);
    setSaid(null);
    try { current(); const said = await work(); current(); setSaid(said); }
    catch (error) { setSaid(error instanceof Error ? error.message : 'This invoice operation could not finish.'); }
    finally { setBusy(null); }
  };
  const askEmail = () => {
    try { invoiceContextLease(ctx)(); } catch (error) { setSaid(refusalOf(error)); return; }
    setConfirm(null);
    const plan = emailPlan(invoice, look, ctx.sample);
    if (!plan.ok) { setSaid(plan.say); settleSend(ctx.scope, null); return; }
    setSaid(null);
    setConfirm({ kind: 'email', to: plan.to, subject: plan.subject });
  };
  const askText = () => void step('text', async () => {
    setConfirm(null);
    const plan = await textPlan(invoice, customer, ctx.payLine, ctx.sample, ctx.canvas);
    if (!plan.ok) { settleSend(ctx.scope, null); return plan.say; }
    setConfirm({ kind: 'text', plan, words: plan.text });
    return '';
  });
  // Morf was told to send it: the same step, opened for the owner's press.
  const asked = useSyncExternalStore(stepAsked.subscribe, stepAsked.get, stepAsked.get);
  useEffect(() => {
    if (!asked || asked.seq <= stepTaken || asked.scope !== ctx.scope) return;
    stepTaken = asked.seq;
    if (asked.step === 'email') askEmail(); else askText();
    // The step reads the invoice in hand; it runs once per ask.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  const send = () => {
    const now = confirm;
    if (!now) return;
    void step('send', async () => {
      const current = invoiceContextLease(ctx);
      current();
      const canvas = ctx.canvas;
      const sendMessage = canvas?.sendMessage;
      const sender = sendMessage ? { sendMessage: async (...args: Parameters<typeof sendMessage>) => { current(); const result = await sendMessage.call(canvas, ...args); current(); return result; } } : undefined;
      let r: { ok: boolean; say: string };
      try { r = now.kind === 'email' ? await sendByEmail(invoice, ctx.sample) : await sendByText(invoice, now.plan, now.words, ctx.sample, sender); }
      catch (error) { settleSend(ctx.scope, { ok: false, say: error instanceof Error ? error.message : 'It wasn’t sent.' }); throw error; }
      settleSend(ctx.scope, { ok: r.ok, say: r.say });
      current();
      setConfirm(null);
      if (r.ok) { ctx.say(r.say); routines.saw(asAct({ kind: now.kind })); }
      return r.say;
    });
  };

  return (
    <>
      <header className="wsmk__head">
        <h2 className="wsmk__title">{invoice.number} <span className="wsmk__state" data-state={state}>{reportedInvoiceSource(ctx.scope) ? `Reported ${state}` : state}</span></h2>
        <p className="wsmk__hint">
          {invoice.billTo} · {invoice.status === 'issued' ? `${money(balance(invoice), invoice.currency)} ${reportedInvoiceSource(ctx.scope) ? 'reported balance' : 'owed'}` : `${money(totals(invoice).total, invoice.currency)} total`}
          {invoice.sentAt ? ` · sent${invoice.sentTo ? ` to ${invoice.sentTo}` : ''}` : invoice.status === 'issued' ? ' · not sent' : ' · draft, not issued'}
        </p>
        {invoice.status === 'draft' ? <p className="wsmk__hint">Type straight on the invoice, or tell SkimpCode what to change.</p> : null}
      </header>
      <section className="wsmk__section wsmk__steps" aria-label="Save, export or send">
        {invoice.status === 'draft' ? <button type="button" className="wsmk__button" data-step="save" disabled={busy !== null} onClick={() => void step('save', async () => { const r = await saveInvoiceDraft(invoice.id); if (r.ok) routines.saw(asAct({ kind: 'save' })); return r.say; })}>Save</button> : null}
        <button type="button" className="wsmk__button" data-step="pdf" disabled={busy !== null} onClick={() => void step('pdf', async () => { const r = await exportPdf(invoice, look, ctx.scope); if (r.ok) routines.saw(asAct({ kind: 'pdf' })); return r.ok ? `Saved ${r.name} in your Invoices folder.` : r.say; })}>
          {busy === 'pdf' ? 'Saving…' : 'Export PDF'}
        </button>
        <button type="button" className="wsmk__button" data-step="email" disabled={busy !== null} onClick={askEmail}>Send by email…</button>
        <button type="button" className="wsmk__button" data-step="text" disabled={busy !== null} onClick={askText}>{busy === 'text' ? 'Finding them in Messages…' : 'Send by text…'}</button>
      </section>
      {ctx.sample ? <p className="wsmk__note">This is a sample business with made-up customers, so nothing is sent.</p> : null}
      <InvoiceExtras invoice={invoice} busy={busy !== null} step={step} saw={(act) => routines.saw(asAct(act))} onOpen={onOpen} />
      {confirm ? (
        <div className="wsmk__confirm" role="alertdialog" aria-modal="false" aria-labelledby="wsinv-confirm" data-confirm={confirm.kind}>
          {confirm.kind === 'email' ? (
            <p id="wsinv-confirm">Send {invoice.number} to <strong>{confirm.to}</strong> from Mail? It goes as a PDF in the {invoiceStyleName(look.style ?? 'modern')} style{ctx.brand ? ', in your brand' : ''}{invoice.status === 'draft' ? ', and is issued first' : ''}.</p>
          ) : (
            <>
              <p id="wsinv-confirm">Text <strong>{confirm.plan.who}</strong> from your own number{invoice.status === 'draft' ? ' (it is issued first)' : ''}:</p>
              <textarea className="wsmk__input wsmk__words" aria-label="The text" value={confirm.words} maxLength={1000} onChange={(e) => setConfirm({ ...confirm, words: e.target.value })} />
            </>
          )}
          <div className="wsmk__confirm-actions">
            <button type="button" className="wsmk__button wsmk__button--primary" data-step="send" disabled={busy !== null || (confirm.kind === 'text' && !confirm.words.trim())} onClick={send}>
              {busy === 'send' ? 'Sending…' : confirm.kind === 'email' ? 'Send email' : 'Send text'}
            </button>
            <button type="button" className="wsmk__button" onClick={() => { setConfirm(null); settleSend(ctx.scope, null); }}>Cancel</button>
          </div>
        </div>
      ) : null}
      {said ? <p className="wsmk__said" role="status">{said}</p> : null}
      <footer className="wsmk__foot">
        <button type="button" className="wsmk__link" data-step="new" onClick={onNew}>Start another invoice</button>
      </footer>
    </>
  );
}

// ── Terms, repeating and credit notes, beside an invoice ─────────────────────────────────────────────────────────────

const runOn = (inv: Invoice, action: string, input: Record<string, unknown> = {}) =>
  invoke('invoice', action, { id: inv.id, ...input }, { origin: 'hand', widgetId: invoiceWidgetId(inv.id) });

function InvoiceExtras({ invoice, busy, step, saw, onOpen }: { invoice: Invoice; busy: boolean; step(name: string, work: () => Promise<string>): Promise<void>; saw(act: InvoiceAct): void; onOpen(id: string): void }): ReactElement | null {
  const [custom, setCustom] = useState(false);
  const [until, setUntil] = useState(invoice.repeat?.until ?? '');
  // Controls show when they apply: terms once the invoice has some or the owner asks, repeat the same.
  const [shown, setShown] = useState<'terms' | 'repeat' | null>(null);
  if (invoice.status === 'void') return null;
  const credit = invoice.kind === 'credit';
  const draft = invoice.status === 'draft';
  const preset = invoice.terms ? presetOf(invoice.terms) : '';
  const pickTerms = (id: string) => {
    if (id === 'custom') { setCustom(true); return; }
    const terms = termsPreset(id);
    if (!terms) return;
    setCustom(false);
    void step('terms', async () => { const r = await runOn(invoice, 'setTerms', { terms }); if (r.ok) saw({ kind: 'terms', preset: id }); return r.say; });
  };
  const applyCustom = (terms: PaymentTerms) => void step('terms', async () => { const r = await runOn(invoice, 'setTerms', { terms }); if (r.ok) { setCustom(false); saw({ kind: 'terms', terms }); } return r.say; });
  const setRepeat = (every: string, date: string) => void step('repeat', async () => (await runOn(invoice, 'setRepeat', { every: every || null, until: every && date ? date : null })).say);
  const opened = (r: { ok: boolean; say: string }) => { const next = invoiceSession.get(); if (r.ok && next && next !== invoice.id) onOpen(next); return r.say; };
  const original = invoice.creditFor ? findInvoice(invoice.creditFor) : null;
  return (
    <section className="wsmk__section" aria-label="Terms, repeat and credit" data-invoice-extras>
      {credit ? (
        <p className="wsmk__hint">Credit note{original ? ` for ${original.number}` : ''}. {original ? <button type="button" className="wsmk__link" onClick={() => onOpen(original.id)}>Open {original.number}</button> : null}</p>
      ) : null}
      {draft && !credit && (invoice.terms || shown === 'terms') ? (
        <label className="wsmk__field">
          <span>Terms</span>
          <select className="wsmk__input" aria-label="Terms" data-terms value={custom ? 'custom' : preset} disabled={busy} onChange={(e) => pickTerms(e.target.value)}>
            <option value="">{invoice.due === invoice.issued ? 'Due on receipt' : `Due ${displayDate(invoice.due)}`}</option>
            {TERMS_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            <option value="custom">Custom…</option>
          </select>
        </label>
      ) : null}
      {draft && !credit && (custom || preset === 'custom') ? <TermsEditor initial={invoice.terms ?? termsPreset('net30')!} busy={busy} onApply={applyCustom} onCancel={() => setCustom(false)} /> : null}
      {!credit && !invoice.repeatOf && (invoice.repeat || shown === 'repeat') ? (
        <div className="wsinv-details__pair">
          <label className="wsmk__field">
            <span>Repeat</span>
            <select className="wsmk__input" aria-label="Repeat" data-repeat value={invoice.repeat?.every ?? ''} disabled={busy} onChange={(e) => setRepeat(e.target.value, until)}>
              <option value="">Doesn’t repeat</option>
              <option value="month">Every month</option>
              <option value="quarter">Every 3 months</option>
              <option value="year">Every year</option>
            </select>
          </label>
          {invoice.repeat ? (
            <label className="wsmk__field">
              <span>Until (optional)</span>
              <input className="wsmk__input" type="date" aria-label="Repeat until" value={until} onChange={(e) => { setUntil(e.target.value); setRepeat(invoice.repeat!.every, e.target.value); }} />
            </label>
          ) : null}
        </div>
      ) : null}
      <div className="wsmk__steps">
        {draft && !credit && !invoice.terms && shown !== 'terms' ? <button type="button" className="wsmk__link" data-show="terms" onClick={() => setShown('terms')}>Payment terms…</button> : null}
        {!credit && !invoice.repeatOf && !invoice.repeat && shown !== 'repeat' ? <button type="button" className="wsmk__link" data-show="repeat" onClick={() => setShown('repeat')}>Repeat…</button> : null}
        {invoice.repeat || invoice.repeatOf ? <button type="button" className="wsmk__button" data-step="make-next" disabled={busy} onClick={() => void step('next', async () => opened(await runOn(invoice, 'makeNext')))}>Make next invoice</button> : null}
        {!credit && invoice.status === 'issued' && balance(invoice) > 0 ? <button type="button" className="wsmk__button" data-step="credit" disabled={busy} onClick={() => void step('credit', async () => opened(await runOn(invoice, 'creditNote')))}>Credit note</button> : null}
      </div>
    </section>
  );
}

const DELAY_NAMES: readonly (readonly [TermsDelay, string])[] = [
  ['days_after', 'days after the invoice date'],
  ['end_of_month_plus', 'days after the end of that month'],
  ['end_of_next_month_plus', 'days after the end of next month'],
  ['day_of_next_month', 'days, then this day of the next month'],
];

/** The owner's own terms: one row per payment, the last taking what's left. */
function TermsEditor({ initial, busy, onApply, onCancel }: { initial: PaymentTerms; busy: boolean; onApply(terms: PaymentTerms): void; onCancel(): void }): ReactElement {
  const [rows, setRows] = useState<TermsLine[]>(() => [...initial.lines]);
  const [early, setEarly] = useState({ percent: initial.earlyDiscount ? String(initial.earlyDiscount.percent) : '', days: initial.earlyDiscount ? String(initial.earlyDiscount.days) : '' });
  const [said, setSaid] = useState<string | null>(null);
  const put = (i: number, patch: Partial<TermsLine>) => setRows((now) => now.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const n = (v: string) => { const x = Number(v.replace(/[^0-9.-]/g, '')); return Number.isFinite(x) ? x : 0; };
  const apply = (e: FormEvent) => {
    e.preventDefault();
    const lines = rows.map((r, i) => (i === rows.length - 1 ? { ...r, kind: 'balance' as const, value: 0 } : r));
    const discount = lines.length === 1 && n(early.percent) > 0 ? { earlyDiscount: { percent: n(early.percent), days: Math.round(n(early.days)) } } : {};
    const terms = cleanTerms({ lines, ...discount });
    if (!terms) { setSaid('Those parts don’t add up. Percents can’t go over 100%.'); return; }
    onApply(terms);
  };
  return (
    <form className="wsinv-details__form" data-terms-editor onSubmit={apply}>
      {rows.map((r, i) => {
        const last = i === rows.length - 1;
        return (
          <div key={i} className="wsmk__add" data-terms-row={i}>
            {last ? <span className="wsmk__hint">The rest</span> : (
              <>
                <select className="wsmk__input" aria-label={`Payment ${i + 1} is`} value={r.kind === 'fixed' ? 'fixed' : 'percent'} onChange={(e) => put(i, { kind: e.target.value === 'fixed' ? 'fixed' : 'percent', value: 0 })}>
                  <option value="percent">%</option>
                  <option value="fixed">$</option>
                </select>
                <input className="wsmk__input wsmk__input--num" aria-label={`Payment ${i + 1} amount`} inputMode="decimal" value={r.kind === 'fixed' ? String(r.value / 100) : String(r.value)} onChange={(e) => put(i, { value: r.kind === 'fixed' ? Math.round(n(e.target.value) * 100) : n(e.target.value) })} />
              </>
            )}
            <input className="wsmk__input wsmk__input--num" aria-label={`Payment ${i + 1} days`} inputMode="numeric" value={String(r.days)} onChange={(e) => put(i, { days: Math.max(0, Math.round(n(e.target.value))) })} />
            <select className="wsmk__input" aria-label={`Payment ${i + 1} counted from`} value={r.delay} onChange={(e) => put(i, { delay: e.target.value as TermsDelay, ...(e.target.value === 'day_of_next_month' ? { dayOfMonth: r.dayOfMonth ?? 1 } : {}) })}>
              {DELAY_NAMES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            {r.delay === 'day_of_next_month' ? <input className="wsmk__input wsmk__input--num" aria-label={`Payment ${i + 1} day of month (0 for the last day)`} inputMode="numeric" value={String(r.dayOfMonth ?? 0)} onChange={(e) => put(i, { dayOfMonth: Math.round(n(e.target.value)) })} /> : null}
            {rows.length > 1 ? <button type="button" className="wsmk__link" aria-label={`Remove payment ${i + 1}`} onClick={() => setRows((now) => now.filter((_, j) => j !== i))}>Remove</button> : null}
          </div>
        );
      })}
      <button type="button" className="wsmk__link" onClick={() => setRows((now) => [{ kind: 'percent', value: 50, delay: 'days_after', days: 0 }, ...now])}>+ Add a payment</button>
      {rows.length === 1 ? (
        <div className="wsinv-details__pair">
          <label className="wsmk__field"><span>Pay early: % off</span><input className="wsmk__input" aria-label="Early payment percent off" inputMode="decimal" placeholder="None" value={early.percent} onChange={(e) => setEarly({ ...early, percent: e.target.value })} /></label>
          <label className="wsmk__field"><span>If paid within days</span><input className="wsmk__input" aria-label="Early payment days" inputMode="numeric" value={early.days} onChange={(e) => setEarly({ ...early, days: e.target.value })} /></label>
        </div>
      ) : null}
      <div className="wsmk__steps">
        <button type="submit" className="wsmk__button" disabled={busy} data-step="apply-terms">Use these terms</button>
        <button type="button" className="wsmk__button" onClick={onCancel}>Cancel</button>
      </div>
      {said ? <p className="wsmk__hint" role="status">{said}</p> : null}
    </form>
  );
}

/** Repeating invoices whose next one is due: one press makes it as a draft. */
function RepeatsDue({ ctx, onMade }: { ctx: MakerContext; onMade(id: string): void }): ReactElement | null {
  useSyncExternalStore(invoiceLookTick.subscribe, invoiceLookTick.get, invoiceLookTick.get);
  const [said, setSaid] = useState<string | null>(null);
  const [, redraw] = useState(0);
  if (!legacyInvoiceWritesAllowed(ctx.scope)) return null;
  const due = repeatsDue(allInvoices(), today());
  if (!due.length && !said) return null;
  const make = async (inv: Invoice) => {
    const r = await runOn(inv, 'makeNext');
    setSaid(r.say);
    redraw((n) => n + 1);
    const next = invoiceSession.get();
    if (r.ok && next) onMade(next);
  };
  return (
    <section className="wsmk__section" aria-label="Repeating invoices due" data-repeats-due>
      {due.length ? <h3 className="wsmk__label">Repeating invoices due</h3> : null}
      {due.length ? (
        <ul className="wsmk__lines">
          {due.map((inv) => (
            <li key={inv.id} className="wsmk__typed-line">
              <span>{inv.billTo} · every {inv.repeat!.every}</span>
              <b>{money(totals(inv).total, inv.currency)}</b>
              <button type="button" className="wsmk__link" onClick={() => void make(inv)}>Make next invoice</button>
            </li>
          ))}
        </ul>
      ) : null}
      {said ? <p className="wsmk__hint" role="status">{said}</p> : null}
    </section>
  );
}

/** The business's details printed on every invoice, and what a new one starts with. */
function DetailsSection({ ctx }: MakerViewProps): ReactElement {
  const [d, setD] = useState<InvoiceDetails>(() => loadInvoiceDetails(ctx.scope));
  const [tax, setTax] = useState(() => (d.taxRate === null ? '' : String(d.taxRate)));
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => { const next = loadInvoiceDetails(ctx.scope); setD(next); setTax(next.taxRate === null ? '' : String(next.taxRate)); }, [ctx.scope]);
  const field = (key: 'address' | 'phone' | 'email' | 'website' | 'taxId' | 'thanks', label: string, opts: { area?: boolean; placeholder?: string; max: number }) => (
    <label className="wsmk__field">
      <span>{label}</span>
      {opts.area
        ? <textarea className="wsmk__input wsinv-details__area" aria-label={label} placeholder={opts.placeholder} maxLength={opts.max} value={d[key]} onChange={(e) => setD({ ...d, [key]: e.target.value })} />
        : <input className="wsmk__input" aria-label={label} placeholder={opts.placeholder} maxLength={opts.max} value={d[key]} onChange={(e) => setD({ ...d, [key]: e.target.value })} />}
    </label>
  );
  const defaultTerms = defaultTermsOf(d);
  const termsValue = defaultTerms ? presetOf(defaultTerms) : '';
  const numbering = d.numbering ?? DEFAULT_NUMBERING;
  /** A preset becomes the business's terms; plain "Net N" also keeps the old days, so older readers agree. */
  const pickTerms = (id: string) => {
    const { terms: _t, ...rest } = d;
    const terms = termsPreset(id);
    if (!terms) { setD({ ...rest, termsDays: null }); return; }
    const simple = terms.lines.length === 1 && !terms.earlyDiscount && terms.lines[0]!.delay === 'days_after' ? terms.lines[0]!.days : null;
    setD({ ...rest, terms, termsDays: simple });
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    try { invoiceContextLease(ctx)(); } catch (error) { setSaid(refusalOf(error)); return; }
    const rate = tax.trim() ? Number(tax.replace(/[%\s]/g, '')) : null;
    if (rate !== null && (!Number.isFinite(rate) || rate < 0 || rate > 50)) { setSaid('Tax is a percent from 0 to 50, like 8.25.'); return; }
    setSaid(saveInvoiceDetails(ctx.scope, { ...d, taxRate: rate || null }) ? 'Saved. Every invoice prints these.' : 'Those couldn’t be saved on this Mac. Try again.');
  };
  return (
    <details className="wsmk__section wsinv-details" data-details>
      <summary className="wsmk__label">Your details on invoices</summary>
      <form className="wsinv-details__form" onSubmit={save}>
        {field('address', 'Address', { area: true, placeholder: '412 Valencia St\nSan Francisco, CA 94103', max: 300 })}
        <div className="wsinv-details__pair">
          {field('phone', 'Phone', { max: 40 })}
          {field('email', 'Email', { max: 120 })}
        </div>
        <div className="wsinv-details__pair">
          {field('website', 'Website', { max: 120 })}
          {field('taxId', 'Tax ID', { placeholder: 'EIN 12-3456789', max: 60 })}
        </div>
        <div className="wsinv-details__pair">
          <label className="wsmk__field">
            <span>Payment terms</span>
            <select className="wsmk__input" aria-label="Payment terms" value={termsValue} onChange={(e) => pickTerms(e.target.value)}>
              <option value="">Net 30 (SkimpCode’s)</option>
              {TERMS_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {termsValue === 'custom' ? <option value="custom">Your own terms</option> : null}
            </select>
          </label>
          <label className="wsmk__field">
            <span>Tax %</span>
            <input className="wsmk__input" aria-label="Tax percent" inputMode="decimal" placeholder="None" value={tax} onChange={(e) => setTax(e.target.value)} />
          </label>
        </div>
        {d.numbering ? <><div className="wsinv-details__pair">
          <label className="wsmk__field">
            <span>Number starts with</span>
            <input className="wsmk__input" aria-label="Invoice number prefix" maxLength={8} value={numbering.prefix} onChange={(e) => setD({ ...d, numbering: { ...numbering, prefix: e.target.value } })} />
          </label>
          <label className="wsmk__field">
            <span>Digits</span>
            <select className="wsmk__input" aria-label="Invoice number digits" value={String(numbering.padding)} onChange={(e) => setD({ ...d, numbering: { ...numbering, padding: Number(e.target.value) } })}>
              {[3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
        <label className="wsmk__check">
          <input type="checkbox" aria-label="Start numbers again each year" checked={numbering.reset === 'yearly'} onChange={(e) => setD({ ...d, numbering: { ...numbering, reset: e.target.checked ? 'yearly' : 'never' } })} />
          <span>Start again each year (next: {nextNumber(allInvoices().filter((i) => i.kind !== 'credit').map((i) => i.number), numbering, new Date())})</span>
        </label></> : null}
        {d.cashRounding ? <div className="wsinv-details__pair">
          <label className="wsmk__field">
            <span>Round cash totals</span>
            <select className="wsmk__input" aria-label="Cash rounding" value={d.cashRounding ? String(d.cashRounding.step) : ''} onChange={(e) => { const { cashRounding: _r, ...rest } = d; setD(e.target.value ? { ...rest, cashRounding: { step: Number(e.target.value) as RoundingStep, method: d.cashRounding?.method ?? 'nearest' } } : rest); }}>
              <option value="">No rounding</option>
              {ROUNDING_STEPS.map((r) => <option key={r.step} value={r.step}>{r.name}</option>)}
            </select>
          </label>
          {d.cashRounding ? (
            <label className="wsmk__field">
              <span>Which way</span>
              <select className="wsmk__input" aria-label="Rounding direction" value={d.cashRounding.method} onChange={(e) => setD({ ...d, cashRounding: { ...d.cashRounding!, method: e.target.value as RoundingMethod } })}>
                <option value="nearest">Nearest</option>
                <option value="up">Up</option>
                <option value="down">Down</option>
              </select>
            </label>
          ) : null}
        </div> : null}
        {field('thanks', 'Thank-you line', { placeholder: 'Thank you for your business.', max: 160 })}
        <div className="wsmk__steps"><button type="submit" className="wsmk__button" data-step="save-details">Save details</button></div>
        {said ? <p className="wsmk__hint" role="status">{said}</p> : null}
      </form>
    </details>
  );
}

registerMaker({
  ...makerOf('invoice'),
  icon: Receipt,
  Panel: InvoicePanel,
  Document: InvoiceDocument,
  documentWidth: INVOICE_DOCUMENT_WIDTH,
});
