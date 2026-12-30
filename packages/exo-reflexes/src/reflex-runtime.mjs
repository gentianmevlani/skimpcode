/**
 * Event-Driven State Reflex Runtime (`@islx/exo-reflexes/reflex-runtime`).
 *
 * Subscribes directly to `@islx/state-runtime` entity transitions, evaluates
 * declarative `islx.reflex-rule/v1` rules with strict storm/loop safety
 * (idempotency `(reflexId, sourceEventHash)`, `meta.reflexDepth` cascade cap,
 * and cooldown windows), executes `read_only` / `propose_only` reflexes at 0 LLM
 * tokens with `REFLEX_EXECUTION` state receipts, and strictly contains any
 * `approval_gated` / `privileged` target by emitting `REFLEX_APPROVAL_QUEUED`
 * without ever bypassing `@islx/authority`.
 */

import { canonicalJson, sha256Hex } from '../../authority/src/index.mjs';
import { PERMISSION_SCOPE_RANK } from '../../capability-resolver/src/index.mjs';

export const REFLEX_RULE_SCHEMA = 'islx.reflex-rule/v1';
export const REFLEX_EXECUTION_SCHEMA = 'islx.reflex-execution/v1';
export const REFLEX_APPROVAL_SCHEMA = 'islx.reflex-approval-queued/v1';

const MAX_AUTONOMOUS_SCOPE_RANK = PERMISSION_SCOPE_RANK.propose_only;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeStringArray(val) {
  if (val === null || val === undefined) return null;
  if (Array.isArray(val)) return val.map(String).filter(Boolean);
  return [String(val)].filter(Boolean);
}

/**
 * Validates and normalizes an `islx.reflex-rule/v1` rule definition.
 */
export function defineReflexRule(raw) {
  if (!isPlainObject(raw)) {
    throw new TypeError('Reflex rule definition must be an object.');
  }
  const reflexId = String(raw.reflexId || raw.id || '').trim();
  if (!reflexId) {
    throw new Error('Reflex rule requires a non-empty reflexId.');
  }
  const targetCapabilityOrSkillId = String(
    raw.targetCapabilityOrSkillId || raw.targetCapabilityId || raw.targetSkillId || '',
  ).trim();
  if (!targetCapabilityOrSkillId) {
    throw new Error(`Reflex "${reflexId}" requires targetCapabilityOrSkillId.`);
  }

  const autonomousMaxScope = String(raw.autonomousMaxScope || 'propose_only').toLowerCase();
  if (!Object.hasOwn(PERMISSION_SCOPE_RANK, autonomousMaxScope)) {
    throw new Error(`Reflex "${reflexId}" has invalid autonomousMaxScope "${autonomousMaxScope}".`);
  }

  const cooldownMs = Math.max(0, Number(raw.cooldownMs ?? 0));
  const maxCascadeDepth = Math.max(1, Number(raw.maxCascadeDepth ?? 2));

  return Object.freeze({
    schema: REFLEX_RULE_SCHEMA,
    reflexId,
    title: String(raw.title || reflexId).trim(),
    summary: String(raw.summary || raw.title || reflexId).trim(),
    enabled: raw.enabled !== false,
    watchEntityType: normalizeStringArray(raw.watchEntityType ?? raw.watchEntityTypes),
    watchTransitionTypes: normalizeStringArray(raw.watchTransitionTypes ?? raw.watchTransitionType),
    whenPredicate: typeof raw.whenPredicate === 'function' ? raw.whenPredicate : null,
    targetCapabilityOrSkillId,
    targetPermissionScope: raw.targetPermissionScope ? String(raw.targetPermissionScope).toLowerCase() : null,
    inputMapper: typeof raw.inputMapper === 'function' ? raw.inputMapper : null,
    autonomousMaxScope,
    cooldownMs,
    maxCascadeDepth,
  });
}

/**
 * 6 Built-in First-Party Workspace Reflexes (`islx.reflex-rule/v1`).
 */
export const BUILTIN_WORKSPACE_REFLEXES = Object.freeze([
  defineReflexRule({
    reflexId: 'reflex.on_repo_open_vibecheck',
    title: 'On Repo Open -> VibeCheck Code Graph',
    summary: 'Indexes repository code graph deterministically at 0 tokens when a repo/workspace entity opens.',
    // Off unless the owner turns it on: nothing reads the result, and reading every file blocks the app's main thread.
    enabled: false,
    watchEntityType: ['repo', 'workspace'],
    watchTransitionTypes: ['ENTITY_UPSERT', 'repo.opened', 'workspace.opened'],
    whenPredicate: (event, entities) =>
      event.transitionType === 'repo.opened' ||
      event.transitionType === 'workspace.opened' ||
      entities.some((e) => e.state?.status === 'opened' || Boolean(e.state?.repoRoot || e.state?.workspaceRoot)),
    targetCapabilityOrSkillId: 'vibecheck.code_graph',
    inputMapper: (_event, entities) => {
      const state = entities[0]?.state || {};
      return {
        repoRoot: state.repoRoot || state.workspaceRoot || state.path || process.cwd(),
        includeTests: state.includeTests !== false,
      };
    },
    autonomousMaxScope: 'propose_only',
    cooldownMs: 100,
    maxCascadeDepth: 2,
  }),

  defineReflexRule({
    reflexId: 'reflex.on_file_diff_impact_and_security',
    title: 'On File Diff -> Impact & Security Assurance',
    summary: 'Runs VibeCheck deep repo assurance across changed paths on file_diff state transitions.',
    watchEntityType: ['file_diff', 'diff', 'file_change'],
    watchTransitionTypes: ['ENTITY_UPSERT', 'file.diffed', 'file.changed'],
    targetCapabilityOrSkillId: 'exo.repo_deep_assurance',
    inputMapper: (_event, entities) => {
      const state = entities[0]?.state || {};
      const changedPaths = Array.isArray(state.changedPaths)
        ? state.changedPaths
        : state.path
          ? [state.path]
          : [];
      return {
        repoRoot: state.repoRoot || state.workspaceRoot || process.cwd(),
        changedPaths,
      };
    },
    autonomousMaxScope: 'propose_only',
    cooldownMs: 100,
    maxCascadeDepth: 2,
  }),

  defineReflexRule({
    reflexId: 'reflex.on_3d_scene_change_anti_slop',
    title: 'On 3D Scene Change -> Anti-Slop Audit',
    summary: 'Runs Meridian 3D Studio anti-slop static gate whenever a 3D landing scene entity updates.',
    watchEntityType: ['scene_3d', 'landing_bundle', 'studio3d_scene'],
    watchTransitionTypes: ['ENTITY_UPSERT', 'scene3d.updated', 'scene.changed'],
    targetCapabilityOrSkillId: 'studio3d.audit_anti_slop',
    inputMapper: (_event, entities) => {
      const state = entities[0]?.state || {};
      return {
        ...(state.files ? { files: state.files } : {}),
        ...(state.scaffold_landingResult ? { scaffold_landingResult: state.scaffold_landingResult } : {}),
        ...(state.brief ? { brief: state.brief } : {}),
        html: state.html || state.files?.['index.html'] || '',
        css: state.css || state.files?.['styles.css'] || '',
        js: state.js || state.files?.['scene-runtime.mjs'] || '',
      };
    },
    autonomousMaxScope: 'propose_only',
    cooldownMs: 100,
    maxCascadeDepth: 2,
  }),

  defineReflexRule({
    reflexId: 'reflex.on_preview_mount_visual_witness',
    title: 'On Preview Mount -> Witnessed UI Verification',
    summary: 'Runs 7-stage @islx/multimodal perception-to-witness check when a preview mounts.',
    watchEntityType: ['preview', 'ui_preview', 'preview_mount'],
    watchTransitionTypes: ['ENTITY_UPSERT', 'preview.mounted', 'preview.updated'],
    targetCapabilityOrSkillId: 'exo.witnessed_ui_verification',
    inputMapper: (_event, entities) => {
      const entity = entities[0] || {};
      const state = entity.state || {};
      return {
        previewId: entity.entityId || 'preview',
        adapter: state.adapter || null,
        pageUrl: state.pageUrl || 'https://preview.islx.local/',
        widthPx: state.widthPx || 800,
        heightPx: state.heightPx || 600,
        elements: state.elements || null,
        goal: state.goal || 'Verify primary interactive CTA button',
        targetSelector: state.targetSelector || null,
        actionKind: state.actionKind || 'click',
        expectedPostcondition: state.expectedPostcondition ?? null,
      };
    },
    autonomousMaxScope: 'propose_only',
    cooldownMs: 100,
    maxCascadeDepth: 2,
  }),

  defineReflexRule({
    reflexId: 'reflex.on_sentinel_drift_invalidate',
    title: 'On Sentinel Drift -> Isolate Stale & Queue V2',
    summary: 'Triggers exo.drift_recovery_and_resynthesize when 6-axis Sentinel drift is recorded in state.',
    watchEntityType: ['sentinel', 'workspace_bindings', 'sentinel_state'],
    watchTransitionTypes: ['ENTITY_UPSERT', 'sentinel.drifted', 'bindings.updated'],
    whenPredicate: (event, entities) =>
      event.transitionType === 'sentinel.drifted' ||
      entities.some(
        (e) =>
          e.state?.drifted === true ||
          e.state?.valid === false ||
          (Array.isArray(e.state?.invalidatedAxes) && e.state.invalidatedAxes.length > 0),
      ),
    targetCapabilityOrSkillId: 'exo.drift_recovery_and_resynthesize',
    inputMapper: (_event, entities) => {
      const state = entities[0]?.state || {};
      return {
        workspaceRoot: state.workspaceRoot || process.cwd(),
        expectedBindings: state.expectedBindings || null,
        liveBindings: state.liveBindings || null,
        targetCapabilityId: state.targetCapabilityId || null,
        revokeStale: state.revokeStale === true,
      };
    },
    autonomousMaxScope: 'propose_only',
    cooldownMs: 100,
    maxCascadeDepth: 2,
  }),

  defineReflexRule({
    reflexId: 'reflex.on_release_tag_require_approval',
    title: 'On Release Tag -> Queue Approval Gate',
    summary: 'Detects release_tag transitions targeting approval_gated publish and queues REFLEX_APPROVAL_QUEUED without bypassing authority.',
    watchEntityType: ['release', 'release_tag'],
    watchTransitionTypes: ['ENTITY_UPSERT', 'release.tagged', 'release.requested'],
    targetCapabilityOrSkillId: 'ops.release_publish',
    targetPermissionScope: 'approval_gated',
    inputMapper: (_event, entities) => {
      const entity = entities[0] || {};
      const state = entity.state || {};
      return {
        releaseTag: state.releaseTag || state.tag || entity.entityId || 'v1.0.0',
        repoRoot: state.repoRoot || process.cwd(),
        artifacts: state.artifacts || [],
      };
    },
    autonomousMaxScope: 'propose_only',
    cooldownMs: 0,
    maxCascadeDepth: 2,
  }),
]);

/**
 * Creates the Event-Driven State Reflex Runtime (`islx.reflex-rule/v1`).
 */
export function createReflexRuntime({
  sdkRuntime = null,
  stateRuntime = null,
  resolver = null,
  authorityEngine = null,
  exoSkillEngine = null,
  includeBuiltinReflexes = true,
  rules = [],
  autoSubscribe = true,
  nowFn = () => Date.now(),
} = {}) {
  const effectiveState = stateRuntime || sdkRuntime?.stateRuntime || null;
  const effectiveResolver = resolver || sdkRuntime?.resolver || null;
  const effectiveAuthority = authorityEngine || sdkRuntime?.authorityEngine || null;

  const rulesById = new Map();
  const seenEventKeys = new Set();
  const lastFiredAtByReflex = new Map();
  const executionHistory = [];
  const suppressedHistory = [];
  const approvalQueue = new Map();
  const pendingPromises = new Set();

  let unsubscribeFn = null;

  function resolveTargetScope(rule) {
    if (rule.targetPermissionScope) {
      return rule.targetPermissionScope;
    }
    const skill = exoSkillEngine?.getSkill?.(rule.targetCapabilityOrSkillId);
    if (skill) {
      return skill.maxPermissionScope;
    }
    const versions = effectiveResolver?.byCapabilityId?.get(rule.targetCapabilityOrSkillId);
    if (Array.isArray(versions) && versions[0]?.permissionScope) {
      return versions[0].permissionScope;
    }
    return 'read_only';
  }

  function extractMatchedEntities(event, rule) {
    const changed = Array.isArray(event.changedEntities) ? event.changedEntities : [];
    const matched = [];
    for (const ce of changed) {
      if (rule.watchEntityType && !rule.watchEntityType.includes(ce.entityType)) {
        continue;
      }
      const liveEntity = effectiveState?.getEntity?.(ce.entityType, ce.entityId) || null;
      matched.push(
        liveEntity || {
          entityType: ce.entityType,
          entityId: ce.entityId,
          version: ce.toVersion ?? ce.version ?? 1,
          state: event.metadata?.entityState || {},
          stateHash: ce.stateHash || null,
        },
      );
    }
    return matched;
  }

  function matchesRule(event, rule) {
    if (!rule.enabled) return { matched: false, entities: [] };
    if (event.transitionType === 'REFLEX_EXECUTION' || event.transitionType === 'REFLEX_APPROVAL_QUEUED') {
      if (!rule.watchTransitionTypes || !rule.watchTransitionTypes.includes(event.transitionType)) {
        return { matched: false, entities: [] };
      }
    }
    if (rule.watchTransitionTypes && !rule.watchTransitionTypes.includes(event.transitionType)) {
      return { matched: false, entities: [] };
    }
    const entities = extractMatchedEntities(event, rule);
    if (rule.watchEntityType && entities.length === 0) {
      return { matched: false, entities: [] };
    }
    if (rule.whenPredicate) {
      const ok = Boolean(rule.whenPredicate(event, entities, { stateRuntime: effectiveState }));
      if (!ok) return { matched: false, entities };
    }
    return { matched: true, entities };
  }

  function recordSuppressed(rule, sourceEventHash, code, reason, depth) {
    const entry = {
      ok: false,
      suppressed: true,
      reflexId: rule.reflexId,
      sourceEventHash,
      code,
      reason,
      reflexDepth: depth,
      timestamp: new Date(nowFn()).toISOString(),
    };
    suppressedHistory.push(entry);
    return entry;
  }

  async function executeRuleForEvent(rule, event, matchedEntities, sourceEventHash, nextDepth, eventNowMs) {
    const targetScope = resolveTargetScope(rule);
    const targetRank = PERMISSION_SCOPE_RANK[targetScope] ?? 99;
    const ruleMaxRank = Math.min(
      PERMISSION_SCOPE_RANK[rule.autonomousMaxScope] ?? MAX_AUTONOMOUS_SCOPE_RANK,
      MAX_AUTONOMOUS_SCOPE_RANK,
    );

    const mappedInputs = rule.inputMapper
      ? rule.inputMapper(event, matchedEntities, { stateRuntime: effectiveState, sdkRuntime })
      : { ...(matchedEntities[0]?.state || {}), eventMetadata: event.metadata || {} };

    // Strict Authority Containment: approval_gated / privileged / above autonomousMaxScope NEVER run autonomously!
    if (
      targetScope === 'approval_gated' ||
      targetScope === 'privileged' ||
      targetRank > ruleMaxRank
    ) {
      const approvalId = `${rule.reflexId}:${sourceEventHash.slice(0, 12)}`;
      const queueRecord = {
        schema: REFLEX_APPROVAL_SCHEMA,
        approvalId,
        reflexId: rule.reflexId,
        targetCapabilityOrSkillId: rule.targetCapabilityOrSkillId,
        requiredScope: targetScope,
        autonomousMaxScope: rule.autonomousMaxScope,
        status: 'REFLEX_APPROVAL_QUEUED',
        executedAutonomously: false,
        sourceEventHash,
        sourceSeq: event.seq ?? null,
        reflexDepth: nextDepth,
        inputs: mappedInputs,
        queuedAt: new Date(eventNowMs).toISOString(),
      };

      approvalQueue.set(approvalId, queueRecord);

      let stateEventSeq = null;
      let stateEventHash = null;
      if (effectiveState && typeof effectiveState.applyTransition === 'function') {
        const stRes = effectiveState.applyTransition({
          transitionType: 'REFLEX_APPROVAL_QUEUED',
          actor: `reflex:${rule.reflexId}`,
          authorityScope: 'propose_only',
          assuranceTier: 'CONTRACT_VERIFIED',
          targets: [['reflex_approval', approvalId]],
          mutateFn: (_draft, sctx) => {
            sctx.setState('reflex_approval', approvalId, queueRecord);
          },
          metadata: {
            reflexId: rule.reflexId,
            reflexDepth: nextDepth,
            sourceEventHash,
            targetCapabilityOrSkillId: rule.targetCapabilityOrSkillId,
            requiredScope: targetScope,
          },
        });
        stateEventSeq = stRes?.seq ?? stRes?.event?.seq ?? null;
        stateEventHash = stRes?.eventHash ?? stRes?.event?.eventHash ?? null;
      }

      const out = {
        ok: true,
        status: 'REFLEX_APPROVAL_QUEUED',
        code: 'REFLEX_APPROVAL_QUEUED',
        executedAutonomously: false,
        reflexId: rule.reflexId,
        approvalId,
        targetCapabilityOrSkillId: rule.targetCapabilityOrSkillId,
        requiredScope: targetScope,
        reflexDepth: nextDepth,
        sourceEventHash,
        tokensUsed: 0,
        stateEventSeq,
        stateEventHash,
        queueRecord,
      };
      executionHistory.push(out);
      return out;
    }

    // Autonomous execution for pure / read_only / propose_only at 0 LLM tokens
    const effectiveScope = targetRank <= PERMISSION_SCOPE_RANK.propose_only ? targetScope : 'propose_only';
    const actor = `reflex:${rule.reflexId}`;
    const metaContext = {
      reflexId: rule.reflexId,
      reflexDepth: nextDepth,
      sourceEventHash,
    };

    let execRes;
    const targetSkill = exoSkillEngine?.getSkill?.(rule.targetCapabilityOrSkillId);
    if (targetSkill) {
      execRes = await exoSkillEngine.runSkill(targetSkill.skillId, {
        inputs: mappedInputs,
        authority: { scope: effectiveScope, actor },
        actor,
        metadata: metaContext,
        nowMs: eventNowMs,
      });
    } else if (sdkRuntime && typeof sdkRuntime.execute === 'function') {
      execRes = await sdkRuntime.execute({
        capabilityId: rule.targetCapabilityOrSkillId,
        inputs: mappedInputs,
        authority: { scope: effectiveScope, actor },
        fallbackModel: false,
        actor,
        nowMs: eventNowMs,
      });
    } else if (effectiveResolver) {
      const resolved = effectiveResolver.resolve({
        capabilityId: rule.targetCapabilityOrSkillId,
        inputs: mappedInputs,
        authority: { scope: effectiveScope },
        nowMs: eventNowMs,
      });
      if (!resolved.ok || typeof resolved.capability?.invokeFn !== 'function') {
        execRes = {
          ok: false,
          code: resolved.code || 'MISSING_CAPABILITY_HANDLER',
          reason: resolved.reason || `Cannot invoke "${rule.targetCapabilityOrSkillId}"`,
          output: null,
        };
      } else {
        const output = await resolved.capability.invokeFn(mappedInputs);
        execRes = { ok: true, code: 'EXECUTED', output, metrics: { tokensUsed: 0 } };
      }
    } else {
      execRes = {
        ok: false,
        code: 'NO_RUNTIME_FOR_REFLEX',
        reason: 'Neither exoSkillEngine, sdkRuntime, nor resolver is configured.',
        output: null,
      };
    }

    const tokensUsed = Number(execRes?.tokensUsed ?? execRes?.metrics?.tokensUsed ?? 0);
    const execId = `${rule.reflexId}:${sourceEventHash.slice(0, 12)}`;
    const receiptRecord = {
      schema: REFLEX_EXECUTION_SCHEMA,
      execId,
      reflexId: rule.reflexId,
      targetCapabilityOrSkillId: rule.targetCapabilityOrSkillId,
      authorityScope: effectiveScope,
      ok: Boolean(execRes?.ok),
      code: execRes?.code || (execRes?.ok ? 'EXECUTED' : 'FAILED'),
      reason: execRes?.reason || null,
      tokensUsed,
      sourceEventHash,
      sourceSeq: event.seq ?? null,
      reflexDepth: nextDepth,
      outputHash: sha256Hex(execRes?.output ?? null),
      executedAt: new Date(eventNowMs).toISOString(),
    };

    let stateEventSeq = null;
    let stateEventHash = null;
    if (effectiveState && typeof effectiveState.applyTransition === 'function') {
      const stRes = effectiveState.applyTransition({
        transitionType: 'REFLEX_EXECUTION',
        actor,
        authorityScope: effectiveScope,
        assuranceTier: 'CONTRACT_VERIFIED',
        targets: [['reflex_execution', execId]],
        mutateFn: (_draft, sctx) => {
          sctx.setState('reflex_execution', execId, receiptRecord);
        },
        metadata: {
          reflexId: rule.reflexId,
          reflexDepth: nextDepth,
          sourceEventHash,
          targetCapabilityOrSkillId: rule.targetCapabilityOrSkillId,
          tokensUsed,
          executionOk: Boolean(execRes?.ok),
        },
      });
      stateEventSeq = stRes?.seq ?? stRes?.event?.seq ?? null;
      stateEventHash = stRes?.eventHash ?? stRes?.event?.eventHash ?? null;
    }

    const result = {
      ok: Boolean(execRes?.ok),
      status: execRes?.ok ? 'REFLEX_EXECUTED' : 'REFLEX_EXECUTION_FAILED',
      code: receiptRecord.code,
      reason: receiptRecord.reason,
      executedAutonomously: true,
      reflexId: rule.reflexId,
      execId,
      targetCapabilityOrSkillId: rule.targetCapabilityOrSkillId,
      authorityScope: effectiveScope,
      reflexDepth: nextDepth,
      sourceEventHash,
      tokensUsed,
      output: execRes?.output ?? null,
      executionResult: execRes,
      stateEventSeq,
      stateEventHash,
      receiptRecord,
    };

    executionHistory.push(result);
    return result;
  }

  function handleStateEvent(event, { nowMs = undefined } = {}) {
    if (!event || typeof event !== 'object') return Promise.resolve([]);
    const eventNowMs = nowMs ?? nowFn();
    const sourceEventHash =
      event.eventHash ||
      sha256Hex(
        canonicalJson({
          seq: event.seq ?? null,
          transitionType: event.transitionType ?? null,
          changedEntities: event.changedEntities ?? [],
          metadata: event.metadata ?? {},
        }),
      );

    const incomingDepth = Number(event.metadata?.reflexDepth ?? 0);
    const nextDepth = incomingDepth + 1;
    const dispatched = [];

    for (const rule of rulesById.values()) {
      const match = matchesRule(event, rule);
      if (!match.matched) continue;

      // 1. Self-recursion / same-reflex guard
      if (event.metadata?.reflexId === rule.reflexId && incomingDepth > 0) {
        dispatched.push(
          Promise.resolve(
            recordSuppressed(
              rule,
              sourceEventHash,
              'SELF_REFLEX_RECURSION_BLOCKED',
              `Reflex "${rule.reflexId}" ignored self-emitted transition.`,
              incomingDepth,
            ),
          ),
        );
        continue;
      }

      // 2. Cascade depth limit (`meta.reflexDepth`)
      if (incomingDepth >= rule.maxCascadeDepth) {
        dispatched.push(
          Promise.resolve(
            recordSuppressed(
              rule,
              sourceEventHash,
              'MAX_CASCADE_DEPTH_EXCEEDED',
              `Reflex "${rule.reflexId}" suppressed at reflexDepth=${incomingDepth} (maxCascadeDepth=${rule.maxCascadeDepth}).`,
              incomingDepth,
            ),
          ),
        );
        continue;
      }

      // 3. Idempotency check `(reflexId, sourceEventHash)`
      const idempotencyKey = `${rule.reflexId}::${sourceEventHash}`;
      if (seenEventKeys.has(idempotencyKey)) {
        dispatched.push(
          Promise.resolve(
            recordSuppressed(
              rule,
              sourceEventHash,
              'IDEMPOTENT_DUPLICATE_EVENT',
              `Event ${sourceEventHash.slice(0, 12)} already processed by "${rule.reflexId}".`,
              incomingDepth,
            ),
          ),
        );
        continue;
      }

      // 4. Cooldown window check
      const lastFiredAt = lastFiredAtByReflex.get(rule.reflexId);
      if (rule.cooldownMs > 0 && lastFiredAt !== undefined && eventNowMs - lastFiredAt < rule.cooldownMs) {
        dispatched.push(
          Promise.resolve(
            recordSuppressed(
              rule,
              sourceEventHash,
              'COOLDOWN_ACTIVE',
              `Reflex "${rule.reflexId}" is within ${rule.cooldownMs}ms cooldown window.`,
              incomingDepth,
            ),
          ),
        );
        continue;
      }

      // Reserve idempotency & cooldown BEFORE async dispatch so concurrent events cannot race!
      seenEventKeys.add(idempotencyKey);
      lastFiredAtByReflex.set(rule.reflexId, eventNowMs);

      const p = executeRuleForEvent(rule, event, match.entities, sourceEventHash, nextDepth, eventNowMs);
      pendingPromises.add(p);
      p.finally(() => {
        pendingPromises.delete(p);
      });
      dispatched.push(p);
    }

    return Promise.all(dispatched);
  }

  function start() {
    if (unsubscribeFn || !effectiveState || typeof effectiveState.subscribe !== 'function') {
      return Boolean(unsubscribeFn);
    }
    unsubscribeFn = effectiveState.subscribe({}, (event) => {
      void handleStateEvent(event);
    });
    return true;
  }

  function stop() {
    if (typeof unsubscribeFn === 'function') {
      unsubscribeFn();
      unsubscribeFn = null;
      return true;
    }
    return false;
  }

  function registerRule(rawRule) {
    const rule = rawRule?.schema === REFLEX_RULE_SCHEMA ? rawRule : defineReflexRule(rawRule);
    rulesById.set(rule.reflexId, rule);
    return rule;
  }

  function setRuleEnabled(reflexId, enabled) {
    const existing = rulesById.get(String(reflexId));
    if (!existing) return null;
    const updated = Object.freeze({ ...existing, enabled: Boolean(enabled) });
    rulesById.set(updated.reflexId, updated);
    return updated;
  }

  async function waitForIdle() {
    while (pendingPromises.size > 0) {
      await Promise.allSettled([...pendingPromises]);
    }
  }

  async function approveQueuedReflex(approvalId, { approvalGrant = null, actor = 'owner' } = {}) {
    const queued = approvalQueue.get(approvalId);
    if (!queued) {
      return { ok: false, code: 'UNKNOWN_APPROVAL_ID', reason: `Unknown reflex approval "${approvalId}".` };
    }
    if (queued.status !== 'REFLEX_APPROVAL_QUEUED') {
      return {
        ok: false,
        code: 'APPROVAL_ALREADY_CONSUMED',
        reason: `Reflex approval "${approvalId}" has already been resolved (${queued.status}).`,
      };
    }
    if (!approvalGrant) {
      return {
        ok: false,
        code: 'MISSING_APPROVAL_GRANT',
        reason: 'Executing a queued approval_gated reflex requires a signed Ed25519 approvalGrant.',
      };
    }

    if (sdkRuntime && typeof sdkRuntime.execute === 'function') {
      const execRes = await sdkRuntime.execute({
        capabilityId: queued.targetCapabilityOrSkillId,
        inputs: queued.inputs,
        authority: { scope: 'propose_only', actor, approvalGrant },
        fallbackModel: false,
        actor,
      });
      if (execRes.ok) {
        const updated = {
          ...queued,
          status: 'REFLEX_APPROVED_AND_EXECUTED',
          approvedBy: actor,
          executedAt: new Date(nowFn()).toISOString(),
        };
        approvalQueue.set(approvalId, updated);
        const histIdx = executionHistory.findIndex((item) => item.approvalId === approvalId);
        if (histIdx !== -1) {
          executionHistory[histIdx] = {
            ...executionHistory[histIdx],
            status: 'REFLEX_APPROVED_AND_EXECUTED',
            code: 'REFLEX_APPROVED_AND_EXECUTED',
            approvedBy: actor,
            executedAt: updated.executedAt,
          };
        }
        if (effectiveState && typeof effectiveState.applyTransition === 'function') {
          effectiveState.applyTransition({
            transitionType: 'REFLEX_APPROVAL_EXECUTED',
            actor,
            authorityScope: 'approval_gated',
            assuranceTier: 'CONTRACT_VERIFIED',
            targets: [['reflex_approval', approvalId]],
            mutateFn: (_draft, sctx) => {
              sctx.setState('reflex_approval', approvalId, updated);
            },
            metadata: { reflexId: queued.reflexId, approvalId, grantId: approvalGrant.grantId || null },
          });
        }
      }
      return execRes;
    }

    if (effectiveAuthority && typeof effectiveAuthority.verifyAndConsumeGrant === 'function') {
      const grantCheck = effectiveAuthority.verifyAndConsumeGrant(approvalGrant, {
        capabilityId: queued.targetCapabilityOrSkillId,
        requiredScope: queued.requiredScope,
        consume: true,
      });
      if (!grantCheck.valid) {
        return { ok: false, code: grantCheck.code, reason: grantCheck.reason };
      }
    }

    return { ok: false, code: 'NO_SDK_RUNTIME', reason: 'sdkRuntime required to execute approved reflex.' };
  }

  if (includeBuiltinReflexes) {
    for (const r of BUILTIN_WORKSPACE_REFLEXES) {
      registerRule(r);
    }
  }
  for (const r of rules) {
    registerRule(r);
  }
  if (autoSubscribe) {
    start();
  }

  return {
    schema: REFLEX_RULE_SCHEMA,
    registerRule,
    getRule: (reflexId) => rulesById.get(String(reflexId)) || null,
    listRules: () => [...rulesById.values()],
    enableReflex: (reflexId) => setRuleEnabled(reflexId, true),
    disableReflex: (reflexId) => setRuleEnabled(reflexId, false),
    toggleReflex: (reflexId) => {
      const cur = rulesById.get(String(reflexId));
      return cur ? setRuleEnabled(reflexId, !cur.enabled) : null;
    },
    start,
    stop,
    isSubscribed: () => Boolean(unsubscribeFn),
    handleStateEvent,
    waitForIdle,
    listExecutions: () => [...executionHistory],
    listSuppressed: () => [...suppressedHistory],
    listPendingApprovals: () =>
      [...approvalQueue.values()].filter((item) => item.status === 'REFLEX_APPROVAL_QUEUED'),
    listApprovals: () => [...approvalQueue.values()],
    approveQueuedReflex,
  };
}
