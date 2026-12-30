import { useEffect, useMemo, useState } from 'react';
import type { StdlibPreview, DarwinShadowBridge, DarwinShadowPreview, DarwinShadowState } from '../../../islx/shared/types';
import { Btn, CopyButton, Switch } from './ui';

const explanations: Record<string, string> = {
  ALREADY_PASSING: 'All supplied examples pass. No repair needed.',
  NO_SPEC: 'Choose a file with a signed guard or a matching ISLX contract and at least two distinct examples.',
  NO_VERIFIED_CANDIDATE: 'No candidate passed every check. No change proposed.',
  ABSTAIN_AMBIGUOUS: 'Possible fixes disagree. Add a test for the input below.',
  SEARCH_LIMIT: 'Search limit reached. Narrow the group or add a more specific check.',
  UNSUPPORTED_GRAPH: 'Check the signed dependency list. Only local, static JS and TS imports are supported.',
  MODULE_UNVERIFIED: 'Could not replay this group safely. Check its exports, return values and runtime limits.',
  INVALID_GUARDS: 'Could not verify the guard set. Check signatures and supported probe types, then re-enable the lab.',
  SIGNER_REVOKED: 'A guard signer was revoked. Ratchet blocks all checked edits while enforced. Review trust and reload the lab.',
  UNSAFE_PATH: 'Use an unlinked, project-relative JavaScript or TypeScript file.',
  AUTHORITY_DENIED: 'This workspace does not allow reading that file or its contract.',
  UNSUPPORTED_SOURCE: 'Choose one named exported function returning a supported scalar expression.',
  UNSUPPORTED_CONTRACT: 'Choose a standalone function with one .islx.json or .contract.json file.',
  SOURCE_UNAVAILABLE: 'File is missing or empty.',
  GUARD_TARGET_MISSING: 'The export named by this guard is missing.',
  CONTRACT_PROOF_UNAVAILABLE: 'Formal contract proofs require both Z3 and cvc5 solvers on this Mac. Bounded example checks still run without them.',
  DUAL_SOLVER_UNAVAILABLE: 'Verified layout proofs require both Z3 and cvc5 solvers on this Mac.',
  CHROME_UNAVAILABLE: 'Visual layout previews require Google Chrome on this Mac.',
  PROJECT_EXPIRED: 'Reopen the project to renew the session.',
  STALE: 'The project changed during verification. Check the current file again.',
  WORKSPACE_BUSY: 'Another check is in progress. Try again shortly.',
};

function display(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(display).join(',') + ']';
  if (value && typeof value === 'object') {
    if ('__darwinTag' in value) return String(value.__darwinTag);
    return '{' + Object.entries(value).map(([k,v]) => JSON.stringify(k) + ':' + display(v)).join(',') + '}';
  }
  if (Object.is(value, -0)) return '-0';
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

const routeLabels: Record<DarwinShadowPreview['route'], string> = {
  algebra: 'Local search', learned: 'Reused skill', composed: 'Skill + local edit', history: 'Rechecked signed history',
  module: 'Module search',
};

function Preview({ result }: { result: DarwinShadowPreview }) {
  const { witness } = result;
  return (
    <div className="repair-result" role="status">
      {result.changes ? <>
        <b>{result.necessaryFiles} required {result.necessaryFiles === 1 ? 'edit' : 'edits'} across {result.moduleCount} checked modules</b>
        <p>Removing any one edit brought back a failing check.</p>
        {result.changes.map(change => <div key={change.path}>
          <b>{change.path} · line {change.line}, column {change.column}</b>
          <pre>{change.before && <><del>− {change.before}</del>{'\n'}</>}<ins>+ {change.after.trimEnd()}</ins></pre>
        </div>)}
      </> : <>
        <b>{result.filePath}</b>
        <pre><del>− {result.beforeExpression}</del>{'\n'}<ins>+ {result.afterExpression}</ins></pre>
      </>}
      <p>{witness.file && <>{witness.file} · {witness.exportName} · </>}Input <code>{display(witness.args)}</code>{' '}
        {witness.threw ? 'threw an exception' : <>returned <code>{display(witness.actual)}</code></>}.
        {' '}Expected <code>{display(witness.expected)}</code>.</p>
      <div className="repair-controls">
        <span>{result.tier === 'PROVEN_DUAL_SMT'
          ? 'Dual SMT · ' + result.parityTests + ' Wasm checks'
          : result.tier === 'MODULE_PROBES'
            ? result.tests + ' pinned checks · ' + result.failedBefore + ' failed before'
            : result.tests + ' pinned checks · bounded replay'}
          {' · '}{routeLabels[result.route]} · Preview only</span>
        {result.patch
          ? <CopyButton text={() => result.patch!} className="btn small" label="Copy patch">Copy patch</CopyButton>
          : <CopyButton text={() => result.afterExpression} className="btn small" label="Copy expression">Copy expression</CopyButton>}
      </div>
    </div>
  );
}

export function RepairLabPanel({ project, bridge, files = [] }: {
  project: string;
  bridge?: DarwinShadowBridge | null;
  files?: readonly string[];
}) {
  const [state, setState] = useState<DarwinShadowState | null>(null);
  const [pack, setPack] = useState<StdlibPreview | null>(null);
  const [path, setPath] = useState('');
  const [result, setResult] = useState<DarwinShadowPreview | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const ready = bridge?.darwinShadowSetEnforced && bridge;
  const choices = useMemo(() => {
    const sidecars = new Set<string>();
    for (const file of files) {
      const base = file.replace(/\.(islx|contract)\.json$/i, '');
      if (file === base) continue;
      sidecars.add(base);
      sidecars.add(base.replace(/^(?:\.islx\/contracts|contracts|specs)\//, ''));
    }
    const extension = /\.[cm]?[jt]s$/i;
    return files.filter(file => extension.test(file) &&
      (sidecars.has(file) || sidecars.has(file.replace(extension, '')))).slice(0, 50);
  }, [files]);
  const defaultPath = choices[0] ?? '';
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void ready.darwinShadowState(project).then(next => {
      if (cancelled) return;
      setState(next);
      setPath(next.ratchet.targets[0] ?? defaultPath);
    }).catch(() => {
      if (!cancelled) setMessage('Could not load this project. Reopen it and try again.');
    });
    return () => { cancelled = true; };
  }, [project, ready, defaultPath]);

  if (!ready) return <p className="v4-set-note">Repair Lab requires the desktop workspace.</p>;
  if (!state) return <p role="status" className="v4-set-note">{message || 'Loading workspace…'}</p>;

  async function run(action: 'enable' | 'enforce' | 'stdlib' | 'preview' | 'refresh') {
    if (!ready || !state || busy) return;
    setBusy(true);
    setMessage('');
    setPack(null);
    setResult(null);
    try {
      if (action === 'stdlib' && ready.previewVerifiedStdlib) {
        setPack(await ready.previewVerifiedStdlib(project));
        return;
      }
      if (action === 'preview') {
        const response = await ready.darwinShadowPreview({ filePath: path.trim() }, project);
        setState(response.state);
        if (response.ok) setResult(response.preview);
        else {
          const detail = response.witness?.outputs ? ' ' + display(response.witness.args) +
            ' produced ' + response.witness.outputs.map(display).join(' and ') + '.' : '';
          setMessage((explanations[response.code] ?? 'Check stopped (' + response.code + ').') + detail);
        }
        return;
      }
      const next = action === 'enable' ? await ready.darwinShadowSetEnabled(!state.enabled, project)
        : action === 'enforce' ? await ready.darwinShadowSetEnforced(!state.enforced, project)
        : await ready.darwinShadowState(project);
      setState(next);
      if (action === 'enable' || !path) setPath(next.ratchet.targets[0] ?? defaultPath);
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err ?? '');
      const knownKey = Object.keys(explanations).find((key) => text.includes(key));
      if (knownKey) {
        setMessage(explanations[knownKey]!);
      } else if (/Executable doesn't exist|chrome|chromium/i.test(text)) {
        setMessage(explanations.CHROME_UNAVAILABLE!);
      } else {
        setMessage('Could not finish the check. Refresh the current workspace.');
      }
    } finally { setBusy(false); }
  }

  const { counts, ratchet } = state;
  return (
    <div data-darwin-shadow-panel="true">
      <div className="v4-set-row">
        <div className="v4-set-label">
          <b>Darwin previews</b>
          <small>Check fixes locally using verified edits and this project’s signed history. Turning this off clears session guards and skills.</small>
        </div>
        <Switch on={state.enabled} disabled={busy} label="Enable Repair Lab" onToggle={() => void run('enable')} />
      </div>
      {state.enabled && <>
        <div className="v4-set-row">
          <div className="v4-set-label">
            <b>Enforce Ratchet</b>
            <small>Block checked edits that break pinned examples. Applies to this project session only.</small>
          </div>
          <Switch on={state.enforced} disabled={busy || counts.invalidGuards > 0}
            label="Enforce Ratchet" onToggle={() => void run('enforce')} />
        </div>
        {counts.invalidGuards > 0 && <p role="alert" className="v4-set-note">{explanations.INVALID_GUARDS}</p>}
        {counts.revokedSigners > 0 && <p role="alert" className="v4-set-note">{explanations.SIGNER_REVOKED}</p>}
        <div className="v4-set-metrics">
          <div><small>Guards</small><b>{counts.activeGuards + counts.localGuards}</b><span>{counts.localGuards} learned here</span></div>
          <div><small>Verified reuses</small><b>{state.reuseCounts.totalReuses}</b><span>{state.reuseCounts.history} from history · {state.reuseCounts.composed} combined</span></div>
          <div><small>Previews</small><b>{state.verifiedPreviews}</b><span>{state.rollingTelemetry.abstainAmbiguousWitnesses.count} ambiguous</span></div>
          <div><small>Blocked edits</small><b>{ratchet.blocked}</b><span>{state.enforced ? 'Enforcing' : 'Preview only'}</span></div>
        </div>
        <div className="v4-set-row">
          <div className="v4-set-label">
            <b>Ascension skill library</b>
            <small>{counts.active} active · {counts.archived} archived · {counts.invalidated} invalidated · {counts.pendingGuards} pending guards · {counts.revokedGuards} revoked</small>
          </div>
          <Btn cls="small" onClick={() => void run('refresh')} disabled={busy}>Refresh</Btn>
        </div>
        {ready.previewVerifiedStdlib && <>
          <div className="v4-set-row">
            <div className="v4-set-label">
              <b>Verified Stdlib Pack</b>
              <small>Check islx-preview.json locally. No project scripts run or files change.</small>
            </div>
            <Btn cls="small" testId="stdlib-preview" disabled={busy || counts.invalidGuards > 0}
              onClick={() => void run('stdlib')}>Preview pack</Btn>
          </div>
          {pack && <div className="repair-result" role="status">
            <b>{pack.code === 'NO_MANIFEST' ? 'Add islx-preview.json at the project root to select inputs.'
              : pack.code === 'ALREADY_PASSING' ? 'All sampled states passed.'
              : 'Signed pack · Preview only'}</b>
            {pack.states && <p>{pack.failures} failing states before · {pack.states}/{pack.states} passed after</p>}
            <div style={{display:'flex', gap:12}}>
              {pack.images.map((image,i) => <figure key={i} style={{margin:0, minWidth:0, flex:1}}>
                <figcaption>{i ? 'After' : 'Before'}</figcaption>
                <img src={image} alt={i ? 'Proposed mobile layout' : 'Original mobile layout'} style={{width:'100%'}} />
              </figure>)}
            </div>
            {pack.patch && <pre>{pack.patch}</pre>}
          </div>}
        </>}
        <p className="v4-set-note">Choose a signed module group or a standalone JS or TS function with a guard or ISLX contract. Include two examples per export.</p>
        <form className="repair-controls" onSubmit={e => { e.preventDefault(); if (path.trim()) void run('preview'); }}>
          <input aria-label="Project-relative file" placeholder="src/cost.ts" className="v4-input" value={path}
            disabled={busy} list="repair-files" maxLength={320}
            onChange={e => { setPath(e.target.value); setResult(null); setMessage(''); }} />
          <datalist id="repair-files">{[...new Set([...ratchet.targets, ...choices])].map(p => <option key={p} value={p} />)}</datalist>
          <button type="submit" className="btn small primary" data-testid="repair-preview"
            disabled={busy || !path.trim() || counts.invalidGuards > 0}>{busy ? 'Checking…' : 'Preview repair'}</button>
        </form>
        {result && <Preview result={result} />}
      </>}
      {message && <p role="status" className="v4-set-note">{message}</p>}
    </div>
  );
}
