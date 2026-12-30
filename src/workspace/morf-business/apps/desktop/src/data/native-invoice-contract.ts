import type { LocalStore } from './store-plan';

/** Shared transaction boundary. Invoice and funds operations use the same admitted transaction. */
export type Sql = Pick<LocalStore, 'query'>;
export const INVOICE_CURRENCY = 'USD' as const;
export const INVOICE_DOCUMENT_MAX_BYTES = 1_000_000;
export const INVOICE_PAYLOAD_MAX_BYTES = 150_000;
export type InvoiceDocumentKind = 'invoice' | 'credit_note' | 'debit_note';
export type InvoiceDocumentState = 'prepared' | 'cancelled' | 'issued';

export interface InvoicePartySnapshot {
  name: string;
  addressLines: string[];
  email: string;
  reference: string;
}
export interface InvoiceSourceEvidence {
  draftId: string;
  sourceAllocationId: string | null;
  quoteVersionId: string | null;
  acceptanceId: string;
  acceptanceReference: string;
  completionId: string | null;
  completionReference: string;
  ruleVersionId: string;
  ruleHash: string;
  workFingerprint: string;
  payApplicationId: string | null;
  payApplicationWorkCents: number | null;
  payApplicationDueCents: number | null;
}
export interface InvoiceSource {
  id: string;
  sourceKey: string;
  kind: 'job' | 'extra';
  draftId: string;
  projectId: string;
  customerId: string;
  currency: 'USD';
  title: string;
  scope: string;
  grossCents: number;
  evidence: InvoiceSourceEvidence;
  customerBindingBasis: 'original-quote' | 'owner-evidenced-legacy';
  customerBindingReference: string;
  adoptionReference: string;
  sourceHash: string;
  createdAt: string;
}
export interface InvoiceSourceDepositBudget {
  id: string;
  sourceId: string;
  originalDepositAllocationId: string;
  depositId: string;
  projectId: string;
  customerId: string;
  originalAmountCents: number;
}
export interface InvoiceSourceReview {
  sourceId: string;
  stateHash: string;
  refundStateHash: string;
  reference: string;
  reviewedAt: string;
}
export interface InvoiceSourceInput {
  kind: 'job' | 'extra';
  draftId: string;
  /** Owner reconciled this reserved work with previous external billing before adoption. */
  adoptionReference: string;
  confirmed: true;
  /** Required for legacy Extras: no historical customer is inferred from today's Project. */
  legacyBinding?: { customerId: string; customerReference: string; completionReference: string; confirmed: true };
}
export interface InvoiceItemInput {
  sourceId: string;
  description: string;
  grossCents: number;
  netCents: number;
  taxCents: number;
  /** Explicit owner-declared treatment, including a deliberate zero-tax breakdown. */
  taxReference: string;
}
export interface InvoiceItem extends InvoiceItemInput {
  id: string;
  projectId: string;
  sourceHash: string;
}
export interface InvoiceDepositInput { budgetId: string; amountCents: number }
export interface InvoiceDepositPortion extends InvoiceDepositInput {
  id: string;
  invoiceVersionId: string;
  originalDepositAllocationId: string;
  depositId: string;
  projectId: string;
  receiptLabel: string;
}
export interface InvoiceDepositReleaseInput { depositPortionId: string; amountCents: number }
export interface InvoiceDepositRelease extends InvoiceDepositReleaseInput { id: string }
export interface InvoiceCreditInput {
  targetVersionId: string;
  targetItemId: string;
  grossCents: number;
  netCents: number;
  taxCents: number;
  taxReference: string;
  disposition: 'permanent-relief';
}
export interface InvoiceCreditPortion extends Omit<InvoiceCreditInput, 'disposition'> {
  id: string;
  description: string;
  sourceId: string;
  projectId: string;
  disposition: 'permanent-relief' | 'replacement';
}
export interface InvoiceDebitInput {
  creditPortionId: string;
  grossCents: number;
  netCents: number;
  taxCents: number;
  taxReference: string;
}
export interface InvoiceDebitPortion extends InvoiceDebitInput {
  id: string;
  description: string;
  sourceId: string;
  projectId: string;
  targetVersionId: string;
}
export interface InvoiceHeaderInput {
  number: string;
  customerId: string;
  seller: InvoicePartySnapshot;
  customer: InvoicePartySnapshot;
  issuedOn: string;
  dueOn: string;
  terms: string;
  note: string;
}
export interface PrepareInvoiceInput extends InvoiceHeaderInput {
  items: InvoiceItemInput[];
  deposits: InvoiceDepositInput[];
}
export interface PrepareCreditInput extends InvoiceHeaderInput { credits: InvoiceCreditInput[]; depositReleases: InvoiceDepositReleaseInput[] }
export interface PrepareDebitInput extends InvoiceHeaderInput { debits: InvoiceDebitInput[] }
export interface InvoiceVersionPayload extends InvoiceHeaderInput {
  schemaVersion: 1;
  rendererVersion: 1;
  documentId: string;
  versionId: string;
  revision: number;
  kind: InvoiceDocumentKind;
  currency: 'USD';
  preparedAt: string;
  replacementId: string | null;
  items: InvoiceItem[];
  deposits: InvoiceDepositPortion[];
  depositReleases: InvoiceDepositRelease[];
  credits: InvoiceCreditPortion[];
  debits: InvoiceDebitPortion[];
  grossCents: number;
  netCents: number;
  taxCents: number;
  depositAppliedCents: number;
  balanceAtIssueCents: number;
}
export interface InvoiceStoredDocument {
  mediaType: 'text/html; charset=utf-8';
  bytesBase64: string;
  byteLength: number;
  sha256: string;
  payloadJson: string;
  payloadHash: string;
}
export interface InvoiceVersion extends InvoiceStoredDocument {
  id: string;
  documentId: string;
  revision: number;
  previousVersionId: string | null;
  payload: InvoiceVersionPayload;
  createdAt: string;
}
export interface InvoiceIssue {
  id: string;
  documentId: string;
  versionId: string;
  documentHash: string;
  issuedOn: string;
  evidenceReference: string;
  createdAt: string;
}
export interface InvoiceReplacement {
  id: string;
  creditVersionIds: string[];
  invoiceVersionIds: string[];
  retiredBySource: { sourceId: string; amountCents: number }[];
  reference: string;
  createdAt: string;
}
export interface InvoiceView {
  id: string;
  number: string;
  kind: InvoiceDocumentKind;
  customerId: string;
  currency: 'USD';
  state: InvoiceDocumentState;
  currentVersionId: string;
  versions: InvoiceVersion[];
  issue: InvoiceIssue | null;
  history: { kind: 'prepared' | 'revised' | 'cancelled' | 'issued'; versionId: string; reference: string; createdAt: string }[];
}
export interface InvoiceState {
  sources: InvoiceSource[];
  depositBudgets: InvoiceSourceDepositBudget[];
  sourceReviews: InvoiceSourceReview[];
  documents: InvoiceView[];
  replacements: InvoiceReplacement[];
  sourceStatus: { sourceId: string; eligible: boolean; hold: string | null; stateHash: string; refundStateHash: string; reviewFresh: boolean; activeIssuedGrossCents: number; reservedGrossCents: number; retiredGrossCents: number; availableGrossCents: number }[];
  /** Pure document/source facts, independent of current funds review. */
  factsHash: string;
  stateHash: string;
}
export interface InvoiceSourceCandidate {
  kind: 'job' | 'extra'; draftId: string; title: string; projectId: string; projectLabel: string;
  customerId: string | null; customerLabel: string | null; grossCents: number; currency: 'USD';
  requiresLegacyBinding: boolean; eligible: boolean; hold: string | null; adoptedSourceId: string | null;
}
export interface InvoiceCandidates {
  items: InvoiceSourceCandidate[];
  customers: { id: string; name: string }[];
  stateHash: string;
}
export interface InvoiceIssuePreview {
  version: InvoiceVersion;
  stateHash: string;
  eligible: boolean;
  holds: string[];
  beforeTargets: IssuedFundsTarget[];
  fundsStateHash: string;
}

/** Monetary obligation after issued credit/debit documents, BEFORE every funds allocation. */
export interface IssuedFundsTarget {
  versionId: string;
  invoiceId: string;
  customerId: string;
  currency: 'USD';
  documentHash: string;
  obligationGrossCentsBeforeFunds: number;
  projectPortions: { sourceId: string; projectId: string; activeGrossCents: number }[];
  eligible: boolean;
  hold: string | null;
  stateHash: string;
}
export interface InvoiceDepositFundsTarget {
  portionId: string;
  invoiceVersionId: string;
  depositId: string;
  originalDepositAllocationId: string;
  projectId: string;
  amountCents: number;
  stateHash: string;
}
export interface InvoiceFundsAdjustmentPlan {
  reversals: { allocationId: string; amountCents: number; evidenceReference: string }[];
  allocations: {
    invoiceVersionId: string;
    projectId: string;
    receiptId?: string;
    depositId?: string;
    depositPortionId?: string;
    amountCents: number;
    evidenceReference: string;
  }[];
}
export interface InvoiceFundsChange {
  operationId: string;
  kind: 'issue' | 'credit' | 'replacement' | 'debit-reversal';
  expectedFundsStateHash: string;
  beforeTargets: IssuedFundsTarget[];
  afterTargets: IssuedFundsTarget[];
  beforeDepositPortions: InvoiceDepositFundsTarget[];
  afterDepositPortions: InvoiceDepositFundsTarget[];
  plan: InvoiceFundsAdjustmentPlan;
}
export interface InvoiceFundsPort {
  /** Full actual cash/correction/allocation history; excludes native target state and registry-adoption noise. */
  reviewStateHashInTransaction(tx: Sql, tenant: string): Promise<string>;
  /** Effective current original-deposit funds, including explicit corrections/refunds. */
  depositStateInTransaction(tx: Sql, tenant: string): Promise<{
    depositId: string; projectId: string; customerId: string; currency: 'USD'; netCents: number; stateHash: string;
  }[]>;
  /** Validates and appends allocation facts in this transaction, or throws and rolls back the whole change. */
  commitInvoiceChange(tx: Sql, tenant: string, change: InvoiceFundsChange): Promise<void>;
}
export interface InvoiceIssueInput {
  versionId: string;
  evidenceReference: string;
  confirmed: true;
  expectedFundsStateHash: string;
  fundsPlan: InvoiceFundsAdjustmentPlan;
}
export interface PrepareReplacementInput {
  credits: Omit<PrepareCreditInput, 'credits'> & { credits: Omit<InvoiceCreditInput, 'disposition'>[] };
  invoices: PrepareInvoiceInput[];
  reference: string;
}
export interface CommitInvoiceReplacementInput {
  replacementId: string; evidenceReference: string; confirmed: true; expectedFundsStateHash: string; fundsPlan: InvoiceFundsAdjustmentPlan;
}
export interface NativeInvoicesTool {
  read(): Promise<InvoiceState>;
  candidates(): Promise<InvoiceCandidates>;
  adoptSource(input: InvoiceSourceInput, requestId: string, expectedStateHash: string): Promise<string>;
  reviewSource(sourceId: string, reference: string, requestId: string, expectedStateHash: string): Promise<string>;
  prepareInvoice(input: PrepareInvoiceInput, requestId: string, expectedStateHash: string): Promise<string>;
  revisePreparedInvoice(documentId: string, input: PrepareInvoiceInput | PrepareCreditInput | PrepareDebitInput, requestId: string, expectedStateHash: string): Promise<string>;
  prepareCredit(input: PrepareCreditInput, requestId: string, expectedStateHash: string): Promise<string>;
  prepareDebitReversal(input: PrepareDebitInput, requestId: string, expectedStateHash: string): Promise<string>;
  prepareReplacement(input: PrepareReplacementInput, requestId: string, expectedStateHash: string): Promise<string>;
  previewIssue(versionId: string): Promise<InvoiceIssuePreview>;
  issue(input: InvoiceIssueInput, requestId: string, expectedStateHash: string): Promise<string>;
  commitReplacement(input: CommitInvoiceReplacementInput, requestId: string, expectedStateHash: string): Promise<string>;
  cancelPrepared(documentId: string, reference: string, requestId: string, expectedStateHash: string): Promise<string>;
}
