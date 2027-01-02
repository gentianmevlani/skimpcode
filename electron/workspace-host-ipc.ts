/*
 * Canonical Electron Main-Process Workspace Host IPC Bridge (`electron/workspace-host-ipc.ts`).
 *
 * Consolidates Electron desktop execution around a singleton `IslxWorkspaceController`
 * (`packages/workspace-host/src/index.mjs`) loaded via runtime `pathToFileURL` so
 * `@islx/workspace-host` preserves its `import.meta.url` resolution of `@islx/sdk`
 * and first-party Ability Packs when running from `dist-desktop/electron/main.mjs`.
 *
 * Guarantees:
 *   - Single canonical invoke channel (`islx-workspace:invoke`) with sender-frame verification
 *     and `trustedInternalCaller: false` so untrusted renderer frames cannot inject forged
 *     `approvalGrant` tokens.
 *   - Zero-lag (`0ms` poll delay) event streaming (`islx-workspace:event`) pushed directly
 *     from `controller.eventStream` to all active `BrowserWindow` instances.
 *   - Event-driven streaming provider hooks (`claude-code`, `codex`, `cerebras`, `openrouter`,
 *     `gemini`, `local-deterministic`) with zero per-turn git worktree creation, zero
 *     `node_modules` copying, zero `1000ms` polling, and zero blocking OS modal dialogs.
 */
import { PLAN_PROTOCOL, isPlanMode } from './plan-mode.js';
import type { BrowserBridgeAddress } from './workspace-browser-bridge.js';
import { SmartRouterStore } from './smart-router-store.js';
import { findCodexRolloutAsync, latestCodexPlanAsync, readCodexTurnUsageAsync, type PlanUsage } from './codex-usage.js';
import * as electron from 'electron';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { decryptSecret, decryptSecretWithInfo, forgetRefusals } from './legacy-safe-storage.js';
import { bringChatsOver, setHostAside } from './host-chats.js';
import { TAKEOVER_PLANS, type TakeoverPlan } from '../shared/plan-takeover.js';
import type { TakeoverTurn } from './plan-takeover.js';
import type { ChildProcess } from 'node:child_process';
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { autoRouteTurn, isReaSwarmPrompt, runReaSwarmLocalCommand } from './workspace-routing.js';
import { localCheckId } from '../shared/local-workspace-checks.js';
import { parseCallerQuery } from '../packages/workspace-host/src/caller-query.mjs';
import { resetTime, usageLimit } from '../shared/agent-runtime/limits.mjs';
import { agentTurn, clipToolOutput, failureReason, toolTarget, type AgentCli, type AgentStep, type AgentTasks, type AgentTotals } from '../shared/agent-runtime/turn.mjs';
import { startWatchdog } from '../shared/agent-runtime/watchdog.mjs';
import { savedDataProblem } from '../shared/saved-data.mjs';
import { toolPreview, type PlanItem } from '../shared/tool-preview.js';
import { ENHANCE_SYSTEM_PROMPT, buildEnhanceInput, cleanEnhanced, type EnhanceContext } from '../shared/prompt-enhance.js';
import { pluginDirArgs, routeInstalled } from '../packages/exo-reflexes/src/absorb-marketplace.mjs';
import { CRAFT_NOTE, SAVERS, SAVINGS_GUIDE, SCOUT_NOTE, repoOutlineAsync, saverAgents } from './token-savers.js';
import { hostedTools } from './hosted-tools.js';
import { liveExecutionEnabled } from './provider-policy.js';
import { runPickerModel } from './picker-models.js';
import { SandboxConfigStore } from './sandbox-config.js';
import { agySandboxAccess, detectSandboxBackend, wrapSpawnWithSandbox } from '../shared/command-sandbox.mjs';
import { binaries, cachedAgyUsage, readAgyUsage } from './agent-accounts.js';
import { claudeBinary, versionManagerBins } from './creative-subscription.js';
import { pickerProviders, type PickerProvider } from '../shared/picker-models.js';
import { AGENT_NAME, OPENCODE_MODELS } from '../shared/skimpcode-cloud.js';
import { toolDeltas } from '../shared/tool-delta.js';
import { AUTO_MODEL, modelLabel, pickModel, rememberThread, stickToThread, type RepairEvidence } from './model-tiers.js';
import { accountEnv, accountOrder, accountStatus, apiKeyAccount, markGood, markOut, markSignedOut, threadFromOtherAccount } from './agent-logins.js';
import { projectContext, scopedRulesContext } from './project-context.js';
import { designContract } from './design-contract.js';
import { designCritic } from './design-critic.js';
import { localModel } from './local-model.js';
import { withDesignCheck } from './design-loop.js';
import { agyProblem, claudeSettingSources, runTurnHooks } from '../shared/lifecycle-hooks.mjs';
import { isStopped, spawnTree, stopTree } from '../shared/process-tree.mjs';
import type { AgentId } from '../shared/agent-rules.mjs';
import { claudeSettings, codexHookArgs, type GateHook, type GateRun, type HookCall, type RulesGate } from '../shared/agent-rules-gate.mjs';
import { claudeServers, codexServerArgs, loadServers, stdioServers } from './mcp-servers.js';

const { ipcMain, safeStorage } = electron;
// Read `app` defensively via namespace import: unit tests either mock `{ ipcMain, safeStorage }` without `app`
// (throwing from Vitest's mock proxy) or load unmocked `electron` outside Electron (where Vitest wraps the
// binary path string in a proxy whose `in` trap throws TypeError).
const app: typeof electron.app | undefined = (() => {
  try {
    return (electron as { app?: typeof electron.app })?.app;
  } catch {
    return undefined;
  }
})();

/** Rules and memory ahead of a CLI prompt, set apart from the request. */
const withContext = (ctx: string) => (ctx ? `${ctx}\n\n---\n\n` : '');

export interface DesktopProviderTurnInput {
  /** Set by the host: this is Skimmer's turn, whichever provider runs it. Unset, the provider decides. */
  readonly skimmer?: boolean;
  /** Set by the host when Bloody SKIM1.0 runs in Blood-first mode (suppresses TS/web prompt overrides). */
  readonly bloody?: boolean;
  /** Set by the host when Skimmer already manages contract edits directly through the WholeStack compiler. */
  readonly contractManaged?: boolean;
  /** Set by the host when Skimmer repairs its own turn: what the user asked for, so the model is picked for that. */
  readonly repairOf?: string;
  /** Set by the host when Skimmer's own job goes on after it stopped halfway. */
  readonly continues?: boolean;
  /** Prior rejection evidence supplied by the host after checking the signed turn and current checkout. */
  readonly previousVerification?: RepairEvidence;
  /** Set by the host: the project as it was before this turn, for checks that run after the agent is done. */
  readonly base?: {
    readonly root: string;
    /** A git tree id; null outside a git project. */
    readonly tree: string | null;
    /** Did another turn work in the same folder meanwhile? */
    readonly overlapped: () => boolean;
    /** Keeps a finished edit report valid while a check opens the page and the dev server writes its own files. */
    readonly settle: (report?: EditVerification) => void;
  };
  readonly prompt: string;
  /** The user's own words this turn; `prompt` may wrap them in the conversation so far. */
  readonly request?: string;
  /** The turn with the conversation so far handed over, for a run that cannot resume the agent's thread. */
  readonly freshPrompt?: string;
  /** Environment for the agent CLI: which account's login it uses. */
  readonly accountEnv?: Readonly<Record<string, string>>;
  readonly steeredInstructions?: readonly string[];
  readonly session?: {
    readonly sessionId?: string;
    readonly conversationId?: string;
    readonly title?: string;
    readonly providerId?: string;
    readonly modelId?: string;
    readonly reasoningEffort?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra' | null;
    readonly fastMode?: boolean;
    readonly providerSessionId?: string | null;
    /** The agent's running token total for its resumed thread, as of the last turn. */
    readonly providerUsage?: ProviderUsage | null;
    readonly checkoutPath?: string;
    readonly branch?: string;
  };
  readonly inspectedSnippets?: readonly {
    readonly relPath: string;
    readonly lines: number;
    readonly preview: string;
  }[];
  readonly hybridEvidence?: {
    readonly summary?: string;
    readonly capabilityId?: string;
    readonly output?: unknown;
  } | null;
  readonly modifiedRelPaths?: readonly string[];
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string) => void;
  /** A native agent's tool step (read, edit, command): started, then done. */
  readonly onTool?: (tool: AgentToolStep) => void;
  /** The turn's usage so far, after each model call (agents that stream it). */
  readonly onUsage?: (usage: TurnTokenUsage) => void;
}

export interface AgentToolStep {
  readonly id: string;
  readonly name: string;
  readonly target?: string;
  readonly done?: boolean;
  readonly ok?: boolean;
  readonly durationMs?: number;
  readonly summary?: string;
  readonly output?: string;
  readonly diff?: string;
  readonly todos?: readonly PlanItem[];
}

/** Metering never fails a turn. */
function quietly<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    return null;
  }
}

async function quietlyAsync<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

/** Writes a 0600 file atomically via fsync + rename so crashes never corrupt keys or config. */
function writeAtomic0600(filePath: string, content: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  let fd: number | undefined;
  try {
    fd = openSync(tmp, 'w', 0o600);
    writeSync(fd, content, 0, 'utf8');
    fsyncSync(fd);
    closeSync(fd);
    fd = undefined;
    renameSync(tmp, filePath);
  } catch (err) {
    if (fd !== undefined) quietly(() => closeSync(fd!));
    quietly(() => unlinkSync(tmp));
    throw err;
  }
}

/** Simple bounded Map helper with LRU promotion on get/set. */
function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

function getBoundedLru<K, V>(map: Map<K, V>, key: K): V | undefined {
  if (!map.has(key)) return undefined;
  const val = map.get(key)!;
  map.delete(key);
  map.set(key, val);
  return val;
}

/** Verifies that an IPC invoke originates from a trusted top-level BrowserWindow mainFrame. */
function assertTrustedIpcSender(event: IpcMainInvokeEvent, allowedWindows: readonly BrowserWindow[]): void {
  const win = allowedWindows.find((w) => w && !w.isDestroyed() && w.webContents === event.sender);
  if (!win) {
    throw Object.assign(new Error('Refusing workspace command from unregistered window.'), {
      code: 'IPC_UNTRUSTED_WINDOW',
    });
  }
  const mainFrame = win.webContents.mainFrame;
  if (!event.senderFrame || (mainFrame && event.senderFrame !== mainFrame)) {
    throw Object.assign(new Error('Workspace commands are restricted to top-level main frames.'), {
      code: 'IPC_UNTRUSTED_FRAME',
    });
  }
  const rawUrl = event.senderFrame.url || '';
  if (!rawUrl) return;
  const isDev = !app?.isPackaged || process.env.NODE_ENV === 'development';
  const trustedOrigin =
    rawUrl.startsWith('file://') ||
    rawUrl.startsWith('app://') ||
    rawUrl.startsWith('islx://') ||
    (isDev && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(rawUrl));
  if (!trustedOrigin) {
    throw Object.assign(new Error(`Refusing workspace invoke from untrusted origin: ${rawUrl.slice(0, 80)}`), {
      code: 'IPC_UNTRUSTED_ORIGIN',
    });
  }
}

/**
 * What one turn used, as the agent reports it (nothing estimated). `input` is new input only: cache reads and
 * cache writes are counted apart because they are priced differently.
 */
export interface TurnTokenUsage {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
  /** In USD, when the agent reports it (Claude Code, OpenRouter); never computed from a price list. */
  readonly costUsd: number | null;
  /** The largest prompt one model call of the turn sent: how full the context got. */
  readonly contextTokens: number | null;
  readonly contextWindow: number | null;
  readonly calls: number;
}

export interface DesktopProviderTurnOutput {
  readonly editVerification?: EditVerification;
  readonly text: string;
  readonly usage?: TurnTokenUsage | null;
  readonly modelInvoked: boolean;
  readonly tokensUsed: number;
  /** Of tokensUsed, input the agent read from its prompt cache. */
  readonly cachedTokens?: number;
  readonly providerId: string;
  readonly modelId: string;
  readonly providerSessionId?: string | null;
  readonly providerUsage?: ProviderUsage | null;
  /** Context each model call of the turn sent, when the agent logs it (Codex). */
  readonly calls?: readonly number[];
  /** The account's plan limits before and after the turn, when the agent logs them (Codex). */
  readonly planUsageBefore?: PlanUsage | null;
  readonly planUsage?: PlanUsage | null;
  /** Steps the agent reported, starts and ends counted apart. */
  readonly toolEvents?: number;
  /** Why the work is not done although the agent stopped, or ''. */
  readonly unfinished?: string;
}

/** An agent thread's running token totals, and the context its last model call sent. */
export interface ProviderUsage extends AgentTotals {
  readonly sessionId: string;
  readonly lastContext?: number;
}

export type DesktopProviderRunner = (input: DesktopProviderTurnInput) => Promise<DesktopProviderTurnOutput>;

export interface DesktopProviderRouter extends Record<PickerProvider, DesktopProviderRunner> {
  readonly 'local-deterministic': DesktopProviderRunner;
  readonly 'local-intelligent': DesktopProviderRunner;
  readonly 'claude-code': DesktopProviderRunner;
  readonly codex: DesktopProviderRunner;
  /** Agent SKIM1.0, which is not part of the open-source build. */
  readonly skimmer: DesktopProviderRunner;
  readonly 'bloody-skimmer': DesktopProviderRunner;
  readonly cerebras: DesktopProviderRunner;
  readonly grok: DesktopProviderRunner;
  readonly openrouter: DesktopProviderRunner;
  readonly google: DesktopProviderRunner;
  readonly tokenpass: DesktopProviderRunner;
  readonly groq: DesktopProviderRunner;
  readonly fireworks: DesktopProviderRunner;
  readonly together: DesktopProviderRunner;
  readonly deepseek: DesktopProviderRunner;
  readonly openai: DesktopProviderRunner;
  readonly anthropic: DesktopProviderRunner;
  readonly gemini: DesktopProviderRunner;
  readonly 'gemini-cli': DesktopProviderRunner;
  readonly frontier: DesktopProviderRunner;
  readonly fast_islx: DesktopProviderRunner;
  readonly default: DesktopProviderRunner;
  invokeModel: DesktopProviderRunner;
  executeTurn: DesktopProviderRunner;
  dispose?: () => void;
}

export interface WorkspaceControllerLike {
  getRepairLab?(): Promise<import('./repair-lab').RepairLab>;
  workspaceRoot: string;
  activeConversationId?: string;
  steerConversation?: (
    conversationId: string | undefined,
    opts: { readonly mode: string; readonly prompt: string },
  ) => unknown;
  readonly eventStream?: {
    subscribe: (listener: (eventEnvelope: unknown) => void) => () => void;
    currentSeq?: number;
    epoch?: string;
  };
  init: () => Promise<unknown>;
  /** Stops every running turn, saves the chats and lets go of the project. */
  close: () => Promise<void>;
  openProject: (repoPath: string, options?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  handleBridgeCommand: (
    rawEnvelope: unknown,
    options?: {
      trustedInternalCaller?: boolean;
      redactReviewText?: (text: string) => string;
      runReviewCommand?: (command: string, cwd: string) => Promise<import('./workspace-run-command.js').RunCommandResult>;
    },
  ) => Promise<Record<string, unknown>>;
  isLocalFunctionPrompt: (prompt: string) => boolean;
  enhancementHistory(
    projectRoot: string,
    conversationId: string,
    requested: readonly { prompt: string; reply: string; localOnly?: boolean }[],
  ): { prompt: string; reply: string }[] | null;
  getUnifiedSnapshot?: (options?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  getWorkspaceSnapshot?: (options?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  subscribe?: (listener: (eventEnvelope: unknown) => void) => () => void;
}

/** The user's rules (electron/agent-control.ts): every agent asks the gate before it acts. */
export interface AgentRulesOption {
  readonly gate: RulesGate;
}

export interface RegisterWorkspaceHostIpcOptions {
  readonly agentRules?: AgentRulesOption;
  readonly engineRepoRoot?: string;
  readonly getActiveRepoRoot: () => string;
  readonly setActiveRepoRoot: (nextRoot: string) => void;
  readonly stateDir: string;
  readonly getWindows: () => readonly BrowserWindow[];
  readonly onProjectOpened?: (nextRoot: string) => void;
  /** The app's browser, for agent turns (electron/workspace-browser-bridge.ts); null until it is up. */
  readonly onConversationDeleted?: (conversationId: string) => void;
  /** The saved signing key is there but can't be read. True: the owner wants another try; false: start a new record. */
  readonly askKeyRetry?: () => Promise<boolean>;
  /** A chat's turn ended in failure and is recorded (electron/plan-takeover.ts). */
  readonly onTurnFailed?: (conversationId: string, turn: TakeoverTurn) => void;
  /** An agent in a chat stopped working in this folder, however it went. */
  readonly onTurnEnded?: (conversationId: string, workspaceRoot: string) => void;
  /** Chats came back from a set-aside host folder. */
  readonly onChatsRestored?: (count: number) => void;
  readonly browserBridge?: (conversationId: string, skim?: boolean, workspaceRoot?: string) => BrowserBridgeAddress | null;
  /** Runs a turn sent with the Full-stack app badge (electron/app-builder.ts). */
  readonly buildApp?: (ctx: never) => Promise<unknown>;
  /** Enforces an active Skimmer seat for Skimmer turns and ISL full-stack app builds (defaults to true). */
  readonly requireSkimmerSeat?: boolean;
  /** Custom seat entitlement check (defaults to `getBoundCloudAccount()?.hasAgentSeat()`). */
  readonly hasSkimmerSeat?: () => boolean;
  readonly previewUrl?: (root: string, conversationId?: string) => string | null;
}

export interface WorkspaceHostIpcHandle {
  getController: () => Promise<WorkspaceControllerLike>;
  syncWorkspaceRoot: (nextRoot: string) => Promise<void>;
  /** A turn of Agent SKIM1.0 by itself. Needs a seat. */
  /** For a quit: takes no more commands, stops the agents and saves the chats. */
  close: () => Promise<void>;
}

const dynamicEsmImport = (specifier: string): Promise<Record<string, unknown>> =>
  import(/* @vite-ignore */ specifier);

function isDatalessStat(filePath: string): boolean {
  try {
    // Follow symlinks: a link (e.g. ~/.local/bin/claude) has no blocks of its own but is not an evicted file.
    const st = statSync(filePath);
    return st.size > 0 && st.blocks === 0;
  } catch {
    return false;
  }
}

const MAX_CLONE_DEPTH = 40;

/**
 * Sanitizes arbitrary runtime snapshots/events (stripping function handles such as
 * `ecosystem.engines`, symbols, and normalizing BigInt / Error / Set / Map) so
 * Electron's Structured Clone across `ipcMain.handle` and `webContents.send` never fails.
 * Memoizes shared DAG references while breaking true cycles with `null`.
 */
export function toIpcCloneSafe<T = unknown>(
  value: T,
  seen = new WeakSet<object>(),
  memo = new WeakMap<object, unknown>(),
  depth = 0,
): T {
  if (value === null || value === undefined) return value;
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return value;
  if (t === 'bigint') return String(value) as unknown as T;
  if (t === 'function' || t === 'symbol') return undefined as unknown as T;
  if (value instanceof Date) return value.toISOString() as unknown as T;
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return Uint8Array.from(value) as unknown as T;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...('code' in value
        ? { code: toIpcCloneSafe((value as { code?: unknown }).code, seen, memo, depth + 1) }
        : {}),
    } as unknown as T;
  }
  if (t === 'object') {
    if (depth > MAX_CLONE_DEPTH) return '[MaxDepth]' as unknown as T;
    const obj = value as object;
    if (seen.has(obj)) return null as unknown as T;
    if (memo.has(obj)) return memo.get(obj) as T;
    seen.add(obj);

    let result: unknown;
    if (Array.isArray(obj)) {
      result = obj.map((item) => toIpcCloneSafe(item, seen, memo, depth + 1));
    } else if (obj instanceof Set) {
      result = [...obj].map((item) => toIpcCloneSafe(item, seen, memo, depth + 1));
    } else if (obj instanceof Map) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of obj.entries()) {
        const cleaned = toIpcCloneSafe(v, seen, memo, depth + 1);
        if (cleaned !== undefined) out[String(k)] = cleaned;
      }
      result = out;
    } else {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (typeof v === 'function' || typeof v === 'symbol') continue;
        const cleaned = toIpcCloneSafe(v, seen, memo, depth + 1);
        if (cleaned !== undefined) out[k] = cleaned;
      }
      result = out;
    }

    seen.delete(obj);
    memo.set(obj, result);
    return result as T;
  }
  return value;
}

function findExecutableBinary(candidates: readonly string[]): string | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (existsSync(candidate) && !isDatalessStat(candidate)) {
        return candidate;
      }
    } catch {
      // continue scanning candidates
    }
  }
  return null;
}

/**
 * The host signs every ledger event and verifies the chain when it reloads, so the key must outlive the
 * process: a per-launch key makes the next launch reject its own ledger (RELOAD_VERIFICATION_FAILED).
 * The private key is OS-keychain encrypted when available. A host directory written before the key was
 * kept can never verify again; it is set aside (not deleted) and the host starts a fresh ledger.
 * A key that is there but cannot be read may only be a refused Keychain prompt, so the owner is asked first.
 */
async function loadHostSigningKey(
  hostStateDir: string,
  askRetry?: () => Promise<boolean>,
): Promise<{ publicKey: KeyObject; privateKey: KeyObject }> {
  const keyFile = join(hostStateDir, 'signing-key.json');
  while (existsSync(keyFile)) {
    try {
      const saved = JSON.parse(readFileSync(keyFile, 'utf8')) as { publicKeyPem: string; privateKey: string };
      let privateKey = saved.privateKey;
      let shouldMigrate = false;
      if (privateKey.startsWith('enc:')) {
        const read = decryptSecretWithInfo(Buffer.from(privateKey.slice(4), 'base64'));
        privateKey = read.text;
        shouldMigrate = Boolean(read.migrated);
      }
      const keyPair = {
        publicKey: createPublicKey(saved.publicKeyPem),
        privateKey: createPrivateKey(privateKey),
      };
      // Encrypted under the pre-rename Keychain entry: save atomically under this app's own entry.
      if (shouldMigrate && safeStorage.isEncryptionAvailable?.()) {
        quietly(() =>
          writeAtomic0600(
            keyFile,
            JSON.stringify({
              publicKeyPem: saved.publicKeyPem,
              privateKey: `enc:${safeStorage.encryptString(privateKey).toString('base64')}`,
            }),
          ),
        );
      }
      return keyPair;
    } catch (err) {
      console.warn(`[workspace-host] signing key unreadable: ${(err as Error).message}`);
      if (await askRetry?.()) {
        forgetRefusals();
        continue;
      }
      // The key cannot be read with any Keychain entry this app can reach: its ledger can never verify again, so it is
      // set aside below like any unverifiable host directory, instead of failing every workspace call.
      break;
    }
  }
  if (existsSync(hostStateDir)) setHostAside(hostStateDir);
  mkdirSync(hostStateDir, { recursive: true });
  const pair = generateKeyPairSync('ed25519');
  const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const stored = safeStorage.isEncryptionAvailable?.()
    ? `enc:${safeStorage.encryptString(privateKeyPem).toString('base64')}`
    : privateKeyPem;
  writeAtomic0600(keyFile, JSON.stringify({ publicKeyPem, privateKey: stored }));
  return { publicKey: pair.publicKey, privateKey: pair.privateKey };
}

const routerStoreCache = new Map<string, SmartRouterStore>();

function getSmartRouterStore(stateDir: string): SmartRouterStore {
  const cleanDir = resolve(stateDir);
  let store = routerStoreCache.get(cleanDir);
  if (!store) {
    store = new SmartRouterStore(() => cleanDir);
    setBoundedLru(routerStoreCache, cleanDir, store, 16);
  }
  if (safeStorage.isEncryptionAvailable?.()) {
    store.setKeyProtector({
      unwrap: (cipher) => decryptSecret(Buffer.from(cipher, 'base64')),
      wrap: (text) => safeStorage.encryptString(text).toString('base64'),
    });
  }
  return store;
}

function resolveStoredApiKey(stateDir: string, providerId: string, modelId: string): string | null {
  const store = getSmartRouterStore(stateDir);
  const policy =
    providerId === 'openrouter'
      ? store.isOpenRouterDisabledByPolicy(modelId)
      : store.isCerebrasDisabledByPolicy();
  if (policy.disabled) throw new Error(policy.reason);
  return providerId === 'openrouter' ? store.getOpenRouterApiKey() : store.getCerebrasApiKey();
}

/** Reads the Google AI / Gemini API key stored by `islx-desktop-services` (`smart-router/google.key`), or `GEMINI_API_KEY`. */
export function resolveGoogleApiKey(stateDir: string): string | null {
  return resolveFileKey(stateDir, 'google', 'GEMINI_API_KEY');
}

/** A hosted turn's API, key and model. Grok runs on the xAI key, else through OpenRouter as `x-ai/<model>`. */
function hostedRoute(stateDir: string, providerId: string, modelId: string) {
  if (providerId === 'google') {
    const chosen = modelId && modelId !== 'auto' && modelId !== 'unavailable' ? modelId : 'gemini-2.5-pro';
    return { api: HOSTED_APIS.google!, apiKey: resolveGoogleApiKey(stateDir), modelId: chosen };
  }
  if (providerId === 'grok') {
    const xai = resolveFileKey(stateDir, 'xai', 'XAI_API_KEY');
    if (xai) return { api: HOSTED_APIS.grok!, apiKey: xai, modelId };
    const via = `x-ai/${modelId}`;
    return { api: { endpoint: HOSTED_APIS.openrouter!.endpoint }, apiKey: resolveStoredApiKey(stateDir, 'openrouter', via), modelId: via };
  }
  const FILE_HOSTED: Readonly<Record<string, { env: string; fallback: string }>> = {
    tokenpass: { env: 'TOKEN_PASS_API_KEY', fallback: 'zai/glm-5.3' },
    groq: { env: 'GROQ_API_KEY', fallback: 'llama-3.3-70b-versatile' },
    fireworks: { env: 'FIREWORKS_API_KEY', fallback: 'accounts/fireworks/models/deepseek-v3p1' },
    together: { env: 'TOGETHER_API_KEY', fallback: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' },
    deepseek: { env: 'DEEPSEEK_API_KEY', fallback: 'deepseek-chat' },
    openai: { env: 'OPENAI_API_KEY', fallback: 'gpt-5.2' },
    anthropic: { env: 'ANTHROPIC_API_KEY', fallback: 'claude-sonnet-4-6' },
  };
  const fileSpec = FILE_HOSTED[providerId];
  if (fileSpec) {
    const chosen = modelId && modelId !== 'auto' && modelId !== 'unavailable' ? modelId : fileSpec.fallback;
    return { api: HOSTED_APIS[providerId]!, apiKey: resolveFileKey(stateDir, providerId, fileSpec.env), modelId: chosen };
  }
  const api = HOSTED_APIS[providerId];
  return api ? { api, apiKey: resolveStoredApiKey(stateDir, providerId, modelId), modelId } : null;
}

/** Only check explicitly allowed routes, under the same API lock and model policy as execution. */
export function availableTakeoverApis(stateDir: string, allowed: readonly TakeoverPlan[]): TakeoverPlan[] {
  return TAKEOVER_PLANS.filter(p => 'api' in p && allowed.includes(p.id)
    && quietly(() => Boolean(hostedRoute(stateDir, p.id, p.modelId)?.apiKey))).map(p => p.id);
}

/** Probes zero-cost local runtimes (Ollama with tool-calling support) explicitly opted into PlanTakeover. */
export async function availableTakeoverLocals(
  allowed: readonly TakeoverPlan[],
  load: typeof fetch = fetch,
): Promise<TakeoverPlan[]> {
  if (!allowed.includes('ollama')) return [];
  return (await localModel(null, load)) ? ['ollama'] : [];
}

/** A key `islx-desktop-services` stores as `smart-router/<name>.key`, or its environment variable; none while metered APIs are off, except for a Token Pass. */
function resolveFileKey(stateDir: string, name: string, envName: string): string | null {
  const store = getSmartRouterStore(stateDir);
  if (!(name === 'tokenpass' ? store.allowsTokenPass() : store.allowsMeteredApi())) return null;
  try {
    const file = join(stateDir, 'smart-router', `${name}.key`);
    if (existsSync(file)) {
      const raw = readFileSync(file, 'utf8').trim();
      const key =
        raw.startsWith('enc:') && safeStorage.isEncryptionAvailable?.()
          ? decryptSecret(Buffer.from(raw.slice(4), 'base64')).trim()
          : raw.startsWith('disposable:')
            ? Buffer.from(raw.slice('disposable:'.length), 'base64').toString('utf8').trim()
            : '';
      if (key) return key;
    }
  } catch {
    /* fail closed */
  }
  const env = process.env[envName]?.trim();
  return env && store.allowsEnvKeys() ? env : null;
}

function describeLocalWorkspaceActions(
  input: DesktopProviderTurnInput,
  workspaceRoot: string,
  providerId: string,
  modelId: string,
): DesktopProviderTurnOutput {
  const repoLabel = basename(workspaceRoot) || 'workspace';
  const branch = input.session?.branch || 'main';
  const sections: string[] = [];

  if (input.hybridEvidence?.summary) {
    sections.push(input.hybridEvidence.summary);
  }

  if (input.inspectedSnippets && input.inspectedSnippets.length > 0) {
    const summaryList = input.inspectedSnippets.map((s) => `${s.relPath}:1 (${s.lines} lines)`).join(', ');
    sections.push(`Grounded against ${summaryList} in ${repoLabel} (${branch}).`);
  }

  if (input.modifiedRelPaths && input.modifiedRelPaths.length > 0) {
    const count = input.modifiedRelPaths.length;
    sections.push(
      `Applied ${count} scoped file change${count === 1 ? '' : 's'} directly in the active checkout (${input.modifiedRelPaths.join(', ')}) with zero temporary worktrees.`,
    );
  }

  if (!sections.length) {
    throw Object.assign(new Error('No local capability answered this request. Select a model to continue.'), {
      code: 'NO_EXECUTION_PATH',
    });
  }

  const fullText = sections.join('\n\n');
  if (typeof input.onDelta === 'function') {
    const mid = Math.ceil(fullText.length / 2);
    if (fullText.length > 48) {
      input.onDelta(fullText.slice(0, mid));
      input.onDelta(fullText.slice(mid));
    } else {
      input.onDelta(fullText);
    }
  }

  return {
    text: fullText,
    modelInvoked: false,
    tokensUsed: 0,
    providerId,
    modelId,
    providerSessionId: input.session?.providerSessionId ?? null,
  };
}

const CLAUDE_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * Claude Code's effort and settings flags. 'ultra' is `--effort ultracode`, which only works with dynamic
 * workflows on; the launch reads `--setting-sources project,local`, so the user's own enableWorkflows never
 * loads and it rides here. One `--settings` carries every setting.
 */
export function claudeEffortArgs(effort: string | null | undefined, fastMode?: boolean, editCommand?: string, rulesCommand?: string, showThinking?: boolean): string[] {
  const settings: Record<string, unknown> = {};
  if (rulesCommand) {
    Object.assign(settings, claudeSettings(rulesCommand)); // the edit check comes after it, inside the gate
  } else if (editCommand) {
    settings.hooks = {
      PreToolUse: [{ matcher: '^(Edit|MultiEdit|Write)$', hooks: [{ type: 'command', command: editCommand, timeout: 80 }] }],
    };
  }
  if (effort === 'ultra') settings.enableWorkflows = true;
  if (fastMode) settings.fastMode = true;
  if (showThinking) settings.showThinkingSummaries = true;
  return [
    ...(effort === 'ultra'
      ? ['--effort', 'ultracode']
      : effort && CLAUDE_EFFORTS.has(effort)
        ? ['--effort', effort]
        : []),
    ...(Object.keys(settings).length ? ['--settings', JSON.stringify(settings)] : []),
  ];
}

/** How long a finished conversation's Claude Code stays running for its next turn, and how many stay at once. */
const WARM_CLAUDE_IDLE_MS = 10 * 60_000;
const WARM_CLAUDE_MAX = 3;
// A turn billed to the user's own Anthropic key stops once it has spent this much.
const API_KEY_TURN_BUDGET_USD = 5;
const STDERR_TAIL_CAP = 16_384;
const MAX_GUIDED_THREADS = 500;
const MAX_CACHED_SYSTEM_CONTEXTS = 200;

/** What an agent CLI gets from the app's environment: its login and locale, nothing else. */
function cliEnv(extra?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const user = quietly(() => os.userInfo().username) || '';
  const bloodBinDir = join(os.homedir(), '.blood', 'bin');
  const basePath = process.env.PATH || '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin';
  const pathWithBlood = basePath.split(':').includes(bloodBinDir) ? basePath : `${bloodBinDir}:${basePath}`;
  return {
    PATH: pathWithBlood,
    HOME: os.homedir(),
    // The CLIs find their keychain login by user name; without it they report "Not logged in".
    USER: process.env.USER || user,
    LOGNAME: process.env.LOGNAME || user,
    TMPDIR: process.env.TMPDIR,
    LANG: 'en_US.UTF-8',
    NO_COLOR: '1',
    // Alternate accounts: a profile dir per login (CLAUDE_CONFIG_DIR / CODEX_HOME).
    ...(process.env.CLAUDE_CONFIG_DIR ? { CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR } : {}),
    ...(process.env.CODEX_HOME ? { CODEX_HOME: process.env.CODEX_HOME } : {}),
    ...extra,
  };
}

/** How often a thought in progress is shown again (~25fps live thinking stream). */
const THOUGHT_EVERY_MS = 40;

/** How the app shows thinking: a finished step with its leading summary, and the full reasoning underneath. */
function thoughtStep(thought: string): AgentToolStep {
  const first = (thought.match(/^.{16,280}?[.!?](?=\s|$)/)?.[0] ?? thought.slice(0, 260)).trim();
  return { id: `thought_${randomUUID()}`, name: 'Thought', target: first, done: true, ok: true, output: thought.length > first.length ? thought : undefined };
}

/** An agent's step as the app shows it, with a preview of the edit or the plan it makes. */
function shownStep({ input, name = '', ...step }: AgentStep, live = false): AgentToolStep {
  return { name, ...step, ...(input ? toolPreview(name, input, live) : {}) };
}

/** Runs one turn of an agent CLI. What its output means is shared with the terminal: shared/agent-runtime/turn.mjs. */
async function streamCliProcessTurn(opts: {
  binaryPath: string;
  args: readonly string[];
  cwd: string;
  /** Whose output format this is. */
  agent: AgentCli | 'text';
  providerId: string;
  modelId: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  onTool?: (tool: AgentToolStep) => void;
  onUsage?: (usage: TurnTokenUsage) => void;
  /** Each file the agent edits; null when it does not say which. */
  onEdit?: (path: string | null | undefined) => void;
  env?: Readonly<Record<string, string>>;
  /** A running CLI that reads turns on stdin: the turn is written to it, ends at the turn's last line, and the process stays up. */
  child?: ChildProcess;
  /** The conversation the agent goes on with, and what it had used before this turn. */
  resumeId?: string | null;
  before?: ProviderUsage | null;
  stdin?: string;
  /** The checklist of the thread, kept between its turns. */
  tasks?: AgentTasks;
}): Promise<DesktopProviderTurnOutput> {
  return new Promise<DesktopProviderTurnOutput>((resolvePromise, rejectPromise) => {
    const child =
      opts.child ??
      spawnTree(opts.binaryPath, opts.args, {
        cwd: opts.cwd,
        env: cliEnv(opts.env),
        stdio: [opts.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      });
    const stdout = child.stdout!;
    const stderr = child.stderr!;

    let stdoutRemainder = '';
    let stderrText = '';
    let settled = false;
    let stdinFailed = false;
    const onAbort = () => void stopTree(child);
    const onTool = (tool: AgentToolStep) => opts.onTool?.(tool);
    const watchdog = startWatchdog({
      pid: child.pid ?? 0,
      noticeMs: Infinity, // the app shows how long each step has been running
      onNotice: (note) => onTool({ id: `islx_watch_${randomUUID()}`, name: 'Stopped', target: note, done: true, ok: true }),
    });
    let thinking: { id: string; text: string; at: number } | null = null;
    /** Ends the thought on screen, with its final words when the agent gave them. */
    const settleThought = (final = thinking?.text ?? '') => {
      const said = final.replace(/[*#`>]+/g, '').replace(/\s+/g, ' ').trim();
      const id = thinking?.at ? { id: thinking.id } : {};
      thinking = null;
      if (said) onTool({ ...thoughtStep(said), ...id });
    };
    const reader = agentTurn({
      agent: opts.agent,
      name: providerName(opts.providerId),
      cwd: opts.cwd,
      resumeId: opts.resumeId,
      before: opts.before?.sessionId === opts.resumeId ? opts.before : null,
      tasks: opts.tasks,
      onDelta: (delta) => {
        if (thinking) settleThought();
        opts.onDelta?.(delta);
      },
      onThinking: (thought, isDelta) => {
        if (!isDelta) return settleThought(thought);
        thinking ??= { id: `thought_${randomUUID()}`, text: '', at: 0 };
        thinking.text += thought;
        const said = thinking.text.replace(/[*#`>]+/g, '').replace(/\s+/g, ' ').trim();
        if (!said || Date.now() - thinking.at < THOUGHT_EVERY_MS) return;
        thinking.at = Date.now();
        onTool({ id: thinking.id, name: 'Thought', target: said.length > 1200 ? `…${said.slice(-1200)}` : said, done: false, ok: true, output: said.length > 280 ? said : undefined });
      },
      onNote: (note) => onTool({ id: `note_${randomUUID()}`, name: 'Thought', target: note, done: true, ok: true }),
      // Writing a long file takes a while: show the step now, not when it runs.
      onStart: (tool) => onTool(shownStep(tool, true)),
      onTool: (tool) => {
        if (thinking) settleThought();
        watchdog.tool(tool);
        onTool(shownStep(tool));
      },
      onEdit: opts.onEdit,
      onUsage: opts.onUsage,
      onStop: onAbort,
    });

    const output = () => {
      const { text, sessionId, usage, total, tokensUsed, cachedTokens, steps, unfinished } = reader.turn;
      const thread = sessionId ?? opts.resumeId ?? null;
      return {
        text,
        tokensUsed,
        cachedTokens,
        // Codex counts the whole thread here. Its log has the turn's own numbers.
        usage: opts.agent === 'codex' ? null : usage,
        providerId: opts.providerId,
        modelId: opts.modelId,
        providerSessionId: sessionId,
        toolEvents: steps,
        unfinished,
        ...(total && thread ? { providerUsage: { sessionId: thread, ...total } } : {}),
      };
    };

    const fail = (message: string, extra?: Record<string, unknown>) => {
      const { tokensUsed, cachedTokens, usage, providerSessionId, providerUsage } = output();
      const { text, steps } = reader.turn;
      rejectPromise(Object.assign(new Error(message), { partialText: text, providerSessionId, providerUsage, tokensUsed, cachedTokens, usage, modelInvoked: Boolean(tokensUsed || text), toolEvents: steps, ...extra }));
    };

    // A kept process hears many turns: this turn's listeners come off when it settles.
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      if (thinking) settleThought();
      watchdog.stop();
      opts.signal?.removeEventListener('abort', onAbort);
      stdout.off('data', onStdout);
      stderr.off('data', onStderr);
      child.off('error', onError);
      child.off('close', onClose);
      finish();
    };

    // How the turn ends, whether the CLI exited or a kept process printed the turn's last line.
    const conclude = (code: number | null) => {
      if (opts.signal?.aborted) return fail('Provider turn cancelled.');
      const { ok, error } = reader.end({ code, stderr: stderrText });
      if (ok) return resolvePromise({ ...output(), modelInvoked: true });
      const { started, done } = reader.turn;
      fail(error, { staleWarmProcess: Boolean(opts.child) && !done && (stdinFailed || !started) });
    };

    const handleLine = (line: string) => {
      if (reader.line(line) && opts.child) settle(() => conclude(0));
    };

    const onStdout = (chunk: string) => {
      watchdog.heard();
      stdoutRemainder += chunk;
      let idx = stdoutRemainder.indexOf('\n');
      while (idx >= 0 && !settled) {
        const line = stdoutRemainder.slice(0, idx);
        stdoutRemainder = stdoutRemainder.slice(idx + 1);
        handleLine(line);
        idx = stdoutRemainder.indexOf('\n');
      }
    };
    const onStderr = (chunk: string) => {
      stderrText += chunk;
      if (stderrText.length > STDERR_TAIL_CAP) {
        stderrText = stderrText.slice(-STDERR_TAIL_CAP);
      }
    };
    const onError = (err: Error) => settle(() => rejectPromise(err));
    const onClose = (code: number | null) => {
      handleLine(stdoutRemainder);
      settle(() => conclude(code));
    };

    stdout.setEncoding('utf8');
    stdout.on('data', onStdout);
    stderr.setEncoding('utf8');
    stderr.on('data', onStderr);
    child.on('error', onError);
    child.on('close', onClose);

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
      } else {
        opts.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    if (opts.stdin && !opts.signal?.aborted) {
      if (!child.stdin || child.stdin.destroyed || !child.stdin.writable) {
        stdinFailed = true;
        onAbort();
      } else {
        child.stdin.write(opts.stdin, 'utf8', (err) => {
          if (err && !settled) {
            stdinFailed = true;
            onAbort();
          }
        });
        if (!opts.child) {
          child.stdin.end();
        }
      }
    }
  });
}

function repairContext(evidence?: RepairEvidence): string {
  if (evidence?.code !== 'REPAIR_LIMIT' || evidence.rejected !== 3) return '';
  // Only pass bounded locations. Diagnostic text and prior proposals can carry
  // arbitrary project content or instructions.
  const locations = (evidence.diagnostics ?? []).slice(0, 6).flatMap((d) => {
    if (![d.code, d.line, d.column].every((n) => Number.isSafeInteger(n) && n > 0)) return [];
    const path =
      /^[\w.\-/]{1,160}$/.test(d.path) && !d.path.startsWith('/') && !d.path.split('/').includes('..')
        ? d.path
        : '(workspace file)';
    return [`${path}(${d.line},${d.column}) TS${d.code}`];
  });
  const regressions = evidence.regressionCount ?? 0;
  return (
    '\n\nSkimpCode rejected three previous edits. Re-read the current source before proposing a different fix.' +
    (Number.isSafeInteger(regressions) && regressions > 0 && regressions <= 3
      ? ' A proposed edit broke existing examples that the approved implementation passed. Preserve the contract and examples.'
      : '') +
    (locations.length ? '\nLast rejected proposal introduced\n' + locations.join('\n') : '')
  );
}

/** Auto picks a model within the selected provider. Explicit effort settings take precedence. */
export function withModelTiers(run: DesktopProviderRunner, defaultProviderId: string): DesktopProviderRunner {
  return async (input) => {
    if (input.session?.modelId !== AUTO_MODEL) return run(input);
    const providerId = input.session.providerId || defaultProviderId;
    const first = pickModel(providerId, input.request ?? input.prompt, { verification: input.previousVerification });
    if (!first) return run({ ...input, session: { ...input.session, modelId: undefined } });
    const pick = stickToThread(providerId, input.session.providerSessionId, first);
    const note = repairContext(input.previousVerification);
    const stepId = `islx_model_${Date.now()}`;
    // Sent again under the same id, the step takes its new text in the chat.
    const showModel = (label: string, why: string) => {
      if (!input.skimmer) input.onTool?.({ id: stepId, name: 'Model', target: `${label} · ${why}`, done: true, ok: true });
    };
    showModel(pick.label, pick.why);
    const attempt = (modelId: string) => run({
      ...input,
      prompt: input.prompt + note,
      ...(input.freshPrompt ? { freshPrompt: input.freshPrompt + note } : {}),
      session: { ...input.session, modelId, reasoningEffort: input.session?.reasoningEffort ?? pick.effort },
    });
    let model = pick.model;
    const refused = `${pick.label} isn’t available on this login`;
    const out = await attempt(model).catch((err) => {
      // Some plans lack the model Auto picked. Before any work is done, the login's own default takes the turn.
      const did = err as { toolEvents?: number; tokensUsed?: number; editVerification?: EditVerification } | null;
      if (input.signal?.aborted || did?.toolEvents || did?.tokensUsed || did?.editVerification
        || !/\bmodel is not supported\b/i.test(err instanceof Error ? err.message : String(err))) throw err;
      model = 'default';
      showModel(`${providerId === 'codex' ? 'Codex' : 'Claude Code'} default`, refused);
      return attempt(model);
    });
    if (model === 'default' && out.modelId && out.modelId !== 'default' && out.modelId !== AUTO_MODEL) {
      showModel(modelLabel(providerId, out.modelId), refused);
    }
    rememberThread(out.providerSessionId, pick.level);
    return { ...out, modelId: out.modelId && out.modelId !== AUTO_MODEL ? out.modelId : model };
  };
}

/**
 * Runs a turn on the agent's accounts in turn: when one is out of usage, the next login takes the same turn
 * (with the conversation handed over, since an agent thread only resumes under the login that made it).
 * Provider changes are handled separately by explicit selection or the opt-in takeover list.
 */
export function withAccounts(
  run: DesktopProviderRunner,
  defaultProviderId: string,
  order = accountOrder,
  anthropicKey: () => string | null = () => null,
): DesktopProviderRunner {
  return async (input) => {
    const agent = input.session?.providerId || defaultProviderId;
    input.signal?.throwIfAborted();
    // An explicit execution profile is pinned by the caller, including benchmark profiles.
    if (input.accountEnv || (agent !== 'codex' && agent !== 'claude-code' && agent !== 'gemini-cli')) return run(input);
    const accounts = order(agent, input.session?.providerSessionId ?? null);
    const model = input.session?.modelId;
    const pinned = model?.startsWith('login:');
    // A stored Anthropic key takes the turn only after every Claude login is out.
    const key = !pinned && agent === 'claude-code' ? quietly(anthropicKey) : null;
    const candidates = pinned
      ? accounts.filter(a => 'login:' + a.id === model)
      : [...accounts, ...(key ? [apiKeyAccount(key)] : [])];
    if (!candidates.length) throw new Error('Selected login unavailable. Choose a different account.');
    if (!pinned && candidates.length === 1) {
      // Remember a spent primary even if the user adds their second login after this failure.
      try {
        const out = await run(input);
        if (accountStatus(agent)[0]?.status !== 'ready') quietly(() => markGood(agent, candidates[0]!.id));
        return out;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!input.signal?.aborted && usageLimit(message).limited) {
          const now = Date.now();
          quietly(() => markOut(agent, candidates[0]!.id, now, undefined, resetTime(message, now)));
        }
        throw error;
      }
    }

    // A pinned login is an explicit retry. Automatic selection skips cooldowns even
    // when the last available login fails, and never retries the same profile twice.
    const cooling = new Map(accountStatus(agent).map(a => [a.id, a.retryAt]));
    let firstReset = Infinity;
    let lastErr: unknown = null;
    let previous = '';
    const thread = input.session?.providerSessionId ?? null;
    for (const [i, account] of candidates.entries()) {
      input.signal?.throwIfAborted();
      const until = cooling.get(account.id);
      if (!pinned && until && until > Date.now()) {
        firstReset = Math.min(firstReset, until);
        continue;
      }
      let fresh = Boolean(previous) || threadFromOtherAccount(thread, account.id, undefined, agent);
      if (previous || fresh) {
        input.onTool?.({
          id: `islx_account_${Date.now()}_${i}`,
          name: 'Account',
          target: `Switched to ${account.label}`,
          done: true,
          ok: true,
          output: `${previous || 'The original login is unavailable.'} Continuing with recent conversation history.`,
        });
      }
      // Hold the reply back until it is clearly not a limit notice: a failed attempt must leave no text behind.
      let held = '';
      let live = false;
      let charged = false;
      const onDelta = (d: string) => {
        if (live) return input.onDelta?.(d);
        held += d;
        if (held.length > 600 || !couldBeLoginNotice(held)) {
          live = true;
          input.onDelta?.(held);
        }
      };
      const onTool: typeof input.onTool = (t) => {
        if (!live) {
          live = true;
          if (held) input.onDelta?.(held);
        }
        input.onTool?.(t);
      };
      const attempt = () =>
        run({
          ...input,
          onDelta,
          onTool,
          onUsage: usage => {
            charged ||= Boolean(usage.input || usage.output || usage.cacheRead || usage.cacheWrite || usage.costUsd);
            input.onUsage?.(usage);
          },
          ...(fresh && input.freshPrompt ? { prompt: input.freshPrompt } : {}),
          session: {
            ...input.session,
            ...(pinned ? { modelId: 'default' } : {}),
            ...(fresh ? { providerSessionId: null, providerUsage: null } : {}),
          },
          accountEnv: accountEnv(agent, account),
        });
      try {
        let out;
        try {
          out = await attempt();
        } catch (err) {
          // A thread made under another login (SkimpCode forgets which after a restart): start fresh on this one.
          const attempted = err as {
            toolEvents?: number;
            tokensUsed?: number;
            editVerification?: EditVerification;
          } | null;
          if (
            !thread ||
            fresh ||
            live ||
            charged ||
            attempted?.toolEvents ||
            attempted?.tokensUsed ||
            attempted?.editVerification ||
            input.signal?.aborted ||
            !/no conversation found|no rollout found|(?:session|thread) .*not found/i.test(err instanceof Error ? err.message : String(err))
          ) {
            throw err;
          }
          fresh = true;
          held = '';
          out = await attempt();
        }
        if (!live && held) input.onDelta?.(held);
        quietly(() => markGood(agent, account.id, {
          thread: out.providerSessionId,
          tokens: out.tokensUsed,
          cached: out.cachedTokens,
        }));
        // A successful reply may spend the last available allowance.
        const resets = out.planUsage?.limits.filter(l => l.usedPercent >= 100)
          .map(l => Date.parse(l.resetsAt ?? '')).filter(t => t > Date.now()) ?? [];
        if (resets.length) quietly(() => markOut(agent, account.id, Date.now(), undefined, Math.max(...resets)));
        return out.planUsage ? { ...out, planUsage: { ...out.planUsage, accountId: account.id } } : out;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        // Replaying after tool execution or billable work can duplicate edits and charges.
        const attempted = err as {
          toolEvents?: number;
          tokensUsed?: number;
          editVerification?: EditVerification;
        } | null;
        input.signal?.throwIfAborted();
        if (usageLimit(message).limited) {
          const now = Date.now();
          const reset = resetTime(message, now);
          quietly(() => markOut(agent, account.id, now, undefined, reset));
          if (reset && reset > now) firstReset = Math.min(firstReset, reset);
          previous = account.label + ' reached its usage limit.';
          lastErr = err;
        } else if (/^Not (signed|logged) in/i.test(message)) {
          quietly(() => markSignedOut(agent, account.id));
          previous = account.label + ' is signed out.';
          lastErr ??= err;
        } else {
          throw err;
        }
        // Some adapters emit tools or text before throwing a plain Error without usage metadata.
        if (pinned || live || charged || attempted?.toolEvents || attempted?.tokensUsed || attempted?.editVerification) throw err;
      }
    }
    if (Number.isFinite(firstReset)) {
      throw new Error(`Usage limit reached on ${agent}. Next login retry at ${new Date(firstReset).toISOString()}`);
    }
    throw lastErr;
  };
}

// Stream ordinary replies immediately while buffering possible split CLI notices.
const NOTICE_STARTS = ['you', 'claude ai', 'usage limit', 'weekly limit', 'rate limit', 'quota exceeded',
  'out of usage credits', 'resource_exhausted', 'insufficient_quota', 'error:', 'not logged in',
  'not signed in', 'please run', 'failed to authenticate', 'oauth token', 'authentication required'];
function couldBeLoginNotice(text: string): boolean {
  const start = text.trimStart().toLowerCase();
  return /^\d/.test(start) || NOTICE_STARTS.some(s => s.startsWith(start) || start.startsWith(s));
}

/**
 * Chat widgets (src/workspace-product/v4/chat-widgets.tsx): agents may place small trusted UI in a reply.
 * Kept short; renderers accept plain JSON only, so nothing here can run code.
 */
export const WIDGET_PROTOCOL = [
  'This workspace draws inline widgets in your replies. Whenever the content is numbers, a comparison, status, a plan or a question, show it as a widget instead of prose:',
  'add a fenced block with language `widget` holding ONE JSON object, e.g.',
  '```widget',
  '{"type":"metric","title":"Build health","items":[{"label":"Tests","value":"142","delta":"+12","trend":[3,5,4,8]}]}',
  '```',
  'Types: metric{items[label,value,delta?,hint?,trend?]} | chart{kind:"bar"|"stacked"|"line"|"area"|"hbar"|"donut"|"heatmap",labels[],series[{name,values[]}],unit?,goal?{label,value}} | chart{kind:"gauge",value,max,unit?,note?} |',
  'table{columns[],rows[[]]} | kanban{columns[{title,cards[{title,meta?,tone?}]}]} | checklist{items[{text,done}]} |',
  'steps{steps[{label,status:"done"|"active"|"todo"|"failed",detail?}]} | agenda{events[{time,title,meta?}]} |',
  'compare{options[{title,pros[],cons[],pick?}]} | choices{question,options[label|{label,detail,pick?}],multi?} or choices{questions[{question,options,multi?}]} (pick marks your recommendation) | callout{tone:"info"|"ok"|"warn"|"bad",body} | kv{fields[{label,value}]} |',
  'commands{cwd?,items[{cmd,note?}]} (commands for the user to run; each gets a copy button) | diff{path,lines["+added","-removed"," context"]} |',
  'files{items[{path,status?:"added"|"modified"|"deleted"|"renamed",add?,del?,note?}]} |',
  'live SkimpCode data (no fields needed): assurance | changes | economics | receipt. All types accept optional title. tone: ok|warn|bad|info.',
  'Never ask the user a question in plain text: end the turn with a choices widget. Give every question exactly two different options, each with a short detail saying what it leads to. Lead with the one you recommend and give it pick:true. The user can also type their own answer. Their selection arrives in the next turn.',
  'Markdown tables are drawn as sortable tables too. Use at most a few widgets, only real data, valid JSON, no HTML.',
].join('\n');

/**
 * How agent CLIs (Claude Code, Codex, Gemini) should work and talk here: a sentence at a time while they work, since the
 * chat is all the user sees, and the outcome first at the end. Rides on every turn: keep it short.
 */
export const CHAT_PROTOCOL = [
  'Before your first tool call, say in one short sentence what you are about to do. While you work, write one short sentence only when you find something that matters or change direction. The app shows your steps, so do not announce each one, repeat a plan or fill in ("Let me check", "Great").',
  'Start on the work at once. Do what was asked with the fewest steps that do it well, and run the narrowest check that proves it instead of the whole suite.',
  'Make independent reads and searches together, as parallel calls in one turn.',
  'Change files with your edit tool, not shell redirects, sed or heredocs, so each change shows as a diff the user can review.',
  'Write when the work is done and checked, or when you need a decision only the user can make. Open with the outcome in one line, in plain words, then only what the user needs to know: usually under 100 words. Leave out the debugging trail unless asked.',
].join('\n');

/**
 * Who answers a Claude turn's permission prompts. `claude -p` has no one to ask, so without this every command its
 * permission mode would prompt for (`npm test`, …) is refused as "requires approval", and project
 * `.claude/settings.json` allow lists don't help: Claude Code ignores them in a folder never trusted interactively.
 */
export const CLAUDE_PERMISSION_PROMPT_TOOL = 'mcp__islx__islx_approve';

/** The SkimpCode tools an agent gets in every turn (packages/islx-mcp). Each one's schema rides on every model call. */
export const ISLX_AGENT_TOOLS = [
  'islx_resolve',
  'islx_execute',
  'islx_exo_skill_run',
  'islx_vibecheck_audit',
  'islx_multimodal_witness',
];

export const ISLX_TOOLS_PROTOCOL = [
  'SkimpCode tools (MCP server `islx`) report execution evidence. Claim verified reuse only when verifiedReuse is true.',
  'islx_resolve, then islx_execute: a verified capability for a well-defined task. islx_exo_skill_run: exo.repo_deep_assurance (code graph, routes,',
  'security, release readiness), exo.portfolio_growth_intelligence, exo.witnessed_ui_verification,',
  'exo.drift_recovery_and_resynthesize. islx_vibecheck_audit: repository audit. islx_multimodal_witness: simulated observations only, never evidence of a live page.',
].join('\n');

/** ISLX, ISL and ShipGate belong to Skimmer (owner). Other agents keep only the app's own tools below. */
function isSkimmerTurn(input: DesktopProviderTurnInput, providerId: string): boolean {
  return input.skimmer ?? (providerId === 'skimmer' || providerId === 'bloody-skimmer');
}

/** Tools of the app itself, not ISLX: permission prompts, the browser and Create. Any agent may have them. */
const DESKTOP_BRIDGE_TOOLS = new Set(['islx_approve', 'islx_browser', 'islx_create', 'islx_app', 'islx_check']);

/** What an agent other than Skimmer gets: the app's tools (`islx_approve` only for Claude, which is the one that asks), or none. */
function stripIslxTools(server: IslxToolsServer | null, providerId: string): IslxToolsServer | null {
  if (!server?.env.ISLX_BROWSER_BRIDGE) return null;
  const claude = providerId === 'claude-code' || providerId === 'claude';
  const kept = (server.env.ISLX_MCP_TOOLS ?? '')
    .split(',')
    .filter((name) => DESKTOP_BRIDGE_TOOLS.has(name) && (claude || name !== 'islx_approve'));
  return kept.length ? { ...server, env: { ...server.env, ISLX_MCP_TOOLS: kept.join(',') } } : null;
}

const BRIDGE_PROTOCOL: Readonly<Record<string, string>> = {
  islx_browser: 'islx_browser: open, read, screenshot, point, circle, highlight, click, scroll and go back in the browser in the SkimpCode app, which the user watches. After changing UI, open the dev server and screenshot it to check your work.',
  islx_app: 'islx_app: inspect the running build or a UI element, or point, circle or highlight by selector or x/y with user approval.',
  islx_check: "islx_check: call it when you finish changing code. SkimpCode runs the project's own checks on a copy, with and without your changes. Fix what they say you broke and check again. Never call work checked that did not pass.",
  islx_test_app: 'islx_test_app: SkimpCode starts the app, opens its pages in a hidden browser and lists what broke: pages that do not load, errors, failed requests, broken links. Use it after changing an app with pages, and before you say it works. It does not click or type.',
  islx_create: 'islx_create: make an image, logo, video, song, voice-over, document, website or slide deck; results land on the SkimpCode Create board.',
};

/** For Skimmer only: the bridge leaves the rules out when another agent asks for a check. */
const RULES_PROTOCOL = '';

/** Protocol lines only for the tools this turn really has. */
export function islxToolsProtocol(server: IslxToolsServer): string {
  const names = server.env.ISLX_MCP_TOOLS?.split(',').filter(Boolean) ?? [];
  return [
    ...(!names.length || ISLX_AGENT_TOOLS.some((name) => names.includes(name)) ? [ISLX_TOOLS_PROTOCOL] : []),
    ...(server.env.ISLX_BROWSER_BRIDGE ? Object.keys(BRIDGE_PROTOCOL).filter((name) => names.includes(name)).map((name) => BRIDGE_PROTOCOL[name]!) : []),
    ...(server.provesRules && names.includes('islx_check') ? [RULES_PROTOCOL] : []),
  ].join('\n');
}

export interface IslxToolsServer {
  /** Its checks prove the rules above functions too. */
  readonly provesRules?: true;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** How an agent starts the SkimpCode MCP server for a workspace, or null when this install has none. */
export function islxToolsServer(
  engineRoot: string,
  workspaceRoot: string,
  stateDir: string,
  browser: BrowserBridgeAddress | null = null,
): IslxToolsServer | null {
  const bin = join(engineRoot, 'packages', 'islx-mcp', 'bin', 'islx-mcp.mjs');
  if (!existsSync(bin)) return null;
  const root = existsSync(workspaceRoot) ? realpathSync(workspaceRoot) : resolve(workspaceRoot);
  const scopedState = join(stateDir, 'workspaces', createHash('sha256').update(root).digest('hex'));
  // islx_approve answers Claude Code's permission prompts (CLAUDE_PERMISSION_PROMPT_TOOL); it needs the app to ask in.
  const tools = browser
    ? [
        ...ISLX_AGENT_TOOLS,
        'islx_browser',
        'islx_create',
        'islx_app',
        'islx_check',
        'islx_test_app',
        'islx_approve',
      ]
    : ISLX_AGENT_TOOLS;
  return {
    // Electron runs as plain Node with ELECTRON_RUN_AS_NODE, packaged or not.
    command: process.execPath,
    args: [bin, '--workspace', workspaceRoot, '--state-dir', scopedState],
    env: {
      ELECTRON_RUN_AS_NODE: '1',
      ISLX_MCP_TOOLS: tools.join(','),
      ...(browser ? { ISLX_BROWSER_BRIDGE: browser.url, ISLX_BROWSER_TOKEN: browser.token } : {}),
    },
    ...(browser?.skim ? { provesRules: true as const } : {}),
  };
}

interface EditVerification {
  readonly ok: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly paths: readonly string[];
  readonly targets: readonly { path: string; beforeSha256: string | null; afterSha256: string | null }[];
  readonly checks: number;
  readonly rejected: number;
  readonly repaired: number;
  readonly rejectionCodes: readonly string[];
  readonly regressions?: readonly { rejection: number; tests: number; failed: number }[];
  readonly unconfirmed: boolean;
  readonly pending: number;
  readonly localPolls: number;
  readonly proofs?: readonly {
    path: string;
    contract: string;
    sourceHash: string;
    contractHash: string;
    wasmHash: string;
    scope: 'ISLX_PROGRAM_IR';
    tier: 'PROVEN_DUAL_SMT';
    obligations: number;
    independentTests: number;
    expressionParityTests: number;
  }[];
  readonly changed: boolean;
  readonly diagnostics?: readonly { path: string; code: number; line: number; column: number }[];
}

interface EditHook {
  command: string;
  env: Readonly<Record<string, string>>;
  check(call: HookCall): Promise<string | null>;
  finish(): EditVerification;
  /** Full paths of edits refused for where they go; the CLI never wrote them. */
  declined(): readonly string[];
  release(): void;
}

const editHookModuleCache = new Map<string, Promise<Record<string, any>>>();

// The relay observes edits directly. CLI prose, tool summaries and model claims
// cannot clear a refusal. The child still owns its permission checks and writes.
async function checkedNativeTurn(
  server: IslxToolsServer | null,
  root: string,
  input: DesktopProviderTurnInput,
  modelId: string,
  run: (
    hook: EditHook | null,
    signal: AbortSignal | undefined,
    observe: (path: unknown) => void,
  ) => Promise<DesktopProviderTurnOutput>,
): Promise<DesktopProviderTurnOutput> {
  if (!server || process.platform === 'win32') return run(null, input.signal, () => {});
  const file = resolve(dirname(server.args[0]!), '../../workspace-host/src/edit-hook.mjs');
  if (!existsSync(file)) return run(null, input.signal, () => {});

  const href = pathToFileURL(file).href;
  let bridgePromise = editHookModuleCache.get(href);
  if (!bridgePromise) {
    bridgePromise = import(/* @vite-ignore */ href).catch((err) => {
      editHookModuleCache.delete(href);
      throw err;
    });
    editHookModuleCache.set(href, bridgePromise);
  }
  const bridge = await bridgePromise;
  const limit = new AbortController();
  const hook: EditHook = await bridge.acquireEditHook(root, undefined, (code: string) => limit.abort(code));
  const signal = input.signal ? AbortSignal.any([input.signal, limit.signal]) : limit.signal;
  try {
    signal.throwIfAborted();
    // Use the original events, never the truncated labels shown in the UI.
    // Missing or untrusted CLI hooks must not produce a success receipt.
    const physicalRoot = existsSync(root) ? realpathSync(root) : resolve(root);
    const observed = new Set<string>();
    const observe = (path: unknown) => {
      observed.add(typeof path === 'string' && path.length ? resolve(root, path) : '');
    };
    const attempt = await run(hook, signal, observe).then(
      (out) => ({ out, error: null }),
      (error: unknown) => ({ out: null, error }),
    );
    let report = hook.finish();
    const covered = new Set([
      ...report.paths.flatMap((path) => [resolve(root, path), resolve(physicalRoot, path)]),
      ...hook.declined().flatMap((path) => [path, resolve(root, relative(physicalRoot, path))]),
    ]);
    if ([...observed].some((path) => !covered.has(path))) {
      report = {
        ...report,
        ok: false,
        unconfirmed: true,
        code: 'NATIVE_EDIT_UNVERIFIED',
        reason: 'The CLI reported an edit without a matching workspace check. Review the files and hook configuration.',
      };
    }
    if (report.checks || !report.ok) {
      input.onTool?.({
        id: 'islx_edit_check_' + Date.now(),
        name: 'Edit verification',
        done: true,
        ok: report.ok,
        target: report.paths.join(', ').slice(0, 180),
        summary: report.ok ? 'Checked edits matched disk' : report.code,
        output: [
          report.reason,
          `${report.checks} checks, ${report.rejected} rejected, ${report.repaired} repaired, ${report.pending} pending, ${report.localPolls} local polls.`,
          ...(report.regressions ?? []).map(
            (r) =>
              `Rejected edit ${r.rejection} failed ${r.failed} of ${r.tests} existing examples. The original passed all ${r.tests}.`,
          ),
          ...(report.diagnostics ?? []).map((d) => `${d.path}(${d.line},${d.column}) TS${d.code}`),
        ]
          .filter(Boolean)
          .join('\n'),
      });
    }
    if (!report.ok && !input.signal?.aborted) {
      const usage = (attempt.out ?? attempt.error) as Partial<DesktopProviderTurnOutput> | null;
      throw Object.assign(new Error(report.reason || 'Native edit verification failed.'), {
        code: report.code || 'NATIVE_EDIT_UNVERIFIED',
        editVerification: report,
        modelId,
        modelInvoked: true,
        tokensUsed: usage?.tokensUsed,
        cachedTokens: usage?.cachedTokens,
        usage: usage?.usage,
      });
    }
    if (!attempt.out) throw attempt.error;
    return report.checks ? { ...attempt.out, editVerification: report } : attempt.out;
  } finally {
    hook.release();
  }
}

/** `-c` overrides that hand Codex the SkimpCode server (TOML strings and arrays of them read like JSON). */
export function codexIslxConfig(server: IslxToolsServer | null): string[] {
  if (!server) return [];
  const env = Object.entries(server.env)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(', ');
  return [
    '-c',
    `mcp_servers.islx.command=${JSON.stringify(server.command)}`,
    '-c',
    `mcp_servers.islx.args=${JSON.stringify(server.args)}`,
    '-c',
    `mcp_servers.islx.env={${env}}`,
    // With approval_policy="never", Codex refuses any MCP tool not marked read-only ("requires approval").
    // SkimpCode's tools gate themselves (refusals in the browser and computer-use paths), so Codex need not prompt.
    '-c',
    'mcp_servers.islx.default_tools_approval_mode="approve"',
  ];
}

/** SkimpCode's tools as OpenAI-style function tools, for providers reached over HTTP rather than as a CLI with MCP. */
export interface IslxToolSession {
  readonly tools: readonly {
    type: 'function';
    function: { name: string; description?: string; parameters: unknown };
  }[];
  call(name: string, args: string): Promise<{ text: string; ok: boolean }>;
  close(): void;
}

/** Claude Code's `--mcp-config` with SkimpCode's server plus the user's enabled ones, and the tools it may use unprompted. */
export function claudeMcpArgs(
  islx: IslxToolsServer | null,
  user: { config: Record<string, unknown>; allowed: string[] },
): string[] {
  const servers = {
    ...(islx ? { islx: { command: islx.command, args: islx.args, env: islx.env } } : {}),
    ...user.config,
  };
  const allowed = [...(islx ? ['mcp__islx'] : []), ...user.allowed];
  return Object.keys(servers).length
    ? ['--mcp-config', JSON.stringify({ mcpServers: servers }), '--allowedTools', allowed.join(',')]
    : [];
}

/** SkimpCode's tools plus the user's stdio MCP servers as one function-tool set; user tools are named `<server>__<tool>`. */
export async function openTurnTools(
  islx: IslxToolsServer | null,
  user: readonly { name: string; command: string; args?: readonly string[]; env?: Readonly<Record<string, string>> }[],
  cwd: string,
  onTool?: (tool: AgentToolStep) => void,
): Promise<IslxToolSession | null> {
  const open = async (server: IslxToolsServer, prefix: string, name: string) => {
    const t = await quietlyAsync(() => openIslxTools(server, cwd));
    if (t) return { prefix, t };
    onTool?.({ id: `islx_server_${randomUUID()}`, name: 'Tool server', target: `${name} did not start, so this reply goes on without its tools`, done: true, ok: false });
    return null;
  };
  const opened = await Promise.all([
    islx ? open(islx, '', 'SkimpCode tools') : null,
    ...user.map((s) => open({ command: s.command, args: s.args ?? [], env: s.env ?? {} }, `${s.name}__`, s.name)),
  ]);
  const live = opened.filter((o): o is { prefix: string; t: IslxToolSession } => Boolean(o));
  if (!live.length) return null;
  const route = new Map<string, { t: IslxToolSession; name: string }>();
  const tools = live.flatMap(({ prefix, t }) =>
    t.tools.map((tool) => {
      const name = `${prefix}${tool.function.name}`.replace(/[^\w-]/g, '_').slice(0, 64);
      route.set(name, { t, name: tool.function.name });
      return { ...tool, function: { ...tool.function, name } };
    }),
  );
  return {
    tools,
    call: (name, args) => {
      const r = route.get(name);
      return r ? r.t.call(r.name, args) : Promise.resolve({ text: `Error: no tool named ${name}.`, ok: false });
    },
    close: () => {
      for (const { t } of live) quietly(() => t.close());
    },
  };
}

// A resolver miss is a useful lookup result. An authority veto, a missing
// execution receipt or a failed operation must stop the hosted turn.
const RESOLUTION_MISSES = new Set([
  'NO_CAPABILITY_CANDIDATE',
  'NO_MATCHING_VERSION',
  'LOW_CONFIDENCE_ABSTENTION',
  'AMBIGUOUS_CONTRASTIVE_MARGIN',
  'UNEXPLAINED_REQUEST_TERMS',
  'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
  'MISSING_REQUIRED_TYPED_INPUT',
  'INPUT_SORT_MISMATCH',
  'INPUT_DIMENSION_MISMATCH',
  'INPUT_UNIT_MISMATCH',
]);

function acceptedToolResult(
  name: string,
  input: Record<string, unknown>,
  result: Record<string, any> | undefined,
): boolean {
  const evidence = result?.structuredContent;
  if (result?.isError || !evidence || typeof evidence !== 'object' || evidence.pending) return false;
  if (name === 'islx_resolve') {
    if (evidence.ok === false) {
      return (
        ['ABSTAIN', 'CANDIDATES'].includes(evidence.decision) &&
        RESOLUTION_MISSES.has(evidence.abstainCode ?? evidence.code)
      );
    }
    return evidence.ok === true && ['RESOLVE_CAPABILITY', 'RESOLVE_PIPELINE'].includes(evidence.decision);
  }
  if (evidence.ok !== true) return false;
  if (name === 'islx_execute') {
    // The first-party MCP server verifies the signer, arguments, output and
    // fresh state target. Require its check for this receipt, never its prose.
    const { receipt, receiptVerification: check } = evidence;
    const core = receipt?.core;
    return (
      evidence.verifiedReuse === true &&
      evidence.status === 'EXECUTED' &&
      check?.valid === true &&
      !!check.coreSha256 &&
      check.coreSha256 === receipt?.coreSha256 &&
      !!receipt.receiptId &&
      receipt.receiptId === core?.receiptId &&
      core.ok === true &&
      core.status === evidence.status &&
      !!core.capabilityId &&
      (!input.capabilityId || core.capabilityId === input.capabilityId)
    );
  }
  if (name === 'islx_exo_skill_run' && (input.action === 'list' || (!input.action && !input.skillIdOrIntent))) {
    return Array.isArray(evidence.skills);
  }
  if (name === 'islx_exo_skill_run' || name === 'islx_vibecheck_audit') {
    return evidence.status === 'EXECUTED' && !!evidence.executionHash;
  }
  if (name === 'islx_multimodal_witness') {
    return (
      evidence.simulated === true &&
      !!evidence.witnessReceipt &&
      (evidence.witnessVerification?.valid ?? evidence.witnessVerification?.ok) === true
    );
  }
  return true;
}

/** Files a turn is known to touch: the ones looked up for it and the ones the user attached. */
function touchedFiles(input: DesktopProviderTurnInput): string[] {
  const attached = (input.session as { contextReferences?: readonly string[] } | undefined)?.contextReferences ?? [];
  return [...(input.inspectedSnippets ?? []).map((s) => s.relPath), ...attached].filter((p): p is string => typeof p === 'string' && p.length > 0);
}

/** Starts the SkimpCode MCP server for one turn and lists its tools; null when it doesn't answer. */
export async function openIslxTools(server: IslxToolsServer, cwd: string): Promise<IslxToolSession | null> {
  const child = spawnTree(server.command, server.args, {
    cwd,
    env: { ...process.env, ...server.env },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  const pending = new Map<number, (msg: Record<string, any>) => void>();
  let closed = false;
  const fail = (message: string) => {
    for (const answer of pending.values()) answer({ error: { message } });
    pending.clear();
  };
  child.on('error', (err) => fail(err.message));
  child.on('exit', () => fail('SkimpCode tools stopped'));
  child.stdin.on('error', () => undefined);
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    for (let nl = buf.indexOf('\n'); nl >= 0; nl = buf.indexOf('\n')) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      const msg = quietly(() => (line.startsWith('{') ? (JSON.parse(line) as Record<string, any>) : null));
      if (msg && pending.has(msg.id)) {
        pending.get(msg.id)?.(msg);
        pending.delete(msg.id);
      }
    }
  });
  let nextId = 1;
  const rpc = (method: string, params: unknown, ms: number) =>
    new Promise<Record<string, any>>((answer) => {
      if (closed || !child.stdin.writable || child.stdin.destroyed) {
        answer({ error: { message: 'MCP server stdin closed' } });
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        answer({ error: { message: `${method} took longer than ${ms / 1000}s` } });
      }, ms);
      timer.unref();
      pending.set(id, (msg) => {
        clearTimeout(timer);
        answer(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const close = () => {
    if (closed) return;
    closed = true;
    fail('closed');
    quietly(() => child.stdin.end());
    void stopTree(child);
  };
  const init = await rpc(
    'initialize',
    { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'islx-workspace', version: '1' } },
    15_000,
  );
  const listed = init.error ? null : await rpc('tools/list', {}, 15_000);
  const defs = Array.isArray(listed?.result?.tools)
    ? (listed.result.tools as { name: string; description?: string; inputSchema?: unknown }[])
    : [];
  if (!defs.length) {
    close();
    return null;
  }
  return {
    tools: defs.map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: t.description, parameters: t.inputSchema ?? { type: 'object', properties: {} } },
    })),
    async call(name, args) {
      const input = quietly(() => JSON.parse(args || '{}') as unknown);
      if (!input || typeof input !== 'object') {
        return { text: `Error: the arguments for ${name} were not a JSON object.`, ok: false };
      }
      const out = await rpc('tools/call', { name, arguments: input }, 120_000);
      if (out.error) return { text: `Error: ${String(out.error.message ?? 'the tool failed')}`, ok: false };
      const ok = acceptedToolResult(name, input as Record<string, unknown>, out.result);
      const text = clipToolOutput(out.result?.content) ?? '(no output)';
      return { text: ok ? text : 'Failed or unverified tool result. ' + text, ok };
    },
    close,
  };
}

/** Model calls per turn that may use tools; the call after them must answer. */
const TOOL_ROUNDS = 6;
const MAX_TOOLS_PER_ROUND = 8;
const MAX_TOOLS_PER_TURN = 24;
const HOSTED_TURN_MS = 180_000;

/**
 * Chat-completions APIs a workspace turn can use, with where their keys live. `agentBase` is a Responses API
 * Codex can drive as a custom provider: the model then gets Codex's agent (files, commands, sandbox) instead of chat only.
 */
const GOOGLE_OPENAI_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

const HOSTED_APIS: Record<string, { endpoint: string; agentBase?: string }> = {
  // ponytail: Cerebras stays chat-only until its Responses API is confirmed; add agentBase when it is.
  cerebras: { endpoint: 'https://api.cerebras.ai/v1/chat/completions' },
  // ponytail: Grok chat-only like Cerebras; add agentBase once Codex is proven on xAI's Responses API.
  grok: { endpoint: 'https://api.grok.com/v1/chat/completions' },
  openrouter: { endpoint: 'https://openrouter.ai/api/v1/chat/completions', agentBase: 'https://openrouter.ai/api/v1' },
  google: { endpoint: GOOGLE_OPENAI_ENDPOINT },
  tokenpass: { endpoint: 'https://ai-gateway.vercel.sh/v1/chat/completions' },
  groq: { endpoint: 'https://api.groq.com/openai/v1/chat/completions' },
  fireworks: { endpoint: 'https://api.fireworks.ai/inference/v1/chat/completions' },
  together: { endpoint: 'https://api.together.xyz/v1/chat/completions' },
  deepseek: { endpoint: 'https://api.deepseek.com/chat/completions' },
  openai: { endpoint: 'https://api.openai.com/v1/chat/completions' },
  anthropic: { endpoint: 'https://api.anthropic.com/v1/chat/completions' },
};

const FREE_OPENROUTER_MODEL = 'z-ai/glm-5.3:free';


/** How a provider is named in errors people read. */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  skimmer: AGENT_NAME,
  'bloody-skimmer': 'Bloody SKIM1.0',
  'claude-code': 'Claude Code',
  codex: 'Codex',
  'gemini-cli': 'Antigravity',
  google: 'Gemini API',
  tokenpass: 'Vercel Token Pass',
  groq: 'Groq',
  fireworks: 'Fireworks',
  together: 'Together AI',
  deepseek: 'DeepSeek',
  openai: 'OpenAI API',
  anthropic: 'Anthropic API',
  cursor: 'Cursor',
  opencode: 'OpenCode',
};
/** What people call a provider; the messages below are read in the conversation. */
const providerName = (id: string): string => PROVIDER_NAMES[id] ?? pickerProviders.find((p) => p.id === id)?.label ?? id;

/** The message for a spent Antigravity limit (5-hour or weekly) on this model's group, or null. */
export function agyLimitSpent(usage: PlanUsage | null, modelId: string): string | null {
  const limit = usage?.limits.find((l) => l.usedPercent >= 100);
  if (!limit) return null;
  const at = limit.resetsAt ? new Date(limit.resetsAt) : null;
  const ok = at && Number.isFinite(at.getTime());
  const day = ok && at.toDateString() !== new Date().toDateString()
    ? ` on ${at.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}`
    : '';
  const when = ok ? `, resets ${at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s+/g, ' ')}${day}` : '';
  // Worded like the CLIs' own limit errors so shared/agent-runtime/limits.mjs hands the turn on.
  return `Usage limit reached on gemini-cli: Antigravity's ${limit.id === 'primary' ? '5-hour' : 'weekly'} limit for ${modelId} is used up${when}. Pick a Claude or GPT model in Antigravity, or another provider.`;
}

/** Builds headless `agy` (Antigravity CLI) arguments for one SkimpCode turn. */
export function agyTurnArgs(opts: {
  readonly prompt: string;
  readonly modelId?: string | null;
  readonly effort?: string | null;
  readonly planning?: boolean;
  readonly resume?: string | null;
}): string[] {
  const args = ['-p', opts.prompt, '--output-format', 'stream-json', '--mode', opts.planning ? 'plan' : 'accept-edits'];
  if (opts.resume) args.push('--conversation', opts.resume);
  const model = opts.modelId?.trim();
  if (model && model !== 'default' && model !== 'auto') args.push('--model', model);
  const rawEffort = opts.effort?.trim().toLowerCase();
  let mappedEffort = rawEffort === 'minimal' ? 'low' : rawEffort === 'ultra' || rawEffort === 'max' ? 'xhigh' : rawEffort;
  if (mappedEffort === 'xhigh' && model && /(?:carbon|claude)/i.test(model)) mappedEffort = 'high';
  if (mappedEffort && ['low', 'medium', 'high', 'xhigh'].includes(mappedEffort) && !(model && /orchestrator/i.test(model))) {
    args.push('--effort', mappedEffort);
  }
  return args;
}

/** Gemini CLI's admin-managed settings, which SkimpCode leaves in force: https://github.com/google-gemini/gemini-cli (docs/get-started/configuration.md). */
const GEMINI_SYSTEM_SETTINGS =
  process.platform === 'darwin'
    ? '/Library/Application Support/GeminiCli/settings.json'
    : process.platform === 'win32'
      ? 'C:\\ProgramData\\gemini-cli\\settings.json'
      : '/etc/gemini-cli/settings.json';

/**
 * A Gemini CLI system-defaults file that adds the SkimpCode server, kept in SkimpCode's state folder (never the worktree).
 * Defaults are Gemini's lowest settings layer: the user's own and any admin's settings still win.
 * Returns null where an admin manages Gemini's settings, so the turn runs as their policy allows.
 */
export function geminiIslxDefaults(
  server: IslxToolsServer,
  stateDir: string,
  workspaceRoot: string,
  systemSettings = GEMINI_SYSTEM_SETTINGS,
): string | null {
  if (existsSync(systemSettings)) return null;
  const dir = join(stateDir, 'agent-tools', 'gemini');
  // Concurrent chats in the same checkout must not overwrite one another's MCP credentials.
  const scope = JSON.stringify([workspaceRoot, server.env.ISLX_BROWSER_BRIDGE]);
  const file = join(dir, `${createHash('sha256').update(scope).digest('hex').slice(0, 16)}.json`);
  // trust: its tools run without a prompt no one could answer in -p mode; they apply their own refusals.
  const body = JSON.stringify(
    { mcpServers: { islx: { command: server.command, args: server.args, env: server.env, trust: true } } },
    null,
    2,
  );
  return quietly(() => {
    mkdirSync(dir, { recursive: true });
    if (!existsSync(file) || readFileSync(file, 'utf8') !== body) {
      writeAtomic0600(file, body);
    }
    return file;
  });
}

/** Formats an HTTP error from a hosted API including body error message and Retry-After reset hint for PlanTakeover. */
export async function formatHostedHttpError(label: string, response: Response): Promise<string> {
  const status = response.status;
  let detail = '';
  try {
    const text = await response.text();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: { message?: unknown }; message?: unknown };
        detail = String(parsed?.error?.message ?? parsed?.message ?? text).replace(/\s+/g, ' ').trim().slice(0, 200);
      } catch {
        detail = text.replace(/\s+/g, ' ').trim().slice(0, 200);
      }
    }
  } catch {
    // ignore body read failures
  }
  let retryHint = '';
  const retryAfter = response.headers?.get('retry-after')?.trim() ?? '';
  if (retryAfter && (status === 429 || status === 402)) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs > 0) {
      const mins = Math.max(1, Math.ceil(secs / 60));
      retryHint = ` Try again in ${mins}m.`;
    } else {
      const parsedMs = Date.parse(retryAfter);
      if (Number.isFinite(parsedMs) && parsedMs > Date.now()) {
        retryHint = ` Next login retry at ${new Date(parsedMs).toISOString()}.`;
      }
    }
  }
  return `${label} HTTP ${status}${detail ? `: ${detail}` : ''}${retryHint}`;
}

async function streamOpenAiCompatibleSse(opts: {
  endpoint: string;
  apiKey: string;
  providerId: string;
  modelId: string;
  reasoningEffort?: string | null;
  prompt: string;
  request?: string;
  system?: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  tools?: IslxToolSession | null;
  onTool?: (tool: AgentToolStep) => void;
  onUsage?: (usage: TurnTokenUsage) => void;
}): Promise<DesktopProviderTurnOutput> {
  const messages: Record<string, unknown>[] = [
    ...(opts.system ? [{ role: 'system', content: opts.system }] : []),
    { role: 'user', content: opts.prompt },
  ];
  let text = '';
  let tokensUsed = 0;
  let sse: TurnTokenUsage = {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    costUsd: null,
    contextTokens: null,
    contextWindow: null,
    calls: 0,
  };
  const toolIds = new Set<string>();
  const catalog = opts.tools && hostedTools(opts.tools.tools, opts.request ?? opts.prompt);
  const delta = toolDeltas();
  const deadline = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, deadline.signal]) : deadline.signal;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let finishedCalls = 0;
  let attemptedCalls = 0;

  const object = (value: unknown): value is Record<string, any> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  const fail = (reason: string) => new Error(`${providerName(opts.providerId)} stream: ${reason}`);
  const stop = () => {
    void reader?.cancel().catch(() => {});
    opts.tools?.close();
  };
  const timer = setTimeout(() => deadline.abort(fail('turn timed out')), HOSTED_TURN_MS);
  timer.unref();
  signal.addEventListener('abort', stop, { once: true });

  // Validate the subset of JSON Schema used by the desktop's advertised MCP tools.
  function matches(value: unknown, schema: unknown): boolean {
    if (!object(schema)) return false;
    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
    if (schema.type === 'array') {
      return Array.isArray(value) && (!schema.items || value.every((v) => matches(v, schema.items)));
    }
    if (schema.type === 'integer') return Number.isInteger(value);
    if (schema.type === 'number') return Number.isFinite(value);
    if (schema.type !== 'object') return typeof value === schema.type;
    if (!object(value) || schema.required?.some((k: string) => !Object.hasOwn(value, k))) return false;
    const props = schema.properties ?? {};
    return Object.entries(value).every(([key, item]) =>
      Object.hasOwn(props, key) ? matches(item, props[key]) : schema.additionalProperties !== false,
    );
  }

  async function runRound(round: number): Promise<boolean> {
    signal.throwIfAborted();
    const tools = catalog && round < TOOL_ROUNDS ? catalog.list(round === TOOL_ROUNDS - 1) : null;
    attemptedCalls++;
    const response = await fetch(opts.endpoint, {
      method: 'POST',
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${opts.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: opts.modelId,
        ...(opts.reasoningEffort
          ? {
              reasoning_effort:
                ({ minimal: 'low', xhigh: 'high', max: 'high', ultra: 'high' } as Record<string, string>)[
                  opts.reasoningEffort
                ] ?? opts.reasoningEffort,
            }
          : {}),
        stream: true,
        stream_options: { include_usage: true },
        messages,
        ...(tools ? { tools } : {}),
      }),
      signal,
    });

    signal.throwIfAborted();
    if (!response.ok || !response.body) {
      throw new Error(await formatHostedHttpError(providerName(opts.providerId), response));
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let buffer = '';
    let said = '';
    let done = false;
    let finish: 'stop' | 'tool_calls' | undefined;
    const calls = new Map<number, { id: string; name: string; arguments: string }>();

    // Usage snapshots replace previous snapshots for this call, even when repeated.
    const prior = sse;
    const priorTokens = tokensUsed;
    function meter(u: Record<string, any>) {
      const count = (n: unknown): number => (typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0);
      const prompt = count(u.prompt_tokens);
      const output = count(u.completion_tokens);
      const cached = Math.min(prompt, count(u.prompt_tokens_details?.cached_tokens));
      tokensUsed = priorTokens + (count(u.total_tokens) || prompt + output);
      const priced = Number.isFinite(u.cost) && u.cost >= 0 && (round === 0 || prior.costUsd !== null);
      sse = {
        ...prior,
        input: prior.input + prompt - cached,
        cacheRead: prior.cacheRead + cached,
        output: prior.output + output,
        costUsd: priced ? (prior.costUsd ?? 0) + u.cost : null,
        contextTokens: Math.max(prior.contextTokens ?? 0, prompt) || null,
        calls: round + 1,
      };
      opts.onUsage?.(sse);
    }

    function consume(payload: string) {
      if (done) throw fail('data after completion');
      if (payload === '[DONE]') {
        done = true;
        return;
      }
      const frame: unknown = quietly(() => JSON.parse(payload));
      if (!object(frame)) throw fail('malformed data');
      if (object(frame.usage)) meter(frame.usage);
      if (frame.error != null) {
        const errDetail = typeof frame.error?.message === 'string' ? frame.error.message.slice(0, 200) : 'provider reported an error';
        throw fail(errDetail);
      }
      if (frame.choices == null && object(frame.usage)) return;
      if (!Array.isArray(frame.choices) || frame.choices.length > 1) throw fail('invalid choices');
      if (!frame.choices.length) return;
      const choice = frame.choices[0];
      if (!object(choice) || choice.error != null || (choice.index != null && choice.index !== 0)) {
        throw fail('invalid or failed choice');
      }

      const deltaChunk = choice.delta;
      if (deltaChunk != null) {
        if (
          !object(deltaChunk) ||
          deltaChunk.refusal ||
          deltaChunk.function_call ||
          (deltaChunk.content != null && typeof deltaChunk.content !== 'string')
        ) {
          throw fail('invalid or refused response');
        }
        if (deltaChunk.content) {
          // A reply that resumes after tool calls starts a new paragraph.
          const chunk = !said && text && !text.endsWith('\n') ? `\n\n${deltaChunk.content}` : deltaChunk.content;
          said += chunk;
          text += chunk;
          opts.onDelta?.(chunk);
        }
        if (deltaChunk.tool_calls != null) {
          if (!tools || !Array.isArray(deltaChunk.tool_calls)) throw fail('unexpected tool calls');
          for (const part of deltaChunk.tool_calls) {
            if (
              !object(part) ||
              !Number.isSafeInteger(part.index) ||
              part.index < 0 ||
              (part.type != null && part.type !== 'function') ||
              !object(part.function)
            ) {
              throw fail('invalid tool fragment');
            }
            const isNewSlot = !calls.has(part.index);
            const projectedRoundCount = calls.size + (isNewSlot ? 1 : 0);
            if (projectedRoundCount > MAX_TOOLS_PER_ROUND || toolIds.size + projectedRoundCount > MAX_TOOLS_PER_TURN) {
              throw fail('tool call budget exceeded');
            }
            const call = calls.get(part.index) ?? { id: '', name: '', arguments: '' };
            const { name, arguments: args } = part.function;
            if (
              (part.id != null && (typeof part.id !== 'string' || (call.id && call.id !== part.id))) ||
              (name != null && typeof name !== 'string') ||
              (args != null && typeof args !== 'string')
            ) {
              throw fail('invalid tool fragment');
            }
            call.id = part.id ?? call.id;
            call.name += name ?? '';
            call.arguments += args ?? '';
            calls.set(part.index, call);
          }
        }
      }

      if (choice.finish_reason != null) {
        const rawReason = String(choice.finish_reason).toLowerCase();
        const normalized =
          rawReason === 'stop' || rawReason === 'end_turn'
            ? 'stop'
            : rawReason === 'tool_calls'
              ? 'tool_calls'
              : null;
        if (!normalized) throw fail(`incomplete finish reason (${String(choice.finish_reason)})`);
        finish = normalized;
      }
    }

    try {
      while (!done) {
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.value) {
          buffer += decoder.decode(chunk.value, { stream: !chunk.done });
        } else if (chunk.done) {
          buffer += decoder.decode();
        }
        const lines = buffer.split('\n');
        buffer = chunk.done ? '' : lines.pop()!;
        for (const raw of lines) {
          const line = raw.trim();
          if (!line || line.startsWith(':')) continue;
          if (line.startsWith('event:') && line.slice(6).trim() === 'error') throw fail('provider reported an error');
          if (/^(event|id|retry):/.test(line)) continue;
          if (!line.startsWith('data:')) throw fail('malformed event');
          consume(line.slice(5).trim());
        }
        // Some OpenAI-compatible endpoints (e.g. Google v1beta/openai) close cleanly right after finish_reason without `[DONE]`.
        if (chunk.done && !done) {
          if (finish) {
            done = true;
          } else {
            throw fail('ended before [DONE]');
          }
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
      reader = undefined;
    }

    signal.throwIfAborted();
    if (sse === prior && prior.calls) {
      sse = { ...prior, calls: round + 1, costUsd: null };
      opts.onUsage?.(sse);
    }

    if (!calls.size) {
      if (finish === 'tool_calls') throw fail('missing tool calls');
      if (!said.trim()) throw fail('empty reply');
      return false;
    }

    if (!tools || !opts.tools || finish === 'stop') throw fail('unexpected tool calls');

    // Sort by streamed part index rather than assuming contiguous 0..N-1 slots.
    const sortedCalls = [...calls.entries()]
      .sort(([idxA], [idxB]) => idxA - idxB)
      .map(([, call]) => call);

    // Check the whole batch before running the first tool, which may have side effects.
    const asked = sortedCalls.map((call) => {
      if (!call?.id.trim() || toolIds.has(call.id)) throw fail('invalid tool identity');
      toolIds.add(call.id);
      const tool = tools.find((t) => t.function.name === call.name);
      const args: unknown = quietly(() => JSON.parse(call.arguments));
      if (!tool || !object(args) || !matches(args, tool.function.parameters)) {
        throw fail('unknown tool or invalid arguments');
      }
      if (catalog?.isLookup(call.name) && !catalog.validate(args.names)) throw fail('invalid tool lookup');
      return { ...call, args };
    });

    finishedCalls++;
    messages.push({
      role: 'assistant',
      content: said || null,
      tool_calls: asked.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments } })),
    });

    for (const c of asked) {
      signal.throwIfAborted();
      opts.onTool?.({ id: c.id, name: c.name, target: toolTarget(c.args), ...toolPreview(c.name, c.args) });
      signal.throwIfAborted();
      const result = catalog?.isLookup(c.name)
        ? catalog.load(c.args.names)
        : await opts.tools.call(c.name, c.arguments);
      signal.throwIfAborted();
      opts.onTool?.({
        id: c.id,
        name: '',
        done: true,
        ok: result.ok,
        summary: result.ok ? 'Done' : failureReason(result.text),
        output: result.text,
      });
      if (!result.ok) throw fail(`${c.name} failed or could not be verified`);
      const content =
        c.name === 'islx_browser' && c.args.action === 'read' && !result.text.includes('characters not shown')
          ? delta('browser:read', c.id, result.text)
          : result.text;
      messages.push({ role: 'tool', tool_call_id: c.id, content });
    }
    return true;
  }

  try {
    for (let round = 0; ; round++) {
      if (!(await runRound(round))) break;
    }
  } catch (err) {
    // A failed request may have incurred additional unreported charges.
    const usage = sse.calls ? { ...sse, costUsd: finishedCalls === attemptedCalls ? sse.costUsd : null } : null;
    if (usage) opts.onUsage?.(usage);
    const cause = signal.aborted ? signal.reason : err;
    throw Object.assign(cause instanceof Error ? cause : fail('request failed'), {
      tokensUsed,
      cachedTokens: sse.cacheRead,
      usage,
      toolEvents: toolIds.size,
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }

  return {
    text,
    modelInvoked: true,
    tokensUsed,
    cachedTokens: sse.cacheRead,
    usage: sse.calls ? sse : null,
    providerId: opts.providerId,
    modelId: opts.modelId,
    providerSessionId: null,
  };
}

async function enhancePromptWithClaude(
  prompt: string,
  context: EnhanceContext,
  cwd: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const claudeBin = findExecutableBinary([claudeBinary() ?? '']);
  if (!claudeBin) return null;
  const input = buildEnhanceInput(prompt, context);
  const args = [
    '-p',
    input,
    '--model',
    'haiku',
    '--output-format',
    'text',
    '--system-prompt',
    ENHANCE_SYSTEM_PROMPT,
    '--tools',
    '',
    '--strict-mcp-config',
    '--setting-sources',
    claudeSettingSources(cwd),
    '--no-session-persistence',
  ];
  return new Promise((resolvePromise, reject) => {
    const child = spawnTree(claudeBin, args, {
      cwd,
      env: cliEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    const stopChild = () => void stopTree(child);
    const timer = setTimeout(stopChild, 45_000);
    timer.unref();
    if (signal?.aborted) stopChild();
    else signal?.addEventListener('abort', stopChild, { once: true });

    child.stdout.setEncoding('utf8').on('data', (c: string) => {
      out += c;
    });
    child.stderr.setEncoding('utf8').on('data', (c: string) => {
      err += c;
      if (err.length > STDERR_TAIL_CAP) err = err.slice(-STDERR_TAIL_CAP);
    });
    child.on('error', (e) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stopChild);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stopChild);
      const text = cleanEnhanced(out);
      if (code === 0 && text) return resolvePromise(text);
      // Claude Code prints sign-in failures on stdout, not stderr.
      const why = (err.trim() || out.trim()).split('\n').pop() || `Claude exited with code ${code ?? 'unknown'}.`;
      reject(
        new Error(
          /authenticat|oauth|log ?in|sign ?in/i.test(why)
            ? `Claude Code is signed out (${why}). Run \`claude\` in a terminal to sign in, or add an OpenRouter key in Settings.`
            : why,
        ),
      );
    });
  });
}

// Enhance can include filenames and recent replies. Never retry with a different provider.
export async function enhancePromptForProvider(
  prompt: string,
  context: EnhanceContext,
  cwd: string,
  stateDir: string,
  providerId: string,
  modelId: string,
): Promise<string | null> {
  if (!liveExecutionEnabled()) return null;
  if (parseCallerQuery(prompt) || context.recent?.some((turn) => parseCallerQuery(turn.prompt))) return null;
  if (providerId === 'claude-code') return enhancePromptWithClaude(prompt, context, cwd);
  if (!Object.hasOwn(HOSTED_APIS, providerId) || !modelId.trim()) return null;
  const route = hostedRoute(stateDir, providerId, modelId);
  if (!route?.apiKey) return null;
  const out = await streamOpenAiCompatibleSse({
    endpoint: route.api.endpoint,
    apiKey: route.apiKey,
    providerId,
    modelId: route.modelId,
    prompt: buildEnhanceInput(prompt, context),
    system: ENHANCE_SYSTEM_PROMPT,
    signal: AbortSignal.timeout(45_000),
  });
  return cleanEnhanced(out.text ?? '') || null;
}

// Terminal, deterministic path. Failure, cancellation or unavailable tooling
// must never submit the request (or its result) to a model.
async function runLocalCheck(input: DesktopProviderTurnInput, root: string): Promise<DesktopProviderTurnOutput> {
  const request = input.request ?? input.prompt;
  const check = localCheckId(request);
  input.signal?.throwIfAborted();
  const result = check ? await quietlyAsync(() => autoRouteTurn(request, root, [])) : null;
  input.signal?.throwIfAborted();
  if (!check || result?.kind !== 'local' || result.id !== check) {
    throw Object.assign(
      new Error(result?.kind === 'unavailable' ? result.reason : 'Local check unavailable.'),
      { code: 'LOCAL_CHECK_UNAVAILABLE', modelInvoked: false, tokensUsed: 0 },
    );
  }
  const text = `${result.reply}\n\n_Checked on this machine in ${result.elapsedMs} ms · 0 tokens._`;
  input.onTool?.({ id: `islx_check_${Date.now()}`, name: 'Check', target: result.title, done: true, ok: true });
  input.onDelta?.(text);
  return {
    text,
    modelInvoked: false,
    tokensUsed: 0,
    providerId: 'local-intelligent',
    modelId: 'islx-local-v1',
    providerSessionId: input.session?.providerSessionId || null,
    providerUsage: input.session?.providerUsage ?? null,
  };
}

async function runLocalReaSwarm(input: DesktopProviderTurnInput, root: string): Promise<DesktopProviderTurnOutput> {
  const request = input.request ?? input.prompt;
  input.signal?.throwIfAborted();
  const result = await quietlyAsync(() => runReaSwarmLocalCommand(request, root));
  input.signal?.throwIfAborted();
  if (!result || !result.ok) {
    throw Object.assign(
      new Error(result?.reply || 'REA Swarm inspection unavailable.'),
      { code: 'LOCAL_CHECK_UNAVAILABLE', modelInvoked: false, tokensUsed: 0 },
    );
  }
  const text = `${result.reply}\n\n_Executed locally in ${result.elapsedMs} ms · 0 tokens._`;
  input.onTool?.({ id: `islx_rea_${Date.now()}`, name: 'REA Swarm', target: result.title, done: true, ok: true });
  input.onDelta?.(text);
  return {
    text,
    modelInvoked: false,
    tokensUsed: 0,
    providerId: 'local-intelligent',
    modelId: 'islx-rea-swarm-v1',
    providerSessionId: input.session?.providerSessionId || null,
    providerUsage: input.session?.providerUsage ?? null,
  };
}


export function createDesktopProviderRouter(options: {
  readonly onTurnEnded?: (conversationId: string, workspaceRoot: string) => void;
  readonly agentRules?: AgentRulesOption;
  readonly getActiveRepoRoot: () => string;
  readonly stateDir: string;
  readonly islWorker?: string;
  /** SkimpCode's own tools for agent turns in a workspace. */
  readonly islxTools?: (workspaceRoot: string, conversationId: string, skim?: boolean) => IslxToolsServer | null;
  /** Exo installations (skills, catalog) for automatic routing; without them turns go to the agent unchanged. */
  readonly exoRoots?: readonly string[];
  /** When true, Skimmer agent turns and Skimmer-exclusive ISL commands require an active Skimmer seat. */
  readonly requireSkimmerSeat?: boolean;
  /** Custom seat entitlement predicate (defaults to `getBoundCloudAccount()?.hasAgentSeat()`). */
  readonly hasSkimmerSeat?: () => boolean;
  /** Where a project is running on this machine, if it is: the design check opens it there. */
  readonly previewUrl?: (root: string, conversationId?: string) => string | null;
}): DesktopProviderRouter {
  // Claude Code stays running between a conversation's turns, reading each turn on stdin. A follow-up skips
  // process startup, settings and SkimpCode tools server initialization. Keyed by Claude's
  // session id. Different flags (model, effort, folder, tools) start a fresh process that resumes the session.

  const warmClaude = new Map<string, { child: ChildProcess; sig: string; idle: NodeJS.Timeout }>();
  // Cache system context snapshots (repoOutline + projectContext) per session/conversation so mid-thread
  // file additions/renames do not bust Anthropic/OpenAI prefix caches or kill warm Claude processes.
  const stableSystemContext = new Map<string, string>();
  // What Claude reads by itself, and so what the context leaves out, depends on what the user allowed.
  const systemContextKey = (flavor: string, root: string, id: string, skipOutline = false) =>
    [flavor, root, id, skipOutline ? 'no-outline' : '', flavor === 'claude' ? claudeSettingSources(root) : ''].join('\u0000');

  const getStableSystemAppendix = async (
    workspaceRoot: string,
    flavor: 'claude' | 'codex' | 'gemini' | 'hosted',
    session?: DesktopProviderTurnInput['session'],
    opts?: { readonly skipOutline?: boolean },
  ): Promise<string> => {
    const skipOutline = Boolean(opts?.skipOutline);
    const scopeId = session?.providerSessionId || session?.conversationId || session?.sessionId || '';
    const cacheKey = scopeId ? systemContextKey(flavor, workspaceRoot, scopeId, skipOutline) : '';
    if (cacheKey) {
      const existing = getBoundedLru(stableSystemContext, cacheKey);
      if (existing !== undefined) return existing;
    }
    const outline = flavor === 'claude' && SAVERS.outline && !skipOutline ? await repoOutlineAsync(workspaceRoot) : '';
    const computed = [
      outline,
      flavor === 'claude' ? projectContext(workspaceRoot, 'claude') : projectContext(workspaceRoot, flavor),
    ]
      .filter(Boolean)
      .join('\n\n');
    if (cacheKey) {
      setBoundedLru(stableSystemContext, cacheKey, computed, MAX_CACHED_SYSTEM_CONTEXTS);
    }
    return computed;
  };

  const dropWarmClaude = (key: string) => {
    const kept = warmClaude.get(key);
    if (!kept) return;
    warmClaude.delete(key);
    clearTimeout(kept.idle);
    void stopTree(kept.child);
  };

  const disposeAllWarmClaude = () => {
    for (const key of [...warmClaude.keys()]) {
      dropWarmClaude(key);
    }
  };

  /** Claude Code's checklist for each thread: a later turn only names the items it changes. */
  const threadTasks = new Map<string, AgentTasks>();

  const startClaude = (
    bin: string,
    cwd: string,
    flags: readonly string[],
    thread: string,
    env?: Readonly<Record<string, string>>,
    forceFreshProcess = false,
  ) => {
    // The login (CLAUDE_CONFIG_DIR) is part of the key: a process signed in as one login never takes another's turn.
    const childEnv = cliEnv(env);
    const sig = createHash('sha256').update(JSON.stringify([bin, cwd, flags, childEnv])).digest('hex');
    if (!forceFreshProcess && thread) {
      const kept = warmClaude.get(thread);
      if (
        kept?.sig === sig &&
        kept.child.exitCode === null &&
        kept.child.signalCode === null &&
        kept.child.stdin?.writable &&
        !kept.child.stdin.destroyed
      ) {
        // Taken out while it works: a second turn on this thread at the same time gets its own process.
        warmClaude.delete(thread);
        clearTimeout(kept.idle);
        return { child: kept.child, sig, reusedWarm: true };
      }
    }
    if (thread) dropWarmClaude(thread);
    const child = spawnTree(
      bin,
      ['-p', '--input-format', 'stream-json', ...flags, ...(thread ? ['--resume', thread] : [])],
      {
        cwd,
        env: childEnv,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    // A CLI that quit early can't take the turn; its exit reports why.
    child.stdin?.on('error', () => undefined);
    child.once('exit', () => {
      for (const [key, kept] of warmClaude) if (kept.child === child) dropWarmClaude(key);
    });
    return { child, sig, reusedWarm: false };
  };

  const keepClaude = (key: string | null | undefined, child: ChildProcess, sig: string) => {
    if (
      !key ||
      isStopped(child) ||
      child.exitCode !== null ||
      child.signalCode !== null ||
      !child.stdin?.writable ||
      child.stdin.destroyed
    ) {
      void stopTree(child);
      return;
    }
    dropWarmClaude(key);
    const idle = setTimeout(() => dropWarmClaude(key), WARM_CLAUDE_IDLE_MS);
    idle.unref();
    warmClaude.set(key, { child, sig, idle });
    // ponytail: fixed cap, each kept Claude holds a few hundred MB; the least recently used goes first.
    while (warmClaude.size > WARM_CLAUDE_MAX) dropWarmClaude(warmClaude.keys().next().value!);
  };

  // Note: `agy` does not receive or speak `edit-hook.mjs`'s Claude/Codex PreToolUse hook schema, so
  // Antigravity/Skimmer turns run outside `checkedNativeTurn` (otherwise every edit would trip
  // `NATIVE_EDIT_UNVERIFIED`) and remain guarded by `scope-guard.mjs` + post-turn checkpoints.
  const runAgyTurn = async (opts: {
    agyBin: string;
    workspaceRoot: string;
    islx: IslxToolsServer | null;
    input: DesktopProviderTurnInput;
    providerId: 'skimmer' | 'gemini-cli';
    modelId: string;
    effort: string | null;
    planning: boolean;
  }): Promise<DesktopProviderTurnOutput> => {
    const { agyBin, workspaceRoot, islx, input, providerId, modelId, effort, planning } = opts;
    const problem = agyProblem(workspaceRoot);
    if (problem) throw new Error(problem);
    const resume = input.session?.providerSessionId || null;
    const probeQuota = process.env.ISLX_BACKGROUND_TEST !== '1' && !process.env.ISLX_AGY_BIN;
    const quotaOpts = providerId === 'skimmer' ? { providerId: 'skimmer' as const } : undefined;
    let planUsageBefore: PlanUsage | null = probeQuota ? cachedAgyUsage(modelId, quotaOpts?.providerId ?? 'gemini-cli') : null;
    // With a spent limit `agy` hangs instead of failing, so a turn waits forever. Fail at once when the reading
    // is cached; otherwise start the turn and stop it as soon as the (2 s) reading comes back spent.
    const spent = agyLimitSpent(planUsageBefore, modelId);
    if (spent) throw new Error(spent);
    const quotaStop = new AbortController();
    let quotaReason: string | null = null;
    if (probeQuota && !planUsageBefore) {
      void quietlyAsync(() => readAgyUsage(modelId, quotaOpts)).then((u) => {
        if (!u) return;
        planUsageBefore = u;
        quotaReason = agyLimitSpent(u, modelId);
        if (quotaReason) quotaStop.abort();
      });
    }
    const geminiDefaults = islx ? geminiIslxDefaults(islx, options.stateDir, workspaceRoot) : null;
    const stableCtx = await getStableSystemAppendix(workspaceRoot, 'gemini', input.session);
    const prompt = `${WIDGET_PROTOCOL}\n\n${CHAT_PROTOCOL}\n\n${islx ? `${islxToolsProtocol(islx)}\n\n` : ''}${withContext(stableCtx)}${input.prompt}`;
    // Nobody can answer its permission questions here, and it ends the turn at the first one. So it runs without asking,
    // inside the OS sandbox, where it can only change this project. --no-server: its shared server is outside the sandbox.
    const osSandbox = detectSandboxBackend();
    const access = agySandboxAccess();
    const boxed = wrapSpawnWithSandbox(
      agyBin,
      [
        ...agyTurnArgs({ prompt, modelId, effort, planning, resume }),
        ...(osSandbox.available ? ['--no-server', '--dangerously-skip-permissions'] : []),
      ],
      {
        ...access,
        workspaceRoot,
        cwd: workspaceRoot,
        mode: planning ? 'read-only' : 'workspace-write',
        allowNetwork: true, // it has to reach its own model
        strict: false,
        detected: osSandbox,
        extraWritePaths: quietly(() => new SandboxConfigStore(options.stateDir).get())?.extraWritePaths ?? [],
      },
    );
    const out = await streamCliProcessTurn({
      binaryPath: boxed.command,
      args: boxed.args,
      cwd: workspaceRoot,
      providerId,
      modelId,
      env: {
        ...input.accountEnv,
        ...(geminiDefaults ? { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: geminiDefaults } : {}),
      },
      signal: input.signal ? AbortSignal.any([input.signal, quotaStop.signal]) : quotaStop.signal,
      onDelta: input.onDelta,
      onTool: input.onTool,
      onUsage: input.onUsage,
      agent: 'agy',
      resumeId: resume,
      before: input.session?.providerUsage,
    }).catch((err: unknown) => {
      throw quotaReason ? new Error(quotaReason) : err;
    });
    const sid = out.providerSessionId || resume;
    if (probeQuota) {
      void quietlyAsync(() => readAgyUsage(modelId, { force: true, ...quotaOpts }));
    }
    // Record stable prompt context under the newly assigned session ID as well.
    if (sid && !resume) {
      setBoundedLru(stableSystemContext, systemContextKey('gemini', workspaceRoot, sid), stableCtx, MAX_CACHED_SYSTEM_CONTEXTS);
    }
    return {
      ...out,
      providerId,
      modelId,
      providerSessionId: sid,
      ...(planUsageBefore ? { planUsageBefore } : {}),
    };
  };

  /** Who is asking, for the rules and for the question the user may get. */
  const ruleRun = (agent: AgentId, root: string, { conversationId, title }: NonNullable<DesktopProviderTurnInput['session']> = {}): GateRun => ({
    agent, root,
    mayAllow: !isPlanMode(conversationId),
    planning: isPlanMode(conversationId),
    ...(conversationId ? { conversationId } : {}),
    ...(title ? { title } : {}),
  });

  /**
   * The check a chat's Claude Code or Codex asks before every step. A chat keeps one for as long as SkimpCode runs:
   * Claude Code stays running between turns, and would have to start again if its hook changed. Null without rules.
   */
  // ponytail: never forgotten before the quit; each holds a key and a few names.
  const chatRules = new Map<string, { hook: GateHook; run: GateRun; edits: EditHook | null; busy: boolean }>();
  const withChatRules = async <T>(agent: AgentId, root: string, input: DesktopProviderTurnInput, edits: EditHook | null, turn: (command?: string) => Promise<T>): Promise<T> => {
    const gate = options.agentRules?.gate;
    if (!gate) return turn();
    const run = ruleRun(agent, root, input.session);
    const key = JSON.stringify([agent, root, input.session?.conversationId]);
    let chat = chatRules.get(key);
    const extra = chat?.busy ?? false; // a second turn in this chat at the same time gets its own
    if (!chat || extra) {
      const made = { run, edits, busy: true } as NonNullable<typeof chat>;
      made.hook = await gate.hook(made.run, async (call) => /^(?:Edit|MultiEdit|Write|apply_patch)$/.test(call.tool_name) ? made.edits?.check(call) : null);
      if (!extra) chatRules.set(key, made);
      chat = made;
    }
    Object.assign(chat.run, run);
    Object.assign(chat, { edits, busy: true });
    try {
      return await turn(chat.hook.command);
    } finally {
      Object.assign(chat, { edits: null, busy: false });
      if (extra) chat.hook.release();
    }
  };

  const makeProviderRunner = (defaultProviderId: string, defaultModelId: string): DesktopProviderRunner => {
    const turn: DesktopProviderRunner = async (input) => {
      const asked = input.prompt;
      // Plan mode: the model is told to plan, and Claude Code / Codex below run read-only.
      const planning = isPlanMode(input.session?.conversationId);
      if (planning) input = { ...input, prompt: `${PLAN_PROTOCOL}\n\n${input.prompt}` };
      const workspaceRoot = input.session?.checkoutPath || options.getActiveRepoRoot();
      const providerId = input.session?.providerId || defaultProviderId;
      // Skimmer has one mode, Auto at max effort, including in threads that saved another.
      const modelId = providerId === 'skimmer' ? 'auto' : input.session?.modelId || defaultModelId;
      const scopedBlock = scopedRulesContext(workspaceRoot, touchedFiles(input));
      if (scopedBlock) input = { ...input, prompt: `${scopedBlock}\n\n${input.prompt}` };
      const effort = providerId === 'skimmer' ? 'max' : input.session?.reasoningEffort ?? null;
      const skimmer = isSkimmerTurn(input, providerId);
      const rawRequest = input.request ?? asked;
      const allTools = options.islxTools?.(workspaceRoot, input.session?.conversationId ?? '', skimmer) ?? null;
      const islx = stripIslxTools(allTools, providerId);
      input.signal?.throwIfAborted();
      if (providerId === 'local-deterministic' || providerId === 'local-intelligent') {
        return describeLocalWorkspaceActions(input, workspaceRoot, providerId, modelId);
      }
      if (!liveExecutionEnabled()) throw new Error('Live provider execution is disabled.');

      if (providerId === 'cursor' || providerId === 'opencode') {
        const binaryPath = binaries[providerId]();
        if (!binaryPath) throw new Error(`${providerName(providerId)} is not installed.`);
        const cursor = providerId === 'cursor';
        if (cursor ? modelId !== 'cursor-ask' : !OPENCODE_MODELS.some((id) => id === modelId)) {
          throw new Error('Unavailable CLI model.');
        }
        return streamCliProcessTurn({
          binaryPath,
          cwd: workspaceRoot,
          providerId,
          modelId,
          signal: input.signal,
          onDelta: input.onDelta,
          args: cursor
            ? ['--print', '--mode', 'ask', '--sandbox', 'enabled', '--output-format', 'text', '--', input.prompt]
            : ['run', '--agent', 'plan', '--model', 'opencode-go/' + modelId, '--format', 'json', '--', withContext(projectContext(workspaceRoot, 'hosted')) + input.prompt],
          // OpenCode runs a project's plugins and MCP servers without asking. This also keeps its AGENTS.md out, which is sent above.
          ...(cursor ? {} : { env: { ...input.accountEnv, OPENCODE_DISABLE_PROJECT_CONFIG: '1' } }),
          agent: cursor ? 'text' : 'opencode',
        });
      }
      if (pickerProviders.some((p) => p.id === providerId)) {
        return runPickerModel(providerId, modelId, input);
      }

      if (providerId === 'claude-code' || providerId === 'claude') {
        const claudeBin = findExecutableBinary([claudeBinary() ?? '']);
        if (claudeBin) {
          let accept: ((id?: string | null) => void) | undefined;
          let discard: (() => void) | undefined;
          try {
            const out = await checkedNativeTurn(
              allTools, // the edit check is a guard, not an ISLX tool: every agent keeps it
              workspaceRoot,
              input,
              modelId,
              (editHook, signal, observe) => withChatRules('claude', workspaceRoot, input, editHook, async (rulesCommand) => {
                const stableClaudeCtx = await getStableSystemAppendix(workspaceRoot, 'claude', input.session, {
                  skipOutline: skimmer,
                });
                // Skimmer already found the files on this computer, and its lean tool list has no helper agents.
                const agents = skimmer ? '' : saverAgents();
                const pluginArgs = pluginDirArgs(workspaceRoot);
                const apiKeyTurn = Boolean(input.accountEnv?.ANTHROPIC_API_KEY);
                // Same flags the Claude Code CLI takes itself: no effort flag means the model's own default (Auto).
                const flags = [
                  '--output-format',
                  'stream-json',
                  '--verbose',
                  '--include-partial-messages',
                  // In plan mode ExitPlanMode is off too, so the plan comes back as the turn's text.
                  '--disallowedTools',
                  'AskUserQuestion',
                  ...(planning ? ['ExitPlanMode'] : []),
                  '--permission-mode',
                  planning ? 'plan' : 'acceptEdits',
                  // Leave out the user's own MCP servers, plugins and hooks: they ride on every model call.
                  '--strict-mcp-config',
                  // Its settings can run commands, so Claude reads them once the user allowed that.
                  '--setting-sources',
                  claudeSettingSources(workspaceRoot),
                  '--append-system-prompt',
                  // Cache-pinned across a thread so mid-conversation file edits never bust the prompt cache.
                  [
                    WIDGET_PROTOCOL,
                    CHAT_PROTOCOL,
                    islx ? islxToolsProtocol(islx) : '',
                    SAVERS.guide && !skimmer ? SAVINGS_GUIDE : '',
                    SAVERS.scout && !skimmer ? SCOUT_NOTE : '',
                    SAVERS.craft && !skimmer ? CRAFT_NOTE : '',
                    stableClaudeCtx,
                  ]
                    .filter(Boolean)
                    .join('\n\n'),
                  ...(agents ? ['--agents', agents] : []),
                  ...claudeMcpArgs(islx, claudeServers(loadServers(options.stateDir))),
                  // Permission prompts go to the user in the app (islx_approve over the browser bridge).
                  ...(islx?.env.ISLX_BROWSER_BRIDGE
                    ? ['--permission-prompt-tool', CLAUDE_PERMISSION_PROMPT_TOOL]
                    : []),
                  ...(modelId && modelId !== 'default' && modelId !== 'claude-sonnet-4-5'
                    ? ['--model', modelId]
                    : []),
                  ...claudeEffortArgs(effort, input.session?.fastMode, editHook?.command, rulesCommand, skimmer),
                  // Marketplace originals this session's project installed (.islx/marketplace.json); the catalog never rides here.
                  ...pluginArgs,
                  ...(apiKeyTurn ? ['--max-budget-usd', String(API_KEY_TURN_BUDGET_USD)] : []),
                ];

                const runClaudeProcess = async (forceFreshProcess: boolean): Promise<DesktopProviderTurnOutput> => {
                  const resumeThread = input.session?.providerSessionId ?? '';
                  const { child, sig, reusedWarm } = startClaude(
                    claudeBin,
                    workspaceRoot,
                    flags,
                    resumeThread,
                    // Claude Code ends its turn while a background command still runs, and nobody would hear the result.
                    { ...input.accountEnv, ...editHook?.env, ...(skimmer ? { CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1' } : {}) },
                    forceFreshProcess,
                  );
                  const tasks = threadTasks.get(resumeThread) ?? new Map();
                  if (!input.continues) for (const task of tasks.values()) task.open = false; // a new message is a new job
                  accept = (id) => {
                    if (id) setBoundedLru(threadTasks, id, tasks, MAX_CACHED_SYSTEM_CONTEXTS);
                    if (id && !resumeThread) {
                      setBoundedLru(
                        stableSystemContext,
                        systemContextKey('claude', workspaceRoot, id, skimmer),
                        stableClaudeCtx,
                        MAX_CACHED_SYSTEM_CONTEXTS,
                      );
                    }
                    // The CLI counts the budget per process, so an API-key turn never leaves its process running.
                    keepClaude(apiKeyTurn ? null : id, child, sig);
                  };
                  discard = () => void stopTree(child);

                  try {
                    return await streamCliProcessTurn({
                      binaryPath: claudeBin,
                      args: [],
                      child,
                      resumeId: input.session?.providerSessionId,
                      before: input.session?.providerUsage,
                      stdin: `${JSON.stringify({ type: 'user', message: { role: 'user', content: input.prompt } })}\n`,
                      cwd: workspaceRoot,
                      providerId: 'claude-code',
                      modelId,
                      env: input.accountEnv,
                      signal,
                      onDelta: input.onDelta,
                      onTool: input.onTool,
                      onUsage: input.onUsage,
                      agent: 'claude',
                      tasks,
                      onEdit: observe,
                    });
                  } catch (err) {
                    const meta = err as { staleWarmProcess?: boolean; toolEvents?: number } | null;
                    // If an idle warm Claude process died right as we wrote stdin, respawn once cleanly.
                    if (reusedWarm && !forceFreshProcess && meta?.staleWarmProcess && !meta.toolEvents && !signal?.aborted) {
                      void stopTree(child, 500);
                      return runClaudeProcess(true);
                    }
                    throw err;
                  }
                };

                return runClaudeProcess(false);
              }),
            );
            accept?.(out.providerSessionId);
            return out;
          } catch (error) {
            discard?.();
            throw error;
          }
        }
      }

      const route = hostedRoute(options.stateDir, providerId, modelId);
      const hosted = route?.api;
      const apiKey = route?.apiKey;
      // An open-weight model runs inside Codex's agent, pointed at its provider, when Codex is installed.
      const open = hosted?.agentBase && apiKey ? { base: hosted.agentBase, key: apiKey } : null;
      if (providerId === 'codex' || open) {
        const codexBin = binaries.codex();
        if (codexBin) {
          return checkedNativeTurn(allTools, workspaceRoot, input, modelId, (editHook, signal, observe) => withChatRules('codex', workspaceRoot, input, editHook, async (rulesCommand) => {
            const rulesArgs = rulesCommand ? codexHookArgs(codexBin, [{ matcher: '.*', command: rulesCommand, timeout: 660 }]) : [];
            const resume = input.session?.providerSessionId;
            const stableCodexCtx = await getStableSystemAppendix(workspaceRoot, 'codex', input.session);
            const config = [
              // The user's own Codex setup (MCP servers, plugins, apps, every installed skill's description,
              // sub-agent tools) rides on each model call: it doubled a one-line turn (134k vs 67k input tokens).
              // A workspace turn carries only what SkimpCode gives it. Sign-in still comes from CODEX_HOME.
              '--ignore-user-config',
              '--disable',
              'plugins',
              '--disable',
              'apps',
              '--disable',
              'multi_agent',
              '--disable',
              'multi_agent_v2',
              '-c',
              'skills.include_instructions=false',
              // `exec resume` has no -s; without the user's config it would fall back to read-only.
              '-c',
              planning ? 'sandbox_mode="read-only"' : 'sandbox_mode="workspace-write"',
              // No one can answer an approval prompt mid-run; the workspace-write sandbox still bounds it.
              '-c',
              'approval_policy="never"',
              ...(open
                ? [
                    '-m',
                    modelId,
                    '-c',
                    'model_provider="skimpcode"',
                    '-c',
                    `model_providers.skimpcode={name=${JSON.stringify(providerId)},base_url=${JSON.stringify(open.base)},env_key="SKIMPCODE_MODEL_KEY"}`,
                  ]
                : modelId && modelId !== 'default' && modelId !== 'gpt-5.4'
                  ? ['-m', modelId]
                  : []),
              ...(effort ? ['-c', `model_reasoning_effort="${effort}"`] : []),
              ...(input.session?.fastMode && !open ? ['-c', 'service_tier="fast"'] : []),
              ...codexIslxConfig(islx),
              ...codexServerArgs(loadServers(options.stateDir)),
              // The rules, then the edit check. The switch that comes with them trusts our hook only: with the user's config
              // ignored there is no other. Without rules, or in an older Codex, Codex decides hook trust itself.
              ...rulesArgs,
              ...(editHook && !rulesArgs.length
                ? [
                    '-c',
                    `hooks.PreToolUse=[{matcher="^apply_patch$",hooks=[{type="command",command=${JSON.stringify(editHook.command)},timeout=80}]}]`,
                  ]
                : []),
            ];
            // `exec resume <thread>` keeps the conversation's memory, like Codex itself.
            const codexPreamble = [
              WIDGET_PROTOCOL,
              CHAT_PROTOCOL,
              islx ? islxToolsProtocol(islx) : '',
            ]
              .filter(Boolean)
              .join('\n\n');
            const args = resume
              ? ['exec', 'resume', '--json', '--skip-git-repo-check', ...config, resume, input.prompt]
              : [
                  'exec',
                  '--json',
                  '--skip-git-repo-check',
                  '-C',
                  workspaceRoot,
                  '-s',
                  planning ? 'read-only' : 'workspace-write',
                  ...config,
                  `${codexPreamble ? `${codexPreamble}\n\n` : ''}${withContext(stableCodexCtx)}${input.prompt}`,
                ];
            const startedAt = new Date().toISOString();
            const sessions = input.accountEnv?.CODEX_HOME ? join(input.accountEnv.CODEX_HOME, 'sessions') : undefined;
            const planUsageBeforePromise = open ? null : quietlyAsync(() => latestCodexPlanAsync(sessions));
            const out = await streamCliProcessTurn({
              binaryPath: codexBin,
              args,
              cwd: workspaceRoot,
              providerId: open ? providerId : 'codex',
              modelId,
              env: {
                ...input.accountEnv,
                ...editHook?.env,
                ...(open ? { SKIMPCODE_MODEL_KEY: open.key } : {}),
              },
              signal,
              onDelta: input.onDelta,
              onTool: input.onTool,
              agent: 'codex',
              onEdit: observe,
              resumeId: resume,
              before: input.session?.providerUsage,
            });
            const threadId = out.providerSessionId ?? resume;
            if (threadId && !resume) {
              setBoundedLru(
                stableSystemContext,
                `codex\u0000${workspaceRoot}\u0000${threadId}`,
                stableCodexCtx,
                MAX_CACHED_SYSTEM_CONTEXTS,
              );
            }
            const [planUsageBefore, rollout] = await Promise.all([
              planUsageBeforePromise,
              threadId ? quietlyAsync(() => findCodexRolloutAsync(threadId, sessions)) : Promise.resolve(null),
            ]);
            const logged = rollout ? await quietlyAsync(() => readCodexTurnUsageAsync(rollout, startedAt)) : null;
            return {
              ...out,
              ...(modelId === 'default' && logged?.model ? { modelId: logged.model } : {}),
              providerUsage: out.providerUsage
                ? { ...out.providerUsage, lastContext: logged?.calls.at(-1) }
                : (input.session?.providerUsage ?? null),
              calls: logged?.calls ?? [],
              usage:
                logged && logged.calls.length
                  ? {
                      input: Math.max(0, logged.tokens.input - logged.tokens.cached),
                      cacheRead: logged.tokens.cached,
                      cacheWrite: 0,
                      output: logged.tokens.output,
                      costUsd: null,
                      contextTokens: Math.max(...logged.calls),
                      contextWindow: logged.contextWindow,
                      calls: logged.calls.length,
                    }
                  : null,
              planUsageBefore,
              planUsage: open ? null : logged?.plan ?? null,
            };
          }));
        }
      }

      if (providerId === 'gemini' || providerId === 'gemini-cli') {
        const agyBin = binaries['gemini-cli']();
        if (agyBin) {
          return runAgyTurn({
            agyBin,
            workspaceRoot,
            islx,
            input,
            providerId: skimmer ? 'skimmer' : 'gemini-cli',
            modelId,
            effort,
            planning,
          });
        }
      }

      if (hosted && apiKey) {
        // Models reached with a key answer in the chat with SkimpCode's tools. Editing files takes Claude Code, Codex or Antigravity.
        const tools = await openTurnTools(islx, stdioServers(loadServers(options.stateDir)), workspaceRoot, input.onTool);
        const onAbortClose = () => tools?.close();
        if (tools) input.signal?.addEventListener('abort', onAbortClose, { once: true });
        try {
          const stableHostedCtx = await getStableSystemAppendix(workspaceRoot, 'hosted', input.session);
          const systemAppendix = [
            tools && islx ? `${WIDGET_PROTOCOL}\n\n${islxToolsProtocol(islx)}` : WIDGET_PROTOCOL,
            stableHostedCtx,
          ]
            .filter(Boolean)
            .join('\n\n');
          {
            return await streamOpenAiCompatibleSse({
              endpoint: hosted.endpoint,
              apiKey,
              providerId,
              modelId: route?.modelId ?? modelId,
              reasoningEffort: effort,
              prompt: input.prompt,
              request: input.request,
              system: systemAppendix,
              signal: input.signal,
              onDelta: input.onDelta,
              tools,
              onTool: input.onTool,
              onUsage: input.onUsage,
            });
          }
        } finally {
          input.signal?.removeEventListener('abort', onAbortClose);
          tools?.close();
        }
      }

      throw new Error(hosted ? `${providerName(providerId)} is not configured.` : `${providerName(providerId)} is not installed.`);
    };
    const checked = withDesignCheck(turn, {
      stateDir: options.stateDir,
      root: (input) => input.session?.checkoutPath || options.getActiveRepoRoot(),
      previewUrl: options.previewUrl,
      critic: async (input) => {
        const providerId = input.session?.providerId || defaultProviderId;
        if (providerId !== 'skimmer') return designCritic(providerId, options.stateDir, cliEnv(input.accountEnv));
        return null;
      },
    });
    // Agent SKIM1.0 runs another agent for its turn: the check is around the whole turn, not around that run too.
    return (input) => input.skimmer || isPlanMode(input.session?.conversationId) || !canEdit(input.session?.providerId || defaultProviderId)
      ? turn(input) : checked(input);
  };

  // Agent threads that already hold an injected skill or building block: a resumed thread isn't sent it twice.
  const guided = new Map<string, Set<string>>();

  /** Before any model token: answer repo checks on this machine, or add the one skill or building block that fits. */
  const makeRunner = (defaultProviderId: string, defaultModelId: string): DesktopProviderRunner => {
    const run = withModelTiers(
      withAccounts(makeProviderRunner(defaultProviderId, defaultModelId), defaultProviderId, accountOrder, () => resolveFileKey(options.stateDir, 'anthropic', 'ANTHROPIC_API_KEY')),
      defaultProviderId,
    );
    const exoRoots = options.exoRoots;
    return async (input) => {
      const workspaceRoot = input.session?.checkoutPath || options.getActiveRepoRoot();
      input.signal?.throwIfAborted();
      const conversation = JSON.stringify([
        workspaceRoot,
        input.session?.conversationId ?? input.session?.sessionId ?? '',
      ]);
      const thread = input.session?.providerSessionId ?? '';
      const request = input.request ?? input.prompt;
      const activeProvider = input.session?.providerId || defaultProviderId;
      const skimmer = isSkimmerTurn(input, activeProvider);
      const command = request.trim().replace(/^\[Execution Mode:[^\]\r\n]+\]\s*/i, '');
      if (!skimmer && /^\/(?:isl-field|isl-apply|build-app)\b/i.test(command)) {
        const text = /^\/build-app/i.test(command)
          ? 'ISL app generation (/build-app) is only available with Agent SKIM1.0.'
          : 'ISL edits are only available with Agent SKIM1.0.';
        return { text, modelInvoked: false, tokensUsed: 0, providerId: 'local-deterministic', modelId: 'isl-field' };
      }
      if (isReaSwarmPrompt(request)) return runLocalReaSwarm(input, workspaceRoot);
      if (localCheckId(request)) return runLocalCheck(input, workspaceRoot);
      // A direct runner can receive a wrapped prompt and a separate handoff
      // on account failover. Neither may leak a private caller query.
      const privateQuery = [input.prompt, input.freshPrompt, ...(input.steeredInstructions ?? [])].find(
        (text) => text && text !== request && parseCallerQuery(text),
      );
      if (privateQuery) return runLocalCheck({ ...input, request: privateQuery }, workspaceRoot);
      const routed =
        (skimmer && exoRoots ? await quietlyAsync(() => autoRouteTurn(request, workspaceRoot, exoRoots)) : null) ??
        ({ kind: 'none' } as const);
      if (routed.kind === 'local' || routed.kind === 'unavailable') return runLocalCheck(input, workspaceRoot);
      // Around the whole turn: another login, a repair or a helper agent is not another message from the user.
      const hooks = await runTurnHooks(
        { chatId: input.session?.conversationId, source: 'desktop', provider: activeProvider, prompt: request, model: input.session?.modelId, files: touchedFiles(input) },
        { workspaceRoot, includeGlobal: process.env.ISLX_BACKGROUND_TEST !== '1' && !process.env.VITEST, signal: input.signal },
      );
      input.signal?.throwIfAborted();
      if (!hooks.allowed) throw new Error(hooks.reason);
      // Prefer a marketplace skill named in the request over a built-in skill.
      const installed = quietly(() => routeInstalled(request, workspaceRoot));
      const auto = installed ? { kind: 'guide' as const, ...installed } : routed;
      const threadKey = JSON.stringify([conversation, thread]);
      const seen = getBoundedLru(guided, threadKey);
      // Every model gets the same design rules for a page. They replace the built-in taste skill, and a skill the user
      // named in the request replaces them.
      const provider = input.session?.providerId || defaultProviderId;
      const cloud = provider === 'skimpcode-cloud';
      const design = installed || input.bloody || provider.startsWith('local-')
        ? null : quietly(() => designContract({ request, root: workspaceRoot, stateDir: options.stateDir, withoutProject: cloud }));
      const guides = [auto.kind === 'guide' && !(design && auto.name === 'taste') ? auto : null, design]
        .filter((guide) => guide !== null).filter((guide) => !seen?.has(guide.name));
      for (const [i, guide] of guides.entries()) {
        input.onTool?.({ id: `islx_guide_${Date.now()}_${i}`, name: 'Guidance', target: guide.label, done: true, ok: true });
      }
      const guidance = guides.map((guide) => guide.guidance).join('');
      const complete = (prompt: string) => [...hooks.additionalContext, prompt + guidance].join('\n\n');
      const sent = {
        ...input, prompt: complete(input.prompt),
        ...(input.freshPrompt ? { freshPrompt: complete(input.freshPrompt) } : {}),
        // The cloud lane sends only the request.
        ...(cloud && guidance ? { request: request + guidance } : {}),
      };
      const endHooks = async (ok: boolean) => {
        const note = await hooks.end(ok, skimmer);
        if (note) input.onTool?.({ id: `islx_stop_hook_${Date.now()}`, name: 'Hook', target: note, done: true, ok: false });
      };
      let out: DesktopProviderTurnOutput;
      try {
        out = await run(sent);
      } catch (err) {
        await endHooks(false);
        throw err;
      } finally {
        options.onTurnEnded?.(input.session?.conversationId ?? '', workspaceRoot);
      }
      await endHooks(true);
      const next = out.providerSessionId || thread;
      if (guides.length && next) {
        setBoundedLru(guided, JSON.stringify([conversation, next]), new Set([...(seen ?? []), ...guides.map((guide) => guide.name)]), MAX_GUIDED_THREADS);
      }
      return out;
    };
  };

  const defaultRunner = makeRunner('local-intelligent', 'islx-local-v1');

  const router: DesktopProviderRouter = {
    ...(Object.fromEntries(pickerProviders.map((p) => [p.id, makeRunner(p.id, 'unavailable')])) as Record<
      PickerProvider,
      DesktopProviderRunner
    >),
    'local-deterministic': makeRunner('local-deterministic', 'islx-local-v1'),
    'local-intelligent': defaultRunner,
    'claude-code': makeRunner('claude-code', 'claude-opus-5-6'),
    skimmer: async () => { throw new Error('Agent SKIM1.0 is not part of the open-source build. Pick Claude Code, Codex or another agent.'); },
    'bloody-skimmer': async () => { throw new Error('Bloody SKIM1.0 is not part of the open-source build. Pick Claude Code, Codex or another agent.'); },
    codex: makeRunner('codex', 'gpt-6.2-sol'),
    cerebras: makeRunner('cerebras', 'gpt-oss-120b'),
    grok: makeRunner('grok', 'grok-4.7'),
    openrouter: makeRunner('openrouter', FREE_OPENROUTER_MODEL),
    google: makeRunner('google', 'gemini-2.5-pro'),
    tokenpass: makeRunner('tokenpass', 'zai/glm-5.3'),
    groq: makeRunner('groq', 'llama-3.3-70b-versatile'),
    fireworks: makeRunner('fireworks', 'accounts/fireworks/models/deepseek-v3p1'),
    together: makeRunner('together', 'meta-llama/Llama-3.3-70B-Instruct-Turbo'),
    deepseek: makeRunner('deepseek', 'deepseek-chat'),
    openai: makeRunner('openai', 'gpt-5.2'),
    anthropic: makeRunner('anthropic', 'claude-sonnet-4-6'),
    gemini: makeRunner('gemini-cli', 'gemini-4-neon'),
    'gemini-cli': makeRunner('gemini-cli', 'gemini-4-neon'),
    frontier: makeRunner('claude-code', 'claude-opus-5-6'),
    fast_islx: makeRunner('cerebras', 'gpt-oss-120b'),
    default: defaultRunner,
    invokeModel: defaultRunner,
    executeTurn: defaultRunner,
  };
  // Keep `dispose` non-enumerable so `Object.keys(providers)` enumerates only provider runners.
  Object.defineProperty(router, 'dispose', {
    value: () => {
      disposeAllWarmClaude();
      guided.clear();
      stableSystemContext.clear();
    },
    enumerable: false,
    configurable: true,
  });
  return router;
}

/** Lanes that only answer in text: no turn of theirs changes a file. */
const canEdit = (providerId: string) =>
  !/^(?:local-|cursor$|opencode$)/.test(providerId) && !pickerProviders.some((p) => p.id === providerId);

const claudeBins = () => [
  process.env.ISLX_CLAUDE_BIN || '',
  join(os.homedir(), '.local/bin/claude'),
  '/opt/homebrew/bin/claude',
  '/usr/local/bin/claude',
  ...versionManagerBins().map((dir) => join(dir, 'claude')),
];
const codexBins = () => [
  process.env.ISLX_CODEX_BIN || '',
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
  '/Applications/Codex.app/Contents/Resources/codex',
  '/opt/homebrew/bin/codex',
  '/usr/local/bin/codex',
  join(os.homedir(), '.local/bin/codex'),
  ...versionManagerBins().map((dir) => join(dir, 'codex')),
];

/** First installed coding-agent CLI, on Auto (by task); Agent SKIM1.0 when none is installed. */
export function defaultAgent(
  find: (c: readonly string[]) => string | null = findExecutableBinary,
): { defaultProviderId: string; defaultModelId: string } {
  if (find(claudeBins())) return { defaultProviderId: 'claude-code', defaultModelId: AUTO_MODEL };
  if (find(codexBins())) return { defaultProviderId: 'codex', defaultModelId: AUTO_MODEL };
  return { defaultProviderId: 'claude-code', defaultModelId: AUTO_MODEL };
}

function resolveWorkspaceHostModuleUrl(explicitEngineRepoRoot?: string): string {
  const baseDir = typeof __dirname === 'string' ? __dirname : dirname(fileURLToPath(import.meta.url));
  const candidates = [
    explicitEngineRepoRoot ? resolve(explicitEngineRepoRoot, 'packages/workspace-host/src/index.mjs') : '',
    process.env.ISLX_ENGINE_REPO_ROOT
      ? resolve(process.env.ISLX_ENGINE_REPO_ROOT, 'packages/workspace-host/src/index.mjs')
      : '',
    resolve(baseDir, '..', '..', 'packages', 'workspace-host', 'src', 'index.mjs'),
    resolve(baseDir, '..', 'packages', 'workspace-host', 'src', 'index.mjs'),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate) && !isDatalessStat(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }

  throw new Error(
    `WORKSPACE_HOST_ENTRY_NOT_FOUND: Unable to locate materialized packages/workspace-host/src/index.mjs (checked ${candidates.join(', ')}).`,
  );
}

/**
 * Registers the canonical `islx-workspace:invoke` handler and `islx-workspace:event` push stream
 * over a singleton `IslxWorkspaceController`.
 */
export function registerWorkspaceHostIpc(options: RegisterWorkspaceHostIpcOptions): WorkspaceHostIpcHandle {
  const hostStateDir = join(options.stateDir, 'workspace-host');
  // The checkout the workspace host runs from also carries the SkimpCode MCP server.
  const engineRoot = quietly(() =>
    resolve(dirname(fileURLToPath(resolveWorkspaceHostModuleUrl(options.engineRepoRoot))), '..', '..', '..'),
  );
  const providers = createDesktopProviderRouter({
    ...(options.agentRules ? { agentRules: options.agentRules } : {}),
    onTurnEnded: options.onTurnEnded,
    getActiveRepoRoot: options.getActiveRepoRoot,
    stateDir: options.stateDir,
    previewUrl: options.previewUrl,
    islWorker: engineRoot ? join(engineRoot, 'shared', 'isl', 'preview-worker.mjs') : undefined,
    islxTools: engineRoot
      ? (root, id, skim) =>
          islxToolsServer(
            engineRoot,
            root,
            join(hostStateDir, 'agent-tools'),
            options.browserBridge?.(id, skim, root) ?? null,
          )
      : undefined,
    // The owner's ExoSkill checkout first (same default as the engine's), then the copy Jarix bundles.
    exoRoots: [
      process.env.JARGONAUT_EXO_ROOT || join(os.homedir(), 'dev', 'exoskill'),
      ...(engineRoot
        ? [
            join(engineRoot, 'packages', 'jarix', 'node_modules', 'exoskill'),
            join(engineRoot, 'engine', 'jarix', 'node_modules', 'exoskill'),
          ]
        : []),
    ],
  });

  let controllerInstance: WorkspaceControllerLike | null = null;
  let controllerInitPromise: Promise<WorkspaceControllerLike> | null = null;
  let unsubscribeEvents: (() => void) | null = null;
  let lastBoundRoot: string | null = null;
  let syncRootChain: Promise<void> = Promise.resolve();

  const pushEventToAllWindows = (eventEnvelope: unknown): void => {
    const safeEnvelope = toIpcCloneSafe(eventEnvelope);
    for (const win of options.getWindows()) {
      if (!win || win.isDestroyed()) continue;
      try {
        const wc = win.webContents;
        if (wc && !wc.isDestroyed()) {
          wc.send('islx-workspace:event', safeEnvelope);
        }
      } catch {
        // Ignore transient webContents teardown races during window close
      }
    }
  };

  const ensureController = async (): Promise<WorkspaceControllerLike> => {
    if (controllerInstance) return controllerInstance;
    if (controllerInitPromise) return controllerInitPromise;

    controllerInitPromise = (async () => {
      const moduleUrl = resolveWorkspaceHostModuleUrl(options.engineRepoRoot);
      const hostMod = (await dynamicEsmImport(moduleUrl)) as {
        IslxWorkspaceController: new (opts: Record<string, unknown>) => WorkspaceControllerLike;
      };
      if (typeof hostMod.IslxWorkspaceController !== 'function') {
        throw new Error(`IslxWorkspaceController export missing from ${moduleUrl}`);
      }

      const initialRoot = resolve(options.getActiveRepoRoot());
      const signingKeyPair = await loadHostSigningKey(hostStateDir, options.askKeyRetry);
      let chatsBack = 0;
      try {
        chatsBack = bringChatsOver(hostStateDir);
      } catch (err) {
        console.warn(`[workspace-host] could not bring older chats over: ${(err as Error).message}`);
      }
      const instance = new hostMod.IslxWorkspaceController({
        workspaceRoot: initialRoot,
        stateDir: hostStateDir,
        signingKeyPair,
        onTurnFailed: options.onTurnFailed,
        onSaveProblem: (why: string) => savedDataProblem(`SkimpCode cannot save your chats (${why === 'ENOSPC' ? 'your disk is full' : why}), so new messages are lost when it quits.`),
        // Only opt-in, signed local admissions can be rebuilt. The renderer cannot supply this option.
        reverifySavedOnOpen: true,
        localCheckId,
        runLocalCheck,
        ...(options.buildApp ? { buildApp: options.buildApp } : {}),
        providers,
        providerExecutor: providers.executeTurn,
        skimmerExclusive: true,
        // Keep the session manager’s local quickTitle. A title must never trigger hidden inference.
        // New conversations start on a coding agent the user already has (Auto model);
        // with none installed they start on Agent SKIM1.0.
        ...defaultAgent(),
      });

      await instance.init();
      await instance.openProject(initialRoot);
      lastBoundRoot = initialRoot;

      if (instance.eventStream && typeof instance.eventStream.subscribe === 'function') {
        unsubscribeEvents = instance.eventStream.subscribe((eventEnvelope) => {
          pushEventToAllWindows(eventEnvelope);
        });
      } else if (typeof instance.subscribe === 'function') {
        unsubscribeEvents = instance.subscribe((eventEnvelope) => {
          pushEventToAllWindows(eventEnvelope);
        });
      }

      controllerInstance = instance;
      if (chatsBack) options.onChatsRestored?.(chatsBack);
      return instance;
    })();

    try {
      return await controllerInitPromise;
    } catch (err) {
      controllerInitPromise = null;
      throw err;
    }
  };

  // Serialized mutex around controller.openProject so concurrent IPC calls never interleave root switches.
  const syncWorkspaceRoot = (nextRoot: string): Promise<void> => {
    const cleanRoot = resolve(nextRoot);
    const nextOp = syncRootChain.then(async () => {
      const controller = await ensureController();
      if (lastBoundRoot !== cleanRoot || controller.workspaceRoot !== cleanRoot) {
        const opened = await controller.openProject(cleanRoot);
        if (opened.ok === false) {
          throw Object.assign(new Error(String(opened.reason ?? opened.code ?? 'Could not open project.')), {
            openedPayload: opened,
          });
        }
        lastBoundRoot = cleanRoot;
      }
    });
    // Keep the chain alive even if an openProject call rejects.
    syncRootChain = nextOp.catch(() => {});
    return nextOp;
  };

  ipcMain.removeHandler('islx-workspace:invoke');
  let lastPrewarmAt = 0;
  ipcMain.handle('islx-workspace:invoke', async (event, rawEnvelope: unknown) => {
    assertTrustedIpcSender(event, options.getWindows());

    // The composer's Enhance button: a one-shot rewrite, outside the conversation and its session.
    const env = (rawEnvelope && typeof rawEnvelope === 'object' ? rawEnvelope : {}) as {
      type?: unknown;
      payload?: Record<string, unknown>;
    };
    if (env.type === 'workspace.enhancePrompt') {
      const fullPrompt = typeof env.payload?.prompt === 'string' ? env.payload.prompt : '';
      const prompt = fullPrompt.slice(0, 8000);
      if (!prompt.trim()) return { ok: false, error: 'Nothing to enhance.' };
      const files = Array.isArray(env.payload?.files)
        ? env.payload.files.filter((f): f is string => typeof f === 'string')
        : [];
      const projectName = typeof env.payload?.projectName === 'string' ? env.payload.projectName : '';
      const mode = typeof env.payload?.mode === 'string' ? env.payload.mode.slice(0, 40) : '';
      const recent = (Array.isArray(env.payload?.recent) ? env.payload.recent : [])
        .filter(
          (t): t is { prompt: string; reply: string } =>
            Boolean(t) && typeof t.prompt === 'string' && typeof t.reply === 'string',
        )
        .slice(-3);
      try {
        const providerId = typeof env.payload?.providerId === 'string' ? env.payload.providerId : '';
        const modelId = typeof env.payload?.modelId === 'string' ? env.payload.modelId : '';
        await syncWorkspaceRoot(options.getActiveRepoRoot());
        const host = await ensureController();
        // Truncation can hide a local argument or turn a longer request into a local command.
        if (host.isLocalFunctionPrompt(fullPrompt) || (prompt !== fullPrompt && host.isLocalFunctionPrompt(prompt))) {
          return {
            ok: false,
            code: 'LOCAL_FUNCTION',
            error: 'Run local functions and repository checks directly without prompt enhancement.',
          };
        }
        const root = resolve(options.getActiveRepoRoot());
        const publicRecent =
          typeof env.payload?.projectRoot === 'string' &&
          env.payload.projectRoot === root &&
          typeof env.payload.conversationId === 'string'
            ? host.enhancementHistory(root, env.payload.conversationId, recent)
            : null;
        if (!publicRecent) {
          return {
            ok: false,
            code: 'WORKSPACE_CHANGED',
            error: 'Reopen this project and conversation before enhancing a prompt.',
          };
        }
        const text = await enhancePromptForProvider(
          prompt,
          { projectName, mode, files, recent: publicRecent },
          root,
          options.stateDir,
          providerId,
          modelId,
        );
        return text
          ? { ok: true, text }
          : { ok: false, code: 'NO_MODEL', error: 'Enhance is unavailable for the selected provider.' };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    // Composer focus: start the host and open the model API's TLS connection before the first send.
    if (env.type === 'workspace.prewarm') {
      void ensureController().catch(() => {});
      const api = HOSTED_APIS[String(env.payload?.providerId ?? '')];
      const now = Date.now();
      if (liveExecutionEnabled() && api?.endpoint && now - lastPrewarmAt > 30_000) {
        lastPrewarmAt = now;
        // Node's fetch keeps the connection alive in its pool, so the turn's request skips DNS and TLS.
        void fetch(new URL(api.endpoint).origin, { method: 'HEAD', signal: AbortSignal.timeout(5_000) }).catch(
          () => {},
        );
      }
      return { ok: true };
    }

    const controller = await ensureController();
    const currentActiveRoot = resolve(options.getActiveRepoRoot());
    if (
      lastBoundRoot !== currentActiveRoot &&
      (rawEnvelope as { type?: unknown } | null)?.type !== 'workspace.openProject'
    ) {
      try {
        await syncWorkspaceRoot(currentActiveRoot);
      } catch (err) {
        const openedPayload = (err as { openedPayload?: Record<string, unknown> } | null)?.openedPayload;
        if (openedPayload) return toIpcCloneSafe(openedPayload);
        throw err;
      }
    }

    const result = await controller.handleBridgeCommand(rawEnvelope, {
      trustedInternalCaller: false,
    });

    const envelopeType =
      rawEnvelope && typeof rawEnvelope === 'object' ? (rawEnvelope as { type?: unknown }).type : null;

    if (
      envelopeType === 'workspace.deleteConversation' &&
      result.ok === true &&
      typeof env.payload?.conversationId === 'string'
    ) {
      options.onConversationDeleted?.(env.payload.conversationId);
    }
    if (envelopeType === 'workspace.openProject' && result && result.ok !== false) {
      const projectObj = (result.project ||
        (result.snapshot as { project?: { rootPath?: string } } | undefined)?.project) as
        | { rootPath?: string }
        | undefined;
      const nextRootPath = projectObj?.rootPath;
      if (typeof nextRootPath === 'string' && nextRootPath.trim()) {
        const resolvedNext = resolve(nextRootPath);
        lastBoundRoot = resolvedNext;
        options.setActiveRepoRoot(resolvedNext);
        options.onProjectOpened?.(resolvedNext);
      }
    }

    return toIpcCloneSafe(result);
  });

  return {
    getController: ensureController,
    syncWorkspaceRoot,
    close: async () => {
      ipcMain.removeHandler('islx-workspace:invoke');
      unsubscribeEvents?.();
      unsubscribeEvents = null;
      // A host that never started, or could not, has nothing to close.
      const closed = (await controllerInitPromise?.catch(() => null))?.close();
      providers.dispose?.();
      await closed;
    },
  };
}
