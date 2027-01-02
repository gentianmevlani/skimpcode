import { CITIES, cityOf, cityOffset, loadCities, MAX_CITIES, offsetWords, saveCities } from './world-clock';
import './world-clock.css';
import { PreviewContext, usePreview, WidgetPreview } from './WidgetPreview';
import { Palette, X } from 'lucide-react';
import { cardColors, loadColors, saveColors, type ColorBook } from './widget-colors';
import { WidgetColorsPanel } from './WidgetColorsPanel';
import { loadDeskLook, saveDeskLook, type DeskLook } from './desk-look';
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { V4Ctx } from '../model';
import { errText } from '../model';
import { knownProjects, projectOf } from '../projects';
import { Icon, ago } from '../ui';
import { latestPlan, weeklyMultiplier, compactTokens } from '../usage-meter';
import { FreeWidgetGrid } from './free-widget-grid';
import { SIZE_LABELS, type WidgetSize } from './draggable-widget-grid';
import { WidgetResizeHandles } from './WidgetResizeHandles';
import type { Box } from './free-layout';
import {
  DEFAULT_LAYOUT,
  DESKTOP_DEFAULT_LAYOUT,
  WIDGET_CATALOG,
  addDesktopWidget,
  addWidget,
  clampDesktopLayout,
  tidyLayout,
  cycleDesktopSize,
  cycleSize,
  loadDesktopLayout,
  loadLayout,
  moveDesktopWidget,
  moveWidget,
  nudgeDesktopWidget,
  nudgeWidget,
  removeWidget,
  resizeDesktopWidget,
  resizeWidget,
  saveDesktopLayout,
  saveLayout,
  sizeOfWidget,
  feedOf,
  type HomeWidget,
  type WidgetKind,
} from './home-layout';
import { CustomizePanel, type CustomizeTab } from '../../../workspace/morf/apps/desktop/src/components/home-widgets/CustomizePanel';
import { HeroClock } from '../../../workspace/morf/apps/desktop/src/components/home-widgets/HeroClock';
import { HeroBackdrop } from '../../../workspace/morf/apps/desktop/src/components/home-widgets/HeroBackdrop';
import { HeroResizeGrip } from '../../../workspace/morf/apps/desktop/src/components/home-widgets/HeroResizeGrip';
import { ShaderBackground } from '../../../workspace/morf/apps/desktop/src/components/home-widgets/ShaderBackground';
import { NativeMusicPanel } from './NativeMusicPanel';
import { CalendarWidget } from './CalendarWidget';
import { CalendarAgendaWidget, CalendarWeekWidget } from './CalendarVariants';
import { AppsWidget, CalculatorWidget, addApps } from './more-widgets';
import { StoriesWidget } from './public-widgets';
import { MarketsWidget, NewsWidget, VideosWidget } from './PublicFeedWidgets';
import { SocialWidget } from './SocialWidget';
import { backgroundDef, effectiveCardStyle, loadBackground, loadCardStyle, saveBackground, saveCardStyle, type BackgroundId, type CardStyle } from '../../../workspace/morf/apps/desktop/src/lib/home-backgrounds';
import { homeTheme, saveThemeId, themePalette, themeVars, type HomeThemeId, type ThemeWidgetStyle } from '../../../workspace/morf/apps/desktop/src/lib/home-themes';
import { DEFAULT_WIDGET_STYLE, loadWidgetStyle, saveWidgetStyle, studioWidgetStyle, type WidgetStyle } from '../../../workspace/morf/apps/desktop/src/lib/home-widget-style';
import { homeFontStack, loadFontSize, loadHomeFont, saveFontSize, saveHomeFont, type HomeFontId } from '../../../workspace/morf/apps/desktop/src/lib/home-font';
import { loadHeroSqueeze, saveHeroSqueeze } from '../../../workspace/morf/apps/desktop/src/lib/hero-squeeze';
import { DEFAULT_HERO, heroTitle, loadHero, saveHero, type HeroStyle } from '../../../workspace/morf/apps/desktop/src/lib/hero-style';
import { wallpaperDef } from '../../../workspace/morf/apps/desktop/src/lib/hero-wallpapers';
import { themeFor, type ThemeId } from '../themes';
import { shortModelName, useOpenRouterCatalog, usePrefs, type OpenRouterModel } from '../desktop';
import '../../../workspace/morf/apps/desktop/src/home-tokens.css';
import '../../../workspace/morf/apps/desktop/src/home.css';
import '../../../workspace/morf/apps/desktop/src/widgets.css';
import '../../../workspace/morf/apps/desktop/src/components/home-widgets/home-font.css';
import './home.css';
import './charts.css';
import { Bars, CellBar, Donut, Kpi, Pill, Ring, compact, perDay, type Slice, type Tone } from './charts';
import { AccountsPanel, InsightsStrip } from './hero-board';
import { Composer, providerLabel } from '../work';
import { rankModels, type ModelSort } from './usage-insights';
import { BrandMark } from './feed-native';
import { FeedWidget, StackPulseWidget } from './service-widgets';

const greetingAt = (h: number): string => (h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');
const rgb = (hex: string): string => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ');

/** Morf's base colour tokens from the workspace Theme: Morf's "follows the app" theme then matches the rest of Studio. */
function workspaceTokens(themeId: ThemeId): { readonly mode: 'dark' | 'light'; readonly vars: Record<string, string> } {
  const { canvas, chrome, text, accent } = themeFor(themeId);
  const [r, g, b] = rgb(canvas).split(', ').map(Number);
  const mode = 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 128 ? 'dark' : 'light';
  return {
    mode,
    vars: {
      '--stage': canvas, '--stage-rgb': rgb(canvas), '--plate-rgb': rgb(chrome), '--ink-rgb': rgb(text),
      '--hi-rgb': mode === 'dark' ? '255, 255, 255' : '0, 0, 0', '--void-rgb': mode === 'dark' ? '0, 0, 0' : '255, 255, 255',
      '--accent': accent, '--accent-rgb': rgb(accent), '--on-accent': canvas,
    },
  };
}

/**
 * Studio Home: Morf's window Home (apps/desktop/src/components/HomeView.tsx, its window branch) with Morf's own Customize
 * panel, top card, themes, backgrounds, fonts, ink and card styles. The widgets read this Studio's snapshot.
 */
export function HomePage({ ctx, transparentDesktop = false, customizeSlot = null }: {
  readonly ctx: V4Ctx;
  readonly transparentDesktop?: boolean;
  /** Desktop mode: where in the top bar the Customize button goes. */
  readonly customizeSlot?: HTMLElement | null;
}) {
  const { snap } = ctx;
  const now = useNow(30_000);
  const [desktopMaxRows, setDesktopMaxRows] = useState(28);
  const [layout, setLayout] = useState<HomeWidget[]>(() => (transparentDesktop ? loadDesktopLayout() : loadLayout()));
  useEffect(() => {
    if (transparentDesktop) saveDesktopLayout(layout);
    else saveLayout(layout);
  }, [layout, transparentDesktop]);
  useEffect(() => {
    const refresh = () => setLayout(transparentDesktop ? loadDesktopLayout() : loadLayout());
    window.addEventListener('skimp-home-layout', refresh);
    return () => window.removeEventListener('skimp-home-layout', refresh);
  }, [transparentDesktop]);
  useEffect(() => {
    if (!transparentDesktop) return;
    setLayout((l) => (l.some((w) => w.row + w.h > desktopMaxRows) ? clampDesktopLayout(l, desktopMaxRows) : l));
  }, [transparentDesktop, desktopMaxRows]);
  const [customize, setCustomize] = useState<CustomizeTab | null>(null);
  const customizeButton = useRef<HTMLButtonElement>(null);
  const editing = customize !== null;
  // Finished arranging: close any holes removed widgets left (Window Home only; Desktop Mode keeps free 2D placement).
  useEffect(() => { if (!editing && !transparentDesktop) setLayout((l) => tidyLayout(l)); }, [editing, transparentDesktop]);
  const finishEditing = () => {
    setCustomize(null);
    requestAnimationFrame(() => customizeButton.current?.focus({ preventScroll: true }));
  };
  const [background, setBackground] = useState<BackgroundId>(loadBackground);
  useEffect(() => saveBackground(background), [background]);
  const [cardStyle, setCardStyle] = useState<CardStyle>(loadCardStyle);
  useEffect(() => saveCardStyle(cardStyle), [cardStyle]);
  const hasBackground = background !== 'none';
  const card = effectiveCardStyle(cardStyle, hasBackground || transparentDesktop);
  const glass = hasBackground || transparentDesktop || cardStyle.opacity !== null;
  // Studio offers Classic, Ink, Bento and Glass; anything else saved reads as Classic.
  const [widgetStyle, setWidgetStyleState] = useState<WidgetStyle>(() => studioWidgetStyle(loadWidgetStyle()));
  const setWidgetStyle = (id: WidgetStyle | ThemeWidgetStyle) => { const v = studioWidgetStyle(id); setWidgetStyleState(v); saveWidgetStyle(v); };
  const [font, setFontState] = useState<HomeFontId>(loadHomeFont);
  const setFont = (id: HomeFontId) => { setFontState(id); saveHomeFont(id); };
  const fontStack = homeFontStack(font);
  const [fontSize, setFontSizeState] = useState<number>(loadFontSize);
  const setFontSize = (n: number) => { setFontSizeState(n); saveFontSize(n); };
  const [ink, setInkState] = useState<string | null>(null);
  const setInk = (_next: string | null) => setInkState(null);
  const heroRef = useRef<HTMLElement | null>(null);
  const [heroSqueeze, setHeroSqueeze] = useState<number>(loadHeroSqueeze);
  const [themeId, setThemeId] = useState<HomeThemeId>('wholestack');
  const theme = homeTheme(themeId);
  const themeStyle = useMemo(() => themeVars(theme), [theme]);
  const shaderPalette = useMemo(() => themePalette(theme), [theme]);
  const cardVars = { ['--card-alpha' as string]: `${card.opacity}%` };
  const [hero, setHeroState] = useState<HeroStyle>(loadHero);
  const setHero = (h: HeroStyle) => { setHeroState(h); saveHero(h); };
  // A theme is a package: backdrop, how widgets are dressed, the top card's wallpaper and clock; hand-tuned card values go.
  const applyTheme = (id: HomeThemeId) => {
    const next = homeTheme(id);
    setThemeId(id);
    saveThemeId(id);
    setCardStyle({ opacity: null, frost: null, tint: null });
    setInk(null);
    setBackground(next.direction?.shader ?? 'none');
    setWidgetStyle(next.direction?.widgets ?? DEFAULT_WIDGET_STYLE);
    setHero({ ...hero, wallpaper: next.direction?.wallpaper ?? 'none', clock: next.direction?.clock ?? 'digital' });
  };
  // The desktop's background and top card are its own: the window's never cover the Mac's wallpaper.
  const [desk, setDeskState] = useState<DeskLook>(loadDeskLook);
  const setDesk = (patch: Partial<DeskLook>) => { const next = { ...desk, ...patch }; setDeskState(next); saveDeskLook(next); };
  const heroShown = transparentDesktop ? { ...hero, wallpaper: desk.card } : hero;
  const changeHero = (h: HeroStyle) => {
    if (!transparentDesktop) return setHero(h);
    setDesk({ card: h === DEFAULT_HERO ? 'none' : h.wallpaper });
    setHero({ ...h, wallpaper: hero.wallpaper });
  };
  const [colors, setColorsState] = useState<ColorBook>(loadColors);
  const setColors = (next: ColorBook) => { setColorsState(next); saveColors(next); };
  const [colorTarget, setColorTarget] = useState<string | null>(null);
  // Kept per widget, so a card is only drawn again when its colors change.
  const colorOf = useMemo(() => new Map(layout.map((w) => [w.id, cardColors(colors, w.id, cardStyle.opacity === null)])), [colors, layout, cardStyle.opacity]);
  const showPart = (p: HeroStyle['hidden'][number]) => !hero.hidden.includes(p);
  const wall = wallpaperDef(heroShown.wallpaper);
  const showWall = wall.id !== 'none';
  const greeting = greetingAt(now.getHours());
  const workspace = workspaceTokens(usePrefs().theme);

  return (
    <div
      className="morf-home"
      data-mode={workspace.mode}
      data-transparent-desktop={transparentDesktop ? 'true' : undefined}
      style={workspace.vars as CSSProperties}
    >
      <div
        className={`home-shell ${glass ? 'has-glass' : ''} ${transparentDesktop ? 'is-desktop-transparent' : ''} ${editing ? 'is-customizing' : ''} ${theme.direction ? `is-themed is-card-${theme.direction.card} is-figures-${theme.direction.figures} is-labels-${theme.direction.labels}` : ''}`}
        data-home-theme={themeId}
        data-widget-style={widgetStyle}
        data-home-font={fontStack ? font : undefined}
        data-home-ink={ink ? '' : undefined}
        data-home-mode={theme.mode ?? undefined}
        data-home-bg-tone={transparentDesktop ? undefined : backgroundDef(background).tone}
        style={{ ...themeStyle, ...cardVars, ...(fontStack ? { ['--home-font' as string]: fontStack } : {}), ...(ink ? { ['--home-ink' as string]: ink } : {}) }}
      >
        {!transparentDesktop ? <ShaderBackground id={background} palette={shaderPalette} />
          : desk.wall || desk.background !== 'none' ? (
            <div className="desk-bg" aria-hidden="true">
              {desk.wall ? <div className="home-hero"><HeroBackdrop id={desk.wall} wallA={hero.wallA} wallB={hero.wallB} /></div> : <ShaderBackground id={desk.background} palette={shaderPalette} />}
            </div>
          ) : null}
        {customize ? (
          <CustomizePanel
            tab={customize}
            onTab={setCustomize}
            onClose={finishEditing}
            theme={themeId}
            onTheme={applyTheme}
            widgetStyle={widgetStyle}
            onWidgetStyle={setWidgetStyle}
            font={font}
            onFont={setFont}
            fontSize={fontSize}
            onFontSize={setFontSize}
            ink={ink}
            onInk={setInk}
            background={transparentDesktop ? desk.background : background}
            onBackground={transparentDesktop ? (id: BackgroundId) => setDesk({ background: id, wall: null }) : setBackground}
            noBackground={transparentDesktop ? 'Mac wallpaper' : undefined}
            deskWall={transparentDesktop ? desk.wall : undefined}
            onDeskWall={transparentDesktop ? (id: DeskLook['wall']) => setDesk({ wall: id }) : undefined}
            colors={<WidgetColorsPanel book={colors} onBook={setColors} layout={layout} target={layout.some((w) => w.id === colorTarget) ? colorTarget : null} onTarget={setColorTarget} />}
            card={card}
            onCard={(patch) => setCardStyle((c) => ({ ...c, ...patch }))}
            onResetCards={() => setCardStyle({ opacity: null, frost: null, tint: null })}
            hero={heroShown}
            onHero={changeHero}
            defaultTitle={`${greeting}.`}
            layout={layout}
            onAdd={(kind) => setLayout((l) => (transparentDesktop ? addDesktopWidget(l, kind as WidgetKind, desktopMaxRows) : addWidget(l, kind as WidgetKind)))}
            onAddApp={async () => {
              try {
                if ((await addApps()) > 0) setLayout((l) => (transparentDesktop ? addDesktopWidget(l, 'apps', desktopMaxRows) : addWidget(l, 'apps')));
              } catch (err) {
                ctx.toast(errText(err));
              }
            }}
            onResetLayout={() => setLayout(transparentDesktop ? clampDesktopLayout([...DESKTOP_DEFAULT_LAYOUT], desktopMaxRows) : [...DEFAULT_LAYOUT])}
          />
        ) : null}
        {/* Customize sits pinned at the window's top right, above everything that scrolls; on the desktop, in the top bar. */}
        {transparentDesktop ? customizeSlot && createPortal(
          <button ref={customizeButton} type="button" className="desktop-home__btn" aria-haspopup="dialog" aria-expanded={editing} data-testid="home-customize" onClick={() => (editing ? finishEditing() : setCustomize('look'))}>
            Customize
          </button>,
          customizeSlot,
        ) : (
          <div className="home-toolbar">
            <div className="home-widgets__tools">
              <button ref={customizeButton} type="button" className="btn btn--sm" aria-haspopup="dialog" aria-expanded={editing} data-testid="home-customize" onClick={() => setCustomize('look')}>
                Customize
              </button>
            </div>
          </div>
        )}
        <div className="home">
          <div className="home-hero-shell home-rise" style={{ ['--i' as string]: 0 }}>
            <header
              ref={heroRef}
              className={`home-hero has-board ${showWall ? 'has-wall' : ''} ${customize === 'card' ? 'is-setting' : ''}`}
              data-canvas-hit={transparentDesktop && showWall ? 'true' : undefined}
              style={{ ['--hero-dim' as string]: hero.dim, ['--hero-squeeze' as string]: heroSqueeze, ['--clock-size' as string]: hero.clockSize / 100 }}
            >
              {showWall ? <HeroBackdrop id={wall.id} wallA={hero.wallA} wallB={hero.wallB} /> : null}
              <div className="home-hero__main">
                <div className="home-hero__intro" data-canvas-hit={transparentDesktop && editing ? 'true' : undefined}>
                  <HeroClock style={hero.clock} face={hero.clockFace} analogFace={hero.analogFace} seconds={hero.seconds} showDate={showPart('date')} />
                  {showPart('greeting') ? <h1 className="home-hero__title" data-grid-avoid>{hero.title.trim() ? heroTitle(hero.title, null) : `${greeting}.`}</h1> : null}
                  {showPart('lede') ? (
                    <p className="home-hero__lede" data-grid-avoid>
                      {hero.subtitle.trim() || (snap.project.name ? `Working in ${snap.project.name}${snap.project.branch ? ` on ${snap.project.branch}` : ''}.` : 'Open a project to begin.')}
                    </p>
                  ) : null}
                </div>
                {showPart('chips') ? (
                  <div className="home-hero__ask" data-grid-avoid data-canvas-hit={transparentDesktop ? 'true' : undefined}>
                    <Composer
                      key={snap.project.repoPath}
                      ctx={ctx}
                      newThread
                      thread={undefined}
                      modeTitle="Engineering"
                      composerDraft={null}
                      openFile={(path) => void ctx.openFileIn(snap.project.repoPath, path)}
                    />
                  </div>
                ) : null}
              </div>
            </header>
            {transparentDesktop ? null : <HeroResizeGrip card={heroRef} value={heroSqueeze} onChange={setHeroSqueeze} onCommit={saveHeroSqueeze} />}
          </div>

          {transparentDesktop ? null : (
            <div className="home-sectionbar home-sectionbar--widgets home-rise" style={{ ['--i' as string]: 2 }}>
              <h2 className="home-sectionbar__title">{editing ? 'Arrange your home' : 'Your home'}</h2>
            </div>
          )}

          {layout.length === 0 ? (
            <div className="home-widgets__empty" data-canvas-hit={transparentDesktop ? 'true' : undefined}>
              <strong>Your {transparentDesktop ? 'desktop' : 'home'} is empty</strong>
              <span>Add widgets back from Customize, or reset to the default layout.</span>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => setLayout(transparentDesktop ? clampDesktopLayout([...DESKTOP_DEFAULT_LAYOUT], desktopMaxRows) : [...DEFAULT_LAYOUT])}
              >
                Reset layout
              </button>
            </div>
          ) : (
            <FreeWidgetGrid<HomeWidget>
              items={layout}
              onMoveStart={(id) => {
                const original = layout;
                return (col, row) => setLayout(transparentDesktop ? moveDesktopWidget(original, id, col, row, desktopMaxRows) : moveWidget(original, id, col, row));
              }}
              onMoveEnd={() => { if (!transparentDesktop) setLayout((l) => tidyLayout(l)); }}
              cardStyle={(id) => colorOf.get(id)}
              onNudge={(id, dx, dy) => setLayout((l) => (transparentDesktop ? nudgeDesktopWidget(l, id, dx, dy, desktopMaxRows) : nudgeWidget(l, id, dx, dy)))}
              editable={editing}
              dragHeaders={transparentDesktop}
              desktopCanvas={transparentDesktop}
              onMaxRowsChange={transparentDesktop ? setDesktopMaxRows : undefined}
              gap={14}
              radius={transparentDesktop && widgetStyle === 'classic' ? 20 : widgetStyle === 'glass' ? 26 : widgetStyle === 'bento' ? 10 : widgetStyle === 'ink' ? 4 : 18}
              className={`home-widgets ${editing ? 'is-editing' : ''}`}
              renderItem={(item, size, tiny) => (
                <WidgetFrame
                  item={item}
                  compact={tiny}
                  editing={editing}
                  maxRows={transparentDesktop ? desktopMaxRows : undefined}
                  onResize={() => setLayout((l) => (transparentDesktop ? cycleDesktopSize(l, item.id, desktopMaxRows) : cycleSize(l, item.id)))}
                  onStartResize={() => {
                    const original = layout;
                    return (box) => setLayout(transparentDesktop ? resizeDesktopWidget(original, item.id, box, desktopMaxRows) : resizeWidget(original, item.id, box.w, box.h, box));
                  }}
                  onEndResize={() => { if (!transparentDesktop) setLayout((l) => tidyLayout(l)); }}
                  neighbours={layout.filter((w) => w.id !== item.id)}
                  onRemove={() => setLayout((l) => removeWidget(l, item.id))}
                  onColor={() => { setColorTarget(item.id); setCustomize('look'); requestAnimationFrame(() => document.querySelector('.wc')?.scrollIntoView({ block: 'start' })); }}
                >
                  {(expanded) => <Widget kind={item.kind} size={expanded ? 'lg' : size} ctx={ctx} />}
                </WidgetFrame>
              )}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function WidgetFrame({ item, compact, editing, maxRows, neighbours, onResize, onStartResize, onEndResize, onRemove, onColor, children }: {
  item: HomeWidget;
  compact: boolean;
  editing: boolean;
  maxRows?: number;
  onResize: () => void;
  neighbours: readonly Box[];
  onStartResize: () => (box: Box) => void;
  onEndResize: () => void;
  onRemove: () => void;
  onColor: () => void;
  children: (expanded: boolean) => ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const restoreFocus = useRef(false);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const close = () => {
      if (el.matches(':popover-open')) return;
      restoreFocus.current = document.activeElement === document.body || el.contains(document.activeElement);
      el.removeAttribute('popover');
      setExpanded(false);
    };
    el.addEventListener('toggle', close);
    return () => el.removeEventListener('toggle', close);
  }, []);
  useEffect(() => {
    const el = panel.current;
    if ((!compact || editing) && el?.matches(':popover-open')) el.hidePopover();
  }, [compact, editing]);
  const expand = () => {
    if (editing || !panel.current) return;
    panel.current.popover = 'auto';
    panel.current.showPopover();
    setExpanded(true);
  };
  useEffect(() => {
    if (expanded) panel.current?.querySelector('button')?.focus({ preventScroll: true });
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      panel.current?.querySelector<HTMLButtonElement>('.widget-preview')?.focus({ preventScroll: true });
    }
  }, [expanded]);
  return (
    <div tabIndex={-1} className={`home-widget home-widget--${item.kind} ${editing ? 'is-editing' : ''}`}>
      <div ref={panel} className="home-widget-panel" inert={editing || undefined}
        role={expanded ? 'dialog' : undefined} aria-label={expanded ? item.label : undefined}>
        {expanded && <div className="widget-panel-bar">
          <span>{item.label}</span>
          <button type="button" aria-label="Close widget" onClick={() => panel.current?.hidePopover()}><X size={16} /></button>
        </div>}
        <div className="home-widget__body">
          <PreviewContext.Provider value={compact && !expanded ? { kind: item.kind, label: item.label, expand } : null}>
            {children(expanded)}
          </PreviewContext.Provider>
        </div>
      </div>
      {editing ? (
        <div className="home-widget__controls">
          {WIDGET_CATALOG[item.kind].sizes.length > 1 ? (
            <button type="button" data-widget-control className="home-widget__ctl" onClick={onResize} aria-label={`Change the size of ${item.label}`} title={`${item.w} × ${item.h} cells. Click for the next preset size`}>
              {SIZE_LABELS[sizeOfWidget(item)]}
            </button>
          ) : null}
          <button type="button" data-widget-control className="home-widget__ctl" onClick={onColor} aria-label={`Color ${item.label}`} title="Colors">
            <Palette size={13} aria-hidden="true" />
          </button>
          <button type="button" data-widget-control className="home-widget__ctl home-widget__ctl--x" onClick={onRemove} aria-label={`Remove ${item.label}`} title="Remove">
            ×
          </button>
        </div>
      ) : null}
      <button type="button" className="home-widget__grip" data-widget-grip aria-label={`Move ${item.label}`} title="Drag to move, or use the arrow keys"><i /></button>
      <WidgetResizeHandles item={item} neighbours={neighbours} maxRows={maxRows} onStart={onStartResize} onEnd={onEndResize} />
    </div>
  );
}

function Widget({ kind, size, ctx }: { kind: WidgetKind; size: WidgetSize; ctx: V4Ctx }) {
  const preview = usePreview();
  const feed = feedOf(kind);
  if (feed) return <FeedWidget id={feed} size={size} />;
  switch (kind) {
    case 'stack-pulse': return <StackPulseWidget size={size} />;
    case 'threads': return <ThreadsWidget ctx={ctx} size={size} />;
    case 'health': return <HealthWidget ctx={ctx} size={size} />;
    case 'decisions': return <DecisionsWidget ctx={ctx} size={size} />;
    case 'approvals': return <ApprovalsWidget ctx={ctx} size={size} />;
    case 'repo': return <RepoWidget ctx={ctx} size={size} />;
    case 'efficiency': return <EfficiencyWidget ctx={ctx} size={size} />;
    case 'usage': return <UsageWidget ctx={ctx} />;
    case 'projects': return <ProjectsWidget ctx={ctx} />;
    case 'date': return <DateWidget />;
    case 'focus-timer': return <FocusTimerWidget />;
    case 'world-clock': return <WorldClockWidget />;
    case 'notes': return <NotesWidget />;
    case 'calculator': return <CalculatorWidget />;
    case 'calendar': return <CalendarWidget size={size} />;
    case 'calendar-agenda': return <CalendarAgendaWidget />;
    case 'calendar-week': return <CalendarWeekWidget />;
    case 'spotify': case 'music': return <>
      <div className={preview ? 'widget-player is-compact' : 'widget-player'}><NativeMusicPanel /></div>
      {preview && <WidgetPreview value="Open player" detail="Play music" text />}
    </>;
    case 'hackertube': return <VideosWidget size={size} />;
    case 'news': return <NewsWidget size={size} />;
    case 'ai-news': return <NewsWidget size={size} variant="ai" />;
    case 'hackathons': return <StoriesWidget id="hackathons" title="Hackathons" size={size} />;
    case 'bounties': return <StoriesWidget id="bounties" title="Bug bounties" size={size} />;
    case 'markets': return <MarketsWidget size={size} />;
    case 'social-x': return <SocialWidget network="x" />;
    case 'social-reddit': return <SocialWidget network="reddit" />;
    case 'social-linkedin': return <SocialWidget network="linkedin" />;
    case 'apps': return <AppsWidget />;
    case 'accounts': return <AccountsPanel threads={ctx.snap.conversations} />;
    case 'insights': return preview ? <InsightsStrip threads={ctx.snap.conversations} /> : <W title="Usage insights" icon="bolt" tone="c2"><InsightsStrip threads={ctx.snap.conversations} /></W>;
    case 'open-models': return <ModelsWidget weights="open" size={size} />;
    case 'frontier-models': return <ModelsWidget weights="frontier" size={size} />;
  }
}

function W({ title, icon, brand, tone = 'c1', meta, live, action, children }: {
  title: string;
  icon?: string;
  /** A company's official mark in place of the icon (BRAND_LOGOS key). */
  brand?: string;
  tone?: Tone;
  meta?: ReactNode;
  live?: boolean;
  action?: { label: string; onClick: () => void };
  children: ReactNode;
}) {
  return (
    <section className="hw">
      <header className="hw__head">
        <h2>
          {brand ? <BrandMark brand={brand} /> : icon ? <span className="hw__glyph" data-tone={tone}><Icon name={icon} /></span> : null}
          {title}
          {live ? <span className="hw__live" title="Live" /> : null}
        </h2>
        {meta ? <span className="hw__meta">{meta}</span> : null}
        {action ? <button type="button" className="hw__action" onClick={action.onClick}>{action.label} →</button> : null}
      </header>
      <div className="hw__body">{children}</div>
    </section>
  );
}

const big = (size: WidgetSize) => size !== 'sm';
const rows = (size: WidgetSize, small: number, large: number) => (size === 'sm' || size === 'wide' ? small : large);

/* ---------------- Studio widgets ---------------- */

function ThreadsWidget({ ctx, size }: { ctx: V4Ctx; size: WidgetSize }) {
  const root = ctx.snap.project.repoPath;
  const all = ctx.snap.conversations.filter((c) => !c.archivedAt);
  const threads = useMemo(() => all.slice().sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : -1)), [all]);
  const days = useMemo(() => perDay(all.map((c) => c.updatedAt), 14), [all]);
  const week = days.slice(-7).reduce((n, d) => n + d.v, 0);
  const prev = days.slice(0, 7).reduce((n, d) => n + d.v, 0);
  const projects = new Set(all.map((c) => projectOf(c, root))).size;
  if (usePreview()) return <WidgetPreview value={all.length} detail={all.length === 1 ? 'conversation' : 'conversations'}
    readings={[{ label: 'This week', value: week }, { label: 'Projects', value: projects }]} trend={days.map(d => d.v)} />;
  const open = async (path: string, id: string) => {
    try {
      if (path !== root) await ctx.openProject(path);
      await ctx.client.switchConversation(id);
      ctx.go('work');
    } catch (err) {
      ctx.toast(errText(err));
    }
  };
  return (
    <W title="Project memory" icon="orbit" tone="c3" meta={`${all.length} threads`} action={{ label: 'Work', onClick: () => ctx.go('work') }}>
      {all.length === 0 ? <p className="ck-note">No conversations yet. Start one from Work and its memory builds here.</p> : (
        <>
          <div className="ck-kpis">
            <Kpi label="This week" value={week} delta={prev ? ((week - prev) / prev) * 100 : null} tone="c3" />
            <Kpi label="Threads" value={all.length} sub={`${projects} project${projects === 1 ? '' : 's'}`} />
          </div>
          {big(size) ? <Bars data={days} tone="c3" label="Threads active per day, last 14 days" height={size === 'wide' ? 56 : 78} highlightLast /> : null}
          {size !== 'sm' ? (
            <table className="ck-table">
              <thead><tr><th>Thread</th><th style={{ width: 72 }} className="is-num">Updated</th></tr></thead>
              <tbody>
                {threads.slice(0, rows(size, 3, 8)).map((c) => {
                  const p = projectOf(c, root);
                  return (
                    <tr key={c.conversationId} data-click onClick={() => void open(p, c.conversationId)}>
                      <td className="is-title"><b>{c.title || 'Untitled thread'}</b><small>{p.split(/[\\/]/).pop()} · {providerLabel(c.providerId)}</small></td>
                      <td className="is-num">{ago(c.updatedAt)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : null}
        </>
      )}
    </W>
  );
}

function ProjectsWidget({ ctx }: { ctx: V4Ctx }) {
  const root = ctx.snap.project.repoPath;
  const projects = useMemo(() => knownProjects(), [root]);
  if (usePreview()) return <WidgetPreview value={ctx.snap.project.name || 'Open project'} detail={projects.length + ' recent'} text />;
  const threadsOf = (path: string) => ctx.snap.conversations.filter((c) => projectOf(c, root) === path).length;
  const max = Math.max(1, ...projects.map((p) => threadsOf(p.repoPath)));
  return (
    <W title="Workspaces" icon="folder" tone="c2" meta={`${projects.length} known`} action={{ label: 'All', onClick: () => ctx.go('workspaces') }}>
      {projects.length === 0 ? <p className="ck-note">Open a folder to see it here.</p> : (
        <table className="ck-table">
          <thead><tr><th>Project</th><th style={{ width: 92 }}>Branch</th><th style={{ width: 84 }} className="is-num">Threads</th></tr></thead>
          <tbody>
            {projects.slice(0, 8).map((p) => (
              <tr key={p.repoPath} data-click onClick={() => (p.repoPath === root ? ctx.go('work') : void ctx.openProject(p.repoPath))}>
                <td className="is-title"><b>{p.name} {p.repoPath === root ? <Pill tone="ok">open</Pill> : null}</b><small>{ago(p.lastOpened)}</small></td>
                <td><span className="ck-mono">{p.branch || '—'}</span></td>
                <td className="is-num"><CellBar v={threadsOf(p.repoPath)} max={max} tone="c2">{threadsOf(p.repoPath)}</CellBar></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </W>
  );
}

function ApprovalsWidget({ ctx, size }: { ctx: V4Ctx; size: WidgetSize }) {
  const pending = ctx.snap.pendingApprovals;
  const history = ctx.snap.approvalHistory;
  const count = (s: string) => history.filter((a) => a.status === s).length;
  const slices: Slice[] = [
    { key: 'ok', label: 'Approved', v: count('APPROVED'), tone: 'up' },
    { key: 'no', label: 'Rejected', v: count('REJECTED'), tone: 'down' },
    { key: 'exp', label: 'Expired', v: count('EXPIRED'), tone: 'muted' },
    { key: 'wait', label: 'Waiting', v: pending.length, tone: 'warn' },
  ];
  if (usePreview()) return <WidgetPreview value={pending.length} detail={pending.length ? 'Awaiting approval' : 'Nothing pending'}
    readings={slices.slice(0, 3).map(s => ({ label: s.label, value: s.v }))} />;
  const list = pending.length ? pending : history.slice(-6).reverse();
  return (
    <W title="Govern" icon="shield" tone={pending.length ? 'warn' : 'up'} meta={pending.length ? `${pending.length} waiting` : 'All clear'} live={pending.length > 0} action={{ label: 'Authority', onClick: () => ctx.go('authority') }}>
      <Donut slices={slices} center={pending.length || history.length} sub={pending.length ? 'waiting' : 'decided'} size={size === 'sm' ? 78 : 96} />
      {size !== 'sm' && list.length ? (
        <table className="ck-table">
          <thead><tr><th>Request</th><th style={{ width: 86 }}>Status</th></tr></thead>
          <tbody>
            {list.slice(0, rows(size, 3, 7)).map((a) => (
              <tr key={a.approvalId} data-click onClick={() => ctx.go('authority')}>
                <td className="is-title"><b>{a.title}</b><small>{a.affectedResource ?? a.capabilityKey} · {a.requiredScope}</small></td>
                <td><Pill tone={a.status === 'APPROVED' ? 'ok' : a.status === 'REJECTED' ? 'bad' : a.status === 'PENDING' ? 'warn' : 'muted'}>{a.status.toLowerCase()}</Pill></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </W>
  );
}

function UsageWidget({ ctx }: { ctx: V4Ctx }) {
  const threads = ctx.snap.conversations;
  const providers = [...new Set(threads.map((t) => t.providerId))];
  const plans = providers.map((p) => latestPlan(threads, p)).filter((p): p is NonNullable<typeof p> => !!p);
  if (usePreview()) {
    const top = plans.flatMap(p => p.limits.map(l => ({ ...l, provider: providerLabel(p.providerId) }))).sort((a,b) => b.usedPercent - a.usedPercent)[0];
    return top ? <WidgetPreview value={top.usedPercent + '%'} detail={top.provider + (top.windowMinutes >= 10080 ? ' · weekly' : ' · ' + Math.round(top.windowMinutes / 60) + 'h')} ratio={top.usedPercent / 100} />
      : <WidgetPreview value="No readings yet" text />;
  }
  const x = weeklyMultiplier(threads);
  const tone = (u: number): Tone => (u >= 95 ? 'down' : u >= 80 ? 'warn' : 'c2');
  return (
    <W title="Plan usage" icon="chart" tone="c2" meta={x ? `${x.toFixed(1)}× via SkimpCode` : undefined}>
      {plans.length === 0 ? <p className="ck-note">No plan reading yet. It shows after an agent turn.</p> : plans.map((plan) => (
        <div key={plan.providerId} className="hw-usage">
          <span className="ck-section"><span>{providerLabel(plan.providerId)}{plan.plan ? ` · ${plan.plan}` : ''}</span></span>
          <div className="hw-usage__rings">
            {plan.limits.map((l) => (
              <div key={l.windowMinutes} className="hw-usage__ring">
                <Ring ratio={l.usedPercent / 100} tone={tone(l.usedPercent)} size={78}>
                  <strong className="hw-usage__pct">{l.usedPercent}<small>%</small></strong>
                </Ring>
                <small>{l.windowMinutes >= 10080 ? 'Weekly' : `${Math.round(l.windowMinutes / 60)}-hour`} window</small>
              </div>
            ))}
          </div>
        </div>
      ))}
    </W>
  );
}

const TIER_LABEL: Record<string, string> = { zero_token_wasm: 'Zero-token', fast_islx: 'Fast', frontier: 'Frontier' };
const TIER_TONE: Record<string, Tone> = { zero_token_wasm: 'c2', fast_islx: 'c1', frontier: 'c3' };

function EfficiencyWidget({ ctx, size }: { ctx: V4Ctx; size: WidgetSize }) {
  const e = ctx.snap.economics;
  if (usePreview()) return <WidgetPreview value={Math.round(e.autonomousReuseRate * 100) + '%'} detail={'Reuse · ' + e.totalRuns + ' runs'} ratio={e.autonomousReuseRate} />;
  const tiers = Object.entries(e.byTier ?? {}) as [string, { count: number; tokensUsed: number; avgLatencyMs: number }][];
  return (
    <W title="Efficiency" icon="bolt" tone="c4" meta={e.totalInferenceUsd == null ? 'Cost unknown' : e.totalInferenceUsd > 0 && e.totalInferenceUsd < 0.01 ? '<$0.01 reported' : `$${e.totalInferenceUsd.toFixed(2)} reported`} action={{ label: 'Details', onClick: () => ctx.go('insights') }}>
      <div className="ck-row">
        <Ring ratio={e.autonomousReuseRate} tone="c4" size={size === 'sm' ? 70 : 88}>
          <strong className="hw-usage__pct">{Math.round(e.autonomousReuseRate * 100)}<small>%</small></strong>
          <small className="hw-ring-sub">reuse</small>
        </Ring>
        <div className="ck-kpis" style={{ flex: 1 }}>
          <Kpi label="Runs" value={e.totalRuns.toLocaleString()} />
          <Kpi label="Tokens" value={compactTokens(e.totalTokensUsed)} />
          {size !== 'sm' ? <Kpi label="Receipts" value={e.verifiedReceiptsCount} tone="up" /> : null}
        </div>
      </div>
      {size !== 'sm' && tiers.some(([, t]) => t.count) ? (
        <table className="ck-table">
          <thead><tr><th>Model tier</th><th className="is-num" style={{ width: 92 }}>Runs</th><th className="is-num" style={{ width: 70 }}>Latency</th></tr></thead>
          <tbody>
            {tiers.map(([id, t]) => (
              <tr key={id}>
                <td><Pill tone="muted">{TIER_LABEL[id] ?? id}</Pill></td>
                <td className="is-num"><CellBar v={t.count} max={Math.max(1, ...tiers.map(([, x]) => x.count))} tone={TIER_TONE[id] ?? 'c1'}>{t.count}</CellBar></td>
                <td className="is-num ck-mono">{t.avgLatencyMs ? `${Math.round(t.avgLatencyMs)}ms` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </W>
  );
}

const usd = (n: number | null) => (n === null ? '—' : n === 0 ? 'Free' : `$${n < 1 ? n.toFixed(2) : n.toFixed(n < 10 ? 1 : 0)}`);

/** A 0-100 score, or an Elo shifted onto 0-500, as a bar in the widget's tone; a dash when the catalog has none. */
function ScoreCell({ v, floor = 0, span = 100, tone }: { v: number | null | undefined; floor?: number; span?: number; tone: Tone }) {
  return <td className="is-num">{v == null ? '—' : <CellBar v={Math.max(0, v - floor)} max={span} tone={tone}>{v}</CellBar>}</td>;
}

/**
 * Open-weight or frontier (closed) models from OpenRouter's catalog, smartest or newest first. OpenRouter carries
 * Artificial Analysis indexes and Design Arena coding Elo; it has no SWE-bench, so neither does this.
 */
function ModelsWidget({ weights, size }: { weights: 'open' | 'frontier'; size: WidgetSize }) {
  const { models, error } = useOpenRouterCatalog(true);
  const [sort, setSort] = useState<ModelSort>('smart');
  const list = useMemo(() => rankModels(models ?? [], sort, weights), [models, sort, weights]);
  if (usePreview()) {
    const top = list[0];
    const score = (m: OpenRouterModel) => sort === 'smart' ? m.bench?.intelligence ?? '—'
      : m.created ? ago(new Date(m.created).toISOString()) : '—';
    return <WidgetPreview text value={top ? shortModelName(top, top.id) : error ? 'Unavailable' : models ? 'No models' : 'Loading…'}
      detail={top && (sort === 'smart' ? 'Intel ' : 'Newest · ') + score(top)}
      readings={list.slice(1, 6).map(m => ({ label: shortModelName(m, m.id), value: score(m) }))} />;
  }
  const shown = list.slice(0, rows(size, 5, 10));
  const narrow = size === 'tall' || size === 'sm';
  const roomy = size === 'xl';
  const tone: Tone = weights === 'open' ? 'c3' : 'c1';
  const eng = (m: OpenRouterModel) => m.bench?.domains[4];
  return (
    <W
      title={weights === 'open' ? 'Open-weight models' : 'Frontier models'}
      icon="chart"
      tone={tone}
      meta={models ? `${sort === 'smart' ? 'Smartest' : 'Newest'} of ${list.length}` : error ? 'Catalog unavailable' : 'Loading…'}
      action={{ label: sort === 'smart' ? 'Newest' : 'Smartest', onClick: () => setSort((s) => (s === 'smart' ? 'new' : 'smart')) }}
    >
      {shown.length ? (
        <table className="ck-table">
          <thead>
            <tr>
              <th className="is-rank">#</th>
              <th>Model</th>
              <th className="is-num" style={{ width: 84 }} title="Artificial Analysis intelligence index (0-100)">Intel</th>
              {roomy ? <th className="is-num" style={{ width: 84 }} title="Artificial Analysis engineering index (0-100)">Eng</th> : null}
              {narrow ? null : <th className="is-num" style={{ width: 92 }} title="Design Arena coding Elo">Code Elo</th>}
              {narrow ? null : <th className="is-num" style={{ width: 104 }} title="US dollars per million input / output tokens">In / Out</th>}
            </tr>
          </thead>
          <tbody>
            {shown.map((m, i) => (
              <tr key={m.id}>
                <td className="is-rank">{i + 1}</td>
                <td className="is-title">
                  <b title={m.id}>{shortModelName(m, m.id)}</b>
                  <small>{m.provider}{m.created ? ` · ${ago(new Date(m.created).toISOString())}` : ''}</small>
                </td>
                <ScoreCell v={m.bench?.intelligence} tone={tone} />
                {roomy ? <ScoreCell v={eng(m)} tone="c4" /> : null}
                {/* ponytail: fixed 1000-1500 Elo window for the bar; widen if arena ratings drift outside it. */}
                {narrow ? null : <ScoreCell v={m.bench?.codeElo} floor={1000} span={500} tone="c2" />}
                {narrow ? null : <td className="is-num ck-mono">{usd(m.promptUsdPerM)} / {usd(m.completionUsdPerM)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="ck-note">{error ? 'OpenRouter’s catalog is unavailable right now.' : models ? 'No scored models in the catalog yet.' : 'Loading the catalog…'}</p>
      )}
    </W>
  );
}

function HealthWidget({ ctx, size }: { ctx: V4Ctx; size: WidgetSize }) {
  const { sentinel, latestVibecheckReport: v } = ctx.snap;
  const sev = (s: string) => v?.securityFindings.filter((f) => f.severity === s).length ?? 0;
  if (usePreview()) return <WidgetPreview value={v ? v.securityFindings.length + ' findings' : 'No scan yet'} detail={sentinel.valid ? 'Sentinel valid' : 'Check Sentinel'} text />;
  const decision = v?.decision;
  return (
    <W title="Project health" icon="checkcircle" tone={decision === 'NO_SHIP' ? 'down' : decision === 'SHIP' ? 'up' : 'warn'} action={{ label: 'Authority', onClick: () => ctx.go('authority') }}
      meta={v ? `checked ${ago(v.checkedAt)}` : undefined}>
      <div className="ck-row" style={{ gap: 6, flexWrap: 'wrap' }}>
        <Pill tone={sentinel.valid ? 'ok' : 'warn'}>Sentinel {sentinel.valid ? 'valid' : sentinel.code || 'not valid'}</Pill>
        {v ? <Pill tone={decision === 'SHIP' ? 'ok' : decision === 'NO_SHIP' ? 'bad' : 'warn'}>Vibecheck {decision!.replace(/_/g, ' ').toLowerCase()}</Pill> : null}
      </div>
      {v ? (
        <>
          <Donut
            size={size === 'sm' ? 76 : 96}
            center={v.securityFindings.length}
            sub="findings"
            slices={[
              { key: 'c', label: 'Critical', v: sev('CRITICAL'), tone: 'c5' },
              { key: 'h', label: 'High', v: sev('HIGH'), tone: 'down' },
              { key: 'm', label: 'Medium', v: sev('MEDIUM'), tone: 'warn' },
              { key: 'l', label: 'Low', v: sev('LOW'), tone: 'c1' },
            ]}
          />
          {size !== 'sm' ? (
            <div className="ck-kpis">
              <Kpi label="Files" value={compact(v.filesIndexed)} />
              <Kpi label="Routes" value={v.routesCount} />
              <Kpi label="Models" value={v.modelsCount} />
            </div>
          ) : null}
        </>
      ) : <p className="ck-note">No Vibecheck run yet for this project.</p>}
    </W>
  );
}

function DecisionsWidget({ ctx, size }: { ctx: V4Ctx; size: WidgetSize }) {
  const all = ctx.snap.timeline.events;
  const events = all.slice(-12).reverse();
  const days = useMemo(() => perDay(all.map((e) => e.timestamp), 14), [all]);
  if (usePreview()) return <WidgetPreview value={all.length} detail="Ledger events" trend={days.map(d => d.v)} />;
  return (
    <W title="Decisions" icon="git" tone="c1" meta={`${all.length} on ledger`} live={all.length > 0} action={{ label: 'Run history', onClick: () => ctx.go('insights') }}>
      {all.length === 0 ? <p className="ck-note">Nothing on the ledger yet.</p> : (
        <>
          {size !== 'sm' ? <Bars data={days} tone="c1" label="Ledger events per day, last 14 days" height={size === 'wide' ? 52 : 70} highlightLast /> : null}
          <table className="ck-table">
            <thead><tr><th style={{ width: 46 }}>#</th><th>Transition</th>{size === 'xl' || size === 'lg' ? <th style={{ width: 90 }}>Actor</th> : null}<th className="is-num" style={{ width: 62 }}>When</th></tr></thead>
            <tbody>
              {events.slice(0, rows(size, 4, 9)).map((e) => (
                <tr key={e.seq}>
                  <td className="ck-mono">{e.seq}</td>
                  <td className="is-title"><b>{e.transitionType.replace(/[_.]/g, ' ')}</b><small>{e.authorityScope}</small></td>
                  {size === 'xl' || size === 'lg' ? <td>{e.actor}</td> : null}
                  <td className="is-num">{ago(e.timestamp)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </W>
  );
}

function RepoWidget({ ctx, size }: { ctx: V4Ctx; size: WidgetSize }) {
  const v = ctx.snap.latestVibecheckReport;
  const worst = v ? [...v.securityFindings].sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity)) : [];
  if (usePreview()) return <WidgetPreview text={!v} value={v ? worst.length : 'No scan yet'} detail={worst[0]?.severity.toLowerCase()} />;
  const byRule = new Map<string, number>();
  for (const f of worst) byRule.set(f.ruleId, (byRule.get(f.ruleId) ?? 0) + 1);
  const rules = [...byRule.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  return (
    <W title="Repo findings" icon="code" tone="c5" meta={v ? `${worst.length} open` : undefined}>
      {!v ? <p className="ck-note">Run Vibecheck to see findings here.</p> : worst.length === 0 ? (
        <div className="ck-hero"><div><strong style={{ color: 'var(--c-up)' }}>0</strong><small>No findings. {v.regressionSummary}</small></div></div>
      ) : (
        <>
          {size !== 'sm' && rules.length > 1 ? (
            <div className="hw-rules">
              {rules.map(([rule, n]) => (
                <div key={rule}><span className="ck-mono">{rule}</span><CellBar v={n} max={rules[0]![1]} tone="c5">{n}</CellBar></div>
              ))}
            </div>
          ) : null}
          <table className="ck-table">
            <thead><tr><th style={{ width: 78 }}>Severity</th><th>Finding</th></tr></thead>
            <tbody>
              {worst.slice(0, rows(size, 3, 8)).map((f, i) => (
                <tr key={i} data-click onClick={() => void ctx.openFileIn(ctx.snap.project.repoPath, f.path)}>
                  <td><Pill tone={f.severity === 'CRITICAL' || f.severity === 'HIGH' ? 'bad' : f.severity === 'MEDIUM' ? 'warn' : 'info'}>{f.severity.toLowerCase()}</Pill></td>
                  <td className="is-title"><b>{f.message}</b><small>{f.path}</small></td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </W>
  );
}

const SEVERITY = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] as const;

/* ---------------- Glance widgets ---------------- */

function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

function DateWidget() {
  const now = useNow(60_000);
  if (usePreview()) return <WidgetPreview value={now.toLocaleDateString([], { month: 'short', day: 'numeric' })} detail={now.toLocaleDateString([], { weekday: 'long' })} />;
  return (
    <div className="hw hw-center">
      <small className="hw-accent">{now.toLocaleDateString([], { weekday: 'long' })}</small>
      <div className="hw-clock hw-clock--day">{now.getDate()}</div>
      <small className="home-muted">{now.toLocaleDateString([], { month: 'long', year: 'numeric' })}</small>
    </div>
  );
}

const FOCUS_KEY = 'islx.v4.home.focus';

function FocusTimerWidget() {
  const [end, setEnd] = useState<number | null>(() => Number(localStorage.getItem(FOCUS_KEY)) || null);
  const now = useNow().getTime();
  const left = end ? Math.max(0, end - now) : 0;
  const start = (min: number | null) => {
    const next = min ? Date.now() + min * 60_000 : null;
    setEnd(next);
    if (next) localStorage.setItem(FOCUS_KEY, String(next));
    else localStorage.removeItem(FOCUS_KEY);
  };
  const mm = Math.floor(left / 60_000);
  if (usePreview()) return <WidgetPreview value={end ? (left ? mm + ':' + String(Math.floor(left % 60000 / 1000)).padStart(2, '0') : 'Done') : 'Start timer'} detail={end ? 'Focus session' : '15–60 min'} text={!end} />;
  const ss = Math.floor((left % 60_000) / 1000);
  return (
    <div className="hw hw-center">
      <div className="hw-clock">{end ? `${mm}:${String(ss).padStart(2, '0')}` : 'Focus'}</div>
      <div className="hw-chips">
        {end ? <button type="button" onClick={() => start(null)}>{left ? 'Stop' : 'Done'}</button> : [15, 25, 45, 60].map((m) => (
          <button key={m} type="button" onClick={() => start(m)}>{m}m</button>
        ))}
      </div>
    </div>
  );
}

const NOTES_KEY = 'islx.v4.home.notes';

function NotesWidget() {
  const [text, setText] = useState(() => localStorage.getItem(NOTES_KEY) ?? '');
  if (usePreview()) return <WidgetPreview value={text.trim() || 'Write a note'} text />;
  return (
    <W title="Notes">
      <textarea
        className="hw-notes"
        value={text}
        placeholder="Type anything…"
        aria-label="Notes"
        onChange={(e) => {
          setText(e.target.value);
          try { localStorage.setItem(NOTES_KEY, e.target.value); } catch { /* storage full: kept for this session */ }
        }}
      />
    </W>
  );
}

function WorldClockWidget() {
  const now = useNow(10_000);
  const [zones, setZones] = useState(loadCities);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(true);
  const time = (timeZone: string) => now.toLocaleTimeString([], { timeZone, hour: 'numeric', minute: '2-digit' });
  if (usePreview()) return <WidgetPreview value={time(zones[0]!)} detail={cityOf(zones[0]!)?.name} />;
  const change = (next: string[]) => {
    setZones(next);
    setSaved(saveCities(next));
  };
  return <W title="World clock" action={{ label: editing ? 'Done' : 'Edit cities', onClick: () => setEditing(!editing) }}>
    <div className="hw-zones">
      {editing ? Array.from({ length: MAX_CITIES }, (_, i) => (
        <select key={i} aria-label={`City ${i + 1}`} value={zones[i] ?? ''} disabled={i > zones.length}
          onChange={e => {
            const next = [...zones];
            next[i] = e.target.value;
            change(next.filter(Boolean));
          }}>
          <option value="" disabled={zones.length === 1 && i === 0}>{zones[i] ? 'Remove city' : 'Add city'}</option>
          {CITIES.map(({ zone, name }) => <option key={zone} value={zone} disabled={zones.includes(zone) && zone !== zones[i]}>{name}</option>)}
        </select>
      )) : zones.map(zone => <div key={zone}>
        <span>{cityOf(zone)?.name}</span>
        <small className="home-muted">{offsetWords(cityOffset(now, zone))}</small>
        <strong>{time(zone)}</strong>
      </div>)}
      {!saved && <small role="alert">Cities could not be saved on this device.</small>}
    </div>
  </W>;
}
