import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { findCodexRollout, latestCodexPlan, readCodexTurnUsage } from '../electron/codex-usage';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const tokenCount = (timestamp: string, input: number, used: number) =>
  JSON.stringify({
    timestamp,
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { last_token_usage: { input_tokens: input, cached_input_tokens: Math.floor(input / 2), output_tokens: 100 }, model_context_window: 258400 },
      rate_limits: { plan_type: 'plus', primary: { used_percent: used, window_minutes: 300, resets_at: 1796690240 }, secondary: { used_percent: 75, window_minutes: 10080, resets_at: 1796933058 } },
    },
  });

it('reads each call of a turn and the plan limits from a Codex rollout', () => {
  const dir = mkdtempSync(join(tmpdir(), 'islx-codex-log-'));
  dirs.push(dir);
  mkdirSync(join(dir, '2026/12/07'), { recursive: true });
  const file = join(dir, '2026/12/07/rollout-2026-12-07T14-16-40-thread-1.jsonl');
  writeFileSync(file, [
    tokenCount('2026-12-07T21:29:50.000Z', 198788, 73),
    JSON.stringify({ timestamp: '2026-12-07T21:29:40.000Z', type: 'turn_context', payload: { model: 'gpt-6.1-terra' } }),
    JSON.stringify({ timestamp: '2026-12-07T21:31:23.900Z', type: 'turn_context', payload: { model: 'gpt-6-luna' } }),
    JSON.stringify({ timestamp: '2026-12-07T21:31:24.000Z', type: 'response_item', payload: { type: 'message' } }),
    tokenCount('2026-12-07T21:31:30.000Z', 219297, 80),
    tokenCount('2026-12-07T21:34:07.702Z', 235596, 82),
    '{"timestamp":"2026-12-07T21:34:08',
  ].join('\n'));
  const older = join(dir, '2026/12/07/rollout-2026-12-07T12-00-00-thread-0.jsonl');
  writeFileSync(older, tokenCount('2026-12-07T19:00:00.000Z', 1000, 10));
  utimesSync(older, new Date('2026-12-07T19:00:00Z'), new Date('2026-12-07T19:00:00Z'));

  expect(findCodexRollout('thread-1', dir)).toBe(file);
  expect(findCodexRollout('missing', dir)).toBeNull();
  const turn = readCodexTurnUsage(file, '2026-12-07T21:31:23.625Z');
  expect(turn.calls).toEqual([219297, 235596]);
  expect(turn.tokens).toEqual({ input: 219297 + 235596, cached: 109648 + 117798, output: 200 });
  expect(turn.contextWindow).toBe(258400);
  expect(turn.model).toBe('gpt-6-luna');
  expect(turn.plan).toEqual({
    providerId: 'codex',
    plan: 'plus',
    limits: [
      { id: 'primary', usedPercent: 82, windowMinutes: 300, resetsAt: '2026-12-08T00:37:20.000Z' },
      { id: 'secondary', usedPercent: 75, windowMinutes: 10080, resetsAt: '2026-12-10T20:04:18.000Z' },
    ],
    observedAt: '2026-12-07T21:34:07.702Z',
  });
  expect(latestCodexPlan(dir)?.limits[0]?.usedPercent).toBe(82);
  expect(latestCodexPlan(join(dir, 'nope'))).toBeNull();
});
