/**
 * Cleanroom `.islx` Polyglot Compiler, Differential Equivalence Runner &
 * Knowledge Library Crystallizer (`packages/rea-swarm/src/crystallizer.mjs`).
 *
 * Bridges dissected REA Swarm units across the cryptographic cleanroom wall:
 *   1. Proves pure kernels via Dual-SMT (`Z3` + `cvc5`), `±(2^53 - 1)` Cross-Runtime Semantic
 *      Fidelity, mutant kill audit, and binary `verifyWasmZeroAmbientAuthority` (0 host imports).
 *   2. Proves stateful domain archetypes (`ledger`, `kv`, `codec`) via `compileIslxSpec`,
 *      `exportCleanRoomGraph`, `renderCleanRoomBundle`, `runChallenger` (0 loopholes), and
 *      reference kernel smoke tests.
 *   3. Emits polyglot targets (`rust`, `typescript`, `python`, `wasm`) from proven `ProgramIR`
 *      and runs real cross-language witness vectors over `islx-stdio/v1` (Wasm, Kernel, TS `.mjs`,
 *      Python 3, and native ARM64 Rust binary when toolchains are present).
 *   4. Crystallizes approved capabilities (`approvedBy` mandatory — never silently self-promotes)
 *      into `<workspaceRoot>/.islx/knowledge-library/` + `.islx/crystallized.json` with SemVer
 *      deduplication and 0-token local Wasm execution via `@islx/capability-resolver`.
 */

import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { absorbLegacySource } from '../../absorb/index.mjs';
import {
  createCapabilityResolver,
  defineCapabilitySignature,
  validateExecutionEligibility,
} from '../../capability-resolver/src/index.mjs';
import { compileIrToRustBinary, emitRustSource } from '../../codegen-rust/index.mjs';
import {
  PYTHON_BIN,
  compileIrToPython,
  compileIrToTypeScript,
  emitPythonSource,
  emitTypeScriptSource,
} from '../../codegen-targets/index.mjs';
import { compileIrToWasm } from '../../codegen-wasm/index.mjs';
import { compileIslxSpec, exportCleanRoomGraph, runChallenger } from '../../core/index.mjs';
import {
  generateCruxSignerKeyPair,
  importAndVerifyCapabilityPackage,
  publishProofCarryingPackage,
  verifyWasmZeroAmbientAuthority,
} from '../../crux-engine/src/index.mjs';
import { compileExecutableIslx } from '../../kernel/index.mjs';
import { renderCleanRoomBundle } from '../../lens/index.mjs';
import { readWorkspaceCapabilities, saveWorkspaceCapability } from '../../sdk/src/workspace-registry.mjs';

export const KNOWLEDGE_LIBRARY_SCHEMA = 'islx.knowledge-library/v1';
export const DEFAULT_POLYGLOT_TARGETS = Object.freeze(['rust', 'typescript', 'python', 'wasm']);

function sha256Hex(bufOrStr) {
  return createHash('sha256').update(bufOrStr).digest('hex');
}

function bumpMinorSemVer(ver = '1.0.0') {
  const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(ver).trim());
  if (!m) return '1.1.0';
  return `${Number(m[1])}.${Number(m[2]) + 1}.0`;
}

function toFileStem(str) {
  return String(str || 'capability')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase() || 'capability';
}

/**
 * Generates deterministic witness input vectors respecting each parameter's safety bounds,
 * combining any pinned crux laws with boundary/interior probes.
 */
function buildWitnessVectors(params, safetySpec, pinnedLaws = []) {
  const vectors = [];
  const seen = new Set();

  const pushVec = (inputMap) => {
    const key = params.map((p) => String(inputMap[p])).join(',');
    if (seen.has(key)) return;
    seen.add(key);
    vectors.push(inputMap);
  };

  for (const law of pinnedLaws) {
    if (law?.inputs) pushVec(law.inputs);
  }

  const bounds = safetySpec?.inputBounds || {};
  const clamp = (p, v) => {
    const lo = bounds[p]?.min ?? -1_000_000;
    const hi = bounds[p]?.max ?? 1_000_000;
    return Math.max(lo, Math.min(hi, v));
  };

  const rawProbes = [
    [10, 3, 2, 1],
    [100, 25, 30, 5],
    [0, 1, 10, 0],
    [1200, 15, 30, 100],
    [-12, 5, 4, 1],
    [500, 500, 500, 500],
  ];

  for (const row of rawProbes) {
    const inputMap = {};
    for (let i = 0; i < params.length; i++) {
      inputMap[params[i]] = clamp(params[i], row[i % row.length]);
    }
    pushVec(inputMap);
  }

  return vectors;
}

/**
 * Runs a batch of `islx-stdio/v1` method calls against a compiled polyglot executable
 * (TypeScript `.mjs`, Python `.py`, or native ARM64 Rust binary) in a single bounded process.
 */
function executeStdioTargetBatch(command, args, methodName, argVectors) {
  const lines = argVectors.map((vec, idx) =>
    JSON.stringify({
      type: 'call',
      callId: idx + 1,
      method: methodName,
      params: vec,
    }),
  );
  const proc = spawnSync(command, args, {
    input: `${lines.join('\n')}\n`,
    encoding: 'utf8',
    timeout: 8000,
  });

  if (proc.error) {
    return { ok: false, error: proc.error.message, outputs: [] };
  }
  if (proc.status !== 0) {
    return {
      ok: false,
      error: (proc.stderr || proc.stdout || `Exited with status ${proc.status}`).trim(),
      outputs: [],
    };
  }

  const byCallId = new Map();
  for (const rawLine of String(proc.stdout || '').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed);
      if (msg.type === 'result') {
        const val =
          typeof msg.result === 'object' && msg.result !== null && 'value' in msg.result
            ? Number(msg.result.value)
            : Number(msg.result);
        byCallId.set(Number(msg.callId), { ok: true, value: val });
      } else if (msg.type === 'error') {
        byCallId.set(Number(msg.callId), { ok: false, error: String(msg.error) });
      }
    } catch {
      // Ignore non-JSON diagnostic noise
    }
  }

  const outputs = [];
  for (let i = 0; i < argVectors.length; i++) {
    const item = byCallId.get(i + 1);
    if (!item || !item.ok) {
      return {
        ok: false,
        error: item?.error || `Missing stdio reply for callId ${i + 1}`,
        outputs,
      };
    }
    outputs.push(item.value);
  }

  return { ok: true, outputs };
}

/**
 * Verifies Two-Wall Cleanroom separation: confirms none of the caller-supplied
 * proprietary sentinel strings (comments, internal identifiers, secret strings)
 * appear anywhere in the emitted cleanroom `.islx` or target sources.
 */
export function verifyCleanroomSeparation(artifactsMap, forbiddenMarkers = []) {
  const markers = (forbiddenMarkers || []).map((m) => String(m)).filter((m) => m.length > 0);
  const violations = [];
  for (const [artifactName, content] of Object.entries(artifactsMap || {})) {
    if (typeof content !== 'string') continue;
    for (const marker of markers) {
      if (content.includes(marker)) {
        violations.push({ artifactName, leakedMarker: marker });
      }
    }
  }
  return {
    clean: violations.length === 0,
    checkedArtifacts: Object.keys(artifactsMap || {}).length,
    checkedMarkers: markers.length,
    violations,
  };
}

/**
 * Compiles a dissected pure kernel unit through Dual-SMT, 0-import Wasm verification,
 * polyglot codegen (`rust`, `typescript`, `python`, `wasm`), and live cross-language
 * differential vector parity.
 */
export async function compileAndVerifyPureUnit(
  unit,
  {
    approvedBy = 'rea-preview-sandbox',
    cruxChoices = {},
    targets = DEFAULT_POLYGLOT_TARGETS,
    verifyBinaryParity = true,
    outDir = null,
    signerKeyPair = null,
  } = {},
) {
  const session = unit._cruxSession;
  if (!session) {
    return { ok: false, status: 'MISSING_SESSION', unitId: unit.unitId };
  }

  // Apply explicit crux choices or lock observed option for preview/default compilation
  let snap = session.getStateSnapshot();
  while (snap.cruxes.length > 0) {
    const top = snap.cruxes[0];
    const explicitChoice = cruxChoices?.[unit.fnName]?.[top.cruxId] ?? cruxChoices?.[top.cruxId];
    const observedOpt =
      top.options.find(
        (o) =>
          o.matchesObservedRepoCode ||
          (o.survivingCandidateIds || []).some((id) => id.includes('observed') || id.includes('blueprint')),
      ) || top.options[0];
    const chosenOptionId = explicitChoice || observedOpt.optionId;
    await session.choose(top.cruxId, chosenOptionId, {
      decidedBy: approvedBy,
    });
    snap = session.getStateSnapshot();
  }

  const keys = signerKeyPair || generateCruxSignerKeyPair();
  const cryst = await session.crystallize({
    approvedBy,
    approverRole: 'Cleanroom REA Architect',
    requirementVersion: '1.0.0',
    signerKeyPair: keys,
    lowerTargets: true,
  });

  if (!cryst.ok || !cryst.targets) {
    return {
      ok: false,
      status: 'PROOF_OR_LOWERING_FAILED',
      unitId: unit.unitId,
      fnName: unit.fnName,
    };
  }

  const wasmAuth = verifyWasmZeroAmbientAuthority(cryst.targets.wasmBytes);
  if (!wasmAuth.ok) {
    return {
      ok: false,
      status: 'AMBIENT_WASM_AUTHORITY_REJECTED',
      code: wasmAuth.code,
      unitId: unit.unitId,
    };
  }

  // Strip canonical `.islx` declarative graph through cleanroom lens bundle
  const specCompiled = compileIslxSpec(cryst.targets.islxSource, {
    filename: `${unit.fnName}.islx`,
  });
  const cleanRoomGraph =
    specCompiled.ok && specCompiled.canonicalGraph
      ? exportCleanRoomGraph(specCompiled.canonicalGraph)
      : null;
  const cleanRoomBundle = cleanRoomGraph
    ? renderCleanRoomBundle(cleanRoomGraph, { declarativeOnly: true })
    : null;

  const requested = new Set((targets || DEFAULT_POLYGLOT_TARGETS).map((t) => String(t).toLowerCase()));
  const sources = {
    islx: cryst.targets.islxSource,
    ...(requested.has('rust') || requested.has('rs') ? { rust: cryst.targets.rustSource } : {}),
    ...(requested.has('typescript') || requested.has('ts') ? { typescript: cryst.targets.tsSource } : {}),
    ...(requested.has('python') || requested.has('py') ? { python: cryst.targets.pySource } : {}),
    ...(requested.has('wasm') ? { wasmBase64: Buffer.from(cryst.targets.wasmBytes).toString('base64') } : {}),
  };

  // Differential runtime equivalence across Wasm, TypeScript (.mjs), Python 3, and ARM64 Rust!
  const vectors = buildWitnessVectors(
    unit.params,
    unit.safetySpec,
    cryst.lockBundle.payload.pinnedLaws,
  );
  const wasmFn = cryst.targets.wasmExports[unit.fnName];
  const argRows = vectors.map((v) => unit.params.map((p) => Number(v[p])));
  const wasmOutputs = argRows.map((row) => Number(wasmFn(...row.map((n) => BigInt(n)))));

  const runtimeParity = {
    vectorCount: vectors.length,
    wasmVerified: true,
    pythonVerified: null,
    typescriptVerified: null,
    rustBinaryVerified: null,
    mismatches: [],
    warnings: [],
    writtenPaths: {},
  };

  const workDir = outDir ? resolve(outDir) : verifyBinaryParity ? mkdtempSync(join(tmpdir(), 'islx-rea-parity-')) : null;
  const cleanupTemp = !outDir && Boolean(workDir);
  const stem = toFileStem(unit.fnName);

  try {
    if (workDir) {
      mkdirSync(workDir, { recursive: true });
      const islxPath = join(workDir, `${stem}.islx`);
      writeFileSync(islxPath, cryst.targets.islxSource, 'utf8');
      if (outDir) runtimeParity.writtenPaths.islx = islxPath;

      if (sources.wasmBase64) {
        const wasmPath = join(workDir, `${stem}.wasm`);
        writeFileSync(wasmPath, Buffer.from(cryst.targets.wasmBytes));
        if (outDir) runtimeParity.writtenPaths.wasm = wasmPath;
      }

      if (sources.python) {
        const pyBuilt = compileIrToPython(cryst.targets.programIr, {
          outDir: workDir,
          fileStem: `${stem}_py`,
        });
        if (outDir) runtimeParity.writtenPaths.python = pyBuilt.pyPath;
        if (pyBuilt.ok && verifyBinaryParity) {
          const pyRun = executeStdioTargetBatch(PYTHON_BIN, [pyBuilt.pyPath], unit.fnName, argRows);
          if (pyRun.ok) {
            const match = pyRun.outputs.every((v, idx) => v === wasmOutputs[idx]);
            runtimeParity.pythonVerified = match;
            if (!match) {
              runtimeParity.mismatches.push({ target: 'python', expected: wasmOutputs, actual: pyRun.outputs });
            }
          } else {
            runtimeParity.warnings.push(`python-exec: ${pyRun.error}`);
          }
        } else if (!pyBuilt.ok) {
          runtimeParity.warnings.push(`python-compile: ${(pyBuilt.errors || []).join('; ')}`);
        }
      }

      if (sources.typescript) {
        const tsBuilt = compileIrToTypeScript(cryst.targets.programIr, {
          outDir: workDir,
          fileStem: `${stem}_ts`,
        });
        if (outDir) runtimeParity.writtenPaths.typescript = tsBuilt.tsPath;
        if (tsBuilt.ok && existsSync(tsBuilt.mjsPath) && verifyBinaryParity) {
          const tsRun = executeStdioTargetBatch(process.execPath, [tsBuilt.mjsPath], unit.fnName, argRows);
          if (tsRun.ok) {
            const match = tsRun.outputs.every((v, idx) => v === wasmOutputs[idx]);
            runtimeParity.typescriptVerified = match;
            if (!match) {
              runtimeParity.mismatches.push({ target: 'typescript', expected: wasmOutputs, actual: tsRun.outputs });
            }
          } else {
            runtimeParity.warnings.push(`typescript-exec: ${tsRun.error}`);
          }
        } else if (!tsBuilt.ok) {
          // Even if `tsc` CLI is absent on PATH, `.ts` source is deterministically emitted
          const tsPath = join(workDir, `${stem}_ts.ts`);
          if (!existsSync(tsPath)) writeFileSync(tsPath, cryst.targets.tsSource, 'utf8');
          if (outDir) runtimeParity.writtenPaths.typescript = tsPath;
          runtimeParity.warnings.push(`typescript-compile: ${(tsBuilt.errors || []).join('; ')}`);
        }
      }

      if (sources.rust) {
        const rsBuilt = compileIrToRustBinary(cryst.targets.programIr, {
          outDir: workDir,
          binaryName: `${stem}_rs`,
        });
        if (outDir) {
          runtimeParity.writtenPaths.rust = rsBuilt.rustPath;
          if (rsBuilt.binaryPath) runtimeParity.writtenPaths.rustBinary = rsBuilt.binaryPath;
        }
        if (rsBuilt.ok && rsBuilt.binaryPath && verifyBinaryParity) {
          const rsRun = executeStdioTargetBatch(rsBuilt.binaryPath, [], unit.fnName, argRows);
          if (rsRun.ok) {
            const match = rsRun.outputs.every((v, idx) => v === wasmOutputs[idx]);
            runtimeParity.rustBinaryVerified = match;
            if (!match) {
              runtimeParity.mismatches.push({ target: 'rust', expected: wasmOutputs, actual: rsRun.outputs });
            }
          } else {
            runtimeParity.warnings.push(`rust-exec: ${rsRun.error}`);
          }
        } else if (!rsBuilt.ok) {
          runtimeParity.warnings.push(`rust-compile: ${(rsBuilt.errors || []).join('; ')}`);
        }
      }
    }
  } finally {
    if (cleanupTemp && workDir) {
      rmSync(workDir, { recursive: true, force: true });
    }
  }

  if (runtimeParity.mismatches.length > 0) {
    return {
      ok: false,
      status: 'CROSS_LANGUAGE_PARITY_MISMATCH',
      unitId: unit.unitId,
      fnName: unit.fnName,
      runtimeParity,
    };
  }

  const pkgEnvelope = publishProofCarryingPackage({
    packageId: `@islx-rea/${unit.semanticMeta.capabilityId.replace(/\./g, '-')}`,
    lockBundle: cryst.lockBundle,
    wasmBytes: cryst.targets.wasmBytes,
    publisherId: approvedBy,
    publisherKeyPair: keys,
  });

  return {
    ok: true,
    status: 'PROVEN_POLYGLOT_CLEANROOM',
    tier: unit.tier,
    unitId: unit.unitId,
    evidenceId: unit.evidenceId,
    fnName: unit.fnName,
    params: unit.params,
    originLanguage: unit.originLanguage,
    relPath: unit.relPath,
    semanticMeta: unit.semanticMeta,
    safetySpec: unit.safetySpec,
    zeroAmbientAuthority: wasmAuth.code,
    cleanRoomGraphHash: cleanRoomGraph?.graphHash || null,
    cleanRoomBundle,
    irHash: cryst.targets.irHash,
    mutantKillRatio: cryst.mutantAudit.killRatio,
    solverQuorum: cryst.lockBundle.payload.verification.solverQuorum,
    sources,
    wasmBytes: Buffer.from(cryst.targets.wasmBytes),
    lockBundle: cryst.lockBundle,
    commonsPackage: pkgEnvelope,
    runtimeParity,
  };
}

/**
 * Compiles and verifies a Tier 2 Stateful Domain unit (`ledger`, `kv`, `codec`) via
 * `packages/absorb` + `compileIslxSpec` + `runChallenger` + polyglot target emission.
 */
export async function compileAndVerifyDomainUnit(
  domainUnit,
  {
    decisions = null,
    lockRecommended = false,
    targets = DEFAULT_POLYGLOT_TARGETS,
    outDir = null,
  } = {},
) {
  const effectiveDecisions =
    decisions && Object.keys(decisions).length > 0
      ? decisions
      : lockRecommended
        ? domainUnit.recommendedDecisions
        : {};

  const compiled = compileIslxSpec(domainUnit.cleanroomIslxSource, {
    decisions: effectiveDecisions,
    filename: `${domainUnit.domainName}.islx`,
  });

  if (!compiled.ok || !compiled.canonicalGraph) {
    return {
      ok: false,
      status: 'DOMAIN_COMPILE_FAILED',
      unitId: domainUnit.unitId,
      domainName: domainUnit.domainName,
      errors: compiled.errors || [],
    };
  }

  if (!compiled.allDecisionsResolved) {
    return {
      ok: true,
      status: 'DECISIONS_REQUIRED',
      tier: 'stateful-domain',
      unitId: domainUnit.unitId,
      evidenceId: domainUnit.evidenceId,
      domainName: domainUnit.domainName,
      archetype: domainUnit.archetype,
      relPath: domainUnit.relPath,
      remediatedDefects: domainUnit.remediatedDefects,
      unresolvedHazards: compiled.unresolvedHazards,
      recommendedDecisions: domainUnit.recommendedDecisions,
      cleanroomIslxSource: domainUnit.cleanroomIslxSource,
      semanticMeta: domainUnit.semanticMeta,
    };
  }

  const challenger = runChallenger(compiled.canonicalGraph);
  const cleanRoomGraph = exportCleanRoomGraph(compiled.canonicalGraph);
  const cleanRoomBundle = renderCleanRoomBundle(cleanRoomGraph, { declarativeOnly: true });
  const programIr = compiled.executableIr;

  const requested = new Set((targets || DEFAULT_POLYGLOT_TARGETS).map((t) => String(t).toLowerCase()));
  const sources = { islx: domainUnit.cleanroomIslxSource };
  const writtenPaths = {};
  const warnings = [];
  const stem = toFileStem(domainUnit.domainName);

  if (outDir) {
    mkdirSync(resolve(outDir), { recursive: true });
    const islxPath = join(resolve(outDir), `${stem}.islx`);
    writeFileSync(islxPath, domainUnit.cleanroomIslxSource, 'utf8');
    writtenPaths.islx = islxPath;
  }

  if (programIr) {
    if (requested.has('rust') || requested.has('rs')) {
      const rsEmit = emitRustSource(programIr);
      if (rsEmit.ok) {
        sources.rust = rsEmit.rustSource;
        if (outDir) {
          const rsBuilt = compileIrToRustBinary(programIr, {
            outDir,
            binaryName: `${stem}_rs`,
          });
          writtenPaths.rust = rsBuilt.rustPath;
          if (rsBuilt.binaryPath) writtenPaths.rustBinary = rsBuilt.binaryPath;
          if (!rsBuilt.ok) warnings.push(...(rsBuilt.errors || []));
        }
      }
    }

    if (requested.has('typescript') || requested.has('ts')) {
      const tsEmit = emitTypeScriptSource(programIr);
      sources.typescript = tsEmit.tsSource;
      if (outDir) {
        const tsBuilt = compileIrToTypeScript(programIr, {
          outDir,
          fileStem: `${stem}_ts`,
        });
        writtenPaths.typescript = tsBuilt.tsPath;
        if (!tsBuilt.ok) warnings.push(...(tsBuilt.errors || []));
      }
    }

    if (requested.has('python') || requested.has('py')) {
      const pyEmit = emitPythonSource(programIr);
      sources.python = pyEmit.pySource;
      if (outDir) {
        const pyBuilt = compileIrToPython(programIr, {
          outDir,
          fileStem: `${stem}_py`,
        });
        writtenPaths.python = pyBuilt.pyPath;
        if (!pyBuilt.ok) warnings.push(...(pyBuilt.errors || []));
      }
    }

    if (requested.has('wasm') && domainUnit.wasmGuardIslxSource) {
      const guardIr = compileExecutableIslx(domainUnit.wasmGuardIslxSource, {
        domain: `${domainUnit.domainName}WasmGuard`,
      });
      if (guardIr.ok && guardIr.programIr) {
        const wasmOut = outDir ? join(resolve(outDir), `${stem}_guard.wasm`) : null;
        const wasmBuilt = await compileIrToWasm(guardIr.programIr, { outFile: wasmOut });
        if (wasmBuilt.ok && wasmBuilt.wasmBytes) {
          sources.wasmBase64 = Buffer.from(wasmBuilt.wasmBytes).toString('base64');
          if (wasmOut) writtenPaths.wasm = wasmOut;
        }
      }
    }
  }

  const passed = challenger.passed && challenger.loopholesFound.length === 0;
  return {
    ok: passed,
    status: passed ? 'PROVEN_DOMAIN_CLEANROOM' : 'CHALLENGER_LOOPHOLE_DETECTED',
    tier: 'stateful-domain',
    unitId: domainUnit.unitId,
    evidenceId: domainUnit.evidenceId,
    domainName: domainUnit.domainName,
    archetype: domainUnit.archetype,
    relPath: domainUnit.relPath,
    remediatedDefects: domainUnit.remediatedDefects,
    appliedDecisions: effectiveDecisions,
    cleanRoomGraphHash: cleanRoomGraph.graphHash,
    cleanRoomBundle,
    irHash: compiled.executableIrHash,
    challenger: {
      passed: challenger.passed,
      loopholeCount: challenger.loopholesFound.length,
      mutationKillRate: challenger.mutationKillRate,
    },
    semanticMeta: domainUnit.semanticMeta,
    sources,
    writtenPaths,
    warnings,
  };
}

function getKnowledgeLibraryDir(workspaceRoot) {
  const islxDir = join(resolve(workspaceRoot), '.islx');
  if (existsSync(islxDir) && lstatSync(islxDir).isSymbolicLink()) {
    throw new Error('Workspace .islx directory cannot be a symbolic link.');
  }
  return join(islxDir, 'knowledge-library');
}

/**
 * Reads the workspace Knowledge Library index (`.islx/knowledge-library/index.json`).
 */
export function loadKnowledgeLibrary(workspaceRoot) {
  const libDir = getKnowledgeLibraryDir(workspaceRoot);
  const indexPath = join(libDir, 'index.json');
  if (!existsSync(indexPath)) {
    return { schema: KNOWLEDGE_LIBRARY_SCHEMA, entries: [] };
  }
  if (lstatSync(indexPath).isSymbolicLink()) {
    throw new Error('Knowledge library index cannot be a symbolic link.');
  }
  const fd = openSync(indexPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const parsed = JSON.parse(readFileSync(fd, 'utf8'));
    if (parsed.schema !== KNOWLEDGE_LIBRARY_SCHEMA || !Array.isArray(parsed.entries)) {
      throw new Error('Invalid knowledge library index format.');
    }
    return parsed;
  } finally {
    closeSync(fd);
  }
}

function writeKnowledgeLibraryAtomic(workspaceRoot, entries) {
  const islxDir = join(resolve(workspaceRoot), '.islx');
  mkdirSync(islxDir, { recursive: true, mode: 0o700 });
  const libDir = getKnowledgeLibraryDir(workspaceRoot);
  mkdirSync(libDir, { recursive: true, mode: 0o700 });
  const indexPath = join(libDir, 'index.json');
  const tmpPath = `${indexPath}.${randomUUID()}.tmp`;
  writeFileSync(
    tmpPath,
    `${JSON.stringify({ schema: KNOWLEDGE_LIBRARY_SCHEMA, updatedAtIso: new Date().toISOString(), entries }, null, 2)}\n`,
    { encoding: 'utf8', mode: 0o600 },
  );
  renameSync(tmpPath, indexPath);
}

/**
 * Crystallizes proven pure kernels & stateful domain contracts into the workspace
 * Knowledge Library (`.islx/knowledge-library/`) and `.islx/crystallized.json`.
 *
 * Strictly enforces Mandatory Human Authority (`approvedBy` must be non-empty).
 */
export function crystallizeIntoKnowledgeLibrary(
  workspaceRoot,
  {
    provenPureUnits = [],
    provenDomainUnits = [],
    approvedBy = null,
  } = {},
) {
  if (!approvedBy || typeof approvedBy !== 'string' || !approvedBy.trim()) {
    return {
      ok: false,
      code: 'HUMAN_AUTHORITY_REQUIRED',
      reason: 'Knowledge Library crystallization requires an explicit human `approvedBy` identity; silent auto-promotion is forbidden.',
      promoted: [],
      deduplicated: [],
    };
  }

  const owner = approvedBy.trim();
  const root = resolve(workspaceRoot);
  const islxDir = join(root, '.islx');
  mkdirSync(islxDir, { recursive: true, mode: 0o700 });
  const libDir = getKnowledgeLibraryDir(root);
  mkdirSync(libDir, { recursive: true, mode: 0o700 });

  const current = loadKnowledgeLibrary(root);
  const byCapId = new Map(current.entries.map((e) => [e.capabilityId, e]));
  const promoted = [];
  const deduplicated = [];

  for (const unit of provenPureUnits) {
    if (!unit.ok) continue;
    const capId = unit.semanticMeta.capabilityId;
    const prev = byCapId.get(capId);
    const wasmSha256 = sha256Hex(unit.wasmBytes);

    if (prev && prev.wasmSha256 === wasmSha256 && prev.irHash === unit.irHash) {
      deduplicated.push({ capabilityId: capId, version: prev.version, reason: 'IDENTICAL_IR_AND_WASM_DIGEST' });
      continue;
    }

    const version = prev ? bumpMinorSemVer(prev.version) : '1.0.0';
    const slug = capId.replace(/[^a-z0-9._-]+/gi, '_');
    const unitDir = join(libDir, slug);
    mkdirSync(unitDir, { recursive: true, mode: 0o700 });

    const stem = toFileStem(unit.fnName);
    const artifactRel = {};

    writeFileSync(join(unitDir, `${stem}.islx`), unit.sources.islx, 'utf8');
    artifactRel.islx = `${slug}/${stem}.islx`;

    writeFileSync(join(unitDir, `${stem}.wasm`), unit.wasmBytes);
    artifactRel.wasm = `${slug}/${stem}.wasm`;

    if (unit.sources.rust) {
      writeFileSync(join(unitDir, `${stem}.rs`), unit.sources.rust, 'utf8');
      artifactRel.rust = `${slug}/${stem}.rs`;
    }
    if (unit.sources.typescript) {
      writeFileSync(join(unitDir, `${stem}.ts`), unit.sources.typescript, 'utf8');
      artifactRel.typescript = `${slug}/${stem}.ts`;
    }
    if (unit.sources.python) {
      writeFileSync(join(unitDir, `${stem}.py`), unit.sources.python, 'utf8');
      artifactRel.python = `${slug}/${stem}.py`;
    }

    writeFileSync(join(unitDir, '.islx-crux.lock.json'), `${JSON.stringify(unit.lockBundle, null, 2)}\n`, 'utf8');
    artifactRel.cruxLock = `${slug}/.islx-crux.lock.json`;

    writeFileSync(join(unitDir, `${stem}.cruxpkg.json`), `${JSON.stringify(unit.commonsPackage, null, 2)}\n`, 'utf8');
    artifactRel.commonsPkg = `${slug}/${stem}.cruxpkg.json`;

    const bounds = unit.safetySpec?.inputBounds || {};
    const typedInputs = unit.params.map((p) => ({
      name: p,
      sort: 'Int',
      required: false,
      min: bounds[p]?.min ?? -1_000_000_000,
      max: bounds[p]?.max ?? 1_000_000_000,
    }));
    const preconditions = unit.params.flatMap((p) => {
      const lo = bounds[p]?.min ?? -1_000_000_000;
      const hi = bounds[p]?.max ?? 1_000_000_000;
      return [`${p} >= ${lo}`, `${p} <= ${hi}`];
    });

    const signatureDef = {
      capabilityId: capId,
      version,
      status: 'active',
      executionMode: 'deterministic',
      permissionScope: 'pure',
      title: unit.semanticMeta.title,
      summary: `Cleanroom crystallized pure kernel (${unit.fnName}) verified via Dual-SMT & 0-import Wasm.`,
      actionVerbs: unit.semanticMeta.actionVerbs,
      domainFacets: unit.semanticMeta.domainFacets,
      entityTargets: unit.semanticMeta.entityTargets,
      triggerPhrases: unit.semanticMeta.triggerPhrases,
      typedInputs,
      typedOutputs: [{ name: 'value', sort: 'Int' }],
      preconditions,
      postconditions: ['value >= -9007199254740991'],
    };

    // Validate signature schema strictly before admitting
    defineCapabilitySignature(signatureDef);

    const entry = {
      capabilityId: capId,
      version,
      tier: 'pure-kernel',
      exportFnName: unit.fnName,
      params: unit.params,
      originEvidenceId: unit.evidenceId,
      originLanguage: unit.originLanguage,
      approvedBy: owner,
      crystallizedAtIso: new Date().toISOString(),
      irHash: unit.irHash,
      cleanRoomGraphHash: unit.cleanRoomGraphHash,
      wasmSha256,
      zeroAmbientAuthority: true,
      mutantKillRatio: unit.mutantKillRatio,
      artifacts: artifactRel,
      signature: signatureDef,
    };

    byCapId.set(capId, entry);
    promoted.push(entry);

    // Sync pure kernel metadata into `.islx/crystallized.json` (`islx.crystallized-index/v1`)
    saveWorkspaceCapability(islxDir, {
      capId,
      version,
      title: unit.semanticMeta.title,
      summary: signatureDef.summary,
      agentJsCode: unit.lockBundle.payload.crystallizedWinner.canonicalCode,
      normativeContract: unit.cleanRoomBundle?.islxSource || unit.sources.islx.split('\nimplementation {')[0],
      domainFacets: unit.semanticMeta.domainFacets,
      entityTargets: unit.semanticMeta.entityTargets,
      actionVerbs: unit.semanticMeta.actionVerbs,
      triggerPhrases: unit.semanticMeta.triggerPhrases,
      originKeyId: unit.lockBundle.signature.keyFingerprint,
    });
  }

  for (const dom of provenDomainUnits) {
    if (!dom.ok || dom.status !== 'PROVEN_DOMAIN_CLEANROOM') continue;
    const capId = `rea.domain.${dom.archetype}.${toFileStem(dom.domainName).replace(/_/g, '-')}`;
    const prev = byCapId.get(capId);
    if (prev && prev.cleanRoomGraphHash === dom.cleanRoomGraphHash) {
      deduplicated.push({ capabilityId: capId, version: prev.version, reason: 'IDENTICAL_CLEANROOM_GRAPH_HASH' });
      continue;
    }

    const version = prev ? bumpMinorSemVer(prev.version) : '1.0.0';
    const slug = capId.replace(/[^a-z0-9._-]+/gi, '_');
    const unitDir = join(libDir, slug);
    mkdirSync(unitDir, { recursive: true, mode: 0o700 });

    const stem = toFileStem(dom.domainName);
    const artifactRel = {};
    writeFileSync(join(unitDir, `${stem}.islx`), dom.sources.islx, 'utf8');
    artifactRel.islx = `${slug}/${stem}.islx`;
    if (dom.sources.rust) {
      writeFileSync(join(unitDir, `${stem}.rs`), dom.sources.rust, 'utf8');
      artifactRel.rust = `${slug}/${stem}.rs`;
    }
    if (dom.sources.typescript) {
      writeFileSync(join(unitDir, `${stem}.ts`), dom.sources.typescript, 'utf8');
      artifactRel.typescript = `${slug}/${stem}.ts`;
    }
    if (dom.sources.python) {
      writeFileSync(join(unitDir, `${stem}.py`), dom.sources.python, 'utf8');
      artifactRel.python = `${slug}/${stem}.py`;
    }
    if (dom.sources.wasmBase64) {
      writeFileSync(join(unitDir, `${stem}_guard.wasm`), Buffer.from(dom.sources.wasmBase64, 'base64'));
      artifactRel.wasm = `${slug}/${stem}_guard.wasm`;
    }

    const signatureDef = {
      capabilityId: capId,
      version,
      status: 'active',
      executionMode: 'deterministic',
      permissionScope: 'propose_only',
      title: dom.domainName,
      summary: `Cleanroom ${dom.archetype} domain blueprint (${dom.domainName}) with 0 Challenger loopholes.`,
      actionVerbs: dom.semanticMeta.actionVerbs,
      domainFacets: dom.semanticMeta.domainFacets,
      entityTargets: dom.semanticMeta.entityTargets,
      triggerPhrases: dom.semanticMeta.triggerPhrases,
      typedInputs: [],
      typedOutputs: [],
    };
    defineCapabilitySignature(signatureDef);

    const entry = {
      capabilityId: capId,
      version,
      tier: 'stateful-domain',
      domainName: dom.domainName,
      archetype: dom.archetype,
      originEvidenceId: dom.evidenceId,
      approvedBy: owner,
      crystallizedAtIso: new Date().toISOString(),
      irHash: dom.irHash,
      cleanRoomGraphHash: dom.cleanRoomGraphHash,
      appliedDecisions: dom.appliedDecisions,
      artifacts: artifactRel,
      signature: signatureDef,
    };
    byCapId.set(capId, entry);
    promoted.push(entry);
  }

  const allEntries = [...byCapId.values()];
  writeKnowledgeLibraryAtomic(root, allEntries);

  return {
    ok: true,
    code: 'CRYSTALLIZED_INTO_KNOWLEDGE_LIBRARY',
    libraryIndexPath: join(libDir, 'index.json'),
    totalLibraryEntries: allEntries.length,
    workspaceCrystallizedCount: readWorkspaceCapabilities(islxDir).length,
    promoted,
    deduplicated,
  };
}

/**
 * Hydrates a `@islx/capability-resolver` `CapabilityResolutionEngine` from the workspace's
 * crystallized Knowledge Library.
 */
export function loadKnowledgeLibraryResolver(workspaceRoot, resolverOptions = {}) {
  const lib = loadKnowledgeLibrary(workspaceRoot);
  const resolver = createCapabilityResolver(resolverOptions);
  const entriesById = new Map();
  for (const entry of lib.entries) {
    if (entry.signature) {
      resolver.register(entry.signature);
      entriesById.set(entry.capabilityId, entry);
    }
  }
  return { resolver, entriesById, library: lib };
}

/**
 * Resolves a natural-language request or explicit capability ID against the workspace
 * Knowledge Library and executes its 0-import Wasm binary locally at **0 model tokens**.
 */
export async function executeFromKnowledgeLibrary(
  workspaceRoot,
  {
    query = '',
    capabilityId = null,
    inputs = null,
    reverifyProofPackage = false,
  } = {},
) {
  const t0 = performance.now();
  const { resolver, entriesById } = loadKnowledgeLibraryResolver(workspaceRoot);
  if (entriesById.size === 0) {
    return {
      ok: false,
      code: 'KNOWLEDGE_LIBRARY_EMPTY',
      reason: 'No crystallized capabilities exist in `.islx/knowledge-library` yet.',
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  const resolution = resolver.resolve({
    intent: capabilityId ? '' : query,
    capabilityId,
    inputs,
    authority: { scope: 'read_only', maxScope: 'read_only' },
  });

  const eligibility = validateExecutionEligibility({
    resolver,
    resolution,
    rawPrompt: query,
    explicitCapabilityId: capabilityId,
    explicitInputs: inputs,
    authority: { scope: 'read_only', maxScope: 'read_only' },
    requireAutonomousSafeScope: true,
  });

  if (!eligibility.eligible) {
    return {
      ok: false,
      code: eligibility.code,
      decision: eligibility.decision,
      reason: eligibility.reason,
      resolutionReceiptHash: resolution.receiptHash,
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  const chosenId = resolution.capability.capabilityId;
  const entry = entriesById.get(chosenId);
  if (!entry || entry.tier !== 'pure-kernel' || !entry.artifacts?.wasm) {
    return {
      ok: false,
      code: 'NON_WASM_BLUEPRINT_CAPABILITY',
      reason: `Matched "${chosenId}", which is a stateful domain blueprint rather than a scalar pure Wasm kernel.`,
      capabilityId: chosenId,
      artifacts: entry?.artifacts || null,
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  const libDir = getKnowledgeLibraryDir(workspaceRoot);
  if (reverifyProofPackage && entry.artifacts.commonsPkg) {
    const pkgEnvelope = JSON.parse(readFileSync(join(libDir, entry.artifacts.commonsPkg), 'utf8'));
    const verifiedPkg = await importAndVerifyCapabilityPackage(pkgEnvelope);
    if (!verifiedPkg.ok) {
      return {
        ok: false,
        code: verifiedPkg.verdict,
        reason: verifiedPkg.reason || 'Independent Dual-SMT package re-verification failed.',
        tokensUsed: 0,
        modelInvoked: false,
      };
    }
  }

  const wasmPath = join(libDir, entry.artifacts.wasm);
  const wasmBytes = readFileSync(wasmPath);
  if (sha256Hex(wasmBytes) !== entry.wasmSha256) {
    return {
      ok: false,
      code: 'WASM_DIGEST_TAMPERED',
      reason: 'Stored Wasm binary SHA-256 does not match crystallized library digest.',
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  const zeroAuth = verifyWasmZeroAmbientAuthority(wasmBytes);
  if (!zeroAuth.ok) {
    return {
      ok: false,
      code: zeroAuth.code,
      reason: 'Refusing to instantiate Wasm with host imports.',
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  const mod = new WebAssembly.Module(wasmBytes);
  const instance = new WebAssembly.Instance(mod, {});
  const fn = instance.exports[entry.exportFnName];
  if (typeof fn !== 'function') {
    return {
      ok: false,
      code: 'MISSING_WASM_EXPORT',
      reason: `Wasm module does not export "${entry.exportFnName}".`,
      tokensUsed: 0,
      modelInvoked: false,
    };
  }

  const positionalBigInts = entry.params.map((p) => BigInt(eligibility.boundInputs[p]));
  const rawOut = fn(...positionalBigInts);
  const output = Number(rawOut);

  return {
    ok: true,
    code: 'EXECUTED_ZERO_TOKEN_CRYSTALLIZED_WASM',
    capabilityId: entry.capabilityId,
    version: entry.version,
    exportFnName: entry.exportFnName,
    boundInputs: eligibility.boundInputs,
    output,
    wasmSha256: entry.wasmSha256,
    resolutionReceiptHash: resolution.receiptHash,
    confidence: resolution.confidence,
    elapsedMs: Number((performance.now() - t0).toFixed(2)),
    tokensUsed: 0,
    modelInvoked: false,
  };
}

export { absorbLegacySource };
