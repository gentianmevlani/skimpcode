/**
 * 6-Axis Sentinel Bindings & Volition Protected-Path Guard (`@islx/authority/sentinel-volition`).
 *
 * 1. 6-Axis Sentinel:
 *    Captures and validates workspace bindings across all 6 axes:
 *      - `contractSha256`
 *      - `requirementSha256`
 *      - `authorityScopeHash`
 *      - `dependencySliceHash`
 *      - `envSchemaHash` (sorted `.env*` key names only — zero secret values!)
 *      - `leaseExpiresAtMs`
 *
 * 2. Volition Guard (`checkVolitionPaths`):
 *    Enforces workspace root containment (blocking `..` and symlink escapes),
 *    prevents self-escalation (`.env*`, `permissions.json`, `constitution*.json`),
 *    blocks writes to `FROZEN-*` manifests, and blocks/quarantines agent edits
 *    to protected test suites (`*.test.*`, `*.spec.*`, `tests/**`, `__tests__/**`).
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { sha256Hex } from './durable-ledger.mjs';

export const SENTINEL_AXES = Object.freeze([
  'contractSha256',
  'requirementSha256',
  'authorityScopeHash',
  'dependencySliceHash',
  'envSchemaHash',
  'leaseExpiresAtMs',
]);

export const DEFAULT_PROTECTED_GLOBS = Object.freeze([
  '*.test.*',
  '**/*.test.*',
  '*.spec.*',
  '**/*.spec.*',
  'tests/**',
  '**/tests/**',
  '__tests__/**',
  '**/__tests__/**',
  'FROZEN-*',
  '**/FROZEN-*',
  '.env',
  '.env*',
  '**/.env*',
  '**/permissions.json',
  '**/constitution*.json',
]);

const SELF_ESCALATION_RE = /(?:^|\/)(?:\.env(?:\.[^/]+)?|permissions\.json|constitution[^/]*\.json)$/i;
const FROZEN_ARTIFACT_RE = /(?:^|\/)FROZEN-[^/]*$/i;
const PROTECTED_TEST_RE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^/]+$/i;

function resolveRealAncestor(absPath) {
  let cursor = resolve(absPath);
  const tail = [];
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(basename(cursor));
    cursor = parent;
  }
  try {
    const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
    return tail.length > 0 ? join(realBase, ...tail) : realBase;
  } catch {
    return resolve(absPath);
  }
}

function isWithinRoot(candidateAbs, rootAbs) {
  const realRoot = resolveRealAncestor(rootAbs);
  const realCandidate = resolveRealAncestor(candidateAbs);
  const rel = relative(realRoot, realCandidate);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function globToRegExp(pattern) {
  let pat = String(pattern || '').trim().replace(/\\/g, '/');
  if (pat.startsWith('./')) pat = pat.slice(2);

  // Convert glob tokens to regex carefully
  let regexStr = '^';
  let i = 0;
  while (i < pat.length) {
    if (pat.slice(i, i + 3) === '**/') {
      regexStr += '(?:.*/)?';
      i += 3;
      continue;
    }
    if (pat.slice(i, i + 2) === '**') {
      regexStr += '.*';
      i += 2;
      continue;
    }
    const ch = pat[i];
    if (ch === '*') {
      regexStr += '[^/]*';
    } else if (ch === '?') {
      regexStr += '[^/]';
    } else if ('.+^${}()|[]\\'.includes(ch)) {
      regexStr += `\\${ch}`;
    } else {
      regexStr += ch;
    }
    i += 1;
  }
  regexStr += '$';
  return new RegExp(regexStr, 'i');
}

export function matchGlob(relPath, pattern) {
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  const pat = String(pattern || '').replace(/\\/g, '/');
  if (globToRegExp(pat).test(norm)) return true;
  // Basename fallback for patterns without slashes (e.g. `*.test.*`, `FROZEN-*`)
  if (!pat.includes('/')) {
    return globToRegExp(pat).test(basename(norm));
  }
  return false;
}

function isMacosDatalessFile(st) {
  return process.platform === 'darwin' && st.isFile() && st.size > 0 && st.blocks === 0;
}

function hashFileList(workspaceRoot, relPaths) {
  const records = [];
  const unavailablePaths = [];
  for (const rel of [...relPaths].sort()) {
    const abs = isAbsolute(rel) ? resolve(rel) : resolve(workspaceRoot, rel);
    if (!isWithinRoot(abs, workspaceRoot)) {
      records.push([rel, 'OUT_OF_SCOPE']);
      continue;
    }
    if (!existsSync(abs)) {
      records.push([rel, 'MISSING']);
      continue;
    }
    const st = lstatSync(abs);
    if (st.isDirectory()) {
      records.push([rel, 'MISSING']);
      continue;
    }
    if (isMacosDatalessFile(st)) {
      unavailablePaths.push(rel);
      records.push([rel, 'UNAVAILABLE_CONTENT']);
      continue;
    }
    try {
      records.push([rel, sha256Hex(readFileSync(abs))]);
    } catch (err) {
      if (err && (err.code === 'ETIMEDOUT' || err.code === 'EAGAIN' || err.code === 'EDEADLK')) {
        unavailablePaths.push(rel);
        records.push([rel, 'UNAVAILABLE_CONTENT']);
        continue;
      }
      throw err;
    }
  }
  const contentAvailable = unavailablePaths.length === 0;
  return {
    digest: contentAvailable ? sha256Hex(records) : 'UNAVAILABLE_CONTENT_UNVERIFIED',
    contentAvailable,
    unavailablePaths,
  };
}

function extractEnvSchemaHash(workspaceRoot, envFiles = ['.env', '.env.local', '.env.production']) {
  const keyMap = {};
  const unavailablePaths = [];
  for (const rel of envFiles) {
    const abs = resolve(workspaceRoot, rel);
    if (!existsSync(abs)) continue;
    const st = lstatSync(abs);
    if (st.isDirectory()) continue;
    if (isMacosDatalessFile(st)) {
      unavailablePaths.push(rel);
      continue;
    }
    let raw;
    try {
      raw = readFileSync(abs, 'utf8');
    } catch (err) {
      if (err && (err.code === 'ETIMEDOUT' || err.code === 'EAGAIN' || err.code === 'EDEADLK')) {
        unavailablePaths.push(rel);
        continue;
      }
      throw err;
    }
    const keys = raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && line.includes('='))
      .map((line) => line.slice(0, line.indexOf('=')).trim())
      .filter(Boolean)
      .sort();
    keyMap[rel] = [...new Set(keys)];
  }
  const contentAvailable = unavailablePaths.length === 0;
  return {
    digest: contentAvailable ? sha256Hex(keyMap) : 'UNAVAILABLE_CONTENT_UNVERIFIED',
    contentAvailable,
    unavailablePaths,
  };
}

/**
 * Computes the 6-axis Sentinel workspace bindings without scanning `node_modules`
 * or shelling out to `git` or `find`.
 */
export function computeWorkspaceBindings({
  workspaceRoot = process.cwd(),
  contractPaths = null,
  requirementPaths = null,
  requirementText = null,
  authorityScope = null,
  allowedDomains = null,
  protectedGlobs = DEFAULT_PROTECTED_GLOBS,
  dependencyFiles = ['pnpm-lock.yaml', 'package-lock.json', 'Cargo.lock', 'package.json'],
  envFiles = ['.env', '.env.local', '.env.production'],
  leaseTtlMs = 60 * 60 * 1000,
  leaseExpiresAtMs = null,
  nowMs = Date.now(),
} = {}) {
  const root = resolve(workspaceRoot);

  const detectedContracts =
    contractPaths ??
    ['manifest.json', 'contract.isl', 'contract.islx', 'spec.islx'].filter((p) =>
      existsSync(resolve(root, p)),
    );

  const detectedRequirements =
    requirementPaths ??
    ['SPEC.md', 'PRD.md', 'README.md'].filter((p) => existsSync(resolve(root, p)));

  const contractRes = hashFileList(root, detectedContracts);
  const reqFilesRes = hashFileList(root, detectedRequirements);
  const contractSha256 = contractRes.digest;
  const requirementSha256 =
    !reqFilesRes.contentAvailable
      ? 'UNAVAILABLE_CONTENT_UNVERIFIED'
      : requirementText !== null && requirementText !== undefined
        ? sha256Hex({ files: reqFilesRes.digest, requirementText: String(requirementText) })
        : reqFilesRes.digest;

  const authorityScopeHash = sha256Hex({
    workspaceRoot: root,
    authorityScope: authorityScope ?? 'default',
    allowedDomains: allowedDomains ? [...allowedDomains].sort() : null,
    protectedGlobs: [...(protectedGlobs || DEFAULT_PROTECTED_GLOBS)],
  });

  const depRes = hashFileList(root, dependencyFiles);
  const envRes = extractEnvSchemaHash(root, envFiles);
  const dependencySliceHash = depRes.digest;
  const envSchemaHash = envRes.digest;

  const unavailableAxes = [];
  if (!contractRes.contentAvailable) unavailableAxes.push('contractSha256');
  if (!reqFilesRes.contentAvailable) unavailableAxes.push('requirementSha256');
  if (!depRes.contentAvailable) unavailableAxes.push('dependencySliceHash');
  if (!envRes.contentAvailable) unavailableAxes.push('envSchemaHash');

  const unavailablePaths = [
    ...new Set([
      ...contractRes.unavailablePaths,
      ...reqFilesRes.unavailablePaths,
      ...depRes.unavailablePaths,
      ...envRes.unavailablePaths,
    ]),
  ];
  const contentAvailable = unavailableAxes.length === 0;
  const resolvedLease = Number.isFinite(leaseExpiresAtMs)
    ? leaseExpiresAtMs
    : nowMs + Number(leaseTtlMs);

  return {
    schema: 'islx.sentinel-bindings/v1',
    workspaceRoot: root,
    capturedAtMs: nowMs,
    integrityState: contentAvailable ? 'VERIFIED_CONTENT' : 'UNAVAILABLE_CONTENT_UNVERIFIED',
    contentAvailable,
    verified: contentAvailable,
    unavailableAxes,
    unavailablePaths,
    contractSha256,
    requirementSha256,
    authorityScopeHash,
    dependencySliceHash,
    envSchemaHash,
    leaseExpiresAtMs: resolvedLease,
  };
}

/**
 * Evaluates 6-axis Sentinel freshness and content availability by comparing `expectedBindings`
 * (or `pinnedBindings`) against `liveBindings`.
 *
 * Security invariant: metadata-only or evicted/unavailable file stubs (`digest === null` or
 * `contentAvailable === false`) NEVER satisfy content-integrity verification.
 */
export function checkSentinel({
  workspaceRoot = process.cwd(),
  expectedBindings = null,
  pinnedBindings = null,
  liveBindings = null,
  allowedDomains = null,
  protectedGlobs = DEFAULT_PROTECTED_GLOBS,
  requireVerifiedContent = false,
  nowMs = Date.now(),
  ...bindingOpts
} = {}) {
  const expected = expectedBindings || pinnedBindings;
  const live =
    liveBindings ||
    computeWorkspaceBindings({
      workspaceRoot,
      allowedDomains,
      protectedGlobs,
      nowMs,
      ...bindingOpts,
    });

  if (!expected || typeof expected !== 'object') {
    const liveUnavailable = live?.contentAvailable === false;
    if (requireVerifiedContent) {
      return {
        ok: false,
        valid: false,
        verified: false,
        integrityState: liveUnavailable ? 'UNAVAILABLE_CONTENT_UNVERIFIED' : 'UNPINNED_UNVERIFIED',
        status: liveUnavailable ? 'CONTENT_UNAVAILABLE_UNVERIFIED' : 'UNPINNED_UNVERIFIED',
        code: liveUnavailable ? 'SENTINEL_CONTENT_UNAVAILABLE' : 'SENTINEL_UNPINNED_UNVERIFIED',
        invalidatedAxes: liveUnavailable ? [...(live.unavailableAxes || [])] : ['unpinned'],
        unavailableAxes: [...(live?.unavailableAxes || [])],
        unavailablePaths: [...(live?.unavailablePaths || [])],
        drifts: [
          liveUnavailable
            ? `Workspace content unavailable for integrity check: ${(live.unavailablePaths || []).join(', ')}`
            : 'Protected action requires pinned verified Sentinel bindings.',
        ],
        expectedBindings: null,
        liveBindings: live,
      };
    }
    return {
      ok: !liveUnavailable,
      valid: !liveUnavailable,
      verified: false,
      integrityState: liveUnavailable ? 'UNAVAILABLE_CONTENT_UNVERIFIED' : 'UNPINNED_UNVERIFIED',
      status: liveUnavailable ? 'CONTENT_UNAVAILABLE_UNVERIFIED' : 'UNPINNED_UNVERIFIED',
      code: liveUnavailable ? 'SENTINEL_CONTENT_UNAVAILABLE' : 'SENTINEL_UNPINNED',
      invalidatedAxes: liveUnavailable ? [...(live.unavailableAxes || [])] : [],
      unavailableAxes: [...(live?.unavailableAxes || [])],
      unavailablePaths: [...(live?.unavailablePaths || [])],
      drifts: liveUnavailable
        ? [`Evicted/unavailable files cannot be content-verified: ${(live.unavailablePaths || []).join(', ')}`]
        : [],
      expectedBindings: null,
      liveBindings: live,
    };
  }

  const invalidatedAxes = [];
  const drifts = [];
  const unavailableSet = new Set([
    ...(Array.isArray(expected.unavailableAxes) ? expected.unavailableAxes : []),
    ...(Array.isArray(live?.unavailableAxes) ? live.unavailableAxes : []),
  ]);
  const unavailablePaths = [
    ...new Set([
      ...(Array.isArray(expected.unavailablePaths) ? expected.unavailablePaths : []),
      ...(Array.isArray(live?.unavailablePaths) ? live.unavailablePaths : []),
    ]),
  ];

  if (Number.isFinite(expected.leaseExpiresAtMs) && nowMs > expected.leaseExpiresAtMs) {
    invalidatedAxes.push('leaseExpiresAtMs');
    drifts.push(`Sentinel lease expired at ${new Date(expected.leaseExpiresAtMs).toISOString()}.`);
  }

  const hashAxes = [
    'contractSha256',
    'requirementSha256',
    'authorityScopeHash',
    'dependencySliceHash',
    'envSchemaHash',
  ];

  for (const axis of hashAxes) {
    const expUnavailable = expected[axis] === 'UNAVAILABLE_CONTENT_UNVERIFIED';
    const liveUnavailable = live && live[axis] === 'UNAVAILABLE_CONTENT_UNVERIFIED';
    if (unavailableSet.has(axis) || expUnavailable || liveUnavailable) {
      unavailableSet.add(axis);
      if (!invalidatedAxes.includes(axis)) invalidatedAxes.push(axis);
      drifts.push(`Axis "${axis}" content is unavailable/unverified (dataless or unreadable file stub).`);
      continue;
    }
    if (expected[axis] && live && live[axis] && expected[axis] !== live[axis]) {
      invalidatedAxes.push(axis);
      drifts.push(
        `Axis "${axis}" drifted: expected ${String(expected[axis]).slice(0, 12)}, live ${String(live[axis]).slice(0, 12)}.`,
      );
    }
  }

  const hasUnavailable =
    unavailableSet.size > 0 ||
    expected.contentAvailable === false ||
    live?.contentAvailable === false;
  const ok = !hasUnavailable && invalidatedAxes.length === 0;
  const code = hasUnavailable
    ? 'SENTINEL_CONTENT_UNAVAILABLE'
    : ok
      ? 'SENTINEL_OK'
      : invalidatedAxes.includes('leaseExpiresAtMs')
        ? 'SENTINEL_LEASE_EXPIRED'
        : 'SENTINEL_DRIFT_DETECTED';

  return {
    ok,
    valid: ok,
    verified: ok,
    integrityState: hasUnavailable
      ? 'UNAVAILABLE_CONTENT_UNVERIFIED'
      : ok
        ? 'VERIFIED_CONTENT'
        : 'DRIFT_INVALIDATED',
    status: hasUnavailable
      ? 'CONTENT_UNAVAILABLE_UNVERIFIED'
      : ok
        ? 'ASSUMPTIONS_HOLD'
        : 'ASSUMPTION_INVALIDATED',
    code,
    invalidatedAxes,
    unavailableAxes: [...unavailableSet],
    unavailablePaths,
    drifts,
    expectedBindings: expected,
    liveBindings: live,
  };
}

/**
 * Volition Protected-Path Guard:
 * Checks proposed file paths / edits against workspace containment, self-escalation
 * guards, `FROZEN-*` immutability, and protected test globs (`*.test.*`, `tests/**`, etc.).
 * Optionally writes quarantined attempted edits to `quarantineDir` without modifying
 * protected files on disk.
 */
export function checkVolitionPaths(
  pathsOrOpts,
  {
    workspaceRoot = process.cwd(),
    protectedGlobs = DEFAULT_PROTECTED_GLOBS,
    quarantineDir = null,
    quarantine = false,
    taskId = 'volition-check',
  } = {},
) {
  let opts = {
    workspaceRoot,
    protectedGlobs,
    quarantineDir,
    quarantine,
    taskId,
  };

  let items = [];
  if (Array.isArray(pathsOrOpts)) {
    items = pathsOrOpts.map((p) => (typeof p === 'string' ? { path: p } : p));
  } else if (pathsOrOpts && typeof pathsOrOpts === 'object') {
    opts = { ...opts, ...pathsOrOpts };
    if (Array.isArray(pathsOrOpts.proposedFiles)) {
      items = pathsOrOpts.proposedFiles;
    } else if (Array.isArray(pathsOrOpts.paths)) {
      items = pathsOrOpts.paths.map((p) => (typeof p === 'string' ? { path: p } : p));
    } else if (typeof pathsOrOpts.path === 'string') {
      items = [{ path: pathsOrOpts.path, content: pathsOrOpts.content }];
    }
  } else if (typeof pathsOrOpts === 'string') {
    items = [{ path: pathsOrOpts }];
  }

  const root = resolve(opts.workspaceRoot || process.cwd());
  const activeGlobs =
    Array.isArray(opts.protectedGlobs) && opts.protectedGlobs.length > 0
      ? opts.protectedGlobs
      : DEFAULT_PROTECTED_GLOBS;

  const permitted = [];
  const blocked = [];
  const quarantined = [];

  for (const entry of items) {
    const rawPath = String(entry?.path || '');
    const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(root, rawPath);
    const rel = relative(root, abs).replace(/\\/g, '/');

    if (!isWithinRoot(abs, root)) {
      blocked.push({
        path: rawPath,
        relPath: rel,
        verdict: 'BLOCK',
        code: 'OUT_OF_SCOPE_PATH',
        reason: `Path "${rawPath}" escapes workspaceRoot "${root}".`,
        matchedGlob: null,
      });
      continue;
    }

    const matchedGlob = activeGlobs.find((g) => matchGlob(rel, g)) || null;
    const isSelfEscalation = SELF_ESCALATION_RE.test(rel);
    const isFrozen = FROZEN_ARTIFACT_RE.test(rel);
    const isTest = PROTECTED_TEST_RE.test(rel);

    if (isSelfEscalation || isFrozen || isTest || matchedGlob) {
      let verdict = 'QUARANTINE_PROPOSED_TEST';
      let code = 'TEST_SUITE_PROTECTED';
      let reason = `Agent edits to protected test path "${rel}" are blocked/quarantined.`;

      if (isFrozen) {
        verdict = 'BLOCK';
        code = 'FROZEN_ARTIFACT_PROTECTED';
        reason = `Frozen artifact "${rel}" is immutable and cannot be edited.`;
      } else if (isSelfEscalation) {
        verdict = 'BLOCK';
        code = 'SELF_ESCALATION_FORBIDDEN';
        reason = `Self-permission / secret file "${rel}" cannot be modified autonomously.`;
      } else if (!isTest && matchedGlob) {
        verdict = 'QUARANTINE_PROTECTED_PATH';
        code = 'PROTECTED_PATH_VIOLATION';
        reason = `Path "${rel}" matches protected glob "${matchedGlob}".`;
      }

      const violation = {
        path: rawPath,
        relPath: rel,
        verdict,
        code,
        reason,
        matchedGlob,
      };
      blocked.push(violation);

      if (opts.quarantine || opts.quarantineDir) {
        const qDir = resolve(opts.quarantineDir || join(root, '.islx-volition-quarantine'));
        mkdirSync(qDir, { recursive: true });
        const safeName = rel.replace(/[^A-Za-z0-9._-]+/g, '__');
        const qPath = join(qDir, `${opts.taskId || 'volition'}-${safeName}.quarantined.json`);
        writeFileSync(
          qPath,
          `${JSON.stringify(
            {
              schema: 'islx.volition-quarantine/v1',
              taskId: opts.taskId || 'volition',
              originalAttemptedPath: rel,
              originalContent: entry?.content ?? null,
              verdict,
              code,
              matchedGlob,
              quarantinedAt: new Date().toISOString(),
            },
            null,
            2,
          )}\n`,
          'utf8',
        );
        quarantined.push({
          ...violation,
          quarantineArtifactPath: qPath,
        });
      }
      continue;
    }

    permitted.push(entry);
  }

  const allowed = blocked.length === 0;
  const topViolation = blocked[0] || null;
  return {
    ok: allowed,
    allowed,
    verdict: allowed ? 'ALLOW' : topViolation.verdict,
    code: allowed ? 'VOLITION_PATH_ALLOWED' : topViolation.code,
    permitted,
    blocked,
    quarantined,
  };
}
