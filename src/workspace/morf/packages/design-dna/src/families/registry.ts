// @ts-nocheck
import { atlasCartographyFamily } from './atlas-cartography.js';
import { counterOakFamily } from './counter-oak.js';
import { postRoomFamily } from './post-room.js';
import { gantrySteelFamily } from './gantry-steel.js';
import { sealAndWaxFamily } from './seal-and-wax.js';
import { fieldNotebookFamily } from './field-notebook.js';
import { punchCardFamily } from './punch-card.js';
import { clinicLinenFamily } from './clinic-linen.js';
import { lobbyTerrazzoFamily } from './lobby-terrazzo.js';
import { studioGraphiteFamily } from './studio-graphite.js';
import { atlasOpsFamily } from './atlas-ops.js';
import { darkCinematicFamily } from './dark-cinematic.js';
import { dispatchBayFamily } from './dispatch-bay.js';
import { editorialLuxeFamily } from './editorial-luxe.js';
import { formworkFamily } from './formwork.js';
import { kindredResaleFamily } from './kindred-resale.js';
import { ledgerAndCoFamily } from './ledger-and-co.js';
import { monoNoirFamily } from './mono-noir.js';
import { meridianEnterpriseFamily } from './meridian-enterprise.js';
import { monoNoirOpsFamily } from './mono-noir-ops.js';
import { risoPressFamily } from './riso-press.js';
import { soleVaultFamily } from './sole-vault.js';
import { terraVerdeFamily } from './terra-verde.js';
import { swissBrutalistFamily } from './swiss-brutalist.js';
import { warmMinimalFamily } from './warm-minimal.js';
import { periwinkleGridFamily } from './periwinkle-grid.js';
import { folioPaperFamily } from './folio-paper.js';
import { frostedIndigoFamily } from './frosted-indigo.js';
import { magazineGridFamily } from './magazine-grid.js';
import { cobaltRailFamily } from './cobalt-rail.js';
import { navyConsoleFamily } from './navy-console.js';
import type { DesignFamilyDefinition } from './types.js';
import { RESALE_OS_FAMILY_CAP, FAMILY_COMPATIBILITY } from '../compatibility/resale-ops.js';

/**
 * Verified Resale OS skins — hard cap 11.
 *
 * Territories, not recolors: warm · editorial · kindred · swiss · mono · atlas ·
 * ledger · formwork · sole-vault · terra-verde · riso-press.
 *
 * Raised from 8 on 2026-08-05. The cap exists so Resale OS cannot absorb the
 * full showcase catalog and become a theme picker, and that reasoning still
 * holds — it moved because three niches arrived whose subject matter has a
 * genuinely different visual territory, not because eight felt tight. A sneaker
 * vault is void-black with zero radii; a plant shop is oat paper with generous
 * ones; a print-zine archive is inked stock with condensed type. Dressing any of
 * them in a borrowed palette would have made the niche packs look like one
 * store with three logos.
 */
export const RESALE_OS_FAMILY_IDS = [
  'warm-minimal',
  'editorial-luxe',
  'kindred-resale',
  'swiss-brutalist',
  'mono-noir',
  'atlas-cartography',
  'ledger-and-co',
  'formwork',
  'sole-vault',
  'terra-verde',
  'riso-press',
] as const;

export type ResaleOsFamilyId = (typeof RESALE_OS_FAMILY_IDS)[number];

export const DEFAULT_RESALE_OS_FAMILY_ID: ResaleOsFamilyId = 'warm-minimal';

if (RESALE_OS_FAMILY_IDS.length > RESALE_OS_FAMILY_CAP) {
  throw new Error(
    `Resale OS family cap exceeded: ${RESALE_OS_FAMILY_IDS.length} > ${RESALE_OS_FAMILY_CAP}`,
  );
}

// Fail fast on registry drift: every verified skin must declare compatibility.
for (const id of RESALE_OS_FAMILY_IDS) {
  const row = FAMILY_COMPATIBILITY.get(id);
  if (!row) {
    throw new Error(`Resale OS family ${id} has no FAMILY_COMPATIBILITY declaration`);
  }
  if (row.certification !== 'VERIFIED' || !row.compatibleArchetypes.includes('resale-ops')) {
    throw new Error(
      `Resale OS family ${id} must be VERIFIED resale-ops compatible (got ${row.certification})`,
    );
  }
}

export const FAMILY_REGISTRY: ReadonlyMap<string, DesignFamilyDefinition> = new Map([
  [warmMinimalFamily.family.id, warmMinimalFamily],
  [editorialLuxeFamily.family.id, editorialLuxeFamily],
  [kindredResaleFamily.family.id, kindredResaleFamily],
  [swissBrutalistFamily.family.id, swissBrutalistFamily],
  [monoNoirFamily.family.id, monoNoirFamily],
  [atlasCartographyFamily.family.id, atlasCartographyFamily],
  [ledgerAndCoFamily.family.id, ledgerAndCoFamily],
  [formworkFamily.family.id, formworkFamily],
  [soleVaultFamily.family.id, soleVaultFamily],
  [terraVerdeFamily.family.id, terraVerdeFamily],
  [risoPressFamily.family.id, risoPressFamily],
  // Showcase token foundations — referenced by the Showcase Family registry.
  // Not counted toward the Resale OS family cap of 11.
  [dispatchBayFamily.family.id, dispatchBayFamily],
  [darkCinematicFamily.family.id, darkCinematicFamily],
  // One foundation per Showcase Family. Twenty-five families used to share
  // sixteen foundations, so two families on one foundation inherited the same
  // ground, corner language, elevation and motion character — the architecture
  // differed and the material did not. Not counted toward the Resale OS cap.
  [counterOakFamily.family.id, counterOakFamily],
  [postRoomFamily.family.id, postRoomFamily],
  [gantrySteelFamily.family.id, gantrySteelFamily],
  [sealAndWaxFamily.family.id, sealAndWaxFamily],
  [fieldNotebookFamily.family.id, fieldNotebookFamily],
  [punchCardFamily.family.id, punchCardFamily],
  [clinicLinenFamily.family.id, clinicLinenFamily],
  [lobbyTerrazzoFamily.family.id, lobbyTerrazzoFamily],
  [studioGraphiteFamily.family.id, studioGraphiteFamily],
  // Precision's own material (ported from the task-grid showcase); it borrowed
  // warm-minimal's resale skin before. Not counted toward the Resale OS cap.
  [periwinkleGridFamily.family.id, periwinkleGridFamily],
  // Atelier's own material (ported from the folio-shop showcase); it borrowed
  // terra-verde's plant-shop skin before. Not counted toward the Resale OS cap.
  [folioPaperFamily.family.id, folioPaperFamily],
  // Immersive's own material (ported from the glass-cloud showcase); it wore
  // dark-cinematic before. Not counted toward the Resale OS cap.
  [frostedIndigoFamily.family.id, frostedIndigoFamily],
  // Editorial's own material (ported from the editorial-grid showcase); it
  // borrowed editorial-luxe's resale skin before. Not counted toward the cap.
  [magazineGridFamily.family.id, magazineGridFamily],
  // Signal's own material (ported from the job-signal showcase); it borrowed
  // atlas-cartography's parchment before. Not counted toward the cap.
  [cobaltRailFamily.family.id, cobaltRailFamily],
  // Command's own material (ported from the customer-ops showcase); it wore
  // dispatch-bay before. Not counted toward the Resale OS cap.
  [navyConsoleFamily.family.id, navyConsoleFamily],
  // Legacy aliases — not counted toward the Resale OS family cap of 11
  [monoNoirOpsFamily.family.id, monoNoirOpsFamily],
  [atlasOpsFamily.family.id, atlasOpsFamily],
  [meridianEnterpriseFamily.family.id, meridianEnterpriseFamily],
]);

export function listFamilies(): readonly DesignFamilyDefinition[] {
  return [...FAMILY_REGISTRY.values()];
}

export function listResaleOsFamilies(): readonly DesignFamilyDefinition[] {
  return RESALE_OS_FAMILY_IDS.map((id) => {
    const family = FAMILY_REGISTRY.get(id);
    if (!family) throw new Error(`Missing Resale OS family: ${id}`);
    return family;
  });
}

export function getFamily(familyId: string): DesignFamilyDefinition | undefined {
  return FAMILY_REGISTRY.get(familyId);
}

export function requireFamily(familyId: string): DesignFamilyDefinition {
  const family = getFamily(familyId);
  if (!family) {
    throw new Error(
      `Unknown DesignDNA family: ${familyId}. Supported: ${[...FAMILY_REGISTRY.keys()].join(', ')}`,
    );
  }
  return family;
}

export type { DesignFamilyDefinition } from './types.js';
export { warmMinimalFamily } from './warm-minimal.js';
export { editorialLuxeFamily } from './editorial-luxe.js';
export { kindredResaleFamily } from './kindred-resale.js';
export { swissBrutalistFamily } from './swiss-brutalist.js';
export { monoNoirFamily } from './mono-noir.js';
export { atlasCartographyFamily } from './atlas-cartography.js';
export { ledgerAndCoFamily } from './ledger-and-co.js';
export { formworkFamily } from './formwork.js';
export { soleVaultFamily } from './sole-vault.js';
export { terraVerdeFamily } from './terra-verde.js';
export { risoPressFamily } from './riso-press.js';
export { monoNoirOpsFamily } from './mono-noir-ops.js';
export { atlasOpsFamily } from './atlas-ops.js';
export { meridianEnterpriseFamily } from './meridian-enterprise.js';
export { dispatchBayFamily } from './dispatch-bay.js';
export { darkCinematicFamily } from './dark-cinematic.js';
export { periwinkleGridFamily } from './periwinkle-grid.js';
export { folioPaperFamily } from './folio-paper.js';
export { frostedIndigoFamily } from './frosted-indigo.js';
export { magazineGridFamily } from './magazine-grid.js';
export { cobaltRailFamily } from './cobalt-rail.js';
export { navyConsoleFamily } from './navy-console.js';
