/**
 * Canonical Workspace Contract, Request Lifecycle State Machine & Boundary Validators
 * (`@islx/workspace-host/src/contracts.mjs`).
 *
 * Defines the single versioned schema (`islx.workspace-contract/v1`) shared across
 * renderer, preload, Electron IPC host, and standalone runtime consumers.
 */

import { createHash, randomUUID } from 'node:crypto';

export const WORKSPACE_CONTRACT_VERSION = 'islx.workspace-contract/v1';
export const WORKSPACE_BRIDGE_SCHEMA = 'islx.workspace-bridge/v1';

export const EXECUTION_PATHS = Object.freeze({
  VERIFIED_DIRECT: 'VERIFIED_DIRECT',
  VERIFIED_COMPOSITION: 'VERIFIED_COMPOSITION',
  HYBRID_EXECUTION: 'HYBRID_EXECUTION',
  PERSISTENT_CODING: 'PERSISTENT_CODING',
  CLARIFICATION_OR_ABSTENTION: 'CLARIFICATION_OR_ABSTENTION',
});

export const ASSURANCE_CLASSES = Object.freeze({
  FORMALLY_PROVEN: 'FORMALLY_PROVEN',
  BOUNDED_VERIFICATION: 'BOUNDED_VERIFICATION',
  STATIC_ANALYSIS: 'STATIC_ANALYSIS',
  RUNTIME_WITNESSED: 'RUNTIME_WITNESSED',
  TEST_VALIDATED: 'TEST_VALIDATED',
  UNVERIFIED: 'UNVERIFIED',
});

export const REQUEST_LIFECYCLE_STATES = Object.freeze({
  RECEIVED: 'RECEIVED',
  RESOLVING: 'RESOLVING',
  AUTHORITY_EVALUATION: 'AUTHORITY_EVALUATION',
  AWAITING_APPROVAL: 'AWAITING_APPROVAL',
  EXECUTING: 'EXECUTING',
  VERIFYING: 'VERIFYING',
  COMPLETED: 'COMPLETED',
  ABSTAINED: 'ABSTAINED',
  CLARIFICATION_REQUIRED: 'CLARIFICATION_REQUIRED',
  CANCELLED: 'CANCELLED',
  FAILED: 'FAILED',
  RECOVERED: 'RECOVERED',
});

const TERMINAL_STATES = new Set([
  REQUEST_LIFECYCLE_STATES.COMPLETED,
  REQUEST_LIFECYCLE_STATES.ABSTAINED,
  REQUEST_LIFECYCLE_STATES.CLARIFICATION_REQUIRED,
  REQUEST_LIFECYCLE_STATES.CANCELLED,
  REQUEST_LIFECYCLE_STATES.FAILED,
]);

export const ALLOWED_LIFECYCLE_TRANSITIONS = Object.freeze({
  RECEIVED: new Set(['RESOLVING', 'CANCELLED', 'FAILED']),
  RESOLVING: new Set([
    'AUTHORITY_EVALUATION',
    'EXECUTING',
    'ABSTAINED',
    'CLARIFICATION_REQUIRED',
    'CANCELLED',
    'FAILED',
  ]),
  AUTHORITY_EVALUATION: new Set([
    'AWAITING_APPROVAL',
    'EXECUTING',
    'ABSTAINED',
    'CANCELLED',
    'FAILED',
  ]),
  AWAITING_APPROVAL: new Set([
    'AUTHORITY_EVALUATION',
    'EXECUTING',
    'ABSTAINED',
    'CANCELLED',
    'FAILED',
  ]),
  EXECUTING: new Set([
    'ABSTAINED',
    'AUTHORITY_EVALUATION',
    'AWAITING_APPROVAL',
    'VERIFYING',
    'COMPLETED',
    'CANCELLED',
    'FAILED',
  ]),
  VERIFYING: new Set(['COMPLETED', 'FAILED', 'CANCELLED']),
  COMPLETED: new Set(['RECOVERED']),
  ABSTAINED: new Set([]),
  CLARIFICATION_REQUIRED: new Set([]),
  CANCELLED: new Set(['RECOVERED']),
  FAILED: new Set(['RECOVERED']),
  RECOVERED: new Set([]),
});

export const WORKSPACE_COMMAND_TYPES = Object.freeze([
  'workspace.getSnapshot',
  'workspace.openProject',
  'workspace.listFiles',
  'workspace.readFile',
  'workspace.sendMessage',
  'workspace.steerSession',
  'workspace.cancelRequest',
  'workspace.resolvePreview',
  'workspace.respondApproval',
  'workspace.setFlowPolicy',
  'workspace.listConversations',
  'workspace.createConversation',
  'workspace.switchConversation',
  'workspace.setConversationArchived',
  'workspace.deleteConversation',
  'workspace.setConversationLocks',
  'workspace.getTurnReview',
  'workspace.recordTurnReceipt',
  'workspace.configureModel',
  'workspace.previewRollback',
  'workspace.executeRollback',
  'workspace.redoRecovery',
  'workspace.replayTimeline',
  'workspace.admitCapability',
  'workspace.reviewFunction',
  'workspace.reviewFunctionRepair',
  'workspace.reviewFunctionReuse',
  'workspace.applyFunctionReuse',
  'workspace.applyFunctionRepair',
  'workspace.saveFunction',
  'workspace.listSavedFunctions',
  'workspace.listFunctionSuggestions',
  'workspace.saveCombination',
  'workspace.reverifyFunction',
  'workspace.forgetFunction',
  'workspace.runVibecheck',
  'workspace.runBrowserWitness',
  'workspace.runExoSkill',
  'workspace.toggleReflex',
  'workspace.replayEventsSince',
  'workspace.verifyReceipt',
  'workspace.getTelemetryStatus',
  'workspace.setTelemetryOptIn',
  'workspace.syncTelemetryScorecard',
  'workspace.getBridgeMigrationStatus',
]);

const VALID_COMMAND_SET = new Set(WORKSPACE_COMMAND_TYPES);

const VALID_PERMISSION_SCOPES = new Set([
  'pure',
  'read_only',
  'propose_only',
  'workspace_write',
  'approval_gated',
  'privileged',
]);

const VALID_STEERING_MODES = new Set(['queue', 'steer', 'interrupt', 'cancel', 'unqueue']);

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Tracks legacy renderer bridges, their current migration status, active shim consumers,
 * and explicit retirement conditions (Section 13).
 */
export const LEGACY_BRIDGE_MIGRATION_MANIFEST = /* @__PURE__ */ Object.freeze([
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.islxWorkspace',
    role: 'Canonical single-bridge workspace host contract',
    status: 'CANONICAL_ACTIVE',
    consumers: ['IslxWorkspaceShell', 'StageSurface', 'TimelineSurface', 'CapabilitiesSurface', 'AssuranceEconomicsSurface'],
    removalCondition: 'Permanent canonical Workspace integration boundary.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.volitionHub',
    role: 'Legacy Morf coding rooms & rules IPC bridge',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer > AgentWorkspacePage (secondary legacy drawer only)'],
    removalCondition: 'Remove after secondary Morf legacy drawer is retired in v4.0.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.jargonaut',
    role: 'Legacy Swift PeerAuthority OS cleaner & Cortex engine bridge',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer > Cortex / Cleanup / ShadowMode'],
    removalCondition: 'Remove once OS cache-cleanup utilities are packaged as @islx/* ability packs.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.wholestackAgentHub',
    role: 'Legacy isolated worktree Mission Control modal bridge',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer > Missions'],
    removalCondition: 'Superseded in primary workspace by PersistentSessionManager isolated background workers.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.islx',
    role: 'Living Wallpaper & hardware Notch window geometry/widget bridge',
    status: 'SCOPED_SURFACE_ADAPTER',
    consumers: ['LivingDesktopApp (?surface=desktop & ?surface=notch)', 'LegacyHostDrawer > Collective Studio'],
    removalCondition: 'Workspace commands migrated to window.islxWorkspace; retain window-geometry subset for Ambient Wallpaper & Notch.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.jargonautBrowser',
    role: 'Embedded WebContentsView bounds & WebMCP bridge',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['ContextualInspector > Embedded Chromium View'],
    removalCondition: 'Fold native WebContentsView bounds control into workspace.browserBounds in v4.0.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.wholestackExecution',
    role: 'Legacy redacted PTY terminal bridge',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer > AppTerminal'],
    removalCondition: 'Superseded in primary flow by structured tool call & command receipts.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.wholestackRepoStudio',
    role: 'Legacy preview dev-server process controller',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer > WorkPreview'],
    removalCondition: 'Retire with LegacyHostDrawer.',
  }),
  /* @__PURE__ */ Object.freeze({
    bridgeGlobal: 'window.wholestackCanvas',
    role: 'Legacy per-repo markdown scratchpad canvas store',
    status: 'COMPATIBILITY_ADAPTER',
    consumers: ['LegacyHostDrawer > WorkspaceCanvas'],
    removalCondition: 'Superseded by @islx/state-runtime persistent entities.',
  }),
]);

/**
 * Maps internal runtime assurance strings to explicit user-facing assurance classes
 * without ever inflating static checks or unproved compositions into formal proofs (Section 9).
 */
export function mapInternalAssuranceToClass(assuranceTier, { isUnprovedComposition = false, hasTestsPassed = false } = {}) {
  const tier = String(assuranceTier || '').toUpperCase();
  if ((tier === 'PROVEN_DUAL_SMT_WASM' || tier === 'SMT_PROVED') && !isUnprovedComposition) {
    return ASSURANCE_CLASSES.FORMALLY_PROVEN;
  }
  if (tier === 'PROVEN_DUAL_SMT_WASM' && isUnprovedComposition) {
    return ASSURANCE_CLASSES.BOUNDED_VERIFICATION;
  }
  if (tier === 'WITNESS_VERIFIED') {
    return ASSURANCE_CLASSES.RUNTIME_WITNESSED;
  }
  if (tier === 'BOUNDED_VERIFICATION' || tier === 'CONTRACT_VERIFIED') {
    return hasTestsPassed ? ASSURANCE_CLASSES.TEST_VALIDATED : ASSURANCE_CLASSES.BOUNDED_VERIFICATION;
  }
  if (tier === 'STATIC_ANALYSIS') {
    return ASSURANCE_CLASSES.STATIC_ANALYSIS;
  }
  if (tier === 'TEST_VALIDATED') {
    return ASSURANCE_CLASSES.TEST_VALIDATED;
  }
  return hasTestsPassed ? ASSURANCE_CLASSES.TEST_VALIDATED : ASSURANCE_CLASSES.UNVERIFIED;
}

function hasForbiddenKeysDeep(value, depth = 0) {
  if (depth > 12) return true;
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenKeysDeep(item, depth + 1));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) return true;
    if (hasForbiddenKeysDeep(value[key], depth + 1)) return true;
  }
  return false;
}

function containsNullByte(str) {
  return typeof str === 'string' && str.includes('\0');
}

// Exo also accepts inputs through resolver-backed workspace.sendMessage calls.
// The renderer supplies task data, while the host owns the execution context.
const HOST_ONLY_SKILL_FIELDS = new Set([
  'workspaceRoot', 'liveBindings', 'workspaceBindings', 'environmentalBindings', 'expectedBindings',
  'skipWorkspaceFacts', 'requirementsLockPath', 'requireLockFile', 'authority', 'authorityScope',
  'approvalGrant', 'maxScope', 'nowMs', 'actor', 'synthesizeFn', 'repoRoot', 'rootDir',
]);

/**
 * Validates and sanitizes an incoming Workspace IPC/Client command envelope.
 * Enforces strict privilege boundaries: renderer callers can NEVER supply raw `approvalGrant`
 * objects or self-escalate authority bypasses across the bridge.
 */
export function validateWorkspaceCommand(rawEnvelope, { trustedInternalCaller = false } = {}) {
  if (!rawEnvelope || typeof rawEnvelope !== 'object' || Array.isArray(rawEnvelope)) {
    return { ok: false, code: 'INVALID_COMMAND_ENVELOPE', reason: 'Command envelope must be a plain object.' };
  }
  if (hasForbiddenKeysDeep(rawEnvelope)) {
    return { ok: false, code: 'PROTOTYPE_POLLUTION_REJECTED', reason: 'Command payload contains forbidden prototype keys.' };
  }

  const version = rawEnvelope.contractVersion || WORKSPACE_CONTRACT_VERSION;
  if (version !== WORKSPACE_CONTRACT_VERSION) {
    return {
      ok: false,
      code: 'UNSUPPORTED_CONTRACT_VERSION',
      reason: `Expected contractVersion "${WORKSPACE_CONTRACT_VERSION}", got "${String(version)}".`,
    };
  }

  const type = String(rawEnvelope.type || '').trim();
  if (!VALID_COMMAND_SET.has(type)) {
    return {
      ok: false,
      code: 'UNKNOWN_WORKSPACE_COMMAND',
      reason: `Unsupported workspace command "${type}".`,
    };
  }

  const payload =
    rawEnvelope.payload && typeof rawEnvelope.payload === 'object' && !Array.isArray(rawEnvelope.payload)
      ? rawEnvelope.payload
      : {};

  const libraryFields = {
    'workspace.reviewFunction': ['path','title'],
    'workspace.reviewFunctionRepair': ['capabilityId'],
    'workspace.reviewFunctionReuse': ['capabilityId','path'],
    'workspace.applyFunctionReuse': ['capabilityId','reviewHash'],
    'workspace.applyFunctionRepair': ['capabilityId','reviewHash'],
    'workspace.saveFunction': ['path','title','reviewHash'],
    'workspace.listSavedFunctions': [],
    'workspace.listFunctionSuggestions': [],
    'workspace.saveCombination': ['proposalId','reviewHash'],
    'workspace.reverifyFunction': ['capabilityId'],
    'workspace.forgetFunction': ['capabilityId'],
  }[type];
  if (libraryFields && (Object.keys(payload).some(k => !libraryFields.includes(k)) ||
      libraryFields.some(k => typeof payload[k] !== 'string' || !payload[k].trim() || payload[k].length > 320 ||
        containsNullByte(payload[k])))) {
    return { ok:false, code:'INVALID_FUNCTION_REQUEST', reason:'Expected only the named local function fields.' };
  }

  // Security critical: untrusted renderer bridges can NEVER supply a pre-signed/forged approvalGrant
  // or force privileged callerScope directly in a command payload!
  if (!trustedInternalCaller) {
    if (['previousVerification', 'editVerification', 'repairBinding', 'repairExpiresAtMs',
        'repairEvidence', 'regressions', 'regressionCount', 'acceptance'].some(k => Object.hasOwn(payload, k))) {
      return { ok: false, code: 'UNTRUSTED_REPAIR_EVIDENCE', reason: 'Repair evidence must come from a signed workspace turn.' };
    }
    if (payload.nowMs !== undefined) {
      return { ok: false, code: 'UNTRUSTED_CLOCK', reason: 'Only the host can set the verification time.' };
    }
    if (payload._existingTurnId !== undefined || payload._resumingFromApproval !== undefined) {
      return { ok: false, code: 'UNTRUSTED_RESUMPTION', reason: 'Only the host can resume approved turns.' };
    }
    if (type === 'workspace.openProject' && Object.keys(payload).some(key => key !== 'repoPath')) {
      return { ok: false, code: 'UNTRUSTED_PROJECT_CONFIGURATION', reason: 'The renderer can only select a project path.' };
    }
    if (type === 'workspace.runExoSkill' || type === 'workspace.sendMessage') {
      const skillCommand = type === 'workspace.runExoSkill';
      if ((skillCommand && Object.keys(payload).some(key => !['skillId', 'intent', 'inputs', 'meridianBrief'].includes(key))) ||
          [payload.inputs, payload.meridianBrief].some(data => data && Object.keys(data).some(key => HOST_ONLY_SKILL_FIELDS.has(key)))) {
        return { ok: false, code: 'UNTRUSTED_SKILL_CONTEXT', reason: 'Only the host can set skill workspace bindings and authority.' };
      }
    }
    const candidate = type === 'workspace.admitCapability' ? payload :
      type === 'workspace.runExoSkill' ? payload.inputs : payload.candidateCapability;
    if (candidate && (candidate.workspaceBindings !== undefined || candidate.namespace !== undefined ||
        candidate.originModelId !== undefined || candidate.originProviderId !== undefined ||
        candidate.ledger !== undefined || candidate.negativeProbes !== undefined)) {
      return { ok: false, code: 'UNTRUSTED_ADMISSION_SCOPE', reason: 'The host controls workspace scope and admission provenance.' };
    }
    if (type === 'workspace.runBrowserWitness' && (payload.adapter || payload.authority)) {
      return { ok: false, code: 'UNTRUSTED_WITNESS', reason: 'The host selects the live preview and its authority.' };
    }
    if (payload.testsValidated === true) {
      return { ok: false, code: 'UNTRUSTED_TEST_CLAIM', reason: 'A renderer cannot attest to test execution.' };
    }
    if (payload.approvalGrant !== undefined && payload.approvalGrant !== null) {
      return {
        ok: false,
        code: 'UNTRUSTED_APPROVAL_GRANT_INJECTION',
        reason: 'Renderer cannot inject raw approvalGrant tokens; use workspace.respondApproval with a host approvalId.',
      };
    }
    if (payload.authority && typeof payload.authority === 'object' && payload.authority.approvalGrant) {
      return {
        ok: false,
        code: 'UNTRUSTED_APPROVAL_GRANT_INJECTION',
        reason: 'Renderer cannot inject nested authority.approvalGrant tokens.',
      };
    }
    if (payload.authority != null || payload.authorityScope === 'privileged' || payload.authorityScope === 'approval_gated') {
      return {
        ok: false,
        code: 'RENDERER_PRIVILEGE_ESCALATION_DENIED',
        reason: 'Renderer cannot supply raw authority or elevated scope.',
      };
    }
  }

  if (payload.authorityScope !== undefined && !VALID_PERMISSION_SCOPES.has(payload.authorityScope)) {
    return {
      ok: false,
      code: 'INVALID_AUTHORITY_SCOPE',
      reason: `Invalid authorityScope "${String(payload.authorityScope)}".`,
    };
  }

  for (const strField of ['prompt', 'repoPath', 'relPath', 'conversationId', 'requestId', 'approvalId']) {
    if (payload[strField] !== undefined && payload[strField] !== null) {
      if (typeof payload[strField] !== 'string' || containsNullByte(payload[strField])) {
        return {
          ok: false,
          code: 'INVALID_STRING_FIELD',
          reason: `Field "${strField}" must be a valid string without null bytes.`,
        };
      }
      if (payload[strField].length > 64_000) {
        return {
          ok: false,
          code: 'PAYLOAD_TOO_LARGE',
          reason: `Field "${strField}" exceeds maximum 64 KB command limit.`,
        };
      }
    }
  }

  if (type === 'workspace.sendMessage') {
    const prompt = String(payload.prompt || '').trim();
    if (!prompt) {
      return { ok: false, code: 'EMPTY_MESSAGE_PROMPT', reason: 'Message prompt must be non-empty.' };
    }
  }

  if (type === 'workspace.steerSession') {
    const mode = String(payload.mode || '');
    if (!VALID_STEERING_MODES.has(mode)) {
      return {
        ok: false,
        code: 'INVALID_STEERING_MODE',
        reason: `Steering mode must be one of ${[...VALID_STEERING_MODES].join(', ')}.`,
      };
    }
  }

  const requestId =
    typeof rawEnvelope.requestId === 'string' && /^[a-zA-Z0-9_.:-]{4,96}$/.test(rawEnvelope.requestId)
      ? rawEnvelope.requestId
      : `req_${randomUUID().replace(/-/g, '').slice(0, 16)}`;

  const idempotencyKey =
    typeof rawEnvelope.idempotencyKey === 'string' && rawEnvelope.idempotencyKey.length <= 128
      ? rawEnvelope.idempotencyKey
      : requestId;

  return {
    ok: true,
    envelope: {
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      type,
      requestId,
      idempotencyKey,
      sentAt: typeof rawEnvelope.sentAt === 'string' ? rawEnvelope.sentAt : new Date().toISOString(),
      payload,
    },
  };
}

/**
 * Deterministic request lifecycle tracker ensuring every user request has a unique ID,
 * validated state transitions, duplicate-execution immunity, and complete provenance (Section 3).
 */
export class RequestLifecycleTracker {
  constructor({ maxRetained = 500 } = {}) {
    this.maxRetained = maxRetained;
    this.byRequestId = new Map();
    this.byIdempotencyKey = new Map();
  }

  begin({
    requestId = null,
    idempotencyKey = null,
    conversationId = 'conv_default',
    sessionId = null,
    prompt = '',
    actor = 'workspace-user',
  } = {}) {
    const effectiveId = requestId || `req_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const idemKey = idempotencyKey || effectiveId;

    if (this.byIdempotencyKey.has(idemKey)) {
      const existingId = this.byIdempotencyKey.get(idemKey);
      const existing = this.byRequestId.get(existingId);
      if (existing) {
        return {
          created: false,
          duplicate: true,
          record: this._clone(existing),
        };
      }
    }

    if (this.byRequestId.has(effectiveId)) {
      return {
        created: false,
        duplicate: true,
        record: this._clone(this.byRequestId.get(effectiveId)),
      };
    }

    const nowIso = new Date().toISOString();
    const promptSha256 = createHash('sha256').update(String(prompt || ''), 'utf8').digest('hex');

    const record = {
      contractVersion: WORKSPACE_CONTRACT_VERSION,
      requestId: effectiveId,
      idempotencyKey: idemKey,
      conversationId,
      sessionId,
      actor,
      prompt: String(prompt || ''),
      promptSha256,
      state: REQUEST_LIFECYCLE_STATES.RECEIVED,
      executionPath: null,
      assuranceClass: ASSURANCE_CLASSES.UNVERIFIED,
      createdAt: nowIso,
      updatedAt: nowIso,
      completedAt: null,
      transitions: [
        {
          from: null,
          to: REQUEST_LIFECYCLE_STATES.RECEIVED,
          at: nowIso,
          detail: 'Request received by canonical workspace pipeline',
        },
      ],
      timingsMs: {
        lookupMs: 0,
        inputBindingMs: 0,
        authorityEvalMs: 0,
        executionMs: 0,
        verificationMs: 0,
        receiptMs: 0,
        totalWallMs: 0,
      },
      provenance: {
        capabilityId: null,
        capabilityVersion: null,
        artifactSha256: null,
        originModelId: null,
        executedModelId: null,
        providerId: null,
        sessionLifecycle: null,
        executionMode: 'interactive',
        checkpointId: null,
        receiptId: null,
        receiptHash: null,
        witnessId: null,
        authorityDecision: null,
        crossModelInherited: false,
      },
    };

    this._pruneIfNeeded();
    this.byRequestId.set(effectiveId, record);
    this.byIdempotencyKey.set(idemKey, effectiveId);
    return { created: true, duplicate: false, record: this._clone(record) };
  }

  transition(requestId, toState, { detail = null, executionPath = undefined, assuranceClass = undefined, timingsPatch = null, provenancePatch = null } = {}) {
    const record = this.byRequestId.get(requestId);
    if (!record) {
      throw new Error(`UNKNOWN_REQUEST_ID: Cannot transition unknown request "${requestId}".`);
    }
    if (record.state !== toState) {
      const allowed = ALLOWED_LIFECYCLE_TRANSITIONS[record.state];
      if (!allowed || !allowed.has(toState)) {
        throw new Error(`INVALID_LIFECYCLE_TRANSITION: Cannot transition request "${requestId}" from ${record.state} to ${toState}.`);
      }
      const nowIso = new Date().toISOString();
      record.transitions.push({
        from: record.state,
        to: toState,
        at: nowIso,
        detail: detail || null,
      });
      record.state = toState;
      record.updatedAt = nowIso;
      if (TERMINAL_STATES.has(toState)) {
        record.completedAt = nowIso;
      }
    }

    if (executionPath !== undefined) record.executionPath = executionPath;
    if (assuranceClass !== undefined) record.assuranceClass = assuranceClass;
    if (timingsPatch && typeof timingsPatch === 'object') {
      record.timingsMs = { ...record.timingsMs, ...timingsPatch };
    }
    if (provenancePatch && typeof provenancePatch === 'object') {
      record.provenance = { ...record.provenance, ...provenancePatch };
    }
    return this._clone(record);
  }

  get(requestId) {
    const rec = this.byRequestId.get(requestId);
    return rec ? this._clone(rec) : null;
  }

  list({ conversationId = null } = {}) {
    const all = [...this.byRequestId.values()];
    const filtered = conversationId ? all.filter((r) => r.conversationId === conversationId) : all;
    return filtered.map((r) => this._clone(r));
  }

  _pruneIfNeeded() {
    while (this.byRequestId.size >= this.maxRetained) {
      const oldestKey = this.byRequestId.keys().next().value;
      if (!oldestKey) break;
      const oldest = this.byRequestId.get(oldestKey);
      this.byRequestId.delete(oldestKey);
      if (oldest?.idempotencyKey) {
        this.byIdempotencyKey.delete(oldest.idempotencyKey);
      }
    }
  }

  _clone(rec) {
    return JSON.parse(JSON.stringify(rec, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
  }
}
