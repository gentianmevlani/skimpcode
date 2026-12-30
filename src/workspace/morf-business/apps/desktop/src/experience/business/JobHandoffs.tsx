import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import { bridgeAuthorizer } from '../../data/bridge-authorizer';
import type { WriteAuthorizer } from '../../data/local-writer';
import { createJobHandoffs, type HandoffResolution, type JobHandoff, type JobHandoffsState, type JobHandoffsTool, type JobResponsibilityItem } from '../../data/job-handoffs';
import './job-handoffs.css';

type Run = (perform: () => Promise<unknown>, message: string) => Promise<boolean>;
type Request = (operation: string, values: unknown) => string;

/** One shared owner panel. Person records and acknowledgment evidence do not grant staff access. */
export function JobHandoffs({ authorizer, projectId }: { authorizer?: WriteAuthorizer; projectId?: string }) {
  const store = useLocalStore(), revision = useStoreRevision(), refresh = useRefreshStore();
  const tool = useMemo(() => store ? createJobHandoffs(store, authorizer ?? bridgeAuthorizer()) : null, [store, authorizer]);
  const [state, setState] = useState<JobHandoffsState | null>(null), [selected, setSelected] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const locked = useRef(false), mounted = useRef(true), requests = useRef(new Map<string, { payload: string; key: string }>());
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    let live = true;
    if (tool) void tool.read().then((next) => { if (live) { setState(next); setError(''); } }, (cause: unknown) => { if (live) { setState(null); setError(cause instanceof Error ? cause.message : 'Responsibilities could not be read.'); } });
    return () => { live = false; };
  }, [tool, revision]);
  const request: Request = useCallback((operation, values) => {
    const payload = JSON.stringify(values), prior = requests.current.get(operation);
    if (prior?.payload === payload) return prior.key;
    const key = crypto.randomUUID(); requests.current.set(operation, { payload, key }); return key;
  }, []);
  const run: Run = useCallback(async (perform, message) => {
    if (!tool || locked.current) return false;
    locked.current = true; setBusy(true); setError(''); setNotice('');
    try {
      await perform(); const next = await tool.read();
      if (mounted.current) { setState(next); setNotice(message); refresh(); }
      return true;
    } catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : 'Responsibility changes could not be saved.'); return false; }
    finally { locked.current = false; if (mounted.current) setBusy(false); }
  }, [tool, refresh]);
  const selectedId = projectId ?? (selected || state?.jobs[0]?.id);
  const job = state?.jobs.find((row) => row.id === selectedId);
  return <details className="extras__panel job-handoffs" aria-label="Job responsibilities and handoffs"><summary>Responsibilities &amp; handoffs</summary>
    <p className="extras__quiet">Record who is responsible and the recipient’s actual acknowledgment. These records grant no staff access and do not change booked crews.</p>
    {error ? <p role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    {!state || !tool ? <p role="status">{error ? 'Review the responsibility records before continuing.' : 'Reading responsibilities…'}</p> : <>
      <People state={state} tool={tool} busy={busy} run={run} request={request} />
      {!projectId ? <label>Job<select aria-label="Responsibility job" disabled={busy || !state.jobs.length} value={job?.id ?? ''} onChange={(event) => setSelected(event.target.value)}>{state.jobs.map((row) => <option key={row.id} value={row.id}>{row.number} · {row.name}</option>)}</select></label> : null}
      {!job ? <p>No matching job yet. Add an inquiry before assigning responsibility.</p> : <Responsibility key={job.id} job={job} state={state} tool={tool} busy={busy} run={run} request={request} />}
    </>}
  </details>;
}

function People({ state, tool, busy, run, request }: { state: JobHandoffsState; tool: JobHandoffsTool; busy: boolean; run: Run; request: Request }) {
  const [name, setName] = useState(''), [identity, setIdentity] = useState(''), [contact, setContact] = useState('');
  return <details><summary>Responsible people · {state.people.length}</summary>
    {state.people.length ? <ul>{state.people.map((person) => <li key={person.id}>{person.name} · {person.identityReference}<br /><span className="extras__quiet">{person.contactReference}</span></li>)}</ul> : <p>No people recorded yet.</p>}
    <form onSubmit={(event) => { event.preventDefault(); const value = { name, identityReference: identity, contactReference: contact }; void (async () => { if (await run(() => tool.createPerson(value, request('person', value)), 'Responsible person recorded. No invitation or access granted.')) { setName(''); setIdentity(''); setContact(''); } })(); }}>
      <label>Person name<input aria-label="Responsible person name" value={name} maxLength={200} required disabled={busy} onChange={(event) => setName(event.target.value)} /></label>
      <label>Stable person reference<input aria-label="Responsible person identity reference" value={identity} maxLength={200} placeholder="Employee number or another distinct source identity" required disabled={busy} onChange={(event) => setIdentity(event.target.value)} /></label>
      <label>Contact reference<input aria-label="Responsible person contact reference" value={contact} maxLength={500} placeholder="How to reach this person or find their contact record" required disabled={busy} onChange={(event) => setContact(event.target.value)} /></label>
      <button className="morf__btn" type="submit" disabled={busy}>Record responsible person</button>
    </form>
  </details>;
}

function Responsibility({ job, state, tool, busy, run, request }: { job: JobResponsibilityItem; state: JobHandoffsState; tool: JobHandoffsTool; busy: boolean; run: Run; request: Request }) {
  const [personId, setPersonId] = useState(''), [duties, setDuties] = useState(job.responsibility?.responsibility ?? ''), [reference, setReference] = useState('');
  const [target, setTarget] = useState(''), [nextDuties, setNextDuties] = useState(''), [handoffReference, setHandoffReference] = useState('');
  useEffect(() => { setDuties(job.responsibility?.responsibility ?? ''); }, [job.responsibility?.id]);
  const pending = job.handoffs.find((row) => row.status === 'pending');
  return <section aria-label={`Responsibility for ${job.number}`}>
    <h3>{job.number} · {job.name}</h3>
    {job.responsibility ? <p>Responsible: <strong>{job.responsibility.person.name}</strong> · Revision {job.responsibility.revision}<br />{job.responsibility.responsibility}<br /><span className="extras__quiet">Evidence: {job.responsibility.evidenceReference}</span></p> : <p>No responsible person assigned.</p>}
    <details><summary>{job.responsibility ? 'Update current responsibilities' : 'Assign responsibility'}</summary><form onSubmit={(event) => { event.preventDefault(); const values = [personId, duties, reference, job.fingerprint]; void run(() => job.responsibility
      ? tool.updateResponsibility(job.id, duties, reference, request(`${job.id}:duties`, values), job.fingerprint)
      : tool.assignResponsibility(job.id, personId, duties, reference, request(`${job.id}:assign`, values), job.fingerprint), 'Responsibility saved. Prior revisions remain in history.'); }}>
      {!job.responsibility ? <label>Responsible person<select aria-label={`Responsible person for ${job.number}`} value={personId} required disabled={busy} onChange={(event) => setPersonId(event.target.value)}><option value="">Choose a recorded person</option>{state.people.map((person) => <option key={person.id} value={person.id}>{person.name} · {person.identityReference}</option>)}</select></label> : null}
      <label>Responsibilities<textarea aria-label={`Responsibilities for ${job.number}`} value={duties} maxLength={2000} required disabled={busy} onChange={(event) => setDuties(event.target.value)} /></label>
      <label>Assignment evidence<input aria-label={`Responsibility evidence for ${job.number}`} value={reference} maxLength={500} required disabled={busy} onChange={(event) => setReference(event.target.value)} /></label>
      <button className="morf__btn" type="submit" disabled={busy || !state.people.length}>{job.responsibility ? 'Save responsibility revision' : 'Assign responsible person'}</button>
    </form></details>
    {job.responsibility && !pending ? <details><summary>Request a handoff</summary><form onSubmit={(event) => { event.preventDefault(); const values = [target, nextDuties, handoffReference, job.fingerprint]; void run(() => tool.requestHandoff(job.id, target, nextDuties, handoffReference, request(`${job.id}:handoff`, values), job.fingerprint), 'Handoff request recorded. Responsibility stays with the current person until evidenced acceptance.'); }}>
      <label>Proposed recipient<select aria-label={`Handoff recipient for ${job.number}`} value={target} required disabled={busy} onChange={(event) => setTarget(event.target.value)}><option value="">Choose another recorded person</option>{state.people.filter((person) => person.id !== job.responsibility!.person.id).map((person) => <option key={person.id} value={person.id}>{person.name} · {person.identityReference}</option>)}</select></label>
      <label>Proposed responsibilities<textarea aria-label={`Handoff responsibilities for ${job.number}`} value={nextDuties} maxLength={2000} required disabled={busy} onChange={(event) => setNextDuties(event.target.value)} /></label>
      <label>Request evidence<input aria-label={`Handoff request evidence for ${job.number}`} value={handoffReference} maxLength={500} required disabled={busy} onChange={(event) => setHandoffReference(event.target.value)} /></label>
      <button className="morf__btn" type="submit" disabled={busy || !target}>Record handoff request</button>
    </form></details> : null}
    {pending ? <HandoffOutcome key={pending.id} handoff={pending} job={job} tool={tool} busy={busy} run={run} request={request} /> : null}
    <details><summary>Responsibility and handoff history</summary>
      {job.history.length ? <ol>{job.history.map((event) => <li key={event.id}>Revision {event.revision} · {event.person.name} · {event.sourceHandoffId ? 'Accepted handoff' : 'Owner-assigned duties'}<br />{event.responsibility}<br />Evidence: {event.evidenceReference} · <time dateTime={event.recordedAt}>{new Date(event.recordedAt).toLocaleString()}</time></li>)}</ol> : <p>No responsibility history yet.</p>}
      {job.handoffs.map((handoff) => <p key={handoff.id}>{handoff.from.name} → {handoff.to.name} · {handoff.status}<br />From: {handoff.fromResponsibility}<br />To: {handoff.responsibility}<br />Request: {handoff.requestReference}{handoff.evidenceReference ? <><br />Decision: {handoff.evidenceReference}</> : null}</p>)}
    </details>
  </section>;
}

function HandoffOutcome({ handoff, job, tool, busy, run, request }: { handoff: JobHandoff; job: JobResponsibilityItem; tool: JobHandoffsTool; busy: boolean; run: Run; request: Request }) {
  const [reference, setReference] = useState(''), [confirmed, setConfirmed] = useState(false);
  const resolve = (decision: HandoffResolution['decision']) => {
    const value: HandoffResolution = { decision, reference, recipientConfirmed: decision === 'cancelled' ? false : confirmed };
    return run(() => tool.resolveHandoff(job.id, handoff.id, value, request(`${handoff.id}:decision`, value)), decision === 'accepted' ? 'Actual acknowledgment recorded. Responsibility transferred; booked crew unchanged.' : 'Handoff outcome recorded. Current responsibility unchanged.');
  };
  return <section className="job-handoffs__pending" aria-label={`Pending handoff for ${job.number}`}><h3>Pending: {handoff.from.name} → {handoff.to.name}</h3>
    <p>Current duties: {handoff.fromResponsibility}<br />Proposed duties: {handoff.responsibility}<br />Request evidence: {handoff.requestReference}</p>
    {handoff.stale ? <p role="status">Work or responsibility changed after this request. Cancel it and request acknowledgment of the current work.</p> : null}
    <label>Outcome evidence<input aria-label={`Handoff outcome evidence for ${job.number}`} value={reference} maxLength={500} disabled={busy} onChange={(event) => setReference(event.target.value)} /></label>
    <label className="extras__check"><input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />I have {handoff.to.name}’s actual acceptance or rejection of these responsibilities.</label>
    <div className="job-handoffs__actions"><button className="morf__btn" type="button" disabled={busy || !reference.trim() || !confirmed || !handoff.canAccept} onClick={() => void resolve('accepted')}>Record accepted handoff</button>
      <button className="morf__btn" type="button" disabled={busy || !reference.trim() || !confirmed} onClick={() => void resolve('rejected')}>Record rejected handoff</button>
      <button className="morf__btn" type="button" disabled={busy || !reference.trim()} onClick={() => void resolve('cancelled')}>Cancel pending handoff</button></div>
  </section>;
}
