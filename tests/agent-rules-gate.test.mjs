import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, test } from 'node:test';
import { defaultRules } from '../shared/agent-rules.mjs';
import { claudeSettings, codexHookArgs, createRulesGate } from '../shared/agent-rules-gate.mjs';

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'gate-')));
const root = temp();
const gateWith = (over = {}) => {
  const events = [];
  const gate = createRulesGate({
    rules: defaultRules, ask: async () => assert.fail('nobody should be asked'), record: (e) => events.push(e), dir: join(temp(), 'run'), ...over,
  });
  return { gate, events };
};
const claude = { agent: 'claude', root, mayAllow: true };

/** What an agent does before a tool: starts our command in a shell, with the call on stdin. */
function call(command, tool, input, cwd = root) {
  const child = spawn('/bin/sh', ['-c', command], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.stdin.on('error', () => {});
  child.stdin.end(typeof input === 'string' ? input : JSON.stringify({ hook_event_name: 'PreToolUse', cwd, tool_name: tool, tool_input: input }));
  const done = new Promise((resolve) => child.on('close', (code) => resolve({ code, err, ...(out ? JSON.parse(out).hookSpecificOutput : {}) })));
  return Object.assign(done, { child });
}
const bash = (hook, command, cwd) => call(hook.command, 'Bash', { command }, cwd);

describe('the gate', { concurrency: 4 }, () => {
  test('a blocked command is denied with the reason', async () => {
    const { gate, events } = gateWith();
    const hook = await gate.hook(claude);
    const reply = await bash(hook, 'git push -f');
    assert.equal(reply.permissionDecision, 'deny');
    assert.match(reply.permissionDecisionReason, /Force-push.*Don't Allow.*Do not try another way/s);
    assert.deepEqual([events[0].outcome, events[0].by, events[0].decision.action], ['denied', 'rule', 'force_push']);
    gate.close();
  });

  test('Allow is a yes only with mayAllow, and never for Codex', async () => {
    const { gate } = gateWith();
    const replies = await Promise.all([claude, { ...claude, mayAllow: false }, { ...claude, agent: 'codex' }]
      .map(async (run) => bash(await gate.hook(run), 'ls')));
    assert.deepEqual(replies.map((r) => r.permissionDecision), ['allow', undefined, undefined]);
    assert.deepEqual(replies.map((r) => r.code), [0, 0, 0]);
    gate.close();
  });

  test('Ask waits, then follows the answer', async () => {
    const asked = [];
    const { gate, events } = gateWith({ ask: async (q) => { asked.push(q); await new Promise((r) => setTimeout(r, 300)); return q.input.command.includes('one') ? 'allow' : 'deny'; } });
    const hook = await gate.hook({ ...claude, title: 'Fix login' });
    const yes = await bash(hook, 'git push origin one');
    const no = await bash(hook, 'git push origin two');
    assert.equal(yes.permissionDecision, 'allow');
    assert.equal(no.permissionDecision, 'deny');
    assert.match(no.permissionDecisionReason, /said no/);
    assert.deepEqual([asked[0].run.title, asked[0].decision.action, asked[0].tool], ['Fix login', 'git_push', 'Bash']);
    assert.deepEqual(events.map((e) => [e.outcome, e.by]), [['allowed', 'user'], ['denied', 'user']]);
    gate.close();
  });

  test('a yes counts even where an Allow is not passed on', async () => {
    const { gate } = gateWith({ ask: async () => 'allow' });
    const reply = await bash(await gate.hook({ ...claude, mayAllow: false }), 'git push');
    assert.equal(reply.permissionDecision, undefined);
    assert.equal(reply.code, 0);
    gate.close();
  });

  test('no answer in time skips the step and withdraws the question', async () => {
    let withdrawn = false;
    const { gate, events } = gateWith({ askMs: 200, ask: (q) => new Promise(() => { q.signal.addEventListener('abort', () => { withdrawn = true; }); }) });
    const reply = await bash(await gate.hook(claude), 'git push');
    assert.equal(reply.permissionDecision, 'deny');
    assert.match(reply.permissionDecisionReason, /Skip this step/);
    assert.ok(withdrawn);
    assert.equal(events[0].by, 'timeout');
    gate.close();
  });

  test('a question that fails is a no', async () => {
    const { gate } = gateWith({ ask: async () => { throw new Error('window gone'); } });
    assert.equal((await bash(await gate.hook(claude), 'git push')).permissionDecision, 'deny');
    gate.close();
  });

  test('two agents asking at once each get their own answer', async () => {
    const waiting = new Map();
    const { gate } = gateWith({ ask: (q) => new Promise((r) => waiting.set(q.run.agent, r)) });
    const [a, b] = await Promise.all([gate.hook(claude), gate.hook({ ...claude, agent: 'codex' })]);
    const first = bash(a, 'git push');
    const second = bash(b, 'git push');
    while (waiting.size < 2) await new Promise((r) => setTimeout(r, 20));
    waiting.get('codex')('deny');
    assert.equal((await second).permissionDecision, 'deny');
    waiting.get('claude')('allow');
    assert.equal((await first).permissionDecision, 'allow');
    gate.close();
  });

  test('closing the gate while an agent waits gives a no at once', async () => {
    let asked;
    const seen = new Promise((r) => { asked = r; });
    const { gate } = gateWith({ ask: () => { asked(); return new Promise(() => {}); } });
    const reply = bash(await gate.hook(claude), 'git push');
    await seen;
    const direct = gate.check(claude, 'Bash', { command: 'git push' });
    const started = Date.now();
    gate.close();
    assert.equal((await reply).permissionDecision, 'deny');
    assert.equal((await direct).verdict, 'deny');
    assert.ok(Date.now() - started < 2_000);
  });

  test('an agent that is stopped takes its question with it', async () => {
    let signal;
    const { gate } = gateWith({ ask: (q) => { signal = q.signal; return new Promise(() => {}); } });
    const hook = await gate.hook(claude);
    // `exec` so that the kill reaches the relay, as stopping an agent's whole process tree does.
    const waiting = call(`exec ${hook.command.replace(/^ELECTRON_RUN_AS_NODE=1 /, 'env ELECTRON_RUN_AS_NODE=1 ').replace(/ \|\| .*$/s, '')}`, 'Bash', { command: 'git push' });
    while (!signal) await new Promise((r) => setTimeout(r, 20));
    waiting.child.kill('SIGKILL');
    for (let i = 0; i < 100 && !signal.aborted; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(signal.aborted);
    gate.close();
  });

  test('a wrong key, a finished run and a body that is too large are refused', async () => {
    const { gate } = gateWith();
    const hook = await gate.hook(claude);
    const wrong = await bash({ command: hook.command.replace(/'[0-9a-f]{32}'/, `'${'0'.repeat(32)}'`) }, 'ls');
    const large = await call(hook.command, 'Write', { file_path: 'a', content: 'x'.repeat(1_100_000) });
    const garbage = await call(hook.command, 'Bash', 'not json');
    hook.release();
    const finished = await bash(hook, 'ls');
    for (const reply of [wrong, large, garbage, finished]) assert.equal(reply.permissionDecision, 'deny');
    gate.close();
  });

  test('when even the relay cannot start, the step is still refused', async () => {
    const { gate } = gateWith();
    const hook = await gate.hook(claude);
    const reply = await bash({ command: hook.command.replace(process.execPath, '/nowhere/node') }, 'ls');
    assert.equal(reply.code, 2); // how both agents read "do not do this"
    assert.match(reply.err, /could not check/);
    gate.close();
  });

  test('every outcome but an allowed read is recorded', async () => {
    const { gate, events } = gateWith();
    await gate.check(claude, 'Read', { file_path: 'a.ts' });
    await gate.check(claude, 'Edit', { file_path: 'a.ts' });
    await gate.check(claude, 'mcp__x__y', {});
    assert.deepEqual(events.map((e) => [e.tool, e.outcome]), [['Edit', 'allowed']]);
    gate.close();
  });

  test('a protected file is found through a link and from another folder', async () => {
    const home = temp();
    mkdirSync(join(home, 'src/pay'), { recursive: true });
    symlinkSync('src/pay', join(home, 'p'));
    const { gate } = gateWith({ rules: () => ({ ...defaultRules(), protected: ['src/pay/**'] }), ask: async () => 'deny' });
    const run = { ...claude, root: home };
    assert.equal((await gate.check(run, 'Write', { file_path: join(home, 'p/new.ts') })).verdict, 'deny');
    assert.equal((await gate.check(run, 'Write', { file_path: 'p/new.ts' })).verdict, 'deny');
    const reply = await bash(await gate.hook(run), 'echo x > pay/a.ts', join(home, 'src'));
    assert.equal(reply.permissionDecision, 'deny');
    gate.close();
  });

  test('its folder is private, locked for sandboxes, and gone after closing', async () => {
    const dir = join(temp(), 'run');
    mkdirSync(join(dir, 'g-999999-old'), { recursive: true });
    const { gate } = gateWith({ dir });
    const hook = await gate.hook(claude);
    assert.equal(existsSync(join(dir, 'g-999999-old')), false, 'folders of programs that ended are removed');
    assert.equal(readdirSync(dir).length, 1);
    assert.ok(hook.lockedPaths.includes(dir) && hook.lockedPaths.includes(join(dirname(dir), 'agent-rules.json')));
    gate.close();
    assert.deepEqual(readdirSync(dir), []);
  });

  test('a settings folder it may not write to still works', async () => {
    const home = temp();
    chmodSync(home, 0o500);
    const { gate } = gateWith({ dir: join(home, 'run') });
    assert.equal((await bash(await gate.hook(claude), 'ls')).permissionDecision, 'allow');
    gate.close();
    chmodSync(home, 0o700);
  });

  test('a home folder with a very long path still works', async () => {
    const { gate } = gateWith({ dir: join(temp(), 'x'.repeat(90), 'run') });
    assert.equal((await bash(await gate.hook(claude), 'ls')).permissionDecision, 'allow');
    gate.close();
  });
});

test('Codex gets the switch only when it knows it, and all checks in one list', () => {
  const dir = temp();
  const bin = (name, help) => { const p = join(dir, name); writeFileSync(p, `#!/bin/sh\necho '${help}'\n`); chmodSync(p, 0o755); return p; };
  const checks = [{ matcher: '^apply_patch$', command: "a 'b'", timeout: 20 }, { matcher: '.*', command: 'c "d"', timeout: 660 }];
  const args = codexHookArgs(bin('new', '  --dangerously-bypass-hook-trust'), checks);
  assert.deepEqual([args[0], args[2], args.length], ['-c', '--dangerously-bypass-hook-trust', 3]);
  assert.equal(args[1], 'hooks.PreToolUse=[{matcher="^apply_patch$",hooks=[{type="command",command="a \'b\'",timeout=20}]},{matcher=".*",hooks=[{type="command",command="c \\"d\\"",timeout=660}]}]');
  assert.deepEqual(codexHookArgs(bin('old', '  --json'), checks), []);
  assert.deepEqual(codexHookArgs(join(dir, 'missing'), checks), []);
  // One that gives no answer (a busy Mac) must not run unchecked: it gets the check, and is asked again next time.
  const silent = bin('silent', '');
  writeFileSync(silent, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  assert.equal(codexHookArgs(silent, checks).at(-1), '--dangerously-bypass-hook-trust');
  // A project's own settings could otherwise switch every hook off, also while the agent works.
  assert.deepEqual(claudeSettings('x'), { disableAllHooks: false, hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'x', timeout: 660 }] }] } });
});
