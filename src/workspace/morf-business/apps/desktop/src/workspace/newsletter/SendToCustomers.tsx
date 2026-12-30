/**
 * Sending to customers, the comms makers' one way (owner, 2026-11-15: "Newsletters are sent through Mail, one personal
 * email per customer. The owner sees the list and the count first."). The Newsletter, the Announcement's email and the
 * Campaign's email all send here, under the same rules (comms-flow.ts):
 *
 * the list and the count, each customer untickable, anyone who asked to stop taken off for good; the subject and words
 * the owner can change; the footer every email ends with (reply "unsubscribe", the business's name and mailing address);
 * then one press on "Send to N customers…" shows exactly what the first customer gets, a second press sends, one email at a
 * time through Mail, with Stop. A sample business never sends. Copy as an email takes it to another email tool instead.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';

import { commsFooter, footerProblem, type CommsMail, type CommsMailResult } from '../../../shared/comms-mail';
import type { MakerContext } from '../makers';
import {
  audienceOf, canSend, commsStorage, emailFor, emailKey, loadMailingAddress, loadOptOuts, loadSent, markSent, optBackIn, optOut,
  saveMailingAddress, sendToEach, shownEmail, SAMPLE_NOT_SENT, type Audience, type EmailDraft, type Recipient, type SendRun,
} from './comms-flow';
import { readCustomers, type MakerCustomer } from '../invoice/invoice-flow';
import '../invoice/invoice-maker.css';
import './comms.css';

export interface SendToCustomersProps {
  readonly ctx: MakerContext;
  /** What is being sent, in plain words: "newsletter", "announcement", "email". */
  readonly what: string;
  /** Where the subject and words start; taken again whenever `seedKey` changes. */
  readonly subject: string;
  readonly body: string;
  readonly seedKey: string;
  /** A document Morf drafted that can go along as a PDF, or null. */
  readonly attachable: { readonly id: string; readonly title: string } | null;
  readonly attachByDefault?: boolean;
}

/** How many customers the list shows before "Show all". */
const SHOWN = 8;

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const asHtml = (text: string): string => text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');

/** Puts the email on the clipboard, as words and as simple paragraphs, for pasting into another email tool. */
async function copyEmail(text: string): Promise<boolean> {
  const clip = globalThis.navigator?.clipboard;
  if (!clip) return false;
  try {
    if (typeof ClipboardItem !== 'undefined' && clip.write) {
      await clip.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([asHtml(text)], { type: 'text/html' }) })]);
    } else await clip.writeText(text);
    return true;
  } catch {
    try { await clip.writeText(text); return true; } catch { return false; }
  }
}

const people = (n: number) => `${n} ${n === 1 ? 'customer' : 'customers'}`;

export function SendToCustomers({ ctx, what, subject: seedSubject, body: seedBody, seedKey, attachable, attachByDefault = true }: SendToCustomersProps): ReactElement {
  const storage = commsStorage();
  const [customers, setCustomers] = useState<readonly MakerCustomer[] | null>(null);
  const [optOuts, setOptOuts] = useState<ReadonlySet<string>>(() => loadOptOuts(storage, ctx.scope));
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [subject, setSubject] = useState(seedSubject);
  const [body, setBody] = useState(seedBody);
  const [address, setAddress] = useState(() => loadMailingAddress(storage, ctx.scope));
  const [attachOn, setAttachOn] = useState(attachByDefault);
  const [takeOff, setTakeOff] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [running, setRunning] = useState<{ readonly at: number; readonly total: number; readonly stopping: boolean } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [failed, setFailed] = useState<SendRun['failed']>([]);
  const [sentNow, setSentNow] = useState(0);
  const stop = useRef(false);

  useEffect(() => {
    let live = true;
    readCustomers(ctx.store).then((c) => { if (live) setCustomers(c); }, () => { if (live) setCustomers([]); });
    return () => { live = false; };
  }, [ctx.store]);
  // New words from Morf (or another document): the email starts over from them.
  useEffect(() => { setSubject(seedSubject); setBody(seedBody); setConfirm(false); }, [seedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Leaving mid-run stops after the email that is going now.
  useEffect(() => () => { stop.current = true; }, []);

  const audience: Audience | null = useMemo(() => (customers ? audienceOf(customers, optOuts) : null), [customers, optOuts]);
  // Already sent this email (a run stopped part way, then sent again): never twice.
  const sentBefore = useMemo(() => loadSent(storage, ctx.scope, subject), [storage, ctx.scope, subject, sentNow]); // eslint-disable-line react-hooks/exhaustive-deps
  const recipients: Recipient[] = useMemo(
    () => (audience?.reachable ?? []).filter((r) => !unticked.has(emailKey(r.email)) && !sentBefore.has(emailKey(r.email))),
    [audience, unticked, sentBefore],
  );
  const sender = { business: ctx.businessName, address };
  const draft: EmailDraft = { subject, body, attach: attachable && attachOn ? attachable.id : null };
  const footerSays = footerProblem(sender.business, sender.address);
  const busy = running !== null;

  const toggle = (r: Recipient) => setUnticked((now) => { const next = new Set(now); const k = emailKey(r.email); if (!next.delete(k)) next.add(k); return next; });
  const markOut = (email: string) => {
    if (!optOut(storage, ctx.scope, email)) { setSaid('That isn’t an email address SkimpCode can keep.'); return; }
    setOptOuts(loadOptOuts(storage, ctx.scope));
    setConfirm(false);
    setSaid(`${email} won’t get these emails again.`);
  };
  const putBack = (email: string) => { optBackIn(storage, ctx.scope, email); setOptOuts(loadOptOuts(storage, ctx.scope)); };
  const takeOffTyped = (e: FormEvent) => { e.preventDefault(); if (takeOff.trim()) { markOut(takeOff.trim()); setTakeOff(''); } };

  const ask = () => {
    const check = canSend({ sample: ctx.sample, canvas: ctx.canvas, recipients, draft, sender });
    if (!check.ok) { setConfirm(false); setSaid(check.say); return; }
    setSaid(null);
    setConfirm(true);
  };
  const sendAll = async () => {
    const send = ctx.canvas?.sendCommsMail;
    const check = canSend({ sample: ctx.sample, canvas: ctx.canvas, recipients, draft, sender });
    if (!check.ok || !send || busy) { if (!check.ok) setSaid(check.say); setConfirm(false); return; }
    const list = [...recipients];
    const fixed = { ...draft, subject: draft.subject.trim() };
    setConfirm(false);
    setSaid(null);
    setFailed([]);
    stop.current = false;
    setRunning({ at: 0, total: list.length, stopping: false });
    // The opt-out list is read again before each email: someone taken off mid-run is not sent to.
    const unlessOptedOut = (mail: CommsMail): Promise<CommsMailResult> => (loadOptOuts(storage, ctx.scope).has(emailKey(mail.to))
      ? Promise.resolve({ ok: false, reason: 'invalid', message: 'Unsubscribed: not sent.' })
      : send(mail));
    const run = await sendToEach(list, (r) => emailFor(r, fixed, sender), unlessOptedOut, {
      sample: ctx.sample,
      stop: () => stop.current,
      onEach: (r, result, at) => {
        if (result.ok) markSent(storage, ctx.scope, fixed.subject, r.email);
        setRunning((now) => (now ? { ...now, at } : now));
      },
    });
    setRunning(null);
    setSentNow((n) => n + 1);
    setFailed(run.failed);
    const n = run.sent.length;
    const line = run.refused
      ?? (run.halted ? `${n ? `Sent to ${people(n)}, then stopped: ` : ''}${run.halted}`
        : run.stopped ? `Stopped. Sent to ${n} of ${people(list.length)}; the other ${list.length - n - run.failed.length} weren’t sent.`
          : `Sent to ${people(n)}${run.failed.length ? `; ${run.failed.length} didn’t go` : ''}.`);
    setSaid(line);
    if (n) ctx.say(`Sent your ${what} to ${people(n)}.`);
  };
  const copy = async () => {
    const text = shownEmail(null, body, sender);
    if (footerSays || !body.trim()) { setSaid(footerSays ?? 'Write the email first.'); return; }
    setSaid((await copyEmail(text)) ? `Copied the email. Paste it into your email tool; the subject is “${subject.trim()}”.` : 'Copying didn’t work here.');
  };

  const shown = audience ? (showAll ? audience.reachable : audience.reachable.slice(0, SHOWN)) : [];
  const first = recipients[0] ?? null;

  return (
    <div className="wscomms" data-send={what}>
      <section className="wsmk__section" aria-labelledby="wscomms-who">
        <h3 id="wscomms-who" className="wsmk__label">Who it goes to</h3>
        {audience === null ? <p className="wsmk__hint">Reading your customers…</p> : (
          <>
            <p className="wscomms__count" data-count={recipients.length}>
              <strong>{people(recipients.length)}</strong>{audience.reachable.length !== recipients.length ? ` of ${audience.reachable.length} with an email` : ' with an email'}
            </p>
            {audience.reachable.length ? (
              <ul className="wscomms__people" aria-label="Customers it goes to">
                {shown.map((r) => {
                  const done = sentBefore.has(emailKey(r.email));
                  return (
                    <li key={r.email} data-person={r.email}>
                      <label className="wsmk__check">
                        <input type="checkbox" checked={!done && !unticked.has(emailKey(r.email))} disabled={done || busy} onChange={() => toggle(r)} />
                        <span><strong>{r.name}</strong><small>{r.email}</small></span>
                        {done ? <b className="wscomms__sent">Sent</b> : <span />}
                      </label>
                      <button type="button" className="wsmk__link wscomms__out" disabled={busy} onClick={() => markOut(r.email)} aria-label={`${r.name} asked to unsubscribe`}>Unsubscribed</button>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="wsmk__hint">None of your customers has an email on file yet.</p>}
            {audience.reachable.length > SHOWN && !showAll ? <button type="button" className="wsmk__link" onClick={() => setShowAll(true)}>Show all {audience.reachable.length}</button> : null}
            {audience.noEmail ? <p className="wsmk__hint">{people(audience.noEmail)} {audience.noEmail === 1 ? 'has' : 'have'} no email on file, so {audience.noEmail === 1 ? 'is' : 'are'} left out.</p> : null}
            {audience.optedOut.length ? (
              <details className="wscomms__opted">
                <summary>{people(audience.optedOut.length)} asked not to get these</summary>
                <ul aria-label="Unsubscribed">
                  {audience.optedOut.map((r) => (
                    <li key={r.email}><span>{r.name} <small>{r.email}</small></span><button type="button" className="wsmk__link" onClick={() => putBack(r.email)}>Put back</button></li>
                  ))}
                </ul>
              </details>
            ) : null}
            <form className="wsmk__add" onSubmit={takeOffTyped}>
              <input className="wsmk__input" type="email" aria-label="Email of someone who unsubscribed" placeholder="Someone replied “unsubscribe”? Their email" value={takeOff} maxLength={320} onChange={(e) => setTakeOff(e.target.value)} />
              <button type="submit" className="wsmk__button" disabled={!takeOff.trim()}>Take off</button>
            </form>
            <p className="wsmk__hint">Replies come to your own inbox. When someone replies “unsubscribe”, take them off here: SkimpCode never emails anyone on this list again.</p>
          </>
        )}
      </section>

      <section className="wsmk__section" aria-labelledby="wscomms-email">
        <h3 id="wscomms-email" className="wsmk__label">The email</h3>
        <input className="wsmk__input" aria-label="Subject" placeholder="Subject" value={subject} maxLength={200} disabled={busy} onChange={(e) => setSubject(e.target.value.replace(/[\r\n]+/g, ' '))} />
        <p className="wsmk__hint">Each one starts “{first?.first ? `Hi ${first.first},` : 'Hi Dana,'}” with the customer’s own first name.</p>
        <textarea className="wsmk__input wsmk__words wscomms__body" aria-label="The email" value={body} maxLength={18_000} disabled={busy} onChange={(e) => setBody(e.target.value)} />
        {attachable ? (
          <label className="wsmk__check wscomms__attach">
            <input type="checkbox" checked={attachOn} disabled={busy} onChange={(e) => setAttachOn(e.target.checked)} />
            <span>Attach “{attachable.title}” as a PDF, in your brand</span>
            <span />
          </label>
        ) : null}
      </section>

      <section className="wsmk__section" aria-labelledby="wscomms-address">
        <h3 id="wscomms-address" className="wsmk__label">Your mailing address</h3>
        <textarea
          className="wsmk__input wscomms__address"
          aria-label="Your business's mailing address"
          placeholder={'123 Main St\nSpringfield, IL 62701'}
          value={address}
          maxLength={300}
          disabled={busy}
          onChange={(e) => { setAddress(e.target.value); saveMailingAddress(storage, ctx.scope, e.target.value); }}
        />
        <p className="wsmk__hint">Every email ends with it and an unsubscribe line. The law asks for both on marketing email.</p>
        {footerSays ? null : <pre className="wscomms__footer" aria-label="How every email ends">{commsFooter(sender.business, sender.address)}</pre>}
      </section>

      {ctx.sample ? <p className="wsmk__note">{SAMPLE_NOT_SENT}</p> : null}

      <footer className="wsmk__foot">
        <div className="wsmk__steps">
          <button type="button" className="wsmk__button wsmk__button--primary" data-step="send" disabled={busy} onClick={ask}>
            Send to {people(recipients.length)}…
          </button>
          <button type="button" className="wsmk__button" data-step="copy" disabled={busy} onClick={() => void copy()}>Copy as an email</button>
        </div>
      </footer>

      {confirm && first ? (
        <div className="wsmk__confirm" role="alertdialog" aria-modal="false" aria-labelledby="wscomms-confirm" data-confirm="send">
          <p id="wscomms-confirm">Send this {what} to <strong>{people(recipients.length)}</strong> from Mail, one email each, from your own address?</p>
          <div className="wscomms__preview" aria-label="What the first customer gets">
            <p><span>To</span>{first.name} &lt;{first.email}&gt;{recipients.length > 1 ? `, then ${recipients.length - 1} more, each with their own name` : ''}</p>
            <p><span>Subject</span>{subject.trim()}</p>
            <pre>{shownEmail(first, body, sender)}</pre>
            {draft.attach && attachable ? <p><span>Attached</span>{attachable.title} (PDF)</p> : null}
          </div>
          <div className="wsmk__confirm-actions">
            <button type="button" className="wsmk__button wsmk__button--primary" data-step="send-all" onClick={() => void sendAll()}>Send to {people(recipients.length)}</button>
            <button type="button" className="wsmk__button" onClick={() => setConfirm(false)}>Cancel</button>
          </div>
        </div>
      ) : null}

      {running ? (
        <div className="wscomms__progress" role="status" data-running={running.at}>
          <p>{running.stopping ? `Stopping after this one… (${running.at} of ${running.total})` : `Sending ${Math.min(running.at + 1, running.total)} of ${running.total}…`}</p>
          <progress max={running.total} value={running.at} />
          <button type="button" className="wsmk__button" data-step="stop" disabled={running.stopping} onClick={() => { stop.current = true; setRunning((now) => (now ? { ...now, stopping: true } : now)); }}>Stop</button>
        </div>
      ) : null}
      {said ? <p className="wsmk__said" role="status">{said}</p> : null}
      {failed.length ? (
        <ul className="wscomms__failed" aria-label="Not sent">
          {failed.map((f) => <li key={f.email}><strong>{f.email}</strong> {f.why}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
