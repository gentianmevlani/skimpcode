// @ts-nocheck
/**
 * The top card's settings: wallpaper, clock, which parts show, and the owner's own greeting. Every control applies at
 * once; Reset puts the card back as it ships. Lives in the Customize panel's Top card tab.
 */
import { type HeroPart, ANALOG_FACE_LABELS, ANALOG_FACES, CLOCK_FACE_LABELS, CLOCK_FACES, CLOCK_SIZE, CLOCK_STYLES, DEFAULT_HERO, HERO_PART_LABELS, HERO_PARTS, MAX_SUBTITLE, MAX_TITLE, type ClockStyle, type HeroStyle } from '../../lib/hero-style';
import { WALLPAPERS } from '../../lib/hero-wallpapers';

import './hero-card.css';

const CLOCK_LABELS: Readonly<Record<ClockStyle, string>> = { digital: 'Digital', analog: 'Analog', big: 'Big', lens: 'Lens', flip: 'Flip', disk: 'Disks', off: 'Off' };

/** The top card's controls, shown in the Customize panel's Top card tab. */
export function HeroSettings({ value, onChange, defaultTitle, parts = HERO_PARTS }: { value: HeroStyle; onChange: (s: HeroStyle) => void; defaultTitle: string; parts?: readonly HeroPart[] }) {
  const set = (patch: Partial<HeroStyle>) => onChange({ ...value, ...patch });
  return (
    <div className="hero-set">
      <div className="hero-set__group">
        <span className="hero-set__label">Wallpaper</span>
        <div className="hero-set__walls">
          {WALLPAPERS.map((w) => (
            <button key={w.id} type="button" className="hero-set__wall" aria-pressed={value.wallpaper === w.id} onClick={() => set({ wallpaper: w.id })}>
              <span className="hero-set__swatch" style={{ background: w.swatch }} />
              {w.label}
            </button>
          ))}
        </div>
      </div>
      {value.wallpaper === 'custom' ? (
        <div className="hero-set__group hero-set__row">
          <span className="hero-set__label">Colours</span>
          <input type="color" aria-label="First wallpaper colour" value={value.wallA} onChange={(e) => set({ wallA: e.target.value.toLowerCase() })} />
          <input type="color" aria-label="Second wallpaper colour" value={value.wallB} onChange={(e) => set({ wallB: e.target.value.toLowerCase() })} />
        </div>
      ) : null}
      <ClockSettings value={value} set={set} />
      <div className="hero-set__group hero-set__row">
        <span className="hero-set__label">Show</span>
        <div className="iw-chips">
          {parts.map((p) => {
            const on = !value.hidden.includes(p);
            return (
              <button key={p} type="button" className="iw-chip" aria-pressed={on} onClick={() => set({ hidden: on ? [...value.hidden, p] : value.hidden.filter((x) => x !== p) })}>
                {HERO_PART_LABELS[p]}
              </button>
            );
          })}
        </div>
      </div>
      <label className="hero-set__group">
        <span className="hero-set__label">Your message</span>
        <input className="hero-set__input" value={value.title} maxLength={MAX_TITLE} placeholder={defaultTitle} onChange={(e) => set({ title: e.target.value })} />
        <small className="hero-set__help">Replaces the greeting. Write {'{name}'} for your first name.</small>
      </label>
      <label className="hero-set__group">
        <span className="hero-set__label">Subtitle</span>
        <input className="hero-set__input" value={value.subtitle} maxLength={MAX_SUBTITLE} placeholder="A line under the greeting" onChange={(e) => set({ subtitle: e.target.value })} />
      </label>
      <div className="iw-set__foot">
        <button type="button" className="iw-link" onClick={() => onChange(DEFAULT_HERO)}>
          Reset card
        </button>
      </div>
    </div>
  );
}

/** A small drawing of each kind of clock, so the choice is seen rather than read. */
function ClockGlyph({ kind }: { kind: ClockStyle }) {
  switch (kind) {
    case 'digital': return <span className="hc-glyph hc-glyph--digital">9:41</span>;
    case 'big': return <span className="hc-glyph hc-glyph--big">9:41</span>;
    case 'analog': return (
      <svg className="hc-glyph hc-glyph--svg" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path d="M12 12V6.5M12 12l4 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
    case 'lens': return (
      <svg className="hc-glyph hc-glyph--svg" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.16" />
        <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <text x="12" y="16" textAnchor="middle" fontSize="11" fontWeight="700" fill="currentColor">9</text>
      </svg>
    );
    case 'flip': return <span className="hc-glyph hc-glyph--flip"><i>9</i><i>41</i></span>;
    case 'disk': return <span className="hc-glyph hc-glyph--disk" aria-hidden="true" />;
    default: return <span className="hc-glyph hc-glyph--off">—</span>;
  }
}

/** The clock in one block: which kind (drawn), its face, its size, and seconds. */
function ClockSettings({ value, set }: { value: HeroStyle; set: (patch: Partial<HeroStyle>) => void }) {
  const on = value.clock !== 'off';
  const digits = value.clock === 'digital' || value.clock === 'big';
  const size = (n: number) => set({ clockSize: Math.min(CLOCK_SIZE.max, Math.max(CLOCK_SIZE.min, n)) });
  return (
    <section className="hc-set" aria-label="Clock">
      <header className="hc-set__head">
        <span className="hero-set__label">Clock</span>
        {on && value.clock !== 'disk' && value.clock !== 'lens' ? (
          <button type="button" role="switch" aria-checked={value.seconds} className="hc-switch" onClick={() => set({ seconds: !value.seconds })}>
            <span>Seconds</span>
            <i aria-hidden="true" />
          </button>
        ) : null}
      </header>
      <div className="hc-set__kinds" role="radiogroup" aria-label="Kind of clock">
        {CLOCK_STYLES.map((c) => (
          <button key={c} type="button" role="radio" aria-checked={value.clock === c} className="hc-kind" onClick={() => set({ clock: c })}>
            <ClockGlyph kind={c} />
            <b>{CLOCK_LABELS[c]}</b>
          </button>
        ))}
      </div>
      {digits ? (
        <div className="hc-set__faces" role="radiogroup" aria-label="Digits">
          {CLOCK_FACES.map((f) => (
            <button key={f} type="button" role="radio" aria-checked={value.clockFace === f} className={`hc-face hero-set__face--${f}`} onClick={() => set({ clockFace: f })}>
              <span aria-hidden="true">12</span>
              <small>{CLOCK_FACE_LABELS[f]}</small>
            </button>
          ))}
        </div>
      ) : value.clock === 'analog' ? (
        <div className="hc-set__faces hc-set__faces--analog" role="radiogroup" aria-label="Clock face">
          {ANALOG_FACES.map((f) => (
            <button key={f} type="button" role="radio" aria-checked={value.analogFace === f} className="hc-face" onClick={() => set({ analogFace: f })}>
              <small>{ANALOG_FACE_LABELS[f]}</small>
            </button>
          ))}
        </div>
      ) : null}
      {on ? (
        <div className="hc-set__size">
          <span className="hero-set__label">Size</span>
          <button type="button" className="hc-step" aria-label="Smaller clock" disabled={value.clockSize <= CLOCK_SIZE.min} onClick={() => size(value.clockSize - CLOCK_SIZE.step * 2)}>−</button>
          <input type="range" aria-label="Clock size" min={CLOCK_SIZE.min} max={CLOCK_SIZE.max} step={CLOCK_SIZE.step} value={value.clockSize} onChange={(e) => size(Number(e.target.value))} />
          <button type="button" className="hc-step" aria-label="Larger clock" disabled={value.clockSize >= CLOCK_SIZE.max} onClick={() => size(value.clockSize + CLOCK_SIZE.step * 2)}>+</button>
          <button type="button" className="hc-size-out" title="Back to 100%" onClick={() => size(CLOCK_SIZE.default)}>{value.clockSize}%</button>
        </div>
      ) : null}
    </section>
  );
}
