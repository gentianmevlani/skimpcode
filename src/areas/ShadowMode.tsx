import { useEffect, useState } from 'react';
import type { EngineOp, TxRecord } from '../../shared/engine';
import type { Draft } from '../App';
import { act, ago, bridge, bytes, Empty, ErrorLine, PageHead, Path, Plate, useEngine, Verdict, type Tone } from '../ui';
import { HowItWorks, NextStep, Term } from '../guide';
import { ChartCard, Donut, HBars, Kpi, perDay, tally } from '../charts';

type Ability = TxRecord['ability'];
const ABILITY: Record<Ability, { label: string; source: string; sourceKind: 'file' | 'folder'; destination: string; effect: string }> = {
  organize: { label: 'Organize a file', source: 'Choose file', sourceKind: 'file', destination: 'Choose its collection folder',
    effect: 'Copies the file into a private stage, verifies bytes and mode, then moves the original into the collection with one exclusive rename.' },
  quarantine: { label: 'Quarantine a cache', source: 'Choose node_modules', sourceKind: 'folder', destination: 'Choose recovery folder (outside scope)',
    effect: 'Rechecks idle, clean and offline-reinstall eligibility, verifies a private copy, then moves node_modules into retained recovery. Never purges.' },
  archive: { label: 'Hibernate a worktree', source: 'Choose worktree', sourceKind: 'folder', destination: 'Choose archive folder (outside scope)',
    effect: 'Builds a Git bundle plus staged, unstaged and untracked changes, replays it in scratch to verify, then publishes the archive. The worktree stays.' },
};

const STEPS = ['Planned', 'Staged & verified', 'Published', 'Rolled back'] as const;
const LABEL: Record<TxRecord['phase'], string> = { planned: 'Planned', staging: 'Staging', verified: 'Verified', publishing: 'Publishing', published: 'Published',
  rollingBack: 'Rolling back', rolledBack: 'Rolled back', discarded: 'Discarded', review: 'Needs review', refused: 'Refused' };
function stepState(record: TxRecord, index: number): 'done' | 'current' | 'failed' | undefined {
  const at: Record<TxRecord['phase'], number> = { planned: 0, staging: 0, verified: 1, publishing: 1, published: 2, rollingBack: 2, rolledBack: 3, discarded: 0, review: 1, refused: 1 };
  const position = at[record.phase];
  if ((record.phase === 'review' || record.phase === 'refused') && index === position) return 'failed';
  return index < position ? 'done' : index === position ? 'current' : undefined;
}
const tone = (phase: TxRecord['phase']): Tone => phase === 'published' || phase === 'verified' ? 'ok' : phase === 'review' || phase === 'refused' ? 'bad' : ['staging', 'publishing', 'rollingBack'].includes(phase) ? 'wait' : 'idle';

const FLOW_AT: Record<TxRecord['phase'], number> = { planned: 1, staging: 1, verified: 3, publishing: 3, published: 4, rollingBack: 4, rolledBack: 4, discarded: 0, review: 2, refused: 2 };
const NEXT: Record<TxRecord['phase'], string> = {
  planned: 'Press “Approve stage…”. A system dialog asks for your yes; then Jargonaut copies the item into its private stage and runs ShipGate. Your original does not move.',
  staging: 'This run stopped while staging. “Inspect recovery” compares the real locations with the journal and marks the plan safely refused.',
  verified: 'ShipGate approved the copy. Press “Review publication…” and confirm: the original moves to the destination with one rename. You can roll back afterwards.',
  publishing: 'This run stopped during publication. “Inspect recovery” finds out whether the rename happened and settles the journal. Nothing is guessed.',
  published: 'Done. The item now lives at the destination. “Review rollback…” moves it back, as long as nothing changed since.',
  rollingBack: 'This rollback was interrupted. “Inspect recovery” settles it from the journal.',
  rolledBack: 'Everything is back where it started. Discard the private stage to free its space.',
  discarded: 'This plan is closed. Create a new plan to try again.',
  review: 'Something changed or is ambiguous, so both locations were left untouched for you to inspect. Read the note before acting.',
  refused: 'Nothing was published. The note says why. Discard this plan and create a new one when ready.',
};

export function ShadowMode({ draft }: { draft: Draft | null }) {
  const journal = useEngine<{ records: TxRecord[]; unreadable: { id: string; updated: string | null }[] }>('tx.list');
  const [ability, setAbility] = useState<Ability>(draft?.ability ?? 'organize');
  const [source, setSource] = useState<string | null>(draft?.source ?? null);
  const [folder, setFolder] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (draft) { setAbility(draft.ability); setSource(draft.source ?? null); setFolder(null); } }, [draft]);

  const records = [...(journal.data?.records ?? [])].sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
  const record = records.find(r => r.id === selected) ?? null;
  const spec = ABILITY[ability];

  const run = async (op: EngineOp, args: Record<string, unknown>, label: string) => {
    setBusy(label); setError(null);
    const result = await act<TxRecord>(op, args);
    setBusy(null);
    if (!result.ok) setError(result.error ?? 'Refused.');
    else if (result.result) setSelected(result.result.id);
    await journal.reload();
  };

  return (
    <div className="page">
      <PageHead title="Staged operations" lede={<>Every change happens first in a private copy (a <Term k="stage">stage</Term>). <Term k="ShipGate" /> checks the copy, you approve <Term k="publish">publication</Term> separately, and the <Term k="journal" /> can reconcile or <Term k="rollback">roll back</Term> an interrupted run.</>} />
      <HowItWorks id="staged" title="Five steps, two approvals, always undoable" active={record ? FLOW_AT[record.phase] : undefined} steps={[
        { glyph: '◇', title: 'Plan', body: 'Pick what to change and where it goes. Jargonaut records exact identities and hashes. Nothing moves.' },
        { glyph: '◎', title: 'Stage', body: 'You approve. A sandboxed copy is made in Jargonaut’s private area. Your original stays put.' },
        { glyph: '✓', title: 'Verify', body: 'ShipGate independently checks the copy matches the original exactly.' },
        { glyph: '→', title: 'Publish', body: 'You approve again. One exclusive rename moves the real item. Nothing is ever overwritten.' },
        { glyph: '⟲', title: 'Undo', body: 'Roll back any time nothing has changed since. Interrupted runs recover from the journal.' },
      ]} />
      <ErrorLine error={error ?? journal.error} />
      <div className="kpis">
        <Kpi value={records.length} label="Staged operations" spark={perDay(records.map(r => r.updated), 14).map(d => d.value)} />
        <Kpi value={records.filter(r => r.phase === 'published').length} label="Published" hint={bytes(records.filter(r => r.phase === 'published').reduce((n, r) => n + r.plannedBytes, 0)) + ' moved'} />
        <Kpi value={records.filter(r => r.phase === 'verified').length} label="Awaiting your approval" />
        <Kpi value={records.filter(r => r.phase === 'refused' || r.phase === 'review').length} label="Refused or held" hint="Nothing published" />
      </div>
      <div className="grid grid--2">
        <ChartCard title="Lifecycle" sub="Where every journaled operation stands."><HBars data={tally(records, r => LABEL[r.phase])} /></ChartCard>
        <ChartCard title="By ability"><Donut data={tally(records, r => ABILITY[r.ability].label)} center={<>{records.length}<small>operations</small></>} /></ChartCard>
      </div>
      {journal.data?.unreadable.map(u => <p key={u.id} className="error">Journal {u.id} cannot be read. It is kept for inspection and cannot be published, discarded or rolled back.</p>)}
      <div className="split">
        <div className="stack" style={{ gap: 16 }}>
          <Plate title="New plan">
            <div className="stack" style={{ gap: 12 }}>
              <div className="segmented">{(Object.keys(ABILITY) as Ability[]).map(a => <button key={a} aria-pressed={ability === a} onClick={() => { setAbility(a); setSource(null); setFolder(null); }}>{a === 'organize' ? 'Organize' : a === 'quarantine' ? 'Quarantine' : 'Hibernate'}</button>)}</div>
              <p className="dim small" style={{ margin: 0 }}>{spec.effect}</p>
              <div className="field"><label>Source</label><div className="row"><button className="btn btn--small" onClick={async () => setSource(await bridge().pick(spec.sourceKind, spec.source))}>{spec.source}</button></div><Path value={source} /></div>
              <div className="field"><label>Destination</label><div className="row"><button className="btn btn--small" onClick={async () => setFolder(await bridge().pick('folder', spec.destination))}>{spec.destination}</button></div><Path value={folder} /></div>
              <button className="btn btn--primary" disabled={!source || !folder || !!busy} onClick={() => void run('tx.plan', { ability, source, destinationFolder: folder }, 'plan')}>{busy === 'plan' ? 'Planning…' : 'Create plan'}</button>
              <p className="muted small" style={{ margin: 0 }}>Planning records identities and hashes only. Nothing is copied or moved.</p>
            </div>
          </Plate>
          <Plate title="Journal" flush>
            {records.map(r => <button key={r.id} className="journal-item" aria-current={r.id === selected} onClick={() => setSelected(r.id)}>
              <div className="row"><strong>{r.source.split('/').pop()}</strong><span style={{ marginLeft: 'auto' }}><Verdict tone={tone(r.phase)}>{LABEL[r.phase]}</Verdict></span></div>
              <span className="muted small">{ABILITY[r.ability].label} · {ago(r.updated)}</span></button>)}
            {!records.length ? <Empty title="No staged operations yet" /> : null}
          </Plate>
        </div>
        {record ? <Plate title={`${ABILITY[record.ability].label}`} actions={<Verdict tone={tone(record.phase)}>{LABEL[record.phase]}</Verdict>}>
          <div className="steps">{STEPS.map((s, i) => <div key={s} className="step" data-state={stepState(record, i)}>{s}</div>)}</div>
          <dl className="kv selectable">
            <dt>Source</dt><dd><Path value={record.source} /></dd>
            <dt>Destination</dt><dd><Path value={record.destination} /></dd>
            <dt>Approved scope</dt><dd><Path value={record.scope} /></dd>
            <dt>Risk class</dt><dd>{record.risk}</dd>
            <dt>Planned bytes</dt><dd>{bytes(record.plannedBytes)}{record.stagedBytes !== null ? ` · staged ${bytes(record.stagedBytes)}` : ''}</dd>
            <dt>Plan binding</dt><dd className="mono">{record.binding.slice(0, 32)}…</dd>
            <dt>Stage authority</dt><dd>{record.stageApproval ? <Verdict tone="ok">Volition granted · <span className="mono">{record.stageApproval.slice(0, 12)}</span></Verdict> : <Verdict tone="idle">Pending</Verdict>}</dd>
            <dt>ShipGate witness</dt><dd>{record.verification ? <Verdict tone="ok">SHIP · <span className="mono">{record.verification.slice(0, 12)}</span></Verdict> : record.phase === 'review' ? <Verdict tone="bad">Refused or unavailable</Verdict> : <Verdict tone="idle">Pending</Verdict>}</dd>
            <dt>Publication authority</dt><dd>{record.publicationApproval ? <Verdict tone="ok">Volition granted</Verdict> : <Verdict tone="idle">Pending</Verdict>}</dd>
            <dt>Evidence status</dt><dd>Development. No production authorization.</dd>
            {record.note ? <><dt>Note</dt><dd>{record.note}</dd></> : null}
          </dl>
          <NextStep>{NEXT[record.phase]}</NextStep>
          <div className="row" style={{ marginTop: 16 }}>
            {record.phase === 'planned' ? <button className="btn btn--primary" disabled={!!busy} onClick={() => void run('tx.stage', { id: record.id }, 'stage')}>{busy === 'stage' ? 'Staging and verifying…' : 'Approve stage…'}</button> : null}
            {record.phase === 'verified' ? <button className="btn btn--primary" disabled={!!busy} onClick={() => void run('tx.publish', { id: record.id }, 'publish')}>{busy === 'publish' ? 'Publishing…' : 'Review publication…'}</button> : null}
            {record.phase === 'published' ? <button className="btn" disabled={!!busy} onClick={() => void run('tx.rollback', { id: record.id }, 'rollback')}>Review rollback…</button> : null}
            {['staging', 'publishing', 'rollingBack'].includes(record.phase) ? <button className="btn btn--primary" disabled={!!busy} onClick={() => void run('tx.recover', { id: record.id }, 'recover')}>Inspect recovery</button> : null}
            {['planned', 'verified', 'rolledBack', 'review', 'refused'].includes(record.phase) ? <button className="btn btn--ghost" disabled={!!busy} onClick={() => void run('tx.discard', { id: record.id }, 'discard')}>Discard private stage…</button> : null}
            {record.phase === 'published' ? <button className="btn btn--ghost" onClick={() => void bridge().reveal(record.destination)}>Show in Finder</button> : null}
          </div>
        </Plate> : <Plate><Empty title="Select or create a plan">The lifecycle, evidence and controls appear here.</Empty></Plate>}
      </div>
    </div>
  );
}
