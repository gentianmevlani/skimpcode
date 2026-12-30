import { useEffect, useRef, useState } from 'react';
import { NIGHT_AGENT, nightOutcome, nightTrouble, type NightIdea, type NightKind, type NightPin, type NightProvider, type NightSettings, type NightTask, type NightTaskStatus, type NightTest, type NightView } from '../../../shared/night-shift';
import { islxDesktop } from './desktop';
import { errText, type V4Ctx } from './model';
import { Btn, Icon, Row, Switch, Tag, ago, clock } from './ui';
import { Horizon } from './horizon';
import { Empty, ViewHeader } from './workspace-views';
import './night-shift.css';

const ACCOUNT = { claude: 'claude-code', codex: 'codex', antigravity: 'gemini-cli' } as const satisfies Record<NightProvider, string>;
const listed = new Intl.ListFormat('en');
const KIND: Record<NightKind, string> = { build: 'New folder', fix: 'Project branch', research: 'Research' };
const STATUS: Record<NightTaskStatus, readonly [string, string]> = {
  queued: ['Waiting', ''], working: ['Working', 'amber'], done: ['Done', 'green'], 'needs-you': ['Needs you', 'accent'], unfinished: ['Unfinished', ''],
};

type Act = (op: 'settings' | 'pin' | 'unpin' | 'skip' | 'start' | 'stop' | 'open', payload?: Record<string, unknown>) => Promise<boolean>;

function Task({ task, act }: { readonly task: NightTask; readonly act: Act }) {
  const [label, tone] = STATUS[task.status];
  return (
    <details className="night-item">
      <summary>
        <span className="night-title">{task.title}</span>
        <small>{[KIND[task.kind], task.lastAgent && NIGHT_AGENT[task.lastAgent]].filter(Boolean).join(' · ')}</small>
        <Tag tone={tone}>{label}</Tag>
        {task.activity ? <small className="night-now">{task.activity}</small> : null}
      </summary>
      <div className="night-body">
        <p>{task.why}</p>
        {task.summary ? <p className="night-pre">{task.summary}</p> : null}
        {task.error ? <p className="night-pre night-error">{task.error}</p> : null}
        {task.guesses.length ? <><b>Guesses to confirm</b><ul>{task.guesses.map((g) => <li key={g}>{g}</li>)}</ul></> : null}
        {task.files ? <p>{task.files} {task.files === 1 ? 'file' : 'files'} changed on <code>{task.branch}</code>. Review, apply or discard it under Background agents in that project.</p> : null}
        {task.dir ? <Btn cls="small" icon="folder" onClick={() => void act('open', { task: task.id })}>Open folder</Btn> : null}
      </div>
    </details>
  );
}

/** What an agent did when asked to make one real page. */
function TestLine({ test, act, signIn }: { readonly test: NightTest; readonly act: Act; readonly signIn: () => void }) {
  return (
    <div className="night-line" data-status={test.status}>
      <span className="night-mark" aria-hidden="true">{test.status === 'running' ? <i className="night-spin" /> : <Icon name={test.status === 'passed' ? 'check' : 'x'} />}</span>
      <span className="night-title"><b>{NIGHT_AGENT[test.provider]}</b> {test.status === 'running' ? 'is making a small page…' : test.text}</span>
      {test.status === 'running' ? null : <small>{ago(test.at)}</small>}
      {test.status === 'passed' ? <Btn cls="small" onClick={() => void act('open', { test: test.provider })}>Open page</Btn> : null}
      {test.signIn ? <Btn cls="small" onClick={signIn}>Sign in</Btn> : null}
    </div>
  );
}

/** Settings › Night Shift: agents work through your ideas while you are away (electron/night-shift.ts). */
export function NightShiftPanel({ ctx }: { readonly ctx: V4Ctx }) {
  const desk = islxDesktop();
  const [loadError, setLoadError] = useState('');
  const [view, setView] = useState<NightView | null>(null);
  const [text, setText] = useState('');
  const [kind, setKind] = useState<NightPin['kind']>('build');
  const [ideas, setIdeas] = useState<readonly NightIdea[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [testingNow, setTestingNow] = useState(false);
  const testingRef = useRef(false);
  const [isGitRepo, setIsGitRepo] = useState(true);

  const fail = (e: unknown) => ctx.toast(errText(e));
  useEffect(() => {
    void desk?.nightShift?.('state').then(setView, e => setLoadError(errText(e)));
    return desk?.onNightShift?.(setView);
  }, []);
  useEffect(() => {
    const repo = ctx.snap.project.repoPath;
    if (!repo || repo === '.') { setIsGitRepo(false); setKind((k) => (k === 'fix' ? 'build' : k)); return; }
    if (!desk?.gitBranches) { setIsGitRepo(true); return; }
    let live = true;
    void desk.gitBranches(repo).then(
      () => { if (live) setIsGitRepo(true); },
      () => { if (live) { setIsGitRepo(false); setKind((k) => (k === 'fix' ? 'build' : k)); } },
    );
    return () => { live = false; };
  }, [ctx.snap.project.repoPath]);

  if (!desk?.nightShift) return <Empty icon="night" title="Night Shift runs in the desktop app">Open SkimpCode to queue tasks and schedule overnight work.</Empty>;
  if (!view) return loadError ? <p role="alert">{loadError} <Btn onClick={() => { setLoadError(''); void desk.nightShift!('state').then(setView, e => setLoadError(errText(e))); }}>Retry</Btn></p> : <p role="status">Loading Night Shift…</p>;

  const act: Act = async (op, payload) => {
    setBusy(true);
    try { setView(await desk.nightShift!(op, payload)); return true; } catch (e) { fail(e); return false; } finally { setBusy(false); }
  };
  const set = (patch: Partial<NightSettings>) => void act('settings', patch);
  const { settings, pins, run, providers, tests } = view;
  const on = run?.status === 'running';
  const testing = testingNow || tests.some((t) => t.status === 'running');
  const trouble = nightTrouble(view);
  const test = () => {
    if (testingRef.current || testing || on) return;
    testingRef.current = true;
    setTestingNow(true);
    setBusy(true);
    void desk.nightShift!('test').then(setView, fail).finally(() => {
      testingRef.current = false;
      setTestingNow(false);
      setBusy(false);
    });
  };
  const signIn = (p: NightProvider) => void desk.agentSignIn?.(ACCOUNT[p]).then((r) => ctx.toast(r.ok ? 'Finish signing in, then test again.' : r.reason ?? 'Could not open the sign-in.'), fail);
  // Turning it on is the moment to learn that an agent cannot work, not the next morning.
  const nightly = () => void act('settings', { nightly: !settings.nightly }).then((ok) => { if (ok && !settings.nightly && !on && !testing && !tests.some((t) => t.status === 'passed')) test(); });
  const add = () => void act('pin', { text, kind }).then((ok) => { if (ok) setText(current => current === text ? '' : current); });

  const notYet = !providers.length ? 'Sign in to Claude Code, Codex or Antigravity first.' : !pins.length && !settings.findIdeas ? 'Add a task below first, or let it find ideas.' : undefined;
  return (
    <div className="night" data-testid="night-shift">
      <div className="night-sky"><Horizon night /></div>
      <ViewHeader title="Night Shift" actions={
        <span className="v4-inline-actions">
          {on ? <Btn disabled={busy} onClick={() => void act('stop')}>Stop</Btn>
            : <Btn cls="primary" icon="play" disabled={busy || testing || !!notYet} title={notYet} onClick={() => void act('start')}>Start now</Btn>}
        </span>
      }>
        {on ? `Working until ${clock(run.endsAt)}` : settings.nightly ? `Every night, ${settings.startAt} to ${settings.wake}` : notYet ? `Off. ${notYet}` : 'Off'}
        {' · '}{providers.length ? listed.format(providers.map((p) => NIGHT_AGENT[p] ?? p)) : 'Install Claude Code, Codex or Antigravity first.'}
      </ViewHeader>
      {trouble ? <p className="night-trouble" role="status"><b>{trouble.title}.</b> {trouble.detail}</p> : null}
          {run ? (
            <div className="night-list">
              {on ? <p className="v4-set-note">Keep SkimpCode open and your Mac plugged in. Stopping keeps completed work.</p> : null}
              <div className="night-list-head">
                <b>{on ? 'This shift' : `Last shift, ${run.id}`}</b>
                <span className="v4-inline-actions">
                  {!on ? <Btn cls="small" onClick={() => void act('open', { task: 'report', report: true })}>Open report</Btn> : null}
                  <Btn cls="small" icon="folder" onClick={() => void act('open')}>{on ? 'Open folder' : 'Open report folder'}</Btn>
                </span>
              </div>
              {run.tasks.length ? run.tasks.map((t) => <Task key={t.id} task={t} act={act} />) : trouble && !view.missed ? null : <p className="v4-set-note">{on ? 'Choosing work…' : nightOutcome(run)}</p>}
              <details className="night-log">
                <summary>Log ({run.events.length})</summary>
                <ol>{[...run.events].reverse().map((e, i) => <li key={`${e.at}-${i}`}><time>{clock(e.at)}</time> {e.task ? <b>{e.task}: </b> : null}{e.agent ? `${NIGHT_AGENT[e.agent]} ` : ''}{e.text}</li>)}</ol>
              </details>
            </div>
          ) : null}

          <section className="night-setup" aria-label="Set up the next shift">
            <div className="night-step">
            <h2>What should be done by morning?</h2>
            {pins.map((p) => (
              <div className="night-line" key={p.id}>
                <span className="night-title">{p.text}</span>
                <small>{p.repo ? `${KIND.fix} in ${p.repo.split('/').pop()}` : KIND[p.kind]}</small>
                <Btn cls="small" onClick={() => void act('unpin', { id: p.id })}>Remove</Btn>
              </div>
            ))}
            <textarea className="v4-input" rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="Task for the next shift" placeholder="For example: add a dark mode to the settings page" />
            <div className="night-list-head">
              <label className="v4-select">
                <select aria-label="Where the task is done" value={kind} onChange={(e) => setKind(e.target.value as NightPin['kind'])}>
                  <option value="build">New folder</option>
                  <option value="fix" disabled={!isGitRepo}>New branch in {ctx.snap.project.name || 'this project'}</option>
                </select>
                <Icon name="down" />
              </label>
              <Btn cls="small primary" icon="plus" disabled={busy || !text.trim()} onClick={add}>Add task</Btn>
            </div>
            {pins.length ? null : <p className="v4-set-note">{settings.findIdeas
              ? 'With no task here, an agent picks something from your unfinished notes and TODO comments.'
              : 'Add a task to start.'}</p>}
            </div>
            <div className="night-step">
              <h2>When</h2>
              <div className="night-when">
                <label className="night-inline">From <input className="v4-input" type="time" aria-label="Start time" value={settings.startAt} onChange={(e) => e.target.value && set({ startAt: e.target.value })} /></label>
                <label className="night-inline">until <input className="v4-input" type="time" aria-label="Wake time" value={settings.wake} onChange={(e) => e.target.value && set({ wake: e.target.value })} /></label>
                <span className="night-inline night-nightly">Every night <Switch on={settings.nightly} label="Every night" onToggle={nightly} /></span>
              </div>
              <p className="v4-set-note">Leave SkimpCode open and your Mac awake and plugged in. If a night is missed, it says so here.</p>
            </div>
            <div className="night-step">
              <div className="night-list-head">
                <h2>Try it first</h2>
                <Btn cls="small" disabled={busy || testing || on || !providers.length} onClick={test}>{testing ? 'Testing…' : tests.length ? 'Test again' : 'Test it now'}</Btn>
              </div>
              <div role="status">{tests.map((t) => <TestLine key={t.provider} test={t} act={act} signIn={() => signIn(t.provider)} />)}</div>
              {tests.length ? null : <p className="v4-set-note">Each agent makes one small page. Takes about a minute.</p>}
            </div>
          </section>

        <details className="night-more" data-testid="night-more">
        <summary>Ideas, limits and checks</summary>
        <div className="night-list">
          <div className="night-list-head">
            <b>Ideas</b>
            <Btn cls="small" icon="search" disabled={busy} onClick={() => { setBusy(true); void desk.nightShift!('ideas').then(setIdeas, fail).finally(() => setBusy(false)); }}>Find ideas</Btn>
          </div>
          <p className="v4-set-note">Things you put off in Claude Code and Codex sessions, open items in notes, TODO comments and GitHub issues you opened. Read on this Mac.</p>
          {ideas && !ideas.length ? <p className="v4-set-note">Found nothing open.</p> : null}
          {ideas?.slice(0, 12).map((i) => (
            <div className="night-line" key={i.id}>
              <span className="night-title">{i.text}</span>
              <small>{i.sources.join(', ')}{i.mentions > 1 ? `, ${i.mentions} times` : ''}</small>
              <Btn cls="small" onClick={() => void act('pin', { idea: i.id }).then((ok) => { if (ok) setIdeas(ideas.filter((x) => x !== i)); })}>Add</Btn>
              <Btn cls="small" onClick={() => void act('skip', { id: i.id }).then((ok) => { if (ok) setIdeas(ideas.filter((x) => x !== i)); })}>Never</Btn>
            </div>
          ))}
        </div>
        <div className="night-options">
          <Row label="Pick ideas when there is room" desc="An agent chooses from your ideas after your own tasks. The snippets it chooses from are sent to it, with keys, passwords and email addresses removed.">
            <Switch on={settings.findIdeas} label="Pick ideas when there is room" onToggle={() => set({ findIdeas: !settings.findIdeas })} />
          </Row>
          <Row label="Tidy up afterwards" desc="When the night ends, removes finished worktrees of the open project and moves old build folders to the Trash, without asking. Anything unmerged, changed, in use or holding private files such as .env stays.">
            <Switch on={settings.tidy} label="Tidy up afterwards" onToggle={() => set({ tidy: !settings.tidy })} />
          </Row>
          <Row label="Tasks per night">
            <input className="v4-input night-number" type="number" min={1} max={12} aria-label="Tasks per night" value={settings.maxTasks} onChange={(e) => set({ maxTasks: e.target.valueAsNumber })} />
          </Row>
          <Row label="Keep for the morning" desc="Codex and Antigravity stop when this much of their plan is left. SkimpCode cannot read Claude Code’s usage, so that one works until its limit.">
            <span className="night-inline"><input className="v4-input night-number" type="number" min={0} max={90} step={5} aria-label="Percent of the plan to keep" value={settings.reservePercent} onChange={(e) => set({ reservePercent: e.target.valueAsNumber })} /> %</span>
          </Row>
          <Row label="Notes folders" desc={settings.notesDirs.length ? settings.notesDirs.map((d) => <span className="night-dir" key={d}>{d} <button type="button" className="btn small" onClick={() => set({ notesDirs: settings.notesDirs.filter((x) => x !== d) })}>Remove</button></span>) : 'Also look for ideas in Markdown notes, such as an Obsidian vault.'}>
            <Btn cls="small" icon="folder" onClick={() => void desk.pickFolder().then((d) => { if (d) set({ notesDirs: [...settings.notesDirs, d] }); }, fail)}>Add folder</Btn>
          </Row>
        </div>
        </details>
      <p className="v4-set-note">Agents can use the internet and write inside their task folder. Changes to a project wait on their own branch for you to review.</p>
    </div>
  );
}
