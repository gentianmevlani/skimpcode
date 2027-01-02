/**
 * SkimpCode Unified Desktop — Sandboxed Preload Bridge (`islx-commercial/surfaces/desktop-preload.ts`).
 *
 * Exposes:
 *   1. Canonical Single-Bridge Workspace Contract (`window.islxWorkspace`, `islx.workspace-bridge/v1`,
 *      `islx.workspace-contract/v1`) backed by `@islx/workspace-host` (`IslxWorkspaceController`).
 *   2. Tracked Compatibility Shims (`LEGACY_BRIDGE_MIGRATION_MANIFEST`):
 *      `window.islx`, `window.wholestackCalendar`, `window.wholestackNativeMac`,
 *      `window.morfHomeFeeds`, `window.jargonaut`,
 *      `window.wholestackAgentHub`, `window.volitionHub`, `window.wholestackRepoStudio`,
 *      `window.jargonautBrowser`, `window.wholestackExecution`, and `window.wholestackCanvas`.
 *
 * Imports ONLY `electron` at runtime so `sandbox: true` and `contextIsolation: true` hold
 * across every BrowserWindow with zero external filesystem dependencies.
 */
import { exposeMyBusiness } from '@skimpcode/my-business-bridges';
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { IslxCanonicalWorkspaceBridge } from '../../src/workspace-product/workspaceClient.js';

export type { IslxCanonicalWorkspaceBridge };

// Multi-widget surfaces (e.g. Studio Home cards + split panes) legitimately attach >10 listeners.
ipcRenderer.setMaxListeners?.(128);

const AGENT_HUB_REQUEST_CHANNEL = 'agent-hub:request';

const WORKSPACE_METHODS = [
  'listWorktrees',
  'gitDiff',
  'atlasQuery',
  'atlasRevealFile',
  'atlasOpenFile',
  'studioPreviewShow',
  'studioPreviewBounds',
  'studioPreviewHide',
  'studioPreviewPick',
  'studioPreviewPickCancel',
  'smartRouterState',
  'smartRouterConfigure',
  'smartRouterSetCerebrasKey',
  'smartRouterSetOpenRouterKey',
  'smartRouterAddOpenRouterModel',
  'smartRouterPreview',
  'morfMigration',
] as const;

type WorkspaceMethodName = (typeof WORKSPACE_METHODS)[number];

const BROWSER_CHANNELS = {
  show: 'browser:show',
  bounds: 'browser:bounds',
  hide: 'browser:hide',
  command: 'browser:command',
  observe: 'browser:observe',
  decide: 'browser:decide',
  pick: 'browser:pick',
  takeover: 'browser:takeover',
  handBack: 'browser:hand-back',
  telemetry: 'browser:telemetry',
  webmcpList: 'browser:webmcp-list',
  webmcpCall: 'browser:webmcp-call',
  state: 'browser:state',
} as const;

const EXECUTION_CHANNELS = {
  spawn: 'execution:spawn',
  kill: 'execution:kill',
  write: 'execution:write',
  resize: 'execution:resize',
  list: 'execution:list',
  get: 'execution:get',
  stateChanged: 'execution:state-changed',
  output: 'execution:output',
  diagnostic: 'execution:diagnostic',
} as const;

type Unsubscribe = () => void;

/**
 * Subscribes to an IPC channel, strips the raw Electron `IpcRendererEvent` so it never crosses
 * the contextBridge, validates the callback, and returns an idempotent unsubscribe closure.
 */
function listen<T = unknown>(channel: string): (listener: (payload: T) => void) => Unsubscribe {
  return (listener: (payload: T) => void): Unsubscribe => {
    if (typeof listener !== 'function') {
      throw new TypeError(`Expected a function listener for channel "${channel}".`);
    }
    let active = true;
    const handler = (_event: IpcRendererEvent, payload: unknown) => {
      listener(payload as T);
    };
    ipcRenderer.on(channel, handler);
    return () => {
      if (!active) return;
      active = false;
      ipcRenderer.removeListener(channel, handler);
    };
  };
}

/**
 * Variadic / mapped variant of `listen` for multi-argument, boolean-coerced, or signal-only events.
 */
function listenMapped<Out extends unknown[]>(
  channel: string,
  mapArgs: (...raw: unknown[]) => Out,
): (listener: (...args: Out) => void) => Unsubscribe {
  return (listener: (...args: Out) => void): Unsubscribe => {
    if (typeof listener !== 'function') {
      throw new TypeError(`Expected a function listener for channel "${channel}".`);
    }
    let active = true;
    const handler = (_event: IpcRendererEvent, ...raw: unknown[]) => {
      listener(...mapArgs(...raw));
    };
    ipcRenderer.on(channel, handler);
    return () => {
      if (!active) return;
      active = false;
      ipcRenderer.removeListener(channel, handler);
    };
  };
}

const listenSignal = (channel: string) =>
  listenMapped<[]>(channel, () => []);

function exposeBridge<T extends Record<string, unknown>>(apiKey: string, api: T): void {
  try {
    contextBridge.exposeInMainWorld(apiKey, api);
  } catch (err) {
    console.error(`[desktop-preload] Failed to expose window.${apiKey}:`, err);
  }
}

/* ---------------- 0. Canonical Singularity Workspace Bridge (v1) ---------------- */
const canonicalWorkspaceBridge: IslxCanonicalWorkspaceBridge = {
  schema: 'islx.workspace-bridge/v1',
  contractVersion: 'islx.workspace-contract/v1',
  invoke: (commandEnvelope: Record<string, unknown>) =>
    ipcRenderer.invoke('islx-workspace:invoke', commandEnvelope),
  onEvent: listen('islx-workspace:event'),
};

exposeBridge('islxWorkspace', canonicalWorkspaceBridge as unknown as Record<string, unknown>);

/* ---------------- 1. SkimpCode Living Desktop & Studio Compatibility Bridge ---------------- */
const islxBridge = {
  getRuntimeIdentity: () => ipcRenderer.invoke('islx:runtime-identity'),
  getIntelligenceLedger: () => ipcRenderer.invoke('islx:intelligence-ledger'),
  intelligenceEfficiencyReport: (opts?: unknown) =>
    ipcRenderer.invoke('islx:intelligenceEfficiencyReport', opts ?? {}),
  intelligenceEfficiencyExport: (format: string, opts?: unknown) =>
    ipcRenderer.invoke('islx:intelligenceEfficiencyExport', format, opts ?? {}),
  getSnapshot: () => ipcRenderer.invoke('islx:snapshot'),
  refreshRepo: (repoRoot?: string) => ipcRenderer.invoke('islx:refresh-repo', repoRoot),
  pickRepository: () => ipcRenderer.invoke('islx:pick-repo'),
  listStarters: () => ipcRenderer.invoke('islx:starters'),
  createStarter: (slug: string, parent?: string, kind?: string) =>
    ipcRenderer.invoke('islx:create-starter', slug, parent, kind),

  // Interactive shell on a pseudo-terminal (electron/workspace-pty.ts).
  ptyOpen: (cwd: string, cols: number, rows: number): Promise<{ id: string; shell: string }> =>
    ipcRenderer.invoke('workspace-pty:open', cwd, cols, rows),
  ptyWrite: (id: string, data: string) => ipcRenderer.invoke('workspace-pty:write', id, data),
  ptyResize: (id: string, cols: number, rows: number) =>
    ipcRenderer.invoke('workspace-pty:resize', id, cols, rows),
  ptyClose: (id: string) => ipcRenderer.invoke('workspace-pty:close', id),
  onPtyData: listen<{ id: string; data: string }>('workspace-pty:data'),
  onPtyExit: listen<{ id: string; code: number | null }>('workspace-pty:exit'),

  /** Plan mode for a conversation: pass `on` to set it, leave it out to read it. */
  planMode: (conversationId: string, on?: boolean): Promise<boolean> =>
    ipcRenderer.invoke('islx:plan-mode', conversationId, on),
  /** Pull request for the open project: status · draft · create · review · post. */
  pr: (op: 'status' | 'draft' | 'create' | 'review' | 'post', payload?: Record<string, unknown>): Promise<any> =>
    ipcRenderer.invoke('islx:pr', op, payload),
  /** Home › Tools & Stats: components, live model/harness/media leaderboards, and Railway for the open project. */
  components: (op: 'list' | 'remove' | 'put' | 'match' | 'shot' | 'models' | 'spaces' | 'launch' | 'roast' | 'harnesses' | 'stats' | 'give' | 'business', payload?: Record<string, unknown>): Promise<any> =>
    ipcRenderer.invoke('islx:components', op, payload),
  railway: (op: 'status' | 'install' | 'login' | 'deploy' | 'domains' | 'add-domain' | 'logs', payload?: Record<string, unknown>): Promise<any> =>
    ipcRenderer.invoke('islx:railway', op, payload),
  socialWrite: (ask: string, idea: string, networks: readonly string[]): Promise<any> =>
    ipcRenderer.invoke('islx:social-write', ask, idea, networks),
  /** Home › Social: start · stop · done · stage · reply. */
  socialPulse: (op: 'start' | 'stop' | 'done' | 'stage' | 'reply' | 'sent', payload?: Record<string, unknown>): Promise<any> =>
    ipcRenderer.invoke('islx:social-pulse', op, payload),
  onSocialPulse: listenMapped<[unknown]>('islx:social-pulse-changed', (view) => [view]),
  launchKit: (ask: { about: string; url?: string }): Promise<any> => ipcRenderer.invoke('islx:launch-kit', ask),
  git: (op: string, payload?: Record<string, unknown>): Promise<any> =>
    ipcRenderer.invoke('islx:git', op, payload),
  memory: (op: 'get' | 'add' | 'set' | 'context', value?: string): Promise<any> =>
    ipcRenderer.invoke('islx:memory', op, value),
  mcp: (op: 'list' | 'save' | 'import' | 'test', payload?: unknown): Promise<any> =>
    ipcRenderer.invoke('islx:mcp', op, payload),
  semantic: (op: 'status' | 'search' | 'build', payload?: string): Promise<any> =>
    ipcRenderer.invoke('islx:semantic', op, payload),
  onSemanticProgress: listenMapped<[number, number]>(
    'islx:semantic-progress',
    (done, total) => [Number(done), Number(total)],
  ),
  /** Background agents for the open project: list · start · fix-ci · watch-ci · diff · stop · allow-checks · check · apply · pr · discard. */
  agents: (
    op: 'list' | 'start' | 'fix-ci' | 'watch-ci' | 'diff' | 'stop' | 'allow-checks' | 'check' | 'apply' | 'pr' | 'discard',
    payload?: Record<string, unknown>,
  ): Promise<any> => ipcRenderer.invoke('islx:agents', op, payload),
  onAgentsChanged: listen<any>('islx:agents-changed'),
  findInFiles: (query: string): Promise<Array<{ path: string; line: number; text: string; idx: number }>> =>
    ipcRenderer.invoke('islx:find-in-files', query),
  slashCommands: (): Promise<
    Array<{ name: string; description: string; argumentHint: string; body: string; source: 'project' | 'user' }>
  > => ipcRenderer.invoke('islx:slash-commands'),
  openInEditor: (targetPath: string, line?: number) => ipcRenderer.invoke('islx:open-editor', targetPath, line),

  switchSpace: (spaceId: string) => ipcRenderer.invoke('islx:switch-space', spaceId),
  createSpace: (input: { name: string; tagline?: string; theme?: string; defaultTier?: string }) =>
    ipcRenderer.invoke('islx:create-space', input),
  updatePlacements: (spaceId: string, placements: unknown[]) =>
    ipcRenderer.invoke('islx:update-placements', spaceId, placements),
  setPresentationMode: (mode: 'living' | 'studio' | 'passthrough', studioDomain?: string) =>
    ipcRenderer.invoke('islx:set-mode', mode, studioDomain),
  openUnifiedPage: (pageId: string) => ipcRenderer.invoke('islx:open-page', pageId),

  morphIntent: (ask: string, options?: { pinToSpace?: boolean; preserveInForge?: boolean }) =>
    ipcRenderer.invoke('islx:morph-intent', ask, options ?? {}),
  preserveSurface: (widgetSpec: unknown, promptOrigin: string) =>
    ipcRenderer.invoke('islx:preserve-surface', widgetSpec, promptOrigin),
  mountForgedSurface: (forgedId: string) => ipcRenderer.invoke('islx:mount-forged', forgedId),

  evaluateGate: (options: {
    tier: 'fast' | 'verified' | 'critical';
    specSource?: string;
    decisions?: Record<string, string>;
  }) => ipcRenderer.invoke('islx:evaluate-gate', options),
  verifyReceiptOffline: (receipt: unknown) => ipcRenderer.invoke('islx:verify-receipt', receipt),

  loadReferenceSpec: (template?: 'ledger' | 'codec' | 'kv' | 'vm' | 'wasm-kernel') =>
    ipcRenderer.invoke('islx:reference-spec', template ?? 'ledger'),
  inspectDecisions: (specSource: string) => ipcRenderer.invoke('islx:inspect-decisions', specSource),
  approveDecision: (input: { specSource: string; decisionId: string; choice: string }) =>
    ipcRenderer.invoke('islx:approve-decision', input),
  compileMultiTarget: (input: { specSource: string; targets?: string[] }) =>
    ipcRenderer.invoke('islx:compile-targets', input),

  darwinShadowState: (project: string) => ipcRenderer.invoke('islx:darwin-shadow-state', project),
  darwinShadowSetEnabled: (enabled: boolean, project: string) =>
    ipcRenderer.invoke('islx:darwin-shadow-set-enabled', enabled, project),
  darwinShadowSetEnforced: (enabled: boolean, project: string) =>
    ipcRenderer.invoke('islx:darwin-shadow-set-enforced', enabled, project),
  previewVerifiedStdlib: (project: string) => ipcRenderer.invoke('islx:verified-stdlib-preview', project),
  darwinShadowPreview: (input: { filePath: string }, project: string) =>
    ipcRenderer.invoke('islx:darwin-shadow-preview', input.filePath, project),

  smartRouterGetState: () => ipcRenderer.invoke('workspace:smartRouterState'),
  smartRouterConfigure: (patch: Record<string, unknown>) =>
    ipcRenderer.invoke('workspace:smartRouterConfigure', patch),
  smartRouterSetCerebrasKey: (apiKey: string | null) =>
    ipcRenderer.invoke('workspace:smartRouterSetCerebrasKey', apiKey),
  smartRouterSetOpenRouterKey: (apiKey: string | null) =>
    ipcRenderer.invoke('workspace:smartRouterSetOpenRouterKey', apiKey),
  smartRouterAddOpenRouterModel: (modelId: string) =>
    ipcRenderer.invoke('workspace:smartRouterAddOpenRouterModel', modelId),
  smartRouterPreview: (input: { prompt: string; provider?: string; root?: string | null }) =>
    ipcRenderer.invoke('workspace:smartRouterPreview', input),

  morfMigration: (request: unknown) => ipcRenderer.invoke('workspace:morfMigration', request),

  // v4 workspace services (electron/islx-desktop-services.ts). Keys go in; only their status comes back.
  openRouterModels: (force?: boolean) => ipcRenderer.invoke('islx:openRouterModels', Boolean(force)),
  providerKeys: () => ipcRenderer.invoke('islx:providerKeys'),
  agentSessions: () => ipcRenderer.invoke('islx:agentSessions'),
  builderReview: (action: unknown) => ipcRenderer.invoke('islx:builderReview', action),
  agentAccounts: (force?: boolean) => ipcRenderer.invoke('islx:agentAccounts', force === true),
  providerUsage: (providerId: string, modelId?: string | null, force?: boolean) =>
    ipcRenderer.invoke('islx:providerUsage', providerId, modelId ?? null, force === true),
  localModels: (force?: boolean) => ipcRenderer.invoke('islx:localModels', force === true),
  servingModels: (force?: boolean) => ipcRenderer.invoke('islx:servingModels', force === true),
  agentSignIn: (id: string, opts?: { readonly switchAccount?: boolean; readonly email?: string | null }) =>
    ipcRenderer.invoke('islx:agentSignIn', id, opts),
  vibecheckScan: (root: string, files: readonly string[]) =>
    ipcRenderer.invoke('islx:vibecheckScan', root, files),
  jargonaut: {
    scan: (root: string) => ipcRenderer.invoke('islx:jargonautScan', root),
    storage: (root: string) => ipcRenderer.invoke('islx:jargonautStorage', root),
    removeWorktree: (root: string, path: string) => ipcRenderer.invoke('islx:jargonautRemoveWorktree', root, path),
    trash: (root: string, path: string) => ipcRenderer.invoke('islx:jargonautTrash', root, path),
    sweep: (root: string) => ipcRenderer.invoke('islx:jargonautSweep', root),
    reveal: (path: string) => ipcRenderer.invoke('islx:jargonautReveal', path),
  },
  vibecheck: {
    last: (root: string) => ipcRenderer.invoke('islx:vibecheckLast', root),
    check: (root: string, options?: unknown) => ipcRenderer.invoke('islx:vibecheckCheck', root, options),
    ignore: (root: string, entry: unknown) => ipcRenderer.invoke('islx:vibecheckIgnore', root, entry),
    export: (root: string, format: string) => ipcRenderer.invoke('islx:vibecheckExport', root, format),
    watch: (root: string, on?: boolean) => ipcRenderer.invoke('islx:vibecheckWatch', root, on),
    reality: (root: string) => ipcRenderer.invoke('islx:vibecheckReality', root),
    structure: (root: string) => ipcRenderer.invoke('islx:vibecheckStructure', root),
    roast: (root: string) => ipcRenderer.invoke('islx:vibecheckRoast', root),
    onResult: listen('islx:vibecheck-result'),
  },
  setProviderKey: (provider: string, key: string | null) =>
    ipcRenderer.invoke('islx:setProviderKey', provider, key),
  feedsCatalog: () => ipcRenderer.invoke('islx:feedsCatalog'),
  feedsConnect: (id: string, values: Record<string, string>) =>
    ipcRenderer.invoke('islx:feedsConnect', id, values),
  feedsDisconnect: (id: string) => ipcRenderer.invoke('islx:feedsDisconnect', id),
  feedsRead: (id: string, options: unknown, force?: boolean) =>
    ipcRenderer.invoke('islx:feedsRead', id, options, force === true),
  feedsOpen: (id: string, url: string) => ipcRenderer.invoke('islx:feedsOpen', id, url),
  publicFeed: (id: string, force?: boolean) => ipcRenderer.invoke('islx:publicFeed', id, force === true),
  briefing: () => ipcRenderer.invoke('islx:briefing'),
  briefingWrite: (interests: string) => ipcRenderer.invoke('islx:briefingWrite', interests),
  publicFeedOpen: (url: string) => ipcRenderer.invoke('islx:publicFeedOpen', url),
  appsList: () => ipcRenderer.invoke('islx:appsList'),
  appsAdd: () => ipcRenderer.invoke('islx:appsAdd'),
  appsRemove: (id: string) => ipcRenderer.invoke('islx:appsRemove', id),
  appsOpen: (id: string) => ipcRenderer.invoke('islx:appsOpen', id),
  voiceMicAccess: () => ipcRenderer.invoke('islx:voiceMicAccess'),
  cameraAccess: () => ipcRenderer.invoke('islx:cameraAccess'),
  popoutConversation: (conversationId: string) =>
    ipcRenderer.invoke('islx:popoutConversation', conversationId),
  voiceTranscribe: (audio: Uint8Array, mime: string, language?: string, engine?: string) =>
    ipcRenderer.invoke('islx:voiceTranscribe', audio, mime, language ?? '', engine ?? 'auto'),
  desktopInfo: () => ipcRenderer.invoke('islx:desktopInfo'),
  creativeMedia: (root: string) => ipcRenderer.invoke('islx:creativeMedia', root),
  creativeBrief: (root: string) => ipcRenderer.invoke('islx:creativeBrief', root),
  creativeLoadEdit: (root: string) => ipcRenderer.invoke('islx:creativeLoadEdit', root),
  creativeSaveEdit: (root: string, edit: unknown) =>
    ipcRenderer.invoke('islx:creativeSaveEdit', root, edit),
  creativeDirect: (root: string, ask: string, edit: unknown, picture?: string) =>
    ipcRenderer.invoke('islx:creativeDirect', root, ask, edit, picture),
  creativeSaveFile: (root: string, folder: string, name: string, bytes: Uint8Array) =>
    ipcRenderer.invoke('islx:creativeSaveFile', root, folder, name, bytes),
  demo: {
    start: (request: { target: string }): Promise<any> => ipcRenderer.invoke('islx:demo-start', request?.target),
    rolling: (): Promise<any> => ipcRenderer.invoke('islx:demo-rolling'),
    stop: (): Promise<any> => ipcRenderer.invoke('islx:demo-stop'),
    produced: (): Promise<any> => ipcRenderer.invoke('islx:demo-produced'),
    save: (bytes: Uint8Array, extension: string): Promise<any> => ipcRenderer.invoke('islx:demo-save', bytes, extension),
    openSettings: (kind: string): Promise<any> => ipcRenderer.invoke('islx:demo-settings', kind),
    transcribe: (wav: Uint8Array): Promise<any> => ipcRenderer.invoke('islx:demo-transcribe', wav),
  },
  onDemoStop: listenSignal('islx:demo-stop'),
  createModels: () => ipcRenderer.invoke('islx:createModels'),
  createClipPrice: (model: string, seconds: readonly number[]) => ipcRenderer.invoke('islx:createClipPrice', model, seconds),
  createBoard: (root: string) => ipcRenderer.invoke('islx:createBoard', root),
  createGenerate: (root: string, req: unknown) => ipcRenderer.invoke('islx:createGenerate', root, req),
  createStoryboard: (root: string, ask: unknown) => ipcRenderer.invoke('islx:createStoryboard', root, ask),
  createDrop: (root: string, prompt: string) => ipcRenderer.invoke('islx:createDrop', root, prompt),
  createImport: (root: string, path: string, prompt: string) =>
    ipcRenderer.invoke('islx:createImport', root, path, prompt),
  createRemove: (root: string, id: string) => ipcRenderer.invoke('islx:createRemove', root, id),
  createRestore: (root: string, id: string) => ipcRenderer.invoke('islx:createRestore', root, id),
  createOpen: (root: string, id: string, action?: 'open' | 'reveal') =>
    ipcRenderer.invoke('islx:createOpen', root, id, action),
  createCancel: (root: string, id: string) => ipcRenderer.invoke('islx:createCancel', root, id),
  gitBranches: (root: string) => ipcRenderer.invoke('islx:gitBranches', root),
  gitSwitch: (root: string, branch: string, create: boolean) =>
    ipcRenderer.invoke('islx:gitSwitch', root, branch, create),
  runCommand: (command: string, review?: { conversationId: string; turnId: string }) =>
    ipcRenderer.invoke('islx:runCommand', command, review),
  sandbox: (op: 'status' | 'update', patch?: Record<string, unknown>) =>
    ipcRenderer.invoke('islx:sandbox', op, patch),
  designCheck: (enabled?: boolean) => ipcRenderer.invoke('islx:design-check', enabled) as Promise<boolean>,
  /** The commands that run around an agent's work. `trust` only makes a native question appear; the user answers it. */
  hooks: (op: 'list' | 'trust' | 'untrust' | 'test', payload?: Record<string, unknown>) =>
    ipcRenderer.invoke('islx:hooks', op, payload),
  /** What agents may do. Loosening a rule only makes a native question appear; the user answers it. */
  agentRules: (op: 'get' | 'change' | 'carryOver', payload?: unknown) => ipcRenderer.invoke('islx:agentRules', op, payload),
  onAgentRules: listen('islx:agent-rules'),
  scopedRules: (op: 'list' | 'match', files?: readonly string[]) =>
    ipcRenderer.invoke('islx:scopedRules', op, files),
  automations: (
    op: 'list' | 'runs' | 'upsert' | 'remove' | 'trigger' | 'startWebhook' | 'stopWebhook',
    payload?: Record<string, unknown>,
  ) => ipcRenderer.invoke('islx:automations', op, payload),
  /** SkimpCode as a window, or as a pane on the desktop under every other app. No argument only asks. */
  studioView: (view?: 'window' | 'desktop') => ipcRenderer.invoke('islx:studioView', view) as Promise<'window' | 'desktop'>,
  /** The desktop layer: the main window sends its state and hears its presses; the layer does the reverse. */
  deskState: (state: unknown) => ipcRenderer.send('islx:desk-state', state),
  onDeskState: listen('islx:desk-state'),
  deskReady: (height: number, width: number) => ipcRenderer.send('islx:desk-ready', height, width),
  deskAct: (act: unknown) => ipcRenderer.send('islx:desk-act', act),
  onDeskAct: listen('islx:desk-act'),
  /** How many chats are at work, so quitting can ask first. */
  working: (count: number) => ipcRenderer.send('islx:working', count),
  /** The theme's own colour, for the window behind the page. */
  windowColor: (color: string) => ipcRenderer.send('islx:window-color', color),
  keepSaved: () => ipcRenderer.send('islx:keep-saved'),
  onStudioView: listen<'window' | 'desktop'>('islx:studio-view'),
  nightShift: (
    op: 'state' | 'settings' | 'pin' | 'unpin' | 'ideas' | 'skip' | 'start' | 'test' | 'stop' | 'open',
    payload?: Record<string, unknown>,
  ) => ipcRenderer.invoke('islx:nightShift', op, payload),
  onNightShift: listen('islx:night-shift'),
  planTakeover: (op: 'state' | 'settings' | 'wait' | 'cancel', payload?: Record<string, unknown>) =>
    ipcRenderer.invoke('islx:planTakeover', op, payload),
  onPlanTakeover: listen('islx:plan-takeover'),
  remoteCompanion: (op: 'status' | 'start' | 'stop' | 'rotateToken', payload?: Record<string, unknown>) =>
    ipcRenderer.invoke('islx:remoteCompanion', op, payload),
  takeDeepLinkFix: () => ipcRenderer.invoke('islx:takeDeepLinkFix'),
  onDeepLinkFix: listen('islx:deep-link-fix'),
  onAutomationRun: listen('islx:automation-run'),
  onAgentSession: listen<{ id: string; request: string; app?: { prompt: string; starter?: string } | null }>('islx:agent-session'),
  agentSessionDone: (id: string, ok: boolean, text: string, conversationId?: string) => ipcRenderer.send('islx:agent-session-done', id, ok, text, conversationId),
  /** Where a file that was dropped on the window is. */
  droppedPath: (file: File) => webUtils.getPathForFile(file),
  revealStateDir: () => ipcRenderer.invoke('islx:revealStateDir'),
  pickFolder: (from?: string) => ipcRenderer.invoke('islx:pickFolder', from ?? ''),
  pickFile: (from?: string) => ipcRenderer.invoke('islx:pickFile', from ?? ''),
  githubStatus: (force?: boolean) => ipcRenderer.invoke('islx:githubStatus', Boolean(force)),
  githubRepos: (force?: boolean) => ipcRenderer.invoke('islx:githubRepos', Boolean(force)),
  githubClone: (fullName: string) => ipcRenderer.invoke('islx:githubClone', fullName),
  marketplacePreviewDownload: (url: string) => ipcRenderer.invoke('islx:marketplacePreviewDownload', url),
  marketplaceListCatalog: (rescan?: boolean) =>
    ipcRenderer.invoke('islx:marketplaceListCatalog', Boolean(rescan)),
  marketplaceConvert: (id: string) => ipcRenderer.invoke('islx:marketplaceConvert', id),
  tabComplete: (input: { path: string; prefix: string; suffix: string }): Promise<string> =>
    ipcRenderer.invoke('islx:tabComplete', input),
  marketplaceInstall: (project: string, id: string, variant: 'original' | 'islx') =>
    ipcRenderer.invoke('islx:marketplaceInstall', project, id, variant),
  marketplaceUninstall: (project: string, id: string) =>
    ipcRenderer.invoke('islx:marketplaceUninstall', project, id),
  marketplaceListInstalled: (project: string) =>
    ipcRenderer.invoke('islx:marketplaceListInstalled', project),
  marketplaceImportVerification: (results: unknown, model?: string) =>
    ipcRenderer.invoke('islx:marketplaceImportVerification', results, model),
  agentLogins: (agent: string, force?: boolean) => ipcRenderer.invoke('islx:agentLogins', agent, force === true),
  addAgentAccount: (agent: string, label: string, email?: string) =>
    ipcRenderer.invoke('islx:addAgentAccount', agent, label, email),
  removeAgentAccount: (agent: string, id: string) =>
    ipcRenderer.invoke('islx:removeAgentAccount', agent, id),
  signInAgentAccount: (agent: string, id: string) =>
    ipcRenderer.invoke('islx:signInAgentAccount', agent, id),
  savedAccountEmails: () => ipcRenderer.invoke('islx:savedAccountEmails'),
  addAccountEmail: (email: string) => ipcRenderer.invoke('islx:addAccountEmail', email),
  removeAccountEmail: (email: string) => ipcRenderer.invoke('islx:removeAccountEmail', email),
  connectEmailAccounts: (
    email: string,
    opts?: { readonly providers?: readonly string[]; readonly switchSingleSession?: boolean },
  ) => ipcRenderer.invoke('islx:connectEmailAccounts', email, opts),
  getAccount: () => ipcRenderer.invoke('islx:account') as Promise<unknown>,
  signIn: (method: 'github' | 'google' | 'email', email?: string) =>
    ipcRenderer.invoke('islx:sign-in', method, email) as Promise<
      { ok: true; account: unknown } | { ok: false; error: string }
    >,
  cancelSignIn: () => ipcRenderer.invoke('islx:sign-in-cancel') as Promise<void>,

  setDesktopInteractive: (interactive: boolean) =>
    ipcRenderer.send('islx:desktop-interactive', interactive),

  onEnvironmentUpdated: listen('islx:env-updated'),
  onPointerPoll: listen<{ x: number; y: number }>('islx:pointer'),
  onOpenStudioDomain: listen<string>('islx:studio-domain'),
};

exposeBridge('islx', islxBridge);

// Studio Home's news, videos and markets cards (ported from Morf).
const wholestackCalendar = {
  list: () => ipcRenderer.invoke('calendar:list'),
  add: (url: unknown, label: unknown) => ipcRenderer.invoke('calendar:add', url, label),
  remove: (id: unknown) => ipcRenderer.invoke('calendar:remove', id),
  events: (fromIso: unknown, days: unknown) => ipcRenderer.invoke('calendar:events', fromIso, days),
};

const wholestackNativeMac = {
  music: {
    setup: () => ipcRenderer.invoke('ws-music:setup'),
    connect: (player: unknown) => ipcRenderer.invoke('ws-music:connect', player),
    disconnect: (player: unknown) => ipcRenderer.invoke('ws-music:disconnect', player),
    status: (player: unknown) => ipcRenderer.invoke('ws-music:status', player),
    command: (player: unknown, command: unknown) =>
      ipcRenderer.invoke('ws-music:command', player, command),
    openSettings: () => ipcRenderer.invoke('ws-music:settings'),
  },
};

const morfHomeFeeds = {
  news: (source: string, force?: boolean) => ipcRenderer.invoke('home-feeds:news', source, force === true),
  videos: (order: string, force?: boolean) => ipcRenderer.invoke('home-feeds:videos', order, force === true),
  markets: (force?: boolean) => ipcRenderer.invoke('home-feeds:markets', force === true),
  open: (url: string) => ipcRenderer.invoke('home-feeds:open', url),
  search: (engine: string, query: string) => ipcRenderer.invoke('home-feeds:search', engine, query),
};

exposeBridge('wholestackCalendar', wholestackCalendar);
exposeBridge('wholestackNativeMac', wholestackNativeMac);
exposeBridge('morfHomeFeeds', morfHomeFeeds);

/* ---------------- 2. Jargonaut Engine, Forge & Mission Control Compatibility Shims ---------------- */
const jargonaut = {
  engine: (op: string, args: Record<string, unknown> = {}) =>
    ipcRenderer.invoke('jargonaut:engine', op, args),
  forge: (request: string, sameVendor?: boolean) =>
    ipcRenderer.invoke('jargonaut:forge', request, sameVendor),
  pick: (kind: string, title?: string) => ipcRenderer.invoke('jargonaut:pick', kind, title),
  reveal: (path: string) => ipcRenderer.invoke('jargonaut:reveal', path),
  answers: () => ipcRenderer.invoke('jargonaut:answers'),
  timeline: () => ipcRenderer.invoke('jargonaut:timeline'),
  resumeSession: (provider: string, id: string, cwd?: string | null) =>
    ipcRenderer.invoke('jargonaut:resume', provider, id, cwd),
};

const requestHub = (body: Record<string, unknown>) =>
  ipcRenderer.invoke(AGENT_HUB_REQUEST_CHANNEL, body);

const hub = {
  projects: () => requestHub({ op: 'projects' }),
  import: (source: string) => requestHub({ op: 'import', source }),
  open: (projectId: string) => requestHub({ op: 'open', projectId }),
  agents: () => requestHub({ op: 'agents' }),
  start: (input: unknown) => requestHub({ op: 'start', input }),
  runs: () => requestHub({ op: 'runs' }),
  status: (taskId: string) => requestHub({ op: 'status', taskId }),
  cancel: (taskId: string) => requestHub({ op: 'cancel', taskId }),
  receipts: (projectId: string) => requestHub({ op: 'receipts', projectId }),
  receipt: (projectId: string, taskId: string) => requestHub({ op: 'receipt', projectId, taskId }),
  resources: () => requestHub({ op: 'resources' }),
  launch: (taskId: string) => requestHub({ op: 'launch', taskId }),
  dismiss: (taskId: string) => requestHub({ op: 'dismiss', taskId }),
  undoPlan: (projectId: string, taskId: string) => requestHub({ op: 'undo-plan', projectId, taskId }),
  undo: (projectId: string, taskId: string) => requestHub({ op: 'undo', projectId, taskId }),
  pickFolder: () => requestHub({ op: 'pick-folder' }),
  accept: (projectId: string, taskId: string) => requestHub({ op: 'accept', projectId, taskId }),
  reject: (projectId: string, taskId: string) => requestHub({ op: 'reject', projectId, taskId }),
};

exposeBridge('jargonaut', jargonaut);
exposeBridge('wholestackAgentHub', hub);

/* ---------------- 3. Agent Workspace Compatibility Shims (Browser, Preview, Terminal, Canvas) ---------------- */
type DynamicWorkspaceMethods = {
  [K in WorkspaceMethodName]: (...args: unknown[]) => Promise<unknown>;
};

const dynamicWorkspaceMethods = Object.fromEntries(
  WORKSPACE_METHODS.map((m) => [
    m,
    (...args: unknown[]) => ipcRenderer.invoke(`workspace:${m}`, ...args),
  ]),
) as DynamicWorkspaceMethods;

const volitionHub = {
  ...dynamicWorkspaceMethods,
  voiceListeners: async () => ({ gptLive: false, deepgram: false, elevenlabs: false }),
  zetaVoiceConnect: async (): Promise<never> => {
    throw new Error('Voice is not available in SkimpCode.');
  },
};

const wholestackRepoStudio = {
  prepare: (root: string, options?: unknown) =>
    ipcRenderer.invoke('workspace:appPrepare', root, options),
  start: (root: string, options?: unknown) =>
    ipcRenderer.invoke('workspace:appStart', root, options),
  stop: (root: string) => ipcRenderer.invoke('workspace:appStop', root),
  state: (root: string) => ipcRenderer.invoke('workspace:appState', root),
  answers: (urls: readonly string[]) => ipcRenderer.invoke('workspace:appAnswers', urls),
  onState: listen('workspace:app-state'),
  reload: () => ipcRenderer.invoke('workspace:appReload'),
  test: {
    plan: (root: string) => ipcRenderer.invoke('workspace:appTest', 'plan', root),
    run: (root: string, command: string) => ipcRenderer.invoke('workspace:appTest', 'run', root, command),
    cancel: (root: string) => ipcRenderer.invoke('workspace:appTest', 'cancel', root),
    last: (root: string) => ipcRenderer.invoke('workspace:appTest', 'last', root),
    onStep: listen('workspace:app-test-step'),
  },
};

const jargonautBrowser = {
  browserShow: (rect: unknown, conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.show, conversationId, rect),
  browserBounds: (rect: unknown, conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.bounds, conversationId, rect),
  browserHide: (conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.hide, conversationId),
  browserCommand: (command: unknown, conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.command, conversationId, command),
  browserObserve: (target: unknown, conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.observe, conversationId, target),
  browserDecide: (id: string, decision: string, conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.decide, conversationId, id, decision),
  browserPick: (conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.pick, conversationId),
  browserTakeover: (conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.takeover, conversationId),
  browserHandBack: (conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.handBack, conversationId),
  browserTelemetry: (conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.telemetry, conversationId),
  browserWebMcpList: (conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.webmcpList, conversationId),
  browserWebMcpCall: (name: string, argsJson: string, conversationId?: string) =>
    ipcRenderer.invoke(BROWSER_CHANNELS.webmcpCall, conversationId, name, argsJson),
  onBrowserState: listen(BROWSER_CHANNELS.state),
  onTerminalToggle: listen('workspace:terminal-toggle'),
};

const wholestackExecution = {
  spawn: (request: unknown) => ipcRenderer.invoke(EXECUTION_CHANNELS.spawn, request),
  kill: (id: string, signal?: string) => ipcRenderer.invoke(EXECUTION_CHANNELS.kill, id, signal),
  write: (id: string, data: string) => ipcRenderer.invoke(EXECUTION_CHANNELS.write, id, data),
  resize: (id: string, cols: number, rows: number) =>
    ipcRenderer.invoke(EXECUTION_CHANNELS.resize, id, cols, rows),
  get: (id: string) => ipcRenderer.invoke(EXECUTION_CHANNELS.get, id),
  list: () => ipcRenderer.invoke(EXECUTION_CHANNELS.list),
  onOutput: listen(EXECUTION_CHANNELS.output),
  onStateChanged: listen(EXECUTION_CHANNELS.stateChanged),
  onDiagnostic: listen(EXECUTION_CHANNELS.diagnostic),
};

const wholestackCanvas = {
  state: (key: string) => ipcRenderer.invoke('workspace:canvasState', key),
  apply: (key: string, op: unknown) => ipcRenderer.invoke('workspace:canvasApply', key, op),
  onChanged: listen('workspace:canvas-changed'),
};

exposeBridge('wholestackRepoStudio', wholestackRepoStudio);
exposeBridge('volitionHub', volitionHub);
exposeMyBusiness();
exposeBridge('jargonautBrowser', jargonautBrowser);
exposeBridge('wholestackExecution', wholestackExecution);
exposeBridge('wholestackCanvas', wholestackCanvas);
export type IslxDesktopBridge = typeof islxBridge;
export type WholestackCalendarBridge = typeof wholestackCalendar;
export type WholestackNativeMacBridge = typeof wholestackNativeMac;
export type MorfHomeFeedsBridge = typeof morfHomeFeeds;
export type JargonautBridge = typeof jargonaut;
export type WholestackAgentHubBridge = typeof hub;
export type VolitionHubBridge = typeof volitionHub;
export type WholestackRepoStudioBridge = typeof wholestackRepoStudio;
export type JargonautBrowserBridge = typeof jargonautBrowser;
export type WholestackExecutionBridge = typeof wholestackExecution;
export type WholestackCanvasBridge = typeof wholestackCanvas;

declare global {
  interface Window {
    islxWorkspace?: IslxCanonicalWorkspaceBridge;
    islx?: IslxDesktopBridge;
    // `wholestackCalendar`, `morfHomeFeeds`, `jargonaut`, and `wholestackAgentHub`
    // are declared with their narrower domain interfaces in `shared/` and `src/workspace-product/v4/home/widget-shims.ts`.
    wholestackNativeMac?: WholestackNativeMacBridge;
    volitionHub?: VolitionHubBridge;
    wholestackRepoStudio?: WholestackRepoStudioBridge;
    jargonautBrowser?: JargonautBrowserBridge;
    wholestackExecution?: WholestackExecutionBridge;
    wholestackCanvas?: WholestackCanvasBridge;
  }
}
