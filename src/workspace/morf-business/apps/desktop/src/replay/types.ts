/**
 * Replay: Morf reruns the business's real past with one rule changed. The real records are copied into a second store
 * (in memory, never the owner's), the rule is applied there by moving or removing rows, and the same SQL reads both.
 * Only rules that move or remove rows are exact; nothing here guesses how customers would react.
 *
 * This file is the shared contract between the engine (engine.ts), the card (answers/components/ReplayView.tsx) and the
 * answer wiring (answers/kinds.ts, understand.ts, data.ts). Change it only together with all three.
 */

/**
 * The one change the replay makes.
 * - drop_worst_jobs: take out the N jobs that made the least money (exact: removes rows).
 * - deposits: take `percent` of each job's contract value up front, in the job's first month; later pay apps on that job pay
 *   less until the deposit is used up (exact: moves money between rows; assumes customers accept deposits, said on the card).
 * - raise_prices: every pay app pays `percent` more, and you lose `lose` (0..1) of jobs, the smallest jobs first (NOT exact:
 *   the loss is the owner's stated guess, shown as a range, never one number).
 * The sales rules (replay/sales.ts) run on sales_orders, order_lines, invoices and expenses instead of jobs: a store with no
 * billed jobs replays its sales, and a contractor rule asked of it is read as its nearest sales rule.
 */
export type ReplayRule =
  | { readonly id: 'drop_worst_jobs'; readonly count: number }
  | { readonly id: 'deposits'; readonly percent: number }
  /** `item` (sales only): raise one item or service (matched on its name, sku or category) instead of every price. */
  | { readonly id: 'raise_prices'; readonly percent: number; readonly lose: number; readonly item?: string }
  /** Sales: take out the N items (or services) that made the least money (exact: removes their lines). */
  | { readonly id: 'drop_slow_items'; readonly count: number }
  /**
   * Appointments: `percent` of the usual sale is paid when booking and kept when the customer does not come. `noShows` (0..1)
   * is the owner's guess of the share of bookings that are no-shows; absent, the records' own cancelled sales decide it when
   * they have any, else 1 in 10 (a guess, shown as a range).
   */
  | { readonly id: 'no_show_deposits'; readonly percent: number; readonly noShows?: number }
  /**
   * Sales: close on the `count` slowest weekdays (the records keep dates, not times, so a day is the finest slot there is).
   * `lose` (0..1) is the share of those days' sales that do not come back on another day (a guess, shown as a range).
   */
  | { readonly id: 'close_slow_day'; readonly count: number; readonly lose: number };

export type ReplayRuleId = ReplayRule['id'];

export const DEFAULT_WORST_JOBS = 3;

/** One month of the two cash lines: running money in minus money out since the first month shown. Dollars. */
export interface CashPoint {
  /** YYYY-MM */
  readonly month: string;
  readonly real: number;
  readonly replay: number;
}

/** A job the rule took out, with what it made: billed to date minus its actual cost to date. */
export interface ReplayJob {
  readonly id: string;
  readonly name: string;
  readonly jobNumber: string;
  readonly billed: number;
  readonly cost: number;
  /** billed - cost; negative means the job lost money. */
  readonly margin: number;
}

/** A record the replay changed, for "show me the rows behind it". */
export interface ReplayChange {
  /** Table name, e.g. 'pay_applications', 'budget_lines'. */
  readonly entity: string;
  readonly id: string;
  /** Plain words: "P-2406-03 pay app", "Concrete budget line". */
  readonly label: string;
  /** The job the row belongs to (ReplayJob.id), so the card can group rows under each dropped job. */
  readonly projectId: string | null;
  readonly date: string | null;
  /** Signed effect on cash in dollars: money in removed is negative, money out removed is positive. */
  readonly amount: number | null;
  readonly effect: 'removed' | 'moved';
}

export interface CashTotals { readonly moneyIn: number; readonly moneyOut: number; readonly net: number }
export interface LowPoint { readonly month: string; readonly amount: number }

/**
 * What a replay reads, said on every result: "Based on 1,204 sales over 4 months". `since` is the first month with records
 * (YYYY-MM), so months before it read as "no records", not as quiet months.
 */
export interface ReplayBasis {
  readonly kind: 'jobs' | 'sales';
  readonly records: number;
  readonly months: number;
  readonly since: string | null;
  readonly text: string;
}

export interface ReplayData {
  readonly kind: 'replay';
  /** Absent only on cards kept before 2026-11-16. */
  readonly basis?: ReplayBasis;
  /** What the dropped rows are called on the card: jobs (default), items, days. */
  readonly noun?: { readonly one: string; readonly many: string };
  /** The range slider's label for guess rules: "Jobs you'd lose" (default), "Sales you'd lose". */
  readonly rangeLabel?: string;
  readonly rule: ReplayRule;
  /** "Your last 12 months without your 3 worst jobs" */
  readonly title: string;
  /** Oldest first, 12 months ending with the current month. */
  readonly months: readonly CashPoint[];
  readonly lowest: { readonly real: LowPoint; readonly replay: LowPoint };
  readonly totals: { readonly real: CashTotals; readonly replay: CashTotals };
  /** Worst first. */
  readonly dropped: readonly ReplayJob[];
  readonly changes: readonly ReplayChange[];
  /** What the numbers assume, in plain words, shown on the card (e.g. no payment dates in the records). */
  readonly assumptions: readonly string[];
  /** True when the rule only moves or removes rows (no guessed customer reaction). */
  readonly exact: boolean;
  /**
   * For rules that need a guess (raise_prices): the replay re-run at other guesses, so the card can show a slider and a range.
   * Sorted by `lose`; includes the rule's own guess. Absent for exact rules.
   */
  readonly range?: readonly RangePoint[];
}

/** The replay at one value of the guess. */
export interface RangePoint { readonly lose: number; readonly lowest: LowPoint; readonly net: number }

/** A rule the owner switched on with "Start doing this", and what the replay predicted when they did. */
export interface FollowedRule {
  readonly id: string;
  readonly rule: ReplayRule;
  readonly title: string;
  /** ISO time the owner approved it. */
  readonly startedAt: string;
  /** What the replay said the change would do, per month on average, in dollars (replay net - real net) / 12. */
  readonly predictedPerMonth: number;
  readonly status: 'following' | 'stopped';
}

/** One night's run of many replays: what held up. */
export interface VariantResult {
  readonly rule: ReplayRule;
  readonly title: string;
  /** replay lowest - real lowest, dollars. */
  readonly lowestGain: number;
  /** replay net - real net, dollars. */
  readonly netGain: number;
  /** Held up: better lowest point AND better net in BOTH halves of the 12 months, and the rule is exact. */
  readonly heldUp: boolean;
}
export interface NightRun { readonly ranAt: string; readonly tried: number; readonly results: readonly VariantResult[] }
