import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDesktopProviderRouter, enhancePromptForProvider, islxToolsServer } from '../electron/workspace-host-ipc';
import { DEFAULT_SMART_ROUTER_CONFIG } from '../shared/smart-model-router';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

let dir: string;
const router = () => createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir });
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'skimp-evidence-'));
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'accounts.json'));
  vi.stubEnv('CODEX_HOME', join(dir, 'codex-home'));
  vi.stubGlobal('fetch', vi.fn(async () => new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(dir, { recursive: true, force: true });
});

it('partitions desktop MCP state by physical checkout, keeping aliases together', () => {
  const other = join(dir, 'other');
  const alias = join(dir, 'alias');
  mkdirSync(other);
  symlinkSync(other, alias);
  const state = (root: string) => islxToolsServer(process.cwd(), root, join(dir, 'mcp'))!.args.at(-1);
  expect(state(other)).toBe(state(alias));
  expect(state(other)).not.toBe(state(dir));
});

it.each([
  ['cerebras', { config: { zeroApiSpend: true } }],
  ['openrouter', { config: { mode: 'subscriptions-only' } }],
  ['cerebras', { config: {}, cerebrasCooldownUntilMs: Date.now() + 600_000 }],
] as const)('applies the configured spend lock before using a stored %s key', async (id, state) => {
  mkdirSync(join(dir, 'smart-router'));
  writeFileSync(join(dir, 'smart-router', id + '.key'), 'disposable:dGVzdA==');
  writeFileSync(join(dir, 'smart-router', 'state.json'), JSON.stringify({ ...state, config: { ...DEFAULT_SMART_ROUTER_CONFIG, ...state.config } }));
  await expect(router()[id]({ prompt: 'private task', session: { providerId: id, modelId: 'paid/model' } })).rejects.toThrow(/lock|cooldown/i);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not claim a model turn when no provider is configured', async () => {
  await expect(router().openrouter({ prompt: 'write a parser' })).rejects.toThrow(/not configured/i);
  expect(fetch).not.toHaveBeenCalled();
});

it('does not turn a disabled provider into a completed echo', async () => {
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '0');
  await expect(router()['claude-code']({ prompt: 'write a parser' })).rejects.toThrow(/disabled/i);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['missing completion', '', 0],
  ['nonzero exit', '{"type":"turn.completed","usage":{"input_tokens":12,"output_tokens":4}}', 2],
  ['failed event', '{"type":"turn.failed","error":{"message":"provider stopped"}}', 0],
  ['empty failure', '{"type":"turn.failed"}', 0],
] as const)('rejects a Codex partial message with %s', async (_case, terminal, code) => {
  const bin = join(dir, 'codex');
  writeFileSync(bin, '#!/bin/sh\n' +
    "echo '{\"type\":\"thread.started\",\"thread_id\":\"isolated\"}'\n" +
    "echo '{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"progress\"}}'\n" +
    "echo '" + terminal + "'\nexit " + code + '\n');
  chmodSync(bin, 0o755);
  vi.stubEnv('ISLX_CODEX_BIN', bin);
  const result = router().codex({ prompt: 'write a parser' });
  await expect(result).rejects.toThrow();
  if (code) await expect(result).rejects.toMatchObject({ tokensUsed: 16 });
});

it('abstains when the local runner has no action to report', async () => {
  await expect(router()['local-intelligent']({ prompt: 'Explain this module' }))
    .rejects.toMatchObject({ code: 'NO_EXECUTION_PATH' });
  expect(fetch).not.toHaveBeenCalled();
});

function enhance(providerId: string) {
  return enhancePromptForProvider('explain', { files: ['private.ts'] }, dir, dir, providerId, 'chosen/model');
}

it('never forwards an Enhance failure to another provider with saved credentials', async () => {
  mkdirSync(join(dir, 'smart-router'));
  for (const provider of ['cerebras', 'openrouter']) {
    writeFileSync(join(dir, 'smart-router', provider + '.key'), 'disposable:dGVzdA==');
  }
  vi.mocked(fetch).mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
  await expect(enhance('cerebras')).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = vi.mocked(fetch).mock.calls[0];
  expect(new URL(String(url)).hostname).toBe('api.cerebras.ai');
  expect(JSON.parse(String(init?.body)).model).toBe('chosen/model');
});

it('keeps Enhance offline with a local provider, disabled execution or a spend lock', async () => {
  mkdirSync(join(dir, 'smart-router'));
  writeFileSync(join(dir, 'smart-router/openrouter.key'), 'disposable:dGVzdA==');
  await expect(enhance('local-intelligent')).resolves.toBeNull();
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '0');
  await expect(enhance('openrouter')).resolves.toBeNull();
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  writeFileSync(join(dir, 'smart-router/state.json'), JSON.stringify({ config: { ...DEFAULT_SMART_ROUTER_CONFIG, zeroApiSpend: true } }));
  await expect(enhance('openrouter')).rejects.toThrow(/lock/i);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps stored and environment Google keys out of Skimmer under zero spend', async () => {
  const { resolveGoogleApiKey } = await import('../electron/workspace-host-ipc');
  mkdirSync(join(dir, 'smart-router'));
  vi.stubEnv('GEMINI_API_KEY', 'test-only');
  writeFileSync(join(dir, 'smart-router/google.key'), 'disposable:dGVzdA==');
  expect(resolveGoogleApiKey(dir)).toBe('test');
  writeFileSync(join(dir, 'smart-router/state.json'), JSON.stringify({ config: { ...DEFAULT_SMART_ROUTER_CONFIG, allowEnvKeyOptIn: true, zeroApiSpend: true } }));
  expect(resolveGoogleApiKey(dir)).toBeNull();
});
