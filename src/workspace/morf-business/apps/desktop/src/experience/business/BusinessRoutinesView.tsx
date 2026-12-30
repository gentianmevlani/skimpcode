import { useEffect, useRef, useState } from 'react';
import type { BusinessRoutinesState, RoutinePreview } from '../../../shared/business-routines';
import type { BusinessRoutines } from '../../data/business-routines';
import { useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import type { ExtrasRun } from './ExtrasToolView';
import { formatUsdCents as usd } from '../../data/money-format';

const time = (value: string) => <time dateTime={value}>{new Date(value).toLocaleString()}</time>;

/** Explicit opt-in controls. Awake-local scheduling belongs to the workspace, not this view. */
export function BusinessRoutinesView({ engine, busy, run }: { engine: BusinessRoutines; busy: boolean; run: ExtrasRun }) {
  const revision = useStoreRevision(), refresh = useRefreshStore();
  const [state, setState] = useState<BusinessRoutinesState | null>(null);
  const [error, setError] = useState('');
  const [scope, setScope] = useState('');
  const [reference, setReference] = useState('');
  const [review, setReview] = useState<{ proposal: RoutinePreview; requestId: string } | null>(null);
  const initialized = useRef<BusinessRoutines | null>(null);
  const disableRequest = useRef<string | null>(null);
  useEffect(() => {
    let live = true; setReview(null); setError('');
    void engine.read().then((next) => {
      if (!live) return;
      setState(next);
      if (initialized.current !== engine) {
        initialized.current = engine; setScope(next.routine?.projectId ?? ''); setReference(next.routine?.authorizationReference ?? '');
      }
    }, (cause) => { if (live) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { live = false; };
  }, [engine, revision]);
  const perform = async (action: () => Promise<unknown>, notice: string, refreshAfter = true) => run(async () => {
    await action(); setState(await engine.read()); if (refreshAfter) refresh();
  }, notice);
  const check = (runId?: string) => perform(async () => {
    const result = await engine.check(runId ? { runId } : undefined);
    if (result.changed) refresh();
  }, 'Routine check finished. Review completed and unresolved work below.', false);
  return <section className="extras" aria-label="Business routines">
    <header className="extras__header"><div><p className="extras__eyebrow">Your business</p><h1>Routines</h1><p>Choose work SkimpCode may repeat while this business is open.</p></div></header>
    {error ? <p role="alert">{error}</p> : !state ? <p role="status">Reading saved routines…</p> : <>
      <section className="extras__panel" aria-label="Extras draft routine"><h2>Prepare eligible Extras drafts</h2>
        <p>Checks current customer acceptance, exact work and amount, job terms, saved rules and your authority. Prepared drafts stay in SkimpCode for review.</p>
        <p className="extras__quiet">Runs while SkimpCode and this business are open. The Mac must be awake. No customer messages or charges are authorized by this routine.</p>
        {state.routine ? <>
          <p role="status">{state.routine.status === 'enabled' ? `Enabled · ${state.routine.scope}` : state.routine.status === 'needs-review' ? 'Paused for review: Extras eligibility rules changed.' : 'Disabled · Saved configuration retained'}</p>
          <p>{state.eligibleCount} extras currently eligible in this scope.</p>
          <p>Last checked: {state.routine.lastCheckedAt ? time(state.routine.lastCheckedAt) : 'Not checked yet'}.</p>
          <p>Owner authorization: {state.routine.authorizationReference}</p>
          <div className="extras__actions">
            <button type="button" className="morf__btn" disabled={busy || state.routine.status !== 'enabled'} onClick={() => void check()}>Check now</button>
            <button type="button" className="morf__btn" disabled={busy || !state.routine.enabled} onClick={() => {
              disableRequest.current ??= crypto.randomUUID();
              void perform(() => engine.disable(disableRequest.current!), 'Routine disabled. Unfinished work preserved.').then((ok) => { if (ok) disableRequest.current = null; });
            }}>Disable routine</button>
          </div>
        </> : <p>No routine enabled. Keeping Extras leaves draft preparation manual.</p>}
      </section>
      <section className="extras__panel"><h2>{state.routine?.status === 'needs-review' ? 'Review changed rules' : 'Choose routine scope'}</h2>
        {!state.kept ? <p>Keep Extras in Your tools before enabling this routine.</p> : null}
        <label>Jobs included<select aria-label="Routine job scope" value={scope} disabled={busy} onChange={(event) => { setScope(event.target.value); setReview(null); }}>
          <option value="">All jobs</option>{state.jobs.map((job) => <option key={job.id} value={job.id}>{job.name} · {job.number}</option>)}
        </select></label>
        <label>Owner authorization note<input aria-label="Routine authorization note" value={reference} maxLength={500} disabled={busy} onChange={(event) => { setReference(event.target.value); setReview(null); }} placeholder="Which work should SkimpCode keep preparing for you?" /></label>
        <button type="button" className="morf__btn" disabled={busy || !state.kept || !reference.trim()} onClick={() => void perform(async () => {
          const proposal = await engine.preview({ projectId: scope || null }); setReview({ proposal, requestId: crypto.randomUUID() });
        }, 'Routine scope checked. Review before enabling.', false)}>Review routine</button>
        {review ? <div className="extras__preview" role="region" aria-label="Routine review"><h3>Enable this repeated work?</h3>
          <p>When SkimpCode is open, prepare eligible Extras drafts for {scope ? state.jobs.find((job) => job.id === scope)?.name : 'all jobs'}, including work that becomes eligible later.</p>
          <p>{review.proposal.readyCount} extras ready now · {review.proposal.excludedCount} excluded or already allocated. Checks handle up to 25 steps at a time.</p>
          {review.proposal.items.length ? <ul>{review.proposal.items.map((item) => <li key={item.id}>{item.title} · {item.job} · {usd(item.amountCents)}</li>)}</ul> : null}
          <p>Changes to Extras eligibility pause this routine until you review them. Customer evidence is checked again before each draft.</p>
          <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void perform(() => engine.enable(review.proposal, reference, review.requestId), 'Reviewed routine enabled. Current authority and eligibility still apply.').then((ok) => { if (ok) setReview(null); })}>Enable reviewed routine</button>
        </div> : null}
      </section>
      <section className="extras__panel"><h2>Routine history</h2>{state.runs.length ? <ol>{state.runs.map((record) => <li key={record.id}>
        <details><summary>{time(record.startedAt)} · {record.status} · {record.prepared} draft steps completed</summary>
          <p>{record.pending} pending · {record.failed} failed · {record.skipped} skipped</p>
          {record.error ? <p>{record.error}</p> : null}
          <ul>{record.steps.map((step) => <li key={step.id}>{step.title} · {step.status}{step.error ? ` · ${step.error}` : ''}{step.draftId ? <span> · Saved draft <code>{step.draftId}</code></span> : null}</li>)}</ul>
          {record.status === 'failed' ? <button type="button" className="morf__btn" disabled={busy || state.routine?.status !== 'enabled'} onClick={() => void check(record.id)}>Retry unfinished work</button> : null}
        </details>
      </li>)}</ol> : <p>No routine runs yet.</p>}</section>
    </>}
  </section>;
}
