/**
 * Canonical Sorted JSON, SHA-256, and Domain-Separated Ed25519 Primitives (`src/crypto-canon.mjs`).
 * Zero external dependencies. Compatible with GuardeFi V2 and SkimpCode 2.1 canonicalization rules.
 */

import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';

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

export function sha256Hex(input) {
  const buf = Buffer.isBuffer(input)
    ? input
    : Buffer.from(typeof input === 'string' ? input : canonicalJson(input), 'utf8');
  return createHash('sha256').update(buf).digest('hex');
}

export function generateEd25519ActorKeys(role = 'operator') {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyId = `${role}-${sha256Hex(spkiDer).slice(0, 16)}`;
  return {
    keyId,
    role,
    publicKeyPem,
    privateKeyPem,
    spkiBase64: spkiDer.toString('base64'),
  };
}

export function signDomainDigest(domainPrefix, hexDigest, privateKeyPem, publicKeyPem) {
  const priv = createPrivateKey(privateKeyPem);
  const pub = createPublicKey(publicKeyPem);
  const spkiDer = pub.export({ type: 'spki', format: 'der' });
  const payload = Buffer.from(`${domainPrefix}${hexDigest}`, 'utf8');
  const sig = cryptoSign(null, payload, priv);
  return {
    algorithm: 'Ed25519',
    domain: domainPrefix.replace(/\0$/, ''),
    keyId: sha256Hex(spkiDer).slice(0, 16),
    publicKeySpkiBase64: spkiDer.toString('base64'),
    valueBase64: sig.toString('base64'),
  };
}

export function verifyDomainDigest(domainPrefix, hexDigest, signatureObj, trustedPublicKeyPem = null) {
  if (!signatureObj || signatureObj.algorithm !== 'Ed25519' || !signatureObj.valueBase64) {
    return { valid: false, reason: 'Missing or non-Ed25519 signature envelope.' };
  }
  try {
    const pub = trustedPublicKeyPem
      ? createPublicKey(trustedPublicKeyPem)
      : createPublicKey({
          key: Buffer.from(signatureObj.publicKeySpkiBase64, 'base64'),
          format: 'der',
          type: 'spki',
        });
    if (trustedPublicKeyPem) {
      const expectedSpki = pub.export({ type: 'spki', format: 'der' }).toString('base64');
      if (signatureObj.publicKeySpkiBase64 && signatureObj.publicKeySpkiBase64 !== expectedSpki) {
        return { valid: false, reason: 'Signature public key does not match pinned trusted key.' };
      }
    }
    const payload = Buffer.from(`${domainPrefix}${hexDigest}`, 'utf8');
    const ok = cryptoVerify(null, payload, pub, Buffer.from(signatureObj.valueBase64, 'base64'));
    return { valid: ok, reason: ok ? null : 'Ed25519 cryptographic verification failed.' };
  } catch (err) {
    return { valid: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
