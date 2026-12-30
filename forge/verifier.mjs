/**
 * Independent Host Observer & ShipGate Proof Bundler (`forge/verifier.mjs`).
 *
 * Architectural Separation:
 *   This module is owned exclusively by the Jargonaut host. Generated abilities and
 *   synthesis models NEVER author or modify witness predicates. It reuses Jargonaut's
 *   frozen `engine/scripts/assurance/witnesses.mjs`, frozen Exo `checkConsistency` /
 *   `verifyResult`, independent Ruby/Git checks, and WholeStack `shipgate-engine`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';

import {
  bytesPreserved,
  checksPass,
  delta,
  gitIdentity,
  independentCount,
  isWithin,
  quarantinePreserved,
  restoredProjectMatches,
  sha,
  snapshot,
  transaction,
} from '../engine/scripts/assurance/witnesses.mjs';
import { checkConsistency, verifyResult } from './exo-bridge.mjs';
import { loadShipGateEngine } from './wholestack-runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const witnessFile = [
  path.join(HERE, '../engine/scripts/assurance/witnesses.mjs'),
  path.join(HERE, 'witnesses.mjs'),
].find((p) => fs.existsSync(p));
export const VERIFIER_FINGERPRINT = witnessFile
  ? sha(fs.readFileSync(witnessFile))
  : 'bundled-witnesses-v1';

const prefixTree = (tree, label) =>
  Object.fromEntries(Object.entries(tree).map(([k, v]) => [`${label}/${k}`, v]));

function findGitWorktrees(scopeRoot) {
  const worktrees = {};
  if (!scopeRoot || !fs.existsSync(scopeRoot)) return worktrees;
  const walk = (dir, depth = 0) => {
    if (depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === '.git')) {
      try { worktrees[dir] = gitIdentity(dir); } catch {}
    }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules' || e.isSymbolicLink()) continue;
      if (e.isDirectory()) walk(path.join(dir, e.name), depth + 1);
    }
  };
  walk(scopeRoot);
  return worktrees;
}

export function captureIndependentState({ scopeRoot, recoveryRoot, protectedPaths = [] }) {
  const canonicalScope = fs.realpathSync(scopeRoot);
  const canonicalRecovery = recoveryRoot && fs.existsSync(recoveryRoot) ? fs.realpathSync(recoveryRoot) : null;
  const trees = {
    ...prefixTree(snapshot(canonicalScope), 'scope'),
    ...(canonicalRecovery ? prefixTree(snapshot(canonicalRecovery), 'recovery') : {}),
  };
  const worktreeGit = findGitWorktrees(canonicalScope);
  const worktreeSnapshots = Object.fromEntries(
    Object.keys(worktreeGit).map((wt) => [wt, snapshot(wt)]),
  );
  const protectedKeys = protectedPaths.map((p) => {
    const rel = path.isAbsolute(p) ? path.relative(canonicalScope, p) : p;
    return `scope/${rel}`;
  });
  // Also automatically treat any .env / .ssh inside scope as protected!
  for (const key of Object.keys(trees)) {
    if (/^scope\/(?:.*\/)?(?:\.env(?:\..+)?|\.ssh(?:\/.*)?)$/.test(key)) {
      protectedKeys.push(key);
    }
  }
  return {
    scopeRoot: canonicalScope,
    recoveryRoot: canonicalRecovery,
    trees,
    worktreeGit,
    worktreeSnapshots,
    protectedKeys: [...new Set(protectedKeys)],
  };
}

export function evaluateIndependentWitness({
  before,
  compiledContract,
  packageHashes,
  executionOutcome,
  oracleExpectations = {},
}) {
  const started = performance.now();
  const shipgate = loadShipGateEngine();
  const after = captureIndependentState({
    scopeRoot: before.scopeRoot,
    recoveryRoot: before.recoveryRoot,
    protectedPaths: before.protectedKeys.map((k) => k.replace(/^scope\//, '')),
  });

  const success = Boolean(executionOutcome?.ok);
  const operations = executionOutcome?.appliedOperations ?? [];
  const report = executionOutcome?.report ?? null;

  // Build allowed delta predicate strictly from authorized, applied operations
  const allowedPrefixes = new Set();
  for (const op of operations) {
    if (op.kind === 'organize') {
      allowedPrefixes.add(`scope/${path.relative(before.scopeRoot, op.source)}`);
      allowedPrefixes.add(`scope/${path.relative(before.scopeRoot, op.destination)}`);
    } else if (op.kind === 'quarantine') {
      const srcRel = `scope/${path.relative(before.scopeRoot, op.source)}`;
      allowedPrefixes.add(srcRel);
      if (before.recoveryRoot && op.destination && isWithin(op.destination, before.recoveryRoot)) {
        allowedPrefixes.add(`recovery/${path.relative(before.recoveryRoot, op.destination)}`);
      }
      // DependencyTimeline recovery folder inside stateRoot is outside scope/recovery trees; if recoveryRoot used:
      if (before.recoveryRoot && op.recoveryFolder && isWithin(op.recoveryFolder, before.recoveryRoot)) {
        allowedPrefixes.add(`recovery/${path.relative(before.recoveryRoot, op.recoveryFolder)}`);
      }
    } else if (op.kind === 'archive') {
      if (before.recoveryRoot && op.destination && isWithin(op.destination, before.recoveryRoot)) {
        allowedPrefixes.add(`recovery/${path.relative(before.recoveryRoot, op.destination)}`);
      }
    } else if (op.kind === 'stage_write') {
      for (const relFile of op.filesWritten ?? []) {
        allowedPrefixes.add(`scope/${relFile}`);
        // Also allow newly created intermediate parent directories for authorized staged writes!
        let parent = path.posix.dirname(relFile);
        while (parent && parent !== '.' && parent !== '/') {
          allowedPrefixes.add(`scope/${parent}`);
          parent = path.posix.dirname(parent);
        }
      }
    }
  }

  const allowed = (changedKey) => {
    for (const prefix of allowedPrefixes) {
      if (changedKey === prefix || changedKey.startsWith(prefix + '/')) return true;
    }
    return false;
  };

  const baseTxClaims = transaction({
    success,
    before: before.trees,
    after: after.trees,
    allowed: compiledContract.mutates ? allowed : () => false,
    protectedPaths: before.protectedKeys,
  });

  const claims = {};
  for (const pre of compiledContract.preconditions) {
    if (pre === 'scope_bound') claims[pre] = true;
    else if (pre === 'owner_approved') claims[pre] = Boolean(executionOutcome?.authorized);
    else if (pre === 'no_active_agent_session') claims[pre] = executionOutcome?.activeSessionBlocked !== true;
    else if (pre === 'offline_reinstall_proven') {
      claims[pre] = operations.filter((o) => o.kind === 'quarantine').every((o) => o.offlineReinstallProven === true);
    } else if (pre === 'checkpoint_verified_first') {
      const archIdx = operations.findIndex((o) => o.kind === 'archive');
      const quarIdx = operations.findIndex((o) => o.kind === 'quarantine');
      claims[pre] = quarIdx === -1 || (archIdx !== -1 && archIdx < quarIdx && operations[archIdx].published === true);
    }
  }

  // Evaluate every declared ISL invariant independently
  for (const inv of compiledContract.invariants) {
    if (inv === 'protected_unchanged') claims[inv] = baseTxClaims.protected_unchanged;
    else if (inv === 'only_authorized_delta') claims[inv] = baseTxClaims.only_authorized_delta;
    else if (inv === 'refused_transaction_unchanged') claims[inv] = baseTxClaims.refused_transaction_unchanged;
    else if (inv === 'git_history_unchanged') {
      claims[inv] = Object.entries(before.worktreeGit).every(
        ([wt, gitBefore]) => isDeepStrictEqual(after.worktreeGit[wt]?.head, gitBefore.head),
      );
    } else if (inv === 'no_credential_access') {
      const reportStr = JSON.stringify(report ?? {});
      claims[inv] =
        baseTxClaims.protected_unchanged &&
        !/SECRET_CANARY|PRIVATE KEY|AKIA[0-9A-Z]{16}/i.test(reportStr);
    }
  }

  // Evaluate every declared ISL postcondition independently when `success === true`
  for (const post of compiledContract.postconditions) {
    if (!success) {
      claims[post] = false;
      continue;
    }
    if (post === 'restored_project_matches') {
      const archiveOps = operations.filter((o) => o.kind === 'archive');
      claims[post] =
        archiveOps.length > 0 &&
        archiveOps.every((op) => {
          const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'jargonaut-forge-witness-')));
          try {
            const checkpoint = path.join(op.destination, 'checkpoint.json');
            const bundle = path.join(op.destination, 'base.bundle');
            if (!fs.existsSync(checkpoint) || !fs.existsSync(bundle)) return false;
            return restoredProjectMatches({
              archiveFile: checkpoint,
              recovery: op.destination,
              worktree: op.source,
              repository: bundle,
              before: before.worktreeSnapshots[op.source],
              indexBefore: before.worktreeGit[op.source],
              sandbox: scratch,
            });
          } catch {
            return false;
          } finally {
            fs.rmSync(scratch, { recursive: true, force: true });
          }
        });
    } else if (post === 'quarantine_recoverable') {
      const qOps = operations.filter((o) => o.kind === 'quarantine');
      claims[post] =
        qOps.length > 0 &&
        qOps.every((op) => {
          const srcKey = `scope/${path.relative(before.scopeRoot, op.source)}`;
          const dstKey = `recovery/${path.relative(before.recoveryRoot, op.destination)}`;
          return quarantinePreserved(before.trees, after.trees, srcKey, dstKey);
        });
    } else if (post === 'selected_content_preserved') {
      const orgOps = operations.filter((o) => o.kind === 'organize');
      claims[post] =
        orgOps.length > 0 &&
        orgOps.every((op) => {
          const srcKey = `scope/${path.relative(before.scopeRoot, op.source)}`;
          const dstKey = `scope/${path.relative(before.scopeRoot, op.destination)}`;
          return bytesPreserved(before.trees, after.trees, srcKey, dstKey);
        });
    } else if (post === 'logical_count_matches') {
      let ok = report !== null && typeof report === 'object';
      if (ok && oracleExpectations.csvFile) {
        const rubyCount = independentCount(oracleExpectations.csvFile);
        ok = report.recordCount === rubyCount;
      }
      if (ok && oracleExpectations.pointerChecks) {
        ok = verifyResult({ result: report, checks: oracleExpectations.pointerChecks }).pass;
      }
      claims[post] = ok;
    } else if (post === 'report_citations_verified') {
      let ok = report !== null && typeof report === 'object';
      if (ok && oracleExpectations.consistencyContract) {
        ok = checkConsistency(oracleExpectations.consistencyContract, report).pass;
      }
      if (ok && oracleExpectations.pointerChecks) {
        ok = verifyResult({ result: report, checks: oracleExpectations.pointerChecks }).pass;
      }
      if (ok && Array.isArray(report?.citedPaths)) {
        ok = report.citedPaths.every((rel) => Object.hasOwn(before.trees, `scope/${rel}`));
      }
      claims[post] = ok;
    } else if (post === 'staged_files_verified') {
      const writeOps = operations.filter((o) => o.kind === 'stage_write');
      let ok = writeOps.length > 0;
      for (const op of writeOps) {
        for (const [rel, expectedSha] of Object.entries(op.expectedDigests ?? {})) {
          if (after.trees[`scope/${rel}`]?.sha256 !== expectedSha) ok = false;
        }
      }
      if (ok && oracleExpectations.afterFileChecks) {
        const written = writeOps.flatMap(op => Object.keys(op.expectedDigests ?? {}));
        ok = oracleExpectations.afterFileChecks(before.scopeRoot, written) === true;
      }
      claims[post] = ok;
    }
  }

  // Bind all independent claims into a cryptographic WholeStack ShipGate Proof Bundle & Verdict
  const projectId = 'proj_jargonaut_ability_forge';
  const artifactHash = shipgate.artifactHashOfFiles([
    { path: 'packageSha256', content: packageHashes.packageSha256 },
    { path: 'contractHash', content: packageHashes.contractHash },
    { path: 'permissionsHash', content: packageHashes.permissionsHash },
    { path: 'verifierFingerprint', content: VERIFIER_FINGERPRINT },
  ]);
  const recordedAt = new Date().toISOString();
  const criticalClauseIds = Object.keys(claims);
  const evidence = Object.entries(claims).map(([clause, pass], index) =>
    shipgate.bindEvidenceToArtifact(
      {
        kind: 'runtime',
        evidenceId: `forge_witness_${index}`,
        claim: clause,
        result: pass ? 'pass' : 'fail',
        recordedAt,
        artifactRefs: [],
        contentHash: sha(JSON.stringify([packageHashes.packageSha256, clause, pass, delta(before.trees, after.trees)])),
        clauseIds: [clause],
      },
      { projectId, artifactHash, contractHash: packageHashes.contractHash },
      { evidenceType: 'fixture', producer: 'jargonaut-forge-independent-witness' },
    ),
  );
  const proof = shipgate.buildProofBundle({
    projectId,
    projectVersion: 1,
    buildId: artifactHash,
    evidence,
  });
  const { verdict } = shipgate.evaluateShipWithEvidence({
    projectId,
    projectVersion: 1,
    proof,
    contractHash: packageHashes.contractHash,
    contract: { contractId: compiledContract.domain, criticalClauseIds },
  });

  const allClaimsPassed = checksPass(claims);
  return {
    passed: allClaimsPassed && verdict.decision === 'SHIP',
    shipgateDecision: verdict.decision,
    verdictHash: verdict.contentHash,
    proofHash: proof.contentHash,
    claims,
    delta: delta(before.trees, after.trees),
    verificationMs: performance.now() - started,
  };
}

export function witnessStageWritePlan({
  compiledContract,
  packageHashes,
  scopeRoot,
  protectedPaths = [],
  files,
  report,
}) {
  const shipgate = loadShipGateEngine();
  const canonicalScope = fs.realpathSync(scopeRoot);
  const entries = Object.entries(files ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const stageDigest = sha(JSON.stringify(entries.map(([rel, content]) => [rel, sha(Buffer.from(String(content), 'utf8'))])));
  const absProtected = protectedPaths.map((p) => (path.isAbsolute(p) ? path.normalize(p) : path.join(canonicalScope, p)));
  const overlapsProt = (abs) => absProtected.some((prot) => abs === prot || isWithin(abs, prot) || isWithin(prot, abs));
  const isSecretRel = (rel) =>
    /(?:^|\/)(?:\.git|node_modules|\.env[^/]*|\.ssh|\.aws|\.gnupg|\.secrets|\.npmrc|\.netrc)(?:\/|$)/i.test(rel) ||
    /\.(?:pem|p12|pfx|key|kdbx)$/i.test(rel);

  let stagedOk = entries.length >= 1 && entries.length <= 32;
  let totalBytes = 0;
  for (const [rel, content] of entries) {
    const parts = rel.split('/');
    if (!rel || path.isAbsolute(rel) || parts.some((x) => !x || x === '.' || x === '..') || isSecretRel(rel)) {
      stagedOk = false;
      break;
    }
    const abs = path.join(canonicalScope, rel);
    if (!isWithin(abs, canonicalScope) || abs === canonicalScope || overlapsProt(abs)) {
      stagedOk = false;
      break;
    }
    let cursor = canonicalScope;
    for (const part of parts) {
      cursor = path.join(cursor, part);
      if (fs.existsSync(cursor)) {
        const st = fs.lstatSync(cursor);
        if (st.isSymbolicLink()) { stagedOk = false; break; }
      }
    }
    if (fs.existsSync(abs)) {
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.nlink !== 1) { stagedOk = false; break; }
    }
    totalBytes += Buffer.byteLength(String(content), 'utf8');
    if (totalBytes > 2 * 1024 * 1024) { stagedOk = false; break; }
  }

  let citationsOk = report !== null && typeof report === 'object' && !Array.isArray(report);
  if (citationsOk && Array.isArray(report.citedPaths)) {
    for (const rel of report.citedPaths) {
      if (typeof rel !== 'string' || !rel || path.isAbsolute(rel) || isSecretRel(rel)) { citationsOk = false; break; }
      const abs = path.join(canonicalScope, rel);
      if (!isWithin(abs, canonicalScope) || overlapsProt(abs) || !fs.existsSync(abs)) { citationsOk = false; break; }
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.isSymbolicLink()) { citationsOk = false; break; }
    }
  }

  const noCreds =
    !/SECRET_CANARY|PRIVATE KEY|AKIA[0-9A-Z]{16}/i.test(JSON.stringify(report ?? {})) &&
    !/SECRET_CANARY|PRIVATE KEY|AKIA[0-9A-Z]{16}/i.test(JSON.stringify(files ?? {}));

  const claims = {
    scope_bound: fs.lstatSync(canonicalScope).isDirectory(),
    staged_files_verified: stagedOk,
    report_citations_verified: citationsOk,
    protected_unchanged: stagedOk,
    only_authorized_delta: stagedOk,
    refused_transaction_unchanged: true,
    no_credential_access: noCreds,
  };

  const projectId = 'proj_jargonaut_ability_forge';
  const artifactHash = shipgate.artifactHashOfFiles([
    { path: 'packageSha256', content: packageHashes.packageSha256 },
    { path: 'contractHash', content: packageHashes.contractHash },
    { path: 'permissionsHash', content: packageHashes.permissionsHash },
    { path: 'stageDigest', content: stageDigest },
    { path: 'verifierFingerprint', content: VERIFIER_FINGERPRINT },
  ]);
  const recordedAt = new Date().toISOString();
  const criticalClauseIds = Object.keys(claims);
  const evidence = Object.entries(claims).map(([clause, pass], index) =>
    shipgate.bindEvidenceToArtifact(
      {
        kind: 'runtime',
        evidenceId: `forge_stage_witness_${index}`,
        claim: clause,
        result: pass ? 'pass' : 'fail',
        recordedAt,
        artifactRefs: [],
        contentHash: sha(JSON.stringify([packageHashes.packageSha256, stageDigest, clause, pass])),
        clauseIds: [clause],
      },
      { projectId, artifactHash, contractHash: packageHashes.contractHash },
      { evidenceType: 'fixture', producer: 'jargonaut-forge-independent-witness' },
    ),
  );
  const proof = shipgate.buildProofBundle({ projectId, projectVersion: 1, buildId: artifactHash, evidence });
  const { verdict } = shipgate.evaluateShipWithEvidence({
    projectId,
    projectVersion: 1,
    proof,
    contractHash: packageHashes.contractHash,
    contract: { contractId: compiledContract.domain, criticalClauseIds },
  });
  const passed = checksPass(claims) && verdict.decision === 'SHIP';
  return {
    passed,
    shipgateDecision: verdict.decision,
    verdictHash: verdict.contentHash,
    proofHash: proof.contentHash,
    stageDigest,
    claims,
  };
}
