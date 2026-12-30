// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * terra-verde — plant & garden shop.
 *
 * Ported verbatim from the shipped Terra Verde reference (vibeflo
 * `landing/dna/skins/terra-verde.ts`): a warm oat paper ground, deep forest
 * ink, sage muted voice, a leaf-green accent, and terracotta as the single
 * secondary. Generous radii and roomy spacing — nursery retail reads calm and
 * horticultural, not operational.
 *
 * Fraunces on display is doing real work here: the optical-size axis gives the
 * headings a soft botanical warmth that a neo-grotesque cannot.
 */
export const terraVerdeFamily: DesignFamilyDefinition = {
  family: {
    id: 'terra-verde',
    label: 'Terra Verde',
    personality: 'cultivated botanical calm',
    archetypeHints: ['storefront', 'marketplace', 'resale'],
  },
  baseTokens: {
    colors: {
      paper: '#FAF6EC',
      ink: '#1F2A1C',
      muted: '#8B9483',
      line: 'rgba(31,42,28,.12)',
      accent: '#5C7A45',
      accentForeground: '#FAF6EC',
      card: '#FFFFFF',
    },
    radii: {
      none: '0px',
      sm: '10px',
      md: '16px',
      lg: '24px',
    },
    spacing: {
      grid: '4px',
      density: 'spacious',
      sectionPy: '5rem',
      gap: '1.5rem',
      cardPad: '1.5rem',
    },
    shadows: {
      none: 'none',
      soft: '0 10px 28px rgba(31,42,28,.07)',
      deep: '0 28px 64px rgba(31,42,28,.11)',
    },
  },
  typography: {
    display: "'Fraunces', 'Iowan Old Style', Georgia, serif",
    body: "'Karla', 'Helvetica Neue', Arial, sans-serif",
    mono: "'IBM Plex Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.15rem',
      xl: '1.5rem',
      display: 'clamp(2.25rem, 4.5vw, 3.9rem)',
    },
  },
  layout: {
    maxMeasureCh: 68,
    grid: '4px',
    sections: ['hero', 'care', 'inventory', 'ops'],
    asymmetry: 'balanced',
  },
  surfaces: {
    elevation: 'subtle',
    borderLanguage: 'hairline',
    cornerLanguage: 'round',
    contentRhythm: 'open',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 180, short: 300, medium: 460 },
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  },
  componentVariants: {
    button: 'leaf-pill',
    input: 'soft-rect',
    select: 'soft-rect',
    table: 'ops-dense',
    card: 'garden-panel',
    nav: 'soft-top',
    appShell: 'verde-shell',
    sidebarNav: 'soft-rail',
    pageHeader: 'verde-header',
    commandBar: 'soft-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'soft-thumb',
    statusBadge: 'leaf-chip',
    monetaryMetric: 'leaf-metric',
    evidencePanel: 'soft-evidence',
    detailDrawer: 'soft-drawer',
    formSection: 'airy-section',
    emptyState: 'verde-empty',
    tabs: 'soft-underline',
    alert: 'terracotta-banner',
  },
  rules: [
    'one leaf-green accent; terracotta is the only secondary',
    'generous radii and airy rhythm — nursery, not console',
    'serif display, sans body',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
