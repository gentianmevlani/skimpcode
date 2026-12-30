// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * gantry-steel — token foundation for the yard Showcase Family.
 *
 * Galvanised steel under a grey sky. Read at distance, in weather, by someone holding a radio: cool grey ground, near-black ink, a dark amber that survives sunlight, hard corners and a compact gauge.
 */
export const gantrySteelFamily: DesignFamilyDefinition = {
  family: {
    id: 'gantry-steel',
    label: "Gantry Steel",
    personality: "galvanised outdoor operations",
    archetypeHints: ['yard', 'dock', 'logistics'],
  },
  baseTokens: {
    colors: {
      paper: '#E7E9E6',
      ink: '#171A18',
      muted: '#5A625C',
      line: 'rgba(23,26,24,.22)',
      accent: '#8F5A0E',
      accentForeground: '#FFFFFF',
      card: '#F6F7F5',
    },
    radii: { none: '0px', sm: '0px', md: '2px', lg: '2px' },
    spacing: {
      grid: '4px',
      density: 'compact',
      sectionPy: '2.25rem',
      gap: '0.7rem',
      cardPad: '0.8rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 0 rgba(23,26,24,.2)',
      deep: '0 2px 0 rgba(23,26,24,.28)',
    },
  },
  typography: {
    display: "'Encode Sans Condensed', 'Oswald', 'Helvetica Neue', Arial, sans-serif",
    body: "'Work Sans', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Roboto Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.6875rem',
      sm: '0.8125rem',
      base: '0.9375rem',
      lg: '1.0625rem',
      xl: '1.3125rem',
      display: 'clamp(1.75rem, 3vw, 2.625rem)',
    },
  },
  layout: {
    maxMeasureCh: 80,
    grid: '4px',
    sections: ['yard', 'doors', 'gate', 'dispatch'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'strong',
    cornerLanguage: 'sharp',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 80, short: 130, medium: 200 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    appShell: 'yard-shell',
    sidebarNav: 'zone-map',
    pageHeader: 'yard-header',
    commandBar: 'dispatch-strip',
    dataTable: 'ops-dense',
    itemThumbnail: 'hard-thumb',
    statusBadge: 'signal-lamp',
    monetaryMetric: 'ops-metric',
    evidencePanel: 'hard-evidence',
    detailDrawer: 'hard-drawer',
    formSection: 'tight-section',
    emptyState: 'yard-empty',
    button: 'hard-rect',
    input: 'hard-rect',
    select: 'hard-rect',
    tabs: 'hard-underline',
    alert: 'safety-banner',
    table: 'ops-dense',
    card: 'bay-panel',
    nav: 'zone-map',
  },
  rules: [
    'legible at distance and in daylight; contrast beats atmosphere',
    'hard corners, flat surfaces, no elevation theatre',
    'one amber reserved for occupancy and exception',
    'compact gauge — a yard fits more doors than a dashboard fits cards',
  ],
};
