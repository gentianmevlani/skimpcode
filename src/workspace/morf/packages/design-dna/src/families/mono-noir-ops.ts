// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * mono-noir-ops — operational Mono Noir for resale / marketplace OS.
 * Tokens distilled from proven mono-noir skin (not the full CSS dump).
 * Hard edges, cream ink on near-black, single gold accent.
 * Kept for backward compat; canonical id is mono-noir.
 */
export const monoNoirOpsFamily: DesignFamilyDefinition = {
  family: {
    id: 'mono-noir-ops',
    label: 'Mono Noir Ops',
    personality: 'operational clarity',
    archetypeHints: ['marketplace', 'ops-dashboard', 'resale'],
  },
  baseTokens: {
    colors: {
      paper: '#050505',
      ink: '#f7f5ef',
      muted: '#9d988f',
      line: 'rgba(247,245,239,.15)',
      accent: '#c7b27a',
      accentForeground: '#050505',
      card: 'rgba(8,8,8,.78)',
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
      soft: '0 8px 24px rgba(0,0,0,.28)',
      deep: '0 32px 90px rgba(0,0,0,.42)',
    },
  },
  typography: {
    display: "'Fraunces', Georgia, 'Times New Roman', serif",
    body: "'Archivo', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.5rem, 5vw, 4.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 65,
    grid: '4px',
    sections: ['hero', 'inventory', 'escrow', 'ops'],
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
    durationMs: { micro: 150, short: 250, medium: 400 },
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
  componentVariants: {
    button: 'sharp-hairline',
    input: 'sharp-hairline',
    select: 'sharp-hairline',
    table: 'ops-dense',
    card: 'panel-bezel',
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
    'status chips only for lifecycle',
    'one gold accent — no purple gradients',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
