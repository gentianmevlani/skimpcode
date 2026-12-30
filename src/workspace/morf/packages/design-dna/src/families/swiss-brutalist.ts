// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * swiss-brutalist — hard-edge marketplace / ops skin.
 * Cream paper, Archivo, hard offset shadows, signal red. Tokens only.
 */
export const swissBrutalistFamily: DesignFamilyDefinition = {
  family: {
    id: 'swiss-brutalist',
    label: 'Swiss Brutalist',
    personality: 'hard clarity',
    archetypeHints: ['marketplace', 'resale', 'ops-dashboard'],
  },
  baseTokens: {
    colors: {
      paper: '#f4f1e8',
      ink: '#11100c',
      muted: '#767064',
      line: '#11100c',
      accent: '#ff351b',
      accentForeground: '#f4f1e8',
      card: '#ebe7da',
    },
    radii: {
      none: '0px',
      sm: '0px',
      md: '0px',
      lg: '0px',
    },
    spacing: {
      grid: '4px',
      density: 'compact',
      sectionPy: '3.5rem',
      gap: '1rem',
      cardPad: '1rem',
    },
    shadows: {
      none: 'none',
      soft: '6px 6px 0 #11100c',
      deep: '18px 18px 0 #11100c',
    },
  },
  typography: {
    display: "'Archivo', 'Helvetica Neue', Arial, sans-serif",
    body: "'Archivo', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.25rem, 4vw, 3.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 60,
    grid: '4px',
    sections: ['mast', 'inventory', 'escrow', 'ops'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'raised',
    borderLanguage: 'strong',
    cornerLanguage: 'sharp',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'still',
    honorReducedMotion: true,
    durationMs: { micro: 120, short: 200, medium: 320 },
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
  componentVariants: {
    button: 'hard-square',
    input: 'hard-square',
    select: 'hard-square',
    table: 'ops-dense',
    card: 'offset-block',
    nav: 'hard-top',
    appShell: 'brutal-shell',
    sidebarNav: 'hard-rail',
    pageHeader: 'hard-header',
    commandBar: 'hard-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'hard-thumb',
    statusBadge: 'hard-chip',
    monetaryMetric: 'mono-metric',
    evidencePanel: 'offset-evidence',
    detailDrawer: 'hard-drawer',
    formSection: 'tight-section',
    emptyState: 'hard-empty',
    tabs: 'hard-tabs',
    alert: 'hard-banner',
  },
  rules: [
    'tables over cards for inventory',
    'hard offset shadows — no soft blur theater',
    'one signal-red accent',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
