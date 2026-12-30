/**
 * Work that is done and not billed, read from the words of each conversation (threads.ts). No model reads a text: these
 * are plain word lists and dollar amounts, so every draft points at the texts that caused it.
 *
 * A conversation is cut into jobs: a customer asking a price after the owner has written starts a new one, and so does
 * a payment. A job is ready to bill when the owner named a price Morf can read as one amount, a text says the work is
 * finished, and no text in it says the work was billed or money moved. Bare totals need the customer's acceptance.
 * Morf leaves out what it cannot tell: several amounts with no total, a
 * rate, a deposit, a price only the customer named, a job with a deposit already paid.
 */
import { majorToCents } from '../data/money';
import { money, newId, newInvoice, type Invoice } from '../invoices/model';
import { agoText, asksPrice, firstWords } from './signals';
import type { Row, Thread } from './threads';

/** A text a draft came from: enough to show it and find it again. */
export interface Said { readonly id: number; readonly at: number; readonly said: string }

export interface BillDraft {
  /** The conversation (Thread.key). */
  readonly key: string;
  readonly who: string;
  readonly clientId: string | null;
  /** What the work was, in the customer's words or the owner's; "Work" when no text says. */
  readonly what: string;
  readonly cents: number;
  /** The owner's text that named the price. */
  readonly price: Said;
  /** A customer reply accepting a price written without a currency symbol. */
  readonly acceptance?: Said;
  /** The text that says the work is finished. */
  readonly done: Said;
  /** How long ago the work was finished. */
  readonly ago: string;
  /** Read by a model and checked by code (picks.ts). Absent: read from the word lists here. */
  readonly ai?: true;
  /** A deposit or part payment a text says was made, which `cents` already leaves out. */
  readonly part?: { readonly cents: number; readonly said: Said };
}

const plain = (text: string) => text.toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
const sentences = (text: string) => text.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+/).filter(Boolean);

const DECIMAL = '(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?';
const AMOUNT = new RegExp(`(?<![-+\\w])\\$\\s*(${DECIMAL})(k\\b)?(?!\\d|[.,]\\d)|(?<![\\d.,+\\-])\\b(${DECIMAL})(k)?\\s*(?:dollars|bucks|usd)\\b`, 'g');
const TOTAL_BEFORE = /\btotal(?:\s+(?:is|of|was|comes to|came to|will be|would be))?\s*:?\s*$/;
const TOTAL_AFTER = /^\s*(?:in\s+)?total\b/;
/** "$5 each", "$85 an hour", "$30/dozen": a rate, not what the job comes to. */
const RATE_AFTER = /^\s*(?:each|apiece|ea\b|per\b|an?\s+(?:hour|hr|dozen|piece|day|person|head|foot|ft|yard|pound|lb)\b|\/\s?\w)/;
const DEPOSIT = /\bdeposit\b|\bdown\b/;
/** The owner's own spending ("I paid $40 for the parts") is not a price. */
const SPENT = /\b(?:i|we) (?:paid|spent)\b|\bcost (?:me|us)\b/;
export const hasOtherCurrency = (text: string): boolean => /[£€¥₹]|\b(?:cad|aud|nzd|sgd|gbp|eur|mxn|inr|brl)\b/i.test(text);

function asCents(dollars: string, thousands: boolean): number | null {
  try {
    const cents = majorToCents(dollars.replace(/,/g, '')) * (thousands ? 1_000 : 1);
    return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
  } catch { return null; }
}

/**
 * What a text charges, in cents: the amount said as the total, else the one amount that is not a rate or a deposit.
 * Null when it names no money or Morf cannot tell which amount is the price.
 */
export function totalIn(text: string): number | null {
  const s = plain(text);
  if (SPENT.test(s) || hasOtherCurrency(s)) return null;
  const totals: number[] = [];
  const others: number[] = [];
  for (const m of s.matchAll(AMOUNT)) {
    const cents = asCents((m[1] ?? m[3])!, !!(m[2] || m[4]));
    if (cents === null) continue;
    const before = s.slice(0, m.index);
    const after = s.slice(m.index + m[0].length);
    if (TOTAL_BEFORE.test(before) || TOTAL_AFTER.test(after)) totals.push(cents);
    else if (!RATE_AFTER.test(after) && !DEPOSIT.test(after.slice(0, 12)) && !DEPOSIT.test(before.slice(-14))) others.push(cents);
  }
  const said = totals.length ? totals : others;
  return said.length && said[0]! > 0 && said.every((c) => c === said[0]) ? said[0]! : null;
}

const BARE_TOTAL = new RegExp(`(?<![.\\w$,+-])(${DECIMAL})(k)?\\s+(?:all[ -]in|even(?!\\s+(?:if|though|when)\\b)|parts (?:and|&) labou?r|installed|(?:in )?total)\\b|\\bcame to\\s+(${DECIMAL})(k\\b)?(?!\\w|[.,]\\d)`, 'g');
const ACCEPTED = /^(?:ok(?:ay)?\b|yes\b|yep\b|deal\b|perfect\b|fine\b|go ahead\b|do it\b|sounds (?:good|fair)\b|book me\b|that works\b)/;
const ACCEPTANCE_CONDITION = /\b(?:if|unless|but|instead|cheaper|too much|too (?:high|expensive)|not|can't|cannot|cancel)\b/;

/** A bare number counts only in a price phrase that the customer accepts. */
function acceptedTotal(row: Row, later: readonly Row[]): { cents: number; acceptance: Said } | null {
  const text = plain(row.text);
  if (SPENT.test(text) || hasOtherCurrency(text)) return null;
  const totals = [...text.matchAll(BARE_TOTAL)].map((m) => asCents((m[1] ?? m[3])!, !!(m[2] || m[4])));
  if (totals[0] == null || totals.some((cents) => cents !== totals[0])) return null;
  const reply = later.find((candidate) => {
    const words = plain(candidate.text);
    return !candidate.fromMe && ACCEPTED.test(words) && !words.includes('?') && !ACCEPTANCE_CONDITION.test(words);
  });
  return reply ? { cents: totals[0], acceptance: said(reply) } : null;
}

/** A plan or a maybe, not a thing that happened. */
const NOT_YET = /\b(?:not|never|almost|nearly|half|will|should|would|could|gonna|going to|when|once|if|until|till|hope|hopefully|trying|need to|have to|want|soon|yet|tomorrow|to be)\b|n't\b|'ll\b/;
const DONE_ME = /\ball (?:done|finished|set|wrapped up|taken care of)\b|\bfinished(?: up)?\b|\b(?:is|are|it's|that's|job's|everything's|we're) (?:all |now )?(?:done|complete|completed|fixed|installed|finished)\b|\bgot (?:it|that|them|everything) (?:done|fixed|installed|finished)\b|\b(?:it's|they're|that's|is|are|all) ready\b|\bready (?:for (?:pick ?up|you)|to (?:go|be picked up|pick up))\b|\bdropped (?:(?:it|them|that|everything) off|off (?:the|your))\b|\bdelivered\b|\bwrapped up\b|\bgood to go\b/;
/** A whole sentence that is one word of it: "Done.", "Ready!". */
const DONE_WORD = /^(?:done|finished|completed?|ready|delivered|installed)$/;
const DONE_THEM = /\bpicked (?:(?:it|them|that|everything|the \w+|my \w+) up|up (?:the|my|our)\b)|\breceived (?:it|them|the|my|our)\b|\b(?:it|they|everything|the (?:order|package)) (?:arrived|came in|got here)\b/;

const states = (text: string, words: (s: string) => boolean, not: RegExp) =>
  sentences(plain(text)).some((s) => !s.endsWith('?') && !not.test(s) && words(s.replace(/[.!?]+$/, '')));

/** The owner says the work is finished, or the customer says they have it. A plan, a maybe or a question is neither. */
export function saysDone(row: Pick<Row, 'fromMe' | 'text'>): boolean {
  return states(row.text, (s) => (row.fromMe ? DONE_ME.test(s) || DONE_WORD.test(s) : DONE_THEM.test(s)), NOT_YET);
}

const NO_PAY = /\b(?:not|never|will|gonna|going to|can|could|should|when|once|if|tomorrow|soon)\b|n't\b|'ll\b/;
const PAID_THEM = /\bpaid\b|\bpayment (?:sent|made)\b|\bsent (?:you |it |over )?(?:the |a |my |that )?(?:\$\s?\d|payment|money|deposit|venmo|zelle|check|cash)|\b(?:venmo'?e?d|zelled|cash ?app'?e?d|paypal'?e?d|transferred|wired)\b|\bmailed (?:you )?(?:the|a|your|my) check\b|\b(?:left|dropped off) (?:the |a |you a |your )?(?:check|cash|money)\b/;
const PAID_ME = /\bgot (?:it|the|your) (?:payment|money|check|venmo|zelle|cash|deposit)\b|\bgot your \$|\breceived (?:(?:the|your) )?(?:payment|money|check|venmo|zelle|cash|deposit)\b|\bpayment received\b|\bthanks for (?:the |your )?(?:payment|paying|check|venmo|zelle|money)\b|\bpaid in full\b|\byou're (?:all )?paid\b/;

/** The customer says they paid, or the owner says it arrived. An offer ("you can venmo me"), a plan or a question is neither. */
export function saysPaid(row: Pick<Row, 'fromMe' | 'text'>): boolean {
  return states(row.text, (s) => (row.fromMe ? PAID_ME : PAID_THEM).test(s), NO_PAY);
}

const INVOICED_ME = /\b(?:sent|emailed|texted|issued|shared|forwarded|attached) (?:you )?(?:the |your |an? )?invoice\b|\binvoice (?:is|was|has been) (?:sent|issued|attached)\b/;
const INVOICED_THEM = /\b(?:got|received|saw) (?:the |my |our |your |an? )?invoice\b/;

export function saysInvoiced(row: Pick<Row, 'fromMe' | 'text'>): boolean {
  return states(row.text, (text) => (row.fromMe ? INVOICED_ME : INVOICED_THEM).test(text), NOT_YET);
}

/** One job's texts each: a customer asking a price after the owner has written starts the next, and so does a payment. */
function jobsOf(rows: readonly Row[]): Row[][] {
  const jobs: Row[][] = [];
  let job: Row[] = [];
  for (const row of rows) {
    const asksAgain = !row.fromMe && asksPrice(row.text) && job.some((r) => r.fromMe);
    if (job.length && (asksAgain || saysPaid(job.at(-1)!))) { jobs.push(job); job = []; }
    job.push(row);
  }
  if (job.length) jobs.push(job);
  return jobs;
}

const ASKED = /\b(?:how much|price|pricing|quote|estimate|cost|charge)\b.*?\b(?:for|to|on|of)\s+(.+)$/i;
const PRICED_FOR = /\bfor\s+(.+?)(?:[.,!?;]|$)/i;
/** "$280 for you": said to someone, not what the work was. */
const NOT_WORK = /^(?:you|u|it|that|this|them|those|these|everything|all|both|now|today|me|us|cash)$/i;

function tidy(words: string | undefined): string | null {
  const w = (words ?? '').replace(/[.!?]+$/, '').replace(/^(?:the|a|an|my|our|your|some)\s+/i, '').trim();
  return w && !NOT_WORK.test(w) ? firstWords(w.charAt(0).toUpperCase() + w.slice(1)) : null;
}

/** What the work was: what the customer asked a price for, else what the owner priced it "for", else "Work". */
function workOf(ask: Row | undefined, price: Row): string {
  const asked = ask ? sentences(ask.text).map((s) => tidy(ASKED.exec(s)?.[1])).find(Boolean) : null;
  return asked ?? tidy(PRICED_FOR.exec(price.text.replace(/\s+/g, ' '))?.[1]) ?? 'Work';
}

const said = (r: Row): Said => ({ id: r.id, at: r.at, said: firstWords(r.text) });
const last = (rows: readonly Row[], is: (r: Row) => boolean): Row | undefined => [...rows].reverse().find(is);

/** What marks a draft as the same one the next time the texts are read. */
export const draftId = (d: Pick<BillDraft, 'key' | 'done'>): string => `${d.key}:${d.done.id}`;

/**
 * Every job that is done and not billed, the longest waiting first. `billed` holds the ids (draftId) the owner already
 * made an invoice from.
 */
export function draftsOf(threads: readonly Thread[], now: number, billed: ReadonlySet<string> = new Set()): BillDraft[] {
  const out: BillDraft[] = [];
  for (const thread of threads) {
    for (const job of jobsOf(thread.messages)) {
      if (job.some((row) => saysPaid(row) || saysInvoiced(row))) continue;
      const done = last(job, saysDone);
      if (!done) continue;
      const priced = job.flatMap((row, index) => {
        if (!row.fromMe) return [];
        const explicit = totalIn(row.text);
        const accepted = explicit === null ? acceptedTotal(row, job.slice(index + 1)) : null;
        const cents = explicit ?? accepted?.cents;
        return cents === undefined ? [] : [{ row, cents, acceptance: accepted?.acceptance }];
      }).at(-1);
      if (!priced) continue;
      const draft: BillDraft = {
        key: thread.key, who: thread.who, clientId: thread.clientId,
        what: workOf(job.find((r) => !r.fromMe && asksPrice(r.text)), priced.row),
        cents: priced.cents,
        price: said(priced.row), done: said(done), ago: agoText(Math.max(0, now - done.at)),
        ...(priced.acceptance ? { acceptance: priced.acceptance } : {}),
      };
      if (!billed.has(draftId(draft))) out.push(draft);
    }
  }
  return out.sort((a, b) => a.done.at - b.done.at);
}

/**
 * The invoice a draft becomes once the owner asks for it: one line, for exactly the amount the text named. A draft in
 * the ledger's own sense too: not issued, not sent, nothing owed until the owner says so.
 */
export function invoiceFor(d: BillDraft, from: string, existing: readonly Invoice[], now: Date = new Date()): Invoice {
  return {
    ...newInvoice(d.who, from, existing, now),
    lines: [{ id: newId(now), description: d.part ? `${d.what} (balance after ${money(d.part.cents)} paid)` : d.what, quantity: 1, unit: null, rate: d.cents }],
    customer: d.clientId ? { id: d.clientId, name: d.who, contact: null, email: null } : null,
  };
}
