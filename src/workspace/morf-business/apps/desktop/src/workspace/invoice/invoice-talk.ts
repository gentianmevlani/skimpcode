/**
 * What the owner says about an invoice, read into steps for the Invoice maker (owner, 2026-11-16: "you should be able to
 * talk to morf about the whole thing and it gets its done"). One sentence can carry several:
 *
 *   "invoice Peter Tran for 3 hours of drywall at $85 an hour, classic style, and email it"
 *     → start (Peter Tran), change ("for 3 hours of drywall at $85 an hour"), style (classic), email
 *   "add $120 in materials and make it net 15"   → change
 *   "use the bold template", "save it as a pdf", "text it to him", "start another one"
 *
 * By rule, like the invoice's own reader (invoices/hear.ts): nothing is guessed that was not said. Sending is never done
 * from words alone: `email` and `text` open the send step for the owner's press.
 */
import { invoiceRequest } from '../../invoices/hear';
import { styleInWords, type InvoiceStyleId } from '../../invoices/invoice-styles';
import type { PaymentTerms } from '../../invoices/terms';
import { business } from '../../plumbline/business-context';
import { loadRoutines, routineInWords } from '../../routines/routines';

export type InvoiceAct =
  | { readonly kind: 'start'; readonly billTo: string }
  | { readonly kind: 'change'; readonly said: string }
  | { readonly kind: 'style'; readonly style: InvoiceStyleId }
  /** Payment terms: a preset by id (terms.ts TERMS_PRESETS), or the owner's own installments. */
  | { readonly kind: 'terms'; readonly preset?: string; readonly terms?: PaymentTerms }
  /** Make it again every month, quarter or year (until a date); null every stops it. */
  | { readonly kind: 'repeat'; readonly every: 'month' | 'quarter' | 'year' | null; readonly until?: string }
  /** A credit note for the invoice in hand. */
  | { readonly kind: 'credit' }
  /** Round cash totals (the business's setting, and the draft in hand): 0 is no rounding. */
  | { readonly kind: 'rounding'; readonly step: 0 | 5 | 10 | 100; readonly method: 'nearest' | 'up' | 'down' }
  /** Number new invoices by year ("INV-2026-0001") or straight on. */
  | { readonly kind: 'numbering'; readonly reset: 'yearly' | 'never' }
  | { readonly kind: 'pdf' }
  | { readonly kind: 'email' }
  | { readonly kind: 'text' }
  | { readonly kind: 'save' }
  | { readonly kind: 'issue' }
  | { readonly kind: 'new' };

const LEAD = '(?:,?\\s*(?:and|then|also|&)?\\s*(?:please\\s+)?)';
const IT = '(?:it|this|that|this one|that one|the invoice|the draft)';
const STEPS: readonly (readonly [InvoiceAct['kind'], RegExp])[] = [
  ['pdf', new RegExp(`${LEAD}\\b(?:save|export|make|download|print|keep|turn)\\s+(?:${IT}\\s+)?(?:as|to|into)?\\s*(?:an?\\s+)?pdf\\b|${LEAD}\\b(?:an?\\s+)?pdf(?:\\s+(?:of it|copy))?\\b`, 'i')],
  ['text', new RegExp(`${LEAD}\\b(?:text|message|imessage)\\s+${IT}(?:\\s+to\\s+(?:them|him|her|the customer))?\\b|${LEAD}\\bsend\\s+(?:${IT}\\s+)?(?:by|as an?|over)\\s+(?:text|message|imessage)\\b`, 'i')],
  ['email', new RegExp(`${LEAD}\\b(?:e-?mail|send)\\s+${IT}(?:\\s+(?:to\\s+(?:them|him|her|the customer)|over|off|out))?(?:\\s+by\\s+e-?mail)?\\b|${LEAD}\\bsend\\s+(?:${IT}\\s+)?by\\s+e-?mail\\b`, 'i')],
  ['save', new RegExp(`${LEAD}\\bsave\\s+(?:${IT})?(?:\\s+as\\s+(?:an?\\s+)?draft)?(?:\\s+for now)?\\b`, 'i')],
  ['issue', new RegExp(`${LEAD}\\b(?:issue|finali[sz]e)\\s+${IT}\\b`, 'i')],
  ['new', /\b(?:start|make|do|begin|open)\s+(?:another|a new|a fresh|new)\s+(?:one|invoice)\b/i],
];

/**
 * Terms that are more than a due date ("net 15" stays a change: it is a due date the invoice's reader already knows).
 * Taken out of the words before the rest is read, so "2/10 net 30" isn't also read as a due date.
 */
const TERMS_SAID: readonly (readonly [string, RegExp])[] = [
  ['2-10-net30', /(?:,?\s*(?:and|with)?\s*)\b(?:terms\s+)?(?:2\s*\/\s*10,?\s*net\s*30|2%\s*(?:off\s+)?(?:in\s+)?10(?:\s+days)?,?\s*net\s*30)\b/i],
  ['half', /(?:,?\s*(?:and|with)?\s*)\b(?:half|50%)\s+(?:now|up ?front|down)(?:,?\s*(?:and\s+)?(?:half|50%|the rest)\s+in\s+30\s+days)?/i],
  ['eonm', /(?:,?\s*(?:and|with)?\s*)\b(?:due\s+(?:at\s+)?(?:the\s+)?)?end of next month\b/i],
];

const MONTH_NAMES = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const EVERY = '(?:every\\s+(month|quarter|3 months|three months|year)|(monthly|quarterly|yearly|annually))';
const REPEAT = new RegExp(`(?:,?\\s*(?:and|then)?\\s*)\\b(?:(?:send|bill|invoice|repeat|do|make)\\s+(?:it|this|that|them|him|her)\\s+(?:again\\s+)?)?${EVERY}(?:\\s+until\\s+([a-z]+)(?:\\s+(\\d{4}))?)?\\b`, 'i');
const STOP_REPEAT = /(?:,?\s*(?:and|then)?\s*)\b(?:stop|don'?t)\s+(?:repeating|sending it every\s+\w+)\b(?:\s+(?:it|this))?/i;
const CREDIT = /(?:,?\s*(?:and|then)?\s*)\b(?:(?:make|do|issue|write|create|give(?: them)?)\s+(?:a\s+|the\s+)?credit(?:\s+note)?(?:\s+(?:for|on)\s+(?:that|it|this|the invoice|this invoice|that invoice))?|credit\s+(?:it|that|this)(?:\s+back)?)\b/i;
const ROUND = /(?:,?\s*(?:and|then)?\s*)\b(?:(no|stop|don'?t)\s+round(?:ing)?|round\s+(?:(up|down)\s+)?(?:(?:it|the totals?|totals|cash)\s+)?(?:(up|down)\s+)?to\s+the\s+(?:nearest\s+)?(nickel|5\s*(?:¢|cents?)|dime|10\s*(?:¢|cents?)|dollar|buck))\b/i;
const NUMBER_BY_YEAR = /(?:,?\s*(?:and|then)?\s*)\b(?:(stop\s+)?number(?:ing)?\s+(?:them\s+|invoices\s+|my invoices\s+)?by\s+(?:the\s+)?year|start\s+(?:the\s+)?numbers?\s+(?:again|over)\s+each\s+year)\b/i;

/** "until June": the last day of the next June from today (this June when it hasn't ended yet). */
function untilMonth(name: string, year: string | undefined, now: Date): string | null {
  const m = MONTH_NAMES.indexOf(name.slice(0, 3).toLowerCase());
  if (m < 0) return null;
  let y = year ? Number(year) : now.getFullYear();
  if (!year && m < now.getMonth()) y += 1;
  const last = new Date(y, m + 1, 0).getDate();
  return `${y}-${String(m + 1).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

/** The setting-like steps the words name (terms, repeating, credit, rounding, numbering), taken out of the words. */
function settingsIn(text: string, now: Date): { acts: InvoiceAct[]; credit: boolean; rest: string } {
  let rest = text;
  const acts: InvoiceAct[] = [];
  for (const [preset, pattern] of TERMS_SAID) {
    const m = pattern.exec(rest);
    if (m) { acts.push({ kind: 'terms', preset }); rest = rest.replace(m[0], ' '); break; }
  }
  const stop = STOP_REPEAT.exec(rest);
  if (stop) { acts.push({ kind: 'repeat', every: null }); rest = rest.replace(stop[0], ' '); }
  const rep = REPEAT.exec(rest);
  if (rep) {
    const said = (rep[1] ?? rep[2] ?? '').toLowerCase();
    const every = /quarter|3|three/.test(said) ? 'quarter' : /year|annual/.test(said) ? 'year' : 'month';
    const until = rep[3] ? untilMonth(rep[3], rep[4], now) : null;
    if (!rep[3] || until) { acts.push({ kind: 'repeat', every, ...(until ? { until } : {}) }); rest = rest.replace(rep[0], ' '); }
  }
  const round = ROUND.exec(rest);
  if (round) {
    const to = (round[4] ?? '').toLowerCase();
    const step = round[1] ? 0 : /nickel|5/.test(to) ? 5 : /dime|10/.test(to) ? 10 : 100;
    const way = (round[2] ?? round[3] ?? '').toLowerCase();
    acts.push({ kind: 'rounding', step, method: way === 'up' ? 'up' : way === 'down' ? 'down' : 'nearest' });
    rest = rest.replace(round[0], ' ');
  }
  const numbering = NUMBER_BY_YEAR.exec(rest);
  if (numbering) { acts.push({ kind: 'numbering', reset: numbering[1] ? 'never' : 'yearly' }); rest = rest.replace(numbering[0], ' '); }
  const credit = CREDIT.exec(rest);
  if (credit) rest = rest.replace(credit[0], ' ');
  return { acts, credit: !!credit, rest };
}

/** Words that are about what an invoice says: money, hours, tax, terms, lines. */
const ABOUT = /\$|\d|\b(?:hours?|hrs?|tax|due|net|discount|off|materials?|labou?r|deposit|note|lines?|remove|take off|add|charge[sd]?|price|rate|each|receipt|bill (?:it )?to|that'?s it|done)\b/i;

const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/^[\s,.;:&-]+|[\s,.;:&-]+$/g, '').replace(/^(?:and|then|also)\s+/i, '').trim();

/** The steps the words ask for, in the order they should be done. */
export function readInvoiceTalk(words: string, now: Date = new Date()): InvoiceAct[] {
  // Curly apostrophes, as a phone or a Mac types them ("next week’s"), read as straight ones.
  let t = ` ${words.trim().replace(/[’‘]/g, "'").replace(/[.!?]+$/, '')} `;
  const acts: InvoiceAct[] = [];
  const style = styleInWords(t);
  if (style) t = t.replace(style.said, ' ');
  const req = invoiceRequest(t.replace(/\s+/g, ' ').trim());
  const later: InvoiceAct[] = [];
  let rest = req ? ` ${req.rest} ` : t;
  const settings = settingsIn(rest, now);
  rest = settings.rest;
  for (const [kind, pattern] of STEPS) {
    if (kind === 'new' && req) continue;
    const m = pattern.exec(rest);
    if (m) { later.push({ kind } as InvoiceAct); rest = rest.replace(m[0], ' '); }
  }
  if (req) acts.push({ kind: 'start', billTo: req.billTo });
  else if (later.some((a) => a.kind === 'new')) acts.push({ kind: 'new' });
  const said = tidy(rest);
  if (said && ABOUT.test(said)) acts.push({ kind: 'change', said });
  acts.push(...settings.acts);
  if (style) acts.push({ kind: 'style', style: style.style });
  // Saving, issuing, exporting and sending come last: on the invoice as the words left it. A credit note needs it issued.
  for (const kind of ['save', 'issue', 'pdf', 'email', 'text'] as const) {
    if (later.some((a) => a.kind === kind)) acts.push({ kind } as InvoiceAct);
    if (kind === 'issue' && settings.credit) acts.push({ kind: 'credit' });
  }
  return acts;
}

/** A question about invoices ("how much did I invoice in March?") is the business answers', not the maker's. */
const QUESTION = /^(?:how|what|which|who|when|why|where|did|do|does|have|has|is|are|was|were)\b(?!.*\b(?:make|build|create|start|draft|write|prepare|send)\s+(?:me\s+)?(?:an?\s+)?invoice\b)/i;

/**
 * Whether the words are for the Invoice maker. Anywhere: asking for an invoice to be made, or naming invoices with a
 * style or a PDF. While the maker's tab is showing: any step it can do, or a change to what the invoice says.
 */
export function claimsInvoiceTalk(words: string, onTab: boolean): boolean {
  const w = words.trim();
  if (!w || QUESTION.test(w)) return false;
  if (invoiceRequest(w.replace(/[.!?]+$/, ''))) return true;
  if (/\binvoices?\b/i.test(w) && (styleInWords(w) || /\b(?:style|template|design|layout)s?\b|\bpdf\b/i.test(w))) return true;
  // A routine the owner kept in the Invoice maker: "invoice Rivera like last time", "do Invoice … email it".
  if (keptRoutineSaid(w)) return true;
  if (!onTab) return false;
  return readInvoiceTalk(w).length > 0;
}

/** Whether the words run one of this business's kept invoice routines. */
function keptRoutineSaid(words: string): boolean {
  if (!/\b(?:like|same as)\s+(?:last|the last)\s+time\b|\bthe usual\b|\bsame way\b|\b(?:run|do|use)\s+/i.test(words)) return false;
  let storage: Storage | null = null;
  try { storage = typeof window === 'undefined' ? null : window.localStorage; } catch { return false; }
  return routineInWords(words, loadRoutines(storage, business.get().scope), 'invoice') !== null;
}
