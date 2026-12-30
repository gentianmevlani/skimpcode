/**
 * Offline-verifiable Ed25519 Execution Receipts (`islx.execution-receipt/v1`)
 * for `@islx/sdk`.
 */

import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';

export const ISLX_SDK_API_VERSION = '1.0.0';
export const EXECUTION_RECEIPT_SCHEMA = 'islx.execution-receipt/v1';

/**
 * Deterministic canonical JSON serialization with sorted object keys.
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
 * Computes lowercase SHA-256 hex digest of a string, Buffer, or JSON-serializable value.
 */
export function sha256Hex(value) {
  const raw = typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value);
  return createHash('sha256').update(raw).digest('hex');
}

/** Largest capability output (canonical JSON characters) kept verbatim in ledger state. */
export const MAX_STORED_OUTPUT_CHARS = 16 * 1024;

/**
 * Ledger state keeps small outputs as-is. A larger one (a code graph is ~8 MB) becomes a stub with
 * its size, sha256 (equal to `sha256Hex(output)`, i.e. the receipt's outputHash), top-level keys and
 * a 512-character preview. Callers still get the full output; only what is persisted shrinks.
 */
export function boundedOutput(output) {
  const json = canonicalJson(output);
  if (json.length <= MAX_STORED_OUTPUT_CHARS) return output;
  return {
    omitted: true,
    bytes: Buffer.byteLength(json),
    sha256: createHash('sha256').update(json).digest('hex'),
    keys: output !== null && typeof output === 'object' && !Array.isArray(output) ? Object.keys(output).slice(0, 12) : null,
    preview: json.slice(0, 512),
  };
}

/** Longest stretch of digesting before other work gets a turn. */
const DIGEST_SLICE_MS = 15;
/** Deeper than this is a value that contains itself: `canonicalJson` runs out of stack on one, a loop would not end. */
const MAX_DIGEST_DEPTH = 5000;

/**
 * `sha256Hex(value)` for a value that may be megabytes (a code graph): the same digest, but the event loop runs in
 * between. `json*` describe its canonical JSON. `leafJson` writes the values that are not objects.
 */
export async function digestJson(value, leafJson = canonicalJson) {
  const hash = createHash('sha256');
  let text = '';
  let jsonLength = 0;
  let jsonBytes = 0;
  let preview = '';
  const flush = () => {
    hash.update(text);
    jsonLength += text.length;
    jsonBytes += Buffer.byteLength(text);
    if (preview.length < 512) preview = (preview + text).slice(0, 512);
    text = '';
  };
  // Pairs of [text to write first, value, CLOSE or EMPTY], last one next.
  const CLOSE = Symbol('close');
  const EMPTY = Symbol('empty');
  let depth = 0;
  const stack = [['', value]];
  let sliceEnd = performance.now() + DIGEST_SLICE_MS;
  for (let n = 1; stack.length; n += 1) {
    const [before, item] = stack.pop();
    text += before;
    if (item === CLOSE) depth -= 1;
    else if (item === EMPTY) { /* nothing to write */ }
    else if (item === null || typeof item !== 'object') text += leafJson(item);
    else if ((depth += 1) > MAX_DIGEST_DEPTH) throw new RangeError('Value is nested too deeply to digest.');
    else if (Array.isArray(item)) {
      text += '[';
      stack.push([']', CLOSE]);
      for (let i = item.length - 1; i >= 0; i -= 1) {
        // `canonicalJson` joins its items, which writes one without JSON (a function, a symbol) as nothing.
        const noJson = typeof item[i] === 'function' || typeof item[i] === 'symbol';
        stack.push([i ? ',' : '', noJson ? EMPTY : item[i]]);
      }
    } else {
      const keys = Object.keys(item).filter((k) => item[k] !== undefined).sort();
      text += '{';
      stack.push(['}', CLOSE]);
      for (let i = keys.length - 1; i >= 0; i -= 1) stack.push([`${i ? ',' : ''}${JSON.stringify(keys[i])}:`, item[keys[i]]]);
    }
    if (text.length > 65_536) flush();
    if (n % 256 === 0 && performance.now() > sliceEnd) {
      await new Promise((next) => { setImmediate(next); });
      sliceEnd = performance.now() + DIGEST_SLICE_MS;
    }
  }
  flush();
  const jsonSha256 = hash.digest('hex');
  const raw = typeof value === 'string' || Buffer.isBuffer(value);
  return { sha256: raw ? sha256Hex(value) : jsonSha256, jsonSha256, jsonLength, jsonBytes, preview };
}

/** `boundedOutput(output)` from its digest. */
function storedOutput(output, digest) {
  if (digest.jsonLength <= MAX_STORED_OUTPUT_CHARS) return output;
  return {
    omitted: true,
    bytes: digest.jsonBytes,
    sha256: digest.jsonSha256,
    keys: output !== null && typeof output === 'object' && !Array.isArray(output) ? Object.keys(output).slice(0, 12) : null,
    preview: digest.preview,
  };
}

export async function boundedOutputAsync(output) {
  return storedOutput(output, await digestJson(output));
}

/** The digests an execution receipt binds, plus what the ledger keeps of the output. */
export async function digestExecution({ inputs, output, stepOutputs }) {
  const input = await digestJson(inputs);
  const out = await digestJson(output);
  const result = await digestJson({ output: output ?? null, stepOutputs: stepOutputs ?? null });
  return { inputHash: input.sha256, outputHash: out.sha256, resultHash: result.sha256, storedOutput: storedOutput(output, out) };
}

/**
 * Normalizes or generates an Ed25519 signing key pair with PEM and keyId metadata.
 */
export function normalizeSigningKeyPair(signingKeyPair = null) {
  const pair =
    signingKeyPair && signingKeyPair.publicKey && signingKeyPair.privateKey
      ? signingKeyPair
      : generateKeyPairSync('ed25519');

  const publicKeyPem =
    typeof pair.publicKey === 'string'
      ? pair.publicKey
      : pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const keyId = pair.keyId || `islx-ed25519-${sha256Hex(publicKeyPem).slice(0, 12)}`;
  return {
    publicKey: typeof pair.publicKey === 'string' ? createPublicKey(pair.publicKey) : pair.publicKey,
    privateKey: pair.privateKey,
    publicKeyPem,
    keyId,
  };
}

/**
 * Signs an execution receipt core payload using Ed25519.
 */
export function signExecutionReceipt(corePayload, signingKeyPair) {
  const kp = normalizeSigningKeyPair(signingKeyPair);
  const issuedAt = corePayload.issuedAt || new Date().toISOString();
  const coreWithoutId = {
    schema: EXECUTION_RECEIPT_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    ...corePayload,
    issuedAt,
    // Identical outcomes at the same instant (two equal abstentions under load) must still be distinct receipts.
    nonce: corePayload.nonce || randomBytes(8).toString('hex'),
  };
  const receiptId = corePayload.receiptId || `rcpt_${sha256Hex(coreWithoutId).slice(0, 24)}`;
  const core = {
    ...coreWithoutId,
    receiptId,
  };
  const coreSha256 = sha256Hex(core);
  const signatureBase64 = sign(null, Buffer.from(canonicalJson(core), 'utf8'), kp.privateKey).toString('base64');

  return Object.freeze({
    schema: EXECUTION_RECEIPT_SCHEMA,
    apiVersion: ISLX_SDK_API_VERSION,
    receiptId,
    issuedAt,
    core: Object.freeze(core),
    coreSha256,
    signer: Object.freeze({
      algorithm: 'Ed25519',
      keyId: kp.keyId,
      publicKeyPem: kp.publicKeyPem,
    }),
    signatureBase64,
  });
}

/**
 * Verifies an `islx.execution-receipt/v1` offline without network or runtime state.
 */
export function verifyExecutionReceipt(receipt, { expectedPublicKeyPem = null, trustedPublicKeys = null } = {}) {
  if (!receipt || typeof receipt !== 'object') {
    return { valid: false, code: 'INVALID_RECEIPT_OBJECT', reason: 'Receipt must be an object.', coreSha256: null, keyId: null };
  }
  if (receipt.schema !== EXECUTION_RECEIPT_SCHEMA) {
    return { valid: false, code: 'UNSUPPORTED_RECEIPT_SCHEMA', reason: `Unsupported receipt schema "${receipt.schema}".`, coreSha256: null, keyId: null };
  }
  if (!receipt.core || typeof receipt.core !== 'object') {
    return { valid: false, code: 'MISSING_RECEIPT_CORE', reason: 'Receipt core payload is missing.', coreSha256: null, keyId: null };
  }
  if (!receipt.signatureBase64 || typeof receipt.signatureBase64 !== 'string') {
    return { valid: false, code: 'MISSING_SIGNATURE', reason: 'Receipt signatureBase64 is missing.', coreSha256: null, keyId: null };
  }

  const publicKeyPem = receipt.signer?.publicKeyPem || null;
  if (!publicKeyPem || typeof publicKeyPem !== 'string') {
    return { valid: false, code: 'MISSING_PUBLIC_KEY', reason: 'Receipt signer.publicKeyPem is missing.', coreSha256: null, keyId: null };
  }

  if (expectedPublicKeyPem && publicKeyPem !== expectedPublicKeyPem) {
    return {
      valid: false,
      code: 'UNTRUSTED_PUBLIC_KEY',
      reason: 'Receipt signer public key does not match expectedPublicKeyPem.',
      coreSha256: receipt.coreSha256 || null,
      keyId: receipt.signer?.keyId || null,
    };
  }

  if (Array.isArray(trustedPublicKeys) && trustedPublicKeys.length > 0 && !trustedPublicKeys.includes(publicKeyPem)) {
    return {
      valid: false,
      code: 'PUBLIC_KEY_NOT_IN_TRUST_SET',
      reason: 'Receipt signer public key is not in trustedPublicKeys.',
      coreSha256: receipt.coreSha256 || null,
      keyId: receipt.signer?.keyId || null,
    };
  }

  const computedCoreSha = sha256Hex(receipt.core);
  if (receipt.coreSha256 && receipt.coreSha256 !== computedCoreSha) {
    return {
      valid: false,
      code: 'CORE_HASH_MISMATCH',
      reason: 'Receipt core hash mismatch (payload tampered).',
      coreSha256: computedCoreSha,
      keyId: receipt.signer?.keyId || null,
    };
  }

  try {
    const pubKey = createPublicKey(publicKeyPem);
    const verified = verify(
      null,
      Buffer.from(canonicalJson(receipt.core), 'utf8'),
      pubKey,
      Buffer.from(receipt.signatureBase64, 'base64'),
    );
    if (!verified) {
      return {
        valid: false,
        code: 'ED25519_SIGNATURE_INVALID',
        reason: 'Ed25519 signature verification failed.',
        coreSha256: computedCoreSha,
        keyId: receipt.signer?.keyId || null,
      };
    }
    return {
      valid: true,
      code: 'VERIFIED_ED25519_RECEIPT',
      reason: null,
      coreSha256: computedCoreSha,
      keyId: receipt.signer?.keyId || null,
    };
  } catch (err) {
    return {
      valid: false,
      code: 'CRYPTO_VERIFICATION_ERROR',
      reason: err instanceof Error ? err.message : String(err),
      coreSha256: computedCoreSha,
      keyId: receipt.signer?.keyId || null,
    };
  }
}

function matchesExecutionState(runtime, core, request) {
  if (!core.executionId || !core.stateEventHash) return false;
  const target = request.targetEntity ?? ['execution', core.executionId];
  if (!Array.isArray(target) || target.length !== 2 || core.stateTargetHash !== sha256Hex(target)) return false;
  const entity = runtime.state.getEntity(...target);
  if (!entity?.state || entity.dirty || entity.updatedAtSeq !== core.stateEventSeq ||
      entity.state.executionId !== core.executionId || entity.state.inputHash !== core.inputHash ||
      entity.state.outputHash !== core.outputHash || entity.state.status !== core.status ||
      entity.state.decision !== core.decision) return false;

  // A fallback was requested for a specific capability but executed a provider.
  if (core.executionMode === 'provider_fallback') {
    return core.status === 'EXECUTED_WITH_PROVIDER_FALLBACK' && core.capabilityId === null &&
      (!request.capabilityId || request.capabilityId === core.requestedCapabilityId) &&
      entity.state.capabilityId === (core.requestedCapabilityId || 'provider.fallback');
  }
  return core.status === 'EXECUTED' && (!request.capabilityId || request.capabilityId === core.capabilityId) &&
    core.capabilityId === entity.state.capabilityId && core.capabilityVersion === entity.state.version;
}

/**
 * Verify a just-returned result against the caller's request and fresh ledger target.
 * Use a caller-chosen unique target to distinguish invocations across a trust boundary.
 * Without a target, this checks the stored execution identified by the signed receipt.
 * `digests` is `digestExecution` of this same request and result, for outputs too large to hash in one go.
 */
export function verifyExecutionResult(runtime, result, request = {}, digests = null) {
  const receipt = result?.receipt;
  const key = runtime.signingKeyPair?.publicKeyPem;
  if (!key) return { valid: false, code: 'MISSING_RUNTIME_SIGNER', reason: 'No local signer.', keyId: null, coreSha256: null };
  const check = verifyExecutionReceipt(receipt, { expectedPublicKeyPem: key });
  if (!check.valid) return check;
  const core = receipt.core;
  const authority = { ...runtime.defaultAuthority, ...request.authority };
  if (!receipt.receiptId || receipt.receiptId !== core.receiptId || check.coreSha256 !== receipt.coreSha256 ||
      core.ok !== result.ok || core.code !== result.code || core.status !== result.status ||
      core.decision !== result.decision || core.reason !== result.reason ||
      core.authorityScope !== (authority.maxScope || authority.scope || 'read_only') ||
      core.intentHash !== sha256Hex(request.intent || '') || core.inputHash !== (digests?.inputHash ?? sha256Hex(request.inputs ?? null)) ||
      core.outputHash !== (digests?.outputHash ?? sha256Hex(result.output ?? null)) ||
      core.resultHash !== (digests?.resultHash ?? sha256Hex({ output: result.output ?? null, stepOutputs: result.stepOutputs ?? null })) ||
      canonicalJson(core.metrics) !== canonicalJson(result.metrics) ||
      core.capabilityId !== (result.capability?.capabilityId ?? null) ||
      core.capabilityVersion !== (result.capability?.version ?? null) ||
      core.key !== (result.capability?.key ?? null) ||
      (result.ok && !matchesExecutionState(runtime, core, request))) {
    return { ...check, valid: false, code: 'RECEIPT_BINDING_MISMATCH', reason: 'Signed receipt does not match this execution.' };
  }
  return check;
}
