import { useState } from 'react';
import type { Nav } from '../App';
import { act, ago, bytes, Empty, ErrorLine, PageHead, Path, Plate, Verdict, type Tone } from '../ui';
import { HowItWorks, Term } from '../guide';
import { ChartCard, Donut, HBars, Kpi } from '../charts';

type Outcome = 'wouldQuarantine' | 'wouldPurge' | 'deferred' | 'skipped' | 'interrupted' | 'quarantined' | 'purged';
interface Report { worktree: string; outcome: Outcome; detail: string; allocatedBytes: number }
interface Preview { root: string; observedAt: string; partial: boolean; reports: Report[] }

const LABEL: Record<Outcome, string> = {
  wouldQuarantine: 'Eligible to quarantine', wouldPurge: 'Eligible to purge', deferred: 'Waiting', skipped: 'Held',
  interrupted: 'Interrupted', quarantined: 'Quarantined', purged: 'Purged',
};
const TONE: Record<Outcome, Tone> = {
  wouldQuarantine: 'ok', wouldPurge: 'ok', deferred: 'wait', skipped: 'idle', interrupted: 'bad', quarantined: 'idle', purged: 'idle',
};
const short = (p: string) => p.split('/').slice(-2).join('/');

/** Read-only cleanup preview. Nothing moves here: each eligible cache goes to Staged operations for its own plan and approvals. */
export function Cleanup({ nav }: { nav: Nav }) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true); setError(null);
    const r = await act<Preview>('cleanup.preview');
    setBusy(false);
    if (r.ok && r.result) setPreview(r.result); else setError(r.error ?? 'Preview failed.');
  };
  const reports = preview?.reports ?? [];
  const eligible = reports.filter(r => r.outcome === 'wouldQuarantine');
  const held = reports.filter(r => !['wouldQuarantine', 'wouldPurge'].includes(r.outcome));
  const reclaimable = eligible.reduce((n, r) => n + r.allocatedBytes, 0);
  // Held rows report 0 bytes (the policy stops before measuring), so outcomes are counted, not sized.
  const outcomes = (Object.keys(LABEL) as Outcome[]).map(o => ({ label: LABEL[o], value: reports.filter(r => r.outcome === o).length })).filter(s => s.value > 0);
  const reasons = held.reduce<Record<string, number>>((m, r) => ({ ...m, [r.detail]: (m[r.detail] ?? 0) + 1 }), {});

  return (
    <div className="page">
      <PageHead title="Cache cleanup" lede="Checks every node_modules in your approved scope: idle long enough, clean worktree, and an offline reinstall proven in scratch space. This page only previews. Each eligible cache moves through Staged operations, with its own stage and publication approvals, and lands in retained recovery. Nothing is purged.">
        <button className="btn btn--primary" disabled={busy} onClick={() => void run()}>{busy ? 'Testing offline reinstalls…' : 'Run cleanup preview'}</button>
      </PageHead>
      <HowItWorks id="cleanup" title="Reclaim space from old node_modules, safely" steps={[
        { glyph: '⌕', title: 'Check', body: 'Find every node_modules in your approved folder and skip anything active in the last 7 days.' },
        { glyph: '✓', title: 'Prove', body: 'Reinstall offline in scratch space to prove the cache can come back. Nothing moves yet.' },
        { glyph: '◎', title: 'Stage', body: <>“Stage quarantine” opens Staged operations, where you approve the <Term k="quarantine" /> step by step.</> },
        { glyph: '⟲', title: 'Recover', body: 'Quarantined caches stay in recovery. Restore them from History & recovery any time.' },
      ]} />
      <ErrorLine error={error} />
      {!preview ? <Plate><Empty title={busy ? 'Checking caches…' : 'No preview yet'}>Run the preview to see what could be reclaimed and why the rest is held.</Empty></Plate> : <>
        {preview.partial ? <p className="notice">The preview reached its entry budget; results are partial.</p> : null}
        <div className="kpis">
          <Kpi value={bytes(reclaimable)} label="Reclaimable now" hint={`${eligible.length} cache(s) eligible`} />
          <Kpi value={reports.length} label="Caches checked" hint={`Observed ${ago(preview.observedAt)}`} />
          <Kpi value={held.length} label="Held back" hint="Kept in place, unchanged" />
          <Kpi value={reports.length ? `${Math.round((eligible.length / reports.length) * 100)}%` : '—'} label="Eligible share" />
        </div>
        <div className="grid grid--2">
          <ChartCard title="Outcomes" sub="Every node_modules checked in scope.">
            <Donut data={outcomes} center={<>{reports.length}<small>caches</small></>} />
          </ChartCard>
          {eligible.length
            ? <ChartCard title="Largest eligible caches"><HBars data={eligible.map(r => ({ label: short(r.worktree), value: r.allocatedBytes }))} format={bytes} /></ChartCard>
            : <ChartCard title="Why caches are held" sub="Nothing is eligible yet. The policy needs 7 idle days, a clean worktree and a proven offline reinstall.">
                <HBars data={Object.entries(reasons).map(([label, value]) => ({ label, value }))} />
              </ChartCard>}
        </div>
        <Plate title="Caches" sub={`Scope: ${preview.root}`} flush>
          <table className="table selectable"><thead><tr><th>Worktree</th><th>Outcome</th><th>Size</th><th>Why</th><th /></tr></thead>
            <tbody>{[...reports].sort((a, b) => b.allocatedBytes - a.allocatedBytes).map(r => <tr key={r.worktree}>
              <td><Path value={r.worktree} /></td>
              <td><Verdict tone={TONE[r.outcome]}>{LABEL[r.outcome]}</Verdict></td>
              <td className="mono">{bytes(r.allocatedBytes)}</td>
              <td className="dim small">{r.detail}</td>
              <td>{r.outcome === 'wouldQuarantine' ? <button className="btn btn--small" onClick={() => nav.go('shadow', { ability: 'quarantine', source: r.worktree + '/node_modules' })}>Stage quarantine</button> : null}</td>
            </tr>)}</tbody></table>
          {!reports.length ? <Empty title="No node_modules in scope" /> : null}
        </Plate>
      </>}
    </div>
  );
}
