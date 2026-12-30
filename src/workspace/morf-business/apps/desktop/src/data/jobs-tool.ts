import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash, verifyExtrasRules } from './extras-rules';
import { activateBusinessRuleVersion, readBusinessRules, saveBusinessRuleVersion } from './business-rules';
import { createExtrasTool } from './extras-tool';
import { JOB_TRADES, type JobInquiryDetails } from './job-trades';
import { centsToMajor, majorToCents, moneyEvidenceKey } from './money';
import { allocateJobDeposits, depositsForJob, insertJobDeposit, insertJobDepositRefund, jobFundsCheckpointInTransaction, lockJobFundsInTransaction, normalizeRecordedFunds, originalDepositAllocations, readDepositAllocations, readJobDepositLedger, schedulingDepositRequired, type DepositAllocation, type JobDeposits, type RecordedFunds } from './job-deposits';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown> & { id: string };
export type JobStage = 'inquiry' | 'quote' | 'deposit-needed' | 'ready-to-schedule' | 'scheduled' | 'ready-to-invoice' | 'drafted' | 'needs-decision';
export interface JobFollowup {
  id: string; due: string; channel: 'call' | 'email' | 'text' | 'other'; purpose: string; draftText: string;
  status: 'pending' | 'completed' | 'cancelled'; outcomeReference: string | null;
}
export interface JobDraft {
  id: string; payApplicationId: string; title: string; amountCents: number; currency: string; ruleHash: string;
  projectId: string; customerId: string; quoteVersionId: string; acceptanceReference: string; completionReference: string; createdAt: string;
  depositAppliedCents: number; balanceDueCents: number; deposits: DepositAllocation[];
}
export interface JobItem {
  id: string; name: string; number: string; customerId: string | null; customer: string; fingerprint: string; stage: JobStage; reason: string;
  quote: { id: string; bidId: string; revision: number; title: string; scope: string; amountCents: number; currency: string; current: boolean; acceptanceId: string | null; acceptanceReference: string | null; accepted: boolean } | null;
  booking: { id: string; resource: string; start: string; finish: string; depositRequiredCents: number; depositReceivedCents: number } | null;
  completion: { id: string; reference: string } | null; draft: JobDraft | null;
  commercial: boolean | null; purchaseOrder: string; termsReference: string;
  inquiry: JobInquiryDetails | null; followups: JobFollowup[];
  deposits: JobDeposits; depositRequiredCents: number; depositReady: boolean; canRecordDeposit: boolean;
  canQuote: boolean; canAccept: boolean; canSchedule: boolean; canComplete: boolean; canInvoice: boolean;
}
export interface JobsState {
  kept: boolean; checkedAt: string; source: string; ruleHash: string; inputHash: string; commercialPoRequired: boolean; schedulingDepositPercent: number;
  customers: { id: string; name: string }[]; items: JobItem[];
  activity: { id: string; operation: string; summary: string; createdAt: string }[];
}

const clean = (value: string, max = 500): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value.replace(/[\r\n\t]/g, ''))) throw new Error('A valid business value or evidence reference is required.');
  return value.trim();
};
const money = (value: unknown): number => {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Quote amounts must be positive integer USD minor units.');
  return amount;
};
const savedMoney = (value: unknown) => money(majorToCents(value));
const date = (value: string): string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw new Error('Choose a valid job date.');
  return value;
};
const inquiryDetails = (input: JobInquiryDetails): JobInquiryDetails => {
  if (!input || !Object.hasOwn(JOB_TRADES, input.trade)) throw new Error('Choose a supported business trade.');
  return { trade: input.trade, site: clean(input.site, 500), requestSummary: clean(input.requestSummary, 2000), contactInstructions: clean(input.contactInstructions, 500) };
};
const followupChannel = (value: string): JobFollowup['channel'] => {
  if (!['call', 'email', 'text', 'other'].includes(value)) throw new Error('Choose a supported follow-up channel.');
  return value as JobFollowup['channel'];
};
const day = (value: unknown) => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
const timestamp = (value: unknown) => (value instanceof Date ? value : new Date(String(value))).toISOString();
const quoteHash = (project: string, client: string, bid: string, title: string, scope: string, amount: unknown, currency: string) => extrasHash(JSON.stringify([project, client, bid, title, scope, moneyEvidenceKey(amount), currency]));
const SUMMARIES: Record<string, string> = {
  'keep-tool': 'Kept Jobs in Your tools', 'create-inquiry': 'Recorded a customer inquiry', 'revise-quote': 'Saved a quote version',
  'record-acceptance': 'Recorded customer quote evidence', 'set-job-terms': 'Recorded job classification and purchase-order evidence',
  'schedule-job': 'Scheduled accepted work', 'complete-job': 'Recorded completed work', 'prepare-invoice-draft': 'Prepared an invoice draft',
  'activate-rules': 'Changed shared customer-work requirements',
  'record-deposit': 'Recorded received deposit funds', 'record-deposit-refund': 'Recorded returned deposit funds',
  'set-inquiry-details': 'Saved trade intake and contact instructions', 'plan-followup': 'Planned a customer follow-up', 'resolve-followup': 'Recorded a follow-up outcome',
};

/** Named operations on the existing local business records. No model, external send or payment effect. */
export function createJobsTool(store: LocalStore, authorize: WriteAuthorizer) {
  const tenant = store.tenantId;
  const extrasIn = (tx: Sql) => createExtrasTool({ ...store, query: tx.query, transaction: undefined }, async () => ({ allowed: false }));
  async function write(operation: string, requestId: string, values: Record<string, unknown>, perform: (tx: Sql) => Promise<string>): Promise<string> {
    const key = clean(requestId, 120);
    const hash = await extrasHash(JSON.stringify([operation, values]));
    const verdict = await authorize({ entity: 'JobOperation', op: 'insert', values: { operation, requestKey: key, ...values } }, { tenantId: tenant });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'This Jobs operation was denied.');
    if (!store.transaction) throw new Error('Jobs writes require an atomic business store.');
    return store.transaction(async (tx) => {
      await lockJobFundsInTransaction(tx, tenant);
      const [prior] = await tx.query<Row>('SELECT * FROM job_operation_receipts WHERE organization_id = $1 AND request_key = $2', [tenant, key]);
      if (prior) {
        if (prior.operation !== operation || prior.payload_hash !== hash) throw new Error('This request ID belongs to a different Jobs operation or payload.');
        return String(prior.result_id);
      }
      const result = await perform(tx);
      const current = await readBusinessRules(tx, tenant);
      await tx.query(`INSERT INTO job_operation_receipts (id, request_key, operation, payload_hash, result_id, created_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, now(), $5)`, [key, operation, hash, result, tenant]);
      await tx.query(`INSERT INTO living_tool_events (id, tool_slug, operation, subject_id, summary, source_hash, created_at, organization_id)
        SELECT gen_random_uuid(), 'jobs', $1, $2, $3, $4, GREATEST(clock_timestamp(), COALESCE(MAX(created_at) + interval '1 microsecond', clock_timestamp())), $5
        FROM living_tool_events WHERE organization_id = $5 AND tool_slug = 'jobs'`, [operation, values.projectId ?? result, SUMMARIES[operation], current.hash, tenant]);
      return result;
    });
  }
  async function snapshot(tx: Sql): Promise<JobsState> {
    const current = await readBusinessRules(tx, tenant);
    const projects = await tx.query<Row>(`SELECT p.*, c.name AS customer, t.commercial, t.purchase_order, t.evidence_reference AS terms_reference
      FROM projects p LEFT JOIN clients c ON c.id = p.client_id AND c.organization_id = p.organization_id
      LEFT JOIN extra_job_terms t ON t.project_id = p.id AND t.organization_id = p.organization_id
      WHERE p.organization_id = $1 ORDER BY p.name, p.id`, [tenant]);
    const customers = await tx.query<{ id: string; name: string }>('SELECT id, name FROM clients WHERE organization_id = $1 ORDER BY name, id', [tenant]);
    const inquiries = await tx.query<Row>('SELECT * FROM job_inquiries WHERE organization_id = $1', [tenant]);
    const followups = await tx.query<Row>('SELECT * FROM job_followups WHERE organization_id = $1 ORDER BY due_date, created_at, id', [tenant]);
    const depositLedger = await readJobDepositLedger(tx, tenant);
    const depositAllocations = await readDepositAllocations(tx, tenant);
    const bids = await tx.query<Row>('SELECT * FROM bids WHERE organization_id = $1', [tenant]);
    const quotes = await tx.query<Row>('SELECT * FROM job_quote_versions WHERE organization_id = $1 ORDER BY revision DESC, created_at DESC, id DESC', [tenant]);
    const acceptances = await tx.query<Row>('SELECT * FROM job_customer_acceptances WHERE organization_id = $1 ORDER BY recorded_at DESC, id DESC', [tenant]);
    const bookings = await tx.query<Row>(`SELECT b.*, b.created_at::text AS created_at_exact, s.start_date AS task_start, s.finish_date AS task_finish, s.project_id AS task_project, v.contract_source AS booking_rule_source, v.source_hash AS booking_rule_hash
      FROM job_bookings b
      LEFT JOIN job_quote_versions q ON q.id = b.quote_version_id AND q.organization_id = b.organization_id
      LEFT JOIN schedule_tasks s ON s.id = b.schedule_task_id AND s.organization_id = b.organization_id
      LEFT JOIN living_tool_versions v ON v.id = b.rule_version_id AND v.organization_id = b.organization_id WHERE b.organization_id = $1 ORDER BY b.created_at DESC, b.id DESC`, [tenant]);
    for (const booking of bookings) {
      const historicalQuote = quotes.find((quote) => quote.id === booking.quote_version_id);
      const source = String(booking.booking_rule_source ?? '');
      const rules = verifyExtrasRules(source);
      const gross = historicalQuote ? savedMoney(historicalQuote.amount) : 0;
      const required = majorToCents(booking.deposit_required), held = majorToCents(booking.deposit_received);
      const fundsAtBooking = depositsForJob(await readJobDepositLedger(tx, tenant, String(booking.created_at_exact)), String(booking.project_id), historicalQuote ? String(historicalQuote.client_id) : null);
      if (!historicalQuote || historicalQuote.project_id !== booking.project_id || await extrasHash(source) !== booking.booking_rule_hash || required !== schedulingDepositRequired(gross, rules.schedulingDepositPercent) || held < required || held > gross || !fundsAtBooking.customerMatches || held !== fundsAtBooking.totalCents) throw new Error('A saved booking does not match its original deposit requirement and recorded funds. Restore reviewed business records.');
    }
    const completions = await tx.query<Row>('SELECT * FROM job_completions WHERE organization_id = $1', [tenant]);
    const drafts = await tx.query<Row>(`SELECT d.*, v.source_hash, a.evidence_reference AS acceptance_reference, c.evidence_reference AS completion_reference,
      p.amount_due AS pay_amount, p.work_completed_amount AS pay_work, p.project_id AS pay_project, p.currency AS pay_currency FROM job_invoice_drafts d
      JOIN living_tool_versions v ON v.id = d.rule_version_id AND v.organization_id = d.organization_id
      JOIN job_customer_acceptances a ON a.id = d.acceptance_id AND a.organization_id = d.organization_id
      JOIN job_completions c ON c.id = d.completion_id AND c.organization_id = d.organization_id
      LEFT JOIN pay_applications p ON p.id = d.pay_application_id AND p.organization_id = d.organization_id WHERE d.organization_id = $1`, [tenant]);
    const items: JobItem[] = [];
    for (const p of projects) {
      const intake = inquiries.find((row) => row.project_id === p.id);
      const inquiry = intake ? inquiryDetails({ trade: String(intake.trade) as JobInquiryDetails['trade'], site: String(intake.site), requestSummary: String(intake.request_summary), contactInstructions: String(intake.contact_instructions) }) : null;
      const pendingAndPast = followups.filter((row) => row.project_id === p.id).map((row): JobFollowup => {
        if (!['pending', 'completed', 'cancelled'].includes(String(row.status)) || (row.status !== 'pending' && !row.outcome_reference)) throw new Error('A saved follow-up has an unresolved outcome. Review its business records.');
        return { id: row.id, due: date(day(row.due_date)), channel: followupChannel(String(row.channel)), purpose: clean(String(row.purpose)), draftText: String(row.draft_text), status: row.status as JobFollowup['status'], outcomeReference: row.outcome_reference ? String(row.outcome_reference) : null };
      });
      const q = quotes.find((row) => row.project_id === p.id);
      const bid = q ? bids.find((row) => row.id === q.bid_id) : undefined;
      const acceptance = q ? acceptances.find((row) => row.quote_version_id === q.id) : undefined;
      const booking = bookings.find((row) => row.project_id === p.id);
      const completion = completions.find((row) => row.project_id === p.id);
      const draft = drafts.find((row) => row.project_id === p.id);
      let exact = false;
      let quoteCents = 0;
      if (q) { try { quoteCents = savedMoney(q.amount); } catch { quoteCents = 0; } }
      if (q && bid && p.customer && bid.client_id === p.client_id && bid.project_id === p.id && q.client_id === p.client_id && q.currency === 'USD' && bid.status !== 'lost') {
        const captured = await quoteHash(p.id, String(q.client_id), String(q.bid_id), String(q.title), String(q.scope), q.amount, String(q.currency));
        exact = captured === q.work_fingerprint && captured === await quoteHash(p.id, String(p.client_id), bid.id, String(bid.title), String(bid.scope_summary ?? ''), bid.bid_amount, String(bid.currency));
        if (!quoteCents) exact = false;
      }
      const accepted = exact && acceptance?.accepted === true;
      const deposits = depositsForJob(depositLedger, p.id, p.client_id ? String(p.client_id) : null);
      const moneyResolved = deposits.customerMatches && deposits.totalCents <= quoteCents;
      const depositRequiredCents = schedulingDepositRequired(quoteCents, current.rules.schedulingDepositPercent);
      const depositReady = moneyResolved && deposits.totalCents >= depositRequiredCents;
      const terms = !current.rules.commercialPoRequired || p.commercial === false || p.commercial === true && Boolean(String(p.purchase_order ?? '').trim() && String(p.terms_reference ?? '').trim());
      const bookingEvidence = booking ? acceptances.find((row) => row.id === booking.acceptance_id) : undefined;
      const booked = !!booking && booking.quote_version_id === q?.id && bookingEvidence?.accepted === true && bookingEvidence.quote_version_id === booking.quote_version_id && booking.task_project === p.id && day(booking.start_date) <= day(booking.finish_date) && day(booking.start_date) === day(booking.task_start) && day(booking.finish_date) === day(booking.task_finish);
      const completed = !!completion && booked && completion.booking_id === booking?.id && completion.quote_version_id === q?.id;
      let stage: JobStage = !q ? 'inquiry' : !accepted ? 'quote' : !booking ? 'ready-to-schedule' : !completion ? 'scheduled' : 'ready-to-invoice';
      let reason = !q ? 'Prepare a quote for this customer inquiry.' : !accepted ? 'Record customer acceptance of the exact current quote before scheduling.' : !booking ? 'Accepted work is ready to schedule.' : !completion ? 'Record completed work before preparing an invoice.' : 'Completed, accepted work is ready for invoice preparation.';
      if (!p.customer) { stage = 'needs-decision'; reason = 'Resolve this job’s customer identity before continuing.'; }
      else if (q && !exact) { stage = 'needs-decision'; reason = 'The current quote changed or its identity is unresolved. Save and accept a fresh quote version.'; }
      else if (accepted && !terms) { stage = 'needs-decision'; reason = 'Classify this job and record commercial purchase-order evidence before scheduling or invoice preparation.'; }
      else if (!moneyResolved) { stage = 'needs-decision'; reason = 'Recorded deposits exceed this quote or belong to a different customer. Review the funds and quote before continuing.'; }
      else if (accepted && !booking && !depositReady) { stage = 'deposit-needed'; reason = 'Record the required received deposit before scheduling this accepted job.'; }
      else if (accepted && booking && !booked) { stage = 'needs-decision'; reason = 'The quote or schedule changed. Review and schedule the accepted work again.'; }
      else if (completion && !completed) { stage = 'needs-decision'; reason = 'Completed work no longer matches the current booking and quote. Review its history before billing.'; }
      if (draft) {
        const originalQuote = quotes.find((row) => row.id === draft.quote_version_id);
        const originalAcceptance = acceptances.find((row) => row.id === draft.acceptance_id);
        const originalCompletion = completions.find((row) => row.id === draft.completion_id);
        const applied = majorToCents(draft.deposit_applied), balance = savedMoney(draft.amount) - applied;
        if (applied < 0 || balance < 0) throw new Error('The saved invoice deposit exceeds its original quote.');
        originalDepositAllocations(depositAllocations, draft.id, p.id, String(originalQuote?.client_id), applied);
        if (!originalQuote || originalQuote.project_id !== p.id || originalAcceptance?.quote_version_id !== originalQuote.id || originalAcceptance.accepted !== true
          || originalCompletion?.project_id !== p.id || originalCompletion.quote_version_id !== originalQuote.id || draft.title !== originalQuote.title
          || moneyEvidenceKey(draft.amount) !== moneyEvidenceKey(originalQuote.amount) || draft.currency !== originalQuote.currency || draft.work_fingerprint !== originalQuote.work_fingerprint) {
          throw new Error('The saved job invoice draft does not match its original quote and evidence. Restore reviewed business records before continuing.');
        }
        const intact = accepted && terms && completed && moneyResolved && deposits.totalCents === applied && draft.quote_version_id === q?.id && draft.work_fingerprint === q?.work_fingerprint && majorToCents(draft.pay_amount) === balance && moneyEvidenceKey(draft.pay_work) === moneyEvidenceKey(draft.amount) && draft.pay_project === p.id && draft.pay_currency === draft.currency;
        stage = intact ? 'drafted' : 'needs-decision';
        reason = intact ? 'One persisted invoice draft exists. Nothing has been sent or charged.' : 'Existing invoice draft needs review. Its original work, amount and evidence were preserved.';
      }
      const fingerprint = await extrasHash(JSON.stringify([p, q, bid, acceptance, booking, completion, draft, intake, pendingAndPast, deposits, current.hash]));
      items.push({ id: p.id, name: String(p.name), number: String(p.job_number), customerId: p.client_id ? String(p.client_id) : null, customer: String(p.customer ?? 'Unresolved customer'), fingerprint, stage, reason,
        quote: q ? { id: q.id, bidId: String(q.bid_id), revision: Number(q.revision), title: String(q.title), scope: String(q.scope), amountCents: quoteCents, currency: String(q.currency), current: exact, acceptanceId: acceptance?.id ?? null, acceptanceReference: acceptance ? String(acceptance.evidence_reference) : null, accepted } : null,
        booking: booking ? { id: booking.id, resource: String(booking.resource), start: day(booking.start_date), finish: day(booking.finish_date), depositRequiredCents: majorToCents(booking.deposit_required), depositReceivedCents: majorToCents(booking.deposit_received) } : null,
        completion: completion ? { id: completion.id, reference: String(completion.evidence_reference) } : null,
        draft: draft ? { id: draft.id, projectId: p.id, customerId: String(quotes.find((row) => row.id === draft.quote_version_id)!.client_id), payApplicationId: String(draft.pay_application_id), title: String(draft.title), amountCents: savedMoney(draft.amount), depositAppliedCents: majorToCents(draft.deposit_applied), balanceDueCents: savedMoney(draft.amount) - majorToCents(draft.deposit_applied), deposits: depositAllocations.filter((row) => row.draftId === draft.id), currency: String(draft.currency), ruleHash: String(draft.source_hash), quoteVersionId: String(draft.quote_version_id), acceptanceReference: String(draft.acceptance_reference), completionReference: String(draft.completion_reference), createdAt: timestamp(draft.created_at) } : null,
        commercial: typeof p.commercial === 'boolean' ? p.commercial : null, purchaseOrder: String(p.purchase_order ?? ''), termsReference: String(p.terms_reference ?? ''),
        inquiry, followups: pendingAndPast, deposits, depositRequiredCents, depositReady,
        canRecordDeposit: accepted && moneyResolved && !draft && deposits.totalCents < quoteCents,
        canQuote: !!p.customer && !completion && !draft, canAccept: exact, canSchedule: accepted && terms && depositReady && !completion && !draft,
        canComplete: accepted && booked && moneyResolved && !completion && !draft, canInvoice: accepted && terms && completed && moneyResolved && !draft });
    }
    const extraState = await extrasIn(tx).read();
    const activity = await tx.query<Row>(`SELECT * FROM living_tool_events WHERE organization_id = $1 AND tool_slug = 'jobs' ORDER BY created_at DESC, id DESC LIMIT 200`, [tenant]);
    return { kept: current.kept.includes('jobs'), checkedAt: new Date().toISOString(), source: current.source, ruleHash: current.hash, inputHash: extraState.inputHash, commercialPoRequired: current.rules.commercialPoRequired, schedulingDepositPercent: current.rules.schedulingDepositPercent, customers, items,
      activity: activity.map((row) => ({ id: row.id, operation: String(row.operation), summary: String(row.summary), createdAt: timestamp(row.created_at) })) };
  }
  const read = () => store.transaction ? store.transaction(snapshot) : snapshot(store);
  async function item(tx: Sql, projectId: string, expected?: string) {
    const found = (await snapshot(tx)).items.find((row) => row.id === projectId);
    if (!found) throw new Error('This job is not available in this business.');
    if (expected && found.fingerprint !== expected) throw new Error('This job changed. Review its current records before continuing.');
    return found;
  }
  const version = async (tx: Sql) => { const current = await readBusinessRules(tx, tenant); return saveBusinessRuleVersion(tx, tenant, current.source, 'Customer acceptance and purchase-order requirements for Jobs and Extras'); };
  async function saveInquiry(tx: Sql, projectId: string, details: JobInquiryDetails) {
    return (await tx.query<{ id: string }>(`INSERT INTO job_inquiries (id, project_id, trade, site, request_summary, contact_instructions, organization_id)
      VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6) ON CONFLICT (organization_id, project_id) DO UPDATE SET trade = EXCLUDED.trade, site = EXCLUDED.site, request_summary = EXCLUDED.request_summary, contact_instructions = EXCLUDED.contact_instructions RETURNING id`, [projectId, details.trade, details.site, details.requestSummary, details.contactInstructions, tenant]))[0]!.id;
  }
  function createInquiry(input: { customerId?: string; customerName?: string; name: string; number: string; details?: JobInquiryDetails }, requestId: string) {
    const name = clean(input.name, 200), number = clean(input.number, 80);
    const details = input.details ? inquiryDetails(input.details) : null;
    if (Boolean(input.customerId) === Boolean(input.customerName)) throw new Error('Choose one existing customer or explicitly identify a new customer.');
    const customerId = input.customerId ? clean(input.customerId, 100) : null;
    const customerName = input.customerName ? clean(input.customerName, 200) : null;
    return write('create-inquiry', requestId, { name, number, customerId, customerName, details }, async (tx) => {
      if ((await tx.query('SELECT id FROM projects WHERE organization_id = $1 AND lower(job_number) = lower($2)', [tenant, number])).length) throw new Error('This job number already exists. Open that job or choose a distinct number.');
      let clientId = customerId;
      if (clientId) { if (!(await tx.query('SELECT id FROM clients WHERE organization_id = $1 AND id = $2', [tenant, clientId])).length) throw new Error('This customer is not available in this business.'); }
      else clientId = (await tx.query<{ id: string }>('INSERT INTO clients (id, name, organization_id) VALUES (gen_random_uuid(), $1, $2) RETURNING id', [customerName, tenant]))[0]!.id;
      const id = (await tx.query<{ id: string }>('INSERT INTO projects (id, name, job_number, client_id, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING id', [name, number, clientId, tenant]))[0]!.id;
      if (details) await saveInquiry(tx, id, details);
      return id;
    });
  }
  function setInquiryDetails(projectId: string, input: JobInquiryDetails, requestId: string, expected?: string) {
    const details = inquiryDetails(input);
    return write('set-inquiry-details', requestId, { projectId, details, expected }, async (tx) => {
      await item(tx, projectId, expected);
      return saveInquiry(tx, projectId, details);
    });
  }
  function planFollowup(projectId: string, input: { due: string; channel: JobFollowup['channel']; purpose: string; draftText: string }, requestId: string, expected?: string) {
    const due = date(input.due), channel = followupChannel(input.channel), purpose = clean(input.purpose);
    if (typeof input.draftText !== 'string') throw new Error('Enter follow-up text or leave it empty.');
    const draftText = input.draftText.trim() ? clean(input.draftText, 4000) : '';
    return write('plan-followup', requestId, { projectId, due, channel, purpose, draftText, expected }, async (tx) => {
      await item(tx, projectId, expected);
      return (await tx.query<{ id: string }>(`INSERT INTO job_followups (id, project_id, due_date, channel, purpose, draft_text, status, created_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'pending', clock_timestamp(), $6) RETURNING id`, [projectId, due, channel, purpose, draftText, tenant]))[0]!.id;
    });
  }
  function resolveFollowup(projectId: string, followupId: string, outcome: 'completed' | 'cancelled', reference: string, requestId: string) {
    const evidence = clean(reference);
    if (!['completed', 'cancelled'].includes(outcome)) throw new Error('Choose a completed or cancelled follow-up outcome.');
    return write('resolve-followup', requestId, { projectId, followupId, outcome, evidence }, async (tx) => {
      await item(tx, projectId);
      const [followup] = await tx.query<Row>('SELECT * FROM job_followups WHERE id = $1 AND project_id = $2 AND organization_id = $3', [followupId, projectId, tenant]);
      if (!followup) throw new Error('This follow-up is not available for this job.');
      if (followup.status !== 'pending') {
        if (followup.status === outcome && followup.outcome_reference === evidence) return followup.id;
        throw new Error('This follow-up already has a recorded outcome. Add a new follow-up instead.');
      }
      await tx.query('UPDATE job_followups SET status = $1, outcome_reference = $2, resolved_at = clock_timestamp() WHERE id = $3 AND project_id = $4 AND organization_id = $5', [outcome, evidence, followupId, projectId, tenant]);
      return followup.id;
    });
  }
  function reviseQuote(projectId: string, input: { title: string; scope: string; amountCents: number }, requestId: string, expected?: string) {
    if (typeof input.amountCents !== 'number') throw new Error('Quote amounts must be integer USD minor units.');
    const title = clean(input.title, 200), scope = clean(input.scope, 2000), amount = money(input.amountCents);
    const storedAmount = centsToMajor(amount);
    return write('revise-quote', requestId, { projectId, title, scope, amount, expected }, async (tx) => {
      const job = await item(tx, projectId, expected);
      if (!job.canQuote || !job.customerId) throw new Error('This job cannot accept a revised quote. Review completed or billed work separately.');
      let bidId = job.quote?.bidId;
      if (bidId) await tx.query(`UPDATE bids SET title = $1, scope_summary = $2, bid_amount = $3, currency = 'USD', status = 'drafting', client_id = $4 WHERE id = $5 AND organization_id = $6`, [title, scope, storedAmount, job.customerId, bidId, tenant]);
      else bidId = (await tx.query<{ id: string }>(`INSERT INTO bids (id, title, scope_summary, bid_amount, currency, client_id, project_id, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, 'USD', $4, $5, $6) RETURNING id`, [title, scope, storedAmount, job.customerId, projectId, tenant]))[0]!.id;
      const revision = (job.quote?.revision ?? 0) + 1;
      const fingerprint = await quoteHash(projectId, job.customerId, bidId, title, scope, storedAmount, 'USD');
      return (await tx.query<{ id: string }>(`INSERT INTO job_quote_versions (id, version_key, revision, bid_id, project_id, client_id, title, scope, amount, currency, work_fingerprint, created_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'USD', $9, clock_timestamp(), $10) RETURNING id`, [`${projectId}:${revision}`, revision, bidId, projectId, job.customerId, title, scope, storedAmount, fingerprint, tenant]))[0]!.id;
    });
  }
  function recordAcceptance(projectId: string, reference: string, accepted: boolean, requestId: string, expected?: string) {
    const evidence = clean(reference);
    if (typeof accepted !== 'boolean') throw new Error('Choose an explicit customer decision.');
    return write('record-acceptance', requestId, { projectId, evidence, accepted, expected }, async (tx) => {
      const job = await item(tx, projectId, expected);
      if (!job.canAccept || !job.quote) throw new Error('Customer acceptance requires the exact current quote version.');
      const id = (await tx.query<{ id: string }>(`INSERT INTO job_customer_acceptances (id, quote_version_id, evidence_reference, accepted, recorded_at, organization_id)
        SELECT gen_random_uuid(), $1, $2, $3, GREATEST(clock_timestamp(), COALESCE(MAX(recorded_at) + interval '1 microsecond', clock_timestamp())), $4 FROM job_customer_acceptances WHERE organization_id = $4 AND quote_version_id = $1 RETURNING id`, [job.quote.id, evidence, accepted, tenant]))[0]!.id;
      if (accepted) {
        await tx.query(`UPDATE bids SET status = 'submitted' WHERE id = $1 AND organization_id = $2 AND status = 'drafting'`, [job.quote.bidId, tenant]);
        await tx.query(`UPDATE bids SET status = 'won' WHERE id = $1 AND organization_id = $2 AND status = 'submitted'`, [job.quote.bidId, tenant]);
        await tx.query(`UPDATE projects SET status = 'awarded', contract_value = $1 WHERE id = $2 AND organization_id = $3 AND status = 'bidding'`, [centsToMajor(job.quote.amountCents), projectId, tenant]);
      }
      return id;
    });
  }
  function setJobTerms(projectId: string, commercial: boolean, purchaseOrder: string, reference: string, requestId: string) {
    if (typeof commercial !== 'boolean' || typeof purchaseOrder !== 'string') throw new Error('Choose commercial or residential job terms and a valid purchase order.');
    const evidence = clean(reference), po = purchaseOrder.trim() ? clean(purchaseOrder, 150) : '';
    return write('set-job-terms', requestId, { projectId, commercial, po, evidence }, async (tx) => {
      await item(tx, projectId);
      return (await tx.query<{ id: string }>(`INSERT INTO extra_job_terms (id, project_id, commercial, purchase_order, evidence_reference, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5)
        ON CONFLICT (organization_id, project_id) DO UPDATE SET commercial = EXCLUDED.commercial, purchase_order = EXCLUDED.purchase_order, evidence_reference = EXCLUDED.evidence_reference RETURNING id`, [projectId, commercial, po || null, evidence, tenant]))[0]!.id;
    });
  }
  function recordDeposit(projectId: string, input: RecordedFunds, requestId: string, expected?: string) {
    const funds = normalizeRecordedFunds(input);
    return write('record-deposit', requestId, { projectId, funds, expected }, async (tx) => {
      const job = await item(tx, projectId, expected);
      return insertJobDeposit(tx, tenant, projectId, job.customerId, funds, job.canRecordDeposit, (job.quote?.amountCents ?? 0) - job.deposits.totalCents);
    });
  }
  function recordDepositRefund(projectId: string, depositId: string, input: RecordedFunds, requestId: string) {
    const funds = normalizeRecordedFunds(input);
    return write('record-deposit-refund', requestId, { projectId, depositId, funds }, async (tx) => {
      const job = await item(tx, projectId);
      return insertJobDepositRefund(tx, tenant, job.deposits.receipts.find((row) => row.id === depositId), funds);
    });
  }
  function scheduleJob(projectId: string, input: { start: string; finish: string; resource: string }, requestId: string, expected?: string) {
    const start = date(input.start), finish = date(input.finish), resource = clean(input.resource, 120).normalize('NFKC').toLocaleLowerCase('en-US');
    if (finish < start) throw new Error('The finish date must be on or after the start date.');
    return write('schedule-job', requestId, { projectId, start, finish, resource, expected }, async (tx) => {
      const job = await item(tx, projectId, expected);
      if (job.quote?.accepted && !job.depositReady) throw new Error('The required received deposit or its customer identity is unresolved. Review funds before scheduling.');
      if (!job.canSchedule || !job.quote?.acceptanceId) throw new Error(job.reason);
      const conflict = await tx.query(`SELECT id FROM (SELECT DISTINCT ON (project_id) * FROM job_bookings WHERE organization_id = $1 ORDER BY project_id, created_at DESC, id DESC) b
        WHERE project_id <> $2 AND resource = $3 AND start_date <= $4::date AND finish_date >= $5::date`, [tenant, projectId, resource, finish, start]);
      if (conflict.length) throw new Error('That resource already has a Jobs booking in this date range. Choose another resource or dates.');
      const current = await version(tx);
      const checkpoint = await jobFundsCheckpointInTransaction(tx, tenant);
      let taskId: string;
      const [prior] = await tx.query<Row>('SELECT schedule_task_id FROM job_bookings WHERE organization_id = $1 AND project_id = $2 ORDER BY created_at DESC, id DESC LIMIT 1', [tenant, projectId]);
      if (prior) {
        taskId = String(prior.schedule_task_id);
        const updated = await tx.query('UPDATE schedule_tasks SET name = $1, start_date = $2, finish_date = $3 WHERE id = $4 AND organization_id = $5 AND project_id = $6 RETURNING id', [job.quote.title, start, finish, taskId, tenant, projectId]);
        if (!updated.length) throw new Error('The linked schedule record changed. Resolve its job identity before rescheduling.');
      } else taskId = (await tx.query<{ id: string }>('INSERT INTO schedule_tasks (id, name, start_date, finish_date, percent_complete, project_id, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, 0, $4, $5) RETURNING id', [job.quote.title, start, finish, projectId, tenant]))[0]!.id;
      const bookingId = (await tx.query<{ id: string }>(`INSERT INTO job_bookings (id, project_id, quote_version_id, acceptance_id, schedule_task_id, resource, start_date, finish_date, rule_version_id, deposit_required, deposit_received, created_at, organization_id)
        SELECT gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, GREATEST($12::timestamptz, COALESCE(MAX(created_at) + interval '1 microsecond', $12::timestamptz)), $11
        FROM job_bookings WHERE organization_id = $11 AND project_id = $1 RETURNING id`, [projectId, job.quote.id, job.quote.acceptanceId, taskId, resource, start, finish, current.id, centsToMajor(job.depositRequiredCents), centsToMajor(job.deposits.totalCents), tenant, checkpoint]))[0]!.id;
      await tx.query(`UPDATE projects SET status = 'active' WHERE id = $1 AND organization_id = $2 AND status = 'awarded'`, [projectId, tenant]);
      return bookingId;
    });
  }
  function completeJob(projectId: string, reference: string, requestId: string, expected?: string) {
    const evidence = clean(reference);
    return write('complete-job', requestId, { projectId, evidence, expected }, async (tx) => {
      const job = await item(tx, projectId, expected);
      if (!job.canComplete || !job.booking || !job.quote) throw new Error('Complete the current accepted and scheduled work before recording completion.');
      const completionId = (await tx.query<{ id: string }>(`INSERT INTO job_completions (id, project_id, booking_id, quote_version_id, evidence_reference, completed_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, clock_timestamp(), $5) RETURNING id`, [projectId, job.booking.id, job.quote.id, evidence, tenant]))[0]!.id;
      await tx.query('UPDATE schedule_tasks SET percent_complete = 100 WHERE organization_id = $1 AND id = (SELECT schedule_task_id FROM job_bookings WHERE organization_id = $1 AND id = $2)', [tenant, job.booking.id]);
      await tx.query(`UPDATE projects SET status = 'closeout' WHERE id = $1 AND organization_id = $2 AND status = 'active'`, [projectId, tenant]);
      await tx.query(`UPDATE projects SET status = 'complete' WHERE id = $1 AND organization_id = $2 AND status = 'closeout'`, [projectId, tenant]);
      return completionId;
    });
  }
  function prepareInvoiceDraft(projectId: string, requestId: string, expected?: string) {
    return write('prepare-invoice-draft', requestId, { projectId, expected }, async (tx) => {
      const job = await item(tx, projectId, expected);
      if (job.draft) { if (job.stage !== 'drafted') throw new Error(job.reason); return job.draft.id; }
      if (!job.canInvoice || !job.quote?.acceptanceId || !job.completion) throw new Error(job.reason);
      const current = await version(tx);
      const applied = job.deposits.totalCents, balance = job.quote.amountCents - applied;
      const checkpoint = await jobFundsCheckpointInTransaction(tx, tenant);
      const application = (await tx.query<{ id: string }>(`INSERT INTO pay_applications (id, period_end_date, application_number, work_completed_amount, stored_materials_amount, retainage_amount, amount_due, project_id, organization_id)
        VALUES (gen_random_uuid(), CURRENT_DATE, $1, $2, 0, 0, $3, $4, $5) RETURNING id`, [`Draft ${job.number}`, centsToMajor(job.quote.amountCents), centsToMajor(balance), projectId, tenant]))[0]!;
      const draftId = (await tx.query<{ id: string }>(`INSERT INTO job_invoice_drafts (id, project_id, quote_version_id, acceptance_id, completion_id, pay_application_id, title, amount, deposit_applied, currency, work_fingerprint, rule_version_id, created_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, 'USD', $9, $10, $12::timestamptz, $11) RETURNING id`, [projectId, job.quote.id, job.quote.acceptanceId, job.completion.id, application.id, job.quote.title, centsToMajor(job.quote.amountCents), centsToMajor(applied), (await tx.query<Row>('SELECT work_fingerprint FROM job_quote_versions WHERE id = $1 AND organization_id = $2', [job.quote.id, tenant]))[0]!.work_fingerprint, current.id, tenant, checkpoint]))[0]!.id;
      await allocateJobDeposits(tx, tenant, draftId, job.deposits);
      return draftId;
    });
  }
  const keep = (requestId: string) => write('keep-tool', requestId, {}, async (tx) => {
    const current = await version(tx);
    await tx.query(`INSERT INTO living_tools (id, slug, name, active_version_id, organization_id) VALUES (gen_random_uuid(), 'jobs', 'Jobs', $1, $2) ON CONFLICT (organization_id, slug) DO NOTHING`, [current.id, tenant]);
    return current.source_hash;
  });
  const preview = (source: string) => { verifyExtrasRules(source); return store.transaction ? store.transaction((tx) => extrasIn(tx).preview(source)) : extrasIn(store).preview(source); };
  function activate(source: string, baseHash: string, inputHash: string, requestId: string) {
    verifyExtrasRules(source);
    return write('activate-rules', requestId, { source, baseHash, inputHash }, async (tx) => {
      const current = await readBusinessRules(tx, tenant);
      if (!current.kept.includes('jobs')) throw new Error('Keep Jobs before changing its rules.');
      if (current.hash !== baseHash || (await extrasIn(tx).read()).inputHash !== inputHash) throw new Error('Rules or work changed. Preview current Jobs and Extras again.');
      const saved = await saveBusinessRuleVersion(tx, tenant, source, 'Changed scheduling and invoice purchase-order requirements');
      await activateBusinessRuleVersion(tx, tenant, saved.id);
      return saved.source_hash;
    });
  }
  return { read, createInquiry, setInquiryDetails, planFollowup, resolveFollowup, recordDeposit, recordDepositRefund, reviseQuote, recordAcceptance, setJobTerms, scheduleJob, completeJob, prepareInvoiceDraft, keep, preview, activate };
}
export type JobsTool = ReturnType<typeof createJobsTool>;
