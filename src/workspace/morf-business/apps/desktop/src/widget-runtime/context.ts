/**
 * What Morf knows about where the owner is, so a follow-up resolves from the actual workspace (owner, 2026-11-11: "Change
 * this to last week", "Use the same customer", "Add that to the invoice" ... "Do not rely on one global 'last widget'
 * variable ... Manual interaction must update the context Morf reads ... Separate current UI focus from the scope of an
 * already-running task ... Switching workspaces/accounts must not expose another context's drafts or preferences.").
 *
 * One frame per scope (the active workspace and the connected account), each bounded: the card in focus, what is
 * selected on each card (a project, a customer, a record), the capabilities used most recently, and the latest task
 * results with their source data, so "that summary" is the summary itself and what it was made from. Switching scope
 * switches frame: nothing of one workspace or account is visible from another. This file only keeps the state; runtime.ts
 * is what writes it when the owner or Morf acts, and what hands it to the capabilities when an ask is heard.
 */
import type { WidgetContext } from './registry';

/** The workspace open and the account connected in it. `account` is empty when the workspace has none chosen. */
export interface Scope {
  readonly workspace: string;
  readonly account: string;
}

/** A thing chosen on a card: the PostHog project switched to, the customer clicked, the job opened. */
export interface Selection {
  /** What kind of thing it is: `project`, `customer`, `job`, `invoice`, `record`. */
  readonly kind: string;
  readonly id: string;
  /** How the owner would name it: "Acme Web", "Peter Tran". */
  readonly label: string;
  readonly data?: unknown;
}

/** A task that ended well, kept with what it was for and what it was made from: "that summary", "that number". */
export interface ResultRef {
  readonly task: number;
  readonly capability: string;
  readonly widgetId: string;
  readonly action: string;
  readonly say: string;
  /** The source data the capability returned with it (a feed's figures, the calculator's value). */
  readonly data?: unknown;
  /** The card's context when the task started. */
  readonly context: WidgetContext;
  readonly at: number;
}

/** What the capabilities read when an ask is heard. Newest first everywhere. */
export interface ContextView {
  readonly scope: Scope;
  /** The card the owner is on: the one clicked last, or the one Morf just worked. */
  readonly focused: string | null;
  /** Capabilities used most recently, by hand or by Morf. */
  readonly recent: readonly string[];
  /** What is selected on each card, by card id. */
  readonly selections: Readonly<Record<string, Selection>>;
  readonly results: readonly ResultRef[];
}

export const DEFAULT_SCOPE: Scope = { workspace: 'default', account: '' };
const MAX_RECENT = 8;
const MAX_RESULTS = 12;
/** Frames kept for scopes switched away from; the oldest is forgotten first. */
const MAX_FRAMES = 8;

interface Frame { focused: string | null; recent: string[]; selections: Map<string, Selection>; results: ResultRef[] }
const emptyFrame = (): Frame => ({ focused: null, recent: [], selections: new Map(), results: [] });

export const scopeKey = (scope: Scope): string => `${scope.workspace}\u0000${scope.account}`;

let scope: Scope = DEFAULT_SCOPE;
const frames = new Map<string, Frame>([[scopeKey(DEFAULT_SCOPE), emptyFrame()]]);
const frameOf = (key: string): Frame => {
  let f = frames.get(key);
  if (!f) { f = emptyFrame(); frames.set(key, f); }
  return f;
};
const here = (): Frame => frameOf(scopeKey(scope));

type ScopeListener = (from: Scope, to: Scope) => void;
const scopeListeners = new Set<ScopeListener>();

export const currentScope = (): Scope => scope;

/**
 * The owner opened another workspace or picked another connected account. Each keeps its own frame, and anything that
 * holds per-scope state (a draft) is told so it can put its own away and bring the other's back.
 */
export function setScope(next: Partial<Scope>): boolean {
  const to: Scope = { workspace: next.workspace ?? scope.workspace, account: next.account ?? (next.workspace !== undefined && next.workspace !== scope.workspace ? '' : scope.account) };
  if (scopeKey(to) === scopeKey(scope)) return false;
  const from = scope;
  scope = to;
  const key = scopeKey(to);
  // Most recently used last, so the first one is the one to forget.
  const frame = frameOf(key);
  frames.delete(key);
  frames.set(key, frame);
  while (frames.size > MAX_FRAMES) frames.delete(frames.keys().next().value!);
  for (const listener of [...scopeListeners]) listener(from, to);
  return true;
}

export function onScopeChange(listener: ScopeListener): () => void {
  scopeListeners.add(listener);
  return () => { scopeListeners.delete(listener); };
}

export function noteFocus(widgetId: string | null): void { here().focused = widgetId; }

export function noteUsed(capabilityId: string): void {
  const f = here();
  f.recent = [capabilityId, ...f.recent.filter((c) => c !== capabilityId)].slice(0, MAX_RECENT);
}

/** Follow-ups no longer go back to a widget (something that was not one was asked). Focus and selections stay. */
export function forgetRecent(): void { here().recent = []; }

export function noteSelection(widgetId: string, selection: Selection | null): void {
  const f = here();
  if (selection) f.selections.set(widgetId, selection);
  else f.selections.delete(widgetId);
}

/** A result goes to the scope its task started in, whatever the owner has switched to since. */
export function noteResult(ref: ResultRef, inScope: string = scopeKey(scope)): void {
  const f = frameOf(inScope);
  f.results = [ref, ...f.results.filter((r) => r.task !== ref.task)].slice(0, MAX_RESULTS);
}

/** Cards that are no longer on the desktop: their focus and selections go. Results stay (they hold their own data). */
export function forgetWidgets(open: readonly string[]): void {
  const now = new Set(open);
  const f = here();
  for (const id of [...f.selections.keys()]) if (!now.has(id)) f.selections.delete(id);
  if (f.focused && !now.has(f.focused)) f.focused = null;
}

export function contextView(): ContextView {
  const f = here();
  return { scope, focused: f.focused, recent: [...f.recent], selections: Object.fromEntries(f.selections), results: [...f.results] };
}

// ── Reading a reference out of the owner's words ────────────────────────────────────────────────────────────────────

const KINDS: Readonly<Record<string, string>> = {
  customer: 'customer', client: 'customer', person: 'customer',
  project: 'project', site: 'project',
  job: 'job', invoice: 'invoice', record: 'record',
  summary: 'result', result: 'result', number: 'result', total: 'result', figure: 'result', answer: 'result',
};

/** "this customer", "the same client", "that summary": the kind of thing pointed at, or null. */
export function referenceIn(said: string): { readonly kind: string; readonly words: string } | null {
  const m = /\b(this|that|the same|same|the selected|selected)\s+(customer|client|person|project|site|job|invoice|record|summary|result|number|total|figure|answer)\b/i.exec(said);
  return m ? { kind: KINDS[m[2]!.toLowerCase()]!, words: m[0] } : null;
}

export type Picked = { readonly widgetId: string; readonly selection: Selection } | { readonly question: string; readonly choices: readonly { widgetId: string; label: string }[] } | null;

/**
 * The selected thing of one kind the owner means: the one on the focused card; else the only one selected; else, when
 * two cards have different ones selected, a question. Null when nothing of that kind is selected (the caller asks for it).
 */
export function pick(view: ContextView | undefined, kind: string, noun: string = kind): Picked {
  if (!view) return null;
  const all = Object.entries(view.selections).filter(([, s]) => s.kind === kind).map(([widgetId, selection]) => ({ widgetId, selection }));
  if (!all.length) return null;
  const focused = all.find((c) => c.widgetId === view.focused);
  if (focused) return focused;
  const distinct = [...new Map(all.map((c) => [c.selection.label.toLowerCase(), c])).values()];
  if (distinct.length === 1) return distinct[0]!;
  const names = distinct.map((c) => c.selection.label);
  return { question: `Which ${noun}: ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}?`, choices: distinct.map((c) => ({ widgetId: c.widgetId, label: c.selection.label })) };
}

/** The newest result that passes `test` ("that number": one with a value), or null. */
export function latestResult(view: ContextView | undefined, test: (r: ResultRef) => boolean = () => true): ResultRef | null {
  return view?.results.find(test) ?? null;
}

/** Tests only: back to the default scope with every frame empty (listeners stay: the modules registered them once). */
export function resetContext(): void {
  scope = DEFAULT_SCOPE;
  frames.clear();
  frames.set(scopeKey(DEFAULT_SCOPE), emptyFrame());
}
