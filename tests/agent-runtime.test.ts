// One agent turn means the same everywhere: what an agent prints is read, judged and remembered by shared/agent-runtime,
// whether the terminal, the desktop app or a background agent started it.
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { detectSandboxBackend } from '../shared/command-sandbox.mjs';

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, removeHandler: () => undefined },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() },
}));

const CLI = process.env.SKIMPCODE_CLI || join(import.meta.dirname, '../bin/skimpcode.mjs');
type Agent = 'claude' | 'codex' | 'agy';
const DESKTOP = { claude: ['claude-code', 'claude-opus-5-6'], codex: ['codex', 'default'], agy: ['gemini-cli', 'gemini-4-neon'] } as const;
let dir: string;
let repo: string;
let router: { dispose?: () => void } | undefined;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-runtime-')));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  vi.stubEnv('HOME', dir);
  vi.stubEnv('OLLAMA_HOST', 'http://127.0.0.1:9');
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, '.islx-commercial', 'agent-accounts.json')); // never your own logins
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME']) vi.stubEnv(name, undefined);
  for (const agent of Object.keys(DESKTOP) as Agent[]) {
    prints(agent, [], 1);
    vi.stubEnv(`ISLX_${agent.toUpperCase()}_BIN`, join(dir, agent));
  }
});
afterEach(() => {
  router?.dispose?.();
  router = undefined;
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Makes an agent that prints these lines for every message and ends with this exit code. */
function prints(agent: Agent, lines: object[], code = 0, stderr = '') {
  writeFileSync(join(dir, agent), `#!${process.execPath}
const args = process.argv.slice(2);
if (args.includes('--help')) process.exit(); // asked what it can do, which is not a turn
require('fs').appendFileSync(${JSON.stringify(join(dir, 'calls'))}, '${agent}\\n');
const answer = () => { for (const l of ${JSON.stringify(lines)}) console.log(JSON.stringify(l)); if (${JSON.stringify(stderr)}) console.error(${JSON.stringify(stderr)}); };
if (args.includes('--input-format')) process.stdin.once('data', () => { answer(); ${code || !lines.length ? `process.exitCode = ${code}; process.stdin.destroy();` : ''} });
else { answer(); process.exitCode = ${code}; }
`, { mode: 0o755 });
}
const calls = () => { try { return readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n'); } catch { return []; } };

interface Outcome { ok: boolean; text: string; error: string }
async function terminal(agent: string, prompt = 'hello', ...flags: string[]): Promise<Outcome> {
  const env = { ...process.env, NO_COLOR: '1' };
  const out = await new Promise<string>((done) => {
    execFile(process.execPath, [CLI, 'exec', '--json', ...flags, '-m', agent, prompt], { cwd: repo, env }, (_err, stdout) => done(stdout)).stdin!.end();
  });
  const res = JSON.parse(out);
  return { ok: res.ok, text: res.output ?? '', error: res.error ?? '' };
}
async function desktop(agent: Agent, prompt = 'hello', session: object = {}): Promise<Outcome> {
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const [providerId, modelId] = DESKTOP[agent];
  const made = createDesktopProviderRouter({ getActiveRepoRoot: () => repo, stateDir: join(dir, 'state') }) as unknown as Record<string, (t: object) => Promise<{ text: string }>>;
  router = made as typeof router;
  try {
    const { text } = await made[providerId === 'gemini-cli' ? 'gemini' : providerId]!({ prompt, session: { conversationId: 'c1', checkoutPath: repo, providerId, modelId, ...session } });
    return { ok: true, text: text.trim(), error: '' };
  } catch (err) {
    return { ok: false, text: '', error: (err as Error).message };
  }
}

const codexSays = (text: string, more: object = {}) => ({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text, ...more } });
const codexDone = { type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 4, output_tokens: 2 } };
const claudeDone = (more: object = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: 's1', usage: { input_tokens: 1, output_tokens: 1 }, ...more });
const agyDone = (more: object = {}) => ({ event: 'result', result: { conversation_id: 'a1', status: 'SUCCESS', response: 'Done.', ...more } });

const TURNS: { what: string; agent: Agent; lines: object[]; code?: number; stderr?: string; text?: string; error?: RegExp }[] = [
  { what: 'a good Claude turn', agent: 'claude', lines: [claudeDone()], text: 'Done.' },
  { what: 'a good Codex turn', agent: 'codex', lines: [codexSays('Done.'), codexDone], text: 'Done.' },
  { what: 'a good Antigravity turn', agent: 'agy', lines: [agyDone()], text: 'Done.' },
  { what: 'an error that Claude reports with exit code 0', agent: 'claude', lines: [claudeDone({ is_error: true, result: 'API Error: 500 upstream' })], error: /500 upstream/ },
  { what: 'a Claude turn cut off by its own rules', agent: 'claude', lines: [claudeDone({ subtype: 'error_max_turns', result: undefined })], error: /error_max_turns/ },
  { what: 'a Codex turn that ends in the middle', agent: 'codex', lines: [codexSays('I will start')], error: /before its turn was complete/ },
  { what: 'an Antigravity turn that ends in the middle', agent: 'agy', lines: [{ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'I will' } }], error: /before its turn was complete/ },
  { what: 'a lost connection that Codex got over', agent: 'codex', lines: [{ type: 'error', message: 'Reconnecting... 1/5' }, codexSays('Done.'), codexDone], text: 'Done.' },
  { what: "Codex's progress notes, which are not its answer", agent: 'codex', lines: [codexSays('Looking around.', { phase: 'commentary' }), codexSays('Done.'), codexDone], text: 'Done.' },
  { what: "Antigravity's own words for a used up plan", agent: 'agy', lines: [agyDone({ status: 'ERROR', response: '', error: 'Individual quota reached. Resets in 49h39m49s.' })], code: 1, error: /quota/i },
  {
    what: 'an Antigravity turn that stopped at a permission question and still says SUCCESS',
    agent: 'agy',
    lines: [
      { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Checking the repository.' } },
      { event: 'step_update', step_update: { step_type: 'tool', step_index: 2, state: 'ERROR', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'ls; ls' }, error: { message: 'user denied permission' } } } },
      agyDone({ response: '', denied_actions: [{ action: 'command', display_name: 'Bash' }] }),
    ],
    error: /permission .*Bash/,
  },
  { what: 'a clean exit that says why only on stderr', agent: 'agy', lines: [], stderr: 'a tool needed the command permission', error: /command permission/ },
  { what: 'a failed exit', agent: 'codex', lines: [], code: 3, stderr: 'boom', error: /boom/ },
];

describe('the same agent output means the same in', () => {
  for (const { what, agent, lines, code, stderr, text, error } of TURNS) {
    it.each([['the terminal', terminal], ['the desktop app', desktop]] as const)(`%s: ${what}`, async (_name, run) => {
      prints(agent, lines, code, stderr);
      const res = await run(agent);
      if (error) {
        expect(res.ok).toBe(false);
        expect(res.error).toMatch(error);
      } else expect(res).toEqual({ ok: true, text, error: '' });
    });
  }
});

describe('Antigravity on the desktop, where nobody can answer its permission questions', () => {
  it.runIf(detectSandboxBackend().available)('runs its commands without asking, inside the OS sandbox', async () => {
    mkdirSync(join(dir, '.gemini'), { recursive: true });
    writeFileSync(join(dir, 'agy'), `#!${process.execPath}
const fs = require('fs');
const write = (f) => { try { fs.writeFileSync(f, 'x'); return true; } catch { return false; } };
const seen = { args: process.argv.slice(2), project: write('made.txt'), settings: write(${JSON.stringify(join(dir, '.gemini', 'settings.json'))}) };
console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'a1', status: 'SUCCESS', response: JSON.stringify(seen) } }));
`, { mode: 0o755 });
    const out = await desktop('agy');
    expect(out.error).toBe('');
    const seen = JSON.parse(out.text);
    expect(seen.args).toEqual(expect.arrayContaining(['--dangerously-skip-permissions', '--no-server']));
    expect(seen).toMatchObject({ project: true, settings: false });
  });
});

describe('a used up plan is remembered once, for both', () => {
  const limit = [{ type: 'turn.failed', error: { message: 'You have hit your usage limit. Try again in 2 hours.' } }];
  const accounts = () => {
    mkdirSync(join(dir, '.islx-commercial', 'work'), { recursive: true });
    writeFileSync(join(dir, '.islx-commercial', 'agent-accounts.json'), JSON.stringify({ codex: [{ id: 'acct_1', label: 'Work', dir: join(dir, '.islx-commercial', 'work') }] }));
  };

  it('found in the terminal, skipped by the desktop app', async () => {
    prints('codex', limit, 1);
    expect((await terminal('codex')).error).toMatch(/out of quota until/);
    const { accountStatus } = await import('../electron/agent-logins');
    expect(accountStatus('codex')).toMatchObject([{ id: 'default', status: 'out', outUntil: expect.any(Number) }]);
  });

  it('found in the desktop app, skipped by the terminal, and free again after a good turn', async () => {
    accounts();
    prints('codex', limit, 1);
    expect((await desktop('codex')).error).toMatch(/Usage limit reached/);
    prints('codex', [codexSays('From Codex.'), codexDone]);
    prints('claude', [claudeDone({ result: 'From Claude.' })]);
    expect((await terminal('auto', 'fix the bug')).text).toBe('From Claude.');
    expect((await terminal('codex')).text).toBe('From Codex.'); // chosen by name, so it gets a real try
    expect((await terminal('auto', 'fix the bug')).text).toBe('From Codex.');
  });

  it('is tried again after six hours even when it ends much later, since a plan can be upgraded', async () => {
    const { accountStatus, markOut } = await import('../electron/agent-logins');
    const now = Date.now();
    markOut('codex', 'default', now, undefined, now + 5 * 86_400_000);
    prints('codex', [codexSays('From Codex.'), codexDone]);
    prints('claude', [claudeDone({ result: 'From Claude.' })]);
    expect((await terminal('auto', 'fix the bug')).text).toBe('From Claude.');
    expect(accountStatus('codex', now + 5 * 3_600_000)[0]).toMatchObject({ retryAt: now + 6 * 3_600_000, outUntil: now + 5 * 86_400_000 });
  });
});

it('stops an agent that repeats a failing step in the terminal too', async () => {
  const step = (id: string) => [
    { type: 'item.started', item: { id, type: 'command_execution', command: 'npm test' } },
    { type: 'item.completed', item: { id, type: 'command_execution', command: 'npm test', exit_code: 1, aggregated_output: 'same error' } },
  ];
  prints('codex', [...step('1'), ...step('2'), ...step('3'), codexSays('Done.'), codexDone]);
  for (const run of [terminal, desktop]) expect((await run('codex')).error).toMatch(/failed the same way 3 times/);
  expect(calls()).toHaveLength(2);
});

it('counts what a resumed turn added in the terminal, not the whole conversation again', async () => {
  const total = (input: number, output: number) => [{ type: 'thread.started', thread_id: 't1' }, codexSays('Done.'), { type: 'turn.completed', usage: { input_tokens: input, cached_input_tokens: input / 2, output_tokens: output } }];
  const spent = async (...flags: string[]) => {
    const env = { ...process.env, NO_COLOR: '1' };
    const out = await new Promise<string>((done) => { execFile(process.execPath, [CLI, 'exec', '--json', ...flags, '-m', 'codex', 'hello'], { cwd: repo, env }, (_e, stdout) => done(stdout)).stdin!.end(); });
    return JSON.parse(out).usage;
  };
  prints('codex', total(1000, 100));
  expect(await spent()).toMatchObject({ inputTokens: 1000, outputTokens: 100, cachedTokens: 500 });
  prints('codex', total(1600, 130));
  expect(await spent('-c')).toMatchObject({ inputTokens: 600, outputTokens: 30, cachedTokens: 300 });
});

it('remembers a used up Antigravity plan found in the desktop app', async () => {
  const { withAccounts } = await import('../electron/workspace-host-ipc');
  const { accountStatus } = await import('../electron/agent-logins');
  await expect(withAccounts(async () => { throw new Error('Usage limit reached on gemini-cli: Individual quota reached. Resets in 49h39m49s.'); }, 'gemini-cli')({ prompt: 'hi' } as never)).rejects.toThrow(/quota/);
  expect(accountStatus('gemini-cli')[0].status).toBe('out');
  for (const agent of ['codex', 'claude'] as const) prints(agent, [{ type: 'turn.failed', error: { message: 'HTTP 429' } }, claudeDone({ is_error: true, result: 'HTTP 429' })], 1);
  expect((await terminal('auto', 'fix the bug')).error).toMatch(/Out of quota: Codex, Claude Code, Antigravity until /);
  expect(calls()).toEqual(['codex', 'claude']); // Antigravity was left alone
});

describe('a Claude conversation that goes on', () => {
  // As Claude Code 2 prints it: `usage` is this turn's, `modelUsage` and the cost are the whole conversation's.
  const model = (input: number, read: number, write: number, output: number) => ({ 'claude-opus-5-6': { inputTokens: input, cacheReadInputTokens: read, cacheCreationInputTokens: write, outputTokens: output, contextWindow: 200000 } });
  const own = (input: number, read: number, write: number, output: number) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output });
  const first = claudeDone({ usage: own(2, 9564, 7166, 75), modelUsage: model(2, 9564, 7166, 75), total_cost_usd: 0.5 });
  const second = claudeDone({ usage: own(2, 16730, 983, 5), modelUsage: model(4, 26294, 8149, 80), total_cost_usd: 0.75 });
  const spent = { input: 2, cacheRead: 16730, cacheWrite: 983, output: 5, costUsd: 0.25 };

  it('counts only what each turn added, cost too, in the desktop app', async () => {
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const run = async (session: object) => {
      const made = createDesktopProviderRouter({ getActiveRepoRoot: () => repo, stateDir: join(dir, 'state') }) as unknown as Record<string, (t: object) => Promise<Record<string, unknown>>>;
      router = made as typeof router;
      const seen: unknown[] = [];
      const out = await made['claude-code']!({ prompt: 'hello', onUsage: (u: unknown) => seen.push(u), session: { conversationId: 'c1', checkoutPath: repo, providerId: 'claude-code', modelId: 'claude-opus-5-6', ...session } });
      router?.dispose?.();
      return { ...out, seen: seen.at(-1) };
    };
    prints('claude', [first]);
    const one = await run({});
    expect(one).toMatchObject({ tokensUsed: 16807, usage: { output: 75, costUsd: 0.5 } });
    prints('claude', [second]);
    const two = await run({ providerSessionId: one.providerSessionId, providerUsage: one.providerUsage });
    expect(two).toMatchObject({ tokensUsed: 17720, cachedTokens: 16730, usage: spent, seen: spent });
  });

  it('trusts the numbers, not the version: totals that start over are not subtracted from', async () => {
    const { agentTurn } = await import('../shared/agent-runtime/turn.mjs');
    const read = (line: object, before: object | null) => {
      const t = agentTurn({ agent: 'claude', resumeId: 's1', before: before as never });
      t.line(JSON.stringify(line));
      return t.turn;
    };
    const before = read(first, null).total;
    expect(read(second, before).usage).toMatchObject(spent);
    // Bigger than everything before it, but all of it is this turn's own.
    const big = claudeDone({ usage: own(5, 30000, 0, 9), modelUsage: model(5, 30000, 0, 9), total_cost_usd: 0.1 });
    expect(read(big, before)).toMatchObject({ tokensUsed: 30014, usage: { cacheRead: 30000, costUsd: 0.1 } });
    // A turn stopped halfway has no totals. What is known about the conversation stays as it was.
    const half = { type: 'assistant', session_id: 's1', message: { id: 'm1', content: [], usage: own(2, 20000, 0, 1) } };
    expect(read(half, before)).toMatchObject({ tokensUsed: 20003, total: before });
  });
});

it('asks every agent for short updates, and for the result first', async () => {
  const { CHAT_PROTOCOL } = await import('../electron/workspace-host-ipc');
  expect(CHAT_PROTOCOL).not.toMatch(/write nothing/i);
  expect(CHAT_PROTOCOL).toMatch(/one short sentence/i);
  expect(CHAT_PROTOCOL).toMatch(/outcome/i);
});

describe('a Codex turn whose tool runner is broken', () => {
  const lost = '2026-12-25T20:22:02Z ERROR codex_core::tools::router: error=gRPC code-mode session closed\n';
  const call = { type: 'item.completed', item: { id: 'c', type: 'tool_call', tool: 'exec' } };
  const said = { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'I could not finish.' } };
  const ran = { type: 'item.completed', item: { id: 'r', type: 'command_execution', command: 'ls', exit_code: 0, status: 'completed' } };
  const plan = { type: 'item.completed', item: { id: 'p', type: 'todo_list', items: [{ text: 'look', completed: false }] } };
  const end = async (events: object[], stderr: string) => {
    const { agentTurn } = await import('../shared/agent-runtime/turn.mjs');
    const t = agentTurn({ agent: 'codex', name: 'Codex' });
    for (const e of [...events, said, { type: 'turn.completed' }]) t.line(JSON.stringify(e));
    return t.end({ code: 0, stderr });
  };
  it('failed when none of its steps ran', async () => {
    const error = 'Codex could not run any of its steps: gRPC code-mode session closed';
    expect(await end([call, call], lost + lost)).toEqual({ ok: false, error });
    expect(await end([plan, call], lost)).toEqual({ ok: false, error });
  });
  it('is fine when a step ran after all, or nothing was lost', async () => {
    expect((await end([call, call, ran], lost)).ok).toBe(true);
    expect((await end([call, call], lost)).ok).toBe(true);
    expect((await end([call], '')).ok).toBe(true);
    expect((await end([], lost)).ok).toBe(true);
  });
});
