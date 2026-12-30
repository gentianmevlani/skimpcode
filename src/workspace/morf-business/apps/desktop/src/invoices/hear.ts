/**
 * What the owner says about an invoice, in plain English, turned into changes (owner, 2026-11-11: "he says it in plain
 * english and morf builds it, adds up all the invoice lines, and puts a total ... things like that need to be very
 * natural to morf"). Deterministic: the same words always make the same invoice, and nothing is guessed that was not
 * said. What it cannot read it leaves alone, and Morf says so.
 *
 *   "3 hours of drywall repair at $85 an hour and $120 in materials"   two lines
 *   "2 ceiling fans at 60 each", "charged him 450 for the tile install"   per item, flat
 *   "3 hours at 120", "3 hours at $120/hr", "2 units at 45.50"   a count at a price is that many at that price
 *   "plus 8% tax", "10% off", "$50 discount", "due in 14 days", "net 15", "due friday", "due on receipt"
 *   "take off the materials", "note: thanks for your business", "that's it"
 */
import { addDays, displayDate, money, newId, ymd, type Invoice, type InvoiceLine } from './model';

export interface Heard {
  readonly add: readonly Omit<InvoiceLine, 'id'>[];
  readonly remove: readonly string[];
  readonly taxRate?: number;
  readonly discount?: { readonly percent: number } | { readonly cents: number };
  readonly due?: string;
  readonly note?: string;
  readonly done: boolean;
}

const WORDS: Readonly<Record<string, number>> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, half: 0.5, couple: 2,
};
export const NUM = '(?:\\d[\\d,]*(?:\\.\\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|half(?: an?)?|a couple(?: of)?)';
export const qty = (w: string): number => {
  const t = w.trim().replace(/,/g, '').replace(/^a couple(?: of)?$/, 'couple').replace(/^half an?$/, 'half');
  return /^\d/.test(t) ? Number(t) : WORDS[t] ?? 1;
};

/** Money said any way: "$85", "85 dollars", "1.5k", "$1,200.50". Cents. */
const MONEY = /\$\s?(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\b|\b(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\s*(?:dollars?|bucks|usd)\b/;
/** A count, not money, when it follows the number ("3 hours", "2 units"). */
const NOT_MONEY = '(?!\\s*(?:hours?|hrs?|days?|%|percent|units?|pieces?|pcs|items?|sq))';
/** A bare number that is money because of the word before it ("at 85", "for 450", "materials were 120"). */
const BARE = new RegExp(`\\b(?:at|for|@|is|was|were|cost|costs|of|charged(?: (?:him|her|them))?|bill(?:ed)?(?: (?:him|her|them))?)\\s+(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s?(k)?\\b${NOT_MONEY}`);
/** The price of one, said after "at" or "@" ("2 units at 45.50"): taken before a "for 2" that only leads the count. */
const AT = new RegExp(`(?:\\bat|@)\\s*(\\d[\\d,]*(?:\\.\\d{1,2})?)\\s?(k)?\\b${NOT_MONEY}`);
/** A bare number that is a rate because of what follows it ("85 an hour", "60 each"). */
const RATE = /\b(\d[\d,]*(?:\.\d{1,2})?)\s?(k)?\s*(?=(?:an? |per |\/ ?)(?:hour|hr|day|piece|unit|item)\b|\/hr\b|each\b|apiece\b)/;
const cents = (n: string, k?: string): number => Math.round(Number(n.replace(/,/g, '')) * (k ? 1000 : 1) * 100);

/** The money in a clause, in cents, and the words that said it. */
export function moneyIn(text: string): { cents: number; said: string } | null {
  const m = MONEY.exec(text);
  if (m) return { cents: m[1] !== undefined ? cents(m[1], m[2]) : cents(m[3]!, m[4]), said: m[0] };
  const r = RATE.exec(text);
  if (r) return { cents: cents(r[1]!, r[2]), said: r[0] };
  const a = AT.exec(text);
  if (a) return { cents: cents(a[1]!, a[2]), said: a[0] };
  const b = BARE.exec(text);
  if (b) return { cents: cents(b[1]!, b[2]), said: b[0] };
  // "1.5k for the deck", "450 for the tile install": a number leading the charge, said as thousands or before "for".
  const k = /\b(\d[\d,]*(?:\.\d+)?)k\b/.exec(text) ?? /^\s*(\d[\d,]*(?:\.\d{1,2})?)(?=\s+(?:for|on|to)\b)/.exec(text);
  if (k) return { cents: cents(k[1]!, /k\b/.test(k[0]) ? 'k' : undefined), said: k[0] };
  return null;
}

const UNITS: readonly [RegExp, string][] = [
  [/\b(?:an? |per |\/ ?)(?:hour|hr)\b|\/hr\b|\bhourly\b/, 'hour'],
  [/\b(?:an? |per |\/ ?)day\b|\bdaily\b/, 'day'],
  [/\b(?:per |\/ ?)(?:sq(?:uare)? ?(?:ft|foot|feet))\b/, 'sq ft'],
  [/\beach\b|\b(?:an? |per )(?:piece|unit|item)\b|\bapiece\b/, 'item'],
];
const COUNTED: Readonly<Record<string, RegExp>> = {
  hour: new RegExp(`(${NUM})\\s*(?:hours?|hrs?)\\b`),
  day: new RegExp(`(${NUM})\\s*days?\\b`),
  'sq ft': new RegExp(`(${NUM})\\s*(?:sq(?:uare)? ?(?:ft|feet|foot))\\b`),
  item: new RegExp(`^(${NUM})\\s+(?!hours?|hrs?|days?)`),
};

const FILLER = /\b(?:i|we|he|she|they|him|her|them|it|was|were|is|the|for|of|in|on|at|with|worth|charged?|billed?|bill|cost|costs|did|do|some|total|plus|also|then|that|this|my|our|his|their|add|put|include)\b/g;

function describe(raw: string): string {
  const words = raw.replace(FILLER, ' ').replace(/^\s*and\b|\band\s*$/g, ' ').replace(/[^\p{L}\p{N}&'/ -]/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^(?:a|an)\s+/, '');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

/**
 * A count said without a rate word ("3 hours at 120", "2 units at 45.50", "4 fans at $60"): how many, of what unit. The
 * unit word of an hour or a day goes with the count; a thing's own name ("units", "fans") stays to describe the line.
 */
const COUNTS: readonly { readonly re: RegExp; readonly unit: string; readonly keepsName: boolean }[] = [
  { re: new RegExp(`(${NUM})\\s*(?:hours?|hrs?)\\b`), unit: 'hour', keepsName: false },
  { re: new RegExp(`(${NUM})\\s*days?\\b`), unit: 'day', keepsName: false },
  { re: new RegExp(`(${NUM})\\s*(?:sq(?:uare)? ?(?:ft|feet|foot))\\b`), unit: 'sq ft', keepsName: false },
  { re: /^(?:(?:add|put|include|charge|bill|also)\s+)?(?:for\s+|of\s+)?(\d[\d,]*(?:\.\d+)?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|a couple(?: of)?)\s+(?=[a-z])/, unit: 'item', keepsName: true },
];

/** One line out of a clause, or null when it names no money. */
export function lineOf(clause: string): Omit<InvoiceLine, 'id'> | null {
  let text = ` ${clause.toLowerCase().trim()} `;
  let unit = UNITS.find(([re]) => re.test(text))?.[1] ?? null;
  const found = moneyIn(text);
  if (!found) return null;
  const rate = found.cents;
  // "at 120", "@ $45.50": the price of one, when a count leads the charge. "for $300" is the price of the lot.
  const at = text.indexOf(found.said);
  const priceEach = /^\s*(?:at|@)\b|^\s*@/.test(found.said) || /(?:\bat|@)\s*$/.test(text.slice(0, at));
  text = text.replace(found.said, ' ');
  let quantity = 1;
  let span = '';
  if (unit) {
    // The rate's own "an hour" / "each" goes first, so it is never read as the quantity.
    for (const [re] of UNITS) text = text.replace(re, ' ');
    const counted = COUNTED[unit]!.exec(text.trim());
    if (counted) { quantity = qty(counted[1]!); text = text.replace(counted[0], ' '); }
  } else {
    for (const c of COUNTS) {
      const counted = c.re.exec(text.trim());
      if (!counted) continue;
      const n = qty(counted[1]!);
      if (priceEach) {
        // "3 hours at 120": three hours at $120 each, never one line of $120 called "3".
        unit = c.unit;
        quantity = n;
        text = text.replace(c.keepsName ? counted[1]! : counted[0], ' ');
      } else if (!c.keepsName) {
        // "3 hours for $300": one charge for the lot, and the line says how long it was.
        span = `${counted[1]} ${c.unit}${n === 1 || c.unit === 'sq ft' ? '' : 's'}`;
        text = text.replace(counted[0], ' ');
      }
      break;
    }
  }
  const words = text.replace(/\b(?:dollars?|bucks|usd|hours?|hrs?|days?)\b/g, ' ');
  let description = describe(words);
  // A bare number left over is not a description ("3" from "3 hours for $300").
  if (/^[\d.,\s]*$/.test(description)) description = '';
  description ||= unit === 'hour' || span.endsWith('hours') || span.endsWith('hour') ? 'Labor' : 'Work';
  if (span) description = `${description}, ${span}`;
  return { description, quantity, unit, rate };
}

const count = (n: number): string => String(Number.isInteger(n) ? n : Number(n.toFixed(2)));
const plural = (n: number, one: string, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;

/**
 * One line as Morf says it back, with its own figures: "3 hours at $120.00", "3 hours of drywall repair at $85.00",
 * "2 × Ceiling fans at $60.00", "Materials for $120.00".
 */
export function lineSaid(l: Omit<InvoiceLine, 'id'>, currency = 'USD'): string {
  const price = money(l.rate, currency);
  const of = /^labou?r$/i.test(l.description) ? '' : ` of ${l.description.charAt(0).toLowerCase()}${l.description.slice(1)}`;
  if (l.unit === 'hour') return `${plural(l.quantity, 'hour')}${of} at ${price}`;
  if (l.unit === 'day') return `${plural(l.quantity, 'day')}${of} at ${price}`;
  if (l.unit === 'sq ft') return `${plural(l.quantity, 'sq ft', 'sq ft')}${of} at ${price}`;
  if (l.quantity !== 1 || l.unit === 'item') return `${count(l.quantity)} × ${l.description} at ${price}`;
  return `${l.description} for ${price}`;
}

/** What was added, said back: the line itself when there is one, else how many. */
export const addedSaid = (lines: readonly Omit<InvoiceLine, 'id'>[], currency = 'USD'): string =>
  (lines.length === 1 ? `added ${lineSaid(lines[0]!, currency)}` : `added ${lines.length} lines`);

/** What else changed, said back the same way wherever it was heard (hear.ts, draft.ts). */
export const taxSaid = (rate: number): string => (rate ? `set tax to ${rate}%` : 'took the tax off');
export const discountSaid = (cents: number, currency = 'USD'): string => `took ${money(cents, currency)} off`;
export const dueSaid = (day: string): string => `made it due ${displayDate(day)}`;

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function dueOf(text: string, now: Date): { due: string; said: string } | null {
  let m = /\bdue (?:up)?on receipt\b|\bdue (?:today|now|immediately)\b/.exec(text);
  if (m) return { due: ymd(now), said: m[0] };
  m = new RegExp(`\\bdue in (${NUM}) (days?|weeks?)\\b`).exec(text) ?? /\bnet ?(\d+)\b()/.exec(text);
  if (m) return { due: ymd(addDays(now, qty(m[1]!) * (m[2]?.startsWith('week') ? 7 : 1))), said: m[0] };
  m = /\bdue (?:on |by |this |next )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/.exec(text);
  if (m) {
    const want = DAYS.indexOf(m[1]!);
    const ahead = ((want - now.getDay() + 7) % 7) || 7;
    return { due: ymd(addDays(now, ahead)), said: m[0] };
  }
  m = /\bdue (?:on |by )?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?\b/.exec(text);
  if (m) {
    const at = new Date(now.getFullYear(), MONTHS.indexOf(m[1]!), Number(m[2]));
    if (at < new Date(now.getFullYear(), now.getMonth(), now.getDate())) at.setFullYear(at.getFullYear() + 1);
    return { due: ymd(at), said: m[0] };
  }
  return null;
}

const DONE = /^(?:ok(?:ay)?[,\s]+)?(?:that'?s (?:it|all|everything)|thats (?:it|all)|all done|done|finished?|looks good|perfect|nothing else|no(?:pe)?(?:,? that'?s it)?|we'?re good)[.!]*$/;

export function hear(said: string, now: Date = new Date()): Heard {
  // Thousands separators go first: clauses split at commas, and "materials for 1,250" was billed as $1.00 (2026-11-11).
  let text = said.toLowerCase().replace(/[“”]/g, '"').replace(/[’]/g, "'").replace(/(\d),(?=\d{3}(?!\d))/g, '$1').trim();
  const done = DONE.test(text) || /[,.]?\s*(?:and )?that'?s (?:it|all)[.!]*$/.test(text);
  text = text.replace(/[,.]?\s*(?:and )?that'?s (?:it|all)[.!]*$/, '');
  if (DONE.test(text)) return { add: [], remove: [], done: true };

  let note: string | undefined;
  const n = /\b(?:add a note|note|memo)\s*(?:saying|that says|:)?\s*(.+)$/i.exec(said);
  if (n) { note = n[1]!.trim().replace(/^["']|["']$/g, ''); text = text.slice(0, text.indexOf(n[0].toLowerCase().slice(0, 4))); }

  let taxRate: number | undefined;
  const t = /\b(?:plus |add |with |and )?(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:sales )?tax\b|\btax (?:of |at |is )?(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(text);
  if (t) { taxRate = Number(t[1] ?? t[2]); text = text.replace(t[0], ' '); }
  else if (/\bno tax\b|\bwithout tax\b|\btax free\b/.test(text)) { taxRate = 0; text = text.replace(/\bno tax\b|\bwithout tax\b|\btax free\b/, ' '); }

  let discount: Heard['discount'];
  const dp = /\b(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:off|discount)\b/.exec(text);
  const dc = /\$?\s?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:dollars? )?(?:off|discount)\b|\bdiscount of \$?\s?(\d[\d,]*(?:\.\d{1,2})?)/.exec(text);
  if (dp) { discount = { percent: Number(dp[1]) }; text = text.replace(dp[0], ' '); }
  else if (dc) { discount = { cents: cents(dc[1] ?? dc[2]!) }; text = text.replace(dc[0], ' '); }

  const d = dueOf(text, now);
  if (d) text = text.replace(d.said, ' ');

  const add: Omit<InvoiceLine, 'id'>[] = [];
  const remove: string[] = [];
  // Clauses: a clause without money joins the next one ("tile and grout for $300" is one line).
  let carry = '';
  for (const raw of text.split(/\s*(?:[,;]|\band\b|\bplus\b|\balso\b|\bthen\b)\s*/)) {
    const clause = raw.trim();
    if (!clause) continue;
    const r = /^(?:please )?(?:remove|take off|take out|delete|drop|get rid of|scratch)\s+(?:the\s+)?(.+?)(?:\s+line)?$/.exec(clause);
    if (r) { remove.push(r[1]!); carry = ''; continue; }
    const line = lineOf(carry ? `${carry} and ${clause}` : clause);
    if (line) { add.push(line); carry = ''; } else carry = carry ? `${carry} and ${clause}` : clause;
  }
  return { add, remove, ...(taxRate !== undefined ? { taxRate } : {}), ...(discount ? { discount } : {}), ...(d ? { due: d.due } : {}), ...(note ? { note } : {}), done };
}

/** Whether a line answers to what the owner called it ("the materials" → "Materials"). */
export const matches = (line: InvoiceLine, said: string): boolean => {
  const want = said.toLowerCase().replace(/\b(?:the|a|an|line|charge|item)\b/g, ' ').replace(/s\b/g, '').replace(/\s+/g, ' ').trim();
  const have = line.description.toLowerCase().replace(/s\b/g, '');
  return Boolean(want) && (have.includes(want) || want.split(' ').every((w) => have.includes(w)));
};

/** The invoice after what was heard, and Morf's plain account of what changed. */
export function applyHeard(inv: Invoice, heard: Heard): { invoice: Invoice; changed: string[] } {
  const changed: string[] = [];
  let lines = [...inv.lines];
  for (const said of heard.remove) {
    const gone = lines.filter((l) => matches(l, said));
    if (gone.length) { lines = lines.filter((l) => !gone.includes(l)); changed.push(`took off ${gone.map((l) => l.description).join(', ')}`); }
  }
  for (const l of heard.add) lines.push({ ...l, id: newId() });
  if (heard.add.length) changed.push(addedSaid(heard.add, inv.currency));
  let { taxRate, discount, due, note } = inv;
  if (heard.taxRate !== undefined) { taxRate = heard.taxRate; changed.push(taxSaid(taxRate)); }
  if (heard.discount) {
    const sub = lines.reduce((s, l) => s + Math.round(l.quantity * l.rate), 0);
    discount = 'percent' in heard.discount ? Math.round((sub * heard.discount.percent) / 100) : heard.discount.cents;
    changed.push(discountSaid(discount, inv.currency));
  }
  if (heard.due) { due = heard.due; changed.push(dueSaid(due)); }
  if (heard.note !== undefined) { note = heard.note; changed.push('added a note'); }
  return { invoice: { ...inv, lines, taxRate, discount, due, note, done: inv.done || heard.done }, changed };
}

/**
 * "build an invoice for peter tran", "invoice peter tran", "make peter tran an invoice for 3 hours at 85": who it is for,
 * and anything said after the name to start it with. Null when it is not a request for an invoice.
 */
export function invoiceRequest(said: string): { billTo: string; rest: string } | null {
  const text = said.trim().replace(/[.!?]+$/, '');
  const m = /\b(?:build|make|create|start|draft|write|do|prepare|send|bill)\s+(?:me\s+)?(?:an?\s+|the\s+)?(?:new\s+)?invoice\s+(?:for|to)\s+(.+)$/i.exec(text)
    ?? /^(?:hey morf[,\s]+)?invoice\s+(?!for\b|to\b)(.+)$/i.exec(text)
    ?? /\b(?:build|make|create|write)\s+(.+?)\s+an?\s+invoice\b(.*)$/i.exec(text);
  if (!m) return null;
  const tail = (m[1]! + (m[2] ?? '')).trim();
  // The name runs until the first word that starts the work ("for", "with", a number, a $).
  const cut = /\s+(?:for|with|at|charging|who|\$|\d)/i.exec(` ${tail}`);
  const name = (cut ? ` ${tail}`.slice(0, cut.index) : tail).trim();
  const rest = cut ? ` ${tail}`.slice(cut.index).trim() : '';
  if (!name || /^(?:a|an|the|my|this|that)$/i.test(name)) return null;
  const billTo = name.split(/\s+/).slice(0, 5).map((w) => (/^[a-z]/.test(w) ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
  return { billTo, rest };
}
