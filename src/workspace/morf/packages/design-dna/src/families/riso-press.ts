// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * riso-press — risograph print-zine.
 *
 * Ported verbatim from vibeflo `landing/dna/skins/riso-press.ts`: warm
 * off-white stock, deep brown-black ink, a hot riso-orange accent against a
 * navy secondary. The muted voice is a warm sepia rather than a grey, because
 * a neutral grey against this paper reads as a printing fault.
 *
 * Condensed display type and near-square corners carry the print-shop feel;
 * this is the vintage/secondhand voice that `kindred-resale` (coral, soft,
 * friendly) deliberately is not.
 */
export const risoPressFamily: DesignFamilyDefinition = {
  family: {
    id: 'riso-press',
    label: 'Riso Press',
    personality: 'inked print-shop nostalgia',
    archetypeHints: ['storefront', 'resale', 'marketplace'],
  },
  baseTokens: {
    colors: {
      paper: '#F5F0E8',
      ink: '#1A1209',
      muted: '#6B5C47',
      line: 'rgba(26,18,9,.18)',
      accent: '#FF4D12',
      // Deep ink on the orange, not paper: paper gives 2.93:1 and fails the
      // contrast gate. Ink reads 5.57:1 — and dark type knocked out of a solid
      // spot colour is what riso printing actually looks like.
      accentForeground: '#1A1209',
      card: '#FFFBF3',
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
      sectionPy: '4rem',
      gap: '1.15rem',
      cardPad: '1.15rem',
    },
    shadows: {
      none: 'none',
      soft: '0 6px 18px rgba(26,18,9,.09)',
      deep: '0 20px 48px rgba(26,18,9,.14)',
    },
  },
  typography: {
    display: "'Barlow Condensed', 'Helvetica Neue', Arial, sans-serif",
    // Inter in the reference, which the validator bans as a generic stack.
    // Karla's slightly humanist forms sit better on warm stock anyway.
    body: "'Karla', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.125rem',
      xl: '1.5rem',
      display: 'clamp(2.4rem, 5vw, 4.2rem)',
    },
  },
  layout: {
    maxMeasureCh: 64,
    grid: '4px',
    sections: ['hero', 'archive', 'inventory', 'ops'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'strong',
    cornerLanguage: 'sharp',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 140, short: 240, medium: 380 },
    easing: 'cubic-bezier(0.2, 0.9, 0.3, 1)',
  },
  componentVariants: {
    button: 'ink-block',
    input: 'hard-rect',
    select: 'hard-rect',
    table: 'ops-dense',
    card: 'stock-panel',
    nav: 'hard-top',
    appShell: 'press-shell',
    sidebarNav: 'hard-rail',
    pageHeader: 'press-header',
    commandBar: 'hard-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'hard-thumb',
    statusBadge: 'ink-chip',
    monetaryMetric: 'ink-metric',
    evidencePanel: 'stock-evidence',
    detailDrawer: 'hard-drawer',
    formSection: 'measured-section',
    emptyState: 'press-empty',
    tabs: 'hard-underline',
    alert: 'ink-banner',
  },
  rules: [
    'one riso-orange accent; navy is the only secondary',
    'warm sepia muted — never a neutral grey on this stock',
    'condensed display type, near-square corners',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
