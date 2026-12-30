// @ts-nocheck
import type {
  DesignFamily,
  DesignTokens,
  TypographySystem,
  LayoutRules,
  SurfaceRules,
  MotionRules,
  ComponentVariantMap,
} from '../schema/index.js';

export interface DesignFamilyDefinition {
  family: DesignFamily;
  baseTokens: DesignTokens;
  typography: TypographySystem;
  layout: LayoutRules;
  surfaces: SurfaceRules;
  motion: MotionRules;
  componentVariants: ComponentVariantMap;
  rules: string[];
}
