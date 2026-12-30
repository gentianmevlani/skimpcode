/* The VibeCheck page: check the open project, read what is wrong, hand it to your chat's agent, watch it clear.
 * Ported from the WholeStack app's scan views. Free: no account, no limit, and everything runs on this Mac. */
import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import {
  doctor, findingTotal, FIX_BATCH, fixFirst, fixPrompt, groupBy, hottestFiles, LANES, laneReading, plural, REALITY_LABEL, realityPrompt, SEVERITIES,
  type RealityKind, type RealityReport, type RoastReport, type StructureReport, type VibeExport, type VibeFinding, type VibeIgnore, type VibeResult, type VibeSeverity,
} from '../../../shared/vibecheck';
import { islxDesktop } from './desktop';
import { CodeAtlas3D } from './embeds';
import { errText, type V4Ctx } from './model';
import { ago, Btn, CopyButton, Icon, useDismiss } from './ui';
import { Empty, ViewHeader, ViewTabs } from './workspace-views';
import './vibecheck.css';

/* ---------------- One project's state, kept while you are on another page ---------------- */

const VIEWS = [
  ['overview', 'Overview'],
  ['findings', 'Findings'],
  ['imports', 'Imports'],
  ['structure', 'Structure'],
  ['map', 'Map'],
] as const;
type View = (typeof VIEWS)[number][0];
interface Focus { readonly lane?: string; readonly file?: string }

interface VibeState {
  readonly result: VibeResult | null;
  readonly running: 'full' | 'changed' | null;
  readonly error: string | null;
  /** Findings the last recheck cleared. */
  readonly cleared: number;
  /** Where you were, so a trip to the chat and back does not lose it. */
  readonly view: View;
  readonly focus: Focus;
}
const EMPTY: VibeState = { result: null, running: null, error: null, cleared: 0, view: 'overview', focus: {} };
const states = new Map<string, VibeState>();
const listeners = new Set<() => void>();
const bridge = () => islxDesktop()?.vibecheck;

function put(root: string, patch: Partial<VibeState>): void {
  states.set(root, { ...(states.get(root) ?? EMPTY), ...patch });
  listeners.forEach((l) => l());
}
function show(root: string, result: VibeResult): void {
  const before = states.get(root)?.result;
  put(root, { result, error: null, cleared: before && result.rechecked !== null ? Math.max(0, findingTotal(before) - findingTotal(result)) : 0 });
}

let following = false;
/** Agent turns and watching recheck files on their own; the main process sends each result. */
function follow(): void {
  if (following) return;
  following = true;
  bridge()?.onResult((result) => {
    // The main process resolves symlinks, so match the folder it answered with before.
    for (const [root, state] of states) if (state.result?.root === result.root) show(root, result);
  });
}

async function check(root: string, options: { readonly scope?: 'full' | 'changed'; readonly registryLookups?: boolean } = {}): Promise<void> {
  const vibe = bridge();
  if (!vibe || states.get(root)?.running) return;
  put(root, { running: options.scope ?? 'full', error: null });
  try {
    show(root, await vibe.check(root, options));
  } catch (e) {
    put(root, { error: errText(e) });
  } finally {
    put(root, { running: null });
  }
}

function useVibe(root: string): VibeState {
  return useSyncExternalStore((l) => { listeners.add(l); return () => void listeners.delete(l); }, () => states.get(root) ?? EMPTY);
}

/* ---------------- Page ---------------- */

type OpenFile = (relPath: string) => void;

export function VibeCheckPage({ ctx }: { readonly ctx: V4Ctx }) {
  const root = ctx.snap.project.repoPath;
  const host = useRef(ctx);
  host.current = ctx;
  if (!bridge()) return <Empty icon="shield" title="Code Check runs in the desktop app">It reads the project’s files on your Mac, which a browser cannot do.</Empty>;
  if (!root || root === '.') return <Empty icon="folder" title="Open a project to check it">Code Check reads the source files in the project you have open.</Empty>;
  return <Panel key={root} root={root} project={ctx.snap.project.name} host={host} />;
}

/** `host` is a ref because the workspace context changes with every streamed word, and these lists are long. */
const Panel = memo(function Panel({ root, project, host }: { readonly root: string; readonly project: string; readonly host: RefObject<V4Ctx> }) {
  const vibe = bridge()!;
  const { result, running, error, cleared, view, focus } = useVibe(root);
  const [watching, setWatching] = useState(false);
  const [npm, setNpm] = useState(false);

  useEffect(() => {
    follow();
    let gone = false;
    void vibe.watch(root).then((on) => { if (!gone) setWatching(on); }, () => undefined);
    // Opening the page is the request to check: use the last result, or run the first one.
    const known = states.get(root);
    if (!known?.result && !known?.running) {
      void vibe.last(root).then((last) => {
        if (last) { show(root, last); setNpm(last.registryLookups); } else void check(root);
      }, (e: unknown) => put(root, { error: errText(e) }));
    }
    return () => { gone = true; };
  }, [vibe, root]);

  const openFile: OpenFile = (file) => void host.current.openFileIn(root, file);
  const toast: V4Ctx['toast'] = (message, tone) => host.current.toast(message, tone);
  const draft = (text: string) => host.current.draft(text);
  const fix = (findings: readonly VibeFinding[]) => draft(fixPrompt(findings, project));
  const ignore = (entry: VibeIgnore) =>
    void vibe.ignore(root, entry).then(
      (next) => { put(root, { result: next, cleared: 0 }); toast(`${entry.rule ?? 'Every rule'} is now ignored in ${entry.path}. Undo it in .vibecheck/ignore.`); },
      (e: unknown) => toast(`Could not ignore that: ${errText(e)}`, 'error'),
    );
  const exportAs = (format: VibeExport) =>
    void vibe.export(root, format).then((path) => { if (path) toast(`Saved ${path}`); }, (e: unknown) => toast(`Could not export: ${errText(e)}`, 'error'));
  const toggleWatch = () => void vibe.watch(root, !watching).then(setWatching, (e: unknown) => toast(`Could not watch this project: ${errText(e)}`, 'error'));
  const goto = (next: Focus) => put(root, { view: 'findings', focus: next });

  const total = result ? findingTotal(result) : 0;
  if (!result && error && /does not include Code Check/i.test(error)) {
    return (
      <Empty icon="shield" title="Code Check is not included in this build">
        This build does not include the local Code Check worker.
      </Empty>
    );
  }
  return (
    <div className="v4-surface vc" data-testid="vibecheck">
      <ViewHeader title="Code Check" project={project} actions={<>
        {result && <Btn disabled={running !== null} onClick={() => void check(root, { scope: 'changed', registryLookups: npm })} title="Reread only the files git reports as changed">Recheck changes</Btn>}
        <Btn cls="primary" disabled={running !== null} onClick={() => void check(root, { registryLookups: npm })} testId="vibecheck-run">{result ? 'Check all' : 'Check project'}</Btn>
        <Options watching={watching} onWatch={toggleWatch} npm={npm} onNpm={() => setNpm((on) => !on)} canExport={Boolean(result)} onExport={exportAs} />
      </>}>
        <p className="vc-status" role="status">
          {running ? (
            <><span className="vc-spin" aria-hidden="true" />{running === 'full' ? 'Checking every source file…' : 'Rechecking changed files…'}</>
          ) : result ? (
            <>
              <b>{plural(total, 'finding')}</b>
              <span>{result.rechecked === null ? `${plural(result.files, 'file')} checked` : `${plural(result.rechecked, 'file')} rechecked`} {agoText(result.ranAt)}</span>
              {cleared ? <span className="vc-good">{plural(cleared, 'finding')} cleared</span> : null}
              {watching ? <span>Watching</span> : null}
            </>
          ) : <span>Not checked yet</span>}
        </p>
      </ViewHeader>
      <ViewTabs label="Code Check views" prefix="vibecheck" items={VIEWS} current={view} select={id => put(root, { view: id, focus: {} })} />

      {error ? (
        <p className="vc-alert" role="alert">
          <b>The check did not finish.</b> {error} {result ? 'These are the results from before.' : ''}
        </p>
      ) : null}

      {view === 'map' ? (
        <div className="vc-map" role="tabpanel" aria-label="Map"><CodeAtlas3D root={root} onOpen={(r) => void host.current.openProject(r)} /></div>
      ) : (
        <div className="vc-body" role="tabpanel" aria-label={VIEWS.find(([id]) => id === view)![1]}>
          {view === 'imports' ? <Imports root={root} openFile={openFile} onFix={(list) => draft(realityPrompt(list, project))} /> : null}
          {view === 'structure' ? <Structure root={root} openFile={openFile} draft={draft} /> : null}
          {view === 'overview' || view === 'findings' ? (
            !result ? (
              running || !error ? (
                <Empty icon="shield" title="Reading your code">Code Check looks for what AI-written code gets wrong: made-up packages, leaked keys, swallowed errors, unfinished functions. Nothing leaves this Mac.</Empty>
              ) : null
            ) : view === 'overview' ? (
              <Overview root={root} result={result} openFile={openFile} goto={goto} fix={fix} />
            ) : (
              <Findings key={`${focus.lane ?? ''}|${focus.file ?? ''}`} result={result} focus={focus} clearFocus={() => put(root, { focus: {} })} openFile={openFile} fix={fix} ignore={ignore} busy={running !== null} project={project} />
            )
          ) : null}
        </div>
      )}
    </div>
  );
});

const agoText = (iso: string) => { const t = ago(iso); return t === 'now' ? 'just now' : `${t} ago`; };

function Options({ watching, onWatch, npm, onNpm, canExport, onExport }: {
  readonly watching: boolean; readonly onWatch: () => void; readonly npm: boolean; readonly onNpm: () => void; readonly canExport: boolean; readonly onExport: (f: VibeExport) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, ref, () => setOpen(false));
  return (
    <div className="vc-options" ref={ref}>
      <button type="button" className="icon-btn" aria-label="Code Check options" title="Options" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Icon name="dots" /></button>
      {open ? (
        <div className="vc-menu" role="group" aria-label="Code Check options">
          <label>
            <input type="checkbox" checked={watching} onChange={onWatch} />
            <span><b>Recheck when files change</b><small>A few seconds after you or an agent saves.</small></span>
          </label>
          <label>
            <input type="checkbox" checked={npm} onChange={onNpm} />
            <span><b>Ask npm if packages exist</b><small>Sends the names of undeclared packages to npm on the next check. Off, nothing leaves this Mac.</small></span>
          </label>
          <p>Export every finding</p>
          <div>
            {([['markdown', 'Markdown'], ['sarif', 'SARIF'], ['json', 'JSON']] as const).map(([format, label]) => (
              <Btn key={format} cls="small" disabled={!canExport} onClick={() => { setOpen(false); onExport(format); }}>{label}</Btn>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** Engine text marks code with backticks. */
const Ticked = ({ text }: { readonly text: string }) => {
  const parts = text.split('`');
  return <>{parts.length % 2 ? parts.map((part, i) => (i % 2 ? <code key={i}>{part}</code> : part)) : text}</>;
};
const Sev = ({ s }: { readonly s: VibeSeverity }) => <span className={`vc-sev is-${s}`}>{s}</span>;

function Bar({ value, max, worst }: { readonly value: number; readonly max: number; readonly worst: VibeSeverity | null }) {
  return <span className="vc-track" aria-hidden="true"><i className={`is-${worst ?? 'none'}`} style={{ width: `${max ? (value / max) * 100 : 0}%` }} /></span>;
}

/* ---------------- Overview ---------------- */

function Overview({ root, result, openFile, goto, fix }: { readonly root: string; readonly result: VibeResult; readonly openFile: OpenFile; readonly goto: (f: Focus) => void; readonly fix: (f: readonly VibeFinding[]) => void }) {
  const lanes = LANES.map((lane) => ({ lane, ...laneReading(result, lane) }));
  const files = useMemo(() => hottestFiles(result.findings), [result]);
  const fixes = useMemo(() => fixFirst(result.findings), [result]);
  const [roast, setRoast] = useState<RoastReport | string | null>(null);
  const { score, grade, reducers } = result.health;
  const most = Math.max(...lanes.map((l) => l.total));

  return (
    <div className="vc-overview">
      <section className="vc-health" aria-label="Health">
        {/* With no files read there is nothing to grade: the engine's 0 and F mean "no evidence". */}
        {result.files > 0 && <div className={`vc-gauge is-${score >= 80 ? 'good' : score >= 60 ? 'fair' : 'poor'}`} role="img" aria-label={`Health ${grade}, ${Math.round(score)} of 100`}>
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="45" />
            <circle cx="50" cy="50" r="45" pathLength="100" strokeDasharray={`${score} 100`} transform="rotate(-90 50 50)" />
          </svg>
          <b>{grade}</b>
          <span>{Math.round(score)} / 100</span>
        </div>}
        <div>
          {findingTotal(result) ? <dl className="vc-counts">
            {SEVERITIES.map((s) => <div key={s} className={result.bySeverity[s] ? `is-${s}` : undefined}><dt>{s}</dt><dd>{result.bySeverity[s].toLocaleString('en-US')}</dd></div>)}
          </dl> : <strong>{result.files ? 'No findings in checked files' : 'No code to check yet'}</strong>}
          <p className="vc-note">
            {reducers.length ? `Pulled down most by ${reducers.slice(0, 2).map((r) => r.label).join(' and ')}. ` : ''}
            {result.baselineAt ? `${plural(result.newCount, 'finding')} new since the check ${agoText(result.baselineAt)}. ` : ''}
            {result.suppressed ? `${result.suppressed} ignored.` : ''}
          </p>
        </div>
      </section>

      {result.failures.length > 0 && <p className="vc-alert" role="status">{plural(result.failures.length, 'check')} could not finish. See Diagnostics below.</p>}
      {findingTotal(result) > 0 && <>
        <section aria-labelledby="vc-fix-first">
          <h3 id="vc-fix-first">Fix first</h3>
          {fixes.length ? (
            <ul className="vc-fixes">
              {fixes.map((f) => {
                const first = f.findings[0]!;
                return (
                  <li key={f.suggestion}>
                    <Sev s={f.severity} />
                    <div>
                      <p><Ticked text={f.suggestion} /></p>
                      <button type="button" className="vc-loc" onClick={() => openFile(first.file)} title={`Open ${first.file}`}>{first.file}:{first.line}</button>
                      {f.findings.length > 1 ? <small> and {f.findings.length - 1} more</small> : null}
                    </div>
                    <Btn cls="small" onClick={() => fix(f.findings)} title="Puts the fix in your chat for you to send">Fix {f.findings.length > 1 ? Math.min(f.findings.length, FIX_BATCH) : ''}</Btn>
                  </li>
                );
              })}
            </ul>
          ) : <p className="vc-note">Review individual findings for context.</p>}
        </section>

        <section aria-labelledby="vc-lanes">
          <h3 id="vc-lanes">Checks by category</h3>
          <ul className="vc-bars">
            {lanes.map(({ lane, total, worst }) => (
              <li key={lane.id}>
                <button type="button" onClick={() => goto({ lane: lane.id })} disabled={!total} title={lane.blurb}>
                  <span>{lane.label}</span><Bar value={total} max={most} worst={worst} /><b>{total.toLocaleString('en-US')}</b>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="vc-files">
          <h3 id="vc-files">Files with findings</h3>
          {files.length ? (
            <ul className="vc-bars is-files">
              {files.map((f) => (
                <li key={f.file}>
                  <button type="button" onClick={() => goto({ file: f.file })} title={`Show the findings in ${f.file}`}>
                    <span><bdi>{f.file}</bdi></span><Bar value={f.weight} max={files[0]!.weight} worst={f.worst} /><b>{f.count}</b>
                  </button>
                </li>
              ))}
            </ul>
          ) : <p className="vc-note">No findings in the files it read.</p>}
        </section>

      </>}
      <details className="view-more">
        <summary>Diagnostics</summary>
        <ul className="vc-doctor">
          {doctor(result).map((line) => (
            <li key={line.id} className={`is-${line.status}`}>
              <Icon name={line.status === 'pass' ? 'checkcircle' : 'warning'} />
              <div><b>{line.label}</b><small>{line.detail}</small></div>
              {line.lane ? <Btn cls="small" onClick={() => goto({ lane: line.lane! })}>Show</Btn> : null}
            </li>
          ))}
        </ul>
      </details>

      <details className="view-more">
        <summary>Project roast</summary>
        {roast === null ? (
          <p className="vc-note vc-ask">The same findings, with less tact. <Btn cls="small" onClick={() => void bridge()!.roast(root).then(setRoast, (e: unknown) => setRoast(errText(e)))}>Roast this project</Btn></p>
        ) : typeof roast === 'string' ? <p className="vc-alert">{roast}</p> : (
          <div className="vc-roast">
            <p>{roast.verdict}</p>
            <ul>{roast.areas.map((a) => <li key={a.key}><b>{a.label}</b> <span>{a.line}</span></li>)}</ul>
          </div>
        )}
      </details>
      <p className="vc-note vc-foot">These are static checks. A quiet result does not prove the app runs.</p>
    </div>
  );
}

/* ---------------- Findings ---------------- */

const SHOWN_GROUPS = 25;
const SHOWN_ROWS = 8;
const GROUPS = { file: 'File', engine: 'Check', severity: 'Severity' } as const;

function Findings({ result, focus, clearFocus, openFile, fix, ignore, busy, project }: {
  readonly result: VibeResult; readonly focus: Focus; readonly clearFocus: () => void; readonly openFile: OpenFile; readonly fix: (f: readonly VibeFinding[]) => void;
  readonly ignore: (entry: VibeIgnore) => void; readonly busy: boolean; readonly project: string;
}) {
  const [severity, setSeverity] = useState<VibeSeverity | ''>('');
  const [engine, setEngine] = useState('');
  const [group, setGroup] = useState<keyof typeof GROUPS>('file');
  const [query, setQuery] = useState('');
  const [newOnly, setNewOnly] = useState(false);
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [wide, setWide] = useState<ReadonlySet<string>>(new Set());
  const [limit, setLimit] = useState(SHOWN_GROUPS);
  const lane = LANES.find((l) => l.id === focus.lane);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return result.findings.filter((f) =>
      (!severity || f.severity === severity) && (!engine || f.engine === engine) && (!lane || lane.engines.includes(f.engine)) && (!focus.file || f.file === focus.file) &&
      (!newOnly || f.isNew) && (!q || `${f.file} ${f.message} ${f.rule ?? ''}`.toLowerCase().includes(q)));
  }, [result, severity, engine, lane, focus.file, newOnly, query]);
  const groups = useMemo(() => [...groupBy(list, (f) => f[group])], [list, group]);

  return (
    <div className="vc-findings">
      <div className="vc-filters" role="group" aria-label="Filter findings">
        <input type="search" placeholder="Filter by file, rule or text" aria-label="Filter by file, rule or text" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Severity" value={severity} onChange={(e) => setSeverity(e.target.value as VibeSeverity | '')}>
          <option value="">Any severity</option>
          {SEVERITIES.map((s) => <option key={s} value={s}>{s} ({result.bySeverity[s]})</option>)}
        </select>
        <select aria-label="Check" value={engine} onChange={(e) => setEngine(e.target.value)}>
          <option value="">Every check</option>
          {Object.keys(result.byEngine).sort().map((id) => <option key={id} value={id}>{id} ({result.byEngine[id]})</option>)}
        </select>
        <select aria-label="Group by" value={group} onChange={(e) => setGroup(e.target.value as keyof typeof GROUPS)}>
          {Object.entries(GROUPS).map(([id, label]) => <option key={id} value={id}>By {label.toLowerCase()}</option>)}
        </select>
        {result.baselineAt ? <label><input type="checkbox" checked={newOnly} onChange={(e) => setNewOnly(e.target.checked)} /> New only</label> : null}
      </div>
      <div className="vc-listhead">
        <span>{list.length === findingTotal(result) ? plural(list.length, 'finding') : `${list.length.toLocaleString('en-US')} of ${plural(findingTotal(result), 'finding')}`}</span>
        {lane || focus.file ? (
          <button type="button" className="tag" onClick={clearFocus} aria-label={`Stop showing only ${lane?.label ?? focus.file}`}>{lane?.label ?? focus.file}<Icon name="x" /></button>
        ) : null}
        <span className="stretch" />
        {list.length ? (
          <Btn cls="small primary" icon="spark" onClick={() => fix(list)} title="Puts these in your chat for you to send" testId="vibecheck-fix-all">
            Fix {list.length > FIX_BATCH ? `the first ${FIX_BATCH}` : list.length > 1 ? `all ${list.length}` : 'it'} with agent
          </Btn>
        ) : null}
      </div>

      {groups.length ? groups.slice(0, limit).map(([key, items]) => (
        <section key={key} className="vc-group">
          <h3>
            {group === 'file' ? <button type="button" className="vc-loc" onClick={() => openFile(key)} title={`Open ${key}`}>{key}</button> : group === 'severity' ? <Sev s={key as VibeSeverity} /> : key}
            <small>{items.length}</small>
          </h3>
          <ul>
            {(wide.has(key) ? items : items.slice(0, SHOWN_ROWS)).map((f, i) => {
              const id = `${f.fingerprint}:${f.line}:${i}`;
              return <Finding key={id} f={f} showFile={group !== 'file'} open={openRow === id} toggle={() => setOpenRow((cur) => (cur === id ? null : id))} openFile={openFile} fix={fix} ignore={ignore} busy={busy} project={project} />;
            })}
          </ul>
          {items.length > SHOWN_ROWS && !wide.has(key) ? <button type="button" className="v4-link" onClick={() => setWide((s) => new Set(s).add(key))}>Show all {items.length}</button> : null}
        </section>
      )) : <p className="vc-note">{findingTotal(result) ? 'Nothing matches these filters.' : 'No findings in the files it read.'}</p>}
      {groups.length > limit ? <Btn cls="small" onClick={() => setLimit((n) => n + SHOWN_GROUPS)}>Show more ({groups.length - limit} left)</Btn> : null}
      {result.truncated ? <p className="vc-note">{plural(result.truncated, 'less serious finding')} not listed here. The counts and exports include them.</p> : null}
    </div>
  );
}

function Finding({ f, showFile, open, toggle, openFile, fix, ignore, busy, project }: {
  readonly f: VibeFinding; readonly showFile: boolean; readonly open: boolean; readonly toggle: () => void; readonly openFile: OpenFile; readonly fix: (f: readonly VibeFinding[]) => void;
  readonly ignore: (entry: VibeIgnore) => void; readonly busy: boolean; readonly project: string;
}) {
  return (
    <li className={`vc-finding${open ? ' is-open' : ''}`}>
      <button type="button" className="vc-row" onClick={toggle} aria-expanded={open}>
        <Sev s={f.severity} />
        <span className="vc-msg">{f.isNew ? <em>new</em> : null}<Ticked text={f.message} /></span>
        <code>{showFile ? `${f.file}:${f.line}` : `line ${f.line}`}</code>
      </button>
      {open ? (
        <div className="vc-detail">
          {f.evidence ? <pre>{f.evidence}</pre> : null}
          {f.suggestion ? <p><Ticked text={f.suggestion} /></p> : null}
          <small>{f.engine}{f.rule ? ` · ${f.rule}` : ''} · {Math.round(f.confidence * 100)}% sure</small>
          <div>
            <Btn cls="small primary" icon="spark" onClick={() => fix([f])} title="Puts this in your chat for you to send">Fix with agent</Btn>
            <Btn cls="small" onClick={() => openFile(f.file)}>Open file</Btn>
            <CopyButton className="btn small" label="Copy the fix prompt" text={() => fixPrompt([f], project)}>Copy prompt</CopyButton>
            {f.rule ? <Btn cls="small" disabled={busy} onClick={() => ignore({ path: f.file, rule: f.rule! })} title={`Adds ${f.rule} for ${f.file} to .vibecheck/ignore`}>Ignore rule here</Btn> : null}
            <Btn cls="small" disabled={busy} onClick={() => ignore({ path: f.file })} title={`Adds ${f.file} to .vibecheck/ignore`}>Ignore file</Btn>
          </div>
        </div>
      ) : null}
    </li>
  );
}

/* ---------------- Imports and structure: one read each, when opened ---------------- */

/** Reads on first open and again on request. */
function useReport<T>(read: () => Promise<T>): { readonly report: T | null; readonly error: string | null; readonly running: boolean; readonly again: () => void } {
  const [state, setState] = useState<{ report: T | null; error: string | null; running: boolean }>({ report: null, error: null, running: true });
  const [nonce, setNonce] = useState(0);
  const now = useRef(read);
  now.current = read;
  useEffect(() => {
    let gone = false;
    setState((s) => ({ ...s, error: null, running: true }));
    now.current().then(
      (report) => { if (!gone) setState({ report, error: null, running: false }); },
      (e: unknown) => { if (!gone) setState((s) => ({ ...s, error: errText(e), running: false })); },
    );
    return () => { gone = true; };
  }, [nonce]);
  return { ...state, again: () => setNonce((n) => n + 1) };
}

function ReportHead({ text, running, again, children }: { readonly text: string; readonly running: boolean; readonly again: () => void; readonly children?: ReactNode }) {
  return (
    <div className="vc-listhead" role="status">
      <span>{running ? <><span className="vc-spin" aria-hidden="true" />Reading…</> : text}</span>
      <span className="stretch" />
      <Btn cls="small" disabled={running} onClick={again}>Read again</Btn>
      {children}
    </div>
  );
}

function Imports({ root, openFile, onFix }: { readonly root: string; readonly openFile: OpenFile; readonly onFix: (f: RealityReport['findings']) => void }) {
  const { report, error, running, again } = useReport(() => bridge()!.reality(root));
  const [kind, setKind] = useState<RealityKind | null>(null);
  const [limit, setLimit] = useState(60);
  const list = report?.findings.filter((f) => !kind || f.kind === kind) ?? [];
  return (
    <div className="vc-findings">
      <ReportHead running={running} again={again} text={report ? (report.findings.length ? `${plural(report.findings.length, 'import')} of ${report.importsChecked.toLocaleString('en-US')} need a look` : `All ${plural(report.importsChecked, 'import')} point at something real`) : 'Imports not read'}>
        {list.length && !running ? <Btn cls="small primary" icon="spark" onClick={() => onFix(list)}>Fix {list.length > FIX_BATCH ? `the first ${FIX_BATCH}` : ''} with agent</Btn> : null}
      </ReportHead>
      {error ? <p className="vc-alert" role="alert"><b>Could not read the imports.</b> {error}</p> : null}
      <p className="vc-note">AI writes imports for packages, files and names that do not exist. This checks each one against package.json, node_modules and the files on disk.</p>
      {report && report.findings.length ? (
        <div className="vc-kinds" role="group" aria-label="Show">
          {(Object.keys(REALITY_LABEL) as RealityKind[]).filter((k) => report.byKind[k]).map((k) => (
            <button key={k} type="button" className={`tag${kind === k ? ' accent' : ''}`} aria-pressed={kind === k} onClick={() => setKind((cur) => (cur === k ? null : k))}>{REALITY_LABEL[k]} {report.byKind[k]}</button>
          ))}
        </div>
      ) : null}
      <ul className="vc-imports">
        {list.slice(0, limit).map((f) => (
          <li key={f.id}>
            <p><Sev s={f.severity} /><code>{f.name ? `${f.name} from ${f.specifier}` : f.specifier}</code><button type="button" className="vc-loc" onClick={() => openFile(f.file)} title={`Open ${f.file}`}>{f.file}:{f.line}</button></p>
            <p><Ticked text={f.why} /></p>
            <small><Ticked text={f.fix} /></small>
          </li>
        ))}
      </ul>
      {list.length > limit ? <Btn cls="small" onClick={() => setLimit(list.length)}>Show all {list.length}</Btn> : null}
      {report?.note ? <p className="vc-note">{report.note}</p> : null}
      {report?.truncated ? <p className="vc-note">The project has more files than one read covers, so this list is partial.</p> : null}
      {report?.failures.length ? <p className="vc-alert">{plural(report.failures.length, 'part')} could not be checked, so {report.failures.length === 1 ? 'it is' : 'they are'} unknown, not clean: {report.failures.slice(0, 5).join('; ')}</p> : null}
    </div>
  );
}

function Structure({ root, openFile, draft }: { readonly root: string; readonly openFile: OpenFile; readonly draft: (text: string) => void }) {
  const { report, error, running, again } = useReport<StructureReport>(() => bridge()!.structure(root));
  const name = (id: string) => report?.sections.find((s) => s.id === id)?.name ?? id;
  return (
    <div className="vc-findings">
      <ReportHead running={running} again={again} text={report ? `${plural(report.sections.length, 'part')}, ${plural(report.totals.files, 'file')}, ${plural(report.totals.lines, 'line')}` : 'Structure not read'} />
      {error ? <p className="vc-alert" role="alert"><b>Could not read the structure.</b> {error}</p> : null}
      {report ? (
        <>
          {report.cycles.length ? (
            <section>
              <h3>Depend on each other in a loop</h3>
              <ul className="vc-plain">{report.cycles.map((c) => <li key={c.join()}>{c.map(name).join(' → ')}</li>)}</ul>
            </section>
          ) : null}
          {report.largeFiles.length ? (
            <section>
              <h3>Files worth splitting</h3>
              <ul className="vc-plain">
                {report.largeFiles.slice(0, 12).map((f) => (
                  <li key={f.file}>
                    <div>
                      <button type="button" className="vc-loc" onClick={() => openFile(f.file)} title={`Open ${f.file}`}>{f.file}</button>
                      <small>{plural(f.lines, 'line')}{f.splitPoints.length ? `. Biggest pieces: ${f.splitPoints.slice(0, 3).map((p) => `${p.name} (${p.lines})`).join(', ')}` : ''}</small>
                    </div>
                    <Btn cls="small" onClick={() => draft(splitPrompt(f))} title="Puts the split in your chat for you to send">Split</Btn>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {report.plan.length || report.notes.length ? (
            <section>
              <h3>Repo surgeon</h3>
              <ul className="vc-plain">
                {report.notes.map((n) => <li key={n.id}><div><b>{n.title}</b>{n.detail ? <small><Ticked text={n.detail} /></small> : null}</div></li>)}
                {report.plan.map((s) => (
                  <li key={s.id}>
                    <div><b>{s.title}</b><small><Ticked text={s.description} /></small></div>
                    <Btn cls="small" onClick={() => draft(`${s.title}\n\n${s.description}\n\nStart by explaining what you would change and why. Keep behaviour the same.`)}>Ask agent</Btn>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <section>
            <h3>{report.basis === 'workspaces' ? 'Packages' : 'Folders'}</h3>
            <ul className="vc-plain">
              {report.sections.map((s) => (
                <li key={s.id}>
                  <div>
                    <b>{s.name}</b>
                    <small>{plural(s.files, 'file')}, {plural(s.lines, 'line')}{s.dependsOn.length ? `. Uses ${s.dependsOn.map(name).join(', ')}` : ''}{s.usedBy.length ? `. Used by ${s.usedBy.map(name).join(', ')}` : ''}</small>
                  </div>
                </li>
              ))}
            </ul>
          </section>
          {report.note ? <p className="vc-note">{report.note}</p> : null}
          {report.truncated ? <p className="vc-note">The project has more files than one read covers, so these numbers are partial.</p> : null}
        </>
      ) : null}
    </div>
  );
}

const splitPrompt = (f: StructureReport['largeFiles'][number]): string =>
  `Split ${f.file} (${f.lines} lines) into smaller files without changing behaviour.${f.splitPoints.length ? `\n\nLargest pieces:\n${f.splitPoints.slice(0, 6).map((p) => `- ${p.name} (${p.kind}, line ${p.line}, ${p.lines} lines)`).join('\n')}` : ''}\n\nMove only what belongs together, update every import, and run the project's checks afterwards.`;
