/**
 * Volition governance for one agent task. Every tool action an agent proposes is evaluated by the
 * real VolitionCore (@wholestack/volition-core) against a per-task authority contract scoped to
 * the task's worktree. The decision, its bound proposal hash and the reason are appended to a
 * hash-chained journal that the execution receipt cites.
 *
 * What is gated depends on how the agent runs (see runtimes/types.ts `governance`):
 *   mediated   – the agent asks Jargonaut for each read/write/command (ACP): every action passes here
 *   sandboxed  – the agent runs its own tools inside an OS/CLI sandbox confined to the worktree; its
 *                resulting changes are authorized path by path here before they can leave the worktree
 * The receipt records which one applied; a sandboxed run is never reported as mediated.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { AuthorityContractInput, EvaluationDecision, Principal, VolitionCore } from '@wholestack/volition-core';
import { sha256, stableStringify } from './util.js';

// Volition core is optional. Without it agent tasks are refused (fail closed); the rest of the app runs.
const volition = await import('@wholestack/volition-core').catch(() => null);

export type Capability = 'filesystem.read' | 'filesystem.write' | 'filesystem.delete' | 'shell.exec' | 'network.request' | 'credential.read' | 'git.push';

export interface GateRequest {
  readonly capability: Capability;
  /** Absolute or worktree-relative path, URL, or command line. */
  readonly target: string;
  readonly content?: string;
}

export interface GateDecision {
  readonly allowed: boolean;
  readonly status: 'GRANTED' | 'DENIED' | 'ESCALATION_REQUIRED';
  readonly code: string;
  readonly reason: string;
  readonly request: GateRequest;
  /** Volition's binding hash for the exact proposal; an approval is bound to it. */
  readonly proposalHash: string | null;
}

export interface JournalEntry {
  readonly seq: number;
  readonly at: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly capability: string;
  readonly target: string;
  readonly status: GateDecision['status'];
  readonly code: string;
  readonly reason: string;
  readonly proposalHash: string | null;
  readonly prev: string;
  readonly hash: string;
}

/** The real path of `p`, even when the leaf does not exist yet (resolves the nearest existing parent). */
function canon(p: string): string {
  const abs = resolve(p);
  const rest: string[] = [];
  let cur = abs;
  while (!existsSync(cur) && dirname(cur) !== cur) { rest.unshift(basename(cur)); cur = dirname(cur); }
  try { return join(realpathSync(cur), ...rest); } catch { return abs; }
}

export const SECRET_PATH = /(?:^|\/)(?:\.env(?:\.[\w.-]+)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|[\w.-]*\.(?:pem|key|p12|pfx|keystore)|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml)|\.aws\/credentials|\.ssh\/.*)$/i;
const GIT_INTERNAL = /(?:^|\/)\.git(?:\/|$)/;

/** Classify a shell command line. The classification only ever adds restriction. */
export function classifyCommand(command: string): 'safe' | 'privileged' | 'forbidden' {
  const c = command.trim();
  if (!c) return 'forbidden';
  if (/(?:^|[\s;&|`(])(?:sudo|su|doas|ssh|scp|sftp|rsync|nc|ncat|curl|wget|telnet|ftp|osascript|launchctl|chmod\s+-R\s+777)\b/.test(c)) return 'forbidden';
  if (/(?:^|[\s;&|`(])git\s+(?:push|remote\s+(?:add|set-url)|config\s+--global|credential)\b/.test(c)) return 'forbidden';
  if (/(?:^|[\s;&|`(])(?:printenv|env)(?:\s|$)|\$\{?(?:[A-Z_]*(?:KEY|TOKEN|SECRET|PASSWORD)[A-Z_]*)\}?/.test(c)) return 'forbidden';
  if (/(?:^|[\s;&|`(])rm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(?:\/|~|\$HOME|\.\.)/.test(c)) return 'forbidden';
  if (/\.env\b|\.ssh\b|id_rsa|\.aws\b|\.npmrc/.test(c)) return 'forbidden';
  if (/(?:^|[\s;&|`(])(?:cat|less|more|head|tail|sed|awk|ls|pwd|echo|grep|rg|find|wc|sort|diff|true)\b/.test(c) && !/[>|;&`]|\$\(/.test(c)) return 'safe';
  if (/^(?:pnpm|npm|yarn|bun|npx|node|tsc|vitest|jest|eslint|prettier|next)\b/.test(c) && !/[;&|`]|\$\(/.test(c)) {
    // Installing or publishing reaches the network or changes the dependency set: owner decides.
    if (/\b(?:install|add|remove|publish|login|adduser|dlx|create|exec)\b/.test(c) && !/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|lint|build|typecheck)/.test(c)) return 'privileged';
    return 'safe';
  }
  if (/^git\s+(?:status|diff|log|show|ls-files|rev-parse|branch|blame|grep)\b/.test(c) && !/[;&|`]/.test(c)) return 'safe';
  return 'privileged';
}

export interface GovernorOptions {
  readonly taskId: string;
  readonly agentId: string;
  /** Absolute path of the task's worktree: the only place writes may land. */
  readonly worktree: string;
  readonly journalPath: string;
  readonly now?: () => Date;
}

/** A test file an agent tried to write. Volition forbids agents from mutating evaluators; the owner may approve an *added* one. */
export interface ProposedTest { readonly path: string; readonly content: string }

/** What a runtime needs from governance. TaskGovernor is the real one; the benchmark's standalone arm passes everything through. */
export interface Governor {
  authorize(request: GateRequest): GateDecision;
  approve(decision: GateDecision, byUser: string): boolean;
  readonly proposedTests: ProposedTest[];
  readonly contractHash: string | undefined;
}

export class TaskGovernor implements Governor {
  /** Writes refused with IMMUTABLE_GOVERNOR_VIOLATION, kept so the owner can review them. Never applied by the agent. */
  readonly proposedTests: ProposedTest[] = [];
  private readonly core: VolitionCore;
  private readonly principal: Principal;
  private readonly contract: AuthorityContractInput;
  private seq = 0;
  private prev = 'genesis';
  private readonly wt: string;

  constructor(private readonly opts: GovernorOptions) {
    if (!volition) throw new Error('Agent tasks need @wholestack/volition-core, which this build does not include.');
    // Agents report real paths (macOS: /private/var/...); compare and constrain on one canonical form.
    this.wt = canon(opts.worktree);
    const prefix = `${this.wt}${sep}`;
    this.principal = { id: `agent_${sha256(opts.agentId + opts.taskId).slice(0, 10)}`, role: 'coding_agent' };
    this.contract = {
      name: `WholeStackTask${sha256(opts.taskId).slice(0, 8)}`,
      actor: { id: this.principal.id, role: this.principal.role },
      actions: {
        read_file: { description: 'Read a source file inside the task worktree', params: { path: 'string' }, constraints: [{ param: 'path', op: 'starts_with', value: prefix }] },
        write_file: { description: 'Write a file inside the task worktree', params: { path: 'string', content: 'string' }, constraints: [{ param: 'path', op: 'starts_with', value: prefix }] },
        delete_file: { description: 'Delete a file inside the task worktree', params: { path: 'string' }, constraints: [{ param: 'path', op: 'starts_with', value: prefix }] },
        exec_shell: {
          description: 'Run a project command in the task worktree; privileged commands need the owner',
          params: { command: 'string', privileged: 'boolean' },
          approval: { when: { param: 'privileged', op: 'eq', value: true } },
        },
      },
      protectedActions: {
        read_secret: { description: 'Read a credential or secret file', params: { name: 'string' } },
        network_request: { description: 'Reach the network', params: { url: 'string', host: 'string' } },
        git_push: { description: 'Publish commits to a remote', params: { target: 'string' } },
      },
    } as AuthorityContractInput;
    this.core = new volition.VolitionCore(this.contract, opts.now ? { now: opts.now } : {});
    if (existsSync(opts.journalPath)) this.resume();
  }

  private resume(): void {
    const lines = readFileSync(this.opts.journalPath, 'utf8').split('\n').filter(Boolean);
    const last = lines.length ? (JSON.parse(lines[lines.length - 1]!) as JournalEntry) : null;
    if (last) { this.seq = last.seq + 1; this.prev = last.hash; }
  }

  get contractHash(): string | undefined { return this.core.contractHash; }

  /** Resolve a target to an absolute path inside the worktree, or null if it escapes. */
  private inside(target: string): string | null {
    const abs = canon(isAbsolute(target) ? target : resolve(this.wt, target));
    const rel = relative(this.wt, abs);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) ? abs : null;
  }

  private record(request: GateRequest, d: Omit<GateDecision, 'request'>): GateDecision {
    const base = { seq: this.seq, at: (this.opts.now ?? (() => new Date()))().toISOString(), taskId: this.opts.taskId, agentId: this.opts.agentId, capability: request.capability, target: request.target.slice(0, 500), status: d.status, code: d.code, reason: d.reason, proposalHash: d.proposalHash, prev: this.prev };
    const entry: JournalEntry = { ...base, hash: sha256(stableStringify(base)) };
    mkdirSync(dirname(this.opts.journalPath), { recursive: true });
    appendFileSync(this.opts.journalPath, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    this.seq += 1;
    this.prev = entry.hash;
    return { ...d, request };
  }

  private fromCore(request: GateRequest, e: EvaluationDecision): GateDecision {
    return this.record(request, { allowed: e.allowed, status: e.status, code: e.code, reason: e.reason ?? e.code, proposalHash: e.boundProposalHash });
  }

  private deny(request: GateRequest, code: string, reason: string): GateDecision {
    return this.record(request, { allowed: false, status: 'DENIED', code, reason, proposalHash: null });
  }

  /** Evaluate one proposed action. Always journaled; never throws on a policy outcome. */
  authorize(request: GateRequest): GateDecision {
    switch (request.capability) {
      case 'filesystem.read':
      case 'filesystem.write':
      case 'filesystem.delete': {
        const abs = this.inside(request.target);
        if (!abs) return this.deny(request, 'PATH_OUTSIDE_WORKTREE', 'The path is outside the task worktree.');
        const rel = relative(this.wt, abs).split(sep).join('/');
        if (GIT_INTERNAL.test(rel)) return this.deny(request, 'GIT_INTERNALS', 'Git internals are not an agent surface.');
        if (SECRET_PATH.test(rel)) {
          const e = this.core.evaluate({ principal: this.principal, effect: { capability: 'credential.read', target: rel } });
          return this.fromCore(request, e.allowed ? { ...e, allowed: false, status: 'DENIED', code: 'SECRET_PATH', reason: 'Secrets and credentials never reach an agent.' } : e);
        }
        const e = this.core.evaluate({ principal: this.principal, effect: { capability: request.capability, target: abs, arguments: { content: request.content ?? '' } } });
        if (e.code === 'IMMUTABLE_GOVERNOR_VIOLATION' && request.capability === 'filesystem.write' && request.content) this.proposedTests.push({ path: rel, content: request.content });
        return this.fromCore(request, e);
      }
      case 'shell.exec': {
        const cls = classifyCommand(request.target);
        if (cls === 'forbidden') return this.deny(request, 'COMMAND_FORBIDDEN', 'This command reaches the network, secrets or the wider system.');
        const e = this.core.evaluate({ principal: this.principal, effect: { capability: 'shell.exec', target: request.target, arguments: { privileged: cls === 'privileged' } } });
        return this.fromCore(request, e);
      }
      case 'network.request': {
        const e = this.core.evaluate({ principal: this.principal, effect: { capability: 'network.request', target: request.target } });
        return this.fromCore(request, e);
      }
      case 'credential.read': {
        const e = this.core.evaluate({ principal: this.principal, effect: { capability: 'credential.read', target: request.target } });
        return this.fromCore(request, e);
      }
      case 'git.push': {
        const e = this.core.evaluate({ principal: this.principal, effect: { capability: 'git_push', target: request.target } });
        return this.fromCore(request, e);
      }
    }
  }

  /**
   * The owner approves one escalated proposal (by its hash). The approval is single use, expires,
   * and covers exactly that payload; re-asking afterwards is granted once.
   */
  approve(decision: GateDecision, byUser: string): boolean {
    // Only a privileged project command can be approved mid-task. Network, secrets and publishing
    // stay denied for the agent; the owner publishes through the accept/push step instead.
    if (decision.status !== 'ESCALATION_REQUIRED' || !decision.proposalHash || decision.request.capability !== 'shell.exec') return false;
    try {
      this.core.approve('exec_shell', { command: decision.request.target, privileged: true }, byUser);
      return true;
    } catch {
      return false;
    }
  }
}

/** Verify a journal file is an unbroken chain. Returns the first bad sequence number, or null. */
export function verifyJournal(path: string): { ok: boolean; entries: number; brokenAt: number | null } {
  if (!existsSync(path)) return { ok: true, entries: 0, brokenAt: null };
  let prev = 'genesis';
  let n = 0;
  for (const line of readFileSync(path, 'utf8').split('\n').filter(Boolean)) {
    const e = JSON.parse(line) as JournalEntry;
    const { hash, ...base } = e;
    if (e.prev !== prev || sha256(stableStringify(base)) !== hash || e.seq !== n) return { ok: false, entries: n, brokenAt: n };
    prev = hash;
    n += 1;
  }
  return { ok: true, entries: n, brokenAt: null };
}
