// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * field-notebook — token foundation for the atlas Showcase Family.
 *
 * A gridded notebook on a desk: soft paper, graphite ink, a forest green for the thing you are meant to follow. Reading measure, sharp corners, mono for anything that is a citation.
 */
export const fieldNotebookFamily: DesignFamilyDefinition = {
  family: {
    id: 'field-notebook',
    label: "Field Notebook",
    personality: "gridded reference notebook",
    archetypeHints: ['knowledge', 'documentation', 'reference'],
  },
  baseTokens: {
    colors: {
      paper: '#EFEFE7',
      ink: '#20241F',
      muted: '#616860',
      line: 'rgba(32,36,31,.16)',
      accent: '#2F6B3F',
      accentForeground: '#FFFFFF',
      card: '#F8F8F2',
    },
    radii: { none: '0px', sm: '0px', md: '3px', lg: '5px' },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '3rem',
      gap: '1rem',
      cardPad: '1.2rem',
    },
    shadows: {
      none: 'none',
      soft: '0 1px 0 rgba(32,36,31,.12)',
      deep: '0 6px 16px rgba(32,36,31,.1)',
    },
  },
  typography: {
    display: "'Spectral', Georgia, serif",
    body: "'Hanken Grotesk', 'Helvetica Neue', Arial, sans-serif",
    mono: "'JetBrains Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1.0625rem',
      lg: '1.1875rem',
      xl: '1.5rem',
      display: 'clamp(2rem, 4vw, 3.25rem)',
    },
  },
  layout: {
    maxMeasureCh: 66,
    grid: '4px',
    sections: ['topic', 'article', 'related', 'index'],
    asymmetry: 'left-weighted',
  },
  surfaces: {
    elevation: 'flat',
    borderLanguage: 'hairline',
    cornerLanguage: 'sharp',
    contentRhythm: 'measured',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 90, short: 150, medium: 230 },
    easing: 'cubic-bezier(0.2, 0, 0, 1)',
  },
  componentVariants: {
    appShell: 'notebook-shell',
    sidebarNav: 'topic-graph',
    pageHeader: 'topic-header',
    commandBar: 'search-bar',
    dataTable: 'reference-rows',
    itemThumbnail: 'diagram-thumb',
    statusBadge: 'small-cap-state',
    monetaryMetric: 'plain-money',
    evidencePanel: 'citation-panel',
    detailDrawer: 'related-drawer',
    formSection: 'article-section',
    emptyState: 'notebook-empty',
    button: 'sharp-rect',
    input: 'ruled-field',
    select: 'ruled-field',
    tabs: 'rule-underline',
    alert: 'margin-banner',
    table: 'reference-rows',
    card: 'note-card',
    nav: 'topic-graph',
  },
  rules: [
    'a reading measure, not a dashboard width',
    'citations set in mono so they are recognisable as references',
    'forest green marks the path through the graph, nothing else',
    'gridded ground; no shadows, no rounded cards',
  ],
};
