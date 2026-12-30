/**
 * The one way any widget action runs, from its own controls or from Morf (owner, 2026-11-11: "Manual controls and Morf
 * commands must invoke the same underlying actions. Shared stores are only part of the solution; the behavior and
 * validation must also be shared ... A response for project A must not overwrite a widget after I switch it to project B.
 * Closing a widget or changing desktops must not let an old operation recreate it unexpectedly.").
 *
 * `invoke` checks the action exists and its input passes the action's own check, then runs it as an Operation that knows
 * whether its card is still the card it was for. The desktop tells the runtime which cards are open (`syncOpen`), when a
 * card switches context (`setContext`), and when the desktop changes (`desktopChanged`); everything a late operation would
 * do after that is refused and reported as `stale`. Every operation is listed in `tasks` with its progress and how it
 * ended: succeeded, failed, cancelled, uncertain, needs a connection or an answer, unsupported, or stale.
 */
import { contextView, currentScope, forgetRecent, forgetWidgets, noteFocus, noteResult, noteSelection, noteUsed, resetContext, scopeKey, type Selection } from './context';
import { capabilityForWidget, capabilityOf, createStore, outcomeOf, route, type ActionResult, type HearContext, type Heard, type Operation, type Outcome, type Question, type WidgetCapability, type WidgetContext } from './registry';

export interface Task {
  readonly id: number;
  readonly capability: string;
  readonly action: string;
  readonly widgetId: string;
  readonly origin: 'hand' | 'morf';
  readonly status: 'running' | Outcome;
  readonly say: string;
  /** The workspace and account it started in (context.ts `scopeKey`); its result is kept there. */
  readonly scope?: string;
}

/** Every operation this session, newest last (the last 20). */
export const tasks = createStore<readonly Task[]>([]);
const putTask = (task: Task) => tasks.set((all) => [...all.filter((t) => t.id !== task.id), task].slice(-20));

interface Instance { gen: number; context: WidgetContext }
const instances = new Map<string, Instance>();
/** Bumped when a card closes or switches context; an operation holds the number it started with. */
const generations = new Map<string, number>();
const genOf = (widgetId: string) => generations.get(widgetId) ?? 0;
const bump = (widgetId: string) => generations.set(widgetId, genOf(widgetId) + 1);
let desktopEpoch = 0;
let nextOp = 1;
/** The card generation each running operation is for; moved on when the operation itself switches its card. */
const opGens = new Map<number, number>();
const running = new Map<number, { op: Operation; cancel(): void; capability: string }>();
// Cancellation also invalidates operations prepared by begin but not dispatched yet.
const cancellationEpochs = new Map<string, number>();
let cancellationEpoch = 0;

const sameContext = (a: WidgetContext, b: WidgetContext) => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if ((a[k] ?? '') !== (b[k] ?? '')) return false;
  return true;
};

/** The cards on the desktop now. A card that was open and is not any more is closed: its operations go stale. */
export function syncOpen(open: readonly string[]): void {
  const now = new Set(open);
  for (const id of [...instances.keys()]) if (!now.has(id)) { instances.delete(id); bump(id); }
  for (const id of now) if (!instances.has(id)) instances.set(id, { gen: genOf(id), context: capabilityForWidget(id)?.contextOf?.(id) ?? {} });
  forgetWidgets(open);
}

/**
 * A card switched to another project, account, recipient or record, by hand or by Morf. Work started for the one before
 * is not applied to it. `by`: the operation making the switch, which stays alive (it is the one that changed it).
 */
export function setContext(widgetId: string, context: WidgetContext, by?: Operation): void {
  const now = instances.get(widgetId);
  if (now && sameContext(now.context, context)) return;
  const was = genOf(widgetId);
  bump(widgetId);
  instances.set(widgetId, { gen: genOf(widgetId), context });
  if (by && by.widgetId === widgetId && opGens.get(by.id) === was) opGens.set(by.id, genOf(widgetId));
}

/**
 * The focus and selection reporting API: what a card says when the owner works it by hand (owner, 2026-11-11: "Manual
 * interaction must update the context Morf reads"). A click on a card puts the focus on it and makes its capability the
 * one used last. A selection (a project picked, a customer clicked) is what "this project" or "the same customer" means
 * next and, like a context change, it leaves work started for the previous one unapplied. Focus alone never touches
 * work already running: an operation keeps the card and the account it started for.
 */
export function report(widgetId: string, what: { readonly context?: WidgetContext; readonly selection?: Selection | null } = {}): void {
  noteFocus(widgetId);
  const capability = capabilityForWidget(widgetId);
  if (capability && capability.id !== 'open') noteUsed(capability.id);
  if (what.selection !== undefined) noteSelection(widgetId, what.selection);
  const base = what.context ?? (what.selection !== undefined ? contextOf(widgetId) : null);
  if (!base) return;
  const selected = what.selection ? { [`selected:${what.selection.kind}`]: what.selection.id } : {};
  setContext(widgetId, { ...base, ...selected });
}

export const contextOf = (widgetId: string): WidgetContext => instances.get(widgetId)?.context ?? {};
export const isOpen = (widgetId: string): boolean => instances.has(widgetId);
/** The cards the runtime knows are open. */
export const openCards = (): readonly string[] => [...instances.keys()];

/** The desktop changed (the owner's own and Morf's, or another display): nothing in flight may put a card on it. */
export function desktopChanged(): void { desktopEpoch += 1; }
export const desktopNow = (): number => desktopEpoch;

/**
 * Runs one action of one capability: the call a widget's button makes and the call Morf makes. Unknown actions and bad
 * input are answered without running anything.
 */
export async function invoke(capabilityId: string, action: string, input: unknown, how: { origin: 'hand' | 'morf'; widgetId?: string } = { origin: 'hand' }): Promise<ActionResult> {
  const op = begin(capabilityId, action, input, how);
  return 'result' in op ? op.result : op.run();
}

/** How one operation ended, with what it was asked: the connections layer keeps a task that waits on a connection. */
export interface Settled {
  readonly capability: string;
  readonly action: string;
  readonly input: unknown;
  readonly widgetId: string;
  readonly origin: 'hand' | 'morf';
  /** It changes something outside this Mac (a send). */
  readonly external: boolean;
  readonly result: ActionResult;
}
const settledListeners = new Set<(settled: Settled) => void>();
/** Told each time an operation ends. Returns the unsubscribe. */
export function onSettled(listener: (settled: Settled) => void): () => void {
  settledListeners.add(listener);
  return () => { settledListeners.delete(listener); };
}

type Begun = { result: ActionResult } | { op: Operation; run(): Promise<ActionResult> };

/** Checks and starts an operation; `run` performs it. Split so the desktop can place the card in between. */
export function begin(capabilityId: string, action: string, input: unknown, how: { origin: 'hand' | 'morf'; widgetId?: string }): Begun {
  const capability = capabilityOf(capabilityId);
  if (!capability) return { result: { ok: false, status: 'unsupported', say: "There's no widget for that yet." } };
  const spec = capability.actions[action];
  if (!spec) return { result: unsupported(capability, action) };
  const checked = spec.input(input);
  if (!checked.ok) return { result: { ok: false, say: checked.say } };
  const widgetId = how.widgetId ?? capability.id;
  const id = nextOp++;
  opGens.set(id, genOf(widgetId));
  // The scope and the card's context it started in: its result is kept there, never in whatever is current at the end.
  const scope = currentScope();
  const inScope = scopeKey(scope);
  const startContext = contextOf(widgetId);
  const allCancellation = cancellationEpoch;
  const capabilityCancellation = cancellationEpochs.get(capability.id) ?? 0;
  const sameCard = () => genOf(widgetId) === opGens.get(id) && scopeKey(currentScope()) === inScope
    && cancellationEpoch === allCancellation && (cancellationEpochs.get(capability.id) ?? 0) === capabilityCancellation;
  let cancelled = false;
  let last = '';
  const op: Operation = {
    id, capability: capability.id, action, widgetId, origin: how.origin, scope,
    get cancelled() { return cancelled; },
    alive: () => !cancelled && sameCard(),
    progress: (say) => { last = say; putTask({ id, capability: capability.id, action, widgetId, origin: how.origin, status: 'running', say, scope: inScope }); },
  };
  const run = async (): Promise<ActionResult> => {
    running.set(id, { op, capability: capability.id, cancel: () => { cancelled = true; } });
    let result: ActionResult;
    try {
      putTask({ id, capability: capability.id, action, widgetId, origin: how.origin, status: 'running', say: last, scope: inScope });
      // Publishing a task can synchronously change context or cancel it.
      result = !op.alive()
        ? cancelled
          ? { ok: false, status: 'cancelled', say: 'Stopped.' }
          : { ok: false, status: 'stale', say: `That was for what ${capability.title} showed before, so I left it as it is now.` }
        : await capability.perform(action, checked.value, op);
    } catch (error) {
      const why = error instanceof Error ? error.message : String(error);
      result = spec.external
        ? { ok: false, status: 'uncertain', say: `I can't tell whether it went through (${why}). Check before trying again.` }
        : { ok: false, say: `That didn't work: ${why}` };
    } finally {
      running.delete(id);
    }
    if (cancelled && result.ok && !spec.external) result = { ok: false, status: 'cancelled', say: 'Stopped.' };
    else if (cancelled && !result.status) result = { ...result, status: result.ok ? 'uncertain' : 'cancelled' };
    // Something sent outside this Mac happened whatever the card shows now: it is reported as it went, never as stale.
    else if (!cancelled && !sameCard() && !result.status && !spec.external) result = { ok: false, status: 'stale', say: `That was for what ${capability.title} showed before, so I left it as it is now.` };
    opGens.delete(id);
    const status = outcomeOf(result);
    putTask({ id, capability: capability.id, action, widgetId, origin: how.origin, status, say: result.say, scope: inScope });
    if (status === 'succeeded') noteResult({ task: id, capability: capability.id, widgetId, action, say: result.say, data: result.data, context: startContext, at: Date.now() }, inScope);
    const settled: Settled = { capability: capability.id, action, input: checked.value, widgetId, origin: how.origin, external: Boolean(spec.external), result };
    for (const listener of [...settledListeners]) { try { listener(settled); } catch { /* a listener never changes the outcome */ } }
    return result;
  };
  return { op, run };
}

function unsupported(capability: WidgetCapability, action: string): ActionResult {
  const can = Object.values(capability.actions).map((a) => a.describe.replace(/\.$/, '').toLowerCase());
  return { ok: false, status: 'unsupported', say: `${capability.title} can't ${action} yet. It can ${can.join('; ')}.` };
}

/** "Stop", "cancel": everything running for that capability (or everything) is told to stop. */
export function cancelRunning(capabilityId?: string | null): number {
  if (capabilityId) cancellationEpochs.set(capabilityId, (cancellationEpochs.get(capabilityId) ?? 0) + 1);
  else cancellationEpoch += 1;
  let n = 0;
  for (const r of running.values()) if (!capabilityId || r.capability === capabilityId) { r.cancel(); n += 1; }
  return n;
}

// ── Hearing an ask, with the desktop's help ─────────────────────────────────────────────────────────────────────────

export interface Desktop {
  /** Card ids on the desktop now. */
  open(): readonly string[];
  /** Put the card on the desktop (or light the one there). False when it could not. */
  place(widgetId: string, size: Heard['size']): void;
}

/**
 * A question Morf is waiting on. Everything else he knows about where the owner is (focus, selections, the capabilities
 * used recently, recent results) is the workspace context in context.ts, one bounded frame per workspace and account.
 */
const conversation: { pending: null | { choices: readonly string[]; cards: NonNullable<Question['choices']>; said: string } } = { pending: null };
export const resetConversation = () => { conversation.pending = null; forgetRecent(); };
/** The capability used most recently, by hand or by Morf, in this workspace and account. */
export const lastCapability = (): string | null => contextView().recent[0] ?? null;
/** Another workspace opened (desktop-canvas/workspace-store.ts): follow-ups go back to what was used last there. */
export const restoreConversation = (last: string | null) => { conversation.pending = null; forgetRecent(); if (last && capabilityOf(last)) noteUsed(last); };
/** Something that was not a widget (a business answer) was asked: follow-ups no longer go back to the last widget. */
export const leftWidgets = () => { conversation.pending = null; forgetRecent(); };

const CANCEL = /^(?:stop|cancel|never ?mind|forget it|don'?t(?: send it)?)(?: (?:it|that|that one))?[.!]*$/i;

export type Hearing =
  /** No widget takes it: it goes to the business answers. */
  | null
  | { readonly say: string; readonly widgetId?: undefined; readonly done: Promise<ActionResult> }
  | { readonly say: string; readonly widgetId: string; readonly done: Promise<ActionResult> };

/**
 * One thing the owner said to Morf. The card is placed (or reused) at once and the action runs on it; the promise ends with
 * the outcome. A question back ("Which one?") is an outcome of its own, and the owner's answer picks the widget.
 */
export function hear(said: string, desktop: Desktop, now: Date = new Date()): Hearing {
  const words = said.trim();
  if (!words) return null;
  if (CANCEL.test(words) && (lastCapability() || running.size)) {
    const n = cancelRunning(lastCapability());
    const say = n ? 'Stopped.' : 'Nothing is running.';
    return { say, done: Promise.resolve({ ok: n > 0, status: n ? 'cancelled' : 'failed', say }) };
  }
  // The answer to "Which one: the calculator or the invoice?" names the widget; the question's words are asked again.
  // An answer naming one of the cards the question was between ("Acme Web") puts the focus on that card.
  let last = lastCapability();
  let ask = words;
  if (conversation.pending) {
    const { choices, cards, said: pendingAsk } = conversation.pending;
    conversation.pending = null;
    const card = cards.find((c) => new RegExp(`\\b${escape(c.label)}\\b`, 'i').test(words));
    // A card answer goes back to the capability that asked (the invoice asking which customer's card), not the card's own.
    const choice = card ? choices[0] : choices.find((id) => new RegExp(`\\b${escape(capabilityOf(id)?.title ?? id)}\\b`, 'i').test(words));
    if (card) { noteFocus(card.widgetId); ask = pendingAsk; }
    else if (choice) ask = words.split(/\s+/).length <= 3 ? pendingAsk : words;
    if (choice) { last = choice; noteUsed(choice); }
  }
  const view = contextView();
  const ctx: HearContext = { open: desktop.open(), last, now, focused: view.focused, context: view };
  const hit = route(ask, ctx);
  if (!hit) return null;
  if ('ask' in hit) {
    conversation.pending = { choices: hit.choices.map((c) => c.id), cards: hit.cards ?? [], said: ask };
    if (hit.choices.length === 1) noteUsed(hit.choices[0]!.id);
    return { say: hit.ask, done: Promise.resolve({ ok: false, needs: 'answer', say: hit.ask }) };
  }
  const { capability, heard } = hit;
  // Morf works this card now: it is the one in hand for "this" and "it" next.
  noteUsed(capability.id);
  noteFocus(heard.widgetId);
  const epoch = desktopEpoch;
  const started = begin(capability.id, heard.action, heard.input, { origin: 'morf', widgetId: heard.widgetId });
  if ('result' in started) return { say: started.result.say, widgetId: heard.widgetId, done: Promise.resolve(started.result) };
  desktop.place(heard.widgetId, heard.size);
  // The card is placed after a frame; the action runs once it is there, unless the desktop changed meanwhile.
  const done = Promise.resolve().then(() => (desktopEpoch !== epoch ? { ok: false, status: 'stale' as const, say: 'The desktop changed, so I left it.' } : started.run()));
  return { say: heard.say, widgetId: heard.widgetId, done };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Tests only: forget every card, operation and conversation. */
export function resetRuntime(): void {
  instances.clear();
  generations.clear();
  running.clear();
  opGens.clear();
  cancellationEpochs.clear();
  cancellationEpoch = 0;
  resetContext();
  desktopEpoch = 0;
  resetConversation();
  tasks.set([]);
}
