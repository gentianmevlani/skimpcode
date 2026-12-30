/** The Pulse strip: unread messages, mentions, replies and mail from the sites the owner is signed in to. */
import { useEffect, useRef, useState } from 'react';
import { INBOX, pulseName, PULSE_SOURCES, type PulseItem, type PulseView, type StageResult } from '../../../../shared/social-pulse';
import { islxDesktop } from '../desktop';
import { errText } from '../model';
import { Icon } from '../ui';
import { SiteMark, type SiteId } from './social-mark';

const ago = (at: number, now: number) => { const m = Math.max(0, Math.round((now - at) / 60_000)); return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };

const REPLY_SAID: Readonly<Record<StageResult, string>> = {
  staged: 'Your reply is in the box. Press send there and you come back here.',
  'no-box': 'Pulse could not fill the reply box. Copy your reply and paste it there.',
  'not-empty': 'That box already has words in it, so nothing was changed. Copy your reply instead.',
  'signed-out': 'Sign in to the site first, then try again.',
  'no-picture': '',
};

export function PulseStrip({ view, now: tab, on, shut, setOn, setShut, open, bring, setView }: {
  readonly view: PulseView | null; readonly now: SiteId; readonly on: boolean; readonly shut: boolean;
  setOn(on: boolean): void; setShut(shut: boolean): void;
  open(site: SiteId, url?: string): void; bring(site: SiteId): Promise<number>; setView(view: PulseView): void;
}) {
  const pulse = islxDesktop()?.socialPulse;
  const items = view?.items ?? [];
  const [, turn] = useState(0);
  useEffect(() => { const t = setInterval(() => turn((n) => n + 1), 60_000); return () => clearInterval(t); }, []);
  // The item is kept here: opening it can mark it read, which takes it off the list mid-reply.
  const [answering, setAnswering] = useState<PulseItem | null>(null);
  const [words, setWords] = useState('');
  const [said, setSaid] = useState('');
  const [busy, setBusy] = useState(false);

  const handled = (ids: readonly string[]) => void pulse?.('done', { ids }).then(setView, () => undefined);
  /** The reply being waited on. Cancelling it, or starting another, means its send no longer moves the page. */
  const waiting = useRef(0);
  const answer = (item: PulseItem | null) => { waiting.current += 1; setAnswering(item); setWords(''); setSaid(''); };

  const reply = async () => {
    if (!pulse || !answering || busy) return;
    const item = answering, from = tab, turn = waiting.current += 1;
    setBusy(true); setSaid(`Opening ${pulseName(item.source)}…`);
    try {
      const guest = await bring(item.source);
      const result = await pulse('reply', { guest, id: item.id, text: words });
      setSaid(REPLY_SAID[result]);
      setBusy(false);
      if (result !== 'staged' || !await pulse('sent', { guest, id: item.id })) return;
      handled([item.id]);
      if (waiting.current !== turn) return;
      answer(null);
      open(from);
    } catch (e) { if (waiting.current === turn) setSaid(errText(e)); } finally { setBusy(false); }
  };

  if (shut) {
    return (
      <aside className="hp-card pu" data-shut aria-label="Pulse">
        <button type="button" className="pu-open" onClick={() => setShut(false)} aria-label={`Open Pulse, ${items.length} waiting`}><Icon name="chevron" /><b>{items.length}</b></button>
      </aside>
    );
  }

  const states = view?.sources;
  const connected = states ? PULSE_SOURCES.filter((s) => states[s] !== 'off') : [];
  const unreadable = connected.filter((s) => states![s] === 'unreadable');
  const reading = connected.some((s) => states![s] === 'reading');
  const toSignIn = states && on ? PULSE_SOURCES.filter((s) => states[s] === 'off') : [];
  const shown = answering && !items.some((i) => i.id === answering.id) ? [answering, ...items] : items;
  const time = Date.now();

  return (
    <aside className="hp-card pu" aria-label="Pulse" data-testid="social-pulse">
      <header>
        <h2>Pulse</h2>
        {items.length ? <button type="button" className="mc-quiet" onClick={() => handled(items.map((i) => i.id))}>Clear all</button> : null}
        <button type="button" className="mc-quiet" style={items.length ? { marginLeft: 0 } : undefined} onClick={() => setShut(true)} aria-label="Close Pulse"><Icon name="chevron" /></button>
      </header>
      <ul className="pu-list">
        {shown.map((i) => (
          <li key={i.id}>
            <button type="button" className="pu-item" onClick={() => { open(i.source, i.url); if (!i.live) handled([i.id]); }}>
              <SiteMark id={i.source} /><b>{i.important ? <Icon name="star" /> : null}{i.who}</b><time>{ago(i.at, time)}</time><span>{i.text}</span>
            </button>
            {answering?.id === i.id ? (
              <form className="pu-reply" onSubmit={(e) => { e.preventDefault(); void reply(); }}>
                <textarea autoFocus rows={3} value={words} aria-label={`Reply to ${i.who}`} placeholder={`Reply to ${i.who}`} onChange={(e) => setWords(e.target.value)} />
                {said ? <p role="status">{said}</p> : null}
                <div>
                  <button type="submit" className="hp-btn is-main" disabled={busy || !words.trim()}>Put in reply box</button>
                  {said ? <button type="button" className="hp-btn" onClick={() => void navigator.clipboard.writeText(words)}>Copy</button> : null}
                  <button type="button" className="mc-quiet" onClick={() => { answer(null); }}>Cancel</button>
                </div>
              </form>
            ) : (
              <div className="pu-acts">
                {i.canReply ? <button type="button" className="mc-quiet" disabled={busy} onClick={() => answer(i)}>Reply</button> : null}
                <button type="button" className="mc-quiet" onClick={() => handled([i.id])}>Done</button>
              </div>
            )}
          </li>
        ))}
        {!shown.length ? <li className="hp-none">{!pulse ? 'Pulse works in the SkimpCode app.' : !on ? 'Pulse is paused.' : !connected.length ? 'Sign in to a site and its unread messages show up here.' : reading ? 'Reading your sites…' : unreadable.length ? 'Nothing waiting on the sites Pulse can read.' : 'Nothing waiting.'}</li> : null}
      </ul>
      {/* Before the first sign-in this is the strip's whole point, so each site gets a row; after it, a mark is enough. */}
      {toSignIn.length ? (
        <ul className="pu-join" data-small={connected.length > 0 || undefined} aria-label="Sites to sign in to">
          {toSignIn.map((s) => <li key={s}><button type="button" title={`Sign in to ${pulseName(s)}`} onClick={() => open(s)}><SiteMark id={s} /><b>{pulseName(s)}</b><span>Sign in</span></button></li>)}
        </ul>
      ) : null}
      {pulse ? (
        <footer className="pu-foot">
          {unreadable.map((s) => <p key={s}>Can’t read {pulseName(s)} right now. <button type="button" className="mc-quiet" onClick={() => open(s, INBOX[s])}>Open it</button></p>)}
          <div>
            <button type="button" className="mc-quiet" onClick={() => setOn(!on)}>{on ? 'Pause' : 'Turn on'}</button>
          </div>
        </footer>
      ) : null}
    </aside>
  );
}
