import { parseCsvRows } from '../../../../packages/reconcile/src/inputs/csv-rows';
import { extrasHash } from './extras-rules';

export const BUSINESS_IMPORT_FIELDS = [
  { key: 'customerId', label: 'Customer ID', required: true }, { key: 'customerName', label: 'Customer name', required: true },
  { key: 'customerEmail', label: 'Customer email', required: false }, { key: 'jobId', label: 'Job ID', required: true },
  { key: 'jobName', label: 'Job name', required: true }, { key: 'jobNumber', label: 'Job number', required: true },
  { key: 'extraId', label: 'Extra ID', required: true }, { key: 'title', label: 'Extra description', required: true },
  { key: 'amount', label: 'Extra amount in USD', required: true }, { key: 'currency', label: 'Currency', required: false },
  { key: 'status', label: 'Internal approval status', required: false },
] as const;
export type BusinessImportField = typeof BUSINESS_IMPORT_FIELDS[number]['key'];
export interface BusinessImportFile {
  source: string; name: string; text: string;
  mapping: Partial<Record<BusinessImportField, string>>;
  unbilledReference: string;
  choices?: Record<string, string>;
}
export interface ImportConflict { row: number; field: string; reason: string; identity?: string; candidates?: { id: string; label: string }[] }
export type ImportEntity = 'Client' | 'Project' | 'ChangeOrder';
export interface SourceRecord { row: number; entity: ImportEntity; sourceId: string; values: Record<string, string | number | null>; parentSourceId?: string }
const nonempty = (value: string, max: number) => value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

export function businessCsvHeadings(text: string): string[] {
  if (typeof text !== 'string' || new TextEncoder().encode(text).length > 5 * 1024 * 1024) throw new Error('Choose a CSV export no larger than 5 MB.');
  const [header] = parseCsvRows(text.replace(/^\uFEFF/, ''));
  const headings = header?.cells.map((cell) => cell.text.trim()) ?? [];
  if (!headings.length || headings.some((heading) => !heading) || new Set(headings).size !== headings.length) throw new Error('The CSV needs one first row of distinct, nonempty column headings.');
  return headings;
}

/** Field mapping is explicit. Imported internal approval never creates customer acceptance evidence. */
export async function parseBusinessImport(file: BusinessImportFile) {
  if (!nonempty(file.source, 100) || !nonempty(file.name, 200)) throw new Error('Name this source and choose a valid export file.');
  const headings = businessCsvHeadings(file.text);
  const conflicts: ImportConflict[] = [];
  if (typeof file.unbilledReference !== 'string' || !nonempty(file.unbilledReference, 500)) conflicts.push({ row: 1, field: 'billingReview', reason: 'Reference the source check establishing that this file contains only open, unbilled extra work. Previously billed work needs a different migration.' });
  for (const field of BUSINESS_IMPORT_FIELDS) if (field.required && !file.mapping[field.key] || file.mapping[field.key] && !headings.includes(file.mapping[field.key]!)) conflicts.push({ row: 1, field: field.key, reason: `Map ${field.label.toLowerCase()} to an existing column.` });
  const rows = parseCsvRows(file.text.replace(/^\uFEFF/, '')).slice(1).filter((row) => row.cells.some((cell) => cell.text.trim()));
  if (!rows.length || rows.length > 10_000) throw new Error('Choose an export with 1 to 10,000 work rows.');
  const records = new Map<string, SourceRecord>();
  const add = (record: SourceRecord) => {
    const key = `${record.entity}:${record.sourceId}`;
    const existing = records.get(key);
    if (existing && JSON.stringify([existing.values, existing.parentSourceId]) !== JSON.stringify([record.values, record.parentSourceId])) conflicts.push({ row: record.row, field: record.entity === 'Client' ? 'customerId' : record.entity === 'Project' ? 'jobId' : 'extraId', reason: 'This source identity describes conflicting records. Resolve the source export before importing.' });
    else if (!existing) records.set(key, record);
  };
  if (!conflicts.length) for (const row of rows) {
    const before = conflicts.length;
    const cell = (field: BusinessImportField) => row.cells[headings.indexOf(file.mapping[field] ?? '')]?.text.trim() ?? '';
    for (const field of BUSINESS_IMPORT_FIELDS.filter((candidate) => candidate.required)) if (!nonempty(cell(field.key), field.key.endsWith('Id') ? 120 : 200)) conflicts.push({ row: row.row, field: field.key, reason: `${field.label} is missing, too long, or contains control characters.` });
    if (row.cells.length !== headings.length) conflicts.push({ row: row.row, field: 'row', reason: 'This row does not have the same columns as its header.' });
    const rawAmount = cell('amount');
    const [whole = '', fraction = ''] = rawAmount.split('.');
    const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
    if (!/^\d+(?:\.\d{1,2})?$/.test(rawAmount) || !Number.isSafeInteger(amount) || amount <= 0) conflicts.push({ row: row.row, field: 'amount', reason: 'Use a positive USD amount with at most two decimal places and no separators.' });
    if (cell('currency') && cell('currency') !== 'USD') conflicts.push({ row: row.row, field: 'currency', reason: 'This import supports USD. Amounts are never converted.' });
    const status = cell('status') || 'draft';
    if (!['draft', 'submitted', 'approved', 'rejected'].includes(status)) conflicts.push({ row: row.row, field: 'status', reason: 'Internal status must be draft, submitted, approved, or rejected. Customer acceptance is separate.' });
    if (cell('customerEmail').length > 200) conflicts.push({ row: row.row, field: 'customerEmail', reason: 'The email value is too long.' });
    if (conflicts.length !== before) continue;
    add({ row: row.row, entity: 'Client', sourceId: cell('customerId'), values: { name: cell('customerName'), email_address: cell('customerEmail') || null } });
    add({ row: row.row, entity: 'Project', sourceId: cell('jobId'), parentSourceId: cell('customerId'), values: { name: cell('jobName'), job_number: cell('jobNumber') } });
    add({ row: row.row, entity: 'ChangeOrder', sourceId: cell('extraId'), parentSourceId: cell('jobId'), values: { title: cell('title'), amount, currency: 'USD', status } });
  }
  const source = file.source.trim();
  const fileHash = await extrasHash(file.text);
  const choices = Object.entries(file.choices ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (choices.some(([key, value]) => !/^[a-f0-9]{64}$/.test(key) || typeof value !== 'string' || value.length > 100)) throw new Error('The import identity choices are invalid.');
  const importKey = await extrasHash(JSON.stringify([source, fileHash, file.unbilledReference.trim(), BUSINESS_IMPORT_FIELDS.map((field) => [field.key, file.mapping[field.key] ?? null]), choices]));
  return { source, fileHash, importKey, records: [...records.values()], conflicts };
}
