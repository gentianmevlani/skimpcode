// @ts-nocheck
import { z } from 'zod';

import { ExpressionRootIdSchema, SurfaceExpressionPlanSchema } from './surface-expression.js';

export {
  ExpressionRootIdSchema,
  SurfaceExpressionPlanSchema,
  type ExpressionRootId,
  type SurfaceExpressionPlan,
} from './surface-expression.js';

export const DesignFamilySchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  personality: z.string().min(1),
  archetypeHints: z.array(z.string().min(1)).default([]),
});

export type DesignFamily = z.infer<typeof DesignFamilySchema>;

export const DesignTokensSchema = z.object({
  colors: z.object({
    paper: z.string().min(1),
    ink: z.string().min(1),
    muted: z.string().min(1),
    line: z.string().min(1),
    accent: z.string().min(1),
    accentForeground: z.string().min(1),
    card: z.string().min(1),
  }),
  radii: z.object({
    none: z.string().min(1),
    sm: z.string().min(1),
    md: z.string().min(1),
    lg: z.string().min(1),
  }),
  spacing: z.object({
    grid: z.enum(['4px', '8px']),
    density: z.enum(['compact', 'comfortable', 'spacious']),
    sectionPy: z.string().min(1),
    gap: z.string().min(1),
    cardPad: z.string().min(1),
  }),
  shadows: z.object({
    none: z.string().min(1),
    soft: z.string().min(1),
    deep: z.string().min(1),
  }),
});

export type DesignTokens = z.infer<typeof DesignTokensSchema>;

export const TypographySystemSchema = z.object({
  display: z.string().min(1),
  body: z.string().min(1),
  mono: z.string().min(1),
  scale: z.object({
    xs: z.string().min(1),
    sm: z.string().min(1),
    base: z.string().min(1),
    lg: z.string().min(1),
    xl: z.string().min(1),
    display: z.string().min(1),
  }),
});

export type TypographySystem = z.infer<typeof TypographySystemSchema>;

export const LayoutRulesSchema = z.object({
  maxMeasureCh: z.number().positive(),
  grid: z.enum(['4px', '8px']),
  sections: z.array(z.string().min(1)).min(1),
  asymmetry: z.enum(['left-weighted', 'balanced', 'right-weighted']),
});

export type LayoutRules = z.infer<typeof LayoutRulesSchema>;

export const SurfaceRulesSchema = z.object({
  elevation: z.enum(['flat', 'subtle', 'raised']),
  borderLanguage: z.enum(['none', 'hairline', 'strong']),
  cornerLanguage: z.enum(['sharp', 'soft', 'round']),
  contentRhythm: z.enum(['tight', 'measured', 'open']),
});

export type SurfaceRules = z.infer<typeof SurfaceRulesSchema>;

export const MotionRulesSchema = z.object({
  character: z.enum(['still', 'subtle', 'expressive']),
  honorReducedMotion: z.literal(true),
  durationMs: z.object({
    micro: z.number().int().positive(),
    short: z.number().int().positive(),
    medium: z.number().int().positive(),
  }),
  easing: z.string().min(1),
});

export type MotionRules = z.infer<typeof MotionRulesSchema>;

/** Semantic variants Resale OS (and gallery) must resolve — no family-specific classnames in app code. */
export const SEMANTIC_VARIANT_KEYS = [
  'appShell',
  'sidebarNav',
  'pageHeader',
  'commandBar',
  'dataTable',
  'itemThumbnail',
  'statusBadge',
  'monetaryMetric',
  'evidencePanel',
  'detailDrawer',
  'formSection',
  'emptyState',
  'button',
  'input',
  'select',
  'tabs',
  'alert',
  // legacy / shared keys still required
  'table',
  'card',
  'nav',
] as const;

export type SemanticVariantKey = (typeof SEMANTIC_VARIANT_KEYS)[number];

const semanticVariantShape = Object.fromEntries(
  SEMANTIC_VARIANT_KEYS.map((key) => [key, z.string().min(1)]),
) as Record<SemanticVariantKey, z.ZodString>;

export const ComponentVariantMapSchema = z.object(semanticVariantShape).catchall(z.string().min(1));

export type ComponentVariantMap = z.infer<typeof ComponentVariantMapSchema>;

/**
 * Binding from the compatibility ResolvedDesignSpec back to its sole visual
 * authority. Legacy specs may omit this while callers migrate; the theme
 * compiler always emits it.
 */
export const ThemeAuthorityBindingSchema = z.object({
  themeId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  contractHash: z.string().regex(/^[a-f0-9]{64}$/),
  compilerVersion: z.string().regex(/^\d+\.\d+\.\d+$/),
});

export type ThemeAuthorityBinding = z.infer<typeof ThemeAuthorityBindingSchema>;

export const ResolvedDesignSpecSchema = z.object({
  schemaVersion: z.literal('1'),
  family: DesignFamilySchema,
  tokens: DesignTokensSchema,
  typography: TypographySystemSchema,
  layout: LayoutRulesSchema,
  surfaces: SurfaceRulesSchema,
  motion: MotionRulesSchema,
  componentVariants: ComponentVariantMapSchema,
  /** Deterministic visual fingerprint (alias of designHash). */
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  /** Deterministic visual fingerprint — differs across family×composition. */
  designHash: z.string().regex(/^[a-f0-9]{64}$/),
  archetypeId: z.string().min(1).optional(),
  /** Dashboard composition — dense-ops | merchandising | executive. */
  compositionId: z.enum(['dense-ops', 'merchandising', 'executive']).optional(),
  /** Governed structural translation across landing, login, and dashboard. */
  surfaceExpression: SurfaceExpressionPlanSchema.optional(),
  /** Showcase donor provenance; visual authority remains the resolved family. */
  showcaseFamilyId: z.string().min(1).optional(),
  /** Sealed ThemeContract authority; present on all newly compiled themes. */
  themeAuthority: ThemeAuthorityBindingSchema.optional(),
  /** Territory language the compiler must not drop. */
  territoryLanguage: z
    .object({
      material: z.string().min(1),
      depth: z.string().min(1),
      density: z.string().min(1),
      navigation: z.string().min(1),
      chartGeometry: z.string().min(1),
      chartColorUse: z.string().min(1),
    })
    .optional(),
});

export type ResolvedDesignSpec = z.infer<typeof ResolvedDesignSpecSchema>;

/** Input from ProjectSpec.design — decisions before resolution. */
export const DesignDnaInputSchema = z.object({
  familyId: z.string().min(1),
  expressionRootId: ExpressionRootIdSchema.optional(),
  showcaseFamilyId: z.string().min(1).optional(),
  personality: z.string().min(1).optional(),
  density: z.enum(['compact', 'comfortable', 'spacious']).optional(),
  contrast: z.enum(['soft', 'balanced', 'high']).default('balanced'),
  motionCharacter: z.enum(['still', 'subtle', 'expressive']).default('subtle'),
  archetypeRules: z.array(z.string().min(1)).default([]),
  /**
   * Archetype id from ProjectSpec / engine. `resale-ops` enables the resale
   * overlay + composition stack; other archetypes resolve family tokens only.
   */
  archetypeId: z.string().min(1).optional(),
  /** Resale OS composition mode (requires archetypeId resale-ops). */
  compositionId: z.enum(['dense-ops', 'merchandising', 'executive']).optional(),
});

export type DesignDnaInput = z.infer<typeof DesignDnaInputSchema>;

export const CanonicalSurfaceSchema = z.enum([
  'landing',
  'login',
  'dashboard',
  'listings',
  'checkout',
  'settings',
]);

export type CanonicalSurface = z.infer<typeof CanonicalSurfaceSchema>;
