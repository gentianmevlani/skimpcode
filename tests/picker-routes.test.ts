import { afterEach, expect, it, vi } from 'vitest';
import { runPickerModel, servingModels } from '../electron/picker-models';
import { createDesktopProviderRouter, withAccounts } from '../electron/workspace-host-ipc';
import { binaries } from '../electron/agent-accounts';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
vi.mock('electron', () => ({ ipcMain: {}, safeStorage: {} }));
const router = () => createDesktopProviderRouter({ getActiveRepoRoot: () => process.cwd(), stateDir: tmpdir() });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it('sends an Ollama chat to the selected installed tag and never calls hosted APIs', async () => {
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  const model = 'local-coder:3b';
  const fetcher = vi.fn(async (url: string, opts: RequestInit) => {
    expect(url.startsWith('http://127.0.0.1:11434/')).toBe(true);
    expect(opts.redirect).toBe('error');
    expect(new Headers(opts.headers).has('authorization')).toBe(false);
    if (url.endsWith('/tags')) return Response.json({ models: [{ name: model }] });
    if (url.endsWith('/show')) return Response.json({ capabilities: ['completion'] });
    expect(JSON.parse(String(opts.body))).toMatchObject({ model, messages: [{ role: 'user', content: 'hello' }] });
    return Response.json({ model, done: true, message: { content: 'world' }, eval_count: 7, prompt_eval_count: 3 });
  });
  vi.stubGlobal('fetch', fetcher);
  const onDelta = vi.fn();
  const result = await router().ollama({ prompt: 'hello', session: { providerId: 'ollama', modelId: model }, onDelta });
  expect(result).toMatchObject({ text: 'world', modelId: model, providerId: 'ollama', tokensUsed: 10 });
  expect(onDelta).toHaveBeenCalledWith('world');
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('excludes remote tags, missing downloads and embeddings without transmitting prompts', async () => {
  const send = vi.fn(async (_: string, opts: RequestInit) => {
    expect(opts.body).toBeUndefined();
    return Response.json({ models: [{ name: 'foo:cloud' }, { name: 'foo', remote_host: 'remote' }], data: [{ id: 'embedding' }] });
  });
  vi.stubGlobal('fetch', send);
  expect(await servingModels()).toEqual([]);
  await expect(runPickerModel('ollama', 'foo', { prompt: 'private' })).rejects.toThrow('unavailable');
  await expect(runPickerModel('https://other.invalid', 'foo', { prompt: 'private' })).rejects.toThrow('Unsupported');
});

it.each([['lmstudio', 1234], ['llamacpp', 8080], ['mlx', 8081], ['gpt4all', 4891]])('routes %s only to its loopback runtime', async (provider, port) => {
  vi.stubGlobal('fetch', async (url: string) => {
    expect(url.startsWith('http://127.0.0.1:' + port + '/v1/')).toBe(true);
    return Response.json(url.endsWith('/models') ? { data: [{ id: 'local', owned_by: 'llamacpp' }] }
      : { model: 'local', choices: [{ message: { content: 'reply' } }] });
  });
  expect((await runPickerModel(String(provider), 'local', { prompt: 'hello' })).text).toBe('reply');
});


it.each(['cursor', 'opencode'] as const)('runs %s through the chosen CLI with arguments kept separate', async provider => {
  const dir = mkdtempSync(join(tmpdir(), 'picker-cli-'));
  const bin = join(dir, 'fixture');
  const modelId = provider === 'cursor' ? 'cursor-ask' : 'glm-5.3';
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  vi.spyOn(binaries, provider).mockReturnValue(bin);
  writeFileSync(bin, `#!/bin/sh
test "$1" = "--print" && test "$3" = ask && test "$8" = -- && test "$9" = "--safe test" && { echo ok; exit 0; }
test "$1" = run && test "$5" = opencode-go/glm-5.3 && case "$9" in *"--safe test") true;; *) false;; esac && { echo '{"type":"text","part":{"text":"ok"}}'; exit 0; }
exit 1
`, { mode: 0o700 });
  try {
    const out = await router()[provider]({ prompt: '--safe test', session: { providerId: provider, modelId } });
    expect(out.text.trim()).toBe('ok');
  } finally { rmSync(dir, { force: true, recursive: true }); }
});

it('pins a selected CLI login without rotating on quota failure or accepting a directory', async () => {
  const run = vi.fn(async () => { throw new Error('usage limit'); });
  const pinned = withAccounts(run, 'codex', () => [
    { id: 'default', label: 'Primary' }, { id: 'acct_b', label: 'Other', dir: '/fixture' },
  ]);
  await expect(pinned({ prompt: 'test', session: { modelId: 'login:acct_b' } })).rejects.toThrow('usage limit');
  expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    accountEnv: { CODEX_HOME: '/fixture' }, session: { modelId: 'default' },
  }));
  await expect(pinned({ prompt: 'test', session: { modelId: 'login:/unknown' } })).rejects.toThrow('unavailable');
  expect(run).toHaveBeenCalledTimes(1);
});

it('preserves exact local tags in the host and drops native session links when changing logins', async () => {
  const { PersistentSessionManager } = await import('../packages/workspace-host/src/session-manager.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'picker-session-'));
  try {
    const host = new PersistentSessionManager({ workspaceRoot: dir, stateDir: dir });
    const session = await host.ensureSession('chat', { providerId: 'ollama', modelId: 'qwen2.5-coder:3b' });
    expect(session).toMatchObject({ providerId: 'ollama', modelId: 'qwen2.5-coder:3b' });
    await host.configureSessionModel('chat', { providerId: 'codex', modelId: 'login:acct_a' });
    session.providerSessionId = 'private-to-a';
    await host.configureSessionModel('chat', { providerId: 'codex', modelId: 'login:acct_b' });
    expect(session.providerSessionId).toBeNull();
    expect(session.modelId).toBe('login:acct_b');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
