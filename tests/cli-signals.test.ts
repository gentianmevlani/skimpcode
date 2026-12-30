// Ctrl-C, a polite kill and a closed terminal end the CLI with the exit code a shell expects and leave nothing running.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { detectSandboxBackend } from '../shared/command-sandbox.mjs';

const CLI = process.env.SKIMPCODE_CLI || join(import.meta.dirname, '../bin/skimpcode.mjs');
let dir: string;
let cli: ChildProcess;
let stdout = '';
let stderr = '';
let ended: Promise<number | null>;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-signals-')));
  mkdirSync(join(dir, 'repo'));
  // An agent that has said something and then waits for a step that ignores a polite stop.
  writeFileSync(join(dir, 'stuck.sh'), `trap "" TERM INT HUP\necho $$ > "${dir}/pid"\nwhile :; do sleep 0.1; done\n`);
  const said = JSON.stringify({ type: 'stream_event', session_id: 's-1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Half an answer' } } });
  writeFileSync(join(dir, 'claude'), `#!/bin/sh\ncat > /dev/null\necho '${said}'\n/bin/sh "${dir}/stuck.sh" &\nwait\n`, { mode: 0o755 });
});

const stuckPid = () => (existsSync(join(dir, 'pid')) ? Number(readFileSync(join(dir, 'pid'), 'utf8')) : 0);
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(() => {
  if (cli.exitCode === null && cli.signalCode === null) cli.kill('SIGKILL');
  if (stuckPid() && alive(stuckPid())) process.kill(stuckPid(), 'SIGKILL');
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function start(...args: string[]) {
  stdout = '';
  stderr = '';
  cli = spawn(process.execPath, [CLI, ...args], {
    cwd: join(dir, 'repo'),
    detached: true, // a group of its own, as in a terminal, so a test can press Ctrl-C on all of it
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, NO_COLOR: '1', OLLAMA_HOST: 'http://127.0.0.1:9', ISLX_CLAUDE_BIN: join(dir, 'claude') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  cli.stdout!.on('data', (d) => (stdout += d));
  cli.stderr!.on('data', (d) => (stderr += d));
  ended = new Promise((done) => cli.once('close', (code) => done(code)));
}
const agentWorking = () => vi.waitFor(() => expect(stuckPid()).toBeGreaterThan(0), { timeout: 10_000 });
const nothingLeft = () => vi.waitFor(() => expect(alive(stuckPid())).toBe(false), { timeout: 2_000 });

for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]] as const) {
  it(`${signal} stops the turn and everything it started, and exits ${code}`, async () => {
    start('exec', '-m', 'claude/sonnet', '--json', 'work on it');
    await agentWorking();
    cli.kill(signal);
    expect(await ended).toBe(code);
    await nothingLeft();
    const report = JSON.parse(stdout);
    expect(report).toMatchObject({ ok: false, exitCode: code, output: 'Half an answer', error: 'Cancelled.' });
    // What it had said is kept, so the session can go on.
    expect(JSON.stringify(JSON.parse(readFileSync(join(dir, '.skimpcode/tui-sessions.json'), 'utf8')))).toContain('Half an answer');
  });
}

it('a second Ctrl-C ends at once, still leaving nothing running', async () => {
  start('exec', '-m', 'claude/sonnet', 'work on it');
  await agentWorking();
  cli.kill('SIGINT');
  await new Promise((r) => setTimeout(r, 200));
  expect(cli.exitCode).toBeNull(); // it is giving the agent a moment to finish up
  const asked = Date.now();
  cli.kill('SIGINT');
  expect(await ended).toBe(130);
  expect(Date.now() - asked).toBeLessThan(700);
  await nothingLeft();
});

it('a sandboxed command decides itself what Ctrl-C does, and its exit code is the one reported', async () => {
  start('sandbox', 'run', '--', '/bin/sh', '-c', 'trap "sleep 0.3; echo tidied up; exit 7" INT; echo ready; while :; do sleep 0.1; done');
  await vi.waitFor(() => expect(stdout).toContain('ready'), { timeout: 10_000 });
  process.kill(-cli.pid!, 'SIGINT'); // a terminal sends it to both
  expect(await ended).toBe(7);
  expect(stdout).toContain('tidied up');
});

it('a kill reaches the sandboxed command too', async () => {
  start('sandbox', 'run', '--', '/bin/sh', '-c', `echo $$ > "${join(dir, 'repo')}/inner"; echo ready; while :; do sleep 0.1; done`);
  await vi.waitFor(() => expect(stdout).toContain('ready'), { timeout: 10_000 });
  const inner = Number(readFileSync(join(dir, 'repo/inner'), 'utf8'));
  cli.kill('SIGTERM');
  expect(await ended).toBe(143);
  await vi.waitFor(() => expect(alive(inner)).toBe(false), { timeout: 2_000 });
});

it.skipIf(!detectSandboxBackend().available)('a stopped check leaves no program and no copy of the project behind, also when asked twice', async () => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...args], { cwd: join(dir, 'repo') });
  git('init', '-q');
  writeFileSync(join(dir, 'repo/a.txt'), 'one\n');
  git('add', '-A');
  git('commit', '-qm', 'start');
  writeFileSync(join(dir, 'repo/a.txt'), 'two\n');
  const copies = () => readdirSync(dir).filter((name) => name.startsWith('skimpcode-check-'));
  // It says who it is in the copy, where a check may write. `ps` cannot be run in the sandbox.
  const stubborn = `trap "" TERM INT HUP; mkdir "$TMPDIR/locked"; touch "$TMPDIR/locked/file"; chmod 555 "$TMPDIR/locked"
    echo "$TMPDIR" > ${join(dir, 'temporary')}; echo $$ > pid; while :; do sleep 0.1; done`;
  const pid = () => {
    const file = copies().flatMap((box) => readdirSync(join(dir, box)).map((copy) => join(dir, box, copy, 'repo/pid'))).find((path) => existsSync(path));
    return file ? Number(readFileSync(file, 'utf8')) : 0;
  };
  for (const times of [1, 2]) {
    start('verify', '--json', '--check', stubborn);
    await vi.waitFor(() => expect(pid()).toBeGreaterThan(0), { timeout: 10_000 });
    const check = pid();
    cli.kill('SIGINT');
    if (times === 2) {
      await new Promise((r) => setTimeout(r, 200)); // it is giving the check a moment to finish up
      cli.kill('SIGINT');
    }
    expect(await ended).toBe(130);
    await vi.waitFor(() => expect(alive(check)).toBe(false), { timeout: 2_000 });
    expect(copies()).toEqual([]);
    expect(existsSync(readFileSync(join(dir, 'temporary'), 'utf8').trim())).toBe(false);
    if (times === 1) expect(JSON.parse(stdout)).toEqual({ ok: false, exitCode: 130, error: 'Cancelled.' });
  }
}, 30_000);
