import type { LocalStore } from './store-plan';
import { lockFinancialBusinessContextInTransaction } from './financial-locks';
import type { WriteAuthorizer } from './local-writer';
import { createJobsTool } from './jobs-tool';
import { createExtrasTool } from './extras-tool';
import { readDepositAllocations } from './job-deposits';
import { extrasHash } from './extras-rules';
import { centsToMajor, majorToCents, moneyEvidenceKey } from './money';
import { readEffectiveFinancialFactsInTransaction } from './funds-references';
import { buildInvoiceDocument, canonicalInvoiceJson, invoiceHash, verifyInvoiceDocument } from './native-invoice-documents';
import type {
  InvoiceCreditPortion, InvoiceDebitPortion, InvoiceDepositPortion, InvoiceDepositRelease, InvoiceDocumentKind, InvoiceFundsAdjustmentPlan,
  InvoiceFundsPort, InvoiceHeaderInput, InvoiceIssue, InvoiceIssueInput, InvoiceItem, InvoicePartySnapshot,
  InvoiceReplacement, InvoiceSource, InvoiceSourceDepositBudget, InvoiceSourceInput,
  InvoiceSourceReview, InvoiceState, InvoiceVersion, InvoiceVersionPayload, InvoiceView, IssuedFundsTarget,
  InvoiceDepositFundsTarget, PrepareCreditInput, PrepareDebitInput, PrepareInvoiceInput, PrepareReplacementInput, NativeInvoicesTool, InvoiceIssuePreview, InvoiceCandidates, CommitInvoiceReplacementInput, Sql,
} from './native-invoice-contract';

type Row = Record<string, unknown> & { id: string };
type Origin = Pick<InvoiceSource, 'kind' | 'draftId' | 'projectId' | 'title' | 'scope' | 'grossCents' | 'evidence'> & { customerId: string | null };
const id = () => globalThis.crypto.randomUUID();
const HASH = /^[a-f0-9]{64}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
// Only the trusted in-flight operation may temporarily lack its final append-only receipt.
const admittedInvoiceWrites = new WeakSet<object>();
function need(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
const text = (value: unknown, max = 500, blank = false): string => {
  need(typeof value === 'string' && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\r\n\t]/g, '')), 'An invoice value or evidence reference is invalid.');
  const result = value.trim().normalize('NFKC');
  need(result.length <= max && (blank || result.length > 0), 'An invoice value or evidence reference is required.');
  return result;
};
const originalText = (value: unknown, max = 20000): string => {
  need(typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\r\n\t]/g, '')), 'The original invoice source text is invalid or exceeds the supported snapshot size.');
  return value;
};
const identity = (value: unknown): string => { const result = text(value, 36); need(UUID.test(result), 'A valid invoice record identity is required.'); return result; };
const cents = (value: unknown, positive = false): number => { need(typeof value === 'number' && Number.isSafeInteger(value) && value >= (positive ? 1 : 0), 'Invoice money must be exact nonnegative integer USD cents.'); return value; };
const sum = (values: readonly number[]): number => {
  const total = values.reduce((prior, value) => prior + BigInt(value), 0n), result = Number(total);
  need(Number.isSafeInteger(result), 'Invoice money exceeds supported precision.');
  return result;
};
const partition = (value: { grossCents: number; netCents: number; taxCents: number; taxReference: string }) => {
  cents(value.grossCents, true); cents(value.netCents); cents(value.taxCents);
  need(sum([value.netCents, value.taxCents]) === value.grossCents, 'Owner-declared net and tax must partition the accepted gross.');
  text(value.taxReference, 500);
};
const date = (value: unknown): string => {
  need(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value, 'An invoice date is invalid.');
  return value;
};
const stamp = (value: unknown): string => { const result = (value instanceof Date ? value : new Date(String(value))).toISOString(); need(result.length === 24, 'An invoice timestamp is invalid.'); return result; };
const json = <T>(value: unknown): T => { need(typeof value === 'string', 'A saved invoice snapshot is missing.'); return JSON.parse(value) as T; };
const eq = (a: unknown, b: unknown) => canonicalInvoiceJson(a) === canonicalInvoiceJson(b);
const unique = (values: string[], message: string) => need(new Set(values).size === values.length, message);
const list = <T>(value: T[], max = 100): T[] => { need(Array.isArray(value) && value.length <= max, 'The invoice contains too many portions.'); return value; };
const number = (value: unknown): string => {
  const result = text(value, 80);
  need(/^[A-Za-z0-9][A-Za-z0-9 ./_-]{0,79}$/.test(result), 'Use a bounded invoice number with letters, numbers, spaces, dots, slashes, underscores or hyphens.');
  return result;
};
const party = (value: InvoicePartySnapshot): InvoicePartySnapshot => {
  need(value && typeof value === 'object' && Array.isArray(value.addressLines) && value.addressLines.length <= 8, 'An invoice party snapshot is invalid.');
  const email = text(value.email, 254, true);
  need(!email || /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email), 'A supplied invoice email address is invalid; leave it blank when not supplied.');
  return { name: text(value.name, 200), addressLines: value.addressLines.map((line) => text(line, 200)), email, reference: text(value.reference, 500) };
};
const header = (value: InvoiceHeaderInput): InvoiceHeaderInput => ({ number: number(value.number), customerId: identity(value.customerId), seller: party(value.seller), customer: party(value.customer), issuedOn: date(value.issuedOn), dueOn: date(value.dueOn), terms: text(value.terms, 2000), note: text(value.note, 2000, true) });
const itemAmounts = (value: { grossCents: number; netCents: number; taxCents: number }) => [value.grossCents, value.netCents, value.taxCents];

async function origin(tx: Sql, tenant: string, kind: 'job' | 'extra', draftId: string, capturedProject?: string): Promise<Origin> {
  if (kind === 'job') {
    const [r] = await tx.query<Row>(`SELECT d.*, q.client_id, q.bid_id, q.title AS quote_title, q.scope, q.amount AS quote_amount, q.currency AS quote_currency,
      q.work_fingerprint AS quote_fingerprint, q.project_id AS quote_project, a.quote_version_id AS accepted_quote, a.accepted,
      a.evidence_reference AS acceptance_reference, c.project_id AS completed_project, c.quote_version_id AS completed_quote,
      c.evidence_reference AS completion_reference, p.project_id AS pay_project, p.work_completed_amount AS pay_work, p.amount_due AS pay_due, p.currency AS pay_currency, p.stored_materials_amount AS pay_stored, p.retainage_amount AS pay_retainage,
      v.source_hash, v.contract_source
      FROM job_invoice_drafts d JOIN job_quote_versions q ON q.id=d.quote_version_id AND q.organization_id=d.organization_id
      JOIN job_customer_acceptances a ON a.id=d.acceptance_id AND a.organization_id=d.organization_id
      JOIN job_completions c ON c.id=d.completion_id AND c.organization_id=d.organization_id
      JOIN pay_applications p ON p.id=d.pay_application_id AND p.organization_id=d.organization_id
      JOIN living_tool_versions v ON v.id=d.rule_version_id AND v.organization_id=d.organization_id WHERE d.id=$1 AND d.organization_id=$2`, [draftId, tenant]);
    need(r, 'The original Jobs draft is unavailable in this business.');
    const gross = cents(majorToCents(r.amount), true), applied = cents(majorToCents(r.deposit_applied));
    const workHash = await extrasHash(JSON.stringify([r.project_id, r.client_id, r.bid_id, r.quote_title, r.scope, moneyEvidenceKey(r.quote_amount), r.quote_currency]));
    need(r.project_id === r.quote_project && r.project_id === r.completed_project && r.project_id === r.pay_project && r.accepted_quote === r.quote_version_id && r.completed_quote === r.quote_version_id && r.accepted === true && r.title === r.quote_title && gross === majorToCents(r.quote_amount) && applied <= gross && r.currency === 'USD' && r.quote_currency === 'USD' && r.pay_currency === 'USD' && majorToCents(r.pay_work) === gross && majorToCents(r.pay_due) === gross - applied && majorToCents(r.pay_stored) === 0 && majorToCents(r.pay_retainage) === 0 && r.work_fingerprint === workHash && r.quote_fingerprint === workHash && await extrasHash(String(r.contract_source)) === r.source_hash, 'The original Jobs draft, quote, evidence or PayApplication changed.');
    const allocations = (await readDepositAllocations(tx, tenant)).filter((allocation) => allocation.draftId === draftId);
    need(sum(allocations.map((allocation) => allocation.amountCents)) === applied && allocations.every((allocation) => allocation.projectId === r.project_id && allocation.customerId === r.client_id), 'The original draft deposit evidence is inconsistent.');
    return { kind, draftId, projectId: String(r.project_id), customerId: String(r.client_id), title: originalText(r.title), scope: originalText(r.scope), grossCents: gross,
      evidence: { draftId, sourceAllocationId: null, quoteVersionId: String(r.quote_version_id), acceptanceId: String(r.acceptance_id), acceptanceReference: originalText(r.acceptance_reference), completionId: String(r.completion_id), completionReference: originalText(r.completion_reference), ruleVersionId: String(r.rule_version_id), ruleHash: String(r.source_hash), workFingerprint: workHash, payApplicationId: String(r.pay_application_id), payApplicationWorkCents: gross, payApplicationDueCents: gross - applied } };
  }
  const [r] = await tx.query<Row>(`SELECT d.*, a.id AS allocation_id, a.change_order_id AS allocation_extra, a.acceptance_id,
    e.change_order_id AS accepted_extra, e.accepted, e.accepted_amount, e.work_fingerprint AS acceptance_fingerprint, e.evidence_reference AS acceptance_reference,
    c.project_id AS current_project, v.source_hash, v.contract_source FROM extra_invoice_drafts d
    JOIN extra_draft_allocations a ON a.draft_id=d.id AND a.organization_id=d.organization_id
    JOIN extra_customer_acceptances e ON e.id=a.acceptance_id AND e.organization_id=d.organization_id
    JOIN change_orders c ON c.id=d.change_order_id AND c.organization_id=d.organization_id
    JOIN living_tool_versions v ON v.id=d.rule_version_id AND v.organization_id=d.organization_id WHERE d.id=$1 AND d.organization_id=$2`, [draftId, tenant]);
  need(r, 'The original Extras draft and acceptance are unavailable in this business.');
  const projectId = capturedProject ?? String(r.current_project), gross = cents(majorToCents(r.amount), true);
  const workHash = await extrasHash(JSON.stringify([r.change_order_id, projectId, r.title, moneyEvidenceKey(r.amount), r.currency]));
  need(r.change_order_id === r.allocation_extra && r.change_order_id === r.accepted_extra && r.accepted === true && gross === majorToCents(r.accepted_amount) && r.currency === 'USD' && r.work_fingerprint === workHash && r.acceptance_fingerprint === workHash && await extrasHash(String(r.contract_source)) === r.source_hash, 'The original Extras reservation and acceptance do not identify the same work.');
  return { kind, draftId, projectId, customerId: null, title: originalText(r.title), scope: originalText(r.title), grossCents: gross,
    evidence: { draftId, sourceAllocationId: String(r.allocation_id), quoteVersionId: null, acceptanceId: String(r.acceptance_id), acceptanceReference: originalText(r.acceptance_reference), completionId: null, completionReference: '', ruleVersionId: String(r.rule_version_id), ruleHash: String(r.source_hash), workFingerprint: workHash, payApplicationId: null, payApplicationWorkCents: null, payApplicationDueCents: null } };
}

function validatePayload(p: InvoiceVersionPayload, sources: InvoiceSource[], budgets: InvoiceSourceDepositBudget[]) {
  need(p.schemaVersion === 1 && p.rendererVersion === 1 && p.currency === 'USD' && ['invoice', 'credit_note', 'debit_note'].includes(p.kind), 'A saved invoice payload kind or encoding is invalid.');
  identity(p.documentId); identity(p.versionId); header(p); stamp(p.preparedAt);
  need(Number.isSafeInteger(p.revision) && p.revision > 0, 'A saved invoice revision is invalid.');
  list(p.items); list(p.deposits); list(p.depositReleases); list(p.credits); list(p.debits);
  unique([...p.items, ...p.deposits, ...p.depositReleases, ...p.credits, ...p.debits].map((part) => identity(part.id)), 'Invoice portions repeat an identity.');
  for (const item of p.items) {
    partition(item); text(item.description, 2000);
    const source = sources.find((candidate) => candidate.id === item.sourceId);
    need(source && source.customerId === p.customerId && source.projectId === item.projectId && source.sourceHash === item.sourceHash, 'An invoice item has unresolved source or customer identity.');
  }
  for (const portion of p.deposits) {
    cents(portion.amountCents, true);
    text(portion.receiptLabel, 500);
    const budget = budgets.find((candidate) => candidate.id === portion.budgetId);
    need(budget && portion.invoiceVersionId === p.versionId && portion.originalDepositAllocationId === budget.originalDepositAllocationId && portion.depositId === budget.depositId && portion.projectId === budget.projectId && budget.customerId === p.customerId && p.items.some((item) => item.projectId === portion.projectId), 'An invoice deposit portion lost its original project or receipt identity.');
  }
  for (const portion of [...p.credits, ...p.debits]) { identity(portion.id); partition(portion); text(portion.description, 6000); }
  const moneyParts = p.kind === 'invoice' ? p.items : p.kind === 'credit_note' ? p.credits : p.debits;
  need(moneyParts.length > 0 && (p.kind === 'invoice' ? p.credits.length === 0 && p.debits.length === 0 && p.depositReleases.length === 0 : p.items.length === 0 && p.deposits.length === 0 && (p.kind === 'credit_note' ? p.debits.length === 0 : p.credits.length === 0 && p.depositReleases.length === 0)), 'An invoice document mixes incompatible monetary portions.');
  need(p.grossCents === sum(moneyParts.map((part) => part.grossCents)) && p.netCents === sum(moneyParts.map((part) => part.netCents)) && p.taxCents === sum(moneyParts.map((part) => part.taxCents)) && p.depositAppliedCents === sum(p.deposits.map((part) => part.amountCents)) && p.balanceAtIssueCents === p.grossCents - p.depositAppliedCents && p.balanceAtIssueCents >= 0, 'Invoice totals do not match their exact portions.');
  for (const projectId of new Set(p.deposits.map((part) => part.projectId))) need(sum(p.deposits.filter((part) => part.projectId === projectId).map((part) => part.amountCents)) <= sum(p.items.filter((item) => item.projectId === projectId).map((item) => item.grossCents)), 'A deposit exceeds its original project portion.');
}

function activeVersions(state: InvoiceState): InvoiceVersion[] {
  return state.documents.filter((document) => document.state !== 'cancelled').map((document) => document.versions.find((version) => version.id === (document.issue?.versionId ?? document.currentVersionId))!);
}
function issuedVersions(state: InvoiceState): InvoiceVersion[] { return state.documents.filter((document) => document.issue).map((document) => document.versions.find((version) => version.id === document.issue!.versionId)!); }
function validateCoverage(state: InvoiceState) {
  const issued = issuedVersions(state), active = activeVersions(state), issuedIds = new Set(issued.map((version) => version.id));
  const history = state.documents.flatMap((document) => document.versions);
  const items = issued.flatMap((version) => version.payload.items.map((item) => ({ version, item })));
  const issuedDebits = issued.flatMap((version) => version.payload.debits);
  const allCredits = active.flatMap((version) => version.payload.credits), allDebits = active.flatMap((version) => version.payload.debits);
  const issuedCredits = issued.flatMap((version) => version.payload.credits);
  for (const version of history) {
    if (version.payload.replacementId !== null) need(state.replacements.some((replacement) => replacement.id === version.payload.replacementId && [...replacement.creditVersionIds, ...replacement.invoiceVersionIds].includes(version.id)), 'A document has an unresolved replacement bundle.');
    for (const credit of version.payload.credits) {
      const target = items.find((candidate) => candidate.version.id === credit.targetVersionId && candidate.item.id === credit.targetItemId);
      need(target && target.version.payload.customerId === version.payload.customerId && credit.sourceId === target.item.sourceId && credit.projectId === target.item.projectId && ['permanent-relief', 'replacement'].includes(credit.disposition) && (credit.disposition !== 'replacement' || version.payload.replacementId !== null), 'Historical credit identity or disposition is invalid.');
    }
    for (const debit of version.payload.debits) {
      const credit = issuedCredits.find((candidate) => candidate.id === debit.creditPortionId);
      need(credit?.disposition === 'permanent-relief' && debit.sourceId === credit.sourceId && debit.projectId === credit.projectId && debit.targetVersionId === credit.targetVersionId, 'Historical debit-reversal identity is invalid.');
    }
  }
  const issuedDeposits = issued.flatMap((version) => version.payload.deposits), activeReleases = active.flatMap((version) => version.payload.depositReleases);
  for (const release of activeReleases) {
    cents(release.amountCents, true);
    const portion = issuedDeposits.find((candidate) => candidate.id === release.depositPortionId);
    const owner = active.find((version) => version.payload.depositReleases.includes(release))!;
    const target = portion ? issued.find((version) => version.id === portion.invoiceVersionId) : null;
    need(portion && target && owner.payload.kind === 'credit_note' && owner.payload.customerId === target.payload.customerId && owner.payload.credits.some((credit) => credit.targetVersionId === target.id && credit.projectId === portion.projectId), 'A deposit release does not belong to the credited original invoice/project.');
  }
  for (const portion of issuedDeposits) need(sum(activeReleases.filter((release) => release.depositPortionId === portion.id).map((release) => release.amountCents)) <= portion.amountCents, 'Deposit releases exceed their original printed portion.');
  for (const version of active) for (const projectId of new Set(version.payload.depositReleases.map((release) => issuedDeposits.find((portion) => portion.id === release.depositPortionId)!.projectId))) {
    const releases = version.payload.depositReleases.filter((release) => issuedDeposits.find((portion) => portion.id === release.depositPortionId)!.projectId === projectId);
    need(sum(releases.map((release) => release.amountCents)) <= sum(version.payload.credits.filter((credit) => credit.projectId === projectId).map((credit) => credit.grossCents)), 'A deposit release exceeds its credited project amount.');
  }
  for (const credit of allCredits) {
    const target = items.find((candidate) => candidate.version.id === credit.targetVersionId && candidate.item.id === credit.targetItemId);
    need(target && credit.sourceId === target.item.sourceId && credit.projectId === target.item.projectId && ['permanent-relief', 'replacement'].includes(credit.disposition), 'A credit does not identify an issued original invoice item.');
    const ownerVersion = active.find((version) => version.payload.credits.includes(credit))!;
    need(ownerVersion.payload.customerId === target.version.payload.customerId && (credit.disposition !== 'replacement' || ownerVersion.payload.replacementId !== null), 'A credit has a foreign customer or unbound replacement.');
  }
  for (const { version, item } of items) {
    const credits = allCredits.filter((credit) => credit.targetVersionId === version.id && credit.targetItemId === item.id);
    const reversals = issuedDebits.filter((debit) => credits.some((credit) => credit.id === debit.creditPortionId));
    for (let component = 0; component < 3; component++) need(sum(credits.map((credit) => itemAmounts(credit)[component]!)) <= sum([itemAmounts(item)[component]!, ...reversals.map((debit) => itemAmounts(debit)[component]!)]), 'Credits exceed the original issued item or its remaining tax components.');
  }
  for (const debit of allDebits) {
    const credit = issuedCredits.find((candidate) => candidate.id === debit.creditPortionId);
    need(credit && credit.disposition === 'permanent-relief' && debit.sourceId === credit.sourceId && debit.projectId === credit.projectId && debit.targetVersionId === credit.targetVersionId, 'A debit reversal does not identify an issued permanent credit.');
    const owner = active.find((version) => version.payload.debits.includes(debit))!, creditVersion = issued.find((version) => version.payload.credits.includes(credit))!;
    need(owner.payload.customerId === creditVersion.payload.customerId, 'A debit reversal belongs to another customer.');
  }
  for (const credit of issuedCredits) {
    const reversed = allDebits.filter((debit) => debit.creditPortionId === credit.id);
    for (let component = 0; component < 3; component++) need(sum(reversed.map((debit) => itemAmounts(debit)[component]!)) <= itemAmounts(credit)[component]!, 'Debit reversals exceed the original credit or tax components.');
  }
  for (const replacement of state.replacements) {
    const members = [...replacement.creditVersionIds, ...replacement.invoiceVersionIds];
    need(replacement.creditVersionIds.length === 1 && replacement.invoiceVersionIds.length > 0, 'A replacement bundle has invalid members.');
    unique(members, 'A replacement bundle repeats a version.');
    const versions = members.map((member) => state.documents.flatMap((document) => document.versions).find((version) => version.id === member));
    need(versions.every((version) => version?.payload.replacementId === replacement.id), 'A replacement bundle lost its exact versions.');
    need(versions[0]!.payload.kind === 'credit_note' && versions.slice(1).every((version) => version!.payload.kind === 'invoice'), 'A replacement bundle mixes incompatible document kinds.');
    need(new Set(versions.map((version) => state.documents.find((document) => document.id === version!.documentId)!.state)).size === 1, 'A replacement bundle has inconsistent prepared, issued or cancelled members.');
    const issuedCount = members.filter((member) => issuedIds.has(member)).length;
    need(issuedCount === 0 || issuedCount === members.length, 'A replacement bundle was only partly issued.');
    need(new Set(versions.map((version) => version!.payload.customerId)).size === 1, 'A replacement bundle crosses customer identity.');
    const creditParts = versions[0]!.payload.credits;
    need(creditParts.every((part) => part.disposition === 'replacement'), 'A replacement bundle contains an unrelated credit.');
    const expectedRetired = state.sources.map((source) => ({ sourceId: source.id, amountCents: Math.max(0, sum(creditParts.filter((part) => part.sourceId === source.id).map((part) => part.grossCents)) - sum(versions.slice(1).flatMap((version) => version!.payload.items).filter((part) => part.sourceId === source.id).map((part) => part.grossCents))) })).filter((part) => part.amountCents > 0);
    need(eq(expectedRetired.sort((a, b) => a.sourceId.localeCompare(b.sourceId)), [...replacement.retiredBySource].sort((a, b) => a.sourceId.localeCompare(b.sourceId))), 'A replacement bundle lost its permanently retired remainder.');
  }
  for (const source of state.sources) {
    const issuedGross = sum(issued.flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id).map((part) => part.grossCents));
    const replacementCredits = sum(issuedCredits.filter((part) => part.sourceId === source.id && part.disposition === 'replacement').map((part) => part.grossCents));
    const retiredRemainders = sum(state.replacements.filter((replacement) => replacement.creditVersionIds.every((member) => issuedIds.has(member))).flatMap((replacement) => replacement.retiredBySource).filter((part) => part.sourceId === source.id).map((part) => part.amountCents));
    const prepared = active.filter((version) => !issuedIds.has(version.id) && version.payload.replacementId === null).flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id);
    const replacementReservations = state.replacements.filter((replacement) => !replacement.creditVersionIds.some((member) => issuedIds.has(member))).map((replacement) => {
      const members = active.filter((version) => version.payload.replacementId === replacement.id);
      return Math.max(0, sum(members.flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id).map((part) => part.grossCents)) - sum(members.flatMap((version) => version.payload.credits).filter((part) => part.sourceId === source.id).map((part) => part.grossCents)));
    });
    need(sum([issuedGross, -replacementCredits, retiredRemainders, ...prepared.map((part) => part.grossCents), ...replacementReservations]) <= source.grossCents, 'Invoice claims, reservations and retired work exceed the original eligible source.');
  }
  for (const budget of state.depositBudgets) {
    const issuedPortions = issuedDeposits.filter((part) => part.budgetId === budget.id);
    const released = issued.flatMap((version) => version.payload.depositReleases).filter((release) => issuedPortions.some((portion) => portion.id === release.depositPortionId));
    const prepared = active.filter((version) => !issuedIds.has(version.id) && version.payload.replacementId === null).flatMap((version) => version.payload.deposits).filter((portion) => portion.budgetId === budget.id);
    const replacementReservations = state.replacements.filter((replacement) => !replacement.creditVersionIds.some((member) => issuedIds.has(member))).map((replacement) => {
      const members = active.filter((version) => version.payload.replacementId === replacement.id);
      return Math.max(0, sum(members.flatMap((version) => version.payload.deposits).filter((portion) => portion.budgetId === budget.id).map((portion) => portion.amountCents)) - sum(members.flatMap((version) => version.payload.depositReleases).filter((release) => issuedPortions.some((portion) => portion.id === release.depositPortionId)).map((release) => release.amountCents)));
    });
    need(sum([...issuedPortions.map((part) => part.amountCents), ...released.map((part) => -part.amountCents), ...prepared.map((part) => part.amountCents), ...replacementReservations]) <= budget.originalAmountCents, 'Invoice deposit declarations exceed the original historical deposit budget.');
  }
}

async function load(tx: Sql, tenant: string): Promise<InvoiceState> {
  const rows = await Promise.all(['invoice_sources', 'invoice_source_bindings', 'invoice_source_deposit_budgets', 'invoice_source_reviews', 'invoice_documents', 'invoice_versions', 'invoice_items', 'invoice_deposit_portions', 'invoice_credit_portions', 'invoice_debit_portions', 'invoice_issues', 'invoice_replacements', 'invoice_lifecycle_events', 'invoice_deposit_releases'].map((table) => tx.query<Row>(`SELECT * FROM ${table} WHERE organization_id=$1 ORDER BY id`, [tenant])));
  need(rows.every((group) => group.length <= 5000), 'The invoice workspace exceeds its supported record bound.');
  const [sourceRows, bindings, budgetRows, reviews, documentRows, versionRows, itemRows, depositRows, creditRows, debitRows, issueRows, replacementRows, events, releaseRows] = rows as [Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[], Row[]];
  const sources: InvoiceSource[] = [];
  for (const row of sourceRows) {
    const source = json<InvoiceSource>(row.snapshot_json);
    need(source && ['job', 'extra'].includes(source.kind) && source.id === row.id && source.sourceKey === row.source_key && source.sourceKey === `${source.kind}:${source.draftId}` && source.kind === row.source_kind && source.draftId === row.source_draft_id && source.projectId === row.project_id && source.customerId === row.client_id && source.currency === 'USD' && row.currency === 'USD' && source.grossCents === majorToCents(row.amount) && source.sourceHash === row.snapshot_hash && HASH.test(source.sourceHash) && await invoiceHash(canonicalInvoiceJson({ ...source, sourceHash: '' })) === source.sourceHash, 'A saved invoice source snapshot is inconsistent.');
    identity(source.id); identity(source.projectId); identity(source.customerId); cents(source.grossCents, true); stamp(source.createdAt);
    const original = await origin(tx, tenant, source.kind, source.draftId, source.projectId);
    need(source.title === original.title && source.scope === original.scope && source.grossCents === original.grossCents && source.projectId === original.projectId && (source.kind === 'extra' || source.customerId === original.customerId), 'A saved invoice source no longer matches its original reservation.');
    const evidence = source.kind === 'extra' ? { ...original.evidence, completionReference: source.evidence.completionReference } : original.evidence;
    need(eq(source.evidence, evidence), 'A saved invoice source changed its original acceptance or completion evidence.');
    const bound = bindings.filter((binding) => binding.invoice_source_id === source.id);
    need(bound.length === 1 && bound[0]!.binding_basis === source.customerBindingBasis && bound[0]!.customer_reference === source.customerBindingReference && bound[0]!.completion_reference === source.evidence.completionReference && bound[0]!.adoption_reference === source.adoptionReference && (source.kind === 'job' ? source.customerBindingBasis === 'original-quote' : source.customerBindingBasis === 'owner-evidenced-legacy'), 'A saved source has no coherent owner/customer/completion binding.');
    originalText(source.customerBindingReference); text(source.adoptionReference); originalText(source.evidence.completionReference);
    sources.push(source);
  }
  need(bindings.length === sources.length, 'A source binding has an unresolved reservation.');
  const originalAllocations = budgetRows.length ? await readDepositAllocations(tx, tenant) : [];
  const depositBudgets: InvoiceSourceDepositBudget[] = budgetRows.map((row) => {
    const source = sources.find((candidate) => candidate.id === row.invoice_source_id), original = originalAllocations.find((allocation) => allocation.id === row.original_deposit_allocation_id);
    need(source?.kind === 'job' && original && original.draftId === source.draftId && original.receiptId === row.deposit_id && original.projectId === row.project_id && original.customerId === row.client_id && original.amountCents === majorToCents(row.original_amount) && source.projectId === row.project_id && source.customerId === row.client_id, 'A source deposit budget lost its original receipt/allocation identity.');
    return { id: row.id, sourceId: source.id, originalDepositAllocationId: original.id, depositId: original.receiptId, projectId: original.projectId, customerId: original.customerId, originalAmountCents: original.amountCents };
  });
  unique(depositBudgets.map((budget) => budget.originalDepositAllocationId), 'A historical deposit allocation was adopted twice.');
  for (const source of sources.filter((candidate) => candidate.kind === 'job')) need(sum(depositBudgets.filter((budget) => budget.sourceId === source.id).map((budget) => budget.originalAmountCents)) === source.grossCents - source.evidence.payApplicationDueCents!, 'A source deposit budget omits its historical draft funds.');
  const versions: InvoiceVersion[] = [];
  for (const row of versionRows) {
    const stored = { mediaType: String(row.media_type) as InvoiceVersion['mediaType'], bytesBase64: String(row.document_bytes_base64), byteLength: Number(row.document_byte_length), sha256: String(row.document_sha256), payloadJson: String(row.payload_json), payloadHash: String(row.payload_hash) };
    const payload = await verifyInvoiceDocument(stored);
    validatePayload(payload, sources, depositBudgets);
    need(payload.versionId === row.id && payload.documentId === row.invoice_document_id && payload.revision === row.revision && row.version_key === `${payload.documentId}:${payload.revision}` && payload.preparedAt === stamp(row.created_at), 'A saved invoice version header changed.');
    const normalizedItems = itemRows.filter((part) => part.invoice_version_id === row.id).map((part): InvoiceItem => ({ id: part.id, sourceId: String(part.invoice_source_id), projectId: String(part.project_id), sourceHash: String(part.source_hash), description: String(part.description), grossCents: majorToCents(part.gross_amount), netCents: majorToCents(part.net_amount), taxCents: majorToCents(part.tax_amount), taxReference: String(part.tax_reference) }));
    const normalizedDeposits = depositRows.filter((part) => part.invoice_version_id === row.id).map((part): InvoiceDepositPortion => ({ id: part.id, invoiceVersionId: row.id, budgetId: String(part.source_deposit_budget_id), originalDepositAllocationId: String(part.original_deposit_allocation_id), depositId: String(part.deposit_id), projectId: String(part.project_id), receiptLabel: String(part.receipt_label), amountCents: majorToCents(part.amount) }));
    const normalizedReleases = releaseRows.filter((part) => part.invoice_version_id === row.id).map((part): InvoiceDepositRelease => ({ id: part.id, depositPortionId: String(part.deposit_portion_id), amountCents: majorToCents(part.amount) }));
    const normalizedCredits = creditRows.filter((part) => part.invoice_version_id === row.id).map((part): InvoiceCreditPortion => ({ id: part.id, sourceId: String(part.invoice_source_id), projectId: String(part.project_id), targetVersionId: String(part.target_version_id), targetItemId: String(part.target_item_id), description: String(part.description), disposition: String(part.disposition) as InvoiceCreditPortion['disposition'], grossCents: majorToCents(part.gross_amount), netCents: majorToCents(part.net_amount), taxCents: majorToCents(part.tax_amount), taxReference: String(part.tax_reference) }));
    const normalizedDebits = debitRows.filter((part) => part.invoice_version_id === row.id).map((part): InvoiceDebitPortion => ({ id: part.id, sourceId: String(part.invoice_source_id), projectId: String(part.project_id), targetVersionId: String(part.target_version_id), creditPortionId: String(part.credit_portion_id), description: String(part.description), grossCents: majorToCents(part.gross_amount), netCents: majorToCents(part.net_amount), taxCents: majorToCents(part.tax_amount), taxReference: String(part.tax_reference) }));
    const sorted = <T extends { id: string }>(values: T[]) => [...values].sort((a, b) => a.id.localeCompare(b.id));
    need(eq(sorted(normalizedItems), sorted(payload.items)) && eq(sorted(normalizedDeposits), sorted(payload.deposits)) && eq(sorted(normalizedReleases), sorted(payload.depositReleases)) && eq(sorted(normalizedCredits), sorted(payload.credits)) && eq(sorted(normalizedDebits), sorted(payload.debits)), 'Saved invoice portions do not match the frozen document.');
    versions.push({ ...stored, id: row.id, documentId: payload.documentId, revision: payload.revision, previousVersionId: row.previous_version_id ? String(row.previous_version_id) : null, payload, createdAt: payload.preparedAt });
  }
  const issues: InvoiceIssue[] = issueRows.map((row) => ({ id: row.id, documentId: String(row.invoice_document_id), versionId: String(row.invoice_version_id), documentHash: String(row.document_hash), issuedOn: date(row.issued_on instanceof Date ? row.issued_on.toISOString().slice(0, 10) : row.issued_on), evidenceReference: text(row.evidence_reference), createdAt: stamp(row.created_at) }));
  const documents: InvoiceView[] = documentRows.map((row) => {
    const own = versions.filter((version) => version.documentId === row.id).sort((a, b) => a.revision - b.revision);
    need(own.length > 0 && own.every((version, index) => version.revision === index + 1 && version.previousVersionId === (index ? own[index - 1]!.id : null) && version.payload.number === row.document_number && version.payload.number.toLocaleUpperCase('en-US') === row.number_key && version.payload.customerId === row.client_id && version.payload.kind === row.document_kind && row.currency === 'USD'), 'An invoice number, revision chain or customer changed.');
    const ownIssues = issues.filter((issue) => issue.documentId === row.id);
    need(ownIssues.length <= 1, 'An invoice was issued more than once.');
    const issue = ownIssues[0] ?? null, cancelled = events.some((event) => event.invoice_document_id === row.id && event.event_kind === 'cancelled');
    if (issue) need(!cancelled && issue.versionId === own.at(-1)!.id && issue.documentHash === own.at(-1)!.sha256 && issue.issuedOn === own.at(-1)!.payload.issuedOn, 'An issued invoice was revised, cancelled or changed.');
    const history: InvoiceView['history'] = events.filter((event) => event.invoice_document_id === row.id).map((event) => ({ kind: String(event.event_kind) as InvoiceView['history'][number]['kind'], versionId: String(event.invoice_version_id), reference: text(event.evidence_reference), createdAt: stamp(event.created_at) })).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || own.findIndex((version) => version.id === a.versionId) - own.findIndex((version) => version.id === b.versionId) || (a.kind === 'issued' || a.kind === 'cancelled' ? 1 : 0) - (b.kind === 'issued' || b.kind === 'cancelled' ? 1 : 0));
    return { id: row.id, number: String(row.document_number), kind: String(row.document_kind) as InvoiceDocumentKind, customerId: String(row.client_id), currency: 'USD', state: issue ? 'issued' : cancelled ? 'cancelled' : 'prepared', currentVersionId: own.at(-1)!.id, versions: own, issue, history };
  });
  need(versions.every((version) => documents.some((document) => document.id === version.documentId)) && issues.every((issue) => documents.some((document) => document.id === issue.documentId)), 'An invoice version or issue has an unresolved document.');
  for (const group of [itemRows, depositRows, releaseRows, creditRows, debitRows]) need(group.every((row) => versions.some((version) => version.id === row.invoice_version_id)), 'An invoice portion has no version.');
  for (const event of events) need(documents.some((document) => document.id === event.invoice_document_id && document.versions.some((version) => version.id === event.invoice_version_id)) && ['prepared', 'revised', 'cancelled', 'issued'].includes(String(event.event_kind)), 'An invoice history event is invalid.');
  const sourceReviews: InvoiceSourceReview[] = reviews.map((row) => { need(sources.some((source) => source.id === row.invoice_source_id) && HASH.test(String(row.state_hash)) && HASH.test(String(row.refund_state_hash)), 'An invoice source review is unresolved.'); return { sourceId: String(row.invoice_source_id), stateHash: String(row.state_hash), refundStateHash: String(row.refund_state_hash), reference: text(row.evidence_reference), reviewedAt: stamp(row.reviewed_at) }; }).sort((a, b) => b.reviewedAt.localeCompare(a.reviewedAt));
  const replacements: InvoiceReplacement[] = replacementRows.map((row) => ({ id: row.id, creditVersionIds: json<string[]>(row.credit_version_ids_json), invoiceVersionIds: json<string[]>(row.invoice_version_ids_json), retiredBySource: json<InvoiceReplacement['retiredBySource']>(row.retired_by_source_json), reference: text(row.evidence_reference), createdAt: stamp(row.created_at) }));
  const state: InvoiceState = { sources, depositBudgets, sourceReviews, documents, replacements, sourceStatus: [], factsHash: '', stateHash: '' };
  validateCoverage(state);
  await validateOperationProofs(tx, tenant, state, reviews, events);
  state.factsHash = await invoiceHash(canonicalInvoiceJson(state));
  state.stateHash = state.factsHash;
  return state;
}

function matchesPreparedInput(version: InvoiceVersion, raw: unknown): boolean {
  const input = raw as PrepareInvoiceInput | PrepareCreditInput | PrepareDebitInput, p = version.payload;
  if (!eq(header(input), header(p))) return false;
  if (p.kind === 'invoice') {
    const value = input as PrepareInvoiceInput;
    return eq(list(value.items).map((item) => ({ sourceId: identity(item.sourceId), description: text(item.description, 2000), grossCents: item.grossCents, netCents: item.netCents, taxCents: item.taxCents, taxReference: text(item.taxReference) })), p.items.map(({ id: _id, projectId: _projectId, sourceHash: _sourceHash, ...item }) => item))
      && eq(list(value.deposits).map((portion) => ({ budgetId: identity(portion.budgetId), amountCents: portion.amountCents })), p.deposits.map((portion) => ({ budgetId: portion.budgetId, amountCents: portion.amountCents })));
  }
  if (p.kind === 'credit_note') {
    const value = input as PrepareCreditInput;
    if (p.replacementId === null && !value.credits.every((credit) => credit.disposition === 'permanent-relief')) return false;
    return eq(list(value.credits).map((credit) => ({ targetVersionId: identity(credit.targetVersionId), targetItemId: identity(credit.targetItemId), grossCents: credit.grossCents, netCents: credit.netCents, taxCents: credit.taxCents, taxReference: text(credit.taxReference) })), p.credits.map((credit) => ({ targetVersionId: credit.targetVersionId, targetItemId: credit.targetItemId, grossCents: credit.grossCents, netCents: credit.netCents, taxCents: credit.taxCents, taxReference: credit.taxReference })))
      && eq(list(value.depositReleases).map((release) => ({ depositPortionId: identity(release.depositPortionId), amountCents: release.amountCents })), p.depositReleases.map((release) => ({ depositPortionId: release.depositPortionId, amountCents: release.amountCents })));
  }
  const value = input as PrepareDebitInput;
  return eq(list(value.debits).map((debit) => ({ creditPortionId: identity(debit.creditPortionId), grossCents: debit.grossCents, netCents: debit.netCents, taxCents: debit.taxCents, taxReference: text(debit.taxReference) })), p.debits.map((debit) => ({ creditPortionId: debit.creditPortionId, grossCents: debit.grossCents, netCents: debit.netCents, taxCents: debit.taxCents, taxReference: debit.taxReference })));
}

async function validateOperationProofs(tx: Sql, tenant: string, state: InvoiceState, reviews: Row[], events: Row[]) {
  const receipts = await tx.query<Row>('SELECT * FROM invoice_operation_receipts WHERE organization_id=$1 ORDER BY id', [tenant]);
  const cash = await tx.query<Row>("SELECT * FROM invoice_settlement_operation_receipts WHERE organization_id=$1 AND operation='invoice-change'", [tenant]);
  const matchedCash = new Set<string>();
  const versions = state.documents.flatMap((document) => document.versions), issues = state.documents.flatMap((document) => document.issue ? [document.issue] : []);
  const operations = new Set(['adopt-source', 'review-source', 'prepare-invoice', 'revise-prepared', 'prepare-credit', 'prepare-debit-reversal', 'prepare-replacement', 'issue', 'commit-replacement', 'cancel-prepared']);
  const adopted = new Set<string>(), reviewed = new Set<string>(), prepared = new Set<string>(), issued = new Set<string>(), cancelled = new Set<string>(), preparedReplacements = new Set<string>();
  for (const receipt of receipts) {
    need(operations.has(String(receipt.operation)) && HASH.test(String(receipt.payload_hash)) && await invoiceHash(String(receipt.payload_json)) === receipt.payload_hash, 'An invoice operation lost its exact request binding.');
    const body = json<{ operation: string; input: unknown; expectedStateHash: string }>(receipt.payload_json);
    need(body && body.operation === receipt.operation && HASH.test(body.expectedStateHash) && canonicalInvoiceJson(body) === receipt.payload_json, 'A saved invoice request payload is invalid.');
    text(receipt.request_key, 120); stamp(receipt.created_at);
    const input = body.input as Record<string, unknown>, resultId = String(receipt.result_id), resultVersion = versions.find((version) => version.id === resultId);
    if (body.operation === 'adopt-source') {
      const source = state.sources.find((candidate) => candidate.id === resultId), adoption = input as unknown as InvoiceSourceInput;
      need(source && source.kind === adoption.kind && source.draftId === adoption.draftId && source.adoptionReference === text(adoption.adoptionReference) && adoption.confirmed === true && (source.kind === 'job' || adoption.legacyBinding?.confirmed === true && source.customerId === adoption.legacyBinding.customerId && source.customerBindingReference === text(adoption.legacyBinding.customerReference) && source.evidence.completionReference === text(adoption.legacyBinding.completionReference)), 'An adoption receipt no longer identifies its original source and owner binding.');
      adopted.add(resultId);
    } else if (body.operation === 'review-source') {
      const review = reviews.find((row) => row.id === resultId);
      need(review && review.invoice_source_id === input.sourceId && review.evidence_reference === text(input.reference), 'A source review receipt no longer identifies its recorded review.');
      reviewed.add(resultId);
    } else if (['prepare-invoice', 'prepare-credit', 'prepare-debit-reversal', 'revise-prepared'].includes(body.operation)) {
      need(resultVersion && matchesPreparedInput(resultVersion, body.operation === 'revise-prepared' ? input.input : input) && (body.operation !== 'revise-prepared' || resultVersion.documentId === input.documentId), 'A prepared document lost its exact owner input binding.');
      need(body.operation !== 'prepare-invoice' || resultVersion.payload.kind === 'invoice', 'An invoice preparation receipt refers to another document kind.');
      need(body.operation !== 'prepare-credit' || resultVersion.payload.kind === 'credit_note', 'A credit preparation receipt refers to another document kind.');
      need(body.operation !== 'prepare-debit-reversal' || resultVersion.payload.kind === 'debit_note', 'A debit preparation receipt refers to another document kind.');
      prepared.add(resultId);
    } else if (body.operation === 'prepare-replacement') {
      const replacement = state.replacements.find((candidate) => candidate.id === resultId), value = input as unknown as PrepareReplacementInput;
      need(replacement && replacement.reference === text(value.reference) && replacement.invoiceVersionIds.length === value.invoices.length && matchesPreparedInput(versions.find((version) => version.id === replacement.creditVersionIds[0])!, value.credits) && replacement.invoiceVersionIds.every((member, index) => matchesPreparedInput(versions.find((version) => version.id === member)!, value.invoices[index])), 'A replacement receipt lost its complete credit and replacement input.');
      preparedReplacements.add(resultId);
      for (const member of [...replacement.creditVersionIds, ...replacement.invoiceVersionIds]) prepared.add(member);
    } else if (body.operation === 'cancel-prepared') {
      need(resultId === input.documentId && state.documents.some((document) => document.id === resultId && document.state === 'cancelled') && events.some((event) => event.invoice_document_id === resultId && event.event_kind === 'cancelled' && event.evidence_reference === text(input.reference)), 'A cancellation receipt no longer identifies its preserved prepared document.');
      const document = state.documents.find((candidate) => candidate.id === resultId)!;
      const replacementId = document.versions.at(-1)!.payload.replacementId;
      for (const member of replacementId ? state.documents.filter((candidate) => candidate.versions.at(-1)!.payload.replacementId === replacementId) : [document]) cancelled.add(member.id);
    } else {
      const value = input as unknown as InvoiceIssueInput & CommitInvoiceReplacementInput;
      const changedVersions: InvoiceVersion[] = [];
      if (body.operation === 'issue') {
        const issue = issues.find((candidate) => candidate.id === resultId);
        need(issue && issue.versionId === value.versionId && issue.evidenceReference === text(value.evidenceReference) && value.confirmed === true, 'An issue receipt lost its exact document/evidence binding.');
        changedVersions.push(versions.find((version) => version.id === issue.versionId)!);
      } else {
        const replacement = state.replacements.find((candidate) => candidate.id === resultId);
        need(replacement && replacement.id === value.replacementId && value.confirmed === true, 'A replacement commit lost its exact bundle binding.');
        for (const member of [...replacement.creditVersionIds, ...replacement.invoiceVersionIds]) { need(issues.some((issue) => issue.versionId === member && issue.evidenceReference === text(value.evidenceReference)), 'A replacement receipt does not bind every issued bundle member.'); changedVersions.push(versions.find((version) => version.id === member)!); }
      }
      const financial = cash.filter((operation) => operation.request_key === `invoice-settlement:document:${receipt.id}`);
      need(financial.length === 1 && await extrasHash(String(financial[0]!.payload_json)) === financial[0]!.payload_hash, 'An issued document lost its atomic funds operation.');
      need(!matchedCash.has(financial[0]!.id), 'A document funds operation belongs to more than one invoice operation.');
      matchedCash.add(financial[0]!.id);
      const change = json<{ operation: string; payload: { operationId: string; kind: string; expectedFundsStateHash: string; plan: InvoiceFundsAdjustmentPlan; beforeTargets: IssuedFundsTarget[]; afterTargets: IssuedFundsTarget[] } }>(financial[0]!.payload_json);
      need(change.operation === 'invoice-change' && change.payload.operationId === receipt.id && HASH.test(value.expectedFundsStateHash) && change.payload.expectedFundsStateHash === value.expectedFundsStateHash && eq(change.payload.plan, normalizeProofPlan(value.fundsPlan)), 'An issued document and funds operation have different reviewed funds or plans.');
      const expectedKind = body.operation === 'commit-replacement' ? 'replacement' : changedVersions[0]!.payload.kind === 'invoice' ? 'issue' : changedVersions[0]!.payload.kind === 'credit_note' ? 'credit' : 'debit-reversal';
      need(change.payload.kind === expectedKind, 'An issued document and funds operation have different correction kinds.');
      const deltas = new Map<string, number>();
      const add = (versionId: string, sourceId: string, projectId: string, amount: number) => { const key = `${versionId}:${sourceId}:${projectId}`; deltas.set(key, sum([deltas.get(key) ?? 0, amount])); };
      for (const version of changedVersions) {
        for (const item of version.payload.items) add(version.id, item.sourceId, item.projectId, item.grossCents);
        for (const credit of version.payload.credits) add(credit.targetVersionId, credit.sourceId, credit.projectId, -credit.grossCents);
        for (const debit of version.payload.debits) add(debit.targetVersionId, debit.sourceId, debit.projectId, debit.grossCents);
      }
      for (const [side, sign] of [[change.payload.beforeTargets, -1], [change.payload.afterTargets, 1]] as const) for (const target of side) {
        const version = versions.find((candidate) => candidate.id === target.versionId);
        need(version && version.payload.kind === 'invoice' && target.customerId === version.payload.customerId && target.documentHash === version.sha256 && target.invoiceId === version.documentId && target.currency === 'USD' && target.projectPortions.every((part) => Number.isSafeInteger(part.activeGrossCents) && part.activeGrossCents >= 0 && version.payload.items.some((item) => item.sourceId === part.sourceId && item.projectId === part.projectId)) && target.obligationGrossCentsBeforeFunds === sum(target.projectPortions.map((part) => part.activeGrossCents)) && target.obligationGrossCentsBeforeFunds <= version.payload.grossCents, 'An invoice funds operation changed its original target identity.');
        for (const part of target.projectPortions) add(target.versionId, part.sourceId, part.projectId, -sign * part.activeGrossCents);
      }
      need([...deltas.values()].every((amount) => amount === 0), 'A document funds operation does not match its exact charge/credit/debit effect.');
      for (const version of changedVersions) issued.add(version.id);
    }
  }
  if (!admittedInvoiceWrites.has(tx)) {
    need(cash.every((operation) => matchedCash.has(operation.id)), 'A document funds operation has no exact durable issued invoice operation.');
    need(state.sources.every((source) => adopted.has(source.id)) && reviews.every((review) => reviewed.has(review.id)) && versions.every((version) => prepared.has(version.id)) && issues.every((issue) => issued.has(issue.versionId)) && state.replacements.every((replacement) => preparedReplacements.has(replacement.id)) && state.documents.filter((document) => document.state === 'cancelled').every((document) => cancelled.has(document.id)), 'An invoice fact has no exact durable authorized operation receipt.');
    for (const version of versions) need(events.filter((event) => event.invoice_version_id === version.id && event.event_kind === (version.revision === 1 ? 'prepared' : 'revised')).length === 1, 'An invoice version has missing or repeated preparation history.');
    for (const issue of issues) need(events.filter((event) => event.invoice_version_id === issue.versionId && event.event_kind === 'issued' && event.evidence_reference === issue.evidenceReference).length === 1, 'An issued document has missing or repeated issue history.');
    for (const document of state.documents.filter((candidate) => candidate.state === 'cancelled')) need(events.filter((event) => event.invoice_document_id === document.id && event.event_kind === 'cancelled').length === 1, 'A cancelled draft has missing or repeated cancellation history.');
  }
}

function normalizeProofPlan(plan: InvoiceFundsAdjustmentPlan): InvoiceFundsAdjustmentPlan {
  need(plan && Array.isArray(plan.reversals) && Array.isArray(plan.allocations), 'A durable funds plan is required.');
  return { reversals: plan.reversals.map((entry) => ({ allocationId: text(entry.allocationId, 80), amountCents: cents(entry.amountCents, true), evidenceReference: text(entry.evidenceReference) })), allocations: plan.allocations.map((entry) => ({ invoiceVersionId: text(entry.invoiceVersionId, 80), projectId: text(entry.projectId, 80), ...(entry.receiptId != null ? { receiptId: text(entry.receiptId, 80) } : { depositId: text(entry.depositId, 80) }), ...(entry.depositPortionId != null ? { depositPortionId: text(entry.depositPortionId, 80) } : {}), amountCents: cents(entry.amountCents, true), evidenceReference: text(entry.evidenceReference) })) };
}

/** Fresh transaction read for the cash kernel. Amounts are before all funds, never a generic paid status. */
export async function targetsInTransaction(tx: Sql, tenant: string): Promise<IssuedFundsTarget[]> {
  const state = await load(tx, tenant);
  return targets(state);
}
function targets(state: InvoiceState): IssuedFundsTarget[] {
  const issued = issuedVersions(state), credits = issued.flatMap((version) => version.payload.credits), debits = issued.flatMap((version) => version.payload.debits);
  return issued.filter((version) => version.payload.kind === 'invoice').map((version) => {
    const projectPortions = version.payload.items.map((item) => ({ sourceId: item.sourceId, projectId: item.projectId, activeGrossCents: sum([item.grossCents, ...credits.filter((credit) => credit.targetVersionId === version.id && credit.targetItemId === item.id).map((credit) => -credit.grossCents), ...debits.filter((debit) => debit.targetVersionId === version.id && credits.some((credit) => credit.id === debit.creditPortionId && credit.targetItemId === item.id)).map((debit) => debit.grossCents)]) }));
    need(projectPortions.every((portion) => portion.activeGrossCents >= 0), 'Invoice credits exceed the original obligation.');
    return { versionId: version.id, invoiceId: version.documentId, customerId: version.payload.customerId, currency: 'USD' as const, documentHash: version.sha256, obligationGrossCentsBeforeFunds: sum(projectPortions.map((portion) => portion.activeGrossCents)), projectPortions, eligible: true, hold: null, stateHash: state.factsHash };
  });
}
export async function depositPortionsInTransaction(tx: Sql, tenant: string): Promise<InvoiceDepositFundsTarget[]> {
  return depositTargets(await load(tx, tenant));
}
function depositTargets(state: InvoiceState): InvoiceDepositFundsTarget[] {
  const issued = issuedVersions(state), releases = issued.flatMap((version) => version.payload.depositReleases);
  return issued.flatMap((version) => version.payload.deposits.map((portion) => ({ portionId: portion.id, invoiceVersionId: version.id, depositId: portion.depositId, originalDepositAllocationId: portion.originalDepositAllocationId, projectId: portion.projectId, amountCents: portion.amountCents - sum(releases.filter((release) => release.depositPortionId === portion.id).map((release) => release.amountCents)), stateHash: state.factsHash })));
}

export async function validateNativeInvoices(tx: Sql, tenant: string): Promise<void> { await load(tx, tenant); }

/** Native documents and reservations. Every financial commit requires the real funds kernel. */
export function createNativeInvoices(store: LocalStore, authorize: WriteAuthorizer, options: { funds: InvoiceFundsPort; now?: () => Date }): NativeInvoicesTool {
  const tenant = store.tenantId, now = options.now ?? (() => new Date());
  const atomic = <T>(perform: (tx: Sql) => Promise<T>): Promise<T> => { need(store.transaction, 'Native invoices need an atomic business store.'); return store.transaction(perform); };
  const txStore = (tx: Sql): LocalStore => ({ ...store, query: tx.query, transaction: undefined });
  const deny: WriteAuthorizer = async () => ({ allowed: false, reason: 'Invoice source inspection cannot write source work.' });
  async function context(tx: Sql) {
    need(options.funds && typeof options.funds.depositStateInTransaction === 'function', 'The real invoice funds context is unavailable.');
    const jobs = await createJobsTool(txStore(tx), deny).read();
    const extras = await createExtrasTool(txStore(tx), deny).read();
    const deposits = await options.funds.depositStateInTransaction(tx, tenant);
    return { jobs, extras, deposits };
  }
  async function sourceStatus(tx: Sql, state: InvoiceState, current: Awaited<ReturnType<typeof context>>) {
    const result: InvoiceState['sourceStatus'] = [];
    const issued = issuedVersions(state), issuedIds = new Set(issued.map((version) => version.id)), active = activeVersions(state);
    for (const source of state.sources) {
      let eligible = false, workState = '';
      if (source.kind === 'job') {
        const job = current.jobs.items.find((candidate) => candidate.draft?.id === source.draftId);
        const terms = !current.jobs.commercialPoRequired || job?.commercial === false || job?.commercial === true && !!job.purchaseOrder.trim() && !!job.termsReference.trim();
        if (job?.quote && job.booking && job.completion && job.quote.current && job.quote.accepted && job.quote.id === source.evidence.quoteVersionId && job.customerId === source.customerId && job.deposits.customerMatches && job.deposits.totalCents <= source.grossCents && terms) {
          const [proof] = await tx.query<Row>(`SELECT c.id, c.booking_id, b.quote_version_id, a.accepted, a.quote_version_id AS accepted_quote,
            b.start_date=s.start_date AND b.finish_date=s.finish_date AND b.start_date<=b.finish_date AND s.project_id=b.project_id AS schedule_matches
            FROM job_completions c JOIN job_bookings b ON b.id=c.booking_id AND b.organization_id=c.organization_id
            JOIN job_customer_acceptances a ON a.id=b.acceptance_id AND a.organization_id=b.organization_id
            JOIN schedule_tasks s ON s.id=b.schedule_task_id AND s.organization_id=b.organization_id WHERE c.id=$1 AND c.organization_id=$2`, [source.evidence.completionId, tenant]);
          eligible = !!proof && proof.booking_id === job.booking.id && proof.quote_version_id === job.quote.id && proof.accepted_quote === job.quote.id && proof.accepted === true && proof.schedule_matches === true;
        }
        workState = job?.fingerprint ?? 'missing-job';
      } else {
        const extra = current.extras.items.find((candidate) => candidate.draft?.id === source.draftId);
        eligible = extra?.group === 'allocated' && extra.projectId === source.projectId && extra.draft?.acceptanceId === source.evidence.acceptanceId;
        workState = extra?.fingerprint ?? 'missing-extra';
      }
      const budgetIds = new Set(state.depositBudgets.filter((budget) => budget.sourceId === source.id).map((budget) => budget.depositId));
      const funds = current.deposits.filter((deposit) => budgetIds.has(deposit.depositId)).sort((a, b) => a.depositId.localeCompare(b.depositId));
      need(funds.length === budgetIds.size && funds.every((deposit) => deposit.projectId === source.projectId && deposit.customerId === source.customerId && deposit.currency === 'USD' && Number.isSafeInteger(deposit.netCents) && deposit.netCents >= 0), 'The source deposit funds identity is unresolved.');
      const stateHash = await invoiceHash(canonicalInvoiceJson([source.sourceHash, workState, current.jobs.ruleHash])), refundStateHash = await invoiceHash(canonicalInvoiceJson(funds));
      const review = state.sourceReviews.find((candidate) => candidate.sourceId === source.id);
      const issuedItems = issued.flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id), credits = issued.flatMap((version) => version.payload.credits).filter((part) => part.sourceId === source.id), debits = issued.flatMap((version) => version.payload.debits).filter((part) => part.sourceId === source.id);
      const activeIssuedGrossCents = sum([...issuedItems.map((part) => part.grossCents), ...credits.map((part) => -part.grossCents), ...debits.map((part) => part.grossCents)]);
      const retiredGrossCents = sum([...credits.filter((part) => part.disposition === 'permanent-relief').map((part) => part.grossCents), ...debits.map((part) => -part.grossCents), ...state.replacements.filter((replacement) => replacement.creditVersionIds.every((member) => issuedIds.has(member))).flatMap((replacement) => replacement.retiredBySource).filter((part) => part.sourceId === source.id).map((part) => part.amountCents)]);
      const reservedGrossCents = sum([...active.filter((version) => !issuedIds.has(version.id) && version.payload.replacementId === null).flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id).map((part) => part.grossCents), ...state.replacements.filter((replacement) => !replacement.creditVersionIds.some((member) => issuedIds.has(member))).map((replacement) => { const members = active.filter((version) => version.payload.replacementId === replacement.id); return Math.max(0, sum(members.flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id).map((part) => part.grossCents)) - sum(members.flatMap((version) => version.payload.credits).filter((part) => part.sourceId === source.id).map((part) => part.grossCents))); })]);
      const availableGrossCents = source.grossCents - sum([activeIssuedGrossCents, retiredGrossCents, reservedGrossCents]);
      need([activeIssuedGrossCents, retiredGrossCents, reservedGrossCents, availableGrossCents].every((amount) => amount >= 0), 'The source coverage history is inconsistent.');
      result.push({ sourceId: source.id, eligible, hold: eligible ? null : 'Current acceptance, completed work, customer or purchase-order evidence needs review.', stateHash, refundStateHash, reviewFresh: review?.stateHash === stateHash && review.refundStateHash === refundStateHash, activeIssuedGrossCents, reservedGrossCents, retiredGrossCents, availableGrossCents });
    }
    return result;
  }
  async function snapshot(tx: Sql): Promise<InvoiceState> {
    const state = await load(tx, tenant), current = await context(tx);
    state.sourceStatus = await sourceStatus(tx, state, current);
    need(typeof options.funds.reviewStateHashInTransaction === 'function', 'The real full funds review context is unavailable.');
    const fundsStateHash = await options.funds.reviewStateHashInTransaction(tx, tenant);
    state.stateHash = await invoiceHash(canonicalInvoiceJson({ ...state, stateHash: '', currentDepositState: current.deposits, fundsStateHash }));
    return state;
  }
  async function write(operation: string, input: unknown, requestId: string, expectedStateHash: string, perform: (tx: Sql, state: InvoiceState, operationId: string) => Promise<string>): Promise<string> {
    const requestKey = text(requestId, 120); need(HASH.test(expectedStateHash), 'Review the current invoice state before this operation.');
    const payloadJson = canonicalInvoiceJson({ operation, input, expectedStateHash });
    need(new TextEncoder().encode(payloadJson).length <= 200_000, 'The invoice operation is too large.');
    const payloadHash = await invoiceHash(payloadJson);
    const verdict = await authorize({ entity: 'InvoiceOperation', op: 'insert', values: { operation, requestKey, payloadHash } }, { tenantId: tenant });
    need(verdict.allowed, verdict.reason ?? 'This invoice operation was denied.');
    return atomic(async (tx) => {
      // A real mutable tenant boundary serializes caps without UPDATE access to append-only facts.
      await lockFinancialBusinessContextInTransaction(tx, tenant);
      const [prior] = await tx.query<Row>('SELECT * FROM invoice_operation_receipts WHERE organization_id=$1 AND request_key=$2', [tenant, requestKey]);
      if (prior) { need(prior.operation === operation && prior.payload_hash === payloadHash && prior.payload_json === payloadJson, 'This request ID belongs to another invoice operation or payload.'); return String(prior.result_id); }
      const state = await snapshot(tx); need(state.stateHash === expectedStateHash, 'Invoices, source evidence, funds or reservations changed. Review current records.');
      const operationId = id();
      admittedInvoiceWrites.add(tx);
      try {
        const result = await perform(tx, state, operationId);
        await tx.query('INSERT INTO invoice_operation_receipts (id,request_key,operation,payload_hash,payload_json,result_id,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [operationId, requestKey, operation, payloadHash, payloadJson, result, now().toISOString(), tenant]);
        admittedInvoiceWrites.delete(tx);
        await load(tx, tenant);
        return result;
      } finally { admittedInvoiceWrites.delete(tx); }
    });
  }
  async function lifecycle(tx: Sql, documentId: string, versionId: string, kind: string, reference: string) {
    await tx.query('INSERT INTO invoice_lifecycle_events (id,invoice_document_id,invoice_version_id,event_kind,evidence_reference,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [id(), documentId, versionId, kind, text(reference), now().toISOString(), tenant]);
  }
  async function saveVersion(tx: Sql, state: InvoiceState, kind: InvoiceDocumentKind, input: PrepareInvoiceInput | PrepareCreditInput | PrepareDebitInput, existing: InvoiceView | null = null, replacementId: string | null = null): Promise<InvoiceVersion> {
    const h = header(input), documentId = existing?.id ?? id(), versionId = id(), revision = (existing?.versions.length ?? 0) + 1, preparedAt = now().toISOString();
    need(h.dueOn >= h.issuedOn, 'The due date must not precede the issue date.');
    need(state.sources.some((source) => source.customerId === h.customerId), 'This invoice customer has no adopted source work.');
    if (existing) need(existing.state === 'prepared' && existing.kind === kind && existing.customerId === h.customerId && existing.number === h.number && !existing.versions.at(-1)!.payload.replacementId, 'Only an unissued standalone document can be revised; its number and customer stay fixed.');
    const payload: InvoiceVersionPayload = { ...h, schemaVersion: 1, rendererVersion: 1, documentId, versionId, revision, kind, currency: 'USD', preparedAt, replacementId, items: [], deposits: [], depositReleases: [], credits: [], debits: [], grossCents: 0, netCents: 0, taxCents: 0, depositAppliedCents: 0, balanceAtIssueCents: 0 };
    if (kind === 'invoice') {
      const value = input as PrepareInvoiceInput;
      for (const part of list(value.items)) {
        partition(part);
        const source = state.sources.find((candidate) => candidate.id === part.sourceId);
        need(source && source.customerId === h.customerId, 'An invoice portion belongs to another customer or source.');
        payload.items.push({ id: id(), sourceId: source.id, projectId: source.projectId, sourceHash: source.sourceHash, description: text(part.description, 2000), grossCents: part.grossCents, netCents: part.netCents, taxCents: part.taxCents, taxReference: text(part.taxReference) });
      }
      const originals = await readDepositAllocations(tx, tenant), effective = await readEffectiveFinancialFactsInTransaction(tx, tenant);
      for (const part of list(value.deposits)) {
        const budget = state.depositBudgets.find((candidate) => candidate.id === part.budgetId), original = budget ? originals.find((candidate) => candidate.id === budget.originalDepositAllocationId) : null;
        const current = budget ? effective.find((fact) => fact.kind === 'job_deposit' && fact.id === budget.depositId) : null;
        need(budget && original && current && current.customerId === h.customerId && current.projectId === budget.projectId && budget.customerId === h.customerId, 'The invoice deposit budget is unavailable for this customer.');
        payload.deposits.push({ id: id(), invoiceVersionId: versionId, budgetId: budget.id, originalDepositAllocationId: budget.originalDepositAllocationId, depositId: budget.depositId, projectId: budget.projectId, receiptLabel: text(`${current.source}: ${current.transactionReference}`, 500), amountCents: cents(part.amountCents, true) });
      }
    } else if (kind === 'credit_note') {
      const value = input as PrepareCreditInput;
      for (const part of list(value.credits)) {
        partition(part);
        const target = issuedVersions(state).find((version) => version.id === part.targetVersionId), targetItem = target?.payload.items.find((item) => item.id === part.targetItemId);
        need(target && targetItem && target.payload.customerId === h.customerId && (replacementId !== null || part.disposition === 'permanent-relief'), 'Choose an issued item of this customer and an explicit credit disposition.');
        payload.credits.push({ id: id(), sourceId: targetItem.sourceId, projectId: targetItem.projectId, targetVersionId: target.id, targetItemId: targetItem.id, description: text(`Credit for ${target.payload.number}: ${targetItem.description}`, 2400), disposition: replacementId ? 'replacement' : 'permanent-relief', grossCents: part.grossCents, netCents: part.netCents, taxCents: part.taxCents, taxReference: text(part.taxReference) });
      }
      for (const part of list(value.depositReleases)) payload.depositReleases.push({ id: id(), depositPortionId: identity(part.depositPortionId), amountCents: cents(part.amountCents, true) });
    } else {
      for (const part of list((input as PrepareDebitInput).debits)) {
        partition(part);
        const target = issuedVersions(state).flatMap((version) => version.payload.credits.map((credit) => ({ version, credit }))).find((candidate) => candidate.credit.id === part.creditPortionId);
        need(target && target.version.payload.customerId === h.customerId && target.credit.disposition === 'permanent-relief', 'Choose an issued permanent credit of this customer for a debit reversal.');
        payload.debits.push({ id: id(), sourceId: target.credit.sourceId, projectId: target.credit.projectId, targetVersionId: target.credit.targetVersionId, creditPortionId: target.credit.id, description: text(`Reversal of ${target.version.payload.number}: ${target.credit.description}`, 3000), grossCents: part.grossCents, netCents: part.netCents, taxCents: part.taxCents, taxReference: text(part.taxReference) });
      }
    }
    const parts = kind === 'invoice' ? payload.items : kind === 'credit_note' ? payload.credits : payload.debits;
    payload.grossCents = sum(parts.map((part) => part.grossCents)); payload.netCents = sum(parts.map((part) => part.netCents)); payload.taxCents = sum(parts.map((part) => part.taxCents)); payload.depositAppliedCents = sum(payload.deposits.map((part) => part.amountCents)); payload.balanceAtIssueCents = payload.grossCents - payload.depositAppliedCents;
    validatePayload(payload, state.sources, state.depositBudgets);
    const stored = await buildInvoiceDocument(payload);
    if (!existing) await tx.query('INSERT INTO invoice_documents (id,number_key,document_number,document_kind,client_id,currency,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,\'USD\',$6,$7)', [documentId, h.number.toLocaleUpperCase('en-US'), h.number, kind, h.customerId, preparedAt, tenant]);
    await tx.query('INSERT INTO invoice_versions (id,version_key,invoice_document_id,revision,previous_version_id,payload_json,payload_hash,document_bytes_base64,document_sha256,document_byte_length,media_type,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [versionId, `${documentId}:${revision}`, documentId, revision, existing?.currentVersionId ?? null, stored.payloadJson, stored.payloadHash, stored.bytesBase64, stored.sha256, stored.byteLength, stored.mediaType, preparedAt, tenant]);
    for (const part of payload.items) await tx.query('INSERT INTO invoice_items (id,invoice_version_id,invoice_source_id,project_id,gross_amount,net_amount,tax_amount,tax_reference,description,source_hash,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [part.id, versionId, part.sourceId, part.projectId, centsToMajor(part.grossCents), centsToMajor(part.netCents), centsToMajor(part.taxCents), part.taxReference, part.description, part.sourceHash, tenant]);
    for (const part of payload.deposits) await tx.query('INSERT INTO invoice_deposit_portions (id,invoice_version_id,source_deposit_budget_id,original_deposit_allocation_id,deposit_id,project_id,receipt_label,amount,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [part.id, versionId, part.budgetId, part.originalDepositAllocationId, part.depositId, part.projectId, part.receiptLabel, centsToMajor(part.amountCents), tenant]);
    for (const part of payload.depositReleases) await tx.query('INSERT INTO invoice_deposit_releases (id,invoice_version_id,deposit_portion_id,amount,organization_id) VALUES ($1,$2,$3,$4,$5)', [part.id, versionId, part.depositPortionId, centsToMajor(part.amountCents), tenant]);
    for (const part of payload.credits) await tx.query('INSERT INTO invoice_credit_portions (id,invoice_version_id,target_version_id,target_item_id,invoice_source_id,project_id,disposition,description,gross_amount,net_amount,tax_amount,tax_reference,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)', [part.id, versionId, part.targetVersionId, part.targetItemId, part.sourceId, part.projectId, part.disposition, part.description, centsToMajor(part.grossCents), centsToMajor(part.netCents), centsToMajor(part.taxCents), part.taxReference, tenant]);
    for (const part of payload.debits) await tx.query('INSERT INTO invoice_debit_portions (id,invoice_version_id,credit_portion_id,target_version_id,invoice_source_id,project_id,description,gross_amount,net_amount,tax_amount,tax_reference,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)', [part.id, versionId, part.creditPortionId, part.targetVersionId, part.sourceId, part.projectId, part.description, centsToMajor(part.grossCents), centsToMajor(part.netCents), centsToMajor(part.taxCents), part.taxReference, tenant]);
    await lifecycle(tx, documentId, versionId, existing ? 'revised' : 'prepared', 'Owner prepared the exact stored document for review.');
    return { ...stored, id: versionId, documentId, revision, previousVersionId: existing?.currentVersionId ?? null, payload, createdAt: preparedAt };
  }
  async function holds(tx: Sql, state: InvoiceState, version: InvoiceVersion): Promise<string[]> {
    const result: string[] = [], document = state.documents.find((candidate) => candidate.id === version.documentId)!;
    if (document.state !== 'prepared' || document.currentVersionId !== version.id) result.push('This exact version is no longer the current prepared document.');
    const members = version.payload.replacementId ? state.documents.flatMap((candidate) => candidate.versions).filter((candidate) => candidate.payload.replacementId === version.payload.replacementId) : [version];
    for (const sourceId of new Set(members.flatMap((member) => member.payload.items.map((part) => part.sourceId)))) {
      const status = state.sourceStatus.find((candidate) => candidate.sourceId === sourceId);
      if (!status?.eligible) result.push(status?.hold ?? 'This source is no longer eligible.');
      if (!status?.reviewFresh) result.push('Review current source work and actual deposit/refund effects before issuing.');
    }
    const current = await options.funds.depositStateInTransaction(tx, tenant), effective = await readEffectiveFinancialFactsInTransaction(tx, tenant);
    for (const portion of members.flatMap((member) => member.payload.deposits)) {
      const fact = effective.find((candidate) => candidate.kind === 'job_deposit' && candidate.id === portion.depositId);
      if (!fact || portion.receiptLabel !== text(`${fact.source}: ${fact.transactionReference}`, 500)) result.push('The deposit source or reference changed after preparation. Save a new prepared revision before issuing.');
    }
    for (const depositId of new Set(members.flatMap((member) => member.payload.deposits.map((part) => part.depositId)))) {
      const amount = sum(members.flatMap((member) => member.payload.deposits).filter((part) => part.depositId === depositId).map((part) => part.amountCents));
      if (!current.some((deposit) => deposit.depositId === depositId && deposit.netCents >= amount)) result.push('Current recorded funds do not cover this reviewed deposit application.');
    }
    if (members.some((member) => member.payload.issuedOn > now().toISOString().slice(0, 10))) result.push('A future-dated document cannot be recorded as issued yet.');
    return [...new Set(result)];
  }
  async function issueVersion(tx: Sql, version: InvoiceVersion, evidenceReference: string): Promise<string> {
    const issueId = id();
    await tx.query('INSERT INTO invoice_issues (id,invoice_document_id,invoice_version_id,document_hash,issued_on,evidence_reference,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [issueId, version.documentId, version.id, version.sha256, version.payload.issuedOn, text(evidenceReference), now().toISOString(), tenant]);
    await lifecycle(tx, version.documentId, version.id, 'issued', evidenceReference);
    return issueId;
  }
  function checkedPlan(plan: InvoiceFundsAdjustmentPlan, added: InvoiceDepositFundsTarget[]) {
    need(plan && Array.isArray(plan.reversals) && Array.isArray(plan.allocations), 'A reviewed funds allocation plan is required, including an explicit empty plan.');
    list(plan.reversals, 200); list(plan.allocations, 200);
    for (const portion of added) need(sum(plan.allocations.filter((allocation) => allocation.depositPortionId === portion.portionId && allocation.invoiceVersionId === portion.invoiceVersionId && allocation.depositId === portion.depositId && allocation.projectId === portion.projectId && !allocation.receiptId).map((allocation) => cents(allocation.amountCents, true))) === portion.amountCents, 'Every newly printed deposit must be applied in full by its exact reviewed funds plan.');
  }
  async function fundsCommit(tx: Sql, before: InvoiceState, after: InvoiceState, operationId: string, kind: 'issue' | 'credit' | 'replacement' | 'debit-reversal', plan: InvoiceFundsAdjustmentPlan, expectedFundsStateHash: string) {
    need(options.funds && typeof options.funds.commitInvoiceChange === 'function', 'The real funds kernel is required for every financial document commit.');
    const beforeDepositPortions = depositTargets(before), afterDepositPortions = depositTargets(after);
    checkedPlan(plan, afterDepositPortions.filter((portion) => !beforeDepositPortions.some((old) => old.portionId === portion.portionId)));
    await options.funds.commitInvoiceChange(tx, tenant, { operationId, kind, expectedFundsStateHash, beforeTargets: targets(before), afterTargets: targets(after), beforeDepositPortions, afterDepositPortions, plan });
  }

  return {
    read: () => atomic(snapshot),
    candidates: () => atomic(async (tx): Promise<InvoiceCandidates> => {
      const state = await snapshot(tx), current = await context(tx);
      const items: InvoiceCandidates['items'] = [];
      for (const job of current.jobs.items.filter((candidate) => candidate.draft)) items.push({ kind: 'job', draftId: job.draft!.id, title: job.draft!.title, projectId: job.id, projectLabel: job.name, customerId: job.draft!.customerId, customerLabel: current.jobs.customers.find((customer) => customer.id === job.draft!.customerId)?.name ?? null, grossCents: job.draft!.amountCents, currency: 'USD', requiresLegacyBinding: false, eligible: !!job.quote?.current && !!job.quote.accepted && !!job.completion && job.customerId === job.draft!.customerId, hold: job.quote?.accepted && job.completion ? null : 'Review the original accepted and completed work first.', adoptedSourceId: state.sources.find((source) => source.kind === 'job' && source.draftId === job.draft!.id)?.id ?? null });
      for (const extra of current.extras.items.filter((candidate) => candidate.draft)) items.push({ kind: 'extra', draftId: extra.draft!.id, title: extra.draft!.title, projectId: extra.projectId, projectLabel: extra.job, customerId: null, customerLabel: null, grossCents: extra.draft!.amountCents, currency: 'USD', requiresLegacyBinding: true, eligible: extra.group === 'allocated', hold: extra.group === 'allocated' ? null : extra.reason, adoptedSourceId: state.sources.find((source) => source.kind === 'extra' && source.draftId === extra.draft!.id)?.id ?? null });
      return { items, customers: current.jobs.customers, stateHash: state.stateHash };
    }),
    adoptSource: (input, requestId, expected) => write('adopt-source', input, requestId, expected, async (tx, state) => {
      need(input.confirmed === true && ['job', 'extra'].includes(input.kind), 'Confirm actual source/customer/completion reconciliation before adoption.');
      const draftId = identity(input.draftId), adoptionReference = text(input.adoptionReference), prior = state.sources.find((source) => source.sourceKey === `${input.kind}:${draftId}`);
      if (prior) { need(prior.adoptionReference === adoptionReference && (input.kind !== 'extra' || prior.customerId === input.legacyBinding?.customerId && prior.customerBindingReference === input.legacyBinding?.customerReference && prior.evidence.completionReference === input.legacyBinding?.completionReference), 'This source was already adopted with different owner evidence.'); return prior.id; }
      const original = await origin(tx, tenant, input.kind, draftId);
      let customerId = original.customerId, bindingReference = original.evidence.acceptanceReference, completionReference = original.evidence.completionReference;
      if (input.kind === 'extra') { need(input.legacyBinding?.confirmed === true, 'Legacy Extras need explicit owner-evidenced customer and completed-work binding.'); customerId = identity(input.legacyBinding.customerId); bindingReference = text(input.legacyBinding.customerReference); completionReference = text(input.legacyBinding.completionReference); }
      need(customerId && (await tx.query('SELECT id FROM clients WHERE id=$1 AND organization_id=$2', [customerId, tenant])).length === 1, 'The source customer is not in this business.');
      const source: InvoiceSource = { ...original, id: id(), sourceKey: `${input.kind}:${draftId}`, customerId, currency: 'USD', evidence: { ...original.evidence, completionReference }, customerBindingBasis: input.kind === 'job' ? 'original-quote' : 'owner-evidenced-legacy', customerBindingReference: bindingReference, adoptionReference, sourceHash: '', createdAt: now().toISOString() };
      source.sourceHash = await invoiceHash(canonicalInvoiceJson(source));
      await tx.query('INSERT INTO invoice_sources (id,source_key,source_kind,source_draft_id,project_id,client_id,amount,currency,snapshot_json,snapshot_hash,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,\'USD\',$8,$9,$10,$11)', [source.id, source.sourceKey, source.kind, source.draftId, source.projectId, source.customerId, centsToMajor(source.grossCents), canonicalInvoiceJson(source), source.sourceHash, source.createdAt, tenant]);
      await tx.query('INSERT INTO invoice_source_bindings (id,invoice_source_id,binding_basis,customer_reference,completion_reference,adoption_reference,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id(), source.id, source.customerBindingBasis, bindingReference, completionReference, adoptionReference, source.createdAt, tenant]);
      if (input.kind === 'job') for (const allocation of (await readDepositAllocations(tx, tenant)).filter((candidate) => candidate.draftId === draftId)) await tx.query('INSERT INTO invoice_source_deposit_budgets (id,invoice_source_id,original_deposit_allocation_id,deposit_id,project_id,client_id,original_amount,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', [id(), source.id, allocation.id, allocation.receiptId, allocation.projectId, allocation.customerId, centsToMajor(allocation.amountCents), tenant]);
      const next = await snapshot(tx); need(next.sourceStatus.find((status) => status.sourceId === source.id)?.eligible, 'The original source is not current accepted, completed, eligible work.');
      return source.id;
    }),
    reviewSource: (sourceId, reference, requestId, expected) => write('review-source', { sourceId, reference }, requestId, expected, async (tx, state) => {
      const status = state.sourceStatus.find((candidate) => candidate.sourceId === identity(sourceId)); need(status?.eligible, status?.hold ?? 'This source is not eligible for review.');
      const reviewId = id(); await tx.query(`INSERT INTO invoice_source_reviews (id,invoice_source_id,state_hash,refund_state_hash,evidence_reference,reviewed_at,organization_id)
        SELECT $1,$2,$3,$4,$5,GREATEST($6::timestamptz,COALESCE(MAX(reviewed_at)+interval '1 millisecond',$6::timestamptz)),$7 FROM invoice_source_reviews WHERE invoice_source_id=$2 AND organization_id=$7`, [reviewId, sourceId, status.stateHash, status.refundStateHash, text(reference), now().toISOString(), tenant]); return reviewId;
    }),
    prepareInvoice: (input, requestId, expected) => write('prepare-invoice', input, requestId, expected, async (tx, state) => (await saveVersion(tx, state, 'invoice', input)).id),
    revisePreparedInvoice: (documentId, input, requestId, expected) => write('revise-prepared', { documentId, input }, requestId, expected, async (tx, state) => { const document = state.documents.find((candidate) => candidate.id === identity(documentId)); need(document, 'This invoice document is not in this business.'); return (await saveVersion(tx, state, document.kind, input, document)).id; }),
    prepareCredit: (input, requestId, expected) => write('prepare-credit', input, requestId, expected, async (tx, state) => (await saveVersion(tx, state, 'credit_note', input)).id),
    prepareDebitReversal: (input, requestId, expected) => write('prepare-debit-reversal', input, requestId, expected, async (tx, state) => (await saveVersion(tx, state, 'debit_note', input)).id),
    prepareReplacement: (input: PrepareReplacementInput, requestId, expected) => write('prepare-replacement', input, requestId, expected, async (tx, state) => {
      list(input.invoices, 20); need(input.invoices.length > 0, 'A replacement needs at least one replacement invoice.');
      const replacementId = id();
      const credit = await saveVersion(tx, state, 'credit_note', { ...input.credits, credits: input.credits.credits.map((part) => ({ ...part, disposition: 'permanent-relief' as const })) }, null, replacementId);
      const invoices: InvoiceVersion[] = [];
      for (const value of input.invoices) invoices.push(await saveVersion(tx, state, 'invoice', value, null, replacementId));
      const retiredBySource = state.sources.map((source) => ({ sourceId: source.id, amountCents: Math.max(0, sum(credit.payload.credits.filter((part) => part.sourceId === source.id).map((part) => part.grossCents)) - sum(invoices.flatMap((version) => version.payload.items).filter((part) => part.sourceId === source.id).map((part) => part.grossCents))) })).filter((part) => part.amountCents > 0);
      await tx.query('INSERT INTO invoice_replacements (id,credit_version_ids_json,invoice_version_ids_json,retired_by_source_json,evidence_reference,created_at,organization_id) VALUES ($1,$2,$3,$4,$5,$6,$7)', [replacementId, canonicalInvoiceJson([credit.id]), canonicalInvoiceJson(invoices.map((version) => version.id)), canonicalInvoiceJson(retiredBySource), text(input.reference), now().toISOString(), tenant]);
      return replacementId;
    }),
    previewIssue: (versionId) => atomic(async (tx): Promise<InvoiceIssuePreview> => { const state = await snapshot(tx), version = state.documents.flatMap((document) => document.versions).find((candidate) => candidate.id === identity(versionId)); need(version, 'This invoice version is not in this business.'); const reasons = await holds(tx, state, version); return { version, stateHash: state.stateHash, fundsStateHash: await options.funds.reviewStateHashInTransaction(tx, tenant), eligible: reasons.length === 0, holds: reasons, beforeTargets: targets(state) }; }),
    issue: (input: InvoiceIssueInput, requestId, expected) => write('issue', input, requestId, expected, async (tx, state, operationId) => {
      need(input.confirmed === true, 'Confirm issuance of the exact reviewed document.');
      need(HASH.test(input.expectedFundsStateHash) && await options.funds.reviewStateHashInTransaction(tx, tenant) === input.expectedFundsStateHash, 'The actual funds or correction history changed after review. Review the exact current cash evidence.');
      const version = state.documents.flatMap((document) => document.versions).find((candidate) => candidate.id === identity(input.versionId)); need(version, 'This invoice version is not in this business.');
      need(version.payload.replacementId === null, 'Commit every document in this replacement bundle together.');
      const reasons = await holds(tx, state, version); need(reasons.length === 0, reasons.join(' '));
      const issueId = await issueVersion(tx, version, input.evidenceReference), after = await load(tx, tenant);
      await fundsCommit(tx, state, after, operationId, version.payload.kind === 'invoice' ? 'issue' : version.payload.kind === 'credit_note' ? 'credit' : 'debit-reversal', input.fundsPlan, input.expectedFundsStateHash);
      return issueId;
    }),
    commitReplacement: (input: CommitInvoiceReplacementInput, requestId, expected) => write('commit-replacement', input, requestId, expected, async (tx, state, operationId) => {
      need(input.confirmed === true, 'Confirm the exact credit and replacement document bundle.');
      need(HASH.test(input.expectedFundsStateHash) && await options.funds.reviewStateHashInTransaction(tx, tenant) === input.expectedFundsStateHash, 'The actual funds or correction history changed after bundle review. Review the exact current cash evidence.');
      const replacement = state.replacements.find((candidate) => candidate.id === identity(input.replacementId)); need(replacement, 'This replacement bundle is not in this business.');
      const versions = [...replacement.creditVersionIds, ...replacement.invoiceVersionIds].map((versionId) => state.documents.flatMap((document) => document.versions).find((version) => version.id === versionId)!);
      for (const version of versions) { const reasons = await holds(tx, state, version); need(reasons.length === 0, reasons.join(' ')); }
      for (const version of versions) await issueVersion(tx, version, input.evidenceReference);
      await fundsCommit(tx, state, await load(tx, tenant), operationId, 'replacement', input.fundsPlan, input.expectedFundsStateHash);
      return replacement.id;
    }),
    cancelPrepared: (documentId, reference, requestId, expected) => write('cancel-prepared', { documentId, reference }, requestId, expected, async (tx, state) => {
      const document = state.documents.find((candidate) => candidate.id === identity(documentId)); need(document?.state === 'prepared', 'Issued invoices require linked credits; only prepared documents can be cancelled.');
      const replacementId = document.versions.at(-1)!.payload.replacementId;
      const members = replacementId ? state.documents.filter((candidate) => candidate.versions.at(-1)!.payload.replacementId === replacementId) : [document];
      for (const member of members) { need(member.state === 'prepared', 'A partly issued correction bundle cannot be cancelled.'); await lifecycle(tx, member.id, member.currentVersionId, 'cancelled', reference); }
      return document.id;
    }),
  };
}
