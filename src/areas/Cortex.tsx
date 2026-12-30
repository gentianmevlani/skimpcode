import { useState } from 'react';
import type { Recommendation } from '../../shared/engine';
import type { Nav, PageId } from '../App';
import { act, ago, bytes, Empty, ErrorLine, PageHead, Path, Plate, useEngine, Verdict } from '../ui';
import { GettingStarted } from './GettingStarted';
import { ChartCard, Columns, Donut, HBars, Kpi, Meter, perDay, tally } from '../charts';

export interface Worktree { path: string; repository: string; branch: string | null; head: string | null; primary: boolean; locked: boolean; prunable: boolean; lastActivity: string | null }
export interface Session { provider: 'claude' | 'codex'; sessionID: string; cwd: string | null; branch: string | null; transcript: string | null; lastActivity: string; status: 'active' | 'recent' | 'idle'; source: string }
export interface Inventory {
  scannedAt: string; roots: string[]; volume: { totalBytes: number; availableBytes: number } | null;
  repositories: { path: string; worktrees: Worktree[] }[];
  storage: { name: string; path: string; allocatedBytes: number; partial: boolean; measuredAt: string; regeneration: string }[];
  processes: { pid: number; name: string; cwd: string | null }[];
  sessions: Session[];
  stats: { directoriesRead: number; directoriesReused: number; worktreeListsReused: number; storageReused: number; sessionMetadataReused: number; truncated: boolean; durationMs: number; notes: string[] };
}

const GLYPH: Record<string, string> = {
  unreadableJournal: '⊘', interruptedOperation: '◑', agentConflict: '⇄', recoveryAvailable: '⟲',
  abandonedWorktree: '◌', prunableWorktree: '◌', reclaimableStorage: '▤', recurringWorkflow: '↻',
  uncommittedWork: '✎', unpushedCommits: '↑', divergedBranch: '⑂', noRemote: '⌀', largeProject: '▥',
};
const KIND_LABEL: Record<string, string> = {
  unreadableJournal: 'Unreadable journal', interruptedOperation: 'Interrupted', agentConflict: 'Agent conflict', recoveryAvailable: 'Recovery',
  abandonedWorktree: 'Abandoned worktree', prunableWorktree: 'Prunable worktree', reclaimableStorage: 'Reclaimable', recurringWorkflow: 'Recurring',
  uncommittedWork: 'Uncommitted work', unpushedCommits: 'Not pushed', divergedBranch: 'Diverged', noRemote: 'No remote', largeProject: 'Large project',
};
const AREA_PAGE: Record<string, [PageId, string]> = {
  cortex: ['inventory', 'Cortex'], missionControl: ['sessions', 'Mission Control'], abilityForge: ['forge', 'Ability Forge'],
  shadowMode: ['shadow', 'Shadow Mode'], systemCare: ['care', 'System Care'], vault: ['vault', 'Vault'],
};

export function useRefresh(onDone: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = async () => {
    setBusy(true); setError(null);
    const result = await act('awareness.refresh');
    if (!result.ok) setError(result.error ?? 'Refresh failed.');
    setBusy(false); onDone();
  };
  return { busy, error, refresh };
}

export function Briefing({ nav }: { nav: Nav }) {
  const briefing = useEngine<{ items: Recommendation[]; problems: string[]; observedAt: string | null }>('briefing');
  const observed = useEngine<Inventory | null>('awareness.latest');
  const { busy, error, refresh } = useRefresh(() => { void briefing.reload(); void observed.reload(); });
  const items = briefing.data?.items ?? [];
  const inv = observed.data;
  const sessionDays = perDay(inv?.sessions.map(s => s.lastActivity) ?? [], 14);
  const worktreeCount = inv?.repositories.reduce((n, r) => n + r.worktrees.length, 0) ?? 0;
  return (
    <div className="page">
      <PageHead title="Today" lede={briefing.data?.observedAt
        ? <>From what Jargonaut observed {ago(briefing.data.observedAt)}. Every item names its evidence; nothing here acts on its own.</>
        : 'Observe your approved folders, agent sessions and caches to build the first briefing.'}>
        <button className="btn btn--primary" disabled={busy} onClick={() => void refresh()}>{busy ? 'Observing…' : 'Refresh observations'}</button>
      </PageHead>
      <ErrorLine error={error ?? briefing.error} />
      {briefing.data?.problems.map(p => <p key={p} className="notice">{p}</p>)}
      <GettingStarted nav={nav} observed={!!inv} />
      <div className="kpis">
        <Kpi value={items.length} label="Needs attention" hint={items.length ? 'Each item names its evidence' : 'Nothing flagged'} />
        <Kpi value={inv ? inv.sessions.filter(s => s.status === 'active').length : '—'} label="Active agent sessions" spark={sessionDays.map(d => d.value)} />
        <Kpi value={inv ? worktreeCount : '—'} label="Worktrees observed" hint={inv ? `${inv.repositories.length} repositories` : undefined} />
        <Kpi value={inv?.volume ? bytes(inv.volume.availableBytes) : '—'} label="Free on home volume" />
      </div>
      <div className="grid grid--3">
        <ChartCard title="Disk" sub="Home volume, from the last observation.">
          {inv?.volume ? <Meter label="Used" value={inv.volume.totalBytes - inv.volume.availableBytes} total={inv.volume.totalBytes} /> : <Donut data={[]} />}
        </ChartCard>
        <ChartCard title="Attention by kind" sub="Open recommendations, grouped.">
          <Donut data={tally(items, i => KIND_LABEL[i.kind] ?? i.kind)} center={<>{items.length}<small>items</small></>} />
        </ChartCard>
        <ChartCard title="Agent activity" sub="Sessions by last activity, 14 days.">
          <Columns data={sessionDays} />
        </ChartCard>
      </div>
      {!briefing.loading && !items.length ? <Plate><Empty title="Nothing needs attention">Recommendations appear only when observed state supports them.</Empty></Plate> : null}
      {items.map(item => {
        const [page, label] = AREA_PAGE[item.area] ?? ['briefing', 'Cortex'];
        return (
          <section className="plate rec" key={item.id} data-kind={item.kind}>
            <div className="rec__glyph" aria-hidden="true">{GLYPH[item.kind] ?? '•'}</div>
            <div className="rec__title">{item.title}<div className="rec__rank muted small" title="Urgency, impact and confidence come from fixed rules over observed state, not from a model.">Urgency {item.priority.urgency} · Impact {item.priority.impact} · Confidence {item.priority.confidence}</div></div>
            <ul className="rec__evidence selectable">{item.evidence.map(e => <li key={e}>{e}</li>)}{item.inferred.map(e => <li key={e} className="muted"><em>{e.startsWith('Inferred') ? e : 'Inferred: ' + e}</em></li>)}</ul>
            {item.risks.length ? <ul className="rec__risks selectable" aria-label="Risks">{item.risks.map(r => <li key={r}><strong>Risk:</strong> {r}</li>)}</ul> : null}
            <div className="rec__action">
              <p>{item.action}</p>
              {item.stageAbility ? <button className="btn btn--primary btn--small" onClick={() => nav.go('shadow', { ability: item.stageAbility as 'archive', source: item.subject })}>Plan in Shadow Mode</button> : null}
              <button className="btn btn--small" onClick={() => nav.go(page)}>Open {label}</button>
            </div>
          </section>
        );
      })}
    </div>
  );
}

export function Inventory() {
  const inventory = useEngine<Inventory | null>('awareness.latest');
  const { busy, error, refresh } = useRefresh(() => void inventory.reload());
  const inv = inventory.data;
  const worktrees = inv?.repositories.flatMap(r => r.worktrees) ?? [];
  return (
    <div className="page">
      <PageHead title="Computer" lede="A persistent, incremental inventory. Metadata only: folder names, file stats, git worktree lists, agent process folders, and the id, folder and branch of each agent session. No file contents are stored.">
        <button className="btn btn--primary" disabled={busy} onClick={() => void refresh()}>{busy ? 'Observing…' : 'Refresh'}</button>
      </PageHead>
      <ErrorLine error={error ?? inventory.error} />
      {!inv ? <Plate><Empty title="No inventory yet">Approve a folder in System Care, then refresh.</Empty></Plate> : <>
        <div className="kpis">
          <Kpi value={inv.repositories.length} label="Git repositories" />
          <Kpi value={worktrees.length} label="Worktrees" hint={`${worktrees.filter(t => t.prunable).length} missing folder`} />
          <Kpi value={inv.sessions.filter(s => s.status === 'active').length} label="Active agent sessions" spark={perDay(inv.sessions.map(s => s.lastActivity), 14).map(d => d.value)} />
          <Kpi value={inv.stats.durationMs >= 1000 ? `${(inv.stats.durationMs / 1000).toFixed(1)} s` : `${Math.round(inv.stats.durationMs)} ms`} label="Last observation pass" hint={`${inv.stats.directoriesRead} read · ${inv.stats.directoriesReused} reused`} />
        </div>
        <div className="grid grid--3">
          <ChartCard title="Home volume">
            {inv.volume ? <Meter label="Used" value={inv.volume.totalBytes - inv.volume.availableBytes} total={inv.volume.totalBytes} /> : <Donut data={[]} />}
          </ChartCard>
          <ChartCard title="Worktree state">
            <Donut data={[
              { label: 'Primary', value: worktrees.filter(t => t.primary).length },
              { label: 'Linked', value: worktrees.filter(t => !t.primary && !t.locked && !t.prunable).length },
              { label: 'Locked', value: worktrees.filter(t => t.locked).length },
              { label: 'Missing folder', value: worktrees.filter(t => t.prunable).length },
            ]} center={<>{worktrees.length}<small>worktrees</small></>} />
          </ChartCard>
          <ChartCard title="Agent sessions">
            <Donut data={[
              { label: 'Active', value: inv.sessions.filter(s => s.status === 'active').length },
              { label: 'Today', value: inv.sessions.filter(s => s.status === 'recent').length },
              { label: 'Idle', value: inv.sessions.filter(s => s.status === 'idle').length },
            ]} center={<>{inv.sessions.length}<small>sessions</small></>} caption={`${inv.sessions.filter(s => s.provider === 'claude').length} Claude Code · ${inv.sessions.filter(s => s.provider === 'codex').length} Codex`} />
          </ChartCard>
        </div>
        {inv.stats.truncated ? <p className="notice">The scan budget was reached; this inventory is partial.</p> : null}
        {!inv.roots.length ? <p className="notice">No approved folders yet, so repositories and worktrees are empty. Approve one in System Care.</p> : null}
        <Plate title="Worktrees" sub={`Approved roots: ${inv.roots.join(', ') || 'none'}`} flush>
          <table className="table selectable"><thead><tr><th>Path</th><th>Branch</th><th>State</th><th>Last activity</th></tr></thead>
            <tbody>{worktrees.map(t => <tr key={t.path}><td><Path value={t.path} /></td><td>{t.branch ?? 'detached'}</td>
              <td>{t.prunable ? <Verdict tone="bad">Missing folder</Verdict> : t.locked ? <Verdict tone="wait">Locked</Verdict> : <Verdict tone={t.primary ? 'ok' : 'idle'}>{t.primary ? 'Primary' : 'Linked'}</Verdict>}</td>
              <td className="dim">{ago(t.lastActivity)}</td></tr>)}</tbody></table>
          {!worktrees.length ? <Empty title="No worktrees in approved folders" /> : null}
        </Plate>
        <div className="grid grid--2">
          <Plate title="Developer storage" sub="Allocated blocks, measured within a time budget. Jargonaut changes none of these locations.">
            <HBars data={inv.storage.map(x => ({ label: x.name + (x.partial ? ' (partial)' : ''), value: x.allocatedBytes }))} format={bytes} max={10} />
          </Plate>
          <Plate title="Agent processes" sub="Claude Code and Codex processes and their working folders.">
            <div className="stack selectable">{inv.processes.map(p => <div key={p.pid} className="row"><Verdict tone="ok">{p.name}</Verdict><Path value={p.cwd} /></div>)}
              {!inv.processes.length ? <span className="muted">None running.</span> : null}</div>
          </Plate>
        </div>
      </>}
    </div>
  );
}
