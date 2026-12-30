import type { LocalStore } from './store-plan';
import { extrasHash, verifyExtrasRules } from './extras-rules';
import { majorToCents } from './money';

type Sql = Pick<LocalStore, 'query'>;
interface Draft {
  id: string; change_order_id: string; request_key: string; title: string; amount: string | number;
  currency: string; work_fingerprint: string; rule_version_id: string; created_at: string | Date;
}
interface Allocation { id: string; change_order_id: string; draft_id: string; acceptance_id: string }
interface Request { id: string; request_key: string; change_order_id: string; draft_id: string }
interface Acceptance {
  id: string; change_order_id: string; work_fingerprint: string; evidence_reference: string;
  accepted_amount: string | number; accepted: boolean; recorded_at: string | Date;
}
interface Version { id: string; source_hash: string; contract_source: string }
const HASH = /^[a-f0-9]{64}$/;
function fail(): never { throw new Error('Saved extra invoice records do not match their original allocation, customer acceptance, requests and rules.'); }
const reference = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && value.trim().length > 0 && !/[\p{Cc}\p{Cf}]/u.test(value);
const timestamp = (value: string | Date) => Number.isFinite(new Date(value).getTime());
function amount(value: string | number): number {
  let cents: number;
  try { cents = majorToCents(value); } catch { return fail(); }
  if (!Number.isSafeInteger(cents) || cents <= 0) return fail();
  return cents;
}

/**
 * Validate the original whole-extra reservation, independently of current eligibility.
 * Later work, acceptance and policy changes may need a decision; they do not erase
 * the original draft, its pinned acceptance, or the request IDs that recover it.
 */
export async function validateExtraInvoiceRecords(tx: Sql, tenantId: string): Promise<void> {
  const [drafts, allocations, requests, acceptances, versions, work] = await Promise.all([
    tx.query<Draft>('SELECT * FROM extra_invoice_drafts WHERE organization_id = $1', [tenantId]),
    tx.query<Allocation>('SELECT * FROM extra_draft_allocations WHERE organization_id = $1', [tenantId]),
    tx.query<Request>('SELECT * FROM extra_draft_requests WHERE organization_id = $1', [tenantId]),
    tx.query<Acceptance>('SELECT * FROM extra_customer_acceptances WHERE organization_id = $1', [tenantId]),
    tx.query<Version>('SELECT id, source_hash, contract_source FROM living_tool_versions WHERE organization_id = $1', [tenantId]),
    tx.query<{ id: string }>('SELECT id FROM change_orders WHERE organization_id = $1', [tenantId]),
  ]);
  const draftIds = new Map(drafts.map((draft) => [draft.id, draft]));
  const evidenceIds = new Map(acceptances.map((acceptance) => [acceptance.id, acceptance]));
  const versionIds = new Map(versions.map((version) => [version.id, version]));
  const workIds = new Set(work.map((item) => item.id));
  const allocatedDrafts = new Set<string>(), allocatedWork = new Set<string>();
  for (const allocation of allocations) {
    const draft = draftIds.get(allocation.draft_id), acceptance = evidenceIds.get(allocation.acceptance_id);
    if (!draft || !acceptance || !workIds.has(allocation.change_order_id)
      || allocatedDrafts.has(draft.id) || allocatedWork.has(allocation.change_order_id)
      || draft.change_order_id !== allocation.change_order_id || acceptance.change_order_id !== allocation.change_order_id
      || acceptance.accepted !== true || !reference(acceptance.evidence_reference, 500)
      || acceptance.work_fingerprint !== draft.work_fingerprint || amount(acceptance.accepted_amount) !== amount(draft.amount)
      || !timestamp(acceptance.recorded_at)) fail();
    allocatedDrafts.add(draft.id); allocatedWork.add(allocation.change_order_id);
  }
  const requestKeys = new Map<string, Request>();
  for (const request of requests) {
    const draft = draftIds.get(request.draft_id);
    if (!draft || !reference(request.request_key, 120) || requestKeys.has(request.request_key)
      || request.change_order_id !== draft.change_order_id || !allocatedDrafts.has(draft.id)) fail();
    requestKeys.set(request.request_key, request);
  }
  const checkedVersions = new Set<string>();
  for (const draft of drafts) {
    const version = versionIds.get(draft.rule_version_id), original = requestKeys.get(draft.request_key);
    if (!allocatedDrafts.has(draft.id) || !workIds.has(draft.change_order_id)
      || !reference(draft.request_key, 120) || typeof draft.title !== 'string' || draft.currency !== 'USD'
      || !HASH.test(draft.work_fingerprint) || !timestamp(draft.created_at) || !version
      || original?.draft_id !== draft.id || original.change_order_id !== draft.change_order_id) fail();
    amount(draft.amount);
    if (!checkedVersions.has(version.id)) {
      if (!HASH.test(version.source_hash) || await extrasHash(version.contract_source) !== version.source_hash) fail();
      try { verifyExtrasRules(version.contract_source); } catch { fail(); }
      checkedVersions.add(version.id);
    }
  }
}
