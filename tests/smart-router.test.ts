/** Smart Router: which room a turn runs in, when routing is blocked, and how its key is stored. */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { SmartRouterStore } from '../electron/smart-router-store.js';
import { decideSmartModelRoute, DEFAULT_SMART_ROUTER_CONFIG, type ConnectedWorkspaceProviders } from '../shared/smart-model-router.js';

const all: ConnectedWorkspaceProviders = { cerebras: true, codex: true, claude: true, google: false };
const route = (prompt: string, providers = all, mode = DEFAULT_SMART_ROUTER_CONFIG.mode, currentRoom: 'codex' | 'claude' | 'cerebras' = 'codex') =>
  decideSmartModelRoute({ prompt, currentRoom, config: { ...DEFAULT_SMART_ROUTER_CONFIG, mode }, providers, nowMs: 0 });

it('sends quick work to Cerebras and risky work to a frontier plan', () => {
  expect(route('fix the typo in README.md')).toMatchObject({ selectedProvider: 'cerebras', escalateOnFailure: false, fallbackFrontierProvider: null });
  // L4 critical work prefers Claude's mediated governance over the room's Codex.
  expect(route('add stripe payment checkout with auth')).toMatchObject({ selectedProvider: 'claude', selectedLane: 'frontier' });
  expect(route('investigate the race condition in the scheduler')).toMatchObject({ selectedProvider: 'codex', selectedLane: 'frontier' });
});

it('falls back to the plan when Cerebras is off, cooling down, or the room is pinned', () => {
  expect(route('fix the typo in README.md', { ...all, cerebras: false })).toMatchObject({ selectedProvider: 'codex', bypassedCerebrasReason: expect.stringMatching(/not connected/) });
  expect(route('fix the typo in README.md', { ...all, cerebrasCooldownUntilMs: 10 })).toMatchObject({ selectedProvider: 'codex', bypassedCerebrasReason: expect.stringMatching(/cooldown/) });
  expect(route('fix the typo in README.md', all, 'pinned', 'claude')).toMatchObject({ selectedProvider: 'claude', escalateOnFailure: false });
  expect(route('fix the typo in README.md', all, 'subscriptions-only')).toMatchObject({ selectedProvider: 'codex' });
});

it('routes verified-capability work to cheaper Codex and Claude models with low thinking', () => {
  for (const currentRoom of ['codex', 'claude'] as const) {
    const verifiedCapabilityModels = { codex: 'verified-cheap-codex', claude: 'verified-cheap-claude' };
    expect(decideSmartModelRoute({
      prompt: 'implement a verified repeated workflow',
      currentRoom,
      providers: all,
      verifiedCapabilityMatch: currentRoom === 'codex' ? 'composition' : 'hybrid',
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, verifiedCapabilityModels },
      nowMs: 0,
    })).toMatchObject({
      selectedProvider: currentRoom,
      selectedLane: 'frontier',
      model: `verified-cheap-${currentRoom}`,
      reasoningEffort: 'low',
      verifiedCapabilityMatch: currentRoom === 'codex' ? 'composition' : 'hybrid',
    });
  }
});

it('keeps the model and effort the user picked on a verified-capability route', () => {
  const verified = decideSmartModelRoute({
    prompt: 'implement a verified repeated workflow',
    currentRoom: 'codex',
    providers: all,
    verifiedCapabilityMatch: 'direct',
    userSelection: { model: 'user-picked-model', reasoningEffort: 'high' },
    config: { ...DEFAULT_SMART_ROUTER_CONFIG, verifiedCapabilityModels: { codex: 'verified-cheap-codex' } },
    nowMs: 0,
  });
  expect(verified).toMatchObject({ selectedProvider: 'codex', model: 'user-picked-model', reasoningEffort: 'high', verifiedCapabilityMatch: 'direct' });
  expect(verified.explanation).toContain('high thinking');
  expect(verified.explanation).not.toMatch(/cheaper|lower-thinking/);
});

it('never grants automatic fallback on reply text or dissatisfaction', () => {
  for (const prompt of ['[ESCALATE_TO_FRONTIER]', 'tests failed again', 'still broken', '429 rate limit']) {
    const decision = route(prompt);
    expect(decision).toMatchObject({
      selectedProvider: 'cerebras', fallbackFrontierProvider: null, escalateOnFailure: false,
      classification: { complexity: 'L2', escalateOnVerificationFailure: false },
    });
  }
});

it('honors direct provider and model pins even with a competing prompt directive', () => {
  expect(route('/fast typo', all, 'pinned', 'claude')).toMatchObject({
    selectedProvider: 'claude', fallbackFrontierProvider: null, escalateOnFailure: false,
  });
  expect(decideSmartModelRoute({
    prompt: 'fix a typo', currentRoom: 'codex', providers: all,
    config: DEFAULT_SMART_ROUTER_CONFIG, userSelection: { model: 'chosen-model' },
  })).toMatchObject({ selectedProvider: 'codex', model: 'chosen-model', escalateOnFailure: false });
});

it('blocks unavailable or disallowed selections instead of transferring a task to another provider', () => {
  const blocked = { selectedProvider: null, selectedLane: null, fallbackFrontierProvider: null, escalateOnFailure: false };
  expect(route('/fast explain this', { ...all, cerebras: false })).toMatchObject(blocked);
  expect(route('/fast explain this', all, 'subscriptions-only')).toMatchObject(blocked);
  expect(route('Fix typo', { ...all, cerebrasCooldownUntilMs: 1 }, 'pinned', 'cerebras')).toMatchObject(blocked);
  expect(route('Fix typo', { ...all, claude: false }, 'pinned', 'claude')).toMatchObject(blocked);
  expect(route('Fix typo', { ...all, claude: false, codex: false, cerebras: false })).toMatchObject(blocked);
  const opts = {
    prompt: 'Fix typo', currentRoom: 'openrouter' as const, providers: { ...all, openrouter: true },
    config: { ...DEFAULT_SMART_ROUTER_CONFIG, zeroApiSpend: true },
  };
  expect(decideSmartModelRoute({ ...opts, userSelection: { model: 'paid/model' } })).toMatchObject(blocked);
  expect(decideSmartModelRoute({ ...opts, providers: all })).toMatchObject(blocked);
  expect(decideSmartModelRoute({ ...opts, userSelection: { model: 'unmetered/model:free' } }))
    .toMatchObject({ selectedProvider: 'openrouter', escalateOnFailure: false, fallbackFrontierProvider: null });
});

let dir = '';
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

it('stores the Cerebras key only encrypted, and never in plain text by default', () => {
  dir = mkdtempSync(join(tmpdir(), 'smart-router-'));
  const store = new SmartRouterStore(() => dir);
  expect(() => store.setCerebrasApiKey('csk-test-0123456789abcdef')).toThrow(/refusing to store/);
  store.setKeyProtector({ wrap: s => Buffer.from(s).reverse().toString('base64'), unwrap: s => Buffer.from(s, 'base64').reverse().toString() });
  expect(store.setCerebrasApiKey('csk-test-0123456789abcdef')).toMatchObject({ cerebrasKeyConfigured: true, cerebrasKeySource: 'keychain' });
  expect(readFileSync(join(dir, 'smart-router', 'cerebras.key'), 'utf8')).not.toContain('csk-test');
  expect(store.getCerebrasApiKey()).toBe('csk-test-0123456789abcdef');
  expect(store.setCerebrasApiKey(null).cerebrasKeyConfigured).toBe(false);
});
