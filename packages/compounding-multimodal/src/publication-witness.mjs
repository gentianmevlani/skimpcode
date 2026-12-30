import { createPublicKey } from 'node:crypto';
import { sha256Hex, signDomainDigest, verifyDomainDigest } from '../../../islx-agent-runtime/src/crypto-canon.mjs';

const domain = 'IslxVisualQaAggregatePublication.v1\0';
const descriptorFields = ['targetTier', 'checkedTargets', 'passedTargets'];
const denied = () => ({ ok: false, code: 'PUBLICATION_WITNESS_REFUSED' });

function hasExactFields(record, fields) {
  if (!record || ![Object.prototype, null].includes(Object.getPrototypeOf(record))) return false;
  return Reflect.ownKeys(record).length === fields.length && fields.every(key => {
    const property = Object.getOwnPropertyDescriptor(record, key);
    return property?.enumerable && Object.hasOwn(property, 'value');
  });
}

function copyDescriptor(record) {
  if (!hasExactFields(record, descriptorFields)) return null;
  const { targetTier, checkedTargets, passedTargets } = record;
  if (!['ORG_PRIVATE', 'PUBLIC_COMMONS'].includes(targetTier)
      || !Number.isSafeInteger(checkedTargets) || checkedTargets < 1
      || !Number.isSafeInteger(passedTargets) || passedTargets < 0 || passedTargets > checkedTargets) return null;
  return Object.freeze({ targetTier, checkedTargets, passedTargets });
}

function fingerprint(pem) {
  const key = createPublicKey(pem);
  if (key.asymmetricKeyType !== 'ed25519') throw new TypeError('Expected Ed25519 key.');
  return sha256Hex(key.export({ type: 'spki', format: 'der' }));
}

/** Approve only the supplied visual QA counts at the chosen visibility. */
export function signPublicationWitness(record, { capturePublicKeyPem, approverKeys } = {}) {
  try {
    const descriptor = copyDescriptor(record);
    const captureKey = fingerprint(capturePublicKeyPem);
    if (!descriptor || captureKey === fingerprint(approverKeys.publicKeyPem)) return denied();
    const digest = sha256Hex({ captureKey, descriptor });
    const signature = signDomainDigest(domain, digest, approverKeys.privateKeyPem, approverKeys.publicKeyPem);
    if (!verifyDomainDigest(domain, digest, signature, approverKeys.publicKeyPem).valid) return denied();
    return { ok: true, witness: Object.freeze({ descriptor, signature: signature.valueBase64 }) };
  } catch {
    return denied();
  }
}

/** Resolve both pinned keys and expected visibility from trusted host configuration. */
export function verifyPublicationWitness(witness, { capturePublicKeyPem, trustedApproverPublicKeyPem, targetTier } = {}) {
  try {
    if (!hasExactFields(witness, ['descriptor', 'signature'])) return denied();
    const descriptor = copyDescriptor(witness.descriptor);
    if (!descriptor || descriptor.targetTier !== targetTier) return denied();
    const captureKey = fingerprint(capturePublicKeyPem);
    if (captureKey === fingerprint(trustedApproverPublicKeyPem)) return denied();
    const signature = witness.signature;
    if (typeof signature !== 'string' || signature.length !== 88) return denied();
    const bytes = Buffer.from(signature, 'base64');
    if (bytes.length !== 64 || bytes.toString('base64') !== signature) return denied();
    const digest = sha256Hex({ captureKey, descriptor });
    const verdict = verifyDomainDigest(domain, digest, { algorithm: 'Ed25519', valueBase64: signature }, trustedApproverPublicKeyPem);
    return verdict.valid ? { ok: true, descriptor } : denied();
  } catch {
    return denied();
  }
}
