// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * folio-paper — token foundation for the Atelier Showcase Family.
 *
 * Ported from the owner's `folio-shop` showcase family (landing, sign-in,
 * dashboard; `folio-shop` is already a Resale OS preview-skin id, hence the
 * name): a warm cream ground, near-black warm ink, white cards on hairlines,
 * one burnt-orange accent, soft radii and pill controls, set in a rounded
 * humanist sans. Atelier used to borrow `terra-verde` (a plant shop's oat paper
 * with a leaf-green accent), so a salon or a studio wore a nursery's material.
 *
 * The accent is the showcase's own `#b45309`: a white label on it reads 5.0:1
 * and it reads 4.7:1 on the cream, so it is kept as drawn.
 */
export const folioPaperFamily: DesignFamilyDefinition = {
  family: {
    id: 'folio-paper',
    label: 'Folio Paper',
    personality: 'warm boutique hospitality',
    archetypeHints: ['boutique', 'service-studio', 'bookings'],
  },
  baseTokens: {
    colors: {
      paper: '#faf7f2',
      ink: '#1c1917',
      muted: '#57534e',
      line: 'rgba(28,25,23,.13)',
      accent: '#b45309',
      accentForeground: '#ffffff',
      card: '#ffffff',
    },
    radii: {
      none: '0px',
      sm: '7px',
      md: '10px',
      lg: '16px',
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
      soft: '0 20px 46px -32px rgba(28,25,23,.6)',
      deep: '0 30px 60px -40px rgba(28,25,23,.7)',
    },
  },
  typography: {
    display: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    body: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Mono', 'SFMono-Regular', Consolas, monospace",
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
    maxMeasureCh: 66,
    grid: '4px',
    sections: ['hero', 'facts', 'features', 'shelf', 'gallery', 'pricing', 'entry'],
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
    durationMs: { micro: 160, short: 300, medium: 450 },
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
    'white cards on a cream ground, divided by hairlines',
    'one burnt-orange accent; the ink panel is the only dark surface',
    'pill controls and soft radii; photographs in rounded frames',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
