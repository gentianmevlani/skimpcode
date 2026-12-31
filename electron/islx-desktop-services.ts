import { readOwnName } from './own-name.js';
import { agentSessions as countAgentSessions, reviewSources } from './agent-sessions.js';
import { createBuilderReview } from './builder-review.js';
import { migrationService } from './morf-migration.js';
import type { MorfRequest } from '../shared/morf-migration.js';
/**
 * Desktop services behind the SkimpCode v4 workspace (`electron/islx-desktop-services.ts`).
 *
 * Real backends for what the v4 shell shows: offline license billing, OS-keychain encrypted provider
 * keys, the per-repository Morf canvas, the 3D code atlas, the OpenRouter model catalog and voice
 * dictation (OpenAI or Groq transcription). Keys stay in the main process: the renderer only ever
 * learns whether one is configured and where it came from.
 */
import { requestCompletion } from './tab-complete.js';
import { app, BrowserWindow, dialog, ipcMain, nativeImage, safeStorage, shell, systemPreferences, type OpenDialogOptions } from 'electron';
import { decryptSecret } from './legacy-safe-storage.js';
import { sealServers } from './mcp-servers.js';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { isValidOpenRouterModelId } from '../agent-hub/runtimes/openrouter.js';
import { applyCanvasOp, isCanvasKey, parseCanvasOp } from '../src/workspace/morf/apps/desktop/shared/canvas-artifacts.js';
import { extractWav16kPcm, transcribeLocalPcm } from './pilot-local-live.js';
import type { AgentApp } from './agent-app.js';
import { saveAs } from './save-as.js';
import { servingModels } from './picker-models.js';
import {
  agentAccounts,
  agentSignIn,
  binaries,
  connectEmailAccounts,
  invalidateAgentAccountsCache,
  localModelsAsync,
  probeAgentLogins,
  AGY_USAGE_DISPLAY_MS,
  providerPlanUsage,
  type AgentId,
} from './agent-accounts.js';
import { VibeCheck, vibeWorker } from './vibecheck.js';
import { careRemoveWorktree, careScan, careStorage, careTidy, careTrash, tidyLine } from './jargonaut-care.js';
import { createGithubConnector } from './github-connector.js';
import { registerMyBusiness } from '@skimpcode/my-business-host';
import { askSignedInAgent } from './creative-subscription.js';
import { createFeedsHost } from './feeds/feeds-host.js';
import { HomeFeeds, registerHomeFeedsIpc, type HomeFeedFetch } from './feeds/home-feeds.js';
import { createPublicFeedsHost } from './feeds/public-feeds-host.js';
import { SmartRouterStore, type KeyProtector } from './smart-router-store.js';
import { WorkspaceAtlas } from './workspace-atlas.js';
import { buildIntelligenceEfficiencyReport, renderIntelligenceEfficiencyExport, type IntelligenceEfficiencyExportFormat } from './intelligence-efficiency-store.js';
import type { EfficiencyFilters } from '../shared/intelligence-efficiency-ledger.js';
import { liveExecutionEnabled } from './provider-policy.js';
import { createMarketplace } from '../packages/exo-reflexes/src/absorb-marketplace.mjs';
import { absolute, gitBranches, gitDiff, gitSwitch, listWorktrees, loadCanvas, repositoryRoot, saveCanvas } from './workspace-repo.js';
import { addAccount, addSavedEmail, listSavedEmails, removeAccount, removeSavedEmail, signInScript } from './agent-logins.js';

let ownName: Promise<string> | undefined;

type VoiceKeyProvider = 'openai' | 'groq';
/** Keys this module stores itself (OpenRouter and Cerebras live in SmartRouterStore). */
export type StoredKeyProvider = VoiceKeyProvider | 'github' | 'anthropic' | 'google' | 'higgsfield' | 'elevenlabs' | 'xai' | 'tokenpass';
const KEY_ENV: Readonly<Record<StoredKeyProvider, string>> = { openai: 'OPENAI_API_KEY', groq: 'GROQ_API_KEY', github: 'GITHUB_TOKEN', anthropic: 'ANTHROPIC_API_KEY', google: 'GEMINI_API_KEY', higgsfield: 'HF_KEY', elevenlabs: 'ELEVENLABS_API_KEY', xai: 'XAI_API_KEY', tokenpass: 'TOKEN_PASS_API_KEY' };
const VOICE_ENGINES: Readonly<Record<VoiceKeyProvider, { label: string; url: string; model: string; env: string }>> = {
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1/audio/transcriptions', model: 'gpt-4o-mini-transcribe', env: 'OPENAI_API_KEY' },
  groq: { label: 'Groq', url: 'https://api.groq.com/openai/v1/audio/transcriptions', model: 'whisper-large-v3-turbo', env: 'GROQ_API_KEY' },
};
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const CATALOG_TTL_MS = 15 * 60_000;

export interface OpenRouterCatalogModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly context: number | null;
  readonly promptUsdPerM: number | null;
  readonly completionUsdPerM: number | null;
  readonly free: boolean;
  /** Listing date (epoch ms), weights published, and the scores OpenRouter carries (see benchOf). */
  readonly created?: number | null;
  readonly openWeight?: boolean;
  readonly bench?: { readonly intelligence: number | null; readonly codeElo: number | null; readonly domains: readonly (number | null)[] } | null;
}

/** Artificial Analysis domain indexes, in the order the model board plots them. */
export const BENCH_DOMAINS = ['finance_and_accounting', 'strategy_and_ops', 'legal', 'healthcare_and_medical', 'engineering', 'economics'] as const;

const num = (raw: unknown, max: number): number | null => {
  const n = Number(raw);
  return raw != null && Number.isFinite(n) && n >= 0 && n <= max ? n : null;
};

/**
 * Artificial Analysis intelligence index (0-100) and Design Arena's coding Elo, from OpenRouter's `benchmarks`.
 * OpenRouter also has AA coding/agentic index slots, but leaves them null for every model (checked 2026-12-11).
 */
const benchOf = (raw: unknown): OpenRouterCatalogModel['bench'] => {
  const b = raw as { artificial_analysis?: Record<string, unknown>; design_arena?: unknown } | null;
  const arena = Array.isArray(b?.design_arena) ? (b.design_arena as Record<string, unknown>[]) : [];
  const code = arena.find((e) => e?.arena === 'models' && e?.category === 'codecategories');
  const aa = b?.artificial_analysis;
  const out = { intelligence: num(aa?.intelligence_index, 100), codeElo: num(code?.elo, 4000), domains: BENCH_DOMAINS.map((d) => num(aa?.[`${d}_index`], 100)) };
  return out.intelligence !== null || out.codeElo !== null ? out : null;
};

const perMillion = (raw: unknown): number | null => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1000) / 1000 : null;
};

export function registerIslxDesktopServices(opts: {
  readonly stateDir: string;
  /** SkimpCode's own window, where an agent starts a new thread. */
  readonly studioWindow?: () => BrowserWindow | null;
  /** The app an agent's session request is about, if it is about one. */
  readonly agentApp?: (request: string) => AgentApp | null;
}): {
  readonly layoutKey: () => string | null;
  readonly providerKey: (p: StoredKeyProvider | 'openrouter') => string | null;
  readonly tokenPassModel: () => string;
  /** Opens a new thread for this request in SkimpCode's window; says what it started, or throws why not. */
  readonly startAgentSession: (request: string) => Promise<string>;
} {
  const stateDir = opts.stateDir;
  // Same roots the workspace host's provider router reads (`<stateDir>/smart-router`).
  const router = new SmartRouterStore(() => stateDir);
  const disposable = Boolean(process.env.JARGONAUT_STATE_ROOT || process.env.ISLX_BACKGROUND_TEST === '1');
  let protector: KeyProtector | null = null;
  // Disposable test state never touches the owner's Keychain.
  if (!disposable && safeStorage.isEncryptionAvailable()) {
    protector = {
      wrap: (text) => safeStorage.encryptString(text).toString('base64'),
      unwrap: (cipher) => decryptSecret(Buffer.from(cipher, 'base64')),
    };
    router.setKeyProtector(protector);
    try { sealServers(stateDir, protector); } catch (err) { console.warn(`[mcp-servers] not sealed yet: ${String(err)}`); }
  }


  /* ---------- stored keys (same file format as SmartRouterStore: enc:<safeStorage> | disposable:<b64>) ---------- */
  const voiceKeyFile = (p: StoredKeyProvider) => join(stateDir, 'smart-router', `${p}.key`);
  const readVoiceKey = (p: StoredKeyProvider): { key: string | null; source: 'stored' | 'env' | 'none' } => {
    try {
      const file = voiceKeyFile(p);
      if (existsSync(file)) {
        const raw = readFileSync(file, 'utf8').trim();
        const key = raw.startsWith('enc:') && protector
          ? protector.unwrap(raw.slice(4)).trim()
          : raw.startsWith('disposable:')
            ? Buffer.from(raw.slice('disposable:'.length), 'base64').toString('utf8').trim()
            : '';
        if (key) return { key, source: 'stored' };
      }
    } catch {
      /* fail closed */
    }
    const env = process.env[KEY_ENV[p]]?.trim();
    return env && router.allowsEnvKeys() ? { key: env, source: 'env' } : { key: null, source: 'none' };
  };
  const writeVoiceKey = (p: StoredKeyProvider, key: string | null) => {
    const file = voiceKeyFile(p);
    const cleaned = (key ?? '').trim();
    if (!cleaned) return rmSync(file, { force: true });
    if (cleaned.length > 512 || /\s/.test(cleaned)) throw new Error('That does not look like an API key.');
    mkdirSync(join(stateDir, 'smart-router'), { recursive: true, mode: 0o700 });
    if (protector) writeFileSync(file, `enc:${protector.wrap(cleaned)}`, { mode: 0o600 });
    else if (disposable) writeFileSync(file, `disposable:${Buffer.from(cleaned, 'utf8').toString('base64')}`, { mode: 0o600 });
    else throw new Error('OS Keychain encryption is unavailable; refusing to store the key on disk.');
  };

  const meteredKey = (p: StoredKeyProvider | 'openrouter') =>
    !(p === 'tokenpass' ? router.allowsTokenPass() : router.allowsMeteredApi()) ? null : p === 'openrouter' ? router.getOpenRouterApiKey() : readVoiceKey(p).key;
  const providerKeys = () => {
    const snap = router.snapshot();
    const voice = (p: StoredKeyProvider) => ({ configured: readVoiceKey(p).source !== 'none', source: readVoiceKey(p).source });
    return {
      openrouter: { configured: snap.openrouterKeyConfigured, source: snap.openrouterKeySource },
      cerebras: { configured: snap.cerebrasKeyConfigured, source: snap.cerebrasKeySource },
      openai: voice('openai'),
      groq: voice('groq'),
      github: voice('github'),
      anthropic: voice('anthropic'),
      google: voice('google'),
      higgsfield: voice('higgsfield'),
      elevenlabs: voice('elevenlabs'),
      xai: voice('xai'),
      tokenpass: voice('tokenpass'),
      allowEnvKeyOptIn: router.allowsEnvKeys(),
      zeroApiSpend: snap.config.zeroApiSpend,
      subscriptionsOnly: snap.config.mode === 'subscriptions-only',
      openrouterDefaultModel: snap.config.openrouterDefaultModel,
      tokenPassModel: router.tokenPassModel(),
      encryptedAtRest: Boolean(protector),
    };
  };

  /* ---------- OpenRouter catalog ---------- */
  let catalog: { at: number; models: readonly OpenRouterCatalogModel[] } | null = null;
  const openRouterModels = async (force: boolean) => {
    if (catalog && !force && Date.now() - catalog.at < CATALOG_TTL_MS) return { ok: true as const, models: catalog.models, fetchedAt: catalog.at };
    try {
      const res = await fetch('https://openrouter.ai/api/v1/models', { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
      const body = (await res.json()) as { data?: Array<Record<string, unknown>> };
      const models: OpenRouterCatalogModel[] = [];
      for (const m of body.data ?? []) {
        const id = m.id;
        if (!isValidOpenRouterModelId(id)) continue;
        const pricing = (m.pricing ?? {}) as Record<string, unknown>;
        const promptUsdPerM = perMillion(pricing.prompt);
        const completionUsdPerM = perMillion(pricing.completion);
        models.push({
          id,
          name: String(m.name ?? id).slice(0, 120),
          provider: id.split('/')[0] ?? 'other',
          context: Number.isFinite(Number(m.context_length)) ? Number(m.context_length) : null,
          promptUsdPerM,
          completionUsdPerM,
          free: id.endsWith(':free') || (promptUsdPerM === 0 && completionUsdPerM === 0),
          created: Number(m.created) > 0 ? Number(m.created) * 1000 : null,
          openWeight: m.is_open_weight === true,
          bench: benchOf(m.benchmarks),
        });
      }
      catalog = { at: Date.now(), models };
      return { ok: true as const, models, fetchedAt: catalog.at };
    } catch (err) {
      if (catalog) return { ok: true as const, models: catalog.models, fetchedAt: catalog.at, stale: true };
      return { ok: false as const, reason: `Could not load the OpenRouter catalog: ${err instanceof Error ? err.message : String(err)}` };
    }
  };

  /* ---------- voice dictation (free local Whisper / Moonshine first; optional OpenAI / Groq cloud) ---------- */
  const transcribe = (rawBytes: unknown, rawMime: unknown, rawLang: unknown, rawEngine: unknown) =>
    transcribeVoiceAudio({
      rawBytes,
      rawMime,
      rawLang,
      rawEngine,
      zeroApiSpend: !router.allowsMeteredApi(),
      readKey: (id) => readVoiceKey(id).key,
    });

  const micAccess = async (): Promise<string> => {
    if (process.platform !== 'darwin') return 'granted';
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status !== 'not-determined') return status;
    return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied';
  };

  const cameraAccess = async (): Promise<string> => {
    if (process.platform !== 'darwin') return 'granted';
    const status = systemPreferences.getMediaAccessStatus('camera');
    if (status !== 'not-determined') return status;
    return (await systemPreferences.askForMediaAccess('camera')) ? 'granted' : 'denied';
  };

  /* ---------- opening workspaces: folder / file pickers and GitHub ---------- */
  // Marketplace: browse installed Claude Code marketplaces; per-project installs (packages/exo-reflexes/src/absorb-marketplace.mjs).
  // Created on first use, so a bad state file can only fail a marketplace call, never app start.
  let marketCache: ReturnType<typeof createMarketplace> | null = null;
  const market = () => (marketCache ??= createMarketplace({ stateDir }));
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const github = createGithubConnector({ readToken: () => readVoiceKey('github'), allowGhCli: !disposable });
  const feeds = createFeedsHost({
    stateDir,
    protector,
    disposable,
    githubToken: async () => (await github.token()).key,
    openExternal: (url) => shell.openExternal(url),
    pulse: async () => null,
    seed: process.env.SKIMPCODE_SEED_FEEDS === '1',
  });
  if (!disposable && !process.env.ISLX_STATE_DIR?.trim()) feeds.adoptPulse(join(homedir(), 'Library/Application Support/PulseWidget/config.json'));
  const publicFeeds = createPublicFeedsHost({
    stateDir,
    ask: (prompt, accept) => askSignedInAgent(prompt, accept, 180_000),
    shrink: (bytes, max = 360) => {
      const img = nativeImage.createFromBuffer(bytes);
      if (img.isEmpty()) return '';
      const { width } = img.getSize();
      return `data:image/jpeg;base64,${(width > max ? img.resize({ width: max, quality: 'good' }) : img).toJPEG(78).toString('base64')}`;
    },
    openExternal: (url) => shell.openExternal(url),
    openPath: (path) => shell.openPath(path),
    pickApps: async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const options: OpenDialogOptions = { title: 'Add apps to Home', buttonLabel: 'Add', defaultPath: '/Applications', filters: [{ name: 'Applications', extensions: ['app'] }], properties: ['openFile', 'multiSelections'] };
      const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      return res.canceled ? [] : res.filePaths;
    },
  });
  // Headless runs cannot answer a dialog; the e2e harness (same process) names the pick instead.
  const testPick = (): string | null | undefined => (process.env.ISLX_BACKGROUND_TEST === '1' ? process.env.ISLX_E2E_PICK_PATH?.trim() || null : undefined);
  const ask = async (event: Electron.IpcMainInvokeEvent, options: OpenDialogOptions): Promise<string | null> => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const res = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return res.canceled ? null : (res.filePaths[0] ?? null);
  };
  const startIn = (raw: unknown) => (typeof raw === 'string' && isAbsolute(raw) && existsSync(raw) ? raw : homedir());
  let cloneParent: string | null = null;
  const defaultCloneParent = () => cloneParent ?? ['dev', 'Developer', 'code', 'src'].map((d) => join(homedir(), d)).find((d) => existsSync(d)) ?? homedir();
  const gitTop = (dir: string) =>
    new Promise<string>((done) =>
      execFile('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeout: 5_000 }, (err, out) => done(err ? dir : String(out).trim() || dir)),
    );

  /** Irreversible or outward actions ask the owner in a native dialog, never the page. */
  const confirmOwner = async (event: Electron.IpcMainInvokeEvent, message: string, detail: string, yes = 'Remove') => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { type: 'warning' as const, buttons: ['Cancel', yes], defaultId: 0, cancelId: 0, message, detail };
    const res = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return res.response === 1;
  };
  const builderReview = createBuilderReview({ stateDir, sources: () => reviewSources(stateDir) });
  // Nobody would see its answer, so it should not go on using their plan.
  app.once('will-quit', () => { void builderReview({ op: 'stop' }); });
  const migration = migrationService(stateDir, disposable);
  const atlas = new WorkspaceAtlas();
  const vibe = new VibeCheck({
    dir: join(stateDir, 'vibecheck'),
    run: vibeWorker(join(dirname(fileURLToPath(import.meta.url)), 'vibecheck-worker.cjs')),
    publish: (result) => { for (const win of BrowserWindow.getAllWindows()) win.webContents.send('islx:vibecheck-result', result); },
  });
  app.once('will-quit', () => vibe.dispose());
  const handlers: Record<string, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown> = {
    morfMigration: (event, req) => migration.run(req as MorfRequest, event.sender.id, () => ask(event, {
      title: 'Choose a Morf transfer or business backup', properties: ['openFile'], filters: [{ name: 'Morf JSON', extensions: ['json'] }],
    })),

    smartRouterState: () => router.snapshot(),
    smartRouterConfigure: (_e, patch) => router.configure(patch && typeof patch === 'object' ? (patch as Parameters<SmartRouterStore['configure']>[0]) : {}),
    smartRouterSetCerebrasKey: (_e, key) => router.setCerebrasApiKey(typeof key === 'string' ? key : null, { allowDisposablePlain: disposable }),
    smartRouterSetOpenRouterKey: (_e, key) => router.setOpenRouterApiKey(typeof key === 'string' ? key : null, { allowDisposablePlain: disposable }),
    smartRouterAddOpenRouterModel: (_e, model) => router.addOpenRouterCustomModel(typeof model === 'string' ? model : ''),

    canvasState: (_e, key) => (isCanvasKey(key) ? { ok: true, state: loadCanvas(stateDir, key) } : { ok: false, reason: 'Unknown canvas.' }),
    canvasApply: (event, key, rawOp) => {
      if (!isCanvasKey(key)) return { ok: false, reason: 'Unknown canvas.' };
      const op = parseCanvasOp(rawOp, key);
      if (!op) return { ok: false, reason: 'That canvas change is not valid.' };
      const result = applyCanvasOp(loadCanvas(stateDir, key), op, { actor: 'owner', now: new Date(), newId: () => randomUUID().slice(0, 12) });
      if (result.ok) {
        saveCanvas(stateDir, key, result.state);
        if (!event.sender.isDestroyed()) event.sender.send('workspace:canvas-changed', result.state);
      }
      return result;
    },

    atlasQuery: async (_e, folder, op, a, b) => atlas.query(await repositoryRoot(folder), op, a, b),
    atlasRevealFile: async (_e, folder, file) => shell.showItemInFolder(await atlas.revealPath(await repositoryRoot(folder), file)),
    atlasOpenFile: async (_e, folder, file) => {
      const target = await atlas.revealPath(await repositoryRoot(folder), file);
      const err = await shell.openPath(target);
      if (err) shell.showItemInFolder(target);
      return err || '';
    },
    listWorktrees: (_e, root) => listWorktrees(absolute(root)),
    gitDiff: (_e, root) => gitDiff(absolute(root)),
  };
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.removeHandler(`workspace:${name}`);
    ipcMain.handle(`workspace:${name}`, handler);
  }

  // Studio Home's news, videos and markets cards: Morf's own feeds (electron/feeds/home-feeds.ts), on Morf's channels.
  registerHomeFeedsIpc(
    (channel, fn) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, (_e, ...args) => fn(...args)); },
    new HomeFeeds({ fetch: fetch as unknown as HomeFeedFetch, pagePicture: publicFeeds.pagePicture }),
    (url) => shell.openExternal(url),
  );

  // My Business (src/workspace/morf-business/host.ts): this Mac's texts and mail, the business's files, QuickBooks and Stripe.
  registerMyBusiness({
    handle: (channel, fn) => { ipcMain.removeHandler(channel); ipcMain.handle(channel, fn); },
    dataDir: join(stateDir, 'my-business'),
    personal: !disposable && !process.env.ISLX_STATE_DIR?.trim(),
    key: (service) => feeds.key(service),
    ask: (prompt) => askSignedInAgent(prompt, (text) => text.trim() || null, 180_000),
  });

  // Agent SKIM1.0 on the desktop starts a thread: the workspace window opens it, so it shows like any other.
  const sessionReplies = new Map<string, (ok: boolean, text: string) => void>();
  ipcMain.on('islx:agent-session-done', (event, id: unknown, ok: unknown, text: unknown) => {
    if (event.sender !== opts.studioWindow?.()?.webContents) return;
    sessionReplies.get(String(id))?.(ok === true, String(text ?? ''));
  });
  const startAgentSession = (request: string) => new Promise<string>((resolve, reject) => {
    const win = opts.studioWindow?.();
    if (!win || win.isDestroyed()) {
      reject(new Error('Open SkimpCode to start a new session.'));
      return;
    }
    const id = randomUUID();
    const finish = (ok: boolean, text: string) => {
      clearTimeout(timer);
      sessionReplies.delete(id);
      if (ok) resolve(text);
      else reject(new Error(text || 'SkimpCode could not start the session.'));
    };
    const timer = setTimeout(() => finish(false, 'SkimpCode did not open the session.'), 30_000);
    sessionReplies.set(id, finish);
    // An app ("open Plumbline", "build a full-stack …") starts in a project of its own; anything else in the open one.
    win.webContents.send('islx:agent-session', { id, request, app: opts.agentApp?.(request) ?? null });
  });

  const islx: Record<string, (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown> = {
    intelligenceEfficiencyReport: (_e, rawOpts) => {
      const opts = (rawOpts ?? {}) as { filters?: EfficiencyFilters; periodStart?: string | null; periodEnd?: string | null; minVerifiedTasks?: number; timePeriod?: 'day' | 'week' | 'month' };
      const filters: EfficiencyFilters = { ...(opts.filters ?? {}) };
      return buildIntelligenceEfficiencyReport(stateDir, { filters, periodStart: opts.periodStart ?? filters.periodStart ?? null, periodEnd: opts.periodEnd ?? filters.periodEnd ?? null, minVerifiedTasks: opts.minVerifiedTasks ?? 1, timePeriod: opts.timePeriod ?? 'day' });
    },
    intelligenceEfficiencyExport: (_e, rawFormat, rawOpts) => {
      const format: IntelligenceEfficiencyExportFormat = rawFormat === 'csv' || rawFormat === 'markdown' ? rawFormat : 'json';
      const opts = (rawOpts ?? {}) as { filters?: EfficiencyFilters; periodStart?: string | null; periodEnd?: string | null; timePeriod?: 'day' | 'week' | 'month' };
      const filters: EfficiencyFilters = { ...(opts.filters ?? {}) };
      const report = buildIntelligenceEfficiencyReport(stateDir, { filters, periodStart: opts.periodStart ?? filters.periodStart ?? null, periodEnd: opts.periodEnd ?? filters.periodEnd ?? null, timePeriod: opts.timePeriod ?? 'day' });
      return renderIntelligenceEfficiencyExport(report, format);
    },
    gitBranches: async (_e, root) => gitBranches(await repositoryRoot(root)),
    gitSwitch: async (_e, root, branch, create) => gitSwitch(await repositoryRoot(root), branch, create),
    openRouterModels: (_e, force) => openRouterModels(force === true),
    agentSessions: () => countAgentSessions(stateDir),
    builderReview: (_e, action) => builderReview(action),
    agentAccounts: (_e, force) => agentAccounts({ force: force === true }),
    providerUsage: (_e, providerId, modelId, force) =>
      providerPlanUsage(typeof providerId === 'string' ? providerId : '', typeof modelId === 'string' ? modelId : null, { force: force === true, maxAgeMs: AGY_USAGE_DISPLAY_MS }),
    servingModels: (_e, force) => servingModels({ force: force === true }),
    localModels: (_e, force) => localModelsAsync(undefined, { force: force === true }),
    agentSignIn: (_e, id, opts) => {
      const o = opts && typeof opts === 'object' ? (opts as { switchAccount?: unknown; email?: unknown }) : null;
      return agentSignIn(id, o ? { switchAccount: o.switchAccount === true, email: typeof o.email === 'string' ? o.email.slice(0, 180) : null } : undefined);
    },
    jargonautScan: (_e, root) => careScan(root),
    jargonautStorage: (_e, root) => careStorage(root),
    jargonautRemoveWorktree: (event, root, path) => careRemoveWorktree(root, path, (message, detail) => confirmOwner(event, message, detail)),
    jargonautTrash: (event, root, path) => careTrash(root, path, (message, detail) => confirmOwner(event, message, detail), (p) => shell.trashItem(p)),
    jargonautSweep: async (event, root) => {
      const done = await careTidy(root, (message, detail) => confirmOwner(event, message, detail, 'Sweep'), (p) => shell.trashItem(p), undefined, true);
      return { line: tidyLine(done), declined: done.declined === true };
    },
    jargonautReveal: (_e, path) => { if (typeof path === 'string' && isAbsolute(path) && existsSync(path)) shell.showItemInFolder(path); },
    vibecheckScan: (_e, root, files) => vibe.turn(root, files),
    vibecheckLast: (_e, root) => vibe.last(root),
    vibecheckCheck: (_e, root, options) => vibe.check(root, options && typeof options === 'object' ? options : {}),
    vibecheckIgnore: (_e, root, entry) => vibe.ignore(root, entry),
    vibecheckWatch: (_e, root, on) => vibe.watch(root, on),
    vibecheckReality: (_e, root) => vibe.reality(root),
    vibecheckStructure: (_e, root) => vibe.structure(root),
    vibecheckRoast: (_e, root) => vibe.roast(root),
    vibecheckExport: async (event, root, format) => {
      const { text, name } = await vibe.report(root, format);
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = { title: 'Save the Code Check report', defaultPath: join(absolute(root), name) };
      return saveAs(text, {
        pick: async () => {
          const picked = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
          return picked.canceled || !picked.filePath ? null : picked.filePath;
        },
        sorry: async (message, detail) => {
          const box = { type: 'warning' as const, message, detail, buttons: ['Choose Another Place…', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true };
          return (win ? await dialog.showMessageBox(win, box) : await dialog.showMessageBox(box)).response === 0;
        },
      });
    },
    providerKeys: () => providerKeys(),
    setProviderKey: (_e, provider, key) => {
      const value = typeof key === 'string' ? key : null;
      if (provider === 'openrouter') router.setOpenRouterApiKey(value, { allowDisposablePlain: disposable });
      else if (provider === 'cerebras') router.setCerebrasApiKey(value, { allowDisposablePlain: disposable });
      else if (provider === 'openai' || provider === 'groq' || provider === 'github' || provider === 'anthropic' || provider === 'google' || provider === 'higgsfield' || provider === 'elevenlabs' || provider === 'xai' || provider === 'tokenpass') writeVoiceKey(provider, value);
      else throw new Error('Unknown provider.');
      return providerKeys();
    },
    // Studio Home's service widgets (electron/feeds/feeds-host.ts).
    ...feeds.handlers,
    // Studio Home's public feeds and pinned apps (electron/feeds/public-feeds-host.ts).
    ...publicFeeds.handlers,
    voiceMicAccess: () => micAccess(),
    cameraAccess: () => cameraAccess(),
    voiceTranscribe: (_e, bytes, mime, lang, engine) => transcribe(bytes, mime, lang, engine),
    desktopInfo: async () => ({
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: `${process.platform} ${process.arch}`,
      stateDir,
      liveProviderExec: liveExecutionEnabled(),
      zeroLiveSpend: process.env.ISLX_ZERO_LIVE_SPEND === '1',
      userName: await (ownName ??= readOwnName()),
    }),
    revealStateDir: () => shell.openPath(stateDir),

    pickFolder: async (event, from) => {
      const test = testPick();
      if (test !== undefined) return test && existsSync(test) && statSync(test).isDirectory() ? test : null;
      return ask(event, { title: 'Open a workspace folder', buttonLabel: 'Open', defaultPath: startIn(from), properties: ['openDirectory', 'createDirectory'] });
    },
    // A file opens its Git repository (or its folder) as the workspace, then the file in the editor.
    pickFile: async (event, from) => {
      const test = testPick();
      const file = test !== undefined ? test : await ask(event, { title: 'Open a file', buttonLabel: 'Open', defaultPath: startIn(from), properties: ['openFile'] });
      if (!file || !existsSync(file) || !statSync(file).isFile()) return null;
      const root = await gitTop(dirname(file));
      return { path: file, root, relPath: relative(root, file) };
    },
    agentLogins: (_e, agent, force) => probeAgentLogins(String(agent), { force: force === true }),
    signInAgentAccount: async (_e, agent, id) => {
      const a = String(agent);
      const bin = a === 'claude-code' || a === 'codex' ? binaries[a]() : null;
      invalidateAgentAccountsCache();
      const error = await shell.openPath(signInScript(a, String(id), undefined, { bin }));
      if (error) throw new Error(error);
    },
    addAgentAccount: (_e, agent, label, email) => {
      const a = String(agent);
      const bin = a === 'claude-code' || a === 'codex' ? binaries[a]() : null;
      invalidateAgentAccountsCache();
      return addAccount(
        a,
        typeof label === 'string' ? label.slice(0, 180) : '',
        undefined,
        { bin, email: typeof email === 'string' ? email.slice(0, 180) : null },
      );
    },
    removeAgentAccount: (_e, agent, id) => {
      removeAccount(String(agent), String(id));
      invalidateAgentAccountsCache();
    },
    savedAccountEmails: () => listSavedEmails(),
    addAccountEmail: (_e, email) => addSavedEmail(typeof email === 'string' ? email.slice(0, 180) : ''),
    removeAccountEmail: (_e, email) => removeSavedEmail(typeof email === 'string' ? email.slice(0, 180) : ''),
    connectEmailAccounts: (_e, email, opts) => {
      const o = opts && typeof opts === 'object' ? (opts as { providers?: unknown; switchSingleSession?: unknown }) : null;
      const providers = Array.isArray(o?.providers)
        ? o!.providers.filter((p): p is AgentId => typeof p === 'string' && Object.hasOwn(binaries, p))
        : undefined;
      return connectEmailAccounts(email, {
        ...(providers ? { providers } : {}),
        switchSingleSession: o?.switchSingleSession === true,
      });
    },
    githubStatus: (_e, force) => github.status(force === true),
    githubRepos: (_e, force) => github.repos(force === true),
    githubClone: async (event, fullName) => {
      const test = testPick();
      const parent =
        test !== undefined ? test : await ask(event, { title: 'Choose where to clone', buttonLabel: 'Clone here', defaultPath: defaultCloneParent(), properties: ['openDirectory', 'createDirectory'] });
      if (!parent) return null;
      cloneParent = parent;
      return github.clone(fullName, parent);
    },
    marketplacePreviewDownload: (_e, url) => market().previewDownload(str(url)),
    marketplaceListCatalog: (_e, rescan) => market().listCatalog({ rescan: rescan === true }),
    marketplaceConvert: (_e, id) => market().convert(str(id)),
    // AI tab completion (electron/tab-complete.ts); no key, or zero API spend, gives no suggestion.
    tabComplete: async (_e, raw) => {
      const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      if (!router.allowsMeteredApi()) return '';
      return requestCompletion(
        { path: str(r.path).slice(0, 300), prefix: str(r.prefix).slice(-8000), suffix: str(r.suffix).slice(0, 3000) },
        { cerebras: router.getCerebrasApiKey(), openai: readVoiceKey('openai').key, anthropic: readVoiceKey('anthropic').key },
      ).catch(() => '');
    },
    marketplaceInstall: (_e, project, id, variant) => market().install(str(project), str(id), str(variant) as 'original' | 'islx'),
    marketplaceUninstall: (_e, project, id) => market().uninstall(str(project), str(id)),
    marketplaceListInstalled: (_e, project) => market().listInstalled(str(project)),
    marketplaceImportVerification: (_e, results, model) => market().importVerification(results, typeof model === 'string' ? { model } : {}),
  };
  for (const [name, handler] of Object.entries(islx)) {
    ipcMain.removeHandler(`islx:${name}`);
    ipcMain.handle(`islx:${name}`, handler);
  }
  return {
    layoutKey: () => meteredKey('anthropic'),
    providerKey: meteredKey,
    tokenPassModel: () => router.tokenPassModel(),
    startAgentSession,
  };
}

export interface TranscribeVoiceAudioOptions {
  readonly rawBytes: unknown;
  readonly rawMime: unknown;
  readonly rawLang: unknown;
  readonly rawEngine: unknown;
  readonly zeroApiSpend: boolean;
  readonly readKey: (provider: VoiceKeyProvider) => string | null;
  readonly localTranscribe?: (pcm16k: Int16Array, signal: AbortSignal, lang?: string | null) => Promise<{ readonly text: string; readonly engine: string } | null>;
  readonly fetchFn?: typeof fetch;
}

export async function transcribeVoiceAudio(opts: TranscribeVoiceAudioOptions): Promise<
  | { readonly ok: true; readonly text: string; readonly engine: string }
  | { readonly ok: false; readonly reason: string; readonly needsKey?: boolean }
> {
  const bytes = opts.rawBytes instanceof Uint8Array ? opts.rawBytes : null;
  if (!bytes || bytes.byteLength < 200) return { ok: false, reason: 'Nothing was recorded.' };
  if (bytes.byteLength > MAX_AUDIO_BYTES) return { ok: false, reason: 'That recording is too long to transcribe in one go.' };

  const mime = typeof opts.rawMime === 'string' && /^audio\/[a-z0-9.+-]+/i.test(opts.rawMime) ? opts.rawMime.split(';')[0]! : 'audio/webm';
  const ext = mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : 'webm';
  const lang = typeof opts.rawLang === 'string' && /^[a-z]{2}$/.test(opts.rawLang) ? opts.rawLang : null;
  const enginePref = opts.rawEngine === 'openai' || opts.rawEngine === 'groq' || opts.rawEngine === 'local' || opts.rawEngine === 'whisper'
    ? opts.rawEngine
    : 'auto';
  const localFn = opts.localTranscribe ?? transcribeLocalPcm;
  const fetchImpl = opts.fetchFn ?? fetch;

  const tryLocal = async () => {
    const pcm = extractWav16kPcm(bytes);
    if (!pcm) return null;
    try {
      const local = await localFn(pcm, AbortSignal.timeout(90_000), lang);
      if (!local) return null;
      return { ok: true as const, text: local.text.trim(), engine: local.engine };
    } catch (err) {
      return { ok: false as const, reason: `Local transcription failed: ${err instanceof Error ? err.message : String(err)}` };
    }
  };

  const tryCloud = async (order: readonly VoiceKeyProvider[]) => {
    if (opts.zeroApiSpend) return null;
    for (const id of order) {
      const key = opts.readKey(id);
      if (!key) continue;
      const engine = VOICE_ENGINES[id];
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(bytes)], { type: mime }), `dictation.${ext}`);
      form.append('model', engine.model);
      if (lang) form.append('language', lang);
      try {
        const res = await fetchImpl(engine.url, { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(90_000) });
        if (!res.ok) return { ok: false as const, reason: `${engine.label} could not transcribe that (${res.status}).` };
        const out = (await res.json()) as { text?: unknown };
        return { ok: true as const, text: String(out.text ?? '').trim(), engine: engine.label };
      } catch (err) {
        return { ok: false as const, reason: `${engine.label} transcription failed: ${err instanceof Error ? err.message : String(err)}` };
      }
    }
    return null;
  };

  // Explicit cloud engine selected: try it if permitted and configured, otherwise fall back to free local Whisper/Moonshine.
  if (enginePref === 'openai' || enginePref === 'groq') {
    const cloud = await tryCloud([enginePref]);
    if (cloud) return cloud;
    const local = await tryLocal();
    if (local) return local;
    if (opts.zeroApiSpend) return { ok: false, reason: 'Zero API spend is on, and local Whisper / Moonshine dictation is unavailable.' };
    return { ok: false, needsKey: true, reason: `${VOICE_ENGINES[enginePref].label} needs an API key in Settings › Providers, or switch Settings › Voice to Auto for free local Whisper.` };
  }

  // Default ('auto') and 'local' / 'whisper': run free on-device Whisper / Moonshine first (works with zero API keys and Zero API spend).
  const local = await tryLocal();
  if (local) return local;

  if (enginePref !== 'local' && enginePref !== 'whisper') {
    const cloud = await tryCloud(['openai', 'groq']);
    if (cloud) return cloud;
  }

  return {
    ok: false,
    reason: opts.zeroApiSpend
      ? 'Local Whisper / Moonshine dictation is unavailable on this Mac, and Zero API spend is on.'
      : 'Local Whisper / Moonshine dictation is unavailable on this Mac. Install whisper-cpp or add an OpenAI / Groq key in Settings › Voice.',
  };
}
