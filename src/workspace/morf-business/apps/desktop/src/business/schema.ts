/**
 * Business definitions (owner, 2026-11-11: "expanding Morf beyond Plumbline so it can adapt to many different types of
 * businesses"). A definition is what Morf knows about one business: who it is, which shared capabilities it uses, what it
 * calls things, the extra fields and rules its records carry, how its work moves between states, which metrics mean
 * something for it, where each kind of record is kept, the workspaces it starts with, and the policies the owner set (or
 * has not set yet). It is data, versioned and validated: a proposal from words or from AI is only ever adopted through
 * `validateDefinition`, which keeps it to the capabilities and entities that exist.
 *
 * Stable ids everywhere: an entity is `booking` whatever the owner calls it ("appointment", "visit"), so renaming never
 * touches a record.
 */

export const DEFINITION_VERSION = 1;

/**
 * The shared capabilities. `implemented: false` ones are named so a proposal can say "not yet" honestly; they can never be
 * enabled.
 */
export const CAPABILITIES = {
  customers: { label: 'Customers', implemented: true, entities: ['customer'], describe: 'People and organizations the business serves.' },
  scheduling: { label: 'Appointments', implemented: true, entities: ['service', 'resource', 'booking'], describe: 'Services with durations, who can do them and when, and bookings that never overlap.' },
  projects: { label: 'Projects', implemented: true, entities: ['project', 'milestone'], describe: 'Projects with milestones, dates and assignments; progress, invoicing and payment kept apart.' },
  fieldJobs: { label: 'Jobs', implemented: true, entities: ['job'], describe: 'Field jobs with their schedule, inspections and crew (read from the business store).' },
  invoicing: { label: 'Invoices', implemented: true, entities: ['invoice'], describe: 'Invoice drafts, issued invoices and payments recorded against them.' },
  catalog: { label: 'Products', implemented: true, entities: ['product'], describe: 'Products and their variants, with stock on hand.' },
  orders: { label: 'Orders', implemented: true, entities: ['order'], describe: 'Orders with quantities checked against stock, fulfillment and payment kept apart.' },
  receivables: { label: 'Money owed', implemented: true, entities: [], describe: 'Who owes what, from issued invoices (and pay applications where the records hold them).' },
  reporting: { label: 'Business questions', implemented: true, entities: [], describe: 'Named metrics with their period, scope and source.' },
  quotes: { label: 'Quotes', implemented: false, entities: ['quote'], describe: 'Quotes and estimates.' },
  leads: { label: 'Leads', implemented: false, entities: ['lead'], describe: 'Leads and opportunities.' },
  recurring: { label: 'Recurring visits', implemented: false, entities: [], describe: 'Visits that repeat on a schedule.' },
  team: { label: 'Team assignments', implemented: false, entities: [], describe: 'Assigning people to work beyond bookings and milestones.' },
  messaging: { label: 'Messages to customers', implemented: false, entities: [], describe: 'Messages sent to customers from the business.' },
} as const;
export type CapabilityId = keyof typeof CAPABILITIES;
export const CAPABILITY_IDS = Object.keys(CAPABILITIES) as CapabilityId[];
export const isImplemented = (id: CapabilityId): boolean => CAPABILITIES[id].implemented;

/** Every entity a capability can bring, by its stable id. */
export const ENTITY_IDS = ['customer', 'service', 'resource', 'booking', 'project', 'milestone', 'job', 'invoice', 'product', 'order', 'quote', 'lead'] as const;
export type EntityId = (typeof ENTITY_IDS)[number];

/** A field the business adds to an entity (a salon's "allergies" on a customer). Kept as text, number, date or yes/no. */
export interface FieldExtension { readonly id: string; readonly label: string; readonly type: 'text' | 'number' | 'date' | 'boolean'; readonly required: boolean }

/** Where an entity's authoritative records live. */
export type SourceOfTruth =
  /** Morf's own business storage on this Mac. */
  | { readonly kind: 'morf' }
  /** The business's own store, read through an adapter (Plumbline's records); `writes` lists the operations it accepts. */
  | { readonly kind: 'store'; readonly reads: readonly string[]; readonly writes: readonly string[] }
  /** A connected application; only the listed reads and writes are supported, whatever else the app can do. */
  | { readonly kind: 'connected'; readonly connector: string; readonly reads: readonly string[]; readonly writes: readonly string[] }
  /** A labeled demonstration data set, never live data. */
  | { readonly kind: 'demo'; readonly label: string };

/**
 * Policies Morf must not invent (owner: "Do not invent tax rules, payment terms, cancellation policies, or financial
 * definitions"). Null is "not set", shown as such, and never guessed at.
 */
export interface Policies {
  /** Days from issue to due on a new invoice. */
  readonly paymentTermsDays: number | null;
  /** Percent; null until the owner says. */
  readonly taxRate: number | null;
  /** Hours before a booking within which cancelling is late; null: no policy set. */
  readonly cancellationHours: number | null;
  /** IANA time zone bookings and days are read in. */
  readonly timeZone: string;
  readonly currency: string;
  /** Which figure "revenue" means for this business, when the owner chose one. */
  readonly revenueMeans: 'invoiced' | 'collected' | null;
}

export interface WorkspaceTemplate { readonly id: string; readonly name: string; readonly cards: readonly string[] }

export interface BusinessDefinition {
  readonly version: number;
  readonly id: string;
  readonly name: string;
  /** The starting configuration it came from (`field-service`, `appointments`…) or `custom`. */
  readonly template: string;
  /** What the owner said about it, kept so setup can use it instead of asking again. */
  readonly description: string;
  readonly capabilities: readonly CapabilityId[];
  /** Visible names for the stable entity ids, singular and plural. */
  readonly terms: Readonly<Partial<Record<EntityId, { readonly one: string; readonly many: string }>>>;
  readonly fields: Readonly<Partial<Record<EntityId, readonly FieldExtension[]>>>;
  readonly sources: Readonly<Partial<Record<EntityId, SourceOfTruth>>>;
  readonly policies: Policies;
  readonly metrics: readonly string[];
  readonly workspaces: readonly WorkspaceTemplate[];
  /** Assumptions Morf made while proposing it, shown so the owner can change them. */
  readonly assumptions: readonly string[];
}

export type Checked<T> = { readonly ok: true; readonly value: T; readonly notes: readonly string[] } | { readonly ok: false; readonly problems: readonly string[] };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const isZone = (z: string): boolean => { try { new Intl.DateTimeFormat('en-US', { timeZone: z }); return true; } catch { return false; } };
const DEFAULT_TERMS: Readonly<Record<EntityId, { one: string; many: string }>> = {
  customer: { one: 'customer', many: 'customers' }, service: { one: 'service', many: 'services' }, resource: { one: 'staff member', many: 'staff' },
  booking: { one: 'booking', many: 'bookings' }, project: { one: 'project', many: 'projects' }, milestone: { one: 'milestone', many: 'milestones' },
  job: { one: 'job', many: 'jobs' }, invoice: { one: 'invoice', many: 'invoices' }, product: { one: 'product', many: 'products' },
  order: { one: 'order', many: 'orders' }, quote: { one: 'quote', many: 'quotes' }, lead: { one: 'lead', many: 'leads' },
};
/** The name the business uses for an entity. */
export const term = (def: Pick<BusinessDefinition, 'terms'>, entity: EntityId, many = false): string => {
  const t = def.terms[entity] ?? DEFAULT_TERMS[entity];
  return many ? t.many : t.one;
};

/** Capabilities another needs to make sense: orders need products; receivables need invoices or field jobs. */
const REQUIRES: Partial<Record<CapabilityId, readonly CapabilityId[]>> = {
  orders: ['catalog', 'customers'],
  scheduling: ['customers'],
  projects: ['customers'],
};

/**
 * The one gate every definition passes, from a preset, a proposal, a hand edit or AI: only implemented capabilities, known
 * entities and field types, a real time zone and currency, metrics that exist and whose capabilities are on, sources for
 * entities in use. Problems block it; notes say what was fixed on the way (a capability's prerequisite added).
 */
export function validateDefinition(raw: unknown, knownMetrics: readonly string[]): Checked<BusinessDefinition> {
  const problems: string[] = [];
  const notes: string[] = [];
  if (!isRecord(raw)) return { ok: false, problems: ['It is not a business definition.'] };
  const id = str(raw.id, 60);
  if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id)) problems.push('It needs an id of lowercase letters, numbers and dashes.');
  const name = str(raw.name, 80);
  if (!name) problems.push('It needs a name.');
  const caps: CapabilityId[] = [];
  for (const c of Array.isArray(raw.capabilities) ? raw.capabilities : []) {
    if (typeof c !== 'string' || !(c in CAPABILITIES)) { problems.push(`There is no capability called "${String(c)}".`); continue; }
    const cap = c as CapabilityId;
    if (!isImplemented(cap)) { problems.push(`${CAPABILITIES[cap].label} is not built yet, so it can't be turned on.`); continue; }
    if (!caps.includes(cap)) caps.push(cap);
  }
  for (const cap of [...caps]) for (const need of REQUIRES[cap] ?? []) if (!caps.includes(need)) { caps.push(need); notes.push(`${CAPABILITIES[need].label} turned on: ${CAPABILITIES[cap].label} needs it.`); }
  if (!caps.length) problems.push('It needs at least one capability.');
  const inUse = new Set<EntityId>(caps.flatMap((c) => [...CAPABILITIES[c].entities] as EntityId[]));

  const terms: Partial<Record<EntityId, { one: string; many: string }>> = {};
  if (isRecord(raw.terms)) for (const [k, v] of Object.entries(raw.terms)) {
    if (!(ENTITY_IDS as readonly string[]).includes(k)) { problems.push(`There is no entity called "${k}" to rename.`); continue; }
    const one = isRecord(v) ? str(v.one, 40) : null;
    const many = isRecord(v) ? str(v.many, 40) : null;
    if (one && many) terms[k as EntityId] = { one, many };
  }
  const fields: Partial<Record<EntityId, FieldExtension[]>> = {};
  if (isRecord(raw.fields)) for (const [k, list] of Object.entries(raw.fields)) {
    if (!(ENTITY_IDS as readonly string[]).includes(k)) { problems.push(`There is no entity called "${k}" to add fields to.`); continue; }
    const out: FieldExtension[] = [];
    for (const f of Array.isArray(list) ? list : []) {
      const fid = isRecord(f) ? str(f.id, 40) : null;
      const label = isRecord(f) ? str(f.label, 60) : null;
      const type = isRecord(f) ? f.type : null;
      if (!fid || !/^[a-z][a-z0-9_]*$/.test(fid) || !label || !['text', 'number', 'date', 'boolean'].includes(String(type))) { problems.push(`A field on ${k} is not one SkimpCode can keep.`); continue; }
      out.push({ id: fid, label, type: type as FieldExtension['type'], required: isRecord(f) && f.required === true });
    }
    fields[k as EntityId] = out;
  }
  const sources: Partial<Record<EntityId, SourceOfTruth>> = {};
  if (isRecord(raw.sources)) for (const [k, v] of Object.entries(raw.sources)) {
    if (!(ENTITY_IDS as readonly string[]).includes(k) || !isRecord(v)) continue;
    const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string').slice(0, 20) : []);
    if (v.kind === 'morf') sources[k as EntityId] = { kind: 'morf' };
    else if (v.kind === 'store') sources[k as EntityId] = { kind: 'store', reads: list(v.reads), writes: list(v.writes) };
    else if (v.kind === 'demo') sources[k as EntityId] = { kind: 'demo', label: str(v.label, 80) ?? 'DEMO sample data' };
    else if (v.kind === 'connected' && str(v.connector, 40)) sources[k as EntityId] = { kind: 'connected', connector: str(v.connector, 40)!, reads: list(v.reads), writes: list(v.writes) };
    else problems.push(`Where ${k} records are kept is not one SkimpCode knows.`);
  }
  for (const e of inUse) if (!sources[e]) sources[e] = { kind: 'morf' };

  const p = isRecord(raw.policies) ? raw.policies : {};
  const nonNeg = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);
  const timeZone = str(p.timeZone, 60) ?? 'UTC';
  if (!isZone(timeZone)) problems.push(`"${timeZone}" is not a time zone.`);
  const currency = str(p.currency, 3) ?? 'USD';
  if (!/^[A-Z]{3}$/.test(currency)) problems.push(`"${currency}" is not a currency code.`);
  const policies: Policies = {
    paymentTermsDays: nonNeg(p.paymentTermsDays, 365), taxRate: nonNeg(p.taxRate, 100), cancellationHours: nonNeg(p.cancellationHours, 24 * 30),
    timeZone, currency, revenueMeans: p.revenueMeans === 'invoiced' || p.revenueMeans === 'collected' ? p.revenueMeans : null,
  };
  const metrics: string[] = [];
  for (const m of Array.isArray(raw.metrics) ? raw.metrics : []) {
    if (typeof m !== 'string' || !knownMetrics.includes(m)) { problems.push(`There is no metric called "${String(m)}".`); continue; }
    if (!metrics.includes(m)) metrics.push(m);
  }
  const workspaces: WorkspaceTemplate[] = [];
  for (const w of Array.isArray(raw.workspaces) ? raw.workspaces : []) {
    const wid = isRecord(w) ? str(w.id, 40) : null;
    const wname = isRecord(w) ? str(w.name, 40) : null;
    if (!wid || !wname) continue;
    workspaces.push({ id: wid, name: wname, cards: (Array.isArray(w.cards) ? w.cards : []).filter((c: unknown): c is string => typeof c === 'string').slice(0, 8) });
  }
  if (problems.length) return { ok: false, problems };
  const version = typeof raw.version === 'number' ? raw.version : DEFINITION_VERSION;
  return {
    ok: true,
    notes,
    value: {
      version, id: id!, name: name!, template: str(raw.template, 40) ?? 'custom', description: str(raw.description, 1000) ?? '',
      capabilities: caps, terms, fields, sources, policies, metrics, workspaces,
      assumptions: (Array.isArray(raw.assumptions) ? raw.assumptions : []).filter((a): a is string => typeof a === 'string').map((a) => a.slice(0, 200)).slice(0, 20),
    },
  };
}

/**
 * Older definitions brought up to this version. Version 0 (before definitions existed) is a Plumbline business: the
 * field-service template over its own store. Each step keeps every record id and every term the owner set.
 */
export function migrateDefinition(raw: unknown): unknown {
  if (!isRecord(raw)) return raw;
  let v = typeof raw.version === 'number' ? raw.version : 0;
  let out: Record<string, unknown> = { ...raw };
  while (v < DEFINITION_VERSION) {
    if (v === 0) out = { ...out, template: out.template ?? 'field-service', capabilities: out.capabilities ?? ['customers', 'fieldJobs', 'invoicing', 'receivables', 'reporting'], policies: { timeZone: 'UTC', currency: 'USD', ...(isRecord(out.policies) ? out.policies : {}) } };
    v += 1;
    out.version = v;
  }
  return out;
}
