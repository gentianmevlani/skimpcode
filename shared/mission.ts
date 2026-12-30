/** Home in Modes: tokens per agent and per day, counted from the turns SkimpCode ran. Pure, so it can be tested. */
export interface MissionTurn {
  readonly createdAt: string;
  readonly providerId?: string | null;
  readonly capital?: { readonly meteredTokens?: number } | null;
}
export interface MissionThread { readonly providerId: string; readonly turns: readonly MissionTurn[] }

export interface AgentTokens { readonly today: number; readonly week: number; readonly turns: number }
export interface Mission {
  /** Local calendar days, oldest first; the last one is today. */
  readonly days: readonly { readonly at: number; readonly tokens: number }[];
  readonly today: number;
  readonly yesterday: number;
  /** By provider: today, the last 7 calendar days, and how many turns those 7 days hold. */
  readonly agents: ReadonlyMap<string, AgentTokens>;
}

export function mission(threads: readonly MissionThread[], now: number, count = 14): Mission {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  // Stepping by calendar day, not by 24 hours, keeps the two clock changes a year in the right bucket.
  const starts = Array.from({ length: count }, (_, i) => new Date(midnight.getFullYear(), midnight.getMonth(), midnight.getDate() - (count - 1 - i)).getTime());
  const totals = starts.map(() => 0);
  const agents = new Map<string, AgentTokens>();
  for (const thread of threads) for (const turn of thread.turns) {
    const at = Date.parse(turn.createdAt);
    if (!(at >= starts[0]!) || at > now) continue;
    const tokens = Math.max(0, turn.capital?.meteredTokens ?? 0);
    let day = count - 1;
    while (at < starts[day]!) day -= 1;
    totals[day]! += tokens;
    if (day < count - 7) continue;
    const id = turn.providerId ?? thread.providerId;
    const a = agents.get(id) ?? { today: 0, week: 0, turns: 0 };
    agents.set(id, { today: a.today + (day === count - 1 ? tokens : 0), week: a.week + tokens, turns: a.turns + 1 });
  }
  return { days: starts.map((at, i) => ({ at, tokens: totals[i]! })), today: totals[count - 1]!, yesterday: totals[count - 2] ?? 0, agents };
}

export interface PlanWindow { readonly id: string; readonly usedPercent: number; readonly windowMinutes: number; readonly resetsAt: string | null }

/** The plan windows a reading still speaks for: once a window has reset, its old percentage means nothing. */
export const currentWindows = <T extends PlanWindow>(limits: readonly T[], now: number): T[] =>
  limits.filter((l) => !l.resetsAt || !(Date.parse(l.resetsAt) <= now)).sort((a, b) => a.windowMinutes - b.windowMinutes);

/** "2h 14m", "3d 4h", "9m": how long until a window resets. */
export function until(iso: string, now: number): string {
  const minutes = Math.max(1, Math.round((Date.parse(iso) - now) / 60_000));
  const [d, h, m] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
  return d ? `${d}d${h ? ` ${h}h` : ''}` : h ? `${h}h${m ? ` ${m}m` : ''}` : `${m}m`;
}
