import type { JobHandoffsState, JobHandoffsTool } from '../src/data/job-handoffs';

export interface ResponsibilityContext {
  people: { id: string; name: string; identityReference: string }[];
  jobs: { id: string; fingerprint: string; responsiblePersonId: string | null; pendingHandoffId: string | null; revision: number; responsibility: string | null }[];
}
interface BoundResponsibility {
  projectId: string; fingerprint: string; responsibility: string; evidenceReference: string;
  personId: string; personName: string; personIdentityReference: string;
  previousPersonId: string | null; previousPersonName: string | null; previousResponsibility: string | null; revision: number;
}
export type ResponsibilityProposal = BoundResponsibility & (
  | { kind: 'assign-responsibility' }
  | { kind: 'update-responsibility' }
  | { kind: 'request-handoff' }
);
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value: Record<string, unknown>, expected: string[]) => Object.keys(value).length === expected.length && expected.every((key) => Object.hasOwn(value, key));
const short = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const hash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

/** Bounded, exact identity context. Missing/oversized context is unsupported, never guessed or truncated. */
export function parseResponsibilityContext(raw: unknown, allowedProjectIds: readonly string[]): ResponsibilityContext | null {
  if (!object(raw) || !keys(raw, ['people', 'jobs']) || !Array.isArray(raw.people) || raw.people.length > 50 || !Array.isArray(raw.jobs) || raw.jobs.length > 100) return null;
  const people: ResponsibilityContext['people'] = [], jobs: ResponsibilityContext['jobs'] = [];
  const identities = new Set<string>(), personIds = new Set<string>(), jobIds = new Set<string>(), pendingIds = new Set<string>();
  for (const row of raw.people) {
    if (!object(row) || !keys(row, ['id', 'name', 'identityReference']) || !short(row.id, 100) || !short(row.name, 200) || !short(row.identityReference, 200) || personIds.has(row.id) || identities.has(row.identityReference)) return null;
    personIds.add(row.id); identities.add(row.identityReference); people.push({ id: row.id, name: row.name, identityReference: row.identityReference });
  }
  for (const row of raw.jobs) {
    if (!object(row) || !keys(row, ['id', 'fingerprint', 'responsiblePersonId', 'pendingHandoffId', 'revision', 'responsibility']) || !short(row.id, 100) || !allowedProjectIds.includes(row.id) || jobIds.has(row.id) || !hash(row.fingerprint)
      || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 0) return null;
    if (row.responsiblePersonId === null) {
      if (row.revision !== 0 || row.responsibility !== null || row.pendingHandoffId !== null) return null;
    } else if (!short(row.responsiblePersonId, 100) || !personIds.has(row.responsiblePersonId) || row.revision === 0 || !short(row.responsibility, 2000)) return null;
    if (row.pendingHandoffId !== null && (!short(row.pendingHandoffId, 100) || pendingIds.has(row.pendingHandoffId))) return null;
    if (row.pendingHandoffId !== null) pendingIds.add(row.pendingHandoffId as string);
    jobIds.add(row.id);
    jobs.push({ id: row.id, fingerprint: row.fingerprint, responsiblePersonId: row.responsiblePersonId as string | null, pendingHandoffId: row.pendingHandoffId as string | null, revision: row.revision, responsibility: row.responsibility as string | null });
  }
  const parsed = { people, jobs };
  return JSON.stringify(parsed).length <= 30_000 ? parsed : null;
}

export function responsibilityContextFromState(state: JobHandoffsState, allowedProjectIds: readonly string[]): ResponsibilityContext | null {
  if (state.people.length > 50 || state.jobs.length > 100) return null;
  return parseResponsibilityContext({
    people: state.people.map(({ id, name, identityReference }) => ({ id, name, identityReference })),
    jobs: state.jobs.filter((job) => allowedProjectIds.includes(job.id)).map((job) => ({ id: job.id, fingerprint: job.fingerprint, responsiblePersonId: job.responsibility?.person.id ?? null, pendingHandoffId: job.handoffs.find((handoff) => handoff.status === 'pending')?.id ?? null, revision: job.responsibility?.revision ?? 0, responsibility: job.responsibility?.responsibility ?? null })),
  }, allowedProjectIds);
}

/** Raw model output contains intent only. Identity labels, prior duties and review binding come from records. */
export function parseResponsibilityProposal(raw: unknown, context: ResponsibilityContext, ownerUtterance: string): ResponsibilityProposal | null {
  if (!object(raw) || !short(ownerUtterance, 2000) || !short(raw.responsibility, 2000) || /[\p{Cc}\p{Cf}]/u.test(raw.responsibility.replace(/[\r\n\t]/g, ''))) return null;
  const job = context.jobs.find((candidate) => candidate.id === raw.projectId);
  if (!job) return null;
  let kind: ResponsibilityProposal['kind'], personId: string;
  if (raw.kind === 'assign-responsibility' && keys(raw, ['kind', 'projectId', 'personId', 'responsibility']) && job.responsiblePersonId === null && short(raw.personId, 100)) { kind = raw.kind; personId = raw.personId; }
  else if (raw.kind === 'update-responsibility' && keys(raw, ['kind', 'projectId', 'responsibility']) && job.responsiblePersonId) { kind = raw.kind; personId = job.responsiblePersonId; }
  else if (raw.kind === 'request-handoff' && keys(raw, ['kind', 'projectId', 'toPersonId', 'responsibility']) && job.responsiblePersonId && job.pendingHandoffId === null && short(raw.toPersonId, 100) && raw.toPersonId !== job.responsiblePersonId) { kind = raw.kind; personId = raw.toPersonId; }
  else return null;
  const person = context.people.find((candidate) => candidate.id === personId), previous = context.people.find((candidate) => candidate.id === job.responsiblePersonId);
  if (!person) return null;
  const excerpt = ownerUtterance.normalize('NFKC').replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, 460);
  if (!excerpt) return null;
  return { kind, projectId: job.id, fingerprint: job.fingerprint, responsibility: raw.responsibility.trim(), evidenceReference: `Owner instruction (excerpt): ${excerpt}`,
    personId: person.id, personName: person.name, personIdentityReference: person.identityReference,
    previousPersonId: job.responsiblePersonId, previousPersonName: previous?.name ?? null, previousResponsibility: job.responsibility, revision: job.revision };
}

export function responsibilityReview(proposal: ResponsibilityProposal): { heading: string; details: string[] } {
  const person = `${proposal.personName} · ${proposal.personIdentityReference}`;
  if (proposal.kind === 'request-handoff') return { heading: 'Request this responsibility handoff?', details: [
    `${proposal.previousPersonName} → ${person}`, `Current duties: ${proposal.previousResponsibility}`, `Proposed duties: ${proposal.responsibility}`,
    `Source revision ${proposal.revision}. Current person stays responsible until actual recipient acceptance is recorded. No message is sent and no access is granted.`, proposal.evidenceReference,
  ] };
  return { heading: proposal.kind === 'assign-responsibility' ? 'Assign this responsibility?' : 'Update current responsibilities?', details: [person, proposal.responsibility,
    proposal.kind === 'assign-responsibility' ? 'Owner assignment only. No recipient acceptance or staff access is inferred.' : 'Responsible person stays the same. Prior duties remain in history.', proposal.evidenceReference] };
}

/** Called only after owner review; the normal operation rechecks authority, work and responsibility. */
export function applyResponsibilityProposal(tool: JobHandoffsTool, proposal: ResponsibilityProposal, requestId: string): Promise<string> {
  if (proposal.kind === 'assign-responsibility') return tool.assignResponsibility(proposal.projectId, proposal.personId, proposal.responsibility, proposal.evidenceReference, requestId, proposal.fingerprint);
  if (proposal.kind === 'update-responsibility') return tool.updateResponsibility(proposal.projectId, proposal.responsibility, proposal.evidenceReference, requestId, proposal.fingerprint);
  if (proposal.kind === 'request-handoff') return tool.requestHandoff(proposal.projectId, proposal.personId, proposal.responsibility, proposal.evidenceReference, requestId, proposal.fingerprint);
  throw new Error('This is not a supported responsibility proposal.');
}
