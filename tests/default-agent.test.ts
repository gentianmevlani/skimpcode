import { expect, it, vi } from 'vitest';
import { defaultAgent } from '../electron/workspace-host-ipc';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const has = (name: string) => (c: readonly string[]) => c.find((p) => p.endsWith(`/${name}`)) ?? null;


it('reads a CLI turn error from its JSON events, ignoring item-level warnings', async () => {
  const { agentReader } = await import('../shared/agent-runtime/turn.mjs');
  const read = agentReader('codex');
  expect(read('{"type":"error","message":"You’ve hit your usage limit. Try again at 3:16 PM."}')).toEqual({ warning: 'You’ve hit your usage limit. Try again at 3:16 PM.' });
  expect(read('{"type":"turn.failed","error":{"message":"bad model"}}')).toEqual({ failure: 'bad model' });
  expect(read('{"type":"item.completed","item":{"type":"error","message":"Exceeded skills context budget."}}')).toBeNull();
  expect(read('Reading additional input from stdin...')).toBeNull();
});

it('a Claude login out of usage fails the turn with a usage-limit error, so the next login or agent takes it', async () => {
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'islx-limit-'));
  try {
    const claude = join(dir, 'claude');
    writeFileSync(claude, `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s-1"}'
echo '{"type":"result","is_error":true,"result":"You\\u2019ve hit your 5-hour limit \\u00b7 resets 5:10pm","session_id":"s-1"}'
`);
    chmodSync(claude, 0o755);
    vi.stubEnv('ISLX_CLAUDE_BIN', claude);
    vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'accounts.json'));
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const turn = createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir })['claude-code']({
      prompt: 'add multiply',
      session: { checkoutPath: dir, providerId: 'claude-code', modelId: 'default', providerSessionId: 's-0' },
    });
    await expect(turn).rejects.toThrow(/^Usage limit reached on Claude Code: You’ve hit your 5-hour limit/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('when the first Claude login is out of usage, the next login takes the same turn', async () => {
  const { chmodSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'islx-logins-'));
  try {
    const claude = join(dir, 'claude');
    // Signed in as the second login (its CLAUDE_CONFIG_DIR) it answers; as your own login it is out of usage.
    writeFileSync(claude, `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s-1"}'
case "$CLAUDE_CONFIG_DIR" in
  *second*) echo '{"type":"result","result":"Added multiply.","session_id":"s-2"}' ;;
  *) echo '{"type":"result","is_error":true,"result":"You\\\\u2019ve hit your 5-hour limit","session_id":"s-1"}' ;;
esac
`);
    chmodSync(claude, 0o755);
    const accounts = join(dir, 'accounts.json');
    writeFileSync(accounts, JSON.stringify({ 'claude-code': [{ id: 'acct_2', label: 'second', dir: join(dir, 'second-login') }] }));
    vi.stubEnv('ISLX_CLAUDE_BIN', claude);
    vi.stubEnv('ISLX_ACCOUNTS_FILE', accounts);
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
    vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
    const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
    const steps: string[] = [];
    const out = await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir })['claude-code']({
      prompt: 'add multiply',
      onTool: (t) => steps.push(`${t.name}: ${t.target}`),
      session: { checkoutPath: dir, providerId: 'claude-code', modelId: 'default', providerSessionId: null },
    });
    expect(out.text.trim()).toBe('Added multiply.');
    expect(steps).toContain('Account: Switched to second');
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('a spent Antigravity limit fails the turn at once instead of letting agy hang', async () => {
  const { agyLimitSpent } = await import('../electron/workspace-host-ipc');
  const { parseAgyUsage } = await import('../electron/agent-accounts');
  const { usageLimit } = await import('../shared/agent-fallback');
  const bucket = (window: string, remaining_fraction: number) => ({ id: window, name: window, window, remaining_fraction, reset_time: '2026-12-18T00:00:24Z' });
  const raw = JSON.stringify({ command: { data: { groups: [
    { name: 'Gemini Models', buckets: [bucket('weekly', 0.49), bucket('5h', 0)] },
    { name: 'Claude and GPT models', buckets: [bucket('weekly', 1), bucket('5h', 1)] },
  ] } } });
  const message = agyLimitSpent(parseAgyUsage(raw, 'gemini-4-neon'), 'gemini-4-neon');
  expect(message).toMatch(/5-hour limit for gemini-4-neon is used up, resets \d{1,2}:\d{2} [AP]M/);
  expect(usageLimit(message!).limited).toBe(true);
  expect(agyLimitSpent(parseAgyUsage(raw, 'claude-sonnet-5-5'), 'claude-sonnet-5-5')).toBeNull();
  expect(agyLimitSpent(null, 'gemini-4-neon')).toBeNull();
});

it('checks alternate logins without probing unrelated providers or starting a model turn', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { binaries, signedInPlans } = await import('../electron/agent-accounts');
  const { addAccount } = await import('../electron/agent-logins');
  const dir = mkdtempSync(join(tmpdir(), 'skimp-probe-'));
  const codex = join(dir, 'codex');
  const unrelated = vi.spyOn(binaries, 'gemini-cli').mockReturnValue(null);
  const probe = vi.spyOn(binaries, 'codex').mockReturnValue(codex);
  try {
    vi.stubEnv('CODEX_HOME', join(dir, 'primary'));
    vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'accounts.json'));
    writeFileSync(codex, `#!/bin/sh
test "$*" = "login status" || exit 1
case "$CODEX_HOME" in */accounts/codex-*) echo 'Logged in using ChatGPT';; *) echo 'Not logged in';; esac
`, { mode: 0o700 });
    expect(await signedInPlans(['openrouter'])).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
    expect(await signedInPlans(['codex'])).toEqual([]);
    addAccount('codex', 'Backup');
    expect(await signedInPlans(['codex'])).toEqual(['codex']);
    expect(unrelated).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('hands one request from two depleted Claude profiles to a signed-in Codex profile in the same chat', async () => {
  const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { addAccount, accountStatus, listAccounts } = await import('../electron/agent-logins');
  const { signedInPlans } = await import('../electron/agent-accounts');
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const { IslxWorkspaceController } = await import('../packages/workspace-host/src/controller.mjs' as string);
  const { PlanTakeover } = await import('../electron/plan-takeover');
  const dir = mkdtempSync(join(tmpdir(), 'skimp-chain-'));
  const root = join(dir, 'repo');
  mkdirSync(root);
  const log = join(dir, 'attempts');
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  vi.stubEnv('ISLX_CLAUDE_BIN', claude);
  vi.stubEnv('ISLX_CODEX_BIN', codex);
  vi.stubEnv('CODEX_HOME', join(dir, 'codex-home'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(dir, 'primary'));
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'profiles.json'));
  const { account } = addAccount('claude-code', 'Spare');
  writeFileSync(claude, `#!/bin/sh
echo "$CLAUDE_CONFIG_DIR" >> "${log}"
echo '{"type":"result","is_error":true,"result":"Usage limit reached. Try again in 2 hours.","session_id":"depleted"}'
`, { mode: 0o700 });
  writeFileSync(codex, `#!/usr/bin/env node
if (process.argv[2] === 'login') { console.log('Logged in using ChatGPT'); process.exit(0); }
require('node:fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.at(-1)) + '\\n');
console.log('{"type":"thread.started","thread_id":"new"}');
console.log('{"type":"item.completed","item":{"type":"agent_message","text":"Finished."}}');
console.log('{"type":"turn.completed","usage":{"input_tokens":120,"cached_input_tokens":90,"output_tokens":5}}');
`, { mode: 0o700 });
  const providers = createDesktopProviderRouter({ getActiveRepoRoot: () => root, stateDir: dir });
  let continuation: Promise<void> | undefined;
  const host = new IslxWorkspaceController({ workspaceRoot: root, stateDir: join(dir, 'host'), providers,
    onTurnFailed: (id: string, turn: any) => { continuation = takeover.turnFailed(id, turn); } });
  const takeover = new PlanTakeover({
    stateDir: dir, host: async () => host, signedIn: signedInPlans,
    usage: async () => null, logins: id => listAccounts(id).length,
  });
  try {
    takeover.configure({ enabled: true, order: ['codex'] });
    await host.init();
    const { conversation } = await host.handleBridgeCommand({
      type: 'workspace.createConversation', payload: { title: 'Test', providerId: 'claude-code', modelId: 'auto' },
    });
    const id = conversation.conversationId;
    const prompt = 'Please write two poems about antelopes';
    await host.submitConversationTurn({ conversationId: id, prompt });
    await continuation;
    const turns = host.conversations.get(id).turns;
    expect(turns.map((turn: any) => [turn.providerId, turn.lifecycleState])).toEqual([
      ['claude-code', 'FAILED'], ['codex', 'COMPLETED'],
    ]);
    const attempts = readFileSync(log, 'utf8').trim().split('\n');
    expect(attempts).toHaveLength(3);
    expect(attempts.slice(0, 2)).toEqual([join(dir, 'primary'), account.dir]);
    expect(JSON.parse(attempts[2]!).split(prompt)).toHaveLength(2);
    expect(accountStatus('claude-code').map(a => a.status)).toEqual(['out', 'out']);
    expect(turns[1]).toMatchObject({ tokensUsed: 125, cachedTokens: 90 });
  } finally {
    takeover.dispose();
    await host.close();
    providers.dispose?.();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
});
