import { useEffect, useRef, useState, type ReactElement } from 'react';
import { ArrowUpRight, Check, FileText, Send } from 'lucide-react';

import { MESSAGES_SEND_MAX, type MessagesSend, type MessagesSendResult } from '../../shared/desktop-canvas';
import { centsToMajor, majorToCents } from '../data/money';
import { money } from '../invoices/model';
import { draftId, type BillDraft } from './drafts';
import {
  deliveryEvidence, loadPaymentRequests, makePaymentRequest, paymentMessage, paymentRequestsKey, recipientFor,
  outstandingCents, recordRequestReceipt, reportedPayment, requestReference, requestStep, sameOpportunity, sentRequest, updatePaymentRequests,
  type PaymentRequest, type PaymentRecipient,
} from './payment-requests';
import { agoText, firstWords } from './signals';
import type { Row, Thread } from './threads';

type Page = 'work' | 'requests' | 'received';
const SEND_ERROR = {
  'no-access': 'Allow SkimpCode to control Messages or Mail in System Settings → Privacy & Security → Automation.',
  'no-chat': 'The app could not open that conversation. Check the recipient in your messaging app.',
  error: 'Delivery is unconfirmed. Check the conversation before trying again.',
} as const;

interface Props {
  scope: string;
  current(): boolean;
  candidates: readonly BillDraft[];
  threads: readonly Thread[];
  rows: readonly Row[];
  payLine: string;
  send?: (message: MessagesSend) => Promise<MessagesSendResult>;
  existingOnly?: boolean;
  readBeforeSend(recipient: PaymentRecipient): Promise<readonly Row[] | null>;
  refresh(): void;
  onCreateInvoice?(draft: BillDraft): void;
  onOpenInvoices?(draft: BillDraft): void;
  onSay?(line: string): void;
  /** What the queue holds, so Morf can say it in one line. */
  onSummary?(summary: QueueSummary): void;
}

export interface QueueSummary {
  readonly bills: number;
  readonly billCents: number;
  readonly open: number;
  readonly openCents: number;
  readonly reported: number;
}

function usdAmount(value: string): number {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) throw new Error('Enter a USD amount with up to two decimal places.');
  return majorToCents(value.trim());
}

function DraftEvidence({ draft }: { draft: BillDraft }): ReactElement {
  return (
    <dl className="morf-pay__evidence">
      <div><dt>{draft.done.id === draft.price.id ? 'Price and completion' : 'Price'}</dt><dd><q>{draft.price.said}</q></dd></div>
      {draft.acceptance ? <div><dt>Customer acceptance</dt><dd><q>{draft.acceptance.said}</q></dd></div> : null}
      {draft.part ? <div><dt>Reported deposit · {money(draft.part.cents)}</dt><dd><q>{draft.part.said.said}</q></dd></div> : null}
      {draft.done.id !== draft.price.id ? <div><dt>Completed work</dt><dd><q>{draft.done.said}</q></dd></div> : null}
    </dl>
  );
}

function RequestReview({ draft, threads, busy, onSave, onClose, onOpenInvoices }: {
  draft: BillDraft;
  threads: readonly Thread[];
  busy: boolean;
  onSave(request: PaymentRequest): void;
  onClose(): void;
  onOpenInvoices?(): void;
}): ReactElement {
  const [work, setWork] = useState(draft.what);
  const [amount, setAmount] = useState(centsToMajor(draft.cents));
  const [error, setError] = useState('');
  const recipient = recipientFor(draft, threads);
  return (
    <form className="morf-pay__form" aria-label={`Review payment request for ${draft.who}`} onSubmit={(event) => {
      event.preventDefault();
      if (!recipient) return;
      try {
        onSave(makePaymentRequest(draft, recipient, work, usdAmount(amount), Date.now()));
        setError('');
      } catch (cause) { setError(cause instanceof Error ? cause.message : 'Check the work and USD amount.'); }
    }}>
      <p className="morf-msgs__hint">Check the original price, completed work and any money already received.</p>
      {recipient ? <p className="morf-msgs__hint">Recipient <strong>{recipient.handle}</strong></p> : <p role="status">The source conversation is unavailable. Check again.</p>}
      <div className="morf-pay__fields">
        <label>Work<input autoFocus className="morf-msgs__field" required maxLength={160} value={work} onChange={(event) => setWork(event.target.value)} /></label>
        <label>Amount (USD)<input className="morf-msgs__field" required inputMode="decimal" maxLength={19} value={amount} onChange={(event) => setAmount(event.target.value)} /></label>
      </div>
      {error ? <p role="alert" className="morf-msgs__note">{error}</p> : null}
      <div className="morf-msgs__make">
        <button type="submit" className="morf-msgs__btn" disabled={busy || !recipient}>Save payment request</button>
        {onOpenInvoices ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={onOpenInvoices}>Match in Invoices <ArrowUpRight size={13} aria-hidden="true" /></button> : null}
        <button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

export function PaymentRequestQueue({ scope, current, candidates, threads, rows, payLine, send, existingOnly, readBeforeSend, refresh, onCreateInvoice, onOpenInvoices, onSay, onSummary }: Props): ReactElement | null {
  const [requests, setRequests] = useState<PaymentRequest[]>([]);
  const [loadError, setLoadError] = useState('');
  const [feedback, setFeedback] = useState<{ line: string; error: boolean } | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [review, setReview] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);

  useEffect(() => {
    const load = () => {
      try { setRequests(loadPaymentRequests(scope)); setLoadError(''); }
      catch (cause) { setRequests([]); setLoadError(cause instanceof Error ? cause.message : 'Couldn’t read payment requests.'); }
    };
    const changed = (event: StorageEvent) => { if (event.key === paymentRequestsKey(scope) || event.key === null) load(); };
    load();
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [scope]);

  /** Serialize local saves and dispatch across windows sharing this business's renderer storage. */
  async function run(action: () => Promise<void> | void) {
    if (locked.current || !scope || !current()) return;
    locked.current = true;
    setBusy(true);
    setFeedback(null);
    const checked = async () => {
      if (!current()) throw new Error('Business changed. Open Text to Paid again.');
      await action();
    };
    try {
      if (navigator.locks) await navigator.locks.request(paymentRequestsKey(scope), checked);
      else await checked();
    } catch (cause) {
      if (current()) setFeedback({ line: cause instanceof Error ? cause.message : 'SkimpCode couldn’t finish that action.', error: true });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function write(change: Parameters<typeof updatePaymentRequests>[1]) {
    const saved = updatePaymentRequests(scope, change);
    if (current()) setRequests(saved);
    return saved;
  }

  function revise(id: string, change: (request: PaymentRequest) => PaymentRequest) {
    write((all) => {
      if (!all.some((request) => request.id === id)) throw new Error('This payment request is unavailable.');
      return all.map((request) => request.id === id ? change(request) : request);
    });
  }

  function notice(line: string) {
    if (!current()) return;
    setFeedback({ line, error: false });
    onSay?.(line);
  }

  function save(request: PaymentRequest) {
    void run(() => {
      const saved = write((all) => all.some((prior) => sameOpportunity(prior.draft, request.draft)) ? all : [request, ...all]);
      setReview(null);
      setPage('requests');
      setSelected(saved.find((prior) => sameOpportunity(prior.draft, request.draft))!.id);
      notice('Payment request saved. Review your message before sending.');
    });
  }

  function sendRequest(request: PaymentRequest, text: string) {
    const chat = request.recipient.guid, words = text.trim();
    if (!send || !chat || !words || words.length > MESSAGES_SEND_MAX) return;
    void run(async () => {
      const latest = await readBeforeSend(request.recipient);
      if (!current()) return;
      if (!latest) throw new Error('SkimpCode couldn’t recheck this conversation. Check access and try again.');
      if (reportedPayment(request, latest)) {
        refresh();
        throw new Error('A payment reply arrived. Review it before sending.');
      }
      const at = Date.now();
      revise(request.id, (fresh) => {
        const step = requestStep(fresh, reportedPayment(fresh, rows), at);
        if ((step !== 'ready' && step !== 'remind') || fresh.lastSent !== request.lastSent
          || fresh.sentCount !== request.sentCount || fresh.receipts.length !== request.receipts.length) throw new Error('This request changed. Review its current status before sending.');
        return { ...fresh, delivery: { text: words, at, opened: false } };
      });
      let result: MessagesSendResult;
      try { result = await send({ chat, text: words }); }
      catch { result = { ok: false, reason: 'error' }; }
      if (!result.ok) {
        if (result.reason !== 'error') revise(request.id, (fresh) => ({ ...fresh, delivery: null }));
        throw new Error(SEND_ERROR[result.reason]);
      }
      revise(request.id, (fresh) => result.opened ? { ...fresh, delivery: { text: words, at, opened: true } } : sentRequest(fresh, Date.now()));
      notice(result.opened ? 'WhatsApp opened. Confirm delivery after you send there.' : 'Payment message sent.');
    });
  }

  function resolveDelivery(request: PaymentRequest, sent: boolean) {
    void run(async () => {
      const latest = !sent && request.recipient.guid ? await readBeforeSend(request.recipient) : rows;
      if (!current()) return;
      if (!latest) throw new Error('SkimpCode couldn’t recheck this conversation. Check access before clearing the attempt.');
      if (!sent && deliveryEvidence(request, latest)) { refresh(); throw new Error('The outgoing message is in the conversation. Confirm delivery.'); }
      revise(request.id, (fresh) => {
        if (!outstandingCents(fresh) || fresh.delivery?.at !== request.delivery?.at
          || fresh.lastSent !== request.lastSent || fresh.sentCount !== request.sentCount) throw new Error('This request changed. Review its current status.');
        if (sent) return sentRequest(fresh, deliveryEvidence(fresh, rows)?.at ?? fresh.delivery?.at ?? Date.now());
        if (!fresh.delivery) throw new Error('Check the outgoing message before changing delivery.');
        return { ...fresh, delivery: null };
      });
      notice(sent ? 'Delivery confirmed.' : 'Delivery attempt cleared. Review the message to try again.');
    });
  }

  function confirmReceipt(request: PaymentRequest, amount: string, reference: string, report: Row | undefined) {
    void run(() => {
      const cents = usdAmount(amount);
      let left = 0;
      revise(request.id, (fresh) => {
        if (fresh.receipts.length !== request.receipts.length) throw new Error('Receipts changed. Review the remaining balance before confirming.');
        const withReceipt = recordRequestReceipt(fresh, { cents, reference: reference.trim(), at: Date.now() });
        const updated = { ...withReceipt, repliesReviewedThrough: Math.max(fresh.repliesReviewedThrough, report?.at ?? 0) };
        left = outstandingCents(updated);
        return updated;
      });
      if (!left) setPage('received');
      notice(left ? `${money(cents)} confirmed. ${money(left)} left on the request.` : 'Full receipt confirmed.');
    });
  }

  function dismissReply(request: PaymentRequest, report: Row) {
    void run(() => {
      revise(request.id, (fresh) => ({ ...fresh, repliesReviewedThrough: Math.max(fresh.repliesReviewedThrough, report.at) }));
      notice('Reply reviewed.');
    });
  }

  function discardRequest(request: PaymentRequest) {
    void run(() => {
      write((all) => all.filter((item) => {
        if (item.id !== request.id) return true;
        if (item.sentCount || item.delivery || item.receipts.length) throw new Error('This request has delivery or receipt history. Review its current status.');
        return false;
      }));
      setPage('work');
      notice('Unsent request discarded.');
    });
  }

  const bills = candidates.filter((draft) => !requests.some((request) => sameOpportunity(request.draft, draft)));
  const reviewed = requests.map((request) => {
    const report = reportedPayment(request, rows);
    return { request, report, step: requestStep(request, report, Date.now()) };
  }).sort((a, b) => STEP_ORDER[a.step] - STEP_ORDER[b.step]);
  const active = reviewed.filter(({ step }) => step !== 'received');
  const received = reviewed.filter(({ step }) => step === 'received');
  const billCents = bills.reduce((total, draft) => total + draft.cents, 0);
  const openCents = active.reduce((total, { request }) => total + outstandingCents(request), 0);
  const reported = active.filter(({ step }) => step === 'reported').length;
  useEffect(() => {
    onSummary?.({ bills: bills.length, billCents, open: active.length, openCents, reported });
  }, [onSummary, bills.length, billCents, active.length, openCents, reported]);
  if (existingOnly && !requests.length && !loadError) return null;
  const shown = page ?? (bills.length ? 'work' : active.length ? 'requests' : received.length ? 'received' : 'work');
  const lanes = [
    { id: 'work', label: 'To bill', count: bills.length, cents: billCents, icon: FileText },
    { id: 'requests', label: 'Asked', count: active.length, cents: openCents, icon: Send },
    { id: 'received', label: 'Paid', count: received.length, cents: received.reduce((total, { request }) => total + request.cents, 0), icon: Check },
  ] as const;
  const queue = shown === 'received' ? received : active;

  return (
    <section className="morf-pay" aria-label="Payment review">
      <nav className="morf-pay__lanes" aria-label="Payment stages">
        {lanes.map(({ id, label, count, cents, icon: Icon }) => <button key={id} type="button" className="morf-pay__lane" aria-pressed={shown === id} onClick={() => setPage(id)}>
          <span className="morf-pay__lane-top"><Icon size={15} aria-hidden="true" /> <span>{label}</span><b>{count}</b></span>
          <strong>{money(cents)}</strong>
        </button>)}
      </nav>
      {loadError ? <p className="morf-msgs__note" role="alert">{loadError}</p> : null}
      {feedback ? <p className={feedback.error ? 'morf-msgs__note' : 'morf-msgs__hint'} role={feedback.error ? 'alert' : 'status'}>{feedback.line}</p> : null}
      {shown === 'work' ? (bills.length ? (
        <section className="morf-msgs__list" aria-labelledby="morf-msgs-bill">
          <h3 id="morf-msgs-bill">Done, not billed</h3>
          <ul>
            {bills.map((draft) => {
              const id = draftId(draft);
              return (
                <li key={id} className="morf-msgs__item" data-kind="bill">
                  <div className="morf-msgs__top"><b>{draft.who}</b><span>{draft.ago}</span></div>
                  <span className="morf-msgs__what">{draft.what} · {money(draft.cents)}{draft.part ? ` left of ${money(draft.cents + draft.part.cents)}` : ''}{draft.ai ? <em className="morf-msgs__tag">Read by AI</em> : null}</span>
                  <DraftEvidence draft={draft} />
                  {review === id ? <RequestReview key={id} draft={draft} threads={threads} busy={busy} onSave={save} onClose={() => setReview(null)} onOpenInvoices={onOpenInvoices ? () => onOpenInvoices(draft) : undefined} /> : (
                    <div className="morf-msgs__make">
                      <button type="button" className="morf-msgs__btn" disabled={!scope || !!loadError} onClick={() => { setFeedback(null); setReview(id); }}>Review payment request</button>
                      {onCreateInvoice ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={() => onCreateInvoice(draft)}>Make the invoice</button> : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ) : <p className="morf-msgs__hint">Nothing to bill.</p>) : (
        <section className="morf-msgs__list" aria-label={shown === 'received' ? 'Confirmed receipts' : 'Open payment requests'}>
          {queue.length ? <ul>{queue.map(({ request, report, step }) => <li key={request.id} className="morf-msgs__item morf-pay__request" data-kind={step}>
            <button type="button" className="morf-pay__request-head" aria-expanded={selected === request.id} onClick={() => setSelected((id) => id === request.id ? null : request.id)}>
              <span><strong>{request.draft.who}</strong><small>{request.work}</small></span><span><strong>{money(step === 'received' ? request.cents : outstandingCents(request))}</strong><small>{STEP_LABEL[step]}</small></span>
            </button>
            {selected === request.id ? <RequestDetail
              key={`${request.id}:${step}:${request.sentCount}:${request.receipts.length}`}
              request={request} rows={rows} report={report} step={step} payLine={payLine} canSend={!!send && !!request.recipient.guid} busy={busy}
              onSend={(text) => sendRequest(request, text)} onDelivery={(sent) => resolveDelivery(request, sent)} onReceipt={(amount, reference) => confirmReceipt(request, amount, reference, report)}
              onDismissReply={report ? () => dismissReply(request, report) : undefined}
              onDiscard={step === 'ready' && !request.receipts.length ? () => discardRequest(request) : undefined}
              onOpenInvoices={onOpenInvoices ? () => onOpenInvoices(request.draft) : undefined}
            /> : null}
          </li>)}</ul> : <p className="morf-msgs__hint">{shown === 'received' ? 'Nothing paid yet.' : 'Nothing asked for yet.'}</p>}
        </section>
      )}
    </section>
  );
}

const STEP_LABEL = {
  ready: 'Ready to send', delivery: 'Check delivery', wait: 'Awaiting payment', remind: 'Follow-up due', reported: 'Payment reply', received: 'Receipt confirmed',
} as const;
const STEP_ORDER = { reported: 0, delivery: 1, remind: 2, ready: 3, wait: 4, received: 5 } as const;

function RequestDetail({ request, rows, report, step, payLine, canSend, busy, onSend, onDelivery, onReceipt, onDismissReply, onDiscard, onOpenInvoices }: {
  request: PaymentRequest;
  rows: readonly Row[];
  report: Row | undefined;
  step: keyof typeof STEP_LABEL;
  payLine: string;
  canSend: boolean;
  busy: boolean;
  onSend(text: string): void;
  onDelivery(sent: boolean): void;
  onReceipt(amount: string, reference: string): void;
  onDismissReply?(): void;
  onDiscard?(): void;
  onOpenInvoices?(): void;
}) {
  const [edited, setEdited] = useState<string | null>(null);
  const [received, setReceived] = useState('');
  const [reference, setReference] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const outgoing = deliveryEvidence(request, rows);
  const outstanding = outstandingCents(request);
  const words = edited ?? paymentMessage(request, payLine, step === 'remind');
  const whatsApp = request.recipient.guid?.startsWith('whatsapp:');
  return (
    <div className="morf-pay__form">
      <p className="morf-msgs__hint">{request.recipient.handle} · {requestReference(request)}{request.lastSent ? ` · Sent ${agoText(Math.max(0, Date.now() - request.lastSent))}` : ''}</p>
      <details className="morf-pay__details"><summary>Source messages</summary><DraftEvidence draft={request.draft} /></details>
      {report && step !== 'received' ? <div className="morf-pay__report">
        <strong>Payment reported in this conversation</strong>
        <q>{firstWords(report.text)}</q>
        <p>Match the reply to the actual receipt. {money(outstanding)} remains on this request.</p>
        {onDismissReply ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" disabled={busy} onClick={onDismissReply}>Dismiss unrelated reply</button> : null}
      </div> : null}
      {step === 'ready' || step === 'remind' ? (
        <>
          <label>Message to {request.draft.who}<textarea className="morf-msgs__field" rows={4} maxLength={MESSAGES_SEND_MAX} value={words} onChange={(event) => setEdited(event.target.value)} /></label>
          <div className="morf-msgs__make">
            {canSend ? <button type="button" className="morf-msgs__btn" disabled={busy || !words.trim()} onClick={() => onSend(words)}>{whatsApp ? 'Open in WhatsApp' : step === 'remind' ? 'Send follow-up' : 'Send request'}</button> : (
              <><span className="morf-msgs__hint">Copy the message into your conversation, then confirm you sent it.</span>
                <button type="button" className="morf-msgs__btn morf-msgs__quiet" disabled={busy} onClick={() => onDelivery(true)}>I sent it</button></>
            )}
          </div>
        </>
      ) : null}
      {step === 'delivery' ? (
        <>
          <p className="morf-msgs__hint">{outgoing ? 'SkimpCode found the outgoing message in the original conversation.' : request.delivery?.opened ? 'WhatsApp opened with your draft. Check the conversation for the sent message.' : 'Check the original conversation for the sent message.'}</p>
          <q className="morf-msgs__said">{request.delivery?.text}</q>
          <div className="morf-msgs__make">
            <button type="button" className="morf-msgs__btn" disabled={busy} onClick={() => onDelivery(true)}>Confirm sent</button>
            {!outgoing ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" disabled={busy} onClick={() => onDelivery(false)}>I checked. It wasn’t sent</button> : null}
          </div>
        </>
      ) : null}
      {request.receipts.length ? <ul className="morf-pay__receipts" aria-label="Confirmed receipts">
        {request.receipts.map((receipt) => <li key={receipt.reference}>Confirmed {money(receipt.cents)} · {receipt.reference}</li>)}
      </ul> : null}
      {outstanding > 0 ? (
        <details className="morf-pay__details" open={step === 'reported' ? true : undefined}>
          <summary>Confirm receipt</summary>
          <form className="morf-pay__form" onSubmit={(event) => { event.preventDefault(); if (confirmed) onReceipt(received, reference); }}>
            <div className="morf-pay__fields">
              <label>Receipt reference<input className="morf-msgs__field" maxLength={160} required value={reference} onChange={(event) => { setReference(event.target.value); setConfirmed(false); }} /></label>
              <label>Amount received (USD)<input className="morf-msgs__field" required inputMode="decimal" maxLength={19} value={received} onChange={(event) => { setReceived(event.target.value); setConfirmed(false); }} /></label>
            </div>
            <label className="morf-pay__check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />I verified this receipt and amount for this request.</label>
            <p className="morf-msgs__hint">Record invoice funds in Invoices.</p>
            <div className="morf-msgs__make"><button type="submit" className="morf-msgs__btn" disabled={busy || !confirmed || !received.trim() || !reference.trim()}>Confirm received amount</button></div>
          </form>
        </details>
      ) : null}
      {onDiscard ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" disabled={busy} onClick={onDiscard}>Discard unsent request</button> : null}
      {onOpenInvoices ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={onOpenInvoices}>Open in Invoices <ArrowUpRight size={13} aria-hidden="true" /></button> : null}
    </div>
  );
}
