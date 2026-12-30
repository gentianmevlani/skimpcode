import type { LocalStore } from './store-plan';
import { DEFAULT_EXTRAS_RULES, extrasHash, verifyExtrasRules } from './extras-rules';
import { hasNativeJobFunds } from './job-deposits';
import { readEffectiveFinancialFactsInTransaction } from './funds-references';

type Sql = Pick<LocalStore, 'query'>;
export interface RuleVersion { id: string; source_hash: string; contract_source: string }

/** Jobs and Extras are two retained operations over the same customer-work policy. */
export async function readBusinessRules(tx: Sql, tenant: string) {
  const versions = await tx.query<RuleVersion & { slug: string }>(`SELECT t.slug, v.id, v.source_hash, v.contract_source
    FROM living_tools t LEFT JOIN living_tool_versions v ON v.id = t.active_version_id AND v.organization_id = t.organization_id
    WHERE t.organization_id = $1 AND t.slug IN ('extras', 'jobs') ORDER BY t.slug`, [tenant]);
  for (const version of versions) {
    if (!version.id || !version.contract_source || await extrasHash(version.contract_source) !== version.source_hash) throw new Error('The saved customer-work rules failed their integrity check. Restore the saved version before continuing.');
  }
  if (new Set(versions.map((version) => version.source_hash)).size > 1) throw new Error('Jobs and Extras have conflicting saved rules. Reconcile their versions before continuing.');
  const source = versions[0]?.contract_source ?? DEFAULT_EXTRAS_RULES;
  return { source, hash: await extrasHash(source), rules: verifyExtrasRules(source), kept: versions.map((version) => version.slug) };
}

export async function saveBusinessRuleVersion(tx: Sql, tenant: string, source: string, summary: string): Promise<RuleVersion> {
  verifyExtrasRules(source);
  const hash = await extrasHash(source);
  const [version] = await tx.query<RuleVersion>(`INSERT INTO living_tool_versions (source_hash, contract_source, summary, created_at, organization_id, id)
    VALUES ($1, $2, $3, now(), $4, gen_random_uuid()) ON CONFLICT (organization_id, source_hash) DO UPDATE SET source_hash = EXCLUDED.source_hash
    RETURNING id, source_hash, contract_source`, [hash, source, summary, tenant]);
  if (!version || version.source_hash !== hash || version.contract_source !== source) throw new Error('The saved customer-work version failed its integrity check.');
  return version;
}

export async function activateBusinessRuleVersion(tx: Sql, tenant: string, versionId: string) {
  await tx.query(`UPDATE living_tools SET active_version_id = $1 WHERE organization_id = $2 AND slug IN ('extras', 'jobs')`, [versionId, tenant]);
}

/** A rule preview binds both tools' consequential inputs, including ordinary edits through existing kit views. */
export async function jobPolicyInputHash(tx: Sql, tenant: string): Promise<string> {
  const rows: unknown[] = [];
  for (const sql of [
    'SELECT * FROM clients WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM projects WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM bids WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM schedule_tasks WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM pay_applications WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_quote_versions WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_customer_acceptances WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_bookings WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_completions WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_invoice_drafts WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_deposits WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_deposit_refunds WHERE organization_id = $1 ORDER BY id',
    'SELECT * FROM job_deposit_allocations WHERE organization_id = $1 ORDER BY id',
  ]) {
    rows.push(await tx.query(sql, [tenant]));
  }
  if (await hasNativeJobFunds(tx)) {
    // Raw original rows stay immutable after a correction; preview also binds the complete effective evidence chain.
    const effective = await readEffectiveFinancialFactsInTransaction(tx, tenant);
    rows.push(effective.filter((fact) => fact.kind === 'job_deposit' || fact.kind === 'job_deposit_refund').sort((a, b) => `${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`)));
  }
  return extrasHash(JSON.stringify(rows));
}

export async function previewJobPolicyImpact(tx: Sql, tenant: string, before: string, after: string) {
  const previous = verifyExtrasRules(before);
  const next = verifyExtrasRules(after);
  const poChanged = previous.commercialPoRequired !== next.commercialPoRequired, depositChanged = previous.schedulingDepositPercent !== next.schedulingDepositPercent;
  if (!poChanged && !depositChanged) return [];
  const jobs = await tx.query<{ id: string; name: string; commercial: boolean | null; purchase_order: string | null; evidence_reference: string | null; completed: boolean }>(`SELECT p.id, p.name, t.commercial, t.purchase_order, t.evidence_reference,
    EXISTS(SELECT 1 FROM job_completions c WHERE c.organization_id = p.organization_id AND c.project_id = p.id) AS completed FROM projects p
    LEFT JOIN extra_job_terms t ON t.project_id = p.id AND t.organization_id = p.organization_id
    WHERE p.organization_id = $1 AND EXISTS (SELECT 1 FROM job_quote_versions q WHERE q.project_id = p.id AND q.organization_id = p.organization_id) ORDER BY p.name, p.id`, [tenant]);
  return jobs.flatMap((job) => {
    const reasons: string[] = [];
    if (poChanged && (job.commercial === null || job.commercial && !(job.purchase_order?.trim() && job.evidence_reference?.trim()))) reasons.push(next.commercialPoRequired ? 'Scheduling and invoice preparation require checked commercial purchase-order evidence.' : 'Commercial purchase-order evidence is no longer a prerequisite.');
    if (depositChanged && !job.completed) reasons.push(`New bookings require ${next.schedulingDepositPercent}% received deposit. Existing bookings retain their original requirements.`);
    return reasons.length ? [{ id: job.id, name: job.name, reason: reasons.join(' ') }] : [];
  });
}
