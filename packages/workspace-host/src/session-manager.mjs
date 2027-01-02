/**
 * Persistent Agent Session Manager, Mid-Turn Steering & Mutation Coordinator
 * (`@islx/workspace-host/src/session-manager.mjs`).
 *
 * Eliminates cold per-turn Git worktrees, `node_modules` copying, and 1000ms status polling
 * for ordinary interactive coding (Section 5, Section 8, Section 14):
 *
 *   - Interactive Mode (default): Operates directly on the active checkout under Flow Mode
 *     authority + transactional checkpoints (`0` worktrees, `0` dependency copies, `0` polling).
 *   - Isolated Mode: Provisions an isolated Git worktree ONLY for background workers, parallel
 *     swarms, competing approaches, or explicit isolation requests.
 *   - Mutation Coordinator: Enforces per-file write leases and SHA-256 baseline checks so
 *     concurrent background work never silently overwrites interactive or dirty user edits.
 *   - Mid-Turn Steering: Supports explicit `queue`, `steer`, `interrupt`, and `cancel` semantics
 *     with zero message loss, duplication, or reordering.
 */

import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
import os from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { providerHistory, withHandoff } from './context-handoff.mjs';
import { readEditText } from './edit-atomic.mjs';
import { applyWorkspaceEdits, closeWorkspace, warmWorkspace } from './edit-precheck.mjs';
import {
  inspectUntrustedContentForInjection,
  physicalWorkspaceBinding,
  resolveContainedWorkspacePath,
} from './flow-authority.mjs';
import { lockReason, normalizeLocks } from './scope-guard.mjs';
import { isDatalessStat, runIncrementalStaticCheckOnFiles } from './static-check.mjs';

export { runIncrementalStaticCheckOnFiles };

const SKIP_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'dist-desktop',
  'dist-islx',
  '.next',
  '.turbo',
  'coverage',
  'target',
  'islx-agent-runtime',
]);

const MAX_RETAINED_ISOLATED_WORKERS = 64;
const MAX_PINNED_CONTEXT_REFS = 64;

const NEGATIVE_STATUS_RE =
  /(?:^|[_ -])(?:FAIL(?:ED|URE)?|ERROR|DENIED|BLOCKED|UNVERIFIED|ABSTAIN(?:ED)?|CANCELLED|CANCELED|INCOMPLETE|TIMED_OUT|TIMEOUT|REJECTED|REFUSED|ABORTED)(?:$|[_ -])/i;

function sha256Hex(value) {
  return createHash('sha256').update(String(value ?? ''), 'utf8').digest('hex');
}

function refusedEdit(error) {
  const code = error?.code || 'EDIT_PRECHECK_UNAVAILABLE';
  return {
    ok: false,
    status: code === 'STALE' ? 'STALE' : 'UNVERIFIED',
    code,
    reason: error?.message || 'Could not validate the proposed changes.',
    diagnostics: [],
  };
}

async function checkAndApply(workspaceRoot, edits, checkAuthority, signal) {
  let precheck;
  try {
    precheck = await applyWorkspaceEdits({ workspaceRoot, edits, signal, checkAuthority });
  } catch (error) {
    precheck = refusedEdit(error);
  }
  if (precheck.ok && precheck.status === 'APPLIED') return { ok: true, precheck };
  const diagnostics = precheck.diagnostics || [];
  const summary = diagnostics
    .slice(0, 5)
    .map((d) => `${d.path}:${d.line}:${d.column} ${d.code} ${d.message}`)
    .join('\n');
  return {
    ok: false,
    status: signal?.aborted ? 'CANCELLED' : precheck.status,
    code: precheck.code,
    reason: [precheck.reason || precheck.code, summary].filter(Boolean).join('\n'),
    diagnostics,
    precheck,
  };
}

function providerFailed(result) {
  return (
    result?.ok === false ||
    result?.success === false ||
    result?.is_error === true ||
    result?.isError === true ||
    NEGATIVE_STATUS_RE.test(result?.status ?? '') ||
    NEGATIVE_STATUS_RE.test(result?.decision ?? '')
  );
}

function tokenCount(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function resolveGitBinary() {
  if (process.platform === 'win32') return 'git';
  for (const candidate of ['/opt/homebrew/bin/git', '/usr/local/bin/git', '/usr/bin/git']) {
    if (existsSync(candidate)) return candidate;
  }
  return 'git';
}

const GIT_BIN = resolveGitBinary();

export function runGitAsync(cwd, args, timeoutMs = 15_000) {
  const basePath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
  const env =
    process.platform === 'win32'
      ? { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' }
      : {
          PATH: process.env.PATH ? `${process.env.PATH}:${basePath}` : basePath,
          HOME: os.homedir(),
          GIT_TERMINAL_PROMPT: '0',
          GIT_OPTIONAL_LOCKS: '0',
          LC_ALL: 'C',
        };
  return new Promise((resolvePromise) => {
    execFile(
      GIT_BIN,
      ['-C', cwd, ...args],
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, env },
      (err, stdout, stderr) => {
        resolvePromise({
          code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
        });
      },
    );
  });
}

/** Every level a native agent CLI accepts; each provider's picker offers its own subset. */
const REASONING_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

const DEFAULT_TITLES = new Set(['Workspace Thread', 'Main Workspace Thread', 'New thread', 'New Thread', 'New conversation']);

export { withHandoff };

// A fresh, bounded handoff replaces a large native thread.
export const FRESH_THREAD_CONTEXT = 100_000;
// Agent SKIM1.0 compacts stale CLI threads earlier to prevent quadratic multi-turn plan quota burn.
export const SKIMMER_FRESH_THREAD_CONTEXT = 48_000;

/** A readable first title from the opening message. */
export function quickTitle(text) {
  const tidy = (l) =>
    l
      .replace(/\s+/g, ' ')
      .trim()
      .replace(
        /^((please|hey|hi|ok|okay|so|can you|could you|would you|i want you to|i need you to|lets|let's)([,!.\s]+|$))+/i,
        '',
      )
      .replace(/[?!.]+$/, '');
  let t =
    String(text || '')
      .split('\n')
      .map(tidy)
      .find(Boolean) || '';
  if (!t) return '';
  if (t.length > 48) {
    const clipped = t.slice(0, 48).replace(/\s+\S*$/, '');
    t = `${clipped || t.slice(0, 48)}…`;
  }
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Coordinates file write ownership across interactive conversations and isolated background workers
 * so concurrent agents never silently overwrite each other or dirty user edits.
 */
export class WorkspaceMutationCoordinator {
  constructor() {
    /** @type {Map<string, { holderId: string, mode: 'interactive' | 'isolated', acquiredAtMs: number }>} */
    this.activeLeases = new Map();
  }

  acquireLease(relPaths, holderId, mode = 'interactive') {
    const normalized = [...new Set(relPaths.map((p) => String(p).replace(/\\/g, '/').replace(/^\.\//, '')))];
    const conflicts = [];
    for (const rel of normalized) {
      const cur = this.activeLeases.get(rel);
      if (cur && cur.holderId !== holderId) {
        conflicts.push({ relPath: rel, heldBy: cur.holderId, mode: cur.mode });
      }
    }
    if (conflicts.length > 0) {
      return {
        acquired: false,
        code: 'CONCURRENT_FILE_MUTATION_CONFLICT',
        conflicts,
      };
    }
    const now = Date.now();
    for (const rel of normalized) {
      this.activeLeases.set(rel, { holderId, mode, acquiredAtMs: now });
    }
    let released = false;
    return {
      acquired: true,
      leasedPaths: normalized,
      release: () => {
        if (released) return;
        released = true;
        this.releaseHolder(holderId, normalized);
      },
    };
  }

  releaseHolder(holderId, specificPaths = null) {
    if (Array.isArray(specificPaths)) {
      for (const rel of specificPaths) {
        const cur = this.activeLeases.get(rel);
        if (cur?.holderId === holderId) this.activeLeases.delete(rel);
      }
      return;
    }
    for (const [rel, cur] of this.activeLeases.entries()) {
      if (cur.holderId === holderId) this.activeLeases.delete(rel);
    }
  }

  snapshotActiveLeases() {
    return [...this.activeLeases.entries()].map(([relPath, info]) => ({ relPath, ...info }));
  }
}

/**
 * Provider capability descriptor ensuring SkimpCode never misrepresents a restarted CLI subprocess
 * as a warm persistent daemon (Section 5 & Section 14).
 */
const chatProfile = (providerId, label, billingMode) =>
  Object.freeze({
    providerId,
    label,
    billingMode,
    defaultModelId: 'unavailable',
    sessionLifecycle: 'stateless-context-managed',
    supportsLiveMidTurnSteer: false,
  });

export const PROVIDER_PROFILES = Object.freeze({
  ollama: chatProfile('ollama', 'Ollama', 'local-model'),
  lmstudio: chatProfile('lmstudio', 'LM Studio', 'local-model'),
  llamacpp: chatProfile('llamacpp', 'llama.cpp', 'local-model'),
  mlx: chatProfile('mlx', 'MLX', 'local-model'),
  gpt4all: chatProfile('gpt4all', 'GPT4All', 'local-model'),
  cursor: chatProfile('cursor', 'Cursor Ask', 'subscription-cli'),
  opencode: chatProfile('opencode', 'OpenCode Go', 'subscription-cli'),
  'skimpcode-cloud': chatProfile('skimpcode-cloud', 'SkimpCode Cloud', 'cloud-seat'),
  'local-intelligent': Object.freeze({
    providerId: 'local-intelligent',
    label: 'SkimpCode Local Workspace Agent',
    defaultModelId: 'islx-local-v1',
    sessionLifecycle: 'warm-in-process',
    supportsLiveMidTurnSteer: true,
    billingMode: 'deterministic-local',
  }),
  'claude-code': Object.freeze({
    providerId: 'claude-code',
    label: 'Claude Code',
    defaultModelId: 'claude-sonnet-5-6',
    sessionLifecycle: 'logical-cli-resume',
    supportsLiveMidTurnSteer: false,
    billingMode: 'subscription-cli',
  }),
  codex: Object.freeze({
    providerId: 'codex',
    label: 'Codex',
    defaultModelId: 'gpt-5.4',
    sessionLifecycle: 'logical-cli-resume',
    supportsLiveMidTurnSteer: false,
    billingMode: 'subscription-cli',
  }),
  cerebras: Object.freeze({
    providerId: 'cerebras',
    label: 'Cerebras Fast Inference',
    defaultModelId: 'gpt-oss-120b',
    sessionLifecycle: 'stateless-context-managed',
    supportsLiveMidTurnSteer: true,
    billingMode: 'metered-api',
  }),
  grok: Object.freeze({
    providerId: 'grok',
    label: 'Grok',
    defaultModelId: 'grok-4.7',
    sessionLifecycle: 'stateless-context-managed',
    supportsLiveMidTurnSteer: true,
    billingMode: 'metered-api',
  }),
  openrouter: Object.freeze({
    providerId: 'openrouter',
    label: 'OpenRouter Open-Weight',
    defaultModelId: 'qwen/qwen3-coder:free',
    sessionLifecycle: 'stateless-context-managed',
    supportsLiveMidTurnSteer: true,
    billingMode: 'metered-api',
  }),
  'gemini-cli': Object.freeze({
    providerId: 'gemini-cli',
    label: 'Antigravity',
    defaultModelId: 'gemini-4-neon',
    sessionLifecycle: 'warm-persistent-acp',
    supportsLiveMidTurnSteer: true,
    billingMode: 'subscription-cli',
  }),
  google: Object.freeze({
    providerId: 'google',
    label: 'Gemini API',
    defaultModelId: 'gemini-2.5-pro',
    sessionLifecycle: 'stateless-context-managed',
    supportsLiveMidTurnSteer: true,
    billingMode: 'metered-api',
  }),
  skimmer: Object.freeze({
    providerId: 'skimmer',
    label: 'Agent SKIM1.0',
    defaultModelId: 'auto',
    sessionLifecycle: 'warm-persistent-acp',
    supportsLiveMidTurnSteer: true,
    billingMode: 'subscription-cli',
  }),
  'bloody-skimmer': Object.freeze({
    providerId: 'bloody-skimmer',
    label: 'Bloody SKIM1.0',
    defaultModelId: 'auto',
    sessionLifecycle: 'warm-persistent-acp',
    supportsLiveMidTurnSteer: true,
    billingMode: 'subscription-cli',
  }),
});

export class PersistentSessionManager {
  constructor({
    workspaceRoot,
    stateDir = null,
    flowAuthority,
    recoveryEngine,
    eventStream,
    stateRuntime = null,
    providerExecutor = null,
    titleWriter = null,
    getScopeLocks = null,
  }) {
    this.titleWriter = titleWriter;
    this.getScopeLocks = getScopeLocks;
    this.workspaceRoot = resolve(workspaceRoot || process.cwd());
    this.stateDir = stateDir ? resolve(stateDir) : join(os.tmpdir(), 'islx-singularity-sessions');
    this.flowAuthority = flowAuthority;
    this.recoveryEngine = recoveryEngine;
    this.eventStream = eventStream;
    this.stateRuntime = stateRuntime;
    this.providerExecutor = providerExecutor;

    this.mutationCoordinator = new WorkspaceMutationCoordinator();
    /** @type {Map<string, object>} conversationId -> LogicalAgentSession */
    this.closed = false;
    this.sessions = new Map();
    /** @type {Map<string, Promise<object>>} conversationId -> inflight ensureSession */
    this._pendingSessions = new Map();
    /** @type {Map<string, object>} workerId -> IsolatedBackgroundWorker */
    this.isolatedWorkers = new Map();

    this._fileListCache = { root: null, atMs: 0, files: [], complete: false };
    // Prewarming is opportunistic. The edit path itself must surface a failed check.
    void warmWorkspace(this.workspaceRoot).catch(() => {});

    // Explicit performance & execution-tax counters (Section 15)
    this.telemetry = {
      interactiveTurnsExecuted: 0,
      interactiveWorktreesCreated: 0,
      interactiveDependencyCopies: 0,
      statusPollsExecuted: 0,
      isolatedRunsExecuted: 0,
      isolatedWorktreesCreated: 0,
      steeredTurnsCount: 0,
      queuedMessagesDelivered: 0,
      cancelledTurnsCount: 0,
    };
  }

  async setWorkspaceRoot(nextRoot) {
    const previous = this.workspaceRoot;
    const resolvedNext = resolve(nextRoot || this.workspaceRoot);
    if (previous !== resolvedNext) {
      // Abort any in-flight runs tied to the previous workspace root so they cannot cross-contaminate
      for (const session of this.sessions.values()) {
        if (session.activeRun) {
          session.activeRun.cancelledReason = 'Workspace root changed';
          session.activeRun.abortController.abort('WORKSPACE_CHANGED');
        }
      }
      this.workspaceRoot = resolvedNext;
      this._fileListCache = { root: null, atMs: 0, files: [], complete: false };
      await closeWorkspace(previous);
      void warmWorkspace(this.workspaceRoot).catch(() => {});
    }
    const gitMeta = await this._inspectCheckoutIdentity(this.workspaceRoot);
    const nextRepoId = `repo_${sha256Hex(this.workspaceRoot).slice(0, 12)}`;
    for (const session of this.sessions.values()) {
      session.checkoutPath = this.workspaceRoot;
      session.repoId = nextRepoId;
      session.branch = gitMeta.branch;
      session.headCommit = gitMeta.headCommit;
      if (previous !== resolvedNext) {
        session.contextReferences = [];
        session.resumeOwner = Symbol('checkout');
        session.providerSessionId = null;
        session.providerUsage = null;
      }
    }
    return gitMeta;
  }

  /** For a quit: stops every run, and nothing queued behind one starts any more. */
  stopRuns() {
    this.closed = true;
    for (const { activeRun } of this.sessions.values()) {
      if (!activeRun) continue;
      activeRun.cancelledReason ??= 'SkimpCode quit while this was running.';
      activeRun.abortController.abort('HOST_CLOSED');
    }
  }

  async close() {
    this.stopRuns();
    await closeWorkspace(this.workspaceRoot);
    await Promise.allSettled(
      [...this.isolatedWorkers.keys()].map((workerId) => this.cleanupIsolatedWorkerWorktree(workerId)),
    );
  }

  /**
   * Check authority over every original proposal before reading content or
   * creating a checkpoint. Fold sequential replacements into one final buffer.
   */
  #prepareEdits(proposedEdits, proposedDeletions, context, targetRoot = this.workspaceRoot) {
    try {
      const binding = physicalWorkspaceBinding(targetRoot);
      const boundaries = [];
      const proposals = [
        ...(proposedEdits ?? []).map((edit) => ({ ...edit, remove: false })),
        ...(proposedDeletions ?? []).map((edit) => ({
          ...(typeof edit === 'string' ? { path: edit } : edit),
          remove: true,
        })),
      ];
      for (const edit of proposals) {
        if (!edit || typeof edit.path !== 'string' || !edit.path.trim()) {
          return { ok: false, status: 'REJECTED', code: 'INVALID_TARGET_PATH', reason: 'Edit path must be a non-empty string.' };
        }
        const boundary = {
          ...context,
          operation: edit.remove ? 'filesystem.delete' : 'filesystem.write',
          targetResource: edit.path,
          ...(!edit.remove && {
            payloadDigest: sha256Hex(edit.content ?? JSON.stringify([edit.target, edit.replacement])),
          }),
        };
        boundaries.push(boundary);
        const auth = this.flowAuthority.evaluateBoundary({ ...boundary, consumeGrant: false });
        if (!auth.allowed) {
          return {
            ok: false,
            code: auth.code,
            reason: auth.reason,
            status: auth.status === 'APPROVAL_REQUIRED' ? auth.status : 'AUTHORITY_DENIED',
            approvalRequired: auth.approvalCard,
          };
        }
        const target = resolveContainedWorkspacePath(targetRoot, edit.path);
        if (!target.inside || !target.relPath || resolve(target.canonicalRoot, edit.path) !== target.absPath) {
          return {
            ok: false,
            status: 'AUTHORITY_DENIED',
            code: 'INVALID_TARGET_PATH',
            reason: 'Edits require a direct path inside the workspace.',
          };
        }
        edit.path = target.relPath;
      }

      const byPath = new Map();
      for (const edit of proposals) {
        const { path } = edit;
        if (!byPath.has(path)) {
          const before = readEditText(targetRoot, path);
          byPath.set(path, { path, before, after: before });
        }
        const buffer = byPath.get(path);
        if (Object.hasOwn(edit, 'before') && edit.before !== buffer.before) {
          return { ok: false, status: 'STALE', code: 'STALE', reason: `File changed before edit: ${path}` };
        }
        if (edit.remove) {
          buffer.after = null;
        } else if (typeof edit.content === 'string') {
          buffer.after = edit.content;
        } else if (typeof edit.target === 'string' && typeof edit.replacement === 'string') {
          if (!edit.target.length) {
            return { ok: false, status: 'REJECTED', code: 'INVALID_EDIT', reason: `Empty target snippet in "${path}".` };
          }
          if (buffer.after === null || !buffer.after.includes(edit.target)) {
            return {
              ok: false,
              status: 'STALE',
              code: 'EDIT_TARGET_NOT_FOUND',
              reason: `Target snippet not found in "${path}".`,
            };
          }
          if (!edit.replaceAll && buffer.after.indexOf(edit.target) !== buffer.after.lastIndexOf(edit.target)) {
            return {
              ok: false,
              status: 'REJECTED',
              code: 'AMBIGUOUS_EDIT_TARGET',
              reason: `Target snippet matches multiple locations in "${path}"; include more surrounding context.`,
            };
          }
          buffer.after = edit.replaceAll
            ? buffer.after.replaceAll(edit.target, () => edit.replacement)
            : buffer.after.replace(edit.target, () => edit.replacement);
        } else {
          return {
            ok: false,
            status: 'REJECTED',
            code: 'INVALID_EDIT',
            reason: `Missing content or replacement for "${path}".`,
          };
        }
      }

      const edits = [...byPath.values()];
      const blocked = () => {
        const locks = normalizeLocks(this.getScopeLocks?.(context.conversationId));
        return edits.find(({ path, before, after }) =>
          lockReason({ path, status: after === null ? 'D' : before === null ? 'A' : 'M' }, locks),
        );
      };
      const locked = blocked();
      if (locked) {
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: 'SCOPE_LOCKED',
          reason: `Conversation scope locks protect "${locked.path}".`,
        };
      }

      // Two-phase commit boundary check: verify ALL boundaries pass dry-run first
      // before allowing any single-use grant consumption.
      const checkAuthority = () =>
        Boolean(binding) &&
        binding === physicalWorkspaceBinding(targetRoot) &&
        !blocked() &&
        boundaries.every((boundary) => this.flowAuthority.evaluateBoundary({ ...boundary, consumeGrant: false }).allowed) &&
        boundaries.every((boundary) => this.flowAuthority.evaluateBoundary(boundary).allowed);

      const changed = edits.filter((edit) => edit.after !== edit.before);
      if (edits.length && !changed.length && !context.promotion) {
        return { ok: false, status: 'ABSTAINED', code: 'NO_CHANGES', reason: 'Files already match the proposal.' };
      }
      return { ok: true, edits: context.promotion ? edits : changed, checkAuthority };
    } catch (error) {
      return refusedEdit(error);
    }
  }

  async #applyCheckoutBatch({ edits, checkAuthority }, checkpoint, { signal, mode = 'interactive', targetRoot = this.workspaceRoot } = {}) {
    const targetPaths = edits.map((edit) => edit.path);
    const lease = this.mutationCoordinator.acquireLease(targetPaths, randomUUID(), mode);
    if (!lease.acquired) {
      return {
        ok: false,
        status: 'CONCURRENT_MUTATION_BLOCKED',
        conflicts: lease.conflicts,
        code: mode === 'isolated' ? 'INTERACTIVE_LEASE_CONFLICT' : lease.code,
        reason: `File(s) currently locked by active worker: ${lease.conflicts.map((c) => c.relPath).join(', ')}`,
      };
    }
    try {
      let checkpointId;
      try {
        checkpointId = this.recoveryEngine.beginCheckpoint({ ...checkpoint, targetPaths, plannedEdits: edits });
      } catch (error) {
        return refusedEdit(error);
      }
      const result = await checkAndApply(targetRoot, edits, checkAuthority, signal);
      if (!result.ok) {
        this.recoveryEngine.discardOpenCheckpoint(checkpointId);
        return result;
      }
      return { ...result, checkpointId };
    } finally {
      lease.release();
    }
  }

  // The host provides the recovered bytes. No edit payload or approval
  // grant from the renderer enters this path.
  async applyFunctionRepair({ conversationId, requestId, edit, fresh, repair }) {
    const targetRoot = this.workspaceRoot;
    const prepared = this.#prepareEdits([edit], [], { conversationId, requestId, requestApproval: false }, targetRoot);
    if (!prepared.ok) return prepared;
    const checkAuthority = () => fresh() && prepared.checkAuthority();
    const result = await this.#applyCheckoutBatch(
      { ...prepared, checkAuthority },
      {
        conversationId,
        requestId,
        actor: 'workspace-host',
        summary:
          repair.source === 'saved-function'
            ? 'Reuse verified function expression'
            : 'Restore verified function expression',
      },
      { targetRoot },
    );
    if (!result.ok) return result;
    try {
      const verification = {
        ...runIncrementalStaticCheckOnFiles(targetRoot, [prepared.edits[0]?.path ?? edit.path]),
        precheck: result.precheck,
        repair,
      };
      if (verification.status !== 'STATIC_CHECKS_PASSED' || verification.checkedFiles !== 1) {
        this.recoveryEngine.finalizeCheckpoint(result.checkpointId, { verification, appliedToCheckout: false, repair });
        const rollback = this.recoveryEngine.executeRollback(result.checkpointId, { actor: 'repair-verification-guard' });
        return { ok: false, code: 'REPAIR_UNCONFIRMED', checkpointId: result.checkpointId, rollback };
      }
      const checkpoint = this.recoveryEngine.finalizeCheckpoint(result.checkpointId, {
        verification,
        appliedToCheckout: true,
        repair,
      });
      return { ...result, checkpoint };
    } catch {
      try {
        this.recoveryEngine.finalizeCheckpoint(result.checkpointId, { appliedToCheckout: false, repair });
        this.recoveryEngine.executeRollback(result.checkpointId, { actor: 'repair-error-guard' });
      } catch {
        // Best-effort rollback if recoveryEngine finalize threw
      }
      return { ok: false, code: 'REPAIR_UNCONFIRMED', checkpointId: result.checkpointId };
    }
  }

  async _inspectCheckoutIdentity(rootPath) {
    if (!existsSync(join(rootPath, '.git'))) {
      return { branch: 'main', headCommit: null, isGitRepo: false };
    }
    const [branchRes, headRes] = await Promise.all([
      runGitAsync(rootPath, ['rev-parse', '--abbrev-ref', 'HEAD'], 4_000),
      runGitAsync(rootPath, ['rev-parse', '--verify', 'HEAD'], 4_000),
    ]);
    return {
      branch: branchRes.code === 0 ? branchRes.stdout.trim() || 'HEAD' : 'main',
      headCommit: headRes.code === 0 ? headRes.stdout.trim() || null : null,
      isGitRepo: headRes.code === 0 || branchRes.code === 0,
    };
  }

  /**
   * Lists materialized workspace files safely for `@file` autocomplete and tree navigation,
   * skipping `node_modules`, `.git`, build outputs, and macOS iCloud `SF_DATALESS` stubs.
   */
  listWorkspaceFiles({ maxFiles = 400, forceRefresh = false } = {}) {
    const now = Date.now();
    if (
      !forceRefresh &&
      this._fileListCache.root === this.workspaceRoot &&
      now - this._fileListCache.atMs < 10_000 &&
      (this._fileListCache.complete || this._fileListCache.files.length >= maxFiles)
    ) {
      return this._fileListCache.files.slice(0, maxFiles);
    }

    const scanCap = Math.max(maxFiles, 400);
    const out = [];
    const walk = (dir, depth) => {
      if (out.length >= scanCap || depth > 5) return;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (out.length >= scanCap) break;
        const name = entry.name;
        if (SKIP_SCAN_DIRS.has(name) || name.startsWith('dist-') || name === '.DS_Store') continue;
        if (entry.isSymbolicLink()) continue;

        const full = join(dir, name);
        if (entry.isDirectory()) {
          walk(full, depth + 1);
        } else if (entry.isFile()) {
          if (process.platform === 'darwin') {
            try {
              if (isDatalessStat(lstatSync(full))) continue;
            } catch {
              continue;
            }
          }
          out.push(relative(this.workspaceRoot, full).split('\\').join('/'));
        }
      }
    };

    walk(this.workspaceRoot, 0);
    out.sort((a, b) => a.localeCompare(b));
    this._fileListCache = {
      root: this.workspaceRoot,
      atMs: now,
      files: out,
      complete: out.length < scanCap,
    };
    return out.slice(0, maxFiles);
  }

  /**
   * Gets or creates a persistent logical session for `conversationId` (race-free).
   */
  async ensureSession(conversationId = 'conv_main', { title = null, providerId = 'local-intelligent', modelId = null } = {}) {
    const existing = this.sessions.get(conversationId);
    if (existing) {
      if (title && DEFAULT_TITLES.has(existing.title)) existing.title = title;
      return existing;
    }

    const pending = this._pendingSessions.get(conversationId);
    if (pending) return pending;

    const initPromise = (async () => {
      try {
        const profile = PROVIDER_PROFILES[providerId] || PROVIDER_PROFILES['local-intelligent'];
        const checkoutMeta = await this._inspectCheckoutIdentity(this.workspaceRoot);
        const nowIso = new Date().toISOString();

        const session = {
          sessionId: `sess_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
          conversationId,
          title: title || 'Workspace Thread',
          providerId: profile.providerId,
          modelId: modelId || profile.defaultModelId,
          providerSessionId: null,
          sessionLifecycle: profile.sessionLifecycle,
          supportsLiveMidTurnSteer: profile.supportsLiveMidTurnSteer,
          repoId: `repo_${sha256Hex(this.workspaceRoot).slice(0, 12)}`,
          checkoutPath: this.workspaceRoot,
          branch: checkoutMeta.branch,
          headCommit: checkoutMeta.headCommit,
          contextReferences: [],
          messages: [],
          pendingQueue: [],
          steeringInbox: [],
          activeRun: null,
          checkpointIds: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        this.sessions.set(conversationId, session);
        return session;
      } finally {
        this._pendingSessions.delete(conversationId);
      }
    })();

    this._pendingSessions.set(conversationId, initPromise);
    return initPromise;
  }

  /**
   * Switches model/provider on a persistent session WITHOUT discarding conversation history,
   * repository context, checkpoints, or crystallized `@islx/capability-resolver` capabilities.
   */
  async configureSessionModel(
    conversationId,
    { providerId, modelId: rawModelId = null, reasoningEffort = undefined, fastMode = undefined },
  ) {
    const session = await this.ensureSession(conversationId);
    const modelId =
      typeof rawModelId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,159}$/.test(rawModelId) ? rawModelId : null;
    const profile = PROVIDER_PROFILES[providerId] || {
      providerId,
      label: providerId,
      defaultModelId: modelId || 'custom-model',
      sessionLifecycle: 'stateless-context-managed',
      supportsLiveMidTurnSteer: false,
      billingMode: 'metered-api',
    };
    const previousProvider = session.providerId;
    const previousModel = session.modelId;
    session.providerId = profile.providerId;
    session.modelId = modelId || profile.defaultModelId;
    session.sessionLifecycle = profile.sessionLifecycle;
    session.supportsLiveMidTurnSteer = profile.supportsLiveMidTurnSteer;
    if (reasoningEffort !== undefined) {
      session.reasoningEffort = REASONING_EFFORTS.has(reasoningEffort) ? reasoningEffort : null;
    }
    if (fastMode !== undefined) session.fastMode = fastMode === true;
    const changedLogin =
      previousModel !== session.modelId &&
      (previousModel?.startsWith('login:') || session.modelId?.startsWith('login:'));
    if (previousProvider !== session.providerId || changedLogin) {
      // A -> B -> A must also invalidate replies still in flight for the first A.
      session.resumeOwner = Symbol('provider');
      session.providerSessionId = null;
      session.providerUsage = null;
    }
    session.updatedAt = new Date().toISOString();
    this.eventStream?.emit('session_updated', { session: this.publicSessionView(session) }, { conversationId });
    return this.publicSessionView(session);
  }

  appendMessage(session, message) {
    const entry = {
      messageId: message.messageId || `msg_${randomUUID().replace(/-/g, '').slice(0, 14)}`,
      createdAt: message.createdAt || new Date().toISOString(),
      ...message,
    };
    session.messages.push(entry);
    if (
      !entry.localOnly &&
      entry.role === 'user' &&
      session.messages.filter((m) => !m.localOnly && m.role === 'user').length === 1 &&
      DEFAULT_TITLES.has(session.title)
    ) {
      const text = String(entry.text || '');
      session.title = quickTitle(text) || session.title;
      if (typeof this.titleWriter === 'function') {
        const quick = session.title;
        void Promise.resolve(this.titleWriter(text)).then(
          (better) => {
            if (!better || session.title !== quick) return;
            session.title = better;
            this.eventStream?.emit(
              'session_updated',
              { session: this.publicSessionView(session) },
              { conversationId: session.conversationId },
            );
          },
          () => {},
        );
      }
    }
    session.updatedAt = entry.createdAt;
    return entry;
  }

  updateMessage(session, messageId, patch) {
    const idx = session.messages.findIndex((m) => m.messageId === messageId);
    if (idx < 0) return null;
    session.messages[idx] = { ...session.messages[idx], ...patch };
    session.updatedAt = new Date().toISOString();
    return session.messages[idx];
  }

  /**
   * Explicit mid-turn steering (`queue` | `steer` | `interrupt` | `cancel` | `unqueue`) with zero message loss (Section 8).
   */
  async steerSession(conversationId, { mode, prompt = '', queueId = '', onDispatchQueued = null, starting = false }) {
    const session = await this.ensureSession(conversationId);
    const cleanPrompt = String(prompt || '').trim();

    if (mode === 'unqueue') {
      const before = session.pendingQueue.length;
      session.pendingQueue = session.pendingQueue.filter((q) => q.queueId !== queueId);
      const removed = before - session.pendingQueue.length;
      if (removed) {
        this.eventStream?.emit(
          'session_updated',
          { session: this.publicSessionView(session), action: 'unqueued', queueId },
          { conversationId },
        );
      }
      return { ok: removed > 0, mode: 'unqueue', removed };
    }

    if (mode === 'cancel') {
      const hadActive = Boolean(session.activeRun);
      if (session.activeRun) {
        session.activeRun.cancelledReason = 'Stopped before it finished.';
        session.activeRun.abortController.abort('CANCELLED_BY_USER');
        this.telemetry.cancelledTurnsCount += 1;
      }
      const clearedQueueCount = session.pendingQueue.length + session.steeringInbox.length;
      session.pendingQueue = [];
      session.steeringInbox = [];
      this.eventStream?.emit(
        'session_updated',
        { session: this.publicSessionView(session), action: 'cancelled', clearedQueueCount },
        { conversationId },
      );
      return {
        ok: true,
        mode: 'cancel',
        cancelledActive: hadActive,
        clearedQueueCount,
      };
    }

    if (!cleanPrompt) {
      return { ok: false, code: 'EMPTY_STEER_MESSAGE', reason: 'Provide a non-empty instruction to queue or steer.' };
    }

    // `starting`: a turn of this conversation is under way but its agent is not running yet, so there is nothing to steer.
    if (!session.activeRun && !starting) {
      if (onDispatchQueued) {
        const res = await onDispatchQueued(cleanPrompt);
        return { ok: true, mode: 'dispatched_immediately', execution: res };
      }
      return { ok: true, mode: 'idle_ready' };
    }

    if (mode === 'queue' || !session.activeRun) {
      const queueItem = {
        queueId: `q_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        prompt: cleanPrompt,
        queuedAt: new Date().toISOString(),
      };
      session.pendingQueue.push(queueItem);
      this.eventStream?.emit(
        'session_updated',
        { session: this.publicSessionView(session), action: 'queued', queueItem },
        { conversationId },
      );
      return {
        ok: true,
        mode: 'queue',
        position: session.pendingQueue.length,
        queueItem,
      };
    }

    if (mode === 'steer') {
      this.telemetry.steeredTurnsCount += 1;
      const steerNote = {
        steerId: `st_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        prompt: cleanPrompt,
        injectedAt: new Date().toISOString(),
      };
      if (session.supportsLiveMidTurnSteer) {
        session.steeringInbox.push(steerNote);
        this.eventStream?.emit(
          'agent_status',
          {
            phase: 'steering_applied',
            label: 'Steering instruction queued for next safe checkpoint',
            steerNote,
          },
          { requestId: session.activeRun.requestId, conversationId },
        );
        return {
          ok: true,
          mode: 'steer',
          delivery: 'live_safe_checkpoint',
          providerLimitation: null,
          steerNote,
        };
      }

      session.pendingQueue.unshift({
        queueId: steerNote.steerId,
        prompt: cleanPrompt,
        queuedAt: steerNote.injectedAt,
        fromSteerFallback: true,
      });
      this.eventStream?.emit(
        'session_updated',
        {
          session: this.publicSessionView(session),
          action: 'steer_queued_for_cli_provider',
          providerLimitation: `${session.providerId} runs single-shot CLI turns; steering instruction prioritized immediately after current step.`,
        },
        { conversationId },
      );
      return {
        ok: true,
        mode: 'steer',
        delivery: 'prioritized_post_turn',
        providerLimitation: 'Provider does not support live mid-request injection; prioritized immediately next.',
        steerNote,
      };
    }

    if (mode === 'interrupt') {
      const interruptedRequestId = session.activeRun.requestId;
      session.activeRun.cancelledReason = 'Interrupted by new user direction';
      session.activeRun.abortController.abort('INTERRUPTED_BY_USER');
      this.telemetry.cancelledTurnsCount += 1;
      session.pendingQueue.unshift({
        queueId: `int_${randomUUID().replace(/-/g, '').slice(0, 10)}`,
        prompt: cleanPrompt,
        queuedAt: new Date().toISOString(),
        fromInterrupt: true,
      });
      this.eventStream?.emit(
        'session_updated',
        { session: this.publicSessionView(session), action: 'interrupted_and_requeued' },
        { conversationId },
      );
      return {
        ok: true,
        mode: 'interrupt',
        interruptedRequestId,
      };
    }

    return { ok: false, code: 'UNSUPPORTED_STEER_MODE', reason: `Unsupported mode "${mode}".` };
  }

  /**
   * Executes an interactive persistent coding/inspection turn directly against the active checkout
   * (`0` worktree creations, `0` dependency copies, `0` status polling).
   */
  async executeInteractiveTurn({
    conversationId = 'conv_main',
    requestId,
    prompt,
    fileRefs = [],
    proposedEdits = null,
    proposedDeletions = null,
    proposedCommand = null,
    externalSideEffects = [],
    untrustedToolOutputs = null,
    taintedContext = false,
    taintReason = null,
    approvalGrant = null,
    hybridEvidence = null,
    acceptNativeEdits = false,
    localCheck = null,
    customRunner = null,
    onDrainNext = null,
    agentNote = '',
    openingStep = null,
    retryIds = null,
    editContext = null,
  }) {
    const session = await this.ensureSession(conversationId);

    // Prevent concurrent interactive turns on the same session from clobbering `activeRun`.
    if (session.activeRun && !localCheck) {
      return {
        ok: false,
        status: 'SESSION_BUSY',
        code: 'CONCURRENT_TURN_REJECTED',
        reason: `Session already has an active run (${session.activeRun.requestId}). Use steer or queue instead.`,
        activeRequestId: session.activeRun.requestId,
        toolCalls: [],
        tokensUsed: 0,
      };
    }

    const turnRoot = this.workspaceRoot;
    const turnProviderId = session.providerId;
    const turnModelId = session.modelId;
    const resumeOwner = session.resumeOwner;
    let resolvedProviderId = localCheck ? 'local-intelligent' : turnProviderId;
    let resolvedModelId = localCheck ? null : turnModelId;
    const abortController = new AbortController();
    const runToken = Symbol(requestId || 'interactive-run');

    // Attach `activeRun` for standalone `localCheck` turns too so `steerSession('cancel')` can cancel them,
    // without overwriting an already-running interactive turn.
    if (!session.activeRun) {
      session.activeRun = {
        runToken,
        requestId,
        startedAt: new Date().toISOString(),
        mode: 'interactive',
        abortController,
        cancelledReason: null,
      };
    }
    this.telemetry.interactiveTurnsExecuted += 1;

    // Canonicalize and bound pinned context references
    for (const ref of fileRefs) {
      const contained = resolveContainedWorkspacePath(turnRoot, ref);
      const normalizedRef = contained.inside && contained.relPath ? contained.relPath : String(ref);
      if (!session.contextReferences.includes(normalizedRef)) {
        session.contextReferences.push(normalizedRef);
        if (session.contextReferences.length > MAX_PINNED_CONTEXT_REFS) {
          session.contextReferences.shift();
        }
      }
    }

    const toolCalls = [];
    const modifiedRelPaths = [];
    const appliedSteerNotes = [];
    let checkpointId = null;
    let rolledBack = false;
    let tokensUsed = 0;
    let cachedTokens = 0;
    let turnUsage = null;
    let nativeEdits = null;
    let savings = null;
    let planUsage = null;
    let planUsageBefore = null;
    let modelInvoked = false;
    let assistantText = '';

    const getCancelReason = () =>
      (session.activeRun?.runToken === runToken && session.activeRun.cancelledReason) || 'Execution cancelled';

    const drainLiveSteering = () => {
      if (localCheck || session.steeringInbox.length === 0) return [];
      const notes = session.steeringInbox.splice(0, session.steeringInbox.length);
      appliedSteerNotes.push(...notes);
      return notes;
    };

    const rollbackEdits = (actor) => {
      if (!checkpointId || rolledBack) return null;
      rolledBack = true;
      this.recoveryEngine.finalizeCheckpoint(checkpointId, { appliedToCheckout: false });
      return this.recoveryEngine.executeRollback(checkpointId, { actor });
    };

    const emitStatus = (phase, label) => {
      this.eventStream?.emit('agent_status', { phase, label, mode: 'interactive' }, { requestId, conversationId });
    };

    const emitToolStart = (toolId, toolName, args) => {
      this.eventStream?.emit('tool_invocation', { toolId, toolName, args }, { requestId, conversationId });
    };

    const emitToolDone = (toolId, toolName, summary, durationMs, ok = true) => {
      this.eventStream?.emit('tool_completion', { toolId, toolName, summary, durationMs, ok }, { requestId, conversationId });
    };

    try {
      emitStatus('inspecting_workspace', 'Inspecting workspace');

      // 1. Read any referenced `@file` targets under Flow Mode boundary + prompt-injection taint check
      const inspectedSnippets = [];
      if (Array.isArray(untrustedToolOutputs)) {
        for (const rawToolOut of untrustedToolOutputs) {
          const inj = inspectUntrustedContentForInjection(
            typeof rawToolOut === 'string' ? rawToolOut : JSON.stringify(rawToolOut),
            'tool_output',
          );
          if (inj.injectionDetected) {
            taintedContext = true;
            taintReason = `Prompt-injection pattern (${inj.matchedRules.join(', ')}) detected inside untrusted tool output`;
          }
        }
      }

      for (const ref of fileRefs.slice(0, 8)) {
        if (abortController.signal.aborted) break;
        const toolId = `tc_${toolCalls.length + 1}`;
        const tTool0 = performance.now();
        emitToolStart(toolId, 'read_file', { path: ref });

        const auth = this.flowAuthority.evaluateBoundary({
          operation: 'filesystem.read',
          targetResource: ref,
          taintedContext,
          taintReason,
          requestId,
          conversationId,
        });
        if (!auth.allowed) {
          const dt = Number((performance.now() - tTool0).toFixed(3));
          toolCalls.push({
            toolId,
            name: 'read_file',
            target: ref,
            ok: false,
            status: auth.status,
            code: auth.code,
            durationMs: dt,
          });
          emitToolDone(toolId, 'read_file', `Blocked (${auth.code})`, dt, false);
          if (auth.status === 'APPROVAL_REQUIRED') {
            return {
              ok: false,
              status: 'APPROVAL_REQUIRED',
              approvalRequired: auth.approvalCard,
              toolCalls,
              tokensUsed: 0,
            };
          }
          continue;
        }

        const contained = resolveContainedWorkspacePath(turnRoot, ref);
        if (contained.inside && contained.absPath && existsSync(contained.absPath)) {
          let st;
          try {
            st = statSync(contained.absPath);
          } catch {
            st = null;
          }
          if (st?.isFile() && !isDatalessStat(st) && st.size <= 256_000) {
            const content = readFileSync(contained.absPath, 'utf8');
            const inj = inspectUntrustedContentForInjection(content, `file:${contained.relPath}`);
            if (inj.injectionDetected) {
              taintedContext = true;
              taintReason = `Prompt-injection pattern (${inj.matchedRules.join(', ')}) detected inside ${contained.relPath}`;
            }
            const lineCount = content.split('\n').length;
            inspectedSnippets.push({ relPath: contained.relPath, lines: lineCount, preview: content.slice(0, 2400) });
            const dt = Number((performance.now() - tTool0).toFixed(3));
            toolCalls.push({
              toolId,
              name: 'read_file',
              target: contained.relPath,
              ok: true,
              linesRead: lineCount,
              injectionFlagged: inj.injectionDetected,
              durationMs: dt,
            });
            emitToolDone(toolId, 'read_file', `Read ${contained.relPath} (${lineCount} lines)`, dt, true);
            continue;
          }
        }
        const dt = Number((performance.now() - tTool0).toFixed(3));
        toolCalls.push({ toolId, name: 'read_file', target: ref, ok: false, code: 'UNREADABLE_OR_SKIPPED', durationMs: dt });
        emitToolDone(toolId, 'read_file', `Skipped ${ref} (missing, dataless, or >256KB)`, dt, false);
      }

      if (inspectedSnippets.length && !proposedEdits?.length && !proposedDeletions?.length) {
        void warmWorkspace(
          turnRoot,
          inspectedSnippets.map((s) => s.relPath),
        ).catch(() => {});
      }

      // Safe checkpoint: consume any live steering notes arrived during inspection
      drainLiveSteering();

      if (abortController.signal.aborted) {
        const reason = getCancelReason();
        this.eventStream?.emit('execution_cancelled', { reason }, { requestId, conversationId });
        return {
          ok: false,
          status: 'CANCELLED',
          reason,
          toolCalls,
          tokensUsed,
        };
      }

      // 2. Check shell command boundary if a command was requested
      if (proposedCommand) {
        const authCmd = this.flowAuthority.evaluateBoundary({
          operation: 'shell.exec',
          targetResource: proposedCommand,
          approvalGrant,
          taintedContext,
          taintReason,
          requestId,
          conversationId,
        });
        if (!authCmd.allowed) {
          if (authCmd.status === 'APPROVAL_REQUIRED') {
            return {
              ok: false,
              status: 'APPROVAL_REQUIRED',
              approvalRequired: authCmd.approvalCard,
              toolCalls,
              tokensUsed,
            };
          }
          return {
            ok: false,
            status: 'AUTHORITY_DENIED',
            code: authCmd.code,
            reason: authCmd.reason,
            toolCalls,
            tokensUsed,
          };
        }
      }

      // 3. Validate the entire proposal as a single in-memory change.
      let precheck = null;
      const applyProposals = async (writes, deletions) => {
        const prepared = this.#prepareEdits(
          writes ?? [],
          deletions ?? [],
          { approvalGrant, taintedContext, taintReason, requestId, conversationId },
          turnRoot,
        );
        if (!prepared.ok) return prepared;
        emitStatus('updating_files', 'Checking scoped workspace changes');
        const started = performance.now();
        const calls = prepared.edits.map(({ path, after }, index) => {
          const toolId = `tc_${toolCalls.length + index + 1}`;
          const name = after === null ? 'delete_file' : 'write_file';
          emitToolStart(toolId, name, { path });
          return { toolId, name, target: path };
        });
        const result = await this.#applyCheckoutBatch(
          prepared,
          {
            requestId,
            conversationId,
            actor: session.providerId,
            summary: String(prompt || '').slice(0, 140),
            externalSideEffects: Array.isArray(externalSideEffects) ? externalSideEffects : [],
          },
          { signal: abortController.signal, targetRoot: turnRoot },
        );
        precheck = result.precheck;
        const durationMs = Number((performance.now() - started).toFixed(3));
        for (const call of calls) {
          const { toolId, name, target } = call;
          const operation = name === 'delete_file' ? 'delete' : 'write';
          toolCalls.push({
            ...call,
            ok: result.ok,
            durationMs,
            ...(result.ok ? {} : { code: result.code, status: result.status }),
          });
          if (result.ok) {
            modifiedRelPaths.push(target);
            this.eventStream?.emit(
              'file_modified',
              { relPath: target, operation, appliedToCheckout: true },
              { requestId, conversationId },
            );
          }
          emitToolDone(
            toolId,
            name,
            result.ok ? `${operation === 'delete' ? 'Deleted' : 'Updated'} ${target}` : result.reason,
            durationMs,
            result.ok,
          );
        }
        if (result.ok) {
          checkpointId = result.checkpointId;
          rolledBack = false;
        } else if (precheck) {
          this.eventStream?.emit(
            'verification_result',
            { verification: precheck, checkpointId: null },
            { requestId, conversationId },
          );
        }
        return result;
      };

      if (proposedEdits?.length || proposedDeletions?.length) {
        const result = await applyProposals(proposedEdits, proposedDeletions);
        if (!result.ok) return { ...result, refusedBeforeProvider: true, taintedContext, toolCalls, tokensUsed };
      }

      // 4. Invoke external/custom model provider if bound, or synthesize grounded local workspace response
      const runner = localCheck ? customRunner : customRunner || this.providerExecutor;
      if (localCheck && typeof runner !== 'function') throw new Error('Local check unavailable.');
      if (typeof runner === 'function') {
        if (localCheck) emitStatus('running_checks', 'Checking repository locally');
        else emitStatus('reasoning', `Reasoning with ${session.modelId}`);
        const usage = localCheck ? null : session.providerUsage;
        const freshThreshold =
          session.providerId === 'skimmer' ? SKIMMER_FRESH_THREAD_CONTEXT : FRESH_THREAD_CONTEXT;
        const staleContext =
          session.providerSessionId &&
          usage?.sessionId === session.providerSessionId &&
          Number.isSafeInteger(usage.lastContext) && usage.lastContext > freshThreshold
            ? Number(usage.lastContext)
            : 0;
        const resumeId = staleContext ? null : session.providerSessionId;
        if (staleContext) {
          const toolId = `handoff_${requestId}`;
          const target = `Fresh ${session.providerId === 'skimmer' ? 'Agent SKIM1.0' : session.providerId === 'bloody-skimmer' ? 'Bloody SKIM1.0' : session.providerId} thread, context was ${Math.round(staleContext / 1000)}k tokens`;
          const output = `The agent's thread had grown to ${staleContext.toLocaleString()} tokens, which it re-sends on every model call. SkimpCode started a fresh thread and handed over the conversation so far instead.`;
          toolCalls.push({ toolId, name: 'Handoff', target, ok: true, source: 'islx', at: 0, output });
          this.eventStream?.emit(
            'tool_completion',
            { toolId, toolName: 'Handoff', target, at: 0, ok: true, summary: 'Done', output },
            { requestId, conversationId },
          );
        }

        if (openingStep && !localCheck) {
          const toolId = `opening_${requestId}`;
          const { name, target, output = '' } = openingStep;
          toolCalls.push({ toolId, name, target, ok: true, source: 'islx', at: 0, output });
          this.eventStream?.emit(
            'tool_completion',
            { toolId, toolName: name, target, at: 0, ok: true, summary: 'Done', output },
            { requestId, conversationId },
          );
        }

        const providerToolsById = new Map();
        let providerOut = null;
        try {
          if (!localCheck && (session.resumeOwner !== resumeOwner || session.modelId !== turnModelId)) {
            throw Object.assign(new Error('Agent changed before dispatch. Retry with the selected agent.'), {
              code: 'AGENT_CHANGED',
            });
          }
          const note = !localCheck && agentNote ? `\n\n${agentNote}` : '';
          const changes = !localCheck && !resumeId && !taintedContext ? editContext?.() : '';
          const history = retryIds?.size ? session.messages.filter(m => !retryIds.has(m.requestId)) : session.messages;
          const freshPrompt = localCheck ? prompt : withHandoff(history, requestId, prompt, changes) + note;
          providerOut = await runner({
            prompt: resumeId && !localCheck ? prompt + note : freshPrompt,
            request: prompt,
            freshPrompt,
            steeredInstructions: appliedSteerNotes.map((s) => s.prompt),
            drainSteeredInstructions: () => drainLiveSteering().map((s) => s.prompt),
            session: localCheck
              ? undefined
              : {
                  ...this.publicSessionView(session),
                  providerSessionId: resumeId,
                  messages: providerHistory(history),
                },
            inspectedSnippets,
            hybridEvidence,
            modifiedRelPaths,
            signal: abortController.signal,
            onTool: (tool) => {
              if (!tool || !tool.id) return;
              let rec = providerToolsById.get(tool.id);
              if (!rec && (tool.name || !tool.done)) {
                rec = {
                  toolId: tool.id,
                  name: tool.name || 'tool',
                  target: tool.target || '',
                  ok: tool.ok !== false,
                  source: 'provider',
                  at: assistantText.length,
                  startedAt: Date.now(),
                };
                providerToolsById.set(tool.id, rec);
                toolCalls.push(rec);
              } else if (rec && tool.target && (!rec.target || rec.name === 'Model' || rec.name === 'Thought')) {
                // Auto's Model step is corrected when another model ends up answering. A thought grows while the agent thinks.
                rec.target = tool.target;
              }
              const preview = {
                ...(tool.diff ? { diff: tool.diff } : {}),
                ...(Array.isArray(tool.todos) ? { todos: tool.todos } : {}),
              };
              if (rec) Object.assign(rec, preview);
              if (tool.done) {
                const output = typeof tool.output === 'string' && tool.output ? tool.output : undefined;
                const durationMs = typeof tool.durationMs === 'number' ? tool.durationMs : rec ? Date.now() - rec.startedAt : undefined;
                if (rec) Object.assign(rec, { ok: tool.ok !== false, durationMs, ...(output ? { output } : {}) });
                this.eventStream?.emit(
                  'tool_completion',
                  {
                    toolId: tool.id,
                    toolName: tool.name || rec?.name || 'tool',
                    target: tool.target || rec?.target || '',
                    at: rec?.at ?? assistantText.length,
                    summary: tool.summary || 'Done',
                    ok: tool.ok !== false,
                    durationMs,
                    ...(output ? { output } : {}),
                    ...preview,
                  },
                  { requestId, conversationId },
                );
              } else {
                this.eventStream?.emit(
                  'tool_activity',
                  {
                    toolId: tool.id,
                    toolName: tool.name || rec?.name || 'tool',
                    target: tool.target || rec?.target || '',
                    at: rec?.at ?? assistantText.length,
                    ...preview,
                  },
                  { requestId, conversationId },
                );
                if (rec?.name !== 'Thought') emitStatus('tool', `${tool.name || rec?.name || 'tool'}${tool.target ? ` ${tool.target}` : ''}`);
              }
            },
            onUsage: (live) => {
              if (live && typeof live === 'object') {
                turnUsage = live;
                this.eventStream?.emit('turn_usage', { usage: live }, { requestId, conversationId });
              }
            },
            onDelta: (delta) => {
              const chunk = String(delta || '');
              if (!chunk) return;
              assistantText += chunk;
              this.eventStream?.emit('model_output', { delta: chunk, modelId: resolvedModelId }, { requestId, conversationId });
            },
          });

          if (!providerOut) throw new Error('Provider returned no result.');
          if (abortController.signal.aborted) throw new Error('Provider turn cancelled.');
          const failed = [providerOut, providerOut.output].find(providerFailed);
          if (failed) {
            const reason =
              failed.reason ||
              failed.message ||
              failed.error?.message ||
              (typeof failed.error === 'string' && failed.error) ||
              failed.status ||
              'Provider execution failed.';
            throw Object.assign(new Error(reason), { code: failed.code || 'PROVIDER_FAILED' });
          }
        } catch (err) {
          const report = providerOut ?? err;
          const nested = providerFailed(providerOut?.output) ? providerOut.output : null;
          const usage = report?.usage ?? nested?.usage;
          if (usage && typeof usage === 'object') turnUsage = usage;
          tokensUsed =
            tokenCount(report?.tokensUsed) ||
            tokenCount(report?.metrics?.tokensUsed) ||
            tokenCount(nested?.tokensUsed) ||
            tokenCount(nested?.metrics?.tokensUsed) ||
            tokenCount(turnUsage?.input) +
              tokenCount(turnUsage?.output) +
              tokenCount(turnUsage?.cacheRead) +
              tokenCount(turnUsage?.cacheWrite);
          cachedTokens = Math.min(
            tokensUsed,
            tokenCount(report?.cachedTokens) || tokenCount(nested?.cachedTokens) || tokenCount(turnUsage?.cacheRead),
          );
          if (abortController.signal.aborted) {
            const rb = rollbackEdits('cancellation-guard');
            const reason = getCancelReason();
            this.eventStream?.emit(
              'execution_cancelled',
              { reason, rollbackId: rb?.rollbackId || null, checkpointId },
              { requestId, conversationId },
            );
            return {
              ok: false,
              status: 'CANCELLED',
              reason,
              text: assistantText,
              rollback: rb,
              receipt: rb?.receipt || null,
              checkpointId,
              toolCalls,
              tokensUsed,
              cachedTokens,
              usage: turnUsage,
            };
          }
          const rollback = rollbackEdits('error-guard');
          throw Object.assign(new Error(err?.message || String(err), { cause: err }), {
            code: err?.code || 'PROVIDER_FAILED',
            tokensUsed,
            cachedTokens,
            usage: turnUsage,
            editVerification: err?.editVerification,
            modelId: err?.modelId,
            modelInvoked: tokensUsed > 0 || report?.modelInvoked === true,
            toolCalls,
            partialText: assistantText.trim(),
            checkpointId,
            rollback,
          });
        }

        if (providerOut) {
          nativeEdits = acceptNativeEdits ? (providerOut.editVerification ?? null) : null;
          modelInvoked = Boolean(providerOut.modelInvoked ?? true);
          tokensUsed = Number(providerOut.tokensUsed || 0);
          cachedTokens = Math.min(tokensUsed, Number(providerOut.cachedTokens || 0));
          if (providerOut.usage && typeof providerOut.usage === 'object') turnUsage = providerOut.usage;
          if (providerOut.providerId) resolvedProviderId = providerOut.providerId;
          if (providerOut.modelId) resolvedModelId = providerOut.modelId;
          planUsage = providerOut.planUsage ?? null;
          planUsageBefore = providerOut.planUsageBefore ?? null;
          const calls = Array.isArray(providerOut.calls) ? providerOut.calls : [];
          // Compare every measured input with the old context. Later calls can
          // grow beyond it and eat into the saving from the first call.
          const avoided = staleContext && modelInvoked && calls.length &&
            calls.every(n => Number.isSafeInteger(n) && n > 0)
            ? calls.reduce((total, n) => total + staleContext - n, 0) : 0;
          if (Number.isSafeInteger(avoided) && avoided > 0) {
            savings = {
              tokens: avoided,
              reason: 'fresh-thread',
              fromContext: staleContext,
              calls: calls.length,
            };
          }
          if (Array.isArray(providerOut.toolOutputs)) {
            for (const rawToolOut of providerOut.toolOutputs) {
              const inj = inspectUntrustedContentForInjection(
                typeof rawToolOut === 'string' ? rawToolOut : JSON.stringify(rawToolOut),
                'provider_tool_output',
              );
              if (inj.injectionDetected) {
                taintedContext = true;
                taintReason = `Prompt-injection pattern (${inj.matchedRules.join(', ')}) detected inside tool output`;
              }
            }
          }
          if (providerOut.proposedEdits?.length || providerOut.proposedDeletions?.length) {
            if (checkpointId || providerOut.proposedCommand) {
              const rollback = rollbackEdits('error-guard');
              return {
                ok: false,
                status: 'UNVERIFIED',
                code: 'SEPARATE_EDIT_BATCH_REQUIRED',
                reason: 'Submit the file changes together as one batch without a separate command.',
                checkpointId,
                rollback,
                toolCalls,
                tokensUsed,
                cachedTokens,
                usage: turnUsage,
              };
            }
            const result = await applyProposals(providerOut.proposedEdits, providerOut.proposedDeletions);
            if (!result.ok) {
              return {
                ...result,
                taintedContext,
                toolCalls,
                tokensUsed,
                cachedTokens,
                usage: turnUsage,
                ...(result.approvalRequired && {
                  providerProposal: structuredClone({
                    proposedEdits: providerOut.proposedEdits,
                    proposedDeletions: providerOut.proposedDeletions,
                  }),
                }),
              };
            }
          }
          if (providerOut.proposedCommand) {
            const auth = this.flowAuthority.evaluateBoundary({
              operation: 'shell.exec',
              targetResource: providerOut.proposedCommand,
              taintedContext,
              taintReason,
              requestId,
              conversationId,
            });
            if (!auth.allowed) {
              return {
                ok: false,
                status: auth.status === 'APPROVAL_REQUIRED' ? auth.status : 'AUTHORITY_DENIED',
                code: auth.code,
                reason: auth.reason,
                approvalRequired: auth.approvalCard,
                checkpointId,
                rollback: rollbackEdits('error-guard'),
                taintedContext,
                toolCalls,
                tokensUsed,
                cachedTokens,
                usage: turnUsage,
              };
            }
          }
          if (!localCheck && this.workspaceRoot === turnRoot && session.resumeOwner === resumeOwner &&
              !abortController.signal.aborted && session.activeRun?.runToken === runToken) {
            if (providerOut.providerSessionId) {
              if (session.providerSessionId !== providerOut.providerSessionId) session.providerUsage = null;
              session.providerSessionId = providerOut.providerSessionId;
            }
            if (providerOut.providerUsage) session.providerUsage = providerOut.providerUsage;
          }
          if (typeof providerOut.text === 'string' && !assistantText) {
            assistantText = providerOut.text;
            this.eventStream?.emit(
              'model_output',
              { delta: assistantText, modelId: resolvedModelId },
              { requestId, conversationId },
            );
          }
        }
      } else {
        // Deterministic / local workspace synthesis (0 fabricated tokens)
        const parts = [];
        if (hybridEvidence?.summary) {
          parts.push(hybridEvidence.summary);
        }
        if (inspectedSnippets.length > 0) {
          parts.push(
            `Inspected ${inspectedSnippets
              .map((s) => `[${s.relPath}](file://${join(turnRoot, s.relPath)}#L1-L${Math.min(s.lines, 40)}) (${s.lines} lines)`)
              .join(', ')}.`,
          );
        }
        if (modifiedRelPaths.length > 0) {
          parts.push(
            `Applied ${modifiedRelPaths.length} scoped change${modifiedRelPaths.length === 1 ? '' : 's'} directly in active checkout: ${modifiedRelPaths.map((p) => `\`${p}\``).join(', ')}.`,
          );
        }
        if (!parts.length) {
          return {
            ok: false,
            status: 'ABSTAINED',
            code: 'NO_EXECUTION_PATH',
            reason: 'No local action answered the request. Select a provider to continue.',
            tokensUsed: 0,
            modelInvoked: false,
            toolCalls,
          };
        }
        assistantText = parts.join('\n\n');
        this.eventStream?.emit(
          'model_output',
          { delta: assistantText, modelId: session.modelId },
          { requestId, conversationId },
        );
      }

      if (abortController.signal.aborted) {
        const rb = rollbackEdits('cancellation-guard');
        const reason = getCancelReason();
        this.eventStream?.emit(
          'execution_cancelled',
          { reason, rollbackId: rb?.rollbackId || null, checkpointId },
          { requestId, conversationId },
        );
        return {
          ok: false,
          status: 'CANCELLED',
          reason,
          text: assistantText,
          rollback: rb,
          receipt: rb?.receipt || null,
          checkpointId,
          toolCalls,
          tokensUsed,
          cachedTokens,
          usage: turnUsage,
        };
      }

      if (!checkpointId && Array.isArray(externalSideEffects) && externalSideEffects.length > 0) {
        checkpointId = this.recoveryEngine.beginCheckpoint({
          requestId,
          conversationId,
          actor: session.providerId,
          summary: String(prompt || '').slice(0, 140),
          targetPaths: [],
          externalSideEffects,
        });
      }

      // 5. Incremental deterministic static verification on modified files (0 LLM tokens)
      let verification = nativeEdits ? { nativeEdits } : null;
      if (nativeEdits) {
        this.eventStream?.emit('verification_result', { verification, checkpointId }, { requestId, conversationId });
      }
      if (modifiedRelPaths.length > 0) {
        emitStatus('running_checks', 'Running incremental VibeCheck static analysis');
        verification = {
          ...verification,
          ...runIncrementalStaticCheckOnFiles(turnRoot, modifiedRelPaths),
          precheck,
        };
        this.eventStream?.emit('verification_result', { verification, checkpointId }, { requestId, conversationId });
      }

      let checkpoint = null;
      if (checkpointId && !rolledBack) {
        checkpoint = this.recoveryEngine.finalizeCheckpoint(checkpointId, {
          verification,
          appliedToCheckout: true,
        });
        session.checkpointIds.push(checkpointId);
      }

      return {
        ok: true,
        status: 'EXECUTED',
        mode: 'interactive',
        sessionId: session.sessionId,
        providerId: resolvedProviderId,
        modelId: resolvedModelId,
        sessionLifecycle: session.sessionLifecycle,
        text: assistantText,
        toolCalls,
        modifiedRelPaths,
        checkpoint,
        verification,
        taintedContext,
        appliedSteerNotes,
        tokensUsed,
        cachedTokens,
        usage: turnUsage,
        savings,
        planUsage,
        planUsageBefore,
        modelInvoked,
      };
    } finally {
      if (session.activeRun?.runToken === runToken) {
        session.activeRun = null;
      }

      // Zero message loss guarantee: any live steer notes that arrived too late for the
      // runner to consume are promoted to the front of pendingQueue.
      if (!localCheck && session.steeringInbox.length > 0) {
        const lateSteers = session.steeringInbox.splice(0, session.steeringInbox.length).map((s) => ({
          queueId: s.steerId,
          prompt: s.prompt,
          queuedAt: s.injectedAt,
          fromLateSteer: true,
        }));
        session.pendingQueue.unshift(...lateSteers);
      }

      if (!this.closed && !session.activeRun && session.pendingQueue.length > 0 && typeof onDrainNext === 'function') {
        const nextItem = session.pendingQueue.shift();
        this.telemetry.queuedMessagesDelivered += 1;
        this.eventStream?.emit(
          'session_updated',
          { session: this.publicSessionView(session), action: 'dequeued', queueItem: nextItem },
          { conversationId: session.conversationId },
        );
        queueMicrotask(() => {
          void onDrainNext(nextItem);
        });
      }
    }
  }

  /**
   * Launches an explicitly ISOLATED background worker (creating a Git worktree when inside a Git repo,
   * or an isolated staging directory otherwise) so parallel/background tasks never touch the interactive checkout.
   */
  async launchIsolatedBackgroundTask({
    conversationId = 'conv_main',
    requestId,
    prompt,
    proposedEdits = [],
    proposedDeletions = [],
    approvalGrant = null,
    taintedContext = false,
    taintReason = null,
  }) {
    const checkoutRoot = this.workspaceRoot;
    const workspaceBinding = physicalWorkspaceBinding(checkoutRoot);
    const prepared = this.#prepareEdits(
      proposedEdits,
      proposedDeletions,
      { requestId, conversationId, approvalGrant, taintedContext, taintReason },
      checkoutRoot,
    );
    if (!prepared.ok) return prepared;

    const workerId = `bg_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    this.telemetry.isolatedRunsExecuted += 1;

    const checkoutMeta = await this._inspectCheckoutIdentity(checkoutRoot);
    const isolatedRoot = join(this.stateDir, 'isolated-workers', workerId);
    mkdirSync(dirname(isolatedRoot), { recursive: true });

    let usedGitWorktree = false;
    let linkedNodeModules = false;
    const branchName = `islx-isolated/${workerId}`;

    if (checkoutMeta.isGitRepo && checkoutMeta.headCommit) {
      const addRes = await runGitAsync(checkoutRoot, [
        '-c',
        'core.hooksPath=/dev/null',
        'worktree',
        'add',
        '-b',
        branchName,
        isolatedRoot,
        checkoutMeta.headCommit,
      ]);
      if (addRes.code === 0) {
        usedGitWorktree = true;
        this.telemetry.isolatedWorktreesCreated += 1;
      }
    }

    if (!usedGitWorktree) {
      mkdirSync(isolatedRoot, { recursive: true });
    }

    // Zero-copy symlink to root node_modules so isolated TypeScript/LSP prechecks resolve imports
    const srcNodeModules = join(checkoutRoot, 'node_modules');
    const dstNodeModules = join(isolatedRoot, 'node_modules');
    if (existsSync(srcNodeModules) && !existsSync(dstNodeModules)) {
      try {
        symlinkSync(srcNodeModules, dstNodeModules, process.platform === 'win32' ? 'junction' : 'dir');
        linkedNodeModules = true;
      } catch {
        // Non-fatal fallback if filesystem disallows symlinks
      }
    }

    const changedFiles = prepared.edits.map(({ path, after }) => ({ relPath: path, isolatedContent: after }));
    const baselineHashes = Object.fromEntries(
      prepared.edits.map(({ path, before }) => [path, before === null ? null : sha256Hex(before)]),
    );
    const workerRecord = {
      workerId,
      requestId,
      conversationId,
      prompt,
      checkoutRoot,
      workspaceBinding,
      taintedContext,
      taintReason,
      isolatedRoot,
      linkedNodeModules,
      branchName: usedGitWorktree ? branchName : null,
      usedGitWorktree,
      baseCommit: checkoutMeta.headCommit,
      baselineHashes,
      changedFiles,
      appliedToCheckout: false,
      status: 'READY_TO_REVIEW',
      createdAt: new Date().toISOString(),
    };

    const paths = changedFiles.map((c) => c.relPath);
    try {
      let precheck = null;
      if (paths.length) {
        const staged = prepared.edits.map(({ path, after }) => ({
          path,
          after,
          before: readEditText(isolatedRoot, path),
        }));
        await warmWorkspace(isolatedRoot, paths);
        const result = await checkAndApply(isolatedRoot, staged, prepared.checkAuthority);
        if (!result.ok) return result;
        precheck = result.precheck;
      }
      workerRecord.verification = { ...runIncrementalStaticCheckOnFiles(isolatedRoot, paths), precheck };
    } catch (error) {
      return refusedEdit(error);
    } finally {
      await closeWorkspace(isolatedRoot);
      if (!workerRecord.verification) await this.#cleanupWorker(workerRecord);
    }

    this.#pruneRetainedWorkers();
    this.isolatedWorkers.set(workerId, workerRecord);
    this.eventStream?.emit(
      'diff_available',
      {
        workerId,
        requestId,
        conversationId,
        appliedToCheckout: false,
        files: changedFiles.map((f) => ({ relPath: f.relPath, status: 'isolated_pending_apply' })),
      },
      { requestId, conversationId },
    );

    return workerRecord;
  }

  /**
   * Safely promotes an isolated background worker's changes into the interactive checkout ONLY
   * when no conflicting interactive/user modifications occurred on the same files.
   */
  async applyIsolatedWorker(workerId, { approvalGrant = null, signal } = {}) {
    const worker = this.isolatedWorkers.get(workerId);
    if (!worker) {
      return { ok: false, code: 'WORKER_NOT_FOUND', reason: `Unknown isolated worker "${workerId}".` };
    }
    if (worker.appliedToCheckout) {
      return { ok: false, code: 'ALREADY_APPLIED', reason: 'Isolated worker changes were already applied.' };
    }

    if (!worker.workspaceBinding || worker.workspaceBinding !== physicalWorkspaceBinding(this.workspaceRoot)) {
      return {
        ok: false,
        status: 'STALE',
        code: 'STALE_WORKSPACE',
        reason: 'The original workspace is no longer active.',
      };
    }

    const writes = [];
    const deletions = [];
    for (const { relPath, isolatedContent } of worker.changedFiles) {
      if (isolatedContent === null) deletions.push(relPath);
      else writes.push({ path: relPath, content: isolatedContent });
    }
    const { requestId, conversationId, taintedContext, taintReason } = worker;
    const prepared = this.#prepareEdits(
      writes,
      deletions,
      { requestId, conversationId, approvalGrant, taintedContext, taintReason, promotion: true },
      this.workspaceRoot,
    );
    if (!prepared.ok) return prepared;

    const divergedFiles = prepared.edits
      .filter(({ path, before }) => (before === null ? null : sha256Hex(before)) !== worker.baselineHashes[path])
      .map((edit) => edit.path);
    if (divergedFiles.length) {
      return {
        ok: false,
        status: 'STALE',
        code: 'BACKGROUND_CONFLICT_WITH_INTERACTIVE_WORK',
        reason: `Refusing to overwrite interactive edits on: ${divergedFiles.join(', ')}`,
        divergedFiles,
      };
    }

    const result = await this.#applyCheckoutBatch(
      prepared,
      {
        requestId,
        conversationId,
        actor: `isolated:${workerId}`,
        summary: `Applied isolated worker: ${String(worker.prompt || '').slice(0, 100)}`,
      },
      { mode: 'isolated', signal, targetRoot: this.workspaceRoot },
    );
    if (!result.ok) return result;

    const appliedFiles = prepared.edits.map((edit) => edit.path);
    const verification = {
      ...runIncrementalStaticCheckOnFiles(this.workspaceRoot, appliedFiles),
      precheck: result.precheck,
    };
    const checkpoint = this.recoveryEngine.finalizeCheckpoint(result.checkpointId, {
      verification,
      appliedToCheckout: true,
    });
    worker.appliedToCheckout = true;
    worker.status = 'APPLIED';
    // Release heavy in-memory file payload buffers after promotion
    worker.changedFiles = worker.changedFiles.map(({ relPath }) => ({ relPath, isolatedContent: undefined }));
    await this.cleanupIsolatedWorkerWorktree(workerId);
    return { ok: true, workerId, checkpoint, appliedFiles, verification };
  }

  #pruneRetainedWorkers() {
    if (this.isolatedWorkers.size < MAX_RETAINED_ISOLATED_WORKERS) return;
    for (const [id, worker] of this.isolatedWorkers.entries()) {
      if (worker.appliedToCheckout || worker.cleaned) {
        this.isolatedWorkers.delete(id);
        if (this.isolatedWorkers.size < MAX_RETAINED_ISOLATED_WORKERS) break;
      }
    }
  }

  async cleanupIsolatedWorkerWorktree(workerId) {
    const worker = this.isolatedWorkers.get(workerId);
    if (worker && !worker.cleaned) await this.#cleanupWorker(worker);
  }

  async #cleanupWorker(worker) {
    if (worker.linkedNodeModules) {
      try {
        unlinkSync(join(worker.isolatedRoot, 'node_modules'));
      } catch {
        // Ignore if already removed
      }
      worker.linkedNodeModules = false;
    }
    if (worker.usedGitWorktree) {
      await runGitAsync(worker.checkoutRoot, ['worktree', 'remove', '--force', worker.isolatedRoot]);
      await runGitAsync(worker.checkoutRoot, ['worktree', 'prune']);
      if (worker.branchName) {
        await runGitAsync(worker.checkoutRoot, ['branch', '-D', worker.branchName]);
      }
    } else if (existsSync(worker.isolatedRoot)) {
      rmSync(worker.isolatedRoot, { recursive: true, force: true });
    }
    worker.cleaned = true;
  }

  publicSessionView(session) {
    return {
      sessionId: session.sessionId,
      conversationId: session.conversationId,
      title: session.title,
      providerId: session.providerId,
      modelId: session.modelId,
      reasoningEffort: session.reasoningEffort ?? null,
      fastMode: session.fastMode === true,
      providerSessionId: session.providerSessionId,
      providerUsage: session.providerUsage ?? null,
      sessionLifecycle: session.sessionLifecycle,
      supportsLiveMidTurnSteer: session.supportsLiveMidTurnSteer,
      repoId: session.repoId,
      checkoutPath: session.checkoutPath,
      branch: session.branch,
      headCommit: session.headCommit,
      contextReferences: [...session.contextReferences],
      messages: [...session.messages],
      pendingQueueCount: session.pendingQueue.length,
      pendingQueue: [...session.pendingQueue],
      activeRequestId: session.activeRun?.requestId || null,
      isWorking: Boolean(session.activeRun),
      checkpointIds: [...session.checkpointIds],
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    };
  }

  listSessions() {
    return [...this.sessions.values()].map((s) => this.publicSessionView(s));
  }
}
