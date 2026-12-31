import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { addAccount, listAccounts, removeAccount } from '../electron/agent-logins';
import { pickModel, rememberThread, stickToThread } from '../electron/model-tiers';
import { PlanTakeover, type TakeoverTurn } from '../electron/plan-takeover';
import { isUsageLimitNotice, resetTime, usageLimit } from '../shared/agent-runtime/limits.mjs';
import {
  classifyTaskForSmartRouting,
  decideSmartModelRoute,
  DEFAULT_SMART_ROUTER_CONFIG,
  type ConnectedWorkspaceProviders,
} from '../shared/smart-model-router';

const dirs: string[] = [];
const tempDir = (prefix: string) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('rate-limit detection and timezone/date/seconds reset parsing (limits.mjs)', () => {
  it('resolves UTC and IANA timezone clock resets accurately independent of host timezone', () => {
    // Vercel Token Pass UTC reset: before 15:00 UTC stays on same UTC day; after 15:00 UTC rolls to next UTC day
    const beforeUtc = Date.UTC(2026, 11, 26, 12, 0, 0);
    expect(resetTime('Your Vercel Token Pass 5-hour limit is used up. Resets at 15:00 UTC.', beforeUtc))
      .toBe(Date.UTC(2026, 11, 26, 15, 0, 0));

    const afterUtc = Date.UTC(2026, 11, 26, 16, 30, 0);
    expect(resetTime('Your Vercel Token Pass 5-hour limit is used up. Resets at 15:00 UTC.', afterUtc))
      .toBe(Date.UTC(2026, 11, 27, 15, 0, 0));

    // Claude Code IANA timezone reset in winter (America/Denver = UTC-7 in December)
    // 2026-12-26 19:00 UTC = 12:00 PM MST -> 5:10pm MST = 2026-12-27 00:10 UTC
    const winterNow = Date.UTC(2026, 11, 26, 19, 0, 0);
    expect(
      resetTime("You've hit your 5-hour limit · resets 5:10pm (America/Denver) · out of usage credits", winterNow),
    ).toBe(Date.UTC(2026, 11, 27, 0, 10, 0));

    // Claude Code IANA timezone reset in summer (America/Denver = UTC-6 in July)
    // 2026-07-10 18:00 UTC = 12:00 PM MDT -> 5:10pm MDT = 2026-07-10 23:10 UTC
    const summerNow = Date.UTC(2026, 6, 10, 18, 0, 0);
    expect(
      resetTime("You've hit your 5-hour limit · resets 5:10pm (America/Denver)", summerNow),
    ).toBe(Date.UTC(2026, 6, 10, 23, 10, 0));

    // Explicit year with UTC suffix
    expect(resetTime('You have hit your usage limit. Try again at Dec 11th, 2026 3:16 PM UTC.', 0))
      .toBe(Date.UTC(2026, 11, 11, 15, 16, 0));

    // Invalid parenthetical note does not crash and still resolves clock time
    const localResult = resetTime("You've hit your 5-hour limit · resets 3pm (see docs)", winterNow);
    expect(localResult).not.toBeNull();
    expect(localResult!).toBeGreaterThan(winterNow);
  });

  it('parses year-less monthly date resets including timezone and year rollover', () => {
    // Dec 26 19:00 UTC -> Dec 29 3pm America/Denver (UTC-7) = Dec 29 22:00 UTC
    const dec26 = Date.UTC(2026, 11, 26, 19, 0, 0);
    expect(resetTime("You've hit your weekly limit · resets Dec 29, 3pm (America/Denver)", dec26))
      .toBe(Date.UTC(2026, 11, 29, 22, 0, 0));

    // Year rollover: on Dec 30, "resets Jan 3 at 11am (UTC)" resolves to Jan 3, 2027 11:00 UTC
    const dec30 = Date.UTC(2026, 11, 30, 12, 0, 0);
    expect(resetTime("You've hit your weekly limit · resets Jan 3 at 11am (UTC)", dec30))
      .toBe(Date.UTC(2027, 0, 3, 11, 0, 0));

    // Time-first year-less monthly date with timezone: "Try again at 3:16 PM on Dec 29 (America/Denver)"
    expect(resetTime("You've hit your weekly limit. Try again at 3:16 PM on Dec 29 (America/Denver).", dec26))
      .toBe(Date.UTC(2026, 11, 29, 22, 16, 0));
  });

  it('anchors relative reset spans, supports seconds-only / 0mNs spans and Retry-After headers', () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);

    // Must not confuse "60 requests in 1 minute" with the actual reset time
    expect(resetTime('Rate limit exceeded: max 60 requests in 1 minute. Resets at 15:00 UTC.', now))
      .toBe(Date.UTC(2026, 11, 26, 15, 0, 0));

    // Seconds-only, 0mNs, and "after <span...>" relative spans
    expect(resetTime('Rate limit reached. Try again in 45 seconds.', now)).toBe(now + 45_000);
    expect(resetTime('Antigravity: Individual quota reached. Resets in 0m45s.', now)).toBe(now + 45_000);
    expect(resetTime('Rate limit reached. Resets in 30s.', now)).toBe(now + 30_000);
    expect(resetTime('Rate limit reached. Retry after 90 seconds.', now)).toBe(now + 90_000);

    // Retry-After header/field fallback
    expect(resetTime('OpenRouter HTTP 429: Too Many Requests (Retry-After: 90)', now)).toBe(now + 90_000);

    // Existing Antigravity h/m/s behavior remains unchanged
    expect(resetTime('Antigravity: Individual quota reached. Resets in 49h39m49s.', 0))
      .toBe((49 * 60 + 39) * 60_000);
  });

  it('detects provider-specific credit/TPM/RPM limits and standalone limit notices without false positives', () => {
    for (const msg of [
      'Cerebras HTTP 429: Tokens per minute limit exceeded',
      'Requests per minute limit exceeded for organization',
      'OpenRouter: Key limit exceeded',
      'OpenRouter: This request requires more credits, or fewer max_tokens.',
      'Your team has either used all available credits or reached its monthly spending limit.',
    ]) {
      expect(usageLimit(msg).limited, msg).toBe(true);
    }

    for (const notice of [
      'Your Vercel Token Pass 5-hour limit is used up. Resets at 15:00 UTC.',
      'Individual quota reached. Resets in 49h39m49s.',
      'Your credit balance is too low to access the Anthropic API.',
      'HTTP 429: rate_limit_exceeded',
      'HTTP 402: insufficient credits',
    ]) {
      expect(isUsageLimitNotice(notice), notice).toBe(true);
    }

    for (const prose of [
      'I implemented a tokens per minute limit check in src/limiter.ts.',
      'You can raise your monthly spending limit in billing settings.',
      'The test now verifies HTTP 429 responses cleanly.',
    ]) {
      expect(isUsageLimitNotice(prose), prose).toBe(false);
    }
  });
});

describe('PlanTakeover multi-login safety, exhausted null-reset handling, and default model compatibility', () => {
  const makeStopped = (over: Partial<TakeoverTurn> = {}): TakeoverTurn => ({
    turnId: 't1',
    prompt: 'implement feature',
    providerId: 'claude-code',
    modelId: 'claude-sonnet-5-6',
    lifecycleState: 'FAILED',
    completedAt: new Date(1_000).toISOString(),
    error: "Usage limit reached on claude-code: You've hit your 5-hour limit · resets in 5 hours",
    ...over,
  });

  it('does not loop back onto a pinned login even when another login on the same provider is ready', async () => {
    const dir = tempDir('takeover-pinned-login-');
    let provider = 'claude-code';
    let modelId = 'login:work';
    const sent: { provider: string; modelId: string }[] = [];
    const first = makeStopped({ modelId: 'login:work' });
    const chat = {
      modelConfig: { providerId: 'claude-code', modelId: 'login:work' },
      turns: [first] as TakeoverTurn[],
      projectRoot: '/repo',
    };
    const host = {
      workspaceRoot: '/repo',
      conversations: new Map([['c', chat]]),
      isBusy: () => false,
      changedFiles: async () => [],
      configureModel: async (m: { providerId: string; modelId: string }) => {
        provider = m.providerId;
        modelId = m.modelId;
        chat.modelConfig = { providerId: m.providerId, modelId: m.modelId };
      },
      submitConversationTurn: async () => {
        sent.push({ provider, modelId });
      },
    };
    const takeover = new PlanTakeover({
      stateDir: dir,
      host: async () => host,
      signedIn: async () => ['claude-code', 'codex'],
      usage: async () => null,
      logins: (p) => (p === 'claude-code' ? 2 : 1),
      readyLogins: (p) => (p === 'claude-code' ? 1 : 1),
      now: () => 2_000,
    });
    try {
      takeover.configure({ enabled: true, order: ['claude-code', 'codex'] });
      await takeover.turnFailed('c', first);
      expect(sent).toEqual([{ provider: 'codex', modelId: 'auto' }]);
    } finally {
      takeover.dispose();
    }
  });

  it('bounds same-provider multi-login retries to logins(plan) so a stale readyLogins count cannot loop infinitely', async () => {
    const dir = tempDir('takeover-stale-ready-');
    let provider = 'claude-code';
    const sent: string[] = [];
    const first = makeStopped({ turnId: 't1' });
    const chat = {
      modelConfig: { providerId: 'claude-code', modelId: 'auto' },
      turns: [first] as TakeoverTurn[],
      projectRoot: '/repo',
    };
    const host = {
      workspaceRoot: '/repo',
      conversations: new Map([['c', chat]]),
      isBusy: () => false,
      changedFiles: async () => [],
      configureModel: async (m: { providerId: string; modelId: string }) => {
        provider = m.providerId;
        chat.modelConfig = { providerId: m.providerId, modelId: m.modelId };
      },
      submitConversationTurn: async (input: any) => {
        sent.push(provider);
        if (sent.length > 5) throw new Error('infinite retry loop detected');
        if (provider === 'claude-code') {
          const next = makeStopped({ turnId: `t${chat.turns.length + 1}`, prompt: input.prompt });
          chat.turns.push(next);
          await takeover.turnFailed('c', next);
        }
      },
    };
    const takeover = new PlanTakeover({
      stateDir: dir,
      host: async () => host,
      signedIn: async () => ['claude-code', 'codex'],
      usage: async () => null,
      logins: (p) => (p === 'claude-code' ? 2 : 1),
      readyLogins: () => 1, // deliberately stale!
      now: () => 2_000,
    });
    try {
      takeover.configure({ enabled: true, order: ['claude-code', 'codex'] });
      await takeover.turnFailed('c', first);
      // Login 1 failed initially, Login 2 retried once on claude-code, then moved cleanly to codex
      expect(sent).toEqual(['claude-code', 'codex']);
    } finally {
      takeover.dispose();
    }
  });

  it('skips a 100%-exhausted plan whose usage reading has no resetsAt timestamp and skips a multi-login plan with zero ready logins', async () => {
    const dir = tempDir('takeover-null-reset-');
    let provider = 'claude-code';
    const sent: string[] = [];
    const first = makeStopped();
    const chat = {
      modelConfig: { providerId: 'claude-code', modelId: 'auto' },
      turns: [first] as TakeoverTurn[],
      projectRoot: '/repo',
    };
    const host = {
      workspaceRoot: '/repo',
      conversations: new Map([['c', chat]]),
      isBusy: () => false,
      changedFiles: async () => [],
      configureModel: async (m: { providerId: string; modelId: string }) => {
        provider = m.providerId;
        chat.modelConfig = { providerId: m.providerId, modelId: m.modelId };
      },
      submitConversationTurn: async () => {
        sent.push(provider);
      },
    };
    const takeover = new PlanTakeover({
      stateDir: dir,
      host: async () => host,
      signedIn: async () => ['claude-code', 'gemini-cli', 'codex', 'ollama'],
      usage: async (plan) =>
        plan === 'gemini-cli'
          ? {
              providerId: 'gemini-cli',
              plan: null,
              observedAt: new Date(2_000).toISOString(),
              limits: [{ id: 'primary', usedPercent: 100, windowMinutes: 300, resetsAt: null }],
            }
          : null,
      logins: (p) => (p === 'codex' ? 2 : 1),
      readyLogins: (p) => (p === 'codex' ? 0 : 0), // all codex logins are currently out/signed-out
      now: () => 2_000,
    });
    try {
      takeover.configure({ enabled: true, order: ['gemini-cli', 'codex', 'ollama'] });
      await takeover.turnFailed('c', first);
      expect(sent).toEqual(['ollama']);
    } finally {
      takeover.dispose();
    }
  });

  it('continues takeover when chat modelConfig uses default and the failed turn reports the resolved modelId', async () => {
    const dir = tempDir('takeover-default-model-');
    let provider = 'codex';
    const sent: string[] = [];
    const first = makeStopped({ providerId: 'codex', modelId: 'gpt-6.1-terra' });
    const chat = {
      modelConfig: { providerId: 'codex', modelId: 'default' },
      turns: [first] as TakeoverTurn[],
      projectRoot: '/repo',
    };
    const host = {
      workspaceRoot: '/repo',
      conversations: new Map([['c', chat]]),
      isBusy: () => false,
      changedFiles: async () => [],
      configureModel: async (m: { providerId: string; modelId: string }) => {
        provider = m.providerId;
        chat.modelConfig = { providerId: m.providerId, modelId: m.modelId };
      },
      submitConversationTurn: async () => {
        sent.push(provider);
      },
    };
    const takeover = new PlanTakeover({
      stateDir: dir,
      host: async () => host,
      signedIn: async () => ['codex', 'claude-code'],
      usage: async () => null,
      logins: () => 1,
      now: () => 2_000,
    });
    try {
      takeover.configure({ enabled: true, order: ['claude-code'] });
      await takeover.turnFailed('c', first);
      expect(sent).toEqual(['claude-code']);
    } finally {
      takeover.dispose();
    }
  });
});

describe('Smart Model Router spend-lock enforcement, OpenRouter auto resolution, and risk classification', () => {
  const providers: ConnectedWorkspaceProviders = {
    cerebras: true,
    openrouter: true,
    codex: true,
    claude: true,
    google: false,
  };

  it('resolves OpenRouter auto model to openrouterDefaultModel and honors $0 API lock accurately', () => {
    const freeUnderLock = decideSmartModelRoute({
      prompt: 'Explain how the cache works',
      currentRoom: 'openrouter',
      userSelection: { model: 'auto' },
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, zeroApiSpend: true, openrouterDefaultModel: 'z-ai/glm-5.3:free' },
      providers,
      nowMs: 0,
    });
    expect(freeUnderLock).toMatchObject({
      selectedProvider: 'openrouter',
      selectedLane: 'openrouter',
      model: 'z-ai/glm-5.3:free',
    });

    const paidUnderLock = decideSmartModelRoute({
      prompt: 'Explain how the cache works',
      currentRoom: 'openrouter',
      userSelection: { model: 'auto' },
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, zeroApiSpend: true, openrouterDefaultModel: 'anthropic/claude-sonnet-4.5' },
      providers,
      nowMs: 0,
    });
    expect(paidUnderLock).toMatchObject({ selectedProvider: null, selectedLane: null });

    const whitespaceFree = decideSmartModelRoute({
      prompt: 'Explain how the cache works',
      currentRoom: 'openrouter',
      userSelection: { model: ' qwen/qwen3-coder:free ' },
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, zeroApiSpend: true },
      providers,
      nowMs: 0,
    });
    expect(whitespaceFree).toMatchObject({
      selectedProvider: 'openrouter',
      model: 'qwen/qwen3-coder:free',
    });
  });

  it('resolves Cerebras pinned auto model to cerebrasModel and lets /frontier escape an unavailable cerebras room in smart-auto', () => {
    const pinnedAuto = decideSmartModelRoute({
      prompt: 'Fix typo',
      currentRoom: 'cerebras',
      userSelection: { model: 'auto' },
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, mode: 'pinned', cerebrasModel: 'qwen-3.8-27b' },
      providers,
      nowMs: 0,
    });
    expect(pinnedAuto).toMatchObject({
      selectedProvider: 'cerebras',
      model: 'qwen-3.8-27b',
    });

    // In smart-auto (not pinned), explicit /frontier escapes a spend-locked or cooling Cerebras room
    const escapedLock = decideSmartModelRoute({
      prompt: '/frontier review the session logic',
      currentRoom: 'cerebras',
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, mode: 'smart-auto', zeroApiSpend: true },
      providers,
      nowMs: 0,
    });
    expect(escapedLock).toMatchObject({
      selectedProvider: 'codex',
      selectedLane: 'frontier',
    });

    // When mode is pinned, /frontier does NOT escape a spend-locked Cerebras room
    const pinnedLocked = decideSmartModelRoute({
      prompt: '/frontier review the session logic',
      currentRoom: 'cerebras',
      config: { ...DEFAULT_SMART_ROUTER_CONFIG, mode: 'pinned', zeroApiSpend: true },
      providers,
      nowMs: 0,
    });
    expect(pinnedLocked).toMatchObject({ selectedProvider: null, selectedLane: null });
  });

  it('extracts root and nested .env and FROZEN-* protected paths and never lets UI/docs words demote L3 security or repo-wide tasks', () => {
    for (const prompt of [
      'Update .env to change the webhook URL',
      'Fix typo in config/.env',
      'Fix typo in config/.env.production',
      'Fix typo in .env.production',
      'Edit docs/FROZEN-CONTRACT to add a field',
    ]) {
      const c = classifyTaskForSmartRouting({ prompt });
      expect(c.complexity, prompt).toBe('L4');
      expect(c.idealLane, prompt).toBe('frontier');
    }

    for (const prompt of [
      'Fix the SQL injection vulnerability in the comment endpoint and explain what caused it',
      'Fix XSS in the tooltip badge rendering in src/badge.tsx',
      'Fix path traversal in the markdown README viewer',
      'Refactor the border and spacing tokens across the entire codebase',
    ]) {
      const c = classifyTaskForSmartRouting({ prompt });
      expect(c.complexity === 'L3' || c.complexity === 'L4', `${prompt} -> ${c.complexity} (${c.score})`).toBe(true);
      expect(c.idealLane, prompt).toBe('frontier');
    }
  });
});

describe('model-tiers thread stickiness safety and Antigravity overrides', () => {
  it('never crashes stickToThread for unsupported providers', () => {
    rememberThread('ext-thread', 'L4');
    const pick = { model: 'custom-1', label: 'Custom', level: 'L1' as const, effort: null, why: 'test' };
    expect(stickToThread('openrouter', 'ext-thread', pick)).toEqual(pick);
    expect(pickModel('claude-code', 'Fix typo in .env.local')?.model).toBe('claude-opus-5-6');
  });

});

describe('agent-logins removeAccount profile directory containment', () => {
  it('deletes managed profile directories and refuses to delete external or symlinked paths outside accounts/', () => {
    const dir = tempDir('agent-logins-safe-rm-');
    const file = join(dir, 'agent-accounts.json');
    const externalDir = join(dir, 'precious-user-data');
    mkdirSync(externalDir, { recursive: true });
    writeFileSync(join(externalDir, 'keep.txt'), 'do not delete');

    // Managed account directory IS deleted when deleteProfileDir: true
    const { account } = addAccount('claude-code', 'Managed', file);
    expect(existsSync(account.dir!)).toBe(true);
    removeAccount('claude-code', account.id, file, { deleteProfileDir: true });
    expect(existsSync(account.dir!)).toBe(false);

    // Tampered external directory MUST NOT be deleted
    const symlinkTarget = join(dir, 'accounts', 'claude-code-sym');
    mkdirSync(join(dir, 'accounts'), { recursive: true });
    symlinkSync(externalDir, symlinkTarget);
    writeFileSync(
      file,
      JSON.stringify({
        'claude-code': [
          { id: 'acct_ext', label: 'External', dir: externalDir },
          { id: 'acct_sym', label: 'Symlink', dir: symlinkTarget },
        ],
      }),
    );

    removeAccount('claude-code', 'acct_ext', file, { deleteProfileDir: true });
    removeAccount('claude-code', 'acct_sym', file, { deleteProfileDir: true });
    expect(listAccounts('claude-code', file)).toHaveLength(1);
    expect(existsSync(join(externalDir, 'keep.txt'))).toBe(true);
  });
});
