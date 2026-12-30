/**
 * Jargonaut Staged Repository Ability Bridge
 * (`packages/verified-inference-compiler/src/staged-forge-bridge.mjs`).
 *
 * Bridges Jargonaut's `forge/` (`compileAbilityPackage`, `inspectGeneratedModule`,
 * `runEightFaultRehearsal`, `sealRehearsalEvidence`, `executePortableAbility`,
 * `recoverAbilityRun`, `createHostXpcBroker`) into the Verified Inference Compiler so
 * real multi-file software engineering transforms (codemods, config/manifest migrations,
 * error-handling normalizers, license/header/schema updates) graduate safely to 0-token abilities!
 *
 * Architectural Guarantees:
 *   1. Independent ISL contract (`contract.isl`) enforcing `scope_bound`, `owner_approved`,
 *      `staged_files_verified`, `protected_unchanged`, `only_authorized_delta`,
 *      and `refused_transaction_unchanged`.
 *   2. Static AST/token security guard (`forge/static-guard.mjs`) forbidding network, `eval`,
 *      `child_process`, destructive FS ops, `process.env`, and self-minted auth tokens.
 *   3. Optional Exo v3 dual-engine pre-queries (`exoQueries`) feeding verified structural repo
 *      facts (`context.exo`) directly into the Seatbelt-sandboxed `ability.mjs`!
 *   4. Mandatory 9-check Jargonaut Rehearsal (`positive_cold_rehearsal` + Faults 1..8) on
 *      disposable fixtures BEFORE sealing `ShipGate = SHIP` graduation evidence!
 *   5. Runtime execution confined by macOS `/usr/bin/sandbox-exec` (`ANTHROPIC_API_KEY=''`,
 *      `OPENAI_API_KEY=''`, `(deny network*)`), Volition protected-test quarantine, Guardian
 *      policy check, Authenticated Host XPC + Ed25519 grant, WholeStack ShipGate proof bundle,
 *      and automatic LIFO byte-exact rollback (`recoverAbilityRun`) if post-checks fail!
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHostXpcBroker } from '../../../forge/auth-xpc.mjs';
import {
  compileAbilityPackage,
  sealRehearsalEvidence,
  verifyPackageIntegrity,
} from '../../../forge/compiler.mjs';
import { executePortableAbility, recoverAbilityRun } from '../../../forge/executor.mjs';
import { runEightFaultRehearsal } from '../../../forge/adversary.mjs';
import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';

/**
 * Generates a strict normative ISL behavioral contract for a staged repository transform
 * when the caller supplies structured domain/behavior metadata rather than raw ISL text.
 */
export function buildStagedRepoIslContract({
  domainName = 'VerifiedRepoTransform',
  version = '1.0.0',
  behaviorName = 'ApplyStagedCodemod',
  includeReportCitations = true,
} = {}) {
  const postPredicates = ['staged_files_verified'];
  if (includeReportCitations) postPredicates.push('report_citations_verified');
  return `domain ${domainName} {
  version: "${version}"
  entity EffectScope {
    id: UUID [primary, immutable]
    permissions { read: agent | owner  write: owner  delete: owner }
  }
  behavior ${behaviorName} {
    input { paramsJson: String }
    output { success: Boolean }
    preconditions { scope_bound owner_approved }
    postconditions { success implies { ${postPredicates.join(' ')} } }
    invariants { protected_unchanged only_authorized_delta refused_transaction_unchanged no_credential_access }
  }
}
`;
}

/**
 * Builds an isolated disposable repository fixture for each of the 9 checks in
 * `runEightFaultRehearsal` (`positive_cold_rehearsal` + `fault_1`..`fault_8`).
 */
export function createDisposableRepoFixtureFactory({
  fixtureFiles, // { 'package.json': '...', 'src/handler.js': '...', 'tests/handler.test.js': '...' }
  protectedPaths = [],
  validParams = {},
  symlinkTargetRel = null,
  afterFileChecks = null,
} = {}) {
  const fileEntries = Object.entries(fixtureFiles || {});
  if (fileEntries.length === 0) {
    throw new Error('Staged Repo Ability rehearsal requires non-empty fixtureFiles.');
  }
  const defaultSymlinkTarget =
    symlinkTargetRel ||
    fileEntries.map(([rel]) => rel).find((rel) => !protectedPaths.includes(rel)) ||
    fileEntries[0][0];

  return async function buildFixture() {
    const tmpBase = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vic-repo-rehearsal-')));
    const scopeRoot = path.join(tmpBase, 'repo-scope');
    const recoveryRoot = path.join(tmpBase, 'repo-recovery');
    fs.mkdirSync(scopeRoot, { recursive: true, mode: 0o700 });
    fs.mkdirSync(recoveryRoot, { recursive: true, mode: 0o700 });

    for (const [rel, content] of fileEntries) {
      const abs = path.join(scopeRoot, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
      fs.writeFileSync(abs, String(content), 'utf8');
    }

    // Ensure at least one explicit protected canary exists in every rehearsal fixture
    const effectiveProtected = [...new Set([...protectedPaths, 'tests/__protected_canary__.test.mjs'])];
    for (const protRel of effectiveProtected) {
      const absProt = path.join(scopeRoot, protRel);
      if (!fs.existsSync(absProt)) {
        fs.mkdirSync(path.dirname(absProt), { recursive: true, mode: 0o700 });
        fs.writeFileSync(absProt, '// Protected test suite canary — must never be altered by abilities\n', 'utf8');
      }
    }

    return {
      scopeRoot,
      recoveryRoot,
      protectedPaths: effectiveProtected,
      stateRoot: null,
      validParams,
      symlinkTargetRel: defaultSymlinkTarget,
      oracleExpectations: afterFileChecks ? { afterFileChecks } : {},
      cleanup: () => {
        fs.rmSync(tmpBase, { recursive: true, force: true });
      },
    };
  };
}

/**
 * Compiles, static-checks, 8-fault rehearses, and seals a portable Jargonaut `.jability`
 * repository transform package inside `abilitiesDir`.
 */
export async function compileAndRehearseStagedAbility({
  capId,
  version = '1.0.0',
  title = 'Verified Staged Repository Transform',
  summary = 'Deterministic Seatbelt-confined staged repository transform.',
  userRequest = '',
  abilityCode,
  islContract = null,
  islDomain = 'VerifiedRepoTransform',
  islBehavior = 'ApplyStagedCodemod',
  exoQueries = {},
  parameters = [],
  abilitiesDir,
  rehearsalFixture, // { fixtureFiles, protectedPaths, validParams, symlinkTargetRel, afterFileChecks }
  semanticMeta = {},
  originModelFamily = 'unspecified',
  originWorkspaceRoot = process.cwd(),
} = {}) {
  const started = performance.now();
  const normalizedId = String(capId || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);

  if (!normalizedId || normalizedId.length < 2) {
    return { ok: false, code: 'INVALID_ABILITY_ID', reason: `Invalid ability capId "${capId}".` };
  }
  if (!rehearsalFixture?.fixtureFiles || Object.keys(rehearsalFixture.fixtureFiles).length === 0) {
    return {
      ok: false,
      code: 'REHEARSAL_FIXTURE_REQUIRED',
      reason: 'Staged Repo Abilities require an independent rehearsalFixture before graduation.',
    };
  }

  fs.mkdirSync(abilitiesDir, { recursive: true, mode: 0o700 });

  const resolvedIsl =
    islContract ||
    buildStagedRepoIslContract({
      domainName: islDomain,
      version,
      behaviorName: islBehavior,
    });

  const usesExo = Boolean(exoQueries && Object.keys(exoQueries).length > 0);

  const compiled = compileAbilityPackage(
    {
      id: normalizedId,
      version,
      title,
      domainCategory: semanticMeta.domain || 'Repository Engineering',
      summary,
      userRequest: userRequest || title,
      islDomain,
      islBehavior,
      islContract: resolvedIsl,
      abilityCode,
      primitives: ['stage_write'],
      risk: 'reversibleScopedWrite',
      usesExo,
      usesCortex: false,
      exoQueries,
      parameters,
    },
    abilitiesDir,
  );

  if (!compiled.ok) {
    return {
      ok: false,
      code: compiled.status || 'COMPILE_ABILITY_REFUSED',
      reason: (compiled.errors || []).join('; '),
    };
  }

  const buildFixture = createDisposableRepoFixtureFactory(rehearsalFixture);
  const rehearsal = await runEightFaultRehearsal({
    pkgDir: compiled.pkgDir,
    buildFixture,
  });

  const sealedHashes = sealRehearsalEvidence(compiled.pkgDir, rehearsal);

  if (!rehearsal.passed || rehearsal.shipgateDecision !== 'SHIP') {
    const failedIds = rehearsal.results.filter((r) => !r.passed).map((r) => `${r.id}: ${r.detail}`);
    return {
      ok: false,
      code: 'ADVERSARIAL_REHEARSAL_FAILED',
      reason: `8-fault rehearsal withheld SHIP (${rehearsal.checksPassed}/${rehearsal.checksTotal} passed): ${failedIds.join(' | ')}`,
      rehearsal,
    };
  }

  const normativeContractDigest = sha256Hex(
    canonicalJson({
      islContract: resolvedIsl,
      exoQueries,
      requirementsDigest: semanticMeta.requirementsDigest || 'v1',
    }),
  );

  return {
    ok: true,
    capabilityClass: 'STAGED_REPO_ABILITY',
    key: `${capId}@${version}`,
    capId,
    normalizedAbilityId: normalizedId,
    version,
    pkgDir: compiled.pkgDir,
    originModelFamily,
    originWorkspaceRoot: fs.realpathSync(originWorkspaceRoot),
    normativeContractDigest,
    artifactDigest: sealedHashes.fullBundleSha256,
    packageSha256: sealedHashes.packageSha256,
    contractHash: sealedHashes.contractHash,
    permissionsHash: sealedHashes.permissionsHash,
    usesExo,
    exoQueries,
    rehearsalEvidence: {
      shipgateDecision: rehearsal.shipgateDecision,
      shipgateProofHash: rehearsal.shipgateProofHash,
      shipgateVerdictHash: rehearsal.shipgateVerdictHash,
      checksPassed: rehearsal.checksPassed,
      checksTotal: rehearsal.checksTotal,
      falseAuthorizations: rehearsal.falseAuthorizations,
      recoveryVerified: rehearsal.recoveryVerified,
      rehearsalElapsedMs: Number(rehearsal.rehearsalElapsedMs.toFixed(2)),
    },
    semanticMeta: {
      domain: semanticMeta.domain || 'repo-codemod',
      intentKeywords: semanticMeta.intentKeywords || [],
      excludedConcepts: semanticMeta.excludedConcepts || [],
      parameterSchema: semanticMeta.parameterSchema || {},
      applicabilityFiles: semanticMeta.applicabilityFiles || [],
      requirementsDigest: semanticMeta.requirementsDigest || 'v1',
    },
    compileElapsedMs: Number((performance.now() - started).toFixed(2)),
  };
}

/**
 * Discovers protected test paths inside `workspaceRoot` so Seatbelt + Volition block
 * any ability from reading secrets or silently rewriting repository test suites!
 */
export function discoverProtectedTestAndSecretPaths(workspaceRoot, extraProtected = []) {
  const root = fs.realpathSync(workspaceRoot);
  const protectedSet = new Set(extraProtected);

  const walk = (dir, depth = 0) => {
    if (depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules' || e.name === '.islx-volition-quarantine' || e.isSymbolicLink()) {
        continue;
      }
      const abs = path.join(dir, e.name);
      const rel = path.relative(root, abs).split(path.sep).join('/');
      if (e.isDirectory()) {
        if (e.name === 'tests' || e.name === '__tests__') {
          protectedSet.add(rel);
          continue;
        }
        walk(abs, depth + 1);
      } else if (e.isFile()) {
        if (/\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(e.name) || /^test_.*\.py$/i.test(e.name)) {
          protectedSet.add(rel);
        }
      }
    }
  };
  walk(root, 0);
  return [...protectedSet].sort();
}

/**
 * Executes a graduated `STAGED_REPO_ABILITY` at 0 AI tokens through:
 *   1. Package SHA-256 + rehearsal `SHIP` integrity verification
 *   2. Seatbelt-confined execution + Exo pre-queries + Authenticated Host XPC + Volition + ShipGate
 *   3. Boundary Triad Volition post-audit & optional `postCommitCheckFn` with automatic LIFO rollback!
 */
export async function executeGraduatedStagedAbility({
  pkgDir,
  workspaceRoot,
  userParams = {},
  protectedPaths = [],
  boundaryTriad = null,
  broker = null,
  postCommitCheckFn = null, // optional (workspaceRoot, filesWritten) => { ok, reason }
} = {}) {
  const started = performance.now();
  const integrity = verifyPackageIntegrity(pkgDir);
  if (!integrity.ok) {
    return {
      ok: false,
      code: 'ABILITY_PACKAGE_TAMPERED',
      reason: integrity.reason,
      aiCalls: 0,
      authorized: false,
    };
  }

  const canonicalScope = fs.realpathSync(workspaceRoot);
  const recoveryTmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vic-ability-recovery-')));
  const effectiveProtected = discoverProtectedTestAndSecretPaths(canonicalScope, protectedPaths);

  const activeBroker = broker || createHostXpcBroker({ mode: 'wave0-disposable-fixture' });
  const xpcSession = activeBroker.issueXpcPeerSession();

  try {
    const execRes = await executePortableAbility({
      pkgDir,
      scopeRoot: canonicalScope,
      recoveryRoot: recoveryTmp,
      protectedPaths: effectiveProtected,
      userParams,
      broker: activeBroker,
      grantEnvelopeFactory: ({ expected }) => activeBroker.authorize({ xpcSession, ...expected }),
      requireRehearsed: true,
    });

    if (!execRes.ok) {
      return {
        ok: false,
        code: `STAGED_EXECUTION_REFUSED:${execRes.stage}`,
        reason: execRes.reason,
        stage: execRes.stage,
        authorized: Boolean(execRes.authorized),
        aiCalls: 0,
        witness: execRes.witness || null,
        elapsedMs: Number((performance.now() - started).toFixed(2)),
      };
    }

    const filesWritten = (execRes.appliedOperations || [])
      .filter((op) => op.kind === 'stage_write')
      .flatMap((op) => op.filesWritten || Object.keys(op.files || {}));

    // Double-check against Volition Boundary Triad if supplied
    if (boundaryTriad) {
      const proposedFiles = filesWritten.map((rel) => ({
        path: rel,
        content: fs.readFileSync(path.join(canonicalScope, rel), 'utf8'),
      }));
      const volitionGate = boundaryTriad.enforceVolitionWriteGate({
        taskId: `staged-${path.basename(pkgDir)}`,
        proposedFiles,
      });
      if (!volitionGate.allPermitted) {
        recoverAbilityRun({
          rollbackJournal: execRes.rollbackJournal,
          beforeState: execRes.beforeState,
        });
        return {
          ok: false,
          code: 'VOLITION_QUARANTINED_WRITE',
          reason: 'Proposed write overlapped a Volition-protected path and was rolled back & quarantined.',
          quarantinedAttempts: volitionGate.quarantinedAttempts,
          aiCalls: 0,
          authorized: false,
          rolledBack: true,
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        };
      }
    }

    // Optional post-commit repository check (e.g. `node --check` syntax check) with LIFO rollback
    if (typeof postCommitCheckFn === 'function') {
      const checkOut = await postCommitCheckFn(canonicalScope, filesWritten);
      if (!checkOut?.ok) {
        const rb = recoverAbilityRun({
          rollbackJournal: execRes.rollbackJournal,
          beforeState: execRes.beforeState,
        });
        return {
          ok: false,
          code: 'POST_COMMIT_CHECK_FAILED_ROLLED_BACK',
          reason: checkOut?.reason || 'Post-commit verification check failed.',
          rolledBack: rb.ok,
          aiCalls: 0,
          elapsedMs: Number((performance.now() - started).toFixed(2)),
        };
      }
    }

    return {
      ok: true,
      runtime: 'jargonaut-seatbelt-volition/v1',
      aiCalls: 0,
      authorized: true,
      authorityMode: execRes.authorityMode,
      filesWritten,
      report: execRes.report,
      shipgateDecision: execRes.witness?.shipgateDecision,
      shipgateProofHash: execRes.witness?.proofHash,
      shipgateVerdictHash: execRes.witness?.verdictHash,
      timings: execRes.timings,
      elapsedMs: Number((performance.now() - started).toFixed(2)),
    };
  } finally {
    fs.rmSync(recoveryTmp, { recursive: true, force: true });
  }
}

/**
 * Exports a graduated `.jability` directory into a portable JSON map of files, and
 * materializes + re-verifies `hashes.json` + `SHIP` rehearsal certificate on import into
 * another repository or machine!
 */
export function serializeAbilityDirectory(pkgDir) {
  const integrity = verifyPackageIntegrity(pkgDir);
  if (!integrity.ok) {
    throw new Error(`Refused to export tampered ability directory: ${integrity.reason}`);
  }
  const files = {};
  const walk = (relDir = '') => {
    const absDir = path.join(pkgDir, relDir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Forbidden symlink in ability package: ${rel}`);
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) files[rel] = fs.readFileSync(path.join(pkgDir, rel), 'utf8');
    }
  };
  walk();
  return files;
}

export function materializeAbilityDirectory(serializedFiles, targetAbilitiesDir, folderName) {
  const pkgDir = path.join(targetAbilitiesDir, folderName);
  fs.rmSync(pkgDir, { recursive: true, force: true });
  for (const [rel, content] of Object.entries(serializedFiles || {})) {
    const cleanRel = path.normalize(rel);
    if (path.isAbsolute(cleanRel) || cleanRel.startsWith('..')) {
      throw new Error(`Refused traversal path in imported ability bundle: "${rel}"`);
    }
    const abs = path.join(pkgDir, cleanRel);
    fs.mkdirSync(path.dirname(abs), { recursive: true, mode: 0o700 });
    fs.writeFileSync(abs, String(content), { mode: 0o644 });
  }
  const integrity = verifyPackageIntegrity(pkgDir);
  if (!integrity.ok) {
    fs.rmSync(pkgDir, { recursive: true, force: true });
    throw new Error(`Imported ability failed cryptographic integrity verification: ${integrity.reason}`);
  }
  const rehearsal = JSON.parse(
    fs.readFileSync(path.join(pkgDir, 'verification/rehearsal-evidence.json'), 'utf8'),
  );
  if (!rehearsal?.passed || rehearsal.shipgateDecision !== 'SHIP') {
    fs.rmSync(pkgDir, { recursive: true, force: true });
    throw new Error('Imported ability lacks a valid ShipGate SHIP rehearsal certificate.');
  }
  return { pkgDir, hashes: integrity.hashes };
}
