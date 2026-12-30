/**
 * Jargonaut `.jability` Packaging + Minimum-Permission Derivation + Real Ed25519 Owner-Grant Bridge.
 *
 * Aligns strictly with Jargonaut Desktop's `jargonaut.minimum-permissions/v1`,
 * `jargonaut.forge-authorization/v1`, and `jargonaut.ability-package/v1` schemas
 * while upgrading `.jability` emission to carry SkimpCode canonical graphs, decision cards,
 * Challenger audit evidence, Worlds simulation evidence, and compiled `.wasm` / `.mjs` payloads.
 */

import { spawnSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as cryptoSign,
  verify as cryptoVerify,
} from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileIrToTypeScript, emitTypeScriptSource } from '../codegen-targets/index.mjs';
import { compileIrToWasm, emitWasmModule } from '../codegen-wasm/index.mjs';
import { canonicalJson, compileIslxSpec, runChallenger } from '../core/index.mjs';
import { createStandardForgeRegistry } from '../forge/index.mjs';
import { buildBoundVerificationEvidence, proveIslxGraphSmt } from '../prover-smt/index.mjs';

export const JARGONAUT_AUTH_DOMAIN = 'jargonaut.forge-authorization/v1';
export const PEER_AUTHORITY_V2_DOMAIN = 'jargonaut.peer-authority/v2';
export const JARGONAUT_PERMISSIONS_SCHEMA = 'jargonaut.minimum-permissions/v1';
export const JARGONAUT_PACKAGE_SCHEMA = 'jargonaut.ability-package/v1';
export const JARGONAUT_HASHES_SCHEMA = 'jargonaut.ability-hashes/v1';
export const JARGONAUT_DECISION_CARDS_SCHEMA = 'jargonaut.decision-cards/v1';

export const TARGET_XPC_SERVICE = 'com.wholestack.jargonaut.authority.xpc';
export const NATIVE_DESKTOP_BUNDLE_IDS = Object.freeze(['dev.islx.desktop', 'app.jargonaut.desktop', 'com.wholestack.jargonaut.desktop']);
export const TARGET_MAIN_DESIGNATED_REQ =
  '(identifier "dev.islx.desktop" or identifier "app.jargonaut.desktop" or identifier "com.wholestack.jargonaut.desktop") and anchor apple generic';

const HOST_XPC_CHANNEL_SECRET = Symbol('islx.jargonaut.authenticated.xpc.channel');
const HEX64 = /^[a-f0-9]{64}$/;

const PURE_OR_READONLY_EFFECTS = new Set([
  'pure',
  'pure-numeric',
  'read',
  'readJournal',
  'lookup',
  'now',
  'verify',
  'inspect',
  'cortexInventoryRead',
  'exoQuery',
  'exoDeterministicKernel',
]);

const EFFECT_TO_VOLITION_PRIMITIVE = Object.freeze({
  archive: 'archive',
  organize: 'organize',
  quarantine: 'quarantine',
  stage_write: 'stage_write',
  writeJournal: 'stage_write',
  reserve: 'reserve',
  submit: 'submit',
  settle: 'settle',
  freeze: 'freeze',
  webhook: 'webhook',
  vm_syscall: 'vm_syscall',
});

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function stripTransientPermissionFields(manifest) {
  if (!manifest || typeof manifest !== 'object') return manifest;
  const { permissionsHash: _ignored, ...rest } = manifest;
  return rest;
}

export function computePermissionsHash(permissionsManifest) {
  const clean = stripTransientPermissionFields(permissionsManifest);
  return sha256(`${JSON.stringify(clean, null, 2)}\n`);
}

/**
 * Generates an Ed25519 owner keypair (SPKI + PKCS8 PEM) for Jargonaut owner grants.
 */
export function createJargonautOwnerKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const keyId = sha256(publicKey.export({ type: 'spki', format: 'der' })).slice(0, 16);
  return { keyId, publicKeyPem, privateKeyPem };
}

function isDeveloperIdSignedBinary(binaryPath = process.execPath) {
  if (process.platform !== 'darwin' || !binaryPath || !existsSync(binaryPath)) return false;
  const proc = spawnSync('/usr/bin/codesign', ['-dv', '--verbose=4', binaryPath], {
    encoding: 'utf8',
    timeout: 5_000,
  });
  const combined = `${proc.stdout || ''}\n${proc.stderr || ''}`;
  return proc.status === 0 && /Authority=Developer ID Application:/i.test(combined);
}

/**
 * Issues an host XPC peer ticket backed by a module-private Symbol.
 * Defaults to un-signed development mode (`productionCodeSigned: false`) unless an actual
 * Apple Developer ID Application signed host binary is verified on disk (`verifyBinaryPath`).
 */
export function issueJargonautXpcTicket({
  bundleId = 'com.wholestack.jargonaut.desktop',
  pid = process.pid,
  codeSigned = false,
  verifyBinaryPath = null,
  mode = 'development-in-process',
} = {}) {
  const verifiedDevId = Boolean(codeSigned && verifyBinaryPath && isDeveloperIdSignedBinary(verifyBinaryPath));
  return Object.freeze({
    [HOST_XPC_CHANNEL_SECRET]: true,
    service: TARGET_XPC_SERVICE,
    designatedRequirement: TARGET_MAIN_DESIGNATED_REQ,
    peerBundleId: bundleId,
    peerPid: pid,
    productionCodeSigned: verifiedDevId,
    mode: verifiedDevId ? mode : 'development-in-process',
  });
}

export function createJargonautXpcBroker({ mode = 'authenticated-xpc-production' } = {}) {
  return {
    issueXpcPeerTicket(opts = {}) {
      return issueJargonautXpcTicket({ mode, ...opts });
    },
    verifyXpcPeerTicket(ticket) {
      return verifyJargonautXpcTicket(ticket);
    },
  };
}

export function verifyJargonautXpcTicket(ticket) {
  if (!ticket || typeof ticket !== 'object' || ticket[HOST_XPC_CHANNEL_SECRET] !== true) {
    return {
      authenticated: false,
      code: 'XPC_AUTH_REQUIRED',
      reason: 'XPC peer authority is unauthenticated; Ed25519 signature alone cannot grant authority.',
    };
  }
  if (!NATIVE_DESKTOP_BUNDLE_IDS.includes(String(ticket.peerBundleId))) {
    return {
      authenticated: false,
      code: 'XPC_UNTRUSTED_PEER',
      reason: `Untrusted XPC peer bundle identifier: ${String(ticket.peerBundleId)}`,
    };
  }
  if (!ticket.productionCodeSigned) {
    return {
      authenticated: false,
      code: 'XPC_NOT_CODE_SIGNED',
      reason: 'Production XPC authority requires a code-signed Jargonaut host peer.',
    };
  }
  return {
    authenticated: true,
    code: 'XPC_VERIFIED',
    reason: null,
    service: ticket.service,
    peerBundleId: ticket.peerBundleId,
  };
}

function collectDeclaredEffects(canonicalGraph) {
  const effectSet = new Set();
  const addEffect = (eff) => {
    if (typeof eff === 'string' && eff.trim().length > 0) {
      effectSet.add(eff.trim());
    } else if (eff && typeof eff === 'object' && typeof eff.name === 'string' && eff.name.trim().length > 0) {
      effectSet.add(eff.name.trim());
    }
  };

  for (const eff of canonicalGraph?.semantic?.effects || []) addEffect(eff);
  for (const eff of canonicalGraph?.semantic?.capabilities?.declaredEffects || []) addEffect(eff);
  for (const beh of canonicalGraph?.semantic?.behaviors || []) {
    for (const eff of beh?.effects || []) addEffect(eff);
  }
  for (const fn of canonicalGraph?.semantic?.executableIr?.functions || []) {
    for (const eff of fn?.declaredEffects || []) addEffect(eff);
  }
  return [...effectSet].sort();
}

function collectInvariantsEnforced(canonicalGraph) {
  const invs = new Set();
  for (const contract of canonicalGraph?.normative?.contracts || []) {
    if (contract?.kind === 'invariant' || contract?.safetyAxiomId) {
      if (contract.safetyAxiomId) invs.add(contract.safetyAxiomId);
      else if (contract.expression) invs.add(contract.expression);
    }
  }
  for (const ax of canonicalGraph?.normative?.safetyAxioms || []) {
    if (ax?.id) invs.add(ax.id);
  }
  for (const ent of canonicalGraph?.semantic?.entities || []) {
    for (const inv of ent?.invariants || []) {
      if (inv?.expression) invs.add(inv.expression);
    }
  }
  return [...invs].sort();
}

/**
 * Derives Jargonaut's `jargonaut.minimum-permissions/v1` Seatbelt + Volition manifest
 * from an SkimpCode `canonicalGraph`.
 */
export function deriveJargonautPermissions(canonicalGraph) {
  if (!canonicalGraph || typeof canonicalGraph !== 'object' || !canonicalGraph.semantic) {
    throw new Error('deriveJargonautPermissions requires a compiled SkimpCode canonicalGraph.');
  }

  for (const ent of canonicalGraph.semantic.entities || []) {
    const perms = ent?.permissions;
    if (!perms || typeof perms !== 'object') continue;
    for (const action of ['write', 'delete']) {
      const roles = Array.isArray(perms[action]) ? perms[action] : [];
      if (roles.includes('agent')) {
        throw new Error(
          `ISL entity permission violation on ${ent.name}: "${action}" may only be granted to owner, never agent.`
        );
      }
    }
  }

  const declaredEffects = collectDeclaredEffects(canonicalGraph);
  const primitiveSet = new Set();
  for (const eff of declaredEffects) {
    if (PURE_OR_READONLY_EFFECTS.has(eff)) continue;
    primitiveSet.add(EFFECT_TO_VOLITION_PRIMITIVE[eff] || eff);
  }
  const volitionStagedPrimitives = [...primitiveSet].sort();
  const mutates = volitionStagedPrimitives.length > 0;

  const hasReadCapability =
    declaredEffects.some((e) => ['read', 'readJournal', 'lookup', 'cortexInventoryRead'].includes(e)) ||
    volitionStagedPrimitives.length > 0 ||
    (canonicalGraph.semantic.entities || []).length > 0;

  const manifest = {
    schema: JARGONAUT_PERMISSIONS_SCHEMA,
    domain: canonicalGraph.semantic.domain || 'Unknown',
    version: canonicalGraph.semantic.version || '1.0.0',
    sandbox: {
      engine: 'macos-seatbelt-v1',
      allowReadScopeRoot: Boolean(hasReadCapability),
      allowWriteScratchOnly: true,
      allowLiveFilesystemWrite: false,
      allowNetwork: false,
      allowProcessFork: false,
      allowProcessExec: ['pinned-node-binary-only'],
      allowMachLookup: false,
      denyProtectedPaths: true,
      denyDotEnvAndCredentials: ['.env', '.ssh', '.aws', '.gnupg', 'Library/Keychains'],
    },
    hostCapabilities: {
      cortexInventoryRead: declaredEffects.some((e) =>
        ['read', 'readJournal', 'lookup', 'cortexInventoryRead'].includes(e)
      ),
      exoDeterministicKernel: Boolean(
        canonicalGraph.semantic.executableIr ||
        declaredEffects.some((e) => ['pure-numeric', 'exoQuery', 'exoDeterministicKernel'].includes(e))
      ),
      volitionStagedPrimitives,
      requiresOwnerApproval: mutates,
      targetAuthorityChannel: 'authenticated-native-xpc',
    },
    declaredEffects,
    invariantsEnforced: collectInvariantsEnforced(canonicalGraph),
  };

  Object.defineProperty(manifest, 'permissionsHash', {
    value: computePermissionsHash(manifest),
    enumerable: false,
    configurable: true,
  });

  return manifest;
}

/**
 * Signs a real Ed25519 Jargonaut owner authorization grant cryptographically binding
 * `(abilityId, version, graphHash, executableIrHash, permissionsHash, scopeRoot, nonce, expiresAt)`.
 */
export function signJargonautOwnerGrant({
  abilityId,
  version = '1.0.0',
  graphHash,
  executableIrHash = null,
  permissionsHash,
  scopeRoot,
  expiresAt = Date.now() + 60_000,
  privateKeyPem,
  nonce = null,
  issuedAt = Date.now(),
} = {}) {
  if (!abilityId || typeof abilityId !== 'string') {
    throw new Error('signJargonautOwnerGrant requires a non-empty abilityId.');
  }
  if (!HEX64.test(String(graphHash || ''))) {
    throw new Error('signJargonautOwnerGrant requires a 64-hex SHA-256 graphHash.');
  }
  if (executableIrHash !== null && executableIrHash !== undefined && !HEX64.test(String(executableIrHash))) {
    throw new Error('signJargonautOwnerGrant requires executableIrHash to be null or 64-hex SHA-256.');
  }
  if (!HEX64.test(String(permissionsHash || ''))) {
    throw new Error('signJargonautOwnerGrant requires a 64-hex SHA-256 permissionsHash.');
  }
  if (typeof scopeRoot !== 'string' || !scopeRoot.startsWith('/') || scopeRoot === '/') {
    throw new Error('signJargonautOwnerGrant requires a non-root absolute scopeRoot.');
  }
  if (!privateKeyPem) {
    throw new Error('signJargonautOwnerGrant requires an Ed25519 privateKeyPem.');
  }

  const expiresAtMs = typeof expiresAt === 'number' ? expiresAt : Date.parse(String(expiresAt));
  if (!Number.isFinite(expiresAtMs)) {
    throw new Error('signJargonautOwnerGrant requires a valid numeric or ISO expiresAt.');
  }

  const privKey =
    typeof privateKeyPem === 'object' && privateKeyPem.type === 'private'
      ? privateKeyPem
      : createPrivateKey(privateKeyPem);
  const pubKey = createPublicKey(privKey);
  const publicKeyPem = pubKey.export({ type: 'spki', format: 'pem' }).toString();
  const keyId = sha256(pubKey.export({ type: 'spki', format: 'der' })).slice(0, 16);
  const resolvedNonce = nonce ? String(nonce) : randomBytes(16).toString('hex');

  const payload = {
    domain: JARGONAUT_AUTH_DOMAIN,
    abilityId: String(abilityId),
    version: String(version),
    graphHash: String(graphHash),
    executableIrHash: executableIrHash ?? null,
    permissionsHash: String(permissionsHash),
    scopeRoot: String(scopeRoot),
    nonce: resolvedNonce,
    issuedAt,
    expiresAt: expiresAtMs,
    keyId,
  };

  const encoded = Buffer.from(canonicalJson(payload), 'utf8');
  const signingInput = Buffer.concat([Buffer.from(`${JARGONAUT_AUTH_DOMAIN}\0`, 'utf8'), encoded]);
  const sig = cryptoSign(null, signingInput, privKey);

  return {
    format: JARGONAUT_AUTH_DOMAIN,
    scheme: 'ed25519',
    keyId,
    abilityId: payload.abilityId,
    version: payload.version,
    graphHash: payload.graphHash,
    executableIrHash: payload.executableIrHash,
    permissionsHash: payload.permissionsHash,
    scopeRoot: payload.scopeRoot,
    nonce: payload.nonce,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    payloadBase64: encoded.toString('base64url'),
    signatureBase64: sig.toString('base64url'),
    publicKeyPem,
  };
}

/**
 * Verifies an Ed25519 Jargonaut owner grant against expected hashes, scope, expiry, and replay nonces.
 */
export function verifyJargonautOwnerGrant(
  grant,
  {
    expectedAbilityId = null,
    expectedVersion = null,
    expectedGraphHash = null,
    expectedExecutableIrHash = undefined,
    expectedPermissionsHash = null,
    expectedScopeRoot = null,
    nowMs = Date.now(),
    publicKeyPem = null,
    usedNonces = null,
  } = {},
) {
  const reject = (code, reason, decoded = null) => ({
    ok: false,
    valid: false,
    code,
    reason,
    decoded,
  });

  if (!grant || typeof grant !== 'object') {
    return reject('NO_SHIP', 'Missing Ed25519 owner grant.');
  }
  if (
    grant.mode === 'fixture' ||
    grant.scheme === 'fixture' ||
    grant.status === 'fixture-only' ||
    grant.status === 'unsigned' ||
    grant.unsigned === true ||
    !grant.payloadBase64 ||
    !grant.signatureBase64 ||
    grant.scheme !== 'ed25519' ||
    grant.format !== JARGONAUT_AUTH_DOMAIN
  ) {
    return reject('NO_SHIP', 'Unsigned or fixture-only grant claim refused for SHIP.');
  }
  if (!publicKeyPem) {
    return reject('NO_SHIP', 'Missing trusted publicKeyPem for Ed25519 owner grant verification.');
  }

  let payloadBytes;
  let sigBytes;
  let decoded;
  try {
    payloadBytes = Buffer.from(String(grant.payloadBase64), 'base64url');
    sigBytes = Buffer.from(String(grant.signatureBase64), 'base64url');
    decoded = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    return reject('GRANT_MALFORMED', 'Corrupted Ed25519 grant payload or signature encoding.');
  }

  if (!decoded || typeof decoded !== 'object' || decoded.domain !== JARGONAUT_AUTH_DOMAIN) {
    return reject('GRANT_MALFORMED', 'Grant payload domain mismatch.', decoded);
  }

  let sigValid = false;
  try {
    const pubKey =
      typeof publicKeyPem === 'object' && publicKeyPem.type === 'public'
        ? publicKeyPem
        : createPublicKey(publicKeyPem);
    const signingInput = Buffer.concat([Buffer.from(`${JARGONAUT_AUTH_DOMAIN}\0`, 'utf8'), payloadBytes]);
    sigValid = cryptoVerify(null, signingInput, pubKey, sigBytes);
  } catch {
    sigValid = false;
  }

  if (!sigValid) {
    return reject('GRANT_INVALID_SIGNATURE', 'Ed25519 owner grant signature verification failed.', decoded);
  }

  if (
    (grant.graphHash !== undefined && grant.graphHash !== decoded.graphHash) ||
    (expectedGraphHash && decoded.graphHash !== expectedGraphHash)
  ) {
    return reject('GRANT_HASH_MISMATCH', 'Owner grant graphHash does not match compiled artifact.', decoded);
  }
  if (
    (grant.permissionsHash !== undefined && grant.permissionsHash !== decoded.permissionsHash) ||
    (expectedPermissionsHash && decoded.permissionsHash !== expectedPermissionsHash)
  ) {
    return reject('GRANT_HASH_MISMATCH', 'Owner grant permissionsHash does not match derived manifest.', decoded);
  }
  if (
    (grant.executableIrHash !== undefined && grant.executableIrHash !== decoded.executableIrHash) ||
    (expectedExecutableIrHash !== undefined && decoded.executableIrHash !== expectedExecutableIrHash)
  ) {
    return reject('GRANT_HASH_MISMATCH', 'Owner grant executableIrHash does not match compiled IR.', decoded);
  }

  if (
    (grant.abilityId !== undefined && grant.abilityId !== decoded.abilityId) ||
    (expectedAbilityId && decoded.abilityId !== expectedAbilityId)
  ) {
    return reject('GRANT_BINDING_MISMATCH', 'Owner grant abilityId mismatch.', decoded);
  }
  if (
    (grant.version !== undefined && grant.version !== decoded.version) ||
    (expectedVersion && decoded.version !== expectedVersion)
  ) {
    return reject('GRANT_BINDING_MISMATCH', 'Owner grant version mismatch.', decoded);
  }
  if (
    (grant.scopeRoot !== undefined && grant.scopeRoot !== decoded.scopeRoot) ||
    (expectedScopeRoot && decoded.scopeRoot !== expectedScopeRoot)
  ) {
    return reject('GRANT_BINDING_MISMATCH', 'Owner grant scopeRoot mismatch.', decoded);
  }

  if (
    typeof decoded.expiresAt !== 'number' ||
    !Number.isFinite(decoded.expiresAt) ||
    (grant.expiresAt !== undefined && grant.expiresAt !== decoded.expiresAt) ||
    nowMs > decoded.expiresAt
  ) {
    return reject('GRANT_EXPIRED', `Owner grant expired at ${decoded.expiresAt} (nowMs=${nowMs}).`, decoded);
  }

  if (!decoded.nonce || typeof decoded.nonce !== 'string' || (grant.nonce !== undefined && grant.nonce !== decoded.nonce)) {
    return reject('GRANT_INVALID_NONCE', 'Owner grant missing valid nonce.', decoded);
  }
  if (usedNonces && typeof usedNonces.has === 'function' && usedNonces.has(decoded.nonce)) {
    return reject('GRANT_NONCE_REPLAY', `Owner grant nonce "${decoded.nonce}" was already consumed.`, decoded);
  }

  if (usedNonces && typeof usedNonces.add === 'function') {
    usedNonces.add(decoded.nonce);
  }

  return {
    ok: true,
    valid: true,
    code: 'GRANT_VERIFIED',
    reason: null,
    decoded,
  };
}

function buildDecisionCards(compiled) {
  const normDec = compiled.canonicalGraph?.normative?.decisions || {};
  const approvals = compiled.canonicalGraph?.normative?.decisionApprovals?.approvals || {};
  const resolved = (normDec.resolved || []).map((item) => {
    const appr = approvals[item.id] || {};
    return {
      id: item.id,
      title: item.title || item.id,
      status: 'resolved',
      selectedOption: item.value,
      options: item.options || [],
      affectedBehaviors: item.affectedBehaviors || [],
      approvalStatus: appr.status || item.approvalStatus || 'fixture-only',
      ownerApproved: Boolean(appr.verified && appr.status === 'owner-signed'),
    };
  });
  const unresolved = (normDec.unresolved || []).map((item) => ({
    id: item.id,
    title: item.title || item.id,
    status: 'unresolved',
    selectedOption: null,
    options: item.options || [],
    affectedBehaviors: item.affectedBehaviors || [],
    approvalStatus: 'unresolved',
    ownerApproved: false,
  }));
  return {
    schema: JARGONAUT_DECISION_CARDS_SCHEMA,
    domain: compiled.canonicalGraph?.semantic?.domain || 'Unknown',
    decisionsHash: normDec.decisionsHash || null,
    allResolved: Boolean(normDec.allResolved),
    cards: [...resolved, ...unresolved],
  };
}

function compileAbilityMjsAndWasm(abilityId, compiled, { capabilityRegistry = null } = {}) {
  let wasmBytes = null;
  let wasmError = null;
  let abilityMjs = '';

  const ir = compiled.executableIr;
  if (ir && ir.kind === 'Program') {
    const wasmAttempt = emitWasmModule(ir);
    if (wasmAttempt.ok && wasmAttempt.wasmBytes && WebAssembly.validate(wasmAttempt.wasmBytes)) {
      wasmBytes = wasmAttempt.wasmBytes;
    } else if (wasmAttempt.errors?.length) {
      wasmError = wasmAttempt.errors.map((e) => e.message || String(e)).join('; ');
    }

    const tmpOut = mkdtempSync(join(tmpdir(), 'islx-jability-'));
    try {
      const tsCompiled = compileIrToTypeScript(ir, {
        outDir: tmpOut,
        fileStem: 'ability',
        capabilityRegistry,
      });
      if (tsCompiled.ok && existsSync(tsCompiled.mjsPath)) {
        abilityMjs = readFileSync(tsCompiled.mjsPath, 'utf8');
      } else {
        const { tsSource } = emitTypeScriptSource(ir, { capabilityRegistry });
        abilityMjs = [
          `// Fallback ESM payload for ${abilityId} (tsc unavailable or skipped)`,
          `export const ABILITY_ID = ${JSON.stringify(abilityId)};`,
          `export const IR_HASH = ${JSON.stringify(compiled.executableIrHash)};`,
          `export const TS_SOURCE = ${JSON.stringify(tsSource)};`,
          '',
        ].join('\n');
      }
    } finally {
      rmSync(tmpOut, { recursive: true, force: true });
    }
  } else {
    abilityMjs = [
      `// Contract-only SkimpCode Jargonaut Ability payload for ${abilityId}`,
      `export const ABILITY_ID = ${JSON.stringify(abilityId)};`,
      `export const DOMAIN = ${JSON.stringify(compiled.canonicalGraph?.semantic?.domain || 'Unknown')};`,
      `export const GRAPH_HASH = ${JSON.stringify(compiled.graphHash)};`,
      `export const CONTRACTS_HASH = ${JSON.stringify(compiled.canonicalGraph?.normative?.contractsHash || null)};`,
      '',
    ].join('\n');
  }

  return { wasmBytes, wasmError, abilityMjs: `${abilityMjs}\n${buildSeatbeltRunFooter(abilityId, Boolean(wasmBytes))}` };
}

function normalizeNativeAbilitySlug(abilityId) {
  const cleaned = String(abilityId || 'islx-ability')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
  if (/^[a-z0-9][a-z0-9-]{1,63}$/.test(cleaned)) return cleaned;
  return `islx-${cleaned || 'ability'}`.slice(0, 63);
}

function buildSeatbeltRunFooter(abilityId, hasWasm) {
  return [
    '',
    '// Unified ForgedAbilityStore Seatbelt entrypoint (`run({ pkgDir, scopeRoot, params })`)',
    'export async function run(ctx = {}) {',
    '  const { readFileSync: __read, existsSync: __exists } = await import("node:fs");',
    '  const { join: __join } = await import("node:path");',
    `  const report = { abilityId: ${JSON.stringify(abilityId)}, hasWasm: ${JSON.stringify(hasWasm)}, wasmExports: [], results: {} };`,
    '  if (ctx.pkgDir && __exists(__join(ctx.pkgDir, "ability.wasm"))) {',
    '    const bytes = __read(__join(ctx.pkgDir, "ability.wasm"));',
    '    const { instance } = await WebAssembly.instantiate(bytes, {});',
    '    report.wasmExports = Object.keys(instance.exports).filter((k) => typeof instance.exports[k] === "function");',
    '    const p = ctx.params && typeof ctx.params === "object" ? ctx.params : {};',
    '    if (typeof instance.exports.fib_iter === "function") {',
    '      const n = BigInt(typeof p.n === "number" ? Math.trunc(p.n) : 20);',
    '      report.results.fib_iter = String(instance.exports.fib_iter(n));',
    '    }',
    '    if (typeof instance.exports.fact_rec === "function") {',
    '      const k = BigInt(typeof p.k === "number" ? Math.trunc(p.k) : 10);',
    '      report.results.fact_rec = String(instance.exports.fact_rec(k));',
    '    }',
    '    if (typeof instance.exports.compute_fee_bps === "function") {',
    '      const amt = BigInt(typeof p.n === "number" ? Math.trunc(p.n) : 100000);',
    '      const bps = BigInt(typeof p.k === "number" ? Math.trunc(p.k) : 150);',
    '      report.results.compute_fee_bps = String(instance.exports.compute_fee_bps(amt, bps));',
    '    }',
    '    if (typeof instance.exports.compute_net_payout === "function") {',
    '      const amt = BigInt(typeof p.n === "number" ? Math.trunc(p.n) : 100000);',
    '      const bps = BigInt(typeof p.k === "number" ? Math.trunc(p.k) : 150);',
    '      report.results.compute_net_payout = String(instance.exports.compute_net_payout(amt, bps));',
    '    }',
    '  }',
    '  return { operations: [], report };',
    '}',
    '',
  ].join('\n');
}

function synthesizeCompatibilityContractIsl(canonicalGraph, permissions) {
  const rawDomain = String(canonicalGraph?.semantic?.domain || 'IslxUnifiedAbility').replace(/[^A-Za-z0-9]/g, '') || 'IslxUnifiedAbility';
  const mutates = Boolean(permissions?.hostCapabilities?.requiresOwnerApproval);
  const prims = permissions?.hostCapabilities?.volitionStagedPrimitives || [];
  const pre = mutates ? 'scope_bound\n      owner_approved' : 'scope_bound';
  const post = prims.includes('stage_write') ? 'staged_files_verified' : 'report_citations_verified';
  const invs = mutates
    ? 'protected_unchanged\n      only_authorized_delta\n      refused_transaction_unchanged'
    : 'only_authorized_delta\n      refused_transaction_unchanged';
  return [
    `domain ${rawDomain} {`,
    `  version: ${JSON.stringify(String(canonicalGraph?.semantic?.version || '1.0.0'))}`,
    '  entity EffectScope {',
    '    id: UUID [primary, immutable]',
    '    permissions { read: agent | owner  write: owner  delete: owner }',
    '  }',
    '  behavior ExecuteVerifiedCapability {',
    '    input { request: String }',
    '    output { success: Boolean }',
    `    preconditions {\n      ${pre}\n    }`,
    `    postconditions {\n      success implies {\n        ${post}\n      }\n    }`,
    `    invariants {\n      ${invs}\n    }`,
    '  }',
    '}',
    '',
  ].join('\n');
}

/**
 * Packages an SkimpCode specification into a complete Jargonaut `.jability` structure
 * and computes its honest `SHIP` / `NO_SHIP` release verdict.
 */
export async function packageJargonautAbility({
  abilityId,
  islxSource,
  decisions = {},
  outDir = null,
  ownerGrant = null,
  publicKeyPem = null,
  xpcTicket = null,
  challengerReport = null,
  worldsEvidence = null,
  usedNonces = null,
  nowMs = Date.now(),
  version = '1.0.0',
  scopeRoot = '~/jargonaut-scope',
  capabilityRegistry = null,
} = {}) {
  if (!abilityId || typeof abilityId !== 'string') {
    throw new Error('packageJargonautAbility requires a non-empty abilityId.');
  }
  if (typeof islxSource !== 'string' || islxSource.trim().length === 0) {
    throw new Error('packageJargonautAbility requires non-empty islxSource.');
  }

  let effectiveRegistry = capabilityRegistry;
  if (!effectiveRegistry && /\buse\s+capability\s+"/.test(islxSource)) {
    ({ registry: effectiveRegistry } = await createStandardForgeRegistry());
  }

  const compiled = compileIslxSpec(islxSource, {
    decisions,
    capabilityRegistry: effectiveRegistry,
    filename: `${abilityId}.islx`,
  });

  if (!compiled.ok || !compiled.canonicalGraph) {
    return {
      ok: false,
      abilityId,
      version,
      errors: compiled.errors || [{ code: 'COMPILE_FAILED', message: 'Failed to compile SkimpCode source' }],
      releaseVerdict: {
        verdict: 'NO_SHIP',
        status: 'NO_SHIP',
        badge: 'DEVELOPMENT ONLY / NO_SHIP',
        code: 'COMPILE_FAILED',
        reasons: (compiled.errors || []).map((e) => e.message || String(e)),
      },
    };
  }

  const permissions = deriveJargonautPermissions(compiled.canonicalGraph);
  const permissionsJsonText = `${JSON.stringify(permissions, null, 2)}\n`;
  const permissionsHash = computePermissionsHash(permissions);

  const decisionCards = buildDecisionCards(compiled);
  const decisionCardsJsonText = `${JSON.stringify(decisionCards, null, 2)}\n`;

  const challenger = challengerReport || runChallenger(compiled.canonicalGraph);
  const challengerPassed = Boolean(
    challenger && challenger.passed === true && (!Array.isArray(challenger.loopholesFound) || challenger.loopholesFound.length === 0)
  );

  const { wasmBytes, wasmError, abilityMjs } = compileAbilityMjsAndWasm(abilityId, compiled, {
    capabilityRegistry: effectiveRegistry,
  });

  // Formal Implementation-to-Contract Verification when `implementation { ... }` is present
  const hasExecutableIr = Boolean(compiled.executableIr && compiled.executableIr.kind === 'Program');
  const smtReport = hasExecutableIr
    ? await proveIslxGraphSmt(compiled.canonicalGraph, { timeoutMs: 5000 })
    : null;
  const formalImplPassed = hasExecutableIr
    ? Boolean(
        smtReport &&
        smtReport.ok === true &&
        smtReport.tier === 'PROVEN_DUAL_SMT' &&
        smtReport.implementationProven === true &&
        smtReport.verificationClass === 'FORMAL_IMPLEMENTATION_AND_CONTRACT_PROVEN',
      )
    : false;

  // Verify Worlds behavioral evidence (distinct from formal correctness)
  const worldsPassed = Boolean(
    worldsEvidence &&
    worldsEvidence.passedAll === true &&
    worldsEvidence.observationalEquivalencePassed !== false &&
    worldsEvidence.replayDeterminismPassed !== false
  );

  const boundEvidence = buildBoundVerificationEvidence({
    contractSource: islxSource,
    canonicalGraph: compiled.canonicalGraph,
    smtReport,
    emittedArtifacts: {
      wasmBytes: wasmBytes || undefined,
      esmSource: abilityMjs,
    },
    behavioralTesting: worldsEvidence
      ? {
          passed: worldsPassed,
          suite: 'islx-worlds',
          casesChecked: worldsEvidence.casesChecked ?? 1,
        }
      : null,
  });
  const formalEvidenceJsonText = `${JSON.stringify(boundEvidence, null, 2)}\n`;

  // Verify Ed25519 owner grant
  const grantVerification = verifyJargonautOwnerGrant(ownerGrant, {
    expectedAbilityId: abilityId,
    expectedVersion: version,
    expectedGraphHash: compiled.graphHash,
    expectedExecutableIrHash: compiled.executableIrHash ?? null,
    expectedPermissionsHash: permissionsHash,
    expectedScopeRoot: scopeRoot,
    nowMs,
    publicKeyPem,
    usedNonces,
  });

  // Verify XPC authority
  const xpcVerification = verifyJargonautXpcTicket(xpcTicket);

  const reasons = [];
  let failureCode = null;
  if (!compiled.allDecisionsResolved) {
    failureCode = failureCode || 'UNRESOLVED_HAZARDS';
    reasons.push(`Unresolved structural hazards: ${(compiled.unresolvedHazards || []).map((h) => h.id).join(', ')}`);
  }
  if (!challengerPassed) {
    failureCode = failureCode || 'CHALLENGER_FAILED';
    reasons.push('Challenger loophole audit did not pass cleanly.');
  }
  if (hasExecutableIr && !formalImplPassed) {
    failureCode = failureCode || (smtReport?.tier === 'IMPLEMENTATION_PROOF_UNSUPPORTED' ? 'IMPLEMENTATION_PROOF_UNSUPPORTED' : 'IMPLEMENTATION_FALSIFIED_OR_UNPROVEN');
    reasons.push(
      `Implementation-level Dual-SMT proof did not pass (tier=${smtReport?.tier || 'NONE'}, class=${smtReport?.verificationClass || 'NONE'}).`,
    );
  }
  if (!hasExecutableIr) {
    failureCode = failureCode || 'MISSING_EXECUTABLE_IMPLEMENTATION';
    reasons.push('Contract-only specification lacks an executable implementation { ... } block.');
  }
  if (!grantVerification.valid) {
    failureCode = failureCode || grantVerification.code;
    reasons.push(grantVerification.reason);
  }
  if (!xpcVerification.authenticated) {
    failureCode = failureCode || xpcVerification.code;
    reasons.push(xpcVerification.reason);
  }
  if (!worldsPassed) {
    failureCode = failureCode || 'WORLDS_EVIDENCE_REQUIRED';
    reasons.push('Missing passing Worlds behavioral verification suite evidence (passedAll=true).');
  }

  const canShip = reasons.length === 0;
  const releaseVerdict = {
    schema: JARGONAUT_PACKAGE_SCHEMA,
    abilityId,
    version,
    verdict: canShip ? 'SHIP' : 'NO_SHIP',
    status: canShip ? 'SHIP' : 'NO_SHIP',
    badge: canShip ? 'SHIP' : 'DEVELOPMENT ONLY / NO_SHIP',
    code: canShip ? 'SHIP_AUTHORIZED' : failureCode || 'NO_SHIP',
    reasons,
    checks: {
      compiled: true,
      allDecisionsResolved: Boolean(compiled.allDecisionsResolved),
      challengerPassed,
      formalImplementationProven: formalImplPassed,
      worldsPassed,
      ownerGrantVerified: Boolean(grantVerification.valid),
      xpcPeerAuthenticated: Boolean(xpcVerification.authenticated),
    },
  };
  const releaseVerdictJsonText = `${JSON.stringify(releaseVerdict, null, 2)}\n`;

  const nativeSlug = normalizeNativeAbilitySlug(abilityId);
  const volitionPrims = permissions.hostCapabilities.volitionStagedPrimitives || [];
  const isStageWriteOnly = volitionPrims.length === 1 && volitionPrims[0] === 'stage_write';
  const nativeRisk = volitionPrims.length === 0 ? 'readOnly' : isStageWriteOnly ? 'reversible' : 'staged';
  const contractIslText = synthesizeCompatibilityContractIsl(compiled.canonicalGraph, permissions);
  const versionJsonText = `${JSON.stringify(
    {
      id: nativeSlug,
      islxAbilityId: abilityId,
      version,
      title: `${compiled.canonicalGraph?.semantic?.domain || nativeSlug} (${version})`,
      summary: `SkimpCode verified capability (${wasmBytes ? 'W3C WebAssembly + ' : ''}ProgramIR graph ${compiled.graphHash.slice(0, 12)})`,
      parameters: [
        { name: 'n', type: 'integer', description: 'Primary integer input parameter' },
        { name: 'k', type: 'integer', description: 'Secondary integer input parameter' },
      ],
    },
    null,
    2,
  )}\n`;
  const runtimeJsonText = `${JSON.stringify(
    {
      engine: 'islx-native-v3',
      primitives: volitionPrims,
      hasWasm: Boolean(wasmBytes),
      graphHash: compiled.graphHash,
      executableIrHash: compiled.executableIrHash ?? null,
    },
    null,
    2,
  )}\n`;
  const recoveryJsonText = `${JSON.stringify(
    {
      risk: nativeRisk,
      strategy: volitionPrims.length === 0 ? 'none' : 'shadow-stage-rollback',
    },
    null,
    2,
  )}\n`;

  const fileBytes = {
    'contract.isl': Buffer.from(contractIslText, 'utf8'),
    'contract.islx': Buffer.from(islxSource, 'utf8'),
    'version.json': Buffer.from(versionJsonText, 'utf8'),
    'runtime.json': Buffer.from(runtimeJsonText, 'utf8'),
    'recovery.json': Buffer.from(recoveryJsonText, 'utf8'),
    'permissions.json': Buffer.from(permissionsJsonText, 'utf8'),
    'decision-cards.json': Buffer.from(decisionCardsJsonText, 'utf8'),
    'ability.mjs': Buffer.from(abilityMjs, 'utf8'),
    ...(wasmBytes ? { 'ability.wasm': Buffer.from(wasmBytes) } : {}),
    'verification/formal-evidence.json': Buffer.from(formalEvidenceJsonText, 'utf8'),
    'release-verdict.json': Buffer.from(releaseVerdictJsonText, 'utf8'),
  };

  const files = {};
  for (const name of Object.keys(fileBytes).sort()) {
    files[name] = sha256(fileBytes[name]);
  }
  const coreEntries = Object.entries(files)
    .filter(([rel]) => rel !== 'release-verdict.json')
    .sort(([a], [b]) => a.localeCompare(b));
  const packageSha256 = sha256(JSON.stringify(coreEntries));
  const fullBundleSha256 = sha256(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))));

  const hashes = {
    schema: JARGONAUT_HASHES_SCHEMA,
    packageSha256,
    fullBundleSha256,
    contractHash: files['contract.islx'],
    graphHash: compiled.graphHash,
    executableIrHash: compiled.executableIrHash ?? null,
    permissionsHash,
    decisionCardsHash: files['decision-cards.json'],
    implementationHash: files['ability.wasm'] || files['ability.mjs'],
    files,
  };
  const hashesJsonText = `${JSON.stringify(hashes, null, 2)}\n`;

  let resolvedOutDir = null;
  if (outDir) {
    resolvedOutDir = resolve(outDir);
    mkdirSync(resolvedOutDir, { recursive: true, mode: 0o755 });
    if (resolvedOutDir) {
      mkdirSync(join(resolvedOutDir, 'verification'), { recursive: true, mode: 0o755 });
    }
    for (const [name, buf] of Object.entries(fileBytes)) {
      writeFileSync(join(resolvedOutDir, name), buf);
    }
    writeFileSync(join(resolvedOutDir, 'hashes.json'), hashesJsonText, 'utf8');
  }

  return {
    ok: true,
    abilityId,
    version,
    outDir: resolvedOutDir,
    graphHash: compiled.graphHash,
    executableIrHash: compiled.executableIrHash ?? null,
    permissionsHash,
    compiled,
    permissions,
    decisionCards,
    challenger,
    grantVerification,
    xpcVerification,
    releaseVerdict,
    hashes,
    wasmBytes,
    wasmError,
    abilityMjs,
    artifacts: {
      'contract.isl': contractIslText,
      'contract.islx': islxSource,
      'version.json': versionJsonText,
      'runtime.json': runtimeJsonText,
      'recovery.json': recoveryJsonText,
      'permissions.json': permissionsJsonText,
      'decision-cards.json': decisionCardsJsonText,
      'ability.mjs': abilityMjs,
      ...(wasmBytes ? { 'ability.wasm': wasmBytes } : {}),
      'release-verdict.json': releaseVerdictJsonText,
      'hashes.json': hashesJsonText,
    },
  };
}

/**
 * Generates an Ed25519 peer-authority keypair matching Swift `PeerAuthority.swift` (`jargonaut.peer-authority/v2`).
 */
export function createNativePeerAuthorityKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const publicKeyBase64 = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  return { privateKey, publicKeyBase64 };
}

/**
 * Signs a single-use engine request grant bound to `(op, requestSha256, parentPid, nonce, issuedAt, expiresAt)`
 * under `jargonaut.peer-authority/v2`, verified in Swift `PeerAuthority.verifyApproval` alongside the live
 * parent process's Mach kernel `TASK_AUDIT_TOKEN` and `SecCodeCheckValidity`.
 */
export function signNativeEngineRequest(
  privateKey,
  op,
  request,
  { pid = process.pid, now = Date.now(), nonce = null, ttlMs = 60_000 } = {},
) {
  const signedRequest = JSON.stringify({ ...request, op });
  const resolvedNonce = nonce ? String(nonce) : randomBytes(18).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      domain: PEER_AUTHORITY_V2_DOMAIN,
      op,
      requestSha256: sha256(signedRequest),
      parentPid: pid,
      nonce: resolvedNonce,
      issuedAt: now,
      expiresAt: now + ttlMs,
    }),
    'utf8',
  );
  const signature = cryptoSign(
    null,
    Buffer.concat([Buffer.from(`${PEER_AUTHORITY_V2_DOMAIN}\0`, 'utf8'), payload]),
    privateKey,
  );
  return {
    nonce: resolvedNonce,
    envelopeJson: JSON.stringify({
      signedRequest,
      authorityGrant: {
        payloadBase64: payload.toString('base64'),
        signatureBase64: signature.toString('base64'),
      },
    }),
  };
}

function defaultUnifiedRepoRoot() {
  return process.env.ISLX_CORE_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '../..');
}

export function resolveNativeSwiftEngineBinary(explicitPath = null) {
  const repoRoot = defaultUnifiedRepoRoot();
  const candidates = [
    explicitPath,
    process.env.JARGONAUT_ENGINE,
    join(repoRoot, 'engine', '.build', 'debug', 'jargonaut'),
    join(repoRoot, 'release', 'ISLX-Commercial-RC', 'macos', 'SkimpCode.app', 'Contents', 'Resources', 'engine', 'jargonaut'),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}

/**
 * Spawns the native Swift `jargonaut engine` binary for one JSON stdin/stdout request.
 * Because `spawnSync` runs directly inside the calling process, the Swift child inspects THIS
 * process's live Mach `TASK_AUDIT_TOKEN` (`getppid()`) and `SecCode` signature.
 */
export function invokeNativeSwiftEngine(
  requestOrEnvelopeJson,
  { engineBin = null, stateRoot, nodeBin = process.execPath, forgeVerifier = null } = {},
) {
  const resolvedBin = resolveNativeSwiftEngineBinary(engineBin);
  if (!resolvedBin) {
    throw new Error('Native Swift engine binary (`jargonaut`) not found.');
  }
  if (!stateRoot) {
    throw new Error('invokeNativeSwiftEngine requires an explicit stateRoot.');
  }
  const repoRoot = defaultUnifiedRepoRoot();
  const resolvedVerifier = forgeVerifier || join(repoRoot, 'forge', 'cli-bridge.mjs');
  const input =
    typeof requestOrEnvelopeJson === 'string'
      ? requestOrEnvelopeJson
      : JSON.stringify(requestOrEnvelopeJson);

  const proc = spawnSync(resolvedBin, ['engine'], {
    input,
    encoding: 'utf8',
    timeout: 90_000,
    env: {
      PATH: `${dirname(nodeBin)}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: process.env.HOME || '/var/empty',
      LC_ALL: 'C',
      ISLX_CORE_ROOT: repoRoot,
      JARGONAUT_STATE_ROOT: realpathSync(stateRoot),
      JARGONAUT_TRANSACTION_NODE: realpathSync(nodeBin),
      JARGONAUT_FORGE_VERIFIER: realpathSync(resolvedVerifier),
      JARGONAUT_ABILITY_REGISTRY: join(repoRoot, 'engine', 'scripts', 'verified-abilities', 'registry.json'),
    },
  });

  const parsed = proc.stdout && proc.stdout.trim() ? JSON.parse(proc.stdout) : { ok: false, error: proc.stderr || 'Empty engine stdout' };
  return {
    status: proc.status,
    ok: Boolean(parsed.ok),
    result: parsed.result ?? null,
    error: parsed.error ?? null,
  };
}

/**
 * Executes the complete, unmocked SkimpCode -> Native Swift `PeerAuthority` + `ForgedAbilityStore` lifecycle:
 *   1. Packages `.islx` into a unified `.jability` directory (with `.wasm` + `ProgramIR` + manifests)
 *   2. Enrolls this host process via Mach `TASK_AUDIT_TOKEN` + `SecCodeCheckValidity` (`authority.enroll`)
 *   3. Approves `scopeRoot` via signed `jargonaut.peer-authority/v2` grant (`scope.set`)
 *   4. Submits & independently verifies via `forge.submit` -> `forge.verify` (SkimpCode Challenger + Z3/cvc5 + Seatbelt + 8 faults)
 *   5. Graduates via signed single-use `forge.register` grant (`stage === "graduated"`)
 *   6. Executes `forge.run` inside Seatbelt (`0` AI calls) and verifies the Ed25519 Vault receipt chain (`vault.verify`).
 */
export async function runNativeAbilityLifecycle({
  abilityId = 'islx-wasm-kernels',
  version = '1.0.0',
  islxSource,
  decisions = {},
  scopeRoot,
  stateRoot,
  params = {},
  engineBin = null,
} = {}) {
  mkdirSync(stateRoot, { recursive: true });
  mkdirSync(scopeRoot, { recursive: true });
  const realState = realpathSync(stateRoot);
  const realScope = realpathSync(scopeRoot);

  const candidateDir = join(realState, '.candidate-pkg');
  rmSync(candidateDir, { recursive: true, force: true });

  const ownerKeys = createJargonautOwnerKeys();
  const compiledPreview = compileIslxSpec(islxSource, { decisions, filename: `${abilityId}.islx` });
  const previewPerms = deriveJargonautPermissions(compiledPreview.canonicalGraph);
  const ownerGrant = signJargonautOwnerGrant({
    abilityId,
    version,
    graphHash: compiledPreview.graphHash,
    executableIrHash: compiledPreview.executableIrHash,
    permissionsHash: previewPerms.permissionsHash,
    scopeRoot: realScope,
    privateKeyPem: ownerKeys.privateKeyPem,
  });
  const xpcTicket = issueJargonautXpcTicket({ bundleId: 'dev.islx.desktop' });

  const packaged = await packageJargonautAbility({
    abilityId,
    version,
    islxSource,
    decisions,
    outDir: candidateDir,
    ownerGrant,
    publicKeyPem: ownerKeys.publicKeyPem,
    xpcTicket,
    scopeRoot: realScope,
  });
  if (!packaged.ok) {
    throw new Error(`Failed to package SkimpCode ability: ${JSON.stringify(packaged.errors)}`);
  }

  const peerKeys = createNativePeerAuthorityKeys();
  const enrolled = invokeNativeSwiftEngine(
    { op: 'authority.enroll', publicKeyBase64: peerKeys.publicKeyBase64 },
    { engineBin, stateRoot: realState },
  );
  if (!enrolled.ok) {
    throw new Error(`Swift PeerAuthority enrollment failed: ${enrolled.error}`);
  }

  const scopeGrant = signNativeEngineRequest(peerKeys.privateKey, 'scope.set', {
    ownerApproved: true,
    root: realScope,
    protected: [],
    repositories: [],
    npm: realpathSync(process.execPath),
  });
  const scopeSet = invokeNativeSwiftEngine(scopeGrant.envelopeJson, { engineBin, stateRoot: realState });
  if (!scopeSet.ok) {
    throw new Error(`Swift scope.set failed: ${scopeSet.error}`);
  }

  const submitted = invokeNativeSwiftEngine(
    { op: 'forge.submit', candidateDir },
    { engineBin, stateRoot: realState },
  );
  if (!submitted.ok) {
    throw new Error(`Swift forge.submit failed: ${submitted.error}`);
  }
  const artifactSha256 = submitted.result.id;
  const nativeAbilityId = submitted.result.abilityId;

  const verified = invokeNativeSwiftEngine(
    { op: 'forge.verify', artifactSha256 },
    { engineBin, stateRoot: realState },
  );
  if (!verified.ok || verified.result?.stage !== 'verified') {
    throw new Error(`Swift forge.verify did not reach verified stage: ${JSON.stringify(verified)}`);
  }

  const registerGrant = signNativeEngineRequest(peerKeys.privateKey, 'forge.register', {
    ownerApproved: true,
    artifactSha256,
  });
  const graduated = invokeNativeSwiftEngine(registerGrant.envelopeJson, { engineBin, stateRoot: realState });
  if (!graduated.ok || graduated.result?.stage !== 'graduated') {
    throw new Error(`Swift forge.register failed: ${JSON.stringify(graduated)}`);
  }

  const executed = invokeNativeSwiftEngine(
    { op: 'forge.run', abilityId: nativeAbilityId, artifactSha256, params },
    { engineBin, stateRoot: realState },
  );
  if (!executed.ok) {
    throw new Error(`Swift forge.run failed: ${executed.error}`);
  }

  const vaultCheck = invokeNativeSwiftEngine({ op: 'vault.verify' }, { engineBin, stateRoot: realState });

  return {
    ok: true,
    artifactSha256,
    nativeAbilityId,
    peerTrustLabel: enrolled.result?.trust,
    enrolledSession: enrolled.result,
    verifiedStage: verified.result,
    graduatedStage: graduated.result,
    execution: executed.result,
    vaultIntegrity: vaultCheck.result,
    registerNonceUsed: registerGrant.nonce,
    registerEnvelopeForReplayTest: registerGrant.envelopeJson,
    peerKeys,
  };
}
