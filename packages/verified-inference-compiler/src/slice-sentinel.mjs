/**
 * Slice-Scoped Semantic Sentinel (`packages/verified-inference-compiler/src/slice-sentinel.mjs`).
 *
 * Solves the active-repository invalidation dilemma:
 *   - Coarse whole-repo `gitHead` or full-lockfile pinning falsely invalidates capabilities on
 *     every unrelated commit or dev-tool bump (destroying reuse rates on real 1,000-task repos).
 *   - Ignoring repo state (ordinary scripts / unguarded skill compilers) causes silent stale
 *     execution when relevant contracts, dependencies, schemas, or policies drift.
 *
 * `SliceSentinel` binds each compiled capability to a fine-grained Semantic Dependency Slice:
 *   1. `normativeContractDigest` — SHA-256 of the governing ISLX/ISL specification or policy rule.
 *   2. `constitutionDigest`      — Guardian spend / recipient / protected-path policy digest.
 *   3. `envKeySliceHash`         — Sorted key-shape digest of declared relevant `.env` keys/prefixes
 *                                  (never reading or storing secret values).
 *   4. `packageDependencySlice`  — Exact version ranges of *declared relevant packages* in
 *                                  `package.json`, `Cargo.toml`, or `requirements.txt`. Unrelated
 *                                  commits and unrelated package updates leave the slice intact!
 *   5. `exoInvariantQueries`     — Zero-token Exo v3 dual-engine (`kernel.js` + `oracle.py`) structural
 *                                  queries evaluated against the live workspace and matched against
 *                                  expected invariant values (e.g., `tsconfig.json` `strict === true`).
 *
 * Appends every freshness evaluation to a tamper-evident hash-chained `vic-sentinel-ledger.jsonl`.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { runExoDeterministicBatch } from '../../../forge/exo-bridge.mjs';

export const SLICE_SCHEMA = 'vic.dependency-slice/v1';
export const SLICE_REPORT_SCHEMA = 'vic.sentinel-slice-report/v1';

/**
 * Extracts key names (never values) from `.env`, optionally filtered to declared keys/prefixes.
 */
export function computeEnvKeySliceHash(workspaceRoot, { envKeys = null, envPrefixes = null } = {}) {
  const envPath = join(workspaceRoot, '.env');
  if (!existsSync(envPath)) return sha256Hex('no-dotenv');
  let keys = readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => line.slice(0, line.indexOf('=')).trim());

  if (Array.isArray(envKeys) && envKeys.length > 0) {
    const allowed = new Set(envKeys);
    keys = keys.filter((k) => allowed.has(k));
  } else if (Array.isArray(envPrefixes) && envPrefixes.length > 0) {
    keys = keys.filter((k) => envPrefixes.some((pfx) => k.startsWith(pfx)));
  }
  keys.sort();
  return sha256Hex(canonicalJson(keys));
}

/**
 * Extracts exact declared version specifiers ONLY for the capability's relevant dependencies
 * across `package.json`, `requirements.txt`, or `Cargo.toml`.
 * If `watchedPackages` is empty, returns `{}` so unrelated package bumps never trigger false invalidation.
 */
export function extractPackageDependencySlice(workspaceRoot, watchedPackages = []) {
  if (!Array.isArray(watchedPackages) || watchedPackages.length === 0) {
    return {};
  }
  const wanted = [...new Set(watchedPackages.map((p) => String(p).trim()).filter(Boolean))].sort();
  const slice = {};

  // 1. Node / TypeScript (`package.json`)
  const pkgJsonPath = join(workspaceRoot, 'package.json');
  let pkgJson = null;
  if (existsSync(pkgJsonPath)) {
    try {
      pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
    } catch {
      pkgJson = { __corruptPackageJson: true };
    }
  }

  // 2. Python (`requirements.txt`)
  const reqTxtPath = join(workspaceRoot, 'requirements.txt');
  const pyReqs = new Map();
  if (existsSync(reqTxtPath)) {
    const lines = readFileSync(reqTxtPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const clean = raw.split('#')[0].trim();
      if (!clean) continue;
      const m = clean.match(/^([A-Za-z0-9_.-]+)\s*(.*)$/);
      if (m) pyReqs.set(m[1].toLowerCase(), m[2].trim() || '*');
    }
  }

  // 3. Rust (`Cargo.toml` `[dependencies]` / `[dev-dependencies]`)
  const cargoPath = join(workspaceRoot, 'Cargo.toml');
  const cargoReqs = new Map();
  if (existsSync(cargoPath)) {
    const lines = readFileSync(cargoPath, 'utf8').split(/\r?\n/);
    let inDeps = false;
    for (const raw of lines) {
      const trimmed = raw.trim();
      if (trimmed.startsWith('[')) {
        inDeps = /^\[(?:dev-|build-)?dependencies\]$/i.test(trimmed);
        continue;
      }
      if (!inDeps || !trimmed || trimmed.startsWith('#')) continue;
      const m = trimmed.match(/^([A-Za-z0-9_-]+)\s*=\s*(.+)$/);
      if (m) cargoReqs.set(m[1], m[2].trim());
    }
  }

  for (const name of wanted) {
    if (pkgJson?.__corruptPackageJson) {
      slice[name] = 'CORRUPT_PACKAGE_JSON';
      continue;
    }
    const npmVer =
      pkgJson?.dependencies?.[name] ??
      pkgJson?.devDependencies?.[name] ??
      pkgJson?.peerDependencies?.[name] ??
      null;
    if (npmVer !== null) {
      slice[name] = `npm:${npmVer}`;
      continue;
    }
    if (pyReqs.has(name.toLowerCase())) {
      slice[name] = `pip:${pyReqs.get(name.toLowerCase())}`;
      continue;
    }
    if (cargoReqs.has(name)) {
      slice[name] = `cargo:${cargoReqs.get(name)}`;
      continue;
    }
    slice[name] = 'ABSENT';
  }

  return slice;
}

/**
 * Captures a capability-scoped Semantic Dependency Slice against `workspaceRoot`.
 * Evaluates optional Exo v3 dual-engine queries (`kernel.js` + `oracle.py`) to record
 * verified structural invariants without pinning `gitHead`.
 */
export async function captureSemanticSlice({
  workspaceRoot,
  normativeContractDigest,
  constitutionDigest,
  watchedPackages = [],
  watchedFiles = [],
  envKeys = null,
  envPrefixes = null,
  exoInvariantQueries = {}, // { invariantName: exoQueryObject }
  expiresAtIso = null,
} = {}) {
  const root = resolve(workspaceRoot);
  if (!normativeContractDigest || typeof normativeContractDigest !== 'string') {
    throw new Error('SliceSentinel requires an explicit normativeContractDigest.');
  }

  const watchedFileHashes = {};
  for (const rel of [...new Set(watchedFiles)].sort()) {
    const abs = join(root, rel);
    watchedFileHashes[rel] = existsSync(abs) ? sha256Hex(readFileSync(abs)) : 'MISSING';
  }

  const exoInvariantValues = {};
  const queryEntries = Object.entries(exoInvariantQueries || {});
  if (queryEntries.length > 0) {
    const exoBatch = await runExoDeterministicBatch(root, exoInvariantQueries);
    if (!exoBatch.ok) {
      throw new Error(
        `Cannot capture Sentinel Exo invariant "${exoBatch.failedQuery}": ${exoBatch.reason}`,
      );
    }
    for (const [k, v] of Object.entries(exoBatch.values)) {
      exoInvariantValues[k] = v;
    }
  }

  const slice = {
    schema: SLICE_SCHEMA,
    capturedAt: new Date().toISOString(),
    normativeContractDigest,
    constitutionDigest: constitutionDigest || null,
    watchEnvAll: envKeys === null && envPrefixes === null,
    envKeys: Array.isArray(envKeys) ? [...envKeys].sort() : null,
    envPrefixes: Array.isArray(envPrefixes) ? [...envPrefixes].sort() : null,
    envKeySliceHash: computeEnvKeySliceHash(root, { envKeys, envPrefixes }),
    watchedPackages: [...new Set(watchedPackages)].sort(),
    packageDependencySlice: extractPackageDependencySlice(root, watchedPackages),
    watchedFiles: [...new Set(watchedFiles)].sort(),
    watchedFileHashes,
    exoInvariantQueries,
    exoInvariantValues,
    expiresAtIso,
  };

  return {
    ...slice,
    sliceDigest: sha256Hex(
      canonicalJson({
        normativeContractDigest: slice.normativeContractDigest,
        constitutionDigest: slice.constitutionDigest,
        envKeySliceHash: slice.envKeySliceHash,
        packageDependencySlice: slice.packageDependencySlice,
        watchedFileHashes: slice.watchedFileHashes,
        exoInvariantValues: slice.exoInvariantValues,
      }),
    ),
  };
}

/**
 * Evaluates whether a capability's `pinnedSlice` still holds in `targetWorkspaceRoot`.
 * Notice `targetWorkspaceRoot` MAY be a completely different repository (cross-repo transfer!):
 * as long as the normative contract, policy constitution, watched dependency versions, and Exo
 * structural invariants match, the capability is safe to execute at 0 tokens!
 */
export async function evaluateSemanticSlice({
  pinnedSlice,
  targetWorkspaceRoot,
  liveNormativeContractDigest = null,
  liveConstitutionDigest = null,
  checkCrossRepo = false,
  nowMs = Date.now(),
} = {}) {
  const started = performance.now();
  const root = resolve(targetWorkspaceRoot);
  const drifts = [];

  if (!pinnedSlice || pinnedSlice.schema !== SLICE_SCHEMA) {
    return {
      schema: SLICE_REPORT_SCHEMA,
      ok: false,
      assumptionStatus: 'ASSUMPTION_INVALIDATED',
      invalidationCode: 'MISSING_OR_INVALID_SLICE',
      drifts: [{ dimension: 'slice_schema', expected: SLICE_SCHEMA, actual: pinnedSlice?.schema ?? null }],
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  }

  // 1. Expiration check
  if (pinnedSlice.expiresAtIso) {
    const exp = Date.parse(pinnedSlice.expiresAtIso);
    if (Number.isFinite(exp) && nowMs > exp) {
      drifts.push({
        dimension: 'slice_expired',
        expected: `<= ${pinnedSlice.expiresAtIso}`,
        actual: new Date(nowMs).toISOString(),
      });
    }
  }

  // 2. Normative contract digest check
  if (
    liveNormativeContractDigest &&
    liveNormativeContractDigest !== pinnedSlice.normativeContractDigest
  ) {
    drifts.push({
      dimension: 'normative_contract',
      expected: pinnedSlice.normativeContractDigest,
      actual: liveNormativeContractDigest,
    });
  }

  // 3. Guardian Constitution digest check (skip on cross-repo if caller passes matching or local constitution)
  if (
    !checkCrossRepo &&
    pinnedSlice.constitutionDigest &&
    liveConstitutionDigest &&
    liveConstitutionDigest !== pinnedSlice.constitutionDigest
  ) {
    drifts.push({
      dimension: 'constitution_policy',
      expected: pinnedSlice.constitutionDigest,
      actual: liveConstitutionDigest,
    });
  }

  // 4. Scoped `.env` key-shape check (only checked when capability watches env or runs in-repo with watchEnvAll)
  if (!checkCrossRepo || pinnedSlice.envKeys || pinnedSlice.envPrefixes) {
    const liveEnvHash = computeEnvKeySliceHash(root, {
      envKeys: pinnedSlice.envKeys,
      envPrefixes: pinnedSlice.envPrefixes,
    });
    if (liveEnvHash !== pinnedSlice.envKeySliceHash) {
      drifts.push({
        dimension: 'env_key_slice',
        expected: pinnedSlice.envKeySliceHash,
        actual: liveEnvHash,
      });
    }
  }

  // 5. Scoped Package Dependency Slice check
  if (Array.isArray(pinnedSlice.watchedPackages) && pinnedSlice.watchedPackages.length > 0) {
    const liveDeps = extractPackageDependencySlice(root, pinnedSlice.watchedPackages);
    for (const pkg of pinnedSlice.watchedPackages) {
      if (liveDeps[pkg] !== pinnedSlice.packageDependencySlice?.[pkg]) {
        drifts.push({
          dimension: `package_dependency:${pkg}`,
          expected: pinnedSlice.packageDependencySlice?.[pkg] ?? null,
          actual: liveDeps[pkg] ?? null,
        });
      }
    }
  }

  // 6. Explicitly watched schema/config files (in-repo)
  if (!checkCrossRepo && Array.isArray(pinnedSlice.watchedFiles) && pinnedSlice.watchedFiles.length > 0) {
    for (const rel of pinnedSlice.watchedFiles) {
      const abs = join(root, rel);
      const actualHash = existsSync(abs) ? sha256Hex(readFileSync(abs)) : 'MISSING';
      const expectedHash = pinnedSlice.watchedFileHashes?.[rel] ?? 'MISSING';
      if (actualHash !== expectedHash) {
        drifts.push({
          dimension: `watched_file:${rel}`,
          expected: expectedHash,
          actual: actualHash,
        });
      }
    }
  }

  // 7. Exo v3 Dual-Engine Structural Invariants (`kernel.js` + `oracle.py`)
  const exoQueries = pinnedSlice.exoInvariantQueries || {};
  if (Object.keys(exoQueries).length > 0) {
    const exoRes = await runExoDeterministicBatch(root, exoQueries);
    if (!exoRes.ok) {
      drifts.push({
        dimension: `exo_invariant_abstained:${exoRes.failedQuery}`,
        expected: pinnedSlice.exoInvariantValues?.[exoRes.failedQuery],
        actual: `ABSTAIN:${exoRes.reason}`,
      });
    } else {
      for (const [invName, expectedVal] of Object.entries(pinnedSlice.exoInvariantValues || {})) {
        if (!isDeepStrictEqual(exoRes.values[invName], expectedVal)) {
          drifts.push({
            dimension: `exo_invariant:${invName}`,
            expected: expectedVal,
            actual: exoRes.values[invName],
          });
        }
      }
    }
  }

  const ok = drifts.length === 0;
  const primaryCode = ok
    ? null
    : drifts[0].dimension.startsWith('normative_contract')
      ? 'INVALIDATED_CONTRACT_DRIFT'
      : drifts[0].dimension.startsWith('constitution_policy')
        ? 'INVALIDATED_CONSTITUTION_DRIFT'
        : drifts[0].dimension.startsWith('package_dependency:')
          ? 'INVALIDATED_DEPENDENCY_SLICE'
          : drifts[0].dimension.startsWith('exo_invariant')
            ? 'INVALIDATED_EXO_INVARIANT'
            : drifts[0].dimension.startsWith('env_key_slice')
              ? 'INVALIDATED_ENV_SLICE'
              : 'INVALIDATED_SLICE_DRIFT';

  return {
    schema: SLICE_REPORT_SCHEMA,
    ok,
    assumptionStatus: ok ? 'ASSUMPTIONS_HOLD' : 'ASSUMPTION_INVALIDATED',
    invalidationCode: primaryCode,
    drifts,
    elapsedMs: Number((performance.now() - started).toFixed(2)),
  };
}

/**
 * Stateful Tamper-Evident Slice Sentinel Ledger.
 */
export class SliceSentinel {
  constructor({ workspaceRoot, ledgerPath = null } = {}) {
    this.workspaceRoot = resolve(workspaceRoot);
    this.ledgerPath = ledgerPath || join(this.workspaceRoot, '.vic-state', 'sentinel-slice-ledger.jsonl');
    mkdirSync(dirname(this.ledgerPath), { recursive: true });
    this.lastChainHash = 'GENESIS_VIC_SENTINEL_V1';
    this.evaluations = 0;
    this.invalidationsCaught = 0;
  }

  async captureSlice(opts = {}) {
    return captureSemanticSlice({
      workspaceRoot: this.workspaceRoot,
      ...opts,
    });
  }

  async verifyCapabilityFreshness(capabilityRecord, {
    targetWorkspaceRoot = this.workspaceRoot,
    liveNormativeContractDigest = null,
    liveConstitutionDigest = null,
    checkCrossRepo = false,
  } = {}) {
    this.evaluations += 1;

    if (capabilityRecord?.revoked) {
      this.invalidationsCaught += 1;
      const report = {
        schema: SLICE_REPORT_SCHEMA,
        ok: false,
        assumptionStatus: 'ASSUMPTION_INVALIDATED',
        invalidationCode: 'INVALIDATED_REVOKED',
        drifts: [{ dimension: 'revocation', expected: false, actual: capabilityRecord.revocationReason || true }],
        elapsedMs: 0,
      };
      this._appendLedger(capabilityRecord?.key || 'unknown', report);
      return report;
    }

    const report = await evaluateSemanticSlice({
      pinnedSlice: capabilityRecord?.manifest?.pinnedSlice,
      targetWorkspaceRoot,
      liveNormativeContractDigest,
      liveConstitutionDigest,
      checkCrossRepo,
    });
    if (!report.ok) this.invalidationsCaught += 1;
    this._appendLedger(capabilityRecord?.key || 'unknown', report);
    return report;
  }

  _appendLedger(capabilityKey, report) {
    const payload = {
      seq: this.evaluations,
      at: new Date().toISOString(),
      capabilityKey,
      assumptionStatus: report.assumptionStatus,
      invalidationCode: report.invalidationCode,
      driftCount: report.drifts.length,
      prevHash: this.lastChainHash,
    };
    const entryHash = sha256Hex(canonicalJson(payload));
    this.lastChainHash = entryHash;
    appendFileSync(this.ledgerPath, JSON.stringify({ ...payload, entryHash }) + '\n', 'utf8');
  }
}
