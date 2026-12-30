/**
 * Morf's widget capability registry (owner, 2026-11-11): "Morf is a desktop companion that takes the form of the tool the
 * user needs and operates that tool with them ... the interface Morf shows must be the actual interface Morf operates."
 *
 * Each widget Morf can operate registers one capability: what it shows and does, the state that can be read and edited,
 * its actions with their validated inputs, the connections it needs, how its card opens, updates, resumes and closes, and
 * what counts as success. The widget's own controls and Morf's commands run the SAME actions (`invoke` in runtime.ts)
 * through the SAME input checks over the SAME store, so a manual edit and a spoken follow-up never disagree. This file is
 * the general contract: it knows no business. Plumbline's entities live behind their own capabilities.
 */
import type { ContextView, Scope } from './context';

/**
 * How an operation ended. `stale`: it finished after its widget was closed or switched to another context, so its result
 * was not applied. `uncertain`: it may or may not have happened (a send whose reply never came back).
 */
export type Outcome = 'succeeded' | 'failed' | 'cancelled' | 'uncertain' | 'needs-connection' | 'needs-answer' | 'unsupported' | 'stale';

export interface ActionResult {
  /** The operation did what was asked. For a send, only true once the provider confirmed it. */
  readonly ok: boolean;
  /** Morf's plain line about what happened. */
  readonly say: string;
  /** Why it did not: a connection to make, or a question only the owner can answer. */
  readonly needs?: 'connection' | 'answer';
  /** The outcome when `ok`/`needs` do not say it all (cancelled, uncertain, unsupported, stale). */
  readonly status?: Outcome;
  /**
   * What the result was made from (a feed's figures, the calculator's value), kept with it in the workspace context so
   * "that summary" or "add that to the invoice" reaches the result itself (context.ts).
   */
  readonly data?: unknown;
}

/** The outcome a result stands for. */
export function outcomeOf(result: ActionResult): Outcome {
  if (result.status) return result.status;
  if (result.ok) return 'succeeded';
  if (result.needs === 'connection') return 'needs-connection';
  if (result.needs === 'answer') return 'needs-answer';
  return 'failed';
}

export type Validated<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly say: string };

/** One thing a widget does: what it is, and the check every input passes, from a button or from Morf. */
export interface ActionSpec<I = unknown> {
  readonly describe: string;
  readonly input: (raw: unknown) => Validated<I>;
  /** It changes something outside this Mac (a send): never retried by itself, and an unanswered attempt is `uncertain`. */
  readonly external?: boolean;
  /** Which of the four support levels it is (see `SupportLevel`). Left out, `levelOf` works it out from its name. */
  readonly level?: SupportLevel;
}

/**
 * The four kinds of support a widget can have (owner, 2026-11-11: "Distinguish between opening a widget, reading
 * meaningful state or data from it, changing local state through supported controls, and performing authenticated
 * external actions. Opening alone must not be reported as complete support."). `open`: put the card on the desktop.
 * `read`: say what it shows. `local`: change what it shows, through the same controls its own buttons use. `external`:
 * change something outside this Mac, through an account the owner connected.
 */
export type SupportLevel = 'open' | 'read' | 'local' | 'external';

/** An action's support level: the one it states, else from its name (`open`, `refresh`/`read…`) or `external`. */
export function levelOf(name: string, spec: ActionSpec<unknown>): SupportLevel {
  if (spec.level) return spec.level;
  if (spec.external) return 'external';
  if (name === 'open') return 'open';
  return /^(?:refresh|read)/.test(name) ? 'read' : 'local';
}

/** Whether what a widget needs is there now: an account connected, a permission given, the desktop app present. */
export interface ConnectionState {
  readonly ready: boolean;
  /** Plain words: "Apple Music is connected", "No calendar is connected yet: paste its link on the card". */
  readonly say: string;
}

/** Which instance of a widget an operation is for: a project, an account, a recipient, an invoice. */
export type WidgetContext = Readonly<Record<string, string>>;

/** One running action, as the capability sees it. */
export interface Operation {
  readonly id: number;
  readonly capability: string;
  readonly action: string;
  readonly widgetId: string;
  readonly origin: 'hand' | 'morf';
  /**
   * The card it was for is still the card it was for: not closed since, not switched to another context, and the
   * operation was not cancelled. A capability checks this before writing anything an await came back with.
   */
  alive(): boolean;
  readonly cancelled: boolean;
  /** A line about how far it got, shown while it runs. */
  progress(say: string): void;
  /**
   * The workspace and account it started in. Its result belongs there, whichever card has the focus or whichever
   * account is chosen by the time it ends.
   */
  readonly scope?: Scope;
}

export interface HearContext {
  /** Card ids on the desktop now. */
  readonly open: readonly string[];
  /** The capability used last, so "divide that by three" goes back to the calculator. */
  readonly last: string | null;
  readonly now: Date;
  /** The card in focus: clicked last by the owner, or worked last by Morf. "This" is on it. */
  readonly focused?: string | null;
  /**
   * The workspace context this ask is heard in: what is selected on each card, the recent results with their data, the
   * capabilities used recently (context.ts). Absent in a bare `route` call.
   */
  readonly context?: ContextView;
}

export interface Heard {
  /** The card this opens or updates. An open one is reused. */
  readonly widgetId: string;
  /** The first size the card asks for. */
  readonly size?: { readonly w: number; readonly h: number };
  /** What Morf says at once, while he turns into it. */
  readonly say: string;
  /** The action and its input: the same `invoke` the widget's own controls call. */
  readonly action: string;
  readonly input?: unknown;
  /**
   * Heard only because of where the owner is (a card open, the one used last), not because the words named this widget.
   * Two capabilities hearing the same words this way is an ambiguous referent: Morf asks which.
   */
  readonly followUp?: boolean;
}

/** A capability that needs one answer before it can act ("Which invoice: Acme or Baker?"). */
export interface Question {
  readonly question: string;
  /**
   * The cards the question is between, when they belong to one capability ("Which PostHog: Acme Web or Marketing?"):
   * the owner's answer naming one of the labels puts the focus on that card and the ask is heard again.
   */
  readonly choices?: readonly { readonly widgetId: string; readonly label: string }[];
}

export type Coverage =
  /** Morf can do everything its own controls do. */
  | 'full'
  /** Morf can do some of it; `missing` says what not. */
  | 'partial'
  /** It only shows things; Morf opens it, reads it, refreshes it. */
  | 'read-only';

export interface Lifecycle {
  readonly opens: string;
  readonly updates: string;
  /** After a relaunch, or reopened after it was closed. */
  readonly resumes: string;
  readonly closes: string;
}

export interface WidgetCapability {
  readonly id: string;
  readonly title: string;
  /** What it can display. */
  readonly shows: string;
  /** What it can do: the same actions its own controls call, with the checks their inputs pass. */
  readonly actions: Readonly<Record<string, ActionSpec<any>>>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** The parts of its state that the owner and Morf can both change. */
  readonly editable: readonly string[];
  /** Connections and permissions it needs; empty when it works on this Mac alone. */
  readonly needs: readonly string[];
  /** What counts as success. */
  readonly succeeds: string;
  readonly lifecycle: Lifecycle;
  readonly coverage: Coverage;
  /** What Morf cannot do with it yet. Empty when `coverage` is full. */
  readonly missing: readonly string[];
  /** What one card of it is about: the account, project, record or workspace it reads and changes. */
  readonly scope?: string;
  /** Things the owner can say to it, in their words: shown in the picker and in "what can you do with …". */
  readonly examples?: readonly string[];
  /** Heard before the follow-ups go to the widget used last (a question about widgets, not to one). */
  readonly first?: boolean;
  /** Whether its prerequisites are met now, read the way the widget reads them. Absent: it needs nothing. */
  connection?(): Promise<ConnectionState> | ConnectionState;
  /** Whether a card id belongs to this capability (a feed's instances, every invoice). */
  owns(widgetId: string): boolean;
  /** Its readable state, for follow-ups and for tests. */
  state(): unknown;
  /** The context a card of it is showing now, so a late answer for another one is never applied to it. */
  contextOf?(widgetId: string): WidgetContext;
  /** The words that belong to it, a question back, or null. `ctx.last === id` marks a follow-up. */
  hear(said: string, ctx: HearContext): Heard | Question | null;
  /** Runs one action. Validated input only: `invoke` checks it first. */
  perform(action: string, input: any, op: Operation): Promise<ActionResult> | ActionResult; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export const isQuestion = (h: Heard | Question): h is Question => 'question' in h;

const capabilities = new Map<string, WidgetCapability>();

export function register(capability: WidgetCapability): void {
  capabilities.set(capability.id, capability);
}

export const capabilityList = (): readonly WidgetCapability[] => [...capabilities.values()];
export const capabilityOf = (id: string): WidgetCapability | undefined => capabilities.get(id);
/** The capability a card belongs to, if any. The catch-all comes last. */
export const capabilityForWidget = (widgetId: string): WidgetCapability | undefined =>
  capabilityList().find((c) => c.id !== 'open' && c.owns(widgetId)) ?? capabilities.get('open');

export type Routed =
  | { readonly capability: WidgetCapability; readonly heard: Heard }
  | { readonly ask: string; readonly choices: readonly WidgetCapability[]; readonly cards?: Question['choices'] };

/**
 * The capability an ask belongs to: the one used last hears it first (a follow-up), then every other in the order they
 * registered. When the words name nothing and two widgets on the desktop could each take them as a follow-up, the
 * referent is ambiguous and Morf asks which. Null when none takes it, and the ask goes on to the business answers.
 */
export function route(said: string, ctx: HearContext): Routed | null {
  const text = said.trim();
  if (!text) return null;
  for (const capability of capabilities.values()) {
    if (!capability.first) continue;
    const heard = capability.hear(text, ctx);
    if (heard) return isQuestion(heard) ? { ask: heard.question, choices: [capability] } : { capability, heard };
  }
  const last = ctx.last ? capabilities.get(ctx.last) : undefined;
  if (last) {
    const heard = last.hear(text, ctx);
    if (heard) return isQuestion(heard) ? { ask: heard.question, choices: [last], cards: heard.choices } : { capability: last, heard };
  }
  const followUps: { capability: WidgetCapability; heard: Heard }[] = [];
  for (const capability of capabilities.values()) {
    if (capability === last || capability.first) continue;
    const heard = capability.hear(text, ctx);
    if (!heard) continue;
    if (isQuestion(heard)) return { ask: heard.question, choices: [capability], cards: heard.choices };
    if (!heard.followUp) return { capability, heard };
    followUps.push({ capability, heard });
  }
  if (followUps.length === 1) return followUps[0]!;
  if (followUps.length > 1) {
    const names = followUps.map((f) => `the ${f.capability.title.toLowerCase()}`);
    return { ask: `Which one: ${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}?`, choices: followUps.map((f) => f.capability) };
  }
  return null;
}

/** A tiny external store: the widget subscribes, and both its controls and Morf's actions write through `set`. */
export function createStore<S>(initial: S): { get(): S; set(next: S | ((s: S) => S)): void; subscribe(listener: () => void): () => void } {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set: (next) => {
      const value = typeof next === 'function' ? (next as (s: S) => S)(state) : next;
      if (Object.is(value, state)) return;
      state = value;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

// ── Input checks shared by the capabilities ──────────────────────────────────────────────────────────────────────────

export const noInput = (): Validated<null> => ({ ok: true, value: null });
const record = (raw: unknown): Record<string, unknown> | null => (raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null);

/** An object whose fields each pass their own check. */
export function fields<T extends Record<string, unknown>>(checks: { [K in keyof T]: (v: unknown) => Validated<T[K]> }): (raw: unknown) => Validated<T> {
  return (raw) => {
    const r = record(raw) ?? {};
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(checks) as (keyof T & string)[]) {
      const checked = checks[key](r[key]);
      if (!checked.ok) return checked;
      out[key] = checked.value;
    }
    return { ok: true, value: out as T };
  };
}

export const text = (name: string, max: number, opts: { optional?: boolean } = {}) => (v: unknown): Validated<string> => {
  if (v === undefined && opts.optional) return { ok: true, value: '' };
  if (typeof v !== 'string') return { ok: false, say: `The ${name} is missing.` };
  if (v.length > max) return { ok: false, say: `The ${name} is too long.` };
  return { ok: true, value: v };
};

export const oneOf = <T extends string>(name: string, allowed: readonly T[], opts: { optional?: boolean } = {}) => (v: unknown): Validated<T | null> => {
  if ((v === undefined || v === null) && opts.optional) return { ok: true, value: null };
  return typeof v === 'string' && (allowed as readonly string[]).includes(v) ? { ok: true, value: v as T } : { ok: false, say: `That isn't a ${name} it knows.` };
};
