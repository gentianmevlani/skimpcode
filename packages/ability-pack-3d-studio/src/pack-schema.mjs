/**
 * Canonical SkimpCode Ability Pack Schema Validator, Ed25519 Receipt Sealer &
 * Approval/Revocation Security Primitives (`islx.ability-pack/v1`, `islx.ability-receipt/v1`).
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const ABILITY_PACK_SCHEMA = 'islx.ability-pack/v1';
export const ABILITY_RECEIPT_SCHEMA = 'islx.ability-receipt/v1';

const VALID_EXECUTION_MODES = new Set(['deterministic', 'formal', 'hybrid', 'inference']);
const VALID_PERMISSION_SCOPES = new Set(['read_only', 'propose_only', 'approval_gated']);

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256Hex(value) {
  const str = typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value);
  return createHash('sha256').update(str).digest('hex');
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const NAMESPACE_RE = /^@[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;

export function validateAbilityPackManifest(manifest, manifestPath = null) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be a JSON object'] };
  }
  if (manifest.schema !== ABILITY_PACK_SCHEMA) {
    errors.push(`schema must be "${ABILITY_PACK_SCHEMA}", got "${manifest.schema}"`);
  }
  if (!manifest.packId || typeof manifest.packId !== 'string') {
    errors.push('packId must be a non-empty string');
  }
  if (manifest.namespace && !NAMESPACE_RE.test(manifest.namespace)) {
    errors.push(`namespace must match @scope/pack-name, got "${manifest.namespace}"`);
  }
  if (!manifest.version || typeof manifest.version !== 'string' || !SEMVER_RE.test(manifest.version)) {
    errors.push(`version must be a valid semver string, got "${manifest.version}"`);
  }
  if (manifest.publisher) {
    if (!manifest.publisher.id || typeof manifest.publisher.id !== 'string') {
      errors.push('publisher.id must be a non-empty string');
    }
  } else {
    errors.push('publisher identity block is required');
  }
  if (!manifest.runtimeCompatibility || typeof manifest.runtimeCompatibility !== 'object') {
    errors.push('runtimeCompatibility block is required');
  }
  if (!manifest.budgetConstraints || typeof manifest.budgetConstraints !== 'object') {
    errors.push('budgetConstraints block is required');
  }
  if (!manifest.evidenceRequirements || typeof manifest.evidenceRequirements !== 'object') {
    errors.push('evidenceRequirements block is required');
  } else if (manifest.evidenceRequirements.unsignedSha256IsAuthenticatedProof === true) {
    errors.push('evidenceRequirements.unsignedSha256IsAuthenticatedProof must never be true');
  }
  if (!manifest.contract || typeof manifest.contract !== 'string') {
    errors.push('contract must point to an .isl file');
  } else if (manifestPath) {
    const absContract = resolve(dirname(manifestPath), manifest.contract);
    if (!existsSync(absContract)) {
      errors.push(`contract file not found at ${absContract}`);
    }
  }
  if (!Array.isArray(manifest.abilities) || manifest.abilities.length === 0) {
    errors.push('abilities must be a non-empty array');
  } else {
    const seenIds = new Set();
    for (const ab of manifest.abilities) {
      if (!ab.id || typeof ab.id !== 'string') {
        errors.push('Every ability must have a string id');
        continue;
      }
      if (seenIds.has(ab.id)) {
        errors.push(`Duplicate ability id: ${ab.id}`);
      }
      seenIds.add(ab.id);
      if (!VALID_EXECUTION_MODES.has(ab.executionMode)) {
        errors.push(`Ability ${ab.id} has invalid executionMode: ${ab.executionMode}`);
      }
      if (!VALID_PERMISSION_SCOPES.has(ab.permissionScope)) {
        errors.push(`Ability ${ab.id} has invalid permissionScope: ${ab.permissionScope}`);
      }
      if (!ab.islBehavior || typeof ab.islBehavior !== 'string') {
        errors.push(`Ability ${ab.id} must bind to an islBehavior`);
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    manifestDigest: sha256Hex(manifest),
  };
}

export function loadAbilityPackManifest(manifestPath) {
  const abs = resolve(manifestPath);
  const manifest = JSON.parse(readFileSync(abs, 'utf8'));
  const validation = validateAbilityPackManifest(manifest, abs);
  if (!validation.valid) {
    throw new Error(`Invalid Ability Pack manifest (${abs}): ${validation.errors.join('; ')}`);
  }
  const contractPath = resolve(dirname(abs), manifest.contract);
  const contractSource = readFileSync(contractPath, 'utf8');
  return {
    manifest,
    manifestPath: abs,
    manifestDigest: validation.manifestDigest,
    contractPath,
    contractDigest: sha256Hex(contractSource),
  };
}

export function generateEd25519KeyPair(keyId = `studio3d-key-${randomBytes(4).toString('hex')}`) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    keyId,
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKeyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export function signCanonicalPayload(payload, privateKeyPem, keyId) {
  const canonical = canonicalJson(payload);
  const sig = sign(null, Buffer.from(canonical, 'utf8'), createPrivateKey(privateKeyPem)).toString('base64');
  return {
    algorithm: 'ed25519',
    keyId,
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
  try {
    const ok = verify(
      null,
      Buffer.from(canonical, 'utf8'),
      createPublicKey(publicKeyPem),
      Buffer.from(signatureBlock.signatureBase64, 'base64'),
    );
    return ok ? { valid: true, reason: null } : { valid: false, reason: 'INVALID_ED25519_SIGNATURE' };
  } catch (err) {
    return { valid: false, reason: `SIGNATURE_VERIFY_ERROR:${err.message}` };
  }
}

export function createAbilityReceipt({
  packId,
  packVersion,
  abilityId,
  abilityVersion,
  contractDigest,
  permissionScope = 'read_only',
  executionMode = 'deterministic',
  completionStatus = 'SUCCESS',
  provenanceClass = 'PREINSTALLED_DETERMINISTIC',
  input,
  output,
  tokensUsed = 0,
  inferenceCalls = 0,
  durationMs = 0,
  cacheHit = false,
  approvalGrantId = null,
  signReceiptFn = null,
}) {
  const timestamp = new Date().toISOString();
  const inputHash = sha256Hex(input);
  const outputHash = sha256Hex(output);
  const core = {
    schema: ABILITY_RECEIPT_SCHEMA,
    packId,
    packVersion,
    abilityId,
    abilityVersion,
    contractDigest,
    permissionScope,
    executionMode,
    completionStatus,
    provenanceClass,
    inputHash,
    outputHash,
    tokensUsed,
    inferenceCalls,
    durationMs,
    cacheHit,
    approvalGrantId,
    timestamp,
  };
  const receiptHash = sha256Hex(core);
  const signature = typeof signReceiptFn === 'function' ? signReceiptFn({ ...core, receiptHash }) : null;
  return {
    ...core,
    receiptHash,
    authenticationStatus: signature ? 'ED25519_AUTHENTICATED_RECEIPT' : 'UNSIGNED_INTEGRITY_HASH',
    signature,
  };
}

export function verifyAbilityReceipt(receipt, publicKeyPem = null) {
  if (!receipt || typeof receipt !== 'object' || receipt.schema !== ABILITY_RECEIPT_SCHEMA) {
    return { valid: false, reason: 'UNSUPPORTED_RECEIPT_SCHEMA' };
  }
  const { receiptHash, authenticationStatus, signature, ...core } = receipt;
  const recomputed = sha256Hex(core);
  if (recomputed !== receiptHash) {
    return { valid: false, reason: 'RECEIPT_HASH_MISMATCH' };
  }
  if (!signature) {
    return { valid: false, reason: 'UNSIGNED_RECEIPT' };
  }
  if (!publicKeyPem) {
    return { valid: false, reason: 'PUBLIC_KEY_REQUIRED' };
  }
  return verifyCanonicalSignature({ ...core, receiptHash }, signature, publicKeyPem);
}
