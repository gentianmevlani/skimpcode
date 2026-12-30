// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * ledger-and-co — soft-radius ledger noir.
 * Emerald cash signal on near-black plates — monthly close, not trading floor.
 */
export const ledgerAndCoFamily: DesignFamilyDefinition = {
  family: {
    id: 'ledger-and-co',
    label: 'Ledger & Co',
    personality: 'ledger-noir fintech calm',
    archetypeHints: ['marketplace', 'resale', 'ops-dashboard'],
  },
  baseTokens: {
    colors: {
      paper: '#030504',
      ink: '#f4f8f5',
      muted: 'rgba(244,248,245,.64)',
      line: 'rgba(255,255,255,.09)',
      accent: '#2fe3a6',
      accentForeground: '#04140d',
      card: 'rgba(255,255,255,.055)',
    },
    radii: {
      none: '0px',
      sm: '12px',
      md: '24px',
      lg: '32px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4.5rem',
      gap: '1.25rem',
      cardPad: '1.5rem',
    },
    shadows: {
      none: 'none',
      soft: 'inset 0 1px 0 rgba(255,255,255,.05)',
      deep: '0 24px 64px rgba(0,0,0,.55)',
    },
  },
  typography: {
    display: "'Space Grotesk', Arial, sans-serif",
    body: "'DM Sans', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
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
    maxMeasureCh: 66,
    grid: '4px',
    sections: ['ledger', 'inventory', 'margin', 'proof'],
    asymmetry: 'right-weighted',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'round',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 160, short: 280, medium: 420 },
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
  componentVariants: {
    button: 'soft-pill',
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
    alert: 'soft-banner',
  },
  rules: [
    'tables over cards for inventory',
    'emerald accent for cash-positive signals only',
    'soft plates on dark — not hard mono-noir bezels',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
