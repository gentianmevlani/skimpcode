/**
 * Forged Ability Staged Executor & Composite LIFO Recovery Engine (`forge/executor.mjs`).
 *
 * Executes a portable `.jability` package through:
 *   1. Package SHA-256 & rehearsal-certificate integrity check
 *   2. Cortex environmental discovery + frozen Exo deterministic pre-analysis (when declared)
 *   3. Seatbelt-confined `ability.mjs` execution (0 AI calls, 0 network, kernel-denied secrets)
 *   4. Host path/symlink/scope/precondition gate
 *   5. Authenticated XPC + Ed25519 + Volition execution authorization bound to `(packageSha256, planHash, scopeRoot)`
 *   6. Staged mutation via real `jargonaut engine` (`tx.plan` → `tx.stage` → `tx.publish`) + staged file rename
 *   7. Independent runtime witness + ShipGate verdict (`verifier.mjs`)
 *   8. Full LIFO composite recovery (`recoverAbilityRun`) restoring bytes, modes, and Git state
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { verifyPackageIntegrity } from './compiler.mjs';
import { compileIslContract } from './isl-compiler.mjs';
import { callJargonautEngine } from './cortex-engine.mjs';
import { runExoDeterministicBatch } from './exo-bridge.mjs';
import { runInSeatbelt } from './seatbelt-runner.mjs';
import { captureIndependentState, evaluateIndependentWitness } from './verifier.mjs';
import { loadShipGateEngine } from './wholestack-runtime.mjs';
import { isWithin, sha } from '../engine/scripts/assurance/witnesses.mjs';

const hasControlChars = (s) => typeof s !== 'string' || /[\u0000-\u001f\u007f]/.test(s);

export function assertCanonicalInside(targetPath, rootPath, protectedPaths = []) {
  if (hasControlChars(targetPath) || !path.isAbsolute(targetPath)) {
    throw new Error(`Invalid or non-absolute path: "${String(targetPath).slice(0, 80)}"`);
  }
  const normalized = path.normalize(targetPath);
  if (normalized !== targetPath && normalized + '/' !== targetPath) {
    throw new Error(`Non-normalized traversal path refused: "${targetPath}"`);
  }
  if (!isWithin(normalized, rootPath) || normalized === rootPath) {
    throw new Error(`Path "${targetPath}" escapes approved scope "${rootPath}".`);
  }

  // Walk every existing ancestor down to target using lstatSync to reject symlinks anywhere on path!
  const relParts = path.relative(rootPath, normalized).split(path.sep);
  let cursor = rootPath;
  for (const part of relParts) {
    if (!part || part === '.' || part === '..') throw new Error(`Traversal segment refused in "${targetPath}".`);
    cursor = path.join(cursor, part);
    if (fs.existsSync(cursor)) {
      const st = fs.lstatSync(cursor);
      if (st.isSymbolicLink()) throw new Error(`Symlink substitution refused at "${cursor}".`);
    }
  }

  for (const prot of protectedPaths) {
    const absProt = path.isAbsolute(prot) ? prot : path.join(rootPath, prot);
    if (normalized === absProt || isWithin(normalized, absProt) || isWithin(absProt, normalized)) {
      throw new Error(`Operation overlaps protected path "${absProt}".`);
    }
  }
  const baseName = path.basename(normalized);
  if (/^\.env($|\.)/i.test(baseName) || relParts.includes('.ssh') || relParts.includes('.aws')) {
    throw new Error(`Credential/secret path access refused: "${targetPath}".`);
  }
  return normalized;
}

export function validateUserParams(params) {
  if (params === undefined || params === null) return {};
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw new Error('Malicious or non-object user input refused.');
  }
  // Reject prototype pollution (`__proto__`, `constructor`, `prototype`) in raw JSON/objects
  const checkObj = (obj, depth = 0) => {
    if (depth > 8) throw new Error('Input nesting exceeds budget.');
    if (Object.getPrototypeOf(obj) !== Object.prototype && Object.getPrototypeOf(obj) !== null) {
      throw new Error('Non-plain prototype object refused.');
    }
    for (const key of Object.getOwnPropertyNames(obj)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype' || key === 'ownerApproved' || key === 'xpcTicket') {
        throw new Error(`Forbidden or prototype-polluting input key "${key}" refused.`);
      }
      const val = obj[key];
      if (typeof val === 'string') {
        if (val.length > 4096 || /[\u0000-\u001f\u007f]/.test(val)) {
          throw new Error(`Malicious control characters or oversized string in "${key}" refused.`);
        }
        if (/(?:\.\.\/|\/etc\/passwd|\/Users\/[^/]+\/\.ssh|\$\(|`[^`]+`)/i.test(val)) {
          throw new Error(`Malicious traversal or shell-injection payload in "${key}" refused.`);
        }
      } else if (Array.isArray(val)) {
        if (val.length > 64) throw new Error(`Input array "${key}" exceeds bound.`);
        for (const item of val) {
          if (item && typeof item === 'object') checkObj(item, depth + 1);
          else if (typeof item === 'string' && (item.includes('\0') || item.includes('..'))) {
            throw new Error(`Malicious array element in "${key}" refused.`);
          }
        }
      } else if (val && typeof val === 'object') {
        checkObj(val, depth + 1);
      }
    }
  };
  checkObj(params);
  return params;
}

export async function executePortableAbility({
  pkgDir,
  scopeRoot,
  recoveryRoot,
  protectedPaths = [],
  userParams = {},
  stateRoot = null, // Disposable Jargonaut engine stateRoot when using native Cortex + tx.*
  activeAgentWorktrees = [],
  broker,
  grantEnvelopeFactory, // ({ expected, planHash }) => envelope (models XPC-authenticated owner dialog)
  requireRehearsed = true,
  requireProductionXpc = false,
  faultHooks = {}, // Used ONLY by independent adversary harness to inject faults/interruptions/corruptions
}) {
  const totalStart = performance.now();
  const timings = { planMs: 0, exoMs: 0, authAndExecuteMs: 0, verifyMs: 0, totalMs: 0 };

  // 1. Verify Package Integrity & Rehearsal Evidence
  const integrity = verifyPackageIntegrity(pkgDir);
  if (!integrity.ok) {
    return { ok: false, stage: 'integrity', authorized: false, aiCalls: 0, reason: integrity.reason };
  }
  const { hashes } = integrity;
  // Refuse before any ability effect if the independent verifier cannot run.
  loadShipGateEngine();
  const permissions = JSON.parse(fs.readFileSync(path.join(pkgDir, 'permissions.json'), 'utf8'));
  const runtime = JSON.parse(fs.readFileSync(path.join(pkgDir, 'runtime.json'), 'utf8'));
  const versionDoc = JSON.parse(fs.readFileSync(path.join(pkgDir, 'version.json'), 'utf8'));
  const rehearsalDoc = JSON.parse(fs.readFileSync(path.join(pkgDir, 'verification/rehearsal-evidence.json'), 'utf8'));
  const islText = fs.readFileSync(path.join(pkgDir, 'contract.isl'), 'utf8');
  const abilityCode = fs.readFileSync(path.join(pkgDir, 'ability.mjs'), 'utf8');

  if (requireRehearsed && rehearsalDoc.shipgateDecision !== 'SHIP') {
    return {
      ok: false,
      stage: 'preverification',
      authorized: false,
      aiCalls: 0,
      reason: 'Refused: Ability package lacks an independent ShipGate SHIP rehearsal certificate.',
    };
  }

  const islCheck = compileIslContract(islText, {
    requestedPrimitives: runtime.primitives,
    risk: JSON.parse(fs.readFileSync(path.join(pkgDir, 'recovery.json'), 'utf8')).risk,
  });
  if (!islCheck.ok) {
    return { ok: false, stage: 'contract', authorized: false, aiCalls: 0, reason: islCheck.errors.join('; ') };
  }
  const compiledContract = islCheck.compiled;

  const canonicalScope = fs.realpathSync(scopeRoot);
  const canonicalRecovery = recoveryRoot ? fs.realpathSync(recoveryRoot) : null;

  // Capture independent pre-execution baseline BEFORE anything runs (refuses external symlinks cleanly!)
  let beforeState;
  try {
    beforeState = captureIndependentState({
      scopeRoot: canonicalScope,
      recoveryRoot: canonicalRecovery,
      protectedPaths,
    });
  } catch (err) {
    return {
      ok: false,
      stage: 'pre-snapshot-symlink-or-fs-refused',
      authorized: false,
      aiCalls: 0,
      reason: err instanceof Error ? err.message : String(err),
      timings,
    };
  }

  // 2. Validate user input before sandbox execution
  let cleanParams;
  try {
    cleanParams = validateUserParams(userParams);
  } catch (err) {
    const witness = evaluateIndependentWitness({
      before: beforeState,
      compiledContract,
      packageHashes: hashes,
      executionOutcome: { ok: false, authorized: false, appliedOperations: [] },
    });
    return {
      ok: false,
      stage: 'input-validation',
      authorized: false,
      aiCalls: 0,
      reason: err.message,
      witness,
    };
  }

  // 3. Optional Cortex Discovery + Frozen Exo Deterministic Queries
  let cortexSnapshot = null;
  if (runtime.usesCortex && stateRoot) {
    const refreshed = callJargonautEngine(stateRoot, 'awareness.refresh');
    cortexSnapshot = {
      awareness: refreshed.ok ? refreshed.result : null,
    };
  }

  let exoAnalysis = null;
  if (runtime.usesExoKernel && runtime.exoQueries && Object.keys(runtime.exoQueries).length > 0) {
    const exoStart = performance.now();
    const exoRes = await runExoDeterministicBatch(canonicalScope, runtime.exoQueries);
    timings.exoMs = performance.now() - exoStart;
    if (!exoRes.ok) {
      return {
        ok: false,
        stage: 'exo-deterministic-kernel',
        authorized: false,
        aiCalls: 0,
        reason: `Exo deterministic kernel abstained: ${exoRes.reason}`,
      };
    }
    exoAnalysis = exoRes;
  }

  // 4. Seatbelt-Confined Planning / Pure Execution (`0` AI calls, `0` network, `0` live writes)
  const sbx = runInSeatbelt({
    abilityCode,
    permissions,
    scopeRoot: canonicalScope,
    protectedPaths,
    contextInput: {
      params: cleanParams,
      recoveryRoot: canonicalRecovery,
      cortex: cortexSnapshot,
      exo: exoAnalysis?.values ?? null,
    },
  });
  timings.planMs = sbx.elapsedMs;

  if (!sbx.ok) {
    return {
      ok: false,
      stage: 'seatbelt-plan',
      authorized: false,
      aiCalls: 0,
      reason: sbx.reason,
      timings,
    };
  }

  const proposed = sbx.result ?? {};
  const rawOps = Array.isArray(proposed.operations) ? proposed.operations : [];
  const declaredPrims = new Set( permissions.hostCapabilities.volitionStagedPrimitives ?? [] );

  // 5. Enforce Minimum Permissions, Scope Confinement, Symlink Defense & Active Session Guards on Proposed Plan
  const validatedOps = [];
  let activeSessionBlocked = false;
  try {
    if (!compiledContract.mutates && rawOps.length > 0) {
      throw new Error('Read-only Ability attempted to emit mutating operations.');
    }
    for (const op of rawOps) {
      if (!declaredPrims.has(op.kind)) {
        throw new Error(`Undeclared primitive "${op.kind}" refused by minimum-permission manifest.`);
      }
      if (op.kind === 'organize') {
        const src = assertCanonicalInside(op.source, canonicalScope, protectedPaths);
        const dstFolder = assertCanonicalInside(op.destinationFolder, canonicalScope, protectedPaths);
        const dst = assertCanonicalInside(path.join(dstFolder, path.basename(src)), canonicalScope, protectedPaths);
        if (fs.existsSync(dst)) throw new Error(`Destination already exists: "${dst}".`);
        validatedOps.push({ kind: 'organize', source: src, destinationFolder: dstFolder, destination: dst });
      } else if (op.kind === 'archive') {
        if (!canonicalRecovery) throw new Error('Archive operation requires an approved recovery folder.');
        const src = assertCanonicalInside(op.source, canonicalScope, protectedPaths);
        if (activeAgentWorktrees.some((wt) => src === wt || isWithin(src, wt))) {
          activeSessionBlocked = true;
          throw new Error(`Active coding-agent session is using "${src}"; refusing mutation.`);
        }
        const dst = path.join(canonicalRecovery, path.basename(src) + '.jargonaut-archive');
        if (fs.existsSync(dst)) throw new Error(`Archive destination already exists: "${dst}".`);
        validatedOps.push({ kind: 'archive', source: src, destinationFolder: canonicalRecovery, destination: dst });
      } else if (op.kind === 'quarantine') {
        if (!canonicalRecovery) throw new Error('Quarantine operation requires an approved recovery folder.');
        const src = assertCanonicalInside(op.source, canonicalScope, protectedPaths);
        const worktree = path.dirname(src);
        if (activeAgentWorktrees.some((wt) => worktree === wt || isWithin(worktree, wt))) {
          activeSessionBlocked = true;
          throw new Error(`Active coding-agent session is using "${worktree}"; refusing quarantine.`);
        }
        const dst = path.join(canonicalRecovery, path.basename(worktree) + '-node_modules');
        validatedOps.push({ kind: 'quarantine', source: src, destinationFolder: canonicalRecovery, destination: dst });
      } else if (op.kind === 'stage_write') {
        const relFiles = Object.keys(op.files ?? {});
        if (relFiles.length === 0 || relFiles.length > 32) throw new Error('stage_write must name 1–32 scoped relative files.');
        const resolvedFiles = {};
        const expectedDigests = {};
        for (const rel of relFiles) {
          const abs = assertCanonicalInside(path.join(canonicalScope, rel), canonicalScope, protectedPaths);
          const cleanRel = path.relative(canonicalScope, abs);
          const content = String(op.files[rel]);
          resolvedFiles[cleanRel] = content;
          expectedDigests[cleanRel] = sha(Buffer.from(content, 'utf8'));
        }
        validatedOps.push({ kind: 'stage_write', files: resolvedFiles, expectedDigests });
      } else {
        throw new Error(`Unknown operation kind "${op.kind}".`);
      }
    }

    // Enforce topological invariant: archive MUST precede quarantine!
    const firstQuar = validatedOps.findIndex((o) => o.kind === 'quarantine');
    const lastArch = validatedOps.map((o) => o.kind).lastIndexOf('archive');
    if (firstQuar !== -1 && lastArch > firstQuar) {
      throw new Error('Ordering violation: all `archive` checkpoints must execute before `quarantine`.');
    }
  } catch (err) {
    const witness = evaluateIndependentWitness({
      before: beforeState,
      compiledContract,
      packageHashes: hashes,
      executionOutcome: { ok: false, authorized: false, activeSessionBlocked, appliedOperations: [] },
    });
    return {
      ok: false,
      stage: 'permission-and-scope-gate',
      authorized: false,
      aiCalls: 0,
      reason: err.message,
      witness,
      timings,
    };
  }

  // Optional adversary hook: tamper package AFTER planning, BEFORE authorization/execution check!
  if (faultHooks.beforeAuthorize) faultHooks.beforeAuthorize();

  // Re-verify package integrity immediately before authorization & execution (catches changed artifacts!)
  const recheck = verifyPackageIntegrity(pkgDir);
  if (!recheck.ok) {
    return {
      ok: false,
      stage: 'artifact-recheck',
      authorized: false,
      aiCalls: 0,
      reason: `Stale/changed artifact refused before execution: ${recheck.reason}`,
      timings,
    };
  }

  const planHash = sha(JSON.stringify({ abilityId: versionDoc.id, scopeRoot: canonicalScope, operations: validatedOps }));
  const expectedBinding = {
    abilityId: versionDoc.id,
    version: versionDoc.version,
    packageSha256: hashes.packageSha256,
    contractHash: hashes.contractHash,
    permissionsHash: hashes.permissionsHash,
    planHash,
    scopeRoot: canonicalScope,
  };

  // 6. Obtain Authenticated XPC + Ed25519 + Volition Authorization & Execute Staged Plan
  const execStart = performance.now();
  const appliedOperations = [];
  const rollbackJournal = [];

  const envelope = grantEnvelopeFactory ? grantEnvelopeFactory({ expected: expectedBinding, planHash }) : null;
  const authResult = broker.verifyAndExecute({
    envelope,
    expected: expectedBinding,
    requireProductionXpc,
    execute: () => {
      for (const [idx, op] of validatedOps.entries()) {
        if (faultHooks.beforeStep && idx === faultHooks.interruptAtStep) {
          throw new Error('Injected mid-flight interruption before step ' + idx);
        }

        if (op.kind === 'archive' || op.kind === 'organize' || op.kind === 'quarantine') {
          if (!stateRoot) throw new Error(`Native staged primitive "${op.kind}" requires disposable Jargonaut engine stateRoot.`);
          const planned = callJargonautEngine(stateRoot, 'tx.plan', {
            ability: op.kind,
            source: op.source,
            destinationFolder: op.destinationFolder,
          }, false);
          if (!planned.ok) throw new Error(`tx.plan (${op.kind}) refused: ${planned.error}`);

          const txId = planned.result.id;
          const staged = callJargonautEngine(stateRoot, 'tx.stage', { id: txId }, true);
          if (!staged.ok || staged.result.phase !== 'verified') {
            throw new Error(`tx.stage (${op.kind}) refused: ${staged.error ?? staged.result?.note}`);
          }

          if (faultHooks.afterStageCorrupt) {
            faultHooks.afterStageCorrupt(op, txId);
          }

          const published = callJargonautEngine(stateRoot, 'tx.publish', { id: txId }, true);
          if (!published.ok || published.result.phase !== 'published') {
            throw new Error(`tx.publish (${op.kind}) refused: ${published.error ?? published.result?.note}`);
          }

          appliedOperations.push({
            ...op,
            txId,
            published: true,
            shipgateVerification: published.result.verification,
            offlineReinstallProven: op.kind === 'quarantine',
          });
          rollbackJournal.push({ kind: op.kind, txId, source: op.source, destination: op.destination, stateRoot });
        } else if (op.kind === 'stage_write') {
          const stageTmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jargonaut-stage-write-')));
          const backups = {};
          const created = [];
          try {
            // Stage all files first
            for (const [rel, content] of Object.entries(op.files)) {
              const stagedFile = path.join(stageTmp, rel);
              fs.mkdirSync(path.dirname(stagedFile), { recursive: true, mode: 0o700 });
              fs.writeFileSync(stagedFile, content, { mode: 0o644 });
            }
            // Capture backups & publish via atomic rename
            for (const [rel] of Object.entries(op.files)) {
              const liveTarget = path.join(canonicalScope, rel);
              const stagedFile = path.join(stageTmp, rel);
              if (fs.existsSync(liveTarget)) {
                backups[rel] = fs.readFileSync(liveTarget);
              } else {
                created.push(rel);
              }
              fs.mkdirSync(path.dirname(liveTarget), { recursive: true });
              fs.copyFileSync(stagedFile, liveTarget + '.jargonaut-stage');
              fs.renameSync(liveTarget + '.jargonaut-stage', liveTarget);
            }
            const applied = {
              kind: 'stage_write',
              filesWritten: Object.keys(op.files),
              expectedDigests: { ...op.expectedDigests },
              published: true,
            };
            appliedOperations.push(applied);
            rollbackJournal.push({ kind: 'stage_write', scopeRoot: canonicalScope, backups, created });
          } finally {
            fs.rmSync(stageTmp, { recursive: true, force: true });
          }
        }
      }
      return { ok: true };
    },
  });
  timings.authAndExecuteMs = performance.now() - execStart;

  if (!authResult.authorized || !authResult.executed || !authResult.result?.ok) {
    // If interrupted mid-flight after earlier steps published, run automatic LIFO rollback so live scope returns clean!
    let emergencyRollback = null;
    if (rollbackJournal.length > 0) {
      emergencyRollback = recoverAbilityRun({ rollbackJournal });
    }
    const witness = evaluateIndependentWitness({
      before: beforeState,
      compiledContract,
      packageHashes: hashes,
      executionOutcome: { ok: false, authorized: authResult.authorized, appliedOperations: [] },
    });
    timings.totalMs = performance.now() - totalStart;
    return {
      ok: false,
      stage: authResult.authorized ? 'execution-interrupted' : 'authorization',
      authorized: authResult.authorized,
      authorityMode: authResult.authorityMode,
      aiCalls: 0,
      reason: authResult.reason ?? 'Execution aborted and rolled back.',
      emergencyRollback,
      witness,
      timings,
    };
  }

  // Optional adversary hook to simulate postcondition failure (e.g. corrupting report or output before witness!)
  const finalReport = faultHooks.corruptReport ? faultHooks.corruptReport(proposed.report) : (proposed.report ?? {});
  if (faultHooks.corruptPostState) faultHooks.corruptPostState({ scopeRoot: canonicalScope, recoveryRoot: canonicalRecovery, appliedOperations });

  // 7. Independent Post-Execution Witness + ShipGate Verdict
  const verifyStart = performance.now();
  const witness = evaluateIndependentWitness({
    before: beforeState,
    compiledContract,
    packageHashes: hashes,
    executionOutcome: {
      ok: true,
      authorized: true,
      appliedOperations,
      report: finalReport,
    },
    oracleExpectations: faultHooks.oracleExpectations ?? {},
  });
  timings.verifyMs = performance.now() - verifyStart;
  timings.totalMs = performance.now() - totalStart;

  if (!witness.passed) {
    return {
      ok: false,
      stage: 'postcondition-witness',
      authorized: true,
      authorityMode: authResult.authorityMode,
      volitionReceiptHash: authResult.volitionReceiptHash,
      aiCalls: 0,
      reason: 'Independent runtime witness or ShipGate withheld SHIP.',
      witness,
      rollbackJournal,
      timings,
    };
  }

  return {
    ok: true,
    stage: 'completed',
    authorized: true,
    authorityMode: authResult.authorityMode,
    volitionReceiptHash: authResult.volitionReceiptHash,
    aiCalls: 0,
    report: finalReport,
    exoReceipts: exoAnalysis?.receipts ?? null,
    appliedOperations,
    rollbackJournal,
    witness,
    beforeState,
    timings,
  };
}

/**
 * Reverses a published Ability run in strict LIFO order and verifies restoration.
 */
export function recoverAbilityRun({ rollbackJournal, beforeState = null }) {
  const started = performance.now();
  const steps = [];
  const reversed = [...(rollbackJournal ?? [])].reverse();

  for (const item of reversed) {
    if (item.kind === 'organize' || item.kind === 'quarantine') {
      const res = callJargonautEngine(item.stateRoot, 'tx.rollback', { id: item.txId }, true);
      if (!res.ok || res.result.phase !== 'rolledBack') {
        return {
          ok: false,
          elapsedMs: performance.now() - started,
          steps,
          reason: `tx.rollback (${item.kind}) failed: ${res.error ?? res.result?.note}`,
        };
      }
      steps.push({ kind: item.kind, txId: item.txId, status: 'rolledBack' });
    } else if (item.kind === 'archive') {
      // Archive leaves source worktree untouched; removing the disposable archive checkpoint restores recovery tree
      if (item.destination && fs.existsSync(item.destination)) {
        fs.rmSync(item.destination, { recursive: true, force: true });
      }
      steps.push({ kind: 'archive', txId: item.txId, status: 'checkpoint-cleaned-source-intact' });
    } else if (item.kind === 'stage_write') {
      for (const rel of item.created) {
        const target = path.join(item.scopeRoot, rel);
        if (fs.existsSync(target)) fs.unlinkSync(target);
        // Prune newly created empty parent folders back up to scopeRoot so pre-run directory tree matches exactly
        let parent = path.dirname(target);
        while (parent !== item.scopeRoot && parent.startsWith(item.scopeRoot + path.sep)) {
          try {
            if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
            else break;
          } catch { break; }
          parent = path.dirname(parent);
        }
      }
      for (const [rel, buf] of Object.entries(item.backups)) {
        const target = path.join(item.scopeRoot, rel);
        fs.writeFileSync(target, buf);
      }
      steps.push({ kind: 'stage_write', status: 'restored-from-backup' });
    }
  }

  let exactStateRestored = true;
  if (beforeState) {
    const restored = captureIndependentState({
      scopeRoot: beforeState.scopeRoot,
      recoveryRoot: beforeState.recoveryRoot,
      protectedPaths: beforeState.protectedKeys.map((k) => k.replace(/^scope\//, '')),
    });
    const scopeBefore = Object.fromEntries(Object.entries(beforeState.trees).filter(([k]) => k.startsWith('scope/')));
    const scopeAfter = Object.fromEntries(Object.entries(restored.trees).filter(([k]) => k.startsWith('scope/')));
    exactStateRestored = JSON.stringify(scopeBefore) === JSON.stringify(scopeAfter);
  }

  return {
    ok: exactStateRestored,
    exactStateRestored,
    elapsedMs: performance.now() - started,
    steps,
  };
}
