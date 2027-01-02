/**
 * Carries a chat on when its plan runs out of usage: the next plan the owner allowed takes the same request over, or,
 * when none has usage left, the chat waits for the first one to reset. Off until the owner turns it on.
 * It lives in the main process, so a chat open in two windows is still carried on once.
 */
import { join } from 'node:path';
import { buildHandoffNote } from '../packages/workspace-host/src/context-handoff.mjs';
import { resetTime, usageLimit } from '../shared/agent-fallback.js';
import { DEFAULT_TAKEOVER_ORDER, TAKEOVER_PLANS, TAKEOVER_STEP, takeoverLabel, type TakeoverPlan, type TakeoverStop, type TakeoverView } from '../shared/plan-takeover.js';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import type { PlanUsage } from './codex-usage.js';

export interface TakeoverTurn {
  readonly turnId: string;
  readonly prompt: string;
  readonly providerId?: string | null;
  readonly modelId?: string | null;
  readonly lifecycleState?: string;
  readonly localOnly?: boolean;
  readonly error?: string | null;
  readonly partialText?: string | null;
  readonly assistantText?: string | null;
  readonly modifiedFiles?: readonly string[];
  readonly completedAt?: string | null;
  readonly toolCalls?: readonly {
    readonly name?: string;
    readonly target?: string;
    readonly ok?: boolean;
    readonly source?: string;
    readonly todos?: readonly { readonly text?: string; readonly content?: string; readonly status?: string }[];
  }[];
}
interface Chat { readonly modelConfig?: { providerId: string; modelId: string }; readonly turns: readonly TakeoverTurn[]; readonly projectRoot?: string; readonly archivedAt?: string | null }
/** The part of packages/workspace-host's controller this uses. */
export interface TakeoverHost {
  readonly workspaceRoot: string;
  readonly conversations: ReadonlyMap<string, Chat>;
  isBusy(conversationId: string): boolean;
  changedFiles(turn: TakeoverTurn): Promise<readonly string[]>;
  configureModel(input: { conversationId: string; providerId: string; modelId: string; reasoningEffort: null; fastMode: false }): Promise<unknown>;
  submitConversationTurn(input: Record<string, unknown>): Promise<unknown>;
}
export interface TakeoverDeps {
  readonly stateDir: string;
  readonly host: () => Promise<TakeoverHost>;
  readonly signedIn: (allowed: readonly TakeoverPlan[]) => Promise<readonly string[]>;
  readonly usage: (plan: string) => Promise<PlanUsage | null>;
  /** Logins the agent can rotate through: one login's reading says nothing about the others. */
  readonly logins: (plan: string) => number;
  /** How many logins for `plan` are still signed in and ready right now (for mid-turn multi-login handoff). */
  readonly readyLogins?: (plan: string) => number;
  readonly onChange?: (view: TakeoverView) => void;
  readonly now?: () => number;
  /** When true and no saved file exists yet, seamless failover starts armed with DEFAULT_TAKEOVER_ORDER. */
  readonly defaultEnabled?: boolean;
}

interface State { enabled: boolean; order: TakeoverPlan[]; stops: Record<string, TakeoverStop>; carriedOn: string[] }
const KEEP = 200;
/** A window can open a little after the time its notice gives. */
const SLACK_MS = 60_000;

const outOfUsage = (t: TakeoverTurn | undefined): t is TakeoverTurn =>
  !!t?.completedAt && !t.localOnly && t.lifecycleState === 'FAILED' && usageLimit(t.error ?? '').limited;

/** The turns at the end of a chat that limits stopped, oldest first: one request can run out on several plans in a row. */
export function stoppedTurns(chat: Chat | undefined): TakeoverTurn[] {
  const out: TakeoverTurn[] = [];
  for (let i = (chat?.turns.length ?? 0) - 1; i >= 0 && outOfUsage(chat!.turns[i]); i--) out.unshift(chat!.turns[i]!);
  return out;
}

/** What the next agent is told, beside the conversation so far. */
export function takeoverNote(stopped: readonly TakeoverTurn[], files: readonly string[]): string {
  return buildHandoffNote(stopped, files, takeoverLabel);
}

export class PlanTakeover {
  private readonly file: string;
  private readonly now: () => number;
  private readonly choosing = new Set<string>();
  private revision = 0;
  private readonly timer: NodeJS.Timeout;
  private state: State = { enabled: false, order: [], stops: {}, carriedOn: [] };

  constructor(private readonly deps: TakeoverDeps) {
    this.file = join(deps.stateDir, 'plan-takeover.json');
    this.now = deps.now ?? Date.now;
    const saved = readSaved<Partial<State>>(this.file, 'plan takeover settings'); // stays off without them unless defaultEnabled
    if (saved) {
      this.state = {
        enabled: saved.enabled === true,
        order: plans(saved.order),
        stops: sanitizeStops(saved.stops),
        carriedOn: Array.isArray(saved.carriedOn)
          ? saved.carriedOn.filter((id): id is string => typeof id === 'string' && id.length > 0).slice(-KEEP)
          : [],
      };
    } else if (deps.defaultEnabled) {
      this.state = { enabled: true, order: [...DEFAULT_TAKEOVER_ORDER], stops: {}, carriedOn: [] };
    }
    // Checked against the clock rather than one long timer, which a sleeping Mac would hold back.
    this.timer = setInterval(() => void this.tick(), 30_000);
    this.timer.unref?.();
  }

  dispose() { clearInterval(this.timer); }

  view(): TakeoverView {
    const { enabled, order, stops } = this.state;
    return { enabled, order: [...order], stops: { ...stops } };
  }

  configure(patch: { enabled?: unknown; order?: unknown }) {
    this.revision++;
    if (typeof patch.enabled === 'boolean') this.state.enabled = patch.enabled;
    if (patch.order !== undefined) this.state.order = plans(patch.order);
    if (!this.state.enabled || patch.order !== undefined) this.state.stops = {};
    this.save();
  }

  /** The owner asked for this chat to carry on when the plan resets. */
  wait(conversationId: string) {
    const stop = this.state.stops[conversationId];
    if (!this.state.enabled || !stop || stop.at === null) throw new Error('This chat cannot wait for a reset.');
    this.state.stops[conversationId] = { ...stop, waiting: true };
    this.save();
    void this.tick();
  }

  cancel(conversationId: string) {
    const stop = this.state.stops[conversationId];
    if (!stop) return;
    this.state.stops[conversationId] = { ...stop, waiting: false };
    this.save();
  }

  async turnFailed(conversationId: string, turn: TakeoverTurn): Promise<void> {
    if (this.state.enabled && this.state.order.length && outOfUsage(turn)) await this.carryOn(conversationId, turn.turnId, false);
  }

  async tick(): Promise<void> {
    const due = Object.entries(this.state.stops).filter(([, s]) => s.waiting && s.at !== null && s.at <= this.now());
    for (const [id, stop] of due) {
      await this.carryOn(id, stop.turnId, true).catch((err) => console.warn(`[plan-takeover] ${(err as Error).message}`));
    }
  }

  private async carryOn(conversationId: string, turnId: string, waited: boolean): Promise<void> {
    if (this.choosing.has(conversationId)) return;
    this.choosing.add(conversationId);
    let start: (() => Promise<unknown>) | null = null;
    try {
      const revision = this.revision;
      const allowed = () => this.state.enabled && revision === this.revision &&
        (!waited || (this.state.stops[conversationId]?.turnId === turnId && this.state.stops[conversationId]?.waiting));
      const host = await this.deps.host();
      const current = () => {
        const chat = host.conversations.get(conversationId);
        const stopped = stoppedTurns(chat);
        return chat && !chat.archivedAt && stopped.at(-1)?.turnId === turnId && !this.state.carriedOn.includes(turnId) ? { chat, stopped } : null;
      };
      const found = current();
      if (!found) return this.forget(conversationId, turnId);
      // Another project is open, or the chat is already working: a waiting chat is looked at again on the next tick.
      const ready = () => (!found.chat.projectRoot || found.chat.projectRoot === host.workspaceRoot) && !host.isBusy(conversationId);
      if (!ready()) return;

      const original = found.chat.modelConfig;
      const last = found.stopped.at(-1)!;
      const sameModel = !last.modelId || original?.modelId === last.modelId || original?.modelId === 'auto' || original?.modelId === 'default';
      if (original && (original.providerId !== last.providerId || !sameModel)) return this.forget(conversationId, turnId);
      const pinnedLogin = Boolean((original?.modelId ?? last.modelId)?.startsWith('login:'));
      const next = await this.choose(found.stopped, waited ? this.state.stops[conversationId] : undefined, pinnedLogin);
      const files = new Set<string>();
      for (const t of found.stopped) for (const f of await host.changedFiles(t).catch(() => [])) files.add(f);

      // All of that took time: the owner may have cancelled, changed the list, or sent something else.
      if (!allowed() || host.conversations.get(conversationId)?.modelConfig !== original) return;
      if (!current()) return this.forget(conversationId, turnId);
      if (!ready()) return;
      const plan = TAKEOVER_PLANS.find((p) => p.id === next.plan);
      if (!next.ready || !plan || !this.state.order.includes(plan.id)) {
        this.state.stops[conversationId] = { turnId, plan: next.plan, at: next.at, waiting: waited && next.at !== null };
        return this.save();
      }
      if (last.providerId !== plan.id) {
        await host.configureModel({ conversationId, providerId: plan.id, modelId: plan.modelId, reasoningEffort: null, fastMode: false });
      }
      const configured = host.conversations.get(conversationId)?.modelConfig;
      if (!allowed() || !current() || !ready() || (configured && (configured.providerId !== plan.id ||
          (last.providerId !== plan.id && plan.modelId !== 'auto' && configured.modelId !== plan.modelId)))) return;
      // Persist before submission, after all asynchronous checks. A crash cannot replay the request.
      this.state.carriedOn = [...this.state.carriedOn, turnId].slice(-KEEP);
      delete this.state.stops[conversationId];
      this.save();
      const target = last.providerId === plan.id
        ? (waited
            ? `Continuing on ${plan.label}, now that its usage limit has reset`
            : `Continuing on another ${plan.label} login, because the previous login ran out of usage`)
        : `Continuing on ${plan.label}, because ${takeoverLabel(last.providerId)} ran out of usage`;
      start = async () => {
        return host.submitConversationTurn({
          conversationId, prompt: last.prompt, background: true,
          takeover: { turnId, providerId: plan.id, modelId: configured?.modelId, note: takeoverNote(found.stopped, [...files]), step: { name: TAKEOVER_STEP, target, output: last.error ?? '' } },
        });
      };
    } finally {
      this.choosing.delete(conversationId);
    }
    // Outside the guard: this turn can run out as well, and the next plan is chosen before it returns.
    await start?.();
  }

  /** The first allowed plan that is signed in with usage left; else the one that resets first. */
  private async choose(
    stopped: readonly TakeoverTurn[],
    scheduled?: TakeoverStop,
    pinnedLogin = false,
  ): Promise<{ ready: boolean; plan: string | null; at: number | null }> {
    const order = this.state.order;
    const signedIn = await this.deps.signedIn(order);
    let first: { plan: string; at: number } | null = null;
    for (const plan of order) {
      if (!signedIn.includes(plan)) continue;
      const failedTurns = stopped.filter((t) => t.providerId === plan);
      const failed = failedTurns.at(-1);
      const loginCount = Math.max(1, this.deps.logins(plan));
      const readyCount = this.deps.readyLogins ? this.deps.readyLogins(plan) : null;
      const canRotateLogin =
        !scheduled &&
        !pinnedLogin &&
        readyCount !== null &&
        readyCount > 0 &&
        failedTurns.length < loginCount;
      if (failed && canRotateLogin) return { ready: true, plan, at: null };
      if (!failed && loginCount >= 2 && readyCount !== null && readyCount <= 0) continue;
      const usage = loginCount < 2 ? await this.deps.usage(plan).catch(() => null) : null;
      const exhaustedLimits = (usage?.limits ?? []).filter((l) => l.usedPercent >= 100);
      const resets = exhaustedLimits.map((l) => Date.parse(l.resetsAt ?? '')).filter((t) => Number.isFinite(t) && t > this.now());
      const hasUnknownExhausted = exhaustedLimits.some((l) => !Number.isFinite(Date.parse(l.resetsAt ?? '')));
      const read = resets.length ? Math.max(...resets) : null;
      if (read === null && hasUnknownExhausted) continue;
      let at: number | null = null;
      if (failed) {
        const completed = Date.parse(failed.completedAt!);
        const notice = resetTime(failed.error ?? '', completed);
        // Ignore stale timestamps. A repeated past reset must not create an automatic retry loop.
        at = notice && notice > completed ? notice : read;
        if (read) at = Math.max(at ?? 0, read);
        // A quota-only reset can disappear from the live reading right when it becomes due.
        if (at === null && scheduled?.plan === plan && scheduled.at !== null && scheduled.at <= this.now()) {
          return { ready: true, plan, at: null };
        }
        if (at === null || (!scheduled && at + SLACK_MS <= this.now())) continue;
      } else if (read !== null) at = read;
      if (at === null || at + (failed ? SLACK_MS : 0) <= this.now()) return { ready: true, plan, at: null };
      at += SLACK_MS;
      if (!first || at < first.at) first = { plan, at };
    }
    return { ready: false, plan: first?.plan ?? null, at: first?.at ?? null };
  }

  private forget(conversationId: string, turnId: string) {
    if (this.state.stops[conversationId]?.turnId !== turnId) return;
    delete this.state.stops[conversationId];
    this.save();
  }

  private save() {
    const stops = Object.entries(this.state.stops);
    if (stops.length > KEEP) this.state.stops = Object.fromEntries(stops.slice(-KEEP));
    writeSaved(this.file, this.state, { indent: 0 });
    this.deps.onChange?.(this.view());
  }
}

const plans = (value: unknown): TakeoverPlan[] =>
  [...new Set(Array.isArray(value) ? value : [])].filter((id): id is TakeoverPlan => TAKEOVER_PLANS.some((p) => p.id === id));

function sanitizeStops(value: unknown): Record<string, TakeoverStop> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Record<string, TakeoverStop> = {};
  for (const [k, raw] of Object.entries(value)) {
    if (!k || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.turnId !== 'string' || !r.turnId) continue;
    const plan = typeof r.plan === 'string' && r.plan ? r.plan : null;
    const at = typeof r.at === 'number' && Number.isFinite(r.at) ? r.at : null;
    out[k] = { turnId: r.turnId, plan, at, waiting: Boolean(r.waiting) && at !== null };
  }
  return Object.fromEntries(Object.entries(out).slice(-KEEP));
}
