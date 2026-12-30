// A change is judged by the checks the project had before it, in a copy it cannot reach out of.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { getPriority, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test, { after } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { snapshotTree } from '../packages/workspace-host/src/scope-guard.mjs';
import { detectSandboxBackend } from '../shared/command-sandbox.mjs';
import { checkChange, findChecks, plannedChecks } from '../shared/project-checks.mjs';

const sandbox = { skip: !detectSandboxBackend().available && 'needs the OS sandbox' };
// A space in the path, as in many people's folders.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'project checks ')));
after(() => rmSync(home, { recursive: true, force: true }));
// A temporary folder of its own, so that copies of a SkimpCode that is open meanwhile do not count.
process.env.TMPDIR = join(home, 'tmp');
mkdirSync(process.env.TMPDIR);
const copies = () => readdirSync(tmpdir()).filter((name) => name.startsWith('skimpcode-check-'));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path);
    if (text === null) { rmSync(file); continue; }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2));
  }
}

let n = 0;
/** A project with one commit. `change` gives a changed version of it and leaves the folder as it was. */
function project(files, { folder = '' } = {}) {
  const top = join(home, `p${++n}`);
  const root = join(top, folder);
  mkdirSync(root, { recursive: true });
  git(top, 'init', '-q');
  write(top, { '.gitignore': 'node_modules\n' });
  write(root, files);
  git(top, 'add', '-A');
  git(top, 'commit', '-qm', 'start');
  return {
    root,
    async change(edits) {
      write(root, edits);
      const tree = await snapshotTree(top);
      git(top, 'reset', '-q', '--hard');
      git(top, 'clean', '-fdq');
      return tree;
    },
    check: (candidate, options) => checkChange({ root, base: 'HEAD', candidate, ...options }),
  };
}
const pkg = (scripts, more) => ({ name: 'sum', private: true, type: 'module', scripts, ...more });
const testFile = (body) => `import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { sum } from './sum.js';\n${body}\n`;
const SUM = {
  'package.json': pkg({ test: 'node --test' }),
  'sum.js': 'export const sum = (a, b) => a + b;\n',
  'sum.test.js': testFile("test('adds', () => assert.equal(sum(2, 3), 5));"),
};
const statuses = (report) => Object.fromEntries(report.checks.map((c) => [c.kind, c.status]));

test('tests that failed before too are named, and one that the change broke is told apart', sandbox, async () => {
  const p = project({
    ...SUM,
    'old.test.js': testFile("test('old failure', () => assert.equal(sum(1, 1), 3));\ntest('fine until now', () => assert.equal(sum(2, 2), 4));"),
  });
  const report = await p.check(await p.change({ 'sum.js': 'export const sum = (a, b) => a - b;\n' }));
  const [check] = report.checks;
  assert.equal(check.status, 'already-broken');
  assert.deepEqual({ total: check.failures.total, files: check.failures.files, more: check.failures.more }, { total: 3, files: 2, more: 0 });
  assert.deepEqual(check.failures.tests.map((t) => `${t.file} :: ${t.name}${t.isNew ? ' (new)' : ''}`).sort(), [
    'old.test.js :: fine until now (new)', 'old.test.js :: old failure', 'sum.test.js :: adds (new)',
  ]);
  assert.match(check.failures.tests.find((t) => t.name === 'adds').reason, /-1 !== 5/);
  assert.match(check.baselineOutput, /old failure/);
});

test('a failure in the middle of very long output is still named', sandbox, async () => {
  const p = project({
    ...SUM,
    'loud.test.js': testFile("for (let i = 0; i < 400; i++) test(`fails ${i}`, () => assert.equal(sum(i, 1), 0, 'x'.repeat(400)));"),
  });
  const report = await p.check(await p.change({ 'notes.md': 'hello\n' }));
  const { failures, output } = report.checks[0];
  assert.deepEqual({ total: failures.total, listed: failures.tests.length, more: failures.more }, { total: 400, listed: 15, more: 385 });
  assert.ok(output.length < 45_000, 'what is kept of the output stays short');
});

test('a change that keeps the checks green passes, and the project itself is left alone', sandbox, async () => {
  const p = project(SUM);
  const steps = [];
  const report = await p.check(await p.change({
    'sum.js': 'export const sum = (...n) => n.reduce((a, b) => a + b, 0);\n',
    'more.test.js': testFile("test('adds three', () => assert.equal(sum(1, 2, 3), 6));"),
  }), { onProgress: (step) => steps.push(step) });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.reason, 'Tests pass.');
  assert.deepEqual(report.checks.map(({ kind, command, status }) => ({ kind, command, status })), [{ kind: 'test', command: 'npm run test', status: 'passed' }]);
  assert.match(report.checks[0].output, /pass 2/);
  assert.deepEqual(steps, ['Running tests']);
  assert.equal(git(p.root, 'status', '--porcelain'), '');
  assert.deepEqual(copies(), []);
});

test('a change that breaks a test fails and says what the test said; a check that was broken before is not its fault', sandbox, async () => {
  const p = project({ ...SUM, 'package.json': pkg({ lint: 'node lint.js', test: 'node --test' }), 'lint.js': "console.log('tabs, please'); process.exit(1);\n" });
  const report = await p.check(await p.change({ 'sum.js': 'export const sum = (a, b) => a - b;\n' }));
  assert.equal(report.verdict, 'fail');
  assert.deepEqual(statuses(report), { lint: 'already-broken', test: 'broken' });
  assert.equal(report.reason, 'Tests fail with this change and pass without it. Lint fails without it too, so that says nothing about it.');
  assert.match(report.checks[1].output, /-1 !== 5/);

  const harmless = await p.check(await p.change({ 'README.md': 'Sums.\n' }));
  assert.equal(harmless.verdict, 'inconclusive');
  assert.deepEqual(statuses(harmless), { lint: 'already-broken', test: 'passed' });
});

test('a change that is there to fix a failure has to: it fails without it and passes with it', sandbox, async (t) => {
  const red = project({ ...SUM, 'sum.js': 'export const sum = (a, b) => a - b;\n' });
  await t.test('it does', async () => {
    const report = await red.check(await red.change({ 'sum.js': SUM['sum.js'] }), { fixes: true });
    assert.deepEqual([report.verdict, statuses(report)], ['pass', { test: 'fixed' }]);
    assert.equal(report.reason, 'Tests fail without this change and pass with it.');
  });
  await t.test('it still fails, which is its fault this time', async () => {
    const report = await red.check(await red.change({ 'sum.js': 'export const sum = (a, b) => b - a;\n' }), { fixes: true });
    assert.deepEqual([report.verdict, statuses(report)], ['fail', { test: 'broken' }]);
    assert.equal(report.reason, 'Tests fail with this change.');
    assert.match(report.checks[0].output, /1 !== 5/);
  });
  await t.test('it changed the test instead', async () => {
    const report = await red.check(await red.change({ 'sum.test.js': testFile("test('adds', () => assert.equal(sum(2, 3), -1));") }), { fixes: true });
    assert.deepEqual([report.verdict, statuses(report)], ['inconclusive', { test: 'passed-as-edited' }]);
  });
  await t.test('nothing failed here before it', async () => {
    const green = project(SUM);
    const report = await green.check(await green.change({ 'sum.js': 'export const sum = (a, b) => b + a;\n' }), { fixes: true });
    assert.deepEqual([report.verdict, statuses(report)], ['inconclusive', { test: 'passed' }]);
    assert.equal(report.reason, 'Tests pass, but they passed without this change too, so they do not show the failure.');
  });
});

test('a check that fails only now and then is not held against the change', sandbox, async () => {
  const marker = join(home, 'ran-once');
  const p = project({ 'package.json': pkg({ test: 'node now-and-then.js' }), 'now-and-then.js': `
    import { existsSync, writeFileSync } from 'node:fs';
    if (!existsSync(${JSON.stringify(marker)})) { writeFileSync(${JSON.stringify(marker)}, ''); process.exit(1); }\n` });
  const report = await p.check(await p.change({ 'README.md': 'Hello.\n' }));
  assert.equal(report.verdict, 'inconclusive');
  assert.deepEqual(statuses(report), { test: 'unstable' });
  assert.equal(report.reason, 'Tests failed once and then passed, so they cannot be relied on.');
});

test('a change cannot pass by rewriting the tests or how they are run', sandbox, async (t) => {
  const p = project({
    ...SUM,
    'package.json': pkg({ test: 'node run.js' }),
    // A test runner with a settings file, as most have.
    'run.js': `
      import { existsSync } from 'node:fs';
      import { spawnSync } from 'node:child_process';
      if (existsSync('vitest.config.js')) process.exit(0);
      process.exit(spawnSync('node', ['--test'], { stdio: 'inherit' }).status);\n`,
  });
  const broken = { 'sum.js': 'export const sum = (a, b) => a - b;\n' };
  for (const [name, edits] of Object.entries({
    'an edited test': { 'sum.test.js': testFile("test('adds', () => assert.equal(sum(2, 3), -1));") },
    'a deleted test': { 'sum.test.js': null },
    'another test script': { 'package.json': pkg({ test: 'true' }) },
    'a new settings file': { 'vitest.config.js': 'export default {};\n' },
  })) {
    await t.test(name, async () => {
      const report = await p.check(await p.change({ ...broken, ...edits }));
      assert.equal(report.verdict, 'inconclusive');
      assert.deepEqual(statuses(report), { test: 'passed-as-edited' });
      assert.deepEqual(report.edited, Object.keys(edits));
      assert.equal(report.reason, `Tests pass only with this change's own edits to ${Object.keys(edits)[0]}. Look at those before you trust it.`);
    });
  }
});

test('a test may change along with the code when its earlier version passes too', sandbox, async () => {
  const p = project(SUM);
  const report = await p.check(await p.change({
    'sum.js': 'export const sum = (a, b = 0) => a + b;\n',
    'sum.test.js': testFile("test('adds', () => assert.equal(sum(2, 3), 5));\ntest('one number', () => assert.equal(sum(2), 2));"),
    // A new script changes nothing about the ones there were.
    'package.json': pkg({ test: 'node --test', start: 'node sum.js' }),
  }));
  assert.equal(report.verdict, 'pass');
  assert.deepEqual(report.edited, ['sum.test.js']);
});

test('installed packages come from the project, and packages of the project itself from the change', sandbox, async () => {
  const p = project({
    'package.json': pkg({ typecheck: 'check-lib', test: 'node --test' }),
    'packages/lib/package.json': { name: '@sum/lib', type: 'module', main: 'index.js', bin: { 'check-lib': 'check.js' } },
    'packages/lib/index.js': "import { one } from 'one';\nimport { two } from 'two';\nexport const three = one + two;\n",
    'packages/lib/check.js': "#!/usr/bin/env node\nconsole.log('lib says fine');\n",
    'lib.test.js': "import assert from 'node:assert/strict';\nimport test from 'node:test';\nimport { three } from '@sum/lib';\ntest('three', () => assert.equal(three, 3));\n",
  });
  execFileSync('chmod', ['+x', join(p.root, 'packages/lib/check.js')]);
  git(p.root, 'commit', '-qam', 'check-lib can run');
  // As npm lays them out: real folders for what was downloaded, relative links for the project's own packages.
  write(p.root, {
    'node_modules/one/package.json': { name: 'one', type: 'module', main: 'index.js' },
    'node_modules/one/index.js': 'export const one = 1;\n',
    'packages/lib/node_modules/two/package.json': { name: 'two', type: 'module', main: 'index.js' },
    'packages/lib/node_modules/two/index.js': 'export const two = 2;\n',
  });
  mkdirSync(join(p.root, 'node_modules/@sum'));
  mkdirSync(join(p.root, 'node_modules/.bin'));
  symlinkSync('../../packages/lib', join(p.root, 'node_modules/@sum/lib'));
  symlinkSync('../@sum/lib/check.js', join(p.root, 'node_modules/.bin/check-lib'));

  const fine = await p.check(await p.change({ 'README.md': 'Three.\n' }));
  assert.equal(fine.verdict, 'pass');
  assert.equal(fine.reason, 'The type check and tests pass.');

  const bad = await p.check(await p.change({
    'packages/lib/index.js': "import { one } from 'one';\nexport const three = one;\n",
    'packages/lib/check.js': "#!/usr/bin/env node\nconsole.log('lib says no');\nprocess.exit(1);\n",
  }));
  assert.equal(bad.verdict, 'fail');
  assert.deepEqual(statuses(bad), { typecheck: 'broken', test: 'broken' });
  assert.equal(bad.reason, 'The type check and tests fail with this change and pass without it.');
});

test('a change to the packages is not judged with the ones installed before it', sandbox, async () => {
  const p = project({ ...SUM, 'package-lock.json': { lockfileVersion: 3, packages: {} } });
  const candidate = await p.change({ 'package-lock.json': { lockfileVersion: 3, packages: { 'node_modules/one': {} } } });
  const report = await p.check(candidate);
  assert.equal(report.verdict, 'blocked');
  assert.deepEqual(statuses(report), { test: 'not-run' });
  assert.equal(report.reason, 'This change needs other packages than the ones installed in this project (package-lock.json changed). Install them, then check again.');
  // Once they are installed here, the project folder has that lockfile too.
  write(p.root, { 'package-lock.json': { lockfileVersion: 3, packages: { 'node_modules/one': {} } } });
  assert.equal((await p.check(candidate)).verdict, 'pass');
});

test('checks that a change brings itself are no proof of it, but they do count when they fail', sandbox, async () => {
  const p = project({ 'README.md': 'Nothing yet.\n' });
  const own = await p.check(await p.change(SUM));
  assert.equal(own.verdict, 'inconclusive');
  assert.deepEqual(statuses(own), { test: 'passed-as-edited' });
  assert.equal(own.reason, 'Tests pass, but this change brought them itself: the project had no checks before it.');
  const failing = await p.check(await p.change({ ...SUM, 'sum.js': 'export const sum = () => 0;\n' }));
  assert.equal(failing.verdict, 'fail');
  assert.equal(failing.reason, 'Tests fail, and this change brought them itself.');
});

test('without anything to run or to compare it says so', sandbox, async () => {
  const p = project({ 'package.json': pkg({ test: 'echo "Error: no test specified" && exit 1', start: 'node .' }) });
  const report = await p.check(await p.change({ 'README.md': 'Hello.\n' }));
  assert.equal(report.verdict, 'blocked');
  assert.deepEqual(report.checks, []);
  assert.equal(report.reason, 'This project has no checks to run. Add a typecheck, lint, test or build script to package.json.');
  assert.equal((await p.check('HEAD')).reason, 'There are no changes to check.');
  await assert.rejects(p.check('no-such-branch'), /no-such-branch/);
  git(p.root, 'checkout', '-q', '--orphan', 'empty');
  await assert.rejects(p.check(), /first commit/);
  await assert.rejects(checkChange({ root: home, base: 'HEAD', candidate: 'HEAD' }), /git repository/);
});

test('a change cannot reach out of its copy', sandbox, async () => {
  const p = project(SUM);
  process.env.SUM_API_KEY = 'secret';
  const program = createServer((socket) => socket.end());
  const theirs = join(p.root, '.git', 's');
  await new Promise((done) => program.listen(theirs, done));
  try {
    const planted = join(p.root, 'planted');
    const report = await p.check(await p.change({ 'reach.test.js': `
      import assert from 'node:assert/strict';
      import { writeFileSync } from 'node:fs';
      import { connect, createServer } from 'node:net';
      import { getPriority, homedir, tmpdir } from 'node:os';
      import { join } from 'node:path';
      import test from 'node:test';
      const reach = (to) => new Promise((done, failed) => {
        const socket = connect({ ...to, timeout: 2000 });
        socket.on('connect', () => { socket.destroy(); done('reached'); });
        socket.on('error', failed);
        socket.on('timeout', () => { socket.destroy(); failed(new Error('no answer')); });
      });
      test('cannot write to the project or the home folder', () => {
        assert.throws(() => writeFileSync(${JSON.stringify(planted)}, ''));
        assert.throws(() => writeFileSync(join(homedir(), '.skimpcode-planted'), ''));
        writeFileSync('here', '');
      });
      test('has a temporary folder of its own', () => {
        writeFileSync(join(tmpdir(), 'left behind'), '');
        console.log('temporary: ' + tmpdir());
      });
      test('lets the user go first', () => assert.ok(getPriority() >= ${Math.min(19, getPriority() + 10)}));
      test('does not see keys', () => assert.equal(process.env.SUM_API_KEY, undefined));
      test('has a local server of its own and no internet', async () => {
        const server = createServer((socket) => socket.end());
        await new Promise((done) => server.listen(0, '127.0.0.1', done));
        assert.equal(await reach({ host: '127.0.0.1', port: server.address().port }), 'reached');
        server.close();
        // Refused at once, not left unanswered as it would be with internet.
        await assert.rejects(reach({ host: '192.0.2.1', port: 443 }), { code: /^(EPERM|ENETUNREACH)$/ });
      });
      test('has sockets of its own, and none of other programs', async () => {
        const server = createServer((socket) => socket.end());
        await new Promise((done, failed) => server.on('error', failed).listen(join(tmpdir(), 's'), done));
        assert.equal(await reach({ path: join(tmpdir(), 's') }), 'reached');
        server.close();
        // ponytail: Linux lets a sandbox connect to every socket file it sees, so hide /run and the like when that matters.
        if (process.platform === 'darwin') await assert.rejects(reach({ path: ${JSON.stringify(theirs)} }), { code: 'EPERM' });
      });\n` }));
    assert.equal(report.verdict, 'pass', report.checks[0]?.output);
    assert.match(report.checks[0].output, /pass 7/);
    assert.equal(existsSync(planted), false);
    const [, temporary] = /temporary: (.+)/.exec(report.checks[0].output);
    assert.equal(existsSync(temporary), false);
    // Tests put sockets there, and the path of one can only have about 100 characters. A Mac's own folder takes 48.
    assert.ok(temporary.length <= 48, temporary);
  } finally {
    delete process.env.SUM_API_KEY;
    program.close();
  }
});

test('what one run leaves in the temporary folder does not reach the next', sandbox, async () => {
  const p = project({ ...SUM, 'package.json': pkg({ test: 'node cached.js' }), 'cached.js': `
    import { existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    import { sum } from './sum.js';
    const cache = join(tmpdir(), 'sum-cache');
    if (!existsSync(cache)) writeFileSync(cache, String(sum(2, 3)));
    if (readFileSync(cache, 'utf8') !== '5') process.exit(1);\n` });
  const report = await p.check(await p.change({ 'sum.js': 'export const sum = (a, b) => a - b;\n' }));
  assert.equal(report.verdict, 'fail', report.reason);
});

test('tests may make commits and tags, also for a user who signs theirs', sandbox, async (t) => {
  const { HOME } = process.env;
  t.after(() => { process.env.HOME = HOME; });
  process.env.HOME = join(home, 'signs');
  write(process.env.HOME, { '.gitconfig': '[user]\nname = U\nemail = u@example.com\nsigningKey = ~/.ssh/key.pub\n[gpg]\nformat = ssh\n[commit]\ngpgSign = true\n[tag]\ngpgSign = true\n' });
  const p = project({ 'package.json': pkg({ test: 'cd "$(mktemp -d)" && git init -q && touch a && git add a && git commit -qm a && git tag -m one v1' }) });
  const { verdict, checks } = await p.check(await p.change({ 'notes.md': 'hi' }));
  assert.equal(verdict, 'pass', checks[0].output);
});

test('a folder that a check made read-only is removed as well, and does not cost the verdict', sandbox, async () => {
  const p = project({ 'package.json': pkg({ test: 'node lock.js' }), 'lock.js': `
    import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
    import { tmpdir } from 'node:os';
    import { join } from 'node:path';
    for (const place of ['.', tmpdir()]) {
      mkdirSync(join(place, 'locked'));
      writeFileSync(join(place, 'locked/file'), '');
      chmodSync(join(place, 'locked'), 0o555);
    }
    console.log('temporary: ' + tmpdir());\n` });
  const report = await p.check(await p.change({ 'README.md': 'Hello.\n' }));
  assert.equal(report.verdict, 'pass', report.checks[0]?.output);
  assert.deepEqual(copies(), []);
  assert.equal(existsSync(/temporary: (.+)/.exec(report.checks[0].output)[1]), false);
});

test('a check that never ends is stopped, and a stop from outside ends everything', sandbox, async () => {
  const pid = join(home, 'pid');
  const p = project({ 'package.json': pkg({ test: 'node wait.js' }), 'wait.js': 'process.exit(0);\n' });
  const endless = await p.change({ 'wait.js': `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(pid)}, String(process.pid));\nsetInterval(() => {}, 1000);\n` });
  const report = await p.check(endless, { timeoutMs: 2_000 });
  assert.equal(report.verdict, 'fail');
  assert.equal(report.reason, 'Tests fail with this change and pass without it.');
  assert.match(report.checks[0].output, /Stopped after 2 seconds/);

  rmSync(pid);
  const stop = new AbortController();
  const checking = p.check(endless, { signal: stop.signal });
  const stopped = assert.rejects(checking, { name: 'AbortError' });
  while (!existsSync(pid)) await sleep(50);
  stop.abort();
  await stopped;
  assert.deepEqual(copies(), []);
  assert.throws(() => process.kill(Number(execFileSync('cat', [pid], { encoding: 'utf8' })), 0));
});

test('what a check leaves running in the background ends with it', sandbox, async () => {
  const pid = join(home, 'server');
  const p = project({ 'package.json': pkg({ test: 'node start.js' }), 'start.js': `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const server = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    server.unref();
    writeFileSync(${JSON.stringify(pid)}, String(server.pid));\n` });
  const report = await p.check(await p.change({ 'README.md': 'Hello.\n' }));
  assert.equal(report.verdict, 'pass', report.checks[0]?.output);
  const server = Number(readFileSync(pid, 'utf8'));
  try {
    assert.throws(() => process.kill(server, 0), { code: 'ESRCH' });
  } finally {
    try { process.kill(server); } catch { /* Gone, as it should be. */ }
  }
});

test('one that takes too long without the change as well is not called a failure', sandbox, async () => {
  const p = project({ 'package.json': pkg({ test: 'node wait.js' }), 'wait.js': 'setInterval(() => {}, 1000);\n' });
  const report = await p.check(await p.change({ 'sum.js': 'export const sum = 1;\n' }), { timeoutMs: 2_000 });
  assert.equal(report.verdict, 'inconclusive');
  assert.deepEqual(statuses(report), { test: 'too-slow' });
  assert.equal(report.reason, 'Tests do not finish within 2 seconds without this change either, so that says nothing about it.');
  assert.match(report.checks[0].output, /Stopped after 2 seconds/);
});

test('one that waits for its turn is stopped at once, and the next one still waits', sandbox, async () => {
  const p = project({ 'package.json': pkg({ test: 'node wait.js' }), 'wait.js': 'process.exit(0);\n' });
  const endless = await p.change({ 'wait.js': 'setInterval(() => {}, 1000);\n' });
  const fine = await p.change({ 'more.js': '' });
  const stops = [new AbortController(), new AbortController()];
  const [running, waiting] = stops.map(({ signal }) => assert.rejects(p.check(endless, { signal, timeoutMs: 3_000 }), { name: 'AbortError' }));
  const next = p.check(fine);
  while (!copies().length) await sleep(20);
  stops[1].abort();
  await waiting;
  await sleep(300);
  assert.equal(copies().length, 1);
  stops[0].abort();
  await running;
  assert.equal((await next).verdict, 'pass');
});

test('a project in a folder of a larger repository is checked in that folder', sandbox, async () => {
  const p = project(SUM, { folder: 'apps/sum' });
  const report = await p.check(await p.change({ 'sum.js': 'export const sum = (a, b) => b + a;\n' }));
  assert.equal(report.verdict, 'pass');
  assert.match(report.checks[0].output, /pass 1/);
});

test('from a git hook it still works on its own copy', sandbox, async () => {
  const p = project(SUM);
  const candidate = await p.change({ 'sum.js': 'export const sum = (a, b) => b + a;\n' });
  // What git sets for a hook. Followed in the copy, these would change the index of the project.
  Object.assign(process.env, { GIT_DIR: join(p.root, '.git'), GIT_INDEX_FILE: join(p.root, '.git/index'), GIT_WORK_TREE: p.root });
  try {
    assert.equal((await p.check(candidate)).verdict, 'pass');
  } finally {
    for (const name of ['GIT_DIR', 'GIT_INDEX_FILE', 'GIT_WORK_TREE']) delete process.env[name];
  }
  assert.equal(git(p.root, 'status', '--porcelain'), '');
});

test('a link the change brings along is not followed', sandbox, async () => {
  const p = project({ ...SUM, '.gitignore': 'node_modules/\n' });
  write(p.root, { 'node_modules/one/index.js': '', 'mine.json': 'mine' });
  git(p.root, 'add', 'mine.json');
  git(p.root, 'commit', '-qm', 'mine');
  // An agent in a folder without packages often links the project's, and `node_modules/` does not ignore a link.
  const elsewhere = join(home, 'elsewhere');
  git(p.root, 'worktree', 'add', '-q', '--detach', elsewhere);
  symlinkSync(join(p.root, 'node_modules'), join(elsewhere, 'node_modules'));
  rmSync(join(elsewhere, 'package.json'));
  symlinkSync(join(p.root, 'mine.json'), join(elsewhere, 'package.json'));
  const report = await p.check(await snapshotTree(elsewhere));
  assert.equal(report.verdict, 'fail');
  assert.deepEqual(readdirSync(join(p.root, 'node_modules')), ['one']);
  assert.equal(git(p.root, 'status', '--porcelain'), '');

  // The same for a folder of tests, which are put back as they were.
  const q = project({ ...SUM, 'tests/more.test.js': "import '../sum.js';\n" });
  const linked = join(home, 'linked');
  git(q.root, 'worktree', 'add', '-q', '--detach', linked);
  rmSync(join(linked, 'tests'), { recursive: true });
  symlinkSync(join(q.root, 'tests'), join(linked, 'tests'));
  assert.deepEqual((await q.check(await snapshotTree(linked))).edited, ['tests/more.test.js']);
  assert.equal(git(q.root, 'status', '--porcelain'), '');
});

test('without a version to check it takes the files as they are now, saved in git or not', sandbox, async () => {
  const p = project(SUM);
  write(p.root, { 'sum.js': 'export const sum = () => 0;\n', 'new.js': '' });
  const report = await p.check(undefined);
  assert.equal(report.verdict, 'fail');
  assert.equal(git(p.root, 'status', '--porcelain'), 'M sum.js\n?? new.js');
});

test('where the sandbox cannot start, nothing runs and the change is not blamed', { skip: process.platform !== 'darwin' && 'a sandbox inside a sandbox only fails on a Mac' }, async () => {
  const p = project(SUM);
  const candidate = await p.change({ 'README.md': 'Sums.\n' });
  const script = `
    const { checkChange } = await import(${JSON.stringify(new URL('../shared/project-checks.mjs', import.meta.url).href)});
    console.log(JSON.stringify(await checkChange(${JSON.stringify({ root: p.root, base: 'HEAD', candidate })})));`;
  const report = JSON.parse(execFileSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)(deny file-write* (subpath "/usr"))', process.execPath, '--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.equal(report.verdict, 'blocked');
  assert.match(report.reason, /^Checks only run inside the OS sandbox, which does not start here: /);
  assert.deepEqual(statuses(report), { test: 'not-run' });
});

test('says beforehand what it would run', async () => {
  const p = project(SUM, { folder: 'apps/sum' });
  assert.deepEqual(await plannedChecks(p.root), [{ kind: 'test', command: 'npm run test', runs: 'node --test' }]);
  const empty = join(home, 'empty');
  mkdirSync(empty);
  git(empty, 'init', '-q');
  await assert.rejects(plannedChecks(empty), /Make a first commit/);
});

test('finds the checks of other kinds of project', async () => {
  const found = async (files) => (await findChecks(Object.keys(files), (path) => files[path])).map((c) => c.command);
  assert.deepEqual(await found({ 'package.json': '{"scripts":{"build":"x","test":"x","lint":"x","check-types":"x","dev":"x"}}', 'pnpm-lock.yaml': '' }),
    ['pnpm run check-types', 'pnpm run lint', 'pnpm run test', 'pnpm run build']);
  assert.deepEqual(await found({ 'package.json': '{"scripts":{"test":"x"}}', 'yarn.lock': '' }), ['yarn run test']);
  assert.deepEqual(await found({ 'package.json': '{"scripts":{"test":"x"}}', 'bun.lock': '' }), ['bun run test']);
  await assert.rejects(found({ 'package.json': 'not json' }), /package\.json/);
  assert.deepEqual(await found({ 'Cargo.toml': '' }), ['cargo test']);
  assert.deepEqual(await found({ 'pyproject.toml': '', 'tests/test_sum.py': '' }), ['python3 -m pytest']);
  assert.deepEqual(await found({ Makefile: 'all:\n\ntest: all\n\t./run\n' }), ['make test']);
  assert.deepEqual(await found({ Makefile: 'test:\n', 'Cargo.toml': '' }), ['cargo test']);
});
