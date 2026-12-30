/**
 * Reads a spreadsheet saved as text: comma, semicolon, tab or pipe between cells, quotes around a cell that holds the
 * separator or a line break, a doubled quote for a quote. The separator is the one the first line uses most. The first
 * line is the header; a header left blank is named for its place. Lines with nothing in them are dropped.
 */
export interface Table {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  /**
   * The line of the file (a CSV) or the row of the sheet (a workbook), counted from 1 as the owner sees it, that each
   * entry of `rows` came from. Blank lines and lines above the header leave gaps. Absent (a table built in code) means
   * the header was line 1 and nothing was left out: row i is line i + 2.
   */
  readonly lineNumbers?: readonly number[];
}

const SEPARATORS = [',', ';', '\t', '|'] as const;

function separatorOf(text: string): string {
  const counts = new Map<string, number>(SEPARATORS.map((s) => [s, 0]));
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && counts.has(ch)) counts.set(ch, counts.get(ch)! + 1);
  }
  let best = ',';
  for (const s of SEPARATORS) if (counts.get(s)! > counts.get(best)!) best = s;
  return best;
}

export function parseDelimited(input: string): Table {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const sep = separatorOf(text);
  const lines: string[][] = [];
  const numbers: number[] = [];
  /** The line being read (1-based), and the line the row being read began on (a quoted cell may span lines). */
  let line = 1;
  let rowLine = 1;
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); lines.push(row); numbers.push(rowLine); row = []; };
  const nextLine = () => { line++; rowLine = line; };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch !== '"') { cell += ch; if (ch === '\n' || (ch === '\r' && text[i + 1] !== '\n')) line++; }
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (ch === '"' && cell.trim() === '') { cell = ''; quoted = true; }
    else if (ch === sep) endCell();
    else if (ch === '\n') { endRow(); nextLine(); }
    else if (ch === '\r') { if (text[i + 1] === '\n') i++; endRow(); nextLine(); }
    else cell += ch;
  }
  if (cell !== '' || row.length) endRow();

  return tableFrom(lines, numbers);
}

/**
 * Lines of cells as a table: the first line with anything in it is the header, lines with nothing are dropped. `numbers`
 * says which line (or sheet row) each of `lines` is, from 1; without it they are lines 1, 2, 3 and so on.
 */
export function tableFrom(lines: readonly (readonly string[])[], numbers?: readonly number[]): Table {
  const kept = lines
    .map((l, i) => ({ cells: l.map((c) => c.trim()), line: numbers?.[i] ?? i + 1 }))
    .filter((l) => l.cells.some((c) => c !== ''));
  const first = kept[0]?.cells;
  if (!first) return { headers: [], rows: [] };
  const width = Math.max(...kept.map((l) => l.cells.length));
  const headers = Array.from({ length: width }, (_, i) => first[i] || `Column ${i + 1}`);
  const data = kept.slice(1);
  const rows = data.map((l) => Array.from({ length: width }, (_, i) => l.cells[i] ?? ''));
  return { headers, rows, lineNumbers: data.map((l) => l.line) };
}
