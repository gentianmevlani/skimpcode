/**
 * Reading a cell: an amount, a count, a day. Each returns null when the cell does not hold one, so a row is skipped or a
 * field left empty rather than written with a guess.
 */

/** "$1,234.50", "(45.00)", "1.234,56", "12 USD" → dollars. */
export function readAmount(raw: string): number | null {
  let v = raw.trim();
  if (!v) return null;
  let negative = false;
  if (/^\(.*\)$/.test(v)) { negative = true; v = v.slice(1, -1); }
  v = v.replace(/[$€£¥₹\s]/g, '').replace(/[a-z]{3}$/i, '');
  if (v.startsWith('-')) { negative = !negative; v = v.slice(1); } else if (v.startsWith('+')) v = v.slice(1);
  // 1.234,56 and 12,5: a comma for the decimals.
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(v) || /^\d+,\d{1,2}$/.test(v)) v = v.replace(/\./g, '').replace(',', '.');
  else v = v.replace(/,/g, '');
  if (!/^\d*\.?\d+$/.test(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) ? (negative ? -n : n) : null;
}

export const readCount = readAmount;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const pad = (n: number) => String(n).padStart(2, '0');
function civil(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const date = new Date(y, m - 1, d);
  return date.getMonth() === m - 1 ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/** Whether a column of slash dates puts the day first: one cell whose first number cannot be a month settles it. */
export function dayFirst(values: readonly string[]): boolean {
  for (const v of values) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/.exec(v.trim());
    if (!m) continue;
    if (Number(m[1]) > 12) return true;
    if (Number(m[2]) > 12) return false;
  }
  return false;
}

/** A cell as a civil day (YYYY-MM-DD). The time of day, when the cell has one, is dropped as written: no zone shift. */
export function readDay(raw: string, dmy = false): string | null {
  const v = raw.trim();
  if (!v) return null;
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]|$)/.exec(v);
  if (m) return civil(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[,\s]|$)/.exec(v);
  if (m) return dmy ? civil(Number(m[3]), Number(m[2]), Number(m[1])) : civil(Number(m[3]), Number(m[1]), Number(m[2]));
  m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/i.exec(v);
  if (m && MONTHS.includes(m[1]!.toLowerCase())) return civil(Number(m[3]), MONTHS.indexOf(m[1]!.toLowerCase()) + 1, Number(m[2]));
  m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})[a-z]*\.?,?\s+(\d{4})/i.exec(v);
  if (m && MONTHS.includes(m[2]!.toLowerCase())) return civil(Number(m[3]), MONTHS.indexOf(m[2]!.toLowerCase()) + 1, Number(m[1]));
  return null;
}

/**
 * The same words always give the same id, so bringing the same file in twice changes nothing and a corrected file
 * updates what is there. Four 32-bit hashes of the key, shaped as a uuid.
 */
export function idFor(...parts: readonly string[]): string {
  const key = parts.join('\u001f');
  let hex = '';
  for (let seed = 0; seed < 4; seed++) {
    let h = (0x811c9dc5 ^ (seed * 0x9e3779b1)) >>> 0;
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
      h ^= h >>> 13;
    }
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
    h = (h ^ (h >>> 13)) >>> 0;
    hex += h.toString(16).padStart(8, '0');
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
