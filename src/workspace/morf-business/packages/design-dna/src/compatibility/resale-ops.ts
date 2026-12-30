import { z } from 'zod';
import { RESALE_COMPOSITION_IDS } from '../compositions/resale-ops.js';

/**
 * Hard cap — Resale OS never absorbs the full showcase catalog.
 *
 * 8 → 11 on 2026-08-05 for the sneakers / plants / vintage niches, whose
 * subject matter occupies visual territory none of the original eight covers.
 * The cap is still a real limit: it is a refusal to become a theme picker, and
 * a new family must earn its slot by being a territory rather than a recolor.
 */
export const RESALE_OS_FAMILY_CAP = 11 as const;

export const CompatibilityCertificationSchema = z.enum(['VERIFIED', 'CANDIDATE', 'INCOMPATIBLE']);

export type CompatibilityCertification = z.infer<typeof CompatibilityCertificationSchema>;

export const FamilyCompatibilitySchema = z.object({
  familyId: z.string().min(1),
  compatibleArchetypes: z.array(z.string().min(1)).min(1),
  supportedCompositions: z.array(z.enum(RESALE_COMPOSITION_IDS)).min(1),
  certification: CompatibilityCertificationSchema,
  /** Optional surface-grammar axis — surfaces this family is fit to render (undefined = unconstrained). */
  compatibleSurfaces: z.array(z.string().min(1)).optional(),
  /** Optional engine-capability axis — capabilities this family assumes present (undefined = unconstrained). */
  requiredEngineCapabilities: z.array(z.string().min(1)).optional(),
  /** Why this family is / is not fit for operational resale. */
  notes: z.string().min(1),
});

export type FamilyCompatibility = z.infer<typeof FamilyCompatibilitySchema>;

/**
 * Compatibility declarations — not every DesignDNA family is Resale OS material.
 * Restaurant booking, WebGL experiments, portfolio skins stay out.
 */
export const FAMILY_COMPATIBILITY: ReadonlyMap<string, FamilyCompatibility> = new Map(
  (
    [
      {
        familyId: 'warm-minimal',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'storefront'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Calm operational warmth — default Resale OS skin',
      },
      {
        familyId: 'editorial-luxe',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'storefront'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Print-frame merchandising — sharp editorial territory',
      },
      {
        familyId: 'kindred-resale',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'storefront'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Coral thrift / community resale personality',
      },
      {
        familyId: 'swiss-brutalist',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Hard offset brutalism — high-contrast ops',
      },
      {
        familyId: 'mono-noir',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Dark hard-edge stage — not cyber terminal',
      },
      {
        familyId: 'atlas-cartography',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Parchment route-board / cartographic ops',
      },
      {
        familyId: 'ledger-and-co',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Soft-radius ledger noir — margin-first dark',
      },
      {
        familyId: 'formwork',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Drafting-paper poured frames — soft brutal studio ops',
      },
      {
        familyId: 'sole-vault',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'storefront'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Void-black sneaker vault — volt accent, zero radii, drop-culture urgency',
      },
      {
        familyId: 'terra-verde',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'storefront'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Oat paper and leaf green — nursery retail, airy rhythm, serif display',
      },
      {
        familyId: 'riso-press',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'storefront'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Inked print stock — riso orange on warm off-white, condensed display',
      },
      {
        familyId: 'mono-noir-ops',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'VERIFIED',
        notes: 'Legacy alias of mono-noir — not counted toward the 11-family cap',
      },
      {
        familyId: 'atlas-ops',
        compatibleArchetypes: ['resale-ops', 'marketplace', 'ops-dashboard'],
        supportedCompositions: ['dense-ops', 'merchandising', 'executive'],
        certification: 'CANDIDATE',
        notes: 'Legacy cool-dark atlas — superseded by atlas-cartography parchment territory',
      },
      {
        familyId: 'meridian-enterprise',
        compatibleArchetypes: ['resale-ops', 'ops-dashboard', 'planning-workstation'],
        supportedCompositions: ['dense-ops', 'executive'],
        certification: 'VERIFIED',
        notes: 'Blue/white enterprise planning workstation — AiVante primary skin',
      },
      // Explicit non-Resale examples (registry may hold them later)
      {
        familyId: 'iridescent-ai',
        compatibleArchetypes: ['marketing-landing'],
        supportedCompositions: ['merchandising'],
        certification: 'INCOMPATIBLE',
        notes: 'Showcase / generative aesthetic — unsuitable for floor ops',
      },
      {
        familyId: 'glass-vision',
        compatibleArchetypes: ['marketing-landing'],
        supportedCompositions: ['executive'],
        certification: 'INCOMPATIBLE',
        notes: 'Glassmorphism portfolio territory — not Resale OS',
      },
      // Showcase preview skins — live Resale OS may theme with these; ShipGate stays VERIFIED-only.
      {
        familyId: 'task-grid',
        compatibleArchetypes: ['ops-dashboard'],
        supportedCompositions: ['dense-ops'],
        certification: 'INCOMPATIBLE',
        notes: 'PREVIEW showcase skin — not VERIFIED for Resale OS ship',
      },
      {
        familyId: 'messaging-dark',
        compatibleArchetypes: ['ops-dashboard'],
        supportedCompositions: ['dense-ops'],
        certification: 'INCOMPATIBLE',
        notes: 'PREVIEW showcase skin — not VERIFIED for Resale OS ship',
      },
      {
        familyId: 'customer-ops',
        compatibleArchetypes: ['ops-dashboard'],
        supportedCompositions: ['dense-ops'],
        certification: 'INCOMPATIBLE',
        notes: 'PREVIEW showcase skin — not VERIFIED for Resale OS ship',
      },
    ] as const satisfies readonly FamilyCompatibility[]
  ).map((row) => [row.familyId, FamilyCompatibilitySchema.parse(row)]),
);

export function getFamilyCompatibility(familyId: string): FamilyCompatibility | undefined {
  return FAMILY_COMPATIBILITY.get(familyId);
}

export function requireResaleOsCompatibility(familyId: string): FamilyCompatibility {
  const row = getFamilyCompatibility(familyId);
  if (!row) {
    throw new Error(`No compatibility declaration for family: ${familyId}`);
  }
  if (row.certification !== 'VERIFIED') {
    throw new Error(`Family ${familyId} is ${row.certification} for Resale OS — ${row.notes}`);
  }
  if (!row.compatibleArchetypes.includes('resale-ops')) {
    throw new Error(`Family ${familyId} is not compatible with resale-ops archetype`);
  }
  return row;
}

export function assertCompositionSupported(familyId: string, compositionId: string): void {
  const row = requireResaleOsCompatibility(familyId);
  if (!(row.supportedCompositions as readonly string[]).includes(compositionId)) {
    throw new Error(
      `Family ${familyId} does not support composition ${compositionId}. Supported: ${row.supportedCompositions.join(', ')}`,
    );
  }
}

export class DesignFamilyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DesignFamilyError';
  }
}

/** General design-family resolution query — archetype is required; resale is just config. */
export interface DesignFamilyQuery {
  /** Target archetype (e.g. 'resale-ops', 'ops-dashboard'). Required — no domain default. */
  archetype: string;
  /** Composition mode the family must support, if known. */
  compositionId?: string;
  /** An explicit family to validate + use; honored only if it is itself compatible. */
  preferredFamilyId?: string;
  /** Surfaces the product needs — matched against a family's compatibleSurfaces if declared. */
  surfaces?: string[];
  /** Engine capabilities present — a family's requiredEngineCapabilities must be satisfied. */
  engineCapabilities?: string[];
}

function familyMatches(row: FamilyCompatibility, query: DesignFamilyQuery): boolean {
  if (row.certification !== 'VERIFIED') return false;
  if (!row.compatibleArchetypes.includes(query.archetype)) return false;
  if (
    query.compositionId &&
    !(row.supportedCompositions as readonly string[]).includes(query.compositionId)
  ) {
    return false;
  }
  if (
    query.surfaces &&
    row.compatibleSurfaces &&
    !query.surfaces.every((s) => row.compatibleSurfaces!.includes(s))
  ) {
    return false;
  }
  if (
    query.engineCapabilities &&
    row.requiredEngineCapabilities &&
    !row.requiredEngineCapabilities.every((c) => query.engineCapabilities!.includes(c))
  ) {
    return false;
  }
  return true;
}

/**
 * Resolve a DesignDNA family by compatibility — general over archetype, NOT resale-specific,
 * and NOT by blindly trusting a caller id. Given an archetype + optional surfaces / engine
 * capabilities / composition, returns a VERIFIED compatible family. A preferred family is
 * honored only if it is itself compatible; otherwise fail closed.
 */
export function resolveDesignFamily(query: DesignFamilyQuery): string {
  if (query.preferredFamilyId) {
    const row = getFamilyCompatibility(query.preferredFamilyId);
    if (!row) {
      throw new DesignFamilyError(
        `No compatibility declaration for preferred family ${query.preferredFamilyId}`,
      );
    }
    if (!familyMatches(row, query)) {
      throw new DesignFamilyError(
        `Preferred family ${query.preferredFamilyId} is not a compatible VERIFIED ${query.archetype} family`,
      );
    }
    return query.preferredFamilyId;
  }

  for (const row of FAMILY_COMPATIBILITY.values()) {
    if (familyMatches(row, query)) return row.familyId;
  }
  throw new DesignFamilyError(`No compatible VERIFIED family for archetype ${query.archetype}`);
}
