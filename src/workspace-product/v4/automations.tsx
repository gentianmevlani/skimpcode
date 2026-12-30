/* Work that goes on while you are away: Night Shift, your own schedules, and answering agents from your phone. */
import { useCallback, useEffect, useState } from 'react';
import type { AutomationAction, AutomationRunRecord, AutomationSpec, AutomationTrigger } from '../../../electron/automations';
import type { RemoteCompanionStatus } from '../../../electron/remote-companion';
import { islxDesktop } from './desktop';
import { errText, type V4Ctx } from './model';
import { NightShiftPanel } from './night-shift';
import { Btn, CopyButton, Icon, Switch, Tag, ago } from './ui';
import { Empty, ViewHeader, ViewTabs } from './workspace-views';
import './automations.css';

const TABS = [['night', 'Night Shift'], ['schedules', 'Schedules'], ['phone', 'Phone']] as const;
type Tab = (typeof TABS)[number][0];

const REPEATS = [['weekdays', 'Weekdays', '1-5'], ['daily', 'Every day', '*'], ['weekly', 'Every Monday', '1'], ['hourly', 'Every hour', ''], ['custom', 'Custom (cron)', '']] as const;
type Repeat = (typeof REPEATS)[number][0];
const CALLERS = { github: 'GitHub', linear: 'Linear', slack: 'Slack', generic: 'Another app' } as const;
type Caller = keyof typeof CALLERS;
const DOERS = { claude: 'Claude Code', codex: 'Codex', command: 'A shell command' } as const;
type Doer = keyof typeof DOERS;

export function cronFor(repeat: Exclude<Repeat, 'custom'>, time: string): string {
  const [hour, minute] = time.split(':').map(Number);
  return repeat === 'hourly' ? `${minute} * * * *` : `${minute} ${hour} * * ${REPEATS.find(([id]) => id === repeat)![2]}`;
}

export function describeTrigger(t: AutomationTrigger): string {
  if (t.kind === 'webhook') return `When ${t.source === 'generic' ? 'another app' : CALLERS[t.source]} calls${t.eventFilter ? ` (${t.eventFilter})` : ''}`;
  if (t.kind === 'watch') return `When “${t.rule.pattern.replace(/\\(.)/g, '$1')}” is on screen`;
  const hourly = /^(\d+) \* \* \* \*$/.exec(t.expression);
  if (hourly) return `Every hour at :${hourly[1]!.padStart(2, '0')}`;
  const [, minute, hour, days] = /^(\d+) (\d+) \* \* (\S+)$/.exec(t.expression) ?? [];
  const label = days && REPEATS.find(([, , d]) => d === days)?.[1];
  return label ? `${label} at ${hour!.padStart(2, '0')}:${minute!.padStart(2, '0')}` : t.expression;
}

const doer = (a: AutomationAction): string => (a.kind === 'background-agent' ? DOERS[a.provider] : 'Shell command');
const RUN_TONE = { running: 'amber', ok: 'green', failed: 'accent' } as const;

interface View { readonly automations: readonly AutomationSpec[]; readonly runs: readonly AutomationRunRecord[]; readonly webhookBaseUrl: string | null }

function Schedules({ ctx }: { readonly ctx: V4Ctx }) {
  const desk = islxDesktop();
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState('');
  const [who, setWho] = useState<Doer>('claude');
  const [when, setWhen] = useState<AutomationTrigger['kind']>('cron');
  const [repeat, setRepeat] = useState<Repeat>('weekdays');
  const [time, setTime] = useState('09:00');
  const [cron, setCron] = useState('0 9 1 * *');
  const [caller, setCaller] = useState<Caller>('github');
  const [event, setEvent] = useState('');
  const [words, setWords] = useState('');

  const load = useCallback(() => {
    void desk?.automations?.('list').then((v) => { setView(v as View); setError(''); }, (e: unknown) => setError(errText(e)));
  }, [desk]);
  useEffect(() => { load(); return desk?.onAutomationRun?.(load); }, [desk, load]);

  if (!desk?.automations) return <Empty icon="clock" title="Schedules run in the desktop app">Open SkimpCode to start work at a set time.</Empty>;
  if (!view) return error ? <p role="alert">{error} <Btn onClick={load}>Retry</Btn></p> : <p role="status">Loading schedules…</p>;

  const act = async (op: 'upsert' | 'remove' | 'trigger', payload: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try { await desk.automations!(op, payload); load(); return true; } catch (e) { ctx.toast(errText(e), 'error'); return false; } finally { setBusy(false); }
  };
  const trigger = (): Record<string, unknown> => when === 'cron' ? { kind: 'cron', expression: repeat === 'custom' ? cron.trim() : cronFor(repeat, time) }
    // The app makes the secret.
    : when === 'webhook' ? { kind: 'webhook', source: caller, ...(event.trim() ? { eventFilter: event.trim() } : {}), secret: '' }
      : { kind: 'watch', rule: { id: 'words', pattern: words.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), mode: 'appeared' } };
  const add = async () => {
    const text = task.trim();
    const saved = await act('upsert', {
      name: text.split('\n')[0]!.slice(0, 60),
      trigger: trigger(),
      action: who === 'command' ? { kind: 'sandbox-command', command: text } : { kind: 'background-agent', provider: who, prompt: text },
    });
    if (saved) setTask('');
  };
  const ready = task.trim() && (when !== 'watch' || words.trim()) && (when !== 'cron' || (repeat === 'custom' ? cron.trim() : time));

  return (
    <div className="night auto" data-testid="schedules">
      <ViewHeader title="Schedules">Start an agent at a set time, when another app calls, or when some words show up on your screen.</ViewHeader>
      {view.automations.length ? (
        <div className="auto-list">
          {view.automations.map((a) => (
            <div className="auto-item" key={a.id}>
              <Switch on={a.enabled} label={a.name} disabled={busy} onToggle={() => void act('upsert', { ...a, enabled: !a.enabled })} />
              <div className="auto-what">
                <b>{a.name}</b>
                <small>{describeTrigger(a.trigger)} · {doer(a.action)} in {a.workspaceRoot.split('/').pop()}{a.lastRunAtIso ? ` · ${a.lastStatus === 'failed' ? 'failed' : 'ran'} ${ago(a.lastRunAtIso)}` : ''}</small>
                {a.trigger.kind === 'webhook' && a.enabled && view.webhookBaseUrl ? (
                  <span className="auto-hook">
                    <code>{view.webhookBaseUrl}/hooks/{a.id}</code>
                    <CopyButton className="btn small" label="Copy address" text={() => `${view.webhookBaseUrl}/hooks/${a.id}`}>Address</CopyButton>
                    <CopyButton className="btn small" label="Copy secret" text={() => (a.trigger.kind === 'webhook' ? a.trigger.secret : '')}>Secret</CopyButton>
                  </span>
                ) : null}
              </div>
              <Btn cls="small" disabled={busy} onClick={() => void act('trigger', { id: a.id })}>Run now</Btn>
              <Btn cls="small" disabled={busy} onClick={() => void act('remove', { id: a.id })}>Delete</Btn>
            </div>
          ))}
        </div>
      ) : null}

      <section className="night-setup" aria-label="New automation">
        <div className="night-step">
          <h2>What should it do?</h2>
          <textarea className="v4-input" rows={2} value={task} aria-label="What should it do?" onChange={(e) => setTask(e.target.value)}
            placeholder={who === 'command' ? 'For example: npm test' : 'For example: run the tests and fix what broke'} />
          <label className="v4-select">
            <select aria-label="Who does it" value={who} onChange={(e) => setWho(e.target.value as Doer)}>
              {Object.entries(DOERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <Icon name="down" />
          </label>
        </div>
        <div className="night-step">
          <h2>When</h2>
          <div className="night-when">
            <label className="v4-select">
              <select aria-label="When to start" value={when} onChange={(e) => setWhen(e.target.value as AutomationTrigger['kind'])}>
                <option value="cron">At a set time</option>
                <option value="webhook">When another app calls</option>
                <option value="watch">When words show up on screen</option>
              </select>
              <Icon name="down" />
            </label>
            {when === 'cron' ? <>
              <label className="v4-select">
                <select aria-label="How often" value={repeat} onChange={(e) => setRepeat(e.target.value as Repeat)}>
                  {REPEATS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <Icon name="down" />
              </label>
              {repeat === 'custom'
                ? <input className="v4-input mono auto-short" aria-label="Cron line" value={cron} onChange={(e) => setCron(e.target.value)} />
                : <input className="v4-input" type="time" aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} />}
            </> : when === 'webhook' ? <>
              <label className="v4-select">
                <select aria-label="Which app calls" value={caller} onChange={(e) => setCaller(e.target.value as Caller)}>
                  {Object.entries(CALLERS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                </select>
                <Icon name="down" />
              </label>
              <input className="v4-input auto-short" aria-label="Only for this event" placeholder="Any event" value={event} onChange={(e) => setEvent(e.target.value)} />
            </> : <input className="v4-input auto-words" aria-label="Words on screen" placeholder="Build failed" value={words} onChange={(e) => setWords(e.target.value)} />}
          </div>
          <p className="v4-set-note">{when === 'webhook' ? 'You get an address and a secret after adding it. Only this Mac can reach the address; for GitHub, Linear or Slack, point a tunnel at it. {{title}}, {{body}} and {{url}} in the task are filled in from the call.'
            : when === 'watch' ? 'Reads your main screen on this Mac. macOS has to allow Screen Recording for SkimpCode.'
              : 'SkimpCode has to be open and your Mac awake. A time that passes while it sleeps is skipped.'}</p>
        </div>
        <div className="night-step auto-add">
          <p className="v4-set-note">{who === 'command' ? `Runs in ${ctx.snap.project.name || 'this project'}, without internet, and can only write inside it.`
            : `Works on its own branch of ${ctx.snap.project.name || 'this project'}. Review the result under Background agents.`}</p>
          <Btn cls="primary" icon="plus" disabled={busy || !ready} onClick={() => void add()}>Add automation</Btn>
        </div>
      </section>

      {view.runs.length ? (
        <details className="night-more">
          <summary>Recent runs ({view.runs.length})</summary>
          <div className="auto-list">
            {view.runs.map((r) => (
              <div className="auto-item" key={r.runId}>
                <div className="auto-what"><b>{r.automationName}</b><small>{ago(r.startedAtIso)} · {r.detail}</small></div>
                <Tag tone={RUN_TONE[r.status]}>{r.status === 'failed' ? 'Failed' : r.status === 'running' ? 'Running' : r.agentId ? 'Started' : 'Done'}</Tag>
              </div>
            ))}
          </div>
        </details>
      ) : null}
    </div>
  );
}

function Phone({ ctx }: { readonly ctx: V4Ctx }) {
  const desk = islxDesktop();
  const [state, setState] = useState<RemoteCompanionStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const ask = useCallback(async (op: 'status' | 'start' | 'stop' | 'rotateToken', payload?: Record<string, unknown>) =>
    (payload ? desk!.remoteCompanion!(op, payload) : desk!.remoteCompanion!(op)) as Promise<RemoteCompanionStatus>, [desk]);
  useEffect(() => {
    if (!desk?.remoteCompanion) return undefined;
    const read = () => void ask('status').then(setState, () => undefined);
    read();
    const timer = window.setInterval(read, 3000);
    return () => window.clearInterval(timer);
  }, [desk, ask]);

  if (!desk?.remoteCompanion) return <Empty icon="authority" title="Your phone connects to the desktop app">Open SkimpCode to answer your agents from your phone.</Empty>;
  if (!state) return <p role="status">Loading…</p>;

  const act = async (work: () => Promise<RemoteCompanionStatus>) => {
    setBusy(true);
    try { setState(await work()); } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
  };
  const goPublic = () => act(async () => {
    const next = await ask('start', { startTunnel: true });
    if (next.tunnelUrl) return next;
    ctx.toast('Cloudflare did not give a link. Try again, or use this Wi-Fi.', 'error');
    return ask('stop');
  });

  return (
    <div className="night auto" data-testid="phone">
      <ViewHeader title="Phone" actions={state.running ? <Btn disabled={busy} onClick={() => void act(() => ask('stop'))}>Stop</Btn> : null}>
        Say yes or no when an agent asks to use a tool, send it a new direction, or start another one, from your phone’s browser.
      </ViewHeader>
      {state.running && !state.lanUrl && !state.tunnelUrl ? (
        <p role="status">This Mac is not on a network, so a phone cannot reach it. Connect to Wi-Fi, then stop and start again.</p>
      ) : state.running && state.pairingUrl ? (
        <section className="night-setup auto-phone" aria-label="Connect a phone">
          {state.pairingQr ? <img src={state.pairingQr} alt="Code to scan with your phone" width={184} height={184} /> : null}
          <div>
            <h2>Scan this with your phone’s camera</h2>
            <p role="status">{state.connectedClients ? `${state.connectedClients} ${state.connectedClients === 1 ? 'phone' : 'phones'} connected` : 'No phone connected yet'}{state.pendingApprovalCount ? ` · ${state.pendingApprovalCount} waiting for an answer` : ''}</p>
            <p className="v4-set-note">{state.tunnelUrl ? 'Works from anywhere, through Cloudflare.'
              : 'Works while your phone is on the same Wi-Fi. The connection is not encrypted, so use a Wi-Fi you trust.'} Whoever has this code can answer for you, so do not share it.</p>
            <span className="view-actions">
              <CopyButton className="btn small" label="Copy link" text={() => state.pairingUrl ?? ''}>Copy link</CopyButton>
              <Btn cls="small" disabled={busy} title="Disconnects every phone" onClick={() => void act(() => ask('rotateToken'))}>New code</Btn>
            </span>
          </div>
        </section>
      ) : (
        <section className="night-setup" aria-label="Connect a phone">
          <div className="night-step">
            <h2>Connect your phone</h2>
            <p className="v4-set-note">Nothing to install. It is off until you start it, and off again when SkimpCode quits. Keep your Mac awake while you are out.</p>
            <span className="view-actions">
              <Btn cls="primary" disabled={busy} onClick={() => void act(() => ask('start', { allowLan: true }))}>Start on this Wi-Fi</Btn>
              {state.cloudflaredAvailable ? <Btn disabled={busy} onClick={() => void goPublic()}>Start with a public link</Btn> : null}
            </span>
          </div>
        </section>
      )}
    </div>
  );
}

export function AutomationsPage({ ctx }: { readonly ctx: V4Ctx }) {
  // Links from Home and Needs you are about Night Shift, so the page opens there.
  const [tab, setTab] = useState<Tab>('night');
  return (
    <div className="page" data-testid="automations-page">
      <ViewTabs label="Automations" prefix="automations" items={TABS} current={tab} select={setTab} />
      <div role="tabpanel" aria-label={TABS.find(([id]) => id === tab)?.[1]}>
        {tab === 'night' ? <NightShiftPanel ctx={ctx} /> : tab === 'schedules' ? <Schedules ctx={ctx} /> : <Phone ctx={ctx} />}
      </div>
    </div>
  );
}
