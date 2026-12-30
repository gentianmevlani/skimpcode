// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * periwinkle-grid — token foundation for the Precision Showcase Family.
 *
 * Ported from the owner's `task-grid` showcase family (landing, sign-in,
 * dashboard; `task-grid` is already a Resale OS preview-skin id, hence the
 * name): a soft lavender ground with a faint periwinkle wash, white panels on hairlines,
 * one periwinkle accent, generous radii and pill controls, set in a rounded
 * sans. Precision used to borrow `warm-minimal` (a resale skin with a gold
 * accent), so an operational product wore a marketplace's material.
 *
 * The accent is the showcase's periwinkle stepped a shade deeper (`#4f6ef7` →
 * `#3d66ee`) so a white label on it clears 4.5:1 (the original reads 4.3:1),
 * and a few degrees bluer so a build's ±26° hue draw stays out of violet.
 */
export const periwinkleGridFamily: DesignFamilyDefinition = {
  family: {
    id: 'periwinkle-grid',
    label: 'Periwinkle Grid',
    personality: 'friendly operational clarity',
    archetypeHints: ['saas', 'task-board', 'ops-dashboard'],
  },
  baseTokens: {
    colors: {
      paper: '#f4f6fb',
      ink: '#1e2430',
      muted: '#525a70',
      line: 'rgba(30,36,48,.1)',
      accent: '#3d66ee',
      accentForeground: '#ffffff',
      card: '#ffffff',
    },
    radii: {
      none: '0px',
      sm: '10px',
      md: '16px',
      lg: '20px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4rem',
      gap: '1.5rem',
      cardPad: '1.75rem',
    },
    shadows: {
      none: 'none',
      soft: '0 10px 30px -22px rgba(30,36,48,.55)',
      deep: '0 40px 80px -60px rgba(30,36,48,.9)',
    },
  },
  typography: {
    display: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    body: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    mono: "'JetBrains Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.15rem',
      xl: '1.5rem',
      display: 'clamp(2.4rem, 6vw, 4.2rem)',
    },
  },
  layout: {
    maxMeasureCh: 66,
    grid: '4px',
    sections: ['hero', 'facts', 'features', 'gallery', 'pricing', 'entry'],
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
    durationMs: { micro: 150, short: 260, medium: 400 },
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
    'white panels on a lavender ground, divided by hairlines',
    'one periwinkle accent — never a purple gradient',
    'pill controls and generous radii; no hard corners',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
