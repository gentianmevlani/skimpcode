// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * One Adaptive Workspace session for one project: the open workspace, the fresh rows behind it, and the
 * single path every instruction takes (typed, dictated, or HUD): parse -> run -> persist/load -> refetch.
 *
 * No React here. Commands are serialized; a newer instruction supersedes one still waiting on the bridge. An outside agent's
 * command queues behind the owner's and never supersedes it; the owner's next instruction does supersede a waiting agent's.
 * Permissions are re-read from main on every command, so a workspace never outlives a revoked right.
 */
import type { AdaptiveBridge, AdaptiveResult } from '../../shared/adaptive-api';
import { stageContext, type StageContext, type StageNativeMacContext } from '../../shared/adaptive-context';
import { applyFilters, relatedEntities, type Row } from '../../shared/adaptive-data';
import { entityVocabulary, normalize, parseCommand, runCommand, type Command, type Effect, type Outcome } from '../../shared/adaptive-intent';
import { nativeMacBlocked, type NativeMacBridge, type NativeMacContextView } from '../../shared/native-mac-api';
import { validateWorkspace, type AdaptiveWorkspace, type Filter, type ProjectCapabilities } from '../../shared/adaptive-workspace';
import { sceneOf } from '../components/adaptive/scene';
import { runMusicRequest } from './music-commands';
import { appIntent, type AppActionsBridge } from '../../shared/app-actions';
import { readLivingRequest, writeLivingRequest, type LivingRequest, type LivingRequestMemory } from './living-home';

export type HudStatus = 'idle' | 'processing' | 'executing' | 'responding';

export interface SessionState {
  readonly status: HudStatus;
  readonly workspace: AdaptiveWorkspace | null;
  readonly caps: ProjectCapabilities | null;
  readonly rows: Readonly<Record<string, readonly Row[]>>;
  /** Entity -> why its rows could not be loaded. Never replaced with stand-in data. */
  readonly errors: Readonly<Record<string, string>>;
  readonly saved: readonly AdaptiveWorkspace[];
  readonly message: string;
  readonly proposal: string | null;
  /** Read-only view to retry after an app starts or gains a missing capability. */
  readonly pending: LivingRequest | null;
}

const key = (name: string) => name.toLowerCase().replace(/\b(my|the|workspace)\b/g, '').replace(/\s+/g, ' ').trim();
const failure = <T,>(r: AdaptiveResult<T>) => (r.ok ? '' : r.message);

/** How long a look the owner asked for at the Mac app rides along with later instructions (the model, an agent's stage view). */
export const NATIVE_CONTEXT_TTL_MS = 2 * 60_000;

/**
 * The session id for Jargonaut on Home when no business is built yet. It has no data and reads none: "build me …" and a plain
 * description go to Studio, a request for business data says to build first, and nothing stands in for records.
 */
export const NO_PROJECT_ID = '__no-project__';

/** Free text that reads like a request for new software, which the grammar does not place ("I need software for my salon"). */
const BUILD_WORDS = /^(?:i|we)\s+(?:need|want|would like)\b.*\b(?:software|app|application|system|platform|website|site|portal|crm|tool|tracker)\b|^(?:build|create|make|design|generate|add)\b.*\b(?:software|app|application|system|platform|website|portal|crm|tool|tracker)\b/i;

/** What an instruction does with no project open. Pure: words that build go to Studio, anything that needs data asks for a build first. */
export function noProjectOutcome(input: string | Command): Outcome {
  const cmd = typeof input === 'string' ? parseCommand(input) : input;
  const said = typeof input === 'string' ? input.trim() : '';
  const build = (description: string): Outcome => ({ ok: true, workspace: null, message: `Opening Studio to build: "${description}".`, effect: { kind: 'build', description } });
  if (cmd.kind === 'home') return { ok: true, workspace: null, message: 'You are on Home.' };
  if (cmd.kind === 'build') return build(cmd.description);
  if (cmd.kind === 'propose-capability' && said) return build(said);
  // With no app yet, words the grammar cannot place are the owner describing what to build.
  if (cmd.kind === 'unknown' && said) return build(said);
  return { ok: false, workspace: null, message: "Let's build your software first. Tell me what it's for and I'll open Studio." };
}

/** Asking to see something ("show my schedule", "bring up my revenue"), not to change code that mentions it. */
const SHOW_ASK = /^(?:show|pull up|bring up|open|display|give me|let me see|see|switch to|go to|load)\b/;

/**
 * Home's bar: asking to see the chosen business (a view, another day, two views side by side) is its workspace's job,
 * on Home. Everything else, "fix the revenue report" included, is work for the agent chosen beside the words.
 */
export function homeWorkspaceAsk(text: string): boolean {
  const cmd = parseCommand(text);
  if (cmd.kind === 'day') return true;
  return (cmd.kind === 'view' || cmd.kind === 'compose') && SHOW_ASK.test(normalize(text));
}

/** The Mac app's context as the stage carries it: no window text. */
export const nativeStageOf = (c: NativeMacContextView): StageNativeMacContext => ({
  appName: c.appName, bundleId: c.bundleId, windowTitle: c.windowTitle, selectedText: c.selectedText, focusedRole: c.focusedRole, canTypeHere: c.canTypeHere,
});

/** What the capsule answers about the Mac app Jargonaut was summoned from, instead of the workspace grammar. */
export type NativeMacCommand = { readonly kind: 'read_context' } | { readonly kind: 'inject_text'; readonly text: string; readonly app: string | null };

const appWord = (s: string | undefined): string | null => (s ? s.replace(/^(?:the|my)\s+/i, '').replace(/\s+(?:app|window)$/i, '').trim() || null : null);
const sameApp = (asked: string, target: string): boolean => {
  const a = asked.toLowerCase(), t = target.toLowerCase();
  return t.includes(a) || a.includes(t);
};

/**
 * Reads ("what's selected", "what am I looking at", "what's the active app") and typing. Typing needs its text marked off,
 * quoted or followed by "into <app>", so a workspace request that happens to start with "type" ("type of deals by stage")
 * stays a workspace request. Main still confirms every typing request in its own dialog; this only decides what was asked.
 */
export function parseNativeMacCommand(raw: string): NativeMacCommand | null {
  const body = raw.trim().replace(/[\u2018\u2019]/g, "'").replace(/^(?:(?:hey|ok|okay)[, ]+)?(?:morf|morph|zeta)[,:]?\s+/i, '');
  const t = body.toLowerCase().replace(/[.!?]+$/, '').trim();
  if (
    /^(?:show (?:me )?)?what(?:'s| is) (?:currently )?selected(?: text)?$/.test(t)
    || /^(?:read|get|inspect|check) (?:the |my )?selection$/.test(t)
    || /^(?:what am i looking at|what(?:'s| is) on (?:the |my )?screen)$/.test(t)
    || /^(?:what(?:'s| is) )?(?:the )?(?:frontmost|active|front) (?:app|window)$/.test(t)
    || /^what window is open$/.test(t)
  ) return { kind: 'read_context' };
  const quoted = /^type\s+(?:"([^"]+)"|\u201c([^\u201d]+)\u201d|'([^']+)')(?:\s+(?:into|in)\s+(.+?))?[.!?]*$/i.exec(body);
  if (quoted) return { kind: 'inject_text', text: (quoted[1] ?? quoted[2] ?? quoted[3])!, app: appWord(quoted[4]) };
  const into = /^type\s+(.+?)\s+into\s+(.+?)[.!?]*$/i.exec(body);
  if (into) return { kind: 'inject_text', text: into[1]!, app: appWord(into[2]) };
  return null;
}

const ACTION_FAILED = 'Jargonaut could not do that just now. Try again.';

export class AdaptiveSession {
  private s: SessionState = { status: 'idle', workspace: null, caps: null, rows: {}, errors: {}, saved: [], message: '', proposal: null, pending: null };
  private readonly listeners = new Set<() => void>();
  private seq = 0;
  private chain: Promise<unknown> = Promise.resolve();
  /** Counts fetches so only the newest one writes rows (a late answer for an old workspace must not overwrite the new one's). */
  private fetches = 0;
  /** A remembered layout waits for its real app instead of being replaced by samples or discarded. */
  private deferredWorkspace: AdaptiveWorkspace | null = null;
  /** The Mac app's context from the owner's last look (a "what's selected", the Mac Context card), and when it was taken. */
  private mac: { readonly ctx: StageNativeMacContext; readonly at: number } | null = null;

  constructor(
    private readonly bridge: AdaptiveBridge,
    readonly projectId: string,
    private readonly newId: () => string = () => crypto.randomUUID(),
    private readonly now: () => Date = () => new Date(),
    private readonly nativeMac: NativeMacBridge | null = typeof window !== 'undefined' ? window.wholestackNativeMac ?? null : null,
    private readonly requests: LivingRequestMemory = { read: readLivingRequest, write: writeLivingRequest },
  ) {}

  /** The project's display name, for the stage context. It can change while the session lives, so it is not a constructor input. */
  projectName = '';

  get state(): SessionState { return this.s; }
  /**
   * What the stage shows right now, as names, ids and types: the model fallback and the voice call get this, never rows.
   * The Mac app rides along only after the owner looked at it, and only for NATIVE_CONTEXT_TTL_MS; it is never read for this.
   */
  context(caps: ProjectCapabilities | null = this.s.caps): StageContext {
    const mac = this.mac && this.now().getTime() - this.mac.at < NATIVE_CONTEXT_TTL_MS ? this.mac.ctx : null;
    return stageContext({ id: this.projectId, name: this.projectName }, { workspace: this.s.workspace, caps }, this.s.workspace ? sceneOf(this.s.workspace) : null, mac);
  }
  /** The owner looked at the Mac app (or closed Jargonaut: null). */
  setNativeMacContext(ctx: StageNativeMacContext | null): void { this.mac = ctx ? { ctx, at: this.now().getTime() } : null; }
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => this.listeners.delete(fn); };
  private set(patch: Partial<SessionState>): void { this.s = { ...this.s, ...patch }; for (const l of this.listeners) l(); }
  private rememberRequest(request: LivingRequest | null): void {
    this.set({ pending: request });
    if (this.projectId !== NO_PROJECT_ID) this.requests.write(this.projectId, request);
  }

  /**
   * Reopen the last workspace with fresh data (after a restart, or when the project is opened). Queued like a command: one
   * that arrives while the saved list is still being read (an outside agent's included) waits for it, and the reopened
   * workspace never lands on top of what that command just did.
   */
  restore(): Promise<void> {
    const run = this.chain.then(() => this.doRestore());
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doRestore(): Promise<void> {
    if (this.projectId === NO_PROJECT_ID) return;
    this.set({ pending: this.requests.read(this.projectId) });
    const listed = await this.bridge.list(this.projectId);
    if (!listed.ok) { this.set({ message: `Saved workspaces could not be read. ${listed.message}` }); return; }
    this.set({ saved: listed.value.workspaces });
    const last = listed.value.workspaces.find((w) => w.id === listed.value.lastId);
    if (last) await this.load(last, `${last.name} is open with current data.`);
    if (this.s.pending) await this.refreshNow(this.seq);
  }

  /**
   * Reopen a workspace spec remembered on this machine (Home's last screen) with fresh data. Queued like restore; a spec the
   * app can no longer serve (a capability went away) is refused by `load`, and nothing is shown in its place.
   */
  reopen(ws: AdaptiveWorkspace): Promise<void> {
    const run = this.chain.then(() => (this.s.workspace ? undefined : this.load(ws, `${ws.name} is open with current data.`)));
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Queue an instruction; resolves with its outcome, or null when a newer instruction replaced it. */
  submit(text: string): Promise<Outcome | null> { return this.enqueue(text); }

  /**
   * The owner pressed Home: nothing open and nothing to reopen, with no answer to show. It replaces any instruction still
   * running, like a newer instruction would.
   */
  home(): Promise<void> {
    ++this.seq;
    const run = this.chain.then(() => {
      void this.bridge.setLast(this.projectId, null);
      this.rememberRequest(null);
      this.deferredWorkspace = null;
      ++this.fetches;
      this.set({ status: 'idle', workspace: null, rows: {}, errors: {}, message: '', proposal: null });
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * Queue a command that is already typed (an outside agent's, after its validator). Same queue and the same run/apply/fetch
   * steps as `submit`, so a remote and a local command can never interleave. It never goes to the model, and it does not bump
   * the sequence: it waits behind the owner's work without cancelling it, and the owner's next instruction still replaces it.
   * `offer: false` keeps a "not built yet" for the caller's answer only: nothing is left on the owner's screen to act on.
   */
  submitCommand(cmd: Command, opts: { readonly offer?: boolean } = {}): Promise<Outcome | null> { return this.enqueue(cmd, opts.offer !== false, true); }

  private enqueue(input: string | Command, offer = true, remote = false): Promise<Outcome | null> {
    const mine = remote ? this.seq : ++this.seq;
    const run = this.chain.then(() => this.handle(input, mine, offer));
    this.chain = run.catch(() => undefined);
    return run;
  }

  select(componentId: string, recordId: string | null): void {
    const w = this.s.workspace;
    if (w && w.components.some((c) => c.id === componentId)) this.set({ workspace: { ...w, selected: { componentId, recordId } } });
  }

  /**
   * Fresh rows, and fresh capabilities first: where the data comes from can change (the business's app finished starting
   * after a restore that found it down), and the screen's "Sample data" label must follow it.
   */
  refresh(): Promise<void> {
    const mine = this.seq;
    const run = this.chain.then(async () => {
      try { if (mine === this.seq) await this.refreshNow(mine); }
      catch (error) { if (mine === this.seq) this.unavailable(error instanceof Error ? error.message : 'The workspace could not refresh. Try again.'); }
    });
    this.chain = run;
    return run;
  }

  private async refreshNow(mine: number): Promise<void> {
    if (!this.s.workspace && !this.s.pending && !this.deferredWorkspace) return;
    ++this.fetches;
    const capsR = await this.bridge.capabilities(this.projectId);
    if (mine !== this.seq) return;
    if (!capsR.ok) { this.unavailable(capsR.message); return; }
    this.set({ caps: capsR.value });
    const pending = this.s.pending;
    if (pending && runCommand(this.s.workspace, pending, { projectId: this.projectId, caps: capsR.value, newId: this.newId }).ok) {
      await this.handle(pending, mine, true);
      return;
    }
    if (!this.s.workspace && this.deferredWorkspace) {
      await this.load(this.deferredWorkspace, `${this.deferredWorkspace.name} is open with current data.`, mine);
      return;
    }
    if (this.s.workspace) {
      const problems = validateWorkspace(this.s.workspace, capsR.value);
      if (problems.length) { this.unavailable(problems[0]!.message); return; }
      await this.fetch(this.s.workspace);
    }
  }

  private unavailable(message: string): void {
    ++this.fetches;
    const errors = Object.fromEntries((this.s.workspace?.components ?? []).map((component) => [component.dataSource, message]));
    this.set({ rows: {}, errors, status: 'responding', message });
  }

  /** A business change on one record, queued behind any command in flight. Refreshes the rows on success; reports the refusal otherwise. */
  mutate(entity: string, id: string, operation: string, value: string): Promise<boolean> {
    const run = this.chain.then(() => this.doMutate(entity, id, operation, value));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async handleNativeMac(bridge: NativeMacBridge, cmd: NativeMacCommand, mine: number): Promise<Outcome | null> {
    const done = (ok: boolean, message: string): Outcome => { this.set({ status: 'responding', message }); return { ok, workspace: this.s.workspace, message }; };
    const status = await bridge.status().catch(() => null);
    if (mine !== this.seq) return null;
    const blocked = nativeMacBlocked(status);
    if (blocked || !status?.targetApp) return done(false, blocked ?? 'Jargonaut was opened inside Jargonaut.');
    const target = status.targetApp;
    if (cmd.kind === 'inject_text') {
      if (cmd.app && !sameApp(cmd.app, target)) return done(false, `Jargonaut was opened from ${target}, not ${cmd.app}. Nothing was typed.`);
      // Jargonaut never types into another app: the text is copied for the owner to paste.
      this.set({ status: 'executing' });
      const copied = await globalThis.navigator?.clipboard?.writeText(cmd.text).then(() => true, () => false) ?? false;
      return done(copied, copied ? `Copied. Paste it into ${target}.` : 'Jargonaut could not copy that. Nothing was typed.');
    }
    const ctx = await bridge.context().catch(() => null);
    if (mine !== this.seq) return null;
    if (!ctx) return done(false, `${target} could not be read. It may have quit.`);
    this.setNativeMacContext(nativeStageOf(ctx));
    const where = `${ctx.appName ?? target}${ctx.windowTitle ? ` (${ctx.windowTitle})` : ''}`;
    const sel = ctx.selectedText.length > 160 ? `${ctx.selectedText.slice(0, 160)}\u2026` : ctx.selectedText;
    return done(true, sel ? `In ${where}: \u201c${sel}\u201d is selected.` : `${where}: nothing is selected.${ctx.canTypeHere ? ' Its focused field accepts typing.' : ''}`);
  }

  private async doMutate(entity: string, id: string, operation: string, value: string): Promise<boolean> {
    this.set({ status: 'executing' });
    let r: Awaited<ReturnType<AdaptiveBridge['mutate']>>;
    try { r = await this.bridge.mutate(this.projectId, { entity, id, operation, value }); }
    catch (e) { console.warn('The change did not go through', e); this.set({ status: 'idle', message: ACTION_FAILED }); return false; }
    // Waiting for the owner's approval is not a failure and not done: nothing changes on screen until the app confirms.
    if (r.ok === 'pending') { this.awaitApproval(r.approvalId); this.set({ status: 'idle', message: `Waiting for your approval. ${r.summary}` }); return false; }
    if (r.ok) { await this.refreshNow(this.seq); this.set({ status: 'idle', message: 'Updated.' }); return true; }
    this.set({ status: 'idle', message: r.message });
    return false;
  }

  private readonly approvalsWaiting = new Set<string>();
  private stopMutationResults: (() => void) | null = null;
  /** Listen for how a change that waits for approval ended; stop listening once none is waiting. */
  private awaitApproval(approvalId: string): void {
    this.approvalsWaiting.add(approvalId);
    this.stopMutationResults ??= this.bridge.onMutationResult?.((res) => {
      if (res.projectId !== this.projectId || !this.approvalsWaiting.delete(res.approvalId)) return;
      if (this.approvalsWaiting.size === 0) { this.stopMutationResults?.(); this.stopMutationResults = null; }
      if (!res.ok) { this.set({ message: res.message }); return; }
      void this.refresh().then(() => this.set({ message: res.message }));
    }) ?? null;
  }

  /** A bridge call that rejects must not leave the workspace "processing": say it failed and let the next command run. */
  private async handle(input: string | Command, mine: number, offer: boolean): Promise<Outcome | null> {
    try { return await this.handleInner(input, mine, offer); }
    catch (e) {
      console.warn('The workspace command failed', e);
      if (mine !== this.seq) return null;
      this.set({ status: 'responding', message: ACTION_FAILED });
      return { ok: false, workspace: this.s.workspace, message: ACTION_FAILED };
    }
  }

  private async handleInner(input: string | Command, mine: number, offer: boolean): Promise<Outcome | null> {
    if (offer && mine === this.seq) { this.rememberRequest(null); this.deferredWorkspace = null; }
    this.set(offer ? { status: 'processing', proposal: null } : { status: 'processing' }); // an agent's command leaves the owner's "Hand to builder" offer alone
    if (typeof input === 'string') {
      const music = await runMusicRequest(input, this.nativeMac?.music);
      if (music) {
        if (mine !== this.seq) return null;
        this.set({ status: 'responding', message: music.message });
        return { ...music, workspace: this.s.workspace };
      }
    }
    const mac = typeof input === 'string' && this.nativeMac ? parseNativeMacCommand(input) : null;
    if (mac) return this.handleNativeMac(this.nativeMac!, mac, mine);
    // "Post to #general on Slack", "read me my latest email": an ask that names one of the owner's apps goes to Composio
    // (main asks before anything changes). With a project open, the workspace grammar gets the first say ("make the calendar wider").
    const apps = typeof input === 'string' && appIntent(input) && typeof window !== 'undefined' ? window.morfApps ?? null : null;
    if (apps && this.projectId === NO_PROJECT_ID) return this.askApps(apps, input as string, mine, offer);
    if (this.projectId === NO_PROJECT_ID) {
      const out = noProjectOutcome(input);
      if (mine !== this.seq) return null;
      this.set(offer ? { status: 'responding', message: out.message, proposal: null } : { status: 'responding', message: out.message });
      return out;
    }
    const capsR = await this.bridge.capabilities(this.projectId);
    if (mine !== this.seq) return null;
    if (!capsR.ok) {
      const command = typeof input === 'string' ? parseCommand(input) : input;
      if (offer && (command.kind === 'view' || command.kind === 'compose')) this.rememberRequest(command);
      this.unavailable(capsR.message);
      this.set({ caps: null });
      return { ok: false, workspace: this.s.workspace, message: capsR.message };
    }
    const caps = capsR.value;
    let cmd = typeof input === 'string' ? parseCommand(input, entityVocabulary(caps)) : input;
    if (apps && cmd.kind === 'unknown') return this.askApps(apps, input as string, mine, offer);
    let modelNote = '';
    if (typeof input === 'string' && cmd.kind === 'unknown') {
      // Only what the grammar could not place goes to the model; its answer is validated before it runs.
      const m = await this.bridge.interpret(this.projectId, input, this.context(caps));
      if (mine !== this.seq) return null;
      if (m.ok) cmd = m.value; else modelNote = m.message;
    }
    const out = runCommand(this.s.workspace, cmd, { projectId: this.projectId, caps, newId: this.newId });
    this.set({ status: 'executing', caps });
    let message = out.ok || !modelNote ? out.message : `${out.message} ${modelNote}`;
    let ws = out.workspace;
    let proposal: string | null = null;
    let ok = out.ok;
    if (out.effect) {
      const applied = await this.applyEffect(out.effect, ws, caps);
      if (mine !== this.seq) {
        // A save, pin or open already happened: report it and keep the saved version (new id, pinned) as the open one, so the next command starts from it.
        if (out.effect.kind === 'propose-isl' || applied.failed) return null;
        this.set({ workspace: applied.workspace });
        return { ...out, workspace: applied.workspace, message: applied.message ?? message };
      }
      ws = applied.workspace; message = applied.message ?? message; proposal = offer ? applied.proposal : null;
      if (applied.failed) ok = false; // a save or an open that did not happen is not "done", whoever asked
    }
    if (ws !== this.s.workspace || out.ok) this.set({ workspace: ws });
    if (ws) await this.fetch(ws);
    if (mine !== this.seq) return null;
    if (offer && out.effect?.kind === 'propose-isl' && (cmd.kind === 'view' || cmd.kind === 'compose')) this.rememberRequest(cmd);
    if (offer && out.effect?.kind === 'propose-isl' && cmd.kind === 'propose-capability' && cmd.resume) this.rememberRequest(cmd.resume);
    this.set(offer ? { status: 'responding', message, proposal } : { status: 'responding', message });
    return { ...out, ok, workspace: ws, message };
  }

  private async askApps(apps: AppActionsBridge, input: string, mine: number, offer: boolean): Promise<Outcome | null> {
    const r = await apps.ask(input).catch(() => ({ ok: false, reply: 'I could not reach your apps right now. Try again in a moment.', actions: [] as readonly string[] }));
    if (mine !== this.seq) return null;
    this.set(offer ? { status: 'responding', message: r.reply, proposal: null } : { status: 'responding', message: r.reply });
    return { ok: r.ok, workspace: this.s.workspace, message: r.reply };
  }

  private async applyEffect(effect: Effect, ws: AdaptiveWorkspace | null, caps: ProjectCapabilities): Promise<{ workspace: AdaptiveWorkspace | null; message?: string; proposal: string | null; failed?: true }> {
    switch (effect.kind) {
      case 'propose-isl': return { workspace: ws, proposal: effect.description };
      // Home: nothing open, and nothing to reopen after a restart either (the owner left the workspace on purpose).
      case 'home': void this.bridge.setLast(this.projectId, null); return { workspace: null, proposal: null };
      // New software is Studio's job; the layer hands the words over (AdaptiveLayer onBuild). The workspace stays as it was.
      case 'build': return { workspace: ws, proposal: null };
      case 'save':
      case 'pin': {
        if (!ws) return { workspace: ws, proposal: null };
        const r = await this.bridge.save(ws);
        if (!r.ok) return { workspace: this.s.workspace, message: `Not saved. ${r.message}`, proposal: null, failed: true };
        const listed = await this.bridge.list(this.projectId);
        if (listed.ok) this.set({ saved: listed.value.workspaces });
        return { workspace: { ...r.value, selected: ws.selected }, proposal: null };
      }
      case 'open': {
        const hit = this.s.saved.find((w) => key(w.name) === key(effect.name));
        if (!hit) return { workspace: this.s.workspace, message: `I do not have a workspace called ${effect.name}.`, proposal: null, failed: true };
        const problems = validateWorkspace(hit, caps);
        if (problems.length) return { workspace: this.s.workspace, message: `${hit.name} cannot open now. ${problems[0]!.message}`, proposal: null, failed: true };
        void this.bridge.setLast(this.projectId, hit.id);
        return { workspace: hit, message: `${hit.name} is open with current data.`, proposal: null };
      }
    }
  }

  private async load(ws: AdaptiveWorkspace, message: string, mine = this.seq): Promise<void> {
    this.deferredWorkspace = ws;
    const capsR = await this.bridge.capabilities(this.projectId);
    if (mine !== this.seq) return;
    if (!capsR.ok) { this.set({ message: capsR.message }); return; }
    const problems = validateWorkspace(ws, capsR.value);
    if (problems.length) { this.set({ caps: capsR.value, message: `${ws.name} cannot open now. ${problems[0]!.message}` }); return; }
    this.deferredWorkspace = null;
    this.set({ caps: capsR.value, workspace: ws, status: 'executing' });
    await this.fetch(ws);
    this.set({ status: 'idle', message });
  }

  /**
   * Fresh rows for exactly the entities this workspace reaches, plus the readable records they point at
   * (so a customer shows as a name, never a foreign key); one failure leaves the others usable.
   */
  private async fetch(ws: AdaptiveWorkspace): Promise<void> {
    const entities = new Set<string>();
    const caps = this.s.caps;
    for (const c of ws.components) {
      entities.add(c.dataSource);
      for (const e of relatedEntities(c.filters)) entities.add(e);
      for (const target of Object.values(caps?.entities[c.dataSource]?.relations ?? {})) if (caps?.entities[target]?.read) entities.add(target);
    }
    const rows: Record<string, readonly Row[]> = {};
    const errors: Record<string, string> = {};
    const mine = ++this.fetches;
    await Promise.all([...entities].map(async (e) => {
      const r = await this.bridge.query(this.projectId, e);
      if (r.ok) rows[e] = r.value; else errors[e] = failure(r);
    }));
    if (mine === this.fetches) this.set({ rows, errors });
  }

  /** The rows one component shows: its own filters plus the workspace's, over the fetched data. */
  rowsFor(componentId: string): { rows: readonly Row[]; error: string | null } {
    const ws = this.s.workspace; const caps = this.s.caps;
    const c = ws?.components.find((x) => x.id === componentId);
    if (!ws || !caps || !c) return { rows: [], error: null };
    if (this.s.errors[c.dataSource]) return { rows: [], error: this.s.errors[c.dataSource]! };
    const filters: Filter[] = [...ws.filters, ...c.filters];
    return { rows: applyFilters(this.s.rows[c.dataSource] ?? [], c.dataSource, filters, this.s.rows, caps, this.now()), error: null };
  }
}
