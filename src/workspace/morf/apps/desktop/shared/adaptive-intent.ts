// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * Deterministic intent handling for the Adaptive Workspace.
 *
 * `parseCommand` turns a typed or transcribed instruction into a typed Command with no model call.
 * `runCommand` applies it to the workspace and returns the new workspace plus an honest message.
 * Anything it cannot place becomes `unknown`, which a caller may hand to a model; whatever the
 * model returns must come back through `parseModelCommand` and `validateWorkspace`.
 * Layout changes never touch business data; mutations are not commands here at all.
 */
import {
  buildWorkspace, component, moveComponent, resizeComponent, validateWorkspace,
  type AdaptiveWorkspace, type FieldFilter, type Filter, type Placement, type ProjectCapabilities, type WorkspaceComponent,
} from './adaptive-workspace.js';

/** The named views. `today` is what needs the owner today (it was called "attention"). */
export const VIEW_NAMES = ['today', 'schedule', 'customers', 'revenue', 'tasks', 'pipeline'] as const;
export type ViewName = (typeof VIEW_NAMES)[number];
/** A view name from a model or an agent; "attention" is the older name for Today. */
export function viewName(v: unknown): ViewName | null {
  if (v === 'attention') return 'today';
  return (VIEW_NAMES as readonly unknown[]).includes(v) ? (v as ViewName) : null;
}
/** The five records the views, boards and money reads are built for. */
export type RoleName = 'appointment' | 'quote' | 'customer' | 'deal' | 'task';
const ROLE_NAMES: readonly RoleName[] = ['appointment', 'quote', 'customer', 'deal', 'task'];
/**
 * A record of the open app: one of the five roles, or any other record it declares (`site`, `serviceCall`).
 * The name is checked against the app's capabilities when a command runs (validateWorkspace), never trusted here.
 */
export type EntityName = string;
/** What an entity name may look like in a spec; the same shape the data port gives the records it exposes. */
export const ENTITY_SHAPE = /^[A-Za-z][A-Za-z0-9]{0,39}$/;
const isRole = (e: string): e is RoleName => (ROLE_NAMES as readonly string[]).includes(e);

export interface Part { readonly entity: EntityName; readonly calendar?: boolean; readonly filters: readonly Filter[] }
export type TargetRef = { readonly by: 'selected' } | { readonly by: 'entity'; readonly entity: EntityName } | { readonly by: 'calendar' } | { readonly by: 'type'; readonly type: 'kanban' | 'chart' };
export type PlaceSpec = { readonly kind: 'right' | 'left' } | { readonly kind: 'below' | 'above' | 'beside'; readonly of: TargetRef };

export type WorkspaceReadCommand =
  | { kind: 'view'; view: ViewName }
  | { kind: 'compose'; parts: readonly Part[]; title: string };

export type Command =
  | WorkspaceReadCommand
  | { kind: 'resize'; target: TargetRef; delta: number }
  | { kind: 'move'; target: TargetRef; to: PlaceSpec }
  | { kind: 'filter'; entity: EntityName; filter: FieldFilter }
  | { kind: 'clear-filters' }
  | { kind: 'save'; name: string }
  | { kind: 'open'; name: string }
  | { kind: 'pin'; pinned: boolean }
  | { kind: 'propose-capability'; description: string; resume?: WorkspaceReadCommand }
  /** Move the open workspace's day ("show me tomorrow instead"); `view` opens that view first when nothing dated is open. */
  | { kind: 'day'; day: DayName; view?: ViewName }
  /** Close the workspace and return to Home. */
  | { kind: 'home' }
  /** New software: not an operation on this app. It goes to Studio's Create flow with the owner's words. */
  | { kind: 'build'; description: string }
  | { kind: 'unknown'; text: string };

/** The days a dated section can show. `today` is what views open on. */
export const DAY_NAMES = ['today', 'tomorrow', 'yesterday'] as const;
export type DayName = (typeof DAY_NAMES)[number];

// ── Parsing ─────────────────────────────────────────────────────────────────

const ENTITY_WORDS: readonly [RegExp, EntityName][] = [
  [/\b(appointments?|visits?|bookings?|jobs?)\b/, 'appointment'],
  [/\b(quotes?|estimates?|proposals?)\b/, 'quote'],
  [/\b(customers?|clients?|contacts?)\b/, 'customer'],
  [/\b(deals?|opportunit(?:y|ies)|leads?)\b/, 'deal'],
  [/\b(tasks?|to-?dos?)\b/, 'task'],
];

/** The words that name one of the app's own records, beyond the five roles ("service calls", "equipment"). */
export interface EntityWord { readonly entity: string; readonly label: string; readonly re: RegExp }

const escapeRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** `serviceCall` → `service call`; `Service calls` → `service calls`. */
const phraseOf = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]+/g, ' ').toLowerCase().trim();
/** A phrase as a pattern that also reads its plural and a hyphen for a space: `service call` → `service[ -]calls?`. */
function phrasePattern(phrase: string): string {
  const body = escapeRe(phrase).replace(/ /g, '[ -]');
  if (/s$/.test(phrase)) return body;
  return /[^aeiou]y$/.test(phrase) ? `(?:${body.slice(0, -1)}y|${body.slice(0, -1)}ies)` : `${body}(?:e?s)?`;
}

/** Every record the app has beyond the roles, with the words that name it. Roles keep their own words. */
export function entityVocabulary(caps: ProjectCapabilities | null | undefined): readonly EntityWord[] {
  if (!caps) return [];
  const out: EntityWord[] = [];
  for (const [entity, cap] of Object.entries(caps.entities)) {
    if (isRole(entity) || !ENTITY_SHAPE.test(entity) || !cap.read) continue;
    const phrases = [...new Set([phraseOf(entity), phraseOf(cap.label)].filter((p) => p.length >= 3))];
    if (!phrases.length) continue;
    out.push({ entity, label: cap.label, re: new RegExp(`\\b(?:${phrases.map(phrasePattern).join('|')})\\b`) });
  }
  // Longer words first: "service calls" must win over a record named "service".
  return out.sort((a, b) => b.re.source.length - a.re.source.length);
}

export function normalize(text: string): string {
  return text.toLowerCase().replace(/[“”"]/g, '').replace(/[.!?]+$/g, '')
    .replace(/^(?:(?:hey|ok|okay)[, ]+)?(?:morf|morph|zeta)[, ]+/, '').replace(/^(?:(?:now|then|and|please|can you|could you)[, ]+)+/, '')
    .replace(/\s+/g, ' ').trim();
}

function entityIn(text: string, vocab: readonly EntityWord[] = []): EntityName | null {
  // The app's own words first: a record it calls a "job" is that record, not the role "job" stands for elsewhere.
  for (const w of vocab) if (w.re.test(text)) return w.entity;
  for (const [re, e] of ENTITY_WORDS) if (re.test(text)) return e;
  return null;
}
const labelOf = (entity: string, vocab: readonly EntityWord[]) => vocab.find((w) => w.entity === entity)?.label ?? title(entity) + 's';

function targetRef(text: string, vocab: readonly EntityWord[] = []): TargetRef | null {
  const t = text.trim().replace(/^(?:the|my)\s+/, '').replace(/\s+(?:section|panel|list|view|board|table)$/, '');
  if (/^(this|it|that|selected)$/.test(t)) return { by: 'selected' };
  if (/^calendar$/.test(t)) return { by: 'calendar' };
  if (/^(?:pipeline|board)$/.test(t)) return { by: 'type', type: 'kanban' };
  if (/^(?:chart|graph)$/.test(t)) return { by: 'type', type: 'chart' };
  if (/^schedule$/.test(t)) return { by: 'entity', entity: 'appointment' };
  const e = entityIn(t, vocab);
  return e ? { by: 'entity', entity: e } : null;
}

const NUM = String.raw`\$?\s*([\d,]+(?:\.\d+)?)\s*(k|thousand)?`;
const money = (n: string, k?: string): number => Math.round(parseFloat(n.replace(/,/g, '')) * (k ? 1000 : 1));
const AMOUNT_FIELD: Partial<Record<EntityName, string>> = { quote: 'amount', deal: 'value' };

function statusFilter(text: string, entity: EntityName): FieldFilter[] {
  const m = /\b(open|pending|accepted|declined|confirmed|won|lost)\b/.exec(text);
  if (!m) return [];
  const field = entity === 'deal' ? 'stage' : 'status';
  return [{ kind: 'field', field, op: 'eq', value: m[1]! }];
}

function periodFilter(text: string): FieldFilter[] {
  if (/\bthis week\b/.test(text)) return [{ kind: 'field', field: 'start', op: 'within', value: 'week' }];
  if (/\btoday\b/.test(text)) return [{ kind: 'field', field: 'start', op: 'within', value: 'today' }];
  return [];
}

function parsePart(text: string, vocab: readonly EntityWord[] = []): Part | null {
  const entity = entityIn(text, vocab);
  if (!entity) return null;
  const calendar = /\bcalendar\b/.test(text);
  // Status, period and amount words mean fields only the five roles are known to have; another record gets none guessed.
  const filters: Filter[] = isRole(entity) ? [...statusFilter(text, entity), ...(entity === 'appointment' ? periodFilter(text) : [])] : [];
  const amt = new RegExp(String.raw`\b(over|above|more than|greater than|under|below|less than)\s+` + NUM).exec(text);
  const field = AMOUNT_FIELD[entity];
  if (amt && field) filters.push({ kind: 'field', field, op: /^(over|above|more|greater)/.test(amt[1]!) ? 'gt' : 'lt', value: money(amt[2]!, amt[3]) });
  return { entity, calendar, filters };
}

const title = (s: string) => s.replace(/\b\w/g, (c) => c.toUpperCase());

function parseCustomersWhere(t: string): Command | null {
  if (!/^(?:show |list |find |pull up )?(?:me )?(?:all )?(?:the )?customers? (?:with|who|that)/.test(t)) return null;
  const [head = '', ...tail] = t.split(/\b(?:who|that)\b/);
  const filters: Filter[] = [];
  for (const chunk of [head.split(/\bwith\b/)[1] ?? '', ...tail]) {
    for (const [re, e] of ENTITY_WORDS) {
      if (e === 'customer' || !re.test(chunk)) continue;
      const where = [...statusFilter(chunk, e), ...(e === 'appointment' ? periodFilter(chunk) : [])];
      const p = parsePart(chunk);
      if (p) where.push(...(p.filters.filter((f) => f.kind === 'field' && !where.includes(f)) as FieldFilter[]));
      filters.push({ kind: 'has', entity: e, where: [...new Map(where.map((w) => [w.field + w.op + w.value, w])).values()] });
      break;
    }
  }
  return filters.length ? { kind: 'compose', parts: [{ entity: 'customer', filters }], title: 'Customers' } : null;
}

export function parseCommand(input: string, vocab: readonly EntityWord[] = []): Command {
  const t = normalize(input);
  if (!t) return { kind: 'unknown', text: input };

  if (/^(?:(?:go|take me|head|get) )?(?:back )?(?:to )?(?:the )?home(?: screen| page)?$|^(?:close|clear) (?:the |this )?(?:workspace|canvas)$/.test(t)) return { kind: 'home' };

  const day = /^(?:(?:show|give|let me see|what about|how about|and|switch to|go to|move to|jump to|open|(?:go )?back to)\s+)?(?:me\s+)?(?:my\s+|the\s+)?(?:(schedule|calendar|appointments)\s+(?:for\s+)?)?(today|tomorrow|yesterday)(?:'?s (schedule|calendar|appointments))?(?:\s+instead)?$/.exec(t);
  // Bare "today" is the Today overview, and "today's schedule" the schedule: only a move back ("back to today", "today instead") is a day.
  if (day && (day[2] !== 'today' || /\binstead$|^(?:go )?back to\b/.test(t))) return { kind: 'day', day: day[2] as DayName, ...(day[1] || day[3] ? { view: 'schedule' as const } : {}) };

  // "save as Morning", "keep this as my morning workspace", or bare "save it" (which keeps the current name).
  const save = /^(?:save|keep|store)(?: (?:this|it|the workspace|this workspace|the current workspace|my workspace))?(?: workspace)?(?: as (?:my |the )?(.+?)(?: workspace)?)?$/.exec(t);
  if (save) return { kind: 'save', name: save[1] ? title(save[1]) : '' };
  const pin = /^(un)?pin (?:this|it|the)?\s*(?:workspace)?$/.exec(t);
  if (pin) return { kind: 'pin', pinned: !pin[1] };
  if (/^(?:clear|remove|reset) (?:all )?(?:the )?filters?$/.test(t)) return { kind: 'clear-filters' };

  const propose = /^(?:add|build|create|make|set up)\s+(?:me\s+)?(?:a |an )?(?:new )?(?:system|module|feature|tracker|app|section|workflow|process)\s+(?:for|to)\s+(.+)$/.exec(t);
  if (propose) return { kind: 'propose-capability', description: propose[1]! };
  // New software ("build me a salon booking system"): Studio's job, never a layout change here.
  if (/^(?:build|create|make|design|generate|start)\s+(?:me\s+|us\s+)?(?:a |an |the |my )?(?:new )?.*\b(?:app|application|system|platform|software|website|site|portal|crm|marketplace|store|tool)\b/.test(t)) {
    return { kind: 'build', description: input.trim().replace(/^(?:(?:hey|ok|okay)[, ]+)?(?:morf|morph|zeta)[, ]+/i, '') };
  }

  const resize = /^make (?:the |my )?(.+?) (?:section |panel |list |view )?(much )?(bigger|larger|wider|taller|smaller|narrower)$/.exec(t);
  if (resize) {
    const target = targetRef(resize[1]!, vocab);
    if (target) return { kind: 'resize', target, delta: (/^(bigger|larger|wider|taller)$/.test(resize[3]!) ? 1 : -1) * (resize[2] ? 4 : 2) };
  }

  const move = /^(?:move|put|place) (?:the |my )?(.+?) (?:section |panel |list )?(?:to the (right|left)|(below|under|beneath|above|over|next to|beside) (?:the |my )?(.+))$/.exec(t);
  if (move) {
    const target = targetRef(move[1]!, vocab);
    if (target && move[2]) return { kind: 'move', target, to: { kind: move[2] as 'right' | 'left' } };
    const of = move[4] ? targetRef(move[4], vocab) : null;
    if (target && of && move[3]) {
      const rel = move[3];
      const kind = /^(below|under|beneath)$/.test(rel) ? 'below' : /^(above|over)$/.test(rel) ? 'above' : 'beside';
      return { kind: 'move', target, to: { kind, of } };
    }
  }

  const f = new RegExp(String.raw`^(?:show|filter|only show|list)\s+(?:me\s+)?(?:the\s+|my\s+|all\s+)?(quotes?|deals?)\s+(over|above|more than|greater than|under|below|less than)\s+` + NUM + '$').exec(t);
  if (f) {
    const entity = entityIn(f[1]!)!;
    return { kind: 'filter', entity, filter: { kind: 'field', field: AMOUNT_FIELD[entity]!, op: /^(over|above|more|greater)/.test(f[2]!) ? 'gt' : 'lt', value: money(f[3]!, f[4]) } };
  }

  const where = parseCustomersWhere(t);
  if (where) return where;

  // Views by name come before composition so "pull up my schedule" is never read as entities.
  if (/\b(what needs my attention|needs? (?:my )?attention|command center|what'?s urgent|what should i (?:do|look at)|overview|(?:what does )?my day(?: look like)?|plan for today|today'?s overview)\b/.test(t) || /^(?:show (?:me )?|open )?today$/.test(t)) return { kind: 'view', view: 'today' };
  const connector = /\b(?:next to|beside|alongside|side by side with|along with| and | with )\b/;
  const showVerb = /^(?:show|pull up|bring up|open|display|give me|let me see|see|switch to|go to|load)\b/;
  if (connector.test(t) && showVerb.test(t)) {
    const parts = t.replace(showVerb, '').split(connector).map((p) => parsePart(p, vocab)).filter((p): p is Part => !!p);
    if (parts.length >= 2) return { kind: 'compose', parts: parts.slice(0, 3), title: parts.map((p) => labelOf(p.entity, vocab)).join(' + ') };
  }
  if (/\b(revenue|takings|income|earnings|money coming in|sales dashboard)\b/.test(t)) return { kind: 'view', view: 'revenue' };
  if (/^(?:show |pull up |open |go to )?(?:me )?(?:my |the )?(?:tasks|to-?dos?|task list)$/.test(t) || /\b(my tasks|task board|to-?do list)\b/.test(t)) return { kind: 'view', view: 'tasks' };
  if (/^(?:show |pull up |open |go to )?(?:me )?(?:my |the |all )?(?:customers|clients|customer list|client list)$/.test(t)) return { kind: 'view', view: 'customers' };
  if (/\b(sales pipeline|pipeline|crm|sales)\b/.test(t) && showVerb.test(t)) return { kind: 'view', view: 'pipeline' };
  if (/\b(schedule|calendar|today'?s appointments|appointments today)\b/.test(t) && showVerb.test(t)) return { kind: 'view', view: 'schedule' };
  if (showVerb.test(t)) {
    const part = parsePart(t.replace(showVerb, ''), vocab);
    if (part) return part.entity === 'appointment' && !part.filters.length ? { kind: 'view', view: 'schedule' } : { kind: 'compose', parts: [part], title: labelOf(part.entity, vocab) };
  }

  const open = /^(?:open|reopen|restore|load|switch to|go back to|bring back) (?:my |the )?(.+?)(?: workspace)?$/.exec(t);
  if (open) return { kind: 'open', name: title(open[1]!) };

  return { kind: 'unknown', text: input };
}

const OPS: readonly string[] = ['eq', 'gt', 'lt', 'contains', 'within'];
export function cleanFilter(f: unknown, depth = 0): Filter | null {
  if (!f || typeof f !== 'object') return null;
  const x = f as Record<string, unknown>;
  if (x.kind === 'field') {
    return typeof x.field === 'string' && x.field.length <= 40 && typeof x.op === 'string' && OPS.includes(x.op) && (typeof x.value === 'string' || typeof x.value === 'number') && String(x.value).length <= 80
      ? { kind: 'field', field: x.field, op: x.op as FieldFilter['op'], value: x.value } : null;
  }
  if (x.kind === 'has' && depth === 0 && typeof x.entity === 'string' && Array.isArray(x.where) && x.where.length <= 4) {
    const where = x.where.map((w) => cleanFilter(w, 1));
    return where.every((w): w is FieldFilter => w?.kind === 'field') ? { kind: 'has', entity: x.entity, where } : null;
  }
  return null;
}

/**
 * Validate a model's JSON into a Command. Only views and compositions may come from a model; layout
 * edits, saves and mutations stay deterministic. Anything outside the grammar is rejected, never executed,
 * and the result still passes validateWorkspace against the live capabilities in runCommand.
 */
export function parseModelCommand(raw: unknown, known?: readonly string[] | 'any'): Command | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  // `known` is the app's own entity names (or 'any' where the caller has no app to ask: the name is then only checked for shape and
  // validateWorkspace refuses a record the app lacks). With neither, only the five roles pass.
  const allowed = (e: string) => isRole(e) || (known === 'any' ? ENTITY_SHAPE.test(e) : !!known && known.includes(e));
  switch (c.kind) {
    case 'view': { const v = viewName(c.view); return v ? { kind: 'view', view: v } : null; }
    case 'compose': {
      if (!Array.isArray(c.parts) || c.parts.length < 1 || c.parts.length > 3) return null;
      const parts: Part[] = [];
      for (const p of c.parts as Record<string, unknown>[]) {
        if (typeof p?.entity !== 'string' || !allowed(p.entity)) return null;
        const filters = Array.isArray(p.filters) ? p.filters.slice(0, 6).map((f) => cleanFilter(f)) : [];
        if (filters.some((f) => !f)) return null;
        parts.push({ entity: p.entity as EntityName, calendar: p.calendar === true, filters: filters as Filter[] });
      }
      return { kind: 'compose', parts, title: typeof c.title === 'string' && c.title.trim() ? c.title.trim().slice(0, 60) : parts.map((p) => (isRole(p.entity) ? title(p.entity) + 's' : title(p.entity))).join(' + ') };
    }
    default: return null;
  }
}

// ── Applying ────────────────────────────────────────────────────────────────

export type Effect = { readonly kind: 'save'; readonly name: string } | { readonly kind: 'open'; readonly name: string } | { readonly kind: 'pin'; readonly pinned: boolean } | { readonly kind: 'propose-isl'; readonly description: string } | { readonly kind: 'home' } | { readonly kind: 'build'; readonly description: string };
export interface Outcome { readonly ok: boolean; readonly workspace: AdaptiveWorkspace | null; readonly message: string; readonly effect?: Effect }
export interface RunContext { readonly projectId: string; readonly caps: ProjectCapabilities; readonly newId: () => string }

const usable = (caps: ProjectCapabilities, entity: string) => !!caps.entities[entity]?.read;
const notBuilt = (caps: ProjectCapabilities, entity: string) => !caps.entities[entity] ? `${title(entity)}s are not built in this app.` : `You do not have access to ${caps.entities[entity]!.label}.`;

function resolve(ws: AdaptiveWorkspace | null, ref: TargetRef): WorkspaceComponent | null {
  if (!ws) return null;
  if (ref.by === 'selected') return ws.components.find((c) => c.id === ws.selected?.componentId) ?? null;
  if (ref.by === 'calendar') return ws.components.find((c) => c.type === 'calendar') ?? ws.components.find((c) => c.type === 'appointment-list') ?? null;
  if (ref.by === 'type') return ws.components.find((c) => c.type === ref.type) ?? null;
  const pri = ws.components.filter((c) => c.dataSource === ref.entity && c.type !== 'metric-card' && c.type !== 'detail-panel');
  return pri.find((c) => c.type === 'calendar') ?? pri[0] ?? null;
}

function viewWorkspace(view: ViewName, ctx: RunContext): { ws: AdaptiveWorkspace | null; notes: string[] } {
  const { caps, projectId, newId } = ctx;
  const notes: string[] = [];
  const ok = (e: string) => { if (usable(caps, e)) return true; notes.push(notBuilt(caps, e)); return false; };
  const id = newId();
  const detail = (entity: string) => component('detail', 'detail-panel', 'Details', entity, { followSelection: true });
  if (view === 'schedule') {
    if (!ok('appointment')) return { ws: null, notes };
    const rows = [[
      { component: component('calendar', 'calendar', 'Calendar', 'appointment', { range: 'week' }), span: 8 },
      { component: component('today', 'appointment-list', "Today's appointments", 'appointment', {}, [{ kind: 'field', field: 'start', op: 'within', value: 'today' }]), span: 4 },
    ], [
      { component: component('upcoming', 'data-table', 'Upcoming jobs', 'appointment', { columns: ['title', 'staff', 'start', 'status'] }, [{ kind: 'field', field: 'start', op: 'within', value: 'upcoming' }]), span: 8 },
      { component: detail('appointment'), span: 4 },
    ]];
    return { ws: buildWorkspace({ id, name: 'Schedule', projectId, rows }), notes };
  }
  if (view === 'pipeline') {
    if (!ok('deal')) return { ws: null, notes };
    const rows = [[
      { component: component('value', 'metric-card', 'Pipeline value', 'deal', { aggregate: 'sum', field: 'value', format: 'money' }), span: 4 },
      { component: component('count', 'metric-card', 'Deals', 'deal', { aggregate: 'count' }), span: 4 },
      { component: component('stages', 'chart', 'Value by stage', 'deal', { groupBy: 'stage', field: 'value' }), span: 4 },
    ], [{ component: component('board', 'kanban', 'Pipeline', 'deal', { groupBy: 'stage', titleField: 'title', valueField: 'value' }), span: 12 }],
    [{ component: detail('deal'), span: 12 }]];
    return { ws: buildWorkspace({ id, name: 'Sales pipeline', projectId, rows }), notes };
  }
  if (view === 'customers') return customersView(ctx, id, notes);
  if (view === 'revenue') return revenueView(ctx, id, notes);
  if (view === 'tasks') return tasksView(ctx, id, notes);
  const row1: { component: WorkspaceComponent; span: number }[] = [];
  if (ok('quote')) row1.push({ component: component('open-quotes', 'metric-card', 'Open quotes', 'quote', { aggregate: 'count' }, [{ kind: 'field', field: 'status', op: 'eq', value: 'open' }]), span: 4 });
  if (usable(caps, 'appointment')) row1.push({ component: component('next', 'metric-card', 'Appointments today', 'appointment', { aggregate: 'count' }, [{ kind: 'field', field: 'start', op: 'within', value: 'today' }]), span: 4 });
  else notes.push(notBuilt(caps, 'appointment'));
  const row2: typeof row1 = [];
  if (usable(caps, 'quote')) row2.push({ component: component('quotes', 'data-table', 'Outstanding quotes', 'quote', { columns: ['title', 'amount', 'status'] }, [{ kind: 'field', field: 'status', op: 'eq', value: 'open' }]), span: 6 });
  if (usable(caps, 'appointment')) row2.push({ component: component('appts', 'appointment-list', 'Upcoming appointments', 'appointment', {}, [{ kind: 'field', field: 'start', op: 'within', value: 'upcoming' }]), span: 6 });
  const row3: typeof row1 = [];
  if (usable(caps, 'task')) row3.push({ component: component('tasks', 'data-table', 'Important tasks', 'task', { columns: ['title', 'due', 'status'] }, [{ kind: 'field', field: 'status', op: 'eq', value: 'open' }]), span: 6 });
  if (usable(caps, 'deal')) row3.push({ component: component('opps', 'data-table', 'Sales opportunities', 'deal', { columns: ['title', 'value', 'stage'] }), span: 6 });
  notes.push('Pending approvals are not built in this app.');
  const rows = [row1, row2, row3].filter((r) => r.length);
  // None of the roles: Today is the app's own records.
  if (!rows.length) return overviewView(ctx, id, notes);
  // Otherwise the records beyond the roles get a count each, so Today never hides what the app holds.
  const extras = extraCounts(caps);
  if (extras.length) rows.push(extras);
  return { ws: buildWorkspace({ id, name: 'Today', projectId, rows }), notes };
}

type Cell = { component: WorkspaceComponent; span: number };
type Built = { ws: AdaptiveWorkspace | null; notes: string[] };

/** The records this app has that are none of the five roles, readable by this member. */
const extraEntities = (caps: ProjectCapabilities): string[] => Object.entries(caps.entities).filter(([name, c]) => c.read && !isRole(name)).map(([name]) => name);

/** One count per extra record, side by side (at most four), each as wide as the row allows. */
function extraCounts(caps: ProjectCapabilities): Cell[] {
  const names = extraEntities(caps).slice(0, 4);
  const span = names.length ? Math.floor(12 / names.length) : 12;
  return names.map((name, n) => ({ component: component(`count-${name}`, 'metric-card', caps.entities[name]!.label, name, { aggregate: 'count' }), span: n === names.length - 1 ? 12 - span * (names.length - 1) : span }));
}

/**
 * Today for an app whose records fit none of the roles (a site, its equipment, its service calls): a count of each,
 * then the tables themselves. Built only from what the app declares, so nothing here is invented.
 */
function overviewView(ctx: RunContext, id: string, notes: string[]): Built {
  const { caps, projectId } = ctx;
  const names = extraEntities(caps);
  if (!names.length) return { ws: null, notes };
  // Lead with the record that has a date (the work to be done), else the first the app lists.
  const dated = names.find((n) => Object.values(caps.entities[n]!.fields).includes('date'));
  const lead = dated ?? names[0]!;
  const rest = names.filter((n) => n !== lead).slice(0, 2);
  const cols = (n: string) => Object.keys(caps.entities[n]!.fields).filter((f) => f !== 'id' && !f.endsWith('Id') && !/^(?:tenant|created|updated)/i.test(f)).slice(0, 5);
  const rows: Cell[][] = [extraCounts(caps), [
    { component: component('lead-table', 'data-table', caps.entities[lead]!.label, lead, { columns: cols(lead) }), span: 8 },
    { component: component('detail', 'detail-panel', 'Details', lead, { followSelection: true }), span: 4 },
  ]];
  if (rest.length) rows.push(rest.map((n, k) => ({ component: component(`table-${n}`, 'data-table', caps.entities[n]!.label, n, { columns: cols(n) }), span: k === rest.length - 1 ? 12 - Math.floor(12 / rest.length) * (rest.length - 1) : Math.floor(12 / rest.length) })));
  return { ws: buildWorkspace({ id, name: 'Today', projectId, rows }), notes: [...notes, 'This app has no schedule, quotes, deals or tasks, so Today shows its own records.'] };
}

const has = (caps: ProjectCapabilities, entity: string, field: string) => field in (caps.entities[entity]?.fields ?? {});
/** The first of `want` the entity really has: columns name only fields the app serves. */
const columnsOf = (caps: ProjectCapabilities, entity: string, want: readonly string[]) => want.filter((f) => has(caps, entity, f));

function customersView(ctx: RunContext, id: string, notes: string[]): Built {
  const { caps, projectId } = ctx;
  if (!usable(caps, 'customer')) return { ws: null, notes: [...notes, notBuilt(caps, 'customer')] };
  const row1: Cell[] = [{ component: component('customer-count', 'metric-card', 'Customers', 'customer', { aggregate: 'count' }), span: 4 }];
  if (usable(caps, 'appointment') && has(caps, 'appointment', 'start')) {
    row1.push({ component: component('booked-today', 'metric-card', 'Booked today', 'appointment', { aggregate: 'count' }, [{ kind: 'field', field: 'start', op: 'within', value: 'today' }]), span: 4 });
  }
  const rows: Cell[][] = [row1, [
    { component: component('customers', 'data-table', 'Customers', 'customer', { columns: columnsOf(caps, 'customer', ['name', 'email', 'phone']) }), span: 8 },
    { component: component('detail', 'detail-panel', 'Details', 'customer', { followSelection: true }), span: 4 },
  ]];
  return { ws: buildWorkspace({ id, name: 'Customers', projectId, rows }), notes };
}

/** Money the app actually records: deal values and quoted amounts. Nothing is estimated. */
function revenueView(ctx: RunContext, id: string, notes: string[]): Built {
  const { caps, projectId } = ctx;
  const deals = usable(caps, 'deal') && has(caps, 'deal', 'value');
  const quotes = usable(caps, 'quote') && has(caps, 'quote', 'amount');
  if (!deals && !quotes) return { ws: null, notes: [...notes, 'Nothing in this app records money yet (no deals or quotes with an amount).'] };
  const row1: Cell[] = [];
  const row2: Cell[] = [];
  if (deals) {
    row1.push({ component: component('deal-value', 'metric-card', 'Deal value', 'deal', { aggregate: 'sum', field: 'value', format: 'money' }), span: quotes ? 3 : 6 });
    if (has(caps, 'deal', 'stage')) row2.push({ component: component('value-by-stage', 'chart', 'Value by stage', 'deal', { groupBy: 'stage', field: 'value' }), span: quotes ? 6 : 12 });
  }
  if (quotes) {
    row1.push({ component: component('quoted', 'metric-card', 'Quoted', 'quote', { aggregate: 'sum', field: 'amount', format: 'money' }), span: deals ? 3 : 6 });
    row1.push({ component: component('quote-count', 'metric-card', 'Quotes', 'quote', { aggregate: 'count' }), span: deals ? 3 : 6 });
    if (has(caps, 'quote', 'status')) row2.push({ component: component('quoted-by-status', 'chart', 'Quoted by status', 'quote', { groupBy: 'status', field: 'amount' }), span: deals ? 6 : 12 });
  }
  if (!deals) notes.push('Deals are not built in this app.');
  if (!quotes) notes.push('Quotes are not built in this app.');
  const entity = quotes ? 'quote' : 'deal';
  const rows: Cell[][] = [row1, row2, [
    { component: component('money-rows', 'data-table', quotes ? 'Quotes' : 'Deals', entity, { columns: columnsOf(caps, entity, ['title', quotes ? 'amount' : 'value', quotes ? 'status' : 'stage']) }), span: 8 },
    { component: component('detail', 'detail-panel', 'Details', entity, { followSelection: true }), span: 4 },
  ]].filter((r) => r.length);
  return { ws: buildWorkspace({ id, name: 'Revenue', projectId, rows }), notes };
}

function tasksView(ctx: RunContext, id: string, notes: string[]): Built {
  const { caps, projectId } = ctx;
  if (!usable(caps, 'task')) return { ws: null, notes: [...notes, notBuilt(caps, 'task')] };
  const status = has(caps, 'task', 'status');
  const row1: Cell[] = [{ component: component('task-count', 'metric-card', 'Tasks', 'task', { aggregate: 'count' }), span: status ? 6 : 12 }];
  if (status) row1.push({ component: component('open-tasks', 'metric-card', 'Open', 'task', { aggregate: 'count' }, [{ kind: 'field', field: 'status', op: 'eq', value: 'open' }]), span: 6 });
  const rows: Cell[][] = [row1];
  if (status) rows.push([{ component: component('board', 'kanban', 'Tasks by status', 'task', { groupBy: 'status', titleField: 'title' }), span: 12 }]);
  rows.push([
    { component: component('tasks', 'data-table', 'All tasks', 'task', { columns: columnsOf(caps, 'task', ['title', 'due', 'status']) }), span: 8 },
    { component: component('detail', 'detail-panel', 'Details', 'task', { followSelection: true }), span: 4 },
  ]);
  return { ws: buildWorkspace({ id, name: 'Tasks', projectId, rows }), notes };
}

function composeWorkspace(cmd: Extract<Command, { kind: 'compose' }>, ctx: RunContext): { ws: AdaptiveWorkspace | null; notes: string[] } {
  const notes: string[] = [];
  const parts = cmd.parts.filter((p) => { if (usable(ctx.caps, p.entity)) return true; notes.push(notBuilt(ctx.caps, p.entity)); return false; });
  if (parts.length === 0) return { ws: null, notes };
  const span = Math.floor(12 / parts.length);
  const row = parts.map((p, n) => {
    const cid = `${p.entity}-${n}`;
    const label = isRole(p.entity) ? title(p.entity) + 's' : ctx.caps.entities[p.entity]?.label ?? title(p.entity);
    const c = p.entity === 'appointment' ? component(cid, p.calendar ? 'calendar' : 'appointment-list', p.calendar ? 'Calendar' : 'Appointments', 'appointment', {}, p.filters)
      : p.entity === 'deal' ? component(cid, 'kanban', 'Pipeline', 'deal', { groupBy: 'stage', titleField: 'title', valueField: 'value' }, p.filters)
      : component(cid, 'data-table', p.filters.some((f) => f.kind === 'field' && f.value === 'open') && p.entity === 'quote' ? 'Open quotes' : label, p.entity, {}, p.filters);
    return { component: c, span };
  });
  const detailEntity = parts[0]!.entity;
  const rows = [row, [{ component: component('detail', 'detail-panel', 'Details', detailEntity, { followSelection: true }), span: 12 }]];
  return { ws: buildWorkspace({ id: ctx.newId(), name: cmd.title, projectId: ctx.projectId, rows }), notes };
}

function place(spec: PlaceSpec, ws: AdaptiveWorkspace): Placement | null {
  if (!('of' in spec)) return { kind: spec.kind };
  const of = resolve(ws, spec.of);
  if (!of) return null;
  return spec.kind === 'beside' ? { kind: 'beside', of: of.id, side: 'right' } : { kind: spec.kind, of: of.id };
}

const describe = (c: WorkspaceComponent) => `${c.title.toLowerCase()} section`;

export function runCommand(current: AdaptiveWorkspace | null, cmd: Command, ctx: RunContext): Outcome {
  const keep = (message: string, ok = false): Outcome => ({ ok, workspace: current, message });
  const finish = (ws: AdaptiveWorkspace, message: string): Outcome => {
    const problems = validateWorkspace(ws, ctx.caps);
    return problems.length ? keep(`Nothing changed. ${problems[0]!.message}`) : { ok: true, workspace: ws, message };
  };

  switch (cmd.kind) {
    case 'view':
    case 'compose': {
      const built = cmd.kind === 'view' ? viewWorkspace(cmd.view, ctx) : composeWorkspace(cmd, ctx);
      if (!built.ws) {
        const why = built.notes[0] ?? 'That is not available.';
        return { ...keep(`${why} Nothing was invented. I can propose adding it through ISL.`), effect: { kind: 'propose-isl', description: cmd.kind === 'view' ? cmd.view : cmd.title } };
      }
      // Keep the same workspace identity and the user's selection when the view is the one already open.
      const ws = current && current.name === built.ws.name && current.projectId === built.ws.projectId ? { ...built.ws, id: current.id, pinned: current.pinned } : built.ws;
      return finish(ws, `${built.ws.name} is open.${built.notes.length ? ' ' + built.notes.join(' ') : ''}`);
    }
    case 'resize': {
      const c = resolve(current, cmd.target);
      if (!current || !c) return keep(cmd.target.by === 'selected' ? 'Select a section first, then tell me to resize it.' : 'I do not see that section in this workspace.');
      const next = resizeComponent(current, c.id, cmd.delta);
      return next === current ? keep(`The ${describe(c)} cannot get ${cmd.delta > 0 ? 'wider' : 'narrower'} here.`) : finish(next, `The ${describe(c)} is ${cmd.delta > 0 ? 'wider' : 'narrower'}.`);
    }
    case 'move': {
      const c = resolve(current, cmd.target);
      if (!current || !c) return keep('I do not see that section in this workspace.');
      const to = place(cmd.to, current);
      if (!to) return keep('I do not see the section you want it moved next to.');
      const next = moveComponent(current, c.id, to);
      return next === current ? keep(`The ${describe(c)} is already there.`) : finish(next, `Moved the ${describe(c)}.`);
    }
    case 'filter': {
      if (!current) return keep('Open a workspace first.');
      const targets = current.components.filter((c) => c.dataSource === cmd.entity && c.type !== 'detail-panel');
      if (targets.length === 0) return keep(`There is no ${cmd.entity} section open. Ask me to show ${cmd.entity}s first.`);
      const same = (f: Filter) => f.kind === 'field' && f.field === cmd.filter.field && (f.op === 'gt' || f.op === 'lt');
      const next = { ...current, components: current.components.map((c) => (targets.includes(c) ? { ...c, filters: [...c.filters.filter((f) => !same(f)), cmd.filter] } : c)) };
      return finish(next, `Showing ${cmd.entity}s ${cmd.filter.op === 'gt' ? 'over' : 'under'} ${Number(cmd.filter.value).toLocaleString('en-US')}.`);
    }
    case 'clear-filters':
      return current ? finish({ ...current, filters: [], components: current.components.map((c) => ({ ...c, filters: [] })) }, 'Filters cleared.') : keep('Open a workspace first.');
    case 'save': {
      if (!current) return keep('There is nothing to save yet.');
      const name = cmd.name || current.name;
      return { ok: true, workspace: { ...current, name }, message: `Saved as ${name}.`, effect: { kind: 'save', name } };
    }
    case 'pin':
      return current ? { ok: true, workspace: { ...current, pinned: cmd.pinned }, message: cmd.pinned ? 'Pinned.' : 'Unpinned.', effect: { kind: 'pin', pinned: cmd.pinned } } : keep('There is nothing to pin yet.');
    case 'open':
      return { ok: true, workspace: current, message: `Opening ${cmd.name}.`, effect: { kind: 'open', name: cmd.name } };
    case 'propose-capability':
      return { ok: true, workspace: current, message: `That is a new capability, not a different view: "${cmd.description}" does not exist in this app. I can draft an ISL change for it; nothing is built until it passes the compiler and ShipGate.`, effect: { kind: 'propose-isl', description: cmd.description } };
    case 'home':
      return { ok: true, workspace: null, message: 'Back to Home.', effect: { kind: 'home' } };
    case 'build':
      return { ok: true, workspace: current, message: `Opening Studio to build: "${cmd.description}".`, effect: { kind: 'build', description: cmd.description } };
    case 'day': {
      // The same sections, moved to another day: layout, selection and the other filters stay as they are.
      const dated = (ws: AdaptiveWorkspace | null) => !!ws?.components.some((c) => c.filters.some(isDayFilter));
      let base = current;
      if (!base || !dated(base) || (cmd.view && base.name !== 'Schedule')) {
        // Nothing dated is open (or the owner named the schedule): open it, keeping its identity if it is the one on screen.
        const built = viewWorkspace(cmd.view ?? 'schedule', ctx);
        if (!built.ws) return keep(built.notes[0] ?? 'Nothing here has dates to move.');
        base = current && current.name === built.ws.name ? { ...built.ws, id: current.id, pinned: current.pinned } : built.ws;
      }
      const label = cmd.day === 'today' ? 'Today' : cmd.day === 'tomorrow' ? 'Tomorrow' : 'Yesterday';
      const next = {
        ...base,
        components: base.components.map((c) => {
          if (!c.filters.some(isDayFilter) && c.type !== 'calendar') return c;
          const filters = c.filters.map((f) => (isDayFilter(f) ? { ...f, value: cmd.day } : f));
          const title = /^(Today|Tomorrow|Yesterday)'s /.test(c.title) ? c.title.replace(/^(Today|Tomorrow|Yesterday)'s /, `${label}'s `) : c.title;
          return c.type === 'calendar' ? { ...c, title, filters, configuration: { ...c.configuration, day: cmd.day } } : { ...c, title, filters };
        }),
      };
      return finish(next, `Showing ${cmd.day}.`);
    }
    case 'unknown':
      return keep(`I did not understand "${cmd.text}". Try "show today's schedule", "show the sales pipeline", "show appointments next to open quotes", or "make the calendar wider".`);
  }
}

/** A filter that pins a section to one day (`start within today`), which "tomorrow instead" moves. */
function isDayFilter(f: Filter): boolean {
  return f.kind === 'field' && f.op === 'within' && (DAY_NAMES as readonly unknown[]).includes(f.value);
}
