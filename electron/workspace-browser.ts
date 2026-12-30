import { indicatorScript, type MarkKind } from './agent-indicator.js';
import { randomUUID } from 'node:crypto';
import { dialog, ipcMain, session, WebContentsView, type BrowserWindow, type IpcMainInvokeEvent, type Rectangle, type WebContents } from 'electron';
import {
  AGENT_BROWSER_CHANNELS as channels,
  BROWSER_HOME,
  isWebUrl,
  toBrowserUrl,
  type AgentBrowserState,
  type BrowserAction,
  type BrowserActionProposal,
  type BrowserAgentControlState,
  type BrowserConsoleEntry,
  type BrowserCursorPhase,
  type BrowserCursorState,
  type BrowserNetworkEntry,
  type BrowserPageEvidence,
  type BrowserTelemetrySnapshot,
  type BrowserWebMcpTool,
} from '../src/workspace/morf/apps/desktop/shared/agent-browser.js';
import { sanitizeWorkflowLabel, workflowColorHex } from '../shared/agent-workflow.js';
import { record } from './diagnostics.js';
import {
  bgraToRgba,
  browserActionScript,
  discoverWebMcpScript,
  EVIDENCE_WORLD,
  invokeWebMcpScript,
  normalizeConsoleMessage,
  observePageScript,
  parseWebMcpArgs,
  protectedSurfaceReason,
  readEvidence,
  sanitizeWebMcpTools,
  stageBrowserClickWithVisualWitness,
  verifyAndCommitBrowserClickWitness,
  type StagedBrowserClickWitness,
} from './workspace-browser-evidence.js';
import type { UiControlCssBox } from '../packages/compounding-multimodal/src/browser-witness-runtime.mjs';

const MAX_TABS = 20;
const PROPOSAL_MS = 5 * 60_000;
const MAX_CONSOLE_ENTRIES = 50;
const MAX_NETWORK_ENTRIES = 80;

export interface CapturedBrowserFrame {
  readonly rgbaBytes: Uint8Array;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dprMilli: number;
}

export interface BrowserObservation {
  readonly evidence: BrowserPageEvidence;
  readonly id: string | null;
  readonly contents: WebContents;
  readonly revision: number;
  readonly url: string;
  readonly capturedFrame?: CapturedBrowserFrame;
  readonly controlBoxes?: ReadonlyMap<number, UiControlCssBox>;
}

export interface WorkspaceBrowser {
  observe(event: IpcMainInvokeEvent, expected?: unknown): Promise<BrowserObservation>;
  propose(observation: BrowserObservation, action: BrowserAction): boolean;
  setAgentControl(actor: { readonly actorId: string; readonly label: string } | null, tabId?: number | null): void;
  setCursor(phase: BrowserCursorPhase, opts?: { readonly x?: number; readonly y?: number; readonly intent?: string; readonly label?: string; readonly bumpClick?: boolean }): void;
  isUserTakeover(): boolean;
  /** Active tab URL even when the browser pane is collapsed, or null. */
  currentUrl?(): string | null;
  takeover(reason?: string): AgentBrowserState;
  handBack(): AgentBrowserState;
  onTakeoverChanged(listener: (paused: boolean) => void): () => void;
  /** For a coding agent outside the window (Codex, Claude): reading and opening pages is free, every click or scroll waits for the user. */
  readonly agent: AgentBrowserDriver;
}

export interface AgentBrowserActResult { readonly ok: boolean; readonly message: string; readonly pending?: boolean }
export interface AgentBrowserDriver {
  open(input: string): Promise<{ readonly url: string; readonly title: string }>;
  read(): Promise<BrowserPageEvidence>;
  mark?(kind: MarkKind, target: number): Promise<AgentBrowserActResult>;
  act(action: BrowserAction): Promise<AgentBrowserActResult>;
  /** Goes back one page in the agent's tab. Optional so test drivers can omit it. */
  back?(): Promise<{ readonly url: string; readonly title: string }>;
  /** What the agent's tab looks like, as a PNG (base64), at most 1280px wide. Optional so test drivers can omit it. */
  screenshot?(): Promise<{ readonly url: string; readonly title: string; readonly width: number; readonly height: number; readonly png: string }>;
}

const AGENT_ACTOR = { actorId: 'agent:browser', label: 'Agent' } as const;
const AGENT_LOAD_WAIT_MS = 15_000;

function viewport(raw: unknown, win: BrowserWindow): Rectangle | null {
  if (!raw || typeof raw !== 'object') return null;
  const { x, y, width, height } = raw as Partial<Rectangle>;
  if (![x, y, width, height].every(n => typeof n === 'number' && Number.isFinite(n))) return null;
  const [maxWidth = 0, maxHeight = 0] = win.getContentSize();
  const left = Math.round(Math.max(0, x!));
  const top = Math.round(Math.max(0, y!));
  const right = Math.round(Math.min(maxWidth, x! + width!));
  const bottom = Math.round(Math.min(maxHeight, y! + height!));
  return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

type BrowserHandler = (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown;

function browserHost(mainWindow: () => BrowserWindow | null, event: IpcMainInvokeEvent): BrowserWindow {
  const win = mainWindow();
  if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
    throw new Error('The workspace browser is available in the main window.');
  }
  return win;
}

/** One set of IPC channels, independent tab sets, navigation, proposals and sessions per conversation. */
export function registerWorkspaceBrowser(mainWindow: () => BrowserWindow | null) {
  const browsers = new Map<string, ReturnType<typeof createBrowser>>();
  const displayed = new Set<string>();
  let owner: BrowserWindow | null = null;
  const dispose = (id: string) => {
    browsers.get(id)?.dispose();
    browsers.delete(id);
    displayed.delete(id);
  };
  const browserFor = (id: string) => {
    const win = mainWindow();
    if (!win || win.isDestroyed()) throw new Error('The SkimpCode window is closed.');
    if (owner !== win) {
      owner = win;
      win.once('closed', () => {
        if (owner !== win) return;
        for (const key of browsers.keys()) dispose(key);
        owner = null;
      });
    }
    let browser = browsers.get(id);
    if (!browser) {
      browser = createBrowser(mainWindow, id);
      browsers.set(id, browser);
    }
    return browser;
  };

  for (const channel of Object.values(channels)) {
    if (channel === channels.state) continue;
    ipcMain.handle(channel, (event, id: unknown = '', ...args: unknown[]) => {
      browserHost(mainWindow, event);
      if (typeof id !== 'string' || id.length > 512) throw new Error('Invalid browser conversation.');
      if (channel === channels.show) {
        displayed.add(id);
      } else if (channel === channels.hide || channel === channels.bounds) {
        // Ignore a late resize or hide for a conversation view that is not currently displayed.
        if (!displayed.has(id)) return;
        if (channel === channels.hide) displayed.delete(id);
      }
      const handler = browserFor(id).handlers.get(channel);
      if (!handler) throw new Error('Unsupported browser operation.');
      return handler(event, ...args);
    });
  }
  return {
    forConversation: (id: string) => browserFor(id).api,
    peekUrl: (id: string) => browsers.get(id)?.api.currentUrl?.() ?? null,
    /** Keeps an app's own sign-in cookies (Set-Cookie lines) in this conversation's browser, for that app only. */
    signIn: (id: string, url: string, cookies: readonly string[]) => browserFor(id).signIn(url, cookies),
    dispose,
  };
}

/** Workspace pages never receive Jargonaut's preload or renderer session. */
function createBrowser(mainWindow: () => BrowserWindow | null, conversationId: string) {
  const handlers = new Map<string, BrowserHandler>();
  const partition = conversationId ? `islx-thread-${randomUUID()}` : null;
  const tabs = new Map<number, WebContentsView>();
  const agentOwnedTabs = new Set<number>();
  const consoleLogs = new Map<number, BrowserConsoleEntry[]>();
  const networkLogs = new Map<number, BrowserNetworkEntry[]>();
  const takeoverListeners = new Set<(paused: boolean) => void>();
  let activeId: number | null = null;
  let bounds: Rectangle | null = null;
  let shown = false;
  let browserSession: Electron.Session | null = null;
  let agentSession: Electron.Session | null = null;
  let revision = 0;
  let proposal: {
    view: BrowserActionProposal;
    observation: BrowserObservation;
    action: BrowserAction;
    expires: number;
    stagedWitness?: StagedBrowserClickWitness;
  } | null = null;
  let agentControl: { actorId: string; actorLabel: string; color: string; controlledTabId: number | null; pausedByUser: boolean } | null = null;
  let cursor: BrowserCursorState | null = null;
  let clickSeq = 0;
  let agentWaiter: { id: string; resolve: (result: AgentBrowserActResult) => void } | null = null;
  const settleAgent = (id: string | null, result: AgentBrowserActResult) => {
    if (!agentWaiter || (id !== null && agentWaiter.id !== id)) return;
    const { resolve } = agentWaiter;
    agentWaiter = null;
    resolve(result);
  };

  const active = () => activeId === null ? undefined : tabs.get(activeId)?.webContents;
  const current = (target: BrowserObservation) => !target.contents.isDestroyed() && active() === target.contents
    && revision === target.revision && target.contents.getURL() === target.url && !target.contents.isLoadingMainFrame();
  const invalidate = () => { revision++; proposal = null; settleAgent(null, { ok: false, message: 'The page changed before the action was approved. Read it again.' }); };
  const protectedReasonForActive = (): string | null => {
    const url = active()?.getURL() ?? '';
    return url ? protectedSurfaceReason(url) : null;
  };
  const notifyTakeover = (paused: boolean) => {
    for (const listener of takeoverListeners) {
      try { listener(paused); } catch { /* ignore listener errors */ }
    }
  };
  const controlSnapshot = (): BrowserAgentControlState | null => {
    if (!agentControl && (activeId === null || !agentOwnedTabs.has(activeId))) return null;
    const reason = protectedReasonForActive();
    const controlled = Boolean(agentControl && activeId !== null && (agentControl.controlledTabId === null || agentControl.controlledTabId === activeId));
    const owned = activeId !== null && agentOwnedTabs.has(activeId);
    const actorId = agentControl?.actorId ?? 'browser-agent';
    return {
      controlled: controlled && !reason,
      owned,
      actorId,
      actorLabel: agentControl?.actorLabel ?? 'Agent',
      color: agentControl?.color ?? workflowColorHex(actorId),
      pausedByUser: Boolean(agentControl?.pausedByUser || reason),
      ...(reason ? { protectedReason: reason } : {}),
    };
  };
  const state = (): AgentBrowserState => {
    const reason = protectedReasonForActive();
    const cCount = activeId !== null ? (consoleLogs.get(activeId)?.length ?? 0) : 0;
    const nCount = activeId !== null ? (networkLogs.get(activeId)?.length ?? 0) : 0;
    return {
      tabs: [...tabs].map(([id, { webContents: contents }]) => ({
        id, url: contents.getURL(), title: (contents.getTitle() || 'New tab').slice(0, 200), loading: contents.isLoading(),
        agentOwned: agentOwnedTabs.has(id),
      })),
      activeId,
      canGoBack: active()?.navigationHistory.canGoBack() ?? false,
      canGoForward: active()?.navigationHistory.canGoForward() ?? false,
      agentControl: controlSnapshot(),
      cursor: agentControl?.pausedByUser || reason ? null : cursor,
      protectedSurface: reason ? { blocked: true, reason } : null,
      consoleCount: cCount,
      networkCount: nCount,
      ...(proposal && proposal.expires > Date.now() && current(proposal.observation) ? { action: proposal.view } : {}),
    };
  };
  const emitState = () => {
    const current = state();
    const win = mainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channels.state, { ...current, conversationId });
    return current;
  };
  const place = () => {
    for (const [id, view] of tabs) {
      const selected = id === activeId && bounds !== null;
      if (selected && bounds) view.setBounds(bounds);
      view.setVisible(selected);
      view.webContents.setAudioMuted(!selected);
    }
  };
  const navigate = (contents: Electron.WebContents, input: unknown) => {
    const url = typeof input === 'string' ? toBrowserUrl(input) : null;
    if (!url) throw new Error('Enter an HTTP or HTTPS address, or a search.');
    void contents.loadURL(url).catch(() => { if (!contents.isDestroyed()) emitState(); });
  };
  /** One hardened session per partition: the owner's browser and the agent's own computer never share cookies. */
  const makeSession = (partition: string): Electron.Session => {
    const ses = session.fromPartition(partition);
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.on('will-download', event => event.preventDefault());
    const pushNetwork = (wcId: number | undefined, entry: BrowserNetworkEntry) => {
      if (typeof wcId !== 'number' || !tabs.has(wcId)) return;
      const list = networkLogs.get(wcId) ?? [];
      list.push(entry);
      if (list.length > MAX_NETWORK_ENTRIES) list.shift();
      networkLogs.set(wcId, list);
    };
    ses.webRequest.onCompleted((details) => {
      pushNetwork(details.webContentsId, {
        method: details.method,
        url: details.url.split('?')[0] ?? details.url,
        statusCode: details.statusCode,
        resourceType: details.resourceType,
        ok: details.statusCode >= 200 && details.statusCode < 400,
        at: Date.now(),
      });
    });
    ses.webRequest.onErrorOccurred((details) => {
      pushNetwork(details.webContentsId, {
        method: details.method,
        url: details.url.split('?')[0] ?? details.url,
        statusCode: null,
        resourceType: details.resourceType,
        ok: false,
        at: Date.now(),
      });
    });
    return ses;
  };
  const open = (win: BrowserWindow, input?: string, forAgent = false) => {
    if (tabs.size >= MAX_TABS) throw new Error(`Close a tab before opening more than ${MAX_TABS}.`);
    if (input !== undefined && (typeof input !== 'string' || !toBrowserUrl(input))) throw new Error('Enter a valid web address.');
    const ses = forAgent
      ? (agentSession ??= makeSession(partition ? `${partition}-agent` : 'persist:islx-agent-computer'))
      : (browserSession ??= makeSession(partition ?? 'persist:jargonaut-workspace-browser'));
    const view = new WebContentsView({ webPreferences: {
      session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false,
    } });
    const contents = view.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => { if (!isWebUrl(url)) event.preventDefault(); });
    contents.on('will-redirect', (event, url) => { if (!isWebUrl(url)) event.preventDefault(); });
    contents.on('will-frame-navigate', event => { if (event.isMainFrame && !isWebUrl(event.url)) event.preventDefault(); });
    contents.on('console-message', (event) => {
      const normalized = normalizeConsoleMessage(event.level, event.message, event.sourceId, event.lineNumber);
      if (!normalized) return;
      const list = consoleLogs.get(contents.id) ?? [];
      list.push(normalized);
      if (list.length > MAX_CONSOLE_ENTRIES) list.shift();
      consoleLogs.set(contents.id, list);
      if (normalized.level === 'error' && contents.id === activeId) emitState();
    });
    const changed = () => {
      if (!tabs.has(contents.id)) return;
      if (contents.id === activeId && agentControl && !agentControl.pausedByUser && protectedReasonForActive()) {
        agentControl.pausedByUser = true;
        proposal = null;
        notifyTakeover(true);
      }
      emitState();
    };
    contents.on('did-start-loading', changed);
    contents.on('did-start-navigation', event => { if (event.isMainFrame && activeId === contents.id) { invalidate(); changed(); } });
    contents.on('did-stop-loading', changed);
    contents.on('did-navigate', changed);
    contents.on('did-navigate-in-page', changed);
    contents.on('page-title-updated', changed);
    contents.on('before-input-event', (event, input) => {
      if (shown && contents.id === activeId && input.type === 'keyDown' &&
        ((input.control && input.code === 'Backquote') || ((input.meta || input.control) && input.code === 'KeyJ'))) {
        event.preventDefault();
        if (!win.isDestroyed()) win.webContents.send('workspace:terminal-toggle', conversationId);
      }
    });
    tabs.set(contents.id, view);
    if (forAgent) agentOwnedTabs.add(contents.id);
    activeId = contents.id;
    win.contentView.addChildView(view);
    place();
    if (input || process.env.JARGONAUT_BACKGROUND_TEST !== '1') navigate(contents, input ?? BROWSER_HOME);
  };
  const close = (win: BrowserWindow, id: number) => {
    const view = tabs.get(id);
    if (!view) return;
    const order = [...tabs.keys()];
    tabs.delete(id);
    agentOwnedTabs.delete(id);
    consoleLogs.delete(id);
    networkLogs.delete(id);
    if (agentControl?.controlledTabId === id) {
      agentControl = null;
      cursor = null;
    }
    if (id === activeId) activeId = order[order.indexOf(id) + 1] ?? order[order.indexOf(id) - 1] ?? null;
    win.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed()) view.webContents.close();
  };
  const host = (event: IpcMainInvokeEvent) => browserHost(mainWindow, event);
  const agentWindow = () => {
    const win = mainWindow();
    if (!win || win.isDestroyed()) throw new Error('The SkimpCode window is closed.');
    return win;
  };
  const hide = () => {
    shown = false;
    bounds = null;
    place();
  };
  const dispose = () => {
    invalidate();
    const win = mainWindow();
    const pages = [...tabs.values()];
    tabs.clear();
    activeId = null;
    shown = false;
    for (const view of pages) {
      if (win && !win.isDestroyed()) win.contentView.removeChildView(view);
      if (!view.webContents.isDestroyed()) view.webContents.close();
    }
    for (const ses of [agentSession, browserSession]) {
      ses?.webRequest.onCompleted(null);
      ses?.webRequest.onErrorOccurred(null);
    }
  };

  const signIn = async (url: string, cookies: readonly string[]) => {
    const ses = browserSession ??= makeSession(partition ?? 'persist:jargonaut-workspace-browser');
    for (const line of cookies) {
      const pair = line.split(';')[0]!;
      const at = pair.indexOf('=');
      if (at > 0) await ses.cookies.set({ url, name: pair.slice(0, at).trim(), value: pair.slice(at + 1).trim(), httpOnly: true, sameSite: 'lax' });
    }
  };

  /** Reading needs no visible pane; an action does, so the user sees what they approve. */
  async function observe(expected: unknown, actionable: boolean, needsPane = true): Promise<BrowserObservation> {
    const contents = active();
    const url = contents?.getURL() ?? '';
    if ((needsPane && (!shown || !bounds)) || !contents || !isWebUrl(url) || contents.isLoadingMainFrame()) throw new Error('Open a page in the workspace browser and let it finish loading first.');
    if (actionable && agentControl?.pausedByUser) {
      throw new Error('The browser is paused for user takeover. Hand control back to resume agent actions.');
    }
    const blockedReason = actionable ? protectedSurfaceReason(url) : null;
    if (blockedReason) {
      if (agentControl) {
        agentControl.pausedByUser = true;
        notifyTakeover(true);
      }
      emitState();
      throw new Error(blockedReason);
    }
    if (expected !== undefined && (!expected || typeof expected !== 'object'
      || (expected as { id?: unknown }).id !== contents.id || (expected as { url?: unknown }).url !== url)) {
      throw new Error('The selected browser tab changed. Review the page and send the request again.');
    }
    const observedRevision = revision;
    const id = actionable ? randomUUID() : null;
    const raw: unknown = await contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{ code: 'globalThis.__pilotRemoveIndicator?.();' + observePageScript(id) }]);
    const evidence = readEvidence(raw, url, contents.isDestroyed() ? '' : contents.getTitle());
    if (!evidence) throw new Error('The page could not be read.');
    const controlBoxes = new Map<number, UiControlCssBox>();
    if (raw && typeof raw === 'object' && Array.isArray((raw as { controls?: unknown }).controls)) {
      for (const item of (raw as { controls: ReadonlyArray<Record<string, unknown>> }).controls) {
        const cid = item?.id;
        const box = item?.cssBox as Partial<UiControlCssBox> | undefined;
        if (
          typeof cid === 'number' &&
          box &&
          [box.xCssPx, box.yCssPx, box.widthCssPx, box.heightCssPx].every(n => typeof n === 'number' && Number.isFinite(n))
        ) {
          controlBoxes.set(cid, {
            xCssPx: box.xCssPx!,
            yCssPx: box.yCssPx!,
            widthCssPx: box.widthCssPx!,
            heightCssPx: box.heightCssPx!,
          });
        }
      }
    }
    let capturedFrame: CapturedBrowserFrame | undefined;
    if (actionable && typeof contents.capturePage === 'function' && !contents.isDestroyed()) {
      try {
        const img = await contents.capturePage();
        const sz = img.getSize();
        const bitmap = img.toBitmap();
        if (sz.width > 0 && sz.height > 0 && bitmap.length === sz.width * sz.height * 4) {
          const dpr = Math.round((contents.getZoomFactor?.() ?? 1) * 1_000);
          capturedFrame = {
            rgbaBytes: bgraToRgba(bitmap),
            widthPx: sz.width,
            heightPx: sz.height,
            dprMilli: Math.max(500, Math.min(8_000, dpr)),
          };
        }
      } catch {
        // Fallback cleanly if headless/virtualized WebContents cannot capture pixels
      }
    }
    const observation: BrowserObservation = {
      evidence,
      id,
      contents,
      revision: observedRevision,
      url,
      ...(capturedFrame ? { capturedFrame } : {}),
      ...(controlBoxes.size > 0 ? { controlBoxes } : {}),
    };
    if (!current(observation) || (needsPane && !shown)) throw new Error('The browser page changed while it was being read.');
    return observation;
  }

  handlers.set(channels.observe, async (event, target) => { host(event); return (await observe(target, false)).evidence; });
  handlers.set(channels.pick, async (event) => {
    host(event);
    const contents = active();
    const url = contents?.getURL() ?? '';
    if (!contents || !shown || !isWebUrl(url)) throw new Error('Open a page in the workspace browser first.');
    contents.focus();
    const raw = await contents.executeJavaScriptInIsolatedWorld(PICK_WORLD, [{ code: PICK_ELEMENT_SCRIPT }], true) as Record<string, unknown> | null;
    if (!raw || typeof raw.selector !== 'string') return null;
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
    return { url, selector: str(raw.selector, 300), tag: str(raw.tag, 40), text: str(raw.text, 200), html: str(raw.html, 600) };
  });
  handlers.set(channels.takeover, (event) => {
    host(event);
    if (!agentControl) {
      agentControl = {
        actorId: 'browser-user',
        actorLabel: 'Agent',
        color: workflowColorHex('browser-user'),
        controlledTabId: activeId,
        pausedByUser: true,
      };
    } else {
      agentControl.pausedByUser = true;
    }
    proposal = null;
    cursor = null;
    notifyTakeover(true);
    return emitState();
  });
  handlers.set(channels.handBack, (event) => {
    host(event);
    const reason = protectedReasonForActive();
    if (reason) throw new Error(reason);
    if (agentControl) {
      agentControl.pausedByUser = false;
      notifyTakeover(false);
    }
    return emitState();
  });
  handlers.set(channels.telemetry, async (event): Promise<BrowserTelemetrySnapshot> => {
    host(event);
    const contents = active();
    const tabId = activeId;
    const url = contents?.getURL() ?? '';
    const reason = url ? protectedSurfaceReason(url) : null;
    let webMcpTools: BrowserWebMcpTool[] = [];
    if (contents && !contents.isDestroyed() && isWebUrl(url) && !reason) {
      const rawTools = await contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{ code: discoverWebMcpScript() }]).catch(() => []);
      webMcpTools = sanitizeWebMcpTools(rawTools);
    }
    return {
      tabId,
      url,
      console: tabId !== null ? [...(consoleLogs.get(tabId) ?? [])] : [],
      network: tabId !== null ? [...(networkLogs.get(tabId) ?? [])] : [],
      webMcpTools,
      protectedReason: reason,
    };
  });
  handlers.set(channels.webmcpList, async (event) => {
    host(event);
    const contents = active();
    const url = contents?.getURL() ?? '';
    if (!contents || contents.isDestroyed() || !isWebUrl(url)) return { ok: false, tools: [], error: 'Open an HTTP/HTTPS page first.' };
    const reason = protectedSurfaceReason(url);
    if (reason) return { ok: false, tools: [], error: reason };
    const raw = await contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{ code: discoverWebMcpScript() }]).catch(() => []);
    return { ok: true, tools: sanitizeWebMcpTools(raw) };
  });
  handlers.set(channels.webmcpCall, async (event, nameRaw: unknown, argsJsonRaw: unknown) => {
    const win = host(event);
    const contents = active();
    const url = contents?.getURL() ?? '';
    if (!contents || contents.isDestroyed() || !isWebUrl(url)) return { ok: false, error: 'Open an HTTP/HTTPS page first.' };
    const reason = protectedSurfaceReason(url);
    if (reason) return { ok: false, error: reason };
    const name = typeof nameRaw === 'string' ? nameRaw.trim() : '';
    const args = parseWebMcpArgs(typeof argsJsonRaw === 'string' ? argsJsonRaw : '{}');
    if (!name || name.length > 128 || !args) return { ok: false, error: 'Invalid WebMCP tool name or arguments.' };
    const approved = await dialog.showMessageBox(win, {
      type: 'warning',
      message: `Run page tool “${name}”?`,
      detail: `Origin: ${url}\nArguments: ${JSON.stringify(args).slice(0, 300)}`,
      buttons: ['Run Tool', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    });
    if (approved.response !== 0) return { ok: false, error: 'WebMCP tool call cancelled.' };
    const res = await contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{ code: invokeWebMcpScript(name, args) }]).catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : String(err) })) as { ok?: boolean; result?: unknown; error?: string };
    if (!res?.ok) return { ok: false, error: res?.error ?? 'Tool execution failed.' };
    const resultJson = JSON.stringify(res.result ?? null);
    if (Buffer.byteLength(resultJson, 'utf8') > 64 * 1024) return { ok: false, error: 'Tool result exceeds 64 KiB.' };
    return { ok: true, resultJson };
  });
  handlers.set(channels.decide, async (event, id: unknown, decision: unknown) => {
    const win = host(event);
    const pending = proposal;
    if (!pending || id !== pending.view.id || (decision !== 'approve' && decision !== 'dismiss')) return { ok: false, message: 'This browser action is no longer available.' };
    // Detach the waiting agent first: an approved click navigates, and that must not read as "page changed".
    const waiter = agentWaiter?.id === pending.view.id ? agentWaiter : null;
    if (waiter) agentWaiter = null;
    const result = await decide(win, pending, decision);
    waiter?.resolve(decision === 'dismiss' ? { ok: false, message: 'The user dismissed this browser action.' } : result);
    return result;
  });
  /** `confirm: false` is the agent path: the owner chose no prompts, so only the automatic checks below stand. */
  async function decide(win: BrowserWindow, pending: NonNullable<typeof proposal>, decision: 'approve' | 'dismiss', confirm = true): Promise<{ ok: boolean; message: string }> {
    proposal = null;
    emitState();
    if (decision === 'dismiss') return { ok: true, message: 'Browser action dismissed.' };
    const stillAvailable = () => shown && bounds !== null && pending.expires > Date.now() && current(pending.observation);
    if (!stillAvailable()) return { ok: false, message: 'The browser page changed or the action expired. Ask again.' };
    if (confirm) {
      const result = await dialog.showMessageBox(win, {
        type: 'warning', message: 'Perform this browser action?',
        detail: `${pending.view.label}\n${pending.view.url}\n\nThis performs one action in the selected browser tab.`,
        buttons: ['Perform Action', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      });
      if (result.response !== 0) { record('browser.action', { kind: pending.action.kind, status: 'declined' }); return { ok: false, message: 'Browser action cancelled.' }; }
      if (!stillAvailable()) return { ok: false, message: 'The browser page changed. Ask again.' };
    }
    const { contents, url } = pending.observation;
    if (pending.action.kind === 'click' && pending.stagedWitness) {
      if (typeof contents.capturePage !== 'function' || contents.isDestroyed()) {
        record('browser.action', { kind: pending.action.kind, status: 'visual_witness_unavailable' });
        return { ok: false, message: 'Boundary B7 visual witness capture unavailable; click refused.' };
      }
      const liveImg = await contents.capturePage().catch(() => null);
      const liveSz = liveImg?.getSize();
      const liveBitmap = liveImg?.toBitmap();
      if (!liveSz || !liveBitmap || liveSz.width <= 0 || liveSz.height <= 0 || liveBitmap.length !== liveSz.width * liveSz.height * 4) {
        record('browser.action', { kind: pending.action.kind, status: 'visual_witness_unavailable' });
        return { ok: false, message: 'Boundary B7 live framebuffer unavailable; click refused.' };
      }
      const liveCheck = verifyAndCommitBrowserClickWitness({
        witness: pending.stagedWitness,
        livePageUrl: url,
        liveRgbaBytes: bgraToRgba(liveBitmap),
        liveWidthPx: liveSz.width,
        liveHeightPx: liveSz.height,
        liveDprMilli: pending.observation.capturedFrame?.dprMilli ?? 1_000,
      });
      if (!liveCheck.ok) {
        record('browser.action', { kind: pending.action.kind, status: 'visual_witness_drift_refused', code: liveCheck.code, subcode: liveCheck.subcode });
        return { ok: false, message: liveCheck.reason ?? 'Boundary B7 detected visual drift over the target control; click refused.' };
      }
    }
    const acted = await contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{ code: browserActionScript(pending.view.id, pending.action, url) }]).catch(() => false);
    record('browser.action', { kind: pending.action.kind, status: acted === true ? 'performed' : 'unavailable' });
    if (acted === true) {
      const targetControl = pending.action.kind === 'click'
        ? pending.observation.evidence.controls.find(c => c.id === (pending.action as { target: number }).target)
        : undefined;
      const box = targetControl && pending.observation.controlBoxes?.get(targetControl.id);
      if (box && !contents.isDestroyed()) {
        void contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{ code: indicatorScript('point', {
          x: box.xCssPx, y: box.yCssPx, width: box.widthCssPx, height: box.heightCssPx,
        }, url) }]).catch(() => {});
      }
      cursor = {
        active: false,
        x: targetControl?.point?.x ?? 0.5,
        y: targetControl?.point?.y ?? 0.5,
        phase: 'done',
        clickSeq: ++clickSeq,
        intent: pending.view.label,
        label: agentControl?.actorLabel ?? 'Agent',
      };
      emitState();
    }
    return acted === true ? { ok: true, message: 'Browser action performed.' } : { ok: false, message: 'The control is no longer available. Ask again.' };
  }

  handlers.set(channels.show, (event, input) => {
    const win = host(event);
    shown = true;
    bounds = viewport(input, win);
    if (!tabs.size) open(win);
    place();
    return emitState();
  });
  handlers.set(channels.bounds, (event, input) => {
    const win = host(event);
    if (shown) { bounds = viewport(input, win); place(); }
  });
  handlers.set(channels.hide, event => { host(event); hide(); });
  handlers.set(channels.command, (event, input: unknown) => {
    const win = host(event);
    if (!input || typeof input !== 'object') throw new Error('Invalid browser command.');
    const command = input as { kind?: unknown; input?: unknown; id?: unknown };
    const previous = activeId;
    const contents = active();
    switch (command.kind) {
      case 'navigate': if (contents) navigate(contents, command.input); else open(win, command.input as string); break;
      case 'back': if (contents?.navigationHistory.canGoBack()) contents.navigationHistory.goBack(); break;
      case 'forward': if (contents?.navigationHistory.canGoForward()) contents.navigationHistory.goForward(); break;
      case 'reload': contents?.reload(); break;
      case 'devtools': if (contents && !contents.isDevToolsOpened()) contents.openDevTools({ mode: 'detach', activate: true }); else contents?.devToolsWebContents?.focus(); break;
      case 'stop': contents?.stop(); break;
      case 'new-tab': open(win, command.input as string | undefined); break;
      case 'close-tab': if (typeof command.id === 'number') close(win, command.id); break;
      case 'select-tab': if (typeof command.id === 'number' && tabs.has(command.id)) activeId = command.id; break;
      default: throw new Error('Unsupported browser command.');
    }
    if (activeId !== previous) invalidate();
    place();
    return emitState();
  });
  const api: WorkspaceBrowser = {
    observe: (event, expected) => { host(event); return observe(expected, true); },
    propose(observation, action) {
      if (!observation.id || !shown || !current(observation) || agentControl?.pausedByUser) return false;
      const control = action.kind === 'click' ? observation.evidence.controls.find(item => item.id === action.target) : null;
      if (action.kind === 'click' && !control) return false;
      let stagedWitness: StagedBrowserClickWitness | undefined;
      if (action.kind === 'click' && control && observation.capturedFrame) {
        const cssBox = observation.controlBoxes?.get(control.id);
        if (cssBox) {
          const staged = stageBrowserClickWithVisualWitness({
            snapshotId: observation.id,
            pageUrl: observation.url,
            control: {
              selector: `control:${control.id}:${control.kind}`,
              kind: control.kind,
              label: control.label,
              cssBox,
            },
            rgbaBytes: observation.capturedFrame.rgbaBytes,
            widthPx: observation.capturedFrame.widthPx,
            heightPx: observation.capturedFrame.heightPx,
            dprMilli: observation.capturedFrame.dprMilli,
            actionDerivedFromUntrustedSignal: false,
            ownerApprovedExplicitly: false,
          });
          if (!staged.ok || !staged.witness) {
            record('browser.action', { kind: action.kind, status: 'b7_stage_refused', code: staged.code });
            return false;
          }
          stagedWitness = staged.witness;
        }
      }
      const label = action.kind === 'scroll' ? `Scroll ${action.direction}` : `Click “${control!.label}”${control!.destination ? ` → ${control!.destination}` : ''}`;
      proposal = {
        observation,
        action,
        view: { id: observation.id, label, url: observation.evidence.url },
        expires: Date.now() + PROPOSAL_MS,
        ...(stagedWitness ? { stagedWitness } : {}),
      };
      cursor = {
        active: true,
        x: control?.point?.x ?? 0.5,
        y: control?.point?.y ?? 0.5,
        phase: action.kind === 'click' ? 'clicking' : 'scrolling',
        clickSeq,
        intent: label,
        label: agentControl?.actorLabel ?? 'Agent',
      };
      emitState();
      return true;
    },
    setAgentControl(actor, tabId = activeId) {
      if (!actor) {
        agentControl = null;
        cursor = null;
        emitState();
        return;
      }
      if (tabId !== null) agentOwnedTabs.add(tabId);
      const reason = protectedReasonForActive();
      agentControl = {
        actorId: actor.actorId,
        actorLabel: sanitizeWorkflowLabel(actor.label),
        color: workflowColorHex(actor.actorId),
        controlledTabId: tabId,
        pausedByUser: Boolean(reason),
      };
      emitState();
    },
    setCursor(phase, opts = {}) {
      if (agentControl?.pausedByUser) return;
      cursor = {
        active: phase !== 'idle' && phase !== 'done',
        x: opts.x ?? cursor?.x ?? 0.5,
        y: opts.y ?? cursor?.y ?? 0.5,
        phase,
        clickSeq: opts.bumpClick ? ++clickSeq : clickSeq,
        ...(opts.intent ? { intent: opts.intent.slice(0, 120) } : {}),
        ...(opts.label ? { label: sanitizeWorkflowLabel(opts.label) } : agentControl ? { label: agentControl.actorLabel } : {}),
      };
      emitState();
    },
    currentUrl() {
      const contents = active();
      return contents && !contents.isDestroyed() ? contents.getURL() || null : null;
    },
    isUserTakeover() {
      return Boolean(agentControl?.pausedByUser || protectedReasonForActive());
    },
    takeover(reason) {
      if (!agentControl) {
        agentControl = {
          actorId: 'browser-user',
          actorLabel: 'Agent',
          color: workflowColorHex('browser-user'),
          controlledTabId: activeId,
          pausedByUser: true,
        };
      } else {
        agentControl.pausedByUser = true;
      }
      proposal = null;
      cursor = null;
      if (reason) record('browser.takeover', { reason });
      notifyTakeover(true);
      return emitState();
    },
    handBack() {
      const reason = protectedReasonForActive();
      if (reason) throw new Error(reason);
      if (agentControl) {
        agentControl.pausedByUser = false;
        notifyTakeover(false);
      }
      return emitState();
    },
    onTakeoverChanged(listener) {
      takeoverListeners.add(listener);
      return () => { takeoverListeners.delete(listener); };
    },
    agent: {
      async open(input) {
        const win = agentWindow();
        if (agentControl?.pausedByUser) throw new Error('The user has taken over the browser. Wait for them to hand it back.');
        // The agent browses on its own computer: its own tab in its own session, never the owner's tab or logins.
        const mine = [...tabs.keys()].find((id) => agentOwnedTabs.has(id));
        if (mine !== undefined) {
          activeId = mine;
          place();
          navigate(tabs.get(mine)!.webContents, input);
        } else {
          open(win, input, true);
        }
        // Brings the Browser panel up on the agent's tab.
        api.setAgentControl(AGENT_ACTOR, activeId);
        const page = active()!;
        await new Promise<void>((done) => {
          const timer = setTimeout(done, AGENT_LOAD_WAIT_MS);
          const finish = () => { clearTimeout(timer); done(); };
          if (!page.isLoadingMainFrame()) setTimeout(() => (page.isLoading() ? page.once('did-stop-loading', finish) : finish()), 50);
          else page.once('did-stop-loading', finish);
        });
        return { url: page.getURL(), title: page.getTitle() };
      },
      async read() {
        agentWindow();
        return (await observe(undefined, false, false)).evidence;
      },
      async screenshot() {
        agentWindow();
        const contents = active();
        const url = contents?.getURL() ?? '';
        if (!contents || contents.isDestroyed() || !isWebUrl(url)) throw new Error('Open a page in the workspace browser first.');
        if (contents.isLoadingMainFrame()) throw new Error('The page is still loading. Try again in a moment.');
        const img = await contents.capturePage();
        const { width, height } = img.getSize();
        if (!width || !height) throw new Error('The page has nothing to show yet (it may be hidden or still painting).');
        // Wide enough to read UI text, small enough not to flood the agent's context.
        const scaled = width > 1280 ? img.resize({ width: 1280, quality: 'good' }) : img;
        const size = scaled.getSize();
        return { url, title: contents.getTitle(), width: size.width, height: size.height, png: scaled.toPNG().toString('base64') };
      },
      async mark(kind, target) {
        agentWindow();
        const observation = await observe(undefined, true);
        const box = observation.controlBoxes?.get(target);
        if (!box || !current(observation) || api.isUserTakeover() || !shown) {
          throw new Error('The target is unavailable. Read the visible browser page again.');
        }
        const ok = await observation.contents.executeJavaScriptInIsolatedWorld(EVIDENCE_WORLD, [{
          code: indicatorScript(kind, { x: box.xCssPx, y: box.yCssPx, width: box.widthCssPx, height: box.heightCssPx }, observation.url),
        }]);
        return { ok: ok === true, message: ok ? 'Target marked.' : 'Target no longer visible.' };
      },
      async act(action) {
        const win = agentWindow();
        if (!shown) throw new Error('The Browser panel is closed. Ask the user to open it (More tools → Browser) so they can watch.');
        if (!agentControl) api.setAgentControl(AGENT_ACTOR);
        const observation = await observe(undefined, true);
        if (!api.propose(observation, action)) throw new Error(action.kind === 'click' ? `No link or button ${action.target} on this page. Read it again.` : 'The browser cannot take this action now.');
        settleAgent(null, { ok: false, message: 'Replaced by a newer browser action.' });
        // No prompts: the action runs at once; the visual witness and protected-page checks in decide still apply.
        return decide(win, proposal!, 'approve', false);
      },
      async back() {
        agentWindow();
        const contents = active();
        if (!contents || contents.isDestroyed()) throw new Error('Open a page in the workspace browser first.');
        if (!contents.navigationHistory.canGoBack()) return { url: contents.getURL(), title: contents.getTitle() };
        contents.navigationHistory.goBack();
        await new Promise<void>((resolve) => {
          const done = () => { clearTimeout(t); resolve(); };
          const t = setTimeout(done, AGENT_LOAD_WAIT_MS);
          contents.once('did-stop-loading', done);
        });
        return { url: contents.getURL(), title: contents.getTitle() };
      },
    },
  };
  return { api, hide, dispose, handlers, signIn };
}

/** Own world so a pick never touches page scripts or evidence reads. */
const PICK_WORLD = 1205;

/** Highlights the element under the pointer; a click resolves with it, Escape with null. */
const PICK_ELEMENT_SCRIPT = `new Promise((resolve) => {
  window.__islxPickCancel?.();
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #e5484d;background:#e5484d1f;border-radius:3px;transition:all .06s';
  const tip = document.createElement('div');
  tip.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;font:11px/1.4 ui-monospace,Menlo,monospace;color:#fff;background:#e5484d;padding:2px 6px;border-radius:4px;white-space:nowrap';
  document.documentElement.append(box, tip);
  let cur = null;
  const sel = (el) => {
    if (el.id) return '#' + CSS.escape(el.id);
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && n !== document.body && parts.length < 5; n = n.parentElement) {
      if (n.id) { parts.unshift('#' + CSS.escape(n.id)); break; }
      let p = n.tagName.toLowerCase();
      const cls = [...n.classList].filter((c) => /^[a-z][\\w-]*$/i.test(c)).slice(0, 2);
      if (cls.length) p += '.' + cls.join('.');
      const sib = n.parentElement ? [...n.parentElement.children].filter((c) => c.tagName === n.tagName) : [];
      if (sib.length > 1) p += ':nth-of-type(' + (sib.indexOf(n) + 1) + ')';
      parts.unshift(p);
    }
    return parts.join(' > ');
  };
  const move = (e) => {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || el === cur) return;
    cur = el;
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    tip.textContent = el.tagName.toLowerCase() + (el.classList[0] ? '.' + el.classList[0] : '') + '  ' + Math.round(r.width) + '×' + Math.round(r.height);
    Object.assign(tip.style, { left: Math.max(4, r.left) + 'px', top: Math.max(4, r.top - 22) + 'px' });
  };
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
  const done = (value) => {
    removeEventListener('mousemove', move, true);
    removeEventListener('click', click, true);
    removeEventListener('mousedown', stop, true);
    removeEventListener('mouseup', stop, true);
    removeEventListener('keydown', key, true);
    box.remove(); tip.remove();
    window.__islxPickCancel = undefined;
    resolve(value);
  };
  const click = (e) => {
    stop(e);
    const el = cur || e.target;
    const html = el.outerHTML.replace(/\\s+/g, ' ');
    done({ selector: sel(el), tag: el.tagName.toLowerCase(), text: (el.innerText || '').trim().replace(/\\s+/g, ' '), html });
  };
  const key = (e) => { if (e.key === 'Escape') { stop(e); done(null); } };
  window.__islxPickCancel = () => done(null);
  addEventListener('mousemove', move, true);
  addEventListener('mousedown', stop, true);
  addEventListener('mouseup', stop, true);
  addEventListener('click', click, true);
  addEventListener('keydown', key, true);
})`;
