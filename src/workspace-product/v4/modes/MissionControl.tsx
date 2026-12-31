import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { currentWindows, mission, until } from '../../../../shared/mission';
import { nightTrouble, type NightIdea, type NightPin, type NightView } from '../../../../shared/night-shift';
import type { PlanUsage } from '../../workspaceClient';
import { useAccountSources } from '../account-sources';
import { accountLabel, islxDesktop, usePrefs, type AgentAccountView } from '../desktop';
import { Gauge } from '../home/chart-looks';
import { Area, compact } from '../home/charts';
import { accountsFrom, insightsFrom, type AccountUsage } from '../home/usage-insights';
import { Horizon } from '../horizon';
import { BanzaiBanner } from '../banzai';
import { errText, type V4Ctx } from '../model';
import { threadBusy } from '../projects';
import { PROVIDER_LOGOS } from '../provider-logos';
import { Icon, ago, clock } from '../ui';
import { latestPlan } from '../usage-meter';
import { Composer, providerLabel } from '../work';
import { Outlook } from './Outlook';
import { HOME_VIEW_EVENT } from './user-library';
import '../home/charts.css';
import '../home/hero-board.css';
import './mission.css';

const Social = lazy(() => import('./Social').then((m) => ({ default: m.Social })));
const Analytics = lazy(() => import('./Analytics').then((m) => ({ default: m.Analytics })));
const Tools = lazy(() => import('./Tools').then((m) => ({ default: m.Tools })));
const AiTools = lazy(() => import('./Tools').then((m) => ({ default: m.AiTools })));
const Latest = lazy(() => import('./Latest').then((m) => ({ default: m.Latest })));
const CreatePage = lazy(() => import('../create').then((m) => ({ default: m.CreatePage })));
const MyBusinessPage = lazy(() => import('../my-business').then((m) => ({ default: m.MyBusinessPage })));
const HomePage = lazy(() => import('../home/HomePage').then((m) => ({ default: m.HomePage })));

const VIEW = 'islx.v4.home.view';
const NEARLY_OUT = 80;

/** Re-renders on a beat, so countdowns and clocks stay true without a timer in every figure. */
function useNow(ms: number): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Clock() {
  const now = new Date(useNow(5000));
  return (
    <p className="mc-clock">
      {now.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' })}
      <time>{now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time>
    </p>
  );
}

const loginKey = (id: string, login?: string) => (login ? `${id}:${login}` : id);

/** Plan readings straight from the agents that report one, refreshed each minute while Home is on screen. */
function usePlans(wanted: readonly string[]) {
  const [plans, setPlans] = useState<Readonly<Record<string, PlanUsage>>>({});
  const list = wanted.join('|');
  const read = useCallback((force = false) => {
    const ask = islxDesktop()?.providerUsage;
    if (!ask || document.hidden) return;
    for (const key of list.split('|').filter(Boolean)) {
      const [id, login] = key.split(':') as [string, string?];
      void ask(id, login ? `login:${login}` : null, force)
        .then((plan) => { if (plan?.limits.length) setPlans((prev) => ({ ...prev, [key]: plan })); }, () => undefined);
    }
  }, [list]);
  useEffect(() => {
    read();
    const onFocus = () => read();
    const t = setInterval(read, 60_000);
    window.addEventListener('focus', onFocus);
    return () => { clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [read]);
  return { plans, read };
}

/** The short plan window outside, the long one inside, drawn as the theme's own instrument. */
function Dial({ short, long, children }: { readonly short: number | null; readonly long: number | null; readonly children: ReactNode }) {
  const { theme } = usePrefs();
  return (
    <div className="mc-dial">
      <Gauge theme={theme} short={short} long={long} high={NEARLY_OUT} />
      <div className="mc-dial__read">{children}</div>
    </div>
  );
}

const windowLabel = (minutes: number): string => (minutes >= 10080 ? 'Week' : minutes >= 1440 ? `${Math.round(minutes / 1440)} days` : `${Math.round(minutes / 60)} hours`);

function AgentName({ account, working }: { readonly account: AccountUsage; readonly working: number }) {
  const logo = PROVIDER_LOGOS[account.id];
  return (
    <h3>
      {logo ? <svg viewBox="0 0 24 24" aria-hidden="true">{logo.paths.map((d) => <path key={d.slice(0, 24)} d={d} />)}</svg> : <b aria-hidden="true">{account.label.charAt(0)}</b>}
      {account.label}
      <span className={working ? 'is-working' : ''}>{working ? `${working} working` : account.signedIn === false ? 'Signed out' : account.lastUsed ? ago(account.lastUsed) : 'Ready'}</span>
    </h3>
  );
}

/** An agent that reports how much of its plan is used. The others get one line each. */
function Agent({ account, plan, logins, plans, working, tokens, now }: {
  readonly account: AccountUsage;
  readonly plan: PlanUsage | null;
  readonly logins: readonly AgentAccountView[];
  readonly plans: Readonly<Record<string, PlanUsage>>;
  readonly working: number;
  readonly tokens: { readonly today: number; readonly week: number } | undefined;
  readonly now: number;
}) {
  const windows = currentWindows(plan?.limits ?? [], now);
  const [short, second] = [windows[0] ?? null, windows[1] ?? null];
  // Only the logins with something to say: the rest are in Settings.
  const extra = logins.filter((l) => l.dir).map((l) => ({ l, own: currentWindows(plans[loginKey(account.id, l.id)]?.limits ?? [], now)[0] })).filter(({ l, own }) => own || l.status === 'out');
  const stale = plan && now - Date.parse(plan.observedAt) > 15 * 60_000;
  return (
    <li className="mc-agent">
      <AgentName account={account} working={working} />
      <Dial short={short!.usedPercent} long={second?.usedPercent ?? null}>
        <strong>{Math.round(short!.usedPercent)}<i>%</i></strong><span>used</span>
      </Dial>
      <dl className="mc-windows">
        {windows.map((w, i) => (
          <div key={w.id} data-high={w.usedPercent >= NEARLY_OUT ? '' : undefined}>
            <dt><i className={i ? 'mc-key-arc' : 'mc-key-ticks'} aria-hidden="true" />{windowLabel(w.windowMinutes)}</dt>
            <dd>{Math.round(w.usedPercent)}%<small>{w.resetsAt ? `resets in ${until(w.resetsAt, now)}` : 'used'}</small></dd>
          </div>
        ))}
        {tokens?.today ? <div><dt>Today</dt><dd>{compact(tokens.today)}<small>tokens</small></dd></div> : null}
        {extra.slice(0, 3).map(({ l, own }) => (
          <div key={l.id} className="mc-login"><dt title={l.label}>{l.label}</dt><dd>{own ? `${Math.round(own.usedPercent)}% used` : accountLabel(l)}</dd></div>
        ))}
      </dl>
      {stale ? <p className="mc-stale">Read {ago(plan.observedAt)}</p> : null}
    </li>
  );
}

/** Ideas go straight onto Night Shift's list, the same one its own page shows. */
function IdeaPad({ ctx, night, setNight }: { readonly ctx: V4Ctx; readonly night: NightView | null; readonly setNight: (view: NightView) => void }) {
  const desk = islxDesktop();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<NightPin['kind']>('build');
  const [ideas, setIdeas] = useState<readonly NightIdea[] | null>(null);
  const [busy, setBusy] = useState(false);
  const act = async (op: 'pin' | 'unpin' | 'skip' | 'start' | 'stop', payload?: Record<string, unknown>): Promise<boolean> => {
    setBusy(true);
    try { setNight(await desk!.nightShift!(op, payload)); return true; } catch (e) { ctx.toast(errText(e), 'error'); return false; } finally { setBusy(false); }
  };
  const running = night?.run?.status === 'running';
  const trouble = night && nightTrouble(night);
  const add = async () => {
    const idea = text.trim();
    if (idea && !busy && await act('pin', { text: idea, kind })) setText('');
  };
  const take = async (idea: NightIdea, op: 'pin' | 'skip') => {
    if (await act(op, op === 'pin' ? { idea: idea.id } : { id: idea.id })) setIdeas((all) => all?.filter((i) => i.id !== idea.id) ?? null);
  };
  return (
    <section className="mc-pad" aria-labelledby="mc-pad-title">
      <Horizon night />
      <header>
        <h2 id="mc-pad-title">Night Shift</h2>
        <button type="button" className="mc-quiet" onClick={() => ctx.go('night')}>Open</button>
        <p>{!night ? 'Runs in the desktop app.' : running ? `Working until ${clock(night.run!.endsAt)}` : trouble ? `${trouble.title}. ${trouble.detail}` : night.settings.nightly ? `Starts at ${night.settings.startAt}, stops at ${night.settings.wake}` : 'Off. Start it when you leave.'}</p>
      </header>
      {night ? (
        <>
          <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <textarea rows={2} value={text} aria-label="An idea for Night Shift" placeholder="What should be done by morning?" onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void add(); } }} />
            <div>
              <select aria-label="Where it is done" value={kind} onChange={(e) => setKind(e.target.value as NightPin['kind'])}>
                <option value="build">In a new folder</option>
                <option value="fix">On a branch of {ctx.snap.project.name || 'this project'}</option>
              </select>
              <button type="submit" className="btn small" disabled={busy || !text.trim()}>Add</button>
            </div>
          </form>
          <ol>
            {night.pins.map((pin, i) => (
              <li key={pin.id}>
                <b>{String(i + 1).padStart(2, '0')}</b><span title={pin.text}>{pin.text}</span>
                <button type="button" className="icon-btn" aria-label={`Remove ${pin.text}`} title="Remove" disabled={busy} onClick={() => void act('unpin', { id: pin.id })}><Icon name="x" /></button>
              </li>
            ))}
            {ideas?.slice(0, 6).map((idea) => (
              <li key={idea.id} className="is-found">
                <button type="button" className="icon-btn" aria-label={`Add ${idea.text}`} title="Add to tonight" disabled={busy} onClick={() => void take(idea, 'pin')}><Icon name="plus" /></button>
                <span title={`${idea.text}\n${idea.sources.join(', ')}`}>{idea.text}</span>
                <button type="button" className="icon-btn" aria-label={`Skip ${idea.text}`} title="Not this one" disabled={busy} onClick={() => void take(idea, 'skip')}><Icon name="x" /></button>
              </li>
            ))}
            {!night.pins.length && !ideas?.length ? <li className="is-empty">{ideas ? 'Nothing left open was found on this Mac.' : 'Write one down, or look for work you left open.'}</li> : null}
          </ol>
          <footer>
            <button type="button" className="mc-quiet" disabled={busy} title="Reads your agent sessions, notes and TODOs on this Mac"
              onClick={() => { setBusy(true); void desk!.nightShift!('ideas').then(setIdeas, (e) => ctx.toast(errText(e), 'error')).finally(() => setBusy(false)); }}>{busy ? 'Working…' : 'Find ideas'}</button>
            {running
              ? <button type="button" className="btn small" disabled={busy} onClick={() => void act('stop')}>Stop</button>
              : <button type="button" className="btn small" disabled={busy || !night.providers.length || (!night.pins.length && !night.settings.findIdeas)}
                title={!night.providers.length ? 'Sign in to Claude Code, Codex or Antigravity first' : !night.pins.length && !night.settings.findIdeas ? 'Add a task first' : undefined} onClick={() => void act('start')}>Start now</button>}
          </footer>
        </>
      ) : null}
    </section>
  );
}

const change = (now: number, before: number): string =>
  !before ? 'No runs the week before' : now === before ? 'Same as the week before' : `${Math.round((Math.abs(now - before) / before) * 100)}% ${now > before ? 'more' : 'less'} than the week before`;

function Dashboard({ ctx, waiting, showWaiting, night, setNight }: Omit<MissionProps, 'widgets'>) {
  const { snap } = ctx;
  const { agents, lists, keys, refresh, checking } = useAccountSources();
  const now = useNow(30_000);
  const threads = snap.conversations;
  const stats = useMemo(() => mission(threads, now), [threads, now]);
  const insights = useMemo(() => insightsFrom(threads, now, snap.capabilities), [threads, now, snap.capabilities]);
  const accounts = useMemo(() => accountsFrom(threads, keys, agents), [threads, keys, agents]);
  const fleet = accounts.filter((a) => a.kind === 'subscription');
  const paid = accounts.filter((a) => a.kind === 'key');
  const { plans, read } = usePlans(fleet.flatMap((a) => [a.id, ...(a.id === 'codex' ? (lists.codex ?? []).filter((l) => l.dir).map((l) => loginKey('codex', l.id)) : [])]));
  const busy = threads.filter((c) => !c.archivedAt && threadBusy(c));
  const names = [...new Set(busy.map((c) => providerLabel(c.providerId)))];
  const newest = (id: string): PlanUsage | null => {
    const recorded = latestPlan(threads, id, id === 'codex' ? 'default' : undefined);
    const live = plans[id] ?? null;
    return live && recorded ? (live.observedAt >= recorded.observedAt ? live : recorded) : live ?? recorded;
  };
  const dials = fleet.filter((a) => currentWindows(newest(a.id)?.limits ?? [], now).length);
  const lines = fleet.filter((a) => !dials.includes(a));
  const working = (id: string) => busy.filter((c) => c.providerId === id).length;
  const hour = new Date(now).getHours();
  const day = (at: number) => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const burned = stats.days.some((d) => d.tokens > 0);

  return (
    <div className="mc-board">
      <section className="mc-hero" aria-labelledby="mc-title">
        <h1 id="mc-title">{hour < 5 ? 'Working late.' : hour < 12 ? 'Good morning.' : hour < 18 ? 'Good afternoon.' : 'Good evening.'}</h1>
        <p className="mc-now">
          {waiting ? <button type="button" onClick={showWaiting}>{waiting === 1 ? '1 thing needs you' : `${waiting} things need you`}</button> : null}
          {busy.length ? <span>{names.join(', ')} {names.length === 1 ? 'is' : 'are'} working{busy.length > names.length ? ` on ${busy.length} chats` : ''}.</span>
            : waiting ? null : snap.project.name ? 'Nothing is running. What’s next?' : 'Open a project to begin.'}
        </p>
        <div className="home-hero__ask">
          <Composer key={snap.project.repoPath} ctx={ctx} newThread thread={undefined} modeTitle="Engineering" composerDraft={null}
            openFile={(path) => void ctx.openFileIn(snap.project.repoPath, path)} />
        </div>
        {burned ? (
          <div className="mc-burn">
            <h2>Tokens per day, all agents</h2>
            <Area label={`Tokens per day over the last 14 days. ${stats.days.map((d) => `${day(d.at)}: ${compact(d.tokens)}`).join(', ')}`} height={104}
              points={stats.days.map((d, i) => ({ t: i === stats.days.length - 1 ? 'Today' : day(d.at), v: d.tokens }))} />
          </div>
        ) : null}
      </section>

      <IdeaPad ctx={ctx} night={night} setNight={setNight} />

      <BanzaiBanner ctx={ctx} />

      {threads.some((c) => c.turns.length) ? (
        <dl className="mc-tape">
          <div><dt>Tokens today</dt><dd>{compact(stats.today)}</dd><dd>{compact(stats.yesterday)} yesterday</dd></div>
          <div><dt>Turns, 7 days</dt><dd>{insights.turnsThisWeek}</dd><dd>{change(insights.turnsThisWeek, insights.turnsLastWeek)}</dd></div>
          <div><dt>Tokens saved</dt><dd>{compact(insights.tokensSaved)}</dd><dd>{insights.savedShare === null ? 'Nothing reused yet' : `${(insights.savedShare * 100).toFixed(1)}% of what you would have used`}</dd></div>
          <div><dt>Read from cache</dt><dd>{insights.cacheShare === null ? '–' : `${Math.round(Math.min(1, insights.cacheShare) * 100)}%`}</dd><dd>{insights.cacheShare === null ? 'Not reported yet' : 'of tokens used'}</dd></div>
        </dl>
      ) : null}


      <section className="mc-fleet" aria-labelledby="mc-fleet-title">
        <header>
          <h2 id="mc-fleet-title">Agents</h2>
          {paid.length ? <p>API keys, 7 days: {paid.map((a) => `${a.label} ${compact(stats.agents.get(a.id)?.week ?? 0)}`).join(' · ')}</p> : null}
          <button type="button" className="mc-quiet" onClick={() => ctx.openSettings('providers')}>Add an agent</button>
          <button type="button" className="mc-quiet" disabled={checking} onClick={() => { refresh(true); read(true); }}>{checking ? 'Reading…' : 'Refresh'}</button>
        </header>
        {fleet.length ? (
          <>
            {dials.length ? <ul>{dials.map((a) => (
              <Agent key={a.id} account={a} plan={newest(a.id)} logins={lists[a.id] ?? []} plans={plans} now={now} tokens={stats.agents.get(a.id)} working={working(a.id)} />
            ))}</ul> : null}
            {lines.length ? <ul className="mc-lines">{lines.map((a) => <li key={a.id}><AgentName account={a} working={working(a.id)} /></li>)}</ul> : null}
          </>
        ) : <p className="mc-none">{checking ? 'Looking for your agents…' : 'No agents are signed in yet. Add one to see its usage here.'}</p>}
      </section>

      <section className="mc-ai" aria-label="AI"><Suspense fallback={null}><AiTools ctx={ctx} /></Suspense></section>

      <Outlook />
    </div>
  );
}

export interface MissionProps {
  readonly ctx: V4Ctx;
  /** The Canvas tab: the shell's own `create` page, so every link to it opens here. */
  readonly canvas: boolean;
  readonly waiting: number;
  readonly showWaiting: () => void;
  readonly night: NightView | null;
  readonly setNight: (view: NightView) => void;
}

const TABS = [['dashboard', 'Dashboard'], ['canvas', 'Canvas'], ['social', 'Social'], ['analytics', 'Analytics'], ['latest', 'Latest'], ['tools', 'Tools'], ['business', 'My Business']] as const;
type TabId = (typeof TABS)[number][0];

/** Browser-preview parity for Desktop mode: hosts the customizable Home widget board plus every MissionControl tab. */
export function DesktopPreview({ ctx, canvas }: { readonly ctx: V4Ctx; readonly canvas: boolean }) {
  const [kept, setView] = useState<TabId>('dashboard');
  useEffect(() => {
    const onView = (e: Event) => {
      const next = (e as CustomEvent<string>).detail;
      const matched = next === 'home' ? 'dashboard' : TABS.find(([id]) => id === next)?.[0];
      if (matched && matched !== 'canvas') setView(matched);
    };
    window.addEventListener(HOME_VIEW_EVENT, onView);
    return () => window.removeEventListener(HOME_VIEW_EVENT, onView);
  }, []);
  const view = canvas ? 'canvas' : kept;
  const pick = (next: TabId) => {
    ctx.go(next === 'canvas' ? 'create' : 'home');
    if (next === 'canvas') return;
    setView(next);
  };
  return (
    <div className="mc-desktop-preview" data-testid="desktop-preview">
      <div className="mc-desktop-preview__bar">
        <div className="mc-switch" role="group" aria-label="Desktop views">
          {TABS.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              data-testid={`desktop-tab-${id === 'dashboard' ? 'home' : id}`}
              onClick={() => pick(id)}
            >
              {id === 'dashboard' ? 'Widgets' : label}
            </button>
          ))}
        </div>
      </div>
      {view === 'dashboard' ? (
        <Suspense fallback={<p className="mc-none" role="status">Opening…</p>}>
          <HomePage ctx={ctx} />
        </Suspense>
      ) : (
        <div className="mc mc-desktop-preview__stage">
          <Suspense fallback={<p className="mc-none" role="status">Opening…</p>}>
            {view === 'canvas' ? <div className="mc-canvas"><CreatePage key={ctx.snap.project.repoPath} ctx={ctx} /></div>
              : view === 'social' ? <Social />
              : view === 'analytics' ? <Analytics ctx={ctx} />
              : view === 'latest' ? <Latest />
              : view === 'tools' ? <Tools ctx={ctx} />
              : <div className="mc-business"><MyBusinessPage inPanel /></div>}
          </Suspense>
        </div>
      )}
    </div>
  );
}

/** Home in Modes: the dashboard, and six pages with a fixed layout. Every figure is measured. */
export function MissionControl(props: MissionProps) {
  const [kept, setView] = useState<TabId>(() => TABS.find(([id]) => id === localStorage.getItem(VIEW))?.[0] ?? 'dashboard');
  useEffect(() => {
    const onView = (e: Event) => {
      const next = (e as CustomEvent<string>).detail;
      const matched = TABS.find(([id]) => id === next)?.[0];
      if (matched && matched !== 'canvas') setView(matched);
    };
    window.addEventListener(HOME_VIEW_EVENT, onView);
    return () => window.removeEventListener(HOME_VIEW_EVENT, onView);
  }, []);
  const view = props.canvas ? 'canvas' : kept;
  const pick = (next: TabId) => {
    props.ctx.go(next === 'canvas' ? 'create' : 'home');
    if (next === 'canvas') return;
    setView(next);
    try { localStorage.setItem(VIEW, next); } catch { /* Kept for this visit. */ }
  };
  return (
    <div className="mc" data-testid="mission-control">
      <div className="mc-top">
        <Clock />
        <div className="mc-switch" role="group" aria-label="Home view">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" aria-pressed={view === id} data-testid={`home-view-${id}`} onClick={() => pick(id)}>{label}</button>
          ))}
        </div>
      </div>
      <Suspense fallback={<p className="mc-none" role="status">Opening…</p>}>
        {view === 'dashboard' ? <Dashboard {...props} />
          : view === 'canvas' ? <div className="mc-canvas"><CreatePage key={props.ctx.snap.project.repoPath} ctx={props.ctx} /></div>
          : view === 'social' ? <Social />
          : view === 'analytics' ? <Analytics ctx={props.ctx} />
          : view === 'latest' ? <Latest />
          : view === 'tools' ? <Tools ctx={props.ctx} />
          : <div className="mc-business"><MyBusinessPage inPanel /></div>}
      </Suspense>
    </div>
  );
}
