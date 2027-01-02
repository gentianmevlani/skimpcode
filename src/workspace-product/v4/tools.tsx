import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Maximize2, Minimize2 } from 'lucide-react';
import type { TurnStepTraceItem } from '../workspaceClient';
import { MODES, type ModeId, type V4Ctx } from './model';
import { runBridge, type RunState } from './desktop';
import { COMMAND_TOOL, splitLabel } from './tool-activity';
import { Icon, useDismiss } from './ui';

/* Conversation browser and terminal tools. */

type BrowserState = {
  conversationId?: string;
  tabs: { id: number; url: string; title: string; loading: boolean; agentOwned?: boolean }[];
  activeId: number | null;
  canGoBack: boolean;
  canGoForward: boolean;
  /** Set while a Codex or Claude turn drives the browser (islx_browser). */
  agentControl?: { actorLabel: string } | null;
  /** A click or scroll the agent asked for, waiting for the user. */
  action?: { id: string; label: string; url: string };
};
type BrowserBridge = {
  browserShow(r: DOMRectInit, conversationId?: string): Promise<BrowserState>;
  browserBounds(r: DOMRectInit, conversationId?: string): Promise<void>;
  browserHide(conversationId?: string): Promise<void>;
  browserCommand(c: { kind: string; input?: string; id?: number }, conversationId?: string): Promise<BrowserState>;
  browserDecide(id: string, decision: 'approve' | 'dismiss', conversationId?: string): Promise<{ ok: boolean; message: string }>;
  browserPick?(conversationId?: string): Promise<PickedElement | null>;
  onTerminalToggle?(l: (conversationId: string) => void): () => void;
  onBrowserState(l: (s: unknown) => void): () => void;
};

/** Opens the Browser dock when an agent starts driving the browser or asks to click, not again after the user closes it. */
export function useAgentBrowserReveal(open: (conversationId: string) => void) {
  const seen = useRef(new Map<string, string>());
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const b = browserBridge();
    if (!b) return undefined;
    return b.onBrowserState((raw) => {
      const s = raw as BrowserState;
      const key = s.action?.id ?? (s.agentControl ? 'control' : null);
      const id = s.conversationId;
      if (!id) return;
      if (key && key !== seen.current.get(id)) openRef.current(id);
      if (key) seen.current.set(id, key);
      else seen.current.delete(id);
    });
  }, []);
}
type PickedElement = { url: string; selector: string; tag: string; text: string; html: string };

/* Element picker: the top-bar pointer asks the Browser dock to let the user click one element. */
const PICK_EVENT = 'islx:pick-element';
let pickWanted: string | null = null;
export const canPickElements = () => Boolean(browserBridge()?.browserPick);
export function requestElementPick(conversationId: string) {
  pickWanted = conversationId;
  window.dispatchEvent(new Event(PICK_EVENT));
}
/** Opens the Browser dock when a pick is requested (now or before this mounted). */
export function usePickReveal(open: (conversationId: string) => void) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const on = () => { if (pickWanted) openRef.current(pickWanted); };
    on();
    window.addEventListener(PICK_EVENT, on);
    return () => window.removeEventListener(PICK_EVENT, on);
  }, []);
}

/* A thread building an app: the Browser dock opens at once, says what is happening, and shows the app when it answers. */
const APP_EVENT = 'islx:app-preview';
const APP_STAGE_EVENT = 'islx:app-stage';
/** Each thread waiting for one, with the page of it to open first ('' is its front page). */
const appsComing = new Map<string, string>();
export function isAppWaiting(conversationId: string): boolean {
  return appsComing.has(conversationId);
}
export function requestAppPreview(conversationId: string, page = '') {
  appsComing.set(conversationId, page);
  window.dispatchEvent(new CustomEvent(APP_EVENT, { detail: conversationId }));
}
export function useAppPreviewReveal(open: (conversationId: string) => void) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    for (const id of appsComing.keys()) openRef.current(id);
    const on = (e: Event) => openRef.current((e as CustomEvent<string>).detail);
    window.addEventListener(APP_EVENT, on);
    return () => window.removeEventListener(APP_EVENT, on);
  }, []);
}
/** Promotes a conversation into Full-Workspace App Stage (app fills viewport + bottom prompt box). */
export function requestAppStage(conversationId: string, url?: string | null) {
  window.dispatchEvent(new CustomEvent(APP_STAGE_EVENT, { detail: { conversationId, url: url ?? null } }));
}
export function useAppStageReveal(open: (conversationId: string, url?: string | null) => void) {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const on = (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId: string; url?: string | null }>).detail;
      if (detail?.conversationId) openRef.current(detail.conversationId, detail.url);
    };
    window.addEventListener(APP_STAGE_EVENT, on);
    return () => window.removeEventListener(APP_STAGE_EVENT, on);
  }, []);
}

const LOOPBACK_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})(\/[^\s'"<>),;`]*)?/gi;

function previewUrlsFromText(text: string): string[] {
  const found: string[] = [];
  for (const match of (text ?? '').matchAll(LOOPBACK_URL_RE)) {
    const port = Number(match[1]);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) continue;
    const scheme = match[0].toLowerCase().startsWith('https://') ? 'https' : 'http';
    const rawPath = (match[2] ?? '').replace(/[.,;:!?]+$/, '');
    found.push(`${scheme}://127.0.0.1:${port}${rawPath}`);
  }
  return found.reverse();
}

/** Local addresses an app may be at, newest first. Only commands start apps: a file or search result that names one does not count. */
export function previewUrlsFromSteps(steps: readonly TurnStepTraceItem[], assistantText = ''): string[] {
  const ran = steps.filter((s) => COMMAND_TOOL.test(splitLabel(s.label).name)).reverse();
  return [...new Set([...ran.flatMap((s) => [...previewUrlsFromText(s.output ?? ''), ...previewUrlsFromText(s.label)]), ...previewUrlsFromText(assistantText)])].slice(0, 6);
}

/** The address where this turn's app serves a page right now, or null. `trustReply`: the turn was about an app, so its reply may name it. */
export async function answeringAppUrl(turn: { readonly steps: readonly TurnStepTraceItem[]; readonly assistantText: string }, trustReply: boolean): Promise<string | null> {
  const urls = previewUrlsFromSteps(turn.steps, trustReply ? turn.assistantText : '');
  return urls.length ? (await runBridge()?.answers?.(urls)) ?? null : null;
}

const APP_BUILD_OR_RUN_RE =
  /\b(?:build|create|make|scaffold|design|generate|run|start|launch|preview|view|show|open|serve)\b[^.!?\n]{0,80}\b(?:app(?:lication)?|site|website|landing\s*page|web\s*page|page|web\s*app|ui|dashboard|game|demo|server|preview|prototype|calculator|todo|timer|tool|widget|canvas|player|editor|store|portal)\b|\b(?:run|preview|view|launch|open|start)\s+(?:it|the\s+app|this\s+app|this)\b/i;

export function isAppBuildOrRunPrompt(prompt: string): boolean {
  return APP_BUILD_OR_RUN_RE.test(String(prompt ?? ''));
}
export function pickedElementPrompt(el: PickedElement): string {
  const text = el.text ? ` "${el.text.slice(0, 80)}"` : '';
  return `Edit this element on ${el.url}\n\`${el.selector}\` (${el.tag}${text})\n\`\`\`html\n${el.html}\n\`\`\`\n\nChange: `;
}

const browserBridge = () => (window as unknown as { jargonautBrowser?: BrowserBridge }).jargonautBrowser ?? null;
// Bind once, including callbacks that may finish after switching threads.
function conversationBrowser(id: string): BrowserBridge | null {
  const b = browserBridge();
  if (!id || !b) return b;
  return {
    browserShow: (rect) => b.browserShow(rect, id),
    browserHide: () => b.browserHide(id),
    browserBounds: (rect) => b.browserBounds(rect, id),
    browserCommand: (cmd) => b.browserCommand(cmd, id),
    browserDecide: (action, decision) => b.browserDecide(action, decision, id),
    browserPick: b.browserPick ? () => b.browserPick!(id) : undefined,
    onBrowserState: (listen) => b.onBrowserState((s) => {
      if ((s as BrowserState).conversationId === id) listen(s);
    }),
  };
}
export function onBrowserTerminalToggle(listener: (id: string) => void) {
  return browserBridge()?.onTerminalToggle?.(listener);
}


export type ToolId = 'browser' | 'terminal' | 'changes' | 'agents' | 'deploy';

export function MoreMenu({
  ctx,
  onOpen,
  mode,
  onMode,
  tool,
}: {
  readonly ctx: V4Ctx;
  readonly onOpen: (t: ToolId) => void;
  readonly mode?: ModeId;
  readonly onMode?: (m: ModeId) => void;
  readonly tool?: ToolId | null;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useDismiss(open, rootRef, () => setOpen(false));
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <div className="more-menu" ref={rootRef}>
      <button type="button" className={`icon-btn ${open ? 'active' : ''}`} aria-label="More tools" title="More tools" data-testid="more-tools" onClick={() => setOpen(!open)}>
        <Icon name="dots" />
      </button>
      {open ? (
        <div className="more-pop" role="menu">
          <button
            type="button"
            role="menuitemradio"
            aria-checked={mode === 'engineering' && tool === 'agents'}
            data-testid="tool-agents"
            onClick={pick(() => onOpen('agents'))}
          >
            <Icon name="cpu" /> <span className="more-pop-label">Background agents</span>
            {mode === 'engineering' && tool === 'agents' ? <Icon name="check" /> : null}
          </button>
          <button type="button" role="menuitemradio" aria-checked={mode === 'engineering' && tool === 'deploy'} data-testid="tool-deploy" onClick={pick(() => onOpen('deploy'))}>
            <Icon name="server" /> <span className="more-pop-label">Put it online</span>
            {mode === 'engineering' && tool === 'deploy' ? <Icon name="check" /> : null}
          </button>
          {onMode ? <>
            <hr />
            {MODES.filter((m) => m.id !== 'engineering').map((m) => (
              <button
                key={m.id}
                type="button"
                role="menuitemradio"
                aria-checked={mode === m.id}
                data-testid={`menu-mode-${m.id}`}
                title={m.detail}
                onClick={pick(() => onMode(m.id))}
              >
                <Icon name={m.icon} /> <span className="more-pop-label">{m.title}</span>
                {mode === m.id ? <Icon name="check" /> : null}
              </button>
            ))}
          </> : null}
          <hr />
          <button type="button" role="menuitem" onClick={pick(() => ctx.modal({ kind: 'source-control' }))}><Icon name="git" /> <span className="more-pop-label">Source control…</span></button>
        </div>
      ) : null}
    </div>
  );
}

export function ToolDock({
  ctx,
  tool,
  onClose,
  hideHead,
  layoutKey,
  stageMode = false,
  stageUrl,
  onToggleStage,
  onReadyUrl,
}: {
  readonly ctx: V4Ctx;
  readonly tool: ToolId;
  readonly onClose: () => void;
  readonly hideHead?: boolean;
  readonly layoutKey?: string;
  readonly stageMode?: boolean;
  readonly stageUrl?: string | null;
  readonly onToggleStage?: () => void;
  readonly onReadyUrl?: (url: string) => void;
}) {
  return (
    <div className={`tool-dock${stageMode ? ' is-stage' : ''}`} data-testid={`dock-${tool}`}>
      {hideHead ? null : (
        <div className="tool-dock-head">
          <strong>Browser</strong>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="x" /></button>
        </div>
      )}
      <BrowserPane
        key={ctx.snap.activeConversationId}
        ctx={ctx}
        layoutKey={layoutKey}
        stageMode={stageMode}
        stageUrl={stageUrl}
        onToggleStage={onToggleStage}
        onReadyUrl={onReadyUrl}
      />
    </div>
  );
}

function BrowserPane({
  ctx,
  layoutKey,
  stageMode = false,
  stageUrl,
  onToggleStage,
  onReadyUrl,
}: {
  readonly ctx: V4Ctx;
  readonly layoutKey?: string;
  readonly stageMode?: boolean;
  readonly stageUrl?: string | null;
  readonly onToggleStage?: () => void;
  readonly onReadyUrl?: (url: string) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const lastRect = useRef<string>('');
  const [state, setState] = useState<BrowserState | null>(null);
  const [url, setUrl] = useState(() => stageUrl || (appsComing.has(ctx.snap.activeConversationId) ? '' : 'https://www.google.com/'));
  const [witnessRes, setWitnessRes] = useState<{ code: string; url: string; pixelSha: string; domSha: string; stages: readonly { stage: string; ok: boolean; detail: string }[] } | null>(null);
  const [checking, setChecking] = useState(false);
  const id = ctx.snap.activeConversationId;
  const b = useMemo(() => conversationBrowser(id), [id]);
  // Until the app answers, the dock shows its progress: showing the browser now would open the home page.
  const [coming, setComing] = useState(() => !stageUrl && appsComing.has(id));
  const building = coming && ctx.snap.conversations.some((c) => c.conversationId === id && c.isWorking);
  const computeFrameBounds = () => {
    const el = frame.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    let height = r.height;
    // Keep any open popover from the bottom App Stage composer visible above the native WebContentsView.
    const stageDock = el.closest('.artifact')?.querySelector('.app-stage-dock');
    if (stageDock) {
      const pop = stageDock.querySelector('[role="menu"], [role="listbox"], .v4-pop, .composer-pop');
      if (pop) {
        const popRect = pop.getBoundingClientRect();
        if (popRect.top < r.bottom) {
          height = Math.max(0, popRect.top - r.top - 6);
        }
      }
    }
    return { x: r.left, y: r.top, width: r.width, height };
  };
  const syncBounds = () => {
    if (!b) return;
    const r = computeFrameBounds();
    if (!r) return;
    const key = `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
    if (key === lastRect.current) return;
    lastRect.current = key;
    void b.browserBounds(r);
  };
  useLayoutEffect(() => {
    if (!b || !frame.current || coming) return;
    const el = frame.current;
    let mounted = true;
    const initial = computeFrameBounds() ?? { x: 0, y: 0, width: 0, height: 0 };
    lastRect.current = `${Math.round(initial.x)},${Math.round(initial.y)},${Math.round(initial.width)},${Math.round(initial.height)}`;
    void b.browserShow(initial).then((s) => {
      if (!mounted) return;
      setState(s);
      if (stageUrl && !s.tabs.some((t) => t.id === s.activeId && t.url === stageUrl)) {
        void b.browserCommand({ kind: 'navigate', input: stageUrl }).then((next) => {
          if (mounted) setState(next);
        }, () => undefined);
      }
      if (pickWanted === id) void pick();
    }, () => undefined);
    const sendBounds = () => {
      if (!mounted || !frame.current) return;
      syncBounds();
    };
    const ro = new ResizeObserver(sendBounds);
    ro.observe(el);
    const work = el.closest('.work');
    if (work) ro.observe(work);
    const slot = el.closest('.chat-pane-slot');
    if (slot) ro.observe(slot);
    const dock = el.closest('.artifact')?.querySelector('.app-stage-dock');
    const mo = dock ? new MutationObserver(sendBounds) : null;
    if (dock && mo) {
      ro.observe(dock);
      mo.observe(dock, { childList: true, subtree: true, attributes: true });
    }
    window.addEventListener('resize', sendBounds);
    const off = b.onBrowserState((s) => setState(s as BrowserState));
    return () => {
      mounted = false;
      lastRect.current = '';
      ro.disconnect();
      mo?.disconnect();
      window.removeEventListener('resize', sendBounds);
      off();
      void b.browserHide();
    };
  }, [b, coming]);
  useLayoutEffect(() => {
    if (!layoutKey) return;
    syncBounds();
    const raf = requestAnimationFrame(syncBounds);
    return () => cancelAnimationFrame(raf);
  }, [layoutKey]);
  const [picking, setPicking] = useState(false);
  const pickRef = useRef<() => Promise<void>>(async () => undefined);
  const pick = () => pickRef.current();
  pickRef.current = async () => {
    pickWanted = null;
    if (!b?.browserPick || picking) return;
    setPicking(true);
    try {
      const el = await b.browserPick();
      if (el && ctx.client.getSnapshot().activeConversationId === id) ctx.draft(pickedElementPrompt(el));
    } catch (e) {
      ctx.toast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e));
    } finally {
      setPicking(false);
    }
  };
  useEffect(() => {
    const on = () => { if (pickWanted === id) void pick(); };
    window.addEventListener(PICK_EVENT, on);
    return () => window.removeEventListener(PICK_EVENT, on);
  }, []);
  const active = state?.tabs.find((t) => t.id === state.activeId);
  useEffect(() => { if (active) setUrl(active.url); }, [active?.url]);
  // Run: start the open project's dev server and open it here once it answers.
  const root = ctx.snap.project.repoPath || null;
  const [run, setRun] = useState<RunState | null>(null);
  const requested = useRef(coming);
  const shown = useRef<string | null>(null);
  const arrived = (s: BrowserState) => { setState(s); if (s.tabs.length) { appsComing.delete(id); setComing(false); } };
  const showRun = (s: RunState) => {
    setRun(s);
    if (s.phase === 'running' && s.url && s.url !== shown.current) {
      shown.current = s.url;
      const page = appsComing.get(id);
      const targetUrl = page ? new URL(page, s.url).href : s.url;
      setUrl(targetUrl);
      appsComing.delete(id);
      setComing(false);
      onReadyUrl?.(targetUrl);
      void b?.browserCommand({ kind: 'navigate', input: targetUrl }).then(arrived, () => undefined);
    }
  };
  const showRunRef = useRef(showRun);
  showRunRef.current = showRun;
  useEffect(() => {
    if (!stageUrl || stageUrl === shown.current) return;
    shown.current = stageUrl;
    setUrl(stageUrl);
    appsComing.delete(id);
    setComing(false);
    void b?.browserCommand({ kind: 'navigate', input: stageUrl }).then(arrived, () => undefined);
  }, [b, id, stageUrl]);
  useEffect(() => {
    const r = runBridge();
    if (!b || !r || !root) return undefined;
    if (typeof r.state === 'function') {
      void r.state(root).then((s) => { if (s?.phase === 'running' && s.url) showRunRef.current(s); }, () => undefined);
    }
    return typeof r.onState === 'function'
      ? r.onState((s) => { if ((s as RunState | null)?.root === root) showRunRef.current(s as RunState); })
      : undefined;
  }, [b, root]);
  const runProject = () => {
    const r = runBridge();
    if (!r || !root) return;
    requested.current = true;
    shown.current = null;
    setRun({ root, phase: 'detecting', url: null, error: null });
    r.start(root).then(showRun, (e) => setRun({ root, phase: 'failed', url: null, error: e instanceof Error ? e.message : String(e) }));
  };
  const starting = run && ['detecting', 'installing', 'starting'].includes(run.phase);
  if (!b) {
    const runWitness = async () => {
      if (!url.trim() || checking) return;
      setChecking(true);
      try {
        const w = await ctx.client.runWitnessedPreviewCheck({ url: url.trim(), goal: 'Inspect URL via B7 dual-sensor witness', targetSelector: '#root, main, body' });
        setWitnessRes({ code: w.code, url: w.url, pixelSha: w.patchPixelSha256, domSha: w.structuralStateHash, stages: w.stages });
      } finally {
        setChecking(false);
      }
    };
    return (
      <>
        <form className="browser-bar" onSubmit={(e) => { e.preventDefault(); void runWitness(); }}>
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://… (B7 Witness check)" aria-label="Address" />
          <button type="submit" className="btn small" disabled={checking}>{checking ? 'Witnessing…' : 'B7 Witness'}</button>
        </form>
        <div className="pad tiny" style={{ overflow: 'auto', flex: 1 }}>
          {witnessRes ? (
            <div style={{ display: 'grid', gap: 6 }}>
              <div className="row between">
                <strong>{witnessRes.url}</strong>
                <span className="mono green">{witnessRes.code}</span>
              </div>
              <div className="mono dim">DOM sha256:{witnessRes.domSha.slice(0, 14)} · Pixel sha256:{witnessRes.pixelSha.slice(0, 14)}</div>
              {witnessRes.stages.map((st) => (
                <div key={st.stage} className="row between mono">
                  <span>{st.ok ? '✓' : '✕'} {st.stage}</span>
                  <span className="muted">{st.detail}</span>
                </div>
              ))}
            </div>
          ) : (
            <span className="muted">Enter any URL and click B7 Witness to capture a 7-stage dual-sensor DOM + pixel receipt (SSRF-guarded, 0 VLM tokens).</span>
          )}
        </div>
      </>
    );
  }
  const cmd = (kind: string, input?: string, id?: number) => void b.browserCommand({ kind, input, id }).then(arrived, (e) => ctx.toast(e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(e)));
  return (
    <>
      {state && state.tabs.length ? (
        <div className="browser-tabs" role="tablist" aria-label="Browser tabs">
          {state.tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={t.id === state.activeId}
              className={`browser-tab ${t.id === state.activeId ? 'active' : ''} ${t.agentOwned ? 'agent' : ''}`}
              title={t.agentOwned ? `Agent browser · separate session\n${t.url}` : t.url}
              data-testid={t.agentOwned ? 'agent-computer-tab' : undefined}
              onClick={() => cmd('select-tab', undefined, t.id)}
            >
              <Icon name={t.agentOwned ? 'orbit' : 'link'} />
              <span>{t.agentOwned ? `Agent · ${t.title || 'browser'}` : t.title || 'New tab'}</span>
              <span
                role="button"
                tabIndex={0}
                className="browser-tab-x"
                aria-label={`Close ${t.title || 'tab'}`}
                onClick={(e) => { e.stopPropagation(); cmd('close-tab', undefined, t.id); }}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); cmd('close-tab', undefined, t.id); } }}
              >
                <Icon name="x" />
              </span>
            </button>
          ))}
          <button type="button" className="icon-btn browser-tab-add" aria-label="New tab" title="New tab" onClick={() => cmd('new-tab')}>
            <Icon name="plus" />
          </button>
        </div>
      ) : null}
      <form className="browser-bar" onSubmit={(e) => { e.preventDefault(); cmd('navigate', url); }}>
        <button type="button" className="icon-btn" disabled={!state?.canGoBack} onClick={() => cmd('back')} aria-label="Back">‹</button>
        <button type="button" className="icon-btn" disabled={!state?.canGoForward} onClick={() => cmd('forward')} aria-label="Forward">›</button>
        <button type="button" className="icon-btn" onClick={() => cmd('reload')} aria-label="Reload"><Icon name="refresh" /></button>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Search or enter address" aria-label="Address" />
        <button type="button" className="icon-btn" aria-label="Developer tools" title="Developer tools: cookies, storage, network, console" data-testid="browser-devtools" onClick={() => cmd('devtools')}>
          <Icon name="wrench" />
        </button>
        {onToggleStage ? (
          <button
            type="button"
            className={`icon-btn${stageMode ? ' active' : ''}`}
            data-testid="browser-stage-toggle"
            aria-label={stageMode ? 'Exit full workspace app view' : 'Expand app to full workspace'}
            title={stageMode ? 'Back to split view' : 'Full workspace app view with prompt box'}
            onClick={onToggleStage}
          >
            {stageMode ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        ) : null}
        {runBridge() ? (
          <button type="button" className="btn small" data-testid="browser-run" disabled={!root || Boolean(starting)} title={root ? `Start ${root}` : 'Open a project first'} onClick={runProject}>
            {starting ? 'Starting…' : 'Run project'}
          </button>
        ) : null}
      </form>
      {picking ? <p className="browser-picking" data-testid="browser-picking"><Icon name="pointer" /> Click any element on the page to edit it · Esc to cancel</p> : null}
      {run?.error ? <p className="muted tiny pad" role="alert">{run.error}</p> : null}
      {state?.action ? <ActionApproval key={state.action.id} action={state.action} agent={state.agentControl?.actorLabel ?? 'Agent'} decide={b.browserDecide} /> : null}
      {coming ? (
        <div className="empty" role="status" data-testid="app-coming">
          {starting ? 'Starting the app…' : building ? 'Building the app…' : 'The app is not running. Press Run project to start it.'}
        </div>
      ) : <div ref={frame} className="browser-frame" />}
    </>
  );
}

function ActionApproval({ action, agent, decide }: {
  readonly action: { id: string; label: string; url: string };
  readonly agent: string;
  readonly decide: BrowserBridge['browserDecide'];
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const answer = (d: 'approve' | 'dismiss') => {
    setBusy(true);
    decide(action.id, d).then((r) => setNote(r.ok ? null : r.message), (e) => setNote(e instanceof Error ? e.message : String(e))).finally(() => setBusy(false));
  };
  return (
    <div className="browser-bar" role="alert" data-testid="browser-action">
      <span style={{ flex: 1, minWidth: 0 }}><strong>{agent}</strong> wants to: {action.label}{note ? <span className="muted"> · {note}</span> : null}</span>
      <button type="button" className="btn small" disabled={busy} onClick={() => answer('dismiss')}>Dismiss</button>
      <button type="button" className="btn small primary" disabled={busy} onClick={() => answer('approve')}>Approve</button>
    </div>
  );
}

