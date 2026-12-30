/**
 * The records behind each contractor answer's main figure. Every basis runs its OWN query (a second route, separate from the reader in
 * data.ts) and lists the rows the figure is made of; the figure itself is always taken from the answer's data, never from these rows, so
 * proof.ts can add the rows up again and say plainly if the two disagree. The SQL text here is exactly what is run (it is hashed), with the
 * business as $1 and everything else as numbered params. Selling businesses belong to proof-bases-shop.ts: this returns null for them.
 */
import type { AttentionItem, AnswerData, AskPlan, CrewData, JobCost } from './data';
import { overrun, significantOverrun } from './data';
import type { BasisContext, ProofBasis, ProofFigure, ProofGap, ProofRow } from './proof';
import type { Period } from './period';

type Ctx = BasisContext;
interface Raw { readonly id: string; readonly label: string | null; readonly date: string | null; readonly amount: number | string | null }

/** The kinds that only a business that sells has (Task C's basis). */
const SHOP_ONLY: ReadonlySet<string> = new Set(['top_items', 'orders', 'stock', 'work_orders', 'appointments', 'customer_prices', 'item_prices', 'item_costs']);

const run = <T>(ctx: Ctx, sql: string, params: readonly unknown[] = []): Promise<T[]> => ctx.store.query<T>(sql, [ctx.store.tenantId, ...params]);

const toRows = (entity: string, raw: readonly Raw[]): ProofRow[] =>
  raw.map((r) => ({ entity, id: r.id, label: r.label ?? '', date: r.date ?? null, amount: r.amount === null || r.amount === undefined ? null : Number(r.amount) }));

/** Records in scope that a needed field is blank on, counted separately; a gap is added only when there is one. */
async function gapOf(ctx: Ctx, sql: string, params: readonly unknown[], reason: (n: number) => string): Promise<ProofGap[]> {
  const [r] = await run<{ n: number | string }>(ctx, sql, params);
  const n = Number(r?.n ?? 0);
  return n > 0 ? [{ count: n, reason: reason(n) }] : [];
}
const s = (n: number): string => (n === 1 ? '' : 's');

/** Mirrors data.ts projectFilter: a job is p.id, a customer is p.client_id. `next` is the number the first param gets. */
function focusSql(focus: AskPlan['focus'], alias: string, next: number): { sql: string; params: unknown[] } {
  if (focus?.type === 'project') return { sql: ` AND ${alias}.id = $${next}`, params: [focus.id] };
  if (focus?.type === 'client') return { sql: ` AND ${alias}.client_id = $${next}`, params: [focus.id] };
  return { sql: '', params: [] };
}

const PAY_APP_LABEL = `CASE WHEN a.application_number IS NULL THEN 'Pay app' ELSE 'Pay app ' || a.application_number::text END || ' · ' || coalesce(p.name, 'No job')`;

// ---------------------------------------------------------------------------------------------------------------------
// Billing: the pay applications that went out in a month (sales, pulse).

async function billed(ctx: Ctx, queryId: string, label: string, value: number, period: Period, focus: AskPlan['focus']): Promise<ProofBasis> {
  const pf = focusSql(focus, 'p', 4);
  const params = [period.from, period.to, ...pf.params];
  const sql = `SELECT a.id::text AS id, ${PAY_APP_LABEL} AS label, a.period_end_date::text AS date, a.work_completed_amount::float8 AS amount
     FROM pay_applications a JOIN projects p ON p.id = a.project_id
     WHERE a.organization_id = $1 AND a.status <> 'draft' AND a.period_end_date BETWEEN $2 AND $3${pf.sql} ORDER BY a.period_end_date, a.id`;
  const rows = toRows('pay_applications', await run<Raw>(ctx, sql, params));
  const gaps = [
    ...await gapOf(ctx,
      `SELECT count(*)::int AS n FROM pay_applications a JOIN projects p ON p.id = a.project_id
       WHERE a.organization_id = $1 AND a.status <> 'draft' AND a.period_end_date IS NULL${focusSql(focus, 'p', 2).sql}`, pf.params,
      (n) => `${n} pay app${s(n)} ${n === 1 ? 'has' : 'have'} no period end date, so no month counts ${n === 1 ? 'it' : 'them'}.`),
    ...await gapOf(ctx,
      `SELECT count(*)::int AS n FROM pay_applications a JOIN projects p ON p.id = a.project_id
       WHERE a.organization_id = $1 AND a.status <> 'draft' AND a.period_end_date BETWEEN $2 AND $3 AND a.work_completed_amount IS NULL${pf.sql}`, params,
      (n) => `${n} pay app${s(n)} in this period ${n === 1 ? 'has' : 'have'} no amount of work completed, so ${n === 1 ? 'it adds' : 'they add'} nothing.`),
  ];
  return { queryId, sql, entities: ['pay_applications', 'projects'], figure: { label, value, unit: 'money' }, rows, gaps };
}

async function owed(ctx: Ctx, data: Extract<AnswerData, { kind: 'money_owed' }>): Promise<ProofBasis> {
  const pf = focusSql(ctx.plan.focus, 'p', 2);
  const sql = `SELECT a.id::text AS id, ${PAY_APP_LABEL} || coalesce(' · ' || c.name, '') AS label, a.period_end_date::text AS date, a.amount_due::float8 AS amount
     FROM pay_applications a LEFT JOIN projects p ON p.id = a.project_id LEFT JOIN clients c ON c.id = p.client_id
     WHERE a.organization_id = $1 AND a.status IN ('submitted','approved')${pf.sql} ORDER BY a.period_end_date, a.id`;
  const rows = toRows('pay_applications', await run<Raw>(ctx, sql, pf.params));
  const unpaid = `FROM pay_applications a LEFT JOIN projects p ON p.id = a.project_id WHERE a.organization_id = $1 AND a.status IN ('submitted','approved')${pf.sql}`;
  const gaps = [
    ...await gapOf(ctx, `SELECT count(*)::int AS n ${unpaid} AND a.amount_due IS NULL`, pf.params,
      (n) => `${n} unpaid pay app${s(n)} ${n === 1 ? 'has' : 'have'} no amount due, so ${n === 1 ? 'it adds' : 'they add'} nothing.`),
    ...await gapOf(ctx, `SELECT count(*)::int AS n ${unpaid} AND a.period_end_date IS NULL`, pf.params,
      (n) => `${n} unpaid pay app${s(n)} ${n === 1 ? 'has' : 'have'} no period end date, so ${n === 1 ? 'its' : 'their'} age is unknown.`),
  ];
  return { queryId: 'proof.money_owed', sql, entities: ['pay_applications', 'projects', 'clients'], figure: { label: 'Owed to you', value: data.total, unit: 'money' }, rows, gaps };
}

// ---------------------------------------------------------------------------------------------------------------------
// Jobs and their costs.

async function jobs(ctx: Ctx, data: Extract<AnswerData, { kind: 'jobs' }>): Promise<ProofBasis> {
  if (data.detail) {
    const id = data.detail.job.id;
    // The job's "spent" is the view's cost_to_date, which is the sum of its budget lines' actual cost (contract.isl, view ProjectFigures).
    const sql = `SELECT b.id::text AS id, b.cost_code || coalesce(' ' || b.description, '') AS label, null::text AS date, b.actual_cost::float8 AS amount
       FROM budget_lines b WHERE b.organization_id = $1 AND b.project_id = $2 AND b.actual_cost IS NOT NULL ORDER BY b.cost_code, b.id`;
    const rows = toRows('budget_lines', await run<Raw>(ctx, sql, [id]));
    const gaps = await gapOf(ctx, `SELECT count(*)::int AS n FROM budget_lines b WHERE b.organization_id = $1 AND b.project_id = $2 AND b.actual_cost IS NULL`, [id],
      (n) => `${n} budget line${s(n)} on this job ${n === 1 ? 'has' : 'have'} no amount spent filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
    return {
      queryId: 'proof.jobs.detail', sql, view: 'project_figures', entities: ['budget_lines', 'projects'], rows, gaps,
      figure: { label: `Spent on ${data.detail.job.name}`, value: data.detail.figures.cost, unit: 'money' },
    };
  }
  const pf = focusSql(ctx.plan.focus, 'p', 2);
  const sql = `SELECT p.id::text AS id, p.job_number || ' ' || p.name AS label, p.start_date::text AS date, null::float8 AS amount
     FROM projects p WHERE p.organization_id = $1 AND p.status = 'active'${pf.sql} ORDER BY p.job_number, p.id`;
  const rows = toRows('projects', await run<Raw>(ctx, sql, pf.params));
  return {
    queryId: 'proof.jobs.active', sql, entities: ['projects'], rows,
    figure: { label: 'Active jobs', value: data.jobs.filter((j) => j.status === 'active').length, unit: 'count' },
  };
}

const LINE_OVER = `greatest(coalesce(b.actual_cost, 0), coalesce(b.committed_cost, 0)) - coalesce(b.budget_amount, 0)`;

async function jobCosts(ctx: Ctx, data: Extract<AnswerData, { kind: 'job_costs' }>): Promise<ProofBasis> {
  // The worst job is picked exactly as say.ts picks it: the most money over budget across its lines that are over by enough to say.
  const worst = data.jobs
    .map((j) => ({ j, over: j.lines.filter(significantOverrun).reduce((t, l) => t + overrun(l), 0) }))
    .filter((x) => x.over > 0)
    .sort((a, b) => b.over - a.over)[0];
  const label = `b.cost_code || coalesce(' ' || b.description, '')`;
  if (worst) {
    const sql = `SELECT b.id::text AS id, ${label} AS label, null::text AS date, (${LINE_OVER})::float8 AS amount
       FROM budget_lines b WHERE b.organization_id = $1 AND b.project_id = $2 AND ${LINE_OVER} > greatest(2500, coalesce(b.budget_amount, 0) * 0.02) ORDER BY b.cost_code, b.id`;
    const rows = toRows('budget_lines', await run<Raw>(ctx, sql, [worst.j.id]));
    const gaps = await gapOf(ctx,
      `SELECT count(*)::int AS n FROM budget_lines b WHERE b.organization_id = $1 AND b.project_id = $2 AND b.actual_cost IS NULL AND b.committed_cost IS NULL`, [worst.j.id],
      (n) => `${n} budget line${s(n)} on ${worst.j.name} ${n === 1 ? 'has' : 'have'} nothing spent or bought out filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
    return { queryId: 'proof.job_costs.over', sql, entities: ['budget_lines', 'projects'], rows, gaps, figure: { label: `Over budget on ${worst.j.name}`, value: worst.over, unit: 'money' } };
  }
  const ids = data.jobs.map((j: JobCost) => j.id);
  const sql = `SELECT b.id::text AS id, ${label} AS label, null::text AS date, b.actual_cost::float8 AS amount
     FROM budget_lines b WHERE b.organization_id = $1 AND b.project_id::text = ANY($2::text[]) AND b.actual_cost IS NOT NULL ORDER BY b.cost_code, b.id`;
  const rows = toRows('budget_lines', await run<Raw>(ctx, sql, [ids]));
  const gaps = await gapOf(ctx, `SELECT count(*)::int AS n FROM budget_lines b WHERE b.organization_id = $1 AND b.project_id::text = ANY($2::text[]) AND b.actual_cost IS NULL`, [ids],
    (n) => `${n} budget line${s(n)} ${n === 1 ? 'has' : 'have'} no amount spent filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
  return {
    queryId: 'proof.job_costs.spent', sql, entities: ['budget_lines', 'projects'], rows, gaps,
    figure: { label: 'Spent across jobs', value: data.jobs.reduce((t, j) => t + j.cost, 0), unit: 'money' },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Bids, change orders.

async function bids(ctx: Ctx, data: Extract<AnswerData, { kind: 'bids' }>): Promise<ProofBasis> {
  const params: unknown[] = [];
  let where = '';
  if (data.period) { params.push(data.period.from, data.period.to); where += ' AND b.due_date BETWEEN $2 AND $3'; }
  if (ctx.plan.focus?.type === 'client') { params.push(ctx.plan.focus.id); where += ` AND b.client_id = $${params.length + 1}`; }
  const sql = `SELECT b.id::text AS id, b.title AS label, b.due_date::text AS date, coalesce(b.bid_amount, 0)::float8 AS amount
     FROM bids b WHERE b.organization_id = $1 AND b.status IN ('drafting','submitted')${where} ORDER BY b.due_date, b.id`;
  const rows = toRows('bids', await run<Raw>(ctx, sql, params));
  const gaps = await gapOf(ctx, `SELECT count(*)::int AS n FROM bids b WHERE b.organization_id = $1 AND b.status IN ('drafting','submitted')${where} AND b.bid_amount IS NULL`, params,
    (n) => `${n} open bid${s(n)} ${n === 1 ? 'has' : 'have'} no amount filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
  const value = data.stages.filter((g) => g.stage === 'drafting' || g.stage === 'submitted').reduce((t, g) => t + g.value, 0);
  return {
    queryId: 'proof.bids.open', sql, entities: ['bids', 'clients'], rows, gaps,
    figure: { label: data.period ? `Open bids ${data.period.label}` : 'In the pipeline', value, unit: 'money' },
  };
}

async function changeOrders(ctx: Ctx, data: Extract<AnswerData, { kind: 'change_orders' }>): Promise<ProofBasis> {
  const pf = focusSql(ctx.plan.focus, 'p', 2);
  const sql = `SELECT c.id::text AS id, c.title || ' · ' || p.name AS label, null::text AS date, coalesce(c.amount, 0)::float8 AS amount
     FROM change_orders c JOIN projects p ON p.id = c.project_id WHERE c.organization_id = $1 AND c.status = 'submitted'${pf.sql} ORDER BY c.title, c.id`;
  const rows = toRows('change_orders', await run<Raw>(ctx, sql, pf.params));
  const gaps = await gapOf(ctx,
    `SELECT count(*)::int AS n FROM change_orders c JOIN projects p ON p.id = c.project_id WHERE c.organization_id = $1 AND c.status = 'submitted' AND c.amount IS NULL${pf.sql}`, pf.params,
    (n) => `${n} change order${s(n)} waiting on approval ${n === 1 ? 'has' : 'have'} no amount filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
  const value = data.items.filter((i) => i.status === 'submitted').reduce((t, i) => t + i.amount, 0);
  return { queryId: 'proof.change_orders.pending', sql, entities: ['change_orders', 'projects'], rows, gaps, figure: { label: 'Waiting on approval', value, unit: 'money' } };
}

// ---------------------------------------------------------------------------------------------------------------------
// Crew, paperwork, subs, customers, safety, inspections.

async function crew(ctx: Ctx, data: CrewData): Promise<ProofBasis> {
  const focus = ctx.plan.focus;
  if (data.period) {
    const pf = focusSql(focus, 'p', 4);
    const params = [data.period.from, data.period.to, ...pf.params];
    const sql = `SELECT e.id::text AS id, e.worker_name || ' · ' || p.name AS label, e.period_end_date::text AS date, e.gross_pay::float8 AS amount
       FROM payroll_entries e JOIN projects p ON p.id = e.project_id
       WHERE e.organization_id = $1 AND e.period_end_date BETWEEN $2 AND $3${pf.sql} ORDER BY e.period_end_date, e.worker_name, e.id`;
    const rows = toRows('payroll_entries', await run<Raw>(ctx, sql, params));
    const gaps = await gapOf(ctx,
      `SELECT count(*)::int AS n FROM payroll_entries e JOIN projects p ON p.id = e.project_id
       WHERE e.organization_id = $1 AND e.period_end_date BETWEEN $2 AND $3${pf.sql} AND e.gross_pay IS NULL`, params,
      (n) => `${n} payroll entr${n === 1 ? 'y has' : 'ies have'} no gross pay filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
    return {
      queryId: 'proof.crew.payroll', sql, entities: ['payroll_entries', 'projects'], rows, gaps,
      figure: { label: `Payroll ${data.period.label}`, value: data.weeks.reduce((t, w) => t + w.gross, 0), unit: 'money' },
    };
  }
  const last = data.days[data.days.length - 1];
  if (!last) {
    const empty: ProofFigure = { label: 'People on site', value: 0, unit: 'quantity' };
    return { queryId: 'proof.crew.on_site', sql: null, entities: ['daily_logs', 'projects'], figure: empty, rows: [], missing: 'No daily logs yet.' };
  }
  const pf = focusSql(focus, 'p', 3);
  const sql = `SELECT d.id::text AS id, p.name AS label, d.log_date::text AS date, d.crew_count::float8 AS amount
     FROM daily_logs d JOIN projects p ON p.id = d.project_id WHERE d.organization_id = $1 AND d.log_date = $2${pf.sql} ORDER BY p.name, d.id`;
  const rows = toRows('daily_logs', await run<Raw>(ctx, sql, [last.date, ...pf.params]));
  return { queryId: 'proof.crew.on_site', sql, entities: ['daily_logs', 'projects'], rows, figure: { label: `People on site ${last.date}`, value: last.total, unit: 'quantity' } };
}

async function paperwork(ctx: Ctx, data: Extract<AnswerData, { kind: 'paperwork' }>): Promise<ProofBasis> {
  const pf = focusSql(ctx.plan.focus, 'p', 2);
  const sql = `SELECT r.id::text AS id, r.subject || ' · ' || p.name AS label, r.due_date::text AS date, null::float8 AS amount
     FROM rfis r JOIN projects p ON p.id = r.project_id WHERE r.organization_id = $1 AND r.status = 'open'${pf.sql} ORDER BY r.due_date, r.id`;
  const rows = toRows('rfis', await run<Raw>(ctx, sql, pf.params));
  return { queryId: 'proof.paperwork.rfis', sql, entities: ['rfis', 'projects'], rows, figure: { label: 'Open RFIs', value: data.rfis.length, unit: 'count' } };
}

async function subs(ctx: Ctx, data: Extract<AnswerData, { kind: 'subs' }>): Promise<ProofBasis> {
  const focus = ctx.plan.focus;
  const only = focus && focus.type !== 'client';
  const where = focus?.type === 'sub' ? ' AND s.id = $2' : focus?.type === 'project' ? ' AND EXISTS (SELECT 1 FROM subcontracts x WHERE x.subcontractor_id = s.id AND x.project_id = $2)' : '';
  const sql = `SELECT s.id::text AS id, s.company_name || coalesce(' · ' || nullif(s.trade, ''), '') AS label, s.insurance_expiry_date::text AS date, null::float8 AS amount
     FROM subcontractors s WHERE s.organization_id = $1${where} ORDER BY s.company_name, s.id`;
  const rows = toRows('subcontractors', await run<Raw>(ctx, sql, only ? [focus.id] : []));
  return { queryId: 'proof.subs', sql, entities: ['subcontractors', 'subcontracts'], rows, figure: { label: 'Subcontractors', value: data.subs.length, unit: 'count' } };
}

async function customers(ctx: Ctx, data: Extract<AnswerData, { kind: 'customers' }>): Promise<ProofBasis> {
  const top = data.clients[0];
  if (!top) {
    return { queryId: 'proof.customers.billing', sql: null, entities: ['projects', 'clients'], figure: { label: 'Contracts', value: 0, unit: 'money' }, rows: [], missing: 'No clients yet.' };
  }
  const sql = `SELECT p.id::text AS id, p.job_number || ' ' || p.name AS label, p.start_date::text AS date, p.contract_value::float8 AS amount
     FROM projects p WHERE p.organization_id = $1 AND p.client_id = $2 AND p.contract_value IS NOT NULL ORDER BY p.job_number, p.id`;
  const rows = toRows('projects', await run<Raw>(ctx, sql, [top.id]));
  const gaps = await gapOf(ctx, `SELECT count(*)::int AS n FROM projects p WHERE p.organization_id = $1 AND p.client_id = $2 AND p.contract_value IS NULL`, [top.id],
    (n) => `${n} job${s(n)} for ${top.name} ${n === 1 ? 'has' : 'have'} no contract value filled in, so ${n === 1 ? 'it adds' : 'they add'} nothing.`);
  return { queryId: 'proof.customers.billing', sql, entities: ['projects', 'clients'], rows, gaps, figure: { label: `Contracts with ${top.name}`, value: top.value, unit: 'money' } };
}

async function safety(ctx: Ctx, data: Extract<AnswerData, { kind: 'safety' }>): Promise<ProofBasis> {
  const params: unknown[] = [];
  let where = '';
  if (ctx.plan.period) { params.push(ctx.plan.period.from, ctx.plan.period.to); where += ' AND s.incident_date BETWEEN $2 AND $3'; }
  const pf = focusSql(ctx.plan.focus, 'p', params.length + 2);
  const sql = `SELECT s.id::text AS id, s.title || ' · ' || p.name AS label, s.incident_date::text AS date, null::float8 AS amount
     FROM safety_incidents s JOIN projects p ON p.id = s.project_id WHERE s.organization_id = $1 AND s.status <> 'closed'${where}${pf.sql} ORDER BY s.incident_date, s.id`;
  const rows = toRows('safety_incidents', await run<Raw>(ctx, sql, [...params, ...pf.params]));
  return {
    queryId: 'proof.safety.open', sql, entities: ['safety_incidents', 'projects'], rows,
    figure: { label: 'Open incidents', value: data.incidents.filter((i) => i.status !== 'closed').length, unit: 'count' },
  };
}

const addDay = (day: string, n: number): string => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
};

async function inspections(ctx: Ctx, data: Extract<AnswerData, { kind: 'inspections' }>): Promise<ProofBasis> {
  const from = ctx.plan.period?.from ?? addDay(ctx.today, -21);
  const to = ctx.plan.period?.to ?? addDay(ctx.today, 21);
  const pf = focusSql(ctx.plan.focus, 'p', 4);
  const sql = `SELECT i.id::text AS id, i.type || ' · ' || p.name AS label, i.inspection_date::text AS date, null::float8 AS amount
     FROM inspections i JOIN projects p ON p.id = i.project_id
     WHERE i.organization_id = $1 AND i.status = 'scheduled' AND i.inspection_date BETWEEN $2 AND $3${pf.sql} ORDER BY i.inspection_date, i.id`;
  const rows = toRows('inspections', await run<Raw>(ctx, sql, [from, to, ...pf.params]));
  return {
    queryId: 'proof.inspections.coming', sql, entities: ['inspections', 'projects'], rows,
    figure: { label: 'Inspections coming up', value: data.items.filter((i) => i.status === 'scheduled').length, unit: 'count' },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Answers whose rows are the answer's own items (no query of their own): the needs-attention list and the week board.

const ATTENTION_ENTITY: ReadonlyArray<readonly [string, string]> = [
  ['ins-', 'subcontractors'], ['fail-', 'inspections'], ['saf-', 'safety_incidents'], ['owe-', 'pay_applications'], ['bud-', 'budget_lines'],
  ['rfi-', 'rfis'], ['sub-', 'submittals'], ['bid-', 'bids'], ['pun-', 'punch_items'],
];

function attentionRow(item: AttentionItem): ProofRow {
  const hit = ATTENTION_ENTITY.find(([prefix]) => item.id.startsWith(prefix));
  // The one grouped item ("cos") counts change orders as a whole, so it keeps its own id.
  return { entity: hit ? hit[1] : 'change_orders', id: hit ? item.id.slice(hit[0].length) : item.id, label: item.title, date: null, amount: null };
}

function attention(data: Extract<AnswerData, { kind: 'attention' }>): ProofBasis {
  return {
    queryId: 'proof.attention', sql: null, entities: [...new Set([...ATTENTION_ENTITY.map(([, e]) => e), 'change_orders', 'projects'])],
    figure: { label: 'Things that need you', value: data.items.length, unit: 'count' }, rows: data.items.map(attentionRow),
  };
}

const WEEK_ENTITY: ReadonlyArray<readonly [string, string]> = [
  ['ts-', 'schedule_tasks'], ['tf-', 'schedule_tasks'], ['i-', 'inspections'], ['b-', 'bids'], ['r-', 'rfis'], ['s-', 'submittals'], ['k-', 'punch_items'], ['n-', 'subcontractors'],
];

function week(data: Extract<AnswerData, { kind: 'week' }>): ProofBasis {
  const rows: ProofRow[] = data.days.flatMap((d) => d.items).map((item) => {
    const hit = WEEK_ENTITY.find(([prefix]) => item.id.startsWith(prefix));
    return { entity: hit ? hit[1] : 'schedule_tasks', id: hit ? item.id.slice(hit[0].length) : item.id, label: item.title, date: item.date, amount: null };
  });
  return {
    queryId: 'proof.week', sql: null, entities: [...new Set(WEEK_ENTITY.map(([, e]) => e)), 'projects'],
    figure: { label: `Things on the board ${data.period.label}`, value: data.total, unit: 'count' }, rows,
  };
}

// ---------------------------------------------------------------------------------------------------------------------

/** The basis for a contractor answer, or null when the answer belongs to the selling side (proof-bases-shop.ts). Never run for an empty answer's sake. */
export async function billingBasis(ctx: BasisContext): Promise<ProofBasis | null> {
  const { data } = ctx;
  if (SHOP_ONLY.has(data.kind)) return null;
  if ((data.kind === 'sales' || data.kind === 'pulse' || data.kind === 'customers') && data.basis === 'sales') return null;
  switch (data.kind) {
    case 'sales': return billed(ctx, 'proof.sales.billing', `Billed ${data.period.label}`, data.billed, data.period, ctx.plan.focus);
    case 'pulse': return billed(ctx, 'proof.pulse.billing', `Billing ${data.period.label}`, data.billed, data.period, undefined);
    case 'money_owed': return owed(ctx, data);
    case 'jobs': return jobs(ctx, data);
    case 'job_costs': return jobCosts(ctx, data);
    case 'bids': return bids(ctx, data);
    case 'attention': return attention(data);
    case 'change_orders': return changeOrders(ctx, data);
    case 'crew': return crew(ctx, data);
    case 'paperwork': return paperwork(ctx, data);
    case 'subs': return subs(ctx, data);
    case 'customers': return customers(ctx, data);
    case 'safety': return safety(ctx, data);
    case 'inspections': return inspections(ctx, data);
    case 'week': return week(data);
    default: return null;
  }
}
