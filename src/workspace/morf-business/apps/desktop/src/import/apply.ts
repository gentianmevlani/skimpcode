/**
 * Brings a spreadsheet into the owner's own store, on the same contract every answer reads (clients, products,
 * materials, sales_orders, order_lines), so the answers are about their business the moment it lands.
 *
 * Two steps. `planImport` is pure: it reads every row through the mapping and says what would be written and which rows
 * cannot be (no name, no date, no amount), so the owner sees the count before anything changes. `writeImport` writes it.
 * A row that is already there is updated, not added again: it is found by email, code, name or order number, and a new
 * row's id comes from those same words (values.ts `idFor`), so the same file twice changes nothing. An empty cell never
 * wipes what is kept. A sample business's store is never written.
 */
import type { PatchMapping } from '../visuals/import-patchbay/matcher';
import type { LocalStore } from '../data/local-store';
import { inRecordTx, OWNER_KEPT_SOURCES, recordSources, trackWrites, type RecordOrigin } from '../data/record-log';
import { finishBatch, keepRows, reconcileFields, sheetRow, startBatch, tableHash, type Conflict, type KeptRow, type RecordRef, type RowOutcome } from './batch';
import type { Table } from './csv';
import { reader, type ImportTarget } from './targets';
import { dayFirst, idFor, readAmount, readCount, readDay } from './values';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export interface ClientRow { readonly key: string; readonly name: string; readonly contact: string | null; readonly email: string | null; readonly phone: string | null
  /** The rows of the sheet (0-based, the header not counted) that fed this one. */
  readonly rows: readonly number[] }
export interface ItemRow {
  readonly key: string; readonly name: string; readonly sku: string | null; readonly category: string | null; readonly unit: string | null;
  readonly price: number | null; readonly cost: number | null; readonly onHand: number | null; readonly reorder: number | null;
  /** Something sold (it has a price, or the sheet says nothing about stock). */
  readonly sold: boolean;
  /** Something counted (the sheet says how many there are, or when to reorder). */
  readonly stocked: boolean;
  readonly rows: readonly number[];
}
export interface LineRow { readonly description: string; readonly quantity: number; readonly unitPrice: number | null; readonly amount: number | null }
export interface SaleRow {
  readonly key: string; readonly number: string; readonly date: string; readonly total: number; readonly customer: ClientRow | null;
  readonly status: 'open' | 'paid' | 'refunded' | 'voided'; readonly fulfillment: string; readonly channel: string | null; readonly shipBy: string | null;
  readonly lines: readonly LineRow[];
  readonly rows: readonly number[];
}

export interface ImportPlan {
  readonly target: ImportTarget;
  /** The sheet and the column patches it was read with, kept with the batch so a row can be shown as the owner saw it. */
  readonly table: Table;
  readonly mapping: PatchMapping;
  readonly clients: readonly ClientRow[];
  readonly items: readonly ItemRow[];
  readonly sales: readonly SaleRow[];
  /** Rows of the file that cannot be brought in, and the commonest reason. */
  readonly skipped: number;
  readonly why: string | null;
  /** Which rows (0-based) were left out, and why: every one of them, for a sale that cannot be read. */
  readonly skippedRows: readonly { readonly row: number; readonly why: string }[];
  /** Sales only: what they add up to and the days they span. */
  readonly total: number;
  readonly from: string | null;
  readonly to: string | null;
}

const lower = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const orNull = (s: string) => (s ? s : null);
const round2 = (n: number) => Math.round(n * 100) / 100;

function statusOf(raw: string): SaleRow['status'] {
  const v = lower(raw);
  if (/void|cancel/.test(v)) return 'voided';
  if (/^refund|^returned/.test(v)) return 'refunded';
  if (/unpaid|pending|open|due|owed|outstanding|authorized|not paid|partially paid|sent|draft/.test(v)) return 'open';
  return 'paid';
}

function fulfillmentOf(raw: string, shipBy: string | null): string {
  const v = lower(raw);
  if (!v) return shipBy ? 'unfulfilled' : 'picked_up';
  if (/cancel/.test(v)) return 'cancelled';
  if (/unfulfilled|not shipped|pending|open|to ship|awaiting|processing|partial/.test(v)) return 'unfulfilled';
  if (/packed|ready/.test(v)) return 'packed';
  if (/deliver/.test(v)) return 'delivered';
  if (/pick/.test(v)) return 'picked_up';
  return 'shipped';
}

function clientOf(name: string, company: string, email: string, phone: string, rows: readonly number[]): ClientRow | null {
  const display = company || name || email;
  if (!display) return null;
  return { key: lower(email || display), name: display, contact: company && name ? name : null, email: orNull(email.toLowerCase()), phone: orNull(phone), rows };
}

export function planImport(table: Table, target: ImportTarget, mapping: PatchMapping): ImportPlan {
  const read = reader(table, mapping);
  const reasons = new Map<string, number>();
  const skippedRows: { row: number; why: string }[] = [];
  let skipped = 0;
  const skip = (why: string, row: number) => { skipped++; skippedRows.push({ row, why }); reasons.set(why, (reasons.get(why) ?? 0) + 1); };
  const done = (part: Partial<ImportPlan>): ImportPlan => {
    const why = [...reasons].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    return { target, table, mapping, clients: [], items: [], sales: [], total: 0, from: null, to: null, ...part, skipped, why, skippedRows };
  };

  if (target === 'customers') {
    const clients = new Map<string, ClientRow>();
    for (let index = 0; index < table.rows.length; index++) {
      const row = table.rows[index]!;
      const person = read(row, 'name') || [read(row, 'first'), read(row, 'last')].filter(Boolean).join(' ');
      const c = clientOf(person, read(row, 'company'), read(row, 'email'), read(row, 'phone'), [index]);
      if (!c) { skip('no name', index); continue; }
      // The same customer twice in one file: the later row is newer, but a cell it leaves blank keeps what the earlier row said.
      const earlier = clients.get(c.key);
      clients.set(c.key, earlier ? { ...c, contact: c.contact ?? earlier.contact, email: c.email ?? earlier.email, phone: c.phone ?? earlier.phone, rows: [...earlier.rows, ...c.rows] } : c);
    }
    return done({ clients: [...clients.values()] });
  }

  if (target === 'items') {
    const items = new Map<string, ItemRow>();
    const stockMapped = Boolean(mapping.on_hand || mapping.reorder);
    for (let index = 0; index < table.rows.length; index++) {
      const row = table.rows[index]!;
      const name = read(row, 'name');
      if (!name) { skip('no name', index); continue; }
      const sku = read(row, 'sku');
      const price = readAmount(read(row, 'price'));
      const onHand = readCount(read(row, 'on_hand'));
      const reorder = readCount(read(row, 'reorder'));
      const key = lower(sku || name);
      items.set(key, {
        key, name, sku: orNull(sku), category: orNull(read(row, 'category')), unit: orNull(read(row, 'unit')),
        price, cost: readAmount(read(row, 'cost')), onHand, reorder,
        sold: price !== null || !stockMapped, stocked: onHand !== null || reorder !== null,
        rows: [...(items.get(key)?.rows ?? []), index],
      });
    }
    return done({ items: [...items.values()] });
  }

  // Sales. Rows with the same order number are one sale; without a number every row is its own.
  const dmy = dayFirst(table.rows.map((r) => read(r, 'date')));
  const groups = new Map<string, { row: readonly string[]; index: number }[]>();
  const seen = new Map<string, number>();
  for (let index = 0; index < table.rows.length; index++) {
    const row = table.rows[index]!;
    const number = read(row, 'number');
    let key = number ? `n:${number}` : '';
    if (!key) {
      // Two rows that read the same are two sales: the second gets the next place.
      const words = row.join('\u001f');
      const nth = seen.get(words) ?? 0;
      seen.set(words, nth + 1);
      key = `r:${words}\u001f${nth}`;
    }
    const group = groups.get(key);
    if (group) group.push({ row, index }); else groups.set(key, [{ row, index }]);
  }
  const sales: SaleRow[] = [];
  for (const [key, members] of groups) {
    const rows = members.map((m) => m.row);
    const indices = members.map((m) => m.index);
    const first = (field: string) => { for (const r of rows) { const v = read(r, field); if (v) return v; } return ''; };
    const date = readDay(first('date'), dmy);
    if (!date) { for (const i of indices) skip('no date', i); continue; }
    const lines: LineRow[] = [];
    if (mapping.item) {
      for (const r of rows) {
        const description = read(r, 'item');
        if (!description) continue;
        const quantity = readCount(read(r, 'quantity')) ?? 1;
        const unitPrice = readAmount(read(r, 'unit_price'));
        let amount = readAmount(read(r, 'line_amount'));
        if (amount === null && unitPrice !== null) amount = round2(unitPrice * quantity);
        // A sheet of one item per row with one amount column: that amount is the row's.
        if (amount === null && rows.length === 1) amount = readAmount(read(r, 'total'));
        lines.push({ description, quantity, unitPrice: unitPrice ?? (amount !== null && quantity ? round2(amount / quantity) : null), amount });
      }
    }
    let total: number | null = null;
    for (const r of rows) { total = readAmount(read(r, 'total')); if (total !== null) break; }
    if (total === null && lines.some((l) => l.amount !== null)) total = round2(lines.reduce((s, l) => s + (l.amount ?? 0), 0));
    if (total === null) { for (const i of indices) skip('no amount', i); continue; }
    const shipBy = readDay(first('ship_by'), dmy);
    const number = key.startsWith('n:') ? key.slice(2) : `IMP-${idFor(key).slice(0, 8).toUpperCase()}`;
    sales.push({
      key: lower(number), number, date, total, customer: clientOf(first('customer'), '', first('customer_email'), '', indices),
      status: statusOf(first('status')), fulfillment: fulfillmentOf(first('fulfillment'), shipBy), channel: orNull(lower(first('channel'))), shipBy, lines, rows: indices,
    });
  }
  const counted = sales.filter((s) => s.status === 'paid' || s.status === 'open');
  const days = sales.map((s) => s.date).sort();
  return done({ sales, total: round2(counted.reduce((s, o) => s + o.total, 0)), from: days[0] ?? null, to: days[days.length - 1] ?? null });
}

/** How many rows of the plan would be written, in the owner's words. */
export function planLine(plan: ImportPlan): string {
  const n = (count: number, one: string, many: string) => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;
  const skipped = plan.skipped ? ` ${n(plan.skipped, 'row has', 'rows have')} ${plan.why ?? 'nothing to read'} and will be left out.` : '';
  if (plan.target === 'customers') return `${n(plan.clients.length, 'customer', 'customers')}.${skipped}`;
  if (plan.target === 'items') {
    const stocked = plan.items.filter((i) => i.stocked).length;
    return `${n(plan.items.length, 'item', 'items')}${stocked ? `, ${stocked.toLocaleString('en-US')} with a stock count` : ''}.${skipped}`;
  }
  const money = plan.total.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const span = plan.from && plan.to ? (plan.from === plan.to ? ` on ${plan.from}` : `, ${plan.from} to ${plan.to}`) : '';
  return `${n(plan.sales.length, 'sale', 'sales')} adding up to ${money}${span}.${skipped}`;
}


export interface ImportResult {
  readonly added: number;
  readonly updated: number;
  /** Records the file actually changed, left as they were (it said the same), and kept as they were (it said something different). */
  readonly changed: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly batchId: string;
  readonly say: string;
}

/** What one record of the plan did, with the sheet rows (0-based) that fed it. */
interface PlanResult { readonly rows: readonly number[]; readonly records: RecordRef[]; readonly outcome: Exclude<RowOutcome, 'skipped'>; readonly note: string | null }
interface ClientResult extends PlanResult { readonly id: string }

interface Col { readonly name: string; readonly cast?: string }
async function insert(store: Pick<LocalStore, 'query'>, table: string, cols: readonly Col[], rows: readonly (readonly unknown[])[], tail: string, chunk = 200): Promise<void> {
  for (let i = 0; i < rows.length; i += chunk) {
    const params: unknown[] = [];
    const values = rows.slice(i, i + chunk).map((row) => `(${cols.map((c, k) => { params.push(row[k] ?? null); return `$${params.length}${c.cast ? `::${c.cast}` : ''}`; }).join(', ')})`);
    await store.query(`INSERT INTO "public"."${table}" (${cols.map((c) => `"${c.name}"`).join(', ')}) VALUES ${values.join(', ')} ${tail}`, params);
  }
}
/** A new value replaces the kept one; an empty cell keeps it. */
const keep = (table: string, cols: readonly string[]) => cols.map((c) => `"${c}" = coalesce(EXCLUDED."${c}", "${table}"."${c}")`).join(', ');

/** The ids of what is already kept, by the words it would be found by (lowercased). First one wins. */
async function kept(store: Store, table: string, cols: readonly string[]): Promise<Map<string, string>[]> {
  const rows = await store.query<Record<string, string | null>>(`SELECT id::text AS id, ${cols.map((c) => `lower("${c}") AS "${c}"`).join(', ')} FROM "public"."${table}" WHERE organization_id = $1`, [store.tenantId]);
  return cols.map((c) => {
    const map = new Map<string, string>();
    for (const r of rows) { const v = r[c]?.replace(/\s+/g, ' ').trim(); if (v && !map.has(v)) map.set(v, r.id!); }
    return map;
  });
}

const key = (entity: string, id: string) => `${entity}\u001f${id}`;
/** Where a record came from: this file, and the first sheet row (as the owner counts them) that named it. */
const originOf = (batchId: string, firstRow: ReadonlyMap<string, number>, table: Table) => (entity: string, id: string): RecordOrigin => {
  const row = firstRow.get(key(entity, id));
  return { source: 'spreadsheet', ref: row === undefined ? { batchId } : { batchId, row: sheetRow(row, table) } };
};
const noteOf = (conflicts: readonly Conflict[]): string | null =>
  conflicts.length ? `Kept what was there: ${conflicts.map((c) => `${c.field} "${c.kept}" (file said "${c.file}")`).join('; ')}` : null;
const isOwners = (source: string | undefined) => OWNER_KEPT_SOURCES.some((s) => s === source);

/**
 * What a write did to one record. `existed` is whether it was there before this file; `fresh` whether an earlier row of
 * this same file already made it; `touched` whether the write really changed it (a diff of what is stored, not a guess).
 */
function outcomeOf(existed: boolean, fresh: boolean, conflicts: readonly Conflict[], touched: boolean): PlanResult['outcome'] {
  if (!existed && !fresh) return 'added';
  if (conflicts.length) return 'conflict';
  return touched ? 'changed' : 'unchanged';
}

/** `weak`: the names come from a sales file, which knows less than the customer list: a kept customer is only given an email it lacks. */
async function writeClients(tx: Store, clients: readonly ClientRow[], batchId: string, table: Table, weak = false): Promise<{ ids: Map<string, string>; results: Map<string, ClientResult> }> {
  const ids = new Map<string, string>();
  const results = new Map<string, ClientResult>();
  if (!clients.length) return { ids, results };
  const [byEmail, byName, byContact] = await kept(tx, 'clients', ['email_address', 'name', 'contact_name']);
  // A customer is found by email, then by the name it goes by, then by the person: a sales file names "Ana Reyes", the
  // customer list names her company with her as the contact, and both are the same customer. The person only finds one
  // customer: a company row claims a kept person once (so "Acme, Bob Smith" and "Beta, Bob Smith" stay two companies),
  // a company row never lands on another company through its contact, and a contact two companies share finds neither.
  const shared = new Set((await tx.query<{ c: string }>(
    `SELECT lower(regexp_replace(trim(contact_name), '\\s+', ' ', 'g')) AS c FROM "public"."clients" WHERE organization_id = $1 AND contact_name IS NOT NULL GROUP BY 1 HAVING count(*) > 1`,
    [tx.tenantId],
  )).map((r) => r.c));
  const found = new Set<string>();
  const planned = clients.map((c) => {
    const person = lower(c.contact ?? c.name);
    const byPerson = c.contact ? byName!.get(person) : shared.has(person) ? undefined : byContact!.get(person);
    const hit = (c.email && byEmail!.get(c.email)) || byName!.get(lower(c.name)) || byPerson;
    const id = hit || idFor(tx.tenantId, 'client', c.key);
    if (c.contact && hit && hit === byPerson) byName!.delete(person);
    if (hit) found.add(hit);
    else if (c.email) byEmail!.set(c.email, id);
    if (!byName!.has(lower(c.name))) byName!.set(lower(c.name), id);
    if (c.contact) {
      const other = byContact!.get(person);
      if (other && other !== id) shared.add(person); else byContact!.set(person, id);
    }
    ids.set(c.key, id);
    return { c, id };
  });
  const firstRow = new Map<string, number>();
  for (const { c, id } of planned) if (!firstRow.has(key('clients', id))) firstRow.set(key('clients', id), c.rows[0]!);

  const facts = new Map<string, { existed: boolean; conflicts: Conflict[] }>();
  const { drafts } = await trackWrites(tx, [{ table: 'clients', ids: planned.map((p) => p.id) }], { origin: originOf(batchId, firstRow, table), scope: batchId }, async (t, before) => {
    const sources = weak ? null : await recordSources(t, 'clients', [...found]);
    const rows = planned.map(({ c, id }) => {
      const was = before.get('clients')?.get(id);
      // A customer known only by an email keeps the name already here.
      const incoming = { name: c.name === c.email && was ? null : c.name, contact_name: c.contact, email_address: c.email, phone_number: c.phone };
      const { values, conflicts } = weak ? { values: incoming, conflicts: [] as Conflict[] } : reconcileFields(was, incoming, Boolean(was) && isOwners(sources!.get(id)?.last.source));
      facts.set(c.key, { existed: Boolean(was), conflicts });
      return [id, values.name ?? was?.name ?? c.name, values.contact_name, values.email_address, values.phone_number, tx.tenantId];
    });
    // One row per id: a file may list the same person twice under two spellings that find the same kept row.
    const unique = [...new Map(rows.map((r) => [r[0] as string, r])).values()];
    await insert(t, 'clients', [{ name: 'id', cast: 'uuid' }, { name: 'name' }, { name: 'contact_name' }, { name: 'email_address' }, { name: 'phone_number' }, { name: 'organization_id', cast: 'uuid' }], unique,
      weak
        ? `ON CONFLICT (id) DO UPDATE SET "email_address" = coalesce("clients"."email_address", EXCLUDED."email_address")`
        // Known only by an email, a customer keeps the name already here.
        : `ON CONFLICT (id) DO UPDATE SET "name" = CASE WHEN EXCLUDED."name" = EXCLUDED."email_address" THEN "clients"."name" ELSE EXCLUDED."name" END, ${keep('clients', ['contact_name', 'email_address', 'phone_number'])}`);
  });
  const touched = new Set(drafts.filter((d) => d.entity === 'clients').map((d) => d.recordId));
  const made = new Set<string>();
  for (const { c, id } of planned) {
    const f = facts.get(c.key)!;
    const outcome = outcomeOf(f.existed, made.has(id), f.conflicts, touched.has(id));
    made.add(id);
    results.set(c.key, { id, rows: c.rows, records: [{ entity: 'clients', recordId: id }], outcome, note: noteOf(f.conflicts) });
  }
  return { ids, results };
}

async function writeItems(tx: Store, items: readonly ItemRow[], batchId: string, sheet: Table): Promise<PlanResult[]> {
  if (!items.length) return [];
  interface Part { readonly table: 'products' | 'materials'; readonly item: ItemRow; readonly id: string; readonly found: boolean }
  const parts: Part[] = [];
  const foundIds = { products: new Set<string>(), materials: new Set<string>() };
  for (const [table, rows] of [['products', items.filter((i) => i.sold)], ['materials', items.filter((i) => i.stocked)]] as const) {
    if (!rows.length) continue;
    const [bySku, byName] = await kept(tx, table, ['sku', 'name']);
    for (const i of rows) {
      const hit = (i.sku && bySku!.get(lower(i.sku))) || byName!.get(lower(i.name));
      const id = hit || idFor(tx.tenantId, table, i.key);
      if (hit) foundIds[table].add(hit); else byName!.set(lower(i.name), id);
      parts.push({ table, item: i, id, found: Boolean(hit) });
    }
  }
  const firstRow = new Map<string, number>();
  for (const p of parts) if (!firstRow.has(key(p.table, p.id))) firstRow.set(key(p.table, p.id), p.item.rows[0]!);
  const touches = (['products', 'materials'] as const).map((table) => ({ table, ids: parts.filter((p) => p.table === table).map((p) => p.id) }));

  const facts = new Map<Part, { existed: boolean; conflicts: Conflict[] }>();
  const { drafts } = await trackWrites(tx, touches, { origin: originOf(batchId, firstRow, sheet), scope: batchId }, async (t, before) => {
    for (const table of ['products', 'materials'] as const) {
      const mine = parts.filter((p) => p.table === table);
      if (!mine.length) continue;
      const sources = await recordSources(t, table, [...foundIds[table]]);
      const values = new Map<string, unknown[]>();
      for (const p of mine) {
        const i = p.item;
        const was = before.get(table)?.get(p.id);
        const incoming = table === 'products'
          ? { name: i.name, sku: i.sku, category: i.category, unit_price: i.price, unit_cost: i.cost }
          : { name: i.name, sku: i.sku, unit: i.unit, quantity_on_hand: i.onHand, unit_cost: i.cost, reorder_point: i.reorder };
        const { values: v, conflicts } = reconcileFields(was, incoming, Boolean(was) && isOwners(sources.get(p.id)?.last.source));
        facts.set(p, { existed: Boolean(was), conflicts });
        values.set(p.id, table === 'products'
          ? [p.id, v.name, v.sku, v.category, v.unit_price, v.unit_cost, tx.tenantId]
          : [p.id, v.name, v.sku, v.unit, v.quantity_on_hand, v.unit_cost, v.reorder_point, tx.tenantId]);
      }
      if (table === 'products') {
        await insert(t, table, [{ name: 'id', cast: 'uuid' }, { name: 'name' }, { name: 'sku' }, { name: 'category' }, { name: 'unit_price', cast: 'numeric' }, { name: 'unit_cost', cast: 'numeric' }, { name: 'organization_id', cast: 'uuid' }],
          [...values.values()], `ON CONFLICT (id) DO UPDATE SET ${keep(table, ['name', 'sku', 'category', 'unit_price', 'unit_cost'])}`);
      } else {
        await insert(t, table, [{ name: 'id', cast: 'uuid' }, { name: 'name' }, { name: 'sku' }, { name: 'unit' }, { name: 'quantity_on_hand', cast: 'numeric' }, { name: 'unit_cost', cast: 'numeric' }, { name: 'reorder_point', cast: 'numeric' }, { name: 'organization_id', cast: 'uuid' }],
          [...values.values()], `ON CONFLICT (id) DO UPDATE SET ${keep(table, ['name', 'sku', 'unit', 'quantity_on_hand', 'unit_cost', 'reorder_point'])}`);
      }
    }
  });
  const touched = new Set(drafts.map((d) => key(d.entity, d.recordId)));
  const made = new Set<string>();
  const results = new Map<ItemRow, { records: RecordRef[]; outcomes: PlanResult['outcome'][]; conflicts: Conflict[] }>();
  for (const p of parts) {
    const f = facts.get(p)!;
    const outcome = outcomeOf(f.existed, made.has(key(p.table, p.id)), f.conflicts, touched.has(key(p.table, p.id)));
    made.add(key(p.table, p.id));
    const r = results.get(p.item) ?? { records: [], outcomes: [], conflicts: [] };
    r.records.push({ entity: p.table, recordId: p.id });
    r.outcomes.push(outcome);
    r.conflicts.push(...f.conflicts);
    results.set(p.item, r);
  }
  // An item is one thing to the owner even when it is both sold and counted: added if either part is new, else the rest.
  return items.map((i) => {
    const r = results.get(i)!;
    const outcome = (['added', 'conflict', 'changed'] as const).find((o) => r.outcomes.includes(o)) ?? 'unchanged';
    return { rows: i.rows, records: r.records, outcome, note: noteOf(r.conflicts) };
  });
}

async function writeSales(tx: Store, sales: readonly SaleRow[], batchId: string, table: Table): Promise<PlanResult[]> {
  if (!sales.length) return [];
  const buyers = new Map<string, ClientRow>();
  // A buyer named by several sales is first named by the earliest of them.
  for (const s of sales) if (s.customer) buyers.set(s.customer.key, { ...s.customer, rows: buyers.get(s.customer.key)?.rows ?? s.customer.rows });
  const { ids: clientIds, results: clientResults } = await writeClients(tx, [...buyers.values()], batchId, table, true);
  const [byNumber] = await kept(tx, 'sales_orders', ['order_number']);
  const [productByName] = await kept(tx, 'products', ['name']);

  const planned = sales.map((s) => {
    const hit = byNumber!.get(s.key);
    return { s, id: hit || idFor(tx.tenantId, 'sale', s.key), found: Boolean(hit) };
  });
  const orderIds = planned.map((p) => p.id);
  const firstRow = new Map<string, number>();
  const lineOrder = new Map<string, string>();
  for (const { s, id } of planned) {
    if (!firstRow.has(key('sales_orders', id))) firstRow.set(key('sales_orders', id), s.rows[0]!);
    s.lines.forEach((_, i) => lineOrder.set(idFor(id, 'line', String(i)), id));
  }
  const rowOf = (entity: string, id: string): RecordOrigin => {
    const order = entity === 'order_lines' ? lineOrder.get(id) : id;
    return originOf(batchId, firstRow, table)('sales_orders', order ?? id);
  };

  const facts = new Map<string, { existed: boolean; conflicts: Conflict[] }>();
  let seen: ReadonlyMap<string, ReadonlyMap<string, Record<string, unknown>>> = new Map();
  const { drafts } = await trackWrites(tx, [{ table: 'sales_orders', ids: orderIds }, { table: 'order_lines', column: 'order_id', ids: orderIds }], { origin: (entity, id) => ({ ...rowOf(entity, id) }), scope: batchId }, async (t, before) => {
    seen = before;
    const sources = await recordSources(t, 'sales_orders', planned.filter((p) => p.found).map((p) => p.id));
    // The lines already kept for each sale, and which line belongs to which sale (a removed line is named by its sale too).
    const linesOf = new Map<string, number>();
    for (const [lineId, image] of before.get('order_lines') ?? []) {
      const order = String(image.order_id);
      linesOf.set(order, (linesOf.get(order) ?? 0) + 1);
      lineOrder.set(lineId, order);
    }
    const orders: unknown[][] = [];
    const lines: unknown[][] = [];
    const replace: string[] = [];
    for (const { s, id } of planned) {
      const was = before.get('sales_orders')?.get(id);
      const protect = Boolean(was) && isOwners(sources.get(id)?.last.source);
      const incoming = { order_date: s.date, total_amount: s.total, fulfillment: s.fulfillment, status: s.status, channel: s.channel, ship_by_date: s.shipBy, client_id: s.customer ? clientIds.get(s.customer.key) ?? null : null };
      const { values: v, conflicts } = reconcileFields(was, incoming, protect);
      facts.set(id, { existed: Boolean(was), conflicts });
      orders.push([id, s.number, v.order_date, v.channel, v.ship_by_date, v.total_amount, v.client_id, v.fulfillment, v.status, tx.tenantId]);
      // A sale the owner or an app keeps has its own items: the file's lines are only used when it has none.
      if (protect && (linesOf.get(id) ?? 0) > 0) continue;
      replace.push(id);
      s.lines.forEach((l, i) => lines.push([idFor(id, 'line', String(i)), l.description, l.quantity, l.unitPrice, l.amount, id, productByName!.get(lower(l.description)) ?? null, tx.tenantId]));
    }
    await insert(t, 'sales_orders', [
      { name: 'id', cast: 'uuid' }, { name: 'order_number' }, { name: 'order_date', cast: 'date' }, { name: 'channel' }, { name: 'ship_by_date', cast: 'date' }, { name: 'total_amount', cast: 'numeric' },
      { name: 'client_id', cast: 'uuid' }, { name: 'fulfillment' }, { name: 'status' }, { name: 'organization_id', cast: 'uuid' },
    ], orders, `ON CONFLICT (id) DO UPDATE SET ${keep('sales_orders', ['order_date', 'total_amount', 'fulfillment', 'status', 'channel', 'ship_by_date', 'client_id'])}`);
    // A sale brought in again has the lines the file gives it now, and no others.
    for (let i = 0; i < replace.length; i += 500) {
      await t.query(`DELETE FROM "public"."order_lines" WHERE order_id = ANY($1::uuid[]) AND NOT (id = ANY($2::uuid[]))`, [replace.slice(i, i + 500), lines.map((l) => l[0])]);
    }
    await insert(t, 'order_lines', [
      { name: 'id', cast: 'uuid' }, { name: 'description' }, { name: 'quantity', cast: 'numeric' }, { name: 'unit_price', cast: 'numeric' }, { name: 'line_amount', cast: 'numeric' },
      { name: 'order_id', cast: 'uuid' }, { name: 'product_id', cast: 'uuid' }, { name: 'organization_id', cast: 'uuid' },
    ], lines, `ON CONFLICT (id) DO UPDATE SET "description" = EXCLUDED."description", "quantity" = EXCLUDED."quantity", "unit_price" = EXCLUDED."unit_price", "line_amount" = EXCLUDED."line_amount", "product_id" = EXCLUDED."product_id"`);
  });
  // A sale changed when its own row did, or any of its lines was added, changed or removed.
  const touched = new Set<string>();
  for (const d of drafts) {
    if (d.entity === 'sales_orders') touched.add(d.recordId);
    else if (d.entity === 'order_lines') {
      const order = d.changes.order_id?.to ?? d.changes.order_id?.from ?? seen.get('order_lines')?.get(d.recordId)?.order_id;
      if (order) touched.add(String(order));
    }
  }
  const made = new Set<string>();
  return planned.map(({ s, id }) => {
    const f = facts.get(id)!;
    const outcome = outcomeOf(f.existed, made.has(id), f.conflicts, touched.has(id));
    made.add(id);
    const records: RecordRef[] = [{ entity: 'sales_orders', recordId: id }];
    // The customer this sale was the first to name is new here: this row is where it came from.
    const buyer = s.customer ? clientResults.get(s.customer.key) : undefined;
    if (buyer && buyer.outcome === 'added' && buyer.rows[0] === s.rows[0]) records.push({ entity: 'clients', recordId: buyer.id });
    return { rows: s.rows, records, outcome, note: noteOf(f.conflicts) };
  });
}

export const SAMPLE_REFUSAL = 'A sample business is open. Say "back to my own business" first, then bring your file in.';

/**
 * Writes a plan, and keeps a batch for it: which file, every row of it and what each row did. `isSample` is passed in so
 * this file needs nothing of the sample switch. The batch, the rows, the records and their log commit together or not at all.
 */
export async function writeImport(store: Store & { transaction?: LocalStore['transaction'] }, plan: ImportPlan, options: { isSample?: boolean; fileName?: string } = {}): Promise<ImportResult> {
  if (options.isSample) throw new Error(SAMPLE_REFUSAL);
  const count = plan.target === 'customers' ? plan.clients.length : plan.target === 'items' ? plan.items.length : plan.sales.length;
  const batchId = globalThis.crypto.randomUUID();
  const contentHash = await tableHash(plan.table);
  const counts = await inRecordTx(store, async (tx) => {
    await startBatch(tx, { id: batchId, fileName: options.fileName ?? 'spreadsheet', contentHash, target: plan.target, headers: plan.table.headers, mapping: plan.mapping, rowCount: plan.table.rows.length });
    let results: readonly PlanResult[];
    if (plan.target === 'customers') results = [...(await writeClients(tx, plan.clients, batchId, plan.table)).results.values()];
    else if (plan.target === 'items') results = await writeItems(tx, plan.items, batchId, plan.table);
    else results = await writeSales(tx, plan.sales, batchId, plan.table);

    // Every row of the sheet is kept, as the owner sees it: the header is row 1. A row that fed a record says what it did.
    const byRow = new Map<number, PlanResult>();
    for (const r of results) for (const i of r.rows) byRow.set(i, r);
    const skippedBy = new Map(plan.skippedRows.map((s) => [s.row, s.why]));
    const rowsKept: KeptRow[] = plan.table.rows.map((cells, i) => {
      const why = skippedBy.get(i);
      const r = byRow.get(i);
      if (why !== undefined || !r) return { row: sheetRow(i, plan.table), cells, outcome: 'skipped', records: [], note: why ?? 'nothing to bring in' };
      return { row: sheetRow(i, plan.table), cells, outcome: r.outcome, records: r.records, note: r.note };
    });
    await keepRows(tx, batchId, rowsKept);
    const tally = (o: PlanResult['outcome']) => results.filter((r) => r.outcome === o).length;
    const counts = { added: tally('added'), changed: tally('changed'), unchanged: tally('unchanged'), conflicts: tally('conflict'), skipped: plan.skipped };
    await finishBatch(tx, batchId, counts);
    if (count > 500) await tx.query(`ANALYZE "public"."sales_orders", "public"."order_lines", "public"."products", "public"."clients", "public"."materials"`);
    return counts;
  });
  const { added, changed, unchanged, conflicts } = counts;
  const updated = Math.max(0, count - added);
  const what = plan.target === 'customers' ? ['customer', 'customers'] : plan.target === 'items' ? ['item', 'items'] : ['sale', 'sales'];
  const n = (k: number) => `${k.toLocaleString('en-US')} ${k === 1 ? what[0] : what[1]}`;
  const say = added && updated ? `${n(added)} added and ${updated.toLocaleString('en-US')} updated.` : added ? `${n(added)} ${added === 1 ? 'is' : 'are'} in.` : count ? `Nothing new: ${n(updated)} already here, brought up to date.` : 'Nothing in that file could be brought in.';
  const keptNote = conflicts ? ` ${n(conflicts)} kept what you already had: the file said something different.` : '';
  return { added, updated, changed, unchanged, conflicts, batchId, say: say + keptNote };
}
