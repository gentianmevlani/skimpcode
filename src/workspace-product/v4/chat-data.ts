/* Figures inside chat tables and charts: what a cell like "$1.2k" or "340ms" is worth, which columns can be compared,
 * and how a table becomes a chart (chat-charts.tsx draws both). Pure, so it can be tested without a renderer. */

export interface ChartData {
  readonly labels: readonly string[];
  readonly series: readonly { readonly name: string; readonly values: readonly (number | null)[] }[];
  readonly format: (n: number) => string;
  /** A target drawn across the plot. */
  readonly goal?: { readonly label: string; readonly value: number };
}

export interface TableData {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** Figures compare only within a family: seconds with milliseconds, never dollars with percent. */
export interface Figure { readonly n: number; readonly family: string }

const plain = (cell: string) => cell.replace(/\*\*|`/g, '').trim();
const EMPTY = /^(?:[-–—]|n\/?a|null|none)?$/i;
export const isBlank = (cell: string): boolean => EMPTY.test(plain(cell));

const UNITS: Readonly<Record<string, readonly [family: string, scale: number]>> = {
  '%': ['%', 1], x: ['×', 1], '×': ['×', 1],
  ms: ['time', 0.001], s: ['time', 1], m: ['time', 60], h: ['time', 3600],
  B: ['bytes', 1], KB: ['bytes', 1e3], MB: ['bytes', 1e6], GB: ['bytes', 1e9],
};
const SCALE: Readonly<Record<string, number>> = { k: 1e3, m: 1e6, b: 1e9 };

export function parseFigure(cell: string): Figure | null {
  const m = /^([+\-−]?)([$€£]?)([+\-−]?)(\d[\d,]*(?:\.\d+)?|\.\d+)\s?(%|×|[a-z]{1,2})?$/i.exec(plain(cell));
  if (!m) return null;
  const n = Number(m[4]!.replace(/,/g, '')) * (/[-−]/.test(m[1]! + m[3]!) ? -1 : 1);
  const [currency, unit] = [m[2]!, m[5] ?? ''];
  if (!unit) return { n, family: currency || '#' };
  // "5M" is millions and "5m" minutes, unless it is money; "k" is always thousands.
  if (currency || unit === 'k' || unit === 'K' || unit === 'M') {
    const scale = SCALE[unit.toLowerCase()];
    return scale ? { n: n * scale, family: currency || '#' } : null;
  }
  const known = UNITS[unit] ?? UNITS[unit.toLowerCase()] ?? UNITS[unit.toUpperCase()];
  return known ? { n: n * known[1], family: known[0] } : null;
}

const round = (n: number, places: number) => n.toLocaleString('en-US', { maximumFractionDigits: places });
const short = (n: number): string => {
  const a = Math.abs(n);
  return a >= 1e9 ? `${round(n / 1e9, 1)}B` : a >= 1e6 ? `${round(n / 1e6, 1)}M` : a >= 1e4 ? `${round(n / 1e3, 1)}K` : round(n, a < 1 ? 3 : 2);
};

export function formatFor(family: string): (n: number) => string {
  switch (family) {
    case '#': case '': return short;
    case '%': return (n) => `${round(n, 2)}%`;
    case '×': return (n) => `${round(n, 2)}×`;
    case 'time': return (n) => (n !== 0 && Math.abs(n) < 1 ? `${round(n * 1000, 0)}ms` : Math.abs(n) >= 120 ? `${round(n / 60, 1)}m` : `${round(n, 2)}s`);
    case 'bytes': return (n) => (Math.abs(n) >= 1e9 ? `${round(n / 1e9, 1)} GB` : Math.abs(n) >= 1e6 ? `${round(n / 1e6, 1)} MB` : Math.abs(n) >= 1e3 ? `${round(n / 1e3, 1)} KB` : `${round(n, 0)} B`);
    default: // money symbols lead; any other unit an agent names follows
      return /^[$€£]$/.test(family) ? (n) => `${n < 0 ? '−' : ''}${family}${short(Math.abs(n))}` : (n) => `${short(n)}${/^[a-z]{3,}/i.test(family) ? ' ' : ''}${family}`;
  }
}

/** The figures in one column, or null when a filled cell is not a number or the units do not compare. */
export function columnFigures(rows: TableData['rows'], ci: number): { readonly family: string; readonly values: readonly (number | null)[] } | null {
  let family: string | null = null;
  const values: (number | null)[] = [];
  for (const row of rows) {
    const cell = row[ci] ?? '';
    if (isBlank(cell)) { values.push(null); continue; }
    const f = parseFigure(cell);
    if (!f || (family !== null && f.family !== family)) return null;
    family = f.family;
    values.push(f.n);
  }
  return family === null ? null : { family, values };
}

const peak = (values: readonly (number | null)[]) => Math.max(0, ...values.map((v) => Math.abs(v ?? 0)));

/** A table with a name column and comparable figures, as a chart. Columns on a wildly different scale stay in the table. */
export function tableToChart({ columns, rows }: TableData): ChartData | null {
  if (rows.length < 2 || rows.length > 40) return null;
  const figures = columns.map((_, ci) => columnFigures(rows, ci));
  const named = figures.findIndex((f) => f === null);
  const labelAt = named === -1 ? 0 : named; // all numbers: the first column (years, sizes) names the rows
  const first = figures.findIndex((f, ci) => f !== null && ci !== labelAt);
  if (first === -1) return null;
  const { family, values } = figures[first]!;
  const top = peak(values);
  if (!top) return null;
  const series = figures.flatMap((f, ci) => {
    if (!f || ci === labelAt || f.family !== family) return [];
    const ratio = peak(f.values) / top;
    return ratio > 20 || ratio < 1 / 20 ? [] : [{ name: plain(columns[ci] ?? ''), values: f.values }];
  }).slice(0, 6);
  return { labels: rows.map((r) => plain(r[labelAt] ?? '')), series, format: formatFor(family) };
}

export function chartToTable({ labels, series, format }: ChartData): TableData {
  return {
    columns: ['', ...series.map((s) => s.name || 'Value')],
    rows: labels.map((l, i) => [l, ...series.map((s) => (s.values[i] == null ? '—' : format(s.values[i]!)))]),
  };
}

/** Clean axis steps (1, 2, 2.5, 5 × 10ⁿ) that cover lo..hi. */
export function niceTicks(lo: number, hi: number, count = 4): number[] {
  if (!(hi > lo)) hi = lo + 1;
  const rough = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].find((s) => s * mag >= rough * 0.999)! * mag;
  const from = Math.floor(lo / step + 1e-9);
  const to = Math.ceil(hi / step - 1e-9);
  return Array.from({ length: to - from + 1 }, (_, i) => Number(((from + i) * step).toPrecision(12)));
}

/** Cells for a spreadsheet: tabs between them, and never a formula. */
export const toTsv = ({ columns, rows }: TableData): string =>
  [columns, ...rows].map((r) => r.map((c) => plain(c).replace(/[\t\n]+/g, ' ').replace(/^(?=[=@]|[+-](?![\d.$€£]))/, "'")).join('\t')).join('\n');

/* ---------------- markdown tables ---------------- */

const RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const cells = (line: string): string[] =>
  line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));

/** A markdown table starting at `lines[at]`, and the line after it. */
export function markdownTable(lines: readonly string[], at: number): { readonly table: TableData; readonly next: number } | null {
  const rule = lines[at + 1];
  if (!lines[at]!.includes('|') || !rule?.includes('|') || !RULE.test(rule)) return null;
  const columns = cells(lines[at]!);
  if (cells(rule).length !== columns.length) return null;
  let next = at + 2;
  const rows: string[][] = [];
  for (; next < lines.length && lines[next]!.trim() && lines[next]!.includes('|'); next++) {
    const row = cells(lines[next]!);
    rows.push(columns.map((_, i) => row[i] ?? ''));
  }
  return { table: { columns, rows }, next };
}
