/**
 * Durable Append-Only Hash-Chained Security Ledger, Ed25519 Approval Grants,
 * and Persistent Revocations (`@islx/authority/durable-ledger`).
 *
 * Guarantees:
 *   - Every entry is hash-chained (`prevHash -> entryHash`) over canonical JSON.
 *   - Every disk append is written with mode `0o600` and flushed via `fsyncSync`.
 *   - Reloading across process restarts replays consumed nonces & revocations
 *     and fails closed (`SECURITY_LEDGER_CORRUPTED`) on any tampered, truncated,
 *     or malformed line.
 *   - Single-use Ed25519 grants enforce trusted issuer keys, revocation status,
 *     TTL expiration, replay nonce uniqueness, and scope/target bindings.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const APPROVAL_GRANT_SCHEMA = 'islx.approval-grant/v1';
export const GENESIS_HASH = '0'.repeat(64);

const PERMISSION_SCOPE_RANK = Object.freeze({
  pure: 0,
  read_only: 1,
  propose_only: 2,
  workspace_write: 3,
  approval_gated: 4,
  privileged: 5,
});

export function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString(10));
  if (typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return 'null';
}

export function sha256Hex(value) {
  const input = Buffer.isBuffer(value)
    ? value
    : Buffer.from(typeof value === 'string' ? value : canonicalJson(value), 'utf8');
  return createHash('sha256').update(input).digest('hex');
}

export function keyFingerprint(publicKeyPemOrKeyObject) {
  const pub =
    typeof publicKeyPemOrKeyObject === 'string'
      ? createPublicKey(publicKeyPemOrKeyObject)
      : publicKeyPemOrKeyObject;
  const spkiDer = pub.export({ type: 'spki', format: 'der' });
  return sha256Hex(spkiDer).slice(0, 16);
}

export function generateEd25519KeyPair(keyId = null) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const computedId = keyId || `key-${sha256Hex(spkiDer).slice(0, 16)}`;
  return {
    keyId: computedId,
    publicKey,
    privateKey,
    publicKeyPem,
    privateKeyPem,
    spkiBase64: spkiDer.toString('base64'),
  };
}

function toCanonicalPublicPem(keyInput) {
  const pub = typeof keyInput === 'string' ? createPublicKey(keyInput) : createPublicKey(keyInput);
  return pub.export({ type: 'spki', format: 'pem' }).toString();
}

export function normalizeTrustedPublicKeys(trustedPublicKeys) {
  const byKeyId = new Map();
  const pemSet = new Set();

  const register = (keyId, pemLike) => {
    if (!pemLike) return;
    const pem = toCanonicalPublicPem(pemLike);
    pemSet.add(pem);
    const fp = keyFingerprint(pem);
    byKeyId.set(fp, pem);
    if (keyId) {
      byKeyId.set(String(keyId), pem);
    }
  };

  if (!trustedPublicKeys) {
    return { byKeyId, pemSet };
  }
  if (trustedPublicKeys instanceof Map) {
    for (const [k, v] of trustedPublicKeys.entries()) {
      register(k, v);
    }
    return { byKeyId, pemSet };
  }
  if (Array.isArray(trustedPublicKeys)) {
    for (const item of trustedPublicKeys) {
      if (typeof item === 'string') {
        register(null, item);
      } else if (item && typeof item === 'object') {
        register(item.keyId || item.id || null, item.publicKeyPem || item.publicKey || item.pem);
      }
    }
    return { byKeyId, pemSet };
  }
  if (typeof trustedPublicKeys === 'object') {
    for (const [k, v] of Object.entries(trustedPublicKeys)) {
      register(k, v);
    }
  }
  return { byKeyId, pemSet };
}

function appendLineFsync(filePath, line) {
  mkdirSync(dirname(filePath), { recursive: true });
  const fd = openSync(filePath, 'a', 0o600);
  try {
    writeSync(fd, line, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

export function signCanonicalPayload(payload, privateKeyPemOrObj, keyId = null) {
  const priv = typeof privateKeyPemOrObj === 'string' ? createPrivateKey(privateKeyPemOrObj) : privateKeyPemOrObj;
  const pubPem = createPublicKey(priv).export({ type: 'spki', format: 'pem' }).toString();
  const resolvedKeyId = keyId || keyFingerprint(pubPem);
  const canonical = canonicalJson(payload);
  const signatureBase64 = cryptoSign(null, Buffer.from(canonical, 'utf8'), priv).toString('base64');
  return {
    algorithm: 'ed25519',
    keyId: resolvedKeyId,
    payloadSha256: sha256Hex(canonical),
    signatureBase64,
  };
}

export function verifyCanonicalSignature(payload, signatureBlock, publicKeyPem) {
  if (
    !signatureBlock ||
    String(signatureBlock.algorithm || '').toLowerCase() !== 'ed25519' ||
    !signatureBlock.signatureBase64
  ) {
    return { valid: false, reason: 'MISSING_OR_UNSUPPORTED_SIGNATURE' };
  }
  const canonical = canonicalJson(payload);
  const expectedHash = sha256Hex(canonical);
  if (signatureBlock.payloadSha256 && signatureBlock.payloadSha256 !== expectedHash) {
    return { valid: false, reason: 'PAYLOAD_DIGEST_MISMATCH' };
  }
  try {
    const ok = cryptoVerify(
      null,
      Buffer.from(canonical, 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(signatureBlock.signatureBase64, 'base64'),
    );
    return ok ? { valid: true, reason: null } : { valid: false, reason: 'INVALID_ED25519_SIGNATURE' };
  } catch (err) {
    return { valid: false, reason: `SIGNATURE_VERIFY_ERROR:${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * Issues an Ed25519-signed, time-bound, single-use approval grant.
 * Supports both ability-pack bindings (`packId`, `abilityId`, `actionType`, `targetDigest`)
 * and general capability bindings (`capabilityId`, `scope`, `actor`).
 */
export function issueApprovalGrant({
  packId = null,
  abilityId = null,
  capabilityId = '*',
  scope = 'approval_gated',
  actionType = 'execute',
  targetDigest = null,
  approverId = null,
  actor = 'authority-operator',
  ttlMs = 5 * 60 * 1000,
  nowMs = Date.now(),
  nonce = null,
  privateKeyPem,
  keyId = null,
}) {
  if (!privateKeyPem) {
    throw new Error('APPROVAL_SIGNING_KEY_REQUIRED: privateKeyPem is required to issue an Ed25519 approval grant.');
  }
  const priv = typeof privateKeyPem === 'string' ? createPrivateKey(privateKeyPem) : privateKeyPem;
  const issuerPublicKeyPem = createPublicKey(priv).export({ type: 'spki', format: 'pem' }).toString();
  const resolvedKeyId = keyId || keyFingerprint(issuerPublicKeyPem);

  const grant = {
    schema: APPROVAL_GRANT_SCHEMA,
    grantId: `grant-${randomBytes(8).toString('hex')}`,
    nonce: nonce || randomBytes(16).toString('hex'),
    packId: packId ?? capabilityId,
    abilityId: abilityId ?? capabilityId,
    capabilityId: String(capabilityId ?? packId ?? '*'),
    scope: String(scope || 'approval_gated'),
    actionType: String(actionType || 'execute'),
    targetDigest: targetDigest ?? null,
    approverId: approverId || actor,
    actor: String(actor || approverId || 'authority-operator'),
    keyId: resolvedKeyId,
    issuerPublicKeyPem,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + Number(ttlMs),
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + Number(ttlMs)).toISOString(),
  };

  const signature = signCanonicalPayload(grant, priv, resolvedKeyId);
  return {
    ...grant,
    grant,
    signature,
    signatureBase64: signature.signatureBase64,
  };
}

export class DurableSecurityLedger {
  /**
   * @param {{ ledgerDir?: string | null, ledgerFileName?: string, throwOnCorruptInit?: boolean }} [opts]
   */
  constructor({ ledgerDir = null, ledgerFileName = 'authority-ledger.jsonl', throwOnCorruptInit = true } = {}) {
    this.ledgerDir = ledgerDir ? resolve(ledgerDir) : null;
    this.ledgerPath = this.ledgerDir ? join(this.ledgerDir, ledgerFileName) : null;
    this.entries = [];
    this.seq = 0;
    this.lastHash = GENESIS_HASH;
    this.consumedNonces = new Set();
    this.revokedKeys = new Map();
    this.revokedCapabilities = new Map();
    this.revokedPacks = new Map();
    this.revokedAbilities = new Map();
    this.corrupted = false;
    this.corruptionReason = null;

    if (this.ledgerPath && existsSync(this.ledgerPath)) {
      const check = this._loadAndVerifyFromDisk();
      if (!check.ok) {
        this.corrupted = true;
        this.corruptionReason = check.reason;
        if (throwOnCorruptInit) {
          throw new Error(`SECURITY_LEDGER_CORRUPTED: ${check.reason}`);
        }
      }
    }
  }

  _applyEntry(entry) {
    if (entry.kind === 'approval_nonce_consumed' && entry.nonce) {
      this.consumedNonces.add(entry.nonce);
    } else if (entry.kind === 'revoke') {
      const record = {
        targetType: entry.targetType,
        targetId: entry.targetId,
        reason: entry.reason || 'revoked_by_authority',
        revokedAt: entry.timestamp,
        seq: entry.seq,
      };
      if (entry.targetType === 'key') {
        this.revokedKeys.set(entry.targetId, record);
      } else if (entry.targetType === 'pack') {
        this.revokedPacks.set(entry.targetId, record);
      } else if (entry.targetType === 'ability') {
        this.revokedAbilities.set(entry.targetId, record);
      } else if (entry.targetType === 'capability') {
        this.revokedCapabilities.set(entry.targetId, record);
      } else {
        this.revokedKeys.set(entry.targetId, record);
        this.revokedCapabilities.set(entry.targetId, record);
      }
    }
  }

  _verifyDiskLines() {
    if (!this.ledgerPath || !existsSync(this.ledgerPath)) {
      return {
        ok: true,
        valid: true,
        code: 'LEDGER_INTEGRITY_VERIFIED',
        entries: [],
        entriesCount: 0,
        lastHash: GENESIS_HASH,
        ledgerPath: this.ledgerPath,
      };
    }

    const raw = readFileSync(this.ledgerPath, 'utf8');
    if (!raw.trim()) {
      if (this.entries.length > 0) {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Ledger truncated on disk (${this.ledgerPath}); expected ${this.entries.length} entries, found 0.`,
          corruptedLine: 1,
          entriesCount: 0,
          lastHash: GENESIS_HASH,
        };
      }
      return {
        ok: true,
        valid: true,
        code: 'LEDGER_INTEGRITY_VERIFIED',
        entries: [],
        entriesCount: 0,
        lastHash: GENESIS_HASH,
        ledgerPath: this.ledgerPath,
      };
    }

    const lines = raw.split('\n');
    // Allow a single trailing newline at EOF, reject embedded blank lines
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    const parsedEntries = [];
    let expectedPrev = GENESIS_HASH;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim()) {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Unexpected empty line at line ${i + 1} of ${this.ledgerPath}`,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
        };
      }
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Invalid JSON at line ${i + 1} of ${this.ledgerPath}`,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
        };
      }

      if (!parsed || typeof parsed !== 'object' || typeof parsed.entryHash !== 'string') {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Missing entryHash at line ${i + 1} of ${this.ledgerPath}`,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
        };
      }

      const { entryHash, ...core } = parsed;
      if (core.seq !== i + 1) {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Non-monotonic seq at line ${i + 1}: expected ${i + 1}, got ${core.seq}`,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
        };
      }
      if (core.prevHash !== expectedPrev) {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Broken hash chain at line ${i + 1} of ${this.ledgerPath}`,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
        };
      }
      const recomputed = sha256Hex(core);
      if (entryHash !== recomputed) {
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: `Tampered entryHash at line ${i + 1} of ${this.ledgerPath}`,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
        };
      }

      parsedEntries.push(parsed);
      expectedPrev = entryHash;
    }

    if (parsedEntries.length < this.entries.length) {
      return {
        ok: false,
        valid: false,
        code: 'SECURITY_LEDGER_CORRUPTED',
        reason: `Ledger truncation detected on disk: expected >=${this.entries.length} entries, found ${parsedEntries.length}.`,
        corruptedLine: parsedEntries.length + 1,
        entriesCount: parsedEntries.length,
        lastHash: expectedPrev,
      };
    }

    return {
      ok: true,
      valid: true,
      code: 'LEDGER_INTEGRITY_VERIFIED',
      entries: parsedEntries,
      entriesCount: parsedEntries.length,
      lastHash: expectedPrev,
      ledgerPath: this.ledgerPath,
    };
  }

  _loadAndVerifyFromDisk() {
    const check = this._verifyDiskLines();
    if (!check.ok) {
      return check;
    }
    this.entries = check.entries;
    this.seq = check.entries.length;
    this.lastHash = check.lastHash;
    for (const entry of check.entries) {
      this._applyEntry(entry);
    }
    return check;
  }

  verifyIntegrity() {
    if (this.corrupted) {
      return {
        ok: false,
        valid: false,
        code: 'SECURITY_LEDGER_CORRUPTED',
        reason: this.corruptionReason || 'Ledger previously failed integrity check.',
        entriesCount: this.entries.length,
        lastHash: this.lastHash,
        ledgerPath: this.ledgerPath,
      };
    }

    if (this.ledgerPath) {
      const diskCheck = this._verifyDiskLines();
      if (!diskCheck.ok) {
        this.corrupted = true;
        this.corruptionReason = diskCheck.reason;
        return {
          ok: false,
          valid: false,
          code: diskCheck.code,
          reason: diskCheck.reason,
          corruptedLine: diskCheck.corruptedLine,
          entriesCount: diskCheck.entriesCount,
          lastHash: diskCheck.lastHash,
          ledgerPath: this.ledgerPath,
        };
      }
      if (this.entries.length > 0) {
        const idx = this.entries.length - 1;
        if (diskCheck.entries[idx]?.entryHash !== this.entries[idx].entryHash) {
          this.corrupted = true;
          this.corruptionReason = `Ledger history diverged on disk at seq ${idx + 1}`;
          return {
            ok: false,
            valid: false,
            code: 'SECURITY_LEDGER_CORRUPTED',
            reason: this.corruptionReason,
            corruptedLine: idx + 1,
            entriesCount: diskCheck.entriesCount,
            lastHash: diskCheck.lastHash,
            ledgerPath: this.ledgerPath,
          };
        }
      }
      if (diskCheck.entriesCount > this.entries.length) {
        for (let i = this.entries.length; i < diskCheck.entries.length; i += 1) {
          const tailEntry = diskCheck.entries[i];
          this.entries.push(tailEntry);
          this._applyEntry(tailEntry);
        }
        this.seq = diskCheck.entries.length;
        this.lastHash = diskCheck.lastHash;
      }
      return {
        ok: true,
        valid: true,
        code: 'LEDGER_INTEGRITY_VERIFIED',
        entriesCount: diskCheck.entriesCount,
        lastHash: diskCheck.lastHash,
        ledgerPath: this.ledgerPath,
      };
    }

    // In-memory chain verification: entries appended via _appendEntry are Object.freeze'd;
    // verify any entries beyond _verifiedInMemCount (or all if explicit full check).
    let startIdx = 0;
    let expectedPrev = GENESIS_HASH;
    if (
      this._verifiedInMemCount > 0 &&
      this._verifiedInMemCount <= this.entries.length &&
      Object.isFrozen(this.entries[this._verifiedInMemCount - 1]) &&
      this.entries[this._verifiedInMemCount - 1].entryHash === this._verifiedInMemHash
    ) {
      startIdx = this._verifiedInMemCount;
      expectedPrev = this._verifiedInMemHash;
    }
    for (let i = startIdx; i < this.entries.length; i += 1) {
      const entry = this.entries[i];
      const { entryHash, ...core } = entry;
      if (core.seq !== i + 1 || core.prevHash !== expectedPrev || sha256Hex(core) !== entryHash) {
        this.corrupted = true;
        this.corruptionReason = `In-memory ledger hash chain broken at seq ${i + 1}`;
        return {
          ok: false,
          valid: false,
          code: 'SECURITY_LEDGER_CORRUPTED',
          reason: this.corruptionReason,
          corruptedLine: i + 1,
          entriesCount: i,
          lastHash: expectedPrev,
          ledgerPath: null,
        };
      }
      expectedPrev = entryHash;
    }
    this._verifiedInMemCount = this.entries.length;
    this._verifiedInMemHash = expectedPrev;

    return {
      ok: true,
      valid: true,
      code: 'LEDGER_INTEGRITY_VERIFIED',
      entriesCount: this.entries.length,
      lastHash: this.lastHash,
      ledgerPath: null,
    };
  }

  _appendEntry(kind, payload, { preVerified = false } = {}) {
    if (!preVerified) {
      const integrity = this.verifyIntegrity();
      if (!integrity.ok) {
        throw new Error(`SECURITY_LEDGER_CORRUPTED: ${integrity.reason}`);
      }
    }

    const core = {
      seq: this.seq + 1,
      prevHash: this.lastHash,
      timestamp: new Date().toISOString(),
      kind,
      ...payload,
    };
    const entryHash = sha256Hex(core);
    const full = Object.freeze({ ...core, entryHash });

    if (this.ledgerPath) {
      appendLineFsync(this.ledgerPath, `${JSON.stringify(full)}\n`);
    }

    this.seq = full.seq;
    this.lastHash = entryHash;
    this.entries.push(full);
    if (!this.ledgerPath) {
      this._verifiedInMemCount = this.entries.length;
      this._verifiedInMemHash = entryHash;
    }
    this._applyEntry(full);
    return full;
  }

  recordConsumedNonce({
    nonce,
    grantId,
    packId = null,
    abilityId = null,
    capabilityId = null,
    actionType = null,
    targetDigest = null,
    scope = null,
    approverId = null,
    keyId = null,
  }) {
    const integrity = this.verifyIntegrity();
    if (!integrity.ok) {
      throw new Error(`SECURITY_LEDGER_CORRUPTED: ${integrity.reason}`);
    }
    if (this.consumedNonces.has(nonce)) {
      throw new Error(`APPROVAL_REPLAY_DETECTED: Nonce "${nonce}" has already been consumed.`);
    }
    return this._appendEntry(
      'approval_nonce_consumed',
      {
        nonce,
        grantId,
        packId,
        abilityId,
        capabilityId,
        actionType,
        targetDigest,
        scope,
        approverId,
        keyId,
      },
      { preVerified: true },
    );
  }

  recordRevocation({ targetType = 'any', targetId, reason = 'revoked_by_authority' }) {
    if (!targetId || typeof targetId !== 'string') {
      throw new Error('INVALID_REVOCATION_TARGET: targetId must be a non-empty string.');
    }
    return this._appendEntry('revoke', {
      targetType: String(targetType || 'any'),
      targetId: String(targetId),
      reason,
    });
  }

  checkRevocation(queryOrId) {
    if (this.ledgerPath) {
      const integrity = this.verifyIntegrity();
      if (!integrity.ok) {
        return {
          ok: false,
          revoked: true,
          code: 'SECURITY_LEDGER_CORRUPTED',
          matches: [{ kind: 'ledger_corrupted', reason: integrity.reason }],
        };
      }
    }

    const matches = [];
    if (typeof queryOrId === 'string') {
      const id = queryOrId;
      if (this.revokedKeys.has(id)) matches.push({ kind: 'key', ...this.revokedKeys.get(id) });
      if (this.revokedCapabilities.has(id)) matches.push({ kind: 'capability', ...this.revokedCapabilities.get(id) });
      if (this.revokedPacks.has(id)) matches.push({ kind: 'pack', ...this.revokedPacks.get(id) });
      if (this.revokedAbilities.has(id)) matches.push({ kind: 'ability', ...this.revokedAbilities.get(id) });
    } else if (queryOrId && typeof queryOrId === 'object') {
      const { keyId, capabilityId, packId, abilityId } = queryOrId;
      if (keyId && this.revokedKeys.has(keyId)) matches.push({ kind: 'key', ...this.revokedKeys.get(keyId) });
      if (capabilityId && this.revokedCapabilities.has(capabilityId)) {
        matches.push({ kind: 'capability', ...this.revokedCapabilities.get(capabilityId) });
      }
      if (packId && (this.revokedPacks.has(packId) || this.revokedCapabilities.has(packId))) {
        matches.push({ kind: 'pack', ...(this.revokedPacks.get(packId) || this.revokedCapabilities.get(packId)) });
      }
      if (abilityId && (this.revokedAbilities.has(abilityId) || this.revokedCapabilities.has(abilityId))) {
        matches.push({
          kind: 'ability',
          ...(this.revokedAbilities.get(abilityId) || this.revokedCapabilities.get(abilityId)),
        });
      }
    }

    if (matches.length > 0) {
      const hasKey = matches.some((m) => m.kind === 'key');
      return {
        ok: false,
        revoked: true,
        code: hasKey ? 'KEY_REVOKED' : 'CAPABILITY_REVOKED',
        matches,
      };
    }

    return { ok: true, revoked: false, code: 'ACTIVE', matches: [] };
  }

  isRevoked(queryOrId) {
    return this.checkRevocation(queryOrId).revoked;
  }
}

/**
 * Normalizes grant verification arguments across envelope-style (`{ grant, signature }`)
 * and flat SDK-style (`{ schema, ..., signatureBase64, issuerPublicKeyPem }`) grants.
 */
function extractGrantAndSignature(rawGrant) {
  if (!rawGrant || typeof rawGrant !== 'object') {
    return { grantPayload: null, signatureBlock: null };
  }
  if (rawGrant.grant && typeof rawGrant.grant === 'object' && rawGrant.signature) {
    return {
      grantPayload: rawGrant.grant,
      signatureBlock: rawGrant.signature,
    };
  }
  if (rawGrant.signatureBase64) {
    const { signatureBase64, signature: _sig, grant: _nested, ...payload } = rawGrant;
    let derivedKeyId = payload.keyId || null;
    if (!derivedKeyId && payload.issuerPublicKeyPem) {
      try {
        derivedKeyId = keyFingerprint(payload.issuerPublicKeyPem);
      } catch {
        derivedKeyId = null;
      }
    }
    return {
      grantPayload: payload,
      signatureBlock: {
        algorithm: 'ed25519',
        keyId: derivedKeyId,
        signatureBase64,
      },
    };
  }
  return { grantPayload: null, signatureBlock: null };
}

function isScopeSatisfied(grantScope, requiredScope) {
  if (!requiredScope) return true;
  if (!grantScope) return false;
  if (grantScope === requiredScope || grantScope === 'privileged') return true;
  const gr = PERMISSION_SCOPE_RANK[grantScope];
  const rr = PERMISSION_SCOPE_RANK[requiredScope];
  if (gr !== undefined && rr !== undefined) {
    return gr >= rr;
  }
  return false;
}

export function verifyAndConsumeGrantWithLedger({
  ledger,
  trustedKeys,
  grantOrOpts,
  maybeOpts = {},
}) {
  // Fail closed immediately if ledger on disk has been tampered with
  const integrity = ledger.verifyIntegrity();
  if (!integrity.ok) {
    return {
      ok: false,
      valid: false,
      code: 'SECURITY_LEDGER_CORRUPTED',
      reason: integrity.reason,
    };
  }

  let signedGrant = grantOrOpts;
  let opts = maybeOpts || {};
  if (grantOrOpts && typeof grantOrOpts === 'object' && 'signedGrant' in grantOrOpts) {
    signedGrant = grantOrOpts.signedGrant;
    opts = grantOrOpts;
  }

  const {
    expectedPackId = null,
    expectedAbilityId = null,
    expectedCapabilityId = opts.capabilityId ?? null,
    expectedActionType = null,
    expectedTargetDigest = null,
    requiredScope = null,
    consume = true,
    nowMs = Date.now(),
  } = opts;

  const { grantPayload, signatureBlock } = extractGrantAndSignature(signedGrant);
  if (!grantPayload || !signatureBlock || !grantPayload.nonce) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_MALFORMED_GRANT',
      reason: 'Missing approval grant payload, signature, or nonce.',
    };
  }

  // Resolve trusted public key strictly from trustedKeys registry
  let trustedPem = null;
  let resolvedKeyId = signatureBlock.keyId || grantPayload.keyId || null;

  if (resolvedKeyId && trustedKeys.byKeyId.has(resolvedKeyId)) {
    trustedPem = trustedKeys.byKeyId.get(resolvedKeyId);
  } else if (grantPayload.issuerPublicKeyPem) {
    try {
      const candidatePem = toCanonicalPublicPem(grantPayload.issuerPublicKeyPem);
      if (trustedKeys.pemSet.has(candidatePem)) {
        trustedPem = candidatePem;
        resolvedKeyId = resolvedKeyId || keyFingerprint(candidatePem);
      }
    } catch {
      trustedPem = null;
    }
  }

  if (!trustedPem) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_UNTRUSTED_KEY',
      reason: `Untrusted approver key: ${resolvedKeyId || 'unknown'}`,
    };
  }

  // Reject revoked key or revoked capability/pack/ability BEFORE signature acceptance
  const revCheck = ledger.checkRevocation({
    keyId: resolvedKeyId,
    capabilityId: grantPayload.capabilityId,
    packId: grantPayload.packId,
    abilityId: grantPayload.abilityId,
  });
  if (revCheck.revoked) {
    return {
      ok: false,
      valid: false,
      code: revCheck.code === 'KEY_REVOKED' ? 'APPROVAL_KEY_REVOKED' : 'CAPABILITY_REVOKED',
      reason: `Revoked authority target (${revCheck.matches.map((m) => `${m.kind}:${m.targetId}`).join(', ')})`,
    };
  }

  // Also check target capability revocation if expectedCapabilityId differs from '*'
  if (expectedCapabilityId && ledger.isRevoked({ capabilityId: expectedCapabilityId })) {
    return {
      ok: false,
      valid: false,
      code: 'CAPABILITY_REVOKED',
      reason: `Target capability "${expectedCapabilityId}" is revoked.`,
    };
  }

  const sigCheck = verifyCanonicalSignature(grantPayload, signatureBlock, trustedPem);
  if (!sigCheck.valid) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_INVALID_SIGNATURE',
      reason: sigCheck.reason,
    };
  }

  const expiresAtMs =
    typeof grantPayload.expiresAtMs === 'number'
      ? grantPayload.expiresAtMs
      : Date.parse(grantPayload.expiresAt);
  if (!Number.isFinite(expiresAtMs) || nowMs >= expiresAtMs) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_EXPIRED',
      reason: `Approval grant expired at ${grantPayload.expiresAt || expiresAtMs}`,
    };
  }

  if (ledger.consumedNonces.has(grantPayload.nonce)) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_REPLAY_DETECTED',
      reason: `Grant nonce "${grantPayload.nonce}" has already been consumed.`,
    };
  }

  if (expectedPackId && grantPayload.packId !== expectedPackId) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_SCOPE_MISMATCH',
      reason: `Grant packId "${grantPayload.packId}" does not match "${expectedPackId}".`,
    };
  }
  if (expectedAbilityId && grantPayload.abilityId !== expectedAbilityId) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_SCOPE_MISMATCH',
      reason: `Grant abilityId "${grantPayload.abilityId}" does not match "${expectedAbilityId}".`,
    };
  }
  if (
    expectedCapabilityId &&
    grantPayload.capabilityId !== '*' &&
    grantPayload.capabilityId !== expectedCapabilityId
  ) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_CAPABILITY_MISMATCH',
      reason: `Grant bound to "${grantPayload.capabilityId}", not "${expectedCapabilityId}".`,
    };
  }
  if (expectedActionType && grantPayload.actionType !== expectedActionType) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_ACTION_MISMATCH',
      reason: `Expected action "${expectedActionType}", got "${grantPayload.actionType}".`,
    };
  }
  if (expectedTargetDigest && grantPayload.targetDigest !== expectedTargetDigest) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_TARGET_MISMATCH',
      reason: 'Grant targetDigest does not match target proposal.',
    };
  }
  if (!isScopeSatisfied(grantPayload.scope, requiredScope)) {
    return {
      ok: false,
      valid: false,
      code: 'APPROVAL_SCOPE_MISMATCH',
      reason: `Grant scope "${grantPayload.scope}" does not satisfy "${requiredScope}".`,
    };
  }

  let ledgerEntry = null;
  if (consume) {
    try {
      ledgerEntry = ledger.recordConsumedNonce({
        nonce: grantPayload.nonce,
        grantId: grantPayload.grantId,
        packId: grantPayload.packId,
        abilityId: grantPayload.abilityId,
        capabilityId: grantPayload.capabilityId,
        actionType: grantPayload.actionType,
        targetDigest: grantPayload.targetDigest,
        scope: grantPayload.scope,
        approverId: grantPayload.approverId,
        keyId: resolvedKeyId,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        valid: false,
        code: msg.startsWith('APPROVAL_REPLAY_DETECTED') ? 'APPROVAL_REPLAY_DETECTED' : 'SECURITY_LEDGER_CORRUPTED',
        reason: msg,
      };
    }
  }

  return {
    ok: true,
    valid: true,
    code: 'APPROVAL_VERIFIED',
    reason: null,
    grantId: grantPayload.grantId,
    nonce: grantPayload.nonce,
    keyId: resolvedKeyId,
    entryHash: ledgerEntry?.entryHash || null,
    seq: ledgerEntry?.seq || null,
  };
}
