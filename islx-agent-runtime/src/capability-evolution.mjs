/**
 * SkimpCode Capability Evolution & Compositional Proof Reuse (`src/capability-evolution.mjs`).
 *
 * Turns solved agent tasks into permanent, verified, 0-token organizational capabilities:
 *   1. Compiles `.islx` -> checks Compositional Proof Cache (`contractsHash + irHash`) ->
 *      runs Challenger (100% kill rate) + Z3/cvc5 Dual-SMT (`PROVEN_DUAL_SMT`).
 *   2. Seals HMAC-authenticated `.islxpkg` (`islxpkg/v1`) envelopes and compiles native
 *      W3C `.wasm` / Reference Kernel instances for sub-millisecond 0-token execution.
 *   3. Rejects any tampered or unverified capability (`CAPABILITY_TAMPERED`) fail-closed.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sha256Hex } from './crypto-canon.mjs';

export const ISLX_CORE_ROOT =
  process.env.ISLX_CORE_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '../..');

let upstreamPromise = null;
export function loadIslxPackages() {
  if (!upstreamPromise) {
    upstreamPromise = (async () => {
      const imp = (pkg) => import(pathToFileURL(join(ISLX_CORE_ROOT, 'packages', pkg, 'index.mjs')).href);
      const [core, kernel, forge, proverSmt, codegenWasm, lens, absorb, integrations] = await Promise.all([
        imp('core'),
        imp('kernel'),
        imp('forge'),
        imp('prover-smt'),
        imp('codegen-wasm'),
        imp('lens'),
        imp('absorb'),
        imp('integrations'),
      ]);
      if (typeof core.ensureKernelLoaded === 'function') {
        await core.ensureKernelLoaded();
      }
      return { core, kernel, forge, proverSmt, codegenWasm, lens, absorb, integrations };
    })();
  }
  return upstreamPromise;
}

export class CapabilityEvolutionStore {
  constructor({ storeDir }) {
    this.storeDir = storeDir;
    mkdirSync(this.storeDir, { recursive: true });
    this.compositionalCache = new Map(); // compositeKey -> cached proof summary
    this.envelopes = new Map(); // `${capId}@${version}` -> envelope
    this.executors = new Map(); // `${capId}@${version}` -> { wasmExports, kernelInst }
    this.tagsByCap = new Map(); // `${capId}@${version}` -> string[]
    this._loadPersistedEnvelopes();
  }

  _loadPersistedEnvelopes() {
    for (const name of readdirSync(this.storeDir)) {
      if (!name.endsWith('.islxpkg.json')) continue;
      try {
        const raw = JSON.parse(readFileSync(join(this.storeDir, name), 'utf8'));
        if (raw?.envelope && raw?.key) {
          this.envelopes.set(raw.key, raw.envelope);
          if (Array.isArray(raw.tags)) this.tagsByCap.set(raw.key, raw.tags);
          if (raw.compositionalKey && raw.proofRecord) {
            this.compositionalCache.set(raw.compositionalKey, raw.proofRecord);
          }
        }
      } catch {
        // Ignore corrupt scratch files; verification happens strictly at link/invoke time.
      }
    }
  }

  /**
   * Promotes a candidate `.islx` module into a permanent reusable `.islxpkg` capability,
   * using compositional hashing (`contractsHash + irHash`) to skip redundant SMT solver runs
   * when normative + executable semantics are unchanged.
   */
  async promoteCapability({
    capId,
    version = '1.0.0',
    islxSource,
    decisions = {},
    tags = [],
  }) {
    const t0 = performance.now();
    const { core, kernel, forge, proverSmt, codegenWasm } = await loadIslxPackages();

    const compiled = core.compileIslxSpec(islxSource, {
      decisions,
      filename: `${capId.replace(/\//g, '_')}.islx`,
    });
    if (!compiled.ok || !compiled.canonicalGraph) {
      return {
        ok: false,
        code: 'COMPILE_FAILED',
        errors: compiled.errors || ['Failed to compile candidate capability.'],
      };
    }
    if (!compiled.allDecisionsResolved) {
      return {
        ok: false,
        code: 'DECISIONS_REQUIRED',
        unresolvedHazards: compiled.unresolvedHazards,
      };
    }

    const programIr =
      compiled.executableIr ||
      compiled.canonicalGraph.semantic?.executableIr ||
      kernel.compileExecutableIslx(islxSource, {
        domain: compiled.canonicalGraph.semantic?.domain,
        declaredEffects: compiled.canonicalGraph.semantic?.effects || [],
      }).programIr;

    if (!programIr) {
      return { ok: false, code: 'MISSING_EXECUTABLE_PLANE', errors: ['Capability requires an implementation { ... } block.'] };
    }

    const contractsHash = compiled.canonicalGraph.normative?.contractsHash || compiled.graphHash;
    const irHash = programIr.irHash || compiled.canonicalGraph.semantic?.executableIrHash || sha256Hex(programIr);
    const compositionalKey = `${contractsHash}:${irHash}`;

    let challengerReport;
    let smtReport;
    let compositionalCacheHit = false;

    if (this.compositionalCache.has(compositionalKey)) {
      const cached = this.compositionalCache.get(compositionalKey);
      challengerReport = cached.challengerReport;
      smtReport = cached.smtReport;
      compositionalCacheHit = true;
    } else {
      challengerReport = core.runChallenger(compiled.canonicalGraph);
      if (!challengerReport.passed) {
        return {
          ok: false,
          code: 'CHALLENGER_REJECTED',
          loopholes: challengerReport.loopholesFound,
        };
      }
      smtReport = await proverSmt.proveIslxGraphSmt(compiled.canonicalGraph, { timeoutMs: 5000 });
      if (
        !smtReport.ok ||
        smtReport.tier !== 'PROVEN_DUAL_SMT' ||
        smtReport.implementationProven !== true ||
        smtReport.verificationClass !== 'FORMAL_IMPLEMENTATION_AND_CONTRACT_PROVEN'
      ) {
        return {
          ok: false,
          code: 'DUAL_SMT_REJECTED',
          tier: smtReport.tier,
          verificationClass: smtReport.verificationClass,
          falsified: smtReport.obligations?.filter((o) => o.tier === 'FALSIFIED_SMT') || [],
        };
      }
      this.compositionalCache.set(compositionalKey, { challengerReport, smtReport });
    }

    const evidenceSummary = {
      passed: true,
      suite: 'islx-capability-evolution-v2',
      smtTier: smtReport.tier,
      verificationClass: smtReport.verificationClass,
      implementationProven: smtReport.implementationProven === true,
      provenObligations: smtReport.provenCount,
      totalObligations: smtReport.totalObligations,
      compositionalCacheHit,
    };

    const builtEnv = forge.buildCapabilityEnvelope({
      capId,
      version,
      islxSource,
      decisions,
      challengerReport,
      formalSmtReport: smtReport,
      evidenceSummary,
      keywords: tags,
    });
    if (!builtEnv.ok || !builtEnv.envelope) {
      return {
        ok: false,
        code: builtEnv.code || 'ENVELOPE_BUILD_FAILED',
        errors: builtEnv.errors || [],
      };
    }
    const envelope = builtEnv.envelope;

    // Compile fast Wasm path if pure numeric i64, plus fallback Reference Kernel
    const wasmAttempt = await codegenWasm.compileIrToWasm(programIr);
    const kernelInst = kernel.createKernelInstance(programIr);
    const key = `${capId}@${version}`;

    this.envelopes.set(key, envelope);
    this.tagsByCap.set(key, tags);
    this.executors.set(key, {
      wasmExports: wasmAttempt.ok && wasmAttempt.valid ? wasmAttempt.exports : null,
      wasmBytesLength: wasmAttempt.wasmBytes?.length ?? 0,
      kernelInst,
      programIr,
    });

    const safeFile = `${key.replace(/[^a-zA-Z0-9._-]+/g, '_')}.islxpkg.json`;
    writeFileSync(
      join(this.storeDir, safeFile),
      JSON.stringify(
        {
          key,
          tags,
          compositionalKey,
          proofRecord: { challengerReport, smtReport },
          envelope,
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );

    return {
      ok: true,
      key,
      capId,
      version,
      compositionalCacheHit,
      graphHash: compiled.graphHash,
      irHash,
      wasmAccelerated: Boolean(wasmAttempt.ok && wasmAttempt.valid),
      wasmBytesLength: wasmAttempt.wasmBytes?.length ?? 0,
      exportedFunctions: envelope.exportedFunctions || programIr.functions.filter((f) => f.exported).map((f) => f.name),
      provenObligations: smtReport.provenCount,
      elapsedMs: Math.round((performance.now() - t0) * 100) / 100,
      envelope,
    };
  }

  /**
   * Searches promoted capabilities matching a task description or domain keyword.
   */
  discoverCapabilities(query = '') {
    const q = query.toLowerCase();
    const tokens = q.split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
    const matches = [];
    for (const [key, env] of this.envelopes.entries()) {
      const tags = this.tagsByCap.get(key) || [];
      const fnNames = (env.exportedFunctions || []).map((f) => (typeof f === 'string' ? f : f.name));
      const haystack = `${key} ${tags.join(' ')} ${fnNames.join(' ')}`.toLowerCase();
      const score = tokens.length === 0 ? 1 : tokens.filter((t) => haystack.includes(t)).length;
      if (score > 0) {
        matches.push({
          key,
          capId: env.manifest?.capId ?? key.split('@')[0],
          version: env.manifest?.version ?? '1.0.0',
          exportedFunctions: fnNames,
          irHash: env.irHash,
          tags,
          score,
        });
      }
    }
    return matches.sort((a, b) => b.score - a.score);
  }

  /**
   * Verifies an envelope's cryptographic integrity and executes an exported function
   * at 0 LLM tokens (<1ms on Wasm/Kernel).
   */
  async invokeVerifiedCapability(keyOrEnvelope, fnName, args = []) {
    const t0 = performance.now();
    const { forge, kernel, codegenWasm } = await loadIslxPackages();

    const envelope =
      typeof keyOrEnvelope === 'string' ? this.envelopes.get(keyOrEnvelope) : keyOrEnvelope;
    if (!envelope) {
      return { ok: false, code: 'CAPABILITY_NOT_FOUND', reason: `Unknown capability: ${String(keyOrEnvelope)}` };
    }

    const verification = forge.verifyCapabilityEnvelope(envelope);
    if (!verification.ok) {
      return {
        ok: false,
        code: verification.errors?.[0]?.code || 'CAPABILITY_TAMPERED',
        errors: verification.errors,
      };
    }

    const cacheKey = `${envelope.manifest?.capId}@${envelope.manifest?.version}`;
    let exec = this.executors.get(cacheKey);
    if (!exec) {
      const wasmAttempt = await codegenWasm.compileIrToWasm(envelope.programIr);
      exec = {
        wasmExports: wasmAttempt.ok && wasmAttempt.valid ? wasmAttempt.exports : null,
        kernelInst: kernel.createKernelInstance(envelope.programIr),
        programIr: envelope.programIr,
      };
      this.executors.set(cacheKey, exec);
    }

    let output;
    let engineUsed = 'kernel';
    if (
      exec.wasmExports &&
      typeof exec.wasmExports[fnName] === 'function' &&
      Array.isArray(args) &&
      args.every((a) => typeof a === 'bigint' || typeof a === 'number')
    ) {
      engineUsed = 'wasm';
      output = exec.wasmExports[fnName](...args.map((a) => BigInt(a)));
    } else if (Array.isArray(args)) {
      output = await exec.kernelInst.callArgs(fnName, args);
    } else {
      output = await exec.kernelInst.call(fnName, args);
    }

    return {
      ok: true,
      capability: cacheKey,
      fnName,
      engineUsed,
      llmTokensUsed: 0,
      elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
      result: output,
    };
  }

  getCapabilityDigestsMap() {
    const out = {};
    for (const [key, env] of this.envelopes.entries()) {
      out[key] = env.irHash || env.graphHash;
    }
    return out;
  }
}
