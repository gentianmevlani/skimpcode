/**
 * A model's reading of the owner's texts, kept honest by code. Asked only while the owner has AI reading on.
 *
 * The model is shown conversations with each text's line number and who wrote it ("owner" or "other"), never who the
 * conversation is with (no contact name, number or address; what is written inside a text goes as written), and only
 * conversations where the owner wrote and some text names a number. It answers by pointing:
 * the line that states the price, the line that shows the work is finished, a line that says money was paid, and the
 * total. It writes no amount Morf shows. Code reads the numbers out of the texts it pointed at (`numbersIn`), accepts
 * the total only when it is one of them or the product of two of them, takes a part payment off itself, and throws the
 * job away when any of that cannot be done. So a wrong reading costs the owner a missed job, not a made-up amount.
 *
 * Measured on tests/fixtures/text-threads-{a,b}.json with a model's recorded picks: tests/messages-drafts-corpus.test.ts.
 */
import { hasOtherCurrency, saysInvoiced, saysPaid, type BillDraft, type Said } from './drafts';
import { agoText, firstWords } from './signals';
import type { Row, Thread } from './threads';

/** A job the model pointed at: texts by their own ids (line numbers never leave `parsePicks`), and the total it named. */
export interface Pick {
  readonly price: number;
  readonly done: number;
  readonly paid: number | null;
  readonly paidKind: 'none' | 'part' | 'full';
  /** Dollars, before anything paid. Never shown until code finds it in the price text. */
  readonly total: number;
  readonly what: string | null;
}

/** The most recent texts of a conversation that are sent. */
const ASK_ROWS = 40;
/** The most of one text that is sent. */
const ASK_TEXT = 300;
/** Conversations in one question, and the most their texts may add up to (the rules ride on top, under MESSAGES_ASK_MAX). */
const ASK_BATCH = 8;
const ASK_CHARS = 16_000;

const SMALL: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS: Readonly<Record<string, number>> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

/**
 * Every number a text names, as people write them: "280", "$1,250.50", "1.2k", "twelve hundred". Clock times and dates
 * are left out. Numbers in words count from twenty up, so "one more thing" names none.
 */
export function numbersIn(text: string): number[] {
  const out: number[] = [];
  const t = text
    .replace(/\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ');
  for (const m of t.matchAll(/(\d{1,3}(?:,\d{3})+|\d+)(\.\d{1,2})?\s?(k\b)?/gi)) {
    const v = Math.round(Number((m[1]! + (m[2] ?? '')).replace(/,/g, '')) * (m[3] ? 1000 : 1) * 100) / 100;
    if (Number.isFinite(v) && v > 0) out.push(v);
  }
  let cur = 0;
  let thousands = 0;
  let counting = false;
  const flush = () => { if (counting && thousands + cur >= 20) out.push(thousands + cur); cur = 0; thousands = 0; counting = false; };
  for (const w of t.toLowerCase().replace(/-/g, ' ').split(/[^a-z]+/)) {
    if (w in SMALL) { cur += SMALL[w]!; counting = true; }
    else if (w in TENS) { cur += TENS[w]!; counting = true; }
    else if (w === 'hundred' && counting) cur *= 100;
    else if (w === 'thousand' && counting) { thousands += cur * 1000; cur = 0; }
    else if (w === 'and' && counting) continue;
    else flush();
  }
  flush();
  return [...new Set(out)];
}

/** The texts of a conversation that are sent, and that a pick's line numbers count from. */
const sent = (thread: Thread): readonly Row[] => thread.messages.slice(-ASK_ROWS);
const cut = (text: string): string => { const s = text.replace(/\s+/g, ' ').trim(); return s.length > ASK_TEXT ? `${s.slice(0, ASK_TEXT - 1)}…` : s; };
const linesOf = (thread: Thread): string => sent(thread).map((r, i) => `${i + 1} ${r.fromMe ? 'owner' : 'other'}: ${cut(r.text)}`).join('\n');

/** The conversations worth a model's reading: the owner wrote in it and some text names a number. Newest first. */
export function candidates(threads: readonly Thread[]): Thread[] {
  return threads
    .filter((t) => { const rows = sent(t); return rows.some((r) => r.fromMe) && rows.some((r) => numbersIn(r.text).length > 0); })
    .sort((a, b) => b.messages.at(-1)!.at - a.messages.at(-1)!.at);
}

/** A few conversations per question, in the order given. */
export function batchesOf(threads: readonly Thread[]): Thread[][] {
  const batches: Thread[][] = [];
  let batch: Thread[] = [];
  let chars = 0;
  for (const t of threads) {
    const size = linesOf(t).length;
    if (batch.length && (batch.length >= ASK_BATCH || chars + size > ASK_CHARS)) { batches.push(batch); batch = []; chars = 0; }
    batch.push(t);
    chars += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

const RULES = `Above are conversations between a small-business owner ("owner") and one other person ("other"), oldest text first. Each text starts with its line number.

For each conversation, decide whether there is finished work the other person still owes the owner for, and answer by pointing at lines.

Answer with one JSON array and nothing else: one object per conversation, in the same order, shaped like this:
[{"id":"c1","jobs":[{"what":<two to five words naming the work>,"price_line":<line number>,"done_line":<line number>,"paid_line":<line number, or 0>,"paid":<"none", "part" or "full">,"total":<number>}]}]

Rules:
- A job is work or goods the owner did or made for the other person as a business job. Personal chats, adverts, codes, reminders, and conversations where the owner is the buyer have no jobs: "jobs": [].
- List a job only when a price was agreed AND a line shows the work is already finished, delivered or picked up. A quote nobody accepted, a cancelled or disputed job, or work still scheduled or in progress: "jobs": [].
- price_line: the line that states the agreed price or the final total (the latest one if the price changed).
- done_line: the line that shows the work is finished, delivered or picked up.
- paid_line and paid: if a line says money was already paid, give that line and "full" (the whole amount) or "part" (a deposit or part payment). Otherwise 0 and "none".
- total: the full price of the job in dollars, before taking off anything already paid. It must be a number written in price_line, or the product of two numbers written in price_line (60 at 5 each is 300). Do not take a deposit off yourself.
- A conversation can hold two separate jobs: list both.
- If you cannot tell the price, or whether it is finished: "jobs": [].`;

/** The question for one batch: its conversations as c1, c2, …, then what to answer. */
export function askFor(batch: readonly Thread[]): string {
  return `${batch.map((t, i) => `Conversation c${i + 1}:\n${linesOf(t)}`).join('\n\n')}\n\n${RULES}`;
}

const whole = (v: unknown): number => (typeof v === 'number' && Number.isInteger(v) ? v : NaN);
const dollars = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && /^\$?\s?\d[\d,]*(?:\.\d+)?$/.test(v.trim()) ? Number(v.replace(/[$,\s]/g, '')) : NaN);

/**
 * The model's answer as picks per conversation (Thread.key). Null when it is not the JSON asked for. A job that points
 * outside its conversation or names no total is dropped; a conversation the answer leaves out is absent, so it is not
 * taken to have nothing.
 */
export function parsePicks(text: string, batch: readonly Thread[]): Map<string, Pick[]> | null {
  const from = text.indexOf('[');
  const to = text.lastIndexOf(']');
  if (from < 0 || to <= from) return null;
  let answer: unknown;
  try { answer = JSON.parse(text.slice(from, to + 1)); } catch { return null; }
  if (!Array.isArray(answer)) return null;
  const out = new Map<string, Pick[]>();
  for (const entry of answer as { id?: unknown; jobs?: unknown }[]) {
    const n = typeof entry?.id === 'string' ? /^c(\d+)$/.exec(entry.id.trim()) : null;
    const thread = n ? batch[Number(n[1]) - 1] : undefined;
    if (!thread || !Array.isArray(entry.jobs)) continue;
    const rows = sent(thread);
    const idAt = (line: number): number | null => rows[line - 1]?.id ?? null;
    const picks: Pick[] = [];
    for (const job of entry.jobs as Record<string, unknown>[]) {
      const price = idAt(whole(job?.price_line));
      const done = idAt(whole(job?.done_line));
      const total = dollars(job?.total);
      if (price === null || done === null || !(total > 0)) continue;
      const paidKind = job.paid === 'part' || job.paid === 'full' ? job.paid : 'none';
      picks.push({ price, done, paid: idAt(whole(job.paid_line)), paidKind, total, what: typeof job.what === 'string' && job.what.trim() ? job.what.trim() : null });
    }
    out.set(thread.key, picks);
  }
  return out;
}

const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.005;
const said = (r: Row): Said => ({ id: r.id, at: r.at, said: firstWords(r.text) });
const named = (what: string | null): string => { const w = (what ?? '').replace(/\s+/g, ' ').trim(); return w ? firstWords(w.charAt(0).toUpperCase() + w.slice(1), 60) : 'Work'; };

/**
 * The drafts a conversation's picks stand up to. A pick becomes a draft only when its texts are still there, its total
 * is a number in the price text or the product of two of them, a part payment is the one smaller amount in the text
 * said to hold it, something is left to pay, and no later text plainly says it was paid when the model said it was not.
 */
export function draftsFromPicks(thread: Thread, picks: readonly Pick[], now: number): BillDraft[] {
  const out: BillDraft[] = [];
  const row = (id: number | null): Row | undefined => (id === null ? undefined : thread.messages.find((r) => r.id === id));
  for (const pick of picks) {
    const price = row(pick.price);
    const done = row(pick.done);
    if (!price || !done || pick.paidKind === 'full' || hasOtherCurrency(price.text)
      || !Number.isSafeInteger(Math.round(pick.total * 100))
      || thread.messages.some((entry) => entry.at >= done.at && saysInvoiced(entry))) continue;
    const numbers = numbersIn(price.text);
    const inText = numbers.some((n) => near(n, pick.total)) || numbers.some((x, i) => numbers.some((y, k) => k > i && near(x * y, pick.total)));
    if (!inText) continue;
    let owed = pick.total;
    let part: BillDraft['part'];
    if (pick.paidKind === 'part') {
      const paid = row(pick.paid);
      const amounts = paid ? numbersIn(paid.text).filter((n) => n < pick.total) : [];
      if (!paid || amounts.length !== 1) continue;
      owed = pick.total - amounts[0]!;
      part = { cents: Math.round(amounts[0]! * 100), said: said(paid) };
    } else if (thread.messages.some((r) => r.at > price.at && saysPaid(r))) continue;
    const cents = Math.round(owed * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) continue;
    out.push({ key: thread.key, who: thread.who, clientId: thread.clientId, what: named(pick.what), cents, price: said(price), done: said(done), ago: agoText(Math.max(0, now - done.at)), ai: true, ...(part ? { part } : {}) });
  }
  return out;
}
