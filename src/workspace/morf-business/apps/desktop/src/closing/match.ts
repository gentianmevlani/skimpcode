/**
 * The words of a day report matched to the owner's own records: an item to a product (or, for something that ran out, to
 * a stock row), a person to a customer. Then the report as lines the owner can fix before anything is saved.
 *
 * A name matches when every word of it the owner said is in the record's name, in any order, plural or not: "tacos al
 * pastor" is "Al Pastor Taco", "coke" is "Mexican Coke", "brake jobs" is either brake service. Words are whole words:
 * "coke" is never "cocoa", "Ana" never "Dana". One match is taken; several are the owner's pick; none is a new item (it
 * needs a price before it can be a sale) or a new customer with the name as said. Records that share only some of the
 * words are offered, never chosen.
 *
 * Pure: the records come in as a Catalog (apply.ts reads it).
 */
import { CONTAINERS, stem, type Missed, type Report, type TookIn } from './parse';

export interface Product { readonly id: string; readonly name: string; readonly price: number | null }
export interface Material { readonly id: string; readonly name: string; readonly onHand: number | null }
/** `owed`: what the customer already owes on open sales, before today's report. */
export interface Client { readonly id: string; readonly name: string; readonly owed: number }

export interface Catalog {
  readonly products: readonly Product[];
  readonly materials: readonly Material[];
  readonly clients: readonly Client[];
}

const SMALL = new Set(['the', 'a', 'an', 'of', 'and', 'with', 'de', 'del', 'la', 'el', 'n', 'our', 'my', 'some', 'oz', 'in', 'ft', 'pc', 'pcs', 'for']);
/** Said about an item but not part of its name: "brake jobs", "oil change orders". */
const GENERIC_ITEM = new Set(['job', 'order', 'thing', 'piece', 'item', 'one', 'kind', 'unit', 'each', 'serving', 'special', 'big', 'small', 'regular']);
/** Said about a person but not part of the customer's name. */
const GENERIC_PERSON = new Set(['mr', 'mrs', 'ms', 'miss', 'mister', 'dr', 'family', 'co', 'inc', 'llc', 'ltd', 'company', 'folks']);

/** A name's words: lowercased, possessives and punctuation gone, singular. */
export function nameWords(name: string): string[] {
  const t = name.toLowerCase().normalize('NFKC').replace(/[‘’`]/g, "'").replace(/'s\b/g, '').replace(/'/g, '').replace(/&/g, ' and ');
  return t.split(/[^a-z0-9]+/).filter((w) => w && !SMALL.has(w)).map(stem);
}

export interface Found<T> {
  /** The one record the words name, or null. */
  readonly best: T | null;
  /** Several that fit every word (the owner picks), or near ones that share some (offered, never chosen). */
  readonly options: readonly T[];
  /** Whether `options` fit every word. */
  readonly several: boolean;
}

export function findByName<T extends { readonly name: string }>(said: string, records: readonly T[], generic: ReadonlySet<string> = GENERIC_ITEM): Found<T> {
  const want = [...new Set(nameWords(said).filter((w) => !generic.has(w)))];
  if (!want.length) return { best: null, options: [], several: false };
  const indexed = records.map((x) => ({ x, words: new Set(nameWords(x.name).filter((w) => !generic.has(w))) }));
  const all = indexed.filter((e) => want.every((w) => e.words.has(w)));
  if (all.length === 1) return { best: all[0]!.x, options: [], several: false };
  if (all.length > 1) {
    // Exactly the name said ("Horchata" among "Horchata" and "Horchata base") is that one.
    const exact = all.filter((e) => e.words.size === want.length);
    if (exact.length === 1) return { best: exact[0]!.x, options: [], several: false };
    const sorted = all.sort((a, b) => a.words.size - b.words.size || a.x.name.localeCompare(b.x.name));
    return { best: null, options: sorted.map((e) => e.x), several: true };
  }
  const near = indexed
    .map((e) => ({ ...e, shared: want.filter((w) => w.length >= 3 && e.words.has(w)).length }))
    .filter((e) => e.shared > 0)
    .sort((a, b) => b.shared - a.shared || a.words.size - b.words.size || a.x.name.localeCompare(b.x.name));
  return { best: null, options: near.slice(0, 5).map((e) => e.x), several: false };
}

export const findItem = <T extends { readonly name: string }>(said: string, records: readonly T[]) => findByName(said, records, GENERIC_ITEM);
export const findPerson = (said: string, clients: readonly Client[]) => findByName(said, clients, GENERIC_PERSON);

// ---------------------------------------------------------------------------------------------------------------------
// The report as lines to fix.

/** A line's pick: '' not chosen yet, NEW a new item / new customer / not in the stock list, else the record's id. */
export const UNSET = '';
export const NEW = 'new';

export interface SaleLine {
  readonly key: string; readonly said: string; readonly item: string;
  readonly quantity: number | null; readonly approx: boolean; readonly unit: string | null;
  readonly pick: string; readonly options: readonly Product[];
  /** The owner's price for one, when the product's own does not apply (a new item, a case of something). */
  readonly price: number | null;
}
export interface OutLine { readonly key: string; readonly said: string; readonly item: string; readonly when: string | null; readonly pick: string; readonly options: readonly Material[] }
export interface TabLine {
  readonly key: string; readonly said: string; readonly person: string;
  readonly amount: number | null; readonly approx: boolean;
  readonly pick: string; readonly options: readonly Client[];
  /** The new customer's name, when there is no match: the name as said, which the owner can fix. */
  readonly name: string;
}

export interface Draft {
  readonly sold: readonly SaleLine[];
  readonly out: readonly OutLine[];
  readonly owes: readonly TabLine[];
  readonly took: readonly (TookIn & { readonly key: string })[];
  readonly missed: readonly (Missed & { readonly key: string })[];
  /** The next line's number, so every line keeps its own key as more is added. */
  readonly next: number;
}

export const EMPTY_DRAFT: Draft = { sold: [], out: [], owes: [], took: [], missed: [], next: 0 };

function pickOf<T extends { readonly id: string }>(found: Found<T>): { pick: string; options: readonly T[] } {
  if (found.best) return { pick: found.best.id, options: [found.best] };
  return { pick: found.several ? UNSET : NEW, options: found.options };
}

/** A report's lines, matched to the records, added after what is already there. */
export function addReport(draft: Draft, report: Report, catalog: Catalog): Draft {
  let next = draft.next;
  const key = (kind: string) => `${kind}${next++}`;
  const sold = report.sold.flatMap((s): SaleLine[] => {
    const found = findItem(s.item, catalog.products);
    // "tacos and horchatas": not one product, so two items, the count staying with the first.
    if (!found.best && !found.several && / and /.test(s.item)) {
      return s.item.split(/ and /).filter(Boolean).map((item, i) => ({
        key: key('s'), said: s.said, item, quantity: i === 0 ? s.quantity : null, approx: s.approx, unit: i === 0 ? s.unit : null, price: null, ...pickOf(findItem(item, catalog.products)),
      }));
    }
    return [{ key: key('s'), said: s.said, item: s.item, quantity: s.quantity, approx: s.approx, unit: s.unit, price: null, ...pickOf(found) }];
  });
  const out = report.out.map((o): OutLine => ({ key: key('o'), said: o.said, item: o.item, when: o.when, ...pickOf(findItem(o.item, catalog.materials)) }));
  const owes = report.owes.map((t): TabLine => ({ key: key('t'), said: t.said, person: t.person, amount: t.amount, approx: t.approx, name: t.person, ...pickOf(findPerson(t.person, catalog.clients)) }));
  const took = report.took.map((t) => ({ ...t, key: key('k') }));
  const missed = report.missed.map((m) => ({ ...m, key: key('m') }));
  return { sold: [...draft.sold, ...sold], out: [...draft.out, ...out], owes: [...draft.owes, ...owes], took: [...draft.took, ...took], missed: [...draft.missed, ...missed], next };
}

export const draftFrom = (report: Report, catalog: Catalog): Draft => addReport(EMPTY_DRAFT, report, catalog);

export const productOf = (line: SaleLine): Product | null => line.options.find((p) => p.id === line.pick) ?? null;
export const materialOf = (line: OutLine): Material | null => line.options.find((m) => m.id === line.pick) ?? null;
export const clientOf = (line: TabLine): Client | null => line.options.find((c) => c.id === line.pick) ?? null;

/** Whether the product's own price is for what was sold: "2 cases of coke" is not two Mexican Cokes. */
function priceFits(line: SaleLine, product: Product): boolean {
  return product.price !== null && (!line.unit || !CONTAINERS.has(line.unit) || nameWords(product.name).includes(line.unit));
}

/** The price of one, from the product or from the owner; null until there is one. */
export function unitPrice(line: SaleLine): number | null {
  const product = productOf(line);
  if (product && priceFits(line, product)) return product.price;
  return line.price;
}

/** Whether a line asks for the owner's own price (a new item, a case of something). */
export function needsOwnPrice(line: SaleLine): boolean {
  const product = productOf(line);
  return line.pick === NEW || (product !== null && !priceFits(line, product));
}

export type Need = 'how many' | 'which one' | 'a price' | 'how much' | 'a name' | null;

export function saleNeeds(line: SaleLine): Need {
  if (line.pick === UNSET) return 'which one';
  if (line.quantity === null || !(line.quantity > 0)) return 'how many';
  if (unitPrice(line) === null) return 'a price';
  return null;
}
export const outNeeds = (line: OutLine): Need => (line.pick === UNSET ? 'which one' : null);
export function tabNeeds(line: TabLine): Need {
  if (line.pick === UNSET) return 'which one';
  if (line.pick === NEW && !line.name.trim()) return 'a name';
  if (line.amount === null || !(line.amount > 0)) return 'how much';
  return null;
}

const cents = (n: number) => Math.round(n * 100) / 100;

/** What a sale line comes to, once it has a count and a price. */
export function lineAmount(line: SaleLine): number | null {
  const price = unitPrice(line);
  return line.quantity !== null && price !== null ? cents(line.quantity * price) : null;
}

/** The day's sales from the lines that are complete: only what the owner said and confirmed, never the owner's own total. */
export const itemisedTotal = (draft: Draft): number => cents(draft.sold.reduce((sum, l) => sum + (saleNeeds(l) === null ? lineAmount(l) ?? 0 : 0), 0));

/** How many lines still need something before the day can be saved. */
export const unfinished = (draft: Draft): number =>
  draft.sold.filter((l) => saleNeeds(l)).length + draft.out.filter((l) => outNeeds(l)).length + draft.owes.filter((l) => tabNeeds(l)).length;

/** Whether there is anything to save. */
export const hasLines = (draft: Draft): boolean => draft.sold.length + draft.out.length + draft.owes.length > 0;
