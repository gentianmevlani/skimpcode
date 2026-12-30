import { useEffect, useState } from 'react';
import { act, ago, bridge, bytes, Empty, ErrorLine, PageHead, Path, Plate, useEngine, Verdict } from '../ui';
import { HowItWorks } from '../guide';
import { ChartCard, Columns, HBars } from '../charts';

interface Scope { root: string; protectedPaths: string[]; repositories: string[]; target: string; launcher: string; store: string }
interface Scan { id: string; date: string; root: string; files: number; indexedBytes: number; partial: boolean; worktrees: { path: string; branch: string | null; allocatedBytes: number; integration: string }[]; issues: string[] }
const strip = (u: string) => u.replace(/^file:\/\//, '').replace(/\/$/, '');

export function Care() {
  const state = useEngine<{ scope: Scope | null; stateRoot: string; node: string | null }>('state');
  const scans = useEngine<Scan[]>('scan.history');
  const [draft, setDraft] = useState<{ root: string; protected: string[]; repositories: string[]; npm: string; store: string }>({ root: '', protected: [], repositories: [], npm: '', store: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    const s = state.data?.scope;
    if (s) setDraft({ root: strip(s.root), protected: s.protectedPaths.map(strip), repositories: s.repositories.map(strip), npm: strip(s.launcher), store: strip(s.store) });
  }, [state.data]);
  const pick = async (kind: 'file' | 'folder', title: string) => bridge().pick(kind, title);
  const save = async () => {
    setBusy('save'); setError(null);
    const r = await act('scope.set', draft);
    setBusy(null); if (!r.ok) setError(r.error ?? 'Not saved.'); await state.reload();
  };
  const scan = async () => {
    setBusy('scan'); setError(null);
    const r = await act('scan.run');
    setBusy(null); if (!r.ok) setError(r.error ?? 'Scan failed.'); await scans.reload();
  };
  const latest = scans.data?.[0];
  return (
    <div className="page">
      <PageHead title="Scope & storage" lede="Jargonaut reads only folders you approve, never inside protected locations. Scans are read-only; any change goes through Shadow Mode.">
        <button className="btn btn--primary" disabled={!state.data?.scope || !!busy} onClick={() => void scan()}>{busy === 'scan' ? 'Scanning…' : 'Run read-only scan'}</button>
      </PageHead>
      <HowItWorks id="care" title="Start here: tell Jargonaut where it may look" steps={[
        { glyph: '▢', title: 'Approve a folder', body: 'Choose the folder with your projects. Jargonaut reads nothing outside it.' },
        { glyph: '⛨', title: 'Protect', body: 'Add files or folders that must never change, even inside the approved folder.' },
        { glyph: '⑂', title: 'Git access', body: 'Optional: allow Git metadata so linked worktrees can be read and archived.' },
        { glyph: '⌕', title: 'Scan', body: 'Run a read-only scan to count files, worktrees and storage. Nothing is changed.' },
      ]} />
      <ErrorLine error={error ?? state.error} />
      <div className="grid grid--2">
        <Plate title="Approved scope" sub="Saving asks for your approval in a native dialog.">
          <div className="stack" style={{ gap: 12 }}>
            <div className="field"><label>Folder</label><div className="row"><button className="btn btn--small" onClick={async () => { const p = await pick('folder', 'Approve folder'); if (p) setDraft(d => ({ ...d, root: p })); }}>Choose…</button><Path value={draft.root || null} /></div></div>
            <div className="field"><label>Protected locations</label>{draft.protected.map(p => <div className="row" key={p}><Path value={p} /><button className="btn btn--ghost btn--small" onClick={() => setDraft(d => ({ ...d, protected: d.protected.filter(x => x !== p) }))}>Remove</button></div>)}
              <div className="row"><button className="btn btn--small" onClick={async () => { const p = await pick('folder', 'Protect folder'); if (p) setDraft(d => ({ ...d, protected: [...d.protected, p] })); }}>Add folder</button><button className="btn btn--small" onClick={async () => { const p = await pick('file', 'Protect file'); if (p) setDraft(d => ({ ...d, protected: [...d.protected, p] })); }}>Add file</button></div></div>
            <div className="field"><label>Git metadata for linked worktrees</label>{draft.repositories.map(p => <div className="row" key={p}><Path value={p} /><button className="btn btn--ghost btn--small" onClick={() => setDraft(d => ({ ...d, repositories: d.repositories.filter(x => x !== p) }))}>Remove</button></div>)}
              <div className="row"><button className="btn btn--small" onClick={async () => { const p = await pick('folder', 'Allow Git metadata'); if (p) setDraft(d => ({ ...d, repositories: [...d.repositories, p] })); }}>Add repository</button></div></div>
            <div className="field"><label>npm (for cache cleanup proofs)</label><div className="row"><button className="btn btn--small" onClick={async () => { const p = await pick('file', 'Choose npm'); if (p) setDraft(d => ({ ...d, npm: p })); }}>Choose…</button><Path value={draft.npm || null} /></div></div>
            <div className="field"><label>npm cache</label><div className="row"><button className="btn btn--small" onClick={async () => { const p = await pick('folder', 'Choose npm cache'); if (p) setDraft(d => ({ ...d, store: p })); }}>Choose…</button><Path value={draft.store || '~/.npm'} /></div></div>
            <button className="btn btn--primary" style={{ alignSelf: 'flex-start' }} disabled={!draft.root || !draft.npm || !!busy} onClick={() => void save()}>Save scope…</button>
            <p className="muted small" style={{ margin: 0 }}>State: <span className="mono">{state.data?.stateRoot}</span> · Node for the gate: {state.data?.node ? 'found' : 'missing'}</p>
          </div>
        </Plate>
        <Plate title="Latest scan" sub={latest ? `${ago(latest.date)} · ${latest.root}` : 'No scans yet.'}>
          {latest ? <div className="stack">
            <dl className="kv"><dt>Files observed</dt><dd>{latest.files.toLocaleString()}</dd><dt>Indexed allocation</dt><dd>{bytes(latest.indexedBytes)}</dd>
              <dt>Completeness</dt><dd>{latest.partial ? <Verdict tone="wait">Partial</Verdict> : <Verdict tone="ok">Complete</Verdict>}</dd></dl>
            {latest.worktrees.slice(0, 8).map(t => <div key={t.path} className="row"><Path value={t.path} /><span className="muted small" style={{ marginLeft: 'auto' }}>{t.integration} · {bytes(t.allocatedBytes)}</span></div>)}
            {latest.issues.map(i => <span key={i} className="small dim">{i}</span>)}
          </div> : <Empty title="Run a read-only scan" />}
        </Plate>
      </div>
      <div className="grid grid--2">
        <ChartCard title="Worktree allocation" sub="Largest worktrees in the latest scan.">
          <HBars data={(latest?.worktrees ?? []).map(t => ({ label: t.path.split('/').slice(-2).join('/'), value: t.allocatedBytes }))} format={bytes} />
        </ChartCard>
        <ChartCard title="Scan history" sub="Files observed per scan, oldest to newest.">
          <Columns data={[...(scans.data ?? [])].slice(0, 14).reverse().map(x => ({ label: new Date(x.date).toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }), value: x.files }))} format={n => n.toLocaleString()} />
        </ChartCard>
      </div>
    </div>
  );
}
