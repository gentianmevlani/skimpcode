import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import { bridgeAuthorizer } from '../../data/bridge-authorizer';
import type { WriteAuthorizer } from '../../data/local-writer';
import { createJobsTool, type JobItem, type JobsState, type JobsTool } from '../../data/jobs-tool';
import { centsToMajor } from '../../data/money';
import { verifyExtrasRules, withCommercialPo, withSchedulingDeposit } from '../../data/extras-rules';
import type { JobsPlanAnswer, JobsPlanRequest, JobsProposal } from '../../../shared/jobs-agent';
import type { ZetaPowersBridge } from '../../../shared/zeta-powers-api';
import { businessAgentContextFits } from '../../../shared/business-agent-context';
import { applyResponsibilityProposal, responsibilityContextFromState, responsibilityReview, type ResponsibilityProposal } from '../../../shared/job-responsibility-agent';
import { currentViewsBridge } from './view-bridge';
import type { RulePreview } from './ExtrasToolView';
import { JOB_TRADES, type JobTrade } from '../../data/job-trades';
import { emptyTradeIntake, JobIntake, TradeInquiryFields, tradeIntake, type TradeIntakeForm } from './JobIntake';
import { FollowupQueue, JobFollowups } from './JobFollowups';
import { JobDeposits } from './JobDeposits';
import { JobHandoffs } from './JobHandoffs';
import { CustomerUpdatesPanel } from './CustomerUpdatesPanel';
import { createJobHandoffs } from '../../data/job-handoffs';
import { formatUsdCents as usd } from '../../data/money-format';
import './jobs-workspace.css';

export type JobsRun = (perform: () => Promise<unknown>, notice: string) => Promise<boolean>;
type Run = JobsRun;
const isResponsibility = (proposal: JobsProposal): proposal is ResponsibilityProposal => proposal.kind === 'assign-responsibility' || proposal.kind === 'update-responsibility' || proposal.kind === 'request-handoff';
const usdInput = (value: string) => {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) throw new Error('Enter a USD quote amount with at most two decimal places.');
  const [whole, fraction = ''] = value.trim().split('.');
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new Error('Enter a positive, exact USD quote amount.');
  return cents;
};
const stageLabel = { inquiry: 'Inquiry', quote: 'Quote needs customer acceptance', 'deposit-needed': 'Deposit needed', 'ready-to-schedule': 'Ready to schedule', scheduled: 'Scheduled', 'ready-to-invoice': 'Ready to invoice', drafted: 'Invoice draft saved', 'needs-decision': 'Needs review' };

export function JobsWorkspace({ authorizer, command, planner, powers, initialView = 'all' }: { authorizer?: WriteAuthorizer; command: { id: string; text: string } | null; planner?: (ask: JobsPlanRequest) => Promise<JobsPlanAnswer>; initialView?: 'all' | 'leads' | 'followups'; powers?: ZetaPowersBridge }) {
  const store = useLocalStore(), revision = useStoreRevision(), refresh = useRefreshStore();
  const tool = useMemo(() => store ? createJobsTool(store, authorizer ?? bridgeAuthorizer()) : null, [store, authorizer]);
  const handoffTool = useMemo(() => store ? createJobHandoffs(store, authorizer ?? bridgeAuthorizer()) : null, [store, authorizer]);
  const [state, setState] = useState<JobsState | null>(null), [busy, setBusy] = useState(false), [planning, setPlanning] = useState(false);
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<RulePreview | null>(null), [po, setPo] = useState(false);
  const [depositPercent, setDepositPercent] = useState('0');
  const [proposal, setProposal] = useState<{ value: JobsProposal; model: string; request: string; job?: JobItem } | null>(null);
  const [trade, setTrade] = useState<JobTrade | ''>(''), [view, setView] = useState(initialView);
  useEffect(() => { setView(initialView); }, [initialView]);
  const lock = useRef(false), seen = useRef<string | null>(null), latestCommand = useRef(command);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  latestCommand.current = command;
  const requests = useRef(new Map<string, { payload: string; key: string }>());
  const request = useCallback((operation: string, payload: unknown) => {
    const encoded = JSON.stringify(payload), prior = requests.current.get(operation);
    if (prior?.payload === encoded) return prior.key;
    const key = crypto.randomUUID(); requests.current.set(operation, { payload: encoded, key }); return key;
  }, []);
  useEffect(() => {
    let live = true;
    if (tool) void tool.read().then((value) => { if (live) setState(value); }, (cause: unknown) => { if (live) { setState(null); setError(cause instanceof Error ? cause.message : 'Jobs records could not be read.'); } });
    return () => { live = false; };
  }, [tool, revision]);
  useEffect(() => { if (state) { setPo(state.commercialPoRequired); setDepositPercent(String(state.schedulingDepositPercent)); } }, [state?.ruleHash]);
  const run: Run = useCallback(async (perform, message) => {
    if (!tool || lock.current) return false;
    lock.current = true; setBusy(true); setError(null); setNotice('');
    try { await perform(); const value = await tool.read(); setState(value); setNotice(message); refresh(); return true; }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Jobs could not finish that operation.'); return false; }
    finally { lock.current = false; setBusy(false); }
  }, [tool, refresh]);
  useEffect(() => {
    if (!command || seen.current === command.id || !state || !tool || planning) return;
    seen.current = command.id; setProposal(null); setPreview(null); setError(null);
    if (/^keep doing it this way[.!]?$/i.test(command.text.trim())) { void run(() => tool.keep(request('keep', {})), 'Jobs kept in Your tools.'); return; }
    const interpret = planner ?? currentViewsBridge()?.planJobs;
    if (!interpret) { setError('Agent interpretation needs a selected connection. Jobs controls still work.'); return; }
    if (state.items.length > 100) { setError('Agent interpretation supports up to 100 jobs. Use the controls for this larger business.'); return; }
    const context: JobsPlanRequest = { utterance: command.text, kept: state.kept, commercialPoRequired: state.commercialPoRequired, schedulingDepositPercent: state.schedulingDepositPercent,
      items: state.items.map((job) => ({ id: job.id, name: job.name, customer: job.customer, amountCents: job.quote?.amountCents ?? 0, fingerprint: job.fingerprint, canQuote: job.canQuote, canSchedule: job.canSchedule, canInvoice: job.canInvoice })) };
    setPlanning(true);
    void (async () => {
      if (!handoffTool) throw new Error('Responsibility records are unavailable. Use Jobs controls once the business store is ready.');
      const responsibilities = responsibilityContextFromState(await handoffTool.read(), state.items.map((job) => job.id));
      if (!responsibilities) throw new Error('Agent responsibility context exceeds the supported size. Use Jobs controls for this business.');
      context.responsibilities = responsibilities;
      if (!businessAgentContextFits(context)) throw new Error('Agent context exceeds the supported size. Use Jobs controls for this business.');
      if (!live.current || latestCommand.current?.id !== command.id) return null;
      return interpret(context);
    })().then(async (answer) => {
        if (!answer || !live.current || latestCommand.current?.id !== command.id) return;
        if (!answer.ok) throw new Error(answer.error);
        if (answer.proposal.kind === 'clarify') setNotice(answer.proposal.message);
        else if (answer.proposal.kind === 'open') setNotice('Jobs is showing current customer and work records.');
        else if (answer.proposal.kind === 'preview-rule') {
          if (!state.kept) throw new Error('Keep Jobs before changing its rules.');
          setPreview(await tool.preview(withCommercialPo(state.source, answer.proposal.commercialPoRequired))); setPo(answer.proposal.commercialPoRequired); setDepositPercent(String(state.schedulingDepositPercent));
        } else if (answer.proposal.kind === 'preview-deposit-rule') {
          if (!state.kept) throw new Error('Keep Jobs before changing its rules.');
          setPreview(await tool.preview(withSchedulingDeposit(state.source, answer.proposal.percent))); setDepositPercent(String(answer.proposal.percent)); setPo(state.commercialPoRequired);
        } else { const value = answer.proposal; setProposal({ value, model: answer.model, request: crypto.randomUUID(), job: state.items.find((job) => job.id === value.projectId) }); }
      }).catch((cause: unknown) => { if (live.current && latestCommand.current?.id === command.id) setError(cause instanceof Error ? cause.message : 'Jobs could not interpret this request.'); }).finally(() => { if (live.current) setPlanning(false); });
  }, [command, state, tool, handoffTool, planner, planning, run, request]);
  if (!state || !tool) return <section className="extras jobs" aria-label="Jobs"><p role={error ? 'alert' : 'status'}>{error ?? 'Reading your jobs…'}</p></section>;
  const validDepositPercent = /^\d{1,3}$/.test(depositPercent) && Number(depositPercent) <= 100;
  const previewRules = preview ? verifyExtrasRules(preview.source) : null;
  const responsibilityPreview = proposal && isResponsibility(proposal.value) ? responsibilityReview(proposal.value) : null;
  const filtered = state.items.filter((job) => (!trade || job.inquiry?.trade === trade) && (view === 'all' || view === 'leads' && !job.quote?.accepted && !job.completion || view === 'followups' && job.followups.some((row) => row.status === 'pending')));
  const applyProposal = async () => {
    if (!proposal) return;
    const value = proposal.value;
    const okay = await run(() => value.kind === 'quote' ? tool.reviseQuote(value.projectId, value, proposal.request, value.fingerprint)
      : value.kind === 'schedule' ? tool.scheduleJob(value.projectId, value, proposal.request, value.fingerprint)
      : value.kind === 'followup' ? tool.planFollowup(value.projectId, value, proposal.request, value.fingerprint)
      : isResponsibility(value) && handoffTool ? applyResponsibilityProposal(handoffTool, value, proposal.request)
      : value.kind === 'prepare-draft' ? tool.prepareInvoiceDraft(value.projectId, proposal.request, value.fingerprint) : Promise.reject(new Error('This proposal is not a reviewed Jobs operation.')), 'Reviewed operation completed. Current records were checked again.');
    if (okay) setProposal(null);
  };
  return <section className="extras jobs" aria-label="Jobs">
    <header className="extras__header"><div><h1>Jobs</h1><p>Customer inquiry → quote → accepted work → schedule → completed work → invoice draft</p></div>
      {state.kept ? <span className="extras__saved">Kept in Your tools</span> : <button type="button" className="morf__btn" disabled={busy} onClick={() => void run(() => tool.keep(request('keep', {})), 'Jobs kept in Your tools.')}>Keep doing it this way</button>}
    </header>
    <p className="extras__quiet">Business records on this Mac · Checked <time dateTime={state.checkedAt}>{new Date(state.checkedAt).toLocaleTimeString()}</time> · USD full-job drafts · Tax, invoice delivery and payment processing require separate capabilities.</p>
    {error ? <p role="alert" className="jobs__message">{error}</p> : null}{notice ? <p role="status" className="jobs__message">{notice}</p> : null}
    {planning ? <p role="status">Preparing a proposal with your selected agent. Tool controls remain available.</p> : null}
    {proposal ? <section className="extras__proposal" aria-label="Jobs proposal"><h2>{responsibilityPreview?.heading ?? 'Review this operation'}</h2><p>{proposal.job?.customer} · {proposal.job?.name}</p>
      {responsibilityPreview ? <div>{responsibilityPreview.details.map((detail, index) => <p key={index}>{detail}</p>)}</div> : proposal.value.kind === 'quote' ? <p>{proposal.value.title} · {usd(proposal.value.amountCents)}<br />{proposal.value.scope}</p> : proposal.value.kind === 'schedule' ? <p>{proposal.value.start} through {proposal.value.finish} · Resource: {proposal.value.resource}</p> : proposal.value.kind === 'followup' ? <p>{proposal.value.due} · {proposal.value.channel} · {proposal.value.purpose}<br />{proposal.value.draftText}<br />Manual queue only. Nothing sends automatically.</p> : <p>Prepare invoice draft<br />Quote value: {usd(proposal.job?.quote?.amountCents ?? 0)} · Deposits held: {usd(proposal.job?.deposits.totalCents ?? 0)}<br />Balance due: {usd((proposal.job?.quote?.amountCents ?? 0) - (proposal.job?.deposits.totalCents ?? 0))}</p>}
      <p>Proposed by {proposal.model}. Customer evidence, current work and permissions are checked again before saving.</p>
      <button className="morf__btn morf__btn--primary" type="button" disabled={busy} onClick={() => void applyProposal()}>Apply reviewed operation</button><button className="morf__btn" type="button" disabled={busy} onClick={() => setProposal(null)}>Cancel proposal</button>
    </section> : null}
    <details className="extras__panel"><summary>Add customer inquiry</summary><Inquiry state={state} tool={tool} busy={busy} run={run} request={request} /></details>
    <div className="jobs__filters"><label>Work<select aria-label="Work shown" value={view} onChange={(event) => setView(event.target.value as typeof view)}><option value="all">All work</option><option value="leads">Leads awaiting acceptance</option><option value="followups">Pending follow-ups</option></select></label>
      <label>Trade<select aria-label="Filter jobs by trade" value={trade} onChange={(event) => setTrade(event.target.value as JobTrade | '')}><option value="">All trades</option>{Object.entries(JOB_TRADES).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}</select></label></div>
    <FollowupQueue jobs={filtered} />
    <JobHandoffs authorizer={authorizer} />
    <CustomerUpdatesPanel jobs={state.items} authorizer={authorizer} powers={powers} />
    {!state.items.length ? <p className="extras__empty">No jobs yet. Add a customer inquiry to start.</p> : !filtered.length ? <p>No work matches these filters.</p> : <div className="jobs__list">{filtered.map((job) => <JobRow key={job.id} job={job} tool={tool} busy={busy} run={run} request={request} />)}</div>}
    <section className="extras__panel" aria-label="How Jobs works"><h2>How Jobs works</h2><p>Scheduling requires the exact accepted quote. Invoice preparation also requires completed work. Resource conflicts are checked against Jobs bookings on this Mac.</p>
      <label className="extras__check"><input type="checkbox" checked={po} disabled={busy || !state.kept} onChange={(event) => { setPo(event.target.checked); setPreview(null); }} />Commercial jobs need a purchase order</label>
      <p className="extras__quiet">This rule applies to Jobs scheduling and invoice preparation, and to Extras drafts.</p>
      <label>Deposit before scheduling (%)<input aria-label="Scheduling deposit percent" type="number" min="0" max="100" step="1" value={depositPercent} disabled={busy || !state.kept} onChange={(event) => { setDepositPercent(event.target.value); setPreview(null); }} /></label>
      <p className="extras__quiet">Use a whole percentage from 0 to 100. Zero removes the minimum. Required amounts round up to a cent. Existing bookings keep their original requirement.</p>
      <button type="button" className="morf__btn" disabled={busy || !state.kept || !validDepositPercent || po === state.commercialPoRequired && Number(depositPercent) === state.schedulingDepositPercent} onClick={() => { setProposal(null); void run(async () => setPreview(await tool.preview(withSchedulingDeposit(withCommercialPo(state.source, po), Number(depositPercent)))), 'Shared rule preview ready.'); }}>Preview rule change</button>
      {preview ? <div className="extras__preview" role="region" aria-label="Shared rule change preview"><h3>Review Jobs and Extras</h3><p>Commercial purchase orders: {previewRules?.commercialPoRequired ? 'required' : 'optional'} · Deposit before new Jobs bookings: {previewRules?.schedulingDepositPercent}%</p><p>{preview.affectedJobs.length} jobs and {preview.affected.length} extras affected. Existing bookings, evidence and drafts remain in history.</p>
        <ul>{preview.affectedJobs.map((job) => <li key={job.id}>{job.name} — {job.reason}</li>)}{preview.affected.map((extra) => <li key={extra.id}>{extra.title} — {extra.reason}</li>)}</ul>
        <button type="button" className="morf__btn morf__btn--primary" disabled={busy} onClick={() => void (async () => { if (await run(() => tool.activate(preview.source, preview.baseHash, preview.inputHash, request('activate', preview)), 'Shared customer-work rules applied to Jobs and Extras.')) setPreview(null); })()}>Apply rule change</button>
        <button type="button" className="morf__btn" disabled={busy} onClick={() => setPreview(null)}>Cancel rule change</button></div> : null}
    </section>
    <details className="extras__panel"><summary>Jobs history</summary>{state.activity.length ? <ul>{state.activity.map((event) => <li key={event.id}>{event.summary} · <time dateTime={event.createdAt}>{new Date(event.createdAt).toLocaleString()}</time></li>)}</ul> : <p>No completed operations yet.</p>}</details>
  </section>;
}

export type JobsRequest = (operation: string, payload: unknown) => string;
type Request = JobsRequest;
function Inquiry({ state, tool, busy, run, request }: { state: JobsState; tool: JobsTool; busy: boolean; run: Run; request: Request }) {
  const [customer, setCustomer] = useState(''), [name, setName] = useState(''), [job, setJob] = useState(''), [number, setNumber] = useState('');
  const [details, setDetails] = useState<TradeIntakeForm>(emptyTradeIntake);
  const submit = (event: FormEvent) => { event.preventDefault(); const input = { ...(customer ? { customerId: customer } : { customerName: name }), name: job, number, details: tradeIntake(details) }; void (async () => { if (await run(() => tool.createInquiry(input, request('inquiry', input)), 'Customer inquiry saved with its job identity.')) { setJob(''); setNumber(''); setDetails(emptyTradeIntake); } })(); };
  return <form onSubmit={submit} className="jobs__form"><label>Customer<select aria-label="Inquiry customer" value={customer} onChange={(event) => setCustomer(event.target.value)} disabled={busy}><option value="">Identify a new customer</option>{state.customers.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}</select></label>
    {!customer ? <label>Customer name<input aria-label="New customer name" value={name} maxLength={200} required disabled={busy} onChange={(event) => setName(event.target.value)} /></label> : null}
    <label>Job name<input aria-label="Inquiry job name" value={job} maxLength={200} required disabled={busy} onChange={(event) => setJob(event.target.value)} /></label><label>Job number<input aria-label="Inquiry job number" value={number} maxLength={80} required disabled={busy} onChange={(event) => setNumber(event.target.value)} /></label>
    <TradeInquiryFields value={details} onChange={setDetails} busy={busy} label="new inquiry" />
    <button className="morf__btn morf__btn--primary" type="submit" disabled={busy}>Save customer inquiry</button></form>;
}

function JobRow({ job, tool, busy, run, request }: { job: JobItem; tool: JobsTool; busy: boolean; run: Run; request: Request }) {
  const [title, setTitle] = useState(job.quote?.title ?? ''), [scope, setScope] = useState(job.quote?.scope ?? ''), [amount, setAmount] = useState(job.quote ? centsToMajor(job.quote.amountCents) : '');
  const [evidence, setEvidence] = useState(''), [completed, setCompleted] = useState('');
  const [start, setStart] = useState(job.booking?.start ?? ''), [finish, setFinish] = useState(job.booking?.finish ?? ''), [resource, setResource] = useState(job.booking?.resource ?? '');
  const [kind, setKind] = useState(job.commercial === null ? '' : job.commercial ? 'commercial' : 'residential'), [po, setPo] = useState(job.purchaseOrder), [terms, setTerms] = useState(job.termsReference);
  useEffect(() => { setTitle(job.quote?.title ?? ''); setScope(job.quote?.scope ?? ''); setAmount(job.quote ? centsToMajor(job.quote.amountCents) : ''); }, [job.quote?.id]);
  useEffect(() => { setStart(job.booking?.start ?? ''); setFinish(job.booking?.finish ?? ''); setResource(job.booking?.resource ?? ''); }, [job.booking?.id]);
  const perform = (operation: string, values: unknown, act: (key: string) => Promise<unknown>, notice: string) => run(() => act(request(`${job.id}:${operation}`, values)), notice);
  return <article id={`job-${job.id}`} className="extras__panel" data-job-id={job.id} data-job-stage={job.stage} aria-label={`${job.number}: ${job.name}`}><div className="extras__itemtitle"><div><h2>{job.name}</h2><p className="extras__quiet">{job.customer} · {job.number}{job.inquiry ? ` · ${JOB_TRADES[job.inquiry.trade].label}` : ''}</p></div><strong>{stageLabel[job.stage]}</strong></div><p>{job.reason}</p>
    <JobIntake job={job} tool={tool} busy={busy} run={run} request={request} />
    <JobFollowups job={job} tool={tool} busy={busy} run={run} request={request} />
    <JobDeposits job={job} tool={tool} busy={busy} run={run} request={request} />
    {job.quote ? <p>Quote revision {job.quote.revision} · {job.quote.title} · {usd(job.quote.amountCents)}<br /><span className="extras__quiet">{job.quote.scope}</span></p> : null}
    {job.canQuote ? <details><summary>{job.quote ? 'Revise quote' : 'Prepare quote'}</summary><form onSubmit={(event) => { event.preventDefault(); void perform('quote', [title, scope, amount, job.fingerprint], (key) => tool.reviseQuote(job.id, { title, scope, amountCents: usdInput(amount) }, key, job.fingerprint), 'Quote version saved. Customer acceptance is required for this version.'); }}>
      <label>Quote title<input aria-label={`Quote title for ${job.number}`} value={title} maxLength={200} required disabled={busy} onChange={(event) => setTitle(event.target.value)} /></label><label>Work included<textarea aria-label={`Quote scope for ${job.number}`} value={scope} maxLength={2000} required disabled={busy} onChange={(event) => setScope(event.target.value)} /></label><label>Quote amount in USD<input aria-label={`Quote amount for ${job.number}`} inputMode="decimal" value={amount} required disabled={busy} onChange={(event) => setAmount(event.target.value)} /></label><button type="submit" className="morf__btn" disabled={busy}>Save quote version</button></form></details> : null}
    {job.canAccept ? <details><summary>Customer quote evidence</summary><label>Evidence reference<input aria-label={`Quote evidence for ${job.number}`} value={evidence} maxLength={500} disabled={busy} onChange={(event) => setEvidence(event.target.value)} /></label><p className="extras__quiet">Record a signed quote, customer message or other source identifying this exact revision and amount. Internal approval is insufficient.</p>
      <button type="button" className="morf__btn" disabled={busy || !evidence.trim()} onClick={() => void perform('accept', [evidence, true, job.fingerprint], (key) => tool.recordAcceptance(job.id, evidence, true, key, job.fingerprint), 'Customer acceptance recorded for this exact quote.')}>Record quote acceptance</button>
      <button type="button" className="morf__btn" disabled={busy || !evidence.trim()} onClick={() => void perform('withdraw', [evidence, false, job.fingerprint], (key) => tool.recordAcceptance(job.id, evidence, false, key, job.fingerprint), 'Customer withdrawal recorded. Existing work remains in history.')}>Record customer withdrawal</button></details> : null}
    <details><summary>Job terms</summary><label>Job type<select aria-label={`Job type for ${job.number}`} value={kind} disabled={busy} onChange={(event) => setKind(event.target.value)}><option value="">Choose classification</option><option value="commercial">Commercial</option><option value="residential">Residential</option></select></label><label>Purchase order<input aria-label={`Job purchase order for ${job.number}`} value={po} maxLength={150} disabled={busy} onChange={(event) => setPo(event.target.value)} /></label><label>Terms evidence<input aria-label={`Job terms evidence for ${job.number}`} value={terms} maxLength={500} disabled={busy} onChange={(event) => setTerms(event.target.value)} /></label><button type="button" className="morf__btn" disabled={busy || !kind || !terms.trim()} onClick={() => void perform('terms', [kind, po, terms], (key) => tool.setJobTerms(job.id, kind === 'commercial', po, terms, key), 'Job terms saved for Jobs and Extras.')}>Save job terms</button></details>
    {job.booking ? <p>Resource: {job.booking.resource} · {job.booking.start} through {job.booking.finish}</p> : null}
    {job.canSchedule ? <details><summary>{job.booking ? 'Reschedule job' : 'Schedule job'}</summary><form onSubmit={(event) => { event.preventDefault(); void perform('schedule', [start, finish, resource, job.fingerprint], (key) => tool.scheduleJob(job.id, { start, finish, resource }, key, job.fingerprint), 'Accepted job scheduled. Prior bookings remain in history.'); }}><label>Start date<input aria-label={`Job start for ${job.number}`} type="date" value={start} required disabled={busy} onChange={(event) => setStart(event.target.value)} /></label><label>Finish date<input aria-label={`Job finish for ${job.number}`} type="date" value={finish} required disabled={busy} onChange={(event) => setFinish(event.target.value)} /></label><label>Crew or resource<input aria-label={`Job resource for ${job.number}`} value={resource} maxLength={120} required disabled={busy} onChange={(event) => setResource(event.target.value)} /></label><button type="submit" className="morf__btn" disabled={busy}>Save job booking</button></form></details> : null}
    {job.canComplete ? <div><label>Completed work evidence<input aria-label={`Completion evidence for ${job.number}`} value={completed} maxLength={500} disabled={busy} onChange={(event) => setCompleted(event.target.value)} /></label><button type="button" className="morf__btn" disabled={busy || !completed.trim()} onClick={() => void perform('complete', [completed, job.fingerprint], (key) => tool.completeJob(job.id, completed, key, job.fingerprint), 'Completed work recorded against the accepted quote and booking.')}>Record completed job</button></div> : null}
    {job.completion ? <p className="extras__quiet">Completion reference: {job.completion.reference}</p> : null}
    {job.canInvoice ? <button type="button" className="morf__btn" disabled={busy} onClick={() => void perform('invoice', job.fingerprint, (key) => tool.prepareInvoiceDraft(job.id, key, job.fingerprint), 'Invoice draft saved once. Nothing sent or charged.')}>Prepare job invoice draft</button> : null}
    {job.draft ? <details><summary>Saved invoice draft · {usd(job.draft.amountCents)}</summary><p>{job.draft.title}<br />Acceptance: {job.draft.acceptanceReference}<br />Completion: {job.draft.completionReference}</p>
      <dl className="jobs__totals" aria-label={`Invoice totals for ${job.number}`}><div><dt>Quote value</dt><dd>{usd(job.draft.amountCents)}</dd></div><div><dt>Deposits applied</dt><dd>{usd(job.draft.depositAppliedCents)}</dd></div><div><dt>Balance due</dt><dd><strong>{usd(job.draft.balanceDueCents)}</strong></dd></div></dl>
      {job.draft.deposits.length ? <ul>{job.draft.deposits.map((deposit) => <li key={deposit.id}>{usd(deposit.amountCents)} applied · {deposit.source} · {deposit.transactionReference}<br />Evidence: {deposit.evidenceReference}</li>)}</ul> : null}
      <p className="extras__quiet">Draft only · Nothing sent or charged. Later refunds do not change these saved totals; review any flagged draft before billing.</p><button type="button" className="morf__btn" onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify(job.draft, null, 2)], { type: 'application/json' })); const link = document.createElement('a'); link.href = url; link.download = `morf-job-draft-${job.draft!.id}.json`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }}>Download job invoice draft</button></details> : null}
  </article>;
}
