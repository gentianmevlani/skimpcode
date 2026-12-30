// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * post-room — token foundation for the correspondence Showcase Family.
 *
 * A post room: cool paper, blue-black ink, and a stamp red kept for the one thing still unanswered. Threads are read, not scanned, so the measure is a letter and the rhythm is calm.
 */
export const postRoomFamily: DesignFamilyDefinition = {
  family: {
    id: 'post-room',
    label: "Post Room",
    personality: "quiet epistolary desk",
    archetypeHints: ['correspondence', 'shared-inbox', 'threads'],
  },
  baseTokens: {
    colors: {
      paper: '#F6F5F1',
      ink: '#16202B',
      muted: '#5A6775',
      line: 'rgba(22,32,43,.15)',
      accent: '#A8202F',
      accentForeground: '#FFFFFF',
      card: '#FFFFFF',
    },
    radii: { none: '0px', sm: '3px', md: '6px', lg: '10px' },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '2.75rem',
      gap: '0.95rem',
      cardPad: '1.1rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 2px rgba(22,32,43,.07)',
      deep: '0 8px 22px rgba(22,32,43,.12)',
    },
  },
  typography: {
    display: "'Newsreader', Georgia, serif",
    body: "'Public Sans', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.375rem',
      display: 'clamp(1.75rem, 3vw, 2.75rem)',
    },
  },
  layout: {
    maxMeasureCh: 68,
    grid: '4px',
    sections: ['unanswered', 'thread', 'participants', 'compose'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'hairline',
    cornerLanguage: 'soft',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 90, short: 150, medium: 240 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    appShell: 'postroom-shell',
    sidebarNav: 'thread-list',
    pageHeader: 'thread-header',
    commandBar: 'compose-dock',
    dataTable: 'thread-rows',
    itemThumbnail: 'avatar-thumb',
    statusBadge: 'unread-mark',
    monetaryMetric: 'plain-money',
    evidencePanel: 'attachment-panel',
    detailDrawer: 'participant-drawer',
    formSection: 'letter-section',
    emptyState: 'postroom-empty',
    button: 'quiet-rect',
    input: 'ruled-field',
    select: 'ruled-field',
    tabs: 'quiet-underline',
    alert: 'margin-banner',
    table: 'thread-rows',
    card: 'letter-card',
    nav: 'thread-list',
  },
  rules: [
    'unanswered leads; everything else is history',
    'a letter measure, never a data-grid measure',
    'stamp red is reserved for state, never for emphasis',
    'the compose surface never scrolls away',
  ],
};
