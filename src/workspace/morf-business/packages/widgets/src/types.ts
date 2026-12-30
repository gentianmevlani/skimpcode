/**
 * The shared shapes come from @wholestack/contracts (Lane 1, frozen). This
 * package adds only what a renderer needs on top: tokens and the fetcher seam.
 */
export type {
  ViewField,
  ViewFieldType,
  ViewManifest,
  ViewManifestEntry,
  ViewResult,
  WidgetKind,
  WidgetSpec,
  WidgetCatalog,
  HomeLayout,
} from '@wholestack/contracts';

import type { ViewResult } from '@wholestack/contracts';

/**
 * Design tokens a widget reads — palette, type, density, radius, motion. Every
 * value comes from a design-DNA family (presets.ts); there is no second token
 * system. Renderers never read these directly: the grid writes them as
 * `--w-*` custom properties and renderers reference only `var(--w-*)`.
 */
export interface WidgetTokens {
  presetId: string;
  palette: {
    paper: string;
    ink: string;
    muted: string;
    line: string;
    accent: string;
    accentForeground: string;
    card: string;
  };
  type: { display: string; body: string; mono: string; base: string; small: string; figure: string };
  density: 'compact' | 'comfortable' | 'spacious';
  gap: string;
  pad: string;
  radius: { sm: string; md: string };
  motion: { durationMs: number; easing: string };
}

/** One view read. The package never knows whether this is HTTP or the desktop bridge. */
export interface ViewRequest {
  viewId: string;
  params: Record<string, unknown>;
  signal?: AbortSignal;
}
export type ViewFetcher = (request: ViewRequest) => Promise<ViewResult>;

/** Values the owner chose on the home screen that bind to widget params. */
export interface UserParams {
  range?: unknown;
  projectId?: string;
}
