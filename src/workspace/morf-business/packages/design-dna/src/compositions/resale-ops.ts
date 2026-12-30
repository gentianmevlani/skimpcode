import { z } from 'zod';
import type { ComponentVariantMap } from '../schema/index.js';

/** Dashboard composition modes — layout/density emphasis, not business rules. */
export const RESALE_COMPOSITION_IDS = ['dense-ops', 'merchandising', 'executive'] as const;

export type ResaleCompositionId = (typeof RESALE_COMPOSITION_IDS)[number];

export const ResaleCompositionIdSchema = z.enum(RESALE_COMPOSITION_IDS);

export const DEFAULT_RESALE_COMPOSITION_ID: ResaleCompositionId = 'dense-ops';

export interface ResaleCompositionDefinition {
  id: ResaleCompositionId;
  label: string;
  /** Operator-facing one-liner — presentation only. */
  emphasis: string;
  density: 'compact' | 'comfortable' | 'spacious';
  asymmetry: 'left-weighted' | 'balanced' | 'right-weighted';
  contentRhythm: 'tight' | 'measured' | 'open';
  /** Variant overrides layered AFTER family + archetype overlay. */
  variantOverrides: Partial<ComponentVariantMap>;
  rules: string[];
}

/**
 * Three compositions every verified Resale OS family must support.
 * Same ISL / commands / evidence — only density, nav, photo/table emphasis change.
 */
export const RESALE_COMPOSITIONS: Record<ResaleCompositionId, ResaleCompositionDefinition> = {
  'dense-ops': {
    id: 'dense-ops',
    label: 'Dense Ops',
    emphasis: 'Scan-first floor console — tables, compact rail, verb-primary actions',
    density: 'compact',
    asymmetry: 'left-weighted',
    contentRhythm: 'tight',
    variantOverrides: {
      sidebarNav: 'compact-ops',
      dataTable: 'ops-dense',
      table: 'ops-dense',
      itemThumbnail: 'photo-first',
      pageHeader: 'ops-header',
      commandBar: 'verb-primary',
      appShell: 'ops-shell',
    },
    rules: [
      'inventory is tabular first',
      'compact operational navigation',
      'primary actions stay verb-primary',
    ],
  },
  merchandising: {
    id: 'merchandising',
    label: 'Merchandising',
    emphasis:
      'Magazine storefront — hero photograph stage, bento photo board, floating command pill',
    density: 'comfortable',
    asymmetry: 'balanced',
    contentRhythm: 'measured',
    variantOverrides: {
      sidebarNav: 'soft-rail',
      dataTable: 'ops-dense',
      table: 'ops-dense',
      itemThumbnail: 'photo-hero',
      pageHeader: 'open-header',
      commandBar: 'verb-primary',
      appShell: 'merch-magazine',
      emptyState: 'open-empty',
    },
    rules: [
      'item photographs dominate stage — no KPI mast',
      'no left rail; brand mast only',
      'commands live in a floating pill dock',
    ],
  },
  executive: {
    id: 'executive',
    label: 'Executive',
    emphasis: 'Glass economics command center — KPI hero, proof feed, floating iOS nav dock',
    density: 'spacious',
    asymmetry: 'right-weighted',
    contentRhythm: 'open',
    variantOverrides: {
      sidebarNav: 'floating-dock',
      dataTable: 'ops-dense',
      table: 'ops-dense',
      itemThumbnail: 'photo-first',
      pageHeader: 'exec-header',
      commandBar: 'verb-primary',
      monetaryMetric: 'exec-money',
      appShell: 'exec-aurora',
      evidencePanel: 'bound-evidence',
    },
    rules: [
      'cost / ask / margin hierarchy is primary',
      'primary nav is a floating iOS-style dock — not a top-link row',
      'spacious glass measure — not a photo magazine',
    ],
  },
};

export function requireComposition(id: string): ResaleCompositionDefinition {
  const hit = RESALE_COMPOSITIONS[id as ResaleCompositionId];
  if (!hit) {
    throw new Error(
      `Unknown Resale composition: ${id}. Supported: ${RESALE_COMPOSITION_IDS.join(', ')}`,
    );
  }
  return hit;
}

export function applyCompositionVariants(
  variants: ComponentVariantMap,
  compositionId: ResaleCompositionId,
): ComponentVariantMap {
  const composition = requireComposition(compositionId);
  return {
    ...variants,
    ...composition.variantOverrides,
  } as ComponentVariantMap;
}

export function isResaleCompositionId(
  value: string | undefined | null,
): value is ResaleCompositionId {
  return !!value && (RESALE_COMPOSITION_IDS as readonly string[]).includes(value);
}
