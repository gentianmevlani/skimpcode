/**
 * Background agents: Claude Code or Codex working on a task by itself while the user keeps working.
 * Each agent gets its own git worktree (<stateDir>/agents/<id>) on a new branch from HEAD, so it never
 * touches the user's checkout. When it ends, its changes are committed on that branch; the user then
 * applies them to the checkout (uncommitted, staged), opens a pull request from the branch, or discards it.
 */
import type { ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { git } from './workspace-repo.js';
import { ghBinary, prStatus, run } from './pr-flow.js';
import { accountEnv, accountOrder, markGood, markOut, markSignedOut, type AgentAccount } from './agent-logins.js';
import { usageLimit } from '../shared/agent-fallback.js';
import { designContract, readDesignMemory } from './design-contract.js';
import { designCritic } from './design-critic.js';
import { changesSince, settleDesign } from './design-loop.js';
import { isUiFile } from './design-starter/scripts/design-lint.mjs';
import { checksAllowed, checkWork, settleChecks, type AgentCheck } from './agent-checks.js';
import { snapshotTree } from '../packages/workspace-host/src/scope-guard.mjs';
import { claudeProjectArgs } from './project-context.js';
import { claudeSettings, codexHookArgs, type RulesGate } from '../shared/agent-rules-gate.mjs';
import { wrapSpawnWithSandbox, type SandboxMode } from '../shared/command-sandbox.mjs';
import { spawnTree, stopTree } from '../shared/process-tree.mjs';

export type AgentProvider = 'claude' | 'codex';
/**
 * Antigravity works in Night Shift only, always inside the OS sandbox (electron/night-shift.ts).
 * `skimmer` is Agent SKIM1.0, for failed CI runs only (`fixRun`).
 */
export type AgentRunner = AgentProvider | 'antigravity' | 'skimmer';
export type AgentStatus = 'running' | 'stopping' | 'done' | 'failed' | 'stopped';
export interface BackgroundAgent {
  readonly id: string;
  readonly root: string;
  readonly dir: string;
  readonly branch: string;
  readonly base: string;
  readonly prompt: string;
  readonly provider: AgentRunner;
  readonly startedAt: string;
  status: AgentStatus;
  endedAt?: string;
  summary?: string;
  error?: string;
  /** Recent tool calls and messages, newest last. */
  activity: string[];
  files?: number;
  /** What the project's own checks say about the work. */
  check?: AgentCheck;
  /** The failed run on GitHub it is there to fix, by its number. */
  readonly fixes?: number;
}

/** One turn of Agent SKIM1.0 with nobody there to ask (electron/skim-alone.ts). Resolves with its reply. */
export type SkimTurn = (turn: {
  readonly dir: string; readonly prompt: string; readonly title: string; readonly signal: AbortSignal;
  /** The same for all turns of one agent, which remembers the earlier ones. */
  readonly conversationId: string;
  readonly onStep: (line: string) => void;
}) => Promise<string>;

// ponytail: fixed cap; each agent is a full CLI process plus its tool runs.
const MAX_RUNNING = 4;
const ACTIVITY = 40;

const BINS: Record<AgentProvider, readonly string[]> = {
  claude: [process.env.ISLX_CLAUDE_BIN || '', join(os.homedir(), '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'],
  codex: [process.env.ISLX_CODEX_BIN || '', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex', '/opt/homebrew/bin/codex', '/usr/local/bin/codex'],
};
export const agentBinary = (p: AgentProvider): string | null => BINS[p].find((c) => c && existsSync(c)) ?? null;

const brief = (branch: string, task: string) => [
  `You are a background agent working alone in a separate git worktree on branch ${branch}.`,
  'No one can answer questions while you work: make reasonable choices and finish the task.',
  'Do not commit, push or switch branches; your changes are committed for you when you finish.',
  'End with a short summary of what you changed and anything left to do.',
  '',
  'Task:',
  task,
].join('\n');

/** `rules`: the check before every step (shared/agent-rules-gate.mjs), and the CLI that will run it. */
export function agentArgs(provider: AgentProvider, dir: string, text: string, rules?: { readonly command: string; readonly bin: string }): string[] {
  return provider === 'claude'
    ? ['-p', text, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits',
      '--disallowedTools', 'AskUserQuestion', ...claudeProjectArgs(dir), '--strict-mcp-config',
      ...(rules ? ['--settings', JSON.stringify(claudeSettings(rules.command))] : [])]
    // Codex's workspace-write sandbox lets it run commands, writing only inside the worktree.
    // The user's config is skipped with the check on: it could bring hooks of its own, which the switch would trust.
    : ['exec', '--json', '--skip-git-repo-check', ...(rules ? ['--ignore-user-config'] : []), '-C', dir, '-s', 'workspace-write',
      ...(rules ? codexHookArgs(rules.bin, [{ matcher: '.*', command: rules.command, timeout: 660 }]) : []), text];
}

export interface AgentRunUsage {
  readonly input: number;
  readonly cached: number;
  readonly output: number;
  readonly costUsd?: number;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** What one line of the CLI's JSON stream adds: a line of activity, the final summary, a failure, or token usage. */
export function parseEvent(line: string, provider: AgentRunner): { activity?: string; summary?: string; failed?: string; usage?: AgentRunUsage } {
  let ev: any;
  try { ev = JSON.parse(line); } catch { return {}; }
  if (provider === 'antigravity') {
    const step = ev.step_update;
    if (ev.event === 'step_update' && step?.step_type === 'tool' && step.state === 'ACTIVE') {
      const p = step.tool_info?.parameters ?? {};
      return { activity: `${step.tool_name ?? 'tool'} ${p.CommandLine ?? p.Path ?? p.Url ?? p.Query ?? ''}`.trim().slice(0, 200) };
    }
    if (ev.event !== 'result') return {};
    const u = ev.result?.usage;
    const usage: AgentRunUsage | undefined = u && typeof u === 'object'
      ? { input: num(u.input_tokens), cached: num(u.cached_tokens ?? u.cache_read_input_tokens), output: num(u.output_tokens) }
      : undefined;
    const said = String(ev.result?.response ?? '').trim();
    return ev.result?.status === 'SUCCESS'
      ? { summary: said, ...(usage ? { usage } : {}) }
      : { failed: String(ev.result?.error?.message ?? ev.result?.error ?? '') || said || 'The agent stopped with an error.', ...(usage ? { usage } : {}) };
  }
  if (provider === 'claude') {
    if (ev.type === 'assistant') {
      const parts = (ev.message?.content ?? []) as any[];
      const tool = parts.find((p) => p.type === 'tool_use');
      if (tool) {
        const i = tool.input ?? {};
        return { activity: `${tool.name} ${i.file_path ?? i.command ?? i.pattern ?? i.path ?? ''}`.trim().slice(0, 200) };
      }
      const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join(' ').trim();
      return text ? { activity: text.slice(0, 200) } : {};
    }
    if (ev.type === 'result') {
      const u = ev.usage;
      const costUsd = typeof ev.total_cost_usd === 'number' && Number.isFinite(ev.total_cost_usd) && ev.total_cost_usd >= 0 ? ev.total_cost_usd : undefined;
      const usage: AgentRunUsage | undefined = u && typeof u === 'object'
        ? { input: num(u.input_tokens), cached: num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens), output: num(u.output_tokens), ...(costUsd !== undefined ? { costUsd } : {}) }
        : undefined;
      return ev.is_error
        ? { failed: String(ev.result || 'The agent stopped with an error.'), ...(usage ? { usage } : {}) }
        : { summary: String(ev.result ?? ''), ...(usage ? { usage } : {}) };
    }
    return {};
  }
  if (ev.type === 'turn.completed' && ev.usage && typeof ev.usage === 'object') {
    const cached = num(ev.usage.cached_input_tokens);
    const rawIn = num(ev.usage.input_tokens);
    return { usage: { input: Math.max(0, rawIn - cached), cached, output: num(ev.usage.output_tokens) } };
  }
  if (ev.type === 'item.completed') {
    const it = ev.item ?? {};
    if (it.type === 'agent_message') return { activity: String(it.text ?? '').slice(0, 200), summary: String(it.text ?? '') };
    if (it.type === 'command_execution') return { activity: `$ ${String(it.command ?? '').slice(0, 200)}` };
    if (it.type === 'file_change') return { activity: `Edit ${(it.changes ?? []).map((c: any) => c.path).join(', ')}`.slice(0, 200) };
    return {};
  }
  if (ev.type === 'turn.failed' || ev.type === 'error') return { failed: String(ev.error?.message ?? ev.message ?? 'The agent stopped with an error.') };
  return {};
}

/** Its process is still there: working, or asked to stop and not gone yet. */
const busy = (a: BackgroundAgent) => a.status === 'running' || a.status === 'stopping';

const memo = new Map<string, BackgroundAgent[]>();
const children = new Map<string, ChildProcess>();
/** Stops what runs after an agent's own process: the design check, the project's checks, and their repairs. */
const checks = new Map<string, AbortController>();
/** Each agent's whole run, which ends once its work is committed, or a check of finished work. */
const runs = new Map<string, Promise<void>>();
/** Why an agent that was working at a quit stopped. */
const QUIT = 'SkimpCode quit while this agent was working.';
const storeFile = (stateDir: string) => join(stateDir, 'background-agents.json');

function load(stateDir: string): BackgroundAgent[] {
  let list = memo.get(stateDir);
  if (list) return list;
  try { list = JSON.parse(readFileSync(storeFile(stateDir), 'utf8')) as BackgroundAgent[]; } catch { list = []; }
  // A run that was going when the app quit has no process any more.
  for (const a of list) {
    if (busy(a)) Object.assign(a, { status: 'stopped', error: QUIT });
    if (a.check?.verdict === 'running') delete a.check;
  }
  memo.set(stateDir, list);
  return list;
}
const save = (stateDir: string) => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(storeFile(stateDir), JSON.stringify(load(stateDir), null, 1), { mode: 0o600 });
};
const find = (stateDir: string, id: unknown) => {
  const a = load(stateDir).find((x) => x.id === id);
  if (!a) throw new Error('No such background agent.');
  return a;
};

export const workingAgents = (stateDir: string) => load(stateDir).filter(busy).length;
export const listAgents = (stateDir: string, root: string) => load(stateDir).filter((a) => a.root === root);

async function must(cwd: string, args: string[]) {
  const r = await git(cwd, args, 120_000);
  if (r.code !== 0) throw new Error(r.err.trim().split('\n').pop() || `git ${args[0]} failed.`);
  return r.out;
}

/**
 * Commits whatever an agent left in its folder, under the user's git identity or SkimpCode's if none is set.
 * `flags` go before every git command, `skip` is a path to leave out.
 */
export async function commitAll(dir: string, message: string, { flags = [], skip }: { readonly flags?: readonly string[]; readonly skip?: string } = {}) {
  await git(dir, [...flags, 'add', '-A', '--', '.', ...(skip ? [`:(exclude)${skip}`] : [])]);
  if ((await git(dir, [...flags, 'diff', '--cached', '--quiet'])).code === 0) return;
  const msg = ['commit', '-q', '--no-verify', '-m', message];
  if ((await git(dir, [...flags, ...msg])).code !== 0) await git(dir, [...flags, '-c', 'user.name=SkimpCode', '-c', 'user.email=agent@skimpcode.local', ...msg]);
}

/** Lists work finished elsewhere (Night Shift) here too, so it can be applied, opened as a pull request or discarded. */
export function adoptAgent(stateDir: string, a: BackgroundAgent) {
  const list = load(stateDir);
  if (list.some((x) => x.id === a.id)) return;
  list.unshift(a);
  save(stateDir);
}

/** Takes adopted work off the list while it goes on elsewhere. Its folder and branch stay. */
export function forgetAgent(stateDir: string, id: string) {
  const list = load(stateDir);
  const at = list.findIndex((a) => a.id === id && !busy(a) && !runs.has(a.id));
  if (at < 0) return;
  list.splice(at, 1);
  save(stateDir);
}

/** One run of an agent CLI; resolves with its exit code, or the error that kept it from starting. */
export function runAgentCli(r: {
  readonly provider: AgentRunner; readonly bin: string; readonly args: readonly string[]; readonly dir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly onSpawn?: (child: ChildProcess) => void;
  readonly onEvent: (ev: ReturnType<typeof parseEvent>) => void;
}): Promise<{ code: number | null; stderr: string; spawnError?: Error }> {
  return new Promise((done) => {
    const child = spawnTree(r.bin, r.args, { cwd: r.dir, env: { ...process.env, NO_COLOR: '1', ...r.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    r.onSpawn?.(child);
    let buf = '';
    let stderr = '';
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString();
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
        r.onEvent(parseEvent(buf.slice(0, i), r.provider));
        buf = buf.slice(i + 1);
      }
    });
    child.stderr!.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2000); });
    let ended = false;
    const end = (code: number | null, spawnError?: Error) => { if (!ended) { ended = true; done({ code, stderr, spawnError }); } };
    child.on('error', (e) => end(null, e));
    child.on('close', (code) => end(code));
  });
}

/** Which logins to try, in order, and how to record the outcome (electron/agent-logins.ts). */
export interface Logins {
  readonly order: () => readonly AgentAccount[];
  readonly env: (account: AgentAccount) => Record<string, string>;
  readonly out: (id: string) => void;
  readonly signedOut: (id: string) => void;
  readonly good: (id: string) => void;
}
export const loginsFor = (provider: AgentRunner): Logins => {
  const agent = provider === 'claude' ? 'claude-code' : provider === 'antigravity' ? 'gemini-cli' : 'codex';
  return {
    order: () => accountOrder(agent),
    env: (account) => accountEnv(agent, account),
    out: (id) => markOut(agent, id),
    signedOut: (id) => markSignedOut(agent, id),
    good: (id) => markGood(agent, id),
  };
};

export async function startAgent(
  stateDir: string, root: string, prompt: unknown, provider: AgentProvider | 'skimmer',
  onChange: (a: BackgroundAgent) => void, bin = provider === 'skimmer' ? null : agentBinary(provider), logins = loginsFor(provider),
  opts?: {
    readonly sandboxMode?: SandboxMode; readonly allowNetwork?: boolean; readonly strictSandbox?: boolean; readonly gate?: RulesGate;
    /** From `fixRun`: who works, from which commit, on what if that is more than `prompt` says, and for which run. */
    readonly skim?: SkimTurn; readonly base?: string; readonly work?: string; readonly fixes?: number;
  },
): Promise<BackgroundAgent> {
  const task = String(prompt ?? '').trim().slice(0, 20_000);
  if (!task) throw new Error('Describe the task first.');
  if (!bin && !opts?.skim) throw new Error(provider === 'claude' ? 'Install Claude Code to run background agents.' : 'Install Codex to run background agents.');
  const list = load(stateDir);
  if (list.filter(busy).length >= MAX_RUNNING) throw new Error(`${MAX_RUNNING} agents are already working. Wait for one to finish or stop one.`);
  const head = await git(root, ['rev-parse', opts?.base ?? 'HEAD']);
  if (head.code !== 0) throw new Error('Make a first commit before starting a background agent.');
  const id = randomBytes(4).toString('hex');
  const branch = `skimpcode/agent-${id}`;
  const dir = join(stateDir, 'agents', id);
  mkdirSync(join(stateDir, 'agents'), { recursive: true });
  await must(root, ['worktree', 'add', '-q', '-b', branch, dir, head.out.trim()]);

  const a: BackgroundAgent = { id, root, dir, branch, base: head.out.trim(), prompt: task, provider, startedAt: new Date().toISOString(), status: 'running', activity: [], ...(opts?.fixes ? { fixes: opts.fixes } : {}) };
  list.unshift(a);
  save(stateDir);
  const work = opts?.work ?? task;

  const note = (line: string) => { a.activity.push(line); if (a.activity.length > ACTIVITY) a.activity.shift(); };
  /** One run of the CLI under one login. */
  const worktreeGitDir = join(root, '.git', 'worktrees', id);
  const sandboxMode: SandboxMode = opts?.sandboxMode ?? 'workspace-write';
  const attempt = async (env: Record<string, string>, work: string, checking?: AbortSignal): Promise<Awaited<ReturnType<typeof runAgentCli>>> => {
    if (opts?.skim) {
      const stop = new AbortController();
      if (!checking) checks.set(id, stop);
      try {
        const said = await opts.skim({
          dir, prompt: brief(branch, work), title: task.split('\n')[0]!, signal: checking ?? stop.signal, conversationId: `background-${id}`,
          onStep: (line) => { note(line.slice(0, 200)); onChange(a); },
        });
        a.summary = said.slice(0, 4000);
        return { code: 0, stderr: '' };
      } catch (e) {
        a.error = (e as Error).message.slice(0, 1000);
        return { code: 1, stderr: '' };
      } finally { if (!checking) checks.delete(id); }
    }
    if (!bin || provider === 'skimmer') throw new Error('There is no agent to run.');
    const ruled = { agent: provider, root: dir, project: root, title: task.split('\n')[0]!.slice(0, 80), ownCopy: true, mayAllow: false };
    const hook = await opts?.gate?.hook(ruled);
    try {
      const rawArgs = agentArgs(provider, dir, brief(branch, work), hook && { command: hook.command, bin });
      let fenceReadOnly: string[] = [];
      const readOnlyPaths = [...(hook?.lockedPaths ?? []), ...fenceReadOnly];
      // Codex already isolates writes via `-s workspace-write`; wrap Claude Code in the OS sandbox
      // when enabled so background runs cannot read ~/.ssh, ~/.aws, Keychains, or write outside the worktree.
      const shouldWrap = provider === 'claude' && sandboxMode !== 'off';
      const wrapped = shouldWrap
        ? wrapSpawnWithSandbox(bin, rawArgs, {
            workspaceRoot: dir,
            cwd: dir,
            mode: sandboxMode,
            allowNetwork: opts?.allowNetwork ?? true,
            strict: opts?.strictSandbox ?? false,
            extraWritePaths: [join(os.homedir(), '.claude'), worktreeGitDir, stateDir],
            ...(readOnlyPaths.length ? { readOnlyPaths } : {}),
          })
        : { command: bin, args: rawArgs, sandboxed: false };
      ruled.mayAllow = wrapped.sandboxed; // an Allow becomes Claude Code's yes only where the sandbox really is
      const r = await runAgentCli({
        provider, bin: wrapped.command, args: wrapped.args, dir, env,
        onSpawn: (child) => children.set(id, child),
        onEvent: (ev) => {
          if (ev.activity) note(ev.activity);
          if (ev.summary) a.summary = ev.summary.slice(0, 4000);
          if (ev.failed) a.error = ev.failed.slice(0, 1000);
          if (ev.activity || ev.summary || ev.failed) onChange(a);
        },
      });
      children.delete(id);
      return r;
    } finally { hook?.release(); }
  };

  /** Lets the agent fix what a check found. The summary stays about the task, and a repair that failed leaves the finished work as it was. */
  const repair = async (env: Record<string, string>, packet: string, stop: AbortSignal) => {
    const summary = a.summary;
    const r = await attempt(env, packet, stop);
    const why = a.error ?? r.spawnError?.message ?? (r.code === 0 ? '' : r.stderr.trim().split('\n').pop() || `Exited with code ${r.code}.`);
    a.summary = summary;
    a.error = undefined;
    stop.throwIfAborted();
    if (why) throw new Error(why);
  };

  /** The same design check a conversation gets (electron/design-loop.ts), before the work is committed. */
  const checkDesign = async (env: Record<string, string>) => {
    if (opts?.fixes || !readDesignMemory(stateDir).enabled) return;
    const stop = new AbortController();
    checks.set(id, stop);
    try {
      const had = (await git(dir, ['ls-tree', '-r', '--name-only', '-z', a.base])).out.split('\0').some((p) => isUiFile(p));
      const result = await settleDesign({
        root: dir, stateDir, request: task, signal: stop.signal, hadPages: had,
        changes: () => changesSince(dir, { tree: a.base }),
        onStep: (step) => { if (step.done) { note(`${step.name}: ${step.summary ?? ''}`); onChange(a); } },
        critic: () => designCritic(provider === 'claude' ? 'claude-code' : provider, stateDir, { ...process.env, ...env }),
        repair: (packet) => repair(env, packet, stop.signal),
      });
      if (result?.note) a.summary = [a.summary, result.note].filter(Boolean).join('\n\n').slice(0, 6000);
    } catch (e) {
      if (!stop.signal.aborted) console.warn(`[design-check] ${(e as Error).message}`);
    } finally { checks.delete(id); }
  };

  /** The project's own checks, if the user allowed them. */
  const checkProject = async (env: Record<string, string>) => {
    if (!checksAllowed(stateDir, root)) return;
    const stop = new AbortController();
    checks.set(id, stop);
    const show = (check?: AgentCheck) => { a.check = check; onChange(a); };
    await settleChecks({
      root, base: a.base, task: work, signal: stop.signal, note, show, fixes: Boolean(opts?.fixes),
      snapshot: async () => {
        const tree = await snapshotTree(dir);
        if (!tree) throw new Error('Git cannot read what the agent made.');
        return tree;
      },
      repair: (packet) => repair(env, packet, stop.signal),
    })
      .catch((e: Error) => show({ verdict: 'blocked', reason: e.message, checks: [] }))
      .finally(() => checks.delete(id));
  };

  runs.set(id, (async () => {
    const accounts = logins.order();
    let guidance = '';
    try { if (!opts?.fixes) guidance = designContract({ request: task, root, stateDir })?.guidance ?? ''; } catch { /* the task runs without it */ }
    let used: Record<string, string> = {};
    let code: number | null = null;
    let stderr = '';
    for (const [i, account] of accounts.entries()) {
      if (i > 0) { note(`${accounts[i - 1]!.label} is out of usage; trying ${account.label}.`); onChange(a); }
      a.error = undefined;
      used = logins.env(account);
      const r = await attempt(used, work + guidance).catch((e: Error) => ({ code: null, stderr: '', spawnError: e }));
      code = r.code;
      stderr = r.stderr;
      if (r.spawnError) a.error = r.spawnError.message;
      const why = a.error ?? stderr;
      const limited = usageLimit(why).limited;
      const signedOut = /\bnot (signed|logged) in\b/i.test(why);
      if (!limited && !signedOut) { if (code === 0 && !a.error) logins.good(account.id); break; }
      if (limited) logins.out(account.id); else logins.signedOut(account.id);
      // Another login gets the task only while this one left the worktree untouched.
      const untouched = (await git(dir, ['status', '--porcelain'])).out.trim() === '';
      if (a.status !== 'running' || !untouched) break;
    }
    if (a.status === 'running' && code === 0 && !a.error) await checkDesign(used);
    if (a.status === 'running' && code === 0 && !a.error) await checkProject(used);
    if (a.status === 'running') a.status = code === 0 && !a.error ? 'done' : 'failed';
    if (a.status === 'stopping') { a.status = 'stopped'; if (a.error !== QUIT) a.error = undefined; }
    if (a.status === 'failed' && !a.error) a.error = stderr.trim().split('\n').pop() || `Exited with code ${code}.`;
    try {
      await commitAll(a.dir, `Background agent: ${a.prompt.split('\n')[0]!.slice(0, 64)}`);
      a.files = (await git(root, ['diff', '--name-only', a.base, a.branch])).out.split('\n').filter(Boolean).length;
    } catch (e) { a.error ??= (e as Error).message; }
    a.endedAt = new Date().toISOString();
    save(stateDir);
    onChange(a);
  })().finally(() => runs.delete(id)));
  return a;
}

/** Runs the project's checks on what a finished agent made. The caller has already asked the user. */
export function checkAgent(stateDir: string, id: unknown, onChange: (a: BackgroundAgent) => void) {
  const a = find(stateDir, id);
  if (runs.has(a.id)) throw new Error('This agent is already working or being checked.');
  const stop = new AbortController();
  checks.set(a.id, stop);
  const show = (check?: AgentCheck) => {
    a.check = check;
    if (check?.verdict !== 'running') save(stateDir);
    onChange(a);
  };
  runs.set(a.id, checkWork({ root: a.root, base: a.base, signal: stop.signal, show, fixes: Boolean(a.fixes) }, a.branch)
    .then(() => undefined)
    .finally(() => { checks.delete(a.id); runs.delete(a.id); }));
  return a;
}

/**
 * Asks an agent to stop, or ends the check of a finished one. An agent is "stopping" until its process is gone; one that
 * ignores the request is ended after `patience` ms.
 */
export function stopAgent(stateDir: string, id: unknown, patience?: number) {
  const a = find(stateDir, id);
  const child = children.get(a.id);
  const check = checks.get(a.id);
  if (!child && !check) return a;
  if (a.status === 'running') a.status = 'stopping';
  check?.abort();
  if (child) void stopTree(child, patience);
  return a;
}

/** For a quit: stops every agent and check, and resolves once what agents had done is committed on their branches. */
export async function stopAgents(stateDir: string) {
  for (const a of load(stateDir)) {
    if (a.status === 'running') a.error = QUIT;
    stopAgent(stateDir, a.id);
  }
  await Promise.all(runs.values());
}

/** The agent's changes against where it started; while it works, its uncommitted edits so far. */
export async function agentDiff(stateDir: string, id: unknown, binary = false): Promise<string> {
  const a = find(stateDir, id);
  const flags = binary ? ['--binary'] : [];
  return busy(a)
    ? (await git(a.dir, ['diff', ...flags, a.base])).out
    : must(a.root, ['diff', ...flags, a.base, a.branch]);
}

/** Puts the agent's changes into the user's checkout as staged, uncommitted changes (three-way where they overlap). */
export async function applyAgent(stateDir: string, id: unknown) {
  const a = find(stateDir, id);
  if (busy(a)) throw new Error('Wait for the agent to finish or stop it first.');
  const patch = await agentDiff(stateDir, id, true);
  if (!patch.trim()) throw new Error('This agent changed nothing.');
  try {
    await run('git', ['apply', '--3way', '--whitespace=nowarn'], a.root, patch);
  } catch (err) {
    const both = (await git(a.root, ['diff', '--name-only', '--diff-filter=U'])).out.trim().split('\n').filter(Boolean);
    if (both.length) {
      throw new Error(both.length === 1
        ? `${both[0]} was also changed in your project. Both versions are marked in the file: choose one there. Nothing was lost.`
        : `${both.join(', ')} were also changed in your project. Both versions are marked in each file: choose one there. Nothing was lost.`);
    }
    const mine = /error: (.+): does not match index/.exec((err as Error).message)?.[1];
    if (mine) throw new Error(`${mine} has changes of yours that are not committed. Commit or put them aside, then apply again. Nothing was changed.`);
    throw err;
  }
  return a;
}

/** Pushes the agent's branch and opens a pull request from it. The caller has already asked the user. */
export async function agentPullRequest(stateDir: string, id: unknown, gh = ghBinary()): Promise<string> {
  const a = find(stateDir, id);
  if (busy(a)) throw new Error('Wait for the agent to finish or stop it first.');
  if (!gh) throw new Error('Install the GitHub CLI (brew install gh) and sign in with gh auth login.');
  const status = await prStatus(a.root);
  if (!status.hasRemote) throw new Error('This project has no GitHub remote (origin).');
  await run('git', ['push', '-u', 'origin', a.branch], a.root);
  const title = a.prompt.split('\n')[0]!.slice(0, 72);
  // Only what was said about exactly these files.
  const checked = a.check?.checks.some((c) => c.status !== 'not-run') && a.check.candidate === (await must(a.root, ['rev-parse', `${a.branch}^{tree}`])).trim()
    ? `\n\nChecked with the project's own checks (${a.check.checks.map((c) => `\`${c.command}\``).join(', ')}): ${a.check.reason}` : '';
  const body = `${a.summary || 'Changes from a SkimpCode background agent.'}${checked}\n\n---\nTask:\n\n${a.prompt}`;
  const out = await run(gh, ['pr', 'create', '--title', title, '--body-file', '-', '--base', status.defaultBranch, '--head', a.branch], a.root, body);
  return out.trim().split('\n').reverse().find((l) => /^https?:\/\//.test(l.trim()))?.trim() ?? '';
}

/** Stops the agent if needed, then deletes its worktree and branch. The caller has already asked the user. */
export async function discardAgent(stateDir: string, id: unknown) {
  const a = stopAgent(stateDir, id);
  await runs.get(a.id); // Its last word must not come after it is gone from the list.
  await git(a.root, ['worktree', 'remove', '--force', a.dir]);
  await git(a.root, ['branch', '-D', a.branch]);
  const list = load(stateDir);
  list.splice(list.indexOf(a), 1);
  save(stateDir);
}
