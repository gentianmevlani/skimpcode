/** Customize › Look › Widget colors: the card, text and accent of every widget or one, whatever the theme. */
import { ComposerSelect } from '../ui';
import { setColor, type ColorBook, type ColorPart } from './widget-colors';
import type { HomeWidget } from './home-layout';

const SWATCHES: Readonly<Record<ColorPart, readonly (readonly [string, string])[]>> = {
  card: [['White', '#ffffff'], ['Butter', '#fff1b8'], ['Blush', '#ffdfe5'], ['Mint', '#d3f5e3'], ['Sky', '#d6eaff'], ['Lilac', '#e6defc'], ['Clay', '#b8553a'], ['Forest', '#14432f'], ['Navy', '#14213d'], ['Plum', '#3b1f4a'], ['Graphite', '#26282d'], ['Black', '#08080a']],
  text: [['Black', '#101014'], ['White', '#ffffff'], ['Cream', '#f6ecd2'], ['Navy', '#1e3a8a'], ['Forest', '#14532d'], ['Wine', '#7f1d3a']],
  accent: [['Blue', '#3b82f6'], ['Teal', '#14b8a6'], ['Green', '#22c55e'], ['Lime', '#a3e635'], ['Amber', '#f59e0b'], ['Orange', '#f97316'], ['Red', '#ef4444'], ['Pink', '#ec4899'], ['Violet', '#8b5cf6']],
};
const ROWS: readonly { part: ColorPart; label: string }[] = [{ part: 'card', label: 'Card' }, { part: 'text', label: 'Text' }, { part: 'accent', label: 'Accent' }];

export function WidgetColorsPanel({ book, onBook, layout, target, onTarget }: {
  readonly book: ColorBook;
  readonly onBook: (book: ColorBook) => void;
  readonly layout: readonly HomeWidget[];
  /** The widget being colored, or null for every widget. */
  readonly target: string | null;
  readonly onTarget: (id: string | null) => void;
}) {
  const colors = target === null ? book.all : book.only[target] ?? {};
  const set = (part: ColorPart, color: string | undefined) => onBook(setColor(book, target, { [part]: color }));
  return (
    <section className="home-customize__section wc" data-testid="widget-colors">
      <h3>Widget colors</h3>
      <p className="home-customize__hint">These stay the same when you change theme.</p>
      <div className="wc__who">
        <span>Color</span>
        <ComposerSelect ariaLabel="Which widgets to color" title="Which widgets to color" value={target ?? ''} onChange={(id) => onTarget(id || null)}
          options={[{ id: '', label: 'All widgets' }, ...layout.map((w) => ({ id: w.id, label: w.label, group: 'One widget' }))]} />
      </div>
      {ROWS.map(({ part, label }) => {
        const value = colors[part];
        const own = value !== undefined && !SWATCHES[part].some(([, c]) => c === value);
        return (
          <div key={part} className="wc__row">
            <span>{label}</span>
            <div className="home-ink" role="group" aria-label={`${label} color`}>
              <button type="button" className="home-ink__swatch is-theme" aria-label={`${label} from ${target === null ? 'theme' : 'all widgets'}`} title={target === null ? 'From the theme' : 'Same as all widgets'} aria-pressed={value === undefined} onClick={() => set(part, undefined)} />
              {SWATCHES[part].map(([name, color]) => (
                <button key={color} type="button" className="home-ink__swatch" style={{ background: color }} aria-label={`${label} ${name}`} title={name} aria-pressed={value === color} onClick={() => set(part, color)} />
              ))}
              <label className={`home-ink__swatch is-custom ${own ? 'is-on' : ''}`} title="Any color" style={own ? { background: value } : undefined}>
                <input type="color" aria-label={`${label}, any color`} value={value ?? SWATCHES[part][0]![1]} onChange={(e) => set(part, e.target.value)} />
              </label>
            </div>
          </div>
        );
      })}
      <button type="button" className="btn btn--sm btn--ghost" onClick={() => onBook({ all: {}, only: {} })}>Reset all colors</button>
    </section>
  );
}
