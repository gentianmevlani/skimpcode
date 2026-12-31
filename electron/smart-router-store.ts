/**
 * Persistent Smart Model Router State, Savings Ledger & Encrypted Provider Key Store
 * (`electron/smart-router-store.ts`).
 *
 * Shared across `agent-hub-native.ts`, `workspace.ts`, `workspace-models.ts`, and `desktop-main.ts`.
 * Credentials (`cerebras` and `openrouter`) are encrypted via Electron `safeStorage` (or an isolated
 * disposable test wrapper when `JARGONAUT_STATE_ROOT` is set so automated E2E tests never trigger
 * macOS Keychain dialogs) and never cross IPC into renderer windows or child shell environments.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isFreeOpenRouterModel, isValidOpenRouterModelId } from '../agent-hub/runtimes/openrouter.js';
import {
  classifyTaskForSmartRouting,
  decideSmartModelRoute,
  DEFAULT_SMART_ROUTER_CONFIG,
  type ConnectedWorkspaceProviders,
  type SmartRouteDecision,
  type SmartRouterConfig,
  type SmartRouterLedgerEntry,
  type SmartRouterStateSnapshot,
  type WorkspaceAgentKey,
} from '../shared/smart-model-router.js';
import { isTokenPassModel, TOKEN_PASS_MODELS } from '../shared/token-pass.js';

export interface KeyProtector {
  readonly wrap: (plain: string) => string;
  readonly unwrap: (cipher: string) => string;
}

interface PersistedRouterState {
  config: SmartRouterConfig & { readonly allowEnvKeyOptIn?: boolean };
  openrouterCustomModels: string[];
  cerebrasCooldownUntilMs: number | null;
  totals: {
    routedTurns: number;
    cerebrasTurns: number;
    frontierTurns: number;
    escalationsToFrontier: number;
    zeroTokenAbilityHits: number;
    savedUsd: number;
    savedMs: number;
    subscriptionTokensSaved: number;
  };
  recentDecisions: SmartRouterLedgerEntry[];
}

const VALID_MODES = new Set(['smart-auto', 'fast-first', 'subscriptions-only', 'pinned']);
const VALID_FRONTIERS = new Set(['auto', 'codex', 'claude', 'google', 'grok']);
const VALID_CEREBRAS_MODELS = new Set(['gpt-oss-120b', 'qwen-3.8-27b']);
const POLICY_UNAVAILABLE = 'Provider policy lock active. Restore the unreadable or invalid smart-router/state.json before using hosted APIs.';

function defaultPersisted(): PersistedRouterState {
  return {
    config: { ...DEFAULT_SMART_ROUTER_CONFIG, allowEnvKeyOptIn: false },
    openrouterCustomModels: [],
    cerebrasCooldownUntilMs: null,
    totals: {
      routedTurns: 0,
      cerebrasTurns: 0,
      frontierTurns: 0,
      escalationsToFrontier: 0,
      zeroTokenAbilityHits: 0,
      savedUsd: 0,
      savedMs: 0,
      subscriptionTokensSaved: 0,
    },
    recentDecisions: [],
  };
}

export class SmartRouterStore {
  private protector: KeyProtector | null = null;

  constructor(private readonly resolveStateRoot: () => string) {}

  setKeyProtector(protector: KeyProtector): void {
    this.protector = protector;
  }

  private dir(): string {
    return join(this.resolveStateRoot(), 'smart-router');
  }

  private stateFile(): string {
    return join(this.dir(), 'state.json');
  }

  private cerebrasKeyFile(): string {
    return join(this.dir(), 'cerebras.key');
  }

  private openRouterKeyFile(): string {
    return join(this.dir(), 'openrouter.key');
  }

  // Only a genuinely absent file means first launch. An unreadable policy
  // must never silently clear a spend lock, cooldown or consent preference.
  private readState(): PersistedRouterState | null {
    try {
      const file = this.stateFile();
      const entry = lstatSync(file, { throwIfNoEntry: false });
      if (!entry) {
        const dir = lstatSync(dirname(file), { throwIfNoEntry: false });
        return !dir || dir.isDirectory() ? defaultPersisted() : null;
      }
      if (!entry.isFile()) return null;
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedRouterState>;
      const base = defaultPersisted();
      const cfg = raw?.config;
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg) ||
          !VALID_MODES.has(cfg.mode) || typeof cfg.zeroApiSpend !== 'boolean' ||
          (cfg.allowEnvKeyOptIn !== undefined && typeof cfg.allowEnvKeyOptIn !== 'boolean') ||
          (cfg.cerebrasModel !== undefined && !VALID_CEREBRAS_MODELS.has(cfg.cerebrasModel)) ||
          (cfg.preferredFrontier !== undefined && !VALID_FRONTIERS.has(cfg.preferredFrontier)) ||
          (cfg.openrouterDefaultModel !== undefined && !isValidOpenRouterModelId(cfg.openrouterDefaultModel)) ||
          (raw.cerebrasCooldownUntilMs != null && (!Number.isFinite(raw.cerebrasCooldownUntilMs) || raw.cerebrasCooldownUntilMs < 0))) {
        return null;
      }
      const customModels = Array.isArray(raw.openrouterCustomModels)
        ? raw.openrouterCustomModels.filter(isValidOpenRouterModelId).slice(0, 64)
        : [];
      return {
        config: {
          ...base.config,
          ...cfg,
        },
        openrouterCustomModels: customModels,
        cerebrasCooldownUntilMs: typeof raw.cerebrasCooldownUntilMs === 'number' ? raw.cerebrasCooldownUntilMs : null,
        totals: {
          routedTurns: Number(raw.totals?.routedTurns ?? 0) || 0,
          cerebrasTurns: Number(raw.totals?.cerebrasTurns ?? 0) || 0,
          frontierTurns: Number(raw.totals?.frontierTurns ?? 0) || 0,
          escalationsToFrontier: Number(raw.totals?.escalationsToFrontier ?? 0) || 0,
          zeroTokenAbilityHits: Number(raw.totals?.zeroTokenAbilityHits ?? 0) || 0,
          savedUsd: Number(raw.totals?.savedUsd ?? 0) || 0,
          savedMs: Number(raw.totals?.savedMs ?? 0) || 0,
          subscriptionTokensSaved: Number(raw.totals?.subscriptionTokensSaved ?? 0) || 0,
        },
        recentDecisions: Array.isArray(raw.recentDecisions) ? raw.recentDecisions.slice(0, 50) : [],
      };
    } catch {
      return null;
    }
  }

  private editableState(): PersistedRouterState {
    const state = this.readState();
    if (!state) throw new Error(POLICY_UNAVAILABLE);
    return state;
  }

  private writeState(state: PersistedRouterState): void {
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    writeFileSync(this.stateFile(), JSON.stringify(state, null, 2), { mode: 0o600 });
  }

  private readEncryptedFile(filePath: string): string | null {
    try {
      if (!existsSync(filePath)) return null;
      const stored = readFileSync(filePath, 'utf8').trim();
      if (!stored) return null;
      if (stored.startsWith('enc:') && this.protector) {
        return this.protector.unwrap(stored.slice(4)).trim() || null;
      }
      if (stored.startsWith('disposable:')) {
        return Buffer.from(stored.slice('disposable:'.length), 'base64').toString('utf8').trim() || null;
      }
    } catch {
      /* fail closed */
    }
    return null;
  }

  private writeEncryptedFile(filePath: string, apiKey: string | null, opts: { allowDisposablePlain?: boolean }): void {
    mkdirSync(this.dir(), { recursive: true, mode: 0o700 });
    const cleaned = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!cleaned) {
      rmSync(filePath, { force: true });
    } else if (this.protector) {
      writeFileSync(filePath, `enc:${this.protector.wrap(cleaned)}`, { mode: 0o600 });
    } else if (opts.allowDisposablePlain) {
      writeFileSync(filePath, `disposable:${Buffer.from(cleaned, 'utf8').toString('base64')}`, { mode: 0o600 });
    } else {
      throw new Error('OS Keychain encryption (safeStorage) is unavailable; refusing to store API key on disk.');
    }
  }

  /** Whether env-var API keys may stand in for stored ones (not part of the shared snapshot type). */
  allowsEnvKeys(): boolean {
    return this.readState()?.config.allowEnvKeyOptIn === true;
  }

  getCerebrasApiKey(): string | null {
    const state = this.readState();
    if (!state) return null;
    const stored = this.readEncryptedFile(this.cerebrasKeyFile());
    if (stored) return stored;
    if (state.config.allowEnvKeyOptIn && process.env.CEREBRAS_API_KEY?.trim()) {
      return process.env.CEREBRAS_API_KEY.trim();
    }
    return null;
  }

  setCerebrasApiKey(apiKey: string | null, opts: { allowDisposablePlain?: boolean } = {}): SmartRouterStateSnapshot {
    const state = this.readState();
    if (!state && apiKey?.trim()) throw new Error(POLICY_UNAVAILABLE);
    this.writeEncryptedFile(this.cerebrasKeyFile(), apiKey, opts);
    if (!state) return this.snapshot();
    state.cerebrasCooldownUntilMs = null;
    this.writeState(state);
    return this.snapshot();
  }

  getOpenRouterApiKey(): string | null {
    const state = this.readState();
    if (!state) return null;
    const stored = this.readEncryptedFile(this.openRouterKeyFile());
    if (stored) return stored;
    if (state.config.allowEnvKeyOptIn && process.env.OPENROUTER_API_KEY?.trim()) {
      return process.env.OPENROUTER_API_KEY.trim();
    }
    return null;
  }

  setOpenRouterApiKey(apiKey: string | null, opts: { allowDisposablePlain?: boolean } = {}): SmartRouterStateSnapshot {
    if (apiKey?.trim()) this.editableState();
    this.writeEncryptedFile(this.openRouterKeyFile(), apiKey, opts);
    return this.snapshot();
  }

  addOpenRouterCustomModel(modelId: string): SmartRouterStateSnapshot {
    const trimmed = modelId.trim();
    if (!isValidOpenRouterModelId(trimmed)) {
      throw new Error('Enter a valid OpenRouter model slug, e.g. deepseek/deepseek-r1 or z-ai/glm-5.3:free.');
    }
    const state = this.editableState();
    state.openrouterCustomModels = [trimmed, ...state.openrouterCustomModels.filter((m) => m !== trimmed)].slice(0, 64);
    state.config = { ...state.config, openrouterDefaultModel: trimmed };
    this.writeState(state);
    return this.snapshot();
  }

  allowsMeteredApi(): boolean {
    const config = this.readState()?.config;
    return Boolean(config && !config.zeroApiSpend && config.mode !== 'subscriptions-only');
  }

  /** A Token Pass is paid by the month and its requests stop when it runs out, so Zero API spend leaves it on. */
  allowsTokenPass(): boolean {
    return this.readState() !== null;
  }

  tokenPassModel(): string {
    const picked = this.readState()?.config.tokenPassModel;
    return isTokenPassModel(picked) ? picked : TOKEN_PASS_MODELS[0][0];
  }

  isCerebrasDisabledByPolicy(): { disabled: boolean; reason?: string } {
    const state = this.readState();
    if (!state) return { disabled: true, reason: POLICY_UNAVAILABLE };
    if (state.config.zeroApiSpend || state.config.mode === 'subscriptions-only') {
      return { disabled: true, reason: '$0 API Lock is enabled — Cerebras metered API calls are paused.' };
    }
    if (state.cerebrasCooldownUntilMs && state.cerebrasCooldownUntilMs > Date.now()) {
      return { disabled: true, reason: 'Cerebras is in temporary cooldown after a quota or credit error.' };
    }
    return { disabled: false };
  }

  isOpenRouterDisabledByPolicy(model?: string): { disabled: boolean; reason?: string } {
    const state = this.readState();
    if (!state) return { disabled: true, reason: POLICY_UNAVAILABLE };
    if ((state.config.zeroApiSpend || state.config.mode === 'subscriptions-only') && !isFreeOpenRouterModel(model)) {
      return {
        disabled: true,
        reason: '$0 API Lock is enabled — choose a `:free` OpenRouter model (e.g. z-ai/glm-5.3:free) or unlock paid APIs.',
      };
    }
    return { disabled: false };
  }

  configure(
    patch: Partial<
      SmartRouterConfig & {
        readonly allowEnvKeyOptIn?: boolean;
        readonly clearCooldown?: boolean;
      }
    >,
  ): SmartRouterStateSnapshot {
    const state = this.editableState();
    state.config = {
      mode: patch.mode && VALID_MODES.has(patch.mode) ? patch.mode : state.config.mode,
      zeroApiSpend: typeof patch.zeroApiSpend === 'boolean' ? patch.zeroApiSpend : state.config.zeroApiSpend,
      cerebrasModel: patch.cerebrasModel && VALID_CEREBRAS_MODELS.has(patch.cerebrasModel) ? patch.cerebrasModel : state.config.cerebrasModel,
      openrouterDefaultModel: isValidOpenRouterModelId(patch.openrouterDefaultModel)
        ? patch.openrouterDefaultModel
        : state.config.openrouterDefaultModel,
      tokenPassModel: isTokenPassModel(patch.tokenPassModel) ? patch.tokenPassModel : state.config.tokenPassModel,
      preferredFrontier: patch.preferredFrontier && VALID_FRONTIERS.has(patch.preferredFrontier) ? patch.preferredFrontier : state.config.preferredFrontier,
      allowEnvKeyOptIn: typeof patch.allowEnvKeyOptIn === 'boolean' ? patch.allowEnvKeyOptIn : state.config.allowEnvKeyOptIn,
    };
    if (patch.clearCooldown || patch.zeroApiSpend === false) {
      state.cerebrasCooldownUntilMs = null;
    }
    this.writeState(state);
    return this.snapshot();
  }

  markCooldown(durationMs: number): void {
    if (durationMs <= 0) return;
    const state = this.readState();
    if (!state) return;
    state.cerebrasCooldownUntilMs = Date.now() + durationMs;
    this.writeState(state);
  }

  recordZeroTokenAbilityHit(savedUsd = 0.024, savedMs = 14_000): void {
    const state = this.readState();
    if (!state) return;
    state.totals.routedTurns += 1;
    state.totals.zeroTokenAbilityHits += 1;
    state.totals.savedUsd = Math.round((state.totals.savedUsd + savedUsd) * 1_000_000) / 1_000_000;
    state.totals.savedMs += savedMs;
    this.writeState(state);
  }

  recordDecision(entry: SmartRouterLedgerEntry, subscriptionTokensSaved = 0): void {
    const state = this.readState();
    if (!state) return;
    state.totals.routedTurns += 1;
    if (entry.finalProvider === 'cerebras') state.totals.cerebrasTurns += 1;
    else state.totals.frontierTurns += 1;
    if (entry.escalated) state.totals.escalationsToFrontier += 1;
    state.totals.savedUsd = Math.round((state.totals.savedUsd + Math.max(0, entry.savedUsd)) * 1_000_000) / 1_000_000;
    state.totals.savedMs += Math.max(0, Math.round(entry.savedMs));
    state.totals.subscriptionTokensSaved += Math.max(0, Math.round(subscriptionTokensSaved));
    state.recentDecisions = [entry, ...state.recentDecisions].slice(0, 50);
    this.writeState(state);
  }

  snapshot(): SmartRouterStateSnapshot {
    const loaded = this.readState();
    const state = loaded ?? defaultPersisted();
    if (!loaded) state.config = { ...state.config, mode: 'subscriptions-only', zeroApiSpend: true };
    let cerebrasSource: 'keychain' | 'env-opt-in' | 'none' = 'none';
    if (existsSync(this.cerebrasKeyFile()) && this.getCerebrasApiKey()) cerebrasSource = 'keychain';
    else if (state.config.allowEnvKeyOptIn && process.env.CEREBRAS_API_KEY?.trim()) cerebrasSource = 'env-opt-in';

    let openRouterSource: 'keychain' | 'env-opt-in' | 'none' = 'none';
    if (existsSync(this.openRouterKeyFile()) && this.getOpenRouterApiKey()) openRouterSource = 'keychain';
    else if (state.config.allowEnvKeyOptIn && process.env.OPENROUTER_API_KEY?.trim()) openRouterSource = 'env-opt-in';

    return {
      config: {
        mode: state.config.mode,
        zeroApiSpend: state.config.zeroApiSpend,
        cerebrasModel: state.config.cerebrasModel,
        openrouterDefaultModel: state.config.openrouterDefaultModel,
        preferredFrontier: state.config.preferredFrontier,
      },
      cerebrasKeyConfigured: cerebrasSource !== 'none',
      cerebrasKeySource: cerebrasSource,
      openrouterKeyConfigured: openRouterSource !== 'none',
      openrouterKeySource: openRouterSource,
      openrouterCustomModels: state.openrouterCustomModels,
      cerebrasCooldownUntilMs:
        state.cerebrasCooldownUntilMs && state.cerebrasCooldownUntilMs > Date.now()
          ? state.cerebrasCooldownUntilMs
          : null,
      totals: state.totals,
      recentDecisions: state.recentDecisions,
    };
  }

  previewRoute(opts: {
    readonly prompt: string;
    readonly currentRoom?: WorkspaceAgentKey;
    readonly userSelection?: { readonly model?: string; readonly reasoningEffort?: string };
    readonly providers: ConnectedWorkspaceProviders;
    readonly hasIslxSpec?: boolean;
    readonly touchedPaths?: readonly string[];
  }): SmartRouteDecision {
    const snap = this.snapshot();
    return decideSmartModelRoute({
      prompt: opts.prompt,
      currentRoom: opts.currentRoom ?? 'codex',
      userSelection: opts.userSelection,
      config: snap.config,
      providers: {
        ...opts.providers,
        cerebras: opts.providers.cerebras && snap.cerebrasKeyConfigured && !snap.config.zeroApiSpend,
        openrouter: Boolean(opts.providers.openrouter && snap.openrouterKeyConfigured),
        cerebrasCooldownUntilMs: snap.cerebrasCooldownUntilMs,
      },
      hasIslxSpec: opts.hasIslxSpec,
      touchedPaths: opts.touchedPaths,
    });
  }

  classifyOnly(prompt: string, hasIslxSpec = false) {
    return classifyTaskForSmartRouting({ prompt, hasIslxSpec });
  }
}

let sharedStore: SmartRouterStore | undefined;

export function getSharedSmartRouterStore(fallbackRoot?: () => string): SmartRouterStore {
  if (!sharedStore) {
    sharedStore = new SmartRouterStore(
      fallbackRoot ?? (() => process.env.JARGONAUT_STATE_ROOT ?? process.env.ISLX_STATE_DIR ?? process.cwd()),
    );
  }
  return sharedStore;
}
