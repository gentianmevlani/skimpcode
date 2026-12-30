// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * warm-minimal — soft marketplace / resale OS skin.
 * Warm paper, DM Sans, single gold accent. Tokens only — no CSS dump.
 */
export const warmMinimalFamily: DesignFamilyDefinition = {
  family: {
    id: 'warm-minimal',
    label: 'Warm Minimal',
    personality: 'calm operational warmth',
    archetypeHints: ['marketplace', 'resale', 'ops-dashboard'],
  },
  baseTokens: {
    colors: {
      paper: '#fbfbfa',
      ink: '#12120f',
      muted: '#989182',
      line: 'rgba(18,18,15,.08)',
      accent: '#a37b2c',
      accentForeground: '#fbfbfa',
      card: 'rgba(255,255,255,.68)',
    },
    radii: {
      none: '0px',
      sm: '16px',
      md: '24px',
      lg: '32px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4.5rem',
      gap: '1.5rem',
      cardPad: '1.5rem',
    },
    shadows: {
      none: 'none',
      soft: '0 8px 28px rgba(18,18,15,.06)',
      deep: '0 24px 64px rgba(18,18,15,.1)',
    },
  },
  typography: {
    display: "'DM Sans', system-ui, sans-serif",
    body: "'DM Sans', system-ui, sans-serif",
    mono: "ui-monospace, 'SFMono-Regular', Menlo, Consolas, monospace",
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
    sections: ['hero', 'inventory', 'escrow', 'ops'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'round',
    contentRhythm: 'open',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 150, short: 280, medium: 420 },
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  componentVariants: {
    button: 'soft-pill',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'round-card',
    nav: 'soft-top',
    appShell: 'open-shell',
    sidebarNav: 'soft-rail',
    pageHeader: 'open-header',
    commandBar: 'soft-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'round-thumb',
    statusBadge: 'soft-chip',
    monetaryMetric: 'gold-metric',
    evidencePanel: 'soft-panel',
    detailDrawer: 'soft-drawer',
    formSection: 'open-section',
    emptyState: 'open-empty',
    tabs: 'soft-underline',
    alert: 'soft-banner',
  },
  rules: [
    'tables over cards for inventory',
    'one gold accent — no purple gradients',
    'open rhythm; avoid dense chrome',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
