/**
 * Every change to an invoice draft, typed into the card or said to Morf, is one or more `Edit`s applied here, with the
 * same checks and the same totals (owner, 2026-11-11: "One manual edit then one conversational edit ... both through the
 * same actions and draft state ... Manual changes stay authoritative over later agent operations").
 *
 * Authority: an edit by hand records the revision it made on each field it touched (`hand`). An edit Morf heard carries
 * the revision the invoice had when he heard it (`baseRev`); any part of it that touches a field the owner changed by
 * hand after that is held back, not applied, and Morf says so. Issued and void invoices take no edits at all.
 */
import { addedSaid, discountSaid, dueSaid, matches, moneyIn, NUM, qty, taxSaid, type Heard } from './hear';
import { money, newId, totals, type Invoice, type InvoiceLine, type InvoiceSettings } from './model';
import { cleanTerms, termsDue, type PaymentTerms } from './terms';

export type LinePatch = Partial<Omit<InvoiceLine, 'id'>>;

export type Edit =
  | { readonly kind: 'billTo'; readonly name: string }
  | { readonly kind: 'line'; readonly lineId: string; readonly patch: LinePatch }
  | { readonly kind: 'addLine'; readonly line: Omit<InvoiceLine, 'id'>; readonly id?: string }
  | { readonly kind: 'removeLine'; readonly lineId: string }
  | { readonly kind: 'taxRate'; readonly rate: number }
  | { readonly kind: 'discount'; readonly cents: number }
  | { readonly kind: 'due'; readonly day: string }
  /** Payment terms; null takes them off (the due date stays as it is). */
  | { readonly kind: 'terms'; readonly terms: PaymentTerms | null }
  | { readonly kind: 'note'; readonly text: string };

export interface By {
  readonly origin: 'hand' | 'morf';
  /** For Morf: the revision the invoice had when he heard the words. */
  readonly baseRev?: number;
}

export interface Applied {
  readonly invoice: Invoice;
  /** The edits that were applied. */
  readonly applied: readonly Edit[];
  /** Morf's edits held back because the owner changed the same thing by hand since. */
  readonly held: readonly Edit[];
  /** Why nothing could be applied (a bad value, an issued invoice). */
  readonly refused: string | null;
}

const MAX_CENTS = 100_000_000_000;

/** The one check every edit passes, from the card or from Morf. */
export function checkEdit(edit: Edit): string | null {
  const line = (p: LinePatch): string | null => {
    if (p.description !== undefined && (typeof p.description !== 'string' || p.description.length > 200)) return 'The description is too long.';
    if (p.quantity !== undefined && !(Number.isFinite(p.quantity) && p.quantity >= 0 && p.quantity <= 1_000_000)) return 'The quantity must be a number of zero or more.';
    if (p.rate !== undefined && !(Number.isInteger(p.rate) && p.rate >= 0 && p.rate <= MAX_CENTS)) return 'The rate must be an amount of zero or more.';
    if (p.unit !== undefined && p.unit !== null && (typeof p.unit !== 'string' || p.unit.length > 20)) return 'The unit is too long.';
    if (p.discountPercent !== undefined && !(typeof p.discountPercent === 'number' && Number.isFinite(p.discountPercent) && p.discountPercent >= 0 && p.discountPercent <= 100)) return 'A line discount is a percent from 0 to 100.';
    return null;
  };
  switch (edit.kind) {
    case 'billTo': return edit.name.trim() && edit.name.length <= 200 ? null : 'Who it is made out to is missing.';
    case 'line': return line(edit.patch);
    case 'addLine': return line(edit.line);
    case 'removeLine': return null;
    case 'taxRate': return Number.isFinite(edit.rate) && edit.rate >= 0 && edit.rate <= 100 ? null : 'Tax must be between 0% and 100%.';
    case 'discount': return Number.isInteger(edit.cents) && edit.cents >= 0 && edit.cents <= MAX_CENTS ? null : 'The discount must be an amount of zero or more.';
    case 'due': return /^\d{4}-\d{2}-\d{2}$/.test(edit.day) ? null : "That isn't a date.";
    case 'terms': return edit.terms === null || cleanTerms(edit.terms) ? null : "Those terms don't add up. Check the parts.";
    case 'note': return edit.text.length <= 500 ? null : 'The note is too long.';
  }
}

/** The fields an edit touches, as `hand` names them. */
function fieldsOf(edit: Edit, inv: Invoice): string[] {
  switch (edit.kind) {
    case 'line': return Object.keys(edit.patch).map((k) => `line:${edit.lineId}:${k}`);
    case 'removeLine': return Object.keys(inv.hand).filter((k) => k.startsWith(`line:${edit.lineId}:`)).concat(`line:${edit.lineId}:removed`);
    case 'addLine': return edit.id ? ['description', 'quantity', 'unit', 'rate'].map((k) => `line:${edit.id}:${k}`) : [];
    case 'taxRate': return ['taxRate'];
    case 'discount': return ['discount'];
    case 'due': return ['due'];
    case 'terms': return ['terms', 'due'];
    case 'note': return ['note'];
    case 'billTo': return ['billTo'];
  }
}

export const editable = (inv: Invoice): string | null =>
  inv.status === 'draft' ? null : `${inv.number} is ${inv.status === 'void' ? 'void' : 'issued'}, so its lines and amounts can't change.`;

/** Applies edits in order. Nothing is applied when any edit fails its check or the invoice is not a draft. */
export function applyEdits(inv: Invoice, edits: readonly Edit[], by: By): Applied {
  const locked = editable(inv);
  if (locked) return { invoice: inv, applied: [], held: [], refused: locked };
  for (const e of edits) { const bad = checkEdit(e); if (bad) return { invoice: inv, applied: [], held: [], refused: bad }; }
  const rev = inv.rev + 1;
  const hand: Record<string, number> = { ...inv.hand };
  let next: Invoice = inv;
  const applied: Edit[] = [];
  const held: Edit[] = [];
  for (const raw of edits) {
    const edit: Edit = raw.kind === 'addLine' && !raw.id ? { ...raw, id: newId() } : raw;
    if (by.origin === 'morf') {
      const base = by.baseRev ?? inv.rev;
      const exists = edit.kind !== 'line' && edit.kind !== 'removeLine' ? true : next.lines.some((l) => l.id === edit.lineId);
      if (!exists || fieldsOf(edit, next).some((f) => (hand[f] ?? -1) > base)) { held.push(edit); continue; }
    }
    next = apply(next, edit);
    applied.push(edit);
    if (by.origin === 'hand') for (const f of fieldsOf(edit, next)) hand[f] = rev;
  }
  if (!applied.length) return { invoice: inv, applied, held, refused: null };
  return { invoice: { ...next, rev, hand }, applied, held, refused: null };
}

function withoutTerms(inv: Invoice): Invoice {
  if (!('terms' in inv)) return inv;
  const { terms: _terms, ...rest } = inv;
  return rest;
}

function apply(inv: Invoice, edit: Edit): Invoice {
  switch (edit.kind) {
    case 'billTo': return { ...inv, billTo: edit.name };
    case 'line': return { ...inv, lines: inv.lines.map((l) => (l.id === edit.lineId ? { ...l, ...edit.patch } : l)) };
    case 'addLine': return { ...inv, lines: [...inv.lines, { ...edit.line, id: edit.id ?? newId() }] };
    case 'removeLine': return { ...inv, lines: inv.lines.filter((l) => l.id !== edit.lineId) };
    case 'taxRate': return { ...inv, taxRate: edit.rate };
    case 'discount': return { ...inv, discount: edit.cents };
    // A due date set on its own replaces any terms: the date said is the one that counts.
    case 'due': return { ...withoutTerms(inv), due: edit.day };
    case 'terms': {
      if (!edit.terms) return withoutTerms(inv);
      const terms = cleanTerms(edit.terms)!;
      return { ...inv, terms, due: termsDue(terms, inv.issued) };
    }
    case 'note': return { ...inv, note: edit.text };
  }
}

// ── What the owner said, as edits ───────────────────────────────────────────────────────────────────────────────────

export interface Spoken {
  readonly edits: readonly Edit[];
  /** Morf's plain account of each change. */
  readonly changed: readonly string[];
  /** A business fact the change needs that nobody has said yet: Morf asks for it and keeps the rest of the change. */
  readonly ask?: { readonly question: string; readonly laborHours: number };
  /** A fact the owner just stated, for this business's settings. */
  readonly learned?: Partial<InvoiceSettings>;
}

const isLabor = (l: InvoiceLine) => /\blabou?r\b/i.test(l.description) && (l.unit === 'hour' || l.unit === null);
const hrs = (n: number) => `${n} hour${n === 1 ? '' : 's'}`;
const HOURLY = /\b(?:an? |per |\/ ?)(?:hour|hr)\b|\/hr\b|\bhourly\b/;

/**
 * "add 2 hours labor", "add 2 more hours of labor at $95 an hour": hours onto the labor line, or a labor line at the rate
 * the owner bills. Without a rate anywhere, Morf asks for it.
 */
function laborHours(inv: Invoice, text: string, settings: InvoiceSettings): Spoken | null {
  const m = new RegExp(`^(?:please )?(?:add|plus|put on|put in|throw in|bill|charge(?: for)?)\\s+(?:another\\s+)?(${NUM})\\s+(?:more\\s+)?(?:hours?|hrs?)\\s+(?:of\\s+)?labou?r\\b(.*)$`).exec(text);
  if (!m) return null;
  const hours = qty(m[1]!);
  const said = m[2] ? moneyIn(` ${m[2]} `) : null;
  return laborAt(inv, hours, said?.cents ?? null, settings);
}

export function laborAt(inv: Invoice, hours: number, saidRate: number | null, settings: InvoiceSettings): Spoken {
  const line = inv.lines.find(isLabor);
  if (line && (saidRate === null || saidRate === line.rate)) {
    return { edits: [{ kind: 'line', lineId: line.id, patch: { quantity: line.quantity + hours, unit: 'hour' } }], changed: [`added ${hrs(hours)} of labor (${hrs(line.quantity + hours)} at ${money(line.rate, inv.currency)})`] };
  }
  const rate = saidRate ?? line?.rate ?? settings.laborRate;
  if (rate === null) {
    return { edits: [], changed: [], ask: { question: `What do you bill an hour for labor? I'll add the ${hrs(hours)} at that rate.`, laborHours: hours } };
  }
  return {
    edits: [{ kind: 'addLine', line: { description: 'Labor', quantity: hours, unit: 'hour', rate } }],
    changed: [`added ${hrs(hours)} of labor at ${money(rate, inv.currency)}`],
    ...(saidRate !== null && settings.laborRate === null ? { learned: { laborRate: saidRate } } : {}),
  };
}

/**
 * "change the materials to $120", "set labor to 3 hours", "make the labor rate $90 an hour", "change the tax to 8%": one
 * line (or the tax) set to what was said. A line that isn't on the invoice yet is added when the words say what it is.
 */
function changeTo(inv: Invoice, text: string): Spoken | null {
  const m = /^(?:please )?(?:change|set|make|update|put|correct)\s+(?:the\s+)?(.+?)\s+(?:line\s+|charge\s+)?(?:to|at|=)\s+(.+)$/.exec(text)
    ?? /^(?:please )?(?:make)\s+(?:the\s+)?(.+?)\s+(\$.+)$/.exec(text);
  if (!m) return null;
  let target = m[1]!.trim();
  const value = ` ${m[2]!.trim()} `;
  if (/^(?:sales\s+)?tax(?: rate)?$/.test(target)) {
    const p = /(\d+(?:\.\d+)?)\s*(?:%|percent)/.exec(value);
    return p ? { edits: [{ kind: 'taxRate', rate: Number(p[1]) }], changed: [taxSaid(Number(p[1]))] } : null;
  }
  const rateOnly = /\s+rate$/.test(target);
  target = target.replace(/\s+(?:rate|amount|cost|price|total)$/, '');
  const line = inv.lines.find((l) => matches(l, target));
  const hours = new RegExp(`(${NUM})\\s*(?:hours?|hrs?)\\b`).exec(value);
  const cash = moneyIn(value.toLowerCase());
  if (!line) {
    if (!cash || hours || rateOnly) return null;
    const description = target.charAt(0).toUpperCase() + target.slice(1);
    return { edits: [{ kind: 'addLine', line: { description, quantity: 1, unit: null, rate: cash.cents } }], changed: [`added ${description} for ${money(cash.cents, inv.currency)}`] };
  }
  if (hours && !cash) {
    const q = qty(hours[1]!);
    return { edits: [{ kind: 'line', lineId: line.id, patch: { quantity: q, unit: 'hour' } }], changed: [`set ${line.description} to ${hrs(q)}`] };
  }
  if (!cash) return null;
  if (rateOnly || HOURLY.test(value) || /\beach\b/.test(value)) {
    return { edits: [{ kind: 'line', lineId: line.id, patch: { rate: cash.cents } }], changed: [`set ${line.description} to ${money(cash.cents, inv.currency)}${line.unit === 'hour' ? ' an hour' : line.unit === 'item' ? ' each' : ''}`] };
  }
  // An amount for the whole line: one of it at that amount, so the line comes to exactly what was said.
  const patch: LinePatch = line.quantity === 1 ? { rate: cash.cents } : { quantity: 1, unit: null, rate: cash.cents };
  return { edits: [{ kind: 'line', lineId: line.id, patch }], changed: [`set ${line.description} to ${money(cash.cents, inv.currency)}`] };
}

/** "10% off the labor line", "take 15 percent off materials": a discount on one line. 0% takes it off. */
const LINE_OFF = /^(?:please\s+)?(?:take\s+|give\s+(?:them\s+)?|put\s+|make\s+(?:it\s+)?)?(\d+(?:\.\d+)?)\s*(?:%|percent)\s+off\s+(?:of\s+)?(?:the\s+)?(.+?)(?:\s+line)?$/;
function lineDiscount(inv: Invoice, text: string): Spoken | null {
  const m = LINE_OFF.exec(text);
  if (!m) return null;
  const percent = Number(m[1]);
  const line = inv.lines.find((l) => matches(l, m[2]!.trim()));
  if (!line || percent > 100) return null;
  return { edits: [{ kind: 'line', lineId: line.id, patch: { discountPercent: percent } }], changed: [percent ? `took ${percent}% off ${line.description}` : `took the discount off ${line.description}`] };
}

/** What `hear` read (new lines, removals, tax, a discount, a due date, a note), as edits. */
export function heardEdits(inv: Invoice, heard: Heard): Spoken {
  const edits: Edit[] = [];
  const changed: string[] = [];
  let lines = [...inv.lines];
  for (const said of heard.remove) {
    const gone = lines.filter((l) => matches(l, said));
    if (!gone.length) continue;
    lines = lines.filter((l) => !gone.includes(l));
    for (const l of gone) edits.push({ kind: 'removeLine', lineId: l.id });
    changed.push(`took off ${gone.map((l) => l.description).join(', ')}`);
  }
  for (const l of heard.add) { edits.push({ kind: 'addLine', line: l }); lines.push({ ...l, id: '' }); }
  if (heard.add.length) changed.push(addedSaid(heard.add, inv.currency));
  if (heard.taxRate !== undefined) { edits.push({ kind: 'taxRate', rate: heard.taxRate }); changed.push(taxSaid(heard.taxRate)); }
  if (heard.discount) {
    const sub = totals({ lines, taxRate: 0, discount: 0 }).subtotal;
    const cents = 'percent' in heard.discount ? Math.round((sub * heard.discount.percent) / 100) : heard.discount.cents;
    edits.push({ kind: 'discount', cents });
    changed.push(discountSaid(cents, inv.currency));
  }
  if (heard.due) { edits.push({ kind: 'due', day: heard.due }); changed.push(dueSaid(heard.due)); }
  if (heard.note !== undefined) { edits.push({ kind: 'note', text: heard.note }); changed.push('added a note'); }
  return { edits, changed };
}

/** The owner's words about a draft, as edits: labor hours and "change X to Y" first, then everything `hear` reads. */
export function spokenEdits(inv: Invoice, said: string, heard: Heard, settings: InvoiceSettings): Spoken {
  const text = said.toLowerCase().replace(/[’]/g, "'").replace(/[.!?]+$/, '').trim();
  return laborHours(inv, text, settings) ?? lineDiscount(inv, text) ?? changeTo(inv, text) ?? heardEdits(inv, heard);
}

/** Whether the words are a change Morf can make to an invoice (labor hours, "change X to Y"), before `hear`'s reading. */
export function isRevision(said: string): boolean {
  const text = said.toLowerCase().replace(/[.!?]+$/, '').trim();
  return new RegExp(`^(?:please )?(?:add|plus|put on|put in|throw in|bill|charge(?: for)?)\\s+(?:another\\s+)?(${NUM})\\s+(?:more\\s+)?(?:hours?|hrs?)\\s+(?:of\\s+)?labou?r\\b`).test(text)
    || /^(?:please )?(?:change|set|make|update|correct)\s+(?:the\s+)?(?:.+?)\s+(?:to|at)\s+(?:\$|\d)/.test(text)
    || LINE_OFF.test(text);
}
