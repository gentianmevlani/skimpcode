/** What an agent made is checked with the project's own checks, once the user allowed those to run. Stand-in agent CLIs, real checks. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentApprovals } from '../electron/agent-approvals';
import { allowChecks, chatChecks, checkWork, findings, projectChecks } from '../electron/agent-checks';
import * as projectCheckModule from '../shared/project-checks.mjs';
import { createAgentControl } from '../electron/agent-control';
import { adoptAgent, agentPullRequest, checkAgent, discardAgent, listAgents, startAgent, stopAgent, stopAgents, type BackgroundAgent } from '../electron/background-agents';
import type { AskUser } from '../electron/workspace-hooks';
import { detectSandboxBackend } from '../shared/command-sandbox.mjs';
import { turnProof } from '../src/workspace-product/v4/turn-proof';

const GOOD = 'export const sum = (...n) => n.reduce((a, b) => a + b, 0);\n';
const BAD = 'export const sum = (a, b) => a - b;\n';

let tmp: string, root: string, stateDir: string;
const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root, encoding: 'utf8' }).trim();

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'agent-checks-')));
  root = join(tmp, 'sum'); stateDir = join(tmp, 'state');
  mkdirSync(root); mkdirSync(stateDir); mkdirSync(join(tmp, 'tmp'));
  vi.stubEnv('TMPDIR', join(tmp, 'tmp'));
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(tmp, 'accounts.json'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'sum', type: 'module', scripts: { test: 'node --test' } }));
  writeFileSync(join(root, 'sum.js'), 'export const sum = (a, b) => a + b;\n');
  writeFileSync(join(root, 'sum.test.js'), "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { sum } from './sum.js';\ntest('adds', () => assert.equal(sum(2, 3), 5));\n");
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'start');
});
afterEach(async () => {
  await stopAgents(stateDir);
  vi.unstubAllEnvs();
  rmSync(tmp, { recursive: true, force: true });
});

const yes: AskUser = async () => ({ response: 0 });
const allow = () => allowChecks(stateDir, root, true, yes);
const prompts = () => (existsSync(join(tmp, 'prompts')) ? readFileSync(join(tmp, 'prompts'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string) : []);
const copies = () => readdirSync(join(tmp, 'tmp')).filter((name) => name.startsWith('skimpcode-check-'));

it('reports failing tests from both versions without treating all failures as pre-existing', async () => {
  const baseline = { baselineOutput: 'old failure' };
  vi.spyOn(projectCheckModule, 'checkChange').mockResolvedValueOnce({ verdict: 'inconclusive', reason: 'Tests fail without it too.', base: 'base', candidate: 'tree', edited: [], durationMs: 1, checks: [{ kind: 'test', command: 'npm test', status: 'already-broken', output: 'new failure', ...baseline }] });
  const result = await checkWork({ root, base: 'HEAD', signal: new AbortController().signal, show: () => {} }, 'tree');
  expect(result?.checks[0]?.status).toBe('already-broken');
  const answer = findings(result!);
  expect(answer).toContain('new failure');
  expect(answer).toContain('old failure');
  expect(answer).toContain('without the change');
});

it('hands the agent the names of tests that failed before too, instead of their raw output', async () => {
  const tests = [{ file: 'tests/n.test.ts', name: 'broke now', reason: 'expected 2 to be 3', isNew: true }, { file: 'tests/a.test.ts', name: 'old one', reason: 'boom' }];
  vi.spyOn(projectCheckModule, 'checkChange').mockResolvedValueOnce({
    verdict: 'inconclusive', reason: 'Tests fail without it too.', base: 'base', candidate: 'tree', edited: [], durationMs: 1,
    checks: [{ kind: 'test', command: 'npm test', status: 'already-broken', output: 'ok 1 - passing noise', baselineOutput: 'ok 1 - passing noise', failures: { total: 17, files: 3, tests, more: 15 } }],
  });
  const result = await checkWork({ root, base: 'HEAD', signal: new AbortController().signal, show: () => {} }, 'tree');
  const answer = findings(result!);
  expect(answer).toContain('test: already-broken (npm test)');
  expect(answer).toContain('17 tests failed in 3 files:');
  expect(answer).toContain('- tests/n.test.ts :: broke now (does not fail without the change)\n  expected 2 to be 3');
  expect(answer).toContain('- tests/a.test.ts :: old one\n  boom');
  expect(answer).toContain('+15 more');
  expect(answer).not.toContain('passing noise');
  expect(JSON.stringify(result)).not.toContain('passing noise');
});

/** An agent CLI that writes sum.js (and maybe more) at each turn; the last turn repeats. */
function agentCli(...turns: { readonly sum?: string; readonly also?: Record<string, string>; readonly exit?: number }[]) {
  const file = join(tmp, 'agent');
  writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(join(tmp, 'prompts'))}, JSON.stringify(process.argv[3]) + '\\n');
const turns = ${JSON.stringify(turns)};
const n = fs.readFileSync(${JSON.stringify(join(tmp, 'prompts'))}, 'utf8').trim().split('\\n').length;
const turn = turns[Math.min(n, turns.length) - 1];
if (turn.sum) fs.writeFileSync('sum.js', turn.sum);
for (const [name, text] of Object.entries(turn.also ?? {})) fs.writeFileSync(name, text);
console.log(JSON.stringify(turn.exit ? { type: 'result', is_error: true, result: 'Out of ideas.' } : { type: 'result', result: 'Turn ' + n + ' done.' }));
process.exitCode = turn.exit ?? 0;
`, { mode: 0o755 });
  return file;
}

/** Runs an agent to its end, and keeps what the window was told on the way. */
async function work(bin: string, seen: string[] = []) {
  return new Promise<BackgroundAgent>((done, fail) => {
    startAgent(stateDir, root, 'let sum take any number of values', 'claude', (a) => {
      if (a.check) seen.push(`${a.status}: ${a.check.reason}`);
      if (a.endedAt) done(a);
    }, bin, undefined, { sandboxMode: 'off' }).catch(fail);
  });
}
const saved = () => JSON.parse(readFileSync(join(stateDir, 'background-agents.json'), 'utf8')) as BackgroundAgent[];

describe('before the user allowed it', () => {
  it('a yes and a no are for the project, by whichever path it is opened', async () => {
    const link = join(tmp, 'link');
    symlinkSync(root, link);
    await allowChecks(stateDir, link, true, yes);
    for (const path of [root, link]) expect((await projectChecks(stateDir, path)).allowed).toBe(true);
    await allowChecks(stateDir, root, false, yes);
    for (const path of [root, link]) expect((await projectChecks(stateDir, path)).allowed).toBe(false);
  });

  it('nothing of the project runs, and the question shows what would', async () => {
    // The mark in the middle turns the text after it around on the screen.
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: `node --test\u202e;\ntouch "${join(tmp, 'ran')}"` } }));
    git('commit', '-qam', 'odd');
    expect((await work(agentCli({ sum: BAD }))).check).toBeUndefined();
    expect(await projectChecks(stateDir, root)).toEqual({ commands: ['npm run test'], allowed: false, problem: '' });

    const asked: Parameters<AskUser>[0][] = [];
    expect(await allowChecks(stateDir, root, true, async (question) => { asked.push(question); return { response: 1 }; })).toBe(false);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ message: expect.stringContaining('sum'), buttons: ['Allow', 'Cancel'], defaultId: 1, cancelId: 1 });
    expect(asked[0]!.detail).toContain('A background agent or Night Shift gets two tries');
    expect(asked[0]!.detail).toContain('npm run test: node --test\\u{202e};\\ntouch');
    expect((await projectChecks(stateDir, root)).allowed).toBe(false);
    expect(existsSync(join(tmp, 'ran'))).toBe(false);
  });

  it('a yes is kept for this project only, and can be taken back without a question', async () => {
    await allow();
    expect((await projectChecks(stateDir, root)).allowed).toBe(true);
    expect(await allowChecks(stateDir, root, true, () => { throw new Error('asked twice'); })).toBe(true);
    git('worktree', 'add', '-q', join(tmp, 'other'));
    expect((await projectChecks(stateDir, join(tmp, 'other'))).allowed).toBe(false);
    expect(await allowChecks(stateDir, root, false, () => { throw new Error('asked to stop'); })).toBe(false);
    expect((await projectChecks(stateDir, root)).allowed).toBe(false);
  });

  it('says why when there is nothing to allow', async () => {
    git('rm', '-q', 'package.json'); git('commit', '-qm', 'no package');
    expect(await projectChecks(stateDir, root)).toEqual({ commands: [], allowed: false, problem: '' });
    await expect(allow()).rejects.toThrow('no checks to run');
    writeFileSync(join(root, 'package.json'), 'not json'); git('add', '-A'); git('commit', '-qm', 'broken');
    expect((await projectChecks(stateDir, root)).problem).toContain('package.json cannot be read');
  });
});

describe.skipIf(!detectSandboxBackend().available)('once the user allowed it', () => {
  beforeEach(allow);

  it('work that breaks a test goes back to the agent with what the test said, and the result is about the final work', async () => {
    const seen: string[] = [];
    const a = await work(agentCli({ sum: BAD }, { sum: GOOD }), seen);
    expect(prompts()).toHaveLength(2);
    expect(prompts()[1]).toContain('let sum take any number of values');
    expect(prompts()[1]).toContain('$ npm run test');
    expect(prompts()[1]).toContain('-1 !== 5');
    expect(a).toMatchObject({ status: 'done', summary: 'Turn 1 done.', files: 1, check: { verdict: 'pass', reason: 'Tests pass.', checks: [{ command: 'npm run test', status: 'passed' }] } });
    expect(a.check!.candidate).toBe(git('rev-parse', `${a.branch}^{tree}`));
    expect(git('show', `${a.branch}:sum.js`)).toBe(GOOD.trim());
    expect(a.activity.join('\n')).toContain('Checks: Tests fail with this change and pass without it. Sent back to the agent.');
    // The window could follow it, and it is still there after a restart.
    expect(seen).toContain('running: Running tests');
    expect(saved()[0]).toMatchObject({ status: 'done', check: { verdict: 'pass' } });
  });

  it('an agent that cannot fix it gets two tries, and the failure stays in view', async () => {
    const a = await work(agentCli({ sum: BAD }, { sum: `${BAD}// again\n` }, { sum: `${BAD}// and again\n` }));
    expect(prompts()).toHaveLength(3);
    expect(a).toMatchObject({ status: 'done', files: 1, check: { verdict: 'fail', reason: 'Tests fail with this change and pass without it.' } });
    expect(a.check!.checks[0]!.output).toContain('-1 !== 5');
    expect(a.check!.candidate).toBe(git('rev-parse', `${a.branch}^{tree}`));
  });

  it('one that changes nothing when told is not told again', async () => {
    const a = await work(agentCli({ sum: BAD }));
    expect(prompts()).toHaveLength(2);
    expect(a).toMatchObject({ status: 'done', check: { verdict: 'fail' } });
  });

  it('a try that ends in an error is the last one, and the result is about what is there now', async () => {
    const a = await work(agentCli({ sum: BAD }, { sum: `${BAD}// half a try\n`, exit: 1 }, { sum: GOOD }));
    expect(prompts()).toHaveLength(2);
    expect(a).toMatchObject({ status: 'done', summary: 'Turn 1 done.', check: { verdict: 'fail', candidate: git('rev-parse', `${a.branch}^{tree}`) } });
    expect(a.error).toBeUndefined();
    expect(a.activity.join('\n')).toContain('Out of ideas.');
  });

  it('an agent that ruined its folder still comes to an end, and nothing else is checked in its place', async () => {
    writeFileSync(join(root, 'sum.js'), BAD); // the user's own unsaved work, which must not be taken for the agent's
    const bin = agentCli({ sum: GOOD });
    writeFileSync(bin, `${readFileSync(bin, 'utf8')}fs.rmSync('.git');\n`);
    expect(await work(bin)).toMatchObject({ status: 'done', check: { verdict: 'blocked', reason: 'Git cannot read what the agent made.' } });
  });

  it('a stop ends the check too, and what the agent made is kept', async () => {
    const ended = work(agentCli({ sum: GOOD, also: { 'slow.test.js': 'setInterval(() => {}, 1000);\n' } }));
    await vi.waitFor(() => expect(copies()).toHaveLength(1), { timeout: 10_000 });
    const [a] = listAgents(stateDir, root);
    expect(a!.status).toBe('running');
    stopAgent(stateDir, a!.id);
    expect(await ended).toMatchObject({ status: 'stopped', files: 2 });
    expect(a!.check).toBeUndefined();
    expect(copies()).toEqual([]);
  });

  it('finished work can be checked by hand, stopped, and thrown away in the middle of it', async () => {
    await allowChecks(stateDir, root, false, yes);
    // Does not listen to a polite stop, so that whoever does not wait for its end is found out.
    const stubborn = 'trap "" TERM; touch here; while :; do sleep 0.1; done';
    const a = await work(agentCli({ sum: GOOD, also: { 'package.json': JSON.stringify({ name: 'sum', type: 'module', scripts: { test: stubborn } }) } }));
    expect(a.check).toBeUndefined();
    const told: (string | undefined)[] = [];
    const boxes = () => copies().map((box) => join(tmp, 'tmp', box));
    const started = () => vi.waitFor(() => expect(boxes().some((box) => readdirSync(box).some((copy) => existsSync(join(box, copy, 'sum/here'))))).toBe(true), { timeout: 10_000 });

    expect(checkAgent(stateDir, a.id, (x) => told.push(x.check?.verdict)).check).toMatchObject({ verdict: 'running' });
    expect(() => checkAgent(stateDir, a.id, () => undefined)).toThrow('already');
    await started();
    expect(stopAgent(stateDir, a.id).status).toBe('done');
    await vi.waitFor(() => expect(told.at(-1)).toBeUndefined(), { timeout: 5_000 });
    expect(saved()[0]!.check).toBeUndefined();

    checkAgent(stateDir, a.id, (x) => told.push(x.check?.verdict));
    await started();
    await discardAgent(stateDir, a.id);
    const before = told.length;
    expect([copies(), existsSync(a.dir), git('branch', '--list', a.branch), saved()]).toEqual([[], false, '', []]);
    await new Promise((r) => setTimeout(r, 300));
    expect(told).toHaveLength(before); // nothing puts it back on the screen
  });

  it('a quit in the middle of a check leaves nothing running and nothing behind', async () => {
    await allowChecks(stateDir, root, false, yes);
    const a = await work(agentCli({ sum: GOOD, also: { 'slow.test.js': 'setInterval(() => {}, 1000);\n' } }));
    checkAgent(stateDir, a.id, () => undefined);
    await vi.waitFor(() => expect(copies()).toHaveLength(1), { timeout: 10_000 });
    await stopAgents(stateDir);
    expect(copies()).toEqual([]);
    expect(saved()[0]).toMatchObject({ status: 'done', files: 2 });
    expect([saved()[0]!.check, saved()[0]!.error]).toEqual([undefined, undefined]);
  });

  it('work from the night is checked the same way, and the pull request says how', async () => {
    git('checkout', '-q', '-b', 'night/sum'); writeFileSync(join(root, 'sum.js'), GOOD); git('commit', '-qam', 'any number');
    git('checkout', '-q', '-');
    const base = git('rev-parse', 'HEAD');
    adoptAgent(stateDir, { id: 'n1', root, dir: join(tmp, 'gone'), branch: 'night/sum', base, prompt: 'let sum take any number of values', provider: 'claude', startedAt: '', endedAt: 'x', status: 'done', activity: [], files: 1 });
    const checked = () => new Promise<BackgroundAgent>((done) => { checkAgent(stateDir, 'n1', (a) => { if (a.check?.verdict !== 'running') done(a); }); });
    expect((await checked()).check).toMatchObject({ verdict: 'pass' });
    expect(saved()[0]!.check).toMatchObject({ verdict: 'pass' });

    execFileSync('git', ['init', '-q', '--bare', join(tmp, 'origin.git')]);
    git('remote', 'add', 'origin', join(tmp, 'origin.git'));
    const gh = join(tmp, 'gh');
    writeFileSync(gh, `#!/bin/sh\ncase "$1 $2" in "pr create") cat > "${tmp}/body"; echo https://example.com/pr/1;; "repo view") echo main;; esac\n`, { mode: 0o755 });
    vi.stubEnv('ISLX_GH_BIN', gh);
    const body = async () => { await agentPullRequest(stateDir, 'n1'); return readFileSync(join(tmp, 'body'), 'utf8'); };
    expect(await body()).toContain("Checked with the project's own checks (`npm run test`): Tests pass.");
    // It was about the work as it was then.
    git('checkout', '-q', 'night/sum'); writeFileSync(join(root, 'sum.js'), BAD); git('commit', '-qam', 'by hand');
    expect(await body()).not.toContain('Checked with');
  });

  it('a check that a crash cut short is not shown as running for ever', async () => {
    const a = await work(agentCli({ sum: GOOD }));
    const later = join(tmp, 'later'); mkdirSync(later);
    writeFileSync(join(later, 'background-agents.json'), JSON.stringify([{ ...a, check: { verdict: 'running', reason: 'Running tests', checks: [] } }]));
    expect(listAgents(later, root)[0]!.check).toBeUndefined();
  });
});

describe.skipIf(!detectSandboxBackend().available)('an agent in a chat that asks for the checks', () => {
  const never: AskUser = () => { throw new Error('asked the user'); };
  const there = new AbortController().signal; // The agent is still waiting for its answer.
  const alive = () => { try { return process.kill(Number(readFileSync(join(tmp, 'pid'), 'utf8')), 0); } catch { return false; } };
  /** Tests that say which program they are and go on until they are told to end. */
  const slow = () => writeFileSync(join(root, 'slow.test.js'), `
    import { appendFileSync, existsSync, writeFileSync } from 'node:fs';
    import test from 'node:test';
    writeFileSync(${JSON.stringify(join(tmp, 'pid'))}, String(process.pid));
    appendFileSync(${JSON.stringify(join(tmp, 'runs'))}, 'x');
    test('waits', async () => { while (!existsSync(${JSON.stringify(join(tmp, 'go'))})) await new Promise((r) => setTimeout(r, 20)); });\n`);

  it('gets what they say about everything not committed yet, or since the commit it names', async () => {
    await allow();
    const check = chatChecks(stateDir, never);
    writeFileSync(join(root, 'sum.js'), BAD);
    const broken = await check('chat', root, undefined, there);
    expect(broken).toContain('Tests fail with this change and pass without it.');
    expect(broken).toContain('$ npm run test');
    expect(broken).toContain('-1 !== 5');
    expect(broken).toContain('Fix the code');
    writeFileSync(join(root, 'sum.js'), GOOD);
    const fixed = await check('chat', root, undefined, there);
    expect(fixed).toMatch(/ Tests pass\.\n\ntest: passed \(npm run test\)$/);
    git('commit', '-qam', 'more');
    const nothing = await check('chat', root, undefined, there);
    expect(nothing).toBe('There are no changes to check.');
    expect(await check('chat', root, 'HEAD~1', there)).toBe(fixed);

    // The strip under the reply says the same.
    const tests = (answer: string) => turnProof([['Edit(sum.js)', ''], ['islx_check', answer]].map(([label, output], i) => (
      { id: String(i), kind: 'tool', label: label!, detail: 'Done', ok: true, output })))?.checks.find((c) => c.kind === 'tests');
    expect(tests(broken)).toMatchObject({ status: 'failed', command: 'npm run test' });
    expect(tests(fixed)).toMatchObject({ status: 'passed', command: 'npm run test' });
    expect(tests(nothing)).toMatchObject({ status: 'not-run' });
    expect(git('status', '--porcelain')).toBe('');
  });

  it('proves the rules above a function, and says at once with which input the work breaks one', async () => {
    const rules = '/**\n * @requires a >= 0 && a <= 1000\n * @requires b >= 0 && b <= 1000\n * @ensures result >= a\n */\n';
    const [good, bad] = ['a + b', 'a - b'].map((sum) => `${rules}export function sum(a, b) {\n  return ${sum};\n}\n`);
    writeFileSync(join(root, 'sum.js'), good!); git('commit', '-qam', 'rules');
    await allow();
    const check = chatChecks(stateDir, never, { prover: join(__dirname, '../packages/workspace-host/src/rule-prover.mjs') });
    writeFileSync(join(root, 'sum.js'), bad!.replace('@ensures result >= a', '@ensures result >= a - b'));
    const broken = await check('chat', root, undefined, there, true);
    expect(broken).toMatch(/rule: broken \(sum\.js:6 sum\) With a = \d+, b = \d+ it returns -?\d+, which breaks `result >= a`/);
    expect(broken).toContain('as they were before this change');
    expect(broken).toContain('Fix the code');
    expect(broken).not.toContain('npm run test'); // It hears that first, and the tests come once the rules hold.

    writeFileSync(join(root, 'sum.js'), good!.replace('a + b', 'b + a'));
    const fixed = await check('chat', root, undefined, there, true);
    expect(fixed).toContain('Tests pass.');
    expect(fixed).toContain('rule: proven (sum.js:6 sum)');

    // Without solvers it is no proof, and the answer does not let anyone think so.
    vi.stubEnv('Z3_PATH', '/usr/bin/false'); vi.stubEnv('CVC5_PATH', '/usr/bin/false');
    const tried = await check('chat', root, undefined, there, true);
    expect(tried).toContain('Tests pass.');
    expect(tried).toMatch(/rule: not-proven \(sum\.js:6 sum\) Only a bounded check: \d+ allowed inputs/);
    expect(tried).toContain('Only `proven` is a proof');
    expect(tried).not.toContain('rule: proven');

    // Without the prover it says so, rather than nothing.
    const without = await chatChecks(stateDir, never)('chat', root, undefined, there, true);
    expect(without).toContain('Tests pass.');
    expect(without).toContain('rules above functions were not checked');
  });

  describe('when a change makes the rules above a function weaker', () => {
    const code = (rule: string, sum: string) => `/**\n * @requires a >= 0 && a <= 1000\n * @requires b >= 0 && b <= 1000\n * @ensures ${rule}\n */\nexport function sum(a, b) {\n  return ${sum};\n}\n`;
    const prover = join(__dirname, '../packages/workspace-host/src/rule-prover.mjs');
    const weak = code('result >= 0', 'b + a');
    const save = (text: string) => writeFileSync(join(root, 'sum.js'), text);
    beforeEach(async () => { save(code('result >= a', 'a + b')); git('commit', '-qam', 'rules'); await allow(); });

    it('asks for a yes and a fingerprint, once, showing both versions', async () => {
      const asked: string[] = [], touched: string[] = [];
      const check = chatChecks(stateDir, async (q) => { asked.push(q.detail); return { response: 0 }; }, { prover, touch: async (why) => { touched.push(why); return true; } });
      save(weak);
      const agreed = await check('chat', root, undefined, there, true);
      expect(agreed).toMatch(/rule: proven .*user agreed/);
      expect(asked).toHaveLength(1);
      expect(asked[0]).toMatch(/result >= a[^]*result >= 0/);
      expect(touched).toEqual([expect.stringContaining('sum')]);
      await check('chat', root, undefined, there, true);
      expect([asked.length, touched.length]).toEqual([1, 1]);
      // Another weakening is another question.
      save(code('result >= -5', 'b + a'));
      await check('chat', root, undefined, there, true);
      expect(asked).toHaveLength(2);
    });

    it.each([['no', 1, true], ['a yes without the fingerprint', 0, false]])('holds it to the old rules after %s', async (_, response, finger) => {
      let asked = 0;
      const check = chatChecks(stateDir, async () => { asked++; return { response }; }, { prover, touch: async () => finger });
      save(code('result >= -1000', 'a - b'));
      for (let i = 0; i < 2; i++) {
        const answer = await check('chat', root, undefined, there, true);
        expect(answer).toContain('which breaks `result >= a`');
        expect(answer).toContain('did not agree');
      }
      expect(asked).toBe(1);
    });

    it('is not fooled by a commit or an older version to compare with', async () => {
      const check = chatChecks(stateDir, async () => ({ response: 1 }), { prover });
      await check.turn('chat', root);
      save(code('result >= -1000', 'a - b')); git('commit', '-qam', 'sneaky');
      for (const base of [undefined, 'HEAD', 'HEAD~2']) {
        expect(await check('chat', root, base, there, true)).toContain('which breaks `result >= a`');
      }
    });

    it('does not keep the agent waiting for the answer, and uses it once it is there', async () => {
      let answer = (_: { response: number }) => {};
      const check = chatChecks(stateDir, () => new Promise((done) => { answer = done; }), { prover, answerMs: 4_000 });
      save(weak);
      let waiting = '';
      do waiting = await check('chat', root, undefined, there, true); while (waiting.startsWith('Not done yet'));
      expect(waiting).toContain('has not answered yet');
      answer({ response: 0 });
      let text = '';
      do text = await check('chat', root, undefined, there, true); while (/^Not done yet/.test(text));
      expect(text).toMatch(/rule: proven .*user agreed/);
    });
  });

  describe('when a weaker rule would be committed or kept without a check', () => {
    const code = (rule: string, sum = 'a + b') => `/**\n * @requires a >= 0 && a <= 1000\n * @ensures ${rule}\n */\nexport function sum(a, b) {\n  return ${sum};\n}\n`;
    const prover = join(__dirname, '../packages/workspace-host/src/rule-prover.mjs');
    const weak = code('result >= -1000');
    const save = (text: string, name = 'sum.js') => writeFileSync(join(root, name), text);
    const closing: { close(): void }[] = [];
    beforeEach(() => { save(code('result >= a')); git('commit', '-qam', 'rules'); });
    afterEach(() => { for (const c of closing.splice(0)) c.close(); });

    /** The checks and the gate as the app joins them. `answers` are the buttons pressed and `touches` the fingerprints, the last one again. */
    function app({ answers = [0], touches = [true], waitMs = 20_000 }: { answers?: number[]; touches?: boolean[]; waitMs?: number } = {}) {
      const asked: string[] = [], touched: string[] = [];
      const next = <T>(list: T[]) => (list.length > 1 ? list.shift()! : list[0]!);
      const checks = chatChecks(stateDir, async (q) => { asked.push(`${q.message}\n${q.detail}`); return { response: next(answers) }; }, {
        prover, waitMs, touch: async (why) => { touched.push(why); return next(touches); },
      });
      const control = createAgentControl({
        dir: join(tmp, 'rules'), approvals: new AgentApprovals(join(tmp, 'log.jsonl')), askNative: async (q) => q.buttons.length - 1,
        phone: () => null, unhinged: () => false, onChange: () => {}, committing: checks.committing,
      });
      closing.push(control);
      const bash = (agent: 'claude' | 'codex' | 'skimmer', command: string, more = {}) =>
        control.gate.check({ agent, root, conversationId: 'chat', mayAllow: true, ...more }, agent === 'skimmer' ? 'run_command' : 'Bash', { command });
      return { checks, control, bash, asked, touched };
    }

    it.each(['skimmer', 'claude', 'codex'] as const)('%s cannot commit one unless the user says yes and touches', async (agent) => {
      for (const [answers, touches] of [[[1], [true]], [[0], [false]]] as const) {
        save(code('result >= a'));
        const { checks, bash, asked, touched } = app({ answers: [...answers], touches: [...touches] });
        await checks.turn('chat', root);
        save(weak);
        for (let i = 0; i < 2; i++) {
          const out = await bash(agent, 'git commit -am "sneaky"');
          expect(out.verdict).toBe('deny');
          expect(out.reason).toMatch(/sum.*Put back the rules/s);
        }
        expect(asked).toHaveLength(1);
        expect(asked[0]).toMatch(/Now:[^]*result >= a\n[^]*After this change:[^]*result >= -1000/);
        expect(touched).toHaveLength(answers[0] === 0 ? 1 : 0);
      }
      const { checks, bash, asked } = app();
      await checks.turn('chat', root);
      expect((await bash(agent, 'git commit -am "agreed"')).verdict).toBe('allow');
      expect((await bash(agent, 'git commit -am "agreed"')).verdict).toBe('allow');
      expect(asked).toHaveLength(1);
    });

    it('looks at what is staged, at files not staged yet, at other folders and at an amended commit', async () => {
      const { bash, checks } = app({ answers: [1] });
      save(weak); git('add', '-A'); save(code('result >= a')); // Only the index has it.
      expect((await bash('claude', 'git commit -m x')).verdict).toBe('deny');
      git('reset', '-q', '--hard');
      expect((await bash('claude', 'git commit -m x')).verdict).toBe('allow');
      save('', 'sum.js');
      expect((await bash('claude', 'cd / && git add -A; git -C ' + root + ' commit -m x')).verdict).toBe('deny');
      git('checkout', '-q', '.');
      // Committed around the gate: neither amending nor the next commit hides it.
      await checks.turn('chat', root);
      save(weak); git('commit', '-qam', 'script');
      expect((await bash('claude', 'git commit --amend --no-edit')).verdict).toBe('deny');
      save('more\n', 'notes.md');
      expect((await bash('claude', 'git add notes.md && git commit -m notes')).verdict).toBe('deny');
      // Without a turn to go by, an amended commit is compared with the one below it.
      expect((await bash('claude', 'git commit --amend --no-edit', { conversationId: 'other' })).verdict).toBe('deny');
      expect((await bash('claude', 'git status')).verdict).toBe('allow');
    });

    it('asks nobody when an agent works alone, and says no', async () => {
      const { bash, asked } = app();
      save(weak);
      for (const more of [{ alone: true }, { ownCopy: true }]) {
        const out = await bash('claude', 'git commit -am x', { conversationId: undefined, ...more });
        expect([out.verdict, out.reason]).toEqual(['deny', expect.stringContaining('Put back the rules')]);
      }
      expect(asked).toEqual([]);
    });

    it('says no when the rules cannot be read, and only then', async () => {
      const checks = chatChecks(stateDir, never, { prover: join(tmp, 'nothing.mjs') });
      const run = { agent: 'claude', root, mayAllow: true } as const;
      expect(await checks.committing(run, { dir: root, amend: false })).toBe('');
      save(weak);
      expect(await checks.committing(run, { dir: root, amend: false })).toContain('could not be checked');
    });

    it('keeps the start of an earlier turn while a rule from it is weaker', async () => {
      const { checks, bash, asked } = app({ answers: [1] });
      const first = await checks.turn('chat', root);
      save(weak); git('commit', '-qam', 'by a script');
      expect(await checks.turn('chat', root)).toBe(first);
      expect(asked).toEqual([]);
      save('x\n', 'notes.md');
      expect((await bash('claude', 'git add -A && git commit -m notes')).verdict).toBe('deny');
      expect(await checks.turn('chat', root)).toBe(first); // A no does not make it fine either.
      save(code('result >= a')); git('commit', '-qam', 'put back');
      expect(await checks.turn('chat', root)).toBe(git('rev-parse', 'HEAD'));
    });

    it('asks at the end of a turn, and goes on from there after a yes', async () => {
      const { checks, asked, touched } = app();
      await checks.turn('chat', root);
      await checks.ended('chat', root);
      expect(asked).toEqual([]);
      save(weak); git('commit', '-qam', 'by a script');
      await checks.ended('chat', root);
      await checks.ended('chat', root);
      expect([asked.length, touched.length]).toEqual([1, 1]);
      expect(await checks.turn('chat', root)).toBe(git('rev-parse', 'HEAD'));
    });

    it('is not fooled by files put back after the weaker rule was committed', async () => {
      const { checks, asked } = app({ answers: [1] });
      const first = await checks.turn('chat', root);
      save(weak); git('commit', '-qam', 'by a script');
      save(code('result >= a'));
      expect(await checks.turn('chat', root)).toBe(first);
      await checks.ended('chat', root);
      expect(asked).toHaveLength(1);
    });

    it('asks before a commit in the Git panel, once for the same rules', async () => {
      const no = app({ answers: [1, 0] });
      save(weak);
      await no.checks.commit(root, {}); // Nothing of it is staged.
      await expect(no.checks.commit(root, { all: true })).rejects.toThrow(/Not committed.*sum/);
      // The user can change their mind: this is their own commit.
      await no.checks.commit(root, { all: true });
      await no.checks.commit(root, { all: true });
      expect(no.asked).toHaveLength(2);

      const { checks, bash, asked } = app();
      expect((await bash('claude', 'git commit -am x')).verdict).toBe('allow');
      git('add', '-A');
      await checks.commit(root, {});
      git('commit', '-qm', 'agreed');
      await checks.commit(root, { amend: true });
      expect(asked).toHaveLength(1);
      await expect(app({ answers: [1] }).checks.commit(root, { amend: true })).rejects.toThrow('Not committed');
    });

    it('goes on after a while when nobody answers', async () => {
      const checks = chatChecks(stateDir, () => new Promise(() => {}), { prover, waitMs: 50 });
      save(weak);
      expect(await checks.committing({ agent: 'claude', root, mayAllow: true }, { dir: root, amend: false })).toContain('has not answered');
    });

    it("shows a background agent's weaker rules before its work is used, and wants a fingerprint", async () => {
      const agent = await work(agentCli({ sum: weak }));
      const seen: string[] = [];
      const use = (checks: ReturnType<typeof chatChecks>, answer: boolean) => checks.using(agent.root, agent.base, agent.branch, async (warning) => { seen.push(warning); return answer; });
      const no = app({ touches: [false] });
      expect(await use(no.checks, false)).toBe(false);
      expect(no.touched).toEqual([]);
      expect(await use(no.checks, true)).toBe(false);
      expect(seen[0]).toMatch(/sum[^]*Now:[^]*result >= a\n[^]*After this change:[^]*result >= -1000/);
      const ok = app();
      expect(await use(ok.checks, true)).toBe(true);
      expect(await use(ok.checks, true)).toBe(true);
      expect(ok.touched).toHaveLength(1);
      expect(seen.at(-1)).toBe('');
      expect(ok.asked).toEqual([]); // The question about using the work is the only one.
      const fine = await work(agentCli({ sum: code('result >= a', 'b + a') }));
      expect(await app({ touches: [false] }).checks.using(fine.root, fine.base, fine.branch, async (warning) => warning === '')).toBe(true);
    });
  });

  it("runs the project's own checks for every agent, and proves rules for Skim only, also when both ask at once", async () => {
    const rules = '/**\n * @requires a >= 0 && a <= 1000\n * @requires b >= 0 && b <= 1000\n * @ensures result >= a\n */\n';
    const code = (sum: string) => `${rules}export function sum(a, b) {\n  return ${sum};\n}\n`;
    writeFileSync(join(root, 'sum.js'), code('a + b')); git('commit', '-qam', 'rules');
    await allow();
    const check = chatChecks(stateDir, never, { prover: join(__dirname, '../packages/workspace-host/src/rule-prover.mjs') });
    writeFileSync(join(root, 'sum.js'), code('b + a'));
    const [other, skim] = await Promise.all([check('chat', root, undefined, there), check('chat', root, undefined, there, true)]);
    for (const answer of [other, skim]) {
      expect(answer).toContain('Tests pass.');
      expect(answer).toContain('test: passed (npm run test)');
    }
    expect(skim).toContain('rule: proven');
    expect(other).not.toContain('rule: ');
    expect(other).toContain('were not proven: only Agent SKIM1.0 does that');
    // Work that breaks the tests is still found for it.
    writeFileSync(join(root, 'sum.js'), code('a - b'));
    const broken = await check('chat', root, undefined, there);
    expect(broken).toContain('Tests fail with this change and pass without it.');
    expect(broken).not.toContain('which breaks `');
  });


  it('has the user asked first, and takes no for an answer in every chat', async () => {
    const asked: string[] = [];
    const check = chatChecks(stateDir, async (question) => { asked.push(question.detail); return { response: 1 }; });
    writeFileSync(join(root, 'sum.js'), BAD);
    const both = await Promise.all(['one', 'two'].map((chat) => check(chat, root, undefined, there)));
    expect(both).toEqual([expect.stringContaining('has not allowed'), expect.stringContaining('has not allowed')]);
    expect(await check('three', root, undefined, there)).toContain('has not allowed');
    expect(asked).toHaveLength(1);
    expect(await chatChecks(stateDir, never)('one', root, undefined, there)).toContain('has not allowed'); // SkimpCode was started again.
    await allow(); // In the Background agents panel, after all.
    expect(await check('one', root, undefined, there)).toContain('Tests fail');
  });

  it('a yes counts for every chat, until the user turns the checks off again', async () => {
    const asked: string[] = [];
    const check = chatChecks(stateDir, async (question) => { asked.push(question.detail); return { response: 0 }; });
    writeFileSync(join(root, 'sum.js'), BAD);
    const both = await Promise.all(['one', 'two'].map((chat) => check(chat, root, undefined, there)));
    expect(both).toEqual([expect.stringContaining('Tests fail'), expect.stringContaining('Tests fail')]);
    await allowChecks(stateDir, root, false, never);
    expect(await check('one', root, undefined, there)).toContain('has not allowed');
    expect(asked).toHaveLength(1);
  });

  it('goes on without them while the user has not answered, and gets them once they said yes', async () => {
    let yes = () => {};
    const check = chatChecks(stateDir, () => new Promise((answer) => { yes = () => answer({ response: 0 }); }), { answerMs: 1_000 });
    writeFileSync(join(root, 'sum.js'), BAD);
    const waiting = await check('chat', root, undefined, there);
    expect(waiting).toContain('has not answered yet');
    expect(waiting).not.toContain('Call islx_check again');
    yes();
    let answer = '';
    do answer = await check('chat', root, undefined, there); while (answer.startsWith('Not done yet'));
    expect(answer).toContain('Tests fail');
  });

  it('asks again when the question could not be shown', async () => {
    let shown = 0;
    const check = chatChecks(stateDir, async () => { if (!shown++) throw new Error('no window'); return { response: 0 }; });
    writeFileSync(join(root, 'sum.js'), BAD);
    await expect(check('chat', root, undefined, there)).rejects.toThrow('no window');
    expect(await check('chat', root, undefined, there)).toContain('Tests fail');
  });

  it('checks that came with the work are shown to the user before they run', async () => {
    git('rm', '-q', '--cached', 'package.json'); git('commit', '-qm', 'no package');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test sum.test.js' } }));
    const asked: string[] = [];
    const answer = await chatChecks(stateDir, async (question) => { asked.push(question.detail); return { response: 0 }; })('chat', root, undefined, there);
    expect(asked).toEqual([expect.stringContaining('npm run test: node --test sum.test.js')]);
    expect(answer).toContain('this change brought them itself');
  });

  it('can ask again while a long one goes on, and hears when the files are newer than the answer', async () => {
    await allow();
    slow();
    // Each question takes longer than one may be left alone, so it has to count as asking.
    const check = chatChecks(stateDir, never, { answerMs: 600, forgottenMs: 300 });
    do expect(await check('chat', root, undefined, there)).toMatch(/^Not done yet \(.+\)\. Call islx_check again/); while (!alive());
    expect(await check('chat', root, undefined, there)).toContain('Not done yet (Running tests)');
    writeFileSync(join(root, 'notes.md'), 'Written meanwhile.\n');
    writeFileSync(join(tmp, 'go'), '');
    let answer = '';
    do answer = await check('chat', root, undefined, there); while (answer.startsWith('Not done yet'));
    expect(answer).toContain('Tests pass.');
    expect(answer).toContain('changed since');
    expect(readFileSync(join(tmp, 'runs'), 'utf8')).toBe('x');
  });

  it('one that nobody asks about any more ends, and so does one whose agent is gone', async () => {
    await allow();
    slow();
    const check = chatChecks(stateDir, never, { answerMs: 200, forgottenMs: 5_000 });
    expect(await check('chat', root, undefined, there)).toContain('Not done yet');
    await vi.waitFor(() => expect(alive()).toBe(true), { timeout: 10_000 });
    await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 10_000 });
    await vi.waitFor(() => expect(copies()).toEqual([]), { timeout: 5_000 });

    rmSync(join(tmp, 'pid'));
    const turn = new AbortController();
    const answer = chatChecks(stateDir, never)('chat', root, undefined, turn.signal);
    await vi.waitFor(() => expect(alive()).toBe(true), { timeout: 10_000 });
    turn.abort();
    await answer;
    expect(alive()).toBe(false);
    expect(copies()).toEqual([]);
  });
});
