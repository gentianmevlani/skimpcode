/**
 * Dynamic Sibling Binding & Adapter Fallback Layer (`@islx/sdk`).
 *
 * Binds real `@islx/*` sibling packages (`capability-resolver`, `state-runtime`,
 * `authority`, `multimodal`, `compounding-engine`) whenever present on disk or
 * explicitly injected via `ISLX.create(options)`. When a non-required sibling is
 * absent in an isolated embed, provides clean deterministic fallback adapters
 * and reports exact binding provenance in `runtime.subsystems`.
 */

import { existsSync } from 'node:fs';
import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, sha256Hex } from './receipt.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES_ROOT = resolve(HERE, '../..');

export const SIBLING_ENTRYPOINTS = Object.freeze({
  capabilityResolver: resolve(PACKAGES_ROOT, 'capability-resolver/src/index.mjs'),
  stateRuntime: resolve(PACKAGES_ROOT, 'state-runtime/src/index.mjs'),
  authority: resolve(PACKAGES_ROOT, 'authority/src/index.mjs'),
  multimodal: resolve(PACKAGES_ROOT, 'multimodal/src/index.mjs'),
  compoundingEngine: resolve(PACKAGES_ROOT, 'compounding-engine/src/index.mjs'),
  exoReflexes: resolve(PACKAGES_ROOT, 'exo-reflexes/src/index.mjs'),
});

export async function tryImportSibling(entryPath) {
  if (!existsSync(entryPath)) return null;
  return import(pathToFileURL(entryPath).href);
}

function deepClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      return JSON.parse(JSON.stringify(value));
    }
  }
  return JSON.parse(JSON.stringify(value));
}

/**
 * Standalone in-memory fallback for `@islx/state-runtime` when sibling package
 * is not yet present on disk. Implements changed-only transitions, hash-chained
 * events, snapshots, rollback, subscriptions, and deterministic replay.
 */
function createStandaloneStateFallback({ snapshotEvery = 25, signingKeyPair = null } = {}) {
  const kp = signingKeyPair || generateKeyPairSync('ed25519');
  const entities = new Map();
  const events = [];
  const snapshots = new Map();
  const subscribers = new Set();
  let seq = 0;
  let prevEventHash = '0'.repeat(64);

  const entityKey = (entityType, entityId) => `${String(entityType)}::${String(entityId)}`;

  const computeRootHash = (entityMap = entities) => {
    const ordered = [...entityMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => [k, v.version, v.stateHash]);
    return sha256Hex(ordered);
  };

  const notifySubscribers = (event) => {
    for (const sub of subscribers) {
      const f = sub.filter || {};
      if (f.transitionType && f.transitionType !== event.transitionType) continue;
      if (f.entityType || f.entityId) {
        const matched = (event.changedEntities || []).some((ce) => {
          if (f.entityType && ce.entityType !== f.entityType) return false;
          if (f.entityId && ce.entityId !== f.entityId) return false;
          return true;
        });
        if (!matched) continue;
      }
      sub.callback(event);
    }
  };

  const api = {
    upsertEntity({ entityType, entityId, state, actor = 'sdk', assuranceTier = 'CONTRACT_VERIFIED' }) {
      const k = entityKey(entityType, entityId);
      const existing = entities.get(k);
      const nextHash = sha256Hex(state);
      if (existing && existing.stateHash === nextHash) {
        return { ...existing, changed: false };
      }
      const next = {
        entityType: String(entityType),
        entityId: String(entityId),
        version: existing ? existing.version + 1 : 1,
        state: deepClone(state),
        stateHash: nextHash,
        updatedAtSeq: seq,
        dirty: false,
        assuranceTier,
        actor,
      };
      entities.set(k, next);
      return { ...next, changed: true };
    },

    getEntity(entityType, entityId) {
      const found = entities.get(entityKey(entityType, entityId));
      return found ? deepClone(found) : null;
    },

    listEntities({ entityType = null, dirtyOnly = false } = {}) {
      const out = [];
      for (const e of entities.values()) {
        if (entityType && e.entityType !== entityType) continue;
        if (dirtyOnly && !e.dirty) continue;
        out.push(deepClone(e));
      }
      return out;
    },

    applyTransition({
      transitionType,
      actor = 'sdk',
      authorityScope = 'read_only',
      contract = null,
      assuranceTier = 'CONTRACT_VERIFIED',
      targets = [],
      mutateFn = null,
      metadata = {},
    }) {
      const currentTargets = new Map();
      const beforeSnapshot = new Map();
      for (const [eType, eId] of targets) {
        const k = entityKey(eType, eId);
        const cur = entities.get(k) || {
          entityType: String(eType),
          entityId: String(eId),
          version: 0,
          state: null,
          stateHash: sha256Hex(null),
          updatedAtSeq: seq,
          dirty: false,
          assuranceTier,
        };
        currentTargets.set(k, deepClone(cur));
        beforeSnapshot.set(k, entities.get(k) ? deepClone(entities.get(k)) : null);
      }

      if (contract && typeof contract.preconditions === 'function') {
        const preOk = contract.preconditions(Object.fromEntries(currentTargets));
        if (!preOk) {
          return { ok: false, code: 'PRECONDITION_FAILED', event: null };
        }
      }

      const working = new Map();
      for (const [k, v] of currentTargets.entries()) {
        working.set(k, deepClone(v));
      }
      if (typeof mutateFn === 'function') {
        const ctx = {
          targets,
          get(entityType, entityId) {
            return working.get(entityKey(entityType, entityId)) || null;
          },
          setState(entityType, entityId, newState) {
            const k = entityKey(entityType, entityId);
            const cur = working.get(k) || {
              entityType: String(entityType),
              entityId: String(entityId),
              version: 0,
              state: null,
              stateHash: sha256Hex(null),
              updatedAtSeq: seq,
              dirty: false,
              assuranceTier,
            };
            working.set(k, { ...cur, state: deepClone(newState) });
          },
          upsert(entityType, entityId, newState) {
            ctx.setState(entityType, entityId, newState);
          },
        };
        mutateFn(working, ctx);
      }

      if (contract && typeof contract.postconditions === 'function') {
        const postOk = contract.postconditions(Object.fromEntries(working));
        if (!postOk) {
          return { ok: false, code: 'POSTCONDITION_FAILED', event: null };
        }
      }

      const nextSeq = seq + 1;
      const changedEntities = [];
      const deltas = [];

      for (const [k, nextDraft] of working.entries()) {
        const prev = beforeSnapshot.get(k);
        const nextStateHash = sha256Hex(nextDraft.state);
        if (prev && prev.stateHash === nextStateHash) {
          continue;
        }
        const committed = {
          entityType: nextDraft.entityType,
          entityId: nextDraft.entityId,
          version: prev ? prev.version + 1 : 1,
          state: deepClone(nextDraft.state),
          stateHash: nextStateHash,
          updatedAtSeq: nextSeq,
          dirty: Boolean(nextDraft.dirty),
          assuranceTier,
        };
        entities.set(k, committed);
        changedEntities.push({
          entityType: committed.entityType,
          entityId: committed.entityId,
          version: committed.version,
          stateHash: committed.stateHash,
        });
        deltas.push({
          entityType: committed.entityType,
          entityId: committed.entityId,
          prevStateHash: prev ? prev.stateHash : null,
          nextStateHash: committed.stateHash,
          nextState: deepClone(committed.state),
          version: committed.version,
        });
      }

      seq = nextSeq;
      const eventCore = {
        seq,
        transitionType,
        actor,
        authorityScope,
        assuranceTier,
        prevEventHash,
        changedEntities,
        deltas,
        metadata,
        rootStateHash: computeRootHash(),
      };
      const eventHash = sha256Hex(eventCore);
      const receiptSignature = sign(null, Buffer.from(canonicalJson(eventCore), 'utf8'), kp.privateKey).toString('base64');
      const event = {
        ...eventCore,
        eventHash,
        receiptSignature,
      };
      prevEventHash = eventHash;
      events.push(event);

      if (snapshotEvery > 0 && seq % snapshotEvery === 0) {
        api.snapshot();
      }
      notifySubscribers(event);
      return { ok: true, code: 'TRANSITION_APPLIED', ...event, event };
    },

    snapshot() {
      const snap = {
        seq,
        rootStateHash: computeRootHash(),
        entities: [...entities.entries()].map(([k, v]) => [k, deepClone(v)]),
        prevEventHash,
      };
      snapshots.set(seq, snap);
      return deepClone(snap);
    },

    rollback(targetSeq) {
      if (targetSeq < 0 || targetSeq > seq) {
        return { ok: false, code: 'INVALID_ROLLBACK_SEQ' };
      }
      const restored = new Map();
      for (const ev of events) {
        if (ev.seq > targetSeq) break;
        for (const d of ev.deltas || []) {
          const k = entityKey(d.entityType, d.entityId);
          restored.set(k, {
            entityType: d.entityType,
            entityId: d.entityId,
            version: d.version,
            state: deepClone(d.nextState),
            stateHash: d.nextStateHash,
            updatedAtSeq: ev.seq,
            dirty: false,
            assuranceTier: ev.assuranceTier,
          });
        }
      }
      entities.clear();
      for (const [k, v] of restored.entries()) entities.set(k, v);
      return { ok: true, targetSeq, rootStateHash: computeRootHash() };
    },

    replay({ fromSeq = 1, toSeq = Infinity } = {}) {
      const replayed = new Map();
      for (const ev of events) {
        if (ev.seq < fromSeq || ev.seq > toSeq) continue;
        for (const d of ev.deltas || []) {
          const k = entityKey(d.entityType, d.entityId);
          replayed.set(k, {
            entityType: d.entityType,
            entityId: d.entityId,
            version: d.version,
            state: deepClone(d.nextState),
            stateHash: d.nextStateHash,
            updatedAtSeq: ev.seq,
            dirty: false,
            assuranceTier: ev.assuranceTier,
          });
        }
      }
      const replayedRootStateHash = computeRootHash(replayed);
      const liveRootStateHash = computeRootHash(entities);
      return {
        ok: toSeq >= seq ? replayedRootStateHash === liveRootStateHash : true,
        fromSeq,
        toSeq: Math.min(toSeq, seq),
        replayedRootStateHash,
        liveRootStateHash,
        eventsReplayed: events.filter((e) => e.seq >= fromSeq && e.seq <= toSeq).length,
      };
    },

    subscribe(filter, callback) {
      const sub = { filter: filter || {}, callback };
      subscribers.add(sub);
      return () => subscribers.delete(sub);
    },

    verifyLedger() {
      let expectedPrev = '0'.repeat(64);
      for (const ev of events) {
        if (ev.prevEventHash !== expectedPrev) return { ok: false, code: 'BROKEN_HASH_CHAIN', seq: ev.seq };
        const { eventHash, receiptSignature, ...core } = ev;
        if (sha256Hex(core) !== eventHash) return { ok: false, code: 'EVENT_HASH_MISMATCH', seq: ev.seq };
        const sigOk = verify(null, Buffer.from(canonicalJson(core), 'utf8'), kp.publicKey, Buffer.from(receiptSignature, 'base64'));
        if (!sigOk) return { ok: false, code: 'INVALID_EVENT_SIGNATURE', seq: ev.seq };
        expectedPrev = eventHash;
      }
      return { ok: true, eventCount: events.length, rootStateHash: computeRootHash() };
    },
  };

  return api;
}

/**
 * Loads and wires all SkimpCode sibling subsystems (using injected instances first,
 * then real `@islx/*` sibling modules on disk, then clean standalone fallbacks).
 */
export async function loadAndBindSubsystems(options = {}) {
  const workspaceRoot = options.workspaceRoot || process.cwd();
  const stateDir = options.stateDir || null;
  const subsystems = {};

  // 1. @islx/capability-resolver (always on disk or injected)
  let resolver = options.resolver || null;
  if (resolver) {
    subsystems.resolver = 'injected';
  } else {
    const mod = await tryImportSibling(SIBLING_ENTRYPOINTS.capabilityResolver);
    if (!mod) {
      throw new Error(`Required sibling package @islx/capability-resolver not found at ${SIBLING_ENTRYPOINTS.capabilityResolver}`);
    }
    resolver = mod.createCapabilityResolver({
      ...(options.resolverOptions || {}),
      signingKeyPair: options.signingKeyPair || undefined,
    });
    subsystems.resolver = 'bound-package';
  }

  // 2. @islx/state-runtime
  let stateRuntime = options.stateRuntime || null;
  if (stateRuntime) {
    subsystems.stateRuntime = 'injected';
  } else {
    const mod = await tryImportSibling(SIBLING_ENTRYPOINTS.stateRuntime);
    if (mod && typeof mod.createStateRuntime === 'function') {
      stateRuntime = mod.createStateRuntime({
        stateDir: stateDir ? join(stateDir, 'state') : null,
        snapshotEvery: options.snapshotEvery ?? 25,
        signingKeyPair: options.signingKeyPair || null,
      });
      subsystems.stateRuntime = 'bound-package';
    } else {
      stateRuntime = createStandaloneStateFallback({
        snapshotEvery: options.snapshotEvery ?? 25,
        signingKeyPair: options.signingKeyPair || null,
      });
      subsystems.stateRuntime = 'standalone-fallback';
    }
  }

  // 3. @islx/authority
  let authorityEngine = options.authorityEngine || null;
  if (authorityEngine) {
    subsystems.authority = 'injected';
  } else {
    const mod = await tryImportSibling(SIBLING_ENTRYPOINTS.authority);
    if (mod && typeof mod.createAuthorityEngine === 'function') {
      const authOpts = options.authority || {};
      authorityEngine = mod.createAuthorityEngine({
        ledgerDir: authOpts.ledgerDir || (stateDir ? join(stateDir, 'authority') : null),
        trustedPublicKeys: authOpts.trustedPublicKeys || [],
        workspaceRoot,
        allowedDomains: authOpts.allowedDomains || null,
        protectedGlobs: authOpts.protectedGlobs || null,
        signingKeyPair: options.signingKeyPair || null,
      });
      subsystems.authority = 'bound-package';
    } else {
      throw new Error('AUTHORITY_ENGINE_UNAVAILABLE: the canonical @islx/authority engine is required.');
    }
  }

  // 4. @islx/compounding-engine
  let compoundingEngine = options.compoundingEngine || null;
  if (compoundingEngine) {
    subsystems.compounding = 'injected';
  } else {
    const mod = await tryImportSibling(SIBLING_ENTRYPOINTS.compoundingEngine);
    if (mod && typeof mod.createCompoundingEngine === 'function') {
      compoundingEngine = mod.createCompoundingEngine({
        resolver,
        registryDir: options.compounding?.registryDir || (stateDir ? join(stateDir, 'compounding') : null),
        minHorizonRuns: options.compounding?.minHorizonRuns ?? 2,
      });
      subsystems.compounding = 'bound-package';
    } else {
      compoundingEngine = null;
      subsystems.compounding = 'unavailable';
    }
  }

  // 5. @islx/multimodal
  let multimodalRuntime = options.multimodalRuntime || null;
  if (multimodalRuntime) {
    subsystems.multimodal = 'injected';
  } else {
    const mod = await tryImportSibling(SIBLING_ENTRYPOINTS.multimodal);
    if (mod && typeof mod.createMultimodalRuntime === 'function') {
      multimodalRuntime = mod.createMultimodalRuntime({
        resolver,
        stateRuntime,
        authorityEngine,
        vlmInterpretFn: options.providers?.vlmInterpret || options.vlmInterpretFn || null,
      });
      subsystems.multimodal = 'bound-package';
    } else {
      multimodalRuntime = null;
      subsystems.multimodal = 'unavailable';
    }
  }

  // 6. @islx/exo-reflexes (ecosystem hub, procedural Exo skills, state-driven reflexes)
  let exoReflexesModule = options.exoReflexesModule || null;
  if (exoReflexesModule) {
    subsystems.exoReflexes = 'injected';
  } else {
    exoReflexesModule = await tryImportSibling(SIBLING_ENTRYPOINTS.exoReflexes);
    subsystems.exoReflexes = exoReflexesModule ? 'bound-package' : 'unavailable';
  }

  return {
    resolver,
    stateRuntime,
    authorityEngine,
    compoundingEngine,
    multimodalRuntime,
    exoReflexesModule,
    subsystems,
  };
}
