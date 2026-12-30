// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * meridian-enterprise — blue/white enterprise family for AiVante and regulated B2B2C planning surfaces.
 */
export const meridianEnterpriseFamily: DesignFamilyDefinition = {
  family: {
    id: 'meridian-enterprise',
    label: 'Meridian Enterprise',
    personality: 'regulated clarity',
    archetypeHints: ['planning-workstation', 'compliance-console'],
  },
  baseTokens: {
    colors: {
      paper: '#ffffff',
      ink: '#0d1b2a',
      muted: '#5a6b80',
      line: 'rgba(13,27,42,.10)',
      accent: '#1c5cd6',
      accentForeground: '#ffffff',
      card: '#f6f8fc',
    },
    radii: {
      none: '0px',
      sm: '2px',
      md: '4px',
      lg: '6px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '3.5rem',
      gap: '1.25rem',
      cardPad: '1.25rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 3px rgba(13,27,42,.08)',
      deep: '0 8px 24px rgba(13,27,42,.12)',
    },
  },
  typography: {
    display: "'IBM Plex Sans', 'Helvetica Neue', Arial, sans-serif",
    body: "'IBM Plex Sans', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2rem, 3.5vw, 3rem)',
    },
  },
  layout: {
    maxMeasureCh: 72,
    grid: '4px',
    sections: ['planning', 'illustrations', 'invitations', 'compliance'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'soft',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'still',
    honorReducedMotion: true,
    durationMs: { micro: 120, short: 200, medium: 320 },
    easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
  },
  componentVariants: {
    button: 'soft-rect',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'elevated-panel',
    nav: 'side-rail',
    appShell: 'atlas-shell',
    sidebarNav: 'side-rail',
    pageHeader: 'atlas-header',
    commandBar: 'atlas-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'map-thumb',
    statusBadge: 'ops-chip',
    monetaryMetric: 'tabular-mono',
    evidencePanel: 'elevated-panel',
    detailDrawer: 'side-drawer',
    formSection: 'tight-section',
    emptyState: 'atlas-empty',
    tabs: 'soft-underline',
    alert: 'inline-banner',
  },
  rules: [
    'white paper with blue accent — no decorative gradients',
    'tabular mono for monetary columns',
    'compliance signals stay high-contrast',
  ],
};
