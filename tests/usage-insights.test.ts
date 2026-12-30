import { describe, expect, it } from 'vitest';
import { accountsFrom, insightsFrom, rankModels } from '../src/workspace-product/v4/home/usage-insights';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW - d * 864e5).toISOString();
const turn = (over: Record<string, unknown>) => ({ capital: null, savings: null, planUsage: null, createdAt: daysAgo(1), ...over });
const thread = (providerId: string, modelId: string, turns: unknown[]) => ({ providerId, modelId, turns }) as never;

const threads = [
  thread('codex', 'gpt-6.2-sol', [
    turn({ capital: { meteredTokens: 1000, cachedTokens: 500, executedModelId: 'gpt-6.2-sol' }, savings: { tokens: 1000, reason: 'fresh-thread' },
      planUsage: { providerId: 'codex', plan: 'plus', limits: [{ id: 'primary', usedPercent: 40, windowMinutes: 300, resetsAt: null }], observedAt: daysAgo(1) } }),
    turn({ capital: { meteredTokens: 1000, cachedTokens: 0, executedModelId: 'gpt-6.2-sol' }, createdAt: daysAgo(9) }),
  ]),
  thread('claude-code', 'claude-opus-5-5', [turn({ capital: { meteredTokens: 2000, cachedTokens: 0, executedModelId: 'claude-opus-5-5' } })]),
  thread('local-intelligent', 'islx-local-v1', [turn({})]),
];

describe('usage insights', () => {
  it('lists accounts from runs and stored keys, never the local engine', () => {
    const keys = { openrouter: { configured: true, source: 'stored' }, cerebras: { configured: false, source: 'none' } } as never;
    const rows = accountsFrom(threads, keys);
    expect(rows.map((r) => r.id)).toEqual(['codex', 'claude-code', 'openrouter']);
    expect(rows[0]).toMatchObject({ turns: 2, tokens: 2000, saved: 1000, topModel: 'gpt-6.2-sol', kind: 'subscription' });
    expect(rows[0]!.plan?.plan).toBe('plus');
    expect(rows[2]).toMatchObject({ kind: 'key', keyConfigured: true, turns: 0 });
  });

  it('adds up savings, cache, top model and weekly runs', () => {
    const i = insightsFrom(threads, NOW);
    expect(i.tokensUsed).toBe(4000);
    expect(i.tokensSaved).toBe(1000);
    expect(i.savedShare).toBeCloseTo(0.2);
    expect(i.weekMultiplier).toBeCloseTo(4000 / 3000);
    expect(i.cacheShare).toBeCloseTo(0.125);
    expect(i.topModel).toEqual({ id: 'gpt-6.2-sol', share: 2 / 3 });
    expect([i.turnsThisWeek, i.turnsLastWeek, i.answeredLocally]).toEqual([3, 1, 1]);
  });

  it('merges CLI sign-ins: adds signed-in agents without runs, never signed-out ones', () => {
    const agent = (id: 'claude-code' | 'codex', signedIn: boolean) => ({ id, label: id, installed: true, signedIn, email: signedIn ? 'me@example.com' : null, plan: 'pro', method: null });
    const rows = accountsFrom([], null, [agent('claude-code', true), agent('codex', false)]);
    expect(rows.map((r) => [r.id, r.signedIn, r.authPlan])).toEqual([['claude-code', true, 'pro']]);
    const withRuns = accountsFrom(threads, null, [agent('codex', false)]);
    expect(withRuns.find((r) => r.id === 'codex')?.signedIn).toBe(false);
  });

  it('keeps one open-weight entry per model and ranks by score', () => {
    const m = (id: string, created: number, intelligence: number | null, openWeight = true) =>
      ({ id, name: id, provider: id.split('/')[0], context: null, promptUsdPerM: 1, completionUsdPerM: 1, free: id.endsWith(':free'), created, openWeight, bench: { intelligence, codeElo: null, domains: [] } });
    const list = [m('a/x:free', 3, 50), m('a/x', 3, 50), m('b/y', 5, 30), m('c/z', 9, 70, false), m('d/w', 1, null)];
    expect(rankModels(list, 'new').map((x) => x.id)).toEqual(['b/y', 'a/x', 'd/w']);
    expect(rankModels(list, 'smart').map((x) => x.id)).toEqual(['a/x', 'b/y']);
  });

  it('ranks frontier models: closed ones with a score, one per model', () => {
    const m = (id: string, created: number, intelligence: number | null, openWeight = false) =>
      ({ id, name: id, provider: id.split('/')[0], context: null, promptUsdPerM: 1, completionUsdPerM: 1, free: false, created, openWeight, bench: intelligence == null ? null : { intelligence, codeElo: null, domains: [] } });
    const list = [m('a/x:batch', 3, 60), m('a/x', 3, 60), m('b/y', 5, 50), m('c/img', 9, null), m('d/open', 7, 70, true)];
    expect(rankModels(list, 'smart', 'frontier').map((x) => x.id)).toEqual(['a/x', 'b/y']);
    expect(rankModels(list, 'new', 'frontier').map((x) => x.id)).toEqual(['b/y', 'a/x']);
  });

  it('computes owned intelligence and failover rescues while excluding unverified, failed, and local turns from model accounts', () => {
    const checkedTurn = (providerId: string, receiptId: string, savingsTokens?: number) =>
      turn({
        providerId,
        localOnly: true,
        completedAt: daysAgo(0.2),
        lifecycleState: 'COMPLETED',
        receiptVerified: true,
        receiptId,
        sourceChecked: true,
        assuranceClass: 'FORMALLY_PROVEN',
        capital: { meteredTokens: 0, cachedTokens: 0, kind: 'verified_wasm_zero_token', wasmSha256: 'a'.repeat(64), executedModelId: null },
        savings: savingsTokens ? { tokens: savingsTokens, reason: 'islx-answered', basedOn: 3 } : null,
        steps: [],
      });

    const rescuedTurn = turn({
      providerId: 'codex',
      completedAt: daysAgo(0.1),
      lifecycleState: 'COMPLETED',
      receiptVerified: true,
      capital: { meteredTokens: 2000, cachedTokens: 1000, kind: 'model_assisted', executedModelId: 'gpt-6.2-sol' },
      savings: { tokens: 4000, reason: 'fresh-thread', fromContext: 180000, calls: 2 },
      steps: [
        { label: 'Plan change(Continuing on Codex, because Claude Code ran out of usage)' },
        { label: 'Account(Switched to Work)' },
      ],
    });

    const loginOnlyRescue = turn({
      providerId: 'claude-code',
      completedAt: daysAgo(0.1),
      lifecycleState: 'COMPLETED',
      receiptVerified: true,
      capital: { meteredTokens: 1000, cachedTokens: 0, kind: 'model_assisted', executedModelId: 'claude-opus-5-5' },
      steps: [{ label: 'Account(Switched to Backup)' }],
    });

    // Forged / unverified / failed turns that must never be counted as savings, local answers, or rescues:
    const unverifiedLocal = { ...checkedTurn('codex', 'rcpt_forged', 99_000), receiptVerified: false };
    const mismatchedLocalSavings = turn({
      providerId: 'codex',
      completedAt: daysAgo(0.1),
      lifecycleState: 'COMPLETED',
      receiptVerified: true,
      capital: { meteredTokens: 500, cachedTokens: 0, kind: 'model_assisted', executedModelId: 'gpt-6.2-sol' },
      savings: { tokens: 50_000, reason: 'islx-answered', basedOn: 2 },
      steps: [],
    });
    const failedSwitch = turn({
      providerId: 'claude-code',
      completedAt: daysAgo(0.1),
      lifecycleState: 'FAILED',
      receiptVerified: false,
      error: 'Usage limit reached',
      capital: { meteredTokens: 0, cachedTokens: 0 },
      savings: { tokens: 80_000, reason: 'fresh-thread' },
      steps: [{ label: 'Account(Switched to Spare)' }, { label: 'Plan change(Continuing on Claude Code)' }],
    });
    const failedLocal = turn({
      providerId: 'codex',
      localOnly: true,
      completedAt: daysAgo(0.1),
      lifecycleState: 'ABSTAINED',
      receiptVerified: false,
      error: 'No matching saved function',
    });

    const convs = [
      thread('codex', 'gpt-6.2-sol', [
        checkedTurn('codex', 'rcpt_1'), // 0-token local reuse BEFORE any savings estimate exists
        checkedTurn('codex', 'rcpt_2', 6000),
        checkedTurn('codex', 'rcpt_2', 6000), // duplicate receiptId counted once in distinctSourceCheckedReceipts
        rescuedTurn,
        unverifiedLocal,
        mismatchedLocalSavings,
        failedLocal,
      ]),
      thread('claude-code', 'claude-opus-5-5', [
        checkedTurn('claude-code', 'rcpt_3', 3000),
        loginOnlyRescue,
        failedSwitch,
      ]),
    ];

    const capabilities = [
      { capabilityId: 'workspace.double.1', packId: 'workspace-crystallized', assuranceClass: 'FORMALLY_PROVEN' },
      { capabilityId: 'workspace.combo.1', packId: 'workspace-crystallized', assuranceClass: 'BOUNDED_VERIFICATION' },
      { capabilityId: 'workspace.draft.1', packId: 'workspace-crystallized', assuranceClass: 'UNVERIFIED' },
      { capabilityId: 'core.builtin', packId: 'core', assuranceClass: 'FORMALLY_PROVEN' },
    ] as never;

    const rows = accountsFrom(convs, null);
    // Local Wasm turns inside codex/claude-code threads must NOT inflate account run counts!
    expect(rows.find((r) => r.id === 'codex')).toMatchObject({ turns: 2, tokens: 2500, saved: 4000, topModel: 'gpt-6.2-sol' });
    expect(rows.find((r) => r.id === 'claude-code')).toMatchObject({ turns: 2, tokens: 1000, saved: 0, topModel: 'claude-opus-5-5' });

    const intel = insightsFrom(convs, NOW, capabilities);
    expect(intel).toMatchObject({
      tokensUsed: 3500,
      localReuseTokensSaved: 15_000,
      freshThreadTokensSaved: 4_000,
      tokensSaved: 19_000,
      answeredLocally: 4,
      verifiedReuseRuns: 4,
      sourceCheckedAnswers: 4,
      distinctSourceCheckedReceipts: 3,
      providersProtectedAcross: 2,
      provenFunctionsOwned: 1,
      verifiedCapabilitiesOwned: 2,
      accountRotations: 2,
      providerTakeovers: 1,
      seamlessRescues: 2,
    });
    expect(intel.topModel).toEqual({ id: 'gpt-6.2-sol', share: 2 / 3 });
  });
});
