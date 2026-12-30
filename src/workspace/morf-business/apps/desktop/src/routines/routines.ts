/**
 * Watch once, then do it (owner, 2026-11-18: "morf should be able to use the tools and create them for you after seeing
 * you do it once"). While the owner works in a maker (invoice, schedule, payroll), each step they take is recorded in
 * that maker's own action vocabulary (InvoiceAct, ScheduleAct, …). When the work ends the way that kind of work ends
 * (the invoice is issued, the week posted, the period paid), Morf offers once to keep it. A kept ROUTINE is the same
 * steps with what changes each time (the customer, the week, the pay period) turned into inputs; Morf can run it again
 * from a button or from words ("invoice Rivera like last time"), and it shows as the owner's own tool.
 *
 * A routine is data, never code: only acts its maker already knows run, through that maker's own executor. Steps that
 * reach other people (email, text, posting to staff) always stop for the owner's press, even inside a routine.
 */

export type RoutineTool = 'invoice' | 'schedule' | 'payroll';
export const ROUTINE_TOOLS: readonly RoutineTool[] = ['invoice', 'schedule', 'payroll'];

/** One step, as the maker's own act: `{ kind: 'style', style: 'classic' }`. Values are plain JSON. */
export type Act = { readonly kind: string } & { readonly [key: string]: Json };
export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json };

/** Where an input goes inside a step: the whole value, or a piece of a sentence ("bill to {customer}"). */
export interface Slot { readonly $input: string }

export interface RoutineInput {
  readonly id: string;
  /** What the owner is asked: "Customer". */
  readonly label: string;
  /** What it was the time Morf watched: "Rivera Plumbing". */
  readonly example: string;
}

export interface Routine {
  readonly id: string;
  readonly tool: RoutineTool;
  readonly name: string;
  /** The steps, with inputs as slots (a Slot value, or "{input}" inside a string). */
  readonly steps: readonly Act[];
  readonly inputs: readonly RoutineInput[];
  readonly createdAt: number;
  readonly runs: number;
  readonly lastRunAt?: number;
}

/** What a maker tells the recorder about one session: the things that will change next time, and their names. */
export interface WatchContext {
  readonly tool: RoutineTool;
  /** input id → { label, value now }: e.g. customer → { label: 'Customer', value: 'Rivera Plumbing' }. */
  readonly inputs: Readonly<Record<string, { readonly label: string; readonly value: string }>>;
}

/** Per tool: which act ends a piece of work, which acts are just looking, and which reach other people. */
export interface ToolRules {
  /** The session is worth keeping once one of these happens. */
  readonly finishes: readonly string[];
  /** Never part of a routine (opening, undo, discard). */
  readonly ignore: readonly string[];
  /** Run only after the owner presses Go in the routine (email, text, post to the staff board). */
  readonly asksFirst: readonly string[];
  /** What the routine is called, from its steps: "Invoice {customer} · classic · email". */
  name(steps: readonly Act[], inputs: readonly RoutineInput[]): string;
}

export const MAX_ROUTINES = 200;
export const MAX_STEPS = 60;
const MAX_TEXT = 2_000;

/* ------------------------------------------------------------------ watching */

export interface Session {
  readonly context: WatchContext;
  readonly steps: readonly Act[];
}

export function watch(context: WatchContext): Session {
  return { context, steps: [] };
}

/** One more thing the owner did. Looking-only acts are not kept; the same act twice in a row counts once. */
export function record(session: Session, act: Act, rules: ToolRules): Session {
  if (rules.ignore.includes(act.kind) || session.steps.length >= MAX_STEPS) return session;
  const last = session.steps[session.steps.length - 1];
  if (last && JSON.stringify(last) === JSON.stringify(act)) return session;
  return { ...session, steps: [...session.steps, act] };
}

/** The session is done when it reached a finishing act and did something besides it. */
export function finished(session: Session, rules: ToolRules): boolean {
  return session.steps.some((s) => rules.finishes.includes(s.kind)) && session.steps.length >= 2;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replace what the owner typed for an input with its slot, so the routine works for the next customer. */
function generalize(value: Json, inputs: WatchContext['inputs']): Json {
  if (typeof value === 'string') {
    for (const [id, { value: was }] of Object.entries(inputs)) {
      if (!was.trim()) continue;
      if (value === was) return { $input: id };
    }
    let out = value;
    for (const [id, { value: was }] of Object.entries(inputs)) {
      if (was.trim().length < 2) continue;
      out = out.replace(new RegExp(`\\b${escapeRe(was)}\\b`, 'gi'), `{${id}}`);
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((v) => generalize(v, inputs));
  if (value && typeof value === 'object') {
    const o: Record<string, Json> = {};
    for (const [k, v] of Object.entries(value)) o[k] = generalize(v as Json, inputs);
    return o;
  }
  return value;
}

/** The routine Morf offers after watching once, or null when there is nothing worth keeping. */
export function routineFrom(session: Session, rules: ToolRules, now: number, id: string): Routine | null {
  if (!finished(session, rules)) return null;
  const steps = session.steps.map((s) => generalize(s, session.context.inputs) as Act);
  const used = new Set<string>();
  const scan = (v: Json): void => {
    if (typeof v === 'string') for (const m of v.matchAll(/\{([a-z][a-z0-9_]*)\}/gi)) used.add(m[1]!);
    else if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === 'object') {
      if (typeof (v as unknown as Partial<Slot>).$input === 'string') used.add((v as unknown as Slot).$input);
      else Object.values(v).forEach((x) => scan(x as Json));
    }
  };
  steps.forEach((s) => scan(s));
  const inputs: RoutineInput[] = Object.entries(session.context.inputs)
    .filter(([key]) => used.has(key))
    .map(([key, v]) => ({ id: key, label: v.label, example: v.value }));
  return { id, tool: session.context.tool, name: rules.name(steps, inputs).slice(0, 120), steps, inputs, createdAt: now, runs: 0 };
}

/** Same steps (ignoring what changes) = the same routine: offered once, never twice. */
export function sameRoutine(a: Pick<Routine, 'tool' | 'steps'>, b: Pick<Routine, 'tool' | 'steps'>): boolean {
  return a.tool === b.tool && JSON.stringify(a.steps) === JSON.stringify(b.steps);
}

/* ------------------------------------------------------------------ running */

/** The steps for these inputs. Throws when an input is missing. */
export function fill(routine: Routine, values: Readonly<Record<string, string>>): Act[] {
  for (const input of routine.inputs) {
    if (!values[input.id]?.trim()) throw new Error(`Say the ${input.label.toLowerCase()} first.`);
  }
  const put = (v: Json): Json => {
    if (typeof v === 'string') return v.replace(/\{([a-z][a-z0-9_]*)\}/gi, (whole, key: string) => values[key]?.trim() ?? whole);
    if (Array.isArray(v)) return v.map(put);
    if (v && typeof v === 'object') {
      if (typeof (v as unknown as Partial<Slot>).$input === 'string') return values[(v as unknown as Slot).$input]!.trim();
      const o: Record<string, Json> = {};
      for (const [k, x] of Object.entries(v)) o[k] = put(x as Json);
      return o;
    }
    return v;
  };
  return routine.steps.map((s) => put(s) as Act);
}

export interface RunReport {
  readonly ok: boolean;
  /** What happened, one line per step that ran. */
  readonly said: readonly string[];
  /** Why it stopped, when it did. */
  readonly stopped?: string;
}

export interface Executor {
  /** Does one act in the maker, exactly as if the owner had said or pressed it. */
  run(act: Act): Promise<{ ok: boolean; say: string }>;
  /** A step that reaches other people: true only when the owner pressed Go. */
  confirm(act: Act): Promise<boolean>;
}

/** Runs the routine's steps in order; stops at the first one that does not work or that the owner holds back. */
export async function runRoutine(routine: Routine, values: Readonly<Record<string, string>>, rules: ToolRules, exec: Executor): Promise<RunReport> {
  let steps: Act[];
  try { steps = fill(routine, values); }
  catch (error) { return { ok: false, said: [], stopped: error instanceof Error ? error.message : String(error) }; }
  const said: string[] = [];
  for (const act of steps) {
    if (rules.asksFirst.includes(act.kind) && !(await exec.confirm(act))) {
      return { ok: false, said, stopped: 'You held that step back. Everything before it is done.' };
    }
    let result: { ok: boolean; say: string };
    try { result = await exec.run(act); }
    catch (error) { result = { ok: false, say: error instanceof Error ? error.message : String(error) }; }
    if (result.say) said.push(result.say.slice(0, MAX_TEXT));
    if (!result.ok) return { ok: false, said, stopped: result.say || 'That step did not work.' };
  }
  return { ok: true, said };
}

export function ranOnce(routine: Routine, now: number): Routine {
  return { ...routine, runs: routine.runs + 1, lastRunAt: now };
}

/* ------------------------------------------------------------------ words */

/** "invoice Rivera like last time", "do Monday invoice for Rivera", "same as last time for next week". */
export function routineInWords(words: string, routines: readonly Routine[], tool?: RoutineTool): { routine: Routine; values: Record<string, string> } | null {
  const said = words.replace(/[’‘]/g, "'").trim();
  const mine = routines.filter((r) => !tool || r.tool === tool);
  if (!mine.length) return null;
  // By name: "run|do <name> (for X)".
  for (const r of mine) {
    const name = escapeRe(r.name.toLowerCase().replace(/\{[^}]+\}/g, '').replace(/\s*·\s*/g, ' ').trim());
    if (name.length >= 3 && new RegExp(`\\b(?:run|do|use)\\s+(?:the\\s+|my\\s+)?${name}\\b`, 'i').test(said.toLowerCase().replace(/\s*·\s*/g, ' '))) {
      return withValues(r, said);
    }
  }
  // "like last time" / "same as last time" / "the usual": the newest routine for this tool.
  if (/\b(?:like|same as)\s+(?:last|the last)\s+time\b|\bthe usual\b|\bsame way\b/i.test(said)) {
    const newest = [...mine].sort((a, b) => (b.lastRunAt ?? b.createdAt) - (a.lastRunAt ?? a.createdAt))[0]!;
    return withValues(newest, said);
  }
  return null;
}

function withValues(routine: Routine, said: string): { routine: Routine; values: Record<string, string> } {
  const values: Record<string, string> = {};
  if (routine.inputs.length === 1) {
    const only = routine.inputs[0]!;
    const m = /\bfor\s+(.+?)(?:\s+(?:like|same as)\s+(?:last|the last)\s+time|\s+the usual|\s+same way)?[.!?]*$/i.exec(said)
      ?? /^(?:invoice|bill|schedule|pay)\s+(.+?)\s+(?:like|same as)\s+(?:last|the last)\s+time/i.exec(said);
    if (m?.[1]?.trim()) values[only.id] = m[1].trim();
  }
  return { routine, values };
}

/* ------------------------------------------------------------------ keeping */

export const routinesKey = (scope: string): string => `morf.routines.v1:${scope || 'own'}`;
type Reader = Pick<Storage, 'getItem'> | null;
type Writer = Pick<Storage, 'getItem' | 'setItem'> | null;

const isJson = (v: unknown, depth = 0): v is Json => {
  if (depth > 8) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return typeof v !== 'string' || v.length <= MAX_TEXT;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.length <= 200 && v.every((x) => isJson(x, depth + 1));
  if (typeof v === 'object') return Object.keys(v as object).length <= 50 && Object.values(v as object).every((x) => isJson(x, depth + 1));
  return false;
};

/** The routines kept on this Mac for this business. A bad entry is dropped, never the list. */
export function loadRoutines(storage: Reader, scope: string): Routine[] {
  let raw: unknown;
  try { raw = JSON.parse(storage?.getItem(routinesKey(scope)) ?? '[]'); } catch { return []; }
  return parseRoutines(raw);
}

/** Routines from saved JSON (this Mac's storage, or a kept tool's version in the business store). */
export function parseRoutines(raw: unknown): Routine[] {
  if (!Array.isArray(raw)) return [];
  const out: Routine[] = [];
  for (const item of raw.slice(-MAX_ROUTINES)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(r.id)) continue;
    if (!ROUTINE_TOOLS.includes(r.tool as RoutineTool) || typeof r.name !== 'string' || !r.name.trim()) continue;
    if (!Array.isArray(r.steps) || !r.steps.length || r.steps.length > MAX_STEPS) continue;
    if (!r.steps.every((s) => isJson(s) && s !== null && typeof s === 'object' && !Array.isArray(s) && typeof (s as { kind?: unknown }).kind === 'string')) continue;
    const inputs = Array.isArray(r.inputs) ? r.inputs.filter((i): i is RoutineInput => !!i && typeof i === 'object' && typeof (i as RoutineInput).id === 'string' && typeof (i as RoutineInput).label === 'string' && typeof (i as RoutineInput).example === 'string') : [];
    out.push({
      id: r.id, tool: r.tool as RoutineTool, name: r.name.slice(0, 120), steps: r.steps as Act[], inputs,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : 0, runs: typeof r.runs === 'number' && r.runs >= 0 ? Math.floor(r.runs) : 0,
      ...(typeof r.lastRunAt === 'number' ? { lastRunAt: r.lastRunAt } : {}),
    });
  }
  return out;
}

/** False when this Mac would not keep it. */
export function saveRoutines(storage: Writer, scope: string, routines: readonly Routine[]): boolean {
  if (!storage) return false;
  try { storage.setItem(routinesKey(scope), JSON.stringify(routines.slice(-MAX_ROUTINES))); return true; } catch { return false; }
}

/** Keep a routine (a new one, or an edit of one with the same id). A copy of an existing routine is not added twice. */
export function keepRoutine(list: readonly Routine[], routine: Routine): Routine[] {
  const at = list.findIndex((r) => r.id === routine.id);
  if (at >= 0) return list.map((r, i) => (i === at ? routine : r));
  if (list.some((r) => sameRoutine(r, routine))) return [...list];
  return [...list, routine];
}

export function dropRoutine(list: readonly Routine[], id: string): Routine[] {
  return list.filter((r) => r.id !== id);
}

export function renameRoutine(list: readonly Routine[], id: string, name: string): Routine[] {
  const clean = name.trim().slice(0, 120);
  return clean ? list.map((r) => (r.id === id ? { ...r, name: clean } : r)) : [...list];
}
