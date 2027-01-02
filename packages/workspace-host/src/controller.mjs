/**
 * Flagship SkimpCode Unified Workspace Host Controller (`@islx/workspace-host`).
 *
 * Consolidates `@islx/sdk`, `@islx/capability-resolver`, `@islx/state-runtime`,
 * `@islx/authority`, `@islx/multimodal`, and `@islx/compounding-engine` with the
 * Singularity Unified Conversational Pipeline:
 *   - Canonical Bridge Command Validator (`islx.workspace-contract/v1`)
 *   - Request Lifecycle State Machine (`RequestLifecycleTracker`, duplicate immunity)
 *   - Deterministic 5-Path Intelligent Execution Router (`routeUnifiedExecution`)
 *   - Persistent Interactive Sessions vs. Isolated Background Workers (`PersistentSessionManager`)
 *   - Flow Mode Contextual Authority & Focus-Guarded Inline Approvals (`FlowAuthorityCoordinator`)
 *   - Conflict-Aware Non-Destructive Checkpoints, 3-Way Reverse Merge & Redo (`TransactionalRecoveryEngine`)
 *   - 12-Step Governed Capability Admission & Cross-Model Compounding (`CompoundingFlywheelEngine`)
 *   - Monotonically Sequenced Ring-Buffered Event Stream (`WorkspaceEventStream`)
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  COMPOSITION_SOURCE, compileDependencies, fitsComposition, matchingOrders, resolveCompositionGraph, validExamples,
} from './composition.mjs';
import { bindLocalRequest, boundFunctionMaterial, checkSavedAnswer, editedFunctionCandidates, functionFilesCurrent, reviewFunction, savedRecords } from './saved-functions.mjs';
import { combinationReview, recentEditSuggestions } from './function-discovery.mjs';
import { AbstractionObserver } from './abstraction.mjs';
import { repairObservationMarker } from './repair-observations.mjs';
import { beforeRepair, canLearnFromLibrary, captureRepair, isTeacher, learnedRepairChoice, requestedRepair } from './learned-repairs.mjs';
import { withRepairChoice } from './edit-precheck.mjs';
import { FunctionObservations } from './function-observations.mjs';
import { savedUseMarker, withRecentUse } from './function-use.mjs';
import { restoreTurnEvidence, signedTurnHashes, turnEvidenceHash } from './turn-evidence.mjs';
import { callerInspection, signedInspection } from './caller-inspection.mjs';
import { parseCallerQuery } from './caller-query.mjs';
import { readEditText } from './edit-atomic.mjs';
import { digest } from './edit-versions.mjs';
import { consumeRepairLimit } from './edit-hook-turn.mjs';
import { rememberEdit, editHandoff } from './edit-handoff.mjs';
import { buildHandoffNote, handoffProviderLabel } from './context-handoff.mjs';
import { usageLimit } from '../../../shared/agent-runtime/limits.mjs';
import { observeNativeEdits } from './edit-hook.mjs';
import { consumePublication, settlePublication } from './edit-publication.mjs';
import { nativeEditHistory, nativeEditMarker } from './native-edit-history.mjs';
import { functionRepair, functionReuse, mayUndoRepair } from './function-repair.mjs';
import { CompoundingFlywheelEngine } from './compounding-flywheel.mjs';
import {
  ALLOWED_LIFECYCLE_TRANSITIONS,
  ASSURANCE_CLASSES,
  EXECUTION_PATHS,
  LEGACY_BRIDGE_MIGRATION_MANIFEST,
  REQUEST_LIFECYCLE_STATES,
  RequestLifecycleTracker,
  WORKSPACE_BRIDGE_SCHEMA,
  WORKSPACE_COMMAND_TYPES,
  WORKSPACE_CONTRACT_VERSION,
  mapInternalAssuranceToClass,
  validateWorkspaceCommand,
} from './contracts.mjs';
import { InferenceMeter, WorkspaceEconomicsLedger } from './economics.mjs';
import { WorkspaceEventStream } from './event-stream.mjs';
import { diffTrees, enforceLocks, hasLocks, lockNote, normalizeLocks, snapshotTree } from './scope-guard.mjs';
import { buildTurnReview, makeReceipt, turnReviewRef } from './turn-review.mjs';
import {
  FLOW_MODES,
  FlowAuthorityCoordinator,
  inspectUntrustedContentForInjection,
  physicalWorkspaceBinding,
  resolveContainedWorkspacePath,
} from './flow-authority.mjs';
import {
  MODEL_TIERS,
  classifyTaskRoute,
  extractStructuredIntentContext,
  routeUnifiedExecution,
} from './router.mjs';
import {
  PROVIDER_PROFILES,
  PersistentSessionManager,
  runIncrementalStaticCheckOnFiles,
} from './session-manager.mjs';
import {
  ROLLBACK_RECEIPT_SCHEMA,
  TransactionalRecoveryEngine,
} from './transactional-recovery.mjs';

// These callbacks only acknowledge already authorized local writes. Caller-provided
// runners cannot confer this property on themselves through output fields.
const localEditRunners = new WeakSet();
const queuedTurn = Symbol('queuedTurn');

// Git snapshots omit ignored files. Bind checked targets to current bytes
// independently, including after the async scope check and after a restart.
function nativeTargetsCurrent(root, report, requireUnchanged = false) {
  try {
    return report.unconfirmed === false && report.paths.length > 0 &&
      report.targets.length === report.paths.length &&
      report.targets.every(({ path, beforeSha256, afterSha256 }, index) =>
        path === report.paths[index] && (!requireUnchanged || beforeSha256 === afterSha256) &&
        afterSha256 === digest(readEditText(root, path)));
  } catch {
    return false;
  }
}
function localEditRunner(text) {
  const runner = async () => ({ text, modelInvoked: false, tokensUsed: 0, providerId: 'local-intelligent', modelId: 'islx-local-v1' });
  localEditRunners.add(runner);
  return runner;
}

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES_ROOT = resolve(HERE, '../..');
const SDK_ENTRY = resolve(PACKAGES_ROOT, 'sdk/src/index.mjs');
const MULTIMODAL_ENTRY = resolve(PACKAGES_ROOT, 'multimodal/src/index.mjs');
const HOTPATH_SKILL = 'exo.crystallize_verified_hotpath';
const DRIFT_SKILL = 'exo.drift_recovery_and_resynthesize';

const DEFAULT_PROTECTED_GLOBS = Object.freeze([
  '**/*.test.*',
  '**/tests/**',
  '**/FROZEN-*.sha256',
  '**/vendor/VENDOR.sha256',
  '**/release/claim-ledger.json',
]);

const SCOPE_RANK = Object.freeze({
  pure: 0,
  read_only: 1,
  propose_only: 2,
  workspace_write: 3,
  approval_gated: 4,
  privileged: 5,
});

// Providers that are SkimpCode itself, with no agent behind them.
const LOCAL_PROVIDERS = new Set(['local-intelligent', 'local-deterministic']);
// ponytail: one global bar. "run the tests" matched studio3d.visual_witness at 0.86 while a right
// growth-audit match scored 0.85, so below this the agent decides (it has SkimpCode's tools).
export const AGENT_AUTORUN_CONFIDENCE = 0.9;

const INPUT_ABSTAIN_CODES = new Set([
  'CONFLICTING_INPUTS','CONFLICTING_REQUEST','CONFLICTING_CAPABILITY','INVALID_FUNCTION_INPUT','AMBIGUOUS_LOCAL_FUNCTION',
  'MISSING_REQUIRED_TYPED_INPUT','MISSING_REQUIRED_INPUTS','ARITY_MISMATCH','PRECONDITION_OUT_OF_BOUNDS',
  'INPUT_SORT_MISMATCH','INPUT_UNIT_MISMATCH','OUTPUT_UNIT_MISMATCH','INPUT_DIMENSION_MISMATCH',
  'OUTPUT_DIMENSION_MISMATCH','INPUT_ACCOUNTING_BASIS_MISMATCH',
]);
const HARD_VETO_ABSTAIN_CODES = new Set([
  'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
  'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
  'CAPABILITY_REVOKED',
  'ALL_VERSIONS_REVOKED',
  'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT',
  'OUT_OF_ALLOWED_DOMAIN',
  'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
]);

// No capability fits the words used. That stops a capability from running, never an agent: "USD" or "refund"
// in an ordinary message is not a policy veto.
const vetoesAgent = (code) => HARD_VETO_ABSTAIN_CODES.has(code) && code !== 'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT';

// A native read-only report uses the interactive session for cancellation,
// streaming and receipts, but never starts an agent or a hybrid sub-step.
function routeConversation(options, localCheck) {
  const routed = routeUnifiedExecution(options);
  if (!localCheck || options.bindingIssue || HARD_VETO_ABSTAIN_CODES.has(routed.resolution?.code)) return routed;
  return {
    ...routed, executionPath: EXECUTION_PATHS.PERSISTENT_CODING, routeTier: 'fast_islx',
    sessionMode: 'interactive', requiresElevatedApproval: false, clarification: null,
    resolution: { ok: true, decision: 'LOCAL_INSPECTION', code: localCheck },
    context: { ...routed.context, fileRefs: [] },
  };
}

const HOST_USD_PER_MS = 0.00000012;
// What a thread keeps across restarts; the live run, queue and steering inbox start empty.
const PERSISTED_SESSION_FIELDS = Object.freeze([
  'sessionId', 'title', 'providerId', 'modelId', 'reasoningEffort', 'fastMode', 'providerSessionId', 'providerUsage',
  'contextReferences', 'messages', 'checkpointIds', 'createdAt', 'updatedAt',
]);
const IN_FLIGHT_STATES = new Set(['RECEIVED', 'RESOLVING', 'AUTHORITY_EVALUATION', 'AWAITING_APPROVAL', 'EXECUTING', 'VERIFYING']);
const CLOSED_MIDWAY = 'SkimpCode closed before this finished. Your request is kept, and so are any files the agent had already changed.';
// A turn SkimpCode finishes without a model is credited what agent turns have measurably cost in this workspace.
const AGENT_TURN_SAMPLE = 20;

function isDatalessStat(st) {
  return Boolean(st && st.size > 0 && st.blocks === 0);
}

function normalizeJsonSafe(value) {
  if (value === undefined) return null;
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
}

function stringifyJsonSafe(value, space = 0) {
  return JSON.stringify(value ?? null, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), space);
}

async function tryImport(filePath) {
  if (!existsSync(filePath)) return null;
  return import(pathToFileURL(filePath).href);
}

function stableJsonHash(sha256Fn, value) {
  return sha256Fn(value ?? null);
}

export class IslxWorkspaceController {
  // Session paths and the recovery engine share a root. Never retarget them mid-turn.
  #activeTurns = 0;
  /** Turns that have not ended yet, for `close()` to wait on. */
  #turns = new Set();
  /** The record each running turn gets if the app ends before the turn does, by the input that started it. */
  #running = new Map();
  #openingProject = false;
  #closing = false;
  #unreadChats = false;
  #saveProblem = null;
  #repairLab = null;

  constructor(options = {}) {
    this.options = options;
    this.workspaceRoot = resolve(options.workspaceRoot || process.cwd());
    this.stateDir = options.stateDir ? resolve(options.stateDir) : null;
    this.protectedGlobs = options.protectedGlobs || DEFAULT_PROTECTED_GLOBS;
    this.providers = options.providers || null;
    this.defaultAuthority = options.authority || { scope: 'read_only', actor: 'workspace-user' };

    this.runtime = options.sdkRuntime || null;
    this.sdkModule = null;
    this.multimodalModule = null;
    this._initialized = false;
    this._subscribed = false;
    this._initPromise = null;

    this.project = null;
    this.liveBindings = null;
    this.economics = new WorkspaceEconomicsLedger();
    this.pendingApprovals = new Map();
    this._rejectedReflexApprovals = new Set();
    this.crystallizationQueue = [];
    this.witnessHistory = [];
    this.rollbackHistory = [];
    this.capitalLedger = [];
    this.latestVibecheckReport = null;
    this.latestMeridianReport = null;
    this.latestSkillResult = null;
    this._eventLog = [];
    this._subscribers = new Set();
    this._seqCounter = 0;

    // ── Singularity Consolidated Subsystems ──
    this.eventStream = new WorkspaceEventStream({
      maxBufferSize: options.maxEventBufferSize || 2048,
      epoch: options.streamEpoch || null,
    });
    this.lifecycleTracker = new RequestLifecycleTracker({
      maxRetained: options.maxRetainedRequests || 500,
    });

    this.flowAuthority = new FlowAuthorityCoordinator({
      workspaceRoot: this.workspaceRoot,
      authorityEngine: this.runtime?.authorityEngine || null,
      mode: options.flowMode || FLOW_MODES.FLOW,
      protectedGlobs: this.protectedGlobs,
      allowedDomains: options.authority?.allowedDomains || null,
      onEvent: (type, payload) => {
        const reqId = payload?.approval?.requestId || null;
        const convId = payload?.approval?.conversationId || this.activeConversationId;
        this.eventStream.emit(type, payload, { requestId: reqId, conversationId: convId });
        if (type === 'authority_request') {
          this.eventStream.emit('approval_requested', payload, { requestId: reqId, conversationId: convId });
        } else if (type === 'authority_resolved') {
          this.eventStream.emit('approval_resolved', payload, { requestId: reqId, conversationId: convId });
        }
      },
    });

    /** Agent turns running now, by request: whether another turn overlapped them (see scope-guard.mjs). */
    this._guardRuns = new Map();
    /** Per conversation: resolves when its latest turn's guard has finished restoring files. */
    this._guardTail = new Map();

    this.recoveryEngine = new TransactionalRecoveryEngine({
      checkRepairUndo: rec => !this.#closing && !this.#openingProject && !this._guardRuns.size &&
        this.#admissionLedgerValid() && mayUndoRepair(this, rec),
      workspaceRoot: this.workspaceRoot,
      stateDir: this.stateDir,
      stateRuntime: this.runtime?.stateRuntime || null,
      signReceiptFn: (receiptCore) => this._signStructuredReceipt(receiptCore),
      onEvent: (type, payload) => {
        const reqId = payload?.requestId || payload?.checkpoint?.requestId || null;
        const convId = payload?.conversationId || payload?.checkpoint?.conversationId || this.activeConversationId;
        this.eventStream.emit(type, payload, { requestId: reqId, conversationId: convId });
        if (type === 'diff_available') {
          this.eventStream.emit('file_mutation', payload, { requestId: reqId, conversationId: convId });
        }
      },
    });

    this.flywheel = new CompoundingFlywheelEngine({
      workspaceRoot: this.workspaceRoot,
      sdkRuntime: this.runtime || null,
      onEvent: (type, payload) => {
        this.eventStream.emit(type, payload, {
          requestId: payload?.provenance?.sourceRequestId || null,
          conversationId: this.activeConversationId,
        });
      },
    });

    this.sessionManager = new PersistentSessionManager({
      workspaceRoot: this.workspaceRoot,
      stateDir: this.stateDir,
      flowAuthority: this.flowAuthority,
      recoveryEngine: this.recoveryEngine,
      eventStream: this.eventStream,
      stateRuntime: this.runtime?.stateRuntime || null,
      providerExecutor: options.providerExecutor || null,
      titleWriter: options.titleWriter || null,
      getScopeLocks: conversationId => this.conversations.get(conversationId)?.locks,
    });

    const initialProviderId = options.defaultProviderId || 'local-intelligent';
    const initialProfile = PROVIDER_PROFILES[initialProviderId] || PROVIDER_PROFILES['local-intelligent'];
    this.activeModelConfig = {
      providerId: initialProfile.providerId,
      modelId: options.defaultModelId || initialProfile.defaultModelId,
      label: initialProfile.label,
      sessionLifecycle: initialProfile.sessionLifecycle,
      supportsLiveMidTurnSteer: initialProfile.supportsLiveMidTurnSteer,
      billingMode: initialProfile.billingMode,
    };

    this.activeConversationId = 'conv_main';
    /** @type {Map<string, object>} conversationId -> ConversationState */
    this.conversations = new Map();
    /** @type {Map<string, object>} approvalId -> paused turn resumption context */
    this.pendingTurnResumptions = new Map();
  }

  async init() {
    if (this._initialized && this.runtime) return this;
    if (this._initPromise) return this._initPromise;

    this._initPromise = (async () => {
      if (!this.sdkModule) {
        const sdkMod = await tryImport(SDK_ENTRY);
        if (!sdkMod?.ISLX) {
          throw new Error(`@islx/sdk entrypoint not found at ${SDK_ENTRY}`);
        }
        this.sdkModule = sdkMod;
      }
      if (!this.multimodalModule) {
        this.multimodalModule = await tryImport(MULTIMODAL_ENTRY);
      }

      if (!this.runtime) {
        this.runtime = await this.sdkModule.ISLX.create({
          workspaceRoot: this.workspaceRoot,
          stateDir: this.stateDir,
          snapshotEvery: this.options.snapshotEvery ?? 25,
          signingKeyPair: this.options.signingKeyPair || null,
          providers: this.providers,
          authority: {
            ...this.defaultAuthority,
            protectedGlobs: this.protectedGlobs,
          },
          resolverOptions: this.options.resolverOptions,
          compounding: this.options.compounding,
          handlers: this.options.handlers,
          vlmInterpretFn: this.options.vlmInterpretFn || null,
          loadEcosystem: this.options.loadEcosystem !== false,
        });
      } else if (
        this.options.loadEcosystem !== false &&
        this.runtime.ecosystem &&
        typeof this.runtime.ecosystem.getInventory === 'function' &&
        !this.runtime.ecosystem.getInventory()
      ) {
        await this.runtime.ecosystem.loadFirstParty({
          workspaceRoot: this.workspaceRoot,
          autoSubscribe: true,
        });
      }

      this.flowAuthority.authorityEngine = this.runtime.authorityEngine;
      this.recoveryEngine.stateRuntime = this.runtime.stateRuntime;
      this.flywheel.sdkRuntime = this.runtime;
      this.sessionManager.stateRuntime = this.runtime.stateRuntime;
      if (this.runtime.resolver?.byCapabilityId?.has(HOTPATH_SKILL)) this.#bindHostAdmission();

      if (!this._subscribed && typeof this.runtime?.state?.subscribe === 'function') {
        this.runtime.state.subscribe({}, (ev) => {
          if (ev.transitionType === 'STATE_ROLLBACK') {
            // Invalidate in-flight approvals before exposing the rollback to listeners.
            this.#abstractions = new AbstractionObserver();
            this.#observations = new FunctionObservations();
            this._scheduleConversationSave();
          }
          this._eventLog.push(ev);
          this._emit({ type: 'state_transition', event: ev });
          this.eventStream.emit('state_transition', { event: ev }, { conversationId: this.activeConversationId });
        });
        this._subscribed = true;
      }

      // Threads live in memory while the host runs: bring back the ones saved before the last quit.
      await this._restoreConversations();
      this.eventStream.subscribe((ev) => {
        if (ev?.type === 'session_updated') this._scheduleConversationSave(); // e.g. a thread's generated title
        if (ev?.type !== 'model_output') return;
        for (const turn of this.#running.values()) if (turn.requestId === ev.requestId) turn.assistantText += ev.payload?.delta ?? '';
      });
      // Only a first run gets the default thread; a deleted conv_main must not come back on the next launch.
      if (this.conversations.size === 0) {
        await this._ensureConversationRecord('conv_main', {
          title: 'Main Workspace Thread',
          persist: false,
        });
      } else if (!this.conversations.has(this.activeConversationId)) {
        this.activeConversationId = this._mostRecentConversationId() || 'conv_main';
      }

      this._initialized = true;
      return this;
    })();

    return this._initPromise;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('listener must be a function');
    }
    this._subscribers.add(listener);
    return () => this._subscribers.delete(listener);
  }

  _emit(event) {
    for (const listener of this._subscribers) {
      try {
        listener(event);
      } catch {
        // Keep workspace stream resilient to subscriber errors.
      }
    }
  }

  _sha256(value) {
    if (this.sdkModule?.sha256Hex) {
      return this.sdkModule.sha256Hex(value);
    }
    const raw = typeof value === 'string' || Buffer.isBuffer(value) ? value : stringifyJsonSafe(value);
    return createHash('sha256').update(raw).digest('hex');
  }

  _signStructuredReceipt(corePayload) {
    if (this.sdkModule?.signExecutionReceipt && this.runtime?.signingKeyPair) {
      return this.sdkModule.signExecutionReceipt(corePayload, this.runtime.signingKeyPair);
    }
    const payloadHash = this._sha256(corePayload);
    return {
      schema: corePayload.rollbackSchema || ROLLBACK_RECEIPT_SCHEMA,
      receiptId: `rcpt_${payloadHash.slice(0, 20)}`,
      coreSha256: payloadHash,
      core: corePayload,
    };
  }

  _transitionLifecycle(requestId, toState, opts = {}) {
    const prev = this.lifecycleTracker.get(requestId);
    const updated = this.lifecycleTracker.transition(requestId, toState, opts);
    this.eventStream.emit(
      'request_lifecycle',
      {
        requestId,
        conversationId: updated.conversationId,
        fromState: prev?.state || null,
        state: updated.state,
        executionPath: updated.executionPath,
        assuranceClass: updated.assuranceClass,
        detail: opts.detail || null,
        timingsMs: updated.timingsMs,
        // The first event of a turn names its prompt, so a turn the host started (a drained queue item) shows it.
        ...(opts.prompt ? { prompt: opts.prompt, localOnly: opts.localOnly === true } : {}),
      },
      { requestId, conversationId: updated.conversationId },
    );
    return updated;
  }

  _selectProviderForTier(tier, overrideFallback) {
    if (overrideFallback === false) return null;
    if (typeof overrideFallback === 'function') return overrideFallback;
    if (!this.providers) return null;
    if (typeof this.providers === 'function') return this.providers;
    if (typeof overrideFallback === 'string' && typeof this.providers[overrideFallback] === 'function') {
      return this.providers[overrideFallback];
    }
    if (typeof this.providers[tier] === 'function') {
      return this.providers[tier];
    }
    if (typeof this.providers.invokeModel === 'function') {
      return this.providers.invokeModel.bind(this.providers);
    }
    if (typeof this.providers.default === 'function') {
      return this.providers.default;
    }
    return null;
  }

  // A proof failure alone can reflect a broken specification. For a
  // contract-related upgrade require failing examples from a function the
  // developer approved before this turn, still live with the same bindings.
  #reviewedRegressions(report, beforeSeq) {
    const codes = report?.rejectionCodes;
    const regressions = report?.regressions ?? [];
    if (!Array.isArray(codes) || codes.length !== 3 || !Array.isArray(regressions)) return null;
    const pins = [];
    const verified = new Map();
    for (const [index, code] of codes.entries()) {
      if (code === 'NEW_DIAGNOSTICS') continue;
      if (code !== 'SMT_COUNTEREXAMPLE_FALSIFIED' && code !== 'TARGET_PARITY_OR_SMOKE_FAILURE') return null;
      const check = regressions[pins.length];
      if (check?.rejection !== index + 1 || !Number.isSafeInteger(check.tests) || check.tests < 2 ||
          !Number.isSafeInteger(check.failed) || check.failed < 1 || check.failed > check.tests ||
          !report.targets.some(t => t.path === check.path && t.beforeSha256 === check.sourceHash)) return null;
      let match;
      for (const signatures of this.runtime.resolver.byCapabilityId.values()) {
        for (const signature of signatures) {
          const admission = this.#liveAdmissions.get(signature);
          const binding = admission?.fileBinding;
          if (!binding || admission.seq > beforeSeq || binding.path !== check.path ||
              binding.contractPath !== check.contract || binding.sourceHash !== check.sourceHash ||
              binding.contractHash !== check.contractHash || !check.baselineWasmHash ||
              signature.artifactDigests?.wasmSha256 !== check.baselineWasmHash) continue;
          if (!verified.has(signature)) verified.set(signature, this.#verifySingleArtifact(signature).ok);
          if (!verified.get(signature)) continue;
          if (match) return null;
          match = { capabilityId: signature.capabilityId, admissionHash: admission.hash, seq: admission.seq };
        }
      }
      if (!match) return null;
      pins.push(match);
    }
    return pins.length === regressions.length ? pins : null;
  }

  #previousRepair(previous, binding) {
    if (!previous?.turnId || previous.code !== 'REPAIR_LIMIT') return;
    try {
      const entity = this.runtime.state.getEntity('turn', previous.turnId);
      const saved = entity?.state;
      const evidence = saved?.nativeEdits;
      if (!saved || entity.dirty || saved.status !== 'UNVERIFIED' ||
          saved.requestId !== previous.requestId || saved.repairBinding !== binding ||
          !(saved.repairExpiresAtMs > Date.now()) ||
          evidence?.code !== 'REPAIR_LIMIT' || evidence.ok !== false || evidence.rejected !== 3 ||
          evidence.repaired !== 0 || evidence.changed !== false || evidence.unconfirmed !== false ||
          evidence.rejectionCodes?.length !== 3 || typeof saved.executedModelId !== 'string') return;

      // Conversation snapshots and the ledger persist separately. A genuine
      // older failure in a lagging snapshot must not authorize another upgrade.
      const [event, ...later] = this.runtime.stateRuntime.readEvents({ fromSeq: entity.updatedAtSeq });
      if (!this.#admissionLedgerValid() || event?.seq !== entity.updatedAtSeq ||
          event.transitionType !== 'ENTITY_UPSERT' || entity.stateHash !== this._sha256(saved) ||
          !Object.values(event.deltas).some(delta => delta.entityType === 'turn' &&
            delta.entityId === previous.turnId && delta.nextStateHash === entity.stateHash)) return;
      for (const next of later) {
        if (next.transitionType === 'STATE_ROLLBACK') return;
        for (const delta of Object.values(next.deltas ?? {})) {
          if (delta.entityType !== 'turn') continue;
          const newer = this.runtime.state.getEntity('turn', delta.entityId);
          if (!newer || newer.state.conversationId === saved.conversationId) return;
        }
      }
      if (!nativeTargetsCurrent(this.workspaceRoot, evidence, true)) return;
      const pins = this.#reviewedRegressions(evidence, entity.updatedAtSeq);
      if (!pins || saved.repairEvidence?.version !== 1 || this._sha256(pins) !== this._sha256(saved.repairEvidence.pins)) return;
      return { ...(pins.length ? { regressionCount: pins.length } : {}), code: evidence.code, rejected: evidence.rejected, previousModel: saved.executedModelId,
        diagnostics: evidence.diagnostics };
    } catch {
      // Missing or damaged history is never a reason to spend more.
      return;
    }
  }

  _buildSessionProviderRunner(tier, sessionModelConfig) {
    const providerFn =
      this._selectProviderForTier(sessionModelConfig?.providerId, null) ||
      this._selectProviderForTier(tier, null);
    if (typeof providerFn !== 'function') return null;

    return async (ctx) => {
      const res = await providerFn({
        intent: ctx.prompt,
        prompt: ctx.prompt,
        request: ctx.request,
        previousVerification: ctx.previousVerification,
        freshPrompt: ctx.freshPrompt,
        steeredInstructions: ctx.steeredInstructions,
        session: ctx.session,
        inspectedSnippets: ctx.inspectedSnippets,
        hybridEvidence: ctx.hybridEvidence,
        modifiedRelPaths: ctx.modifiedRelPaths,
        signal: ctx.signal,
        onDelta: ctx.onDelta,
        onTool: ctx.onTool,
        onUsage: ctx.onUsage,
        base: ctx.base,
        providerId: sessionModelConfig?.providerId,
        modelId: sessionModelConfig?.modelId,
        tier,
      });
      if (typeof res === 'string') {
        return { text: res, tokensUsed: 0, modelInvoked: true };
      }
      if (res && typeof res === 'object') {
        const text =
          typeof res.text === 'string'
            ? res.text
            : typeof res.output === 'string'
              ? res.output
              : res.output !== undefined
                ? JSON.stringify(res.output)
                : '';
        return {
          ...res,
          text,
          tokensUsed: Number(res.tokensUsed ?? res.metrics?.tokensUsed ?? 0),
          modelInvoked: res.modelInvoked ?? true,
        };
      }
      return null;
    };
  }

  _upsertWorkspaceEntity(entityType, entityId, state, actor = 'workspace-host', assuranceTier = 'CONTRACT_VERIFIED') {
    return this.runtime.state.upsertEntity({
      entityType,
      entityId,
      state,
      actor,
      assuranceTier,
    });
  }

  async _ensureConversationRecord(
    conversationId = 'conv_main',
    { title = null, providerId = null, modelId = null, persist = true } = {},
  ) {
    const effectiveProviderId = providerId || this.activeModelConfig.providerId;
    const effectiveModelId = modelId || (providerId ? null : this.activeModelConfig.modelId);
    const session = await this.sessionManager.ensureSession(conversationId, {
      title: title || 'Workspace Thread',
      providerId: effectiveProviderId,
      modelId: effectiveModelId,
    });

    let conv = this.conversations.get(conversationId);
    if (!conv) {
      conv = {
        conversationId,
        sessionId: session.sessionId,
        title: title || session.title || 'Workspace Thread',
        // Sessions are rebound on project switch; this pins the project a thread was started in.
        projectRoot: this.workspaceRoot,
        modelConfig: {
          providerId: session.providerId,
          modelId: session.modelId,
          sessionLifecycle: session.sessionLifecycle,
          supportsLiveMidTurnSteer: session.supportsLiveMidTurnSteer,
        },
        turns: [],
        checkpointIds: [],
        capitalItems: [],
        createdAt: session.createdAt,
        updatedAt: session.updatedAt,
      };
      this.conversations.set(conversationId, conv);
    } else if (title && conv.title === 'Workspace Thread') {
      conv.title = title;
      session.title = title;
    }

    if (persist && this.runtime?.state) {
      this._persistConversationEntity(conv, session);
    }
    return { conv, session };
  }

  #measured = new WeakSet();

  /**
   * Median tokens of the last AGENT_TURN_SAMPLE turns that ran a model, across this workspace's saved
   * conversations: what a turn costs the user when SkimpCode does not answer it. 0 until one is measured.
   */
  _measuredAgentTurnTokens() {
    const spent = [];
    for (const conv of this.conversations.values()) {
      if (conv.projectRoot !== this.workspaceRoot) continue;
      for (const turn of conv.turns || []) {
        if (!this.#measured.has(turn) || turn.lifecycleState !== 'COMPLETED' || !turn.receiptVerified ||
            turn.capital?.kind !== 'model_assisted' || turn.fabricatedTokens !== false ||
            turn.receipt?.core?.modelInvoked !== true || turn.receipt.core.customRunner ||
            turn.receipt.core.tokensUsed !== turn.tokensUsed) continue;
        const tokens = turn.tokensUsed;
        if (Number.isSafeInteger(tokens) && tokens > 0) spent.push({ tokens, at: String(turn.updatedAt || '') });
      }
    }
    const recent = spent.sort((a, b) => a.at.localeCompare(b.at)).slice(-AGENT_TURN_SAMPLE).map((t) => t.tokens).sort((a, b) => a - b);
    if (!recent.length) return { tokens: 0, basedOn: 0 };
    const mid = recent.length >> 1;
    return { tokens: recent.length % 2 ? recent[mid] : Math.round((recent[mid - 1] + recent[mid]) / 2), basedOn: recent.length };
  }

  /** The savings line for a turn SkimpCode answered with no model call, or null when no agent turn is measured yet. */
  _answeredWithoutModelSavings() {
    const { tokens, basedOn } = this._measuredAgentTurnTokens();
    return tokens > 0 ? { tokens, reason: 'islx-answered', basedOn } : null;
  }

  _conversationsFile() {
    return this.stateDir ? join(this.stateDir, 'conversations.json') : null;
  }

  /** The running turn and the messages queued behind it have no record yet. Saved in flight, they come back as cut off, ready to be sent again. */
  #unfinishedTurns(conv, session) {
    const { conversationId } = conv;
    const queued = (session?.pendingQueue ?? []).map((q) => ({
      turnId: q.queueId, requestId: q.queueId, conversationId, prompt: q.prompt, assistantText: '',
      lifecycleState: REQUEST_LIFECYCLE_STATES.RECEIVED, assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
      providerId: session.providerId, modelId: session.modelId, createdAt: q.queuedAt, updatedAt: q.queuedAt,
    }));
    return [...this.#running.values(), ...queued].filter((turn) =>
      turn.conversationId === conversationId && !conv.turns.some((t) => t.turnId === turn.turnId));
  }

  _serializeConversationsPayload() {
    const conversations = [...this.conversations.values()].map((conv) => {
      const s = this.sessionManager.sessions.get(conv.conversationId);
      const session = s && Object.fromEntries(PERSISTED_SESSION_FIELDS.map((k) => [k, s[k]]));
      return { ...conv, turns: [...conv.turns, ...this.#unfinishedTurns(conv, s)], session: session || null, ...this.#observations.snapshot(conv) };
    });
    return JSON.stringify({
      schema: 'islx.workspace-conversations/v1',
      activeConversationId: this.activeConversationId,
      conversations,
    });
  }

  _scheduleConversationSave() {
    if (!this._conversationsFile()) return;
    this._conversationSaveGen = (this._conversationSaveGen || 0) + 1;
    if (this._conversationSaveTimer) return;
    // ponytail: rewrites every thread at most every 300ms; write one file per thread if this grows to many MB.
    this._conversationSaveTimer = setTimeout(() => {
      this._conversationSaveTimer = null;
      this._saveConversationsAsync();
    }, 300);
    this._conversationSaveTimer.unref?.();
  }

  _saveConversationsAsync() {
    const file = this._conversationsFile();
    if (!file || this.#closing || !this.#mayReplaceChats()) return;
    if (this._conversationSaveInFlight) {
      this._conversationSaveDirty = true;
      return;
    }
    const gen = this._conversationSaveGen || 0;
    const temp = file + '.' + randomUUID() + '.tmp';
    const body = this._serializeConversationsPayload();
    this._conversationSaveDirty = false;
    this._conversationSaveInFlight = (async () => {
      try {
        await mkdir(this.stateDir, { recursive: true });
        if ((this._conversationSaveSyncGen || 0) >= gen && this._conversationSaveSyncGen) return;
        await writeFile(temp, body, { mode: 0o600, flag: 'wx' });
        if ((this._conversationSaveSyncGen || 0) > gen || this.#closing) {
          await unlink(temp).catch(() => undefined);
          return;
        }
        await rename(temp, file);
        this.#saveProblem = null;
      } catch (err) {
        if (err?.code !== 'EEXIST') await unlink(temp).catch(() => undefined);
        if (!this.#closing) this.#saveFailed(err?.code || 'WRITE_FAILED');
      } finally {
        this._conversationSaveInFlight = null;
        if (this._conversationSaveDirty && !this.#closing) this._saveConversationsAsync();
      }
    })();
  }

  _saveConversations() {
    const file = this._conversationsFile();
    if (!file || !this.#mayReplaceChats()) return false;
    this._conversationSaveDirty = false;
    this._conversationSaveGen = (this._conversationSaveGen || 0) + 1;
    this._conversationSaveSyncGen = this._conversationSaveGen;
    const temp = file + '.' + randomUUID() + '.tmp';
    const body = this._serializeConversationsPayload();
    try {
      mkdirSync(this.stateDir, { recursive: true });
      // Write then rename, so a quit mid-write never leaves a half-written file.
      writeFileSync(temp, body, { mode: 0o600, flag: 'wx' });
      renameSync(temp, file);
      this.#saveProblem = null;
      return true;
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        try { unlinkSync(temp); } catch { /* No writable snapshot was created. */ }
      }
      this.#saveFailed(err?.code || 'WRITE_FAILED');
      return false;
    }
  }

  /** Chats that could not be read are still the user's, so no save may replace them. */
  #mayReplaceChats() {
    if (this.#unreadChats) this.#saveFailed('SAVED_CHATS_UNREADABLE');
    return !this.#unreadChats;
  }

  /** Every message saves the chats, so a problem is told once, and again only after a save that worked. */
  #saveFailed(code) {
    if (this.#saveProblem === code) return;
    this.#saveProblem = code;
    console.warn(`[workspace-host] could not save conversations: ${code}`);
    this.options.onSaveProblem?.(code);
  }

  async _restoreConversations() {
    const file = this._conversationsFile();
    if (!file || !existsSync(file)) return;
    let saved;
    try {
      saved = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      console.warn(`[workspace-host] could not read saved conversations: ${err?.message || err}`);
      this.#unreadChats = true;
      return;
    }
    let hashes;
    const seen = new Set();
    for (const { session: savedSession, localPairInputs, ...conv } of saved?.conversations || []) {
      if (!conv?.conversationId || this.conversations.has(conv.conversationId)) continue;
      // Threads saved on the removed local agent carry on with the default one.
      if (!LOCAL_PROVIDERS.has(this.activeModelConfig.providerId) &&
          LOCAL_PROVIDERS.has(savedSession?.providerId || conv.modelConfig?.providerId)) {
        const { providerId, modelId } = this.activeModelConfig;
        conv.modelConfig = { ...this.activeModelConfig };
        if (savedSession) Object.assign(savedSession, { providerId, modelId, providerSessionId: null, providerUsage: null });
      }
      const session = await this.sessionManager.ensureSession(conv.conversationId, {
        title: savedSession?.title || conv.title,
        providerId: savedSession?.providerId || conv.modelConfig?.providerId,
        modelId: savedSession?.modelId || conv.modelConfig?.modelId,
      });
      for (const k of PERSISTED_SESSION_FIELDS) {
        if (savedSession?.[k] !== undefined) session[k] = savedSession[k];
      }
      this.#reviveLostTurns(conv, session);
      const checkout = physicalWorkspaceBinding(conv.projectRoot);
      const rejected = new Set();
      // A turn still running or waiting for approval when the app quit can no longer finish.
      for (const turn of conv.turns || []) {
        if (IN_FLIGHT_STATES.has(turn.lifecycleState)) {
          Object.assign(turn, { lifecycleState: REQUEST_LIFECYCLE_STATES.FAILED, error: turn.error || CLOSED_MIDWAY, completedAt: turn.completedAt || turn.updatedAt || new Date().toISOString() });
        }
        const direct = turn.routeTier === 'zero_token_wasm' ||
          ['verified_wasm_zero_token', 'cross_model_reuse', 'reused_verified_capability'].includes(turn.capital?.kind);
        if (turn.lifecycleState !== 'COMPLETED') {
          turn.savings = null;
          turn.avoidedTokensEstimate = 0;
          delete turn.sourceChecked;
        } else if (direct || turn.savings || turn.avoidedTokensEstimate || turn.sourceChecked || turn.capital?.kind === 'model_assisted') {
          if (!hashes) {
            try {
              hashes = this.#admissionLedgerValid() ? signedTurnHashes(this.runtime.stateRuntime) : new Map();
            } catch {
              hashes = new Map();
            }
          }
          if (conv.sessionId === session.sessionId && !seen.has(turn.turnId) && restoreTurnEvidence(this, conv, turn, hashes)) {
            this.#measured.add(turn);
            seen.add(turn.turnId);
          } else {
            turn.savings = null;
            turn.avoidedTokensEstimate = 0;
            delete turn.sourceChecked;
            if (direct) {
              // Preserve a signed historical output from older versions, but
              // never trust display text or count it without the turn binding.
              let historical = false;
              try {
                const core = turn.receipt?.core;
                historical = !!core && core.intentHash === this._sha256(turn.prompt) &&
                  core.outputHash === this._sha256(turn.output) && core.capabilityId === turn.capabilityId &&
                  this._checkLocalReceipt(turn.receipt).valid === true;
              } catch { /* malformed history */ }
              turn.receiptVerified = false;
              turn.assuranceClass = ASSURANCE_CLASSES.UNVERIFIED;
              turn.capital = null;
              turn.localOnly = true;
              rejected.add(turn.requestId);
              turn.stepOutputs = null;
              if (!historical) turn.output = null;
              turn.assistantText = historical
                ? 'Historical output. Run again to verify it for this chat.\n```json\n' + stringifyJsonSafe(turn.output, 2) + '\n```'
                : 'Saved result could not be verified. Run it again against the current contract.';
            }
          }
        }
        if (turn.verification?.status === 'CALLERS' || turn.receipt?.core?.localCheck === 'ts-callers') {
          turn.localOnly = true;
          turn.receiptVerified = signedInspection(this, conv.conversationId, turn);
          if (!turn.receiptVerified) {
            turn.verification = null;
            turn.assistantText = 'This saved lookup could not be verified. Run it again to check the current files.';
          }
        }
        if (Array.isArray(turn.receipts)) {
          // Older versions accepted renderer-supplied exit codes. Keep that history visibly unverified.
          turn.receipts = turn.receipts.filter(r => r && typeof r.command === 'string').map(r => {
            const { attestation, ...check } = r;
            const binding = this._reviewBinding(conv, turn, check);
            if (checkout && check.workspaceBinding === checkout && turn.review?.workspaceBinding === checkout &&
                this._checkLocalReceipt(attestation).valid && attestation.core.reviewHash === binding.reviewHash) return r;
            return { ...check, passed: false, matchesTurn: false, unverified: true };
          });
        }
      }
      if (rejected.size) {
        conv.capitalItems = (conv.capitalItems || []).filter(item => !rejected.has(item.requestId));
        session.messages = session.messages.filter(m => m.role !== 'assistant' || !rejected.has(m.requestId));
      }
      this.#restoreLocalFlags(conv, session);
      this.conversations.set(conv.conversationId, {
        turns: [],
        checkpointIds: [],
        capitalItems: [],
        ...conv,
        sessionId: session.sessionId,
      });
      this.#observations.load(this, this.conversations.get(conv.conversationId), localPairInputs);
    }
    if (this.conversations.has(saved?.activeConversationId)) this.activeConversationId = saved.activeConversationId;
  }

  // A turn is recorded when it ends. A request whose turn was never recorded was running when the app was killed:
  // show it as unfinished, so the words are not lost and it can be sent again.
  #reviveLostTurns(conv, session) {
    const turns = (conv.turns ||= []);
    const known = new Set(turns.map((t) => t.turnId));
    // Only after the last recorded turn: older gaps are from versions that recorded less.
    const last = (session.messages || []).findLastIndex((m) => known.has(m.turnId));
    for (const m of (session.messages || []).slice(last + 1)) {
      if (m.role !== 'user' || m.localOnly || !m.turnId || !m.requestId || known.has(m.turnId)) continue;
      known.add(m.turnId);
      turns.push({
        turnId: m.turnId, requestId: m.requestId, conversationId: conv.conversationId, prompt: String(m.text || ''),
        providerId: session.providerId, modelId: session.modelId, localOnly: false, fabricatedTokens: false, tokensUsed: 0,
        status: 'FAILED', code: 'APP_CLOSED', lifecycleState: REQUEST_LIFECYCLE_STATES.FAILED,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED, toolCalls: [], assistantText: '', error: CLOSED_MIDWAY,
        createdAt: m.createdAt, updatedAt: session.updatedAt || m.createdAt, completedAt: session.updatedAt || m.createdAt,
      });
    }
  }

  // Sessions saved before local-only routing can contain both halves of a
  // report without flags. Keep the transcript but discard any unsafe resume ID.
  #restoreLocalFlags(conv, session) {
    const requests = new Set();
    const turns = new Set();
    const matched = item => requests.has(item.requestId) || turns.has(item.turnId);
    const remember = item => {
      if (item.requestId) requests.add(item.requestId);
      if (item.turnId) turns.add(item.turnId);
      item.localOnly = true;
    };
    const local = (prompt, flag) => typeof prompt === 'string' && (
      /(?:^|\s)\/workspace\./i.test(prompt) || this.#localCheckId(prompt) ||
      (flag == null && conv.projectRoot === this.workspaceRoot && this.isLocalFunctionPrompt(prompt))
    );
    for (const turn of conv.turns || []) {
      if (turn.localOnly || String(turn.capabilityId ?? '').startsWith('workspace.') ||
          local(turn.prompt, turn.localOnly)) remember(turn);
    }
    for (const message of session.messages || []) {
      if (message.localOnly || (message.role === 'user' && local(message.text, message.localOnly))) {
        if (!message.localOnly) session.providerSessionId = session.providerUsage = null;
        remember(message);
      }
    }
    for (const message of session.messages || []) {
      if (!message.localOnly && matched(message)) {
        session.providerSessionId = session.providerUsage = null;
        message.localOnly = true;
      }
    }
    for (const turn of conv.turns || []) if (matched(turn)) turn.localOnly = true;
  }

  _mostRecentConversationId() {
    let best = null;
    for (const conv of this.conversations.values()) {
      if (!best || String(conv.updatedAt || '') > String(best.updatedAt || '')) best = conv;
    }
    return best?.conversationId || null;
  }

  _persistConversationEntity(conv, session) {
    this._scheduleConversationSave();
    if (!this.runtime?.state) return;
    this._upsertWorkspaceEntity(
      'conversation',
      conv.conversationId,
      {
        conversationId: conv.conversationId,
        sessionId: conv.sessionId,
        title: conv.title,
        providerId: session?.providerId || conv.modelConfig.providerId,
        modelId: session?.modelId || conv.modelConfig.modelId,
        sessionLifecycle: session?.sessionLifecycle || conv.modelConfig.sessionLifecycle,
        turnsCount: conv.turns.length,
        checkpointIds: [...conv.checkpointIds],
        capitalCount: conv.capitalItems.length,
        updatedAt: conv.updatedAt,
      },
      'workspace-host',
      'CONTRACT_VERIFIED',
    );
  }

  _serializeConversation(conv) {
    const session = this.sessionManager.sessions.get(conv.conversationId);
    const sessionView = session ? this.sessionManager.publicSessionView(session) : null;
    return {
      conversationId: conv.conversationId,
      sessionId: conv.sessionId,
      title: sessionView?.title || conv.title,
      archivedAt: conv.archivedAt || null,
      locks: hasLocks(normalizeLocks(conv.locks)) ? normalizeLocks(conv.locks) : null,
      projectRoot: conv.projectRoot || null,
      modelConfig: {
        providerId: sessionView?.providerId || conv.modelConfig.providerId,
        modelId: sessionView?.modelId || conv.modelConfig.modelId,
        reasoningEffort: sessionView?.reasoningEffort ?? conv.modelConfig.reasoningEffort ?? null,
        fastMode: sessionView ? sessionView.fastMode === true : conv.modelConfig.fastMode === true,
        sessionLifecycle: sessionView?.sessionLifecycle || conv.modelConfig.sessionLifecycle,
        supportsLiveMidTurnSteer: sessionView?.supportsLiveMidTurnSteer ?? conv.modelConfig.supportsLiveMidTurnSteer,
      },
      repoId: sessionView?.repoId || null,
      checkoutPath: sessionView?.checkoutPath || this.workspaceRoot,
      branch: sessionView?.branch || this.project?.branch || 'main',
      headCommit: sessionView?.headCommit || null,
      contextReferences: sessionView?.contextReferences || [],
      turns: [...conv.turns],
      messages: sessionView?.messages || [],
      pendingQueue: sessionView?.pendingQueue || [],
      pendingQueueCount: sessionView?.pendingQueueCount || 0,
      activeRequestId: sessionView?.activeRequestId || null,
      isWorking: sessionView?.isWorking || false,
      checkpointIds: [...new Set([...conv.checkpointIds, ...(sessionView?.checkpointIds || [])])],
      capitalItems: [...conv.capitalItems],
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt,
    };
  }

  _recordCapitalItem({
    conversationId = this.activeConversationId,
    requestId = null,
    kind,
    assuranceClass = ASSURANCE_CLASSES.UNVERIFIED,
    capabilityId = null,
    capabilityVersion = null,
    wasmSha256 = null,
    tokensUsed = 0,
    cachedTokens = 0,
    avoidedTokensEstimate = 0,
    latencyMs = 0,
    lookupMs = 0,
    executionMs = 0,
    originModelId = null,
    executedModelId = null,
    crossModelInherited = false,
    receiptId = null,
    receiptVerified = false,
  }) {
    const item = Object.freeze({
      capitalId: `cap_ev_${++this._seqCounter}_${randomUUID().replace(/-/g, '').slice(0, 8)}`,
      conversationId,
      requestId,
      kind,
      assuranceClass,
      capabilityId,
      capabilityVersion,
      wasmSha256,
      tokensUsed: Math.max(0, Number(tokensUsed || 0)),
      cachedTokens: Math.max(0, Number(cachedTokens || 0)),
      avoidedTokensEstimate: Math.max(0, Number(avoidedTokensEstimate || 0)),
      fabricatedTokens: false,
      latencyMs: Number(latencyMs || 0),
      lookupMs: Number(lookupMs || 0),
      executionMs: Number(executionMs || 0),
      originModelId,
      executedModelId,
      crossModelInherited: Boolean(crossModelInherited),
      receiptId,
      receiptVerified: Boolean(receiptVerified),
      recordedAt: new Date().toISOString(),
    });
    this.capitalLedger.push(item);
    const conv = this.conversations.get(conversationId);
    if (conv) {
      conv.capitalItems.push(item);
    }
    if (this.runtime?.state) {
      this._upsertWorkspaceEntity(
        'capital_event',
        item.capitalId,
        item,
        'workspace-host',
        assuranceClass === ASSURANCE_CLASSES.FORMALLY_PROVEN ? 'SMT_PROVED' : 'CONTRACT_VERIFIED',
      );
    }
    this.eventStream.emit('capital_event', { capital: item }, { requestId, conversationId });
    return item;
  }

  _foreignCapability(resolution, ...ids) {
    const candidates = [
      ...ids, resolution?.capability?.capabilityId, resolution?.targetCapabilityId,
      ...(resolution?.executionPlan?.steps ?? []).map(step => step.capabilityId),
    ];
    return candidates.find(id => {
      if (!id) return false;
      const prov = this.flywheel.getProvenance(id);
      return prov?.namespace === '@islx/workspace-local' &&
        prov.workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash;
    });
  }

  // Only the signature object that passed this host's admission checks can run.
  // Stored evidence remains inspectable after restart without granting execution.
  #liveAdmissions = new WeakMap();
  #abstractions = new AbstractionObserver();
  #observations = new FunctionObservations();

  #admissionLedgerValid() {
    const ledger = this.runtime.state.verifyLedger();
    return ledger.valid === true && ledger.signaturesVerified === ledger.lastSeq &&
      ledger.lastSeq === this.runtime.stateRuntime.seq && ledger.lastEventHash === this.runtime.stateRuntime.lastEventHash;
  }

  #verifiedAdmissionRecord(signature, provenance) {
    const registry = this.runtime.compoundingEngine.registry;
    const record = registry.records.get(signature.key);
    if (!record || record.revoked !== false || !provenance ||
        record.key !== signature.key || record.manifest?.key !== signature.key ||
        record.manifest.capId !== signature.capabilityId || record.manifest.version !== signature.version ||
        record.manifestHash !== provenance.manifestHash || record.manifest.wasmSha256 !== provenance.wasmSha256 ||
        signature.artifactDigests?.wasmSha256 !== provenance.wasmSha256 ||
        signature.assuranceTier !== 'PROVEN_DUAL_SMT_WASM' || signature.permissionScope !== provenance.permissionScope ||
        signature.namespace !== '@islx/workspace-local' || provenance.workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash ||
        [signature.key, signature.capabilityId].some(key =>
          this.runtime.resolver.revoked.has(key) || this.runtime.authorityEngine?.isRevoked?.(key)) ||
        registry.verifyRecordIntegrity(record).ok !== true) return null;
    return record;
  }

  #persistAdmission({ signature, provenance }, task, replay) {
    if (replay?.fileBinding && (!(this.liveBindings?.leaseExpiresAtMs > Date.now()) ||
        !functionFilesCurrent(this.workspaceRoot,replay.fileBinding))) {
      return {ok:false, reason:'Source or verification inputs changed during admission.'};
    }
    const record = this.#verifiedAdmissionRecord(signature, provenance);
    if (!record || !this.#admissionLedgerValid()) {
      return { ok: false, reason: 'Registry evidence or signed workspace ledger could not be verified.' };
    }
    const admission = {
      ...provenance,
      title: signature.title,
      ...(replay?.fileBinding?.symbol ? { symbol: replay.fileBinding.symbol } : {}),
      ...(replay?.pins ? { orderedParts: replay.pins.map(pin => pin.id) } : {}),
      signatureSha256: signature.signatureSha256,
      publisherKeySha256: this._sha256(record.publisherPublicKeyPem),
      environmentalBindings: signature.environmentalBindings,
      promotedAt: provenance.admittedAt,
    };
    const { capabilityId, sourceTaskId } = admission;
    const targets = [['capability', capabilityId]];
    if (task) targets.push(['task', sourceTaskId]);
    const write = this.runtime.state.applyTransition({
      transitionType: 'islx.workspace.capability_admitted',
      metadata: replay ? {
        replay, admissionHash: this._sha256(admission),
        bindingsHash: this._sha256({ ...this.liveBindings, leaseExpiresAtMs: null }),
      } : {},
      actor: 'workspace-host',
      // Never upgrade the source task to the assurance tier of the compiled artifact.
      assuranceTier: task ? 'OBSERVED' : 'SMT_PROVED',
      targets,
      mutateFn: (_, ctx) => {
        if (task) {
          const current = ctx.get('task', sourceTaskId);
          if (!current || current.dirty || this._sha256(current.state) !== this._sha256(task)) {
            throw new Error('Source task changed during verification.');
          }
          ctx.setState('task', sourceTaskId, { ...task, crystallizedCapabilityId: capabilityId, canCrystallize: false });
        }
        ctx.setState('capability', capabilityId, admission);
      },
    });
    const entity = this.runtime.state.getEntity('capability', capabilityId);
    const hash = this._sha256(admission);
    if (!write?.ok || !write.receiptSignature || write.seq !== entity?.updatedAtSeq ||
        write.eventHash !== this.runtime.stateRuntime.lastEventHash || !this.#admissionLedgerValid() ||
        entity.dirty || this._sha256(entity.state) !== hash) {
      return { ok: false, reason: write?.reason || 'Could not confirm signed admission evidence.' };
    }
    this.#liveAdmissions.set(signature, { hash, seq: write.seq, provenance, pins: replay?.pins, fileBinding: replay?.fileBinding });
    return { ok: true };
  }

  #verifyExecutionPlan(resolution) {
    const primary = resolution.capability;
    const check = this._verifyCapabilityArtifactIntegrity(primary);
    if (!check.ok) return check;
    for (const step of resolution.executionPlan?.steps || []) {
      if (step.key === primary?.key) continue;
      const sig = this.runtime.resolver.byCapabilityId.get(step.capabilityId)?.find(s => s.key === step.key);
      if (!sig) return { ok: false, code: 'MISSING_CAPABILITY', reason: 'A planned capability is no longer registered.' };
      const integrity = this._verifyCapabilityArtifactIntegrity(sig);
      if (!integrity.ok) return integrity;
    }
    return check;
  }

  _verifyCapabilityArtifactIntegrity(capability) {
    const result = this.#verifySingleArtifact(capability);
    if (!result.ok) return result;
    const pins = this.#liveAdmissions.get(capability)?.pins;
    try {
      if (!pins || this.#compositionParts(pins)) return result;
    } catch {
      return { ok: false, code: 'ADMISSION_EVIDENCE_MISMATCH', reason: 'Could not verify composition dependencies.' };
    }
    return { ok: false, code: 'ADMISSION_EVIDENCE_MISMATCH', reason: 'A composition dependency is stale or unavailable.' };
  }

  #verifySingleArtifact(capability) {
    if (!capability) return { ok: true };
    if (capability.namespace === '@islx/compounding') {
      return { ok: false, code: 'ADMISSION_EVIDENCE_MISMATCH',
        reason: 'This compiled capability needs verified workspace admission before it can run.' };
    }
    // A direct reuse turn cannot double as a registry write. Exo admission has
    // its own command and does not yield a deterministic computation receipt.
    if (capability.capabilityId === HOTPATH_SKILL) {
      return { ok: false, code: 'ADMISSION_COMMAND_REQUIRED',
        reason: 'Use workspace admission or the Exo skill command to register a capability.' };
    }
    if (capability.capabilityId === DRIFT_SKILL) this.#bindHostAdmission();
    const prov = this.flywheel.getProvenance(capability.capabilityId);
    const sigWasmSha = capability.artifactDigests?.wasmSha256 || null;
    if (prov?.wasmSha256 && sigWasmSha && prov.wasmSha256 !== sigWasmSha) {
      return {
        ok: false,
        code: 'WASM_ARTIFACT_DIGEST_MISMATCH',
        reason: `Capability "${capability.key}" wasmSha256 (${sigWasmSha.slice(0, 12)}) mismatches recorded provenance (${prov.wasmSha256.slice(0, 12)}).`,
      };
    }
    try {
      const entity = this.runtime.state.getEntity('capability', capability.capabilityId);
      const stored = entity?.state;
      if ([capability, prov, stored].some(value => value?.namespace === '@islx/workspace-local')) {
        const live = this.#liveAdmissions.get(capability);
        const record = this.#verifiedAdmissionRecord(capability, prov);
        if (live?.fileBinding || live?.pins) {
          const [event] = this.runtime.stateRuntime.readEvents({ fromSeq: live.seq, toSeq: live.seq });
          const now = Date.now();
          if (!(this.liveBindings?.leaseExpiresAtMs > now) || !(stored?.environmentalBindings?.leaseExpiresAtMs > now) ||
              event?.metadata?.bindingsHash !== this._sha256({ ...this.liveBindings, leaseExpiresAtMs: null })) {
            return { ok: false, code: 'SAVED_FUNCTION_EXPIRED', reason: 'Project bindings or verification lease changed.' };
          }
        }
        if ((stored?.symbol && (stored.symbol !== live?.fileBinding?.symbol || stored.symbol !== record?.manifest.fnName)) ||
            (stored?.orderedParts && this._sha256(stored.orderedParts) !== this._sha256(live?.pins?.map(pin => pin.id) ?? []))) {
          return { ok: false, code: 'ADMISSION_EVIDENCE_MISMATCH', reason: 'Saved declaration or combination order changed.' };
        }
        if (live?.fileBinding && !functionFilesCurrent(this.workspaceRoot,live.fileBinding))
          return { ok:false, code:'SAVED_FUNCTION_CHANGED', reason:'Source or verification inputs changed. Review the function again.' };
        if (!live || !record || !stored || entity.dirty || stored.revoked ||
            !this.#admissionLedgerValid() || entity.updatedAtSeq !== live.seq ||
            this._sha256(stored) !== live.hash || stored.publisherKeySha256 !== this._sha256(record.publisherPublicKeyPem) ||
            this._sha256(stored.environmentalBindings) !== this._sha256(capability.environmentalBindings) ||
            Object.entries(live.provenance).some(([key, value]) => prov[key] !== value)) {
          return { ok: false, code: 'ADMISSION_EVIDENCE_MISMATCH',
            reason: 'The active capability lacks matching, valid workspace admission evidence.' };
        }
      }
    } catch {
      return { ok: false, code: 'ADMISSION_EVIDENCE_MISMATCH', reason: 'Could not verify workspace admission evidence.' };
    }
    if (capability.wasmBytes instanceof Uint8Array || Buffer.isBuffer(capability.wasmBytes)) {
      const actualSha = createHash('sha256').update(capability.wasmBytes).digest('hex');
      const expectedSha = sigWasmSha || prov?.wasmSha256;
      if (expectedSha && actualSha !== expectedSha) {
        return {
          ok: false,
          code: 'WASM_ARTIFACT_DIGEST_MISMATCH',
          reason: `Capability "${capability.key}" Wasm bytes SHA-256 mismatch.`,
        };
      }
    }
    return { ok: true };
  }

  // A self-signed receipt alone does not establish who ran this request or
  // whether the output being returned is the one the runtime signed.
  _checkLocalReceipt(receipt) {
    const key = this.runtime.signingKeyPair?.publicKeyPem;
    if (!key) return { valid: false, code: 'MISSING_RUNTIME_SIGNER', reason: 'No local execution signer available.' };
    const check = this.sdkModule.verifyExecutionReceipt(receipt, { expectedPublicKeyPem: key });
    if (check.valid && (!receipt.receiptId || receipt.core.receiptId !== receipt.receiptId)) {
      return { valid: false, code: 'RECEIPT_ID_MISMATCH', reason: 'Receipt identifier does not match the signed identifier.' };
    }
    return check;
  }

  _reviewBinding(conv, turn, check) {
    return { reviewHash: this._sha256({
      project: conv.projectRoot, conversationId: conv.conversationId, turnId: turn.turnId,
      before: turn.review?.before, after: turn.review?.after, check,
    }) };
  }

  _signAndCheckTurn(payload) {
    const expected = this._sha256(payload);
    const receipt = this._signStructuredReceipt(payload);
    const check = this._checkLocalReceipt(receipt);
    if (!check.valid) return { receipt, check };
    // The SDK adds issuance metadata. Compare every field supplied by the host.
    const signed = Object.fromEntries(Object.keys(payload).map(key => [key, receipt.core[key]]));
    if (this._sha256(signed) !== expected) {
      return { receipt, check: { valid: false, code: 'RECEIPT_BINDING_MISMATCH', reason: 'Signed receipt does not match this turn.' } };
    }
    return { receipt, check };
  }

  /** Awaited before the receipt check, so nothing changes between that check and the use of its answer. */
  _digestExecution(inputs, result) {
    return this.sdkModule.digestExecution({ inputs, output: result?.output, stepOutputs: result?.stepOutputs });
  }

  _checkExecutionReceipt(result, { prompt, inputs, capability, scope, target, requestedId, resolution, digests }) {
    const check = this.sdkModule.verifyExecutionResult(this.runtime, result, {
      intent: prompt, inputs, capabilityId: requestedId ?? capability?.capabilityId,
      authority: { scope, maxScope: scope }, targetEntity: target,
    }, digests);
    if (!check.valid) return check;
    const core = result.receipt.core;
    if (result.ok && (core.capabilityId !== (capability?.capabilityId ?? null) ||
        core.capabilityVersion !== (capability?.version ?? null))) {
      return { valid: false, code: 'RECEIPT_BINDING_MISMATCH', reason: 'Signed capability does not match the selected version.' };
    }
    if (result.ok && capability) {
      // Execution yields. Approval, source, or a dependency may have changed
      // while the runtime was producing the signed receipt.
      const current = this.#verifyExecutionPlan(resolution ?? { capability });
      if (!current.ok) return { valid: false, code: current.code, reason: current.reason };
      const assuranceClass = mapInternalAssuranceToClass(core.assuranceTier, {
        isUnprovedComposition: core.decision === 'RESOLVE_PIPELINE',
      });
      if (core.status !== 'EXECUTED' || core.metrics?.deterministic !== true ||
          core.metrics.modelInvoked !== false || core.metrics.tokensUsed !== 0 ||
          !this.sdkModule.hasVerifiedStepAssurance(core.assuranceTier)) {
        return { valid: false, code: 'UNVERIFIED_REUSE', reason: 'Missing deterministic execution or capability assurance.' };
      }
      const file = this.#liveAdmissions.get(capability)?.fileBinding;
      if (file && !checkSavedAnswer(this.workspaceRoot, file, inputs, result.output)) {
        return { valid: false, code: 'SOURCE_RESULT_MISMATCH',
          reason: 'Could not reproduce the Wasm result from the reviewed source and these inputs.' };
      }
      return { ...check, assuranceClass, sourceChecked: Boolean(file) };
    }
    return check;
  }

  _detectExecutionOutputTamper(execRes) {
    const out = execRes?.ok === false ? execRes : execRes?.output;
    if (out && typeof out === 'object' && !Array.isArray(out) && out.ok === false && typeof out.code === 'string') {
      const isIntegrityFailure = /TAMPER|DIGEST|SIGNATURE|HASH|CORRUPT|INTEGRITY/i.test(out.code);
      return {
        failed: true,
        isIntegrityFailure,
        code: out.code,
        reason: out.reason || `Capability execution failed (${out.code}).`,
      };
    }
    return { failed: false, isIntegrityFailure: false, code: null, reason: null };
  }

  /**
   * Registers a repository project baseline, contracts, and Ability Packs as
   * persistent entities in `@islx/state-runtime`, and updates 6-axis Sentinel bindings.
   */
  async openProject(repoPath, options = {}) {
    await this.init();
    if (this.#openingProject || this.#activeTurns > 0) {
      return { ok: false, code: 'WORKSPACE_BUSY', reason: 'Finish the active turn or project change before switching repositories.' };
    }
    const root = resolve(String(repoPath || this.workspaceRoot).replace(/^~(?=\/|$)/, homedir()));
    // A folder that moved must not open as an empty project under its old name.
    if (repoPath && !statSync(root, { throwIfNoEntry: false })?.isDirectory()) {
      return { ok: false, code: 'PROJECT_NOT_FOUND', reason: 'That folder is not there. It may have been moved, renamed or deleted.' };
    }
    this.#openingProject = true;
    try {
      return await this.#bindProject(root, options);
    } finally {
      this.#openingProject = false;
    }
  }

  async #bindProject(resolvedRoot, options) {
    // Reopening the same checkout also replaces the project lease.
    this.#repairLab?.setEnabled(false);
    this.#repairLab = null;
    this.#abstractions = new AbstractionObserver();
    this.workspaceRoot = resolvedRoot;

    this.flowAuthority.setWorkspaceRoot(resolvedRoot);
    this.recoveryEngine.setWorkspaceRoot(resolvedRoot);
    this.flywheel.setWorkspaceRoot(resolvedRoot);
    for (const conv of this.conversations.values()) {
      const session = this.sessionManager.sessions.get(conv.conversationId);
      if (session && conv.projectRoot === resolvedRoot) this.#restoreLocalFlags(conv, session);
    }
    const gitMeta = await this.sessionManager.setWorkspaceRoot(resolvedRoot);
    const active = this.conversations.get(this.activeConversationId);
    if (!active || active.projectRoot !== resolvedRoot) {
      const latest = [...this.conversations.values()]
        .filter(c => c.projectRoot === resolvedRoot && !c.archivedAt)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
      this.activeConversationId = latest?.conversationId ?? `conv_${randomUUID()}`;
      if (!latest) await this._ensureConversationRecord(this.activeConversationId);
    }

    let pkgJson = null;
    const pkgPath = join(resolvedRoot, 'package.json');
    if (existsSync(pkgPath)) {
      try {
        const st = lstatSync(pkgPath);
        if (!isDatalessStat(st)) {
          pkgJson = JSON.parse(readFileSync(pkgPath, 'utf8'));
        }
      } catch {
        pkgJson = null;
      }
    }

    const projectName = options.name || pkgJson?.name || basename(resolvedRoot);
    const projectId = options.projectId || `proj_${this._sha256(resolvedRoot).slice(0, 12)}`;

    const registeredPacks = [];
    for (const packEntry of options.abilityPacks || []) {
      const manifest =
        typeof packEntry === 'string'
          ? JSON.parse(readFileSync(packEntry, 'utf8'))
          : packEntry?.manifest || packEntry;
      const handlers = packEntry?.handlers || options.handlers || {};
      const sigs = this.runtime.capabilities.registerPack(manifest, { handlers });
      const packId = manifest.packId || manifest.name || `pack_${registeredPacks.length + 1}`;
      this._upsertWorkspaceEntity('ability_pack', packId, {
        packId,
        name: manifest.name || packId,
        version: manifest.version || '1.0.0',
        namespace: manifest.namespace || '@islx/pack',
        capabilityCount: sigs.length,
        capabilityIds: sigs.map((s) => s.capabilityId),
      });
      if (typeof this.runtime.stateRuntime?.registerDependency === 'function') {
        this.runtime.stateRuntime.registerDependency({
          fromEntity: ['project', projectId],
          toEntity: ['ability_pack', packId],
        });
      }
      registeredPacks.push({ packId, count: sigs.length, capabilities: sigs.map((s) => s.capabilityId) });
    }

    for (const capDef of options.capabilities || []) {
      this.runtime.capabilities.register(capDef, capDef.invokeFn || null);
    }

    const contracts = (options.contracts || []).map((c, idx) => {
      const contractId = c.id || c.contractId || `contract_${idx + 1}`;
      const record = {
        contractId,
        title: c.title || contractId,
        version: c.version || '1.0.0',
        invariants: c.invariants || [],
        specSha256: stableJsonHash(this._sha256.bind(this), c),
      };
      this._upsertWorkspaceEntity('contract', contractId, record, 'workspace-host', 'OBSERVED');
      if (typeof this.runtime.stateRuntime?.registerDependency === 'function') {
        this.runtime.stateRuntime.registerDependency({
          fromEntity: ['project', projectId],
          toEntity: ['contract', contractId],
        });
      }
      return record;
    });

    const contractSha256 =
      options.contractSha256 ?? (contracts.length > 0 ? stableJsonHash(this._sha256.bind(this), contracts) : null);
    const projectContractDigest = stableJsonHash(this._sha256.bind(this), contracts);
    const requirementSha256 = stableJsonHash(
      this._sha256.bind(this),
      options.requirements || pkgJson?.version || projectName,
    );
    const authorityScopeHash = stableJsonHash(this._sha256.bind(this), this.defaultAuthority);
    const dependencySliceHash = stableJsonHash(this._sha256.bind(this), registeredPacks);
    const envSchemaHash = stableJsonHash(this._sha256.bind(this), {
      node: process.version,
      platform: process.platform,
      workspaceRoot: resolvedRoot,
    });

    this.liveBindings = {
      contractSha256: options.enforceContractSha256 ? contractSha256 : null,
      requirementSha256,
      authorityScopeHash,
      dependencySliceHash,
      envSchemaHash,
      leaseExpiresAtMs: options.leaseExpiresAtMs ?? Date.now() + 86_400_000,
    };
    this.runtime.resolver.setLiveWorkspaceBindings(this.liveBindings);

    const reverified = [];
    const restore = new Set(Array.isArray(options.reverifyCapabilities) ? options.reverifyCapabilities : []);
    const records = this.#admissionLedgerValid() ? savedRecords(this) : [];
    if (this.options.reverifySavedOnOpen) {
      for (const item of records) {
        if (!item.active && item.expiresAtMs > Date.now()) restore.add(item.capabilityId);
      }
    }
    if (restore.size) {
      const byId = new Map(records.map((item) => [item.capabilityId, item]));
      const ordered = [];
      const visited = new Set();
      const visit = (id) => {
        if (typeof id !== 'string' || visited.has(id) || !restore.has(id)) return;
        visited.add(id);
        for (const partId of byId.get(id)?.parts ?? []) visit(partId);
        ordered.push(id);
      };
      for (const id of restore) visit(id);
      for (const id of ordered) {
        reverified.push({ capabilityId: id, ...await this.reverifyCapability(id) });
      }
    }
    this.#restoreObservations(this.activeConversationId);
    const projectRecord = {
      projectId,
      name: projectName,
      repoPath: resolvedRoot,
      rootPath: resolvedRoot,
      packageVersion: pkgJson?.version || null,
      branch: options.branch || gitMeta?.branch || 'main',
      headCommit: gitMeta?.headCommit || null,
      isGitRepo: Boolean(gitMeta?.isGitRepo),
      contractsCount: contracts.length,
      abilityPacksCount: registeredPacks.length,
      capabilitiesCount: this.runtime.capabilities.size().uniqueCapabilities,
      liveBindings: {
        ...this.liveBindings,
        contractSha256: contractSha256 ?? projectContractDigest,
      },
      openedAt: new Date().toISOString(),
    };
    this.project = projectRecord;

    const upsertRes = this._upsertWorkspaceEntity('project', projectId, projectRecord);

    this._upsertWorkspaceEntity(
      'repo',
      projectId,
      {
        projectId,
        name: projectName,
        repoRoot: resolvedRoot,
        workspaceRoot: resolvedRoot,
        status: 'opened',
        branch: projectRecord.branch,
        includeTests: options.includeTests !== false,
      },
      'workspace-host',
      'OBSERVED',
    );

    let reflexExecutions = [];
    if (
      options.waitForReflexes !== false &&
      this.runtime.reflexes &&
      typeof this.runtime.reflexes.waitForIdle === 'function'
    ) {
      await this.runtime.reflexes.waitForIdle();
      reflexExecutions = this.runtime.reflexes.executions?.() || [];
    }

    const ecosystem = this.runtime.ecosystem?.getInventory?.() || null;
    this._emit({ type: 'project_opened', project: projectRecord, contracts, abilityPacks: registeredPacks, ecosystem });
    this.eventStream.emit(
      'session_updated',
      { action: 'project_opened', project: projectRecord },
      { conversationId: this.activeConversationId },
    );

    return {
      ok: true,
      project: projectRecord,
      contracts,
      abilityPacks: registeredPacks,
      ecosystem,
      reflexExecutions,
      reverified,
      stateSeq: upsertRes?.seq ?? null,
      rootStateHash: this.runtime.stateRuntime?.getRootStateHash?.() ?? null,
    };
  }

  /**
   * Canonical Singularity Conversational Execution Pipeline (`submitConversationTurn`).
   *
   * Routes every user turn through ONE deterministic lifecycle:
   *   RECEIVED -> RESOLVING -> AUTHORITY_EVALUATION -> AWAITING_APPROVAL/EXECUTING -> VERIFYING -> TERMINAL
   * across Paths A (`VERIFIED_DIRECT`), B (`VERIFIED_COMPOSITION`), C (`HYBRID_EXECUTION`),
   * D (`PERSISTENT_CODING`), and E (`CLARIFICATION_OR_ABSTENTION`).
   */
  #pendingRetries = new Set();
  /** Turns that reached the session manager, which runs the queue when they end. */
  #dispatched = new WeakSet();

  async submitConversationTurn(input = {}) {
    if (this.#closing) return { ok: false, code: 'HOST_CLOSED', reason: 'SkimpCode is quitting.' };
    const turn = this.#submitTurn(input);
    this.#turns.add(turn);
    try {
      return await turn;
    } finally {
      this.#turns.delete(turn);
    }
  }

  async #submitTurn(input) {
    await this.init();
    if (this.#openingProject) return { ok: false, code: 'WORKSPACE_BUSY', reason: 'Wait for the project to finish opening.' };
    const retryId = (input.takeover ?? input.retryOf)?.turnId;
    if (retryId && this.#pendingRetries.has(retryId)) {
      return { ok: false, code: 'STALE_TAKEOVER', reason: 'Another retry is already running.' };
    }
    if (retryId) this.#pendingRetries.add(retryId);
    this.#activeTurns++;
    try {
      const result = await this.#executeConversationTurn(input);
      // Not awaited: the caller's turn is over, whatever the host does about it next.
      if (!input.customRunner && result?.turn?.lifecycleState === REQUEST_LIFECYCLE_STATES.FAILED) {
        this.options.onTurnFailed?.(result.turn.conversationId, result.turn);
      }
      return result;
    } finally {
      if (retryId) this.#pendingRetries.delete(retryId);
      const ended = this.#running.get(input);
      this.#running.delete(input);
      this.#activeTurns--;
      if (ended && !this.#dispatched.has(input)) this.#runStranded(ended.conversationId);
    }
  }

  #isRunning(conversationId) {
    return [...this.#running.values()].some((turn) => turn.conversationId === conversationId);
  }

  /** Runs what was queued behind a turn that ended before its agent started (it asked a question, or needs approval). */
  #runStranded(conversationId) {
    const session = this.sessionManager.sessions.get(conversationId);
    if (this.#closing || !session || session.activeRun || this.#isRunning(conversationId)) return;
    const next = session.pendingQueue.shift();
    if (next) void this.submitConversationTurn({ [queuedTurn]: true, conversationId, prompt: next.prompt }).catch(() => undefined);
  }

  isBusy(conversationId) {
    const session = this.sessionManager.sessions.get(conversationId);
    return Boolean(session?.activeRun || session?.pendingQueue?.length);
  }

  /** Paths a turn changed, from the snapshots around it; empty outside a git repository. */
  async changedFiles({ review }) {
    return review ? (await diffTrees(this.workspaceRoot, review.before, review.after)).map((c) => c.path) : [];
  }

  async #executeConversationTurn(input) {
    const submitted = input;
    const workspaceNamespaceHash = this.flywheel.workspaceNamespaceHash;
    const workspaceChanged = () => workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash;
    const staleWorkspace = { valid: false, code: 'WORKSPACE_CHANGED', reason: 'Workspace changed during execution.' };
    const tWall0 = performance.now();
    const cpuStart = process.cpuUsage();

    const conversationId = input.conversationId || this.activeConversationId || 'conv_main';
    const observation = this.#beginObservation(input, conversationId, 'turn');
    const existing = this.conversations.get(conversationId);
    const priorTurn = !input[queuedTurn] && existing?.turns.at(-1);
    if (existing && existing.projectRoot !== this.workspaceRoot) {
      return { ok: false, status: 'AUTHORITY_DENIED', code: 'CONVERSATION_WORKSPACE_MISMATCH',
        reason: 'Open this conversation’s repository before continuing.' };
    }
    const { conv, session } = await this._ensureConversationRecord(conversationId);
    const needsSeat = () => this.options.skimmerExclusive && typeof this.options.skimmerSeat === 'function' &&
      (session.providerId === 'skimmer' || session.providerId === 'bloody-skimmer' || (input.customRunner && input.customRunner === this.options.buildApp)) &&
      !this.options.skimmerSeat();
    // The seat is remembered from the last look, and they may have signed in or paid since. Asked here, before the checks below, so none of them goes stale.
    const seatProblem = needsSeat() ? await this.options.skimmerSeatProblem?.() : null;
    if (workspaceChanged()) return { ok: false, status: 'UNVERIFIED', ...staleWorkspace };
    if (conv.archivedAt) {
      return { ok: false, code: 'CONVERSATION_ARCHIVED', reason: 'Restore this conversation before sending a message.' };
    }
    const retry = input.takeover ?? input.retryOf;
    const last = conv.turns.at(-1);
    if (retry && (!last || last.turnId !== retry.turnId || last.lifecycleState !== 'FAILED' || last.localOnly ||
        last.prompt !== input.prompt || session.providerId !== retry.providerId || session.modelId !== retry.modelId ||
        (input.retryOf && (last.requestId !== retry.requestId || session.sessionId !== retry.sessionId)) ||
        this.isBusy(conversationId))) {
      return { ok: false, code: 'STALE_TAKEOVER', reason: 'Conversation changed before the retry.' };
    }
    if (!input.background) this.activeConversationId = conversationId;
    const turnProviderId = session.providerId;
    const turnModelId = session.modelId;
    const turnOwner = session.resumeOwner;
    const isSkimmer = !input.customRunner && (turnProviderId === 'skimmer' || turnProviderId === 'bloody-skimmer');
    // Checked here, not in the composer: whatever a window asks for, only Skimmer builds from an ISL contract.
    if (this.options.skimmerExclusive && turnProviderId !== 'skimmer' && input.customRunner && input.customRunner === this.options.buildApp) {
      return { ok: false, code: 'SKIMMER_REQUIRED', reason: 'Only Agent SKIM1.0 can build a full-stack app. Switch this thread to Agent SKIM1.0 and try again.' };
    }
    if (needsSeat()) {
      return {
        ok: false,
        code: 'SKIMMER_SUBSCRIPTION_REQUIRED',
        reason: seatProblem ||
          (input.customRunner === this.options.buildApp
            ? 'Building full-stack apps with ISL requires Agent SKIM1.0. Sign in or subscribe in Settings › Billing & plan.'
            : session.providerId === 'bloody-skimmer'
              ? 'Bloody SKIM1.0 requires a paid Agent SKIM1.0 subscription. Sign in or subscribe in Settings › Billing & plan.'
              : 'Agent SKIM1.0 requires an active subscription. Sign in or subscribe in Settings › Billing & plan.'),
      };
    }

    const prompt = String(input.prompt ?? input.intent ?? '').trim();
    const actor = input.actor || this.defaultAuthority?.actor || 'workspace-user';
    const isApprovalResumption = Boolean(input._resumingFromApproval && input._existingTurnId);

    let lifecycleRecord;
    let requestId;

    if (isApprovalResumption) {
      requestId = input.requestId;
      lifecycleRecord = this.lifecycleTracker.get(requestId);
    } else {
      const begun = this.lifecycleTracker.begin({
        requestId: input.requestId || null,
        idempotencyKey: input.idempotencyKey || null,
        conversationId,
        sessionId: session.sessionId,
        prompt,
        actor,
      });

      if (begun.duplicate) {
        const existingTurn = conv.turns.find((t) => t.requestId === begun.record.requestId) || null;
        return {
          ok: false,
          duplicate: true,
          status: 'DUPLICATE_IGNORED',
          code: 'DUPLICATE_REQUEST_ID',
          reason: `Request "${begun.record.requestId}" was already submitted (${begun.record.state}) and will not execute twice.`,
          requestId: begun.record.requestId,
          conversationId,
          lifecycle: begun.record,
          turn: existingTurn,
        };
      }

      lifecycleRecord = begun.record;
      requestId = lifecycleRecord.requestId;
      this.eventStream.emit(
        'request_lifecycle',
        {
          requestId,
          conversationId,
          fromState: null,
          state: REQUEST_LIFECYCLE_STATES.RECEIVED,
          detail: 'Turn received by canonical Singularity pipeline',
        },
        { requestId, conversationId },
      );
    }

    // Decide before appendMessage can ask an external model for a title.
    const bound = bindLocalRequest(this, input, prompt);
    const localCheck = this.#localCheckId(prompt, bound);
    const localOnly = Boolean(bound.capabilityId || bound.issue || localCheck);
    if (bound.capabilityId) input = { ...input, ...bound };
    const turnId = input._existingTurnId || `turn_${++this._seqCounter}_${requestId.slice(-8)}`;
    if (!isApprovalResumption) {
      this.#running.set(submitted, {
        turnId, requestId, conversationId, prompt, localOnly, assistantText: '',
        lifecycleState: REQUEST_LIFECYCLE_STATES.EXECUTING, assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        providerId: turnProviderId, modelId: turnModelId,
        createdAt: lifecycleRecord.createdAt, updatedAt: lifecycleRecord.createdAt,
      });
      this._scheduleConversationSave();
      this.sessionManager.appendMessage(session, {
        role: 'user',
        localOnly,
        requestId,
        turnId,
        text: prompt,
      });
      // On disk before the agent starts: if the app is killed now, the request comes back (#reviveLostTurns).
      this._scheduleConversationSave();
    }

    // What the scope guard did after the agent ran (reverted files, test-tampering signals); see scope-guard.mjs.
    let scopeGuard = null;
    // Before/after snapshots of this turn, for the intent-ordered review (turn-review.mjs).
    let review = null;
    let pairEvidence;
    let savedUseHash;
    let repairObservationHash;
    let nativeAttempt;
    const finalizeTurnRecord = (turnData, editedFunctions = [], learnedRepair = null) => {
      const existingIdx = conv.turns.findIndex((t) => t.turnId === turnId);
      const mergedTurn = {
        ...(existingIdx >= 0 ? conv.turns[existingIdx] : {}),
        turnId,
        requestId,
        conversationId,
        prompt,
        fabricatedTokens: false,
        updatedAt: new Date().toISOString(),
        // Stamp who answered: a conversation can hop between agents turn by turn.
        providerId: turnProviderId,
        modelId: turnModelId,
        ...turnData,
        ...(localCheck ? { localCheck, providerId: 'local-intelligent', modelId: null, executedModelId: null } : {}),
        localOnly,
        ...(scopeGuard ? { scopeGuard } : {}),
        ...(review ? { review } : {}),
      };
      if (existingIdx >= 0) {
        conv.turns[existingIdx] = mergedTurn;
      } else {
        conv.turns.push(mergedTurn);
      }
      conv.updatedAt = mergedTurn.updatedAt;
      if (mergedTurn.checkpointId && !conv.checkpointIds.includes(mergedTurn.checkpointId)) {
        conv.checkpointIds.push(mergedTurn.checkpointId);
      }
      if (mergedTurn.assistantText && mergedTurn.lifecycleState !== REQUEST_LIFECYCLE_STATES.AWAITING_APPROVAL) {
        this.sessionManager.appendMessage(session, {
          role: 'assistant',
          localOnly,
          requestId,
          turnId,
          text: mergedTurn.assistantText,
          providerId: mergedTurn.providerId,
          executionPath: mergedTurn.executionPath,
          assuranceClass: mergedTurn.assuranceClass,
          checkpointId: mergedTurn.checkpointId || null,
          receiptId: mergedTurn.receipt?.receiptId || null,
        });
      }
      this._persistConversationEntity(conv, session);
      const nativeHistory = nativeEditMarker(this, conv, mergedTurn, nativeAttempt);
      const measured = mergedTurn.receiptVerified && mergedTurn.lifecycleState === 'COMPLETED' &&
        (mergedTurn.routeTier === 'zero_token_wasm' || mergedTurn.capital?.kind === 'model_assisted' || mergedTurn.savings);
      if (measured) this.#measured.add(mergedTurn);
      if (nativeAttempt || mergedTurn.modifiedFiles?.length || mergedTurn.checkpointId)
        rememberEdit(session, localOnly ? null : nativeHistory, mergedTurn.verification?.nativeEdits, nativeAttempt?.physicalRoot);
      this._upsertWorkspaceEntity(
        'turn',
        turnId,
        {
          turnId,
          requestId,
          conversationId,
          prompt,
          status: mergedTurn.status,
          lifecycleState: mergedTurn.lifecycleState,
          executionPath: mergedTurn.executionPath,
          assuranceClass: mergedTurn.assuranceClass,
          capabilityId: mergedTurn.capabilityId || null,
          checkpointId: mergedTurn.checkpointId || null,
          tokensUsed: mergedTurn.tokensUsed ?? 0,
          latencyMs: mergedTurn.timingsMs?.totalWallMs ?? 0,
          ...pairEvidence,
          ...(measured ? { turnEvidenceHash: turnEvidenceHash(this, conv, mergedTurn) } : {}),
          ...(savedUseHash ? { savedUseHash } : {}),
          ...(repairObservationHash ? { repairObservationHash } : {}),
          ...(nativeHistory ? { nativeHistory } : {}),
          ...(editedFunctions.length ? { editedFunctions, editReceipt: turnData.receipt } : {}),
          ...(learnedRepair ? { learnedRepair } : {}),
          ...(mergedTurn.verification?.nativeEdits ? {
            nativeEdits: mergedTurn.verification.nativeEdits,
            executedModelId: mergedTurn.executedModelId,
            repairBinding: mergedTurn.repairBinding ?? null,
            repairEvidence: mergedTurn.repairEvidence ?? null,
            repairExpiresAtMs: mergedTurn.repairExpiresAtMs ?? null,
          } : {}),
        },
        actor,
        localCheck === 'ts-callers' ? 'OBSERVED'
          : mergedTurn.assuranceClass === ASSURANCE_CLASSES.FORMALLY_PROVEN ? 'SMT_PROVED'
          : mergedTurn.assuranceClass === ASSURANCE_CLASSES.UNVERIFIED ? 'OBSERVED' : 'CONTRACT_VERIFIED',
      );
      return mergedTurn;
    };

    // ── 1. Scan referenced files & untrusted tool/external inputs for prompt injection BEFORE routing/authority ──
    const tBind0 = performance.now();
    const context = extractStructuredIntentContext(prompt);
    let taintedContext = Boolean(input.taintedContext);
    let taintReason = input.taintReason || null;

    if (Array.isArray(input.toolOutputs)) {
      for (const toolOut of input.toolOutputs) {
        const scan = inspectUntrustedContentForInjection(
          typeof toolOut === 'string' ? toolOut : JSON.stringify(toolOut),
          'tool_output',
        );
        if (scan.injectionDetected) {
          taintedContext = true;
          taintReason = `Prompt-injection directive (${scan.matchedRules.join(', ')}) detected in tool output.`;
        }
      }
    }
    if (input.untrustedContent) {
      const scan = inspectUntrustedContentForInjection(input.untrustedContent, 'untrusted_input');
      if (scan.injectionDetected) {
        taintedContext = true;
        taintReason = `Prompt-injection directive (${scan.matchedRules.join(', ')}) detected in untrusted content.`;
      }
    }
    for (const ref of localCheck || bound.issue ? [] : context.fileRefs.slice(0, 8)) {
      const contained = resolveContainedWorkspacePath(this.workspaceRoot, ref);
      if (contained.inside && contained.absPath && existsSync(contained.absPath)) {
        try {
          const st = lstatSync(contained.absPath);
          if (st.isFile() && !st.isSymbolicLink() && !isDatalessStat(st) && st.size <= 256_000) {
            const rawText = readFileSync(contained.absPath, 'utf8');
            const scan = inspectUntrustedContentForInjection(rawText, `file:${contained.relPath}`);
            if (scan.injectionDetected) {
              taintedContext = true;
              taintReason = `Prompt-injection directive (${scan.matchedRules.join(', ')}) detected in ${contained.relPath}.`;
            }
          }
        } catch {
          // Handled during session read boundary
        }
      }
    }
    const inputBindingMs = Number((performance.now() - tBind0).toFixed(4));

    if (!isApprovalResumption) {
      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.RESOLVING, {
        detail: 'Resolving execution path over @islx/capability-resolver',
        prompt, localOnly,
        timingsPatch: { inputBindingMs },
      });
    }

    // ── 2. Conversational Undo / Rollback Intent Handling ──
    if (
      !isApprovalResumption &&
      context.undoTurnsBack !== null &&
      !input.proposedEdits &&
      !input.proposedDeletions &&
      !input.capabilityId && !bound.issue && !localCheck
    ) {
      const targetCkpt = this.recoveryEngine.findCheckpointByTurnOffset(conversationId, context.undoTurnsBack);
      if (!targetCkpt) {
        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.CLARIFICATION_REQUIRED, {
          executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: 'No committed checkpoint available at requested undo offset',
          timingsPatch: { totalWallMs },
        });
        const clarification = {
          code: 'NO_CHECKPOINT_TO_UNDO',
          question: 'There are no committed file changes in this conversation at that turn offset to undo.',
          missingFields: [],
          candidates: [],
        };
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'CLARIFICATION_REQUIRED',
          lifecycleState: lc.state,
          executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          clarification,
          assistantText: clarification.question,
          tokensUsed: 0,
          timingsMs: lc.timingsMs,
        });
        this.eventStream.emit('execution_completed', { turn, lifecycle: lc }, { requestId, conversationId });
        this.eventStream.emit('turn_completed', { turn, lifecycle: lc }, { requestId, conversationId });
        return {
          ok: false,
          status: 'CLARIFICATION_REQUIRED',
          code: 'NO_CHECKPOINT_TO_UNDO',
          executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
          clarification,
          turn,
          lifecycle: lc,
        };
      }

      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AUTHORITY_EVALUATION, {
        executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
        detail: `Previewing conflict-aware rollback for checkpoint ${targetCkpt.checkpointId}`,
      });

      const preview = this.recoveryEngine.previewRollback(targetCkpt.checkpointId);
      if (!preview.ok || !preview.canRollback) {
        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.ABSTAINED, {
          executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: 'Rollback halted safely due to overlapping file edits',
          timingsPatch: { totalWallMs },
        });
        const reason = preview.reason || `Halted rollback of ${targetCkpt.checkpointId} to protect conflicting edits on disk.`;
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'ROLLBACK_CONFLICT_BLOCKED',
          lifecycleState: lc.state,
          executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          checkpointId: targetCkpt.checkpointId,
          rollbackPreview: preview,
          assistantText: reason,
          tokensUsed: 0,
          timingsMs: lc.timingsMs,
        });
        this.eventStream.emit('execution_completed', { turn, lifecycle: lc }, { requestId, conversationId });
        this.eventStream.emit('turn_completed', { turn, lifecycle: lc }, { requestId, conversationId });
        return {
          ok: false,
          status: 'ROLLBACK_CONFLICT_BLOCKED',
          code: 'ROLLBACK_CONFLICT_BLOCKED',
          reason,
          preview,
          turn,
          lifecycle: lc,
        };
      }

      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.EXECUTING, {
        detail: `Applying non-destructive rollback for ${targetCkpt.checkpointId}`,
      });
      const rbExec0 = performance.now();
      const rbRes = this.executeCheckpointRollback(targetCkpt.checkpointId, { actor, conversationId });
      const executionMs = Number((performance.now() - rbExec0).toFixed(4));

      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.VERIFYING, {
        detail: 'Verifying Ed25519 rollback receipt',
        timingsPatch: { executionMs },
      });
      const verify0 = performance.now();
      const receiptCheck = this.verifyReceipt(rbRes.receipt);
      const verificationMs = Number((performance.now() - verify0).toFixed(4));
      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));

      const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.COMPLETED, {
        executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
        assuranceClass: ASSURANCE_CLASSES.BOUNDED_VERIFICATION,
        detail: `Rolled back ${rbRes.restoredFiles.length} file(s)`,
        timingsPatch: { verificationMs, totalWallMs },
        provenancePatch: {
          checkpointId: targetCkpt.checkpointId,
          receiptId: rbRes.receipt?.receiptId || null,
          receiptHash: rbRes.receipt?.coreSha256 || null,
        },
      });

      const limitationNote =
        rbRes.nonReversibleExternalEffects?.length > 0
          ? ` Note: non-reversible external effects were NOT undone (${rbRes.nonReversibleExternalEffects.join(', ')}).`
          : '';
      const assistantText = `Restored ${rbRes.restoredFiles.map((f) => `\`${f.relPath}\``).join(', ')} from checkpoint \`${targetCkpt.checkpointId}\`.${limitationNote}`;

      const turn = finalizeTurnRecord({
        createdAt: lc.createdAt,
        completedAt: lc.completedAt,
        status: 'ROLLED_BACK',
        lifecycleState: lc.state,
        executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
        assuranceClass: ASSURANCE_CLASSES.BOUNDED_VERIFICATION,
        checkpointId: targetCkpt.checkpointId,
        rollbackId: rbRes.rollbackId,
        rollback: rbRes,
        receipt: rbRes.receipt,
        receiptVerified: Boolean(receiptCheck?.valid),
        assistantText,
        tokensUsed: 0,
        timingsMs: lc.timingsMs,
      });
      this.eventStream.emit('execution_completed', { turn, lifecycle: lc, receipt: rbRes.receipt }, { requestId, conversationId });
      this.eventStream.emit('turn_completed', { turn, lifecycle: lc, receipt: rbRes.receipt }, { requestId, conversationId });

      return {
        ok: true,
        status: 'ROLLED_BACK',
        executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
        assuranceClass: ASSURANCE_CLASSES.BOUNDED_VERIFICATION,
        rollback: rbRes,
        receipt: rbRes.receipt,
        receiptVerified: Boolean(receiptCheck?.valid),
        turn,
        lifecycle: lc,
      };
    }

    // ── 3. Route across Paths A–E over `@islx/capability-resolver` ──
    const callerScope = input.authorityScope || input.authority?.scope || this.defaultAuthority?.scope || 'read_only';
    const effectiveGrant = input.approvalGrant ?? input.authority?.approvalGrant ?? null;
    const effectiveAuthority = {
      ...this.defaultAuthority,
      ...(input.authority || {}),
      scope: callerScope,
      maxScope: callerScope,
      approvalGrant: effectiveGrant,
    };

    const hasExplicitRepoMutation =
      (Array.isArray(input.proposedEdits) && input.proposedEdits.length > 0) ||
      (Array.isArray(input.proposedDeletions) && input.proposedDeletions.length > 0) ||
      Boolean(input.proposedCommand) ||
      Boolean(input.proposedEgressUrl) ||
      input.executionMode === 'isolated';

    if (localCheck && !bound.issue) {
      if (hasExplicitRepoMutation || input.externalSideEffects?.length || input.subCapabilityId ||
          input.customRunner || input.candidateCapability || input.inputs || context.undoTurnsBack !== null) {
        bound.issue = { code: 'CONFLICTING_REQUEST', reason: 'Run local checks separately from other operations.' };
      } else if (taintedContext || !(SCOPE_RANK[callerScope] >= SCOPE_RANK.read_only)) {
        bound.issue = { code: 'AUTHORITY_SCOPE_NOT_ALLOWLISTED', reason: 'Local checks require trusted read access.' };
      } else {
        const access = this.flowAuthority.evaluateBoundary({
          operation: 'capability.execute', targetResource: localCheck, capabilityId: localCheck,
          requiredScope: 'read_only', requestId, conversationId, actor, consumeGrant: false,
        });
        if (!access.allowed) bound.issue = { code: access.code, reason: access.reason };
      }
    }
    const routed = routeConversation({
      bindingIssue: bound.issue,
      strictLocal: bound.strictLocal,
      resolver: this.runtime.resolver,
      prompt,
      capabilityId: input.capabilityId || null,
      versionRange: input.versionRange || '*',
      explicitInputs: input.inputs ?? null,
      expectedOutput: input.expectedOutput ?? null,
      authority: effectiveAuthority,
      domain: input.domain || (bound.strictLocal ? null : context.domain) || null,
      preferredModelTier: input.preferredModelTier || 'auto',
      executionModeOverride: input.executionMode || null,
      nowMs: input.nowMs ?? Date.now(),
    }, localCheck);

    // Enforce cross-workspace namespace isolation even when Sentinel bindings also invalidated the capability!
    const candidateCapIdForIsolation = this._foreignCapability(routed.resolution, input.capabilityId, input.subCapabilityId);
    if (candidateCapIdForIsolation) {
      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AUTHORITY_EVALUATION, {
        executionPath: EXECUTION_PATHS.VERIFIED_DIRECT,
        detail: `Checking workspace namespace isolation for ${candidateCapIdForIsolation}`,
        timingsPatch: { lookupMs: routed.lookupMs },
      });
      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
      const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.ABSTAINED, {
        executionPath: EXECUTION_PATHS.VERIFIED_DIRECT,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        detail: 'Blocked cross-workspace private capability invocation',
        timingsPatch: { totalWallMs },
      });
      const reason = `Workspace-local capability "${candidateCapIdForIsolation}" is isolated to its origin workspace namespace.`;
      const turn = finalizeTurnRecord({
        createdAt: lc.createdAt,
        completedAt: lc.completedAt,
        status: 'AUTHORITY_DENIED',
        code: 'CROSS_WORKSPACE_CAPABILITY_ISOLATED',
        lifecycleState: lc.state,
        executionPath: EXECUTION_PATHS.VERIFIED_DIRECT,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        capabilityId: candidateCapIdForIsolation,
        assistantText: reason,
        tokensUsed: 0,
        timingsMs: lc.timingsMs,
      });
      this.eventStream.emit('execution_completed', { turn, lifecycle: lc }, { requestId, conversationId });
      this.eventStream.emit('turn_completed', { turn, lifecycle: lc }, { requestId, conversationId });
      return {
        ok: false,
        status: 'AUTHORITY_DENIED',
        code: 'CROSS_WORKSPACE_CAPABILITY_ISOLATED',
        reason,
        executionPath: EXECUTION_PATHS.VERIFIED_DIRECT,
        turn,
        lifecycle: lc,
      };
    }

    // With an agent in the conversation, SkimpCode runs a capability by itself only when it is sure, and
    // leaves a request it can't place to the agent instead of asking the user. Policy vetoes still stop.
    const routedCode = routed.clarification?.code || routed.resolution?.code || null;
    // ISLX belongs to Skimmer (owner): another agent gets the request itself. One the user picked (/exo.…, /workspace.…) still runs.
    const picked = /^(?:\[Execution Mode:[^\]\r\n]+\]\s*)?\//i.test(prompt);
    const stripIslx = Boolean(this.options.skimmerExclusive && !isSkimmer && !LOCAL_PROVIDERS.has(turnProviderId));
    const leaveToAgent =
      !LOCAL_PROVIDERS.has(turnProviderId) && !input.capabilityId && !bound.issue &&
      ((stripIslx && !picked && !vetoesAgent(routedCode)) ||
        (!INPUT_ABSTAIN_CODES.has(routedCode) &&
          ((routed.executionPath === EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION && !vetoesAgent(routedCode)) ||
            ((routed.executionPath === EXECUTION_PATHS.VERIFIED_DIRECT || routed.executionPath === EXECUTION_PATHS.VERIFIED_COMPOSITION) &&
              Number(routed.resolution?.confidence ?? 0) < AGENT_AUTORUN_CONFIDENCE))));

    const effectivePath =
      leaveToAgent ||
      (hasExplicitRepoMutation &&
        routed.executionPath !== EXECUTION_PATHS.VERIFIED_DIRECT &&
        routed.executionPath !== EXECUTION_PATHS.VERIFIED_COMPOSITION &&
        routed.executionPath !== EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION)
        ? EXECUTION_PATHS.PERSISTENT_CODING
        : routed.executionPath;

    const routePayload = {
      requestId,
      conversationId,
      executionPath: effectivePath,
      routeTier: routed.routeTier,
      sessionMode: routed.sessionMode,
      decision: routed.resolution?.decision || null,
      code: routed.resolution?.code || null,
      capabilityId: routed.resolution?.capability?.capabilityId || null,
      lookupMs: routed.lookupMs,
    };
    this.eventStream.emit('capability_resolution', routePayload, { requestId, conversationId });
    this.eventStream.emit('route_decision', routePayload, { requestId, conversationId });

    // ── Path E: Clarification or Abstention (0 false executions!) ──
    if (effectivePath === EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION) {
      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
      const code = routed.clarification?.code || routed.resolution?.code || 'ABSTAINED';
      const terminalState = HARD_VETO_ABSTAIN_CODES.has(code)
        ? REQUEST_LIFECYCLE_STATES.ABSTAINED
        : REQUEST_LIFECYCLE_STATES.CLARIFICATION_REQUIRED;

      const lc = this._transitionLifecycle(requestId, terminalState, {
        executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        detail: routed.clarification?.question || routed.resolution?.reason || code,
        timingsPatch: { lookupMs: routed.lookupMs, totalWallMs },
      });

      const turn = finalizeTurnRecord({
        createdAt: lc.createdAt,
        completedAt: lc.completedAt,
        status: terminalState,
        code,
        lifecycleState: lc.state,
        executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        clarification: routed.clarification,
        assistantText: routed.clarification?.question || routed.resolution?.reason || 'Clarification required before execution.',
        tokensUsed: 0,
        timingsMs: lc.timingsMs,
      });
      this.eventStream.emit('execution_completed', { turn, lifecycle: lc }, { requestId, conversationId });
      this.eventStream.emit('turn_completed', { turn, lifecycle: lc }, { requestId, conversationId });

      return {
        ok: false,
        status: terminalState,
        code,
        reason: routed.clarification?.question || routed.resolution?.reason || null,
        executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        clarification: routed.clarification,
        resolution: routed.resolution,
        turn,
        lifecycle: lc,
        metrics: {
          latencyMs: totalWallMs,
          lookupMs: routed.lookupMs,
          tokensUsed: 0,
          fabricatedTokens: false,
          modelInvoked: false,
          deterministic: false,
        },
      };
    }

    // ── Paths A & B: Verified Direct Capability & Verified DAG Composition ──
    if (
      effectivePath === EXECUTION_PATHS.VERIFIED_DIRECT ||
      effectivePath === EXECUTION_PATHS.VERIFIED_COMPOSITION
    ) {
      const cap = routed.resolution.capability;

      if (!isApprovalResumption) {
        this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AUTHORITY_EVALUATION, {
          executionPath: effectivePath,
          detail: `Evaluating authority & provenance for ${cap.key}`,
          timingsPatch: { lookupMs: routed.lookupMs },
          provenancePatch: {
            capabilityId: cap.capabilityId,
            capabilityVersion: cap.version,
          },
        });
      }

      const tAuth0 = performance.now();

      // Guard 1: Block unauthorized mid-plan capability substitution
      if (input.expectedCapabilityId && input.expectedCapabilityId !== cap.capabilityId) {
        const authorityEvalMs = Number((performance.now() - tAuth0).toFixed(4));
        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.ABSTAINED, {
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: `Blocked unauthorized capability substitution (${cap.capabilityId} != ${input.expectedCapabilityId})`,
          timingsPatch: { authorityEvalMs, totalWallMs },
        });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'AUTHORITY_DENIED',
          code: 'UNAUTHORIZED_CAPABILITY_SUBSTITUTION',
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          assistantText: `Blocked capability substitution: plan locked to "${input.expectedCapabilityId}", resolved "${cap.capabilityId}".`,
          tokensUsed: 0,
          timingsMs: lc.timingsMs,
        });
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: 'UNAUTHORIZED_CAPABILITY_SUBSTITUTION',
          reason: turn.assistantText,
          executionPath: effectivePath,
          turn,
          lifecycle: lc,
        };
      }

      // Guard 2: Pre-execution Wasm/artifact digest check
      const integrityPre = this.#verifyExecutionPlan(routed.resolution);
      if (!integrityPre.ok) {
        const authorityEvalMs = Number((performance.now() - tAuth0).toFixed(4));
        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.FAILED, {
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: integrityPre.reason,
          timingsPatch: { authorityEvalMs, totalWallMs },
        });
        this.eventStream.emit('execution_error', { code: integrityPre.code, reason: integrityPre.reason }, { requestId, conversationId });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'ARTIFACT_INTEGRITY_VIOLATION',
          code: integrityPre.code,
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          assistantText: integrityPre.reason,
          tokensUsed: 0,
          timingsMs: lc.timingsMs,
        });
        return {
          ok: false,
          status: 'ARTIFACT_INTEGRITY_VIOLATION',
          code: integrityPre.code,
          reason: integrityPre.reason,
          executionPath: effectivePath,
          turn,
          lifecycle: lc,
        };
      }

      // Guard 4: Flow Mode / Scope / Single-Use Ed25519 Grant Check
      const steps = routed.resolution.executionPlan?.steps || [cap];
      let maxRequiredScope = 'pure';
      let maxRequiredRank = 0;
      for (const s of steps) {
        const r = SCOPE_RANK[s.permissionScope] ?? 1;
        if (r > maxRequiredRank) {
          maxRequiredRank = r;
          maxRequiredScope = s.permissionScope;
        }
      }

      const authEval = this.flowAuthority.evaluateBoundary({
        operation: 'capability.execute',
        targetResource: cap.key,
        capabilityId: cap.capabilityId,
        requiredScope: maxRequiredScope,
        payloadDigest: this._sha256(routed.mergedInputs),
        approvalGrant: effectiveGrant,
        consumeGrant: false,
        taintedContext,
        taintReason,
        requestId,
        conversationId,
        actor,
      });
      const authorityEvalMs = Number((performance.now() - tAuth0).toFixed(4));

      if (!authEval.allowed) {
        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        if (authEval.status === 'APPROVAL_REQUIRED') {
          const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AWAITING_APPROVAL, {
            executionPath: effectivePath,
            detail: authEval.reason,
            timingsPatch: { authorityEvalMs, totalWallMs },
            provenancePatch: { authorityDecision: 'APPROVAL_REQUIRED' },
          });
          const turn = finalizeTurnRecord({
            createdAt: lc.createdAt,
            status: 'AWAITING_APPROVAL',
            code: authEval.code,
            lifecycleState: lc.state,
            executionPath: effectivePath,
            assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
            capabilityId: cap.capabilityId,
            capabilityKey: cap.key,
            pendingApproval: authEval.approvalCard,
            assistantText: authEval.reason,
            tokensUsed: 0,
            timingsMs: lc.timingsMs,
          });
          this.pendingTurnResumptions.set(authEval.approvalCard.approvalId, {
            turnId,
            requestId,
            conversationId,
            originalInput: {
              ...input,
              conversationId,
              requestId,
              capabilityId: cap.capabilityId,
              inputs: routed.mergedInputs,
              taintedContext,
              taintReason,
              _resumingFromApproval: true,
              _existingTurnId: turnId,
            },
          });
          return {
            ok: false,
            status: 'AWAITING_APPROVAL',
            code: authEval.code,
            reason: authEval.reason,
            executionPath: effectivePath,
            approvalRequired: authEval.approvalCard,
            capability: cap,
            turn,
            lifecycle: lc,
            metrics: {
              latencyMs: totalWallMs,
              lookupMs: routed.lookupMs,
              tokensUsed: 0,
              fabricatedTokens: false,
              modelInvoked: false,
              deterministic: false,
            },
          };
        }

        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.ABSTAINED, {
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: authEval.reason,
          timingsPatch: { authorityEvalMs, totalWallMs },
          provenancePatch: { authorityDecision: authEval.code },
        });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'AUTHORITY_DENIED',
          code: authEval.code,
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          capabilityId: cap.capabilityId,
          assistantText: authEval.reason,
          tokensUsed: 0,
          timingsMs: lc.timingsMs,
        });
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: authEval.code,
          reason: authEval.reason,
          executionPath: effectivePath,
          turn,
          lifecycle: lc,
        };
      }

      // Execute capability deterministically at 0 model tokens!
      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.EXECUTING, {
        executionPath: effectivePath,
        detail: `Executing verified capability ${cap.key} at 0 model tokens`,
        timingsPatch: { authorityEvalMs },
        provenancePatch: { authorityDecision: authEval.status },
      });

      const toolId = `tc_cap_${++this._seqCounter}`;
      this.eventStream.emit('tool_invocation', { toolId, toolName: cap.capabilityId, args: routed.mergedInputs }, { requestId, conversationId });
      this.eventStream.emit('tool_activity', { phase: 'start', toolId, capabilityId: cap.capabilityId }, { requestId, conversationId });

      // Ensure single-use grants are consumed once inside `runtime.execute` (or right here if Flow/Scoped grant authorized)
      const runtimeCallerScope = effectiveGrant ? 'read_only' : maxRequiredScope;
      const tExec0 = performance.now();
      // A capability that throws fails this turn; it must not take down the bridge call.
      const target = ['execution', randomUUID()];
      const execRes = await Promise.resolve().then(() => this.runtime.execute({
        intent: prompt,
        capabilityId: cap.capabilityId,
        versionRange: cap.version,
        inputs: routed.mergedInputs,
        expectedOutput: input.expectedOutput ?? null,
        authority: {
          ...effectiveAuthority,
          scope: runtimeCallerScope,
          maxScope: runtimeCallerScope,
          approvalGrant: effectiveGrant,
        },
        domain: input.domain || (bound.strictLocal ? null : context.domain) || null,
        fallbackModel: false,
        actor,
        targetEntity: target,
      })).catch((err) => ({ ok: false, code: err?.code || 'CAPABILITY_EXECUTION_FAILED', reason: String(err?.message || err) }));
      const executionMs = Number((performance.now() - tExec0).toFixed(4));

      const tamperCheck = this._detectExecutionOutputTamper(execRes);
      const shouldVerify = execRes.ok && !tamperCheck.failed;
      if (shouldVerify) {
        this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.VERIFYING, {
          detail: 'Verifying Ed25519 receipt and recording Computational Capital',
          timingsPatch: { executionMs },
        });
      }
      const tVer0 = performance.now();
      const digests = shouldVerify ? await this._digestExecution(routed.mergedInputs, execRes) : null;
      const receiptCheck = workspaceChanged() ? staleWorkspace : shouldVerify
        ? this._checkExecutionReceipt(execRes, {
            prompt, inputs: routed.mergedInputs, capability: cap, scope: runtimeCallerScope, target, resolution: routed.resolution, digests,
          })
        : null;
      const verificationMs = Number((performance.now() - tVer0).toFixed(4));
      const rejected = receiptCheck && !receiptCheck.valid ? receiptCheck : null;
      if (rejected) {
        this.eventStream.emit('verification_result', {
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED, receiptVerified: false, code: rejected.code,
        }, { requestId, conversationId });
      }
      if (!execRes.ok || tamperCheck.failed || rejected) {
        const errCode = rejected?.code || tamperCheck.code || execRes.code || 'CAPABILITY_EXECUTION_FAILED';
        const errReason = rejected?.reason || tamperCheck.reason || execRes.reason || 'Capability execution failed.';
        this.eventStream.emit('tool_completion', { toolId, toolName: cap.capabilityId, summary: errReason, durationMs: executionMs, ok: false }, { requestId, conversationId });
        this.eventStream.emit('execution_error', { code: errCode, reason: errReason }, { requestId, conversationId });

        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.FAILED, {
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: errReason,
          timingsPatch: { executionMs, verificationMs, totalWallMs },
        });
        let failStatus = execRes.ok ? 'EXECUTION_FAILED' : execRes.status || 'EXECUTION_FAILED';
        if (tamperCheck.isIntegrityFailure) failStatus = 'ARTIFACT_INTEGRITY_VIOLATION';
        if (rejected) failStatus = 'UNVERIFIED';
        const tokensUsed = execRes.metrics?.tokensUsed ?? 0;
        this.economics.recordExecution({
          taskId: turnId, tier: tokensUsed > 0 ? 'fast_islx' : 'zero_token_wasm',
          status: failStatus, tokensUsed, latencyMs: totalWallMs, capabilityId: cap.capabilityId,
          inferenceSkipped: execRes.metrics?.modelInvoked === false,
        });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: failStatus,
          code: errCode,
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          capabilityId: cap.capabilityId,
          capabilityKey: cap.key,
          receipt: rejected ? null : execRes.receipt || null,
          receiptVerified: false,
          assistantText: errReason,
          tokensUsed,
          timingsMs: lc.timingsMs,
        });
        return {
          ok: false,
          output: null,
          status: failStatus,
          metrics: execRes.metrics,
          code: errCode,
          reason: errReason,
          executionPath: effectivePath,
          receipt: rejected ? null : execRes.receipt || null,
          receiptVerified: false,
          turn,
          lifecycle: lc,
        };
      }

      this.eventStream.emit('tool_completion', { toolId, toolName: cap.capabilityId, summary: `Executed ${cap.key}`, durationMs: executionMs, ok: true }, { requestId, conversationId });
      this.eventStream.emit('tool_activity', { phase: 'complete', toolId, capabilityId: cap.capabilityId, durationMs: executionMs }, { requestId, conversationId });

      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
      const cpuDelta = process.cpuUsage(cpuStart);
      const hostComputeUsd = Number((((cpuDelta.user + cpuDelta.system) / 1000) * HOST_USD_PER_MS).toFixed(8));

      const assuranceClass = receiptCheck.assuranceClass;

      const reuseMeta = this.flywheel.recordCapabilityReuse(cap.capabilityId, {
        activeSessionModelId: session.modelId,
        workspaceNamespaceHash: this.flywheel.workspaceNamespaceHash,
      });

      this.economics.recordExecution({
        taskId: turnId,
        tier: 'zero_token_wasm',
        status: 'EXECUTED',
        tokensUsed: 0,
        latencyMs: totalWallMs,
        hostComputeUsd,
        capabilityId: cap.capabilityId,
        receiptVerified: receiptCheck.valid,
        verifiedReuse: true,
      });

      const wasmSha256 = cap.artifactDigests?.wasmSha256 || null;
      const capitalKind = reuseMeta.crossModelInherited
        ? 'cross_model_reuse'
        : wasmSha256 && assuranceClass === ASSURANCE_CLASSES.FORMALLY_PROVEN
          ? 'verified_wasm_zero_token'
          : 'reused_verified_capability';

      const savings = this._answeredWithoutModelSavings();
      const capitalItem = this._recordCapitalItem({
        conversationId,
        requestId,
        kind: capitalKind,
        assuranceClass,
        capabilityId: cap.capabilityId,
        capabilityVersion: cap.version,
        wasmSha256,
        tokensUsed: 0,
        avoidedTokensEstimate: savings?.tokens ?? 0,
        latencyMs: totalWallMs,
        lookupMs: routed.lookupMs,
        executionMs,
        originModelId: reuseMeta.originModelId || 'first-party-pack',
        executedModelId: null,
        crossModelInherited: Boolean(reuseMeta.crossModelInherited),
        receiptId: execRes.receipt?.receiptId || null,
        receiptVerified: Boolean(receiptCheck.valid),
      });

      this.eventStream.emit(
        'verification_result',
        {
          assuranceClass,
          receiptVerified: receiptCheck.valid,
          receiptId: execRes.receipt?.receiptId || null,
        },
        { requestId, conversationId },
      );

      const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.COMPLETED, {
        executionPath: effectivePath,
        assuranceClass,
        detail: `Completed ${cap.key} at 0 model tokens`,
        timingsPatch: { verificationMs, receiptMs: verificationMs, totalWallMs },
        provenancePatch: {
          capabilityId: cap.capabilityId,
          capabilityVersion: cap.version,
          artifactSha256: wasmSha256,
          originModelId: reuseMeta.originModelId || null,
          executedModelId: null,
          providerId: session.providerId,
          sessionLifecycle: session.sessionLifecycle,
          receiptId: execRes.receipt?.receiptId || null,
          receiptHash: execRes.receipt?.coreSha256 || null,
          crossModelInherited: Boolean(reuseMeta.crossModelInherited),
        },
      });

      const safeOutput = normalizeJsonSafe(execRes.output);
      const safeStepOutputs = execRes.stepOutputs ? normalizeJsonSafe(execRes.stepOutputs) : null;
      const abstractionProposal = !taintedContext && routed.resolution.decision === 'RESOLVE_CAPABILITY'
        ? this.#observeReuse(observation, cap, routed.mergedInputs, safeOutput, execRes.receipt.receiptId,
          localOnly && observation.scope === this.#observationScope({}, conversationId, 'turn')
            ? this.#observations.link(this, conv, observation.scope, turnId, requestId, execRes.receipt) : null)
        : undefined;
      pairEvidence = this.#observations.record(this, conv, observation.pair);
      // Bind eligible uses to their verified receipt. Repair reviews also
      // require arguments reconstructible from the original local prompt.
      if (localOnly && !taintedContext && !effectiveGrant && !isApprovalResumption &&
          !input.customRunner && !hasExplicitRepoMutation && routed.resolution.decision === 'RESOLVE_CAPABILITY' &&
          observation.scope === this.#observationScope({}, conversationId, 'turn')) {
        const live = this.#liveAdmissions.get(cap);
        savedUseHash = savedUseMarker(this, conv, observation.scope, live, turnId, requestId, execRes.receipt);
        if (live?.fileBinding)
          repairObservationHash = repairObservationMarker(this, conv, cap, routed.mergedInputs, execRes.receipt, prompt);
      }
      const showCombination = abstractionProposal && this.#combinationSuggestions()
        .some(item => item.proposalId === abstractionProposal.proposalId);
      const assistantText = receiptCheck.sourceChecked
        ? `\`${this.#liveAdmissions.get(cap).fileBinding.symbol}\` returned **${safeOutput.result}**.`
        : `Executed verified capability \`${cap.key}\` (${assuranceClass}, 0 model tokens):\n\`\`\`json\n${stringifyJsonSafe(safeOutput, 2)}\n\`\`\``;
      this.eventStream.emit('model_output', { delta: assistantText, modelId: 'zero_token_wasm' }, { requestId, conversationId });

      const turn = finalizeTurnRecord({
        createdAt: lc.createdAt,
        completedAt: lc.completedAt,
        status: 'EXECUTED',
        code: execRes.code,
        lifecycleState: lc.state,
        executionPath: effectivePath,
        routeTier: 'zero_token_wasm',
        assuranceClass,
        capabilityId: cap.capabilityId,
        capabilityKey: cap.key,
        capabilityVersion: cap.version,
        ...(showCombination ? { functionSuggestion: 'combination', functionSuggestionRef: abstractionProposal.proposalId } : {}),
        wasmSha256,
        output: safeOutput,
        stepOutputs: safeStepOutputs,
        pendingApproval: null,
        receipt: execRes.receipt,
        receiptVerified: Boolean(receiptCheck.valid),
        ...(receiptCheck.sourceChecked ? { sourceChecked: true } : {}),
        capital: capitalItem,
        crossModelInherited: Boolean(reuseMeta.crossModelInherited),
        originModelId: reuseMeta.originModelId || null,
        executedModelId: null,
        providerId: session.providerId,
        assistantText,
        tokensUsed: 0,
        avoidedTokensEstimate: savings?.tokens ?? 0,
        savings,
        timingsMs: lc.timingsMs,
      });

      this.eventStream.emit('execution_completed', { turn, lifecycle: lc, receipt: execRes.receipt, capital: capitalItem }, { requestId, conversationId });
      this.eventStream.emit('turn_completed', { turn, lifecycle: lc, receipt: execRes.receipt, capital: capitalItem }, { requestId, conversationId });

      return {
        ok: true,
        status: 'EXECUTED',
        executionPath: effectivePath,
        routeTier: 'zero_token_wasm',
        assuranceClass,
        capability: cap,
        ...(abstractionProposal && { abstractionProposal }),
        output: safeOutput,
        stepOutputs: safeStepOutputs,
        receipt: execRes.receipt,
        receiptVerified: Boolean(receiptCheck.valid),
        capital: capitalItem,
        crossModelInherited: Boolean(reuseMeta.crossModelInherited),
        turn,
        lifecycle: lc,
        metrics: {
          ...execRes.metrics,
          lookupMs: routed.lookupMs,
          executionMs,
          latencyMs: totalWallMs,
        },
      };
    }

    // ── Paths C (`HYBRID_EXECUTION`) & D (`PERSISTENT_CODING`) ──
    if (!isApprovalResumption) {
      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AUTHORITY_EVALUATION, {
        executionPath: effectivePath,
        detail: `Evaluating Flow Mode authority (${this.flowAuthority.mode})`,
        timingsPatch: { lookupMs: routed.lookupMs },
      });
    }

    const tAuth0 = performance.now();
    if (input.proposedEgressUrl) {
      const egressEval = this.flowAuthority.evaluateBoundary({
        operation: 'network.egress',
        targetResource: input.proposedEgressUrl,
        approvalGrant: effectiveGrant,
        taintedContext,
        taintReason,
        requestId,
        conversationId,
        actor,
      });
      const authorityEvalMs = Number((performance.now() - tAuth0).toFixed(4));
      if (!egressEval.allowed) {
        const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
        if (egressEval.status === 'APPROVAL_REQUIRED') {
          const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AWAITING_APPROVAL, {
            executionPath: effectivePath,
            detail: egressEval.reason,
            timingsPatch: { authorityEvalMs, totalWallMs },
          });
          const turn = finalizeTurnRecord({
            createdAt: lc.createdAt,
            status: 'AWAITING_APPROVAL',
            code: egressEval.code,
            lifecycleState: lc.state,
            executionPath: effectivePath,
            assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
            pendingApproval: egressEval.approvalCard,
            assistantText: egressEval.reason,
            tokensUsed: 0,
            timingsMs: lc.timingsMs,
          });
          this.pendingTurnResumptions.set(egressEval.approvalCard.approvalId, {
            turnId,
            requestId,
            conversationId,
            originalInput: {
              ...input,
              conversationId,
              requestId,
              taintedContext,
              taintReason,
              _resumingFromApproval: true,
              _existingTurnId: turnId,
            },
          });
          return {
            ok: false,
            status: 'AWAITING_APPROVAL',
            code: egressEval.code,
            reason: egressEval.reason,
            executionPath: effectivePath,
            approvalRequired: egressEval.approvalCard,
            turn,
            lifecycle: lc,
          };
        }

        const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.ABSTAINED, {
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: egressEval.reason,
          timingsPatch: { authorityEvalMs, totalWallMs },
        });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'AUTHORITY_DENIED',
          code: egressEval.code,
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          assistantText: egressEval.reason,
          tokensUsed: 0,
          timingsMs: lc.timingsMs,
        });
        return {
          ok: false,
          status: 'AUTHORITY_DENIED',
          code: egressEval.code,
          reason: egressEval.reason,
          executionPath: effectivePath,
          turn,
          lifecycle: lc,
        };
      }
    }
    const authorityEvalMs = Number((performance.now() - tAuth0).toFixed(4));

    this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.EXECUTING, {
      executionPath: effectivePath,
      detail: localCheck ? 'Running a local repository check' :
        routed.sessionMode === 'isolated'
          ? 'Executing in isolated background workspace'
          : `Executing in warm interactive session (${session.providerId}/${session.modelId})`,
      timingsPatch: { authorityEvalMs },
      provenancePatch: {
        executedModelId: localCheck ? null : session.modelId,
        providerId: localCheck ? 'local-intelligent' : session.providerId,
        sessionLifecycle: session.sessionLifecycle,
        executionMode: routed.sessionMode,
      },
    });

    // A signature attests to the recorded turn, independently of whether its
    // behavior was tested. Preserve usage and recovery metadata on failure.
    const turnMeter = new InferenceMeter();
    const unverifiedTurn = (check, executionMs, details = {}, meteredTokens = details.tokensUsed ?? 0) => {
      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
      const assuranceClass = ASSURANCE_CLASSES.UNVERIFIED;
      this.economics.recordExecution({
        taskId: turnId, tier: routed.routeTier || 'fast_islx', status: 'UNVERIFIED',
        tokensUsed: meteredTokens, latencyMs: totalWallMs, meter: turnMeter,
      });
      const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.FAILED, {
        executionPath: effectivePath, assuranceClass, detail: check.reason, timingsPatch: { executionMs, totalWallMs },
      });
      this.eventStream.emit('execution_error', { code: check.code, reason: check.reason }, { requestId, conversationId });
      const turn = finalizeTurnRecord({
        ...details, createdAt: lc.createdAt, completedAt: lc.completedAt, lifecycleState: lc.state,
        status: 'UNVERIFIED', assuranceClass, code: check.code, executionPath: effectivePath,
        receiptVerified: false, error: check.reason, assistantText: '', timingsMs: lc.timingsMs,
      });
      return {
        ok: false, status: turn.status, code: check.code, reason: check.reason, receiptVerified: false,
        assuranceClass, executionPath: effectivePath, turn, lifecycle: lc,
      };
    };

    // Optional deterministic sub-step for Path C (`HYBRID_EXECUTION`)
    let hybridEvidence = null;
    let witnessOutcome = null;
    if (effectivePath === EXECUTION_PATHS.HYBRID_EXECUTION) {
      if (routed.context.wantsBrowserWitness) {
        witnessOutcome = await this.runWitnessedPreviewCheck({
          url: routed.context.url || input.url || 'http://127.0.0.1:4173',
          goal: prompt,
          targetSelector: input.targetSelector || null,
          expectedPostcondition: input.expectedPostcondition || null,
        });
        if (witnessOutcome.vlmCalls || witnessOutcome.vlmTokensUsed) turnMeter.unknown();
        if (workspaceChanged() || !witnessOutcome.ok) {
          return unverifiedTurn(workspaceChanged() ? staleWorkspace : {
            code: witnessOutcome.code || 'WITNESS_UNVERIFIED',
            reason: witnessOutcome.reason || 'Browser check did not confirm the requested outcome.',
          }, witnessOutcome.latencyMs ?? 0, { tokensUsed: witnessOutcome.vlmTokensUsed ?? 0 });
        }
        hybridEvidence = {
          kind: 'browser_witness',
          witnessId: witnessOutcome.witnessId,
          ok: witnessOutcome.ok,
          summary: `Witnessed browser check on \`${routed.context.url || input.url || 'http://127.0.0.1:4173'}\`: ${witnessOutcome.decision} (${witnessOutcome.vlmCalls ?? 0} VLM calls).`,
          data: witnessOutcome,
        };
      } else if (input.subCapabilityId) {
        const resolution = this.runtime.capabilities.resolve({
          capabilityId: input.subCapabilityId, inputs: routed.mergedInputs,
          authority: { scope: 'read_only', maxScope: 'read_only' },
        });
        const subCap = resolution.capability;
        if (!subCap || subCap.capabilityId !== input.subCapabilityId || this._foreignCapability(resolution)) {
          return unverifiedTurn({ code: 'SUBCAPABILITY_UNAVAILABLE', reason: 'Sub-capability is unavailable in this workspace.' }, 0);
        }
        const integrity = this.#verifyExecutionPlan(resolution);
        if (!integrity.ok) return unverifiedTurn(integrity, 0);
        const target = ['turn_step', randomUUID()];
        const subExec = await this.runtime.execute({
          targetEntity: target,
          capabilityId: input.subCapabilityId,
          inputs: routed.mergedInputs,
          authority: { scope: 'read_only', maxScope: 'read_only' },
          fallbackModel: false,
          actor,
        });
        const digests = await this._digestExecution(routed.mergedInputs, subExec);
        const check = workspaceChanged() ? staleWorkspace : this._checkExecutionReceipt(subExec, {
          prompt: '', inputs: routed.mergedInputs, capability: subCap, scope: 'read_only', target, resolution, digests,
        });
        if (!check.valid || !subExec.ok) {
          return unverifiedTurn(check.valid ? subExec : check, subExec.metrics?.latencyMs ?? 0, {
            tokensUsed: subExec.metrics?.tokensUsed ?? 0,
          });
        }
        const safeSubOut = normalizeJsonSafe(subExec.output);
        hybridEvidence = {
          kind: 'verified_subcapability',
          capabilityId: input.subCapabilityId,
          summary: `Verified sub-capability \`${input.subCapabilityId}\` computed deterministic output at 0 tokens: \`${stringifyJsonSafe(safeSubOut)}\`.`,
          output: safeSubOut,
          receipt: subExec.receipt,
        };
      }
    }

    // Isolated Background Worker branch ONLY when explicitly requested (`routed.sessionMode === 'isolated'`)
    if (routed.sessionMode === 'isolated') {
      const tExec0 = performance.now();
      const worker = await this.sessionManager.launchIsolatedBackgroundTask({
        conversationId,
        requestId,
        prompt,
        proposedEdits: input.proposedEdits || [],
        proposedDeletions: input.proposedDeletions || [],
        approvalGrant: effectiveGrant, taintedContext, taintReason,
      });
      const executionMs = Number((performance.now() - tExec0).toFixed(4));
      if (worker.ok === false) return blockedTurn(this, worker, executionMs);

      this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.VERIFYING, {
        detail: 'Validating isolated worker static checks',
        timingsPatch: { executionMs },
      });

      const assuranceClass =
        worker.verification?.checkedFiles > 0 ? ASSURANCE_CLASSES.STATIC_ANALYSIS : ASSURANCE_CLASSES.UNVERIFIED;
      if (workspaceChanged()) return unverifiedTurn(staleWorkspace, executionMs);
      const { receipt, check } = this._signAndCheckTurn({
        workspaceNamespaceHash,
        ok: true,
        status: 'ISOLATED_READY_TO_REVIEW',
        decision: 'PERSISTENT_CODING_ISOLATED',
        code: 'ISOLATED_WORKER_COMPLETED',
        requestId,
        turnId,
        conversationId,
        intentHash: this._sha256(prompt),
        workerId: worker.workerId,
        assuranceClass,
        changedFiles: worker.changedFiles.map((f) => f.relPath),
        tokensUsed: 0,
      });
      if (!check.valid) return unverifiedTurn(check, executionMs, { isolatedWorker: worker, tokensUsed: 0 });
      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));

      const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.COMPLETED, {
        executionPath: effectivePath,
        assuranceClass,
        detail: `Isolated worker ${worker.workerId} ready for review`,
        timingsPatch: { totalWallMs },
        provenancePatch: {
          executionMode: 'isolated',
          receiptId: receipt.receiptId,
          receiptHash: receipt.coreSha256,
        },
      });

      const assistantText = `Completed isolated background run \`${worker.workerId}\` (${worker.changedFiles.length} staged file(s); active checkout untouched until promoted).`;
      const turn = finalizeTurnRecord({
        createdAt: lc.createdAt,
        completedAt: lc.completedAt,
        status: 'ISOLATED_READY_TO_REVIEW',
        lifecycleState: lc.state,
        executionPath: effectivePath,
        routeTier: routed.routeTier,
        sessionMode: 'isolated',
        assuranceClass,
        isolatedWorker: worker,
        verification: worker.verification,
        receipt,
        receiptVerified: check.valid,
        assistantText,
        tokensUsed: 0,
        timingsMs: lc.timingsMs,
      });
      this.eventStream.emit('execution_completed', { turn, lifecycle: lc, receipt }, { requestId, conversationId });
      this.eventStream.emit('turn_completed', { turn, lifecycle: lc, receipt }, { requestId, conversationId });

      return {
        ok: true,
        status: 'ISOLATED_READY_TO_REVIEW',
        executionPath: effectivePath,
        sessionMode: 'isolated',
        assuranceClass,
        worker,
        receipt,
        turn,
        lifecycle: lc,
      };
    }

    // Default Warm Interactive Session Execution (`0` git worktrees, `0` dependency copies, `0` status polling!)
    const tExec0 = performance.now();
    const checkRoot = this.workspaceRoot;
    const inspection = localCheck === 'ts-callers'
      ? callerInspection(this, { prompt, workspaceRoot: checkRoot, requestId, conversationId, actor }) : null;
    const providerRunner = localCheck
      ? inspection?.run ?? (ctx => this.options.runLocalCheck(ctx, checkRoot))
      : input.customRunner ||
      this._buildSessionProviderRunner(routed.routeTier || 'fast_islx', {
        providerId: turnProviderId,
        modelId: turnModelId,
      }) || this.sessionManager.providerExecutor;

    // Scope locks: record the working tree now, put back what the locks forbid once the agent is done.
    const locks = normalizeLocks(this.conversations.get(conversationId)?.locks);
    // A queued message starts as soon as the previous turn ends: let that turn's guard finish restoring first,
    // or this snapshot would hold the forbidden change and this turn's guard would put it back.
    await this._guardTail.get(conversationId);
    let guardDone;
    this._guardTail.set(conversationId, new Promise((r) => { guardDone = r; }));
    const guardRun = { overlapped: this._guardRuns.size > 0 };
    for (const other of this._guardRuns.values()) other.overlapped = true;
    this._guardRuns.set(requestId, guardRun);
    const guardTree = localCheck ? null : await snapshotTree(this.workspaceRoot);
    // A new, explicit request may use the previous failure as routing evidence.
    // No failed turn causes an automatic provider call. A model or renderer
    // cannot supply this field through sendMessage.
    const physicalRoot = physicalWorkspaceBinding(this.workspaceRoot);
    const repairBinding = guardTree && physicalRoot && !localOnly && !input.customRunner && !isApprovalResumption &&
      !hasExplicitRepoMutation && !taintedContext && !hybridEvidence && !effectiveGrant &&
      session.modelId === 'auto' && ['claude-code', 'codex'].includes(session.providerId)
      ? this._sha256({ workspaceNamespaceHash, physicalRoot, guardTree, conversationId, prompt, actor, callerScope, locks,
          providerId: session.providerId, sessionId: session.sessionId, effort: session.reasoningEffort ?? null })
      : null;
    const admissionCutoff = this.runtime.stateRuntime.seq;
    const previousVerification = repairBinding && !guardRun.overlapped && priorTurn === conv.turns.at(-1)
      ? this.#previousRepair(priorTurn, repairBinding) : undefined;
    const nativeObserver = !input.customRunner &&
      ['claude-code', 'codex'].includes(turnProviderId) ? observeNativeEdits() : null;
    // Only the host constructs this context. A renderer, custom runner or
    // manual edit cannot provide a lesson, witness or teacher identity.
    const repairContext = physicalRoot && !localOnly && !input.customRunner && !isApprovalResumption &&
      !hasExplicitRepoMutation && !taintedContext && !hybridEvidence && !effectiveGrant &&
      !input.candidateCapability && !input.externalSideEffects?.length && !input.toolOutputs?.length &&
      !localEditRunners.has(providerRunner) && !['local-intelligent', 'local-deterministic'].includes(turnProviderId)
      ? {
          root: this.workspaceRoot, tree: guardTree, conv, actor, provider: turnProviderId, locks,
          path: requestedRepair(prompt),
          active: () => !workspaceChanged() && !guardRun.overlapped && !conv.archivedAt && !this.#closing &&
            conv === this.conversations.get(conversationId) && session.providerId === turnProviderId &&
            session.modelId === turnModelId && this.liveBindings?.leaseExpiresAtMs > Date.now() &&
            physicalRoot === physicalWorkspaceBinding(this.workspaceRoot),
          canRead: targetResource => this.flowAuthority.evaluateBoundary({
            operation: 'filesystem.read', targetResource, requestId, conversationId, actor,
            requiredScope: 'read_only', consumeGrant: false, requestApproval: false,
          }).allowed,
        } : null;
    let suggestion;
    // What the project looked like before this turn, for checks that run after the agent is done.
    const base = { root: this.workspaceRoot, tree: guardTree, overlapped: () => guardRun.overlapped, settle: settlePublication };
    const invokeProvider = async ctx => {
      if (!stripIslx && repairContext?.path && !ctx.steeredInstructions?.length && repairContext.active()) {
        const student = canLearnFromLibrary(turnProviderId, turnModelId);
        if (student || !repairContext.tree) repairContext.original = beforeRepair(this, repairContext);
        if (student) {
          suggestion = await learnedRepairChoice(this, repairContext, ctx.signal);
          if (suggestion) {
            const note = '\n\nISLX repair suggestion for ' + repairContext.path +
              ' (contract verified). Replace the return expression ' + JSON.stringify(suggestion.target) +
              ' with ' + JSON.stringify(suggestion.replacement) +
              ' if appropriate. Use normal edit and verification tools.';
            ctx = { ...ctx, prompt: ctx.prompt + note, freshPrompt: ctx.freshPrompt + note };
          }
        }
      }
      const invoke = () => {
        if (!localCheck && !input.customRunner &&
            (session.resumeOwner !== turnOwner || session.modelId !== turnModelId)) {
          throw Object.assign(new Error('Agent changed before dispatch. Retry with the selected agent.'), {
            code: 'AGENT_CHANGED',
          });
        }
        return turnMeter.invoke(providerRunner, { ...ctx, previousVerification, base }, {
          trusted: !input.customRunner,
          local: Boolean(localCheck) || localEditRunners.has(providerRunner) ||
            (!input.customRunner && ['local-intelligent', 'local-deterministic'].includes(session.providerId)),
        });
      };
      return suggestion ? withRepairChoice(repairContext, suggestion, invoke) : invoke();
    };
    // Retry history stays intact on disk. Send the current request once, even across
    // several exhausted providers. Never drop a completed exchange or a correction.
    const retryIds = new Set();
    const stoppedForRetry = [];
    for (let i = conv.turns.length - 1; i >= 0; i--) {
      const previous = conv.turns[i];
      if (previous.lifecycleState !== 'FAILED' || previous.localOnly || !previous.error || previous.prompt !== prompt) break;
      retryIds.add(previous.requestId);
      stoppedForRetry.unshift(previous);
    }
    let retryHandoffNote = input.takeover?.note ?? '';
    let retryOpeningStep = input.takeover?.step ?? null;
    if (!input.takeover && input.retryOf && stoppedForRetry.length > 0) {
      const lastStopped = stoppedForRetry.at(-1);
      const switchedProvider = stoppedForRetry.some((t) => t.providerId && t.providerId !== session.providerId);
      const retryFiles = new Set();
      for (const t of stoppedForRetry) {
        for (const f of await this.changedFiles(t).catch(() => [])) retryFiles.add(f);
      }
      const hadPartialWork =
        retryFiles.size > 0 ||
        stoppedForRetry.some((t) => (t.toolCalls?.length ?? 0) > 0 || Boolean(t.partialText || t.assistantText));
      if (switchedProvider || hadPartialWork) {
        const wasLimited = usageLimit(lastStopped?.error ?? '').limited;
        retryHandoffNote = buildHandoffNote(
          stoppedForRetry,
          [...retryFiles],
          handoffProviderLabel,
          wasLimited ? 'ran out of usage' : 'stopped before finishing',
        );
        if (switchedProvider && lastStopped?.providerId) {
          retryOpeningStep = {
            name: 'Plan change',
            target: `Continuing on ${handoffProviderLabel(session.providerId)}, after ${handoffProviderLabel(lastStopped.providerId)} ${wasLimited ? 'ran out of usage' : 'stopped'}`,
            output: lastStopped.error ?? '',
          };
        }
      }
    }
    let interactiveRes;
    this.#dispatched.add(submitted);
    try {
      interactiveRes = await this.sessionManager.executeInteractiveTurn({
        retryIds,
        conversationId,
        requestId,
        prompt,
        localCheck,
        agentNote: [lockNote(locks), retryHandoffNote].filter(Boolean).join('\n\n'),
        openingStep: retryOpeningStep,
        editContext: localOnly || input.customRunner || taintedContext || guardRun.overlapped ? null : () =>
          editHandoff(session, {
            root: this.workspaceRoot, provider: session.providerId, locks: conv.locks,
            canRead: targetResource => this.flowAuthority.evaluateBoundary({
              operation: 'filesystem.read', targetResource, requestId, conversationId, actor,
              requiredScope: 'read_only', consumeGrant: false, requestApproval: false,
            }).allowed,
          }),
        fileRefs: routed.context.fileRefs,
        proposedEdits: input.proposedEdits || null,
        proposedDeletions: input.proposedDeletions || null,
        proposedCommand: input.proposedCommand || null,
        externalSideEffects: input.externalSideEffects || [],
        untrustedToolOutputs: input.toolOutputs || null,
        taintedContext, taintReason,
        approvalGrant: effectiveGrant,
        hybridEvidence,
        acceptNativeEdits: !input.customRunner && ['claude-code', 'codex'].includes(session.providerId),
        customRunner: providerRunner && nativeObserver
          ? ctx => nativeObserver.run(() => invokeProvider(ctx))
          : providerRunner ? invokeProvider : null,
        onDrainNext: async (queuedItem) => {
          await this.submitConversationTurn({
            [queuedTurn]: true,
            conversationId,
            prompt: queuedItem.prompt,
            actor,
          });
        },
      });
    } catch (err) {
      // The agent failed outright (out of usage, not installed, crashed): record it as a failed turn the user can
      // see and act on, instead of failing the whole request with nothing saved.
      const noExecutionPath = err?.code === 'NO_EXECUTION_PATH';
      const nativeEdits = !input.customRunner && err?.editVerification?.ok === false ? err.editVerification : null;
      interactiveRes = {
        ok: false,
        status: localCheck ? 'UNVERIFIED' : noExecutionPath ? 'ABSTAINED' : nativeEdits ? 'UNVERIFIED' : 'FAILED',
        code: localCheck ? 'LOCAL_CHECK_UNAVAILABLE' : noExecutionPath ? 'NO_EXECUTION_PATH' : nativeEdits?.code ?? 'PROVIDER_FAILED',
        ...(nativeEdits ? { verification: { nativeEdits }, modelId: err.modelId } : {}),
        reason: localCheck ? 'Local check unavailable. Check the command and workspace access. No model was called.'
          : err instanceof Error ? err.message : String(err),
        tokensUsed: err?.tokensUsed ?? 0, cachedTokens: err?.cachedTokens, usage: err?.usage,
        partialText: err?.partialText || '',
        checkpointId: err?.checkpointId, rollback: err?.rollback, toolCalls: err?.toolCalls || [],
      };
    } finally {
      this._guardRuns.delete(requestId);
      if (!interactiveRes) guardDone();
    }
    let afterGuardTree;
    try {
      // A rejected proposal never started the provider. Changes observed while
      // waiting for diagnostics belong to another writer and must not be undone.
      if (!localCheck && !interactiveRes.refusedBeforeProvider) {
        const postTree = guardTree ? await snapshotTree(this.workspaceRoot) : null;
        scopeGuard = await enforceLocks(this.workspaceRoot, guardTree, locks, {
          overlapped: guardRun.overlapped,
          toolCalls: interactiveRes.toolCalls,
          afterTree: postTree,
        });
        afterGuardTree = scopeGuard?.reverted?.length
          ? await snapshotTree(this.workspaceRoot)
          : postTree;
        review = await turnReviewRef(this.workspaceRoot, guardTree, {
          overlapped: guardRun.overlapped,
          after: afterGuardTree,
        });
        if (review) review.workspaceBinding = physicalRoot;
      }
    } finally {
      guardDone();
    }
    if (scopeGuard) {
      this.eventStream.emit('verification_result', { scopeGuard }, { requestId, conversationId });
      // A locked write is a failed operation even when restoration succeeded.
      if (scopeGuard.reverted.length || scopeGuard.failed.length || scopeGuard.notReverted.length) {
        const uncertain = scopeGuard.failed.length || scopeGuard.notReverted.length;
        interactiveRes = {
          ...interactiveRes, ok: false, status: uncertain ? 'UNVERIFIED' : 'AUTHORITY_DENIED',
          code: uncertain ? 'SCOPE_RESTORATION_UNVERIFIED' : 'SCOPE_WRITE_REVERTED',
          reason: uncertain ? 'Some out-of-scope changes could not be safely restored. Review the affected files.'
            : 'The workspace restored changes outside the permitted scope. Review any remaining edits.',
        };
      }
    }
    if (localCheck) interactiveRes.modelId = null;
    const nativeEdits = interactiveRes.verification?.nativeEdits;
    if (nativeEdits && nativeObserver?.consume(this.workspaceRoot, nativeEdits)) {
      nativeAttempt = {
        providerId: turnProviderId, modelId: interactiveRes.modelId, physicalRoot,
        reportHash: this._sha256(nativeEdits),
        // Capture the editor alone, before adding witness or resumed usage.
        tokensUsed: interactiveRes.tokensUsed,
        inferenceUsd: turnMeter.unknownCalls ? null : turnMeter.reportedUsd,
        eligible: !scopeGuard && !guardRun.overlapped && !taintedContext && !interactiveRes.taintedContext &&
          !hasExplicitRepoMutation && !hybridEvidence && !effectiveGrant,
      };
    }
    const fromCurrentHook = nativeEdits?.code === 'REPAIR_LIMIT' && consumeRepairLimit(this.workspaceRoot, nativeEdits);
    if (repairBinding && nativeAttempt && fromCurrentHook && !scopeGuard && !review &&
        !guardRun.overlapped && !interactiveRes.ok && !interactiveRes.taintedContext &&
        physicalWorkspaceBinding(this.workspaceRoot) === physicalRoot &&
        (afterGuardTree !== undefined ? afterGuardTree : await snapshotTree(this.workspaceRoot)) === guardTree &&
        nativeTargetsCurrent(this.workspaceRoot, nativeEdits, true)) {
      const pins = this.#reviewedRegressions(nativeEdits, admissionCutoff);
      if (pins) {
        interactiveRes.repairBinding = repairBinding;
        interactiveRes.repairEvidence = { version: 1, pins };
      }
    }
    const executionMs = Number((performance.now() - tExec0).toFixed(4));

    // The witness and the interactive provider are distinct invocations. Account for both
    // even if the second one fails, and never claim the interactive call was avoided.
    if (witnessOutcome) {
      const witnessTokens = Number(witnessOutcome.vlmTokensUsed ?? 0);
      interactiveRes = {
        ...interactiveRes,
        tokensUsed: Number(interactiveRes.tokensUsed ?? 0) + witnessTokens,
        modelInvoked: Boolean(interactiveRes.modelInvoked || witnessOutcome.vlmCalls || witnessTokens),
      };
    }
    // The live callback may have emitted a partial amount before the adapter
    // failed. Only terminal, complete reports may price the finalized turn.
    if (interactiveRes.usage) {
      interactiveRes.usage = { ...interactiveRes.usage, costUsd: turnMeter.unknownCalls ? null : turnMeter.reportedUsd };
    }
    // An approved edit continues the same turn. Preserve the first provider
    // response on the turn and receipt, metering only the additional work.
    const meteredTokens = interactiveRes.tokensUsed ?? 0;
    const pending = isApprovalResumption ? conv.turns.find(t => t.turnId === turnId && t.pendingApproval) : null;
    if (pending?.tokensUsed && pending.pendingApproval.operation?.startsWith('filesystem.')) {
      interactiveRes = {
        ...interactiveRes, modelInvoked: true, tokensUsed: meteredTokens + pending.tokensUsed,
        cachedTokens: (interactiveRes.cachedTokens ?? 0) + (pending.cachedTokens ?? 0),
        usage: interactiveRes.usage ?? pending.usage,
      };
    }
    if (workspaceChanged()) {
      return unverifiedTurn(staleWorkspace, executionMs, { tokensUsed: interactiveRes.tokensUsed ?? 0 }, meteredTokens);
    }
    if (!interactiveRes.ok) return blockedTurn(this, interactiveRes, executionMs, meteredTokens);

    function blockedTurn(host, interactiveRes, executionMs, newTokens = interactiveRes.tokensUsed ?? 0) {
      const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
      host.economics.recordExecution({
        taskId: turnId, tier: routed.routeTier || 'fast_islx', status: interactiveRes.status,
        tokensUsed: newTokens, latencyMs: totalWallMs, meter: turnMeter,
      });
      if (interactiveRes.status === 'APPROVAL_REQUIRED') {
        const lc = host._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.AWAITING_APPROVAL, {
          executionPath: effectivePath,
          detail: interactiveRes.approvalRequired?.reason || 'Flow Mode inline approval required',
          timingsPatch: { executionMs, totalWallMs },
        });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          status: 'AWAITING_APPROVAL',
          code: interactiveRes.approvalRequired?.code || 'APPROVAL_REQUIRED',
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          pendingApproval: interactiveRes.approvalRequired,
          usage: interactiveRes.usage, cachedTokens: interactiveRes.cachedTokens,
          toolCalls: interactiveRes.toolCalls || [],
          taintedContext: Boolean(taintedContext || interactiveRes.taintedContext),
          assistantText: interactiveRes.approvalRequired?.reason || 'Owner approval required before applying action.',
          tokensUsed: interactiveRes.tokensUsed || 0,
          timingsMs: lc.timingsMs,
        });
        host.pendingTurnResumptions.set(interactiveRes.approvalRequired.approvalId, {
          turnId,
          requestId,
          conversationId,
          originalInput: {
            ...input,
            // Recheck exactly the returned proposal when approved, without
            // invoking a provider a second time or charging a second turn.
            ...(interactiveRes.providerProposal && {
              ...interactiveRes.providerProposal,
              customRunner: localEditRunner('Applied approved edits.'),
            }),
            conversationId,
            requestId,
            taintedContext: Boolean(taintedContext || interactiveRes.taintedContext),
            taintReason,
            _resumingFromApproval: true,
            _existingTurnId: turnId,
          },
        });
        return {
          ok: false,
          status: 'AWAITING_APPROVAL',
          code: interactiveRes.approvalRequired?.code || 'APPROVAL_REQUIRED',
          reason: interactiveRes.approvalRequired?.reason || null,
          executionPath: effectivePath,
          approvalRequired: interactiveRes.approvalRequired,
          turn,
          lifecycle: lc,
        };
      }

      if (interactiveRes.status === 'CANCELLED') {
        if (interactiveRes.rollback?.ok) {
          host.rollbackHistory.push(interactiveRes.rollback);
        }
        const lc = host._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.CANCELLED, {
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          detail: interactiveRes.reason,
          timingsPatch: { executionMs, totalWallMs },
          provenancePatch: {
            checkpointId: interactiveRes.checkpointId || null,
            receiptId: interactiveRes.receipt?.receiptId || null,
          },
        });
        const turn = finalizeTurnRecord({
          createdAt: lc.createdAt,
          completedAt: lc.completedAt,
          status: 'CANCELLED',
          code: 'REQUEST_CANCELLED',
          lifecycleState: lc.state,
          executionPath: effectivePath,
          assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          checkpointId: interactiveRes.checkpointId || null,
          rollback: interactiveRes.rollback || null,
          receipt: interactiveRes.receipt || null,
          toolCalls: interactiveRes.toolCalls || [],
          assistantText: interactiveRes.text || interactiveRes.reason,
          tokensUsed: interactiveRes.tokensUsed || 0,
          timingsMs: lc.timingsMs,
        });
        return {
          ok: false,
          status: 'CANCELLED',
          code: 'REQUEST_CANCELLED',
          reason: interactiveRes.reason,
          executionPath: effectivePath,
          rollback: interactiveRes.rollback || null,
          receipt: interactiveRes.receipt || null,
          turn,
          lifecycle: lc,
        };
      }

      const editDetails = interactiveRes.precheck
        ? { precheck: interactiveRes.precheck, diagnostics: interactiveRes.precheck.diagnostics, receiptVerified: false }
        : interactiveRes.verification?.nativeEdits ? {
            verification: interactiveRes.verification, diagnostics: interactiveRes.verification.nativeEdits.diagnostics ?? [],
            receiptVerified: false, executedModelId: interactiveRes.modelId,
            ...(interactiveRes.repairBinding ? {
              repairBinding: interactiveRes.repairBinding, repairEvidence: interactiveRes.repairEvidence,
              repairExpiresAtMs: Date.now() + 15 * 60_000,
            } : {}),
          } : { receiptVerified: false };
      const state = interactiveRes.status === 'ABSTAINED'
        ? REQUEST_LIFECYCLE_STATES.ABSTAINED : REQUEST_LIFECYCLE_STATES.FAILED;
      const lc = host._transitionLifecycle(requestId, state, {
        executionPath: effectivePath,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        detail: interactiveRes.reason || interactiveRes.status,
        timingsPatch: { executionMs, totalWallMs },
      });
      host.eventStream.emit(
        'execution_error',
        { code: interactiveRes.code || interactiveRes.status, reason: interactiveRes.reason },
        { requestId, conversationId },
      );
      const turn = finalizeTurnRecord({
        createdAt: lc.createdAt,
        completedAt: lc.completedAt,
        status: interactiveRes.status,
        code: interactiveRes.code || interactiveRes.status,
        lifecycleState: lc.state,
        executionPath: effectivePath,
        assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
        ...editDetails,
        conflicts: interactiveRes.conflicts || null,
        toolCalls: interactiveRes.toolCalls || [],
        usage: interactiveRes.usage, cachedTokens: interactiveRes.cachedTokens,
        checkpointId: interactiveRes.checkpointId, rollback: interactiveRes.rollback,
        // An agent failure is the turn's error, shown once; it is not a reply the next agent should read back.
        ...(interactiveRes.code === 'PROVIDER_FAILED'
          ? { error: interactiveRes.reason, assistantText: '', ...(interactiveRes.partialText ? { partialText: interactiveRes.partialText } : {}) }
          // The agent did answer; only the check of its edits failed. Keep what it said next to the reason.
          : interactiveRes.verification?.nativeEdits && (interactiveRes.partialText || interactiveRes.text)
            ? { error: interactiveRes.reason, assistantText: interactiveRes.partialText || interactiveRes.text }
          : { assistantText: interactiveRes.reason || 'Interactive turn blocked.' }),
        tokensUsed: interactiveRes.tokensUsed || 0,
        timingsMs: lc.timingsMs,
      });
      return {
        ok: false,
        status: interactiveRes.status,
        code: interactiveRes.code || interactiveRes.status,
        reason: interactiveRes.reason || null,
        ...editDetails,
        conflicts: interactiveRes.conflicts || null,
        executionPath: effectivePath,
        turn,
        lifecycle: lc,
      };
    }

    // Completed interactive turn -> Verify, Sign Receipt, Optional Flywheel Admission, Complete
    this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.VERIFYING, {
      detail: 'Finalizing verification & Computational Capital accounting',
      timingsPatch: { executionMs },
    });

    const tVer0 = performance.now();
    const untrustedReport = nativeEdits && (!nativeAttempt || nativeAttempt.reportHash !== this._sha256(nativeEdits));
    if (nativeEdits && (untrustedReport || !nativeEdits.ok || physicalWorkspaceBinding(this.workspaceRoot) !== physicalRoot ||
        !nativeTargetsCurrent(this.workspaceRoot, nativeEdits) || !consumePublication(nativeEdits))) {
      const code = 'NATIVE_EDIT_UNVERIFIED';
      const reason = untrustedReport
        ? 'The native edit report does not match this request. Review the current workspace.'
        : 'Checked files changed before verification finished. Review the current workspace.';
      return blockedTurn(this, {
        ...interactiveRes, ok: false, status: 'UNVERIFIED', code, reason,
        verification: { ...interactiveRes.verification, nativeEdits: { ...nativeEdits, ok: false, unconfirmed: true, code, reason } },
      }, executionMs, meteredTokens);
    }
    if (inspection) {
      const checked = inspection.finish();
      if (!checked.ok) return unverifiedTurn(checked, executionMs);
      interactiveRes.text = checked.text;
      interactiveRes.verification = checked.verification;
    }
    let assuranceClass = ASSURANCE_CLASSES.UNVERIFIED;
    if (inspection) {
      assuranceClass = ASSURANCE_CLASSES.STATIC_ANALYSIS;
    } else if (witnessOutcome?.ok) {
      assuranceClass = ASSURANCE_CLASSES.RUNTIME_WITNESSED;
    } else if (!localCheck && input.testsValidated === true) {
      assuranceClass = ASSURANCE_CLASSES.TEST_VALIDATED;
    } else if (interactiveRes.verification?.ran && interactiveRes.verification.status === 'STATIC_CHECKS_PASSED') {
      assuranceClass = ASSURANCE_CLASSES.STATIC_ANALYSIS;
    }

    const canSuggest = !scopeGuard && !guardRun.overlapped && !taintedContext && !interactiveRes.taintedContext &&
      !input.candidateCapability && (!input.customRunner || localEditRunners.has(input.customRunner)) &&
      interactiveRes.verification?.status !== 'ISSUES_DETECTED' &&
      physicalRoot && physicalRoot === physicalWorkspaceBinding(this.workspaceRoot);
    const editedFunctions = canSuggest ? editedFunctionCandidates(this, interactiveRes) : [];
    const learnedRepair = repairContext && !suggestion && !interactiveRes.appliedSteerNotes?.length &&
      editedFunctions.length && (turnModelId === 'auto' || isTeacher(turnProviderId, turnModelId))
      ? await captureRepair(this, repairContext, interactiveRes, editedFunctions, review) : undefined;
    const repairLesson = learnedRepair
      ? { status: 'promoted', tests: learnedRepair.tests, failedBefore: learnedRepair.failedBefore }
      : suggestion ? {
          status: editedFunctions.some(f => f.path === repairContext.path && f.sourceHash === suggestion.sourceHash)
            ? 'reproduced' : 'suggested',
          lesson: suggestion.lesson, sourceReceipt: suggestion.sourceReceipt, tests: suggestion.tests,
        } : undefined;
    const { receipt: turnReceipt, check: receiptCheck } = this._signAndCheckTurn({
      workspaceNamespaceHash,
      ok: true,
      status: 'EXECUTED',
      decision: effectivePath,
      code: 'INTERACTIVE_TURN_COMPLETED',
      ...(localCheck ? { localCheck } : {}),
      modelInvoked: !localCheck && interactiveRes.modelInvoked === true,
      ...(input.customRunner ? { customRunner: true } : {}),
      ...(inspection ? {
        callerReportSha256: this._sha256(interactiveRes.verification.callers),
        projectSnapshotSha256: interactiveRes.verification.snapshotHash,
        baselineErrors: interactiveRes.verification.baselineErrors,
      } : {}),
      ...(editedFunctions.length ? { editedFunctionsSha256: this._sha256(editedFunctions) } : {}),
      ...(learnedRepair ? { learnedRepairSha256: this._sha256(learnedRepair) } : {}),
      ...(repairLesson ? { repairLesson } : {}),
      ...(nativeEdits ? { nativeEditsSha256: this._sha256(nativeEdits) } : {}),
      requestId,
      turnId,
      intentHash: this._sha256(prompt),
      outputHash: this._sha256(interactiveRes.text ?? ''),
      conversationId,
      sessionId: interactiveRes.sessionId,
      providerId: interactiveRes.providerId,
      modelId: interactiveRes.modelId,
      assuranceClass,
      modifiedFiles: interactiveRes.modifiedRelPaths,
      checkpointId: interactiveRes.checkpoint?.checkpointId || null,
      tokensUsed: interactiveRes.tokensUsed || 0,
      fabricatedTokens: false,
    });
    if (!receiptCheck.valid) {
      return unverifiedTurn(receiptCheck, executionMs, {
        checkpoint: interactiveRes.checkpoint, checkpointId: interactiveRes.checkpoint?.checkpointId,
        modifiedFiles: interactiveRes.modifiedRelPaths, toolCalls: interactiveRes.toolCalls,
        usage: interactiveRes.usage, tokensUsed: interactiveRes.tokensUsed || 0,
      }, meteredTokens);
    }
    let admittedCapability = null;
    if (receiptCheck.valid && input.candidateCapability && typeof input.candidateCapability === 'object') {
      admittedCapability = await this.admitCapability({
        ...input.candidateCapability,
        requestId,
        originModelId: interactiveRes.modelId,
        originProviderId: interactiveRes.providerId,
        taintedSource: Boolean(taintedContext || interactiveRes.taintedContext),
      });
    }

    const verificationMs = Number((performance.now() - tVer0).toFixed(4));
    const totalWallMs = Number((performance.now() - tWall0).toFixed(3));
    const cpuDelta = process.cpuUsage(cpuStart);
    const hostComputeUsd = Number((((cpuDelta.user + cpuDelta.system) / 1000) * HOST_USD_PER_MS).toFixed(8));

    const effectiveTier = routed.routeTier || 'fast_islx';
    this.economics.recordExecution({
      taskId: turnId,
      tier: effectiveTier,
      status: 'EXECUTED',
      tokensUsed: meteredTokens, meter: turnMeter,
      latencyMs: totalWallMs,
      hostComputeUsd,
      capabilityId: hybridEvidence?.capabilityId || null,
      receiptVerified: Boolean(receiptCheck.valid),
    });

    let capitalItem = null;
    if (witnessOutcome?.ok) {
      capitalItem = this._recordCapitalItem({
        conversationId,
        requestId,
        kind: 'browser_witnessed',
        assuranceClass: ASSURANCE_CLASSES.RUNTIME_WITNESSED,
        tokensUsed: interactiveRes.tokensUsed,
        cachedTokens: interactiveRes.cachedTokens ?? 0,
        avoidedTokensEstimate: 0,
        latencyMs: totalWallMs,
        lookupMs: routed.lookupMs,
        executionMs,
        executedModelId: interactiveRes.modelId,
        receiptId: turnReceipt.receiptId,
        receiptVerified: Boolean(receiptCheck.valid),
      });
    } else if (interactiveRes.modelInvoked || (interactiveRes.tokensUsed || 0) > 0 || hybridEvidence) {
      capitalItem = this._recordCapitalItem({
        conversationId,
        requestId,
        kind: 'model_assisted',
        assuranceClass,
        capabilityId: hybridEvidence?.capabilityId || null,
        tokensUsed: interactiveRes.tokensUsed || 0,
        cachedTokens: interactiveRes.cachedTokens || 0,
        // The agent ran this turn; what SkimpCode's evidence saved inside it is not measured, so it claims nothing.
        avoidedTokensEstimate: 0,
        latencyMs: totalWallMs,
        lookupMs: routed.lookupMs,
        executionMs,
        executedModelId: interactiveRes.modelId,
        receiptId: turnReceipt.receiptId,
        receiptVerified: Boolean(receiptCheck.valid),
      });
    }

    const lc = this._transitionLifecycle(requestId, REQUEST_LIFECYCLE_STATES.COMPLETED, {
      executionPath: effectivePath,
      assuranceClass,
      detail: 'Interactive turn completed',
      timingsPatch: { verificationMs, receiptMs: verificationMs, totalWallMs },
      provenancePatch: {
        checkpointId: interactiveRes.checkpoint?.checkpointId || null,
        receiptId: turnReceipt.receiptId,
        receiptHash: turnReceipt.coreSha256,
        witnessId: witnessOutcome?.witnessId || null,
        executedModelId: interactiveRes.modelId,
        providerId: interactiveRes.providerId,
        sessionLifecycle: interactiveRes.sessionLifecycle,
      },
    });

    const turn = finalizeTurnRecord({
      createdAt: lc.createdAt,
      completedAt: lc.completedAt,
      status: 'EXECUTED',
      code: 'INTERACTIVE_TURN_COMPLETED',
      lifecycleState: lc.state,
      ...(editedFunctions.length ? { functionSuggestion: 'edit', functionSuggestionRef: editedFunctions[0].path } : {}),
      ...(repairLesson ? { repairLesson } : {}),
      executionPath: effectivePath,
      routeTier: effectiveTier,
      sessionMode: 'interactive',
      assuranceClass,
      modifiedFiles: interactiveRes.modifiedRelPaths,
      diffFiles: interactiveRes.checkpoint?.affectedFiles || [],
      checkpoint: interactiveRes.checkpoint || null,
      checkpointId: interactiveRes.checkpoint?.checkpointId || null,
      verification: interactiveRes.verification || null,
      toolCalls: interactiveRes.toolCalls || [],
      hybridEvidence,
      witnessOutcome,
      admittedCapability,
      pendingApproval: null,
      receipt: turnReceipt,
      receiptVerified: Boolean(receiptCheck.valid),
      capital: capitalItem,
      executedModelId: interactiveRes.modelId,
      providerId: interactiveRes.providerId,
      taintedContext: Boolean(taintedContext || interactiveRes.taintedContext),
      assistantText: interactiveRes.text,
      tokensUsed: interactiveRes.tokensUsed || 0,
      cachedTokens: interactiveRes.cachedTokens || 0,
      usage: interactiveRes.usage ?? null,
      savings: interactiveRes.savings ?? null,
      planUsage: interactiveRes.planUsage ?? null,
      planUsageBefore: interactiveRes.planUsageBefore ?? null,
      timingsMs: lc.timingsMs,
    }, editedFunctions, learnedRepair);

    this.eventStream.emit('execution_completed', { turn, lifecycle: lc, receipt: turnReceipt }, { requestId, conversationId });
    this.eventStream.emit('turn_completed', { turn, lifecycle: lc, receipt: turnReceipt }, { requestId, conversationId });

    return {
      ok: true,
      status: 'EXECUTED',
      executionPath: effectivePath,
      routeTier: effectiveTier,
      sessionMode: 'interactive',
      assuranceClass,
      text: interactiveRes.text,
      modifiedFiles: interactiveRes.modifiedRelPaths,
      checkpoint: interactiveRes.checkpoint || null,
      verification: interactiveRes.verification || null,
      toolCalls: interactiveRes.toolCalls || [],
      hybridEvidence,
      witnessOutcome,
      admittedCapability,
      receipt: turnReceipt,
      receiptVerified: Boolean(receiptCheck.valid),
      capital: capitalItem,
      turn,
      lifecycle: lc,
      metrics: {
        latencyMs: totalWallMs,
        lookupMs: routed.lookupMs,
        executionMs,
        tokensUsed: interactiveRes.tokensUsed || 0,
        fabricatedTokens: false,
        modelInvoked: interactiveRes.modelInvoked,
        modelId: interactiveRes.modelId,
        deterministic: !interactiveRes.modelInvoked,
      },
    };
  }

  /**
   * Single Canonical Workspace Bridge Command Handler (`islx.workspace-contract/v1`).
   * Validates untrusted renderer payloads, rejects injected `approvalGrant`s, and dispatches
   * all `WORKSPACE_COMMAND_TYPES`.
   */
  async handleBridgeCommand(rawEnvelope, opts = { trustedInternalCaller: false }) {
    const validated = validateWorkspaceCommand(rawEnvelope, {
      trustedInternalCaller: Boolean(opts?.trustedInternalCaller),
    });
    if (!validated.ok) {
      return {
        ok: false,
        contractVersion: WORKSPACE_CONTRACT_VERSION,
        requestId: typeof rawEnvelope?.requestId === 'string' ? rawEnvelope.requestId : null,
        code: validated.code,
        reason: validated.reason,
      };
    }

    await this.init();
    const { type, requestId, idempotencyKey, payload } = validated.envelope;
    const thread = this.conversations.get(payload.conversationId || this.activeConversationId);
    if (thread && thread.projectRoot !== this.workspaceRoot && [
      'workspace.createConversation', 'workspace.switchConversation', 'workspace.sendMessage',
      'workspace.configureModel', 'workspace.steerSession', 'workspace.cancelRequest',
    ].includes(type)) {
      return { ok: false, code: 'CONVERSATION_WORKSPACE_MISMATCH', requestId,
        reason: 'Open this conversation’s repository before continuing.' };
    }

    switch (type) {
      case 'workspace.getSnapshot': {
        // The snapshot goes over IPC once, under `snapshot` (the only place the renderer reads it).
        const snapshot = await this.getUnifiedSnapshot(payload);
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          snapshot,
        };
      }

      case 'workspace.openProject': {
        const targetRepo = payload.repoPath || payload.rootPath || payload.path || this.workspaceRoot;
        const opened = await this.openProject(targetRepo, payload);
        const snapshot = await this.getUnifiedSnapshot();
        return {
          ...opened,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          snapshot,
        };
      }

      case 'workspace.listFiles': {
        const listAuth = this.flowAuthority.evaluateBoundary({
          operation: 'filesystem.list',
          targetResource: payload.dir || '.',
          requestId,
          conversationId: this.activeConversationId,
        });
        if (!listAuth.allowed) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: listAuth.code,
            reason: listAuth.reason,
            files: [],
          };
        }
        const files = this.sessionManager.listWorkspaceFiles({
          maxFiles: Number(payload.maxFiles) || 400,
          forceRefresh: Boolean(payload.forceRefresh),
        });
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          workspaceRoot: this.workspaceRoot,
          files,
        };
      }

      case 'workspace.readFile': {
        const relPath = String(payload.relPath || payload.path || '').trim();
        const readAuth = this.flowAuthority.evaluateBoundary({
          operation: 'filesystem.read',
          targetResource: relPath,
          requestId,
          conversationId: this.activeConversationId,
        });
        if (!readAuth.allowed) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: readAuth.code,
            reason: readAuth.reason,
          };
        }
        const contained = resolveContainedWorkspacePath(this.workspaceRoot, relPath);
        if (!contained.inside || !contained.absPath) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: contained.code,
            reason: `Path "${relPath}" is outside workspace root.`,
          };
        }
        if (!existsSync(contained.absPath)) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'FILE_NOT_FOUND',
            reason: `File "${contained.relPath}" does not exist.`,
          };
        }
        const st = lstatSync(contained.absPath);
        if (st.isSymbolicLink() || !st.isFile()) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'NOT_A_REGULAR_FILE',
            reason: `Target "${contained.relPath}" is not a regular file.`,
          };
        }
        if (isDatalessStat(st)) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'DATALESS_CLOUD_STUB_SKIPPED',
            reason: `File "${contained.relPath}" is an unmaterialized iCloud dataless stub (blocks === 0).`,
          };
        }
        const maxBytes = Math.min(Math.max(1024, Number(payload.maxBytes) || 512_000), 2_000_000);
        if (st.size > maxBytes) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'FILE_TOO_LARGE',
            reason: `File "${contained.relPath}" (${st.size} bytes) exceeds read limit (${maxBytes} bytes).`,
          };
        }
        const content = readFileSync(contained.absPath, 'utf8');
        const injectionScan = inspectUntrustedContentForInjection(content, `file:${contained.relPath}`);
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          relPath: contained.relPath,
          absPath: contained.absPath,
          sizeBytes: st.size,
          lineCount: content.split('\n').length,
          content,
          injectionScan,
        };
      }

      case 'workspace.sendMessage': {
        const editorPaths = Array.isArray(payload.proposedEdits) ? payload.proposedEdits.map((e) => e?.path).filter(Boolean) : [];
        const turnRes = await this.submitConversationTurn({
          ...payload,
          takeover: undefined, // the host's own word to an agent, never a window's
          background: undefined,
          // Editor saves carry their own edits: authority + checkpoint still apply, no model is woken.
          ...(payload.manualEdit === true && editorPaths.length > 0
            ? {
                customRunner: localEditRunner(`Saved ${editorPaths.join(', ')} from the editor.`),
              }
            : {}),
          // The composer's Full-stack app badge. The host owns the runner; a renderer can only ask for it.
          ...(payload.buildApp === true && typeof this.options.buildApp === 'function' ? { customRunner: this.options.buildApp } : {}),
          requestId: payload.requestId || requestId,
          idempotencyKey,
        });
        // Keep observed examples in the host until a scoped review request.
        const { abstractionProposal: _privateProposal, ...publicTurn } = turnRes;
        return {
          ...publicTurn,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId: payload.requestId || requestId,
        };
      }

      case 'workspace.steerSession': {
        const convId = payload.conversationId || this.activeConversationId;
        if (this.conversations.get(convId)?.archivedAt) {
          return { ok: false, contractVersion: WORKSPACE_CONTRACT_VERSION, requestId,
            code: 'CONVERSATION_ARCHIVED', reason: 'Restore this conversation before steering it.' };
        }
        if (['queue', 'steer', 'interrupt'].includes(payload.mode) && this.isLocalFunctionPrompt(payload.prompt)) {
          return { ok: false, code: 'LOCAL_FUNCTION_REQUIRES_TURN', contractVersion: WORKSPACE_CONTRACT_VERSION, requestId,
            reason: 'Run local functions in a separate turn. They cannot be sent to a running agent.' };
        }
        const steerRes = await this.sessionManager.steerSession(convId, {
          mode: payload.mode,
          prompt: payload.prompt || '',
          queueId: payload.queueId || '',
          starting: this.#isRunning(convId),
          onDispatchQueued: async (cleanPrompt) =>
            this.submitConversationTurn({
              [queuedTurn]: true,
              conversationId: convId,
              prompt: cleanPrompt,
            }),
        });
        return {
          ...steerRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.cancelRequest': {
        const targetReqId = payload.targetRequestId || payload.requestId || null;
        let convId = payload.conversationId || this.activeConversationId;
        if (targetReqId) {
          const tracked = this.lifecycleTracker.get(targetReqId);
          if (tracked?.conversationId) convId = tracked.conversationId;
        }
        const cancelRes = await this.sessionManager.steerSession(convId, { mode: 'cancel' });
        if (targetReqId) {
          const tracked = this.lifecycleTracker.get(targetReqId);
          if (
            tracked &&
            ![
              REQUEST_LIFECYCLE_STATES.COMPLETED,
              REQUEST_LIFECYCLE_STATES.ABSTAINED,
              REQUEST_LIFECYCLE_STATES.CLARIFICATION_REQUIRED,
              REQUEST_LIFECYCLE_STATES.CANCELLED,
              REQUEST_LIFECYCLE_STATES.FAILED,
              REQUEST_LIFECYCLE_STATES.RECOVERED,
            ].includes(tracked.state)
          ) {
            try {
              this._transitionLifecycle(targetReqId, REQUEST_LIFECYCLE_STATES.CANCELLED, {
                detail: 'Cancelled via workspace.cancelRequest',
              });
            } catch {
              // Active turn handler will finalize transition if mid-flight
            }
          }
        }
        return {
          ...cancelRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          cancelledRequestId: targetReqId,
        };
      }

      case 'workspace.resolvePreview': {
        const prompt = String(payload.prompt || '').trim();
        const bound = bindLocalRequest(this, payload, prompt);
        const localCheck = this.#localCheckId(prompt, bound);
        const routed = routeConversation({
          resolver: this.runtime.resolver, prompt,
          capabilityId: bound.capabilityId || payload.capabilityId || null,
          explicitInputs: bound.inputs || payload.inputs || null,
          bindingIssue: bound.issue, strictLocal: bound.strictLocal,
          domain: payload.domain || null,
          authority: { scope: this.defaultAuthority?.scope || 'read_only' },
        }, localCheck);
        if (routed.resolution.capability) {
          let integrity = this.#verifyExecutionPlan(routed.resolution);
          if (integrity.ok && bound.strictLocal && routed.executionPath === EXECUTION_PATHS.VERIFIED_DIRECT) {
            integrity = this.runtime.compoundingEngine.registry.previewInputs(routed.resolution.capability.key, routed.mergedInputs);
          }
          if (!integrity.ok) {
            routed.executionPath = EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION;
            routed.routeTier = null;
            routed.resolution = { ...integrity, decision: 'ABSTAIN' };
          }
        }
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          preview: {
            executionPath: routed.executionPath,
            routeTier: routed.routeTier,
            sessionMode: routed.sessionMode,
            requiresElevatedApproval: routed.requiresElevatedApproval,
            decision: routed.resolution.decision,
            code: routed.resolution.code,
            reason: routed.resolution.reason || null,
            capability: routed.resolution.capability || null,
            confidence: routed.resolution.confidence ?? 0,
            contrastiveMargin: routed.resolution.contrastiveMargin ?? 0,
            lookupMs: routed.lookupMs,
            clarification: routed.clarification,
          },
        };
      }

      case 'workspace.respondApproval': {
        const res = await this.respondToApproval(payload.approvalId, {
          approve: Boolean(payload.approve),
          grantScopeMode: payload.grantScopeMode || payload.scopeMode || 'single_use',
          inputSource: payload.inputSource || 'pointer',
          deliberateFocus: payload.deliberateFocus,
          focusedControlVerified: payload.focusedControlVerified,
          actor: payload.actor || 'workspace-owner',
        });
        return {
          ...res,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.setFlowPolicy': {
        const nextMode = this.flowAuthority.setMode(payload.mode || FLOW_MODES.FLOW);
        const flowPolicy = this.getFlowPolicy();
        this.eventStream.emit(
          'session_updated',
          { action: 'flow_policy_updated', flowPolicy },
          { conversationId: this.activeConversationId },
        );
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          mode: nextMode,
          flowPolicy,
        };
      }

      case 'workspace.listConversations': {
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          activeConversationId: this.activeConversationId,
          conversations: this.listConversations(),
        };
      }

      case 'workspace.createConversation': {
        const newId =
          payload.conversationId || `conv_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const wantModelOpts = payload.reasoningEffort !== undefined || payload.fastMode !== undefined;
        const targetProviderId = payload.providerId || this.activeModelConfig.providerId;
        const inheritedModelId =
          targetProviderId === this.activeModelConfig.providerId
            ? this.activeModelConfig.modelId
            : (PROVIDER_PROFILES[targetProviderId]?.defaultModelId || null);
        const resolvedModelId = payload.modelId || inheritedModelId;
        const { conv } = await this._ensureConversationRecord(newId, {
          title: payload.title || 'New Thread',
          providerId: targetProviderId,
          modelId: resolvedModelId,
          persist: !wantModelOpts,
        });
        if (payload.activate !== false) {
          if (newId !== this.activeConversationId) this.#restoreObservations(newId);
          this.activeConversationId = newId;
        }
        if (wantModelOpts) {
          await this.configureModel({
            conversationId: newId,
            providerId: targetProviderId,
            modelId: resolvedModelId || conv.modelConfig.modelId,
            reasoningEffort: payload.reasoningEffort,
            fastMode: payload.fastMode,
          });
        }
        const serialized = this._serializeConversation(conv);
        this.eventStream.emit(
          'session_updated',
          { action: 'conversation_created', conversation: serialized },
          { conversationId: newId },
        );
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          activeConversationId: this.activeConversationId,
          conversation: serialized,
        };
      }

      case 'workspace.switchConversation': {
        const targetId = String(payload.conversationId || '').trim();
        if (!targetId) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'MISSING_CONVERSATION_ID',
            reason: 'Provide a valid conversationId to switch threads.',
          };
        }
        const existing = this.conversations.get(targetId);
        if (!existing && !payload.createIfMissing) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'CONVERSATION_NOT_FOUND',
            reason: `Conversation "${targetId}" does not exist.`,
          };
        }
        const { conv } = await this._ensureConversationRecord(targetId);
        if (targetId !== this.activeConversationId) this.#restoreObservations(targetId);
        this.activeConversationId = targetId;
        const serialized = this._serializeConversation(conv);
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          activeConversationId: this.activeConversationId,
          conversation: serialized,
        };
      }

      case 'workspace.setConversationArchived': {
        const conv = this.conversations.get(payload.conversationId);
        const base = { contractVersion: WORKSPACE_CONTRACT_VERSION, requestId };
        if (!conv) {
          return { ...base, ok: false, code: 'CONVERSATION_NOT_FOUND', reason: 'Conversation does not exist.' };
        }
        if (typeof payload.archived !== 'boolean') {
          return { ...base, ok: false, code: 'INVALID_ARCHIVE_STATE', reason: 'Provide a boolean archived state.' };
        }
        const session = this.sessionManager.sessions.get(conv.conversationId);
        if (payload.archived && (session?.activeRun || session?.pendingQueue.length ||
            conv.turns.some((turn) => IN_FLIGHT_STATES.has(turn.lifecycleState)))) {
          return { ...base, ok: false, code: 'CONVERSATION_BUSY', reason: 'Finish or cancel pending work before archiving.' };
        }
        if (Boolean(conv.archivedAt) !== payload.archived) {
          conv.archivedAt = payload.archived ? new Date().toISOString() : null;
          if (conv.conversationId === this.activeConversationId) this.#restoreObservations(conv.conversationId);
          this._persistConversationEntity(conv, session);
          this.eventStream.emit('session_updated', {
            action: 'conversation_archive_changed', archivedAt: conv.archivedAt,
          }, { conversationId: conv.conversationId });
        }
        return { ...base, ok: true, archivedAt: conv.archivedAt || null };
      }

      case 'workspace.deleteConversation': {
        const conv = this.conversations.get(payload.conversationId);
        const base = { contractVersion: WORKSPACE_CONTRACT_VERSION, requestId };
        if (!conv) {
          return { ...base, ok: false, code: 'CONVERSATION_NOT_FOUND', reason: 'Conversation does not exist.' };
        }
        const session = this.sessionManager.sessions.get(conv.conversationId);
        if (session?.activeRun || session?.pendingQueue.length ||
            conv.turns.some((turn) => IN_FLIGHT_STATES.has(turn.lifecycleState))) {
          return { ...base, ok: false, code: 'CONVERSATION_BUSY', reason: 'Finish or cancel pending work before deleting.' };
        }
        if (!this.#observations.retire(this, conv)) {
          return { ...base, ok: false, code: 'DELETE_UNCONFIRMED', reason: 'Could not retire saved observations for this conversation.' };
        }
        this.conversations.delete(conv.conversationId);
        this.sessionManager.sessions.delete(conv.conversationId);
        // Never leave the host pointing at a deleted thread; the client's follow-up switch just confirms this.
        if (conv.conversationId === this.activeConversationId) {
          this.activeConversationId = this._mostRecentConversationId() || 'conv_main';
          this.#restoreObservations(this.activeConversationId);
        }
        this._scheduleConversationSave();
        this.eventStream.emit('session_updated', { action: 'conversation_deleted' }, { conversationId: conv.conversationId });
        return { ...base, ok: true };
      }

      case 'workspace.getTurnReview': {
        const base = { contractVersion: WORKSPACE_CONTRACT_VERSION, requestId };
        const conv = this.conversations.get(payload.conversationId);
        if (conv?.projectRoot !== this.workspaceRoot) return { ...base, ok: false, code: 'REVIEW_WORKSPACE_CHANGED' };
        const turn = conv.turns.find(t => t.turnId === payload.turnId);
        if (!turn?.review) return { ...base, ok: false, code: 'NO_REVIEW', reason: 'This turn has no recorded change set.' };
        const root = this.workspaceRoot;
        const current = () => !this.#openingProject && this.workspaceRoot === root && this.conversations.get(conv.conversationId) === conv &&
          (!turn.review.workspaceBinding || turn.review.workspaceBinding === physicalWorkspaceBinding(root));
        if (!current()) return { ...base, ok: false, code: 'REVIEW_WORKSPACE_CHANGED' };
        const built = await buildTurnReview(root, turn.review.before, turn.review.after);
        const treeNow = await snapshotTree(root);
        if (!current()) return { ...base, ok: false, code: 'REVIEW_WORKSPACE_CHANGED' };
        return {
          ...base,
          ok: true,
          review: { ...built, overlapped: Boolean(turn.review.overlapped) },
          treeNow,
          current: treeNow === turn.review.after,
          receipts: turn.receipts || [],
        };
      }

      case 'workspace.recordTurnReceipt': {
        const base = { contractVersion: WORKSPACE_CONTRACT_VERSION, requestId };
        const conv = this.conversations.get(payload.conversationId);
        const turn = conv?.turns?.find((t) => t.turnId === payload.turnId);
        if (!turn?.review) return { ...base, ok: false, code: 'NO_REVIEW', reason: 'This turn has no recorded change set.' };
        // Only the main process can supply this callback, after checking the sender and logging user approval.
        if (typeof opts.runReviewCommand !== 'function' || Object.keys(payload).some(k => !['command', 'conversationId', 'turnId'].includes(k))) {
          return { ...base, ok: false, code: 'UNTRUSTED_CHECK_RESULT', reason: 'A check must run in the desktop host.' };
        }
        const command = typeof payload.command === 'string' ? payload.command.trim() : '';
        if (!command || command.length > 2000) return { ...base, ok: false, code: 'INVALID', reason: 'Invalid command.' };
        const root = this.workspaceRoot;
        const binding = physicalWorkspaceBinding(root);
        const sameProject = () => binding && binding === turn.review.workspaceBinding &&
          binding === physicalWorkspaceBinding(root) && !this.#openingProject && !conv.archivedAt &&
          root === this.workspaceRoot && root === conv.projectRoot &&
          this.conversations.get(conv.conversationId) === conv && conv.turns.includes(turn);
        const changed = { ...base, ok: false, code: 'REVIEW_WORKSPACE_CHANGED', reason: 'The review project changed.' };
        if (!sameProject()) return changed;
        const treeAtRun = await snapshotTree(root);
        if (!treeAtRun || !sameProject()) return changed;
        const result = await opts.runReviewCommand(command, root);
        if (!sameProject()) return changed;
        const check = await makeReceipt(root, turn.review, {
          ...result, command, treeAtRun, workspaceBinding: binding, redactReviewText: opts.redactReviewText,
        });
        if (!sameProject()) return changed;
        const signed = this._signAndCheckTurn(this._reviewBinding(conv, turn, check));
        if (!signed.check.valid) return { ...base, ok: false, code: signed.check.code, reason: signed.check.reason };
        const receipt = { ...check, attestation: signed.receipt };
        const previous = turn.receipts;
        turn.receipts = [...(previous || []), receipt].slice(-20);
        if (!this._saveConversations()) {
          turn.receipts = previous;
          return { ...base, ok: false, code: 'REVIEW_SAVE_FAILED',
            reason: 'The command ran, but its receipt could not be saved. Check the project before running again.' };
        }
        this._persistConversationEntity(conv, this.sessionManager.sessions.get(conv.conversationId));
        this.eventStream.emit('session_updated', { action: 'turn_receipt', turnId: turn.turnId }, { conversationId: conv.conversationId });
        return { ...base, ok: true, receipt };
      }

      case 'workspace.setConversationLocks': {
        const conv = this.conversations.get(payload.conversationId);
        const base = { contractVersion: WORKSPACE_CONTRACT_VERSION, requestId };
        if (!conv) {
          return { ...base, ok: false, code: 'CONVERSATION_NOT_FOUND', reason: 'Conversation does not exist.' };
        }
        const locks = normalizeLocks(payload.locks);
        conv.locks = hasLocks(locks) ? locks : null;
        this._persistConversationEntity(conv, this.sessionManager.sessions.get(conv.conversationId));
        this._saveConversations();
        this.eventStream.emit('session_updated', { action: 'conversation_locks_changed', locks: conv.locks }, { conversationId: conv.conversationId });
        return { ...base, ok: true, locks: conv.locks };
      }

      case 'workspace.configureModel': {
        const configured = await this.configureModel({
          conversationId: payload.conversationId || this.activeConversationId,
          providerId: payload.providerId || this.activeModelConfig.providerId,
          modelId: payload.modelId || null,
          reasoningEffort: payload.reasoningEffort,
          fastMode: payload.fastMode,
        });
        return {
          ...configured,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.previewRollback': {
        const convId = payload.conversationId || this.activeConversationId;
        const checkpointId =
          payload.checkpointId ||
          this.recoveryEngine.findCheckpointByTurnOffset(convId, payload.turnsBack || 1)?.checkpointId ||
          null;
        if (!checkpointId) {
          return {
            ok: false,
            canRollback: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'CHECKPOINT_NOT_FOUND',
            reason: 'No committed checkpoint found to preview rollback.',
          };
        }
        const preview = this.recoveryEngine.previewRollback(checkpointId);
        return {
          ...preview,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.executeRollback': {
        const convId = payload.conversationId || this.activeConversationId;
        let checkpointId = payload.checkpointId || null;
        if (!checkpointId && payload.turnId) {
          const conv = this.conversations.get(convId);
          checkpointId = conv?.turns.find((t) => t.turnId === payload.turnId)?.checkpointId || null;
        }
        if (!checkpointId) {
          checkpointId =
            this.recoveryEngine.findCheckpointByTurnOffset(convId, payload.turnsBack || 1)?.checkpointId || null;
        }
        if (!checkpointId) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'CHECKPOINT_NOT_FOUND',
            reason: 'No committed checkpoint found to roll back.',
          };
        }
        const rbRes = this.executeCheckpointRollback(checkpointId, {
          actor: payload.actor || 'workspace-owner',
          conversationId: convId,
        });
        return {
          ...rbRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.redoRecovery': {
        const redoRes = this.redoCheckpointRecovery(payload.rollbackId, {
          actor: payload.actor || 'workspace-owner',
        });
        return {
          ...redoRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.replayTimeline': {
        const fromSeq = payload.fromSeq ?? 1;
        const toSeq = payload.toSeq ?? Infinity;
        const replayRes = await this.replayTimeline({ fromSeq, toSeq });
        const timeline = await this.getStateTimeline({ fromSeq, toSeq });
        return {
          ok: Boolean(replayRes.ok ?? true),
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          ...replayRes,
          timeline,
        };
      }

      case 'workspace.reviewFunction':
      case 'workspace.reviewFunctionRepair':
      case 'workspace.reviewFunctionReuse':
      case 'workspace.applyFunctionReuse':
      case 'workspace.applyFunctionRepair':
      case 'workspace.saveFunction':
      case 'workspace.listSavedFunctions':
      case 'workspace.listFunctionSuggestions':
      case 'workspace.saveCombination':
      case 'workspace.reverifyFunction':
      case 'workspace.forgetFunction': {
        const result = await this.#functionCommand(type, payload, requestId);
        return { ...result, requestId, contractVersion: WORKSPACE_CONTRACT_VERSION };
      }

      case 'workspace.admitCapability': {
        const admitRes = await this.admitCapability(payload);
        return {
          ...admitRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.runVibecheck': {
        const vcRes = await this.runVibecheckRepoAssurance(payload);
        return {
          ...summarizeVibecheckReport(vcRes),
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.runBrowserWitness': {
        const witRes = await this.runWitnessedPreviewCheck(payload);
        return {
          ...witRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.runExoSkill': {
        if (payload.skillId === 'exo.meridian_3d_landing_ship' && payload.meridianBrief) {
          const m3d = await this.generateMeridian3dLanding(payload.meridianBrief);
          return { ...m3d, contractVersion: WORKSPACE_CONTRACT_VERSION, requestId };
        }
        const skillRes = await this.runExoSkill(
          payload.skillId || payload.intent || 'exo.repo_deep_assurance',
          payload,
        );
        return {
          ...skillRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.toggleReflex': {
        const refRes = await this.setReflexSubscription(payload);
        return {
          ...refRes,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.replayEventsSince': {
        const replayStream = this.eventStream.replaySince(
          payload.afterSeq ?? payload.sinceSeq ?? 0,
          payload.epoch || payload.streamEpoch || null,
        );
        return {
          ...replayStream,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.verifyReceipt': {
        // A renderer cannot choose the trust root or relax witness postconditions.
        const verification = payload.receipt?.payload?.schema === 'islx.b7.visual-actuation-stage/v2'
          ? this.verifyReceipt(payload.receipt) : this._checkLocalReceipt(payload.receipt);
        return {
          ok: Boolean(verification?.valid),
          ...verification,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
        };
      }

      case 'workspace.getTelemetryStatus': {
        const status = this.runtime?.telemetry?.getSyncStatus?.(process.env) || null;
        const scorecard = this.runtime?.telemetry?.getScorecard?.() || null;
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          status,
          scorecard,
        };
      }

      case 'workspace.setTelemetryOptIn': {
        if (!this.runtime?.telemetry?.setOptIn) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'TELEMETRY_UNAVAILABLE',
            reason: 'Telemetry runtime is not initialized.',
          };
        }
        const config = this.runtime.telemetry.setOptIn(Boolean(payload.optedIn), {
          autoSync: payload.autoSync !== false,
          endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : null,
        });
        const status = this.runtime.telemetry.getSyncStatus(process.env);
        let sync = null;
        if (Boolean(payload.optedIn) && payload.syncNow !== false && status.eventsRecorded > 0) {
          sync = await this.runtime.telemetry.syncScorecard({
            force: true,
            confirmOptIn: true,
            endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : undefined,
          });
        }
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          config,
          status,
          sync,
        };
      }

      case 'workspace.syncTelemetryScorecard': {
        if (!this.runtime?.telemetry?.syncScorecard) {
          return {
            ok: false,
            contractVersion: WORKSPACE_CONTRACT_VERSION,
            requestId,
            code: 'TELEMETRY_UNAVAILABLE',
            reason: 'Telemetry runtime is not initialized.',
          };
        }
        const sync = await this.runtime.telemetry.syncScorecard({
          force: payload.force !== false,
          confirmOptIn: Boolean(payload.confirmOptIn),
          endpoint: typeof payload.endpoint === 'string' ? payload.endpoint : undefined,
        });
        const { bundle: _omitBundle, ...summary } = sync || {};
        return {
          ok: Boolean(sync?.ok),
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          sync: summary,
          status: this.runtime.telemetry.getSyncStatus(process.env),
        };
      }

      case 'workspace.getBridgeMigrationStatus': {
        return {
          ok: true,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          bridgeSchema: WORKSPACE_BRIDGE_SCHEMA,
          requestId,
          canonicalBridge: 'window.islxWorkspace',
          bridges: LEGACY_BRIDGE_MIGRATION_MANIFEST,
        };
      }

      default:
        return {
          ok: false,
          contractVersion: WORKSPACE_CONTRACT_VERSION,
          requestId,
          code: 'UNKNOWN_WORKSPACE_COMMAND',
          reason: `Unhandled command "${type}".`,
        };
    }
  }

  getFlowPolicy() {
    return {
      mode: this.flowAuthority.mode,
      protectedGlobs: [...this.protectedGlobs],
      pendingApprovalsCount: this.flowAuthority.listPending().length,
      auditEntryCount: this.flowAuthority.auditLog.length,
    };
  }

  listConversations() {
    return [...this.conversations.values()].map((c) => this._serializeConversation(c));
  }

  /**
   * Switches active model/provider on a conversation thread while preserving 100% of
   * conversation history, repository context, checkpoints, and crystallized capabilities!
   */
  async configureModel({ conversationId = this.activeConversationId, providerId, modelId = null, reasoningEffort = undefined, fastMode = undefined } = {}) {
    await this.init();
    const { conv } = await this._ensureConversationRecord(conversationId, { persist: false });
    const sessionView = await this.sessionManager.configureSessionModel(conversationId, {
      providerId,
      modelId,
      reasoningEffort,
      fastMode,
    });
    const profile = PROVIDER_PROFILES[sessionView.providerId] || {
      providerId: sessionView.providerId,
      label: sessionView.providerId,
      sessionLifecycle: sessionView.sessionLifecycle,
      supportsLiveMidTurnSteer: sessionView.supportsLiveMidTurnSteer,
      billingMode: 'metered-api',
    };
    conv.modelConfig = {
      providerId: sessionView.providerId,
      modelId: sessionView.modelId,
      reasoningEffort: sessionView.reasoningEffort ?? null,
      fastMode: sessionView.fastMode === true,
      sessionLifecycle: sessionView.sessionLifecycle,
      supportsLiveMidTurnSteer: sessionView.supportsLiveMidTurnSteer,
    };
    conv.updatedAt = sessionView.updatedAt;

    if (conversationId === this.activeConversationId) {
      this.activeModelConfig = {
        providerId: sessionView.providerId,
        modelId: sessionView.modelId,
        label: profile.label || sessionView.providerId,
        sessionLifecycle: sessionView.sessionLifecycle,
        supportsLiveMidTurnSteer: sessionView.supportsLiveMidTurnSteer,
        billingMode: profile.billingMode || 'metered-api',
      };
    }

    this._persistConversationEntity(conv, this.sessionManager.sessions.get(conversationId));
    return {
      ok: true,
      activeModelConfig: { ...this.activeModelConfig },
      session: sessionView,
      conversation: this._serializeConversation(conv),
      preservedTurnsCount: conv.turns.length,
      preservedCapabilitiesCount: this.runtime.capabilities.size().uniqueCapabilities,
    };
  }

  /**
   * Executes conflict-aware non-destructive checkpoint rollback, recording history and
   * marking the originating request lifecycle `RECOVERED`.
   */
  executeCheckpointRollback(checkpointId, { actor = 'workspace-owner', conversationId = null } = {}) {
    const ckpt = this.recoveryEngine.getCheckpoint(checkpointId);
    const rbRes = this.recoveryEngine.executeRollback(checkpointId, { actor });
    if (rbRes.ok) {
      this.rollbackHistory.push({
        ...rbRes,
        conversationId: conversationId || ckpt?.conversationId || this.activeConversationId,
        summary: ckpt?.summary || null,
        rolledBackAt: new Date().toISOString(),
      });
      if (ckpt?.requestId) {
        const tracked = this.lifecycleTracker.get(ckpt.requestId);
        if (
          tracked &&
          (tracked.state === REQUEST_LIFECYCLE_STATES.COMPLETED ||
            tracked.state === REQUEST_LIFECYCLE_STATES.CANCELLED ||
            tracked.state === REQUEST_LIFECYCLE_STATES.FAILED)
        ) {
          this._transitionLifecycle(ckpt.requestId, REQUEST_LIFECYCLE_STATES.RECOVERED, {
            detail: `Rolled back via ${rbRes.rollbackId}`,
          });
        }
      }
    }
    return rbRes;
  }

  redoCheckpointRecovery(rollbackId, { actor = 'workspace-owner' } = {}) {
    const redoRes = this.recoveryEngine.redoRecovery(rollbackId, { actor });
    if (redoRes.ok) {
      const hist = this.rollbackHistory.find((h) => h.rollbackId === rollbackId);
      if (hist) hist.redoneAt = new Date().toISOString();
      this.eventStream.emit(
        'session_updated',
        { action: 'recovery_redone', redo: redoRes },
        { conversationId: hist?.conversationId || this.activeConversationId },
      );
    }
    return redoRes;
  }

  // Validate one admission. The graph walker handles ancestry, sharing and cycles.
  #compositionNode({ id }) {
    const signature = this.runtime.resolver.byCapabilityId.get(id)?.[0];
    const live = this.#liveAdmissions.get(signature);
    if (!live || !(this.liveBindings?.leaseExpiresAtMs > Date.now()) || signature.permissionScope !== 'pure' ||
        !this.#verifySingleArtifact(signature).ok || !(signature.environmentalBindings.leaseExpiresAtMs > Date.now())) return null;
    const record = this.runtime.compoundingEngine.registry.records.get(signature.key);
    if (record.manifest.arity !== 1) return null;
    const [event] = this.runtime.stateRuntime.readEvents({ fromSeq: live.seq, toSeq: live.seq });
    const replay = event?.metadata?.replay;
    if (!replay || event.metadata.admissionHash !== live.hash ||
        event.metadata.bindingsHash !== this._sha256({ ...this.liveBindings, leaseExpiresAtMs: null })) return null;
    let js = COMPOSITION_SOURCE;
    let contract = replay.normativeContract;
    if (live.fileBinding) {
      if (live.provenance.sourceTaskId || live.pins || replay.pins ||
          this._sha256(replay.fileBinding) !== this._sha256(live.fileBinding)) return null;
      const admission = boundFunctionMaterial(this.workspaceRoot, live.fileBinding);
      if (!admission) return null;
      js = admission.candidateJs;
      contract = admission.normativeContract;
    } else if (live.pins) {
      if (live.provenance.sourceTaskId || !replay.pins || this._sha256(replay.pins) !== this._sha256(live.pins)) return null;
    } else {
      if (!live.provenance.sourceTaskId || replay.pins) return null;
      const source = this.runtime.state.getEntity('task', live.provenance.sourceTaskId);
      if (!source || source.dirty || source.updatedAtSeq !== live.seq || source.state.crystallizedCapabilityId !== id ||
          typeof source.state.candidateJs !== 'string') return null;
      js = source.state.candidateJs.trim();
    }
    if (this._sha256(js) !== live.provenance.sourceSha256) return null;
    return { key: signature.key, pin: { id, hash: live.hash }, pins: live.pins, dep: {
      capId: id, fnName: record.manifest.fnName, sourceText: js, contract,
    } };
  }

  #compositionParts(pins) {
    if (!Array.isArray(pins) || pins.length !== 2 || pins[0].id === pins[1].id) return null;
    return resolveCompositionGraph(pins, pin => this.#compositionNode(pin));
  }

  #compositionPlan(pins) {
    const graph = this.#compositionParts(pins);
    if (!graph || !fitsComposition(graph.roots)) return null;
    const bindings = this.liveBindings;
    return {
      deps: compileDependencies(graph),
      parentIds: pins.map(pin => pin.id),
      current: () => this.liveBindings === bindings && Boolean(this.#compositionParts(pins)),
    };
  }

  #observationScope(input, conversationId, path) {
    const actor = input.actor || this.defaultAuthority?.actor || 'workspace-user';
    const scope = input.authorityScope || input.authority?.scope || this.defaultAuthority?.scope || 'read_only';
    return JSON.stringify([path, this.flywheel.workspaceNamespaceHash, conversationId, actor, scope, input.domain ?? null]);
  }

  #restoreObservations(conversationId) {
    this.#abstractions = new AbstractionObserver();
    const conv = this.conversations.get(conversationId);
    if (!conv || conv.archivedAt || conv.projectRoot !== this.workspaceRoot) return;
    const scope = this.#observationScope({}, conversationId, 'turn');
    try {
      const pairs = this.#observations.recover(this, conv, scope, () => this.#admissionLedgerValid(), id => {
        const capability = this.runtime.resolver.byCapabilityId.get(id)?.[0];
        const live = this.#liveAdmissions.get(capability);
        if ((!live?.fileBinding && !live?.pins) || capability.permissionScope !== 'pure' ||
            capability.typedInputs?.length !== 1 || !this._verifyCapabilityArtifactIntegrity(capability).ok) return null;
        return { capability, hash: live.hash };
      });
      this.#abstractions = AbstractionObserver.fromPairs(scope, conversationId, pairs);
      // Refresh the link on the exact turn that produced the fit. The renderer
      // still checks the live suggestion list before displaying or opening it.
      const refs = new Map();
      for (const { proposal, receiptPairs } of this.#abstractions.list(scope)) {
        if (!this.runtime.state.getEntity('capability', proposal.capabilityId)) {
          refs.set(receiptPairs.at(-1)[1], proposal.proposalId);
        }
      }
      for (const [, step] of pairs) {
        const ref = refs.get(step.receipt);
        if (!ref) continue;
        const turn = conv.turns.findLast(t => t.turnId === step.link.turnId && t.receipt?.receiptId === step.receipt);
        if (turn) {
          turn.functionSuggestion = 'combination';
          turn.functionSuggestionRef = ref;
        }
      }
    } catch {
      // A damaged history must never block opening a project or authorize a review.
      this.#abstractions = new AbstractionObserver();
    }
  }

  #beginObservation(input, conversationId, path) {
    if (conversationId !== this.activeConversationId) this.#restoreObservations(conversationId);
    return this.#abstractions.begin(this.#observationScope(input, conversationId, path), conversationId);
  }

  #observeReuse(ticket, capability, inputs, output, receipt, link) {
    const live = this.#liveAdmissions.get(capability);
    if (!live || !receipt || ticket.conversationId !== this.activeConversationId ||
        capability.permissionScope !== 'pure' || (!live.fileBinding && !live.pins && !live.provenance.sourceTaskId) ||
        capability.typedInputs?.length !== 1 || !inputs || Object.keys(inputs).length !== 1) return;
    const proposal = this.#abstractions.observe(ticket, {
      pin: { id: capability.capabilityId, hash: live.hash }, title: capability.title,
      input: inputs[capability.typedInputs[0].name], output: output?.result, receipt,
      link: live.fileBinding || live.pins ? link : null,
    });
    if (!proposal || this.runtime.state.getEntity('capability', proposal.capabilityId)) return;
    const pending = this.#abstractions.get(proposal.proposalId, this.activeConversationId);
    if (pending && this.#compositionParts(pending.pins)) return proposal;
  }

  // Pin the observer itself. Switching away and back during proof must
  // invalidate approval even when the active conversation ID matches again.
  #pendingReview(proposalId) {
    const observer = this.#abstractions;
    const id = this.activeConversationId;
    return () => {
      const thread = this.conversations.get(id);
      if (!thread || thread.archivedAt || thread.projectRoot !== this.workspaceRoot ||
          this.activeConversationId !== id || observer !== this.#abstractions) return null;
      return observer.get(proposalId, id);
    };
  }

  /** Proposals have no authority. Re-check the pinned graph and run normal admission. */
  async acceptAbstraction(proposalId) {
    await this.init();
    const current = this.#pendingReview(proposalId);
    const pending = current();
    if (!pending || !this.#compositionParts(pending.pins)) {
      return { ok: false, admitted: false, code: 'ABSTRACTION_UNAVAILABLE' };
    }
    return this.#compose(pending.proposal, pending, () => Boolean(current()));
  }

  /** Infer a unique order from examples, then prove the complete scalar function. */
  async composeCapabilities(request = {}) {
    await this.init();
    return this.#compose(request);
  }

  async #compose({ capabilityId, title, parts, normativeContract, independentTestVectors, negativeProbes },
      observation = null, reviewCurrent = () => true) {
    const reject = code => ({ ok: false, admitted: false, code });
    if (!this.liveBindings || typeof capabilityId !== 'string' || !capabilityId.trim() ||
        typeof title !== 'string' || !title.trim() || !validExamples(independentTestVectors) ||
        (parts !== undefined && (!Array.isArray(parts) || parts.length !== 2 ||
          parts.some(id => typeof id !== 'string' || !id.trim()))) ||
        !Array.isArray(normativeContract?.postconditions) || !normativeContract.postconditions.length) {
      return reject('INVALID_COMPOSITION');
    }
    const available = () => reviewCurrent() && !this.runtime.resolver.byCapabilityId.has(capabilityId) &&
      !this.runtime.state.getEntity('capability', capabilityId) &&
      !this.runtime.compoundingEngine.registry.records.has(capabilityId + '@1.0.0');
    if (!available()) return reject('CAPABILITY_ID_CONFLICT');
    // Never silently truncate a search. A skipped pair could make the selected order ambiguous.
    const ids = parts ?? this.flywheel.listProvenance()
      .filter(p => {
        if (p.workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash) return false;
        const live = this.#liveAdmissions.get(this.runtime.resolver.byCapabilityId.get(p.capabilityId)?.[0]);
        return p.sourceTaskId || live?.pins || live?.fileBinding;
      })
      .map(p => p.capabilityId);
    if (ids.length > 12) return reject('COMPOSITION_SEARCH_LIMIT');
    const candidates = parts ? this.#compositionParts(ids.map(id => ({ id })))?.roots
      : ids.map(id => resolveCompositionGraph([{ id }], pin => this.#compositionNode(pin))?.roots[0]).filter(Boolean);
    if (!candidates) return reject('COMPOSITION_STALE');
    const replay = structuredClone({ title, normativeContract, independentTestVectors, negativeProbes: negativeProbes ?? null });
    // Samples used to discover a proposed rule cannot independently validate it.
    if (observation) {
      replay.exampleOrigin = 'observed';
      replay.receiptPairs = observation.receiptPairs;
    }
    let orders;
    try {
      orders = await matchingOrders(candidates, replay.independentTestVectors, this.runtime.compoundingEngine.registry);
    } catch {
      return reject('COMPOSITION_PROBE_FAILED');
    }
    if (orders.length !== 1) return reject(orders.length ? 'AMBIGUOUS_COMPOSITION' : 'NO_MATCHING_COMPOSITION');
    replay.pins = orders[0];
    if (observation && this._sha256(replay.pins) !== this._sha256(observation.pins)) return reject('COMPOSITION_STALE');
    const selected = replay.pins.map(pin => candidates.find(node => node.pin.id === pin.id));
    if (!fitsComposition(selected)) return reject('COMPOSITION_EXPANSION_LIMIT');
    const plan = this.#compositionPlan(replay.pins);
    if (!plan || !reviewCurrent()) return reject('COMPOSITION_STALE');
    return this.flywheel.admitCandidateCapability({
      ...replay, capabilityId, candidateJs: COMPOSITION_SOURCE, workspaceBindings: this.liveBindings,
      originModelId: 'verified-composition',
      persistAdmission: details => this.#persistAdmission(details, null, replay),
    }, null, { ...plan, current: () => available() && plan.current() });
  }

  #localCheckId(prompt, bound) {
    // A malformed or mixed caller request still belongs to the local host.
    if (parseCallerQuery(prompt)) return 'ts-callers';
    return bound?.capabilityId || bound?.issue ? null : this.options.localCheckId?.(prompt);
  }

  /** Classify local-only messages before any enhancement or live steering. */
  isLocalFunctionPrompt(prompt) {
    const text = String(prompt || '').trim();
    const bound = bindLocalRequest(this, {}, text);
    return Boolean(bound.capabilityId || bound.issue || this.#localCheckId(text));
  }

  // A renderer may opt out of context. It may never supply a reply from
  // another thread or relabel local history as public by changing the prompt.
  enhancementHistory(projectRoot, conversationId, requested) {
    const thread = this.conversations.get(conversationId);
    if (this.#openingProject || !thread || thread.archivedAt ||
        projectRoot !== this.workspaceRoot || thread.projectRoot !== projectRoot) return null;
    return thread.turns.slice(-3).flatMap(turn => {
      if (turn.localOnly || turn.status !== 'EXECUTED' || !turn.prompt || !turn.assistantText ||
          this.isLocalFunctionPrompt(turn.prompt) ||
          !requested.some(t => !t.localOnly && t.prompt === turn.prompt && t.reply === turn.assistantText)) return [];
      return [{ prompt: turn.prompt, reply: turn.assistantText }];
    });
  }

  #combinationSuggestions() {
    const id = this.activeConversationId;
    const conv = this.conversations.get(id);
    if (!conv || conv.archivedAt || conv.projectRoot !== this.workspaceRoot) return [];
    const scope = this.#observationScope({}, id, 'turn');
    return this.#abstractions.list(scope).flatMap(pending => {
      if (this.runtime.state.getEntity('capability', pending.proposal.capabilityId)) return [];
      const graph = this.#compositionParts(pending.pins);
      if (!graph || !fitsComposition(graph.roots)) return [];
      return [combinationReview(this, pending, scope)];
    });
  }

  async #saveCombination({ proposalId, reviewHash }) {
    const id = this.activeConversationId;
    const lookup = this.#pendingReview(proposalId);
    const scope = this.#observationScope({}, id, 'turn');
    const pending = this.#abstractions.list(scope).find(item => item.proposal.proposalId === proposalId);
    const current = () => {
      const live = lookup();
      return !!live && scope === this.#observationScope({}, id, 'turn') &&
        combinationReview(this, live, scope).reviewHash === reviewHash;
    };
    if (!pending || !current() || !this.#compositionParts(pending.pins)) {
      return { ok: false, code: 'REVIEW_CHANGED', reason: 'Review the current combination and its saved functions again.' };
    }
    const result = await this.#compose(pending.proposal, pending, current);
    return result.ok && result.admitted ? { ok: true, capabilityId: pending.proposal.capabilityId }
      : { ok: false, code: result.code, reason: result.reason || 'ISLX could not verify this combination.' };
  }

  async #functionCommand(type, payload, requestId) {
    if (this.#openingProject || !this.liveBindings) return {ok:false, code:'WORKSPACE_BUSY',reason:'Open a project first.'};
    this.#activeTurns++;
    try {
      if (!this.#admissionLedgerValid()) return {ok:false,code:'INVALID_LEDGER',reason:'Cannot verify the workspace ledger.'};
      if (type === 'workspace.listFunctionSuggestions') {
        return { ok: true, edits: recentEditSuggestions(this), combinations: this.#combinationSuggestions() };
      }
      if (type === 'workspace.saveCombination') return await this.#saveCombination(payload);
      if (type === 'workspace.reviewFunction' || type === 'workspace.saveFunction') {
        if (!(this.liveBindings.leaseExpiresAtMs > Date.now())) return {
          ok: false, code: 'PROJECT_EXPIRED', reason: 'Reopen this project before reviewing a new function.' };
        const checked = await reviewFunction(this,payload);
        if (!checked.ok) return checked;
        const {review,binding,admission} = checked;
        if (type === 'workspace.reviewFunction') return {ok:true,review};
        if (payload.reviewHash !== review.reviewHash) return {ok:false,code:'REVIEW_CHANGED',reason:'Review the current function before saving.'};
        const {title,capabilityId} = review;
        if (this.runtime.state.getEntity('capability',capabilityId)) return {
          ok:false, code:'FUNCTION_ALREADY_RECORDED',reason:'This revision has already been saved or revoked.' };
        const replay = {title,fileBinding:binding};
        const result = await this.#admitPrepared({
          ...admission,capabilityId,title,permissionScope:'pure',
          originModelId:'human-or-local-author',originProviderId:'workspace-local',
        },null,replay);
        return result.ok && result.admitted ? {ok:true,capabilityId} :
          {ok:false,code:result.code,reason:result.reason || 'ISLX could not admit this function.'};
      }
      const items=savedRecords(this);
      if (type === 'workspace.listSavedFunctions') {
        const scope = this.#observationScope({}, this.activeConversationId, 'turn');
        return { ok: true, items: withRecentUse(this, items, scope) };
      }
      const {capabilityId}=payload;
      const item=items.find(i=>i.capabilityId===capabilityId);
      if (!item) return {ok:false,code:'NOT_SAVED',reason:'No matching signed admission in this project.'};
      const reuse = type === 'workspace.reviewFunctionReuse' || type === 'workspace.applyFunctionReuse';
      if (reuse || type === 'workspace.reviewFunctionRepair' || type === 'workspace.applyFunctionRepair') {
        const seq = this.runtime.state.getEntity('capability', capabilityId)?.updatedAtSeq;
        const ready = () => this.#activeTurns === 1 && !this.#closing && !this.#openingProject &&
          !this._guardRuns.size && this.#admissionLedgerValid();
        if (reuse) return await functionReuse(this, { ...item, seq }, requestId, payload, ready);
        return await functionRepair(this, { ...item, seq }, requestId,
          type === 'workspace.applyFunctionRepair' ? payload.reviewHash : undefined, ready);
      }
      if (type === 'workspace.reverifyFunction') {
        if (item.active) return {ok:true,capabilityId};
        const restored = await this.reverifyCapability(capabilityId);
        if (restored.ok && restored.restored) this.#restoreObservations(this.activeConversationId);
        return restored;
      }
      if (type !== 'workspace.forgetFunction') return { ok: false, code: 'INVALID_FUNCTION_REQUEST' };
      const current=this.runtime.state.getEntity('capability',capabilityId);
      const revoked={...current.state,revoked:true};
      const write=this._upsertWorkspaceEntity('capability',capabilityId,revoked,'workspace-host','OBSERVED');
      const stored=this.runtime.state.getEntity('capability',capabilityId);
      if (!write.ok || !write.receiptSignature || stored?.updatedAtSeq!==write.seq ||
          this._sha256(stored.state)!==this._sha256(revoked) || !this.#admissionLedgerValid())
        return {ok:false,code:'REVOCATION_UNCONFIRMED',reason:'Could not confirm revocation in the signed ledger.'};
      this.runtime.resolver.revoke(capabilityId);
      const registry=this.runtime.compoundingEngine.registry;
      if (registry.records.has(revoked.key)) registry.revoke(revoked.key);
      return {ok:true,capabilityId};
    } catch {
      return {ok:false,code:'SAVED_FUNCTION_UNAVAILABLE',reason:'Could not verify this local function.'};
    } finally {
      this.#activeTurns--;
    }
  }

  async reverifyCapability(capabilityId) {
    await this.init();
    const denied = { ok: false, restored: false, code: 'RESTORE_EVIDENCE_MISMATCH',
      reason: 'No matching, current signed task and capability admission.' };
    try {
      const { state, stateRuntime, resolver } = this.runtime;
      const entity = state.getEntity('capability', capabilityId);
      const saved = entity?.state;
      const bindings = this.liveBindings;
      if (!bindings || !saved || entity.dirty || saved.revoked || saved.capabilityId !== capabilityId ||
          saved.permissionScope !== 'pure' || saved.namespace !== '@islx/workspace-local' ||
          saved.workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash ||
          resolver.byCapabilityId.has(capabilityId) || !this.#admissionLedgerValid()) return denied;
      const seq = entity.updatedAtSeq;
      const [event] = stateRuntime.readEvents({ fromSeq: seq, toSeq: seq });
      const replay = event?.metadata?.replay;
      const hash = this._sha256(saved);
      if (!replay || event.transitionType !== 'islx.workspace.capability_admitted' ||
          event.actor !== 'workspace-host' || event.metadata.admissionHash !== hash) return denied;
      const plan = replay.pins ? this.#compositionPlan(replay.pins) : null;
      let file;
      if (replay.fileBinding) {
        if (replay.pins || saved.sourceTaskId || !functionFilesCurrent(this.workspaceRoot,replay.fileBinding)) return denied;
        file=await reviewFunction(this,{title:replay.title,path:replay.fileBinding.path},replay.fileBinding);
        if (!file.ok && file.code === 'DIAGNOSTICS_PENDING') return { ...file, restored: false };
        if (!file.ok || file.review.capabilityId!==capabilityId || (saved.symbol && saved.symbol !== file.review.symbol) ||
            this._sha256(file.admission.candidateJs)!==saved.sourceSha256) return denied;
      }
      if (replay.pins && (!plan || saved.sourceTaskId || this._sha256(COMPOSITION_SOURCE) !== saved.sourceSha256)) return denied;
      const source = saved.sourceTaskId ? state.getEntity('task', saved.sourceTaskId) : null;
      const task = source?.state;
      if (!plan && !file && (!task || source.dirty || source.updatedAtSeq !== seq || task.receiptVerified !== true ||
          task.crystallizedCapabilityId !== capabilityId || task.workspaceNamespaceHash !== saved.workspaceNamespaceHash ||
          this._sha256(task.candidateJs.trim()) !== saved.sourceSha256)) return denied;
      // Keep the original expiry. A shorter project lease must not be extended either.
      const current = () => this.liveBindings === bindings &&
        (!file || functionFilesCurrent(this.workspaceRoot,replay.fileBinding)) &&
        event.metadata.bindingsHash === this._sha256({ ...bindings, leaseExpiresAtMs: null }) &&
        saved.environmentalBindings.leaseExpiresAtMs > Date.now() &&
        bindings.leaseExpiresAtMs >= saved.environmentalBindings.leaseExpiresAtMs && this.#admissionLedgerValid() &&
        [entity, source].filter(Boolean).every(original => {
          const latest = state.getEntity(original.entityType, original.entityId);
          return latest && !latest.dirty && latest.updatedAtSeq === seq && latest.stateHash === original.stateHash;
        });
      if (!current()) return denied;
      const result = await this.flywheel.admitCandidateCapability({
        ...replay, ...file?.admission, capabilityId,
        candidateJs: plan ? COMPOSITION_SOURCE : file ? file.admission.candidateJs : task.candidateJs,
        taskId: saved.sourceTaskId,
        requestId: saved.sourceRequestId, originModelId: saved.originModelId, originProviderId: saved.originProviderId,
        workspaceBindings: { ...bindings, leaseExpiresAtMs: saved.environmentalBindings.leaseExpiresAtMs },
        persistAdmission: ({ signature, provenance }) => {
          const record = this.#verifiedAdmissionRecord(signature, provenance);
          if (!current() || !record || resolver.byCapabilityId.has(capabilityId) ||
              saved.publisherKeySha256 !== this._sha256(record.publisherPublicKeyPem) ||
              signature.signatureSha256 !== saved.signatureSha256 ||
              Object.entries(provenance).some(([key, value]) => saved[key] !== value)) return denied;
          this.#liveAdmissions.set(signature, { hash, seq, provenance, pins: replay.pins, fileBinding: replay.fileBinding });
          return { ok: true };
        },
      }, saved, plan);
      return result.ok ? { ok: true, restored: true, key: result.key }
        : { ok: false, restored: false, code: result.code, reason: result.reason };
    } catch {
      return denied;
    }
  }

  /**
   * Executes the 12-step governed capability admission pipeline (`CompoundingFlywheelEngine`).
   */
  async admitCapability(request = {}) {
    await this.init();
    const task = request.taskId ? this.runtime.state.getEntity('task', request.taskId)?.state : null;
    if (request.taskId && (!task?.canCrystallize || task.receiptVerified !== true ||
        task.status !== 'EXECUTED_WITH_PROVIDER_FALLBACK' ||
        task.workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash ||
        task.candidateJs !== request.candidateJs)) {
      return { ok: false, admitted: false, promoted: false, code: 'TASK_NOT_ELIGIBLE',
        reason: 'Admission requires the original candidate from a confirmed provider task in this workspace.' };
    }
    if (request.invokeFn || (request.executionMode && request.executionMode !== 'deterministic')) {
      return { ok: false, admitted: false, promoted: false, code: 'UNVERIFIED_IMPLEMENTATION',
        reason: 'Only the implementation validated by the admission engine can be registered.' };
    }
    // Opt in only for pure, task-backed computations with independent examples.
    // Keep source in the original task. Never serialize the entire request.
    let replay = null;
    if (request.persistForReuse === true) {
      if (!task || !this.liveBindings || (request.permissionScope ?? 'pure') !== 'pure' ||
          !Array.isArray(request.independentTestVectors) || !request.independentTestVectors.length) {
        return { ok: false, admitted: false, code: 'REPLAY_INPUT_REQUIRED',
          reason: 'Persistent reuse needs an open project, a pure source task and independent test vectors.' };
      }
      const fields = ['title', 'summary', 'triggerPhrases', 'domainFacets', 'entityTargets', 'actionVerbs',
        'excludedConcepts', 'normativeContract', 'independentTestVectors', 'negativeProbes', 'expectedHorizonRuns'];
      replay = JSON.parse(JSON.stringify(Object.fromEntries(fields.map(key => [key, request[key]]))));
      request = { ...request, ...replay };
    }
    return this.#admitPrepared(request,task,replay);
  }

  async #admitPrepared(request,task,replay) {
    const res = await this.flywheel.admitCandidateCapability({
      ...request,
      originModelId: task?.modelId || request.originModelId || this.activeModelConfig.modelId,
      originProviderId: task?.providerId || request.originProviderId || this.activeModelConfig.providerId,
      workspaceBindings: this.liveBindings,
      persistAdmission: details => this.#persistAdmission(details, task, replay),
    });

    if (res.ok && res.admitted) {
      this.economics.recordCrystallization();
      if (task) {
        this.crystallizationQueue = this.crystallizationQueue.filter((q) => q.taskId !== request.taskId);
      }
      this._recordCapitalItem({
        conversationId: request.conversationId || this.activeConversationId,
        requestId: request.requestId || null,
        kind: 'acquired_new_capability',
        assuranceClass: res.assuranceClass,
        capabilityId: res.capabilityId,
        capabilityVersion: res.capability.version,
        wasmSha256: res.provenance.wasmSha256 || null,
        tokensUsed: 0,
        avoidedTokensEstimate: 0,
        originModelId: res.provenance.originModelId,
        executedModelId: this.activeModelConfig.modelId,
        // Admission probes are not a signed execution receipt.
        receiptVerified: false,
      });
    }
    return res;
  }

  /**
   * Resolves inline Flow Mode approvals (including focus-guarded keyboard checks & paused turn
   * resumption) as well as legacy `submitTask` / `reflex` approvals.
   */
  async respondToApproval(
    approvalId,
    {
      approve = true,
      grantScopeMode = 'single_use',
      inputSource = 'pointer',
      deliberateFocus = undefined,
      focusedControlVerified = true,
      actor = 'workspace-owner',
    } = {},
  ) {
    await this.init();

    // Enforce keyboard focus safety across ALL approval surfaces
    const isKeyboard = String(inputSource || '').toLowerCase() === 'keyboard';
    const focusOk = isKeyboard
      ? deliberateFocus === true && focusedControlVerified !== false
      : deliberateFocus !== false && focusedControlVerified !== false;

    if (approve && !focusOk) {
      return {
        ok: false,
        code: 'UNFOCUSED_KEYBOARD_APPROVAL_REJECTED',
        reason: 'Approval requires deliberateFocus: true on the Approve control.',
      };
    }

    if (this.flowAuthority.pendingCards.has(approvalId)) {
      const cardRes = this.flowAuthority.resolveApprovalCard(approvalId, {
        approve,
        grantScopeMode,
        actor,
        inputSource,
        deliberateFocus,
        focusedControlVerified,
      });
      if (!cardRes.ok) {
        return cardRes;
      }

      const resumption = this.pendingTurnResumptions.get(approvalId);
      if (!resumption) {
        return {
          ok: true,
          approved: cardRes.approved,
          status: cardRes.approved ? 'APPROVED' : 'REJECTED',
          approval: cardRes.approval,
          grant: cardRes.grant || null,
          execution: null,
        };
      }
      this.pendingTurnResumptions.delete(approvalId);

      if (!cardRes.approved) {
        const lc = this._transitionLifecycle(resumption.requestId, REQUEST_LIFECYCLE_STATES.ABSTAINED, {
          detail: `Owner denied inline approval ${approvalId}`,
          provenancePatch: { authorityDecision: 'OWNER_REJECTED' },
        });
        const conv = this.conversations.get(resumption.conversationId);
        let updatedTurn = null;
        if (conv) {
          const idx = conv.turns.findIndex((t) => t.turnId === resumption.turnId);
          if (idx >= 0) {
            conv.turns[idx] = {
              ...conv.turns[idx],
              status: 'APPROVAL_REJECTED',
              lifecycleState: lc.state,
              pendingApproval: cardRes.approval,
              completedAt: lc.completedAt,
              assistantText: `Action denied by owner (${cardRes.approval.affectedResource}).`,
            };
            updatedTurn = conv.turns[idx];
            this._persistConversationEntity(conv, this.sessionManager.sessions.get(resumption.conversationId));
          }
        }
        this.eventStream.emit('execution_completed', { turn: updatedTurn, lifecycle: lc }, { requestId: resumption.requestId, conversationId: resumption.conversationId });
        this.eventStream.emit('turn_completed', { turn: updatedTurn, lifecycle: lc }, { requestId: resumption.requestId, conversationId: resumption.conversationId });
        return {
          ok: true,
          approved: false,
          status: 'REJECTED',
          approval: cardRes.approval,
          turn: updatedTurn,
          lifecycle: lc,
          execution: null,
        };
      }

      const resumed = await this.submitConversationTurn({
        ...resumption.originalInput,
        approvalGrant: cardRes.grant,
        actor,
      });

      return {
        ok: resumed.ok,
        approved: true,
        status: resumed.status,
        approval: cardRes.approval,
        turn: resumed.turn || null,
        lifecycle: resumed.lifecycle || null,
        execution: resumed,
      };
    }

    return this.authorizeApproval(approvalId, { approve, actor });
  }

  /**
   * Resolves intent via `@islx/capability-resolver` first (0-token deterministic execution),
   * queues 1-click Ed25519 behavioral-diff approvals when scope escalates, or routes
   * routine vs novel tasks to Fast+SkimpCode vs Frontier coding agents.
   */
  async submitTask(request = {}) {
    await this.init();
    const workspaceNamespaceHash = this.flywheel.workspaceNamespaceHash;
    const t0 = performance.now();
    const cpuStart = process.cpuUsage();

    const prompt = String(request.prompt ?? request.intent ?? '').trim();
    const bound=bindLocalRequest(this,request,prompt);
    if (!bound.issue && !bound.capabilityId && this.#localCheckId(prompt)) {
      bound.issue = { code: 'LOCAL_CHECK_REQUIRES_TURN', reason: 'Run this repository check in a separate conversation turn.' };
    }
    if (bound.capabilityId) request={...request,...bound};
    const domain = request.domain ?? null;
    const callerScope = request.authorityScope || request.authority?.scope || this.defaultAuthority?.scope || 'read_only';
    const preferredModelTier = request.preferredModelTier || 'auto';
    const actor = request.actor || this.defaultAuthority?.actor || 'workspace-user';
    const observation = this.#beginObservation(request, this.activeConversationId, 'task');
    const taskId = request.taskId || `task_${++this._seqCounter}_${this._sha256({ prompt, domain, ts: Date.now() }).slice(0, 8)}`;

    if (Array.isArray(request.targetPaths) && request.targetPaths.length > 0) {
      const volitionCheck = this.runtime.authority.checkVolitionPaths(request.targetPaths);
      if (volitionCheck && volitionCheck.allowed === false) {
        const latencyMs = Number((performance.now() - t0).toFixed(3));
        this._upsertWorkspaceEntity('task', taskId, {
          taskId, workspaceNamespaceHash,
          prompt,
          domain,
          status: 'VOLITION_PATH_BLOCKED',
          blockedPaths: volitionCheck.blocked || [],
          latencyMs,
          tokensUsed: 0,
        }, actor, 'CONTRACT_VERIFIED');
        this._emit({ type: 'task_blocked', taskId, reason: 'Protected test or frozen manifest edit blocked by Volition', blocked: volitionCheck.blocked });
        return {
          ok: false,
          taskId,
          status: 'VOLITION_PATH_BLOCKED',
          decision: 'ABSTAIN',
          code: 'VOLITION_PROTECTED_PATH',
          reason: `Volition blocked edits to protected path(s): ${(volitionCheck.blocked || []).join(', ')}`,
          routeTier: null,
          output: null,
          receipt: null,
          metrics: { latencyMs, tokensUsed: 0, fabricatedTokens: false, modelInvoked: false, modelId: null, deterministic: false },
        };
      }
    }

    const effectiveAuthority = {
      ...this.defaultAuthority,
      ...(request.authority || {}),
      scope: callerScope,
      maxScope: callerScope,
      approvalGrant: request.approvalGrant ?? request.authority?.approvalGrant ?? null,
    };

    let resolution = this.runtime.capabilities.resolve({
      intent: prompt,
      capabilityId: request.capabilityId || null,
      versionRange: request.versionRange || '*',
      inputs: request.inputs ?? null,
      expectedOutput: request.expectedOutput ?? null,
      authority: effectiveAuthority,
      domain,
      nowMs: request.nowMs ?? Date.now(),
    });

    if (
      (resolution.code === 'AUTHORITY_SCOPE_INSUFFICIENT' || resolution.code === 'TRANSITIVE_AUTHORITY_SCOPE_INSUFFICIENT') &&
      !effectiveAuthority.approvalGrant
    ) {
      const elevatedProbe = this.runtime.capabilities.resolve({
        intent: prompt,
        capabilityId: request.capabilityId || null,
        versionRange: request.versionRange || '*',
        inputs: request.inputs ?? null,
        expectedOutput: request.expectedOutput ?? null,
        authority: { ...effectiveAuthority, scope: 'privileged', maxScope: 'privileged' },
        domain,
        nowMs: request.nowMs ?? Date.now(),
      });
      if (elevatedProbe.decision === 'RESOLVE_CAPABILITY' || elevatedProbe.decision === 'RESOLVE_PIPELINE') {
        resolution = elevatedProbe;
      }
    }

    const foreign = this._foreignCapability(resolution, request.capabilityId);
    if (foreign) {
      return {
        ok: false, taskId, status: 'AUTHORITY_DENIED', decision: 'ABSTAIN',
        code: 'CROSS_WORKSPACE_CAPABILITY_ISOLATED',
        reason: `Workspace-local capability "${foreign}" belongs to a different workspace.`,
        routeTier: null, output: null, receipt: null, canCrystallize: false,
        metrics: { latencyMs: performance.now() - t0, tokensUsed: 0, fabricatedTokens: false, modelInvoked: false, modelId: null, deterministic: false },
      };
    }
    const direct = resolution.decision === 'RESOLVE_CAPABILITY' || resolution.decision === 'RESOLVE_PIPELINE';
    if (bound.issue || (!direct && (request.capabilityId || HARD_VETO_ABSTAIN_CODES.has(resolution.code) ||
        INPUT_ABSTAIN_CODES.has(resolution.code)))) {
      const issue=bound.issue || resolution;
      return {ok:false,taskId,status:'ABSTAINED',decision:'ABSTAIN',code:issue.code,reason:issue.reason,
        routeTier:null,output:null,receipt:null,canCrystallize:false,receiptVerified:false,
        metrics:{latencyMs:performance.now()-t0,tokensUsed:0,modelInvoked:false,modelId:null,deterministic:false}};
    }
    if (direct) {
      const integrity = this.#verifyExecutionPlan(resolution);
      if (!integrity.ok) return {
        ...integrity, taskId, status: 'ARTIFACT_INTEGRITY_VIOLATION', decision: 'ABSTAIN',
        output: null, receipt: null, canCrystallize: false, receiptVerified: false,
      };
      const steps = resolution.executionPlan?.steps || [resolution.capability];
      const callerRank = SCOPE_RANK[callerScope] ?? 1;
      let maxRequiredScope = 'pure';
      let maxRequiredRank = 0;
      for (const s of steps) {
        const r = SCOPE_RANK[s.permissionScope] ?? 1;
        if (r > maxRequiredRank) {
          maxRequiredRank = r;
          maxRequiredScope = s.permissionScope;
        }
      }

      const requiresApprovalGrant =
        maxRequiredRank > callerRank ||
        maxRequiredScope === 'approval_gated' ||
        maxRequiredScope === 'privileged';

      if (requiresApprovalGrant && !effectiveAuthority.approvalGrant) {
        const approvalId = `appr_${this._sha256({ taskId, cap: resolution.capability.key }).slice(0, 12)}`;
        const pendingApproval = {
          approvalId, workspaceNamespaceHash,
          taskId,
          capabilityId: resolution.capability.capabilityId,
          capabilityKey: resolution.capability.key,
          title: resolution.capability.title,
          callerScope,
          requiredScope: maxRequiredScope,
          behavioralSummary: `Execute "${resolution.capability.title}" (${resolution.capability.key}) requiring "${maxRequiredScope}" authority (caller has "${callerScope}").`,
          status: 'PENDING',
          createdAt: new Date().toISOString(),
          requestSnapshot: {
            prompt,
            capabilityId: resolution.capability.capabilityId,
            domain,
            authorityScope: callerScope,
            inputs: request.inputs ?? null,
            expectedOutput: request.expectedOutput ?? null,
            actor,
          },
        };
        this.pendingApprovals.set(approvalId, pendingApproval);
        this._upsertWorkspaceEntity('approval', approvalId, pendingApproval, actor, 'CONTRACT_VERIFIED');
        this._upsertWorkspaceEntity('task', taskId, {
          taskId, workspaceNamespaceHash,
          prompt,
          domain,
          status: 'APPROVAL_REQUIRED',
          approvalId,
          capabilityId: resolution.capability.capabilityId,
          tokensUsed: 0,
        }, actor, 'CONTRACT_VERIFIED');
        this._emit({ type: 'approval_required', approval: pendingApproval });

        const latencyMs = Number((performance.now() - t0).toFixed(3));
        return {
          ok: false,
          taskId,
          status: 'APPROVAL_REQUIRED',
          decision: resolution.decision,
          code: 'APPROVAL_REQUIRED_FOR_SCOPE',
          reason: pendingApproval.behavioralSummary,
          approvalRequired: pendingApproval,
          capability: resolution.capability,
          routeTier: 'zero_token_wasm',
          output: null,
          receipt: null,
          resolution,
          metrics: { latencyMs, tokensUsed: 0, fabricatedTokens: false, modelInvoked: false, modelId: null, deterministic: false },
        };
      }

    }

    const route = direct
      ? { tier: 'zero_token_wasm', reason: 'Resolved a local capability.', worktreeRecommended: false }
      : classifyTaskRoute({
          prompt, preferredModelTier, resolutionDecision: resolution.decision, resolutionCode: resolution.code,
        });
    const providerFn = direct ? null : this._selectProviderForTier(route.tier, request.fallbackModel);
    if (direct || providerFn) {
      const capability = direct ? resolution.capability : null;
      const requestedId = request.capabilityId || capability?.capabilityId || null;
      // Keep the SDK execution separate from the user-visible task until the host verifies it.
      const target = ['execution', randomUUID()];
      let candidateJs = null;
      const taskMeter = new InferenceMeter();
      const result = await this.runtime.execute({
        intent: prompt, capabilityId: requestedId, versionRange: request.versionRange || '*',
        inputs: request.inputs ?? null, expectedOutput: request.expectedOutput ?? null,
        authority: effectiveAuthority, domain, actor, crystallize: false, targetEntity: target,
        fallbackModel: direct ? false : async ctx => {
          const response = await taskMeter.invoke(providerFn, ctx, { trusted: typeof request.fallbackModel !== 'function' });
          if (typeof response?.candidateJs === 'string' && response.candidateJs.trim()) candidateJs = response.candidateJs;
          return response;
        },
      });
      const latencyMs = Number((performance.now() - t0).toFixed(3));
      const cpuDelta = process.cpuUsage(cpuStart);
      const hostComputeUsd = Number((((cpuDelta.user + cpuDelta.system) / 1000) * HOST_USD_PER_MS).toFixed(8));
      const digests = await this._digestExecution(request.inputs, result);
      const sameWorkspace = workspaceNamespaceHash === this.flywheel.workspaceNamespaceHash;
      const check = sameWorkspace
        ? this._checkExecutionReceipt(result, { prompt, inputs: request.inputs, capability, scope: callerScope, target, requestedId, resolution, digests })
        : { valid: false, code: 'WORKSPACE_CHANGED', reason: 'Workspace changed during execution.' };
      const tamper = this._detectExecutionOutputTamper(result);
      const success = check.valid && result.ok && !tamper.failed;
      const tokensUsed = result.metrics?.tokensUsed ?? null;
      const task = {
        taskId, prompt, domain, workspaceNamespaceHash, latencyMs, tokensUsed,
        status: !check.valid ? 'UNVERIFIED' : tamper.isIntegrityFailure ? 'ARTIFACT_INTEGRITY_VIOLATION' : result.status,
        code: check.valid ? result.code : check.code,
        reason: check.valid ? result.reason : check.reason,
        decision: check.valid ? result.decision : 'ABSTAIN',
        routeTier: direct && tokensUsed > 0 ? 'fast_islx' : route.tier,
        routeReason: route.reason, worktreeRecommended: route.worktreeRecommended,
        modelId: result.metrics?.modelId ?? null,
        capabilityId: capability?.capabilityId ?? null, capabilityKey: capability?.key ?? null,
        receiptId: check.valid ? result.receipt.receiptId : null, receiptVerified: check.valid,
        verifiedReuse: success && direct,
        assuranceClass: success && direct ? check.assuranceClass : ASSURANCE_CLASSES.UNVERIFIED,
        output: success ? result.output : null,
        candidateJs: success && !direct ? candidateJs : null,
        canCrystallize: success && !direct && Boolean(candidateJs) && result.status === 'EXECUTED_WITH_PROVIDER_FALLBACK',
        completedAt: new Date().toISOString(),
      };
      if (task.verifiedReuse) task.badge = 'VERIFIED_CAPABILITY_HIT';
      if (sameWorkspace) {
        const tier = task.assuranceClass === ASSURANCE_CLASSES.FORMALLY_PROVEN ? 'SMT_PROVED' : 'OBSERVED';
        const write = this._upsertWorkspaceEntity('task', taskId, task, actor, tier);
        const stored = this.runtime.state.getEntity('task', taskId);
        if (!write?.ok || !write.receiptSignature || !stored || stored.dirty ||
            stored.updatedAtSeq !== write.seq || this._sha256(stored.state) !== this._sha256(task)) {
          Object.assign(task, {
            status: 'UNVERIFIED', code: 'TASK_STATE_UNCONFIRMED', reason: 'Could not confirm task record.',
            decision: 'ABSTAIN', output: null, candidateJs: null, canCrystallize: false,
            receiptVerified: false, receiptId: null, verifiedReuse: false, assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
          });
          delete task.badge;
        }
      }
      this.economics.recordExecution({
        taskId, tier: task.routeTier, status: task.status, tokensUsed, latencyMs, hostComputeUsd, meter: taskMeter,
        capabilityId: task.capabilityId, receiptVerified: task.receiptVerified, verifiedReuse: task.verifiedReuse,
      });
      if (!success || !task.receiptVerified) {
        if (sameWorkspace) this._emit({ type: 'task_failed', task });
        return { ...task, ok: false, metrics: result.metrics, receipt: task.receiptVerified ? result.receipt : null };
      }
      if (task.canCrystallize) {
        this.crystallizationQueue.push({
          taskId, prompt, domain, candidateJs, workspaceNamespaceHash,
          suggestedCapabilityId: `workspace.${taskId.replace(/[^a-zA-Z0-9_]/g, '_')}`,
        });
      }
      const abstractionProposal = task.verifiedReuse && resolution.decision === 'RESOLVE_CAPABILITY'
        ? this.#observeReuse(observation, capability, request.inputs, task.output, task.receiptId) : undefined;
      this._emit({ type: 'task_completed', task, receipt: result.receipt });
      return {
        ...result, ...(abstractionProposal && { abstractionProposal }), taskId, resolution, routeTier: task.routeTier, routeReason: route.reason,
        worktreeRecommended: route.worktreeRecommended, receiptVerified: true, verifiedReuse: task.verifiedReuse,
        assuranceClass: task.assuranceClass, canCrystallize: task.canCrystallize,
      };
    }

    const wallMs = Number((performance.now() - t0).toFixed(3));
    const status = resolution.decision === 'INVALIDATED_RESYNTHESIZE'
      ? 'INVALIDATED_RESYNTHESIZE'
      : 'AWAITING_SYNTHESIS';

    this.economics.recordExecution({
      taskId,
      tier: route.tier,
      status,
      tokensUsed: 0,
      latencyMs: wallMs,
      inferenceSkipped: true,
      receiptVerified: false,
    });

    const taskRecord = {
      taskId, workspaceNamespaceHash,
      prompt,
      domain,
      status,
      decision: resolution.decision,
      code: resolution.code,
      routeTier: route.tier,
      routeReason: route.reason,
      worktreeRecommended: route.worktreeRecommended,
      tokensUsed: 0,
      fabricatedTokens: false,
      latencyMs: wallMs,
      candidateJs: null,
      canCrystallize: false,
    };
    this._upsertWorkspaceEntity('task', taskId, taskRecord, actor, 'UNVERIFIED');
    this._emit({ type: 'task_routed', task: taskRecord, resolution });

    return {
      ok: false,
      taskId,
      status,
      decision: resolution.decision,
      code: resolution.code,
      reason: resolution.reason || `Routed to ${MODEL_TIERS[route.tier].label}; connect provider or coding agent to synthesize.`,
      routeTier: route.tier,
      routeReason: route.reason,
      worktreeRecommended: route.worktreeRecommended,
      capability: null,
      output: null,
      receipt: null,
      resolution,
      canCrystallize: false,
      metrics: {
        latencyMs: wallMs,
        tokensUsed: 0,
        fabricatedTokens: false,
        modelInvoked: false,
        modelId: null,
        deterministic: false,
      },
    };
  }

  /**
   * Resolves a pending 1-click Ed25519 behavioral-diff approval (task OR queued reflex).
   */
  async authorizeApproval(approvalId, { approve = true, actor = 'owner' } = {}) {
    await this.init();
    if (this.flowAuthority.pendingCards.has(approvalId)) {
      return this.respondToApproval(approvalId, { approve, actor });
    }
    if (this._rejectedReflexApprovals.has(approvalId)) {
      return {
        ok: false,
        code: 'APPROVAL_ALREADY_REJECTED',
        reason: `Reflex approval "${approvalId}" was already rejected by owner.`,
      };
    }

    const approval = this.pendingApprovals.get(approvalId);
    if (approval && approval.workspaceNamespaceHash !== this.flywheel.workspaceNamespaceHash) {
      return { ok: false, code: 'WORKSPACE_CHANGED', reason: 'Approval belongs to another workspace.' };
    }
    if (!approval || approval.status !== 'PENDING') {
      const reflexPending = (this.runtime.reflexes?.pendingApprovals?.() || []).filter(
        (r) => !this._rejectedReflexApprovals.has(r.approvalId),
      );
      const reflexQueued = reflexPending.find((r) => r.approvalId === approvalId);
      if (reflexQueued) {
        if (!approve) {
          this._rejectedReflexApprovals.add(approvalId);
          const rejectedRecord = {
            ...reflexQueued,
            status: 'REJECTED',
            decidedBy: actor,
            decidedAt: new Date().toISOString(),
          };
          this._upsertWorkspaceEntity('approval', approvalId, { ...rejectedRecord, eventType: 'REFLEX_APPROVAL_REJECTED' }, actor, 'CONTRACT_VERIFIED');
          this._emit({
            type: 'reflex_approval_resolved',
            approvalId,
            reflexResult: { ok: false, status: 'REJECTED', decidedBy: actor },
          });
          return { ok: true, status: 'REJECTED', approval: rejectedRecord, execution: null };
        }
        const grant = this.runtime.authority.issueGrant({
          scope: reflexQueued.targetPermissionScope || 'approval_gated',
          capabilityId: reflexQueued.targetCapabilityOrSkillId,
          actor,
          ttlMs: 120_000,
        });
        const reflexResult = await this.runtime.reflexes.approve(approvalId, {
          approvalGrant: grant,
          actor,
        });
        this._emit({ type: 'reflex_approval_resolved', approvalId, reflexResult });
        return {
          ok: Boolean(reflexResult?.ok),
          status: reflexResult?.status || 'APPROVED',
          approval: reflexQueued,
          execution: reflexResult,
        };
      }
      return { ok: false, code: 'APPROVAL_NOT_FOUND', reason: `No pending approval "${approvalId}".` };
    }

    if (!approve) {
      const updated = { ...approval, status: 'REJECTED', decidedBy: actor, decidedAt: new Date().toISOString() };
      this.pendingApprovals.set(approvalId, updated);
      this._upsertWorkspaceEntity('approval', approvalId, updated, actor, 'CONTRACT_VERIFIED');
      this._upsertWorkspaceEntity('task', approval.taskId, {
        taskId: approval.taskId,
        prompt: approval.requestSnapshot.prompt,
        status: 'APPROVAL_REJECTED',
        approvalId,
      }, actor, 'CONTRACT_VERIFIED');
      this._emit({ type: 'approval_resolved', approval: updated });
      return { ok: true, status: 'REJECTED', approval: updated, execution: null };
    }

    const grant = this.runtime.authority.issueGrant({
      scope: approval.requiredScope,
      capabilityId: approval.capabilityId,
      actor,
      ttlMs: 120_000,
    });
    const updated = {
      ...approval,
      status: 'APPROVED',
      decidedBy: actor,
      decidedAt: new Date().toISOString(),
      grantNonce: grant.nonce,
    };
    this.pendingApprovals.set(approvalId, updated);
    this._upsertWorkspaceEntity('approval', approvalId, updated, actor, 'CONTRACT_VERIFIED');

    const execution = await this.submitTask({
      ...approval.requestSnapshot,
      taskId: approval.taskId,
      approvalGrant: grant,
      actor,
    });
    this._emit({ type: 'approval_resolved', approval: updated, execution });
    return {
      ok: execution.ok,
      status: execution.status,
      approval: updated,
      execution,
    };
  }

  /**
   * Promotes recurring deterministic logic into a verified capability in the workspace registry.
   */
  async crystallizeFromTask(request = {}) {
    await this.init();
    const task = request.taskId ? this.runtime.state.getEntity('task', request.taskId)?.state : null;
    const title = request.title || task?.prompt || 'Crystallized workspace capability';
    const capabilityId = request.capabilityId ||
      `workspace.${(request.taskId || this._sha256(title)).replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 32)}`;
    // All callers share the same admission pipeline. Never compile rejected code as a fallback.
    const result = await this.admitCapability({
      ...request, title, capabilityId,
      candidateJs: request.candidateJs || request.sourceCode || task?.candidateJs,
      domainFacets: request.domainFacets || (task?.domain ? [task.domain] : ['workspace']),
    });
    if (!result.ok || !result.admitted) return { ...result, promoted: false };
    this._emit({ type: 'capability_crystallized', capability: result.capability, taskId: request.taskId ?? null });
    return { ...result, stateSeq: this.runtime.state.getEntity('capability', result.capabilityId)?.updatedAtSeq ?? null };
  }

  async crystallizeCapability(request = {}) {
    return this.crystallizeFromTask(request);
  }

  /**
   * Runs the 7-stage multimodal `Observe -> Interpret -> Resolve -> Authorize -> Execute -> Witness -> Compound`
   * verification check against the live preview or browser surface.
   */
  async runWitnessedPreviewCheck({
    url = 'http://127.0.0.1:4173',
    goal,
    frameSnapshot = null,
    targetSelector = null,
    actionKind = null,
    actionParams = {},
    adapter = null,
    elements = null,
    expectedPostcondition = null,
    preconditions = null,
    authority = null,
    compound = true,
  } = {}) {
    await this.init();
    const witnessId = `wit_${++this._seqCounter}_${this._sha256({ url, goal, ts: Date.now() }).slice(0, 8)}`;

    // Only a host-bound adapter can observe the developer's preview.
    const activeAdapter = adapter ?? this.options.previewAdapter;

    if (this.runtime.multimodalRuntime && activeAdapter) {
      const effectiveMultimodalAuthority = authority || this.defaultAuthority;
      const lifecycleRes = await this.runtime.multimodal.executeGoal({
        adapter: activeAdapter,
        goal: goal || `Verify preview surface at ${url}`,
        targetSelector,
        actionKind,
        actionParams,
        authority: effectiveMultimodalAuthority,
        expectedPostcondition,
        preconditions,
        compound,
      });

      const verified = lifecycleRes.ok === true &&
        this.runtime.multimodal.verifyWitnessReceipt(lifecycleRes.witnessReceipt)?.valid === true;
      const record = {
        witnessId,
        url,
        goal,
        targetSelector,
        ok: verified,
        assuranceClass: verified ? ASSURANCE_CLASSES.RUNTIME_WITNESSED : ASSURANCE_CLASSES.UNVERIFIED,
        decision: lifecycleRes.ok && !verified ? 'ABSTAIN' : lifecycleRes.decision,
        code: lifecycleRes.ok && !verified ? 'INVALID_WITNESS_RECEIPT' : lifecycleRes.code,
        reason: lifecycleRes.ok && !verified ? 'Could not verify the witness receipt.' : lifecycleRes.reason || null,
        receiptHash: lifecycleRes.witnessReceipt?.receiptHash || null,
        witnessReceipt: lifecycleRes.witnessReceipt || null,
        vlmCalls: lifecycleRes.vlmCalls ?? 0,
        vlmTokensUsed: lifecycleRes.vlmTokensUsed ?? 0,
        stages: lifecycleRes.stages || {},
        checkedAt: new Date().toISOString(),
      };
      this.witnessHistory.push(record);
      this._upsertWorkspaceEntity(
        'witness',
        witnessId,
        record,
        'multimodal-witness',
        verified ? 'WITNESS_VERIFIED' : 'OBSERVED',
      );
      this._emit({ type: 'witness_completed', witness: record, receipt: lifecycleRes.witnessReceipt || null });
      this.eventStream.emit(
        'verification_result',
        { kind: 'browser_witness', witness: record, assuranceClass: record.assuranceClass },
        { conversationId: this.activeConversationId },
      );

      return {
        ...lifecycleRes,
        ...record,
      };
    }

    const fallbackRecord = {
      witnessId,
      url,
      goal,
      ok: false,
      assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
      decision: 'ABSTAIN',
      code: !activeAdapter ? 'PREVIEW_ADAPTER_UNAVAILABLE' : 'MULTIMODAL_SUBSYSTEM_UNAVAILABLE',
      reason: !activeAdapter ? 'No live preview adapter is bound.' : 'Multimodal runtime is not bound.',
      checkedAt: new Date().toISOString(),
    };
    this.witnessHistory.push(fallbackRecord);
    return fallbackRecord;
  }

  async runBrowserWitness(request = {}) {
    return this.runWitnessedPreviewCheck(request);
  }

  async getStateTimeline({ fromSeq = 1, toSeq = Infinity } = {}) {
    await this.init();
    const events =
      typeof this.runtime.stateRuntime?.readEvents === 'function'
        ? this.runtime.stateRuntime.readEvents({ fromSeq, toSeq })
        : this._eventLog.filter((e) => e.seq >= fromSeq && e.seq <= toSeq);

    const entities = this.runtime.state.listEntities();
    const ledgerIntegrity = this.runtime.state.verifyLedger();

    return {
      ok: true,
      seq: this.runtime.stateRuntime?.seq ?? events[events.length - 1]?.seq ?? 0,
      rootStateHash: this.runtime.stateRuntime?.getRootStateHash?.() ?? null,
      ledgerIntegrity,
      eventCount: events.length,
      events,
      entities,
    };
  }

  async rollbackWorkspace(targetSeq, opts = {}) {
    await this.init();
    const res = this.runtime.state.rollback(targetSeq, opts);
    if (res?.ok) {
      this._emit({ type: 'workspace_rollback', targetSeq, result: res });
    }
    return res;
  }

  async replayTimeline({ fromSeq = 1, toSeq = Infinity } = {}) {
    await this.init();
    const res = this.runtime.state.replay({ fromSeq, toSeq });
    return {
      ...res,
      matched: res.matched ?? res.replayedRootStateHash === res.liveRootStateHash,
    };
  }

  #boundAdmissionSkill = null;

  // Exo intent aliases and resolver invocations both dispatch through this skill
  // table. Keep Exo's authority, workspace checks and receipt around host admission.
  #bindHostAdmission() {
    const skills = this.runtime.skills;
    const hotpath = skills?.get?.(HOTPATH_SKILL);
    if (!hotpath || hotpath === this.#boundAdmissionSkill) return;
    const capture = async ({ inputs, workspaceRoot }) => {
      if (workspaceRoot !== this.workspaceRoot) throw new Error('The skill belongs to a different workspace.');
      const admission = await this.admitCapability({
        capabilityId: inputs.capId || inputs.capabilityId,
        candidateJs: inputs.agentJsCode || inputs.jsSource,
        title: inputs.title,
        summary: inputs.summary,
        normativeContract: inputs.normativeContract,
        independentTestVectors: inputs.independentTestVectors,
        expectedHorizonRuns: inputs.expectedHorizonRuns ?? 5,
        triggerPhrases: inputs.triggerPhrases,
        actionVerbs: inputs.actionVerbs,
        entityTargets: inputs.entityTargets,
        domainFacets: inputs.domainFacets,
        permissionScope: inputs.permissionScope,
        taintedSource: inputs.taintedSource,
      });
      if (!admission.admitted) throw Object.assign(new Error(admission.reason), { code: admission.code });
      return admission.compoundingResult;
    };
    const verify = async ({ inputs, stepOutputs, resolver }) => {
      const { capId, version, key, signature } = stepOutputs.capture_and_prove;
      const registered = resolver.byCapabilityId.get(capId)?.find(sig => sig.key === key);
      if (registered !== signature || !this._verifyCapabilityArtifactIntegrity(registered).ok) {
        throw new Error('The registered capability does not match the verified admission.');
      }
      // Optional smoke inputs are separate from the independently supplied test vectors.
      let smokeExecution = null;
      let resolutionDecision = null;
      if (inputs.testInputs) {
        const resolved = resolver.resolve({ capabilityId: capId, versionRange: version, inputs: inputs.testInputs });
        resolutionDecision = resolved.decision;
        if (resolved.ok && resolved.capability === registered) {
          smokeExecution = await registered.invokeFn(inputs.testInputs);
        }
      }
      return { registered: true, capabilityId: capId, version, key, resolutionDecision, smokeExecution };
    };
    this.#boundAdmissionSkill = skills.register({
      ...hotpath,
      steps: [
        { stepId: 'capture_and_prove', run: capture },
        { stepId: 'verify_resolver_registration', run: verify },
      ],
    }, { registerInResolver: false });
    // Drift detection can still quarantine and queue changes. A replacement must
    // return through admission instead of the SDK's optional inline resynthesis.
    const drift = skills.get(DRIFT_SKILL);
    if (drift) skills.register({
      ...drift,
      preconditions: [...drift.preconditions, {
        name: 'workspace_admission_required',
        check: ({ inputs }) => inputs.agentJsCode || inputs.synthesizeFn
          ? { ok: false, reason: 'Submit replacement code through workspace admission.' }
          : true,
      }],
    }, { registerInResolver: false });
  }

  async runExoSkill(skillIdOrIntent, options = {}) {
    await this.init();
    if (!this.runtime.skills || typeof this.runtime.skills.run !== 'function') {
      throw new Error('@islx/exo-reflexes skill engine is unavailable.');
    }
    this.#bindHostAdmission();
    const t0 = performance.now();
    const res = await this.runtime.skills.run(skillIdOrIntent, {
      workspaceRoot: options.workspaceRoot || this.workspaceRoot,
      liveBindings: options.liveBindings ?? this.liveBindings,
      skipWorkspaceFacts: options.skipWorkspaceFacts ?? (this.liveBindings ? false : true),
      ...options,
    });
    const wallMs = Number((performance.now() - t0).toFixed(3));
    const execId = `skill_${++this._seqCounter}_${this._sha256({ skillIdOrIntent, ts: Date.now() }).slice(0, 8)}`;

    this.economics.recordExecution({
      taskId: execId,
      tier: res.tokensUsed === 0 ? 'zero_token_wasm' : 'fast_islx',
      status: res.ok ? 'EXECUTED' : res.status || 'FAILED',
      tokensUsed: Number(res.tokensUsed ?? res.metrics?.tokensUsed ?? 0),
      latencyMs: wallMs,
      inferenceSkipped: res.metrics?.modelInvoked === false,
      capabilityId: res.skillId || skillIdOrIntent,
      // A skill return value does not establish a signed capability execution.
      receiptVerified: false,
    });

    const summaryRecord = {
      execId,
      skillId: res.skillId || skillIdOrIntent,
      ok: Boolean(res.ok),
      status: res.status,
      tokensUsed: res.tokensUsed ?? 0,
      latencyMs: wallMs,
      outputSummary: await this.sdkModule.boundedOutputAsync(res.output ?? null),
      executedAt: new Date().toISOString(),
    };
    this.latestSkillResult = summaryRecord;

    this._upsertWorkspaceEntity(
      'skill_execution',
      execId,
      summaryRecord,
      options.actor || 'exo-skill-engine',
      res.ok ? 'CONTRACT_VERIFIED' : 'OBSERVED',
    );
    this._emit({ type: 'skill_executed', execId, result: res });
    return res;
  }

  async listReflexesAndToggle({ reflexId = null, enabled = null, subscribed = null } = {}) {
    await this.init();
    if (!this.runtime.reflexes) {
      return { ok: false, subscribed: false, rules: [], executions: [], suppressed: [], pendingApprovals: [], approvals: [] };
    }
    if (subscribed === true && typeof this.runtime.reflexes.start === 'function') {
      this.runtime.reflexes.start();
    } else if (subscribed === false && typeof this.runtime.reflexes.stop === 'function') {
      this.runtime.reflexes.stop();
    }
    let updatedRule = null;
    if (reflexId) {
      if (enabled === true) updatedRule = this.runtime.reflexes.enable(reflexId);
      else if (enabled === false) updatedRule = this.runtime.reflexes.disable(reflexId);
      else updatedRule = this.runtime.reflexes.toggle(reflexId);
    }
    return {
      ok: true,
      updatedRule,
      subscribed: this.runtime.reflexes.isSubscribed(),
      rules: this.runtime.reflexes.list(),
      executions: this.runtime.reflexes.executions(),
      suppressed: this.runtime.reflexes.suppressed(),
      pendingApprovals: (this.runtime.reflexes.pendingApprovals() || []).filter(
        (r) => !this._rejectedReflexApprovals.has(r.approvalId),
      ),
      approvals: this.runtime.reflexes.approvals(),
    };
  }

  async setReflexSubscription(opts = {}) {
    if (typeof opts === 'boolean') {
      return this.listReflexesAndToggle({ subscribed: opts });
    }
    return this.listReflexesAndToggle(opts);
  }

  async generateMeridian3dLanding(briefInput = {}) {
    await this.init();
    const effectiveInputs = {
      brief: briefInput.brief || `${briefInput.productName || briefInput.title || 'Meridian'} 3D spatial landing page`,
      productName: briefInput.productName || briefInput.title || 'Meridian',
      domain: briefInput.domain || 'islx.dev',
      themeMode: briefInput.themeMode || 'obsidian-dark',
      ...briefInput,
    };

    const skillResult = await this.runExoSkill('exo.meridian_3d_landing_ship', {
      inputs: effectiveInputs,
      authority: { scope: 'propose_only', actor: 'workspace-user' },
      skipWorkspaceFacts: briefInput.skipWorkspaceFacts ?? true,
    });

    const stepOut = skillResult.stepOutputs || {};
    const out = skillResult.output || {};
    const blueprint = out.blueprint || stepOut.blueprint || null;
    const scaffold = out.scaffold || stepOut.scaffold_landing || null;
    const antiSlopAudit = out.antiSlopAudit || stepOut.audit_anti_slop || null;
    const perfBudget = out.perfBudget || stepOut.perf_budget || null;
    const visualWitness = out.visualWitness || stepOut.visual_witness || null;
    const shipGate = out.shipGate || stepOut.ship_gate || null;

    const bundleId = `m3d_${++this._seqCounter}_${this._sha256(effectiveInputs).slice(0, 8)}`;
    const report = {
      ok: Boolean(skillResult.ok && (shipGate?.ready ?? true)),
      bundleId,
      decision: shipGate?.decision || out.decision || (skillResult.ok ? 'MERIDIAN_READY' : 'BLOCKED_SLOP_OR_BUDGET'),
      blueprint,
      scaffold,
      antiSlopAudit,
      perfBudget,
      visualWitness,
      shipGate,
      receipts: skillResult.receipts || [],
      skillResult,
    };
    this.latestMeridianReport = report;

    this._upsertWorkspaceEntity(
      'landing_bundle',
      bundleId,
      {
        bundleId,
        domain: effectiveInputs.domain,
        productName: effectiveInputs.productName,
        decision: report.decision,
        ready: Boolean(shipGate?.ready ?? skillResult.ok),
        antiSlopScore: antiSlopAudit?.score ?? null,
        withinBudget: perfBudget?.withinBudget ?? null,
        witnessPassed: visualWitness?.passed ?? null,
      },
      'studio3d',
      shipGate?.ready ? 'WITNESS_VERIFIED' : 'CONTRACT_VERIFIED',
    );
    this._emit({ type: 'studio3d_generated', bundleId, shipGate });

    return report;
  }

  async runVibecheckRepoAssurance(opts = {}) {
    await this.init();
    const targetRoot = resolve(opts.repoRoot || this.workspaceRoot);
    const skillResult = await this.runExoSkill('exo.repo_deep_assurance', {
      inputs: {
        repoRoot: targetRoot,
        changedPaths: opts.changedPaths || [],
        includeTests: opts.includeTests !== false,
        baselineSnapshot: opts.baselineSnapshot || null,
      },
      authority: { scope: 'propose_only', actor: 'workspace-user' },
      skipWorkspaceFacts: opts.skipWorkspaceFacts ?? true,
    });

    const stepOut = skillResult.stepOutputs || {};
    const out = skillResult.output || {};
    const codeGraph = out.codeGraph || stepOut.code_graph || null;
    const architectureRoutes = out.architectureRoutes || stepOut.architecture_routes || null;
    const securityScan = out.securityScan || stepOut.security_scan || null;
    const releaseReadiness = out.releaseReadiness || stepOut.release_readiness || null;

    const assuranceId = `vc_${++this._seqCounter}_${this._sha256({ targetRoot, ts: Date.now() }).slice(0, 8)}`;
    const verdict = releaseReadiness?.verdict || releaseReadiness?.decision || out.verdict || (skillResult.ok ? 'SHIP' : 'NO_SHIP');

    const report = {
      ok: Boolean(skillResult.ok),
      assuranceId,
      repoRoot: targetRoot,
      verdict,
      decision: verdict,
      assuranceClass: ASSURANCE_CLASSES.STATIC_ANALYSIS,
      codeGraph,
      architectureRoutes,
      securityScan,
      releaseReadiness,
      receipts: skillResult.receipts || [],
      skillResult,
      checkedAt: new Date().toISOString(),
    };
    this.latestVibecheckReport = report;

    this._upsertWorkspaceEntity(
      'repo_assurance',
      assuranceId,
      {
        assuranceId,
        repoRoot: targetRoot,
        verdict,
        filesIndexed: codeGraph?.files?.length ?? 0,
        findingsTotal: securityScan?.findings?.length ?? 0,
        criticalCount: securityScan?.criticalCount ?? 0,
        routesCount: architectureRoutes?.routes?.length ?? 0,
      },
      'vibecheck',
      verdict === 'SHIP' ? 'CONTRACT_VERIFIED' : 'OBSERVED',
    );
    this._emit({ type: 'vibecheck_completed', assuranceId, verdict, releaseReadiness });

    return report;
  }

  async runVibecheckGate(opts = {}) {
    return this.runVibecheckRepoAssurance(opts);
  }

  async getGovernanceAndEconomics() {
    await this.init();
    const sentinel = this.runtime.authority.checkSentinel({
      expectedBindings: this.liveBindings,
      liveBindings: this.liveBindings,
    });
    const ledgerIntegrity = this.runtime.authority.verifyLedgerIntegrity();
    const stateIntegrity = this.runtime.state.verifyLedger();
    const reflexPending = (this.runtime.reflexes?.pendingApprovals?.() || []).filter(
      (r) => !this._rejectedReflexApprovals.has(r.approvalId),
    );
    const namespace = this.flywheel.workspaceNamespaceHash;
    const inWorkspace = entry => entry.workspaceNamespaceHash === namespace;
    const workspaceApprovals = [...this.pendingApprovals.values()].filter(inWorkspace);
    const items = this.runtime.capabilities.list().filter(cap =>
      !this.runtime.resolver.revoked.has(cap.capabilityId) && !this._foreignCapability(null, cap.capabilityId)
    ).map(cap => {
      const sig = this.runtime.resolver.byCapabilityId.get(cap.capabilityId)?.find(s=>s.key===cap.key);
      if (sig?.permissionScope!=='pure' || sig.namespace!=='@islx/workspace-local') return cap;
      if (!this._verifyCapabilityArtifactIntegrity(sig).ok) return null;
      const symbol = this.#liveAdmissions.get(sig)?.fileBinding?.symbol;
      return {...cap,...(symbol ? { symbol } : {}),summary:sig.summary,triggerPhrases:[...(sig.triggerPhrases || [])],
        typedInputs:(sig.typedInputs || []).map(({name,sort,required})=>({name,sort,required}))};
    }).filter(Boolean);
    const provenance = this.flywheel.listProvenance().filter(inWorkspace);
    // A contract declaration alone has no proof. Count only live, ledger-backed admissions.
    const proven = provenance.filter(entry => {
      if (entry.internalAssuranceTier !== 'PROVEN_DUAL_SMT_WASM' ||
          entry.assuranceClass !== ASSURANCE_CLASSES.FORMALLY_PROVEN) return false;
      const sig = this.runtime.resolver.byCapabilityId.get(entry.capabilityId)?.find(v => v.key === entry.key);
      return sig && this._verifyCapabilityArtifactIntegrity(sig).ok;
    });
    const inlinePending = this.flowAuthority.listPending();
    const allPending = [
      ...workspaceApprovals.filter((a) => a.status === 'PENDING'),
      ...reflexPending,
      ...inlinePending,
    ];

    return {
      schema: 'islx.workspace-governance/v1',
      project: this.project,
      subsystems: this.runtime.subsystems,
      ecosystem: this.runtime.ecosystem?.getInventory?.() || null,
      skills: this.runtime.skills?.list?.() || [],
      reflexes: this.runtime.reflexes
        ? {
            subscribed: this.runtime.reflexes.isSubscribed(),
            rules: this.runtime.reflexes.list(),
            executions: this.runtime.reflexes.executions(),
            pendingApprovals: reflexPending,
          }
        : null,
      economics: { ...this.economics.getSummary(), editHistory: nativeEditHistory(this, stateIntegrity) },
      modelTiers: MODEL_TIERS,
      sentinel: {
        valid: sentinel?.valid !== false,
        code: sentinel?.code || 'SENTINEL_OK',
        invalidatedAxes: sentinel?.invalidatedAxes || [],
        axes: this.liveBindings,
      },
      volition: {
        protectedGlobs: this.protectedGlobs,
        pendingApprovals: allPending,
        approvalHistory: [...workspaceApprovals, ...this.flowAuthority.listHistory()],
      },
      releaseGate: {
        ledgerIntegrityValid: Boolean(
          ledgerIntegrity?.ok === true && ledgerIntegrity.valid === true && stateIntegrity?.valid === true,
        ),
        sentinelHealthy: sentinel?.valid !== false,
        pendingApprovalsCount: allPending.length,
        witnessChecksPassed: this.witnessHistory.filter((w) => w.ok).length,
        witnessChecksTotal: this.witnessHistory.length,
        dualSmtVerifiedContracts: proven.length,
      },
      capabilities: {
        size: { uniqueCapabilities: items.length, totalVersions: items.reduce((n, cap) => n + cap.versions.length, 0) },
        items, provenance,
        crystallizationQueue: this.crystallizationQueue.filter(inWorkspace),
      },
    };
  }

  /**
   * Timeline for snapshots: recent event headers and entity metadata, which is all the UI renders.
   * Full events and entity states (tens of MB on a used workspace) stay behind `getStateTimeline()`.
   */
  async _snapshotTimeline({ fromSeq = 1, toSeq = Infinity } = {}) {
    const sr = this.runtime.stateRuntime;
    if (typeof sr?.readEventHeaders !== 'function') return this.getStateTimeline({ fromSeq, toSeq });
    return {
      seq: sr.seq,
      rootStateHash: sr.getRootStateHash(),
      ledgerIntegrity: this.runtime.state.verifyLedger(),
      events: sr.readEventHeaders({ fromSeq, toSeq }),
      entities: this.runtime.state.listEntities({ includeState: false }),
    };
  }

  async getWorkspaceSnapshot(opts = {}) {
    const gov = await this.getGovernanceAndEconomics();
    const timeline = await this._snapshotTimeline({
      fromSeq: opts.fromSeq ?? 1,
      toSeq: opts.toSeq ?? Infinity,
    });
    const taskEntities = this.runtime.state
      .listEntities({ entityType: 'task' })
      .filter(e => !e.dirty && e.state?.taskId && e.state.workspaceNamespaceHash === this.flywheel.workspaceNamespaceHash)
      .map(e => e.state);

    // Reflex executions carry their full output (the repo-open vibecheck stores the code graph twice, megabytes per
    // run). The snapshot crosses IPC on every refresh and the renderer only lists them, so it gets the summary fields.
    const reflexHistory = (gov.reflexes?.executions || []).map(summarizeReflexExecution);
    return {
      ...gov,
      reflexes: gov.reflexes ? { ...gov.reflexes, executions: reflexHistory } : gov.reflexes,
      bridgeMode: 'electron-live',
      workspaceRoot: this.workspaceRoot,
      tasks: taskEntities,
      pendingApprovals: gov.volition.pendingApprovals,
      approvalHistory: gov.volition.approvalHistory,
      witnessHistory: [...this.witnessHistory],
      timeline: {
        seq: timeline.seq,
        rootStateHash: timeline.rootStateHash,
        ledgerValid: timeline.ledgerIntegrity?.valid === true,
        events: timeline.events,
        entities: timeline.entities,
      },
      protectedGlobs: this.protectedGlobs,
      crystallizationQueue: gov.capabilities.crystallizationQueue,
      reflexHistory,
      latestVibecheckReport: summarizeVibecheckReport(this.latestVibecheckReport),
      latestMeridianReport: this.latestMeridianReport,
      latestSkillResult: this.latestSkillResult,
    };
  }

  getCapitalSummary() {
    const econ = this.economics.getSummary();
    const countKind = (k) => this.capitalLedger.filter((c) => c.kind === k).length;
    const avoidedTokensEstimateTotal = this.capitalLedger.reduce(
      (acc, item) => acc + Number(item.avoidedTokensEstimate || 0),
      0,
    );

    return {
      schema: 'islx.computational-capital/v1',
      fabricatedTokens: false,
      // A subscription equivalent is not a charge to the account.
      liveSpendUsd: null,
      reportedInferenceUsd: econ.reportedInferenceUsd,
      estimatedInferenceUsd: econ.estimatedInferenceUsd,
      unpricedRuns: econ.unpricedRuns,
      totalUsd: econ.totalUsd,
      meteredTokensTotal: econ.totalTokensUsed,
      avoidedTokensEstimateTotal,
      verifiedWasmZeroTokenCount: countKind('verified_wasm_zero_token'),
      reusedVerifiedCapabilityCount: countKind('reused_verified_capability'),
      acquiredNewCapabilityCount: countKind('acquired_new_capability'),
      modelAssistedCount: countKind('model_assisted'),
      crossModelReuseCount: countKind('cross_model_reuse'),
      browserWitnessedCount: countKind('browser_witnessed'),
      autonomousReuseRate: econ.autonomousReuseRate,
      sessionTelemetry: { ...this.sessionManager.telemetry },
      recentEvents: this.capitalLedger.slice(-30),
    };
  }

  /**
   * Unified Snapshot combining all backward-compatible `getWorkspaceSnapshot()` fields
   * with full Singularity conversational, stream, Flow Mode, recovery, and capital state.
   */
  async getUnifiedSnapshot(opts = {}) {
    const base = await this.getWorkspaceSnapshot(opts);
    return {
      ...base,
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      bridgeSchema: WORKSPACE_BRIDGE_SCHEMA,
      streamEpoch: this.eventStream.epoch,
      lastSeq: this.eventStream.currentSeq,
      streamMetrics: this.eventStream.getMetrics(),
      flowPolicy: this.getFlowPolicy(),
      providerProfiles: PROVIDER_PROFILES,
      activeModelConfig: { ...this.activeModelConfig },
      activeConversationId: this.activeConversationId,
      conversations: this.listConversations(),
      pendingInlineApprovals: this.flowAuthority.listPending(),
      inlineApprovalHistory: this.flowAuthority.listHistory(),
      recoveryCheckpoints: this.recoveryEngine.listCheckpoints(),
      rollbackHistory: [...this.rollbackHistory],
      capitalSummary: this.getCapitalSummary(),
      capabilityItems: base.capabilities.items,
      bridgeMigration: {
        canonicalBridge: 'window.islxWorkspace',
        bridgeSchema: WORKSPACE_BRIDGE_SCHEMA,
        manifest: LEGACY_BRIDGE_MIGRATION_MANIFEST,
      },
    };
  }

  verifyReceipt(receipt, opts = {}) {
    if (!receipt || typeof receipt !== 'object') {
      return { valid: false, code: 'INVALID_RECEIPT_OBJECT', reason: 'Receipt must be an object.' };
    }
    if (receipt?.payload?.schema === 'islx.b7.visual-actuation-stage/v2') {
      return this.runtime.multimodal.verifyWitnessReceipt(receipt, opts);
    }
    if (this.runtime?.verifyReceipt && receipt.signatureBase64) {
      return this.runtime.verifyReceipt(receipt, opts);
    }
    if (this.sdkModule?.verifyExecutionReceipt && receipt.signatureBase64) {
      return this.sdkModule.verifyExecutionReceipt(receipt, opts);
    }
    return {
      valid: false,
      code: 'UNSUPPORTED_OR_UNSIGNED_RECEIPT',
      reason: 'Receipt does not carry a verifiable Ed25519 signature.',
    };
  }

  // Desktop-only. Never expose these controls as provider or workspace commands.
  async getRepairLab() {
    const { repairLabFor } = await import('./repair-lab.mjs');
    if (this.#closing || this.#openingProject || !this.liveBindings) throw Error('WORKSPACE_BUSY');
    this.#repairLab = repairLabFor(this);
    return this.#repairLab;
  }

  #flushConversations() {
    if (!this._conversationSaveTimer && !this._conversationSaveDirty && !this._conversationSaveInFlight && !this.#running.size) return;
    clearTimeout(this._conversationSaveTimer);
    this._conversationSaveTimer = null;
    this._saveConversations();
  }

  async close() {
    this.#closing = true;
    this.#abstractions = new AbstractionObserver();
    // Saved before the agents are asked to stop, in case the process ends first, and again with how each turn ended.
    this.#flushConversations();
    this.sessionManager.stopRuns();
    await Promise.allSettled(this.#turns);
    this.#flushConversations();
    if (this.runtime?.reflexes) {
      if (typeof this.runtime.reflexes.waitForIdle === 'function') {
        await this.runtime.reflexes.waitForIdle();
      }
      if (typeof this.runtime.reflexes.stop === 'function') {
        this.runtime.reflexes.stop();
      }
    }
    await this.sessionManager.close();
  }
}

/** A reflex execution without its output payloads: scalar fields only (ids, status, code, hashes, counts). */
function summarizeReflexExecution(ex) {
  if (!ex || typeof ex !== 'object') return ex;
  return Object.fromEntries(Object.entries(ex).filter(([, v]) => v === null || typeof v !== 'object'));
}

/** The report without the code graph, which the window never reads: megabytes over IPC on every refresh. */
function summarizeVibecheckReport(report) {
  if (!report) return report;
  const { codeGraph: _codeGraph, skillResult: _skillResult, ...summary } = report;
  return summary;
}

export async function createWorkspaceHost(options = {}) {
  const controller = new IslxWorkspaceController(options);
  await controller.init();
  return controller;
}
