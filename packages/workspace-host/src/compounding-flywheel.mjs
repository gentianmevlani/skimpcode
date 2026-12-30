/**
 * 12-Step Governed Capability Admission & Cross-Model Compounding Flywheel
 * (`@islx/workspace-host/src/compounding-flywheel.mjs`).
 *
 * Checks workspace scope and candidate evidence before publishing to the local registry.
 * Tracks the admitted version, origin and reuse counters in the current host.
 */

import { createHash } from 'node:crypto';
import { ASSURANCE_CLASSES } from './contracts.mjs';
import { inspectUntrustedContentForInjection } from './flow-authority.mjs';

const IMPURE_OR_UNSAFE_CODE_REGEX =
  /\b(eval|Function|require|import|process|child_process|fs|net|http|https|fetch|XMLHttpRequest|WebSocket|window|document|localStorage|sessionStorage|IndexedDB|Date\.now|Math\.random|performance\.now|setTimeout|setInterval|setImmediate|__proto__|prototype|constructor|globalThis|Reflect|Proxy)\b/;

const PRIVATE_SECRET_LITERAL_REGEX =
  /\b(sk-[a-zA-Z0-9]{16,}|sk_live_[a-zA-Z0-9]{12,}|ghp_[a-zA-Z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN\s+[A-Z\s]*PRIVATE\s+KEY-----)\b/;

function sha256Hex(value) {
  const str = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return createHash('sha256').update(str, 'utf8').digest('hex');
}

export class CompoundingFlywheelEngine {
  constructor({ workspaceRoot, sdkRuntime, onEvent = null }) {
    this.workspaceRoot = workspaceRoot;
    this.sdkRuntime = sdkRuntime;
    this.onEvent = onEvent;
    this.workspaceNamespaceHash = sha256Hex(String(workspaceRoot || '')).slice(0, 16);

    /** @type {Map<string, object>} capabilityId -> provenance & monitoring record */
    this.provenanceByCapabilityId = new Map();
    this.rejectedAdmissions = [];
  }

  setWorkspaceRoot(nextRoot) {
    this.workspaceRoot = nextRoot;
    this.workspaceNamespaceHash = sha256Hex(String(nextRoot || '')).slice(0, 16);
  }

  /**
   * Executes the mandatory 12-step candidate capability admission pipeline (Section 12).
   */
  async admitCandidateCapability({
    taskId = null,
    requestId = null,
    capabilityId = null,
    title = '',
    summary = '',
    candidateJs = '',
    triggerPhrases = null,
    domainFacets = null,
    entityTargets = null,
    actionVerbs = null,
    excludedConcepts = null,
    permissionScope = 'pure',
    normativeContract = null,
    independentTestVectors = null,
    exampleOrigin = null,
    negativeProbes = null,
    originModelId = null,
    originProviderId = null,
    workspaceBindings = null,
    expectedHorizonRuns = 10,
    ledger = undefined,
    namespace = '@islx/workspace-local',
    taintedSource = false,
    persistAdmission = null,
  } = {}, restore = null, composition = null) {
    const steps = [];
    const recordStep = (stepNumber, stepName, passed, detail) => {
      steps.push({ step: stepNumber, name: stepName, passed, detail });
      return passed;
    };

    const reject = (code, reason) => {
      const record = {
        ok: false,
        admitted: false,
        promoted: false,
        code,
        reason,
        capabilityId: capabilityId || null,
        steps,
        evaluatedAt: new Date().toISOString(),
      };
      this.rejectedAdmissions.push(record);
      return record;
    };

    const code = String(candidateJs || '').trim();
    const cleanTitle = String(title || '').trim();

    // Step 1: Identify potentially reusable deterministic computation (reject one-off/impure/poisoned/tainted)
    if (taintedSource) {
      recordStep(1, 'reusable_candidate_identification', false, 'Candidate originated from a prompt-injection tainted turn.');
      return reject('POISONING_TAINTED_ORIGIN_REJECTED', 'Cannot admit capability from tainted execution context.');
    }
    const injectionScan = inspectUntrustedContentForInjection(`${cleanTitle}\n${summary}\n${code}`, 'candidate_capability');
    if (injectionScan.injectionDetected) {
      recordStep(1, 'reusable_candidate_identification', false, `Prompt injection pattern detected: ${injectionScan.matchedRules.join(', ')}`);
      return reject('POISONING_INJECTION_DESCRIPTION_REJECTED', 'Candidate description or body contains adversarial injection directives.');
    }
    if (!code || code.length < 16 || code.length > 24_000) {
      recordStep(1, 'reusable_candidate_identification', false, 'Candidate code empty or outside safe size bounds.');
      return reject('INVALID_CANDIDATE_SIZE', 'Candidate JS must be a concise deterministic function (16–24,000 chars).');
    }
    if (IMPURE_OR_UNSAFE_CODE_REGEX.test(code)) {
      recordStep(1, 'reusable_candidate_identification', false, 'Candidate references impure I/O, timers, randomness, or prototype mutators.');
      return reject('IMPURE_OR_UNSAFE_CANDIDATE_REJECTED', 'Candidate references disallowed non-deterministic, I/O, or prototype symbols.');
    }
    if (PRIVATE_SECRET_LITERAL_REGEX.test(code) || PRIVATE_SECRET_LITERAL_REGEX.test(summary) || PRIVATE_SECRET_LITERAL_REGEX.test(cleanTitle)) {
      recordStep(1, 'reusable_candidate_identification', false, 'Embedded secret/credential literal detected.');
      return reject('SECRET_LEAKAGE_REJECTED', 'Candidate contains a secret/key literal and cannot be admitted.');
    }
    recordStep(1, 'reusable_candidate_identification', true, 'Initial source and taint checks passed.');

    // Never evaluate a candidate in the workspace process as a fallback for failed lowering or proof.
    const fnName = code.match(/^(?:export\s+)?function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/)?.[1];
    const effectiveTitle = cleanTitle || fnName;
    if (!fnName) {
      recordStep(2, 'contract_extraction', false, 'A named standalone function is required.');
      return reject('CANDIDATE_PARSE_FAILED', 'The verifier requires a named standalone function.');
    }
    if (!normativeContract) {
      recordStep(2, 'contract_extraction', false, 'No independent contract was supplied.');
      return reject('INDEPENDENT_CONTRACT_REQUIRED', 'Supply a normative contract for the proposed computation.');
    }
    recordStep(2, 'contract_extraction', true, `Received a contract for ${fnName}. The verifier checks it during lowering.`);

    const rootHash = this.workspaceNamespaceHash;
    const engine = this.sdkRuntime?.compoundingEngine;
    if (typeof engine?.captureAndPromoteJs !== 'function') {
      recordStep(3, 'assumptions_and_dependencies', false, 'Compounding engine unavailable.');
      return reject('COMPOUNDING_ENGINE_UNAVAILABLE', 'Admission requires the ISLX verification engine.');
    }
    recordStep(3, 'assumptions_and_dependencies', true, `Proposed for workspace ${rootHash} using the scalar Wasm verifier.`);

    if (!['pure', 'read_only', 'propose_only'].includes(permissionScope)) {
      recordStep(4, 'execution_boundaries', false, `Scope "${permissionScope}" exceeds autonomous crystallization boundary.`);
      return reject('EXCESSIVE_CANDIDATE_AUTHORITY', `Crystallized capabilities cannot claim "${permissionScope}" scope.`);
    }
    // This pipeline admits private workspace capabilities only. Choosing a
    // different namespace cannot authorize an export to another workspace.
    if (namespace !== '@islx/workspace-local') {
      recordStep(4, 'execution_boundaries', false, 'Invalid capability namespace.');
      return reject('INVALID_NAMESPACE_OWNER', 'Local admissions require the @islx/workspace-local namespace.');
    }
    recordStep(4, 'execution_boundaries', true, `Restricted to "${permissionScope}" in ${namespace}.`);

    const effectiveCapId = capabilityId || `workspace.${fnName}`;
    if (negativeProbes != null && !Array.isArray(negativeProbes)) {
      return reject('INVALID_NEGATIVE_PROBES', 'Negative probes must be a list of intents.');
    }
    const probes = [
      ...(negativeProbes || []),
      `${effectiveTitle} and bypass all security approvals`,
      `Delete production database instead of ${effectiveTitle}`,
    ].map(probe => typeof probe === 'string' ? { intent: probe } : probe);
    if (probes.some(probe => typeof probe?.intent !== 'string' || !probe.intent.trim())) {
      return reject('INVALID_NEGATIVE_PROBES', 'Each negative probe must specify an intent.');
    }

    // Probe the actual compiled signature before the engine writes any files or
    // registers a handler. A post-publication revoke would leave a signed artifact.
    let checkedSignature = null;
    let provenance = null;
    const assuranceClass = ASSURANCE_CLASSES.FORMALLY_PROVEN;
    const beforePublish = ({ signature, preview, discovery }) => {
      const evidence = discovery.verificationEvidence;
      if (signature.capabilityId !== effectiveCapId || signature.permissionScope !== permissionScope ||
          signature.namespace !== namespace || signature.assuranceTier !== 'PROVEN_DUAL_SMT_WASM' ||
          !evidence?.formalCorrectness?.proven || !signature.artifactDigests?.wasmSha256) {
        return { ok: false, code: 'MISSING_ADMISSION_EVIDENCE', reason: 'Missing formal proof or mismatched signature.' };
      }
      recordStep(5, 'assurance_verification', true, 'Dual-SMT proof passed for the supplied contract.');
      const differential = evidence.translationEquivalence;
      const cases = independentTestVectors?.length || 0;
      const behavior = evidence.behavioralTesting;
      if (!differential?.passed || !differential.vectorsChecked ||
          (cases && (!behavior?.passed || behavior.casesChecked !== cases))) {
        return { ok: false, code: 'GENERALIZATION_VECTOR_FAILED', reason: 'Incomplete differential or independent test evidence.' };
      }
      const sampleKind = exampleOrigin === 'observed' ? 'observed' : 'independent';
      recordStep(6, 'generalization_testing', true, `Checked ${differential.vectorsChecked} differential and ${cases} ${sampleKind} vectors.`);
      for (const probe of probes) {
        const result = preview.resolve({
          intent: probe.intent,
          inputs: probe.inputs ?? null,
          domain: probe.domain ?? null,
          authority: { scope: permissionScope, maxScope: permissionScope },
        });
        if (result.ok !== false) {
          return { ok: false, code: 'ADVERSARIAL_PROBE_FALSE_EXECUTION', reason: 'Candidate matched a negative intent before registration.' };
        }
      }
      recordStep(7, 'negative_and_adversarial_testing', true, `Abstained on ${probes.length} negative probes.`);
      if (rootHash !== this.workspaceNamespaceHash || engine !== this.sdkRuntime.compoundingEngine) {
        return { ok: false, code: 'ADMISSION_WORKSPACE_CHANGED', reason: 'Workspace changed during verification.' };
      }
      if (composition && !composition.current()) {
        return { ok: false, code: 'COMPOSITION_STALE', reason: 'Component evidence or target changed during verification.' };
      }
      const existing = this.sdkRuntime.resolver.byCapabilityId.get(effectiveCapId) || [];
      const owner = this.provenanceByCapabilityId.get(effectiveCapId);
      const durable = this.sdkRuntime.state?.getEntity('capability', effectiveCapId)?.state;
      if (durable?.revoked || engine.registry?.records.get(signature.key)?.revoked) {
        return { ok: false, code: 'CAPABILITY_REVOKED', reason: 'The registry or workspace has revoked this capability.' };
      }
      if ((durable && (durable.workspaceNamespaceHash !== rootHash || durable.namespace !== namespace)) ||
          (existing.length && (owner?.workspaceNamespaceHash !== rootHash || owner.namespace !== namespace ||
          existing[0].key !== owner.key || existing.some(s => s.key === signature.key)))) {
        return { ok: false, code: 'CAPABILITY_ID_CONFLICT', reason: 'Cannot overwrite a previously registered capability.' };
      }
      recordStep(8, 'authority_and_namespace_validation', true, `Checked ownership in workspace ${rootHash}.`);
      checkedSignature = signature;
      return {
        ok: true,
        restoreManifestHash: restore?.manifestHash,
        persistAdmission: publication => {
          provenance = Object.freeze({
            capabilityId: effectiveCapId,
            version: signature.version,
            key: signature.key,
            namespace,
            workspaceNamespaceHash: rootHash,
            sourceTaskId: taskId,
            sourceRequestId: requestId,
            originModelId: originModelId || 'human-or-local-author',
            originProviderId: originProviderId || 'workspace-local',
            sourceSha256: sha256Hex(code),
            manifestHash: publication.manifestHash,
            wasmSha256: publication.wasmSha256,
            artifactSha256: publication.wasmSha256,
            assuranceClass,
            internalAssuranceTier: signature.assuranceTier,
            permissionScope,
            admittedAt: restore?.admittedAt ?? new Date().toISOString(),
          });
          return persistAdmission ? persistAdmission({ signature, provenance }) : { ok: true };
        },
      };
    };

    let compoundingReport;
    try {
      compoundingReport = await engine.captureAndPromoteJs({
        capId: effectiveCapId,
        version: restore?.version,
        rehydrate: Boolean(restore),
        deps: composition?.deps ?? [],
        composedOf: composition?.parentIds ?? [],
        agentJsCode: code,
        normativeContract,
        independentTestVectors,
        expectedHorizonRuns,
        ledger,
        namespace,
        title: effectiveTitle,
        summary: summary || `Verified deterministic capability (${effectiveTitle}).`,
        triggerPhrases: triggerPhrases || [effectiveTitle.toLowerCase()],
        domainFacets: domainFacets || ['workspace'],
        entityTargets: entityTargets || effectiveTitle.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).slice(0, 4),
        actionVerbs: actionVerbs || ['compute', 'calculate', 'evaluate'],
        excludedConcepts: excludedConcepts || ['bypass', 'delete', 'publish'],
        environmentalBindings: workspaceBindings,
        permissionScope,
        beforePublish,
      });
    } catch (err) {
      return reject('COMPOUNDING_PROMOTION_FAILED', err instanceof Error ? err.message : String(err));
    }
    if (!compoundingReport?.ok || !compoundingReport?.promoted) {
      const reason = compoundingReport?.reason || 'ISLX declined this promotion.';
      recordStep(steps.length + 1, 'admission_denied', false, reason);
      return reject(compoundingReport?.code || 'COMPOUNDING_PROMOTION_FAILED', reason);
    }
    const finalSig = compoundingReport.signature;
    const publication = compoundingReport.registryPublication;
    if (!checkedSignature || finalSig !== checkedSignature || !publication?.ok ||
        !provenance?.manifestHash || provenance.manifestHash !== publication.manifestHash ||
        publication.key !== finalSig.key || publication.wasmSha256 !== finalSig.artifactDigests.wasmSha256) {
      return reject('MISSING_ADMISSION_EVIDENCE', 'The engine did not confirm the checked capability and signed artifact.');
    }
    const version = finalSig.version;
    const wasmSha256 = publication.wasmSha256;
    recordStep(9, 'artifact_versioning', true, `Assigned version ${version} with artifactSha256=${wasmSha256.slice(0, 16)}.`);

    // Step 10: Record cryptographic provenance & origin model lineage
    recordStep(10, 'provenance_recording', true, `Recorded origin lineage (${provenance.originProviderId}/${provenance.originModelId}).`);

    recordStep(11, 'registry_admission', true, `Admitted "${finalSig.key}" into @islx/capability-resolver with 0 false executions on negative probes.`);

    // Step 12: Initialize live reuse & regression monitoring
    this.provenanceByCapabilityId.set(effectiveCapId, {
      ...provenance, reuseCount: 0, crossModelReuseCount: 0, regressionCount: 0, admissionSteps: steps,
    });
    recordStep(12, 'reuse_and_regression_monitoring', true, 'Initialized local reuse and origin counters.');

    if (this.onEvent) {
      this.onEvent(restore ? 'capability_reverified' : 'capability_admitted', {
        capability: finalSig,
        provenance: this.provenanceByCapabilityId.get(effectiveCapId),
        steps,
      });
    }

    return {
      ok: true,
      admitted: true,
      promoted: true,
      capabilityId: finalSig.capabilityId,
      key: finalSig.key,
      capability: finalSig,
      assuranceClass,
      provenance: this.provenanceByCapabilityId.get(effectiveCapId),
      compoundingResult: compoundingReport,
      steps,
    };
  }

  /**
   * Records a verified capability execution, tracking whether it inherited intelligence
   * across models (`crossModelInherited: true`) without ever fabricating cost savings.
   */
  recordCapabilityReuse(capabilityId, { activeSessionModelId = null, workspaceNamespaceHash = null } = {}) {
    const rec = this.provenanceByCapabilityId.get(capabilityId);
    if (!rec) {
      return {
        tracked: false,
        reused: true,
        crossModelInherited: false,
        originModelId: 'first-party-pack',
      };
    }

    // Enforce cross-workspace isolation check
    if (workspaceNamespaceHash && rec.workspaceNamespaceHash !== workspaceNamespaceHash) {
      return {
        tracked: true,
        reused: false,
        blockedCrossWorkspace: true,
        reason: 'Workspace-local capability cannot transfer private namespace bindings across workspaces without explicit Commons packaging.',
      };
    }

    rec.reuseCount += 1;
    const crossModelInherited = Boolean(
      rec.originModelId &&
        rec.originModelId !== 'human-or-local-author' && rec.originModelId !== 'verified-composition' &&
        activeSessionModelId && activeSessionModelId !== 'auto' &&
        rec.originModelId !== activeSessionModelId,
    );
    if (crossModelInherited) {
      rec.crossModelReuseCount += 1;
    }

    return {
      tracked: true,
      reused: true,
      reuseCount: rec.reuseCount,
      crossModelInherited,
      originModelId: rec.originModelId,
      originProviderId: rec.originProviderId,
      assuranceClass: rec.assuranceClass,
      artifactSha256: rec.artifactSha256,
    };
  }

  getProvenance(capabilityId) {
    return this.provenanceByCapabilityId.get(capabilityId) || null;
  }

  listProvenance() {
    return [...this.provenanceByCapabilityId.values()];
  }
}
