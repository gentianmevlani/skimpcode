import { useState } from 'react';
import type { JobFollowup, JobItem, JobsTool } from '../../data/jobs-tool';
import type { JobsRequest, JobsRun } from './JobsWorkspace';

export function localCalendarDay(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export function FollowupQueue({ jobs }: { jobs: JobItem[] }) {
  const today = localCalendarDay();
  const pending = jobs.flatMap((job) => job.followups.filter((followup) => followup.status === 'pending').map((followup) => ({ job, followup }))).sort((a, b) => a.followup.due.localeCompare(b.followup.due) || a.followup.id.localeCompare(b.followup.id));
  return <section className="extras__panel" aria-label="Customer follow-up queue"><h2>Customer follow-ups</h2>
    <p className="extras__quiet">{pending.length} pending · {pending.filter(({ followup }) => followup.due <= today).length} due today or overdue. Nothing sends automatically.</p>
    {pending.length ? <ul className="jobs__queue">{pending.map(({ job, followup }) => <li key={followup.id}><a href={`#job-${job.id}`}>{job.customer} · {job.number}</a><span>{followup.due < today ? 'Overdue' : followup.due === today ? 'Today' : 'Due'} {followup.due} · {followup.channel}</span><p>{followup.purpose}</p></li>)}</ul> : <p>No pending follow-ups. Plan one on an inquiry or job.</p>}
  </section>;
}

export function JobFollowups({ job, tool, busy, run, request }: { job: JobItem; tool: JobsTool; busy: boolean; run: JobsRun; request: JobsRequest }) {
  const [due, setDue] = useState(''), [channel, setChannel] = useState<JobFollowup['channel']>('call'), [purpose, setPurpose] = useState(''), [draftText, setDraftText] = useState('');
  return <details><summary>Follow-ups · {job.followups.filter((row) => row.status === 'pending').length} pending</summary>
    {job.inquiry ? <p>Contact: {job.inquiry.contactInstructions}</p> : null}
    <form onSubmit={(event) => { event.preventDefault(); const value = { due, channel, purpose, draftText }; void (async () => { if (await run(() => tool.planFollowup(job.id, value, request(`${job.id}:followup`, [value, job.fingerprint]), job.fingerprint), 'Follow-up planned. Nothing sent to the customer.')) { setPurpose(''); setDraftText(''); } })(); }}>
      <label>Follow-up date<input aria-label={`Follow-up date for ${job.number}`} type="date" value={due} required disabled={busy} onChange={(event) => setDue(event.target.value)} /></label>
      <label>Channel<select aria-label={`Follow-up channel for ${job.number}`} value={channel} disabled={busy} onChange={(event) => setChannel(event.target.value as JobFollowup['channel'])}><option value="call">Call</option><option value="email">Email</option><option value="text">Text</option><option value="other">Other</option></select></label>
      <label>Purpose<input aria-label={`Follow-up purpose for ${job.number}`} value={purpose} maxLength={500} required disabled={busy} onChange={(event) => setPurpose(event.target.value)} /></label>
      <label>Message draft or call notes<textarea aria-label={`Follow-up draft for ${job.number}`} value={draftText} maxLength={4000} disabled={busy} onChange={(event) => setDraftText(event.target.value)} /></label>
      <button type="submit" className="morf__btn" disabled={busy}>Plan customer follow-up</button>
    </form>
    <p className="extras__quiet">Complete after contacting the customer; record what happened. Cancel explicitly if no longer needed. This queue has no automatic delivery or background reminders.</p>
    {job.followups.map((followup) => <FollowupOutcome key={followup.id} followup={followup} job={job} tool={tool} busy={busy} run={run} request={request} />)}
  </details>;
}

function FollowupOutcome({ followup, job, tool, busy, run, request }: { followup: JobFollowup; job: JobItem; tool: JobsTool; busy: boolean; run: JobsRun; request: JobsRequest }) {
  const [reference, setReference] = useState('');
  const resolve = (outcome: 'completed' | 'cancelled') => run(() => tool.resolveFollowup(job.id, followup.id, outcome, reference, request(`${followup.id}:outcome`, [outcome, reference])), `Follow-up ${outcome}. Outcome reference saved.`);
  return <section className="jobs__followup" aria-label={`Follow-up: ${followup.purpose}`}><h3>{followup.purpose}</h3><p>{followup.due} · {followup.channel} · {followup.status}</p>
    {followup.draftText ? <p className="jobs__drafttext">{followup.draftText}</p> : null}
    {followup.status === 'pending' ? <><label>Outcome reference<input aria-label={`Outcome for ${followup.purpose}`} value={reference} maxLength={500} disabled={busy} onChange={(event) => setReference(event.target.value)} /></label>
      <button type="button" className="morf__btn" disabled={busy || !reference.trim()} onClick={() => void resolve('completed')}>Complete follow-up</button><button type="button" className="morf__btn" disabled={busy || !reference.trim()} onClick={() => void resolve('cancelled')}>Cancel follow-up</button></> : <p>Outcome: {followup.outcomeReference}</p>}
  </section>;
}
