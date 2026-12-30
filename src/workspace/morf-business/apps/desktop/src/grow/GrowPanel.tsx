/**
 * Grow on the desktop (owner, 2026-11-18): the panel the owner's words open, and the autopilot that runs while the app
 * is open. A sibling of Text to Paid: the queue is the main thing, a campaign shows only what applies to it, and the
 * owner presses Send now, Turn on automatic or Not now. Plain words for a plumber or a salon owner; no forms to fill.
 *
 * `GrowLayer` is mounted on the desktop like the Staff panel; it holds the autopilot hook, so automatic campaigns keep
 * going with the panel closed.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';

import { footerProblem, type CommsMail } from '../../shared/comms-mail';
import type { CanvasBridge, MessagesSend } from '../../shared/desktop-canvas';
import { useLocalStore } from '../data/StoreProvider';
import type { LocalStore } from '../data/local-store';
import { loadInvoices } from '../invoices/model';
import { storeClients } from '../messages/clients';
import type { Row } from '../messages/threads';
import { business as currentBusiness, ledger } from '../plumbline/source';
import { businessName } from '../widget-runtime/shop';
import { commsStorage, loadMailingAddress, loadOptOuts, saveMailingAddress } from '../workspace/newsletter/comms-flow';
import { batchLine, runAutopilot, sendNow, TICK_MS, type GrowDeps, type GrowSources } from './autopilot';
import { pastCustomers } from './contacts';
import {
  CAMPAIGN_KINDS, dollars, DEFAULT_MESSAGES, growKey, HOLD_WORDS, loadGrow, messageProblem, offerWords, pauseAll, queueLine,
  queueOf, referralLine, renderMessage, saveGrow, statusLine, withCampaign, type CampaignKind, type GrowState,
} from './grow-model';
import { closeGrowPanel, focusGrow, growPanel } from './grow-panel-state';

import './grow.css';

const KIND_LABEL: Readonly<Record<CampaignKind, string>> = { review: 'Reviews', survey: 'Survey', referral: 'Referrals', coupon: 'Coupon' };
const bridge = (): CanvasBridge | undefined => (globalThis as { morfCanvas?: CanvasBridge }).morfCanvas;
const storage = (): Storage | null => ledger.storage();

/** Everything Grow reads, for the business open now. Texts and mail only through the app; nothing outside it. */
async function readSources(store: LocalStore | null, scope: string): Promise<GrowSources> {
  const invoices = loadInvoices(storage(), scope);
  const clients = store ? await storeClients(store).catch(() => []) : [];
  const texts = await bridge()?.readMessages?.().catch(() => null);
  const mail = await bridge()?.readMail?.().catch(() => null);
  const rows: Row[] = texts && texts.ok ? texts.rows : [];
  return { contacts: pastCustomers({ invoices, clients, rows }), rows, mail: mail && mail.ok ? mail.rows : [], invoices };
}

/** The bridge's senders, unless this is a sample business: a sample never sends anything. */
function depsFor(scope: string): GrowDeps {
  const b = bridge();
  const demo = currentBusiness.get().demo || scope.startsWith('demo:');
  return {
    scope, storage: storage(), now: () => Date.now(),
    business: businessName() ?? '', address: loadMailingAddress(commsStorage(), scope),
    emailOptOuts: loadOptOuts(commsStorage(), scope),
    ...(!demo && b?.sendMessage ? { sendText: (m: MessagesSend) => b.sendMessage!(m) } : {}),
    ...(!demo && b?.sendCommsMail ? { sendMail: (m: CommsMail) => b.sendCommsMail!(m) } : {}),
  };
}

const useScope = (): string => useSyncExternalStore(currentBusiness.subscribe, () => currentBusiness.get().scope, () => currentBusiness.get().scope);

/** Every ten minutes while the app runs: the automatic campaigns send what is due, within every rule. */
export function useGrowAutopilot(store: LocalStore | null, scope: string, onDone?: () => void): void {
  const running = useRef(false);
  const latest = useRef(onDone);
  latest.current = onDone;
  useEffect(() => {
    if (!scope) return undefined;
    let live = true;
    const tick = async () => {
      if (running.current) return;
      const state = loadGrow(storage(), scope);
      if (state.paused || !CAMPAIGN_KINDS.some((k) => state.campaigns[k].auto)) return;
      running.current = true;
      try {
        const sources = await readSources(store, scope);
        if (!live || currentBusiness.get().scope !== scope) return;
        await runAutopilot(depsFor(scope), sources);
        latest.current?.();
      } catch { /* the next tick tries again */ } finally { running.current = false; }
    };
    const first = setTimeout(() => { void tick(); }, 20_000);
    const every = setInterval(() => { void tick(); }, TICK_MS);
    return () => { live = false; clearTimeout(first); clearInterval(every); };
  }, [store, scope]);
}

export function GrowLayer({ onSay }: { onSay?(line: string): void }): ReactElement | null {
  const store = useLocalStore();
  const scope = useScope();
  const [rev, setRev] = useState(0);
  useGrowAutopilot(store, scope, useCallback(() => setRev((r) => r + 1), []));
  return <GrowPanel store={store} scope={scope} rev={rev} onSay={onSay} />;
}

function GrowPanel({ store, scope, rev, onSay }: { store: LocalStore | null; scope: string; rev: number; onSay?(line: string): void }): ReactElement | null {
  const panel = useSyncExternalStore(growPanel.subscribe, growPanel.get, growPanel.get);
  const [state, setState] = useState<GrowState>(() => loadGrow(storage(), scope));
  const [sources, setSources] = useState<GrowSources | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ line: string; error: boolean } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const reload = useCallback(() => { setState(loadGrow(storage(), scope)); setNow(Date.now()); }, [scope]);
  useEffect(() => { reload(); }, [reload, rev, panel.seq]);
  useEffect(() => {
    const changed = (e: StorageEvent) => { if (e.key === growKey(scope) || e.key === null) reload(); };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, [scope, reload]);
  useEffect(() => {
    if (!panel.open || !scope) return undefined;
    let live = true;
    void readSources(store, scope).then((s) => { if (live) setSources(s); });
    return () => { live = false; };
  }, [panel.open, panel.seq, store, scope]);

  const save = (next: GrowState) => { saveGrow(storage(), scope, next); setState(next); };
  const say = (line: string, error = false) => { setNote({ line, error }); if (!error) onSay?.(line); };

  const focus = panel.focus ?? CAMPAIGN_KINDS.find((k) => state.campaigns[k].on) ?? null;
  const deps = useMemo(() => (panel.open ? depsFor(scope) : null), [panel.open, scope, state]);
  const queue = useMemo(() => (focus && sources ? queueOf(state, focus, sources.contacts, now, { emailOptOuts: deps?.emailOptOuts }) : null), [focus, sources, state, now, deps]);
  if (!panel.open) return null;

  const shown = CAMPAIGN_KINDS.filter((k) => state.campaigns[k].on || k === focus);
  const camp = focus ? state.campaigns[focus] : null;
  const needsAddress = !!queue?.byEmail && !!deps && !!footerProblem(deps.business, deps.address);

  async function press(kind: CampaignKind, auto: boolean) {
    if (!sources || !deps || busy) return;
    const problem = messageProblem(kind, state.campaigns[kind].message || DEFAULT_MESSAGES[kind]);
    if (problem) { say(problem, true); return; }
    setBusy(true);
    try {
      if (auto) {
        const next = withCampaign(loadGrow(storage(), scope), kind, { on: true, auto: true, startedAt: state.campaigns[kind].startedAt ?? Date.now() });
        save(next);
        say(`Automatic is on. I'll keep sending ${KIND_LABEL[kind].toLowerCase()} within your limits.`);
        await runAutopilot(depsFor(scope), sources);
      } else {
        say(batchLine(await sendNow(depsFor(scope), sources, kind)));
      }
    } finally { setBusy(false); reload(); }
  }

  return (
    <div className="morf-grow" role="presentation" onPointerDown={(e) => { if (e.target === e.currentTarget) closeGrowPanel(); }}>
      <div className="morf-grow__panel" role="dialog" aria-modal="true" aria-labelledby="morf-grow-title" tabIndex={-1}>
        <header className="morf-grow__head">
          <h2 id="morf-grow-title">Grow</h2>
          <button type="button" className="morf-grow__btn morf-grow__close" aria-label="Close" onClick={closeGrowPanel}>×</button>
        </header>
        <div className="morf-grow__status" role="status">
          <span>{statusLine(state, now)}</span>
          <button type="button" className="morf-grow__btn morf-grow__quiet" onClick={() => { const next = pauseAll(state, !state.paused); save(next); say(next.paused ? 'Paused. Nothing goes out.' : 'Back on.'); }}>
            {state.paused ? 'Resume' : 'Pause all'}
          </button>
        </div>
        {note ? <p className={note.error ? 'morf-grow__note' : 'morf-grow__said'} role={note.error ? 'alert' : 'status'}>{note.line}</p> : null}
        <nav className="morf-grow__kinds" aria-label="Campaigns">
          {(shown.length ? shown : CAMPAIGN_KINDS).map((k) => (
            <button key={k} type="button" className="morf-grow__btn morf-grow__quiet" aria-pressed={k === focus} onClick={() => focusGrow(k)}>{KIND_LABEL[k]}</button>
          ))}
        </nav>
        {!camp ? <p className="morf-grow__hint">Tell SkimpCode what you want, like “ask everyone from last year for a review”.</p> : (
          <section className="morf-grow__card" aria-label={KIND_LABEL[camp.kind]}>
            <CampaignFacts state={state} kind={camp.kind} onSave={save} onSay={say} />
            <MessageBox key={`${camp.kind}:${scope}`} state={state} kind={camp.kind} business={deps?.business ?? ''} now={now} onSave={save} onSay={say} />
            {!sources ? <p className="morf-grow__hint">Looking through your customers…</p> : queue ? (
              <>
                <p className="morf-grow__queue">{queueLine(queue)}</p>
                {queue.items.length ? (
                  <details>
                    <summary>Who</summary>
                    <ul className="morf-grow__list">
                      {queue.items.map((i) => <li key={i.contact.key}><span>{i.contact.name}</span><em>{i.hold ? HOLD_WORDS[i.hold] : i.channel === 'text' ? 'Text' : 'Email'}</em></li>)}
                    </ul>
                  </details>
                ) : null}
                {needsAddress ? <AddressBox scope={scope} onSaved={() => { reload(); say('Got it. Emails go out with your address at the bottom.'); }} /> : null}
              </>
            ) : null}
            <div className="morf-grow__row">
              {camp.startedAt === null ? (
                <>
                  <button type="button" className="morf-grow__btn" disabled={busy || !queue?.items.length || state.paused} onClick={() => void press(camp.kind, false)}>Send now</button>
                  <button type="button" className="morf-grow__btn morf-grow__quiet" disabled={busy || state.paused} onClick={() => void press(camp.kind, true)}>Turn on automatic</button>
                  <button type="button" className="morf-grow__btn morf-grow__quiet" onClick={() => { closeGrowPanel(); onSay?.('Okay, not now.'); }}>Not now</button>
                </>
              ) : (
                <>
                  <button type="button" className="morf-grow__btn" disabled={busy || !queue?.items.some((i) => !i.hold) || state.paused} onClick={() => void press(camp.kind, false)}>Send now</button>
                  <button type="button" className="morf-grow__btn morf-grow__quiet" aria-pressed={camp.auto} disabled={busy} onClick={() => {
                    if (!camp.auto) { void press(camp.kind, true); return; }
                    save(withCampaign(state, camp.kind, { auto: false })); say('Automatic is off.');
                  }}>Automatic</button>
                  <button type="button" className="morf-grow__btn morf-grow__quiet" disabled={busy} onClick={() => { save(withCampaign(state, camp.kind, { on: false, auto: false })); focusGrow(null); say(`${KIND_LABEL[camp.kind]} are off.`); }}>Turn off</button>
                </>
              )}
            </div>
          </section>
        )}
        <Results state={state} onSave={save} />
      </div>
    </div>
  );
}

function CampaignFacts({ state, kind, onSave, onSay }: { state: GrowState; kind: CampaignKind; onSave(s: GrowState): void; onSay(line: string, error?: boolean): void }): ReactElement {
  const c = state.campaigns[kind];
  const [link, setLink] = useState(c.link);
  if (kind === 'review') {
    return c.link ? <p className="morf-grow__hint">Everyone with a job in the last {c.windowMonths} months. Your link: {c.link}</p> : (
      <form className="morf-grow__row" onSubmit={(e) => {
        e.preventDefault();
        try {
          const u = new URL(link.trim());
          if (u.protocol !== 'https:') throw new Error();
          onSave(withCampaign(state, 'review', { link: u.toString(), on: true })); onSay('Got your review link.');
        } catch { onSay('That doesn’t look like a review link. It starts with https://', true); }
      }}>
        <label className="morf-grow__label" style={{ flex: 1 }}>Your Google or Yelp review link<input className="morf-grow__field" value={link} placeholder="https://g.page/r/…" onChange={(e) => setLink(e.target.value)} /></label>
        <button type="submit" className="morf-grow__btn" disabled={!link.trim()}>Use it</button>
      </form>
    );
  }
  if (kind === 'survey') return <p className="morf-grow__hint">Everyone with a job in the last {c.windowMonths} months. {c.questions.join(' ')}</p>;
  if (kind === 'referral') return <p className="morf-grow__hint">Give {dollars(c.giveCents)}, get {dollars(c.getCents)} off. Each customer gets their own code. You give the credit; SkimpCode never moves money.</p>;
  return <p className="morf-grow__hint">{offerWords(c.offer)} for customers you haven’t seen in {Math.round(c.lapsedDays / 30.4)} months. Good for {c.validDays} days.</p>;
}

function MessageBox({ state, kind, business, now, onSave, onSay }: { state: GrowState; kind: CampaignKind; business: string; now: number; onSave(s: GrowState): void; onSay(line: string, error?: boolean): void }): ReactElement {
  const c = state.campaigns[kind];
  const [words, setWords] = useState(c.message || DEFAULT_MESSAGES[kind]);
  const sample = renderMessage({ ...c, message: words }, { first: 'Dana', business, code: kind === 'referral' ? 'REF-7KQ2M' : kind === 'coupon' ? 'CPN-4HXW9' : null, now }, 'text');
  return (
    <>
      <label className="morf-grow__label">The message
        <textarea className="morf-grow__field" rows={3} maxLength={600} value={words} onChange={(e) => setWords(e.target.value)} onBlur={() => {
          const problem = messageProblem(kind, words);
          if (problem) { onSay(problem, true); return; }
          if (words !== (c.message || DEFAULT_MESSAGES[kind])) onSave(withCampaign(state, kind, { message: words }));
        }} />
      </label>
      <details><summary>How it reads</summary><p className="morf-grow__said" style={{ whiteSpace: 'pre-wrap' }}>{sample}</p></details>
    </>
  );
}

function AddressBox({ scope, onSaved }: { scope: string; onSaved(): void }): ReactElement {
  const [address, setAddress] = useState('');
  return (
    <form className="morf-grow__row" onSubmit={(e) => { e.preventDefault(); saveMailingAddress(commsStorage(), scope, address); onSaved(); }}>
      <label className="morf-grow__label" style={{ flex: 1 }}>Your business’s mailing address (the law asks for it at the bottom of emails)
        <textarea className="morf-grow__field" rows={2} value={address} onChange={(e) => setAddress(e.target.value)} />
      </label>
      <button type="submit" className="morf-grow__btn" disabled={address.trim().length < 8}>Save</button>
    </form>
  );
}

function Results({ state, onSave }: { state: GrowState; onSave(s: GrowState): void }): ReactElement | null {
  const failures = state.log.filter((l) => !l.ok).slice(-5).reverse();
  const referrals = [...state.referrals].reverse().slice(0, 10);
  const answers = [...state.answers].reverse().slice(0, 10);
  if (!failures.length && !referrals.length && !answers.length) return null;
  return (
    <>
      {referrals.length ? (
        <section aria-label="Referrals">
          <ul className="morf-grow__list">
            {referrals.map((r) => <li key={`${r.code}|${r.friendKey}`}><span>{referralLine(r, state.campaigns.referral.giveCents)}</span>
              {r.done ? <em>Given</em> : <button type="button" className="morf-grow__btn morf-grow__quiet" onClick={() => onSave({ ...state, referrals: state.referrals.map((x) => (x === r ? { ...x, done: true } : x)) })}>I gave it</button>}</li>)}
          </ul>
        </section>
      ) : null}
      {answers.length ? (
        <details open><summary>Survey answers</summary>
          <ul className="morf-grow__list">{answers.map((a) => <li key={`${a.key}|${a.at}`}><span><b>{a.who}</b>: {a.text}</span></li>)}</ul>
        </details>
      ) : null}
      {failures.length ? (
        <details><summary>Didn’t go ({failures.length})</summary>
          <ul className="morf-grow__list">{failures.map((l) => <li key={l.id}><span>{l.who}</span><em>{l.reason ?? 'Not sent'}</em></li>)}</ul>
        </details>
      ) : null}
    </>
  );
}
