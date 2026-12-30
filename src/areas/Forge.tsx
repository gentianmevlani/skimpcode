import { Fragment, useState, type FormEvent } from 'react';
import type { AbilityPublication, AbilityRecord, AbilityRunResult, AbilityRuns, ForgeOutcome } from '../../shared/engine';
import { canStageAbility } from '../../shared/engine';
import type { Nav } from '../App';
import { act, ago, bridge, Empty, ErrorLine, PageHead, Plate, useEngine, Verdict } from '../ui';
import { HowItWorks } from '../guide';
import { ChartCard, Donut, HBars, Kpi, tally } from '../charts';

interface Capability { id: string; title: string; summary: string; origin: 'native' | 'exoCatalog' | 'exoSkill'; lifecycle: string; transaction: 'organize' | 'quarantine' | 'archive' | null; details: Record<string, string> }

const ORDER = ['Access', 'Changes', 'Preserves', 'Recovery', 'Verification limits', 'ISL behavior'];

export function Forge({ nav }: { nav: Nav }) {
  const caps = useEngine<{ native: Capability[]; exo: Capability[]; forgedRecords?: AbilityRecord[]; forgedRuns?: Record<string, AbilityRuns>; problem: string | null }>('capabilities');
  const publications = useEngine<AbilityPublication[]>('forge.publications');
  const learned = caps.data?.forgedRecords ?? [];
  const native = caps.data?.native ?? [];
  const catalog = caps.data?.exo.filter(c => c.origin === 'exoCatalog') ?? [];
  const skills = caps.data?.exo.filter(c => c.origin === 'exoSkill') ?? [];
  return (
    <div className="page">
      <PageHead title="Abilities" lede="Native abilities run only through Shadow Mode: plan, an owner-approved private stage, a ShipGate witness, then a separate publication approval with recovery. Exo entries are discovered read-only; Exo V3 stays frozen." />
      <HowItWorks id="forge" title="What an ability is" steps={[
        { glyph: '◇', title: 'Native ability', body: 'A built-in action (organize, quarantine, hibernate) with written limits: what it reads, changes and preserves.' },
        { glyph: '◎', title: 'Always staged', body: 'Abilities never act directly. “Plan in Shadow Mode” starts the staged, approved workflow.' },
        { glyph: '▦', title: 'Exo skills', body: 'Agent Workspace uses installed skills as task instructions. Browse other Exo capabilities in the catalog.' },
      ]} />
      <ErrorLine error={caps.error} />
      <CreateAbility onChange={() => void caps.reload()} />
      <Library records={learned} runs={caps.data?.forgedRuns ?? {}} onChange={() => { void caps.reload(); void publications.reload(); }} />
      <Publications rows={publications.data ?? []} error={publications.error} onChange={() => void publications.reload()} />
      <div className="kpis">
        <Kpi value={native.length} label="Native abilities" hint="Staged, verified, owner-approved" />
        <Kpi value={catalog.length} label="Exo catalog entries" />
        <Kpi value={skills.length} label="Skills" />
        <Kpi value={catalog.filter(c => /^(yes|true)$/i.test(c.details.Installed ?? '')).length} label="Installed from catalog" />
      </div>
      <div className="grid grid--2">
        <ChartCard title="Catalog by kind"><Donut data={tally(catalog, c => c.details.Kind ?? 'Other')} center={<>{catalog.length}<small>entries</small></>} /></ChartCard>
        <ChartCard title="Lifecycle"><HBars data={tally([...native, ...catalog, ...skills], c => c.lifecycle)} /></ChartCard>
      </div>
      <div className="grid grid--3">
        {native.map(a => (
          <section className="plate ability" key={a.id} data-ability={a.id}>
            <div className="row"><span className="ability__title">{a.title}</span></div>
            <p className="dim" style={{ margin: 0 }}>{a.summary}</p>
            <div className="row"><span className="chip chip--hot">Staged only</span><span className="chip">Development evidence</span><span className="chip">0 model tokens</span></div>
            <dl className="kv selectable" style={{ gridTemplateColumns: '110px 1fr' }}>
              {ORDER.filter(k => a.details[k]).map(k => <Fragment key={k}><dt>{k}</dt><dd className="small">{a.details[k]}</dd></Fragment>)}
            </dl>
            {a.transaction ? <button className="btn btn--primary" style={{ alignSelf: 'flex-start', marginTop: 'auto' }} onClick={() => nav.go('shadow', { ability: a.transaction! })}>Plan in Shadow Mode</button> : null}
          </section>
        ))}
      </div>
      <Plate title="Exo catalog" sub={caps.data?.problem ?? 'Read from the frozen Exo CLI (`list --json`). Install with Exo; Jargonaut never executes these.'}>
        <div className="catalog selectable">{catalog.map(c => <div className="catalog__item" key={c.id}>
          <div className="row"><strong>{c.title}</strong><span className="chip">{c.details.Kind}</span></div>
          <span className="small dim">{c.summary}</span><span className="small muted">Installed: {c.details.Installed}</span></div>)}</div>
        {!catalog.length ? <Empty title="Catalog unavailable" /> : null}
      </Plate>
      <Plate title="Skills" sub="Agent Workspace picks up matching Exo skills automatically. Use /exo followed by a skill name to select one directly.">
        <div className="catalog selectable">{skills.map(c => <div className="catalog__item" key={c.id}><strong>{c.title}</strong><span className="small dim">{c.summary}</span></div>)}</div>
      </Plate>
    </div>
  );
}

const STAGES = ['generated', 'contracted', 'sandboxed', 'challenged', 'verified', 'authorized', 'graduated'] as const;
const REFUSALS: Record<string, string> = {
  REFUSED_MUTATING_NOT_SUPPORTED: 'This change is outside the supported file operations.',
  HYBRID_BOUNDED: 'This needs judgement each time, so it cannot become a fixed ability.',
  REFUSED_UNSAFE_REQUEST: 'This reaches outside what an ability may touch.',
  REFUSED_UNSAFE_CODE: 'The code that was written broke the safety rules, so it was thrown away.',
  FIXTURE_AUTHOR_UNAVAILABLE: 'The second agent could not write the test.',
  NOT_VERIFIED: 'It was written, but it failed its test. It was not added.',
  NOT_APPROVED: 'Not approved. Nothing was sent.',
};
const usable = (r: AbilityRecord) => r.stage === 'graduated' && !r.invalid;
const short = (digest: string) => digest.slice(0, 12) + '…';

/** One sentence in. The engine, not this page, decides whether the result is any good. */
function CreateAbility({ onChange }: { onChange(): void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ForgeOutcome | null>(null);
  const create = async (sameVendor: boolean) => {
    if (busy || text.trim().length < 8) return;
    setBusy(true); setOutcome(null);
    try { setOutcome(await bridge().forge(text.trim(), sameVendor)); }
    catch (e) { setOutcome({ ok: false, status: 'GENERATOR_FAILED', reason: e instanceof Error ? e.message : 'The generator did not answer.' }); }
    setBusy(false); onChange();
  };
  const record = outcome?.record;
  return (
    <section className="plate forge-new" aria-label="Create an ability">
      <h2 className="forge-new__title">Teach Jargonaut something new</h2>
      <p className="dim forge-new__lede">Describe a report or a repeatable file edit. An agent on your subscription writes the ability, a separate call writes its test, and the engine verifies it.</p>
      <form className="forge-new__form" onSubmit={e => { e.preventDefault(); void create(false); }}>
        <input className="input forge-new__input" value={text} disabled={busy} aria-label="What should the ability do"
          placeholder="Count the TODO comments in my source files" onChange={e => setText(e.target.value)} />
        <button type="submit" className="btn btn--primary" disabled={busy || text.trim().length < 8}>{busy ? 'Working…' : 'Create ability'}</button>
      </form>
      {busy ? <p className="small dim" role="status"><Verdict tone="wait">Writing, testing and verifying. About a minute.</Verdict></p> : null}
      {outcome && !busy ? (
        <div className="forge-new__result" role="status">
          <Verdict tone={outcome.ok ? 'ok' : 'bad'}>{outcome.ok ? `Verified: ${record?.title}` : REFUSALS[outcome.status] ?? 'It could not be created.'}</Verdict>
          {outcome.reason ? <p className="small dim selectable">{outcome.reason}</p> : null}
          {record?.verification ? <p className="small muted">{record.verification.checks.filter(c => c.passed).length}/{record.verification.checks.length} checks passed
            {outcome.independence ? ` · test written by ${outcome.independence === 'different-vendor' ? 'a different vendor' : 'a separate call to the same vendor'}` : ''}
            {outcome.calls ? ` · ${outcome.calls.length} model calls, ${Math.round(outcome.calls.reduce((n, c) => n + c.ms, 0) / 1000)}s` : ''}</p> : null}
          {outcome.ok ? <p className="small dim">It is in your library below, waiting for you to add it.</p> : null}
          {outcome.status === 'FIXTURE_AUTHOR_UNAVAILABLE' ? <button className="btn btn--small" onClick={() => void create(true)}>Let Claude write the test too (weaker check)</button> : null}
        </div>
      ) : null}
    </section>
  );
}

/** Everything Jargonaut has learned, with why each one is or is not trusted right now. */
function Library({ records, runs, onChange }: { records: AbilityRecord[]; runs: Record<string, AbilityRuns>; onChange(): void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, AbilityRunResult>>({});
  const start = async (r: AbilityRecord, event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const subpath = String(form.get('subpath') ?? '').trim();
    const params = Object.fromEntries((r.parameters ?? []).flatMap(p => {
      const input = form.get(`param-${p.name}`);
      if (typeof input !== 'string' || input === '') return [];
      const value = p.type === 'boolean' ? input === 'true' : p.type === 'string' ? input : Number(input);
      return [[p.name, value]];
    }));
    const args = { abilityId: r.id, artifactSha256: r.artifactSha256, subpath, params };
    setBusy(r.artifactSha256); setProblem(null);
    if (r.risk === 'reversible') {
      const staged = await act<AbilityPublication>('forge.stage', args);
      if (!staged.ok) setProblem(staged.error ?? 'The engine refused to stage changes.');
    } else {
      const result = await act<AbilityRunResult>('forge.run', args);
      if (result.ok && result.result) setResults(now => ({ ...now, [r.artifactSha256]: result.result! }));
      else setProblem(result.error ?? 'The engine refused.');
    }
    setBusy(null); onChange();
  };
  const run = async (op: 'forge.verify' | 'forge.register', digest: string) => {
    setBusy(digest); setProblem(null);
    const result = await act(op, { artifactSha256: digest });
    if (!result.ok) setProblem(result.error ?? 'The engine refused.');
    setBusy(null); onChange();
  };
  return (
    <Plate title="Ability library" sub="What Jargonaut has learned. An ability runs with no AI once added, and stops being trusted the moment its code, the verifier or the system changes.">
      <ErrorLine error={problem} />
      {!records.length ? <Empty title="Nothing learned yet">Create an ability above and it appears here.</Empty> : null}
      <div className="library">
        {records.map(r => {
          const passed = r.verification?.checks.filter(c => c.passed).length ?? 0;
          const reached = STAGES.indexOf(r.stage as typeof STAGES[number]);
          const log = runs[r.artifactSha256];
          const result = results[r.artifactSha256];
          const mutates = canStageAbility(r);
          const runnable = usable(r) && (r.risk === 'readOnly' || mutates);
          return (
            <article className="library__item" key={r.artifactSha256} data-ability={r.id} data-stage={r.invalid ? 'requalify' : r.stage}>
              <header className="row">
                <span className="ability__title">{r.title}</span>
                <Verdict tone={usable(r) ? 'ok' : r.invalid ? 'bad' : r.stage === 'verified' ? 'wait' : 'idle'}>
                  {usable(r) ? 'Ready' : r.invalid ? 'Needs verifying again' : r.stage === 'verified' ? 'Verified, not added' : 'Not verified'}
                </Verdict>
              </header>
              <p className="dim library__summary">{r.summary}</p>
              <ol className="library__path" aria-label="Lifecycle">
                {STAGES.map((stage, i) => <li key={stage} data-done={!r.invalid && i <= reached ? true : undefined}>{stage}</li>)}
              </ol>
              <dl className="kv selectable">
                <dt>What it can access</dt><dd className="small">{r.risk === 'readOnly' ? 'Reads files in your approved folder. Changes nothing. No network.' : `${r.risk}: ${r.primitives.join(', ')}`}</dd>
                <dt>Why it is trusted</dt><dd className="small">{r.invalid ?? (r.verification ? `${passed}/${r.verification.checks.length} checks by the engine’s own run, ${ago(r.verification.at)}${r.fixtureSha256 ? '; test written without sight of the code' : ''}` : 'Not verified yet.')}</dd>
                <dt>Added by</dt><dd className="small">{r.authorization ? `You, ${ago(r.authorization.at)} (${r.authorization.authority})` : 'Not added'}</dd>
                <dt>Needs AI to run</dt><dd className="small">No</dd>
                {r.generation ? <><dt>Creation</dt><dd className="small">{(r.generation.elapsedMs / 1000).toFixed(1)} s · {r.generation.modelCalls} model calls</dd></> : null}
                <dt>Run history</dt><dd className="small">{mutates ? 'See File changes below.' : log?.runs ? `${log.runs} run${log.runs === 1 ? '' : 's'}${log.failed ? `, ${log.failed} failed` : ''} · last ${ago(log.lastAt)} · ${log.totalMs} ms in total · 0 model calls` : 'Not run yet.'}</dd>
                <dt>Recovery</dt><dd className="small">{r.risk === 'readOnly' ? 'Nothing to undo: it only reads.' : mutates ? 'Roll back unchanged published files from File changes.' : 'See its contract.'}</dd>
                <dt>Artifact</dt><dd className="small"><code>{short(r.artifactSha256)}</code> · v{r.version}</dd>
              </dl>
              <details className="library__history"><summary className="small">History</summary>
                <ul className="small dim selectable">{r.history.map((h, i) => <li key={i}><strong>{h.stage}</strong> · {ago(h.at)} · {h.note}</li>)}</ul>
              </details>
              {result ? (
                <div className="library__result" role="status" aria-label={`Result of ${r.title}`}>
                  <span className="small muted">Ran on <span className="path">{result.scope}</span> in {result.elapsedMs} ms · no AI</span>
                  <dl className="kv selectable">
                    {Object.entries(result.report).filter(([key]) => key !== 'citedPaths').map(([key, value]) => (
                      <Fragment key={key}><dt>{key}</dt><dd>{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></Fragment>
                    ))}
                  </dl>
                  {Array.isArray(result.report.citedPaths) ? <details><summary className="small">Files it used ({result.report.citedPaths.length})</summary>
                    <ul className="small dim selectable">{(result.report.citedPaths as unknown[]).slice(0, 64).map(p => <li key={String(p)}>{String(p)}</li>)}</ul></details> : null}
                </div>
              ) : null}
              {runnable ? <form className="library__inputs" onSubmit={event => void start(r, event)}>
                <label className="small">Subfolder (optional)
                  <input className="input" name="subpath" placeholder="Whole approved folder" maxLength={1024} disabled={busy !== null} />
                </label>
                {(r.parameters ?? []).map(p => <label className="small" key={p.name}>{p.name}
                  {p.type === 'boolean' ? <select className="input" name={`param-${p.name}`} disabled={busy !== null}>
                    <option value="">{p.defaultValue ? `Default (${p.defaultValue})` : 'Default'}</option>
                    <option value="true">True</option><option value="false">False</option>
                  </select> : <input className="input" name={`param-${p.name}`} type={p.type === 'string' ? 'text' : 'number'}
                    step={p.type === 'number' ? 'any' : undefined} maxLength={500} placeholder={p.defaultValue ?? 'Default'} disabled={busy !== null} />}
                  <span className="dim">{p.description}</span>
                </label>)}
                <button className="btn btn--primary" type="submit" disabled={busy !== null}>
                  {busy === r.artifactSha256 ? 'Running…' : mutates ? 'Stage file changes' : 'Run on my approved folder'}
                </button>
              </form> : null}
              <div className="row">
                {r.stage === 'verified' && !r.invalid ? <button className="btn btn--primary" disabled={busy !== null} onClick={() => void run('forge.register', r.artifactSha256)}>Add to my abilities…</button> : null}
                {r.invalid || r.stage !== 'verified' && r.stage !== 'graduated' ? <button className="btn" disabled={busy !== null} onClick={() => void run('forge.verify', r.artifactSha256)}>{busy === r.artifactSha256 ? 'Verifying…' : 'Verify again'}</button> : null}
              </div>
            </article>
          );
        })}
      </div>
    </Plate>
  );
}

type PublicationAction = 'forge.publish' | 'forge.rollback' | 'forge.recover' | 'forge.discard';
const PHASE_LABELS: Record<AbilityPublication['phase'], string> = {
  verified: 'Verified stage', published: 'Published', publishing: 'Interrupted publication',
  rollingBack: 'Interrupted rollback', rolledBack: 'Rolled back', review: 'Needs review', discarded: 'Discarded',
};

function Publications({ rows, error, onChange }: { rows: AbilityPublication[]; error: string | null; onChange(): void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; files: Record<string, string> } | null>(null);
  const execute = async (op: PublicationAction | 'forge.preview', row: AbilityPublication) => {
    setBusy(true); setProblem(null);
    const result = await act<Record<string, string>>(op, { id: row.id, stageDigest: row.stageDigest });
    if (!result.ok) setProblem(result.error ?? 'The engine refused.');
    else if (op === 'forge.preview' && result.result) setPreview({ id: row.id, files: result.result });
    else { setPreview(null); onChange(); }
    setBusy(false);
  };
  if (!rows.length && !error) return null;
  return <Plate title="File changes" sub="Review staged output, then approve publication. Published files can be rolled back while unchanged.">
    <ErrorLine error={problem ?? error} />
    <div className="library">
      {rows.map(row => <article className="library__item" key={row.id}>
        <header className="row"><strong>{row.abilityTitle}</strong><Verdict tone={row.phase === 'review' ? 'bad' : 'idle'}>{PHASE_LABELS[row.phase]}</Verdict></header>
        <p className="small dim selectable">{row.workspace} · {row.elapsedMs} ms · no AI</p>
        <p className="small dim">{row.note}</p>
        <details><summary className="small">Files and folders ({row.changes.length})</summary>
          <ul className="small selectable">{row.changes.map(c => <li key={c.path}>{c.kind === 'directory' ? 'New folder' : c.kind === 'added' ? 'New file' : 'Edit'} · {c.path}</li>)}</ul>
        </details>
        {preview?.id === row.id ? Object.entries(preview.files).map(([path, content]) =>
          <details key={path} open><summary className="small">{path}</summary><pre className="library__preview selectable">{content}</pre></details>) : null}
        <div className="row">
          {row.phase === 'verified' ? <>
            <button className="btn" disabled={busy} onClick={() => void execute('forge.preview', row)}>Preview staged files</button>
            <button className="btn btn--primary" disabled={busy || preview?.id !== row.id} onClick={() => void execute('forge.publish', row)}>Publish changes…</button>
          </> : null}
          {row.phase === 'published' ? <button className="btn" disabled={busy} onClick={() => void execute('forge.rollback', row)}>Roll back…</button> : null}
          {row.phase === 'publishing' || row.phase === 'rollingBack' ? <button className="btn" disabled={busy} onClick={() => void execute('forge.recover', row)}>Recover…</button> : null}
          {row.phase === 'verified' || row.phase === 'rolledBack' ? <button className="btn" disabled={busy} onClick={() => void execute('forge.discard', row)}>Discard stage…</button> : null}
        </div>
      </article>)}
    </div>
  </Plate>;
}
