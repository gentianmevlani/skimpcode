/** Public business operations use integer cents; canonical PostgreSQL Money uses decimal major units. */
export const MONEY_ENCODING = 'decimal-major-v1' as const;

export function centsToMajor(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new Error('Money inputs must be safe integer minor units.');
  const cents = BigInt(value), magnitude = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
}

/** Reject fractional cents and overflow. Never round an amount or pass it through floating-point arithmetic. */
export function majorToCents(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('The saved money value is invalid.');
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(String(value));
  if (!match || match[2]!.length > 16 || /[1-9]/.test((match[3] ?? '').slice(2))) throw new Error('The saved money value has unsupported precision.');
  const magnitude = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0').slice(0, 2));
  const cents = Number(match[1] ? -magnitude : magnitude);
  if (!Number.isSafeInteger(cents)) throw new Error('The saved money value exceeds supported precision.');
  return cents;
}

/** Stable evidence key even when PostgreSQL preserves a different decimal scale. Invalid work stays inspectable. */
export function moneyEvidenceKey(value: unknown): string {
  try { return String(majorToCents(value)); } catch { return `unresolved:${String(value)}`; }
}
