// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * editorial-luxe — print-frame marketplace / resale skin.
 * Cream paper, Fraunces + Space Grotesk, burgundy accent. Tokens only.
 */
export const editorialLuxeFamily: DesignFamilyDefinition = {
  family: {
    id: 'editorial-luxe',
    label: 'Editorial Luxe',
    personality: 'measured print luxury',
    archetypeHints: ['marketplace', 'resale'],
  },
  baseTokens: {
    colors: {
      paper: '#f7f2e8',
      ink: '#211912',
      muted: '#9b8c78',
      line: 'rgba(33,25,18,.14)',
      accent: '#7c2d2d',
      accentForeground: '#f7f2e8',
      card: '#fffaf0',
    },
    radii: {
      none: '0px',
      sm: '0px',
      md: '0px',
      lg: '0px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4rem',
      gap: '1.25rem',
      cardPad: '1.25rem',
    },
    shadows: {
      none: 'none',
      soft: '0 4px 16px rgba(33,25,18,.06)',
      deep: '0 20px 48px rgba(33,25,18,.1)',
    },
  },
  typography: {
    display: "'Fraunces', Georgia, 'Times New Roman', serif",
    body: "'Space Grotesk', 'Helvetica Neue', Arial, sans-serif",
    mono: "'JetBrains Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.5rem, 5vw, 4.25rem)',
    },
  },
  layout: {
    maxMeasureCh: 62,
    grid: '4px',
    sections: ['masthead', 'inventory', 'provenance', 'ops'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'hairline',
    cornerLanguage: 'sharp',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 180, short: 320, medium: 500 },
    easing: 'cubic-bezier(0.19, 1, 0.22, 1)',
  },
  componentVariants: {
    button: 'sharp-hairline',
    input: 'sharp-hairline',
    select: 'sharp-hairline',
    table: 'ops-dense',
    card: 'print-frame',
    nav: 'editorial-mast',
    appShell: 'print-shell',
    sidebarNav: 'column-rail',
    pageHeader: 'masthead',
    commandBar: 'editorial-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'print-frame-thumb',
    statusBadge: 'editorial-chip',
    monetaryMetric: 'serif-metric',
    evidencePanel: 'print-evidence',
    detailDrawer: 'column-drawer',
    formSection: 'measured-section',
    emptyState: 'editorial-empty',
    tabs: 'underline-sharp',
    alert: 'inline-rule',
  },
  rules: [
    'tables over cards for inventory',
    'print-frame cards only — no soft elevation theater',
    'one burgundy accent',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
