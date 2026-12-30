import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash } from './extras-rules';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown> & { id: string };
export const JOB_HANDOFF_OPERATIONS = ['create-responsible-person', 'assign-responsibility', 'update-responsibility', 'request-handoff', 'resolve-handoff'] as const;
type Operation = typeof JOB_HANDOFF_OPERATIONS[number];
export interface ResponsiblePerson { id: string; identityReference: string; name: string; contactReference: string }
export interface JobResponsibility {
  id: string; revision: number; person: ResponsiblePerson; responsibility: string; evidenceReference: string;
  workFingerprint: string; sourceHandoffId: string | null; recordedAt: string;
}
export interface JobHandoff {
  id: string; baseRevision: number; from: ResponsiblePerson; fromResponsibility: string; to: ResponsiblePerson; responsibility: string;
  workFingerprint: string; requestReference: string; requestedAt: string; status: 'pending' | 'accepted' | 'rejected' | 'cancelled';
  evidenceReference: string | null; recordedAt: string | null; stale: boolean; canAccept: boolean;
}
export interface JobResponsibilityItem {
  id: string; name: string; number: string; customer: string | null; workFingerprint: string; fingerprint: string;
  responsibility: JobResponsibility | null; history: JobResponsibility[]; handoffs: JobHandoff[];
}
export interface JobHandoffsState { people: ResponsiblePerson[]; jobs: JobResponsibilityItem[] }
export interface HandoffResolution { decision: 'accepted' | 'rejected' | 'cancelled'; reference: string; recipientConfirmed: boolean }
const clean = (value: unknown, max = 500, multiline = false): string => {
  if (typeof value !== 'string' || value.length > max) throw new Error('Enter a valid person, responsibility or evidence reference.');
  const normalized = value.trim().normalize('NFKC');
  if (!normalized || normalized.length > max || /[\p{Cc}\p{Cf}]/u.test(multiline ? normalized.replace(/[\r\n\t]/g, '') : normalized)) throw new Error('Enter a valid person, responsibility or evidence reference.');
  return normalized;
};
const revision = (value: unknown): number => {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 1) throw new Error('Saved responsibility history has an invalid revision.');
  return result;
};
const fingerprint = (value: unknown): string => {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('Saved responsibility history has an invalid work fingerprint.');
  return value;
};
const timestamp = (value: unknown): string => {
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) throw new Error('Saved handoff history has an invalid timestamp.');
  return date.toISOString();
};

/** Shared integrity read for ordinary operation and the existing data-only restore transaction. */
export async function validateJobHandoffRecords(tx: Sql, tenant: string): Promise<JobHandoffsState> {
  const rawPeople = await tx.query<Row>('SELECT * FROM job_responsible_persons WHERE organization_id = $1 ORDER BY name, id', [tenant]);
  const people = rawPeople.map((row): ResponsiblePerson => ({ id: row.id, identityReference: clean(row.identity_reference, 200), name: clean(row.name, 200), contactReference: clean(row.contact_reference, 500) }));
  if (new Set(people.map((person) => person.identityReference)).size !== people.length) throw new Error('Responsible people have conflicting identity references.');
  const byPerson = new Map(people.map((person) => [person.id, person]));
  const person = (id: unknown) => {
    const found = byPerson.get(String(id));
    if (!found) throw new Error('Saved responsibility or handoff has an unresolved person identity.');
    return found;
  };
  const projects = await tx.query<Row>(`SELECT p.id, p.name, p.job_number, p.client_id, p.status, c.name AS customer FROM projects p
    LEFT JOIN clients c ON c.id = p.client_id AND c.organization_id = p.organization_id WHERE p.organization_id = $1 ORDER BY p.name, p.id`, [tenant]);
  const byProject = new Map(projects.map((project) => [project.id, project]));
  const events = await tx.query<Row>('SELECT * FROM job_responsibility_events WHERE organization_id = $1 ORDER BY project_id, revision, id', [tenant]);
  const handoffs = await tx.query<Row>('SELECT * FROM job_handoffs WHERE organization_id = $1 ORDER BY requested_at DESC, id DESC', [tenant]);
  const decisions = await tx.query<Row>('SELECT * FROM job_handoff_decisions WHERE organization_id = $1', [tenant]);
  const receipts = await tx.query<Row>('SELECT * FROM job_handoff_operation_receipts WHERE organization_id = $1', [tenant]);
  const quotes = await tx.query<Row>('SELECT * FROM job_quote_versions WHERE organization_id = $1 ORDER BY revision DESC, created_at DESC, id DESC', [tenant]);
  const bids = await tx.query<Row>('SELECT * FROM bids WHERE organization_id = $1', [tenant]);
  const acceptances = await tx.query<Row>('SELECT * FROM job_customer_acceptances WHERE organization_id = $1 ORDER BY recorded_at DESC, id DESC', [tenant]);
  const bookings = await tx.query<Row>('SELECT * FROM job_bookings WHERE organization_id = $1 ORDER BY created_at DESC, id DESC', [tenant]);
  const completions = await tx.query<Row>('SELECT * FROM job_completions WHERE organization_id = $1', [tenant]);
  const inquiries = await tx.query<Row>('SELECT * FROM job_inquiries WHERE organization_id = $1', [tenant]);
  const byHandoff = new Map(handoffs.map((row) => [row.id, row]));
  const byDecision = new Map(decisions.map((row) => [String(row.handoff_id), row]));
  if (byDecision.size !== decisions.length) throw new Error('A handoff has more than one recorded decision.');
  const history = new Map<string, JobResponsibility[]>();
  for (const event of events) {
    const projectId = String(event.project_id), sequence = history.get(projectId) ?? [], current = sequence.at(-1);
    const next = revision(event.revision), handoffId = event.source_handoff_id ? String(event.source_handoff_id) : null;
    if (!byProject.has(projectId) || next !== sequence.length + 1 || event.event_key !== `${projectId}:${next}`) throw new Error('Saved responsibility history is incomplete or out of sequence.');
    const responsible = person(event.person_id), duties = clean(event.responsibility, 2000, true), work = fingerprint(event.work_fingerprint);
    if (!handoffId && current && current.person.id !== responsible.id) throw new Error('Saved responsibility changed person without an accepted handoff.');
    if (handoffId) {
      const transfer = byHandoff.get(handoffId), decision = byDecision.get(handoffId);
      if (!current || !transfer || decision?.decision !== 'accepted' || transfer.project_id !== projectId || revision(transfer.base_revision) !== current.revision
        || transfer.from_person_id !== current.person.id || transfer.to_person_id !== responsible.id || transfer.responsibility !== duties || transfer.work_fingerprint !== work
        || event.evidence_reference !== decision.evidence_reference) throw new Error('Saved responsibility does not match its accepted handoff evidence.');
    }
    sequence.push({ id: event.id, revision: next, person: responsible, responsibility: duties, evidenceReference: clean(event.evidence_reference), workFingerprint: work, sourceHandoffId: handoffId, recordedAt: timestamp(event.recorded_at) });
    history.set(projectId, sequence);
  }
  for (const handoff of handoffs) {
    const projectId = String(handoff.project_id), base = history.get(projectId)?.find((event) => event.revision === revision(handoff.base_revision));
    person(handoff.from_person_id); person(handoff.to_person_id);
    if (!byProject.has(projectId) || !base || base.person.id !== handoff.from_person_id || base.responsibility !== handoff.from_responsibility || handoff.from_person_id === handoff.to_person_id) throw new Error('Saved handoff has an unresolved source responsibility.');
    clean(handoff.responsibility, 2000, true); clean(handoff.request_reference); fingerprint(handoff.work_fingerprint); timestamp(handoff.requested_at);
    const decision = byDecision.get(handoff.id), transferred = events.filter((event) => event.source_handoff_id === handoff.id);
    if (decision) {
      if (!['accepted', 'rejected', 'cancelled'].includes(String(decision.decision)) || (decision.decision === 'accepted' ? transferred.length !== 1 : transferred.length !== 0)) throw new Error('Saved handoff decision and responsibility history disagree.');
      clean(decision.evidence_reference); timestamp(decision.recorded_at);
    } else if (transferred.length) throw new Error('Saved responsibility has no handoff decision.');
  }
  if (decisions.some((row) => !byHandoff.has(String(row.handoff_id)))) throw new Error('Saved handoff decision has an unresolved request identity.');
  for (const receipt of receipts) {
    const result = receipt.operation === 'create-responsible-person' ? rawPeople : receipt.operation === 'request-handoff' ? handoffs : receipt.operation === 'resolve-handoff' ? decisions : events;
    if (!JOB_HANDOFF_OPERATIONS.includes(receipt.operation as Operation) || !result.some((row) => row.id === receipt.result_id)) throw new Error('Saved handoff receipt has an unresolved operation result.');
    clean(receipt.request_key, 120); fingerprint(receipt.payload_hash); timestamp(receipt.created_at);
  }
  const jobs: JobResponsibilityItem[] = [];
  for (const project of projects) {
    const quote = quotes.find((row) => row.project_id === project.id), bid = quote ? bids.find((row) => row.id === quote.bid_id) : undefined;
    const work = await extrasHash(JSON.stringify([project, quote, bid, quote ? acceptances.find((row) => row.quote_version_id === quote.id) : null,
      bookings.find((row) => row.project_id === project.id), completions.find((row) => row.project_id === project.id), inquiries.find((row) => row.project_id === project.id)]));
    const previous = history.get(project.id) ?? [], current = previous.at(-1) ?? null;
    const requests = handoffs.filter((row) => row.project_id === project.id).map((row): JobHandoff => {
      const decision = byDecision.get(row.id), status = decision ? String(decision.decision) as Exclude<JobHandoff['status'], 'pending'> : 'pending';
      const stale = status === 'pending' && (current?.revision !== Number(row.base_revision) || current?.person.id !== row.from_person_id || row.work_fingerprint !== work);
      return { id: row.id, baseRevision: Number(row.base_revision), from: person(row.from_person_id), fromResponsibility: String(row.from_responsibility), to: person(row.to_person_id), responsibility: String(row.responsibility), workFingerprint: String(row.work_fingerprint), requestReference: String(row.request_reference), requestedAt: timestamp(row.requested_at), status, evidenceReference: decision ? String(decision.evidence_reference) : null, recordedAt: decision ? timestamp(decision.recorded_at) : null, stale, canAccept: status === 'pending' && !stale };
    });
    if (requests.filter((request) => request.status === 'pending').length > 1) throw new Error('This job has conflicting unresolved handoff requests.');
    jobs.push({ id: project.id, name: String(project.name), number: String(project.job_number), customer: project.customer ? String(project.customer) : null, workFingerprint: work, fingerprint: await extrasHash(JSON.stringify([work, current])), responsibility: current, history: previous, handoffs: requests });
  }
  return { people, jobs };
}

/** Owner records responsibility and actual external acknowledgments. This grants no staff access. */
export function createJobHandoffs(store: LocalStore, authorize: WriteAuthorizer) {
  const tenant = store.tenantId;
  async function write(operation: Operation, requestId: string, values: Record<string, unknown>, perform: (tx: Sql) => Promise<string>) {
    const key = clean(requestId, 120), hash = await extrasHash(JSON.stringify([operation, values]));
    const verdict = await authorize({ entity: 'JobHandoffOperation', op: 'insert', values: { operation, requestKey: key, ...values } }, { tenantId: tenant });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'This responsibility operation was denied.');
    if (!store.transaction) throw new Error('Responsibility changes need an atomic business store.');
    return store.transaction(async (tx) => {
      const [prior] = await tx.query<Row>('SELECT * FROM job_handoff_operation_receipts WHERE organization_id = $1 AND request_key = $2', [tenant, key]);
      if (prior) {
        if (prior.operation !== operation || prior.payload_hash !== hash) throw new Error('This request ID belongs to a different responsibility operation or payload.');
        return String(prior.result_id);
      }
      const result = await perform(tx);
      await tx.query(`INSERT INTO job_handoff_operation_receipts (id, request_key, operation, payload_hash, result_id, created_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, clock_timestamp(), $5)`, [key, operation, hash, result, tenant]);
      return result;
    });
  }
  const read = () => store.transaction ? store.transaction((tx) => validateJobHandoffRecords(tx, tenant)) : validateJobHandoffRecords(store, tenant);
  async function current(tx: Sql, projectId: string, expected?: string) {
    const state = await validateJobHandoffRecords(tx, tenant), job = state.jobs.find((row) => row.id === projectId);
    if (!job) throw new Error('This job is not available in this business.');
    if (expected && job.fingerprint !== expected) throw new Error('This job or responsibility changed. Review current work before continuing.');
    return { state, job };
  }
  async function appendResponsibility(tx: Sql, job: JobResponsibilityItem, personId: string, responsibility: string, reference: string, handoffId: string | null = null) {
    const next = (job.responsibility?.revision ?? 0) + 1;
    return (await tx.query<{ id: string }>(`INSERT INTO job_responsibility_events (id, event_key, project_id, revision, person_id, responsibility, evidence_reference, work_fingerprint, source_handoff_id, recorded_at, organization_id)
      VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), $9) RETURNING id`, [`${job.id}:${next}`, job.id, next, personId, responsibility, reference, job.workFingerprint, handoffId, tenant]))[0]!.id;
  }
  function createPerson(input: { identityReference: string; name: string; contactReference: string }, requestId: string) {
    const identityReference = clean(input.identityReference, 200), name = clean(input.name, 200), contactReference = clean(input.contactReference, 500);
    return write('create-responsible-person', requestId, { identityReference, name, contactReference }, async (tx) => {
      const [prior] = await tx.query<Row>('SELECT * FROM job_responsible_persons WHERE organization_id = $1 AND identity_reference = $2', [tenant, identityReference]);
      if (prior) { if (prior.name === name && prior.contact_reference === contactReference) return prior.id; throw new Error('This person identity already has different details. Review the original identity before creating another.'); }
      return (await tx.query<{ id: string }>('INSERT INTO job_responsible_persons (id, identity_reference, name, contact_reference, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4) RETURNING id', [identityReference, name, contactReference, tenant]))[0]!.id;
    });
  }
  function assignResponsibility(projectId: string, personId: string, responsibility: string, reference: string, requestId: string, expected?: string) {
    const duties = clean(responsibility, 2000, true), evidence = clean(reference);
    return write('assign-responsibility', requestId, { projectId, personId, duties, evidence, expected }, async (tx) => {
      const { state, job } = await current(tx, projectId, expected);
      if (!state.people.some((person) => person.id === personId)) throw new Error('This responsible person is not available in this business.');
      if (job.responsibility) {
        if (job.responsibility.person.id === personId && job.responsibility.responsibility === duties && job.responsibility.evidenceReference === evidence) return job.responsibility.id;
        throw new Error('This job already has responsibility. Update duties or request a handoff to another person.');
      }
      return appendResponsibility(tx, job, personId, duties, evidence);
    });
  }
  function updateResponsibility(projectId: string, responsibility: string, reference: string, requestId: string, expected?: string) {
    const duties = clean(responsibility, 2000, true), evidence = clean(reference);
    return write('update-responsibility', requestId, { projectId, duties, evidence, expected }, async (tx) => {
      const { job } = await current(tx, projectId, expected);
      if (!job.responsibility) throw new Error('Assign a responsible person before updating duties.');
      if (job.responsibility.responsibility === duties && job.responsibility.evidenceReference === evidence) return job.responsibility.id;
      return appendResponsibility(tx, job, job.responsibility.person.id, duties, evidence);
    });
  }
  function requestHandoff(projectId: string, toPersonId: string, responsibility: string, reference: string, requestId: string, expected?: string) {
    const duties = clean(responsibility, 2000, true), evidence = clean(reference);
    return write('request-handoff', requestId, { projectId, toPersonId, duties, evidence, expected }, async (tx) => {
      const { state, job } = await current(tx, projectId, expected), from = job.responsibility;
      if (!from) throw new Error('Assign the current responsible person before requesting a handoff.');
      if (!state.people.some((person) => person.id === toPersonId) || from.person.id === toPersonId) throw new Error('Choose a different responsible person from this business.');
      const pending = job.handoffs.find((row) => row.status === 'pending');
      if (pending) {
        if (!pending.stale && pending.to.id === toPersonId && pending.responsibility === duties && pending.requestReference === evidence) return pending.id;
        throw new Error('This job already has a pending handoff. Record its outcome or cancel it before requesting another.');
      }
      return (await tx.query<{ id: string }>(`INSERT INTO job_handoffs (id, project_id, base_revision, from_person_id, from_responsibility, to_person_id, responsibility, work_fingerprint, request_reference, requested_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp(), $9) RETURNING id`, [projectId, from.revision, from.person.id, from.responsibility, toPersonId, duties, job.workFingerprint, evidence, tenant]))[0]!.id;
    });
  }
  function resolveHandoff(projectId: string, handoffId: string, input: HandoffResolution, requestId: string) {
    const evidence = clean(input.reference);
    if (!['accepted', 'rejected', 'cancelled'].includes(input.decision) || typeof input.recipientConfirmed !== 'boolean') throw new Error('Choose a valid handoff outcome.');
    if (input.decision !== 'cancelled' && input.recipientConfirmed !== true) throw new Error('Confirm the recipient’s actual decision and provide its evidence before recording acceptance or rejection.');
    return write('resolve-handoff', requestId, { projectId, handoffId, decision: input.decision, evidence, recipientConfirmed: input.recipientConfirmed }, async (tx) => {
      const { job } = await current(tx, projectId), handoff = job.handoffs.find((row) => row.id === handoffId);
      if (!handoff) throw new Error('This handoff is not available for this job.');
      const [prior] = await tx.query<Row>('SELECT * FROM job_handoff_decisions WHERE organization_id = $1 AND handoff_id = $2', [tenant, handoffId]);
      if (prior) {
        if (prior.decision === input.decision && prior.evidence_reference === evidence) return prior.id;
        throw new Error('This handoff already has an immutable recorded decision. Request a new handoff instead.');
      }
      if (input.decision === 'accepted' && !handoff.canAccept) throw new Error('This handoff is stale because work or responsibility changed. Review it and request a fresh handoff.');
      const decisionId = (await tx.query<{ id: string }>(`INSERT INTO job_handoff_decisions (id, handoff_id, decision, evidence_reference, recorded_at, organization_id)
        VALUES (gen_random_uuid(), $1, $2, $3, clock_timestamp(), $4) RETURNING id`, [handoffId, input.decision, evidence, tenant]))[0]!.id;
      if (input.decision === 'accepted') await appendResponsibility(tx, job, handoff.to.id, handoff.responsibility, evidence, handoff.id);
      return decisionId;
    });
  }
  return { read, createPerson, assignResponsibility, updateResponsibility, requestHandoff, resolveHandoff };
}
export type JobHandoffsTool = ReturnType<typeof createJobHandoffs>;
