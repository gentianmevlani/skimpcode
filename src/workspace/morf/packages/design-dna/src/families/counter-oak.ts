// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * counter-oak — token foundation for the checkout Showcase Family.
 *
 * A shop counter in afternoon light. One task at a time, a total you can always see, and nothing on the surface that is not part of the order. Warm oak ground, deep teal for the only action that matters.
 */
export const counterOakFamily: DesignFamilyDefinition = {
  family: {
    id: 'counter-oak',
    label: "Counter Oak",
    personality: "warm transactional counter",
    archetypeHints: ['checkout', 'order-capture', 'point-of-sale'],
  },
  baseTokens: {
    colors: {
      paper: '#FAF4EA',
      ink: '#241C12',
      muted: '#6B5A46',
      line: 'rgba(36,28,18,.16)',
      accent: '#0E6B63',
      accentForeground: '#FFFFFF',
      card: '#FFFFFF',
    },
    radii: { none: '0px', sm: '6px', md: '10px', lg: '18px' },
    spacing: {
      grid: '8px',
      density: 'comfortable',
      sectionPy: '3.25rem',
      gap: '1.1rem',
      cardPad: '1.35rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 2px rgba(36,28,18,.08)',
      deep: '0 10px 28px rgba(36,28,18,.14)',
    },
  },
  typography: {
    display: "'Fraunces', Georgia, serif",
    body: "'Karla', 'Helvetica Neue', Arial, sans-serif",
    mono: "'DM Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.4375rem',
      display: 'clamp(2rem, 4vw, 3.25rem)',
    },
  },
  layout: {
    maxMeasureCh: 64,
    grid: '8px',
    sections: ['offer', 'order', 'totals', 'confirm'],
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
    durationMs: { micro: 110, short: 180, medium: 280 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  },
  componentVariants: {
    appShell: 'counter-shell',
    sidebarNav: 'step-rail',
    pageHeader: 'order-header',
    commandBar: 'totals-bar',
    dataTable: 'line-items',
    itemThumbnail: 'product-thumb',
    statusBadge: 'stage-pill',
    monetaryMetric: 'total-readout',
    evidencePanel: 'receipt-panel',
    detailDrawer: 'order-drawer',
    formSection: 'calm-section',
    emptyState: 'counter-empty',
    button: 'soft-pill',
    input: 'soft-field',
    select: 'soft-field',
    tabs: 'soft-underline',
    alert: 'warm-banner',
    table: 'line-items',
    card: 'counter-card',
    nav: 'step-rail',
  },
  rules: [
    'the total is on screen at every step; a checkout that hides it is not one',
    'one forward action per step — leaving the flow is the failure mode',
    'warm ground, single cool accent reserved for the commitment',
    'generous rhythm; honor prefers-reduced-motion',
  ],
};
