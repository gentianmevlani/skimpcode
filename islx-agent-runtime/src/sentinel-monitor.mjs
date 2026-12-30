/**
 * Sentinel Continuous Assurance & Receipt Revocation (`src/sentinel-monitor.mjs`).
 *
 * Generalizes GuardeFi V2's `core/assumption-monitor.js` (`ASSUMPTIONS_HOLD` vs
 * `ASSUMPTION_INVALIDATED`) from EVM proxy slots/codehashes to workspace & agent
 * execution assumptions:
 *   - Pinned `constitutionDigest`
 *   - Pinned `gitHead` & tracked dependency lockfile hash (`lockfileSha256`)
 *   - Pinned `.env` key-shape fingerprint (never storing secret values, only sorted key names!)
 *   - Pinned capability envelope digests (`capabilityDigests`)
 *   - Expiration timestamp (`expiresAtIso`)
 *
 * Appends every evaluation to a tamper-evident hash-chained `sentinel-history.jsonl` log.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { canonicalJson, sha256Hex } from './crypto-canon.mjs';

export const SENTINEL_REPORT_SCHEMA = 'islx.sentinel-assumption-report.v1';

function extractEnvKeyShapeHash(workspaceRoot) {
  const envPath = join(workspaceRoot, '.env');
  if (!existsSync(envPath)) return sha256Hex('no-dotenv');
  const keys = readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#') && line.includes('='))
    .map((line) => line.slice(0, line.indexOf('=')).trim())
    .sort();
  return sha256Hex(keys);
}

function readGitHead(workspaceRoot) {
  const r = spawnSync('git', ['-C', workspaceRoot, 'rev-parse', 'HEAD'], {
    encoding: 'utf8',
    timeout: 2000,
  });
  return r.status === 0 ? r.stdout.trim() : null;
}

function computeLockfileHash(workspaceRoot) {
  for (const name of ['pnpm-lock.yaml', 'package-lock.json', 'Cargo.lock']) {
    const p = join(workspaceRoot, name);
    if (existsSync(p)) {
      return `${name}:${sha256Hex(readFileSync(p))}`;
    }
  }
  const pkgPath = join(workspaceRoot, 'package.json');
  if (existsSync(pkgPath)) {
    return `package.json:${sha256Hex(readFileSync(pkgPath))}`;
  }
  return 'none';
}

/**
 * Captures the current live environment assumptions of a workspace (metadata & hashes only, zero secrets).
 */
export function captureWorkspaceAssumptions({
  workspaceRoot,
  constitutionDigest,
  capabilityDigests = {},
  customFiles = [],
}) {
  const fileHashes = {};
  for (const relPath of customFiles) {
    const abs = join(workspaceRoot, relPath);
    fileHashes[relPath] = existsSync(abs) ? sha256Hex(readFileSync(abs)) : 'MISSING';
  }
  return {
    capturedAt: new Date().toISOString(),
    workspaceRoot,
    constitutionDigest,
    gitHead: readGitHead(workspaceRoot),
    lockfileFingerprint: computeLockfileHash(workspaceRoot),
    envKeyShapeHash: extractEnvKeyShapeHash(workspaceRoot),
    capabilityDigests: { ...capabilityDigests },
    fileHashes,
  };
}

/**
 * Pure deterministic assumption evaluator: compares a Security Passport / Receipt's pinned
 * `stateAssumptions` against a fresh `liveSnapshot`.
 */
export function evaluatePassportAssumptions(passport, liveSnapshot, { nowMs = Date.now() } = {}) {
  const pinned = passport?.stateAssumptions;
  if (!pinned) {
    const body = {
      schema: SENTINEL_REPORT_SCHEMA,
      passportDigest: passport?.digest ?? null,
      assumptionStatus: 'INCOMPLETE_OBSERVATION',
      stale: true,
      drifts: ['Passport contains no pinned stateAssumptions; freshness cannot be confirmed.'],
    };
    return { ...body, digest: sha256Hex(body) };
  }

  const drifts = [];

  if (passport.expiresAt && Date.parse(passport.expiresAt) <= nowMs) {
    drifts.push(`Authorization window expired at ${passport.expiresAt}.`);
  }

  if (pinned.constitutionDigest && liveSnapshot.constitutionDigest !== pinned.constitutionDigest) {
    drifts.push(
      `Agent Constitution drifted: pinned ${pinned.constitutionDigest.slice(0, 12)}, live ${String(liveSnapshot.constitutionDigest).slice(0, 12)}.`,
    );
  }

  if (pinned.gitHead && liveSnapshot.gitHead && liveSnapshot.gitHead !== pinned.gitHead) {
    drifts.push(
      `Git HEAD moved since verification: pinned ${pinned.gitHead.slice(0, 10)}, live ${liveSnapshot.gitHead.slice(0, 10)}.`,
    );
  }

  if (
    pinned.lockfileFingerprint &&
    liveSnapshot.lockfileFingerprint !== pinned.lockfileFingerprint
  ) {
    drifts.push(
      `Dependency manifest/lockfile changed: pinned ${pinned.lockfileFingerprint.slice(0, 24)}, live ${String(liveSnapshot.lockfileFingerprint).slice(0, 24)}.`,
    );
  }

  if (pinned.envKeyShapeHash && liveSnapshot.envKeyShapeHash !== pinned.envKeyShapeHash) {
    drifts.push('Environment variable key schema (.env) changed since verification.');
  }

  for (const [capId, expectedHash] of Object.entries(pinned.capabilityDigests || {})) {
    const actualHash = liveSnapshot.capabilityDigests?.[capId] || null;
    if (actualHash !== expectedHash) {
      drifts.push(
        `Linked capability "${capId}" digest drifted: pinned ${String(expectedHash).slice(0, 12)}, live ${String(actualHash).slice(0, 12)}.`,
      );
    }
  }

  for (const [relPath, expectedHash] of Object.entries(pinned.fileHashes || {})) {
    const actualHash = liveSnapshot.fileHashes?.[relPath] ?? 'UNOBSERVED';
    if (actualHash !== expectedHash) {
      drifts.push(`Pinned file "${relPath}" modified on disk after verification.`);
    }
  }

  const assumptionStatus = drifts.length === 0 ? 'ASSUMPTIONS_HOLD' : 'ASSUMPTION_INVALIDATED';
  const body = {
    schema: SENTINEL_REPORT_SCHEMA,
    passportDigest: passport.digest ?? null,
    evaluatedAt: new Date(nowMs).toISOString(),
    assumptionStatus,
    stale: drifts.length > 0,
    drifts,
  };
  return {
    ...body,
    digest: sha256Hex(body),
  };
}

/**
 * Appends a Sentinel evaluation to a hash-chained JSONL incident & assurance log.
 */
export function appendSentinelHistory(logPath, report) {
  mkdirSync(dirname(logPath), { recursive: true });
  let prevChainHash = '0'.repeat(64);
  if (existsSync(logPath)) {
    const lines = readFileSync(logPath, 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean);
    if (lines.length > 0) {
      const last = JSON.parse(lines[lines.length - 1]);
      prevChainHash = last.chainHash || prevChainHash;
    }
  }
  const entryCore = {
    prevChainHash,
    reportDigest: report.digest,
    assumptionStatus: report.assumptionStatus,
    drifts: report.drifts,
    evaluatedAt: report.evaluatedAt,
  };
  const chainHash = sha256Hex(canonicalJson(entryCore));
  const fullEntry = { ...entryCore, chainHash };
  appendFileSync(logPath, `${JSON.stringify(fullEntry)}\n`, 'utf8');
  return fullEntry;
}
