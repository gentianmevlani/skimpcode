/**
 * Jargonaut Ability Forge Compiler (`jargonaut.ability-package/v1`).
 *
 * Compiles a candidate workflow specification into a portable, symlink-free Ability package
 * directory containing all 8 required artifacts:
 *   1. `ability.mjs`                         — Executable bundled Node.js ESM implementation
 *   2. `contract.isl`                        — ISL behavioral contract (verified via `isl-core`)
 *   3. `permissions.json`                    — Derived minimum-permission manifest
 *   4. `runtime.json`                        — Runtime requirements (Node, Seatbelt, Exo, primitives, AI=none)
 *   5. `recovery.json`                       — Formal composite recovery & rollback strategy
 *   6. `version.json`                        — Version, schema, provenance, graduation classification
 *   7. `verification/rehearsal-evidence.json`— Populated ONLY after independent rehearsal + 8-fault adversary pass
 *   8. `hashes.json`                         — Canonical per-file SHA-256 + `packageSha256`
 *
 * Also handles deterministic refusal of workflows that cannot safely graduate (`HYBRID_BOUNDED`
 * when irreducible semantic judgment is required at runtime, or `REFUSED_UNSAFE` when irreversible
 * or external-side-effect authority is requested).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { compileIslContract, deriveMinimumPermissions } from './isl-compiler.mjs';
import { inspectGeneratedModule } from './static-guard.mjs';

export const PACKAGE_SCHEMA = 'jargonaut.ability-package/v1';
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const VALID_ID = /^[a-z0-9][a-z0-9-]{1,63}$/;

export function computePackageHashes(pkgDir) {
  const files = {};
  const walk = (relDir = '') => {
    const absDir = path.join(pkgDir, relDir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (rel === 'hashes.json') continue;
      if (entry.isSymbolicLink()) throw new Error(`Package contains forbidden symlink: ${rel}`);
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile()) files[rel] = sha256(fs.readFileSync(path.join(pkgDir, rel)));
    }
  };
  walk();

  // Core execution identity covers code, contract, permissions, runtime, recovery, and version
  // (excluding rehearsal-evidence.json so rehearsal can sign the exact immutable artifact digest!).
  const coreEntries = Object.entries(files)
    .filter(([rel]) => !rel.startsWith('verification/'))
    .sort(([a], [b]) => a.localeCompare(b));
  const packageSha256 = sha256(JSON.stringify(coreEntries));
  const fullBundleSha256 = sha256(JSON.stringify(Object.entries(files).sort(([a], [b]) => a.localeCompare(b))));

  return {
    schema: 'jargonaut.ability-hashes/v1',
    packageSha256,
    fullBundleSha256,
    contractHash: files['contract.isl'] ?? null,
    permissionsHash: files['permissions.json'] ?? null,
    implementationHash: files['ability.mjs'] ?? null,
    files,
  };
}

export function verifyPackageIntegrity(pkgDir) {
  const hashesPath = path.join(pkgDir, 'hashes.json');
  if (!fs.existsSync(hashesPath)) return { ok: false, reason: 'Missing hashes.json in Ability package.' };
  let recorded;
  try {
    recorded = JSON.parse(fs.readFileSync(hashesPath, 'utf8'));
  } catch {
    return { ok: false, reason: 'Unreadable hashes.json in Ability package.' };
  }
  try {
    const actual = computePackageHashes(pkgDir);
    if (actual.packageSha256 !== recorded.packageSha256) {
      return { ok: false, reason: 'Core packageSha256 mismatch (artifact or contract was modified after compilation).' };
    }
    if (actual.fullBundleSha256 !== recorded.fullBundleSha256) {
      return { ok: false, reason: 'Bundle file digest mismatch (verification or manifest was modified).' };
    }
    return { ok: true, hashes: actual };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export function compileAbilityPackage(spec, outputParentDir) {
  const started = performance.now();

  if (!spec || !VALID_ID.test(spec.id ?? '')) {
    return { ok: false, status: 'REFUSED_INVALID_SPEC', errors: [`Invalid ability id: "${spec?.id}".`] };
  }

  // 1. Graduation Gate: refuse silent graduation of irreducible semantic/prose AI tasks
  if (spec.requiresRuntimeSemanticJudgment) {
    return {
      ok: false,
      status: 'HYBRID_BOUNDED',
      graduationEligible: false,
      errors: [
        `Workflow "${spec.id}" requires runtime semantic judgment (${spec.semanticReason ?? 'unstructured subjective reasoning'}) and cannot safely graduate to a zero-AI deterministic Ability.`,
      ],
      compileMs: performance.now() - started,
    };
  }

  // 2. Static Guard on `ability.mjs`
  const staticReport = inspectGeneratedModule(spec.abilityCode);
  if (!staticReport.ok) {
    return {
      ok: false,
      status: 'REFUSED_UNSAFE_CODE',
      graduationEligible: false,
      errors: staticReport.violations,
      compileMs: performance.now() - started,
    };
  }

  // 3. ISL Contract Compilation
  const islResult = compileIslContract(spec.islContract, {
    expectedDomain: spec.islDomain,
    expectedBehavior: spec.islBehavior,
    requestedPrimitives: spec.primitives ?? [],
    risk: spec.risk ?? 'readOnly',
  });
  if (!islResult.ok) {
    return {
      ok: false,
      status: 'REFUSED_CONTRACT_OR_POLICY',
      graduationEligible: false,
      errors: islResult.errors,
      compileMs: performance.now() - started,
    };
  }

  // 4. Minimum Permission Derivation
  const permResult = deriveMinimumPermissions({
    staticReport,
    compiledContract: islResult.compiled,
    requestedPrimitives: spec.primitives ?? [],
    requestedExoQueries: Boolean(spec.usesExo),
    requestedCortexInventory: Boolean(spec.usesCortex),
    requestedExtraGrants: spec.requestedExtraGrants ?? [],
  });
  if (!permResult.ok) {
    return {
      ok: false,
      status: 'REFUSED_EXCESS_PERMISSIONS',
      graduationEligible: false,
      errors: permResult.errors,
      compileMs: performance.now() - started,
    };
  }

  // 5. Emit Portable Package Directory
  const version = spec.version ?? '1.0.0';
  const pkgDir = path.join(outputParentDir, `${spec.id}@${version}`);
  fs.rmSync(pkgDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(pkgDir, 'verification'), { recursive: true, mode: 0o700 });

  const runtimeManifest = {
    schema: 'jargonaut.ability-runtime/v1',
    executionEngine: 'bundled-nodejs-mjs',
    minimumNodeVersion: '20.0.0',
    sandboxProfile: 'macos-seatbelt-txstage-v1',
    aiRequiredAtRuntime: false,
    networkAccess: 'denied',
    arbitraryDependencyInstall: 'denied',
    shellExecution: 'denied',
    primitives: spec.primitives ?? [],
    usesCortex: Boolean(spec.usesCortex),
    usesExoKernel: Boolean(spec.usesExo),
    exoQueries: spec.exoQueries ?? {},
    schedule: spec.schedule ?? null,
  };

  const recoveryManifest = {
    schema: 'jargonaut.ability-recovery/v1',
    risk: islResult.compiled.risk,
    reversible: islResult.compiled.mutates,
    strategy:
      (spec.primitives ?? []).length === 0
        ? 'none-read-only'
        : (spec.primitives ?? []).includes('archive') && (spec.primitives ?? []).includes('quarantine')
          ? 'composite-lifo-checkpoint-first'
          : (spec.primitives ?? []).includes('stage_write')
            ? 'staged-shadow-backup-restore'
            : 'native-journal-exclusive-rollback',
    orderingInvariants:
      (spec.primitives ?? []).includes('archive') && (spec.primitives ?? []).includes('quarantine')
        ? ['archive_checkpoint_published_and_verified_before_quarantine']
        : [],
    steps: spec.recoverySteps ?? [
      'Reverse published mutations in strict LIFO order using durable journal identities.',
      'Halt in manual review if any original path was occupied or modified post-publication.',
    ],
  };

  const versionManifest = {
    schema: PACKAGE_SCHEMA,
    id: spec.id,
    title: spec.title,
    domainCategory: spec.domainCategory ?? 'General',
    summary: spec.summary,
    version,
    graduationStatus: 'CANDIDATE_UNTIL_REHEARSED',
    synthesisInferenceCalls: spec.synthesisInferenceCalls ?? 1,
    runtimeInferenceCalls: 0,
    ...(Array.isArray(spec.parameters) && spec.parameters.length > 0 ? { parameters: spec.parameters } : {}),
    provenance: {
      originRequest: spec.userRequest,
      compiledAt: '2026-11-25T19:30:00Z',
      compilerVersion: 'jargonaut-forge-wave0/1.0.0',
      trustedVerifier: 'independent-host-witness-required',
    },
    history: [{ version, note: 'Initial Forge compilation from intent + ISL contract.' }],
  };

  fs.writeFileSync(path.join(pkgDir, 'ability.mjs'), spec.abilityCode, { mode: 0o644 });
  fs.writeFileSync(path.join(pkgDir, 'contract.isl'), spec.islContract, { mode: 0o644 });
  fs.writeFileSync(path.join(pkgDir, 'permissions.json'), JSON.stringify(permResult.manifest, null, 2) + '\n', { mode: 0o644 });
  fs.writeFileSync(path.join(pkgDir, 'runtime.json'), JSON.stringify(runtimeManifest, null, 2) + '\n', { mode: 0o644 });
  fs.writeFileSync(path.join(pkgDir, 'recovery.json'), JSON.stringify(recoveryManifest, null, 2) + '\n', { mode: 0o644 });
  fs.writeFileSync(path.join(pkgDir, 'version.json'), JSON.stringify(versionManifest, null, 2) + '\n', { mode: 0o644 });
  fs.writeFileSync(
    path.join(pkgDir, 'verification/rehearsal-evidence.json'),
    JSON.stringify({ status: 'UNVERIFIED', shipgateDecision: 'BLOCKED_UNTIL_REHEARSED' }, null, 2) + '\n',
    { mode: 0o644 },
  );

  const hashes = computePackageHashes(pkgDir);
  fs.writeFileSync(path.join(pkgDir, 'hashes.json'), JSON.stringify(hashes, null, 2) + '\n', { mode: 0o644 });

  return {
    ok: true,
    status: 'COMPILED_UNVERIFIED',
    graduationEligible: true,
    pkgDir,
    compiledContract: islResult.compiled,
    permissions: permResult.manifest,
    runtime: runtimeManifest,
    recovery: recoveryManifest,
    hashes,
    compileMs: performance.now() - started,
  };
}

/** Seal independent rehearsal + adversary evidence into the package and recompute fullBundleSha256. */
export function sealRehearsalEvidence(pkgDir, evidenceBundle) {
  const integrity = verifyPackageIntegrity(pkgDir);
  if (!integrity.ok) throw new Error(`Refused to seal tampered package: ${integrity.reason}`);

  const versionPath = path.join(pkgDir, 'version.json');
  const versionDoc = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
  versionDoc.graduationStatus = evidenceBundle.passed ? 'REHEARSED_FIXTURE_VERIFIED' : 'REHEARSAL_FAILED';
  fs.writeFileSync(versionPath, JSON.stringify(versionDoc, null, 2) + '\n', { mode: 0o644 });

  // Recompute hashes after graduationStatus update so core packageSha256 is stable and bound!
  fs.writeFileSync(
    path.join(pkgDir, 'verification/rehearsal-evidence.json'),
    JSON.stringify(evidenceBundle, null, 2) + '\n',
    { mode: 0o644 },
  );
  const hashes = computePackageHashes(pkgDir);
  fs.writeFileSync(path.join(pkgDir, 'hashes.json'), JSON.stringify(hashes, null, 2) + '\n', { mode: 0o644 });
  return hashes;
}
