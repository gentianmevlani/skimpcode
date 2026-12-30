import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SmartRouterStore } from '../electron/smart-router-store';
import { DEFAULT_SMART_ROUTER_CONFIG } from '../shared/smart-model-router';

vi.mock('electron', () => ({ ipcMain: {}, safeStorage: {} }));

let root: string;
let file: string;
let store: SmartRouterStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skimp-router-policy-'));
  mkdirSync(join(root, 'smart-router'));
  file = join(root, 'smart-router', 'state.json');
  store = new SmartRouterStore(() => root);
  vi.stubEnv('OPENROUTER_API_KEY', 'test-only-openrouter');
  vi.stubEnv('CEREBRAS_API_KEY', 'test-only-cerebras');
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

function expectLocked() {
  expect(store.isCerebrasDisabledByPolicy()).toMatchObject({ disabled: true, reason: expect.stringMatching(/policy/i) });
  expect(store.isOpenRouterDisabledByPolicy('paid/model').disabled).toBe(true);
  expect(store.isOpenRouterDisabledByPolicy('example/model:free').disabled).toBe(true);
  expect(store.allowsEnvKeys()).toBe(false);
  expect(store.getCerebrasApiKey()).toBeNull();
  expect(store.getOpenRouterApiKey()).toBeNull();
  expect(store.snapshot().config.zeroApiSpend).toBe(true);
}

it.each([
  '{', 'null', '[]', '{}', '{"config":[]}', '{"config":{}}',
  ...[{ mode: 'bad' }, { zeroApiSpend: 0 }, { allowEnvKeyOptIn: 'false' }, { preferredFrontier: 'unknown' }]
    .map(patch => JSON.stringify({ config: { ...DEFAULT_SMART_ROUTER_CONFIG, ...patch } })),
  JSON.stringify({ config: DEFAULT_SMART_ROUTER_CONFIG, cerebrasCooldownUntilMs: 'bad' }),
])('blocks malformed policy and preserves its bytes during updates %#', raw => {
  store.setOpenRouterApiKey('stored-example', { allowDisposablePlain: true });
  writeFileSync(file, raw);
  expectLocked();
  store.recordZeroTokenAbilityHit();
  store.markCooldown(60_000);
  expect(() => store.configure({ preferredFrontier: 'claude' })).toThrow(/policy/i);
  expect(readFileSync(file, 'utf8')).toBe(raw);
});

it.each(['directory', 'dangling link'])('distinguishes an unreadable %s from first launch', kind => {
  if (kind === 'directory') mkdirSync(file);
  else symlinkSync(join(root, 'missing.json'), file);
  expectLocked();
});

it('does not treat an unreachable policy directory as a first launch', () => {
  const dir = join(root, 'smart-router');
  rmSync(dir, { recursive: true });
  symlinkSync(join(root, 'missing'), dir, 'dir');
  expectLocked();
});

it('allows key removal without replacing a damaged policy', () => {
  store.setCerebrasApiKey('temporary', { allowDisposablePlain: true });
  const raw = '{broken';
  writeFileSync(file, raw);
  expect(() => store.setCerebrasApiKey('different', { allowDisposablePlain: true })).toThrow(/policy/i);
  store.setCerebrasApiKey(null);
  expect(readFileSync(file, 'utf8')).toBe(raw);
  writeFileSync(file, JSON.stringify({ config: DEFAULT_SMART_ROUTER_CONFIG }));
  expect(store.getCerebrasApiKey()).toBeNull();
});

it('preserves first launch defaults, explicit opt-ins, free routes and cooldowns', () => {
  expect(store.snapshot().config).toEqual(DEFAULT_SMART_ROUTER_CONFIG);
  expect(store.getOpenRouterApiKey()).toBeNull();
  expect(store.isCerebrasDisabledByPolicy().disabled).toBe(false);
  store.configure({ allowEnvKeyOptIn: true, zeroApiSpend: true });
  expect(store.getOpenRouterApiKey()).toBe('test-only-openrouter');
  expect(store.getCerebrasApiKey()).toBe('test-only-cerebras');
  expect(store.isCerebrasDisabledByPolicy().reason).toMatch(/API Lock/i);
  expect(store.isOpenRouterDisabledByPolicy('example/model:free').disabled).toBe(false);
  expect(store.isOpenRouterDisabledByPolicy('paid/model').disabled).toBe(true);
  store.configure({ zeroApiSpend: false });
  store.markCooldown(60_000);
  expect(store.isCerebrasDisabledByPolicy().reason).toMatch(/cooldown/i);
  expect(store.isOpenRouterDisabledByPolicy('paid/model').disabled).toBe(false);
  store.configure({ mode: 'subscriptions-only', clearCooldown: true });
  expect(store.isCerebrasDisabledByPolicy().reason).toMatch(/API Lock/i);
  expect(store.isOpenRouterDisabledByPolicy('paid/model').reason).toMatch(/API Lock/i);
  expect(store.isOpenRouterDisabledByPolicy('example/model:free').disabled).toBe(false);
});

it('rechecks metered access when settings change or policy is damaged', () => {
  expect(store.allowsMeteredApi()).toBe(true);
  store.configure({ zeroApiSpend: true });
  expect(store.allowsMeteredApi()).toBe(false);
  store.configure({ zeroApiSpend: false, mode: 'subscriptions-only' });
  expect(store.allowsMeteredApi()).toBe(false);
  store.configure({ mode: 'smart-auto' });
  expect(store.allowsMeteredApi()).toBe(true);
  writeFileSync(file, '{');
  expect(store.allowsMeteredApi()).toBe(false);
});

it('only offers opted-in API backups that meet the spending policy and have a usable key', async () => {
  const { availableTakeoverApis } = await import('../electron/workspace-host-ipc');
  expect(availableTakeoverApis(root, ['cerebras', 'openrouter'])).toEqual([]);
  store.configure({ allowEnvKeyOptIn: true, zeroApiSpend: true });
  expect(availableTakeoverApis(root, ['cerebras', 'openrouter', 'grok'])).toEqual(['openrouter']);
  store.configure({ zeroApiSpend: false });
  expect(availableTakeoverApis(root, ['cerebras'])).toEqual(['cerebras']);
  store.markCooldown(60_000);
  expect(availableTakeoverApis(root, ['cerebras'])).toEqual([]);
});
