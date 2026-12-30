/**
 * Horizon 2: Zero-Custody GitHub / GitLab CI Cryptographic Merge Gate (`@shipgate/verify`).
 *
 * Runs 100% locally inside the customer's CI runner or developer machine (zero source code egress):
 *   1. Stages or verifies checksum-pinned official Linux x86_64 / macOS arm64 Z3 4.16.0 + cvc5 1.3.4.
 *   2. Checks `@requires` / `@ensures` Dual-SMT proofs on changed functions via `rule-prover.mjs` (`checkRules`).
 *   3. Runs sub-3ms `.shipgate/packs/*.wasm` Ed25519-signed Next.js / Stripe / Drizzle hazard guards.
 *   4. Blocks any weakened `@requires` or `@ensures` rule (`findWeakenedRules`) UNLESS the commit carries
 *      an offline-verifiable Ed25519 owner-amendment receipt (`.shipgate/approvals.json`) minted by Touch ID.
 *   5. Optionally verifies cross-file TypeScript API & multi-tenant Authority Diffs across changed files.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { detectSmtSolvers } from '../../prover-smt/solvers.mjs';
import { checkRules, findWeakenedRules } from '../../workspace-host/src/rule-prover.mjs';
import { generateEd25519KeyPair, sha256Hex } from './crypto-utils.mjs';
import { proveCrossFileAuthorityDiff } from './horizon1-stateful.mjs';
import { loadAndVerifyRepoAmendmentReceipts, loadRepoTrustRoot } from './owner-amendments.mjs';
import { compileAndSignBuiltinWasmPacks, runSignedWasmHazardPacks } from './wasm-hazard-packs.mjs';

export const TRUST_ROOT_SCHEMA = 'shipgate.trust-root.v1';

/**
 * Official checksum-pinned solver archives matching `scripts/ci/install-solvers.sh` and `stage-solvers.mjs`.
 */
export const SHIPGATE_SOLVER_RELEASES = Object.freeze({
  'Darwin-arm64': {
    z3: {
      url: 'https://github.com/Z3Prover/z3/releases/download/z3-4.16.0/z3-4.16.0-arm64-osx-15.7.3.zip',
      sha256: '41828fa07d5cb77bfaee326e8e6dac074f26329c09c633f9e66012bb917cf8ae',
    },
    cvc5: {
      url: 'https://github.com/cvc5/cvc5/releases/download/cvc5-1.3.4/cvc5-macOS-arm64-static.zip',
      sha256: '3840aa53f6ee6fc357415dcfe291d7f5ffec6cfb1ccca6fef64120a0d2be4cb6',
    },
  },
  'Linux-x86_64': {
    z3: {
      url: 'https://github.com/Z3Prover/z3/releases/download/z3-4.16.0/z3-4.16.0-x64-glibc-2.39.zip',
      sha256: '7288c49a5bd6dbafd7b0b0d1f65956b91672da24b08f09242919af159be3418e',
    },
    cvc5: {
      url: 'https://github.com/cvc5/cvc5/releases/download/cvc5-1.3.4/cvc5-Linux-x86_64-static.zip',
      sha256: 'dcdbfada0ce493ee98259c0816e0daafc561c223aadb3af298c2968e73ea39c6',
    },
  },
});

function currentPlatformKey() {
  const osPart = process.platform === 'darwin' ? 'Darwin' : process.platform === 'linux' ? 'Linux' : process.platform;
  const archPart = process.arch === 'x64' ? 'x86_64' : process.arch;
  return `${osPart}-${archPart}`;
}

function defaultSolverCacheDir() {
  return process.env.RUNNER_TEMP
    ? join(process.env.RUNNER_TEMP, 'shipgate-solvers')
    : join(homedir(), '.shipgate', 'solvers', currentPlatformKey());
}

/**
 * Ensures Z3 and cvc5 are available, reusing local/bundled/cached binaries when present or downloading
 * checksum-pinned official archives (`Linux-x86_64` static + `Darwin-arm64`) into `installDir`.
 */
export function ensurePinnedSolvers({
  installDir = defaultSolverCacheDir(),
  exportGithubEnv = false,
} = {}) {
  // Check cached `~/.shipgate/solvers/<platform>` first if Z3_PATH / CVC5_PATH were not explicitly overridden
  if (!process.env.Z3_PATH && existsSync(join(installDir, 'z3'))) {
    process.env.Z3_PATH = join(installDir, 'z3');
  }
  if (!process.env.CVC5_PATH && existsSync(join(installDir, 'cvc5'))) {
    process.env.CVC5_PATH = join(installDir, 'cvc5');
  }
  const detected = detectSmtSolvers({ refresh: true });
  if (detected.z3Available && detected.cvc5Available) {
    if (exportGithubEnv && process.env.GITHUB_ENV) {
      appendFileSync(
        process.env.GITHUB_ENV,
        `Z3_PATH=${detected.z3Path}\nCVC5_PATH=${detected.cvc5Path}\nZ3_BIN=${detected.z3Path}\nCVC5_BIN=${detected.cvc5Path}\n`,
      );
    }
    return {
      ok: true,
      reusedExisting: true,
      z3Path: detected.z3Path,
      cvc5Path: detected.cvc5Path,
      z3Version: detected.z3Version,
      cvc5Version: detected.cvc5Version,
    };
  }

  const key = currentPlatformKey();
  const release = SHIPGATE_SOLVER_RELEASES[key];
  if (!release) {
    throw new Error(`Unsupported runner platform for automatic solver install: ${key}`);
  }

  mkdirSync(installDir, { recursive: true });
  for (const [name, spec] of Object.entries(release)) {
    const binPath = join(installDir, name);
    if (existsSync(binPath)) continue;
    const zipPath = join(installDir, `${name}.zip`);
    try {
      execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', spec.url, '-o', zipPath]);
      const actualSha = sha256Hex(readFileSync(zipPath));
      if (actualSha !== spec.sha256) {
        throw new Error(`SHA-256 mismatch for ${name}: expected ${spec.sha256}, got ${actualSha}`);
      }
      execFileSync('unzip', ['-joq', zipPath, `*/bin/${name}`, '-d', installDir]);
      chmodSync(binPath, 0o755);
    } finally {
      rmSync(zipPath, { force: true });
    }
  }

  process.env.Z3_PATH = join(installDir, 'z3');
  process.env.CVC5_PATH = join(installDir, 'cvc5');
  if (exportGithubEnv && process.env.GITHUB_ENV) {
    appendFileSync(
      process.env.GITHUB_ENV,
      `Z3_PATH=${process.env.Z3_PATH}\nCVC5_PATH=${process.env.CVC5_PATH}\nZ3_BIN=${process.env.Z3_PATH}\nCVC5_BIN=${process.env.CVC5_PATH}\n`,
    );
  }
  if (exportGithubEnv && process.env.GITHUB_PATH) {
    appendFileSync(process.env.GITHUB_PATH, `${installDir}\n`);
  }

  const refreshed = detectSmtSolvers({ refresh: true });
  return {
    ok: refreshed.z3Available && refreshed.cvc5Available,
    reusedExisting: false,
    z3Path: refreshed.z3Path,
    cvc5Path: refreshed.cvc5Path,
    z3Version: refreshed.z3Version,
    cvc5Version: refreshed.cvc5Version,
  };
}

/**
 * Initialize `.shipgate/` in a repository:
 *   - Writes `.shipgate/trust-root.json` (pinned Ed25519 owner public key & SPKI SHA-256 fingerprint)
 *   - Compiles & signs sub-3ms `.shipgate/packs/*.wasm` Next.js / Stripe / Drizzle hazard guards
 *   - Stores the owner Ed25519 private key OUTSIDE the repository (`privateKeyOutDir`, defaulting to `~/.skimpcode/keys`)
 */
export async function initShipGateRepo(
  repoRoot,
  {
    privateKeyOutDir = join(homedir(), '.skimpcode', 'shipgate-keys'),
    keyPair = null,
    ownerLabel = 'repo-owner',
  } = {},
) {
  const root = resolve(repoRoot);
  const shipgateDir = join(root, '.shipgate');
  const packsDir = join(shipgateDir, 'packs');
  mkdirSync(packsDir, { recursive: true });
  mkdirSync(resolve(privateKeyOutDir), { recursive: true });

  const { publicKeyPem, privateKeyPem, fingerprint } = keyPair || generateEd25519KeyPair();
  const privateKeyPath = join(resolve(privateKeyOutDir), 'shipgate-owner-key.pem');
  writeFileSync(privateKeyPath, privateKeyPem, { encoding: 'utf8', mode: 0o600 });

  const trustRootPath = join(shipgateDir, 'trust-root.json');
  const trustRoot = {
    schema: TRUST_ROOT_SCHEMA,
    ownerLabel,
    createdAt: new Date().toISOString(),
    trustedFingerprints: [fingerprint],
    trustedPublicKeys: [publicKeyPem],
  };
  writeFileSync(trustRootPath, `${JSON.stringify(trustRoot, null, 2)}\n`, 'utf8');
  writeFileSync(join(shipgateDir, '.gitignore'), '*.private.pem\n', 'utf8');

  const packs = await compileAndSignBuiltinWasmPacks({
    packsDir,
    privateKeyPem,
    publicKeyPem,
  });

  return {
    repoRoot: root,
    trustRootPath,
    privateKeyPath,
    publicKeyPem,
    fingerprint,
    packs,
  };
}

function gitRun(repoRoot, args, allowFailure = false) {
  try {
    return execFileSync('git', ['-C', resolve(repoRoot), ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err) {
    if (allowFailure) return null;
    throw new Error(`git ${args.join(' ')} failed: ${err?.stderr || err?.message || err}`);
  }
}

function readGitBlob(repoRoot, ref, relPath) {
  const out = gitRun(repoRoot, ['show', `${ref}:${relPath}`], true);
  return out === null ? '' : out;
}

function collectGitChangedFiles(repoRoot, baseRef, headRef) {
  const root = resolve(repoRoot);
  const headSha = gitRun(root, ['rev-parse', '--verify', `${headRef}^{commit}`]).trim();
  const rawBaseSha = gitRun(root, ['rev-parse', '--verify', `${baseRef}^{commit}`], true)?.trim();
  const baseSha = rawBaseSha
    ? gitRun(root, ['merge-base', rawBaseSha, headSha], true)?.trim() || rawBaseSha
    : gitRun(root, ['rev-parse', '--verify', `${headSha}^`], true)?.trim() || headSha;

  const names = gitRun(root, ['diff', '--no-renames', '--name-only', '-z', baseSha, headSha, '--'])
    .split('\0')
    .filter(Boolean);

  const changedFiles = names.map((relPath) => ({
    path: relPath,
    before: readGitBlob(root, baseSha, relPath),
    after: readGitBlob(root, headSha, relPath),
  }));

  return { baseSha, headSha, changedFiles };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Plain lines saying how much of a change was judged. "No hazards" in code the rules cannot read proves nothing. */
export function describeCoverage(c) {
  if (!c) return ['How much code was judged: not recorded.'];
  const lines = [
    `**Code Judged:** ${c.endpointsJudged} of ${plural(c.endpoints, 'endpoint')}, ${plural(c.clientFiles, 'client file')}, ${plural(c.ruleFunctions, 'function')} with rules (${plural(c.codeFiles, 'code file')} changed)`,
  ];
  if (c.judgedNothing) {
    lines.push('ShipGate could not judge any of this change, so this result says nothing about whether it is safe.');
  } else if (c.endpoints > c.endpointsJudged) {
    const n = c.endpoints - c.endpointsJudged;
    lines.push(
      `${plural(n, 'endpoint has', 'endpoints have')} no write or customer-data query these rules recognise. They read Drizzle and Stripe calls made in the same file.`,
    );
  }
  return lines;
}

function renderShipGateMarkdown(report) {
  const icon = report.ok ? 'PASS' : 'BLOCK';
  const lines = [
    `## ShipGate Zero-Custody Merge Gate — **${icon}**`,
    '',
    `- **Solvers:** Z3 \`${report.solvers.z3Version || 'absent'}\` + cvc5 \`${report.solvers.cvc5Version || 'absent'}\``,
    `- **Rules Proven:** ${report.provenRules.length} | **Broken:** ${report.brokenRules.length} | **Unapproved Weakenings:** ${report.unapprovedWeakenings.length}`,
    `- **Signed Wasm Guards:** ${report.wasmHazards.packsLoaded} pack(s), max \`${report.wasmHazards.perPackMaxMs}ms\`/pack, ${report.wasmHazards.findings.length} hazard(s)`,
    ...describeCoverage(report.coverage).map((line) => `- ${line}`),
    `- **Authority Diff:** \`${report.authorityDiff.verdict}\` (${report.authorityDiff.widenedSinks.length} widened sink(s))`,
    `- **Elapsed:** \`${report.elapsedMs}ms\``,
  ];

  if (report.failureReasons.length > 0) {
    lines.push('', '### Blocking Findings', '');
    for (const r of report.failureReasons) {
      lines.push(`- ${r}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Execute the Zero-Custody ShipGate PR / CI Merge Gate.
 */
export async function runShipGateCiMergeGate({
  repoRoot = process.cwd(),
  baseRef = 'main',
  headRef = 'HEAD',
  changedFiles = null,
  beforeAllFiles = null,
  afterAllFiles = null,
  trustRoot = null,
  summaryPath = null,
} = {}) {
  const t0 = performance.now();
  const root = resolve(repoRoot);
  if (
    !process.env.Z3_PATH &&
    !process.env.CVC5_PATH &&
    process.env.SHIPGATE_NO_AUTO_SOLVERS !== '1'
  ) {
    const initial = detectSmtSolvers();
    if (!initial.z3Available || !initial.cvc5Available) {
      try {
        ensurePinnedSolvers();
      } catch {
        // Leave `detectSmtSolvers()` to report missing solver fail-closed below.
      }
    }
  }
  const solvers = detectSmtSolvers({ refresh: true });

  let baseSha = null;
  let headSha = null;
  let diffFiles = changedFiles;
  if (!Array.isArray(diffFiles)) {
    const collected = collectGitChangedFiles(root, baseRef, headRef);
    baseSha = collected.baseSha;
    headSha = collected.headSha;
    diffFiles = collected.changedFiles;
  }

  const effectiveTrustRoot = trustRoot || loadRepoTrustRoot(root);
  const amendments = loadAndVerifyRepoAmendmentReceipts(root, { trustRoot: effectiveTrustRoot });

  const codeDiffs = diffFiles
    .filter((f) => /\.[cm]?[jt]sx?$/i.test(f.path))
    .map((f) => ({
      path: f.path,
      before: String(f.before ?? ''),
      after: String(f.after ?? ''),
      approved: amendments.approvedByPath[f.path] || [],
    }));

  // 1. Detect any unapproved `@requires` / `@ensures` weakenings (`findWeakenedRules` runs in <2ms with no solver)
  const unapprovedWeakenings = findWeakenedRules(codeDiffs);

  // 2. Run Dual-SMT (`Z3` + `cvc5`) proofs on changed functions with `@requires` / `@ensures`
  const ruleFilesToCheck = codeDiffs.filter((f) => `${f.before}${f.after}`.includes('@ensures'));
  const ruleResults = ruleFilesToCheck.length > 0 ? await checkRules(ruleFilesToCheck) : [];
  const brokenRules = ruleResults.filter((r) => r.status === 'broken');
  const provenRules = ruleResults.filter((r) => r.status === 'proven');
  const unprovenRules = ruleResults.filter(
    (r) => r.status === 'not-proven' && !/agreed to that/.test(r.detail),
  );

  // 3. Run sub-3ms `.shipgate/packs/*.wasm` Ed25519-signed Next.js / Stripe / Drizzle hazard guards
  const wasmHazards = await runSignedWasmHazardPacks({
    repoRoot: root,
    trustRoot: effectiveTrustRoot,
    files: codeDiffs.filter((f) => f.after.length > 0).map((f) => ({ path: f.path, content: f.after })),
  });

  // 4. Run cross-file TypeScript API & Multi-Tenant Authority Diff Prover across before/after slices
  const bMap = beforeAllFiles || Object.fromEntries(codeDiffs.filter((f) => f.before).map((f) => [f.path, f.before]));
  const aMap = afterAllFiles || Object.fromEntries(codeDiffs.filter((f) => f.after).map((f) => [f.path, f.after]));
  const authorityDiff = await proveCrossFileAuthorityDiff({ beforeFiles: bMap, afterFiles: aMap });

  const seen = {
    ...wasmHazards.coverage,
    ruleFunctions: provenRules.length + brokenRules.length,
    authoritySinks: authorityDiff.sinksChecked || 0,
  };
  const coverage = {
    ...seen,
    judgedNothing: !(seen.endpointsJudged || seen.clientFiles || seen.ruleFunctions || seen.authoritySinks),
  };

  const failureReasons = [];

  for (const r of amendments.rejectedReceipts) {
    failureReasons.push(`Rejected owner-amendment receipt (${r.path || 'unknown'}): ${r.reason}`);
  }
  for (const w of unapprovedWeakenings) {
    failureReasons.push(
      `Rule weakened without Ed25519 owner signature (${w.path}:${w.line} ${w.name}): was [${w.weaker.was.join('; ')}] -> now [${w.weaker.is.join('; ') || 'removed'}]`,
    );
  }
  for (const b of brokenRules) {
    failureReasons.push(`Dual-SMT counterexample (${b.path}:${b.line} ${b.name}): ${b.detail}`);
  }
  for (const u of unprovenRules) {
    failureReasons.push(`Unproven contract (${u.path}:${u.line} ${u.name}): ${u.detail}`);
  }
  for (const tErr of wasmHazards.tamperErrors) {
    failureReasons.push(`Signed Wasm pack integrity failure: ${tErr}`);
  }
  for (const f of wasmHazards.findings) {
    failureReasons.push(`[${f.packId}.wasm :: ${f.ruleId}] (${f.path}:${f.line}) ${f.message}`);
  }
  if (!authorityDiff.ok) {
    for (const s of authorityDiff.widenedSinks) {
      failureReasons.push(
        `Authority widened (${s.entrypoint} -> ${s.sinkPath} [${s.sinkKind}]): reachable by ${JSON.stringify(s.counterexample)}`,
      );
    }
  }

  const ok = failureReasons.length === 0;
  const verdict = ok ? 'PASS' : 'BLOCK';
  const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;

  const report = {
    ok,
    verdict,
    exitCode: ok ? 0 : 1,
    repoRoot: root,
    baseRef,
    headRef,
    baseSha,
    headSha,
    solvers,
    changedFilesCount: diffFiles.length,
    ChangedFiles: diffFiles.map((f) => ({
      path: f.path,
      afterSha256: f.after ? sha256Hex(f.after) : null,
    })),
    ruleResults,
    provenRules,
    brokenRules,
    unapprovedWeakenings,
    verifiedAmendments: amendments.verifiedReceipts,
    rejectedReceipts: amendments.rejectedReceipts,
    coverage,
    wasmHazards,
    authorityDiff,
    failureReasons,
    elapsedMs,
  };

  report.commentMarkdown = renderShipGateMarkdown(report);
  if (summaryPath) {
    writeFileSync(resolve(summaryPath), report.commentMarkdown, 'utf8');
  }

  return report;
}
