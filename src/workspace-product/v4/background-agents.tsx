import { useEffect, useState } from 'react';
import type { AgentCheck, ProjectChecks } from '../../../electron/agent-checks';
import { errText } from './model';
import { DiffView } from './turn-timeline';

type Provider = 'claude' | 'codex';
interface Agent {
  readonly id: string; readonly branch: string; readonly prompt: string; readonly provider: Provider;
  readonly status: 'running' | 'stopping' | 'done' | 'failed' | 'stopped'; readonly startedAt: string; readonly endedAt?: string;
  readonly summary?: string; readonly error?: string; readonly activity: readonly string[]; readonly files?: number;
  readonly check?: AgentCheck;
}
type Op = 'list' | 'start' | 'fix-ci' | 'watch-ci' | 'diff' | 'stop' | 'allow-checks' | 'check' | 'apply' | 'pr' | 'discard';
type Bridge = {
  agents?: (op: Op, payload?: Record<string, unknown>) => Promise<any>;
  onAgentsChanged?: (fn: (a: Agent) => void) => () => void;
};
const bridge = () => (window as unknown as { islx?: Bridge }).islx;
const NAMES = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', skimmer: 'Agent SKIM1.0' } as const;
/** A git patch for DiffView: each file's header becomes one line with its path; mode/index/---/+++ lines go. */
export const readablePatch = (patch: string) => patch.split('\n').flatMap((l) => {
  const file = /^diff --git a\/.+ b\/(.+)$/.exec(l);
  if (file) return [` ${file[1]}`];
  return /^(index |--- |\+\+\+ |new file mode|deleted file mode|old mode|new mode|similarity index|rename (from|to) )/.test(l) ? [] : [l];
}).join('\n');
const STATE: Record<Agent['status'], string> = { running: 'Working', stopping: 'Stopping…', done: 'Finished', failed: 'Failed', stopped: 'Stopped' };
const VERDICT: Record<AgentCheck['verdict'], string> = { running: '', pass: ' · checks pass', fail: ' · checks fail', inconclusive: ' · checks unclear', blocked: ' · not checked' };
const SAYS: Record<AgentCheck['checks'][number]['status'], string> = {
  passed: 'passes', fixed: 'failed before, passes now', broken: 'fails', 'already-broken': 'failed before too', 'too-slow': 'ran out of time', unstable: 'fails now and then', 'passed-as-edited': 'passes only as edited', 'not-run': 'did not run',
};

const checking = (a: Agent) => a.check?.verdict === 'running';
/** What an agent, or the check of its work, is doing. */
const nowDoing = (a: Agent) => (checking(a) ? a.check!.reason : a.status === 'running' ? a.activity[a.activity.length - 1] : undefined);

/** What the project's own checks said about an agent's work. */
function WorkCheck({ check }: { readonly check: AgentCheck }) {
  return (
    <div className={`eng-bga-check ${check.verdict}`}>
      <div>{check.reason}</div>
      {check.checks.length ? (
        <ul>
          {check.checks.map((c) => {
            const line = <><code>{c.command}</code> {SAYS[c.status]}</>;
            return <li key={c.command} className={c.status}>{c.output ? <details><summary>{line}</summary><pre>{c.output}</pre></details> : line}</li>;
          })}
        </ul>
      ) : null}
    </div>
  );
}

/** Agents that work on a task in their own worktree and branch while you keep working. */
export function BackgroundAgents() {
  const [agents, setAgents] = useState<readonly Agent[]>([]);
  const [providers, setProviders] = useState<readonly Provider[] | null>(null);
  const [checks, setChecks] = useState<ProjectChecks | null>(null);
  /** Failed runs on GitHub, for someone with Agent SKIM1.0. */
  const [ci, setCi] = useState<{ readonly watched: boolean } | null>(null);
  const [provider, setProvider] = useState<Provider>('claude');
  const [prompt, setPrompt] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const refresh = () => void bridge()?.agents?.('list').then((r: { agents: Agent[]; providers: Provider[]; checks: ProjectChecks; ci?: { watched: boolean } }) => {
    setAgents(r.agents);
    setProviders(r.providers);
    setChecks(r.checks);
    setCi(r.ci ?? null);
    if (r.providers.length && !r.providers.includes(provider)) setProvider(r.providers[0]!);
  }, (e: unknown) => setNote(errText(e)));
  useEffect(refresh, []);
  useEffect(() => bridge()?.onAgentsChanged?.((a) => setAgents((list) => list.some((x) => x.id === a.id) ? list.map((x) => (x.id === a.id ? a : x)) : [a, ...list])), []);

  const act = async (op: Op, payload?: Record<string, unknown>, done?: (r: any) => string | null) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await bridge()!.agents!(op, payload);
      setNote(done?.(r) ?? null);
      return r;
    } catch (e) { setNote(errText(e)); return undefined; }
    finally { setBusy(false); refresh(); }
  };

  const toggle = (id: string) => { setDiff(null); setOpen(open === id ? null : id); };
  // The open agent's changes, read again when it finishes or stops.
  const openStatus = agents.find((a) => a.id === open)?.status;
  useEffect(() => {
    if (!open || !openStatus) return;
    let live = true;
    void bridge()!.agents!('diff', { id: open }).then(
      (d: string) => live && setDiff(d),
      (e: unknown) => live && setDiff(`Could not read the changes: ${errText(e)}`),
    );
    return () => { live = false; };
  }, [open, openStatus]);

  if (!bridge()?.agents) return <div className="eng-side-empty">Background agents need the desktop app.</div>;
  const none = providers?.length === 0;
  if (none && !ci) return <div className="eng-side-empty">Install Claude Code or Codex to run background agents.</div>;

  return (
    <div className="eng-bga" data-testid="background-agents">
      {none ? null : <div className="eng-git-box">
        <textarea
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          placeholder="Give an agent a task to do on its own branch…"
          aria-label="Background agent task"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && prompt.trim() && !busy) {
              void act('start', { prompt, provider }).then((r) => { if (r) setPrompt(''); });
            }
          }}
        />
        <div className="eng-git-box-foot">
          {providers && providers.length > 1 ? (
            <select value={provider} onChange={(e) => setProvider(e.target.value as Provider)} aria-label="Agent">
              {providers.map((p) => <option key={p} value={p}>{NAMES[p]}</option>)}
            </select>
          ) : <span className="dim">{providers?.[0] ? NAMES[providers[0]] : ''}</span>}
          <button
            type="button"
            className="btn tiny"
            disabled={!prompt.trim() || busy}
            onClick={() => void act('start', { prompt, provider }).then((r) => { if (r) setPrompt(''); })}
          >
            Start agent
          </button>
        </div>
        <div className="eng-sem-meta">Starts from your last commit; uncommitted changes aren't included. {provider === 'claude' ? 'Claude Code can edit files but not run commands here.' : 'Codex can run commands inside its own folder.'}</div>
        {checks?.commands.length ? (
          <label className="eng-bga-allow">
            <input type="checkbox" checked={checks.allowed} disabled={busy} onChange={(e) => void act('allow-checks', { on: e.target.checked })} />
            <span>Check finished work with {new Intl.ListFormat('en').format(checks.commands)}</span>
          </label>
        ) : checks?.problem ? <div className="eng-sem-meta">{checks.problem}</div> : null}
      </div>}
      {ci ? (
        <div className="eng-git-box" data-testid="failed-ci">
          <div className="eng-git-box-foot">
            <span className="dim">Agent SKIM1.0</span>
            <button type="button" className="btn tiny" disabled={busy} onClick={() => void act('fix-ci', undefined, (said) => said)}>Fix failed CI</button>
          </div>
          <div className="eng-sem-meta">Reads the last failed run on GitHub and fixes it on its own branch, starting from the commit that failed. You open the pull request.</div>
          <label className="eng-bga-allow">
            <input type="checkbox" checked={ci.watched} disabled={busy} onChange={(e) => void act('watch-ci', { on: e.target.checked })} />
            <span>Do this by itself while SkimpCode is open. It uses your Codex or Claude Code subscription.</span>
          </label>
        </div>
      ) : null}
      {note ? <div className="eng-side-empty">{note}</div> : null}
      {!agents.length ? <div className="eng-side-empty">No background agents yet.</div> : null}
      {agents.map((a) => (
        <div key={a.id} className={`eng-bga-item ${a.status}`}>
          <button type="button" className="eng-bga-head" aria-expanded={open === a.id} onClick={() => toggle(a.id)}>
            <span className={`eng-bga-dot ${checking(a) ? 'running' : a.check?.verdict === 'fail' ? 'failed' : a.status}`} aria-hidden="true" />
            <span className="stretch">{a.prompt.split('\n')[0]}</span>
            <span className="dim">{checking(a) ? 'Checking' : STATE[a.status]}{a.files ? ` · ${a.files} file${a.files === 1 ? '' : 's'}` : ''}{a.check ? VERDICT[a.check.verdict] : ''}</span>
          </button>
          {nowDoing(a) ? <div className="eng-bga-now dim">{nowDoing(a)}</div> : null}
          {open === a.id ? (
            <div className="eng-bga-body">
              <div className="dim">{NAMES[a.provider]} · {a.branch}</div>
              {a.error ? <div className="eng-bga-error">{a.error}</div> : null}
              {a.summary ? <div className="eng-bga-summary">{a.summary}</div> : null}
              {a.check && !checking(a) ? <WorkCheck check={a.check} /> : null}
              {a.status === 'running' ? <ul className="eng-bga-log">{a.activity.map((x, i) => <li key={i}>{x}</li>)}</ul> : null}
              {diff === null ? <div className="dim">Loading changes…</div> : diff.trim() ? <DiffView diff={readablePatch(diff)} /> : <div className="dim">No changes yet.</div>}
              <div className="eng-sem-build">
                {a.status === 'running' || a.status === 'stopping' ? (
                  <button type="button" className="btn tiny" disabled={busy || a.status === 'stopping'} onClick={() => void act('stop', { id: a.id })}>{a.status === 'stopping' ? 'Stopping…' : 'Stop'}</button>
                ) : (
                  <>
                    {checking(a)
                      ? <button type="button" className="btn tiny" disabled={busy} onClick={() => void act('stop', { id: a.id })}>Stop checking</button>
                      : <button type="button" className="btn tiny" disabled={busy || !a.files} onClick={() => void act('check', { id: a.id })}>{a.check ? 'Check again' : 'Check work'}</button>}
                    <button type="button" className="btn tiny" disabled={busy || !a.files} onClick={() => void act('apply', { id: a.id }, (ok) => (ok ? 'Changes applied to your project (staged).' : null))}>Apply to project</button>
                    <button type="button" className="btn tiny" disabled={busy || !a.files} onClick={() => void act('pr', { id: a.id }, (url) => (url ? `Pull request opened: ${url}` : null))}>Open pull request</button>
                  </>
                )}
                <button type="button" className="btn tiny" disabled={busy} onClick={() => void act('discard', { id: a.id }, (ok) => { if (ok) setOpen(null); return null; })}>Discard</button>
              </div>
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}
