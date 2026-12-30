import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TimelineEvent } from '../../shared/answers';
import { act, ago, bridge, bytes, Empty, ErrorLine, PageHead, Path, Plate, useEngine, Verdict } from '../ui';
import { HowItWorks } from '../guide';
import { ChartCard, Columns, Donut, HBars, Kpi, perDay, tally } from '../charts';

interface Checkpoint { id: string; originalPath: string; status: string; bytes: number; quarantinedAt: string; completedAt: string | null; receiptFolder: string }

export function Vault() {
  const [rows, setRows] = useState<TimelineEvent[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const reload = useCallback(async () => {
    try { const t = await bridge().timeline(); setRows(t.events); setProblem(t.problems.join(' ') || null); } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return (rows ?? []).filter(r => { const text = [r.title, r.detail, r.actor, r.source, r.status, r.path ?? '', r.taskId ?? ''].join(' ').toLowerCase(); return words.every(w => text.includes(w)); });
  }, [rows, query]);
  const recovery = useEngine<Checkpoint[]>('recovery.list');
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="page">
      <PageHead title="History & recovery" lede="One history across missions, Shadow Mode journals, dependency recovery receipts, automation and scans. Each source keeps its own durable record; this view never rewrites one." />
      <HowItWorks id="vault" title="Nothing is lost: every change leaves a record" steps={[
        { glyph: '≡', title: 'Recorded', body: 'Every plan, publication, rollback, scan and cleanup writes a durable record before it acts.' },
        { glyph: '⟲', title: 'Restore', body: 'Quarantined caches stay in recovery checkpoints. “Restore…” puts one back where it was.' },
        { glyph: '⌕', title: 'Inspect', body: 'Anything marked for inspection was left untouched on purpose. Reveal it in Finder to check.' },
      ]} />
      <ErrorLine error={error ?? problem ?? recovery.error} />
      <div className="kpis">
        <Kpi value={rows?.length ?? '—'} label="Recorded events" spark={perDay(rows?.map(r => r.at) ?? [], 14).map(d => d.value)} />
        <Kpi value={recovery.data?.filter(c => c.status === 'In quarantine').length ?? '—'} label="Restorable checkpoints" />
        <Kpi value={bytes((recovery.data ?? []).filter(c => c.status === 'In quarantine').reduce((n, c) => n + c.bytes, 0))} label="Retained in recovery" />
        <Kpi value={rows?.filter(r => ['review', 'kept for inspection', 'Needs inspection'].includes(r.status)).length ?? '—'} label="Need inspection" />
      </div>
      <div className="grid grid--3">
        <ChartCard title="Events per day" sub="All sources, 14 days."><Columns data={perDay(rows?.map(r => r.at) ?? [], 14)} /></ChartCard>
        <ChartCard title="By source"><Donut data={tally(rows ?? [], r => r.source)} center={<>{rows?.length ?? 0}<small>events</small></>} /></ChartCard>
        <ChartCard title="Outcomes"><HBars data={tally(rows ?? [], r => r.status)} max={6} /></ChartCard>
      </div>
      <Plate title="Recovery checkpoints" flush>
        <table className="table selectable"><thead><tr><th>Original</th><th>Retained</th><th>Status</th><th>When</th><th /></tr></thead>
          <tbody>{(recovery.data ?? []).map(c => <tr key={c.id}><td><Path value={c.originalPath} /></td><td>{bytes(c.bytes)}</td>
            <td><Verdict tone={c.status === 'In quarantine' ? 'ok' : c.status === 'Needs inspection' ? 'bad' : 'idle'}>{c.status}</Verdict></td><td className="dim">{ago(c.quarantinedAt)}</td>
            <td>{c.status === 'In quarantine' ? <button className="btn btn--small" onClick={async () => { const r = await act('recovery.restore', { id: c.id }); setError(r.ok ? null : r.error ?? 'Not restored.'); void recovery.reload(); void reload(); }}>Restore…</button> : null}</td></tr>)}</tbody></table>
        {!recovery.data?.length ? <Empty title="No recovery checkpoints" /> : null}
      </Plate>
      <Plate title="Timeline" flush actions={<input className="search" type="search" aria-label="Search the timeline" placeholder="Search agent, project, status…" value={query} onChange={e => setQuery(e.target.value)} />}>
        <table className="table selectable"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Status</th><th /></tr></thead>
          <tbody>{shown.map(r => <tr key={r.id}><td className="dim" style={{ whiteSpace: 'nowrap' }}>{ago(r.at)}</td><td>{r.actor}<div className="muted small">{r.source}</div></td>
            <td><div>{r.title}</div><div className="muted small">{r.detail}</div>{r.recover ? <div className="small">{r.recover}</div> : null}</td>
            <td><Verdict tone={['published', 'complete', 'verified', 'merged', 'Restored'].includes(r.status) ? 'ok' : ['review', 'kept for inspection', 'Needs inspection', 'Integrity failed', 'failed'].includes(r.status) ? 'bad' : 'idle'}>{r.status}</Verdict></td>
            <td>{r.path ? <button className="btn btn--ghost btn--small" onClick={() => void bridge().reveal(r.path!)}>Reveal</button> : null}</td></tr>)}</tbody></table>
        {rows && !shown.length ? <Empty title={query ? 'No matches' : 'Nothing recorded yet'} /> : null}
      </Plate>
    </div>
  );
}
