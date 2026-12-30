// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
export interface CanvasImageAdjustments {
  readonly brightness: number;
  readonly contrast: number;
  readonly saturation: number;
  readonly grayscale: number;
  readonly sepia: number;
  readonly hue: number;
  readonly blur: number;
}
export const ORIGINAL_IMAGE: CanvasImageAdjustments = { brightness: 100, contrast: 100, saturation: 100, grayscale: 0, sepia: 0, hue: 0, blur: 0 };
export const IMAGE_FILTERS: readonly { id: string; label: string; adjustments: CanvasImageAdjustments }[] = [
  { id: 'original', label: 'Original', adjustments: ORIGINAL_IMAGE },
  { id: 'vivid', label: 'Vivid', adjustments: { ...ORIGINAL_IMAGE, contrast: 115, saturation: 130 } },
  { id: 'soft', label: 'Soft', adjustments: { ...ORIGINAL_IMAGE, brightness: 108, contrast: 88, saturation: 85 } },
  { id: 'mono', label: 'B&W', adjustments: { ...ORIGINAL_IMAGE, grayscale: 100, contrast: 115 } },
  { id: 'warm', label: 'Warm', adjustments: { ...ORIGINAL_IMAGE, sepia: 25, saturation: 115 } },
  { id: 'cool', label: 'Cool', adjustments: { ...ORIGINAL_IMAGE, hue: 12, saturation: 85 } },
  { id: 'vintage', label: 'Vintage', adjustments: { ...ORIGINAL_IMAGE, sepia: 45, contrast: 90, saturation: 80 } },
];
const LIMITS: Record<keyof CanvasImageAdjustments, readonly [number, number]> = { brightness: [0, 200], contrast: [0, 200], saturation: [0, 200], grayscale: [0, 100], sepia: [0, 100], hue: [-180, 180], blur: [0, 12] };
export function parseImageAdjustments(raw: unknown): CanvasImageAdjustments | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key => !Object.hasOwn(LIMITS, key))) return null;
  const result = { ...ORIGINAL_IMAGE };
  for (const key of Object.keys(LIMITS) as (keyof CanvasImageAdjustments)[]) {
    const value = input[key]; if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < LIMITS[key][0] || value > LIMITS[key][1]) return null;
    result[key] = value;
  }
  return result;
}
export function imageFilter(adjustments: CanvasImageAdjustments = ORIGINAL_IMAGE): string {
  const value = parseImageAdjustments(adjustments) ?? ORIGINAL_IMAGE;
  return `brightness(${value.brightness}%) contrast(${value.contrast}%) saturate(${value.saturation}%) grayscale(${value.grayscale}%) sepia(${value.sepia}%) hue-rotate(${value.hue}deg) blur(${value.blur}px)`;
}
/** Only validated numbers become CSS, including when an export originates outside the renderer. */
export function adjustedArtifactHtml(html: string, adjustments?: CanvasImageAdjustments): string {
  if (!adjustments) return html;
  const style = `<style data-wholestack-adjustments>html{filter:${imageFilter(adjustments)}!important}</style>`;
  const head = html.toLowerCase().indexOf('</head>');
  return head < 0 ? style + html : html.slice(0, head) + style + html.slice(head);
}
