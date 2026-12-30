/**
 * Zero-Hint Autonomous Capability Selector (`packages/verified-inference-compiler/src/autonomous-router.mjs`).
 *
 * Selects verified capabilities (`EXO_PROCEDURAL_QUERY`, `STAGED_REPO_ABILITY`,
 * `PURE_COMPUTATIONAL_KERNEL`) directly from natural-language coding prompts and repository
 * structure at `0` LLM routing tokens — without requiring caller-passed `discoverAs` hints.
 *
 * 4-Gate Fail-Closed Selection Pipeline:
 *   - Gate 1: Normalized stem/concept quorum + strict `excludedConcepts` near-neighbor veto
 *             (prevents tag collisions such as progressive brackets matching flat-rate fee).
 *   - Gate 2: Zero-hint parameter extraction & schema/type validation (`scalar-i64-tuple` or
 *             `validateUserParams`-sanitized structured object). Ambiguous args fail closed.
 *   - Gate 3: Repository applicability preconditions (`applicabilityFiles` inside `workspaceRoot`).
 *   - Gate 4: Cryptographic manifest signature + `SliceSentinel` freshness check. If Gates 1–3
 *             match but Gate 4 fails, returns `INVALIDATED_RESYNTHESIZE` (`0` stale runs!).
 */

import fs from 'node:fs';
import path from 'node:path';
import { validateUserParams } from '../../../forge/executor.mjs';
import { classifyExecutionRisk } from '../../../islx-agent-runtime/src/risk-router.mjs';
import { CAPABILITY_CLASSES } from './unified-economics.mjs';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'across', 'all',
  'please', 'run', 'compute', 'calculate', 'apply', 'update', 'check', 'find',
  'use', 'using', 'repo', 'repository', 'project', 'task', 'file', 'files',
]);

/**
 * Deterministic morphological stemmer for technical software-engineering vocabulary.
 */
export function normalizeConceptToken(word) {
  let w = String(word || '').toLowerCase().trim();
  if (w.length <= 3) return w;
  if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4 && !w.endsWith('eed')) return w.slice(0, -2);
  if (w.endsWith('es') && w.length > 4 && (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('sses'))) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('bps') && w.length > 3) {
    return w.slice(0, -1);
  }
  return w;
}

export function tokenizePromptConcepts(text) {
  const originalLowerTokens = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  const camelExpanded = String(text || '').replace(/([a-z])([A-Z])/g, '$1 $2');
  const rawTokens = [
    ...originalLowerTokens,
    ...camelExpanded
      .toLowerCase()
      .split(/[^a-z0-9_.-]+/)
      .filter((t) => t.length >= 2 && !STOP_WORDS.has(t)),
  ];
  const tokenSet = new Set();
  for (const raw of rawTokens) {
    tokenSet.add(raw);
    tokenSet.add(normalizeConceptToken(raw));
    // Also split kebab/snake identifiers (`escrow-fee` -> `escrow`, `fee`)
    if (raw.includes('-') || raw.includes('_')) {
      for (const sub of raw.split(/[-_]+/)) {
        if (sub.length >= 2 && !STOP_WORDS.has(sub)) {
          tokenSet.add(sub);
          tokenSet.add(normalizeConceptToken(sub));
        }
      }
    }
  }
  return tokenSet;
}

function phraseOrTokenMatches(lowerText, tokenSet, phraseOrWord) {
  const clean = String(phraseOrWord || '').toLowerCase().trim();
  if (!clean) return false;
  if (clean.includes(' ') || clean.includes('-') || clean.includes('_')) {
    if (lowerText.includes(clean)) return true;
    const parts = clean.split(/[\s_-]+/).filter(Boolean);
    if (parts.length > 1 && parts.every((p) => tokenSet.has(p) || tokenSet.has(normalizeConceptToken(p)))) {
      return true;
    }
  }
  return tokenSet.has(clean) || tokenSet.has(normalizeConceptToken(clean));
}

/**
 * Extracts integer scalar arguments for a `PURE_COMPUTATIONAL_KERNEL` either from explicit
 * `callArgs` OR autonomously from named `param=123` / positional numbers in `objective`.
 */
export function extractKernelScalarArgs({ objective, explicitArgs = null, paramNames = [] }) {
  const arity = paramNames.length;
  if (arity === 0) return { ok: false, reason: 'Zero-arity kernel unsupported.' };

  // Detect array/bracket/JSON-list inputs that disqualify scalar i64 kernels
  if (/\[[0-9,\s]+\]/.test(String(objective || ''))) {
    return { ok: false, reason: 'Objective contains bracketed array literal; scalar i64 kernel declined.' };
  }

  if (Array.isArray(explicitArgs)) {
    if (explicitArgs.length !== arity) {
      return { ok: false, reason: `Explicit callArgs length (${explicitArgs.length}) !== kernel arity (${arity}).` };
    }
    if (!explicitArgs.every((n) => typeof n === 'number' && Number.isSafeInteger(n))) {
      return { ok: false, reason: 'All scalar kernel callArgs must be safe integers.' };
    }
    return { ok: true, args: explicitArgs, source: 'explicit' };
  }

  const text = String(objective || '');

  // Strategy 1: Named parameter bindings (`grossCents=10000`, `rate_bps: 250`)
  const namedValues = [];
  let allNamedFound = true;
  for (const pName of paramNames) {
    const escaped = pName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const kebab = pName.replace(/([a-z])([A-Z])/g, '$1[_\\s-]?$2');
    const rx = new RegExp(`\\b(?:${escaped}|${kebab})\\s*(?:=|:|\\bis\\b)\\s*(-?\\d+)\\b`, 'i');
    const m = text.match(rx);
    if (!m) {
      allNamedFound = false;
      break;
    }
    const parsed = Number(m[1]);
    if (!Number.isSafeInteger(parsed)) {
      allNamedFound = false;
      break;
    }
    namedValues.push(parsed);
  }
  if (allNamedFound && namedValues.length === arity) {
    return { ok: true, args: namedValues, source: 'named-prompt-extraction' };
  }

  // Strategy 2: Unambiguous standalone integer literals in prompt when count === arity
  // Strip version strings like `v1.0.0` or `1.0.0` first so semantic versions aren't misread as args!
  const scrubbed = text
    .replace(/\bv?\d+\.\d+(?:\.\d+)?\b/g, ' ')
    .replace(/\b(?:python|wasm|http|sha)\s*\d+\b/gi, ' ');
  const nums = [...scrubbed.matchAll(/(?<![A-Za-z0-9_.-])(-?\d+)(?![A-Za-z0-9_.-])/g)].map((m) => Number(m[1]));
  if (nums.length === arity && nums.every((n) => Number.isSafeInteger(n))) {
    return { ok: true, args: nums, source: 'positional-prompt-extraction' };
  }

  return {
    ok: false,
    reason: `Could not unambiguously extract ${arity} scalar integer parameter(s) (${paramNames.join(', ')}) from prompt.`,
  };
}

/**
 * Extracts and validates structured parameters for `EXO_PROCEDURAL_QUERY` or `STAGED_REPO_ABILITY`.
 */
export function extractStructuredParams({ objective, explicitParams = {}, parameterSchema = {} }) {
  let merged;
  try {
    merged = { ...validateUserParams(explicitParams || {}) };
  } catch (err) {
    return { ok: false, reason: err.message };
  }

  const text = String(objective || '');
  for (const [key, rule] of Object.entries(parameterSchema || {})) {
    if (merged[key] === undefined && rule?.extractRegex) {
      const m = text.match(new RegExp(rule.extractRegex, rule.extractFlags || 'i'));
      if (m && m[1] !== undefined) {
        merged[key] = rule.type === 'number' ? Number(m[1]) : m[1];
      }
    }
    if (merged[key] === undefined && Object.hasOwn(rule || {}, 'default')) {
      merged[key] = rule.default;
    }
    if (rule?.required && (merged[key] === undefined || merged[key] === null || merged[key] === '')) {
      return { ok: false, reason: `Missing required structured parameter "${key}".` };
    }
    if (merged[key] !== undefined && rule?.type) {
      const actualType = typeof merged[key];
      if (actualType !== rule.type) {
        return { ok: false, reason: `Parameter "${key}" expected ${rule.type}, got ${actualType}.` };
      }
    }
  }

  try {
    validateUserParams(merged);
  } catch (err) {
    return { ok: false, reason: err.message };
  }

  return { ok: true, params: merged };
}

/**
 * Checks whether all required `applicabilityFiles` exist in `workspaceRoot`.
 */
function checkRepoApplicability(workspaceRoot, applicabilityFiles = []) {
  if (!Array.isArray(applicabilityFiles) || applicabilityFiles.length === 0) {
    return { ok: true };
  }
  for (const rel of applicabilityFiles) {
    const abs = path.join(workspaceRoot, rel);
    if (!fs.existsSync(abs)) {
      return { ok: false, reason: `Target workspace lacks required file "${rel}".` };
    }
  }
  return { ok: true };
}

/**
 * Autonomously evaluates all capabilities in `records` against `objective` and `workspaceRoot`
 * at 0 LLM tokens.
 */
export async function selectCapabilityAutonomously({
  objective,
  touchedPaths = [],
  workspaceRoot,
  records = [], // array of UnifiedCapabilityRegistry records
  verifyRecordIntegrityFn, // (record) => { ok, code, reason }
  verifySliceFreshnessFn, // async (record) => sliceReport
  explicitCallArgs = null,
  explicitUserParams = null,
} = {}) {
  const started = performance.now();
  const risk = classifyExecutionRisk({ objective, touchedPaths, actionKind: 'edit' });
  const lowerObjective = String(objective || '').toLowerCase();
  const tokenSet = tokenizePromptConcepts(objective);

  // Fast cosmetic/docs bypass when no capability matches
  const candidates = [];
  const invalidatedMatches = [];

  for (const rec of records) {
    const meta = rec.manifest?.semanticMeta || {};
    const keywords = meta.intentKeywords || meta.tags || [];
    const excluded = meta.excludedConcepts || [];

    if (keywords.length === 0) continue;

    // Gate 1a: Excluded concept near-neighbor veto
    if (excluded.some((ex) => phraseOrTokenMatches(lowerObjective, tokenSet, ex))) {
      continue;
    }

    // Gate 1b: Concept quorum
    const matchedKeywords = keywords.filter((kw) =>
      phraseOrTokenMatches(lowerObjective, tokenSet, kw),
    );
    const requiredQuorum = meta.minKeywordQuorum || Math.min(2, keywords.length);
    if (matchedKeywords.length < requiredQuorum) {
      continue;
    }

    // Gate 2: Parameter extraction & validation BEFORE checking freshness so near-neighbor arity mismatches never trigger false invalidations!
    const capClass = rec.manifest.capabilityClass;
    let extractedExecInput = null;
    if (capClass === CAPABILITY_CLASSES.PURE_KERNEL) {
      const argRes = extractKernelScalarArgs({
        objective,
        explicitArgs: explicitCallArgs,
        paramNames: rec.manifest.params || [],
      });
      if (!argRes.ok) continue;
      extractedExecInput = { callArgs: argRes.args, extractionSource: argRes.source };
    } else {
      const paramRes = extractStructuredParams({
        objective,
        explicitParams: explicitUserParams,
        parameterSchema: meta.parameterSchema || {},
      });
      if (!paramRes.ok) continue;
      extractedExecInput = { userParams: paramRes.params };
    }

    // Gate 3: Repository applicability check
    const appCheck = checkRepoApplicability(workspaceRoot, meta.applicabilityFiles);
    if (!appCheck.ok) {
      continue;
    }

    // Gate 4a: If record was explicitly revoked, record as invalidated candidate (unless a newer active version supersedes it!)
    if (rec.revoked) {
      invalidatedMatches.push({
        record: rec,
        invalidationCode: 'INVALIDATED_REVOKED',
        drifts: [{ dimension: 'revoked', expected: false, actual: rec.revocationReason || true }],
        matchedKeywords,
      });
      continue;
    }

    // Gate 4b: Cryptographic manifest & artifact integrity check
    const integrity = verifyRecordIntegrityFn ? verifyRecordIntegrityFn(rec) : { ok: true };
    if (!integrity.ok) {
      invalidatedMatches.push({
        record: rec,
        invalidationCode: integrity.code || 'INVALIDATED_ARTIFACT_TAMPERED',
        drifts: [{ dimension: 'artifact_integrity', expected: 'valid', actual: integrity.reason }],
        matchedKeywords,
      });
      continue;
    }

    // Gate 4c: Slice-Scoped Semantic Sentinel freshness check
    const sliceReport = verifySliceFreshnessFn
      ? await verifySliceFreshnessFn(rec)
      : { ok: true, assumptionStatus: 'ASSUMPTIONS_HOLD', drifts: [] };

    if (!sliceReport.ok) {
      invalidatedMatches.push({
        record: rec,
        invalidationCode: sliceReport.invalidationCode || 'INVALIDATED_SLICE_DRIFT',
        drifts: sliceReport.drifts,
        matchedKeywords,
      });
      continue;
    }

    const specificityScore =
      matchedKeywords.length * 10 +
      matchedKeywords.reduce((acc, w) => acc + String(w).length, 0);

    candidates.push({
      record: rec,
      matchedKeywords,
      specificityScore,
      extractedExecInput,
      sliceReport,
    });
  }

  // Sort active valid matches by highest specificity, then latest version
  candidates.sort(
    (a, b) =>
      b.specificityScore - a.specificityScore ||
      String(b.record.manifest.version).localeCompare(String(a.record.manifest.version)),
  );

  if (candidates.length > 0) {
    const winner = candidates[0];
    const capClass = winner.record.manifest.capabilityClass;
    const routeName =
      capClass === CAPABILITY_CLASSES.EXO_QUERY
        ? 'EXECUTE_EXO_QUERY'
        : capClass === CAPABILITY_CLASSES.STAGED_ABILITY
          ? 'EXECUTE_STAGED_ABILITY'
          : 'EXECUTE_PURE_KERNEL';

    return {
      route: routeName,
      capabilityClass: capClass,
      selectedKey: winner.record.key,
      capId: winner.record.manifest.capId,
      matchedKeywords: winner.matchedKeywords,
      extractedExecInput: winner.extractedExecInput,
      sentinelStatus: 'ASSUMPTIONS_HOLD',
      riskTier: risk.tier,
      routingTokens: 0,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  // If an intent matched a capability whose slice/integrity was invalidated (and no newer valid version matched),
  // fail closed to INVALIDATED_RESYNTHESIZE (`0` stale runs!)
  const nonRevokedInvalidations = invalidatedMatches.filter(
    (m) => m.invalidationCode !== 'INVALIDATED_REVOKED',
  );
  const chosenInvalidation = nonRevokedInvalidations[0] || invalidatedMatches[0] || null;
  if (chosenInvalidation) {
    return {
      route: 'INVALIDATED_RESYNTHESIZE',
      capabilityClass: chosenInvalidation.record.manifest.capabilityClass,
      invalidatedKey: chosenInvalidation.record.key,
      capId: chosenInvalidation.record.manifest.capId,
      invalidationCode: chosenInvalidation.invalidationCode,
      drifts: chosenInvalidation.drifts,
      matchedKeywords: chosenInvalidation.matchedKeywords,
      sentinelStatus: 'ASSUMPTION_INVALIDATED',
      riskTier: risk.tier,
      routingTokens: 0,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  if (
    risk.tier === 'fast' &&
    /\b(?:typo|readme|comment|spacing|rename\s+label|changelog)\b/i.test(objective)
  ) {
    return {
      route: 'FAST_EPHEMERAL',
      capabilityClass: null,
      selectedKey: null,
      sentinelStatus: 'NOT_APPLICABLE',
      riskTier: 'fast',
      routingTokens: 0,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  return {
    route: 'NOVEL_REASONING',
    capabilityClass: null,
    selectedKey: null,
    sentinelStatus: 'NO_MATCHING_CAPABILITY',
    riskTier: risk.tier,
    routingTokens: 0,
    elapsedMs: Number((performance.now() - started).toFixed(2)),
  };
}
