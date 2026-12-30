// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * magazine-grid — token foundation for the Editorial Showcase Family.
 *
 * Ported from the owner's `editorial-grid` showcase family (landing, sign-in,
 * dashboard; `editorial-grid` is already a Resale OS preview-skin id, hence the
 * name): a near-white newsprint ground, white paper panels joined by one-pixel
 * rules, a full ink rule over every section, square corners throughout, one
 * press-red accent, and a high-contrast serif display over a plain sans with a
 * tracked grotesk for labels. Editorial used to borrow `editorial-luxe` (a
 * resale skin with cream stock and a burgundy accent), so a magazine-led
 * landing wore a marketplace's material.
 *
 * The red is the showcase's `#dc2626` turned a few degrees cooler and one
 * step deeper (`#c81f3c`): cooler so a build's ±26° hue draw lands between
 * crimson and vermilion instead of running out into orange, deeper so the
 * lighter draws still carry WHITE labels at AA (white on the base reads
 * 5.7:1; at the showcase's own lightness a third of draws flipped to black
 * labels). The muted ink is the showcase's 72% ink flattened onto the ground
 * (`#525252`, 7.6:1).
 */
export const magazineGridFamily: DesignFamilyDefinition = {
  family: {
    id: 'magazine-grid',
    label: 'Magazine Grid',
    personality: 'newsprint editorial discipline',
    archetypeHints: ['publishing', 'editorial', 'brand-forward'],
  },
  baseTokens: {
    colors: {
      paper: '#fafafa',
      ink: '#171717',
      muted: '#525252',
      line: 'rgba(23,23,23,.16)',
      accent: '#c81f3c',
      accentForeground: '#ffffff',
      card: '#ffffff',
    },
    radii: {
      none: '0px',
      sm: '0px',
      md: '0px',
      lg: '0px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4.5rem',
      gap: '1.5rem',
      cardPad: '2rem',
    },
    shadows: {
      none: 'none',
      soft: 'none',
      deep: '0 1px 0 rgba(23,23,23,.16)',
    },
  },
  typography: {
    display: "'Playfair Display', Georgia, 'Times New Roman', serif",
    body: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    mono: "'Space Grotesk', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.1rem',
      xl: '1.4rem',
      display: 'clamp(2.6rem, 6.2vw, 4.6rem)',
    },
  },
  layout: {
    maxMeasureCh: 64,
    grid: '4px',
    sections: ['hero', 'figures', 'desk', 'pressroom', 'rates', 'close'],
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
    durationMs: { micro: 200, short: 300, medium: 480 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  },
  componentVariants: {
    button: 'sharp-label',
    input: 'sharp-hairline',
    select: 'sharp-hairline',
    table: 'ops-dense',
    card: 'print-frame',
    nav: 'editorial-mast',
    appShell: 'print-shell',
    sidebarNav: 'column-rail',
    pageHeader: 'masthead',
    commandBar: 'editorial-command',
    dataTable: 'ops-dense',
    itemThumbnail: 'print-frame-thumb',
    statusBadge: 'editorial-chip',
    monetaryMetric: 'serif-metric',
    evidencePanel: 'print-evidence',
    detailDrawer: 'column-drawer',
    formSection: 'measured-section',
    emptyState: 'editorial-empty',
    tabs: 'underline-sharp',
    alert: 'inline-rule',
  },
  rules: [
    'white paper panels joined by one-pixel rules; an ink rule over every section',
    'one press-red accent, for the italic word, the kicker and the one action',
    'square corners everywhere; no soft elevation',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
