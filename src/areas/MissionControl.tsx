import { useMemo, useState } from 'react';
import { AgentHubDialog } from '../components/agent-hub/AgentHubDialog';
import { ago, bridge, Empty, ErrorLine, PageHead, Path, Plate, useEngine, Verdict } from '../ui';
import { useRefresh, type Inventory } from './Cortex';
import { HowItWorks } from '../guide';
import { ChartCard, Columns, Donut, HBars, perDay, tally } from '../charts';

export function Missions() {
  const hub = window.wholestackAgentHub;
  return (
    <div className="page mission">
      <PageHead title="Agent tasks" lede="Import a repository, pick a coding agent you are signed in to, and give it one task. It works in its own worktree under Volition, and you get tests, ShipGate and a sealed receipt before anything reaches your checkout." />
      <HowItWorks id="missions" title="Hand one task to an agent, with a receipt" steps={[
        { glyph: '⇣', title: 'Import', body: 'Add a local repository or a Git address. Local folders are read in place.' },
        { glyph: '⌘', title: 'Pick an agent', body: 'Choose a coding agent you are already signed in to, such as Claude Code.' },
        { glyph: '✎', title: 'Describe', body: 'Write one small, clear task. The agent works in its own separate worktree.' },
        { glyph: '✓', title: 'Review', body: 'Read the patch, tests, ShipGate verdict and sealed receipt before anything reaches your checkout.' },
      ]} />
      {hub ? <AgentHubDialog bridge={hub} embedded onClose={() => undefined} /> : <ErrorLine error="The agent hub bridge is unavailable." />}
    </div>
  );
}

export function Sessions() {
  const inventory = useEngine<Inventory | null>('awareness.latest');
  const { busy, error, refresh } = useRefresh(() => void inventory.reload());
  const [filter, setFilter] = useState<'live' | 'all'>('live');
  const [message, setMessage] = useState<string | null>(null);
  const sessions = useMemo(() => (inventory.data?.sessions ?? []).filter(s => filter === 'all' || s.status !== 'idle'), [inventory.data, filter]);
  return (
    <div className="page">
      <PageHead title="Sessions" lede="Claude Code and Codex sessions found on this Mac. Status comes from transcript activity and matching agent processes. Jargonaut observes these sessions; it controls only the tasks it starts.">
        <div className="segmented">{(['live', 'all'] as const).map(f => <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === 'live' ? 'Last 24 hours' : 'All (7 days)'}</button>)}</div>
        <button className="btn" disabled={busy} onClick={() => void refresh()}>{busy ? 'Observing…' : 'Refresh'}</button>
      </PageHead>
      <ErrorLine error={error ?? inventory.error} />
      {message ? <p className="notice">{message}</p> : null}
      <div className="grid grid--3">
        <ChartCard title="Status">
          <Donut data={tally(inventory.data?.sessions ?? [], s => s.status === 'active' ? 'Active' : s.status === 'recent' ? 'Today' : 'Idle')}
            center={<>{inventory.data?.sessions.length ?? 0}<small>sessions</small></>} />
        </ChartCard>
        <ChartCard title="Activity" sub="Last activity per day, 14 days.">
          <Columns data={perDay(inventory.data?.sessions.map(s => s.lastActivity) ?? [], 14)} />
        </ChartCard>
        <ChartCard title="Busiest folders">
          <HBars data={tally(inventory.data?.sessions ?? [], s => (s.cwd ?? 'unknown').split('/').slice(-2).join('/'))} max={6} />
        </ChartCard>
      </div>
      <Plate flush>
        <table className="table selectable"><thead><tr><th>Agent</th><th>Status</th><th>Folder</th><th>Branch</th><th>Activity</th><th /></tr></thead>
          <tbody>{sessions.map(s => <tr key={s.provider + s.sessionID}>
            <td>{s.provider === 'claude' ? 'Claude Code' : 'Codex'}<div className="muted small mono">{s.sessionID.slice(0, 13)}</div></td>
            <td><Verdict tone={s.status === 'active' ? 'ok' : s.status === 'recent' ? 'wait' : 'idle'}>{s.status === 'active' ? 'Active' : s.status === 'recent' ? 'Today' : 'Idle'}</Verdict></td>
            <td><Path value={s.cwd} /></td><td className="dim">{s.branch ?? '—'}</td><td className="dim">{ago(s.lastActivity)}</td>
            <td><button className="btn btn--small" onClick={() => void bridge().resumeSession(s.provider, s.sessionID, s.cwd).then(r => setMessage(r.message), e => setMessage(String(e)))}>Resume…</button></td>
          </tr>)}</tbody></table>
        {!sessions.length ? <Empty title="No sessions">Refresh observations to discover sessions.</Empty> : null}
      </Plate>
    </div>
  );
}
