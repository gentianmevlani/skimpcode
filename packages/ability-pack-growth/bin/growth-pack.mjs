#!/usr/bin/env node
/**
 * Unified Lifecycle CLI for `@ship-gate/ability-pack-growth` (`islx.ability-pack/v1`).
 *
 * Commands:
 *   init            Scaffold a minimal V1 Ability Pack from devkit templates
 *   validate        Validate manifest.json + .isl contract integrity
 *   permissions     Inspect declared permission scopes, approval gates, and budgets
 *   test            Run pack unit and adversarial enforcement tests
 *   package         Build a content-addressed pack bundle (with optional Ed25519 signing)
 *   install         Install a verified bundle into an isolated versioned pack root
 *   rollback        Atomically roll back an installed pack to a previous verified version
 *   revoke          Record a pack or ability revocation in the local pack root
 *   inspect         Inspect installed pack metadata, current version, and revocation status
 *   inspect-receipt Inspect receipts from a report JSON and distinguish signed vs unsigned
 *   list            List abilities and reflexes in the Growth Ability Pack
 *   run             Run the Growth Ability Pack pipeline against target domains
 */
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createGrowthAbilityPack,
  DEFAULT_MANIFEST_PATH,
  DEFAULT_PORTFOLIO_DOMAINS,
  generateEd25519KeyPair,
  loadAbilityPackManifest,
  sha256Hex,
  signPackManifest,
} from '../src/index.mjs';
import { parseGscCsv } from '../src/abilities/search.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PACK_ROOT = resolve(HERE, '..');

function parseFlags(argv) {
  const flags = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      flags._.push(token);
    }
  }
  return flags;
}

function collectPackFiles(dir, baseDir = dir, acc = {}) {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const abs = join(dir, entry);
    const st = statSync(abs);
    if (st.isDirectory()) {
      collectPackFiles(abs, baseDir, acc);
    } else {
      const rel = relative(baseDir, abs).replace(/\\/g, '/');
      acc[rel] = sha256Hex(readFileSync(abs));
    }
  }
  return acc;
}

function assertSafeSegment(value, label) {
  if (!/^[a-z0-9][a-z0-9.-]*$/i.test(String(value || '')) || String(value).includes('..')) {
    throw new Error(`Unsafe ${label}: "${value}" (path traversal blocked)`);
  }
}

async function cmdInit(flags) {
  const dir = resolve(flags.dir || './my-ability-pack');
  const packId = String(flags.id || 'example-pack');
  const namespace = String(flags.namespace || `@example/${packId}`);
  assertSafeSegment(packId, 'packId');

  mkdirSync(join(dir, 'contracts'), { recursive: true });
  mkdirSync(join(dir, 'src'), { recursive: true });
  const contractTpl = readFileSync(join(PACK_ROOT, 'devkit', 'pack.template.isl'), 'utf8');
  writeFileSync(join(dir, 'contracts', `${packId}.isl`), contractTpl, 'utf8');

  const manifest = {
    schema: 'islx.ability-pack/v1',
    packId,
    namespace,
    name: `${packId} Ability Pack`,
    version: '0.1.0',
    category: 'custom',
    publisher: { id: namespace.split('/')[0].slice(1), name: 'Local Pack Author' },
    runtimeCompatibility: { islxCore: '>=3.0.0 <4.0.0', node: '>=20.20.2', surfaces: ['engine-cli-sdk-mcp'] },
    dependencies: { packs: [], capabilities: [], npmRuntimeDependencies: 'stdlib-only' },
    contract: `./contracts/${packId}.isl`,
    defaultPermissionMode: 'read_only',
    requiresApprovalFor: ['publish', 'production_mutation', 'destructive_change'],
    budgetConstraints: {
      defaultTokenBudgetPerAbility: 1000,
      maxAutonomousTokensPerPipeline: 2000,
      maxAutonomousSpendUsd: 0,
      deterministicAbilityTokenLimit: 0,
    },
    evidenceRequirements: {
      receiptSchema: 'islx.ability-receipt/v1',
      requireEvidenceHash: true,
      requireAuthenticatedSignatureForProduction: true,
      unsignedSha256IsAuthenticatedProof: false,
      maxEvidenceAgeSeconds: 86400,
    },
    abilities: [
      {
        id: `${packId}.inspect`,
        version: '0.1.0',
        title: 'Deterministic Inspection',
        islBehavior: 'InspectTarget',
        executionMode: 'deterministic',
        permissionScope: 'read_only',
        networkAccess: 'none',
        expectedTokens: 0,
      },
    ],
    reflexes: [],
  };
  writeFileSync(join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, initializedAt: dir, packId, namespace }, null, 2));
}

async function cmdValidate(flags) {
  const manifestPath = resolve(flags.manifest || DEFAULT_MANIFEST_PATH);
  const loaded = loadAbilityPackManifest(manifestPath);
  console.log(
    JSON.stringify(
      {
        ok: true,
        packId: loaded.manifest.packId,
        namespace: loaded.manifest.namespace,
        version: loaded.manifest.version,
        manifestDigest: loaded.manifestDigest,
        contractDigest: loaded.contractDigest,
        abilityCount: loaded.manifest.abilities.length,
        reflexCount: (loaded.manifest.reflexes || []).length,
      },
      null,
      2,
    ),
  );
}

async function cmdPermissions(flags) {
  const manifestPath = resolve(flags.manifest || DEFAULT_MANIFEST_PATH);
  const loaded = loadAbilityPackManifest(manifestPath);
  const summary = {
    packId: loaded.manifest.packId,
    version: loaded.manifest.version,
    defaultPermissionMode: loaded.manifest.defaultPermissionMode,
    requiresApprovalFor: loaded.manifest.requiresApprovalFor,
    budgetConstraints: loaded.manifest.budgetConstraints,
    abilities: loaded.manifest.abilities.map((a) => ({
      id: a.id,
      executionMode: a.executionMode,
      permissionScope: a.permissionScope,
      networkAccess: a.networkAccess,
      expectedTokens: a.expectedTokens,
    })),
  };
  console.log(JSON.stringify(summary, null, 2));
}

async function cmdPackage(flags) {
  const packDir = resolve(flags['pack-dir'] || PACK_ROOT);
  const outPath = resolve(flags.out || join(process.cwd(), 'artifacts', 'growth-pack-bundle.json'));
  const loaded = loadAbilityPackManifest(join(packDir, 'manifest.json'));
  const fileDigests = collectPackFiles(packDir);

  let signedEnvelope = null;
  let publicKeyPem = null;
  if (flags['sign-ephemeral']) {
    const kp = generateEd25519KeyPair(loaded.manifest.publisher?.signingKeyId || 'dev-ephemeral-key');
    signedEnvelope = signPackManifest({
      manifest: loaded.manifest,
      contractDigest: loaded.contractDigest,
      fileDigests,
      publisherId: loaded.manifest.publisher.id,
      privateKeyPem: kp.privateKeyPem,
      keyId: kp.keyId,
    });
    publicKeyPem = kp.publicKeyPem;
  }

  const bundle = {
    schema: 'islx.ability-pack-bundle/v1',
    packId: loaded.manifest.packId,
    version: loaded.manifest.version,
    sourceDir: packDir,
    manifestDigest: loaded.manifestDigest,
    contractDigest: loaded.contractDigest,
    fileDigests,
    authenticationStatus: signedEnvelope ? 'ED25519_SIGNED_BUNDLE' : 'UNSIGNED_INTEGRITY_BUNDLE',
    signedEnvelope,
    devEphemeralPublicKeyPem: publicKeyPem,
    packagedAt: new Date().toISOString(),
  };

  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, bundlePath: outPath, fileCount: Object.keys(fileDigests).length, authenticationStatus: bundle.authenticationStatus }, null, 2));
}

async function cmdInstall(flags) {
  const bundlePath = resolve(flags.bundle || '');
  const rootDir = resolve(flags.root || join(process.cwd(), '.islx-packs'));
  if (!existsSync(bundlePath)) throw new Error(`Bundle not found: ${bundlePath}`);
  const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
  assertSafeSegment(bundle.packId, 'packId');
  assertSafeSegment(bundle.version, 'version');

  // Verify source files match bundle fileDigests before copying
  const actualDigests = collectPackFiles(bundle.sourceDir);
  for (const [rel, expected] of Object.entries(bundle.fileDigests || {})) {
    if (actualDigests[rel] !== expected) {
      throw new Error(`DEPENDENCY_OR_FILE_TAMPERED:${rel}`);
    }
  }

  const packBase = join(rootDir, bundle.packId);
  const versionDir = join(packBase, bundle.version);
  mkdirSync(versionDir, { recursive: true });
  cpSync(bundle.sourceDir, versionDir, { recursive: true });
  writeFileSync(join(versionDir, 'pack-bundle.json'), `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');

  const statePath = join(packBase, 'install-state.json');
  const prevState = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { installedVersions: [], history: [] };
  const installedVersions = [...new Set([...prevState.installedVersions, bundle.version])];
  const nextState = {
    packId: bundle.packId,
    currentVersion: bundle.version,
    previousVersion: prevState.currentVersion && prevState.currentVersion !== bundle.version ? prevState.currentVersion : prevState.previousVersion ?? null,
    installedVersions,
    revoked: prevState.revoked ?? false,
    history: [...prevState.history, { action: 'install', version: bundle.version, timestamp: new Date().toISOString() }],
  };
  writeFileSync(statePath, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, installedDir: versionDir, state: nextState }, null, 2));
}

async function cmdRollback(flags) {
  const rootDir = resolve(flags.root || join(process.cwd(), '.islx-packs'));
  const packId = String(flags['pack-id'] || '');
  assertSafeSegment(packId, 'packId');
  const statePath = join(rootDir, packId, 'install-state.json');
  if (!existsSync(statePath)) throw new Error(`Pack ${packId} is not installed under ${rootDir}`);
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  const targetVersion = String(flags.to || state.previousVersion || '');
  assertSafeSegment(targetVersion, 'targetVersion');
  if (!state.installedVersions.includes(targetVersion)) {
    throw new Error(`Version ${targetVersion} is not installed for ${packId}`);
  }
  const nextState = {
    ...state,
    previousVersion: state.currentVersion,
    currentVersion: targetVersion,
    history: [...state.history, { action: 'rollback', from: state.currentVersion, to: targetVersion, timestamp: new Date().toISOString() }],
  };
  writeFileSync(statePath, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, rolledBackTo: targetVersion, state: nextState }, null, 2));
}

async function cmdRevoke(flags) {
  const rootDir = resolve(flags.root || join(process.cwd(), '.islx-packs'));
  const packId = String(flags['pack-id'] || '');
  assertSafeSegment(packId, 'packId');
  const packBase = join(rootDir, packId);
  mkdirSync(packBase, { recursive: true });
  const statePath = join(packBase, 'install-state.json');
  const state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : { packId, installedVersions: [], history: [] };
  const nextState = {
    ...state,
    revoked: true,
    revocationReason: String(flags.reason || 'revoked_by_operator'),
    revokedAt: new Date().toISOString(),
    history: [...state.history, { action: 'revoke', reason: String(flags.reason || 'revoked_by_operator'), timestamp: new Date().toISOString() }],
  };
  writeFileSync(statePath, `${JSON.stringify(nextState, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ ok: true, state: nextState }, null, 2));
}

async function cmdInspect(flags) {
  const rootDir = resolve(flags.root || join(process.cwd(), '.islx-packs'));
  const packId = String(flags['pack-id'] || 'growth-intelligence');
  assertSafeSegment(packId, 'packId');
  const statePath = join(rootDir, packId, 'install-state.json');
  if (!existsSync(statePath)) {
    console.log(JSON.stringify({ installed: false, packId, rootDir }, null, 2));
    return;
  }
  console.log(readFileSync(statePath, 'utf8'));
}

async function cmdInspectReceipt(flags) {
  const filePath = resolve(flags.file || '');
  if (!existsSync(filePath)) throw new Error(`File not found: ${filePath}`);
  const data = JSON.parse(readFileSync(filePath, 'utf8'));
  const receipts = Array.isArray(data.receipts) ? data.receipts : [data];
  const summary = receipts.map((r) => ({
    abilityId: r.abilityId,
    abilityVersion: r.abilityVersion,
    completionStatus: r.completionStatus ?? 'SUCCESS',
    authenticationStatus: r.authenticationStatus ?? 'UNSIGNED_INTEGRITY_HASH',
    provenanceClass: r.provenanceClass ?? 'UNCLASSIFIED',
    tokensUsed: r.tokensUsed,
    cacheHit: r.cacheHit,
    receiptHash: r.receiptHash,
    contractDigest: r.contractDigest,
  }));
  console.log(JSON.stringify({ count: summary.length, receipts: summary }, null, 2));
}

async function cmdTest() {
  const res = spawnSync(process.execPath, ['--test', join(PACK_ROOT, 'tests', 'growth-pack.test.mjs'), join(PACK_ROOT, 'tests', 'enforcement-and-security.test.mjs')], {
    stdio: 'inherit',
  });
  process.exit(res.status ?? 1);
}

async function cmdRun(flags) {
  const domains = flags.domains
    ? String(flags.domains).split(',').map((d) => d.trim()).filter(Boolean)
    : DEFAULT_PORTFOLIO_DOMAINS;
  const pack = createGrowthAbilityPack({ repoRoot: process.cwd() });
  const defaultLedger = resolve(process.cwd(), 'release', 'claim-ledger.json');
  const claimLedgerPath = flags['claim-ledger'] ? resolve(flags['claim-ledger']) : existsSync(defaultLedger) ? defaultLedger : null;
  const priorSnapshot = flags.prior && existsSync(resolve(flags.prior))
    ? JSON.parse(readFileSync(resolve(flags.prior), 'utf8')).report?.jsonReport ?? null
    : null;

  let gscRowsByDomain = {};
  if (flags['gsc-json'] && existsSync(resolve(flags['gsc-json']))) {
    gscRowsByDomain = JSON.parse(readFileSync(resolve(flags['gsc-json']), 'utf8'));
  }
  if (flags['gsc-csv']) {
    for (const pair of String(flags['gsc-csv']).split(',')) {
      const [dom, csvPath] = pair.split('=');
      if (dom && csvPath && existsSync(resolve(csvPath.trim()))) {
        gscRowsByDomain[dom.trim()] = parseGscCsv(readFileSync(resolve(csvPath.trim()), 'utf8'));
      }
    }
  }

  const result = await pack.runPipeline({
    domains,
    gscRowsByDomain,
    claimLedgerPath,
    priorSnapshot,
    maxLinksToCheck: flags['max-links'] ? Number(flags['max-links']) : 5,
  });

  if (flags.out) {
    const outJson = resolve(flags.out);
    mkdirSync(dirname(outJson), { recursive: true });
    writeFileSync(outJson, JSON.stringify(result, null, 2), 'utf8');
  }
  if (flags.md) {
    const outMd = resolve(flags.md);
    mkdirSync(dirname(outMd), { recursive: true });
    writeFileSync(outMd, result.report.markdown, 'utf8');
  }
  console.log(result.report.markdown);
}

async function main() {
  const command = process.argv[2] || 'run';
  const flags = parseFlags(process.argv.slice(3));

  switch (command) {
    case 'init':
      return cmdInit(flags);
    case 'validate':
      return cmdValidate(flags);
    case 'permissions':
      return cmdPermissions(flags);
    case 'test':
      return cmdTest();
    case 'package':
      return cmdPackage(flags);
    case 'install':
      return cmdInstall(flags);
    case 'rollback':
      return cmdRollback(flags);
    case 'revoke':
      return cmdRevoke(flags);
    case 'inspect':
      return cmdInspect(flags);
    case 'inspect-receipt':
      return cmdInspectReceipt(flags);
    case 'list': {
      const pack = createGrowthAbilityPack({ repoRoot: process.cwd() });
      console.log(JSON.stringify({ packId: pack.manifest.packId, abilities: pack.listAbilities(), reflexes: pack.reflexes.listReflexes() }, null, 2));
      return;
    }
    case 'run':
      return cmdRun(flags);
    default:
      throw new Error(`Unknown command: ${command}`);
  }
}

main().catch((err) => {
  console.error(err?.message || err);
  process.exit(1);
});
