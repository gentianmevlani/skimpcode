// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * atlas-ops — cooler operational family for contrast in the fixture gallery.
 * Proven direction: cartography / atlas cool dark — distilled, not full CSS dump.
 */
export const atlasOpsFamily: DesignFamilyDefinition = {
  family: {
    id: 'atlas-ops',
    label: 'Atlas Ops',
    personality: 'cartographic precision',
    archetypeHints: ['ops-dashboard', 'logistics'],
  },
  baseTokens: {
    colors: {
      paper: '#0b1220',
      ink: '#e8eef7',
      muted: '#8b9bb4',
      line: 'rgba(232,238,247,.14)',
      accent: '#5b8def',
      accentForeground: '#0b1220',
      card: 'rgba(14,22,38,.88)',
    },
    radii: {
      none: '0px',
      sm: '2px',
      md: '4px',
      lg: '6px',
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
      soft: '0 8px 24px rgba(0,0,0,.35)',
      deep: '0 24px 64px rgba(0,0,0,.5)',
    },
  },
  typography: {
    display: "'IBM Plex Sans', 'Helvetica Neue', Arial, sans-serif",
    body: "'IBM Plex Sans', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2rem, 4vw, 3.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 70,
    grid: '4px',
    sections: ['map', 'queue', 'exceptions', 'proof'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'soft',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'still',
    honorReducedMotion: true,
    durationMs: { micro: 120, short: 200, medium: 320 },
    easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  },
  componentVariants: {
    button: 'soft-rect',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'elevated-panel',
    nav: 'side-rail',
    appShell: 'atlas-shell',
    sidebarNav: 'side-rail',
    pageHeader: 'atlas-header',
    commandBar: 'atlas-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'map-thumb',
    statusBadge: 'ops-chip',
    monetaryMetric: 'tabular-mono',
    evidencePanel: 'elevated-panel',
    detailDrawer: 'side-drawer',
    formSection: 'tight-section',
    emptyState: 'atlas-empty',
    tabs: 'soft-underline',
    alert: 'inline-banner',
  },
  rules: [
    'map and queue share one composition',
    'exceptions surface as primary ops signal',
    'no decorative gradients as the main idea',
  ],
};
