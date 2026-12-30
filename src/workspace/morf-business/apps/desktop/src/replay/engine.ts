/**
 * Replay engine: "your last 12 months with one rule changed" and the night run.
 *
 * Two kinds of records, one contract. A business that bills jobs (pay apps against projects) is replayed here: its records are
 * copied into a second in-memory store (the source is only ever read), the rule is applied there by removing or moving rows,
 * and the same SQL cash function reads both stores. A business that sells (sales_orders and order_lines, from a point of sale
 * or a connected app, plus invoices and receipts) is replayed by replay/sales.ts on a copy of its year read into memory.
 * No network, no Node-only APIs: it runs in the renderer.
 */
import type { LocalStore } from '../data/local-store';
import { insertRows, SAMPLE_TABLE_ORDER, ymd, type Cell, type Row } from '../answers/sample/plumbline';
import { basisText, cents, firstDay, lowestOf, monthIndex, monthKey, runningTotals, totalsOf, windowFor, type Line, type Window } from './months';
import { basisOf, lowFrom, monthly, readBook, salesNightVariants, salesReplay, type Book } from './sales';
import type { CashPoint, NightRun, RangePoint, ReplayBasis, ReplayChange, ReplayData, ReplayJob, ReplayRule, VariantResult } from './types';

type Source = Pick<LocalStore, 'query' | 'tenantId'>;

/** The tables the cash function reads; the fork only needs these (clients because projects point at them). */
const FORK_TABLES = ['clients', 'projects', 'budget_lines', 'pay_applications'] as const;
type Snapshot = Map<string, Row[]>;

/** Read the source tenant's rows once; any number of forks can be built from the same snapshot. */
async function snapshotOf(source: Source): Promise<Snapshot> {
  const snap: Snapshot = new Map();
  for (const table of FORK_TABLES) {
    const found = await source.query<{ j: unknown }>(`SELECT to_jsonb(t) AS j FROM "public"."${table}" t WHERE t.organization_id = $1`, [source.tenantId]);
    snap.set(table, found.map(({ j }) => {
      const obj = (typeof j === 'string' ? JSON.parse(j) : j) as Record<string, unknown>;
      const row: Row = {};
      for (const [key, value] of Object.entries(obj)) row[key] = value !== null && typeof value === 'object' ? JSON.stringify(value) : (value as Cell);
      return row;
    }));
  }
  return snap;
}

/** Fill a store with the snapshot's rows under the store's own tenant. */
async function fill(fork: LocalStore, snap: Snapshot): Promise<void> {
  for (const table of SAMPLE_TABLE_ORDER) {
    const rows = snap.get(table);
    if (!rows) continue;
    await insertRows(fork, table, rows.map((r) => ({ ...r, organization_id: fork.tenantId })));
  }
}

/** Put an already open fork back to exactly the snapshot (opening a store costs seconds; reloading its rows does not). */
async function reset(fork: LocalStore, snap: Snapshot): Promise<void> {
  for (const table of [...FORK_TABLES].reverse()) await fork.query(`DELETE FROM "public"."${table}" WHERE organization_id = $1`, [fork.tenantId]);
  await fill(fork, snap);
}

/** A fresh store holding a copy of the snapshot under the fork's own tenant. */
async function forkFrom(snap: Snapshot): Promise<LocalStore> {
  const { loadBundledPlan, openStoreFromPlan } = await import('../data/store-plan');
  const fork = await openStoreFromPlan(await loadBundledPlan());
  try {
    await fill(fork, snap);
    return fork;
  } catch (error) {
    await fork.close().catch(() => undefined);
    throw error;
  }
}

/**
 * Month by month money in and out for the 12-month window. The same function reads the real store and the fork.
 * Money in: paid pay apps' amount due, in the month their period ends. Money out follows billing: each non-draft pay app
 * costs its work completed times its job's own cost rate (actual cost / work billed). A job with cost but no billing is
 * spread evenly over its months, as a fallback.
 */
async function cashByMonth(store: Source, now: Date, win: Window): Promise<Line[]> {
  const rows = await store.query<{ month: string; money_in: number | string; money_out: number | string }>(
    `WITH months AS (SELECT generate_series($2::date, $3::date, interval '1 month')::date AS m),
          paid AS (
            SELECT date_trunc('month', period_end_date)::date AS m, sum(amount_due)::float8 AS v
            FROM pay_applications WHERE organization_id = $1 AND status = 'paid' GROUP BY 1
          ),
          jobcost AS (
            SELECT p.id, p.start_date, p.finish_date,
                   coalesce((SELECT sum(b.actual_cost) FROM budget_lines b WHERE b.project_id = p.id AND b.organization_id = $1), 0)::float8 AS cost,
                   coalesce((SELECT sum(a.work_completed_amount) FROM pay_applications a WHERE a.project_id = p.id AND a.organization_id = $1 AND a.status <> 'draft'), 0)::float8 AS work
            FROM projects p WHERE p.organization_id = $1
          ),
          billed AS (
            SELECT date_trunc('month', a.period_end_date)::date AS m, sum(a.work_completed_amount * c.cost / c.work)::float8 AS v
            FROM pay_applications a JOIN jobcost c ON c.id = a.project_id
            WHERE a.organization_id = $1 AND a.status <> 'draft' AND c.work > 0 GROUP BY 1
          ),
          jobs AS (
            SELECT date_trunc('month', c.start_date)::date AS s,
                   greatest(date_trunc('month', c.start_date)::date, date_trunc('month', least(coalesce(c.finish_date, $4::date), $4::date))::date) AS e,
                   c.cost
            FROM jobcost c WHERE c.work <= 0 AND c.start_date IS NOT NULL
          ),
          spread AS (
            SELECT s, e, cost, ((extract(year FROM e) - extract(year FROM s)) * 12 + extract(month FROM e) - extract(month FROM s) + 1)::float8 AS n FROM jobs
          ),
          spent AS (
            SELECT mo.m, sum(sp.cost / sp.n)::float8 AS v FROM months mo JOIN spread sp ON mo.m BETWEEN sp.s AND sp.e GROUP BY mo.m
          )
     SELECT to_char(mo.m, 'YYYY-MM') AS month, coalesce(paid.v, 0)::float8 AS money_in,
            (coalesce(billed.v, 0) + coalesce(spent.v, 0))::float8 AS money_out
     FROM months mo LEFT JOIN paid ON paid.m = mo.m LEFT JOIN billed ON billed.m = mo.m LEFT JOIN spent ON spent.m = mo.m ORDER BY mo.m`,
    [store.tenantId, firstDay(win.first), firstDay(win.last), ymd(now)],
  );
  const byMonth = new Map(rows.map((r) => [r.month, { in: Number(r.money_in), out: Number(r.money_out) }]));
  const lines: Line[] = [];
  for (let i = win.first; i <= win.last; i++) {
    const hit = byMonth.get(monthKey(i));
    lines.push({ in: cents(hit?.in ?? 0), out: cents(hit?.out ?? 0) });
  }
  return lines;
}

interface JobRow { id: string; name: string; job_number: string | null; billed: number | string; cost: number | string; contract: number | string | null }
type RankedJob = ReplayJob & { readonly contract: number };
const plain = ({ contract: _contract, ...job }: RankedJob): ReplayJob => job;

/** Jobs with at least one non-draft pay app, worst margin first. */
async function jobsByMargin(store: Source): Promise<RankedJob[]> {
  const rows = await store.query<JobRow>(
    `SELECT p.id::text AS id, p.name, p.job_number, p.contract_value::float8 AS contract,
            (SELECT coalesce(sum(a.work_completed_amount), 0) FROM pay_applications a WHERE a.project_id = p.id AND a.organization_id = $1 AND a.status <> 'draft')::float8 AS billed,
            (SELECT coalesce(sum(b.actual_cost), 0) FROM budget_lines b WHERE b.project_id = p.id AND b.organization_id = $1)::float8 AS cost
     FROM projects p
     WHERE p.organization_id = $1
       AND EXISTS (SELECT 1 FROM pay_applications a WHERE a.project_id = p.id AND a.organization_id = $1 AND a.status <> 'draft')`,
    [store.tenantId],
  );
  return rows
    .map((r) => {
      const billed = cents(Number(r.billed));
      const cost = cents(Number(r.cost));
      return { id: r.id, name: r.name, jobNumber: r.job_number ?? '', billed, cost, margin: cents(billed - cost), contract: Number(r.contract ?? 0) };
    })
    .sort((a, b) => a.margin - b.margin || a.name.localeCompare(b.name));
}

/** The share of a job's spread-out cost that lands inside the window (fallback for jobs with no billing). */
function windowShare(start: string | null, finish: string | null, now: Date, win: Window): number {
  if (!start) return 0;
  const s = monthIndex(start);
  const nowIndex = now.getFullYear() * 12 + now.getMonth();
  const e = Math.max(s, Math.min(finish ? monthIndex(finish) : nowIndex, nowIndex));
  const inside = Math.min(e, win.last) - Math.max(s, win.first) + 1;
  return inside <= 0 ? 0 : inside / (e - s + 1);
}

async function removeJobs(fork: LocalStore, dropped: readonly ReplayJob[], now: Date, win: Window): Promise<ReplayChange[]> {
  const changes: ReplayChange[] = [];
  const inWindow = (date: string): boolean => { const i = monthIndex(date); return i >= win.first && i <= win.last; };
  for (const job of dropped) {
    const [proj] = await fork.query<{ start_date: string | null; finish_date: string | null }>(
      `SELECT start_date::text AS start_date, finish_date::text AS finish_date FROM projects WHERE id = $1 AND organization_id = $2`, [job.id, fork.tenantId]);

    const apps = await fork.query<{ id: string; application_number: string | null; period_end_date: string; status: string; amount_due: number | string | null; work: number | string | null }>(
      `SELECT id::text AS id, application_number, period_end_date::text AS period_end_date, status, amount_due::float8 AS amount_due, work_completed_amount::float8 AS work
       FROM pay_applications WHERE project_id = $1 AND organization_id = $2 ORDER BY period_end_date, application_number`, [job.id, fork.tenantId]);
    // Costs follow billing, so a job's cost inside the window is its cost times the share of its billed work that is inside it.
    let totalWork = 0;
    let windowWork = 0;
    for (const a of apps) {
      if (a.status === 'draft') continue;
      totalWork += Number(a.work ?? 0);
      if (inWindow(a.period_end_date)) windowWork += Number(a.work ?? 0);
    }
    const share = totalWork > 0 ? windowWork / totalWork : windowShare(proj?.start_date ?? null, proj?.finish_date ?? null, now, win);

    for (const a of apps) {
      const counted = a.status === 'paid' && inWindow(a.period_end_date);
      changes.push({
        entity: 'pay_applications', id: a.id, label: `${a.application_number ?? 'Pay app'} pay app`, projectId: job.id,
        date: a.period_end_date, amount: counted ? -cents(Number(a.amount_due ?? 0)) : null, effect: 'removed',
      });
    }

    const lines = await fork.query<{ id: string; cost_code: string | null; description: string | null; actual_cost: number | string | null }>(
      `SELECT id::text AS id, cost_code, description, actual_cost::float8 AS actual_cost
       FROM budget_lines WHERE project_id = $1 AND organization_id = $2 ORDER BY cost_code, description`, [job.id, fork.tenantId]);
    for (const l of lines) {
      const actual = Number(l.actual_cost ?? 0);
      changes.push({
        entity: 'budget_lines', id: l.id, label: [l.cost_code, l.description].filter(Boolean).join(' ') || 'Budget line', projectId: job.id,
        date: null, amount: actual ? cents(actual * share) : null, effect: 'removed',
      });
    }

    await fork.query(`DELETE FROM pay_applications WHERE project_id = $1 AND organization_id = $2`, [job.id, fork.tenantId]);
    await fork.query(`DELETE FROM budget_lines WHERE project_id = $1 AND organization_id = $2`, [job.id, fork.tenantId]);
  }
  return changes;
}

/**
 * Deposits: each job billing in the window gets `percent`% of its contract value as money in, in its start month (the first
 * window month if it started earlier). Its paid pay apps from then on count less money in until the deposit is used up.
 */
async function applyDeposits(fork: LocalStore, percent: number, win: Window): Promise<ReplayChange[]> {
  const changes: ReplayChange[] = [];
  const jobs = await fork.query<{ id: string; name: string | null; job_number: string | null; contract: number | string | null; start_date: string; finish_date: string | null }>(
    `SELECT p.id::text AS id, p.name, p.job_number, p.contract_value::float8 AS contract, p.start_date::text AS start_date, p.finish_date::text AS finish_date
     FROM projects p
     WHERE p.organization_id = $1 AND p.start_date IS NOT NULL
       AND EXISTS (SELECT 1 FROM pay_applications a WHERE a.project_id = p.id AND a.organization_id = $1 AND a.status <> 'draft')
     ORDER BY p.start_date, p.job_number`, [fork.tenantId]);
  for (const job of jobs) {
    const startIndex = monthIndex(job.start_date);
    if (startIndex > win.last || (job.finish_date && monthIndex(job.finish_date) < win.first)) continue;
    const depositIndex = Math.max(startIndex, win.first);
    const deposit = cents(Number(job.contract ?? 0) * percent / 100);
    if (deposit <= 0) continue;
    const label = job.name ? `${job.name} (${job.job_number ?? 'job'})` : `${job.job_number ?? 'Job'} deposit`;
    const date = firstDay(depositIndex);

    const apps = await fork.query<{ id: string; application_number: string | null; period_end_date: string; amount_due: number | string | null }>(
      `SELECT id::text AS id, application_number, period_end_date::text AS period_end_date, amount_due::float8 AS amount_due
       FROM pay_applications
       WHERE project_id = $1 AND organization_id = $2 AND status = 'paid' AND period_end_date >= $3::date AND period_end_date < $4::date
       ORDER BY period_end_date, application_number`, [job.id, fork.tenantId, date, firstDay(win.last + 1)]);
    let remaining = deposit;
    const cuts: ReplayChange[] = [];
    for (const a of apps) {
      if (remaining <= 0) break;
      const due = Number(a.amount_due ?? 0);
      const cut = cents(Math.min(remaining, due));
      if (cut <= 0) continue;
      remaining = cents(remaining - cut);
      await fork.query(`UPDATE pay_applications SET amount_due = $1 WHERE id = $2 AND organization_id = $3`, [cents(due - cut), a.id, fork.tenantId]);
      cuts.push({
        entity: 'pay_applications', id: a.id, label: `${a.application_number ?? 'Pay app'} pay app`, projectId: job.id,
        date: a.period_end_date, amount: -cut, effect: 'moved',
      });
    }

    await insertRows(fork, 'pay_applications', [{
      id: globalThis.crypto.randomUUID(), period_end_date: date, application_number: label, work_completed_amount: 0,
      stored_materials_amount: 0, retainage_amount: 0, amount_due: deposit, project_id: job.id, status: 'paid', currency: 'USD',
      organization_id: fork.tenantId,
    }]);
    changes.push({ entity: 'projects', id: job.id, label, projectId: job.id, date, amount: deposit, effect: 'moved' }, ...cuts);
  }
  return changes;
}

const PAYMENT_NOTE = 'The records have no payment dates, so a paid pay app counts as money in during the month its period ends.';
const UNPAID_NOTE = 'Unpaid pay apps (draft, submitted, approved) are not counted as money in.';
const COST_NOTE = "Costs are counted as each job's work is billed, at that job's own cost rate (a job with costs but no billing is spread evenly over its months).";

const pct = (n: number): string => String(Math.round(n * 100) / 100);
/** "1 in 10 jobs" when the share is close to one in a whole number, else "12% of jobs". */
function lossWords(lose: number): string {
  const inN = 1 / lose;
  return Math.abs(inN - Math.round(inN)) < 0.01 ? `1 in ${Math.round(inN)} jobs` : `${pct(lose * 100)}% of jobs`;
}

interface Run {
  readonly rule: ReplayRule;
  readonly title: string;
  readonly replay: Line[];
  readonly dropped: ReplayJob[];
  readonly changes: ReplayChange[];
  readonly assumptions: string[];
  readonly exact: boolean;
  readonly range?: RangePoint[];
  readonly noun?: { readonly one: string; readonly many: string };
  readonly rangeLabel?: string;
}

interface Context {
  readonly store: Source;
  readonly now: Date;
  readonly win: Window;
  readonly ranked: RankedJob[];
  readonly real: Line[];
  readonly realTotals: number[];
  readonly basis: ReplayBasis;
  /** Set when the store sells rather than bills jobs: the year read into memory (replay/sales.ts). */
  readonly book?: Book;
  snapshot?: Snapshot;
  /** A fork kept open across runs (the night run); every run still starts from a full reload of the snapshot. */
  shared?: LocalStore;
}

/** Paid pay apps in the window and the months they fall in: what a jobs replay is based on. */
async function jobsBasis(store: Source, win: Window): Promise<ReplayBasis> {
  const [r] = await store.query<{ n: number; jobs: number; months: number; since: string | null }>(
    `SELECT count(*)::int AS n, count(DISTINCT project_id)::int AS jobs, count(DISTINCT date_trunc('month', period_end_date))::int AS months,
            to_char(min(period_end_date), 'YYYY-MM') AS since
     FROM pay_applications WHERE organization_id = $1 AND status = 'paid' AND period_end_date >= $2::date AND period_end_date < $3::date`,
    [store.tenantId, firstDay(win.first), firstDay(win.last + 1)]);
  const n = Number(r?.n ?? 0);
  const jobs = Number(r?.jobs ?? 0);
  const months = Number(r?.months ?? 0);
  const since = r?.since ?? null;
  const text = basisText(n, ['paid pay app', 'paid pay apps'], months, since);
  return { kind: 'jobs', records: n, months, since, text: n ? text.replace(/ over /, ` on ${jobs} ${jobs === 1 ? 'job' : 'jobs'} over `) : text };
}

/**
 * Jobs when the store bills any (a non-draft pay app), else its sales when it has any (sales, invoices or receipts), else
 * jobs (which then reads as nothing to replay yet).
 */
async function sellsInsteadOfJobs(store: Source): Promise<boolean> {
  const [r] = await store.query<{ jobs: boolean; sales: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pay_applications WHERE organization_id = $1 AND status <> 'draft') AS jobs,
            (EXISTS (SELECT 1 FROM sales_orders WHERE organization_id = $1) OR EXISTS (SELECT 1 FROM invoices WHERE organization_id = $1)
             OR EXISTS (SELECT 1 FROM expenses WHERE organization_id = $1)) AS sales`, [store.tenantId]);
  return !r?.jobs && !!r?.sales;
}

async function contextFor(store: Source, now: Date): Promise<Context> {
  const win = windowFor(now);
  if (await sellsInsteadOfJobs(store)) {
    const book = await readBook(store, now, win);
    const real = monthly(book, now, win);
    return { store, now, win, ranked: [], real, realTotals: runningTotals(real), basis: basisOf(book), book };
  }
  const real = await cashByMonth(store, now, win);
  return { store, now, win, ranked: await jobsByMargin(store), real, realTotals: runningTotals(real), basis: await jobsBasis(store, win) };
}

async function withFork<T>(ctx: Context, work: (fork: LocalStore) => Promise<T>): Promise<T> {
  ctx.snapshot ??= await snapshotOf(ctx.store);
  if (ctx.shared) { await reset(ctx.shared, ctx.snapshot); return work(ctx.shared); }
  const fork = await forkFrom(ctx.snapshot);
  try { return await work(fork); } finally { await fork.close().catch(() => undefined); }
}

async function runDrop(ctx: Context, rule: { readonly count: number }): Promise<Run> {
  const n = Math.max(0, Math.min(Math.max(1, Math.floor(rule.count)), ctx.ranked.length - 1));
  // One job leaves nothing to take out and still compare: the rule is not applied, and says why.
  if (n === 0) {
    return {
      rule: { id: 'drop_worst_jobs', count: 0 }, title: 'Your last 12 months', replay: ctx.real, dropped: [], changes: [], exact: true,
      assumptions: ['There is only one job in these months, so there is no job to take out and still have a year to compare.'],
    };
  }
  const dropped = ctx.ranked.slice(0, n).map(plain);
  const { changes, replay } = await withFork(ctx, async (fork) => {
    const changes = await removeJobs(fork, dropped, ctx.now, ctx.win);
    return { changes, replay: await cashByMonth(fork, ctx.now, ctx.win) };
  });
  return {
    rule: { id: 'drop_worst_jobs', count: n },
    title: `Your last 12 months without your ${n} worst ${n === 1 ? 'job' : 'jobs'}`,
    replay, dropped, changes, exact: true,
    assumptions: [PAYMENT_NOTE, UNPAID_NOTE, COST_NOTE, 'Only the jobs named above are taken out; nothing else is changed or guessed.'],
  };
}

async function runDeposits(ctx: Context, rule: Extract<ReplayRule, { id: 'deposits' }>): Promise<Run> {
  const percent = Math.max(0, Math.min(100, Number.isFinite(rule.percent) ? rule.percent : 0));
  const { changes, replay } = await withFork(ctx, async (fork) => {
    const changes = await applyDeposits(fork, percent, ctx.win);
    return { changes, replay: await cashByMonth(fork, ctx.now, ctx.win) };
  });
  return {
    rule: { id: 'deposits', percent },
    title: `Your last 12 months taking ${pct(percent)}% deposits`,
    replay, dropped: [], changes, exact: true,
    assumptions: [
      PAYMENT_NOTE, UNPAID_NOTE, COST_NOTE,
      `Every job that was billing in these months gets ${pct(percent)}% of its contract value counted as money in during the month it started. A job that started before these 12 months gets it in the first month shown.`,
      'Later paid pay apps on that job count for less money in until the deposit is used up, so the money moves earlier and nothing is added, unless a job never bills enough in these months to use its deposit up.',
      'This assumes your customers accept a deposit.',
    ],
  };
}

/** How many of `total` jobs a loss fraction takes: nearest whole job, never all of them. */
const lostCount = (lose: number, total: number): number => Math.max(0, Math.min(Math.round(lose * total), total - 1));

async function runRaise(ctx: Context, rule: Extract<ReplayRule, { id: 'raise_prices' }>): Promise<Run> {
  const percent = Math.max(0, Number.isFinite(rule.percent) ? rule.percent : 0);
  const lose = Math.max(0, Math.min(1, Number.isFinite(rule.lose) ? Math.round(rule.lose * 10000) / 10000 : 0));
  const points = [...new Set([0, lose / 2, lose, Math.min(1, lose * 2)].map((v) => Math.round(v * 10000) / 10000))].sort((a, b) => a - b);
  const bySize = [...ctx.ranked].sort((a, b) => a.contract - b.contract || a.name.localeCompare(b.name));
  const total = ctx.ranked.length;

  // One fork: raise every price, then take the smallest jobs out step by step as the guess grows (the sets are nested).
  const { range, ownLines, changes, dropped } = await withFork(ctx, async (fork) => {
    await fork.query(`UPDATE pay_applications SET amount_due = round((amount_due * $2)::numeric, 2) WHERE status = 'paid' AND organization_id = $1`, [fork.tenantId, 1 + percent / 100]);
    const range: RangePoint[] = [];
    let ownLines: Line[] = [];
    let changes: ReplayChange[] = [];
    let dropped: ReplayJob[] = [];
    let gone = 0;
    for (const p of points) {
      const want = lostCount(p, total);
      const made = await removeJobs(fork, bySize.slice(gone, want).map(plain), ctx.now, ctx.win);
      gone = Math.max(gone, want);
      const lines = await cashByMonth(fork, ctx.now, ctx.win);
      const running = runningTotals(lines);
      range.push({ lose: p, lowest: lowestOf(running, ctx.win), net: running[running.length - 1] ?? 0 });
      if (p <= lose) changes = changes.concat(made);
      if (p === lose) {
        ownLines = lines;
        dropped = bySize.slice(0, want).map(plain).sort((a, b) => a.margin - b.margin);
      }
    }
    return { range, ownLines, changes, dropped };
  });
  return {
    rule: { id: 'raise_prices', percent, lose },
    title: `Your last 12 months with prices ${pct(percent)}% higher${lose > 0 ? `, losing ${lossWords(lose)}` : ''}`,
    replay: ownLines, dropped, changes, exact: false, range,
    assumptions: [
      PAYMENT_NOTE, UNPAID_NOTE, COST_NOTE,
      `Every paid pay app brings in ${pct(percent)}% more money. Costs do not change for the jobs you keep.`,
      `How many jobs you would lose is your guess, not something in your records: ${dropped.length} of ${total} jobs (${pct(lose * 100)}%), the smallest contracts first, taken out with all their billing and costs. The range shows other guesses.`,
    ],
  };
}

function finish(ctx: Context, run: Run): ReplayData {
  const replayTotals = runningTotals(run.replay);
  const months: CashPoint[] = ctx.real.map((_, i) => ({ month: monthKey(ctx.win.first + i), real: ctx.realTotals[i]!, replay: replayTotals[i]! }));
  const from = ctx.book ? lowFrom(ctx.book, ctx.win) : 0;
  return {
    kind: 'replay', rule: run.rule, title: run.title, months, basis: ctx.basis,
    lowest: { real: lowestOf(ctx.realTotals, ctx.win, from), replay: lowestOf(replayTotals, ctx.win, from) },
    totals: { real: totalsOf(ctx.real), replay: totalsOf(run.replay) },
    dropped: run.dropped, changes: run.changes, assumptions: [ctx.basis.text, ...run.assumptions], exact: run.exact,
    ...(run.range ? { range: run.range } : {}),
    ...(run.noun ? { noun: run.noun } : {}),
    ...(run.rangeLabel ? { rangeLabel: run.rangeLabel } : {}),
  };
}

/** A sales rule asked of a business that bills jobs: its nearest jobs rule, or (a closed day) an honest nothing. */
function jobsRuleFor(rule: ReplayRule): ReplayRule | null {
  switch (rule.id) {
    case 'drop_slow_items': return { id: 'drop_worst_jobs', count: rule.count };
    case 'no_show_deposits': return { id: 'deposits', percent: rule.percent };
    case 'raise_prices': return rule.item ? { id: 'raise_prices', percent: rule.percent, lose: rule.lose } : rule;
    case 'close_slow_day': return null;
    default: return rule;
  }
}

async function replayIn(ctx: Context, rule: ReplayRule): Promise<ReplayData> {
  if (ctx.book) return finish(ctx, salesReplay({ book: ctx.book, now: ctx.now, win: ctx.win }, rule));
  const jobsRule = jobsRuleFor(rule);
  if (!jobsRule) {
    return finish(ctx, {
      rule, title: 'Your last 12 months with a day closed', replay: ctx.real, dropped: [], changes: [], exact: true,
      assumptions: ['Your records are jobs billed by pay app, not daily sales, so there is no slowest day to close.'],
    });
  }
  switch (jobsRule.id) {
    case 'deposits': return finish(ctx, await runDeposits(ctx, jobsRule));
    case 'raise_prices': {
      const run = await runRaise(ctx, jobsRule);
      if (rule.id !== 'raise_prices' || !rule.item) return finish(ctx, run);
      return finish(ctx, { ...run, assumptions: [`Your records bill jobs, not items, so every price goes up, not only ${rule.item}.`, ...run.assumptions] });
    }
    default: return finish(ctx, await runDrop(ctx, jobsRule as Extract<ReplayRule, { id: 'drop_worst_jobs' }>));
  }
}

/** Replays the store's past with `rule` applied in a copy. The source store is only read. */
export async function runReplay(store: Source, rule: ReplayRule, now: Date = new Date()): Promise<ReplayData> {
  return replayIn(await contextFor(store, now), rule);
}

/** The exact rules a night run tries: drop the 1 to 5 worst jobs (not offered when there is no job to drop), take 10 to 50% deposits. */
export function nightVariants(jobCount?: number): readonly ReplayRule[] {
  return [
    ...(jobCount !== undefined && jobCount < 2 ? [] : [1, 2, 3, 4, 5]).map((count): ReplayRule => ({ id: 'drop_worst_jobs', count })),
    ...[10, 20, 30, 40, 50].map((percent): ReplayRule => ({ id: 'deposits', percent })),
  ];
}

/**
 * Gain of the replay over the real line in the first and second half of the months that have records (net of each half), so
 * a business with four months of records is judged on those four, not on eight empty ones.
 */
function halfGains(data: ReplayData): [number, number] {
  const m = data.months;
  const since = data.basis?.since ? m.findIndex((p) => p.month >= data.basis!.since!) : 0;
  const start = since < 0 ? 0 : since;
  const half = start + Math.floor((m.length - start) / 2);
  const at = (i: number, key: 'real' | 'replay'): number => (i < 0 ? 0 : m[i]![key]);
  const gain = (from: number, to: number): number => (at(to, 'replay') - at(from - 1, 'replay')) - (at(to, 'real') - at(from - 1, 'real'));
  return [gain(start, half - 1), gain(half, m.length - 1)];
}

/** Runs every night variant, each from a full reload of the real rows into one open copy, and ranks them: what held up first, then by net gain. */
export async function runNight(store: Source, now: Date = new Date()): Promise<NightRun> {
  const ctx = await contextFor(store, now);
  const variants = ctx.book ? salesNightVariants(ctx.book) : nightVariants(ctx.ranked.length);
  const scored: Array<VariantResult & { order: number }> = [];
  if (!ctx.book) {
    ctx.snapshot = await snapshotOf(store);
    ctx.shared = await forkFrom(ctx.snapshot);
  }
  try {
    for (const [order, rule] of variants.entries()) {
      const data = await replayIn(ctx, rule);
      const lowestGain = cents(data.lowest.replay.amount - data.lowest.real.amount);
      const netGain = cents(data.totals.replay.net - data.totals.real.net);
      const [first, last] = halfGains(data);
      scored.push({ order, rule: data.rule, title: data.title, lowestGain, netGain, heldUp: data.exact && lowestGain > 0 && netGain > 0 && first > 0 && last > 0 });
    }
  } finally {
    await ctx.shared?.close().catch(() => undefined);
  }
  scored.sort((a, b) => Number(b.heldUp) - Number(a.heldUp) || b.netGain - a.netGain || b.lowestGain - a.lowestGain || a.order - b.order);
  return { ranAt: now.toISOString(), tried: variants.length, results: scored.map(({ order: _o, ...r }) => r) };
}
