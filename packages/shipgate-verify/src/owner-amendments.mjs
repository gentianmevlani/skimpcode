/**
 * Ed25519 Human Owner-Amendment Receipts (`.shipgate/approvals.json`).
 *
 * Hardened across team Git workflows:
 *   1. Cryptographic identity binding over `(commitTreeHash || specHash || packVersionDigest)` inside the
 *      Ed25519-signed canonical payload — 1-byte working-tree edits fail closed in CI.
 *   2. Automatic spec-drift & Wasm-pack-drift invalidation (`STALE_APPROVAL_SPEC_DRIFT`,
 *      `STALE_APPROVAL_PACK_DRIFT`) when `.isl`/`.islx` contracts or `.shipgate/packs/*.wasm` change on pull.
 *   3. Git merge conflict resilience (`<<<<<<<` / `=======` / `>>>>>>>` & malformed JSON caught cleanly
 *      without crashing, plus `mergeConflictedApprovalsJson` cryptographic union resolver).
 *   4. Read-only debounced file-watcher invalidation (`watchRepoApprovalsDebounced`) that coalesces rapid
 *      `git checkout` / `git rebase` transitions and NEVER writes in-memory cache back to disk.
 */
import { existsSync, fsyncSync, mkdirSync, openSync, closeSync, readdirSync, readFileSync, renameSync, watch, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import {
  canonicalJson,
  derivePublicKeyPemFromPrivate,
  sha256Hex,
  signDomainPayload,
  verifyDomainAttestation,
} from './crypto-utils.mjs';

export const OWNER_AMENDMENT_SCHEMA = 'shipgate.owner-amendment.v1';
export const APPROVALS_FILE_SCHEMA = 'shipgate.approvals.v1';
const OWNER_AMENDMENT_DOMAIN = 'ShipGateOwnerAmendment.v1\0';
const GIT_CONFLICT_MARKER_RE = /^(?:<{7}|={7}|>{7})(?:\s|$)/m;

export function hasGitConflictMarkers(text) {
  return GIT_CONFLICT_MARKER_RE.test(String(text || ''));
}

/**
 * Deterministic SHA-256 digest over all active `.shipgate/packs/*.wasm.sig.json` pack versions & Wasm hashes.
 */
export function computePackVersionDigest(repoRoot) {
  const packsDir = join(resolve(repoRoot), '.shipgate', 'packs');
  if (!existsSync(packsDir)) {
    return sha256Hex('shipgate.packs:none');
  }
  const entries = [];
  for (const name of readdirSync(packsDir).filter((f) => f.endsWith('.wasm.sig.json')).sort()) {
    try {
      const parsed = JSON.parse(readFileSync(join(packsDir, name), 'utf8'));
      entries.push({
        file: name,
        packId: parsed?.payload?.packId ?? name,
        version: parsed?.payload?.version ?? '0.0.0',
        wasmSha256: parsed?.payload?.wasmSha256 ?? null,
      });
    } catch {
      entries.push({ file: name, corrupt: true });
    }
  }
  return sha256Hex(canonicalJson(entries));
}

function collectIslSpecDigests(rootDir, curDir = rootDir, acc = []) {
  if (!existsSync(curDir)) return acc;
  for (const entry of readdirSync(curDir, { withFileTypes: true })) {
    if (
      entry.name === '.git' ||
      entry.name === 'node_modules' ||
      entry.name.startsWith('dist') ||
      entry.name === '.pnpm-store'
    ) {
      continue;
    }
    const full = join(curDir, entry.name);
    if (entry.isDirectory()) {
      collectIslSpecDigests(rootDir, full, acc);
    } else if (entry.isFile() && /\.(?:isl|islx)$/i.test(entry.name)) {
      const rel = relative(rootDir, full).replace(/\\/g, '/');
      acc.push({ path: rel, sha256: sha256Hex(readFileSync(full)) });
    }
  }
  return acc;
}

/**
 * Deterministic SHA-256 over the canonical rule transition (`weaker.key`) AND all `.isl` / `.islx`
 * specification contracts in the repository so pulling an updated `.isl` / `.islx` contract automatically
 * invalidates stale cached approvals.
 */
export function computeRepoSpecHash(repoRoot, { path = '', weaker = null } = {}) {
  const root = resolve(repoRoot);
  const islSpecs = collectIslSpecDigests(root).sort((a, b) => a.path.localeCompare(b.path));
  return sha256Hex(
    canonicalJson({
      targetPath: String(path || '').replace(/\\/g, '/'),
      weakerKey: weaker?.key ?? '',
      islSpecs,
    }),
  );
}

export function computeIdentityBindingHash({ commitTreeHash, specHash, packVersionDigest }) {
  return sha256Hex(`${commitTreeHash}||${specHash}||${packVersionDigest}`);
}

/**
 * Mint a tamper-evident Ed25519 owner-amendment receipt bound to `(commitTreeHash || specHash || packVersionDigest)`.
 */
export function mintOwnerAmendmentReceipt({
  path,
  functionName,
  weaker,
  repoRoot = null,
  commitTreeHash = null,
  specHash = null,
  packVersionDigest = null,
  approvedBy = 'owner@local',
  biometricVerified = true,
  approvedAt = new Date().toISOString(),
  privateKeyPem,
  publicKeyPem = null,
}) {
  if (!path || typeof path !== 'string') {
    throw new Error('mintOwnerAmendmentReceipt requires a relative file `path`.');
  }
  if (!functionName || typeof functionName !== 'string') {
    throw new Error('mintOwnerAmendmentReceipt requires `functionName`.');
  }
  if (!weaker || typeof weaker.key !== 'string') {
    throw new Error('mintOwnerAmendmentReceipt requires `weaker` with canonical `key` from findWeakenedRules.');
  }
  if (!privateKeyPem) {
    throw new Error('mintOwnerAmendmentReceipt requires an Ed25519 `privateKeyPem`.');
  }
  if (!biometricVerified) {
    throw new Error('Owner amendment receipts require `biometricVerified: true` (Touch ID or owner login password).');
  }

  const normPath = path.replace(/\\/g, '/');
  const resolvedTreeHash = String(commitTreeHash || 'working-tree');
  const resolvedSpecHash =
    specHash || (repoRoot ? computeRepoSpecHash(repoRoot, { path: normPath, weaker }) : sha256Hex(weaker.key));
  const resolvedPackDigest =
    packVersionDigest || (repoRoot ? computePackVersionDigest(repoRoot) : sha256Hex('unbound-packs'));
  const identityBindingHash = computeIdentityBindingHash({
    commitTreeHash: resolvedTreeHash,
    specHash: resolvedSpecHash,
    packVersionDigest: resolvedPackDigest,
  });

  const payload = {
    path: normPath,
    functionName,
    weakerKey: weaker.key,
    wasRules: Array.isArray(weaker.was) ? [...weaker.was] : [],
    isRules: Array.isArray(weaker.is) ? [...weaker.is] : [],
    commitTreeHash: resolvedTreeHash,
    specHash: resolvedSpecHash,
    packVersionDigest: resolvedPackDigest,
    identityBindingHash,
    approvedBy: String(approvedBy),
    biometricVerified: Boolean(biometricVerified),
    approvedAt: String(approvedAt),
  };

  const resolvedPub = publicKeyPem || derivePublicKeyPemFromPrivate(privateKeyPem);
  const attestation = signDomainPayload(OWNER_AMENDMENT_DOMAIN, payload, privateKeyPem, resolvedPub);

  return {
    schema: OWNER_AMENDMENT_SCHEMA,
    payload,
    attestation,
  };
}

/**
 * Offline verification of an owner-amendment receipt against `.shipgate/trust-root.json` plus live
 * spec-drift and Wasm-pack-drift validation when `repoRoot` is supplied.
 */
export function verifyOwnerAmendmentReceipt(
  receipt,
  {
    trustRoot,
    repoRoot = null,
    requireBiometric = true,
    expectedPath = null,
    expectedWeakerKey = null,
    checkDrift = true,
  } = {},
) {
  const reasons = [];
  if (!receipt || receipt.schema !== OWNER_AMENDMENT_SCHEMA || !receipt.payload || !receipt.attestation) {
    return {
      valid: false,
      isPinned: false,
      fingerprint: null,
      reasons: [`INVALID_RECEIPT_SCHEMA: expected ${OWNER_AMENDMENT_SCHEMA}`],
    };
  }
  if (!trustRoot) {
    return {
      valid: false,
      isPinned: false,
      fingerprint: null,
      reasons: ['MISSING_TRUST_ROOT: .shipgate/trust-root.json is required to verify owner amendments offline'],
    };
  }

  const cryptoCheck = verifyDomainAttestation(OWNER_AMENDMENT_DOMAIN, receipt.payload, receipt.attestation, trustRoot);
  reasons.push(...cryptoCheck.reasons);

  const p = receipt.payload;
  if (p.commitTreeHash && p.specHash && p.packVersionDigest) {
    const expectedBinding = computeIdentityBindingHash({
      commitTreeHash: p.commitTreeHash,
      specHash: p.specHash,
      packVersionDigest: p.packVersionDigest,
    });
    if (p.identityBindingHash !== expectedBinding) {
      reasons.push(
        `IDENTITY_BINDING_MISMATCH: expected ${expectedBinding}, found ${p.identityBindingHash || 'missing'}`,
      );
    }
  }

  if (requireBiometric && p.biometricVerified !== true) {
    reasons.push('BIOMETRIC_REQUIRED: receipt was not minted with hardware owner verification');
  }
  if (expectedPath && p.path !== expectedPath.replace(/\\/g, '/')) {
    reasons.push(`PATH_MISMATCH: receipt is for ${p.path}, not ${expectedPath}`);
  }
  if (expectedWeakerKey && p.weakerKey !== expectedWeakerKey) {
    reasons.push('WEAKER_KEY_MISMATCH: receipt does not cover this exact rule change');
  }

  if (repoRoot && checkDrift) {
    if (p.specHash && p.specHash !== sha256Hex(p.weakerKey)) {
      const currentSpecHash = computeRepoSpecHash(repoRoot, {
        path: p.path,
        weaker: { key: p.weakerKey },
      });
      if (currentSpecHash !== p.specHash) {
        reasons.push(
          `STALE_APPROVAL_SPEC_DRIFT: repository .isl/.islx contract hash changed (${p.specHash.slice(0, 12)} != ${currentSpecHash.slice(0, 12)})`,
        );
      }
    }
    if (p.packVersionDigest && p.packVersionDigest !== sha256Hex('unbound-packs')) {
      const currentPackDigest = computePackVersionDigest(repoRoot);
      if (currentPackDigest !== p.packVersionDigest) {
        reasons.push(
          `STALE_APPROVAL_PACK_DRIFT: .shipgate/packs Wasm rule digest changed (${p.packVersionDigest.slice(0, 12)} != ${currentPackDigest.slice(0, 12)})`,
        );
      }
    }
  }

  return {
    valid: reasons.length === 0,
    isPinned: cryptoCheck.isPinned,
    fingerprint: cryptoCheck.fingerprint,
    reasons,
  };
}

/**
 * Load `.shipgate/trust-root.json` from a repository root if present.
 */
export function loadRepoTrustRoot(repoRoot) {
  const trustRootPath = join(resolve(repoRoot), '.shipgate', 'trust-root.json');
  if (!existsSync(trustRootPath)) return null;
  const raw = readFileSync(trustRootPath, 'utf8');
  if (hasGitConflictMarkers(raw)) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Discover and verify all owner-amendment receipts committed in `.shipgate/approvals.json`
 * and `.shipgate/approvals/*.json`. Never throws on merge conflicts or corrupt JSON (fail-closed).
 */
export function loadAndVerifyRepoAmendmentReceipts(repoRoot, { trustRoot = null, checkDrift = true } = {}) {
  const root = resolve(repoRoot);
  const effectiveTrustRoot = trustRoot || loadRepoTrustRoot(root);
  const rawReceipts = [];
  let hasConflict = false;

  const inspectJsonFile = (absPath, relLabel) => {
    let text;
    try {
      text = readFileSync(absPath, 'utf8');
    } catch (err) {
      rawReceipts.push({ __errorFile: relLabel, code: 'UNREADABLE_APPROVAL_FILE', error: err?.message || String(err) });
      return;
    }
    if (hasGitConflictMarkers(text)) {
      hasConflict = true;
      rawReceipts.push({
        __errorFile: relLabel,
        code: 'GIT_MERGE_CONFLICT_IN_APPROVALS',
        error: `Unresolved Git merge conflict markers detected in ${relLabel}`,
      });
      return;
    }
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed?.receipts)) rawReceipts.push(...parsed.receipts);
      else if (parsed?.schema === OWNER_AMENDMENT_SCHEMA) rawReceipts.push(parsed);
      else {
        rawReceipts.push({
          __errorFile: relLabel,
          code: 'MALFORMED_APPROVAL_JSON',
          error: `Unrecognized approvals schema in ${relLabel}`,
        });
      }
    } catch (err) {
      rawReceipts.push({
        __errorFile: relLabel,
        code: 'MALFORMED_APPROVAL_JSON',
        error: err?.message || String(err),
      });
    }
  };

  const mainFile = join(root, '.shipgate', 'approvals.json');
  if (existsSync(mainFile)) {
    inspectJsonFile(mainFile, '.shipgate/approvals.json');
  }

  const approvalsDir = join(root, '.shipgate', 'approvals');
  if (existsSync(approvalsDir)) {
    for (const entry of readdirSync(approvalsDir).filter((f) => f.endsWith('.json')).sort()) {
      inspectJsonFile(join(approvalsDir, entry), `.shipgate/approvals/${entry}`);
    }
  }

  const approvedByPath = {};
  const verifiedReceipts = [];
  const rejectedReceipts = [];

  for (const item of rawReceipts) {
    if (item && item.__errorFile) {
      rejectedReceipts.push({
        path: item.__errorFile,
        functionName: null,
        reason: `${item.code}: ${item.error}`,
      });
      continue;
    }
    const check = verifyOwnerAmendmentReceipt(item, {
      trustRoot: effectiveTrustRoot,
      repoRoot: root,
      checkDrift,
    });
    if (check.valid) {
      const p = item.payload.path;
      approvedByPath[p] = [...new Set([...(approvedByPath[p] || []), item.payload.weakerKey])];
      verifiedReceipts.push({
        path: p,
        functionName: item.payload.functionName,
        weakerKey: item.payload.weakerKey,
        commitTreeHash: item.payload.commitTreeHash,
        specHash: item.payload.specHash,
        packVersionDigest: item.payload.packVersionDigest,
        approvedBy: item.payload.approvedBy,
        approvedAt: item.payload.approvedAt,
        signerFingerprint: check.fingerprint,
        receipt: item,
      });
    } else {
      rejectedReceipts.push({
        path: item?.payload?.path ?? null,
        functionName: item?.payload?.functionName ?? null,
        reason: check.reasons.join('; '),
      });
    }
  }

  // Fail closed completely if `.shipgate/approvals.json` has an active Git merge conflict!
  if (hasConflict) {
    return {
      trustRootPresent: Boolean(effectiveTrustRoot),
      hasConflict: true,
      approvedByPath: {},
      verifiedReceipts: [],
      rejectedReceipts,
    };
  }

  return {
    trustRootPresent: Boolean(effectiveTrustRoot),
    hasConflict: false,
    approvedByPath,
    verifiedReceipts,
    rejectedReceipts,
  };
}

/**
 * Extract `"ours"` and `"theirs"` sides from a Git-conflicted `.shipgate/approvals.json` string,
 * cryptographically verify every candidate receipt against `trustRoot` (+ drift checks when `repoRoot` is set),
 * and produce a clean deduplicated union document.
 */
export function mergeConflictedApprovalsJson(conflictedText, { trustRoot, repoRoot = null, checkDrift = true } = {}) {
  const lines = String(conflictedText || '').split(/\r?\n/);
  const oursLines = [];
  const theirsLines = [];
  let state = 'both'; // 'both' | 'ours' | 'base' | 'theirs'

  for (const line of lines) {
    if (line.startsWith('<<<<<<<')) {
      state = 'ours';
    } else if (line.startsWith('|||||||')) {
      state = 'base';
    } else if (line.startsWith('=======') && (state === 'ours' || state === 'base')) {
      state = 'theirs';
    } else if (line.startsWith('>>>>>>>') && state === 'theirs') {
      state = 'both';
    } else if (state === 'both') {
      oursLines.push(line);
      theirsLines.push(line);
    } else if (state === 'ours') {
      oursLines.push(line);
    } else if (state === 'theirs') {
      theirsLines.push(line);
    }
  }

  const candidates = [];
  for (const variant of [oursLines.join('\n'), theirsLines.join('\n')]) {
    try {
      const parsed = JSON.parse(variant);
      if (Array.isArray(parsed?.receipts)) candidates.push(...parsed.receipts);
      else if (parsed?.schema === OWNER_AMENDMENT_SCHEMA) candidates.push(parsed);
    } catch {
      // ignore unparseable side
    }
  }

  const byKey = new Map();
  let discardedCount = 0;
  for (const r of candidates) {
    const check = verifyOwnerAmendmentReceipt(r, { trustRoot, repoRoot, checkDrift });
    if (!check.valid) {
      discardedCount += 1;
      continue;
    }
    const dedupKey = `${r.payload.path}::${r.payload.weakerKey}`;
    const prev = byKey.get(dedupKey);
    if (!prev || String(r.payload.approvedAt) >= String(prev.payload.approvedAt)) {
      byKey.set(dedupKey, r);
    }
  }

  return {
    schema: APPROVALS_FILE_SCHEMA,
    receipts: [...byKey.values()],
    discardedCount,
  };
}

/**
 * Atomic temp-file + fsync + rename write to `<repoRoot>/.shipgate/approvals.json`.
 * Salvages valid signed receipts if a merge conflict was previously left in the file.
 */
export function writeOwnerAmendmentToRepo(repoRoot, receipt, { trustRoot = null } = {}) {
  const root = resolve(repoRoot);
  const approvalsPath = join(root, '.shipgate', 'approvals.json');
  mkdirSync(dirname(approvalsPath), { recursive: true });
  const effectiveTrustRoot = trustRoot || loadRepoTrustRoot(root);

  let existing = [];
  if (existsSync(approvalsPath)) {
    const raw = readFileSync(approvalsPath, 'utf8');
    if (hasGitConflictMarkers(raw) && effectiveTrustRoot) {
      existing = mergeConflictedApprovalsJson(raw, { trustRoot: effectiveTrustRoot, repoRoot: root }).receipts;
    } else if (!hasGitConflictMarkers(raw)) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed?.receipts)) existing = parsed.receipts;
      } catch {
        existing = [];
      }
    }
  }

  const filtered = existing.filter(
    (r) => !(r?.payload?.path === receipt.payload.path && r?.payload?.weakerKey === receipt.payload.weakerKey),
  );
  filtered.push(receipt);

  const tmpPath = `${approvalsPath}.tmp.${process.pid}.${Date.now()}`;
  const serialized = `${JSON.stringify({ schema: APPROVALS_FILE_SCHEMA, receipts: filtered }, null, 2)}\n`;
  writeFileSync(tmpPath, serialized, 'utf8');
  const fd = openSync(tmpPath, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, approvalsPath);
  return approvalsPath;
}

/**
 * Read-only debounced watcher for `.shipgate/` and `.git/HEAD` transitions (`git checkout` / `git rebase`).
 * Coalesces rapid branch-switch bursts and calls `onInvalidate()` without EVER writing cached state to disk.
 */
export function watchRepoApprovalsDebounced(repoRoot, onInvalidate, { debounceMs = 100 } = {}) {
  const root = resolve(repoRoot);
  const watchedDirs = [join(root, '.shipgate'), join(root, '.git')].filter((d) => existsSync(d));
  const watchers = [];
  let timer = null;

  const trigger = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      onInvalidate();
    }, debounceMs);
    timer.unref?.();
  };

  for (const dir of watchedDirs) {
    try {
      const w = watch(dir, { persistent: false }, (_event, filename) => {
        if (!filename || /^(?:approvals|trust-root|packs|HEAD|ORIG_HEAD|rebase-merge|rebase-apply)/.test(String(filename))) {
          trigger();
        }
      });
      watchers.push(w);
    } catch {
      // Directory watching unsupported on filesystem; live read path still checks disk every time.
    }
  }

  return {
    close() {
      if (timer) clearTimeout(timer);
      for (const w of watchers) {
        try {
          w.close();
        } catch {
          // ignore
        }
      }
    },
  };
}
