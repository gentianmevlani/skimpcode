import { z } from 'zod';

/** A year of GitHub contributions: the first day and one total per day. No repositories, titles or times. */
export const contributionsSchema = z.object({
  from: z.string().date(),
  days: z.array(z.number().int().min(0).max(100_000)).min(1).max(372),
}).strict();
export type Contributions = z.infer<typeof contributionsSchema>;

const DAY = 86_400_000;
/** Days are GitHub's calendar dates, so they are counted in UTC and never shift with a clock change. */
export const dayOf = (c: Contributions, i: number): string => new Date(Date.parse(c.from) + i * DAY).toISOString().slice(0, 10);

/** GitHub's `contributionCalendar`, or undefined when the answer is not one. */
export function githubContributions(calendar: unknown): Contributions | undefined {
  const parsed = z.object({ weeks: z.array(z.object({ contributionDays: z.array(z.object({ date: z.string(), contributionCount: z.number() })) })) }).safeParse(calendar);
  const days = parsed.success ? parsed.data.weeks.flatMap((w) => w.contributionDays) : [];
  const year = contributionsSchema.safeParse({ from: days[0]?.date, days: days.map((d) => d.contributionCount) });
  return year.success ? year.data : undefined;
}

/** 0 for a day without work, then 1 to 4 by which quarter of the working days it falls in. */
export function contributionLevels(days: readonly number[]): number[] {
  const worked = days.filter((n) => n > 0).sort((a, b) => a - b);
  const cuts = [0.25, 0.5, 0.75].map((p) => worked[Math.floor(p * (worked.length - 1))]!);
  return days.map((n) => (n > 0 ? 1 + cuts.filter((cut) => n > cut).length : 0));
}

export function contributionStats(c: Contributions) {
  let total = 0, run = 0, longest = 0, top = 0;
  c.days.forEach((n, i) => {
    total += n;
    run = n ? run + 1 : 0;
    longest = Math.max(longest, run);
    if (n > c.days[top]!) top = i;
  });
  // The last day is today, and today is not over: an empty one does not end the streak.
  let streak = 0;
  for (let i = c.days.length - (c.days.at(-1) ? 1 : 2); i >= 0 && c.days[i]; i--) streak++;
  return { total, best: total ? { count: c.days[top]!, date: dayOf(c, top) } : null, streak, longest };
}

/** When in the year and the week someone commits: days with work, the weekday with the most, the weekend's share, the busiest month. */
export function contributionRhythm(c: Contributions) {
  const week = Array.from({ length: 7 }, () => 0);
  const months = new Map<string, number>();
  const first = new Date(c.from).getUTCDay();
  c.days.forEach((n, i) => {
    week[(first + i) % 7]! += n;
    const month = dayOf(c, i).slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + n);
  });
  const total = week.reduce((a, b) => a + b, 0);
  if (!total) return null;
  const [month, count] = [...months].sort((a, b) => b[1] - a[1])[0]!;
  return { active: c.days.filter(Boolean).length, of: c.days.length, weekday: week.indexOf(Math.max(...week)), weekend: Math.round((week[0]! + week[6]!) / total * 100), month: { date: month + '-01', count } };
}
