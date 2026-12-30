// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * studio-graphite — token foundation for the studio Showcase Family.
 *
 * A graphite studio wall the work hangs on. The ground recedes so colour in the artboard is the only colour, ink is paper-white, and a single cyan marks the selection. Dark on purpose, not for atmosphere.
 */
export const studioGraphiteFamily: DesignFamilyDefinition = {
  family: {
    id: 'studio-graphite',
    label: "Studio Graphite",
    personality: "recessed creative canvas",
    archetypeHints: ['studio', 'canvas', 'media'],
  },
  baseTokens: {
    colors: {
      paper: '#191A1D',
      ink: '#F1F2F4',
      muted: '#9AA0A8',
      line: 'rgba(241,242,244,.14)',
      accent: '#22B8D6',
      accentForeground: '#08191E',
      card: '#212328',
    },
    radii: { none: '0px', sm: '4px', md: '8px', lg: '14px' },
    spacing: {
      grid: '4px',
      density: 'compact',
      sectionPy: '2.5rem',
      gap: '0.8rem',
      cardPad: '0.95rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 2px rgba(0,0,0,.4)',
      deep: '0 16px 40px rgba(0,0,0,.55)',
    },
  },
  typography: {
    display: "'Sora', 'Helvetica Neue', Arial, sans-serif",
    body: "'Manrope', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.6875rem',
      sm: '0.8125rem',
      base: '0.9375rem',
      lg: '1.0625rem',
      xl: '1.3125rem',
      display: 'clamp(1.875rem, 3.5vw, 3rem)',
    },
  },
  layout: {
    maxMeasureCh: 72,
    grid: '4px',
    sections: ['canvas', 'layers', 'inspector', 'takes'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'raised',
    borderLanguage: 'hairline',
    cornerLanguage: 'soft',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'expressive',
    honorReducedMotion: true,
    durationMs: { micro: 90, short: 150, medium: 260 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  },
  componentVariants: {
    appShell: 'studio-shell',
    sidebarNav: 'layer-panel',
    pageHeader: 'canvas-header',
    commandBar: 'context-dock',
    dataTable: 'take-rows',
    itemThumbnail: 'artboard-thumb',
    statusBadge: 'selection-mark',
    monetaryMetric: 'plain-money',
    evidencePanel: 'version-panel',
    detailDrawer: 'inspector-drawer',
    formSection: 'inspector-section',
    emptyState: 'studio-empty',
    button: 'soft-rect',
    input: 'dark-field',
    select: 'dark-field',
    tabs: 'soft-underline',
    alert: 'dark-banner',
    table: 'take-rows',
    card: 'artboard-card',
    nav: 'layer-panel',
  },
  rules: [
    'the ground recedes so the work is the only colour on screen',
    'one cyan for the selection; never for chrome',
    'dark because the canvas needs it, not for atmosphere',
    'motion is expressive but compositable — transform and opacity only',
  ],
};
