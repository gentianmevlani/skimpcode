/**
 * Two things a business that sells asks Morf to do (owner, 2026-11-12), the same for an owner's own records as for the
 * samples:
 *
 *  - The supply order: "add 40 pounds of brisket to my supply order". Kept in Morf for this business, like the lead list
 *    (it is the owner's list until it goes to a supplier, and the records keep no such list). Each line is matched to the
 *    inventory item it names, so it is costed at that item's own unit cost; the card also shows what else is at or below
 *    its reorder point. Morf never sends it to anyone.
 *  - A text to a customer: "draft a text to Mrs. Lee that her car is ready". Written from the owner's words and the
 *    customer's own records (their number, the car on the board, its total), as a draft only. Morf never sends a text.
 */
import { money as cents, newId } from '../invoices/model';
import { readEntities } from '../answers/data';
import { stockOf, type StockRow } from '../answers/shop-data';
import { SAMPLE_INFO, sampleName, sampleOfScope } from '../answers/sample/mode';
import { findNames, indexEntities } from '../answers/understand';
import { fmtQty, unitWord } from '../answers/say';
import { normalizeText } from '../../../../packages/morph/src/index.js';
import { business, clock, ledger, onBusinessChange, scope } from '../plumbline/source';
import { invoiceContext } from './invoices';
import { leadName } from './plumbline';
import { createStore, fields, noInput, register, type ActionResult, type Validated, type WidgetCapability } from './registry';

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dollars = (v: number) => cents(Math.round(v * 100), 'USD');
const noStore: ActionResult = { ok: false, say: "The business's records aren't open yet." };
const lifecycle = (what: string) => ({
  opens: `${what}; asking again reuses it.`,
  updates: 'Changes as soon as SkimpCode or its own buttons change it.',
  resumes: 'Kept on this Mac for this business, so a relaunch shows it as it was.',
  closes: 'Closing the card keeps what is on it.',
});

/** The business open now, by name: the sample's, else what the owner told Morf their company is called. */
export function businessName(): string | null {
  const sample = sampleOfScope(scope());
  return sample ? SAMPLE_INFO[sample].name : sampleName() ?? (invoiceContext.from || null);
}

// ── The supply order ─────────────────────────────────────────────────────────────────────────────────────────────────

export const SUPPLY_CARD = 'supply:order';
export const SUPPLY_KEY = 'morf.supply-order.v1';
const supplyKey = () => `${SUPPLY_KEY}:${scope() || 'own'}`;
const SIZES = { supply: { w: 600, h: 600 }, text: { w: 440, h: 380 } } as const;

export interface SupplyLine {
  readonly id: string;
  /** As the inventory names it, or as the owner said it when nothing in the inventory matched. */
  readonly item: string;
  readonly materialId: string | null;
  readonly quantity: number;
  readonly unit: string | null;
  /** The inventory item's own cost per unit, when the line is in the same unit. */
  readonly unitCost: number | null;
  readonly added: string;
}
export interface SupplyOrder {
  readonly lines: readonly SupplyLine[];
  /** At or below its reorder point and not on the order yet, from the business's own inventory. */
  readonly low: readonly StockRow[];
  /** The line just added or changed. */
  readonly fresh: string | null;
}
export const supplyOrder = createStore<SupplyOrder | null>(null);
onBusinessChange(() => { supplyOrder.set(null); textDraft.set(null); });

export function loadSupply(storage: Pick<Storage, 'getItem'> | null, key: string): SupplyLine[] {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((l): l is SupplyLine => Boolean(l) && typeof l === 'object' && typeof (l as SupplyLine).id === 'string' && typeof (l as SupplyLine).item === 'string' && Number.isFinite((l as SupplyLine).quantity))
      .map((l) => ({ id: l.id, item: l.item.slice(0, 120), materialId: typeof l.materialId === 'string' ? l.materialId : null, quantity: l.quantity, unit: typeof l.unit === 'string' ? l.unit.slice(0, 20) : null, unitCost: typeof l.unitCost === 'number' ? l.unitCost : null, added: typeof l.added === 'string' ? l.added : '' }));
  } catch { return []; }
}

const NUMBERS: Readonly<Record<string, number>> = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  fifteen: 15, twenty: 20, 'twenty five': 25, thirty: 30, forty: 40, fifty: 50, sixty: 60, eighty: 80, hundred: 100, 'a hundred': 100,
  'a dozen': 12, dozen: 12, 'half a': 0.5, 'a couple': 2, 'a couple of': 2, couple: 2,
};
const UNITS: Readonly<Record<string, string>> = {
  pound: 'lb', pounds: 'lb', lb: 'lb', lbs: 'lb', case: 'case', cases: 'case', box: 'box', boxes: 'box', bag: 'bag', bags: 'bag',
  gallon: 'gal', gallons: 'gal', gal: 'gal', pack: 'pack', packs: 'pack', carton: 'carton', cartons: 'carton', quart: 'qt', quarts: 'qt',
  qt: 'qt', roll: 'roll', rolls: 'roll', can: 'can', cans: 'can', jar: 'jar', jars: 'jar', bottle: 'bottle', bottles: 'bottle',
  tank: 'tank', tanks: 'tank', set: 'set', sets: 'set', pair: 'pair', pairs: 'pair', sleeve: 'sleeve', sleeves: 'sleeve', ream: 'ream',
  reams: 'ream', pint: 'pint', pints: 'pint', tin: 'tin', tins: 'tin', each: 'each', piece: 'each', pieces: 'each', unit: 'each', units: 'each',
};
const ORDER_WORDS = '(?:supply|supplies|restock|reorder|purchase|vendor|food|produce|parts|wholesale|stock|grocery|shopping)\\s+(?:order|list|run|sheet)';
const ADD_SUPPLY = new RegExp(`\\b(?:add|put|throw|stick|get|order|need)\\s+(.+?)\\s+(?:to|on|onto|in|into|for)\\s+(?:my|our|the|this|a|next)\\s+(?:next\\s+)?${ORDER_WORDS}\\b`, 'i');
const LIST_SUPPLY = new RegExp(`\\b(?:show|open|see|pull up|bring up|what(?:'s| is) on)\\b[^.?!]*\\b${ORDER_WORDS}\\b|^\\s*(?:my |the |our )?${ORDER_WORDS}[.!?]*\\s*$`, 'i');
const REMOVE_SUPPLY = new RegExp(`\\b(?:take|remove|drop|delete|cross)\\s+(?:the\\s+)?(.+?)\\s+(?:off|from|out of)\\s+(?:my|our|the)\\s+${ORDER_WORDS}\\b`, 'i');

/** "40 pounds of brisket", "2 cases of seed packets", "a case of limes", "brisket": how many, of what, and the item. */
export function heardSupply(words: string): { item: string; quantity: number | null; unit: string | null } | null {
  const m = ADD_SUPPLY.exec(words);
  if (!m) return null;
  const phrase = m[1]!.trim().replace(/^(?:another|some|more)\s+/i, '');
  const numberWords = Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join('|');
  const q = new RegExp(`^(\\d+(?:\\.\\d+)?|${numberWords})\\s+(?:more\\s+)?(?:([a-z]+)\\s+)?(?:of\\s+)?(.+)$`, 'i').exec(phrase);
  if (!q) return { item: phrase, quantity: null, unit: null };
  const quantity = /^\d/.test(q[1]!) ? Number(q[1]) : NUMBERS[q[1]!.toLowerCase()]!;
  const unitSaid = q[2]?.toLowerCase();
  const unit = unitSaid && UNITS[unitSaid] ? UNITS[unitSaid]! : null;
  // "2 cases of seed packets": the word after the number is a unit; "2 bud vases": it was the item's own first word.
  const item = (unit ? q[3]! : [q[2], q[3]].filter(Boolean).join(' ')).replace(/^of\s+/i, '').trim();
  if (!item || item.length > 120) return null;
  return { item, quantity, unit };
}

const nameWords = (s: string) => normalizeText(s).split(/\s+/).map((w) => w.replace(/(?:es|s)$/, '')).filter((w) => w.length >= 3);

/** The inventory item a said name means: the one sharing the most of its words, when exactly one does. */
export function matchStock(said: string, items: readonly StockRow[]): StockRow | null {
  const want = nameWords(said);
  if (!want.length) return null;
  const scored = items.map((s) => ({ s, hits: want.filter((w) => nameWords(s.name).includes(w)).length })).filter((x) => x.hits > 0).sort((a, b) => b.hits - a.hits);
  if (!scored.length) return null;
  return scored.length === 1 || scored[0]!.hits > scored[1]!.hits ? scored[0]!.s : null;
}

const sameUnit = (a: string | null, b: string | null) => !a || !b || a === b || (UNITS[a] ?? a) === (UNITS[b] ?? b);
export const lineCost = (l: SupplyLine): number | null => (l.unitCost === null ? null : l.unitCost * l.quantity);
const lineSaid = (l: Pick<SupplyLine, 'quantity' | 'unit' | 'item'>) => `${fmtQty(l.quantity)}${l.unit && l.unit !== 'each' ? ` ${unitWord(l.unit, l.quantity)} of` : ''} ${l.unit && l.unit !== 'each' ? l.item.split(',')[0]!.toLowerCase() : l.item.split(',')[0]!}`;

async function readSupply(fresh: string | null): Promise<SupplyOrder> {
  const lines = loadSupply(ledger.storage(), supplyKey());
  const store = business.get().store;
  let low: StockRow[] = [];
  if (store) { try { low = (await stockOf(store)).items.filter((s) => s.state !== 'ok' && !lines.some((l) => l.materialId === s.id)); } catch { low = []; } }
  return { lines, low, fresh };
}

const qty = (v: unknown): Validated<number> => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 100_000 ? { ok: true, value: v } : { ok: false, say: 'How many?' });
const optional = (max: number) => (v: unknown): Validated<string | null> => (v === null || v === undefined ? { ok: true, value: null } : typeof v === 'string' && v.length <= max ? { ok: true, value: v } : { ok: false, say: "That doesn't look right." });

export const supplyCapability: WidgetCapability = {
  id: 'supply-order',
  title: 'Supply order',
  shows: "The supply order the owner is putting together: each line with its quantity and its cost at the inventory's own unit cost, the total, and what else is at or below its reorder point.",
  actions: {
    list: { describe: 'Show the supply order.', input: noInput },
    add: {
      describe: 'Add an amount of something to the supply order.',
      input: fields<{ item: string; quantity: number; unit: string | null; materialId: string | null }>({
        item: (v) => (typeof v === 'string' && v.trim() && v.length <= 120 ? { ok: true, value: v.trim() } : { ok: false, say: 'What should I add?' }),
        quantity: qty, unit: optional(20), materialId: optional(60),
      }),
    },
    remove: { describe: 'Take a line off the supply order.', input: fields<{ id: string }>({ id: (v) => (typeof v === 'string' && /^sup-[a-z0-9]{1,40}$/.test(v) ? { ok: true, value: v } : { ok: false, say: "That isn't on the supply order." }) }) },
  },
  editable: ['quantity'],
  needs: [],
  succeeds: 'The line is on the order once, in the amount said (asked again, the amounts add up), costed only when it is in the unit the inventory keeps it in.',
  lifecycle: lifecycle(SUPPLY_CARD),
  coverage: 'partial',
  missing: ['Sending the order to a supplier: SkimpCode keeps the list, the owner places the order.'],
  examples: ['Add 40 pounds of brisket to my supply order', 'Add 2 cases of seed packets to my supply order', 'Show my supply order'],
  owns: (widgetId) => widgetId === SUPPLY_CARD,
  state: () => supplyOrder.get(),
  // Heard before the card used last (an open invoice hears "add …" too): it takes only its own words.
  first: true,
  hear(words) {
    const added = heardSupply(words);
    if (added) {
      if (added.quantity === null) return { question: `How much ${added.item} should I put on the supply order?` };
      return { widgetId: SUPPLY_CARD, size: SIZES.supply, say: `Adding ${lineSaid({ ...added, quantity: added.quantity })}.`, action: 'add', input: { item: added.item, quantity: added.quantity, unit: added.unit, materialId: null } };
    }
    const removed = REMOVE_SUPPLY.exec(words);
    if (removed) {
      const line = loadSupply(ledger.storage(), supplyKey()).find((l) => nameWords(removed[1]!).some((w) => nameWords(l.item).includes(w)));
      return line ? { widgetId: SUPPLY_CARD, size: SIZES.supply, say: `Taking ${line.item.split(',')[0]} off.`, action: 'remove', input: { id: line.id } } : { question: `${removed[1]} isn't on the supply order.` };
    }
    if (LIST_SUPPLY.test(words)) return { widgetId: SUPPLY_CARD, size: SIZES.supply, say: 'Your supply order.', action: 'list', input: null };
    return null;
  },
  async perform(action, input: { item?: string; quantity?: number; unit?: string | null; materialId?: string | null; id?: string }, op) {
    const storage = ledger.storage();
    const key = supplyKey();
    const kept = loadSupply(storage, key);
    const save = (next: SupplyLine[]) => { try { storage?.setItem(key, JSON.stringify(next.slice(0, 300))); return true; } catch { return false; } };
    if (action === 'remove') {
      const line = kept.find((l) => l.id === input.id);
      if (!line) return { ok: false, say: "That isn't on the supply order any more." };
      if (!save(kept.filter((l) => l.id !== line.id))) return { ok: false, say: "The supply order couldn't be saved, so nothing changed." };
      supplyOrder.set(await readSupply(null));
      return { ok: true, say: `Took ${line.item.split(',')[0]} off the supply order.` };
    }
    if (action === 'add') {
      const store = business.get().store;
      let stock: StockRow[] = [];
      if (store) { try { stock = [...(await stockOf(store)).items]; } catch { stock = []; } }
      const match = input.materialId ? stock.find((s) => s.id === input.materialId) ?? null : matchStock(input.item!, stock);
      const unit = input.unit ?? (match?.unit || null);
      const unitCost = match && sameUnit(unit, match.unit) ? match.unitCost : null;
      const item = match?.name ?? input.item!;
      const same = kept.find((l) => (match ? l.materialId === match.id : l.item.toLowerCase() === item.toLowerCase()) && sameUnit(l.unit, unit));
      const line: SupplyLine = same
        ? { ...same, quantity: same.quantity + input.quantity! }
        : { id: `sup-${newId()}`, item, materialId: match?.id ?? null, quantity: input.quantity!, unit, unitCost, added: ymd(clock.now()) };
      const next = same ? kept.map((l) => (l.id === same.id ? line : l)) : [...kept, line];
      if (!save(next)) return { ok: false, say: "The supply order couldn't be saved, so nothing was added." };
      const order = await readSupply(line.id);
      if (op.alive()) supplyOrder.set(order);
      const total = order.lines.reduce((s, l) => s + (lineCost(l) ?? 0), 0);
      const cost = lineCost(line);
      const what = same ? `${line.item.split(',')[0]} is now ${fmtQty(line.quantity)}${line.unit && line.unit !== 'each' ? ` ${unitWord(line.unit, line.quantity)}` : ''} on your supply order` : `Added ${lineSaid({ ...line, quantity: input.quantity! })} to your supply order`;
      const costSaid = cost !== null ? ` (${dollars(cost)} at ${dollars(line.unitCost!)}${line.unit && line.unit !== 'each' ? ` a ${line.unit}` : ' each'})` : '';
      const rest = `${order.lines.length === 1 ? 'It is the only line' : `${order.lines.length} lines`}${total ? `, about ${dollars(total)}` : ''}${order.low.length ? `; ${order.low.length} more ${order.low.length === 1 ? 'thing is' : 'things are'} running low` : ''}.`;
      return { ok: true, say: `${what}${costSaid}. ${rest}` };
    }
    const order = await readSupply(supplyOrder.get()?.fresh ?? null);
    if (!op.alive()) return { ok: false, status: 'stale', say: 'The supply order was closed before it was read.' };
    supplyOrder.set(order);
    const total = order.lines.reduce((s, l) => s + (lineCost(l) ?? 0), 0);
    return { ok: true, say: order.lines.length ? `${order.lines.length === 1 ? '1 line' : `${order.lines.length} lines`} on your supply order${total ? `, about ${dollars(total)}` : ''}.` : `Your supply order is empty${order.low.length ? `; ${order.low.length} ${order.low.length === 1 ? 'thing is' : 'things are'} running low` : ''}.` };
  },
};

// ── A text to a customer ─────────────────────────────────────────────────────────────────────────────────────────────

export const TEXT_CARD = 'text:draft';
export const TEXT_KEY = 'morf.customer-text.v1';
const textKey = () => `${TEXT_KEY}:${scope() || 'own'}`;

export interface TextDraft {
  /** As the owner said it ("Mrs. Lee"). */
  readonly to: string;
  /** The customer it was matched to in the records, if one. */
  readonly customer: { readonly id: string; readonly name: string; readonly phone: string | null } | null;
  readonly body: string;
  /** What the records said that went into it: the car on the board, its status and total. */
  readonly about: { readonly subject: string; readonly status: string; readonly amount: number } | null;
  readonly made: string;
}
export const textDraft = createStore<TextDraft | null>(null);

export function loadText(storage: Pick<Storage, 'getItem'> | null, key: string): TextDraft | null {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? 'null') as TextDraft | null;
    return raw && typeof raw.to === 'string' && typeof raw.body === 'string' ? { to: raw.to.slice(0, 80), customer: raw.customer ?? null, body: raw.body.slice(0, 1000), about: raw.about ?? null, made: typeof raw.made === 'string' ? raw.made : '' } : null;
  } catch { return null; }
}

const OPEN_TEXT = /^(?:(?:hey\s+)?morf[,\s]+)?(?:please\s+)?(?:can you\s+|could you\s+)?(?:(?:draft|write|compose|prepare|type up|put together|make)\s+(?:me\s+)?(?:a|an)?\s*(?:quick\s+|short\s+)?(?:text|sms|text message|message)\s+(?:to|for)\s+|(?:text|sms)\s+)(.+)$/i;
const BOUNDARY = /\s+(?:that|saying|to say|and say|to let (?:her|him|them) know(?: that)?|letting (?:her|him|them) know(?: that)?|telling (?:her|him|them)(?: that)?|to tell (?:her|him|them)(?: that)?|about)\s+|\s+(?=(?:her|his|their|she|he|they|its|it's|your)\b)/i;

/** "draft a text to Mrs. Lee that her car is ready", "text Mrs. Lee her car's ready": who, and what to tell them. */
export function heardText(words: string): { to: string; content: string } | null {
  if (/\bslack\b|\bemail\b/i.test(words)) return null;
  const m = OPEN_TEXT.exec(words.trim());
  if (!m) return null;
  const rest = m[1]!.trim().replace(/[.!]+$/, '');
  const cut = BOUNDARY.exec(rest);
  const to = (cut ? rest.slice(0, cut.index) : rest).trim();
  const content = cut ? rest.slice(cut.index + cut[0].length).trim() : '';
  if (!to || to.split(/\s+/).length > 5 || /^(?:me|him|her|them|us|it)$/i.test(to)) return null;
  return { to: leadName(to), content };
}

/** Third person to second: "her car's ready" → "your car is ready". */
export function toThem(content: string): string {
  let t = ` ${content.trim().replace(/[.!]+$/, '')} `;
  const swaps: [RegExp, string][] = [
    [/\b(?:she|he|they)'s\b/gi, "you're"], [/\b(?:she|he|they) is\b/gi, 'you are'], [/\b(?:she|he|they) are\b/gi, 'you are'],
    [/\b(?:she|he|they) was\b/gi, 'you were'], [/\b(?:she|he|they) has\b/gi, 'you have'], [/\b(?:she|he|they)\b/gi, 'you'],
    [/\b(?:his|their)\b/gi, 'your'], [/\bhim\b|\bthem\b/gi, 'you'], [/\bher\b(?=\s+(?:[a-z0-9]))(?!\s+(?:know|up|in|out|at|on|to|that|when|if|by)\b)/gi, 'your'], [/\bher\b/gi, 'you'],
    [/\b(car|truck|van|vehicle|order|bike|package|suv|repair|part|parts)'s\b/gi, '$1 is'],
  ];
  for (const [re, to] of swaps) t = t.replace(re, to);
  return t.trim();
}

/** The draft itself: a greeting, the owner's words to them with what the records add, and who it is from. */
export function composeText(said: { to: string; content: string }, about: TextDraft['about'], from: string | null): string {
  let body = toThem(said.content);
  if (about) body = body.replace(/\byour (?:car|truck|van|vehicle|suv|ride)\b/i, `your ${about.subject}`);
  if (about?.status === 'ready' && /\bready\b/i.test(body) && !/pick/i.test(body)) body = body.replace(/\bready\b/i, 'ready for pickup');
  body = body ? `${body.charAt(0).toLowerCase()}${body.slice(1)}` : '';
  const total = about?.status === 'ready' && about.amount ? ` The total is ${dollars(about.amount)}.` : '';
  return `Hi ${said.to}, ${body}.${total}${from ? ` — ${from}` : ''}`;
}

export const textCapability: WidgetCapability = {
  id: 'customer-text',
  title: 'Text to a customer',
  shows: "A text to one customer, drafted from the owner's words and that customer's own records (their number, what of theirs is in the shop and its total), never sent.",
  actions: {
    draft: {
      describe: 'Draft a text to a customer.',
      input: fields<{ to: string; content: string }>({
        to: (v) => (typeof v === 'string' && v.trim() && v.length <= 80 ? { ok: true, value: v.trim() } : { ok: false, say: 'Who is it to?' }),
        content: (v) => (typeof v === 'string' && v.trim() && v.length <= 600 ? { ok: true, value: v.trim() } : { ok: false, say: 'What should it say?' }),
      }),
    },
    show: { describe: 'Show the last draft.', input: noInput },
  },
  editable: [],
  needs: [],
  succeeds: "The draft names the customer as the owner did, carries only what the owner said and what that customer's records hold, and is never sent.",
  lifecycle: lifecycle(TEXT_CARD),
  coverage: 'partial',
  missing: ['Sending it: SkimpCode drafts, the owner copies it to their phone and sends it.'],
  examples: ['Draft a text to Mrs. Lee that her car is ready', "Text Mrs. Lee her car's ready"],
  owns: (widgetId) => widgetId === TEXT_CARD,
  state: () => textDraft.get(),
  first: true,
  hear(words) {
    const heard = heardText(words);
    if (!heard) return /^(?:show|open)\b.*\b(?:text|draft)\b/i.test(words) && textDraft.get() ? { widgetId: TEXT_CARD, size: SIZES.text, say: 'The draft.', action: 'show', input: null } : null;
    if (!heard.content) return { question: `What should the text to ${heard.to} say?` };
    return { widgetId: TEXT_CARD, size: SIZES.text, say: `Writing a text to ${heard.to}.`, action: 'draft', input: heard };
  },
  async perform(action, input: { to?: string; content?: string }, op) {
    if (action === 'show') {
      const kept = loadText(ledger.storage(), textKey());
      if (kept) textDraft.set(kept);
      return kept ? { ok: true, say: `Your draft to ${kept.to}. It isn't sent.` } : { ok: false, say: 'There is no draft yet.' };
    }
    const store = business.get().store;
    if (!store) return noStore;
    const clients = (await readEntities(store)).filter((e) => e.type === 'client');
    const hit = findNames(normalizeText(input.to!), indexEntities(clients));
    const who = hit.length && (hit.length === 1 || hit[0]!.hits > hit[1]!.hits) ? hit[0]!.ref : null;
    let customer: TextDraft['customer'] = null;
    let about: TextDraft['about'] = null;
    if (who) {
      const [c] = await store.query<{ phone: string | null }>(`SELECT phone_number AS phone FROM clients WHERE organization_id = $1 AND id = $2`, [store.tenantId, who.id]);
      customer = { id: who.id, name: who.name, phone: c?.phone ?? null };
      // What of theirs is in the shop: the one ready first, then the one being worked on.
      const [w] = await store.query<{ subject: string; status: string; amount: number }>(
        `SELECT subject, status, coalesce(estimate_amount, 0)::float8 AS amount FROM work_orders WHERE organization_id = $1 AND client_id = $2 AND status <> 'picked_up'
         ORDER BY CASE status WHEN 'ready' THEN 0 WHEN 'in_bay' THEN 1 WHEN 'waiting_parts' THEN 2 ELSE 3 END, opened_date DESC LIMIT 1`, [store.tenantId, who.id]);
      if (w) about = { subject: w.subject, status: w.status, amount: Number(w.amount) };
    }
    if (!op.alive()) return { ok: false, status: 'stale', say: 'The draft card was closed before the records were read.' };
    const from = businessName();
    const draft: TextDraft = { to: input.to!, customer, body: composeText({ to: input.to!, content: input.content! }, about, from), about, made: new Date(clock.now()).toISOString() };
    try { ledger.storage()?.setItem(textKey(), JSON.stringify(draft)); } catch { /* kept on the card for this session */ }
    textDraft.set(draft);
    const where = customer?.phone ? ` at ${customer.phone}` : customer ? '' : ` (${input.to} isn't in your customers, so there's no number on it)`;
    const what = about ? ` about the ${about.subject}${about.status === 'ready' && about.amount ? `, ready at ${dollars(about.amount)}` : ''}` : '';
    return { ok: true, say: `Drafted a text to ${input.to}${where}${what}. It isn't sent: read it, then copy it to your phone.` };
  },
};

register(supplyCapability);
register(textCapability);
