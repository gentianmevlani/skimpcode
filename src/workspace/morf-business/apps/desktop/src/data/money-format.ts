import { centsToMajor } from './money';

/** USD display keeps the exact integer-cent value, including amounts beyond floating-point decimal precision. */
export function formatUsdCents(amountCents: number): string {
  const exact = centsToMajor(amountCents), negative = exact.startsWith('-');
  const unsigned = negative ? exact.slice(1) : exact;
  const decimal = unsigned.indexOf('.');
  const dollars = unsigned.slice(0, decimal).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-$' : '$'}${dollars}.${unsigned.slice(decimal + 1)}`;
}
