import { expect, it } from 'vitest';
import { currentWindows, mission, until } from '../shared/mission';

const now = new Date(2026, 11, 21, 15, 0).getTime();
const at = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
const turn = (createdAt: string, tokens: number, providerId?: string) => ({ createdAt, providerId, capital: { meteredTokens: tokens } });

it('puts each turn in its own local day and agent', () => {
  const m = mission([
    { providerId: 'codex', turns: [turn(at(21, 0), 10), turn(at(20, 23), 5), turn(at(14, 12), 100)] },
    { providerId: 'claude-code', turns: [turn(at(21, 9), 3), turn(at(21, 10), 4, 'codex')] },
  ], now);
  expect(m.days).toHaveLength(14);
  expect([m.today, m.yesterday]).toEqual([17, 5]);
  expect(m.agents.get('codex')).toEqual({ today: 14, week: 19, turns: 3 });
  expect(m.agents.get('claude-code')).toEqual({ today: 3, week: 3, turns: 1 });
  expect(m.days.reduce((s, d) => s + d.tokens, 0)).toBe(122);
});

it('leaves out turns that are too old, dated ahead, or undated, and survives a turn without a token count', () => {
  const m = mission([{ providerId: 'codex', turns: [turn(at(1, 1), 9), turn(at(22, 1), 9), turn('', 9), { createdAt: at(21, 1), capital: null }] }], now);
  expect(m.days.every((d) => d.tokens === 0)).toBe(true);
  expect(m.agents.get('codex')).toEqual({ today: 0, week: 0, turns: 1 });
});

it('drops a plan window that has reset since it was read, and lists the shortest first', () => {
  const window = (id: string, windowMinutes: number, resetsAt: string | null) => ({ id, usedPercent: 50, windowMinutes, resetsAt });
  const list = [window('week', 10080, at(23, 1)), window('old', 300, at(21, 14)), window('5h', 300, at(21, 17)), window('open', 60, null)];
  expect(currentWindows(list, now).map((l) => l.id)).toEqual(['open', '5h', 'week']);
});

it('says how long is left', () => {
  expect([at(21, 17), at(24, 19), new Date(now + 9 * 60_000).toISOString(), at(20, 1)].map((t) => until(t, now))).toEqual(['2h', '3d 4h', '9m', '1m']);
});
