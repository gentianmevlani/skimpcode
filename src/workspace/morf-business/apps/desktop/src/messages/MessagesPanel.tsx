/**
 * The owner's opt-in conversation reader supplies Text to Paid and the communication follow-up lists.
 * Local readings run before the optional AI picks. The queue keeps owner-reviewed requests and their evidence for
 * the open business. Invoices and recorded cash use the corresponding business invoice workflow.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';

import { MESSAGES_SEND_MAX, type CallsReadResult, type MessagesPickResult, type MessagesSend, type MessagesSendResult } from '../../shared/desktop-canvas';
import { sampleBusiness, useSampleBusiness } from '../answers/sample/mode';
import { hearIt, speakMorfOnce } from '../talk/morf-speaker';
import { useLocalStore } from '../data/StoreProvider';
import { useNativeFinanceScope } from '../data/native-finance-scope';
import { TEXT_INVOICE_REVIEW_EVENT, type TextInvoiceReview } from '../data/text-invoice-review';
import { finishLine } from '../invoices/converse';
import { invoiceWidgetId, legacyInvoiceWritesAllowed, money, saveInvoice } from '../invoices/model';
import { business, ledger, type Business } from '../plumbline/source';
import { allInvoices, invoiceContext } from '../widget-runtime/invoices';
import { follow } from '../widget-runtime/plumbline';
import { invoke } from '../widget-runtime/runtime';
import { missedCalls, type Call } from './calls';
import { storeClients } from './clients';
import { draftId, draftsOf, invoiceFor, type BillDraft } from './drafts';
import { followUps, invoiceText, nudgeText, type FollowUp } from './follow';
import { PaymentRequestQueue, type QueueSummary } from './PaymentRequestQueue';
import type { PaymentRecipient } from './payment-requests';
import { askFor, batchesOf, candidates, draftsFromPicks, parsePicks } from './picks';
import { agoText, SIGNAL_LABEL, signalsOf, type Signal } from './signals';
import { billedDrafts, closeMessages, loadFollowed, loadPayLine, loadPicks, markBilled, messagesAi, messagesPanel, messagesSwitch, saveFollowed, savePayLine, savePicks, setMessagesAi, setMessagesOn } from './state';
import { SINCE_DAYS, threadsOf, type Row, type Thread } from './threads';
import './messages.css';

export type MessagesResult = { ok: true; rows: Row[]; calls?: Call[] } | { ok: false; reason: 'no-access' | 'off' | 'error' };

export interface MessagesPanelProps {
  /** Reads Messages on this Mac. Called only while the owner has it on. */
  source(): Promise<MessagesResult>;
  /** Opens System Settings at Full Disk Access, when the app can. */
  onOpenSettings?(): void;
  /** Says a line over the desktop. */
  onSay?(line: string): void;
  /** Asks the owner's words model one question about their texts. Called only while the owner has AI reading on. */
  pick?(ask: string): Promise<MessagesPickResult>;
  /** Sends one text through Messages from the owner's own number. Called only from the owner's press on Send. */
  send?(send: MessagesSend): Promise<MessagesSendResult>;
  /** Reads the call history on this Mac. Called only while the owner has Messages on; a failure just shows no calls. */
  calls?(): Promise<CallsReadResult>;
  /** Reads mail between the owner and people from Apple Mail on this Mac, as rows like texts. A failure just shows no mail. */
  mail?(): Promise<MessagesResult>;
  /** Reads one-to-one WhatsApp chats on this Mac, as rows like texts. A failure just shows no WhatsApp. */
  whatsApp?(): Promise<MessagesResult>;
}

const COULD_NOT_DO = 'SkimpCode could not do that just now. Try again.';
const SEND_WHY: Readonly<Record<'no-access' | 'no-chat' | 'error', string>> = {
  'no-access': 'Your Mac hasn’t let SkimpCode send through Messages yet. Open System Settings, then Privacy & Security, then Automation, and turn on Messages under SkimpCode.',
  'no-chat': 'SkimpCode couldn’t find that conversation in Messages.',
  error: 'Messages didn’t send that. Try again.',
};

/** The most conversations a model is asked about in one go; the rest are read the next time the panel opens. */
const ASK_AT_ONCE = 24;

type AiNote = { at: 'reading'; count: number } | { at: 'failed'; reason: string } | null;

type View = { at: 'reading' | 'no-access' | 'error' } | {
  at: 'lists'; source: Business; rows: Row[]; threads: Thread[]; unavailable: string[];
  bill: BillDraft[]; follow: FollowUp[]; you: Signal[]; them: Signal[];
};

/** What Morf says at the top of the card, in one short line. */
function morfLine(s: QueueSummary | null): string | null {
  if (!s) return null;
  if (s.bills) return `${s.bills} ${s.bills === 1 ? 'job' : 'jobs'} done and not billed. That’s ${money(s.billCents)}.`;
  if (s.reported) return 'Someone says they paid. Check it.';
  if (s.open) return `${money(s.openCents)} still out. I’ll remind you when it’s time.`;
  return 'Everything’s billed. Nice work.';
}

/** Morf at the top of the card, saying the line out loud each time it changes, and again when tapped. */
function MorfSays({ line, thinking }: { line: string | null; thinking: boolean }): ReactElement {
  const [talking, setTalking] = useState(false);
  const mount = useRef(Math.random().toString(36).slice(2));
  useEffect(() => {
    if (!line || thinking) return;
    if (!speakMorfOnce(`text-to-paid:${mount.current}|${line}`, line)) return;
    setTalking(true);
    const words = line.split(/\s+/).length;
    const done = window.setTimeout(() => setTalking(false), Math.min(9000, Math.max(1600, words * 380)));
    return () => window.clearTimeout(done);
  }, [line, thinking]);
  return (
    <div className="morf-msgs__morf" data-talking={talking || undefined}>
      {line ? <p className="morf-msgs__line" aria-live="polite">{line}</p> : null}
    </div>
  );
}

async function readSource<T>(read?: () => Promise<T>): Promise<T | undefined> {
  try { return await read?.(); } catch { return undefined; }
}

function List({ id, title, items, none }: { id: string; title: string; items: readonly Signal[]; none: string }): ReactElement {
  return (
    <section className="morf-msgs__list" aria-labelledby={id}>
      <h3 id={id}>{title}{items.length ? <span className="morf-msgs__count">{items.length}</span> : null}</h3>
      {items.length ? (
        <ul>
          {items.map((s) => (
            <li key={s.key} className="morf-msgs__item" data-kind={s.kind}>
              <div className="morf-msgs__top"><b>{s.who}</b><span>{s.ago}</span></div>
              <span className="morf-msgs__what">{SIGNAL_LABEL[s.kind]}</span>
              <q className="morf-msgs__said">{s.said}</q>
            </li>
          ))}
        </ul>
      ) : <p className="morf-msgs__hint">{none}</p>}
    </section>
  );
}

export function MessagesPanel({ source, onOpenSettings, onSay, pick, send, calls, mail, whatsApp }: MessagesPanelProps): ReactElement | null {
  const { open, payments } = useSyncExternalStore(messagesPanel.subscribe, messagesPanel.get, messagesPanel.get);
  const on = useSyncExternalStore(messagesSwitch.subscribe, messagesSwitch.get, messagesSwitch.get);
  const ai = useSyncExternalStore(messagesAi.subscribe, messagesAi.get, messagesAi.get);
  const store = useLocalStore();
  const active = useSyncExternalStore(business.subscribe, business.get, business.get);
  const sample = useSampleBusiness() !== null || active.demo || active.scope.startsWith('demo:');
  const finance = useNativeFinanceScope(store);
  const ready = !!active.scope && !sample;
  const legacy = ready && legacyInvoiceWritesAllowed(active.scope);
  const mayRead = useRef(ready);
  mayRead.current = ready;
  const current = () => mayRead.current && business.get() === active && sampleBusiness() === null && messagesPanel.get().open && messagesSwitch.get();
  const [view, setView] = useState<View>({ at: 'reading' });
  const [unsaved, setUnsaved] = useState(false);
  const [aiNote, setAiNote] = useState<AiNote>(null);
  /** The pay line as the owner is typing it, what they typed over each proposed text, why a send failed, and the one being sent. */
  const [payDraft, setPayDraft] = useState('');
  const [payLine, setPayLine] = useState('');
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const [followNote, setFollowNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [verified, setVerified] = useState<string | null>(null);
  const [summary, setSummary] = useState<QueueSummary | null>(null);
  const sending = useRef(false);
  const box = useRef<HTMLDivElement | null>(null);
  const run = useRef(0);

  const load = useCallback(async (keepVisible = false) => {
    const mine = ++run.current;
    if (!keepVisible) setView({ at: 'reading' });
    setUnsaved(false);
    setAiNote(null);
    setFollowNote(null);
    setVerified(null);
    const payLine = loadPayLine(active.scope);
    setPayDraft(payLine);
    setPayLine(payLine);
    const stillReading = () => mine === run.current && mayRead.current && business.get() === active && sampleBusiness() === null && messagesSwitch.get() && messagesPanel.get().open;
    const [got, mailed, chatted, phoned, clients] = await Promise.all([
      readSource(source), readSource(mail), readSource(whatsApp), readSource(calls),
      store && active.store === store ? storeClients(store).catch(() => []) : [],
    ]);
    if (!stillReading()) return;
    if (got && !got.ok && got.reason === 'off') { setMessagesOn(false); return; }
    const rows = [...(got?.ok ? got.rows : []), ...(mailed?.ok ? mailed.rows : []), ...(chatted?.ok ? chatted.rows : [])];
    const allCalls = [...(phoned?.ok ? phoned.calls : []), ...(mailed?.ok ? mailed.calls ?? [] : [])];
    if (!got?.ok && !rows.length && !allCalls.length) {
      setView({ at: got && !got.ok && got.reason === 'no-access' ? 'no-access' : 'error' });
      return;
    }
    const threads = threadsOf(rows, clients);
    const unavailable = [!got?.ok && 'Messages', mail && !mailed?.ok && 'Apple Mail', whatsApp && !chatted?.ok && 'WhatsApp', calls && !phoned?.ok && 'call history'].filter((name): name is string => typeof name === 'string');
    const now = Date.now();
    // Calls from the Mac's call history, and the voicemails and missed calls Google Voice emailed.
    const { waitingOnYou, waitingOnThem } = signalsOf(threads, now, missedCalls(allCalls, threads, now, clients));
    const billed = billedDrafts();
    const byWords = draftsOf(threads, now, billed);
    const following = legacy ? followUps(loadFollowed(), allInvoices(), threads, now, payLine) : [];
    /** The lists, with what a model's picks stood up to added to what the word lists found. The word lists win a tie. */
    const show = (byAi: readonly BillDraft[]) => {
      const taken = new Set([...billed, ...byWords.map(draftId)]);
      const bill = [...byWords];
      for (const draft of byAi) {
        const id = draftId(draft);
        if (!taken.has(id)) { taken.add(id); bill.push(draft); }
      }
      bill.sort((a, b) => a.done.at - b.done.at);
      // One conversation, one line: finished work to bill, or billed and being followed, is not also "hasn't written back".
      setView({ at: 'lists', source: active, rows, threads, unavailable, bill, follow: following, you: waitingOnYou, them: waitingOnThem.filter((s) => !bill.some((d) => d.key === s.key) && !following.some((f) => f.key === s.key)) });
    };
    if (!ai || !pick) { show([]); return; }

    // AI reading: what was read before is shown at once; only conversations with a text since are sent.
    const asked = candidates(threads);
    const last = (key: string) => threads.find((t) => t.key === key)!.messages.at(-1)!.id;
    const kept = loadPicks();
    const read = () => asked.flatMap((t) => (kept[t.key]?.last === last(t.key) ? draftsFromPicks(t, kept[t.key]!.picks, now) : []));
    show(read());
    const unread = asked.filter((t) => kept[t.key]?.last !== last(t.key)).slice(0, ASK_AT_ONCE);
    if (!unread.length) return;
    setAiNote({ at: 'reading', count: unread.length });
    for (const batch of batchesOf(unread)) {
      let answer: MessagesPickResult;
      try { answer = await pick(askFor(batch)); } catch { answer = { ok: false, reason: '' }; }
      if (!stillReading() || !messagesAi.get()) return;
      const picks = answer.ok ? parsePicks(answer.text, batch) : null;
      if (!picks) {
        setAiNote({ at: 'failed', reason: answer.ok ? 'SkimpCode’s AI gave an answer SkimpCode could not use. Try again.' : answer.reason || 'SkimpCode’s AI could not read the texts just now.' });
        return;
      }
      for (const t of batch) { const found = picks.get(t.key); if (found) kept[t.key] = { last: last(t.key), picks: found }; }
      savePicks(kept);
      show(read());
    }
    setAiNote(null);
  }, [active, legacy, source, store, ai, pick, calls, mail, whatsApp]);

  /** The owner asked for the invoice: kept as a draft, its card put on the desktop, and the panel out of the way. */
  const make = (draft: BillDraft) => {
    if (!current() || !legacy || billedDrafts().has(draftId(draft))) return;
    const invoice = invoiceFor(draft, invoiceContext.from, allInvoices());
    if (!saveInvoice(ledger.storage(), invoice, active.scope)) { setUnsaved(true); return; }
    markBilled(draftId(draft));
    saveFollowed([...loadFollowed(), { invoice: invoice.id, key: draft.key, what: draft.what, made: Date.now(), sent: [] }]);
    closeMessages();
    onSay?.(finishLine(invoice));
    void follow({ to: 'invoice', id: invoice.id });
  };

  function openInvoices(draft: BillDraft) {
    if (!finance.nativeAllowed || !current()) return;
    const detail: TextInvoiceReview = { scope: active.scope, customerId: draft.clientId, work: draft.what, grossCents: draft.cents + (draft.part?.cents ?? 0) };
    closeMessages();
    window.dispatchEvent(new CustomEvent(TEXT_INVOICE_REVIEW_EVENT, { detail }));
  }

  async function readBeforeSend(recipient: PaymentRecipient): Promise<readonly Row[] | null> {
    const read = recipient.guid?.startsWith('whatsapp:') ? whatsApp : recipient.guid?.startsWith('mail:') ? mail : source;
    const latest = await readSource(read ?? source);
    return latest?.ok ? latest.rows : null;
  }

  const byHand = (id: string) => ({ origin: 'hand' as const, widgetId: invoiceWidgetId(id) });
  /** A draft is issued before it is asked for or paid: the same action the invoice card's Issue button runs. */
  const issued = async (f: FollowUp): Promise<boolean> => {
    if (f.invoice.status !== 'draft') return true;
    const result = await invoke('invoice', 'issue', { id: f.invoice.id }, byHand(f.invoice.id));
    if (!result.ok) setFollowNote(result.say);
    return result.ok;
  };
  /** The owner pressed Send: these words, into that conversation, from their own number. Recorded only once Messages took it. */
  const sendIt = async (f: FollowUp, words: string) => {
    if (!send || !f.chat || sending.current || !current() || !legacy) return;
    sending.current = true;
    setBusy(f.invoice.id);
    setFollowNote(null);
    try {
      if (!(await issued(f)) || !current()) return;
      let result: MessagesSendResult;
      try { result = await send({ chat: f.chat, text: words.trim() }); } catch { result = { ok: false, reason: 'error' }; }
      if (!result.ok) { setFollowNote(SEND_WHY[result.reason]); return; }
      if (result.opened) { setFollowNote('WhatsApp opened with your draft. Press Send there.'); return; }
      saveFollowed(loadFollowed().map((x) => (x.invoice === f.invoice.id ? { ...x, sent: [...x.sent, Date.now()] } : x)));
      if (!current()) return;
      setTyped((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== f.invoice.id)));
      onSay?.(`Texted ${f.who} about ${f.invoice.number}.`);
      void load(true);
    } catch { if (current()) setFollowNote(COULD_NOT_DO); } finally { sending.current = false; setBusy(null); }
  };
  /** A text says they paid, and the owner agrees: what is owed is recorded as paid, by the invoice's own action. */
  const markPaid = async (f: FollowUp) => {
    if (!current() || !legacy || sending.current || verified !== f.invoice.id) return;
    sending.current = true;
    setBusy(f.invoice.id);
    setFollowNote(null);
    try {
      if (!(await issued(f)) || !current()) return;
      const result = await invoke('invoice', 'recordPayment', { id: f.invoice.id, amount: f.cents }, byHand(f.invoice.id));
      if (!current()) return;
      if (!result.ok) { setFollowNote(result.say); return; }
      onSay?.(result.say);
      void load(true);
    } catch { if (current()) setFollowNote(COULD_NOT_DO); } finally { sending.current = false; setBusy(null); }
  };
  const savePay = () => {
    if (!current()) return;
    savePayLine(active.scope, payDraft);
    setPayLine(loadPayLine(active.scope));
    setTyped({});
  };

  useEffect(() => {
    if (open && on && ready) void load();
    else run.current++;
  }, [open, on, ready, load]);

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        // In a field, the first Escape leaves the field; the next one closes.
        const el = e.target as HTMLElement | null;
        if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) el.blur();
        else closeMessages();
        return;
      }
      if (e.key !== 'Tab' || !box.current) return;
      const controls = [...box.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), summary')]
        .filter((control) => {
          const closed = control.closest('details:not([open])');
          return !closed || (control === closed.firstElementChild && !closed.parentElement?.closest('details:not([open])'));
        });
      const edge = e.shiftKey ? controls[0] : controls.at(-1);
      if (!controls.length || document.activeElement === edge || !controls.includes(document.activeElement as HTMLElement)) {
        e.preventDefault();
        (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
      }
    };
    window.addEventListener('keydown', key);
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    box.current?.focus();
    return () => { window.removeEventListener('keydown', key); before?.focus?.(); };
  }, [open]);

  if (!open) return null;

  const list = view.at === 'lists' && view.source === active ? view : null;
  const at = view.at === 'lists' && !list ? 'reading' : view.at;
  const turnOff = <button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={() => setMessagesOn(false)}>Turn off</button>;
  const again = (label: string) => <button type="button" className="morf-msgs__btn" onClick={() => void load(true)}>{label}</button>;
  const paymentQueue = ready && on ? <PaymentRequestQueue
    key={active.scope} scope={active.scope} current={current} candidates={list?.bill ?? []} threads={list?.threads ?? []} rows={list?.rows ?? []}
    payLine={payLine} send={list ? send : undefined} existingOnly={!list} onSay={onSay} onSummary={setSummary}
    readBeforeSend={readBeforeSend} refresh={() => void load(true)}
    onCreateInvoice={legacy ? make : undefined} onOpenInvoices={finance.nativeAllowed ? openInvoices : undefined}
  /> : null;

  const line = !ready ? 'Open your own business and I’ll find work you haven’t billed.'
    : !on ? 'I’ll find work you finished and never billed.'
      : at === 'reading' ? 'Reading your texts…'
        : at === 'no-access' ? 'Your Mac needs to let me read Messages first.'
          : at === 'error' ? 'I couldn’t read your texts just now.'
            : list ? morfLine(summary) : null;

  return (
    <div className="morf-msgs" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) closeMessages(); }}>
      <div className="morf-msgs__panel" data-view={on && ready ? at : 'off'} ref={box} role="dialog" aria-modal="true" aria-labelledby="morf-msgs-title" tabIndex={-1}>
        <header className="morf-msgs__head">
          <h2 id="morf-msgs-title">{payments ? 'Text to Paid' : 'Who’s waiting on you'}</h2>
          <button type="button" className="morf-msgs__btn morf-msgs__close" aria-label="Close" onClick={closeMessages}>×</button>
        </header>
        <MorfSays line={line} thinking={on && ready && at === 'reading'} />

        {!ready ? null : !on ? (
          <>
            <ul className="morf-msgs__terms">
              <li>Reads Messages, calls, Apple Mail and WhatsApp on this Mac only. Nothing is sent anywhere.</li>
              <li>Needs Full Disk Access, once.</li>
              <li>Turn off any time.</li>
            </ul>
            <div className="morf-msgs__actions">
              <button type="button" className="morf-msgs__btn morf-msgs__big" onClick={() => setMessagesOn(true)}>Turn on</button>
            </div>
          </>
        ) : at === 'reading' ? null : at === 'no-access' ? (
          <>
            <p className="morf-msgs__lead" role="alert">System Settings → Privacy &amp; Security → Full Disk Access → turn on SkimpCode. Then quit and reopen SkimpCode if asked.</p>
            <div className="morf-msgs__actions">
              {turnOff}
              {onOpenSettings ? <button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={onOpenSettings}>Open Full Disk Access</button> : null}
              {again('Check again')}
            </div>
            {paymentQueue}
          </>
        ) : at === 'error' ? (
          <>
            <div className="morf-msgs__actions">{turnOff}{again('Try again')}</div>
            {paymentQueue}
          </>
        ) : list ? (
          <>
            {list.unavailable.length ? <p className="morf-msgs__hint" role="status">Couldn’t read {list.unavailable.join(', ')}</p> : null}
            <details className="morf-pay__details">
              <summary>How you get paid{payLine ? ` · ${payLine}` : ''}</summary>
              <form className="morf-msgs__pay" onSubmit={(event) => { event.preventDefault(); savePay(); }}>
                <input className="morf-msgs__field" aria-label="How customers pay you" maxLength={200} placeholder="A payment link or instructions" value={payDraft} onChange={(e) => setPayDraft(e.target.value)} />
                <button type="submit" className="morf-msgs__btn morf-msgs__quiet" disabled={payDraft.trim() === payLine}>Save</button>
              </form>
            </details>
            {paymentQueue}
            {unsaved ? <p className="morf-msgs__note" role="alert">SkimpCode couldn’t save that. Try again.</p> : null}
            {list.follow.length ? (
              <section className="morf-msgs__list" aria-labelledby="morf-msgs-follow">
                <h3 id="morf-msgs-follow">Billed from your texts<span className="morf-msgs__count">{list.follow.length}</span></h3>
                {followNote ? <p className="morf-msgs__note" role="alert">{followNote}</p> : null}
                <ul>
                  {list.follow.map((f) => {
                    const id = f.invoice.id;
                    const words = typed[id] ?? (f.step === 'nudge' ? nudgeText : invoiceText)(f.what, f.cents, payLine);
                    return (
                      <li key={id} className="morf-msgs__item" data-kind={f.step}>
                        <div className="morf-msgs__top"><b>{f.who}</b><span>{f.invoice.number}</span></div>
                        <span className="morf-msgs__what">{f.what} · {money(f.cents)} · {f.step === 'paid' ? 'payment reported' : f.last === null ? 'not sent yet' : `texted ${agoText(Math.max(0, Date.now() - f.last))}`}</span>
                        {f.step === 'paid' ? (
                          <>
                            <q className="morf-msgs__said">{f.paid?.said}</q>
                            <label className="morf-pay__check"><input type="checkbox" checked={verified === id} onChange={(event) => setVerified(event.target.checked ? id : null)} />I verified receipt of {money(f.cents)} for this invoice.</label>
                            <div className="morf-msgs__make"><button type="button" className="morf-msgs__btn" disabled={busy !== null || verified !== id} onClick={() => void markPaid(f)}>Mark it paid</button></div>
                          </>
                        ) : f.step === 'wait' ? <span className="morf-msgs__hint">SkimpCode brings this back if nothing comes in.</span>
                          : !send || !f.chat ? <span className="morf-msgs__hint">SkimpCode can’t find this conversation in Messages to send into.</span>
                            : (
                              <>
                                <textarea className="morf-msgs__field" aria-label={`Text to ${f.who}`} rows={3} maxLength={MESSAGES_SEND_MAX} value={words} onChange={(e) => setTyped((all) => ({ ...all, [id]: e.target.value }))} />
                                <div className="morf-msgs__make"><button type="button" className="morf-msgs__btn" disabled={busy !== null || !words.trim()} onClick={() => void sendIt(f, words)}>{f.chat.startsWith('whatsapp:') ? 'Open in WhatsApp' : f.step === 'send' ? 'Send from my number' : 'Send nudge'}</button></div>
                              </>
                            )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null}
            <details className="morf-pay__details" open={payments ? undefined : true}>
              <summary>Who’s waiting · {list.you.length + list.them.length}</summary>
              <List id="morf-msgs-you" title="Waiting on you" items={list.you} none="Nobody is waiting on you." />
              <List id="morf-msgs-them" title="Waiting on them" items={list.them} none="Nobody owes you an answer." />
            </details>
            {pick ? (
              <details className="morf-pay__details" open={ai && aiNote ? true : undefined}>
                <summary>Find more with AI{ai ? ' · on' : ''}</summary>
                {ai ? (
                  <>
                    {aiNote?.at === 'failed' ? <p className="morf-msgs__note" role="alert">{aiNote.reason}</p>
                      : <p className="morf-msgs__hint" role="status">{aiNote ? `AI is reading ${aiNote.count} ${aiNote.count === 1 ? 'conversation' : 'conversations'}…` : 'On. Texts that name a number go to your AI; SkimpCode reads every amount itself.'}</p>}
                    <div className="morf-msgs__make"><button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={() => setMessagesAi(false)}>Turn AI off</button></div>
                  </>
                ) : (
                  <>
                    <p className="morf-msgs__hint">Catches prices written plainly, like “280 even”. Texts that name a number leave this Mac for your own Claude Code or Codex. SkimpCode does not say who each one is with, but whatever is written in the texts goes as it is. SkimpCode reads every amount itself.</p>
                    <div className="morf-msgs__make"><button type="button" className="morf-msgs__btn morf-msgs__quiet" onClick={() => setMessagesAi(true)}>Let AI read them</button></div>
                  </>
                )}
              </details>
            ) : null}
            <details className="morf-pay__details">
              <summary>On Google Voice?</summary>
              <p className="morf-msgs__hint">In Voice’s settings, forward texts and voicemail to email, and add that Gmail to Apple Mail.</p>
            </details>
            <div className="morf-msgs__actions">
              <span className="morf-msgs__foot">Last {SINCE_DAYS} days · this Mac only · no group chats</span>
              {turnOff}{again('Check again')}
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}
