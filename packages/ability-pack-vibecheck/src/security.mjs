/**
 * SkimpCode VibeCheck Pack Cryptographic Receipts, Contract Integrity, Approvals & Revocation.
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ABILITY_RECEIPT_SCHEMA, canonicalJson, sha256Hex } from './pack-schema.mjs';

export class AbilityContractError extends Error {
  constructor(code, message, detail = {}) {
    super(`[${code}] ${message}`);
    this.name = 'AbilityContractError';
    this.code = code;
    this.detail = detail;
  }
}

function readVerifiedHashLinkedLedger(ledgerPath) {
  if (!ledgerPath || !existsSync(ledgerPath)) {
    return { entries: [], lastHash: '0'.repeat(64) };
  }
  const raw = readFileSync(ledgerPath, 'utf8').trim();
  if (!raw) return { entries: [], lastHash: '0'.repeat(64) };

  const lines = raw.split('\n').filter(Boolean);
  const entries = [];
  let expectedPrev = '0'.repeat(64);

  for (let i = 0; i < lines.length; i += 1) {
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      throw new Error(`SECURITY_LEDGER_CORRUPTED: Invalid JSON at line ${i + 1} of ${ledgerPath}`);
    }
    const { recordHash, ...core } = parsed;
    if (core.prevHash !== expectedPrev) {
      throw new Error(`SECURITY_LEDGER_CORRUPTED: Broken hash chain at line ${i + 1} of ${ledgerPath}`);
    }
    const recomputed = sha256Hex(core);
    if (recordHash !== recomputed) {
      throw new Error(`SECURITY_LEDGER_CORRUPTED: Tampered record hash at line ${i + 1} of ${ledgerPath}`);
    }
    entries.push(parsed);
    expectedPrev = recordHash;
  }

  return { entries, lastHash: expectedPrev };
}

function appendHashLinkedLedgerEntry(ledgerPath, lastHash, seq, payload) {
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const core = {
    seq,
    prevHash: lastHash,
    timestamp: new Date().toISOString(),
    ...payload,
  };
  const recordHash = sha256Hex(core);
  const full = { ...core, recordHash };
  appendFileSync(ledgerPath, `${JSON.stringify(full)}\n`, { encoding: 'utf8', mode: 0o600 });
  return full;
}

/**
 * Generates an Ed25519 key pair in SPKI/PKCS8 PEM format.
 */
export function generateEd25519KeyPair(keyId = `islx-vc-${randomBytes(4).toString('hex')}`) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    keyId,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/**
 * Normalizes a caller-supplied or newly generated Ed25519 signer object.
 */
export function normalizeReceiptSigner(signer = null) {
  if (signer?.privateKeyPem && signer?.publicKeyPem) {
    return {
      keyId: signer.keyId || `islx-vc-${sha256Hex(signer.publicKeyPem).slice(0, 12)}`,
      publicKeyPem: signer.publicKeyPem,
      privateKeyPem: signer.privateKeyPem,
    };
  }
  if (signer?.privateKey && signer?.publicKey) {
    const publicKeyPem =
      typeof signer.publicKey === 'string'
        ? signer.publicKey
        : signer.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const privateKeyPem =
      typeof signer.privateKey === 'string'
        ? signer.privateKey
        : signer.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    return {
      keyId: signer.keyId || `islx-vc-${sha256Hex(publicKeyPem).slice(0, 12)}`,
      publicKeyPem,
      privateKeyPem,
    };
  }
  return generateEd25519KeyPair();
}

export function signCanonicalPayload(payload, privateKeyPem, keyId, publicKeyPem = null) {
  const canonical = canonicalJson(payload);
  const sig = sign(null, Buffer.from(canonical, 'utf8'), createPrivateKey(privateKeyPem)).toString('base64');
  return {
    algorithm: 'ed25519',
    keyId,
    ...(publicKeyPem ? { publicKeyPem } : {}),
    payloadSha256: sha256Hex(canonical),
    signatureBase64: sig,
  };
}

export function verifyCanonicalSignature(payload, signatureBlock, publicKeyPem) {
  if (!signatureBlock || signatureBlock.algorithm !== 'ed25519' || !signatureBlock.signatureBase64) {
    return { valid: false, reason: 'MISSING_OR_UNSUPPORTED_SIGNATURE' };
  }
  const canonical = canonicalJson(payload);
  const expectedHash = sha256Hex(canonical);
  if (signatureBlock.payloadSha256 && signatureBlock.payloadSha256 !== expectedHash) {
    return { valid: false, reason: 'PAYLOAD_DIGEST_MISMATCH' };
  }
  const pem = publicKeyPem || signatureBlock.publicKeyPem;
  if (!pem) {
    return { valid: false, reason: 'MISSING_PUBLIC_KEY' };
  }
  try {
    const ok = verify(
      null,
      Buffer.from(canonical, 'utf8'),
      createPublicKey(pem),
      Buffer.from(signatureBlock.signatureBase64, 'base64'),
    );
    return ok ? { valid: true, reason: null } : { valid: false, reason: 'INVALID_ED25519_SIGNATURE' };
  } catch (err) {
    return { valid: false, reason: `SIGNATURE_VERIFY_ERROR:${err.message}` };
  }
}

/**
 * Verifies an `islx.ability-receipt/v1` offline (SHA-256 core hash + Ed25519 signature).
 */
export function verifyAbilityReceipt(receipt, { expectedPublicKeyPem = null } = {}) {
  if (!receipt || typeof receipt !== 'object') {
    return { valid: false, code: 'INVALID_RECEIPT_OBJECT', reason: 'Receipt must be an object.' };
  }
  if (receipt.schema !== ABILITY_RECEIPT_SCHEMA) {
    return { valid: false, code: 'UNSUPPORTED_RECEIPT_SCHEMA', reason: `Expected ${ABILITY_RECEIPT_SCHEMA}` };
  }
  const { receiptHash, authenticationStatus: _auth, signature, ...core } = receipt;
  const computedHash = sha256Hex(core);
  if (receiptHash !== computedHash) {
    return { valid: false, code: 'RECEIPT_HASH_MISMATCH', reason: 'Receipt core SHA-256 mismatch.' };
  }
  if (!signature) {
    return { valid: false, code: 'UNSIGNED_RECEIPT', reason: 'Receipt lacks an Ed25519 signature.' };
  }
  const pubPem = expectedPublicKeyPem || signature.publicKeyPem || null;
  if (expectedPublicKeyPem && signature.publicKeyPem && expectedPublicKeyPem !== signature.publicKeyPem) {
    return { valid: false, code: 'UNTRUSTED_PUBLIC_KEY', reason: 'Receipt public key does not match expected key.' };
  }
  const sigRes = verifyCanonicalSignature({ ...core, receiptHash }, signature, pubPem);
  if (!sigRes.valid) {
    return { valid: false, code: sigRes.reason, reason: `Signature verification failed: ${sigRes.reason}` };
  }
  return {
    valid: true,
    code: 'VERIFIED_ED25519_ABILITY_RECEIPT',
    reason: null,
    receiptHash: computedHash,
    keyId: signature.keyId,
  };
}

export function signPackManifest({ manifest, contractDigest, fileDigests = {}, publisherId, privateKeyPem, keyId }) {
  const envelope = {
    schema: 'islx.ability-pack-signature/v1',
    publisherId,
    packId: manifest.packId,
    packVersion: manifest.version,
    manifestDigest: sha256Hex(manifest),
    contractDigest,
    fileDigests,
    signedAt: new Date().toISOString(),
  };
  return {
    envelope,
    signature: signCanonicalPayload(envelope, privateKeyPem, keyId),
  };
}

export function verifyPackManifestSignature({ manifest, contractDigest, fileDigests = {}, signedEnvelope, trustedPublicKeysByKeyId }) {
  if (!signedEnvelope?.envelope || !signedEnvelope?.signature) {
    return { valid: false, reason: 'UNSIGNED_MANIFEST' };
  }
  const { envelope, signature } = signedEnvelope;
  const pubKey = trustedPublicKeysByKeyId?.[signature.keyId];
  if (!pubKey) {
    return { valid: false, reason: `UNTRUSTED_PUBLISHER_KEY:${signature.keyId || 'none'}` };
  }
  if (envelope.manifestDigest !== sha256Hex(manifest)) {
    return { valid: false, reason: 'MANIFEST_TAMPERED' };
  }
  if (envelope.contractDigest !== contractDigest) {
    return { valid: false, reason: 'CONTRACT_TAMPERED' };
  }
  for (const [relPath, expectedDigest] of Object.entries(envelope.fileDigests || {})) {
    if (fileDigests[relPath] !== expectedDigest) {
      return { valid: false, reason: `DEPENDENCY_OR_FILE_TAMPERED:${relPath}` };
    }
  }
  return verifyCanonicalSignature(envelope, signature, pubKey);
}

export function issueApprovalGrant({
  packId,
  abilityId,
  actionType,
  targetDigest,
  approverId,
  ttlMs = 5 * 60 * 1000,
  nowMs = Date.now(),
  privateKeyPem,
  keyId,
}) {
  const grant = {
    schema: 'islx.approval-grant/v1',
    grantId: `grant-${randomBytes(8).toString('hex')}`,
    nonce: randomBytes(16).toString('hex'),
    packId,
    abilityId,
    actionType,
    targetDigest,
    approverId,
    issuedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + ttlMs).toISOString(),
  };
  return {
    grant,
    signature: signCanonicalPayload(grant, privateKeyPem, keyId),
  };
}

export class ApprovalGrantVerifier {
  constructor({ trustedApproverKeysByKeyId = {}, ledgerPath = null } = {}) {
    this.trustedKeys = { ...trustedApproverKeysByKeyId };
    this.ledgerPath = ledgerPath;
    this.consumedNonces = new Set();
    this.seq = 0;
    this.lastHash = '0'.repeat(64);

    if (this.ledgerPath) {
      const loaded = readVerifiedHashLinkedLedger(this.ledgerPath);
      this.seq = loaded.entries.length;
      this.lastHash = loaded.lastHash;
      for (const entry of loaded.entries) {
        if (entry.nonce) this.consumedNonces.add(entry.nonce);
      }
    }
  }

  verifyAndConsume({ signedGrant, expectedPackId, expectedAbilityId, expectedActionType, expectedTargetDigest, nowMs = Date.now() }) {
    if (!signedGrant?.grant || !signedGrant?.signature) {
      return { ok: false, code: 'APPROVAL_REQUIRED', reason: 'No signed approval grant supplied.' };
    }
    const { grant, signature } = signedGrant;
    const pubKey = this.trustedKeys[signature.keyId];
    if (!pubKey) {
      return { ok: false, code: 'APPROVAL_UNTRUSTED_KEY', reason: `Untrusted approver key: ${signature.keyId}` };
    }
    const sigCheck = verifyCanonicalSignature(grant, signature, pubKey);
    if (!sigCheck.valid) {
      return { ok: false, code: 'APPROVAL_INVALID_SIGNATURE', reason: sigCheck.reason };
    }
    if (Date.parse(grant.expiresAt) <= nowMs) {
      return { ok: false, code: 'APPROVAL_EXPIRED', reason: `Grant expired at ${grant.expiresAt}` };
    }
    if (this.consumedNonces.has(grant.nonce)) {
      return { ok: false, code: 'APPROVAL_REPLAY_DETECTED', reason: `Nonce ${grant.nonce} already consumed.` };
    }
    if (grant.packId !== expectedPackId || grant.abilityId !== expectedAbilityId) {
      return { ok: false, code: 'APPROVAL_SCOPE_MISMATCH', reason: 'Grant pack/ability does not match target.' };
    }
    if (expectedActionType && grant.actionType !== expectedActionType) {
      return { ok: false, code: 'APPROVAL_ACTION_MISMATCH', reason: `Expected action ${expectedActionType}, got ${grant.actionType}` };
    }
    if (expectedTargetDigest && grant.targetDigest !== expectedTargetDigest) {
      return { ok: false, code: 'APPROVAL_TARGET_MISMATCH', reason: 'Grant targetDigest does not match current target.' };
    }

    this.consumedNonces.add(grant.nonce);
    if (this.ledgerPath) {
      this.seq += 1;
      const rec = appendHashLinkedLedgerEntry(this.ledgerPath, this.lastHash, this.seq, {
        kind: 'approval_nonce_consumed',
        nonce: grant.nonce,
        grantId: grant.grantId,
        packId: grant.packId,
        abilityId: grant.abilityId,
        actionType: grant.actionType,
        targetDigest: grant.targetDigest,
        approverId: grant.approverId,
      });
      this.lastHash = rec.recordHash;
    }
    return { ok: true, code: 'APPROVAL_VERIFIED', grantId: grant.grantId, nonce: grant.nonce };
  }
}

export class RevocationRegistry {
  constructor({ ledgerPath = null } = {}) {
    this.ledgerPath = ledgerPath;
    this.revokedPacks = new Map();
    this.revokedAbilities = new Map();
    this.revokedKeys = new Map();
    this.staleCapabilities = new Map();
    this.seq = 0;
    this.lastHash = '0'.repeat(64);

    if (this.ledgerPath) {
      const loaded = readVerifiedHashLinkedLedger(this.ledgerPath);
      this.seq = loaded.entries.length;
      this.lastHash = loaded.lastHash;
      for (const e of loaded.entries) {
        if (e.op === 'revokePack') this.revokedPacks.set(e.target, { reason: e.reason, revokedAt: e.timestamp });
        else if (e.op === 'revokeAbility') this.revokedAbilities.set(e.target, { reason: e.reason, revokedAt: e.timestamp });
        else if (e.op === 'revokeKey') this.revokedKeys.set(e.target, { reason: e.reason, revokedAt: e.timestamp });
        else if (e.op === 'markStale') this.staleCapabilities.set(e.target, { reason: e.reason, markedAt: e.timestamp });
        else if (e.op === 'clearStale') this.staleCapabilities.delete(e.target);
      }
    }
  }

  _persist(op, target, reason = null) {
    if (!this.ledgerPath) return;
    this.seq += 1;
    const rec = appendHashLinkedLedgerEntry(this.ledgerPath, this.lastHash, this.seq, { op, target, reason });
    this.lastHash = rec.recordHash;
  }

  revokePack(packId, reason = 'revoked_by_operator') {
    this.revokedPacks.set(packId, { reason, revokedAt: new Date().toISOString() });
    this._persist('revokePack', packId, reason);
  }

  revokeAbility(abilityId, reason = 'revoked_by_operator') {
    this.revokedAbilities.set(abilityId, { reason, revokedAt: new Date().toISOString() });
    this._persist('revokeAbility', abilityId, reason);
  }

  revokeKey(keyId, reason = 'key_compromised') {
    this.revokedKeys.set(keyId, { reason, revokedAt: new Date().toISOString() });
    this._persist('revokeKey', keyId, reason);
  }

  markStale(abilityId, reason = 'contract_or_dependency_drift') {
    this.staleCapabilities.set(abilityId, { reason, markedAt: new Date().toISOString() });
    this._persist('markStale', abilityId, reason);
  }

  clearStale(abilityId) {
    this.staleCapabilities.delete(abilityId);
    this._persist('clearStale', abilityId, null);
  }

  check({ packId, abilityId, keyId = null }) {
    if (this.revokedPacks.has(packId)) {
      return { ok: false, code: 'CAPABILITY_REVOKED', detail: this.revokedPacks.get(packId) };
    }
    if (this.revokedAbilities.has(abilityId)) {
      return { ok: false, code: 'CAPABILITY_REVOKED', detail: this.revokedAbilities.get(abilityId) };
    }
    if (keyId && this.revokedKeys.has(keyId)) {
      return { ok: false, code: 'SIGNING_KEY_REVOKED', detail: this.revokedKeys.get(keyId) };
    }
    if (this.staleCapabilities.has(abilityId)) {
      return { ok: false, code: 'CAPABILITY_STALE', detail: this.staleCapabilities.get(abilityId) };
    }
    return { ok: true, code: 'ACTIVE' };
  }
}
