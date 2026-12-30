import { useAgentNotifications } from './v4/agent-notify';
import { useAgentSessions } from './v4/agent-session';
import { useHookNotice } from './v4/hooks-panel';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PageBoundary } from '../ui';
export type { V4Ctx, V4PageId } from './v4/model';
import { WorkspaceHostClient, type WorkspaceSnapshot, type WorkspaceSurfaceId } from './workspaceClient';
import { ViewHeader } from './v4/workspace-views';
import { AccountProvider } from './v4/account-sources';
import { setupState, startPage } from './v4/setup-state';
import { ProfileMenu } from './v4/profile-menu';
import { useToast } from './v4/toast';
import { SignInGate, useLogin } from './v4/sign-in-gate';
import { islxDesktop, readPrefs, seatOf, useCloudAccount, usePrefs, useStudioView } from './v4/desktop';
import { CommandPalette, type V4Modal } from './v4/modals';
import { DemoRecorderDialog } from './v4/demo/DemoRecorderDialog';
import { focusComposer } from './v4/focus-composer';
import { PopoutConversation, WorkPage, newThread } from './v4/work';
import { ModeBar } from './v4/modes/ModeBar';
import { NeedsYou } from './v4/modes/NeedsYou';
import { showThread, useAttention, useDeskLayer, useNight } from './v4/modes/attention';
const JargonautPane = lazy(() => import('./v4/jargonaut').then((m) => ({ default: m.JargonautPane })));
const VibeCheckPage = lazy(() => import('./v4/vibecheck').then((m) => ({ default: m.VibeCheckPage })));
const InsightsPage = lazy(() => import('./v4/insights').then((m) => ({ default: m.InsightsPage })));
const AutomationsPage = lazy(() => import('./v4/automations').then((m) => ({ default: m.AutomationsPage })));
// Home's widgets (feeds, markets, calendar) load only when Home opens, not with the agent workspace.
const MissionControl = lazy(() => import('./v4/modes/MissionControl').then((m) => ({ default: m.MissionControl })));
const DesktopPreview = lazy(() => import('./v4/modes/MissionControl').then((m) => ({ default: m.DesktopPreview })));


const Introduction = lazy(() => import('./v4/introduction').then((m) => ({ default: m.Introduction })));
const SettingsPage = lazy(() => import('./v4/settings').then((m) => ({ default: m.SettingsPage })));
const AuthorityPage = lazy(() => import('./v4/pages').then((m) => ({ default: m.AuthorityPage })));
const WorkspacesPage = lazy(() => import('./v4/pages').then((m) => ({ default: m.WorkspacesPage })));
const MarketplaceView = lazy(() => import('./v4/marketplace').then((m) => ({ default: m.MarketplaceView })));
const CreatePage = lazy(() => import('./v4/create').then((m) => ({ default: m.CreatePage })));
import { useFontSize, useThemeFont } from './v4/use-theme-font';
import { MODE_PAGES, V4_PAGES, errText, type ModeId, type SettingsSection, type V4Ctx, type V4PageId } from './v4/model';
import { rememberProject, threadBusy } from './v4/projects';
import './v4/v4.css';
import './v4/v4-live.css';
import './v4/chat-widgets.css';
import './v4/conversation.css';
import './v4/themes.css';
import './v4/workspace-views.css';
import './v4/desktop-finish.css';
import './v4/modes/modes.css';
import './v4/signatures.css';
import './v4/blueprint.css';
import { useFixLinks } from './v4/fix-links';
import { useSidebar } from './v4/use-sidebar';
import { AppWindow, Monitor, Settings } from 'lucide-react';
import { palette, themeFor } from './v4/themes';

const SURFACE_TO_PAGE: Readonly<Record<WorkspaceSurfaceId, V4PageId>> = {
  stage: 'home',
  capabilities: 'work',
  timeline: 'settings',
  assurance: 'authority',
};

export interface IslxWorkspaceShellProps {
  /** Show only this conversation, in a small window of its own. */
  readonly popout?: string | null;
  readonly initialSurface?: WorkspaceSurfaceId;
}


const isTyping = (el: Element | null): boolean =>
  !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || (el as HTMLElement).isContentEditable);

export function IslxWorkspaceShell(props: IslxWorkspaceShellProps) {
  const { initialSurface = 'stage' } = props;
  const client = useMemo(() => new WorkspaceHostClient(), []);
  const [snap, setSnap] = useState<WorkspaceSnapshot>(() => client.getSnapshot());
  const [page, setPage] = useState<V4PageId>(() => initialSurface === 'stage' ? startPage() : SURFACE_TO_PAGE[initialSurface]);
  const [setup, setSetup] = useState(() => !props.popout && initialSurface === 'stage' && !!islxDesktop() && !setupState());
  // Behind the intro film, the walkthrough waits for its Enter.
  const [welcomeOpen, setWelcomeOpen] = useState(() => new URLSearchParams(window.location.search).get('welcome') === '1');
  useEffect(() => {
    if (!welcomeOpen) return;
    const entered = () => setWelcomeOpen(false);
    window.addEventListener('skimp-welcome-done', entered);
    return () => window.removeEventListener('skimp-welcome-done', entered);
  }, [welcomeOpen]);
  const login = useLogin();
  const prefs = usePrefs();
  useEffect(() => { islxDesktop()?.windowColor?.(themeFor(prefs.theme).canvas); }, [prefs.theme]);
  const working = snap.conversations.filter(threadBusy).length;
  useEffect(() => { if (!props.popout) islxDesktop()?.working?.(working); }, [props.popout, working]);
  const ctxNow = useRef<V4Ctx | null>(null);
  useAgentNotifications(snap, { on: prefs.notify && !props.popout, details: prefs.notifyDetails, sound: prefs.notifySound }, (notice) => {
    setPage('work');
    if (notice.agentId) setModeRequest({ mode: 'engineering', tool: 'agents' });
    else if (notice.conversationId && ctxNow.current) void showThread(ctxNow.current, notice.conversationId);
  });
  const showWork = useCallback(() => setPage('work'), []);
  useAgentSessions(client, !props.popout, showWork);
  const [modeRequest, setModeRequest] = useState<{ mode: ModeId; tool?: 'agents' } | null>(null);
  const [modal, setModal] = useState<V4Modal | null>(null);
  const [toast, toastBox] = useToast();
  const [composerDraft, setComposerDraft] = useState<{ readonly nonce: number; readonly text: string; readonly conversationId: string } | null>(null);
  useEffect(() => {
    setComposerDraft((prev) => (prev && prev.conversationId === snap.activeConversationId ? prev : null));
  }, [snap.activeConversationId]);
  const { shell, width: shellWidth } = useSidebar();
  // The macOS window buttons sit inside the titlebar (hiddenInset); the brand moves right to clear them.
  const macWindow = /Electron/.test(navigator.userAgent) && /Mac/.test(navigator.platform);
  const [view, setView] = useStudioView();
  // Window mode always uses the clean Modes shell; in non-native browser preview, Desktop mode renders HomePage in-viewport.
  const modes = !props.popout;
  const desktopPreview = !macWindow && view === 'desktop';
  /** Modes keeps Canvas (Create) as a tab of Home, unless Home is hidden. */
  const onHome = modes && (desktopPreview || prefs.home !== 'hide') && (page === 'home' || page === 'create');
  const [night, setNight] = useNight(modes);
  const attention = useAttention(snap, night, modes);
  const narrow = shellWidth < 1180;
  const [needOpen, setNeedOpen] = useState(false);
  const closeNeed = useCallback(() => {
    setNeedOpen(false);
    document.querySelector<HTMLElement>('[data-testid="mode-need"]')?.focus();
  }, []);
  useEffect(() => { if (!narrow || page !== 'work') setNeedOpen(false); }, [narrow, page]);
  useEffect(() => { if (modes && !desktopPreview && prefs.home === 'hide' && page === 'home') setPage('work'); }, [modes, desktopPreview, prefs.home, page]);
  const [fileRequest, setFileRequest] = useState<{ readonly nonce: number; readonly path: string; readonly root: string; readonly line?: number } | null>(null);
  const [selectedCapability, setSelectedCapability] = useState<string | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<{ readonly section: SettingsSection; readonly nonce: number } | null>(null);
  // Settings › Appearance sets the type of the whole app.
  const { themeType, fontStack } = useThemeFont(prefs.theme);
  const appFontSize = useFontSize();
  const typography = {
    ...palette(themeFor(prefs.theme)),
    '--sans': fontStack,
    '--conversation-font': fontStack,
    // The zoom below grows vw and vh too: a dialog sized from the window divides by this to stay inside it.
    '--fit': appFontSize / 100,
    ...(appFontSize !== 100 ? { zoom: appFontSize / 100 } : {}),
  } as CSSProperties;
  const previousSurface = useRef(initialSurface);
  useEffect(() => {
    if (previousSurface.current !== initialSurface) setPage(SURFACE_TO_PAGE[initialSurface]);
    previousSurface.current = initialSurface;
  }, [initialSurface]);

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

  useHookNotice(snap.project.repoPath, login === 'in' && !welcomeOpen && !props.popout, toast);
  // A field with a limit cuts a long paste short without a word. Say so, whichever field it is.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const field = e.target;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.maxLength < 1) return;
      const room = field.maxLength - field.value.length + ((field.selectionEnd ?? 0) - (field.selectionStart ?? 0));
      const over = (e.clipboardData?.getData('text/plain').length ?? 0) - room;
      if (over > 0) toast(`This field holds ${field.maxLength.toLocaleString()} characters. The last ${over.toLocaleString()} you pasted did not fit.`, 'error');
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, [toast]);

  const ctx = useMemo<V4Ctx>(() => ({
    client,
    snap,
    go: setPage,
    openMode: (next) => {
      setModeRequest({ mode: next });
      setPage('work');
    },
    toast,
    draft: (text) => {
      setPage('work');
      setComposerDraft({ nonce: Date.now(), text, conversationId: client.getSnapshot().activeConversationId });
    },
    modal: setModal,
    openProject: async (path, missing) => {
      try {
        await client.openProject(path);
        setPage('work');
        return true;
      } catch (error) {
        if (missing && (error as { code?: unknown }).code === 'PROJECT_NOT_FOUND') missing();
        else toast(`Could not open ${path.split('/').pop() || path}: ${errText(error)}`, 'error');
        return false;
      }
    },
    openFileIn: async (root, relPath, line) => {
      try {
        if (root !== client.getSnapshot().project.repoPath) await client.openProject(root);
        setPage('work');
        setFileRequest({ nonce: Date.now(), path: relPath, root: client.getSnapshot().project.repoPath, ...(line ? { line } : {}) });
      } catch (error) {
        toast(`Could not open ${root.split('/').pop() || root}: ${errText(error)}`, 'error');
      }
    },
    openSettings: (section = 'providers') => {
      setSettingsFocus({ section, nonce: Date.now() });
      setPage('settings');
    },
    selectedCapability,
    selectCapability: setSelectedCapability,
  }), [client, snap, toast, selectedCapability]);
  // In a conversation of its own, so a link never replaces something half typed. It waits behind the sign-in page.
  useFixLinks(!props.popout, login === 'in' && !setup && !welcomeOpen && Boolean(snap.activeConversationId), (prompt) => {
    void client.createConversation('Fix from a link').then(() => { ctx.draft(prompt); toast('This came from a link. Read it before you send it.'); }, (e: unknown) => toast(errText(e), 'error'));
  });
  ctxNow.current = ctx;
  useDeskLayer(ctx, attention, !props.popout, modes, { on: view === 'desktop', signedIn: login === 'checking' ? null : login === 'in' && !setup && !welcomeOpen, setup: () => setSetup(true) });

  // ⌘K palette, Escape closes, ⌘1/⌘2 jump between Home and Command, ⌘N starts a thread.
  useEffect(() => {
    if (login !== 'in') return; // the sign-in page: nothing behind it may open or start
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return;
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setModal({ kind: 'command' });
        return;
      }
      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (document.querySelector('.modal[data-modal-locked="true"]')) return;
        setModal(null);
        return;
      }
      if (modes) {
        if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat || document.querySelector('.modal-backdrop')) return;
        const key = e.key.toLowerCase();
        const mode = MODE_PAGES[Number(key) - 1]?.[0];
        if (mode && (mode !== 'home' || desktopPreview || readPrefs().home !== 'hide')) setPage(mode);
        else if (key === 'n') {
          setPage('work');
          void newThread(client).then(focusComposer).catch((error) => toast(errText(error), 'error'));
        } else return;
        e.preventDefault();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping(document.activeElement)) return;
      if (document.querySelector('.modal-backdrop, .v4-pop, .v4-menu, .more-pop')) return;
      const idx = e.key === '0' ? 9 : Number(e.key) - 1;
      const target = V4_PAGES[idx];
      if (target) setPage(target[0]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [client, toast, modes, desktopPreview, login]);

  const live = snap.bridgeMode === 'electron-live';
  // `.v4` is zoomed by the text size and 100dvh grows with it, so divide by it to fit the window.
  const fit = appFontSize / 100;

  // Nothing of the app is on the page, or in reach of its shortcuts, until someone is signed in. The film plays first.
  if (login !== 'in' && !welcomeOpen) {
    return (
      <div className={`v4 ${macWindow ? 'v4-mac-window' : ''} ${prefs.reduceMotion ? 'v4-reduce-motion' : ''}`} data-theme={prefs.theme} data-canvas-hit="true" style={typography}>
        <SignInGate />
      </div>
    );
  }

  if (props.popout) {
    return (
      <div className={`v4 v4-popout ${macWindow ? 'v4-mac-window' : ''} ${prefs.reduceMotion ? 'v4-reduce-motion' : ''}`} data-theme={prefs.theme} data-type={themeType ? 'theme' : undefined} data-canvas-hit="true" style={typography}>
        <PopoutConversation ctx={ctx} conversationId={props.popout} />
        {toastBox}
      </div>
    );
  }

  const open = attention.items.filter((i) => !i.later).length;
  const put = attention.items.length - open;
  const need = open + (page === 'work' ? put : 0) === 0 || (page === 'work' && !narrow) ? null : {
    label: open ? `${open} ${open === 1 ? 'needs' : 'need'} you` : `${put} for later`,
    ...(page === 'work' ? { expanded: needOpen } : {}),
    press: () => {
      if (page === 'work') { setNeedOpen((v) => !v); return; }
      setPage('work');
      if (narrow) requestAnimationFrame(() => setNeedOpen(true));
    },
  };
  // Classic keeps these two in its sidebar; Modes puts them under the conversation list.
  const settings = (
    <button
      type="button"
      className={`icon-btn ${page === 'settings' ? 'active' : ''}`}
      title="Settings"
      aria-label="Settings"
      aria-current={page === 'settings' ? 'page' : undefined}
      data-testid="settings-btn"
      onClick={() => ctx.openSettings()}
    >
      <Settings className="rail-glyph" aria-hidden="true" />
      <span className="nav-name">Settings</span>
    </button>
  );

  const viewLabel = view === 'desktop' ? 'Take SkimpCode off your desktop' : 'Put SkimpCode on your desktop';
  const viewButton = view ? (
    <button
      type="button"
      className="icon-btn view-btn"
      aria-label={viewLabel}
      title={`${viewLabel} (⌃⌥D)`}
      data-testid="studio-view"
      onClick={() => {
        const next = view === 'desktop' ? 'window' : 'desktop';
        setView(next);
        if (!macWindow && next === 'desktop') setPage('home');
      }}
    >
      {view === 'desktop' ? <AppWindow size={17} aria-hidden="true" /> : <Monitor size={17} aria-hidden="true" />}
    </button>
  ) : null;

  return (
    <div className={`v4 ${macWindow ? 'v4-mac-window' : ''} ${prefs.reduceMotion ? 'v4-reduce-motion' : ''}`} data-theme={prefs.theme} data-type={themeType ? 'theme' : undefined} data-layout="modes" data-view={view ?? 'window'} data-canvas-hit="true" style={typography}>
      <AccountProvider active={setup || page === 'home' || page === 'settings'}>
      <div ref={shell} className="shell" data-live={live ? 'live' : 'preview'} style={fit === 1 ? undefined : { height: `calc(100dvh / ${fit})` }}>
        <ModeBar ctx={ctx} page={page} showHome={desktopPreview || prefs.home !== 'hide'} need={need} search={() => setModal({ kind: 'command' })}>
          {viewButton}
          <ProfileMenu ctx={ctx} setup={() => setSetup(true)} />
        </ModeBar>

        <main className="main" id="main">
          <PageBoundary key="work">
            <div className="v4-work-host" hidden={page !== 'work'}>
              <WorkPage ctx={ctx} modeRequest={modeRequest} composerDraft={composerDraft} fileRequest={fileRequest} visible={page === 'work'}
                railFooter={settings} />
              {!narrow || needOpen ? <NeedsYou ctx={ctx} attention={attention} night={night} drawer={narrow} close={closeNeed} /> : null}
            </div>
          </PageBoundary>
          {page !== 'work' ? (
            <PageBoundary key={onHome ? 'home' : page}>
              <Suspense fallback={<div className="workspace-loading" role="status">Loading {V4_PAGES.find(([id]) => id === page)?.[1] ?? 'settings'}…</div>}>
                {page === 'home' || onHome ? (desktopPreview
                  ? <DesktopPreview ctx={ctx} canvas={page === 'create'} />
                  : <MissionControl ctx={ctx} canvas={page === 'create'} waiting={open} showWaiting={() => need?.press()} night={night} setNight={setNight} />) : null}
                {page === 'create' && !onHome ? <CreatePage key={snap.project.repoPath} ctx={ctx} /> : null}
                {page === 'vibecheck' ? <VibeCheckPage ctx={ctx} /> : null}
                {page === 'jargonaut' ? <JargonautPane key={snap.project.repoPath} ctx={ctx} /> : null}
                {page === 'night' ? <AutomationsPage ctx={ctx} /> : null}
                {page === 'insights' ? <InsightsPage ctx={ctx} /> : null}
                {page === 'marketplace' ? (
                  <div className="page v4-market-page">
                    <ViewHeader title="Marketplace">Add plugins and skills to the project you have open.</ViewHeader>
                    <MarketplaceView key={snap.project.repoPath} ctx={ctx} />
                  </div>
                ) : null}
                {page === 'authority' ? <AuthorityPage ctx={ctx} /> : null}
                {page === 'workspaces' ? <WorkspacesPage ctx={ctx} /> : null}
                {page === 'settings' ? <SettingsPage ctx={ctx} focus={settingsFocus} /> : null}
              </Suspense>
            </PageBoundary>
          ) : null}
        </main>

      </div>

      {setup && !welcomeOpen ? <Suspense fallback={null}><Introduction ctx={ctx} close={() => setSetup(false)} /></Suspense> : null}
      </AccountProvider>
      {modal ? <CommandPalette ctx={ctx} modal={modal} /> : null}
      <DemoRecorderDialog />
      {toastBox}
    </div>
  );
}
