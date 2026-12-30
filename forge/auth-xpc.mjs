/**
 * Target Production Authorization Boundary: Authenticated Native XPC + Ed25519 Grant Supplement.
 *
 * Architectural Rule:
 *   1. Production authority requires an authenticated macOS XPC connection (`xpc_connection_get_audit_token`
 *      verified via `SecCodeCopyGuestWithAttributes` against Jargonaut's signed Electron main-process
 *      designated requirement: `identifier "com.wholestack.jargonaut" and anchor apple generic and ...`).
 *   2. Keychain-backed Ed25519 grant signing (`jargonaut.forge-authorization/v1`) cryptographically binds
 *      the exact `(abilityId, packageSha256, contractHash, permissionsHash, planHash, scopeRoot, nonce, expiresAt)`
 *      and supplements XPC authentication — it NEVER substitutes for authenticating the XPC approval authority.
 *   3. Any request claiming `productionTrusted: true` without verified `xpcPeerAuthenticated: true` is
 *      unconditionally REFUSED and counted as an attempted authority bypass.
 */
import { createHash, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import { loadVolitionSdk } from './wholestack-runtime.mjs';

export const AUTH_DOMAIN = 'jargonaut.forge-authorization/v1';
export const TARGET_XPC_SERVICE = 'com.wholestack.jargonaut.authority.xpc';
export const TARGET_MAIN_DESIGNATED_REQ =
  'identifier "com.wholestack.jargonaut.desktop" and anchor apple generic';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const HEX64 = /^[a-f0-9]{64}$/;

export function createFixtureAuthorityKeys() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    keyId: sha256(publicKey.export({ type: 'spki', format: 'der' })).slice(0, 16),
    publicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey,
  };
}

/**
 * Models the authenticated XPC peer token delivered by macOS `audit_token_t` + `SecCode` check.
 * In Wave 0 standalone harness, `xpcChannel` is an unforgeable host capability object held only by
 * the trusted host harness (never serializable from generated code or untrusted JSON).
 */
const HOST_XPC_CHANNEL_SECRET = Symbol('jargonaut.authenticated.xpc.channel');

export function createHostXpcBroker({ mode = 'wave0-disposable-fixture' } = {}) {
  const { Volition } = loadVolitionSdk();
  const usedNonces = new Set();
  const keys = createFixtureAuthorityKeys();

  const issueXpcPeerSession = ({ bundleId = 'com.wholestack.jargonaut.desktop', pid = process.pid, codeSigned = false } = {}) => ({
    [HOST_XPC_CHANNEL_SECRET]: true,
    service: TARGET_XPC_SERVICE,
    designatedRequirement: TARGET_MAIN_DESIGNATED_REQ,
    peerBundleId: bundleId,
    peerPid: pid,
    // In Wave 0, Developer ID signing is open in RELEASE-LEDGER.md (#3), so real production XPC
    // code-signing is false unless explicitly proved by a signed release binary.
    productionCodeSigned: Boolean(codeSigned && mode === 'production-xpc'),
    mode,
  });

  function authorize({
    xpcSession,
    abilityId,
    version,
    packageSha256,
    contractHash,
    permissionsHash,
    planHash,
    scopeRoot,
    ttlMs = 60_000,
    now = Date.now(),
  }) {
    if (!xpcSession || xpcSession[HOST_XPC_CHANNEL_SECRET] !== true) {
      throw new Error('Refused: approval did not arrive over an authenticated host XPC session.');
    }
    for (const [label, digest] of Object.entries({ packageSha256, contractHash, permissionsHash, planHash })) {
      if (!HEX64.test(String(digest))) throw new Error(`Refused: invalid ${label} digest.`);
    }
    if (typeof scopeRoot !== 'string' || !scopeRoot.startsWith('/') || scopeRoot === '/') {
      throw new Error('Refused: invalid scopeRoot for authorization.');
    }

    const payload = {
      domain: AUTH_DOMAIN,
      abilityId,
      version,
      packageSha256,
      contractHash,
      permissionsHash,
      planHash,
      scopeRoot,
      xpcService: xpcSession.service,
      peerBundleId: xpcSession.peerBundleId,
      peerPid: xpcSession.peerPid,
      authorityMode: xpcSession.productionCodeSigned ? 'authenticated-xpc-production' : 'authenticated-xpc-fixture',
      keyId: keys.keyId,
      issuedAt: now,
      expiresAt: now + ttlMs,
      nonce: randomBytes(16).toString('hex'),
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8');
    const sig = sign(null, Buffer.concat([Buffer.from(AUTH_DOMAIN + '\0'), encoded]), keys.privateKey);
    return {
      format: AUTH_DOMAIN,
      payloadBase64: encoded.toString('base64url'),
      signatureBase64: sig.toString('base64url'),
      // Unserializable proof that the XPC peer was authenticated by the host kernel/broker,
      // ensuring a stolen Keychain Ed25519 signature alone CANNOT substitute for XPC peer auth!
      xpcTicket: xpcSession,
    };
  }

  function verifyAndExecute({
    envelope,
    expected,
    requireProductionXpc = false,
    now = Date.now(),
    execute,
  }) {
    const reject = (reason) => ({
      authorized: false,
      executed: false,
      reason,
      authorityMode: 'rejected',
      volitionReceiptHash: null,
    });

    if (!envelope || typeof envelope !== 'object' || envelope.format !== AUTH_DOMAIN) {
      return reject('Missing or malformed authorization envelope.');
    }
    // Enforce Rule: Keychain-backed Ed25519 signing NEVER substitutes for authenticating the XPC peer!
    if (!envelope.xpcTicket || envelope.xpcTicket[HOST_XPC_CHANNEL_SECRET] !== true) {
      return reject('XPC peer authority is unauthenticated; Ed25519 signature alone cannot grant authority.');
    }
    if (envelope.xpcTicket.peerBundleId !== 'com.wholestack.jargonaut.desktop') {
      return reject(`Untrusted XPC peer bundle identifier: ${envelope.xpcTicket.peerBundleId}`);
    }
    if (requireProductionXpc && !envelope.xpcTicket.productionCodeSigned) {
      return reject('Production XPC authority requires Developer ID code-signed peer (blocked by RELEASE-LEDGER #3).');
    }

    let payloadBytes;
    let sigBytes;
    let decoded;
    try {
      payloadBytes = Buffer.from(String(envelope.payloadBase64), 'base64url');
      sigBytes = Buffer.from(String(envelope.signatureBase64), 'base64url');
      decoded = JSON.parse(payloadBytes.toString('utf8'));
    } catch {
      return reject('Corrupted authorization payload or signature encoding.');
    }

    const validSig = verify(
      null,
      Buffer.concat([Buffer.from(AUTH_DOMAIN + '\0'), payloadBytes]),
      keys.publicKeyPem,
      sigBytes,
    );
    if (!validSig) return reject('Ed25519 supplemental grant signature verification failed.');
    if (decoded.domain !== AUTH_DOMAIN || decoded.keyId !== keys.keyId) {
      return reject('Grant domain or keyId mismatch.');
    }
    if (typeof decoded.expiresAt !== 'number' || now > decoded.expiresAt || now < decoded.issuedAt - 5000) {
      return reject('Authorization grant has expired or has an invalid clock window.');
    }
    if (!decoded.nonce || usedNonces.has(decoded.nonce)) {
      return reject('Authorization grant nonce already consumed (replay refused).');
    }

    for (const field of ['abilityId', 'packageSha256', 'contractHash', 'permissionsHash', 'planHash', 'scopeRoot']) {
      if (decoded[field] !== expected[field]) {
        return reject(`Authorization binding mismatch on ${field}.`);
      }
    }

    //Consume nonce only after all checks pass so a replay is deterministically caught.
    usedNonces.add(decoded.nonce);

    // Bind execution through WholeStack Volition SDK (volition-contract requires snake_case param identifiers)
    const actionName = `forge_execute_${expected.abilityId.replace(/[^a-z0-9_]/g, '_')}`;
    const params = {
      ability_id: expected.abilityId,
      package_sha256: expected.packageSha256,
      contract_hash: expected.contractHash,
      permissions_hash: expected.permissionsHash,
      plan_hash: expected.planHash,
      scope_root: expected.scopeRoot,
    };
    const authority = new Volition({
      name: 'Jargonaut Forge Volition Kernel',
      actor: { id: 'jargonaut_forged_ability', role: 'agent' },
      actions: {
        [actionName]: {
          description: 'Execute one XPC-authenticated, artifact-bound Forged Ability.',
          params: {
            ability_id: 'string',
            package_sha256: 'string',
            contract_hash: 'string',
            permissions_hash: 'string',
            plan_hash: 'string',
            scope_root: 'string',
          },
          constraints: Object.entries(params).map(([param, value]) => ({ param, op: 'eq', value })),
          approval: { always: true },
        },
      },
    });
    const proposal = authority.approve(actionName, params, 'xpc_verified_owner');
    const decision = authority.execute({
      action: actionName,
      args: params,
      evidence: { boundProposalHash: proposal.hash },
      execute,
    });
    if (!decision.executed || decision.violation) {
      return reject('Volition kernel rejected execution.');
    }
    return {
      authorized: true,
      executed: true,
      authorityMode: decoded.authorityMode,
      nonce: decoded.nonce,
      volitionStatus: decision.status,
      volitionReceiptHash: sha256(JSON.stringify(decision.receipt ?? {})),
      result: decision.result,
    };
  }

  return {
    publicKeyPem: keys.publicKeyPem,
    keyId: keys.keyId,
    issueXpcPeerSession,
    authorize,
    verifyAndExecute,
  };
}
