/**
 * Exo v3 Procedural Knowledge Compiler & Executor
 * (`packages/verified-inference-compiler/src/exo-compiler.mjs`).
 *
 * Compiles recurring agent repository-discovery tasks ("find all services missing X",
 * "extract dependency versions", "verify config invariants across manifests") into
 * 0-token, dual-engine verified Exo procedural capabilities:
 *   - Single/batch structured file queries (`runQuery`: JS `kernel.js` + Python `oracle.py` agreement)
 *   - Multi-file scan/record/graph specs (`run`: isolated worker primary spec + independent `check` spec)
 *   - Confined cross-repo file selectors (`filesSelector`: walks workspace safely without symlinks)
 *   - Independent result postconditions (`checkConsistency`, RFC 6901 `verifyResult`, type/bound guards)
 *   - Cryptographic Exo v3 freeze verification before and after execution (`captureExoFreezeState`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  EXO_ROOT,
  QUERY_ENGINE_VERSION,
  captureExoFreezeState,
  checkConsistency,
  runExoDeterministicBatch,
  verifyResult,
} from '../../../forge/exo-bridge.mjs';
import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';

let exoMultiFileRun = null;
let EXO_ORCHESTRATE_VERSION = 'unavailable';
if (fs.existsSync(path.join(EXO_ROOT, 'src/exo/engine.js'))) {
  const exoEng = await import(pathToFileURL(path.join(EXO_ROOT, 'src/exo/engine.js')).href);
  exoMultiFileRun = exoEng.run;
  EXO_ORCHESTRATE_VERSION = exoEng.ENGINE_VERSION;
}

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.next',
  'dist',
  'build',
  'target',
  '.islx-volition-quarantine',
  '.vic-state',
]);

const SECRET_FILE_RE = /^(?:\.env(?:\..+)?|id_rsa|id_ed25519|.*\.(?:pem|p12|pfx|key|kdbx))$/i;

/**
 * Verifies that all 5 frozen Exo v3 kernel/oracle files match `baselineFreezeState` byte-for-byte.
 */
export function verifyExoFreezeIntegrity(baselineFreezeState = null) {
  if (!fs.existsSync(path.join(EXO_ROOT, 'src/exo/engine.js'))) {
    return { ok: false, reason: `Exo checkout not found at ${EXO_ROOT}` };
  }
  const current = captureExoFreezeState();
  if (baselineFreezeState && !isDeepStrictEqual(current.fileHashes, baselineFreezeState.fileHashes)) {
    return {
      ok: false,
      reason: 'Frozen Exo v3 kernel/oracle SHA-256 hashes changed since compilation!',
      expected: baselineFreezeState.fileHashes,
      actual: current.fileHashes,
    };
  }
  return { ok: true, state: current };
}

/**
 * Safely collects confined relative file paths inside `workspaceRoot` matching `selector`,
 * skipping symlinks, `.git`, `node_modules`, and credential files.
 * Enables portable cross-repository Exo queries without hardcoding repo-specific file lists!
 */
export function selectConfinedWorkspaceFiles(workspaceRoot, selector = {}) {
  const canonicalRoot = fs.realpathSync(workspaceRoot);
  const subDir = selector.dir ? String(selector.dir).replace(/^\/+|\/+$/g, '') : '';
  const startAbs = subDir ? path.resolve(canonicalRoot, subDir) : canonicalRoot;
  const relToRoot = path.relative(canonicalRoot, startAbs);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    throw new Error(`Exo selector dir escapes workspace: "${selector.dir}"`);
  }
  if (!fs.existsSync(startAbs)) return [];

  const extensions = Array.isArray(selector.extensions)
    ? selector.extensions.map((e) => (e.startsWith('.') ? e.toLowerCase() : `.${e.toLowerCase()}`))
    : null;
  const nameRegex = selector.namePattern ? new RegExp(selector.namePattern) : null;
  const maxFiles = Math.min(256, Math.max(1, Number(selector.maxFiles || 128)));
  const found = [];

  const walk = (absDir, depth = 0) => {
    if (depth > 8 || found.length >= maxFiles) return;
    let entries;
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (found.length >= maxFiles) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.ssh') || entry.name.startsWith('.aws')) continue;
        walk(path.join(absDir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        if (SECRET_FILE_RE.test(entry.name)) continue;
        if (extensions && !extensions.some((ext) => entry.name.toLowerCase().endsWith(ext))) continue;
        if (nameRegex && !nameRegex.test(entry.name)) continue;
        const absFile = path.join(absDir, entry.name);
        const relFile = path.relative(canonicalRoot, absFile).split(path.sep).join('/');
        found.push(relFile);
      }
    }
  };

  walk(startAbs, 0);
  return found.sort();
}

function validateOutputInvariants(outputValue, invariants = {}) {
  if (!invariants || typeof invariants !== 'object') return { ok: true };
  if (invariants.nonNull && (outputValue === null || outputValue === undefined)) {
    return { ok: false, reason: 'Output violated nonNull postcondition.' };
  }
  if (invariants.expectedType) {
    const actualType = Array.isArray(outputValue) ? 'array' : typeof outputValue;
    if (actualType !== invariants.expectedType) {
      return {
        ok: false,
        reason: `Output type "${actualType}" did not match expected "${invariants.expectedType}".`,
      };
    }
  }
  if (Array.isArray(outputValue)) {
    if (Number.isInteger(invariants.minLength) && outputValue.length < invariants.minLength) {
      return {
        ok: false,
        reason: `Array length ${outputValue.length} < minLength ${invariants.minLength}.`,
      };
    }
    if (Number.isInteger(invariants.maxLength) && outputValue.length > invariants.maxLength) {
      return {
        ok: false,
        reason: `Array length ${outputValue.length} > maxLength ${invariants.maxLength}.`,
      };
    }
  }
  if (typeof outputValue === 'object' && outputValue !== null && !Array.isArray(outputValue)) {
    if (Array.isArray(invariants.requiredKeys)) {
      for (const k of invariants.requiredKeys) {
        if (!Object.hasOwn(outputValue, k)) {
          return { ok: false, reason: `Output object missing required key "${k}".` };
        }
      }
    }
  }
  if (invariants.consistencyContract) {
    const cons = checkConsistency(invariants.consistencyContract, outputValue);
    if (cons.pass === false || cons.status === 'fail') {
      return { ok: false, reason: `Exo checkConsistency failed: ${JSON.stringify(cons.findings || cons)}` };
    }
  }
  if (invariants.pointerChecks) {
    const ptr = verifyResult({ result: outputValue, checks: invariants.pointerChecks });
    if (ptr.pass === false || ptr.ok === false) {
      return { ok: false, reason: 'Exo RFC 6901 pointer verification failed.' };
    }
  }
  return { ok: true };
}

/**
 * Resolves parameter placeholders (`$param:<key>`) in an Exo query template safely.
 */
function instantiateNamedQueries(queryTemplates, params = {}) {
  const out = {};
  for (const [qName, rawTpl] of Object.entries(queryTemplates || {})) {
    const cloned = JSON.parse(JSON.stringify(rawTpl));
    if (cloned.fileParam) {
      const candidateFile = params[cloned.fileParam] ?? cloned.defaultFile;
      if (!candidateFile || typeof candidateFile !== 'string') {
        throw new Error(`Missing required file parameter "${cloned.fileParam}" for Exo query "${qName}".`);
      }
      cloned.file = candidateFile;
      delete cloned.fileParam;
      delete cloned.defaultFile;
    }
    if (Array.isArray(cloned.where)) {
      for (const cond of cloned.where) {
        if (typeof cond.value === 'string' && cond.value.startsWith('$param:')) {
          const pKey = cond.value.slice('$param:'.length);
          if (!Object.hasOwn(params, pKey)) {
            throw new Error(`Missing required query parameter "${pKey}" for Exo query "${qName}".`);
          }
          cond.value = params[pKey];
        }
      }
    }
    out[qName] = cloned;
  }
  return out;
}

/**
 * Executes a compiled Exo Procedural Query capability against `workspaceRoot` at 0 AI tokens,
 * verifying Exo freeze hashes before and after, requiring dual-engine agreement, and checking
 * independent output invariants.
 */
export async function executeExoQueryArtifact(exoArtifact, {
  workspaceRoot,
  params = {},
} = {}) {
  const started = performance.now();
  const preFreeze = verifyExoFreezeIntegrity(exoArtifact.exoFreezeSnapshot);
  if (!preFreeze.ok) {
    return { ok: false, code: 'EXO_FREEZE_VIOLATION', reason: preFreeze.reason, aiCalls: 0 };
  }

  let outputValue = null;
  let receipts = {};

  try {
    if (exoArtifact.mode === 'structured-batch') {
      const instantiated = instantiateNamedQueries(exoArtifact.namedQueries, params);
      const batchRes = await runExoDeterministicBatch(workspaceRoot, instantiated);
      if (!batchRes.ok) {
        return {
          ok: false,
          code: 'EXO_KERNEL_ORACLE_ABSTAINED',
          reason: `Query "${batchRes.failedQuery}" abstained: ${batchRes.reason}`,
          receipt: batchRes.receipt,
          aiCalls: 0,
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        };
      }
      outputValue =
        exoArtifact.unwrapSingleKey && Object.keys(batchRes.values).length === 1
          ? batchRes.values[Object.keys(batchRes.values)[0]]
          : batchRes.values;
      receipts = batchRes.receipts;
    } else if (exoArtifact.mode === 'multi-file-orchestrate') {
      if (!exoMultiFileRun) {
        return { ok: false, code: 'EXO_ORCHESTRATE_UNAVAILABLE', reason: 'Exo multi-file engine not loaded.', aiCalls: 0 };
      }
      const files = Array.isArray(params.files) && params.files.length > 0
        ? params.files
        : exoArtifact.filesSelector
          ? selectConfinedWorkspaceFiles(workspaceRoot, exoArtifact.filesSelector)
          : exoArtifact.staticFiles || [];

      if (files.length === 0) {
        return {
          ok: false,
          code: 'EXO_NO_MATCHING_FILES',
          reason: 'No confined files matched selector in target repository.',
          aiCalls: 0,
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        };
      }

      const runRes = await exoMultiFileRun({
        root: workspaceRoot,
        files,
        spec: exoArtifact.primarySpec,
        check: exoArtifact.independentCheckSpec,
      });
      if (Object.hasOwn(runRes, 'abstain') || runRes.receipt?.check?.agreed !== true) {
        return {
          ok: false,
          code: 'EXO_PRIMARY_CHECK_DISAGREED',
          reason: runRes.abstain || 'Exo primary spec and independent check spec did not agree.',
          receipt: runRes.receipt,
          aiCalls: 0,
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        };
      }
      outputValue = runRes.value;
      receipts = { multiFile: runRes.receipt };
    } else {
      return { ok: false, code: 'UNKNOWN_EXO_MODE', reason: `Unknown Exo mode "${exoArtifact.mode}".`, aiCalls: 0 };
    }
  } catch (err) {
    return {
      ok: false,
      code: 'EXO_EXECUTION_REFUSED',
      reason: err instanceof Error ? err.message : String(err),
      aiCalls: 0,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  const postFreeze = verifyExoFreezeIntegrity(exoArtifact.exoFreezeSnapshot);
  if (!postFreeze.ok) {
    return { ok: false, code: 'EXO_POST_FREEZE_VIOLATION', reason: postFreeze.reason, aiCalls: 0 };
  }

  const invCheck = validateOutputInvariants(outputValue, exoArtifact.outputInvariants);
  if (!invCheck.ok) {
    return {
      ok: false,
      code: 'EXO_POSTCONDITION_FAILED',
      reason: invCheck.reason,
      aiCalls: 0,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  return {
    ok: true,
    runtime: exoArtifact.mode === 'structured-batch' ? QUERY_ENGINE_VERSION : EXO_ORCHESTRATE_VERSION,
    aiCalls: 0,
    result: outputValue,
    receipts,
    elapsedMs: Number((performance.now() - started).toFixed(2)),
  };
}

/**
 * Compiles and live-verifies a reusable Exo Procedural Query capability.
 * Requires either:
 *   - `mode: 'structured-batch'` (`namedQueries` verified by JS `kernel.js` + Python `oracle.py`)
 *   - `mode: 'multi-file-orchestrate'` (`primarySpec` + mandatory `independentCheckSpec`)
 * Rehearses on `rehearsalWorkspaceRoot` before graduating!
 */
export async function compileExoQueryCapability({
  capId,
  version = '1.0.0',
  mode = 'structured-batch',
  namedQueries = null,
  unwrapSingleKey = false,
  filesSelector = null,
  staticFiles = null,
  primarySpec = null,
  independentCheckSpec = null,
  outputInvariants = { nonNull: true },
  semanticMeta = {},
  rehearsalWorkspaceRoot,
  rehearsalParams = {},
  originModelFamily = 'unspecified',
} = {}) {
  const started = performance.now();
  if (!capId || typeof capId !== 'string') {
    return { ok: false, code: 'INVALID_CAP_ID', reason: 'Exo capability requires a valid capId.' };
  }
  if (!rehearsalWorkspaceRoot || !fs.existsSync(rehearsalWorkspaceRoot)) {
    return { ok: false, code: 'MISSING_REHEARSAL_WORKSPACE', reason: 'Exo capability must be rehearsed against a real workspace.' };
  }

  const freezeCheck = verifyExoFreezeIntegrity();
  if (!freezeCheck.ok) {
    return { ok: false, code: 'EXO_UNAVAILABLE', reason: freezeCheck.reason };
  }

  if (mode === 'structured-batch') {
    if (!namedQueries || typeof namedQueries !== 'object' || Object.keys(namedQueries).length === 0) {
      return { ok: false, code: 'EMPTY_EXO_QUERIES', reason: 'structured-batch requires at least one named Exo query.' };
    }
  } else if (mode === 'multi-file-orchestrate') {
    if (!primarySpec || !independentCheckSpec) {
      return {
        ok: false,
        code: 'INDEPENDENT_CHECK_SPEC_REQUIRED',
        reason: 'multi-file-orchestrate Exo capabilities require BOTH primarySpec and independentCheckSpec.',
      };
    }
    if (canonicalJson(primarySpec) === canonicalJson(independentCheckSpec)) {
      return {
        ok: false,
        code: 'TAUTOLOGICAL_CHECK_SPEC_REFUSED',
        reason: 'independentCheckSpec must be structurally distinct from primarySpec (no self-checking tautologies).',
      };
    }
  } else {
    return { ok: false, code: 'UNSUPPORTED_EXO_MODE', reason: `Unsupported mode "${mode}".` };
  }

  const exoArtifact = {
    schema: 'vic.exo-procedural-capability/v1',
    key: `${capId}@${version}`,
    capId,
    version,
    mode,
    namedQueries,
    unwrapSingleKey: Boolean(unwrapSingleKey),
    filesSelector,
    staticFiles,
    primarySpec,
    independentCheckSpec,
    outputInvariants,
    exoFreezeSnapshot: freezeCheck.state,
  };

  // Live graduation rehearsal: both Exo engines MUST agree and pass output invariants!
  const rehearsal = await executeExoQueryArtifact(exoArtifact, {
    workspaceRoot: rehearsalWorkspaceRoot,
    params: rehearsalParams,
  });
  if (!rehearsal.ok) {
    return {
      ok: false,
      code: `EXO_REHEARSAL_FAILED:${rehearsal.code}`,
      reason: rehearsal.reason,
    };
  }

  const normativeContractDigest = sha256Hex(
    canonicalJson({
      mode,
      namedQueries,
      primarySpec,
      independentCheckSpec,
      outputInvariants,
      requirementsDigest: semanticMeta.requirementsDigest || 'v1',
    }),
  );
  const artifactDigest = sha256Hex(canonicalJson(exoArtifact));

  return {
    ok: true,
    capabilityClass: 'EXO_PROCEDURAL_QUERY',
    key: `${capId}@${version}`,
    capId,
    version,
    originModelFamily,
    originWorkspaceRoot: fs.realpathSync(rehearsalWorkspaceRoot),
    normativeContractDigest,
    artifactDigest,
    exoArtifact,
    rehearsalEvidence: {
      dualEngineAgreed: true,
      engine: rehearsal.runtime,
      sampleResultDigest: sha256Hex(canonicalJson(rehearsal.result)),
      rehearsalElapsedMs: rehearsal.elapsedMs,
    },
    semanticMeta: {
      domain: semanticMeta.domain || 'repo-inspection',
      intentKeywords: semanticMeta.intentKeywords || [],
      excludedConcepts: semanticMeta.excludedConcepts || [],
      parameterSchema: semanticMeta.parameterSchema || {},
      applicabilityFiles: semanticMeta.applicabilityFiles || [],
      requirementsDigest: semanticMeta.requirementsDigest || 'v1',
    },
    compileElapsedMs: Number((performance.now() - started).toFixed(2)),
  };
}
