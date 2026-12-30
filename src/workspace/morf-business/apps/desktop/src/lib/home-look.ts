/**
 * Home's look, read for any other surface that must match it (owner, 2026-10-26: whatever is done on Home carries over to
 * My business, so the two sides are one app). Home saves each choice as it is made (widget style, font, theme, background,
 * card glass); this reads the same saved choices and works out the same shell classes, data attributes and variables
 * HomeView puts on its own shell, so the two cannot drift. It re-reads whenever storage changes or Home announces a change.
 */
import { useEffect, useState, type CSSProperties } from 'react';

import { effectiveCardStyle, loadBackground, loadCardStyle, type BackgroundId, type CardStyle } from './home-backgrounds';
import { homeFontStack, loadHomeFont, type HomeFontId } from './home-font';
import { loadHomeInk } from './home-ink';
import { homeTheme, loadThemeId, themePalette, themeVars, type HomeThemeId } from './home-themes';
import { loadWidgetStyle, type WidgetStyle } from './home-widget-style';

export const HOME_LOOK_CHANGED = 'wholestack:home-look-changed';

export interface HomeLook {
  readonly widgetStyle: WidgetStyle;
  readonly font: HomeFontId;
  readonly themeId: HomeThemeId;
  readonly background: BackgroundId;
  readonly cardStyle: CardStyle;
  /** Home's text colour, or null for the theme's ink. */
  readonly ink: string | null;
}

export function readHomeLook(): HomeLook {
  return { widgetStyle: loadWidgetStyle(), font: loadHomeFont(), themeId: loadThemeId(), background: loadBackground(), cardStyle: loadCardStyle(), ink: loadHomeInk() };
}

export function useHomeLook(): HomeLook {
  const [look, setLook] = useState(readHomeLook);
  useEffect(() => {
    const read = () => setLook(readHomeLook());
    window.addEventListener('storage', read);
    window.addEventListener(HOME_LOOK_CHANGED, read);
    return () => {
      window.removeEventListener('storage', read);
      window.removeEventListener(HOME_LOOK_CHANGED, read);
    };
  }, []);
  return look;
}

/** What a shell needs to wear Home's look: the same class names, data attributes and variables HomeView sets. */
export function homeShellProps(look: HomeLook) {
  const theme = homeTheme(look.themeId);
  const hasBackground = look.background !== 'none';
  const card = effectiveCardStyle(look.cardStyle, hasBackground);
  const glass = hasBackground || look.cardStyle.opacity !== null || look.cardStyle.frost !== null || look.cardStyle.tint !== null;
  const fontStack = homeFontStack(look.font);
  const className = [
    'home-shell',
    'home-look',
    glass ? 'has-glass' : '',
    card.tint ? 'has-card-tint' : '',
    theme.direction ? `is-themed is-card-${theme.direction.card} is-figures-${theme.direction.figures} is-labels-${theme.direction.labels}` : '',
  ]
    .filter(Boolean)
    .join(' ');
  const style = {
    ...themeVars(theme),
    ['--card-alpha' as string]: `${card.opacity}%`,
    ['--card-blur' as string]: `${card.frost}px`,
    ...(card.tint ? { ['--card-tint' as string]: card.tint } : {}),
    ...(fontStack ? { ['--home-font' as string]: fontStack } : {}),
    ...(look.ink ? { ['--home-ink' as string]: look.ink } : {}),
  } as CSSProperties;
  return {
    className,
    style,
    data: {
      'data-home-theme': look.themeId,
      'data-widget-style': look.widgetStyle,
      'data-home-font': fontStack ? look.font : undefined,
      'data-home-ink': look.ink ? '' : undefined,
      'data-home-mode': theme.mode ?? undefined,
    },
    background: look.background,
    palette: themePalette(theme),
  };
}
