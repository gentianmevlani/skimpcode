/* Proof for a finished turn, built only from what actually ran: the tool calls the app saw and their real results,
 * never from what the agent says about them. "Tests: not run" sits next to an agent's "should work".
 *
 * Checks are recognised from Bash commands (tests, typecheck, build, lint) and from SkimpCode's own check. A check that ran before the turn's last
 * file change no longer proves the code as it is now, so it shows as stale. */
import { useEffect, useSyncExternalStore } from 'react';
import type { TurnStepTraceItem } from '../workspaceClient';
import { islxDesktop, type VibeScan } from './desktop';

import { CHECKS, COMMAND_TOOL, checkKind, splitLabel, type CheckKind } from './tool-activity';

export type { CheckKind } from './tool-activity';
export type CheckStatus = 'passed' | 'failed' | 'stale' | 'not-run' | 'unverified';

export interface ProofCheck {
  readonly kind: CheckKind;
  readonly status: CheckStatus;
  /** "42 passed", "3 failed · 39 passed", or the command when no counts were printed. */
  readonly detail: string;
  readonly command?: string;
}

export interface TurnProof {
  readonly changedFiles: readonly string[];
  readonly checks: readonly ProofCheck[];
}

const EDIT_TOOL = /^(edit|write|multiedit|notebookedit|apply_patch|patch|create)$/i;
/** Changes that need no tests: docs, notes, images. */
const NON_CODE = /\.(md|mdx|txt|rst|png|jpe?g|gif|svg|webp|ico|lock)$/i;

/** Test counts from the summary lines vitest, jest, node --test, pytest and mocha print. */
export function testCounts(output: string): { readonly passed: number | null; readonly failed: number | null } {
  const clean = output.replace(/\x1b\[[\d;]*m/g, '');
  const tests = clean.replace(/^\s*test (?:files|suites)\b.*$/gim, '');
  const last = (re: RegExp): number | null => {
    const all = [...tests.matchAll(re)];
    const m = all[all.length - 1];
    return m ? Number(m[1]) : null;
  };
  const passed = last(/^#\s*pass\s+(\d+)/gim) ?? last(/(\d+)\s+(?:passed|passing)\b/gi);
  // An earlier failed suite cannot be cancelled out by another suite reporting zero failures.
  let failed: number | null = null;
  for (const match of clean.matchAll(/^#\s*fail\s+(\d+)|(\d+)\s+(?:failed|failing|errors?)\b/gim)) {
    failed = Math.max(failed ?? 0, Number(match[1] ?? match[2]));
  }
  return { passed, failed };
}

export function checkResult(kind: CheckKind, ok: boolean, output: string, command: string): Pick<ProofCheck, 'status' | 'detail'> {
  const clean = output.replace(/\x1b\[[\d;]*m/g, '');
  const label = command.length > 60 ? `${command.slice(0, 59)}…` : command;
  if (kind === 'tests') {
    const { passed, failed } = testCounts(clean);
    const parts = [failed ? `${failed} failed` : '', passed !== null ? `${passed} passed` : ''].filter(Boolean);
    const hasFailureMarker = /^(?:FAIL\b|---\s*FAIL:|test result:\s*FAILED\b)/m.test(clean);
    if (!ok || failed || hasFailureMarker) return { status: 'failed', detail: failed ? parts.join(' · ') : label };
    const goPassed = /^go\s+test\b/.test(command) && /^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/m.test(clean);
    const empty = !goPassed && /\b(?:0|no) tests?\b|^#\s*tests\s+0\b|^running\s+0\s+tests\b/im.test(clean);
    if (empty || (!passed && !goPassed)) return { status: 'unverified', detail: 'No passing tests confirmed' };
    return { status: 'passed', detail: parts.join(' · ') || label };
  }
  if (kind === 'typecheck') {
    const tsErrors = clean.match(/error TS\d+/g)?.length ?? 0;
    const pyrightSummary = clean.match(/\b(\d+)\s+errors?,\s+\d+\s+warnings?/i);
    const mypyErrors = clean.match(/:\d+(?::\d+)?:\s*error:/g)?.length ?? 0;
    const errors = tsErrors || (pyrightSummary ? Number(pyrightSummary[1]) : 0) || mypyErrors;
    if (errors) return { status: 'failed', detail: `${errors} ${errors === 1 ? 'error' : 'errors'}` };
  }
  return { status: ok ? 'passed' : 'failed', detail: label };
}

const OWN_STATUS: Readonly<Record<string, CheckStatus>> = { passed: 'passed', fixed: 'passed', broken: 'failed', 'not-run': 'not-run' };
const WORST: readonly CheckStatus[] = ['passed', 'not-run', 'unverified', 'failed'];

/** What SkimpCode's own check says about each thing it ran, in its second paragraph (`findings` in electron/agent-checks.ts). */
function ownChecks(output: string): Required<ProofCheck>[] {
  return [...(output.split('\n\n')[1] ?? '').matchAll(/^(test|typecheck|lint|build): ([a-z-]+) \((.+)\)$/gm)]
    .map(([, kind, status, command]) => ({
      kind: kind === 'test' ? 'tests' as const : kind as CheckKind,
      status: OWN_STATUS[status!] ?? 'unverified',
      detail: `${command}, run by SkimpCode`,
      command: command!,
    }))
    // The last of a kind counts, and tests in two languages are only as good as the worst.
    .sort((a, b) => WORST.indexOf(a.status) - WORST.indexOf(b.status));
}

/** What a turn proved. Null when it neither changed files nor ran a check (a plain answer needs no card). */
export function turnProof(steps: readonly TurnStepTraceItem[]): TurnProof | null {
  const changed: string[] = [];
  let lastEdit = -1;
  const ran: (Required<ProofCheck> & { readonly index: number })[] = [];
  steps.forEach((s, index) => {
    if (s.kind !== 'tool') return;
    const { name, target } = splitLabel(s.label);
    // Steps still running, or cut off when the turn stopped, prove nothing either way.
    if (s.ok === undefined) return;
    if (EDIT_TOOL.test(name)) {
      if (s.ok === false) return;
      lastEdit = index;
      if (target && !changed.includes(target)) changed.push(target);
      return;
    }
    if (name === 'islx_check') ran.push(...ownChecks(s.output ?? '').map((c) => ({ ...c, index })));
    if (!COMMAND_TOOL.test(name) || !target) return;
    const kind = checkKind(target);
    if (kind) ran.push({ kind, index, command: target, ...checkResult(kind, s.ok, s.output ?? '', target) });
  });
  if (!changed.length && !ran.length) return null;

  const checks: ProofCheck[] = [];
  for (const [kind] of CHECKS) {
    const latest = ran.filter((r) => r.kind === kind).at(-1);
    if (latest) {
      const { index, ...check } = latest;
      checks.push(index < lastEdit ? { ...check, status: 'stale' } : check);
    } else if (kind === 'tests' && changed.some((f) => !NON_CODE.test(f))) {
      // Code changed and nothing tested it: say so, rather than leave the agent's word as the only evidence.
      checks.push({ kind, status: 'not-run', detail: 'No tests ran in this turn' });
    }
  }
  return { changedFiles: changed, checks };
}

const KIND_LABEL: Readonly<Record<CheckKind, string>> = { tests: 'Tests', typecheck: 'Typecheck', build: 'Build', lint: 'Lint' };
const STATUS_LABEL: Readonly<Record<CheckStatus, string>> = { passed: 'Passed', failed: 'Failed', stale: 'Ran before the last change', 'not-run': 'Not run', unverified: 'Unverified' };

export interface ProofWord { readonly text: string; readonly status: CheckStatus }

/** The proof in a few words: every check that did not pass, and the tests that did. Another check speaks only when no tests ran. */
export function proofWords(proof: TurnProof | null): readonly ProofWord[] {
  const checks = proof?.checks ?? [];
  const good = checks.find((c) => c.kind === 'tests' && c.status === 'passed') ?? (checks.every((c) => c.status === 'passed') ? checks[0] : undefined);
  return checks.filter((c) => c === good || c.status !== 'passed').map(({ kind, status, detail }) => {
    const name = KIND_LABEL[kind];
    const count = kind === 'tests' ? /^(\d+) passed$/.exec(detail)?.[1] : undefined;
    return {
      status,
      text: status === 'failed' ? `${name}: ${/fail|error/i.test(detail) ? detail : 'failed'}`
        : status === 'passed' ? (count ? `${count} ${count === '1' ? 'test' : 'tests'} passed` : `${name} passed`)
        : `${name} ${STATUS_LABEL[status].toLowerCase()}`,
    };
  });
}

/* ---------- VibeCheck over the files a turn changed (electron/vibecheck.ts) ----------
 * Results live for the app session, keyed by turn, so scrolling a thread never re-scans. */
type VibeState = { readonly status: 'running' } | { readonly status: 'done'; readonly scan: VibeScan } | { readonly status: 'error'; readonly error: string };
const vibeScans = new Map<string, VibeState>();
const vibeListeners = new Set<() => void>();
const setVibe = (turnId: string, s: VibeState) => {
  vibeScans.set(turnId, s);
  vibeListeners.forEach((l) => l());
};
const subscribeVibe = (l: () => void) => {
  vibeListeners.add(l);
  return () => void vibeListeners.delete(l);
};

function runVibe(turnId: string, root: string, files: readonly string[]): void {
  const scan = islxDesktop()?.vibecheckScan;
  if (!scan) return;
  setVibe(turnId, { status: 'running' });
  scan(root, files).then(
    (r) => setVibe(turnId, { status: 'done', scan: r }),
    (e: unknown) => setVibe(turnId, { status: 'error', error: e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e) }),
  );
}

const ADVISORY: Readonly<Record<VibeScan['verdict'], { readonly cls: CheckStatus; readonly word: string }>> = {
  CLEAR: { cls: 'passed', word: 'Clear' },
  WARN: { cls: 'stale', word: 'Review' },
  BLOCK: { cls: 'failed', word: 'Issues detected' },
  UNVERIFIED: { cls: 'unverified', word: 'Unverified' },
};

/** What Code Check found in a turn's files, once it has run. Nothing to say when it found nothing. */
export function useCodeCheckWord(turnId: string): ProofWord | null {
  const state = useSyncExternalStore(subscribeVibe, () => vibeScans.get(turnId) ?? null);
  if (state?.status !== 'done' || !state.scan.findings.length) return null;
  const n = state.scan.findings.length;
  return { status: (ADVISORY[state.scan.verdict] ?? ADVISORY.UNVERIFIED).cls, text: `Code Check: ${n} ${n === 1 ? 'finding' : 'findings'}` };
}

function VibeCheckProof({ turnId, root, files, auto, openFile, openVibe }: { readonly turnId: string; readonly root: string; readonly files: readonly string[]; readonly auto: boolean; readonly openFile?: (p: string) => void; readonly openVibe?: () => void }) {
  const state = useSyncExternalStore(subscribeVibe, () => vibeScans.get(turnId) ?? null);
  // Only the thread's newest finished turn checks itself; older turns wait for a click.
  useEffect(() => {
    if (auto && !vibeScans.has(turnId)) runVibe(turnId, root, files);
  }, [auto, turnId, root, files]);
  const run = () => runVibe(turnId, root, files);

  if (!state || state.status === 'running') {
    return (
      <span className="turn-proof-item is-not-run" data-testid="turn-proof-vibecheck">
        <i aria-hidden="true" />
        <b>Code Check</b>
        {state || auto ? <span>Checking…</span> : <button type="button" className="v4-link" onClick={run}>Check changes</button>}
      </span>
    );
  }
  if (state.status === 'error') {
    return (
      <span className="turn-proof-item is-not-run" data-testid="turn-proof-vibecheck" title={state.error}>
        <i aria-hidden="true" />
        <b>Code Check</b>
        <span>Unverified</span>
        <button type="button" className="v4-link" onClick={run}>Retry</button>
      </span>
    );
  }
  const { scan } = state;
  const v = ADVISORY[scan.verdict] ?? ADVISORY.UNVERIFIED;
  const n = scan.findings.length;
  const detail = n ? `${v.word} · ${n} ${n === 1 ? 'finding' : 'findings'}` : v.word;
  return (
    <>
      <span className={`turn-proof-item is-${v.cls}`} data-testid="turn-proof-vibecheck" title={`Scanned ${scan.files} ${scan.files === 1 ? 'file' : 'files'}`}>
        <i aria-hidden="true" />
        <b>Code Check advisory</b>
        <span>{detail}</span>
      </span>
      {n ? (
        <details className="turn-proof-files turn-proof-vibe">
          <summary>Show findings</summary>
          <ul className="turn-proof-findings">
            {scan.findings.map((f, i) => (
              <li key={`${f.file}:${f.line}:${i}`} className={`is-${f.severity}`}>
                <span className="turn-proof-sev">{f.severity}</span>
                <button type="button" className="v4-link" onClick={() => openFile?.(f.file)} disabled={!openFile} title={f.file}>
                  {f.file.split('/').pop()}
                  {f.line ? `:${f.line}` : ''}
                </button>
                <span title={f.suggestion ?? undefined}>{f.message}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {n && openVibe ? <button type="button" className="v4-link" onClick={openVibe}>Open in Code Check</button> : null}
    </>
  );
}

/** The proof strip under a finished reply. With `root`, code changes also get a VibeCheck verdict; `latest` runs it unasked.
 * `files={false}` drops the changed-files list, for when the result card already lists them. */
export function ProofStrip({ steps, openFile, turnId, root, latest = false, files = true, openVibe }: { readonly steps: readonly TurnStepTraceItem[]; readonly openFile?: (p: string) => void; readonly turnId?: string; readonly root?: string | null; readonly latest?: boolean; readonly files?: boolean; readonly openVibe?: () => void }) {
  const proof = turnProof(steps);
  if (!proof) return null;
  const n = proof.changedFiles.length;
  const code = proof.changedFiles.filter((f) => !NON_CODE.test(f));
  const vibe = Boolean(turnId && root && root !== '.' && code.length && islxDesktop()?.vibecheckScan);
  return (
    <div className="turn-proof" data-testid="turn-proof" aria-label="What this turn verified">
      {proof.checks.map((c) => (
        <span key={c.kind} className={`turn-proof-item is-${c.status}`} title={c.command ?? undefined}>
          <i aria-hidden="true" />
          <b>{KIND_LABEL[c.kind]}</b>
          <span>{c.status === 'passed' || c.status === 'failed' ? c.detail : STATUS_LABEL[c.status]}</span>
          {/* Never colour alone: a failure says so in words when its detail doesn't. */}
          {c.status === 'failed' && !/fail|error/i.test(c.detail) ? <span className="turn-proof-word">{STATUS_LABEL.failed}</span> : null}
        </span>
      ))}
      {vibe ? <VibeCheckProof turnId={turnId!} root={root!} files={code} auto={latest} openFile={openFile} openVibe={openVibe} /> : null}
      {n && files ? (
        <details className="turn-proof-files">
          <summary>
            Changed {n} {n === 1 ? 'file' : 'files'}
          </summary>
          <span className="turn-proof-file-list">
            {proof.changedFiles.map((f) => (
              <button key={f} type="button" className="v4-link" onClick={() => openFile?.(f)} disabled={!openFile} title={f}>
                {f.split('/').pop()}
              </button>
            ))}
          </span>
        </details>
      ) : null}
    </div>
  );
}
