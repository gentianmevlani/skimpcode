/**
 * What a spreadsheet can be brought in as: a customer list, a list of items (what is sold, what is kept in stock), or
 * sales. Each has the fields Morf keeps for it and the header spellings the common exports use (Square, Shopify, a CRM's
 * people export, an owner's own sheet). `detect` reads a file's headers and says which it is and which column feeds
 * which field: exact spellings first, then the patchbay's matcher (visuals/import-patchbay/matcher.ts) for what is left,
 * which also reads the values.
 */
import { columnInfos, proposePatches, scoreTable, type PatchColumn, type PatchField, type PatchMapping } from '../visuals/import-patchbay/matcher';
import type { Table } from './csv';

export type ImportTarget = 'customers' | 'items' | 'sales';
export const IMPORT_TARGETS: readonly ImportTarget[] = ['customers', 'items', 'sales'];
export const TARGET_LABEL: Readonly<Record<ImportTarget, string>> = { customers: 'Customers', items: 'Items and stock', sales: 'Sales' };

interface Field extends PatchField {
  /** Header spellings, compared with everything but letters and digits dropped. */
  readonly aliases: readonly string[];
  /** An alias that only counts when the column's values pass (Shopify's "Name" is the order number). */
  readonly aliasIf?: Readonly<Record<string, (samples: readonly string[]) => boolean>>;
}

const f = (id: string, label: string, aliases: string, more: Partial<Field> = {}): Field => ({ id, label, aliases: aliases.split(' '), ...more });
const looksLikeOrderNumber = (samples: readonly string[]) => samples.some(Boolean) && samples.filter(Boolean).every((s) => /^#?[a-z]{0,3}-?\d+$/i.test(s));

const FIELDS: Readonly<Record<ImportTarget, readonly Field[]>> = {
  customers: [
    f('name', 'Name', 'name fullname customer customername client clientname displayname contact contactname person', { hint: 'A person, or the business when there is no company column' }),
    f('first', 'First name', 'first firstname givenname forename'),
    f('last', 'Last name', 'last lastname surname familyname'),
    f('company', 'Company', 'company companyname companies organization organisation business businessname account accountname'),
    f('email', 'Email', 'email emailaddress emailaddresses primaryemail customeremail', { kind: 'email' }),
    f('phone', 'Phone', 'phone phonenumber phonenumbers mobile mobilephone cell cellphone telephone tel primaryphone', { kind: 'phone' }),
  ],
  items: [
    f('name', 'Item', 'name item itemname product productname title material supply ingredient part description', { required: true }),
    f('sku', 'SKU or code', 'sku itemcode code barcode upc partnumber partno variantsku productcode'),
    f('category', 'Category', 'category type producttype department group reportingcategory'),
    f('price', 'Price', 'price unitprice retailprice sellingprice saleprice variantprice rate', { kind: 'currency', hint: 'What it sells for' }),
    f('cost', 'Cost', 'cost unitcost costprice costperitem wholesalecost purchaseprice', { kind: 'currency', hint: 'What it costs you' }),
    f('on_hand', 'On hand', 'onhand quantity qty stock instock quantityonhand currentquantity inventory count variantinventoryqty available stockonhand', { kind: 'number', hint: 'How many you have now' }),
    f('reorder', 'Reorder at', 'reorderpoint reorderat reorderlevel reorder minimum min minstock lowstockalert stockalert par parlevel', { kind: 'number', hint: 'Running low at or below this' }),
    f('unit', 'Unit', 'unit units uom unitofmeasure'),
  ],
  sales: [
    f('date', 'Date', 'date orderdate saledate createdat created paidat transactiondate datetime day soldon time', { required: true, kind: 'date' }),
    f('number', 'Order number', 'order ordernumber orderid orderno transactionid receiptnumber receipt receiptno invoicenumber invoice invoiceno ticket id paymentid', { aliasIf: { name: looksLikeOrderNumber }, hint: 'Rows with the same number are one sale' }),
    f('customer', 'Customer', 'customer customername client clientname billingname buyer soldto shippingname'),
    f('customer_email', 'Customer email', 'email customeremail emailaddress', { kind: 'email' }),
    f('item', 'Item', 'item itemname product productname lineitemname lineitem description service'),
    f('quantity', 'Quantity', 'qty quantity lineitemquantity count units', { kind: 'number' }),
    f('unit_price', 'Price each', 'price unitprice lineitemprice rate each priceeach', { kind: 'currency' }),
    f('line_amount', 'Line total', 'grosssales netsales linetotal itemtotal lineamount extended extendedprice', { kind: 'currency', hint: 'What this row came to' }),
    f('total', 'Sale total', 'total ordertotal amount grandtotal totalcollected totalamount sale sales revenue nettotal amountpaid paid', { kind: 'currency', hint: 'What the whole sale came to' }),
    f('status', 'Paid or not', 'status financialstatus paymentstatus'),
    f('fulfillment', 'Shipped or not', 'fulfillmentstatus fulfillment shippingstatus'),
    f('channel', 'Where it sold', 'channel saleschannel source location'),
    f('ship_by', 'Ship by', 'shipby shipbydate duedate deliverydate deliverby', { kind: 'date' }),
  ],
};

export const fieldsOf = (target: ImportTarget): readonly PatchField[] => FIELDS[target];

const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const columnId = (i: number) => `c${i}`;

/** The file's columns as the patchbay shows them: header and the first few values that are there. */
export function columnsOf(table: Table, samples = 4): PatchColumn[] {
  return table.headers.map((name, i) => {
    const values: string[] = [];
    for (const row of table.rows) { if (row[i]) values.push(row[i]!); if (values.length >= samples) break; }
    return { id: columnId(i), name, samples: values };
  });
}

/** Which cell of a row a field reads, from a mapping. */
export function reader(table: Table, mapping: PatchMapping): (row: readonly string[], field: string) => string {
  const index = new Map<string, number>();
  for (const [field, column] of Object.entries(mapping)) { const i = Number(column.slice(1)); if (column && i < table.headers.length) index.set(field, i); }
  return (row, field) => { const i = index.get(field); return i === undefined ? '' : (row[i] ?? '').trim(); };
}

/** Whether the mapping is enough to bring anything in, and what is missing if not. */
export function missingFor(target: ImportTarget, mapping: PatchMapping): string | null {
  const has = (id: string) => Boolean(mapping[id]);
  if (target === 'customers') return has('name') || has('first') || has('last') || has('company') || has('email') ? null : 'Patch a name, company or email column.';
  if (target === 'items') return has('name') ? null : 'Patch the column with the item names.';
  if (!has('date')) return 'Patch the column with the dates.';
  return has('total') || has('line_amount') || has('unit_price') ? null : 'Patch a column with amounts.';
}

function mappingFor(target: ImportTarget, columns: PatchColumn[], unsureToo: boolean): { mapping: PatchMapping; hits: number } {
  const fields = FIELDS[target];
  const mapping: PatchMapping = {};
  const taken = new Set<string>();
  let hits = 0;
  for (const field of fields) {
    const column = columns.find((c) => {
      if (taken.has(c.id)) return false;
      const header = compact(c.name);
      return field.aliases.includes(header) || (field.aliasIf?.[header]?.(c.samples ?? []) ?? false);
    });
    if (!column) continue;
    mapping[field.id] = column.id;
    taken.add(column.id);
    hits++;
  }
  if (unsureToo) {
    const infos = columnInfos(columns);
    const open = fields.map((x): PatchField => ({ id: x.id, label: x.label, kind: x.kind, synonyms: [...x.aliases] }));
    for (const p of proposePatches(infos, open, scoreTable(infos, open), mapping, 0.62)) mapping[p.fieldId] = p.columnId;
  }
  return { mapping, hits };
}

export interface Detected {
  /** What the file looks like, or null when its headers fit nothing well enough to say. */
  readonly target: ImportTarget | null;
  /** The proposed mapping for every target, so switching what the file is keeps a sensible start. */
  readonly mappings: Readonly<Record<ImportTarget, PatchMapping>>;
}

export function detect(table: Table): Detected {
  const columns = columnsOf(table);
  let target: ImportTarget | null = null;
  let best = 0;
  const mappings = {} as Record<ImportTarget, PatchMapping>;
  // Sales first: a sales export also names customers and items, and wins a tie.
  for (const t of ['sales', 'items', 'customers'] as const) {
    const exact = mappingFor(t, columns, false);
    mappings[t] = mappingFor(t, columns, true).mapping;
    if (missingFor(t, exact.mapping) === null && exact.hits > best) { best = exact.hits; target = t; }
  }
  return { target, mappings };
}
