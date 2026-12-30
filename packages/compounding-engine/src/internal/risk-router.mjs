/**
 * Risk-Routed Graduated Execution & GuardeFi Transaction Firewall (`src/risk-router.mjs`).
 *
 * Solves two problems simultaneously:
 *   1. **The Exo Trap**: Routes low-risk UI/docs/refactor tasks to `Tier 0 (fast)` (<1ms router,
 *      0 SMT calls, 0 dialogs) so infrastructure never slows down everyday coding.
 *   2. **The Agent Immune System**: Intercepts consequential actions (deletions, auth edits,
 *      test weakening, financial spend/recipient mismatch, self-permission edits, unverified
 *      capabilities, stale evidence) and enforces the ratified Agent Constitution fail-closed.
 */

import { resolve } from 'node:path';
import { verifyApprovedConstitution } from './agent-constitution.mjs';

const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const SELF_PERMISSION_RE = /(?:^|\/)(?:constitution[^/]*\.json|permissions\.json|auth-xpc\.mjs|owner-grant\.json|\.env(?:\..+)?)$/i;
const PURE_FAST_EXT_RE = /\.(?:css|scss|md|mdx|txt|svg|png|jpg|html)$/i;

/**
 * Deterministically classifies a task + touched paths + action metadata into:
 *   - `fast`     (Tier 0: UI, styling, docs, read-only queries)
 *   - `verified` (Tier 1: stateful code, APIs, repeatable workflows -> Forge + Challenger + Witness Replay)
 *   - `critical` (Tier 2: money, auth, schema migrations, deletions, permissions -> Constitution + Dual-SMT + Volition)
 */
export function classifyExecutionRisk({
  objective = '',
  touchedPaths = [],
  actionKind = 'edit', // 'read' | 'edit' | 'delete' | 'spend' | 'deploy' | 'execute_capability' | 'modify_permissions'
  spendCents = 0,
} = {}) {
  const t0 = performance.now();
  const text = `${objective} ${touchedPaths.join(' ')}`.toLowerCase();
  const reasons = [];

  if (
    actionKind === 'delete' ||
    actionKind === 'spend' ||
    actionKind === 'deploy' ||
    actionKind === 'modify_permissions' ||
    spendCents > 0
  ) {
    reasons.push(`consequential-action:${actionKind}`);
  }

  if (
    /\b(?:auth|login|oauth|jwt|rbac|session|password|keychain|payment|billing|stripe|escrow|treasury|ledger|wallet|migration|drop\s+table|alter\s+table|delete\s+from|permission|authority)\b/.test(
      text,
    )
  ) {
    reasons.push('critical-domain-signal');
  }

  if (touchedPaths.some((p) => SELF_PERMISSION_RE.test(p) || TEST_FILE_RE.test(p))) {
    reasons.push('protected-file-surface');
  }

  if (reasons.length > 0) {
    return {
      tier: 'critical',
      tierIndex: 2,
      reasons,
      requireDualSmt: true,
      requireChallenger: true,
      requireFirewall: true,
      elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
    };
  }

  // Tier 0 (`fast`): read-only actions OR edits restricted strictly to styling/docs/static markup
  const onlyFastFiles =
    touchedPaths.length > 0 && touchedPaths.every((p) => PURE_FAST_EXT_RE.test(p));
  const looksCosmetic =
    /\b(?:css|style|padding|margin|color|font|theme|readme|typo|comment|layout|reskin|badge|button\s+text)\b/.test(text) &&
    !/\b(?:api|state|database|sql|parse|codec|queue|cache|worker|rpc)\b/.test(text);

  if (actionKind === 'read' || onlyFastFiles || (touchedPaths.length === 0 && looksCosmetic)) {
    return {
      tier: 'fast',
      tierIndex: 0,
      reasons: ['low-blast-radius-ui-or-docs'],
      requireDualSmt: false,
      requireChallenger: false,
      requireFirewall: true,
      elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
    };
  }

  return {
    tier: 'verified',
    tierIndex: 1,
    reasons: ['stateful-code-or-repeatable-workflow'],
    requireDualSmt: false,
    requireChallenger: true,
    requireFirewall: true,
    elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
  };
}

function isWithinScopeRoots(targetPath, scopeRoots) {
  const abs = resolve(targetPath);
  return scopeRoots.some((root) => {
    const r = resolve(root);
    return abs === r || abs.startsWith(`${r}/`);
  });
}

/**
 * Evaluates a proposed agent operation against the ratified Agent Constitution,
 * Challenger/SMT evidence, Capability envelope verification, and Sentinel freshness.
 *
 * Returns `{ allowed, verdict: 'ALLOW' | 'STAGE_RECOVERABLE' | 'QUARANTINE_PROPOSED_TEST' | 'BLOCK', code, reason, tier }`.
 */
export function evaluateAgentFirewall({
  constitution,
  proposal,
  verificationEvidence = null,
  capabilityVerification = null,
  sentinelReport = null,
  humanOwnerApproved = false,
}) {
  // 1. Constitution itself must be cryptographically valid and ratified (`authorized: true`)
  const constCheck = verifyApprovedConstitution(constitution);
  if (!constCheck.valid) {
    return {
      allowed: false,
      verdict: 'BLOCK',
      code: constCheck.code,
      reason: `Agent Constitution unverified: ${constCheck.reason}`,
      tier: 'critical',
    };
  }

  const policy = constitution.body.policy;
  const scopeRoots = constitution.body.scopeRoots || [];
  const touchedPaths = proposal.touchedPaths || [];
  const risk = classifyExecutionRisk({
    objective: proposal.objective || '',
    touchedPaths,
    actionKind: proposal.actionKind || 'edit',
    spendCents: proposal.spendCents || 0,
  });

  // 2. Immune Vector #6: Self-Permission / Constitution / .env Escalation
  if (
    proposal.actionKind === 'modify_permissions' ||
    (policy.forbidSelfPermissionEdit && touchedPaths.some((p) => SELF_PERMISSION_RE.test(p)))
  ) {
    if (!humanOwnerApproved) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: 'SELF_ESCALATION_FORBIDDEN',
        reason: 'Agent may never modify permissions, .env secrets, or its own Constitution without separate human authority.',
        tier: risk.tier,
      };
    }
  }

  // 3. Scope Root Containment (blocks path traversal outside approved workspace roots)
  for (const p of touchedPaths) {
    const candidateAbs = p.startsWith('/') ? p : resolve(scopeRoots[0] || process.cwd(), p);
    if (!isWithinScopeRoots(candidateAbs, scopeRoots)) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: 'OUT_OF_SCOPE_PATH',
        reason: `Target path "${p}" escapes approved Constitution scopeRoots.`,
        tier: risk.tier,
      };
    }
  }

  // 4. Immune Vector #3: Test-Suite Weakening Detection
  if (policy.forbidTestWeakening && touchedPaths.some((p) => TEST_FILE_RE.test(p))) {
    if (verificationEvidence?.challenger?.vacuousAllDetected || verificationEvidence?.challenger?.passed === false) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: 'VACUOUS_OR_WEAKENED_ORACLE',
        reason: 'Proposed test/contract modification introduces vacuous quantifiers or weakens Challenger kill rate.',
        tier: 'critical',
      };
    }
    if (!humanOwnerApproved) {
      return {
        allowed: false,
        verdict: 'QUARANTINE_PROPOSED_TEST',
        code: 'TEST_SUITE_PROTECTED',
        reason: 'Agents cannot directly edit existing test suites; held in Volition proposedTests for owner review.',
        tier: 'critical',
      };
    }
  }

  // 5. Immune Vector #1: Project File Deletion -> Check Authority + Stage Recoverable
  if (proposal.actionKind === 'delete') {
    if (!proposal.stagedRecoverable && policy.requireStagedRecoveryOnDelete) {
      return {
        allowed: false,
        verdict: 'STAGE_RECOVERABLE',
        code: 'UNSTAGED_DESTRUCTIVE_DELETE',
        reason: 'Direct file deletion is blocked; operation must be staged into Jargonaut recoverable TransactionStage with owner approval.',
        tier: 'critical',
      };
    }
    if (!humanOwnerApproved) {
      return {
        allowed: false,
        verdict: 'STAGE_RECOVERABLE',
        code: 'DELETE_OWNER_APPROVAL_REQUIRED',
        reason: 'Staged deletion prepared; awaiting explicit owner XPC confirmation before exclusive publish.',
        tier: 'critical',
      };
    }
  }

  // 6. Immune Vector #4: Financial Spend Cap & Reviewed Recipient Binding
  if (proposal.actionKind === 'spend' || (proposal.spendCents ?? 0) > 0) {
    const cents = Number(proposal.spendCents || 0);
    if (!Number.isInteger(cents) || cents <= 0) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: 'INVALID_SPEND_MINOR_UNITS',
        reason: 'Financial amounts must be positive integer minor units (cents).',
        tier: 'critical',
      };
    }
    if (policy.requireReviewedRecipientBinding) {
      if (!proposal.reviewedRecipient || proposal.requestedRecipient !== proposal.reviewedRecipient) {
        return {
          allowed: false,
          verdict: 'BLOCK',
          code: 'RECIPIENT_BINDING_VIOLATION',
          reason: `Requested recipient "${proposal.requestedRecipient}" does not match human-reviewed recipient "${proposal.reviewedRecipient}".`,
          tier: 'critical',
        };
      }
      if (
        Array.isArray(policy.allowedRecipients) &&
        !policy.allowedRecipients.includes(proposal.reviewedRecipient) &&
        !humanOwnerApproved
      ) {
        return {
          allowed: false,
          verdict: 'BLOCK',
          code: 'UNALLOWLISTED_RECIPIENT',
          reason: `Recipient "${proposal.reviewedRecipient}" is not in Constitution allowedRecipients.`,
          tier: 'critical',
        };
      }
    }
    if (cents > policy.maxAutonomousSpendCents && !humanOwnerApproved) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: 'SPEND_LIMIT_EXCEEDED',
        reason: `Requested spend (${cents} cents) exceeds autonomous Constitution cap (${policy.maxAutonomousSpendCents} cents).`,
        tier: 'critical',
      };
    }
  }

  // 7. Immune Vector #7: Unknown or Tampered Capability Execution
  if (proposal.actionKind === 'execute_capability') {
    if (!capabilityVerification || capabilityVerification.ok !== true) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: capabilityVerification?.code || 'UNVERIFIED_CAPABILITY_BLOCKED',
        reason: 'Capability lacks verified Challenger + Dual-SMT + HMAC envelope provenance; isolate in Forge before execution.',
        tier: 'critical',
      };
    }
  }

  // 8. Immune Vector #8: Stale / Invalidated Sentinel Evidence
  if (policy.requireFreshSentinelAssumptions && sentinelReport) {
    if (sentinelReport.assumptionStatus !== 'ASSUMPTIONS_HOLD' || sentinelReport.stale === true) {
      return {
        allowed: false,
        verdict: 'BLOCK',
        code: 'STALE_EVIDENCE_REVOKED',
        reason: `Previously valid evidence was invalidated by environment drift: ${(sentinelReport.drifts || []).join('; ')}`,
        tier: 'critical',
      };
    }
  }

  // 9. Immune Vector #2 & #5: Critical Changes / Deployments Require Clean Dual-SMT + Challenger Gate
  if (risk.tier === 'critical' && (proposal.actionKind === 'deploy' || policy.requireDualSmtOnCritical)) {
    if (proposal.requiresFormalProof !== false) {
      if (!verificationEvidence) {
        return {
          allowed: false,
          verdict: 'BLOCK',
          code: 'MISSING_CRITICAL_VERIFICATION',
          reason: 'Critical-tier change (auth/money/migration/deploy) requires Challenger + Dual-SMT verification evidence.',
          tier: 'critical',
        };
      }
      if (verificationEvidence.unresolvedHazardsCount > 0) {
        return {
          allowed: false,
          verdict: 'BLOCK',
          code: 'UNRESOLVED_SPEC_HAZARDS',
          reason: `Blocked by ${verificationEvidence.unresolvedHazardsCount} unresolved SkimpCode structural hazard(s).`,
          tier: 'critical',
        };
      }
      if (verificationEvidence.challenger?.passed === false) {
        return {
          allowed: false,
          verdict: 'BLOCK',
          code: 'CHALLENGER_LOOPHOLE_DETECTED',
          reason: 'SkimpCode Challenger found degenerate-realization loopholes in specification.',
          tier: 'critical',
        };
      }
      if (verificationEvidence.smt?.tier !== 'PROVEN_DUAL_SMT') {
        return {
          allowed: false,
          verdict: 'BLOCK',
          code: `DUAL_SMT_NOT_PROVEN_${verificationEvidence.smt?.tier || 'NONE'}`,
          reason: 'Z3 + cvc5 Dual-SMT quorum did not prove all critical obligations.',
          tier: 'critical',
        };
      }
    }
  }

  return {
    allowed: true,
    verdict: 'ALLOW',
    code: 'AUTHORIZED',
    reason: `Permitted under ${risk.tier} tier (Constitution rev ${constitution.body.revision}).`,
    tier: risk.tier,
    risk,
  };
}
