/**
 * Unified First-Party Ecosystem Installer (`@islx/exo-reflexes/ecosystem-hub`).
 *
 * Dynamically discovers and registers ALL 4 first-party packs & engines into
 * an `@islx/sdk` runtime instance:
 *   1. Growth Intelligence Ability Pack (`packages/ability-pack-growth/`) — 5 abilities
 *   2. VibeCheck Assurance Pack (`packages/ability-pack-vibecheck/`) — 6 abilities
 *   3. Meridian 3D Studio Pack (`packages/ability-pack-3d-studio/`) — 6 abilities
 *   4. Exo Procedural Skills (`6` skills) + State-Driven Reflexes (`6` reflexes)
 *      (+ `ops.release_publish` approval-gated release gate)
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, sha256Hex } from '../../authority/src/index.mjs';
import { createExoSkillEngine } from './exo-skills.mjs';
import { createReflexRuntime } from './reflex-runtime.mjs';

export const ECOSYSTEM_INVENTORY_SCHEMA = 'islx.ecosystem-inventory/v1';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PACKAGES_ROOT = resolve(HERE, '../..');

function isDatalessFile(filePath) {
  try {
    const st = statSync(filePath);
    return st.size > 0 && st.blocks === 0;
  } catch {
    return false;
  }
}

function hasDatalessInDir(dirPath) {
  try {
    for (const entry of readdirSync(dirPath, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (hasDatalessInDir(full)) return true;
      } else if (isDatalessFile(full)) {
        return true;
      }
    }
  } catch {
    return false;
  }
  return false;
}

export function resolveFirstPartyPackPaths(packagesRoot = DEFAULT_PACKAGES_ROOT) {
  const root = resolve(packagesRoot || DEFAULT_PACKAGES_ROOT);
  return Object.freeze({
    growthManifest: join(root, 'ability-pack-growth/manifest.json'),
    growthEntry: join(root, 'ability-pack-growth/src/index.mjs'),
    vibecheckManifest: join(root, 'ability-pack-vibecheck/manifest.json'),
    vibecheckEntry: join(root, 'ability-pack-vibecheck/src/index.mjs'),
    studio3dManifest: join(root, 'ability-pack-3d-studio/manifest.json'),
    studio3dEntry: join(root, 'ability-pack-3d-studio/src/index.mjs'),
  });
}

async function tryImportModule(entryPath, transitiveGuards = []) {
  if (!entryPath || !existsSync(entryPath) || isDatalessFile(entryPath)) return null;
  if (hasDatalessInDir(dirname(entryPath))) return null;
  for (const guardPath of transitiveGuards) {
    if (isDatalessFile(guardPath)) return null;
  }
  return import(pathToFileURL(entryPath).href);
}

function registerCapabilitySet(sdkRuntime, defs) {
  const arr = Array.isArray(defs) ? defs : [defs];
  const out = [];
  for (const d of arr) {
    if (!d) continue;
    if (sdkRuntime?.capabilities && typeof sdkRuntime.capabilities.register === 'function') {
      out.push(sdkRuntime.capabilities.register(d, d.invokeFn || null));
    } else if (sdkRuntime?.resolver && typeof sdkRuntime.resolver.register === 'function') {
      out.push(sdkRuntime.resolver.register(d));
    }
  }
  return out;
}

/**
 * Installs and binds the full First-Party SkimpCode Ecosystem into an `@islx/sdk` runtime instance.
 */
export async function loadFirstPartyEcosystem(sdkRuntime, options = {}) {
  if (!sdkRuntime || !sdkRuntime.resolver) {
    throw new Error('loadFirstPartyEcosystem(sdkRuntime) requires a valid @islx/sdk runtime instance.');
  }

  const packagesRoot = resolve(options.packagesRoot || DEFAULT_PACKAGES_ROOT);
  const paths = {
    ...resolveFirstPartyPackPaths(packagesRoot),
    ...(options.packPaths || {}),
  };

  const packs = {
    growth: { packId: 'growth-intelligence', status: 'unavailable', abilityCount: 0, capabilityIds: [] },
    vibecheck: { packId: 'vibecheck', status: 'unavailable', abilityCount: 0, capabilityIds: [] },
    studio3d: { packId: '3d-studio', status: 'unavailable', abilityCount: 0, capabilityIds: [] },
    exoReflexes: { packId: 'exo-reflexes', status: 'loaded', skillCount: 0, reflexCount: 0, skillIds: [], reflexIds: [] },
  };

  // 1. Growth Intelligence Pack (5 abilities)
  if (existsSync(paths.growthManifest) && !isDatalessFile(paths.growthManifest)) {
    const manifest = JSON.parse(readFileSync(paths.growthManifest, 'utf8'));
    const growthMod = await tryImportModule(paths.growthEntry);
    const growthPack =
      growthMod && typeof growthMod.createGrowthAbilityPack === 'function'
        ? growthMod.createGrowthAbilityPack({
            manifestPath: paths.growthManifest,
            repoRoot: sdkRuntime.workspaceRoot || process.cwd(),
            ...(options.growth || {}),
          })
        : null;

    const handlers = {};
    if (growthPack) {
      for (const ab of manifest.abilities || []) {
        handlers[ab.id] = async (inputs = {}) => {
          const { authority: _auth, upstreamOutputs: _up, ...cleanInputs } = inputs || {};
          const res = await growthPack.invoke(ab.id, cleanInputs);
          return res.output;
        };
      }
    } else {
      // Fallback: load individual ability modules if a helper file (e.g. sandbox.mjs) is iCloud-dataless
      const growthSrcDir = dirname(paths.growthEntry);
      const abilityFiles = {
        'growth.audit': ['abilities/audit.mjs', 'runGrowthAudit'],
        'growth.search': ['abilities/search.mjs', 'runGrowthSearch'],
        'growth.claims': ['abilities/claims.mjs', 'runGrowthClaims'],
        'growth.opportunities': ['abilities/opportunities.mjs', 'runGrowthOpportunities'],
        'growth.report': ['abilities/report.mjs', 'runGrowthReport'],
      };
      for (const [abId, [relFile, exportName]] of Object.entries(abilityFiles)) {
        const modPath = join(growthSrcDir, relFile);
        if (existsSync(modPath) && !isDatalessFile(modPath)) {
          const abMod = await import(pathToFileURL(modPath).href);
          if (typeof abMod[exportName] === 'function') {
            handlers[abId] = async (inputs = {}) => {
              const { authority: _auth, upstreamOutputs: _up, ...cleanInputs } = inputs || {};
              return abMod[exportName]({
                repoRoot: sdkRuntime.workspaceRoot || process.cwd(),
                ...cleanInputs,
              });
            };
          }
        }
      }
    }

    const registeredGrowth =
      sdkRuntime.capabilities && typeof sdkRuntime.capabilities.registerPack === 'function'
        ? sdkRuntime.capabilities.registerPack(manifest, { handlers })
        : sdkRuntime.resolver.registerAbilityPack(manifest);

    packs.growth = {
      packId: manifest.packId || 'growth-intelligence',
      version: manifest.version || '1.0.0',
      status: 'loaded',
      abilityCount: registeredGrowth.length,
      capabilityIds: registeredGrowth.map((s) => s.capabilityId),
    };
  }

  // 2. VibeCheck Assurance Pack (6 abilities)
  const vibecheckMod = await tryImportModule(paths.vibecheckEntry);
  if (vibecheckMod) {
    let registeredVc = [];
    if (typeof vibecheckMod.registerVibecheckPack === 'function') {
      const res = await vibecheckMod.registerVibecheckPack(sdkRuntime, options.vibecheck || {});
      if (Array.isArray(res)) registeredVc = res;
      else if (Array.isArray(res?.registered)) registeredVc = res.registered;
      else if (Array.isArray(res?.signatures)) registeredVc = res.signatures;
    } else if (typeof vibecheckMod.exportVibecheckResolverSignatures === 'function') {
      registeredVc = registerCapabilitySet(
        sdkRuntime,
        vibecheckMod.exportVibecheckResolverSignatures(options.vibecheck || {}),
      );
    }

    // Fallback discovery from resolver if registerVibecheckPack returned metadata/void
    const vcIds =
      registeredVc.length > 0
        ? registeredVc.map((s) => s.capabilityId || s.id).filter(Boolean)
        : [...(sdkRuntime.resolver.byCapabilityId?.keys() || [])].filter((id) => id.startsWith('vibecheck.'));

    packs.vibecheck = {
      packId: 'ability-pack-vibecheck',
      version: '1.0.0',
      status: vcIds.length > 0 ? 'loaded' : 'unavailable',
      abilityCount: vcIds.length,
      capabilityIds: vcIds,
    };
  }

  // 3. Meridian 3D Studio Pack (6 abilities)
  // Guard against macOS iCloud-evicted self-contained multimodal internal dependency.
  const isDefaultStudio3d = !options.packPaths?.studio3dEntry;
  const studio3dGuards = isDefaultStudio3d
    ? [resolve(packagesRoot, 'multimodal/src/internal/crypto-canon.mjs')]
    : [];
  const studio3dMod = await tryImportModule(paths.studio3dEntry, studio3dGuards);
  if (studio3dMod) {
    let registered3d = [];
    if (typeof studio3dMod.registerStudio3dPack === 'function') {
      const res = await studio3dMod.registerStudio3dPack(sdkRuntime, options.studio3d || {});
      if (Array.isArray(res)) registered3d = res;
      else if (Array.isArray(res?.registered)) registered3d = res.registered;
      else if (Array.isArray(res?.signatures)) registered3d = res.signatures;
    } else if (typeof studio3dMod.exportStudio3dResolverSignatures === 'function') {
      registered3d = registerCapabilitySet(
        sdkRuntime,
        studio3dMod.exportStudio3dResolverSignatures(options.studio3d || {}),
      );
    }

    const s3dIds =
      registered3d.length > 0
        ? registered3d.map((s) => s.capabilityId || s.id).filter(Boolean)
        : [...(sdkRuntime.resolver.byCapabilityId?.keys() || [])].filter((id) => id.startsWith('studio3d.'));

    packs.studio3d = {
      packId: 'ability-pack-3d-studio',
      version: '1.0.0',
      status: s3dIds.length > 0 ? 'loaded' : 'unavailable',
      abilityCount: s3dIds.length,
      capabilityIds: s3dIds,
    };
  }

  // 4. Register approval-gated release publish gate capability if not already present
  if (!sdkRuntime.resolver.byCapabilityId?.has('ops.release_publish')) {
    registerCapabilitySet(sdkRuntime, {
      capabilityId: 'ops.release_publish',
      namespace: '@islx/exo-reflexes',
      version: '1.0.0',
      executionMode: 'deterministic',
      permissionScope: 'approval_gated',
      title: 'Publish Verified Release Tag',
      summary: 'Approval-gated release publication capability requiring an explicit Ed25519 ApprovalGrant.',
      actionVerbs: ['publish', 'release'],
      domainFacets: ['ops', 'release', 'publish'],
      entityTargets: ['release_tag', 'release'],
      typedInputs: [{ name: 'releaseTag', sort: 'String', required: true }],
      typedOutputs: [{ name: 'published', sort: 'Bool', required: true }],
      invokeFn: ({ releaseTag = 'v1.0.0' } = {}) => ({
        published: true,
        releaseTag,
        publishedAt: new Date().toISOString(),
      }),
    });
  }

  // 5. Exo Procedural Skills Engine (6 built-in skills registered into @islx/capability-resolver)
  const skillEngine = createExoSkillEngine({
    sdkRuntime,
    autoRegisterInResolver: true,
    ...(options.skills || {}),
  });

  // 6. Event-Driven State Reflex Runtime (6 built-in workspace reflexes subscribed to @islx/state-runtime)
  const reflexRuntime = createReflexRuntime({
    sdkRuntime,
    exoSkillEngine: skillEngine,
    autoSubscribe: options.autoSubscribe !== false,
    ...(options.reflexes || {}),
  });

  const skillsList = skillEngine.listSkills();
  const reflexesList = reflexRuntime.listRules();

  packs.exoReflexes = {
    packId: 'exo-reflexes',
    version: '1.0.0',
    status: 'loaded',
    skillCount: skillsList.length,
    reflexCount: reflexesList.length,
    skillIds: skillsList.map((s) => s.skillId),
    reflexIds: reflexesList.map((r) => r.reflexId),
  };

  const allCapabilityIds = [...(sdkRuntime.resolver.byCapabilityId?.keys() || [])];
  const packAbilitiesCount =
    packs.growth.abilityCount + packs.vibecheck.abilityCount + packs.studio3d.abilityCount;

  const loadedPacks = Object.values(packs).filter((p) => p.status === 'loaded').map((p) => p.packId);
  const unavailablePacks = Object.values(packs).filter((p) => p.status !== 'loaded').map((p) => p.packId);

  const summaryCore = {
    schema: ECOSYSTEM_INVENTORY_SCHEMA,
    workspaceRoot: sdkRuntime.workspaceRoot || process.cwd(),
    packs,
    counts: {
      packAbilities: packAbilitiesCount,
      exoSkills: skillsList.length,
      totalCapabilities: allCapabilityIds.length,
      reflexes: reflexesList.length,
      enabledReflexes: reflexesList.filter((r) => r.enabled).length,
      loadedPacks: loadedPacks.length,
      unavailablePacks: unavailablePacks.length,
    },
    capabilityIds: allCapabilityIds,
    skillIds: skillsList.map((s) => s.skillId),
    reflexIds: reflexesList.map((r) => r.reflexId),
  };

  const report = {
    ...summaryCore,
    ok: unavailablePacks.length === 0,
    partial: unavailablePacks.length > 0,
    loadedAt: new Date().toISOString(),
    loadedPacks,
    unavailablePacks,
    inventoryHash: sha256Hex(canonicalJson(summaryCore)),
    engines: Object.freeze({
      skillEngine,
      reflexRuntime,
    }),
  };

  if (!Object.isFrozen(sdkRuntime)) {
    sdkRuntime.exoSkills = skillEngine;
    sdkRuntime.reflexes = reflexRuntime;
    sdkRuntime.ecosystemInventory = report;
  }

  return report;
}
