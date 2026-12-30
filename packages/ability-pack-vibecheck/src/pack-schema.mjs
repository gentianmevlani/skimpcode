/**
 * Canonical SkimpCode Ability Pack Schema Validator & Receipt Sealer (`islx.ability-pack/v1`).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

export const ABILITY_PACK_SCHEMA = 'islx.ability-pack/v1';
export const ABILITY_RECEIPT_SCHEMA = 'islx.ability-receipt/v1';

const VALID_EXECUTION_MODES = new Set(['deterministic', 'formal', 'hybrid', 'inference']);
const VALID_PERMISSION_SCOPES = new Set(['pure', 'read_only', 'propose_only', 'workspace_write', 'approval_gated']);

/**
 * Deterministic canonical JSON serialization with sorted keys.
 */
export function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'bigint') return JSON.stringify(value.toString());
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value)
    .filter((k) => value[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

/**
 * Computes lowercase SHA-256 hex digest of a string, Buffer, or JSON-serializable object.
 */
export function sha256Hex(value) {
  const raw = typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value);
  return createHash('sha256').update(raw).digest('hex');
}

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const NAMESPACE_RE = /^@[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;

/**
 * Validates an `islx.ability-pack/v1` manifest object.
 */
export function validateAbilityPackManifest(manifest, manifestPath = null) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, errors: ['Manifest must be a JSON object'], manifestDigest: null };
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
  if (!manifest.publisher || typeof manifest.publisher !== 'object' || !manifest.publisher.id) {
    errors.push('publisher identity block with publisher.id is required');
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

/**
 * Loads and validates an `islx.ability-pack/v1` manifest and hashes its bound `.isl` contract.
 */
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

/**
 * Creates a deterministic SHA-256 + optional Ed25519 signed `islx.ability-receipt/v1`.
 */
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
  inputHash = sha256Hex(input ?? null),
  outputHash = sha256Hex(output ?? null),
}) {
  const timestamp = new Date().toISOString();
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
  return Object.freeze({
    ...core,
    receiptHash,
    authenticationStatus: signature ? 'ED25519_AUTHENTICATED_RECEIPT' : 'UNSIGNED_INTEGRITY_HASH',
    signature,
  });
}
