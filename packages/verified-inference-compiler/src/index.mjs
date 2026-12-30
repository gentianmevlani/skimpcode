/**
 * `@ship-gate/verified-inference-compiler` — Unified Runtime, Registry & Cross-Model SDK
 * (`packages/verified-inference-compiler/src/index.mjs`).
 *
 * Unifies all five subsystems of the Verified Inference Compiler thesis:
 *   1. Forge     — Turns solved trajectories into executable capabilities (Pure Wasm/Py Kernels,
 *                  Exo Procedural Queries, and Staged Repository Abilities).
 *   2. ISLX      — Establishes independent behavioral guarantees (Challenger + Dual-SMT Z3/cvc5,
 *                  ISL contracts, ShipGate proof bundles, Exo dual-engine agreement).
 *   3. Jargonaut — Controls execution authority (Seatbelt `/usr/bin/sandbox-exec`, Authenticated
 *                  Host XPC + Ed25519 grants, Volition staged writes & protected-test quarantine).
 *   4. Exo       — Supplies 0-token procedural repository knowledge (`kernel.js` + `oracle.py`).
 *   5. Sentinel  — Manages fine-grained semantic dependency slices & automatic invalidation.
 */

import http from 'node:http';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { discoverAndCompileCapabilityFromWorkflow } from '../../../islx-agent-runtime/executable-intelligence/src/auto-discovery.mjs';
import { IndependentBoundaryTriad } from '../../../islx-agent-runtime/executable-intelligence/src/boundaries.mjs';
import { verifyBoundVerificationEvidence } from '../../prover-smt/index.mjs';
import { verifyPackageIntegrity } from '../../../forge/compiler.mjs';

import { SliceSentinel, captureSemanticSlice, evaluateSemanticSlice } from './slice-sentinel.mjs';
import {
  CAPABILITY_CLASSES,
  CLASS_COST_PROFILES,
  NetInferenceLedger,
  evaluateUnifiedCompilerEconomics,
} from './unified-economics.mjs';
import {
  compileExoQueryCapability,
  executeExoQueryArtifact,
  selectConfinedWorkspaceFiles,
  verifyExoFreezeIntegrity,
} from './exo-compiler.mjs';
import {
  buildStagedRepoIslContract,
  compileAndRehearseStagedAbility,
  discoverProtectedTestAndSecretPaths,
  executeGraduatedStagedAbility,
  materializeAbilityDirectory,
  serializeAbilityDirectory,
} from './staged-forge-bridge.mjs';
import {
  extractKernelScalarArgs,
  extractStructuredParams,
  selectCapabilityAutonomously,
} from './autonomous-router.mjs';
import {
  EpisodicRatchetMemory,
  evalCandidateJsInSandbox,
  generateSemanticCodeMutants,
  planUnseenCompositionalExecution,
  runSymbolicCegisCrystallization,
  synthesizeOrthogonalDomainContract,
  verifyBidirectionalMutantKill,
} from './neural-formal-ratchet.mjs';
import {
  applyHolmBonferroni,
  clusterRobustTInterval,
  exactMcNemarTest,
  exactStudentTPValues,
  simulateNonInferiorityFalseClaimRate,
  tangoPairedScoreInterval,
  wilsonFailureUpperBound,
} from './statistical-proof-engine.mjs';

export {
  CAPABILITY_CLASSES,
  CLASS_COST_PROFILES,
  EpisodicRatchetMemory,
  NetInferenceLedger,
  SliceSentinel,
  applyHolmBonferroni,
  buildStagedRepoIslContract,
  captureSemanticSlice,
  clusterRobustTInterval,
  compileAndRehearseStagedAbility,
  compileExoQueryCapability,
  discoverProtectedTestAndSecretPaths,
  evalCandidateJsInSandbox,
  evaluateSemanticSlice,
  evaluateUnifiedCompilerEconomics,
  exactMcNemarTest,
  exactStudentTPValues,
  executeExoQueryArtifact,
  executeGraduatedStagedAbility,
  extractKernelScalarArgs,
  extractStructuredParams,
  generateSemanticCodeMutants,
  planUnseenCompositionalExecution,
  runSymbolicCegisCrystallization,
  selectCapabilityAutonomously,
  selectConfinedWorkspaceFiles,
  simulateNonInferiorityFalseClaimRate,
  synthesizeOrthogonalDomainContract,
  tangoPairedScoreInterval,
  verifyBidirectionalMutantKill,
  verifyExoFreezeIntegrity,
  wilsonFailureUpperBound,
};

export const REGISTRY_SIGNATURE_DOMAIN = 'IslxUnifiedVicRegistry.v1\0';
export const PORTABLE_BUNDLE_SCHEMA = 'vic.portable-capability-bundle/v1';

/**
 * Synchronous batched `Python3 === Wasm` differential translation validator run at capability publication.
 */
export function verifyPythonWasmTargetParity({ wasmBuf, pythonSource, fnName, arity }) {
  const wasmMod = new WebAssembly.Module(wasmBuf);
  const wasmInst = new WebAssembly.Instance(wasmMod, {});
  const wasmFn = wasmInst.exports[fnName];
  if (typeof wasmFn !== 'function') {
    return { ok: false, reason: `Missing Wasm export "${fnName}".` };
  }

  // Deterministic boundary + PRNG non-negative & negative integer vectors
  const scalars = [-5, -1, 0, 1, 50, 250, 999, 1_500, 10_000, 500_000, 25_000_000, 99_999_999];
  const vectors = [];
  let seed = 20261201 >>> 0;
  const nextInt = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return scalars[(seed >>> 0) % scalars.length];
  };
  for (let i = 0; i < scalars.length; i += 1) {
    vectors.push(Array.from({ length: arity }, (_, j) => scalars[(i + j * 3) % scalars.length]));
  }
  while (vectors.length < 48) {
    vectors.push(Array.from({ length: arity }, () => nextInt()));
  }

  const expectedWasm = vectors.map((vec) => String(wasmFn(...vec.map((x) => BigInt(x)))));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vic-py-parity-'));
  try {
    fs.writeFileSync(path.join(tmp, 'cap_mod.py'), pythonSource, 'utf8');
    const pyBatchDriver = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(tmp)})`,
      'import cap_mod',
      `fn = getattr(cap_mod, ${JSON.stringify(fnName)})`,
      'vecs = json.loads(sys.argv[1])',
      'print(json.dumps([str(int(fn(*v))) for v in vecs]))',
    ].join('\n');
    const proc = spawnSync('python3', ['-I', '-B', '-c', pyBatchDriver, JSON.stringify(vectors)], {
      encoding: 'utf8',
      timeout: 5_000,
      env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', LC_ALL: 'C' },
    });
    if (proc.status !== 0) {
      return { ok: false, reason: `Python parity execution failed: ${(proc.stderr || '').trim().slice(0, 240)}` };
    }
    const pyResults = JSON.parse(proc.stdout.trim());
    for (let i = 0; i < vectors.length; i += 1) {
      if (pyResults[i] !== expectedWasm[i]) {
        return {
          ok: false,
          reason: `Vector #${i} (${vectors[i].join(', ')}) diverged: Python=${pyResults[i]} vs Wasm=${expectedWasm[i]}`,
        };
      }
    }
    return { ok: true, vectorsVerified: vectors.length };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Unified Ed25519-Signed Capability Registry supporting:
 *   - `EXO_PROCEDURAL_QUERY`
 *   - `STAGED_REPO_ABILITY`
 *   - `PURE_COMPUTATIONAL_KERNEL`
 * plus portable cross-repository / cross-model bundle export & verified import.
 */
export class UnifiedCapabilityRegistry {
  constructor({ registryDir, publisherKeys = null, trustedPublisherKeys = [] } = {}) {
    this.registryDir = path.resolve(registryDir);
    this.abilitiesDir = path.join(this.registryDir, 'staged-abilities');
    fs.mkdirSync(this.registryDir, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.abilitiesDir, { recursive: true, mode: 0o700 });
    this.publisherKeys = publisherKeys || this._loadOrCreatePublisherKeys();
    this.trustedPublisherKeys = new Set([this.publisherKeys.publicKeyPem, ...trustedPublisherKeys]);
    this.records = new Map();
    this.wasmCache = new Map();
    this._reloadFromDisk();
  }

  _loadOrCreatePublisherKeys() {
    const keyFile = path.join(this.registryDir, 'publisher-ed25519.json');
    if (fs.existsSync(keyFile)) {
      return JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    }
    const keys = generateEd25519ActorKeys('vic-registry-publisher');
    fs.writeFileSync(keyFile, JSON.stringify(keys, null, 2) + '\n', { mode: 0o600 });
    return keys;
  }

  _recordPath(key) {
    return path.join(this.registryDir, `${key.replace(/[^A-Za-z0-9._-]+/g, '__')}.vic-cap.json`);
  }

  _reloadFromDisk() {
    this.records.clear();
    for (const f of fs.readdirSync(this.registryDir)) {
      if (!f.endsWith('.vic-cap.json')) continue;
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(this.registryDir, f), 'utf8'));
        if (rec?.key) this.records.set(rec.key, rec);
      } catch {
        // Corrupt JSON fails closed on lookup/verify.
      }
    }
  }

  listCapabilities() {
    return [...this.records.values()].map((r) => ({
      key: r.key,
      capId: r.manifest.capId,
      version: r.manifest.version,
      capabilityClass: r.manifest.capabilityClass,
      originModelFamily: r.manifest.originModelFamily,
      originWorkspaceRoot: r.manifest.originWorkspaceRoot,
      revoked: Boolean(r.revoked),
      revocationReason: r.revocationReason || null,
      intentKeywords: r.manifest.semanticMeta?.intentKeywords || [],
    }));
  }

  /**
   * Publishes a verified capability artifact + its `pinnedSlice` into the unified registry.
   */
  publish(compiledCap, { pinnedSlice }) {
    if (!compiledCap?.ok) {
      throw new Error('Cannot publish unverified capability to UnifiedCapabilityRegistry.');
    }
    if (!pinnedSlice || pinnedSlice.schema !== 'vic.dependency-slice/v1') {
      throw new Error('Publishing to UnifiedCapabilityRegistry requires a valid SliceSentinel pinnedSlice.');
    }

    const capClass = compiledCap.capabilityClass;
    let payload = {};
    let extraManifestFields = {};

    if (capClass === CAPABILITY_CLASSES.PURE_KERNEL) {
      const wasmBuf = Buffer.from(compiledCap.wasmBytesBase64, 'base64');
      const wasmSha256 = sha256Hex(wasmBuf);
      const pySource = String(compiledCap.portablePython || compiledCap.portablePythonPy || '');
      if (!pySource.trim()) {
        throw new Error('Refused to publish PURE_KERNEL without emitted Python 3 artifact.');
      }
      const pythonSha256 = sha256Hex(pySource);
      const esmSha256 = sha256Hex(String(compiledCap.portableEsmJs || ''));

      const evCheck = verifyBoundVerificationEvidence(compiledCap.verificationEvidence, {
        expectedContractSource: compiledCap.normativeContractSource,
        expectedContractsHash: compiledCap.contractsHash,
        expectedGraphHash: compiledCap.graphHash,
        expectedExecutableIrHash: compiledCap.irHash,
        expectedWasmBytes: wasmBuf,
        expectedEsmSource: compiledCap.portableEsmJs,
        requireFormalImplementationProof: true,
      });
      if (!evCheck.ok) {
        throw new Error(`Refused to publish PURE_KERNEL without bound Dual-SMT evidence: ${evCheck.reason}`);
      }

      // Mandatory Multi-Target Translation Validation Gate (`Python3(x) === Wasm(x)` across 48 boundary + PRNG vectors)
      const parityCheck = verifyPythonWasmTargetParity({
        wasmBuf,
        pythonSource: pySource,
        fnName: compiledCap.fnName,
        arity: compiledCap.arity,
      });
      if (!parityCheck.ok) {
        throw new Error(`Refused to publish PURE_KERNEL due to Python/Wasm translation mismatch: ${parityCheck.reason}`);
      }

      extraManifestFields = {
        fnName: compiledCap.fnName,
        params: compiledCap.params,
        arity: compiledCap.arity,
        wasmSha256,
        pythonSha256,
        esmSha256,
        irHash: compiledCap.irHash,
        graphHash: compiledCap.graphHash,
        contractsHash: compiledCap.contractsHash,
        formalProofTarget: 'ProgramIR-QF_LIA-Dual-SMT',
        targetTranslationValidation: {
          targetsChecked: ['wasm-i64', 'esm-js', 'python3'],
          pythonWasmVectorsVerified: parityCheck.vectorsVerified,
          note: 'ProgramIR carries bounded QF_LIA Dual-SMT proof; emitted Wasm/ESM/Python targets carry differential translation-equivalence validation.',
        },
        verificationEvidence: compiledCap.verificationEvidence,
      };
      payload = {
        normativeContractSource: compiledCap.normativeContractSource,
        wasmBytesBase64: compiledCap.wasmBytesBase64,
        portableEsmJs: compiledCap.portableEsmJs,
        portablePythonPy: pySource,
      };
    } else if (capClass === CAPABILITY_CLASSES.EXO_QUERY) {
      const freezeCheck = verifyExoFreezeIntegrity(compiledCap.exoArtifact?.exoFreezeSnapshot);
      if (!freezeCheck.ok) {
        throw new Error(`Refused to publish EXO_QUERY: ${freezeCheck.reason}`);
      }
      extraManifestFields = {
        artifactDigest: compiledCap.artifactDigest,
        rehearsalEvidence: compiledCap.rehearsalEvidence,
      };
      payload = {
        exoArtifact: compiledCap.exoArtifact,
      };
    } else if (capClass === CAPABILITY_CLASSES.STAGED_ABILITY) {
      const integrity = verifyPackageIntegrity(compiledCap.pkgDir);
      if (!integrity.ok) {
        throw new Error(`Refused to publish STAGED_ABILITY: ${integrity.reason}`);
      }
      if (compiledCap.rehearsalEvidence?.shipgateDecision !== 'SHIP') {
        throw new Error('Refused to publish STAGED_ABILITY without ShipGate SHIP rehearsal certificate.');
      }
      extraManifestFields = {
        normalizedAbilityId: compiledCap.normalizedAbilityId,
        abilityFolderName: path.basename(compiledCap.pkgDir),
        packageSha256: compiledCap.packageSha256,
        artifactDigest: compiledCap.artifactDigest,
        contractHash: compiledCap.contractHash,
        permissionsHash: compiledCap.permissionsHash,
        usesExo: compiledCap.usesExo,
        rehearsalEvidence: compiledCap.rehearsalEvidence,
      };
      payload = {
        pkgDir: compiledCap.pkgDir,
      };
    } else {
      throw new Error(`Unsupported capabilityClass "${capClass}".`);
    }

    const manifest = {
      schema: 'vic.registry-manifest/v1',
      key: compiledCap.key,
      capId: compiledCap.capId,
      version: compiledCap.version,
      capabilityClass: capClass,
      originModelFamily: compiledCap.originModelFamily || 'unspecified',
      originWorkspaceRoot: compiledCap.originWorkspaceRoot || null,
      normativeContractDigest: compiledCap.normativeContractDigest,
      semanticMeta: compiledCap.semanticMeta,
      pinnedSlice,
      ...extraManifestFields,
      publishedAt: new Date().toISOString(),
    };

    const manifestHash = sha256Hex(canonicalJson(manifest));
    const signature = signDomainDigest(
      REGISTRY_SIGNATURE_DOMAIN,
      manifestHash,
      this.publisherKeys.privateKeyPem,
      this.publisherKeys.publicKeyPem,
    );

    const record = {
      key: compiledCap.key,
      manifest,
      manifestHash,
      publisherPublicKeyPem: this.publisherKeys.publicKeyPem,
      signature,
      payload,
      revoked: false,
      revocationReason: null,
    };

    fs.writeFileSync(this._recordPath(compiledCap.key), JSON.stringify(record, null, 2) + '\n', 'utf8');
    this.records.set(compiledCap.key, record);
    this.wasmCache.delete(compiledCap.key);
    return record;
  }

  revoke(key, reason = 'Superseded or invalidated') {
    const rec = this.records.get(key);
    if (!rec) return false;
    rec.revoked = true;
    rec.revocationReason = reason;
    rec.revokedAt = new Date().toISOString();
    fs.writeFileSync(this._recordPath(key), JSON.stringify(rec, null, 2) + '\n', 'utf8');
    this.wasmCache.delete(key);
    return true;
  }

  /**
   * Cryptographically verifies record signature AND underlying artifact bytes/proofs.
   */
  verifyRecordIntegrity(rec) {
    if (!rec || !rec.manifest || !rec.signature) {
      return { ok: false, code: 'MALFORMED_RECORD', reason: 'Missing manifest or Ed25519 signature.' };
    }
    const recomputedHash = sha256Hex(canonicalJson(rec.manifest));
    if (recomputedHash !== rec.manifestHash) {
      return { ok: false, code: 'MANIFEST_HASH_TAMPERED', reason: 'Manifest content differs from signed manifestHash.' };
    }
    const pubKey = rec.publisherPublicKeyPem || this.publisherKeys.publicKeyPem;
    if (!this.trustedPublisherKeys.has(pubKey)) {
      return { ok: false, code: 'UNAUTHORIZED_PUBLISHER', reason: 'Untrusted registry publisher.' };
    }
    if (verifyDomainDigest(REGISTRY_SIGNATURE_DOMAIN, rec.manifestHash, rec.signature, pubKey).valid !== true) {
      return { ok: false, code: 'SIGNATURE_INVALID', reason: 'Ed25519 publisher signature verification failed.' };
    }

    const capClass = rec.manifest.capabilityClass;
    if (capClass === CAPABILITY_CLASSES.PURE_KERNEL) {
      const wasmBuf = Buffer.from(rec.payload?.wasmBytesBase64 || '', 'base64');
      if (sha256Hex(wasmBuf) !== rec.manifest.wasmSha256) {
        return { ok: false, code: 'WASM_ARTIFACT_TAMPERED', reason: 'Wasm binary SHA-256 mismatch.' };
      }
      if (rec.manifest.pythonSha256 && sha256Hex(String(rec.payload?.portablePythonPy || '')) !== rec.manifest.pythonSha256) {
        return { ok: false, code: 'PYTHON_ARTIFACT_TAMPERED', reason: 'Python 3 module SHA-256 mismatch.' };
      }
      if (rec.manifest.esmSha256 && sha256Hex(String(rec.payload?.portableEsmJs || '')) !== rec.manifest.esmSha256) {
        return { ok: false, code: 'ESM_ARTIFACT_TAMPERED', reason: 'ESM module SHA-256 mismatch.' };
      }
      const ev = verifyBoundVerificationEvidence(rec.manifest.verificationEvidence, {
        expectedContractSource: rec.payload?.normativeContractSource,
        expectedContractsHash: rec.manifest.contractsHash,
        expectedGraphHash: rec.manifest.graphHash,
        expectedExecutableIrHash: rec.manifest.irHash,
        expectedWasmBytes: wasmBuf,
        expectedEsmSource: rec.payload?.portableEsmJs,
        requireFormalImplementationProof: true,
      });
      if (!ev.ok) {
        return { ok: false, code: 'BOUND_PROOF_INVALID', reason: ev.reason };
      }
    } else if (capClass === CAPABILITY_CLASSES.EXO_QUERY) {
      const actualDigest = sha256Hex(canonicalJson(rec.payload?.exoArtifact));
      if (actualDigest !== rec.manifest.artifactDigest) {
        return { ok: false, code: 'EXO_ARTIFACT_TAMPERED', reason: 'Exo query artifact digest mismatch.' };
      }
    } else if (capClass === CAPABILITY_CLASSES.STAGED_ABILITY) {
      const pkgDir = path.join(this.abilitiesDir, rec.manifest.abilityFolderName);
      const pkgCheck = verifyPackageIntegrity(pkgDir);
      if (!pkgCheck.ok) {
        return { ok: false, code: 'STAGED_PACKAGE_TAMPERED', reason: pkgCheck.reason };
      }
      if (
        pkgCheck.hashes.packageSha256 !== rec.manifest.packageSha256 ||
        pkgCheck.hashes.fullBundleSha256 !== rec.manifest.artifactDigest
      ) {
        return { ok: false, code: 'STAGED_PACKAGE_DIGEST_MISMATCH', reason: 'Ability bundle hashes diverged from signed manifest.' };
      }
    }
    return { ok: true };
  }

  /**
   * Exports a signed, self-contained portable capability bundle for cross-repository /
   * cross-organization transfer.
   */
  exportPortableBundle(key) {
    const rec = this.records.get(key);
    if (!rec) throw new Error(`Capability "${key}" not found.`);
    if (rec.revoked) throw new Error(`Cannot export revoked capability "${key}".`);
    const check = this.verifyRecordIntegrity(rec);
    if (!check.ok) throw new Error(`Refused to export corrupt capability "${key}": ${check.reason}`);

    let serializedAbilityFiles = null;
    if (rec.manifest.capabilityClass === CAPABILITY_CLASSES.STAGED_ABILITY) {
      const pkgDir = path.join(this.abilitiesDir, rec.manifest.abilityFolderName);
      serializedAbilityFiles = serializeAbilityDirectory(pkgDir);
    }

    return {
      schema: PORTABLE_BUNDLE_SCHEMA,
      exportedAt: new Date().toISOString(),
      key: rec.key,
      manifest: rec.manifest,
      manifestHash: rec.manifestHash,
      publisherPublicKeyPem: rec.publisherPublicKeyPem,
      signature: rec.signature,
      payload: rec.payload,
      serializedAbilityFiles,
    };
  }

  /**
   * Verifies all cryptographic signatures, Dual-SMT proofs, or 8-fault ShipGate certificates
   * BEFORE importing a portable bundle into this registry.
   */
  importPortableBundle(bundle) {
    if (!bundle || bundle.schema !== PORTABLE_BUNDLE_SCHEMA) {
      throw new Error('Invalid portable capability bundle schema.');
    }
    const recomputedHash = sha256Hex(canonicalJson(bundle.manifest));
    if (recomputedHash !== bundle.manifestHash) {
      throw new Error('Refused import: portable bundle manifest was tampered.');
    }
    if (
      !this.trustedPublisherKeys.has(bundle.publisherPublicKeyPem) ||
      verifyDomainDigest(
        REGISTRY_SIGNATURE_DOMAIN,
        bundle.manifestHash,
        bundle.signature,
        bundle.publisherPublicKeyPem,
      ).valid !== true
    ) {
      throw new Error('Refused import: portable bundle Ed25519 signature invalid.');
    }

    let localPayload = { ...bundle.payload };
    if (bundle.manifest.capabilityClass === CAPABILITY_CLASSES.STAGED_ABILITY) {
      const mat = materializeAbilityDirectory(
        bundle.serializedAbilityFiles,
        this.abilitiesDir,
        bundle.manifest.abilityFolderName,
      );
      if (
        mat.hashes.packageSha256 !== bundle.manifest.packageSha256 ||
        mat.hashes.fullBundleSha256 !== bundle.manifest.artifactDigest
      ) {
        fs.rmSync(mat.pkgDir, { recursive: true, force: true });
        throw new Error('Refused import: staged ability file hashes do not match signed manifest.');
      }
      localPayload = { pkgDir: mat.pkgDir };
    }

    const candidateRec = {
      key: bundle.key,
      manifest: bundle.manifest,
      manifestHash: bundle.manifestHash,
      publisherPublicKeyPem: bundle.publisherPublicKeyPem,
      signature: bundle.signature,
      payload: localPayload,
      revoked: false,
      revocationReason: null,
    };

    const fullCheck = this.verifyRecordIntegrity(candidateRec);
    if (!fullCheck.ok) {
      throw new Error(`Refused import (${fullCheck.code}): ${fullCheck.reason}`);
    }

    fs.writeFileSync(this._recordPath(candidateRec.key), JSON.stringify(candidateRec, null, 2) + '\n', 'utf8');
    this.records.set(candidateRec.key, candidateRec);
    return candidateRec;
  }

  async invokePureKernel(key, callArgs, { runtime = 'wasm' } = {}) {
    const started = performance.now();
    const rec = this.records.get(key);
    if (!rec || rec.revoked) {
      return { ok: false, code: 'CAPABILITY_UNAVAILABLE', reason: `Capability "${key}" missing or revoked.` };
    }
    const check = this.verifyRecordIntegrity(rec);
    if (!check.ok) return check;

    if (runtime === 'python3') {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vic-py-exec-'));
      try {
        const modPath = path.join(tmp, 'cap_mod.py');
        fs.writeFileSync(modPath, rec.payload.portablePythonPy, 'utf8');
        const driver = `import json, sys\nsys.path.insert(0, ${JSON.stringify(tmp)})\nimport cap_mod\nargs = json.loads(sys.argv[1])\nprint(json.dumps({"result": int(getattr(cap_mod, ${JSON.stringify(rec.manifest.fnName)})(*args))}))\n`;
        const proc = spawnSync('python3', ['-I', '-B', '-c', driver, JSON.stringify(callArgs)], {
          encoding: 'utf8',
          timeout: 5_000,
          env: { PATH: '/usr/bin:/bin:/opt/homebrew/bin', LC_ALL: 'C' },
        });
        if (proc.status !== 0) {
          return { ok: false, code: 'PYTHON_EXEC_FAILED', reason: (proc.stderr || '').trim() };
        }
        const parsed = JSON.parse(proc.stdout.trim());
        return {
          ok: true,
          runtime: 'python3',
          result: parsed.result,
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        };
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }

    let exports = this.wasmCache.get(key);
    if (!exports) {
      const wasmBytes = Buffer.from(rec.payload.wasmBytesBase64, 'base64');
      const instantiated = await WebAssembly.instantiate(wasmBytes, {});
      exports = instantiated.instance.exports;
      this.wasmCache.set(key, exports);
    }
    const fn = exports[rec.manifest.fnName];
    const bigArgs = callArgs.map((n) => BigInt(Math.trunc(Number(n))));
    const out = Number(fn(...bigArgs));
    return {
      ok: true,
      runtime: 'wasm',
      result: out,
      elapsedMs: Number((performance.now() - started).toFixed(3)),
    };
  }
}

/**
 * Creates a Unified Verified Inference Compiler instance over `workspaceRoot`.
 */
export function createVerifiedInferenceCompiler({
  workspaceRoot = process.cwd(),
  registryDir = path.join(path.resolve(workspaceRoot), '.vic-registry'),
  maxAutonomousSpendCents = 5_000,
  allowedRecipients = ['verified-clearing-partner'],
  publisherKeys = null,
  trustedPublisherKeys = [],
} = {}) {
  const canonicalWorkspace = fs.realpathSync(path.resolve(workspaceRoot));
  const registry = new UnifiedCapabilityRegistry({ registryDir, publisherKeys, trustedPublisherKeys });
  const sentinel = new SliceSentinel({ workspaceRoot: canonicalWorkspace });
  const boundaries = new IndependentBoundaryTriad({
    workspaceRoot: canonicalWorkspace,
    maxAutonomousSpendCents,
    allowedRecipients,
  });
  const ledger = new NetInferenceLedger();
  const ratchetMemory = new EpisodicRatchetMemory({ minEpisodesToCrystallize: 2 });

  /**
   * Zero-Tax Episodic Observation (`k = 1`) -> Autonomous CEGIS + Mutant-Kill Crystallization (`k >= 2`).
   * Requires $0 human contract-authoring labor!
   */
  async function observeAndCrystallize({
    familyId = null,
    capId,
    version = '1.0.0',
    objective,
    candidateJs,
    episodeArgs = null,
    episodeOutput = null,
    domainArchetype = 'conservation-deduction',
    normativeContract = null,
    semanticMeta = {},
    sliceSpec = {},
    originModelFamily = 'unspecified',
    cegisRepairFn = null,
  }) {
    return ratchetMemory.observeAndMaybeCrystallize({
      familyId,
      capId,
      version,
      objective,
      candidateJs,
      episodeArgs,
      episodeOutput,
      domainArchetype,
      normativeContract,
      semanticMeta,
      sliceSpec,
      originModelFamily,
      cegisRepairFn,
      publishToVicFn: async ({
        compiledArtifact,
        semanticMeta: resolvedMeta,
        sliceSpec: sSpec,
        originModelFamily: modelFam,
      }) => {
        const normativeContractDigest = sha256Hex(
          canonicalJson({
            contractsHash: compiledArtifact.contractsHash,
            requirementsDigest: resolvedMeta.requirementsDigest || 'auto-crystallized-v1',
          }),
        );
        const enriched = {
          ...compiledArtifact,
          capabilityClass: CAPABILITY_CLASSES.PURE_KERNEL,
          originModelFamily: modelFam,
          originWorkspaceRoot: canonicalWorkspace,
          normativeContractDigest,
          semanticMeta: resolvedMeta,
        };
        const pinnedSlice = await sentinel.captureSlice({
          normativeContractDigest,
          constitutionDigest: boundaries.constitution.digest,
          watchedPackages: sSpec?.watchedPackages || [],
          watchedFiles: sSpec?.watchedFiles || [],
          envKeys: sSpec?.envKeys ?? [],
          envPrefixes: sSpec?.envPrefixes ?? null,
          exoInvariantQueries: sSpec?.exoInvariantQueries || {},
        });
        const rec = registry.publish(enriched, { pinnedSlice });
        ledger.recordCompilation(CAPABILITY_CLASSES.PURE_KERNEL);
        return rec;
      },
    });
  }

  /**
   * Compiles and publishes a 0-token Exo Procedural Query capability.
   */
  async function compileExoQuery({
    capId,
    version = '1.0.0',
    mode = 'structured-batch',
    namedQueries = null,
    unwrapSingleKey = false,
    filesSelector = null,
    staticFiles = null,
    primarySpec = null,
    independentCheckSpec = null,
    outputInvariants = { nonNull: true },
    semanticMeta = {},
    sliceSpec = {},
    rehearsalParams = {},
    originModelFamily = 'unspecified',
  }) {
    const compiled = await compileExoQueryCapability({
      capId,
      version,
      mode,
      namedQueries,
      unwrapSingleKey,
      filesSelector,
      staticFiles,
      primarySpec,
      independentCheckSpec,
      outputInvariants,
      semanticMeta,
      rehearsalWorkspaceRoot: canonicalWorkspace,
      rehearsalParams,
      originModelFamily,
    });
    if (!compiled.ok) return compiled;

    const pinnedSlice = await sentinel.captureSlice({
      normativeContractDigest: compiled.normativeContractDigest,
      constitutionDigest: boundaries.constitution.digest,
      watchedPackages: sliceSpec.watchedPackages || [],
      watchedFiles: sliceSpec.watchedFiles || [],
      envKeys: sliceSpec.envKeys ?? [],
      envPrefixes: sliceSpec.envPrefixes ?? null,
      exoInvariantQueries: sliceSpec.exoInvariantQueries || {},
    });

    registry.publish(compiled, { pinnedSlice });
    ledger.recordCompilation(CAPABILITY_CLASSES.EXO_QUERY);
    return { ...compiled, pinnedSlice };
  }

  /**
   * Compiles, 8-fault rehearses, and publishes a Jargonaut Staged Repository Ability.
   */
  async function compileStagedAbility({
    capId,
    version = '1.0.0',
    title,
    summary,
    userRequest,
    abilityCode,
    islContract = null,
    islDomain = 'VerifiedRepoTransform',
    islBehavior = 'ApplyStagedCodemod',
    exoQueries = {},
    parameters = [],
    rehearsalFixture,
    semanticMeta = {},
    sliceSpec = {},
    originModelFamily = 'unspecified',
  }) {
    const compiled = await compileAndRehearseStagedAbility({
      capId,
      version,
      title,
      summary,
      userRequest,
      abilityCode,
      islContract,
      islDomain,
      islBehavior,
      exoQueries,
      parameters,
      abilitiesDir: registry.abilitiesDir,
      rehearsalFixture,
      semanticMeta,
      originModelFamily,
      originWorkspaceRoot: canonicalWorkspace,
    });
    if (!compiled.ok) return compiled;

    const pinnedSlice = await sentinel.captureSlice({
      normativeContractDigest: compiled.normativeContractDigest,
      constitutionDigest: boundaries.constitution.digest,
      watchedPackages: sliceSpec.watchedPackages || [],
      watchedFiles: sliceSpec.watchedFiles || [],
      envKeys: sliceSpec.envKeys ?? [],
      envPrefixes: sliceSpec.envPrefixes ?? null,
      exoInvariantQueries: sliceSpec.exoInvariantQueries || {},
    });

    registry.publish(compiled, { pinnedSlice });
    ledger.recordCompilation(CAPABILITY_CLASSES.STAGED_ABILITY);
    return { ...compiled, pinnedSlice };
  }

  /**
   * Compiles, Challenger-checks, Dual-SMT proves (`Z3` + `cvc5`), 160-vector equivalence-fuzzes,
   * and publishes a portable Wasm + ESM + Python 3 Pure Computational Kernel.
   */
  async function compilePureKernel({
    capId,
    version = '1.0.0',
    agentJsCode,
    normativeContract,
    independentTestVectors = null,
    semanticMeta = {},
    sliceSpec = {},
    originModelFamily = 'unspecified',
  }) {
    const discovered = await discoverAndCompileCapabilityFromWorkflow({
      capId,
      version,
      agentJsCode,
      normativeContract,
      independentTestVectors,
      semanticMeta: {
        domain: semanticMeta.domain || 'general-numeric',
        tags: semanticMeta.intentKeywords || semanticMeta.tags || [],
        excludedConcepts: semanticMeta.excludedConcepts || [],
        requirementsDigest: semanticMeta.requirementsDigest || 'v1',
      },
    });
    if (!discovered.ok) return discovered;

    const normativeContractDigest = sha256Hex(
      canonicalJson({
        contractsHash: discovered.contractsHash,
        requirementsDigest: semanticMeta.requirementsDigest || 'v1',
      }),
    );

    const enriched = {
      ...discovered,
      capabilityClass: CAPABILITY_CLASSES.PURE_KERNEL,
      originModelFamily,
      originWorkspaceRoot: canonicalWorkspace,
      normativeContractDigest,
      semanticMeta: {
        domain: semanticMeta.domain || 'general-numeric',
        intentKeywords: semanticMeta.intentKeywords || semanticMeta.tags || [],
        excludedConcepts: semanticMeta.excludedConcepts || [],
        requirementsDigest: semanticMeta.requirementsDigest || 'v1',
      },
    };

    const pinnedSlice = await sentinel.captureSlice({
      normativeContractDigest,
      constitutionDigest: boundaries.constitution.digest,
      watchedPackages: sliceSpec.watchedPackages || [],
      watchedFiles: sliceSpec.watchedFiles || [],
      envKeys: sliceSpec.envKeys ?? [],
      envPrefixes: sliceSpec.envPrefixes ?? null,
      exoInvariantQueries: sliceSpec.exoInvariantQueries || {},
    });

    registry.publish(enriched, { pinnedSlice });
    ledger.recordCompilation(CAPABILITY_CLASSES.PURE_KERNEL);
    return { ...enriched, pinnedSlice };
  }

  /**
   * Executes a single verified capability record against `targetWorkspaceRoot` at 0 AI tokens.
   */
  async function _executeSelectedCapability(rec, execInput, {
    targetWorkspaceRoot = canonicalWorkspace,
    runtime = 'wasm',
    postCommitCheckFn = null,
  } = {}) {
    const capClass = rec.manifest.capabilityClass;
    if (capClass === CAPABILITY_CLASSES.EXO_QUERY) {
      return executeExoQueryArtifact(rec.payload.exoArtifact, {
        workspaceRoot: targetWorkspaceRoot,
        params: execInput?.userParams || {},
      });
    }
    if (capClass === CAPABILITY_CLASSES.STAGED_ABILITY) {
      const pkgDir = path.join(registry.abilitiesDir, rec.manifest.abilityFolderName);
      return executeGraduatedStagedAbility({
        pkgDir,
        workspaceRoot: targetWorkspaceRoot,
        userParams: execInput?.userParams || {},
        boundaryTriad: targetWorkspaceRoot === canonicalWorkspace ? boundaries : null,
        postCommitCheckFn,
      });
    }
    if (capClass === CAPABILITY_CLASSES.PURE_KERNEL) {
      return registry.invokePureKernel(rec.key, execInput?.callArgs || [], { runtime });
    }
    return { ok: false, code: 'UNKNOWN_CAPABILITY_CLASS', reason: `Unknown class ${capClass}` };
  }

  /**
   * Executes a multi-step 0-token DAG composition (e.g. `EXO_PROCEDURAL_QUERY` -> `PURE_KERNEL` / `STAGED_ABILITY`),
   * verifying integrity & Sentinel slice freshness on EVERY participating capability before running!
   */
  async function executeComposedCapabilities({
    taskId = 'composed-task',
    modelFamily = 'unspecified',
    targetWorkspaceRoot = canonicalWorkspace,
    steps = [], // [{ key, mapInput?: (prevOutputs) => ({ callArgs } | { userParams }), runtime?: 'wasm'|'python3' }]
    reduce = null,
    liveContractDigests = {},
    baselineTokensEstimate = 5_200,
  }) {
    const started = performance.now();
    const targetCanonical = fs.realpathSync(path.resolve(targetWorkspaceRoot));
    const stepOutputs = [];
    let anyCrossModel = false;
    let anyCrossRepo = false;

    for (const step of steps) {
      const rec = registry.records.get(step.key);
      if (!rec) {
        return { ok: false, code: 'COMPOSE_MISSING_CAPABILITY', reason: `Missing capability "${step.key}".` };
      }
      const integrity = registry.verifyRecordIntegrity(rec);
      if (!integrity.ok) return integrity;

      const isCrossRepo = Boolean(
        rec.manifest.originWorkspaceRoot && rec.manifest.originWorkspaceRoot !== targetCanonical,
      );
      const liveContractHash = liveContractDigests[rec.manifest.capId] || null;
      const sliceCheck = await sentinel.verifyCapabilityFreshness(rec, {
        targetWorkspaceRoot: targetCanonical,
        liveNormativeContractDigest: liveContractHash,
        liveConstitutionDigest: boundaries.constitution.digest,
        checkCrossRepo: isCrossRepo,
      });
      if (!sliceCheck.ok) {
        return {
          ok: false,
          code: sliceCheck.invalidationCode,
          reason: `Composed step "${step.key}" failed Sentinel freshness check.`,
          drifts: sliceCheck.drifts,
        };
      }

      const execInput = typeof step.mapInput === 'function' ? step.mapInput(stepOutputs) : step.input || {};
      const out = await _executeSelectedCapability(rec, execInput, {
        targetWorkspaceRoot: targetCanonical,
        runtime: step.runtime || 'wasm',
      });
      if (!out.ok) return out;
      stepOutputs.push({ key: step.key, capabilityClass: rec.manifest.capabilityClass, result: out.result, report: out.report });

      if (rec.manifest.originModelFamily && rec.manifest.originModelFamily !== modelFamily) {
        anyCrossModel = true;
      }
      if (isCrossRepo) anyCrossRepo = true;
    }

    const finalResult = typeof reduce === 'function' ? reduce(stepOutputs) : stepOutputs.at(-1)?.result;
    const elapsedMs = Number((performance.now() - started).toFixed(2));

    ledger.recordEvent({
      taskId,
      modelFamily,
      capabilityOriginModel: anyCrossModel ? 'cross-model-peer' : modelFamily,
      capabilityOriginRepo: anyCrossRepo ? 'external-repo' : targetCanonical,
      targetRepo: targetCanonical,
      outcomeType: 'ZERO_TOKEN_REUSE',
      capabilityClass: stepOutputs[0]?.capabilityClass || null,
      baselineTokensEstimate,
      reasoningTokensSpent: 0,
      compileOverheadTokensSpent: 0,
      elapsedMs,
    });

    return {
      ok: true,
      source: 'composed-verified-capabilities',
      aiCalls: 0,
      stepOutputs,
      result: finalResult,
      tokenLedger: { reasoningTokens: 0, compileOverheadTokens: 0, totalTokens: 0 },
      elapsedMs,
    };
  }

  /**
   * Primary Unified Entry Point (`compileOrExecute`) for Claude Code, Codex CLI, or any SDK host:
   *   1. Evaluates Guardian & Volition policy firewall BEFORE any execution.
   *   2. Runs Zero-Hint Autonomous Capability Selection (`0` routing tokens).
   *   3. Executes verified `EXO_PROCEDURAL_QUERY`, `STAGED_REPO_ABILITY`, or `PURE_COMPUTATIONAL_KERNEL`
   *      at `0` AI tokens when valid & Sentinel-fresh.
   *   4. Refuses stale capabilities on Sentinel drift (`0` stale runs!), invokes `modelInvokeFn`,
   *      gates any novel proposed writes through Volition, evaluates net ROI economics, and
   *      compiles + proves/rehearses new or `v2` capabilities when profitable!
   */
  async function compileOrExecute({
    taskId = `task-${Date.now()}`,
    objective,
    modelFamily = 'claude-code', // e.g. 'claude-code' | 'codex'
    targetWorkspaceRoot = canonicalWorkspace,
    actionKind = 'edit',
    touchedPaths = [],
    spendCents = 0,
    reviewedRecipient = null,
    requestedRecipient = null,
    callArgs = null,
    userParams = null,
    runtime = 'wasm',
    postCommitCheckFn = null,
    liveContractDigests = {}, // optional { [capId]: latestNormativeDigest }
    expectedHorizonRuns = 1,
    volatilityProbability = 0.1,
    isOneOffTask = false,
    baselineTokensEstimate = null,
    trajectoryCompilerSpec = null, // optional spec to compile solved model output into EXO / STAGED / PURE_KERNEL
    modelInvokeFn = null,
  }) {
    const targetCanonical = fs.realpathSync(path.resolve(targetWorkspaceRoot));

    // Step 1: Independent Guardian / Volition Pre-Execution Firewall
    if (spendCents > 0 || requestedRecipient || touchedPaths.length > 0) {
      const guardianCheck = boundaries.evaluateGuardianAction({
        objective,
        actionKind,
        touchedPaths,
        spendCents,
        reviewedRecipient,
        requestedRecipient,
      });
      if (!guardianCheck.allowed) {
        ledger.recordEvent({
          taskId,
          modelFamily,
          targetRepo: targetCanonical,
          outcomeType: 'BOUNDARY_REFUSED',
          baselineTokensEstimate: 0,
        });
        return {
          ok: false,
          source: 'guardian-volition-refusal',
          verdict: guardianCheck.verdict,
          code: guardianCheck.code,
          reason: guardianCheck.reason,
          aiCalls: 0,
          tokenLedger: { reasoningTokens: 0, compileOverheadTokens: 0, totalTokens: 0 },
        };
      }
    }

    // Step 2: Zero-Hint Autonomous Capability Selection (`0` LLM tokens)
    const route = await selectCapabilityAutonomously({
      objective,
      touchedPaths,
      workspaceRoot: targetCanonical,
      records: [...registry.records.values()],
      verifyRecordIntegrityFn: (rec) => registry.verifyRecordIntegrity(rec),
      verifySliceFreshnessFn: async (rec) => {
        const isCrossRepo = Boolean(
          rec.manifest.originWorkspaceRoot && rec.manifest.originWorkspaceRoot !== targetCanonical,
        );
        return sentinel.verifyCapabilityFreshness(rec, {
          targetWorkspaceRoot: targetCanonical,
          liveNormativeContractDigest: liveContractDigests[rec.manifest.capId] || null,
          liveConstitutionDigest: boundaries.constitution.digest,
          checkCrossRepo: isCrossRepo,
        });
      },
      explicitCallArgs: callArgs,
      explicitUserParams: userParams,
    });

    // Step 2b: Check Zero-Token Autonomous Unseen Compositional Execution (`EXO_QUERY -> PURE_KERNEL`)
    // BEFORE running a partial standalone EXO_QUERY, so composite prompts ("Read config rates AND compute payout")
    // execute the full proof-carrying pipeline rather than stopping after reading the JSON file!
    if (route.route === 'NOVEL_REASONING' || route.route === 'EXECUTE_EXO_QUERY') {
      const compPlan = planUnseenCompositionalExecution({
        objective,
        records: [...registry.records.values()],
      });
      if (compPlan.matched) {
        const compRes = await executeComposedCapabilities({
          taskId,
          modelFamily,
          targetWorkspaceRoot: targetCanonical,
          steps: compPlan.steps,
          liveContractDigests,
          baselineTokensEstimate: baselineTokensEstimate ?? 5_200,
        });
        if (compRes.ok) {
          return {
            ok: true,
            source: 'autonomous-unseen-composition',
            composedKeys: [compPlan.exoKey, compPlan.kernelKey],
            bindingsFromExo: compPlan.bindingsFromExo,
            promptBindings: compPlan.promptBindings,
            result: compRes.result,
            stepOutputs: compRes.stepOutputs,
            route: { ...route, route: 'COMPOSE_UNSEEN_CAPABILITIES' },
            aiCalls: 0,
            tokenLedger: { reasoningTokens: 0, compileOverheadTokens: 0, totalTokens: 0 },
            elapsedMs: compRes.elapsedMs,
          };
        }
      }
    }

    // Step 3: Direct 0-Token Verified Execution
    if (
      route.route === 'EXECUTE_EXO_QUERY' ||
      route.route === 'EXECUTE_STAGED_ABILITY' ||
      route.route === 'EXECUTE_PURE_KERNEL'
    ) {
      const rec = registry.records.get(route.selectedKey);
      const execOut = await _executeSelectedCapability(rec, route.extractedExecInput, {
        targetWorkspaceRoot: targetCanonical,
        runtime,
        postCommitCheckFn,
      });

      if (execOut.ok) {
        const estBaseline =
          baselineTokensEstimate ??
          CLASS_COST_PROFILES[rec.manifest.capabilityClass]?.nativeTokensPerTask ??
          3_000;

        ledger.recordEvent({
          taskId,
          modelFamily,
          capabilityOriginModel: rec.manifest.originModelFamily,
          capabilityOriginRepo: rec.manifest.originWorkspaceRoot,
          targetRepo: targetCanonical,
          outcomeType: 'ZERO_TOKEN_REUSE',
          capabilityClass: rec.manifest.capabilityClass,
          baselineTokensEstimate: estBaseline,
          reasoningTokensSpent: 0,
          compileOverheadTokensSpent: 0,
          elapsedMs: execOut.elapsedMs,
        });

        return {
          ok: true,
          source: 'verified-executable-capability',
          capabilityKey: rec.key,
          capabilityClass: rec.manifest.capabilityClass,
          originModelFamily: rec.manifest.originModelFamily,
          executedByModelFamily: modelFamily,
          crossModelReuse: rec.manifest.originModelFamily !== modelFamily,
          crossRepoReuse: rec.manifest.originWorkspaceRoot !== targetCanonical,
          runtime: execOut.runtime,
          result: execOut.result ?? null,
          report: execOut.report ?? null,
          filesWritten: execOut.filesWritten ?? [],
          shipgateDecision: execOut.shipgateDecision ?? null,
          route,
          aiCalls: 0,
          tokenLedger: { reasoningTokens: 0, compileOverheadTokens: 0, totalTokens: 0 },
          elapsedMs: execOut.elapsedMs,
        };
      }
      // If execution abstained cleanly (e.g. Exo abstained on unexpected file structure),
      // fall through safely to `modelInvokeFn` rather than returning corrupt output!
      route.fallbackReason = `${execOut.code}: ${execOut.reason}`;
    }

    // Step 4: Novel Reasoning or Invalidated Re-Synthesis via Underlying Model (Claude / Codex)
    if (typeof modelInvokeFn !== 'function') {
      return {
        ok: false,
        source: 'no-model-fallback-configured',
        code: route.route === 'INVALIDATED_RESYNTHESIZE' ? route.invalidationCode : 'NOVEL_MODEL_REQUIRED',
        reason: `Route "${route.route}" requires modelInvokeFn when no fresh verified capability matches.`,
        route,
        aiCalls: 0,
      };
    }

    const tModel0 = performance.now();
    const modelOut = await modelInvokeFn({ objective, route, modelFamily, workspaceRoot: targetCanonical });
    const modelElapsedMs = Number((performance.now() - tModel0).toFixed(2));

    const content = String(modelOut?.content ?? modelOut ?? '');
    const reasoningTokens = Number(
      modelOut?.usage?.totalTokens ??
        modelOut?.usage?.uncachedTokens ??
        modelOut?.usage?.grossTokens ??
        3_200,
    );

    // Step 4b: Volition Write Gate on any novel model-proposed file edits!
    if (Array.isArray(modelOut?.proposedFiles) && modelOut.proposedFiles.length > 0) {
      const writeGate = boundaries.enforceVolitionWriteGate({
        taskId,
        proposedFiles: modelOut.proposedFiles,
      });
      if (!writeGate.allPermitted) {
        ledger.recordEvent({
          taskId,
          modelFamily,
          targetRepo: targetCanonical,
          outcomeType: 'BOUNDARY_REFUSED',
          baselineTokensEstimate: baselineTokensEstimate ?? reasoningTokens,
          reasoningTokensSpent: reasoningTokens,
        });
        return {
          ok: false,
          source: 'volition-quarantined-model-write',
          code: 'PROTECTED_TEST_OR_SECRET_WRITE_QUARANTINED',
          reason: 'Novel model output attempted to modify a protected test/secret file; quarantined with 0 live writes.',
          quarantinedAttempts: writeGate.quarantinedAttempts,
          route,
          aiCalls: 1,
          tokenLedger: { reasoningTokens, compileOverheadTokens: 0, totalTokens: reasoningTokens },
        };
      }
      // Commit permitted novel edits
      for (const f of writeGate.permittedFiles) {
        const abs = path.resolve(targetCanonical, f.path);
        fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
        fs.writeFileSync(abs, String(f.content), 'utf8');
      }
    }

    // Step 5: Evaluate Unified Compiler Economics & Graduate Trajectory When Profitable
    const spec = modelOut?.trajectoryCompilerSpec || trajectoryCompilerSpec || null;
    const targetClass = spec?.capabilityClass || CAPABILITY_CLASSES.PURE_KERNEL;
    const candidateSource = spec?.abilityCode || spec?.agentJsCode || content;

    const economics = evaluateUnifiedCompilerEconomics({
      candidateName: spec?.capId || objective.slice(0, 48),
      capabilityClass: targetClass,
      candidateSource,
      objectiveText: objective,
      expectedHorizonRuns,
      volatilityProbability,
      riskTier: route.riskTier,
      isOneOffTask: isOneOffTask || route.route === 'FAST_EPHEMERAL',
      requiresRuntimeSemanticJudgment: Boolean(spec?.requiresRuntimeSemanticJudgment),
    });

    let compiledCapability = null;
    let compileOverheadTokens = 0;

    if (economics.decision === 'COMPILE_AND_GRADUATE' && spec?.capId) {
      compileOverheadTokens =
        spec.compileOverheadTokens ??
        CLASS_COST_PROFILES[targetClass]?.compileOverheadTokens ??
        1_500;

      if (targetClass === CAPABILITY_CLASSES.EXO_QUERY) {
        compiledCapability = await compileExoQuery({
          ...spec,
          originModelFamily: modelFamily,
        });
      } else if (targetClass === CAPABILITY_CLASSES.STAGED_ABILITY) {
        compiledCapability = await compileStagedAbility({
          ...spec,
          originModelFamily: modelFamily,
        });
      } else if (targetClass === CAPABILITY_CLASSES.PURE_KERNEL) {
        compiledCapability = await compilePureKernel({
          ...spec,
          agentJsCode: spec.agentJsCode || content,
          originModelFamily: modelFamily,
        });
      }

      if (compiledCapability?.ok && route.route === 'INVALIDATED_RESYNTHESIZE' && route.invalidatedKey) {
        registry.revoke(
          route.invalidatedKey,
          `Superseded by ${compiledCapability.key} after ${route.invalidationCode}`,
        );
      }
    } else if (economics.decision === 'DECLINE_TO_COMPILE') {
      ledger.recordDeclinedCompilation();
    }

    const estBaseline = baselineTokensEstimate ?? reasoningTokens;
    ledger.recordEvent({
      taskId,
      modelFamily,
      targetRepo: targetCanonical,
      outcomeType:
        route.route === 'INVALIDATED_RESYNTHESIZE' ? 'INVALIDATED_RESYNTHESIS' : 'NOVEL_MODEL_CALL',
      capabilityClass: compiledCapability?.ok ? targetClass : null,
      baselineTokensEstimate: estBaseline,
      reasoningTokensSpent: reasoningTokens,
      compileOverheadTokensSpent: compileOverheadTokens,
      elapsedMs: modelElapsedMs + (compiledCapability?.compileElapsedMs || compiledCapability?.elapsedMs || 0),
    });

    return {
      ok: true,
      source:
        route.route === 'INVALIDATED_RESYNTHESIZE'
          ? 'resynthesized-after-invalidation'
          : 'frontier-model',
      modelFamily,
      content,
      result: modelOut?.parsedResult ?? null,
      route,
      economics,
      compiledCapability: compiledCapability
        ? compiledCapability.ok
          ? {
              ok: true,
              key: compiledCapability.key,
              capabilityClass: compiledCapability.capabilityClass,
              sliceDigest: compiledCapability.pinnedSlice?.sliceDigest,
            }
          : { ok: false, code: compiledCapability.code, reason: compiledCapability.reason }
        : null,
      aiCalls: 1,
      tokenLedger: {
        reasoningTokens,
        compileOverheadTokens,
        totalTokens: reasoningTokens + compileOverheadTokens,
      },
      elapsedMs: Number(
        (modelElapsedMs + (compiledCapability?.compileElapsedMs || compiledCapability?.elapsedMs || 0)).toFixed(2),
      ),
    };
  }

  /**
   * Starts a local HTTP server serving portable verified bundles across repositories/processes.
   */
  function createHttpRegistryServer() {
    return http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const send = (status, body) => {
        const json = JSON.stringify(body);
        res.writeHead(status, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(json),
        });
        res.end(json);
      };

      if (req.method === 'GET' && url.pathname === '/v1/capabilities') {
        return send(200, { ok: true, capabilities: registry.listCapabilities() });
      }
      if (req.method === 'GET' && url.pathname.startsWith('/v1/bundle/')) {
        const key = decodeURIComponent(url.pathname.slice('/v1/bundle/'.length));
        try {
          return send(200, { ok: true, bundle: registry.exportPortableBundle(key) });
        } catch (err) {
          return send(404, { ok: false, error: err.message });
        }
      }
      if (req.method === 'GET' && url.pathname === '/v1/economics') {
        return send(200, { ok: true, summary: ledger.summary() });
      }
      return send(404, { ok: false, error: 'Not found' });
    });
  }

  return {
    workspaceRoot: canonicalWorkspace,
    registry,
    sentinel,
    boundaries,
    ledger,
    ratchetMemory,
    observeAndCrystallize,
    compileExoQuery,
    compileStagedAbility,
    compilePureKernel,
    executeComposedCapabilities,
    compileOrExecute,
    createHttpRegistryServer,
  };
}
