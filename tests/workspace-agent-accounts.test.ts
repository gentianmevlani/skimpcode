import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { addAccount, listAccounts, removeAccount, accountOrder, accountStatus, markGood, markOut, type AgentAccount } from '../electron/agent-logins';
import { withAccounts, type DesktopProviderTurnInput } from '../electron/workspace-host-ipc';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmpFile = () => { const d = mkdtempSync(join(tmpdir(), 'islx-acct-')); dirs.push(d); return join(d, 'agent-accounts.json'); };
// Runs through withAccounts record state in a scratch file, never the real one.
beforeEach(() => { process.env.ISLX_ACCOUNTS_FILE = tmpFile(); });

it('adds and removes extra logins; your own login is always first', () => {
  const file = tmpFile();
  const { account, signIn } = addAccount('claude-code', 'Work', file);
  expect(existsSync(account.dir!)).toBe(true);
  expect(signIn).toContain('CLAUDE_CONFIG_DIR=');
  expect(listAccounts('claude-code', file).map((a) => a.label)).toEqual(['Your login', 'Work']);
  removeAccount('claude-code', account.id, file);
  expect(listAccounts('claude-code', file)).toHaveLength(1);
  expect(() => addAccount('cerebras', 'x', file)).toThrow();
});

it('an account out of usage goes to the back of the line', () => {
  const file = tmpFile();
  const { account } = addAccount('codex', 'Second', file);
  markOut('codex', 'default', 1000, file);
  expect(accountOrder('codex', null, 2000, file).map((a) => a.id)).toEqual([account.id, 'default']);
  expect(accountStatus('codex', 2000, file).map((a) => a.status)).toEqual(['out', 'ready']);
});

it('new conversations go to the login that used least in the last 5 hours; a conversation stays on its login', () => {
  const file = tmpFile();
  const { account: b } = addAccount('claude-code', 'B', file);
  const { account: c } = addAccount('claude-code', 'C', file);
  const t0 = 10_000_000;
  markGood('claude-code', 'default', { thread: 't-a', tokens: 50_000 }, t0, file);
  markGood('claude-code', b.id, { thread: 't-b', tokens: 20_000 }, t0, file);
  // C: 100k tokens, but 90k of them cached, which counts a tenth: 19k.
  markGood('claude-code', c.id, { thread: 't-c', tokens: 100_000, cached: 90_000 }, t0, file);
  expect(accountOrder('claude-code', null, t0 + 1, file).map((a) => a.label)).toEqual(['C', 'B', 'Your login']);
  expect(accountOrder('claude-code', 't-a', t0 + 1, file)[0]!.id).toBe('default');
  // Usage older than 5 hours no longer counts.
  markGood('claude-code', b.id, { tokens: 1 }, t0 + 5 * 3600_000 + 1, file);
  expect(accountStatus('claude-code', t0 + 5 * 3600_000 + 2, file).map((a) => a.recentTokens)).toEqual([0, 1, 0]);
});

const accounts: AgentAccount[] = [{ id: 'default', label: 'Your login' }, { id: 'b', label: 'Work', dir: '/p/b' }, { id: 'c', label: 'Spare', dir: '/p/c' }];
const input = (): DesktopProviderTurnInput => ({
  prompt: 'resumed', freshPrompt: 'handed over',
  session: { providerId: 'claude-code', providerSessionId: 'thread-1' },
});

it('runs the same turn on the next login when one is out of usage, starting fresh there', async () => {
  const calls: { prompt: string; env: unknown; thread: unknown }[] = [];
  const steps: string[] = [];
  const run = withAccounts(async (i) => {
    calls.push({ prompt: i.prompt, env: i.accountEnv, thread: i.session?.providerSessionId });
    if (calls.length === 1) throw new Error("Usage limit reached on claude-code: You've hit your 5-hour limit");
    if (calls.length === 2) throw new Error('Not logged in');
    return { text: 'ok', providerSessionId: 'thread-2' } as never;
  }, 'claude-code', () => accounts);
  const out = await run({ ...input(), onTool: (t) => steps.push(t.target ?? '') });
  expect(out.text).toBe('ok');
  expect(calls).toEqual([
    { prompt: 'resumed', env: {}, thread: 'thread-1' },
    { prompt: 'handed over', env: { CLAUDE_CONFIG_DIR: '/p/b' }, thread: null },
    { prompt: 'handed over', env: { CLAUDE_CONFIG_DIR: '/p/c' }, thread: null },
  ]);
  expect(steps).toEqual(['Switched to Work', 'Switched to Spare']);
});

it('reports the usage limit once every login is out, and passes other failures straight through', async () => {
  const limited = withAccounts(async () => { throw new Error("Usage limit reached on claude-code: You've hit your limit"); }, 'claude-code', () => accounts);
  await expect(limited(input())).rejects.toThrow(/Usage limit/);
  let n = 0;
  const crashed = withAccounts(async () => { n += 1; throw new Error('boom'); }, 'claude-code', () => accounts);
  await expect(crashed(input())).rejects.toThrow('boom');
  expect(n).toBe(1);
});

it('a failed attempt leaves no text in the reply', async () => {
  const shown: string[] = [];
  let n = 0;
  const run = withAccounts(async (i) => {
    n += 1;
    if (n === 1) { i.onDelta?.("You've hit your 5-hour limit"); throw new Error("Usage limit reached on claude-code: You've hit your 5-hour limit"); }
    i.onDelta?.('ok');
    return { text: 'ok' } as never;
  }, 'claude-code', () => accounts.slice(0, 2));
  await run({ ...input(), onDelta: (d) => shown.push(d) });
  expect(shown.join('')).toBe('ok');
});

it('starts fresh when the thread belongs to a login it no longer knows about', async () => {
  const prompts: string[] = [];
  const run = withAccounts(async (i) => {
    prompts.push(i.prompt);
    if (i.session?.providerSessionId) throw new Error('claude-code exited with status 1: No conversation found with session ID: x');
    return { text: 'ok' } as never;
  }, 'claude-code', () => accounts.slice(0, 2));
  expect((await run(input())).text).toBe('ok');
  expect(prompts).toEqual(['resumed', 'handed over']);
});

it('a login that is not signed in is skipped, even when it comes first', async () => {
  const run = withAccounts(async (i) => {
    if (i.accountEnv?.CLAUDE_CONFIG_DIR === '/p/b') throw new Error('Not signed in on claude-code: Not logged in · Please run /login');
    return { text: 'ok' } as never;
  }, 'claude-code', () => [accounts[1]!, accounts[0]!]);
  expect((await run(input())).text).toBe('ok');
});

it('does not switch logins after partial work or a measured charge', async () => {
  for (const usage of [{ toolEvents: 1 }, { tokensUsed: 15 }]) {
    let n = 0;
    const run = withAccounts(async () => {
      n++;
      throw Object.assign(new Error('Usage limit reached'), usage);
    }, 'claude-code', () => accounts);
    await expect(run(input())).rejects.toMatchObject(usage);
    expect(n).toBe(1);
  }
});

it('keeps a pinned provider environment out of account selection and retries', async () => {
  const order = vi.fn(() => accounts);
  const run = withAccounts(async () => { throw new Error('Usage limit reached'); }, 'claude-code', order);
  await expect(run({ ...input(), accountEnv: { CLAUDE_CONFIG_DIR: '/p/a' } })).rejects.toThrow(/Usage limit/);
  expect(order).not.toHaveBeenCalled();
});

it('remembers a depleted primary when the backup is added later and keeps the new thread warm', async () => {
  const calls: DesktopProviderTurnInput[] = [];
  const run = withAccounts(async turn => {
    calls.push(turn);
    if (!turn.accountEnv?.CLAUDE_CONFIG_DIR) throw new Error("You've hit your usage limit. Try again in 2 hours.");
    return { text: 'done', providerSessionId: 'spare', tokensUsed: 123 } as never;
  }, 'claude-code');
  await expect(run(input())).rejects.toThrow(/usage limit/);
  const { account } = addAccount('claude-code', 'Backup');
  const until = accountStatus('claude-code')[0]!.outUntil!;
  expect(until - Date.now()).toBeGreaterThan(119 * 60_000);
  await run(input());
  await run({ ...input(), session: { providerSessionId: 'spare' } });
  expect(calls).toHaveLength(3);
  expect(calls[1]).toMatchObject({ prompt: 'handed over', session: { providerSessionId: null },
    accountEnv: { CLAUDE_CONFIG_DIR: account.dir } });
  expect(calls[2]).toMatchObject({ prompt: 'resumed', session: { providerSessionId: 'spare' } });
});

it('skips every cooling login and reports the first retry time without starting a CLI', async () => {
  const { account } = addAccount('claude-code', 'Work');
  const { resetTime } = await import('../shared/agent-fallback');
  const now = Date.now();
  markOut('claude-code', account.id, now, undefined, now + 600_000);
  markOut('claude-code', 'default', now, undefined, now + 900_000);
  const attempt = vi.fn(async () => { throw new Error('Unexpected call'); });
  const run = withAccounts(attempt, 'claude-code');
  const error = await run(input()).catch((e: Error) => e);
  expect(resetTime((error as Error).message, now)).toBe(now + 600_000);
  expect(attempt).not.toHaveBeenCalled();
});

it('does not replay an unannotated failure after a tool, streamed reply or live charge', async () => {
  for (const kind of ['tool', 'text', 'charge']) {
    const attempt = vi.fn(async (turn: DesktopProviderTurnInput) => {
      if (kind === 'tool') turn.onTool?.({ id: 'write', name: 'Write' });
      if (kind === 'text') turn.onDelta?.('I edited the file.');
      if (kind === 'charge') turn.onUsage?.({ input: 8, output: 1, cacheRead: 0, cacheWrite: 0, calls: 1,
        costUsd: null, contextTokens: 8, contextWindow: null });
      throw new Error('Usage limit reached');
    });
    await expect(withAccounts(attempt, 'claude-code', () => accounts)(input())).rejects.toThrow(/Usage limit/);
    expect(attempt).toHaveBeenCalledTimes(1);
  }
});

it('starts fresh on a pinned profile that did not create the native thread', async () => {
  markGood('claude-code', 'default', { thread: 'thread-1' });
  const attempt = vi.fn(async () => ({ text: 'ok' }) as never);
  await withAccounts(attempt, 'claude-code', () => accounts)({
    ...input(), session: { ...input().session, modelId: 'login:b' },
  });
  expect(attempt).toHaveBeenCalledWith(expect.objectContaining({
    prompt: 'handed over', session: expect.objectContaining({ providerSessionId: null, providerUsage: null }),
  }));
});

it('runs the turn on the stored Anthropic API key only after every Claude login is out', async () => {
  const envs: unknown[] = [];
  const steps: string[] = [];
  const run = withAccounts(async (i) => {
    envs.push(i.accountEnv);
    if (!i.accountEnv?.ANTHROPIC_API_KEY) throw new Error("You've hit your 5-hour limit · resets 3pm");
    return { text: 'ok', providerSessionId: 'api-thread' } as never;
  }, 'claude-code', () => accounts.slice(0, 1), () => 'sk-ant-test');
  const out = await run({ ...input(), onTool: (t) => steps.push(t.target ?? '') });
  expect(out.text).toBe('ok');
  expect(envs).toHaveLength(2);
  // The key gets its own empty profile: a signed-in CLI ignores ANTHROPIC_API_KEY.
  expect(envs[1]).toEqual({ CLAUDE_CONFIG_DIR: expect.stringMatching(/accounts\/claude-code-api$/), ANTHROPIC_API_KEY: 'sk-ant-test' });
  expect(steps.at(-1)).toBe('Switched to Anthropic API key (pay per token)');
  // The next turn on that thread resumes on the key while the login cools down.
  envs.length = 0;
  await run({ ...input(), session: { providerId: 'claude-code', providerSessionId: 'api-thread' } });
  expect(envs).toEqual([expect.objectContaining({ ANTHROPIC_API_KEY: 'sk-ant-test' })]);
});

it('never uses the API key without one stored, on a pinned login retry, or for Codex', async () => {
  const limit = async (i: DesktopProviderTurnInput) => {
    if (i.accountEnv?.ANTHROPIC_API_KEY) throw new Error('used the key');
    throw new Error("You've hit your 5-hour limit");
  };
  await expect(withAccounts(limit, 'claude-code', () => accounts, () => null)(input())).rejects.toThrow(/limit/);
  const key = vi.fn(() => 'sk-ant-test');
  await expect(withAccounts(limit, 'claude-code', () => accounts, key)({
    ...input(), session: { ...input().session, modelId: 'login:b' },
  })).rejects.toThrow(/limit/);
  await expect(withAccounts(limit, 'codex', () => accounts, key)({
    ...input(), session: { providerId: 'codex', providerSessionId: 'thread-1' },
  })).rejects.toThrow(/limit/);
  expect(key).not.toHaveBeenCalled();
});
