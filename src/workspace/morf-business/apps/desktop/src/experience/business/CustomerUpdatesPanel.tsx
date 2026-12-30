import { useEffect, useMemo, useRef, useState } from 'react';
import type { ZetaPowersBridge } from '../../../shared/zeta-powers-api';
import { useLocalStore, useRefreshStore, useStoreRevision } from '../../data/StoreProvider';
import { bridgeAuthorizer } from '../../data/bridge-authorizer';
import { createCustomerUpdates, customerUpdateTransport, type CustomerRecoveryDecision, type CustomerUpdate, type CustomerUpdates } from '../../data/customer-updates';
import type { WriteAuthorizer } from '../../data/local-writer';
import type { JobItem } from '../../data/jobs-tool';
import './customer-updates.css';

type Contact = Awaited<ReturnType<CustomerUpdates['contacts']>>[number];
type Run = (perform: () => Promise<unknown>, notice: string) => Promise<boolean>;

export function CustomerUpdatesPanel({ jobs, authorizer, powers }: { jobs: readonly JobItem[]; authorizer?: WriteAuthorizer; powers?: ZetaPowersBridge }) {
  const store = useLocalStore(), revision = useStoreRevision(), refresh = useRefreshStore();
  const tool = useMemo(() => store ? createCustomerUpdates(store, authorizer ?? bridgeAuthorizer(), { transport: powers ? customerUpdateTransport(powers) : undefined }) : null, [store, authorizer, powers]);
  const [updates, setUpdates] = useState<CustomerUpdate[]>([]), [contacts, setContacts] = useState<Contact[]>([]);
  const [projectId, setProjectId] = useState(''), [sender, setSender] = useState(''), [recipient, setRecipient] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState('');
  const lock = useRef(false), live = useRef(true), senderInitialized = useRef(false);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const contact = contacts.find((item) => item.projectId === projectId);
  useEffect(() => { if (!jobs.some((job) => job.id === projectId)) setProjectId(jobs[0]?.id ?? ''); }, [jobs, projectId]);
  useEffect(() => { setRecipient(contact?.email ?? ''); }, [contact?.customerId, contact?.email, projectId]);
  const load = async () => {
    if (!tool) return;
    const [messages, currentContacts] = await Promise.all([tool.read(), tool.contacts()]);
    if (!live.current) return;
    setUpdates(messages); setContacts(currentContacts);
    if (!senderInitialized.current) { senderInitialized.current = true; if (messages[0]) setSender(messages[0].from); }
  };
  useEffect(() => { let active = true; if (tool) void Promise.all([tool.read(), tool.contacts()]).then(([messages, currentContacts]) => {
    if (!active) return; setUpdates(messages); setContacts(currentContacts); if (!senderInitialized.current) { senderInitialized.current = true; if (messages[0]) setSender(messages[0].from); }
  }).catch((cause: unknown) => { if (active) setError(cause instanceof Error ? cause.message : 'Customer updates could not be read.'); }); return () => { active = false; }; }, [tool, revision]);
  const run: Run = async (perform, message) => {
    if (!tool || lock.current) return false;
    lock.current = true; setBusy(true); setError(null); setNotice('');
    try { await perform(); await load(); if (live.current) { setNotice(message); refresh(); } return true; }
    catch (cause) { if (live.current) setError(cause instanceof Error ? cause.message : 'The customer update could not finish.'); return false; }
    finally { lock.current = false; if (live.current) setBusy(false); }
  };
  if (!tool) return null;
  const contactUnsaved = recipient.trim() !== (contact?.email ?? '').trim();
  return <section className="extras__panel customer-updates" aria-label="Customer updates"><h2>Customer updates</h2>
    <p>Prepare an update from current job records, then review its full text and recipient before sending. Scheduled routines can prepare drafts; they cannot send them.</p>
    {error ? <p role="alert">{error}</p> : null}{notice ? <p role="status">{notice}</p> : null}
    <details><summary>Prepare a customer update</summary>
      <form onSubmit={(event) => { event.preventDefault(); void run(() => tool.setCustomerEmail(projectId, recipient, crypto.randomUUID()), 'Email saved on the existing customer. Earlier prepared updates are checked against this address.'); }}>
        <label>Job<select aria-label="Customer update job" value={projectId} disabled={busy} onChange={(event) => setProjectId(event.target.value)}>{!jobs.length ? <option value="">No jobs yet</option> : jobs.map((job) => <option key={job.id} value={job.id}>{job.number} · {job.customer} · {job.name}</option>)}</select></label>
        <label>Customer email<input aria-label="Customer update email" type="email" value={recipient} required maxLength={254} disabled={busy || !projectId} onChange={(event) => setRecipient(event.target.value)} /></label>
        <button type="submit" className="morf__btn" disabled={busy || !projectId || !recipient.trim() || !contactUnsaved}>Save customer email</button>
      </form>
      <form onSubmit={(event) => { event.preventDefault(); void run(() => tool.prepare(projectId, sender, crypto.randomUUID()), 'Customer update prepared. Nothing sent. Review the saved text below.'); }}>
        <label>From email<input aria-label="Customer update sender" type="email" value={sender} required maxLength={254} disabled={busy} onChange={(event) => setSender(event.target.value)} /></label>
        <p className="extras__quiet">Use an address your connected email service allows you to send from.{contactUnsaved ? ' Save the customer email before preparing this update.' : ''}</p>
        <button type="submit" className="morf__btn" disabled={busy || !projectId || !sender.trim() || !recipient.trim() || contactUnsaved}>Prepare update draft</button>
      </form>
    </details>
    <button type="button" className="morf__btn" disabled={busy} onClick={() => void run(async () => undefined, 'Customer updates checked against current records.')}>Refresh customer updates</button>
    {!updates.length ? <p className="extras__quiet">No prepared customer updates yet.</p> : <div className="customer-updates__list">{updates.map((update) => <UpdateReview key={update.id} update={update} tool={tool} busy={busy} run={run} connected={powers?.mailIdempotency === true} />)}</div>}
  </section>;
}

function UpdateReview({ update, tool, busy, run, connected }: { update: CustomerUpdate; tool: CustomerUpdates; busy: boolean; run: Run; connected: boolean }) {
  const [reviewed, setReviewed] = useState(false);
  useEffect(() => { setReviewed(false); }, [update.payloadHash, update.stale, update.attempts.length, update.recoveryEpoch, update.recoveryHeld]);
  const labels = { prepared: 'Prepared · not sent', sending: 'Delivery attempt in progress', accepted: 'Accepted by email service', failed: 'Email service rejected this attempt', refused: 'Not sent · action refused', unknown: 'Delivery outcome unknown', stopped: 'Further attempts stopped' };
  return <details className="customer-updates__item" data-customer-update={update.id} data-customer-update-status={update.status} data-customer-update-held={update.recoveryHeld}><summary>{update.subject} · {update.recoveryHeld ? 'Held after backup restore' : labels[update.status]}</summary>
    <p>From: {update.from}<br />To: {update.to}</p><div className="customer-updates__body">{update.text}</div>
    {update.stale ? <p>Current job or customer records changed since this update was prepared. Prepare a new update before sending.</p> : <p className="extras__quiet">Current job and customer records match this update. They are checked again before sending.</p>}
    {update.status === 'accepted' ? <p>Accepted by the email service. Customer delivery and reading are not confirmed.</p> : null}
    {update.status === 'unknown' ? <p>The email service may have accepted this message. Check its history before retrying. A retry uses this same unchanged message.</p> : null}
    {update.retryBlocked ? <p>Retry window expired. Check the original delivery in your email service before taking another outward action.</p> : null}
    {update.stopped ? <p>Further attempts are stopped. This does not cancel an email already submitted.</p> : null}
    {update.connectionUnverified ? <p>An earlier attempt has no verified email-service connection. Sending is held while you check the original provider history.</p> : null}
    {update.recoveryHeld ? <p>This job has restored email history that needs owner reconciliation. Sending stays held for this job, including newly prepared updates.</p> : null}
    {update.status !== 'accepted' && update.recoveryState === 'held' && update.recoveryEpoch ? <RecoveryReview update={update} tool={tool} busy={busy} run={run} /> : null}
    {update.recoveryState === 'sent' ? <p>You recorded that this message was already sent. Further attempts are stopped; this is an owner reconciliation, not new email-service acceptance.</p> : null}
    {update.recoveryEvidence ? <p className="extras__quiet">Recovery evidence: {update.recoveryEvidence}</p> : null}
    {!connected && update.status !== 'accepted' ? <p className="extras__quiet">Email sending is unavailable in this host. Use an updated desktop host with safe email retries. The prepared update is kept.</p> : null}
    {update.canSend ? <><label className="extras__check"><input type="checkbox" checked={reviewed} disabled={busy} onChange={(event) => setReviewed(event.target.checked)} />I reviewed the recipient and full update</label>
      <button type="button" className="morf__btn" disabled={busy || !connected || !reviewed} onClick={() => void run(async () => { await tool.deliver(update.id, update.payloadHash, crypto.randomUUID()); }, 'Delivery attempt recorded. Check its outcome below.')}>{update.attempts.length ? 'Retry reviewed update' : 'Send reviewed update'}</button></> : null}
    {!update.stopped && update.status !== 'accepted' ? <button type="button" className="morf__btn" disabled={busy || update.status === 'sending'} onClick={() => void run(() => tool.stop(update.id, crypto.randomUUID()), 'Further delivery attempts stopped. Any prior provider result remains in history.')}>Stop further attempts</button> : null}
    {update.attempts.length ? <details><summary>Delivery history</summary><ol>{update.attempts.map((attempt) => <li key={attempt.id}><time dateTime={attempt.startedAt}>{new Date(attempt.startedAt).toLocaleString()}</time> · {attempt.status}<p>{attempt.detail}{attempt.providerReference ? ` · Provider reference: ${attempt.providerReference}` : ''}</p></li>)}</ol></details> : null}
  </details>;
}

function RecoveryReview({ update, tool, busy, run }: { update: CustomerUpdate; tool: CustomerUpdates; busy: boolean; run: Run }) {
  const [decision, setDecision] = useState<CustomerRecoveryDecision | ''>(''), [evidence, setEvidence] = useState(''), [checked, setChecked] = useState(false);
  useEffect(() => { setDecision(''); setEvidence(''); setChecked(false); }, [update.recoveryEpoch]);
  return <form aria-label="Reconcile restored customer update" className="customer-updates__recovery" onSubmit={(event) => {
    event.preventDefault();
    if (!decision || !checked || !update.recoveryEpoch) return;
    void run(() => tool.reconcileRestored(update.id, update.recoveryEpoch!, decision, evidence, crypto.randomUUID()), 'Owner reconciliation saved. Original delivery attempts, retry deadline and stopped state were preserved.');
  }}>
    <p>Check this exact sender, recipient and full message in the original email-service account, including sends after this backup was made. If the outcome is uncertain, leave it held.</p>
    <label>Original provider history<select aria-label="Restored customer update decision" required value={decision} disabled={busy} onChange={(event) => { const value = event.target.value; setDecision(value === 'not_sent' || value === 'sent' ? value : ''); }}>
      <option value="">Choose a confirmed outcome</option><option value="not_sent">Confirmed not sent</option><option value="sent">Already sent — stop further attempts</option>
    </select></label>
    <label>Provider-history evidence<input aria-label="Restored customer update evidence" required maxLength={500} value={evidence} disabled={busy} placeholder="Reference to the original account history you checked" onChange={(event) => setEvidence(event.target.value)} /></label>
    <label className="extras__check"><input aria-label="Original customer email history checked" type="checkbox" checked={checked} disabled={busy} onChange={(event) => setChecked(event.target.checked)} />I checked the original account history for this exact message</label>
    <p className="extras__quiet">Confirming not sent clears only the restore hold. It keeps every earlier attempt, expired retry window and stopped state. Sending still requires a separate full-text review.</p>
    <button type="submit" className="morf__btn" disabled={busy || !decision || !evidence.trim() || !checked}>Record owner reconciliation</button>
  </form>;
}
