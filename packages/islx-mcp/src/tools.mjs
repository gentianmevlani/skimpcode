/**
 * 12 High-Signal MCP Tools powered by `@islx/sdk` (`@islx/mcp/tools`).
 *
 * Every tool carries explicit MCP annotations (`readOnlyHint`, `destructiveHint`,
 * `idempotentHint`) and returns both human-scannable Markdown summaries and
 * machine-readable `structuredContent`.
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, sign as signBytes, verify as verifyBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PERMISSION_SCOPE_RANK } from '../../capability-resolver/src/signature.mjs';
import { readWorkspaceCapabilities, saveWorkspaceCapability } from '../../sdk/src/workspace-registry.mjs';
import {
  LIFECYCLE_STATES,
  clearCapabilityQuarantine,
  coordinateStoreRepair,
  inspectStoreLifecycle,
  markCapabilityQuarantined,
} from './lifecycle.mjs';
import { derivePolicyIndexingForCapability, mergePolicyVocabulary } from './policy-indexer.mjs';
import { canonicalPath, workspacePath } from './workspace-path.mjs';
import { applyFix, recallFixes, recordFix } from './fix-memory.mjs';
import { appendLessons, lessonsFor, lessonsFromAttempts, readLedger, renderMatching } from './lessons.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_REPO_ROOT = resolve(HERE, '../../..');
export const SDK_ENTRYPOINT = resolve(DEFAULT_REPO_ROOT, 'packages/sdk/src/index.mjs');
export const GROWTH_PACK_PATH = resolve(DEFAULT_REPO_ROOT, 'packages/ability-pack-growth/manifest.json');
export const GROWTH_ENTRYPOINT = resolve(DEFAULT_REPO_ROOT, 'packages/ability-pack-growth/src/index.mjs');
export const MULTIMODAL_ENTRYPOINT = resolve(DEFAULT_REPO_ROOT, 'packages/multimodal/src/index.mjs');
export const BENCHMARKS_ENTRYPOINT = resolve(DEFAULT_REPO_ROOT, 'packages/benchmarks/src/index.mjs');
const RESOLVER_ENTRYPOINT = resolve(DEFAULT_REPO_ROOT, 'packages/capability-resolver/src/index.mjs');
export const PAGE_KERNEL_ENTRYPOINT = resolve(DEFAULT_REPO_ROOT, 'packages/page-kernel/src/index.mjs');

function jsonSafe(data) {
  return JSON.parse(JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? v.toString(10) : v)));
}

function defaultStarterPack() {
  return {
    schema: 'islx.ability-pack/v1',
    packId: 'workspace-starter',
    namespace: '@islx/workspace-starter',
    name: 'SkimpCode Workspace Starter Pack',
    version: '1.0.0',
    category: 'workspace',
    publisher: { id: 'islx-local', name: 'SkimpCode Local Workspace', signingKeyId: 'workspace-ed25519' },
    defaultPermissionMode: 'read_only',
    requiresApprovalFor: ['production_mutation', 'destructive_change'],
    abilities: [
      {
        id: 'workspace.inspect',
        version: '1.0.0',
        title: 'Inspect Workspace Health & Bindings',
        islBehavior: 'WorkspaceInspect',
        executionMode: 'deterministic',
        permissionScope: 'read_only',
        expectedTokens: 0,
        preconditions: ['target_non_empty'],
        postconditions: ['evidence_hash_present', 'zero_llm_tokens_used'],
        invariants: ['no_external_state_mutation'],
        inputs: ['domain', 'target'],
        outputs: ['status', 'workspace', 'checkedAt', 'evidenceHash'],
      },
      {
        id: 'finance.net-margin',
        version: '1.0.0',
        title: 'Deterministic Net Margin Calculator (Cents)',
        islBehavior: 'FinanceNetMargin',
        executionMode: 'deterministic',
        permissionScope: 'pure',
        expectedTokens: 0,
        preconditions: ['revenueCents >= 0', 'costCents >= 0'],
        postconditions: ['netCents == revenueCents - costCents'],
        invariants: ['exact_integer_arithmetic'],
        inputs: [
          { name: 'revenueCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', required: true },
          { name: 'costCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', required: true },
        ],
        outputs: [
          { name: 'netCents', sort: 'Int', dimension: 'currency_minor', unit: 'cents', required: true },
        ],
      },
    ],
  };
}

function defaultHandlers(workspaceRoot) {
  return {
    // Real analysis on data the caller passes in; refuses with NOT_CONNECTED when there is none.
    ...Object.fromEntries(
      ['audit', 'search', 'claims', 'opportunities', 'report'].map((name) => [
        `growth.${name}`,
        async (input) => {
          const growth = await import(pathToFileURL(GROWTH_ENTRYPOINT).href);
          return growth.runGrowthAbility(`growth.${name}`, input, { repoRoot: workspaceRoot });
        },
      ]),
    ),
    'workspace.inspect': ({ domain = 'local', target = 'workspace' } = {}) => ({
      // Only existence is checked; nothing here can vouch for "healthy".
      status: existsSync(workspaceRoot) ? 'PRESENT' : 'MISSING',
      domain,
      target,
      workspace: workspaceRoot,
      checkedAt: new Date().toISOString(),
      evidenceHash: `ev_ws_${domain}`,
    }),
    'finance.net-margin': ({ revenueCents = 0, costCents = 0 } = {}) => ({
      netCents: Number(revenueCents) - Number(costCents),
      unit: 'cents',
    }),
  };
}

function scopedStateDir(base, workspaceRoot) {
  const id = createHash('sha256').update(workspaceRoot).digest('hex');
  const dir = resolve(base);
  // Desktop passes a pre-scoped directory. Never trust an arbitrary suffix
  // as the workspace identity and never adopt a legacy shared ledger.
  const parent = basename(dir) === id && basename(dirname(dir)) === 'workspaces'
    ? dirname(dirname(dir)) : dir;
  const scoped = join(canonicalPath(parent), 'workspaces', id);
  if (canonicalPath(scoped) !== scoped) throw new Error('MCP state namespace cannot be a symlink.');
  return scoped;
}

function findIslxDir(startDir) {
  let current = resolve(startDir);
  while (true) {
    const candidate = join(current, '.islx');
    if (existsSync(join(candidate, 'config.json'))) {
      return { workspaceRoot: current, islxDir: workspacePath(current, candidate) };
    }
    if (existsSync(join(current, '.git'))) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

function loadWorkspaceKeyPairIfPresent(islxDir) {
  return loadKeyPairIfPresent(workspacePath(islxDir, 'keys/workspace-ed25519.json'));
}

// Persisted state is signed; an ephemeral per-process key makes the next start reject it.
function loadOrCreateStateKeyPair(stateDir) {
  const keyPath = workspacePath(stateDir, 'keys/state-ed25519.json');
  if (!existsSync(keyPath)) {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const keyId = `islx-state-${createHash('sha256').update(publicKeyPem).digest('hex').slice(0, 12)}`;
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
    try {
      writeFileSync(keyPath, `${JSON.stringify({ keyId, publicKeyPem, privateKeyPem }, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
        flag: 'wx',
      });
    } catch (err) {
      if (err.code !== 'EEXIST') throw err; // a concurrent server created it first; use theirs
    }
  }
  return loadKeyPairIfPresent(keyPath);
}

function loadKeyPairIfPresent(keyPath) {
  if (!existsSync(keyPath)) return null;
  const raw = JSON.parse(readFileSync(keyPath, 'utf8'));
  return {
    keyId: raw.keyId,
    publicKeyPem: raw.publicKeyPem,
    privateKeyPem: raw.privateKeyPem,
    publicKey: createPublicKey(raw.publicKeyPem),
    privateKey: createPrivateKey(raw.privateKeyPem),
  };
}

export async function createMcpRuntimeContext({
  workspaceRoot = null,
  stateDir = null,
  fallbackStateDir = null,
  signingKeyPair = null,
  runtime: providedRuntime = null,
  ruleRegistry = null,
  lessonsPath = null,
} = {}) {
  const sdk = await import(pathToFileURL(SDK_ENTRYPOINT).href);
  const resolvedRoot = canonicalPath(workspaceRoot ?? providedRuntime?.workspaceRoot ?? process.cwd());
  if (providedRuntime && canonicalPath(providedRuntime.workspaceRoot) !== resolvedRoot) {
    throw new Error('Provided runtime belongs to another workspace.');
  }
  const located = !providedRuntime && stateDir === null ? findIslxDir(resolvedRoot) : null;
  const effectiveWorkspaceRoot = located ? located.workspaceRoot : resolvedRoot;
  const islxDir = located ? located.islxDir : null;
  const ruleRegistryPath = ruleRegistry ? resolve(ruleRegistry) : workspacePath(effectiveWorkspaceRoot, 'policies/registry.json');

  let effectiveStateDir = stateDir;
  let effectiveKeyPair = signingKeyPair;
  let sentinelPinned = null;

  if (islxDir) {
    const config = JSON.parse(readFileSync(workspacePath(islxDir, 'config.json'), 'utf8'));
    if (effectiveStateDir === null) {
      effectiveStateDir = workspacePath(effectiveWorkspaceRoot, config.stateDir || join(islxDir, 'runtime'));
    }
    if (!effectiveKeyPair) {
      effectiveKeyPair = loadWorkspaceKeyPairIfPresent(islxDir);
    }
    const sentinelPath = workspacePath(islxDir, 'sentinel.json');
    if (existsSync(sentinelPath)) {
      sentinelPinned = JSON.parse(readFileSync(sentinelPath, 'utf8'));
    }
  }

  if (!islxDir && (effectiveStateDir || fallbackStateDir)) {
    effectiveStateDir = scopedStateDir(effectiveStateDir || fallbackStateDir, effectiveWorkspaceRoot);
    mkdirSync(effectiveStateDir, { recursive: true, mode: 0o700 });
  }
  if (!providedRuntime && effectiveStateDir && !effectiveKeyPair) {
    effectiveKeyPair = loadOrCreateStateKeyPair(effectiveStateDir);
  }
  const crystallizedDir = islxDir || effectiveStateDir;

  // Bind the running implementation to the exact proof loaded by this process.
  const loadedProofs = new Map();
  let runtime = providedRuntime;
  if (!runtime) {
    const studio3dEntry = resolve(DEFAULT_REPO_ROOT, 'packages/ability-pack-3d-studio/src/index.mjs');
    const ecosystemOptions = existsSync(studio3dEntry)
      ? { packPaths: { studio3dEntry } }
      : undefined;
    runtime = await sdk.ISLX.create({
      workspaceRoot: effectiveWorkspaceRoot,
      stateDir: effectiveStateDir,
      signingKeyPair: effectiveKeyPair,
      loadEcosystem: true,
      ...(ecosystemOptions ? { ecosystemOptions } : {}),
      authority: { scope: 'read_only', actor: 'islx-mcp' },
    });
    const handlers = defaultHandlers(effectiveWorkspaceRoot);
    const packsIndexPath = islxDir ? workspacePath(islxDir, 'packs.json') : null;
    if (packsIndexPath && existsSync(packsIndexPath)) {
      const idx = JSON.parse(readFileSync(packsIndexPath, 'utf8'));
      for (const p of idx.packs || []) {
        if (existsSync(p)) {
          runtime.capabilities.registerPack(p, { handlers });
        }
      }
    } else {
      runtime.capabilities.registerPack(defaultStarterPack(), { handlers });
      if (existsSync(GROWTH_PACK_PATH)) {
        runtime.capabilities.registerPack(GROWTH_PACK_PATH, { handlers });
      }
    }

    if (existsSync(PAGE_KERNEL_ENTRYPOINT)) {
      const pkMod = await import(pathToFileURL(PAGE_KERNEL_ENTRYPOINT).href);
      if (typeof pkMod.registerPageKernelPack === 'function') {
        pkMod.registerPageKernelPack(runtime);
      }
    }

    const rehydrateRegistry = readRuleRegistry({ ruleRegistryPath });
    if (crystallizedDir && runtime.compoundingEngine) {
      const savedItems = readWorkspaceCapabilities(crystallizedDir);
      const reserved = new Set(runtime.capabilities.list().map(c => c.capabilityId));
      for (const item of savedItems) {
        if (reserved.has(item.capId) || !storedProofHolds(item, runtime.signingKeyPair)) continue;
        const paramNames = (/function\s*[\w$]*\s*\(([^)]*)\)/.exec(item.agentJsCode || '')?.[1] || '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const policyIdx = await derivePolicyIndexingForCapability({
          workspaceRoot: effectiveWorkspaceRoot,
          registry: rehydrateRegistry,
          item,
          paramNames,
        });
        const {
          triggerPhrases: mergedTriggers,
          domainFacets: mergedFacets,
          excludedConcepts: mergedExcluded,
        } = await mergePolicyVocabulary(item, policyIdx);
        const mergedCues = mergeInputCueMaps(policyIdx.inputCues, item.inputCues);
        const restored = await runtime.compoundingEngine.captureAndPromoteJs({
          capId: item.capId,
          version: item.version || null,
          agentJsCode: item.agentJsCode,
          normativeContract: item.normativeContract,
          title: item.title || null,
          summary: item.summary || null,
          domainFacets: mergedFacets.length ? mergedFacets : undefined,
          entityTargets: item.entityTargets || undefined,
          actionVerbs: item.actionVerbs || undefined,
          triggerPhrases: mergedTriggers.length ? mergedTriggers : undefined,
          excludedConcepts: mergedExcluded.length ? mergedExcluded : undefined,
          originKeyId: item.originKeyId || null,
          deps: sealableDeps(item.depSources || [], runtime.signingKeyPair || effectiveKeyPair),
          ruleBindings: item.ruleBindings || null,
          composedOf: (item.depSources || []).map((d) => d.capId),
          inputCues: withPartCues(mergedCues, (item.depSources || []).map((d) => d.capId), savedItems, runtime.resolver),
          inferBounds: false,
          rehydrate: true,
          expectedHorizonRuns: 3,
        });
        if (restored?.ok && restored.promoted) loadedProofs.set(item.capId, item.proofReceipt.signature);
      }
    }

    const authEntries = runtime.authorityEngine?.ledger?.entries;
    if (Array.isArray(authEntries)) {
      for (const entry of authEntries) {
        if (entry?.kind === 'revoke' && entry.targetId) {
          runtime.resolver.revoke(entry.targetId);
          for (const dep of dependentsOf(readMcpCrystallizedItems(crystallizedDir), entry.targetId)) runtime.resolver.revoke(dep);
        }
      }
    }
  }

  return {
    sdk,
    runtime,
    workspaceRoot: effectiveWorkspaceRoot,
    islxDir,
    crystallizedDir,
    ruleRegistryPath,
    sentinelPinned: sentinelPinned || runtime.authorityEngine.captureWorkspaceBindings(),
    lessonsPath: lessonsPath ? resolve(lessonsPath) : null,
    _recentExecutions: [],
    _loadedProofs: loadedProofs,
  };
}

// Keeps this session's crystallize attempts per capability; a promotion turns the declines before it into lessons.
// A capId renamed right after a decline continues that decline's chain.
export function recordCrystallizeAttempt(ctx, attempt) {
  if (!ctx?.lessonsPath) return;
  const chains = (ctx._crystallizeAttempts ||= new Map());
  let chain = chains.get(attempt.capId);
  const prevId = ctx._lastCrystallizeCapId;
  if (!chain && prevId && prevId !== attempt.capId && chains.get(prevId)?.at(-1)?.promoted === false) {
    chain = chains.get(prevId);
    chains.delete(prevId);
  }
  chain = [...(chain || []), attempt].slice(-6);
  ctx._lastCrystallizeCapId = attempt.capId;
  if (attempt.promoted) {
    appendLessons(ctx.lessonsPath, lessonsFromAttempts(chain));
    chains.delete(attempt.capId);
  } else {
    chains.set(attempt.capId, chain);
  }
}
// A stored capability is called from new code by its capId with every non-identifier character as `_`.
const jsNameOf = (capId) => String(capId).replace(/[^A-Za-z0-9_]/g, '_');
const fnNameOf = (src) => /function\s+([A-Za-z_$][\w$]*)/.exec(String(src))?.[1] ?? null;

/**
 * Stored capabilities `agentJsCode` may call, with each one's own pinned dependencies. A composite keeps the
 * sources it was proven with (`depSources`), so re-crystallizing a part later never changes it.
 */
// Sealing trusts a stored capability's contract only under a receipt this workspace's key signed when it proved
// that contract (inferred bounds included) for exactly that source, its pinned dependencies and these semantics.
// Anything else (no receipt, another key, edited source/contract/pins, older semantics) is inlined and re-proven.
const SEALING_SEMANTICS = 'islx-sealed/v2: i64 two-complement, truncating division, integer JS-number inputs, bounded-loop-interval-slicing';
const sha256Hex = (s) => createHash('sha256').update(String(s)).digest('hex');
const stableJson = (v) =>
  Array.isArray(v)
    ? `[${v.map(stableJson).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`
      : JSON.stringify(v ?? null);
const pinsOf = (depSources) => (depSources || []).map((d) => [d.jsName, sha256Hex(d.sourceText)]).sort((a, b) => a[0].localeCompare(b[0]));

function receiptBody({ capId, sourceText, contract, pinnedDeps, ruleBindings = null }) {
  return {
    schema: 'islx.proof-receipt/v1',
    semantics: SEALING_SEMANTICS,
    capId,
    sourceSha256: sha256Hex(sourceText),
    contractSha256: sha256Hex(stableJson(contract)),
    depsSha256: sha256Hex(stableJson(pinnedDeps || [])),
    // Only when present, so receipts of capabilities without rule bindings are unchanged.
    ...(ruleBindings && Object.keys(ruleBindings).length ? { rulesSha256: sha256Hex(stableJson(ruleBindings)) } : {}),
  };
}

function signReceipt(body, keyPair) {
  if (!keyPair?.privateKey) return null;
  return { ...body, keyId: keyPair.keyId, signature: signBytes(null, Buffer.from(stableJson(body)), keyPair.privateKey).toString('base64') };
}

function receiptHolds(entry, keyPair) {
  const r = entry?.receipt;
  if (!r || !keyPair?.publicKey || r.keyId !== keyPair.keyId || typeof r.signature !== 'string') return false;
  const { keyId, signature, ...signed } = r;
  const expected = receiptBody({ capId: entry.capId, sourceText: entry.sourceText, contract: entry.contract, pinnedDeps: entry.pinnedDeps, ruleBindings: entry.ruleBindings });
  if (stableJson(signed) !== stableJson(expected)) return false;
  try {
    return verifyBytes(null, Buffer.from(stableJson(signed)), keyPair.publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/**
 * Keeps `contract` only on dependencies whose receipt holds and whose own pinned dependencies are exactly the sources
 * that will run; the engine seals only dependencies with a contract and inlines the rest.
 */
function sealableDeps(deps, keyPair) {
  const sourceSha = new Map(deps.map((d) => [d.jsName, sha256Hex(d.sourceText)]));
  return deps.map((d) => {
    const pinsMatch = (d.pinnedDeps || []).every(([j, h]) => sourceSha.get(j) === h);
    if (d.contract && pinsMatch && receiptHolds(d, keyPair)) return d;
    const { contract, ...unsealed } = d;
    return unsealed;
  });
}

// The contract callers may rely on: the stated one plus the result bounds proven when the capability was crystallized.
function mergeInputCueMaps(baseCues, overrideCues) {
  if (!baseCues && !overrideCues) return null;
  const out = {};
  for (const src of [baseCues, overrideCues]) {
    if (!src || typeof src !== 'object') continue;
    for (const [port, val] of Object.entries(src)) {
      if (Array.isArray(val)) {
        out[port] = Array.isArray(out[port]) ? [...new Set([...out[port], ...val])] : [...val];
      } else if (val && typeof val === 'object') {
        out[port] = out[port] && typeof out[port] === 'object' && !Array.isArray(out[port]) ? { ...out[port], ...val } : { ...val };
      }
    }
  }
  return Object.keys(out).length ? out : null;
}

/**
 * A composite's parameter takes the cue words and non-conflicting mode-word maps of the same-named
 * parameter of each stored part it calls: a composite whose parameter feeds a stored dependency
 * inherits that dependency's declared and policy-derived unit/mode cues.
 */
function withPartCues(inputCues, partCapIds, items, resolver = null) {
  let out = inputCues ? { ...inputCues } : null;
  for (const id of partCapIds) {
    const part = items.find((it) => it.capId === id);
    if (part?.inputCues) {
      out = mergeInputCueMaps(part.inputCues, out);
    }
    const versions = resolver?.byCapabilityId?.get?.(id);
    const sig = versions?.[versions.length - 1];
    if (sig?.typedInputs?.length) {
      const sigCues = {};
      for (const p of sig.typedInputs) {
        if (p.values && Object.keys(p.values).length > 0) sigCues[p.name] = { ...p.values };
        else if (Array.isArray(p.cues) && p.cues.length > 0) sigCues[p.name] = [...p.cues];
      }
      if (Object.keys(sigCues).length > 0) {
        out = mergeInputCueMaps(sigCues, out);
      }
    }
  }
  return out && Object.keys(out).length ? out : null;
}

/**
 * Each stored capability's `domainNouns`: its own, plus those every part it calls agrees on. A part that declared
 * none is skipped, so a composite still inherits the categories declared on one leaf alone; parts that declared
 * different lists contribute only what they share, so no part's exemption is widened by another's list.
 */
function domainNounsByCapId(items) {
  const own = new Map(items.map((it) => [it.capId, (it.domainNouns || []).map((n) => String(n).toLowerCase().trim()).filter(Boolean)]));
  const out = new Map();
  for (const it of items) {
    const lists = (it.depSources || []).map((d) => own.get(d.capId) || []).filter((l) => l.length);
    const shared = lists.length ? lists.reduce((a, l) => a.filter((n) => l.includes(n))) : [];
    const nouns = [...new Set([...(own.get(it.capId) || []), ...shared])];
    if (nouns.length) out.set(it.capId, nouns);
  }
  return out;
}

function explainRefusal(promo) {
  const parts = [
    ...(promo.unsupportedReasons || []).map((r) => r.message),
    ...(promo.counterexamples || []).map((c) => `${c.title} fails for ${JSON.stringify(jsonSafe(c.counterexample))}`),
    ...(promo.loopholes || []).map((l) => (typeof l === 'string' ? l : l.message || JSON.stringify(l))),
    ...(promo.errors || []).map((e) => (typeof e === 'string' ? e : e.message || JSON.stringify(e))),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join('; ') : null;
}

function declineDetail(promo) {
  const explained = explainRefusal(promo);
  if (explained) return explained;
  const { ok, promoted, code, reason, ...rest } = promo;
  const text = JSON.stringify(jsonSafe(rest));
  return text === '{}' ? 'no detail from the engine' : text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

function sealedContractOf(it) {
  const c = it.normativeContract;
  if (!c || typeof c !== 'object' || !it.inferredPostconditions?.length) return c;
  return { ...c, postconditions: [...(c.postconditions || []), ...it.inferredPostconditions] };
}

function storedDepsFor(agentJsCode, items, selfCapId) {
  const byJs = new Map(items.filter((it) => it.capId !== selfCapId && it.agentJsCode).map((it) => [jsNameOf(it.capId), it]));
  const deps = new Map();
  for (const [, name] of String(agentJsCode).matchAll(/([A-Za-z_$][\w$]*)\s*\(/g)) {
    const it = byJs.get(name);
    if (!it) continue;
    const self = {
      jsName: name,
      capId: it.capId,
      fnName: fnNameOf(it.agentJsCode),
      sourceText: it.agentJsCode,
      contract: sealedContractOf(it),
      receipt: it.proofReceipt || null,
      pinnedDeps: pinsOf(it.depSources),
      ...(it.ruleBindings ? { ruleBindings: it.ruleBindings } : {}),
    };
    for (const d of [...(it.depSources || []), self]) {
      const prev = deps.get(d.jsName);
      const contractsDiffer = prev?.contract && d.contract && JSON.stringify(prev.contract) !== JSON.stringify(d.contract);
      if (prev && (prev.sourceText !== d.sourceText || contractsDiffer)) return { conflict: d.jsName };
      deps.set(d.jsName, d);
    }
  }
  return { deps: [...deps.values()] };
}

/** Stored capabilities that run a pinned copy of `capId` (depSources is already transitive). */
function dependentsOf(items, capId) {
  return items.filter((it) => (it.depSources || []).some((d) => d.capId === capId)).map((it) => it.capId);
}

// Registry IO (symlink refusal, atomic writes) lives in sdk/src/workspace-registry.mjs.
const readMcpCrystallizedItems = (dir) => readWorkspaceCapabilities(dir);

/**
 * The workspace rule registry ({ rules: { "R-TON": { version, sources, title } } }), read fresh on every call so a
 * rule change applies at once. Null when there is none; a registry that exists but does not parse is an error, so
 * rule-pinned capabilities fail closed instead of running unchecked.
 */
function readRuleRegistry(ctx) {
  const path = ctx?.ruleRegistryPath;
  if (!path || !existsSync(path)) return null;
  try {
    const rules = JSON.parse(readFileSync(path, 'utf8'))?.rules;
    return rules && typeof rules === 'object' ? { path, rules } : { path, rules: null, error: 'no "rules" object' };
  } catch (e) {
    return { path, rules: null, error: e.message };
  }
}

const liveRuleVersions = (registry) =>
  registry?.rules ? Object.fromEntries(Object.entries(registry.rules).map(([id, r]) => [id, String(r?.version ?? '')])) : null;

/**
 * Rule bindings frozen onto a capability at crystallization: the registry's current version of each rule its own body
 * implements, plus the bindings each stored dependency was frozen with. Declines when a rule is unknown, a dependency
 * is already stale (re-crystallize it first), or two dependencies were pinned to different versions of one rule.
 */
function stampRuleBindings({ ruleIds, deps, registry }) {
  const own = [...new Set((ruleIds || []).map(String))];
  const inherited = deps.filter((d) => d.ruleBindings);
  if (!own.length && !inherited.length) return { ok: true, bindings: null, own };
  if (!registry?.rules) {
    return { ok: false, code: 'RULE_REGISTRY_UNAVAILABLE', reason: registry?.error ? `rule registry ${registry.path} is unreadable (${registry.error})` : `no rule registry at ${registry?.path ?? '<unset>'}` };
  }
  const live = liveRuleVersions(registry);
  const unknown = own.filter((id) => !(id in live));
  if (unknown.length) return { ok: false, code: 'UNKNOWN_RULE_ID', reason: `not in the rule registry: ${unknown.join(', ')} (known: ${Object.keys(live).join(', ')})` };
  const bindings = Object.fromEntries(own.map((id) => [id, live[id]]));
  for (const d of inherited) {
    for (const [id, v] of Object.entries(d.ruleBindings)) {
      if (live[id] !== v) {
        return { ok: false, code: 'DEPENDENCY_RULES_STALE', reason: `stored \`${d.capId}\` was proven under ${id} ${v}, but the registry now has ${live[id] ?? 'no such rule'}; re-crystallize \`${d.capId}\` (same capId) first` };
      }
      bindings[id] = v;
    }
  }
  return { ok: true, bindings, own };
}

/**
 * Things a promoted capability is missing for plain-request reuse: no rule pins while a registry exists, and, on a
 * multi-input function, parameters a request cannot name (no unit or word in the name, no inputCues).
 */
function crystallizeWarnings(promo, rules, args, registry, { portNameWords, portValueWords, knownQuantityUnit }) {
  const out = [];
  if (!rules.bindings && registry?.rules) out.push('No ruleIds: registry rule changes will never mark this capability stale.');
  const params = promo.params || [];
  if (params.length > 1) {
    // ponytail: a port name word of 3+ letters counts as nameable; a generic name like `value1` slips through.
    const nameable = (p) =>
      args.inputCues?.[p] ||
      Object.keys(portValueWords({ name: p })).length ||
      portNameWords(p).some((w) => knownQuantityUnit(w) || w.length >= 3);
    const vague = params.filter((p) => !nameable(p));
    if (vague.length) out.push(`Parameters ${vague.join(', ')} have no words a request could use; pass inputCues, or requests must give inputs explicitly.`);
  }
  return out;
}

/** Explains a stale capability with retained source, contract, rule sources, and fresh/stale parts. */
function staleRepairHint(ctx, capId, staleRules) {
  const registry = readRuleRegistry(ctx);
  const live = liveRuleVersions(registry) || {};
  const items = readMcpCrystallizedItems(ctx.crystallizedDir);
  const item = items.find((it) => it.capId === capId);
  const moved = staleRules
    .map((r) => `${r.ruleId} ${r.pinned} -> ${r.live}${registry?.rules?.[r.ruleId]?.sources ? ` (sources: ${registry.rules[r.ruleId].sources.join(', ')})` : ''}`)
    .join('; ');
  const isFresh = (it) => Object.entries(it?.ruleBindings || {}).every(([id, v]) => live[id] === v);
  const parts = [...new Set((item?.depSources || []).map((d) => d.capId))];
  const fresh = parts.filter((id) => isFresh(items.find((it) => it.capId === id)));
  const staleParts = parts.filter((id) => !fresh.includes(id));
  const sourceBlock = item?.agentJsCode ? ` Stored source: \`${item.agentJsCode}\`.` : '';
  const contractBlock = item?.normativeContract ? ` Stored contract: \`${JSON.stringify(item.normativeContract)}\`.` : '';
  return [
    `Rule changed: ${moved}.`,
    staleParts.length ? `Re-crystallize these stale parts first (same capIds): ${staleParts.join(', ')}.` : '',
    fresh.length ? `Still fresh, call them unchanged: ${fresh.join(', ')}.` : '',
    `Then re-crystallize \`${capId}\` (same capId) with ruleIds ${JSON.stringify(item?.ruleIds || [])}; the new version supersedes the stale one.`,
    sourceBlock,
    contractBlock,
  ].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// Stored-capability catalog: what this agent crystallized earlier, described by contract and ports,
// so a later session can pick one by ID instead of relying on lexical resolution of a paraphrase.
// ---------------------------------------------------------------------------

const oneLine = (s, max = 140) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

// Integer bounds per input from simple preconditions ("input.x >= 0", "input.x < 100").
function inputBounds(preconditions = []) {
  const bounds = {};
  for (const clause of preconditions) {
    const m = /^\s*input\.([A-Za-z_$][\w$]*)\s*(>=|<=|>|<)\s*(-?\d+)\s*$/.exec(String(clause));
    if (!m) continue;
    const [, name, op, raw] = m;
    const n = Number(raw);
    const b = (bounds[name] ||= {});
    if (op === '>=') b.lo = Math.max(b.lo ?? -Infinity, n);
    if (op === '>') b.lo = Math.max(b.lo ?? -Infinity, n + 1);
    if (op === '<=') b.hi = Math.min(b.hi ?? Infinity, n);
    if (op === '<') b.hi = Math.min(b.hi ?? Infinity, n - 1);
  }
  return bounds;
}

function sampleValue({ lo = -Infinity, hi = Infinity } = {}) {
  const pick = [1000, 50, 10, 2, 1, 0].find((v) => v >= lo && v <= hi);
  return pick ?? (Number.isFinite(lo) ? lo : hi);
}

// ponytail: polarity = sign(output - first input) at one in-domain sample; upgrade to contract-level
// monotonicity if siblings whose output is not comparable to an input start showing up.
async function samplePolarity(sig, bounds) {
  const ref = sig.typedInputs[0]?.name;
  if (!ref || typeof sig.invokeFn !== 'function' || sig.permissionScope !== 'pure') return null;
  const sample = Object.fromEntries(sig.typedInputs.map((i) => [i.name, sampleValue(bounds[i.name])]));
  try {
    const out = await sig.invokeFn(sample);
    const value = Number(out?.result);
    if (!out?.ok || !Number.isFinite(value)) return null;
    return { sample, output: value, sign: Math.sign(value - sample[ref]) };
  } catch {
    return null;
  }
}

const tokenize = (s) =>
  String(s || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .match(/[a-z0-9]+/g)
    ?.map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)) || [];

/**
 * Crystallized capabilities with ports, a one-line contract summary, and sibling groups:
 * capabilities with the same port signature whose output moves in a different direction.
 * Cached on the context; dropped whenever the persisted index changes.
 */
export async function storedCapabilityCatalog(ctx) {
  if (!ctx) return [];
  if (!ctx._catalogPromise) {
    ctx._catalogPromise = (async () => {
      const items = readMcpCrystallizedItems(ctx.crystallizedDir);
      const localKeyId = ctx.runtime?.signingKeyPair?.keyId || null;
      const entries = [];
      for (const it of items) {
        const versions = ctx.runtime?.resolver?.byCapabilityId?.get(it.capId) || [];
        const sig = versions[versions.length - 1];
        if (!sig) continue;
        const bounds = inputBounds(sig.preconditions || it.normativeContract?.preconditions || []);
        const inputs = sig.typedInputs.map((i) => i.name);
        const range = (n) => (bounds[n] && Number.isFinite(bounds[n].lo) && Number.isFinite(bounds[n].hi) ? ` ${bounds[n].lo}..${bounds[n].hi}` : '');
        entries.push({
          capabilityId: it.capId,
          summary: oneLine(it.summary || it.title || it.capId),
          ports: `(${sig.typedInputs.map((i) => `${i.name}${range(i.name)}`).join(', ')}) -> ${sig.typedOutputs.map((o) => o.sort).join(', ') || 'value'}`,
          inputs,
          portKey: `${sig.typedInputs.map((i) => `${i.name}:${i.sort}`).sort().join(',')}->${sig.typedOutputs.map((o) => o.sort).join(',')}`,
          // Pulled from the Commons: a remote publisher wrote this text, so it never goes into server instructions.
          local: !it.originKeyId || it.originKeyId === localKeyId,
          tokens: new Set(tokenize(`${it.capId} ${it.title || ''} ${it.summary || ''} ${inputs.join(' ')}`)),
          polarity: await samplePolarity(sig, bounds),
        });
      }
      for (const e of entries) {
        e.siblings = entries
          .filter((o) => o !== e && o.portKey === e.portKey && e.polarity && o.polarity && o.polarity.sign !== e.polarity.sign)
          .map((o) => o.capabilityId);
      }
      return entries.reverse(); // newest first
    })();
  }
  return ctx._catalogPromise;
}

function invalidateCatalog(ctx) {
  if (ctx) ctx._catalogPromise = null;
}

const describeSample = (e) =>
  e.polarity ? `${Object.entries(e.polarity.sample).map(([k, v]) => `${k}=${v}`).join(', ')} -> ${e.polarity.output}` : null;

// Sibling lists grow with the store; show a few and count the rest so resolve output stays bounded.
const SHOWN_SIBLINGS = 3;

const publicCandidate = (e) => ({
  capabilityId: e.capabilityId,
  summary: e.summary,
  ports: e.ports,
  ...(e.siblings.length
    ? {
        sameInputsDifferentDirection: e.siblings.slice(0, SHOWN_SIBLINGS),
        ...(e.siblings.length > SHOWN_SIBLINGS ? { sameInputsDifferentDirectionCount: e.siblings.length } : {}),
        sample: describeSample(e),
      }
    : {}),
});

// Abstentions about matching (not authority, domain, safety, or staleness) get a candidate list.
const CANDIDATE_ON_CODES = new Set([
  'NO_CAPABILITY_CANDIDATE',
  'LOW_CONFIDENCE_ABSTENTION',
  'AMBIGUOUS_CONTRASTIVE_MARGIN',
  'UNEXPLAINED_REQUEST_TERMS',
  'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT',
  'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
  'MISSING_REQUIRED_TYPED_INPUT',
  'INPUT_SORT_MISMATCH',
  'INPUT_DIMENSION_MISMATCH',
  'INPUT_UNIT_MISMATCH',
]);

/**
 * Up to `limit` stored capabilities for an intent the resolver did not settle, ranked by word overlap
 * with the intent and by input names matching ports. Fail-closed: when a top-ranked candidate has a
 * sibling with the same ports that moves the result in a different direction, the decision is CLARIFY.
 * ponytail: lexical ranking, the agent does the semantic pick; add embeddings when stores reach hundreds.
 */
export async function suggestStoredCandidates(ctx, { intent = '', inputs = null, code = null, limit = 8 } = {}) {
  if (code && !CANDIDATE_ON_CODES.has(code)) return { decision: null, candidates: [] };
  const catalog = await storedCapabilityCatalog(ctx);
  if (catalog.length === 0) return { decision: null, candidates: [] };
  const words = new Set(tokenize(intent));
  const keys = new Set(inputs && typeof inputs === 'object' ? Object.keys(inputs) : []);
  const ranked = catalog
    .map((e, i) => ({ e, i, score: [...e.tokens].filter((w) => words.has(w)).length + 2 * e.inputs.filter((n) => keys.has(n)).length }))
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const top = ranked[0].score;
  const ambiguous = top > 0 ? ranked.find((r) => r.score === top && r.e.siblings.length)?.e : null;
  if (ambiguous) {
    const group = [ambiguous, ...catalog.filter((e) => ambiguous.siblings.includes(e.capabilityId))];
    const rest = ranked.map((r) => r.e).filter((e) => !group.includes(e));
    const shown = group.slice(0, SHOWN_SIBLINGS);
    const more = group.length > shown.length ? ` and ${group.length - shown.length} more` : '';
    return {
      decision: 'CLARIFY',
      code: 'SIBLING_POLARITY_AMBIGUITY',
      reason: `${shown.map((e) => `\`${e.capabilityId}\``).join(' and ')}${more} take the same inputs but move the result in different directions (${shown.map((e) => `${e.capabilityId}: ${describeSample(e)}`).join('; ')}). Run one only if the request states which; otherwise ask the user.`,
      candidates: [...group, ...rest].slice(0, limit).map(publicCandidate),
    };
  }
  return { decision: 'CANDIDATES', code: null, reason: null, candidates: ranked.slice(0, limit).map((r) => publicCandidate(r.e)) };
}

function candidatesMarkdown(sugg) {
  if (!sugg.candidates.length) return '';
  const head =
    sugg.decision === 'CLARIFY'
      ? `- **CLARIFY**: ${sugg.reason}\n- **Candidates**:`
      : '- **Stored capabilities** (if one does exactly this task, call islx_run with its capabilityId and inputs by these names):';
  return `${head}\n${sugg.candidates.map((c) => `  - \`${c.capabilityId}\`${c.ports} — ${c.summary}`).join('\n')}`;
}

const INSTRUCTIONS_HEAD = [
  'SkimpCode runs verified functions saved in earlier sessions: exact integer results, 0 model tokens, a signed receipt.',
  '- Before working a calculation out yourself, even simple arithmetic, call islx_run {request} with the task as asked: it runs a stored capability that fits and returns the result. If one below does the task, islx_run {capabilityId, inputs} with the input names shown.',
  '- If islx_run does not run, it says why and lists candidates. On CLARIFY, run one only if the request says which; otherwise ask the user.',
  '- None fits and a pure integer calculation will recur? Prove, save, and run it in one call with islx_crystallize_js {capId: "domain.verb_noun", agentJsCode, normativeContract: {preconditions: ["input.x >= 0"], postconditions: ["result.value >= 0"]}, inputs}, contract written from the requirement, not from your code. Bounded for (let i = 0; i < N; i++) loops with break/continue are supported. Never save code that does I/O, reads time or randomness, or touches secrets.',
].join('\n');

const COMPOSE_LINE =
  '- New code for islx_crystallize_js may call a stored capability as a plain function: dots become underscores, arguments in the order shown (`shipping.charge(weight, km)` is `shipping_charge(weight, km)`). Each call must meet that capability\'s preconditions.';

/** Server instructions sent at initialize: the reuse-first loop plus a short index of local stored capabilities. */
export async function buildServerInstructions(ctx, { maxChars = 1900 } = {}) {
  const local = (await storedCapabilityCatalog(ctx)).filter((e) => e.local);
  if (local.length === 0) return `${INSTRUCTIONS_HEAD}\nStored capabilities: none yet.`;
  const lines = [];
  let used = INSTRUCTIONS_HEAD.length + COMPOSE_LINE.length + 40;
  for (const [i, e] of local.entries()) {
    const sib = e.siblings.length ? ` [same inputs as ${e.siblings.join(', ')}, different direction]` : '';
    const line = `- ${e.capabilityId}${e.ports}: ${e.summary}${sib}`;
    if (used + line.length + 60 > maxChars) {
      lines.push(`- …${local.length - i} more: islx_run {request} searches them.`);
      break;
    }
    lines.push(line);
    used += line.length + 1;
  }
  return `${INSTRUCTIONS_HEAD}\n${COMPOSE_LINE}\nStored capabilities:\n${lines.join('\n')}`;
}

// Shortlist shown when islx_run does not execute: enough to pick from, small enough to stay out of the way.
const RUN_SHORTLIST = 5;

// Direct islx_execute calls bypass the natural-language eligibility gate.
// They still must honor quarantine, current policy and workspace ownership.
function storedExecutionRefusal(ctx, request) {
  const items = readMcpCrystallizedItems(ctx.crystallizedDir);
  if (!items.length && !ctx._loadedProofs?.size) return null;
  const plan = ctx.runtime.capabilities.resolve(request);
  const selected = new Set([request.capabilityId, plan.capability?.capabilityId,
    ...(plan.executionPlan?.steps || []).map(step => step.capabilityId)]);
  const stored = items.filter(item => selected.has(item.capId));
  // Revoking a record, removing its signature or replacing it with another valid
  // version on disk must also stop direct calls against an older warm resolver.
  const invalid = { code: 'INVALID_WORKSPACE_PROOF', reason: 'The stored proof is missing or changed. Verify the capability again.' };
  for (const id of selected) {
    if (!ctx._loadedProofs?.has(id)) continue;
    if (!stored.some(item => item.capId === id)) return invalid;
  }
  if (!stored.length) return null;
  for (const item of stored) {
    const pinned = ctx._loadedProofs?.get(item.capId);
    if (!pinned) return invalid;
    if (item.proofReceipt) {
      if (pinned !== item.proofReceipt.signature || !storedProofHolds(item, ctx.runtime.signingKeyPair)) return invalid;
    } else if (pinned !== commonsSessionPin(item)) return invalid;
  }
  const lifecycle = inspectStoreLifecycle(ctx);
  if (lifecycle.quarantined.some(item => selected.has(item.capId))) {
    return { code: 'CAPABILITY_QUARANTINED', reason: 'A selected capability is quarantined.' };
  }
  if (lifecycle.staleQueue.some(item => selected.has(item.capId))) {
    return { code: 'INSTITUTIONAL_RULE_VERSION_STALE', reason: 'A selected capability needs updated rules or dependencies.' };
  }
  return null;
}

// Pin the result to this invocation before returning it to an agent or counting follow-ups.
async function executeChecked(ctx, request) {
  const { runtime, sdk } = ctx;
  const bound = { ...request, targetEntity: ['execution', randomUUID()] };
  const refusal = storedExecutionRefusal(ctx, request);
  const result = refusal ? null : await runtime.execute(bound);
  const digests = refusal ? null : await sdk.digestExecution({ inputs: bound.inputs, output: result.output, stepOutputs: result.stepOutputs });
  const verification = refusal ? { valid: false, ...refusal } : sdk.verifyExecutionResult(runtime, result, bound, digests);
  if (!verification.valid) {
    return {
      ok: false, status: 'UNVERIFIED', decision: 'ABSTAIN', code: verification.code, reason: verification.reason,
      output: null, stepOutputs: null, receipt: null, receiptVerification: verification, verifiedReuse: false,
    };
  }
  const core = result.receipt.core;
  const verifiedReuse = result.ok && core.status === 'EXECUTED' && Boolean(core.capabilityId) &&
    core.metrics.deterministic === true && core.metrics.modelInvoked === false && core.metrics.tokensUsed === 0 &&
    sdk.hasVerifiedStepAssurance(core.assuranceTier);
  return { ...result, receiptVerification: verification, verifiedReuse };
}

function rememberExecution(ctx, result) {
  if (!result.verifiedReuse || !Array.isArray(ctx._recentExecutions)) return;
  ctx._recentExecutions.push({
    receiptId: result.receipt.receiptId, capabilityId: result.receipt.core.capabilityId, timestampMs: Date.now(),
  });
  if (ctx._recentExecutions.length > 32) ctx._recentExecutions.shift();
}

/**
 * Project Zero Trip: resolve a request, pass all five eligibility gates (identity, parameters,
 * preconditions, authority + proof receipt, institutional rule versions), then execute. Never runs on
 * similarity alone; anything short of a clean pass returns the decision and a bounded shortlist.
 * `path` says how the result was reached: 'zero_model' (routeBeforeModel, no model call),
 * 'one_tool_call' (islx_run), or 'discovery_needed' (nothing ran).
 */
async function runRequest(ctx, args, { zeroModel = false } = {}) {
  if (canonicalPath(ctx.runtime.workspaceRoot) !== ctx.workspaceRoot) {
    return { ok: false, executed: false, decision: 'ABSTAIN', code: 'WORKSPACE_CHANGED',
      reason: 'Runtime workspace changed.', candidates: [], verifiedReuse: false };
  }
  ctx.runtime.resolver.domainNounsByCapId = domainNounsByCapId(readMcpCrystallizedItems(ctx.crystallizedDir));
  const { runtime, sdk } = ctx;
  const { validateExecutionEligibility, bindParametersToSignature } = await import(pathToFileURL(RESOLVER_ENTRYPOINT).href);
  const request = String(args.request || '');
  const authority = executionAuthority(runtime, args);
  const resolveWith = (inputs, capabilityId = args.capabilityId || null, versionRange = '*') =>
    runtime.capabilities.resolve({ intent: request, capabilityId, versionRange, inputs, domain: args.domain || null, authority });
  let resolution = resolveWith(args.inputs || null);
  // The resolver matched a capability and objected only to missing inputs (so ranking, margin, modifier and
  // residue checks already passed): bind the request's numbers to that capability's ports, then resolve it again,
  // pinned, so the remaining checks run on the bound call. Not re-ranked: port names we bound would lend a
  // sibling sharing them (a composite over this part) a typed-I/O bonus it did not earn from the request.
  const miss = resolution.nearMisses?.[0];
  if (!resolution.ok && resolution.code === 'MISSING_REQUIRED_TYPED_INPUT' && miss?.rejectedBy === resolution.code) {
    const sig = (runtime.resolver.byCapabilityId.get(miss.capabilityId) || []).find((s) => s.version === miss.version);
    const bound = sig ? bindParametersToSignature(sig, { rawPrompt: request, explicitInputs: args.inputs || null }) : null;
    if (bound?.ok) {
      const ranked = { confidence: resolution.confidence, contrastiveMargin: resolution.contrastiveMargin };
      const pinned = resolveWith(bound.boundInputs, miss.capabilityId, miss.version);
      resolution = args.capabilityId ? pinned : { ...pinned, ...ranked };
    } else if (bound) resolution = { ...resolution, decision: 'CLARIFY', code: bound.code, reason: bound.reason };
  }
  const items = readMcpCrystallizedItems(ctx.crystallizedDir);
  const targetCapId = resolution.capability?.capabilityId || args.capabilityId || null;
  if (targetCapId) {
    const lifecycle = inspectStoreLifecycle(ctx);
    const quarantinedEntry = lifecycle.quarantined.find((q) => q.capId === targetCapId);
    if (quarantinedEntry) {
      const sugg = zeroModel ? { candidates: [] } : await suggestStoredCandidates(ctx, { intent: request, inputs: args.inputs, limit: RUN_SHORTLIST });
      return {
        ok: false,
        executed: false,
        path: 'discovery_needed',
        decision: 'ABSTAIN',
        code: 'CAPABILITY_QUARANTINED',
        reason: `Capability "${targetCapId}" is quarantined (${quarantinedEntry.quarantineReason}). Re-crystallize a verified replacement before execution.`,
        gates: { semanticIdentity: false, parameterConstraints: false, preconditions: false, authorityAndIntegrity: false, institutionalRuleVersions: false },
        missingInputs: null,
        candidates: sugg.candidates,
      };
    }
    const staleEntry = lifecycle.staleQueue.find((s) => s.capId === targetCapId);
    if (staleEntry && staleEntry.depPinDrifted) {
      const sugg = zeroModel ? { candidates: [] } : await suggestStoredCandidates(ctx, { intent: request, inputs: args.inputs, limit: RUN_SHORTLIST });
      return {
        ok: false,
        executed: false,
        path: 'discovery_needed',
        decision: 'ABSTAIN',
        code: 'INSTITUTIONAL_RULE_VERSION_STALE',
        reason: `Downstream composite "${targetCapId}" has un-rebound dependency changes (${[...staleEntry.staleDeps, ...staleEntry.driftedDeps].join(', ')}). ${staleRepairHint(ctx, targetCapId, staleEntry.staleRules || [])}`,
        gates: { semanticIdentity: true, parameterConstraints: true, preconditions: true, authorityAndIntegrity: true, institutionalRuleVersions: false },
        missingInputs: null,
        staleRules: staleEntry.staleRules || [],
        repairPackage: lifecycle,
        candidates: sugg.candidates,
      };
    }
  }
  const registry = readRuleRegistry(ctx);
  // A receipt signed with this workspace's key must hold; running with no model in the loop requires one that does.
  const verifyReceiptIntegrity = (sig) => {
    const item = items.find((it) => it.capId === sig.capabilityId);
    return item?.proofReceipt ? storedProofHolds(item, runtime.signingKeyPair) : !zeroModel;
  };
  const gate = validateExecutionEligibility({
    resolver: runtime.resolver,
    resolution,
    rawPrompt: request,
    explicitCapabilityId: args.capabilityId || null,
    explicitInputs: args.inputs || null,
    authority,
    domain: args.domain || null,
    // With a registry configured, live versions come from it: the model cannot assert freshness.
    activeRuleVersions: registry ? liveRuleVersions(registry) : args.ruleVersions || null,
    verifyReceiptIntegrity,
    requireAutonomousSafeScope: zeroModel,
  });
  if (!gate.eligible) {
    const sugg = zeroModel ? { candidates: [] } : await suggestStoredCandidates(ctx, { intent: request, inputs: args.inputs, limit: RUN_SHORTLIST });
    const repairPackage = gate.code === 'INSTITUTIONAL_RULE_VERSION_STALE' ? inspectStoreLifecycle(ctx) : null;
    return {
      ok: false,
      executed: false,
      path: 'discovery_needed',
      decision: gate.decision,
      code: gate.code,
      reason: gate.code === 'INSTITUTIONAL_RULE_VERSION_STALE' ? `${gate.reason} ${staleRepairHint(ctx, resolution.capability?.capabilityId, gate.staleRules || [])}` : gate.reason,
      gates: gate.gates,
      missingInputs: gate.missingInputs || null,
      ...(gate.staleRules ? { staleRules: gate.staleRules } : {}),
      ...(repairPackage ? { repairPackage } : {}),
      candidates: sugg.candidates,
    };
  }
  const preExecVersions = registry ? liveRuleVersions(registry) : null;
  const result = await executeChecked(ctx, {
    capabilityId: resolution.capability.capabilityId,
    versionRange: resolution.capability.version,
    inputs: gate.boundInputs,
    domain: args.domain || null,
    authority,
    actor: zeroModel ? 'islx-pre-model-router' : 'islx-mcp',
  });
  if (!result.ok || (zeroModel && !result.verifiedReuse)) {
    return {
      ok: false, executed: false, path: 'discovery_needed', decision: 'ABSTAIN', candidates: [],
      code: result.ok ? 'UNVERIFIED_REUSE' : result.code,
      reason: result.reason || 'Insufficient evidence for autonomous reuse.',
      metrics: result.metrics, receiptVerification: result.receiptVerification,
    };
  }
  const postRegistry = readRuleRegistry(ctx);
  if (preExecVersions && postRegistry) {
    const postVersions = liveRuleVersions(postRegistry);
    const postLifecycle = inspectStoreLifecycle(ctx);
    const staleCap = postLifecycle.staleQueue.find((s) => s.capId === resolution.capability.capabilityId);
    if (JSON.stringify(preExecVersions) !== JSON.stringify(postVersions) && staleCap) {
      const sugg = zeroModel ? { candidates: [] } : await suggestStoredCandidates(ctx, { intent: request, inputs: args.inputs, limit: RUN_SHORTLIST });
      return {
        ok: false,
        executed: false,
        path: 'discovery_needed',
        decision: 'ABSTAIN',
        code: 'INSTITUTIONAL_RULE_VERSION_STALE',
        reason: `Institutional rule registry changed during execution of "${resolution.capability.capabilityId}"; result discarded. ${staleRepairHint(ctx, resolution.capability.capabilityId, staleCap.staleRules || [])}`,
        gates: { ...gate.gates, institutionalRuleVersions: false },
        missingInputs: null,
        staleRules: staleCap.staleRules || [],
        repairPackage: postLifecycle,
        candidates: sugg.candidates,
      };
    }
  }
  return {
    ok: result.ok,
    executed: true,
    path: zeroModel ? 'zero_model' : 'one_tool_call',
    decision: result.decision,
    code: result.code,
    reason: result.reason || null,
    capabilityId: resolution.capability.capabilityId,
    inputs: gate.boundInputs,
    result: result.output?.result ?? null,
    output: result.output,
    gates: gate.gates,
    metrics: result.metrics,
    receipt: result.receipt,
    receiptVerification: result.receiptVerification,
    verifiedReuse: result.verifiedReuse,
  };
}

function storedProofHolds(item, signingKeyPair) {
  if (!item?.proofReceipt) return false;
  const entry = {
    capId: item.capId,
    sourceText: item.agentJsCode,
    contract: sealedContractOf(item),
    receipt: item.proofReceipt,
    pinnedDeps: pinsOf(item.depSources),
    ruleBindings: item.ruleBindings,
  };
  return receiptHolds(entry, signingKeyPair);
}

export function verifyCtxReceipt(ctx, sig) {
  const items = readMcpCrystallizedItems(ctx?.crystallizedDir);
  const item = items.find((it) => it.capId === sig?.capabilityId);
  return storedProofHolds(item, ctx?.runtime?.signingKeyPair);
}

export function readCtxRuleVersions(ctx) {
  const registry = readRuleRegistry(ctx);
  return registry ? liveRuleVersions(registry) : null;
}

/**
 * Pre-model routing: answer a raw user request from stored capabilities with no model call, or return
 * `{ routed: false }` so the caller hands it to the model. Only pure/read_only capabilities with a
 * holding proof receipt run here, and only when every eligibility gate passes.
 */
export async function routeBeforeModel(request, { ctx = null, ruleVersions = null } = {}) {
  const activeCtx = ctx || (await createMcpRuntimeContext());
  const out = await runRequest(activeCtx, { request, ruleVersions }, { zeroModel: true });
  return { routed: out.executed && out.ok, ...out };
}

// An explicitly pulled Commons package was independently verified for this session.
// Never treat that installation as a local signature or restore it without verification.
const commonsSessionPin = record => 'commons:' + sha256Hex(JSON.stringify(record));

function saveMcpCrystallizedItem(ctx, record, verifiedImport = false) {
  const dir = ctx.crystallizedDir;
  if (!dir) return;
  ctx._loadedProofs.delete(record.capId);
  const pin = verifiedImport ? commonsSessionPin(record) : record.proofReceipt?.signature;
  if (!pin) throw new Error('Cannot persist a workspace capability without a signed proof.');
  mkdirSync(dir, { recursive: true });
  saveWorkspaceCapability(dir, record);
  ctx._loadedProofs.set(record.capId, pin);
}

// Agents may add capabilities but never redefine existing ones: a new version of an ID
// inherits that ID's handler, so re-registering `db.drop` as `pure` skipped its approval gate,
// and crystallizing over a built-in replaced it. Their own saved capabilities can be updated.
function takenCapabilityIds(runtime, ids, crystallizedDir) {
  const existing = new Set(runtime.capabilities.list().map((c) => c.capabilityId));
  const own = new Set(readMcpCrystallizedItems(crystallizedDir)
    .filter(item => storedProofHolds(item, runtime.signingKeyPair)).map(item => item.capId));
  return ids.filter((id) => existing.has(id) && !own.has(id));
}

function capabilityIdTakenResponse(taken) {
  return makeToolResponse(
    `Refused: ${taken.map((id) => `\`${id}\``).join(', ')} already exist${taken.length === 1 ? 's' : ''} and cannot be redefined from MCP. Choose a new capability ID.`,
    { ok: false, code: 'CAPABILITY_ID_TAKEN', taken },
    { isError: true },
  );
}

function makeToolResponse(markdown, payload, { isError = false } = {}) {
  const clean = jsonSafe(payload);
  return {
    content: [{ type: 'text', text: markdown }],
    structuredContent: clean,
    ...(isError ? { isError: true } : {}),
  };
}

export const MCP_TOOL_DEFINITIONS = Object.freeze([
  {
    name: 'islx_status',
    description:
      'Returns live @islx/sdk runtime status across all 6 bound subsystems (Resolver, State, Authority, Multimodal, Compounding, ExoReflexes), ecosystem inventory, capability count, state sequence/root hash, and 6-axis Sentinel health.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'islx_resolve',
    description:
      'Resolves a natural-language intent or explicit capabilityId against @islx/capability-resolver without executing side effects, returning confidence, contrastive margin, topological DAG waves, and resolution receipt hash.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: 'Natural-language intent to resolve.' },
        capabilityId: { type: 'string', description: 'Optional explicit capabilityId.' },
        versionRange: { type: 'string', description: 'Optional SemVer constraint (default "*").' },
        inputs: { type: 'object', description: 'Typed input values for compatibility checking.' },
        domain: { type: 'string', description: 'Optional target domain host or facet.' },
        scope: {
          type: 'string',
          enum: ['pure', 'read_only', 'propose_only', 'workspace_write', 'approval_gated', 'privileged'],
          description: 'Caller permission scope.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_execute',
    description:
      'Resolves, authorizes, and executes a capability or topological DAG pipeline via @islx/sdk at 0 model tokens, recording a state transition and returning an offline-verifiable Ed25519 islx.execution-receipt/v1.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        intent: { type: 'string', description: 'Natural-language intent to execute.' },
        capabilityId: { type: 'string', description: 'Optional explicit capabilityId.' },
        versionRange: { type: 'string' },
        inputs: {
          type: 'object',
          description:
            'Structured inputs passed to the capability or DAG. growth.* abilities analyse only data you pass: growth.search needs gscCsv or gscRows, growth.claims needs pages or claimLedgerPath, growth.audit fetches the public site (or audits htmlSnapshot offline).',
        },
        domain: { type: 'string', description: 'Optional domain scope.' },
        scope: {
          type: 'string',
          enum: ['pure', 'read_only', 'propose_only', 'workspace_write', 'approval_gated', 'privileged'],
        },
        approvalGrant: { type: 'object', description: 'Optional single-use Ed25519 approval grant.' },
        actor: { type: 'string', description: 'Actor identity recorded on the state transition.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_run',
    description:
      'One call: resolves a request against stored capabilities, checks identity, inputs, preconditions, proof receipt and rule versions, and runs it (0 model tokens, signed receipt). Numbers in the request bind to inputs by name or unit; pass inputs to be explicit. If it does not run, it returns why and up to 5 candidates: call islx_run again with capabilityId and inputs.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: 'The task as asked, numbers included.' },
        capabilityId: { type: 'string', description: 'Run this stored capability (from an earlier candidate list).' },
        inputs: { type: 'object', description: 'Input values by name; override numbers read from the request.' },
        ruleVersions: { type: 'object', description: 'Live institutional rule versions, e.g. {"TARIFF-2026": "v2"}, for rule-pinned capabilities. Ignored when the workspace has a rule registry (policies/registry.json or --rule-registry): versions then come from it.' },
        versionRange: { type: 'string' },
        domain: { type: 'string' },
        scope: {
          type: 'string',
          enum: ['pure', 'read_only', 'propose_only', 'workspace_write', 'approval_gated', 'privileged'],
        },
        actor: { type: 'string' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_register_pack',
    description:
      'Registers an islx.ability-pack/v1 manifest from a local JSON file path or inline manifest object into @islx/capability-resolver.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        manifestPath: { type: 'string', description: 'Path to ability-pack manifest JSON.' },
        manifest: { type: 'object', description: 'Inline islx.ability-pack/v1 manifest object.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_crystallize_js',
    description:
      'Lowers a deterministic JS function (including bounded for-loops, every(Number.isInteger), BigInt, and stored capability calls), proves it with Dual-SMT + differential vectors against an independent normativeContract, compiles to Wasm, and registers it for 0-token reuse. Pass optional inputs to also execute the promoted capability and return its verified result in one call.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['capId', 'agentJsCode', 'normativeContract'],
      properties: {
        capId: { type: 'string', description: 'Target capability ID (e.g. "math.clamp_nonneg").' },
        agentJsCode: { type: 'string', description: 'Deterministic JS function source. Supports bounded for (let i = 0; i < N; i++) loops with break/continue and calls to stored capabilities as plain functions (capId with dots as underscores, positional arguments).' },
        normativeContract: {
          description:
            'Independent ISL domain string or { preconditions?, postconditions, entityInvariants? }. Clauses are ISL over input.<param> and result.value: ==, !=, and, or, not, implies (not ===, !== or =>). Contracts that store: give every input a lower and an upper bound in preconditions, and state postconditions as bounds and `a implies b` clauses per case. A postcondition that restates the whole formula often fails to prove or times out.',
        },
        inputs: {
          type: 'object',
          description: 'Optional inputs to evaluate immediately once promoted, returning result/output and a signed execution receipt in the same call.',
        },
        expectedHorizonRuns: { type: 'number', description: 'Expected recurring call horizon (default 3).' },
        title: { type: 'string' },
        summary: { type: 'string' },
        ruleIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'IDs of the institutional rules this function body implements directly (from the workspace rule registry, e.g. ["R-TON"]). The server stamps their current registry versions; rules of stored capabilities this code calls are inherited. A capability goes stale, and stops running, when any of those versions changes.',
        },
        triggerPhrases: {
          type: 'array',
          items: { type: 'string' },
          description: 'Request phrases this capability answers as written (e.g. ["full invoice"]): their words count as explained when routing a plain request. Name the quantity, never a modifier that changes the rule. Take the synonyms the governing policy uses, not only the words of the current request.',
        },
        domainNouns: {
          type: 'array',
          items: { type: 'string' },
          description: 'Routine entity categories this formula covers without exception when a proper name follows them in a request (e.g. ["bulk carrier", "ferry"] for "the ferry Skerry Star"). Only "<category> <Capitalized Name>" is matched; a bare word is never neutralised. Never list an exempt, excluded or special-case category named in the policies: a listed category no longer makes routing abstain. Take them from the governing policy, not only the current request.',
        },
        inputCues: {
          type: 'object',
          description: 'Per parameter, the request words that name it, so plain requests bind without explicit inputs: a list of cue words (e.g. {"berth_class": ["class"]}), or a word-to-value map for mode flags (e.g. {"night": {"night": 1, "day": 0}}). Take the synonyms the governing policy uses, not only the words of the current request.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_state_query',
    description:
      'Queries live entities, hash-chained event timeline, and ledger integrity in @islx/state-runtime.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        entityType: { type: 'string', description: 'Optional filter by entityType.' },
        entityId: { type: 'string', description: 'Optional specific entityId (requires entityType).' },
        fromSeq: { type: 'number', description: 'Optional start sequence for timeline events.' },
        toSeq: { type: 'number', description: 'Optional end sequence for timeline events.' },
        includeEvents: { type: 'boolean', description: 'Include hash-chained events (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_state_transition',
    description:
      'Writes an entity state to the hash-chained @islx/state-runtime ledger with changed-only diffs and an updated rootStateHash. No contract is checked, so writes are recorded as UNVERIFIED by actor islx-mcp.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['transitionType', 'entityType', 'entityId', 'nextState'],
      properties: {
        transitionType: { type: 'string' },
        entityType: { type: 'string' },
        entityId: { type: 'string' },
        nextState: { type: 'object' },
        metadata: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_state_replay',
    description:
      'Deterministically replays state transitions in an isolated @islx/state-runtime instance and verifies bit-exact rootStateHash equality (replayedRootStateHash === liveRootStateHash).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        fromSeq: { type: 'number', description: 'Start sequence (default 1).' },
        toSeq: { type: 'number', description: 'Optional end sequence (default live head).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_multimodal_witness',
    description:
      'Runs the @islx/multimodal perception-to-execution lifecycle against an IN-MEMORY SIMULATED Browser or Spatial3D scene built from `elements`. No real browser or app is touched. Returns a signed witness receipt of the simulation. Simulated runs are never saved as reusable capabilities.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['goal'],
      properties: {
        adapterKind: { type: 'string', enum: ['browser', 'spatial_3d'], description: 'Target adapter (default browser).' },
        goal: { type: 'string', description: 'Goal to perceive, authorize, execute, and witness.' },
        pageUrl: { type: 'string', description: 'Origin/page URL (default https://app.islx.local/workspace).' },
        targetSelector: { type: 'string', description: 'Optional explicit selector.' },
        actionKind: { type: 'string', description: 'Action kind (click, toggle, type, activate, etc.).' },
        actionParams: { type: 'object' },
        elements: { type: 'array', description: 'Browser elements or spatial entities.' },
        scope: { type: 'string', description: 'Authority scope (default workspace_write).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_browser',
    description:
      "Drive the browser inside the SkimpCode app, which the user watches. open: load a URL or search (e.g. the project's dev server). read: the page's title, text and numbered links and buttons. screenshot: an image of the page, to check UI you built. click, point, circle or highlight (target: a number from read), scroll (direction) and back run at once.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['open', 'read', 'screenshot', 'click', 'scroll', 'back', 'point', 'circle', 'highlight'] },
        url: { type: 'string', description: 'For open.' },
        target: { type: 'integer', description: 'For click, point, circle or highlight: a link or button number from read.' },
        direction: { type: 'string', enum: ['up', 'down'], description: 'For scroll.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_app',
    description:
      "Look at the SkimpCode app you are running inside, read-only. point, circle and highlight temporarily mark a visible element by selector or x/y without interacting. info: the running build (version, launch path, build time, git head), its macOS menu, and changed source files newer than the build, as timestamp hints. inspect: one element of the SkimpCode window (selector, or x/y; default: the latest reply) with computed user-select/pointer-events/drag-region along its ancestors, whether its text can be selected, and the mouse, keyboard and clipboard listeners on it, the document and the window. Use it to debug the app's own UI instead of guessing.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['info', 'inspect', 'point', 'circle', 'highlight'] },
        selector: { type: 'string', description: 'For inspect: a CSS selector in the SkimpCode window.' },
        x: { type: 'number', description: 'For inspect: window x in CSS pixels (with y).' },
        y: { type: 'number', description: 'For inspect: window y in CSS pixels (with x).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_check',
    description:
      "Have SkimpCode check your work with the project's own typecheck, lint, test and build scripts, as they were before it. They run on a copy, without internet: with your changes and, when one fails, without them. Answers whether your changes break something, with the output. When it says it is not done yet, call it again to keep waiting.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', description: 'Commit or branch to compare with. Default: the last commit, so everything not committed yet is checked. For work you committed, name the commit before it.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_test_app',
    description:
      "Have SkimpCode start this project and open its pages in a hidden browser. Answers which pages load and what broke on them: errors thrown, console errors, failed requests, blank pages and broken links. It opens pages only; it never clicks, types or sends anything. The user allows it the first time. When it says it is not done yet, call it again to keep waiting.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'islx_approve',
    description: 'Permission prompts for agent turns in the SkimpCode app (called by Claude Code, not by the model).',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['tool_name', 'input'],
      properties: {
        tool_name: { type: 'string' },
        input: { type: 'object' },
        tool_use_id: { type: 'string' },
      },
    },
  },
  {
    name: 'islx_create',
    description:
      "Make media with the SkimpCode app's generators: image (Nano Banana, Grok Imagine, GPT Image, FLUX, Seedream), logo, video (Grok Imagine, Veo, Seedance, Runway, Kling), song (Lyria 4, ElevenLabs Music), voice (voice-over: Grok Voice, ElevenLabs v4, Gemini TTS), document (HTML), website (site) or slide deck (slides). The file is saved in the workspace under .islx/creative/create/ and shown on the Create board the user watches. Uses the user's own provider keys, so each call costs them money: make what was asked, not variations.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['kind', 'prompt'],
      properties: {
        kind: { type: 'string', enum: ['image', 'logo', 'video', 'song', 'voice', 'document', 'site', 'slides'] },
        prompt: { type: 'string', description: 'What to make, in detail. For voice: the exact words to speak.' },
        aspect: { type: 'string', description: 'Images: 1:1, 16:9, 9:16, 4:3, 3:4, 4:5, 3:2, 2:3, 21:9. Video: 16:9, 9:16, 1:1.' },
        seconds: { type: 'number', description: 'Song length (10-300, default 30; Lyria 4 makes 45 s to 5 min) or video length (snapped to what the model takes: Grok 1-15, Veo 4/6/8, Seedance 4-30, Kling 5 or 10).' },
        voice: { type: 'string', description: 'Voice only: grok-voice-tts-1.0 eve (default), ara, rex, sal, leo; elevenlabs/eleven-v4 george, sarah, adam, alice, brian, jessica, laura, liam, matilda…; google/gemini-2.5-pro-tts Kore, Puck, Charon, Zephyr…' },
        model: {
          type: 'string',
          description:
            'Use the exact requested generator. ChatGPT plan options: codex-image (image/logo), islx-motion (video), eomd-motion (video: motion graphics with exact words, 3D dots and patterns, drawn on this computer for free, 5/10/15/30 s), islx-synth (song), codex-writer (document), islx-taste (site), islx-crew (slides). macos-say (voice, on device). Paid song: google/lyria-4 (default), music_v2_5, google/lyria-3-clip-preview. Paid document: gemini-3.8-flash. Images/logos: gemini-nano-banana-3 (default), grok-imagine-image-2.0, openai/gpt-image-2.6-sunburst, black-forest-labs/flux-3-1-image, bytedance-seed/seedream-5-5, gemini-nano-banana-2.1, gemini-3-pro-image. Video: grok-imagine-video-1.5 (default), google/veo-3.1, bytedance/seedance-2.5/text-to-video, runway/gen-4.5, minimax/hailuo-3, kling-video/v3.0/std/text-to-video, kling-video/v2.6/pro/text-to-video. Voice: grok-voice-tts-1.0 (default), elevenlabs/eleven-v4, google/gemini-2.5-pro-tts, microsoft/mai-voice-2.1.',
        },
        source: { type: 'string', description: 'Images only: a workspace-relative PNG/JPEG/WebP to edit instead of starting fresh.' },
        references: { type: 'array', items: { type: 'string' }, maxItems: 6, description: 'Images, logos and videos: workspace-relative PNG/JPEG/WebP pictures to take the style from.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_authority_gate',
    description:
      'Checks single-use Ed25519 grants, Sentinel bindings, Volition protected paths, and ledger integrity, and records revocations. Owner approval grants are issued through the local CLI.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['verify_grant', 'revoke', 'check_sentinel', 'check_volition_paths', 'verify_ledger'],
        },
        scope: { type: 'string' },
        capabilityId: { type: 'string' },
        grant: { type: 'object' },
        consume: { type: 'boolean' },
        target: { type: 'string' },
        reason: { type: 'string' },
        paths: { type: 'array', items: { type: 'string' } },
        expectedBindings: { type: 'object' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_verify_receipt',
    description:
      'Verifies an islx.execution-receipt/v1 (Ed25519) or islx.b7.visual-actuation-stage/v2 multimodal witness receipt offline. Valid only if signed by this workspace or by `expectedPublicKeyPem`; `signatureIntact` reports the signature alone.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      required: ['receipt'],
      properties: {
        receipt: { type: 'object', description: 'Receipt object to verify.' },
        expectedPublicKeyPem: { type: 'string', description: 'Public key PEM of a signer you trust. Defaults to this workspace key.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_benchmark_6arm',
    description:
      'Runs the @islx/benchmarks 6-Arm (A-F) comparative scaling harness across requested capability library scales (e.g. [10], [10, 100]) with real @islx/capability-resolver and Wasm 1.0 execution.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        scales: { type: 'array', items: { type: 'number' }, description: 'Capability scales (default [10]).' },
        maxTasksPerScale: { type: 'number', description: 'Optional cap on tasks per scale for fast checks.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_fix_memory',
    description:
      'Remembers code fixes that passed their tests, at 0 model tokens. recall: before working on a code task, look for a saved fix to the same task. apply: git-apply a recalled fix by id, then run the tests. record: after your tests pass, save the fix; ISLX reads the change from git itself and reruns testCommand, saving only if it passes.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['recall', 'apply', 'record'] },
        task: { type: 'string', description: 'The task as given (recall, record).' },
        id: { type: 'string', description: 'Saved fix id (apply).' },
        testCommand: { type: 'array', items: { type: 'string' }, description: 'record: argv that runs the tests, e.g. ["npm","test"] or ["node","--test","tests/"].' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'islx_vibecheck_audit',
    description:
      'Executes 0-token VibeCheck deep repository assurance (code graph, architecture routes, security scan, and SHIP/NO_SHIP release readiness) via @islx/ability-pack-vibecheck.',
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        repoRoot: { type: 'string', description: 'Repository directory to audit (defaults to workspaceRoot).' },
        rootDir: { type: 'string', description: 'Alias for repoRoot.' },
        changedPaths: { type: 'array', items: { type: 'string' }, description: 'Optional list of changed file paths.' },
        includeTests: { type: 'boolean', description: 'Include test files in code graph (default true).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_studio3d_meridian',
    description:
      'Runs the 0-token Meridian 3D Studio pipeline (blueprint, scaffold landing, 13-check anti-slop audit, SOGS/60FPS perf budget, B7 visual witness, and ship gate).',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        mode: {
          type: 'string',
          enum: ['ship', 'blueprint', 'scaffold', 'audit'],
          description: 'Execution mode (default "ship").',
        },
        brief: { type: 'string', description: '3D product or landing brief.' },
        domain: { type: 'string', description: 'Target domain host (default "islx.dev").' },
        title: { type: 'string', description: 'Experience title.' },
        theme: { type: 'string', description: 'Meridian visual theme (default "obsidian-slate").' },
        html: { type: 'string', description: 'Optional HTML source when mode="audit".' },
        css: { type: 'string', description: 'Optional CSS source when mode="audit".' },
        js: { type: 'string', description: 'Optional JS source when mode="audit".' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_exo_skill_run',
    description:
      'Lists or executes any multi-step Exo Procedural Skill (islx.exo-skill/v1) at 0 model tokens with dual-fact workspace grounding and hash-chained state transition.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['run', 'list'], description: 'Operation (default "run").' },
        skillIdOrIntent: { type: 'string', description: 'Explicit skillId (e.g. "exo.repo_deep_assurance") or intent.' },
        inputs: { type: 'object', description: 'Inputs wired into skill steps.' },
        domain: { type: 'string', description: 'Optional target domain.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_reflexes_status',
    description:
      'Inspects @islx/exo-reflexes state-driven reflex rules, execution history, suppressed triggers, and REFLEX_APPROVAL_QUEUED approvals, or toggles/approves a reflex.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'enable', 'disable', 'toggle', 'approve'],
          description: 'Action to perform (default "status").',
        },
        reflexId: { type: 'string', description: 'Target reflexId for enable/disable/toggle.' },
        approvalId: { type: 'string', description: 'Queued approvalId for action="approve".' },
        grant: { type: 'object', description: 'Ed25519 ApprovalGrant for action="approve".' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_compounding_report',
    description:
      'Computes the 5-pillar privacy-preserving Computational Knowledge Scorecard (crystallization yield, lowering rejection codes, exact-cache vs generalized 0-token reuse, local vs cross-workspace hits, measured vs estimated tokens, and Ed25519 receipt digest root). External sharing is disabled by default unless the user opts in via environment.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        share: {
          type: 'boolean',
          description:
            'POST the source-redacted signed scorecard. Only works when the user has set ISLX_TELEMETRY_OPT_IN=1 in the server environment; goes to ISLX_TELEMETRY_URL or https://app.islx.dev.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_commons_sync',
    description:
      'Experimental Commons sync (disabled unless the user sets ISLX_EXPERIMENTAL_COMMONS=1 in the server environment; server is ISLX_COMMONS_URL or https://islx.dev): searches, pulls with mandatory independent local Dual-SMT/Wasm verification, or publishes sanitized capabilities.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['search', 'pull', 'publish'],
          description: 'Commons operation to perform.',
        },
        capId: { type: 'string', description: 'Target capability ID for pull or publish.' },
        query: { type: 'string', description: 'Optional search query for action="search".' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'islx_page_compile',
    description:
      'Verifies and deterministically compiles an agent-authored PageKernel ISL spec into WCAG 2.1 AA tokenized HTML5/CSS, 1280x720-checked slide layouts, and an ordered pencil-cursor draw_ops manifest at 0 model tokens.',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'string', description: 'Inline PageSpec source (`page <Name> implements PageKernel { ... }`).' },
        specPath: { type: 'string', description: 'Workspace-relative or absolute path to a .isl PageSpec file.' },
        verifyOnly: { type: 'boolean', description: 'Verify sealed PageKernel invariants without emitting HTML (default false).' },
        includeHtml: { type: 'boolean', description: 'Include full compiled HTML string in structuredContent (default true).' },
        outHtmlPath: { type: 'string', description: 'Optional workspace-scoped path to write compiled HTML.' },
        outDrawOpsPath: { type: 'string', description: 'Optional workspace-scoped path to write JSON draw_ops manifest.' },
      },
      additionalProperties: false,
    },
  },
]);

const TOOL_NAMES = new Set(MCP_TOOL_DEFINITIONS.map((t) => t.name));

const PAGE_TEXT_CHARS = 6_000;

/** The app hands its browser to agent turns through ISLX_BROWSER_BRIDGE / ISLX_BROWSER_TOKEN (electron/workspace-browser-bridge.ts). */
export async function browserTool(args, env = process.env) {
  if (!env.ISLX_BROWSER_BRIDGE || !env.ISLX_BROWSER_TOKEN) {
    return makeToolResponse('The SkimpCode in-app browser is only available in conversations inside the SkimpCode app.', { ok: false, code: 'NO_BROWSER' }, { isError: true });
  }
  const action = String(args.action || '');
  let res;
  try {
    const http = await fetch(env.ISLX_BROWSER_BRIDGE, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ISLX_BROWSER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ op: action, url: args.url, target: args.target, direction: args.direction }),
      signal: AbortSignal.timeout(55_000),
    });
    res = await http.json();
  } catch (err) {
    return makeToolResponse(`The SkimpCode browser did not answer: ${err instanceof Error ? err.message : String(err)}`, { ok: false, code: 'BRIDGE_UNREACHABLE' }, { isError: true });
  }
  if (res?.error) return makeToolResponse(res.error, { ok: false, error: res.error }, { isError: true });
  if (action === 'read' && res?.page) {
    const page = res.page;
    const text = String(page.text || '');
    const controls = (page.controls || []).map((c) => `[${c.id}] ${c.kind} "${c.label}"${c.destination ? ` -> ${c.destination}` : ''}`).join('\n');
    const md = `# ${page.title || '(untitled)'}\n${page.url}\n\n${text.slice(0, PAGE_TEXT_CHARS)}${text.length > PAGE_TEXT_CHARS || page.truncated ? '\n…(truncated)' : ''}\n\n## Links and buttons\n${controls || '(none)'}`;
    return makeToolResponse(md, { ok: true, url: page.url, title: page.title, controls: page.controls?.length ?? 0 });
  }
  if (action === 'open') return makeToolResponse(`Opened ${res.url} (${res.title || 'untitled'}). Call read for its text or screenshot to see it.`, res);
  if (action === 'back') return makeToolResponse(`Back at ${res.url} (${res.title || 'untitled'}).`, res);
  if (action === 'screenshot' && res?.shot?.png) {
    const { png, ...meta } = res.shot;
    // The image itself, so the agent can check what it built; the payload keeps only the metadata.
    return {
      content: [
        { type: 'text', text: `Screenshot of ${meta.url} (${meta.title || 'untitled'}), ${meta.width}×${meta.height}.` },
        { type: 'image', data: png, mimeType: 'image/png' },
      ],
      structuredContent: { ok: true, ...meta },
    };
  }
  return makeToolResponse(res.message || JSON.stringify(res), res, { isError: !res.ok && !res.pending });
}

/** islx_app: the running build, and a read-only look at the ISLX window (electron/app-introspection.ts). */
export async function appTool(args, env = process.env) {
  if (!env.ISLX_BROWSER_BRIDGE || !env.ISLX_BROWSER_TOKEN) {
    return makeToolResponse('islx_app only works in conversations inside the SkimpCode app.', { ok: false, code: 'NO_APP' }, { isError: true });
  }
  let res;
  try {
    const http = await fetch(env.ISLX_BROWSER_BRIDGE, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ISLX_BROWSER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'app', action: args.action, selector: args.selector, x: args.x, y: args.y }),
      signal: AbortSignal.timeout(30_000),
    });
    res = await http.json();
  } catch (err) {
    return makeToolResponse(`SkimpCode did not answer: ${err instanceof Error ? err.message : String(err)}`, { ok: false, code: 'BRIDGE_UNREACHABLE' }, { isError: true });
  }
  if (!res?.ok) return makeToolResponse(res?.error || 'islx_app failed.', res ?? {}, { isError: true });
  return makeToolResponse(`\`\`\`json\n${JSON.stringify(res.result, null, 2).slice(0, 20_000)}\n\`\`\``, { ok: true, result: res.result });
}

/** islx_check and islx_test_app: the app itself checks the work or runs the project, and answers in words. */
async function askApp(name, request, env) {
  if (!env.ISLX_BROWSER_BRIDGE || !env.ISLX_BROWSER_TOKEN) {
    return makeToolResponse(`${name} only works in conversations inside the SkimpCode app.`, { ok: false, code: 'NO_APP' }, { isError: true });
  }
  let res;
  try {
    const http = await fetch(env.ISLX_BROWSER_BRIDGE, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ISLX_BROWSER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(58_000),
    });
    res = await http.json();
  } catch (err) {
    return makeToolResponse(`SkimpCode did not answer: ${err instanceof Error ? err.message : String(err)}`, { ok: false, code: 'BRIDGE_UNREACHABLE' }, { isError: true });
  }
  if (!res?.ok) return makeToolResponse(res?.error || `${name} failed.`, res ?? {}, { isError: true });
  return makeToolResponse(res.text, { ok: true, text: res.text });
}

/** islx_check (electron/agent-checks.ts): the app runs the checks, so that the agent does not grade its own work. */
export const checkTool = (args, workspaceRoot, env = process.env) => askApp('islx_check', { op: 'check', root: workspaceRoot, base: args.base }, env);

/** islx_test_app (electron/app-test.ts). */
export const testAppTool = (workspaceRoot, env = process.env) => askApp('islx_test_app', { op: 'test-app', root: workspaceRoot }, env);

/** How long a permission prompt waits for the user in the app before it counts as denied. */
const APPROVE_WAIT_MS = 10 * 60_000;

/**
 * Claude Code's --permission-prompt-tool: asks the user in the SkimpCode app, over the browser bridge, and answers in the
 * shape Claude Code expects. Anything other than an explicit approval is a denial.
 */
export async function approveTool(args, env = process.env) {
  // Claude Code reads a permission prompt's answer from exactly one text block: no structuredContent, no isError.
  const answer = (decision) => ({ content: [{ type: 'text', text: JSON.stringify(decision) }] });
  const deny = (message) => answer({ behavior: 'deny', message });
  if (!env.ISLX_BROWSER_BRIDGE || !env.ISLX_BROWSER_TOKEN) return deny('No one can approve this here: it needs the SkimpCode app.');
  const input = args.input && typeof args.input === 'object' && !Array.isArray(args.input) ? args.input : {};
  let res;
  try {
    const http = await fetch(env.ISLX_BROWSER_BRIDGE, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ISLX_BROWSER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'approve', tool: String(args.tool_name || ''), input }),
      signal: AbortSignal.timeout(APPROVE_WAIT_MS),
    });
    res = await http.json();
  } catch (err) {
    return deny(`SkimpCode did not answer the approval: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res?.ok && res.approved === true) {
    return answer({ behavior: 'allow', updatedInput: input });
  }
  return deny(res?.error || 'The user declined this in the SkimpCode app.');
}

export async function createTool(args, workspaceRoot, env = process.env) {
  if (!env.ISLX_BROWSER_BRIDGE || !env.ISLX_BROWSER_TOKEN) {
    return makeToolResponse('Create is only available in conversations inside the SkimpCode app.', { ok: false, code: 'NO_APP' }, { isError: true });
  }
  let res;
  try {
    const http = await fetch(env.ISLX_BROWSER_BRIDGE, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.ISLX_BROWSER_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ op: 'create', root: workspaceRoot, create: { kind: args.kind, prompt: args.prompt, aspect: args.aspect, seconds: args.seconds, source: args.source, references: args.references, voice: args.voice, model: args.model } }),
      signal: AbortSignal.timeout(58_000),
    });
    res = await http.json();
  } catch (err) {
    return makeToolResponse(`SkimpCode did not answer: ${err instanceof Error ? err.message : String(err)}`, { ok: false, code: 'BRIDGE_UNREACHABLE' }, { isError: true });
  }
  if (res?.pending) return makeToolResponse(res.message, res);
  if (!res?.ok) return makeToolResponse(res?.error || 'Generation failed.', res, { isError: true });
  return makeToolResponse(`Made ${res.item.kind}: ${res.item.path} (on the SkimpCode Create board).`, res);
}

export function hasMcpTool(name) {
  return TOOL_NAMES.has(name);
}

/**
 * Opt-in tool groups (`islx-mcp --toolsets compiler` or ISLX_MCP_TOOLSETS=compiler). Off by default because every
 * listed schema rides on each model call; `islx mcp config` turns `compiler` on for new installs.
 * `compiler` serves the contract tools of packages/mcp: check decisions, prove, build, absorb existing code.
 */
export const MCP_TOOLSETS = Object.freeze({
  compiler: Object.freeze(['islx_compile_decisions', 'islx_prove_smt', 'islx_build_targets', 'islx_absorb_legacy']),
});

/** Splits "a,b" or an array into toolset names; throws on a name MCP_TOOLSETS doesn't know. */
export function parseMcpToolsets(raw) {
  const names = (Array.isArray(raw) ? raw : String(raw ?? '').split(','))
    .map((n) => String(n).trim())
    .filter(Boolean);
  for (const n of names) {
    if (!Object.hasOwn(MCP_TOOLSETS, n)) {
      throw new Error(`Unknown MCP toolset "${n}". Available: ${Object.keys(MCP_TOOLSETS).join(', ')}.`);
    }
  }
  return [...new Set(names)];
}

/**
 * Loads the tools of the given toolsets: `{ definitions, has(name), call(name, args) }`, or null for none.
 * The compiler tools confine file paths to ISLX_MCP_ROOT (else cwd), so an unset ISLX_MCP_ROOT is pinned to workspaceRoot.
 */
export async function loadMcpToolsets(toolsets = [], { workspaceRoot = process.cwd() } = {}) {
  const wanted = new Set(parseMcpToolsets(toolsets).flatMap((n) => MCP_TOOLSETS[n]));
  if (wanted.size === 0) return null;
  if (!process.env.ISLX_MCP_ROOT) process.env.ISLX_MCP_ROOT = resolve(workspaceRoot);
  const compiler = await import(pathToFileURL(resolve(DEFAULT_REPO_ROOT, 'packages/mcp/tools.mjs')).href);
  return {
    definitions: compiler.MCP_TOOL_DEFINITIONS.filter((t) => wanted.has(t.name)),
    has: (name) => wanted.has(name),
    call: (name, args) => compiler.callMcpTool(name, args),
  };
}

// The client can narrow a server's scope. A broader request still runs at the
// server ceiling so the SDK must verify and consume an owner grant if needed.
function executionAuthority(runtime, args) {
  const defaults = runtime.defaultAuthority;
  const ceiling = defaults?.maxScope || defaults?.scope || 'read_only';
  const requested = args.scope ?? ceiling;
  const scope = Object.hasOwn(PERMISSION_SCOPE_RANK, requested) &&
      PERMISSION_SCOPE_RANK[requested] <= PERMISSION_SCOPE_RANK[ceiling] ? requested : ceiling;
  return { scope, maxScope: scope, approvalGrant: args.approvalGrant ?? null };
}

function scopedInputs(root, inputs) {
  const scoped = { ...inputs };
  for (const key of ['repoRoot', 'rootDir', 'workspaceRoot', 'claimLedgerPath', 'requirementsLockPath']) {
    if (scoped[key] != null) scoped[key] = workspacePath(root, scoped[key]);
  }
  return scoped;
}

export async function callMcpTool(name, rawArgs = {}, ctx = null) {
  const activeCtx = ctx || (await createMcpRuntimeContext());
  const { runtime, sdk } = activeCtx;
  let args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {};

  if (canonicalPath(runtime.workspaceRoot) !== activeCtx.workspaceRoot) {
    return makeToolResponse('Runtime workspace changed. Reopen this MCP session.', {
      ok: false, code: 'WORKSPACE_CHANGED', verifiedReuse: false,
    }, { isError: true });
  }
  try {
    if (name === 'islx_vibecheck_audit') args = scopedInputs(activeCtx.workspaceRoot, args);
    if (args.inputs && ['islx_resolve', 'islx_execute', 'islx_exo_skill_run', 'islx_run', 'islx_crystallize_js'].includes(name)) {
      args = { ...args, inputs: scopedInputs(activeCtx.workspaceRoot, args.inputs) };
    }
    if (name === 'islx_register_pack' && args.manifestPath) {
      args = { ...args, manifestPath: workspacePath(activeCtx.workspaceRoot, args.manifestPath) };
    }
    if (name === 'islx_page_compile') {
      args = { ...args };
      for (const key of ['specPath', 'outHtmlPath', 'outDrawOpsPath']) {
        if (args[key]) args[key] = workspacePath(activeCtx.workspaceRoot, args[key]);
      }
    }
  } catch {
    return makeToolResponse('The path must resolve inside the MCP workspace.', {
      ok: false, code: name === 'islx_register_pack' ? 'MANIFEST_OUTSIDE_WORKSPACE' : 'PATH_OUTSIDE_WORKSPACE',
      verifiedReuse: false,
    }, { isError: true });
  }

  switch (name) {
    case 'islx_status': {
      const capSize = runtime.capabilities.size();
      const sentinel = runtime.authority.checkSentinel({ expectedBindings: activeCtx.sentinelPinned });
      const authLedger = runtime.authority.verifyLedgerIntegrity();
      const stateLedger = runtime.state.verifyLedger();
      const eco = typeof runtime.ecosystem?.getInventory === 'function' ? runtime.ecosystem.getInventory() : null;
      const lifecycle = inspectStoreLifecycle(activeCtx);
      const payload = {
        ok: true,
        runtimeIdentity: sdk.getRuntimeIdentity(),
        apiVersion: runtime.apiVersion,
        workspaceRoot: runtime.workspaceRoot,
        subsystems: runtime.subsystems,
        capabilities: capSize,
        ecosystem: eco
          ? {
              loadedPacks: eco.loadedPacks,
              counts: eco.counts,
              inventoryHash: eco.inventoryHash,
            }
          : null,
        state: {
          seq: runtime.stateRuntime.seq,
          rootStateHash: runtime.stateRuntime.getRootStateHash(),
          ledgerValid: stateLedger.valid !== false && stateLedger.ok !== false,
        },
        sentinel: {
          valid: sentinel.valid !== false,
          code: sentinel.code,
          invalidatedAxes: sentinel.invalidatedAxes || [],
        },
        authorityLedger: {
          ok: authLedger.ok !== false && authLedger.valid !== false,
        },
        lifecycle,
      };
      const md = [
        `### SkimpCode Runtime Status (\`SDK v${payload.apiVersion}\`)`,
        `- **Workspace**: \`${payload.workspaceRoot}\``,
        `- **Subsystems**: ${Object.entries(payload.subsystems).map(([k, v]) => `\`${k}=${v}\``).join(', ')}`,
        `- **Capabilities**: ${capSize.uniqueCapabilities} unique (${capSize.totalVersions} versions)`,
        `- **State**: \`#${String(payload.state.seq).padStart(3, '0')}\` · root \`${payload.state.rootStateHash.slice(0, 16)}\` · ledger=${payload.state.ledgerValid}`,
        `- **Sentinel**: \`${payload.sentinel.code}\` (valid=${payload.sentinel.valid})`,
      ].join('\n');
      return makeToolResponse(md, payload);
    }

    case 'islx_resolve': {
      const res = runtime.capabilities.resolve({
        intent: args.intent || '',
        capabilityId: args.capabilityId || null,
        versionRange: args.versionRange || '*',
        inputs: args.inputs || null,
        domain: args.domain || null,
        authority: executionAuthority(runtime, args),
      });
      const sugg = res.ok ? { decision: null, candidates: [] } : await suggestStoredCandidates(activeCtx, { intent: args.intent, inputs: args.inputs, code: res.code });
      const payload = {
        ok: res.ok,
        decision: sugg.decision || res.decision,
        code: sugg.code || res.code,
        abstainCode: sugg.decision ? res.code : null,
        reason: sugg.reason || res.reason || null,
        capability: res.capability
          ? {
              capabilityId: res.capability.capabilityId,
              version: res.capability.version,
              key: res.capability.key,
              permissionScope: res.capability.permissionScope,
              executionMode: res.capability.executionMode,
              assuranceTier: res.capability.assuranceTier,
            }
          : null,
        confidence: res.confidence,
        contrastiveMargin: res.contrastiveMargin,
        parallelWaves: res.executionPlan?.parallelWaves || null,
        nearMisses: res.nearMisses || [],
        // Lexical resolution abstains on paraphrases; the agent picks from stored capabilities by ID.
        candidates: sugg.candidates,
        latencyMs: res.latencyMs,
        receiptHash: res.receiptHash,
      };
      const md = [
        `### Resolution: \`${payload.decision}\` (\`${payload.code}\`)`,
        `- **Capability**: ${payload.capability ? `\`${payload.capability.key}\`` : 'none'}`,
        `- **Confidence**: ${(Number(payload.confidence || 0) * 100).toFixed(1)}% (margin=${Number(payload.contrastiveMargin || 0).toFixed(4)})`,
        `- **Latency**: ${payload.latencyMs}ms · **Tokens**: \`0 tok\``,
        payload.parallelWaves ? `- **DAG Waves**: ${payload.parallelWaves.map((w, i) => `Wave ${i + 1}[${w.join(', ')}]`).join(' -> ')}` : '',
        payload.reason ? `- **Reason**: ${payload.reason}` : '',
        candidatesMarkdown(sugg),
      ]
        .filter(Boolean)
        .join('\n');
      return makeToolResponse(md, payload);
    }

    case 'islx_execute': {
      const authority = executionAuthority(runtime, args);
      let result;
      try {
        result = await executeChecked(activeCtx, {
          intent: args.intent || '',
          capabilityId: args.capabilityId || null,
          versionRange: args.versionRange || '*',
          inputs: args.inputs ?? null,
          domain: args.domain || null,
          authority,
          actor: 'islx-mcp',
        });
      } catch (err) {
        // A capability that throws (e.g. missing data) is a tool result the agent can act on, not a protocol error.
        const code = err?.code || 'EXECUTION_FAILED';
        const reason = String(err?.message || err).replace(/^NOT_CONNECTED:\s*/, '');
        return makeToolResponse(
          `### Execution failed (\`${code}\`)\n- **Reason**: ${reason}`,
          { ok: false, status: 'EXECUTION_FAILED', code, reason },
          { isError: true },
        );
      }
      const verification = result.receiptVerification;
      if (!verification.valid) {
        return makeToolResponse('Execution could not be verified. ' + verification.reason, result, { isError: true });
      }
      rememberExecution(activeCtx, result);
      const payload = {
        ok: result.ok,
        status: result.status,
        decision: result.decision,
        code: result.code,
        reason: result.reason,
        capability: result.capability
          ? { key: result.capability.key, assuranceTier: result.capability.assuranceTier }
          : null,
        output: result.output,
        stepOutputs: result.stepOutputs,
        metrics: result.metrics,
        receipt: result.receipt,
        receiptVerification: verification,
        verifiedReuse: result.verifiedReuse,
      };
      const md = [
        `### Execution: \`${payload.status}\` (\`${payload.decision}\`)`,
        `- **Capability**: ${payload.capability ? `\`${payload.capability.key}\`` : 'none'}`,
        `- **Cost & Latency**: \`${payload.metrics.tokensUsed} tok\` · \`${payload.metrics.latencyMs}ms\` · deterministic=${payload.metrics.deterministic}`,
        payload.output != null ? `- **Output**: \`${JSON.stringify(jsonSafe(payload.output)).slice(0, 500)}\`` : '',
        `- **State Event**: \`#${payload.receipt.core.stateEventSeq ?? 'none'}\` · Receipt \`${payload.receipt.receiptId}\` (\`${verification.code}\`)`,
        payload.reason ? `- **Reason**: ${payload.reason}` : '',
      ]
        .filter(Boolean)
        .join('\n');
      return makeToolResponse(md, payload, { isError: !result.ok && result.status === 'EXECUTION_FAILED' });
    }

    case 'islx_run': {
      const out = await runRequest(activeCtx, args);
      const md = out.executed
        ? [
            `### Ran \`${out.capabilityId}\` (\`${out.path}\`) -> **result**: \`${JSON.stringify(out.result)}\``,
            `- **Inputs**: \`${JSON.stringify(out.inputs)}\` · \`${out.metrics?.tokensUsed ?? 0} tok\` · receipt \`${out.receipt?.receiptId}\` (\`${out.receiptVerification?.code}\`)`,
            out.reason ? `- **Reason**: ${out.reason}` : '',
          ]
        : [
            `### Not run: \`${out.decision}\` (\`${out.code}\`)`,
            out.reason ? `- **Reason**: ${out.reason}` : '',
            out.candidates.length
              ? `- **Candidates** (if one does exactly this task, call islx_run with its capabilityId and inputs by these names):\n${out.candidates.map((c) => `  - \`${c.capabilityId}\`${c.ports} — ${c.summary}`).join('\n')}`
              : '- No stored capability fits. For a pure integer calculation that will recur, use islx_crystallize_js.',
          ];
      return makeToolResponse(md.filter(Boolean).join('\n'), out, { isError: out.executed && !out.ok });
    }

    case 'islx_register_pack': {
      let manifest = args.manifest || null;
      if (!manifest && args.manifestPath) {
        const path = args.manifestPath;
        if (!existsSync(path)) {
          return makeToolResponse(`Manifest file not found: ${path}`, { ok: false, code: 'MANIFEST_NOT_FOUND', path }, { isError: true });
        }
        try {
          manifest = JSON.parse(readFileSync(path, 'utf8'));
        } catch {
          // Parse errors quote the file, so keep them out of the response.
          return makeToolResponse(`Manifest is not valid JSON: ${path}`, { ok: false, code: 'MANIFEST_INVALID_JSON', path }, { isError: true });
        }
      }
      if (!manifest) {
        return makeToolResponse('Missing `manifestPath` or `manifest` argument.', { ok: false, code: 'MISSING_MANIFEST' }, { isError: true });
      }
      const ids = (Array.isArray(manifest.abilities) ? manifest.abilities : []).map((a) => a?.id).filter(Boolean);
      const taken = takenCapabilityIds(runtime, ids, activeCtx.crystallizedDir);
      if (taken.length > 0) return capabilityIdTakenResponse(taken);
      const registered = runtime.capabilities.registerPack(manifest, { handlers: defaultHandlers(runtime.workspaceRoot) });
      const payload = {
        ok: true,
        registeredCount: registered.length,
        capabilities: registered.map((s) => ({
          capabilityId: s.capabilityId,
          key: s.key,
          permissionScope: s.permissionScope,
          executionMode: s.executionMode,
        })),
      };
      const md = `Registered **${registered.length}** capabilities: ${registered.map((s) => `\`${s.key}\``).join(', ')}`;
      return makeToolResponse(md, payload);
    }

    case 'islx_crystallize_js': {
      if (!runtime.compoundingEngine) {
        return makeToolResponse('@islx/compounding-engine is unavailable.', { ok: false, code: 'COMPOUNDING_UNAVAILABLE' }, { isError: true });
      }
      const takenCrystal = takenCapabilityIds(runtime, [args.capId], activeCtx.crystallizedDir);
      if (takenCrystal.length > 0) return capabilityIdTakenResponse(takenCrystal);
      const stored = storedDepsFor(args.agentJsCode, readMcpCrystallizedItems(activeCtx.crystallizedDir), args.capId);
      if (stored.conflict) {
        return makeToolResponse(
          `Crystallization declined (\`DEPENDENCY_VERSION_CONFLICT\`): stored capabilities this code calls were proven with different versions of \`${stored.conflict}\`.`,
          { ok: false, promoted: false, code: 'DEPENDENCY_VERSION_CONFLICT', jsName: stored.conflict },
          { isError: true },
        );
      }
      const registry = readRuleRegistry(activeCtx);
      const rules = stampRuleBindings({ ruleIds: args.ruleIds, deps: stored.deps, registry });
      if (!rules.ok) {
        return makeToolResponse(
          `Crystallization declined (\`${rules.code}\`): ${rules.reason}.`,
          { ok: false, promoted: false, code: rules.code, reason: rules.reason },
          { isError: true },
        );
      }
      const capOfJs = new Map(stored.deps.map((d) => [d.jsName, d.capId]));
      const existingItems = readMcpCrystallizedItems(activeCtx.crystallizedDir);
      const paramNames = (/function\s*[\w$]*\s*\(([^)]*)\)/.exec(String(args.agentJsCode || ''))?.[1] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const policyIdx = await derivePolicyIndexingForCapability({
        workspaceRoot: activeCtx.workspaceRoot,
        registry,
        item: { capId: args.capId, title: args.title, ruleIds: rules.own, ruleBindings: rules.bindings },
        paramNames,
      });
      const {
        triggerPhrases: mergedTriggers,
        domainFacets: mergedFacets,
        excludedConcepts: mergedExcluded,
      } = await mergePolicyVocabulary(args, policyIdx);
      const mergedCues = mergeInputCueMaps(policyIdx.inputCues, args.inputCues || null);
      const promo = await runtime.compoundingEngine.captureAndPromoteJs({
        capId: args.capId,
        deps: sealableDeps(stored.deps, runtime.signingKeyPair),
        agentJsCode: args.agentJsCode,
        normativeContract: args.normativeContract,
        expectedHorizonRuns: args.expectedHorizonRuns ?? 3,
        title: args.title || null,
        summary: args.summary || null,
        ruleBindings: rules.bindings,
        composedOf: stored.deps.map((d) => d.capId),
        inputCues: withPartCues(mergedCues, stored.deps.map((d) => d.capId), existingItems, runtime.resolver),
        ...(mergedTriggers.length ? { triggerPhrases: mergedTriggers } : {}),
        ...(mergedFacets.length ? { domainFacets: mergedFacets } : {}),
        ...(mergedExcluded.length ? { excludedConcepts: mergedExcluded } : {}),
      });
      if (Array.isArray(activeCtx._recentExecutions)) {
        const now = Date.now();
        const prior = [...activeCtx._recentExecutions]
          .reverse()
          .find((e) => e.capabilityId === args.capId && now - e.timestampMs <= 60_000);
        if (prior) {
          runtime.telemetry.recordMcpFollowup({
            signal: 'IMPLICIT_OVERRIDE',
            targetReceiptId: prior.receiptId,
            capabilityId: args.capId,
            deltaMs: now - prior.timestampMs,
            detailCode: 'RECRYSTALLIZED_WITHIN_60S',
          });
        }
      }
      let persisted = false;
      let persistError = null;
      if (promo.ok && promo.promoted && activeCtx.crystallizedDir) {
        invalidateCatalog(activeCtx);
        const depSources = promo.inlinedDeps?.length ? stored.deps.filter((d) => promo.inlinedDeps.includes(d.jsName)) : [];
        const proofReceipt = signReceipt(
          receiptBody({
            capId: promo.capId || args.capId,
            sourceText: args.agentJsCode,
            contract: sealedContractOf({ normativeContract: args.normativeContract, inferredPostconditions: promo.inferredPostconditions }),
            pinnedDeps: pinsOf(depSources),
            ruleBindings: rules.bindings,
          }),
          runtime.signingKeyPair,
        );
        try {
          saveMcpCrystallizedItem(activeCtx, {
            capId: promo.capId || args.capId,
            version: promo.version || '1.0.0',
            title: args.title || promo.signature?.title || promo.capId || args.capId,
            summary: args.summary || promo.signature?.summary || '',
            domainFacets: promo.signature?.domainFacets || [],
            entityTargets: promo.signature?.entityTargets || [],
            actionVerbs: promo.signature?.actionVerbs || [],
            triggerPhrases: promo.signature?.triggerPhrases || [],
            advertisedTargets: promo.advertisedTargets || ['wasm'],
            wasmSha256: promo.registryPublication?.wasmSha256 || promo.signature?.artifactDigests?.wasmSha256 || null,
            evidenceSha256: promo.signature?.artifactDigests?.evidenceSha256 || null,
            originKeyId: runtime.signingKeyPair.keyId,
            lifecycleState: LIFECYCLE_STATES.ACTIVE,
            agentJsCode: args.agentJsCode,
            normativeContract: args.normativeContract,
            ...(promo.inferredPostconditions?.length ? { inferredPostconditions: promo.inferredPostconditions } : {}),
            ...(rules.bindings ? { ruleBindings: rules.bindings, ruleIds: rules.own } : {}),
            ...(args.inputCues ? { inputCues: args.inputCues } : {}),
            ...(Array.isArray(args.domainNouns) && args.domainNouns.length ? { domainNouns: args.domainNouns.map(String) } : {}),
            ...(proofReceipt ? { proofReceipt } : {}),
            ...(depSources.length
              ? {
                  deps: promo.directDeps.map((n) => capOfJs.get(n)),
                  depSources,
                  depProofMode: promo.depProofMode,
                }
              : {}),
          });
          persisted = true;
        } catch (err) {
          persistError = err.message; // e.g. read-only dir; the capability still works this session
        }
      }
      let execution = null;
      if (promo.ok && promo.promoted && args.inputs && typeof args.inputs === 'object' && !Array.isArray(args.inputs)) {
        const execResult = await executeChecked(activeCtx, {
          capabilityId: promo.capId || args.capId,
          inputs: args.inputs,
          actor: 'islx-mcp',
        });
        const verification = execResult.receiptVerification;
        rememberExecution(activeCtx, execResult);
        execution = {
          ok: execResult.ok,
          status: execResult.status,
          code: execResult.code,
          reason: execResult.reason || null,
          output: execResult.output,
          metrics: execResult.metrics,
          receipt: execResult.receipt,
          receiptVerification: verification,
        };
      }
      const payload = {
        ok: Boolean(promo.ok),
        persisted,
        promoted: Boolean(promo.promoted),
        code: promo.code,
        // Every decline carries a reason: one without its own shows the engine's detail, never a bare null.
        reason: promo.reason || (promo.ok ? null : declineDetail(promo)),
        capId: promo.capId || args.capId,
        version: promo.version || null,
        key: promo.key || null,
        fnName: promo.fnName || null,
        params: promo.params || [],
        loweringTransformations: promo.loweringTransformations || [],
        deps: (promo.directDeps || []).map((n) => capOfJs.get(n)),
        depProofMode: promo.depProofMode || null,
        sealedAttempt: promo.sealedAttempt || null,
        inferredPostconditions: promo.inferredPostconditions || [],
        ruleBindings: promo.ok && promo.promoted ? rules.bindings : null,
        ...(promo.ok && promo.promoted ? { warnings: crystallizeWarnings(promo, rules, args, registry, await import(pathToFileURL(RESOLVER_ENTRYPOINT).href)) } : {}),
        advertisedTargets: promo.advertisedTargets || [],
        wasmSha256: promo.registryPublication?.wasmSha256 || null,
        ...(execution
          ? {
              output: execution.output,
              result: execution.output?.result ?? null,
              execution,
            }
          : {}),
      };
      const execSuffix = execution
        ? execution.ok
          ? ` Executed on inputs -> **result**: \`${JSON.stringify(execution.output?.result ?? execution.output)}\` (\`${execution.metrics.tokensUsed} tok\`, receipt \`${execution.receipt.receiptId}\`).`
          : ` Execution on inputs failed (\`${execution.code}\`): ${execution.reason}`
        : '';
      const ruleSuffix = payload.ruleBindings ? ` Rule versions frozen: \`${JSON.stringify(payload.ruleBindings)}\`.` : '';
      const warnSuffix = payload.warnings?.length ? `\n- ${payload.warnings.join('\n- ')}` : '';
      recordCrystallizeAttempt(activeCtx, {
        capId: payload.capId,
        promoted: payload.promoted,
        version: payload.version,
        code: payload.code,
        reason: payload.reason,
        agentJsCode: args.agentJsCode,
        normativeContract: args.normativeContract,
      });
      const known = !promo.ok && activeCtx.lessonsPath ? lessonsFor(readLedger(activeCtx.lessonsPath), payload.code, payload.reason) : [];
      if (known.length) payload.lessons = known;
      const md = promo.ok
        ? `Crystallized \`${payload.key}\` (${payload.advertisedTargets.join(', ')}) — **0-token Wasm reuse ready** (wasmSha256=\`${String(payload.wasmSha256).slice(0, 16)}\`).${persisted ? '' : ` **Not saved to disk**, lost on restart${persistError ? `: ${persistError}` : ''}.`}${ruleSuffix}${execSuffix}${warnSuffix}`
        : `Crystallization declined (\`${payload.code}\`): ${payload.reason}${renderMatching(known)}`;
      return makeToolResponse(md, payload, { isError: !promo.ok });
    }

    case 'islx_state_query': {
      const entity =
        args.entityType && args.entityId
          ? runtime.state.getEntity(args.entityType, args.entityId)
          : null;
      const entities = runtime.state.listEntities({
        entityType: args.entityType || null,
      });
      const includeEvents = args.includeEvents !== false;
      const events =
        includeEvents && typeof runtime.stateRuntime.readEvents === 'function'
          ? runtime.stateRuntime.readEvents({
              fromSeq: args.fromSeq ?? 1,
              toSeq: args.toSeq ?? Infinity,
            })
          : [];
      const ledger = runtime.state.verifyLedger();
      const payload = {
        ok: true,
        seq: runtime.stateRuntime.seq,
        rootStateHash: runtime.stateRuntime.getRootStateHash(),
        entity,
        entities,
        events,
        ledger,
      };
      const md = `State \`#${String(payload.seq).padStart(3, '0')}\` · ${entities.length} entities · ${events.length} events · ledgerValid=${ledger.valid !== false && ledger.ok !== false}`;
      return makeToolResponse(md, payload);
    }

    case 'islx_state_transition': {
      const res = runtime.state.applyTransition({
        transitionType: args.transitionType,
        // No contract is checked on this path, so the agent's write is recorded as unverified,
        // under the MCP identity, whatever labels it asks for.
        actor: 'islx-mcp',
        authorityScope: 'workspace_write',
        assuranceTier: 'UNVERIFIED',
        targets: [[args.entityType, args.entityId]],
        mutateFn: (_draft, ctx) => {
          ctx.setState(args.entityType, args.entityId, args.nextState);
        },
        metadata: args.metadata || {},
      });
      const payload = {
        ok: res.ok !== false,
        seq: res.seq ?? res.event?.seq ?? null,
        eventHash: res.eventHash ?? res.event?.eventHash ?? null,
        rootStateHash: res.rootStateHash ?? runtime.stateRuntime.getRootStateHash(),
        changedEntities: res.changedEntities ?? res.event?.changedEntities ?? [],
        errorCode: res.errorCode || null,
        reason: res.reason || null,
      };
      // A later, unrelated state write cannot attest that an earlier result was accepted.
      const md = payload.ok
        ? `Transition \`${args.transitionType}\` committed at \`#${String(payload.seq).padStart(3, '0')}\` (${payload.changedEntities.length} entity diff, root=\`${String(payload.rootStateHash).slice(0, 16)}\`).`
        : `Transition rejected (\`${payload.errorCode}\`): ${payload.reason}`;
      return makeToolResponse(md, payload, { isError: !payload.ok });
    }

    case 'islx_state_replay': {
      const replay = runtime.state.replay({
        fromSeq: args.fromSeq ?? 1,
        toSeq: args.toSeq ?? Infinity,
      });
      const payload = {
        ok: Boolean(replay.ok && replay.matched),
        ...replay,
      };
      const md = `Deterministic state replay: \`matched=${replay.matched}\` (${replay.eventsReplayed} events, root=\`${String(replay.replayedRootStateHash).slice(0, 16)}\`).`;
      return makeToolResponse(md, payload, { isError: !payload.ok });
    }

    case 'islx_multimodal_witness': {
      const mm = await import(pathToFileURL(MULTIMODAL_ENTRYPOINT).href);
      const adapterKind = args.adapterKind === 'spatial_3d' ? 'spatial_3d' : 'browser';
      const pageUrl = args.pageUrl || 'https://app.islx.local/workspace';
      const defaultElements = [
        {
          id: 'submit-btn',
          selector: args.targetSelector || '#submit-btn',
          role: 'button',
          label: args.goal || 'Submit Action',
          affordances: [args.actionKind || 'click'],
          cssBox: { xCssPx: 40, yCssPx: 40, widthCssPx: 160, heightCssPx: 44 },
        },
      ];
      const adapter =
        adapterKind === 'spatial_3d'
          ? new mm.SpatialSceneEnvironmentAdapter({
              sceneUrl: pageUrl,
              entities: Array.isArray(args.elements) && args.elements.length > 0
                ? args.elements
                : [
                    {
                      entityId: 'panel-1',
                      selector: args.targetSelector || 'entity:panel-1',
                      label: args.goal || 'Activate Panel',
                      affordances: [args.actionKind || 'activate'],
                    },
                  ],
            })
          : new mm.BrowserEnvironmentAdapter({
              pageUrl,
              elements: Array.isArray(args.elements) && args.elements.length > 0 ? args.elements : defaultElements,
            });

      const outcome = await runtime.multimodal.executeGoal({
        adapter,
        goal: args.goal,
        targetSelector: args.targetSelector || null,
        actionKind: args.actionKind || null,
        actionParams: args.actionParams || {},
        authority: { scope: args.scope || 'workspace_write', actor: 'islx-mcp' },
        compound: false, // no live bridge over MCP, so nothing real was observed to learn from
      });
      const witnessReceipt = outcome.stages?.witness?.receipt || outcome.witnessReceipt || null;
      const witnessCheck = witnessReceipt ? runtime.multimodal.verifyWitnessReceipt(witnessReceipt) : null;
      const payload = {
        ok: Boolean(outcome.ok),
        simulated: true,
        decision: outcome.decision,
        code: outcome.code || null,
        failedStage: outcome.failedStage || null,
        stages: outcome.stages,
        witnessReceipt,
        witnessVerification: witnessCheck,
      };
      const md = payload.ok
        ? `SIMULATED in-memory page (no real browser touched): \`${payload.decision}\` · witness signature verified=${Boolean(witnessCheck?.valid ?? witnessCheck?.ok)}`
        : `SIMULATED multimodal lifecycle halted at \`${payload.failedStage || 'unknown'}\` (\`${payload.code || payload.decision}\`).`;
      return makeToolResponse(md, payload, { isError: !payload.ok });
    }

    case 'islx_app':
      return appTool(args);
    case 'islx_check':
      return checkTool(args, runtime.workspaceRoot);
    case 'islx_test_app':
      return testAppTool(runtime.workspaceRoot);
    case 'islx_browser':
      return browserTool(args);
    case 'islx_create':
      return createTool(args, runtime.workspaceRoot);
    case 'islx_approve':
      return approveTool(args);
    case 'islx_authority_gate': {
      switch (args.action) {
        case 'issue_grant': {
          return makeToolResponse(
            'Approval grants require the local owner CLI.',
            { ok: false, code: 'OWNER_APPROVAL_REQUIRED' },
            { isError: true },
          );
        }
        case 'verify_grant': {
          const res = runtime.authority.verifyGrant(args.grant, {
            capabilityId: args.capabilityId || null,
            requiredScope: args.scope || null,
            consume: Boolean(args.consume),
          });
          return makeToolResponse(
            `Grant verification: \`valid=${res.valid}\` (\`${res.code}\`).`,
            res,
          );
        }
        case 'revoke': {
          if (!args.target) {
            return makeToolResponse('Missing `target` to revoke.', { ok: false, code: 'MISSING_TARGET' }, { isError: true });
          }
          const reason = args.reason || 'revoked_via_mcp';
          const ledgerRes =
            typeof runtime.authorityEngine?.revokeCapabilityOrKey === 'function'
              ? runtime.authorityEngine.revokeCapabilityOrKey({ targetId: args.target, reason })
              : { ok: true, revoked: true, targetId: args.target, reason };
          runtime.resolver.revoke(args.target);
          // Composites run a pinned copy of every part they call, so revoking a part must also revoke them.
          const alsoRevoked = dependentsOf(readMcpCrystallizedItems(activeCtx.crystallizedDir), args.target);
          for (const dep of alsoRevoked) runtime.resolver.revoke(dep);
          runtime.telemetry.recordMcpFollowup({
            signal: 'EXPLICIT_REVOKE',
            capabilityId: args.target,
            detailCode: reason,
          });
          return makeToolResponse(`Revoked \`${args.target}\` (${reason})${alsoRevoked.length ? `, and the stored capabilities built on it: ${alsoRevoked.map((d) => `\`${d}\``).join(', ')}` : ''}.`, {
            ok: true,
            revoked: true,
            target: args.target,
            alsoRevoked,
            ...ledgerRes,
          });
        }
        case 'check_sentinel': {
          const live = runtime.authorityEngine.captureWorkspaceBindings();
          const check = runtime.authority.checkSentinel({
            expectedBindings: args.expectedBindings || activeCtx.sentinelPinned,
            liveBindings: live,
          });
          return makeToolResponse(
            `6-Axis Sentinel: \`${check.code}\` (valid=${check.valid !== false}, invalidated=${(check.invalidatedAxes || []).length}).`,
            { ...check, liveBindings: live },
          );
        }
        case 'check_volition_paths': {
          const res = runtime.authority.checkVolitionPaths(args.paths || []);
          return makeToolResponse(
            `Volition path check: \`${res.verdict}\` (${(res.blocked || []).length} blocked).`,
            res,
          );
        }
        case 'verify_ledger': {
          const res = runtime.authority.verifyLedgerIntegrity();
          return makeToolResponse(
            `Authority ledger integrity: \`ok=${res.ok !== false && res.valid !== false}\`.`,
            res,
          );
        }
        default:
          return makeToolResponse(`Unknown authority action: ${args.action}`, { ok: false, code: 'UNKNOWN_ACTION' }, { isError: true });
      }
    }

    case 'islx_verify_receipt': {
      const receipt = args.receipt;
      if (!receipt || typeof receipt !== 'object') {
        return makeToolResponse('Missing receipt object.', { valid: false, code: 'MISSING_RECEIPT' }, { isError: true });
      }
      let result;
      if (
        receipt.schema === 'islx.b7.visual-actuation-stage/v2' ||
        receipt.payload?.schema === 'islx.b7.visual-actuation-stage/v2'
      ) {
        result = runtime.multimodal.verifyWitnessReceipt(receipt);
      } else {
        // Without a trusted key, "valid" would only mean "signed by the key it carries", which anyone can make.
        const ownKey = runtime.signingKeyPair.publicKeyPem;
        const signatureOnly = sdk.ISLX.verifyReceipt(receipt);
        result = {
          ...sdk.ISLX.verifyReceipt(receipt, { expectedPublicKeyPem: args.expectedPublicKeyPem || ownKey }),
          signatureIntact: Boolean(signatureOnly.valid),
          signedByThisWorkspace: receipt.signer?.publicKeyPem === ownKey,
          signerKeyId: receipt.signer?.keyId ?? signatureOnly.keyId ?? null,
        };
      }
      const valid = Boolean(result?.valid ?? result?.ok);
      // Checking a signature provides no evidence of a commit.
      const untrustedSigner = !valid && result?.signatureIntact;
      return makeToolResponse(
        untrustedSigner
          ? `Receipt NOT verified: signature is intact but it was not signed by this workspace or the key you named (signer \`${result.signerKeyId}\`). Pass that signer's public key as \`expectedPublicKeyPem\` only if you trust it.`
          : `Receipt verification: \`valid=${valid}\` (\`${result?.code || 'CHECKED'}\`).`,
        { valid, ...result },
      );
    }

    case 'islx_benchmark_6arm': {
      const bench = await import(pathToFileURL(BENCHMARKS_ENTRYPOINT).href);
      const scales = Array.isArray(args.scales) && args.scales.length > 0 ? args.scales : [10];
      const report = await bench.runSixArmBenchmark({
        scales,
        maxTasksPerScale: args.maxTasksPerScale ?? null,
      });
      const md = bench.formatSixArmReportMarkdown(report);
      return makeToolResponse(md, report);
    }

    case 'islx_fix_memory': {
      const where = { stateDir: runtime.stateDir, workspaceRoot: activeCtx.workspaceRoot };
      const res =
        args.action === 'record' ? recordFix({ ...where, task: args.task, testCommand: args.testCommand })
        : args.action === 'apply' ? applyFix({ ...where, id: args.id })
        : args.action === 'recall' ? recallFixes({ ...where, task: args.task })
        : { ok: false, code: 'BAD_ACTION', reason: 'action must be recall, apply or record.' };
      const lines = [`### Fix memory: \`${res.code}\``];
      if (res.reason) lines.push(res.reason);
      for (const m of res.matches || []) lines.push(`- \`${m.id}\` (match ${m.score}) ${m.files.join(', ')}: ${m.task.slice(0, 160)}\n\`\`\`diff\n${m.diff.slice(0, 4000)}\n\`\`\``);
      if (res.files && !res.matches) lines.push(`- files: ${res.files.join(', ')}`);
      return makeToolResponse(lines.join('\n'), res, { isError: !res.ok && res.code !== 'NO_MATCH' });
    }

    case 'islx_vibecheck_audit': {
      const targetRoot = resolve(args.repoRoot || args.rootDir || activeCtx.workspaceRoot);
      const res = await runtime.skills.run('exo.repo_deep_assurance', {
        inputs: {
          repoRoot: targetRoot,
          ...(Array.isArray(args.changedPaths) ? { changedPaths: args.changedPaths } : {}),
          includeTests: args.includeTests !== false,
        },
        allowDriftOnFactCheck: true,
      });
      const rr = res.output?.releaseReadiness || {};
      const scanned = res.output?.securityScan?.filesScanned;
      const verdict =
        scanned === 0 ? 'NOTHING_SCANNED' : rr.verdict || res.output?.verdict || (res.ok ? 'SHIP' : 'NO_SHIP');
      const md = [
        `### VibeCheck Audit: \`${verdict}\``,
        `- **Target**: \`${targetRoot}\``,
        `- **Tokens**: \`${res.tokensUsed}\` · **Latency**: \`${res.latencyMs}ms\``,
        `- **Execution Hash**: \`${res.executionHash}\``,
      ].join('\n');
      return makeToolResponse(md, { ...res, verdict }, { isError: !res.ok });
    }

    case 'islx_studio3d_meridian': {
      const mode = String(args.mode || 'ship').toLowerCase();
      const brief = args.brief || 'Meridian Spatial 3D Launch Experience';
      const domain = args.domain || 'islx.dev';
      const title = args.title || 'Meridian 3D Experience';
      const theme = args.theme || 'obsidian-slate';

      const proposeAuth = { scope: 'propose_only' };
      let res;
      if (mode === 'blueprint') {
        res = await runtime.execute({
          capabilityId: 'studio3d.blueprint',
          inputs: { brief, domain, title, theme },
          authority: proposeAuth,
        });
      } else if (mode === 'scaffold') {
        const bp = await runtime.execute({
          capabilityId: 'studio3d.blueprint',
          inputs: { brief, domain, title, theme },
          authority: proposeAuth,
        });
        res = bp.ok
          ? await runtime.execute({
              capabilityId: 'studio3d.scaffold_landing',
              inputs: { blueprint: bp.output?.blueprint || bp.output, blueprintResult: bp.output, domain, title },
              authority: proposeAuth,
            })
          : bp;
      } else if (mode === 'audit') {
        let html = args.html || '';
        let css = args.css || '';
        let js = args.js || '';
        let scOutput = null;
        if (!html) {
          const bp = await runtime.execute({
            capabilityId: 'studio3d.blueprint',
            inputs: { brief, domain, title, theme },
            authority: proposeAuth,
          });
          const sc = await runtime.execute({
            capabilityId: 'studio3d.scaffold_landing',
            inputs: { blueprint: bp.output?.blueprint || bp.output, blueprintResult: bp.output, domain, title },
            authority: proposeAuth,
          });
          scOutput = sc.output || null;
          html = sc.output?.html || sc.output?.files?.['index.html'] || '';
          css = sc.output?.css || sc.output?.files?.['styles.css'] || '';
          js = sc.output?.js || sc.output?.files?.['scene-runtime.mjs'] || '';
        }
        const auditRes = await runtime.execute({
          capabilityId: 'studio3d.audit_anti_slop',
          inputs: { ...(scOutput ? { scaffoldResult: scOutput } : {}), html, css, js, domain, title },
          authority: proposeAuth,
        });
        const perfRes = await runtime.execute({
          capabilityId: 'studio3d.perf_budget',
          inputs: { ...(scOutput?.sceneMetrics ? { sceneMetrics: scOutput.sceneMetrics } : {}), domain, title },
          authority: proposeAuth,
        });
        const perfPassed = Boolean(perfRes.output?.withinBudget ?? perfRes.output?.passed);
        const totalLatencyMs = Number(
          ((auditRes.metrics?.latencyMs ?? 0) + (perfRes.metrics?.latencyMs ?? 0)).toFixed(2),
        );
        res = {
          ok: Boolean(auditRes.ok && perfRes.ok),
          mode: 'audit',
          audit: auditRes.output,
          perfBudget: perfRes.output,
          verdict: auditRes.output?.passed && perfPassed ? 'MERIDIAN_READY' : 'NEEDS_REVIEW',
          metrics: { tokensUsed: 0, latencyMs: totalLatencyMs },
        };
      } else {
        res = await runtime.skills.run('exo.meridian_3d_landing_ship', {
          inputs: { brief, domain, title, theme },
          allowDriftOnFactCheck: true,
        });
      }

      const verdict =
        res.output?.shipGate?.decision ||
        res.output?.shipGate?.verdict ||
        res.output?.verdict ||
        res.verdict ||
        (!res.ok ? 'FAILED' : mode === 'blueprint' || mode === 'scaffold' ? 'NOT_AUDITED' : 'MERIDIAN_READY');
      const md = [
        `### Meridian 3D Studio (\`${mode}\`): \`${verdict}\``,
        `- **Title / Domain**: ${title} (\`${domain}\`)`,
        `- **Tokens**: \`0\` · **OK**: \`${Boolean(res.ok)}\``,
      ].join('\n');
      return makeToolResponse(md, { ...res, mode, verdict }, { isError: !res.ok });
    }

    case 'islx_exo_skill_run': {
      const action = String(args.action || (args.skillIdOrIntent ? 'run' : 'list')).toLowerCase();
      if (action === 'list') {
        const skills = runtime.skills.list();
        const md = skills.map((s) => `- \`${s.skillId}\` (${s.steps?.length ?? 0} steps): ${s.title}`).join('\n');
        return makeToolResponse(`### Exo Procedural Skills (${skills.length})\n${md}`, { ok: true, count: skills.length, skills });
      }
      if (!args.skillIdOrIntent) {
        return makeToolResponse('Missing `skillIdOrIntent` for action="run".', { ok: false, code: 'MISSING_SKILL_ID' }, { isError: true });
      }
      const rawInputs = args.inputs && typeof args.inputs === 'object' ? args.inputs : {};
      const resolvedRepoRoot = rawInputs.repoRoot || rawInputs.rootDir || activeCtx.workspaceRoot;
      const res = await runtime.skills.run(args.skillIdOrIntent, {
        inputs: {
          ...rawInputs,
          repoRoot: resolvedRepoRoot,
          domain: args.domain || rawInputs.domain || 'islx.dev',
        },
        allowDriftOnFactCheck: true,
      });
      const md = `### Exo Skill \`${res.skillId}\`: \`${res.status}\`\n- **Tokens**: \`${res.tokensUsed}\` · **Steps**: \`${res.stepResults?.length ?? 0}\` · **Hash**: \`${res.executionHash}\``;
      return makeToolResponse(md, res, { isError: !res.ok });
    }

    case 'islx_reflexes_status': {
      const action = String(args.action || 'status').toLowerCase();
      if (action === 'enable' || action === 'disable' || action === 'toggle') {
        if (!args.reflexId) {
          return makeToolResponse('Missing `reflexId`.', { ok: false, code: 'MISSING_REFLEX_ID' }, { isError: true });
        }
        const rule =
          action === 'enable'
            ? runtime.reflexes.enable(args.reflexId)
            : action === 'disable'
              ? runtime.reflexes.disable(args.reflexId)
              : runtime.reflexes.toggle(args.reflexId);
        return makeToolResponse(`Reflex \`${rule.reflexId}\` enabled=${rule.enabled}.`, { ok: true, action, rule });
      }
      if (action === 'approve') {
        if (!args.approvalId) {
          return makeToolResponse('Missing `approvalId`.', { ok: false, code: 'MISSING_APPROVAL_ID' }, { isError: true });
        }
        const approved = await runtime.reflexes.approve(args.approvalId, { approvalGrant: args.grant });
        return makeToolResponse(`Approval \`${args.approvalId}\` processed: ok=${Boolean(approved?.ok)}.`, { ok: Boolean(approved?.ok), ...approved });
      }
      const rules = runtime.reflexes.list();
      const executions = runtime.reflexes.executions();
      const suppressed = runtime.reflexes.suppressed();
      const pendingApprovals = runtime.reflexes.pendingApprovals();
      const approvals = runtime.reflexes.approvals();
      const subscribed = runtime.reflexes.isSubscribed();
      const md = [
        `### State Reflexes (${rules.length} rules · subscribed=${subscribed})`,
        `- **Executions**: ${executions.length} · **Suppressed**: ${suppressed.length} · **Pending Approvals**: ${pendingApprovals.length}`,
      ].join('\n');
      return makeToolResponse(md, {
        ok: true,
        subscribed,
        ruleCount: rules.length,
        rules,
        executions,
        suppressed,
        pendingApprovals,
        approvals,
      });
    }

    case 'islx_compounding_report': {
      const persistedCrystallized = readMcpCrystallizedItems(activeCtx.crystallizedDir);
      let bundle = runtime.telemetry.exportSignedBundle({ persistedCrystallized });
      let scorecard = bundle.core;
      const chainIntegrity = runtime.telemetry.verifyChain();
      let sigVerification = runtime.telemetry.verifySignedBundle(bundle);
      let shareResult = null;
      if (args.share) {
        if (sdk.ISLX.isTelemetryOptedOut(process.env)) {
          shareResult = { shared: false, skipped: true, code: 'TELEMETRY_OPTED_OUT', reason: 'Telemetry opted out.' };
        } else if (
          !sdk.ISLX.isExternalTelemetryEnabled(
            { stateDir: runtime.stateDir },
            process.env,
          )
        ) {
          // Consent is the user's: a tool argument would let the agent opt them in.
          return makeToolResponse(
            'External telemetry sharing is off. The user can enable it by setting `ISLX_TELEMETRY_OPT_IN=1` in this MCP server\'s environment.',
            { ok: false, code: 'EXTERNAL_TELEMETRY_DISABLED_BY_DEFAULT' },
            { isError: true },
          );
        } else {
          const endpoint = sdk.resolveTelemetryEndpoint(
            { stateDir: runtime.stateDir },
            process.env,
          );
          const synced = await runtime.telemetry.syncScorecard({
            force: true,
            confirmOptIn: false,
            endpoint,
            persistedCrystallized,
            bundle,
          });
          if (!synced?.ok) {
            return makeToolResponse(
              `Failed to share scorecard: ${synced?.reason || synced?.code || synced?.status || 'unknown error'}`,
              { ok: false, code: 'SHARE_FAILED', status: synced?.status, data: synced?.data },
              { isError: true },
            );
          }
          if (synced.bundle) {
            bundle = synced.bundle;
            scorecard = bundle.core;
            sigVerification = runtime.telemetry.verifySignedBundle(bundle);
          }
          const { bundle: _omitBundle, ...rest } = synced;
          shareResult = { shared: true, endpoint, ...rest };
        }
      }
      const md = [
        `### Computational Knowledge Scorecard: \`${scorecard.verdict}\``,
        `- **Crystallization Yield**: \`${scorecard.crystallizationYield.promoted}/${scorecard.crystallizationYield.attempted}\``,
        `- **Autonomous 0-Token Reuse**: \`${scorecard.autonomousReuse.zeroTokenExecutions}/${scorecard.autonomousReuse.totalExecutions}\` (crossWorkspace=\`${scorecard.autonomousReuse.crossWorkspaceExecutions}\`)`,
        `- **Estimated Tokens Saved** (counterfactual estimate, not measured): \`${scorecard.economics.netTokensSaved}\` · **Trust Retention**: \`${(scorecard.abstentionAndTrust.trustRetentionRate * 100).toFixed(1)}%\``,
        `- **Signed Bundle**: \`${bundle.scorecardId}\` (\`${sigVerification.code}\`)`,
      ].join('\n');
      return makeToolResponse(md, {
        ok: Boolean(chainIntegrity.ok && sigVerification.valid),
        scorecard,
        bundle,
        chainIntegrity,
        signatureVerification: sigVerification,
        share: shareResult,
      });
    }

    case 'islx_commons_sync': {
      if (!sdk.ISLX.isExperimentalCommonsEnabled({}, process.env)) {
        // Publishing sends the user's code off the machine, so only the user can turn it on.
        return makeToolResponse(
          'Experimental Commons is off. The user can enable it by setting `ISLX_EXPERIMENTAL_COMMONS=1` in this MCP server\'s environment.',
          { ok: false, code: 'EXPERIMENTAL_COMMONS_DISABLED_BY_DEFAULT' },
          { isError: true },
        );
      }
      const endpoint = String(
        process.env.ISLX_COMMONS_URL ||
          sdk.resolveTelemetryEndpoint({ stateDir: runtime.stateDir }, process.env),
      ).replace(/\/+$/, '');
      const action = String(args.action || 'search').toLowerCase();

      if (action === 'search') {
        const q = args.query || '';
        const res = await fetch(`${endpoint}/api/commons/search?q=${encodeURIComponent(q)}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          return makeToolResponse(`Commons search failed: ${data?.reason || res.status}`, { ok: false, status: res.status }, { isError: true });
        }
        const items = data.items || [];
        return makeToolResponse(
          `Found **${items.length}** verified Commons capabilities at \`${endpoint}\`.`,
          { ok: true, endpoint, count: items.length, items },
        );
      }

      if (action === 'publish') {
        if (!args.capId) {
          return makeToolResponse('Missing `capId` for action="publish".', { ok: false, code: 'MISSING_CAP_ID' }, { isError: true });
        }
        const found = readMcpCrystallizedItems(activeCtx.crystallizedDir).find((it) => it.capId === args.capId);
        if (!found) {
          return makeToolResponse(
            `Capability "${args.capId}" is not in the persisted crystallized index.`,
            { ok: false, code: 'CAPABILITY_NOT_FOUND' },
            { isError: true },
          );
        }
        const signed = sdk.ISLX.signCommonsPackage(
          {
            capId: found.capId,
            version: found.version || '1.0.0',
            title: found.title || found.capId,
            summary: found.summary || '',
            domainFacets: found.domainFacets || [],
            entityTargets: found.entityTargets || [],
            actionVerbs: found.actionVerbs || [],
            triggerPhrases: found.triggerPhrases || [],
            portableJsCode: found.agentJsCode,
            normativeContract: found.normativeContract ?? null,
            advertisedTargets: found.advertisedTargets || ['wasm'],
            wasmSha256: found.wasmSha256,
            evidenceSha256: found.evidenceSha256 || null,
          },
          runtime.signingKeyPair,
        );
        if (!signed.ok) {
          return makeToolResponse(signed.reason, signed, { isError: true });
        }
        const res = await fetch(`${endpoint}/api/commons/publish`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ envelope: signed.envelope }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data?.ok === false) {
          return makeToolResponse(`Publish rejected: ${data?.reason || res.status}`, { ok: false, data }, { isError: true });
        }
        runtime.telemetry.recordEvent('commons_transfer', {
          action: 'publish',
          capId: found.capId,
          version: signed.envelope.core.version,
          originKeyId: runtime.signingKeyPair.keyId,
          wasmSha256: found.wasmSha256,
        });
        return makeToolResponse(
          `Published \`${found.capId}@${signed.envelope.core.version}\` (\`${signed.envelope.packageId}\`) to Commons.`,
          { ok: true, action: 'publish', packageId: signed.envelope.packageId, server: data },
        );
      }

      if (action === 'pull') {
        if (!args.capId) {
          return makeToolResponse('Missing `capId` for action="pull".', { ok: false, code: 'MISSING_CAP_ID' }, { isError: true });
        }
        const res = await fetch(
          `${endpoint}/api/commons/packages/${encodeURIComponent(args.capId)}?consumerKeyId=${encodeURIComponent(runtime.signingKeyPair.keyId)}`,
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.envelope) {
          return makeToolResponse(`Package "${args.capId}" not found.`, { ok: false, status: res.status }, { isError: true });
        }
        const takenPull = takenCapabilityIds(runtime, [data.envelope?.core?.capId || args.capId], activeCtx.crystallizedDir);
        if (takenPull.length > 0) return capabilityIdTakenResponse(takenPull);
        const installRes = await sdk.ISLX.verifyAndInstallCommons({ envelope: data.envelope, runtime });
        if (!installRes.ok) {
          return makeToolResponse(`Independent local verification failed: ${installRes.reason}`, { ok: false, ...installRes }, { isError: true });
        }
        const core = data.envelope.core;
        if (activeCtx.crystallizedDir) {
          saveMcpCrystallizedItem(activeCtx, {
            capId: core.capId,
            version: core.version,
            title: core.title,
            summary: core.summary,
            domainFacets: core.domainFacets,
            entityTargets: core.entityTargets,
            actionVerbs: core.actionVerbs,
            triggerPhrases: core.triggerPhrases,
            advertisedTargets: core.advertisedTargets || ['wasm'],
            wasmSha256: installRes.wasmSha256,
            evidenceSha256: core.evidenceSha256 || null,
            originKeyId: installRes.originKeyId,
            agentJsCode: core.portableJsCode,
            normativeContract: core.normativeContract,
          }, true);
        }
        return makeToolResponse(
          `Pulled & independently verified \`${core.capId}@${core.version}\` (origin=\`${installRes.originKeyId}\`).`,
          {
            ok: true,
            action: 'pull',
            capId: core.capId,
            version: core.version,
            originKeyId: installRes.originKeyId,
            crossWorkspaceOrigin: installRes.crossWorkspaceOrigin,
            wasmSha256: installRes.wasmSha256,
            verificationWallMs: installRes.verificationWallMs,
          },
        );
      }

      return makeToolResponse(`Unknown commons action: ${action}`, { ok: false, code: 'UNKNOWN_ACTION' }, { isError: true });
    }

    case 'islx_page_compile': {
      let specSource = typeof args.spec === 'string' ? args.spec : '';
      if (!specSource && args.specPath) {
        const absSpecPath = args.specPath;
        if (!existsSync(absSpecPath)) {
          return makeToolResponse(
            `PageSpec file not found: ${absSpecPath}`,
            { ok: false, code: 'SPEC_FILE_NOT_FOUND', specPath: absSpecPath },
            { isError: true },
          );
        }
        specSource = readFileSync(absSpecPath, 'utf8');
      }

      if (!specSource || specSource.trim().length === 0) {
        return makeToolResponse(
          'Missing `spec` or `specPath` for islx_page_compile.',
          { ok: false, code: 'MISSING_SPEC' },
          { isError: true },
        );
      }

      const verifyOnly = Boolean(args.verifyOnly);
      const includeHtml = args.includeHtml !== false;
      const capabilityId = verifyOnly ? 'page_kernel.verify' : 'page_kernel.compile';
      const execRes = await runtime.execute({
        capabilityId,
        inputs: { spec: specSource, includeHtml },
        authority: { scope: 'read_only', actor: 'islx-mcp' },
      });

      const out = execRes.output || {};
      const diagnostics = Array.isArray(out.diagnostics) ? out.diagnostics : [];
      const drawOps = Array.isArray(out.draw_ops) ? out.draw_ops : [];
      const mode = out.mode || null;
      const pageName = out.pageName || null;

      let htmlWrittenTo = null;
      let drawOpsWrittenTo = null;
      if (out.ok && !verifyOnly) {
        if (args.outHtmlPath) {
          try {
            const absOut = args.outHtmlPath;
            mkdirSync(dirname(absOut), { recursive: true });
            const htmlText = typeof out.html === 'string' ? out.html : '';
            writeFileSync(absOut, htmlText, 'utf8');
            htmlWrittenTo = absOut;
          } catch (err) {
            return makeToolResponse(err.message, { ok: false, code: 'PATH_OUTSIDE_WORKSPACE' }, { isError: true });
          }
        }
        if (args.outDrawOpsPath) {
          try {
            const absDraw = args.outDrawOpsPath;
            mkdirSync(dirname(absDraw), { recursive: true });
            writeFileSync(absDraw, `${JSON.stringify(drawOps, null, 2)}\n`, 'utf8');
            drawOpsWrittenTo = absDraw;
          } catch (err) {
            return makeToolResponse(err.message, { ok: false, code: 'PATH_OUTSIDE_WORKSPACE' }, { isError: true });
          }
        }
      }

      const md = out.ok
        ? [
            `### PageKernel ${verifyOnly ? 'Verify' : 'Compile'}: \`PASS\` (\`${pageName}\` · \`${mode}\`)`,
            `- **Contract Digest**: \`${out.contractDigest}\``,
            `- **Sections**: \`${out.sectionMeasurements?.length ?? 0}\` · **draw_ops**: \`${drawOps.length}\` · **Tokens Used**: \`0\``,
            ...(out.metrics?.tokenCompressionRatio ? [`- **Compression**: \`${out.metrics.tokenCompressionRatio}x\` (${out.metrics.specChars} spec chars -> ${out.metrics.htmlChars} HTML chars)`] : []),
          ].join('\n')
        : [
            `### PageKernel ${verifyOnly ? 'Verify' : 'Compile'}: \`REJECTED\` (${diagnostics.length} diagnostic(s))`,
            ...diagnostics.map((d) => `- **${d.code}** (\`${d.path}\`): ${d.message}`),
          ].join('\n');

      return makeToolResponse(md, {
        ok: Boolean(out.ok),
        mode,
        pageName,
        contractDigest: out.contractDigest || null,
        diagnostics,
        ...(out.ok && !verifyOnly && includeHtml ? { html: out.html } : {}),
        draw_ops: drawOps,
        sectionMeasurements: out.sectionMeasurements || [],
        contrastReport: out.contrastReport || null,
        metrics: out.metrics || null,
        outputSha256: out.outputSha256 || null,
        ...(htmlWrittenTo ? { htmlWrittenTo } : {}),
        ...(drawOpsWrittenTo ? { drawOpsWrittenTo } : {}),
        receipt: execRes.receipt || null,
      });
    }

    default:
      return makeToolResponse(`Unknown MCP tool: ${name}`, { ok: false, code: 'UNKNOWN_TOOL' }, { isError: true });
  }
}
