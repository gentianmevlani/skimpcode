/**
 * Deterministic Canonical JSON, SHA-256, and Ed25519 Primitives for ShipGate Zero-Custody Verification.
 * Zero external npm dependencies (Node.js `node:crypto` only).
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { computePublicKeyFingerprint, verifyAgainstTrustRoot } from '../../core/trust-root.mjs';

export { computePublicKeyFingerprint, verifyAgainstTrustRoot };

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item === undefined ? null : item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256Hex(bufOrStr) {
  const buf =
    Buffer.isBuffer(bufOrStr) || bufOrStr instanceof Uint8Array
      ? Buffer.from(bufOrStr)
      : Buffer.from(String(bufOrStr), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

export function generateEd25519KeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString('utf8');
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString('utf8');
  const fingerprint = computePublicKeyFingerprint(publicKeyPem);
  return { publicKeyPem, privateKeyPem, fingerprint };
}

export function derivePublicKeyPemFromPrivate(privateKeyPem) {
  const priv = createPrivateKey(privateKeyPem);
  const pub = createPublicKey(priv);
  return pub.export({ type: 'spki', format: 'pem' }).toString('utf8');
}

export function signDomainPayload(domainPrefix, payload, privateKeyPem, publicKeyPem = null) {
  const resolvedPubPem = publicKeyPem || derivePublicKeyPemFromPrivate(privateKeyPem);
  const payloadSha256 = sha256Hex(canonicalJson(payload));
  const message = Buffer.from(`${domainPrefix}${payloadSha256}`, 'utf8');
  const signature = cryptoSign(null, message, createPrivateKey(privateKeyPem));
  return {
    payloadSha256,
    publicKeyPem: resolvedPubPem,
    publicKeyFingerprint: computePublicKeyFingerprint(resolvedPubPem),
    signatureBase64: signature.toString('base64'),
  };
}

export function verifyDomainAttestation(domainPrefix, payload, attestation, trustRoot = null) {
  const reasons = [];
  if (!attestation || typeof attestation !== 'object') {
    return { valid: false, isPinned: false, fingerprint: null, reasons: ['MISSING_ATTESTATION'] };
  }
  const computedSha = sha256Hex(canonicalJson(payload));
  if (computedSha !== attestation.payloadSha256) {
    reasons.push(`PAYLOAD_DIGEST_MISMATCH: expected ${attestation.payloadSha256}, computed ${computedSha}`);
  }

  let fingerprint = null;
  try {
    fingerprint = computePublicKeyFingerprint(attestation.publicKeyPem);
    if (attestation.publicKeyFingerprint && attestation.publicKeyFingerprint !== fingerprint) {
      reasons.push('PUBLIC_KEY_FINGERPRINT_MISMATCH');
    }
    const message = Buffer.from(`${domainPrefix}${computedSha}`, 'utf8');
    const sigOk = cryptoVerify(
      null,
      message,
      createPublicKey(attestation.publicKeyPem),
      Buffer.from(String(attestation.signatureBase64 || ''), 'base64'),
    );
    if (!sigOk) {
      reasons.push('INVALID_ED25519_SIGNATURE');
    }
  } catch (err) {
    reasons.push(`CRYPTO_VERIFY_ERROR: ${err?.message || err}`);
  }

  let isPinned = false;
  if (trustRoot) {
    const trustedPublicKeys = Array.isArray(trustRoot.trustedPublicKeys)
      ? trustRoot.trustedPublicKeys
      : trustRoot.publicKeyPem
        ? [trustRoot.publicKeyPem]
        : [];
    const trustedFingerprints = Array.isArray(trustRoot.trustedFingerprints)
      ? trustRoot.trustedFingerprints
      : trustRoot.fingerprint
        ? [trustRoot.fingerprint]
        : [];
    const trCheck = verifyAgainstTrustRoot(attestation.publicKeyPem, {
      trustedPublicKeys,
      trustedFingerprints,
    });
    isPinned = trCheck.trusted;
    if (!isPinned) {
      reasons.push(`UNTRUSTED_OWNER_KEY: ${trCheck.reason || 'key not pinned in .shipgate/trust-root.json'}`);
    }
  }

  return {
    valid: reasons.length === 0,
    isPinned,
    fingerprint,
    reasons,
  };
}
