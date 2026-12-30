// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * atlas-cartography — aged parchment route-board.
 * Hard square panels + Instrument Serif + rust accent. Not a soft brochure.
 */
export const atlasCartographyFamily: DesignFamilyDefinition = {
  family: {
    id: 'atlas-cartography',
    label: 'Atlas Cartography',
    personality: 'aged-parchment operational map',
    archetypeHints: ['marketplace', 'resale', 'ops-dashboard'],
  },
  baseTokens: {
    colors: {
      paper: '#f1e6cf',
      ink: '#1e221a',
      muted: '#6d6657',
      line: 'rgba(30,34,26,.16)',
      accent: '#a54c2b',
      accentForeground: '#fff8e9',
      card: '#fff8e9',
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
      gap: '1.125rem',
      cardPad: '1.25rem',
    },
    shadows: {
      none: 'none',
      soft: '0 12px 32px rgba(43,38,25,.18)',
      deep: '0 35px 90px -62px rgba(43,38,25,.55)',
    },
  },
  typography: {
    display: "'Instrument Serif', Georgia, 'Times New Roman', serif",
    body: "'DM Sans', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.25rem, 4.5vw, 3.75rem)',
    },
  },
  layout: {
    maxMeasureCh: 68,
    grid: '4px',
    sections: ['map', 'inventory', 'route', 'proof'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'raised',
    borderLanguage: 'strong',
    cornerLanguage: 'sharp',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 160, short: 280, medium: 420 },
    easing: 'cubic-bezier(0.18, 1, 0.22, 1)',
  },
  componentVariants: {
    button: 'sharp-hairline',
    input: 'sharp-hairline',
    select: 'sharp-hairline',
    table: 'ops-dense',
    card: 'print-frame',
    nav: 'flat-top',
    appShell: 'ops-shell',
    sidebarNav: 'rail-sharp',
    pageHeader: 'ops-header',
    commandBar: 'ops-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'square-frame',
    statusBadge: 'lifecycle-chip',
    monetaryMetric: 'tabular-mono',
    evidencePanel: 'panel-bezel',
    detailDrawer: 'slide-panel',
    formSection: 'sharp-stack',
    emptyState: 'ops-empty',
    tabs: 'underline-sharp',
    alert: 'inline-banner',
  },
  rules: [
    'tables over cards for inventory',
    'hard parchment panels — no soft SaaS chrome',
    'rust accent only — no purple',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
