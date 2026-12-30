// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * punch-card — token foundation for the timesheet Showcase Family.
 *
 * A manila time card: warm stock, dense rules, tabular numerals everywhere, and an ink red kept for the exception that needs a human. Nothing rounded, nothing soft — a week is a grid.
 */
export const punchCardFamily: DesignFamilyDefinition = {
  family: {
    id: 'punch-card',
    label: "Punch Card",
    personality: "manila labour record",
    archetypeHints: ['timesheet', 'labour', 'payroll'],
  },
  baseTokens: {
    colors: {
      paper: '#EDE4CF',
      ink: '#17150F',
      muted: '#6A6252',
      line: 'rgba(23,21,15,.22)',
      accent: '#6E2A1E',
      accentForeground: '#FFFFFF',
      card: '#F7F1E2',
    },
    radii: { none: '0px', sm: '0px', md: '2px', lg: '2px' },
    spacing: {
      grid: '4px',
      density: 'compact',
      sectionPy: '2.25rem',
      gap: '0.65rem',
      cardPad: '0.8rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 0 rgba(23,21,15,.18)',
      deep: '0 2px 0 rgba(23,21,15,.24)',
    },
  },
  typography: {
    display: "'Archivo Narrow', 'Oswald', 'Helvetica Neue', Arial, sans-serif",
    body: "'Archivo', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.6875rem',
      sm: '0.8125rem',
      base: '0.9375rem',
      lg: '1.0625rem',
      xl: '1.25rem',
      display: 'clamp(1.625rem, 3vw, 2.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 82,
    grid: '4px',
    sections: ['period', 'roster', 'entries', 'totals'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'strong',
    cornerLanguage: 'sharp',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'still',
    honorReducedMotion: true,
    durationMs: { micro: 70, short: 130, medium: 200 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    appShell: 'timecard-shell',
    sidebarNav: 'roster-list',
    pageHeader: 'period-header',
    commandBar: 'totals-bar',
    dataTable: 'ops-dense',
    itemThumbnail: 'hard-thumb',
    statusBadge: 'exception-mark',
    monetaryMetric: 'ops-metric',
    evidencePanel: 'note-panel',
    detailDrawer: 'entry-drawer',
    formSection: 'tight-section',
    emptyState: 'timecard-empty',
    button: 'hard-rect',
    input: 'hard-rect',
    select: 'hard-rect',
    tabs: 'hard-underline',
    alert: 'notice-banner',
    table: 'ops-dense',
    card: 'card-stock',
    nav: 'roster-list',
  },
  rules: [
    'every figure is tabular; a period that does not align is unreadable',
    'exceptions are the only coloured thing on the page',
    'manila stock, hard rules, no rounded corners',
    'still by default — a grid does not need motion',
  ],
};
