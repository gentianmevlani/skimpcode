/**
 * Plumbline as one workflow through the same runtime (owner, 2026-11-11, prompts 9 and 17): "Show me today's jobs" → the
 * day's jobs with their date and business context; select one → the job with its customer and work; "Prepare an invoice
 * for this job" (invoices.ts) → the job and customer carried into the invoice; "Show me who still owes us money" → what is
 * owed from actual invoice and payment states; from an outstanding invoice back to its customer and job. Links between
 * these cards and the owner's words reach the same records through the same actions: a click calls `follow`, which runs
 * the action Morf's words run and asks the desktop to place the card.
 *
 * The records are read by src/plumbline/records.ts from the business open on the desktop (src/plumbline/source.ts); the
 * DEMO business is the sample, shown without a label (owner, 2026-11-11). These cards only show records: changing a job or a customer is
 * done where the records are kept, and Morf says so.
 */
import { balance, invoiceIdOf, invoiceWidgetId, money, newId, ymd, type Invoice } from '../invoices/model';
import { calendarEvents, openBids, customerDetail, findCustomer, findJob, isUuid, jobDetail, jobsOn, nextAppointment, payAppsOwed, type CalendarEvent, type CustomerDetail, type OpenBid, type JobDetail, type TodayJob } from '../plumbline/records';
import { business, clock, directory, ledger, onBusinessChange, scope, selectedJob } from '../plumbline/source';
import { allInvoices, invoiceSession } from './invoices';
import { createStore, fields, noInput, register, type ActionResult, type HearContext, type Heard, type Operation, type Question, type Validated, type WidgetCapability } from './registry';
import { invoke } from './runtime';

export const JOBS_CARD = 'jobs:today';
/** How many are on site today, across the jobs (owner, 2026-11-11: cards with more visuals, from the flip disks). */
export const CREW_CARD = 'crew:today';
export const RECEIVABLES_CARD = 'receivables:all';
/** The business's calendar: five weeks of inspections, starts, finishes and bids (owner, 2026-11-11). */
export const CALENDAR_CARD = 'calendar:business';
/** The lead list: people the owner means to win as customers (owner, 2026-11-11). */
export const LEADS_CARD = 'leads:all';
const JOB = 'job:';
const CUSTOMER = 'customer:';
export const jobWidgetId = (id: string) => `${JOB}${id}`;
export const customerWidgetId = (id: string) => `${CUSTOMER}${id}`;
export const jobIdOf = (widgetId: string): string | null => (widgetId.startsWith(JOB) && isUuid(widgetId.slice(JOB.length)) ? widgetId.slice(JOB.length) : null);
export const customerIdOf = (widgetId: string): string | null => (widgetId.startsWith(CUSTOMER) && isUuid(widgetId.slice(CUSTOMER.length)) ? widgetId.slice(CUSTOMER.length) : null);
export const isPlumblineCard = (widgetId: string): boolean => widgetId === JOBS_CARD || widgetId === RECEIVABLES_CARD || widgetId === CALENDAR_CARD || widgetId === LEADS_CARD || jobIdOf(widgetId) !== null || customerIdOf(widgetId) !== null;

const SIZES = { leads: { w: 520, h: 520 }, calendar: { w: 880, h: 660 }, crew: { w: 520, h: 470 }, jobs: { w: 500, h: 580 }, job: { w: 480, h: 620 }, customer: { w: 460, h: 540 }, receivables: { w: 540, h: 580 } } as const;

// ── What the cards show ─────────────────────────────────────────────────────────────────────────────────────────────

export interface Receivable {
  /** An invoice made in Morf, or a pay application from the business's records. */
  readonly kind: 'invoice' | 'pay-app';
  readonly id: string;
  readonly number: string;
  readonly customerId: string | null;
  readonly customer: string;
  readonly jobId: string | null;
  readonly job: string | null;
  /** Cents still owed. */
  readonly amount: number;
  /** Days since it was issued (an invoice) or since the period it bills ended (a pay application). */
  readonly age: number;
  readonly status: string;
  readonly currency: string;
}
export interface Receivables {
  readonly day: string;
  readonly total: number;
  readonly customers: readonly { readonly customerId: string | null; readonly customer: string; readonly total: number; readonly items: readonly Receivable[] }[];
  /** The business's records were read (its pay applications counted). False: only invoices made in Morf are counted. */
  readonly recordsRead: boolean;
}

/**
 * The calendar card's state: the five weeks it shows, what is on them, and the event open in its detail (picked by the
 * owner's click, or by Morf when asked for the next appointment: then the card shows him pressing it first).
 */
export interface CalendarState {
  readonly day: string;
  readonly from: string;
  readonly to: string;
  readonly events: readonly CalendarEvent[];
  readonly selected: string | null;
  readonly by: 'morf' | 'hand' | null;
  /** Bumped on every pick, so picking the same event again still opens it. */
  readonly pick: number;
}
export const calendarState = createStore<CalendarState | null>(null);

export const todaysJobs = createStore<{ day: string; jobs: readonly TodayJob[] } | null>(null);
/** The crew on site on a day, job by job; read for the crew card. */
export const crewToday = createStore<{ day: string; jobs: readonly TodayJob[] } | null>(null);
export const jobCards = createStore<Readonly<Record<string, JobDetail>>>({});
export const customerCards = createStore<Readonly<Record<string, CustomerDetail>>>({});
export const receivables = createStore<Receivables | null>(null);
onBusinessChange(() => { todaysJobs.set(null); jobCards.set({}); customerCards.set({}); receivables.set(null); });

/** A card the desktop should put down because the owner followed a link on another card. */
export const placeRequests = createStore<{ readonly widgetId: string; readonly size: { w: number; h: number }; readonly seq: number } | null>(null);
let seq = 0;

const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00`) - Date.parse(`${from}T00:00:00`)) / 86_400_000);
const shortDay = (day: string) => { const [y, mo, d] = day.split('-').map(Number); return new Date(y!, mo! - 1, d!).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); };
/** "today", or "on Tue, Nov 10" for another day. */
const onDay = (day: string) => (day === ymd(clock.now()) ? 'today' : `on ${shortDay(day)}`);
/** Morf's one short line for the reply pill ("7 jobs today."); no sample label (owner, 2026-11-11: "get rid of the demo and sample data words"). */
const said = (text: string) => `${text}.`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Who owes what: invoices issued with a balance, and pay applications sent and not yet paid. Drafts are never owed. */
export function buildReceivables(day: string, invoices: readonly Invoice[], payApps: Awaited<ReturnType<typeof payAppsOwed>>, recordsRead = true): Receivables {
  const items: Receivable[] = [
    ...invoices.filter((i) => balance(i) > 0).map((i): Receivable => ({
      kind: 'invoice', id: i.id, number: i.number, customerId: i.customer?.id ?? null, customer: i.customer?.name ?? i.billTo,
      jobId: i.job?.id ?? null, job: i.job?.name ?? null, amount: balance(i), age: Math.max(0, daysBetween(i.issued, day)), status: 'issued', currency: i.currency,
    })),
    ...payApps.map((a): Receivable => ({
      kind: 'pay-app', id: a.id, number: a.number, customerId: a.customerId, customer: a.customer, jobId: a.jobId, job: a.job,
      amount: Math.round(a.amount * 100), age: a.age, status: a.status, currency: 'USD',
    })),
  ];
  const groups = new Map<string, { customerId: string | null; customer: string; total: number; items: Receivable[] }>();
  for (const r of items) {
    const key = r.customerId ?? `name:${r.customer.toLowerCase()}`;
    const g = groups.get(key) ?? { customerId: r.customerId, customer: r.customer, total: 0, items: [] };
    g.total += r.amount;
    g.items.push(r);
    groups.set(key, g);
  }
  const customers = [...groups.values()].map((g) => ({ ...g, items: g.items.sort((a, b) => b.age - a.age) })).sort((a, b) => b.total - a.total);
  return { day, total: items.reduce((s, r) => s + r.amount, 0), customers, recordsRead };
}

// ── Following a link on a card ───────────────────────────────────────────────────────────────────────────────────────

export type Link = { readonly to: 'job' | 'customer' | 'invoice'; readonly id: string } | { readonly to: 'jobs' | 'receivables' };

/** A click on a card: the same action Morf's words run, and the card placed on the desktop. */
export function follow(link: Link, day: string = ymd(new Date())): Promise<ActionResult> {
  const [capability, widgetId, input, size] =
    link.to === 'job' ? ['job', jobWidgetId(link.id), { id: link.id, day }, SIZES.job] as const
      : link.to === 'customer' ? ['customer', customerWidgetId(link.id), { id: link.id, day }, SIZES.customer] as const
        : link.to === 'invoice' ? ['invoice', invoiceWidgetId(link.id), { id: link.id }, { w: 560, h: 640 }] as const
          : link.to === 'jobs' ? ['jobs', JOBS_CARD, { day }, SIZES.jobs] as const
            : ['receivables', RECEIVABLES_CARD, { day }, SIZES.receivables] as const;
  placeRequests.set({ widgetId, size, seq: ++seq });
  return invoke(capability, capability === 'invoice' ? 'open' : link.to === 'jobs' ? 'today' : link.to === 'receivables' ? 'list' : 'open', input, { origin: 'hand', widgetId });
}

/** "Prepare invoice" on a job card: the same action "prepare an invoice for this job" runs, on a new invoice card. */
export function prepareInvoiceFor(jobId: string, now: Date = new Date()): Promise<ActionResult> {
  const id = newId(now);
  const widgetId = invoiceWidgetId(id);
  placeRequests.set({ widgetId, size: { w: 560, h: 640 }, seq: ++seq });
  return invoke('invoice', 'startForJob', { id, jobId }, { origin: 'hand', widgetId });
}

// ── Inputs ───────────────────────────────────────────────────────────────────────────────────────────────────────────

const dayInput = (v: unknown): Validated<string> => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? { ok: true, value: v } : { ok: false, say: "That isn't a date." });
const recordId = (what: string) => (v: unknown): Validated<string> => (typeof v === 'string' && isUuid(v) ? { ok: true, value: v } : { ok: false, say: `That ${what} isn't in this business's records.` });
const noStore: ActionResult = { ok: false, say: "The business's records aren't open yet." };
const READ_ONLY = 'Changing it is done where the records are kept';

// ── Words ────────────────────────────────────────────────────────────────────────────────────────────────────────────

const TODAY_JOBS = /\b(?:today'?s|todays)\s+(?:jobs?|work|job list|schedule)\b|\b(?:jobs?|work)\s+(?:(?:for|on|scheduled|going on)\s+)?today\b|\bwhat\s+jobs?\b.*\btoday\b/i;
/**
 * The jobs card asked for without "today" (polish pass: "show plumbline jobs", "show my jobs", "show jobs" were not
 * understood): the plural, or "job list", so "show the job" stays the job in hand.
 */
const JOBS_LIST = /^(?:hey morf[,\s]+)?(?:please\s+)?(?:(?:show|open|list|see|view|pull up|bring up|get)(?:\s+me)?\s+)?(?:the\s+|my\s+|our\s+|all\s+(?:the\s+|my\s+)?)?(?:plumbline\s+)?(?:jobs|job list|jobs list)(?:\s+(?:card|list|on|for today|today|in plumbline))?[.!?]*$|\bplumbline\s+jobs\b|\bwhat\s+jobs\s+(?:do|have)\s+(?:i|we)\s+(?:got|have)\b/i;
/** Words that ask for the jobs card. */
const asksForJobs = (words: string): boolean => (TODAY_JOBS.test(words) || JOBS_LIST.test(words.trim())) && !/\binvoice\b/i.test(words);
const OPEN_WORD = '(?:please\\s+)?(?:open|show(?:\\s+me)?|select|pick|choose|go (?:back )?to|back to|pull up|bring up)';
const OPEN_JOB = new RegExp(`^${OPEN_WORD}\\s+(?:the\\s+)?(?:job\\s+)?(.+?)(?:\\s+job)?[.!?]*$`, 'i');
const ORDINAL: Readonly<Record<string, number>> = { first: 0, '1st': 0, top: 0, second: 1, '2nd': 1, third: 2, '3rd': 2, fourth: 3, '4th': 3, fifth: 4, '5th': 4, last: -1 };
const ORDINAL_JOB = new RegExp(`^(?:${OPEN_WORD}\\s+)?(?:the\\s+)?(first|1st|top|second|2nd|third|3rd|fourth|4th|fifth|5th|last)(?:\\s+(?:one|job))?[.!?]*$`, 'i');
const ITS_JOB = new RegExp(`^${OPEN_WORD}\\s+(?:the|its|this|that)\\s+job(?:\\s+(?:for|on|of)\\s+(?:this|the|that|it)(?:\\s+invoice)?)?[.!?]*$`, 'i');
const ITS_CUSTOMER = new RegExp(`^${OPEN_WORD}\\s+(?:the|its|this|that)\\s+(?:customer|client)(?:\\s+(?:for|on|of)\\s+(?:this|the|that|it)(?:\\s+(?:invoice|job))?)?[.!?]*$`, 'i');
const NAMED_CUSTOMER = new RegExp(`^${OPEN_WORD}\\s+(?:the\\s+)?(?:customer|client)\\s+(.+?)[.!?]*$`, 'i');
const WHO_OWES = /\bwho\b.*\bstill\b.*\bowes?\b|\bshow(?:\s+me)?\s+who\b.*\bowes?\b|^(?:please\s+)?(?:open|show(?:\s+me)?)\s+(?:the\s+|my\s+)?(?:receivables|unpaid invoices|outstanding invoices)\b/i;

/** The invoice in Morf's hands, so "show its job" knows which. */
const invoiceInHand = (ctx: HearContext): Invoice | null => {
  const id = ctx.last === 'invoice' ? invoiceSession.get() : (ctx.open.map(invoiceIdOf).filter((x): x is string => x !== null).length === 1 ? ctx.open.map(invoiceIdOf).find((x) => x) ?? null : null);
  return id ? allInvoices().find((i) => i.id === id) ?? null : null;
};
const day = (ctx: HearContext) => ymd(ctx.now);

// ── Capabilities ─────────────────────────────────────────────────────────────────────────────────────────────────────

const lifecycle = (what: string) => ({
  opens: `${what}; asking again reuses it and reads the records again.`,
  updates: 'Read again whenever it is asked for or a link to it is followed.',
  resumes: 'A card reopened after a relaunch reads the records again when it mounts.',
  closes: 'Closing it changes no record.',
});

export const jobsCapability: WidgetCapability = {
  id: 'jobs',
  title: "Today's jobs",
  shows: 'The jobs with work on a day: the schedule tasks running, the inspections booked, the crew on site and the customer.',
  actions: {
    today: { describe: 'Show the jobs with work on a day.', input: fields<{ day: string }>({ day: dayInput }) },
  },
  editable: [],
  needs: [],
  succeeds: 'Every job with a task running or an inspection booked that day is listed with its customer, and none other.',
  lifecycle: lifecycle("One card for the day's jobs"),
  coverage: 'read-only',
  missing: [`${READ_ONLY} (scheduling, crews and inspections are read here, not changed)`],
  examples: ["Show me today's jobs", 'Show my jobs', 'Show Plumbline jobs'],
  owns: (widgetId) => widgetId === JOBS_CARD,
  state: () => todaysJobs.get(),
  hear(words, ctx): Heard | Question | null {
    if (!asksForJobs(words)) return null;
    return { widgetId: JOBS_CARD, size: SIZES.jobs, say: "Today's jobs.", action: 'today', input: { day: day(ctx) } };
  },
  async perform(_action, input: { day: string }, op) {
    const store = business.get().store;
    if (!store) return noStore;
    op.progress('Reading the schedule…');
    const jobs = await jobsOn(store, input.day);
    if (!op.alive()) return { ok: false, status: 'stale', say: "The jobs card was closed before the schedule was read." };
    todaysJobs.set({ day: input.day, jobs });
    // One line: the card lists the jobs, their customers and the work on each.
    if (!jobs.length) return { ok: true, say: said(`No jobs have work scheduled ${onDay(input.day)}`) };
    // A brief of what the card shows (owner, 2026-11-11: "morf to give a brief back … going over what he just generated").
    const crew = jobs.reduce((sum, j) => sum + (j.today.crew ?? 0), 0);
    const booked = jobs.reduce((sum, j) => sum + j.today.inspections.length, 0);
    const busiest = [...jobs].sort((a, b) => (b.today.crew ?? 0) - (a.today.crew ?? 0))[0]!;
    const parts = [`${plural(jobs.length, 'job')} ${onDay(input.day)}`, crew ? `${crew} on site` : '', booked ? `${plural(booked, 'inspection')} booked` : ''].filter(Boolean);
    return { ok: true, say: `${parts.join(', ')}${busiest.today.crew ? `; ${busiest.name} has the biggest crew` : ''}.` };
  },
};

function openJob(id: string, ctx: HearContext): Heard {
  return { widgetId: jobWidgetId(id), size: SIZES.job, say: 'The job.', action: 'open', input: { id, day: day(ctx) } };
}

export const jobCapability: WidgetCapability = {
  id: 'job',
  title: 'Job',
  shows: 'One job: its number, site, status and customer, the work on it today, its schedule, the next inspections, the crew hours on it and what is owed on it.',
  actions: {
    open: { describe: 'Show a job, with its customer and work.', input: fields<{ id: string; day: string }>({ id: recordId('job'), day: dayInput }) },
  },
  editable: [],
  needs: [],
  succeeds: 'The job shown is the job in the records, with its own customer.',
  lifecycle: lifecycle('One card per job'),
  coverage: 'read-only',
  missing: [`${READ_ONLY} (the job, its status and schedule)`, 'Materials used per job: the records do not keep them'],
  owns: (widgetId) => jobIdOf(widgetId) !== null,
  contextOf: (widgetId) => ({ job: jobIdOf(widgetId) ?? '' }),
  state: () => { const id = selectedJob.get(); return id ? jobCards.get()[id] ?? null : null; },
  hear(words, ctx) {
    const t = words.trim();
    if (TODAY_JOBS.test(t) || JOBS_LIST.test(t)) return null;
    if (ITS_JOB.test(t)) {
      const inv = invoiceInHand(ctx);
      const id = (ctx.last === 'invoice' || !selectedJob.get()) && inv ? inv.job?.id ?? null : selectedJob.get();
      if (id) return openJob(id, ctx);
      if (inv) return { question: `${inv.number} wasn't prepared from a job. Which job?` };
      return null;
    }
    if (/\binvoice\b/i.test(t)) return null;
    const ord = ORDINAL_JOB.exec(t);
    const listed = todaysJobs.get()?.jobs ?? [];
    if (ord && listed.length && (ctx.last === 'jobs' || ctx.open.includes(JOBS_CARD))) {
      const i = ORDINAL[ord[1]!.toLowerCase()]!;
      const job = i < 0 ? listed[listed.length - 1] : listed[i];
      return job ? openJob(job.id, ctx) : { question: `There ${listed.length === 1 ? 'is one job' : `are ${listed.length} jobs`} today. Which one?` };
    }
    const named = OPEN_JOB.exec(t);
    if (!named) return null;
    const target = named[1]!;
    const fromToday = listed.filter((j) => j.name.toLowerCase().includes(target.toLowerCase()) || j.number.toLowerCase() === target.toLowerCase());
    if (fromToday.length === 1) return openJob(fromToday[0]!.id, ctx);
    // A name from the business's directory, but only when the words say "job" or name its number: "open Harbor" stays ambiguous with a customer.
    if (!/\bjob\b/i.test(t) && !/\b[a-z]-?\d{3,}\b/i.test(target)) return null;
    const hit = findJob(directory.get(), target);
    return hit ? openJob(hit.id, ctx) : null;
  },
  async perform(_action, input: { id: string; day: string }, op) {
    const store = business.get().store;
    if (!store) return noStore;
    op.progress('Reading the job…');
    const job = await jobDetail(store, input.id, input.day);
    if (!op.alive()) return { ok: false, status: 'stale', say: 'That job card was closed or changed before the job was read.' };
    if (!job) return { ok: false, say: "That job isn't in this business's records." };
    jobCards.set((all) => ({ ...all, [job.id]: job }));
    selectedJob.set(job.id);
    // Which job, and whose: the card shows its work, crew hours and billing.
    const done = job.tasks.length ? Math.round(job.tasks.reduce((sum, t) => sum + t.percent, 0) / job.tasks.length) : null;
    const owed = job.owed.reduce((sum, p) => sum + p.amount, 0);
    const parts = [`${job.name} for ${job.customer ? job.customer.name : 'no customer on record'}`, done !== null ? `${done}% done` : '', owed > 0 ? `${new Intl.NumberFormat('en-US', { style: 'currency', currency: job.currency, maximumFractionDigits: 0 }).format(owed)} still owed on pay apps` : ''].filter(Boolean);
    return { ok: true, say: `${parts.join(', ')}.` };
  },
};

export const customerCapability: WidgetCapability = {
  id: 'customer',
  title: 'Customer',
  shows: 'One customer: who to talk to and how, their jobs, and what they owe.',
  actions: {
    open: { describe: 'Show a customer, with their jobs and what they owe.', input: fields<{ id: string; day: string }>({ id: recordId('customer'), day: dayInput }) },
  },
  editable: [],
  needs: [],
  succeeds: 'The customer shown is the one in the records, with their own jobs and invoices.',
  lifecycle: lifecycle('One card per customer'),
  coverage: 'read-only',
  missing: [`${READ_ONLY} (contact details)`],
  owns: (widgetId) => customerIdOf(widgetId) !== null,
  contextOf: (widgetId) => ({ customer: customerIdOf(widgetId) ?? '' }),
  state: () => customerCards.get(),
  hear(words, ctx) {
    const t = words.trim();
    if (ITS_CUSTOMER.test(t)) {
      const inv = invoiceInHand(ctx);
      const fromInvoice = ctx.last === 'invoice' || !selectedJob.get() ? inv?.customer?.id ?? null : null;
      const job = selectedJob.get();
      const id = fromInvoice ?? (job ? jobCards.get()[job]?.customer?.id ?? directory.get().jobs.find((j) => j.id === job)?.customerId ?? null : null);
      if (id) return { widgetId: customerWidgetId(id), size: SIZES.customer, say: 'The customer.', action: 'open', input: { id, day: day(ctx) } };
      return inv || job ? { question: 'That has no customer on record. Which customer?' } : null;
    }
    const named = NAMED_CUSTOMER.exec(t);
    const hit = named ? findCustomer(directory.get(), named[1]!) : null;
    return hit ? { widgetId: customerWidgetId(hit.id), size: SIZES.customer, say: hit.name, action: 'open', input: { id: hit.id, day: day(ctx) } } : null;
  },
  async perform(_action, input: { id: string; day: string }, op) {
    const store = business.get().store;
    if (!store) return noStore;
    const c = await customerDetail(store, input.id, input.day);
    if (!op.alive()) return { ok: false, status: 'stale', say: 'That customer card was closed or changed before it was read.' };
    if (!c) return { ok: false, say: "That customer isn't in this business's records." };
    customerCards.set((all) => ({ ...all, [c.id]: c }));
    const invoices = allInvoices().filter((i) => i.customer?.id === c.id && balance(i) > 0);
    const owes = c.owed.length + invoices.length;
    return { ok: true, say: said(`${c.name}: ${plural(c.jobs.length, 'job')}, ${owes ? `${owes} unpaid` : 'nothing owed'}`) };
  },
};

export const receivablesCapability: WidgetCapability = {
  id: 'receivables',
  title: 'Who owes you',
  shows: 'Everyone who still owes money, from invoices issued and not fully paid and pay applications sent and not yet paid, oldest first.',
  actions: {
    list: { describe: 'Show who still owes money.', input: fields<{ day: string }>({ day: dayInput }) },
  },
  editable: [],
  needs: [],
  succeeds: 'Only what is actually owed is listed: drafts never, paid invoices never, part-paid invoices at what is left.',
  lifecycle: lifecycle('One card for everything owed'),
  coverage: 'read-only',
  missing: ['Recording a payment on a pay application (record it where the pay applications are kept; invoices made in SkimpCode take payments on their own card)'],
  owns: (widgetId) => widgetId === RECEIVABLES_CARD,
  state: () => receivables.get(),
  hear(words, ctx) {
    if (!WHO_OWES.test(words)) return null;
    return { widgetId: RECEIVABLES_CARD, size: SIZES.receivables, say: 'Who owes you.', action: 'list', input: { day: day(ctx) } };
  },
  async perform(_action, input: { day: string }, op: Operation) {
    const store = business.get().store;
    op.progress('Reading what is owed…');
    let payApps: Awaited<ReturnType<typeof payAppsOwed>> = [];
    if (store) {
      try { payApps = await payAppsOwed(store, input.day); } catch (error) {
        // A failed read is not "nobody owes you": nothing is shown as a total, and the owner can try again.
        return { ok: false, say: `Couldn't read the pay applications (${error instanceof Error ? error.message : String(error)}) — try again.` };
      }
    }
    if (!op.alive()) return { ok: false, status: 'stale', say: 'The card was closed before the records were read.' };
    const r = buildReceivables(input.day, allInvoices(), payApps, Boolean(store));
    receivables.set(r);
    const total = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(r.total / 100);
    const owing = `${plural(r.customers.length, 'customer')} ${r.customers.length === 1 ? 'owes' : 'owe'} you ${total}`;
    // Without the business's records only Morf's own invoices are counted: never said as if nobody owed anything.
    if (!store) return { ok: true, say: r.customers.length ? `${owing} on invoices made in SkimpCode; the business records aren't open.` : "Nothing is owed on invoices made in SkimpCode; the business records aren't open." };
    return { ok: true, say: said(r.customers.length ? owing : 'Nobody owes you anything right now') };
  },
};

const CREW = /\b(?:how many|who(?:'s| is)|crew|guys|people|workers|men|hands)\b[^.?!]*\bon (?:site|the jobs?|jobs?)\b|\bcrew (?:on site|today|count)\b|\bwho(?:'s| is) working today\b/i;

export const crewCapability: WidgetCapability = {
  id: 'crew',
  title: 'Crew on site',
  shows: 'How many are on site on a day, across the jobs, and how many on each.',
  actions: {
    today: { describe: 'Show the crew on site on a day.', input: fields<{ day: string }>({ day: dayInput }) },
  },
  editable: [],
  needs: [],
  succeeds: "The count is the sum of the day's crew logs on every job with work that day, and each job shows its own.",
  lifecycle: lifecycle(CREW_CARD),
  coverage: 'read-only',
  missing: [`${READ_ONLY} (crew are logged on site, not changed here)`],
  owns: (widgetId) => widgetId === CREW_CARD,
  state: () => crewToday.get(),
  hear(words, ctx): Heard | Question | null {
    if (!CREW.test(words) || /\binvoice\b/i.test(words)) return null;
    return { widgetId: CREW_CARD, size: SIZES.crew, say: 'Crew on site.', action: 'today', input: { day: day(ctx) } };
  },
  async perform(_action, input: { day: string }, op) {
    const store = business.get().store;
    if (!store) return noStore;
    op.progress('Reading the crew logs…');
    const jobs = await jobsOn(store, input.day);
    if (!op.alive()) return { ok: false, status: 'stale', say: 'The crew card was closed before the logs were read.' };
    crewToday.set({ day: input.day, jobs });
    const logged = jobs.filter((j) => j.today.crew !== null);
    if (!logged.length) return { ok: true, say: said('No crew logged on site that day') };
    const total = logged.reduce((sum, j) => sum + (j.today.crew ?? 0), 0);
    const most = [...logged].sort((a, b) => (b.today.crew ?? 0) - (a.today.crew ?? 0))[0]!;
    return { ok: true, say: `${total} on site across ${plural(logged.length, 'job')}; the most at ${most.name}, with ${most.today.crew}.` };
  },
};

/** Five weeks from the Sunday of the week `day` is in: the grid a month view shows, starting this week. */
export function calendarSpan(day: string): { from: string; to: string } {
  const [y, m, d] = day.split('-').map(Number);
  const start = new Date(y!, m! - 1, d!);
  start.setDate(start.getDate() - start.getDay());
  const end = new Date(start);
  end.setDate(end.getDate() + 34);
  return { from: ymd(start), to: ymd(end) };
}

/** "today", "tomorrow", "on Friday" or "on Tue, Nov 24", as people say when something is. */
export function whenSaid(date: string, day: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const at = new Date(y!, m! - 1, d!);
  const [ty, tm, td] = day.split('-').map(Number);
  const gap = Math.round((at.getTime() - new Date(ty!, tm! - 1, td!).getTime()) / 86_400_000);
  if (gap === 0) return 'today';
  if (gap === 1) return 'tomorrow';
  if (gap > 1 && gap < 7) return `on ${at.toLocaleDateString('en-US', { weekday: 'long' })}`;
  return `on ${at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}`;
}

const CALENDAR = /\b(?:show|open|see|bring up|pull up|put up)\b[^.?!]*\bcalendar\b|^\s*(?:my |the )?calendar[.!?]*\s*$/i;
const NEXT_APPOINTMENT = /\b(?:what(?:'s| is| are)|when(?:'s| is)|show(?: me)?)\s+(?:my|the|our)\s+next\s+(?:appointment|inspection|visit|booking)s?\b|\bnext\s+appointment\b/i;
const eventId = (v: unknown): Validated<string> => (typeof v === 'string' && /^[a-z]{1,2}-[0-9a-z_-]{1,60}$/i.test(v) ? { ok: true, value: v } : { ok: false, say: "That isn't on the calendar." });

async function readCalendar(day: string, op: Operation): Promise<CalendarState | ActionResult> {
  const store = business.get().store;
  if (!store) return noStore;
  op.progress('Reading the calendar…');
  const { from, to } = calendarSpan(day);
  // Invoices made in Morf and sent: the day each is due, with what is still owed on it.
  const due = allInvoices().filter((i) => i.status === 'issued' && balance(i) > 0 && i.due >= from && i.due <= to).map((i): CalendarEvent => ({
    id: `v-${i.id}`, date: i.due, kind: 'invoice', title: `${i.number} due`, status: 'due', job: null, inspector: null,
    note: `${money(balance(i), i.currency)} from ${i.customer?.name ?? i.billTo.split('\n')[0]}${i.job ? ` · ${i.job.name}` : ''}`,
  }));
  const events = [...await calendarEvents(store, from, to), ...due].sort((a, b) => a.date.localeCompare(b.date));
  if (!op.alive()) return { ok: false, status: 'stale', say: 'The calendar was closed before the records were read.' };
  const was = calendarState.get();
  const keep = was && events.some((e) => e.id === was.selected) ? was : null;
  return { day, from, to, events, selected: keep?.selected ?? null, by: keep?.by ?? null, pick: was?.pick ?? 0 };
}
const isState = (r: CalendarState | ActionResult): r is CalendarState => 'events' in r;

export const calendarCapability: WidgetCapability = {
  id: 'jobs-calendar',
  title: 'Calendar',
  shows: "Five weeks of the business's calendar: inspections booked, schedule tasks starting and due to finish, bids due; one event open in detail.",
  actions: {
    month: { describe: 'Show the calendar from the week a day is in.', input: fields<{ day: string }>({ day: dayInput }) },
    next: { describe: 'Open the next appointment on the calendar.', input: fields<{ day: string }>({ day: dayInput }) },
    select: { describe: 'Open one event on the calendar in detail, or close it.', input: fields<{ id: string | null }>({ id: (v) => (v === null ? { ok: true, value: null } : eventId(v)) }) },
  },
  editable: [],
  needs: [],
  succeeds: 'Every event is on its own day, as the records have it; the next appointment is the first inspection still booked from today on.',
  lifecycle: lifecycle(CALENDAR_CARD),
  coverage: 'read-only',
  missing: [`${READ_ONLY} (inspections and schedules are booked where the records are kept)`],
  owns: (widgetId) => widgetId === CALENDAR_CARD,
  state: () => calendarState.get(),
  // Heard before the owner's own connected calendars (calendar.ts) while a business is open: then "my next
  // appointment" is the business's next booking, not a meeting.
  first: true,
  hear(words, ctx): Heard | Question | null {
    if (!business.get().store) return null;
    if (NEXT_APPOINTMENT.test(words)) return { widgetId: CALENDAR_CARD, size: SIZES.calendar, say: 'Your next appointment.', action: 'next', input: { day: day(ctx) } };
    if (CALENDAR.test(words) && !/\b(?:into|to)\s+(?:a\s+)?calendar\b/i.test(words)) return { widgetId: CALENDAR_CARD, size: SIZES.calendar, say: 'The calendar.', action: 'month', input: { day: day(ctx) } };
    return null;
  },
  async perform(action, input: { day?: string; id?: string | null }, op) {
    if (action === 'select') {
      const now = calendarState.get();
      if (!now) return { ok: false, say: "The calendar isn't open." };
      if (input.id && !now.events.some((e) => e.id === input.id)) return { ok: false, say: "That isn't on the calendar." };
      calendarState.set({ ...now, selected: input.id ?? null, by: input.id ? 'hand' : null, pick: now.pick + 1 });
      return { ok: true, say: '' };
    }
    const read = await readCalendar(input.day!, op);
    if (!isState(read)) return read;
    if (action === 'month') {
      calendarState.set(read);
      return { ok: true, say: said(`${plural(read.events.length, 'event')} in the next five weeks`) };
    }
    const next = nextAppointment(read.events, input.day!);
    if (!next) { calendarState.set({ ...read, selected: null, by: null }); return { ok: true, say: said('No appointments booked in the next five weeks') }; }
    calendarState.set({ ...read, selected: next.id, by: 'morf', pick: read.pick + 1 });
    return { ok: true, say: said(`Next: ${next.title}${next.job ? ` at ${next.job.name}` : ''}, ${whenSaid(next.date, input.day!)}`) };
  },
};

register(crewCapability);
register(calendarCapability);

// ── Leads ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A lead the owner added (owner, 2026-11-11: "lets add mr and mrs. paxton to our lead list there number is 719-451-1200
 * and there email is jdpaxton@gmail.com"). Kept in Morf, per business (like invoices made in Morf): the business's records
 * have no lead table, so nothing is written into them.
 */
export interface Lead { readonly id: string; readonly name: string; readonly phone: string | null; readonly email: string | null; readonly added: string; readonly note?: string | null }
export interface Leads { readonly kept: readonly Lead[]; readonly bids: readonly OpenBid[]; readonly fresh: string | null }
export const leads = createStore<Leads | null>(null);
export const LEADS_KEY = 'morf.leads.v1';
const leadsKey = () => `${LEADS_KEY}:${scope() || 'own'}`;
const PHONE = /(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b/;
const EMAIL = /[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}/i;

export function loadLeads(storage: Pick<Storage, 'getItem'> | null, key: string): Lead[] {
  try {
    const raw = JSON.parse(storage?.getItem(key) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((l): l is Lead => Boolean(l) && typeof l === 'object' && typeof (l as Lead).id === 'string' && typeof (l as Lead).name === 'string')
      .map((l) => ({ id: l.id, name: l.name.slice(0, 80), phone: typeof l.phone === 'string' ? l.phone.slice(0, 30) : null, email: typeof l.email === 'string' ? l.email.slice(0, 120) : null, added: typeof l.added === 'string' ? l.added : '', note: typeof l.note === 'string' ? l.note.slice(0, 500) : null }));
  } catch { return []; }
}

/** "mr and mrs. paxton" → "Mr. and Mrs. Paxton": how a name is written on a list. */
export function leadName(said: string): string {
  return said.trim().replace(/[.,;:!?]+$/, '').replace(/\s+/g, ' ')
    .split(' ').map((w) => (/^(?:mr|mrs|ms|dr)\.?$/i.test(w) ? `${w.charAt(0).toUpperCase()}${w.slice(1).replace(/\.$/, '').toLowerCase()}.` : /^(?:and|&|the|of)$/i.test(w) ? w.toLowerCase() : `${w.charAt(0).toUpperCase()}${w.slice(1)}`))
    .join(' ');
}

/** "Add Mr. and Mrs. Paxton to our lead list, their number is … and their email is …": who, and how to reach them. */
export function heardLead(words: string): { name: string; phone: string | null; email: string | null } | null {
  const m = /\badd\s+(.+?)\s+(?:to|onto|on)\s+(?:our|my|the)\s+(?:leads?(?:\s+list)?|lead\s+sheet|prospects?(?:\s+list)?)\b/i.exec(words);
  if (!m) return null;
  const name = leadName(m[1]!.replace(/\bas a lead$/i, ''));
  if (!name || name.length > 80 || PHONE.test(name) || EMAIL.test(name)) return null;
  return { name, phone: PHONE.exec(words)?.[0].trim() ?? null, email: EMAIL.exec(words)?.[0].toLowerCase() ?? null };
}

/**
 * The note Morf asked for after adding a lead ("Would you like to leave a note?"): "yeah, put down neighbors from the
 * Cedar Valley job, looking to renovate their outdoor pool" → the note itself; "no" → none.
 */
export function heardNote(words: string): string | null | 'none' {
  const t = words.trim();
  if (/^(?:no|nope|nah|no thanks|not now|that's it|skip it)[.!]*$/i.test(t)) return 'none';
  const note = t.replace(/^(?:yeah|yes|yep|sure|ok(?:ay)?)\b[,.!]?\s*/i, '')
    .replace(/^(?:please\s+)?(?:put down|write down|write|note|add a note|add|say|mark|jot down)\b[:,]?\s*(?:that\s+)?(?:they(?:'re| are)\s+)?/i, '')
    .replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '');
  if (!note || note.length > 500) return null;
  return `${note.charAt(0).toUpperCase()}${note.slice(1)}.`;
}
/** Set after a lead is added: the next words are that lead's note. */
let noteFor: string | null = null;

const LIST_LEADS = /\b(?:show|open|see|pull up|bring up)\b[^.?!]*\b(?:leads?|lead list|prospects)\b|^\s*(?:my |our |the )?(?:leads|lead list)[.!?]*\s*$/i;

async function readLeads(fresh: string | null): Promise<Leads> {
  const store = business.get().store;
  let bids: OpenBid[] = [];
  if (store) { try { bids = await openBids(store); } catch { bids = []; } }
  return { kept: loadLeads(ledger.storage(), leadsKey()), bids, fresh };
}

export const leadsCapability: WidgetCapability = {
  id: 'leads',
  title: 'Leads',
  shows: "The people the owner means to win: leads added in SkimpCode, newest first, with how to reach them, then the business's bids still out.",
  actions: {
    list: { describe: 'Show the lead list.', input: noInput },
    note: {
      describe: "Leave a note on a lead (or none).",
      input: fields<{ id: string; note: string | null }>({
        id: (v) => (typeof v === 'string' && /^lead-[a-z0-9]{1,40}$/.test(v) ? { ok: true, value: v } : { ok: false, say: "That lead isn't on the list." }),
        note: (v) => (v === null || (typeof v === 'string' && v.length <= 500) ? { ok: true, value: v as string | null } : { ok: false, say: 'That note is too long.' }),
      }),
    },
    add: {
      describe: 'Add a lead with a name, and a phone number or an email.',
      input: fields<{ name: string; phone: string | null; email: string | null }>({
        name: (v) => (typeof v === 'string' && v.trim() && v.length <= 80 ? { ok: true, value: v.trim() } : { ok: false, say: 'Who should I add?' }),
        phone: (v) => (v === null || (typeof v === 'string' && PHONE.test(v) && v.length <= 30) ? { ok: true, value: (v as string | null) } : { ok: false, say: "That phone number doesn't look right." }),
        email: (v) => (v === null || (typeof v === 'string' && EMAIL.test(v) && v.length <= 120) ? { ok: true, value: (v as string | null) } : { ok: false, say: "That email doesn't look right." }),
      }),
    },
  },
  editable: ['name', 'phone', 'email'],
  needs: [],
  succeeds: 'The lead is on the list with the number and email said, once; asking again does not add them twice.',
  lifecycle: lifecycle(LEADS_CARD),
  coverage: 'partial',
  missing: ['Leads are kept in SkimpCode for this business; the business records have no lead table to write them into.'],
  owns: (widgetId) => widgetId === LEADS_CARD,
  state: () => leads.get(),
  // Heard before the card used last (an open invoice hears "add …" too): it takes only its own words, and the note it asked for.
  first: true,
  hear(words, ctx): Heard | Question | null {
    if (noteFor && ctx.last === 'leads') {
      const id = noteFor;
      noteFor = null;
      const note = heardNote(words);
      if (note) return { widgetId: LEADS_CARD, size: SIZES.leads, say: note === 'none' ? 'No note.' : 'Noting it.', action: 'note', input: { id, note: note === 'none' ? null : note } };
    }
    const lead = heardLead(words);
    if (lead) return { widgetId: LEADS_CARD, size: SIZES.leads, say: `Adding ${lead.name}.`, action: 'add', input: lead };
    if (LIST_LEADS.test(words)) return { widgetId: LEADS_CARD, size: SIZES.leads, say: 'Your leads.', action: 'list', input: null };
    return null;
  },
  async perform(action, input: { id?: string; note?: string | null; name?: string; phone?: string | null; email?: string | null }, op) {
    if (action === 'note') {
      const storage = ledger.storage();
      const key = leadsKey();
      const kept = loadLeads(storage, key);
      const lead = kept.find((l) => l.id === input.id);
      if (!lead) return { ok: false, say: "That lead isn't on the list any more." };
      if (!input.note) return { ok: true, say: `No note on ${lead.name}.` };
      try { storage?.setItem(key, JSON.stringify(kept.map((l) => (l.id === lead.id ? { ...l, note: input.note } : l)))); } catch { return { ok: false, say: "The note couldn't be saved." }; }
      leads.set(await readLeads(lead.id));
      return { ok: true, say: `Noted on ${lead.name}: ${input.note.charAt(0).toLowerCase()}${input.note.slice(1)}` };
    }
    if (action === 'add') {
      if (!input.phone && !input.email) return { ok: false, needs: 'answer', say: `What's the best number or email for ${input.name}?` };
      const storage = ledger.storage();
      const key = leadsKey();
      const kept = loadLeads(storage, key);
      const same = kept.find((l) => (input.email && l.email === input.email) || (input.phone && l.phone?.replace(/\D/g, '') === input.phone.replace(/\D/g, '')));
      if (same) {
        leads.set(await readLeads(same.id));
        return { ok: true, say: `${same.name} ${same.name.includes(' and ') ? 'are' : 'is'} on your leads already.` };
      }
      const lead: Lead = { id: `lead-${newId()}`, name: input.name!, phone: input.phone ?? null, email: input.email ?? null, added: ymd(clock.now()) };
      try { storage?.setItem(key, JSON.stringify([lead, ...kept].slice(0, 500))); } catch { return { ok: false, say: "The lead list couldn't be saved, so nobody was added." }; }
      const next = await readLeads(lead.id);
      if (!op.alive()) return { ok: true, say: `Added ${lead.name} to your leads.` };
      leads.set(next);
      const how = [lead.phone ? 'number' : '', lead.email ? 'email' : ''].filter(Boolean).join(' and ');
      noteFor = lead.id;
      return { ok: true, say: `Added ${lead.name} to your leads with their ${how} — would you like to leave a note?` };
    }
    const next = await readLeads(leads.get()?.fresh ?? null);
    if (!op.alive()) return { ok: false, status: 'stale', say: 'The lead list was closed before it was read.' };
    leads.set(next);
    return { ok: true, say: said(`${plural(next.kept.length + next.bids.length, 'lead')}${next.bids.length ? `, ${plural(next.bids.length, 'bid')} still out` : ''}`) };
  },
};

register(leadsCapability);
register(jobsCapability);
register(jobCapability);
register(customerCapability);
register(receivablesCapability);
