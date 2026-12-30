import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash, verifyExtrasRules, type ExtrasRules } from './extras-rules';
import { activateBusinessRuleVersion, jobPolicyInputHash, previewJobPolicyImpact, readBusinessRules, saveBusinessRuleVersion } from './business-rules';
import { centsToMajor, majorToCents, moneyEvidenceKey } from './money';
import { validateExtraInvoiceRecords } from './extra-invoice-ledger';
import { lockJobFundsInTransaction } from './job-deposits';

type Sql = Pick<LocalStore, 'query'>;
export type ExtraGroup = 'waiting' | 'ready' | 'allocated' | 'needs-decision';
export interface ExtraDraft {
  id: string;
  extraId: string;
  title: string;
  amountCents: number;
  currency: string;
  ruleHash: string;
  createdAt: string;
  acceptanceId: string;
  acceptanceReference: string;
}
export interface ExtraItem {
  id: string;
  title: string;
  projectId: string;
  job: string;
  amountCents: number;
  currency: string;
  fingerprint: string;
  group: ExtraGroup;
  reason: string;
  evidence: string | null;
  evidenceId: string | null;
  commercial: boolean | null;
  purchaseOrder: string | null;
  termsReference: string | null;
  draft: ExtraDraft | null;
  sources: { name: string; file: string; sourceId: string; fileHash: string; importedAt: string; unbilledReference: string }[];
}
export interface ExtrasState {
  kept: boolean;
  checkedAt: string;
  source: string;
  ruleHash: string;
  inputHash: string;
  rules: ExtrasRules;
  items: ExtraItem[];
  jobs: { id: string; name: string; number: string }[];
  history: { hash: string; summary: string; createdAt: string }[];
  activity: { id: string; operation: string; subjectId: string | null; summary: string; ruleHash: string; createdAt: string }[];
}
interface WorkRow { id: string; title: string; amount: string | number; currency: string; status: string; project_id: string; job: string | null; commercial: boolean | null; purchase_order: string | null; po_evidence: string | null }
interface Evidence { id: string; work_fingerprint: string; evidence_reference: string; accepted_amount: string | number; accepted: boolean }
interface Version { id: string; source_hash: string; contract_source: string }
interface DraftRow { id: string; change_order_id: string; title: string; amount: string | number; currency: string; work_fingerprint: string; rule_hash: string; created_at: string | Date; acceptance_id: string; acceptance_reference: string }

const text = (value: string, max: number) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('A valid reference or request ID is required.');
  return value.trim();
};
const money = (value: unknown): number => {
  const amount = typeof value === 'number' ? value : NaN;
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('The extra needs a positive amount in integer minor units.');
  return amount;
};
const savedMoney = (value: string | number) => money(majorToCents(value));
const draftOf = (row: DraftRow): ExtraDraft => ({ id: row.id, extraId: row.change_order_id, title: row.title, amountCents: savedMoney(row.amount), currency: row.currency, ruleHash: row.rule_hash, createdAt: new Date(row.created_at).toISOString(), acceptanceId: row.acceptance_id, acceptanceReference: row.acceptance_reference });
const fingerprint = (row: WorkRow) => extrasHash(JSON.stringify([row.id, row.project_id, row.title, moneyEvidenceKey(row.amount), row.currency]));
const OPERATION_SUMMARIES: Record<string, string> = {
  'keep-tool': 'Kept Extras in Your tools', 'record-extra': 'Recorded extra work',
  'record-customer-evidence': 'Recorded customer evidence', 'prepare-invoice-draft': 'Prepared or recovered an invoice draft',
  'activate-rules': 'Activated an Extras rule version', 'record-job-terms': 'Recorded job classification and purchase order evidence',
};

/** Real SQL, no model. All derived records share the current business store and tenant. */
export function createExtrasTool(store: LocalStore, authorize: WriteAuthorizer) {
  const tenant = store.tenantId;
  async function write<T>(operation: string, values: Record<string, unknown>, perform: (tx: Sql) => Promise<T>): Promise<T> {
    const verdict = await authorize({ entity: 'ExtrasOperation', op: 'insert', values: { operation, ...values } }, { tenantId: tenant });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'This Extras operation was denied.');
    if (!store.transaction) throw new Error('Extras writes require an atomic business store.');
    return store.transaction(async (tx) => {
      await lockJobFundsInTransaction(tx, tenant);
      const result = await perform(tx);
      const current = await active(tx);
      const subjectId = values.extraId ?? values.projectId ?? (operation === 'record-extra' ? result : null);
      await tx.query(`INSERT INTO living_tool_events (id, tool_slug, operation, subject_id, summary, source_hash, created_at, organization_id)
        SELECT gen_random_uuid(), 'extras', $1, $2, $3, $4,
          GREATEST(clock_timestamp(), COALESCE(MAX(created_at) + interval '1 microsecond', clock_timestamp())), $5
        FROM living_tool_events WHERE organization_id = $5 AND tool_slug = 'extras'`, [operation, subjectId, OPERATION_SUMMARIES[operation], current.hash, tenant]);
      return result;
    });
  }
  async function active(tx: Sql): Promise<{ source: string; hash: string; rules: ExtrasRules; kept: boolean }> {
    const current = await readBusinessRules(tx, tenant);
    return { ...current, kept: current.kept.includes('extras') };
  }
  async function versionFor(tx: Sql, source: string, summary: string): Promise<Version> {
    return saveBusinessRuleVersion(tx, tenant, source, summary);
  }
  async function work(tx: Sql, id?: string): Promise<WorkRow[]> {
    return tx.query<WorkRow>(`SELECT c.id, c.title, c.amount, c.currency, c.status, c.project_id, p.name AS job,
      t.commercial, t.purchase_order, t.evidence_reference AS po_evidence FROM change_orders c
      LEFT JOIN projects p ON p.id = c.project_id AND p.organization_id = c.organization_id
      LEFT JOIN extra_job_terms t ON t.project_id = c.project_id AND t.organization_id = c.organization_id
      WHERE c.organization_id = $1 ${id ? 'AND c.id = $2' : ''} ORDER BY c.title, c.id`, id ? [tenant, id] : [tenant]);
  }
  async function inspect(tx: Sql, row: WorkRow, rules: ExtrasRules): Promise<ExtraItem> {
    const hash = await fingerprint(row);
    const [evidence] = await tx.query<Evidence>(`SELECT id, work_fingerprint, evidence_reference, accepted_amount, accepted FROM extra_customer_acceptances WHERE organization_id = $1 AND change_order_id = $2 ORDER BY recorded_at DESC, id DESC LIMIT 1`, [tenant, row.id]);
    const [draftRow] = await tx.query<DraftRow>(`SELECT d.*, v.source_hash AS rule_hash, e.id AS acceptance_id, e.evidence_reference AS acceptance_reference FROM extra_draft_allocations a
      JOIN extra_invoice_drafts d ON d.id = a.draft_id AND d.organization_id = a.organization_id
      JOIN living_tool_versions v ON v.id = d.rule_version_id AND v.organization_id = d.organization_id
      JOIN extra_customer_acceptances e ON e.id = a.acceptance_id AND e.organization_id = a.organization_id
      WHERE a.organization_id = $1 AND a.change_order_id = $2`, [tenant, row.id]);
    const sources = await tx.query<{ source: string; source_id: string; file_name: string; file_hash: string; imported_at: string | Date; unbilled_review_reference: string }>(`SELECT s.source, s.source_id, b.file_name, b.file_hash, b.imported_at, b.unbilled_review_reference
      FROM business_source_records s JOIN business_import_batches b ON b.id = s.batch_id AND b.organization_id = s.organization_id
      WHERE s.organization_id = $1 AND s.entity = 'ChangeOrder' AND s.target_id = $2 ORDER BY s.source, s.source_id`, [tenant, row.id]);
    let reason = '';
    let group: ExtraGroup = 'ready';
    let amount = 0;
    try { amount = savedMoney(row.amount); } catch { reason = 'A positive, exact amount is required.'; }
    if (!amount) reason = 'A positive, exact amount is required.';
    else if (!row.job) reason = 'The job identity needs resolving.';
    else if (row.currency !== 'USD') reason = 'This first Extras tool supports USD records only.';
    else if (rules.excludedStatuses.includes(row.status)) reason = 'This work is excluded by the current rule.';
    else if (!evidence || evidence.work_fingerprint !== hash || !evidence.evidence_reference.trim() || moneyEvidenceKey(evidence.accepted_amount) !== String(amount)) reason = 'Customer acceptance of this exact work and amount is required.';
    else if (!evidence.accepted) { reason = 'Waiting for the customer response recorded in the evidence reference.'; group = 'waiting'; }
    else if (rules.commercialPoRequired && row.commercial === null) reason = 'Classify this job as commercial or residential before preparing a draft.';
    else if (rules.commercialPoRequired && row.commercial && (!row.purchase_order?.trim() || !row.po_evidence?.trim())) reason = 'Commercial jobs need a purchase order and its evidence reference.';
    if (reason && group !== 'waiting') group = 'needs-decision';
    const draft = draftRow ? draftOf(draftRow) : null;
    if (draft && draftRow) {
      if (draftRow.work_fingerprint !== hash || reason) { group = 'needs-decision'; reason = 'Existing draft needs review: its work or current eligibility changed. Historical allocation was preserved.'; }
      else { group = 'allocated'; reason = 'Already allocated to a persisted SkimpCode draft.'; }
    }
    return { id: row.id, title: row.title, projectId: row.project_id, job: row.job ?? 'Unresolved job', amountCents: amount, currency: row.currency, fingerprint: hash, group, reason: reason || 'Customer acceptance is current; no draft allocation exists.', evidence: evidence?.evidence_reference ?? null, evidenceId: evidence?.id ?? null, commercial: row.commercial, purchaseOrder: row.purchase_order, termsReference: row.po_evidence, draft, sources: sources.map((source) => ({ name: source.source, file: source.file_name, sourceId: source.source_id, fileHash: source.file_hash, importedAt: new Date(source.imported_at).toISOString(), unbilledReference: source.unbilled_review_reference })) };
  }
  async function snapshot(tx: Sql, sourceOverride?: string): Promise<ExtrasState> {
    await validateExtraInvoiceRecords(tx, tenant);
    const current = await active(tx);
    const source = sourceOverride ?? current.source;
    const rules = verifyExtrasRules(source);
    const items: ExtraItem[] = [];
    const rows = await work(tx);
    for (const row of rows) items.push(await inspect(tx, row, rules));
    const history = await tx.query<{ source_hash: string; summary: string; created_at: Date | string }>('SELECT source_hash, summary, created_at FROM living_tool_versions WHERE organization_id = $1 ORDER BY created_at DESC, id DESC', [tenant]);
    const jobs = await tx.query<{ id: string; name: string; number: string }>('SELECT id, name, job_number AS number FROM projects WHERE organization_id = $1 ORDER BY name, id', [tenant]);
    const activity = await tx.query<{ id: string; operation: string; subject_id: string | null; summary: string; source_hash: string; created_at: Date | string }>(`SELECT id, operation, subject_id, summary, source_hash, created_at FROM living_tool_events WHERE organization_id = $1 AND tool_slug = 'extras' ORDER BY created_at DESC, id DESC LIMIT 200`, [tenant]);
    return { kept: current.kept, checkedAt: new Date().toISOString(), source, ruleHash: await extrasHash(source), inputHash: await extrasHash(JSON.stringify([rows, items, await jobPolicyInputHash(tx, tenant)])), rules, items, jobs, history: history.map((row) => ({ hash: row.source_hash, summary: row.summary, createdAt: new Date(row.created_at).toISOString() })), activity: activity.map((row) => ({ id: row.id, operation: row.operation, subjectId: row.subject_id, summary: row.summary, ruleHash: row.source_hash, createdAt: new Date(row.created_at).toISOString() })) };
  }
  const read = () => store.transaction ? store.transaction((tx) => snapshot(tx)) : snapshot(store);
  async function recordEvidence(id: string, reference: string, accepted: boolean, expectedFingerprint?: string) {
    const evidence = text(reference, 500);
    return write('record-customer-evidence', { extraId: id, reference: evidence, accepted, expectedFingerprint }, async (tx) => {
      const [row] = await work(tx, id);
      if (!row || !row.job) throw new Error('This extra and its job are not available in this business.');
      const hash = await fingerprint(row);
      if (expectedFingerprint && expectedFingerprint !== hash) throw new Error('The extra changed. Review it before recording evidence.');
      await tx.query(`INSERT INTO extra_customer_acceptances (change_order_id, work_fingerprint, evidence_reference, accepted_amount, accepted, recorded_at, organization_id, id)
        SELECT $1, $2, $3, $4, $5, GREATEST(clock_timestamp(), COALESCE(MAX(recorded_at) + interval '1 microsecond', clock_timestamp())), $6, gen_random_uuid()
        FROM extra_customer_acceptances WHERE organization_id = $6 AND change_order_id = $1`, [id, hash, evidence, centsToMajor(savedMoney(row.amount)), accepted, tenant]);
    });
  }
  async function prepareDraft(id: string, request: string, expectedFingerprint?: string): Promise<ExtraDraft> {
    const key = text(request, 120);
    return write('prepare-invoice-draft', { extraId: id, requestKey: key, expectedFingerprint }, async (tx) => {
      await validateExtraInvoiceRecords(tx, tenant);
      const [row] = await work(tx, id);
      if (!row) throw new Error('This extra is not available in this business.');
      const [prior] = await tx.query<{ change_order_id: string }>(`SELECT change_order_id FROM extra_draft_requests WHERE organization_id = $1 AND request_key = $2
        UNION SELECT change_order_id FROM extra_invoice_drafts WHERE organization_id = $1 AND request_key = $2`, [tenant, key]);
      if (prior && prior.change_order_id !== id) throw new Error('This request ID already belongs to another extra.');
      const current = await active(tx);
      const item = await inspect(tx, row, current.rules);
      if (expectedFingerprint && item.fingerprint !== expectedFingerprint) throw new Error('The extra changed. Review it before preparing a draft.');
      const bindRequest = (draftId: string) => tx.query(`INSERT INTO extra_draft_requests (request_key, change_order_id, draft_id, organization_id, id)
        VALUES ($1, $2, $3, $4, gen_random_uuid()) ON CONFLICT (organization_id, request_key) DO NOTHING`, [key, id, draftId, tenant]);
      if (item.group === 'allocated' && item.draft) { await bindRequest(item.draft.id); return item.draft; }
      if (item.group !== 'ready') throw new Error(item.reason);
      if (!item.evidenceId || !item.evidence) throw new Error('The accepted evidence is missing. Review this extra again.');
      const version = await versionFor(tx, current.source, 'Customer acceptance required for invoice drafts');
      const [draft] = await tx.query<DraftRow>(`INSERT INTO extra_invoice_drafts (request_key, change_order_id, title, amount, currency, work_fingerprint, rule_version_id, created_at, organization_id, id)
        VALUES ($1, $2, $3, $4, $5, $6, $7, now(), $8, gen_random_uuid()) RETURNING *, $9::text AS rule_hash`, [key, id, row.title, centsToMajor(item.amountCents), row.currency, item.fingerprint, version.id, tenant, version.source_hash]);
      if (!draft) throw new Error('The invoice draft was not persisted.');
      await tx.query('INSERT INTO extra_draft_allocations (change_order_id, draft_id, acceptance_id, organization_id, id) VALUES ($1, $2, $3, $4, gen_random_uuid())', [id, draft.id, item.evidenceId, tenant]);
      await bindRequest(draft.id);
      return draftOf({ ...draft, acceptance_id: item.evidenceId, acceptance_reference: item.evidence });
    });
  }
  async function keep() {
    return write('keep-tool', {}, async (tx) => {
      const current = await active(tx);
      const version = await versionFor(tx, current.source, 'Kept Extras: customer acceptance required');
      await tx.query(`INSERT INTO living_tools (slug, name, active_version_id, organization_id, id) VALUES ('extras', 'Extras', $1, $2, gen_random_uuid())
        ON CONFLICT (organization_id, slug) DO NOTHING`, [version.id, tenant]);
    });
  }
  async function preview(source: string) {
    verifyExtrasRules(source);
    const perform = async (tx: Sql) => {
      const before = await snapshot(tx);
      const after = await snapshot(tx, source);
      return { baseHash: before.ruleHash, inputHash: before.inputHash, source, affectedJobs: await previewJobPolicyImpact(tx, tenant, before.source, source), affected: after.items.filter((item) => { const prior = before.items.find((candidate) => candidate.id === item.id); return prior?.group !== item.group || prior?.reason !== item.reason; }) };
    };
    return store.transaction ? store.transaction(perform) : perform(store);
  }
  async function activate(source: string, baseHash: string, inputHash: string) {
    verifyExtrasRules(source);
    return write('activate-rules', { sourceHash: await extrasHash(source), baseHash, inputHash }, async (tx) => {
      const current = await active(tx);
      if (!current.kept) throw new Error('Keep Extras before changing its rules.');
      if (current.hash !== baseHash) throw new Error('Extras rules changed. Preview the current version again.');
      if ((await snapshot(tx)).inputHash !== inputHash) throw new Error('The work changed. Preview the current records again.');
      const version = await versionFor(tx, source, 'Changed invoice preparation requirements');
      await activateBusinessRuleVersion(tx, tenant, version.id);
    });
  }
  async function setJobTerms(projectId: string, commercial: boolean, purchaseOrder: string, reference: string) {
    if (typeof commercial !== 'boolean' || typeof purchaseOrder !== 'string' || typeof reference !== 'string' || purchaseOrder.length > 150 || reference.length > 500) throw new Error('Job terms are invalid.');
    const evidence = text(reference, 500);
    const po = purchaseOrder.trim() ? text(purchaseOrder, 150) : '';
    return write('record-job-terms', { projectId, commercial, purchaseOrder: po, reference: evidence }, async (tx) => {
      const [project] = await tx.query('SELECT id FROM projects WHERE organization_id = $1 AND id = $2', [tenant, projectId]);
      if (!project) throw new Error('This job is not available in this business.');
      await tx.query(`INSERT INTO extra_job_terms (project_id, commercial, purchase_order, evidence_reference, organization_id, id) VALUES ($1, $2, $3, $4, $5, gen_random_uuid())
        ON CONFLICT (organization_id, project_id) DO UPDATE SET commercial = EXCLUDED.commercial, purchase_order = EXCLUDED.purchase_order, evidence_reference = EXCLUDED.evidence_reference`, [projectId, commercial, po || null, evidence, tenant]);
    });
  }
  async function addExtra(input: { title: string; amountCents: number; projectId?: string; newJob?: { name: string; number: string } }): Promise<string> {
    const title = text(input.title, 200);
    const amount = money(input.amountCents);
    if (Boolean(input.projectId) === Boolean(input.newJob)) throw new Error('Choose one existing job or identify one new job.');
    const newJob = input.newJob ? { name: text(input.newJob.name, 200), number: text(input.newJob.number, 80) } : null;
    return write('record-extra', { title, amountCents: amount, projectId: input.projectId, newJob }, async (tx) => {
      let projectId = input.projectId;
      if (newJob) {
        const [project] = await tx.query<{ id: string }>('INSERT INTO projects (id, name, job_number, organization_id) VALUES (gen_random_uuid(), $1, $2, $3) RETURNING id', [newJob.name, newJob.number, tenant]);
        if (!project) throw new Error('The new job was not persisted.');
        projectId = project.id;
      } else {
        const [project] = await tx.query('SELECT id FROM projects WHERE organization_id = $1 AND id = $2', [tenant, projectId]);
        if (!project) throw new Error('This job is not available in this business.');
      }
      const [extra] = await tx.query<{ id: string }>('INSERT INTO change_orders (id, title, amount, project_id, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING id', [title, centsToMajor(amount), projectId, tenant]);
      if (!extra) throw new Error('The extra work was not persisted.');
      return extra.id;
    });
  }
  return { read, keep, preview, activate, prepareDraft, recordAcceptance: (id: string, reference: string, expected?: string) => recordEvidence(id, reference, true, expected), recordCustomerRequest: (id: string, reference: string, expected?: string) => recordEvidence(id, reference, false, expected), setJobTerms, addExtra };
}
export type ExtrasTool = ReturnType<typeof createExtrasTool>;
