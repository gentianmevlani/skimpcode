import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ExtraGroup, ExtraItem, ExtrasState, ExtrasTool } from '../../data/extras-tool';
import { verifyExtrasRules, withCommercialPo, withSchedulingDeposit } from '../../data/extras-rules';
import { formatUsdCents } from '../../data/money-format';
import { centsToMajor } from '../../data/money';
import './extras-tool.css';

export type ExtrasRun = (perform: () => Promise<unknown>, notice: string) => Promise<boolean>;
export type RulePreview = Awaited<ReturnType<ExtrasTool['preview']>>;
const GROUPS: readonly [ExtraGroup, string][] = [
  ['waiting', 'Waiting on customer'], ['ready', 'Ready to invoice'],
  ['allocated', 'Allocated to drafts'], ['needs-decision', 'Needs a decision'],
];
const amount = (cents: number, currency = 'USD') => currency === 'USD' ? formatUsdCents(cents) : `${centsToMajor(cents)} ${currency}`;

/** A kept interface over shared records. Buttons and agent operations use the same ExtrasTool. */
export function ExtrasToolView({ state, tool, busy, run, agentPreview }: { state: ExtrasState; tool: ExtrasTool; busy: boolean; run: ExtrasRun; agentPreview?: RulePreview | null }) {
  const [preview, setPreview] = useState<RulePreview | null>(null);
  const [poRequired, setPoRequired] = useState(state.rules.commercialPoRequired);
  const [depositPercent, setDepositPercent] = useState(String(state.rules.schedulingDepositPercent));
  useEffect(() => { setPoRequired(state.rules.commercialPoRequired); setDepositPercent(String(state.rules.schedulingDepositPercent)); }, [state.ruleHash]);
  useEffect(() => { if (agentPreview) { const rules = verifyExtrasRules(agentPreview.source); setPreview(agentPreview); setPoRequired(rules.commercialPoRequired); setDepositPercent(String(rules.schedulingDepositPercent)); } }, [agentPreview]);
  const validDepositPercent = /^\d{1,3}$/.test(depositPercent) && Number(depositPercent) <= 100;
  const previewRules = preview ? verifyExtrasRules(preview.source) : null;

  return <section className="extras" aria-label="Extras">
    <header className="extras__header">
      <div><h1>Extras</h1><p>Track extra work from customer acceptance to an invoice draft.</p></div>
      {!state.kept ? <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void run(() => tool.keep(), 'Extras kept in Your tools.')}>Keep doing it this way</button> : <span className="extras__saved">Kept in Your tools</span>}
    </header>
    <div className="extras__source"><p className="extras__quiet">Business records on this Mac · Checked <time dateTime={state.checkedAt}>{new Date(state.checkedAt).toLocaleTimeString()}</time></p><button type="button" className="morf__btn" disabled={busy} onClick={() => void run(async () => undefined, 'Extras refreshed from current business records.')}>Refresh records</button></div>

    {!state.items.length ? <p className="extras__empty">No extra work recorded yet. Add your first extra below.</p> : null}
    <div className="extras__groups">
      {GROUPS.map(([group, label]) => <section key={group} data-extra-group={group} className="extras__group" aria-label={label}>
        <h2>{label}<span>{state.items.filter((item) => item.group === group).length}</span></h2>
        {state.items.filter((item) => item.group === group).map((item) => <ExtraRow key={item.id} item={item} tool={tool} busy={busy} run={run} />)}
        {!state.items.some((item) => item.group === group) ? <p className="extras__quiet">Nothing here.</p> : null}
      </section>)}
    </div>

    <details className="extras__panel"><summary>Add extra work</summary><AddExtra state={state} tool={tool} busy={busy} run={run} /></details>

    <section className="extras__panel" aria-label="How Extras works">
      <h2>How Extras works</h2>
      <p>Customer acceptance must identify this exact work and amount. Internal approval alone does not qualify. Rejected work stays out.</p>
      <label className="extras__check"><input type="checkbox" checked={poRequired} disabled={busy || !state.kept} onChange={(event) => { setPoRequired(event.target.checked); setPreview(null); }} />Commercial jobs need a purchase order</label>
      <label>Deposit before Jobs scheduling (%)<input aria-label="Scheduling deposit percent" type="number" min="0" max="100" step="1" value={depositPercent} disabled={busy || !state.kept} onChange={(event) => { setDepositPercent(event.target.value); setPreview(null); }} /></label>
      <p className="extras__quiet">Whole percentage from 0 to 100; zero removes the minimum. This changes new Jobs bookings. Extra-work acceptance and allocations stay the same.</p>
      <button type="button" className="morf__btn" disabled={busy || !state.kept || !validDepositPercent || poRequired === state.rules.commercialPoRequired && Number(depositPercent) === state.rules.schedulingDepositPercent} onClick={() => void run(async () => setPreview(await tool.preview(withSchedulingDeposit(withCommercialPo(state.source, poRequired), Number(depositPercent)))), 'Rule preview ready. Review affected work below.')}>Preview rule change</button>
      {!state.kept ? <p className="extras__quiet">Keep Extras to retain and change its rules.</p> : null}
      {preview ? <div className="extras__preview" role="region" aria-label="Rule change preview">
        <h3>Review shared work rules</h3>
        <p>Commercial purchase orders: {previewRules?.commercialPoRequired ? 'required' : 'optional'} · Deposit before new Jobs bookings: {previewRules?.schedulingDepositPercent}%</p>
        <p>{preview.affected.length} extra{preview.affected.length === 1 ? '' : 's'} change eligibility. Existing drafts and allocations stay in history.</p>
        <p>{preview.affectedJobs.length} jobs change requirements for new scheduling or invoice preparation. Existing bookings remain in history.</p>
        <ul>{preview.affected.map((item) => <li key={item.id}><strong>{item.title}</strong> — {item.reason}</li>)}</ul>
        <ul>{preview.affectedJobs.map((job) => <li key={job.id}><strong>{job.name}</strong> — {job.reason}</li>)}</ul>
        <div className="extras__actions">
          <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void (async () => { if (await run(() => tool.activate(preview.source, preview.baseHash, preview.inputHash), 'Extras rules updated. Existing evidence preserved.')) setPreview(null); })()}>Apply rule change</button>
          <button type="button" className="morf__btn" disabled={busy} onClick={() => setPreview(null)}>Cancel</button>
        </div>
      </div> : null}
    </section>

    <details className="extras__panel"><summary>History</summary>
      <h3>Rule versions</h3>
      {state.history.length ? <ol>{state.history.map((version) => <li key={version.hash}><strong>{version.summary}</strong><br /><time dateTime={version.createdAt}>{new Date(version.createdAt).toLocaleString()}</time> · <code>{version.hash.slice(0, 12)}</code>{version.hash === state.ruleHash ? ' · Current rules' : ''}</li>)}</ol> : <p>No saved versions yet.</p>}
      <h3>Recent activity</h3>
      {state.activity.length ? <ul>{state.activity.map((entry) => <li key={entry.id}>{entry.summary} · <time dateTime={entry.createdAt}>{new Date(entry.createdAt).toLocaleString()}</time>{entry.subjectId ? <><br /><small>Record {entry.subjectId}</small></> : null}</li>)}</ul> : <p>No completed operations yet.</p>}
      <details><summary>Current rule source</summary><pre>{state.source}</pre></details>
    </details>
  </section>;
}

function ExtraRow({ item, tool, busy, run }: { item: ExtraItem; tool: ExtrasTool; busy: boolean; run: ExtrasRun }) {
  const [reference, setReference] = useState('');
  const [jobType, setJobType] = useState(item.commercial === null ? '' : item.commercial ? 'commercial' : 'residential');
  const [po, setPo] = useState(item.purchaseOrder ?? '');
  const [termsReference, setTermsReference] = useState(item.termsReference ?? '');
  const request = useRef(crypto.randomUUID());
  const draft = item.draft;
  return <article className="extras__item">
    <div className="extras__itemtitle"><h3>{item.title}</h3><strong>{item.amountCents > 0 ? amount(item.amountCents, item.currency) : 'Needs amount'}</strong></div>
    <p className="extras__quiet">{item.job}</p><p>{item.reason}</p>
    {item.evidence ? <p className="extras__evidence">Evidence: {item.evidence}</p> : null}
    {item.sources.length ? <details><summary>Source records</summary>{item.sources.map((source) => <p key={`${source.name}:${source.sourceId}`} className="extras__quiet">{source.name} · {source.file} · Record {source.sourceId}<br />Snapshot imported <time dateTime={source.importedAt}>{new Date(source.importedAt).toLocaleString()}</time> · File {source.fileHash.slice(0, 12)}<br />Unbilled review: {source.unbilledReference}</p>)}</details> : null}
    {item.group !== 'allocated' ? <details><summary>Customer evidence</summary>
      <label>Reference to the customer request or acceptance<input aria-label={`Evidence reference for ${item.title}`} value={reference} maxLength={500} onChange={(event) => setReference(event.target.value)} placeholder="Email, signed change order, or document reference" /></label>
      <p className="extras__quiet">Record acceptance only when the reference confirms the customer accepted {item.amountCents > 0 ? amount(item.amountCents, item.currency) : 'the exact amount'} for this work.</p>
      <div className="extras__actions">
        <button type="button" className="morf__btn" disabled={busy || !reference.trim()} onClick={() => void run(() => tool.recordCustomerRequest(item.id, reference, item.fingerprint), 'Customer request recorded. Waiting for their response.')}>Record customer request</button>
        <button type="button" className="morf__btn" disabled={busy || !reference.trim()} onClick={() => void run(() => tool.recordAcceptance(item.id, reference, item.fingerprint), 'Customer acceptance recorded for this work and amount.')}>Record customer acceptance</button>
      </div>
    </details> : null}
    <details><summary>Job terms</summary>
      <label>Job type<select aria-label={`Job type for ${item.title}`} value={jobType} onChange={(event) => setJobType(event.target.value)}><option value="">Choose job type</option><option value="residential">Residential</option><option value="commercial">Commercial</option></select></label>
      <label>Purchase order<input aria-label={`Purchase order for ${item.title}`} value={po} maxLength={150} onChange={(event) => setPo(event.target.value)} /></label>
      <label>Evidence reference<input aria-label={`Job terms evidence for ${item.title}`} value={termsReference} maxLength={500} onChange={(event) => setTermsReference(event.target.value)} /></label>
      <button type="button" className="morf__btn" disabled={busy || !jobType || !termsReference.trim()} onClick={() => void run(() => tool.setJobTerms(item.projectId, jobType === 'commercial', po, termsReference), 'Job terms saved for every extra on this job.')}>Save job terms</button>
    </details>
    {item.group === 'ready' ? <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void run(() => tool.prepareDraft(item.id, request.current, item.fingerprint), 'Draft saved. Work allocated once. Nothing sent to the customer.')}>Prepare invoice draft</button> : null}
    {draft ? <details className="extras__draft"><summary>Saved draft · {amount(draft.amountCents, draft.currency)}</summary>
      <p>{draft.title} · {amount(draft.amountCents, draft.currency)}</p><p>Customer acceptance used: {draft.acceptanceReference}</p><p className="extras__quiet">SkimpCode draft {draft.id}<br />Prepared {new Date(draft.createdAt).toLocaleString()} · Rule version {draft.ruleHash.slice(0, 12)}<br />This draft has not been issued or sent.</p>
      <button type="button" className="morf__btn" onClick={() => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = `morf-draft-${draft.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}>Download draft</button>
    </details> : null}
  </article>;
}

function AddExtra({ state, tool, busy, run }: { state: ExtrasState; tool: ExtrasTool; busy: boolean; run: ExtrasRun }) {
  const [title, setTitle] = useState('');
  const [dollars, setDollars] = useState('');
  const [projectId, setProjectId] = useState(state.jobs.length ? state.jobs[0]!.id : 'new');
  const [jobName, setJobName] = useState('');
  const [jobNumber, setJobNumber] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run(async () => {
      if (!/^\d+(?:\.\d{1,2})?$/.test(dollars)) throw new Error('Enter a USD amount with at most two decimal places.');
      const [whole, fraction = ''] = dollars.split('.');
      if (Number(whole) * 100 + Number(fraction.padEnd(2, '0')) <= 0) throw new Error('An extra needs a price above zero.');
      await tool.addExtra({ title, amountCents: Number(whole) * 100 + Number(fraction.padEnd(2, '0')), ...(projectId === 'new' ? { newJob: { name: jobName, number: jobNumber } } : { projectId }) });
    }, 'Extra work recorded. Customer acceptance still required.')) { setTitle(''); setDollars(''); }
  };
  return <form className="extras__add" onSubmit={(event) => void submit(event)}>
    <label>Work description<input aria-label="Extra work description" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} required /></label>
    <label>Amount in USD<input aria-label="Extra amount in USD" inputMode="decimal" value={dollars} onChange={(event) => setDollars(event.target.value)} required /></label>
    <label>Job<select aria-label="Job for extra work" value={projectId} onChange={(event) => setProjectId(event.target.value)}>{state.jobs.map((job) => <option value={job.id} key={job.id}>{job.name} · {job.number}</option>)}<option value="new">New job…</option></select></label>
    {projectId === 'new' ? <><label>Job name<input aria-label="New job name" value={jobName} maxLength={200} onChange={(event) => setJobName(event.target.value)} required /></label><label>Job number<input aria-label="New job number" value={jobNumber} maxLength={80} onChange={(event) => setJobNumber(event.target.value)} required /></label></> : null}
    <button type="submit" className="morf__btn" disabled={busy}>Add extra</button>
  </form>;
}
