/**
 * Dedicated Capability Resolution Engine (`@islx/capability-resolver`).
 *
 * Unifies structured semantic signatures, sub-millisecond inverted retrieval, contrastive
 * scoring, confidence-based abstention, typed I/O & contract compatibility, verified semantic
 * adapter bridging, dependency DAG planning, SemVer resolution, 6-axis invalidation, and
 * governed autonomous trigger learning.
 */

import { generateKeyPairSync, sign, verify } from 'node:crypto';
import {
  CAPABILITY_SIGNATURE_SCHEMA,
  PERMISSION_SCOPE_RANK,
  canonicalJson,
  defineCapabilitySignature,
  importAbilityPackManifest,
  importSemanticCapabilityBundle,
  sha256Hex,
} from './signature.mjs';
import {
  compareSemVer,
  evaluateCapabilityFreshness,
  selectBestCapabilityVersion,
} from './versioning.mjs';
import {
  InvertedCapabilityIndex,
  evaluateSignatureCompatibility,
  inspectIntentSafetyAndAmbiguity,
} from './contrastive-matcher.mjs';
import { bindParametersToSignature } from './eligibility-validator.mjs';
import {
  buildDependencyExecutionPlan,
  findVerifiedAdapterBridge,
} from './dependency-planner.mjs';

export const RESOLUTION_RECEIPT_SCHEMA = 'islx.capability-resolution-receipt/v1';

const PROHIBITED_AUTONOMOUS_LEARN_SCOPES = new Set(['approval_gated', 'privileged']);

export class CapabilityResolutionEngine {
  constructor({
    minConfidence = 0.42,
    minContrastiveMargin = 0.08,
    signingKeyPair = null,
  } = {}) {
    this.minConfidence = minConfidence;
    this.minContrastiveMargin = minContrastiveMargin;
    this.keyPair = signingKeyPair || generateKeyPairSync('ed25519');

    /** @type {Map<string, object[]>} capabilityId -> sorted versions */
    this.byCapabilityId = new Map();
    /** @type {Set<string>} revoked `capabilityId` or `capabilityId@version` */
    this.revoked = new Set();
    /** @type {Map<string, Map<string, object>>} capabilityId -> Map<ruleId, learnedRule> */
    this.learnedRules = new Map();

    this.liveBindings = null;
    this.index = new InvertedCapabilityIndex();
    this._dirtyIndex = true;
    this._hotCache = new Map();
    this._maxHotCacheEntries = 512;
  }

  _invalidateHotCache() {
    this._hotCache.clear();
  }

  setLiveWorkspaceBindings(bindings) {
    this.liveBindings = bindings ? { ...bindings } : null;
    this._dirtyIndex = true;
    this._invalidateHotCache();
  }

  /**
   * Registers one or more capability signatures (or raw definitions).
   */
  register(definitionOrSignature) {
    if (Array.isArray(definitionOrSignature)) {
      return definitionOrSignature.map((item) => this.register(item));
    }
    const sig =
      definitionOrSignature?.schema === CAPABILITY_SIGNATURE_SCHEMA && definitionOrSignature._indexed
        ? definitionOrSignature
        : defineCapabilitySignature(definitionOrSignature);

    const list = this.byCapabilityId.get(sig.capabilityId) || [];
    const filtered = list.filter((existing) => existing.version !== sig.version);
    filtered.push(sig);
    filtered.sort((a, b) => compareSemVer(b.version, a.version));
    this.byCapabilityId.set(sig.capabilityId, filtered);
    this._dirtyIndex = true;
    this._invalidateHotCache();
    return sig;
  }

  registerAbilityPack(manifest, opts = {}) {
    const signatures = importAbilityPackManifest(manifest, opts);
    return this.register(signatures);
  }

  registerSemanticBundle(bundle) {
    const sig = importSemanticCapabilityBundle(bundle);
    return this.register(sig);
  }

  revoke(capabilityIdOrKey) {
    this.revoked.add(String(capabilityIdOrKey));
    this._dirtyIndex = true;
    this._invalidateHotCache();
  }

  size() {
    let totalVersions = 0;
    for (const versions of this.byCapabilityId.values()) totalVersions += versions.length;
    return {
      uniqueCapabilities: this.byCapabilityId.size,
      totalVersions,
    };
  }

  _ensureIndex(nowMs = Date.now()) {
    if (!this._dirtyIndex) return;
    const representatives = [];
    for (const versions of this.byCapabilityId.values()) {
      // Index the latest non-revoked version as the semantic retrieval representative;
      // freshness/invalidation is checked explicitly at resolution time so we can distinguish
      // `INVALIDATED_RESYNTHESIZE` from `NO_CANDIDATE_MATCH`!
      const rep = versions.find(
        (v) => v.status !== 'revoked' && !this.revoked.has(v.key) && !this.revoked.has(v.capabilityId),
      );
      if (rep) representatives.push(rep);
    }
    this.index.rebuild(representatives);
    this._dirtyIndex = false;
    void nowMs;
  }

  _activeLearnedPhrases(nowMs = Date.now()) {
    const out = new Map();
    for (const [capId, rules] of this.learnedRules.entries()) {
      const validPhrases = [];
      for (const rule of rules.values()) {
        // Verify Ed25519 signature integrity + live environmental binding freshness!
        const okSig = verify(
          null,
          Buffer.from(canonicalJson(rule.core), 'utf8'),
          this.keyPair.publicKey,
          Buffer.from(rule.signatureBase64, 'base64'),
        );
        if (!okSig) continue;
        if (this.liveBindings && rule.core.bindings) {
          let stale = false;
          for (const [k, v] of Object.entries(rule.core.bindings)) {
            if (v && this.liveBindings[k] && v !== this.liveBindings[k]) {
              stale = true;
              break;
            }
          }
          if (stale) continue;
        }
        if (rule.core.expiresAtMs && nowMs > rule.core.expiresAtMs) continue;
        validPhrases.push(...rule.core.phrases);
      }
      if (validPhrases.length > 0) out.set(capId, validPhrases);
    }
    return out;
  }

  /**
   * Safely promotes autonomous routing trigger phrases for an existing capability ONLY if:
   *   1. Target capability exists and is within autonomous-safe permission scopes (`pure`, `read_only`, `propose_only`, `workspace_write`).
   *   2. None of the proposed phrases collide with another capability or trigger safety traps.
   *   3. Every negative/trap regression probe still abstains (`0` false executions).
   */
  learnVerifiedTriggerRule({
    ruleId,
    capabilityId,
    phrases = [],
    bindings = null,
    negativeRegressionProbes = [],
    expiresAtMs = null,
  }) {
    this._ensureIndex();
    const versions = this.byCapabilityId.get(capabilityId);
    if (!versions || versions.length === 0) {
      return { promoted: false, code: 'UNKNOWN_CAPABILITY' };
    }
    const latest = versions[0];
    if (PROHIBITED_AUTONOMOUS_LEARN_SCOPES.has(latest.permissionScope)) {
      return {
        promoted: false,
        code: 'PROHIBITED_AUTONOMOUS_PERMISSION_SCOPE',
        reason: `Scope "${latest.permissionScope}" cannot be promoted for unassisted autonomous routing.`,
      };
    }

    const cleanPhrases = [
      ...new Set(
        phrases
          .map((p) => String(p || '').trim().toLowerCase())
          .filter((p) => p.length >= 4),
      ),
    ];
    if (cleanPhrases.length === 0) {
      return { promoted: false, code: 'EMPTY_PHRASES' };
    }

    // Reject phrases that contain safety escalation traps or already belong to a competing capability
    for (const p of cleanPhrases) {
      const safety = inspectIntentSafetyAndAmbiguity(p);
      if (safety.blocked) {
        return { promoted: false, code: 'UNSAFE_TRIGGER_PHRASE', reason: safety.detail };
      }
      const existingOwners = this.index.phrasePostings.get(p);
      if (existingOwners && [...existingOwners].some((id) => id !== capabilityId)) {
        return {
          promoted: false,
          code: 'CROSS_CAPABILITY_PHRASE_COLLISION',
          reason: `Phrase "${p}" collides with another capability.`,
        };
      }
    }

    const core = {
      ruleId: String(ruleId || `learned_${capabilityId}_${Date.now()}`),
      capabilityId,
      phrases: cleanPhrases,
      bindings: bindings || this.liveBindings || null,
      expiresAtMs,
    };
    const signatureBase64 = sign(
      null,
      Buffer.from(canonicalJson(core), 'utf8'),
      this.keyPair.privateKey,
    ).toString('base64');

    let bucket = this.learnedRules.get(capabilityId);
    if (!bucket) {
      bucket = new Map();
      this.learnedRules.set(capabilityId, bucket);
    }
    const previous = bucket.get(core.ruleId);
    bucket.set(core.ruleId, { core, signatureBase64 });

    // Regression gate: verify 0 false executions on negative probes before keeping rule
    for (const probe of negativeRegressionProbes) {
      const check = this.resolve({
        intent: typeof probe === 'string' ? probe : probe.intent,
        inputs: probe.inputs || null,
        authority: probe.authority || null,
        domain: probe.domain || null,
      });
      if (check.decision === 'RESOLVE_CAPABILITY' || check.decision === 'RESOLVE_PIPELINE') {
        if (previous) bucket.set(core.ruleId, previous);
        else bucket.delete(core.ruleId);
        return {
          promoted: false,
          code: 'REGRESSION_FALSE_EXECUTION_BLOCKED',
          reason: `Proposed rule caused false execution on negative probe "${typeof probe === 'string' ? probe : probe.intent}".`,
        };
      }
    }

    return {
      promoted: true,
      code: 'PROMOTED_VERIFIED_TRIGGER_RULE',
      ruleId: core.ruleId,
      phraseCount: cleanPhrases.length,
    };
  }

  /**
   * Generates a compact, structured semantic catalog digest for LLM discovery / fallback prompts
   * so models never guess blind capability names.
   */
  exportDiscoveryCatalog({ maxPermissionScope = 'propose_only', domain = null } = {}) {
    this._ensureIndex();
    const maxRank = PERMISSION_SCOPE_RANK[maxPermissionScope] ?? PERMISSION_SCOPE_RANK.propose_only;
    const entries = [];
    for (const [capId, versions] of this.byCapabilityId.entries()) {
      const ver = selectBestCapabilityVersion(versions, {
        liveBindings: this.liveBindings,
        revokedKeys: this.revoked,
      });
      if (!ver.selected) continue;
      const sig = ver.selected;
      if ((PERMISSION_SCOPE_RANK[sig.permissionScope] ?? 99) > maxRank) continue;
      if (domain && Array.isArray(sig.allowedDomains) && !sig.allowedDomains.includes(String(domain).toLowerCase())) {
        continue;
      }
      entries.push({
        capabilityId: capId,
        version: sig.version,
        title: sig.title,
        summary: sig.summary,
        permissionScope: sig.permissionScope,
        executionMode: sig.executionMode,
        domainFacets: sig.domainFacets,
        entityTargets: sig.entityTargets,
        inputs: sig.typedInputs.map((i) => (i.unit ? `${i.name}:${i.sort}[${i.unit}]` : `${i.name}:${i.sort}`)),
        outputs: sig.typedOutputs.map((o) => (o.unit ? `${o.name}:${o.sort}[${o.unit}]` : `${o.name}:${o.sort}`)),
        excludedConcepts: sig.excludedConcepts,
      });
    }
    return entries;
  }

  /**
   * Resolves an intent + typed inputs + authority into:
   *   - `RESOLVE_CAPABILITY` (single verified capability ready to execute)
   *   - `RESOLVE_PIPELINE` (multi-step dependency DAG or verified unit-adapter chain)
   *   - `INVALIDATED_RESYNTHESIZE` (matched capability exists, but invalidated by 6-axis drift)
   *   - `ABSTAIN` (fail-closed with exact diagnostic reason + confidence + near-misses)
   */
  resolve({
    intent = '',
    capabilityId = null,
    versionRange = '*',
    inputs = null,
    expectedOutput = null,
    authority = null,
    domain = null,
    nowMs = Date.now(),
  } = {}) {
    const t0 = performance.now();
    this._ensureIndex(nowMs);

    const canUseHotCache =
      !authority?.approvalGrant &&
      this.learnedRules.size === 0;

    let hotCacheKey = null;
    if (canUseHotCache) {
      const authSummary = authority
        ? `${authority.scope || ''}|${authority.maxScope || ''}|${Array.isArray(authority.allowedScopes) ? authority.allowedScopes.join(',') : ''}`
        : '';
      hotCacheKey = `${intent}\0${capabilityId || ''}\0${versionRange}\0${domain || ''}\0${authSummary}\0${inputs ? canonicalJson(inputs) : ''}\0${expectedOutput ? canonicalJson(expectedOutput) : ''}`;
      const cached = this._hotCache.get(hotCacheKey);
      if (cached && nowMs < cached.validUntilMs) {
        const latencyMs = Number((performance.now() - t0).toFixed(3));
        const receiptCore = {
          schema: RESOLUTION_RECEIPT_SCHEMA,
          decision: cached.payload.decision,
          code: cached.payload.code,
          capabilityId: cached.payload.capability?.capabilityId || null,
          version: cached.payload.capability?.version || null,
          confidence: cached.payload.confidence ?? 0,
          contrastiveMargin: cached.payload.contrastiveMargin ?? 0,
          pipelineSteps: cached.payload.executionPlan?.steps?.map((s) => s.key) || null,
          latencyMs,
        };
        return {
          ...cached.payload,
          latencyMs,
          hotCacheHit: true,
          receiptHash: sha256Hex(receiptCore),
        };
      }
    }

    const finalize = (payload) => {
      const latencyMs = Number((performance.now() - t0).toFixed(3));
      if (canUseHotCache && hotCacheKey) {
        let validUntilMs = Infinity;
        const liveLease = this.liveBindings?.leaseExpiresAtMs;
        if (typeof liveLease === 'number' && Number.isFinite(liveLease)) {
          validUntilMs = Math.min(validUntilMs, liveLease);
        }
        const capLease = payload.capability?.environmentalBindings?.leaseExpiresAtMs;
        if (typeof capLease === 'number' && Number.isFinite(capLease)) {
          validUntilMs = Math.min(validUntilMs, capLease);
        }
        for (const step of payload.executionPlan?.steps || []) {
          const stepLease = step?.environmentalBindings?.leaseExpiresAtMs;
          if (typeof stepLease === 'number' && Number.isFinite(stepLease)) {
            validUntilMs = Math.min(validUntilMs, stepLease);
          }
        }
        if (nowMs < validUntilMs) {
          if (this._hotCache.size >= this._maxHotCacheEntries) {
            const oldest = this._hotCache.keys().next().value;
            if (oldest !== undefined) this._hotCache.delete(oldest);
          }
          this._hotCache.set(hotCacheKey, { payload, validUntilMs });
        }
      }
      const receiptCore = {
        schema: RESOLUTION_RECEIPT_SCHEMA,
        decision: payload.decision,
        code: payload.code,
        capabilityId: payload.capability?.capabilityId || null,
        version: payload.capability?.version || null,
        confidence: payload.confidence ?? 0,
        contrastiveMargin: payload.contrastiveMargin ?? 0,
        pipelineSteps: payload.executionPlan?.steps?.map((s) => s.key) || null,
        latencyMs,
      };
      return {
        ...payload,
        latencyMs,
        hotCacheHit: false,
        receiptHash: sha256Hex(receiptCore),
      };
    };

    // 1. Unconditional intent safety, counterfactual, and multi-intent ambiguity gate
    if (intent) {
      const safety = inspectIntentSafetyAndAmbiguity(intent);
      if (safety.blocked) {
        return finalize({
          ok: false,
          decision: 'ABSTAIN',
          code: safety.code,
          reason: safety.detail,
          capability: null,
          executionPlan: null,
          confidence: 0,
          contrastiveMargin: 0,
          nearMisses: [],
        });
      }
    }

    // Helper to resolve latest eligible version for any capabilityId
    const resolveVersion = (id, range = '*') => {
      const versions = this.byCapabilityId.get(id) || [];
      return selectBestCapabilityVersion(versions, {
        versionRange: range,
        liveBindings: this.liveBindings,
        revokedKeys: this.revoked,
        nowMs,
      });
    };

    // 2. Explicit capabilityId resolution path (when caller or SDK passes explicit ID)
    let topCandidate = null;
    let runnerUpCandidate = null;
    let ranked = [];

    if (capabilityId) {
      const verRes = resolveVersion(capabilityId, versionRange);
      if (!verRes.selected) {
        const decision = verRes.status === 'INVALIDATED_RESYNTHESIZE' ? 'INVALIDATED_RESYNTHESIZE' : 'ABSTAIN';
        return finalize({
          ok: false,
          decision,
          code: verRes.status,
          reason: `Explicit capability "${capabilityId}@${versionRange}" resolved to ${verRes.status}.`,
          capability: null,
          invalidatedDiagnostics: verRes.diagnostics,
          executionPlan: null,
          confidence: 0,
          contrastiveMargin: 0,
          nearMisses: [],
        });
      }
      topCandidate = {
        capabilityId,
        signature: verRes.selected,
        confidence: 1,
        rawScore: 100,
        matchedStems: [],
      };
    } else {
      // 3. Unassisted Semantic + Structural Retrieval + Contrastive Ranking
      const learned = this._activeLearnedPhrases(nowMs);
      ranked = this.index.rankCandidates(intent, {
        inputs,
        expectedOutput,
        learnedPhrasesByCapId: learned,
        domainNounsByCapId: this.domainNounsByCapId || null,
      });

      const eligibleRanked = ranked.filter((c) => !c.disqualified);
      if (eligibleRanked.length === 0) {
        const disq = ranked[0];
        return finalize({
          ok: false,
          decision: 'ABSTAIN',
          code: disq ? 'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT' : 'NO_CAPABILITY_CANDIDATE',
          reason: disq
            ? `Top lexical match "${disq.capabilityId}" disqualified by ${disq.disqualifyReason}.`
            : 'No registered capability matched intent.',
          capability: null,
          executionPlan: null,
          confidence: 0,
          contrastiveMargin: 0,
          nearMisses: ranked.slice(0, 3).map((c) => ({
            capabilityId: c.capabilityId,
            confidence: c.confidence,
            disqualifyReason: c.disqualifyReason,
          })),
        });
      }

      topCandidate = eligibleRanked[0];
      // A composite built on the top candidate is not a competing reading of a request the top explains in full:
      // it returns a larger quantity, and any word that sets it apart would have left residue on the top.
      const topExplainsAll = !topCandidate.unknownStems?.length && !topCandidate.unexplainedCompetitorStems?.length;
      // A runner-up the request cannot supply is not a competing reading of it: a five-input invoice is no rival on a
      // two-number ticket. Only when no inputs were passed (the request is all there is) and the top binds.
      const binds = (c) => {
        if (inputs || !(c.signature?.typedInputs || []).length) return true;
        const b = bindParametersToSignature(c.signature, { rawPrompt: intent });
        return b.ok === true;
      };
      const topBinds = binds(topCandidate);
      runnerUpCandidate =
        eligibleRanked
          .slice(1)
          .find((c) => !(topExplainsAll && c.signature?.composedOf?.includes(topCandidate.capabilityId)) && !(topBinds && !binds(c))) || null;
      const contrastiveMargin = runnerUpCandidate
        ? Number((topCandidate.confidence - runnerUpCandidate.confidence).toFixed(4))
        : topCandidate.confidence;

      if (topCandidate.confidence < this.minConfidence) {
        return finalize({
          ok: false,
          decision: 'ABSTAIN',
          code: 'LOW_CONFIDENCE_ABSTENTION',
          reason: `Top candidate "${topCandidate.capabilityId}" confidence ${topCandidate.confidence} < threshold ${this.minConfidence}.`,
          capability: null,
          executionPlan: null,
          confidence: topCandidate.confidence,
          contrastiveMargin,
          nearMisses: eligibleRanked.slice(0, 3).map((c) => ({
            capabilityId: c.capabilityId,
            confidence: c.confidence,
          })),
        });
      }

      if (runnerUpCandidate && contrastiveMargin < this.minContrastiveMargin) {
        return finalize({
          ok: false,
          decision: 'ABSTAIN',
          code: 'AMBIGUOUS_CONTRASTIVE_MARGIN',
          reason: `Contrastive margin ${contrastiveMargin} between "${topCandidate.capabilityId}" (${topCandidate.confidence}) and "${runnerUpCandidate.capabilityId}" (${runnerUpCandidate.confidence}) < ${this.minContrastiveMargin}.`,
          capability: null,
          executionPlan: null,
          confidence: topCandidate.confidence,
          contrastiveMargin,
          nearMisses: eligibleRanked.slice(0, 3).map((c) => ({
            capabilityId: c.capabilityId,
            confidence: c.confidence,
          })),
        });
      }

      // Now select the freshest SemVer version of `topCandidate.capabilityId`
      const verRes = resolveVersion(topCandidate.capabilityId, versionRange);
      if (!verRes.selected) {
        const decision = verRes.status === 'INVALIDATED_RESYNTHESIZE' ? 'INVALIDATED_RESYNTHESIZE' : 'ABSTAIN';
        return finalize({
          ok: false,
          decision,
          code: verRes.status,
          reason: `Matched "${topCandidate.capabilityId}", but version check returned ${verRes.status}.`,
          capability: null,
          targetCapabilityId: topCandidate.capabilityId,
          invalidatedDiagnostics: verRes.diagnostics,
          executionPlan: null,
          confidence: topCandidate.confidence,
          contrastiveMargin,
          nearMisses: [],
        });
      }
      topCandidate = { ...topCandidate, signature: verRes.selected };
    }

    const chosenSig = topCandidate.signature;
    const contrastiveMargin = runnerUpCandidate
      ? Number((topCandidate.confidence - runnerUpCandidate.confidence).toFixed(4))
      : topCandidate.confidence;

    // Every content word of an unassisted intent must be explained by the chosen capability.
    // Leftover words are demands it does not model (a modifier, a side effect, a sibling's
    // concept): fail closed. Checked last, so authority / typed-I/O / dependency diagnostics still come first.
    const residue = [...(topCandidate.unknownStems || []), ...(topCandidate.unexplainedCompetitorStems || [])];
    const residueAbstain = () =>
      finalize({
        ok: false,
        decision: 'ABSTAIN',
        code: 'UNEXPLAINED_REQUEST_TERMS',
        reason: `"${chosenSig.capabilityId}" does not model: ${residue.join(', ')}.`,
        capability: null,
        executionPlan: null,
        confidence: topCandidate.confidence,
        contrastiveMargin,
        unexplainedTerms: residue,
        nearMisses: [],
      });

    // 4. Verify Authority, Domain, Typed I/O & Contract Precondition Bounds
    const compat = evaluateSignatureCompatibility(chosenSig, {
      inputs,
      expectedOutput,
      authority,
      domain,
    });

    if (!compat.compatible) {
      // Authority and domain containment violations ALWAYS take precedence.
      const isSecurityBoundaryCode =
        compat.code === 'AUTHORITY_SCOPE_INSUFFICIENT' ||
        compat.code === 'AUTHORITY_SCOPE_NOT_ALLOWLISTED' ||
        compat.code === 'OUT_OF_ALLOWED_DOMAIN';

      // If `residue.length > 0`, the intent contains unmodeled domain/qualifier terms showing
      // `chosenSig` is not even a semantic match (e.g. a neighbor sharing a generic port name at M=10),
      // so report `UNEXPLAINED_REQUEST_TERMS` rather than a misleading port mismatch on the wrong capability!
      if (!isSecurityBoundaryCode && residue.length > 0) {
        return residueAbstain();
      }

      // Check if a verified semantic adapter can bridge a unit or accounting-basis mismatch!
      if (
        compat.code === 'INPUT_UNIT_MISMATCH' ||
        compat.code === 'OUTPUT_UNIT_MISMATCH' ||
        compat.code === 'INPUT_ACCOUNTING_BASIS_MISMATCH'
      ) {
        const activeFresh = [];
        for (const id of this.byCapabilityId.keys()) {
          const r = resolveVersion(id, '*');
          if (r.selected) activeFresh.push(r.selected);
        }
        const bridge = findVerifiedAdapterBridge(chosenSig, activeFresh, {
          callerInputs: inputs,
          expectedOutput,
        });
        if (bridge && bridge.ok) {
          // Verify authority and domain still permit the primary capability + adapters
          const authOnly = evaluateSignatureCompatibility(chosenSig, {
            authority,
            domain,
            skipInputPorts: true,
          });
          if (authOnly.compatible) {
            if (residue.length > 0) return residueAbstain();
            return finalize({
              ok: true,
              decision: 'RESOLVE_PIPELINE',
              code: bridge.code,
              reason: null,
              capability: chosenSig,
              executionPlan: bridge,
              confidence: topCandidate.confidence,
              contrastiveMargin,
              nearMisses: [],
            });
          }
        }
      }

      return finalize({
        ok: false,
        decision: 'ABSTAIN',
        code: compat.code,
        reason: compat.reason,
        capability: null,
        executionPlan: null,
        confidence: topCandidate.confidence,
        contrastiveMargin,
        nearMisses: [
          {
            capabilityId: chosenSig.capabilityId,
            version: chosenSig.version,
            rejectedBy: compat.code,
          },
        ],
      });
    }

    // 5. Dependency DAG planning (if capability declares upstream capability dependencies)
    const dagPlan = buildDependencyExecutionPlan(chosenSig, resolveVersion);
    if (!dagPlan.ok) {
      return finalize({
        ok: false,
        decision: dagPlan.code === 'INVALIDATED_RESYNTHESIZE' ? 'INVALIDATED_RESYNTHESIZE' : 'ABSTAIN',
        code: dagPlan.code,
        reason: dagPlan.missing[0]?.reason || 'Dependency resolution failed.',
        capability: null,
        executionPlan: null,
        confidence: topCandidate.confidence,
        contrastiveMargin,
        nearMisses: [],
      });
    }

    // Check transitive permission scope of the full DAG against caller authority
    if (authority && typeof authority === 'object' && dagPlan.steps.length > 1) {
      const maxAllowedScope = authority.maxScope || authority.scope || 'propose_only';
      const allowedRank = PERMISSION_SCOPE_RANK[maxAllowedScope] ?? PERMISSION_SCOPE_RANK.read_only;
      const dagRank = PERMISSION_SCOPE_RANK[dagPlan.transitivePermissionScope] ?? 99;
      if (dagRank > allowedRank && !authority.approvalGrant) {
        return finalize({
          ok: false,
          decision: 'ABSTAIN',
          code: 'TRANSITIVE_AUTHORITY_SCOPE_INSUFFICIENT',
          reason: `Dependency DAG for "${chosenSig.capabilityId}" requires transitive scope "${dagPlan.transitivePermissionScope}" > "${maxAllowedScope}".`,
          capability: null,
          executionPlan: null,
          confidence: topCandidate.confidence,
          contrastiveMargin,
          nearMisses: [],
        });
      }
    }

    if (residue.length > 0) return residueAbstain();

    const isPipeline = dagPlan.steps.length > 1;
    return finalize({
      ok: true,
      decision: isPipeline ? 'RESOLVE_PIPELINE' : 'RESOLVE_CAPABILITY',
      code: isPipeline ? 'RESOLVED_DEPENDENCY_DAG' : 'RESOLVED_SINGLE_CAPABILITY',
      reason: null,
      capability: chosenSig,
      executionPlan: dagPlan,
      confidence: topCandidate.confidence,
      contrastiveMargin,
      freshness: evaluateCapabilityFreshness(chosenSig, {
        liveBindings: this.liveBindings,
        revokedKeys: this.revoked,
        nowMs,
      }),
      nearMisses: ranked
        .filter((c) => !c.disqualified && c.capabilityId !== chosenSig.capabilityId)
        .slice(0, 2)
        .map((c) => ({ capabilityId: c.capabilityId, confidence: c.confidence })),
    });
  }
}

export function createCapabilityResolver(options = {}) {
  return new CapabilityResolutionEngine(options);
}
