// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * dark-cinematic — token foundation for the Immersive Showcase Family.
 *
 * Referenced as `tokenFoundationId: 'dark-cinematic'` by the Immersive family
 * but absent from the registry, so every Immersive app resolved to no theme at
 * all. See `dispatch-bay.ts` for the same failure on the Command family.
 *
 * This is the ONE family in the set that is legitimately dark: a cinematic stage
 * needs a ground that recedes so the subject can carry the frame. Every other
 * Showcase token foundation is light, which is the point — "premium" is not a
 * synonym for "dark", and six dark products are six of the same product.
 */
export const darkCinematicFamily: DesignFamilyDefinition = {
  family: {
    id: 'dark-cinematic',
    label: 'Dark Cinematic',
    personality: 'staged and spatial',
    archetypeHints: ['marketplace', 'storefront', 'experiences'],
  },
  baseTokens: {
    colors: {
      paper: '#0C0D10',
      ink: '#F2F3F5',
      muted: '#9AA0AA',
      line: 'rgba(242,243,245,.14)',
      accent: '#C8A96A',
      accentForeground: '#0C0D10',
      card: 'rgba(24,26,31,.72)',
    },
    radii: {
      none: '0px',
      sm: '10px',
      md: '16px',
      lg: '22px',
    },
    spacing: {
      grid: '4px',
      density: 'spacious',
      sectionPy: '5.5rem',
      gap: '1.25rem',
      cardPad: '1.35rem',
    },
    shadows: {
      none: 'none',
      soft: '0 18px 48px rgba(0,0,0,.45)',
      deep: '0 48px 120px rgba(0,0,0,.6)',
    },
  },
  typography: {
    display: "'Bricolage Grotesque', 'Söhne Breit', 'Helvetica Neue', Arial, sans-serif",
    // Not Inter: the validator bans it outright as a primary, and no other
    // family in the set reads as the default sans either.
    body: "'General Sans', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.2rem',
      xl: '1.65rem',
      display: 'clamp(2.5rem, 6vw, 4.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 64,
    grid: '4px',
    sections: ['stage', 'world', 'proof', 'entry'],
    // The stage is cut off-centre so the subject holds the left of the frame
    // and the chrome collects on the right. `dramatic` was not a value the
    // schema has ever accepted — it failed validation, which is why this family
    // never reached the gallery or the designHash matrix.
    asymmetry: 'right-weighted',
  },
  surfaces: {
    // The floating dock is the component variant; at the token layer that is a
    // raised surface. The schema has three elevations and `floating` is not one.
    elevation: 'raised',
    borderLanguage: 'hairline',
    cornerLanguage: 'round',
    contentRhythm: 'open',
  },
  motion: {
    character: 'expressive',
    honorReducedMotion: true,
    durationMs: { micro: 160, short: 320, medium: 560 },
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
  componentVariants: {
    button: 'stage-pill',
    input: 'floating-field',
    select: 'floating-field',
    table: 'ops-dense',
    card: 'stage-panel',
    nav: 'floating-dock',
    appShell: 'stage-shell',
    sidebarNav: 'floating-dock',
    pageHeader: 'stage-header',
    commandBar: 'context-dock',
    dataTable: 'ops-dense',
    itemThumbnail: 'stage-thumb',
    statusBadge: 'scene-chip',
    monetaryMetric: 'stage-metric',
    evidencePanel: 'stage-evidence',
    detailDrawer: 'stage-drawer',
    formSection: 'airy-section',
    emptyState: 'stage-empty',
    tabs: 'soft-underline',
    alert: 'stage-banner',
  },
  rules: [
    'the only dark foundation in the set; darkness is a stage, not a mood board',
    'one warm accent; the subject supplies the color',
    'chrome floats over the canvas and never crops it',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
