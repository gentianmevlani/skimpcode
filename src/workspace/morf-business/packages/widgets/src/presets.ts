/**
 * The 8 home presets. Each is a design-DNA family, reused by id — palette,
 * type, density, radius and motion all come from the family definition. No
 * second token system: this file only projects a family onto WidgetTokens.
 */
import { requireFamily, type DesignFamilyDefinition } from '../../design-dna/src/families/registry';
import type { WidgetTokens } from './types.js';

import { DEFAULT_PRESET_ID, isWidgetPresetId, WIDGET_PRESET_IDS, type WidgetPresetId } from './preset-ids.js';

/** Operations-flavoured families suited to a contractor's home; order = picker order (preset-ids.ts). */
export { DEFAULT_PRESET_ID, isWidgetPresetId, WIDGET_PRESET_IDS, type WidgetPresetId };

export interface WidgetPreset {
  id: WidgetPresetId;
  /** The family's own label. */
  name: string;
  personality: string;
  tokens: WidgetTokens;
}

export function tokensFromFamily(def: DesignFamilyDefinition): WidgetTokens {
  const t = def.baseTokens;
  const still = def.motion.character === 'still';
  return {
    presetId: def.family.id,
    palette: { ...t.colors },
    type: {
      display: def.typography.display,
      body: def.typography.body,
      mono: def.typography.mono,
      base: def.typography.scale.base,
      small: def.typography.scale.sm,
      figure: def.typography.scale.xl,
    },
    density: t.spacing.density,
    gap: t.spacing.gap,
    pad: t.spacing.cardPad,
    radius: { sm: t.radii.sm, md: t.radii.md },
    motion: { durationMs: still ? 0 : def.motion.durationMs.short, easing: def.motion.easing },
  };
}

export function getWidgetPreset(id: string): WidgetPreset {
  if (!isWidgetPresetId(id)) throw new Error(`Unknown widget preset "${id}"; expected one of ${WIDGET_PRESET_IDS.join(', ')}`);
  const def = requireFamily(id);
  return { id, name: def.family.label, personality: def.family.personality, tokens: tokensFromFamily(def) };
}

export function listWidgetPresets(): WidgetPreset[] {
  return WIDGET_PRESET_IDS.map(getWidgetPreset);
}

/** Tokens → `--w-*` custom properties. The only place token values enter the DOM. */
export function tokensToCssVars(tokens: WidgetTokens): Record<string, string> {
  const p = tokens.palette;
  return {
    '--w-paper': p.paper,
    '--w-ink': p.ink,
    '--w-muted': p.muted,
    '--w-line': p.line,
    '--w-accent': p.accent,
    '--w-accent-fg': p.accentForeground,
    '--w-card': p.card,
    '--w-font-display': tokens.type.display,
    '--w-font-body': tokens.type.body,
    '--w-font-mono': tokens.type.mono,
    '--w-text': tokens.type.base,
    '--w-text-sm': tokens.type.small,
    '--w-text-figure': tokens.type.figure,
    '--w-gap': tokens.gap,
    '--w-pad': tokens.pad,
    '--w-radius-sm': tokens.radius.sm,
    '--w-radius': tokens.radius.md,
    '--w-motion': `${tokens.motion.durationMs}ms`,
    '--w-ease': tokens.motion.easing,
  };
}
