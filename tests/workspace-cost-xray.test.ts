import { expect, it } from 'vitest';
import { claudeResultUsage, claudeRunningUsage } from '../shared/agent-runtime/turn.mjs';
import { conversationXray, usd } from '../src/workspace-product/v4/cost-xray';
import { asTokenUsage, type ConversationTurn, type TurnTokenUsage } from '../src/workspace-product/workspaceClient';

const usage = (u: Partial<TurnTokenUsage>): TurnTokenUsage => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, costUsd: null, contextTokens: null, contextWindow: null, calls: 1, ...u });
const turn = (id: string, u: TurnTokenUsage | null) => ({ turnId: id, prompt: id, steps: [], usage: u }) as unknown as ConversationTurn;

it('sums Claude Code calls by message, and takes cost and context window from its result', () => {
  const calls = new Map<string, Record<string, number>>([
    ['msg_1', { input_tokens: 10, cache_read_input_tokens: 20000, cache_creation_input_tokens: 3000, output_tokens: 400 }],
    ['msg_2', { input_tokens: 5, cache_read_input_tokens: 23000, cache_creation_input_tokens: 900, output_tokens: 250 }],
  ]);
  const running = claudeRunningUsage(calls);
  expect(running).toMatchObject({ input: 15, cacheRead: 43000, cacheWrite: 3900, output: 650, contextTokens: 23905, calls: 2, costUsd: null });
  const final = claudeResultUsage(
    {
      total_cost_usd: 0.1234,
      usage: { input_tokens: 15, output_tokens: 650 },
      modelUsage: {
        'claude-opus-5-5': { inputTokens: 15, cacheReadInputTokens: 43000, cacheCreationInputTokens: 3900, outputTokens: 650, contextWindow: 200000 },
        'claude-haiku-5-5': { inputTokens: 800, outputTokens: 30, contextWindow: 200000 },
      },
    },
    calls,
  );
  // modelUsage counts the helper model too; the main model's usage alone would miss it.
  expect(final).toEqual({ input: 815, cacheRead: 43000, cacheWrite: 3900, output: 680, costUsd: 0.1234, contextTokens: 23905, contextWindow: 200000, calls: 2 });
});

it('summarises a conversation: totals, cost only where reported, context fill and growth', () => {
  const x = conversationXray({
    turns: [
      turn('a', usage({ input: 100, output: 50, costUsd: 0.02, contextTokens: 20000, contextWindow: 200000 })),
      turn('b', null),
      turn('c', usage({ cacheRead: 30000, output: 10, contextTokens: 150000, contextWindow: 200000 })),
    ],
  });
  expect(x.totals).toEqual({ input: 100, cacheRead: 30000, cacheWrite: 0, output: 60, costUsd: 0.02, pricedTurns: 1, measuredTurns: 2 });
  expect(x.turns.map((t) => t.growth)).toEqual([null, 130000]);
  expect(x.context).toEqual({ tokens: 150000, window: 200000, pct: 75 });
  expect(conversationXray(undefined).context).toBeNull();
});

it('counts only verified zero-model runs and local inspections, apart from metered totals', () => {
  const local = { ...turn('local',null), lifecycleState:'COMPLETED', receiptVerified:true };
  const check = {...local, inspection:{}} as ConversationTurn;
  const reuse = {...local,capital:{kind:'reused_verified_capability',meteredTokens:0}} as ConversationTurn;
  const x=conversationXray({turns:[check,reuse,{...check,receiptVerified:false},{...reuse,receiptVerified:false},turn('unknown',null)]});
  expect(x.local).toEqual({inspections:1,runs:1});
  expect(x.totals.measuredTurns).toBe(0);
  expect(x.totals.pricedTurns).toBe(0);
});

it('reads usage defensively and formats dollars', () => {
  expect(asTokenUsage({ input: -3, output: 'x', costUsd: 0, contextTokens: 0 })).toMatchObject({ input: 0, output: 0, costUsd: 0, contextTokens: null });
  expect(asTokenUsage(null)).toBeNull();
  expect([usd(0), usd(0.004), usd(0.4234), usd(12.5), usd(240.4)]).toEqual(['$0', '<$0.01', '$0.42', '$12.50', '$240']);
});
