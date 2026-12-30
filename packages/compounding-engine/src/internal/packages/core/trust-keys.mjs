// @ts-check
import { createHash, createPublicKey } from 'node:crypto';

// Apart from trust-root.mjs, which imports decisions.mjs: decisions.mjs needs these two, and a circular import
// behind the kernel's top-level await never finishes loading in the bundled app.

/**
 * Compute the deterministic SHA-256 fingerprint over DER SubjectPublicKeyInfo (SPKI) bytes.
 * This establishes an immutable cryptographic trust anchor independent of PEM whitespace or headers.
 *
 * @param {string | Buffer | import('node:crypto').KeyObject} pemOrKey
 * @returns {string} 64-character lowercase hex string
 */
export function computePublicKeyFingerprint(pemOrKey) {
  if (!pemOrKey) {
    throw new TypeError('computePublicKeyFingerprint requires a public key (PEM string, Buffer, or KeyObject)');
  }
  try {
    const keyObj =
      typeof pemOrKey === 'string' || Buffer.isBuffer(pemOrKey)
        ? createPublicKey(pemOrKey)
        : pemOrKey;
    const der = keyObj.export({ type: 'spki', format: 'der' });
    return createHash('sha256').update(der).digest('hex');
  } catch (err) {
    const e = /** @type {any} */ (err);
    throw new Error(`Failed to compute public key fingerprint: ${e?.message || e}`);
  }
}

/**
 * Verify an Ed25519 public key against an authored trust root anchor set.
 * Matches by exact DER SPKI fingerprint or by public key PEM equivalence.
 *
 * @param {string | Buffer | import('node:crypto').KeyObject} publicKeyPem
 * @param {{ trustedPublicKeys?: Array<string | Buffer | import('node:crypto').KeyObject>, trustedFingerprints?: string[] }} [options]
 * @returns {{ trusted: boolean, fingerprint: string | null, matchedBy: 'publicKey' | 'fingerprint' | null, reason: string | null }}
 */
export function verifyAgainstTrustRoot(
  publicKeyPem,
  { trustedPublicKeys = [], trustedFingerprints = [] } = {},
) {
  if (!publicKeyPem) {
    return {
      trusted: false,
      fingerprint: null,
      matchedBy: null,
      reason: 'Missing public key for trust-root verification',
    };
  }

  let fingerprint;
  let normPem;
  try {
    const keyObj =
      typeof publicKeyPem === 'string' || Buffer.isBuffer(publicKeyPem)
        ? createPublicKey(publicKeyPem)
        : publicKeyPem;
    const der = keyObj.export({ type: 'spki', format: 'der' });
    fingerprint = createHash('sha256').update(der).digest('hex');
    normPem = keyObj.export({ type: 'spki', format: 'pem' }).toString('utf8').trim();
  } catch (err) {
    const e = /** @type {any} */ (err);
    return {
      trusted: false,
      fingerprint: null,
      matchedBy: null,
      reason: `Invalid public key format: ${e?.message || e}`,
    };
  }

  // 1. Check explicit trusted fingerprints (lowercase hex)
  if (Array.isArray(trustedFingerprints) && trustedFingerprints.length > 0) {
    const targetFp = fingerprint.toLowerCase();
    for (const fp of trustedFingerprints) {
      if (typeof fp === 'string' && fp.trim().toLowerCase() === targetFp) {
        return {
          trusted: true,
          fingerprint,
          matchedBy: 'fingerprint',
          reason: null,
        };
      }
    }
  }

  // 2. Check explicit trusted public keys
  if (Array.isArray(trustedPublicKeys) && trustedPublicKeys.length > 0) {
    for (const trustedKey of trustedPublicKeys) {
      if (!trustedKey) continue;
      try {
        const tKeyObj =
          typeof trustedKey === 'string' || Buffer.isBuffer(trustedKey)
            ? createPublicKey(trustedKey)
            : trustedKey;
        const tDer = tKeyObj.export({ type: 'spki', format: 'der' });
        const tFp = createHash('sha256').update(tDer).digest('hex');
        if (tFp === fingerprint) {
          return {
            trusted: true,
            fingerprint,
            matchedBy: 'publicKey',
            reason: null,
          };
        }
      } catch {
        if (typeof trustedKey === 'string' && trustedKey.trim() === normPem) {
          return {
            trusted: true,
            fingerprint,
            matchedBy: 'publicKey',
            reason: null,
          };
        }
      }
    }
  }

  return {
    trusted: false,
    fingerprint,
    matchedBy: null,
    reason: `Public key fingerprint "${fingerprint}" is not recognized by trust root`,
  };
}
