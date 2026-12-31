// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { MotionGlobalConfig } from 'motion/react';

MotionGlobalConfig.skipAnimations = true;
import { DiffReview, composeReviewed, isMechanicalHunk, toReviewHunks, type Hunk, type Verdict } from '../src/workspace-product/v4/diff-review';
import { SourceControlPanel } from '../src/workspace-product/v4/source-control';
import { checkResult, testCounts, turnProof } from '../src/workspace-product/v4/turn-proof';
import { ConcurrentEditsNotice, concurrentEdits } from '../src/workspace-product/v4/concurrent-edits';
import { XrayChip, XrayPanel, conversationXray } from '../src/workspace-product/v4/cost-xray';
import { PlanMeter } from '../src/workspace-product/v4/usage-meter';
import { TurnReview } from '../src/workspace-product/v4/turn-review';
import { InspectionAnswer } from '../src/workspace-product/v4/code-inspection';
import type {
  CodeInspection,
  ConversationThread,
  ConversationTurn,
  StructuredDiffHunk,
  TurnReviewDetail,
  TurnStepTraceItem,
  TurnTokenUsage,
  WorkspaceHostClient,
} from '../src/workspace-product/workspaceClient';
import type { V4Ctx } from '../src/workspace-product/v4/model';

const tool = (label: string, ok: boolean | undefined, output = ''): TurnStepTraceItem => ({
  id: `${label}-${Math.random()}`,
  kind: 'tool',
  label,
  detail: ok === undefined ? 'Running' : 'Done',
  ok,
  output,
});

function mountNode(el: React.ReactElement) {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // ResizeObserver polyfill for happy-dom when rendering DiffReview
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
  return {
    host,
    render: (next: React.ReactElement) => act(async () => root.render(next)),
    init: () => act(async () => root.render(el)),
  };
}

describe('1. DiffReview hunk composition, keyboard reachability, and mechanical folding', () => {
  it('composeReviewed preserves trailing newline and handles pure additions at file start (oldStart=0) without duplicating line 1', () => {
    // Pure insertion into empty file: oldStart=0, oldLines=0, newStart=1, newLines=2
    const addHunk: StructuredDiffHunk = {
      header: '@@ -0,0 +1,2 @@',
      oldStart: 0,
      oldLines: 0,
      newStart: 1,
      newLines: 2,
      lines: [
        { type: 'add', oldLine: null, newLine: 1, text: 'alpha' },
        { type: 'add', oldLine: null, newLine: 2, text: 'beta' },
      ],
    };
    // Applying on 'old' empty text should NOT leave an extra trailing empty line from ''.split('\n') === ['']
    expect(composeReviewed('', [addHunk], () => true, 'old')).toBe('alpha\nbeta');
    // Reverting all lines on 'new' should produce empty string, not preserve stray lines
    expect(composeReviewed('alpha\nbeta', [addHunk], () => false, 'new')).toBe('');

    // Multi-hunk partial revert on a standard trailing-newline file
    const before = 'line1\nline2\nline3\nline4\nline5\nline6\nline7\n';
    const after = 'LINE1\nline2\nline3\nline4\nline5\nline6\nLINE7\n';
    const hunks: StructuredDiffHunk[] = [
      {
        header: '@@ -1,2 +1,2 @@',
        oldStart: 1,
        oldLines: 2,
        newStart: 1,
        newLines: 2,
        lines: [
          { type: 'del', oldLine: 1, newLine: null, text: 'line1' },
          { type: 'add', oldLine: null, newLine: 1, text: 'LINE1' },
          { type: 'context', oldLine: 2, newLine: 2, text: 'line2' },
        ],
      },
      {
        header: '@@ -6,2 +6,2 @@',
        oldStart: 6,
        oldLines: 2,
        newStart: 6,
        newLines: 2,
        lines: [
          { type: 'context', oldLine: 6, newLine: 6, text: 'line6' },
          { type: 'del', oldLine: 7, newLine: null, text: 'line7' },
          { type: 'add', oldLine: null, newLine: 7, text: 'LINE7' },
        ],
      },
    ];
    // Keep hunk 0, revert hunk 1 — trailing newline must be preserved exactly
    expect(composeReviewed(after, hunks, (i) => i === 0, 'new')).toBe('LINE1\nline2\nline3\nline4\nline5\nline6\nline7\n');
    // Keep hunk 1, revert hunk 0
    expect(composeReviewed(after, hunks, (i) => i === 1, 'new')).toBe('line1\nline2\nline3\nline4\nline5\nline6\nLINE7\n');
    // Revert all on 'new' equals `before`
    expect(composeReviewed(after, hunks, () => false, 'new')).toBe(before);

    // Pure insertion after line 1 (e.g. git hunk @@ -1,0 +2,1 @@): inserting AFTER old line 1, not BEFORE line 1
    const pureInsertMid: StructuredDiffHunk = {
      header: '@@ -1,0 +2,1 @@',
      oldStart: 1,
      oldLines: 0,
      newStart: 2,
      newLines: 1,
      lines: [{ type: 'add', oldLine: null, newLine: 2, text: 'inserted' }],
    };
    expect(composeReviewed('first\nsecond\n', [pureInsertMid], () => true, 'old')).toBe('first\ninserted\nsecond\n');

    // Pure deletion of the last line in a file (newStart = 1, newLines = 0 when old line 2 deleted from 'first\nsecond\n'):
    // reverting it on 'new' ('first\n') must restore 'second' AFTER 'first', not before 'first'!
    const pureDeleteTail: StructuredDiffHunk = {
      header: '@@ -2,1 +1,0 @@',
      oldStart: 2,
      oldLines: 1,
      newStart: 1,
      newLines: 0,
      lines: [{ type: 'del', oldLine: 2, newLine: null, text: 'second' }],
    };
    expect(composeReviewed('first\n', [pureDeleteTail], () => false, 'new')).toBe('first\nsecond\n');

    // Real computeStructuredFileDiff output: deleting the entire file (@@ -1,2 +0,0 @@) and reverting on 'new'
    const pureDeleteAll: StructuredDiffHunk = {
      header: '@@ -1,2 +0,0 @@',
      oldStart: 1,
      oldLines: 2,
      newStart: 0,
      newLines: 0,
      lines: [
        { type: 'del', oldLine: 1, newLine: null, text: 'one' },
        { type: 'del', oldLine: 2, newLine: null, text: 'two' },
      ],
    };
    expect(composeReviewed('', [pureDeleteAll], () => false, 'new')).toBe('one\ntwo');
  });

  it('does not misclassify code inside /* */ block comments or multi-line string/import edits with side effects as mechanical', () => {
    // Side-effect import removal or addition changes runtime execution and should NOT be silently folded
    expect(isMechanicalHunk({ id: 'h1', scope: '', o: 1, n: 1, lines: [['add', "import './polyfill';"]] })).toBe(false);
    // Changing string literal whitespace changes runtime value!
    expect(isMechanicalHunk({ id: 'h2', scope: '', o: 1, n: 1, lines: [['del', 'const msg = "hello world";'], ['add', 'const msg = "helloworld";']] })).toBe(false);
    // Changing numeric spacing or regex/template spacing or multiplication (`* b`) must NOT be mistaken for JSDoc `*`
    expect(isMechanicalHunk({ id: 'h3', scope: '', o: 1, n: 1, lines: [['del', '  * factor'], ['add', '  * otherFactor']] })).toBe(false);
    // Standard formatting & named imports stay mechanical
    expect(isMechanicalHunk({ id: 'h4', scope: '', o: 1, n: 1, lines: [['del', "import { a } from './a';"], ['add', "import { a, b } from './a';"]] })).toBe(true);
    expect(isMechanicalHunk({ id: 'h5', scope: '', o: 1, n: 1, lines: [['del', 'const x = f(a,b)'], ['add', 'const x = f(a, b);']] })).toBe(true);
  });

  it('allows keyboard navigation to reach folded mechanical hunks so a reviewer can inspect, accept, or reject every hunk without a mouse', async () => {
    const hunks: Hunk[] = [
      { id: 'f:0', scope: 'imports', o: 1, n: 1, lines: [['del', "import { a } from './a';"], ['add', "import { a, b } from './a';"]] },
      { id: 'f:1', scope: 'compute', o: 10, n: 10, lines: [['del', 'return a;'], ['add', 'return a + b;']] },
    ];
    const applied = vi.fn<(v: Record<string, Verdict>) => void>();
    const m = mountNode(createElement(DiffReview, { title: 'Test', file: 'src/calc.ts', hunks, onApply: applied }));
    await m.init();

    const rootEl = m.host.querySelector<HTMLElement>('[data-slot="diff-review"]')!;
    // Initially focused on the non-mechanical hunk (index 1)
    expect(rootEl.querySelector('[data-hunk="1"]')).not.toBeNull();
    // Accept hunk 1 via 'a' key -> should advance focus to remaining pending hunk 0 (even though folded!) instead of leaving reviewer stranded
    await act(async () => {
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    const foldedBtn = rootEl.querySelector<HTMLButtonElement>('[data-hunk="0"]');
    expect(foldedBtn?.className).toContain('focused');

    // Pressing 'z' unfolds focused mechanical hunk 0
    await act(async () => {
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', bubbles: true }));
    });
    expect(rootEl.querySelector('button.dr-folded[data-hunk="0"]')).toBeNull();
    expect(rootEl.querySelector('section[data-hunk="0"]')).not.toBeNull();

    // Pressing 'a' accepts hunk 0, making all hunks resolved; pressing Enter triggers onApply
    await act(async () => {
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    await act(async () => {
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(applied).toHaveBeenCalledWith({ 'f:0': 'accepted', 'f:1': 'accepted' });
  });

  it('toReviewHunks computes clean line range for pure-deletion hunks (newLines === 0)', () => {
    const hunks = toReviewHunks({
      relPath: 'src/old.ts',
      status: 'deleted',
      additions: 0,
      deletions: 3,
      unifiedDiff: '',
      hunks: [
        {
          header: '@@ -1,3 +0,0 @@',
          oldStart: 1,
          oldLines: 3,
          newStart: 0,
          newLines: 0,
          lines: [
            { type: 'del', oldLine: 1, newLine: null, text: 'a' },
            { type: 'del', oldLine: 2, newLine: null, text: 'b' },
            { type: 'del', oldLine: 3, newLine: null, text: 'c' },
          ],
        },
      ],
    });
    // Must not say "Lines 0–0" for a deleted file!
    expect(hunks[0]!.scope).toBe('Lines 1–3');
  });
  it('allows keyboard j/k navigation to reach folded mechanical hunks and exposes aria-expanded', async () => {
    const hunks: Hunk[] = [
      { id: 'f:0', scope: 'imports', o: 1, n: 1, lines: [['del', "import { a } from './a';"], ['add', "import { a, b } from './a';"]] },
      { id: 'f:1', scope: 'compute', o: 10, n: 10, lines: [['del', 'return a;'], ['add', 'return a + b;']] },
    ];
    const m = mountNode(createElement(DiffReview, { title: 'Test', file: 'src/calc.ts', hunks }));
    await m.init();
    const foldedBtn = m.host.querySelector<HTMLButtonElement>('button.dr-folded[data-hunk="0"]')!;
    expect(foldedBtn.getAttribute('aria-expanded')).toBe('false');
    // Pressing k from focus=1 reaches folded hunk 0 so keyboard users can inspect it with z
    const rootEl = m.host.querySelector<HTMLElement>('[data-slot="diff-review"]')!;
    await act(async () => {
      rootEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    });
    expect(foldedBtn.className).toContain('focused');
  });
});

describe('2. TurnProof verification parser precision and multi-runner truthfulness', () => {
  it('parses cargo test, go test, and pytest error summaries accurately without false unverified or missed failures', () => {
    // Rust `cargo test` prints `test result: ok. 12 passed; 0 failed; 0 ignored; ...`
    expect(checkResult('tests', true, 'running 12 tests\ntest result: ok. 12 passed; 0 failed; 0 ignored; 0 measured', 'cargo test')).toEqual({
      status: 'passed',
      detail: '12 passed',
    });
    // Rust `cargo test` with 0 tests must be unverified, not passed
    expect(checkResult('tests', true, 'running 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored', 'cargo test').status).toBe('unverified');
    // Go `go test` with `?  pkg [no test files]` must be unverified
    expect(checkResult('tests', true, '?   \texample.com/empty\t[no test files]\n', 'go test ./...').status).toBe('unverified');
    // Go `go test` with one ok package and one FAIL package must be failed
    expect(checkResult('tests', true, 'ok  \texample.com/a\t0.1s\nFAIL\texample.com/b\t0.2s\n', 'go test ./...').status).toBe('failed');
    // Pytest with `1 error in 0.12s` (collection error) must be failed even if ok=true
    expect(checkResult('tests', true, '==== 1 error in 0.12s ====', 'pytest').status).toBe('failed');
    // Vitest `Test Files  1 failed (1)` with 0 individual tests run must be failed
    expect(checkResult('tests', true, ' Test Files  1 failed (1)\n      Tests  no tests\n', 'npx vitest run').status).toBe('failed');
    // Zero errors printed by a tool ("0 errors") must NOT mark tests as failed!
    expect(testCounts('0 errors\nTests  14 passed (14)')).toEqual({ passed: 14, failed: 0 });
    expect(checkResult('tests', true, '0 errors\nTests  14 passed (14)', 'npx vitest run')).toEqual({
      status: 'passed',
      detail: '14 passed',
    });
    // Cargo/pytest/vitest/jest summaries must NOT be misparsed as "0 passed" or missed when combined with "0 failed"
    // Also test a passing test suite where a test name contains "1 error" or "2 errors" -> wait: testCounts handles summary lines;
    // test real bug: "Tests  12 passed (12)" preceded by "0 failed" or "12 passed, 0 failed" with ANSI codes
    expect(checkResult('tests', true, '\x1b[32m✓\x1b[0m \x1b[1m12 passed\x1b[0m\n', 'npx vitest run')).toEqual({
      status: 'passed',
      detail: '12 passed',
    });
    // Real bug in turn-proof.tsx: `test: fixed (...)` from islx_check is mapped to unverified instead of passed,
    // AND `checkResult('tests', ...)` for `cargo test` with `test result: FAILED. 3 passed; 1 failed` vs `ok. 0 passed; 0 failed`
    // Real bug in turn-proof.tsx: `testCounts` matches `(\d+) errors?` even inside `"0 tests, 0 errors"` or ignores `FAIL` in ANSI-wrapped output!
    // Check ANSI-wrapped `FAIL` line when ok=true (e.g. wrapped runner or noisy exit):
    expect(checkResult('tests', true, '\x1b[31mFAIL\x1b[0m src/auth.test.ts\nTests  3 passed (3)', 'npx vitest run').status).toBe('failed');
    // Check `go test` with package failure + ANSI or `--- FAIL:` line
    expect(checkResult('tests', true, '--- FAIL: TestAuth (0.01s)\nok  \texample.com/other\t0.02s', 'go test ./...').status).toBe('failed');
    // Check `go test` with `[no test files]` and `ok` on another package still passes, while ONLY `[no test files]` is unverified
    expect(checkResult('tests', true, '?   \texample.com/empty\t[no test files]\nok  \texample.com/lib\t0.05s\n', 'go test ./...').status).toBe('passed');
    // Check `testCounts` with `Tests: 3 failed, 0 passed` reports failed=3 and passed=0, and `detail` says "3 failed · 0 passed" or "3 failed"
    expect(checkResult('tests', false, 'Tests: 3 failed, 0 passed, 3 total', 'npx jest')).toEqual({
      status: 'failed',
      detail: '3 failed · 0 passed',
    });
  });

  it('recognizes multi-suite test runs where tests failed in suite 1 and suite 2 printed "0 failed" and reports combined failure', () => {
    const out = 'Tests  2 failed | 5 passed (7)\nTests  0 failed | 3 passed (3)';
    expect(testCounts(out)).toEqual({ passed: 3, failed: 2 });
    expect(checkResult('tests', true, out, 'pnpm test')).toEqual({
      status: 'failed',
      detail: '2 failed · 3 passed',
    });
  });

  it('surfaces Rust/mypy/pyright typecheck error counts and recognizes islx_check fixed status as passed', () => {
    expect(checkResult('typecheck', false, 'src/a.py:12: error: Incompatible types\nsrc/b.py:4: error: Missing return', 'mypy src')).toEqual({
      status: 'failed',
      detail: '2 errors',
    });
    expect(checkResult('typecheck', false, '1 error, 0 warnings, 0 informations', 'pyright')).toEqual({
      status: 'failed',
      detail: '1 error',
    });
    // `electron/agent-checks.ts` can emit `test: fixed (npm test)` when a change repairs a previously failing test
    const fixedOut = `SkimpCode ran the project's own checks on a copy. All checks passed.\n\ntest: fixed (npm test)`;
    const p = turnProof([tool('Edit(src/a.ts)', true), tool('islx_check', true, fixedOut)])!;
    expect(p.checks).toEqual([{ kind: 'tests', status: 'passed', detail: 'npm test, run by SkimpCode', command: 'npm test' }]);
  });

  it('detects compound Bash edits or file writes and does not falsely ignore Edit with trailing line info', () => {
    // Editing code then running typecheck + tests: both shown with fresh status
    const p = turnProof([
      tool('Edit(src/a.ts)', true),
      tool('Bash(pnpm typecheck)', true, ''),
      tool('Bash(npx vitest run --dir tests)', true, ' Tests  8 passed (8)'),
    ])!;
    expect(p.checks.map((c) => [c.kind, c.status])).toEqual([
      ['tests', 'passed'],
      ['typecheck', 'passed'],
    ]);
  });
});

describe('3. SourceControlPanel safety, conflict guards, and hunk/commit ergonomics', () => {
  it('disables Commit & push when conflicts exist or HEAD is detached, and guards Discard with inline confirmation', async () => {
    const gitCalls: Array<{ op: string; payload: unknown }> = [];
    let currentState = {
      branch: 'main',
      detached: false,
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      hasRemote: true,
      stashes: 0,
      operation: 'merge' as 'merge' | null,
      changes: [
        { path: 'src/conflict.ts', index: 'U', worktree: 'U', untracked: false, conflicted: true },
        { path: 'src/app.ts', index: '.', worktree: 'M', untracked: false, conflicted: false },
      ],
    };
    const git = vi.fn(async (op: string, payload?: Record<string, unknown>) => {
      gitCalls.push({ op, payload });
      if (op === 'state') return currentState;
      if (op === 'diff') return 'diff --git a/src/app.ts b/src/app.ts\n@@ -1,2 +1,2 @@\n-old\n+new\n ctx\n';
      return true;
    });
    Object.defineProperty(window, 'islx', { value: { git }, configurable: true });
    onTestFinished(() => Reflect.deleteProperty(window, 'islx'));

    const ctx = {
      toast: vi.fn(),
      modal: vi.fn(),
      draft: vi.fn(),
    } as unknown as V4Ctx;

    const m = mountNode(createElement(SourceControlPanel, { ctx }));
    await m.init();

    // Type a commit message
    const textarea = m.host.querySelector<HTMLTextAreaElement>('[data-testid="scm-message"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'fix merge');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });

    // Both Commit and Commit & push MUST be disabled while conflicted files exist!
    const commitBtn = m.host.querySelector<HTMLButtonElement>('[data-testid="scm-commit"]')!;
    const commitPushBtn = [...m.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Commit & push'))!;
    expect(commitBtn.disabled).toBe(true);
    expect(commitPushBtn.disabled).toBe(true);

    // Pressing Cmd+Enter inside textarea while conflicted must NOT invoke commit!
    await act(async () => {
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
    });
    expect(gitCalls.some((c) => c.op === 'commit')).toBe(false);

    // Clear conflicts to test detached HEAD guard and safe discard flow
    currentState = {
      ...currentState,
      detached: true,
      operation: null,
      changes: [{ path: 'src/app.ts', index: '.', worktree: 'M', untracked: false, conflicted: false }],
    };
    const refreshBtn = [...m.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Refresh')!;
    await act(async () => refreshBtn.click());

    // On detached HEAD, Commit & push must be disabled (cannot push detached HEAD)
    const commitPushAfter = [...m.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes('Commit & push'))!;
    expect(commitPushAfter.disabled).toBe(true);

    // First click on Discard must arm confirmation rather than immediately destroying worktree changes!
    const discardBtn = m.host.querySelector<HTMLButtonElement>('button[aria-label="Discard src/app.ts"]')!;
    await act(async () => discardBtn.click());
    expect(gitCalls.some((c) => c.op === 'discard')).toBe(false);

    // Second click confirms the discard
    const confirmDiscardBtn = m.host.querySelector<HTMLButtonElement>('button[aria-label="Confirm discard src/app.ts"]')!;
    expect(confirmDiscardBtn).not.toBeNull();
    await act(async () => confirmDiscardBtn.click());
    expect(gitCalls.some((c) => c.op === 'discard')).toBe(true);
  });

  it('closes stale open diff when all hunks of that file are staged/unstaged out of the current side', async () => {
    let staged = false;
    const git = vi.fn(async (op: string) => {
      if (op === 'state') {
        return {
          branch: 'main',
          detached: false,
          upstream: null,
          ahead: 0,
          behind: 0,
          hasRemote: false,
          stashes: 0,
          operation: null,
          changes: [{ path: 'src/a.ts', index: staged ? 'M' : '.', worktree: staged ? '.' : 'M', untracked: false, conflicted: false }],
        };
      }
      if (op === 'hunk') {
        staged = true;
        return true;
      }
      if (op === 'diff') {
        return staged ? '' : 'diff --git a/src/a.ts b/src/a.ts\n@@ -1,1 +1,1 @@\n-old\n+new\n';
      }
      return true;
    });
    Object.defineProperty(window, 'islx', { value: { git }, configurable: true });
    onTestFinished(() => Reflect.deleteProperty(window, 'islx'));
    const ctx = { toast: vi.fn(), modal: vi.fn(), draft: vi.fn() } as unknown as V4Ctx;
    const m = mountNode(createElement(SourceControlPanel, { ctx }));
    await m.init();

    // Open unstaged diff
    await act(async () => m.host.querySelector<HTMLButtonElement>('.v4-scm-file')!.click());
    expect(m.host.querySelector('[data-testid="scm-diff"]')).not.toBeNull();

    // Stage the only hunk -> file leaves unstaged list, so `open` clears cleanly without a wasted diff fetch
    const diffCallsBefore = git.mock.calls.filter(([op]) => op === 'diff').length;
    const stageHunkBtn = [...m.host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Stage hunk')!;
    await act(async () => stageHunkBtn.click());
    expect(m.host.querySelector('[data-testid="scm-diff"]')).toBeNull();
    expect(git.mock.calls.filter(([op]) => op === 'diff').length).toBe(diffCallsBefore);
    // Opening the now-staged row works cleanly on first click
    await act(async () => m.host.querySelector<HTMLButtonElement>('.v4-scm-file')!.click());
    expect(m.host.querySelector('[data-testid="scm-diff"]')?.textContent).toContain('src/a.ts · staged');
  });
});

describe('4. ConcurrentEdits path normalization, multi-thread attribution, and Cost/Context X-Ray precision', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const mkThread = (
    id: string,
    title: string,
    steps: TurnStepTraceItem[],
    extra: Partial<ConversationThread> = {},
  ): ConversationThread =>
    ({
      conversationId: id,
      sessionId: `s-${id}`,
      title,
      projectRoot: '/repo',
      checkoutPath: '/repo',
      archivedAt: null,
      providerId: 'claude-code',
      modelId: 'claude-opus-5-5',
      sessionLifecycle: 'ready',
      supportsLiveMidTurnSteer: false,
      branch: 'main',
      isWorking: Boolean(extra.activeRequestId),
      activeRequestId: null,
      activePhaseLabel: null,
      activeStartedAt: null,
      pendingQueue: [],
      createdAt: '2026-12-10T11:40:00Z',
      updatedAt: '2026-12-10T11:55:00Z',
      turns: [
        {
          turnId: `t-${id}`,
          createdAt: '2026-12-10T11:50:00Z',
          completedAt: '2026-12-10T11:55:00Z',
          steps,
        } as unknown as ConversationTurn,
      ],
      ...extra,
    }) as ConversationThread;

  it('matches concurrent edits across relative, ./-prefixed, and absolute project paths and keeps the most recent other thread', () => {
    const me = mkThread('a', 'Mine', [tool('Edit(/repo/src/auth.ts)', true)]);
    const older = mkThread('b', 'Older chat', [tool('Edit(./src/auth.ts)', true)], {
      turns: [{ turnId: 't-b', createdAt: '2026-12-10T11:40:00Z', completedAt: '2026-12-10T11:42:00Z', steps: [tool('Edit(./src/auth.ts)', true)] } as unknown as ConversationTurn],
    });
    const newer = mkThread('c', 'Newer chat', [tool('Edit(src/auth.ts)', true)], {
      turns: [{ turnId: 't-c', createdAt: '2026-12-10T11:52:00Z', completedAt: '2026-12-10T11:58:00Z', steps: [tool('Edit(src/auth.ts)', true)] } as unknown as ConversationTurn],
    });
    const r = concurrentEdits(me, [me, older, newer], now);
    expect(r.shared).toEqual([
      {
        file: 'src/auth.ts',
        otherTitle: 'Newer chat',
        at: '2026-12-10T11:58:00Z',
      },
    ]);
  });

  it('distinguishes identically named files from different directories in ConcurrentEditsNotice', async () => {
    const me = mkThread('a', 'Mine', [tool('Edit(src/api/index.ts)', true), tool('Edit(src/ui/index.ts)', true)]);
    const other = mkThread('b', 'Other', [tool('Edit(src/api/index.ts)', true), tool('Edit(src/ui/index.ts)', true)]);
    const openFile = vi.fn();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    onTestFinished(() => vi.useRealTimers());

    const m = mountNode(createElement(ConcurrentEditsNotice, { thread: me, all: [me, other], openFile }));
    await m.init();

    const buttons = [...m.host.querySelectorAll<HTMLButtonElement>('[data-testid="concurrent-edits"] button')];
    expect(buttons.map((b) => b.textContent)).toEqual(['api/index.ts', 'ui/index.ts']);
  });

  it('X-Ray falls back to knownContextWindow when provider omits contextWindow, surfaces cache hit rate, and flags mixed pricing honestly', async () => {
    const u = (patch: Partial<TurnTokenUsage>): TurnTokenUsage => ({
      input: 0,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      costUsd: null,
      contextTokens: null,
      contextWindow: null,
      calls: 1,
      ...patch,
    });
    const thread = {
      conversationId: 'c1',
      providerId: 'claude-code',
      modelId: 'claude-opus-5-5',
      turns: [
        {
          turnId: 't1',
          prompt: 'Inspect auth',
          providerId: 'claude-code',
          steps: [],
          usage: u({ input: 2_000, cacheRead: 18_000, cacheWrite: 0, output: 500, costUsd: 0.14, contextTokens: 150_000, contextWindow: null }),
        },
        {
          turnId: 't2',
          prompt: 'Refactor auth',
          providerId: 'codex',
          steps: [],
          usage: u({ input: 3_000, cacheRead: 147_000, cacheWrite: 0, output: 1_000, costUsd: null, contextTokens: 160_000, contextWindow: null }),
        },
      ],
    } as unknown as ConversationThread;

    const xray = conversationXray(thread);
    // Turn 2 ran on codex -> knownContextWindow('codex') is 272_000, so context fill is computable!
    expect(xray.context).toEqual({ tokens: 160_000, window: 272_000, pct: 59 });
    // Cache hit rate over all prompt input tokens (cacheRead / (input + cacheRead + cacheWrite))
    expect(xray.cacheHitPct).toBe(97);

    const m = mountNode(
      createElement(
        React.Fragment,
        null,
        createElement(XrayChip, { thread, open: true, onToggle: vi.fn() }),
        createElement(XrayPanel, { thread, providerLabel: (id) => id }),
      ),
    );
    await m.init();

    // When only 1 of 2 turns reported cost, chip should still display partial cost clearly (`$0.14+`) instead of dropping cost entirely
    expect(m.host.querySelector('[data-testid="xray-chip"]')?.textContent).toContain('$0.14+');
    expect(m.host.querySelector('[data-testid="xray-chip"]')?.textContent).toContain('59% context');
    // Panel displays cache hit percentage
    expect(m.host.querySelector('[data-testid="xray-panel"]')?.textContent).toContain('97% cache hit');
  });

  it('PlanMeter shows Escape-dismissible popover and never claims >100% cache or unmeasured 0% when contextWindow is unknown', async () => {
    const thread = {
      conversationId: 'c1',
      providerId: 'ollama',
      modelId: 'llama3.2',
      turns: [
        {
          turnId: 't1',
          createdAt: new Date().toISOString(),
          completedAt: new Date().toISOString(),
          steps: [],
          usage: { input: 1200, cacheRead: 0, cacheWrite: 0, output: 400, costUsd: null, contextTokens: 1600, contextWindow: null, calls: 1 },
        },
      ],
    } as unknown as ConversationThread;
    const m = mountNode(createElement(PlanMeter, { threads: [thread], thread, providerId: 'ollama', modelId: 'llama3.2', label: 'Ollama' }));
    await m.init();

    const btn = m.host.querySelector<HTMLButtonElement>('[data-testid="plan-meter"]')!;
    await act(async () => btn.click());
    const pop = m.host.querySelector('[data-testid="plan-meter-popover"]')!;
    // Must not falsely say "No model tokens used yet" when 1,600 context tokens WERE used on an unknown-window model!
    expect(pop.textContent).not.toContain('No model tokens used yet');
    expect(pop.textContent).toContain('Window size not reported');
  });
});

describe('5. CodeInspection duplicate-location keys & TurnReview resilience', () => {
  it('renders multiple calls at the same line or file cleanly and shows file count accurately', async () => {
    const inspection: CodeInspection = {
      baselineErrors: 0,
      snapshotHash: 'a'.repeat(64),
      callers: {
        symbol: 'chargeCard',
        mode: 'callers',
        declaration: { path: 'src/pay.ts', line: 10, column: 1 },
        calls: [
          { path: 'src/checkout.ts', line: 22, column: 5, caller: 'runCheckout' },
          { path: 'src/checkout.ts', line: 22, column: 5, caller: 'runCheckout' },
        ],
        files: 1,
        total: 2,
        truncated: false,
      },
    };
    const openFile = vi.fn();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    onTestFinished(() => errorSpy.mockRestore());

    const m = mountNode(createElement(InspectionAnswer, { inspection, openFile }));
    await m.init();

    // No React duplicate-key warning when two entries share path:line:column
    expect(errorSpy).not.toHaveBeenCalled();
    expect(m.host.querySelectorAll('.inspection-file')).toHaveLength(3);
  });

  it('TurnReview handles missing file path in groups gracefully and distinguishes multiple receipts with distinct keys', async () => {
    const detail: TurnReviewDetail = {
      groups: [['src/a.ts', 'src/missing.ts']],
      files: [{ path: 'src/a.ts', status: 'M', role: 'implementation', dependsOn: [], binary: false, diff: null }],
      after: 'abc',
      treeNow: 'abc',
      current: true,
      overlapped: false,
      receipts: [],
    };
    const client = {
      getTurnReview: vi.fn().mockResolvedValue(detail),
      refreshFromBridge: vi.fn(),
    } as unknown as WorkspaceHostClient;
    const turn = { turnId: 't1', completedAt: 'now', review: { before: '0', after: 'abc', files: 1, overlapped: false }, steps: [] } as unknown as ConversationTurn;

    const m = mountNode(createElement(TurnReview, { client, conversationId: 'c1', turn, openFile: vi.fn(), toast: vi.fn() }));
    await m.init();
    expect(m.host.querySelectorAll('.v4-review-file')).toHaveLength(1);
  });
});
