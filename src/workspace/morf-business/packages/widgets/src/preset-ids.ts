/** Preset ids only (no design-dna import), so layouts and codegen can name a preset without loading families. */
export const WIDGET_PRESET_IDS = [
  'dispatch-bay',
  'gantry-steel',
  'navy-console',
  'formwork',
  'field-notebook',
  'punch-card',
  'meridian-enterprise',
  'atlas-ops',
] as const;
export type WidgetPresetId = (typeof WIDGET_PRESET_IDS)[number];

export const DEFAULT_PRESET_ID: WidgetPresetId = 'dispatch-bay';

export function isWidgetPresetId(id: string): id is WidgetPresetId {
  return (WIDGET_PRESET_IDS as readonly string[]).includes(id);
}
