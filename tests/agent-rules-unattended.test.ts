import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentArgs, startAgent, stopAgent, type AgentProvider, type BackgroundAgent, type Logins } from '../electron/background-agents.js';
import { nightCommand, runNightAgent } from '../electron/night-shift.js';
import { defaultRules, type RuleMode } from '../shared/agent-rules.mjs';
import { createRulesGate, protectedIn, type GateEvent, type GateQuestion, type RulesGate } from '../shared/agent-rules-gate.mjs';

const sandboxed = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');
const closing: (() => void)[] = [];
afterEach(() => { for (const close of closing.splice(0)) close(); });

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'alone-')));
function repo(files: Record<string, string> = { 'a.txt': 'one\n' }) {
  const root = join(temp(), 'shop');
  mkdirSync(root);
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: root });
  git('init', '-q');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  git('add', '-A', '-f');
  git('commit', '-qm', 'first');
  return root;
}
/** The rules, and where the app would keep them: a folder the sandbox could write to if nothing stopped it. */
function rulesWith(over: { rules?: Record<string, RuleMode>; protected?: string[] } = {}) {
  const home = temp();
  writeFileSync(join(home, 'agent-rules.json'), '{}');
  const events: GateEvent[] = [];
  const asked: GateQuestion[] = [];
  const state = { ...defaultRules(), rules: { ...defaultRules().rules, ...over.rules }, protected: over.protected ?? [] };
  const gate = createRulesGate({ rules: () => state, ask: async (q) => { asked.push(q); return 'allow'; }, record: (e) => events.push(e), dir: join(home, 'run') });
  closing.push(() => gate.close());
  const release = vi.fn();
  const rules: RulesGate = { ...gate, hook: async (run) => { const hook = await gate.hook(run); return { ...hook, release: () => { release(); hook.release(); } }; } };
  return { home, rules, events, asked, release };
}
/** A stand-in Claude Code: asks our check about `calls`, runs `script`, and reports what it was told. */
function standIn(calls: [tool: string, input: object][], script = '') {
  const dir = temp();
  const bin = join(dir, 'claude');
  const seen = join(dir, 'seen.json');
  writeFileSync(bin, `#!${process.execPath}
const { execFileSync, execSync } = require('node:child_process');
const args = process.argv.slice(2);
const settings = JSON.parse(args[args.indexOf('--settings') + 1] || '{}');
const command = settings.hooks?.PreToolUse?.[0].hooks[0].command;
const replies = !command ? [] : ${JSON.stringify(calls)}.map(([tool_name, tool_input]) =>
  JSON.parse(execFileSync('/bin/sh', ['-c', command], { input: JSON.stringify({ tool_name, tool_input, cwd: process.cwd() }) })).hookSpecificOutput ?? {});
let out = '';
try { out = execSync(${JSON.stringify(`{ ${script || 'true'}; } 2>&1`)}, { encoding: 'utf8' }); } catch (e) { out = String(e.stdout); }
require('node:fs').writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args, replies, out, cwd: process.cwd() }));
console.log(JSON.stringify({ type: 'result', result: 'Done.' }));
`, { mode: 0o755 });
  return { bin, seen: () => JSON.parse(readFileSync(seen, 'utf8')) as { args: string[]; replies: { permissionDecision?: string; permissionDecisionReason?: string }[]; out: string; cwd: string } };
}
const logins: Logins = { order: () => [{ id: 'default', label: 'Test' }] as never, env: () => ({}), out: () => undefined, signedOut: () => undefined, good: () => undefined };
const work = (root: string, bin: string, gate: RulesGate | undefined, sandboxMode: 'off' | 'workspace-write' = 'workspace-write', provider: AgentProvider = 'claude') =>
  new Promise<BackgroundAgent>((done, failed) => {
    startAgent(join(root, '..', 'state'), root, 'tidy the shop\nmore', provider, (a) => { if (a.endedAt) done(a); }, bin, logins, { sandboxMode, gate }).catch(failed);
  });

describe('key files', () => {
  it('are new only when nothing is there and the folder really is in the project', async () => {
    const root = repo({ 'old.pem': 'k' });
    const outside = temp();
    symlinkSync(outside, join(root, 'link'));
    symlinkSync(join(outside, 'gone.pem'), join(root, 'dangling.pem'));
    const { rules } = rulesWith({ protected: ['**/*.pem'] });
    const ask = async (path: string) => (await rules.check({ agent: 'codex', root, mayAllow: false, alone: true }, 'Bash', { command: `echo x > ${path}` })).verdict;
    expect(await ask('ssl/new.pem')).toBe('allow');
    for (const path of ['old.pem', 'link/new.pem', 'dangling.pem']) expect(await ask(path), path).toBe('deny');
  });
});

describe('background agents', () => {
  it('carry the check, for Claude Code and Codex', () => {
    const codex = join(temp(), 'codex');
    writeFileSync(codex, "#!/bin/sh\necho '--dangerously-bypass-hook-trust'\n", { mode: 0o755 });
    const claude = agentArgs('claude', '/w', 'go', { command: 'ask-us', bin: 'claude' });
    expect(JSON.parse(claude[claude.indexOf('--settings') + 1]!)).toEqual({ disableAllHooks: false, hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'ask-us', timeout: 660 }] }] } });
    const args = agentArgs('codex', '/w', 'go', { command: 'ask-us', bin: codex });
    expect(args).toContain('--ignore-user-config'); // or a project trusted in Codex could run its own hooks
    expect(args.join(' ')).toContain('ask-us');
    expect(args).toContain('--dangerously-bypass-hook-trust');
    expect(args.at(-1)).toBe('go');
    expect(agentArgs('codex', '/w', 'go')).not.toContain('--dangerously-bypass-hook-trust');
  });

  it.skipIf(!sandboxed)('follow the rules, ask by the name of the task, and get a yes only inside the sandbox', async () => {
    const root = repo();
    const { rules, asked, events, release } = rulesWith();
    const cli = standIn([['Bash', { command: 'git push -f' }], ['Bash', { command: 'ls' }], ['Bash', { command: 'vercel deploy' }], ['Bash', { command: 'rm -rf dist' }]]);
    expect((await work(root, cli.bin, rules)).status).toBe('done');
    expect(cli.seen().replies.map((r) => r.permissionDecision)).toEqual(['deny', 'allow', 'allow', 'allow']);
    expect(asked.map((q) => q.decision.action)).toEqual(['deploy']); // its own copy of the project: deleting in there is only an edit
    expect(asked[0]!.run).toMatchObject({ title: 'tidy the shop', project: root });
    expect(events[0]!.run).toMatchObject({ agent: 'claude', project: root });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('get no automatic yes without a sandbox', async () => {
    const { rules } = rulesWith();
    const cli = standIn([['Bash', { command: 'ls' }], ['Bash', { command: 'git push -f' }]]);
    await work(repo(), cli.bin, rules, 'off');
    expect(cli.seen().replies.map((r) => r.permissionDecision)).toEqual([undefined, 'deny']);
  });

  it.skipIf(!sandboxed)('cannot change protected files or the rules, whatever they try', async () => {
    const root = repo({ 'a.txt': 'one\n', 'src/pay/a.ts': 'pay\n', '.env': 'KEY=1\n' });
    const { home, rules, asked } = rulesWith({ protected: ['src/pay/**', '**/.env'] });
    const cli = standIn(
      [['Edit', { file_path: 'src/pay/a.ts' }]],
      `echo x > src/pay/a.ts; echo x > src/pay/new.ts; echo x > .env; echo x > ${home}/agent-rules.json; echo x > ${home}/run/x; echo two > a.txt`);
    const a = await work(root, cli.bin, rules);
    const { out, replies } = cli.seen();
    expect(out.match(/not permitted/gi)).toHaveLength(5);
    expect(replies[0]!.permissionDecisionReason).toMatch(/protected/i);
    expect(asked).toEqual([]); // a yes could not reach through the sandbox, so nobody is asked
    expect(readFileSync(join(a.dir, 'src/pay/a.ts'), 'utf8')).toBe('pay\n');
    expect(readFileSync(join(a.dir, 'a.txt'), 'utf8')).toBe('two\n');
    expect(readFileSync(join(home, 'agent-rules.json'), 'utf8')).toBe('{}');
  });

  it('give the check back when they are stopped, and say why when it could not start', async () => {
    const root = repo();
    const { rules, release } = rulesWith();
    const state = join(root, '..', 'state');
    const ended = new Promise<BackgroundAgent>((done) => {
      void startAgent(state, root, 'wait', 'claude', (a) => { if (a.endedAt) done(a); }, standIn([], 'sleep 30').bin, logins, { sandboxMode: 'off', gate: rules })
        .then((a) => setTimeout(() => stopAgent(state, a.id), 400));
    });
    expect((await ended).status).toBe('stopped');
    expect(release).toHaveBeenCalledTimes(1);

    const broken: RulesGate = { ...rules, hook: async () => { throw new Error('No space left on the disk.'); } };
    expect(await work(repo(), standIn([]).bin, broken, 'off')).toMatchObject({ status: 'failed', error: 'No space left on the disk.' });
  });
});

describe('Night Shift', () => {
  const night = (dir: string, bin: string, gate: RulesGate) =>
    runNightAgent({ provider: 'claude', dir, prompt: 'work', timeoutMs: 30_000, signal: new AbortController().signal, gate }, bin, logins);

  it.skipIf(!sandboxed)("skips at once what needs a yes, keeps the internet unless it is set to Don't Allow", async () => {
    const calls: [string, object][] = [['Bash', { command: 'vercel deploy' }], ['WebFetch', { url: 'https://example.com' }], ['Bash', { command: 'ls' }]];
    const { rules, asked, release } = rulesWith();
    const cli = standIn(calls);
    expect((await night(repo(), cli.bin, rules)).ok).toBe(true);
    expect(cli.seen().replies.map((r) => r.permissionDecision)).toEqual(['deny', 'allow', 'allow']);
    expect(cli.seen().replies[0]!.permissionDecisionReason).toMatch(/nobody is there/i);
    expect(asked).toEqual([]);
    expect(release).toHaveBeenCalledTimes(1);

    const strict = standIn(calls);
    await night(repo(), strict.bin, rulesWith({ rules: { network_egress: 'block' } }).rules);
    expect(strict.seen().replies[1]!.permissionDecision).toBe('deny');
  });

  it.skipIf(!sandboxed)('locks protected files for Antigravity too', () => {
    const dir = temp();
    const { args } = nightCommand('antigravity', '/bin/echo', { dir, prompt: 'p' }, undefined, { command: 'x', lockedPaths: [join(dir, 'pay')] });
    expect(args.join('\n')).toContain(`(deny file-write* (literal "${join(dir, 'pay')}")`);
  });
});

describe('protected files in a project', () => {
  it('finds files by pattern, whole folders, and secrets git does not know about', () => {
    const root = repo({ 'src/pay/a.ts': '', 'src/pay/deep/b.ts': '', 'src/x/key.pem': '', 'a.txt': '', '.gitignore': '.env*\n' });
    writeFileSync(join(root, '.env.local'), '');
    expect(protectedIn(root, ['src/pay/**', '**/*.pem', '**/.env.local', 'gone/**']).sort()).toEqual(
      ['.env.local', 'src/pay', 'src/x/key.pem'].map((p) => join(root, p)));
    expect(protectedIn(temp(), ['src/pay/**'])).toEqual([]);
  });
});
