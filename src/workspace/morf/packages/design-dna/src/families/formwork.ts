// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * formwork — drafting-paper poured frames.
 * Soft mats + electric blue + Archivo 900 normal-case (not swiss all-caps brutal).
 */
export const formworkFamily: DesignFamilyDefinition = {
  family: {
    id: 'formwork',
    label: 'Formwork',
    personality: 'drafting-paper studio ops',
    archetypeHints: ['marketplace', 'resale', 'ops-dashboard'],
  },
  baseTokens: {
    colors: {
      paper: '#f3efe2',
      ink: '#15140e',
      muted: '#7a7361',
      line: '#15140e',
      accent: '#2546ff',
      accentForeground: '#ffffff',
      card: '#eae3cf',
    },
    radii: {
      none: '0px',
      sm: '10px',
      md: '1.25rem',
      lg: '2rem',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4rem',
      gap: '1.125rem',
      cardPad: '1.5rem',
    },
    shadows: {
      none: 'none',
      soft: '0 26px 54px -28px rgba(21,20,14,.28)',
      deep: '6px 6px 0 #15140e',
    },
  },
  typography: {
    display: "'Archivo', system-ui, sans-serif",
    body: "'Space Grotesk', system-ui, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.25rem, 4.5vw, 3.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 64,
    grid: '4px',
    sections: ['frame', 'inventory', 'pour', 'proof'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'raised',
    borderLanguage: 'strong',
    cornerLanguage: 'soft',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 160, short: 280, medium: 420 },
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
  componentVariants: {
    button: 'soft-rect',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'round-card',
    nav: 'soft-top',
    appShell: 'ops-shell',
    sidebarNav: 'soft-rail',
    pageHeader: 'open-header',
    commandBar: 'soft-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'round-thumb',
    statusBadge: 'soft-chip',
    monetaryMetric: 'tabular-money',
    evidencePanel: 'soft-panel',
    detailDrawer: 'soft-drawer',
    formSection: 'open-section',
    emptyState: 'open-empty',
    tabs: 'soft-underline',
    alert: 'inline-banner',
  },
  rules: [
    'tables over cards for inventory',
    'poured soft mats — not swiss hard offset monoliths',
    'single electric blue accent — no purple',
    'display stays normal-case Archivo weight',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
