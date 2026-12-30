/**
 * What Morf Live keeps on this Mac: the owner's saved capabilities (a workflow that worked, to run again) and the fixes
 * they applied (so the chart can mark them and say honestly whether activation came back yet).
 */
import type { LiveSourceKind, LiveWeek } from '../../shared/live-api';
import type { MorphOutcome, WidgetCatalog } from '../../../../packages/contracts/src/index';
import { contractorOsCatalog } from '../../../../packages/widgets/src/catalog/contractor-os.js';
import {
  MorphSession,
  explain,
  resolveMorph,
  widgetRequestEntry,
  type CatalogChooser,
  type MorphEventName,
  type MorphProject,
  type WidgetRequestEntry,
} from '../../../../packages/morph/src/index.js';

const CAPABILITIES = 'morf.live.capabilities';
const CHANGES = 'morf.live.changes';
const DAY = 86_400_000;

export interface LiveCapability {
  readonly id: string;
  readonly name: string;
  readonly createdAt: string;
  readonly source: LiveSourceKind;
  readonly app: string;
  readonly appName: string;
  readonly signup: string;
  readonly activation: string;
  readonly root: string | null;
  readonly repoName: string | null;
  /** The verified analysis steps it repeats, in words. */
  readonly steps: readonly string[];
  /** What it may do, and who decides. */
  readonly actions: readonly string[];
  readonly runs: number;
  readonly lastRunAt: string | null;
}

export interface LiveAppliedChange {
  readonly source: LiveSourceKind;
  readonly app: string;
  /** Local application time; never treated as a production deployment. */
  readonly at: string;
  readonly beforeRate?: number;
  readonly deployment?: { readonly at: string; readonly version: string; readonly confirmedAt: string };
  readonly taskId: string;
  readonly files: readonly string[];
}

function read<T>(key: string): T[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}
function write<T>(key: string, items: readonly T[]): void {
  try { localStorage.setItem(key, JSON.stringify(items)); } catch { /* storage off: kept for this session only */ }
}

export const ACTIVATION_STEPS = [
  'Weekly signup cohorts, and who activated within 7 days',
  'The week that moved most against the three before it (at least 20 signups, at least 5 points)',
  'Changes in the repo from three weeks before that week to its end, ranked by what points at them',
  'A possible cause, citing only those changes',
] as const;
export const ACTIVATION_ACTIONS = ['Build a fix in an isolated copy, with a test that proves it', 'You approve before anything is written'] as const;

export function readCapabilities(): LiveCapability[] {
  return read<LiveCapability>(CAPABILITIES);
}

export function saveCapability(input: Omit<LiveCapability, 'id' | 'createdAt' | 'steps' | 'actions' | 'runs' | 'lastRunAt' | 'name'> & { name?: string }, now = new Date()): LiveCapability {
  const all = readCapabilities();
  const same = all.find((c) => c.source === input.source && c.app === input.app && c.signup === input.signup && c.activation === input.activation && c.root === input.root);
  if (same) return same;
  const capability: LiveCapability = {
    ...input,
    id: `cap-${now.getTime().toString(36)}`,
    name: input.name ?? 'Activation Investigator',
    createdAt: now.toISOString(),
    steps: [...ACTIVATION_STEPS],
    actions: [...ACTIVATION_ACTIONS],
    runs: 1,
    lastRunAt: now.toISOString(),
  };
  write(CAPABILITIES, [capability, ...all]);
  return capability;
}

export function recordRun(id: string, now = new Date()): void {
  write(CAPABILITIES, readCapabilities().map((c) => (c.id === id ? { ...c, runs: c.runs + 1, lastRunAt: now.toISOString() } : c)));
}

export function readChanges(source: LiveSourceKind, app: string): LiveAppliedChange[] {
  return read<LiveAppliedChange>(CHANGES).filter((c) => c.source === source && c.app === app);
}

export function recordChange(change: LiveAppliedChange): void {
  write(CHANGES, [change, ...read<LiveAppliedChange>(CHANGES)].slice(0, 50));
}

/** Owner records the version and time they observed in production. No automatic deployment is inferred. */
export function recordDeployment(change: LiveAppliedChange, input: { at: string; version: string }, now = new Date()): LiveAppliedChange {
  const at = Date.parse(input.at);
  const applied = Date.parse(change.at);
  const version = input.version.trim().slice(0, 200);
  if (!version || !Number.isFinite(at) || !Number.isFinite(applied) || at < applied || at > now.getTime()) throw new Error('Enter the deployed version and a deployment time between local apply and now.');
  const next = { ...change, deployment: { at: new Date(at).toISOString(), version, confirmedAt: now.toISOString() } };
  write(CHANGES, read<LiveAppliedChange>(CHANGES).map((c) => c.source === change.source && c.app === change.app && c.taskId === change.taskId ? next : c));
  return next;
}

/**
 * After a fix: only cohorts that signed up entirely after it, and have had their 7 days, can say whether activation came
 * back. Until there is one, the outcome is not established.
 */
export function monitorStatus(weeks: readonly LiveWeek[], change: LiveAppliedChange, before: number | null): { established: false; note: string } | { established: true; rate: number; before: number; note: string } {
  if (!change.deployment || !change.deployment.version.trim() || !Number.isFinite(Date.parse(change.deployment.at))) return { established: false, note: 'Waiting for deployment confirmation. The fix was applied locally; record the version and time you observed in production before measuring its outcome.' };
  const at = Date.parse(change.deployment.at);
  const after = weeks.filter((w) => Date.parse(`${w.week}T00:00:00Z`) >= at && !w.maturing && w.signups > 0);
  const since = new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  if (!after.length) {
    const ready = new Date(at + 14 * DAY).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return { established: false, note: `Outcome not yet established. People who sign up after deployment on ${since} need their 7 days; the first full week reads around ${ready}.` };
  }
  if (before === null || !Number.isFinite(before)) return { established: false, note: 'Mature cohorts are available after deployment, but the earlier comparison baseline is unavailable. Review the current analytics without attributing an outcome.' };
  const rate = after.reduce((s, w) => s + w.activated, 0) / after.reduce((s, w) => s + w.signups, 0);
  const pct = (r: number) => `${Math.round(r * 100)}%`;
  return { established: true, rate, before, note: `After the confirmed deployment on ${since}: ${pct(rate)} activated within 7 days, against ${pct(before)} before the drop. This comparison does not establish that the fix caused the change.` };
}

// ── Morph: typed question -> one catalog widget (read-only) ──────────────────────────────────────

const WIDGET_REQUESTS = 'morf.morph.widget-requests';

/** One morph session per app run: the model-call counter (cost guard) lives here. */
export const morphSession = new MorphSession(20);

function trackMorph(event: MorphEventName, props: Record<string, string | boolean>): void {
  try {
    window.wholestackSystem?.track(event, props);
  } catch {
    /* analytics never breaks the app */
  }
}

export interface MorphAskOptions {
  catalog?: WidgetCatalog;
  projects?: readonly MorphProject[];
  timeZone?: string;
  now?: Date;
  /**
   * Model choice among catalog ids, used only when the grammar is ambiguous. The renderer holds
   * no model keys, so this is absent until main exposes a chooser (docs/handoff/lane-4-report.md).
   */
  chooser?: CatalogChooser;
}

/** Resolve what the owner typed against the widget catalog. Never writes; never generates UI. */
export function resolveMorphAsk(text: string, opts: MorphAskOptions = {}): Promise<MorphOutcome> {
  return resolveMorph(text, opts.catalog ?? contractorOsCatalog, {
    now: opts.now,
    timeZone: opts.timeZone,
    projects: opts.projects,
    chooser: opts.chooser,
    session: morphSession,
    onEvent: trackMorph,
  });
}

/** The owner picked a suggested widget: open it with its defaults. */
export function morphPick(widgetId: string, utterance: string, opts: Pick<MorphAskOptions, 'catalog' | 'now' | 'timeZone'> = {}): MorphOutcome {
  const spec = (opts.catalog ?? contractorOsCatalog).widgets.find((w) => w.id === widgetId);
  if (!spec) return { ok: false, reason: 'no_widget', suggestions: [] };
  const params = { ...spec.defaultParams };
  return {
    ok: true,
    plan: {
      utterance, widgetId: spec.id, viewId: spec.viewId, params, confidence: 1, alternatives: [], resolver: 'grammar',
      explanation: explain(spec, params, undefined, { now: opts.now, timeZone: opts.timeZone }),
    },
  };
}

/**
 * "Request a widget". Kept on this Mac until main exposes a bridge that appends to the project's
 * docs/widget-requests.jsonl (packages/morph/src/node/widget-requests.ts does the append).
 */
export function recordWidgetRequest(text: string, outcome: Extract<MorphOutcome, { ok: false }>, now = new Date(), catalog: WidgetCatalog = contractorOsCatalog): WidgetRequestEntry {
  const entry = widgetRequestEntry(text, outcome, catalog.blueprintId, now);
  write(WIDGET_REQUESTS, [entry, ...read<WidgetRequestEntry>(WIDGET_REQUESTS)].slice(0, 100));
  return entry;
}

export function readWidgetRequests(): WidgetRequestEntry[] {
  return read<WidgetRequestEntry>(WIDGET_REQUESTS);
}
