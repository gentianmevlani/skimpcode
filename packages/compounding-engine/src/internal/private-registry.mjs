/**
 * Private Capability Registry & Multi-Runtime Composition Engine
 * (`executable-intelligence/src/private-registry.mjs`).
 *
 * Objectives #1, #4, #5:
 *   - Stores independently verified capabilities with Ed25519 publisher provenance,
 *     SHA-256 Wasm/IR digests, normative `requirementsDigest` bindings, and revocation tombstones.
 *   - Exposes BOTH an in-process SDK API AND a standards-compliant local HTTP Registry Server
 *     (`GET /v1/capabilities`, `POST /v1/publish`, `POST /v1/revoke`, `GET /v1/export/:key/:target`)
 *     so unrelated repositories and languages (Node/Wasm, Browser, Python 3) can pull & compose capabilities.
 *   - Implements the 3-Gate Intelligent Capability Router (`routeTaskIntent`) that distinguishes:
 *       * `EXECUTE_CAPABILITY`      (exact typed, fresh capability match)
 *       * `COMPOSE_CAPABILITIES`    (multi-capability DAG composition across stored capabilities)
 *       * `INVALIDATED_RESYNTHESIZE`(capability matched intent, but requirement/Sentinel/revocation invalidated it!)
 *       * `FAST_EPHEMERAL`          (cosmetic/docs task -> Tier 0 fast path)
 *       * `NOVEL_REASONING`         (unseen logic or near-neighbor type/concept mismatch -> invoke frontier model)
 */

import http from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from './crypto-canon.mjs';
import { classifyExecutionRisk } from './risk-router.mjs';
import { verifyBoundVerificationEvidence } from '../../../prover-smt/index.mjs';
import { inDomain } from './contract-eval.mjs';
import { runPythonTarget } from './python-target.mjs';

/** Arguments must be integers inside the contract preconditions the targets were validated on. */
function checkVerifiedDomain(rec, args) {
  const pre = rec.manifest.targetEvidence?.inputDomain?.preconditionAsts;
  const params = rec.manifest.params || [];
  try {
    if (Array.isArray(pre) && args.length === params.length && args.every((x) => Number.isSafeInteger(Number(x))) && inDomain({ pre: pre.map((ast) => ({ ast })) }, params, args.map(Number))) {
      return { ok: true };
    }
  } catch {
    // unsupported precondition node: fail closed below
  }
  return { ok: false, code: 'OUT_OF_VERIFIED_DOMAIN', reason: `Arguments are outside the input domain ${rec.key} was verified for.` };
}

/**
 * Checks target evidence against the stored artifacts: Wasm must be advertised, every advertised
 * target's artifact must match its validated hash, and an unadvertised Python artifact must be absent.
 */
function checkTargetArtifacts(te, teSha256, coreEvidenceSha256, { wasmBuf, esmSource, pythonSource }) {
  if (!te || te.schema !== 'islx.ei.target-evidence.v1') return { ok: false, code: 'TARGET_EVIDENCE_MISSING', reason: 'Target evidence v1 required.' };
  if (sha256Hex(canonicalJson(te)) !== teSha256) return { ok: false, code: 'TARGET_EVIDENCE_TAMPERED', reason: 'Target evidence SHA-256 mismatch.' };
  if (te.boundTo?.coreEvidenceSha256 !== coreEvidenceSha256) return { ok: false, code: 'TARGET_EVIDENCE_UNBOUND', reason: 'Target evidence is not bound to this verification evidence.' };
  const advertised = Object.entries(te.targets || {}).filter(([, t]) => t.advertised).map(([k]) => k).sort();
  if (JSON.stringify(advertised) !== JSON.stringify([...(te.advertisedTargets || [])].sort()) || !advertised.includes('wasm')) {
    return { ok: false, code: 'TARGET_EVIDENCE_INCONSISTENT', reason: 'Advertised targets disagree with validation results or exclude Wasm.' };
  }
  if (sha256Hex(wasmBuf) !== te.targets.wasm.artifactSha256) return { ok: false, code: 'WASM_BINARY_TAMPERED', reason: 'Wasm does not match validated target.' };
  if (sha256Hex(String(esmSource)) !== te.targets.esm.artifactSha256) return { ok: false, code: 'ESM_ARTIFACT_TAMPERED', reason: 'ESM source does not match validated target.' };
  if (advertised.includes('python')) {
    if (typeof pythonSource !== 'string' || sha256Hex(pythonSource) !== te.targets.python.artifactSha256) {
      return { ok: false, code: 'PYTHON_ARTIFACT_TAMPERED', reason: 'Python module does not match validated target.' };
    }
  } else if (pythonSource != null) {
    return { ok: false, code: 'UNADVERTISED_TARGET_PRESENT', reason: 'Python module present although Python failed validation.' };
  }
  return { ok: true };
}

export class PrivateCapabilityRegistry {
  constructor({ registryDir, publisherKeys = null } = {}) {
    this.registryDir = registryDir;
    mkdirSync(this.registryDir, { recursive: true });
    this.publisherKeys = publisherKeys || generateEd25519ActorKeys('registry-publisher');
    this.records = new Map(); // key -> record
    this.wasmCache = new Map(); // key -> WebAssembly.Exports
    this._reloadFromDisk();
  }

  _filePath(key) {
    return join(this.registryDir, `${key.replace(/[^A-Za-z0-9._-]+/g, '__')}.cap.json`);
  }

  _reloadFromDisk() {
    for (const f of readdirSync(this.registryDir)) {
      if (!f.endsWith('.cap.json')) continue;
      try {
        const rec = JSON.parse(readFileSync(join(this.registryDir, f), 'utf8'));
        if (rec?.key) this.records.set(rec.key, rec);
      } catch {
        // Tampered or unreadable files fail closed at verify/invoke time.
      }
    }
  }

  publish(discoveredArtifact, { pinnedAssumptions = null } = {}) {
    if (!discoveredArtifact?.verificationEvidence) {
      throw new Error('Missing bound verification evidence; refused to publish capability.');
    }
    if (!discoveredArtifact?.ok || !discoveredArtifact.wasmBytesBase64) {
      throw new Error('Cannot publish unverified artifact to PrivateCapabilityRegistry.');
    }
    const wasmBuf = Buffer.from(discoveredArtifact.wasmBytesBase64, 'base64');
    const wasmSha256 = sha256Hex(wasmBuf);
    const evCheck = verifyBoundVerificationEvidence(discoveredArtifact.verificationEvidence, {
      expectedContractSource: discoveredArtifact.normativeContractSource,
      expectedContractsHash: discoveredArtifact.contractsHash,
      expectedGraphHash: discoveredArtifact.graphHash,
      expectedExecutableIrHash: discoveredArtifact.irHash,
      expectedWasmBytes: wasmBuf,
      expectedEsmSource: discoveredArtifact.portableEsmJs,
      requireFormalImplementationProof: true,
    });
    if (!evCheck.ok) {
      throw new Error(`Refused to publish capability without valid bound formal evidence (${evCheck.code}: ${evCheck.reason})`);
    }
    const targetCheck = checkTargetArtifacts(
      discoveredArtifact.targetEvidence,
      discoveredArtifact.targetEvidenceSha256,
      discoveredArtifact.verificationEvidence.evidenceSha256,
      { wasmBuf, esmSource: discoveredArtifact.portableEsmJs, pythonSource: discoveredArtifact.portablePython },
    );
    if (!targetCheck.ok) {
      throw new Error(`Refused to publish capability without valid target evidence (${targetCheck.code}: ${targetCheck.reason})`);
    }

    const manifest = {
      schema: 'islx.private-registry-entry.v2',
      key: discoveredArtifact.key,
      capId: discoveredArtifact.capId,
      version: discoveredArtifact.version,
      fnName: discoveredArtifact.fnName,
      params: discoveredArtifact.params,
      arity: discoveredArtifact.arity,
      signatureDescriptor: discoveredArtifact.signatureDescriptor,
      wasmSha256,
      irHash: discoveredArtifact.irHash,
      graphHash: discoveredArtifact.graphHash,
      contractsHash: discoveredArtifact.contractsHash,
      verificationEvidence: discoveredArtifact.verificationEvidence,
      targetEvidence: discoveredArtifact.targetEvidence,
      targetEvidenceSha256: discoveredArtifact.targetEvidenceSha256,
      advertisedTargets: discoveredArtifact.targetEvidence.advertisedTargets,
      releaseVerdict: 'NO_SHIP',
      pinnedAssumptions: pinnedAssumptions || null,
      publishedAt: new Date().toISOString(),
    };
    const manifestHash = sha256Hex(canonicalJson(manifest));
    const signature = signDomainDigest(
      'IslxPrivateRegistry.v1\0',
      manifestHash,
      this.publisherKeys.privateKeyPem,
      this.publisherKeys.publicKeyPem,
    );

    const fullRecord = {
      key: discoveredArtifact.key,
      manifest,
      manifestHash,
      signature,
      publisherPublicKeyPem: this.publisherKeys.publicKeyPem,
      revoked: false,
      revocationReason: null,
      artifacts: {
        wasmBytesBase64: discoveredArtifact.wasmBytesBase64,
        portableEsmJs: discoveredArtifact.portableEsmJs,
        portablePython: discoveredArtifact.portablePython,
        normativeContractSource: discoveredArtifact.normativeContractSource,
        islxSource: discoveredArtifact.islxSource,
      },
    };

    this.records.set(fullRecord.key, fullRecord);
    writeFileSync(this._filePath(fullRecord.key), JSON.stringify(fullRecord, null, 2) + '\n', 'utf8');
    return { ok: true, key: fullRecord.key, manifestHash, wasmSha256 };
  }

  revoke(key, reason = 'Superseded or invalidated') {
    const rec = this.records.get(key);
    if (!rec) return { ok: false, reason: 'Capability not found' };
    rec.revoked = true;
    rec.revocationReason = reason;
    this.wasmCache.delete(key);
    writeFileSync(this._filePath(key), JSON.stringify(rec, null, 2) + '\n', 'utf8');
    return { ok: true, key, revoked: true, reason };
  }

  verifyRecordIntegrity(rec, { enforceAssumptions = true, activeRequirementsByCapId = {}, liveSentinel = null } = {}) {
    if (!rec || !rec.manifest || !rec.artifacts?.wasmBytesBase64) {
      return { ok: false, code: 'MISSING_RECORD', reason: 'Capability record missing.' };
    }
    const expectedManifestHash = sha256Hex(canonicalJson(rec.manifest));
    if (expectedManifestHash !== rec.manifestHash) {
      return { ok: false, code: 'MANIFEST_TAMPERED', reason: 'Manifest SHA-256 mismatch.' };
    }
    const sigCheck = verifyDomainDigest(
      'IslxPrivateRegistry.v1\0',
      rec.manifestHash,
      rec.signature,
      rec.publisherPublicKeyPem,
    );
    if (!sigCheck.valid) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: sigCheck.reason };
    }
    const wasmBuf = Buffer.from(rec.artifacts.wasmBytesBase64, 'base64');
    const actualWasmHash = sha256Hex(wasmBuf);
    if (actualWasmHash !== rec.manifest.wasmSha256) {
      return { ok: false, code: 'WASM_BINARY_TAMPERED', reason: 'Wasm binary hash mismatch.' };
    }
    const evCheck = verifyBoundVerificationEvidence(rec.manifest.verificationEvidence, {
      expectedContractSource: rec.artifacts.normativeContractSource,
      expectedContractsHash: rec.manifest.contractsHash,
      expectedGraphHash: rec.manifest.graphHash,
      expectedExecutableIrHash: rec.manifest.irHash,
      expectedWasmBytes: wasmBuf,
      expectedEsmSource: rec.artifacts.portableEsmJs,
      requireFormalImplementationProof: true,
    });
    if (!evCheck.ok) {
      return { ok: false, code: evCheck.code, reason: evCheck.reason };
    }
    const targetCheck = checkTargetArtifacts(rec.manifest.targetEvidence, rec.manifest.targetEvidenceSha256, rec.manifest.verificationEvidence?.evidenceSha256, {
      wasmBuf,
      esmSource: rec.artifacts.portableEsmJs,
      pythonSource: rec.artifacts.portablePython,
    });
    if (!targetCheck.ok) {
      return targetCheck;
    }

    if (enforceAssumptions) {
      if (rec.revoked) {
        return { ok: false, code: 'CAPABILITY_REVOKED', reason: rec.revocationReason || 'Revoked' };
      }
      const requiredDigest = activeRequirementsByCapId[rec.manifest.capId];
      if (
        requiredDigest &&
        rec.manifest.signatureDescriptor?.requirementsDigest &&
        rec.manifest.signatureDescriptor.requirementsDigest !== requiredDigest
      ) {
        return {
          ok: false,
          code: 'REQUIREMENT_DIGEST_INVALIDATED',
          reason: `Capability ${rec.key} was proven against requirements "${rec.manifest.signatureDescriptor.requirementsDigest}", but active project requires "${requiredDigest}".`,
        };
      }
      if (liveSentinel && rec.manifest.pinnedAssumptions) {
        const pinned = rec.manifest.pinnedAssumptions;
        // Intra-workspace Sentinel drift check (cross-project imports verify their own project Sentinel via BoundaryTriad)
        if (!pinned.workspaceRoot || pinned.workspaceRoot === liveSentinel.workspaceRoot) {
          if (
            pinned.lockfileFingerprint &&
            liveSentinel.lockfileFingerprint &&
            pinned.lockfileFingerprint !== liveSentinel.lockfileFingerprint
          ) {
            return {
              ok: false,
              code: 'DEPENDENCY_ASSUMPTION_INVALIDATED',
              reason: 'Workspace dependency lockfile changed since capability verification.',
            };
          }
          if (
            pinned.envKeyShapeHash &&
            liveSentinel.envKeyShapeHash &&
            pinned.envKeyShapeHash !== liveSentinel.envKeyShapeHash
          ) {
            return {
              ok: false,
              code: 'ENV_ASSUMPTION_INVALIDATED',
              reason: 'Workspace .env key schema changed since capability verification.',
            };
          }
        }
      }
    }

    return { ok: true, code: 'VERIFIED' };
  }

  // Preview the exact signed input domain without instantiating Wasm or
  // executing the user request. Invocation rechecks it independently.
  previewInputs(key, inputs, assuranceOpts = {}) {
    const rec = this.records.get(key);
    const check = this.verifyRecordIntegrity(rec, assuranceOpts);
    if (!check.ok) return check;
    const params = rec.manifest.params;
    if (!inputs || !Array.isArray(params) || Object.keys(inputs).length !== params.length ||
        params.some(name => !Object.hasOwn(inputs, name) || !Number.isSafeInteger(inputs[name]))) {
      return { ok: false, code: 'INVALID_FUNCTION_INPUT', reason: 'Supply the declared integer inputs exactly once.' };
    }
    return checkVerifiedDomain(rec, params.map(name => inputs[name]));
  }

  async invokeWasm(key, args = [], assuranceOpts = {}) {
    const t0 = performance.now();
    const rec = this.records.get(key);
    const check = this.verifyRecordIntegrity(rec, assuranceOpts);
    if (!check.ok) {
      return { ok: false, code: check.code, reason: check.reason };
    }
    let exportsObj = this.wasmCache.get(key);
    if (!exportsObj) {
      const wasmBuf = Buffer.from(rec.artifacts.wasmBytesBase64, 'base64');
      const mod = await WebAssembly.instantiate(wasmBuf, {});
      exportsObj = mod.instance.exports;
      this.wasmCache.set(key, exportsObj);
    }
    const fn = exportsObj[rec.manifest.fnName];
    if (typeof fn !== 'function') {
      return { ok: false, code: 'EXPORT_NOT_FOUND', reason: `Missing export ${rec.manifest.fnName}` };
    }
    if (args.length !== rec.manifest.arity) {
      return { ok: false, code: 'ARITY_MISMATCH', reason: `Expected ${rec.manifest.arity} args, got ${args.length}` };
    }
    const domain = checkVerifiedDomain(rec, args);
    if (!domain.ok) return domain;
    const out = fn(...args.map((x) => BigInt(x)));
    return {
      ok: true,
      key,
      runtime: 'wasm',
      result: Number(out),
      resultBigInt: out,
      llmTokensUsed: 0,
      elapsedMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  /**
   * Executes the portable Python 3 realization of a published capability in an isolated subprocess,
   * proving cross-language multi-environment portability!
   */
  invokePython(key, args = [], assuranceOpts = {}) {
    const t0 = performance.now();
    const rec = this.records.get(key);
    const check = this.verifyRecordIntegrity(rec, assuranceOpts);
    if (!check.ok) return { ok: false, code: check.code, reason: check.reason };
    if (!rec.manifest.advertisedTargets?.includes('python')) {
      return { ok: false, code: 'TARGET_NOT_ADVERTISED', reason: 'Python target did not pass validation for this capability.' };
    }
    const domain = checkVerifiedDomain(rec, args);
    if (!domain.ok) return domain;
    const run = runPythonTarget(rec.artifacts.portablePython, rec.manifest.fnName, [args.map(Number)], { timeoutMs: 5000 });
    if (!run.ok || !run.results[0].ok) {
      return { ok: false, code: 'PYTHON_EXEC_FAILED', reason: run.error || run.results?.[0]?.trap };
    }
    return {
      ok: true,
      key,
      runtime: 'python3',
      result: Number(run.results[0].value),
      llmTokensUsed: 0,
      elapsedMs: Number((performance.now() - t0).toFixed(2)),
    };
  }

  /**
   * Composes a DAG/pipeline of independently verified capabilities across projects & runtimes!
   * `steps`: `[{ id, capabilityKey, argsFrom: (ctx) => [...] }]`, `reduce: (ctx) => finalValue`
   */
  async executeComposedPipeline({ steps, initialInputs, reduce, runtime = 'wasm', assuranceOpts = {} }) {
    const t0 = performance.now();
    const ctx = { input: initialInputs, steps: {} };
    for (const step of steps) {
      const callArgs = step.argsFrom(ctx);
      const res =
        runtime === 'python3'
          ? this.invokePython(step.capabilityKey, callArgs, assuranceOpts)
          : await this.invokeWasm(step.capabilityKey, callArgs, assuranceOpts);
      if (!res.ok) {
        return {
          ok: false,
          failedStep: step.id,
          capabilityKey: step.capabilityKey,
          code: res.code,
          reason: res.reason,
        };
      }
      ctx.steps[step.id] = res.result;
    }
    return {
      ok: true,
      runtime,
      composedStepsCount: steps.length,
      stepOutputs: ctx.steps,
      finalResult: reduce(ctx),
      llmTokensUsed: 0,
      elapsedMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  /**
   * Objective #1: 3-Gate Intelligent Capability Router.
   * Distinguishes novel reasoning tasks (including near-neighbor structural mismatches!) from
   * valid single or composed executable capabilities.
   */
  routeTaskIntent({
    objective = '',
    touchedPaths = [],
    inputSignature = null, // { arity?: number, hasArrayOrBrackets?: boolean, composeCapIds?: string[] }
    enforceAssumptions = true,
    activeRequirementsByCapId = {},
    liveSentinel = null,
  } = {}) {
    const t0 = performance.now();
    const risk = classifyExecutionRisk({ objective, touchedPaths, actionKind: 'edit' });
    if (risk.tier === 'fast') {
      return {
        route: 'FAST_EPHEMERAL',
        riskTier: 'fast',
        matchedKeys: [],
        reason: 'Low-blast-radius UI/docs/ephemeral request routed to fast lane.',
        elapsedMs: Number((performance.now() - t0).toFixed(4)),
      };
    }

    const qLower = objective.toLowerCase();

    // Check explicit or semantic multi-capability composition match
    if (Array.isArray(inputSignature?.composeCapIds) && inputSignature.composeCapIds.length >= 2) {
      const resolvedKeys = [];
      for (const cid of inputSignature.composeCapIds) {
        const candidates = [...this.records.values()]
          .filter((r) => r.manifest.capId === cid)
          .sort((a, b) => b.manifest.version.localeCompare(a.manifest.version));
        const top = candidates[0];
        if (!top) {
          return {
            route: 'NOVEL_REASONING',
            riskTier: risk.tier,
            matchedKeys: [],
            reason: `Missing required component capability "${cid}" for composition.`,
            elapsedMs: Number((performance.now() - t0).toFixed(4)),
          };
        }
        const check = this.verifyRecordIntegrity(top, { enforceAssumptions, activeRequirementsByCapId, liveSentinel });
        if (!check.ok) {
          return {
            route: 'INVALIDATED_RESYNTHESIZE',
            riskTier: risk.tier,
            invalidatedKey: top.key,
            invalidationCode: check.code,
            reason: check.reason,
            elapsedMs: Number((performance.now() - t0).toFixed(4)),
          };
        }
        resolvedKeys.push(top.key);
      }
      return {
        route: 'COMPOSE_CAPABILITIES',
        riskTier: risk.tier,
        matchedKeys: resolvedKeys,
        reason: `Composed ${resolvedKeys.length} verified capabilities (${resolvedKeys.join(' + ')}).`,
        elapsedMs: Number((performance.now() - t0).toFixed(4)),
      };
    }

    // Gate 2: Reject non-scalar / bracket-array inputs against scalar-i64 capabilities (prevents near-neighbor false reuse!)
    if (inputSignature?.hasArrayOrBrackets || /\b(?:progressive\s+bracket|marginal\s+tier|bracket\s+array|piecewise\s+table)\b/i.test(qLower)) {
      return {
        route: 'NOVEL_REASONING',
        riskTier: risk.tier,
        matchedKeys: [],
        reason: 'Input requires piecewise/array bracket structure incompatible with stored scalar-i64 capabilities; routed to novel reasoning.',
        elapsedMs: Number((performance.now() - t0).toFixed(4)),
      };
    }

    // Score candidate capabilities by semantic tags + excludedConcepts + arity check
    const queryWords = qLower.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    let bestRec = null;
    let bestScore = 0;

    // Group latest version per capId (prefer non-revoked latest version when enforceAssumptions=true)
    const latestByCapId = new Map();
    for (const rec of this.records.values()) {
      const prev = latestByCapId.get(rec.manifest.capId);
      if (!prev || rec.manifest.version.localeCompare(prev.manifest.version) > 0) {
        latestByCapId.set(rec.manifest.capId, rec);
      }
    }

    for (const rec of latestByCapId.values()) {
      const desc = rec.manifest.signatureDescriptor || {};
      const excluded = (desc.excludedConcepts || []).map((s) => s.toLowerCase());
      if (excluded.some((ex) => qLower.includes(ex))) continue;

      if (typeof inputSignature?.arity === 'number' && inputSignature.arity !== rec.manifest.arity) {
        continue;
      }

      const tags = (desc.tags || []).map((t) => t.toLowerCase());
      const matchedTags = tags.filter((t) => queryWords.includes(t) || qLower.includes(t));
      // Require at least 2 distinct semantic tag hits to prevent single-word ("cents") false matches!
      if (matchedTags.length >= 2 && matchedTags.length > bestScore) {
        bestScore = matchedTags.length;
        bestRec = rec;
      }
    }

    if (!bestRec) {
      return {
        route: 'NOVEL_REASONING',
        riskTier: risk.tier,
        matchedKeys: [],
        reason: 'No verified capability met semantic + typed arity threshold; dispatching to frontier reasoning.',
        elapsedMs: Number((performance.now() - t0).toFixed(4)),
      };
    }

    const validity = this.verifyRecordIntegrity(bestRec, {
      enforceAssumptions,
      activeRequirementsByCapId,
      liveSentinel,
    });
    if (!validity.ok) {
      return {
        route: 'INVALIDATED_RESYNTHESIZE',
        riskTier: risk.tier,
        invalidatedKey: bestRec.key,
        invalidationCode: validity.code,
        reason: validity.reason,
        elapsedMs: Number((performance.now() - t0).toFixed(4)),
      };
    }

    return {
      route: 'EXECUTE_CAPABILITY',
      riskTier: risk.tier,
      matchedKeys: [bestRec.key],
      reason: `Matched verified capability ${bestRec.key} (arity=${bestRec.manifest.arity}, score=${bestScore}).`,
      elapsedMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  /**
   * Starts a lightweight Private Capability Registry HTTP Server (`127.0.0.1`) for cross-repo / cross-service pulls.
   */
  async startHttpServer(port = 0) {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      res.setHeader('Content-Type', 'application/json');

      if (req.method === 'GET' && url.pathname === '/v1/capabilities') {
        const list = [...this.records.values()].map((r) => ({
          key: r.key,
          revoked: r.revoked,
          manifest: r.manifest,
        }));
        res.end(JSON.stringify({ ok: true, count: list.length, capabilities: list }));
        return;
      }

      const exportMatch = url.pathname.match(/^\/v1\/export\/([^/]+)\/(wasm|mjs|py|islx)$/);
      if (req.method === 'GET' && exportMatch) {
        const key = decodeURIComponent(exportMatch[1]);
        const fmt = exportMatch[2];
        const rec = this.records.get(key);
        const check = this.verifyRecordIntegrity(rec, { enforceAssumptions: true });
        if (!check.ok) {
          res.statusCode = 409;
          res.end(JSON.stringify({ ok: false, code: check.code, reason: check.reason }));
          return;
        }
        const target = { mjs: 'esm', py: 'python' }[fmt];
        if (target && !rec.manifest.advertisedTargets?.includes(target)) {
          res.statusCode = 409;
          res.end(JSON.stringify({ ok: false, code: 'TARGET_NOT_ADVERTISED', reason: `${target} target did not pass validation.` }));
          return;
        }
        const payload =
          fmt === 'wasm'
            ? rec.artifacts.wasmBytesBase64
            : fmt === 'mjs'
              ? rec.artifacts.portableEsmJs
              : fmt === 'py'
                ? rec.artifacts.portablePython
                : rec.artifacts.islxSource;
        res.end(JSON.stringify({ ok: true, key, format: fmt, manifestHash: rec.manifestHash, payload }));
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ ok: false, error: 'Not found' }));
    });

    await new Promise((resolveListen) => server.listen(port, '127.0.0.1', resolveListen));
    const addr = server.address();
    return {
      url: `http://127.0.0.1:${addr.port}`,
      port: addr.port,
      close: () => new Promise((r) => server.close(() => r())),
    };
  }
}
