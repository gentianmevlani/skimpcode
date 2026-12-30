/**
 * After an invoice is made from a conversation (MessagesPanel `make`): text it, nudge when nothing comes in, and notice
 * when a text says it was paid. Pure: what to offer and what Morf proposes to say. Nothing here sends; the owner reads
 * the words, changes them if they like, and presses Send, each time.
 *
 * The pay line is the owner's own: a link or a few words ("Venmo @casa-tamal") they gave once. Morf makes no link.
 */
import { balance, money, stateOf, totals, type Invoice } from '../invoices/model';
import { saysPaid, type Said } from './drafts';
import { firstWords } from './signals';
import type { Followed } from './state';
import type { Thread } from './threads';

const DAY = 86_400_000;
/** How long after texting the invoice Morf offers a nudge, and how long after each nudge it offers the next. */
export const NUDGE_AFTER = 3 * DAY;
export const NUDGE_AGAIN = 4 * DAY;

export type Step = 'paid' | 'send' | 'nudge' | 'wait';
const ORDER: Readonly<Record<Step, number>> = { paid: 0, send: 1, nudge: 2, wait: 3 };

export interface FollowUp {
  readonly invoice: Invoice;
  /** The conversation it came from (Thread.key). */
  readonly key: string;
  readonly who: string;
  readonly what: string;
  /** What is still to pay. */
  readonly cents: number;
  readonly step: Step;
  /** Messages' own id for the conversation, to send into; null when Messages gave none or the texts have aged out. */
  readonly chat: string | null;
  /** What Morf proposes to send, for the owner to read and change. Empty when there is nothing to send. */
  readonly text: string;
  /** When Morf last texted about it. */
  readonly last: number | null;
  /** The text, since the invoice was made, that says it was paid. */
  readonly paid: Said | null;
}

const named = (what: string): string => (what === 'Work' ? 'the work' : what.charAt(0).toLowerCase() + what.slice(1));
const howToPay = (payLine: string): string => (payLine.trim() ? ` You can pay here: ${payLine.trim()}` : '');

export const invoiceText = (what: string, cents: number, payLine: string): string => `Hi! The total for ${named(what)} is ${money(cents)}.${howToPay(payLine)} Thank you!`;
export const nudgeText = (what: string, cents: number, payLine: string): string => `Hi! Just checking in on the ${money(cents)} for ${named(what)}.${howToPay(payLine)} Thank you!`;

/** What comes next for each invoice made from texts: what needs the owner first, then the longest waiting. */
export function followUps(followed: readonly Followed[], invoices: readonly Invoice[], threads: readonly Thread[], now: number, payLine: string): FollowUp[] {
  const out: FollowUp[] = [];
  for (const f of followed) {
    const invoice = invoices.find((i) => i.id === f.invoice);
    if (!invoice || invoice.status === 'void' || stateOf(invoice) === 'paid') continue;
    const cents = invoice.status === 'issued' ? balance(invoice) : totals(invoice).total;
    if (cents <= 0) continue;
    const thread = threads.find((t) => t.key === f.key);
    const said = thread?.messages.find((r) => r.at > f.made && saysPaid(r));
    const last = f.sent.length ? Math.max(...f.sent) : null;
    const step: Step = said ? 'paid' : last === null ? 'send' : now - last >= (f.sent.length === 1 ? NUDGE_AFTER : NUDGE_AGAIN) ? 'nudge' : 'wait';
    out.push({
      invoice, key: f.key, who: thread?.who ?? invoice.billTo, what: f.what, cents, step,
      chat: [...(thread?.messages ?? [])].reverse().find((r) => r.guid)?.guid ?? null,
      text: step === 'send' ? invoiceText(f.what, cents, payLine) : step === 'nudge' ? nudgeText(f.what, cents, payLine) : '',
      last,
      paid: said ? { id: said.id, at: said.at, said: firstWords(said.text) } : null,
    });
  }
  return out.sort((a, b) => ORDER[a.step] - ORDER[b.step] || (a.last ?? 0) - (b.last ?? 0));
}
