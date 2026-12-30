/**
 * Cash rounding: a business that takes cash to the nearest 5¢, 10¢ or dollar rounds an invoice's total, and the
 * difference shows as a "Rounding" line beside the total (never as a line item). Pure, integer cents.
 */
export type RoundingStep = 5 | 10 | 100;
export type RoundingMethod = 'nearest' | 'up' | 'down';
export interface CashRounding { readonly step: RoundingStep; readonly method: RoundingMethod }

export const ROUNDING_STEPS: readonly { readonly step: RoundingStep; readonly name: string }[] = [
  { step: 5, name: 'To 5¢' }, { step: 10, name: 'To 10¢' }, { step: 100, name: 'To $1' },
];

/** The total rounded by the rule. */
export function cashRound(cents: number, rule: CashRounding): number {
  const n = cents / rule.step;
  const whole = rule.method === 'up' ? Math.ceil(n) : rule.method === 'down' ? Math.floor(n) : Math.round(n);
  return whole * rule.step;
}

export function cleanRounding(raw: unknown): CashRounding | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.step !== 5 && r.step !== 10 && r.step !== 100) return null;
  const method = r.method === 'up' || r.method === 'down' ? r.method : r.method === 'nearest' ? 'nearest' : null;
  return method ? { step: r.step, method } : null;
}
