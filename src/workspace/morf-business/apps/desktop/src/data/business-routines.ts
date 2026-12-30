import type { BusinessRoutinesState, RoutineCheckResult, RoutinePreview, RoutineRun, RoutineRunStatus, RoutineStepStatus } from '../../shared/business-routines';
import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { createExtrasTool, type ExtraItem } from './extras-tool';
import { extrasHash, verifyExtrasRules, type ExtrasRules } from './extras-rules';
import { readBusinessRules } from './business-rules';

type Sql = Pick<LocalStore, 'query'>;
interface RoutineRow {
  id: string; enabled: boolean; project_id: string | null; rule_hash: string; eligibility_hash: string; authorization_reference: string;
  configuration_version: number; configured_at: Date | string; last_checked_at: Date | string | null;
}
interface RunRow {
  id: string; routine_id: string; run_key: string; configuration_version: number; rule_hash: string; eligibility_hash: string;
  project_id: string | null; status: RoutineRunStatus; started_at: Date | string;
  completed_at: Date | string | null; error_message: string | null;
}
interface StepRow {
  id: string; step_key: string; run_id: string; change_order_id: string; work_fingerprint: string; acceptance_id: string;
  status: RoutineStepStatus; draft_id: string | null; attempt_count: number; last_error: string | null; title: string;
}
const SLUG = 'extras-drafts';
const stamp = (value: Date | string) => new Date(value).toISOString();
const clean = (value: string, max = 500) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('Enter a valid routine reference.');
  return value.trim();
};
const inScope = (item: ExtraItem, projectId: string | null) => !projectId || item.projectId === projectId;

/** Bump this version when supported Extras eligibility semantics change. Scheduling-only settings are unrelated. */
export const extrasRoutineEligibilityHash = (rules: ExtrasRules) => extrasHash(JSON.stringify([
  'extras-draft-eligibility-v1', rules.customerAcceptanceRequired, [...new Set(rules.excludedStatuses)].sort(), rules.commercialPoRequired,
]));

/** Recovery must preserve semantic bindings as well as SQL foreign keys. */
export async function validateBusinessRoutineRecords(tx: Sql, tenantId: string): Promise<void> {
  const malformed = await tx.query<{ id: string }>(`SELECT b.id FROM business_routines b WHERE b.organization_id = $1 AND (
    b.slug <> 'extras-drafts' OR b.configuration_version < 1 OR length(trim(b.authorization_reference)) = 0
    OR NOT EXISTS(SELECT 1 FROM living_tool_versions v WHERE v.organization_id = b.organization_id AND v.source_hash = b.rule_hash)
    OR b.project_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.id = b.project_id AND p.organization_id = b.organization_id))
    UNION ALL SELECT r.id FROM business_routine_runs r LEFT JOIN business_routines b ON b.id = r.routine_id AND b.organization_id = r.organization_id
      WHERE r.organization_id = $1 AND (b.id IS NULL OR r.configuration_version < 1 OR r.configuration_version > b.configuration_version
        OR NOT EXISTS(SELECT 1 FROM living_tool_versions v WHERE v.organization_id = r.organization_id AND v.source_hash = r.rule_hash)
        OR NOT EXISTS(SELECT 1 FROM business_routine_steps s WHERE s.run_id = r.id AND s.organization_id = r.organization_id)
        OR r.status = 'completed' AND EXISTS(SELECT 1 FROM business_routine_steps s WHERE s.run_id = r.id AND s.organization_id = r.organization_id AND s.status IN ('pending', 'failed')))
    UNION ALL SELECT s.id FROM business_routine_steps s
      LEFT JOIN business_routine_runs r ON r.id = s.run_id AND r.organization_id = s.organization_id
      LEFT JOIN change_orders c ON c.id = s.change_order_id AND c.organization_id = s.organization_id
      LEFT JOIN extra_customer_acceptances e ON e.id = s.acceptance_id AND e.organization_id = s.organization_id
      LEFT JOIN extra_invoice_drafts d ON d.id = s.draft_id AND d.organization_id = s.organization_id
      WHERE s.organization_id = $1 AND (r.id IS NULL OR c.id IS NULL OR e.id IS NULL OR e.change_order_id <> s.change_order_id OR e.work_fingerprint <> s.work_fingerprint
        OR s.attempt_count < 0 OR s.status = 'completed' AND (d.id IS NULL OR d.change_order_id <> s.change_order_id OR d.work_fingerprint <> s.work_fingerprint OR d.amount <> e.accepted_amount OR e.accepted <> true
          OR NOT EXISTS(SELECT 1 FROM extra_draft_allocations a WHERE a.organization_id = s.organization_id AND a.change_order_id = s.change_order_id AND a.draft_id = s.draft_id AND a.acceptance_id = s.acceptance_id))
        OR s.status <> 'completed' AND s.draft_id IS NOT NULL)
    LIMIT 1`, [tenantId]);
  if (malformed.length) throw new Error('Saved routine history does not match its original rules, work and evidence. Review the business records before continuing.');
  const versions = await tx.query<{ rule_hash: string; eligibility_hash: string; contract_source: string }>(`SELECT DISTINCT pin.rule_hash, pin.eligibility_hash, v.contract_source FROM (
    SELECT rule_hash, eligibility_hash FROM business_routines WHERE organization_id = $1
    UNION SELECT rule_hash, eligibility_hash FROM business_routine_runs WHERE organization_id = $1
  ) pin JOIN living_tool_versions v ON v.source_hash = pin.rule_hash AND v.organization_id = $1`, [tenantId]);
  for (const version of versions) {
    if (await extrasHash(version.contract_source) !== version.rule_hash || await extrasRoutineEligibilityHash(verifyExtrasRules(version.contract_source)) !== version.eligibility_hash) throw new Error('Saved routine eligibility does not match its original rule version. Review the business records before continuing.');
  }
}

/** Opt-in local procedures. No model, external delivery, hosted scheduler or timer. */
export function createBusinessRoutines(store: LocalStore, authorize: WriteAuthorizer) {
  const tenant = store.tenantId;
  const atomic = <T>(perform: (tx: Sql) => Promise<T>) => {
    if (!store.transaction) throw new Error('Business routines need an atomic business store.');
    return store.transaction(perform);
  };
  const extrasIn = (tx: Sql) => createExtrasTool({ ...store, query: tx.query, transaction: (perform) => perform({ query: tx.query, tenantId: tenant }) }, authorize);
  async function permitted(operation: string, values: Record<string, unknown>) {
    const verdict = await authorize({ entity: 'BusinessRoutineOperation', op: 'insert', values: { operation, ...values } }, { tenantId: tenant });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'This business routine operation was denied.');
  }
  async function routine(tx: Sql): Promise<RoutineRow | undefined> {
    return (await tx.query<RoutineRow>('SELECT * FROM business_routines WHERE organization_id = $1 AND slug = $2', [tenant, SLUG]))[0];
  }
  async function review(tx: Sql, projectId: string | null) {
    const state = await extrasIn(tx).read();
    if (projectId !== null && !state.jobs.some((job) => job.id === projectId)) throw new Error('This job is not available in this business.');
    const scoped = state.items.filter((item) => inScope(item, projectId));
    const ready = scoped.filter((item) => item.group === 'ready');
    const eligibilityHash = await extrasRoutineEligibilityHash(state.rules);
    const preview: RoutinePreview = { projectId, ruleHash: state.ruleHash, eligibilityHash, inputHash: await extrasHash(JSON.stringify([projectId, eligibilityHash, state.kept, scoped])),
      readyCount: ready.length, excludedCount: scoped.length - ready.length,
      items: ready.slice(0, 25).map((item) => ({ id: item.id, title: item.title, job: item.job, amountCents: item.amountCents })) };
    return { state, ready, preview };
  }
  async function preview(scope: { projectId: string | null }): Promise<RoutinePreview> {
    if (!scope || scope.projectId !== null && typeof scope.projectId !== 'string') throw new Error('Choose all jobs or one existing job for this routine.');
    return atomic(async (tx) => (await review(tx, scope.projectId)).preview);
  }
  async function receipt(tx: Sql, operation: string, key: string, hash: string): Promise<string | null> {
    const [prior] = await tx.query<{ operation: string; payload_hash: string; routine_id: string }>('SELECT operation, payload_hash, routine_id FROM business_routine_requests WHERE organization_id = $1 AND request_key = $2', [tenant, key]);
    if (!prior) return null;
    if (prior.operation !== operation || prior.payload_hash !== hash) throw new Error('This request ID belongs to a different routine operation or payload.');
    return prior.routine_id;
  }
  const recordRequest = (tx: Sql, operation: string, key: string, hash: string, id: string) => tx.query(`INSERT INTO business_routine_requests (id, request_key, operation, payload_hash, routine_id, created_at, organization_id)
    VALUES (gen_random_uuid(), $1, $2, $3, $4, clock_timestamp(), $5)`, [key, operation, hash, id, tenant]);
  async function enable(proposal: RoutinePreview, authorizationReference: string, requestId: string): Promise<string> {
    const reference = clean(authorizationReference), key = clean(requestId, 120);
    const hash = await extrasHash(JSON.stringify([proposal.projectId, proposal.ruleHash, proposal.eligibilityHash, proposal.inputHash, reference]));
    await permitted('enable-routine', { projectId: proposal.projectId, ruleHash: proposal.ruleHash, eligibilityHash: proposal.eligibilityHash, inputHash: proposal.inputHash, authorizationReference: reference, requestKey: key });
    return atomic(async (tx) => {
      const prior = await receipt(tx, 'enable-routine', key, hash); if (prior) return prior;
      const current = await review(tx, proposal.projectId);
      if (!current.state.kept) throw new Error('Keep Extras before enabling its routine.');
      if (current.preview.eligibilityHash !== proposal.eligibilityHash || current.preview.inputHash !== proposal.inputHash) throw new Error('The work or rules changed. Review the routine again before enabling it.');
      const [saved] = await tx.query<{ id: string }>(`INSERT INTO business_routines (id, slug, enabled, project_id, rule_hash, eligibility_hash, authorization_reference, configuration_version, configured_at, organization_id)
        VALUES (gen_random_uuid(), $1, true, $2, $3, $4, $5, 1, clock_timestamp(), $6)
        ON CONFLICT (organization_id, slug) DO UPDATE SET enabled = true, project_id = EXCLUDED.project_id, rule_hash = EXCLUDED.rule_hash, eligibility_hash = EXCLUDED.eligibility_hash,
          authorization_reference = EXCLUDED.authorization_reference, configuration_version = business_routines.configuration_version + 1, configured_at = clock_timestamp()
        RETURNING id`, [SLUG, proposal.projectId, current.state.ruleHash, current.preview.eligibilityHash, reference, tenant]);
      if (!saved) throw new Error('The routine configuration was not saved.');
      await tx.query(`UPDATE business_routine_runs SET status = 'held', error_message = 'Routine configuration changed. Review unfinished work under the new configuration.', completed_at = clock_timestamp()
        WHERE organization_id = $1 AND routine_id = $2 AND status IN ('running', 'failed')`, [tenant, saved.id]);
      await recordRequest(tx, 'enable-routine', key, hash, saved.id); return saved.id;
    });
  }
  async function disable(requestId: string): Promise<string> {
    const key = clean(requestId, 120), hash = await extrasHash('disable-extras-drafts');
    await permitted('disable-routine', { requestKey: key });
    return atomic(async (tx) => {
      const prior = await receipt(tx, 'disable-routine', key, hash); if (prior) return prior;
      const saved = await routine(tx); if (!saved) throw new Error('There is no saved Extras routine to disable.');
      await tx.query('UPDATE business_routines SET enabled = false, configuration_version = configuration_version + 1 WHERE organization_id = $1 AND id = $2', [tenant, saved.id]);
      await tx.query(`UPDATE business_routine_runs SET status = 'held', error_message = 'Routine disabled. Unfinished work was preserved.', completed_at = clock_timestamp()
        WHERE organization_id = $1 AND routine_id = $2 AND status IN ('running', 'failed')`, [tenant, saved.id]);
      await recordRequest(tx, 'disable-routine', key, hash, saved.id); return saved.id;
    });
  }
  async function runSummary(tx: Sql, row: RunRow): Promise<RoutineRun> {
    if (!['running', 'completed', 'failed', 'held'].includes(row.status)) throw new Error('A saved routine run has an unsupported state.');
    const steps = await tx.query<StepRow>(`SELECT s.*, c.title FROM business_routine_steps s JOIN change_orders c ON c.id = s.change_order_id AND c.organization_id = s.organization_id
      WHERE s.organization_id = $1 AND s.run_id = $2 ORDER BY s.id`, [tenant, row.id]);
    if (steps.some((step) => !['pending', 'completed', 'failed', 'skipped'].includes(step.status) || step.status === 'completed' && !step.draft_id)) throw new Error('A saved routine checkpoint is incomplete. Review its original records.');
    return { id: row.id, status: row.status, ruleHash: row.rule_hash, eligibilityHash: row.eligibility_hash, startedAt: stamp(row.started_at), completedAt: row.completed_at ? stamp(row.completed_at) : null, error: row.error_message,
      prepared: steps.filter((step) => step.status === 'completed').length, pending: steps.filter((step) => step.status === 'pending').length,
      failed: steps.filter((step) => step.status === 'failed').length, skipped: steps.filter((step) => step.status === 'skipped').length,
      steps: steps.map((step) => ({ id: step.id, extraId: step.change_order_id, title: step.title, status: step.status, draftId: step.draft_id, attempts: step.attempt_count, error: step.last_error })) };
  }
  async function read(): Promise<BusinessRoutinesState> {
    return atomic(async (tx) => {
      await validateBusinessRoutineRecords(tx, tenant);
      const saved = await routine(tx), current = await review(tx, saved?.project_id ?? null);
      const runs = saved ? await tx.query<RunRow>('SELECT * FROM business_routine_runs WHERE organization_id = $1 AND routine_id = $2 ORDER BY started_at DESC, id DESC LIMIT 20', [tenant, saved.id]) : [];
      return { kept: current.state.kept, ruleHash: current.state.ruleHash, eligibilityHash: current.preview.eligibilityHash, jobs: current.state.jobs, eligibleCount: current.ready.length,
        routine: saved ? { id: saved.id, enabled: saved.enabled, projectId: saved.project_id, scope: saved.project_id ? current.state.jobs.find((job) => job.id === saved.project_id)!.name : 'All jobs', configurationVersion: saved.configuration_version,
          approvedRuleHash: saved.rule_hash, approvedEligibilityHash: saved.eligibility_hash, authorizationReference: saved.authorization_reference, configuredAt: stamp(saved.configured_at), lastCheckedAt: saved.last_checked_at ? stamp(saved.last_checked_at) : null,
          status: !saved.enabled ? 'disabled' : saved.eligibility_hash !== current.preview.eligibilityHash ? 'needs-review' : 'enabled' } : null,
        runs: await Promise.all(runs.map((run) => runSummary(tx, run))) };
    });
  }
  const empty = (status: RoutineCheckResult['status'], changed = false): RoutineCheckResult => ({ status, runId: null, prepared: 0, pending: 0, failed: 0, skipped: 0, changed });
  async function result(tx: Sql, run: RunRow, changed: boolean): Promise<RoutineCheckResult> {
    const value = await runSummary(tx, run);
    return { status: value.status === 'running' ? 'pending' : value.status, runId: value.id, prepared: value.prepared, pending: value.pending, failed: value.failed, skipped: value.skipped, changed };
  }
  async function savedRun(tx: Sql, id: string): Promise<RunRow> {
    const [run] = await tx.query<RunRow>('SELECT * FROM business_routine_runs WHERE organization_id = $1 AND id = $2', [tenant, id]);
    if (!run) throw new Error('This routine run is not available in this business.');
    return run;
  }
  async function hold(tx: Sql, run: RunRow, reason: string) {
    if (run.status === 'held') return;
    await tx.query(`UPDATE business_routine_runs SET status = 'held', error_message = $1, completed_at = clock_timestamp() WHERE organization_id = $2 AND id = $3`, [reason, tenant, run.id]);
  }
  async function check(options: { runId?: string; maxSteps?: number } = {}): Promise<RoutineCheckResult> {
    const maxSteps = options.maxSteps ?? 25;
    if (!Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > 25) throw new Error('A routine check supports between one and 25 steps.');
    if (options.runId) clean(options.runId, 100);
    await permitted('check-routine', { ...(options.runId ? { runId: options.runId } : {}), maxSteps });
    const beginning = await atomic(async (tx): Promise<{ answer: RoutineCheckResult } | { id: string; changed: boolean }> => {
      const saved = await routine(tx);
      if (!saved || !saved.enabled) return { answer: empty('disabled') };
      const current = await review(tx, saved.project_id);
      await tx.query('UPDATE business_routines SET last_checked_at = clock_timestamp() WHERE organization_id = $1 AND id = $2', [tenant, saved.id]);
      if (!current.state.kept || current.preview.eligibilityHash !== saved.eligibility_hash) {
        const held = await tx.query<{ id: string }>(`UPDATE business_routine_runs SET status = 'held', error_message = 'Saved rules changed. Review the routine before resuming.', completed_at = clock_timestamp()
          WHERE organization_id = $1 AND routine_id = $2 AND status IN ('running', 'failed') RETURNING id`, [tenant, saved.id]);
        return { answer: empty('held', held.length > 0) };
      }
      let prior = options.runId ? await savedRun(tx, options.runId) : (await tx.query<RunRow>(`SELECT * FROM business_routine_runs WHERE organization_id = $1 AND routine_id = $2 AND configuration_version = $3 AND status IN ('running', 'failed') ORDER BY started_at, id LIMIT 1`, [tenant, saved.id, saved.configuration_version]))[0];
      if (prior && prior.routine_id !== saved.id) throw new Error('This run belongs to a different saved routine.');
      if (prior && (prior.configuration_version !== saved.configuration_version || prior.eligibility_hash !== saved.eligibility_hash)) {
        const changed = prior.status !== 'held'; await hold(tx, prior, 'Routine configuration changed. Review unfinished work under the current configuration.');
        return { answer: await result(tx, await savedRun(tx, prior.id), changed) };
      }
      if (prior && (['completed', 'held'].includes(prior.status) || prior.status === 'failed' && !options.runId)) return { answer: await result(tx, prior, false) };
      if (!prior) {
        const batch = current.ready.slice(0, 25);
        if (!batch.length) return { answer: empty('idle') };
        const key = await extrasHash(JSON.stringify([saved.id, saved.configuration_version, saved.eligibility_hash, batch.map((item) => [item.id, item.fingerprint, item.evidenceId])]));
        prior = (await tx.query<RunRow>(`INSERT INTO business_routine_runs (id, run_key, routine_id, configuration_version, rule_hash, eligibility_hash, project_id, status, started_at, organization_id)
          VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'running', clock_timestamp(), $7)
          ON CONFLICT (organization_id, run_key) DO UPDATE SET run_key = EXCLUDED.run_key RETURNING *`, [key, saved.id, saved.configuration_version, current.state.ruleHash, saved.eligibility_hash, saved.project_id, tenant]))[0]!;
        if (prior.status !== 'running') return { answer: await result(tx, prior, false) };
        for (const item of batch) {
          if (!item.evidenceId) throw new Error('Eligible work is missing its customer acceptance identity.');
          await tx.query(`INSERT INTO business_routine_steps (id, step_key, run_id, change_order_id, work_fingerprint, acceptance_id, status, attempt_count, organization_id)
            VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, 'pending', 0, $6) ON CONFLICT (organization_id, step_key) DO NOTHING`, [await extrasHash(JSON.stringify([key, item.id])), prior.id, item.id, item.fingerprint, item.evidenceId, tenant]);
        }
      } else if (prior.status === 'failed') {
        await tx.query(`UPDATE business_routine_runs SET status = 'running', completed_at = NULL, error_message = NULL WHERE organization_id = $1 AND id = $2`, [tenant, prior.id]);
      }
      return { id: prior.id, changed: true };
    });
    if ('answer' in beginning) return beginning.answer;
    let changed = beginning.changed;
    for (let index = 0; index < maxSteps; index++) {
      let stepId: string | null = null;
      try {
        const progressed = await atomic(async (tx) => {
          const run = await savedRun(tx, beginning.id), saved = await routine(tx), rules = await readBusinessRules(tx, tenant);
          if (run.status !== 'running') return false;
          if (!saved?.enabled || saved.id !== run.routine_id || saved.configuration_version !== run.configuration_version || saved.eligibility_hash !== run.eligibility_hash || await extrasRoutineEligibilityHash(rules.rules) !== run.eligibility_hash || !rules.kept.includes('extras')) {
            await hold(tx, run, 'Routine scope, authorization or rules changed. Review before resuming.'); return false;
          }
          const [step] = await tx.query<StepRow>(`SELECT * FROM business_routine_steps WHERE organization_id = $1 AND run_id = $2 AND status IN ('pending', 'failed') ORDER BY id LIMIT 1`, [tenant, run.id]);
          if (!step) return false;
          stepId = step.id;
          const [work] = await tx.query<{ project_id: string }>('SELECT project_id FROM change_orders WHERE organization_id = $1 AND id = $2', [tenant, step.change_order_id]);
          const [acceptance] = await tx.query<{ id: string }>('SELECT id FROM extra_customer_acceptances WHERE organization_id = $1 AND change_order_id = $2 ORDER BY recorded_at DESC, id DESC LIMIT 1', [tenant, step.change_order_id]);
          if (!work || run.project_id && work.project_id !== run.project_id || acceptance?.id !== step.acceptance_id) {
            await tx.query(`UPDATE business_routine_steps SET status = 'skipped', last_error = 'Work scope or customer evidence changed. Review its current records.', completed_at = clock_timestamp() WHERE organization_id = $1 AND id = $2`, [tenant, step.id]); return true;
          }
          const draft = await extrasIn(tx).prepareDraft(step.change_order_id, `routine:${step.step_key}`, step.work_fingerprint);
          await tx.query(`UPDATE business_routine_steps SET status = 'completed', draft_id = $1, attempt_count = attempt_count + 1, last_error = NULL, completed_at = clock_timestamp() WHERE organization_id = $2 AND id = $3`, [draft.id, tenant, step.id]);
          return true;
        });
        if (!progressed) break;
        changed = true;
      } catch (cause) {
        if (!stepId) throw cause;
        const recovered = await atomic(async (tx) => {
          const [step] = await tx.query<StepRow>('SELECT * FROM business_routine_steps WHERE organization_id = $1 AND id = $2 AND run_id = $3', [tenant, stepId, beginning.id]);
          if (!step) throw new Error('The routine checkpoint disappeared. Review its business history.');
          // A response may be lost after COMMIT. Read back before recording any failure.
          if (step.status === 'completed' || step.status === 'skipped') return true;
          const run = await savedRun(tx, beginning.id); if (run.status === 'held') return false;
          const state = await extrasIn(tx).read(), item = state.items.find((candidate) => candidate.id === step.change_order_id);
          const stale = !item || item.fingerprint !== step.work_fingerprint || item.evidenceId !== step.acceptance_id || !['ready', 'allocated'].includes(item.group);
          const message = (stale ? item?.reason ?? 'Work is no longer available in this routine.' : cause instanceof Error ? cause.message : String(cause)).slice(0, 500);
          await tx.query(`UPDATE business_routine_steps SET status = $1, attempt_count = attempt_count + 1, last_error = $2, completed_at = CASE WHEN $1 = 'skipped' THEN clock_timestamp() ELSE NULL END WHERE organization_id = $3 AND id = $4`, [stale ? 'skipped' : 'failed', message, tenant, stepId]);
          return stale;
        });
        changed = true; if (!recovered) break;
      }
    }
    return atomic(async (tx) => {
      const run = await savedRun(tx, beginning.id);
      if (run.status === 'held') return result(tx, run, true);
      const summary = await runSummary(tx, run);
      const status: RoutineRunStatus = summary.failed ? 'failed' : summary.pending ? 'running' : 'completed';
      if (run.status !== status || status !== 'running' && !run.completed_at) {
        await tx.query(`UPDATE business_routine_runs SET status = $1, completed_at = CASE WHEN $1 = 'running' THEN NULL ELSE clock_timestamp() END, error_message = $2 WHERE organization_id = $3 AND id = $4`, [status, summary.failed ? 'Some draft preparation failed. Review the step before retrying unfinished work.' : null, tenant, run.id]); changed = true;
      }
      return result(tx, await savedRun(tx, run.id), changed);
    });
  }
  return { read, preview, enable, disable, check };
}
export type BusinessRoutines = ReturnType<typeof createBusinessRoutines>;
