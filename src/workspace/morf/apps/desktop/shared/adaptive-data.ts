// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The data port the Adaptive Workspace reads and writes through.
 *
 * A generated app's adapter implements `WorkspaceDataPort`; until one is wired, the labeled
 * fixture port below answers (`dataKind: 'fixture'`, shown as "Sample data" in the UI).
 * Rows are fetched fresh on every render and never persisted with a workspace.
 * Every call names the project (the tenant) and the actor; a port must refuse the rest.
 */
import type { EntityCapability, Filter, FieldFilter, ProjectCapabilities } from './adaptive-workspace.js';

export type Row = Readonly<Record<string, string | number | null>>;
export type Role = 'owner' | 'staff' | 'viewer';
export interface Actor { readonly userId: string; readonly role: Role }

export class DataError extends Error {
  constructor(readonly code: 'FORBIDDEN' | 'NOT_BUILT' | 'TENANT' | 'FAILED' | 'INVALID', message: string) { super(message); }
}

export type Authorize = (req: MutationRequest) => Promise<boolean | string>;
export interface MutationRequest { readonly entity: string; readonly id: string; readonly operation: string; readonly value: string }
export interface WorkspaceDataPort {
  capabilities(projectId: string, actor: Actor): ProjectCapabilities;
  query(projectId: string, actor: Actor, entity: string): Promise<readonly Row[]>;
  /** Business mutation. `authorize` is the Volition gate: true grants, a string is the refusal reason, false a bare refusal. */
  mutate(projectId: string, actor: Actor, req: MutationRequest, authorize: Authorize): Promise<Row>;
  /** Ports that discover their capabilities over the network load them here before `capabilities` is read. */
  refresh?(projectId: string, actor: Actor): Promise<void>;
}

// ── Filtering ───────────────────────────────────────────────────────────────

const cmp = (a: unknown, b: unknown): number => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a ?? '').localeCompare(String(b ?? '')));

export function matchField(row: Row, f: FieldFilter, now: Date): boolean {
  const v = row[f.field];
  switch (f.op) {
    case 'eq': return String(v).toLowerCase() === String(f.value).toLowerCase();
    case 'gt': return v !== null && v !== undefined && cmp(v, f.value) > 0;
    case 'lt': return v !== null && v !== undefined && cmp(v, f.value) < 0;
    case 'contains': return String(v ?? '').toLowerCase().includes(String(f.value).toLowerCase());
    case 'within': return v !== null && v !== undefined && withinPeriod(String(v), String(f.value), now);
  }
}

export function weekBounds(now: Date): { start: Date; end: Date } {
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const end = new Date(start); end.setDate(end.getDate() + 7);
  return { start, end };
}

export function withinPeriod(iso: string, period: string, now: Date): boolean {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return false;
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  const shift = period === 'today' ? 0 : period === 'tomorrow' ? 1 : period === 'yesterday' ? -1 : null;
  if (shift !== null) {
    // Calendar days, not 24-hour offsets: a daylight-saving change must not move the boundary.
    const start = new Date(day); start.setDate(start.getDate() + shift);
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return t >= start.getTime() && t < end.getTime();
  }
  if (period === 'week') { const w = weekBounds(now); return t >= w.start.getTime() && t < w.end.getTime(); }
  if (period === 'upcoming') return t >= now.getTime();
  return false;
}

/** Apply filters to rows of `entity`; `related` supplies the other entities for `has` filters. */
export function applyFilters(rows: readonly Row[], entity: string, filters: readonly Filter[], related: Readonly<Record<string, readonly Row[]>>, caps: ProjectCapabilities, now: Date): Row[] {
  return rows.filter((row) => filters.every((f) => {
    if (f.kind === 'field') return f.field in (caps.entities[entity]?.fields ?? {}) ? matchField(row, f, now) : true;
    const other = related[f.entity] ?? [];
    const fk = Object.entries(caps.entities[f.entity]?.relations ?? {}).find(([, target]) => target === entity)?.[0];
    if (!fk) return false;
    return other.some((o) => String(o[fk]) === String(row.id) && f.where.every((w) => matchField(o, w, now)));
  }));
}

/** Entities a set of filters reaches into, so a caller fetches only those. */
export const relatedEntities = (filters: readonly Filter[]): string[] => [...new Set(filters.flatMap((f) => (f.kind === 'has' ? [f.entity] : [])))];

// ── Labeled fixture port ────────────────────────────────────────────────────

const E = (label: string, fields: EntityCapability['fields'], operations: string[] = [], relations: Record<string, string> = {}): EntityCapability => ({ label, fields, read: true, operations, relations });

export const FIXTURE_ENTITIES: Readonly<Record<string, EntityCapability>> = {
  customer: E('Customers', { id: 'string', name: 'string', email: 'string' }),
  appointment: E('Appointments', { id: 'string', customerId: 'string', staff: 'string', title: 'string', start: 'date', status: 'enum' }, ['reschedule'], { customerId: 'customer' }),
  quote: E('Quotes', { id: 'string', customerId: 'string', title: 'string', amount: 'number', status: 'enum' }, ['setStatus'], { customerId: 'customer' }),
  deal: E('Deals', { id: 'string', customerId: 'string', title: 'string', value: 'number', stage: 'enum' }, ['moveStage'], { customerId: 'customer' }),
  task: E('Tasks', { id: 'string', title: 'string', due: 'date', status: 'enum' }),
};

export const DEAL_STAGES = ['lead', 'qualified', 'proposal', 'won'] as const;

type Tables = Record<string, Row[]>;
export type FixtureSeed = Readonly<Record<string, Tables>>;

/** Sample rows for one project, anchored on `now` so "today" and "this week" always have content. */
export function sampleTables(now: Date): Tables {
  const at = (dayOffset: number, hour: number) => { const d = new Date(now); d.setHours(hour, 0, 0, 0); d.setDate(d.getDate() + dayOffset); return d.toISOString(); };
  const mon = weekBounds(now).start;
  const thisWeek = (n: number, hour: number) => { const d = new Date(mon); d.setDate(d.getDate() + n); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
  return {
    customer: [
      { id: 'c1', name: 'Marta Okafor', email: 'marta@example.test' }, { id: 'c2', name: 'Dev Patel', email: 'dev@example.test' },
      { id: 'c3', name: 'Ines Romero', email: 'ines@example.test' }, { id: 'c4', name: 'Tomas Lund', email: 'tomas@example.test' },
    ],
    appointment: [
      { id: 'a1', customerId: 'c1', staff: 'Jo', title: 'Kitchen measure', start: at(0, 9), status: 'confirmed' },
      { id: 'a2', customerId: 'c2', staff: 'Sam', title: 'Site visit', start: at(0, 13), status: 'confirmed' },
      { id: 'a3', customerId: 'c3', staff: 'Jo', title: 'Install', start: thisWeek(4, 10), status: 'pending' },
      { id: 'a4', customerId: 'c4', staff: 'Sam', title: 'Follow-up', start: at(14, 11), status: 'confirmed' },
    ],
    quote: [
      { id: 'q1', customerId: 'c1', title: 'Kitchen remodel', amount: 8400, status: 'open' },
      { id: 'q2', customerId: 'c2', title: 'Deck repair', amount: 2300, status: 'open' },
      { id: 'q3', customerId: 'c3', title: 'Bath retile', amount: 5600, status: 'accepted' },
      { id: 'q4', customerId: 'c4', title: 'Fence', amount: 4100, status: 'open' },
    ],
    deal: [
      { id: 'd1', customerId: 'c1', title: 'Kitchen remodel', value: 8400, stage: 'proposal' },
      { id: 'd2', customerId: 'c2', title: 'Deck repair', value: 2300, stage: 'qualified' },
      { id: 'd3', customerId: 'c4', title: 'Fence', value: 4100, stage: 'lead' },
      { id: 'd4', customerId: 'c3', title: 'Bath retile', value: 5600, stage: 'won' },
    ],
    task: [{ id: 't1', title: 'Order cabinet samples', due: at(1, 12), status: 'open' }],
  };
}

export interface FixturePortOptions {
  /** project id -> tables. A project absent here has no fixture app: every call is NOT_BUILT. */
  readonly projects?: FixtureSeed;
  /** Lazily provides tables for a project this port has not seen; null means no such app (tenant refused). */
  readonly seed?: (projectId: string) => Tables | null;
  /** Entities left out of the "app" (to model a capability that has not been built). */
  readonly omit?: readonly string[];
  /** Make a call fail (tests: failed data queries). */
  readonly failQuery?: (entity: string) => boolean;
}

export function createFixturePort(opts: FixturePortOptions): WorkspaceDataPort {
  const tables = new Map<string, Tables>(Object.entries(opts.projects ?? {}).map(([k, v]) => [k, structuredClone(v) as Tables]));
  const must = (projectId: string): Tables => {
    let t = tables.get(projectId);
    if (!t) {
      const seeded = opts.seed?.(projectId);
      if (!seeded) throw new DataError('TENANT', 'No data for this project.');
      t = structuredClone(seeded) as Tables;
      tables.set(projectId, t);
    }
    return t;
  };
  return {
    capabilities(projectId, actor) {
      must(projectId);
      const entities: Record<string, EntityCapability> = {};
      for (const [name, cap] of Object.entries(FIXTURE_ENTITIES)) {
        if (opts.omit?.includes(name)) continue;
        // Staff cannot read deals; viewers cannot mutate.
        entities[name] = { ...cap, read: !(name === 'deal' && actor.role === 'staff'), operations: actor.role === 'viewer' ? [] : cap.operations };
      }
      return { projectId, dataKind: 'fixture', entities };
    },
    async query(projectId, actor, entity) {
      const t = must(projectId);
      const cap = this.capabilities(projectId, actor).entities[entity];
      if (!cap) throw new DataError('NOT_BUILT', `${entity} is not built in this app.`);
      if (!cap.read) throw new DataError('FORBIDDEN', `You do not have access to ${cap.label}.`);
      if (opts.failQuery?.(entity)) throw new DataError('FAILED', `${cap.label} could not be loaded.`);
      return (t[entity] ?? []).map((r) => ({ ...r }));
    },
    async mutate(projectId, actor, req, authorize) {
      const t = must(projectId);
      const cap = this.capabilities(projectId, actor).entities[req.entity];
      if (!cap) throw new DataError('NOT_BUILT', `${req.entity} is not built in this app.`);
      if (!cap.read || !cap.operations.includes(req.operation)) throw new DataError('FORBIDDEN', 'That change is not allowed for you.');
      const row = (t[req.entity] ?? []).find((r) => r.id === req.id);
      if (!row) throw new DataError('INVALID', 'That record no longer exists.');
      const verdict = await authorize(req);
      if (verdict !== true) throw new DataError('FORBIDDEN', typeof verdict === 'string' ? verdict : 'Volition did not approve this change.');
      const field = req.operation === 'moveStage' ? 'stage' : req.operation === 'setStatus' ? 'status' : 'start';
      const idx = t[req.entity]!.indexOf(row);
      const next = { ...row, [field]: req.value };
      t[req.entity]![idx] = next;
      return { ...next };
    },
  };
}
