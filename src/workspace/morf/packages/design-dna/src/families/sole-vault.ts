// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * sole-vault — underground streetwear / sneaker vault.
 *
 * Palette, type, and corner language ported verbatim from the locked
 * "Voltage Underground" system (vibeflo `landing/dna/skins/sole-vault.ts`):
 * an ultra-black void stage under near-white ink, ONE signature acid-green
 * volt accent, cobalt as the only secondary, and sage as the muted voice.
 *
 * Zero radii everywhere is the load-bearing decision, not a preference —
 * hypebeast retail reads as hard-edged, and softening the corners turns this
 * into a generic dark theme. `cornerLanguage: 'sharp'` is what keeps it.
 */
export const soleVaultFamily: DesignFamilyDefinition = {
  family: {
    id: 'sole-vault',
    label: 'Sole Vault',
    personality: 'underground drop-culture urgency',
    archetypeHints: ['marketplace', 'resale', 'storefront'],
  },
  baseTokens: {
    colors: {
      paper: '#131313',
      ink: '#E5E2E1',
      muted: '#C4C9AC',
      line: 'rgba(229,226,225,.16)',
      accent: '#C3F400',
      accentForeground: '#131313',
      card: '#0E0E0E',
    },
    radii: {
      none: '0px',
      sm: '0px',
      md: '0px',
      lg: '0px',
    },
    spacing: {
      grid: '4px',
      density: 'compact',
      sectionPy: '4.5rem',
      gap: '1rem',
      cardPad: '1rem',
    },
    shadows: {
      none: 'none',
      soft: '0 12px 32px rgba(0,0,0,.45)',
      deep: '0 32px 90px rgba(0,0,0,.55)',
    },
  },
  typography: {
    display: "'Anybody', 'Helvetica Neue', Arial, sans-serif",
    // Inter in the reference; Archivo here because the validator bans Inter as
    // a generic stack. Same job — a tight technical grotesque under the heavy
    // display face — without the banned primary.
    body: "'Archivo', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.5rem, 5.5vw, 4.5rem)',
    },
  },
  layout: {
    maxMeasureCh: 62,
    grid: '4px',
    sections: ['hero', 'drops', 'inventory', 'ops'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'hairline',
    cornerLanguage: 'sharp',
    contentRhythm: 'tight',
  },
  motion: {
    character: 'expressive',
    honorReducedMotion: true,
    durationMs: { micro: 120, short: 220, medium: 340 },
    easing: 'cubic-bezier(0.16, 1, 0.3, 1)',
  },
  componentVariants: {
    button: 'volt-block',
    input: 'hard-rect',
    select: 'hard-rect',
    table: 'ops-dense',
    card: 'void-panel',
    nav: 'hard-top',
    appShell: 'vault-shell',
    sidebarNav: 'hard-rail',
    pageHeader: 'vault-header',
    commandBar: 'hard-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'hard-thumb',
    statusBadge: 'volt-chip',
    monetaryMetric: 'volt-metric',
    evidencePanel: 'void-evidence',
    detailDrawer: 'hard-drawer',
    formSection: 'tight-section',
    emptyState: 'vault-empty',
    tabs: 'hard-underline',
    alert: 'volt-banner',
  },
  rules: [
    'sharp corners everywhere — no radii, ever',
    'one volt accent; cobalt is the only secondary',
    'uppercase display type, tight tracking',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
