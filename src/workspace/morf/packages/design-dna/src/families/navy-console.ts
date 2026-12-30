// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * navy-console — token foundation for the Command Showcase Family.
 *
 * Ported from the owner's `customer-ops` showcase family (landing, sign-in,
 * dashboard): a support console read for a whole shift — a deep navy ground,
 * slate-blue panels a step lighter on hairlines, cool off-white ink, one sky
 * accent for the thing that needs a hand on it, mid radii and a rounded
 * humanist body face. Command used to wear `dispatch-bay` (a light concrete
 * ground with a safety-blue accent and hard corners); that foundation stays in
 * the registry as an alternative Command look.
 *
 * Contrast, measured on the authored values: ink on paper 14.5:1, muted on
 * paper 7.0:1 and on a card 6.6:1, the accent as a control on paper 8.3:1, and
 * the dark accent label on the accent 7.0:1. The signature re-checks every one
 * of these after its per-build hue draw.
 */
export const navyConsoleFamily: DesignFamilyDefinition = {
  family: {
    id: 'navy-console',
    label: 'Navy Console',
    personality: 'calm dense support console',
    archetypeHints: ['ops-dashboard', 'support-desk', 'field-service', 'logistics'],
  },
  baseTokens: {
    colors: {
      paper: '#0f172a',
      ink: '#e2e8f0',
      muted: '#94a3b8',
      line: 'rgba(226,232,240,.14)',
      accent: '#38bdf8',
      accentForeground: '#062a3c',
      card: '#141c33',
    },
    radii: {
      none: '0px',
      sm: '6px',
      md: '8px',
      lg: '12px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '3.5rem',
      gap: '1rem',
      cardPad: '1.4rem',
    },
    shadows: {
      none: 'none',
      soft: '0 12px 30px -24px rgba(2,6,23,.9)',
      deep: '0 20px 44px -30px rgba(2,6,23,.95)',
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
      lg: '1.12rem',
      xl: '1.5rem',
      display: 'clamp(2.4rem, 6vw, 4.2rem)',
    },
  },
  layout: {
    maxMeasureCh: 68,
    grid: '4px',
    sections: ['hero', 'metrics', 'console', 'queue', 'floor', 'pricing', 'entry'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'round',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 140, short: 260, medium: 350 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  },
  componentVariants: {
    button: 'soft-rect',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'console-panel',
    nav: 'island-bar',
    appShell: 'dispatch-shell',
    sidebarNav: 'status-rail',
    pageHeader: 'status-header',
    commandBar: 'action-bar',
    dataTable: 'ops-dense',
    itemThumbnail: 'round-thumb',
    statusBadge: 'outline-pill',
    monetaryMetric: 'ops-metric',
    evidencePanel: 'soft-panel',
    detailDrawer: 'soft-drawer',
    formSection: 'tight-section',
    emptyState: 'bay-empty',
    tabs: 'soft-underline',
    alert: 'soft-banner',
  },
  rules: [
    'deep navy ground; panels a step lighter, divided by hairlines',
    'one sky accent for the action and the current state — never decoration',
    'dense tables with tabular numbers; outline pills for status',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
