import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash } from './extras-rules';
import { createJobsTool, type JobItem } from './jobs-tool';
import { formatUsdCents } from './money-format';
import type { PowerRequest, ZetaPowersBridge } from '../../shared/zeta-powers-api';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown> & { id: string };
type Mail = Extract<PowerRequest, { power: 'mail.send' }>;
export type CustomerUpdateStatus = 'prepared' | 'sending' | 'accepted' | 'failed' | 'refused' | 'unknown' | 'stopped';
export interface CustomerUpdateAttempt {
  id: string; status: Exclude<CustomerUpdateStatus, 'prepared' | 'stopped'>; startedAt: string; leaseUntil: string;
  finishedAt: string | null; providerReference: string | null; providerAttempted: boolean; connectionReference: string | null; detail: string;
}
export type CustomerRecoveryDecision = 'not_sent' | 'sent';
export interface CustomerUpdate {
  id: string; projectId: string; customerId: string; from: string; to: string; subject: string; text: string;
  payloadHash: string; sourceFingerprint: string; createdAt: string; stopped: boolean; stale: boolean;
  status: CustomerUpdateStatus; canSend: boolean; retryBlocked: boolean; attempts: CustomerUpdateAttempt[];
  recoveryHeld: boolean; recoveryState: 'held' | CustomerRecoveryDecision | null; recoveryEpoch: string | null; recoveryEvidence: string | null;
  connectionReference: string | null; connectionUnverified: boolean;
}
export interface CustomerUpdateDelivery {
  status: 'accepted' | 'failed' | 'refused' | 'unknown'; providerAttempted: boolean; providerReference?: string; detail: string;
}
export interface CustomerUpdateTransport {
  /** Must preserve the supplied idempotency key and recheck immediately before outward execution. */
  deliver(mail: Mail, beforeSend: (connectionReference: string) => Promise<void>): Promise<CustomerUpdateDelivery>;
}
class UpdateEligibilityError extends Error {}
const EMAIL = /^[^\s@<>\r\n]+@[^\s@<>\r\n]+\.[^\s@<>\r\n]+$/;
const HASH = /^[a-f0-9]{64}$/;
const LEASE_MS = 10 * 60_000;
export const CUSTOMER_UPDATE_RETRY_WINDOW_MS = 24 * 60 * 60_000;
const clean = (value: unknown, max: number): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('A valid customer-update value is required.');
  return value.trim();
};
const email = (value: unknown): string => { const result = clean(value, 254); if (!EMAIL.test(result)) throw new Error('A valid sender and customer email address are required.'); return result; };
const iso = (value: unknown) => { const time = new Date(String(value)); if (!Number.isFinite(time.getTime())) throw new Error('A saved customer-update timestamp is invalid.'); return time.toISOString(); };
const key = (value: string) => `customer-update:${clean(value, 120)}`;
const idempotencyKey = (id: string) => `morf-customer-update/${id}`;
const mailOf = (row: Row): Mail => ({ power: 'mail.send', from: email(row.sender_address), to: email(row.recipient_address), subject: String(row.subject), text: String(row.body_text), idempotencyKey: idempotencyKey(row.id) });

async function currentSources(store: LocalStore, tx: Sql) {
  const jobs = await createJobsTool({ ...store, query: tx.query, transaction: undefined }, async () => ({ allowed: false })).read();
  const clients = await tx.query<{ id: string; name: string; email_address: string | null }>('SELECT id, name, email_address FROM clients WHERE organization_id = $1', [store.tenantId]);
  return { jobs: jobs.items, clients };
}
async function sourceFor(sources: Awaited<ReturnType<typeof currentSources>>, projectId: string) {
  const job = sources.jobs.find((item) => item.id === projectId), client = sources.clients.find((item) => item.id === job?.customerId);
  if (!job || !client) throw new Error('This job and customer are not available in this business.');
  const recipient = email(client.email_address);
  if (job.stage === 'needs-decision' || job.quote && !job.quote.current) throw new Error('Resolve the job’s current work and evidence before preparing a customer update.');
  const facts = { projectId: job.id, name: job.name, number: job.number, clientId: client.id, customer: client.name, recipient,
    stage: job.stage, quote: job.quote ? { id: job.quote.id, revision: job.quote.revision, title: job.quote.title, scope: job.quote.scope, amountCents: job.quote.amountCents, current: job.quote.current, accepted: job.quote.accepted } : null,
    booking: job.booking, completion: job.completion, draft: job.draft ? { id: job.draft.id, amountCents: job.draft.amountCents, balanceDueCents: job.draft.balanceDueCents } : null };
  return { job, customer: client.name, clientId: client.id, recipient, fingerprint: await extrasHash(JSON.stringify(facts)) };
}
function statusText(job: JobItem): string {
  if (job.stage === 'inquiry') return 'Your request is recorded. We are preparing the scope and quote.';
  if (job.stage === 'quote' && job.quote) return `Quote revision ${job.quote.revision} is ready for review: ${job.quote.title}, ${formatUsdCents(job.quote.amountCents)}.\nWork included: ${job.quote.scope}\nCustomer acceptance has not yet been recorded for this revision.`;
  if (job.stage === 'deposit-needed') return 'Your quote acceptance is recorded. Scheduling is waiting on the required deposit.';
  if (job.stage === 'ready-to-schedule') return 'Your quote acceptance is recorded. Your job is ready for scheduling; no booking is confirmed yet.';
  if (job.stage === 'scheduled' && job.booking) return `Your job is scheduled from ${job.booking.start} through ${job.booking.finish}.\nAssigned crew or resource: ${job.booking.resource}.`;
  if (job.stage === 'ready-to-invoice') return 'Completion of the agreed work is recorded. Invoice preparation is next.';
  if (job.stage === 'drafted') return 'Completion of the agreed work is recorded. An invoice draft is prepared for owner review; this update is not an issued invoice or a payment confirmation.';
  throw new Error('This job does not have a supported customer update yet.');
}
function contentFor(source: Awaited<ReturnType<typeof sourceFor>>) {
  const subject = `Job update: ${source.job.number} — ${source.job.name}`.replace(/\s+/g, ' ').slice(0, 200);
  const body = `Hello ${source.customer},\n\nUpdate for ${source.job.name} (${source.job.number}).\n\n${statusText(source.job)}\n\nPlease reply if you have a question about this update.`;
  return { subject, body };
}
async function preparedRecord(store: LocalStore, tx: Sql, projectId: string, senderAddress: string) {
  const source = await sourceFor(await currentSources(store, tx), projectId), from = email(senderAddress);
  const { subject, body } = contentFor(source);
  const contentKey = await extrasHash(JSON.stringify([projectId, source.clientId, from, source.recipient, source.fingerprint, subject, body]));
  return { source, from, subject, body, contentKey };
}

/** Preparation seam for an already-authorized routine transaction. It cannot send or obtain outward approval. */
export async function prepareCustomerUpdateInTransaction(store: LocalStore, tx: Sql, projectId: string, senderAddress: string, operationKey: string, now = new Date()): Promise<string> {
  const requestKey = key(operationKey), sender = email(senderAddress);
  const requestHash = await extrasHash(JSON.stringify(['prepare-update', projectId, sender]));
  const [prior] = await tx.query<Row>('SELECT * FROM customer_update_operation_receipts WHERE organization_id = $1 AND request_key = $2', [store.tenantId, requestKey]);
  if (prior) { if (prior.operation !== 'prepare-customer-update' || prior.payload_hash !== requestHash) throw new Error('This customer-update request ID belongs to another operation or payload.'); return String(prior.result_id); }
  const prepared = await preparedRecord(store, tx, projectId, sender);
  const [existing] = await tx.query<Row>('SELECT * FROM customer_updates WHERE organization_id = $1 AND content_key = $2', [store.tenantId, prepared.contentKey]);
  let id = existing?.id;
  if (!id) {
    id = crypto.randomUUID();
    const row: Row = { id, sender_address: prepared.from, recipient_address: prepared.source.recipient, subject: prepared.subject, body_text: prepared.body };
    const payloadHash = await extrasHash(JSON.stringify(mailOf(row)));
    await tx.query(`INSERT INTO customer_updates (id, content_key, project_id, client_id, sender_address, recipient_address, subject, body_text, source_fingerprint, payload_hash, created_at, organization_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`, [id, prepared.contentKey, projectId, prepared.source.clientId, prepared.from, prepared.source.recipient, prepared.subject, prepared.body, prepared.source.fingerprint, payloadHash, now.toISOString(), store.tenantId]);
  }
  await tx.query(`INSERT INTO customer_update_operation_receipts (id, request_key, operation, payload_hash, result_id, created_at, organization_id)
    VALUES (gen_random_uuid(), $1, 'prepare-customer-update', $2, $3, $4, $5)`, [requestKey, requestHash, id, now.toISOString(), store.tenantId]);
  return id;
}

/** Existing host power; no vault secret or provider SDK enters the renderer. */
export function customerUpdateTransport(powers: ZetaPowersBridge): CustomerUpdateTransport {
  return { async deliver(mail, beforeSend) {
    if (powers.mailIdempotency !== true) return { status: 'refused', providerAttempted: false, detail: 'This host does not support safe email retries. Use an updated desktop host; the prepared update was kept.' };
    const proposed = await powers.propose(mail);
    if (!proposed.ok) return { status: 'refused', providerAttempted: false, detail: proposed.reason };
    const connection = proposed.value.connectionReference;
    if (typeof connection !== 'string' || !HASH.test(connection)) return { status: 'refused', providerAttempted: false, detail: 'The host did not verify the email-service connection. The update was kept without sending.' };
    try { await beforeSend(connection); } catch (cause) { return { status: 'refused', providerAttempted: false, detail: cause instanceof UpdateEligibilityError ? cause.message : 'The update is no longer eligible. Check current records before another action.' }; }
    const approved = await powers.approve(proposed.value.id);
    if (!approved.ok) return { status: 'refused', providerAttempted: false, detail: approved.reason };
    try { await beforeSend(connection); } catch (cause) { return { status: 'refused', providerAttempted: false, detail: cause instanceof UpdateEligibilityError ? cause.message : 'Current records, delivery history or the retry window changed after review. Check the saved update before another action.' }; }
    const result = await powers.run(proposed.value.id);
    if (!result.ok) return { status: 'unknown', providerAttempted: true, detail: 'The host did not return a confirmed delivery result.' };
    const receipt = result.value;
    if (receipt.providerAttempted !== false && receipt.connectionReference !== connection) return { status: 'unknown', providerAttempted: true, detail: 'The host did not confirm the original email-service connection for this attempt.' };
    if (receipt.outcome === 'done' && receipt.provider === 'resend' && receipt.providerReference) return { status: 'accepted', providerAttempted: true, providerReference: receipt.providerReference, detail: 'Resend accepted this email. Customer delivery and reading are not confirmed.' };
    if (receipt.deliveryUncertain || receipt.outcome === 'done') return { status: 'unknown', providerAttempted: true, detail: 'The provider result is uncertain. Check the delivery history before retrying.' };
    return { status: receipt.outcome === 'refused' ? 'refused' : 'failed', providerAttempted: receipt.providerAttempted !== false, detail: receipt.detail };
  } };
}

async function records(store: LocalStore, tx: Sql, now: Date): Promise<CustomerUpdate[]> {
  const messages = await tx.query<Row>('SELECT * FROM customer_updates WHERE organization_id = $1 ORDER BY created_at DESC, id DESC', [store.tenantId]);
  const attempts = await tx.query<Row>('SELECT * FROM customer_update_attempts WHERE organization_id = $1 ORDER BY started_at DESC, id DESC', [store.tenantId]);
  const operationReceipts = await tx.query<Row>('SELECT * FROM customer_update_operation_receipts WHERE organization_id = $1', [store.tenantId]);
  const sources = messages.length ? await currentSources(store, tx) : null;
  const clientIds = sources?.clients.map((client) => client.id) ?? (operationReceipts.some((row) => row.operation === 'set-customer-update-email') ? (await tx.query<{ id: string }>('SELECT id FROM clients WHERE organization_id = $1', [store.tenantId])).map((row) => row.id) : []);
  for (const receipt of operationReceipts) {
    if (!String(receipt.request_key).startsWith('customer-update:') || !HASH.test(String(receipt.payload_hash)) || !['prepare-customer-update', 'stop-customer-update', 'set-customer-update-email', 'reconcile-customer-update'].includes(String(receipt.operation))) throw new Error('A saved customer-update operation receipt has an invalid binding.');
    iso(receipt.created_at);
    const result = receipt.operation === 'set-customer-update-email' ? clientIds.includes(String(receipt.result_id)) : messages.some((message) => message.id === receipt.result_id && (receipt.operation !== 'stop-customer-update' || message.stopped_at != null));
    if (!result) throw new Error('A saved customer-update operation has an unresolved result identity.');
    if (receipt.operation === 'reconcile-customer-update') {
      const epoch = clean(receipt.recovery_epoch, 140), evidence = clean(receipt.evidence_reference, 500);
      if (!['not_sent', 'sent'].includes(String(receipt.decision)) || receipt.payload_hash !== await extrasHash(JSON.stringify(['reconcile-restored-update', receipt.result_id, epoch, receipt.decision, evidence]))) throw new Error('A saved customer-update reconciliation has an invalid evidence binding.');
    }
  }
  const acceptedIds = new Set(attempts.filter((attempt) => attempt.status === 'accepted').map((attempt) => attempt.update_id));
  const heldProjects = new Set(messages.filter((message) => message.recovery_state === 'held' && !acceptedIds.has(message.id)).map((message) => message.project_id));
  const result: CustomerUpdate[] = [];
  for (const row of messages) {
    const mail = mailOf(row);
    if (!HASH.test(String(row.source_fingerprint)) || row.payload_hash !== await extrasHash(JSON.stringify(mail)) || !mail.subject.trim() || mail.subject.length > 200 || /[\r\n]/.test(mail.subject) || !mail.text.trim() || mail.text.length > 20_000) throw new Error('A saved customer update failed its payload integrity check.');
    if (row.content_key !== await extrasHash(JSON.stringify([row.project_id, row.client_id, mail.from, mail.to, row.source_fingerprint, mail.subject, mail.text]))) throw new Error('A saved customer update failed its content identity check.');
    const related = attempts.filter((attempt) => attempt.update_id === row.id);
    const deliveryHash = await extrasHash(JSON.stringify(['deliver-update', row.id, row.payload_hash]));
    const history = related.map((attempt): CustomerUpdateAttempt => {
      const status = String(attempt.status);
      if (!['sending', 'accepted', 'failed', 'refused', 'unknown'].includes(status) || attempt.request_hash !== deliveryHash || attempt.payload_hash !== row.payload_hash || attempt.idempotency_key !== mail.idempotencyKey || typeof attempt.provider_attempted !== 'boolean') throw new Error('A customer delivery attempt has an invalid payload or outcome binding.');
      if (status === 'accepted' && (!attempt.provider_attempted || typeof attempt.provider_reference !== 'string' || !attempt.provider_reference.trim())) throw new Error('A saved accepted customer update is missing its provider reference.');
      const connectionReference = attempt.connection_reference == null ? null : String(attempt.connection_reference);
      if (connectionReference !== null && !HASH.test(connectionReference)) throw new Error('A saved customer delivery connection reference is invalid.');
      const startedAt = iso(attempt.started_at), leaseUntil = iso(attempt.lease_until);
      if (leaseUntil <= startedAt || (status === 'sending' ? attempt.finished_at != null : attempt.finished_at == null || iso(attempt.finished_at) < startedAt)) throw new Error('A saved customer delivery checkpoint is invalid.');
      return { id: attempt.id, status: status as CustomerUpdateAttempt['status'], startedAt, leaseUntil, finishedAt: attempt.finished_at ? iso(attempt.finished_at) : null, providerReference: attempt.provider_reference ? String(attempt.provider_reference) : null, providerAttempted: attempt.provider_attempted, connectionReference, detail: String(attempt.detail ?? '') };
    });
    let stale = true;
    try {
      const source = await sourceFor(sources!, String(row.project_id));
      const expected = contentFor(source);
      stale = source.clientId !== row.client_id || source.recipient !== row.recipient_address || source.fingerprint !== row.source_fingerprint || expected.subject !== mail.subject || expected.body !== mail.text;
    } catch { stale = true; }
    const accepted = history.some((attempt) => attempt.status === 'accepted');
    const uncertain = history.filter((attempt) => attempt.status === 'unknown' || attempt.status === 'sending');
    const firstUncertainAt = uncertain.length ? history.filter((attempt) => attempt.providerAttempted).reduce((first, attempt) => Math.min(first, Date.parse(attempt.startedAt)), Infinity) : null;
    const retryBlocked = firstUncertainAt !== null && now.getTime() >= firstUncertainAt + CUSTOMER_UPDATE_RETRY_WINDOW_MS;
    const active = history.some((attempt) => attempt.status === 'sending' && Date.parse(attempt.leaseUntil) > now.getTime());
    const stopped = row.stopped_at != null;
    const recoveryState = row.recovery_state == null ? null : String(row.recovery_state);
    if (recoveryState !== null && !['held', 'not_sent', 'sent'].includes(recoveryState)) throw new Error('A saved customer-update recovery state is invalid.');
    const recoveryEpoch = row.recovery_epoch == null ? null : clean(row.recovery_epoch, 140);
    if ((recoveryState === null) !== (recoveryEpoch === null)) throw new Error('A saved customer-update recovery context is incomplete.');
    const reconciliation = operationReceipts.find((receipt) => receipt.operation === 'reconcile-customer-update' && receipt.result_id === row.id && receipt.recovery_epoch === recoveryEpoch && receipt.decision === recoveryState);
    if ((recoveryState === 'not_sent' || recoveryState === 'sent') && (!reconciliation || recoveryState === 'sent' && !stopped)) throw new Error('A restored customer update is missing its owner reconciliation evidence.');
    const recoveryHeld = !accepted && heldProjects.has(row.project_id);
    const references = [...new Set(history.map((attempt) => attempt.connectionReference).filter((reference): reference is string => reference !== null))];
    if (references.length > 1) throw new Error('A customer update has conflicting email-service connection bindings.');
    const connectionUnverified = !accepted && history.some((attempt) => attempt.providerAttempted && !attempt.connectionReference && (attempt.status === 'unknown' || attempt.status === 'sending'));
    let status: CustomerUpdateStatus = accepted ? 'accepted' : active ? 'sending' : uncertain.length ? 'unknown' : history[0]?.status ?? 'prepared';
    if (stopped && !history.length) status = 'stopped';
    result.push({ id: row.id, projectId: String(row.project_id), customerId: String(row.client_id), from: mail.from, to: mail.to, subject: mail.subject, text: mail.text, payloadHash: String(row.payload_hash), sourceFingerprint: String(row.source_fingerprint), createdAt: iso(row.created_at), stopped, stale, status, retryBlocked,
      canSend: !stopped && !stale && !accepted && !active && !retryBlocked && !recoveryHeld && !connectionUnverified, attempts: history,
      recoveryHeld, recoveryState: recoveryState as CustomerUpdate['recoveryState'], recoveryEpoch, recoveryEvidence: reconciliation ? String(reconciliation.evidence_reference) : null, connectionReference: references[0] ?? null, connectionUnverified });
  }
  if (attempts.some((attempt) => !messages.some((message) => message.id === attempt.update_id))) throw new Error('A saved customer delivery attempt has an unresolved update identity.');
  return result;
}

export async function validateCustomerUpdates(store: LocalStore, tx: Sql): Promise<void> { await records(store, tx, new Date()); }

/** After a backup's rows reconcile, local history cannot establish what happened outside that snapshot. */
export async function holdRestoredCustomerUpdates(store: LocalStore, tx: Sql, restoreReference: string): Promise<{ held: number }> {
  const epoch = `${clean(restoreReference, 80)}:${crypto.randomUUID()}`;
  const messages = await tx.query<{ id: string }>('SELECT id FROM customer_updates WHERE organization_id = $1', [store.tenantId]);
  const accepted = await tx.query<{ update_id: string }>("SELECT update_id FROM customer_update_attempts WHERE organization_id = $1 AND status = 'accepted'", [store.tenantId]);
  let held = 0;
  for (const message of messages) {
    if (accepted.some((attempt) => attempt.update_id === message.id)) continue;
    await tx.query("UPDATE customer_updates SET recovery_state = 'held', recovery_epoch = $1 WHERE id = $2 AND organization_id = $3", [epoch, message.id, store.tenantId]);
    held++;
  }
  return { held };
}

export function createCustomerUpdates(store: LocalStore, authorize: WriteAuthorizer, options: { transport?: CustomerUpdateTransport; now?: () => Date } = {}) {
  const now = options.now ?? (() => new Date());
  const atomic = <T>(perform: (tx: Sql) => Promise<T>) => { if (!store.transaction) throw new Error('Customer updates need an atomic business store.'); return store.transaction(perform); };
  const read = () => atomic((tx) => records(store, tx, now()));
  async function allowed(operation: string, values: Record<string, unknown>) {
    const verdict = await authorize({ entity: 'CustomerUpdateOperation', op: 'insert', values: { operation, ...values } }, { tenantId: store.tenantId });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'This customer-update operation was denied.');
  }
  async function prepare(projectId: string, senderAddress: string, requestId: string) {
    await allowed('prepare-update', { projectId, senderAddress, requestKey: clean(requestId, 120) });
    return atomic((tx) => prepareCustomerUpdateInTransaction(store, tx, projectId, senderAddress, requestId, now()));
  }
  const contacts = () => store.query<{ projectId: string; customerId: string; customer: string; email: string | null }>(`SELECT p.id AS "projectId", c.id AS "customerId", c.name AS customer, c.email_address AS email
    FROM projects p JOIN clients c ON c.id = p.client_id AND c.organization_id = p.organization_id WHERE p.organization_id = $1 ORDER BY p.name, p.id`, [store.tenantId]);
  async function setCustomerEmail(projectId: string, address: string, requestId: string) {
    const recipient = email(address), requestKey = key(requestId), requestHash = await extrasHash(JSON.stringify(['set-customer-email', projectId, recipient]));
    await allowed('set-customer-email', { projectId, address: recipient, requestKey });
    return atomic(async (tx) => {
      const [prior] = await tx.query<Row>('SELECT * FROM customer_update_operation_receipts WHERE organization_id = $1 AND request_key = $2', [store.tenantId, requestKey]);
      if (prior) { if (prior.operation !== 'set-customer-update-email' || prior.payload_hash !== requestHash) throw new Error('This customer-update request ID belongs to another operation or payload.'); return String(prior.result_id); }
      const [project] = await tx.query<{ client_id: string }>(`SELECT p.client_id FROM projects p JOIN clients c ON c.id = p.client_id AND c.organization_id = p.organization_id WHERE p.id = $1 AND p.organization_id = $2`, [projectId, store.tenantId]);
      if (!project) throw new Error('This job and customer are not available in this business.');
      await tx.query('UPDATE clients SET email_address = $1 WHERE id = $2 AND organization_id = $3', [recipient, project.client_id, store.tenantId]);
      await tx.query(`INSERT INTO customer_update_operation_receipts (id, request_key, operation, payload_hash, result_id, created_at, organization_id) VALUES (gen_random_uuid(), $1, 'set-customer-update-email', $2, $3, $4, $5)`, [requestKey, requestHash, project.client_id, now().toISOString(), store.tenantId]);
      return project.client_id;
    });
  }
  async function stop(updateId: string, requestId: string) {
    const requestKey = key(requestId), requestHash = await extrasHash(JSON.stringify(['stop-update', updateId]));
    await allowed('stop-update', { updateId, requestKey });
    return atomic(async (tx) => {
      const [prior] = await tx.query<Row>('SELECT * FROM customer_update_operation_receipts WHERE organization_id = $1 AND request_key = $2', [store.tenantId, requestKey]);
      if (prior) { if (prior.operation !== 'stop-customer-update' || prior.payload_hash !== requestHash) throw new Error('This customer-update request ID belongs to another operation or payload.'); return updateId; }
      const update = (await records(store, tx, now())).find((row) => row.id === updateId);
      if (!update) throw new Error('This customer update is not available in this business.');
      if (update.status === 'accepted') throw new Error('An accepted email cannot be cancelled by stopping the outbox.');
      await tx.query('UPDATE customer_updates SET stopped_at = $1 WHERE id = $2 AND organization_id = $3', [now().toISOString(), updateId, store.tenantId]);
      await tx.query(`INSERT INTO customer_update_operation_receipts (id, request_key, operation, payload_hash, result_id, created_at, organization_id) VALUES (gen_random_uuid(), $1, 'stop-customer-update', $2, $3, $4, $5)`, [requestKey, requestHash, updateId, now().toISOString(), store.tenantId]);
      return updateId;
    });
  }
  async function reconcileRestored(updateId: string, epoch: string, decision: CustomerRecoveryDecision, evidenceReference: string, requestId: string) {
    const context = clean(epoch, 140), evidence = clean(evidenceReference, 500), requestKey = key(requestId);
    if (!['not_sent', 'sent'].includes(decision)) throw new Error('Record an explicit provider-history reconciliation outcome.');
    const requestHash = await extrasHash(JSON.stringify(['reconcile-restored-update', updateId, context, decision, evidence]));
    await allowed('reconcile-restored-update', { updateId, recoveryEpoch: context, decision, evidenceReference: evidence, requestKey });
    return atomic(async (tx) => {
      const update = (await records(store, tx, now())).find((row) => row.id === updateId);
      if (!update || update.recoveryEpoch !== context) throw new Error('This recovery context changed. Review the restored update again.');
      const [prior] = await tx.query<Row>('SELECT * FROM customer_update_operation_receipts WHERE organization_id = $1 AND request_key = $2', [store.tenantId, requestKey]);
      if (prior) { if (prior.operation !== 'reconcile-customer-update' || prior.payload_hash !== requestHash) throw new Error('This reconciliation request ID belongs to another decision or payload.'); return updateId; }
      if (update.status === 'accepted' || update.recoveryState !== 'held') throw new Error('This update has accepted or already reconciled history. Nothing was changed.');
      await tx.query("UPDATE customer_updates SET recovery_state = $1, stopped_at = CASE WHEN $1 = 'sent' THEN COALESCE(stopped_at, $2::timestamptz) ELSE stopped_at END WHERE id = $3 AND organization_id = $4", [decision, now().toISOString(), updateId, store.tenantId]);
      await tx.query(`INSERT INTO customer_update_operation_receipts (id, request_key, operation, payload_hash, result_id, created_at, organization_id, recovery_epoch, decision, evidence_reference)
        VALUES (gen_random_uuid(), $1, 'reconcile-customer-update', $2, $3, $4, $5, $6, $7, $8)`, [requestKey, requestHash, updateId, now().toISOString(), store.tenantId, context, decision, evidence]);
      return updateId;
    });
  }
  async function deliver(updateId: string, payloadHash: string, requestId: string): Promise<CustomerUpdate> {
    const requestKey = key(requestId), requestHash = await extrasHash(JSON.stringify(['deliver-update', updateId, payloadHash]));
    await allowed('deliver-update', { updateId, payloadHash, requestKey });
    const reserved = await atomic(async (tx) => {
      const [prior] = await tx.query<Row>('SELECT * FROM customer_update_attempts WHERE organization_id = $1 AND request_key = $2', [store.tenantId, requestKey]);
      if (prior && prior.request_hash !== requestHash) throw new Error('This delivery request ID belongs to another update or payload.');
      const update = (await records(store, tx, now())).find((row) => row.id === updateId);
      if (!update || update.payloadHash !== payloadHash) throw new Error('This customer update is unavailable or changed. Review it again.');
      if (prior || update.status === 'accepted') return { update, attemptId: null, startedAt: null };
      if (!update.canSend) throw new Error(update.recoveryHeld ? 'Restored customer updates are held until the owner reconciles original provider history.' : update.connectionUnverified ? 'An earlier attempt has no verified email-service connection. Keep it on hold while checking the original delivery.' : update.stale ? 'The job or customer changed. Prepare the current update again.' : update.retryBlocked ? 'The provider idempotency window expired. Verify the original delivery before taking another outward action.' : 'This customer update is stopped or already has an active delivery attempt.');
      const attemptId = crypto.randomUUID();
      const started = new Date(update.attempts.reduce((latest, attempt) => Math.max(latest, Date.parse(attempt.startedAt) + 1), now().getTime()));
      await tx.query(`INSERT INTO customer_update_attempts (id, update_id, request_key, request_hash, payload_hash, idempotency_key, status, provider_attempted, started_at, lease_until, organization_id)
        VALUES ($1, $2, $3, $4, $5, $6, 'sending', false, $7, $8, $9)`, [attemptId, updateId, requestKey, requestHash, payloadHash, idempotencyKey(updateId), started.toISOString(), new Date(started.getTime() + LEASE_MS).toISOString(), store.tenantId]);
      return { update, attemptId, startedAt: started.toISOString() };
    });
    if (!reserved.attemptId) return reserved.update;
    const update = reserved.update;
    let outcome: CustomerUpdateDelivery;
    try {
      outcome = options.transport ? await options.transport.deliver({ power: 'mail.send', from: update.from, to: update.to, subject: update.subject, text: update.text, idempotencyKey: idempotencyKey(update.id) }, async (connectionReference) => {
        if (!HASH.test(connectionReference)) throw new UpdateEligibilityError('The host did not verify the email-service connection.');
        await atomic(async (tx) => {
          const current = (await records(store, tx, now())).find((row) => row.id === updateId);
          if (!current || current.stale || current.stopped || current.retryBlocked || current.recoveryHeld || current.connectionUnverified || current.status === 'accepted' || current.payloadHash !== payloadHash) throw new UpdateEligibilityError('Current records, recovery state or the retry window changed. Review the update again.');
          if (current.connectionReference && current.connectionReference !== connectionReference) throw new UpdateEligibilityError('This update is bound to a different email-service connection. Use the original connection or keep the update on hold.');
          const sealed = await tx.query('UPDATE customer_update_attempts SET connection_reference = $1, provider_attempted = true WHERE id = $2 AND update_id = $3 AND organization_id = $4 AND status = \'sending\' RETURNING id', [connectionReference, reserved.attemptId, updateId, store.tenantId]);
          if (!sealed.length) throw new UpdateEligibilityError('The delivery checkpoint changed. Review the saved outcome.');
        });
      }) : { status: 'refused', providerAttempted: false, detail: 'Customer email transport is unavailable. The prepared update was kept.' };
    } catch { outcome = { status: 'unknown', providerAttempted: true, detail: 'The delivery attempt ended without a confirmed result. Check the provider history before retrying.' }; }
    if (!['accepted', 'failed', 'refused', 'unknown'].includes(outcome.status) || outcome.status === 'accepted' && (!outcome.providerAttempted || !outcome.providerReference?.trim())) outcome = { status: 'unknown', providerAttempted: true, detail: 'The transport did not return valid acceptance evidence.' };
    const finishedAt = new Date(Math.max(now().getTime(), Date.parse(reserved.startedAt!))).toISOString();
    await atomic((tx) => tx.query('UPDATE customer_update_attempts SET status = $1, provider_attempted = $2, provider_reference = $3, detail = $4, finished_at = $5 WHERE id = $6 AND update_id = $7 AND organization_id = $8', [outcome.status, outcome.providerAttempted, outcome.providerReference?.slice(0, 200) ?? null, outcome.detail.slice(0, 500), finishedAt, reserved.attemptId, updateId, store.tenantId]));
    const completed = (await read()).find((row) => row.id === updateId);
    if (!completed) throw new Error('The delivery result could not be reopened. Inspect the saved outbox before retrying.');
    return completed;
  }
  return { read, contacts, setCustomerEmail, prepare, deliver, stop, reconcileRestored };
}
export type CustomerUpdates = ReturnType<typeof createCustomerUpdates>;
