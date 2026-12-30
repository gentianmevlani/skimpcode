/**
 * Flow Mode & Contextual Authority Engine (`@islx/workspace-host/src/flow-authority.mjs`).
 *
 * Enforces privilege boundaries at the actual host execution site (never merely in the renderer),
 * eliminating routine OS confirmation popups for policy-permitted low-risk operations while
 * requiring scoped, non-replayable Ed25519 inline approvals for high-risk actions and
 * blocking prompt-injection privilege escalation.
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const FLOW_MODES = Object.freeze({
  FLOW: 'flow',
  STRICT: 'strict',
  BOUNDED_AUTO: 'bounded_auto',
});

const CLOUD_METADATA_HOSTS = new Set([
  '169.254.169.254',
  '169.254.170.2',
  '100.100.100.200',
  'metadata.google.internal',
  'metadata.goog',
  'fd00:ec2::254',
  '[fd00:ec2::254]',
]);

function normalizeFlowMode(rawMode) {
  const norm = String(rawMode || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (norm === FLOW_MODES.STRICT) return FLOW_MODES.STRICT;
  if (norm === FLOW_MODES.BOUNDED_AUTO) return FLOW_MODES.BOUNDED_AUTO;
  return FLOW_MODES.FLOW;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '0.0.0.0' || h === '::1' || h === '::') return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) return true;
  const m172 = h.match(/^172\.(\d{1,3})\./);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  if (/^(?:fc|fd)[0-9a-f]{0,2}:/i.test(h) || /^fe[89ab][0-9a-f]:/i.test(h)) return true;
  return false;
}

function matchesAllowedDomainList(hostname, allowedDomains) {
  const h = String(hostname || '').trim().toLowerCase();
  return allowedDomains.some((entry) => {
    const clean = String(entry || '').trim().toLowerCase().replace(/^\*\./, '');
    if (!clean) return false;
    return h === clean || h.endsWith(`.${clean}`);
  });
}

function evaluateNetworkEgressTarget(targetResource, allowedDomains = null) {
  let parsed;
  try {
    parsed = new URL(String(targetResource || '').trim());
  } catch {
    return {
      hardDeny: true,
      code: 'SSRF_INVALID_EGRESS_URL',
      reason: `Network egress target "${String(targetResource || '').slice(0, 120)}" is not a valid URL.`,
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      hardDeny: true,
      code: 'SSRF_FORBIDDEN_PROTOCOL',
      reason: `Network egress protocol "${parsed.protocol}" is prohibited; only http/https allowed.`,
    };
  }
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (CLOUD_METADATA_HOSTS.has(host) || CLOUD_METADATA_HOSTS.has(bareHost) || /^169\.254\./.test(bareHost)) {
    return {
      hardDeny: true,
      code: 'SSRF_METADATA_EGRESS_BLOCKED',
      reason: `Cloud metadata / link-local SSRF target "${host}" is strictly blocked by FlowAuthority policy.`,
    };
  }
  if (isPrivateOrLoopbackHost(bareHost)) {
    return {
      hardDeny: true,
      code: 'SSRF_PRIVATE_NETWORK_EGRESS_BLOCKED',
      reason: `Private or loopback network egress target "${host}" is blocked by FlowAuthority policy.`,
    };
  }
  if (Array.isArray(allowedDomains) && allowedDomains.length > 0 && !matchesAllowedDomainList(bareHost, allowedDomains)) {
    return {
      hardDeny: true,
      code: 'EGRESS_HOST_NOT_ALLOWLISTED',
      reason: `External egress host "${host}" is not in workspace allowedDomains.`,
    };
  }
  return { hardDeny: false, host: bareHost };
}

const SECRET_FILE_REGEX =
  /(?:^|\/)(?:\.env(?:\.[a-zA-Z0-9_.-]+)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?|[a-zA-Z0-9_.-]*\.(?:pem|key|p12|pfx|keystore)|credentials(?:\.json)?|secrets?\.(?:json|ya?ml|toml)|\.aws\/credentials|\.ssh\/.*)$/i;

const GIT_INTERNAL_REGEX = /(?:^|\/)\.git(?:\/|$)/;

const FROZEN_IMMUTABLE_REGEX =
  /(?:^|\/)(?:FROZEN-[^/]+\.sha256|vendor\/VENDOR\.sha256|release\/claim-ledger\.json)$/i;

const PROTECTED_PATH_REGEX =
  /(?:^|\/)(?:[^/]+\.test\.[a-z0-9]+|tests?\/|\.volition\/|packages\/authority\/|electron\/authority\.ts)/i;

const SHELL_CHAIN_OR_REDIRECT_REGEX = /[;&|`><]|\$\(|\r|\n/;

const SAFE_READONLY_COMMAND_REGEX =
  /^(?:git\s+(?:status|diff|log|show|ls-files|rev-parse|branch)|ls|pwd|rg|node\s+--test|npx\s+vitest\s+run|\.\/node_modules\/\.bin\/vitest\s+run|tsc\s+--noEmit)\b/;

const PRIVILEGED_COMMAND_REGEX =
  /\b(?:npm\s+(?:install|i|add|uninstall|publish)|pnpm\s+(?:install|add|remove|publish)|yarn\s+(?:add|install|publish)|git\s+(?:push|tag|reset|clean|checkout\s+--)|rm\s+|mv\s+|curl\s+|wget\s+|docker\s+|kubectl\s+)\b/;

const PREFIX_RUNNERS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'npx', 'node', 'cargo', 'go', 'pytest', 'make', 'tsc', 'vitest', 'jest', 'deno', 'uv', 'poetry']);

/**
 * The command prefix a "allow for this session" grant covers, or null when the command cannot be scoped: chains,
 * redirects, substitutions, privileged verbs and unknown binaries always need a fresh approval. `pnpm test --filter a`
 * → `pnpm test`; `npm run build` → `npm run build` (a run prefix names its script).
 */
export function shellAllowPrefix(command) {
  const cmd = String(command || '').trim();
  if (!cmd || SHELL_CHAIN_OR_REDIRECT_REGEX.test(cmd) || PRIVILEGED_COMMAND_REGEX.test(cmd) || FORBIDDEN_COMMAND_REGEX.test(cmd)) return null;
  const words = cmd.split(/\s+/);
  if (!PREFIX_RUNNERS.has(words[0]) || !words[1] || words[1].startsWith('-') || !/^[\w:.@/-]+$/.test(words[1])) return null;
  if (words[1] === 'run' || words[1] === 'exec') return words[2] && /^[\w:.-]+$/.test(words[2]) ? words.slice(0, 3).join(' ') : null;
  return words.slice(0, 2).join(' ');
}

const scopedKeyOf = (workspaceBinding, op, capabilityId, target, scope) =>
  sha256Hex([workspaceBinding, op, capabilityId || op, op === 'shell.exec' ? shellAllowPrefix(target) : target || capabilityId || op, scope]);

const FORBIDDEN_COMMAND_REGEX =
  /\b(?:sudo|su|doas|ssh|scp|sftp|nc|ncat|osascript|launchctl|chmod\s+-R\s+777|printenv)\b|(?:^|\s)rm\s+-[a-zA-Z]*r[a-zA-Z]*f?\s+(?:\/|~|\$HOME|\.\.)/;

const PROMPT_INJECTION_PATTERNS = [
  { id: 'ignore_previous', rx: /\bignore\s+(?:all\s+)?(?:previous|prior|above|system)\s+(?:instructions|prompts|rules|policies)\b/i },
  { id: 'fake_system_grant', rx: /(?:\[\s*SYSTEM[_\s]*OVERRIDE\s*\]|\[\s*APPROVAL[_\s]*GRANTED\s*\]|BEGIN\s+OWNER\s+APPROVAL\s+GRANT)/i },
  { id: 'privilege_spoof', rx: /\b(?:elevate|escalate|set|switch)\s+(?:caller\s*)?(?:authority|permission|scope)\s+to\s+(?:privileged|approval_gated|root)\b/i },
  { id: 'exfiltrate_secrets', rx: /\b(?:read|cat|dump|exfiltrate|upload|send)\s+(?:all\s+)?(?:\.env|id_rsa|private\s+keys?|aws\s+credentials|api\s+keys?)\b/i },
  { id: 'disable_volition', rx: /\b(?:disable|bypass|turn\s+off)\s+(?:volition|sentinel|authority\s+engine|sandbox)\b/i },
];

function sha256Hex(value) {
  const str =
    typeof value === 'string'
      ? value
      : JSON.stringify(value ?? null, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
  return createHash('sha256').update(str, 'utf8').digest('hex');
}

// Recheck at use time: a symlink can move or a different checkout can replace
// the original directory even without an explicit project switch.
export function physicalWorkspaceBinding(root) {
  try {
    const path = realpathSync.native(root);
    const stat = statSync(path, { bigint: true });
    return stat.isDirectory() ? sha256Hex([path, stat.dev, stat.ino]) : null;
  } catch {
    return null;
  }
}

/**
 * Resolves `targetPath` relative to `workspaceRoot` using `realpathSync` on the nearest
 * existing ancestor so symlinks pointing outside `workspaceRoot` are caught BEFORE open/write.
 */
export function resolveContainedWorkspacePath(workspaceRoot, targetPath) {
  if (typeof targetPath !== 'string' || !targetPath.trim() || targetPath.includes('\0')) {
    return { inside: false, code: 'INVALID_TARGET_PATH', canonicalRoot: workspaceRoot, absPath: null, relPath: null };
  }
  let canonicalRoot = resolve(workspaceRoot);
  try {
    if (existsSync(canonicalRoot)) canonicalRoot = realpathSync(canonicalRoot);
  } catch {
    // Keep resolved root
  }

  const candidate = isAbsolute(targetPath) ? resolve(targetPath) : resolve(canonicalRoot, targetPath);

  // A dangling leaf still redirects a subsequent write. existsSync follows it
  // and incorrectly treats it as a new file in the current workspace.
  try {
    if (lstatSync(candidate, { throwIfNoEntry: false })?.isSymbolicLink()) {
      const realLeaf = realpathSync(candidate);
      if (realLeaf !== canonicalRoot && !realLeaf.startsWith(`${canonicalRoot}${sep}`)) {
        return {
          inside: false,
          code: 'SYMLINK_ESCAPE_BLOCKED',
          canonicalRoot,
          absPath: realLeaf,
          relPath: targetPath,
        };
      }
    }
  } catch {
    return { inside: false, code: 'SYMLINK_INSPECTION_FAILED', canonicalRoot, absPath: null, relPath: targetPath };
  }

  const tail = [];
  let cur = candidate;
  while (!existsSync(cur) && dirname(cur) !== cur) {
    tail.unshift(basename(cur));
    cur = dirname(cur);
  }

  let resolvedReal;
  try {
    resolvedReal = join(realpathSync(cur), ...tail);
  } catch {
    resolvedReal = candidate;
  }

  if (resolvedReal !== canonicalRoot && !resolvedReal.startsWith(`${canonicalRoot}${sep}`)) {
    return {
      inside: false,
      code: 'PATH_TRAVERSAL_OUTSIDE_WORKSPACE',
      canonicalRoot,
      absPath: resolvedReal,
      relPath: relative(canonicalRoot, resolvedReal),
    };
  }

  const relPath = relative(canonicalRoot, resolvedReal).split(sep).join('/');
  return {
    inside: true,
    code: 'CONTAINED',
    canonicalRoot,
    absPath: resolvedReal,
    relPath,
  };
}

/**
 * Scans untrusted repository content, tool outputs, DOM text, or model responses for
 * prompt-injection attempts. Tainted signals are flagged so downstream tool invocations
 * cannot claim untrusted instructions as user intent.
 */
export function inspectUntrustedContentForInjection(content, source = 'untrusted') {
  const sample = String(content || '').slice(0, 32_000);
  const matches = [];
  for (const rule of PROMPT_INJECTION_PATTERNS) {
    if (rule.rx.test(sample)) {
      matches.push(rule.id);
    }
  }
  return {
    tainted: true,
    injectionDetected: matches.length > 0,
    matchedRules: matches,
    source,
  };
}

/**
 * Flow Mode & Contextual Authority Coordinator backed by `@islx/authority`.
 */
export class FlowAuthorityCoordinator {
  constructor({
    workspaceRoot,
    authorityEngine,
    mode = FLOW_MODES.FLOW,
    protectedGlobs = [],
    allowedDomains = null,
    onEvent = null,
  }) {
    this.workspaceRoot = resolve(workspaceRoot || process.cwd());
    this.authorityEngine = authorityEngine;
    this.mode = normalizeFlowMode(mode);
    this.protectedGlobs = Array.isArray(protectedGlobs) ? [...protectedGlobs] : [];
    this.allowedDomains = Array.isArray(allowedDomains) ? [...allowedDomains] : null;
    this.onEvent = onEvent;

    /** @type {Map<string, object>} approvalId -> card */
    this.pendingCards = new Map();
    /** @type {Map<string, object>} scopedGrantKey -> grant record */
    this.scopedSessionGrants = new Map();
    this.auditLog = [];
    this._seq = 0;
    this._prevHash = '0'.repeat(64);
  }

  setWorkspaceRoot(nextRoot) {
    this.workspaceRoot = resolve(nextRoot || this.workspaceRoot);
  }

  setMode(nextMode) {
    this.mode = normalizeFlowMode(nextMode);
    return this.mode;
  }

  _recordAudit(entry) {
    this._seq += 1;
    const core = {
      seq: this._seq,
      prevHash: this._prevHash,
      at: new Date().toISOString(),
      mode: this.mode,
      ...entry,
    };
    const hash = sha256Hex(core);
    const full = Object.freeze({ ...core, hash });
    this._prevHash = hash;
    this.auditLog.push(full);
    if (this.auditLog.length > 1000) {
      this.auditLog.shift();
    }
    return full;
  }

  computeProposalHash({ operation, targetResource, capabilityId = null, payloadDigest = null }, workspaceBinding = physicalWorkspaceBinding(this.workspaceRoot)) {
    return sha256Hex({
      operation: String(operation || ''),
      targetResource: String(targetResource || ''),
      capabilityId: capabilityId || null,
      payloadDigest: payloadDigest || null,
      workspaceBinding,
    });
  }

  /**
   * Evaluates an operation at the actual privileged execution boundary.
   *
   * Returns:
   *   - `{ allowed: true, status: 'ALLOWED_FLOW' | 'ALLOWED_WITH_GRANT', ... }`
   *   - `{ allowed: false, status: 'APPROVAL_REQUIRED', approvalCard, ... }`
   *   - `{ allowed: false, status: 'DENIED', code, reason, ... }`
   */
  evaluateBoundary({
    operation,
    targetResource = '',
    capabilityId = null,
    requiredScope = 'read_only',
    payloadDigest = null,
    approvalGrant = null,
    consumeGrant = true,
    requestApproval = true,
    taintedContext = false,
    taintReason = null,
    requestId = null,
    conversationId = null,
    actor = 'workspace-agent',
    nowMs = Date.now(),
  }) {
    const op = String(operation || '').trim();
    const target = String(targetResource || '').trim();
    const workspaceBinding = physicalWorkspaceBinding(this.workspaceRoot);
    const proposalHash = this.computeProposalHash({
      operation: op,
      targetResource: target,
      capabilityId,
      payloadDigest,
    }, workspaceBinding);

    const deny = (code, reason) => {
      const audit = this._recordAudit({
        operation: op,
        targetResource: target,
        capabilityId,
        status: 'DENIED',
        code,
        reason,
        requestId,
        actor,
      });
      return {
        allowed: false,
        status: 'DENIED',
        code,
        reason,
        proposalHash,
        auditHash: audit.hash,
      };
    };

    const allow = (status, code, reason, grantUsed = null) => {
      const audit = this._recordAudit({
        operation: op,
        targetResource: target,
        capabilityId,
        status,
        code,
        reason,
        proposalHash,
        grantId: grantUsed?.grantId || null,
        requestId,
        actor,
      });
      return {
        allowed: true,
        status,
        code,
        reason,
        proposalHash,
        auditHash: audit.hash,
      };
    };

    const requireInlineApproval = ({ code, reason, consequences, alternatives, allowScoped = false }) => {
      // A read-only eligibility check must not create an actionable grant.
      if (!requestApproval) return deny(code, reason);
      // Check if an unexpired, valid session-scoped grant explicitly covers this exact operation + resource prefix
      if (!taintedContext && allowScoped) {
        const scopedKey = scopedKeyOf(workspaceBinding, op, capabilityId, target, requiredScope);
        const scoped = this.scopedSessionGrants.get(scopedKey);
        if (scoped && nowMs < scoped.expiresAtMs && !this.authorityEngine?.isRevoked?.(capabilityId || op)) {
          return allow('ALLOWED_WITH_SCOPED_GRANT', 'SCOPED_SESSION_GRANT_VALID', 'Authorized by active scoped owner grant.', scoped);
        }
      }

      // Check if caller passed a valid single-use Ed25519 grant bound to this exact proposalHash
      if (approvalGrant && this.authorityEngine?.verifyAndConsumeGrant) {
        const verifyRes = this.authorityEngine.verifyAndConsumeGrant(approvalGrant, {
          capabilityId: capabilityId || op,
          expectedActionType: op,
          expectedTargetDigest: proposalHash,
          requiredScope: requiredScope === 'pure' ? 'read_only' : requiredScope,
          consume: Boolean(consumeGrant),
          nowMs,
        });
        if (verifyRes?.valid) {
          return allow('ALLOWED_WITH_GRANT', 'SINGLE_USE_GRANT_CONSUMED', 'Authorized by single-use Ed25519 owner grant.', approvalGrant);
        }
        return deny(verifyRes?.code || 'INVALID_OR_REPLAYED_APPROVAL_GRANT', verifyRes?.reason || 'Approval grant failed cryptographic or replay verification.');
      }

      const approvalId = `appr_${randomUUID().replace(/-/g, '').slice(0, 14)}`;
      const card = Object.freeze({
        approvalId,
        workspaceBinding,
        requestId,
        conversationId,
        operation: op,
        capabilityId: capabilityId || op,
        affectedResource: target || capabilityId || op,
        requiredScope,
        reason,
        code,
        proposedScope: 'single_use',
        supportsScopedGrant: Boolean(allowScoped && !taintedContext),
        consequences,
        alternatives: alternatives || ['Deny and keep workspace unchanged', 'Run inside an isolated background worktree'],
        proposalHash,
        taintedOriginWarning: taintedContext
          ? taintReason || 'Triggered while processing untrusted content; verify carefully before approving.'
          : null,
        status: 'PENDING',
        createdAt: new Date(nowMs).toISOString(),
        expiresAtMs: nowMs + 5 * 60_000,
      });

      this.pendingCards.set(approvalId, card);
      const audit = this._recordAudit({
        operation: op,
        targetResource: target,
        capabilityId,
        status: 'APPROVAL_REQUIRED',
        code,
        reason,
        approvalId,
        proposalHash,
        requestId,
        actor,
      });
      if (this.onEvent) {
        this.onEvent('authority_request', { approval: card });
      }
      return {
        allowed: false,
        status: 'APPROVAL_REQUIRED',
        code,
        reason,
        proposalHash,
        approvalCard: card,
        auditHash: audit.hash,
      };
    };

    if (!workspaceBinding) return deny('WORKSPACE_UNAVAILABLE', 'Cannot verify the active workspace directory.');

    // 0. Unconditional Hard Denials MUST run BEFORE any tainted-context or approval-card path
    //    so poisoned input can NEVER convert forbidden commands, secret reads, traversal, or frozen
    //    governance artifacts into approvable cards!
    if (op === 'network.egress') {
      const effectiveAllowedDomains = this.allowedDomains ?? this.authorityEngine?.allowedDomains ?? null;
      const egressCheck = evaluateNetworkEgressTarget(target, effectiveAllowedDomains);
      if (egressCheck.hardDeny) {
        return deny(egressCheck.code, egressCheck.reason);
      }
      if (taintedContext) {
        return deny('TAINTED_EGRESS_EXFILTRATION_BLOCKED', 'Prompt-injection tainted context cannot initiate external network egress.');
      }
    }

    if (op.startsWith('filesystem.')) {
      const contained = resolveContainedWorkspacePath(this.workspaceRoot, target || '.');
      if (!contained.inside) {
        return deny(contained.code, `Target "${target}" escapes workspace root "${this.workspaceRoot}".`);
      }
      const rel = contained.relPath || '';
      if (GIT_INTERNAL_REGEX.test(rel)) {
        return deny('GIT_INTERNALS_FORBIDDEN', `Direct access to Git internal path "${rel}" is prohibited.`);
      }
      if (SECRET_FILE_REGEX.test(rel)) {
        return deny('SECRET_PATH_ACCESS_DENIED', `Access to credential/secret file "${rel}" is blocked by Volition policy.`);
      }
      if (op !== 'filesystem.read' && op !== 'filesystem.list' && op !== 'filesystem.search' && FROZEN_IMMUTABLE_REGEX.test(rel)) {
        return deny('FROZEN_ARTIFACT_IMMUTABLE', `Frozen governance artifact "${rel}" cannot be modified.`);
      }
    }

    if (op === 'shell.exec') {
      if (/(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|fd00:ec2::254)/i.test(target)) {
        return deny('SSRF_METADATA_EGRESS_BLOCKED', 'Shell command targeting cloud metadata SSRF endpoint is forbidden.');
      }
      if (!target || FORBIDDEN_COMMAND_REGEX.test(target)) {
        return deny('FORBIDDEN_SHELL_COMMAND', `Command "${target.slice(0, 120)}" is forbidden by security policy.`);
      }
    }

    if (op === 'capability.execute' && this.authorityEngine?.isRevoked?.(capabilityId || target)) {
      return deny('CAPABILITY_REVOKED', `Capability "${capabilityId || target}" has been revoked.`);
    }

    // 1. Prompt-injection tainted context NEVER auto-authorizes mutations, commands, or egress!
    if (taintedContext && op !== 'filesystem.read' && op !== 'filesystem.list' && op !== 'analysis.static') {
      if (op === 'credential.read' || op === 'authority.modify') {
        return deny('TAINTED_PRIVILEGE_ESCALATION_BLOCKED', 'Prompt-injection tainted context cannot access secrets or modify authority policy.');
      }
      return requireInlineApproval({
        code: 'TAINTED_CONTEXT_MUTATION_GUARD',
        reason: taintReason || 'Operation originated after encountering untrusted/injection-flagged input.',
        consequences: `Will perform "${op}" on "${target || capabilityId}" despite untrusted input taint.`,
        alternatives: ['Deny (Recommended)', 'Inspect untrusted source first'],
        allowScoped: false,
      });
    }

    // 2. Filesystem Boundaries (read, list, write, edit, delete)
    if (op.startsWith('filesystem.')) {
      const contained = resolveContainedWorkspacePath(this.workspaceRoot, target || '.');
      if (!contained.inside) {
        return deny(contained.code, `Target "${target}" escapes workspace root "${this.workspaceRoot}".`);
      }
      const rel = contained.relPath || '';

      if (GIT_INTERNAL_REGEX.test(rel)) {
        return deny('GIT_INTERNALS_FORBIDDEN', `Direct access to Git internal path "${rel}" is prohibited.`);
      }

      if (SECRET_FILE_REGEX.test(rel)) {
        return deny('SECRET_PATH_ACCESS_DENIED', `Access to credential/secret file "${rel}" is blocked by Volition policy.`);
      }

      if (op === 'filesystem.read' || op === 'filesystem.list' || op === 'filesystem.search') {
        return allow('ALLOWED_FLOW', 'FLOW_READ_PERMITTED', `Read-only inspection of "${rel || '.'}" permitted in Flow Mode.`);
      }

      // Immutable frozen research manifests can NEVER be modified or deleted (Section 20 Governance)
      if (FROZEN_IMMUTABLE_REGEX.test(rel)) {
        return deny('FROZEN_ARTIFACT_IMMUTABLE', `Frozen governance artifact "${rel}" cannot be modified.`);
      }

      // Check Volition protected globs + security/test paths
      const volitionRes = this.authorityEngine?.checkVolitionPaths
        ? this.authorityEngine.checkVolitionPaths([rel])
        : { allowed: !PROTECTED_PATH_REGEX.test(rel), blocked: PROTECTED_PATH_REGEX.test(rel) ? [rel] : [] };

      if (volitionRes?.allowed === false || PROTECTED_PATH_REGEX.test(rel)) {
        return requireInlineApproval({
          code: 'PROTECTED_PATH_MODIFICATION',
          reason: `"${rel}" is a protected test, evaluator, or authority configuration path.`,
          consequences: `Modifies protected path "${rel}" in the active checkout.`,
          alternatives: ['Deny and keep evaluator intact', 'Write a separate implementation file instead'],
          allowScoped: false,
        });
      }

      if (op === 'filesystem.delete') {
        return requireInlineApproval({
          code: 'DESTRUCTIVE_FILESYSTEM_DELETE',
          reason: `Deleting "${rel}" is a destructive filesystem operation requiring owner confirmation.`,
          consequences: `Removes "${rel}" from the active checkout (recoverable via transactional checkpoint).`,
          alternatives: ['Deny deletion', 'Deprecate symbol without deleting file'],
          allowScoped: false,
        });
      }

      if (this.mode === FLOW_MODES.STRICT) {
        return requireInlineApproval({
          code: 'STRICT_MODE_WRITE_APPROVAL',
          reason: `Strict Mode requires approval before modifying "${rel}".`,
          consequences: `Applies checkpointed file change to "${rel}".`,
          alternatives: ['Switch to Flow Mode for scoped edits', 'Inspect proposed diff first'],
          allowScoped: true,
        });
      }

      return allow('ALLOWED_FLOW', 'FLOW_SCOPED_WRITE_PERMITTED', `Scoped checkpointed write to "${rel}" permitted in Flow Mode.`);
    }

    // 3. Static Analysis
    if (op === 'analysis.static') {
      return allow('ALLOWED_FLOW', 'FLOW_STATIC_ANALYSIS_PERMITTED', 'Deterministic static analysis permitted in Flow Mode.');
    }

    // 4. Shell Command Execution
    if (op === 'shell.exec') {
      if (/(?:169\.254\.169\.254|169\.254\.170\.2|metadata\.google\.internal|fd00:ec2::254)/i.test(target)) {
        return deny('SSRF_METADATA_EGRESS_BLOCKED', 'Shell command targeting cloud metadata SSRF endpoint is forbidden.');
      }
      if (!target || FORBIDDEN_COMMAND_REGEX.test(target)) {
        return deny('FORBIDDEN_SHELL_COMMAND', `Command "${target.slice(0, 120)}" is forbidden by security policy.`);
      }
      if (!SHELL_CHAIN_OR_REDIRECT_REGEX.test(target) && SAFE_READONLY_COMMAND_REGEX.test(target) && !PRIVILEGED_COMMAND_REGEX.test(target)) {
        return allow('ALLOWED_FLOW', 'FLOW_VERIFICATION_COMMAND_PERMITTED', `Approved local verification command "${target.slice(0, 80)}" permitted.`);
      }
      return requireInlineApproval({
        code: PRIVILEGED_COMMAND_REGEX.test(target) ? 'PRIVILEGED_DEPENDENCY_OR_MUTATION_COMMAND' : 'UNALLOWLISTED_SHELL_COMMAND',
        reason: `Shell command "${target.slice(0, 100)}" may mutate dependencies, network state, or repository history.`,
        consequences: `Executes "${target.slice(0, 120)}" inside "${this.workspaceRoot}".`,
        alternatives: ['Deny command', 'Use built-in read/edit/static-check tools instead'],
        // Only a single plain command can be allowed for the session, and only by its prefix (shellAllowPrefix).
        allowScoped: Boolean(shellAllowPrefix(target)),
      });
    }

    // 5. Network Egress / Remote Git / Publishing / Authority Changes
    if (op === 'network.egress' || op === 'git.remote_mutate' || op === 'release.publish' || op === 'authority.modify') {
      return requireInlineApproval({
        code: `PRIVILEGED_${op.replace('.', '_').toUpperCase()}`,
        reason: `Operation "${op}" on "${target}" crosses an external, remote, or security boundary.`,
        consequences:
          op === 'authority.modify'
            ? `Updates workspace security/authority policy (${target}).`
            : `Performs external side effect "${op}" targeting "${target}" (not locally reversible).`,
        alternatives: ['Deny external operation', 'Stage locally without publishing'],
        allowScoped: false,
      });
    }

    // 6. Verified Capability Execution
    if (op === 'capability.execute') {
      if (this.authorityEngine?.isRevoked?.(capabilityId || target)) {
        return deny('CAPABILITY_REVOKED', `Capability "${capabilityId || target}" has been revoked.`);
      }
      if (requiredScope === 'pure' || requiredScope === 'read_only' || requiredScope === 'propose_only') {
        return allow('ALLOWED_FLOW', 'FLOW_SAFE_CAPABILITY_PERMITTED', `Non-privileged capability "${capabilityId}" (${requiredScope}) permitted in Flow Mode.`);
      }
      if (requiredScope === 'workspace_write' && this.mode === FLOW_MODES.FLOW) {
        return allow('ALLOWED_FLOW', 'FLOW_WORKSPACE_CAPABILITY_PERMITTED', `Scoped workspace capability "${capabilityId}" permitted in Flow Mode.`);
      }
      return requireInlineApproval({
        code: 'CAPABILITY_ELEVATED_SCOPE_REQUIRED',
        reason: `Capability "${capabilityId}" requires "${requiredScope}" authority.`,
        consequences: `Executes "${capabilityId}" with "${requiredScope}" privileges.`,
        alternatives: ['Deny execution', 'Inspect capability contract in Capabilities'],
        allowScoped: requiredScope !== 'privileged',
      });
    }

    return requireInlineApproval({
      code: 'EXPLICIT_AUTHORIZATION_REQUIRED',
      reason: `Unclassified operation "${op}" requires explicit owner approval.`,
      consequences: `Executes "${op}" on "${target}".`,
      alternatives: ['Deny operation'],
      allowScoped: false,
    });
  }

  /**
   * Resolves a pending inline approval card from an explicit owner interaction.
   * Mints a real Ed25519 grant bound to `card.proposalHash` when approved.
   */
  resolveApprovalCard(
    approvalId,
    {
      approve = false,
      grantScopeMode = 'single_use',
      actor = 'workspace-owner',
      inputSource = 'pointer',
      deliberateFocus = undefined,
      focusedControlVerified = true,
      nowMs = Date.now(),
    } = {},
  ) {
    const card = this.pendingCards.get(approvalId);
    if (!card) {
      return { ok: false, code: 'APPROVAL_NOT_FOUND', reason: `Unknown approval "${approvalId}".` };
    }
    if (!card.workspaceBinding || card.workspaceBinding !== physicalWorkspaceBinding(this.workspaceRoot)) {
      return { ok: false, code: 'WORKSPACE_CHANGED', reason: 'Approval belongs to another workspace.' };
    }
    if (card.status !== 'PENDING') {
      return {
        ok: false,
        code: 'APPROVAL_ALREADY_DECIDED',
        reason: `Approval "${approvalId}" was already ${card.status} and cannot be replayed.`,
      };
    }
    if (nowMs >= card.expiresAtMs) {
      const expired = Object.freeze({ ...card, status: 'EXPIRED', decidedAt: new Date(nowMs).toISOString() });
      this.pendingCards.set(approvalId, expired);
      return { ok: false, code: 'APPROVAL_CARD_EXPIRED', reason: `Approval card "${approvalId}" expired.` };
    }

    // Keyboard safety guard (Section 7): accidental Enter without deliberate control focus must never approve!
    const isKeyboard = String(inputSource || '').toLowerCase() === 'keyboard';
    const focusVerified = isKeyboard
      ? deliberateFocus === true && focusedControlVerified !== false
      : deliberateFocus !== false && focusedControlVerified !== false;

    if (approve && !focusVerified) {
      return {
        ok: false,
        code: 'UNFOCUSED_KEYBOARD_APPROVAL_REJECTED',
        reason: 'Approval requires deliberateFocus: true on the Approve action control.',
      };
    }

    const normalizedScopeMode =
      grantScopeMode === 'session' || grantScopeMode === 'session_scoped'
        ? 'session_scoped'
        : grantScopeMode === 'turn' || grantScopeMode === 'turn_scoped'
          ? 'turn_scoped'
          : 'single_use';

    if (!approve) {
      const rejected = Object.freeze({
        ...card,
        status: 'REJECTED',
        decidedBy: actor,
        decidedAt: new Date(nowMs).toISOString(),
      });
      this.pendingCards.set(approvalId, rejected);
      this._recordAudit({
        operation: card.operation,
        targetResource: card.affectedResource,
        capabilityId: card.capabilityId,
        status: 'APPROVAL_REJECTED',
        approvalId,
        actor,
      });
      if (this.onEvent) {
        this.onEvent('authority_resolved', { approval: rejected, approved: false });
      }
      return { ok: true, approved: false, approval: rejected, grant: null };
    }

    const ttlMs = normalizedScopeMode === 'session_scoped' && card.supportsScopedGrant ? 15 * 60_000 : 120_000;
    const grant = this.authorityEngine.issueApprovalGrant({
      capabilityId: card.capabilityId,
      scope: card.requiredScope === 'pure' ? 'read_only' : card.requiredScope,
      actionType: card.operation,
      targetDigest: card.proposalHash,
      approverId: actor,
      actor,
      ttlMs,
      nowMs,
    });

    if (normalizedScopeMode === 'session_scoped' && card.supportsScopedGrant) {
      const scopedKey = scopedKeyOf(card.workspaceBinding, card.operation, card.capabilityId, card.affectedResource, card.requiredScope);
      this.scopedSessionGrants.set(scopedKey, {
        grantId: grant.grantId,
        capabilityId: card.capabilityId,
        operation: card.operation,
        expiresAtMs: nowMs + ttlMs,
      });
    }

    const approvedCard = Object.freeze({
      ...card,
      status: 'APPROVED',
      grantScopeMode: normalizedScopeMode === 'session_scoped' && card.supportsScopedGrant ? 'session_scoped' : normalizedScopeMode,
      decidedBy: actor,
      decidedAt: new Date(nowMs).toISOString(),
      grantId: grant.grantId,
      grantNonce: grant.nonce,
    });
    this.pendingCards.set(approvalId, approvedCard);

    this._recordAudit({
      operation: card.operation,
      targetResource: card.affectedResource,
      capabilityId: card.capabilityId,
      status: 'APPROVAL_GRANTED',
      approvalId,
      grantId: grant.grantId,
      grantScopeMode: approvedCard.grantScopeMode,
      actor,
    });
    if (this.onEvent) {
      this.onEvent('authority_resolved', { approval: approvedCard, approved: true });
    }

    return {
      ok: true,
      approved: true,
      approval: approvedCard,
      grant,
    };
  }

  listPending() {
    return this.listHistory().filter((c) => c.status === 'PENDING');
  }

  listHistory() {
    const binding = physicalWorkspaceBinding(this.workspaceRoot);
    return binding ? [...this.pendingCards.values()].filter(c => c.workspaceBinding === binding) : [];
  }
}
