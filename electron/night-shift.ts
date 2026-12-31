/**
 * Night Shift: Claude Code, Codex and Antigravity work through the user's ideas until a wake time. A project's own checks, when
 * the owner allowed them, decide whether a fix is done; one that breaks something goes back to an agent with what was found.
 *
 * Who may do what:
 *  - Agents run commands only inside the OS sandbox, writing only to their task's folder. They never push; changes to a
 *    project stay on a local branch in its own worktree.
 *  - SkimpCode commits their work from outside that sandbox, so it always names the git data itself: a `.git` an agent
 *    rewrote could otherwise point at a config that runs a program.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, dirname, join } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { binaries } from './agent-accounts.js';
import { checksAllowed, checkWork, findings } from './agent-checks.js';
import { adoptAgent, agentBinary, commitAll, loginsFor, runAgentCli, type AgentRunUsage, type Logins } from './background-agents.js';
import type { PlanUsage } from './codex-usage.js';
import { git } from './workspace-repo.js';
import { designContract } from './design-contract.js';
import { alike, mineIdeas, rankIdeas, redact, type Snippet } from './night-shift-ideas.js';
import { buildPrompt, inventPrompt, NOTES, pickPrompt, specPrompt, taskFile } from './night-shift-prompts.js';
export { resetTime } from '../shared/agent-fallback.js';
import { resetTime, usageLimit } from '../shared/agent-fallback.js';
import { claudeSettings, codexHookArgs, type GateHook, type RulesGate } from '../shared/agent-rules-gate.mjs';
import { wrapSpawnWithSandbox } from '../shared/command-sandbox.mjs';
import { agyProblem } from '../shared/lifecycle-hooks.mjs';
import { claudeProjectArgs } from './project-context.js';
import { stopTree } from '../shared/process-tree.mjs';
import {
  lastClock, nextClock, nightOutcome, normalizeNightSettings,
  type NightEvent, type NightIdea, type NightMiss, type NightPin, type NightProvider, type NightRun, type NightSettings, type NightTask, type NightTest, type NightView,
} from '../shared/night-shift.js';

const MINUTE = 60_000;
export const SAFE_GIT = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const RUN_MINUTES = 60;
const RETRY_MINUTES = 45;
const TEST_MINUTES = 5;
const TEST_PROMPT = 'Make one small file here, index.html: a calm page that says "Night Shift works" and shows the current time. No packages, no build step, nothing else. Stop as soon as the file is written.';
const SIGN_IN = 'could not sign in';
/** Runs one task may take before it is left as it is, and times a failed check may send it back. */
const MAX_RUNS = 6;
const MAX_ROUNDS = 2;
/** Every task can install its own packages, so a night without a task limit stops taking on work before the disk is full. */
const MIN_FREE_BYTES = 3 * 1024 ** 3;
const diskFree = (dir: string) => { const { bavail, bsize } = statfsSync(dir); return bavail * bsize; };

/* ---------------- one agent run ---------------- */

export interface NightAgentRequest {
  readonly provider: NightProvider;
  readonly dir: string;
  readonly prompt: string;
  /** Choosing the night's work needs no tools, and its input is text others may have written. */
  readonly readOnly?: boolean;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly onActivity?: (line: string) => void;
  readonly gate?: RulesGate;
  /** Whose work a question about it names. */
  readonly title?: string;
  /** Strip unused CLI plugins, apps, skills and dynamic prompt sections to stretch token budgets. */
  readonly lean?: boolean;
}
export interface NightAgentResult {
  readonly ok: boolean;
  readonly summary: string;
  readonly limited?: boolean;
  readonly resetsAt?: number | null;
  /** No login works until its owner signs in again, so trying more is pointless. */
  readonly signedOut?: boolean;
  /** It was still working when `timeoutMs` was up. */
  readonly timedOut?: boolean;
  readonly error?: string;
  readonly usage?: AgentRunUsage;
}

/** What of an agent's own folder would change later, unsandboxed sessions: never writable at night. */
export const AGENT_SETTINGS = ['settings.json', 'settings.local.json', 'CLAUDE.md', 'hooks', 'plugins', 'skills', 'agents', 'commands'];

/** The same for Antigravity: its settings, and what would give it more hands at night (MCP servers, plugins, its browser). */
export const AGY_CLOSED = ['settings.json', 'GEMINI.md', 'trustedFolders.json', 'extensions', 'skills', 'antigravity', 'antigravity-ide', 'antigravity-browser-profile',
  'config/config.json', 'config/hooks.json', 'config/mcp_config.json', 'config/plugins', 'config/sidecars', 'config/skills',
  'antigravity-cli/settings.json', 'antigravity-cli/mcp', 'antigravity-cli/plugin_data', 'antigravity-cli/plugin_bin'];

const NAME: Record<NightProvider, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Antigravity' };
export const nightBinary = (p: NightProvider): string | null => (p === 'antigravity' ? binaries['gemini-cli']() : agentBinary(p));
/** Choosing the night's work reads text others may have written, so it is only for agents whose tools can all be turned off. */
const canPick = (p: NightProvider) => p !== 'antigravity';

export function nightCommand(provider: NightProvider, bin: string, r: Pick<NightAgentRequest, 'dir' | 'prompt' | 'readOnly' | 'lean'>, configDir = join(os.homedir(), '.claude'), rules?: Pick<GateHook, 'command' | 'lockedPaths'>): { command: string; args: string[] } {
  const readOnlyPaths = rules?.lockedPaths ?? [];
  if (provider === 'codex') {
    const lean = r.lean ? ['--disable', 'plugins', '--disable', 'apps', '--disable', 'multi_agent', '--disable', 'multi_agent_v2', '-c', 'skills.include_instructions=false'] : [];
    // Codex brings its own sandbox. Its config is skipped because the user's MCP servers would run outside it.
    return {
      command: bin,
      args: ['exec', '--json', '--skip-git-repo-check', '--ignore-user-config', ...lean, '-C', r.dir, '-s', r.readOnly ? 'read-only' : 'workspace-write',
        ...(r.readOnly ? [] : ['-c', 'sandbox_workspace_write.network_access=true']),
        ...(rules ? codexHookArgs(bin, [{ matcher: '.*', command: rules.command, timeout: 660 }]) : []), r.prompt],
    };
  }
  if (provider === 'antigravity') {
    if (r.readOnly) throw new Error('Antigravity cannot run without tools.');
    const problem = agyProblem(r.dir);
    if (problem) throw new Error(problem);
    const home = join(os.homedir(), '.gemini');
    // --no-server matters: by default agy hands its work to a shared server, which would run outside this sandbox.
    // Its login is a file in its own folder, so the keychain stays shut and it has nothing to push or publish with.
    const wrapped = wrapSpawnWithSandbox(bin, ['-p', r.prompt, '--no-server', '--output-format', 'stream-json', '--dangerously-skip-permissions', '--disable-slash-commands'], {
      workspaceRoot: r.dir, cwd: r.dir, mode: 'workspace-write', allowNetwork: true, strict: true, allowPty: true,
      statePaths: [home], denyPaths: AGY_CLOSED.map((f) => join(home, f)), readOnlyPaths,
    });
    return { command: wrapped.command, args: wrapped.args };
  }
  const tools = r.readOnly
    ? ['--disallowedTools', 'AskUserQuestion', 'Bash', 'Edit', 'Write', 'NotebookEdit', 'WebFetch', 'WebSearch', 'Agent', 'Task']
    : ['--permission-mode', 'acceptEdits', '--allowedTools', 'Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite',
      '--disallowedTools', 'AskUserQuestion', 'Bash(git push:*)', 'Bash(gh:*)', 'Bash(npm publish:*)', 'Bash(pnpm publish:*)', 'Bash(yarn publish:*)', 'Bash(cargo publish:*)'];
  const leanClaude = r.lean
    ? ['--exclude-dynamic-system-prompt-sections', '--no-session-persistence',
      ...(existsSync(join(r.dir, '.claude/skills')) || existsSync(join(r.dir, '.claude/commands')) ? [] : ['--disable-slash-commands'])]
    : [];
  // strict: without an OS sandbox Claude Code would have a free shell all night, so it does not run at all.
  const wrapped = wrapSpawnWithSandbox(bin, ['-p', r.prompt, '--output-format', 'stream-json', '--verbose', ...leanClaude, ...tools, ...claudeProjectArgs(r.dir), '--strict-mcp-config',
    ...(rules ? ['--settings', JSON.stringify(claudeSettings(rules.command))] : [])], {
    workspaceRoot: r.dir, cwd: r.dir, mode: r.readOnly ? 'read-only' : 'workspace-write', allowNetwork: true, strict: true,
    statePaths: [configDir], denyPaths: AGENT_SETTINGS.map((f) => join(configDir, f)), readOnlyPaths,
    // On a Mac, Claude Code keeps its login in the login keychain; blocked from it, Claude falls back to a stale file
    // and cannot sign in. The owner chose this: items other than Claude's own still ask before they open.
    allowPaths: [join(os.homedir(), 'Library/Keychains')],
  });
  return { command: wrapped.command, args: wrapped.args };
}

/** Package managers cache in the home folder, which the sandbox keeps read-only. */
export const cacheEnv = () => {
  const dir = join(os.tmpdir(), 'skimpcode-night-cache');
  return { npm_config_cache: join(dir, 'npm'), YARN_CACHE_FOLDER: join(dir, 'yarn'), XDG_CACHE_HOME: dir, PIP_CACHE_DIR: join(dir, 'pip') };
};

export const SIGNED_OUT = /\bnot (?:signed|logged) in\b|failed to authenticate|failed to refresh oauth token|oauth (?:access )?token (?:revoked|expired|has expired)|log ?in again|re-authenticate|please run \/login|invalid api key/i;

/**
 * Claude Code writes a renewed login to the Keychain, which a night's sandbox lets it read but not change, so in there
 * a login stops working some hours after it was last used. One word asked outside the sandbox renews it. Safe to run
 * freely: a fixed question, no tools, and an empty folder no agent has written to.
 */
export async function renewClaude(bin: string, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<boolean> {
  const dir = mkdtempSync(join(os.tmpdir(), 'skimpcode-renew-'));
  try {
    await promisify(execFile)(bin, ['-p', 'Reply with the single word ready.', '--output-format', 'json', '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence'],
      { cwd: dir, env: { ...process.env, ...env }, timeout: MINUTE, signal });
    return true;
  } catch (e) {
    const { stdout = '', stderr = '' } = e as { stdout?: string; stderr?: string };
    return usageLimit(`${stdout}\n${stderr}`).limited; // out of usage, so the login itself is fine
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Runs the agent in its folder, moving to the user's next login when one is out of usage or signed out. */
export async function runNightAgent(r: NightAgentRequest, bin = nightBinary(r.provider), logins: Logins = loginsFor(r.provider)): Promise<NightAgentResult> {
  if (!bin) return { ok: false, summary: '', error: `${NAME[r.provider]} is not installed.` };
  const deadline = AbortSignal.timeout(r.timeoutMs);
  const signal = AbortSignal.any([r.signal, deadline]);
  let last: NightAgentResult = { ok: false, summary: '', error: 'No login to run it with.' };
  let outOfUsage: NightAgentResult | null = null;
  let resetsAt: number | null = null;
  const queue = [...logins.order()];
  const renewed = new Set<string>();
  while (queue.length && !signal.aborted) {
    const account = queue.shift()!;
    const env = logins.env(account);
    // Choosing the night's work has no tools, so there is nothing to check.
    const hook = r.readOnly ? undefined : await r.gate?.hook({ agent: r.provider, root: r.dir, title: r.title ?? 'Night Shift', ownCopy: true, alone: true, internet: true, mayAllow: true });
    let start: ReturnType<typeof nightCommand>;
    try {
      start = nightCommand(r.provider, bin, r, env.CLAUDE_CONFIG_DIR, hook);
    } catch (e) { hook?.release(); throw e; }
    let summary = '';
    let failed = '';
    let usage: AgentRunUsage | undefined;
    let child: ChildProcess | undefined;
    const stop = () => { if (child) void stopTree(child, 4_000); };
    signal.addEventListener('abort', stop, { once: true });
    const out = await runAgentCli({
      // A git that wants a password fails at once instead of waiting for someone all night.
      provider: r.provider, bin: start.command, args: start.args, dir: r.dir, env: { ...cacheEnv(), GIT_TERMINAL_PROMPT: '0', ...env },
      onSpawn: (c) => { child = c; },
      onEvent: (ev) => {
        if (ev.activity) r.onActivity?.(ev.activity);
        if (ev.summary) summary = ev.summary;
        if (ev.failed) failed = ev.failed;
        if (ev.usage) usage = usage
          ? { input: usage.input + ev.usage.input, cached: usage.cached + ev.usage.cached, output: usage.output + ev.usage.output, ...(usage.costUsd !== undefined || ev.usage.costUsd !== undefined ? { costUsd: (usage.costUsd ?? 0) + (ev.usage.costUsd ?? 0) } : {}) }
          : ev.usage;
      },
    });
    signal.removeEventListener('abort', stop);
    hook?.release();
    stop(); // a dev server the agent left running
    if (signal.aborted) return { ok: false, summary, error: r.signal.aborted ? 'Stopped.' : 'Ran out of time for this step.', timedOut: !r.signal.aborted, ...(usage ? { usage } : {}) };
    const why = failed || (out.code === 0 ? '' : out.spawnError?.message || out.stderr.trim().split('\n').pop() || `Exited with code ${out.code}.`);
    if (!why) { logins.good(account.id); return { ok: true, summary, ...(usage ? { usage } : {}) }; }
    const limited = usageLimit(`${failed}\n${out.stderr}`).limited;
    const signedOut = SIGNED_OUT.test(why);
    last = { ok: false, summary, error: why.slice(0, 500), limited, signedOut: !limited && signedOut, ...(usage ? { usage } : {}) };
    if (limited) {
      outOfUsage = last;
      logins.out(account.id);
      const at = resetTime(`${failed}\n${out.stderr}`, Date.now());
      if (at && (!resetsAt || at < resetsAt)) resetsAt = at;
    } else if (signedOut) {
      if (r.provider === 'claude' && !renewed.has(account.id)) {
        renewed.add(account.id);
        if (await renewClaude(bin, env, signal)) { queue.unshift(account); continue; }
      }
      // A login that cannot be renewed is as good as signed out: the next login takes over.
      logins.signedOut(account.id);
    } else break;
  }
  // One login that comes back later outweighs another that is signed out.
  return outOfUsage && (last.limited || last.signedOut) ? { ...outOfUsage, resetsAt } : last;
}

/* ---------------- the night ---------------- */

export interface NightShiftOptions {
  readonly stateDir: string;
  readonly gate?: RulesGate;
  /** Where each night's folder goes. */
  readonly outDir: string;
  readonly home?: string;
  /** Projects open in SkimpCode. */
  readonly projects: () => readonly string[];
  readonly plan: (p: NightProvider) => Promise<PlanUsage | null>;
  /** Housekeeping for the open project, when the owner turned it on; returns what it did. */
  readonly tidy?: () => Promise<string>;
  readonly keepAwake: () => () => void;
  readonly notify: (title: string, body: string) => void;
  readonly onChange: (view: NightView) => void;
  // Replaced in tests.
  readonly providers?: () => readonly NightProvider[];
  readonly runAgent?: (r: NightAgentRequest) => Promise<NightAgentResult>;
  readonly mine?: () => Promise<readonly Snippet[]>;
  readonly pollMs?: number;
  readonly freeBytes?: (dir: string) => number;
}

interface Stored { settings: NightSettings; pins: NightPin[]; skipped: string[]; done: string[]; run: NightRun | null; lastNightly?: string; /** When the nightly start was last switched on or moved. */ nightlySince?: string; missed?: NightMiss | null; tests: NightTest[] }

const settled = (t: NightTask) => t.status === 'done' || t.status === 'needs-you' || t.status === 'unfinished';
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5);
const slugOf = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'task';
/** A task's first sentence, cut at a word. */
const titleOf = (text: string) => {
  const first = text.split(/\n|(?<=\w)[.!?:](?:\s|$)/)[0]!.trim();
  return first.length <= 70 ? first : `${first.slice(0, 70).replace(/\s+\S*$/, '')}…`;
};

export function parsePicks(reply: string): { title: string; kind: string; candidate: string; why: string; brief: string }[] {
  const start = reply.indexOf('[');
  const end = reply.lastIndexOf(']');
  if (start < 0 || end < start) return [];
  try {
    return (JSON.parse(reply.slice(start, end + 1)) as Record<string, unknown>[])
      .filter((p) => p && typeof p.title === 'string' && p.title.trim() && typeof p.brief === 'string')
      .map((p) => ({ title: String(p.title).trim().slice(0, 80), kind: String(p.kind), candidate: String(p.candidate ?? ''), why: String(p.why ?? '').slice(0, 400), brief: String(p.brief).slice(0, 1500) }));
  } catch { return []; }
}

export class NightShift {
  private readonly file: string;
  private readonly state: Stored;
  private abort: AbortController | null = null;
  private finished: Promise<void> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private pending: ReturnType<typeof setTimeout> | null = null;
  private blocked = new Map<NightProvider, number>();
  private failures = new Map<NightProvider, number>();
  private ideas: NightIdea[] = [];
  /** What the settings panel was last shown. */
  private found: NightIdea[] = [];
  private picking: 'todo' | 'busy' | 'over' = 'over';
  private workers = 0;
  /** The last look for work added none. */
  private dry = false;
  private testing: AbortController | null = null;
  private readonly openedAt = Date.now();

  constructor(private readonly opts: NightShiftOptions) {
    this.file = join(opts.stateDir, 'night-shift.json');
    const saved = readSaved<Partial<Stored>>(this.file, 'Night Shift plans') ?? {};
    // Plans saved while SkimpCode could still work on the screen itself.
    for (const t of saved.run?.tasks ?? []) if ((t.status as string) === 'checking') t.status = 'unfinished';
    this.state = {
      settings: normalizeNightSettings(saved.settings), pins: (saved.pins ?? []).filter((p) => p.kind === 'build' || p.kind === 'fix'), skipped: saved.skipped ?? [], done: saved.done ?? [],
      run: saved.run ?? null, lastNightly: saved.lastNightly, nightlySince: saved.nightlySince, missed: saved.missed ?? null,
      tests: (saved.tests ?? []).filter((t) => t.status !== 'running'),
    };
    const run = this.state.run;
    if (run?.status === 'running') {
      // SkimpCode quit in the middle of the night. The folders and branches are all still there, so end it like a stop.
      this.log('SkimpCode quit, so the night ended early.');
      this.finished = this.finish(run, AbortSignal.abort(new Error('stop'))).catch(() => this.close(run, 'stopped')).then(() => this.changed());
    }
  }

  /* ----- what the settings panel uses ----- */

  view(): NightView {
    const { settings, pins, run, tests, missed } = this.state;
    return { settings, pins, run, providers: this.providers(), tests, missed: missed ?? null };
  }
  get running() { return this.abort !== null; }

  update(patch: unknown) {
    const before = this.state.settings;
    const now = this.state.settings = normalizeNightSettings(patch, before);
    // A start time that passed before it was asked for was not missed.
    if (now.nightly && (!before.nightly || now.startAt !== before.startAt)) this.state.nightlySince = new Date().toISOString();
    if (!now.nightly) this.state.missed = null;
    this.changed();
  }

  pin(raw: unknown) {
    const given = (raw && typeof raw === 'object' ? raw : {}) as Partial<NightPin> & { readonly idea?: unknown };
    const idea = this.found.find((i) => i.id === given.idea);
    const p = idea ? { text: idea.text, repo: idea.repo, kind: idea.repo ? 'fix' : 'build' } as const : given;
    const text = String(p.text ?? '').trim().slice(0, 4000);
    if (!text) throw new Error('Describe the task first.');
    const kind = p.kind === 'fix' ? p.kind : 'build';
    if (kind === 'fix' && !(p.repo && existsSync(join(p.repo, '.git')))) throw new Error('Open the project this changes first.');
    if (this.state.pins.length >= 20) throw new Error('Twenty tasks are waiting already.');
    this.state.pins.push({ id: randomBytes(4).toString('hex'), text, kind, ...(kind === 'fix' ? { repo: p.repo } : {}) });
    this.changed();
  }
  unpin(id: unknown) { this.state.pins = this.state.pins.filter((p) => p.id !== id); this.changed(); }
  skip(id: unknown) { if (typeof id === 'string') this.state.skipped = [...this.state.skipped, id].slice(-500); this.changed(); }

  async findIdeas(): Promise<NightIdea[]> {
    const mine = this.opts.mine ?? (() => mineIdeas({ home: this.opts.home ?? os.homedir(), roots: this.opts.projects(), notesDirs: this.state.settings.notesDirs }));
    return (this.found = rankIdeas(await mine(), { done: this.state.done, skipped: this.state.skipped }));
  }

  /** The page an agent made in its test. */
  testPage(provider: unknown): string {
    if (!this.state.tests.some((t) => t.provider === provider && t.status === 'passed')) throw new Error('That test left no page.');
    const page = join(this.opts.outDir, 'Test', String(provider), 'index.html');
    if (!lstatSync(page, { throwIfNoEntry: false })?.isFile()) throw new Error('That page is gone. Test again.');
    return page;
  }

  /** The folder of the last night (or its REPORT.md when `report` is requested), or of one of its tasks. */
  folder(arg?: unknown): string {
    const run = this.state.run;
    const opts = arg && typeof arg === 'object' ? (arg as { task?: unknown; report?: unknown }) : null;
    const wantReport = Boolean(opts?.report) || arg === 'report' || opts?.task === 'report';
    const taskId = wantReport ? undefined : (opts ? opts.task : arg);
    const dir = taskId ? run?.tasks.find((t) => t.id === taskId)?.dir : run?.dir;
    if (!dir || !existsSync(dir)) throw new Error('That folder is gone.');
    if (wantReport) {
      const report = join(dir, 'REPORT.md');
      if (existsSync(report)) return report;
    }
    return dir;
  }

  /** Starts the nightly run at its time. SkimpCode has to be open. */
  arm(everyMs = 30_000) { this.timer ??= setInterval(() => { try { this.tick(new Date()); } catch (e) { this.opts.notify('Night Shift did not start', (e as Error).message); } }, everyMs); }
  tick(now: Date): boolean {
    const { nightly, startAt } = this.state.settings;
    if (!nightly || this.testing) return false;
    const due = lastClock(startAt, now);
    // A night someone started by hand stands in for the one that was due during it.
    if (this.running) { this.state.lastNightly = day(due); return false; }
    if (this.state.lastNightly === day(due) || due.getTime() < Date.parse(this.state.nightlySince ?? '')) return false;
    // A few minutes of slack only: a Mac opened at 1am should not start a night under its user's hands.
    const late = now.getTime() - due.getTime() >= 11 * MINUTE;
    // Settings saved before starts were tracked: there is no telling whether this one was missed.
    const known = this.state.nightlySince !== undefined;
    this.state.nightlySince ??= now.toISOString();
    this.state.lastNightly = day(due);
    if (late) {
      if (known) this.miss(due, this.openedAt > due.getTime() ? `SkimpCode was closed at ${startAt}.` : `Your Mac was asleep at ${startAt}.`);
      return false;
    }
    try { this.start(now); } catch (e) { this.miss(due, (e as Error).message); return false; }
    return true;
  }
  private miss(due: Date, why: string) {
    this.state.missed = { at: due.toISOString(), why };
    this.changed();
    this.opts.notify('Night Shift did not start', why);
  }

  /**
   * Has every agent make one small page the way a night would: same command, sandbox and logins. An agent's own
   * "signed in" status can say yes while its runs fail, so only a finished page counts.
   */
  async test(): Promise<void> {
    if (this.abort) throw new Error('Night Shift is already running.');
    if (this.testing) throw new Error('The test is still running.');
    const providers = this.providers();
    if (!providers.length) throw new Error('Install Claude Code, Codex or Antigravity first.');
    const { signal } = this.testing = new AbortController();
    const set = (t: NightTest) => { this.state.tests = providers.flatMap((p) => (p === t.provider ? [t] : this.state.tests.filter((x) => x.provider === p))); this.changed(); };
    const one = async (provider: NightProvider) => {
      const began = Date.now();
      const tell = (status: NightTest['status'], text: string, signIn?: boolean) => set({ provider, status, at: new Date().toISOString(), text, ...(signIn ? { signIn } : {}) });
      tell('running', 'Making a small page…');
      try {
        const dir = join(this.opts.outDir, 'Test', provider);
        rmSync(dir, { recursive: true, force: true });
        mkdirSync(dir, { recursive: true });
        const r = await (this.opts.runAgent ?? runNightAgent)({ provider, dir, prompt: TEST_PROMPT, timeoutMs: TEST_MINUTES * MINUTE, signal, gate: this.opts.gate });
        if (r.limited) tell('failed', r.resetsAt ? `is out of usage until ${hhmm(r.resetsAt)}.` : 'is out of usage right now.');
        else if (r.signedOut) tell('failed', "can't sign in.", true);
        else if (!r.ok) tell('failed', `stopped: ${redact(r.error ?? 'no reason given.').slice(0, 300)}`);
        else if (!lstatSync(join(dir, 'index.html'), { throwIfNoEntry: false })?.isFile()) tell('failed', 'answered, but made no page.');
        else tell('passed', `made a page in ${Math.max(1, Math.round((Date.now() - began) / 1000))} seconds.`);
      } catch (e) { tell('failed', `stopped: ${redact((e as Error).message).slice(0, 300)}`); }
    };
    try { await Promise.all(providers.map(one)); } finally { this.testing = null; this.changed(); }
  }

  /** `spendAll` is for this night only: the saved settings keep their reserve and task limit. */
  start(now = new Date(), { spendAll = false } = {}): NightRun {
    if (this.abort) throw new Error('Night Shift is already running.');
    if (this.testing) throw new Error('The test is still running. Start when it is done.');
    const { settings, pins } = this.state;
    const providers = this.providers();
    if (!providers.length) throw new Error('Install Claude Code, Codex or Antigravity first.');
    if (!pins.length && !settings.findIdeas && !spendAll) throw new Error('Add a task, or let Night Shift find ideas.');
    mkdirSync(this.opts.outDir, { recursive: true });
    let dir = join(this.opts.outDir, day(now));
    for (let n = 2; existsSync(dir); n++) dir = join(this.opts.outDir, `${day(now)}-${n}`);
    mkdirSync(dir);
    const run: NightRun = { id: basename(dir), dir, startedAt: now.toISOString(), endsAt: nextClock(settings.wake, now).toISOString(), status: 'running', ...(spendAll ? { spendAll } : {}), tasks: [], events: [] };
    const taken = pins.slice(0, settings.maxTasks);
    run.tasks = taken.map((p) => ({
      id: p.id, title: titleOf(p.text), kind: p.kind, why: 'You asked for this.', brief: p.text, ...(p.repo ? { repo: p.repo } : {}),
      phase: 'spec', status: 'queued', runs: 0, rounds: 0, limitedBy: [], guesses: [], pin: p,
    }));
    this.state.pins = pins.slice(taken.length);
    this.state.run = run;
    this.state.missed = null;
    this.dry = false;
    this.picking = (settings.findIdeas || spendAll) && taken.length < settings.maxTasks && providers.some(canPick) ? 'todo' : 'over';
    this.blocked.clear();
    this.failures.clear();
    this.ideas = [];
    const abort = new AbortController();
    this.abort = abort;
    const wake = setTimeout(() => abort.abort(new Error('wake')), Date.parse(run.endsAt) - Date.now());
    const release = this.opts.keepAwake();
    this.log(`Night Shift started. It works until ${settings.wake}${spendAll ? ' and uses all the usage your plans have' : ''}.`);
    this.workers = providers.length;
    const broke = (who: NightEvent['agent']) => (e: unknown) => this.log(`stopped on an error: ${(e as Error).message}`, who);
    this.finished = Promise.all([
      ...providers.map((p) => this.worker(p, run, abort.signal).catch(broke(p)).finally(() => { this.workers--; })),
    ])
      .then(() => this.finish(run, abort.signal))
      .catch((e: unknown) => { this.close(run, 'stopped'); broke(undefined)(e); })
      .finally(() => { clearTimeout(wake); release(); this.abort = null; this.changed(); });
    return run;
  }

  /** Stops every agent; finished and half-finished work is kept and the report is still written. */
  async stop() { this.abort?.abort(new Error('stop')); await this.finished; }
  dispose() {
    if (this.timer) clearInterval(this.timer);
    if (this.pending) clearTimeout(this.pending);
    this.abort?.abort(new Error('stop'));
    this.testing?.abort(new Error('stop'));
    this.save();
  }
  /** Resolves when the running night has ended. */
  ended() { return this.finished; }

  /* ----- agents ----- */

  private providers() { return this.opts.providers?.() ?? (['claude', 'codex', 'antigravity'] as const).filter((p) => nightBinary(p)); }
  private isOut(p: NightProvider) { return (this.blocked.get(p) ?? 0) > Date.now(); }

  private async worker(me: NightProvider, run: NightRun, signal: AbortSignal) {
    const end = Date.parse(run.endsAt);
    let told = 0;
    while (!signal.aborted) {
      const until = this.blocked.get(me) ?? 0;
      if (until > Date.now()) {
        if (until !== told) this.log(until >= end ? 'is done for tonight: its usage comes back after your wake time.' : `is out of usage until ${hhmm(until)}.`, me);
        told = until;
        if (until >= end || this.nothingLeft(run)) return;
        await this.nap(signal);
        continue;
      }
      if (told) { this.log('is back.', me); told = 0; }
      if ((this.picking === 'todo' && canPick(me)) || this.nextFor(me, run)) {
        const low = await this.reserveHit(me, run);
        if (low !== null) { this.blocked.set(me, low); continue; }
      }

      const task = this.nextFor(me, run);
      if (task) await this.work(me, task, run, signal);
      else if (this.picking === 'todo' && canPick(me)) await this.pick(me, run, signal);
      else if (this.nothingLeft(run)) return;
      else await this.nap(signal);
      if ((this.failures.get(me) ?? 0) >= 3) { this.log(run.problems?.[me] === SIGN_IN ? 'cannot sign in, so it stops for tonight.' : 'failed three times in a row, so it stops for tonight.', me); return; }
    }
  }

  /** All of tonight's work is settled. A night told to use everything looks for more instead, until a look finds nothing. */
  private nothingLeft(run: NightRun): boolean {
    if (this.picking !== 'over' || !run.tasks.every(settled)) return false;
    if (!run.spendAll || this.dry) return true;
    if ((this.opts.freeBytes ?? diskFree)(run.dir) < MIN_FREE_BYTES) {
      this.dry = true;
      this.log('This Mac has less than 3 GB of free space, so it takes on nothing new.');
      return true;
    }
    if (!this.providers().some(canPick)) return true;
    this.ideas = [];
    this.picking = 'todo';
    return false;
  }

  /** When this agent's plan window is down to what the user wants kept: when that window resets. */
  private async reserveHit(p: NightProvider, run: NightRun): Promise<number | null> {
    const plan = await this.opts.plan(p).catch(() => null);
    const full = (plan?.limits ?? []).filter((l) => {
      const reset = l.resetsAt ? Date.parse(l.resetsAt) : Infinity;
      return reset > Date.now() && 100 - l.usedPercent <= (run.spendAll ? 0 : this.state.settings.reservePercent);
    });
    return full.length ? Math.max(...full.map((l) => (l.resetsAt ? Date.parse(l.resetsAt) : Infinity))) : null;
  }

  private nextFor(me: NightProvider, run: NightRun): NightTask | undefined {
    const others = this.providers().some((p) => p !== me && !this.isOut(p) && (this.failures.get(p) ?? 0) < 3);
    const open = run.tasks.filter((t) => t.status === 'queued' && !(others && t.limitedBy.includes(me)));
    return open.find((t) => t.lastAgent === me) ?? open.sort((a, b) => a.runs - b.runs)[0];
  }

  private async pick(me: NightProvider, run: NightRun, signal: AbortSignal) {
    this.picking = 'busy';
    const before = run.tasks.length;
    // Out of usage or failed: the other agent, or this one later, tries again.
    try { this.picking = (await this.choose(me, run, signal)) || signal.aborted ? 'over' : 'todo'; } catch (e) { this.picking = 'over'; throw e; }
    this.dry = run.tasks.length === before;
  }

  /** Puts the chosen ideas in tonight's list; false when the agent could not answer. */
  private async choose(me: NightProvider, run: NightRun, signal: AbortSignal): Promise<boolean> {
    if (!this.ideas.length) {
      this.ideas = await this.findIdeas().catch(() => []);
      run.ideas = Math.max(run.ideas ?? 0, this.ideas.length);
      this.log(this.ideas.length ? `Found ${this.ideas.length} ideas in your sessions and notes.` : 'Found no open ideas in your sessions and notes.');
    }
    if (!this.ideas.length && !run.spendAll) return true;
    const room = this.state.settings.maxTasks - run.tasks.filter((t) => !run.spendAll || !settled(t)).length;
    const dir = join(run.dir, '.picker');
    mkdirSync(dir, { recursive: true });
    this.log("is choosing tonight's work.", me);
    const taken = run.tasks.map((t) => t.title);
    const done = this.state.done.slice(-25);
    const ask = async (prompt: string, count: number) => {
      const r = await this.agent(me, { dir, prompt, readOnly: true, minutes: 15 }, run, signal);
      return { r, picks: r.ok ? parsePicks(r.summary).filter((p) => !run.tasks.some((t) => alike(t.title, p.title))).slice(0, count) : [] };
    };
    let { r, picks } = this.ideas.length ? await ask(pickPrompt(this.ideas, room, taken, done), room) : { r: { ok: true } as NightAgentResult, picks: [] };
    // A night told to use every token still has to leave something good: with nothing left to finish, it makes something new.
    if (r.ok && !picks.length && run.spendAll && !signal.aborted) {
      this.log('found nothing left to finish, so it is thinking of something new to make.', me);
      const projects = this.opts.projects().map((p) => basename(p)).slice(0, 12);
      ({ r, picks } = await ask(inventPrompt(projects, this.ideas, Math.min(room, 2), taken, done), Math.min(room, 2)));
    }
    for (const p of picks) {
      const idea = this.ideas.find((i) => i.id === p.candidate);
      // The project comes from where the idea was found, never from the reply.
      const fix = p.kind === 'fix' && idea?.repo;
      run.tasks.push({
        id: randomBytes(4).toString('hex'), title: p.title, kind: fix ? 'fix' : p.kind === 'research' ? 'research' : 'build', why: p.why, brief: p.brief, ...(fix ? { repo: idea!.repo } : {}),
        phase: 'spec', status: 'queued', runs: 0, rounds: 0, limitedBy: [], guesses: [],
      });
      this.log(`Picked: ${p.why || p.brief}`, undefined, p.title);
    }
    if (r.ok && !picks.length) this.log('Nothing looked worth doing without you.');
    return r.ok;
  }

  private async agent(me: NightProvider, r: { dir: string; prompt: string; readOnly?: boolean; minutes: number; onActivity?: (s: string) => void }, run: NightRun, signal: AbortSignal): Promise<NightAgentResult> {
    const timeoutMs = Math.max(1000, Math.min(r.minutes * MINUTE, Date.parse(run.endsAt) - Date.now()));
    const out = await (this.opts.runAgent ?? runNightAgent)({ provider: me, dir: r.dir, prompt: r.prompt, readOnly: r.readOnly, timeoutMs, signal, onActivity: r.onActivity, gate: this.opts.gate })
      .catch((e: unknown): NightAgentResult => ({ ok: false, summary: '', error: (e as Error).message }));
    if (!signal.aborted) {
      const problems = { ...run.problems };
      if (out.ok) delete problems[me];
      else problems[me] = out.limited ? 'ran out of usage' : out.signedOut ? SIGN_IN : `stopped: ${redact(out.error ?? 'no reason given').slice(0, 200).replace(/\.$/, '')}`;
      run.problems = problems;
    }
    if (out.limited) {
      const at = out.resetsAt && out.resetsAt > Date.now() ? out.resetsAt : Date.now() + RETRY_MINUTES * MINUTE;
      this.blocked.set(me, at);
    } else this.failures.set(me, out.ok ? 0 : out.signedOut ? 3 : (this.failures.get(me) ?? 0) + 1);
    return out;
  }

  private designRules(t: NightTask): string {
    if (t.kind === 'research') return '';
    try { return designContract({ request: `${t.title}. ${t.brief}`, root: t.dir!, stateDir: this.opts.stateDir })?.guidance ?? ''; } catch { return ''; }
  }

  private async work(me: NightProvider, t: NightTask, run: NightRun, signal: AbortSignal) {
    t.status = 'working';
    try { if (!t.dir) await this.prepare(t, run); } catch (e) {
      Object.assign(t, { status: 'needs-you', error: (e as Error).message });
      this.log(`Could not set up a folder: ${t.error}`, undefined, t.title);
      return;
    }
    const notes = join(t.dir!, NOTES);
    const took = t.lastAgent && t.lastAgent !== me;
    t.lastAgent = me;
    t.runs++;
    delete t.error;
    delete t.proof;
    this.log(`${took ? 'takes over and ' : ''}${t.phase === 'spec' ? 'writes the spec' : t.rounds ? 'fixes what was found' : 'builds'}.`, me, t.title);
    const prompt = t.phase === 'spec' ? specPrompt(t.kind as 'build' | 'fix' | 'research', Boolean(took || t.runs > 1)) : buildPrompt(t, this.designRules(t));
    const r = await this.agent(me, { dir: t.dir!, prompt, minutes: RUN_MINUTES, onActivity: (line) => { t.activity = line; this.changed(); } }, run, signal);
    delete t.activity;
    const realNotes = this.notesOf(t);
    // A repository inside the folder would bring its own config, which git reads (and may run) while adding files.
    await promisify(execFile)('find', [t.dir!, '-mindepth', '2', '-name', '.git', '-prune', '-exec', 'rm', '-rf', '{}', '+']).catch(() => undefined);
    let fencedViolation: readonly string[] = [];
    await commitAll(t.dir!, `Night Shift: ${t.title} (${t.phase}, ${NAME[me]})`, { flags: [...SAFE_GIT, '--git-dir', t.gitDir!, '--work-tree', t.dir!], skip: NOTES }).catch(() => undefined);
    if (r.summary) t.summary = r.summary.slice(0, 2000);
    if (r.limited) {
      t.error = `${NAME[me]} ran out of usage.`;
      t.limitedBy = [...new Set([...t.limitedBy, me])];
      this.log('hit its usage limit; the work so far is saved.', me, t.title);
      await this.writeHandoff(t, me, realNotes, r.summary);
    } else if (!r.ok && !signal.aborted) {
      t.error = r.error;
      this.log(`stopped: ${r.error}`, me, t.title);
      if (r.signedOut) t.runs--; // It never got to work, so the task keeps that try for another agent.
      else await this.writeHandoff(t, me, realNotes, r.summary, r.error);
    }

    if (fencedViolation.length > 0) {
      const msg = `File fence blocked and reverted unauthorized edit to protected path(s): ${fencedViolation.join(', ')}. Solve the task without editing fenced paths.`;
      if (!this.sendBack(t, msg)) Object.assign(t, { status: 'needs-you', error: msg });
    } else if (t.phase === 'spec' && existsSync(join(notes, 'SPEC.md'))) {
      t.phase = 'build';
      t.guesses = guessesIn(join(notes, 'QUESTIONS.md'));
      t.status = 'queued';
    } else if (t.phase === 'build' && existsSync(join(notes, 'DONE.md'))) {
      delete t.error;
      if (await this.broke(t, signal)) { /* An agent goes on with it, or it waits for the user. */ }
      else { t.status = 'done'; this.log('Finished.', undefined, t.title); }
    } else t.status = t.runs >= MAX_RUNS ? 'unfinished' : 'queued';
    this.changed();
  }

  /** Runs the project's own checks on a finished fix, if the user allowed them. True when it broke one, and then it is not done. */
  private async broke(t: NightTask, signal: AbortSignal): Promise<boolean> {
    if (t.kind !== 'fix' || !checksAllowed(this.opts.stateDir, t.repo!)) return false;
    const proof = await checkWork({
      root: t.repo!, base: t.base!, signal,
      show: (check) => { if (check?.verdict === 'running') t.activity = check.reason; else delete t.activity; this.changed(); },
    }, t.branch!);
    if (!proof) return false; // The night ended first.
    this.log(`The project's checks: ${proof.reason}`, undefined, t.title);
    if (proof.verdict === 'fail' && this.sendBack(t, findings(proof))) return true;
    t.proof = proof;
    if (proof.verdict !== 'fail') return false;
    Object.assign(t, { status: 'needs-you', error: proof.reason });
    return true;
  }

  private async prepare(t: NightTask, run: NightRun) {
    let dir = join(run.dir, slugOf(t.title));
    for (let n = 2; existsSync(dir); n++) dir = join(run.dir, `${slugOf(t.title)}-${n}`);
    const must = async (cwd: string, args: string[]) => {
      const r = await git(cwd, [...SAFE_GIT, ...args], 120_000);
      if (r.code !== 0) throw new Error(r.err.trim().split('\n').pop() || `git ${args[0]} failed.`);
      return r.out.trim();
    };
    if (t.kind === 'fix') {
      const base = await must(t.repo!, ['rev-parse', 'HEAD']);
      const branch = `skimpcode/night-${basename(run.dir)}-${basename(dir)}`;
      await must(t.repo!, ['worktree', 'add', '-q', '-b', branch, dir, base]);
      Object.assign(t, { base, branch, gitDir: await must(dir, ['rev-parse', '--absolute-git-dir']) });
    } else {
      mkdirSync(dir);
      t.gitDir = join(run.dir, '.git-data', basename(dir));
      mkdirSync(dirname(t.gitDir), { recursive: true });
      await must(dir, ['init', '-q', '--separate-git-dir', t.gitDir]);
    }
    t.dir = dir;
    mkdirSync(join(dir, NOTES), { recursive: true });
    const from = this.ideas.filter((i) => alike(i.text, `${t.title} ${t.brief}`) || alike(i.text, t.brief)).map((i) => i.text);
    writeFileSync(join(dir, NOTES, 'TASK.md'), taskFile(t, t.pin ? [] : from));
  }

  /** The task's notes folder, as a real folder: SkimpCode writes there too and must not follow a link an agent left. */
  private notesOf(t: NightTask): string {
    const dir = join(t.dir!, NOTES);
    if (lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return dir;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    return dir;
  }

  /** Records a structured handoff summary when an agent hits a usage cap or stops mid-task so the next provider continues seamlessly. */
  private async writeHandoff(t: NightTask, who: NightProvider, notesDir: string, summary?: string, error?: string) {
    if (!t.dir || !t.gitDir) return;
    const flags = [...SAFE_GIT, '--git-dir', t.gitDir, '--work-tree', t.dir];
    const diffArgs = t.base ? ['diff', '--name-only', t.base, 'HEAD'] : ['ls-files'];
    const filesOut = (await git(t.dir, [...flags, ...diffArgs], 15_000).catch(() => ({ out: '' }))).out;
    const changed = filesOut.split('\n').map((f) => f.trim()).filter((f) => f && !f.startsWith(`${NOTES}/`)).slice(0, 40);
    const lines = [
      `# Handoff from ${NAME[who]}`,
      '',
      `${NAME[who]} ${error ? `stopped (${redact(error).slice(0, 200)})` : 'hit its usage limit'} during the \`${t.phase}\` phase.`,
      'All partial file changes in this folder were saved. Inspect the current files and continue from where that work stopped — do not start over.',
      ...(summary?.trim() ? ['', '## Latest summary from previous agent', '', redact(summary.trim()).slice(0, 1500)] : []),
      ...(changed.length ? ['', '## Files already changed or created', '', ...changed.map((f) => `- ${f}`)] : []),
    ];
    try {
      writeFileSync(join(notesDir, 'HANDOFF.md'), `${lines.join('\n')}\n`);
    } catch { /* non-fatal */ }
  }

  /* ----- the morning ----- */

  /** Gives finished work back to an agent, with what was found. False when it had its tries. */
  private sendBack(t: NightTask, found: string): boolean {
    if (t.rounds >= MAX_ROUNDS || t.runs >= MAX_RUNS) return false;
    t.rounds++;
    const notes = this.notesOf(t);
    for (const f of ['DONE.md', 'CHECK.md']) rmSync(join(notes, f), { recursive: true, force: true });
    writeFileSync(join(notes, 'CHECK.md'), `# What was found (try ${t.rounds})\n\n${found}\n`);
    t.phase = 'build';
    t.status = 'queued';
    return true;
  }

  private close(run: NightRun, status: 'finished' | 'stopped') {
    for (const t of run.tasks) {
      delete t.activity;
      if (settled(t)) continue;
      t.status = 'unfinished';
    }
    run.status = status;
    run.endedAt = new Date().toISOString();
  }

  private async finish(run: NightRun, signal: AbortSignal) {
    const stopped = signal.aborted && (signal.reason as Error)?.message === 'stop';
    if (stopped) {
      // Tasks nobody got to go back in the queue.
      const back = run.tasks.filter((t) => t.pin && t.runs === 0 && !settled(t));
      this.state.pins = [...back.map((t) => t.pin!), ...this.state.pins];
      run.tasks = run.tasks.filter((t) => !back.includes(t));
    }
    this.close(run, stopped ? 'stopped' : 'finished');
    for (const t of run.tasks) {
      if (t.dir && t.gitDir) {
        rmSync(join(t.dir, '.git'), { recursive: true, force: true });
        writeFileSync(join(t.dir, '.git'), `gitdir: ${t.gitDir}\n`);
      }
      if (t.kind !== 'fix' || !t.dir || !t.branch || !t.base) continue;
      t.files = (await git(t.repo!, ['diff', '--name-only', t.base, t.branch])).out.split('\n').filter(Boolean).length;
      if (!t.files) continue;
      adoptAgent(this.opts.stateDir, {
        id: t.id, root: t.repo!, dir: t.dir, branch: t.branch, base: t.base, prompt: `${t.title}\n\n${t.brief}`, provider: t.lastAgent ?? 'claude',
        startedAt: run.startedAt, endedAt: run.endedAt, status: t.status === 'done' ? 'done' : 'stopped', summary: t.summary, activity: [], files: t.files, check: t.proof,
      });
    }
    this.state.done = [...this.state.done, ...run.tasks.filter((t) => t.status === 'done').map((t) => t.title)].slice(-100);
    writeFileSync(join(run.dir, 'REPORT.md'), nightReport(run));
    const line = nightOutcome(run);
    if (this.state.settings.tidy && !stopped && this.opts.tidy) this.log(await this.opts.tidy().catch((e: unknown) => `Housekeeping stopped: ${(e as Error).message}`));
    this.log(`Night Shift ended: ${line}`);
    this.opts.notify('Night Shift finished', line);
  }

  /* ----- plumbing ----- */

  private nap(signal: AbortSignal) { return delay(this.opts.pollMs ?? 3000, undefined, { signal }).catch(() => undefined); }
  private log(text: string, agent?: NightEvent['agent'], task?: string) {
    const run = this.state.run;
    if (!run) return;
    run.events = [...run.events, { at: new Date().toISOString(), text: redact(text).slice(0, 500), ...(agent ? { agent } : {}), ...(task ? { task } : {}) }].slice(-200);
    this.changed();
  }
  private save() {
    writeSaved(this.file, this.state, { indent: 0 });
  }
  private changed() {
    this.pending ??= setTimeout(() => { this.pending = null; this.save(); this.opts.onChange(this.view()); }, 200);
  }
}

/** Decisions the spec made that nothing in the notes backed. */
export function guessesIn(file: string): string[] {
  try {
    return [...readFileSync(file, 'utf8').matchAll(/^\W*Source:\W*guess\b[\s.:;,—–-]*(.*)$/gim)].map((m) => m[1]!.trim().slice(0, 300)).filter(Boolean).slice(0, 12);
  } catch { return []; }
}

const HEADINGS: readonly (readonly [NightTask['status'], string])[] = [['needs-you', 'Needs you'], ['done', 'Done'], ['unfinished', 'Unfinished']];

export function nightReport(run: NightRun): string {
  const out = [`# Night Shift, ${run.id}`, '', `${hhmm(Date.parse(run.startedAt))} to ${hhmm(Date.parse(run.endedAt ?? run.endsAt))}`];
  out.push('', nightOutcome(run));
  for (const [status, heading] of HEADINGS) {
    const tasks = run.tasks.filter((t) => t.status === status);
    if (tasks.length) out.push('', `## ${heading}`);
    for (const t of tasks) {
      out.push('', `### ${t.title}`, '', `Why: ${t.why}`);
      if (t.summary) out.push('', t.summary);
      if (t.proof) out.push('', `The project's checks: ${t.proof.reason}`);
      if (t.error) out.push('', `Stopped on: ${t.error}`);
      if (t.guesses.length) out.push('', 'Guesses to confirm:', ...t.guesses.map((g) => `- ${g}`));
      if (t.branch) out.push('', `Branch \`${t.branch}\` in ${t.repo}. Review it under Background agents in that project.`);
      if (t.dir) out.push('', `Folder: ${t.dir}`);
    }
  }
  return `${out.join('\n')}\n`;
}
