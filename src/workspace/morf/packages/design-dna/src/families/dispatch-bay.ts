// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * dispatch-bay — token foundation for the Command Showcase Family.
 *
 * It was referenced as `tokenFoundationId: 'dispatch-bay'` by the Command family
 * but never existed in the registry, so `getFamily` returned undefined,
 * `resolveLookTheme` returned null, and every Command app shipped with NO theme
 * at all — falling through to the scaffold default. Same story for
 * `dark-cinematic` / Immersive. Two of six families were untokened by accident.
 *
 * A dispatch bay is read in daylight from across a room: a cool concrete ground,
 * near-black ink, a high-visibility safety accent, hard corners, compact rhythm.
 * Deliberately LIGHT — mission control is not a synonym for a dark theme.
 */
export const dispatchBayFamily: DesignFamilyDefinition = {
  family: {
    id: 'dispatch-bay',
    label: 'Dispatch Bay',
    personality: 'high-visibility operational',
    archetypeHints: ['ops-dashboard', 'field-service', 'logistics'],
  },
  baseTokens: {
    colors: {
      paper: '#EEF0F2',
      ink: '#14181C',
      muted: '#5C6670',
      line: 'rgba(20,24,28,.18)',
      accent: '#0B5FD0',
      accentForeground: '#FFFFFF',
      card: '#FFFFFF',
    },
    radii: {
      none: '0px',
      sm: '2px',
      md: '3px',
      lg: '4px',
    },
    spacing: {
      grid: '4px',
      density: 'compact',
      sectionPy: '2.5rem',
      gap: '0.75rem',
      cardPad: '0.85rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 0 rgba(20,24,28,.16)',
      deep: '0 2px 0 rgba(20,24,28,.22)',
    },
  },
  typography: {
    display: "'Barlow Condensed', 'Oswald', 'Helvetica Neue', Arial, sans-serif",
    body: "'Barlow', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.6875rem',
      sm: '0.8125rem',
      base: '0.9375rem',
      lg: '1.0625rem',
      xl: '1.3125rem',
      display: 'clamp(1.75rem, 3vw, 2.75rem)',
    },
  },
  layout: {
    maxMeasureCh: 76,
    grid: '4px',
    sections: ['status', 'queue', 'board', 'activity'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'hairline',
    cornerLanguage: 'sharp',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 90, short: 140, medium: 220 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    button: 'hard-rect',
    input: 'hard-rect',
    select: 'hard-rect',
    table: 'ops-dense',
    card: 'bay-panel',
    nav: 'status-rail',
    appShell: 'dispatch-shell',
    sidebarNav: 'status-rail',
    pageHeader: 'status-header',
    commandBar: 'action-bar',
    dataTable: 'ops-dense',
    itemThumbnail: 'hard-thumb',
    statusBadge: 'signal-lamp',
    monetaryMetric: 'ops-metric',
    evidencePanel: 'hard-evidence',
    detailDrawer: 'hard-drawer',
    formSection: 'tight-section',
    emptyState: 'bay-empty',
    tabs: 'hard-underline',
    alert: 'safety-banner',
  },
  rules: [
    'light ground; legibility at distance beats atmosphere',
    'one high-visibility accent reserved for state, never decoration',
    'hard corners and flat surfaces — no elevation theatre',
    'condensed display, compact rhythm; honor prefers-reduced-motion',
  ],
};
