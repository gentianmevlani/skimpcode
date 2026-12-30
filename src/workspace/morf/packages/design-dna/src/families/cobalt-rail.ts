// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * cobalt-rail — token foundation for the Signal Showcase Family.
 *
 * Ported from the owner's `job-signal` showcase family (landing, sign-in,
 * dashboard; `job-signal` is already a Resale OS preview-skin id, hence the
 * name): a cool slate-white ground, white cards on slate hairlines, one cobalt
 * accent, round-cornered cards with pill controls and a filter rail beside a
 * grid of listing cards. Signal used to borrow `atlas-cartography` (aged
 * parchment, square corners, a rust accent), so an analytical product wore a
 * route map's material.
 *
 * The accent is the showcase's own `#2563eb`: a white label on it reads 5.2:1,
 * and it reads 5.2:1 as text on the white card, so it needs no adjustment.
 */
export const cobaltRailFamily: DesignFamilyDefinition = {
  family: {
    id: 'cobalt-rail',
    label: 'Cobalt Rail',
    personality: 'clean listing-board clarity',
    archetypeHints: ['saas', 'listing-board', 'analytics'],
  },
  baseTokens: {
    colors: {
      paper: '#f8fafc',
      ink: '#0f172a',
      muted: '#475569',
      line: 'rgba(15,23,42,.14)',
      accent: '#2563eb',
      accentForeground: '#ffffff',
      card: '#ffffff',
    },
    radii: {
      none: '0px',
      sm: '10px',
      md: '12px',
      lg: '20px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '3.5rem',
      gap: '1rem',
      cardPad: '1.5rem',
    },
    shadows: {
      none: 'none',
      soft: '0 18px 40px -28px rgba(15,23,42,.55)',
      deep: '0 40px 80px -56px rgba(15,23,42,.75)',
    },
  },
  typography: {
    display: "'Plus Jakarta Sans', 'Helvetica Neue', Arial, sans-serif",
    body: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    mono: "'JetBrains Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.12rem',
      xl: '1.5rem',
      display: 'clamp(2.4rem, 6vw, 4.2rem)',
    },
  },
  layout: {
    maxMeasureCh: 68,
    grid: '4px',
    sections: ['hero', 'metrics', 'features', 'listings', 'gallery', 'pricing', 'closing'],
    asymmetry: 'left-weighted',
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
    durationMs: { micro: 150, short: 300, medium: 420 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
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
    'white cards on a slate-white ground, divided by slate hairlines',
    'one cobalt accent for the current filter and the primary action — never a gradient fill',
    'pill buttons and chips, round-cornered cards; listings as cards beside a filter rail',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
