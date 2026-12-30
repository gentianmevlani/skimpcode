/**
 * The connected-app layer the desktop and its widgets use (owner, 2026-11-11, prompt 13): "One understandable place to see
 * available and connected apps; connect; identify connected account + workspace; choose defaults; switch accounts;
 * reconnect expired/revoked; disconnect ... Widgets and workspace store connection REFERENCES only; credentials stay in the
 * secure integration layer ... a connected capability is introduced only when wanted; request only the connection needed;
 * after setup return to the intended task ... Deduplicate simultaneous connect requests to the same service. After
 * reconnect, resume read operations only if still relevant; revalidate pending external actions and never repeat a
 * confirmed one. On disconnect/account change, invalidate cached views and pending operations so another account's
 * content can't show under the new identity."
 *
 * Main owns every credential (electron/integrations-service.ts, the keychain vault); this file only ever sees the masked
 * overview. It keeps:
 *  - the views (state.ts) built from main's real state, with `connecting` while a sign-in runs here;
 *  - one attempt per service: a second connect for the same service joins the first (main also joins sign-ins);
 *  - the task that waited on a connection (from the widget runtime's `onSettled`), kept on this Mac as references only,
 *    so after the sign-in Morf goes back to it: a read runs again if it still matters, a send is put back for the
 *    owner's own Send and never repeated once it went;
 *  - identities: when an account is disconnected or replaced, every card that uses it is moved to a new context (late
 *    answers for the old one are refused as stale), its running operations are cancelled and its remembered views are
 *    dropped.
 */
import type { FeedRange } from '../../shared/integration-feeds';
import { FEED_RANGES } from '../../shared/integration-feeds';
import { getIntegration, isIntegrationId, type ConnectResult, type DeviceFlowStart, type IntegrationId, type IntegrationsBridge, type IntegrationsOverview } from '../../shared/integrations';
import { setFeedDefaultsSource } from '../lib/feed-widget-options';
import { integrationsBridge } from '../settings/integrations/client';
import { feedWhat, seenProject } from '../widget-runtime/feeds';
import { message } from '../widget-runtime/messages';
import { capabilityList, capabilityOf, createStore, outcomeOf, type ActionResult, type WidgetCapability } from '../widget-runtime/registry';
import { cancelRunning, contextOf, invoke, isOpen, onSettled, openCards, setContext, type Settled } from '../widget-runtime/runtime';
import { serviceOfNeed, viewOf, type ConnectionView } from './state';

// ── State ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ConnectionsState {
  readonly loaded: boolean;
  readonly keychain: boolean;
  readonly views: readonly ConnectionView[];
  /** A device sign-in waiting for its code to be entered, per service. */
  readonly codes: Readonly<Partial<Record<IntegrationId, Pick<DeviceFlowStart, 'userCode' | 'verificationUri'>>>>;
  readonly error: string | null;
}

const EMPTY: ConnectionsState = { loaded: false, keychain: true, views: [], codes: {}, error: null };
export const connections = createStore<ConnectionsState>(EMPTY);

/** Which panel the desktop shows, and the service it opened on. */
export const panel = createStore<{ readonly open: boolean; readonly service: IntegrationId | null }>({ open: false, service: null });
export const openConnections = (service: IntegrationId | null = null): void => panel.set({ open: true, service });
export const closeConnections = (): void => panel.set({ open: false, service: null });

/** How many panels are mounted: a card outside Morf's desktop (no panel there) falls back to Settings. */
let hosts = 0;
export function hostPanel(): () => void {
  hosts += 1;
  return () => { hosts = Math.max(0, hosts - 1); };
}
export const panelHosted = (): boolean => hosts > 0;

let bridge: IntegrationsBridge | null = null;
let overview: IntegrationsOverview | null = null;
/** The identity each service had at the last sync: null when not connected. */
const known = new Map<IntegrationId, string | null>();

interface Attempt {
  readonly promise: Promise<ConnectOutcome>;
  cancel(): void;
}
const attempts = new Map<IntegrationId, Attempt>();

export const viewFor = (id: IntegrationId): ConnectionView | undefined => connections.get().views.find((v) => v.id === id);
const isConnected = (id: IntegrationId) => viewFor(id)?.state === 'connected';

function rebuild(): void {
  if (!overview) return;
  const ov = overview;
  connections.set((s) => ({ ...s, loaded: true, keychain: ov.keychainAvailable, error: null, views: ov.integrations.map((st) => viewOf(st, ov, attempts.has(st.id))) }));
}

/** Main's overview arrived (at start, or after any change anywhere): views follow it, and a changed identity invalidates. */
export function sync(next: IntegrationsOverview): void {
  overview = next;
  const changed: { id: IntegrationId; before: string | null; after: string | null }[] = [];
  for (const st of next.integrations) {
    const after = viewOf(st, next).identity;
    if (known.has(st.id)) {
      const before = known.get(st.id) ?? null;
      if (before !== after && before !== null) changed.push({ id: st.id, before, after });
    }
    known.set(st.id, after);
  }
  rebuild();
  for (const c of changed) invalidate(c.id, c.after);
}

async function refresh(): Promise<void> {
  if (!bridge) return;
  try { sync(await bridge.overview()); } catch (error) { connections.set((s) => ({ ...s, error: error instanceof Error ? error.message : String(error) })); }
}

/**
 * Starts the layer on a bridge (the preload's in the app). Returns the stop. Safe to call again: the newest bridge wins.
 */
export function startConnections(using: IntegrationsBridge | null = integrationsBridge()): () => void {
  bridge = using;
  if (!using) {
    connections.set({ ...EMPTY, loaded: true, error: 'Connections are unavailable: the app bridge did not load.' });
    return () => undefined;
  }
  void refresh();
  const off = using.onChanged((o) => { if (bridge === using) sync(o); });
  return () => { off(); if (bridge === using) bridge = null; };
}

// ── Which capabilities use a service ──────────────────────────────────────────────────────────────────────────────────

export function servicesOf(capability: WidgetCapability): IntegrationId[] {
  const out: IntegrationId[] = [];
  for (const need of capability.needs) {
    const id = serviceOfNeed(need);
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

export const capabilitiesUsing = (service: IntegrationId): WidgetCapability[] => capabilityList().filter((c) => servicesOf(c).includes(service));

/** The services a capability needs that are not connected now: the only ones Morf asks for. */
export function missingFor(capabilityId: string): IntegrationId[] {
  const cap = capabilityOf(capabilityId);
  return cap ? servicesOf(cap).filter((id) => !isConnected(id)) : [];
}

// ── Invalidation ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Bumped on every invalidation, so a view that cached something can tell. */
export const invalidations = createStore<{ readonly n: number; readonly service: IntegrationId | null }>({ n: 0, service: null });

/**
 * The account behind a service went away or changed. Nothing read or started under the old one may show under the new
 * one: running operations are cancelled, each open card that uses it moves to a new context (so a late answer is
 * `stale`), remembered projects are forgotten, a send in flight or waiting on a question goes back to a draft, and a
 * pending send is marked for review.
 */
function invalidate(service: IntegrationId, identity: string | null): void {
  const caps = capabilitiesUsing(service);
  for (const cap of caps) {
    cancelRunning(cap.id);
    for (const widgetId of openCards()) {
      if (!cap.owns(widgetId)) continue;
      setContext(widgetId, { ...contextOf(widgetId), connection: identity ?? 'none' });
      seenProject.delete(widgetId);
    }
    for (const widgetId of [...seenProject.keys()]) if (cap.owns(widgetId)) seenProject.delete(widgetId);
    if (cap.id === 'message:slack') {
      const draft = message.get();
      // A send on its way is left alone: it may still go, and its own result says so (back to a draft now would let
      // Send be pressed again while it is out). A send that couldn't be confirmed stays that way: it may have gone.
      if (draft.status === 'question' || draft.status === 'failed') message.set({ ...draft, status: 'draft', note: 'The connected account changed. Check who this is for before you send it.' });
    }
  }
  const p = pending.get();
  if (p && p.services.includes(service)) pending.set({ ...p, accountChanged: true });
  invalidations.set((s) => ({ n: s.n + 1, service }));
}

// ── The task that waited on a connection ──────────────────────────────────────────────────────────────────────────────

export interface PendingTask {
  readonly capability: string;
  readonly action: string;
  /** The action's validated input: the owner's own words and choices, never a credential. */
  readonly input: unknown;
  readonly widgetId: string;
  readonly origin: 'hand' | 'morf';
  readonly external: boolean;
  /** Only the services it was missing. */
  readonly services: readonly IntegrationId[];
  /** What Morf said when it stopped. */
  readonly say: string;
  readonly at: number;
  /** The card was open, and in which context, when it stopped: a card closed or switched since has moved on. */
  readonly wasOpen: boolean;
  readonly context: Readonly<Record<string, string>>;
  readonly key: string;
  /** A connected account was replaced or removed while it waited. */
  readonly accountChanged?: boolean;
  /** A task of several steps (widget-runtime/tasks.ts) stopped here: connecting picks the task back up. */
  readonly taskId?: string;
  /** That task's name, as the owner sees it ("Signup summary"). */
  readonly title?: string;
  /** Each service by the app the owner asked for (Slack, for what runs through Composio). */
  readonly names?: Readonly<Partial<Record<IntegrationId, string>>>;
}

const namesFor = (capability: string, services: readonly IntegrationId[]): Partial<Record<IntegrationId, string>> => Object.fromEntries(services.map((s) => [s, appNameFor(capability, s)]));
/** The app the owner knows one of a waiting task's services by. */
export const nameIn = (p: PendingTask, service: IntegrationId): string => p.names?.[service] ?? appNameFor(p.capability, service);

/** A read older than this has stopped mattering: Morf doesn't spring it on the owner. */
export const RELEVANT_MS = 15 * 60_000;
const PENDING_KEY = 'morf.connections.pending.v1';
const local = (): Storage | null => { try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; } };

function loadPending(): PendingTask | null {
  try {
    const raw = JSON.parse(local()?.getItem(PENDING_KEY) ?? 'null') as PendingTask | null;
    if (!raw || typeof raw.capability !== 'string' || typeof raw.action !== 'string' || !Array.isArray(raw.services)) return null;
    return raw.taskId === undefined || typeof raw.taskId === 'string' ? raw : null;
  } catch { return null; }
}

/** Kept on this Mac so the task survives the trip to the browser and back (and a relaunch while signing in). */
export const pending = createStore<PendingTask | null>(loadPending());
pending.subscribe(() => {
  try {
    const p = pending.get();
    if (p) local()?.setItem(PENDING_KEY, JSON.stringify(p));
    else local()?.removeItem(PENDING_KEY);
  } catch { /* it still holds for this session */ }
});
export const dismissPending = (): void => pending.set(null);

/** External actions that went through (or may have): never offered again. */
const confirmed = new Set<string>();

const stable = (v: unknown): string => JSON.stringify(v, (_k, val: unknown) => (val && typeof val === 'object' && !Array.isArray(val) ? Object.fromEntries(Object.entries(val as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b))) : val));
/** What makes two attempts the same one: the action, its input, and the context the card had (the recipient). */
function keyOf(capability: string, action: string, input: unknown, widgetId: string): string {
  const cap = capabilityOf(capability);
  const ctx = cap?.contextOf?.(widgetId) ?? {};
  return `${capability}|${action}|${stable(input)}|${stable(ctx)}`;
}

function settled(s: Settled): void {
  const outcome = outcomeOf(s.result);
  const key = keyOf(s.capability, s.action, s.input, s.widgetId);
  if (s.external && (outcome === 'succeeded' || outcome === 'uncertain')) confirmed.add(key);
  const p = pending.get();
  if (outcome === 'needs-connection') {
    const cap = capabilityOf(s.capability);
    if (!cap) return;
    const all = servicesOf(cap);
    if (!all.length) return;
    // Only what is missing; when main says connected but the provider still refused, the one(s) it uses.
    const missing = all.filter((id) => !isConnected(id));
    const services = missing.length ? missing : all.slice(0, 1);
    pending.set({
      capability: s.capability, action: s.action, input: s.input, widgetId: s.widgetId, origin: s.origin, external: s.external,
      services, say: s.result.say, at: Date.now(), wasOpen: isOpen(s.widgetId), context: { ...contextOf(s.widgetId) }, key, names: namesFor(s.capability, services),
    });
    // The owner asked for something that needs it: the place to connect opens on that one service.
    openConnections(services[0]!);
    return;
  }
  // The same thing done since (by hand, or by Morf after a manual connect): nothing is waiting any more.
  if (p && p.capability === s.capability && p.widgetId === s.widgetId && (outcome === 'succeeded' || outcome === 'uncertain')) pending.set(null);
}
onSettled(settled);

/**
 * A step of a multi-step task found the app it works through not connected (widget-runtime/tasks.ts): the same wait a
 * single action gets. The panel opens on that one app, and connecting takes the task back up (its reads and drafts run;
 * a send is left for the owner's own Send).
 */
export function waitOnConnection(w: { readonly capability: string; readonly taskId: string; readonly title: string; readonly widgetId: string; readonly say: string }): void {
  const cap = capabilityOf(w.capability);
  const all = cap ? servicesOf(cap) : [];
  if (!all.length) return;
  const missing = all.filter((id) => !isConnected(id));
  const own = missing.length ? missing : all.slice(0, 1);
  // Two steps of the same task waiting at once (PostHog and Slack): one wait for both, asked for one after the other.
  const before = pending.get()?.taskId === w.taskId ? pending.get() : null;
  const services = before ? [...new Set([...before.services, ...own])] : own;
  pending.set({
    capability: w.capability, action: 'task', input: null, widgetId: w.widgetId, origin: 'morf', external: false, services, say: w.say,
    at: Date.now(), wasOpen: isOpen(w.widgetId), context: { ...contextOf(w.widgetId) }, key: `task|${w.taskId}`, taskId: w.taskId, title: w.title,
    names: { ...before?.names, ...namesFor(w.capability, own) },
  });
  openConnections(services[0]!);
}

/** How a task is taken back up once its app is connected; tasks.ts registers it (it imports this file, not the reverse). */
let taskResumer: ((taskId: string) => Promise<{ readonly ok: boolean; readonly say: string }> | null) | null = null;
export function setTaskResumer(fn: typeof taskResumer): void { taskResumer = fn; }

/**
 * The app the owner knows a service by, for what they asked: a Slack message runs through Composio (`composio:slack`), but
 * what they asked to connect is Slack.
 */
export function appNameFor(capability: string, service: IntegrationId): string {
  const cap = capabilityOf(capability);
  const need = cap?.needs.find((n) => serviceOfNeed(n) === service && n.includes(':'));
  const app = need?.split(':')[1]?.trim().toLowerCase();
  if (app) return isIntegrationId(app) ? shortName(app) : app.charAt(0).toUpperCase() + app.slice(1);
  return shortName(service);
}
const shortName = (id: IntegrationId): string => getIntegration(id).name.replace(/\s*\(.*\)$/, '');

const and = (names: readonly string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/**
 * The panel's line for a task that waits on a connection, written from what the owner asked (never "PostHog needs
 * PostHog"): "Connect PostHog to see your analytics. I'll open them as soon as it's connected."
 */
export function pendingLine(p: PendingTask): string {
  const apps = [...new Set(p.services.map((s) => nameIn(p, s)))];
  const verb = p.services.every((s) => viewFor(s)?.state === 'reconnect') ? 'Reconnect' : 'Connect';
  const who = and(apps);
  const changed = p.accountChanged ? ' The account changed while it waited, so check it before you go on.' : '';
  if (p.taskId) return `${verb} ${who} to finish your ${(p.title ?? 'task').toLowerCase()}. I'll pick it up as soon as it's connected.${changed}`;
  if (p.external) return `${verb} ${who} to send this. Your draft is kept, and nothing is sent until you press Send.${changed}`;
  if (p.capability.startsWith('feed:')) {
    const id = p.capability.slice('feed:'.length) as IntegrationId;
    return `${verb} ${who} to see your ${feedWhat(id)}. I'll open them as soon as it's connected.${changed}`;
  }
  const title = capabilityOf(p.capability)?.title;
  return `${verb} ${who}${title ? ` for ${title}` : ''}. I'll go back to it as soon as it's connected.${changed}`;
}

export type Resume =
  /** Nothing was waiting on this service. */
  | { readonly kind: 'none' }
  /** Another service it needs is still to connect: only that one is asked for next. */
  | { readonly kind: 'next'; readonly service: IntegrationId; readonly say: string }
  /** The read ran again on the card it was for. */
  | { readonly kind: 'resumed'; readonly result: ActionResult; readonly say: string }
  /** A send: put back for the owner to check and press Send. Never sent by itself. */
  | { readonly kind: 'review'; readonly say: string }
  /** It no longer applies (too old, its card closed or switched, or it already went). */
  | { readonly kind: 'dropped'; readonly say: string };

/** Something is ready again: go back to what the owner was doing, if it still matters. */
export async function resumeAfter(service: IntegrationId, now: number = Date.now()): Promise<Resume> {
  const p = pending.get();
  if (!p || !p.services.includes(service)) return { kind: 'none' };
  const next = p.services.find((id) => id !== service && !isConnected(id));
  if (next) {
    // The panel moves on to the one still missing.
    if (panel.get().open) openConnections(next);
    return { kind: 'next', service: next, say: `Now ${nameIn(p, next)}, and then I'll go back to it.` };
  }
  const app = nameIn(p, service);
  if (p.external && confirmed.has(p.key)) {
    pending.set(null);
    return { kind: 'dropped', say: 'That already went through, so I won\'t do it again.' };
  }
  if (now - p.at > RELEVANT_MS) {
    pending.set(null);
    return { kind: 'dropped', say: `${app} is connected. What you asked for earlier is old now, so I left it.` };
  }
  if (p.taskId) {
    // A task's own steps guard the owner's edits (a draft they are writing, a recipient they changed): it goes on from
    // where it stopped, its reads and drafts only. A send in it waits for the owner's own Send.
    pending.set(null);
    const going = taskResumer?.(p.taskId) ?? null;
    if (!going) return { kind: 'dropped', say: `${app} is connected. That task has nothing left to pick up.` };
    const result = await going;
    return { kind: 'resumed', result, say: result.say };
  }
  const moved = p.wasOpen && (!isOpen(p.widgetId) || !sameIgnoringConnection(contextOf(p.widgetId), p.context));
  if (moved) {
    pending.set(null);
    return { kind: 'dropped', say: `${app} is connected. The card you asked about was closed or changed since, so I left it as you have it.` };
  }
  if (p.external) {
    // Never sent by itself: the owner checks it on its card and presses Send (main asks their yes again too).
    pending.set(null);
    if (p.capability === 'message:slack') {
      const draft = message.get();
      // A send already on its way, done, or unconfirmed is left as it is: back to a draft would offer Send twice.
      if (draft.status !== 'sending' && draft.status !== 'sent' && draft.status !== 'uncertain') {
        message.set({ ...draft, status: 'draft', blocked: undefined, note: p.accountChanged ? 'Connected to a different account. Check who this is for, then press Send.' : 'Connected. Check it, then press Send.' });
      }
    }
    return { kind: 'review', say: `${app} is connected. Your message is ready: check it and press Send.${p.accountChanged ? ' The account changed, so check who it goes to.' : ''}` };
  }
  pending.set(null);
  const result = await invoke(p.capability, p.action, p.input, { origin: p.origin, widgetId: p.widgetId });
  return { kind: 'resumed', result, say: result.say };
}

function sameIgnoringConnection(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => k !== 'connection'));
  for (const k of keys) if ((a[k] ?? '') !== (b[k] ?? '')) return false;
  return true;
}

// ── Connecting ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ConnectHow =
  | { readonly kind: 'sign-in' }
  | { readonly kind: 'device' }
  /** Field values typed in the panel. They go straight to main and are not kept here. */
  | { readonly kind: 'key'; readonly values: Readonly<Record<string, string>> }
  | { readonly kind: 'clipboard' };

export type ConnectOutcome =
  | { readonly ok: true; readonly view: ConnectionView | undefined; readonly resume: Resume; readonly say: string }
  | { readonly ok: false; readonly reason: 'cancelled' | 'failed' | 'unavailable'; readonly say: string; readonly errors?: Readonly<Record<string, string>> };

const CANCELLED: ConnectOutcome = { ok: false, reason: 'cancelled', say: 'Stopped. Nothing was connected.' };

/**
 * Connects one service. A second call while one runs for the same service gets the same attempt (one browser tab, one
 * device code, one key check). On success the waiting task, if any, is taken back up.
 */
export function connect(service: IntegrationId, how: ConnectHow): Promise<ConnectOutcome> {
  const running = attempts.get(service);
  if (running) return running.promise;
  if (!bridge) return Promise.resolve({ ok: false, reason: 'unavailable', say: 'Connections are unavailable here.' });
  const b = bridge;
  let cancelled = false;
  let flowId: string | null = null;
  let offFlow: (() => void) | null = null;
  let stop: (o: ConnectOutcome) => void = () => undefined;
  const stopped = new Promise<ConnectOutcome>((resolve) => { stop = resolve; });
  const name = getIntegration(service).name;

  const run = async (): Promise<ConnectOutcome> => {
    let result: ConnectResult | null;
    if (how.kind === 'device') {
      const start = await b.startDeviceFlow(service);
      flowId = start.flowId;
      if (cancelled) { void b.cancelDeviceFlow(start.flowId); return CANCELLED; }
      connections.set((s) => ({ ...s, codes: { ...s.codes, [service]: { userCode: start.userCode, verificationUri: start.verificationUri } } }));
      const done = await new Promise<ConnectOutcome>((resolve) => {
        const off = b.onDeviceFlow((e) => {
          if (e.flowId !== start.flowId || e.state === 'pending') return;
          off();
          offFlow = null;
          resolve(e.state === 'connected' ? { ok: true, view: undefined, resume: { kind: 'none' }, say: '' } : { ok: false, reason: 'failed', say: e.message });
        });
        offFlow = off;
      });
      return done;
    }
    if (how.kind === 'sign-in') result = await b.startOAuth(service);
    else if (how.kind === 'clipboard') {
      result = await b.connectFromClipboard(service);
      if (!result) return { ok: false, reason: 'failed', say: `Nothing that looks like a ${name} key was copied. Copy it, then try again.` };
    } else result = await b.connect(service, how.values, { test: true });
    if (!result.ok) return { ok: false, reason: 'failed', say: result.message, errors: result.errors };
    if (result.test && !result.test.ok) return { ok: false, reason: 'failed', say: result.test.message };
    return { ok: true, view: undefined, resume: { kind: 'none' }, say: '' };
  };

  const promise = (async (): Promise<ConnectOutcome> => {
    let outcome: ConnectOutcome;
    try {
      outcome = await Promise.race([run(), stopped]);
    } catch (error) {
      outcome = { ok: false, reason: 'failed', say: error instanceof Error ? error.message : String(error) };
    } finally {
      attempts.delete(service);
      connections.set((s) => { const codes = { ...s.codes }; delete codes[service]; return { ...s, codes }; });
    }
    if (cancelled) outcome = CANCELLED;
    await refresh();
    if (!outcome.ok) { rebuild(); return outcome; }
    const view = viewFor(service);
    const resume = await resumeAfter(service);
    const who = view?.account ? ` as ${view.account}${view.workspace && view.workspace !== view.account ? ` (${view.workspace})` : ''}` : '';
    return { ok: true, view, resume, say: resume.kind === 'none' ? `${name} is connected${who}.` : resume.say };
  })();

  attempts.set(service, {
    promise,
    cancel: () => {
      if (cancelled) return;
      cancelled = true;
      if (flowId) void b.cancelDeviceFlow(flowId);
      offFlow?.();
      // A browser sign-in already open is left to time out in main; whatever it brings back is not taken up here.
      stop(CANCELLED);
    },
  });
  rebuild();
  return promise;
}

/** Stops the sign-in under way for a service. The task that waited stays, so the owner can try again. */
export function cancelConnect(service: IntegrationId): void {
  attempts.get(service)?.cancel();
}

export const isConnecting = (service: IntegrationId): boolean => attempts.has(service);

/** Removes the credentials from this Mac. Cards that used them move on (see `invalidate`). */
export async function disconnect(service: IntegrationId): Promise<void> {
  if (!bridge) return;
  cancelConnect(service);
  await bridge.disconnect(service);
  await refresh();
}

/** Checks a saved connection again (a reconnect that needs no new key, when the provider was only unreachable). */
export async function recheck(service: IntegrationId): Promise<ConnectOutcome> {
  if (!bridge) return { ok: false, reason: 'unavailable', say: 'Connections are unavailable here.' };
  const test = await bridge.test(service);
  await refresh();
  if (!test.ok) return { ok: false, reason: 'failed', say: test.message };
  return { ok: true, view: viewFor(service), resume: await resumeAfter(service), say: test.message };
}

// ── References: what a widget or the workspace keeps ─────────────────────────────────────────────────────────────────

/** A connection as a widget or the workspace keeps it: which service, and which account it was. Never a credential. */
export interface ConnectionRef {
  readonly service: IntegrationId;
  readonly identity: string | null;
}

export const refOf = (service: IntegrationId): ConnectionRef => ({ service, identity: viewFor(service)?.identity ?? null });

/** Whether a kept reference still points at the account connected now. */
export function checkRef(ref: ConnectionRef): 'current' | 'changed' | 'disconnected' {
  const now = viewFor(ref.service)?.identity ?? null;
  if (!now) return 'disconnected';
  return now === ref.identity ? 'current' : 'changed';
}

// ── Defaults ──────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface ConnectionDefaults {
  readonly range?: FeedRange;
  /** PostHog's project and dashboard: only for the account it was chosen under. */
  readonly view?: string;
  readonly identity?: string | null;
}
const DEFAULTS_KEY = 'morf.connections.defaults.v1';

function readDefaults(): Record<string, ConnectionDefaults> {
  try {
    const raw = JSON.parse(local()?.getItem(DEFAULTS_KEY) ?? '{}') as unknown;
    return raw && typeof raw === 'object' ? (raw as Record<string, ConnectionDefaults>) : {};
  } catch { return {}; }
}

/** The defaults a new card of this service starts from. A project chosen under another account is not used. */
export function defaultsFor(service: IntegrationId): { range?: FeedRange; view?: string } | null {
  const d = readDefaults()[service];
  if (!d) return null;
  const out: { range?: FeedRange; view?: string } = {};
  if (d.range && (FEED_RANGES as readonly string[]).includes(d.range)) out.range = d.range;
  if (d.view && d.identity && d.identity === (viewFor(service)?.identity ?? null)) out.view = d.view;
  return Object.keys(out).length ? out : null;
}

export function setDefaults(service: IntegrationId, patch: Omit<ConnectionDefaults, 'identity'>): void {
  const all = readDefaults();
  const next: ConnectionDefaults = { ...all[service], ...patch, ...(patch.view !== undefined ? { identity: viewFor(service)?.identity ?? null } : {}) };
  try { local()?.setItem(DEFAULTS_KEY, JSON.stringify({ ...all, [service]: next })); } catch { /* kept for nothing: storage is blocked */ }
}

setFeedDefaultsSource((id) => defaultsFor(id));

// ── Where to start ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The two first paths (owner, 2026-11-11: "Plumbline setup appears when the user chooses that business context;
 * personal-utility users get a direct path too"). Personal needs nothing connected; the business path hands over to
 * the business setup, and asks for a connection only when one of its tasks needs it.
 */
export const SETUP_PATHS = [
  { id: 'personal', title: 'Just for me', say: 'Nothing to connect. Ask me something now, like "what is 18% of 240", and I\'ll work it out right here.' },
  { id: 'business', title: 'For my business', say: 'I\'ll set your business up with you first. I\'ll only ask to connect an app when something you want needs it.' },
] as const;

/** Tests only. */
export function resetConnections(): void {
  for (const a of attempts.values()) a.cancel();
  attempts.clear();
  known.clear();
  confirmed.clear();
  overview = null;
  bridge = null;
  connections.set(EMPTY);
  panel.set({ open: false, service: null });
  pending.set(null);
  invalidations.set({ n: 0, service: null });
}
