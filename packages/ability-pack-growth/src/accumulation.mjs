/**
 * Computational Accumulation & Invalidation Instrumentation (`src/accumulation.mjs`).
 *
 * Strictly separates ordinary script re-execution and data caching from genuine
 * newly discovered, newly verified, and autonomously reused capabilities.
 *
 * Explicitly prohibits classifying preinstalled deterministic code or cache hits
 * as "acquired computational intelligence."
 */
import { sha256Hex } from './pack-schema.mjs';

export const PROVENANCE_CLASSES = Object.freeze({
  PREINSTALLED_DETERMINISTIC: 'PREINSTALLED_DETERMINISTIC',
  NEWLY_DISCOVERED: 'NEWLY_DISCOVERED',
  NEWLY_VERIFIED: 'NEWLY_VERIFIED',
  PREVIOUSLY_ACCUMULATED: 'PREVIOUSLY_ACCUMULATED',
  VERIFIED_AUTONOMOUS_REUSE: 'VERIFIED_AUTONOMOUS_REUSE',
  MODEL_MEDIATED_REUSE: 'MODEL_MEDIATED_REUSE',
  CACHED_DATA: 'CACHED_DATA',
  ORDINARY_SCRIPT_REEXECUTION: 'ORDINARY_SCRIPT_REEXECUTION',
});

export const INVALIDATION_AXES = Object.freeze([
  'changed_requirements',
  'updated_product',
  'modified_website',
  'expired_evidence',
  'changed_permissions',
  'new_dependency_version',
]);

export class ComputationalAccumulationTracker {
  constructor() {
    this.events = [];
    this.accumulatedCapabilities = new Map(); // capId -> { version, status, fingerprints, verifiedAt, reuseCount }
    this.seenPreinstalledRuns = new Set();
  }

  recordExecution({
    abilityId,
    isPreinstalled = true,
    cacheHit = false,
    usedModel = false,
    accumulatedCapId = null,
    tokensUsed = 0,
    durationMs = 0,
  }) {
    let provenanceClass;
    if (cacheHit) {
      provenanceClass = PROVENANCE_CLASSES.CACHED_DATA;
    } else if (accumulatedCapId && this.accumulatedCapabilities.has(accumulatedCapId)) {
      const cap = this.accumulatedCapabilities.get(accumulatedCapId);
      if (cap.status === 'VALID') {
        cap.reuseCount += 1;
        provenanceClass = usedModel
          ? PROVENANCE_CLASSES.MODEL_MEDIATED_REUSE
          : PROVENANCE_CLASSES.VERIFIED_AUTONOMOUS_REUSE;
      } else {
        provenanceClass = PROVENANCE_CLASSES.ORDINARY_SCRIPT_REEXECUTION;
      }
    } else if (isPreinstalled) {
      if (this.seenPreinstalledRuns.has(abilityId)) {
        provenanceClass = PROVENANCE_CLASSES.ORDINARY_SCRIPT_REEXECUTION;
      } else {
        this.seenPreinstalledRuns.add(abilityId);
        provenanceClass = PROVENANCE_CLASSES.PREINSTALLED_DETERMINISTIC;
      }
    } else {
      provenanceClass = PROVENANCE_CLASSES.NEWLY_DISCOVERED;
    }

    const entry = {
      timestamp: new Date().toISOString(),
      abilityId,
      accumulatedCapId,
      provenanceClass,
      tokensUsed,
      durationMs,
    };
    this.events.push(entry);
    return entry;
  }

  /**
   * @param {{ capId: string, version?: string, fingerprints?: Record<string, any>, verified?: boolean }} opts
   */
  registerDiscoveredCapability({
    capId,
    version = '1.0.0',
    fingerprints = {},
    verified = false,
  }) {
    const cap = {
      capId,
      version,
      status: verified ? 'VALID' : 'DISCOVERED_UNVERIFIED',
      fingerprints: {
        requirementsHash: fingerprints.requirementsHash ?? null,
        productVersion: fingerprints.productVersion ?? null,
        websiteHtmlHash: fingerprints.websiteHtmlHash ?? null,
        evidenceExpiresAt: fingerprints.evidenceExpiresAt ?? null,
        permissionScope: fingerprints.permissionScope ?? 'read_only',
        dependencyLockHash: fingerprints.dependencyLockHash ?? null,
      },
      discoveredAt: new Date().toISOString(),
      verifiedAt: verified ? new Date().toISOString() : null,
      reuseCount: 0,
      invalidations: [],
    };
    this.accumulatedCapabilities.set(capId, cap);
    this.events.push({
      timestamp: new Date().toISOString(),
      abilityId: capId,
      accumulatedCapId: capId,
      provenanceClass: verified ? PROVENANCE_CLASSES.NEWLY_VERIFIED : PROVENANCE_CLASSES.NEWLY_DISCOVERED,
      tokensUsed: 0,
      durationMs: 0,
    });
    return cap;
  }

  verifyCapability(capId) {
    const cap = this.accumulatedCapabilities.get(capId);
    if (!cap) throw new Error(`Unknown capability: ${capId}`);
    cap.status = 'VALID';
    cap.verifiedAt = new Date().toISOString();
    this.events.push({
      timestamp: new Date().toISOString(),
      abilityId: capId,
      accumulatedCapId: capId,
      provenanceClass: PROVENANCE_CLASSES.NEWLY_VERIFIED,
      tokensUsed: 0,
      durationMs: 0,
    });
    return cap;
  }

  /**
   * Checks a capability against all 6 invalidation axes.
   * Marks capability INVALIDATED if any axis drifted.
   */
  evaluateInvalidation(capId, currentEnv = {}, nowMs = Date.now()) {
    const cap = this.accumulatedCapabilities.get(capId);
    if (!cap) return { valid: false, reasons: ['UNKNOWN_CAPABILITY'] };

    const reasons = [];
    const fp = cap.fingerprints;

    if (currentEnv.requirementsHash && fp.requirementsHash && currentEnv.requirementsHash !== fp.requirementsHash) {
      reasons.push('changed_requirements');
    }
    if (currentEnv.productVersion && fp.productVersion && currentEnv.productVersion !== fp.productVersion) {
      reasons.push('updated_product');
    }
    if (currentEnv.websiteHtmlHash && fp.websiteHtmlHash && currentEnv.websiteHtmlHash !== fp.websiteHtmlHash) {
      reasons.push('modified_website');
    }
    if (fp.evidenceExpiresAt && Date.parse(fp.evidenceExpiresAt) <= nowMs) {
      reasons.push('expired_evidence');
    }
    if (currentEnv.permissionScope && fp.permissionScope && currentEnv.permissionScope !== fp.permissionScope) {
      reasons.push('changed_permissions');
    }
    if (currentEnv.dependencyLockHash && fp.dependencyLockHash && currentEnv.dependencyLockHash !== fp.dependencyLockHash) {
      reasons.push('new_dependency_version');
    }

    if (reasons.length > 0) {
      cap.status = 'INVALIDATED';
      cap.invalidations.push({ timestamp: new Date(nowMs).toISOString(), reasons });
      return { valid: false, reasons };
    }
    return { valid: cap.status === 'VALID', reasons: cap.status === 'VALID' ? [] : [`STATUS_${cap.status}`] };
  }

  summarize() {
    const countsByClass = {};
    for (const k of Object.values(PROVENANCE_CLASSES)) countsByClass[k] = 0;
    for (const ev of this.events) {
      countsByClass[ev.provenanceClass] = (countsByClass[ev.provenanceClass] || 0) + 1;
    }

    const acquiredAutonomousReuses = countsByClass[PROVENANCE_CLASSES.VERIFIED_AUTONOMOUS_REUSE];
    const nonAcquiredRepeats =
      countsByClass[PROVENANCE_CLASSES.CACHED_DATA] +
      countsByClass[PROVENANCE_CLASSES.ORDINARY_SCRIPT_REEXECUTION];

    const summary = {
      schema: 'islx.computational-accumulation/v1',
      totalRecordedEvents: this.events.length,
      countsByClass,
      acquiredCapabilitiesCount: this.accumulatedCapabilities.size,
      acquiredAutonomousReuses,
      nonAcquiredRepeats,
      honestClassificationNote:
        'CACHED_DATA and ORDINARY_SCRIPT_REEXECUTION are explicitly excluded from acquired computational intelligence.',
    };

    return { ...summary, digest: sha256Hex(summary) };
  }
}
