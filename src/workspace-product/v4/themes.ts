/** The shell, Home widgets, popouts and picker all use this palette. Keep stored IDs stable. */
export const THEMES = [
  {
    id: 'blueprint', name: 'Blueprint', note: 'Cyan pencil · black paper',
    canvas: '#070909', rail: '#070909', chrome: '#0C1113', border: '#0D404A',
    text: '#ECEFEE', muted: '#AEBBBD', dim: '#83979B', accent: '#1BBFE3',
    secondary: '#0D404A', onSecondary: '#ECEFEE',
  },
  {
    id: 'pitch', name: 'Carbon', note: 'Dark slate · gunmetal · steel',
    canvas: '#14191E', rail: '#0F1317', chrome: '#1C2329', border: '#343F48',
    text: '#EEF2F5', muted: '#B5C0C9', dim: '#909DA8', accent: '#C6D4DF',
    secondary: '#2F3C47', onSecondary: '#DDE7EF',
  },
  {
    id: 'classic', name: 'Classic', note: 'Satin black · silver · red dot',
    canvas: '#131211', rail: '#0B0A0A', chrome: '#1D1C1B', border: '#3A3836',
    text: '#F6F4F1', muted: '#C2BEB9', dim: '#9E9A94', accent: '#E6E3DE',
    secondary: '#472124', onSecondary: '#FFD0C8',
  },
  {
    id: 'espresso', name: 'Shore', note: 'Pale sand · sea foam · deep water',
    canvas: '#F6EAE3', rail: '#F0E0D7', chrome: '#FCF6F2', border: '#DDC3B5',
    text: '#12303C', muted: '#3D5660', dim: '#4C626B', accent: '#0B4E65',
    secondary: '#E8C9BA', onSecondary: '#4A2A14',
  },
  {
    id: 'slate', name: 'Tide', note: 'Deep teal · blush · clay',
    canvas: '#0A3344', rail: '#072835', chrome: '#0F3E51', border: '#2A6078',
    text: '#F8EFEC', muted: '#D5CBCB', dim: '#A9BBC3', accent: '#D8A996',
    secondary: '#E2C9CA', onSecondary: '#0B3A4C',
  },
  {
    id: 'gunmetal', name: 'Graphite', note: 'Steel grey · amber · ice blue',
    canvas: '#23272A', rail: '#181B1D', chrome: '#2C3135', border: '#4B5359',
    text: '#F2F1EC', muted: '#C4CACC', dim: '#A6AFB3', accent: '#FFB43D',
    secondary: '#A3D9F1', onSecondary: '#112B3A',
  },
  {
    id: 'onyx', name: 'Onyx', note: 'Polished black · champagne',
    canvas: '#080808', rail: '#080808', chrome: '#111111', border: '#2A2824',
    text: '#F7F4EE', muted: '#AFABA4', dim: '#8F8B84', accent: '#F7F4EE',
    secondary: '#2F261A', onSecondary: '#F2D398',
  },
  {
    id: 'chrome', name: 'Chrome', note: 'Polished silver · marine · signal',
    canvas: '#DDE2E7', rail: '#CDD4DB', chrome: '#EAEEF2', border: '#AEB9C4',
    text: '#10202E', muted: '#384A59', dim: '#43535F', accent: '#0F4C75',
    secondary: '#FFE1CB', onSecondary: '#8D310A',
  },
  {
    id: 'alabaster', name: 'Mist', note: 'Warm linen · fog · river stone',
    canvas: '#EFECE7', rail: '#E1DDD7', chrome: '#F7F5F2', border: '#BFCACC',
    text: '#1E292D', muted: '#435156', dim: '#4F5C61', accent: '#3D5056',
    secondary: '#D0D8DA', onSecondary: '#24343A',
  },
  {
    id: 'ice', name: 'Cloud', note: 'Dawn sky · indigo · rose',
    canvas: '#F1F4FD', rail: '#E6ECFA', chrome: '#FBFCFF', border: '#CBD5EC',
    text: '#1A2247', muted: '#475280', dim: '#556088', accent: '#3B47C9',
    secondary: '#FFD9E7', onSecondary: '#882652',
  },
  {
    id: 'porcelain', name: 'Porcelain', note: 'White glaze · celadon · gold seam',
    canvas: '#FDFDFB', rail: '#F4F6F2', chrome: '#F8F9F6', border: '#DCE2DA',
    text: '#14201C', muted: '#485651', dim: '#54625C', accent: '#1D6353',
    secondary: '#D1ECE2', onSecondary: '#154F43',
  },
] as const;

export type Theme = typeof THEMES[number];
export type ThemeId = Theme['id'];

export function themeFor(id: ThemeId): Theme {
  return THEMES.find(theme => theme.id === id) ?? THEMES[0];
}

export function palette(theme: Theme) {
  return {
    '--t-canvas': theme.canvas, '--t-rail': theme.rail, '--t-chrome': theme.chrome,
    '--t-border': theme.border, '--t-text': theme.text, '--t-muted': theme.muted,
    '--t-secondary': theme.secondary, '--t-on-secondary': theme.onSecondary,
    '--t-dim': theme.dim, '--accent-red': theme.accent,
  };
}
