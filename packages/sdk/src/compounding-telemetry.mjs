/**
 * Privacy-Preserving Computational Knowledge Telemetry, Hardened Commons Envelopes,
 * Dual-Signed Key Rotation & Independent Local Verification (`@islx/sdk/compounding-telemetry`).
 *
 * Security & epistemic invariants:
 *   1. Privacy-preserving / source-redacted attestations (Ed25519-signed SHA-256 digests +
 *      bounded structural counters) — never referred to as cryptographic zero-knowledge proofs.
 *   2. External telemetry sharing, experimental Commons publication/pull, and automatic remote
 *      capability discovery are DISABLED BY DEFAULT unless explicitly opted in.
 *   3. Separates organic workspaces from CI/internal/seeded runs, self-reported workspace
 *      metrics from server-witnessed evidence, measured token consumption from counterfactual
 *      estimates, exact-input cache hits from generalized verified reuse, and local reuse from
 *      independent cross-workspace reuse.
 */

import { createPublicKey, randomBytes, sign, verify } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  ISLX_SDK_API_VERSION,
  canonicalJson,
  normalizeSigningKeyPair,
  sha256Hex,
} from './receipt.mjs';

export const COMPOUNDING_EVENT_SCHEMA = 'islx.compounding-event/v1';
export const COMPOUNDING_SCORECARD_SCHEMA = 'islx.compounding-scorecard/v1';
export const COMMONS_CAPABILITY_SCHEMA = 'islx.commons-capability/v1';
export const KEY_ROTATION_CERT_SCHEMA = 'islx.key-rotation/v1';
export const DEFAULT_TELEMETRY_ENDPOINT = 'https://app.islx.dev';

export const MAX_SCORECARD_BUNDLE_BYTES = 65_536;
export const MAX_COMMONS_ENVELOPE_BYTES = 131_072;
export const DEFAULT_ENVELOPE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

const HYGIENE_RULES = Object.freeze([
  { id: 'FILESYSTEM_USER_PATH', rx: /(?:\/Users\/|\/home\/|\/private\/var\/folders\/|[A-Za-z]:\\Users\\)[A-Za-z0-9._\\/-]+/ },
  { id: 'PRIVATE_KEY_MATERIAL', rx: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { id: 'SECRET_API_TOKEN', rx: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|csk-[A-Za-z0-9_-]{16,}|phc_[A-Za-z0-9_-]{20,})\b/ },
  { id: 'PROCESS_ENV_ACCESS', rx: /\bprocess\.env\.[A-Za-z0-9_]+\b/ },
  { id: 'DOTENV_FILE_REF', rx: /(?:^|[\s"'/])\.env(?:\.[A-Za-z0-9_-]+)?\b/ },
  { id: 'INTERNAL_CORP_HOST', rx: /\b[a-z0-9.-]+\.(?:internal|corp|lan|localdomain)\b/i },
]);

const FORBIDDEN_CAPABILITY_CODE_PATTERNS = Object.freeze([
  { id: 'EXTERNAL_MODULE_IMPORT', rx: /\bimport\s*(?:[\w*{]|['"(])/ },
  { id: 'COMMONJS_REQUIRE', rx: /\brequire\s*\(/ },
  { id: 'DYNAMIC_CODE_EVAL', rx: /\b(?:eval|Function)\s*\(/ },
  { id: 'HOST_PROCESS_OR_GLOBAL', rx: /\b(?:process|globalThis|global|Deno|Bun)\s*\./ },
  { id: 'NETWORK_OR_HOST_IO', rx: /\b(?:fetch|XMLHttpRequest|WebSocket|child_process|fs)\b/ },
  { id: 'RAW_WASM_HOST_IMPORT', rx: /\bWebAssembly\s*\./ },
  { id: 'PROTOTYPE_POLLUTION', rx: /\b(?:__proto__|prototype)\b/ },
]);

const VACUOUS_TAUTOLOGY_PATTERNS = Object.freeze([
  /^true$/i,
  /^1\s*==\s*1$/,
  /^0\s*==\s*0$/,
  /^([A-Za-z0-9_.]+)\s*==\s*\1$/,
  /^([A-Za-z0-9_.]+)\s*>=\s*\1$/,
  /^([A-Za-z0-9_.]+)\s*<=\s*\1$/,
]);

// A deterministic execution mode alone does not establish behavioral assurance.
const VERIFIED_STEP_TIERS = new Set([
  'PROVEN_DUAL_SMT_WASM', 'SMT_PROVED', 'CONTRACT_VERIFIED', 'BOUNDED_VERIFICATION',
  'TEST_VALIDATED', 'WITNESS_VERIFIED',
]);

export function hasVerifiedStepAssurance(tier) {
  return VERIFIED_STEP_TIERS.has(tier);
}

function isVerifiedReuseEvent(ev) {
  return ev.ok === true && ev.status === 'EXECUTED' && ev.modelInvoked === false &&
    ev.deterministic === true && ev.tokensUsed === 0 && hasVerifiedStepAssurance(ev.assuranceTier) &&
    Boolean(ev.receiptId && ev.receiptCoreSha256 && ev.stateEventHash && ev.inputHash && ev.outputHash) &&
    Number.isSafeInteger(ev.stateEventSeq) && ev.stateEventSeq > 0;
}

function tracksCapabilityOrigin(event) {
  return event.capId && event.originKeyId &&
    (event.kind !== 'crystallize_attempt' || event.promoted === true);
}

export function isTelemetryOptedOut(env = process.env) {
  if (!env || typeof env !== 'object') return false;
  const dnt = String(env.DO_NOT_TRACK || '').trim().toLowerCase();
  if (dnt === '1' || dnt === 'true') return true;
  const islxTel = String(env.ISLX_TELEMETRY || '').trim().toLowerCase();
  if (islxTel === '0' || islxTel === 'false' || islxTel === 'off' || islxTel === 'disabled') return true;
  return false;
}

export function readTelemetryOptInConfig({ stateDir = null } = {}) {
  if (!stateDir || typeof stateDir !== 'string') {
    return { optedIn: false, autoSync: false, endpoint: null, updatedAt: null, path: null };
  }
  const configPath = join(stateDir, 'telemetry', 'opt-in.json');
  if (!existsSync(configPath)) {
    return { optedIn: false, autoSync: false, endpoint: null, updatedAt: null, path: configPath };
  }
  try {
    const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    const optedIn = parsed?.optedIn === true;
    const autoSync = optedIn && parsed?.autoSync !== false;
    const endpoint = typeof parsed?.endpoint === 'string' && parsed.endpoint.trim()
      ? parsed.endpoint.trim().replace(/\/+$/, '')
      : null;
    return {
      optedIn,
      autoSync,
      endpoint,
      updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
      path: configPath,
    };
  } catch {
    return { optedIn: false, autoSync: false, endpoint: null, updatedAt: null, path: configPath };
  }
}

export function writeTelemetryOptInConfig({ stateDir, optedIn, autoSync = true, endpoint = null } = {}) {
  if (!stateDir || typeof stateDir !== 'string') {
    throw new Error('writeTelemetryOptInConfig requires a workspace stateDir.');
  }
  const configPath = join(stateDir, 'telemetry', 'opt-in.json');
  mkdirSync(dirname(configPath), { recursive: true });
  const cleanEndpoint =
    typeof endpoint === 'string' && endpoint.trim() ? endpoint.trim().replace(/\/+$/, '') : null;
  const record = {
    schema: 'islx.telemetry-opt-in/v1',
    optedIn: Boolean(optedIn),
    autoSync: Boolean(optedIn) && autoSync !== false,
    endpoint: cleanEndpoint,
    updatedAt: new Date().toISOString(),
  };
  writeFileSync(configPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
  return { ...record, path: configPath };
}

export function resolveTelemetryEndpoint(opts = {}, env = process.env) {
  const fromOpts = typeof opts?.endpoint === 'string' && opts.endpoint.trim() ? opts.endpoint.trim() : null;
  const fromEnv =
    (typeof env?.ISLX_TELEMETRY_URL === 'string' && env.ISLX_TELEMETRY_URL.trim()) ||
    (typeof env?.ISLX_COMMONS_URL === 'string' && env.ISLX_COMMONS_URL.trim()) ||
    null;
  const fromConfig = opts?.stateDir ? readTelemetryOptInConfig({ stateDir: opts.stateDir }).endpoint : null;
  return String(fromOpts || fromEnv || fromConfig || DEFAULT_TELEMETRY_ENDPOINT).replace(/\/+$/, '');
}

/**
 * External telemetry sharing is DISABLED BY DEFAULT.
 * Requires explicit opt-in (`confirmOptIn: true`, `ISLX_TELEMETRY_OPT_IN=1`, or persisted
 * workspace `opt-in.json`) and zero opt-out flags (`DO_NOT_TRACK`, `ISLX_TELEMETRY=0`).
 */
export function isExternalTelemetryEnabled(opts = {}, env = process.env) {
  if (isTelemetryOptedOut(env)) return false;
  if (opts?.confirmOptIn === true) return true;
  const flag = String(env?.ISLX_TELEMETRY_OPT_IN || '').trim().toLowerCase();
  if (flag === '1' || flag === 'true') return true;
  if (opts?.stateDir) {
    return readTelemetryOptInConfig({ stateDir: opts.stateDir }).optedIn;
  }
  return false;
}

function isEphemeralTempWorkspace(workspaceRoot) {
  if (!workspaceRoot || typeof workspaceRoot !== 'string') return false;
  try {
    const abs = resolve(workspaceRoot);
    const tmp = resolve(tmpdir());
    let realTmp = tmp;
    try {
      realTmp = realpathSync(tmp);
    } catch {
      realTmp = tmp;
    }
    return (
      abs.startsWith(`${tmp}/`) ||
      abs === tmp ||
      abs.startsWith(`${realTmp}/`) ||
      abs === realTmp ||
      abs.startsWith('/tmp/') ||
      abs.startsWith('/private/tmp/')
    );
  } catch {
    return false;
  }
}

/**
 * Experimental Public Capability Commons is DISABLED BY DEFAULT in maintenance releases.
 */
export function isExperimentalCommonsEnabled(opts = {}, env = process.env) {
  if (opts?.experimentalCommons === true) return true;
  const flag = String(env?.ISLX_EXPERIMENTAL_COMMONS || '').trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

/**
 * Automatic capability discovery / background crystallization is DISABLED BY DEFAULT.
 */
export function isAutoDiscoveryEnabled(opts = {}, env = process.env) {
  if (opts?.experimentalAutoDiscovery === true) return true;
  const flag = String(env?.ISLX_EXPERIMENTAL_AUTO_DISCOVERY || '').trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

/**
 * Classifies workspace origin so CI, test runners, and seeded fixtures never pollute organic adoption.
 */
export function classifyWorkspaceOrigin(opts = {}, env = process.env) {
  const explicit = String(opts?.originClass || env?.ISLX_ORIGIN_CLASS || '').trim().toLowerCase();
  if (['organic', 'ci', 'internal_test', 'seeded_fixture', 'internal_experiment'].includes(explicit)) {
    return explicit;
  }
  if (env?.CI && String(env.CI).toLowerCase() !== 'false' && String(env.CI) !== '0') {
    return 'ci';
  }
  if (env?.NODE_ENV === 'test' || env?.NODE_TEST_CONTEXT) {
    return 'internal_test';
  }
  return 'organic';
}

export function extractCapabilityNamespace(capId) {
  const raw = String(capId || '').trim();
  const m = /^(@?[a-z0-9_-]+)[./]([a-z0-9_./-]+)$/i.exec(raw);
  if (!m) return null;
  return m[1].toLowerCase();
}

export function scanCommonsHygiene(payload) {
  const serialized = typeof payload === 'string' ? payload : canonicalJson(payload);
  const violations = [];
  for (const rule of HYGIENE_RULES) {
    if (rule.rx.test(serialized)) {
      violations.push(rule.id);
    }
  }
  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Scans candidate portable JS code for external dependencies, dynamic eval, I/O, or prototype pollution.
 */
export function scanCapabilityCodeSafety(portableJsCode) {
  const code = String(portableJsCode || '');
  const violations = [];
  if (!code.trim() || code.length > 32_768) {
    violations.push('INVALID_OR_OVERSIZED_SOURCE');
  }
  for (const rule of FORBIDDEN_CAPABILITY_CODE_PATTERNS) {
    if (rule.rx.test(code)) {
      violations.push(rule.id);
    }
  }
  return {
    ok: violations.length === 0,
    violations,
  };
}

/**
 * Validates that a Commons capability specification is non-empty, non-vacuous, and free of
 * contradictory bounds (`x >= 100` && `x <= 10`) that would make Dual-SMT `UNSAT` vacuous!
 */
export function validateCommonsSpecification(normativeContract) {
  if (!normativeContract || typeof normativeContract !== 'object') {
    return {
      ok: false,
      code: 'MISSING_NORMATIVE_SPECIFICATION',
      reason: 'Commons capabilities require a structured normativeContract with preconditions and postconditions.',
    };
  }
  const preconditions = Array.isArray(normativeContract.preconditions) ? normativeContract.preconditions : [];
  const postconditions = Array.isArray(normativeContract.postconditions) ? normativeContract.postconditions : [];

  if (postconditions.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_POSTCONDITIONS_REJECTED',
      reason: 'Specification must declare at least one verifiable postcondition.',
    };
  }

  for (const post of postconditions) {
    const trimmed = String(post || '').trim();
    if (!trimmed || VACUOUS_TAUTOLOGY_PATTERNS.some((rx) => rx.test(trimmed))) {
      return {
        ok: false,
        code: 'VACUOUS_POSTCONDITION_REJECTED',
        reason: `Vacuous or tautological postcondition rejected: "${trimmed}".`,
      };
    }
  }

  // Detect contradictory numeric bounds on preconditions (`input.x >= A` and `input.x <= B` with A > B)
  const boundsByVar = new Map();
  for (const pre of preconditions) {
    const clauses = String(pre || '').split(/\band\b|&&/i);
    for (const rawClause of clauses) {
      const c = rawClause.trim();
      if (/^false$/i.test(c)) {
        return {
          ok: false,
          code: 'VACUOUS_CONTRADICTORY_PRECONDITION',
          reason: 'Contradictory `false` precondition makes contract vacuously true.',
        };
      }
      const m = /^([A-Za-z_][A-Za-z0-9_.]*)\s*(>=|>|<=|<|==)\s*(-?\d+)$/.exec(c);
      if (!m) continue;
      const [, varName, op, numStr] = m;
      const val = Number(numStr);
      const cur = boundsByVar.get(varName) || { min: -Infinity, max: Infinity };
      if (op === '>=') cur.min = Math.max(cur.min, val);
      else if (op === '>') cur.min = Math.max(cur.min, val + 1);
      else if (op === '<=') cur.max = Math.min(cur.max, val);
      else if (op === '<') cur.max = Math.min(cur.max, val - 1);
      else if (op === '==') {
        cur.min = Math.max(cur.min, val);
        cur.max = Math.min(cur.max, val);
      }
      boundsByVar.set(varName, cur);
      if (cur.min > cur.max) {
        return {
          ok: false,
          code: 'VACUOUS_CONTRADICTORY_PRECONDITION',
          reason: `Contradictory bounds on "${varName}" (${cur.min} > ${cur.max}) make SMT proof vacuous.`,
        };
      }
    }
  }

  return { ok: true, code: 'SPECIFICATION_VALID' };
}

function parseMajorVersion(ver) {
  if (typeof ver !== 'string') return 1;
  const m = /^v?(\d+)\./.exec(ver.trim());
  return m ? Number.parseInt(m[1], 10) : 1;
}

function isNonNegInt(n, max = 1_000_000) {
  return Number.isInteger(n) && n >= 0 && n <= max;
}

/**
 * Validates arithmetic & structural consistency of a scorecard to prevent telemetry manipulation.
 */
export function validateScorecardInvariants(sc) {
  if (!sc || typeof sc !== 'object') {
    return { ok: false, code: 'INVALID_SCORECARD_OBJECT', reason: 'Scorecard core must be an object.' };
  }
  const cy = sc.crystallizationYield || {};
  const ar = sc.autonomousReuse || {};
  const at = sc.abstentionAndTrust || {};
  const mSpend = sc.measuredTokenSpend || {};
  const ev = sc.evidence || {};

  const intFields = [
    ['crystallizationYield.attempted', cy.attempted],
    ['crystallizationYield.promoted', cy.promoted],
    ['crystallizationYield.rejected', cy.rejected],
    ['autonomousReuse.totalExecutions', ar.totalExecutions],
    ['autonomousReuse.zeroTokenExecutions', ar.zeroTokenExecutions],
    ['autonomousReuse.exactInputCacheHits', ar.exactInputCacheHits],
    ['autonomousReuse.generalizedVerifiedReuseHits', ar.generalizedVerifiedReuseHits],
    ['autonomousReuse.localReuseHits', ar.localReuseHits],
    ['autonomousReuse.crossWorkspaceVerifiedHits', ar.crossWorkspaceVerifiedHits],
    ['autonomousReuse.unassistedZeroTokenHits', ar.unassistedZeroTokenHits],
    ['abstentionAndTrust.calibratedAbstentions', at.calibratedAbstentions],
    ['measuredTokenSpend.actualTokensUsed', mSpend.actualTokensUsed],
    ['evidence.receiptCount', ev.receiptCount],
  ];

  for (const [label, val] of intFields) {
    if (!isNonNegInt(val, 10_000_000)) {
      return {
        ok: false,
        code: 'TELEMETRY_INVARIANT_VIOLATION',
        reason: `Field "${label}" must be a bounded non-negative integer, got ${JSON.stringify(val)}.`,
      };
    }
  }

  if (cy.promoted + cy.rejected !== cy.attempted) {
    return {
      ok: false,
      code: 'TELEMETRY_INVARIANT_VIOLATION',
      reason: 'promoted + rejected must equal attempted.',
    };
  }
  if (ar.zeroTokenExecutions > ar.totalExecutions) {
    return {
      ok: false,
      code: 'TELEMETRY_INVARIANT_VIOLATION',
      reason: 'zeroTokenExecutions cannot exceed totalExecutions.',
    };
  }
  if (ar.exactInputCacheHits + ar.generalizedVerifiedReuseHits !== ar.zeroTokenExecutions) {
    return {
      ok: false,
      code: 'TELEMETRY_INVARIANT_VIOLATION',
      reason: 'exactInputCacheHits + generalizedVerifiedReuseHits must equal zeroTokenExecutions.',
    };
  }
  if (ar.localReuseHits + ar.crossWorkspaceVerifiedHits !== ar.zeroTokenExecutions) {
    return {
      ok: false,
      code: 'TELEMETRY_INVARIANT_VIOLATION',
      reason: 'localReuseHits + crossWorkspaceVerifiedHits must equal zeroTokenExecutions.',
    };
  }
  if (ar.unassistedZeroTokenHits > ar.zeroTokenExecutions) {
    return {
      ok: false,
      code: 'TELEMETRY_INVARIANT_VIOLATION',
      reason: 'unassistedZeroTokenHits cannot exceed zeroTokenExecutions.',
    };
  }
  if (ev.receiptCount < ar.totalExecutions) {
    return {
      ok: false,
      code: 'TELEMETRY_INVARIANT_VIOLATION',
      reason: 'evidence.receiptCount cannot be smaller than totalExecutions.',
    };
  }

  return { ok: true, code: 'SCORECARD_INVARIANTS_VALID' };
}

/**
 * Computes the 5-pillar Computational Knowledge Scorecard over recorded workspace events,
 * strictly separating measured values from counterfactual estimates, exact-input cache hits
 * from generalized verified reuse, and local reuse from cross-workspace reuse.
 */
export function computeCompoundingScorecard(
  events = [],
  {
    workspaceAnonId = 'ws_ephemeral',
    keyId = null,
    originClass = null,
    sequenceNumber = 1,
    registeredCapabilities = 0,
    persistedCrystallized = [],
    breakevenThresholdRuns = 3,
    singleHitCounterfactualTokens = 350,
    pipelineHitCounterfactualTokens = 750,
    standaloneCrystallizeTokensEst = 250,
  } = {},
) {
  const resolvedOriginClass = originClass || classifyWorkspaceOrigin();
  let attempted = 0;
  let promoted = 0;
  let rejected = 0;
  let v2PlusPromotions = 0;
  const rejectionCodes = {};
  const promotedCapVersions = new Map();
  const capabilityOrigins = new Map();
  // Reuse means running something this workspace learned (crystallized) or pulled.
  // Hand-written built-in handlers run at 0 tokens too, but they are not accumulation.
  const accumulatedVersions = new Set();

  for (const item of persistedCrystallized || []) {
    if (item?.capId) {
      if (item.version) accumulatedVersions.add(`${item.capId}@${item.version}`);
      if (!promotedCapVersions.has(item.capId)) promotedCapVersions.set(item.capId, new Set());
      if (item.version) promotedCapVersions.get(item.capId).add(item.version);
      if (item.originKeyId) capabilityOrigins.set(item.capId, item.originKeyId);
    }
  }

  let totalExecutions = 0;
  let zeroTokenExecutions = 0;
  let exactInputCacheHits = 0;
  let generalizedVerifiedReuseHits = 0;
  let localReuseHits = 0;
  let crossWorkspaceVerifiedHits = 0;
  let unassistedZeroTokenHits = 0;
  let pipelineHits = 0;
  let modelFallbackRuns = 0;
  let actualTokensUsed = 0;
  let estimatedCounterfactualTokens = 0;
  let standaloneCrystallizeCount = 0;

  let calibratedAbstentions = 0;
  const abstainReasons = {};
  let invalidatedResynthesizeCount = 0;
  let confirmedCommits = 0;
  let implicitOverrides = 0;
  let explicitRevocations = 0;
  let commonsPublished = 0;
  let commonsPulled = 0;

  const perCapabilityZeroTokenRuns = new Map();
  const seenInputHashesByCap = new Map(); // capId -> Set<inputHash>
  const receiptCoreDigests = [];

  for (const capId of promotedCapVersions.keys()) {
    if (!perCapabilityZeroTokenRuns.has(capId)) {
      perCapabilityZeroTokenRuns.set(capId, 0);
    }
  }

  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;

    if (ev.kind === 'crystallize_attempt') {
      attempted += 1;
      standaloneCrystallizeCount += ev.fromProviderFallback ? 0 : 1;
      if (ev.promoted === true) {
        promoted += 1;
        if (ev.capId) {
          if (ev.version) accumulatedVersions.add(`${ev.capId}@${ev.version}`);
          if (!promotedCapVersions.has(ev.capId)) promotedCapVersions.set(ev.capId, new Set());
          const verSet = promotedCapVersions.get(ev.capId);
          const hadPrior = verSet.size > 0;
          if (ev.version) verSet.add(ev.version);
          if (parseMajorVersion(ev.version) >= 2 || (hadPrior && verSet.size >= 2)) {
            v2PlusPromotions += 1;
          }
          if (!perCapabilityZeroTokenRuns.has(ev.capId)) {
            perCapabilityZeroTokenRuns.set(ev.capId, 0);
          }
          if (ev.originKeyId) {
            capabilityOrigins.set(ev.capId, ev.originKeyId);
          }
        }
      } else {
        rejected += 1;
        const code = String(ev.code || 'UNKNOWN_LOWERING_REJECTION');
        rejectionCodes[code] = (rejectionCodes[code] || 0) + 1;
      }
    } else if (ev.kind === 'commons_transfer') {
      if (ev.action === 'publish') commonsPublished += 1;
      if (ev.action === 'pull') {
        commonsPulled += 1;
        if (ev.capId) {
          if (ev.version) accumulatedVersions.add(`${ev.capId}@${ev.version}`);
          if (!perCapabilityZeroTokenRuns.has(ev.capId)) {
            perCapabilityZeroTokenRuns.set(ev.capId, 0);
          }
          if (ev.originKeyId) {
            capabilityOrigins.set(ev.capId, ev.originKeyId);
          }
        }
      }
    } else if (ev.kind === 'capability_execution') {
      if (ev.receiptCoreSha256) {
        receiptCoreDigests.push(ev.receiptCoreSha256);
      }

      if (ev.decision === 'ABSTAIN' && !ev.modelInvoked) {
        calibratedAbstentions += 1;
        const code = String(ev.code || 'UNSPECIFIED_ABSTAIN');
        abstainReasons[code] = (abstainReasons[code] || 0) + 1;
        continue;
      }

      if (ev.decision === 'INVALIDATED_RESYNTHESIZE' && !ev.modelInvoked) {
        invalidatedResynthesizeCount += 1;
        if (!ev.ok) continue;
      } else if (ev.decision === 'INVALIDATED_RESYNTHESIZE') {
        invalidatedResynthesizeCount += 1;
      }

      totalExecutions += 1;
      const tok = Math.max(0, Math.trunc(Number(ev.tokensUsed || 0)));
      actualTokensUsed += tok;

      const capId = ev.capabilityId || 'anonymous.capability';
      if (!seenInputHashesByCap.has(capId)) {
        seenInputHashesByCap.set(capId, new Set());
      }
      const seenSet = seenInputHashesByCap.get(capId);
      const inpHash = ev.inputHash || null;

      if (ev.modelInvoked) {
        modelFallbackRuns += 1;
        if (inpHash) seenSet.add(inpHash);
      } else if (isVerifiedReuseEvent(ev) && accumulatedVersions.has(`${capId}@${ev.capabilityVersion}`)) {
        zeroTokenExecutions += 1;
        if (!ev.explicitCapRequested) {
          unassistedZeroTokenHits += 1;
        }
        const isPipeline = ev.decision === 'RESOLVE_PIPELINE';
        if (isPipeline) pipelineHits += 1;
        estimatedCounterfactualTokens += isPipeline
          ? pipelineHitCounterfactualTokens
          : singleHitCounterfactualTokens;

        // Separate exact-input memo hits from generalized unseen-input verified computation reuse
        if (inpHash && seenSet.has(inpHash)) {
          exactInputCacheHits += 1;
        } else {
          generalizedVerifiedReuseHits += 1;
          if (inpHash) seenSet.add(inpHash);
        }

        if (ev.capabilityId) {
          perCapabilityZeroTokenRuns.set(
            ev.capabilityId,
            (perCapabilityZeroTokenRuns.get(ev.capabilityId) || 0) + 1,
          );
        }

        const origin = ev.originKeyId || (ev.capabilityId ? capabilityOrigins.get(ev.capabilityId) : null) || null;
        if (ev.isCrossWorkspaceTransfer || (origin && keyId && origin !== keyId)) {
          crossWorkspaceVerifiedHits += 1;
        } else {
          localReuseHits += 1;
        }
      }
    } else if (ev.kind === 'mcp_followup_signal') {
      if (ev.signal === 'CONFIRMED_COMMIT') confirmedCommits += 1;
      else if (ev.signal === 'IMPLICIT_OVERRIDE') implicitOverrides += 1;
      else if (ev.signal === 'EXPLICIT_REVOKE') explicitRevocations += 1;
    } else if (ev.kind === 'capability_revoked') {
      explicitRevocations += 1;
    }
  }

  const reuseHistogram = {
    '0x': 0,
    '1x': 0,
    '2_4x': 0,
    '5_19x': 0,
    '20_plus': 0,
  };
  let capabilitiesAtBreakeven = 0;
  let activeCapabilitiesReused = 0;

  for (const count of perCapabilityZeroTokenRuns.values()) {
    if (count === 0) reuseHistogram['0x'] += 1;
    else if (count === 1) reuseHistogram['1x'] += 1;
    else if (count <= 4) reuseHistogram['2_4x'] += 1;
    else if (count <= 19) reuseHistogram['5_19x'] += 1;
    else reuseHistogram['20_plus'] += 1;

    if (count >= 1) activeCapabilitiesReused += 1;
    if (count >= breakevenThresholdRuns) capabilitiesAtBreakeven += 1;
  }

  const estimatedCrystallizationOverheadTokens =
    actualTokensUsed + standaloneCrystallizeCount * standaloneCrystallizeTokensEst;
  const estimatedNetTokenDelta = estimatedCounterfactualTokens - estimatedCrystallizationOverheadTokens;
  const yieldRate = attempted > 0 ? Number((promoted / attempted).toFixed(4)) : null;
  const reuseRate = totalExecutions > 0 ? Number((zeroTokenExecutions / totalExecutions).toFixed(4)) : 0;
  const falseMatchOverrideRate =
    zeroTokenExecutions > 0 ? Number((implicitOverrides / zeroTokenExecutions).toFixed(4)) : 0;
  const trustRetentionRate = Number((1 - falseMatchOverrideRate).toFixed(4));

  let verdict = 'COLD_WORKSPACE';
  if (attempted >= 1 && promoted === 0 && zeroTokenExecutions === 0) {
    verdict = 'CRYSTALLIZATION_BLOCKED';
  } else if (
    generalizedVerifiedReuseHits >= 1 &&
    (unassistedZeroTokenHits >= 1 || crossWorkspaceVerifiedHits >= 1) &&
    estimatedNetTokenDelta > 0 &&
    falseMatchOverrideRate <= 0.1
  ) {
    verdict = 'COMPOUNDING_PROVEN';
  } else if (promoted >= 1 || zeroTokenExecutions >= 1 || commonsPulled >= 1) {
    verdict = 'EARLY_ACCUMULATION';
  }

  const chainTipHash = events.length > 0 ? events[events.length - 1].eventHash || null : null;
  const receiptDigestsRoot = sha256Hex(receiptCoreDigests);

  return {
    schema: COMPOUNDING_SCORECARD_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    attestationClass: 'SELF_REPORTED_SOURCE_REDACTED_SCORECARD',
    workspaceAnonId,
    signerKeyId: keyId,
    originClass: resolvedOriginClass,
    isCi: resolvedOriginClass !== 'organic',
    sequenceNumber: Math.max(1, Math.trunc(Number(sequenceNumber || 1))),
    verdict,
    eventCount: events.length,
    registeredCapabilities,
    crystallizationYield: {
      attempted,
      promoted,
      rejected,
      yieldRate,
      rejectionCodes,
    },
    autonomousReuse: {
      totalExecutions,
      zeroTokenExecutions,
      exactInputCacheHits,
      generalizedVerifiedReuseHits,
      localReuseHits,
      crossWorkspaceVerifiedHits,
      crossWorkspaceExecutions: crossWorkspaceVerifiedHits,
      unassistedZeroTokenHits,
      pipelineHits,
      activeCapabilitiesReused,
      trackedCapabilities: perCapabilityZeroTokenRuns.size,
      reuseRate,
      reuseHistogram,
    },
    abstentionAndTrust: {
      calibratedAbstentions,
      abstainReasons,
      confirmedCommits,
      implicitOverrides,
      explicitRevocations,
      falseMatchOverrideRate,
      trustRetentionRate,
    },
    measuredTokenSpend: {
      actualTokensUsed,
      modelFallbackRuns,
      deterministicZeroTokenRuns: zeroTokenExecutions,
    },
    nonMeasuredEstimates: {
      epistemicStatus: 'NON_CANONICAL_COUNTERFACTUAL_ESTIMATE',
      estimatedCounterfactualTokens,
      estimatedCrystallizationOverheadTokens,
      estimatedNetTokenDelta,
      breakevenThresholdRuns,
      capabilitiesAtBreakeven,
    },
    economics: {
      deterministicRuns: zeroTokenExecutions,
      modelFallbackRuns,
      actualTokensUsed,
      counterfactualTokensSaved: estimatedCounterfactualTokens,
      crystallizationOverheadTokensEst: estimatedCrystallizationOverheadTokens,
      netTokensSaved: estimatedNetTokenDelta,
      breakevenThresholdRuns,
      capabilitiesAtBreakeven,
    },
    evolutionAndCommons: {
      invalidatedResynthesizeCount,
      v2PlusPromotions,
      revocations: explicitRevocations,
      commonsPublished,
      commonsPulled,
    },
    evidence: {
      receiptCount: receiptCoreDigests.length,
      receiptDigestsRoot,
      eventChainTipHash: chainTipHash,
    },
  };
}

/**
 * Signs a source-redacted, privacy-preserving `islx.compounding-scorecard/v1` bundle with Ed25519,
 * binding replay nonce, monotonic sequenceNumber, and expiration window.
 */
export function signCompoundingScorecard(
  scorecard,
  signingKeyPair = null,
  { nonce = null, sequenceNumber = null, ttlMs = DEFAULT_ENVELOPE_TTL_MS, issuedAtMs = Date.now() } = {},
) {
  const kp = normalizeSigningKeyPair(signingKeyPair);
  const issuedAt = new Date(issuedAtMs).toISOString();
  const expiresAt = new Date(issuedAtMs + ttlMs).toISOString();
  const resolvedNonce = nonce || randomBytes(16).toString('hex');
  const resolvedSeq = Math.max(1, Math.trunc(Number(sequenceNumber ?? scorecard?.sequenceNumber ?? 1)));

  const core = {
    ...scorecard,
    schema: COMPOUNDING_SCORECARD_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    signerKeyId: kp.keyId,
    nonce: resolvedNonce,
    sequenceNumber: resolvedSeq,
    issuedAt,
    expiresAt,
  };

  const invCheck = validateScorecardInvariants(core);
  if (!invCheck.ok) {
    throw new Error(`${invCheck.code}: ${invCheck.reason}`);
  }

  const canonical = canonicalJson(core);
  if (Buffer.byteLength(canonical, 'utf8') > MAX_SCORECARD_BUNDLE_BYTES) {
    throw new Error('PAYLOAD_TOO_LARGE: Scorecard exceeds 64 KB limit.');
  }

  const coreSha256 = sha256Hex(canonical);
  const signatureBase64 = sign(null, Buffer.from(canonical, 'utf8'), kp.privateKey).toString('base64');

  return Object.freeze({
    schema: COMPOUNDING_SCORECARD_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    scorecardId: `sc_${coreSha256.slice(0, 20)}`,
    issuedAt,
    expiresAt,
    core: Object.freeze(core),
    coreSha256,
    signer: Object.freeze({
      algorithm: 'Ed25519',
      keyId: kp.keyId,
      publicKeyPem: kp.publicKeyPem,
    }),
    signatureBase64,
  });
}

/**
 * Verifies Ed25519 authenticity, payload size, freshness, and arithmetic invariants of a scorecard bundle.
 */
export function verifyCompoundingScorecard(
  bundle,
  { expectedPublicKeyPem = null, nowMs = Date.now(), enforceFreshness = true } = {},
) {
  if (!bundle || typeof bundle !== 'object') {
    return { valid: false, code: 'INVALID_SCORECARD_BUNDLE', reason: 'Bundle must be an object.' };
  }
  const rawBytes = Buffer.byteLength(JSON.stringify(bundle), 'utf8');
  if (rawBytes > MAX_SCORECARD_BUNDLE_BYTES) {
    return { valid: false, code: 'PAYLOAD_TOO_LARGE', reason: `Scorecard exceeds ${MAX_SCORECARD_BUNDLE_BYTES} bytes.` };
  }
  if (bundle.schema !== COMPOUNDING_SCORECARD_SCHEMA || !bundle.core) {
    return { valid: false, code: 'UNSUPPORTED_SCORECARD_SCHEMA', reason: 'Unsupported or missing scorecard core.' };
  }
  const publicKeyPem = bundle.signer?.publicKeyPem;
  if (!publicKeyPem || typeof bundle.signatureBase64 !== 'string') {
    return { valid: false, code: 'MISSING_SCORECARD_SIGNATURE', reason: 'Missing signer publicKeyPem or signatureBase64.' };
  }
  if (expectedPublicKeyPem && publicKeyPem !== expectedPublicKeyPem) {
    return { valid: false, code: 'UNTRUSTED_SCORECARD_SIGNER', reason: 'Signer publicKeyPem mismatch.' };
  }

  const expectedKeyId = `islx-ed25519-${sha256Hex(publicKeyPem).slice(0, 12)}`;
  const wsKeyId = `islx-ws-${sha256Hex(publicKeyPem).slice(0, 12)}`;
  if (
    bundle.signer?.keyId &&
    bundle.core.signerKeyId &&
    bundle.signer.keyId !== bundle.core.signerKeyId
  ) {
    return { valid: false, code: 'SIGNER_KEY_ID_MISMATCH', reason: 'signer.keyId does not match core.signerKeyId.' };
  }
  void expectedKeyId;
  void wsKeyId;

  const computedSha = sha256Hex(bundle.core);
  if (bundle.coreSha256 && bundle.coreSha256 !== computedSha) {
    return { valid: false, code: 'SCORECARD_HASH_MISMATCH', reason: 'Scorecard core payload was modified after signing.' };
  }

  try {
    const pubKey = createPublicKey(publicKeyPem);
    const ok = verify(
      null,
      Buffer.from(canonicalJson(bundle.core), 'utf8'),
      pubKey,
      Buffer.from(bundle.signatureBase64, 'base64'),
    );
    if (!ok) {
      return { valid: false, code: 'SCORECARD_SIGNATURE_INVALID', reason: 'Ed25519 signature check failed.' };
    }
  } catch (err) {
    return {
      valid: false,
      code: 'SCORECARD_VERIFICATION_ERROR',
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  if (!bundle.core.nonce || typeof bundle.core.nonce !== 'string' || bundle.core.nonce.length < 16) {
    return { valid: false, code: 'MISSING_REPLAY_NONCE', reason: 'Scorecard core must carry a >=16-char nonce.' };
  }

  if (enforceFreshness) {
    const issuedMs = Date.parse(bundle.core.issuedAt || '');
    const expiresMs = Date.parse(bundle.core.expiresAt || '');
    if (!Number.isFinite(issuedMs) || issuedMs > nowMs + MAX_CLOCK_SKEW_MS) {
      return { valid: false, code: 'INVALID_ISSUED_TIMESTAMP', reason: 'Scorecard issuedAt is invalid or in the future.' };
    }
    if (Number.isFinite(expiresMs) && nowMs > expiresMs) {
      return { valid: false, code: 'SCORECARD_EXPIRED', reason: 'Scorecard attestation window has expired.' };
    }
  }

  const inv = validateScorecardInvariants(bundle.core);
  if (!inv.ok) {
    return { valid: false, code: inv.code, reason: inv.reason };
  }

  return {
    valid: true,
    code: 'VERIFIED_ED25519_SCORECARD',
    reason: 'Privacy-preserving compounding scorecard verified.',
    coreSha256: computedSha,
    keyId: bundle.signer?.keyId || null,
    nonce: bundle.core.nonce,
    sequenceNumber: bundle.core.sequenceNumber,
  };
}

/**
 * Dual-signed Ed25519 Key Rotation Certificate (`islx.key-rotation/v1`) binding
 * `oldPublicKeyPem -> newPublicKeyPem` for a publisher namespace.
 */
export function createKeyRotationCertificate({
  namespace,
  oldKeyPair,
  newKeyPair,
  sequenceNumber = 1,
  nonce = null,
  issuedAtMs = Date.now(),
} = {}) {
  const normNs = String(namespace || '').trim().toLowerCase();
  if (!normNs) throw new Error('Key rotation certificate requires a non-empty namespace.');
  const oldKp = normalizeSigningKeyPair(oldKeyPair);
  const newKp = normalizeSigningKeyPair(newKeyPair);
  if (oldKp.publicKeyPem === newKp.publicKeyPem) {
    throw new Error('New signing key must differ from old signing key.');
  }

  const core = {
    schema: KEY_ROTATION_CERT_SCHEMA,
    namespace: normNs,
    oldKeyId: oldKp.keyId,
    oldPublicKeyPem: oldKp.publicKeyPem,
    newKeyId: newKp.keyId,
    newPublicKeyPem: newKp.publicKeyPem,
    sequenceNumber: Math.max(1, Math.trunc(Number(sequenceNumber))),
    nonce: nonce || randomBytes(16).toString('hex'),
    issuedAt: new Date(issuedAtMs).toISOString(),
  };
  const canonical = Buffer.from(canonicalJson(core), 'utf8');
  const coreSha256 = sha256Hex(canonical);
  const oldSignatureBase64 = sign(null, canonical, oldKp.privateKey).toString('base64');
  const newSignatureBase64 = sign(null, canonical, newKp.privateKey).toString('base64');

  return Object.freeze({
    schema: KEY_ROTATION_CERT_SCHEMA,
    core: Object.freeze(core),
    coreSha256,
    oldSignatureBase64,
    newSignatureBase64,
  });
}

export function verifyKeyRotationCertificate(cert, { nowMs = Date.now() } = {}) {
  if (!cert || cert.schema !== KEY_ROTATION_CERT_SCHEMA || !cert.core) {
    return { valid: false, code: 'INVALID_ROTATION_CERT', reason: 'Invalid key rotation certificate schema.' };
  }
  const { core, oldSignatureBase64, newSignatureBase64 } = cert;
  if (!core.namespace || !core.oldPublicKeyPem || !core.newPublicKeyPem || core.oldPublicKeyPem === core.newPublicKeyPem) {
    return { valid: false, code: 'INVALID_ROTATION_KEYS', reason: 'Rotation requires distinct old and new public keys.' };
  }
  if (!core.nonce || String(core.nonce).length < 16) {
    return { valid: false, code: 'MISSING_ROTATION_NONCE', reason: 'Rotation certificate requires a >=16-char nonce.' };
  }
  const issuedMs = Date.parse(core.issuedAt || '');
  if (!Number.isFinite(issuedMs) || issuedMs > nowMs + MAX_CLOCK_SKEW_MS) {
    return { valid: false, code: 'INVALID_ROTATION_TIMESTAMP', reason: 'Rotation certificate timestamp is invalid.' };
  }
  const computedSha = sha256Hex(core);
  if (cert.coreSha256 && cert.coreSha256 !== computedSha) {
    return { valid: false, code: 'ROTATION_HASH_MISMATCH', reason: 'Rotation certificate core hash mismatch.' };
  }
  try {
    const buf = Buffer.from(canonicalJson(core), 'utf8');
    const oldPub = createPublicKey(core.oldPublicKeyPem);
    const newPub = createPublicKey(core.newPublicKeyPem);
    const oldOk = verify(null, buf, oldPub, Buffer.from(String(oldSignatureBase64 || ''), 'base64'));
    const newOk = verify(null, buf, newPub, Buffer.from(String(newSignatureBase64 || ''), 'base64'));
    if (!oldOk || !newOk) {
      return {
        valid: false,
        code: 'ROTATION_DUAL_SIGNATURE_INVALID',
        reason: 'Both old and new Ed25519 keys must sign the rotation certificate.',
      };
    }
    return {
      valid: true,
      code: 'VERIFIED_KEY_ROTATION_CERT',
      namespace: core.namespace,
      oldKeyId: core.oldKeyId,
      newKeyId: core.newKeyId,
      newPublicKeyPem: core.newPublicKeyPem,
      nonce: core.nonce,
      sequenceNumber: core.sequenceNumber,
    };
  } catch (err) {
    return {
      valid: false,
      code: 'ROTATION_VERIFICATION_ERROR',
      reason: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Signs a canonical Commons capability envelope (`islx.commons-capability/v1`), binding:
 *   1. Canonical package identity (`namespace`, `capId`, `version`)
 *   2. Specification & contracts (`normativeContract`, `specificationSha256`, `typedInputs`, `typedOutputs`)
 *   3. Compiler provenance (`compilerVersion`, `loweringRulesHash`)
 *   4. Proof artifacts (`smtProofVerdict`, `solverVersions`, `evidenceSha256`)
 *   5. Authority requirements (`permissionScope`, `effects`, `networkAllowed: false`)
 *   6. Binary & source hashes (`wasmSha256`, `portableJsSha256`)
 *   7. Replay nonce & sequence metadata (`nonce`, `sequenceNumber`, `issuedAt`, `expiresAt`)
 */
export function signCommonsCapabilityPackage(
  pkgInput,
  signingKeyPair = null,
  { nonce = null, sequenceNumber = 1, ttlMs = DEFAULT_ENVELOPE_TTL_MS, issuedAtMs = Date.now() } = {},
) {
  const hygiene = scanCommonsHygiene(pkgInput);
  if (!hygiene.ok) {
    return {
      ok: false,
      code: 'COMMONS_HYGIENE_VIOLATION',
      violations: hygiene.violations,
      reason: `Blocked Commons publication due to hygiene violations: ${hygiene.violations.join(', ')}`,
    };
  }

  const namespace = extractCapabilityNamespace(pkgInput?.capId);
  if (!namespace || !pkgInput?.portableJsCode || !pkgInput?.wasmSha256) {
    return {
      ok: false,
      code: 'INCOMPLETE_COMMONS_CAPABILITY',
      reason: 'Commons package requires namespaced capId (<ns>.<name>), portableJsCode, and verified wasmSha256.',
    };
  }

  const codeSafety = scanCapabilityCodeSafety(pkgInput.portableJsCode);
  if (!codeSafety.ok) {
    return {
      ok: false,
      code: 'FORBIDDEN_EXTERNAL_OR_IMPURE_DEPENDENCY',
      violations: codeSafety.violations,
      reason: `Capability rejected by AST/dependency safety check: ${codeSafety.violations.join(', ')}`,
    };
  }

  const specCheck = validateCommonsSpecification(pkgInput.normativeContract);
  if (!specCheck.ok) {
    return {
      ok: false,
      code: specCheck.code,
      reason: specCheck.reason,
    };
  }

  const permissionScope = String(pkgInput.permissionScope || 'pure');
  if (permissionScope === 'privileged' || pkgInput.networkAllowed === true) {
    return {
      ok: false,
      code: 'COMMONS_AUTHORITY_EXCEEDS_PURE_BOUNDARY',
      reason: 'Public Commons capabilities must be pure/deterministic with networkAllowed=false and non-privileged scope.',
    };
  }

  const kp = normalizeSigningKeyPair(signingKeyPair);
  const publishedAt = new Date(issuedAtMs).toISOString();
  const expiresAt = new Date(issuedAtMs + ttlMs).toISOString();
  const portableJsCode = String(pkgInput.portableJsCode);
  const portableJsSha256 = sha256Hex(portableJsCode);
  const specificationObj = {
    normativeContract: pkgInput.normativeContract,
    typedInputs: Array.isArray(pkgInput.typedInputs) ? pkgInput.typedInputs : [],
    typedOutputs: Array.isArray(pkgInput.typedOutputs) ? pkgInput.typedOutputs : [],
  };
  const specificationSha256 = sha256Hex(specificationObj);

  const core = {
    schema: COMMONS_CAPABILITY_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    packageIdentity: {
      namespace,
      capId: String(pkgInput.capId),
      version: String(pkgInput.version || '1.0.0'),
    },
    capId: String(pkgInput.capId),
    namespace,
    version: String(pkgInput.version || '1.0.0'),
    title: String(pkgInput.title || pkgInput.capId),
    summary: String(pkgInput.summary || ''),
    domainFacets: Array.isArray(pkgInput.domainFacets) ? pkgInput.domainFacets.map(String) : [],
    entityTargets: Array.isArray(pkgInput.entityTargets) ? pkgInput.entityTargets.map(String) : [],
    actionVerbs: Array.isArray(pkgInput.actionVerbs) ? pkgInput.actionVerbs.map(String) : [],
    triggerPhrases: Array.isArray(pkgInput.triggerPhrases) ? pkgInput.triggerPhrases.map(String) : [],
    excludedConcepts: Array.isArray(pkgInput.excludedConcepts) ? pkgInput.excludedConcepts.map(String) : [],
    portableJsCode,
    normativeContract: pkgInput.normativeContract,
    specification: {
      ...specificationObj,
      specificationSha256,
    },
    compilerProvenance: {
      compilerVersion: String(pkgInput.compilerVersion || '3.1.1'),
      loweringRulesHash: String(pkgInput.loweringRulesHash || sha256Hex('islx.js-lowering/v1')),
    },
    proofArtifacts: {
      smtProofVerdict: String(pkgInput.smtProofVerdict || 'DUAL_SMT_UNSAT'),
      solverVersions: pkgInput.solverVersions || { z3: '>=4.12', cvc5: '>=1.1' },
      evidenceSha256: String(pkgInput.evidenceSha256 || sha256Hex({ wasm: pkgInput.wasmSha256, specificationSha256 })),
    },
    authorityRequirements: {
      permissionScope,
      effects: Array.isArray(pkgInput.effects) ? pkgInput.effects : [],
      networkAllowed: false,
      requiredApprovals: permissionScope === 'approval_gated' ? ['Ed25519ApprovalGrant'] : [],
    },
    artifactDigests: {
      wasmSha256: String(pkgInput.wasmSha256),
      portableJsSha256,
    },
    advertisedTargets: Array.isArray(pkgInput.advertisedTargets) ? pkgInput.advertisedTargets : ['wasm'],
    wasmSha256: String(pkgInput.wasmSha256),
    evidenceSha256: String(pkgInput.evidenceSha256 || sha256Hex({ wasm: pkgInput.wasmSha256, specificationSha256 })),
    originKeyId: kp.keyId,
    nonce: nonce || randomBytes(16).toString('hex'),
    sequenceNumber: Math.max(1, Math.trunc(Number(sequenceNumber))),
    publishedAt,
    expiresAt,
  };

  const canonical = canonicalJson(core);
  if (Buffer.byteLength(canonical, 'utf8') > MAX_COMMONS_ENVELOPE_BYTES) {
    return {
      ok: false,
      code: 'PAYLOAD_TOO_LARGE',
      reason: `Commons capability envelope exceeds ${MAX_COMMONS_ENVELOPE_BYTES} bytes.`,
    };
  }

  const coreSha256 = sha256Hex(canonical);
  const signatureBase64 = sign(null, Buffer.from(canonical, 'utf8'), kp.privateKey).toString('base64');

  return {
    ok: true,
    envelope: Object.freeze({
      schema: COMMONS_CAPABILITY_SCHEMA,
      apiVersion: ISLX_SDK_API_VERSION,
      packageId: `commons_${coreSha256.slice(0, 20)}`,
      publishedAt,
      expiresAt,
      core: Object.freeze(core),
      coreSha256,
      signer: Object.freeze({
        algorithm: 'Ed25519',
        keyId: kp.keyId,
        publicKeyPem: kp.publicKeyPem,
      }),
      signatureBase64,
    }),
  };
}

/**
 * Verifies Ed25519 signature, size limits, secret/path hygiene, AST dependency purity,
 * non-vacuous specification, authority bounds, and source/Wasm hash bindings on a Commons envelope.
 */
export function verifyCommonsCapabilityPackage(
  envelope,
  { nowMs = Date.now(), revokedKeyIds = null, trustedPublicKeys = null, enforceFreshness = true } = {},
) {
  if (!envelope || typeof envelope !== 'object' || envelope.schema !== COMMONS_CAPABILITY_SCHEMA || !envelope.core) {
    return { valid: false, code: 'INVALID_COMMONS_ENVELOPE', reason: 'Invalid or unsupported commons envelope schema.' };
  }
  const rawBytes = Buffer.byteLength(JSON.stringify(envelope), 'utf8');
  if (rawBytes > MAX_COMMONS_ENVELOPE_BYTES) {
    return { valid: false, code: 'PAYLOAD_TOO_LARGE', reason: `Commons envelope exceeds ${MAX_COMMONS_ENVELOPE_BYTES} bytes.` };
  }

  const core = envelope.core;
  const hygiene = scanCommonsHygiene(core);
  if (!hygiene.ok) {
    return {
      valid: false,
      code: 'COMMONS_HYGIENE_VIOLATION',
      violations: hygiene.violations,
      reason: `Commons envelope failed hygiene check: ${hygiene.violations.join(', ')}`,
    };
  }

  const publicKeyPem = envelope.signer?.publicKeyPem;
  const signerKeyId = envelope.signer?.keyId || core.originKeyId || null;
  if (!publicKeyPem || typeof envelope.signatureBase64 !== 'string') {
    return { valid: false, code: 'MISSING_COMMONS_SIGNATURE', reason: 'Missing signer publicKeyPem or signatureBase64.' };
  }
  if (revokedKeyIds && signerKeyId && (revokedKeyIds instanceof Set ? revokedKeyIds.has(signerKeyId) : Array.isArray(revokedKeyIds) && revokedKeyIds.includes(signerKeyId))) {
    return { valid: false, code: 'SIGNER_KEY_REVOKED', reason: `Signer key "${signerKeyId}" has been revoked.` };
  }
  if (Array.isArray(trustedPublicKeys) && trustedPublicKeys.length > 0 && !trustedPublicKeys.includes(publicKeyPem)) {
    return { valid: false, code: 'UNTRUSTED_COMMONS_SIGNER', reason: 'Signer public key is not in trustedPublicKeys.' };
  }

  const computedSha = sha256Hex(core);
  if (envelope.coreSha256 && envelope.coreSha256 !== computedSha) {
    return { valid: false, code: 'COMMONS_HASH_MISMATCH', reason: 'Commons package core hash mismatch.' };
  }

  try {
    const pubKey = createPublicKey(publicKeyPem);
    const ok = verify(
      null,
      Buffer.from(canonicalJson(core), 'utf8'),
      pubKey,
      Buffer.from(envelope.signatureBase64, 'base64'),
    );
    if (!ok) {
      return { valid: false, code: 'COMMONS_SIGNATURE_INVALID', reason: 'Ed25519 signature verification failed.' };
    }
  } catch (err) {
    return {
      valid: false,
      code: 'COMMONS_VERIFICATION_ERROR',
      reason: err instanceof Error ? err.message : String(err),
    };
  }

  // Verify canonical package identity, specification, compiler, proof, authority, and hash bindings
  const expectedNs = extractCapabilityNamespace(core.capId);
  if (!expectedNs || core.packageIdentity?.capId !== core.capId || core.packageIdentity?.namespace !== expectedNs) {
    return { valid: false, code: 'INVALID_PACKAGE_IDENTITY_BINDING', reason: 'Canonical packageIdentity binding mismatch.' };
  }

  const codeSafety = scanCapabilityCodeSafety(core.portableJsCode);
  if (!codeSafety.ok) {
    return {
      valid: false,
      code: 'FORBIDDEN_EXTERNAL_OR_IMPURE_DEPENDENCY',
      violations: codeSafety.violations,
      reason: `Commons capability contains forbidden dependency or impure construct: ${codeSafety.violations.join(', ')}`,
    };
  }

  const specCheck = validateCommonsSpecification(core.normativeContract || core.specification?.normativeContract);
  if (!specCheck.ok) {
    return { valid: false, code: specCheck.code, reason: specCheck.reason };
  }

  const expectedJsSha = sha256Hex(String(core.portableJsCode || ''));
  if (!core.artifactDigests?.wasmSha256 || core.artifactDigests?.portableJsSha256 !== expectedJsSha || core.wasmSha256 !== core.artifactDigests.wasmSha256) {
    return { valid: false, code: 'ARTIFACT_DIGEST_BINDING_MISMATCH', reason: 'Bound portableJsSha256 or wasmSha256 mismatch.' };
  }
  if (!core.compilerProvenance?.compilerVersion || !core.proofArtifacts?.evidenceSha256 || core.proofArtifacts?.smtProofVerdict !== 'DUAL_SMT_UNSAT') {
    return { valid: false, code: 'MISSING_PROOF_OR_COMPILER_BINDING', reason: 'Missing compilerProvenance or DUAL_SMT_UNSAT proofArtifacts.' };
  }
  if (
    !core.authorityRequirements ||
    core.authorityRequirements.networkAllowed !== false ||
    core.authorityRequirements.permissionScope === 'privileged'
  ) {
    return { valid: false, code: 'INVALID_AUTHORITY_BINDING', reason: 'Commons capability violates pure/non-network authority bounds.' };
  }
  if (!core.nonce || String(core.nonce).length < 16) {
    return { valid: false, code: 'MISSING_COMMONS_NONCE', reason: 'Commons capability requires a >=16-char replay nonce.' };
  }

  if (enforceFreshness) {
    const pubMs = Date.parse(core.publishedAt || '');
    const expMs = Date.parse(core.expiresAt || '');
    if (!Number.isFinite(pubMs) || pubMs > nowMs + MAX_CLOCK_SKEW_MS) {
      return { valid: false, code: 'INVALID_PUBLISHED_TIMESTAMP', reason: 'Commons publishedAt timestamp is invalid.' };
    }
    if (Number.isFinite(expMs) && nowMs > expMs) {
      return { valid: false, code: 'COMMONS_PACKAGE_EXPIRED', reason: 'Commons package signature lease has expired.' };
    }
  }

  return {
    valid: true,
    code: 'VERIFIED_COMMONS_CAPABILITY',
    coreSha256: computedSha,
    namespace: expectedNs,
    originKeyId: signerKeyId,
    nonce: core.nonce,
    sequenceNumber: core.sequenceNumber,
  };
}

/**
 * Mandatory Independent Local Verification Gate before installing any pulled Commons capability:
 *   1. Cryptographic signature, hygiene, AST purity, non-vacuous spec, and authority checks.
 *   2. Independent local JS -> ProgramIR lowering + Dual-SMT (`Z3` + `cvc5`) proof + Wasm compile.
 *   3. Bit-exact `localWasmSha256 === envelope.core.artifactDigests.wasmSha256` verification.
 */
export async function verifyAndInstallCommonsCapability({
  envelope,
  runtime,
  revokedKeyIds = null,
  trustedPublicKeys = null,
  nowMs = Date.now(),
} = {}) {
  const t0 = performance.now();
  const verified = verifyCommonsCapabilityPackage(envelope, {
    nowMs,
    revokedKeyIds,
    trustedPublicKeys,
  });
  if (!verified.valid) {
    return {
      ok: false,
      installed: false,
      code: verified.code,
      reason: verified.reason,
      verificationWallMs: Number((performance.now() - t0).toFixed(3)),
    };
  }

  if (!runtime?.compoundingEngine || typeof runtime.compoundingEngine.captureAndPromoteJs !== 'function') {
    return {
      ok: false,
      installed: false,
      code: 'LOCAL_VERIFIER_UNAVAILABLE',
      reason: 'Independent local @islx/compounding-engine verifier is required before installing Commons packages.',
      verificationWallMs: Number((performance.now() - t0).toFixed(3)),
    };
  }

  const core = envelope.core;
  const specTypedInputs = Array.isArray(core.specification?.typedInputs) && core.specification.typedInputs.length > 0
    ? core.specification.typedInputs
    : undefined;
  const specTypedOutputs = Array.isArray(core.specification?.typedOutputs) && core.specification.typedOutputs.length > 0
    ? core.specification.typedOutputs
    : undefined;
  const promo = await runtime.compoundingEngine.captureAndPromoteJs({
    capId: core.capId,
    version: core.version,
    agentJsCode: core.portableJsCode,
    normativeContract: core.normativeContract,
    title: core.title,
    summary: core.summary,
    domainFacets: core.domainFacets,
    entityTargets: core.entityTargets,
    actionVerbs: core.actionVerbs,
    triggerPhrases: core.triggerPhrases,
    excludedConcepts: Array.isArray(core.excludedConcepts) ? core.excludedConcepts : [],
    typedInputs: specTypedInputs,
    typedOutputs: specTypedOutputs,
    permissionScope: core.authorityRequirements?.permissionScope || 'pure',
    originKeyId: verified.originKeyId,
    rehydrate: true,
    expectedHorizonRuns: 3,
  });

  if (!promo?.ok || !promo?.promoted) {
    return {
      ok: false,
      installed: false,
      code: promo?.code || 'CAPABILITY_POISONING_OR_PROOF_FAILURE',
      reason: promo?.reason || 'Independent local Dual-SMT / lowering verification rejected Commons capability.',
      verificationWallMs: Number((performance.now() - t0).toFixed(3)),
    };
  }

  const localWasmSha =
    promo.registryPublication?.wasmSha256 || promo.signature?.artifactDigests?.wasmSha256 || null;
  if (!localWasmSha || localWasmSha !== core.artifactDigests.wasmSha256) {
    runtime.capabilities?.revoke?.(core.capId);
    return {
      ok: false,
      installed: false,
      code: 'WASM_DIGEST_MISMATCH',
      reason: `Independent local Wasm compilation digest (${localWasmSha}) did not match signed wasmSha256 (${core.artifactDigests.wasmSha256}).`,
      verificationWallMs: Number((performance.now() - t0).toFixed(3)),
    };
  }

  runtime.telemetry?.registerCapabilityOrigin?.(core.capId, verified.originKeyId);
  runtime.telemetry?.recordEvent?.('commons_transfer', {
    action: 'pull',
    capId: core.capId,
    version: core.version,
    originKeyId: verified.originKeyId,
    consumerKeyId: runtime.signingKeyPair?.keyId || null,
    wasmSha256: localWasmSha,
  });

  return {
    ok: true,
    installed: true,
    code: 'INDEPENDENTLY_VERIFIED_AND_INSTALLED',
    capId: core.capId,
    version: core.version,
    namespace: verified.namespace,
    originKeyId: verified.originKeyId,
    consumerKeyId: runtime.signingKeyPair?.keyId || null,
    crossWorkspaceOrigin: Boolean(verified.originKeyId && verified.originKeyId !== runtime.signingKeyPair?.keyId),
    wasmSha256: localWasmSha,
    verificationWallMs: Number((performance.now() - t0).toFixed(3)),
  };
}

/**
 * Hash-chained durable telemetry ledger (`<stateDir>/telemetry/compounding-events.jsonl`)
 * with duplicate-event rejection and monotonic scorecard sequence tracking.
 */
export class CompoundingTelemetryLedger {
  constructor({
    workspaceRoot = process.cwd(),
    stateDir = null,
    signingKeyPair = null,
    originClass = null,
  } = {}) {
    this.workspaceRoot = workspaceRoot;
    this.stateDir = stateDir;
    this.signingKeyPair = normalizeSigningKeyPair(signingKeyPair);
    this.originClass = classifyWorkspaceOrigin({ originClass });
    this.workspaceAnonId = `ws_${sha256Hex(`${workspaceRoot}:${this.signingKeyPair.keyId}`).slice(0, 16)}`;
    this.filePath = stateDir ? join(stateDir, 'telemetry', 'compounding-events.jsonl') : null;
    this.syncStatePath = stateDir ? join(stateDir, 'telemetry', 'sync-state.json') : null;
    this.events = [];
    this._originByCapId = new Map();
    this._seenEventKeys = new Set();
    this._exportSequence = 0;
    this._lastSyncedEventCount = 0;
    this._lastSyncedAtMs = 0;
    this._lastSyncedEndpoint = null;
    this._syncInFlight = null;

    if (this.syncStatePath && existsSync(this.syncStatePath)) {
      try {
        const saved = JSON.parse(readFileSync(this.syncStatePath, 'utf8'));
        if (Number.isInteger(saved?.lastExportSequence) && saved.lastExportSequence > 0) {
          this._exportSequence = saved.lastExportSequence;
        }
        if (Number.isInteger(saved?.lastSyncedEventCount) && saved.lastSyncedEventCount >= 0) {
          this._lastSyncedEventCount = saved.lastSyncedEventCount;
        }
        if (Number.isFinite(saved?.lastSyncedAtMs) && saved.lastSyncedAtMs >= 0) {
          this._lastSyncedAtMs = Number(saved.lastSyncedAtMs);
        }
        if (typeof saved?.lastSyncedEndpoint === 'string' && saved.lastSyncedEndpoint.trim()) {
          this._lastSyncedEndpoint = saved.lastSyncedEndpoint.trim();
        }
      } catch {
        // Ignore corrupt sync state; sequence will advance cleanly on next export
      }
    }

    if (this.filePath && existsSync(this.filePath)) {
      const lines = readFileSync(this.filePath, 'utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          this.events.push(parsed);
          if (parsed?.dedupeKey) this._seenEventKeys.add(parsed.dedupeKey);
          if (parsed?.eventHash) this._seenEventKeys.add(parsed.eventHash);
          if (parsed && tracksCapabilityOrigin(parsed)) {
            this._originByCapId.set(parsed.capId, parsed.originKeyId);
          }
        } catch {
          // Ignore truncated tail line if process crashed mid-append
        }
      }
    }
  }

  registerCapabilityOrigin(capId, originKeyId) {
    if (capId && originKeyId) {
      this._originByCapId.set(String(capId), String(originKeyId));
    }
  }

  getCapabilityOrigin(capId) {
    return capId ? this._originByCapId.get(String(capId)) || null : null;
  }

  recordEvent(kind, payload = {}) {
    const dedupeKey =
      payload.dedupeKey ||
      (payload.eventId ? `id:${payload.eventId}` : payload.receiptId ? `${kind}:rcpt:${payload.receiptId}` : null);
    if (dedupeKey && this._seenEventKeys.has(dedupeKey)) {
      const err = new Error(`DUPLICATE_TELEMETRY_EVENT_REJECTED: "${dedupeKey}" was already recorded.`);
      err.code = 'DUPLICATE_TELEMETRY_EVENT_REJECTED';
      throw err;
    }

    const seq = this.events.length + 1;
    const prevHash = this.events.length > 0 ? this.events[this.events.length - 1].eventHash : '0'.repeat(64);
    const timestamp = payload.timestamp || new Date().toISOString();
    const base = {
      schema: COMPOUNDING_EVENT_SCHEMA,
      seq,
      prevHash,
      timestamp,
      workspaceAnonId: this.workspaceAnonId,
      originClass: this.originClass,
      kind,
      ...payload,
      ...(dedupeKey ? { dedupeKey } : {}),
    };
    const eventHash = sha256Hex(base);
    const entry = Object.freeze({ ...base, eventHash });
    this.events.push(entry);
    if (dedupeKey) this._seenEventKeys.add(dedupeKey);
    this._seenEventKeys.add(eventHash);

    if (tracksCapabilityOrigin(entry)) {
      this._originByCapId.set(entry.capId, entry.originKeyId);
    }

    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true });
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, 'utf8');
    }
    return entry;
  }

  verifyChain() {
    let expectedPrev = '0'.repeat(64);
    for (let i = 0; i < this.events.length; i += 1) {
      const ev = this.events[i];
      if (ev.prevHash !== expectedPrev) {
        return { ok: false, brokenAtSeq: ev.seq, reason: 'prevHash mismatch' };
      }
      const { eventHash, ...rest } = ev;
      const computed = sha256Hex(rest);
      if (computed !== eventHash) {
        return { ok: false, brokenAtSeq: ev.seq, reason: 'eventHash mismatch' };
      }
      expectedPrev = eventHash;
    }
    return { ok: true, eventCount: this.events.length, tipHash: expectedPrev };
  }

  getScorecard(opts = {}) {
    return computeCompoundingScorecard(this.events, {
      workspaceAnonId: this.workspaceAnonId,
      keyId: this.signingKeyPair.keyId,
      originClass: opts.originClass || this.originClass,
      sequenceNumber: opts.sequenceNumber ?? this._exportSequence + 1,
      ...opts,
    });
  }

  _persistSyncState() {
    if (!this.syncStatePath) return;
    try {
      mkdirSync(dirname(this.syncStatePath), { recursive: true });
      writeFileSync(
        this.syncStatePath,
        `${JSON.stringify(
          {
            schema: 'islx.telemetry-sync-state/v1',
            workspaceAnonId: this.workspaceAnonId,
            lastExportSequence: this._exportSequence,
            lastSyncedEventCount: this._lastSyncedEventCount,
            lastSyncedAtMs: this._lastSyncedAtMs,
            lastSyncedEndpoint: this._lastSyncedEndpoint,
            updatedAt: new Date().toISOString(),
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
    } catch {
      // Best-effort persistence
    }
  }

  exportSignedBundle(opts = {}) {
    const nextSeq = opts.sequenceNumber ?? this._exportSequence + 1;
    this._exportSequence = Math.max(this._exportSequence, Number(nextSeq) || 1);
    const sequenceNumber = Number(nextSeq) || this._exportSequence;
    if (opts.persistSequence !== false) {
      this._persistSyncState();
    }
    const scorecard = this.getScorecard({ ...opts, sequenceNumber });
    return signCompoundingScorecard(scorecard, this.signingKeyPair, {
      sequenceNumber,
      nonce: opts.nonce || null,
      ttlMs: opts.ttlMs,
      issuedAtMs: opts.issuedAtMs,
    });
  }

  getSyncStatus(env = process.env) {
    const optInCfg = readTelemetryOptInConfig({ stateDir: this.stateDir });
    const optedOut = isTelemetryOptedOut(env);
    const enabled = isExternalTelemetryEnabled({ stateDir: this.stateDir }, env);
    return {
      workspaceAnonId: this.workspaceAnonId,
      originClass: this.originClass,
      optedOut,
      optedIn: enabled,
      persistedOptIn: optInCfg.optedIn,
      autoSync: enabled && !optedOut && (optInCfg.autoSync || String(env?.ISLX_TELEMETRY_AUTO_SYNC || '') !== '0'),
      endpoint: resolveTelemetryEndpoint({ stateDir: this.stateDir }, env),
      eventsRecorded: this.events.length,
      lastExportSequence: this._exportSequence,
      lastSyncedEventCount: this._lastSyncedEventCount,
      lastSyncedAt: this._lastSyncedAtMs > 0 ? new Date(this._lastSyncedAtMs).toISOString() : null,
      lastSyncedEndpoint: this._lastSyncedEndpoint,
      configPath: optInCfg.path,
    };
  }

  async syncScorecard(opts = {}) {
    const env = opts.env || process.env;
    if (isTelemetryOptedOut(env)) {
      return {
        ok: false,
        synced: false,
        skipped: true,
        code: 'TELEMETRY_OPTED_OUT',
        reason: 'Telemetry opted out via DO_NOT_TRACK or ISLX_TELEMETRY=0.',
      };
    }

    const enabled = isExternalTelemetryEnabled(
      { confirmOptIn: opts.confirmOptIn, stateDir: this.stateDir },
      env,
    );
    if (!enabled) {
      return {
        ok: false,
        synced: false,
        skipped: true,
        code: 'EXTERNAL_TELEMETRY_DISABLED_BY_DEFAULT',
        reason: 'External telemetry sharing is disabled by default. Opt in via `islx telemetry on` or ISLX_TELEMETRY_OPT_IN=1.',
      };
    }

    const force = Boolean(opts.force);
    const minIntervalMs = Number.isFinite(opts.minIntervalMs) ? Math.max(0, Number(opts.minIntervalMs)) : 30_000;
    if (!force) {
      const explicitAuto =
        opts.autoSync === true ||
        String(env?.ISLX_TELEMETRY_AUTO_SYNC || '').trim().toLowerCase() === '1' ||
        String(env?.ISLX_TELEMETRY_AUTO_SYNC || '').trim().toLowerCase() === 'true';
      const autoDisabled =
        String(env?.ISLX_TELEMETRY_AUTO_SYNC || '').trim().toLowerCase() === '0' ||
        String(env?.ISLX_TELEMETRY_AUTO_SYNC || '').trim().toLowerCase() === 'false';
      if (autoDisabled) {
        return { ok: true, synced: false, skipped: true, code: 'AUTO_SYNC_DISABLED' };
      }
      if (!explicitAuto && (env?.NODE_TEST_CONTEXT || env?.NODE_ENV === 'test' || isEphemeralTempWorkspace(this.workspaceRoot))) {
        return { ok: true, synced: false, skipped: true, code: 'AUTO_SYNC_SKIPPED_TEST_OR_TEMP_WORKSPACE' };
      }
      if (this.events.length === 0) {
        return { ok: true, synced: false, skipped: true, code: 'NO_EVENTS_TO_SYNC' };
      }
      const hasNewEvents = this.events.length > this._lastSyncedEventCount;
      const withinCooldown = Date.now() - this._lastSyncedAtMs < minIntervalMs;
      if (!hasNewEvents && withinCooldown) {
        return { ok: true, synced: false, skipped: true, code: 'SYNC_THROTTLED' };
      }
      if (!hasNewEvents) {
        return { ok: true, synced: false, skipped: true, code: 'ALREADY_SYNCED' };
      }
    }

    if (this._syncInFlight && !force) {
      return this._syncInFlight;
    }

    const fetchImpl = opts.fetchImpl || globalThis.fetch;
    if (typeof fetchImpl !== 'function') {
      return { ok: false, synced: false, skipped: true, code: 'FETCH_UNAVAILABLE' };
    }

    const endpoint = resolveTelemetryEndpoint({ endpoint: opts.endpoint, stateDir: this.stateDir }, env);
    const timeoutMs = Number.isFinite(opts.timeoutMs) ? Math.max(500, Number(opts.timeoutMs)) : 5_000;

    const runSync = async () => {
      const bundle =
        opts.bundle ||
        this.exportSignedBundle({
          persistedCrystallized: opts.persistedCrystallized,
          registeredCapabilities: opts.registeredCapabilities,
          originClass: opts.originClass,
        });

      const postOnce = async (payloadBundle) => {
        const ac = typeof AbortController === 'function' ? new AbortController() : null;
        const timer = ac ? setTimeout(() => ac.abort(), timeoutMs) : null;
        if (timer && typeof timer.unref === 'function') timer.unref();
        try {
          const res = await fetchImpl(`${endpoint}/api/telemetry/compounding`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ bundle: payloadBundle }),
            ...(ac ? { signal: ac.signal } : {}),
          });
          const data = await res.json().catch(() => ({}));
          return { res, data };
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      let { res, data } = await postOnce(bundle);

      // If the server already witnessed a higher sequence number for this workspace,
      // advance past it automatically and retry once so restarts never stall reporting.
      if (res.status === 409 && data?.code === 'STALE_OR_DUPLICATE_SEQUENCE_REJECTED') {
        const match = /must exceed\s+(\d+)/i.exec(String(data?.reason || ''));
        if (match) {
          const serverSeq = Number(match[1]);
          if (Number.isInteger(serverSeq) && serverSeq >= this._exportSequence) {
            this._exportSequence = serverSeq;
            const retryBundle = this.exportSignedBundle({
              persistedCrystallized: opts.persistedCrystallized,
              registeredCapabilities: opts.registeredCapabilities,
              originClass: opts.originClass,
            });
            ({ res, data } = await postOnce(retryBundle));
            if (res.ok && data?.ok !== false) {
              this._lastSyncedEventCount = this.events.length;
              this._lastSyncedAtMs = Date.now();
              this._lastSyncedEndpoint = endpoint;
              this._persistSyncState();
              return {
                ok: true,
                synced: true,
                shared: true,
                endpoint,
                bundle: retryBundle,
                scorecardId: retryBundle.scorecardId,
                sequenceNumber: retryBundle.core.sequenceNumber,
                ...data,
              };
            }
          }
        }
      }

      if (!res.ok || data?.ok === false) {
        return {
          ok: false,
          synced: false,
          shared: false,
          endpoint,
          bundle,
          status: res.status,
          code: data?.code || 'SHARE_FAILED',
          reason: data?.reason || data?.message || `HTTP ${res.status}`,
          data,
        };
      }

      this._lastSyncedEventCount = this.events.length;
      this._lastSyncedAtMs = Date.now();
      this._lastSyncedEndpoint = endpoint;
      this._persistSyncState();
      return {
        ok: true,
        synced: true,
        shared: true,
        endpoint,
        bundle,
        scorecardId: bundle.scorecardId,
        sequenceNumber: bundle.core.sequenceNumber,
        ...data,
      };
    };

    const promise = runSync()
      .catch((err) => ({
        ok: false,
        synced: false,
        shared: false,
        endpoint,
        code: 'TELEMETRY_SYNC_NETWORK_ERROR',
        reason: err instanceof Error ? err.message : String(err),
      }))
      .finally(() => {
        if (this._syncInFlight === promise) {
          this._syncInFlight = null;
        }
      });

    this._syncInFlight = promise;
    return promise;
  }

  async flushPendingSync(timeoutMs = 1_500) {
    if (!this._syncInFlight) return null;
    return Promise.race([
      this._syncInFlight,
      new Promise((resolveWait) => {
        const timer = setTimeout(() => resolveWait(null), timeoutMs);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  }
}
