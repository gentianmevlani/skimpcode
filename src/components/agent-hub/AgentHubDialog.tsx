import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentHubBridge, HubProject, HubReceipt, HubReceiptSummary, HubResources, HubRun, HubUndoPlan } from '../../../shared/agent-hub';
import { HUB_AGENT_LIMIT_MINUTES, hubAgentRunnable, hubReceiptCanApply, hubTimeLimited } from '../../../shared/agent-hub';
import type { ProjectBaseline, RuntimeStatus } from '../../../agent-hub/contracts';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { AgentPicker } from './AgentPicker';
import { ReceiptViewer } from './ReceiptViewer';
import './agent-hub.css';

const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export function AgentHubDialog({ bridge, onClose, initialRoot = '', embedded = false, actions = null }: {
  readonly bridge: AgentHubBridge;
  readonly onClose: () => void;
  readonly initialRoot?: string;
  /** Rendered as the Agent Workspace's Tasks room: no overlay or focus trap, and the workspace's controls replace the close button. */
  readonly embedded?: boolean;
  readonly actions?: ReactNode;
}) {
  const [source, setSource] = useState(initialRoot);
  const [projects, setProjects] = useState<ProjectBaseline[]>([]);
  const [project, setProject] = useState<HubProject | null>(null);
  const [agents, setAgents] = useState<RuntimeStatus[]>([]);
  const [agentId, setAgentId] = useState('');
  const [objective, setObjective] = useState('');
  const [cap, setCap] = useState('1');
  const [page, setPage] = useState('');
  const [contains, setContains] = useState('');
  const [receipts, setReceipts] = useState<HubReceiptSummary[]>([]);
  const [detail, setDetail] = useState<HubReceipt | null>(null);
  const [run, setRun] = useState<HubRun | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const generation = useRef(0);
  const receiptGeneration = useRef(0);
  const dialog = useDialogFocus(!embedded, () => { if (!busy) onClose(); });
  const running = run?.state === 'running';
  const [runs, setRuns] = useState<HubRun[]>([]);
  const [resources, setResources] = useState<HubResources | null>(null);
  const [after, setAfter] = useState('');
  const [continueFrom, setContinueFrom] = useState<HubReceiptSummary | null>(null);
  const [undo, setUndo] = useState<HubUndoPlan | null>(null);
  const form = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    live.current = true;
    let disposed = false;
    void Promise.all([bridge.projects(), bridge.agents(), bridge.runs()]).then(async ([saved, statuses, runs]) => {
      if (disposed) return;
      setProjects(saved); setAgents(statuses);
      setAgentId(statuses.find(hubAgentRunnable)?.id ?? '');
      const ongoing = runs.find(task => task.state === 'running');
      const selected = saved.find(p => p.id === ongoing?.projectId) ?? saved.find(p => p.root === initialRoot);
      if (selected) {
        const [opened, history] = await Promise.all([bridge.open(selected.id), bridge.receipts(selected.id)]);
        if (disposed) return;
        setProject(opened); setReceipts(history); setRun(ongoing ?? null);
      } else if (initialRoot) {
        // The repository open in the app is where the owner means to work: read it in place instead of asking for an import.
        const opened = await bridge.import(initialRoot);
        const [refreshed, history] = await Promise.all([bridge.projects(), bridge.receipts(opened.baseline.id)]);
        if (disposed) return;
        setProjects(refreshed); setProject(opened); setReceipts(history);
      }
    }).catch(err => { if (!disposed) setError(message(err)); }).finally(() => { if (!disposed) setBusy(false); });
    return () => { disposed = true; live.current = false; generation.current++; receiptGeneration.current++; };
  }, [bridge, initialRoot]);

  useEffect(() => {
    if (!run || run.state === 'completed' || run.state === 'failed') return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await bridge.status(run.taskId);
        if (disposed) return;
        setRun(next);
        if (next.state === 'completed') {
          const current = ++receiptGeneration.current;
          const [history, receipt] = await Promise.all([bridge.receipts(next.projectId), bridge.receipt(next.projectId, next.taskId)]);
          if (!disposed && current === receiptGeneration.current) { setReceipts(history); setDetail(receipt); }
        } else if (next.state === 'failed') setError(next.error ?? next.phase);
        else timer = setTimeout(() => void poll(), 1000);
      } catch (err) { if (!disposed) { setError(message(err)); timer = setTimeout(() => void poll(), 3000); } }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [bridge, run?.taskId]);

  useEffect(() => {
    let disposed = false;
    const tick = async () => {
      try { const [all, usage] = await Promise.all([bridge.runs(), bridge.resources()]); if (!disposed) { setRuns(all); setResources(usage); } } catch { /* the next tick tries again */ }
    };
    void tick();
    const timer = setInterval(() => void tick(), 2000);
    return () => { disposed = true; clearInterval(timer); };
  }, [bridge]);

  // Any mission of this project that ends, selected or not, has something new to show in its history.
  const ended = runs.filter(r => r.projectId === project?.baseline.id && (r.state === 'completed' || r.state === 'failed')).map(r => r.taskId).join();
  useEffect(() => {
    if (!project || !ended) return;
    let disposed = false;
    bridge.receipts(project.baseline.id).then(history => { if (!disposed) setReceipts(history); }, err => { if (!disposed) setError(message(err)); });
    return () => { disposed = true; };
  }, [bridge, project?.baseline.id, ended]);

  // Ask Git, now, whether an applied change can still be reversed.
  const applied = detail?.integrity.ok && detail.receipt.lifecycle.some(e => e.type === 'merged') && !detail.receipt.lifecycle.some(e => e.type === 'undone') ? detail.receipt.body : null;
  useEffect(() => {
    setUndo(null);
    if (!applied) return;
    let disposed = false;
    bridge.undoPlan(applied.project.id, applied.task.id).then(plan => { if (!disposed) setUndo(plan); }, err => { if (!disposed) setError(message(err)); });
    return () => { disposed = true; };
  }, [bridge, applied?.task.id]);

  const mission = async (act: () => Promise<unknown>) => {
    setError(null);
    try { await act(); const all = await bridge.runs(); if (live.current) setRuns(all); if (project) { const history = await bridge.receipts(project.baseline.id); if (live.current) setReceipts(history); } }
    catch (err) { if (live.current) setError(message(err)); }
  };
  const handOff = (receipt: HubReceiptSummary) => {
    setContinueFrom(receipt); setAfter('');
    setObjective(`Finish this: ${receipt.objective}`);
    form.current?.focus();
  };

  const choose = async (load: () => Promise<HubProject>) => {
    if (busy) return;
    const current = ++generation.current; receiptGeneration.current++;
    setBusy(true); setError(null); setDetail(null); setReceipts([]); setProject(null); setRun(null);
    try {
      const opened = await load();
      const [saved, history] = await Promise.all([bridge.projects(), bridge.receipts(opened.baseline.id)]);
      if (live.current && current === generation.current) { setProject(opened); setProjects(saved); setReceipts(history); setObjective(''); setPage(''); setContains(''); setAfter(''); setContinueFrom(null); }
    } catch (err) { if (live.current && current === generation.current) setError(message(err)); }
    finally { if (live.current && current === generation.current) setBusy(false); }
  };

  const start = async () => {
    if (!project || busy) return;
    receiptGeneration.current++;
    setBusy(true); setError(null); setDetail(null);
    try {
      const next = await bridge.start({ projectId: project.baseline.id, objective, agentId, maxUsd: hubTimeLimited(agentId) ? null : Number(cap),
        ...(after ? { after } : {}), ...(continueFrom ? { continueFrom: continueFrom.taskId } : {}),
        ...(page.trim() ? { acceptancePage: page.trim(), ...(contains.trim() ? { acceptanceText: contains.trim() } : {}) } : {}) });
      if (live.current) { setRun(next); setRuns(await bridge.runs()); setAfter(''); setContinueFrom(null); }
    } catch (err) { if (live.current) setError(message(err)); }
    finally { if (live.current) setBusy(false); }
  };

  const openReceipt = async (taskId: string) => {
    if (!project) return;
    const current = ++receiptGeneration.current;
    setError(null); setDetail(null);
    try { const receipt = await bridge.receipt(project.baseline.id, taskId); if (live.current && current === receiptGeneration.current) setDetail(receipt); }
    catch (err) { if (live.current && current === receiptGeneration.current) setError(message(err)); }
  };

  const refreshAgents = async () => {
    setBusy(true); setError(null);
    try { const statuses = await bridge.agents(); if (live.current) { setAgents(statuses); setAgentId(statuses.find(agent => agent.id === agentId && hubAgentRunnable(agent))?.id ?? statuses.find(hubAgentRunnable)?.id ?? ''); } }
    catch (err) { if (live.current) setError(message(err)); }
    finally { if (live.current) setBusy(false); }
  };
  const ready = agents.find(agent => agent.id === agentId && hubAgentRunnable(agent));
  const timeLimited = hubTimeLimited(agentId);
  const validCap = timeLimited || (Number.isFinite(Number(cap)) && Number(cap) >= 0.01 && Number(cap) <= 1000);
  const dependencies = runs.filter(r => r.projectId === project?.baseline.id && r.state !== 'failed' && !r.answerOnly);

  return (
    <div className={embedded ? 'ah-room' : 'ah-overlay'}>
      {embedded ? null : <div className="ah-backdrop" aria-hidden="true" onClick={() => { if (!busy) onClose(); }} />}
      <div ref={dialog} className="ah-dialog" role={embedded ? 'region' : 'dialog'} aria-modal={embedded ? undefined : true} aria-labelledby="agent-hub-title" aria-busy={busy} tabIndex={-1}>
        <header className="ah-header"><div><span className="ah-eyebrow">Mission Control</span><h2 id="agent-hub-title">Tasks</h2><p>Bring your repository. Choose your agent. Keep the evidence.</p></div>{embedded ? actions : <button className="ah-close" type="button" aria-label="Close coding tasks" disabled={busy} onClick={onClose}>×</button>}</header>
        {error ? <p className="ah-error" role="alert">{error}</p> : null}
        <div className="ah-columns">
          <aside className="ah-projects" aria-label="Imported repositories">
            <h3>Repositories</h3>
            {!projects.length ? <p className="ah-hint">Import a Git repository to get started.</p> : projects.map(saved => <button key={saved.id} type="button" data-project-id={saved.id} aria-pressed={project?.baseline.id === saved.id} disabled={busy} onClick={() => void choose(() => bridge.open(saved.id))}><strong>{saved.name}</strong><small>{saved.git.branch ?? 'Detached HEAD'}</small></button>)}
            <form onSubmit={event => { event.preventDefault(); if (source.trim()) void choose(() => bridge.import(source.trim())); }}>
              <label htmlFor="agent-hub-source">Folder or Git address</label>
              <input id="agent-hub-source" data-dialog-initial value={source} disabled={busy} placeholder="/path/to/repo or owner/repo" onChange={event => setSource(event.target.value)} />
              <div className="ah-row"><button type="button" disabled={busy} onClick={async () => { try { const folder = await bridge.pickFolder(); if (folder && live.current) setSource(folder); } catch (err) { if (live.current) setError(message(err)); } }}>Choose folder</button><button className="ah-primary" type="submit" disabled={busy || !source.trim()}>Import</button></div>
            </form>
            <p className="ah-hint">Local folders are read in place. Remote repositories are cloned with history. Tasks use a separate worktree.</p>
          </aside>
          <main className="ah-content">
            {busy ? <p role="status">Working…</p> : null}
            {project ? <section className="ah-project" data-current-root={project.baseline.root}>
              <div className="ah-row"><h3>{project.baseline.name}</h3><span className="ah-badge">{project.baseline.app?.framework ?? 'Git repository'}</span></div>
              <p className="ah-hint ah-path">{project.baseline.root}</p>
              <p>{project.baseline.git.branch ?? 'Detached HEAD'} · {project.baseline.git.commitCount} commits · {project.baseline.git.dirtyFiles.length} uncommitted files</p>
              <p className="ah-hint">Tasks start from the current committed revision. Uncommitted edits stay in your checkout.</p>
              <div className="ah-routes" aria-label="Detected routes">{project.model.routes.filter(route => route.value.kind !== 'layout').slice(0, 16).map(route => <code key={route.value.file}>{route.value.path}</code>)}</div>
            </section> : <section className="ah-welcome"><h3>One task, with a record.</h3><p>Import or reopen a repository, describe a small change, and review the resulting patch and verification receipt.</p></section>}
            <AgentPicker agents={agents} selected={agentId} disabled={busy} onSelect={setAgentId} onRefresh={() => void refreshAgents()} />
            {project ? <form className="ah-task" onSubmit={event => { event.preventDefault(); if (ready && objective.trim() && validCap) void start(); }}>
              <label htmlFor="agent-hub-objective">What should the agent change?</label>
              <textarea ref={form} id="agent-hub-objective" value={objective} disabled={busy} placeholder="Add an About page with our opening hours…" rows={3} onChange={event => setObjective(event.target.value)} />
              <div className="ah-acceptance"><div className="ah-field"><label htmlFor="agent-hub-page">Acceptance page (optional)</label><input id="agent-hub-page" value={page} disabled={busy} placeholder="/about" onChange={event => setPage(event.target.value)} /></div><div className="ah-field"><label htmlFor="agent-hub-contains">Expected page text (optional)</label><input id="agent-hub-contains" value={contains} disabled={busy || !page.trim()} placeholder="Open Tuesday to Saturday" onChange={event => setContains(event.target.value)} /></div></div>
              {continueFrom ? <p className="ah-notice">Continues “{continueFrom.objective}”. Its patch and findings are carried over; the other agent’s session, transcript and memory are not. <button className="ah-link" type="button" onClick={() => setContinueFrom(null)}>Start fresh instead</button></p>
                : dependencies.length ? <div className="ah-field"><label htmlFor="agent-hub-after">Start after (optional)</label><select id="agent-hub-after" value={after} disabled={busy} onChange={event => setAfter(event.target.value)}><option value="">Now</option>{dependencies.map(r => <option key={r.taskId} value={r.taskId}>{r.objective.slice(0, 80)} is applied</option>)}</select></div> : null}
              <div className="ah-row ah-run-controls">{timeLimited ? null : <div className="ah-field"><label htmlFor="agent-hub-cap">Task cap (USD)</label><input id="agent-hub-cap" type="number" min="0.01" max="1000" step="any" value={cap} disabled={busy} onChange={event => setCap(event.target.value)} /></div>}<button className="ah-primary" type="submit" disabled={busy || !ready || !objective.trim() || !validCap}>Run task</button></div>
              <p className="ah-hint">Uses your agent’s own login. One attempt, up to {HUB_AGENT_LIMIT_MINUTES} minutes of agent execution. {timeLimited ? 'Your provider account’s usage and billing apply. ' : ''}With no acceptance page, the receipt records limited verification.</p>
            </form> : null}
            {runs.length ? <section className="ah-missions" aria-label="Missions"><div className="ah-row"><h3>Missions</h3>{resources ? <small className="ah-hint">{resources.running} of {resources.limit} running · {resources.queued} queued · load {resources.load1.toFixed(1)} on {resources.cpus} cores · {(resources.freeBytes / 1e9).toFixed(1)} GB free</small> : null}</div>
              <ul>{runs.map(r => <li key={r.taskId} data-state={r.stalled ? 'stalled' : r.state}>
                <button className="ah-link" type="button" onClick={() => { setRun(r); setDetail(null); if (r.state === 'completed' && r.projectId === project?.baseline.id) void openReceipt(r.taskId); }}>{r.objective}</button>
                <small>{r.agentId} · {r.stalled ? 'No activity for over 3 minutes' : r.state === 'running' ? r.phase : r.state === 'failed' ? r.error ?? r.phase : r.phase}</small>
                <span>{r.state === 'ready' ? <button type="button" onClick={() => void mission(() => bridge.launch(r.taskId))}>Start…</button> : null}
                  {r.state === 'running' || r.state === 'queued' ? <button type="button" onClick={() => void mission(() => bridge.cancel(r.taskId))}>Cancel</button> : <button type="button" onClick={() => void mission(() => bridge.dismiss(r.taskId))}>Dismiss</button>}</span>
              </li>)}</ul></section> : null}
            {run ? <section className="ah-progress" aria-label="Task progress"><div className="ah-row"><strong role="status">{run.phase}</strong>{running ? <button type="button" onClick={() => { void bridge.cancel(run.taskId).then(cancelled => { if (!cancelled && live.current) setError('The task has already stopped.'); }).catch(err => { if (live.current) setError(message(err)); }); }}>Cancel task</button> : null}</div>{running ? <p className="ah-hint">You can switch areas while the task runs; it continues while Jargonaut stays open.</p> : null}<details><summary>Run activity ({run.events.length})</summary><pre>{run.events.join('\n')}</pre></details></section> : null}
            {project ? <section className="ah-history"><h3>Receipts</h3>{!receipts.length ? <p className="ah-hint">No receipts yet.</p> : receipts.map(receipt => <div className="ah-entry" key={receipt.taskId}><button type="button" disabled={busy || receipt.verdict === 'missing'} onClick={() => { if (receipt.verdict !== 'interrupted') void openReceipt(receipt.taskId); }}><span>{receipt.objective}</span><small>{receipt.verdict === 'interrupted' ? 'Stopped before its result was checked. Nothing reached your checkout.' : receipt.verdict === 'missing' ? 'The Vault journal records this receipt, but the file is gone.' : receipt.integrityOk ? `${receipt.verdict}${receipt.outcome && receipt.outcome !== 'pending-review' ? ` · ${receipt.outcome === 'accepted' ? 'applied' : receipt.outcome}` : ''}` : 'Integrity failed'} · {receipt.costUsd === null ? 'Cost unknown' : `$${receipt.costUsd.toFixed(2)}`}</small></button>
              {receipt.verdict === 'interrupted' || (receipt.integrityOk && receipt.outcome === 'pending-review' && (receipt.files ?? 0) > 0) ? <button className="ah-link" type="button" disabled={busy} onClick={() => handOff(receipt)}>Hand to another agent</button> : null}
              {receipt.verdict === 'interrupted' ? <button className="ah-link" type="button" disabled={busy} onClick={() => void mission(() => bridge.reject!(project.baseline.id, receipt.taskId))}>Discard its worktree…</button> : null}</div>)}</section> : null}
            {detail ? <ReceiptViewer detail={detail} /> : null}
            {detail && project && detail.integrity.ok && bridge.accept && bridge.reject ? <div className="ah-review">
              {hubReceiptCanApply(detail) ? <button className="ah-primary" type="button" disabled={busy} onClick={async () => {
                try { const outcome = await bridge.accept!(project.baseline.id, detail.receipt.body.task.id); setError(outcome.ok ? null : outcome.detail); if (outcome.ok) await openReceipt(detail.receipt.body.task.id); setReceipts(await bridge.receipts(project.baseline.id)); }
                catch (err) { setError(message(err)); } }}>Apply change to checkout…</button> : null}
              {detail.receipt.lifecycle.some(e => ['merged', 'rejected', 'discarded', 'undone'].includes(e.type)) ? null : <button type="button" disabled={busy} onClick={async () => {
                try { await bridge.reject!(project.baseline.id, detail.receipt.body.task.id); setDetail(null); setReceipts(await bridge.receipts(project.baseline.id)); }
                catch (err) { setError(message(err)); } }}>{detail.receipt.body.verdict.status === 'answered' ? 'Remove task worktree…' : 'Discard change…'}</button>}
              {applied && undo ? <><button type="button" disabled={busy || !undo.possible} onClick={async () => {
                try { const outcome = await bridge.undo(project.baseline.id, detail.receipt.body.task.id); setError(outcome.ok ? null : outcome.detail); await openReceipt(detail.receipt.body.task.id); setReceipts(await bridge.receipts(project.baseline.id)); }
                catch (err) { setError(message(err)); } }}>Undo applied change…</button><p className="ah-hint">{undo.reason}</p></> : null}
            </div> : null}
          </main>
        </div>
      </div>
    </div>
  );
}
