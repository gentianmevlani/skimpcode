/**
 * Reads an Excel workbook (.xlsx) into the same table a CSV gives. A workbook is a zip of XML: this opens the zip with
 * the platform's own inflate (DecompressionStream, in Electron and Node 22), so Morf needs no spreadsheet library.
 *
 * What is read: the first sheet that has rows, cell by cell. Shared and inline strings as written; numbers as plain
 * digits; a number styled as a date as its civil day (YYYY-MM-DD), in the 1900 or the 1904 calendar; true/false; a
 * formula as its last worked-out value. Merged cells, colours and hidden rows mean nothing here. The old binary .xls is
 * not a zip and is not read.
 */
import { tableFrom, type Table } from './csv';

export interface Workbook {
  readonly table: Table;
  /** The sheet that was read, and the other sheets with rows that were not. */
  readonly sheet: string;
  readonly others: readonly string[];
}

export const NOT_A_WORKBOOK = 'That file is not an Excel workbook SkimpCode can read. Save it as .xlsx or CSV and bring that in.';

// ---------------------------------------------------------------------------------------------------------------------
// The zip.

interface Entry { readonly method: number; readonly size: number; readonly offset: number }

function entriesOf(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end record is in the last 64 KB (it may be followed by a comment).
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error(NOT_A_WORKBOOK);
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const entries = new Map<string, Entry>();
  const text = new TextDecoder();
  for (let i = 0; i < count && at + 46 <= bytes.length; i++) {
    if (view.getUint32(at, true) !== 0x02014b50) break;
    const nameLength = view.getUint16(at + 28, true);
    const name = text.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), offset: view.getUint32(at + 42, true) });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/** The most one part of a workbook may inflate to: well above any real sheet that fits the 30 MB file cap. */
const MAX_INFLATED = 256 * 1024 * 1024;

async function textOf(bytes: Uint8Array, entry: Entry | undefined): Promise<string | null> {
  if (!entry) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (entry.offset + 30 > bytes.length || view.getUint32(entry.offset, true) !== 0x04034b50) throw new Error(NOT_A_WORKBOOK);
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  const data = bytes.subarray(start, start + entry.size);
  if (entry.method === 0) return new TextDecoder().decode(data);
  if (entry.method !== 8) throw new Error(NOT_A_WORKBOOK);
  const inflated = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  // A small workbook can claim gigabytes once inflated: stop reading past a sane size instead of filling memory.
  const reader = inflated.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_INFLATED) { await reader.cancel().catch(() => undefined); throw new Error(NOT_A_WORKBOOK); }
    chunks.push(value);
  }
  const whole = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { whole.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(whole);
}

// ---------------------------------------------------------------------------------------------------------------------
// The XML. A workbook's parts are regular enough to read with patterns: no parser is needed, in the app or in a test.

const ENTITY: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) => s
  .replace(/&(amp|lt|gt|quot|apos);/g, (_, n: string) => ENTITY[n]!)
  .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, code: string) => String.fromCodePoint(parseInt(code, hex ? 16 : 10)))
  // Excel writes a control character as _x000D_.
  .replace(/_x([0-9a-f]{4})_/gi, (_, code: string) => { const c = parseInt(code, 16); return c === 10 || c === 13 ? '\n' : c < 32 ? '' : String.fromCharCode(c); });
const attr = (tag: string, name: string): string | null => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** The words of a string item: every <t>, in order, without the phonetic guides (<rPh>). */
function wordsOf(item: string): string {
  let out = '';
  for (const m of item.replace(/<rPh[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return unescape(out);
}

function sharedStrings(xml: string | null): string[] {
  if (!xml) return [];
  return [...xml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => (m[1] ? wordsOf(m[1]) : ''));
}

/** Number formats Excel ships that show a date or a time. */
const BUILT_IN_DATES = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);
/** A custom format is a date when, outside its quoted text and [brackets], it names a day, month or year. */
const isDateFormat = (code: string) => /[dmy]/i.test(code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^[#0,.\s%$€£-]*$/.test(code);

/** For each cell style, whether it shows a date. */
function dateStyles(xml: string | null): boolean[] {
  if (!xml) return [];
  const custom = new Map<number, boolean>();
  for (const m of xml.matchAll(/<numFmt\s([^>]*)\/?>/g)) {
    const id = Number(attr(m[1]!, 'numFmtId'));
    custom.set(id, isDateFormat(unescape(attr(m[1]!, 'formatCode') ?? '')));
  }
  const xfs = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml)?.[1] ?? '';
  return [...xfs.matchAll(/<xf\s([^>]*?)\/?>/g)].map((m) => { const id = Number(attr(m[1]!, 'numFmtId') ?? 0); return custom.get(id) ?? BUILT_IN_DATES.has(id); });
}

const pad = (n: number) => String(n).padStart(2, '0');
/** An Excel day number as a civil day. 1900 calendar: day 1 is 1 January 1900, and day 60 is a 29 February that never was. */
export function dayOfSerial(serial: number, date1904 = false): string {
  const days = Math.floor(serial);
  const d = new Date(Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30) + (!date1904 && days < 60 ? days + 1 : days) * 86_400_000);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** "BC12" → 54 (zero-based column). */
function columnOf(ref: string): number {
  let n = 0;
  for (const ch of ref) { const c = ch.charCodeAt(0); if (c < 65 || c > 90) break; n = n * 26 + (c - 64); }
  return n - 1;
}

/** The sheet's rows, each with its own number in the sheet (the row's r, else the one after the last). */
function rowsOf(xml: string, strings: readonly string[], dates: readonly boolean[], date1904: boolean): { rows: string[][]; numbers: number[] } {
  const rows: string[][] = [];
  const numbers: number[] = [];
  let last = 0;
  for (const row of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const given = Number(attr(row[1]!, 'r'));
    last = Number.isInteger(given) && given > 0 ? given : last + 1;
    numbers.push(last);
    const cells: string[] = [];
    let next = 0;
    for (const c of (row[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = c[1]!;
      const body = c[2] ?? '';
      const ref = attr(tag, 'r');
      const col = ref ? columnOf(ref) : next;
      next = col + 1;
      const type = attr(tag, 't');
      const raw = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '';
      let value = '';
      if (type === 's') value = strings[Number(raw)] ?? '';
      else if (type === 'inlineStr') value = wordsOf(body);
      else if (type === 'str') value = unescape(raw);
      else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'e') value = '';
      else if (raw !== '') {
        const n = Number(raw);
        if (!Number.isFinite(n)) value = unescape(raw);
        else if (dates[Number(attr(tag, 's') ?? -1)] && n >= 1) value = dayOfSerial(n, date1904);
        // 24.000000000000004 is 24: the digits a sheet shows, not the ones binary arithmetic leaves.
        else value = String(Number(n.toPrecision(15)));
      }
      if (col >= 0 && col < 2000) { while (cells.length < col) cells.push(''); cells[col] = value; }
    }
    rows.push(cells);
  }
  return { rows, numbers };
}

const partPath = (target: string) => (target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`);

export async function readWorkbook(bytes: Uint8Array): Promise<Workbook> {
  const entries = entriesOf(bytes);
  // Some writers (the .NET library behind many accounting exports) prefix every tag: <x:row>. The prefix says nothing.
  const part = async (name: string) => (await textOf(bytes, entries.get(name)))?.replace(/<(\/?)[A-Za-z][\w.-]*:/g, '<$1') ?? null;
  const workbook = await part('xl/workbook.xml');
  if (!workbook) throw new Error(NOT_A_WORKBOOK);
  const rels = (await part('xl/_rels/workbook.xml.rels')) ?? '';
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\s([^>]*?)\/?>/g)) { const id = attr(m[1]!, 'Id'); const target = attr(m[1]!, 'Target'); if (id && target) targets.set(id, partPath(target)); }
  const [strings, dates] = await Promise.all([part('xl/sharedStrings.xml').then(sharedStrings), part('xl/styles.xml').then(dateStyles)]);
  const date1904 = /<workbookPr\b[^>]*\bdate1904="(?:1|true)"/.test(workbook);

  let read: { name: string; table: Table } | null = null;
  const others: string[] = [];
  let n = 0;
  for (const m of workbook.matchAll(/<sheet\s([^>]*?)\/?>/g)) {
    n++;
    const name = unescape(attr(m[1]!, 'name') ?? `Sheet ${n}`);
    const xml = await part(targets.get(attr(m[1]!, 'r:id') ?? '') ?? `xl/worksheets/sheet${n}.xml`);
    if (!xml) continue;
    const sheet = rowsOf(xml, strings, dates, date1904);
    const table = tableFrom(sheet.rows, sheet.numbers);
    if (!table.rows.length) continue;
    if (read) others.push(name); else read = { name, table };
  }
  if (!read) return { table: { headers: [], rows: [] }, sheet: '', others: [] };
  return { table: read.table, sheet: read.name, others };
}
