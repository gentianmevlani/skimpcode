/**
 * Cryptographic, canonical JSON, and Ed25519 receipt primitives for `@islx/state-runtime`.
 * Uses Node.js built-in `node:crypto` exclusively (zero external dependencies).
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  verify,
} from 'node:crypto';

export const GENESIS_HASH = '0'.repeat(64);
export const STATE_EVENT_RECEIPT_SCHEMA = 'islx.state-event-receipt/v1';

/**
 * Deterministic canonical JSON serialization matching JSON.stringify value semantics
 * (sorted object keys, omitting undefined object properties, preserving array order).
 */
export function canonicalJson(value) {
  if (value !== null && typeof value === 'object' && typeof value.toJSON === 'function') {
    return canonicalJson(value.toJSON());
  }
  if (value === null || typeof value !== 'object') {
    return value === undefined ? 'null' : JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : canonicalJson(item))).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined && typeof value[k] !== 'function' && typeof value[k] !== 'symbol')
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * Compute lowercase hex SHA-256 over a string, Buffer, or canonical JSON value.
 */
export function sha256Hex(value) {
  const raw = typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value);
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Normalize and deep-clone JSON-serializable state so in-memory state is isolated
 * from caller mutations and bit-exact with disk JSONL persistence.
 */
export function cloneJsonValue(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'number' && !Number.isFinite(value)) return null;
    if (typeof value === 'bigint') return value.toString();
    return value;
  }
  if (typeof value.toJSON === 'function') {
    return cloneJsonValue(value.toJSON());
  }
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined || typeof item === 'function' || typeof item === 'symbol' ? null : cloneJsonValue(item)));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    const v = value[key];
    if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue;
    out[key] = cloneJsonValue(v);
  }
  return out;
}

/**
 * Deep structural equality over normalized JSON values.
 */
export function deepEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  const isArrA = Array.isArray(a);
  const isArrB = Array.isArray(b);
  if (isArrA !== isArrB) return false;
  if (isArrA) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a).filter((k) => a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
  }
  return true;
}

/**
 * Generate an Ed25519 signing keypair in PEM format.
 */
export function generateSigningKeyPair(keyId = `islx-state-${randomBytes(4).toString('hex')}`) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    keyId,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/**
 * Normalize various signingKeyPair shapes ({ publicKeyPem, privateKeyPem, keyId } or { publicKey, privateKey, keyId }).
 */
export function normalizeKeyPair(signingKeyPair) {
  if (!signingKeyPair) return null;
  const rawPub = signingKeyPair.publicKeyPem ?? signingKeyPair.publicKey ?? null;
  const rawPriv = signingKeyPair.privateKeyPem ?? signingKeyPair.privateKey ?? null;
  const keyId = signingKeyPair.keyId || 'islx-state-key';

  const publicKeyPem =
    rawPub === null
      ? null
      : typeof rawPub === 'string'
        ? rawPub
        : rawPub.export({ type: 'spki', format: 'pem' }).toString();

  const privateKeyPem =
    rawPriv === null
      ? null
      : typeof rawPriv === 'string'
        ? rawPriv
        : rawPriv.export({ type: 'pkcs8', format: 'pem' }).toString();

  if (!publicKeyPem && !privateKeyPem) return null;
  const derivedPub =
    publicKeyPem ||
    createPublicKey(createPrivateKey(privateKeyPem)).export({ type: 'spki', format: 'pem' }).toString();

  return {
    keyId,
    publicKeyPem: derivedPub,
    privateKeyPem,
  };
}

/**
 * Build the canonical receipt payload bound to a state event.
 */
export function buildEventReceiptPayload(event) {
  return {
    schema: STATE_EVENT_RECEIPT_SCHEMA,
    seq: event.seq,
    prevEventHash: event.prevEventHash,
    eventHash: event.eventHash,
    transitionType: event.transitionType,
    rootStateHash: event.rootStateHash,
    assuranceTier: event.assuranceTier,
  };
}

/**
 * Sign a state event with Ed25519.
 */
export function signEventReceipt(event, keyPair) {
  const normalized = normalizeKeyPair(keyPair);
  if (!normalized || !normalized.privateKeyPem) {
    throw new Error('SIGNING_KEY_MISSING: privateKeyPem is required to sign state receipts');
  }
  const payload = buildEventReceiptPayload(event);
  const canonical = canonicalJson(payload);
  const signatureBase64 = sign(
    null,
    Buffer.from(canonical, 'utf8'),
    createPrivateKey(normalized.privateKeyPem),
  ).toString('base64');

  return {
    schema: STATE_EVENT_RECEIPT_SCHEMA,
    algorithm: 'ed25519',
    keyId: normalized.keyId,
    payloadSha256: sha256Hex(canonical),
    signatureBase64,
  };
}

/**
 * Verify an Ed25519 event receipt signature offline.
 */
export function verifyReceiptSignature(event, publicKeyPem) {
  const signatureBlock = event?.receiptSignature;
  if (!signatureBlock || signatureBlock.algorithm !== 'ed25519' || !signatureBlock.signatureBase64) {
    return { valid: false, reason: 'MISSING_OR_UNSUPPORTED_SIGNATURE' };
  }
  if (!publicKeyPem) {
    return { valid: false, reason: 'PUBLIC_KEY_REQUIRED' };
  }
  const payload = buildEventReceiptPayload(event);
  const canonical = canonicalJson(payload);
  const expectedPayloadSha256 = sha256Hex(canonical);
  if (signatureBlock.payloadSha256 && signatureBlock.payloadSha256 !== expectedPayloadSha256) {
    return { valid: false, reason: 'RECEIPT_PAYLOAD_DIGEST_MISMATCH' };
  }
  try {
    const keyObj = typeof publicKeyPem === 'string' ? createPublicKey(publicKeyPem) : publicKeyPem;
    const ok = verify(
      null,
      Buffer.from(canonical, 'utf8'),
      keyObj,
      Buffer.from(signatureBlock.signatureBase64, 'base64'),
    );
    return ok ? { valid: true, reason: null } : { valid: false, reason: 'INVALID_ED25519_SIGNATURE' };
  } catch (err) {
    return { valid: false, reason: `SIGNATURE_VERIFY_ERROR:${err.message}` };
  }
}
