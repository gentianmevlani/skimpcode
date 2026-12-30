/**
 * "Start doing this": the owner approves a replayed rule, and Morf records the decision and tracks it (follow-week.ts).
 * HONESTY: in this slice Morf does NOT change any invoice, bid or job. It only remembers the choice and later compares what happened
 * with what the replay expected. Nothing is written until the caller's `approve` says yes. Nothing here imports node:*.
 */
import { ensureReplayTables, REPLAY_FOLLOWED_TABLE } from '../data/replay-tables';
import type { LocalStore } from '../data/local-store';
import { uuidFrom } from '../data/record-log';
import type { FollowedRule, ReplayData, ReplayRule } from './types';

type Store = Pick<LocalStore, 'query' | 'tenantId'>;

/** `percent` in a rule is a whole number: 30 means 30%. */
const pct = (n: number): string => `${Math.round(n * 10) / 10}%`;

/** The rule as an instruction: "take 30% deposits", "drop your 3 worst jobs", "raise prices 10%". Used by the night line. */
export function ruleAction(rule: ReplayRule): string {
  switch (rule.id) {
    case 'deposits': return `take ${pct(rule.percent)} deposits`;
    case 'drop_worst_jobs': return rule.count === 1 ? 'drop your worst job' : `drop your ${rule.count} worst jobs`;
    case 'raise_prices': return `raise ${rule.item ? `${rule.item} prices` : 'prices'} ${pct(rule.percent)}`;
    case 'drop_slow_items': return rule.count === 1 ? 'drop your slowest item' : `drop your ${rule.count} slowest items`;
    case 'no_show_deposits': return `take ${pct(rule.percent)} no-show deposits`;
    case 'close_slow_day': return rule.count === 1 ? 'close on your slowest day' : `close on your ${rule.count} slowest days`;
  }
}

/** The rule while it is being followed: "taking 30% deposits", "dropping your 3 worst jobs", "raising prices 10%". */
export function ruleDoing(rule: ReplayRule): string {
  switch (rule.id) {
    case 'deposits': return `taking ${pct(rule.percent)} deposits`;
    case 'drop_worst_jobs': return rule.count === 1 ? 'dropping your worst job' : `dropping your ${rule.count} worst jobs`;
    case 'raise_prices': return `raising ${rule.item ? `${rule.item} prices` : 'prices'} ${pct(rule.percent)}`;
    case 'drop_slow_items': return rule.count === 1 ? 'dropping your slowest item' : `dropping your ${rule.count} slowest items`;
    case 'no_show_deposits': return `taking ${pct(rule.percent)} no-show deposits`;
    case 'close_slow_day': return rule.count === 1 ? 'closing on your slowest day' : `closing on your ${rule.count} slowest days`;
  }
}

const money = (n: number): string => `$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;

/** What predictedPerMonth is: the replay's net gain over the 12 months, per month. */
export const predictedPerMonthOf = (data: Pick<ReplayData, 'totals'>): number =>
  Math.round(((data.totals.replay.net - data.totals.real.net) / 12) * 100) / 100;

/** The words the owner is asked to approve. Says plainly that nothing changes in their invoices or jobs. */
export function approvalSummary(data: ReplayData): string {
  const per = predictedPerMonthOf(data);
  const expect = Math.round(per) === 0 ? 'The replay found no difference.' : `The replay says it would have been about ${money(per)} a month ${per > 0 ? 'better' : 'worse'}.`;
  return `Start ${ruleDoing(data.rule)}?${expect} SkimpCode will track this from today. It will not change any invoice or job for you.`;
}

interface FollowedRow { id: string; rule: unknown; title: string; started_at: string; predicted_per_month: number | string; status: string }
const followedOf = (r: FollowedRow): FollowedRule => ({
  id: r.id, rule: (typeof r.rule === 'string' ? JSON.parse(r.rule) : r.rule) as ReplayRule, title: r.title, startedAt: r.started_at,
  predictedPerMonth: Number(r.predicted_per_month), status: r.status === 'stopped' ? 'stopped' : 'following',
});
const COLUMNS = 'id::text AS id, rule, title, started_at, predicted_per_month, status';

/**
 * The approval. `approve` gets the summary and must resolve true, after the owner explicitly says yes (a button in the card); on false
 * (or a throw) nothing is written and null comes back. A rule already being followed is returned as it is, not doubled.
 */
export async function startFollowing(
  store: Store, data: ReplayData, now: Date = new Date(), approve: (summary: string) => Promise<boolean>,
): Promise<FollowedRule | null> {
  let yes = false;
  try { yes = (await approve(approvalSummary(data))) === true; } catch { yes = false; }
  if (!yes) return null;
  await ensureReplayTables(store);
  const ruleJson = JSON.stringify(data.rule);
  const id = await uuidFrom(store.tenantId, 'replay-follow', ruleJson, now.toISOString());
  const [dup] = await store.query<FollowedRow>(
    `SELECT ${COLUMNS} FROM ${REPLAY_FOLLOWED_TABLE} WHERE organization_id = $1 AND status = 'following' AND rule = $2::jsonb LIMIT 1`, [store.tenantId, ruleJson]);
  if (dup) return followedOf(dup);
  const [row] = await store.query<FollowedRow>(
    `INSERT INTO ${REPLAY_FOLLOWED_TABLE} (id, organization_id, rule, title, started_at, predicted_per_month, status)
     VALUES ($1, $2, $3::jsonb, $4, $5, $6, 'following') ON CONFLICT (id) DO UPDATE SET status = ${REPLAY_FOLLOWED_TABLE}.status RETURNING ${COLUMNS}`,
    [id, store.tenantId, ruleJson, data.title, now.toISOString(), predictedPerMonthOf(data)]);
  return followedOf(row!);
}

/** Stops tracking a rule. It stays on record as 'stopped'. Returns false when there was nothing following by that id. */
export async function stopFollowing(store: Store, id: string, now: Date = new Date()): Promise<boolean> {
  await ensureReplayTables(store);
  const rows = await store.query<{ id: string }>(
    `UPDATE ${REPLAY_FOLLOWED_TABLE} SET status = 'stopped', stopped_at = $3 WHERE id = $1 AND organization_id = $2 AND status = 'following' RETURNING id::text AS id`,
    [id, store.tenantId, now.toISOString()]);
  return rows.length > 0;
}

/** Every rule the owner started, newest first (stopped ones included; filter on status). */
export async function readFollowed(store: Store): Promise<FollowedRule[]> {
  await ensureReplayTables(store);
  const rows = await store.query<FollowedRow>(`SELECT ${COLUMNS} FROM ${REPLAY_FOLLOWED_TABLE} WHERE organization_id = $1 ORDER BY started_at DESC, id`, [store.tenantId]);
  return rows.map(followedOf);
}
