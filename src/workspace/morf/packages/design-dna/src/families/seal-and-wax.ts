// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * seal-and-wax — token foundation for the provenance Showcase Family.
 *
 * An archive that expects to be read in fifty years. Cream stock, near-black ink, a slate blue that reads as an official mark rather than a brand, sharp corners and a great deal of air.
 */
export const sealAndWaxFamily: DesignFamilyDefinition = {
  family: {
    id: 'seal-and-wax',
    label: "Seal and Wax",
    personality: "archival record of record",
    archetypeHints: ['provenance', 'custody', 'certification'],
  },
  baseTokens: {
    colors: {
      paper: '#F3EDE1',
      ink: '#1B1713',
      muted: '#6A6055',
      line: 'rgba(27,23,19,.18)',
      accent: '#2B4A6F',
      accentForeground: '#FFFFFF',
      card: '#FBF8F1',
    },
    radii: { none: '0px', sm: '0px', md: '2px', lg: '4px' },
    spacing: {
      grid: '8px',
      density: 'spacious',
      sectionPy: '4rem',
      gap: '1.35rem',
      cardPad: '1.6rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 0 rgba(27,23,19,.12)',
      deep: '0 6px 18px rgba(27,23,19,.1)',
    },
  },
  typography: {
    display: "'Cormorant Garamond', Georgia, serif",
    body: "'Figtree', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1.0625rem',
      lg: '1.25rem',
      xl: '1.625rem',
      display: 'clamp(2.25rem, 5vw, 4rem)',
    },
  },
  layout: {
    maxMeasureCh: 62,
    grid: '8px',
    sections: ['identity', 'chain', 'evidence', 'attestation'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'hairline',
    cornerLanguage: 'sharp',
    contentRhythm: 'open',
  },
  motion: {
    character: 'still',
    honorReducedMotion: true,
    durationMs: { micro: 60, short: 120, medium: 190 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    appShell: 'archive-shell',
    sidebarNav: 'custody-index',
    pageHeader: 'record-header',
    commandBar: 'evidence-bar',
    dataTable: 'record-rows',
    itemThumbnail: 'plate-thumb',
    statusBadge: 'small-cap-state',
    monetaryMetric: 'plain-money',
    evidencePanel: 'seal-panel',
    detailDrawer: 'chain-drawer',
    formSection: 'attestation-section',
    emptyState: 'archive-empty',
    button: 'sharp-rect',
    input: 'ruled-field',
    select: 'ruled-field',
    tabs: 'rule-underline',
    alert: 'notice-banner',
    table: 'record-rows',
    card: 'plate-card',
    nav: 'custody-index',
  },
  rules: [
    'the chain reads top to bottom and is never collapsed',
    'cream stock and sharp corners; nothing here is a card',
    'slate blue is an official mark, not a brand colour',
    'still by default — an archive does not animate',
  ],
};
