/** Home › Analytics: a person's own sites on Pulse. Type a domain, approve one DNS record, add one script, and visits count. */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { PULSE_OFF, scriptRequest, type PulseRequest, type PulseSite, type PulseView } from '../../../../shared/pulse-sites';
import type { FeedCatalogEntry } from '../../../../electron/feeds/feeds-host';
import { cloudAccount, islxDesktop, useCloudAccount } from '../desktop';
import { formatValue, relTime } from '../home/service-widgets';
import { errText, type V4Ctx } from '../model';

/** While a record or a first visit is awaited, the page looks by itself. */
const LOOK_MS = 15_000;

function Copy({ text, label, ctx }: { readonly text: string; readonly label: string; readonly ctx: V4Ctx }) {
  return <button type="button" className="mc-quiet" aria-label={`Copy ${label}`}
    onClick={() => void navigator.clipboard.writeText(text).then(() => ctx.toast('Copied'), () => ctx.toast('Could not copy. Select the text instead.', 'error'))}>Copy</button>;
}

function Site({ site, ctx, busy, ask }: { readonly site: PulseSite; readonly ctx: V4Ctx; readonly busy: boolean; readonly ask: (request: PulseRequest) => Promise<PulseView | null> }) {
  const [removing, setRemoving] = useState(false);
  const [byHand, setByHand] = useState(false);
  const live = site.connected && site.lastSeen !== null;
  const dns = site.dns ?? 'your DNS provider';
  const found = [site.dns ? `DNS at ${site.dns}` : 'DNS provider not recognized', site.hosting ? `hosted on ${site.hosting}` : ''].filter(Boolean).join(', ');
  const check = async () => {
    const view = await ask({ op: 'check', site: site.id });
    if (view && !view.sites.find((s) => s.id === site.id)?.connected) ctx.toast('Not there yet. A new record can take a few minutes.');
  };
  return (
    <li className="ps-site" data-live={live || undefined}>
      <header>
        <strong>{site.domain}</strong>
        <span className="ps-state">{live ? 'Live' : site.connected ? 'Waiting for the first visit' : 'Not connected'}</span>
        {live ? <p>{formatValue(site.views, 'count')} views, {formatValue(site.visitors, 'count')} visitors in 30 days. Last visit {relTime(new Date(site.lastSeen!).toISOString())}.</p> : <p>{found}</p>}
        {removing ? (
          <>
            <button type="button" className="mc-quiet" onClick={() => setRemoving(false)}>Keep</button>
            <button type="button" className="mc-quiet" disabled={busy} onClick={() => void ask({ op: 'remove', site: site.id })}>Delete its numbers</button>
          </>
        ) : <button type="button" className="mc-quiet" aria-label={`Remove ${site.domain}`} onClick={() => setRemoving(true)}>Remove</button>}
      </header>
      {!site.connected ? (
        site.connectUrl && !byHand ? (
          <div className="ps-step">
            <p>Sign in to {dns} and approve one record. It shows the domain is yours and changes nothing on your site.</p>
            <div className="ps-acts">
              <button type="button" className="hp-btn is-main" onClick={() => void islxDesktop()?.pulseConnect?.(site.id).catch((e: unknown) => ctx.toast(errText(e), 'error'))}>Connect {dns}</button>
              <button type="button" className="mc-quiet" onClick={() => setByHand(true)}>Add it by hand</button>
            </div>
          </div>
        ) : (
          <div className="ps-step">
            <p>Add this record at {dns}. It shows the domain is yours and changes nothing on your site.</p>
            <dl>
              <div><dt>Type</dt><dd>TXT</dd></div>
              <div><dt>Name</dt><dd><code>{site.record.name}</code><Copy ctx={ctx} label="the record name" text={site.record.name} /></dd></div>
              <div><dt>Value</dt><dd><code>{site.record.value}</code><Copy ctx={ctx} label="the record value" text={site.record.value} /></dd></div>
            </dl>
            <div className="ps-acts"><button type="button" className="hp-btn" disabled={busy} onClick={() => void check()}>{busy ? 'Looking…' : 'Check now'}</button></div>
          </div>
        )
      ) : !live ? (
        <div className="ps-step">
          <p>Add this script to your site, then publish it. Visits count from then on, without cookies.</p>
          <dl><div><dt>Script</dt><dd><code>{site.snippet}</code><Copy ctx={ctx} label="the script" text={site.snippet} /></dd></div></dl>
          <div className="ps-acts"><button type="button" className="hp-btn is-main" onClick={() => ctx.draft(scriptRequest(site))}>Add it for me</button>
            <small>Opens a request in {ctx.snap.project.name}. Nothing changes until you send it.</small></div>
        </div>
      ) : null}
    </li>
  );
}

export function PulseSites({ ctx, publish, onChange }: { readonly ctx: V4Ctx; readonly publish: (next: FeedCatalogEntry[]) => void; /** A site connected, came alive or left: the numbers need reading again. */ readonly onChange: () => void }) {
  const signedIn = useCloudAccount()?.signedIn;
  const [view, setView] = useState<PulseView | null>(null);
  const [failed, setFailed] = useState('');
  const [busy, setBusy] = useState(false);
  const [domain, setDomain] = useState('');
  const before = useRef<string | null>(null);
  const tell = useRef(onChange);
  tell.current = onChange;

  const ask = useCallback(async (request: PulseRequest, quiet = false): Promise<PulseView | null> => {
    const run = islxDesktop()?.pulseSites;
    if (!run) return null;
    if (!quiet) setBusy(true);
    try {
      const answer = await run(request);
      if (answer.error) { if (!quiet) setFailed(answer.error); return null; }
      setFailed('');
      setView(answer.view);
      const state = JSON.stringify(answer.view?.sites.map((s) => [s.id, s.connected, s.lastSeen !== null]));
      if (before.current !== null && before.current !== state) {
        const next = await islxDesktop()?.feedsCatalog?.();
        if (next) publish(next);
        tell.current();
      }
      before.current = state;
      return answer.view;
    } catch (e) {
      if (!quiet) setFailed(errText(e));
      return null;
    } finally { if (!quiet) setBusy(false); }
  }, [publish]);
  const latest = useRef(ask);
  latest.current = ask;

  useEffect(() => { if (signedIn) void latest.current({ op: 'list' }); else { setView(null); before.current = null; } }, [signedIn]);

  const unproven = view?.sites.filter((s) => !s.connected).map((s) => s.id).join(' ') ?? '';
  const waiting = Boolean(view?.sites.some((s) => !s.connected || s.lastSeen === null));
  useEffect(() => {
    if (!waiting) return;
    let looking = false;
    const timer = setInterval(() => {
      if (looking || document.hidden) return;
      looking = true;
      void (async () => {
        for (const site of unproven.split(' ').filter(Boolean)) await latest.current({ op: 'check', site }, true);
        if (!unproven) await latest.current({ op: 'list' }, true);
      })().finally(() => { looking = false; });
    }, LOOK_MS);
    return () => clearInterval(timer);
  }, [waiting, unproven]);

  if (!islxDesktop()?.pulseSites) return null;
  const add = (e: FormEvent) => {
    e.preventDefault();
    if (domain.trim()) void ask({ op: 'add', domain }).then((next) => { if (next) setDomain(''); });
  };
  return (
    <section className="hp-card ps" aria-label="Your sites">
      <header><h2>Your sites</h2><p>Pulse counts visits without cookies.</p></header>
      {signedIn === false ? (
        <div className="ps-step"><p>Sign in to SkimpCode to count visits to your sites.</p>
          <div className="ps-acts"><button type="button" className="hp-btn is-main" onClick={() => void cloudAccount({ type: 'signIn' }).catch((e: unknown) => ctx.toast(errText(e), 'error'))}>Sign in</button></div></div>
      ) : failed.includes(PULSE_OFF) ? (
        // No form here: a domain typed in could go nowhere.
        <div className="ps-step" data-testid="pulse-off"><p>{PULSE_OFF} SkimpCode’s server needs an update before it can count visits. Nothing is wrong with your domain.</p>
          <div className="ps-acts"><button type="button" className="hp-btn" disabled={busy} onClick={() => void ask({ op: 'list' })}>{busy ? 'Looking…' : 'Check again'}</button></div></div>
      ) : (
        <>
          <form onSubmit={add}>
            <input aria-label="Domain" placeholder="yoursite.com" value={domain} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => setDomain(e.target.value)} />
            <button type="submit" className={view?.sites.length ? 'hp-btn' : 'hp-btn is-main'} disabled={busy || !domain.trim()}>{busy && domain.trim() ? 'Looking…' : 'Add site'}</button>
          </form>
          {failed ? <p className="ps-failed" role="alert">{failed}</p> : null}
          {view?.sites.length ? <ul>{view.sites.map((s) => <Site key={s.id} site={s} ctx={ctx} busy={busy} ask={ask} />)}</ul> : null}
        </>
      )}
    </section>
  );
}
