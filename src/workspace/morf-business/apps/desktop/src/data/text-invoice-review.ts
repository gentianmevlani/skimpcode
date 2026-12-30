import type { InvoiceSourceCandidate } from './native-invoice-contract';

export const TEXT_INVOICE_REVIEW_EVENT = 'morf:text-invoice-review';

export interface TextInvoiceReview {
  readonly scope: string;
  readonly customerId: string | null;
  readonly work: string;
  readonly grossCents: number;
}

/** Unknown or ambiguous customer identities never select a saved job automatically. */
export function textInvoiceMatches(review: TextInvoiceReview, items: readonly InvoiceSourceCandidate[]): InvoiceSourceCandidate[] {
  if (!review.customerId) return [];
  return items.filter((item) => item.kind === 'job' && item.eligible
    && item.customerId === review.customerId && item.grossCents === review.grossCents);
}
