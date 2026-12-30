// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * clinic-linen — token foundation for the chartroom Showcase Family.
 *
 * Clean linen rather than clinical white: a soft neutral ground that does not glare under a ceiling light, a measured teal for readings, and calm rhythm — a chart that looks like a dashboard is a chart nobody trusts.
 */
export const clinicLinenFamily: DesignFamilyDefinition = {
  family: {
    id: 'clinic-linen',
    label: "Clinic Linen",
    personality: "calm clinical record",
    archetypeHints: ['clinical', 'chart', 'care'],
  },
  baseTokens: {
    colors: {
      paper: '#F4F6F5',
      ink: '#132022',
      muted: '#5C6D70',
      line: 'rgba(19,32,34,.14)',
      accent: '#12708A',
      accentForeground: '#FFFFFF',
      card: '#FFFFFF',
    },
    radii: { none: '0px', sm: '4px', md: '8px', lg: '14px' },
    spacing: {
      grid: '8px',
      density: 'comfortable',
      sectionPy: '3rem',
      gap: '1.05rem',
      cardPad: '1.25rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 2px rgba(19,32,34,.07)',
      deep: '0 8px 24px rgba(19,32,34,.1)',
    },
  },
  typography: {
    display: "'Literata', Georgia, serif",
    body: "'Mulish', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.375rem',
      display: 'clamp(1.875rem, 3.5vw, 2.875rem)',
    },
  },
  layout: {
    maxMeasureCh: 68,
    grid: '8px',
    sections: ['subject', 'vitals', 'chart', 'orders'],
    asymmetry: 'left-weighted',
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
    durationMs: { micro: 100, short: 160, medium: 250 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    appShell: 'chart-shell',
    sidebarNav: 'chart-nav',
    pageHeader: 'subject-header',
    commandBar: 'order-bar',
    dataTable: 'chart-rows',
    itemThumbnail: 'scan-thumb',
    statusBadge: 'reading-marker',
    monetaryMetric: 'plain-money',
    evidencePanel: 'result-panel',
    detailDrawer: 'order-drawer',
    formSection: 'calm-section',
    emptyState: 'chart-empty',
    button: 'soft-rect',
    input: 'soft-field',
    select: 'soft-field',
    tabs: 'soft-underline',
    alert: 'clinical-banner',
    table: 'chart-rows',
    card: 'linen-card',
    nav: 'chart-nav',
  },
  rules: [
    'vitals stay pinned; they change the reading of everything else',
    'no glare — a soft neutral ground under a ceiling light',
    'one teal for readings; never colour alone for a state',
    'calm rhythm and honest empty states; no invented figures',
  ],
};
