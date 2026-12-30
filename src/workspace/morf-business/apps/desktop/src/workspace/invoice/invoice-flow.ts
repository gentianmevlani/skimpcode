/**
 * The Workspace's Invoice maker, without its look (owner, 2026-11-15): pick a customer from the records and the lines
 * (work done and not billed, or typed in), and the invoice is made in the business's real ledger through the invoice
 * capability (widget-runtime/invoices.ts), never a model of its own. Then Save, Export PDF into the business's Invoices
 * folder, or send it: by email through Mail, or by text through Messages, the paths the rest of Morf already uses, each
 * only after the owner presses Send on what they were shown. A sample business never sends.
 */
import type { CanvasBridge, MessagesSendResult } from '../../../shared/desktop-canvas';
import { findUnbilled, type BillingStore } from '../../billing/unbilled';
import { records as businessRecords } from '../../business/businesses';
import { invoiceDocument, invoiceFileName, invoiceMailOf, type InvoiceLook } from '../../invoices/mail';
import { balance, invoiceWidgetId, newId, totals, ymd, type CustomerLink, type Invoice, type JobLink } from '../../invoices/model';
import { invoiceText } from '../../messages/follow';
import { loadFollowed, messagesSwitch, saveFollowed } from '../../messages/state';
import { threadsOf, type Client } from '../../messages/threads';
import { SAMPLE_NOT_SENT, type MadeLine } from '../../widget-runtime/invoices';
import { invoke } from '../../widget-runtime/runtime';
import type { ActionResult } from '../../widget-runtime/registry';
import { majorToCents } from '../../data/money';

/** A customer the invoice can be made out to, as the records have them. */
export interface MakerCustomer {
  readonly id: string;
  readonly name: string;
  readonly contact: string | null;
  readonly email: string | null;
  readonly phone: string | null;
}

/** A line Morf offers from the records: work done and not billed. */
export interface SuggestedLine extends MadeLine {
  /** Stable while the records behind it stay the same. */
  readonly key: string;
  readonly job: JobLink | null;
  /** What Morf noticed that the owner should check (a missing email, a figure taken from the contract). */
  readonly notes: readonly string[];
}

const s = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The business's customers: its records store's, or, for a business kept in Morf, its own records. By name. */
export async function readCustomers(store: BillingStore | null): Promise<MakerCustomer[]> {
  if (store) {
    const rows = await store.query<{ id: string; name: string; contact: string | null; email: string | null; phone: string | null }>(
      `SELECT id::text AS id, name, contact_name AS contact, email_address AS email, phone_number AS phone FROM clients WHERE organization_id = $1 ORDER BY name`,
      [store.tenantId],
    );
    return rows.filter((r) => s(r.name)).map((r) => ({ id: r.id, name: r.name.trim(), contact: s(r.contact), email: s(r.email), phone: s(r.phone) }));
  }
  return [...businessRecords.get().customers]
    .filter((c) => s(c.name))
    .map((c) => ({ id: c.id, name: c.name.trim(), contact: null, email: s(c.email), phone: s(c.phone) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Work done for this customer and not billed yet, from the records alone (billing/unbilled.ts): one line each. */
export async function unbilledFor(store: BillingStore | null, customerId: string, today: string): Promise<SuggestedLine[]> {
  if (!store) return [];
  const items = await findUnbilled(store, today);
  return items
    .filter((item) => item.client?.id === customerId && item.dueCents !== null && item.dueCents > 0)
    .map((item) => ({
      key: `${item.project.id}:${item.cover}`,
      description: item.kind === 'final'
        ? `Final bill, ${item.project.number} ${item.project.name}`
        : `Pay application ${item.draft?.number ?? ''}, ${item.project.number} ${item.project.name}`.replace(/ {2,}/g, ' '),
      quantity: 1,
      unit: null,
      rate: item.dueCents!,
      job: { id: item.project.id, number: item.project.number, name: item.project.name, address: item.project.address },
      notes: [...item.missing, ...item.notes],
    }));
}

/** A typed line: words, how many and the price for one ("1,200.50" or "$85"), or null while it isn't a line yet. */
export function typedLine(description: string, quantity: string, price: string): MadeLine | null {
  const words = description.trim();
  const qty = Number(quantity.replace(/,/g, '').trim() || '1');
  if (!words || words.length > 200 || !Number.isFinite(qty) || qty <= 0 || qty > 1e6 || !price.trim()) return null;
  try {
    const rate = majorToCents(price.replace(/[$,\s]/g, '').replace(/^\./, '0.').replace(/\.$/, ''));
    return rate < 0 ? null : { description: words, quantity: qty, unit: null, rate };
  } catch { return null; }
}

const asLink = (c: MakerCustomer | null): CustomerLink | null => (c ? { id: c.id, name: c.name, contact: c.contact, email: c.email } : null);

/**
 * Makes the invoice in the business's ledger, through the invoice capability's own `make` action: the same checks, the
 * same numbering, the same record the invoice card and Morf's words use.
 */
export async function makeInvoice(customer: MakerCustomer | null, billTo: string, lines: readonly MadeLine[], job: JobLink | null, now: Date = new Date()): Promise<{ readonly result: ActionResult; readonly id: string }> {
  const id = newId(now);
  const result = await invoke('invoice', 'make', { id, billTo: billTo || customer?.name || '', customer: asLink(customer), job, lines }, { origin: 'hand', widgetId: invoiceWidgetId(id) });
  return { result, id };
}

// ── The Workspace's invoice in hand, per business ───────────────────────────────────────────────────────────────────

const CURRENT_KEY = 'morf.workspace.invoice.v1';
const currentKey = (scope: string) => `${CURRENT_KEY}:${scope}`;
/** The invoice the Workspace was on for this business, so reopening it carries on. */
export function loadCurrent(storage: Pick<Storage, 'getItem'> | null, scope: string): string | null {
  try { const id = storage?.getItem(currentKey(scope)) ?? null; return id && /^[a-z0-9]{1,40}$/.test(id) ? id : null; } catch { return null; }
}
export function saveCurrent(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, scope: string, id: string | null): void {
  try { if (id) storage?.setItem(currentKey(scope), id); else storage?.removeItem(currentKey(scope)); } catch { /* the Workspace starts over next time */ }
}

// ── Save and Export ──────────────────────────────────────────────────────────────────────────────────────────────────

/** Save: the capability's own, which says it was saved only once the record is written. */
export const saveInvoiceDraft = (id: string): Promise<ActionResult> => invoke('invoice', 'save', { id }, { origin: 'hand', widgetId: invoiceWidgetId(id) });

/** Morf's change from the owner's words ("make it net 30", "add the deposit"): the capability's plain-English reader. */
export const reviseInvoice = (inv: Invoice, said: string): Promise<ActionResult> =>
  invoke('invoice', 'change', { id: inv.id, said, rev: inv.rev }, { origin: 'morf', widgetId: invoiceWidgetId(inv.id) });

/** Export PDF: the branded page printed to a PDF in this business's Invoices folder. The saved name, or why not. */
export async function exportPdf(inv: Invoice, look: InvoiceLook, scope: string): Promise<{ readonly ok: true; readonly name: string } | { readonly ok: false; readonly say: string }> {
  const files = globalThis.window?.morfBusinessFiles;
  if (!files?.savePdf) return { ok: false, say: "Saving a PDF needs SkimpCode's desktop app." };
  const name = await files.savePdf(scope, 'invoices', invoiceFileName(inv), invoiceDocument(inv, look)).catch(() => null);
  return name ? { ok: true, name } : { ok: false, say: `${inv.number} couldn't be saved as a PDF. Try again.` };
}

// ── Sending: shown first, sent only on the owner's press, never for a sample ────────────────────────────────────────

/** What the owner is shown before an email goes: where to, and the subject; or why it can't go. */
export type EmailPlan = { readonly ok: true; readonly to: string; readonly subject: string } | { readonly ok: false; readonly say: string };

export function emailPlan(inv: Invoice, look: InvoiceLook, sample: boolean): EmailPlan {
  if (sample) return { ok: false, say: SAMPLE_NOT_SENT };
  if (inv.sentAt) return { ok: false, say: `${inv.number} was already sent${inv.sentTo ? ` to ${inv.sentTo}` : ''}.` };
  const mail = invoiceMailOf(inv, look);
  if ('problem' in mail) return { ok: false, say: mail.problem };
  return { ok: true, to: mail.to, subject: mail.subject };
}

/**
 * The owner pressed Send on the email they were shown: the capability's own send (it issues a draft first, goes through
 * the one mailer with its sample and made-up-address guards, keeps a copy in Invoices, and says sent only when Mail did).
 */
export async function sendByEmail(inv: Invoice, sample: boolean): Promise<ActionResult> {
  if (sample) return { ok: false, say: SAMPLE_NOT_SENT };
  return invoke('invoice', 'send', { id: inv.id }, { origin: 'hand', widgetId: invoiceWidgetId(inv.id) });
}

/** What the owner is shown before a text goes: to whom, into which Messages conversation, and the words; or why not. */
export type TextPlan = { readonly ok: true; readonly who: string; readonly chat: string; readonly key: string; readonly text: string } | { readonly ok: false; readonly say: string };

/** The words, from the same line the Messages panel texts an invoice with (messages/follow.ts), with the pay line. */
export function textWords(inv: Invoice, payLine: string): string {
  const what = inv.lines.length === 1 ? inv.lines[0]!.description : inv.job?.name ?? 'Work';
  const owed = inv.status === 'issued' ? balance(inv) : totals(inv).total;
  return invoiceText(what, owed, payLine);
}

/**
 * Finds the customer's conversation in Messages on this Mac, read only while the owner has Messages on (src/messages:
 * the switch is theirs), the same way the Messages panel reads it. Nothing is sent here.
 */
export async function textPlan(inv: Invoice, customer: MakerCustomer | null, payLine: string, sample: boolean, canvas: Pick<CanvasBridge, 'readMessages' | 'sendMessage'> | undefined): Promise<TextPlan> {
  if (sample) return { ok: false, say: SAMPLE_NOT_SENT };
  if (!canvas?.readMessages || !canvas.sendMessage) return { ok: false, say: "Texting goes through Messages, from SkimpCode's desktop app." };
  if (!messagesSwitch.get()) return { ok: false, say: 'Turn on Texts in Settings, under Business, so SkimpCode can find the conversation to send it into.' };
  if (!customer || (!customer.phone && !customer.email)) return { ok: false, say: `There's no phone number on file for ${inv.billTo}.` };
  let read;
  try { read = await canvas.readMessages(); } catch { read = { ok: false as const, reason: 'error' as const }; }
  if (!read.ok) return { ok: false, say: read.reason === 'no-access' ? 'SkimpCode needs Full Disk Access to find the conversation in Messages.' : "Messages couldn't be read just now. Try again." };
  const client: Client = { id: customer.id, name: customer.name, phone: customer.phone, email: customer.email };
  const thread = threadsOf(read.rows, [client]).find((t) => t.clientId === customer.id);
  const chat = thread ? [...thread.messages].reverse().find((r) => r.guid)?.guid ?? null : null;
  if (!thread || !chat) return { ok: false, say: `There's no recent conversation with ${customer.name} in Messages. Text them once from Messages, then send again.` };
  return { ok: true, who: customer.name, chat, key: thread.key, text: textWords(inv, payLine) };
}

const TEXT_WHY: Readonly<Record<'no-access' | 'no-chat' | 'error', string>> = {
  'no-access': 'Your Mac hasn’t let SkimpCode send through Messages yet. Open System Settings, then Privacy & Security, then Automation, and turn on Messages under SkimpCode.',
  'no-chat': 'SkimpCode couldn’t find that conversation in Messages.',
  error: 'Messages didn’t send that. Try again.',
};

/**
 * The owner pressed Send on the words they were shown (and may have changed). A draft is issued first, by the
 * capability's own Issue; then Messages sends it from their number. The Messages panel follows it up from there.
 */
export async function sendByText(inv: Invoice, plan: Extract<TextPlan, { ok: true }>, words: string, sample: boolean, canvas: Pick<CanvasBridge, 'sendMessage'> | undefined, now: () => number = Date.now): Promise<ActionResult> {
  if (sample) return { ok: false, say: SAMPLE_NOT_SENT };
  if (!canvas?.sendMessage) return { ok: false, say: "Texting goes through Messages, from SkimpCode's desktop app." };
  const text = words.trim();
  if (!text) return { ok: false, say: 'Write what to send first.' };
  if (inv.status === 'draft') {
    const issued = await invoke('invoice', 'issue', { id: inv.id }, { origin: 'hand', widgetId: invoiceWidgetId(inv.id) });
    if (!issued.ok) return issued;
  }
  let result: MessagesSendResult;
  try { result = await canvas.sendMessage({ chat: plan.chat, text }); } catch { result = { ok: false, reason: 'error' }; }
  if (!result.ok) return { ok: false, say: TEXT_WHY[result.reason] };
  const what = inv.lines.length === 1 ? inv.lines[0]!.description : inv.job?.name ?? 'Work';
  const followed = loadFollowed();
  const mine = followed.find((f) => f.invoice === inv.id);
  saveFollowed(mine
    ? followed.map((f) => (f.invoice === inv.id ? { ...f, sent: [...f.sent, now()] } : f))
    : [...followed, { invoice: inv.id, key: plan.key, what, made: now(), sent: [now()] }]);
  return { ok: true, say: result.opened ? 'WhatsApp is open with the words ready. Press send there.' : `Texted ${plan.who} about ${inv.number}.` };
}

/** Today, as the records date it. */
export const today = (now: Date = new Date()): string => ymd(now);
