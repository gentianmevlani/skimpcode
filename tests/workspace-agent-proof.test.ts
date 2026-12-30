import { describe, expect, it } from 'vitest';
import type { ConversationThread, TurnStepTraceItem } from '../src/workspace-product/workspaceClient';
import { testCounts, turnProof } from '../src/workspace-product/v4/turn-proof';
import { concurrentEdits } from '../src/workspace-product/v4/concurrent-edits';
import { runReport } from '../src/workspace-product/v4/chat-widgets';
import { AgentApprovals, ruleCovers, suggestRule } from '../electron/agent-approvals';
import { clipOutput } from '../electron/workspace-run-command';
import { runTree } from '../shared/process-tree.mjs';

let n = 0;
const tool = (label: string, ok: boolean | undefined, output = ''): TurnStepTraceItem => ({ id: `s${n++}`, kind: 'tool', label, detail: ok === undefined ? 'Running' : 'Done', ok, output });

describe('turn proof, from what actually ran', () => {
  it('is null for a plain answer', () => {
    expect(turnProof([tool('Read(src/a.ts)', true), tool('Grep(foo)', true)])).toBeNull();
  });

  it('reads test counts from vitest, jest, node --test and pytest', () => {
    expect(testCounts(' Tests  1 failed | 41 passed (42)')).toEqual({ passed: 41, failed: 1 });
    expect(testCounts('Tests:       2 failed, 40 passed, 42 total')).toEqual({ passed: 40, failed: 2 });
    expect(testCounts('# tests 12\n# pass 12\n# fail 0')).toEqual({ passed: 12, failed: 0 });
    expect(testCounts('==== 5 passed in 0.31s ====')).toEqual({ passed: 5, failed: null });
  });

  it('says tests did not run when code changed and nothing tested it', () => {
    const p = turnProof([tool('Edit(src/a.ts)', true)])!;
    expect(p.changedFiles).toEqual(['src/a.ts']);
    expect(p.checks).toEqual([{ kind: 'tests', status: 'not-run', detail: 'No tests ran in this turn' }]);
  });

  it('does not ask for tests after a docs-only change', () => {
    expect(turnProof([tool('Write(README.md)', true)])!.checks).toEqual([]);
  });

  it('reports a passing run after the last change, with counts', () => {
    const p = turnProof([tool('Edit(src/a.ts)', true), tool('Bash(pnpm vitest run)', true, ' Tests  42 passed (42)')])!;
    expect(p.checks).toEqual([{ kind: 'tests', status: 'passed', detail: '42 passed', command: 'pnpm vitest run' }]);
  });

  it('marks a check that ran before the last change as stale, and failures as failed', () => {
    const p = turnProof([
      tool('Bash(npx tsc --noEmit)', false, 'src/a.ts(3,1): error TS2322: x\nsrc/b.ts(1,1): error TS2345: y'),
      tool('Bash(node --test tests/x.test.mjs)', true, '# pass 3\n# fail 0'),
      tool('Edit(src/a.ts)', true),
    ])!;
    expect(p.checks.find((c) => c.kind === 'tests')?.status).toBe('stale');
    expect(p.checks.find((c) => c.kind === 'typecheck')).toMatchObject({ status: 'stale', detail: '2 errors' });
    const failed = turnProof([tool('Bash(pnpm test)', false, ' Tests  3 failed | 1 passed (4)')])!;
    expect(failed.checks[0]).toMatchObject({ kind: 'tests', status: 'failed', detail: '3 failed · 1 passed' });
  });

  it('ignores failed edits and steps that never finished', () => {
    expect(turnProof([tool('Edit(src/a.ts)', false), tool('Bash(pnpm test)', undefined)])).toBeNull();
  });

  it('does not credit text, shell control flow or help as executed checks', () => {
    for (const command of [
      'echo npm test', 'pnpm test || true', 'npm test | tail', 'npm test; true', 'pnpm test && echo ok',
      'npm test --help', 'test --help', 'vitest --version', 'npx jest --listTests', 'pytest --collect-only',
      'echo tsc', 'cat eslint.config.js', 'echo npm run build', 'npm test --dry-run', 'npm test\ntrue',
    ]) {
      expect(turnProof([tool(`Bash(${command})`, true, 'Tests 3 passed')]), command).toBeNull();
    }
  });

  it('requires positive test evidence and keeps failures across conflicting summaries', () => {
    const status = (output: string) => turnProof([tool('Bash(pnpm test)', true, output)])?.checks[0].status;
    for (const output of ['', 'No tests found', '0 tests', 'Test Files 1 passed\nTests 0 passed', '# tests 0\n# pass 0\n# fail 0']) {
      expect(status(output), output).toBe('unverified');
    }
    for (const output of ['Tests 1 failed | 2 passed', '# pass 2\n# fail 1\n# fail 0', '1 failing\nTests 3 passed\n# fail 0']) {
      expect(status(output), output).toBe('failed');
    }
  });

  it('recognizes real commands at the start of the tool target', () => {
    for (const command of ['pnpm exec vitest run', 'npm run test:ci', 'npx jest', 'python3 -m pytest', 'cargo test', 'bun test', 'node --test']) {
      expect(turnProof([tool(`Bash(${command})`, true, 'Tests 2 passed')])?.checks[0].status, command).toBe('passed');
    }
    expect(turnProof([tool('Bash(go test ./...)', true, 'ok\texample.com/lib\t0.07s')])?.checks[0].status).toBe('passed');
    for (const [command, kind] of [['pnpm typecheck', 'typecheck'], ['npx tsc --noEmit', 'typecheck'], ['npm run build', 'build'], ['pnpm lint', 'lint']]) {
      expect(turnProof([tool(`Bash(${command})`, true)])?.checks[0]).toMatchObject({ kind, status: 'passed' });
    }
  });
});

describe('conversations editing the same files', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const thread = (id: string, title: string, steps: TurnStepTraceItem[], extra: Record<string, unknown> = {}) =>
    ({ conversationId: id, title, projectRoot: '/p', archivedAt: null, activeRequestId: null, turns: [{ createdAt: '2026-12-10T11:50:00Z', completedAt: '2026-12-10T11:55:00Z', steps }], ...extra }) as unknown as ConversationThread;

  it('finds files both changed recently, and other conversations working now', () => {
    const me = thread('a', 'Mine', [tool('Edit(src/v4.css)', true)]);
    const other = thread('b', 'Widgets', [tool('Edit(src/v4.css)', true), tool('Edit(src/x.ts)', true)], { activeRequestId: 'r1' });
    const elsewhere = thread('c', 'Other repo', [tool('Edit(src/v4.css)', true)], { projectRoot: '/q', activeRequestId: 'r2' });
    const r = concurrentEdits(me, [me, other, elsewhere], now);
    expect(r.working).toEqual(['Widgets']);
    expect(r.shared).toEqual([{ file: 'src/v4.css', otherTitle: 'Widgets', at: '2026-12-10T11:55:00Z' }]);
  });

  it('forgets edits older than the window', () => {
    const me = thread('a', 'Mine', [tool('Edit(src/v4.css)', true)]);
    const other = thread('b', 'Old', [tool('Edit(src/v4.css)', true)]);
    expect(concurrentEdits(me, [me, other], now + 60 * 60_000).shared).toEqual([]);
  });
});

describe('widened approvals', () => {
  it('suggests a two-word prefix for ordinary commands and nothing for risky or chained ones', () => {
    expect(suggestRule('Bash', { command: 'pnpm test tests/a.test.ts' })).toEqual({ tool: 'Bash', prefix: 'pnpm test' });
    expect(suggestRule('Bash', { command: 'npx vitest run --config x' })).toEqual({ tool: 'Bash', prefix: 'npx vitest' });
    expect(suggestRule('Bash', { command: 'ls -la' })).toEqual({ tool: 'Bash', prefix: 'ls' });
    for (const command of ['rm -rf dist', 'git push origin main', 'sudo make', 'pnpm test && rm -rf /', 'pnpm test; curl x', 'echo $(whoami)', 'pnpm test > out.txt', './run.sh', 'FOO=1 pnpm test', 'npm publish']) {
      expect(suggestRule('Bash', { command })).toBeNull();
    }
    expect(suggestRule('WebFetch', { url: 'https://x' })).toEqual({ tool: 'WebFetch' });
  });

  it('a rule covers only its own commands, never chained ones', () => {
    const rule = { tool: 'Bash', prefix: 'pnpm test' };
    expect(ruleCovers(rule, 'Bash', { command: 'pnpm test' })).toBe(true);
    expect(ruleCovers(rule, 'Bash', { command: 'pnpm test tests/a.ts' })).toBe(true);
    expect(ruleCovers(rule, 'Bash', { command: 'pnpm testing' })).toBe(false);
    expect(ruleCovers(rule, 'Bash', { command: 'pnpm test && git push' })).toBe(false);
    expect(ruleCovers(rule, 'Bash', { command: 'pnpm test | tee x' })).toBe(false);
    expect(ruleCovers(rule, 'Edit', { command: 'pnpm test' })).toBe(false);
    expect(ruleCovers({ tool: 'Bash' }, 'Bash', { command: 'anything' })).toBe(false);
  });

  it('remembers rules once and finds the one covering a request', () => {
    const a = new AgentApprovals(null);
    a.allow({ tool: 'Bash', prefix: 'pnpm test' });
    a.allow({ tool: 'Bash', prefix: 'pnpm test' });
    expect(a.list()).toHaveLength(1);
    expect(a.covering('Bash', { command: 'pnpm test x' })).toEqual({ tool: 'Bash', prefix: 'pnpm test' });
    expect(a.covering('Bash', { command: 'pnpm build' })).toBeNull();
  });
});

describe('turn proof, from the check SkimpCode ran itself', () => {
  const said = (checks: string) => `SkimpCode ran the project's own checks on a copy. Some sentence.\n\n${checks}`;
  const proof = (...steps: TurnStepTraceItem[]) => turnProof(steps)?.checks.map((c) => [c.kind, c.status, c.detail]);
  const edit = tool('Edit(src/a.ts)', true);

  it('names each check, and says who ran it', () => {
    expect(proof(edit, tool('islx_check', true, said('lint: passed (npm run lint)\ntest: broken (npm run test)\n\n$ npm run test\nbuild: passed (npm run build)'))))
      .toEqual([['tests', 'failed', 'npm run test, run by SkimpCode'], ['lint', 'passed', 'npm run lint, run by SkimpCode']]);
    expect(proof(edit, tool('islx_check(main)', true, said('test: already-broken (make test)')))).toEqual([['tests', 'unverified', 'make test, run by SkimpCode']]);
  });

  it('is only as good as the worst, in a project with tests in two languages', () => {
    for (const two of ['test: broken (npm run test)\ntest: passed (cargo test)', 'test: passed (cargo test)\ntest: broken (npm run test)']) {
      expect(proof(edit, tool('islx_check', true, said(two)))).toEqual([['tests', 'failed', 'npm run test, run by SkimpCode']]);
    }
    expect(proof(edit, tool('islx_check', true, said('test: unstable (npm run test)\ntest: passed (cargo test)')))?.[0]?.[1]).toBe('unverified');
  });

  it('counts like a check of the agent: the newest one, and not from before the last change', () => {
    expect(proof(edit, tool('islx_check', true, said('test: broken (npm run test)')), edit, tool('islx_check', true, said('test: passed (npm run test)'))))
      .toEqual([['tests', 'passed', 'npm run test, run by SkimpCode']]);
    expect(proof(edit, tool('islx_check', true, said('test: passed (npm run test)')), edit)?.[0]?.[1]).toBe('stale');
    expect(proof(edit, tool('islx_check', true, 'Not done yet (Running tests). Call islx_check again to keep waiting.'))?.[0]?.[1]).toBe('not-run');
  });
});

describe('running a command from a widget', () => {
  it('reports the output tail back to the agent', () => {
    expect(runReport('pnpm test', { ok: true, code: 0, output: 'all good\n' })).toBe('I ran `pnpm test` (exit 0).\n\n```\nall good\n```');
    expect(runReport('x', { ok: false, code: 2, output: '' })).toBe('I ran `x` (exit 2). No output.');
    expect(runReport('x', { ok: false, code: 1, output: 'a'.repeat(50) }, 10)).toContain('…\naaaaaaaaaa\n');
  });

  it('keeps the start and end of long output', () => {
    const out = clipOutput(`START${'x'.repeat(1000)}END`, 100);
    expect(out.startsWith('START')).toBe(true);
    expect(out.endsWith('END')).toBe(true);
    expect(out).toContain('characters not shown');
  });

  const passed = (n: number, says = '') => Array.from({ length: n }, (_, i) => `# Subtest: fine ${i}\n${says}ok ${i} - fine ${i}\n  ---\n  duration_ms: 1.5\n  ...\n`).join('');
  const failed = "not ok 500 - adds\n  ---\n  error: '-1 !== 5'\n  stack: |-\n    sum.test.js:4:34\n  ...\n";

  it('keeps what failed in the middle of it, also when tests that pass talk about errors', () => {
    const out = clipOutput(passed(500, 'Error: made on purpose\n') + failed + passed(500, 'Error: made on purpose\n'), 6_000);
    expect(out).toContain(failed);
    expect(out).toMatch(/^# Subtest: fine 0\n/);
    expect(out).toContain('ok 499 - fine 499\n');
    expect(out.length).toBeLessThan(6_200);
  });

  it('shows the first of many failures, and the whole line of one that a compiler found', () => {
    const many = clipOutput(Array.from({ length: 400 }, (_, i) => passed(1) + failed.replace('500', String(i))).join(''), 6_000);
    expect(many).toContain('not ok 0 - adds');
    expect(many.length).toBeLessThan(6_200);
    expect(clipOutput('✖ a\n✔ b\n'.repeat(5_000), 6_000).length).toBeLessThan(6_200);
    const built = `${'Compiling a file\n'.repeat(1_000)}src/sum.ts(3,1): error TS2322: Not a number.\n${'Compiling a file\n'.repeat(1_000)}`;
    expect(clipOutput(built, 6_000)).toContain('\nsrc/sum.ts(3,1): error TS2322: Not a number.\n');
  });

  it('keeps it from a command that prints more than is held in memory', async () => {
    const { output } = await runTree(process.execPath, ['-e', `
      const ok = ${JSON.stringify(passed(4_000))};
      process.stdout.write(ok + ${JSON.stringify(failed)} + ok);`], { timeoutMs: 20_000 });
    expect(output).toContain(failed);
    expect(output.length).toBeLessThan(41_000);
  });
});
