import { InputFileError, LIMITS } from './errors.js';
import type { ImportedRow } from './types.js';

/** Browser-safe RFC 4180 row parser shared by source import and billing reconciliation. */
export function parseCsvRows(text: string): ImportedRow[] {
  const rows: ImportedRow[] = [];
  let cells: string[] = [];
  let cell = '';
  let line = 1;
  let start = 1;
  let quoted = false;
  let pending = false; // a record has content not yet pushed
  const endCell = () => {
    if (cell.length > LIMITS.cellChars) throw new InputFileError('cell_too_long', 'A cell is longer than 32,767 characters.');
    cells.push(cell);
    cell = '';
    if (cells.length > LIMITS.columns) throw new InputFileError('too_many_columns', 'A row has more than 512 columns.');
  };
  const endRecord = () => {
    endCell();
    rows.push({ row: start, cells: cells.map((value) => ({ text: value, type: 'text' as const })) });
    if (rows.length > LIMITS.rows) throw new InputFileError('too_many_rows', 'This file has more than 200,000 rows.');
    cells = [];
    pending = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (char === '"') quoted = false;
      else {
        if (char === '\n') line++;
        cell += char;
      }
      continue;
    }
    if (char === '"' && cell.length === 0) { quoted = true; pending = true; }
    else if (char === ',') { endCell(); pending = true; }
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      endRecord();
      line++;
      start = line;
    } else { cell += char; pending = true; }
  }
  if (quoted) throw new InputFileError('malformed_csv', 'A quoted cell is never closed, so the file cannot be read reliably.');
  if (pending || cell.length > 0 || cells.length > 0) endRecord();
  return rows;
}
