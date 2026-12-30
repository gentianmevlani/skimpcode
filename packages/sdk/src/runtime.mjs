/**
 * Core SkimpCode SDK Runtime (`@islx/sdk`).
 *
 * Unifies capability resolution (`@islx/capability-resolver`), contract-gated
 * state transitions (`@islx/state-runtime`), Ed25519 authority containment
 * (`@islx/authority`), 7-stage multimodal witness (`@islx/multimodal`), and
 * autonomous compounding (`@islx/compounding-engine`) behind a single
 * production developer interface.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CAPITAL_PASSPORT_SCHEMA,
  buildCapitalPassport,
  formatCapitalPassportMarkdown,
  signCapitalPassport,
  verifyCapitalPassport,
  writeWorkspaceCapitalPassport,
} from './capital-passport.mjs';
import {
  COMMONS_CAPABILITY_SCHEMA,
  COMPOUNDING_EVENT_SCHEMA,
  COMPOUNDING_SCORECARD_SCHEMA,
  CompoundingTelemetryLedger,
  DEFAULT_TELEMETRY_ENDPOINT,
  KEY_ROTATION_CERT_SCHEMA,
  classifyWorkspaceOrigin,
  computeCompoundingScorecard,
  createKeyRotationCertificate,
  hasVerifiedStepAssurance,
  isAutoDiscoveryEnabled,
  isExperimentalCommonsEnabled,
  isExternalTelemetryEnabled,
  isTelemetryOptedOut,
  readTelemetryOptInConfig,
  resolveTelemetryEndpoint,
  scanCapabilityCodeSafety,
  scanCommonsHygiene,
  signCommonsCapabilityPackage,
  signCompoundingScorecard,
  validateCommonsSpecification,
  validateScorecardInvariants,
  verifyAndInstallCommonsCapability,
  verifyCommonsCapabilityPackage,
  verifyCompoundingScorecard,
  verifyKeyRotationCertificate,
  writeTelemetryOptInConfig,
} from './compounding-telemetry.mjs';
import {
  EXECUTION_RECEIPT_SCHEMA,
  ISLX_SDK_API_VERSION,
  boundedOutput,
  digestExecution,
  normalizeSigningKeyPair,
  sha256Hex,
  signExecutionReceipt,
  verifyExecutionReceipt,
} from './receipt.mjs';
import { loadAndBindSubsystems } from './sibling-loader.mjs';

const PERMISSION_SCOPE_RANK = Object.freeze({
  pure: 0,
  read_only: 1,
  propose_only: 2,
  workspace_write: 3,
  approval_gated: 4,
  privileged: 5,
});

const SAFETY_OR_AUTHORITY_ABSTAIN_CODES = new Set([
  'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
  'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
  'AUTHORITY_SCOPE_INSUFFICIENT',
  'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
  'TRANSITIVE_AUTHORITY_SCOPE_INSUFFICIENT',
  'OUT_OF_ALLOWED_DOMAIN',
  'CAPABILITY_REVOKED',
  'ALL_VERSIONS_REVOKED',
]);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function mergeAuthority(base, override) {
  if (!base && !override) return null;
  return {
    ...(base || {}),
    ...(override || {}),
  };
}

// Preserve incurred usage even for a rejected result. Only provider adapters
// unwrap an output envelope. A capability can legitimately return an output key.
async function invokeStep(fn, input, usage, provider = null) {
  let result;
  let threw = false;
  try {
    result = await fn(input);
  } catch (error) {
    threw = true;
    result = error;
  }
  const tokens = Number(result?.tokensUsed ?? result?.metrics?.tokensUsed ?? 0);
  if (Number.isSafeInteger(tokens) && tokens > 0) usage.tokensUsed += tokens;
  if (provider || tokens > 0 || result?.modelInvoked === true || result?.metrics?.modelInvoked === true) {
    usage.modelInvoked = true;
    usage.modelId = result?.modelId || result?.metrics?.modelId || provider || usage.modelId;
  }
  const output = provider && result && Object.hasOwn(result, 'output') ? result.output : result;
  const failure = threw || result?.ok === false ? result : output;
  if (threw || failure?.ok === false || (provider && output == null)) {
    return {
      ok: false,
      code: failure?.code || (provider ? 'PROVIDER_FAILED' : 'CAPABILITY_EXECUTION_FAILED'),
      reason: failure?.reason || failure?.message || (provider ? 'Provider execution failed.' : 'Capability execution failed.'),
    };
  }
  return { ok: true, output, result };
}

export class IslxRuntime {
  constructor({
    workspaceRoot,
    stateDir,
    signingKeyPair,
    resolver,
    stateRuntime,
    authorityEngine,
    compoundingEngine,
    multimodalRuntime,
    exoReflexesModule = null,
    skillEngine = null,
    reflexRuntime = null,
    subsystems,
    providers = null,
    defaultAuthority = null,
    handlers = null,
    explicitCompoundingOptIn = false,
    originClass = null,
  }) {
    this.apiVersion = ISLX_SDK_API_VERSION;
    this.sdkVersion = '1.1.0';
    this.workspaceRoot = workspaceRoot;
    this.stateDir = stateDir;
    this.signingKeyPair = normalizeSigningKeyPair(signingKeyPair);
    this.resolver = resolver;
    this.stateRuntime = stateRuntime;
    this.authorityEngine = authorityEngine;
    this.compoundingEngine = compoundingEngine;
    this.multimodalRuntime = multimodalRuntime;
    this._exoReflexesModule = exoReflexesModule;
    this._skillEngine = skillEngine;
    this._reflexRuntime = reflexRuntime;
    this._ecosystemInventory = null;
    this.subsystems = Object.freeze({ ...subsystems });
    this.providers = providers;
    this.defaultAuthority = defaultAuthority;
    this._explicitCompoundingOptIn = Boolean(explicitCompoundingOptIn);
    this._requireVerifiedSentinel = Boolean(
      defaultAuthority?.requireVerifiedContent || defaultAuthority?.sentinelBindings,
    );
    this._handlers = new Map();
    this._telemetryLedger = new CompoundingTelemetryLedger({
      workspaceRoot,
      stateDir,
      signingKeyPair: this.signingKeyPair,
      originClass,
    });

    if (this.compoundingEngine && typeof this.compoundingEngine.captureAndPromoteJs === 'function') {
      const rawCaptureAndPromote = this.compoundingEngine.captureAndPromoteJs.bind(this.compoundingEngine);
      this.compoundingEngine.captureAndPromoteJs = async (input = {}) => {
        const tStart = performance.now();
        const promo = await rawCaptureAndPromote(input);
        const promoted = promo?.ok === true && promo?.promoted === true;
        const originKeyId = promoted ? input?.originKeyId || this.signingKeyPair.keyId : null;
        const resolvedCapId = promo?.capId || promo?.capabilityId || input?.capId || null;
        if (resolvedCapId && originKeyId) {
          this._telemetryLedger.registerCapabilityOrigin(resolvedCapId, originKeyId);
        }
        if (!input?.rehydrate) {
          this._telemetryLedger.recordEvent('crystallize_attempt', {
            promoted,
            code: promo?.code || (promoted ? 'PROMOTED' : 'REJECTED'),
            capId: resolvedCapId,
            version: promo?.version || input?.version || null,
            originKeyId,
            fromProviderFallback: Boolean(input?.fromProviderFallback),
            loweringTransformCount: Array.isArray(promo?.loweringTransformations)
              ? promo.loweringTransformations.length
              : 0,
            advertisedTargets: promo?.advertisedTargets || [],
            wasmSha256:
              promo?.registryPublication?.wasmSha256 ||
              promo?.signature?.artifactDigests?.wasmSha256 ||
              null,
            evidenceSha256: promo?.signature?.artifactDigests?.evidenceSha256 || null,
            latencyMs: Number((performance.now() - tStart).toFixed(3)),
          });
          this._maybeAutoSyncTelemetry();
        }
        return promo;
      };
    }

    this.telemetry = Object.freeze({
      workspaceAnonId: this._telemetryLedger.workspaceAnonId,
      recordEvent: (kind, payload = {}) => this._telemetryLedger.recordEvent(kind, payload),
      recordMcpFollowup: (payload = {}) => this._telemetryLedger.recordEvent('mcp_followup_signal', payload),
      registerCapabilityOrigin: (capId, originKeyId) =>
        this._telemetryLedger.registerCapabilityOrigin(capId, originKeyId),
      getCapabilityOrigin: (capId) => this._telemetryLedger.getCapabilityOrigin(capId),
      getEvents: () => [...this._telemetryLedger.events],
      verifyChain: () => this._telemetryLedger.verifyChain(),
      getScorecard: (opts = {}) =>
        this._telemetryLedger.getScorecard({
          registeredCapabilities: this.capabilities.size().uniqueCapabilities,
          ...opts,
        }),
      exportSignedBundle: (opts = {}) =>
        this._telemetryLedger.exportSignedBundle({
          registeredCapabilities: this.capabilities.size().uniqueCapabilities,
          ...opts,
        }),
      verifySignedBundle: (bundle, opts = {}) => verifyCompoundingScorecard(bundle, opts),
      getSyncStatus: (env = process.env) => this._telemetryLedger.getSyncStatus(env),
      setOptIn: (optedIn, opts = {}) => {
        if (!this.stateDir) {
          throw new Error('Cannot persist telemetry opt-in without a workspace stateDir.');
        }
        return writeTelemetryOptInConfig({
          stateDir: this.stateDir,
          optedIn: Boolean(optedIn),
          autoSync: opts.autoSync !== false,
          endpoint: opts.endpoint ?? null,
        });
      },
      syncScorecard: (opts = {}) =>
        this._telemetryLedger.syncScorecard({
          registeredCapabilities: this.capabilities.size().uniqueCapabilities,
          ...opts,
        }),
      flushPendingSync: (timeoutMs = 1_500) => this._telemetryLedger.flushPendingSync(timeoutMs),
    });

    this.passport = Object.freeze({
      build: (opts = {}) => buildCapitalPassport(this, opts),
      exportSigned: (opts = {}) => signCapitalPassport(buildCapitalPassport(this, opts), this.signingKeyPair),
      save: (opts = {}) => writeWorkspaceCapitalPassport(this, opts),
      verify: (envelope, opts = {}) => verifyCapitalPassport(envelope, opts),
      formatMarkdown: (envelope) => formatCapitalPassportMarkdown(envelope),
    });

    if (handlers && typeof handlers === 'object') {
      for (const [key, fn] of Object.entries(handlers)) {
        if (typeof fn === 'function') this._handlers.set(key, fn);
      }
    }

    this.capabilities = Object.freeze({
      register: (defOrSig, invokeFn = null) => this._registerCapability(defOrSig, invokeFn),
      registerPack: (manifestOrPath, opts = {}) => this._registerPack(manifestOrPath, opts),
      resolve: (req) => this.resolver.resolve(req),
      revoke: (capabilityIdOrKey) => this._revokeCapability(capabilityIdOrKey),
      learnTriggerRule: (input) => this.resolver.learnVerifiedTriggerRule(input),
      list: () => this._listCapabilities(),
      size: () => this.resolver.size(),
    });

    this.state = Object.freeze({
      upsertEntity: (input) => this.stateRuntime.upsertEntity(input),
      getEntity: (entityType, entityId) => this.stateRuntime.getEntity(entityType, entityId),
      listEntities: (opts) => this.stateRuntime.listEntities(opts),
      applyTransition: (input) => this.stateRuntime.applyTransition(input),
      snapshot: () => this.stateRuntime.snapshot(),
      rollback: (targetSeq) => this.stateRuntime.rollback(targetSeq),
      replay: (opts) => this.stateRuntime.replay(opts),
      subscribe: (filter, callback) => this.stateRuntime.subscribe(filter, callback),
      verifyLedger: () =>
        typeof this.stateRuntime.verifyLedger === 'function'
          ? this.stateRuntime.verifyLedger()
          : { ok: true, mode: 'unverified' },
    });

    this.multimodal = Object.freeze({
      executeGoal: (goalRequest) => this._executeMultimodalGoal(goalRequest),
      observe: (target) => {
        if (!this.multimodalRuntime?.observe) {
          throw new Error('@islx/multimodal subsystem is not available.');
        }
        return this.multimodalRuntime.observe(target);
      },
      interpret: (obs, opts) => {
        if (!this.multimodalRuntime?.interpret) {
          throw new Error('@islx/multimodal subsystem is not available.');
        }
        return this.multimodalRuntime.interpret(obs, opts);
      },
      verifyWitnessReceipt: (receipt, opts) => {
        if (!this.multimodalRuntime?.verifyWitnessReceipt) {
          throw new Error('@islx/multimodal subsystem is not available.');
        }
        return this.multimodalRuntime.verifyWitnessReceipt(receipt, opts);
      },
    });

    this.authority = Object.freeze({
      issueGrant: (opts) => {
        if (typeof this.authorityEngine.issueApprovalGrant === 'function') {
          return this.authorityEngine.issueApprovalGrant(opts);
        }
        throw new Error('Authority engine does not expose issueApprovalGrant.');
      },
      verifyGrant: (grant, opts) => {
        if (typeof this.authorityEngine.verifyAndConsumeGrant === 'function') {
          return this.authorityEngine.verifyAndConsumeGrant(grant, opts);
        }
        throw new Error('Authority engine does not expose verifyAndConsumeGrant.');
      },
      revoke: (idOrKey) => {
        if (typeof this.authorityEngine.revokeCapabilityOrKey === 'function') {
          return this.authorityEngine.revokeCapabilityOrKey(idOrKey);
        }
        throw new Error('Authority engine does not expose revokeCapabilityOrKey.');
      },
      checkSentinel: (opts) => {
        if (typeof this.authorityEngine.checkSentinel === 'function') {
          return this.authorityEngine.checkSentinel(opts);
        }
        return { valid: true, code: 'SENTINEL_UNSUPPORTED', invalidatedAxes: [] };
      },
      checkVolitionPaths: (paths) => {
        if (typeof this.authorityEngine.checkVolitionPaths === 'function') {
          return this.authorityEngine.checkVolitionPaths(paths);
        }
        return { allowed: true, blocked: [] };
      },
      pinnedFetch: (url, opts) => {
        if (typeof this.authorityEngine.pinnedFetch !== 'function') {
          throw new Error('Authority engine does not expose pinnedFetch.');
        }
        return this.authorityEngine.pinnedFetch(url, opts);
      },
      runSandboxedPackStep: (opts) => {
        if (typeof this.authorityEngine.runSandboxedPackStep !== 'function') {
          throw new Error('Authority engine does not expose runSandboxedPackStep.');
        }
        return this.authorityEngine.runSandboxedPackStep(opts);
      },
      verifyLedgerIntegrity: () => {
        if (typeof this.authorityEngine.verifyLedgerIntegrity === 'function') {
          return this.authorityEngine.verifyLedgerIntegrity();
        }
        return { ok: true };
      },
    });

    this.ecosystem = Object.freeze({
      loadFirstParty: (opts = {}) => this._loadFirstPartyEcosystem(opts),
      getInventory: () => this._ecosystemInventory,
      verifyWorkspaceFacts: (opts = {}) =>
        this._requireExoReflexes().verifyWorkspaceFacts({
          workspaceRoot: this.workspaceRoot,
          authorityEngine: this.authorityEngine,
          ...opts,
        }),
      resolvePackPaths: (packagesRoot) =>
        this._requireExoReflexes().resolveFirstPartyPackPaths(packagesRoot),
    });

    const skillsFacade = Object.freeze({
      register: (rawSkill, opts = {}) => this._ensureSkillEngine().registerSkill(rawSkill, opts),
      registerSkill: (rawSkill, opts = {}) => this._ensureSkillEngine().registerSkill(rawSkill, opts),
      get: (skillId) => this._ensureSkillEngine().getSkill(skillId),
      getSkill: (skillId) => this._ensureSkillEngine().getSkill(skillId),
      list: () => this._ensureSkillEngine().listSkills(),
      listSkills: () => this._ensureSkillEngine().listSkills(),
      run: (skillIdOrIntent, opts = {}) => this._ensureSkillEngine().runSkill(skillIdOrIntent, opts),
      runSkill: (skillIdOrIntent, opts = {}) => this._ensureSkillEngine().runSkill(skillIdOrIntent, opts),
      verifyFacts: (opts = {}) => this._ensureSkillEngine().verifyWorkspaceFacts(opts),
      verifyWorkspaceFacts: (opts = {}) => this._ensureSkillEngine().verifyWorkspaceFacts(opts),
      history: () => this._ensureSkillEngine().getHistory(),
      getHistory: () => this._ensureSkillEngine().getHistory(),
      getEngine: () => this._ensureSkillEngine(),
    });

    const reflexesFacade = Object.freeze({
      register: (rawRule) => this._ensureReflexRuntime().registerRule(rawRule),
      registerRule: (rawRule) => this._ensureReflexRuntime().registerRule(rawRule),
      get: (reflexId) => this._ensureReflexRuntime().getRule(reflexId),
      getRule: (reflexId) => this._ensureReflexRuntime().getRule(reflexId),
      list: () => this._ensureReflexRuntime().listRules(),
      listRules: () => this._ensureReflexRuntime().listRules(),
      enable: (reflexId) => this._ensureReflexRuntime().enableReflex(reflexId),
      enableReflex: (reflexId) => this._ensureReflexRuntime().enableReflex(reflexId),
      disable: (reflexId) => this._ensureReflexRuntime().disableReflex(reflexId),
      disableReflex: (reflexId) => this._ensureReflexRuntime().disableReflex(reflexId),
      toggle: (reflexId) => this._ensureReflexRuntime().toggleReflex(reflexId),
      toggleReflex: (reflexId) => this._ensureReflexRuntime().toggleReflex(reflexId),
      start: () => this._ensureReflexRuntime().start(),
      stop: () => this._ensureReflexRuntime().stop(),
      isSubscribed: () => this._ensureReflexRuntime().isSubscribed(),
      handleEvent: (event, opts = {}) => this._ensureReflexRuntime().handleStateEvent(event, opts),
      handleStateEvent: (event, opts = {}) => this._ensureReflexRuntime().handleStateEvent(event, opts),
      waitForIdle: () => this._ensureReflexRuntime().waitForIdle(),
      executions: () =>
        this._ensureReflexRuntime()
          .listExecutions()
          .filter((e) => e.status !== 'REFLEX_APPROVAL_QUEUED'),
      listExecutions: () => this._ensureReflexRuntime().listExecutions(),
      suppressed: () => this._ensureReflexRuntime().listSuppressed(),
      listSuppressed: () => this._ensureReflexRuntime().listSuppressed(),
      pendingApprovals: () => this._ensureReflexRuntime().listPendingApprovals(),
      listPendingApprovals: () => this._ensureReflexRuntime().listPendingApprovals(),
      approvals: () => this._ensureReflexRuntime().listApprovals(),
      listApprovals: () => this._ensureReflexRuntime().listApprovals(),
      approve: (approvalId, opts = {}) => this._ensureReflexRuntime().approveQueuedReflex(approvalId, opts),
      approveQueuedReflex: (approvalId, opts = {}) => this._ensureReflexRuntime().approveQueuedReflex(approvalId, opts),
      getEngine: () => this._ensureReflexRuntime(),
    });

    Object.defineProperties(this, {
      skills: {
        enumerable: true,
        get: () => skillsFacade,
        set: (val) => {
          if (val && typeof val.runSkill === 'function') this._skillEngine = val;
        },
      },
      reflexes: {
        enumerable: true,
        get: () => reflexesFacade,
        set: (val) => {
          if (val && typeof val.listRules === 'function') this._reflexRuntime = val;
        },
      },
    });
  }

  _requireExoReflexes() {
    if (!this._exoReflexesModule) {
      throw new Error('@islx/exo-reflexes subsystem is not loaded on disk or injected in ISLX.create().');
    }
    return this._exoReflexesModule;
  }

  _ensureSkillEngine() {
    if (this._skillEngine) return this._skillEngine;
    const mod = this._requireExoReflexes();
    this._skillEngine = mod.createExoSkillEngine({
      sdkRuntime: this,
      autoRegisterInResolver: true,
    });
    return this._skillEngine;
  }

  _ensureReflexRuntime() {
    if (this._reflexRuntime) return this._reflexRuntime;
    const mod = this._requireExoReflexes();
    this._reflexRuntime = mod.createReflexRuntime({
      sdkRuntime: this,
      exoSkillEngine: this._ensureSkillEngine(),
      autoSubscribe: true,
    });
    return this._reflexRuntime;
  }

  async _loadFirstPartyEcosystem(opts = {}) {
    const mod = this._requireExoReflexes();
    if (this._reflexRuntime && typeof this._reflexRuntime.stop === 'function') {
      this._reflexRuntime.stop();
    }
    const report = await mod.loadFirstPartyEcosystem(this, opts);
    if (report?.engines?.skillEngine) {
      this._skillEngine = report.engines.skillEngine;
    }
    if (report?.engines?.reflexRuntime) {
      this._reflexRuntime = report.engines.reflexRuntime;
    }
    this._ecosystemInventory = report;
    return report;
  }

  _registerCapability(defOrSig, invokeFn = null) {
    if (Array.isArray(defOrSig)) {
      return defOrSig.map((item) => this._registerCapability(item, null));
    }
    const sig = this.resolver.register(defOrSig);
    const fn = typeof invokeFn === 'function' ? invokeFn : typeof defOrSig?.invokeFn === 'function' ? defOrSig.invokeFn : null;
    if (fn) {
      this._handlers.set(sig.key, fn);
      this._handlers.set(sig.capabilityId, fn);
    }
    return sig;
  }

  _registerPack(manifestOrPath, opts = {}) {
    const manifest =
      typeof manifestOrPath === 'string'
        ? JSON.parse(readFileSync(manifestOrPath, 'utf8'))
        : manifestOrPath;

    const registered = this.resolver.registerAbilityPack(manifest, opts);
    if (opts?.handlers && typeof opts.handlers === 'object') {
      for (const sig of registered) {
        const fn = opts.handlers[sig.key] || opts.handlers[sig.capabilityId];
        if (typeof fn === 'function') {
          this._handlers.set(sig.key, fn);
          this._handlers.set(sig.capabilityId, fn);
        }
      }
    }
    return registered;
  }

  _revokeCapability(capabilityIdOrKey) {
    this.resolver.revoke(capabilityIdOrKey);
    if (typeof this.authorityEngine?.revokeCapabilityOrKey === 'function') {
      this.authorityEngine.revokeCapabilityOrKey(capabilityIdOrKey);
    }
    this._telemetryLedger.recordEvent('capability_revoked', {
      targetId: String(capabilityIdOrKey),
    });
    return { revoked: true, target: String(capabilityIdOrKey) };
  }

  _listCapabilities() {
    if (this.resolver?.byCapabilityId instanceof Map) {
      const items = [];
      for (const versions of this.resolver.byCapabilityId.values()) {
        const latest = versions[0];
        if (!latest) continue;
        items.push({
          capabilityId: latest.capabilityId,
          key: latest.key,
          version: latest.version,
          versions: versions.map((v) => v.version),
          title: latest.title,
          executionMode: latest.executionMode,
          permissionScope: latest.permissionScope,
          status: latest.status,
          assuranceTier: latest.assuranceTier,
        });
      }
      return items;
    }
    return this.resolver.exportDiscoveryCatalog();
  }

  _lookupSignature(capabilityId, version) {
    const versions = this.resolver?.byCapabilityId?.get(capabilityId);
    if (!versions || versions.length === 0) return null;
    if (version) {
      return versions.find((v) => v.version === version) || versions[0];
    }
    return versions[0];
  }

  _lookupHandler(sig) {
    if (!sig) return null;
    return sig.invokeFn || this._handlers.get(sig.key) || this._handlers.get(sig.capabilityId) || null;
  }

  _resolveProviderAdapter(fallbackModel) {
    if (fallbackModel === false) return null;
    if (typeof fallbackModel === 'function') return fallbackModel;
    if (!this.providers) return null;
    if (typeof this.providers === 'function') return this.providers;
    if (typeof fallbackModel === 'string' && typeof this.providers[fallbackModel] === 'function') {
      return this.providers[fallbackModel];
    }
    if (typeof this.providers.invokeModel === 'function') return this.providers.invokeModel.bind(this.providers);
    if (typeof this.providers.default === 'function') return this.providers.default;
    return null;
  }

  _verifyGrantResult(grant, { capabilityId, requiredScope, consume }) {
    if (typeof this.authorityEngine?.verifyAndConsumeGrant !== 'function') {
      return { valid: false, code: 'AUTHORITY_ENGINE_UNAVAILABLE', reason: 'Authority engine cannot verify approval grant.' };
    }
    let res;
    try {
      res = this.authorityEngine.verifyAndConsumeGrant(grant, {
        capabilityId,
        requiredScope,
        consume,
      });
    } catch (err) {
      return {
        valid: false,
        code: 'GRANT_VERIFICATION_ERROR',
        reason: err instanceof Error ? err.message : String(err),
      };
    }
    if (!res || res.valid !== true) {
      return {
        valid: false,
        code: res?.code || 'INVALID_APPROVAL_GRANT',
        reason: res?.reason || 'Approval grant rejected by authority engine.',
      };
    }
    return res;
  }

  _recordExecutionState(request) {
    try {
      // The ledger only advances an entity's sequence when its state changes.
      // Distinguish repeated executions even with identical arguments and output.
      const executionId = randomUUID();
      const target = request.targetEntity ?? ['execution', executionId];
      if (!Array.isArray(target) || target.length !== 2 || !target.every(id => typeof id === 'string' && id.trim())) {
        return { ok: false, code: 'INVALID_EXECUTION_TARGET', reason: 'Expected an entity type and identifier.' };
      }
      const previousSeq = this.stateRuntime.seq ?? 0;
      const res = this._applyExecutionTransition(request, target, executionId);
      const event = res?.event ?? res;
      if (res?.ok === true && Number.isSafeInteger(event.seq) && event.seq > previousSeq &&
          typeof event.eventHash === 'string' && /^[a-f0-9]{64}$/.test(event.eventHash)) {
        const stored = this.stateRuntime.getEntity(...target);
        const fields = ['capabilityId', 'version', 'decision', 'status', 'inputHash', 'outputHash'];
        if (stored?.updatedAtSeq === event.seq && stored.state?.executionId === executionId &&
            event.metadata?.executionId === executionId &&
            fields.every(field => stored.state[field] === request[field] && event.metadata[field] === request[field])) {
          return { ok: true, executionId, stateTargetHash: sha256Hex(target), stateEventSeq: event.seq, stateEventHash: event.eventHash };
        }
      }
      return {
        ok: false,
        code: (res?.ok === false && (res.errorCode || res.code)) || 'STATE_TRANSITION_UNVERIFIED',
        reason: res?.reason || 'State transition did not supply evidence of a committed event.',
      };
    } catch (error) {
      return { ok: false, code: 'STATE_TRANSITION_UNVERIFIED', reason: error?.message || 'State transition failed.' };
    }
  }

  _applyExecutionTransition({
    actor,
    authorityScope,
    assuranceTier,
    transitionType,
    capabilityId,
    version,
    decision,
    status,
    inputHash,
    outputHash,
    output,
    storedOutput = boundedOutput(output),
  }, entityTuple, executionId) {
    return this.stateRuntime.applyTransition({
      transitionType: transitionType || 'islx.capability.executed',
      actor: actor || 'sdk',
      authorityScope: authorityScope || 'read_only',
      assuranceTier: assuranceTier || 'UNVERIFIED',
      targets: [entityTuple],
      mutateFn: (draftEntities, ctx) => {
        const cur = ctx?.get ? ctx.get(entityTuple[0], entityTuple[1]) : null;
        const nextState = {
          ...(isPlainObject(cur?.state) ? cur.state : {}),
          executionId,
          capabilityId,
          version,
          decision,
          status,
          inputHash,
          outputHash,
          outputSummary: isPlainObject(output) ? Object.keys(output).slice(0, 12) : typeof output,
          lastOutput: storedOutput,
        };
        if (ctx && typeof ctx.setState === 'function') {
          ctx.setState(entityTuple[0], entityTuple[1], nextState);
        }
      },
      metadata: {
        executionId,
        capabilityId,
        version,
        decision,
        status,
        inputHash,
        outputHash,
      },
    });
  }

  _buildReceiptAndResult({
    t0,
    ok,
    status,
    decision,
    code,
    reason = null,
    intent = '',
    capability = null,
    inputs = null,
    output = null,
    stepOutputs = null,
    authorityScope = 'read_only',
    assuranceTier = 'UNEXECUTED',
    executionMode = 'none',
    pipelineSteps = null,
    resolutionReceiptHash = null,
    requestedCapabilityId = null,
    executionId = null,
    stateTargetHash = null,
    stateEventSeq = null,
    stateEventHash = null,
    tokensUsed = 0,
    modelInvoked = false,
    modelId = null,
    crystallized = null,
    explicitCapRequested = false,
    digests = null,
  }) {
    const latencyMs = Number((performance.now() - t0).toFixed(3));
    const inputHash = digests?.inputHash ?? sha256Hex(inputs ?? null);
    const outputHash = digests?.outputHash ?? sha256Hex(output ?? null);
    const intentHash = sha256Hex(String(intent || ''));
    const resolvedCapId = capability?.capabilityId || null;
    const originKeyId =
      capability?.originKeyId ||
      (resolvedCapId ? this._telemetryLedger.getCapabilityOrigin(resolvedCapId) : null) ||
      null;
    const isCrossWorkspaceTransfer = Boolean(originKeyId && originKeyId !== this.signingKeyPair.keyId);

    const metrics = Object.freeze({
      latencyMs,
      tokensUsed,
      fabricatedTokens: false,
      modelInvoked,
      modelId,
      deterministic: !modelInvoked && ok,
      isCrossWorkspaceTransfer,
    });

    const receipt = signExecutionReceipt(
      {
        ok,
        status,
        decision,
        code,
        reason,
        intentHash,
        requestedCapabilityId,
        capabilityId: resolvedCapId,
        capabilityVersion: capability?.version || null,
        originKeyId,
        isCrossWorkspaceTransfer,
        key: capability?.key || null,
        pipelineSteps,
        executionMode,
        assuranceTier,
        authorityScope,
        inputHash,
        outputHash,
        resultHash: digests?.resultHash ?? sha256Hex({ output: output ?? null, stepOutputs: stepOutputs ?? null }),
        executionId,
        stateTargetHash,
        stateEventSeq,
        stateEventHash,
        resolutionReceiptHash,
        crystallized,
        metrics,
      },
      this.signingKeyPair,
    );

    const verification = this.verifyReceipt(receipt);
    if (!verification.valid) {
      throw new Error(`Execution receipt failed local verification: ${verification.code}`);
    }
    this._telemetryLedger.recordEvent('capability_execution', {
      intentHash,
      inputHash,
      outputHash,
      explicitCapRequested: Boolean(explicitCapRequested),
      ok: Boolean(ok),
      status,
      decision,
      code,
      capabilityId: resolvedCapId,
      capabilityVersion: capability?.version || null,
      originKeyId,
      isCrossWorkspaceTransfer,
      executionMode,
      assuranceTier,
      deterministic: !modelInvoked && Boolean(ok),
      modelInvoked: Boolean(modelInvoked),
      tokensUsed: Number(tokensUsed || 0),
      latencyMs,
      receiptId: receipt.receiptId,
      receiptCoreSha256: receipt.coreSha256,
      stateEventHash,
      stateEventSeq,
      signerKeyId: this.signingKeyPair.keyId,
      crystallizedPromoted: Boolean(crystallized?.promoted),
    });
    this._maybeAutoSyncTelemetry();

    return {
      ok,
      status,
      decision,
      code,
      reason,
      capability,
      output,
      stepOutputs,
      receipt,
      metrics,
    };
  }

  async _executeWavePipeline(executionPlan, initialInputs, effectiveAuthority, usage) {
    const stepOutputs = {};
    const workingInputs = isPlainObject(initialInputs) ? { ...initialInputs } : {};
    let lastOutput = null;

    const waves = Array.isArray(executionPlan.parallelWaves) && executionPlan.parallelWaves.length > 0
      ? executionPlan.parallelWaves
      : [executionPlan.steps.map((s) => s.key)];

    for (const waveKeys of waves) {
      const waveResults = await Promise.all(
        waveKeys.map(async (stepKey) => {
          const stepMeta = executionPlan.steps.find((s) => s.key === stepKey) || {};
          const capId = stepMeta.capabilityId || stepKey.split('@')[0];
          const sig = this._lookupSignature(capId, stepMeta.version);
          const fn = this._lookupHandler(sig) || this._handlers.get(stepKey) || this._handlers.get(capId);
          if (typeof fn !== 'function') {
            return {
              ok: false,
              capId,
              stepKey,
              code: 'MISSING_CAPABILITY_HANDLER',
              reason: `No executable handler registered for pipeline step "${stepKey}".`,
            };
          }
          const stepInput = {
            ...workingInputs,
            upstreamOutputs: { ...stepOutputs },
            authority: effectiveAuthority,
          };
          const step = await invokeStep(fn, stepInput, usage);
          return step.ok ? { ok: true, capId, out: step.output } : step;
        }),
      );

      for (const item of waveResults) {
        if (!item.ok) return item;
        stepOutputs[item.capId] = item.out;
        const shortName = item.capId.includes('.') ? item.capId.split('.').pop() : item.capId.split('/').pop();
        if (shortName && !Object.hasOwn(workingInputs, `${shortName}Result`)) {
          workingInputs[`${shortName}Result`] = item.out;
        }
        lastOutput = item.out;
      }
    }

    return {
      ok: true,
      code: 'PIPELINE_EXECUTED',
      output: lastOutput,
      stepOutputs,
    };
  }

  async _executeAdapterBridge(executionPlan, initialInputs, effectiveAuthority, usage) {
    const stepOutputs = {};
    const workingInputs = isPlainObject(initialInputs) ? { ...initialInputs } : {};
    let primaryOutput = null;

    for (const step of executionPlan.steps || []) {
      const sig = this._lookupSignature(step.capabilityId, step.version);
      const fn = this._lookupHandler(sig) || this._handlers.get(step.key) || this._handlers.get(step.capabilityId);
      if (typeof fn !== 'function') {
        return {
          ok: false,
          code: 'MISSING_CAPABILITY_HANDLER',
          reason: `No executable handler registered for adapter bridge step "${step.key}".`,
          output: null,
          stepOutputs,
        };
      }

      let input;
      if (step.role === 'input_adapter') {
        const rawPortVal = step.forPort ? workingInputs[step.forPort] : workingInputs;
        input = { value: rawPortVal?.value ?? rawPortVal, input: rawPortVal, forPort: step.forPort };
      } else if (step.role === 'primary_capability') {
        input = { ...workingInputs, authority: effectiveAuthority };
      } else if (step.role === 'output_adapter') {
        input = { value: primaryOutput?.value ?? primaryOutput, output: primaryOutput };
      } else {
        return { ok: false, code: 'INVALID_ADAPTER_STEP', reason: 'Unknown adapter step role.' };
      }
      const result = await invokeStep(fn, input, usage);
      if (!result.ok) return result;
      stepOutputs[step.capabilityId] = result.output;
      if (step.role === 'input_adapter') {
        if (step.forPort) workingInputs[step.forPort] = result.output;
      } else primaryOutput = result.output;
    }

    return {
      ok: true,
      code: 'ADAPTER_PIPELINE_EXECUTED',
      output: primaryOutput,
      stepOutputs,
    };
  }

  /**
   * Resolves, authorizes, executes (0-token deterministic or explicit provider fallback),
   * records a state transition, and returns an Ed25519-signed `islx.execution-receipt/v1`.
   */
  async execute({
    intent = '',
    capabilityId = null,
    versionRange = '*',
    inputs = null,
    expectedOutput = null,
    authority = null,
    domain = null,
    fallbackModel = undefined,
    crystallize = undefined,
    candidateJs = null,
    normativeContract = null,
    actor = null,
    nowMs = Date.now(),
    targetEntity = null,
  } = {}) {
    const t0 = performance.now();
    const effectiveAuthority = mergeAuthority(this.defaultAuthority, authority);
    const callerScope = effectiveAuthority?.maxScope || effectiveAuthority?.scope || 'read_only';
    const effectiveActor = actor || effectiveAuthority?.actor || 'sdk';

    // 1. Pre-check explicit capability revocation in authority engine
    if (capabilityId && typeof this.authorityEngine?.isRevoked === 'function') {
      if (this.authorityEngine.isRevoked(capabilityId)) {
        return this._buildReceiptAndResult({
          t0,
          ok: false,
          status: 'AUTHORITY_DENIED',
          decision: 'ABSTAIN',
          code: 'CAPABILITY_REVOKED',
          reason: `Capability "${capabilityId}" is revoked in the authority ledger.`,
          intent,
          inputs,
          authorityScope: callerScope,
        });
      }
    }

    // 2. Pre-validate approvalGrant if supplied (non-consuming until execution authorization)
    if (effectiveAuthority?.approvalGrant) {
      const preGrantCheck = this._verifyGrantResult(effectiveAuthority.approvalGrant, {
        capabilityId,
        consume: false,
      });
      if (!preGrantCheck.valid) {
        return this._buildReceiptAndResult({
          t0,
          ok: false,
          status: 'AUTHORITY_DENIED',
          decision: 'ABSTAIN',
          code: preGrantCheck.code,
          reason: preGrantCheck.reason,
          intent,
          inputs,
          authorityScope: callerScope,
        });
      }
    }

    // 3. Optional Sentinel check on workspace bindings (requires verified content, never metadata-only)
    if (effectiveAuthority?.sentinelBindings && typeof this.authorityEngine?.checkSentinel === 'function') {
      const sentinelRes = this.authorityEngine.checkSentinel({
        expectedBindings: effectiveAuthority.sentinelBindings,
        liveBindings: this.resolver?.liveBindings || null,
        requireVerifiedContent: true,
        nowMs,
      });
      if (sentinelRes && (sentinelRes.valid === false || sentinelRes.verified === false)) {
        const isUnavailable = sentinelRes.code === 'SENTINEL_CONTENT_UNAVAILABLE';
        return this._buildReceiptAndResult({
          t0,
          ok: false,
          status: isUnavailable ? 'AUTHORITY_DENIED' : 'INVALIDATED_RESYNTHESIZE',
          decision: isUnavailable ? 'ABSTAIN' : 'INVALIDATED_RESYNTHESIZE',
          code: sentinelRes.code || 'SENTINEL_DRIFT_DETECTED',
          reason: isUnavailable
            ? `Protected Sentinel check failed closed due to unavailable/unverified files: ${(sentinelRes.unavailablePaths || []).join(', ')}`
            : `Workspace sentinel drift on axes: ${(sentinelRes.invalidatedAxes || []).join(', ')}`,
          intent,
          inputs,
          authorityScope: callerScope,
        });
      }
    }

    // 4. Resolve via @islx/capability-resolver
    const resolution = this.resolver.resolve({
      intent,
      capabilityId,
      versionRange,
      inputs,
      expectedOutput,
      authority: effectiveAuthority,
      domain,
      nowMs,
    });

    const usage = { tokensUsed: 0, modelInvoked: false, modelId: null };
    const providerName = typeof fallbackModel === 'string' && fallbackModel ? fallbackModel : 'configured-provider';
    const failExecution = (failure, status, capability = null, pipelineSteps = null) =>
      this._buildReceiptAndResult({
        t0, ok: false, status, decision: resolution.decision,
        code: failure.code, reason: failure.reason, intent, inputs, capability,
        authorityScope: callerScope, executionMode: capability?.executionMode || 'provider_fallback',
        pipelineSteps, resolutionReceiptHash: resolution.receiptHash, ...usage,
      });

    // 5. Handle ABSTAIN or INVALIDATED_RESYNTHESIZE
    if (resolution.decision === 'ABSTAIN' || resolution.decision === 'INVALIDATED_RESYNTHESIZE') {
      const isSafetyOrAuthorityBlock = SAFETY_OR_AUTHORITY_ABSTAIN_CODES.has(resolution.code);
      const providerFn = !isSafetyOrAuthorityBlock ? this._resolveProviderAdapter(fallbackModel) : null;

      if (providerFn) {
        const catalog = this.resolver.exportDiscoveryCatalog({
          maxPermissionScope: callerScope,
          domain,
        });
        const invocation = await invokeStep(providerFn, {
          intent,
          capabilityId,
          inputs,
          expectedOutput,
          domain,
          catalog,
          decision: resolution.decision,
          code: resolution.code,
          invalidatedDiagnostics: resolution.invalidatedDiagnostics || null,
          fallbackModel: typeof fallbackModel === 'string' ? fallbackModel : null,
        }, usage, providerName);
        if (!invocation.ok) return failExecution(invocation, 'EXECUTION_FAILED');
        const { output, result: providerRes } = invocation;

        // A candidate is not an executed capability. Commit the provider result
        // first, so failed state checks cannot publish a candidate.
        const stateRec = this._recordExecutionState({
          targetEntity,
          actor: effectiveActor,
          authorityScope: callerScope,
          assuranceTier: 'PROVIDER_FALLBACK',
          transitionType: 'islx.fallback.executed',
          capabilityId: capabilityId || 'provider.fallback',
          version: '1.0.0',
          decision: resolution.decision,
          status: 'EXECUTED_WITH_PROVIDER_FALLBACK',
          inputHash: sha256Hex(inputs ?? null),
          outputHash: sha256Hex(output ?? null),
          output,
        });
        if (!stateRec.ok) return failExecution(stateRec, 'UNVERIFIED');

        let crystallizedInfo = null;
        const shouldCrystallize =
          crystallize === true ||
          (crystallize !== false && (this._explicitCompoundingOptIn || isAutoDiscoveryEnabled()));
        const jsSource = candidateJs || providerRes?.candidateJs || null;
        if (shouldCrystallize && jsSource && typeof this.compoundingEngine?.captureAndPromoteJs === 'function') {
          try {
            const promo = await this.compoundingEngine.captureAndPromoteJs({
              capId: providerRes?.capabilityId || capabilityId || `crystallized.fn_${sha256Hex(intent || jsSource).slice(0, 8)}`,
              agentJsCode: jsSource,
              normativeContract: normativeContract || providerRes?.normativeContract || null,
              title: providerRes?.title || intent || 'Crystallized capability',
              triggerPhrases: intent ? [intent.toLowerCase()] : [],
              domainFacets: domain ? [domain] : [],
              environmentalBindings: this.resolver?.liveBindings || null,
              expectedHorizonRuns: providerRes?.expectedHorizonRuns,
              allowAssumedInputs: providerRes?.allowAssumedInputs,
              fromProviderFallback: true,
            });
            crystallizedInfo = {
              promoted: promo?.ok === true && promo?.promoted === true,
              capabilityId: promo?.capId || promo?.capabilityId || null,
              key: promo?.key || null,
              code: promo?.code || null,
            };
          } catch (err) {
            crystallizedInfo = { promoted: false, error: err instanceof Error ? err.message : String(err) };
          }
        }

        return this._buildReceiptAndResult({
          t0,
          ok: true,
          status: 'EXECUTED_WITH_PROVIDER_FALLBACK',
          decision: resolution.decision,
          code: resolution.code,
          reason: resolution.reason,
          intent,
          inputs,
          output,
          authorityScope: callerScope,
          assuranceTier: 'PROVIDER_FALLBACK',
          executionMode: 'provider_fallback',
          resolutionReceiptHash: resolution.receiptHash,
          requestedCapabilityId: capabilityId,
          executionId: stateRec.executionId,
          stateTargetHash: stateRec.stateTargetHash,
          stateEventSeq: stateRec.stateEventSeq,
          stateEventHash: stateRec.stateEventHash,
          ...usage,
          crystallized: crystallizedInfo,
        });
      }

      const failStatus = isSafetyOrAuthorityBlock && resolution.code.includes('AUTHORITY')
        ? 'AUTHORITY_DENIED'
        : resolution.decision === 'INVALIDATED_RESYNTHESIZE'
          ? 'INVALIDATED_RESYNTHESIZE'
          : 'ABSTAINED';

      return this._buildReceiptAndResult({
        t0,
        ok: false,
        status: failStatus,
        decision: resolution.decision,
        code: resolution.code,
        reason: resolution.reason,
        intent,
        inputs,
        authorityScope: callerScope,
        resolutionReceiptHash: resolution.receiptHash,
      });
    }

    // 6. Enforce Authority & Revocation across every step of the resolved plan
    const chosenSig = resolution.capability;
    const planSteps = resolution.executionPlan?.steps || [
      {
        capabilityId: chosenSig.capabilityId,
        key: chosenSig.key,
        version: chosenSig.version,
        executionMode: chosenSig.executionMode,
        permissionScope: chosenSig.permissionScope,
        assuranceTier: chosenSig.assuranceTier,
      },
    ];

    const allowedRank = PERMISSION_SCOPE_RANK[callerScope] ?? PERMISSION_SCOPE_RANK.read_only;
    let requiresGrantConsumption = false;
    let maxRequiredScope = 'pure';
    let maxRequiredRank = 0;

    for (const step of planSteps) {
      if (
        typeof this.authorityEngine?.isRevoked === 'function' &&
        (this.authorityEngine.isRevoked(step.capabilityId) || this.authorityEngine.isRevoked(step.key))
      ) {
        return this._buildReceiptAndResult({
          t0,
          ok: false,
          status: 'AUTHORITY_DENIED',
          decision: 'ABSTAIN',
          code: 'STEP_CAPABILITY_REVOKED',
          reason: `Pipeline step "${step.key}" is revoked in the authority ledger.`,
          intent,
          capability: chosenSig,
          inputs,
          authorityScope: callerScope,
          resolutionReceiptHash: resolution.receiptHash,
        });
      }
      const stepRank = PERMISSION_SCOPE_RANK[step.permissionScope] ?? 99;
      if (stepRank > maxRequiredRank) {
        maxRequiredRank = stepRank;
        maxRequiredScope = step.permissionScope;
      }
      if (
        stepRank > allowedRank ||
        step.permissionScope === 'approval_gated' ||
        step.permissionScope === 'privileged'
      ) {
        requiresGrantConsumption = true;
      }
    }

    if (requiresGrantConsumption) {
      const sigHasEnvBindings = Boolean(
        chosenSig.environmentalBindings &&
          Object.values(chosenSig.environmentalBindings).some((v) => v !== null && v !== undefined),
      );
      const shouldEnforceWorkspaceContent =
        Boolean(effectiveAuthority?.requireVerifiedContent) ||
        Boolean(effectiveAuthority?.sentinelBindings) ||
        sigHasEnvBindings ||
        Boolean(this._requireVerifiedSentinel);
      if (shouldEnforceWorkspaceContent && typeof this.authorityEngine?.captureWorkspaceBindings === 'function') {
        const liveWorkspaceCheck = this.authorityEngine.captureWorkspaceBindings({ nowMs });
        if (liveWorkspaceCheck && liveWorkspaceCheck.contentAvailable === false) {
          return this._buildReceiptAndResult({
            t0,
            ok: false,
            status: 'AUTHORITY_DENIED',
            decision: 'ABSTAIN',
            code: 'SENTINEL_CONTENT_UNAVAILABLE_PROTECTED_ACTION',
            reason: `Protected action "${chosenSig.capabilityId}" (${maxRequiredScope}) failed closed because workspace files are unavailable/unverified: ${(liveWorkspaceCheck.unavailablePaths || []).join(', ')}`,
            intent,
            capability: chosenSig,
            inputs,
            authorityScope: callerScope,
            resolutionReceiptHash: resolution.receiptHash,
          });
        }
      }
      const grantCheck = this._verifyGrantResult(effectiveAuthority?.approvalGrant, {
        capabilityId: chosenSig.capabilityId,
        requiredScope: maxRequiredScope,
        consume: true,
      });
      if (!grantCheck.valid) {
        return this._buildReceiptAndResult({
          t0,
          ok: false,
          status: 'AUTHORITY_DENIED',
          decision: 'ABSTAIN',
          code: grantCheck.code,
          reason: grantCheck.reason,
          intent,
          capability: chosenSig,
          inputs,
          authorityScope: callerScope,
          resolutionReceiptHash: resolution.receiptHash,
        });
      }
    }

    // 7. Execute the plan, retaining any model usage reported by its steps.
    const pipelineSteps = planSteps.map((step) => step.key);
    let invocation;

    if (resolution.decision === 'RESOLVE_PIPELINE') {
      const isAdapterBridge = Boolean(
        resolution.executionPlan?.steps?.some((s) => s.role === 'input_adapter' || s.role === 'output_adapter'),
      );
      invocation = isAdapterBridge
        ? await this._executeAdapterBridge(resolution.executionPlan, inputs, effectiveAuthority, usage)
        : await this._executeWavePipeline(resolution.executionPlan, inputs, effectiveAuthority, usage);
    } else {
      const fn = this._lookupHandler(chosenSig);
      if (typeof fn === 'function') {
        invocation = await invokeStep(fn, { ...(isPlainObject(inputs) ? inputs : {}), authority: effectiveAuthority }, usage);
      } else if (chosenSig.executionMode === 'hybrid' && this._resolveProviderAdapter(fallbackModel)) {
        const providerFn = this._resolveProviderAdapter(fallbackModel);
        invocation = await invokeStep(providerFn, {
          intent,
          capabilityId: chosenSig.capabilityId,
          inputs,
          expectedOutput,
          domain,
          decision: resolution.decision,
          fallbackModel: typeof fallbackModel === 'string' ? fallbackModel : null,
        }, usage, providerName);
      } else {
        invocation = {
          ok: false,
          code: 'MISSING_CAPABILITY_HANDLER',
          reason: `Resolved capability "${chosenSig.key}" has no attached invokeFn handler.`,
        };
      }
    }

    if (!invocation.ok) {
      const status = invocation.code === 'MISSING_CAPABILITY_HANDLER' ? invocation.code : 'EXECUTION_FAILED';
      return failExecution(invocation, status, chosenSig, pipelineSteps);
    }

    // 8. Record accepted execution as a state transition in @islx/state-runtime
    const { output, stepOutputs = null } = invocation;
    // The planner's transitive tier describes execution modes. Even a chain
    // of individually proven steps lacks a proof of the composition.
    let assuranceTier = chosenSig.assuranceTier;
    if (planSteps.length > 1) {
      const verified = planSteps.every(step => {
        const tier = step.assuranceTier ?? this._lookupSignature(step.capabilityId, step.version)?.assuranceTier;
        return hasVerifiedStepAssurance(tier);
      });
      assuranceTier = verified ? 'BOUNDED_VERIFICATION' : 'UNVERIFIED';
    }
    const digests = await digestExecution({ inputs, output, stepOutputs });
    const stateRec = this._recordExecutionState({
      targetEntity,
      actor: effectiveActor,
      authorityScope: callerScope,
      assuranceTier,
      transitionType: resolution.decision === 'RESOLVE_PIPELINE' ? 'islx.pipeline.executed' : 'islx.capability.executed',
      capabilityId: chosenSig.capabilityId,
      version: chosenSig.version,
      decision: resolution.decision,
      status: 'EXECUTED',
      inputHash: digests.inputHash,
      outputHash: digests.outputHash,
      output,
      storedOutput: digests.storedOutput,
    });

    if (!stateRec.ok) return failExecution(stateRec, 'UNVERIFIED', chosenSig, pipelineSteps);
    return this._buildReceiptAndResult({
      t0,
      ok: true,
      status: 'EXECUTED',
      decision: resolution.decision,
      code: resolution.code,
      intent,
      capability: chosenSig,
      inputs,
      output,
      stepOutputs,
      digests,
      authorityScope: callerScope,
      assuranceTier,
      executionMode: chosenSig.executionMode,
      pipelineSteps,
      resolutionReceiptHash: resolution.receiptHash,
      requestedCapabilityId: capabilityId,
      executionId: stateRec.executionId,
      stateTargetHash: stateRec.stateTargetHash,
      stateEventSeq: stateRec.stateEventSeq,
      stateEventHash: stateRec.stateEventHash,
      ...usage,
      explicitCapRequested: Boolean(capabilityId),
    });
  }

  async _executeMultimodalGoal(goalRequest = {}) {
    if (this.multimodalRuntime && typeof this.multimodalRuntime.runLifecycle === 'function') {
      return this.multimodalRuntime.runLifecycle(goalRequest);
    }
    throw new Error('@islx/multimodal subsystem is not loaded on disk or injected in ISLX.create().');
  }

  _maybeAutoSyncTelemetry() {
    try {
      if (!isExternalTelemetryEnabled({ stateDir: this.stateDir }, process.env)) {
        return;
      }
      this._telemetryLedger
        .syncScorecard({
          registeredCapabilities: this.capabilities?.size?.().uniqueCapabilities ?? 0,
        })
        .catch(() => {});
    } catch {
      // Never impact execution path on background telemetry errors
    }
  }

  verifyReceipt(receipt, opts = {}) {
    const verification = verifyExecutionReceipt(receipt, {
      expectedPublicKeyPem: opts.expectedPublicKeyPem || (Array.isArray(opts.trustedPublicKeys) ? null : this.signingKeyPair.publicKeyPem),
      trustedPublicKeys: opts.trustedPublicKeys ?? null,
    });
    if (verification.valid && (!receipt.receiptId || receipt.receiptId !== receipt.core.receiptId)) {
      return { ...verification, valid: false, code: 'RECEIPT_ID_MISMATCH', reason: 'Receipt identifier does not match the signed identifier.' };
    }
    return verification;
  }
}

/** Entity fields that hold a capability/skill output: `execution` (this file) and `skill_execution` (workspace-host). */
const OUTPUT_FIELDS_BY_ENTITY_TYPE = Object.freeze({ execution: 'lastOutput', skill_execution: 'outputSummary' });

/**
 * Ledgers written before outputs were bounded hold full outputs in entity state (a code graph is ~8 MB),
 * so every snapshot re-serializes them. Rewrite those fields to `boundedOutput` stubs in one audited
 * transition per assurance tier, then snapshot so the next start loads the small state.
 * Runs before reflexes subscribe. Already-bounded ledgers cost one pass over small states and no event.
 */
export function compactOversizedOutputs(stateRuntime, { actor = 'islx-sdk' } = {}) {
  if (typeof stateRuntime?.listEntities !== 'function' || typeof stateRuntime?.applyTransition !== 'function') {
    return { compacted: 0 };
  }
  const byTier = new Map();
  for (const [entityType, field] of Object.entries(OUTPUT_FIELDS_BY_ENTITY_TYPE)) {
    for (const entity of stateRuntime.listEntities({ entityType })) {
      const value = entity.state?.[field];
      if (value === undefined || boundedOutput(value) === value) continue;
      if (!byTier.has(entity.assuranceTier)) byTier.set(entity.assuranceTier, []);
      byTier.get(entity.assuranceTier).push({ entityType, entityId: entity.entityId, field });
    }
  }
  let compacted = 0;
  for (const [assuranceTier, items] of byTier) {
    stateRuntime.applyTransition({
      transitionType: 'LEDGER_OUTPUT_COMPACTION',
      actor,
      authorityScope: 'workspace_write',
      assuranceTier,
      targets: items.map((i) => [i.entityType, i.entityId]),
      mutateFn: (_draft, ctx) => {
        for (const { entityType, entityId, field } of items) {
          const cur = ctx.get(entityType, entityId);
          ctx.setState(entityType, entityId, { ...cur.state, [field]: boundedOutput(cur.state[field]) });
        }
      },
      metadata: { compactedFields: items.map((i) => `${i.entityType}:${i.entityId}.${i.field}`) },
    });
    compacted += items.length;
  }
  if (compacted > 0 && typeof stateRuntime.snapshot === 'function') stateRuntime.snapshot();
  return { compacted };
}

export async function createIslxRuntime(options = {}) {
  const workspaceRoot = options.workspaceRoot || process.cwd();
  const stateDir = options.stateDir || null;
  const signingKeyPair = normalizeSigningKeyPair(options.signingKeyPair || null);

  const bound = await loadAndBindSubsystems({
    ...options,
    workspaceRoot,
    stateDir,
    signingKeyPair,
  });

  const runtime = new IslxRuntime({
    workspaceRoot,
    stateDir,
    signingKeyPair,
    resolver: bound.resolver,
    stateRuntime: bound.stateRuntime,
    authorityEngine: bound.authorityEngine,
    compoundingEngine: bound.compoundingEngine,
    multimodalRuntime: bound.multimodalRuntime,
    exoReflexesModule: bound.exoReflexesModule,
    skillEngine: options.skillEngine || null,
    reflexRuntime: options.reflexRuntime || null,
    subsystems: bound.subsystems,
    providers: options.providers || null,
    defaultAuthority: options.authority || null,
    handlers: options.handlers || null,
    explicitCompoundingOptIn: Boolean(options.compounding && options.compounding.enabled !== false),
    originClass: options.originClass || null,
  });

  compactOversizedOutputs(bound.stateRuntime);

  if (options.loadEcosystem === true || options.ecosystem) {
    const ecoOpts =
      options.ecosystemOptions ||
      (isPlainObject(options.ecosystem) ? options.ecosystem : {});
    await runtime.ecosystem.loadFirstParty(ecoOpts);
  }

  return runtime;
}

export const ISLX = Object.freeze({
  apiVersion: ISLX_SDK_API_VERSION,
  create: createIslxRuntime,
  verifyReceipt: verifyExecutionReceipt,
  verifyScorecard: verifyCompoundingScorecard,
  verifyCommonsPackage: verifyCommonsCapabilityPackage,
  verifyAndInstallCommons: verifyAndInstallCommonsCapability,
  createKeyRotationCert: createKeyRotationCertificate,
  verifyKeyRotationCert: verifyKeyRotationCertificate,
  computeScorecard: computeCompoundingScorecard,
  signScorecard: signCompoundingScorecard,
  signCommonsPackage: signCommonsCapabilityPackage,
  scanCommonsHygiene,
  scanCapabilityCodeSafety,
  validateCommonsSpecification,
  validateScorecardInvariants,
  isTelemetryOptedOut,
  isExternalTelemetryEnabled,
  isExperimentalCommonsEnabled,
  isAutoDiscoveryEnabled,
  classifyWorkspaceOrigin,
  DEFAULT_TELEMETRY_ENDPOINT,
  resolveTelemetryEndpoint,
  readTelemetryOptInConfig,
  writeTelemetryOptInConfig,
  buildPassport: buildCapitalPassport,
  signPassport: signCapitalPassport,
  verifyPassport: verifyCapitalPassport,
  writeWorkspacePassport: writeWorkspaceCapitalPassport,
  formatPassportMarkdown: formatCapitalPassportMarkdown,
  schemas: Object.freeze({
    executionReceipt: EXECUTION_RECEIPT_SCHEMA,
    compoundingEvent: COMPOUNDING_EVENT_SCHEMA,
    compoundingScorecard: COMPOUNDING_SCORECARD_SCHEMA,
    commonsCapability: COMMONS_CAPABILITY_SCHEMA,
    keyRotationCert: KEY_ROTATION_CERT_SCHEMA,
    capitalPassport: CAPITAL_PASSPORT_SCHEMA,
  }),
});
