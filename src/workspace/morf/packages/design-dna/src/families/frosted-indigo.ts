// @ts-nocheck
import type { DesignFamilyDefinition } from './types.js';

/**
 * frosted-indigo — token foundation for the Immersive Showcase Family.
 *
 * Ported from the owner's `glass-cloud` showcase family (landing, sign-in,
 * dashboard): a deep indigo ground lit by a violet wash at its top left and a
 * cooler one at its top right, frosted panes on light hairlines, one soft
 * violet accent carrying dark labels, generous radii and pill controls, set in
 * a rounded sans. Immersive used to dress in `dark-cinematic` (near-black with
 * a gold accent); this is the same "the subject sits in a lit, dark room"
 * stance, in the glass-cloud material.
 *
 * The accent is the showcase's violet (`#a78bfa`, hue 255°) turned seven
 * degrees bluer (`#9b8cfa`, hue 248°): 255° is inside the generic-purple band
 * the signature refuses, so the authored hue has to sit just outside it. A
 * build's ±26° draw that lands back in the band is walked out of it by the
 * signature, toward periwinkle. The label on it is the showcase's own dark
 * indigo, which clears 4.5:1 (the signature re-checks it per build).
 *
 * `card` is solid — the showcase's 6% pane composited over the ground — so a
 * popover or a menu drawn in it stays legible over anything; the frosted panes
 * themselves are mixed from the tokens by the family's compositions.
 */
export const frostedIndigoFamily: DesignFamilyDefinition = {
  family: {
    id: 'frosted-indigo',
    label: 'Frosted Indigo',
    personality: 'lit glass over a deep indigo room',
    archetypeHints: ['creative-suite', 'app-launcher', 'experiences'],
  },
  baseTokens: {
    colors: {
      paper: '#0c0f1d',
      ink: '#f8fafc',
      muted: '#cfcbe8',
      line: 'rgba(248,250,252,.16)',
      accent: '#9b8cfa',
      accentForeground: '#150f34',
      card: '#2a2758',
    },
    radii: {
      none: '0px',
      sm: '10px',
      md: '14px',
      lg: '20px',
    },
    spacing: {
      grid: '4px',
      density: 'comfortable',
      sectionPy: '4.5rem',
      gap: '1rem',
      cardPad: '1.6rem',
    },
    shadows: {
      none: 'none',
      soft: '0 18px 44px -28px rgba(0,0,0,.75)',
      deep: '0 30px 70px -40px rgba(0,0,0,.9)',
    },
  },
  typography: {
    display: "'Readex Pro', 'Nunito', 'Helvetica Neue', Arial, sans-serif",
    body: "'Nunito', 'Helvetica Neue', Arial, sans-serif",
    mono: "'JetBrains Mono', 'SFMono-Regular', Consolas, monospace",
    scale: {
      xs: '0.75rem',
      sm: '0.875rem',
      base: '1rem',
      lg: '1.12rem',
      xl: '1.5rem',
      display: 'clamp(2.4rem, 6vw, 4.2rem)',
    },
  },
  layout: {
    maxMeasureCh: 64,
    grid: '4px',
    sections: ['hero', 'facts', 'suite', 'rooms', 'pricing', 'entry'],
    asymmetry: 'balanced',
  },
  surfaces: {
    // Frosted panes float over the ground: at the token layer that is a raised
    // surface, which is what lets the signature give it a backdrop blur.
    elevation: 'raised',
    borderLanguage: 'hairline',
    cornerLanguage: 'round',
    contentRhythm: 'open',
  },
  motion: {
    character: 'subtle',
    honorReducedMotion: true,
    durationMs: { micro: 160, short: 300, medium: 420 },
    easing: 'cubic-bezier(0.32, 0.72, 0, 1)',
  },
  componentVariants: {
    button: 'stage-pill',
    input: 'floating-field',
    select: 'floating-field',
    table: 'ops-dense',
    card: 'stage-panel',
    nav: 'floating-dock',
    appShell: 'stage-shell',
    sidebarNav: 'floating-dock',
    pageHeader: 'stage-header',
    commandBar: 'context-dock',
    dataTable: 'ops-dense',
    itemThumbnail: 'stage-thumb',
    statusBadge: 'scene-chip',
    monetaryMetric: 'stage-metric',
    evidencePanel: 'stage-evidence',
    detailDrawer: 'stage-drawer',
    formSection: 'airy-section',
    emptyState: 'stage-empty',
    tabs: 'soft-underline',
    alert: 'stage-banner',
  },
  rules: [
    'a deep indigo ground; frosted panes on light hairlines, never opaque slabs',
    'one soft violet accent with a dark label — never a purple gradient fill',
    'pill controls and generous radii; photographs sit inside a glass frame',
    'GPU motion only; honor prefers-reduced-motion',
  ],
};
