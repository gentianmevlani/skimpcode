/**
 * Plumbline's business records, read from the business's own store (owner, 2026-11-11, prompts 9 and 17: "Business
 * meaning stays in domain services ... using existing authoritative records and rules"). Customers are `clients`, jobs are
 * `projects`, the day's work is the schedule tasks running that day and the inspections booked on it, labor is the
 * crew's payroll hours on the job, and money owed is the pay applications sent and not yet paid (the same rule the
 * "money owed" answer uses: submitted or approved). Nothing here writes. Dates are YYYY-MM-DD civil dates; money from the
 * store is dollars and is turned into cents only where an invoice needs it.
 *
 * What the records do not hold is said, not guessed: there is no billable labor rate (payroll rates are wages, a cost)
 * and no record of which materials went to which job.
 */
import type { LocalStore } from '../data/local-store';

export type Store = Pick<LocalStore, 'query' | 'tenantId'>;

export interface CustomerRef { readonly id: string; readonly name: string; readonly contact: string | null; readonly phone: string | null; readonly email: string | null }

export interface JobRef {
  readonly id: string;
  readonly number: string;
  readonly name: string;
  readonly status: string;
  readonly address: string | null;
  readonly currency: string;
  readonly customer: CustomerRef | null;
}

export interface DayWork {
  readonly tasks: readonly { readonly name: string; readonly percent: number; readonly from: string; readonly to: string }[];
  readonly inspections: readonly { readonly type: string; readonly inspector: string | null; readonly status: string }[];
  /** People on site that day from the daily log, or null when no log was written. */
  readonly crew: number | null;
}

export interface TodayJob extends JobRef { readonly today: DayWork }

export interface JobDetail extends JobRef {
  readonly contract: number | null;
  readonly start: string | null;
  readonly finish: string | null;
  readonly today: DayWork;
  /** Every schedule task on the job, by start date. */
  readonly tasks: readonly { readonly name: string; readonly percent: number; readonly from: string; readonly to: string }[];
  readonly nextInspections: readonly { readonly type: string; readonly date: string; readonly status: string }[];
  /** The crew's hours and wages on this job from payroll: what the labor cost, not what it is billed at. */
  readonly labor: { readonly hours: number; readonly cost: number };
  /** Pay applications sent and not yet paid on this job. */
  readonly owed: readonly PayAppOwed[];
}

export interface PayAppOwed {
  readonly id: string;
  readonly number: string;
  readonly jobId: string;
  readonly job: string;
  readonly customerId: string | null;
  readonly customer: string;
  /** Dollars. */
  readonly amount: number;
  /** Days since the period it bills ended. */
  readonly age: number;
  readonly status: string;
}

export interface CustomerDetail extends CustomerRef {
  readonly jobs: readonly { readonly id: string; readonly number: string; readonly name: string; readonly status: string }[];
  readonly owed: readonly PayAppOwed[];
}

export interface Directory {
  readonly jobs: readonly { readonly id: string; readonly number: string; readonly name: string; readonly customerId: string | null }[];
  readonly customers: readonly { readonly id: string; readonly name: string }[];
}

const n = (v: unknown): number => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const rows = <T>(store: Store, sql: string, params: unknown[] = []): Promise<T[]> => store.query<T>(sql, [store.tenantId, ...params]);
export const isUuid = (v: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

interface JobRow { id: string; number: string; name: string; status: string; address: string | null; currency: string | null; client_id: string | null; client: string | null; contact: string | null; phone: string | null; email: string | null }
const JOB_COLUMNS = `p.id::text AS id, p.job_number AS number, p.name, p.status, p.site_address AS address, p.currency,
  c.id::text AS client_id, c.name AS client, c.contact_name AS contact, c.phone_number AS phone, c.email_address AS email`;
const jobRef = (r: JobRow): JobRef => ({
  id: r.id, number: r.number, name: r.name, status: r.status, address: s(r.address), currency: s(r.currency) ?? 'USD',
  customer: r.client_id ? { id: r.client_id, name: r.client ?? '', contact: s(r.contact), phone: s(r.phone), email: s(r.email) } : null,
});

async function dayWork(store: Store, day: string, jobIds?: readonly string[]): Promise<Map<string, DayWork>> {
  const only = jobIds ? ' AND project_id = ANY($3::uuid[])' : '';
  const extra = jobIds ? [day, jobIds] : [day];
  const [tasks, inspections, logs] = await Promise.all([
    rows<{ project_id: string; name: string; percent: number; from: string; to: string }>(store,
      `SELECT project_id::text, name, coalesce(percent_complete, 0)::float8 AS percent, start_date::text AS "from", finish_date::text AS "to"
       FROM schedule_tasks WHERE organization_id = $1 AND start_date <= $2::date AND finish_date >= $2::date AND coalesce(percent_complete, 0) < 100${only}
       ORDER BY start_date, name`, extra),
    rows<{ project_id: string; type: string; inspector: string | null; status: string }>(store,
      `SELECT project_id::text, type, inspector_name AS inspector, status FROM inspections
       WHERE organization_id = $1 AND inspection_date = $2::date${only} ORDER BY type`, extra),
    rows<{ project_id: string; crew: number }>(store,
      `SELECT project_id::text, crew_count AS crew FROM daily_logs WHERE organization_id = $1 AND log_date = $2::date${only}`, extra),
  ]);
  const out = new Map<string, { tasks: DayWork['tasks'][number][]; inspections: DayWork['inspections'][number][]; crew: number | null }>();
  const at = (id: string) => { let w = out.get(id); if (!w) { w = { tasks: [], inspections: [], crew: null }; out.set(id, w); } return w; };
  for (const t of tasks) at(t.project_id).tasks.push({ name: t.name, percent: n(t.percent), from: t.from, to: t.to });
  for (const i of inspections) at(i.project_id).inspections.push({ type: i.type, inspector: s(i.inspector), status: i.status });
  for (const l of logs) at(l.project_id).crew = n(l.crew);
  return out;
}

/** The jobs with work on a day: a schedule task running, or an inspection booked. Closed-out and finished jobs too, when they have either. */
export async function jobsOn(store: Store, day: string): Promise<TodayJob[]> {
  const work = await dayWork(store, day);
  const ids = [...work.entries()].filter(([, w]) => w.tasks.length || w.inspections.length).map(([id]) => id);
  if (!ids.length) return [];
  const jobs = await rows<JobRow>(store,
    `SELECT ${JOB_COLUMNS} FROM projects p LEFT JOIN clients c ON c.id = p.client_id
     WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[]) ORDER BY p.job_number`, [ids]);
  return jobs.map((r) => ({ ...jobRef(r), today: work.get(r.id)! }));
}

export async function jobDetail(store: Store, id: string, day: string): Promise<JobDetail | null> {
  if (!isUuid(id)) return null;
  const [job] = await rows<JobRow & { contract: number | null; start: string | null; finish: string | null }>(store,
    `SELECT ${JOB_COLUMNS}, p.contract_value::float8 AS contract, p.start_date::text AS start, p.finish_date::text AS finish
     FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.organization_id = $1 AND p.id = $2::uuid`, [id]);
  if (!job) return null;
  const [work, tasks, inspections, labor, owed] = await Promise.all([
    dayWork(store, day, [id]),
    rows<{ name: string; percent: number; from: string; to: string }>(store,
      `SELECT name, coalesce(percent_complete, 0)::float8 AS percent, start_date::text AS "from", finish_date::text AS "to"
       FROM schedule_tasks WHERE organization_id = $1 AND project_id = $2::uuid ORDER BY start_date, name`, [id]),
    rows<{ type: string; date: string; status: string }>(store,
      `SELECT type, inspection_date::text AS date, status FROM inspections
       WHERE organization_id = $1 AND project_id = $2::uuid AND inspection_date >= $3::date ORDER BY inspection_date LIMIT 5`, [id, day]),
    rows<{ hours: number; cost: number }>(store,
      `SELECT coalesce(sum(hours), 0)::float8 AS hours, coalesce(sum(gross_pay), 0)::float8 AS cost FROM payroll_entries
       WHERE organization_id = $1 AND project_id = $2::uuid`, [id]),
    payAppsOwed(store, day, { jobId: id }),
  ]);
  return {
    ...jobRef(job), contract: job.contract === null ? null : n(job.contract), start: job.start, finish: job.finish,
    today: work.get(id) ?? { tasks: [], inspections: [], crew: null }, tasks, nextInspections: inspections,
    labor: { hours: n(labor[0]?.hours), cost: n(labor[0]?.cost) }, owed,
  };
}

/** Pay applications sent and not yet paid (submitted or approved), oldest first. */
export async function payAppsOwed(store: Store, day: string, only: { jobId?: string; customerId?: string } = {}): Promise<PayAppOwed[]> {
  const filter = only.jobId ? ' AND p.id = $3::uuid' : only.customerId ? ' AND p.client_id = $3::uuid' : '';
  const extra = only.jobId ? [day, only.jobId] : only.customerId ? [day, only.customerId] : [day];
  const list = await rows<{ id: string; number: string; job_id: string; job: string; customer_id: string | null; customer: string | null; amount: number; age: number; status: string }>(store,
    `SELECT a.id::text, coalesce(a.application_number, '') AS number, p.id::text AS job_id, p.name AS job, c.id::text AS customer_id,
            c.name AS customer, coalesce(a.amount_due, 0)::float8 AS amount, ($2::date - a.period_end_date)::int AS age, a.status
     FROM pay_applications a JOIN projects p ON p.id = a.project_id LEFT JOIN clients c ON c.id = p.client_id
     WHERE a.organization_id = $1 AND a.status IN ('submitted', 'approved')${filter} ORDER BY age DESC, amount DESC`, extra);
  return list.map((r) => ({ id: r.id, number: r.number, jobId: r.job_id, job: r.job, customerId: r.customer_id, customer: r.customer ?? '', amount: n(r.amount), age: Math.max(0, n(r.age)), status: r.status }));
}

export async function customerDetail(store: Store, id: string, day: string): Promise<CustomerDetail | null> {
  if (!isUuid(id)) return null;
  const [c] = await rows<{ id: string; name: string; contact: string | null; phone: string | null; email: string | null }>(store,
    `SELECT id::text, name, contact_name AS contact, phone_number AS phone, email_address AS email FROM clients WHERE organization_id = $1 AND id = $2::uuid`, [id]);
  if (!c) return null;
  const [jobs, owed] = await Promise.all([
    rows<{ id: string; number: string; name: string; status: string }>(store,
      `SELECT id::text, job_number AS number, name, status FROM projects WHERE organization_id = $1 AND client_id = $2::uuid ORDER BY job_number`, [id]),
    payAppsOwed(store, day, { customerId: id }),
  ]);
  return { id: c.id, name: c.name, contact: s(c.contact), phone: s(c.phone), email: s(c.email), jobs, owed };
}

/** Every job and customer by name, so the owner can name one ("the Riverside job", "Harbor Lofts"). */
export async function readDirectory(store: Store): Promise<Directory> {
  const [jobs, customers] = await Promise.all([
    rows<{ id: string; number: string; name: string; customer_id: string | null }>(store,
      `SELECT id::text, job_number AS number, name, client_id::text AS customer_id FROM projects WHERE organization_id = $1 ORDER BY job_number`),
    rows<{ id: string; name: string }>(store, `SELECT id::text, name FROM clients WHERE organization_id = $1 ORDER BY name`),
  ]);
  return { jobs: jobs.map((j) => ({ id: j.id, number: j.number, name: j.name, customerId: j.customer_id })), customers };
}

const STOP = new Set(['the', 'job', 'jobs', 'project', 'site', 'and', 'for', 'of', 'office', 'llc', 'inc', 'co', 'group', 'city', 'county', 'partners', 'building', 'new', 'phase']);
/** The words of a name worth matching on ("Riverside Medical Office" → riverside, medical). */
const keyWords = (name: string): string[] => name.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w));

/** The job the words name: by job number, or by the first distinctive word of its name. One match only. */
export function findJob(dir: Directory, said: string): Directory['jobs'][number] | null {
  const text = ` ${said.toLowerCase()} `;
  const byNumber = dir.jobs.filter((j) => j.number && text.includes(j.number.toLowerCase()));
  if (byNumber.length === 1) return byNumber[0]!;
  const hits = dir.jobs.filter((j) => { const w = keyWords(j.name)[0]; return w ? new RegExp(`\\b${w}\\b`).test(text) : false; });
  return hits.length === 1 ? hits[0]! : null;
}

export function findCustomer(dir: Directory, said: string): Directory['customers'][number] | null {
  const text = said.toLowerCase();
  const exact = dir.customers.filter((c) => text.includes(c.name.toLowerCase()));
  if (exact.length === 1) return exact[0]!;
  const hits = dir.customers.filter((c) => { const w = keyWords(c.name)[0]; return w ? new RegExp(`\\b${w}\\b`).test(text) : false; });
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * What is on the calendar between two days (owner, 2026-11-11: "make one of the widgets turn to a calendar that has the
 * events on it"): every inspection booked (an appointment, with its inspector and the job's site and customer), the day
 * each schedule task starts and the day it is due to finish, and bids due. Only what the records hold: no times are made
 * up, so an inspection is on its day, not at an hour.
 */
export interface CalendarEvent {
  readonly id: string;
  readonly date: string;
  readonly kind: 'inspection' | 'start' | 'finish' | 'bid' | 'invoice';
  readonly title: string;
  readonly status: string;
  readonly job: JobRef | null;
  /** An inspection's inspector, when the record names one. */
  readonly inspector: string | null;
  /** One more line for the detail: an invoice's amount and customer. */
  readonly note?: string | null;
}

export async function calendarEvents(store: Store, from: string, to: string): Promise<CalendarEvent[]> {
  const [inspections, tasks, bids] = await Promise.all([
    rows<{ id: string; date: string; type: string; inspector: string | null; status: string; project_id: string }>(store,
      `SELECT id::text, inspection_date::text AS date, type, inspector_name AS inspector, status, project_id::text
       FROM inspections WHERE organization_id = $1 AND inspection_date BETWEEN $2::date AND $3::date ORDER BY inspection_date, type`, [from, to]),
    rows<{ id: string; name: string; from: string; to: string; percent: number; project_id: string }>(store,
      `SELECT id::text, name, start_date::text AS "from", finish_date::text AS "to", coalesce(percent_complete, 0)::float8 AS percent, project_id::text
       FROM schedule_tasks WHERE organization_id = $1 AND (start_date BETWEEN $2::date AND $3::date OR finish_date BETWEEN $2::date AND $3::date)
       ORDER BY start_date, name`, [from, to]),
    rows<{ id: string; date: string; title: string; status: string }>(store,
      `SELECT id::text, due_date::text AS date, title, status FROM bids
       WHERE organization_id = $1 AND due_date BETWEEN $2::date AND $3::date AND status IN ('drafting', 'submitted') ORDER BY due_date`, [from, to]),
  ]);
  const ids = [...new Set([...inspections, ...tasks].map((r) => r.project_id))];
  const jobs = ids.length ? await rows<JobRow>(store,
    `SELECT ${JOB_COLUMNS} FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.organization_id = $1 AND p.id = ANY($2::uuid[])`, [ids]) : [];
  const jobOf = new Map(jobs.map((r) => [r.id, jobRef(r)]));
  const inRange = (d: string) => d >= from && d <= to;
  const out: CalendarEvent[] = [
    ...inspections.map((i) => ({ id: `i-${i.id}`, date: i.date, kind: 'inspection' as const, title: i.type, status: i.status, job: jobOf.get(i.project_id) ?? null, inspector: s(i.inspector) })),
    ...tasks.filter((t) => inRange(t.from)).map((t) => ({ id: `ts-${t.id}`, date: t.from, kind: 'start' as const, title: `Starts: ${t.name}`, status: 'scheduled', job: jobOf.get(t.project_id) ?? null, inspector: null })),
    ...tasks.filter((t) => inRange(t.to)).map((t) => ({ id: `tf-${t.id}`, date: t.to, kind: 'finish' as const, title: `Due to finish: ${t.name}`, status: n(t.percent) >= 100 ? 'done' : 'scheduled', job: jobOf.get(t.project_id) ?? null, inspector: null })),
    ...bids.map((b) => ({ id: `b-${b.id}`, date: b.date, kind: 'bid' as const, title: `Bid due: ${b.title}`, status: b.status, job: null, inspector: null })),
  ];
  const order = ['inspection', 'invoice', 'bid', 'finish', 'start'];
  return out.sort((a, b) => a.date.localeCompare(b.date) || order.indexOf(a.kind) - order.indexOf(b.kind) || a.title.localeCompare(b.title));
}

/** The next appointment from a day on: the first inspection still booked (not passed or failed), that day or later. */
export function nextAppointment(events: readonly CalendarEvent[], day: string): CalendarEvent | null {
  return events.find((e) => e.kind === 'inspection' && e.date >= day && e.status === 'scheduled') ?? null;
}

/** A bid still out (drafting or submitted): a prospect on the lead list, with the customer it is for. */
export interface OpenBid { readonly id: string; readonly title: string; readonly due: string; readonly status: string; readonly amount: number; readonly client: string | null; readonly contact: string | null; readonly phone: string | null; readonly email: string | null }

export async function openBids(store: Store): Promise<OpenBid[]> {
  const list = await rows<{ id: string; title: string; due: string; status: string; amount: number; client: string | null; contact: string | null; phone: string | null; email: string | null }>(store,
    `SELECT b.id::text, b.title, b.due_date::text AS due, b.status, coalesce(b.bid_amount, 0)::float8 AS amount, c.name AS client, c.contact_name AS contact,
       c.phone_number AS phone, c.email_address AS email
     FROM bids b LEFT JOIN clients c ON c.id = b.client_id WHERE b.organization_id = $1 AND b.status IN ('drafting', 'submitted') ORDER BY b.due_date`);
  return list.map((b) => ({ ...b, amount: n(b.amount), client: s(b.client), contact: s(b.contact), phone: s(b.phone), email: s(b.email) }));
}
