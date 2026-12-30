// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The Living Canvas: what Work's stage holds for one workspace (a project or a repository), as plain data.
 *
 * An artifact is a surface the owner or an agent opened and that stays until it is closed: the running app,
 * an insight (a query-backed business view) or a document (a report or plan written in the conversation).
 * Several coexist; one is in front. Switching Work's view never drops them, and they survive a restart
 * (electron/canvas-host.ts keeps one file per workspace).
 *
 * What is stored is identity and specification, never business rows: an insight keeps its Adaptive Workspace
 * spec (re-validated with parseWorkspace on every read) and its rows are fetched fresh, from the project's own
 * running app or the labeled sample data, each time it is shown. A number on the Canvas always comes from a query.
 *
 * Who acted matters: the owner may close anything; an agent may open, update and focus, but never closes or
 * unpins what the owner pinned.
 */
import { parseWorkspace, type AdaptiveWorkspace, type FieldFilter, type Filter } from './adaptive-workspace.js';

export const CANVAS_SCHEMA_VERSION = 1;
export const CANVAS_ARTIFACT_KINDS = ['app', 'insight', 'document'] as const;
export type CanvasArtifactKind = (typeof CANVAS_ARTIFACT_KINDS)[number];

/** At most this many artifacts per workspace; opening one more lets the oldest unpinned, unfocused one go. */
export const MAX_ARTIFACTS = 12;
export const MAX_TITLE = 120;
/** A document's text (a report, a plan): enough for a long answer, bounded so the file stays small. */
export const MAX_DOCUMENT = 64_000;

export type CanvasActor = 'owner' | 'agent';

interface Base {
  readonly id: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** Who opened it: the owner, or an agent (by its room id, e.g. 'zeta', 'ext:claude'). */
  readonly openedBy: { readonly actor: CanvasActor; readonly room?: string };
}

/** The workspace's running app, the same preview Work has always shown. One per workspace. */
export interface AppArtifact extends Base { readonly kind: 'app' }
/** A business view: its spec only. Rows and their source (the app, or labeled sample data) are read when it is shown. */
export interface InsightArtifact extends Base { readonly kind: 'insight'; readonly question: string; readonly workspace: AdaptiveWorkspace | null }
/** A report or plan, kept as the markdown it was written in, with where it came from. */
export interface DocumentArtifact extends Base { readonly kind: 'document'; readonly markdown: string; readonly source: string }

export type CanvasArtifact = AppArtifact | InsightArtifact | DocumentArtifact;

export interface CanvasState {
  readonly schema: typeof CANVAS_SCHEMA_VERSION;
  /** 'project:<id>' or 'repo:<root>'. */
  readonly key: string;
  readonly artifacts: readonly CanvasArtifact[];
  readonly activeId: string | null;
}

/** What a caller asks to open; ids, times and the opener are the registry's to set. */
export type ArtifactInput =
  | { readonly kind: 'app'; readonly title: string }
  | { readonly kind: 'insight'; readonly title: string; readonly question: string; readonly workspace: AdaptiveWorkspace | null }
  | { readonly kind: 'document'; readonly title: string; readonly markdown: string; readonly source: string };

export type CanvasOp =
  | { readonly type: 'open'; readonly input: ArtifactInput; readonly focus?: false }
  | { readonly type: 'focus'; readonly id: string }
  | { readonly type: 'pin'; readonly id: string; readonly pinned: boolean }
  | { readonly type: 'close'; readonly id: string }
  | { readonly type: 'rename'; readonly id: string; readonly title: string }
  /** An insight's spec after a follow-up question ("only this week"); still a spec, still no rows. */
  | { readonly type: 'insight'; readonly id: string; readonly question: string; readonly workspace: AdaptiveWorkspace | null };

export type CanvasResult = { readonly ok: true; readonly state: CanvasState } | { readonly ok: false; readonly reason: string };

export const CANVAS_CHANNELS = {
  state: 'living-canvas:state',
  apply: 'living-canvas:apply',
  /** main → renderer: a workspace's canvas changed (another window, or an agent). */
  changed: 'living-canvas:changed',
} as const;

export interface CanvasBridge {
  state(key: string): Promise<CanvasResult>;
  apply(key: string, op: CanvasOp): Promise<CanvasResult>;
  onChanged(listener: (state: CanvasState) => void): () => void;
}

// ── Keys and parsing ───────────────────────────────────────────────────────

const KEY = /^(project:[A-Za-z0-9][A-Za-z0-9:._-]{0,199}|repo:(?:\/[^\0]{1,4095}|[A-Za-z]:[\\/][^\0]{1,4093}|\\\\[^\0]{1,4094}))$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ROOM = /^[a-z][a-z0-9:._-]{0,63}$/;

export const canvasKey = (scope: { readonly kind: 'project'; readonly projectId: string } | { readonly kind: 'repo'; readonly root: string }): string =>
  scope.kind === 'project' ? `project:${scope.projectId}` : `repo:${scope.root}`;
export const isCanvasKey = (v: unknown): v is string => typeof v === 'string' && KEY.test(v);
export const emptyCanvas = (key: string): CanvasState => ({ schema: CANVAS_SCHEMA_VERSION, key, artifacts: [], activeId: null });

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const title = (v: unknown): string | null => { const t = str(v, 4 * MAX_TITLE)?.replace(/\s+/g, ' ').trim(); return t ? t.slice(0, MAX_TITLE) : null; };
const time = (v: unknown): string | null => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null);
const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

type Scalar = string | number | boolean | null;
const scalar = (v: unknown): v is Scalar => v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 200);
/** A component's settings are names and numbers (fields, an aggregate, a span), never records: anything nested is dropped. */
const settings = (c: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(c).filter(([k, v]) => k.length <= 64 && (scalar(v) || (Array.isArray(v) && v.length <= 32 && v.every(scalar)))));
const fieldFilter = (raw: unknown): FieldFilter | undefined => {
  const f = obj(raw);
  if (!f || f.kind !== 'field' || typeof f.field !== 'string' || f.field.length > 200) return undefined;
  if (f.op !== 'eq' && f.op !== 'gt' && f.op !== 'lt' && f.op !== 'contains' && f.op !== 'within') return undefined;
  if (!(typeof f.value === 'string' && f.value.length <= 1000) && !(typeof f.value === 'number' && Number.isFinite(f.value))) return undefined;
  return { kind: 'field', field: f.field, op: f.op, value: f.value as string | number };
};
const filterOnly = (raw: unknown): Filter | undefined => {
  const f = obj(raw);
  if (!f || f.kind !== 'has') return fieldFilter(raw);
  if (typeof f.entity !== 'string' || f.entity.length > 200 || !Array.isArray(f.where)) return undefined;
  const where = f.where.map(fieldFilter);
  return where.every((w): w is FieldFilter => !!w) ? { kind: 'has', entity: f.entity, where } : undefined;
};

/**
 * An insight spec must be a valid workspace of this canvas's project, rebuilt from its own fields: parseWorkspace
 * checks shape but keeps extra keys, so rows riding along on a component (or another project's spec) never reach the file.
 */
function insightSpec(v: unknown, key: string): AdaptiveWorkspace | null | undefined {
  if (v === null) return null;
  const ws = parseWorkspace(v);
  if (!ws || !key.startsWith('project:') || ws.projectId !== key.slice('project:'.length)) return undefined;
  const filters = ws.filters.map(fieldFilter);
  const components = ws.components.map((c) => {
    const filters = c.filters.map(filterOnly);
    return filters.every((f): f is Filter => !!f) ? { id: c.id, type: c.type, title: c.title, dataSource: c.dataSource, configuration: settings(obj(c.configuration) ?? {}), filters } : null;
  });
  if (!filters.every((f): f is FieldFilter => !!f) || components.some((c) => c === null)) return undefined;
  return {
    schema: ws.schema, id: ws.id, name: ws.name, projectId: ws.projectId, pinned: ws.pinned, selected: null,
    layout: { columns: ws.layout.columns, rows: ws.layout.rows.map((row) => row.map((item) => ({ componentId: item.componentId, span: item.span }))) },
    components: components.filter((c) => c !== null),
    filters,
  };
}

/** A caller's open request, checked. Undefined: refused. */
export function parseArtifactInput(raw: unknown, key: string): ArtifactInput | undefined {
  const o = obj(raw);
  const t = title(o?.title);
  if (!o || !t) return undefined;
  if (o.kind === 'app') return { kind: 'app', title: t };
  if (o.kind === 'insight') {
    const question = str(o.question, 600)?.trim() ?? '';
    const workspace = insightSpec(o.workspace ?? null, key);
    return workspace === undefined ? undefined : { kind: 'insight', title: t, question, workspace };
  }
  if (o.kind === 'document') {
    const markdown = str(o.markdown, MAX_DOCUMENT);
    const source = title(o.source);
    return markdown?.trim() && source ? { kind: 'document', title: t, markdown, source } : undefined;
  }
  return undefined;
}

/** One stored artifact, checked. Null: dropped (a hand-edited or older file never smuggles in a surface). */
function parseArtifact(raw: unknown, key: string): CanvasArtifact | null {
  const o = obj(raw);
  if (!o || typeof o.id !== 'string' || !ID.test(o.id)) return null;
  const createdAt = time(o.createdAt);
  const updatedAt = time(o.updatedAt);
  const by = obj(o.openedBy);
  const actor: CanvasActor | null = by?.actor === 'owner' || by?.actor === 'agent' ? by.actor : null;
  if (!createdAt || !updatedAt || !actor) return null;
  const input = parseArtifactInput(o, key);
  if (!input) return null;
  const openedBy = typeof by?.room === 'string' && ROOM.test(by.room) ? { actor, room: by.room } : { actor };
  return { ...input, id: o.id, pinned: o.pinned === true, createdAt, updatedAt, openedBy };
}

/** A stored canvas, checked: unknown kinds, bad fields and duplicates are dropped and counted. */
export function parseCanvas(raw: unknown, key: string): { state: CanvasState; dropped: number } {
  const o = obj(raw);
  const list = Array.isArray(o?.artifacts) ? o.artifacts : [];
  if (o?.schema !== CANVAS_SCHEMA_VERSION || o.key !== key) return { state: emptyCanvas(key), dropped: list.length };
  const seen = new Set<string>();
  const artifacts: CanvasArtifact[] = [];
  for (const entry of list.slice(0, MAX_ARTIFACTS)) {
    const a = parseArtifact(entry, key);
    if (!a || seen.has(a.id) || seen.has(identity(a))) continue;
    seen.add(a.id); seen.add(identity(a));
    artifacts.push(a);
  }
  const activeId = o.activeId === null || (typeof o.activeId === 'string' && artifacts.some((a) => a.id === o.activeId)) ? o.activeId : (artifacts.at(-1)?.id ?? null);
  return { state: { schema: CANVAS_SCHEMA_VERSION, key, artifacts, activeId }, dropped: list.length - artifacts.length };
}

/** An op from the renderer or an agent, checked before the registry sees it. */
export function parseCanvasOp(raw: unknown, key: string): CanvasOp | undefined {
  const o = obj(raw);
  if (!o) return undefined;
  if (o.type === 'open') {
    const input = parseArtifactInput(o.input, key);
    return input ? { type: 'open', input, ...(o.focus === false ? { focus: false } : {}) } : undefined;
  }
  if (typeof o.id !== 'string' || !ID.test(o.id)) return undefined;
  if (o.type === 'focus' || o.type === 'close') return { type: o.type, id: o.id };
  if (o.type === 'pin' && typeof o.pinned === 'boolean') return { type: 'pin', id: o.id, pinned: o.pinned };
  if (o.type === 'rename') { const t = title(o.title); return t ? { type: 'rename', id: o.id, title: t } : undefined; }
  if (o.type === 'insight') {
    const question = str(o.question, 600)?.trim() ?? '';
    const workspace = insightSpec(o.workspace ?? null, key);
    return workspace === undefined ? undefined : { type: 'insight', id: o.id, question, workspace };
  }
  return undefined;
}

// ── The registry ───────────────────────────────────────────────────────────

/** Opening what is already open brings it forward instead of a copy: one app, one insight per saved view. Documents are each their own. */
function identity(a: CanvasArtifact | (ArtifactInput & { readonly id?: string })): string {
  if (a.kind === 'app') return 'app';
  if (a.kind === 'insight' && a.workspace) return `insight:${a.workspace.id}`;
  return `${a.kind}:${a.id ?? ''}`;
}

export interface ApplyContext {
  readonly actor: CanvasActor;
  /** The agent's room, when an agent acts. */
  readonly room?: string;
  readonly now: Date;
  readonly newId: () => string;
}

const nextActive = (artifacts: readonly CanvasArtifact[], closedIndex: number): string | null =>
  (artifacts[Math.min(closedIndex, artifacts.length - 1)] ?? null)?.id ?? null;

/** One change to a canvas. Pure: the host persists and broadcasts the state it returns. */
export function applyCanvasOp(state: CanvasState, op: CanvasOp, ctx: ApplyContext): CanvasResult {
  const at = ctx.now.toISOString();
  const find = (id: string) => state.artifacts.find((a) => a.id === id);
  const done = (artifacts: readonly CanvasArtifact[], activeId: string | null): CanvasResult => ({ ok: true, state: { ...state, artifacts, activeId } });
  const replace = (id: string, fn: (a: CanvasArtifact) => CanvasArtifact) => state.artifacts.map((a) => (a.id === id ? fn(a) : a));

  if (op.type === 'open') {
    const key = op.input.kind === 'document' ? null : identity(op.input);
    const same = key ? state.artifacts.find((a) => identity(a) === key) : undefined;
    if (same) return done(replace(same.id, (a) => ({ ...a, ...op.input, updatedAt: at }) as CanvasArtifact), op.focus === false ? state.activeId : same.id);
    let artifacts = [...state.artifacts];
    if (artifacts.length >= MAX_ARTIFACTS) {
      const evict = artifacts.filter((a) => !a.pinned && a.id !== state.activeId).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))[0];
      if (!evict) return { ok: false, reason: `The Canvas holds ${MAX_ARTIFACTS} items and every one is pinned. Unpin or close one first.` };
      artifacts = artifacts.filter((a) => a.id !== evict.id);
    }
    const openedBy = ctx.actor === 'agent' && ctx.room ? { actor: ctx.actor, room: ctx.room } : { actor: ctx.actor };
    const id = ctx.newId();
    if (!ID.test(id) || artifacts.some((a) => a.id === id)) return { ok: false, reason: 'The Canvas could not name that item.' };
    artifacts.push({ ...op.input, id, pinned: false, createdAt: at, updatedAt: at, openedBy } as CanvasArtifact);
    return done(artifacts, op.focus === false ? state.activeId : id);
  }

  const target = find(op.id);
  if (!target) return { ok: false, reason: 'That item is no longer on the Canvas.' };
  switch (op.type) {
    case 'focus':
      return done(state.artifacts, target.id);
    case 'pin':
      if (ctx.actor === 'agent' && !op.pinned && target.pinned) return { ok: false, reason: 'Only you can unpin what you pinned.' };
      return done(replace(target.id, (a) => ({ ...a, pinned: op.pinned })), state.activeId);
    case 'rename':
      return done(replace(target.id, (a) => ({ ...a, title: op.title, updatedAt: at })), state.activeId);
    case 'insight':
      if (target.kind !== 'insight') return { ok: false, reason: 'Only an insight takes a business question.' };
      return done(replace(target.id, (a) => ({ ...a, question: op.question, workspace: op.workspace, updatedAt: at })), state.activeId);
    case 'close': {
      if (ctx.actor === 'agent' && target.pinned) return { ok: false, reason: 'Only you can close what you pinned.' };
      const index = state.artifacts.indexOf(target);
      const artifacts = state.artifacts.filter((a) => a.id !== target.id);
      return done(artifacts, state.activeId === target.id ? nextActive(artifacts, index) : state.activeId);
    }
  }
}
