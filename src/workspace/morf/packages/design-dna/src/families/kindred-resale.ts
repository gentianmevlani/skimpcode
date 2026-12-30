// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * kindred-resale — warm coral marketplace / resale OS skin.
 * Soft paper, Bricolage + Hanken, coral accent. Tokens only.
 */
export const kindredResaleFamily: DesignFamilyDefinition = {
  family: {
    id: 'kindred-resale',
    label: 'Kindred Resale',
    personality: 'friendly operational warmth',
    archetypeHints: ['marketplace', 'resale'],
  },
  baseTokens: {
    colors: {
      paper: '#FBF6EF',
      ink: '#231A14',
      muted: '#8B7E6F',
      line: 'rgba(35,26,20,.12)',
      accent: '#FF5A3C',
      accentForeground: '#FFFDF9',
      card: '#FFFDF9',
    },
    radii: {
      none: '0px',
      sm: '8px',
      md: '12px',
      lg: '16px',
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
      soft: '0 8px 24px rgba(35,26,20,.08)',
      deep: '0 24px 56px rgba(35,26,20,.12)',
    },
  },
  typography: {
    display: "'Bricolage Grotesque', 'Helvetica Neue', Arial, sans-serif",
    body: "'Hanken Grotesk', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Mono', 'SFMono-Regular', Consolas, monospace",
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
    maxMeasureCh: 66,
    grid: '4px',
    sections: ['hero', 'inventory', 'community', 'ops'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'soft',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 160, short: 280, medium: 400 },
    easing: 'cubic-bezier(0.19, 1, 0.22, 1)',
  },
  componentVariants: {
    button: 'soft-pill',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'soft-panel',
    nav: 'soft-top',
    appShell: 'kindred-shell',
    sidebarNav: 'soft-rail',
    pageHeader: 'kindred-header',
    commandBar: 'soft-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'soft-thumb',
    statusBadge: 'coral-chip',
    monetaryMetric: 'coral-metric',
    evidencePanel: 'soft-evidence',
    detailDrawer: 'soft-drawer',
    formSection: 'measured-section',
    emptyState: 'kindred-empty',
    tabs: 'soft-underline',
    alert: 'coral-banner',
  },
  rules: [
    'tables over cards for inventory',
    'one coral accent — no purple gradients',
    'soft corners; keep ops density in tables',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
