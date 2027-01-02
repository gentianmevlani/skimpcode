import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { AppWindow, MessagesSquare, Settings } from 'lucide-react';
import type { DeskAct } from '../../shared/desk-layer';
import islxLogo from '../../src/assets/skimpcode-wordtype.png';
import { PageBoundary } from '../../src/ui';
import { WorkspaceHostClient, type WorkspaceSnapshot } from '../../src/workspace-product/workspaceClient';
import { AccountProvider } from '../../src/workspace-product/v4/account-sources';
import { usePrefs, type StudioView } from '../../src/workspace-product/v4/desktop';
import { HomePage } from '../../src/workspace-product/v4/home/HomePage';
import { V4_PAGES, errText, type V4Ctx, type V4PageId } from '../../src/workspace-product/v4/model';
import { HOME_VIEW_EVENT } from '../../src/workspace-product/v4/modes/user-library';
import { rememberProject } from '../../src/workspace-product/v4/projects';
import { palette, themeFor } from '../../src/workspace-product/v4/themes';
import { useToast } from '../../src/workspace-product/v4/toast';
import { Icon } from '../../src/workspace-product/v4/ui';
import { useFontSize, useThemeFont } from '../../src/workspace-product/v4/use-theme-font';
import '../../src/workspace-product/v4/v4.css';
import '../../src/workspace-product/v4/v4-live.css';
import '../../src/workspace-product/v4/chat-widgets.css';
import '../../src/workspace-product/v4/conversation.css';
import '../../src/workspace-product/v4/themes.css';
import '../../src/workspace-product/v4/workspace-views.css';
import '../../src/workspace-product/v4/desktop-finish.css';
import '../../src/workspace-product/v4/modes/modes.css';
import '../../src/workspace-product/v4/modes/mission.css';
import '../../src/workspace-product/v4/signatures.css';
import '../../src/workspace-product/v4/blueprint.css';
import './desktop-home.css';

const Stats = lazy(() => import('../../src/workspace-product/v4/modes/Stats').then((m) => ({ default: m.Stats })));
const CreatePage = lazy(() => import('../../src/workspace-product/v4/create').then((m) => ({ default: m.CreatePage })));
const Social = lazy(() => import('../../src/workspace-product/v4/modes/Social').then((m) => ({ default: m.Social })));
const Analytics = lazy(() => import('../../src/workspace-product/v4/modes/Analytics').then((m) => ({ default: m.Analytics })));
const Latest = lazy(() => import('../../src/workspace-product/v4/modes/Latest').then((m) => ({ default: m.Latest })));
const Tools = lazy(() => import('../../src/workspace-product/v4/modes/Tools').then((m) => ({ default: m.Tools })));
const MyBusinessPage = lazy(() => import('../../src/workspace-product/v4/my-business').then((m) => ({ default: m.MyBusinessPage })));

export const DESKTOP_TABS = [
  ['home', 'Home'],
  ['stats', 'Stats'],
  ['canvas', 'Canvas'],
  ['social', 'Social'],
  ['analytics', 'Analytics'],
  ['latest', 'Latest'],
  ['tools', 'Tools'],
  ['business', 'My Business'],
] as const;
export type DesktopTabId = (typeof DESKTOP_TABS)[number][0];

export const DESKTOP_MORE_PAGES: readonly (readonly [V4PageId, string, string])[] = [
  ...V4_PAGES.filter(([id]) => id !== 'home' && id !== 'work' && id !== 'workspaces' && id !== 'create'),
  ['profile', 'Profile', 'Your public profile and activity'],
];

const DESKTOP_TAB_KEY = 'islx.v4.desktop.tab';

export const normalizeDesktopTab = (value: string | null | undefined): DesktopTabId | null => {
  if (value === 'dashboard') return 'home';
  return DESKTOP_TABS.find(([id]) => id === value)?.[0] ?? null;
};

/** Routes V4 page jumps inside Desktop Mode: Canvas and Home switch in-place, while Command and More open the workspace window. */
export function routeDesktopPage(
  selectTab: (tab: DesktopTabId) => void,
  dispatchAct: (act: DeskAct) => void,
  consumePendingViewEvent: () => boolean,
): (page: V4PageId) => void {
  return (page) => {
    if (page === 'create') {
      selectTab('canvas');
      return;
    }
    if (page === 'home') {
      if (consumePendingViewEvent()) return;
      selectTab('home');
      return;
    }
    dispatchAct({ op: 'page', page });
  };
}

/** Moves focus along a row of tabs or down a menu with the arrow keys. */
function arrows(e: KeyboardEvent<HTMLElement>, back: string, forward: string): void {
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('button')];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  const next = e.key === forward ? at + 1 : e.key === back ? at - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : null;
  if (next === null || !items.length) return;
  e.preventDefault();
  items[(next + items.length) % items.length]!.focus();
}

interface DesktopHomeBridge {
  deskReady?(height: number, width: number): void;
  deskAct?(act: DeskAct): void;
  studioView?(view?: StudioView): Promise<StudioView>;
  setDesktopInteractive?(interactive: boolean): void;
  onPointerPoll?(listener: (pt: { x: number; y: number }) => void): () => void;
}

const DESK_HIT_SELECTOR = [
  '[data-canvas-hit="true"]',
  '[role="dialog"]',
  '[role="menu"]',
  '[popover]:popover-open',
  '.home-customize',
  '.v4-menu',
  '.v4-pop',
  '.v4-slash-menu',
  '.modal-backdrop',
  '.toast',
].join(', ');

const isDeskHit = (node: EventTarget | null): boolean =>
  node instanceof Element && node.closest(DESK_HIT_SELECTOR) !== null;

/**
 * Morf-style click-through for the full-screen macOS Desktop Mode window:
 * hovering over a widget, the floating top bar, the composer, or any open menu/drawer arms the window;
 * moving onto bare desktop wallpaper immediately passes clicks and drags straight through to macOS Finder /
 * desktop icons (while keyboard focus inside an already-active field keeps working uninterrupted).
 */
function useDeskClickThrough(root: HTMLElement | null): void {
  useEffect(() => {
    const islx = bridge();
    if (!root || !islx?.setDesktopInteractive) return;
    let sent: boolean | null = null;
    let pointerOver = false;
    let pressed = false;
    let pressEnd: ReturnType<typeof setTimeout> | undefined;

    const sync = () => {
      const dragging = Boolean(root.querySelector('[data-canvas-dragging="true"]'));
      const want = pointerOver || pressed || dragging;
      if (want !== sent) {
        sent = want;
        islx.setDesktopInteractive?.(want);
      }
    };
    const move = (e: MouseEvent) => {
      pointerOver = isDeskHit(e.target);
      sync();
    };
    const down = (e: Event) => {
      if (!isDeskHit(e.target)) return;
      clearTimeout(pressEnd);
      pressed = true;
      pointerOver = true;
      sync();
    };
    const up = () => {
      if (!pressed) return;
      clearTimeout(pressEnd);
      pressEnd = setTimeout(() => {
        pressed = false;
        sync();
      }, 0);
    };
    const away = () => {
      pointerOver = false;
      sync();
    };
    const offPointer = islx.onPointerPoll?.(({ x, y }) => {
      pointerOver = isDeskHit(document.elementFromPoint(x, y));
      sync();
    });

    // Start click-through immediately so bare desktop is clickable on first frame.
    sync();
    window.addEventListener('mousemove', move);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', away);
    return () => {
      offPointer?.();
      clearTimeout(pressEnd);
      window.removeEventListener('mousemove', move);
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', away);
    };
  }, [root]);
}

const bridge = (): DesktopHomeBridge | undefined =>
  (window as unknown as { islx?: DesktopHomeBridge }).islx;

const sendAct = (act: DeskAct) => bridge()?.deskAct?.(act);

/** What a desktop page asks of the shell but only the main window can show, handed over whole. */
export const forwardToStudio = (send: (act: DeskAct) => void): Pick<V4Ctx, 'openMode' | 'draft' | 'modal' | 'openFileIn' | 'openSettings'> => ({
  openMode: (mode) => send({ op: 'mode', mode }),
  draft: (text) => send({ op: 'draft', text }),
  modal: (next) => { if (next) send(next.kind === 'open-file' ? { op: 'page', page: 'work' } : { op: 'modal', modal: next }); },
  openFileIn: async (root, path, line) => send({ op: 'file', root, path, ...(line && { line }) }),
  openSettings: (section) => send({ op: 'page', page: 'settings', ...(section && { section }) }),
});

/**
 * `?surface=desktop-home`: SkimpCode's full-screen, zero-scroll, click-through Desktop Mode shell (like Morf).
 * Sits directly on the macOS desktop layer: bare wallpaper and Finder folders pass clicks straight through, while
 * widgets can be placed freely anywhere on the display. Also hosts every Window-mode tab (Canvas, Social, Analytics,
 * Latest, Tools, My Business) in-place, alongside Command, More, Settings, and Window mode.
 */
export function DesktopHome() {
  const client = useMemo(() => new WorkspaceHostClient(), []);
  const [snap, setSnap] = useState<WorkspaceSnapshot>(() => client.getSnapshot());
  const [selectedCapability, setSelectedCapability] = useState<string | null>(null);
  const [tab, setTab] = useState<DesktopTabId>(() => {
    try {
      return normalizeDesktopTab(localStorage.getItem(DESKTOP_TAB_KEY)) ?? 'home';
    } catch {
      return 'home';
    }
  });
  const pendingViewEvent = useRef(false);
  const moreId = useId();
  const moreMenu = useRef<HTMLDivElement>(null);
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null);
  const [customizeSlot, setCustomizeSlot] = useState<HTMLElement | null>(null);
  useDeskClickThrough(rootEl);
  const [toast, toastBox] = useToast();
  const prefs = usePrefs();
  const { themeType, fontStack } = useThemeFont(prefs.theme);
  const appFontSize = useFontSize();
  const fit = appFontSize / 100;

  const selectTab = useCallback((next: DesktopTabId) => {
    setTab(next);
    try {
      localStorage.setItem(DESKTOP_TAB_KEY, next);
    } catch {
      /* Kept for this visit. */
    }
  }, []);

  const closeMore = useCallback(() => {
    try {
      moreMenu.current?.hidePopover?.();
    } catch {
      /* Already closed or popover API unavailable in test DOM. */
    }
  }, []);

  useEffect(() => {
    bridge()?.deskReady?.(0, 0);
  }, []);

  useEffect(() => {
    const off = client.subscribe(() => setSnap(client.getSnapshot()));
    void client.ensureInitialized();
    return () => {
      off();
    };
  }, [client]);

  useEffect(() => {
    rememberProject(snap.project);
  }, [snap.project]);

  useEffect(() => {
    const onView = (e: Event) => {
      const next = normalizeDesktopTab((e as CustomEvent<string>).detail);
      if (!next) return;
      pendingViewEvent.current = true;
      queueMicrotask(() => {
        pendingViewEvent.current = false;
      });
      selectTab(next);
    };
    window.addEventListener(HOME_VIEW_EVENT, onView);
    return () => window.removeEventListener(HOME_VIEW_EVENT, onView);
  }, [selectTab]);

  const ctx = useMemo<V4Ctx>(() => ({
    client,
    snap,
    go: routeDesktopPage(selectTab, sendAct, () => {
      const was = pendingViewEvent.current;
      pendingViewEvent.current = false;
      return was;
    }),
    ...forwardToStudio(sendAct),
    toast,
    openProject: async (path, missing) => {
      try {
        await client.openProject(path);
        sendAct({ op: 'page', page: 'work' });
        return true;
      } catch (error) {
        if (missing && (error as { code?: unknown }).code === 'PROJECT_NOT_FOUND') missing();
        else toast(`Could not open ${path.split('/').pop() || path}: ${errText(error)}`, 'error');
        return false;
      }
    },
    selectedCapability,
    selectCapability: setSelectedCapability,
  }), [client, snap, toast, selectedCapability, selectTab]);

  const backToWindow = () => {
    const islx = bridge();
    if (islx?.studioView) void islx.studioView('window').catch(() => islx.deskAct?.({ op: 'window' }));
    else islx?.deskAct?.({ op: 'window' });
  };

  const typography = {
    ...palette(themeFor(prefs.theme)),
    '--sans': fontStack,
    '--conversation-font': fontStack,
    '--fit': fit,
    ...(fit !== 1 ? { zoom: fit, height: `calc(100dvh / ${fit})` } : {}),
  } as CSSProperties;

  return (
    <div
      ref={setRootEl}
      className={`v4 desktop-home ${prefs.reduceMotion ? 'v4-reduce-motion' : ''}`}
      data-theme={prefs.theme}
      data-type={themeType ? 'theme' : undefined}
      data-layout="modes"
      data-desktop-tab={tab}
      data-testid="desktop-home"
      style={typography}
    >
      <AccountProvider active>
        <header className="titlebar desktop-home__bar" data-canvas-hit="true">
          <div className="desktop-home__brand">
            <button
              type="button"
              className="desktop-home__logo v4-logo"
              aria-label="SkimpCode, go to Home"
              onClick={() => selectTab('home')}
            >
              <img src={islxLogo} alt="SkimpCode" />
            </button>
            <span className="desktop-home__badge">Desktop</span>
          </div>
          <nav
            className="desktop-home__tabs mc-switch"
            aria-label="Desktop views"
            onKeyDown={(e) => arrows(e, 'ArrowLeft', 'ArrowRight')}
          >
            {DESKTOP_TABS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={tab === id}
                data-testid={`desktop-tab-${id}`}
                onClick={() => selectTab(id)}
              >
                {label}
              </button>
            ))}
          </nav>
          <div className="desktop-home__actions">
            <span ref={setCustomizeSlot} className="desktop-home__slot" />
            <button
              type="button"
              className="desktop-home__btn desktop-home__btn--compact"
              data-testid="desktop-command"
              aria-label="Command"
              title="Command"
              onClick={() => sendAct({ op: 'page', page: 'work' })}
            >
              <MessagesSquare size={15} aria-hidden="true" />
              <span>Command</span>
            </button>
            <button
              type="button"
              className="desktop-home__btn desktop-home__more-btn"
              popoverTarget={moreId}
              aria-haspopup="menu"
              data-testid="desktop-more"
            >
              <span>More</span>
              <Icon name="down" />
            </button>
            <div
              ref={moreMenu}
              id={moreId}
              popover="auto"
              className="mode-tools desktop-home__more-menu"
              role="menu"
              aria-label="More pages"
              onToggle={(e) => {
                if (e.newState === 'open') moreMenu.current?.querySelector<HTMLButtonElement>('button')?.focus();
              }}
              onKeyDown={(e) => arrows(e, 'ArrowUp', 'ArrowDown')}
            >
              {DESKTOP_MORE_PAGES.map(([id, label, detail]) => (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  data-testid={`nav-${id}`}
                  onClick={() => {
                    closeMore();
                    sendAct({ op: 'page', page: id });
                  }}
                >
                  {label}
                  <small>{detail}</small>
                </button>
              ))}
            </div>
            <button
              type="button"
              className="desktop-home__btn desktop-home__btn--compact"
              data-testid="desktop-settings"
              aria-label="Settings"
              title="Settings"
              onClick={() => sendAct({ op: 'page', page: 'settings' })}
            >
              <Settings size={15} aria-hidden="true" />
              <span>Settings</span>
            </button>
            <button
              type="button"
              className="desktop-home__btn desktop-home__btn--compact desktop-home__btn--window"
              data-testid="studio-view"
              aria-label="Window mode"
              title="Back to window (⌃⌥D)"
              onClick={backToWindow}
            >
              <AppWindow size={15} aria-hidden="true" />
              <span>Window mode</span>
            </button>
          </div>
        </header>
        <main className="main desktop-home__body" id="main">
          <PageBoundary key={tab}>
            {tab === 'home' ? (
              <HomePage ctx={ctx} transparentDesktop customizeSlot={customizeSlot} />
            ) : (
              <div className="mc desktop-home__tab-stage" data-desktop-tab={tab} data-canvas-hit="true">
                <Suspense fallback={<p className="mc-none" role="status">Opening…</p>}>
                  {tab === 'stats' ? (
                    <Stats ctx={ctx} />
                  ) : tab === 'canvas' ? (
                    <div className="mc-canvas">
                      <CreatePage key={snap.project.repoPath} ctx={ctx} />
                    </div>
                  ) : tab === 'social' ? (
                    <Social />
                  ) : tab === 'analytics' ? (
                    <Analytics ctx={ctx} />
                  ) : tab === 'latest' ? (
                    <Latest />
                  ) : tab === 'tools' ? (
                    <Tools ctx={ctx} />
                  ) : (
                    <div className="mc-business">
                      <MyBusinessPage inPanel />
                    </div>
                  )}
                </Suspense>
              </div>
            )}
          </PageBoundary>
        </main>
      </AccountProvider>
      {toastBox}
    </div>
  );
}
