/**
 * Morf works it out. A question his ready-made answers cannot take ("which customers haven't ordered since summer?",
 * "remind me to call whoever owes the most") no longer ends at "I can't answer that one yet": a model works it out in
 * a few steps with tools, and the owner sees one line saying what Morf is doing, then the answer as a card.
 *
 * The powers came from the Agent Workspace (tool turns, Mac context, Mac actions, specialist advisors, proof), with
 * none of its controls: no rooms, no model picker, no steps to approve. Main asks the model one turn at a time
 * (electron/business-think.ts); every tool runs here, where the record book is:
 *  - records are read through a read-only transaction over views of THIS business's rows, then rolled back;
 *  - Morf's own answers are a tool, so their checked numbers are reused rather than worked out again;
 *  - Calendar, Reminders, Mail and Notes are read through the Mac bridge; adding to them goes through main, which asks
 *    the owner in a native dialog first;
 *  - a figure on the card must appear in what the tools returned, or it is left off.
 */
import type { LocalStore } from '../data/local-store';
import type { NativeMacBridge } from '../../shared/native-mac-api';
import {
  SHOW_TOOL, THINK_LIMITS, type ThinkAsk, type ThinkCall, type ThinkMessage, type ThinkReply,
} from '../../shared/business-think';
import { askBusiness, type AskOutcome, type Insight } from './ask';
import type { Proof } from './proof';

type Store = Pick<LocalStore, 'query' | 'tenantId' | 'transaction'>;

export interface WorkedFigure { readonly label: string; readonly value: string }

/** A table of rows a query returned, in the owner's words (no ids). */
export interface WorkedTable {
  readonly title?: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  /** How many rows matched in all (the table shows the first few). */
  readonly total: number;
}

/** One thing Morf looked at, for "Show the records". */
export interface WorkedRead {
  /** "Invoices", "Your calendar", "Who owes you". */
  readonly label: string;
  /** Rows or items it returned. */
  readonly count: number;
  readonly table?: WorkedTable;
  /** A ready-made answer's own proof, when the read was one. */
  readonly proof?: Proof;
}

export interface Worked {
  readonly question: string;
  readonly say: string;
  readonly figures: readonly WorkedFigure[];
  readonly table?: WorkedTable;
  /** A caveat, shown small under the answer ("counts your own crew only"). */
  readonly note?: string;
  readonly read: readonly WorkedRead[];
  /** What Morf added on the Mac with the owner's OK ("Added to Reminders: Call Rivera"). */
  readonly did: readonly string[];
  readonly asOf: string;
  /** Credits of Morf with AI this took (src/credits), set by the caller; absent when the owner's own plan answered. */
  readonly credits?: number;
}

export type WorkOutcome =
  | { readonly kind: 'worked'; readonly worked: Worked }
  /** No AI to work it out with, or it could not finish: the caller shows its older card, with this reason. */
  | { readonly kind: 'unavailable'; readonly reason: string; readonly code?: string };

export type Think = (ask: ThinkAsk) => Promise<ThinkReply>;
type Mac = Pick<NativeMacBridge, 'calendarEvents' | 'reminders' | 'unreadMail' | 'searchNotes' | 'createReminder' | 'createCalendarEvent' | 'createNote'>;

export interface WorkDeps {
  readonly think: Think;
  readonly store: Store;
  readonly mac?: Mac | null;
  /** Morf's ready-made answers (ask.ts). Tests inject; the app uses askBusiness over the same store. */
  readonly answer?: (question: string) => Promise<AskOutcome>;
  readonly now?: () => Date;
  readonly timeZone?: string;
  /** The one line the owner sees while Morf works ("Reading your invoices…"). */
  readonly onStep?: (line: string) => void;
  /**
   * Morf's own week (living/business/personal), where the owner's reminders live. With it, a reminder goes there, the
   * same list "remind me…" fills; without it (a test, the phone), Apple Reminders. False: it could not be saved.
   */
  readonly week?: ((item: { readonly title: string; readonly day: string | null }) => boolean) | null;
}

/** Model turns per question: well under main's cap, and the owner is waiting. */
export const MAX_TURNS = 6;
const MAX_CALLS = 16;
const ROWS_BACK = 50;
const TABLE_ROWS = 8;

export const WORKING = 'Working it out…';
const STOPPED = "I couldn't finish working that out. Try asking it a simpler way.";

class Refused extends Error {}

/**
 * Questions the ready-made cards would match by their words but not answer: the owner's Mac apps (a reminder, the
 * calendar, mail, notes), something to write, or reasoning over the records (why, compare, per hour, the least, who
 * hasn't). These go to Morf working it out first; every other question keeps its instant card.
 */
const NEEDS_WORK: readonly RegExp[] = [
  /\b(remind me|reminders?|calendar|meetings?|appointments?|notes app|apple notes|my notes|unread|inbox|e-?mails?|mailbox)\b/i,
  /\b(write|draft|compose)\b/i,
  /\bwhy\b/i,
  /\b(compare|comparing|versus|vs\.?)\b/i,
  /\bper (hour|job|customer|client|day|week|month|item|order|visit|sale|project)\b/i,
  /\b(average|median)\b/i,
  /\b(least|fewest|lowest|worst|slowest)\b/i,
  /\b(haven'?t|hasn'?t|have not|has not|didn'?t|did not|never|stopped)\b/i,
  /\b(more|less|fewer) than\b/i,
];
export function needsWorkingOut(question: string): boolean {
  return NEEDS_WORK.some((re) => re.test(question));
}

/* --------------------------------------------------------------- records */

const TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Names a query may not use: other schemas, server functions, and anything that is not reading rows. */
const FORBIDDEN = /\b(public|information_schema|pg_\w+|lo_\w+|dblink\w*|current_setting|set_config|copy|vacuum|listen|notify|prepare|execute|do)\b/i;

/** The tables that hold a business's records: every public table with an organization_id, minus Morf's own ledgers. */
async function businessTables(store: Store): Promise<{ name: string; columns: string[] }[]> {
  const rows = await store.query<{ table_name: string; column_name: string }>(
    `SELECT c.table_name, c.column_name FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name IN (
        SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'organization_id')
        AND c.table_name NOT LIKE 'morf\\_%'
      ORDER BY c.table_name, c.ordinal_position`,
  );
  const byTable = new Map<string, string[]>();
  for (const r of rows) {
    if (!/^[a-z][a-z0-9_]{0,62}$/.test(r.table_name)) continue;
    const cols = byTable.get(r.table_name) ?? [];
    if (r.column_name !== 'organization_id') cols.push(r.column_name);
    byTable.set(r.table_name, cols);
  }
  return [...byTable].map(([name, columns]) => ({ name, columns }));
}

const ROLLBACK = Symbol('morf-read-done');

/**
 * Runs `read` inside a transaction where each business table's name means only this business's rows, nothing can be
 * written, and nothing outside those views can be named. The transaction is always rolled back.
 */
async function scopedRead<T>(store: Store, read: (tx: Pick<LocalStore, 'query'>) => Promise<T>): Promise<T> {
  if (!store.transaction) throw new Refused('The records cannot be read safely here.');
  if (!TENANT.test(store.tenantId)) throw new Refused('The records are still opening.');
  const tables = await businessTables(store);
  let out: { value: T } | null = null;
  try {
    await store.transaction(async (tx) => {
      for (const t of tables) {
        await tx.query(`CREATE TEMP VIEW "${t.name}" AS SELECT * FROM public."${t.name}" WHERE organization_id = '${store.tenantId}'`);
      }
      await tx.query('SET LOCAL search_path = pg_temp');
      await tx.query('SET LOCAL transaction_read_only = on');
      out = { value: await read(tx) };
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return (out as { value: T } | null)!.value;
}

/** The owner's SELECT, or a refusal saying why. One statement, reading only. */
export function checkedSelect(raw: unknown): string {
  if (typeof raw !== 'string') throw new Refused('sql must be text.');
  const sql = raw.trim().replace(/;\s*$/, '');
  if (!sql || sql.length > 4000) throw new Refused('The query is empty or too long.');
  if (sql.includes(';')) throw new Refused('Only one statement at a time.');
  if (/--|\/\*/.test(sql)) throw new Refused('No comments in the query.');
  if (!/^(select|with)\b/i.test(sql)) throw new Refused('Only SELECT queries can be run.');
  if (FORBIDDEN.test(sql)) throw new Refused('Use only the tables records_tables listed, without a schema name.');
  return sql;
}

const toText = (v: unknown): string => {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

/** A column whose numbers are money, by its name ("bid_amount", "profit_per_hour", "billed"). */
const MONEY = /(amount|cost|price|pay\b|pay_|gross|billed|owed|owing|due\b|paid|revenue|sales|value|profit|margin|budget|spent|earned|income|balance|rate|labor|labour|wage|payroll|spend)/i;
const NUMERIC = /^-?\d+(\.\d+)?$/;
/** Counts that share a money word ("labor_hours", "invoice_count") are not money, unless money per one ("profit_per_hour"). */
const COUNT = /hours?|hrs|count|qty|quantity|days|number|percent|pct/i;
const isMoney = (column: string) => MONEY.test(column) && (!COUNT.test(column) || /(^|[\s_])per[\s_]/i.test(column));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})(?:[T ][\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/** "Oct 2", "Oct 2, 2025" outside this year, or "Oct 2026" for a month column's first day. */
export function dayText(text: string, column = '', now: Date = new Date()): string | null {
  const m = ISO_DAY.exec(text.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12) return null;
  if (/month/i.test(column) && d === 1) return `${MONTHS[mo - 1]} ${y}`;
  return `${MONTHS[mo - 1]} ${d}${y === now.getFullYear() ? '' : `, ${y}`}`;
}

/** A figure as an owner reads it: days in words, and money over $1,000 to the dollar. */
export function figureText(value: string): string {
  const day = dayText(value);
  if (day) return day;
  return value
    .replace(/\d{4}-\d{2}-\d{2}/g, (iso) => dayText(iso) ?? iso)
    .replace(/\$([\d,]+)\.\d{1,2}\b/g, (whole, dollars: string) => (Number(dollars.replace(/,/g, '')) >= 1000 ? `$${dollars}` : whole));
}

/** A cell as an owner reads it: dollars for money, commas for counts, days in words, a dash for nothing. */
export function cellText(column: string, v: unknown): string {
  const text = toText(v).trim();
  if (!text) return '—';
  const day = dayText(text, column);
  if (day) return day;
  if (!NUMERIC.test(text)) return text;
  const n = Number(text);
  if (isMoney(column)) return n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2 });
  return n.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

/** Columns an owner would not read: ids. */
const hidden = (c: string) => c === 'id' || c.endsWith('_id');
const words = (c: string) => c.replace(/_/g, ' ').replace(/^./, (x) => x.toUpperCase());

/** At most this many columns: the ones Morf picked from the query, else the first ones that are not ids. */
const TABLE_COLUMNS = 5;

function ownerTable(rows: readonly Record<string, unknown>[], total: number, title?: string, picked?: readonly string[]): WorkedTable {
  const shown = Object.keys(rows[0] ?? {}).filter((c) => !hidden(c));
  const chosen = (picked ?? []).filter((c, i, all) => shown.includes(c) && all.indexOf(c) === i);
  const columns = (chosen.length ? chosen : shown).slice(0, TABLE_COLUMNS);
  return {
    ...(title ? { title } : {}),
    columns: columns.map(words),
    rows: rows.slice(0, TABLE_ROWS).map((r) => columns.map((c) => cellText(c, r[c]))),
    total,
  };
}

/** "Reading your invoices…" from the tables a query names. */
const TABLE_WORDS: Record<string, string> = {
  clients: 'customers', projects: 'jobs', sales_orders: 'sales', order_lines: 'sales', work_orders: 'work orders', appointments: 'appointments',
  schedule_tasks: 'schedule', payroll_entries: 'payroll', subcontractors: 'subs', price_items: 'price list',
  pay_applications: 'pay applications', change_orders: 'change orders', budget_lines: 'budgets', daily_logs: 'daily logs',
  punch_items: 'punch list', safety_incidents: 'safety reports', rfis: 'RFIs',
};
export function tablesIn(sql: string): string[] {
  const names = [...sql.matchAll(/\b(?:from|join)\s+"?([a-z][a-z0-9_]*)"?/gi)].map((m) => m[1]!.toLowerCase());
  return [...new Set(names)];
}
const thingsIn = (sql: string): string => {
  const things = [...new Set(tablesIn(sql).map((t) => TABLE_WORDS[t] ?? t.replace(/_/g, ' ')))];
  return things.length ? things.slice(0, 2).join(' and ') : 'records';
};

/* ------------------------------------------------------------ the tools */

interface Run {
  readonly content: unknown;
  readonly read?: WorkedRead;
  readonly table?: { rows: Record<string, unknown>[]; total: number };
  readonly did?: string;
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : null);
const int = (v: unknown, lo: number, hi: number, d: number): number => (typeof v === 'number' && Number.isInteger(v) ? Math.min(hi, Math.max(lo, v)) : d);
const input = (c: ThinkCall): Record<string, unknown> => (c.input && typeof c.input === 'object' && !Array.isArray(c.input) ? c.input as Record<string, unknown> : {});

/** The line shown while a tool runs. */
export function stepLine(call: ThinkCall): string {
  const i = input(call);
  switch (call.tool) {
    case 'records_tables': return 'Looking through your records…';
    case 'records_query': return `Reading your ${typeof i.sql === 'string' ? thingsIn(i.sql) : 'records'}…`;
    case 'business_answer': return 'Working out the numbers…';
    case 'calendar_events': return 'Checking your calendar…';
    case 'reminders': return 'Checking your reminders…';
    case 'unread_mail': return 'Reading your new mail…';
    case 'notes_search': return 'Searching your notes…';
    case 'add_reminder': return 'Adding it to your week…';
    case 'add_event': case 'add_note': return 'Asking you first…';
    default: return WORKING;
  }
}

async function runTool(call: ThinkCall, deps: WorkDeps): Promise<Run> {
  const i = input(call);
  const mac = deps.mac ?? null;
  const needMac = <K extends keyof Mac>(k: K): NonNullable<Mac[K]> => {
    const f = mac?.[k];
    if (!f) throw new Refused('That Mac app is not available here.');
    return f.bind(mac) as NonNullable<Mac[K]>;
  };
  switch (call.tool) {
    case 'records_tables': {
      const tables = await businessTables(deps.store);
      const counts = await scopedRead(deps.store, async (tx) => {
        if (!tables.length) return new Map<string, number>();
        const rows = await tx.query<{ t: string; n: number }>(tables.map((t) => `SELECT '${t.name}' AS t, count(*)::int AS n FROM "${t.name}"`).join(' UNION ALL '));
        return new Map(rows.map((r) => [r.t, Number(r.n)]));
      });
      return { content: tables.map((t) => ({ table: t.name, rows: counts.get(t.name) ?? 0, columns: t.columns })) };
    }
    case 'records_query': {
      const sql = checkedSelect(i.sql);
      const { rows, total } = await scopedRead(deps.store, async (tx) => {
        const got = await tx.query<Record<string, unknown>>(`SELECT * FROM (${sql}) AS morf_q LIMIT ${ROWS_BACK + 1}`);
        const n = got.length > ROWS_BACK ? Number((await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM (${sql}) AS morf_q`))[0]?.n ?? got.length) : got.length;
        return { rows: got.slice(0, ROWS_BACK), total: n };
      });
      const label = words(thingsIn(sql));
      return {
        content: { rows: rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? v.toISOString() : v]))), matched: total },
        read: { label, count: total, table: ownerTable(rows, total) },
        table: { rows, total },
      };
    }
    case 'business_answer': {
      const q = str(i.question, 300);
      if (!q) throw new Refused('question is required.');
      const outcome = await (deps.answer ?? ((question: string) => askBusiness(deps.store, question, { now: deps.now?.() })))(q);
      if (outcome.kind !== 'insight') return { content: { answered: false, note: 'None of the ready-made answers takes that wording. Read the records instead.' } };
      const insight: Insight = outcome.insight;
      return {
        content: { answered: true, said: insight.line, empty: insight.empty, data: insight.data },
        read: { label: insight.line, count: insight.proof?.recordCount ?? 0, ...(insight.proof ? { proof: insight.proof } : {}) },
      };
    }
    case 'calendar_events': {
      const events = await needMac('calendarEvents')(int(i.days_ahead, 1, 31, 7));
      return { content: events.slice(0, 40), read: { label: 'Your calendar', count: events.length } };
    }
    case 'reminders': {
      const items = (await needMac('reminders')()).filter((r) => !r.completed);
      return { content: items.slice(0, 40).map(({ id: _id, ...r }) => r), read: { label: 'Your reminders', count: items.length } };
    }
    case 'unread_mail': {
      const mail = await needMac('unreadMail')(int(i.limit, 1, 20, 10));
      return { content: mail, read: { label: 'Your unread mail', count: mail.length } };
    }
    case 'notes_search': {
      const q = str(i.query, 120);
      if (!q) throw new Refused('query is required.');
      const notes = await needMac('searchNotes')({ query: q, limit: 10 });
      return { content: notes.map(({ id: _id, ...n }) => n), read: { label: `Notes about “${q}”`, count: notes.length } };
    }
    case 'add_reminder': {
      const title = str(i.title, 200);
      if (!title) throw new Refused('title is required.');
      const day = str(i.day, 10);
      if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Refused('day must be YYYY-MM-DD.');
      if (deps.week) {
        // The owner's week in Morf, the same list "remind me…" fills; kept on this Mac, nothing to approve.
        if (!deps.week({ title, day: day ?? null })) return { content: { added: false, why: 'It could not be saved on this Mac.' } };
        return { content: { added: true, where: 'week' }, did: `Added to your week: ${title}${day ? ` (${dayText(day) ?? day})` : ''}` };
      }
      const body = str(i.notes, 1000) ?? undefined;
      const res = await needMac('createReminder')({ title, ...(body ? { body } : {}) });
      return res.ok ? { content: { added: true }, did: `Added to Reminders: ${title}` } : { content: { added: false, why: res.error ?? 'The owner said no.' } };
    }
    case 'add_event': {
      const title = str(i.title, 200);
      const start = str(i.start_iso, 40);
      const end = str(i.end_iso, 40);
      if (!title || !start || !end || Number.isNaN(Date.parse(start)) || Number.isNaN(Date.parse(end)) || Date.parse(end) < Date.parse(start)) {
        throw new Refused('title, start_iso and end_iso (ISO times, end after start) are required.');
      }
      const notes = str(i.notes, 1000) ?? undefined;
      const res = await needMac('createCalendarEvent')({ title, startIso: start, endIso: end, ...(notes ? { notes } : {}) });
      return res.ok ? { content: { added: true }, did: `Added to Calendar: ${title}` } : { content: { added: false, why: res.error ?? 'The owner said no.' } };
    }
    case 'add_note': {
      const title = str(i.title, 200);
      const body = str(i.body, 8000);
      if (!title || !body) throw new Refused('title and body are required.');
      const res = await needMac('createNote')({ title, body });
      return res.ok ? { content: { added: true }, did: `Added to Notes: ${title}` } : { content: { added: false, why: res.error ?? 'The owner said no.' } };
    }
    default:
      throw new Refused(`There is no tool called ${call.tool}.`);
  }
}

/** JSON for the model, cut to fit: long arrays lose rows from the end rather than turning into broken JSON. */
export function fit(content: unknown, max: number = THINK_LIMITS.resultChars): string {
  let text = JSON.stringify(content) ?? 'null';
  if (text.length <= max) return text;
  const rows = content && typeof content === 'object' && 'rows' in content && Array.isArray((content as { rows: unknown[] }).rows)
    ? (content as { rows: unknown[] }).rows : Array.isArray(content) ? content : null;
  if (rows) {
    for (let keep = rows.length - 1; keep >= 0; keep = Math.floor(keep * 0.7)) {
      const cut = Array.isArray(content) ? rows.slice(0, keep) : { ...(content as object), rows: rows.slice(0, keep), cut: `only the first ${keep} rows are shown` };
      text = JSON.stringify(cut);
      if (text.length <= max) return text;
      if (keep === 0) break;
    }
  }
  return JSON.stringify({ cut: true, start: text.slice(0, max - 200) });
}

/* ------------------------------------------------------------- figures */

const numbersIn = (text: string): number[] =>
  [...text.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ''))).filter((n) => Number.isFinite(n));

/** Every number in a figure appears in what the tools returned (to the cent), or the figure is not shown. */
export function backedBy(value: string, results: readonly string[]): boolean {
  const wanted = numbersIn(value);
  if (!wanted.length) return true;
  const have = results.flatMap(numbersIn);
  return wanted.every((w) => have.some((h) => Math.abs(h - w) < 0.005 || Math.round(h) === w || Math.round(h * 100) / 100 === w));
}

/* ----------------------------------------------------------------- loop */

export async function workItOut(question: string, deps: WorkDeps): Promise<WorkOutcome> {
  const asked = question.trim().slice(0, THINK_LIMITS.questionChars);
  if (!asked) return { kind: 'unavailable', reason: 'Ask SkimpCode something to work out.' };
  const messages: ThinkMessage[] = [{ role: 'user', content: asked }];
  const read: WorkedRead[] = [];
  const did: string[] = [];
  const tables: { rows: Record<string, unknown>[]; total: number }[] = [];
  const seen: string[] = [];
  let calls = 0;
  const step = (line: string) => { try { deps.onStep?.(line); } catch { /* the line is a courtesy */ } };

  const finish = (raw: unknown, text: string): WorkOutcome => {
    const i = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const say = str(i.say, 400) ?? str(text, 400);
    const note = str(i.note, 200);
    if (!say) return { kind: 'unavailable', reason: STOPPED };
    const figures = (Array.isArray(i.figures) ? i.figures : [])
      .map((f) => (f && typeof f === 'object' ? { label: str((f as Record<string, unknown>).label, 40), value: str((f as Record<string, unknown>).value, 40) } : null))
      .filter((f): f is WorkedFigure => !!f?.label && !!f.value && backedBy(f.value, seen))
      .map((f) => ({ label: f.label, value: figureText(f.value) }))
      .slice(0, 4);
    const t = i.table && typeof i.table === 'object' ? i.table as Record<string, unknown> : null;
    const picked = t && typeof t.query === 'number' ? tables[t.query] : undefined;
    const wanted = t?.columns;
    const columns = Array.isArray(wanted) ? wanted.filter((c): c is string => typeof c === 'string') : undefined;
    const table = picked && picked.rows.length ? ownerTable(picked.rows, picked.total, str(t?.title, 60) ?? undefined, columns) : undefined;
    return { kind: 'worked', worked: { question: asked, say, figures, ...(table ? { table } : {}), ...(note ? { note } : {}), read, did, asOf: (deps.now?.() ?? new Date()).toISOString() } };
  };

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    step(turn === 0 ? WORKING : 'Thinking…');
    let reply: ThinkReply;
    try {
      reply = await deps.think({ messages, ...(deps.timeZone ? { timeZone: deps.timeZone } : {}) });
    } catch {
      reply = { ok: false, reason: STOPPED };
    }
    if (!reply.ok) return { kind: 'unavailable', reason: reply.reason, ...(reply.code ? { code: reply.code } : {}) };
    const show = reply.calls.find((c) => c.tool === SHOW_TOOL);
    if (show) return finish(show.input, reply.text);
    if (!reply.calls.length) return finish(null, reply.text);

    const now = reply.calls.slice(0, Math.max(0, MAX_CALLS - calls));
    if (!now.length) break;
    calls += now.length;
    messages.push({ role: 'assistant', content: reply.text.slice(0, 4000), calls: now });
    const results: { id: string; tool: string; ok: boolean; content: string }[] = [];
    for (const call of now) {
      step(stepLine(call));
      try {
        const run = await runTool(call, deps);
        const content = fit(run.content);
        seen.push(content);
        if (run.read) read.push(run.read);
        if (run.table) tables.push(run.table);
        if (run.did) did.push(run.did);
        results.push({ id: call.id, tool: call.tool, ok: true, content });
      } catch (e) {
        // A refusal or a failed read goes back to the model to fix; it never reaches the owner as an error.
        const why = e instanceof Refused ? e.message : `That did not work: ${e instanceof Error ? e.message : 'unknown error'}`.slice(0, 500);
        results.push({ id: call.id, tool: call.tool, ok: false, content: JSON.stringify({ error: why }) });
      }
    }
    // The last turn is the last: say so with the results, so the model answers with what it has.
    if (turn === MAX_TURNS - 2 || calls >= MAX_CALLS) {
      const last = results[results.length - 1]!;
      results[results.length - 1] = { ...last, content: fit({ result: JSON.parse(last.content), morf: 'No more steps: call show_answer now with what you have.' }) };
    }
    messages.push({ role: 'tool', results });
  }
  return { kind: 'unavailable', reason: STOPPED };
}

/** The app's think: main's `morph:think`, or none (a browser, a test). */
export function bridgeThink(): Think | null {
  const views = typeof window === 'undefined' ? undefined : window.wholestackViews;
  return views?.think ? (ask) => views.think!(ask) : null;
}

export function bridgeMac(): Mac | null {
  return typeof window === 'undefined' ? null : window.wholestackNativeMac ?? null;
}
