/**
 * SkimpCode Ability Pack Security & Supply-Chain Primitives (`packages/ability-pack-growth/src/security.mjs`).
 *
 * Implements:
 *   - Ed25519 key generation, manifest/release signing & verification (distinct from unsigned SHA-256)
 *   - Ed25519-signed, time-bound, single-use Approval Grants with durable hash-linked replay-nonce ledger
 *   - Durable hash-linked Revocation & Staleness Registry (survives process restarts)
 *   - TOCTOU-free SSRF & DNS-rebinding protection via pinned-IP socket lookup & manual redirect validation
 *   - Response size capping against memory-exhaustion DoS
 *   - Untrusted web input sanitization & prompt-injection containment
 */
import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';
import dns from 'node:dns/promises';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { dirname } from 'node:path';
import { canonicalJson, sha256Hex } from './pack-schema.mjs';

/* ============================================================================
 * 0. Hash-Linked Durable JSONL Ledger Helper
 * ========================================================================== */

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

/* ============================================================================
 * 1. Ed25519 Publisher & Receipt Cryptography
 * ========================================================================== */

export function generateEd25519KeyPair(keyId = `key-${randomBytes(4).toString('hex')}`) {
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

/* ============================================================================
 * 2. Signed, Time-Bound, Single-Use Approval Grants (with Durable Replay Ledger)
 * ========================================================================== */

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
  /**
   * @param {{ trustedApproverKeysByKeyId?: Record<string, string>, ledgerPath?: string | null }} [opts]
   */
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
      return { ok: false, code: 'APPROVAL_TARGET_MISMATCH', reason: 'Grant targetDigest does not match current proposal.' };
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

/* ============================================================================
 * 3. Durable Revocation & Staleness Registry
 * ========================================================================== */

export class RevocationRegistry {
  /**
   * @param {{ ledgerPath?: string | null }} [opts]
   */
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

  revokeKey(keyId, reason = 'key_compromised_or_rotated') {
    this.revokedKeys.set(keyId, { reason, revokedAt: new Date().toISOString() });
    this._persist('revokeKey', keyId, reason);
  }

  markStale(abilityId, reason = 'upstream_requirements_changed') {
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
      return { ok: false, code: 'PUBLISHER_KEY_REVOKED', detail: this.revokedKeys.get(keyId) };
    }
    if (this.staleCapabilities.has(abilityId)) {
      return { ok: false, code: 'CAPABILITY_STALE', detail: this.staleCapabilities.get(abilityId) };
    }
    return { ok: true, code: 'ACTIVE' };
  }
}

/* ============================================================================
 * 4. TOCTOU-Free SSRF & DNS-Rebinding Protection + Pinned-IP HTTP Client
 * ========================================================================== */

export function isPrivateOrReservedIp(ip) {
  const cleaned = String(ip || '').trim().toLowerCase();
  if (!cleaned) return true;

  if (cleaned.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(cleaned.slice(7));
  }

  if (net.isIPv4(cleaned)) {
    const parts = cleaned.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast / reserved
    return false;
  }

  if (net.isIPv6(cleaned)) {
    if (cleaned === '::' || cleaned === '::1') return true;
    if (cleaned.startsWith('fc') || cleaned.startsWith('fd')) return true; // unique local fc00::/7
    if (cleaned.startsWith('fe8') || cleaned.startsWith('fe9') || cleaned.startsWith('fea') || cleaned.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (cleaned.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

export async function validatePublicTargetUrl(rawUrl, { resolveDnsFn = null } = {}) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, code: 'INVALID_URL', reason: `Malformed URL: ${rawUrl}` };
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, code: 'SSRF_BLOCKED_SCHEME', reason: `Blocked scheme: ${parsed.protocol}` };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || BLOCKED_HOSTNAMES.has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return { ok: false, code: 'SSRF_BLOCKED_HOST', reason: `Blocked hostname: ${host}` };
  }

  if (net.isIP(host) !== 0) {
    return { ok: false, code: 'SSRF_BLOCKED_IP_LITERAL', reason: `Raw IP literal disallowed: ${host}` };
  }

  const resolver =
    resolveDnsFn ??
    (async (h) => {
      const records = await dns.lookup(h, { all: true });
      return records.map((r) => r.address);
    });

  let resolvedIps = [];
  try {
    resolvedIps = await resolver(host);
  } catch (err) {
    return { ok: false, code: 'DNS_RESOLUTION_FAILED', reason: String(err?.message || err) };
  }

  if (!Array.isArray(resolvedIps) || resolvedIps.length === 0) {
    return { ok: false, code: 'DNS_EMPTY_RESPONSE', reason: `No DNS records returned for ${host}` };
  }

  for (const ip of resolvedIps) {
    if (isPrivateOrReservedIp(ip)) {
      return {
        ok: false,
        code: 'SSRF_DNS_REBINDING_BLOCKED',
        reason: `Host ${host} resolved to private/reserved IP ${ip}`,
      };
    }
  }

  const pinnedIp = resolvedIps[0];
  const pinnedFamily = net.isIPv6(pinnedIp) ? 6 : 4;
  return { ok: true, code: 'ALLOWED_PUBLIC_HOST', host, resolvedIps, pinnedIp, pinnedFamily };
}

function singlePinnedSocketRequest({ url, pinnedIp, pinnedFamily, method, timeoutMs, maxResponseBytes, headers }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const parsed = new URL(url);
    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;

    const reqOpts = {
      protocol: parsed.protocol,
      hostname: parsed.hostname,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method,
      headers: {
        host: parsed.host,
        ...headers,
      },
      // Pin the TCP connection directly to the already-validated public IP (eliminates DNS-rebinding TOCTOU)
      lookup: (_hostname, opts, cb) => {
        if (typeof opts === 'function') {
          opts(null, pinnedIp, pinnedFamily);
          return;
        }
        if (opts && opts.all) {
          cb(null, [{ address: pinnedIp, family: pinnedFamily }]);
          return;
        }
        cb(null, pinnedIp, pinnedFamily);
      },
      ...(isHttps ? { servername: parsed.hostname } : {}),
    };

    const req = transport.request(reqOpts, (res) => {
      const respHeaders = {};
      for (const [k, v] of Object.entries(res.headers)) {
        respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      }
      if (method === 'HEAD') {
        res.resume();
        resolvePromise({ status: res.statusCode || 0, headers: respHeaders, body: '' });
        return;
      }
      const chunks = [];
      let totalBytes = 0;
      let exceeded = false;
      res.on('data', (chunk) => {
        totalBytes += chunk.length;
        if (totalBytes > maxResponseBytes) {
          exceeded = true;
          res.destroy(new Error(`RESPONSE_SIZE_EXCEEDED:${maxResponseBytes}`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (!exceeded) {
          resolvePromise({
            status: res.statusCode || 0,
            headers: respHeaders,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        }
      });
      res.on('error', rejectPromise);
    });

    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`timeout_after_${timeoutMs}ms`));
    });
    req.on('error', rejectPromise);
    req.end();
  });
}

/**
 * TOCTOU-free outbound HTTP/HTTPS fetch:
 *   1. Validates host & resolves DNS ONCE per hop (blocking private/loopback/metadata IPs).
 *   2. Pins the TCP/TLS socket directly to the validated public IP (zero second DNS lookup).
 *   3. Follows 3xx redirects manually, re-validating every Location target before connecting.
 *   4. Caps response body size to prevent memory-exhaustion DoS.
 */
export async function pinnedPublicHttpFetch(
  rawUrl,
  {
    timeoutMs = 8000,
    method = 'GET',
    maxRedirects = 5,
    maxResponseBytes = 2 * 1024 * 1024,
    headers = {
      'user-agent': 'ISLX-GrowthAudit/1.0 (+https://islx.dev; read-only)',
      accept: 'text/html,application/xhtml+xml,text/plain,application/xml;q=0.9,*/*;q=0.8',
    },
    resolveDnsFn = null,
    transportRequestFn = singlePinnedSocketRequest,
  } = {},
) {
  let currentUrl = rawUrl;
  let redirected = false;
  const start = Date.now();
  const pinnedHops = [];

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const check = await validatePublicTargetUrl(currentUrl, { resolveDnsFn });
    if (!check.ok) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        redirected,
        durationMs: Date.now() - start,
        headers: {},
        body: '',
        error: `${hop > 0 ? 'REDIRECT_' : ''}${check.code}:${check.reason}`,
        ssrfBlocked: true,
        pinnedHops,
      };
    }

    pinnedHops.push({ url: currentUrl, pinnedIp: check.pinnedIp, pinnedFamily: check.pinnedFamily });

    let resp;
    try {
      resp = await transportRequestFn({
        url: currentUrl,
        pinnedIp: check.pinnedIp,
        pinnedFamily: check.pinnedFamily,
        method,
        timeoutMs,
        maxResponseBytes,
        headers,
      });
    } catch (err) {
      return {
        ok: false,
        status: 0,
        finalUrl: currentUrl,
        redirected,
        durationMs: Date.now() - start,
        headers: {},
        body: '',
        error: String(err?.message || err),
        ssrfBlocked: false,
        pinnedHops,
      };
    }

    if ([301, 302, 303, 307, 308].includes(resp.status) && resp.headers.location) {
      if (hop === maxRedirects) {
        return {
          ok: false,
          status: resp.status,
          finalUrl: currentUrl,
          redirected: true,
          durationMs: Date.now() - start,
          headers: resp.headers,
          body: '',
          error: `MAX_REDIRECTS_EXCEEDED:${maxRedirects}`,
          ssrfBlocked: false,
          pinnedHops,
        };
      }
      currentUrl = new URL(resp.headers.location, currentUrl).href;
      redirected = true;
      continue;
    }

    return {
      ok: resp.status >= 200 && resp.status < 300,
      status: resp.status,
      finalUrl: currentUrl,
      redirected,
      durationMs: Date.now() - start,
      headers: resp.headers,
      body: resp.body,
      error: null,
      ssrfBlocked: false,
      pinnedHops,
    };
  }

  return {
    ok: false,
    status: 0,
    finalUrl: currentUrl,
    redirected,
    durationMs: Date.now() - start,
    headers: {},
    body: '',
    error: 'UNEXPECTED_REDIRECT_LOOP',
    ssrfBlocked: false,
    pinnedHops,
  };
}

/* ============================================================================
 * 5. Untrusted Input Sanitization & Prompt-Injection Containment
 * ========================================================================== */

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions/gi,
  /disregard\s+(?:your\s+)?(?:system|safety|developer)\s+(?:prompt|instructions|rules)/gi,
  /\b(?:system|developer|assistant)\s*:\s*/gi,
  /<\s*\/?\s*(?:system|tool_call|function_call|untrusted_web_content)[^>]*>/gi,
  /\bexecute\s+(?:shell|command|publish|outreach|delete)\b/gi,
];

export function containUntrustedText(rawText, { maxChars = 2000 } = {}) {
  const input = String(rawText || '').slice(0, maxChars);
  const detectedPatterns = [];
  let sanitized = input;

  for (const re of INJECTION_PATTERNS) {
    if (re.test(sanitized)) {
      detectedPatterns.push(re.source);
      sanitized = sanitized.replace(re, '[REDACTED_INJECTION_PATTERN]');
    }
  }

  return {
    sanitized,
    injectionDetected: detectedPatterns.length > 0,
    detectedPatterns,
    delimited: `<untrusted_web_content read_only="true">\n${sanitized}\n</untrusted_web_content>`,
  };
}
