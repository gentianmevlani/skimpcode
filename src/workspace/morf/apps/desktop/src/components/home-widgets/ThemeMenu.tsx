// @ts-nocheck
/**
 * Home's themes, for the Customize panel's Look tab. Each card is a small live sample of the theme (its paper, a card,
 * the accent, the display face), so the owner sees the package before choosing it.
 */
import { HOME_THEMES, PICKABLE_THEME_IDS, themeVars, type HomeThemeId } from '../../lib/home-themes';

import './home-themes.css';

/** The curated themes as live samples; picking one applies it at once. */
export function ThemeGrid({ value, onChange }: { value: HomeThemeId; onChange: (id: HomeThemeId) => void }) {
  return (
    <div className="home-theme-menu__grid" role="radiogroup" aria-label="Theme">
      {HOME_THEMES.filter((t) => PICKABLE_THEME_IDS.includes(t.id)).map((t) => (
        <button key={t.id} type="button" role="radio" aria-checked={t.id === value} className="home-theme-card" onClick={() => onChange(t.id)}>
          <span className="home-theme-card__sample" aria-hidden="true" data-home-theme={t.id} style={themeVars(t)}>
            <span className="home-theme-card__panel">
              <span className="home-theme-card__aa">Aa</span>
              <span className="home-theme-card__bar" />
              <span className="home-theme-card__bar is-short" />
            </span>
            <span className="home-theme-card__dot" />
          </span>
          <span className="home-theme-card__text">
            <b>{t.label}</b>
            <span>{t.summary}</span>
          </span>
        </button>
      ))}
    </div>
  );
}
