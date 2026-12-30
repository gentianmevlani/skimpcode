// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Adaptive Workspace: the validated spec Jargonaut edits and the trusted component registry that renders it.
 *
 * Natural language -> command (shared/adaptive-intent.ts) -> this spec -> registered components.
 * Jargonaut never emits code: a spec names registry types and entities, and `validateWorkspace`
 * refuses anything the registry or the project's capabilities do not carry.
 *
 * Pure: no Electron, no React, no I/O. Persisted specs hold no business records.
 */
import type { PublishedCapabilityCommand } from './living-capability-commands.js';

export const WORKSPACE_SCHEMA_VERSION = 1;
export const GRID_COLUMNS = 12;
const MIN_SPAN = 3;
const MAX_ROWS = 8;

/** The only component types Jargonaut may place. */
export const COMPONENT_TYPES = ['calendar', 'appointment-list', 'data-table', 'kanban', 'metric-card', 'detail-panel', 'filter-panel', 'chart'] as const;
export type ComponentType = (typeof COMPONENT_TYPES)[number];

export type FilterOp = 'eq' | 'gt' | 'lt' | 'contains' | 'within';
export interface FieldFilter { readonly kind: 'field'; readonly field: string; readonly op: FilterOp; readonly value: string | number }
/** Keep rows that have a related row (e.g. customers that have an open quote). */
export interface RelatedFilter { readonly kind: 'has'; readonly entity: string; readonly where: readonly FieldFilter[] }
export type Filter = FieldFilter | RelatedFilter;

export interface WorkspaceComponent {
  readonly id: string;
  readonly type: ComponentType;
  readonly title: string;
  /** Entity name from the project's capabilities. */
  readonly dataSource: string;
  readonly configuration: Readonly<Record<string, unknown>>;
  /** Filters that apply to this component only. */
  readonly filters: readonly Filter[];
}

export interface LayoutItem { readonly componentId: string; readonly span: number }
export interface WorkspaceLayout { readonly columns: typeof GRID_COLUMNS; readonly rows: readonly (readonly LayoutItem[])[] }

export interface AdaptiveWorkspace {
  readonly schema: typeof WORKSPACE_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly projectId: string;
  readonly layout: WorkspaceLayout;
  readonly components: readonly WorkspaceComponent[];
  /** Filters that apply to every component whose entity has the field. */
  readonly filters: readonly FieldFilter[];
  readonly selected: { readonly componentId: string; readonly recordId: string | null } | null;
  readonly pinned: boolean;
}

// ── Capabilities: what the active app actually has ─────────────────────────

export interface EntityCapability {
  readonly fields: Readonly<Record<string, 'string' | 'number' | 'date' | 'enum'>>;
  readonly label: string;
  readonly read: boolean;
  /** Operations this app really supports on the entity (names the data port can run). */
  readonly operations: readonly string[];
  /** Commands emitted by this app's real mediated mutation chain, each requiring explicit review and current authority. */
  readonly commands?: readonly PublishedCapabilityCommand[];
  /** Foreign keys: field -> entity. */
  readonly relations: Readonly<Record<string, string>>;
  /** How the app says to show a number field (its OpenAPI `x-format`); a field it does not mark has none. */
  readonly formats?: Readonly<Record<string, 'money' | 'int' | 'decimal'>>;
  /** The app's own name for a field (its OpenAPI `title`), when it gives one. */
  readonly titles?: Readonly<Record<string, string>>;
  /** The values an `enum` field may hold, as the app declares them. */
  readonly enums?: Readonly<Record<string, readonly string[]>>;
  /** A read-only computed view of the app's contract (`/api/v1/views/*`), one row per record of `viewOf`. */
  readonly viewOf?: string;
}
export interface ProjectCapabilities {
  readonly projectId: string;
  /** `fixture` data is labeled as such in the UI; `app` data comes from the generated app. */
  readonly dataKind: 'fixture' | 'app';
  readonly entities: Readonly<Record<string, EntityCapability>>;
}

export interface Rejection { readonly component?: string; readonly message: string }

// ── Registry ────────────────────────────────────────────────────────────────

export interface RegistryEntry {
  readonly type: ComponentType;
  readonly label: string;
  readonly defaultSpan: number;
  /** Entities this type can show, or 'any'. */
  readonly accepts: 'any' | readonly string[];
}
export const REGISTRY: Readonly<Record<ComponentType, RegistryEntry>> = {
  calendar: { type: 'calendar', label: 'Calendar', defaultSpan: 8, accepts: ['appointment'] },
  'appointment-list': { type: 'appointment-list', label: 'Appointments', defaultSpan: 4, accepts: ['appointment'] },
  'data-table': { type: 'data-table', label: 'Table', defaultSpan: 6, accepts: 'any' },
  kanban: { type: 'kanban', label: 'Board', defaultSpan: 12, accepts: ['deal', 'task'] },
  'metric-card': { type: 'metric-card', label: 'Metric', defaultSpan: 3, accepts: 'any' },
  'detail-panel': { type: 'detail-panel', label: 'Details', defaultSpan: 4, accepts: 'any' },
  'filter-panel': { type: 'filter-panel', label: 'Filters', defaultSpan: 3, accepts: 'any' },
  chart: { type: 'chart', label: 'Chart', defaultSpan: 6, accepts: 'any' },
};

// ── Validation ──────────────────────────────────────────────────────────────

const FILTER_OPS: readonly FilterOp[] = ['eq', 'gt', 'lt', 'contains', 'within'];

function isFieldFilterShape(f: unknown): f is FieldFilter {
  if (!f || typeof f !== 'object') return false;
  const v = f as Record<string, unknown>;
  return v.kind === 'field' && typeof v.field === 'string' && FILTER_OPS.includes(v.op as FilterOp) && (typeof v.value === 'string' || typeof v.value === 'number');
}

function checkFilter(f: Filter, entity: string, caps: ProjectCapabilities, out: Rejection[], component?: string): void {
  const cap = caps.entities[entity];
  if (!cap) return;
  if (!f || typeof f !== 'object') { out.push({ component, message: 'A filter is malformed.' }); return; }
  if (f.kind === 'field') {
    if (!isFieldFilterShape(f)) { out.push({ component, message: 'A field filter is malformed.' }); return; }
    if (!(f.field in cap.fields)) out.push({ component, message: `${entity} has no field "${f.field}".` });
    return;
  }
  if (f.kind === 'has') {
    if (typeof f.entity !== 'string') { out.push({ component, message: 'A related filter is malformed.' }); return; }
    const related = caps.entities[f.entity];
    if (!related) { out.push({ component, message: `${f.entity} is not built in this app.` }); return; }
    const linked = Object.values(related.relations).includes(entity);
    if (!linked) out.push({ component, message: `${f.entity} is not related to ${entity}.` });
    if (!Array.isArray(f.where)) { out.push({ component, message: `A related filter for ${f.entity} is malformed.` }); return; }
    for (const w of f.where) checkFilter(w as Filter, f.entity, caps, out, component);
    return;
  }
  out.push({ component, message: 'A filter is malformed.' });
}

/** Every reason the spec cannot render against these capabilities; empty means valid. */
export function validateWorkspace(ws: AdaptiveWorkspace, caps: ProjectCapabilities): Rejection[] {
  const out: Rejection[] = [];
  if (ws.schema !== WORKSPACE_SCHEMA_VERSION) out.push({ message: 'Unknown workspace version.' });
  if (ws.projectId !== caps.projectId) out.push({ message: 'This workspace belongs to a different project.' });
  const ids = new Set<string>();
  for (const c of ws.components) {
    if (ids.has(c.id)) out.push({ component: c.id, message: 'Duplicate component id.' });
    ids.add(c.id);
    const entry = REGISTRY[c.type as ComponentType];
    if (!entry) { out.push({ component: c.id, message: `"${String(c.type)}" is not a registered component.` }); continue; }
    const cap = caps.entities[c.dataSource];
    if (!cap) { out.push({ component: c.id, message: `${c.dataSource} is not built in this app.` }); continue; }
    if (!cap.read) out.push({ component: c.id, message: `You do not have access to ${cap.label}.` });
    if (entry.accepts !== 'any' && !entry.accepts.includes(c.dataSource)) out.push({ component: c.id, message: `${entry.label} cannot show ${c.dataSource}.` });
    if (!Array.isArray(c.filters)) { out.push({ component: c.id, message: 'Component filters are malformed.' }); }
    else for (const f of c.filters) checkFilter(f, c.dataSource, caps, out, c.id);
  }
  if (!Array.isArray(ws.filters)) out.push({ message: 'Workspace filters are malformed.' });
  else for (const f of ws.filters) {
    if (!isFieldFilterShape(f)) { out.push({ message: 'A workspace filter is malformed.' }); continue; }
    // Workspace-level filters apply to every component whose entity carries the field; require at least one match.
    const applies = ws.components.some((c) => {
      const cap = caps.entities[c.dataSource];
      return cap ? f.field in cap.fields : false;
    });
    if (!applies) out.push({ message: `No component can use the workspace filter "${f.field}".` });
  }
  const placed = new Set<string>();
  if (ws.layout.rows.length > MAX_ROWS) out.push({ message: 'Too many rows.' });
  for (const row of ws.layout.rows) {
    let sum = 0;
    for (const item of row) {
      if (!ids.has(item.componentId)) out.push({ component: item.componentId, message: 'Layout names a component that does not exist.' });
      if (placed.has(item.componentId)) out.push({ component: item.componentId, message: 'Component placed twice.' });
      placed.add(item.componentId);
      if (!Number.isInteger(item.span) || item.span < 1 || item.span > GRID_COLUMNS) out.push({ component: item.componentId, message: 'Invalid width.' });
      sum += item.span;
    }
    if (sum > GRID_COLUMNS) out.push({ message: 'A row is wider than the grid.' });
  }
  for (const id of ids) if (!placed.has(id)) out.push({ component: id, message: 'Component is not placed in the layout.' });
  if (ws.selected && !ids.has(ws.selected.componentId)) out.push({ message: 'Selection names a component that does not exist.' });
  return out;
}

/**
 * Parse an untrusted JSON value (a model's output or a persisted file) into a workspace, or null.
 * Structural only; callers still run validateWorkspace against live capabilities.
 */
export function parseWorkspace(raw: unknown): AdaptiveWorkspace | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  if (w.schema !== WORKSPACE_SCHEMA_VERSION || typeof w.id !== 'string' || typeof w.name !== 'string' || typeof w.projectId !== 'string') return null;
  const layout = w.layout as { rows?: unknown } | undefined;
  if (!layout || !Array.isArray(layout.rows) || !Array.isArray(w.components)) return null;
  for (const c of w.components as Record<string, unknown>[]) {
    if (!c || typeof c.id !== 'string' || typeof c.type !== 'string' || typeof c.dataSource !== 'string' || typeof c.title !== 'string') return null;
    if (!COMPONENT_TYPES.includes(c.type as ComponentType)) return null;
    if (!Array.isArray(c.filters ?? [])) return null;
  }
  for (const row of layout.rows) {
    if (!Array.isArray(row)) return null;
    for (const i of row as Record<string, unknown>[]) if (!i || typeof i.componentId !== 'string' || typeof i.span !== 'number') return null;
  }
  return {
    schema: WORKSPACE_SCHEMA_VERSION, id: w.id, name: w.name.slice(0, 80), projectId: w.projectId,
    layout: { columns: GRID_COLUMNS, rows: layout.rows as LayoutItem[][] },
    components: (w.components as WorkspaceComponent[]).map((c) => ({ ...c, configuration: c.configuration ?? {}, filters: c.filters ?? [] })),
    filters: Array.isArray(w.filters) ? (w.filters as FieldFilter[]) : [],
    selected: (w.selected as AdaptiveWorkspace['selected']) ?? null,
    pinned: w.pinned === true,
  };
}

// ── Layout operations (pure) ────────────────────────────────────────────────

function normalizeRow(row: readonly LayoutItem[]): LayoutItem[] {
  if (row.length === 0) return [];
  let spans = row.map((i) => Math.max(1, Math.min(GRID_COLUMNS, i.span)));
  let guard = 0;
  while (spans.reduce((a, b) => a + b, 0) > GRID_COLUMNS && guard++ < 64) {
    const widest = spans.indexOf(Math.max(...spans));
    spans[widest] -= 1;
  }
  // Fill the row so it never leaves a gap: the last item absorbs what is left.
  const total = spans.reduce((a, b) => a + b, 0);
  if (total < GRID_COLUMNS) spans = spans.map((s, i) => (i === spans.length - 1 ? s + GRID_COLUMNS - total : s));
  return row.map((i, n) => ({ componentId: i.componentId, span: spans[n]! }));
}

const withRows = (ws: AdaptiveWorkspace, rows: readonly (readonly LayoutItem[])[]): AdaptiveWorkspace => ({
  ...ws, layout: { columns: GRID_COLUMNS, rows: rows.filter((r) => r.length > 0).map(normalizeRow) },
});

function locate(ws: AdaptiveWorkspace, id: string): { row: number; col: number } | null {
  for (let r = 0; r < ws.layout.rows.length; r++) {
    const c = ws.layout.rows[r]!.findIndex((i) => i.componentId === id);
    if (c >= 0) return { row: r, col: c };
  }
  return null;
}

/** Widen or narrow one component; siblings in its row give up or take back the space. */
export function resizeComponent(ws: AdaptiveWorkspace, id: string, delta: number): AdaptiveWorkspace {
  const at = locate(ws, id);
  if (!at) return ws;
  const row = ws.layout.rows[at.row]!;
  if (row.length === 1) return ws; // already full width; "bigger" can only mean taller, which the grid fixes
  const me = row[at.col]!;
  const target = Math.max(MIN_SPAN, Math.min(GRID_COLUMNS - MIN_SPAN * (row.length - 1), me.span + delta));
  const give = target - me.span;
  if (give === 0) return ws;
  const next = row.map((i) => ({ ...i }));
  next[at.col]!.span = target;
  let remaining = give;
  for (let k = 0; remaining !== 0 && k < 64; k++) {
    const idx = (at.col + 1 + (k % (row.length - 1))) % row.length;
    if (idx === at.col) continue;
    const step = remaining > 0 ? -1 : 1;
    const cand = next[idx]!.span + step;
    if (cand >= MIN_SPAN) { next[idx]!.span = cand; remaining -= remaining > 0 ? 1 : -1; }
    else if (next.every((n, j) => j === at.col || n.span <= MIN_SPAN)) break;
  }
  return withRows({ ...ws }, ws.layout.rows.map((r, n) => (n === at.row ? next : r)));
}

export type Placement = { readonly kind: 'right' } | { readonly kind: 'left' } | { readonly kind: 'below'; readonly of: string } | { readonly kind: 'above'; readonly of: string } | { readonly kind: 'beside'; readonly of: string; readonly side: 'right' | 'left' };

export function moveComponent(ws: AdaptiveWorkspace, id: string, to: Placement): AdaptiveWorkspace {
  const at = locate(ws, id);
  if (!at) return ws;
  const item = ws.layout.rows[at.row]![at.col]!;
  const rows = ws.layout.rows.map((r) => r.filter((i) => i.componentId !== id));
  if (to.kind === 'right' || to.kind === 'left') {
    const r = rows[at.row]!;
    if (r.length === 0) return ws; // alone in its row: nothing to move past
    rows[at.row] = to.kind === 'right' ? [...r, item] : [item, ...r];
    return withRows(ws, rows);
  }
  const ref = locate({ ...ws, layout: { columns: GRID_COLUMNS, rows } }, to.of);
  if (!ref || to.of === id) return ws;
  if (to.kind === 'below' || to.kind === 'above') {
    const insertAt = to.kind === 'below' ? ref.row + 1 : ref.row;
    rows.splice(insertAt, 0, [{ componentId: id, span: GRID_COLUMNS }]);
    return withRows(ws, rows);
  }
  const target = rows[ref.row]!;
  target.splice(to.side === 'right' ? ref.col + 1 : ref.col, 0, { componentId: id, span: item.span });
  return withRows(ws, rows);
}

export function removeComponent(ws: AdaptiveWorkspace, id: string): AdaptiveWorkspace {
  return {
    ...withRows({ ...ws, components: ws.components.filter((c) => c.id !== id) }, ws.layout.rows.map((r) => r.filter((i) => i.componentId !== id))),
    components: ws.components.filter((c) => c.id !== id),
    selected: ws.selected?.componentId === id ? null : ws.selected,
  };
}

/** Build a workspace from a row plan; spans default to the registry. */
export function buildWorkspace(args: { id: string; name: string; projectId: string; rows: readonly (readonly { component: WorkspaceComponent; span?: number }[])[]; filters?: readonly FieldFilter[] }): AdaptiveWorkspace {
  const rows = args.rows.map((r) => r.map((e) => ({ componentId: e.component.id, span: e.span ?? REGISTRY[e.component.type].defaultSpan })));
  return {
    schema: WORKSPACE_SCHEMA_VERSION, id: args.id, name: args.name, projectId: args.projectId,
    layout: { columns: GRID_COLUMNS, rows: rows.map(normalizeRow) },
    components: args.rows.flat().map((e) => e.component), filters: args.filters ?? [], selected: null, pinned: false,
  };
}

export function component(id: string, type: ComponentType, title: string, dataSource: string, configuration: Record<string, unknown> = {}, filters: readonly Filter[] = []): WorkspaceComponent {
  return { id, type, title, dataSource, configuration, filters };
}
