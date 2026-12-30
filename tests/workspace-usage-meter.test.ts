// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { PlanMeter, TurnUsage, weeklyMultiplier } from '../src/workspace-product/v4/usage-meter';
import { LightningBorder } from '../src/workspace-product/v4/lightning-border';
import { providerEffortsFor } from '../src/workspace-product/v4/work';

const plan = (used: number, weekly: number, at: string) => ({
  providerId: 'codex', plan: 'plus', observedAt: at,
  limits: [
    { id: 'primary', usedPercent: used, windowMinutes: 300, resetsAt: '2026-12-08T00:37:20.000Z' },
    { id: 'secondary', usedPercent: weekly, windowMinutes: 10080, resetsAt: '2026-12-12T00:00:00.000Z' },
  ],
});

it('shows what a turn cost against the plan and what the fresh thread saved, and the plan meter', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  const now = new Date().toISOString();
  const turn = {
    createdAt: now,
    capital: { meteredTokens: 1_000_000, cachedTokens: 900_000 },
    planUsageBefore: plan(80, 74, now),
    planUsage: plan(82, 75, now),
    savings: { tokens: 1_500_000, reason: 'fresh-thread', fromContext: 236000, calls: 8 },
  };
  const threads = [{ turns: [turn] }] as never;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(createElement('div', null,
        createElement(TurnUsage, { turn: turn as never }),
        createElement(PlanMeter, { threads, providerId: 'codex', label: 'Codex' })));
    });
    expect(host.textContent).toContain('1,000,000 tokens · 90% cached');
    expect(host.textContent).toContain('+2% of 5-hour limit');
    expect(host.querySelector('[data-testid="turn-savings"]')?.textContent).toBe('· saved ~1.5M (fresh thread)');
    const meter = host.querySelector('[data-testid="plan-meter"]')!;
    expect(meter.textContent).toBe('Codex Plus · 5h 82% · week 75% · 2.5× via SkimpCode');
    expect(meter.className).toBe('plan-meter high');
    expect(meter.querySelector('[data-testid="usage-donut"]')?.getAttribute('data-percent')).toBe('82');
    expect(weeklyMultiplier(threads, Date.parse(now) + 8 * 864e5)).toBeNull();
  } finally {
    await act(() => root.render(null));
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('renders a live Antigravity usage donut, popover details, context fallback, per-model efforts, and Skimmer lightning', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const now = new Date().toISOString();
  (window as unknown as { islx?: Record<string, unknown> }).islx = {
    providerKeys: vi.fn(async () => ({})),
    providerUsage: vi.fn(async (pid: string) => pid === 'gemini-cli' ? {
      providerId: 'gemini-cli',
      plan: null,
      observedAt: now,
      limits: [
        { id: 'primary', usedPercent: 66, windowMinutes: 300, resetsAt: '2026-12-17T02:56:57Z' },
        { id: 'secondary', usedPercent: 72, windowMinutes: 10080, resetsAt: '2026-12-22T13:28:42Z' },
      ],
    } : null),
  };
  expect(providerEffortsFor('gemini-cli', 'gemini-4-neon')).toEqual(['auto', 'low', 'medium', 'high', 'xhigh']);
  expect(providerEffortsFor('gemini-cli', 'gemini-4-carbon')).toEqual(['auto', 'low', 'medium', 'high']);
  expect(providerEffortsFor('gemini-cli', 'gemini-pro-orchestrator-neon')).toEqual(['auto']);
  expect(providerEffortsFor('skimmer', 'auto')).toEqual(['max']);

  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(createElement('div', null,
        createElement(PlanMeter, { threads: [], providerId: 'gemini-cli', modelId: 'gemini-4-neon', label: 'Antigravity' }),
        createElement(LightningBorder, { amplitude: 3.5, speed: 1, glow: 12, thickness: 1 }),
      ));
    });
    const meter = host.querySelector('[data-testid="plan-meter"]') as HTMLButtonElement;
    expect(meter.textContent).toBe('Antigravity · 5h 66% · week 72%');
    expect(meter.querySelector('[data-testid="usage-donut"]')?.getAttribute('data-percent')).toBe('66');
    expect(host.querySelector('[data-testid="skimmer-lightning"] canvas')).not.toBeNull();

    await act(async () => { meter.click(); });
    const pop = host.querySelector('[data-testid="plan-meter-popover"]');
    expect(pop?.textContent).toContain('66% used · 34% left');
    expect(pop?.textContent).toContain('72% used · 28% left');

    // Context-window fallback donut when provider has no CLI quota endpoint (e.g. Claude Code).
    const claudeThread = {
      turns: [{ createdAt: now, usage: { input: 20_000, cacheRead: 20_000, cacheWrite: 0, output: 2_000, costUsd: 0.12, contextTokens: 40_000, contextWindow: 200_000, calls: 2 }, steps: [] }],
    } as never;
    await act(async () => {
      root.render(createElement(PlanMeter, { threads: [], thread: claudeThread, providerId: 'claude-code', modelId: 'claude-opus-5-5', label: 'Claude Code' }));
    });
    const ctxMeter = host.querySelector('[data-testid="plan-meter"]')!;
    expect(ctxMeter.textContent).toBe('Claude Code · 20% ctx');
    expect(ctxMeter.querySelector('[data-testid="usage-donut"]')?.getAttribute('data-percent')).toBe('20');
  } finally {
    await act(() => root.render(null));
    delete (window as unknown as { islx?: unknown }).islx;
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('shows chat savings separately from cache reads and only uses the selected account quota', async () => {
  const { TurnBenefit } = await import('../src/workspace-product/v4/usage-meter');
  const { PlanChangeLine } = await import('../src/workspace-product/v4/plan-takeover');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const now = new Date().toISOString();
  const cached = { completedAt: now, createdAt: now, capital: { cachedTokens: 5000, meteredTokens: 5200 },
    steps: [{ label: 'Account(Switched to Work)' }], planUsage: { ...plan(22, 40, now), accountId: 'work' } };
  const local = { completedAt: now, createdAt: now, savings: { reason: 'islx-answered', tokens: 12000, basedOn: 4 }, steps: [] };
  const checked = { completedAt: now, createdAt: now, steps: [], lifecycleState: 'COMPLETED', receiptVerified: true,
    receiptId: 'answer', sourceChecked: true, assuranceClass: 'FORMALLY_PROVEN',
    capital: { meteredTokens: 0, kind: 'verified_wasm_zero_token', wasmSha256: 'a'.repeat(64) } };
  const rejected = { ...checked, receiptId: 'rejected', receiptVerified: false };
  const thread = { turns: [cached, local, checked, checked, rejected] };
  const providerUsage = vi.fn(async () => null);
  Object.defineProperty(window, 'islx', { configurable: true, value: {
    providerKeys: async () => ({}), providerUsage,
    planTakeover: async () => ({ enabled: true, order: ['codex', 'claude-code'], stops: {} }),
  } });
  try {
    await act(async () => root.render(createElement('div', null,
      createElement(TurnBenefit, { turn: cached as never }),
      createElement(TurnBenefit, { turn: local as never }),
      createElement(TurnBenefit, { turn: checked as never }),
      createElement(TurnBenefit, { turn: rejected as never }),
      createElement(PlanChangeLine, { turn: cached as never }),
      createElement(PlanMeter, { threads: [thread, { turns: [{ planUsage: plan(100, 100, '2099') }] }] as never,
        thread: thread as never, providerId: 'codex', label: 'Codex' }),
    )));
    expect(host.querySelectorAll('[data-testid="source-checked"]')).toHaveLength(1);
    expect(host.textContent).toContain('5k tokens read from cache');
    expect(host.textContent).toContain('Switched to Work');
    expect(host.textContent).toContain('Answered locally · ~12k tokens saved');
    expect(host.textContent).toContain('5h 22%');
    expect(providerUsage).toHaveBeenCalledWith('codex', 'login:work', false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, 'islx');
    vi.unstubAllGlobals();
  }
});

it('surfaces Owned Intelligence & Seamless Rescues on InsightsPage, preserves Horizon, and excludes unverified claims', async () => {
  const { InsightsPage } = await import('../src/workspace-product/v4/insights');
  const { WorkspaceHostClient } = await import('../src/workspace-product/workspaceClient');
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const now = new Date().toISOString();
  const checkedTurn = {
    turnId: 't_checked',
    requestId: 'req_checked',
    conversationId: 'c1',
    prompt: 'double(21)',
    assistantText: '`double` returned **42**.',
    createdAt: now,
    completedAt: now,
    localOnly: true,
    providerId: 'codex',
    lifecycleState: 'COMPLETED',
    executionPath: 'VERIFIED_DIRECT',
    routeTier: 'zero_token_wasm',
    assuranceClass: 'FORMALLY_PROVEN',
    receiptId: 'rcpt_checked_1',
    receiptHash: 'b'.repeat(64),
    receiptVerified: true,
    receipt: { receiptId: 'rcpt_checked_1' },
    sourceChecked: true,
    capital: { kind: 'verified_wasm_zero_token', meteredTokens: 0, cachedTokens: 0, wasmSha256: 'a'.repeat(64), capabilityId: 'workspace.double' },
    savings: { reason: 'islx-answered', tokens: 8000, basedOn: 5 },
    steps: [],
  };
  const forgedTurn = {
    ...checkedTurn,
    turnId: 't_forged',
    requestId: 'req_forged',
    receiptId: 'rcpt_forged',
    receiptVerified: false,
    savings: { reason: 'islx-answered', tokens: 900_000, basedOn: 5 },
  };
  const rescuedTurn = {
    turnId: 't_rescue',
    requestId: 'req_rescue',
    conversationId: 'c1',
    prompt: 'Ship feature',
    assistantText: 'Done.',
    createdAt: now,
    completedAt: now,
    providerId: 'claude-code',
    lifecycleState: 'COMPLETED',
    executionPath: 'PERSISTENT_CODING',
    routeTier: 'frontier',
    assuranceClass: 'STATIC_ANALYSIS',
    receiptId: 'rcpt_rescue',
    receiptHash: 'c'.repeat(64),
    receiptVerified: true,
    receipt: { receiptId: 'rcpt_rescue' },
    capital: { kind: 'model_assisted', meteredTokens: 3000, cachedTokens: 1000, executedModelId: 'claude-opus-5-5' },
    savings: { reason: 'fresh-thread', tokens: 14_000, fromContext: 160_000, calls: 2 },
    steps: [{ label: 'Plan change(Continuing on Claude Code, because Codex ran out of usage)' }],
  };
  const client = new WorkspaceHostClient();
  const baseSnap = client.getSnapshot();
  const modal = vi.fn();
  const ctx = {
    client,
    modal,
    go: vi.fn(),
    snap: {
      ...baseSnap,
      project: { ...baseSnap.project, name: 'skimp-core', repoPath: '/repo/skimp-core' },
      capabilities: [
        { capabilityId: 'workspace.double', key: 'workspace.double@1.0.0', packId: 'workspace-crystallized', assuranceClass: 'FORMALLY_PROVEN', title: 'Double' },
      ] as never,
      conversations: [
        { conversationId: 'c1', projectRoot: '/repo/skimp-core', providerId: 'codex', modelId: 'auto', turns: [checkedTurn, forgedTurn, rescuedTurn] },
      ] as never,
      tasks: [],
    },
  };
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(createElement(InsightsPage, { ctx: ctx as never }));
    });
    const strip = host.querySelector('[data-testid="owned-intelligence-strip"]')!;
    expect(strip).not.toBeNull();
    expect(strip.textContent).toContain('Owned functions');
    expect(strip.textContent).toContain('Source-checked answers');
    expect(strip.textContent).toContain('1 distinct receipt · 0 model tokens');
    expect(strip.textContent).toContain('~22k'); // 8k local reuse + 14k fresh handoff (900k forged excluded!)
    expect(strip.textContent).toContain('~8k local reuse · ~14k fresh handoffs');
    expect(strip.textContent).toContain('1 plan handoff');
    // Horizon visual in empty run-window state remains intact inside InsightsPage:
    expect(host.querySelector('.view-horizon')).not.toBeNull();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="insights-open-saved"]')!.click();
    });
    expect(modal).toHaveBeenCalledWith({ kind: 'abilities' });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.dispose();
    vi.unstubAllGlobals();
  }
});
