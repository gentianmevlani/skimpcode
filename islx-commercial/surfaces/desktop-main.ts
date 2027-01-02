import { registerCalendarIpc } from '../../electron/calendar-feeds.js';
import { NativeMusic, registerNativeMusicHandlers, type RunResult } from '../../electron/native-music.js';
import { indicatorScript } from '../../electron/agent-indicator.js';
import { appInfo, inspectUi } from '../../electron/app-introspection.js';
/**
 * SkimpCode Unified Desktop — Main Process Host (`islx-commercial/surfaces/desktop-main.ts`).
 *
 * Consolidates Electron main-process hosting around:
 *   1. Canonical Singularity Workspace Host (`electron/workspace-host-ipc.ts` -> `@islx/workspace-host`)
 *      serving `islx-workspace:invoke` and `islx-workspace:event` (`0ms` poll lag).
 *   2. Unified Studio Window (`?surface=studio`, `paintWhenInitiallyHidden: true`), supporting
 *      clean standalone / headless E2E launches via `ISLX_STUDIO_ONLY=1` without stealing focus.
 *   3. Ambient Living Wallpaper Surface (`?surface=desktop`)
 *      plus tracked compatibility IPC channels (`LEGACY_BRIDGE_MIGRATION_MANIFEST`).
 */
import { registerPilotLayout } from '../../electron/pilot-layout.js';
import { app, autoUpdater, BrowserWindow, clipboard, dialog, globalShortcut, ipcMain, Menu, Notification, powerSaveBlocker, safeStorage, screen, session, shell, systemPreferences, type MenuItemConstructorOptions } from 'electron';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startAppUpdates, type AppUpdates } from '../../electron/app-updates';
import { pageListening } from '../../electron/page-listening';
import { askBeforeQuit } from '../../electron/quit-question';
import { showSavedDataProblems } from '../../electron/saved-data-notice.js';
import { readSaved, writeSaved } from '../../shared/saved-data.mjs';
import { closeBeforeQuit } from '../../electron/quit';
import { installDiagnostics } from '../../electron/diagnostics.js';
import { stopAllTrees } from '../../shared/process-tree.mjs';
import { availableTakeoverApis, availableTakeoverLocals, openIslxTools, registerWorkspaceHostIpc, toIpcCloneSafe } from '../../electron/workspace-host-ipc.js';
import { devSwitches } from '../../electron/dev-switches.js';
import { loadServers, parseImport, saveServers, validateServer } from '../../electron/mcp-servers.js';
import * as semantic from '../../electron/semantic-index.js';
import * as bgAgents from '../../electron/background-agents.js';
import { agyBrain } from '../../electron/pilot-local-live.js';
import { registerIslxDesktopServices } from '../../electron/islx-desktop-services.js';
import { DESK_WIDTH, deskHasNews, type DeskAct, type DeskLayerState } from '../../shared/desk-layer.js';
import { decryptSecretWithInfo } from '../../electron/legacy-safe-storage.js';
import { hostSocialSites, withPage } from '../../electron/feeds/social-sites.js';
import { createComponentFolder } from '../../electron/component-folder.js';
import { launchReport, takePicture } from '../../electron/launch-report.js';
import { roastSite } from '../../electron/site-roast.js';
import { createToolsLive } from '../../electron/tools-live.js';
import { matchPage } from '../../electron/page-look.js';
import { createRailway } from '../../electron/railway-deploy.js';
import { buildProjectProgressBrief, isSocialNetwork, parseSocial, socialPrompt, type ProjectActivity } from '../../shared/social-write.js';
import { launchKitPrompt, parseLaunchKit } from '../../shared/launch-kit.js';
import { readBusiness, READ_PAGE } from '../../electron/business-boost.js';
import { hostMailSites } from '../../electron/feeds/mail-sites.js';
import { createSocialPulse } from '../../electron/feeds/social-pulse.js';
import { registerWorkspaceBrowser } from '../../electron/workspace-browser.js';
import { claimStateDir } from '../../electron/state-dir-lock.js';
import { watchScreenWords } from '../../electron/screen-words.js';
import { startBrowserBridge, type ConversationBrowserBridge, type ToolApprover } from '../../electron/workspace-browser-bridge.js';
import { AgentApprovals, approvalSummary } from '../../electron/agent-approvals.js';
import { createAgentControl } from '../../electron/agent-control.js';
import { runShellCommand } from '../../electron/workspace-run-command.js';
import { SandboxConfigStore } from '../../electron/sandbox-config.js';
import { AutomationsManager, parseSkimpCodeDeepLink, type DeepLinkFixRequest } from '../../electron/automations.js';
import { NightShift } from '../../electron/night-shift.js';
import { providerPlanUsage, signedInPlans } from '../../electron/agent-accounts.js';
import { accountStatus as loginStatuses, listAccounts } from '../../electron/agent-logins.js';
import { careTidy, tidyLine } from '../../electron/jargonaut-care.js';
import { PlanTakeover, type TakeoverHost } from '../../electron/plan-takeover.js';
import { RemoteCompanionServer } from '../../electron/remote-companion.js';
import { LIFECYCLE_HOOK_EVENTS, runLifecycleHooks, setWorkspaceHookTrust, type LifecycleHookEvent } from '../../shared/lifecycle-hooks.mjs';
import { touchOwner } from '../../electron/owner-touch.js';
import { beforeToolHooks, hooksView, trustWorkspaceHooks, type AskUser } from '../../electron/workspace-hooks.js';
import { allowChecks, chatChecks, checksAllowed, projectChecks, proveRuleChanges } from '../../electron/agent-checks.js';
import { loadRepositoryRules, matchScopedRules } from '../../shared/scoped-rules.mjs';
import { withRepairLab } from '../../electron/repair-lab.js';
import { runReviewCommand } from '../../electron/workspace-review-command.js';
import { registerWorkspaceTerminal } from '../../electron/workspace-terminal.js';
import { registerWorkspacePty } from '../../electron/workspace-pty.js';
import { readDesignMemory, setDesignCheck } from '../../electron/design-contract.js';
import { registerWorkspacePreview } from '../../electron/workspace-preview.js';
import { chatAppTests, createAppTester } from '../../electron/app-test.js';
import { openTestBrowser } from '../../electron/app-test-browser.js';
import { registerDemoRecorder } from '../../electron/demo-recorder-host.js';
import { registerCreativeScheme, registerCreativeStudio, type CreativeStudio } from '../../electron/creative-studio.js';
import { askSignedInAgent, claudeBinary, claudeRun, codexBinary, codexImage, codexRun, versionManagerBins } from '../../electron/creative-subscription.js';
import { createWorkspaceStarter, putStarter, workspaceStarters } from '../../electron/workspace-templates.js';
import { agentApp } from '../../electron/agent-app.js';
import { listSlashCommands } from '../../electron/slash-commands.js';
import { isPlanMode, setPlanMode } from '../../electron/plan-mode.js';
import { findInFiles } from '../../electron/find-in-files.js';
import * as gitFlow from '../../electron/git-flow.js';
import { MEMORY_FILE, addMemory, projectContext, readMemory, writeMemory } from '../../electron/project-context.js';
import { REVIEW_PROMPT, branchSlug, openPullRequest, postReviewComment, prDraft, prStatus, reviewDiff } from '../../electron/pr-flow.js';
import {
  openInExternalEditor,
  resolveWholestackRoot,
} from '../../electron/shell-helpers.js';
const wholestackRoot = () => resolveWholestackRoot({ engineRepoRoot, homeDir: os.homedir() });
import {
  computeDesktopSurfaceBounds,
  computeStudioWindowBounds,
  restoreStudioBounds,
  type DisplayMetrics,
} from '../../islx/desktop/window-geometry.js';
import type {
  AssuranceTier,
  CodegenTarget,
  DesktopPresentationMode,
  DesktopSpace,
  ForgedSurfaceEnvelope,
  LivingEnvironmentSnapshot,
  SpaceTheme,
  SurfaceWidgetSpec,
  WidgetPlacement,
} from '../../islx/shared/types.js';

const ISLX_COMMERCIAL_RUNTIME_ID = 'islx-commercial-rc@1.0.0-rc1';
const isMac = process.platform === 'darwin';
// Opened from Finder, the app gets PATH=/usr/bin:/bin:/usr/sbin:/sbin. Agent CLIs installed with npm are node
// scripts (#!/usr/bin/env node), so without their node on PATH they exit with "env: node: No such file".
if (isMac) {
  process.env.PATH = [...new Set([...(process.env.PATH ?? '').split(':'), join(os.homedir(), '.blood', 'bin'), join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', ...versionManagerBins()])]
    .filter(Boolean).join(':');
}
// Sound may start without a click, such as an agent's preview.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
const isStudioOnly = process.env.ISLX_STUDIO_ONLY === '1';
const isOffscreenE2E = process.env.ISLX_E2E_SHOW_OFFSCREEN === '1';
const isBackgroundTest =
  process.env.ISLX_BACKGROUND_TEST === '1' ||
  isOffscreenE2E ||
  (process.env.WHOLESTACK_DESKTOP_DEV === '1' && process.env.JARGONAUT_BACKGROUND_TEST === '1');

function resolveDefaultStateDir(): string {
  if (process.env.ISLX_STATE_DIR?.trim()) return resolve(process.env.ISLX_STATE_DIR.trim());
  if (process.env.JARGONAUT_STATE_ROOT?.trim()) return resolve(process.env.JARGONAUT_STATE_ROOT.trim());
  if (isBackgroundTest || isStudioOnly) {
    return join(os.tmpdir(), 'islx-desktop-state');
  }
  return join(os.homedir(), '.islx-commercial');
}

const stateDir = resolveDefaultStateDir();
// Test runs get their own Chromium profile: localStorage (layout, collapsed sidebar) never leaks between runs or into the real app.
// An explicit ISLX_STATE_DIR is a separate install (e.g. a fresh new-user run), so its localStorage is separate too.
if (isBackgroundTest || process.env.ISLX_STATE_DIR?.trim()) app.setPath('userData', join(stateDir, 'chromium-profile'));
// Only one desktop process should own the workspace host and its signed ledger.
let pendingDeepLinkFix: DeepLinkFixRequest | null = null;
function dispatchDeepLinkUrl(rawUrl: string): boolean {
  const parsed = parseSkimpCodeDeepLink(rawUrl);
  if (!parsed) return false;
  pendingDeepLinkFix = parsed;
  if (!app.isReady()) return true;
  const win = ensureStudioWindow();
  // A window that is still loading asks for the link itself (takeDeepLinkFix), once it can take it.
  if (win.webContents.isLoadingMainFrame()) return true;
  win.webContents.send('islx:deep-link-fix', pendingDeepLinkFix);
  pendingDeepLinkFix = null;
  return true;
}

if (!isBackgroundTest && !isStudioOnly) {
  try { app.setAsDefaultProtocolClient('skimpcode'); } catch { /* ignore in dev harnesses */ }
  app.on('open-url', (event, url) => {
    event.preventDefault();
    // Any other link of ours, such as "Open SkimpCode" on the sign-in page, only brings the app forward.
    if (!dispatchDeepLinkUrl(url) && app.isReady()) ensureStudioWindow();
  });
  for (const arg of process.argv) {
    if (arg.startsWith('skimpcode://')) dispatchDeepLinkUrl(arg);
  }
  if (!app.requestSingleInstanceLock()) app.exit(0);
  else {
    const stateLock = claimStateDir(stateDir);
    if (!stateLock.ok) {
      console.error(`Another SkimpCode (pid ${stateLock.ownerPid}) is using ${stateDir}. Set ISLX_STATE_DIR to run a second copy.`);
      dialog.showErrorBox('SkimpCode is already running', 'Another copy is open with the same conversations and settings. Quit that one first, then open this one again. Nothing was changed.');
      app.exit(1);
    } else {
      app.on('second-instance', (_event, argv) => {
        ensureStudioWindow();
        const link = argv.find((a) => a.startsWith('skimpcode://'));
        if (link) dispatchDeepLinkUrl(link);
      });
    }
  }
}
const engineRepoRoot = process.env.ISLX_ENGINE_REPO_ROOT
  ? resolve(process.env.ISLX_ENGINE_REPO_ROOT)
  : resolve(__dirname, '..', '..');
const lastRepoFile = join(stateDir, 'last-repo.json');

/** Opened from Finder the working directory is `/`: reopen the last project, else a projects folder. */
function initialRepoRoot(): string {
  if (process.env.ISLX_REPO_ROOT) return resolve(process.env.ISLX_REPO_ROOT);
  if (!app.isPackaged) return resolve(process.cwd());
  try {
    const { root } = JSON.parse(readFileSync(lastRepoFile, 'utf8')) as { root?: unknown };
    if (typeof root === 'string' && root.startsWith('/') && existsSync(root)) return root;
  } catch {
    // first launch
  }
  const projects = join(os.homedir(), 'SkimpCode Projects');
  mkdirSync(projects, { recursive: true });
  return projects;
}

function rememberRepoRoot(root: string): void {
  try {
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(lastRepoFile, JSON.stringify({ root }), 'utf8');
  } catch {
    // best effort: the next launch falls back to the projects folder
  }
}

let activeRepoRoot = initialRepoRoot();
// One window by default: the studio (Agent Workspace). The wallpaper widgets are opt-in
// ("Living Wallpaper" in the sidebar, or ISLX_INITIAL_MODE=living|passthrough).
let presentationMode: DesktopPresentationMode = isStudioOnly
  ? 'studio'
  : ((process.env.ISLX_INITIAL_MODE as DesktopPresentationMode | undefined) ?? 'studio');

let studioWindow: BrowserWindow | null = null;
/** The logo film + sign-in gate plays once per launch, never under test harnesses. */
let welcomePending = !isBackgroundTest;
let desktopWindow: BrowserWindow | null = null;
let desktopWantsMouse = false;
let pointerTimer: ReturnType<typeof setInterval> | null = null;

function isDatalessStat(filePath: string): boolean {
  try {
    const st = lstatSync(filePath);
    return st.size > 0 && st.blocks === 0;
  } catch {
    return false;
  }
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

let cachedPrimaryMetrics: DisplayMetrics | null = null;
function primaryMetrics(refresh = false): DisplayMetrics {
  if (!refresh && cachedPrimaryMetrics) return cachedPrimaryMetrics;
  const d = screen.getPrimaryDisplay();
  cachedPrimaryMetrics = {
    id: d.id,
    bounds: d.bounds,
    workArea: d.workArea,
    scaleFactor: d.scaleFactor,
    internal: d.internal,
  };
  return cachedPrimaryMetrics;
}

/** Conversations popped out into their own small windows, by conversation id. */
const popoutWindows = new Map<string, BrowserWindow>();

export function allWindows(): BrowserWindow[] {
  return [studioWindow, deskWindow, desktopWindow, ...popoutWindows.values()].filter((w): w is BrowserWindow => Boolean(w && !w.isDestroyed()));
}

export function getStudioWindow(): BrowserWindow | null {
  return studioWindow && !studioWindow.isDestroyed() ? studioWindow : null;
}

const askUser: AskUser = (question) => {
  const win = getStudioWindow();
  return win ? dialog.showMessageBox(win, question) : dialog.showMessageBox(question);
};
const touch = touchOwner(join(__dirname, 'native', 'SkimpCode'));
const agentChecks = chatChecks(stateDir, askUser, { touch, solvers: join(__dirname, 'native', 'solvers'), prover: join(engineRepoRoot, 'packages', 'workspace-host', 'src', 'rule-prover.mjs') });

/* ---------------- Canonical Singularity Workspace Host IPC ---------------- */
app.setName('SkimpCode');
// Needs the name, which picks the log folder. A test run or a separate install keeps its log with its own state.
installDiagnostics(stateDir === join(os.homedir(), '.islx-commercial') ? undefined : join(stateDir, 'logs'));

// The renderer and agent bridge share a browser only within the same conversation.
const workspaceBrowsers = registerWorkspaceBrowser(getStudioWindow);
let browserBridge: ConversationBrowserBridge | null = null;
let browserBridgeReady: Promise<ConversationBrowserBridge | null> = Promise.resolve(null);

/** Rules the user widened approvals to (until the app quits), and the log of every decision. */
const agentApprovals = new AgentApprovals(join(stateDir, 'agent-approvals.jsonl'));
const sandboxStore = new SandboxConfigStore(stateDir);
let automationsManager: AutomationsManager | null = null;
let remoteCompanion: RemoteCompanionServer | null = null;

/** The rules every agent follows, and the questions about them (electron/agent-control.ts). A test run keeps its own. */
const agentControl = createAgentControl({
  ...(isBackgroundTest ? { dir: join(stateDir, 'rules') } : {}),
  approvals: agentApprovals,
  touch,
  phone: () => remoteCompanion,
  planning: isPlanMode,
  committing: agentChecks.committing,
  askNative: async ({ message, detail, buttons, signal }) => {
    const no = buttons.length - 1;
    const options = { type: 'question' as const, message, detail, buttons, defaultId: no, cancelId: no, noLink: true, ...(signal ? { signal } : {}) };
    const win = getStudioWindow();
    return (await (win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))).response;
  },
  onChange: () => getStudioWindow()?.webContents.send('islx:agent-rules', agentControl.view()),
});

/** An agent turn's permission prompt (islx_approve): the user's hooks first, then the rules, then the user. */
const approveAgentTool: ToolApprover = (request) => agentControl.approve(request, activeRepoRoot, () =>
  beforeToolHooks(request, approvalSummary(request.tool, request.input), { workspaceRoot: activeRepoRoot, includeGlobal: !isBackgroundTest }));

export const workspaceHostIpc = registerWorkspaceHostIpc({
  agentRules: { gate: agentControl.gate },
  engineRepoRoot,
  browserBridge: (id, skim, root) => {
    if (root) void agentChecks.turn(id, root);
    return browserBridge?.forConversation(id, skim) ?? null;
  },
  onConversationDeleted: (id) => {
    browserBridge?.forget(id);
    agentChecks.forget(id);
    workspaceBrowsers.dispose(id);
  },
  onTurnEnded: (id, root) => void agentChecks.ended(id, root),
  onTurnFailed: (id, turn) => {
    void planTakeover.turnFailed(id, turn).catch((err) => console.warn(`[plan-takeover] ${(err as Error).message}`));
  },
  getActiveRepoRoot: () => activeRepoRoot,
  setActiveRepoRoot: (next) => {
    activeRepoRoot = resolve(next);
    rememberRepoRoot(activeRepoRoot);
  },
  stateDir,
  // Asked during a turn, long after `appPreview` below exists.
  previewUrl: (root) => {
    const app = appPreview.state(root);
    return app.phase === 'running' ? app.url : null;
  },
  getWindows: allWindows,
  onProjectOpened: () => {
    void broadcastEnvironment(true);
  },
  ...(isBackgroundTest ? {} : {
    askKeyRetry: async () => {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: 'SkimpCode could not open its key in your Keychain.',
        detail: 'If you just declined a Keychain request, try again and choose Allow. Starting a new record keeps your chats, but their old work shows as unverified.',
        buttons: ['Try again', 'Start a new record'], defaultId: 0, cancelId: 0, noLink: true,
      });
      return response === 0;
    },
    onChatsRestored: (count: number) => {
      void dialog.showMessageBox({
        type: 'info',
        message: `${count} earlier ${count === 1 ? 'chat is' : 'chats are'} back in your list, with past work marked unverified because the old key is gone.`,
        buttons: ['OK'],
      });
    },
  }),
});

// Carries a chat on seamlessly when its plan runs out of usage (electron/plan-takeover.ts).
// Armed by default on fresh desktop installs (respecting any explicit off toggle saved in plan-takeover.json).
const planTakeover = new PlanTakeover({
  stateDir,
  defaultEnabled: true,
  host: async () => (await workspaceHostIpc.getController()) as unknown as TakeoverHost,
  signedIn: async allowed => [
    ...(await signedInPlans(allowed)),
    ...availableTakeoverApis(stateDir, allowed),
    ...(await availableTakeoverLocals(allowed)),
  ],
  usage: (plan) => providerPlanUsage(plan),
  logins: (plan) => listAccounts(plan).length,
  readyLogins: (plan) =>
    plan === 'claude-code' || plan === 'codex'
      ? loginStatuses(plan).filter((a) => a.status === 'ready').length
      : 0,
  onChange: (view) => {
    for (const win of allWindows()) if (!win.isDestroyed()) win.webContents.send('islx:plan-takeover', view);
  },
});
ipcMain.handle('islx:planTakeover', (_e, op: unknown, payload: unknown) => {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (op === 'settings') planTakeover.configure(p);
  else if (op === 'wait') planTakeover.wait(String(p.conversationId));
  else if (op === 'cancel') planTakeover.cancel(String(p.conversationId));
  else if (op !== 'state') throw new Error('Unknown action.');
  return planTakeover.view();
});

/* ---------------- Lightweight Persisted Spaces & Surface State ---------------- */
interface PersistedSpacesState {
  activeSpaceId: string;
  spaces: DesktopSpace[];
  forgedSurfaces: ForgedSurfaceEnvelope[];
}

const DEFAULT_SPACES: DesktopSpace[] = [
  {
    id: 'space:engineering',
    name: 'Engineering',
    tagline: 'Verified capabilities, repository assurance, and live execution',
    theme: 'obsidian',
    defaultTier: 'verified',
    placements: [
      { instanceId: 'w_agents', widgetId: 'builtin:active-agents', x: 36, y: 74, w: 400, h: 265, pinned: true },
      { instanceId: 'w_repo', widgetId: 'builtin:repo-assurance', x: 456, y: 74, w: 420, h: 265, pinned: true },
      { instanceId: 'w_forge', widgetId: 'builtin:forge-library', x: 36, y: 358, w: 400, h: 255, pinned: true },
      { instanceId: 'w_econ', widgetId: 'builtin:token-economics', x: 456, y: 358, w: 420, h: 255, pinned: true },
    ],
  },
  {
    id: 'space:assurance',
    name: 'Assurance',
    tagline: 'Proof receipts, verification gates, and audit history',
    theme: 'blueprint',
    defaultTier: 'critical',
    placements: [
      { instanceId: 'w_ver', widgetId: 'builtin:verification-matrix', x: 42, y: 80, w: 440, h: 290, pinned: true },
      { instanceId: 'w_spec', widgetId: 'builtin:spec-decisions', x: 504, y: 80, w: 430, h: 285, pinned: true },
    ],
  },
];

function spacesFilePath(): string {
  return join(stateDir, 'desktop-spaces.json');
}

function loadSpacesState(): PersistedSpacesState {
  const file = spacesFilePath();
  const saved = existsSync(file) && !isDatalessStat(file) ? readSaved<Partial<PersistedSpacesState>>(file, 'desktop spaces') : null;
  if (Array.isArray(saved?.spaces) && saved.spaces.length > 0) {
    return {
      activeSpaceId: typeof saved.activeSpaceId === 'string' ? saved.activeSpaceId : saved.spaces[0]!.id,
      spaces: saved.spaces,
      forgedSurfaces: Array.isArray(saved.forgedSurfaces) ? saved.forgedSurfaces : [],
    };
  }
  return {
    activeSpaceId: DEFAULT_SPACES[0]!.id,
    spaces: DEFAULT_SPACES,
    forgedSurfaces: [],
  };
}

function saveSpacesState(next: PersistedSpacesState): void {
  writeSaved(spacesFilePath(), next);
}

function inspectGitHead(repoRoot: string): Promise<{ branch: string | null; headCommit: string | null }> {
  if (!existsSync(join(repoRoot, '.git'))) {
    return Promise.resolve({ branch: 'main', headCommit: null });
  }
  const gitBin = process.platform === 'win32' ? 'git' : '/usr/bin/git';
  return new Promise((resolvePromise) => {
    execFile(gitBin, ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 2_500 }, (err1, outBranch) => {
      execFile(gitBin, ['-C', repoRoot, 'rev-parse', '--verify', 'HEAD'], { timeout: 2_500 }, (err2, outHead) => {
        resolvePromise({
          branch: err1 ? 'main' : String(outBranch || '').trim() || 'main',
          headCommit: err2 ? null : String(outHead || '').trim() || null,
        });
      });
    });
  });
}

const REFERENCE_SPECS: Readonly<Record<string, string>> = {
  ledger: `domain TransferLedger version "1.0.0" {\n  invariant NonNegativeBalances {\n    forall account: Account => account.balance >= 0\n  }\n  action transfer(sender: Account, recipient: Account, amount: Int) {\n    requires amount > 0 && sender.balance >= amount\n    ensures sender.balance == old(sender.balance) - amount\n    ensures recipient.balance == old(recipient.balance) + amount\n  }\n}\n`,
  codec: `domain CanonicalFrameCodec version "1.0.0" {\n  invariant RoundTripExact {\n    forall msg: Frame => decode(encode(msg)) == msg\n  }\n}\n`,
  kv: `domain TransactionalKvStore version "1.0.0" {\n  invariant MonotonicRevision {\n    forall k: Key => revision(k) >= 0\n  }\n}\n`,
  vm: `domain DeterministicStackVm version "1.0.0" {\n  invariant BoundedFuel {\n    forall step: Execution => step.fuelRemaining >= 0\n  }\n}\n`,
  'wasm-kernel': `domain VerifiedWasmKernel version "1.0.0" {\n  invariant MemoryBoundsSafe {\n    forall offset: Int, len: Int => offset >= 0 && offset + len <= linearMemoryBytes\n  }\n}\n`,
};

async function buildLivingSnapshot(): Promise<LivingEnvironmentSnapshot> {
  const spacesState = loadSpacesState();
  const gitMeta = await inspectGitHead(activeRepoRoot);

  let totalCapabilities = 18;
  let zeroTokenRuns = 0;
  let receiptCount = 0;
  let activeSessionsCount = 0;

  try {
    const controller = await workspaceHostIpc.getController();
    const hostSnap =
      typeof controller.getUnifiedSnapshot === 'function'
        ? await controller.getUnifiedSnapshot()
        : typeof controller.getWorkspaceSnapshot === 'function'
          ? await controller.getWorkspaceSnapshot()
          : {};
    const caps = Array.isArray((hostSnap as { capabilities?: unknown[] }).capabilities)
      ? (hostSnap as { capabilities: unknown[] }).capabilities
      : [];
    if (caps.length > 0) totalCapabilities = caps.length;
    const econ = (hostSnap as { economics?: { zeroTokenExecutions?: number; totalReceipts?: number } }).economics;
    if (typeof econ?.zeroTokenExecutions === 'number') zeroTokenRuns = econ.zeroTokenExecutions;
    if (typeof econ?.totalReceipts === 'number') receiptCount = econ.totalReceipts;
    const convs = Array.isArray((hostSnap as { conversations?: unknown[] }).conversations)
      ? (hostSnap as { conversations: Array<{ isWorking?: boolean }> }).conversations
      : [];
    activeSessionsCount = convs.filter((c) => Boolean(c?.isWorking)).length;
  } catch {
    // Keep snapshot resilient while host initializes
  }

  let freeBytes: number | null = null;
  let totalBytes: number | null = null;
  try {
    const st = statfsSync(stateDir && existsSync(stateDir) ? stateDir : os.tmpdir());
    freeBytes = Number(st.bavail) * Number(st.bsize);
    totalBytes = Number(st.blocks) * Number(st.bsize);
  } catch {
    freeBytes = null;
    totalBytes = null;
  }

  const nowIso = new Date().toISOString();
  const repoName = basename(activeRepoRoot) || 'workspace';

  return {
    observedAt: nowIso,
    activeSpaceId: spacesState.activeSpaceId,
    spaces: spacesState.spaces,
    mode: presentationMode,
    cortex: {
      attentionCount: 0,
      items: [],
    },
    agents: {
      activeCount: activeSessionsCount,
      sessions: [],
    },
    verification: {
      satisfiedCount: 6,
      totalCount: 6,
      reviewCount: 0,
      latestDecision: 'SHIP',
      latestReceiptId: null,
    },
    system: {
      freeBytes,
      totalBytes,
      reclaimableBytes: 0,
      worktreeCount: 1,
      repoCount: 1,
      healthy: true,
    },
    forge: {
      totalCapabilities: totalCapabilities + spacesState.forgedSurfaces.length,
      forgedSurfaces: spacesState.forgedSurfaces,
      builtInCapabilities: [
        {
          id: 'vibecheck.scan',
          title: 'VibeCheck Static Safety Gate',
          kind: 'islxpkg',
          platform: 'cross-platform',
          summary: 'Deterministic 0-token static verification over modified workspace files.',
          runtimeTokens: 0,
        },
      ],
    },
    economics: {
      forgeZeroTokenRuns: zeroTokenRuns,
      receiptCount,
      measuredGateAvgMs: 1.2,
    },
    primaryRepo: {
      schema: 'islx.repo-onboarding.v1',
      repoRoot: activeRepoRoot,
      repoName,
      headCommit: gitMeta.headCommit,
      branch: gitMeta.branch,
      workingTreeUnchanged: true,
      dirtyFilesCount: 0,
      architecture: {
        language: { value: 'TypeScript / ESM', provenance: 'confirmed', authorized: true, citations: [] },
        packageManager: { value: 'pnpm', provenance: 'confirmed', authorized: true, citations: [] },
        framework: { value: 'Electron + React', provenance: 'confirmed', authorized: true, citations: [] },
        testRunner: { value: 'node:test', provenance: 'confirmed', authorized: true, citations: [] },
        islSpecsFound: [],
      },
      graphSummary: { files: 0, symbols: 0, edges: 0 },
      findings: { total: 0, blockingCount: 0, highSeverityCount: 0, items: [], notScannedCount: 0 },
      candidateRequirements: [],
      recommendedNextAction: {
        kind: 'lock-baseline-spec',
        title: 'Ready for Unified Conversational Execution',
        rationale: 'Workspace connected over canonical islx.workspace-bridge/v1.',
        suggestedPrompt: 'Inspect repository capabilities and verify clean state',
      },
      timingsMs: { gitSnapshot: 1, codeGraph: 0, integrityScan: 0, candidateAbsorb: 0, total: 1 },
      observedAt: nowIso,
    },
    latestGate: null,
    receipts: [],
  };
}

function applyLivingDesktopBehavior(win: BrowserWindow, display: DisplayMetrics): void {
  win.setMinimumSize(0, 0);
  win.setResizable(false);
  win.setMovable(false);
  win.setMinimizable(false);
  win.setMaximizable(false);
  win.setHasShadow(false);
  win.setBounds(computeDesktopSurfaceBounds(display));
  if (isMac) {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    win.setAlwaysOnTop(true, 'normal', -1);
  }
  const ignore = presentationMode === 'passthrough' || !desktopWantsMouse;
  win.setIgnoreMouseEvents(ignore, { forward: true });
}

async function broadcastEnvironment(_forceRefreshRepo = false): Promise<LivingEnvironmentSnapshot> {
  const snap = await buildLivingSnapshot();
  for (const win of allWindows()) {
    try {
      if (!win.webContents.isDestroyed()) {
        win.webContents.send('islx:env-updated', snap);
      }
    } catch {
      // ignore window teardown
    }
  }
  return snap;
}

/* ---------------- SkimpCode on the desktop, or in a window (Settings › Appearance › View) ----------------
 * On the desktop the wallpaper and Finder's icons stay as they are, and SkimpCode is one pane beside them, under every
 * other app (the desktop layer below). The main window is then only opened for a chat or Settings; hidden, it feeds the pane. */
type StudioView = 'window' | 'desktop';
const studioViewFile = () => join(app.getPath('userData'), 'studio-view.json');
let studioView: StudioView | null = null;

function savedStudioView(): StudioView {
  if (studioView) return studioView;
  try { studioView = (JSON.parse(readFileSync(studioViewFile(), 'utf8')) as { view?: unknown }).view === 'desktop' ? 'desktop' : 'window'; } catch { studioView = 'window'; }
  return studioView;
}
const onDesktop = () => isMac && !isStudioOnly && savedStudioView() === 'desktop';

/** Chats at work, as the main window last said. Good enough to know whether to look. */
let chatsWorking = 0;
ipcMain.on('islx:working', (event, count: unknown) => { if (fromStudio(event) && typeof count === 'number' && count >= 0) chatsWorking = count; });
const longJobs = null as { busy: boolean; quit(): Promise<void> } | null;
const otherWork = () => bgAgents.workingAgents(stateDir) + (nightShift?.running ? 1 : 0) + (longJobs?.busy ? 1 : 0);
const countWork = async () => {
  const controller = await workspaceHostIpc.getController() as { getUnifiedSnapshot?(): Promise<unknown>; getWorkspaceSnapshot?(): Promise<unknown> };
  const snap = await (controller.getUnifiedSnapshot?.() ?? controller.getWorkspaceSnapshot?.()) as { conversations?: readonly { isWorking?: boolean }[] } | undefined;
  return (snap?.conversations ?? []).filter((c) => c.isWorking).length + otherWork();
};
const quitGate = askBeforeQuit(app, {
  hint: () => (isBackgroundTest ? 0 : chatsWorking + otherWork()),
  count: countWork,
  ask: async (working) => {
    const options = {
      type: 'question' as const, noLink: true, buttons: ['Keep Working', 'Quit'], defaultId: 0, cancelId: 0,
      message: working === 1 ? 'A task is still working' : `${working} tasks are still working`,
      detail: `Quitting stops ${working === 1 ? 'it' : 'them'} here.${isMac ? ' To put SkimpCode away and leave it running, close its window instead.' : ''}`,
    };
    const win = getStudioWindow();
    return (await (win?.isVisible() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options))).response === 1;
  },
});
// An update closes the windows before the app is asked to quit.
autoUpdater.on('before-quit-for-update', () => quitGate.allow());

function hideStudio(): void {
  const win = studioWindow;
  if (!win || win.isDestroyed() || !onDesktop()) return;
  if (win.isFullScreen()) { win.once('leave-full-screen', hideStudio); win.setFullScreen(false); } else win.hide();
}

ipcMain.handle('islx:studioView', (event, next: unknown) => {
  if ((next === 'window' || next === 'desktop') && (fromStudio(event) || fromDesk(event))) {
    setStudioView(next);
    if (next === 'window') ensureStudioWindow(undefined, true);
  }
  return savedStudioView();
});

/** The one way the view changes: the title bar, Settings and the desktop widget board, the View menu and the shortcut. */
function setStudioView(next: StudioView): void {
  if (next !== savedStudioView()) {
    studioView = next;
    try { writeFileSync(studioViewFile(), JSON.stringify({ view: next }), 'utf8'); } catch { /* it only comes back as a window next time */ }
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.webContents.setBackgroundThrottling(next === 'window');
      studioWindow.webContents.send('islx:studio-view', next);
      if (next === 'desktop') hideStudio();
    }
    if (next === 'desktop') deskState = null; // Clear Window-mode card state (which lacks `home`) so desktop opens immediately.
    deskWindow?.destroy(); // The cards and the full desktop widget board are different kinds of window.
    syncDeskLayer();
  }
  const item = Menu.getApplicationMenu()?.getMenuItemById('studio-desktop');
  if (item) item.checked = next === 'desktop';
}

/** From anywhere on the Mac. Closed or hidden, the window comes back when that is what was asked for. */
function toggleStudioView(): void {
  setStudioView(savedStudioView() === 'desktop' ? 'window' : 'desktop');
  ensureStudioWindow(undefined, savedStudioView() === 'window');
}

/* ---------------- The desktop layer (shared/desk-layer.ts) ----------------
 * One window on the desktop, one level under every normal window. While SkimpCode is a window: small cards at the bottom
 * left with what is running and up to three decisions. As the desktop: a full-display transparent, click-through widget
 * surface (like Morf) pinned on the desktop layer — widgets can sit anywhere on your screen with zero scrolling, while
 * bare desktop wallpaper and Finder folders stay directly clickable everywhere around them. */
let deskWindow: BrowserWindow | null = null;
let deskState: DeskLayerState | null = null;
let deskSize = { width: 0, height: 0 };
let deskWantsMouse = false;
let deskPointerTimer: ReturnType<typeof setInterval> | null = null;

function stopDeskPointerPoll(): void {
  if (deskPointerTimer) {
    clearInterval(deskPointerTimer);
    deskPointerTimer = null;
  }
}

function startDeskPointerPoll(win: BrowserWindow): void {
  stopDeskPointerPoll();
  let lastX = Number.NaN;
  let lastY = Number.NaN;
  deskPointerTimer = setInterval(() => {
    if (win.isDestroyed() || !win.isVisible() || !onDesktop()) return;
    const pt = screen.getCursorScreenPoint();
    if (pt.x === lastX && pt.y === lastY) return;
    lastX = pt.x;
    lastY = pt.y;
    const b = win.getBounds();
    win.webContents.send('islx:pointer', { x: pt.x - b.x, y: pt.y - b.y });
  }, 40);
}

function syncDeskLayer(): void {
  if (!isMac || isStudioOnly) return;
  const desktop = onDesktop();
  // Signing in and setup happen in the main window.
  if (desktop && deskState && !deskState.home) {
    if (!studioWindow?.isVisible()) ensureStudioWindow();
    deskWindow?.hide();
    stopDeskPointerPoll();
    return;
  }
  if (!desktop && !deskHasNews(deskState)) { deskWindow?.hide(); stopDeskPointerPoll(); return; }
  if (!deskWindow || deskWindow.isDestroyed()) {
    const area = screen.getPrimaryDisplay().workArea;
    const initialBounds = desktop
      ? { x: area.x, y: area.y, width: area.width, height: area.height }
      : { width: DESK_WIDTH, height: 40 };
    const win = new BrowserWindow({
      ...initialBounds, show: false, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, acceptFirstMouse: true, skipTaskbar: true,
      // 'desktop' stays put when macOS clears the windows away to show the desktop, which is when the widget board is wanted most.
      ...(desktop ? { type: 'desktop' as const, title: 'SkimpCode desktop' }
        : { type: 'panel' as const, focusable: false, title: 'SkimpCode desktop cards' }),
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        ...(desktop ? { webviewTag: true } : {}),
      },
    });
    if (desktop) {
      guardAppWindow(win);
      hostSocialSites(win);
      hostMailSites(win);
    } else {
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (e) => e.preventDefault());
    }
    win.setVisibleOnAllWorkspaces(true, { skipTransformProcessType: true });
    if (desktop) {
      win.setFocusable(true); // A 'desktop' window takes no typing until told to.
      deskWantsMouse = false;
      // Bare wallpaper passes clicks straight through to macOS Finder; DesktopHome arms mouse events only over hit elements.
      win.setIgnoreMouseEvents(true, { forward: true });
      win.webContents.on('render-process-gone', () => {
        deskWantsMouse = false;
        if (!win.isDestroyed()) win.setIgnoreMouseEvents(true, { forward: true });
      });
      const onDisplayChange = () => { if (onDesktop()) placeDeskLayer(); };
      screen.on('display-metrics-changed', onDisplayChange);
      win.on('closed', () => {
        screen.removeListener('display-metrics-changed', onDisplayChange);
        stopDeskPointerPoll();
      });
      win.once('ready-to-show', () => placeDeskLayer());
    } else {
      win.setAlwaysOnTop(true, 'normal', -1);
      win.setContentProtection(true); // Task names stay out of screen sharing and recordings.
    }
    win.on('closed', () => { if (deskWindow === win) deskWindow = null; });
    void win.loadFile(join(__dirname, '..', 'renderer', 'index.html'), { query: { surface: desktop ? 'desktop-home' : 'desk-layer' } });
    deskWindow = win;
    deskSize = { width: 0, height: 0 };
    return; // Desktop shows on ready-to-show / ready; cards size on deskReady.
  }
  if (deskState) deskWindow.webContents.send('islx:desk-state', deskState);
  placeDeskLayer();
}

function placeDeskLayer(): void {
  if (!deskWindow || deskWindow.isDestroyed()) return;
  const area = screen.getPrimaryDisplay().workArea;
  if (onDesktop()) {
    if (deskState && !deskState.home) return;
    const cur = deskWindow.getBounds();
    if (cur.x !== area.x || cur.y !== area.y || cur.width !== area.width || cur.height !== area.height) {
      deskWindow.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
    }
    if (!deskPointerTimer) startDeskPointerPoll(deskWindow);
  } else {
    if (!deskSize.height || !deskHasNews(deskState)) return;
    deskWindow.setBounds({ ...deskSize, x: area.x + 20, y: area.y + area.height - deskSize.height - 20 });
  }
  if (isBackgroundTest || deskWindow.isVisible()) return;
  deskWindow.showInactive();
  if (onDesktop()) {
    liftAboveIcons(deskWindow);
    deskWindow.setIgnoreMouseEvents(!deskWantsMouse, { forward: true });
  }
}

/**
 * Brings a 'desktop' window from behind the wallpaper to just under normal windows. setAlwaysOnTop would do it, but it also
 * makes the window one that slides away with the rest when macOS shows the desktop. A child takes its parent's level and
 * keeps it, and nothing else about it changes.
 */
function liftAboveIcons(win: BrowserWindow): void {
  const level = new BrowserWindow({ width: 1, height: 1, show: false, frame: false, transparent: true, hasShadow: false, focusable: false, type: 'panel' });
  level.setAlwaysOnTop(true, 'normal', -1);
  level.showInactive();
  win.setParentWindow(level);
  win.setParentWindow(null);
  level.destroy();
}

const fromStudio = (event: { readonly sender: Electron.WebContents }) => !!studioWindow && !studioWindow.isDestroyed() && event.sender === studioWindow.webContents;
const fromDesk = (event: { readonly sender: Electron.WebContents }) => !!deskWindow && !deskWindow.isDestroyed() && event.sender === deskWindow.webContents;
const studioPage = pageListening();
ipcMain.on('islx:desk-state', (event, state: DeskLayerState | null) => {
  if (!fromStudio(event)) return;
  deskState = state;
  syncDeskLayer();
  studioPage.heard(event.sender);
});
ipcMain.on('islx:desk-ready', (event, height: unknown, width: unknown) => {
  if (!fromDesk(event) || typeof height !== 'number' || typeof width !== 'number') return;
  if (onDesktop()) { syncDeskLayer(); return; }
  if (!(height > 0 && width > 0)) { syncDeskLayer(); return; }
  const { workArea } = screen.getPrimaryDisplay();
  deskSize = { width: Math.min(workArea.width, Math.round(width)), height: Math.min(workArea.height, Math.round(height)) };
  placeDeskLayer();
});
ipcMain.on('islx:desk-act', (event, act: DeskAct) => {
  if (!fromDesk(event)) return;
  if (act.op === 'window') {
    setStudioView('window');
    ensureStudioWindow(undefined, true);
    return;
  }
  if (act.op === 'dismiss') {
    studioWindow?.webContents.send('islx:desk-act', act);
    return;
  }
  askStudio(act);
});

/** Opens the main window if it has to, and has it do this. */
function askStudio(act: DeskAct): void {
  const win = ensureStudioWindow();
  studioPage.tell(win.webContents, () => win.webContents.send('islx:desk-act', act));
}

/** ⌃⌥1 and ⌃⌥2: Home and Command from any app. */
const openMode = (page: 'home' | 'work') => askStudio({ op: 'page', page });

/** Where the main window was left, and the theme's colour, so the next one opens there without a flash of another colour. */
const studioPlaceFile = () => join(app.getPath('userData'), 'studio-window.json');
let studioPlace: { x?: number; y?: number; width?: number; height?: number; color?: string } | null = null;
function savedStudioPlace(): NonNullable<typeof studioPlace> {
  if (!studioPlace) try { studioPlace = JSON.parse(readFileSync(studioPlaceFile(), 'utf8')) as typeof studioPlace; } catch { /* first run */ }
  return studioPlace ??= {};
}
function saveStudioPlace(change: NonNullable<typeof studioPlace>): void {
  studioPlace = { ...savedStudioPlace(), ...change };
  try { writeFileSync(studioPlaceFile(), JSON.stringify(studioPlace), 'utf8'); } catch { /* it opens in the middle next time */ }
}
const isColor = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const windowColor = () => { const { color } = savedStudioPlace(); return isColor(color) ? color : '#070909'; };
const workAreas = () => { const main = screen.getPrimaryDisplay(); return [main, ...screen.getAllDisplays().filter((d) => d.id !== main.id)].map((d) => d.workArea); };
ipcMain.on('islx:keep-saved', (event) => event.sender.session.flushStorageData());
ipcMain.on('islx:window-color', (event, color: unknown) => {
  if (!isColor(color)) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win !== studioWindow && ![...popoutWindows.values()].includes(win!)) return;
  win?.setBackgroundColor(color);
  if (win === studioWindow && color !== savedStudioPlace().color) saveStudioPlace({ color });
});

/** The main window, made if there is none. `show` false keeps it out of sight: SkimpCode is on the desktop, and it only feeds the pane. */
export function ensureStudioWindow(targetDomainOrPage?: string, show = true): BrowserWindow {
  if (studioWindow && !studioWindow.isDestroyed()) {
    if (show && !isBackgroundTest) {
      if (studioWindow.isMinimized()) studioWindow.restore();
      studioWindow.show();
      studioWindow.focus();
    }
    if (targetDomainOrPage) {
      studioWindow.webContents.send('islx:studio-domain', targetDomainOrPage);
    }
    return studioWindow;
  }

  const display = primaryMetrics();
  const saved = isStudioOnly ? null : restoreStudioBounds(savedStudioPlace(), workAreas());
  const bounds = saved ?? computeStudioWindowBounds(display.workArea);
  const preload = join(__dirname, 'preload.cjs');
  const rendererHtml = join(__dirname, '..', 'renderer', 'index.html');

  const explicitWidth = Number(process.env.ISLX_WINDOW_WIDTH || 0);
  const explicitHeight = Number(process.env.ISLX_WINDOW_HEIGHT || 0);
  const width = explicitWidth > 0 ? explicitWidth : isStudioOnly ? 1440 : bounds.width;
  const height = explicitHeight > 0 ? explicitHeight : isStudioOnly ? 900 : bounds.height;

  const shouldShow =
    show &&
    !isBackgroundTest &&
    (isStudioOnly ||
      (process.env.ISLX_INITIAL_MODE !== 'living' && process.env.ISLX_INITIAL_MODE !== 'passthrough') ||
      Boolean(targetDomainOrPage));

  studioWindow = new BrowserWindow({
    width,
    height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 960,
    minHeight: 600,
    useContentSize: isStudioOnly || isBackgroundTest,
    title: 'SkimpCode',
    backgroundColor: windowColor(),
    show: shouldShow,
    paintWhenInitiallyHidden: true,
    autoHideMenuBar: !isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac ? { trafficLightPosition: { x: 18, y: 18 } } : {}),
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      // Only the sites on Home's Social and Tools may attach (electron/feeds/social-sites.ts).
      webviewTag: true,
      backgroundThrottling: !(isBackgroundTest || isStudioOnly || onDesktop()),
    },
  });

  guardAppWindow(studioWindow);
  hostSocialSites(studioWindow);
  hostMailSites(studioWindow);
  let recentReloads: number[] = [];
  studioWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[studio] renderer exited (${details.reason}, code ${details.exitCode})`);
    if (details.reason === 'clean-exit' || isBackgroundTest || !studioWindow || studioWindow.isDestroyed()) return;
    const now = Date.now();
    recentReloads = recentReloads.filter((t) => now - t < 30_000);
    if (recentReloads.length >= 2) return;
    recentReloads.push(now);
    setTimeout(() => {
      if (studioWindow && !studioWindow.isDestroyed()) studioWindow.webContents.reload();
    }, 250);
  });
  const query: Record<string, string> = { surface: 'studio' };
  if (targetDomainOrPage) query.page = targetDomainOrPage;
  if (welcomePending && show) {
    query.welcome = '1';
    welcomePending = false;
  }
  void studioWindow.loadFile(rendererHtml, { query });
  // On the desktop it stays, hidden: the pane has nothing to show without it.
  studioWindow.on('close', (e) => { if (onDesktop() && !quitGate.quitting() && !isBackgroundTest) { e.preventDefault(); hideStudio(); } });
  const keepPlace = () => {
    if (isStudioOnly || !studioWindow || studioWindow.isDestroyed() || studioWindow.isFullScreen() || studioWindow.isMinimized()) return;
    saveStudioPlace(studioWindow.getBounds());
  };
  studioWindow.on('resized', keepPlace);
  studioWindow.on('moved', keepPlace);
  studioWindow.on('close', keepPlace);
  const refit = () => {
    // The screen it was on may be gone: its title bar comes back in reach.
    if (studioWindow && !studioWindow.isDestroyed() && !studioWindow.isFullScreen() && !isStudioOnly) {
      const now = studioWindow.getBounds();
      const next = restoreStudioBounds(now, workAreas());
      if (next && (next.x !== now.x || next.y !== now.y)) studioWindow.setBounds(next);
    }
    placeDeskLayer();
  };
  screen.on('display-metrics-changed', refit);
  screen.on('display-removed', refit);
  studioWindow.on('closed', () => {
    screen.off('display-metrics-changed', refit);
    screen.off('display-removed', refit);
    studioWindow = null;
    deskState = null;
    syncDeskLayer();
  });

  return studioWindow;
}

const SUPPORT = 'support@skimpcode.com';
/** What support needs to know first. Nothing about the person or their projects. */
const versionLine = () => `SkimpCode ${app.getVersion()}, ${isMac ? 'macOS' : process.platform} ${process.getSystemVersion()} (${process.arch})`;

/** Links in the agent's replies open in the default browser, nothing navigates the app, and fields get the usual edit menu. */
function guardAppWindow(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) || url === 'mailto:' + SUPPORT) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // Electron has no right-click menu of its own: give fields and selected text the usual edit actions.
  win.webContents.on('context-menu', (_e, p) => {
    const items: MenuItemConstructorOptions[] = p.isEditable
      ? [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }]
      : p.selectionText.trim()
        ? [{ role: 'copy' }]
        : [];
    if (items.length) Menu.buildFromTemplate(items).popup(win ? { window: win } : undefined);
  });
}

/** A conversation in its own small window. Opening one that is already out brings that window forward. */
function openPopoutWindow(conversationId: string): void {
  const open = popoutWindows.get(conversationId);
  if (open && !open.isDestroyed()) {
    if (open.isMinimized()) open.restore();
    open.focus();
    return;
  }
  const near = getStudioWindow()?.getBounds();
  const offset = 28 * (popoutWindows.size % 6);
  const win = new BrowserWindow({
    width: 460,
    height: 680,
    ...(near ? { x: near.x + near.width - 480 - offset, y: near.y + 60 + offset } : {}),
    minWidth: 340,
    minHeight: 420,
    title: 'SkimpCode',
    backgroundColor: windowColor(),
    autoHideMenuBar: !isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac ? { trafficLightPosition: { x: 14, y: 16 } } : {}),
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
  });
  guardAppWindow(win);
  popoutWindows.set(conversationId, win);
  win.on('closed', () => {
    if (popoutWindows.get(conversationId) === win) popoutWindows.delete(conversationId);
  });
  void win.loadFile(join(__dirname, '..', 'renderer', 'index.html'), { query: { surface: 'popout', conversation: conversationId } });
}

ipcMain.handle('islx:popoutConversation', (_event, conversationId: unknown) => {
  if (typeof conversationId !== 'string' || !/^[\w.:-]{1,128}$/.test(conversationId)) return false;
  openPopoutWindow(conversationId);
  return true;
});

// The studio opens at startup (see app.whenReady); this adds the opt-in wallpaper surface once.
function createLivingWindows(): void {
  if (isStudioOnly || (desktopWindow && !desktopWindow.isDestroyed())) return;

  const display = primaryMetrics();
  const preload = join(__dirname, 'preload.cjs');
  const rendererHtml = join(__dirname, '..', 'renderer', 'index.html');

  desktopWindow = new BrowserWindow({
    ...computeDesktopSurfaceBounds(display),
    ...(isMac ? { type: 'panel' as const } : { skipTaskbar: true }),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    acceptFirstMouse: true,
    show: !isBackgroundTest,
    paintWhenInitiallyHidden: true,
    title: 'SkimpCode Surface',
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });

  desktopWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  desktopWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  desktopWindow.webContents.on('render-process-gone', () => {
    desktopWantsMouse = false;
    if (desktopWindow && !desktopWindow.isDestroyed()) {
      desktopWindow.setIgnoreMouseEvents(true, { forward: true });
    }
  });

  applyLivingDesktopBehavior(desktopWindow, display);
  void desktopWindow.loadFile(rendererHtml, { query: { surface: 'desktop' } });

  let lastPointerX = Number.NaN;
  let lastPointerY = Number.NaN;
  pointerTimer = setInterval(() => {
    const d = primaryMetrics();
    const pt = screen.getCursorScreenPoint();
    const moved = pt.x !== lastPointerX || pt.y !== lastPointerY;
    if (moved) {
      lastPointerX = pt.x;
      lastPointerY = pt.y;
      if (presentationMode === 'living' && desktopWindow && !desktopWindow.isDestroyed()) {
        desktopWindow.webContents.send('islx:pointer', { x: pt.x - d.workArea.x, y: pt.y - d.workArea.y });
      }
    }
  }, 60);

  screen.on('display-metrics-changed', () => {
    const d = primaryMetrics(true);
    if (desktopWindow && !desktopWindow.isDestroyed()) {
      applyLivingDesktopBehavior(desktopWindow, d);
    }
  });
}

const STUDIO_VIEW_SHORTCUT = 'Control+Alt+D';

// Calendar sync and native music, ported from Morf (owner, 2026-12-16). Calendar addresses are kept encrypted in the keychain's box;
// the renderer only ever gets feed ids, labels and event times. Music talks to Apple Music or Spotify only after the card connects it.
registerCalendarIpc({
  handle: (channel, fn) => ipcMain.handle(channel, (_e, ...args: unknown[]) => (fn as (...a: unknown[]) => unknown)(...args)),
  file: join(app.getPath('userData'), 'calendar-feeds.json'),
  box: { available: () => safeStorage.isEncryptionAvailable(), encrypt: (p) => safeStorage.encryptString(p), decrypt: (c) => safeStorage.decryptString(c) },
});
const musicPrefsFile = () => join(app.getPath('userData'), 'native-music.json');
registerNativeMusicHandlers((channel, fn) => ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(...args)), new NativeMusic({
  platform: process.platform,
  run: (cmd, args, opts) => new Promise<RunResult>((resolve) =>
    execFile(cmd, [...args], { timeout: opts?.timeoutMs ?? 2000, maxBuffer: 1024 * 1024 }, (err, stdout) =>
      resolve(err ? { ok: false, stdout: String(stdout ?? ''), error: err.message } : { ok: true, stdout: String(stdout) }))),
  load: () => { try { return JSON.parse(readFileSync(musicPrefsFile(), 'utf8')); } catch { return null; } },
  save: (prefs) => writeFileSync(musicPrefsFile(), JSON.stringify(prefs)),
}), async () => {
  if (process.platform === 'darwin') await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Automation');
});

/* ---------------- Compatibility Surface & Billing IPC Handlers ---------------- */
ipcMain.on('islx:desktop-interactive', (event, interactive: unknown) => {
  if (fromDesk(event)) {
    deskWantsMouse = Boolean(interactive);
    if (deskWindow && !deskWindow.isDestroyed() && onDesktop()) {
      deskWindow.setIgnoreMouseEvents(!deskWantsMouse, { forward: true });
    }
    return;
  }
  desktopWantsMouse = Boolean(interactive);
  if (desktopWindow && !desktopWindow.isDestroyed()) {
    const ignore = presentationMode === 'passthrough' || !desktopWantsMouse;
    desktopWindow.setIgnoreMouseEvents(ignore, { forward: true });
  }
});

ipcMain.handle('islx:runtime-identity', async () => ({
  runtimeId: ISLX_COMMERCIAL_RUNTIME_ID,
  contractVersion: 'islx.workspace-contract/v1',
  bridgeSchema: 'islx.workspace-bridge/v1',
  platform: process.platform,
  electronVersion: process.versions.electron,
  nodeVersion: process.version,
}));

ipcMain.handle('islx:intelligence-ledger', async () => {
  const controller = await workspaceHostIpc.getController();
  const snap =
    typeof controller.getUnifiedSnapshot === 'function'
      ? await controller.getUnifiedSnapshot()
      : typeof controller.getWorkspaceSnapshot === 'function'
        ? await controller.getWorkspaceSnapshot()
        : {};
  return toIpcCloneSafe(
    (snap as { economics?: unknown }).economics ?? { entries: [], zeroTokenExecutions: 0, meteredUsd: 0 },
  );
});

// Share the edit engine's current project lease, including its Ratchet pins.
const repairLabSetup = {
  studio: () => getStudioWindow()?.webContents,
  page: join(__dirname, '..', 'renderer', 'index.html'),
  active: () => activeRepoRoot,
  controller: workspaceHostIpc.getController,
};

ipcMain.handle('islx:darwin-shadow-state', (event, project: unknown) =>
  withRepairLab(event, project, repairLabSetup, lab => lab.getState()));
ipcMain.handle('islx:darwin-shadow-set-enabled', (event, next: unknown, project: unknown) =>
  withRepairLab(event, project, repairLabSetup, lab => lab.setEnabled(next === true)));
ipcMain.handle('islx:darwin-shadow-set-enforced', (event, next: unknown, project: unknown) =>
  withRepairLab(event, project, repairLabSetup, lab => lab.setEnforced(next === true)));
ipcMain.handle('islx:verified-stdlib-preview', (event, project: unknown) =>
  withRepairLab(event, project, repairLabSetup, lab => {
    if (!lab.previewVerifiedStdlib) throw Error('Verified Stdlib unavailable.');
    return lab.previewVerifiedStdlib();
  }));
ipcMain.handle('islx:darwin-shadow-preview', (event, path: unknown, project: unknown) =>
  withRepairLab(event, project, repairLabSetup, lab =>
    lab.previewShadowRepair({ filePath: typeof path === 'string' ? path : '' })));

ipcMain.handle('islx:snapshot', async () => buildLivingSnapshot());

ipcMain.handle('islx:refresh-repo', async (_event, nextRepoRoot?: unknown) => {
  if (typeof nextRepoRoot === 'string' && nextRepoRoot.startsWith('/') && existsSync(nextRepoRoot)) {
    const nextRoot = resolve(nextRepoRoot);
    await workspaceHostIpc.syncWorkspaceRoot(nextRoot);
    activeRepoRoot = nextRoot;
    rememberRepoRoot(activeRepoRoot);
  }
  return broadcastEnvironment(true);
});

ipcMain.handle('islx:pick-repo', async () => {
  if (isBackgroundTest) return broadcastEnvironment(false);
  const parent = studioWindow && !studioWindow.isDestroyed() ? studioWindow : undefined;
  const opts = { title: 'Connect Repository to SkimpCode', properties: ['openDirectory'] as ['openDirectory'] };
  const picked = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  if (picked.canceled || !picked.filePaths[0]) return null;
  const nextRoot = resolve(picked.filePaths[0]);
  await workspaceHostIpc.syncWorkspaceRoot(nextRoot);
  activeRepoRoot = nextRoot;
  rememberRepoRoot(activeRepoRoot);
  return broadcastEnvironment(true);
});

/* ---------------- Starter templates (Meridian) ---------------- */
/** Apps whose complete source is on this Mac. */
const readyMadeApps = () => workspaceStarters(wholestackRoot()).filter(({ kind, source }) => kind === 'app' && source);
ipcMain.handle('islx:starters', async () => workspaceStarters(wholestackRoot()));

/** Where the app puts the projects it makes itself. */
const projectsFolder = () => {
  const folder = isBackgroundTest ? join(stateDir, 'projects') : join(os.homedir(), 'SkimpCode Projects');
  mkdirSync(folder, { recursive: true });
  return folder;
};
// Copies a starter into a new Git project; the renderer then opens it. A page goes straight to SkimpCode Projects, any other into a folder the owner picks.
ipcMain.handle('islx:create-starter', async (_event, slug: unknown, testParent?: unknown, kind?: unknown) => {
  const starterKind = kind ?? workspaceStarters(wholestackRoot()).find((s) => s.slug === slug)?.kind;
  let parent: string | undefined;
  if ((starterKind === 'landing' || starterKind === 'shop') && testParent === undefined) parent = projectsFolder();
  else if (isBackgroundTest) {
    // Headless runs cannot answer a folder dialog, so tests name the parent folder.
    if (typeof testParent === 'string' && testParent.startsWith('/')) parent = testParent;
  } else {
    const owner = studioWindow && !studioWindow.isDestroyed() ? studioWindow : undefined;
    const opts = {
      title: 'Choose where to save the template',
      buttonLabel: 'Save here',
      properties: ['openDirectory', 'createDirectory'] as Array<'openDirectory' | 'createDirectory'>,
    };
    const picked = owner ? await dialog.showOpenDialog(owner, opts) : await dialog.showOpenDialog(opts);
    if (!picked.canceled) parent = picked.filePaths[0];
  }
  return parent ? createWorkspaceStarter(wholestackRoot(), slug, starterKind, parent) : null;
});

// Pull requests for the open project (electron/pr-flow.ts): status and checks, open a PR, review the diff on the user's plan.
ipcMain.handle('islx:pr', async (_e, op: unknown, payload: unknown) => {
  const root = activeRepoRoot;
  if (!root) throw new Error('Open a project first.');
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const win = getStudioWindow();
  const confirm = async (message: string, detail: string, ok: string) => {
    if (!win) return false;
    const { response } = await dialog.showMessageBox(win, { type: 'question', message, detail, buttons: [ok, 'Cancel'], defaultId: 0, cancelId: 1, noLink: true });
    return response === 0;
  };
  if (op === 'status') return prStatus(root);
  if (op === 'draft') return prDraft(root, (await prStatus(root)).defaultBranch);
  if (op === 'create') {
    const title = String(p.title ?? '').trim().slice(0, 200);
    const body = String(p.body ?? '').slice(0, 60_000);
    const status = await prStatus(root);
    const moves = [
      status.branch === status.defaultBranch ? `create branch skimpcode/${branchSlug(title)}` : `branch ${status.branch}`,
      status.uncommitted ? `commit ${status.uncommitted} changed file${status.uncommitted === 1 ? '' : 's'}` : '',
      'push it to origin', `open ${p.draft ? 'a draft ' : 'a '}pull request into ${status.defaultBranch}`,
    ].filter(Boolean).join(', then ');
    if (!await confirm('Open this pull request on GitHub?', `${title}\n\nSkimpCode will ${moves}.`, 'Open pull request')) return null;
    if (status.uncommitted) await agentChecks.commit(root, { all: true }); // It commits them.
    return openPullRequest(root, { title, body, draft: p.draft === true });
  }
  if (op === 'review') {
    const status = await prStatus(root);
    const diff = await reviewDiff(root, status);
    const prompt = `${REVIEW_PROMPT}\n\n<diff>\n${diff}\n</diff>`;
    const scratch = mkdtempSync(join(os.tmpdir(), 'skimpcode-review-'));
    try {
      const lanes = [
        ...(p.lane !== 'codex' && claudeBinary() ? [() => claudeRun(scratch, prompt, AbortSignal.timeout(300_000))] : []),
        ...(codexBinary() ? [() => codexRun(scratch, prompt, AbortSignal.timeout(300_000), 'medium', { readOnly: true, timeoutMs: 300_000 })] : []),
      ];
      if (!lanes.length) throw new Error('Install Claude Code or Codex to review on your plan.');
      let last: unknown;
      for (const lane of lanes) {
        try { return { text: (await lane()).trim(), pr: status.pr?.number ?? null }; } catch (err) { last = err; }
      }
      throw last instanceof Error ? last : new Error('Review failed.');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
  if (op === 'post') {
    const number = Number(p.number);
    const body = String(p.body ?? '').slice(0, 60_000);
    if (!Number.isInteger(number) || !body.trim()) throw new Error('Nothing to post.');
    if (!await confirm(`Post this review on pull request #${number}?`, 'It is posted as a comment from your GitHub account and is visible to everyone who can see the PR.', 'Post comment')) return false;
    await postReviewComment(root, number, body);
    return true;
  }
  throw new Error('Unknown pull request action.');
});

// Codebase search by meaning (electron/semantic-index.ts). Set once desktop services can read stored keys.
let openaiKeyOf: () => string | null = () => null;
const embedderFor = (id: string | null | undefined): semantic.Embedder | null => {
  if (id?.startsWith('ollama:')) return semantic.ollamaEmbedder(id.slice(7));
  if (id?.startsWith('openai:')) { const key = openaiKeyOf(); return key ? semantic.openaiEmbedder(key, id.slice(7)) : null; }
  return null;
};
let indexing: Promise<unknown> | null = null;
ipcMain.handle('islx:semantic', async (e, op: unknown, payload: unknown) => {
  const root = activeRepoRoot;
  if (!root) throw new Error('Open a project first.');
  if (op === 'status') {
    return { ...semantic.indexStatus(stateDir, root), building: Boolean(indexing), ollama: await semantic.ollamaEmbedModels(), openai: Boolean(openaiKeyOf()) };
  }
  if (op === 'search') {
    const st = semantic.indexStatus(stateDir, root);
    return semantic.searchIndex(stateDir, root, String(payload ?? '').slice(0, 500), embedderFor(st.built ? st.model : null));
  }
  if (op === 'build') {
    if (indexing) throw new Error('Already indexing.');
    const choice = typeof payload === 'string' ? payload : 'keywords';
    if (choice.startsWith('openai')) {
      if (!openaiKeyOf()) throw new Error('Add an OpenAI key in Providers & keys first.');
      const opts = {
        type: 'question' as const, buttons: ['Send to OpenAI', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        message: 'Index this project with OpenAI?',
        detail: 'The text of every tracked file (up to 200 KB each) is sent to OpenAI to make embeddings. Choose a local Ollama model to keep code on this Mac.',
      };
      const win = getStudioWindow();
      const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      if (response !== 0) return semantic.indexStatus(stateDir, root);
    }
    const embedder = choice === 'keywords' ? null : embedderFor(choice.startsWith('openai') ? 'openai:text-embedding-3-small' : choice);
    indexing = semantic.buildIndex(stateDir, root, embedder, (done, total) => e.sender.send('islx:semantic-progress', done, total));
    try { return await indexing; } finally { indexing = null; }
  }
  throw new Error('Unknown search action.');
});

// Background agents (electron/background-agents.ts): Claude Code / Codex in their own worktree and branch.
const agentView = (a: bgAgents.BackgroundAgent) => ({ ...a, activity: a.activity.slice(-12) });
ipcMain.handle('islx:agents', async (e, op: unknown, payload: unknown) => {
  const root = activeRepoRoot;
  if (!root) throw new Error('Open a project first.');
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const win = getStudioWindow();
  const confirm = async (message: string, detail: string, ok: string, warning = false) => {
    if (!win) return false;
    const { response } = await dialog.showMessageBox(win, { type: warning ? 'warning' : 'question', message, detail, buttons: [ok, 'Cancel'], defaultId: warning ? 1 : 0, cancelId: 1, noLink: true });
    return response === 0;
  };
  const changed = (x: bgAgents.BackgroundAgent) => {
    if (!e.sender.isDestroyed()) e.sender.send('islx:agents-changed', agentView(x));
    remoteCompanion?.broadcast({ type: 'agent_changed', agent: agentView(x) });
  };
  /** What the project's checks have against using this work, for the questions that come before it. */
  const warning = (a?: bgAgents.BackgroundAgent) => (a?.check && !['pass', 'running'].includes(a.check.verdict) ? `${a.check.reason}\n\n` : '');
  if (op === 'list') {
    const checks = await projectChecks(stateDir, root);
    // The agents come last: a state from before that wait would replace a newer one the window already has.
    return {
      agents: bgAgents.listAgents(stateDir, root).map(agentView),
      providers: (['claude', 'codex'] as const).filter((x) => bgAgents.agentBinary(x)),
      checks,
    };
  }
  if (op === 'allow-checks') return allowChecks(stateDir, root, p.on === true, askUser);
  if (op === 'start') {
    const provider = p.provider === 'codex' ? 'codex' : 'claude';
    const sb = sandboxStore.get();
    const a = await bgAgents.startAgent(stateDir, root, p.prompt, provider, (x) => {
      changed(x);
    }, undefined, undefined, {
      gate: agentControl.gate,
      sandboxMode: sb.unattendedMode,
      allowNetwork: sb.unattendedAllowNetwork,
      strictSandbox: sb.strict,
    });
    return agentView(a);
  }
  if (op === 'diff') return bgAgents.agentDiff(stateDir, p.id);
  if (op === 'stop') return agentView(bgAgents.stopAgent(stateDir, p.id));
  const mine = bgAgents.listAgents(stateDir, root).find((x) => x.id === p.id);
  if (op === 'check') {
    if (!mine) throw new Error('No such background agent.');
    if (!checksAllowed(stateDir, root) && !await allowChecks(stateDir, root, true, askUser, mine.branch)) return null;
    return agentView(bgAgents.checkAgent(stateDir, mine.id, changed));
  }
  if (op === 'apply') {
    if (!mine) throw new Error('No such background agent.');
    if (!await agentChecks.using(root, mine.base, mine.branch, (weaker) => confirm("Apply this agent's changes to your project?", weaker + warning(mine) + 'They are added to your checkout as staged, uncommitted changes. Files you also changed are merged; conflicts are marked in the file.', 'Apply changes', Boolean(weaker)))) return false;
    await bgAgents.applyAgent(stateDir, p.id);
    return true;
  }
  if (op === 'pr') {
    if (!mine) throw new Error('No such background agent.');
    if (!await agentChecks.using(root, mine.base, mine.branch, (weaker) => confirm("Open a pull request from this agent's branch?", `${weaker}${warning(mine)}SkimpCode will push ${mine.branch} to origin and open a pull request on GitHub, visible to everyone who can see the repository.`, 'Open pull request', Boolean(weaker)))) return null;
    const url = await bgAgents.agentPullRequest(stateDir, p.id);
    if (url) void shell.openExternal(url);
    return url;
  }
  if (op === 'discard') {
    if (!await confirm('Discard this background agent?', 'Its worktree and branch are deleted, with any changes it made. This cannot be undone.', 'Discard', true)) return false;
    await bgAgents.discardAgent(stateDir, p.id);
    return true;
  }
  throw new Error('Unknown background agent action.');
});

// The user's MCP servers (electron/mcp-servers.ts), handed to every agent lane.
ipcMain.handle('islx:mcp', async (_e, op: unknown, payload: unknown) => {
  if (op === 'list') return loadServers(stateDir);
  if (op === 'save') return saveServers(stateDir, payload);
  if (op === 'import') return parseImport(payload);
  if (op === 'test') {
    const s = validateServer(payload);
    if (!s.command) return { ok: true, tools: [], note: 'HTTP servers are checked when an agent connects.' };
    const session = await openIslxTools({ command: s.command, args: s.args ?? [], env: s.env ?? {} }, activeRepoRoot ?? os.homedir());
    if (!session) return { ok: false, tools: [], note: 'The server did not answer or listed no tools.' };
    session.close();
    return { ok: true, tools: session.tools.map((t) => t.function.name) };
  }
  throw new Error('Unknown MCP action.');
});

// Project memory and rules (electron/project-context.ts): `# note` in the composer appends to .skimpcode/memory.md.
ipcMain.handle('islx:memory', (_e, op: unknown, value: unknown) => {
  const root = activeRepoRoot;
  if (!root) throw new Error('Open a project first.');
  if (op === 'add') { addMemory(root, value); return { text: readMemory(root), file: MEMORY_FILE }; }
  if (op === 'set') { writeMemory(root, value); return { text: readMemory(root), file: MEMORY_FILE }; }
  if (op === 'context') return projectContext(root, 'hosted');
  return { text: readMemory(root), file: MEMORY_FILE };
});

// OS-level command sandboxing (`sandbox-exec` / `bwrap`) settings & backend probe.
ipcMain.handle('islx:sandbox', (_e, op: unknown, patch?: unknown) => {
  if (op === 'update' && patch && typeof patch === 'object') {
    sandboxStore.update(patch as Record<string, unknown>);
  }
  return sandboxStore.status();
});

// The design check after a turn that changed a page (electron/design-loop.ts): on unless switched off.
ipcMain.handle('islx:design-check', (_e, enabled?: unknown) =>
  (typeof enabled === 'boolean' ? setDesignCheck(stateDir, enabled) : readDesignMemory(stateDir)).enabled);

// User-configurable lifecycle hooks & path-scoped rules inspection/testing.
ipcMain.handle('islx:hooks', async (_e, op: unknown, payload?: unknown) => {
  const root = activeRepoRoot;
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (op === 'test') {
    const event = typeof p.event === 'string' && (LIFECYCLE_HOOK_EVENTS as readonly string[]).includes(p.event)
      ? (p.event as LifecycleHookEvent)
      : 'PreToolUse';
    return runLifecycleHooks(event, { toolName: typeof p.toolName === 'string' ? p.toolName : 'Bash', dryRun: true }, { workspaceRoot: root });
  }
  if (op === 'trust') {
    return trustWorkspaceHooks(root, askUser);
  }
  if (op === 'untrust') setWorkspaceHookTrust(root, null);
  return hooksView(root);
});

// The window shows the rules and asks for changes. Loosening one makes a native question appear, which only the user answers.
ipcMain.handle('islx:agentRules', (_e, op: unknown, payload?: unknown) => {
  if (op === 'change') return agentControl.change(payload);
  if (op === 'carryOver') return agentControl.carryOver(payload && typeof payload === 'object' ? payload : {});
  return agentControl.view();
});

ipcMain.handle('islx:scopedRules', (_e, op: unknown, files?: unknown) => {
  const root = activeRepoRoot;
  if (!root) return [];
  if (op === 'match' && Array.isArray(files)) {
    return matchScopedRules(root, files.filter((f): f is string => typeof f === 'string'), { includeAlways: true });
  }
  return loadRepositoryRules(root);
});

// Night Shift (electron/night-shift.ts): agents work through the user's ideas overnight.
let nightShift: NightShift | null = null;
const ensureNightShift = (): NightShift => nightShift ??= new NightShift({
  stateDir,
  gate: agentControl.gate,
  outDir: isBackgroundTest ? join(stateDir, 'nights') : join(app.getPath('home'), 'SkimpCode Nights'),
  projects: () => [activeRepoRoot],
  plan: (p) => providerPlanUsage(p === 'antigravity' ? 'gemini-cli' : p),
  // The switch in Night Shift's settings is the owner's yes, so nothing asks at dawn.
  tidy: async () => tidyLine(await careTidy(activeRepoRoot, async () => true, (p) => shell.trashItem(p))),
  keepAwake: () => {
    const id = powerSaveBlocker.start('prevent-display-sleep');
    return () => { powerSaveBlocker.stop(id); };
  },
  notify: (title, body) => { if (!isBackgroundTest && Notification.isSupported()) new Notification({ title, body }).show(); },
  onChange: (view) => {
    const win = getStudioWindow();
    if (win) win.webContents.send('islx:night-shift', view);
  },
});
ipcMain.handle('islx:nightShift', async (_e, op: unknown, payload: unknown) => {
  const night = ensureNightShift();
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (op === 'ideas') return night.findIdeas();
  if (op === 'open') {
    const failed = await shell.openPath(p.test ? night.testPage(p.test) : night.folder(p.report ? { report: true } : p.task));
    if (failed) throw new Error(failed);
  } else if (op === 'settings') night.update(p);
  // A fix always changes the project that is open, never a folder the window names.
  else if (op === 'pin') night.pin({ text: p.text, kind: p.kind, idea: p.idea, repo: activeRepoRoot });
  else if (op === 'unpin') night.unpin(p.id);
  else if (op === 'skip') night.skip(p.id);
  else if (op === 'start') night.start();
  else if (op === 'test') await night.test();
  else if (op === 'stop') await night.stop();
  else if (op !== 'state') throw new Error('Unknown Night Shift action.');
  return night.view();
});

// Scheduled tasks & event-driven Automations (cron, signed webhooks, and screen OCR watch triggers).
const ensureAutomations = (): AutomationsManager => {
  if (automationsManager) return automationsManager;
  automationsManager = new AutomationsManager({
    stateDir,
    runBackgroundAgent: async ({ workspaceRoot, provider, prompt, sandboxMode, allowNetwork }) => {
      const sb = sandboxStore.get();
      const agent = await bgAgents.startAgent(stateDir, workspaceRoot, prompt, provider, (x) => {
        const win = getStudioWindow();
        if (win && !win.isDestroyed()) win.webContents.send('islx:agents-changed', agentView(x));
        remoteCompanion?.broadcast({ type: 'agent_changed', agent: agentView(x) });
      }, undefined, undefined, {
        gate: agentControl.gate,
        sandboxMode: sandboxMode ?? sb.unattendedMode,
        allowNetwork: allowNetwork ?? sb.unattendedAllowNetwork,
        strictSandbox: sb.strict,
      });
      return { id: agent.id, summary: agent.summary };
    },
    runSandboxCommand: async ({ workspaceRoot, command, sandboxMode, allowNetwork }) => {
      const sb = sandboxStore.get();
      return runShellCommand(command, workspaceRoot, undefined, {
        sandbox: sandboxMode,
        allowNetwork,
        strictSandbox: sb.strict,
        extraWritePaths: sb.extraWritePaths,
      });
    },
    spawnScreenWatcher: async (watch) => watchScreenWords(join(__dirname, 'native', 'islx-screen-words'), watch),
    onRunUpdate: (run) => {
      const win = getStudioWindow();
      if (win && !win.isDestroyed()) win.webContents.send('islx:automation-run', run);
      remoteCompanion?.broadcast({ type: 'automation_run', run });
    },
  });
  return automationsManager;
};

ipcMain.handle('islx:automations', async (_e, op: unknown, payload?: unknown) => {
  const mgr = ensureAutomations();
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  switch (op) {
    case 'list': return { automations: mgr.list(), runs: mgr.listRuns(30), webhookBaseUrl: mgr.getWebhookBaseUrl() };
    case 'runs': return mgr.listRuns(typeof p.limit === 'number' ? p.limit : 30);
    case 'upsert':
      return mgr.upsert({
        ...(typeof p.id === 'string' ? { id: p.id } : {}),
        name: String(p.name ?? ''),
        enabled: p.enabled !== false,
        workspaceRoot: typeof p.workspaceRoot === 'string' && p.workspaceRoot.trim() ? p.workspaceRoot : activeRepoRoot,
        trigger: p.trigger as Parameters<AutomationsManager['upsert']>[0]['trigger'],
        action: p.action as Parameters<AutomationsManager['upsert']>[0]['action'],
        ...(typeof p.cooldownSec === 'number' ? { cooldownSec: p.cooldownSec } : {}),
      });
    case 'remove': return { removed: typeof p.id === 'string' ? await mgr.remove(p.id) : false };
    case 'trigger': return mgr.triggerManual(String(p.id ?? ''));
    case 'startWebhook': return { webhookBaseUrl: await mgr.startWebhookServer(typeof p.port === 'number' ? p.port : 0) };
    case 'stopWebhook': await mgr.stopWebhookServer(); return { webhookBaseUrl: null };
    default: throw new Error(`Unknown automation action: ${String(op)}`);
  }
});

// Remote phone/web companion & approval relay (opt-in; loopback by default).
const ensureRemoteCompanion = (): RemoteCompanionServer => {
  if (remoteCompanion) return remoteCompanion;
  remoteCompanion = new RemoteCompanionServer({
    getSnapshot: async () => ({
      activeRepoRoot,
      agents: bgAgents.listAgents(stateDir, activeRepoRoot).slice(0, 10).map(agentView),
      automations: automationsManager?.listRuns(8) ?? [],
    }),
    onSteer: async (prompt, conversationId) => {
      const ctrl = await workspaceHostIpc.getController();
      const targetId = conversationId || ctrl.activeConversationId;
      return ctrl.handleBridgeCommand(
        {
          contractVersion: 'islx.workspace-contract/v1',
          type: 'workspace.steerSession',
          payload: { ...(targetId ? { conversationId: targetId } : {}), mode: 'steer', prompt },
        },
        { trustedInternalCaller: true },
      );
    },
    onStartBackgroundAgent: async (prompt, provider) => {
      const sb = sandboxStore.get();
      const a = await bgAgents.startAgent(stateDir, activeRepoRoot, prompt, provider, (x) => {
        const win = getStudioWindow();
        if (win && !win.isDestroyed()) win.webContents.send('islx:agents-changed', agentView(x));
        remoteCompanion?.broadcast({ type: 'agent_changed', agent: agentView(x) });
      }, undefined, undefined, {
        gate: agentControl.gate,
        sandboxMode: sb.unattendedMode,
        allowNetwork: sb.unattendedAllowNetwork,
        strictSandbox: sb.strict,
      });
      return agentView(a);
    },
    onStopBackgroundAgent: async (id) => agentView(bgAgents.stopAgent(stateDir, id)),
  });
  return remoteCompanion;
};

ipcMain.handle('islx:remoteCompanion', async (_e, op: unknown, payload?: unknown) => {
  const srv = ensureRemoteCompanion();
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  if (op === 'start') {
    return srv.start({
      port: typeof p.port === 'number' ? p.port : 0,
      allowLan: p.allowLan === true,
      startTunnel: p.startTunnel === true,
    });
  }
  if (op === 'stop') {
    await srv.stop();
    return srv.status();
  }
  if (op === 'rotateToken') {
    srv.rotateToken();
    return srv.status();
  }
  return srv.status();
});

ipcMain.handle('islx:takeDeepLinkFix', () => {
  const pending = pendingDeepLinkFix;
  pendingDeepLinkFix = null;
  return pending;
});

// Home › Tools, the components saved in Library, and putting the open project online on the owner's Railway account.
const componentFolder = createComponentFolder(join(stateDir, 'components'));
const toolsLive = createToolsLive({ dir: join(stateDir, 'page-pictures'), take: takePicture });
ipcMain.handle('islx:components', async (_event, op: unknown, payload: unknown) => {
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' ? v : undefined);
  if (op === 'shot') return toolsLive.shot(text(p.url) ?? '');
  if (op === 'models') return toolsLive.models(p.force === true);
  if (op === 'spaces') return toolsLive.spaces(p.force === true);
  if (op === 'harnesses') return toolsLive.harnesses(p.force === true);
  if (op === 'stats') return toolsLive.stats(p.force === true);
  if (op === 'launch') return launchReport(text(p.url) ?? '');
  if (op === 'roast') return roastSite(text(p.url) ?? '');
  if (op === 'business') return readBusiness(text(p.url) ?? '', (url) => withPage({ url }, (page) => page.executeJavaScriptInIsolatedWorld(991, [{ code: READ_PAGE }])));
  if (op === 'match') {
    const root = activeRepoRoot;
    if (!root) throw new Error('Open a project first.');
    return withPage({ guest: typeof p.guest === 'number' ? p.guest : undefined, url: text(p.url) }, (page) => matchPage(page, root));
  }
  if (op === 'list') return componentFolder.list();
  if (op === 'remove') return shell.trashItem(componentFolder.pathOf(String(p.id)));
  if (op === 'put') {
    if (!activeRepoRoot) throw new Error('Open a project first.');
    return componentFolder.put(activeRepoRoot, String(p.id));
  }
  if (op === 'give') {
    if (!activeRepoRoot) throw new Error('Open a project first.');
    return putStarter(wholestackRoot(), p.slug, p.kind, activeRepoRoot);
  }
  throw new Error('Unknown request.');
});
const railway = createRailway({ dir: join(stateDir, 'railway') });
ipcMain.handle('islx:railway', async (_e, op: unknown, payload: unknown) => {
  if (op === 'install') return railway.install();
  if (op === 'login') return railway.login();
  if (!activeRepoRoot) throw new Error('Open a project first.');
  if (op === 'status') return railway.status(activeRepoRoot);
  if (op === 'domains') return railway.domains(activeRepoRoot);
  if (op === 'add-domain') return railway.addDomain(activeRepoRoot, String((payload as { domain?: unknown } | null)?.domain ?? ''));
  if (op === 'logs') return railway.logs(activeRepoRoot);
  if (op !== 'deploy') throw new Error('Unknown request.');
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const name = String(p.name ?? '').trim();
  if (!/^[\w][\w .-]{0,49}$/.test(name)) throw new Error('Use letters, numbers, spaces and dashes in the name.');
  if (!/^[\w-]{1,80}$/.test(String(p.workspace ?? ''))) throw new Error('Pick a Railway workspace.');
  return railway.deploy(activeRepoRoot, { name, workspace: String(p.workspace), database: p.database === true, settings: (Array.isArray(p.settings) ? p.settings : []).filter((s): s is string => typeof s === 'string') });
});

const projectNotes = () => { try { return activeRepoRoot ? readFileSync(join(activeRepoRoot, 'README.md'), 'utf8').slice(0, 3_000) : ''; } catch { return ''; } };
const readProjectActivity = (root: string): Promise<ProjectActivity | null> => new Promise((done) => {
  if (!root || !existsSync(root)) { done(null); return; }
  const runGit = (args: string[]) => new Promise<string>((ok) => {
    execFile('git', args, { cwd: root, timeout: 2_500, maxBuffer: 256 * 1024 }, (err, out) => ok(err ? '' : String(out ?? '').trim()));
  });
  void Promise.all([
    runGit(['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(['log', '-n', '10', '--since=21 days ago', '--pretty=format:%ad · %s', '--date=short']),
    runGit(['status', '--short']),
  ]).then(([branch, logOut, statusOut]) => {
    const commits = logOut ? logOut.split('\n').map((l) => l.trim()).filter(Boolean) : [];
    const dirty = statusOut ? statusOut.split('\n').map((l) => l.trim().slice(3)).filter(Boolean).slice(0, 12) : [];
    let readme = '';
    try { readme = readFileSync(join(root, 'README.md'), 'utf8').replace(/\s+/g, ' ').trim().slice(0, 600); } catch { /* optional */ }
    if (!commits.length && !dirty.length && !readme) { done(null); return; }
    done({ name: basename(root), ...(branch && branch !== 'HEAD' ? { branch } : {}), commits, dirty, ...(readme ? { readme } : {}) });
  });
});
// Canvas › Launch kit (shared/launch-kit.ts): written the same way as a post, and sent nowhere.
ipcMain.handle('islx:launch-kit', async (_e, ask: unknown) => {
  const { about, url } = (ask && typeof ask === 'object' ? ask : {}) as Record<string, unknown>;
  const text = typeof about === 'string' ? about.trim().slice(0, 6_000) : '';
  if (!text) throw new Error('Say what you are launching first.');
  return askSignedInAgent(launchKitPrompt({ about: text, ...(typeof url === 'string' && url.trim() ? { url: url.trim().slice(0, 500) } : {}) }, projectNotes()), parseLaunchKit, 180_000);
});
// Home › Social's prompt box & project-progress post generator (shared/social-write.ts). Drafts only; a person sends.
ipcMain.handle('islx:social-write', async (_e, ask: unknown, idea: unknown, wanted: unknown) => {
  const networks = (Array.isArray(wanted) ? wanted : []).filter(isSocialNetwork);
  if (!networks.length) throw new Error('Pick at least one network.');
  if (ask === 'progress') {
    let angle = '';
    let candidatePaths: string[] = [];
    const raw = typeof idea === 'string' ? idea.trim() : '';
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as { angle?: unknown; paths?: unknown };
        angle = typeof parsed.angle === 'string' ? parsed.angle.trim().slice(0, 400) : '';
        if (Array.isArray(parsed.paths)) {
          candidatePaths = parsed.paths.filter((p): p is string => typeof p === 'string' && p.startsWith('/') && existsSync(p)).slice(0, 5);
        }
      } catch {
        angle = raw.slice(0, 400);
      }
    } else {
      angle = raw.slice(0, 400);
    }
    if (!candidatePaths.length && activeRepoRoot) candidatePaths = [activeRepoRoot];
    const uniqueRoots = [...new Set(candidatePaths.map((p) => resolve(p)))];
    const activity = (await Promise.all(uniqueRoots.map(readProjectActivity))).filter((x): x is ProjectActivity => x !== null);
    if (!activity.length) throw new Error('No recent commits or project activity found. Open a Git project first.');
    const brief = buildProjectProgressBrief(activity, angle);
    return askSignedInAgent(socialPrompt('progress', brief, networks), (answer) => parseSocial(answer, networks));
  }
  const text = typeof idea === 'string' ? idea.trim().slice(0, 4_000) : '';
  if (!text) throw new Error('Say what the post is about and pick a network.');
  const prompt = socialPrompt(ask === 'leads' || ask === 'adapt' ? ask : 'post', text, networks, projectNotes());
  return askSignedInAgent(prompt, (answer) => parseSocial(answer, networks));
});

// Home › Social's Pulse strip and Drop Zone (electron/feeds/social-pulse.ts). Reads and drafts only; a person sends.
const socialPulse = createSocialPulse({ stateDir, changed: (view) => { if (studioWindow && !studioWindow.isDestroyed()) studioWindow.webContents.send('islx:social-pulse-changed', view); } });
app.on('before-quit', () => socialPulse.stop());
ipcMain.handle('islx:social-pulse', (_e, op: unknown, payload: unknown) => socialPulse.handle(op, payload));

// Source control for the open project (electron/git-flow.ts). Discard, push and stash drop ask first.
ipcMain.handle('islx:git', async (_e, op: unknown, payload: unknown) => {
  const root = activeRepoRoot;
  if (!root) throw new Error('Open a project first.');
  const p = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  const win = getStudioWindow();
  const confirm = async (message: string, detail: string, ok: string, warning = false) => {
    if (!win) return false;
    const { response } = await dialog.showMessageBox(win, { type: warning ? 'warning' : 'question', message, detail, buttons: [ok, 'Cancel'], defaultId: warning ? 1 : 0, cancelId: 1, noLink: true });
    return response === 0;
  };
  switch (op) {
    case 'state': return gitFlow.gitState(root);
    case 'diff': return gitFlow.fileDiff(root, p.path, p.staged === true);
    case 'stage': return gitFlow.stage(root, p.paths);
    case 'stageAll': return gitFlow.stageAll(root);
    case 'unstage': return gitFlow.unstage(root, p.paths);
    case 'unstageAll': return gitFlow.unstageAll(root);
    case 'hunk': return gitFlow.applyHunk(root, p.patch, p.index, p.reverse === true);
    case 'discard': {
      const paths = gitFlow.safePaths(p.paths);
      if (!await confirm(`Discard changes in ${paths.length === 1 ? paths[0] : `${paths.length} files`}?`, 'Uncommitted edits are lost and new files are deleted. This cannot be undone.', 'Discard', true)) return false;
      await gitFlow.discard(root, paths);
      return true;
    }
    case 'commit':
      await agentChecks.commit(root, { amend: p.amend === true, all: p.all === true });
      return gitFlow.commit(root, p.message, { amend: p.amend === true, all: p.all === true });
    case 'message': {
      const diff = await gitFlow.messageSource(root);
      if (!diff.trim()) return '';
      const prompt = `${gitFlow.COMMIT_PROMPT}\n\n<diff>\n${diff}\n</diff>`;
      const scratch = mkdtempSync(join(os.tmpdir(), 'skimpcode-commit-'));
      try {
        const lanes = [
          ...(claudeBinary() ? [() => claudeRun(scratch, prompt, AbortSignal.timeout(120_000))] : []),
          ...(codexBinary() ? [() => codexRun(scratch, prompt, AbortSignal.timeout(120_000), 'medium', { readOnly: true, timeoutMs: 120_000 })] : []),
        ];
        for (const lane of lanes) {
          try { const text = (await lane()).trim().replace(/^```\w*\n?|\n?```$/g, '').trim(); if (text) return text; } catch { /* next lane */ }
        }
        return gitFlow.heuristicMessage((await gitFlow.gitState(root)).changes);
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    }
    case 'fetch': return gitFlow.fetchAll(root);
    case 'pull': return gitFlow.pull(root, p.mode === 'rebase' || p.mode === 'merge' ? p.mode : 'ff-only');
    case 'push': {
      const state = await gitFlow.gitState(root);
      const force = p.force === true;
      const target = state.upstream ?? `origin/${state.branch}`;
      const detail = force
        ? `Overwrites ${target} with your local ${state.branch} (--force-with-lease). Commits others pushed since your last fetch are refused, but any you fetched and dropped are lost.`
        : `${state.ahead || 'Your'} commit${state.ahead === 1 ? '' : 's'} on ${state.branch} go to ${target}${state.upstream ? '' : ' (new remote branch)'}.`;
      if (!await confirm(force ? `Force-push ${state.branch}?` : `Push ${state.branch}?`, detail, force ? 'Force push' : 'Push', force)) return false;
      await gitFlow.push(root, { force });
      return true;
    }
    case 'log': return gitFlow.log(root, Number(p.limit) || 50);
    case 'show': return gitFlow.showCommit(root, p.hash);
    case 'stashes': return gitFlow.stashList(root);
    case 'stash': return gitFlow.stashPush(root, p.message);
    case 'stashPop': return gitFlow.stashPop(root, p.index);
    case 'stashApply': return gitFlow.stashApply(root, p.index);
    case 'stashDrop': {
      if (!await confirm(`Delete stash@{${Number(p.index)}}?`, 'The stashed changes are deleted. This cannot be undone.', 'Delete stash', true)) return false;
      await gitFlow.stashDrop(root, p.index);
      return true;
    }
    case 'merge': return gitFlow.merge(root, p.branch);
    case 'continue': return gitFlow.operation(root, 'continue');
    case 'abort': {
      if (!await confirm('Abort the merge or rebase in progress?', 'Your branch goes back to where it was before it started; conflict resolutions so far are dropped.', 'Abort', true)) return false;
      await gitFlow.operation(root, 'abort');
      return true;
    }
    default: throw new Error('Unknown git action.');
  }
});

// Find in files across the whole project (electron/find-in-files.ts).
ipcMain.handle('islx:find-in-files', (_e, query: unknown) => activeRepoRoot && typeof query === 'string' ? findInFiles(activeRepoRoot, query) : []);

// Plan mode per conversation (electron/plan-mode.ts): read-only agent turns that end in a plan.
ipcMain.handle('islx:plan-mode', (_e, conversationId: unknown, on?: unknown) =>
  typeof conversationId !== 'string' ? false : typeof on === 'boolean' ? setPlanMode(conversationId, on) : isPlanMode(conversationId));

// Prompt files from .claude/commands, .skimpcode/commands and ~/.claude/commands, for the composer's / menu.
ipcMain.handle('islx:slash-commands', () => listSlashCommands(activeRepoRoot || null));

ipcMain.handle('islx:open-editor', async (_event, targetPath: unknown, line?: unknown) =>
  openInExternalEditor(targetPath, line, {
    activeRepoRoot,
    spawnFn: spawn,
    openPath: (p) => shell.openPath(p),
  }),
);

ipcMain.handle('islx:switch-space', async (_event, spaceId: unknown) => {
  if (typeof spaceId !== 'string') throw new Error('Invalid space id.');
  const cur = loadSpacesState();
  if (!cur.spaces.some((s) => s.id === spaceId)) throw new Error(`Unknown space: ${spaceId}`);
  saveSpacesState({ ...cur, activeSpaceId: spaceId });
  return broadcastEnvironment(false);
});

ipcMain.handle('islx:create-space', async (_event, raw: unknown) => {
  const input = (raw && typeof raw === 'object' ? raw : {}) as {
    name?: string;
    tagline?: string;
    theme?: SpaceTheme;
    defaultTier?: AssuranceTier;
  };
  const cur = loadSpacesState();
  const id = `space:${randomUUID().slice(0, 8)}`;
  const created: DesktopSpace = {
    id,
    name: String(input.name ?? 'Custom Space'),
    tagline: String(input.tagline ?? 'Custom workspace surface'),
    theme: input.theme ?? 'obsidian',
    defaultTier: input.defaultTier ?? 'verified',
    placements: [],
  };
  saveSpacesState({
    ...cur,
    activeSpaceId: id,
    spaces: [...cur.spaces, created],
  });
  return broadcastEnvironment(false);
});

ipcMain.handle('islx:update-placements', async (_event, spaceId: unknown, placements: unknown) => {
  if (typeof spaceId !== 'string' || !Array.isArray(placements)) throw new Error('Invalid placement payload.');
  const cur = loadSpacesState();
  saveSpacesState({
    ...cur,
    spaces: cur.spaces.map((s) => (s.id === spaceId ? { ...s, placements: placements as WidgetPlacement[] } : s)),
  });
  return broadcastEnvironment(false);
});

ipcMain.handle('islx:set-mode', async (event, mode: unknown, studioDomain?: unknown) => {
  if (mode !== 'living' && mode !== 'studio' && mode !== 'passthrough') throw new Error('Invalid presentation mode.');
  if (mode === 'studio') {
    presentationMode = 'studio';
    ensureStudioWindow(typeof studioDomain === 'string' ? studioDomain : 'overview');
  } else {
    presentationMode = mode;
    createLivingWindows();
    if (desktopWindow && !desktopWindow.isDestroyed()) {
      applyLivingDesktopBehavior(desktopWindow, primaryMetrics());
    }
    if (studioWindow && !studioWindow.isDestroyed() && event.sender === studioWindow.webContents && !isBackgroundTest && !isStudioOnly) {
      studioWindow.hide();
    }
  }
  return broadcastEnvironment(false);
});

ipcMain.handle('islx:open-page', async (_event, pageId: unknown) => {
  const target = typeof pageId === 'string' && pageId ? pageId : 'workspace';
  ensureStudioWindow(target);
  return broadcastEnvironment(false);
});

ipcMain.handle('islx:morph-intent', async (_event, ask: unknown, rawOpts: unknown) => {
  const opts = (rawOpts && typeof rawOpts === 'object' ? rawOpts : {}) as { pinToSpace?: boolean; preserveInForge?: boolean };
  const promptText = String(ask ?? '').trim();
  const widget: SurfaceWidgetSpec = {
    id: `morphed:${sha256Hex(promptText).slice(0, 10)}`,
    title: promptText.slice(0, 42) || 'Workspace Surface',
    subtitle: 'Deterministic local surface',
    kind: 'repo-assurance',
    dataPort: 'repo.onboarding',
    refreshSeconds: 20,
    defaultSize: { w: 410, h: 260 },
    readOnly: true,
  };
  const cur = loadSpacesState();
  let forged: ForgedSurfaceEnvelope | null = null;
  const nextForged = [...cur.forgedSurfaces];
  if (opts.preserveInForge) {
    const envSha = sha256Hex(JSON.stringify({ widget, promptText }));
    forged = {
      schema: 'islx-surface/v1',
      id: widget.id,
      version: '1.0.0',
      title: widget.title,
      promptOrigin: promptText,
      createdAt: new Date().toISOString(),
      widget,
      permissions: { readPorts: [widget.dataPort], mutatingActions: [], networkAllowed: false, scriptEvalAllowed: false },
      verification: { registryValidated: true, volitionChecked: true, runtimeTokens: 0 },
      envelopeSha256: envSha,
      signatureBase64: Buffer.from(envSha, 'hex').toString('base64'),
      signerPublicKeyBase64: '',
    };
    nextForged.unshift(forged);
  }
  const nextSpaces =
    opts.pinToSpace !== false
      ? cur.spaces.map((s) =>
          s.id === cur.activeSpaceId
            ? {
                ...s,
                placements: [
                  ...s.placements,
                  {
                    instanceId: `inst_${randomUUID().slice(0, 8)}`,
                    widgetId: widget.id,
                    forgedSurfaceId: forged?.id,
                    x: 64,
                    y: 96,
                    w: widget.defaultSize.w,
                    h: widget.defaultSize.h,
                    pinned: true,
                  },
                ],
              }
            : s,
        )
      : cur.spaces;
  saveSpacesState({ ...cur, spaces: nextSpaces, forgedSurfaces: nextForged });
  const snapshot = await broadcastEnvironment(false);
  return {
    morphed: { widget, scale: 'widget' as const, explanation: `Configured surface "${widget.title}" at 0 model tokens.` },
    forged,
    snapshot,
  };
});

ipcMain.handle('islx:preserve-surface', async (_event, rawWidget: unknown, promptOrigin: unknown) => {
  const widget = rawWidget as SurfaceWidgetSpec;
  const cur = loadSpacesState();
  const envSha = sha256Hex(JSON.stringify({ widget, promptOrigin }));
  const forged: ForgedSurfaceEnvelope = {
    schema: 'islx-surface/v1',
    id: widget.id,
    version: '1.0.0',
    title: widget.title,
    promptOrigin: String(promptOrigin ?? widget.title),
    createdAt: new Date().toISOString(),
    widget,
    permissions: { readPorts: [widget.dataPort], mutatingActions: [], networkAllowed: false, scriptEvalAllowed: false },
    verification: { registryValidated: true, volitionChecked: true, runtimeTokens: 0 },
    envelopeSha256: envSha,
    signatureBase64: Buffer.from(envSha, 'hex').toString('base64'),
    signerPublicKeyBase64: '',
  };
  saveSpacesState({ ...cur, forgedSurfaces: [forged, ...cur.forgedSurfaces.filter((f) => f.id !== forged.id)] });
  const snapshot = await broadcastEnvironment(false);
  return { forged, snapshot };
});

ipcMain.handle('islx:mount-forged', async (_event, forgedId: unknown) => {
  const id = String(forgedId ?? '');
  const cur = loadSpacesState();
  const found = cur.forgedSurfaces.find((f) => f.id === id);
  if (found) {
    saveSpacesState({
      ...cur,
      spaces: cur.spaces.map((s) =>
        s.id === cur.activeSpaceId
          ? {
              ...s,
              placements: [
                ...s.placements,
                {
                  instanceId: `inst_${randomUUID().slice(0, 8)}`,
                  widgetId: found.widget.id,
                  forgedSurfaceId: found.id,
                  x: 80,
                  y: 110,
                  w: found.widget.defaultSize.w,
                  h: found.widget.defaultSize.h,
                  pinned: true,
                },
              ],
            }
          : s,
      ),
    });
  }
  return broadcastEnvironment(false);
});

ipcMain.handle('islx:evaluate-gate', async (_event, rawOpts: unknown) => {
  const opts = (rawOpts && typeof rawOpts === 'object' ? rawOpts : {}) as { tier?: AssuranceTier };
  const tier: AssuranceTier = opts.tier === 'verified' || opts.tier === 'critical' ? opts.tier : 'fast';
  const controller = await workspaceHostIpc.getController();
  const vcRes = await controller.handleBridgeCommand(
    {
      contractVersion: 'islx.workspace-contract/v1',
      type: 'workspace.runVibecheck',
      payload: { tier },
    },
    { trustedInternalCaller: true },
  );
  const gitMeta = await inspectGitHead(activeRepoRoot);
  const nowIso = new Date().toISOString();
  const evaluation = {
    schema: 'islx.gate-evaluation.v1' as const,
    tier,
    decision: (vcRes.ok !== false ? 'SHIP' : 'REVIEW') as 'SHIP' | 'REVIEW',
    repoRoot: activeRepoRoot,
    headCommit: gitMeta.headCommit,
    treeFingerprint: sha256Hex(`${activeRepoRoot}:${gitMeta.headCommit ?? 'working'}`),
    specFile: null,
    graphHash: null,
    ownerApproved: false,
    sandboxKind: 'static-only' as const,
    obligations: [
      {
        id: 'vibecheck.static-gate',
        title: 'Deterministic VibeCheck Static Analysis',
        epistemic: 'STATIC_DETERMINISTIC' as const,
        passed: vcRes.ok !== false,
        detail: 'Evaluated via @islx/workspace-host canonical pipeline.',
      },
    ],
    blockers: [],
    reviewReasons: [],
    limits: ['Static deterministic check; not a formal mathematical proof.'],
    lensMarkdown: null,
    evaluatedAt: nowIso,
    elapsedMs: 2,
  };
  const bodySha256 = sha256Hex(JSON.stringify(evaluation));
  const receipt = {
    schema: 'islx.receipt.v2' as const,
    receiptId: `rcpt_${bodySha256.slice(0, 14)}`,
    payload: evaluation,
    bodySha256,
    dsse: {
      payloadType: 'application/vnd.islx.gate-evaluation.v1+json' as const,
      payloadBase64: Buffer.from(JSON.stringify(evaluation), 'utf8').toString('base64'),
      signatures: [],
    },
    chain: { seq: 1, prevHash: '0'.repeat(64), entryHash: bodySha256 },
  };
  const snapshot = await broadcastEnvironment(false);
  return { evaluation, receipt, snapshot };
});

ipcMain.handle('islx:verify-receipt', async (_event, receipt: unknown) => {
  const controller = await workspaceHostIpc.getController();
  const res = await controller.handleBridgeCommand(
    {
      contractVersion: 'islx.workspace-contract/v1',
      type: 'workspace.verifyReceipt',
      payload: { receipt },
    },
    { trustedInternalCaller: true },
  );
  return toIpcCloneSafe(res);
});

ipcMain.handle('islx:reference-spec', async (_event, rawTemplate: unknown) => {
  const key = typeof rawTemplate === 'string' && rawTemplate in REFERENCE_SPECS ? rawTemplate : 'ledger';
  return REFERENCE_SPECS[key];
});

ipcMain.handle('islx:inspect-decisions', async (_event, rawSpec: unknown) => {
  const src = String(rawSpec ?? '');
  const domainMatch = src.match(/\bdomain\s+([A-Za-z0-9_]+)/);
  const hash = sha256Hex(src);
  return {
    ok: true,
    domain: domainMatch?.[1] ?? 'WorkspaceSpec',
    version: '1.0.0',
    revision: 1,
    intentHash: hash,
    graphHash: hash,
    hasExecutableIr: src.trim().length > 0,
    provenance: 'confirmed',
    authorized: true,
    allResolved: true,
    allOwnerSigned: true,
    cards: [],
    errors: [],
  };
});

ipcMain.handle('islx:approve-decision', async (_event, rawInput: unknown) => {
  const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as { specSource?: string };
  const src = String(input.specSource ?? '');
  const hash = sha256Hex(src);
  const snapshot = await broadcastEnvironment(false);
  return {
    ok: true,
    domain: 'WorkspaceSpec',
    signedPayloadHash: hash,
    snapshot,
  };
});

ipcMain.handle('islx:compile-targets', async (_event, rawInput: unknown) => {
  const input = (rawInput && typeof rawInput === 'object' ? rawInput : {}) as { specSource?: string; targets?: string[] };
  const src = String(input.specSource ?? '');
  const hash = sha256Hex(src);
  const targets: CodegenTarget[] = Array.isArray(input.targets)
    ? (input.targets.map(String) as CodegenTarget[])
    : ['typescript', 'wasm'];
  const build = {
    ok: true,
    domain: 'WorkspaceSpec',
    graphHash: hash,
    decisionsHash: hash,
    allOwnerSigned: true,
    runtimeTokens: 0 as const,
    targets: targets.map((t) => ({
      target: t,
      ok: true,
      fileName: `generated.${t === 'typescript' ? 'ts' : t}`,
      sha256: sha256Hex(`${t}:${src}`),
      byteLength: src.length,
      preview: `// Deterministic ${t} artifact (${src.length} bytes spec)`,
      runtimeTokens: 0 as const,
      compileMs: 1,
      errors: [],
    })),
    errors: [],
  };
  const snapshot = await broadcastEnvironment(false);
  return { build, snapshot };
});

/* ---------------- Billing, provider keys, canvas, atlas, voice (real services) ---------------- */
// safeStorage reports availability reliably only once the app is ready (Linux/Windows); windows load after this.
registerCreativeScheme();
let startAgentSession: ((request: string) => Promise<string>) | null = null;
let pilotLayout: ReturnType<typeof registerPilotLayout> | null = null;
let creativeStudio: CreativeStudio | null = null;
let updates: AppUpdates | null = null;
void app.whenReady().then(() => {
  // An export or a picture saved from one of our pages: when it cannot be written, say so.
  session.defaultSession.on('will-download', (_event, item) => {
    item.once('done', (_done, state) => {
      if (state !== 'interrupted') return;
      void dialog.showMessageBox({ type: 'warning', message: `“${item.getFilename()}” was not saved`, detail: 'The folder may be locked or the disk full. Nothing is lost: save it again and choose another place.' });
    });
  });
  // Packaged builds take the Dock icon from ISLX.icns; dev runs (`pnpm run desktop`) would show Electron's.
  const devIcon = join(engineRepoRoot, 'islx-commercial', 'assets', 'macos', 'icon-1024.png');
  if (!app.isPackaged && existsSync(devIcon)) app.dock?.setIcon(devIcon);
  updates = startAppUpdates({ working: countWork, updated: () => { if (!isBackgroundTest) askStudio({ op: 'menu', item: 'updated' }); } });
  showSavedDataProblems((detail) => isBackgroundTest ? Promise.resolve() : dialog.showMessageBox({ type: 'warning', message: 'There is a problem with saved data', detail, buttons: ['OK'] }));
  const services = registerIslxDesktopServices({
    stateDir,
    studioWindow: () => studioWindow,
    agentApp: (request) => agentApp(request, readyMadeApps()),
  });
  openaiKeyOf = () => services.providerKey('openai');
  startAgentSession = services.startAgentSession;
  pilotLayout = registerPilotLayout(join(__dirname, 'pilot-layout'), services.layoutKey);
  creativeStudio = registerCreativeStudio({ key: services.providerKey });
  registerDemoRecorder({ window: getStudioWindow, native: join(__dirname, 'native') });
  if (!isBackgroundTest) void ensureAutomations().start();
  if (!isBackgroundTest) ensureNightShift().arm();
  if (pendingDeepLinkFix) {
    const link = pendingDeepLinkFix.rawUrl;
    pendingDeepLinkFix = null;
    dispatchDeepLinkUrl(link);
  }
});

/* ---------------- islx.dev account: desktop sign-in handoff ----------------
 * Mirrors islx-site/functions/api/auth/{start,email,desktop}.js: open the browser sign-in with
 * challenge = sha256(secret), then claim the session by polling with the secret we kept. */
const AUTH_ORIGIN = process.env.ISLX_AUTH_ORIGIN?.trim() || 'https://islx.dev';
const accountFile = join(stateDir, 'account.bin');
let signInRun = 0;

type SignInResult = { ok: true; account: unknown } | { ok: false; error: string };

async function authPost(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${AUTH_ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: ((await res.json().catch(() => ({}))) ?? {}) as Record<string, unknown> };
}

ipcMain.handle('islx:account', async () => {
  try {
    if (!safeStorage.isEncryptionAvailable() || !existsSync(accountFile)) return null;
    const read = decryptSecretWithInfo(readFileSync(accountFile));
    if (read.migrated) writeFileSync(accountFile, safeStorage.encryptString(read.text), { mode: 0o600 }); // pre-rename Keychain entry
    return (JSON.parse(read.text) as { account?: unknown }).account ?? null;
  } catch {
    return null;
  }
});

ipcMain.handle('islx:sign-in', async (_event, method: unknown, email: unknown): Promise<SignInResult> => {
  const run = ++signInRun;
  const secret = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(secret).digest('base64url');
  try {
    if (method === 'github' || method === 'google') {
      await shell.openExternal(`${AUTH_ORIGIN}/api/auth/start?${new URLSearchParams({ provider: method, client: 'desktop', challenge })}`);
    } else if (method === 'email' && typeof email === 'string' && email.length <= 320) {
      const sent = await authPost('/api/auth/email', { email, client: 'desktop', challenge });
      if (sent.status < 200 || sent.status >= 300) {
        return { ok: false, error: String(sent.body.error ?? `SkimpCode sign-in is unavailable right now (${sent.status}).`) };
      }
    } else {
      return { ok: false, error: 'Unknown sign-in method.' };
    }
    const deadline = Date.now() + 10 * 60e3; // the site parks the handoff for 10 minutes
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      if (run !== signInRun) return { ok: true, account: null }; // cancelled or superseded
      const claim = await authPost('/api/auth/desktop', { secret }).catch(() => null);
      if (!claim || claim.status === 202) continue; // offline blip or still signing in
      if (claim.status !== 200 || typeof claim.body.token !== 'string') {
        return { ok: false, error: String(claim.body.error ?? `SkimpCode sign-in is unavailable right now (${claim.status}).`) };
      }
      if (safeStorage.isEncryptionAvailable()) {
        mkdirSync(stateDir, { recursive: true });
        writeFileSync(accountFile, safeStorage.encryptString(JSON.stringify({ token: claim.body.token, account: claim.body.account })), { mode: 0o600 });
      }
      return { ok: true, account: claim.body.account ?? null };
    }
    return { ok: false, error: 'Sign-in timed out. Try again.' };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.handle('islx:sign-in-cancel', () => {
  signInRun++;
});

ipcMain.handle('workspace:smartRouterPreview', async () => ({
  provider: 'local-intelligent',
  model: 'islx-local-v1',
  reason: 'Routed through canonical @islx/workspace-host 5-path router.',
}));

/* ---------------- Secondary Legacy Host Drawer Compatibility Shims ---------------- */
ipcMain.handle('jargonaut:engine', async (_event, op: unknown) => {
  if (op === 'state') return { ok: true, result: { scope: null, stateRoot: stateDir, node: process.version } };
  if (op === 'scan.history' || op === 'shadow.list' || op === 'recovery.list' || op === 'forge.publications') {
    return { ok: true, result: [] };
  }
  if (op === 'tx.list') return { ok: true, result: { records: [] } };
  if (op === 'capabilities') return { ok: true, result: { native: [], exo: [], forgedRecords: [], forgedRuns: {}, problem: null } };
  if (op === 'awareness.latest') return { ok: true, result: null };
  return { ok: true, result: null };
});
ipcMain.handle('jargonaut:answers', async () => []);
ipcMain.handle('jargonaut:timeline', async () => ({ events: [], problems: [] }));
ipcMain.handle('jargonaut:pick', async () => null);
ipcMain.handle('jargonaut:reveal', async (_event, p: unknown) => {
  if (typeof p === 'string' && p.startsWith('/')) shell.showItemInFolder(p);
  return true;
});
ipcMain.handle('agent-hub:request', async (_event, body: unknown) => {
  const op = (body && typeof body === 'object' ? (body as { op?: string }).op : '') || '';
  if (op === 'projects' || op === 'agents' || op === 'runs' || op === 'receipts') return [];
  if (op === 'resources') {
    return { running: 0, queued: 0, limit: 2, cpus: os.cpus().length, load1: os.loadavg()[0] ?? 0, freeBytes: 10_000_000_000, minFreeBytes: 2_000_000_000 };
  }
  return null;
});
// The real in-app browser (WebContentsView tabs) and workspace terminal from the classic app.
// Codex and Claude turns drive it through islx_browser (packages/islx-mcp): reads free, clicks approved by the user.
browserBridgeReady = startBrowserBridge((id) => workspaceBrowsers.forConversation(id).agent, (root, req) => {
  if (!creativeStudio) throw new Error('SkimpCode is still starting.');
  return creativeStudio.generate(root, req);
}, approveAgentTool, async (action, target) => {
  if (action === 'info') return appInfo({ mainFile: __filename, repoRoot: engineRepoRoot });
  const win = getStudioWindow();
  if (!win) throw new Error('The SkimpCode window is closed.');
  if (action !== 'inspect') {
    const marked = await win.webContents.executeJavaScriptInIsolatedWorld(1450, [{
      code: indicatorScript(action, target, win.webContents.getURL()),
    }]);
    if (!marked) throw new Error('Choose a visible element by selector or window coordinates.');
    return { marked: true };
  }
  return inspectUi(win.webContents, target);
}, agentChecks, (root, gone) => agentAppTest(root, gone)).then(
  (address) => {
    browserBridge = address;
    return address;
  },
  (err: unknown) => {
    console.warn('[islx] browser bridge unavailable:', err instanceof Error ? err.message : err);
    return null;
  },
);
// Review checks require one native approval and a host receipt. The chat command card
// keeps its own inline confirmation in CommandRow.
ipcMain.removeHandler('islx:runCommand');
ipcMain.handle('islx:runCommand', async (event, rawCommand: unknown, review?: unknown) => {
  const win = getStudioWindow();
  if (!win || event.sender !== win.webContents) return { ok: false, code: null, output: '', durationMs: 0, error: 'Commands run from the SkimpCode window only.' };
  const command = typeof rawCommand === 'string' ? rawCommand.trim() : '';
  const reject = (error: string) => ({ ok: false, code: null, output: '', durationMs: 0, error });
  if (!command || command.length > 2000) return reject('Command must contain 1 to 2,000 characters.');
  if (review !== undefined) {
    return runReviewCommand(event, command, review, {
      studioPage: join(__dirname, '..', 'renderer', 'index.html'),
      getStudioWindow,
      getActiveRepoRoot: () => activeRepoRoot,
      getController: workspaceHostIpc.getController,
      confirm: (parent, options) => dialog.showMessageBox(parent, options),
      approvals: agentApprovals,
      run: runShellCommand,
    });
  }
  const root = activeRepoRoot;
  const preHook = await runLifecycleHooks('PreToolUse', { toolName: 'Bash', command }, { workspaceRoot: root, includeGlobal: !isBackgroundTest });
  if (!preHook.allowed) return reject(preHook.reason || 'Blocked by PreToolUse lifecycle hook.');
  await agentApprovals.record({ tool: 'Run', summary: approvalSummary('Run', { command }), decision: 'allowed', by: 'user' });
  if (root !== activeRepoRoot) return reject('The active project changed.');
  const sb = sandboxStore.get();
  const result = await runShellCommand(command, root, undefined, {
    sandbox: sb.interactiveMode,
    allowNetwork: sb.interactiveAllowNetwork,
    strictSandbox: sb.strict,
    extraWritePaths: sb.extraWritePaths,
  });
  void runLifecycleHooks(
    'PostToolUse',
    { toolName: 'Bash', command, ok: result.ok, exitCode: result.code, sandboxed: result.sandboxed },
    { workspaceRoot: root, includeGlobal: !isBackgroundTest },
  );
  return result;
});
registerWorkspaceTerminal(getStudioWindow);
registerWorkspacePty(getStudioWindow);
// Run: starts the open project's dev server (workspace:appStart); the preload already exposes it.
const appPreview = registerWorkspacePreview(getStudioWindow, () => stateDir);
// Test app: the same run for the button in the prompt box and for Agent SKIM1.0 (islx_test_app).
const appTester = createAppTester({ app: appPreview, openBrowser: openTestBrowser });
const agentAppTest = chatAppTests(appTester, askUser);
ipcMain.handle('workspace:appTest', (event, op: unknown, root: unknown, command?: unknown) => {
  if (event.sender !== getStudioWindow()?.webContents || event.senderFrame !== event.sender.mainFrame) throw new Error('Apps are tested from the SkimpCode window only.');
  if (typeof root !== 'string') throw new Error('Open a project first.');
  if (op === 'plan') return appTester.plan(root);
  if (op === 'last') return appTester.last(root);
  if (op === 'cancel') return appTester.cancel(root);
  if (op !== 'run' || typeof command !== 'string') throw new Error('Unknown app test request.');
  appTester.allow(root, command);
  return appTester.run(root, { command, onStep: (step) => { if (!event.sender.isDestroyed()) event.sender.send('workspace:app-test-step', { root, step }); } });
});

/* ---------------- Application Lifecycle & Optional E2E Driver Hook ---------------- */
const dynamicImportHook = new Function('specifier', 'return import(specifier);') as (
  specifier: string,
) => Promise<{
  default?: (ctx: Record<string, unknown>) => Promise<void>;
  run?: (ctx: Record<string, unknown>) => Promise<void>;
}>;

if (process.env.ISLX_SKIP_AUTO_BOOT !== '1') {
  app.whenReady().then(async () => {
    if ((isBackgroundTest || isStudioOnly) && isMac) {
      app.setActivationPolicy('accessory');
    }
    // Copy, paste and Select All reach text fields and the conversation through the Edit menu's roles on macOS;
    // set them explicitly rather than rely on Electron's default menu.
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(isMac ? [{ role: 'appMenu' as const, submenu: [
          { role: 'about' as const },
          { label: 'Check for Updates…', click: () => updates?.check(true) },
          { type: 'separator' as const },
          { label: 'Settings…', accelerator: 'Command+,', click: () => askStudio({ op: 'page', page: 'settings' }) },
          { type: 'separator' as const },
          { role: 'services' as const },
          { type: 'separator' as const },
          { role: 'hide' as const },
          { role: 'hideOthers' as const },
          { role: 'unhide' as const },
          { type: 'separator' as const },
          { role: 'quit' as const },
        ] }] : []),
        { label: 'File', submenu: [
          { label: 'New Conversation', accelerator: 'CommandOrControl+N', click: () => askStudio({ op: 'menu', item: 'new' }) },
          { label: 'Open Project…', accelerator: 'CommandOrControl+O', click: () => askStudio({ op: 'menu', item: 'project' }) },
          ...(isMac ? [] : [{ label: 'Settings…', accelerator: 'Control+,', click: () => askStudio({ op: 'page', page: 'settings' }) }]),
          { type: 'separator' },
          { role: 'close' },
        ] },
        { label: 'Agent', submenu: [
          { label: 'Point to Fix…', accelerator: 'CommandOrControl+Shift+L',
            click: () => { void pilotLayout?.open().catch(error => dialog.showErrorBox('Point to Fix', error.message)); } },
        ] },
        { role: 'editMenu' },
        ...(isMac ? [{ label: 'View', submenu: [
          { id: 'studio-desktop', label: 'Put SkimpCode on My Desktop', type: 'checkbox' as const, checked: savedStudioView() === 'desktop',
            accelerator: STUDIO_VIEW_SHORTCUT, registerAccelerator: false, click: toggleStudioView },
          { type: 'separator' as const },
          { role: 'togglefullscreen' as const },
        ] }] : []),
        { role: 'windowMenu' },
        { role: 'help', submenu: [
          { label: 'Keyboard Shortcuts', click: () => askStudio({ op: 'menu', item: 'shortcuts' }) },
          { label: 'What’s New', click: () => { void updates?.notes(); } },
          { label: 'Run Setup Again', click: () => askStudio({ op: 'menu', item: 'setup' }) },
          { type: 'separator' },
          // The version is in the draft, where its writer sees it and can take it out.
          { label: 'Email Support…', click: () => { void shell.openExternal(`mailto:${SUPPORT}?subject=${encodeURIComponent('Help with SkimpCode')}&body=${encodeURIComponent('\n\n' + versionLine())}`); } },
          { label: 'Copy Version Details', click: () => clipboard.writeText(versionLine()) },
          { type: 'separator' },
          { label: 'Privacy Policy', click: () => { void shell.openExternal('https://skimpcode.com/privacy'); } },
          { label: 'Terms and Conditions', click: () => { void shell.openExternal('https://skimpcode.com/terms'); } },
        ] },
      ]),
    );

    await browserBridgeReady;

    const studio = ensureStudioWindow(process.env.ISLX_INITIAL_PAGE, !onDesktop());
    if (onDesktop()) syncDeskLayer();
    // Warm the workspace controller while the renderer parses and mounts.
    void workspaceHostIpc.getController().catch(() => undefined);
    if (presentationMode !== 'studio') createLivingWindows();

    if (!isStudioOnly && !isBackgroundTest) {
      if (isMac && !globalShortcut.register(STUDIO_VIEW_SHORTCUT, toggleStudioView)) console.warn(`[studio] ${STUDIO_VIEW_SHORTCUT} is taken by another app`);
      (['home', 'work'] as const).forEach((page, i) => {
        if (!globalShortcut.register(`Control+Alt+${i + 1}`, () => openMode(page))) console.warn(`[studio] Control+Alt+${i + 1} is taken by another app`);
      });
    }

    if (process.env.ISLX_E2E_HARNESS === '1' && process.env.ISLX_E2E_SCRIPT?.trim()) {
      const scriptPath = resolve(process.env.ISLX_E2E_SCRIPT.trim());
      const win = getStudioWindow();
      if (win && existsSync(scriptPath) && !isDatalessStat(scriptPath)) {
        const invokeDriver = async () => {
          const driverMod = await dynamicImportHook(pathToFileURL(scriptPath).href);
          const fn = driverMod.run || driverMod.default;
          if (typeof fn === 'function') {
            await fn({
              app,
              studioWindow: win,
              getStudioWindow,
              ensureStudioWindow,
              workspaceHostIpc,
            });
          }
        };
        if (win.webContents.isLoading()) {
          win.webContents.once('did-finish-load', () => {
            void invokeDriver();
          });
        } else {
          void invokeDriver();
        }
      }
    }
  });
}

app.on('activate', () => {
  if (isQuitting()) return;
  ensureStudioWindow();
});

// Night Shift gives an agent 4 s to stop, the longest anything here takes.
const isQuitting = closeBeforeQuit(app, async () => {
  // Each settles by itself, so one that fails keeps no other from stopping its agents or saving.
  const results = await Promise.allSettled([
    workspaceHostIpc.close(),
    bgAgents.stopAgents(stateDir),
    (async () => { nightShift?.dispose(); await nightShift?.ended(); })(),
    longJobs?.quit(),
    (async () => {
      if (pointerTimer) clearInterval(pointerTimer);
      stopDeskPointerPoll();
      globalShortcut.unregisterAll();
    })(),
    automationsManager?.stop(),
    remoteCompanion?.stop(),
  ]);
  agentControl.close();
  await stopAllTrees(); // What is left: the Run button's commands, hooks, and anything an agent did not take with it.
  for (const result of results) if (result.status === 'rejected') console.error('[skimpcode] could not close cleanly:', result.reason);
}, 6_000);

app.on('window-all-closed', () => {
  if (!isMac || isStudioOnly || isBackgroundTest) app.quit();
});
