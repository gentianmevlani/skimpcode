/**
 * The views bridge (`window.wholestackViews`): how the desktop reads a generated app's
 * contract views (`GET /api/views/:id`, packages/runtime/src/views/http.ts) and asks morph's
 * model chooser, without the renderer ever holding a session cookie or a model key.
 *
 * Main resolves the project's running app (loopback only), signs in as the owner through the
 * app's fenced dev sign-in, and calls ONLY `/api/views/<id>`: this is not a generic fetch.
 * A 200 body is returned exactly as the app sent it (a `ViewResult` with its provenance);
 * anything else comes back as `{ ok: false, error }` with the app's own owner-readable message.
 */
import type { ViewResult } from '../../../packages/contracts/src/index';

import type { ThinkAsk, ThinkReply } from './business-think.js';
import type { ExtrasPlanAnswer, ExtrasPlanRequest } from './extras-agent.js';
import type { JobsPlanAnswer, JobsPlanRequest } from './jobs-agent.js';
import type { InventoryPlanAnswer, InventoryPlanRequest } from './inventory-agent.js';

export const VIEWS_CHANNELS = {
  query: 'views:query',
  context: 'views:context',
  chooseFromCatalog: 'morph:choose-from-catalog',
  chooseAnswer: 'morph:choose-answer',
  /** Morf works out a question his ready-made answers could not take: one model turn (shared/business-think.ts). */
  think: 'morph:think',
  widgetRequest: 'morph:widget-request',
  authorizeWrite: 'views:authorize-write',
  planExtras: 'views:plan-extras',
  planJobs: 'views:plan-jobs',
  planInventory: 'views:plan-inventory',
} as const;

/** What the renderer shows when no app is running for the project (Lane 3's view-bridge shows `error` verbatim). */
export const VIEWS_NOT_CONNECTED = "Views are not connected: start this project's app to read its figures.";

/** The Settings section id; `settings.extras[PROJECT_TIME_ZONES_KEY]` = `{ [projectId]: IANA zone }`. */
export const PROJECT_TIME_ZONES_KEY = 'project-time-zones';
/** Owner/override tag of a project's blueprint: `settings.extras[PROJECT_BLUEPRINTS_KEY]` = `{ [projectId]: blueprintId }`. */
export const PROJECT_BLUEPRINTS_KEY = 'project-blueprints';

export const VIEW_ID = /^[a-z][a-z0-9_]{0,63}$/;
const PARAM_KEY = /^[a-z][a-z0-9_]{0,39}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Keys the HTTP route reserves for paging and identity; the bridge never forwards them. */
const RESERVED = new Set(['page_size', 'cursor', 'tenant_id', 'tenantid', 'tz', 'time_zone']);

export type ViewsAnswer = ViewResult | { ok: false; error: string; code?: 'not_connected' | 'refused' | 'invalid' | 'failed' };

export interface ViewsContext {
  readonly projectId: string | null;
  /** A running app answers for this project on this Mac. */
  readonly connected: boolean;
  /** `contractor-os` when the project was generated from that blueprint; null when unknown. */
  readonly blueprintId: string | null;
  /** The owner's IANA zone for this project ("this month" means the owner's month). */
  readonly timeZone: string;
  /** The generated app's design-DNA family, when it has one. */
  readonly family: string | null;
}

export interface CatalogChoiceAsk {
  readonly utterance: string;
  readonly shortlist: readonly string[];
}

/** A business question the words left unsure, and the answer kinds they narrowed it to. */
export interface AnswerChoiceAsk {
  readonly question: string;
  readonly shortlist: readonly string[];
}

export interface WidgetRequestAsk {
  readonly utterance: string;
  readonly reason: 'no_widget' | 'ambiguous' | 'unsupported_param';
  readonly suggestions: readonly string[];
}

/** A talk-driven change for the Volition kernel to rule on (src/data/local-writer.ts's WriteDelta). */
export interface WriteAsk {
  readonly entity: string;
  readonly op: 'insert' | 'update';
  readonly values: Record<string, unknown>;
  readonly match?: { readonly id: string };
}

export interface WriteAnswer {
  readonly allowed: boolean;
  readonly reason?: string;
}

export interface WholestackViewsBridge {
  query(viewId: string, params: Record<string, unknown>, projectId?: string | null): Promise<ViewsAnswer>;
  context(projectId?: string | null): Promise<ViewsContext>;
  /** Main runs model-adapter's chooseFromCatalog where the keys live; null = no choice (never an id outside the catalog). */
  chooseFromCatalog(ask: CatalogChoiceAsk): Promise<unknown>;
  /** Main asks the model which business answer a question means: `{ kind }` from main's own list, or null. */
  chooseAnswer(ask: AnswerChoiceAsk): Promise<unknown>;
  /** One model turn for Morf working out a question; the renderer runs the tools (shared/business-think.ts). */
  think(ask: ThinkAsk): Promise<ThinkReply>;
  /** Appends to the project's docs/widget-requests.jsonl. */
  requestWidget(ask: WidgetRequestAsk, projectId?: string | null): Promise<{ ok: boolean; error?: string }>;
  /** Main runs the owner's Volition kernel, which needs Node. This only rules on a change; the renderer's writer applies it. */
  authorizeWrite(ask: WriteAsk, tenantId: string): Promise<WriteAnswer>;
  planExtras(ask: ExtrasPlanRequest): Promise<ExtrasPlanAnswer>;
  planJobs(ask: JobsPlanRequest): Promise<JobsPlanAnswer>;
  planInventory(ask: InventoryPlanRequest): Promise<InventoryPlanAnswer>;
}

export function isIanaTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/** The zone this machine is in, valid or UTC. */
export function machineTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isIanaTimeZone(tz) ? tz : 'UTC';
  } catch {
    return 'UTC';
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const ENTITY_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/;

/** What main hands the kernel from a renderer's ask. Anything malformed is null, which main denies: never repaired. */
export function parseWriteAsk(raw: unknown): WriteAsk | null {
  if (!isRecord(raw) || typeof raw.entity !== 'string' || !ENTITY_NAME.test(raw.entity)) return null;
  if ((raw.op !== 'insert' && raw.op !== 'update') || !isRecord(raw.values)) return null;
  if (raw.match === undefined) return { entity: raw.entity, op: raw.op, values: raw.values };
  if (!isRecord(raw.match) || typeof raw.match.id !== 'string' || !raw.match.id) return null;
  return { entity: raw.entity, op: raw.op, values: raw.values, match: { id: raw.match.id } };
}

/** `{ [projectId]: zone }` from settings extras; invalid entries are dropped. */
export function projectTimeZones(extras: Record<string, unknown> | undefined): Record<string, string> {
  const raw = extras?.[PROJECT_TIME_ZONES_KEY];
  const out: Record<string, string> = {};
  if (isRecord(raw)) for (const [id, tz] of Object.entries(raw)) if (id && id.length <= 512 && isIanaTimeZone(tz)) out[id] = tz;
  return out;
}

export function projectBlueprints(extras: Record<string, unknown> | undefined): Record<string, string> {
  const raw = extras?.[PROJECT_BLUEPRINTS_KEY];
  const out: Record<string, string> = {};
  if (isRecord(raw)) for (const [id, bp] of Object.entries(raw)) if (id && typeof bp === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(bp)) out[id] = bp;
  return out;
}

/**
 * Renderer params → what the bridge forwards: plain keys, scalar values or an inclusive `{from,to}`.
 * Anything else (nested objects, reserved keys, oversized values) is refused, not dropped silently.
 */
export function sanitizeViewParams(raw: unknown): { ok: true; params: Record<string, string | number | boolean | { from: string; to: string }> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, params: {} };
  if (!isRecord(raw)) return { ok: false, error: 'View params must be an object.' };
  const entries = Object.entries(raw);
  if (entries.length > 12) return { ok: false, error: 'Too many view params.' };
  const params: Record<string, string | number | boolean | { from: string; to: string }> = {};
  for (const [key, value] of entries) {
    if (!PARAM_KEY.test(key) || RESERVED.has(key.toLowerCase())) return { ok: false, error: `View param "${key.slice(0, 40)}" is not allowed.` };
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') {
      if (value.length > 200) return { ok: false, error: `View param "${key}" is too long.` };
      params[key] = value;
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) return { ok: false, error: `View param "${key}" is not a number.` };
      params[key] = value;
    } else if (typeof value === 'boolean') params[key] = value;
    else if (isRecord(value) && Object.keys(value).length === 2 && typeof value.from === 'string' && typeof value.to === 'string' && ISO_DATE.test(value.from) && ISO_DATE.test(value.to)) {
      params[key] = { from: value.from, to: value.to };
    } else return { ok: false, error: `View param "${key}" has an unsupported value.` };
  }
  return { ok: true, params };
}
