import { useState } from 'react';
import type { EngineOp } from '../../shared/engine';
import { act, ago, bridge, Empty, ErrorLine, PageHead, Path, Plate, useEngine, Verdict, type Tone } from '../ui';
import { HowItWorks, NextStep, Term } from '../guide';
import { ChartCard, Donut, HBars, Kpi } from '../charts';

interface ShadowRecord {
  id: string; workspace: string; grant: string[]; protected: string[]; created: string; note: string | null; baseFiles: number; binding: string;
  phase: 'prepared' | 'captured' | 'verified' | 'publishing' | 'published' | 'rollingBack' | 'rolledBack' | 'discarded' | 'review' | 'refused';
  agentStatus: number | null; changes: { path: string; kind: 'directory' | 'added' | 'modified' }[]; refusals: { path: string; reason: string }[];
  stageApproval: string | null; verification: string | null; publicationApproval: string | null;
}

const LABEL: Record<ShadowRecord['phase'], string> = {
  prepared: 'Clone ready', captured: 'Changes captured', verified: 'Verified', publishing: 'Publishing', published: 'Published',
  rollingBack: 'Rolling back', rolledBack: 'Rolled back', discarded: 'Discarded', review: 'Needs review', refused: 'Refused',
};
const tone = (p: ShadowRecord['phase']): Tone => p === 'published' || p === 'verified' ? 'ok' : p === 'review' || p === 'refused' ? 'bad' : ['publishing', 'rollingBack'].includes(p) ? 'wait' : 'idle';
const STEPS = ['Private clone', 'Agent run', 'Captured', 'Verified', 'Published'];
const position: Record<ShadowRecord['phase'], number> = { prepared: 0, captured: 2, verified: 3, publishing: 3, published: 4, rollingBack: 4, rolledBack: 4, discarded: 0, review: 3, refused: 2 };
const split = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

function nextFor(r: ShadowRecord): string {
  if (r.phase === 'prepared') return r.agentStatus === null
    ? 'Describe a small task below and press “Run Claude Code…”, or open the clone in your own agent. Then press “Capture changes” to see what changed.'
    : 'The agent finished. Press “Capture changes” to compare the clone with your project.';
  if (r.phase === 'captured') return r.refusals.length
    ? 'Some changes are outside your grant or unsupported, so nothing can publish. Discard this clone and try a narrower task or a wider grant.'
    : r.changes.length ? 'Review the list below. “Approve stage…” copies these files privately and has ShipGate check them against your untouched project.'
      : 'The agent changed nothing. Discard the clone or prepare a new one.';
  if (r.phase === 'verified') return 'Verified. “Review publication…” publishes each file by exclusive rename. If anything fails midway, originals are restored.';
  if (r.phase === 'published') return 'Published. “Review rollback…” restores the originals while the published files are unchanged.';
  if (r.phase === 'publishing' || r.phase === 'rollingBack') return 'Interrupted. “Inspect recovery” restores originals from the journal.';
  if (r.phase === 'rolledBack') return 'Originals restored. Discard the clone when you are done.';
  if (r.phase === 'refused') return 'Nothing was published. The note says why.';
  if (r.phase === 'review') return 'Some locations changed unexpectedly and were left for you to inspect.';
  return 'This session is closed.';
}

export function AgentShadow() {
  const list = useEngine<ShadowRecord[]>('shadow.list');
  const [workspace, setWorkspace] = useState<string | null>(null);
  const [grant, setGrant] = useState('');
  const [protect, setProtect] = useState('');
  const [prompt, setPrompt] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const records = [...(list.data ?? [])].sort((a, b) => b.created.localeCompare(a.created));
  const record = records.find(r => r.id === selected) ?? null;

  const run = async (op: EngineOp, args: Record<string, unknown>, label: string) => {
    setBusy(label); setError(null);
    const result = await act<ShadowRecord>(op, args);
    setBusy(null);
    if (!result.ok) setError(result.error ?? 'Refused.');
    else if (result.result) setSelected(result.result.id);
    await list.reload();
  };

  return (
    <div className="page">
      <PageHead title="Agent Shadow Mode" lede={<>Claude Code works in a private <Term k="clone" /> under a macOS sandbox that denies it the real workspace. Jargonaut captures what it changed, refuses anything outside your <Term k="grant" />, verifies with <Term k="ShipGate" />, and publishes only what you approve.</>} />
      <HowItWorks id="agentShadow" title="Let an agent work without touching your project" active={record ? (record.phase === 'prepared' ? (record.agentStatus === null ? 1 : 2) : record.phase === 'captured' ? 3 : record.phase === 'verified' ? 4 : 5) : 0} steps={[
        { glyph: '▢', title: 'Choose & grant', body: 'Pick a project and list the folders the agent may change. Protect anything sensitive.' },
        { glyph: '⧉', title: 'Private clone', body: 'Jargonaut copies the project into its own private area.' },
        { glyph: '⌘', title: 'Agent works', body: 'Claude Code edits the clone. The macOS sandbox blocks it from your real project.' },
        { glyph: '≡', title: 'Capture', body: 'See every file it added or edited. Anything outside your grant is refused.' },
        { glyph: '✓', title: 'Verify', body: 'You approve; ShipGate checks the files against your untouched project.' },
        { glyph: '→', title: 'Publish', body: 'You approve again; each file lands by exclusive rename. Failures restore originals.' },
      ]} />
      <p className="notice">Supported: new files, new folders and content edits inside granted paths. Refused: deletions, renames, links, permission changes, Git metadata and protected paths. Each file publishes by exclusive rename; the set is not atomic, and a failure restores originals. The agent keeps network access and may write its own settings and Keychain (OAuth refresh).</p>
      <ErrorLine error={error ?? list.error} />
      <div className="kpis">
        <Kpi value={records.length} label="Shadow sessions" />
        <Kpi value={records.filter(r => r.phase === 'published').reduce((n, r) => n + r.changes.length, 0)} label="Changes published" />
        <Kpi value={records.reduce((n, r) => n + r.refusals.length, 0)} label="Changes refused" hint="Outside grant or unsupported" />
        <Kpi value={records.filter(r => r.agentStatus !== null && r.agentStatus !== 0).length} label="Agent runs failed" />
      </div>
      <div className="grid grid--2">
        <ChartCard title="Proposed changes" sub="Across all shadow sessions.">
          <Donut data={[
            { label: 'Edited files', value: records.reduce((n, r) => n + r.changes.filter(c => c.kind === 'modified').length, 0) },
            { label: 'New files', value: records.reduce((n, r) => n + r.changes.filter(c => c.kind === 'added').length, 0) },
            { label: 'New folders', value: records.reduce((n, r) => n + r.changes.filter(c => c.kind === 'directory').length, 0) },
            { label: 'Refused', value: records.reduce((n, r) => n + r.refusals.length, 0) },
          ]} />
        </ChartCard>
        <ChartCard title="Lifecycle"><HBars data={Object.entries(records.reduce<Record<string, number>>((m, r) => ({ ...m, [LABEL[r.phase]]: (m[LABEL[r.phase]] ?? 0) + 1 }), {})).map(([label, value]) => ({ label, value }))} /></ChartCard>
      </div>
      <div className="split">
        <div className="stack" style={{ gap: 16 }}>
          <Plate title="New shadow workspace">
            <div className="stack" style={{ gap: 12 }}>
              <div className="field"><label>Workspace</label><div className="row"><button className="btn btn--small" onClick={async () => setWorkspace(await bridge().pick('folder', 'Choose project folder'))}>Choose folder</button></div><Path value={workspace} /></div>
              <div className="field"><label>Granted paths (comma separated)</label><input className="input" value={grant} placeholder="docs, src/components" onChange={e => setGrant(e.target.value)} /></div>
              <div className="field"><label>Protected paths</label><input className="input" value={protect} placeholder="src/secrets.ts" onChange={e => setProtect(e.target.value)} /></div>
              <button className="btn btn--primary" disabled={!workspace || !split(grant).length || !!busy} onClick={() => void run('shadow.prepare', { workspace, grant: split(grant), protected: split(protect) }, 'prepare')}>{busy === 'prepare' ? 'Cloning…' : 'Prepare private clone'}</button>
            </div>
          </Plate>
          <Plate title="Shadow sessions" flush>
            {records.map(r => <button key={r.id} className="journal-item" aria-current={r.id === selected} onClick={() => { setSelected(r.id); setLog(null); }}>
              <div className="row"><strong>{r.workspace.split('/').pop()}</strong><span style={{ marginLeft: 'auto' }}><Verdict tone={tone(r.phase)}>{LABEL[r.phase]}</Verdict></span></div>
              <span className="muted small">{r.changes.length} change(s) · {ago(r.created)}</span></button>)}
            {!records.length ? <Empty title="No shadow sessions yet" /> : null}
          </Plate>
        </div>
        {record ? <Plate title={record.workspace.split('/').pop()} actions={<Verdict tone={tone(record.phase)}>{LABEL[record.phase]}</Verdict>}>
          <div className="steps">{STEPS.map((s, i) => {
            const at = position[record.phase] + (record.phase === 'prepared' && record.agentStatus !== null ? 1 : 0);
            return <div key={s} className="step" data-state={i < at ? 'done' : i === at ? (['review', 'refused'].includes(record.phase) ? 'failed' : 'current') : undefined}>{s}</div>;
          })}</div>
          <dl className="kv selectable">
            <dt>Workspace</dt><dd><Path value={record.workspace} /></dd>
            <dt>Grant</dt><dd className="mono">{record.grant.join(', ')}</dd>
            <dt>Protected</dt><dd className="mono">{record.protected.join(', ') || 'none'}</dd>
            <dt>Files in clone</dt><dd>{record.baseFiles}</dd>
            <dt>Agent</dt><dd>{record.agentStatus === null ? <Verdict tone="idle">Not run</Verdict> : <Verdict tone={record.agentStatus === 0 ? 'ok' : 'bad'}>Exit {record.agentStatus}</Verdict>}</dd>
            <dt>ShipGate witness</dt><dd>{record.verification ? <Verdict tone="ok">SHIP · <span className="mono">{record.verification.slice(0, 12)}</span></Verdict> : <Verdict tone="idle">Pending</Verdict>}</dd>
            <dt>Publication authority</dt><dd>{record.publicationApproval ? <Verdict tone="ok">Volition granted</Verdict> : <Verdict tone="idle">Pending</Verdict>}</dd>
            {record.note ? <><dt>Note</dt><dd>{record.note}</dd></> : null}
          </dl>
          {record.changes.length ? <><h2 style={{ marginTop: 16 }}>Proposed changes</h2><div className="stack selectable">{record.changes.map(c => <div className="row" key={c.path}><span className="chip">{c.kind}</span><Path value={c.path} /></div>)}</div></> : null}
          {record.refusals.length ? <><h2 style={{ marginTop: 16 }}>Refused</h2><div className="stack selectable">{record.refusals.map(c => <div className="row" key={c.path + c.reason}><Verdict tone="bad">{c.reason}</Verdict><Path value={c.path} /></div>)}</div></> : null}
          {record.phase === 'prepared' && record.agentStatus === null ? <div className="field" style={{ marginTop: 16 }}><label>Task for Claude Code</label>
            <textarea className="textarea" value={prompt} placeholder="Add a short CONTRIBUTING section to docs/README.md" onChange={e => setPrompt(e.target.value)} /></div> : null}
          <NextStep>{nextFor(record)}</NextStep>
          <div className="row" style={{ marginTop: 16 }}>
            {record.phase === 'prepared' && record.agentStatus === null ? <button className="btn btn--primary" disabled={!prompt.trim() || !!busy} onClick={() => void run('shadow.run', { id: record.id, prompt }, 'run')}>{busy === 'run' ? 'Agent working in clone…' : 'Run Claude Code…'}</button> : null}
            {record.phase === 'prepared' ? <button className="btn" disabled={!!busy} onClick={() => void run('shadow.capture', { id: record.id }, 'capture')}>Capture changes</button> : null}
            {record.phase === 'captured' && record.changes.length && !record.refusals.length ? <button className="btn btn--primary" disabled={!!busy} onClick={() => void run('shadow.stage', { id: record.id }, 'stage')}>{busy === 'stage' ? 'Verifying…' : 'Approve stage…'}</button> : null}
            {record.phase === 'verified' ? <button className="btn btn--primary" disabled={!!busy} onClick={() => void run('shadow.publish', { id: record.id }, 'publish')}>Review publication…</button> : null}
            {record.phase === 'published' ? <button className="btn" disabled={!!busy} onClick={() => void run('shadow.rollback', { id: record.id }, 'rollback')}>Review rollback…</button> : null}
            {['publishing', 'rollingBack'].includes(record.phase) ? <button className="btn btn--primary" disabled={!!busy} onClick={() => void run('shadow.recover', { id: record.id }, 'recover')}>Inspect recovery</button> : null}
            {['prepared', 'captured', 'verified', 'rolledBack', 'refused'].includes(record.phase) ? <button className="btn btn--ghost" disabled={!!busy} onClick={() => void run('shadow.discard', { id: record.id }, 'discard')}>Discard clone…</button> : null}
            {record.agentStatus !== null ? <button className="btn btn--ghost" onClick={async () => { const r = await act<{ log: string }>('shadow.log', { id: record.id }); setLog(r.result?.log ?? r.error ?? ''); }}>Agent log</button> : null}
          </div>
          {log !== null ? <pre className="selectable" style={{ marginTop: 12, maxHeight: 280, overflow: 'auto', background: 'var(--well)', padding: 12, borderRadius: 'var(--r-md)', fontFamily: 'var(--font-mono)', fontSize: 11.5, whiteSpace: 'pre-wrap' }}>{log}</pre> : null}
        </Plate> : <Plate><Empty title="Select or prepare a shadow workspace" /></Plate>}
      </div>
    </div>
  );
}
