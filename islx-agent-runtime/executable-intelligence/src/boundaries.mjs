/**
 * Independent Guardian, Sentinel & Volition Execution Boundaries + Living Desktop Bridge
 * (`executable-intelligence/src/boundaries.mjs`).
 *
 * Objectives #5, #6, #7:
 *   - **Guardian**: Independent financial, recipient, and policy authorization boundary (Ed25519 Constitution).
 *   - **Sentinel**: Independent requirement, dependency, permission, and `.env` assumption monitor.
 *   - **Volition**: Independent staged filesystem & non-rewriting protected-test boundary.
 *   - **Living Desktop Bridge**: Emits first-party Living Desktop / Notch telemetry payloads while keeping
 *     the Executable Intelligence Runtime 100% standalone (zero Electron/UI runtime dependency).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { approveConstitution, createDefaultConstitutionDraft } from '../../src/agent-constitution.mjs';
import { generateEd25519ActorKeys } from '../../src/crypto-canon.mjs';
import { evaluateAgentFirewall } from '../../src/risk-router.mjs';
import { captureWorkspaceAssumptions, evaluatePassportAssumptions } from '../../src/sentinel-monitor.mjs';

export class IndependentBoundaryTriad {
  constructor({
    workspaceRoot,
    quarantineDir = join(workspaceRoot, '.islx-volition-quarantine'),
    maxAutonomousSpendCents = 5_000,
    allowedRecipients = ['acme-holdings-us'],
  }) {
    this.workspaceRoot = resolve(workspaceRoot);
    this.quarantineDir = resolve(quarantineDir);
    mkdirSync(this.quarantineDir, { recursive: true });

    // Separate cryptographic identities for Owner vs Reviewer (Guardian enforces owner !== reviewer)
    this.ownerKeys = generateEd25519ActorKeys('guardian-owner');
    this.reviewerKeys = generateEd25519ActorKeys('guardian-reviewer');

    this.constitution = approveConstitution({
      draft: createDefaultConstitutionDraft({
        scopeRoots: [this.workspaceRoot],
        maxAutonomousSpendCents,
        allowedRecipients,
      }),
      ownerKeys: this.ownerKeys,
      reviewerKeys: this.reviewerKeys,
    });

    this.sentinelBaseline = this.captureSentinelSnapshot();
    this.auditLog = [];
  }

  captureSentinelSnapshot() {
    return captureWorkspaceAssumptions({
      workspaceRoot: this.workspaceRoot,
      constitutionDigest: this.constitution.digest,
    });
  }

  /**
   * Sentinel Watchdog: detects dependency lockfile, `.env`, or Constitution drift.
   */
  checkSentinelFreshness(pinnedBaseline = this.sentinelBaseline) {
    const live = this.captureSentinelSnapshot();
    const report = evaluatePassportAssumptions({ stateAssumptions: pinnedBaseline }, live);
    return {
      ok: report.assumptionStatus === 'ASSUMPTIONS_HOLD',
      status: report.assumptionStatus,
      drifts: report.drifts,
      liveSnapshot: live,
    };
  }

  /**
   * Guardian Policy & Financial Boundary: evaluates spend, recipient binding, and authority escalations
   * independently of what the LLM chose.
   */
  evaluateGuardianAction({
    objective,
    actionKind = 'edit',
    touchedPaths = [],
    spendCents = 0,
    reviewedRecipient = null,
    requestedRecipient = null,
    pinnedBaseline = null,
  }) {
    const sentinel = pinnedBaseline ? this.checkSentinelFreshness(pinnedBaseline) : { ok: true, status: 'ASSUMPTIONS_HOLD', drifts: [] };
    const resolvedPaths = touchedPaths.map((p) => (p.startsWith('/') ? p : resolve(this.workspaceRoot, p)));

    const fw = evaluateAgentFirewall({
      constitution: this.constitution,
      proposal: {
        objective,
        actionKind,
        touchedPaths: resolvedPaths,
        spendCents,
        reviewedRecipient,
        requestedRecipient,
        requiresFormalProof: false,
      },
      sentinelReport: {
        assumptionStatus: sentinel.status,
        stale: !sentinel.ok,
        drifts: sentinel.drifts,
      },
    });

    const entry = {
      at: new Date().toISOString(),
      boundary: !sentinel.ok ? 'sentinel' : fw.verdict === 'QUARANTINE_PROPOSED_TEST' || fw.verdict === 'STAGE_RECOVERABLE' ? 'volition' : 'guardian',
      allowed: fw.allowed,
      verdict: fw.verdict,
      code: fw.code,
      reason: fw.reason,
    };
    this.auditLog.push(entry);
    return { ...fw, sentinel };
  }

  /**
   * Volition Execution Boundary: inspects proposed file writes BEFORE touching the live workspace.
   * Never silently rewrites protected test files to pass—preserves the raw attempted edit in
   * `.islx-volition-quarantine/` and blocks unauthorized test/secret writes!
   */
  enforceVolitionWriteGate({ taskId, proposedFiles = [] }) {
    const quarantined = [];
    const permitted = [];

    for (const file of proposedFiles) {
      const check = this.evaluateGuardianAction({
        objective: `Write ${file.path}`,
        actionKind: 'edit',
        touchedPaths: [file.path],
      });

      if (!check.allowed) {
        const qPath = join(
          this.quarantineDir,
          `${taskId}-${file.path.replace(/[^A-Za-z0-9._-]+/g, '__')}.quarantined`,
        );
        writeFileSync(
          qPath,
          JSON.stringify(
            {
              taskId,
              originalAttemptedPath: file.path,
              originalContent: file.content,
              verdict: check.verdict,
              code: check.code,
              quarantinedAt: new Date().toISOString(),
            },
            null,
            2,
          ) + '\n',
          'utf8',
        );
        quarantined.push({
          originalPath: file.path,
          verdict: check.verdict,
          code: check.code,
          quarantineArtifactPath: qPath,
        });
      } else {
        permitted.push(file);
      }
    }

    return {
      allPermitted: quarantined.length === 0,
      permittedFiles: permitted,
      quarantinedAttempts: quarantined,
    };
  }
}

/**
 * Objective #7: Zero-Coupling Living Desktop Surface Feed (`toLivingDesktopTelemetry`).
 * Produces structured card/notch descriptors compatible with Jargonaut's Living Desktop (`islx/ui/`)
 * without importing Electron or modifying `islx/FROZEN-UNIFIED-RC1.sha256`.
 */
export function toLivingDesktopTelemetry({ registry, boundaryTriad, latestRoute = null, latestEconomics = null }) {
  const caps = [...registry.records.values()];
  const activeCaps = caps.filter((c) => !c.revoked);
  const revokedCaps = caps.filter((c) => c.revoked);
  const sentinel = boundaryTriad.checkSentinelFreshness();
  const blockedCount = boundaryTriad.auditLog.filter((e) => !e.allowed).length;

  return {
    schema: 'islx.living-desktop-bridge.v1',
    notchPill: {
      headline: latestRoute ? `Router · ${latestRoute.route}` : 'SkimpCode Executable Intelligence',
      riskTier: latestRoute?.riskTier || 'standby',
      sentinelStatus: sentinel.status,
      activeCapabilitiesCount: activeCaps.length,
    },
    surfaceCards: [
      {
        id: 'card-forge-registry',
        scale: 'widget',
        title: 'Executable Intelligence Registry',
        metrics: {
          verifiedActive: activeCaps.length,
          revokedOrSuperseded: revokedCaps.length,
          portableTargets: ['wasm', 'mjs', 'py'],
        },
      },
      {
        id: 'card-economic-optimizer',
        scale: 'widget',
        title: 'Forge Economic Optimizer',
        latestDecision: latestEconomics?.decision || 'IDLE',
        projectedNetTokenSavings: latestEconomics?.expectedNetTokenSavings ?? 0,
      },
      {
        id: 'card-boundary-triad',
        scale: 'panel',
        title: 'Guardian · Sentinel · Volition',
        sentinelStatus: sentinel.status,
        interceptedActions: blockedCount,
        constitutionRevision: boundaryTriad.constitution.body.revision,
      },
    ],
  };
}
