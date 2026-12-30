/**
 * Universal State & Event Engine (`@islx/state-runtime`).
 *
 * General-purpose state infrastructure providing:
 *   1. Persistent entity identities with contract invariants (`defineEntityContract`, `upsertEntity`, `getEntity`, `listEntities`)
 *   2. Contract-gated incremental transitions (`applyTransition`) with exact structural diffs & atomic rollback
 *   3. Acyclic entity dependency DAG with topological downstream invalidation (`registerDependency`)
 *   4. Content-addressed snapshots, O(1) disk append/reload, point-in-time `rollback`, `subscribe`, `replay`, and `verifyLedger`
 */

import {
  GENESIS_HASH,
  canonicalJson,
  cloneJsonValue,
  deepEqual,
  normalizeKeyPair,
  sha256Hex,
  signEventReceipt,
} from './crypto.mjs';
import { applyStructuralDiff, computeStructuralDiff } from './diff.mjs';
import { EntityDependencyGraph, parseEntityRef } from './dependency-graph.mjs';
import {
  DiskStateLedger,
  SNAPSHOT_SCHEMA,
  computeEventHash,
  computeSnapshotHash,
  verifyEventRecord,
} from './ledger.mjs';

export const ASSURANCE_TIERS = Object.freeze([
  'UNVERIFIED',
  'OBSERVED',
  'CONTRACT_VERIFIED',
  'WITNESS_VERIFIED',
  'SMT_PROVED',
]);

function cloneEntityRecord(record) {
  if (!record) return null;
  return {
    entityType: record.entityType,
    entityId: record.entityId,
    version: record.version,
    state: cloneJsonValue(record.state),
    stateHash: record.stateHash,
    updatedAtSeq: record.updatedAtSeq,
    dirty: Boolean(record.dirty),
    assuranceTier: record.assuranceTier,
  };
}

function makeEntityCollectionView(entriesMap) {
  const view = {};
  for (const [key, val] of entriesMap.entries()) {
    view[key] = val ? cloneEntityRecord(val) : null;
  }
  Object.defineProperties(view, {
    get: {
      enumerable: false,
      value(entityTypeOrKey, entityId) {
        const key = entityId !== undefined ? `${entityTypeOrKey}:${entityId}` : entityTypeOrKey;
        return Object.hasOwn(view, key) ? view[key] : null;
      },
    },
    has: {
      enumerable: false,
      value(entityTypeOrKey, entityId) {
        const key = entityId !== undefined ? `${entityTypeOrKey}:${entityId}` : entityTypeOrKey;
        return Object.hasOwn(view, key) && view[key] !== null;
      },
    },
    byType: {
      enumerable: false,
      value(entityType) {
        return Object.values(view).filter((item) => item && item.entityType === entityType);
      },
    },
    list: {
      enumerable: false,
      value() {
        return Object.values(view).filter(Boolean);
      },
    },
  });
  return view;
}

function normalizeCheckList(checks) {
  if (!checks) return [];
  if (typeof checks === 'function') return [{ name: checks.name || 'anonymous_check', check: checks }];
  if (Array.isArray(checks)) {
    return checks.map((item, idx) => {
      if (typeof item === 'function') {
        return { name: item.name || `check_${idx}`, check: item };
      }
      if (item && typeof item.check === 'function') {
        return { name: item.name || `check_${idx}`, check: item.check };
      }
      if (item && typeof item.predicate === 'function') {
        return { name: item.name || item.message || `check_${idx}`, check: item.predicate };
      }
      throw new TypeError(`INVALID_CONTRACT_CHECK: Check at index ${idx} must be a function or { name, check }`);
    });
  }
  throw new TypeError('INVALID_CONTRACT_CHECK: Checks must be a function or array of functions');
}

function evaluateCheckList(checks, ...args) {
  for (const entry of checks) {
    try {
      const outcome = entry.check(...args);
      if (outcome === false) {
        return { ok: false, failedCheck: entry.name, reason: `Check "${entry.name}" returned false` };
      }
      if (outcome && typeof outcome === 'object' && outcome.ok === false) {
        return {
          ok: false,
          failedCheck: entry.name,
          reason: outcome.reason || `Check "${entry.name}" failed`,
        };
      }
    } catch (err) {
      return { ok: false, failedCheck: entry.name, reason: err.message || String(err) };
    }
  }
  return { ok: true, failedCheck: null, reason: null };
}

function isEntityWrapper(value, entityType, entityId) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.hasOwn(value, 'state') &&
    value.entityType === entityType &&
    value.entityId === entityId &&
    Object.hasOwn(value, 'version')
  );
}

export class UniversalStateRuntime {
  #stateDir;
  #snapshotEvery;
  #keyPair;
  #ledger;
  // Only advance this cursor for events this instance has replayed or written.
  #ledgerBytes = 0;
  #entities = new Map();
  #contracts = new Map();
  #dependencies = new EntityDependencyGraph();
  #events = [];
  #memorySnapshots = [];
  #seq = 0;
  #lastEventHash = GENESIS_HASH;
  #subscribers = new Map();
  #nextSubscriberId = 1;
  #headerCache = { bytes: 0, headers: [] };
  #verifyCache = null;
  #reloadInfo = {
    loadedFromSnapshotSeq: null,
    skippedBytes: 0,
    tailBytesRead: 0,
    tailEventsReplayed: 0,
  };

  constructor({ stateDir = null, snapshotEvery = 25, signingKeyPair = null } = {}) {
    if (snapshotEvery !== null && snapshotEvery !== undefined) {
      if (typeof snapshotEvery !== 'number' || snapshotEvery < 0 || (!Number.isInteger(snapshotEvery) && snapshotEvery !== Infinity)) {
        throw new TypeError('INVALID_SNAPSHOT_EVERY: snapshotEvery must be a non-negative integer or 0/Infinity');
      }
    }
    this.#stateDir = stateDir || null;
    this.#snapshotEvery = snapshotEvery ?? 25;
    this.#keyPair = normalizeKeyPair(signingKeyPair);
    this.#ledger = this.#stateDir ? new DiskStateLedger(this.#stateDir) : null;

    if (this.#ledger) {
      this.#hydrateFromDisk();
    }
  }

  get stateDir() {
    return this.#stateDir;
  }

  get snapshotEvery() {
    return this.#snapshotEvery;
  }

  get seq() {
    return this.#seq;
  }

  get lastEventHash() {
    return this.#lastEventHash;
  }

  get publicKeyPem() {
    return this.#keyPair?.publicKeyPem ?? null;
  }

  get reloadInfo() {
    return { ...this.#reloadInfo };
  }

  getRootStateHash() {
    const keys = [...this.#entities.keys()].sort();
    const entities = keys.map((k) => {
      const e = this.#entities.get(k);
      return {
        entityType: e.entityType,
        entityId: e.entityId,
        version: e.version,
        stateHash: e.stateHash,
        updatedAtSeq: e.updatedAtSeq,
        dirty: Boolean(e.dirty),
        assuranceTier: e.assuranceTier,
      };
    });
    const dependencies = this.#dependencies.listEdges();
    return sha256Hex(canonicalJson({ entities, dependencies }));
  }

  #hydrateFromDisk() {
    const latest = this.#ledger.loadLatestSnapshot();
    let startOffset = 0;
    let loadedSnapshotSeq = null;

    if (latest) {
      const { snapshot, pointer } = latest;
      this.#loadSnapshotObject(snapshot);
      startOffset = pointer.eventsFileByteOffset ?? snapshot.eventsFileByteOffset ?? 0;
      loadedSnapshotSeq = snapshot.seq;
    }

    const tail = this.#ledger.readEventsFromOffset(startOffset);
    this.#ledgerBytes = tail.totalBytes;
    let expectedSeq = this.#seq + 1;
    let expectedPrevHash = this.#lastEventHash;

    for (const event of tail.events) {
      const check = verifyEventRecord(event, expectedSeq, expectedPrevHash, {
        publicKeyPem: this.#keyPair?.publicKeyPem ?? null,
        requireSignatures: Boolean(this.#keyPair?.publicKeyPem),
      });
      if (!check.valid) {
        const err = new Error(`RELOAD_VERIFICATION_FAILED (${check.errorCode}): ${check.reason}`);
        err.code = check.errorCode;
        throw err;
      }
      this.#applyStoredEvent(event);
      expectedSeq += 1;
      expectedPrevHash = event.eventHash;
    }

    this.#reloadInfo = {
      loadedFromSnapshotSeq: loadedSnapshotSeq,
      skippedBytes: tail.skippedBytes,
      tailBytesRead: tail.tailBytesRead,
      tailEventsReplayed: tail.events.length,
    };
  }

  #loadSnapshotObject(snapshot) {
    this.#entities.clear();
    for (const entity of snapshot.entities || []) {
      const key = `${entity.entityType}:${entity.entityId}`;
      this.#entities.set(key, cloneEntityRecord(entity));
    }
    this.#dependencies.loadEdges(snapshot.dependencies || []);
    this.#seq = snapshot.seq;
    this.#lastEventHash = snapshot.lastEventHash;
  }

  #applyStoredEvent(event) {
    if (event.transitionType === 'DEPENDENCY_REGISTERED') {
      const dep = event.metadata?.dependency;
      if (dep) {
        this.#dependencies.registerDependency({
          fromEntity: dep.fromEntity,
          toEntity: dep.toEntity,
        });
      }
    } else if (event.transitionType === 'STATE_ROLLBACK') {
      for (const [key, delta] of Object.entries(event.deltas || {})) {
        if (delta.action === 'remove') {
          this.#entities.delete(key);
        } else if (delta.action === 'restore') {
          this.#entities.set(key, cloneEntityRecord(delta.restoredEntity));
        }
      }
      if (Array.isArray(event.metadata?.restoredDependencies)) {
        this.#dependencies.loadEdges(event.metadata.restoredDependencies);
      }
    } else {
      for (const [key, delta] of Object.entries(event.deltas || {})) {
        if (delta.action === 'delete') {
          this.#entities.delete(key);
          continue;
        }
        const prevEntity = this.#entities.get(key) ?? null;
        const nextState = applyStructuralDiff(prevEntity ? prevEntity.state : undefined, delta.ops);
        const recomputedStateHash = sha256Hex(canonicalJson(nextState));
        if (recomputedStateHash !== delta.nextStateHash) {
          throw new Error(
            `REPLAY_DELTA_HASH_MISMATCH: Entity ${key} at seq ${event.seq} expected ${delta.nextStateHash}, got ${recomputedStateHash}`,
          );
        }
        this.#entities.set(key, {
          entityType: delta.entityType,
          entityId: delta.entityId,
          version: delta.toVersion,
          state: nextState,
          stateHash: delta.nextStateHash,
          updatedAtSeq: delta.nextUpdatedAtSeq ?? event.seq,
          dirty: Boolean(delta.nextDirty),
          assuranceTier: delta.nextAssuranceTier,
        });
      }

      for (const dep of event.invalidatedDependents || []) {
        const entity = this.#entities.get(dep.key);
        if (entity) {
          entity.dirty = true;
        }
      }
    }

    this.#seq = event.seq;
    this.#lastEventHash = event.eventHash;

    if (event.rootStateHash) {
      const liveRoot = this.getRootStateHash();
      if (liveRoot !== event.rootStateHash) {
        throw new Error(
          `REPLAY_ROOT_HASH_MISMATCH: At seq ${event.seq}, expected ${event.rootStateHash}, got ${liveRoot}`,
        );
      }
    }
  }

  #commitEvent({
    transitionType,
    actor = 'system',
    authorityScope = 'workspace_write',
    assuranceTier = 'CONTRACT_VERIFIED',
    changedEntities = [],
    deltas = {},
    invalidatedDependents = [],
    metadata = {},
    timestamp = new Date().toISOString(),
  }) {
    const nextSeq = this.#seq + 1;
    const prevEventHash = this.#lastEventHash;
    const rootStateHash = this.getRootStateHash();

    const eventCore = {
      seq: nextSeq,
      prevEventHash,
      timestamp,
      transitionType,
      actor,
      authorityScope,
      assuranceTier,
      changedEntities,
      deltas,
      invalidatedDependents,
      rootStateHash,
      metadata: cloneJsonValue(metadata) ?? {},
    };

    const eventHash = computeEventHash(eventCore);
    const receiptSignature = this.#keyPair ? signEventReceipt({ ...eventCore, eventHash }, this.#keyPair) : null;
    const event = {
      ...eventCore,
      eventHash,
      receiptSignature,
    };

    if (this.#ledger) {
      const cache = this.#verifyCache;
      const preStamp = cache?.result.valid ? this.#ledger.getEventsFileStamp() : null;
      this.#ledgerBytes += this.#ledger.appendEvent(event, this.#ledgerBytes);
      if (cache && preStamp && preStamp === cache.stamp) {
        const check = verifyEventRecord(event, cache.result.lastSeq + 1, cache.result.lastEventHash, {
          publicKeyPem: cache.verifyKey,
          requireSignatures: cache.requireSignatures,
        });
        if (check.valid) {
          const postStamp = this.#ledger.getEventsFileStamp();
          this.#verifyCache = {
            ...cache,
            stamp: postStamp,
            key: `${postStamp}|${cache.optsKey}`,
            result: {
              ...cache.result,
              eventCount: cache.result.eventCount + 1,
              lastSeq: event.seq,
              lastEventHash: event.eventHash,
              signaturesVerified: cache.result.signaturesVerified + (event.receiptSignature && cache.verifyKey ? 1 : 0),
            },
          };
        } else {
          this.#verifyCache = null;
        }
      } else {
        this.#verifyCache = null;
      }
    } else {
      this.#events.push(cloneJsonValue(event));
    }

    this.#seq = nextSeq;
    this.#lastEventHash = eventHash;

    let autoSnapshot = null;
    if (this.#snapshotEvery > 0 && Number.isFinite(this.#snapshotEvery) && nextSeq % this.#snapshotEvery === 0) {
      autoSnapshot = this.snapshot();
    }

    this.#notifySubscribers(event);

    return { event, autoSnapshot };
  }

  #notifySubscribers(event) {
    if (this.#subscribers.size === 0) return;
    for (const { filter, callback } of this.#subscribers.values()) {
      if (this.#matchesFilter(event, filter)) {
        callback(cloneJsonValue(event));
      }
    }
  }

  #matchesFilter(event, filter) {
    if (!filter) return true;
    if (filter.transitionType) {
      if (Array.isArray(filter.transitionType)) {
        if (!filter.transitionType.includes(event.transitionType)) return false;
      } else if (event.transitionType !== filter.transitionType) {
        return false;
      }
    }
    const hasEntityType = typeof filter.entityType === 'string' && filter.entityType.length > 0;
    const hasEntityId = typeof filter.entityId === 'string' && filter.entityId.length > 0;
    if (!hasEntityType && !hasEntityId) return true;

    const candidates = filter.includeInvalidated
      ? [...(event.changedEntities || []), ...(event.invalidatedDependents || [])]
      : event.changedEntities || [];

    return candidates.some((item) => {
      if (hasEntityType && item.entityType !== filter.entityType) return false;
      if (hasEntityId && item.entityId !== filter.entityId) return false;
      return true;
    });
  }

  #validateEntityWithContract(entity) {
    const contract = this.#contracts.get(entity.entityType);
    if (!contract) return { ok: true, failedCheck: null, reason: null };

    if (contract.validateFn) {
      try {
        const res = contract.validateFn(cloneJsonValue(entity.state), cloneEntityRecord(entity));
        if (res === false) {
          return {
            ok: false,
            failedCheck: 'validateFn',
            reason: `Entity contract validateFn returned false for ${entity.entityType}:${entity.entityId}`,
          };
        }
        if (res && typeof res === 'object' && res.ok === false) {
          return {
            ok: false,
            failedCheck: 'validateFn',
            reason: res.reason || `Entity contract validateFn failed for ${entity.entityType}:${entity.entityId}`,
          };
        }
      } catch (err) {
        return { ok: false, failedCheck: 'validateFn', reason: err.message || String(err) };
      }
    }

    return evaluateCheckList(
      contract.invariants,
      cloneJsonValue(entity.state),
      cloneEntityRecord(entity),
    );
  }

  /**
   * Define or update invariants and validator function for an `entityType`.
   */
  defineEntityContract({ entityType, invariants = [], validateFn = null }) {
    if (typeof entityType !== 'string' || !entityType.trim()) {
      throw new TypeError('INVALID_ENTITY_TYPE: entityType must be a non-empty string');
    }
    if (validateFn !== null && typeof validateFn !== 'function') {
      throw new TypeError('INVALID_VALIDATE_FN: validateFn must be a function or null');
    }
    const normalizedInvariants = normalizeCheckList(invariants);
    const contract = {
      entityType: entityType.trim(),
      invariants: normalizedInvariants,
      validateFn,
    };
    this.#contracts.set(contract.entityType, contract);
    return {
      entityType: contract.entityType,
      invariantCount: normalizedInvariants.length,
      hasValidateFn: Boolean(validateFn),
    };
  }

  /**
   * Upsert a persistent entity identity through contract validation & hash-chained ledgering.
   */
  upsertEntity({
    entityType,
    entityId,
    state,
    actor = 'system',
    authorityScope = 'workspace_write',
    assuranceTier = 'CONTRACT_VERIFIED',
    metadata = {},
  }) {
    const ref = parseEntityRef([entityType, entityId], 'entity');
    if (state === undefined) {
      throw new TypeError('INVALID_ENTITY_STATE: state must not be undefined');
    }
    const normalizedState = cloneJsonValue(state);
    const existing = this.#entities.get(ref.key) ?? null;

    if (
      existing &&
      !existing.dirty &&
      existing.assuranceTier === assuranceTier &&
      deepEqual(existing.state, normalizedState)
    ) {
      return {
        ok: true,
        changed: false,
        entity: cloneEntityRecord(existing),
        seq: this.#seq,
        invalidatedDependents: [],
      };
    }

    const res = this.applyTransition({
      transitionType: existing && deepEqual(existing.state, normalizedState) ? 'ENTITY_REFRESH' : 'ENTITY_UPSERT',
      actor,
      authorityScope,
      assuranceTier,
      targets: [[ref.entityType, ref.entityId]],
      mutateFn: (_draft, ctx) => {
        ctx.setState(ref.entityType, ref.entityId, normalizedState);
      },
      metadata,
    });

    if (!res.ok) return res;

    return {
      ok: true,
      changed: true,
      entity: this.getEntity(ref.entityType, ref.entityId),
      seq: res.seq,
      prevEventHash: res.prevEventHash,
      eventHash: res.eventHash,
      receiptSignature: res.receiptSignature,
      changedEntities: res.changedEntities,
      deltas: res.deltas,
      invalidatedDependents: res.invalidatedDependents,
      rootStateHash: res.rootStateHash,
    };
  }

  /**
   * Read an entity by `(entityType, entityId)`. Returns a safe clone or `null`.
   */
  getEntity(entityType, entityId) {
    const ref = parseEntityRef([entityType, entityId], 'entity');
    const entity = this.#entities.get(ref.key);
    return entity ? cloneEntityRecord(entity) : null;
  }

  /**
   * List persisted entities, optionally filtered by `entityType` and/or `dirtyOnly`.
   */
  listEntities({ entityType = null, dirtyOnly = false, includeState = true } = {}) {
    const keys = [...this.#entities.keys()].sort();
    const out = [];
    for (const key of keys) {
      const entity = this.#entities.get(key);
      if (entityType && entity.entityType !== entityType) continue;
      if (dirtyOnly && !entity.dirty) continue;
      if (includeState) {
        out.push(cloneEntityRecord(entity));
      } else {
        const { state: _state, ...meta } = entity;
        out.push({ ...meta, dirty: Boolean(meta.dirty) });
      }
    }
    return out;
  }

  /**
   * Register a directed dependency `fromEntity -> toEntity`, rejecting cycles immediately.
   */
  registerDependency({ fromEntity, toEntity }) {
    this.#ledger?.assertCurrentSize(this.#ledgerBytes);
    const res = this.#dependencies.registerDependency({ fromEntity, toEntity });
    if (res.added) {
      this.#commitEvent({
        transitionType: 'DEPENDENCY_REGISTERED',
        actor: 'system',
        authorityScope: 'workspace_write',
        assuranceTier: 'CONTRACT_VERIFIED',
        metadata: {
          dependency: {
            fromEntity: res.fromEntity,
            toEntity: res.toEntity,
          },
        },
      });
    }
    return res;
  }

  /**
   * Execute a contract-gated incremental state transition with exact structural diffs
   * and atomic in-memory rollback on precondition, postcondition, or invariant failure.
   */
  applyTransition({
    transitionType,
    actor = 'system',
    authorityScope = 'workspace_write',
    contract = null,
    assuranceTier = 'CONTRACT_VERIFIED',
    targets = [],
    mutateFn,
    metadata = {},
  }) {
    if (typeof transitionType !== 'string' || !transitionType.trim()) {
      throw new TypeError('INVALID_TRANSITION_TYPE: transitionType must be a non-empty string');
    }
    if (typeof mutateFn !== 'function') {
      throw new TypeError('INVALID_MUTATE_FN: mutateFn must be a function');
    }

    const normalizedTargets = [];
    const targetMap = new Map();
    let rawTargets;
    if (targets === null || targets === undefined) {
      rawTargets = [];
    } else if (
      Array.isArray(targets) &&
      targets.length === 2 &&
      typeof targets[0] === 'string' &&
      typeof targets[1] === 'string'
    ) {
      rawTargets = [targets];
    } else if (Array.isArray(targets)) {
      rawTargets = targets;
    } else {
      rawTargets = [targets];
    }
    for (const t of rawTargets) {
      const ref = parseEntityRef(t, 'target');
      if (!targetMap.has(ref.key)) {
        targetMap.set(ref.key, ref);
        normalizedTargets.push(ref);
      }
    }

    const currentMap = new Map();
    for (const ref of normalizedTargets) {
      currentMap.set(ref.key, this.#entities.get(ref.key) ?? null);
    }
    const currentEntities = makeEntityCollectionView(currentMap);

    // 1. Evaluate contract preconditions before any mutation
    if (contract?.preconditions) {
      const preChecks = normalizeCheckList(contract.preconditions);
      const preResult = evaluateCheckList(preChecks, currentEntities);
      if (!preResult.ok) {
        return {
          ok: false,
          errorCode: 'PRECONDITION_FAILED',
          failedCheck: preResult.failedCheck,
          reason: preResult.reason,
          rolledBack: true,
        };
      }
    }

    // 2. Prepare isolated draft and run mutateFn
    const draftMap = new Map();
    for (const ref of normalizedTargets) {
      draftMap.set(ref.key, this.#entities.get(ref.key) ?? null);
    }
    const draftEntities = makeEntityCollectionView(draftMap);
    const touchedRefs = new Map(targetMap);
    const deletedKeys = new Set();

    const ctx = {
      targets: normalizedTargets.map((r) => [r.entityType, r.entityId]),
      get: (entityType, entityId) => {
        const ref = parseEntityRef([entityType, entityId], 'entity');
        if (Object.hasOwn(draftEntities, ref.key)) return draftEntities[ref.key];
        const existing = this.#entities.get(ref.key);
        return existing ? cloneEntityRecord(existing) : null;
      },
      setState: (entityType, entityId, newState) => {
        const ref = parseEntityRef([entityType, entityId], 'entity');
        touchedRefs.set(ref.key, ref);
        deletedKeys.delete(ref.key);
        const existing = draftEntities[ref.key] ?? this.#entities.get(ref.key) ?? null;
        draftEntities[ref.key] = {
          entityType: ref.entityType,
          entityId: ref.entityId,
          version: existing ? existing.version : 0,
          state: cloneJsonValue(newState),
          stateHash: existing ? existing.stateHash : null,
          updatedAtSeq: existing ? existing.updatedAtSeq : 0,
          dirty: false,
          assuranceTier,
        };
      },
      upsert: (entityType, entityId, newState) => {
        ctx.setState(entityType, entityId, newState);
      },
      deleteEntity: (entityType, entityId) => {
        const ref = parseEntityRef([entityType, entityId], 'entity');
        touchedRefs.set(ref.key, ref);
        deletedKeys.add(ref.key);
        draftEntities[ref.key] = null;
      },
    };

    let mutateOutput;
    try {
      mutateOutput = mutateFn(draftEntities, ctx);
    } catch (err) {
      return {
        ok: false,
        errorCode: 'MUTATION_ERROR',
        failedCheck: 'mutateFn',
        reason: err.message || String(err),
        rolledBack: true,
      };
    }

    if (mutateOutput && typeof mutateOutput.then === 'function') {
      return {
        ok: false,
        errorCode: 'ASYNC_MUTATE_NOT_SUPPORTED',
        failedCheck: 'mutateFn',
        reason: 'mutateFn must be synchronous for atomic state transitions',
        rolledBack: true,
      };
    }

    if (mutateOutput && typeof mutateOutput === 'object' && !Array.isArray(mutateOutput)) {
      for (const [key, val] of Object.entries(mutateOutput)) {
        const [entityType, ...rest] = key.split(':');
        const entityId = rest.join(':');
        if (!entityType || !entityId) continue;
        const ref = parseEntityRef([entityType, entityId], 'mutateOutput');
        touchedRefs.set(ref.key, ref);
        if (val === null || val === undefined) {
          deletedKeys.add(ref.key);
          draftEntities[ref.key] = null;
        } else {
          deletedKeys.delete(ref.key);
          draftEntities[ref.key] = val;
        }
      }
    }

    // 3. Compute exact structural diffs (only changed entities bump version & emit deltas!)
    const nextSeq = this.#seq + 1;
    const allKeys = new Set([...touchedRefs.keys(), ...Object.keys(draftEntities)]);
    const sortedKeys = [...allKeys].sort();

    const stagedEntities = new Map();
    const nextViewMap = new Map();
    const changedEntities = [];
    const deltas = {};

    for (const key of sortedKeys) {
      let ref = touchedRefs.get(key);
      if (!ref) {
        const idx = key.indexOf(':');
        if (idx <= 0 || idx === key.length - 1) continue;
        ref = parseEntityRef([key.slice(0, idx), key.slice(idx + 1)], 'draftKey');
      }

      const prevEntity = this.#entities.get(key) ?? null;
      const draftVal = draftEntities[key];

      if (deletedKeys.has(key) || (prevEntity !== null && draftVal === null)) {
        if (prevEntity !== null) {
          const diff = computeStructuralDiff(prevEntity.state, undefined);
          deltas[key] = {
            action: 'delete',
            entityType: ref.entityType,
            entityId: ref.entityId,
            fromVersion: prevEntity.version,
            toVersion: null,
            prevStateHash: prevEntity.stateHash,
            nextStateHash: null,
            prevUpdatedAtSeq: prevEntity.updatedAtSeq,
            nextUpdatedAtSeq: nextSeq,
            prevDirty: prevEntity.dirty,
            nextDirty: false,
            prevAssuranceTier: prevEntity.assuranceTier,
            nextAssuranceTier: assuranceTier,
            ops: diff.ops,
          };
          changedEntities.push({
            entityType: ref.entityType,
            entityId: ref.entityId,
            key,
            action: 'delete',
            fromVersion: prevEntity.version,
            toVersion: null,
            stateHash: null,
          });
          stagedEntities.set(key, null);
        }
        nextViewMap.set(key, null);
        continue;
      }

      if (draftVal === null || draftVal === undefined) {
        nextViewMap.set(key, null);
        continue;
      }

      const candidateState = isEntityWrapper(draftVal, ref.entityType, ref.entityId)
        ? draftVal.state
        : draftVal;
      const normNextState = cloneJsonValue(candidateState);
      const diff = computeStructuralDiff(prevEntity ? prevEntity.state : undefined, normNextState);
      const metadataRefreshOnly = Boolean(
        !diff.changed &&
          prevEntity &&
          transitionType === 'ENTITY_REFRESH' &&
          (prevEntity.dirty || prevEntity.assuranceTier !== assuranceTier),
      );

      if (!diff.changed && !metadataRefreshOnly) {
        // Unchanged entity: untouched version, updatedAtSeq, and no delta!
        const preserved = cloneEntityRecord(prevEntity);
        nextViewMap.set(key, preserved);
        continue;
      }

      const nextVersion = diff.changed ? (prevEntity ? prevEntity.version + 1 : 1) : prevEntity.version;
      const nextStateHash = sha256Hex(canonicalJson(normNextState));
      const nextUpdatedAtSeq = diff.changed ? nextSeq : prevEntity.updatedAtSeq;
      const nextEntity = {
        entityType: ref.entityType,
        entityId: ref.entityId,
        version: nextVersion,
        state: normNextState,
        stateHash: nextStateHash,
        updatedAtSeq: nextUpdatedAtSeq,
        dirty: false,
        assuranceTier,
      };

      stagedEntities.set(key, nextEntity);
      nextViewMap.set(key, nextEntity);

      deltas[key] = {
        action: prevEntity ? (diff.changed ? 'update' : 'refresh') : 'create',
        entityType: ref.entityType,
        entityId: ref.entityId,
        fromVersion: prevEntity ? prevEntity.version : 0,
        toVersion: nextVersion,
        prevStateHash: prevEntity ? prevEntity.stateHash : null,
        nextStateHash,
        prevUpdatedAtSeq: prevEntity ? prevEntity.updatedAtSeq : 0,
        nextUpdatedAtSeq,
        prevDirty: prevEntity ? prevEntity.dirty : false,
        nextDirty: false,
        prevAssuranceTier: prevEntity ? prevEntity.assuranceTier : null,
        nextAssuranceTier: assuranceTier,
        ops: diff.ops,
      };

      changedEntities.push({
        entityType: ref.entityType,
        entityId: ref.entityId,
        key,
        action: deltas[key].action,
        fromVersion: deltas[key].fromVersion,
        toVersion: nextVersion,
        stateHash: nextStateHash,
      });
    }

    const nextEntities = makeEntityCollectionView(nextViewMap);

    // 4. Evaluate contract postconditions (before committing!)
    if (contract?.postconditions) {
      const postChecks = normalizeCheckList(contract.postconditions);
      const postResult = evaluateCheckList(postChecks, nextEntities, {
        currentEntities,
        changedEntities: cloneJsonValue(changedEntities),
        deltas: cloneJsonValue(deltas),
      });
      if (!postResult.ok) {
        return {
          ok: false,
          errorCode: 'POSTCONDITION_FAILED',
          failedCheck: postResult.failedCheck,
          reason: postResult.reason,
          rolledBack: true,
        };
      }
    }

    // 5. Evaluate entity contract invariants on all staged/non-null entities
    for (const entity of stagedEntities.values()) {
      if (!entity) continue;
      const check = this.#validateEntityWithContract(entity);
      if (!check.ok) {
        return {
          ok: false,
          errorCode: 'INVARIANT_VIOLATED',
          entityType: entity.entityType,
          entityId: entity.entityId,
          failedCheck: check.failedCheck,
          reason: check.reason,
          rolledBack: true,
        };
      }
    }

    // 6. Compute transitive downstream dependents in topological order
    const changedKeys = changedEntities.map((c) => c.key);
    const changedKeySet = new Set(changedKeys);
    const rawDependents =
      changedKeys.length > 0
        ? this.#dependencies.getTopologicalDependents(changedKeys, changedKeySet)
        : [];
    const invalidatedDependents = rawDependents.filter((dep) => {
      if (stagedEntities.has(dep.key)) return stagedEntities.get(dep.key) !== null;
      return this.#entities.has(dep.key);
    });

    // 7. Commit atomically to memory, mark invalidated dependents dirty, and append O(1) ledger event
    this.#ledger?.assertCurrentSize(this.#ledgerBytes);
    for (const [key, nextEntity] of stagedEntities.entries()) {
      if (nextEntity === null) {
        this.#entities.delete(key);
      } else {
        this.#entities.set(key, nextEntity);
      }
    }

    for (const dep of invalidatedDependents) {
      const target = this.#entities.get(dep.key);
      if (target) {
        target.dirty = true;
      }
    }

    const { event, autoSnapshot } = this.#commitEvent({
      transitionType: transitionType.trim(),
      actor,
      authorityScope,
      assuranceTier,
      changedEntities,
      deltas,
      invalidatedDependents,
      metadata,
    });

    return {
      ok: true,
      ...event,
      autoSnapshot,
      entities: makeEntityCollectionView(
        new Map([...nextViewMap.entries()].map(([k]) => [k, this.#entities.get(k) ?? null])),
      ),
    };
  }

  /**
   * Create a content-addressed point-in-time snapshot (persisted atomically if `stateDir` is configured).
   */
  snapshot() {
    this.#ledger?.assertCurrentSize(this.#ledgerBytes);
    const keys = [...this.#entities.keys()].sort();
    const entities = keys.map((k) => cloneEntityRecord(this.#entities.get(k)));
    const dependencies = this.#dependencies.listEdges();
    const rootStateHash = this.getRootStateHash();
    const eventsFileByteOffset = this.#ledgerBytes;

    const core = {
      schema: SNAPSHOT_SCHEMA,
      seq: this.#seq,
      lastEventHash: this.#lastEventHash,
      rootStateHash,
      entities,
      dependencies,
    };
    const snapshotHash = computeSnapshotHash(core);
    const createdAt = new Date().toISOString();

    const snapshotRecord = {
      ...core,
      snapshotHash,
      eventsFileByteOffset,
      createdAt,
    };

    let diskInfo = null;
    if (this.#ledger) {
      diskInfo = this.#ledger.writeSnapshot(snapshotRecord);
    } else {
      this.#memorySnapshots.push(cloneJsonValue(snapshotRecord));
    }

    return {
      schema: SNAPSHOT_SCHEMA,
      snapshotHash,
      seq: this.#seq,
      lastEventHash: this.#lastEventHash,
      rootStateHash,
      entityCount: entities.length,
      eventsFileByteOffset,
      path: diskInfo?.snapshotPath ?? null,
      createdAt,
    };
  }

  #readAllEventsUpTo(toSeq = Infinity) {
    if (this.#ledger) {
      return this.#ledger.readEventsFromOffset(0, { maxSeq: toSeq }).events;
    }
    return this.#events.filter((e) => e.seq <= toSeq).map((e) => cloneJsonValue(e));
  }

  #findNearestSnapshot(targetSeq) {
    if (this.#ledger) {
      return this.#ledger.findNearestSnapshot(targetSeq);
    }
    let best = null;
    for (const snap of this.#memorySnapshots) {
      if (snap.seq <= targetSeq && (!best || snap.seq > best.seq)) {
        best = snap;
      }
    }
    return best ? cloneJsonValue(best) : null;
  }

  #reconstructIsolatedAtSeq(targetSeq, { startFromSeq = 1 } = {}) {
    const isolated = new UniversalStateRuntime({
      stateDir: null,
      snapshotEvery: 0,
      signingKeyPair: this.#keyPair ? { publicKeyPem: this.#keyPair.publicKeyPem, keyId: this.#keyPair.keyId } : null,
    });

    if (targetSeq === 0) {
      return { isolated, snapshotUsedSeq: null, eventsReplayed: 0 };
    }

    let snapshotUsedSeq = null;
    let replayStartSeq = 1;
    let startByteOffset = 0;

    if (startFromSeq > 1 || targetSeq > 0) {
      const useSnapshotThreshold = startFromSeq > 1 ? startFromSeq - 1 : targetSeq;
      const snap = startFromSeq === 1 ? null : this.#findNearestSnapshot(useSnapshotThreshold);
      if (snap && snap.seq <= targetSeq) {
        isolated.#loadSnapshotObject(snap);
        snapshotUsedSeq = snap.seq;
        replayStartSeq = snap.seq + 1;
        startByteOffset = snap.eventsFileByteOffset ?? 0;
      }
    }

    let events;
    if (this.#ledger) {
      events = this.#ledger.readEventsFromOffset(startByteOffset, { maxSeq: targetSeq }).events;
    } else {
      events = this.#events
        .filter((e) => e.seq >= replayStartSeq && e.seq <= targetSeq)
        .map((e) => cloneJsonValue(e));
    }

    let eventsReplayed = 0;
    let expectedSeq = isolated.seq + 1;
    let expectedPrevHash = isolated.lastEventHash;

    for (const event of events) {
      if (event.seq < replayStartSeq) continue;
      if (event.seq > targetSeq) break;
      const check = verifyEventRecord(event, expectedSeq, expectedPrevHash, {
        publicKeyPem: this.#keyPair?.publicKeyPem ?? null,
        requireSignatures: Boolean(this.#keyPair?.publicKeyPem),
      });
      if (!check.valid) {
        const err = new Error(`REPLAY_VERIFICATION_FAILED (${check.errorCode}): ${check.reason}`);
        err.code = check.errorCode;
        throw err;
      }
      isolated.#applyStoredEvent(event);
      expectedSeq += 1;
      expectedPrevHash = event.eventHash;
      eventsReplayed += 1;
    }

    return { isolated, snapshotUsedSeq, eventsReplayed };
  }

  /**
   * Atomically restore entity states, versions, and hashes as of `targetSeq`
   * using nearest prior snapshot + forward replay, and append a tamper-evident rollback marker.
   */
  rollback(targetSeq, { actor = 'system', authorityScope = 'workspace_write', metadata = {} } = {}) {
    if (!Number.isInteger(targetSeq) || targetSeq < 0 || targetSeq > this.#seq) {
      return {
        ok: false,
        errorCode: 'INVALID_TARGET_SEQ',
        reason: `targetSeq must be an integer in [0, ${this.#seq}], got ${targetSeq}`,
      };
    }

    // Reconstruct target state using nearest prior snapshot <= targetSeq + forward replay
    const isolated = new UniversalStateRuntime({
      stateDir: null,
      snapshotEvery: 0,
      signingKeyPair: this.#keyPair ? { publicKeyPem: this.#keyPair.publicKeyPem, keyId: this.#keyPair.keyId } : null,
    });

    let restoredFromSnapshotSeq = null;
    let replayStartSeq = 1;
    let startByteOffset = 0;

    if (targetSeq > 0) {
      const snap = this.#findNearestSnapshot(targetSeq);
      if (snap) {
        isolated.#loadSnapshotObject(snap);
        restoredFromSnapshotSeq = snap.seq;
        replayStartSeq = snap.seq + 1;
        startByteOffset = snap.eventsFileByteOffset ?? 0;
      }
      const events = this.#ledger
        ? this.#ledger.readEventsFromOffset(startByteOffset, { maxSeq: targetSeq }).events
        : this.#events.filter((e) => e.seq >= replayStartSeq && e.seq <= targetSeq).map((e) => cloneJsonValue(e));

      let expectedSeq = isolated.seq + 1;
      let expectedPrevHash = isolated.lastEventHash;
      for (const event of events) {
        if (event.seq < replayStartSeq) continue;
        if (event.seq > targetSeq) break;
        const check = verifyEventRecord(event, expectedSeq, expectedPrevHash, {
          publicKeyPem: this.#keyPair?.publicKeyPem ?? null,
          requireSignatures: Boolean(this.#keyPair?.publicKeyPem),
        });
        if (!check.valid) {
          return {
            ok: false,
            errorCode: check.errorCode,
            reason: check.reason,
          };
        }
        isolated.#applyStoredEvent(event);
        expectedSeq += 1;
        expectedPrevHash = event.eventHash;
      }
    }

    // Compute exact rollback restoration deltas from current live state -> reconstructed targetSeq state
    const targetEntitiesMap = isolated.#entities;
    const allKeys = new Set([...this.#entities.keys(), ...targetEntitiesMap.keys()]);
    const sortedKeys = [...allKeys].sort();

    const changedEntities = [];
    const deltas = {};

    for (const key of sortedKeys) {
      const liveEntity = this.#entities.get(key) ?? null;
      const targetEntity = targetEntitiesMap.get(key) ?? null;

      if (liveEntity && !targetEntity) {
        deltas[key] = {
          action: 'remove',
          entityType: liveEntity.entityType,
          entityId: liveEntity.entityId,
          fromVersion: liveEntity.version,
          toVersion: null,
        };
        changedEntities.push({
          entityType: liveEntity.entityType,
          entityId: liveEntity.entityId,
          key,
          action: 'remove',
          fromVersion: liveEntity.version,
          toVersion: null,
          stateHash: null,
        });
      } else if (
        targetEntity &&
        (!liveEntity ||
          liveEntity.version !== targetEntity.version ||
          liveEntity.stateHash !== targetEntity.stateHash ||
          liveEntity.updatedAtSeq !== targetEntity.updatedAtSeq ||
          liveEntity.dirty !== targetEntity.dirty ||
          liveEntity.assuranceTier !== targetEntity.assuranceTier)
      ) {
        deltas[key] = {
          action: 'restore',
          entityType: targetEntity.entityType,
          entityId: targetEntity.entityId,
          fromVersion: liveEntity ? liveEntity.version : 0,
          toVersion: targetEntity.version,
          restoredEntity: cloneEntityRecord(targetEntity),
        };
        changedEntities.push({
          entityType: targetEntity.entityType,
          entityId: targetEntity.entityId,
          key,
          action: 'restore',
          fromVersion: liveEntity ? liveEntity.version : 0,
          toVersion: targetEntity.version,
          stateHash: targetEntity.stateHash,
        });
      }
    }

    // Atomically apply restored entities & dependencies
    this.#ledger?.assertCurrentSize(this.#ledgerBytes);
    this.#entities.clear();
    for (const [k, v] of targetEntitiesMap.entries()) {
      this.#entities.set(k, cloneEntityRecord(v));
    }
    const restoredDependencies = isolated.#dependencies.listEdges();
    this.#dependencies.loadEdges(restoredDependencies);

    const { event, autoSnapshot } = this.#commitEvent({
      transitionType: 'STATE_ROLLBACK',
      actor,
      authorityScope,
      assuranceTier: 'CONTRACT_VERIFIED',
      changedEntities,
      deltas,
      invalidatedDependents: [],
      metadata: {
        ...cloneJsonValue(metadata),
        rollbackTargetSeq: targetSeq,
        restoredFromSnapshotSeq,
        restoredDependencies,
      },
    });

    return {
      ok: true,
      seq: event.seq,
      targetSeq,
      restoredFromSnapshotSeq,
      prevEventHash: event.prevEventHash,
      eventHash: event.eventHash,
      receiptSignature: event.receiptSignature,
      rootStateHash: event.rootStateHash,
      changedEntities: event.changedEntities,
      autoSnapshot,
    };
  }

  /**
   * Subscribe to committed transitions filtered by `{ entityType, entityId, transitionType }`.
   * Returns an idempotent `unsubscribe()` function.
   */
  subscribe(filter, callback) {
    if (typeof filter === 'function' && callback === undefined) {
      callback = filter;
      filter = {};
    }
    if (typeof callback !== 'function') {
      throw new TypeError('INVALID_SUBSCRIBER: callback must be a function');
    }
    const id = this.#nextSubscriberId;
    this.#nextSubscriberId += 1;
    this.#subscribers.set(id, {
      filter: filter ? { ...filter } : {},
      callback,
    });
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      this.#subscribers.delete(id);
    };
  }

  /**
   * Deterministically reconstruct state in an isolated runtime instance and verify
   * `replayedRootStateHash === liveRootStateHash`.
   */
  replay({ fromSeq = 1, toSeq = Infinity } = {}) {
    if (!Number.isInteger(fromSeq) || fromSeq < 1) {
      throw new TypeError(`INVALID_FROM_SEQ: fromSeq must be an integer >= 1, got ${fromSeq}`);
    }
    const effectiveToSeq = toSeq === Infinity ? this.#seq : toSeq;
    if (!Number.isInteger(effectiveToSeq) || effectiveToSeq < 0) {
      throw new TypeError(`INVALID_TO_SEQ: toSeq must be Infinity or an integer >= 0, got ${toSeq}`);
    }

    const { isolated, snapshotUsedSeq, eventsReplayed } = this.#reconstructIsolatedAtSeq(
      effectiveToSeq,
      { startFromSeq: fromSeq },
    );

    const replayedRootStateHash = isolated.getRootStateHash();
    const liveRootStateHash = this.getRootStateHash();

    return {
      ok: true,
      fromSeq,
      toSeq: effectiveToSeq,
      snapshotUsedSeq,
      eventsReplayed,
      replayedRootStateHash,
      liveRootStateHash,
      matched: replayedRootStateHash === liveRootStateHash,
      entities: isolated.listEntities(),
    };
  }

  /**
   * Validate the entire hash chain and Ed25519 receipt signature chain across all persisted/logged events.
   * A repeat check of an unchanged events.jsonl returns the previous result: any write changes its
   * inode/size/ctime (ctime cannot be reset with utimes), which forces a full re-verify.
   */
  verifyLedger(options = {}) {
    const stamp = this.#ledger?.getEventsFileStamp();
    const optsKey = `${options.publicKeyPem ?? ''}|${options.requireSignatures ?? ''}`;
    const key = stamp && `${stamp}|${optsKey}`;
    if (key && this.#verifyCache?.key === key) return { ...this.#verifyCache.result };
    const result = this.#verifyLedgerUncached(options);
    if (key) {
      const verifyKey = options.publicKeyPem ?? this.#keyPair?.publicKeyPem ?? null;
      const requireSignatures = options.requireSignatures ?? Boolean(this.#keyPair?.publicKeyPem);
      this.#verifyCache = { key, stamp, optsKey, verifyKey, requireSignatures, result };
    }
    return { ...result };
  }

  #verifyLedgerUncached({ publicKeyPem = null, requireSignatures = Boolean(this.#keyPair?.publicKeyPem) } = {}) {
    const verifyKey = publicKeyPem ?? this.#keyPair?.publicKeyPem ?? null;
    let events;
    try {
      events = this.#readAllEventsUpTo(Infinity);
    } catch (err) {
      return {
        valid: false,
        errorCode: err.code || 'LEDGER_READ_ERROR',
        failedAtSeq: null,
        reason: err.message,
        eventCount: 0,
        lastSeq: 0,
        lastEventHash: GENESIS_HASH,
        signaturesVerified: 0,
      };
    }

    let expectedPrevHash = GENESIS_HASH;
    let signaturesVerified = 0;

    for (let i = 0; i < events.length; i += 1) {
      const event = events[i];
      const expectedSeq = i + 1;
      const check = verifyEventRecord(event, expectedSeq, expectedPrevHash, {
        publicKeyPem: verifyKey,
        requireSignatures,
      });
      if (!check.valid) {
        return {
          valid: false,
          errorCode: check.errorCode,
          failedAtSeq: event?.seq ?? expectedSeq,
          reason: check.reason,
          eventCount: events.length,
          lastSeq: i,
          lastEventHash: expectedPrevHash,
          signaturesVerified,
        };
      }
      if (event.receiptSignature && verifyKey) {
        signaturesVerified += 1;
      }
      expectedPrevHash = event.eventHash;
    }

    return {
      valid: true,
      errorCode: null,
      failedAtSeq: null,
      reason: null,
      eventCount: events.length,
      lastSeq: events.length,
      lastEventHash: expectedPrevHash,
      signaturesVerified,
    };
  }

  /**
   * Read historical events (optional helper for UI Timeline scrubbers & diagnostics).
   */
  readEvents({ fromSeq = 1, toSeq = Infinity } = {}) {
    const events = this.#readAllEventsUpTo(toSeq);
    return events.filter((e) => e.seq >= fromSeq && e.seq <= toSeq);
  }

  /**
   * The most recent `limit` events without their `deltas`/`metadata` payloads, for live UI feeds.
   * events.jsonl is append-only, so only bytes added since the last call are parsed.
   */
  readEventHeaders({ fromSeq = 1, toSeq = Infinity, limit = 200 } = {}) {
    const toHeader = ({ deltas: _d, metadata: _m, invalidatedDependents: _i, ...head }) => cloneJsonValue(head);
    let headers;
    if (this.#ledger) {
      const size = this.#ledger.getEventsFileSize();
      if (size < this.#headerCache.bytes) this.#headerCache = { bytes: 0, headers: [] };
      if (size > this.#headerCache.bytes) {
        const tail = this.#ledger.readEventsFromOffset(this.#headerCache.bytes);
        // ponytail: keeps every header in memory (~1 KB each); cap it if ledgers reach 100k+ events.
        this.#headerCache.headers.push(...tail.events.map(toHeader));
        this.#headerCache.bytes += tail.tailBytesRead;
      }
      headers = this.#headerCache.headers;
    } else {
      headers = this.#events.map(toHeader);
    }
    return headers.filter((e) => e.seq >= fromSeq && e.seq <= toSeq).slice(-limit).map((e) => cloneJsonValue(e));
  }
}

export function createStateRuntime(options = {}) {
  return new UniversalStateRuntime(options);
}
