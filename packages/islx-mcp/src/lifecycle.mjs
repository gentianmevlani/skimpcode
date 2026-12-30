/**
 * Autonomous Capability Lifecycle & Source-Retained Repair Coordinator (`@islx/mcp/lifecycle`).
 *
 * Implements P4.1 Stages 01-03:
 *   01. Phrasing-independent freshness detection (`inspectStoreLifecycle`) comparing stored `ruleBindings`
 *       and dependency source pins against the live workspace rule registry (`policies/registry.json`).
 *   02. Source-retained repair bundles exposing stored `agentJsCode`, `normativeContract`, `ownRuleIds`,
 *       dependency statuses, and authoritative changed rule `sources` + excerpts.
 *   03. Topological leaf-first repair coordination (`coordinateStoreRepair`), including $0 deterministic
 *       re-proving/re-binding of unaffected composites (`pureRebindEligible`) and explicit quarantine
 *       (`QUARANTINED`) when synthesis or formal proof fails.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readWorkspaceCapabilities as readItems, saveWorkspaceCapability } from '../../sdk/src/workspace-registry.mjs';
import { workspacePath } from './workspace-path.mjs';

export const LIFECYCLE_STATES = Object.freeze({
  ACTIVE: 'ACTIVE',
  REPAIR_REQUIRED: 'REPAIR_REQUIRED',
  QUARANTINED: 'QUARANTINED',
});

const sha256Hex = (s) => createHash('sha256').update(String(s ?? '')).digest('hex');

function readRegistry(ruleRegistryPath) {
  if (!ruleRegistryPath || !existsSync(ruleRegistryPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(ruleRegistryPath, 'utf8'));
    const rules = parsed?.rules;
    return rules && typeof rules === 'object'
      ? { path: ruleRegistryPath, rules }
      : { path: ruleRegistryPath, rules: null, error: 'no "rules" object' };
  } catch (e) {
    return { path: ruleRegistryPath, rules: null, error: e.message };
  }
}

function readSourceExcerpt(workspaceRoot, sourceRef, maxChars = 1800) {
  if (!workspaceRoot || !sourceRef) return null;
  const [relPath, anchor] = String(sourceRef).split('#');
  try {
    const fullPath = workspacePath(workspaceRoot, relPath);
    const text = readFileSync(fullPath, 'utf8');
    if (!anchor) return text.slice(0, maxChars);
    const lines = text.split('\n');
    const isNum = /^\d+$/.test(anchor);
    let start = -1;
    let level = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^(#{1,6})\s+(.*)$/);
      if (!m) continue;
      if (isNum && new RegExp(`^${anchor}(?:\\.|\\b)`).test(m[2].trim())) {
        start = i;
        level = m[1].length;
        break;
      }
      const slug = m[2].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      if (!isNum && slug.includes(anchor.toLowerCase())) {
        start = i;
        level = m[1].length;
        break;
      }
    }
    if (start === -1) return text.slice(0, maxChars);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
      const m = lines[i].match(/^(#{1,6})\s+/);
      if (m && m[1].length <= level) {
        end = i;
        break;
      }
    }
    return lines.slice(start, end).join('\n').slice(0, maxChars);
  } catch {
    return null;
  }
}

function directDepIdsOf(item) {
  if (Array.isArray(item.deps) && item.deps.length > 0) return [...new Set(item.deps.map(String))];
  if (Array.isArray(item.depSources) && item.depSources.length > 0) {
    return [...new Set(item.depSources.map((d) => d.capId).filter(Boolean).map(String))];
  }
  return [];
}

function topologicalOrder(items) {
  const byId = new Map(items.map((it) => [it.capId, it]));
  const visited = new Set();
  const visiting = new Set();
  const ordered = [];

  const visit = (capId) => {
    if (visited.has(capId) || visiting.has(capId)) return;
    visiting.add(capId);
    const it = byId.get(capId);
    if (it) {
      const deps = directDepIdsOf(it).sort();
      for (const depId of deps) visit(depId);
      ordered.push(it);
    }
    visiting.delete(capId);
    visited.add(capId);
  };

  for (const capId of [...byId.keys()].sort()) visit(capId);
  return ordered;
}

function inferOwnRuleIds(item, byId) {
  if (Array.isArray(item.ruleIds) && item.ruleIds.length > 0) {
    return [...new Set(item.ruleIds.map(String))];
  }
  const bindings = Object.keys(item.ruleBindings || {});
  if (bindings.length === 0) return [];
  const inherited = new Set();
  for (const depId of directDepIdsOf(item)) {
    const dep = byId.get(depId);
    for (const r of Object.keys(dep?.ruleBindings || {})) inherited.add(r);
  }
  for (const d of item.depSources || []) {
    for (const r of Object.keys(d.ruleBindings || {})) inherited.add(r);
  }
  const own = bindings.filter((r) => !inherited.has(r));
  return own.length > 0 ? own : bindings;
}

/**
 * Stage 01 + 02: Inspects every stored capability against `policies/registry.json` and stored
 * dependency source hashes, independent of any incoming request phrasing.
 */
export function inspectStoreLifecycle(ctx) {
  const items = readItems(ctx?.crystallizedDir);
  const byId = new Map(items.map((it) => [it.capId, it]));
  const registry = readRegistry(ctx?.ruleRegistryPath);
  const liveRules = registry?.rules || null;
  const ordered = topologicalOrder(items);

  const states = new Map();
  const active = [];
  const staleQueue = [];
  const quarantined = [];

  for (const it of ordered) {
    const directDeps = directDepIdsOf(it);
    const quarantinedDep = directDeps.find((depId) => states.get(depId)?.lifecycleState === LIFECYCLE_STATES.QUARANTINED);

    if (it.lifecycleState === LIFECYCLE_STATES.QUARANTINED || quarantinedDep) {
      const entry = {
        capId: it.capId,
        version: it.version || '1.0.0',
        title: it.title || it.capId,
        lifecycleState: LIFECYCLE_STATES.QUARANTINED,
        quarantineReason: it.quarantineReason || `upstream_quarantined:${quarantinedDep}`,
        quarantinedAt: it.quarantinedAt || null,
        storedSource: it.agentJsCode || null,
        normativeContract: it.normativeContract || null,
        ownRuleIds: inferOwnRuleIds(it, byId),
        directDeps,
      };
      states.set(it.capId, entry);
      quarantined.push(entry);
      continue;
    }

    const ownRuleIds = inferOwnRuleIds(it, byId);
    const bindings = it.ruleBindings && typeof it.ruleBindings === 'object' ? it.ruleBindings : {};
    const allStaleRules = [];

    if (Object.keys(bindings).length > 0) {
      if (registry?.error) {
        for (const [ruleId, pinned] of Object.entries(bindings)) {
          allStaleRules.push({ ruleId, pinned: String(pinned), live: 'REGISTRY_ERROR', title: null, sources: [], sourceExcerpts: {} });
        }
      } else if (liveRules) {
        for (const [ruleId, pinned] of Object.entries(bindings)) {
          const liveEntry = liveRules[ruleId];
          const liveVer = liveEntry ? String(liveEntry.version ?? '') : 'MISSING_OR_REPEALED';
          if (liveVer !== String(pinned)) {
            const sources = Array.isArray(liveEntry?.sources) ? liveEntry.sources : [];
            const sourceExcerpts = Object.fromEntries(
              sources.map((src) => [src, readSourceExcerpt(ctx?.workspaceRoot, src)]).filter(([, txt]) => Boolean(txt)),
            );
            allStaleRules.push({
              ruleId,
              pinned: String(pinned),
              live: liveVer,
              title: liveEntry?.title || null,
              sources,
              sourceExcerpts,
            });
          }
        }
      }
    }

    const ownRuleSet = new Set(ownRuleIds);
    const ownStaleRules = allStaleRules.filter((r) => ownRuleSet.has(r.ruleId));

    const staleDeps = [];
    const driftedDeps = [];
    const freshDeps = [];
    let depPinDrifted = false;
    for (const depId of directDeps) {
      const depState = states.get(depId);
      if (depState && depState.lifecycleState !== LIFECYCLE_STATES.ACTIVE) {
        staleDeps.push(depId);
        depPinDrifted = true;
      } else {
        freshDeps.push(depId);
      }
    }
    for (const d of it.depSources || []) {
      const liveDep = byId.get(d.capId);
      if (liveDep && d.sourceText && sha256Hex(d.sourceText) !== sha256Hex(liveDep.agentJsCode)) {
        depPinDrifted = true;
        if (!driftedDeps.includes(d.capId)) driftedDeps.push(d.capId);
      }
    }

    if (allStaleRules.length > 0 || depPinDrifted) {
      const entry = {
        capId: it.capId,
        version: it.version || '1.0.0',
        title: it.title || it.capId,
        summary: it.summary || '',
        lifecycleState: LIFECYCLE_STATES.REPAIR_REQUIRED,
        ownRuleIds,
        ownStaleRules,
        staleRules: allStaleRules,
        storedSource: it.agentJsCode || null,
        normativeContract: it.normativeContract || null,
        inputCues: it.inputCues || null,
        domainNouns: Array.isArray(it.domainNouns) ? [...it.domainNouns] : [],
        triggerPhrases: Array.isArray(it.triggerPhrases) ? [...it.triggerPhrases] : [],
        directDeps,
        staleDeps,
        driftedDeps,
        freshDeps: freshDeps.filter((id) => !staleDeps.includes(id) && !driftedDeps.includes(id)),
        depPinDrifted,
        pureRebindEligible: ownStaleRules.length === 0 && Boolean(it.agentJsCode) && Boolean(it.normativeContract),
        requiresFrontierEscalation: ownStaleRules.length > 0,
      };
      states.set(it.capId, entry);
      staleQueue.push(entry);
    } else {
      const entry = {
        capId: it.capId,
        version: it.version || '1.0.0',
        title: it.title || it.capId,
        lifecycleState: LIFECYCLE_STATES.ACTIVE,
        ownRuleIds,
        ruleBindings: bindings,
        directDeps,
        hasStoredSource: Boolean(it.agentJsCode),
      };
      states.set(it.capId, entry);
      active.push(entry);
    }
  }

  return {
    healthy: staleQueue.length === 0 && quarantined.length === 0 && !registry?.error,
    registryError: registry?.error || null,
    total: items.length,
    active,
    staleQueue,
    quarantined,
  };
}

/** Marks a capability `QUARANTINED` while retaining its stored source, contract, and bindings. */
export function markCapabilityQuarantined(ctx, capId, reason = 'REPAIR_FAILED') {
  const item = readItems(ctx?.crystallizedDir).find(it => it.capId === capId);
  if (item) saveWorkspaceCapability(ctx.crystallizedDir, {
    ...item, lifecycleState: LIFECYCLE_STATES.QUARANTINED,
    quarantineReason: String(reason), quarantinedAt: new Date().toISOString(),
  });
  return { ok: Boolean(item), capId, lifecycleState: LIFECYCLE_STATES.QUARANTINED, reason: String(reason) };
}

/** Clears quarantine state on `capId` (typically handled automatically on valid promotion). */
export function clearCapabilityQuarantine(ctx, capId) {
  const item = readItems(ctx?.crystallizedDir).find(it => it.capId === capId);
  if (item) {
    const { quarantineReason: _qr, quarantinedAt: _qa, ...rest } = item;
    saveWorkspaceCapability(ctx.crystallizedDir, { ...rest, lifecycleState: LIFECYCLE_STATES.ACTIVE });
  }
  return { ok: Boolean(item), capId, lifecycleState: LIFECYCLE_STATES.ACTIVE };
}

/**
 * Stage 03: Coordinates leaf-first repair over `inspectStoreLifecycle(ctx)`.
 *   - Unaffected composites (`pureRebindEligible`) are re-proven and reactivated automatically at $0
 *     once their upstream dependencies are `ACTIVE`.
 *   - Capabilities whose own rules changed invoke `repairSynthesizer(repairBundle)` when provided.
 *   - Failed synthesis or Dual-SMT decline marks the capability `QUARANTINED` (blocking unsafe fallback),
 *     cascading quarantine to downstream dependents if `quarantineOnFailure` is enabled.
 */
export async function coordinateStoreRepair(
  ctx,
  { repairSynthesizer = null, crystallizeFn = null, autoRebindComposites = true, quarantineOnFailure = true } = {},
) {
  const invokeCrystallize =
    crystallizeFn ||
    (async (args) => {
      const { callMcpTool } = await import('./tools.mjs');
      return callMcpTool('islx_crystallize_js', args, ctx);
    });

  const actions = [];
  const attempted = new Set();

  while (true) {
    const status = inspectStoreLifecycle(ctx);
    const next = status.staleQueue.find((item) => !attempted.has(item.capId));
    if (!next) {
      return { actions, after: status };
    }
    attempted.add(next.capId);

    const hasQuarantinedDep = next.staleDeps.some((depId) =>
      status.quarantined.some((q) => q.capId === depId),
    );
    if (hasQuarantinedDep) {
      if (quarantineOnFailure) {
        const depId = next.staleDeps.find((d) => status.quarantined.some((q) => q.capId === d));
        markCapabilityQuarantined(ctx, next.capId, `upstream_dependency_quarantined:${depId}`);
        actions.push({ capId: next.capId, action: 'quarantined_cascade', upstreamDep: depId });
      }
      continue;
    }

    if (next.pureRebindEligible && autoRebindComposites && next.staleDeps.length === 0) {
      const res = await invokeCrystallize({
        capId: next.capId,
        title: next.title,
        summary: next.summary,
        ruleIds: next.ownRuleIds,
        agentJsCode: next.storedSource,
        normativeContract: next.normativeContract,
        ...(next.inputCues ? { inputCues: next.inputCues } : {}),
        ...(next.domainNouns.length ? { domainNouns: next.domainNouns } : {}),
        ...(next.triggerPhrases.length ? { triggerPhrases: next.triggerPhrases } : {}),
      });
      const sc = res?.structuredContent || res || {};
      if (sc.promoted) {
        actions.push({
          capId: next.capId,
          action: 'auto_rebound_zero_model',
          tier: 'tier0_deterministic',
          escalated: false,
          newVersion: sc.version || null,
        });
        continue;
      }
      if (!repairSynthesizer) {
        const reason = sc.reason || sc.code || 'AUTO_REBIND_PROOF_FAILED';
        if (quarantineOnFailure) markCapabilityQuarantined(ctx, next.capId, reason);
        actions.push({ capId: next.capId, action: quarantineOnFailure ? 'quarantined' : 'failed', reason });
        continue;
      }
    }

    if (!repairSynthesizer) {
      actions.push({
        capId: next.capId,
        action: 'deferred_needs_synthesis',
        requiresFrontierEscalation: next.requiresFrontierEscalation,
      });
      continue;
    }

    let candidate = null;
    let synthError = null;
    try {
      candidate = await repairSynthesizer(next);
    } catch (err) {
      synthError = err instanceof Error ? err.message : String(err);
    }

    if (!candidate || !candidate.agentJsCode || !candidate.normativeContract) {
      const reason = synthError || candidate?.reason || 'REPAIR_SYNTHESIS_ABORTED';
      if (quarantineOnFailure) markCapabilityQuarantined(ctx, next.capId, reason);
      actions.push({
        capId: next.capId,
        action: quarantineOnFailure ? 'quarantined' : 'failed',
        escalated: next.requiresFrontierEscalation,
        reason,
      });
      continue;
    }

    const res = await invokeCrystallize({
      capId: next.capId,
      title: candidate.title || next.title,
      summary: candidate.summary || next.summary,
      ruleIds: candidate.ruleIds || next.ownRuleIds,
      agentJsCode: candidate.agentJsCode,
      normativeContract: candidate.normativeContract,
      ...(candidate.inputCues ?? next.inputCues ? { inputCues: candidate.inputCues ?? next.inputCues } : {}),
      ...((candidate.domainNouns ?? next.domainNouns)?.length
        ? { domainNouns: candidate.domainNouns ?? next.domainNouns }
        : {}),
      ...((candidate.triggerPhrases ?? next.triggerPhrases)?.length
        ? { triggerPhrases: candidate.triggerPhrases ?? next.triggerPhrases }
        : {}),
    });
    const sc = res?.structuredContent || res || {};
    if (sc.promoted) {
      actions.push({
        capId: next.capId,
        action: 'repaired_and_reactivated',
        escalated: next.requiresFrontierEscalation,
        newVersion: sc.version || null,
      });
    } else {
      const reason = sc.reason || sc.code || 'REPAIR_VERIFICATION_FAILED';
      if (quarantineOnFailure) markCapabilityQuarantined(ctx, next.capId, reason);
      actions.push({
        capId: next.capId,
        action: quarantineOnFailure ? 'quarantined' : 'failed',
        escalated: next.requiresFrontierEscalation,
        reason,
      });
    }
  }
}
