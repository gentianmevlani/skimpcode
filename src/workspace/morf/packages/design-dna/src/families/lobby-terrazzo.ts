// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * lobby-terrazzo — token foundation for the frontdesk Showcase Family.
 *
 * A terrazzo lobby floor: warm speckled grey, confident ink, a rose that says someone is waiting. Rounded and open, because the person on the other side of the desk can see the screen.
 */
export const lobbyTerrazzoFamily: DesignFamilyDefinition = {
  family: {
    id: 'lobby-terrazzo',
    label: "Lobby Terrazzo",
    personality: "welcoming service desk",
    archetypeHints: ['front-desk', 'service', 'reception'],
  },
  baseTokens: {
    colors: {
      paper: '#F2F0EC',
      ink: '#1E1B1A',
      muted: '#6B645F',
      line: 'rgba(30,27,26,.16)',
      accent: '#B23A55',
      accentForeground: '#FFFFFF',
      card: '#FFFFFF',
    },
    radii: { none: '0px', sm: '6px', md: '12px', lg: '20px' },
    spacing: {
      grid: '8px',
      density: 'comfortable',
      sectionPy: '2.75rem',
      gap: '1rem',
      cardPad: '1.2rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 2px rgba(30,27,26,.08)',
      deep: '0 10px 26px rgba(30,27,26,.12)',
    },
  },
  typography: {
    display: "'Bricolage Grotesque', 'Helvetica Neue', Arial, sans-serif",
    body: "'Figtree', 'Helvetica Neue', Arial, sans-serif",
    mono: "'DM Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.4375rem',
      display: 'clamp(1.875rem, 3.5vw, 3rem)',
    },
  },
  layout: {
    maxMeasureCh: 70,
    grid: '8px',
    sections: ['waiting', 'ticket', 'customer', 'actions'],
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
    durationMs: { micro: 100, short: 160, medium: 260 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  },
  componentVariants: {
    appShell: 'frontdesk-shell',
    sidebarNav: 'queue-rail',
    pageHeader: 'queue-header',
    commandBar: 'action-bar',
    dataTable: 'queue-rows',
    itemThumbnail: 'avatar-thumb',
    statusBadge: 'wait-marker',
    monetaryMetric: 'plain-money',
    evidencePanel: 'history-panel',
    detailDrawer: 'customer-drawer',
    formSection: 'calm-section',
    emptyState: 'lobby-empty',
    button: 'soft-pill',
    input: 'soft-field',
    select: 'soft-field',
    tabs: 'soft-underline',
    alert: 'warm-banner',
    table: 'queue-rows',
    card: 'lobby-card',
    nav: 'queue-rail',
  },
  rules: [
    'the queue is never behind a drawer — someone is waiting',
    'readable over a shoulder; the customer can see this screen',
    'rose marks waiting time, never decoration',
    'rounded and open; a service desk is not a console',
  ],
};
