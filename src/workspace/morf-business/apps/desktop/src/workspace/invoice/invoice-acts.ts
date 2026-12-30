/**
 * One InvoiceAct done in the Invoice maker, the same way whether the owner said it, pressed it, or a kept routine runs
 * it (routines/). The maker's talk handler and its routine executor both come here, so a routine does exactly what the
 * owner did. Sending is never done here: `email` and `text` open the send step for the owner's press.
 */
import { addDays, invoiceWidgetId, totals, ymd, type Invoice } from '../../invoices/model';
import { invoiceStyleName, loadInvoiceDetails, saveInvoiceDetails, saveInvoiceStyle, type InvoiceDetails } from '../../invoices/invoice-styles';
import { DEFAULT_NUMBERING, nextNumber } from '../../invoices/numbering';
import { earlyDiscountOf, installments, presetOf, termsPreset, type PaymentTerms } from '../../invoices/terms';
import type { InvoiceLook } from '../../invoices/mail';
import { invoke } from '../../widget-runtime/runtime';
import { allInvoices, changeInvoice, findInvoice, invoiceSession } from '../../widget-runtime/invoices';
import { exportPdf, makeInvoice, reviseInvoice, saveInvoiceDraft, type MakerCustomer } from './invoice-flow';
import type { InvoiceAct } from './invoice-talk';
import type { Act, Executor } from '../../routines/routines';

/** What an act needs from the maker it runs in. */
export interface InvoiceActEnv {
  readonly scope: string;
  customers(): Promise<readonly MakerCustomer[]>;
  /** The business's look now (brand, pay line, style, details). */
  look(): InvoiceLook;
  /** The invoice in hand. */
  current(): Invoice | null;
  setCurrent(id: string | null): void;
  /** Throws when the business changed under the maker. */
  lease(): void;
  /** Opens the send step for the owner's press. */
  openStep(step: 'email' | 'text'): void;
}

export interface ActDone {
  readonly ok: boolean;
  readonly say: string;
  /** Nothing after this can run (no invoice, or it couldn't be started). */
  readonly stop?: boolean;
}

/** The customer the owner named: the one whose name it is, or the only one whose name starts or holds it. */
export function customerNamed(customers: readonly MakerCustomer[], said: string): MakerCustomer | null {
  const n = said.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!n) return null;
  const exact = customers.filter((c) => c.name.toLowerCase() === n || c.contact?.toLowerCase() === n);
  if (exact.length === 1) return exact[0]!;
  const starts = customers.filter((c) => c.name.toLowerCase().startsWith(n) || c.contact?.toLowerCase().startsWith(n));
  if (starts.length === 1) return starts[0]!;
  const holds = customers.filter((c) => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(`${c.name} ${c.contact ?? ''}`.toLowerCase()));
  return holds.length === 1 ? holds[0]! : null;
}

/**
 * A new invoice starts with the business's own tax, and its old "Net N" days when it has no terms of its own yet (the
 * invoice capability already gave it the business's terms, numbering and rounding).
 */
export function startWithDetails(id: string, details: InvoiceDetails): void {
  const inv = findInvoice(id);
  const days = inv && !inv.terms ? details.termsDays : null;
  const tax = inv && !inv.taxRate ? details.taxRate : null;
  if (days === null && tax === null) return;
  changeInvoice(id, (now) => {
    const [y, m, d] = now.issued.split('-').map(Number);
    return {
      ...now,
      ...(days !== null ? { due: ymd(addDays(new Date(y!, m! - 1, d!), days)) } : {}),
      ...(tax !== null ? { taxRate: tax } : {}),
    };
  });
}

/** The terms an act names: a preset by id, or the owner's own. */
export const termsOfAct = (act: Extract<InvoiceAct, { kind: 'terms' }>): PaymentTerms | null => ('terms' in act && act.terms ? act.terms as PaymentTerms : termsPreset(act.preset ?? ''));

const short = (day: string): string => { const [y, m, d] = day.split('-').map(Number); return new Date(y!, m! - 1, d!).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
const ROUND_NAMES: Readonly<Record<number, string>> = { 5: 'nickel', 10: 'dime', 100: 'dollar' };

/** The terms as the owner would say them back: "Half now, half by Dec 18." */
export function termsSaid(terms: PaymentTerms, inv: Pick<Invoice, 'issued' | 'lines' | 'taxRate' | 'discount' | 'kind' | 'cashRounding'>): string {
  const total = totals(inv).total;
  const parts = installments(terms, total, inv.issued);
  const last = parts[parts.length - 1]!;
  const when = (day: string) => (day === inv.issued ? 'now' : `by ${short(day)}`);
  if (presetOf(terms) === 'half') return `Half now, half ${when(last.due)}.`;
  if (parts.length > 1) return `${parts.length} payments, the last ${when(last.due)}.`;
  const early = earlyDiscountOf(terms, total, inv.issued);
  if (last.due === inv.issued) return 'Due on receipt.';
  return early ? `Due ${when(last.due)}, or ${early.percent}% off if paid by ${short(early.by)}.` : `Due ${when(last.due)}.`;
}

/** Does one act. Email and text only open their step: the owner presses Send. */
export async function doInvoiceAct(act: InvoiceAct, env: InvoiceActEnv): Promise<ActDone> {
  env.lease();
  if (act.kind === 'new') { env.setCurrent(null); return { ok: true, say: 'A new invoice. Who is it for?' }; }
  if (act.kind === 'style') { saveInvoiceStyle(env.scope, act.style); return { ok: true, say: `It’s in the ${invoiceStyleName(act.style)} style now.` }; }
  if (act.kind === 'rounding' || act.kind === 'numbering') {
    // The business's own setting (what every new invoice gets), said back as what changes.
    const details = loadInvoiceDetails(env.scope);
    if (act.kind === 'numbering') {
      const numbering = { ...(details.numbering ?? DEFAULT_NUMBERING), reset: act.reset };
      if (!saveInvoiceDetails(env.scope, { ...details, numbering })) return { ok: false, say: 'That couldn’t be saved on this Mac. Try again.' };
      const next = nextNumber(allInvoices().filter((i) => i.kind !== 'credit').map((i) => i.number), numbering, new Date());
      return { ok: true, say: act.reset === 'yearly' ? `New invoices start at ${next} and count again each year.` : `New invoices count straight on: next is ${next}.` };
    }
    const { cashRounding: _old, ...rest } = details;
    const rounding = act.step ? { step: act.step, method: act.method } : null;
    if (!saveInvoiceDetails(env.scope, rounding ? { ...rest, cashRounding: rounding } : rest)) return { ok: false, say: 'That couldn’t be saved on this Mac. Try again.' };
    const current = env.current();
    if (current?.status === 'draft') {
      await invoke('invoice', 'setRounding', { id: current.id, rounding }, { origin: 'hand', widgetId: invoiceWidgetId(current.id) });
      env.lease();
    }
    return { ok: true, say: rounding ? `Totals round ${act.method === 'nearest' ? 'to the nearest' : `${act.method} to the`} ${ROUND_NAMES[act.step]} now.` : 'Totals aren’t rounded now.' };
  }
  if (act.kind === 'start') {
    const list = await env.customers().catch(() => []);
    env.lease();
    const who = customerNamed(list, act.billTo);
    const made = await makeInvoice(who, who?.name ?? act.billTo, [], null);
    env.lease();
    if (!made.result.ok) return { ok: false, say: made.result.say, stop: true };
    startWithDetails(made.id, loadInvoiceDetails(env.scope));
    env.setCurrent(made.id);
    const inv = findInvoice(made.id);
    return { ok: true, say: `${inv?.number ?? 'A new invoice'} for ${who?.name ?? act.billTo}${who ? '' : ', who isn’t in your customers yet'}.` };
  }
  const current = env.current();
  if (!current) return { ok: false, say: 'Who is the invoice for? Say “invoice” and their name.', stop: true };
  switch (act.kind) {
    case 'change': {
      if (current.status !== 'draft') return { ok: false, say: `${current.number} is issued, so it can’t be changed now.` };
      const r = await reviseInvoice(current, act.said);
      env.lease();
      return { ok: r.ok, say: r.say };
    }
    case 'terms': {
      const terms = termsOfAct(act);
      if (!terms) return { ok: false, say: 'I don’t know those terms.' };
      const r = await invoke('invoice', 'setTerms', { id: current.id, terms }, { origin: 'hand', widgetId: invoiceWidgetId(current.id) });
      env.lease();
      return { ok: r.ok, say: r.ok ? termsSaid(terms, current) : r.say };
    }
    case 'repeat': {
      const r = await invoke('invoice', 'setRepeat', { id: current.id, every: act.every, until: act.until ?? null }, { origin: 'hand', widgetId: invoiceWidgetId(current.id) });
      env.lease();
      if (!r.ok) return { ok: false, say: r.say };
      return { ok: true, say: act.every ? `I’ll make it again every ${act.every}${act.until ? ` until ${short(act.until)}` : ''}.` : 'It won’t repeat any more.' };
    }
    case 'credit': {
      const r = await invoke('invoice', 'creditNote', { id: current.id }, { origin: 'hand', widgetId: invoiceWidgetId(current.id) });
      env.lease();
      const note = invoiceSession.get();
      if (r.ok && note && note !== current.id) env.setCurrent(note);
      return { ok: r.ok, say: r.say };
    }
    case 'save': { const r = await saveInvoiceDraft(current.id); env.lease(); return { ok: r.ok, say: r.say }; }
    case 'issue': { const r = await invoke('invoice', 'issue', { id: current.id }, { origin: 'morf', widgetId: invoiceWidgetId(current.id) }); env.lease(); return { ok: r.ok, say: r.say }; }
    case 'pdf': {
      const r = await exportPdf(current, env.look(), env.scope);
      env.lease();
      return r.ok ? { ok: true, say: `Saved ${r.name} in your Invoices folder.` } : { ok: false, say: r.say };
    }
    case 'email':
    case 'text':
      env.openStep(act.kind);
      return { ok: true, say: act.kind === 'email' ? 'Check where it goes, then press Send email.' : 'Check the words, then press Send text.' };
  }
}

// ── Routines: a kept routine's steps, run through the same acts ──────────────────────────────────────────────────────

const KINDS: ReadonlySet<string> = new Set(['start', 'change', 'style', 'terms', 'repeat', 'credit', 'rounding', 'numbering', 'pdf', 'email', 'text', 'save', 'issue', 'new']);

/** An InvoiceAct as a routine's step (plain JSON). */
export const asAct = (act: InvoiceAct): Act => act as unknown as Act;

/**
 * The maker's executor for routines (routines/use-routines). `ask` opens the send step and settles with what the
 * owner's press sent, or null when they cancelled: a routine's email or text goes only on that press.
 */
export function invoiceExecutor(env: InvoiceActEnv, ask: (step: 'email' | 'text') => Promise<ActDone | null>): Executor {
  let sent: ActDone | null = null;
  return {
    async confirm(act) {
      if (act.kind !== 'email' && act.kind !== 'text') return true;
      sent = await ask(act.kind);
      return sent !== null;
    },
    async run(act) {
      if (!KINDS.has(act.kind)) return { ok: false, say: 'That step isn’t one the Invoice maker knows.' };
      if (act.kind === 'email' || act.kind === 'text') {
        const done = sent ?? { ok: false, say: 'It wasn’t sent.' };
        sent = null;
        return { ok: done.ok, say: done.say };
      }
      const done = await doInvoiceAct(act as unknown as InvoiceAct, env);
      return { ok: done.ok, say: done.say };
    },
  };
}
