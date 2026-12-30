/** The calculator's own arithmetic, one key at a time. Pure: the widget's buttons and Morf both go through `press`. */
type Op = '+' | '−' | '×' | '÷';
const OPS: readonly string[] = ['+', '−', '×', '÷'];

export interface CalcState {
  display: string;
  /** The left side of a sum waiting for its right side. */
  acc: number | null;
  op: Op | null;
  /** The next digit starts a new number instead of extending the shown one. */
  fresh: boolean;
  /**
   * The sum above the result, as the Mac's Calculator shows it: "12 ×" while the right side is typed, "12 × 12" once
   * equals gives 144. Empty while the first number is typed or after anything that changes the result by itself.
   */
  expr: string;
}

export const CALC_START: CalcState = { display: '0', acc: null, op: null, fresh: true, expr: '' };

const apply = (a: number, b: number, op: Op): number => (op === '+' ? a + b : op === '−' ? a - b : op === '×' ? a * b : b === 0 ? Number.NaN : a / b);
const show = (n: number): string => (Number.isFinite(n) ? String(Number.parseFloat(n.toPrecision(12))) : 'Error');
const MAX_DIGITS = 12;

/** One key on the calculator, as the Mac's Calculator answers it. Dividing by zero shows "Error" until the next number. */
export function press(s: CalcState, key: string): CalcState {
  const error = s.display === 'Error';
  // The sum above stays only while an operator waits for its right side.
  const pending = s.op !== null && !error ? s.expr : '';
  if (/^[0-9]$/.test(key)) {
    if (s.fresh || error || s.display === '0') return { ...s, display: key, fresh: false, expr: pending };
    if (s.display.replace(/[-.]/g, '').length >= MAX_DIGITS) return s;
    return { ...s, display: s.display + key };
  }
  if (key === 'AC') return CALC_START;
  if (key === '.') {
    if (s.fresh || error) return { ...s, display: '0.', fresh: false, expr: pending };
    return s.display.includes('.') ? s : { ...s, display: `${s.display}.` };
  }
  if (error) return s;
  if (key === '±') return s.display === '0' ? s : { ...s, display: s.display.startsWith('-') ? s.display.slice(1) : `-${s.display}`, expr: pending };
  if (key === '%') return { ...s, display: show(Number(s.display) / 100), expr: pending };
  if (key === '=') {
    if (s.op === null || s.acc === null) return { ...s, fresh: true };
    const b = Number(s.display);
    return { display: show(apply(s.acc, b, s.op)), acc: null, op: null, fresh: true, expr: `${show(s.acc)} ${s.op} ${show(b)}` };
  }
  if (OPS.includes(key)) {
    const op = key as Op;
    // An operator right after another one only swaps it.
    if (s.op !== null && s.acc !== null && s.fresh) return { ...s, op, expr: `${show(s.acc)} ${op}` };
    if (s.op !== null && s.acc !== null) {
      const b = Number(s.display);
      const result = apply(s.acc, b, s.op);
      return Number.isFinite(result)
        ? { display: show(result), acc: result, op, fresh: true, expr: `${show(result)} ${op}` }
        : { display: 'Error', acc: null, op: null, fresh: true, expr: `${show(s.acc)} ${s.op} ${show(b)}` };
    }
    const a = Number(s.display);
    return { ...s, acc: a, op, fresh: true, expr: `${show(a)} ${op}` };
  }
  return s;
}

/** A finished sum ("12 × 12"), not one still waiting for its right side ("12 ×"). */
export const finished = (s: CalcState): boolean => s.expr !== '' && !/[+−×÷]$/.test(s.expr);

/** What the calculator shows, as one line: "12 × 12 = 144" after a sum, or just the number shown. */
export const readout = (s: CalcState): string => (finished(s) && s.display !== 'Error' ? `${s.expr} = ${s.display}` : s.display);
