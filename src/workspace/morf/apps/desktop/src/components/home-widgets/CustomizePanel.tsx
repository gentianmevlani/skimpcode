// @ts-nocheck
/**
 * Home's one Customize panel (owner, 2026-10-24): every Home setting in one place, in three tabs.
 *   Look:     on the desktop, one Style (a complete look), light or dark, its glass, the background, font and text
 *             colour (owner, 2026-11-10: one list, not themes and widget themes side by side). The window's older
 *             Home keeps its theme and widget-style lists.
 *   Top card: wallpaper, clock, layout, what shows, the owner's own greeting (HeroSettings).
 *   Widgets:  add widgets, in four groups (customize-catalog.ts), any website, and every other widget under "Add a custom
 *             widget"; and reset the layout. While the panel is open the grid is in arrange mode.
 * It docks to the right and leaves Home live beside it, so every change is seen as it is made.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowLeftToLine, ArrowRightFromLine, LayoutGrid, Palette, PanelTop, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { homeId, isMorfWidget } from '../../desktop-canvas/home-widget-ids';

import { BACKGROUNDS, type BackgroundId, type CardStyle } from '../../lib/home-backgrounds';
import { isAgentWorkspaceWidget, isDeveloperWidget, WIDGET_CATALOG, WIDGET_KINDS, type HomeWidget, type WidgetKind } from '../../lib/home-layout';
import { useSettingsSnapshot } from '../../settings/store';
import { ANALOG_FACE_LABELS, ANALOG_FACES, CLOCK_STYLE_LABELS, CLOCK_STYLES, DEFAULT_CLOCK, TYPEFACE_LABELS, TYPEFACES, type AnalogFace, type ClockChoice, type Typeface } from '../../desktop-canvas/glance';
import { CUSTOM_CATEGORIES, CUSTOMIZE_GROUPS, customCategory, GROUPED_KINDS, itemLabel, type CustomizeItem } from './customize-catalog';
import type { HomeThemeId } from '../../lib/home-themes';
import { FONT_SIZE, HOME_FONT_GROUPS, HOME_FONTS, type HomeFontId } from '../../lib/home-font';
import { INK_PRESETS } from '../../lib/home-ink';
import { WIDGET_STYLES, type WidgetStyle } from '../../lib/home-widget-style';
import type { HeroStyle } from '../../lib/hero-style';
import { HeroSettings } from './HeroSettings';
import { HERO_PARTS } from '../../lib/hero-style';
import { ThemeGrid } from './ThemeMenu';
import { DEFAULT_DESKTOP_VIEW, setDesktopView, useDesktopView, WIDGET_TEXT } from '../../lib/desktop-view';
import { HOME_LOOKS, type HomeLook } from '../../lib/home-looks';
import { DESKTOP_WALLPAPERS, type WallpaperId } from '../../lib/hero-wallpapers';
import { GlassControls, type GlassMaterial } from '../mac-desktop/GlassMaterial';
import type { ColorMode } from '../../../shared/settings';
import type { MadeCard } from '../../desktop-canvas/made-by-morf';
import './customize-panel.css';
import './home-looks.css';

export type CustomizeTab = 'look' | 'card' | 'widgets';
const TAB_ICONS: Readonly<Record<CustomizeTab, LucideIcon>> = { look: Palette, card: PanelTop, widgets: LayoutGrid };

const TABS: readonly { id: CustomizeTab; label: string }[] = [
  { id: 'look', label: 'Look' },
  { id: 'card', label: 'Top card' },
  { id: 'widgets', label: 'Widgets' },
];

export interface CustomizePanelProps {
  readonly tab: CustomizeTab;
  readonly onTab: (tab: CustomizeTab) => void;
  /** False where Home shows only widgets: no Top card tab, and no Clock entry that would open it. */
  readonly topCard?: boolean;
  readonly onClose: () => void;
  readonly theme: HomeThemeId;
  readonly onTheme: (id: HomeThemeId) => void;
  readonly widgetStyle: WidgetStyle;
  readonly onWidgetStyle: (id: WidgetStyle) => void;
  readonly font: HomeFontId;
  readonly onFont: (id: HomeFontId) => void;
  /** The app's text size in percent, and changing it (the window's Home only). */
  readonly fontSize?: number;
  readonly onFontSize?: (size: number) => void;
  /** Home's text colour, or null for the theme's own ink. */
  readonly ink: string | null;
  readonly onInk: (ink: string | null) => void;
  readonly background: BackgroundId;
  readonly onBackground: (id: BackgroundId) => void;
  readonly card: { opacity: number; frost: number; tint: string | null };
  readonly onCard: (patch: Partial<CardStyle>) => void;
  readonly onResetCards: () => void;
  /** What having no background is called here: on a clear desktop it is the Mac's own wallpaper. */
  readonly noBackground?: string;
  /** ISLX: the widget colors section (v4/home/WidgetColorsPanel). */
  readonly colors?: ReactNode;
  readonly hero: HeroStyle;
  readonly onHero: (s: HeroStyle) => void;
  readonly defaultTitle: string;
  readonly layout: readonly HomeWidget[];
  /** False when the widget could not be placed (a full board); anything else counts as added. */
  readonly onAdd: (kind: WidgetKind) => boolean | void;
  /** One more Clock, already showing the clock chosen here (each Clock keeps its own). Absent: a Clock comes as onAdd('clock'). */
  readonly onAddClock?: (choice: ClockChoice) => boolean | void;
  /**
   * Customize › Add a website: whatever the owner typed, as a card on the desktop. The site's name once it is on, or why
   * not, in plain words. Absent where cards can't be websites (the window's Home).
   */
  readonly onAddWebsite?: (typed: string) => { readonly added: string } | { readonly problem: string };
  readonly onResetLayout: () => void;
  /** Add an app: the native picker for apps on this computer, each shown on Home as its icon. Absent where it can't. */
  readonly onAddApp?: () => void;
  /** How arranging works where these widgets live: the free grid's drag and resize, or the Mac desktop's buttons. */
  readonly arrangeHint?: string;
  /** On the desktop: one Style list, its glass and light or dark; and the card has no at-a-glance chips. */
  readonly desktop?: boolean;
  /** The desktop's Style, and choosing another. */
  readonly look?: HomeLook;
  readonly onLook?: (look: HomeLook) => void;
  /** Light, dark, or following the Mac (the same setting as Settings › Appearance). */
  readonly mode?: ColorMode;
  readonly onMode?: (mode: ColorMode) => void;
  readonly glass?: GlassMaterial;
  /** One of the top card's wallpapers behind the whole desktop, or null for one of the backgrounds. */
  readonly deskWall?: WallpaperId | null;
  readonly onDeskWall?: (id: WallpaperId | null) => void;
  /** Morf's own apps can be widgets here: only where the host draws them (the desktop). */
  readonly apps?: boolean;
  /** Workspace panels require a desktop board that can draw and scope them. */
  readonly agentWorkspaceCards?: boolean;
  /**
   * The cards Morf made for this business, newest first (owner, 2026-11-12: "morf has to make it first then they can add
   * it"): one already on the desktop says so; Add puts one back, live; Forget takes it off the list, never off the desktop.
   */
  readonly made?: {
    readonly cards: readonly MadeCard[];
    readonly placed: ReadonlySet<string>;
    /** False when the board had no room for it. */
    readonly onAdd: (card: MadeCard) => boolean | void;
    readonly onForget: (id: string) => void;
  };
}

export function CustomizePanel(props: CustomizePanelProps) {
  const { tab, onTab, onClose } = props;
  const root = useRef<HTMLElement | null>(null);
  useEffect(() => {
    root.current?.focus();
  }, []);
  useEffect(() => {
    // Escape in a field (a page being renamed, a colour) leaves the field; the next one closes the panel.
    const esc = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.key === 'Escape' && !e.defaultPrevented && !(el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) onClose();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  // A rail of icons when folded (owner, 2026-11-18: the liquid-glass expandable sidebar look); a tab picked there opens it.
  const [expanded, setExpanded] = useState(true);
  const tabs = TABS.filter((t) => !((props.desktop || props.topCard === false) && t.id === 'card'));
  const at = Math.max(0, tabs.findIndex((t) => t.id === tab || (props.desktop && tab === 'card' && t.id === 'look')));
  return (
    <aside className="home-customize" role="dialog" aria-label="Customize Home" ref={root} tabIndex={-1} data-expanded={expanded}>
      <span className="home-customize__surface" aria-hidden="true" />
      <header className="home-customize__head">
        <span className="home-customize__mark" aria-hidden="true"><SlidersHorizontal /></span>
        {expanded ? <div className="home-customize__title"><h2>Customize</h2><small>{props.desktop ? 'Your desktop' : 'Home'}</small></div> : null}
        <button type="button" className="home-customize__fold" aria-expanded={expanded} aria-controls="hc-body" aria-label={expanded ? 'Fold the panel' : 'Open the panel'} onClick={() => setExpanded((e) => !e)}>
          {expanded ? <ArrowRightFromLine aria-hidden="true" /> : <ArrowLeftToLine aria-hidden="true" />}
        </button>
        <button type="button" className="btn btn--sm btn--primary home-customize__done" onClick={onClose}>
          Done
        </button>
      </header>
      <div className="home-customize__tabs" role="tablist" aria-label="Customize" aria-orientation="vertical" style={{ '--hc-at': at } as CSSProperties}>
        <span className="home-customize__light" aria-hidden="true" />
        {tabs.map((t) => {
          const Icon = TAB_ICONS[t.id];
          return (
            <button key={t.id} type="button" role="tab" id={`hc-tab-${t.id}`} aria-selected={tab === t.id} aria-controls="hc-body" aria-label={expanded ? undefined : t.label} onClick={() => { onTab(t.id); setExpanded(true); }}>
              <Icon aria-hidden="true" />
              <span className="home-customize__tab-label">{t.label}</span>
            </button>
          );
        })}
      </div>
      <div className="home-customize__body" id="hc-body" role="tabpanel" aria-labelledby={`hc-tab-${tab}`} hidden={!expanded}>
        {tab === 'look' || (tab === 'card' && props.desktop) ? <LookTab {...props} /> : tab === 'card' ? <HeroSettings value={props.hero} onChange={props.onHero} defaultTitle={props.defaultTitle} parts={props.desktop ? HERO_PARTS.filter((p) => p !== 'chips') : HERO_PARTS} /> : <WidgetsTab {...props} />}
      </div>
    </aside>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children?: ReactNode }) {
  return (
    <section className="home-customize__section">
      <h3>{title}</h3>
      {hint ? <p className="home-customize__hint">{hint}</p> : null}
      {children}
    </section>
  );
}

const MODES: readonly { id: ColorMode; label: string }[] = [{ id: 'light', label: 'Light' }, { id: 'dark', label: 'Dark' }, { id: 'system', label: 'Auto' }];

/** The desktop's Style, light or dark, and its glass: the three things that decide how every card looks, together. */
function DesktopStyle({ look, onLook, mode, onMode, glass }: Required<Pick<CustomizePanelProps, 'look' | 'onLook' | 'mode' | 'onMode' | 'glass'>>) {
  return (
    <>
      <Section title="Style" hint="One complete look for your desktop and every card on it.">
        <div className="home-looks" role="radiogroup" aria-label="Style">
          {HOME_LOOKS.map((option) => (
            <button key={option.id} type="button" role="radio" aria-checked={option.id === look.id} className="home-look" title={option.hint} onClick={() => onLook(option)}>
              <span className="home-look__sample" data-sample={option.id} aria-hidden="true"><i /><i /></span>
              <b>{option.label}</b>
            </button>
          ))}
        </div>
        <p className="home-customize__hint" aria-live="polite">{look.hint}.</p>
      </Section>
      <Section title="Appearance">
        <div className="iw-seg home-customize__modes" role="radiogroup" aria-label="Appearance">
          {MODES.map((option) => (
            <button key={option.id} type="button" role="radio" aria-checked={mode === option.id} aria-pressed={mode === option.id} onClick={() => onMode(option.id)}>{option.label}</button>
          ))}
        </div>
      </Section>
      <Section title="Glass" hint={`What ${look.label}'s cards are made of. Works on every style.`}>
        <GlassControls glass={glass} ownLabel={look.label} />
      </Section>
    </>
  );
}

function LookTab({ theme, onTheme, widgetStyle, onWidgetStyle, font, onFont, fontSize = FONT_SIZE.default, onFontSize, ink, onInk, background, onBackground, card, onCard, onResetCards, desktop, look, onLook, mode, onMode, glass, deskWall = null, onDeskWall, noBackground, colors }: CustomizePanelProps) {
  const customInk = ink !== null && !INK_PRESETS.some((p) => p.color === ink);
  const style = desktop && look && onLook && mode && onMode && glass ? <DesktopStyle look={look} onLook={onLook} mode={mode} onMode={onMode} glass={glass} /> : null;
  const backgrounds = (
    <Section title="Background">
      <div className="home-customize__swatches" role="radiogroup" aria-label="Background">
        {BACKGROUNDS.map((b) => (
          <button key={b.id} type="button" role="radio" aria-checked={deskWall === null && b.id === background} title={b.hint} onClick={() => onBackground(b.id)}>
            <span className={`home-bg-menu__swatch is-${b.id}`} aria-hidden="true" />
            {b.id === 'none' && noBackground ? noBackground : b.label}
          </button>
        ))}
        {/* The top card's wallpapers, behind the whole desktop. */}
        {onDeskWall ? DESKTOP_WALLPAPERS.map((w) => (
          <button key={`wall-${w.id}`} type="button" role="radio" aria-checked={deskWall === w.id} onClick={() => onDeskWall(w.id)}>
            <span className="home-bg-menu__swatch" style={{ background: w.swatch }} aria-hidden="true" />
            {w.label}
          </button>
        )) : null}
      </div>
    </Section>
  );
  const fonts = !desktop ? (
    <Section title="Font" hint="One typeface and size for the whole app.">
      <div className="home-customize__choices home-customize__fonts" role="radiogroup" aria-label="Font">
        {HOME_FONTS.map((f) => (
          <button key={f.id} type="button" role="radio" aria-checked={font === f.id} onClick={() => onFont(f.id)}>
            <b style={f.stack ? { fontFamily: f.stack } : undefined}>{f.label}</b>
          </button>
        ))}
      </div>
      {onFontSize ? (
        <div className="home-customize__text-size">
          <button type="button" className="home-customize__text-step" aria-label="Smaller text" disabled={fontSize <= FONT_SIZE.min} onClick={() => onFontSize(fontSize - FONT_SIZE.step)}>
            <span aria-hidden="true" style={{ fontSize: 11 }}>A</span>
          </button>
          <input type="range" aria-label="Text size" min={FONT_SIZE.min} max={FONT_SIZE.max} step={FONT_SIZE.step} value={fontSize} onChange={(e) => onFontSize(Number(e.target.value))} />
          <button type="button" className="home-customize__text-step" aria-label="Larger text" disabled={fontSize >= FONT_SIZE.max} onClick={() => onFontSize(fontSize + FONT_SIZE.step)}>
            <span aria-hidden="true" style={{ fontSize: 17 }}>A</span>
          </button>
          <output aria-live="polite">{fontSize}%</output>
        </div>
      ) : null}
    </Section>
  ) : (
    <Section title="Font" hint={desktop ? "One typeface for every card on your desktop. Default is the style's own; choosing a style puts it back." : 'One typeface for all of Home. The clock has its own, under Top card.'}>
      {HOME_FONT_GROUPS.map((g) => (
        <div key={g.id} className="home-customize__fontgroup">
          <span className="home-customize__fontgroup-title">{g.label}</span>
          <div className="home-customize__choices home-customize__fonts" role="radiogroup" aria-label={`${g.label} fonts`}>
            {HOME_FONTS.filter((f) => f.group === g.id).map((f) => (
              <button key={f.id} type="button" role="radio" aria-checked={font === f.id} onClick={() => onFont(f.id)}>
                <b style={f.stack ? { fontFamily: f.stack } : undefined}>{f.label}</b>
              </button>
            ))}
          </div>
        </div>
      ))}
    </Section>
  );
  // On the desktop a look is the whole set (owner, 2026-11-11): its background, type and colours come with it. The
  // background can be changed again after (owner, later the same day: "be able to change the background again"), and so
  // can the type (owner, later still: "put back the fonts to choose from").
  if (style) return <>{style}{fonts}{backgrounds}</>;
  return (
    <>
      {backgrounds}
      {colors}
      <Section title="Widget style">
        <div className="home-customize__choices" role="radiogroup" aria-label="Widget style">
          {WIDGET_STYLES.map((s) => (
            <button key={s.id} type="button" role="radio" aria-checked={widgetStyle === s.id} onClick={() => onWidgetStyle(s.id)}>
              <b>{s.label}</b>
              <span>{s.hint}</span>
            </button>
          ))}
        </div>
      </Section>
      {desktop ? null : <Section title="Cards">
        <div className="home-card-style">
          <label className="home-card-style__row">
            <span>Transparency</span>
            <input type="range" min={0} max={100} value={100 - card.opacity} onChange={(e) => onCard({ opacity: 100 - Number(e.target.value) })} />
            <output>{100 - card.opacity}%</output>
          </label>
          <button type="button" className="btn btn--sm btn--ghost home-card-style__reset" onClick={onResetCards}>
            Reset cards
          </button>
        </div>
      </Section>}
      {fonts}
    </>
  );
}

/** Edit Widgets › Text size on the desktop: one slider for every widget's text, saved on this Mac (lib/desktop-view). */
function WidgetTextSize() {
  const { widgetText } = useDesktopView();
  const set = (value: number) => setDesktopView({ widgetText: value });
  return (
    <Section title="Text size" hint="How large the text in your widgets is, on this Mac. The clock and Morf's card keep their own.">
      <div className="home-customize__text-size">
        <button type="button" className="home-customize__text-step" aria-label="Smaller widget text" disabled={widgetText <= WIDGET_TEXT.min} onClick={() => set(widgetText - WIDGET_TEXT.step)}>
          <span aria-hidden="true" style={{ fontSize: 11 }}>A</span>
        </button>
        <input type="range" aria-label="Widget text size" min={WIDGET_TEXT.min} max={WIDGET_TEXT.max} step={WIDGET_TEXT.step} value={widgetText} onChange={(event) => set(Number(event.target.value))} />
        <button type="button" className="home-customize__text-step" aria-label="Larger widget text" disabled={widgetText >= WIDGET_TEXT.max} onClick={() => set(widgetText + WIDGET_TEXT.step)}>
          <span aria-hidden="true" style={{ fontSize: 17 }}>A</span>
        </button>
        <output aria-live="polite">{widgetText}%</output>
      </div>
      {widgetText !== DEFAULT_DESKTOP_VIEW.widgetText ? (
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => set(DEFAULT_DESKTOP_VIEW.widgetText)}>Reset text size</button>
      ) : null}
    </Section>
  );
}

const madeWhen = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  return sameDay ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

/** Folding, as the owner's categories did (owner, 2026-11-10): a header that opens its list. */
function Fold({ id, label, count, open, searching, onToggle, plus, data, children }: { id: string; label: string; count?: number; open: boolean; searching: boolean; onToggle: () => void; plus?: boolean; data?: Record<string, string>; children: ReactNode }) {
  const shown = searching || open;
  return (
    <section className={`home-customize__cat${plus ? ' home-customize__plus' : ''}`} data-open={shown || undefined} {...data}>
      <button type="button" className="home-customize__cat-head" aria-expanded={shown} aria-controls={`hc-cat-${id}`} disabled={searching} onClick={onToggle}>
        {plus ? <span className="home-customize__plus-mark" aria-hidden="true" /> : <span className="home-customize__cat-chevron" aria-hidden="true" />}
        <b>{label}</b>
        {count === undefined ? null : <small>{count}</small>}
      </button>
      {shown ? <div id={`hc-cat-${id}`} className="home-customize__cat-body">{children}</div> : null}
    </section>
  );
}

const CLOCK_TYPES_HINT = 'Pick a clock, then add it. Each clock on your desktop keeps its own; its button changes it later.';

/**
 * The one Clock with every clock it can be (owner, 2026-11-15: "all the different types of clocks are missing"): Digital
 * and Big in any of their typefaces, Analog in any of its faces, Lens, Flip and the disc board (desktop-canvas/glance.ts).
 */
function ClockPicker({ onAdd }: { onAdd: (choice: ClockChoice) => void }) {
  const [choice, setChoice] = useState<ClockChoice>(DEFAULT_CLOCK);
  const typed = choice.style === 'digital' || choice.style === 'big';
  return (
    <div className="home-customize__clock" data-clock-picker="">
      <div className="home-customize__clock-head">
        <strong>Clock</strong>
        <span>{CLOCK_TYPES_HINT}</span>
      </div>
      <div className="home-customize__clock-styles" role="radiogroup" aria-label="Kind of clock">
        {CLOCK_STYLES.map((style) => (
          <button key={style} type="button" role="radio" aria-checked={choice.style === style} data-clock-style={style} onClick={() => setChoice({ ...choice, style })}>
            {CLOCK_STYLE_LABELS[style]}
          </button>
        ))}
      </div>
      {typed ? (
        <label className="home-customize__clock-pick">
          <span>Typeface</span>
          <select value={choice.type} onChange={(e) => setChoice({ ...choice, type: e.target.value as Typeface })}>
            {TYPEFACES.map((t) => <option key={t} value={t}>{TYPEFACE_LABELS[t]}</option>)}
          </select>
        </label>
      ) : choice.style === 'analog' ? (
        <label className="home-customize__clock-pick">
          <span>Face</span>
          <select value={choice.face} onChange={(e) => setChoice({ ...choice, face: e.target.value as AnalogFace })}>
            {ANALOG_FACES.map((f) => <option key={f} value={f}>{ANALOG_FACE_LABELS[f]}</option>)}
          </select>
        </label>
      ) : null}
      <button type="button" className="btn btn--sm btn--primary home-customize__clock-add" data-clock-add={choice.style} aria-label={`Add a ${CLOCK_STYLE_LABELS[choice.style]} clock`} onClick={() => onAdd(choice)}>
        Add clock
      </button>
    </div>
  );
}

/** Customize › Add a website: any address, as a card with the real site in it. */
function AddWebsite({ onAdd }: { onAdd: NonNullable<CustomizePanelProps['onAddWebsite']> }) {
  const [typed, setTyped] = useState('');
  const [said, setSaid] = useState<{ tone: 'added' | 'problem'; text: string } | null>(null);
  return (
    <form
      className="home-customize__website"
      onSubmit={(event) => {
        event.preventDefault();
        const result = onAdd(typed);
        if ('added' in result) { setTyped(''); setSaid({ tone: 'added', text: `${result.added} is on your desktop. Sign in inside the card if it asks.` }); }
        else setSaid({ tone: 'problem', text: result.problem });
      }}
    >
      <label className="sr-only" htmlFor="home-website-address">Website address</label>
      <div className="home-customize__website-row">
        <input
          id="home-website-address"
          className="home-customize__search"
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="example.com"
          value={typed}
          onChange={(event) => { setTyped(event.target.value); setSaid(null); }}
        />
        <button type="submit" className="btn btn--sm btn--primary" disabled={!typed.trim()}>Add</button>
      </div>
      <p className="home-customize__hint" role="status" data-website-said={said?.tone}>
        {said ? said.text : 'Any website, as a card on your desktop. You sign in to it inside the card.'}
      </p>
    </form>
  );
}

function WidgetsTab({ onTab, topCard, layout, onAdd, onAddClock, onAddWebsite, onAddApp, onResetLayout, arrangeHint, desktop, apps, agentWorkspaceCards, made }: CustomizePanelProps) {
  const developerMode = useSettingsSnapshot().settings.general.developerMode;
  const [search, setSearch] = useState('');
  // The widget that found no room, so the click that did nothing says so instead of looking broken.
  const [noRoom, setNoRoom] = useState<WidgetKind | null>(null);
  // Everything that can be put here: on the desktop, every widget Morf can become (the cut apps are not offered there).
  // What is on it already is not offered again (the desktop leaves its Clocks out of `layout`: each keeps its own clock).
  const available = WIDGET_KINDS.filter((k) => (developerMode || !isDeveloperWidget(k)) && (desktop
    ? isMorfWidget(homeId(k))
    : (apps || WIDGET_CATALOG[k].group !== 'apps') && (agentWorkspaceCards || !isAgentWorkspaceWidget(k))) && ((!desktop && k === 'clock') || !layout.some((w) => w.kind === k)));
  const query = search.trim().toLowerCase();
  const matches = (kind: WidgetKind, label: string) => `${label} ${WIDGET_CATALOG[kind].label} ${WIDGET_CATALOG[kind].description}`.toLowerCase().includes(query);
  // The four groups, in the owner's order, each with what is not on the desktop yet.
  const groups = CUSTOMIZE_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => available.includes(i.kind) && matches(i.kind, itemLabel(i))) })).filter((g) => g.items.length > 0);
  // Add a custom widget: every other widget, by what it is.
  const custom = available.filter((k) => !GROUPED_KINDS.has(k) && matches(k, WIDGET_CATALOG[k].label));
  const customGroups = CUSTOM_CATEGORIES.map((c) => ({ ...c, kinds: custom.filter((k) => customCategory(k) === c.id) })).filter((c) => c.kinds.length > 0);
  const searching = query !== '';
  // The owner's own folding. A search shows every group that has a match.
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((now) => { const next = new Set(now); if (!next.delete(id)) next.add(id); return next; });
  // What Morf made, listed only once he has made something; found by search like the rest.
  const madeShown = (made?.cards ?? []).filter((c) => `${c.title} ${c.kind}`.toLowerCase().includes(query));
  const [madeNoRoom, setMadeNoRoom] = useState<string | null>(null);
  const add = (kind: WidgetKind) => setNoRoom(onAdd(kind) === false ? kind : null);
  const addClock = (choice: ClockChoice) => setNoRoom((onAddClock ? onAddClock(choice) : onAdd('clock')) === false ? 'clock' : null);
  const item = (kind: WidgetKind, label: string) => (
    <li key={kind}>
      <button type="button" data-widget-kind={kind} onClick={() => add(kind)}>
        <strong>{label}</strong>
        <span>{WIDGET_CATALOG[kind].description}</span>
        <i aria-hidden="true">+</i>
      </button>
    </li>
  );
  const nothing = !groups.length && !customGroups.length;
  return (
    <>
      <Section title="Arrange" hint={arrangeHint ?? 'Drag a widget to move it, or drag any edge or corner to resize; nearby widgets make room. With a keyboard, focus one and press Alt + arrow keys.'}>
        <button type="button" className="btn btn--sm btn--ghost" onClick={onResetLayout}>
          Reset layout
        </button>
      </Section>
      {desktop ? <WidgetTextSize /> : null}
      <Section title="Add widgets" hint={desktop ? 'Pick one here, or ask Morf for it.' : undefined}>
        <label className="sr-only" htmlFor="home-widget-search">Find widgets</label>
        <input id="home-widget-search" className="home-customize__search" type="search" placeholder="Find widgets and services…" value={search} onChange={event => setSearch(event.target.value)} />
        {searching && nothing && !madeShown.length ? <p className="home-customize__hint">No matching widgets.</p> : null}
        {noRoom && (developerMode || !isDeveloperWidget(noRoom)) ? <p className="home-customize__hint" role="status" data-widget-no-room={noRoom}>No room for {WIDGET_CATALOG[noRoom].label} on this screen. Remove or shrink a widget, then add it again.</p> : null}
        <div className="home-customize__cats">
          {madeShown.length ? (
            <Fold id="made" label="Made by Morf" count={madeShown.length} open={open.has('made')} searching={searching} onToggle={() => toggle('made')} data={{ 'data-made-by-morf': '' }}>
              <ul className="home-customize__made">
                {madeNoRoom ? <li className="home-customize__hint" role="status">No room for it on this screen. Remove or shrink a widget, then add it again.</li> : null}
                {madeShown.map((card) => {
                  const on = made!.placed.has(card.id);
                  return (
                    <li key={card.id} data-made-card={card.id}>
                      <span><strong>{card.title}</strong><small>{card.kind}{card.made ? ` · made ${madeWhen(card.made)}` : ''}</small></span>
                      {on ? <em>On desktop</em> : <button type="button" className="home-customize__made-add" onClick={() => setMadeNoRoom(made!.onAdd(card) === false ? card.id : null)}>Add</button>}
                      <button type="button" className="home-customize__made-forget" aria-label={`Forget ${card.title}`} onClick={() => made!.onForget(card.id)}>Forget</button>
                    </li>
                  );
                })}
              </ul>
            </Fold>
          ) : null}
          {groups.map((group) => (
            <Fold key={group.id} id={group.id} label={group.label} count={group.items.length} open={open.has(group.id)} searching={searching} onToggle={() => toggle(group.id)} data={{ 'data-group': group.id }}>
              {/* ISLX: in the window Home the one clock is the top card's, so Clock opens its settings instead of adding a card. */}
              {group.items.some((i) => i.kind === 'clock') ? (desktop ? <ClockPicker onAdd={addClock} /> : topCard === false ? null : (
                <ul className="home-customize__add">
                  <li>
                    <button type="button" data-widget-kind="clock" onClick={() => onTab('card')}>
                      <strong>Clock</strong>
                      <span>The top card's clock: its kind, face, seconds and size</span>
                      <i aria-hidden="true">→</i>
                    </button>
                  </li>
                </ul>
              )) : null}
              <ul className="home-customize__add">
                {group.items.filter((i: CustomizeItem) => i.kind !== 'clock').map((i) => item(i.kind, itemLabel(i)))}
              </ul>
            </Fold>
          ))}
          {onAddWebsite && !searching ? (
            <Fold id="website" label="Add a website" open={open.has('website')} searching={false} onToggle={() => toggle('website')} plus data={{ 'data-add-website': '' }}>
              <AddWebsite onAdd={onAddWebsite} />
            </Fold>
          ) : null}
          {customGroups.length || onAddApp ? (
            <Fold id="custom" label="Add a custom widget" count={custom.length} open={open.has('custom')} searching={searching} onToggle={() => toggle('custom')} plus data={{ 'data-custom-widgets': '' }}>
              {onAddApp && !searching ? (
                <div className="home-customize__custom" data-custom-group="apps">
                  <h4>Apps</h4>
                  <ul className="home-customize__add">
                    <li>
                      <button type="button" data-add-app onClick={onAddApp}>
                        <strong>Add an app</strong>
                        <span>Any app on this computer, as an icon on Home</span>
                        <i aria-hidden="true">+</i>
                      </button>
                    </li>
                  </ul>
                </div>
              ) : null}
              {customGroups.map((c) => (
                <div key={c.id} className="home-customize__custom" data-custom-group={c.id}>
                  <h4>{c.label}</h4>
                  <ul className="home-customize__add">{c.kinds.map((k) => item(k, WIDGET_CATALOG[k].label))}</ul>
                </div>
              ))}
            </Fold>
          ) : null}
        </div>
      </Section>
    </>
  );
}
