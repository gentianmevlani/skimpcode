import type { HarnessBoard, LaunchReport, ModelInfo, PageLook, RailwayDomain, RailwaySite, RailwayStatus, SavedComponent, SpaceInfo, WeeklyPicks } from '../../../shared/tools';
import type { FilmRequest, ShotPlan } from '../../../shared/storyboard';
import type { MotionRecipe } from '../../../shared/motion';
import type { AppTestPlan, AppTestReport } from '../../../shared/app-test';
import type { BoostFacts } from '../../../shared/business-boost';
import type { DemoBridge } from '../../../shared/demo-recorder';
import type { KitAsk, LaunchKit } from '../../../shared/launch-kit';
import type { SocialAsk, SocialDraft, SocialDrafts } from '../../../shared/social-write';
import type { DropNetwork, Picture, PulseView, StageResult } from '../../../shared/social-pulse';
import type { SocialNetwork } from '../../../shared/feeds/social-sites';
import { adoptTextScale } from '../../workspace/morf/apps/desktop/src/lib/home-font';
import { THEMES, type ThemeId } from './themes';
export { THEMES, type ThemeId } from './themes';
import type { DarwinShadowBridge } from '../../../islx/shared/types';
/* Typed access to the desktop services (`window.islx`, electron/islx-desktop-services.ts) the v4 shell uses. */
import { useEffect, useState } from 'react';
import type { CloudAction, CloudAccountView } from '../../../shared/skimpcode-cloud';
import type { DownloadedSkill, MarketplaceCatalog, MarketplaceInstall, MarketplaceListing, MarketplaceResult, MarketplaceVariant, MarketplaceVerification } from '../../../packages/exo-reflexes/src/absorb-marketplace.mjs';

import type { FeedCatalogEntry } from '../../../electron/feeds/feeds-host';
import type { VibecheckBridge, VibeFinding, VibeScan } from '../../../shared/vibecheck';
import type { PulseAnswer, PulseRequest } from '../../../shared/pulse-sites';
import type { FeedId, FeedOptions, FeedResult } from '../../../shared/feeds/integration-feeds';
import type { PinnedApp, PublicFeedId, PublicFeedRead } from '../../../shared/feeds/public-feeds';
import type { Briefing } from '../../../shared/feeds/briefing';
export type { FeedCatalogEntry, FeedId, FeedOptions, FeedResult };
export type { VibeFinding, VibeScan };
export type { DownloadedSkill, MarketplaceCatalog, MarketplaceInstall, MarketplaceListing, MarketplaceResult, MarketplaceVariant, MarketplaceVerification };

export interface OpenRouterModel {
  readonly id: string;
  readonly name: string;
  readonly provider: string;
  readonly context: number | null;
  readonly promptUsdPerM: number | null;
  readonly completionUsdPerM: number | null;
  readonly free: boolean;
  /** Listing date (epoch ms), weights published, AA intelligence index (0-100) and Design Arena coding Elo, from OpenRouter. */
  readonly created?: number | null;
  readonly openWeight?: boolean;
  /** domains: AA finance, strategy & ops, legal, healthcare, engineering, economics indexes, in that order. */
  readonly bench?: { readonly intelligence: number | null; readonly codeElo: number | null; readonly domains: readonly (number | null)[] } | null;
}

export interface AgentAccount { readonly id: 'claude-code' | 'codex' | 'gemini-cli' | 'cursor' | 'opencode'; readonly label: string; readonly installed: boolean; readonly signedIn: boolean; readonly email: string | null; readonly plan: string | null; readonly method: string | null; readonly extraUsage?: boolean | null; readonly overageModels?: readonly string[]; readonly models?: readonly { readonly id: string; readonly label: string }[] }
export interface LocalRuntime { readonly id: 'ollama' | 'lmstudio' | 'huggingface' | 'gguf' | 'mlx' | 'gpt4all'; readonly label: string; readonly models: readonly { readonly name: string; readonly bytes: number }[] }

export type KeySource = 'stored' | 'env' | 'none' | string;
export interface ProviderKeys {
  readonly openrouter: { readonly configured: boolean; readonly source: KeySource };
  readonly cerebras: { readonly configured: boolean; readonly source: KeySource };
  readonly openai: { readonly configured: boolean; readonly source: KeySource };
  readonly groq: { readonly configured: boolean; readonly source: KeySource };
  readonly github: { readonly configured: boolean; readonly source: KeySource };
  readonly anthropic?: { readonly configured: boolean; readonly source: KeySource };
  readonly google?: { readonly configured: boolean; readonly source: KeySource };
  readonly higgsfield?: { readonly configured: boolean; readonly source: KeySource };
  readonly elevenlabs?: { readonly configured: boolean; readonly source: KeySource };
  readonly xai?: { readonly configured: boolean; readonly source: KeySource };
  readonly tokenpass?: { readonly configured: boolean; readonly source: KeySource };
  readonly allowEnvKeyOptIn: boolean;
  readonly zeroApiSpend: boolean;
  readonly subscriptionsOnly?: boolean;
  readonly openrouterDefaultModel: string;
  /** What Agent SKIM1.0 runs on with a Vercel Token Pass. */
  readonly tokenPassModel?: string;
  readonly encryptedAtRest: boolean;
}

export interface DesktopInfo {
  readonly version: string;
  readonly electron: string;
  readonly chrome: string;
  readonly node: string;
  readonly platform: string;
  readonly stateDir: string;
  readonly liveProviderExec: boolean;
  readonly zeroLiveSpend: boolean;
  /** The full name of whoever is signed in to this Mac. */
  readonly userName?: string;
}

export interface GithubStatus {
  readonly connected: boolean;
  readonly source: 'stored' | 'gh-cli' | 'env' | 'none';
  readonly login?: string;
  readonly name?: string;
  readonly reason?: string;
  readonly contributions?: import('../../../shared/contributions').Contributions;
}
export interface GithubRepo {
  readonly fullName: string;
  readonly name: string;
  readonly owner: string;
  readonly private: boolean;
  readonly fork: boolean;
  readonly archived: boolean;
  readonly description: string;
  readonly defaultBranch: string;
  readonly pushedAt: string | null;
}
export type KeyProvider = 'openrouter' | 'cerebras' | 'openai' | 'groq' | 'github' | 'anthropic' | 'google' | 'higgsfield' | 'elevenlabs' | 'xai' | 'tokenpass';

export type CreateKind = 'image' | 'logo' | 'video' | 'song' | 'voice' | 'document' | 'site' | 'slides';
/** A website / deck crew's plan and who is building which section. */
export interface CrewBuild { readonly title: string; readonly css: string; readonly agents: readonly string[]; readonly sections: readonly { readonly id: string; readonly title: string; readonly brief: string; readonly status: 'queued' | 'working' | 'done' | 'failed'; readonly agent?: string }[] }
/** 'codex': runs on the user's ChatGPT plan through Codex (no paid key). `via`: the same model on OpenRouter when its own key is missing. */
export interface CreateModel { readonly id: string; readonly label: string; readonly provider: 'google' | 'higgsfield' | 'elevenlabs' | 'openrouter' | 'xai' | 'codex'; readonly via?: string; readonly voices?: readonly string[]; readonly frames?: 1 | 2 }
export interface CreateItem {
  readonly conversationId?: string;
  readonly id: string; readonly kind: CreateKind; readonly prompt: string; readonly model: string; readonly by: 'you' | 'agent';
  readonly status: 'running' | 'done' | 'failed'; readonly createdAt: number;
  readonly aspect?: string; readonly source?: string; readonly start?: string; readonly end?: string; readonly references?: readonly string[]; readonly seconds?: number; readonly voice?: string; readonly path?: string; readonly html?: string; readonly error?: string;
  readonly drop?: CreateDropTag;
  readonly same?: boolean; readonly shot?: ShotPlan;
  /** A film being planned: what draws its pictures, then the item of each shot in order. */
  readonly film?: { readonly pictures: string; readonly shots: readonly string[] };
  /** A motion graphics clip's recipe. */
  readonly motion?: MotionRecipe;
  readonly build?: CrewBuild;
  readonly site?: SiteBuild;
}
/** A website's art-director progress, then whether it met its ISL contract (electron/creative-site.ts). */
export interface SiteBuild { readonly stage: string; readonly round: number; readonly verdict?: 'SHIP' | 'NO_SHIP'; readonly violations?: readonly string[]; readonly jury?: { readonly overall: number; readonly design: number; readonly usability: number; readonly creativity: number; readonly content: number } }
export type DropRole = 'logo' | 'shot1' | 'shot2' | 'teaser' | 'jingle' | 'copy';
export interface BrandDNA { readonly brand: string; readonly palette: readonly string[]; readonly typography: string; readonly mood: string }
export interface CreateDropTag { readonly id: string; readonly role: DropRole; readonly parent?: DropRole; readonly dna: BrandDNA }
export interface CreateRequest { readonly kind: CreateKind; readonly prompt: string; readonly aspect?: string; readonly model?: string; readonly seconds?: number; readonly voice?: string; readonly source?: string; readonly start?: string; readonly end?: string; readonly references?: readonly string[]; readonly same?: boolean; readonly shot?: ShotPlan; readonly motion?: MotionRecipe }
import type { FilmAnswer } from '../../../shared/film-edit';
export interface CreativeMedia { readonly path: string; readonly kind: 'video' | 'image' | 'audio'; readonly size: number; readonly mtime: number }
export interface CreativeBrief { readonly name: string; readonly description: string; readonly framework: string }

export type TranscribeResult = { ok: true; text: string; engine: string } | { ok: false; reason: string; needsKey?: boolean };

export interface IslxDesktop extends DarwinShadowBridge {
  droppedPath?(file: File): string;
  cloudAccount?(action: CloudAction): Promise<CloudAccountView>;
  openRouterModels(force?: boolean): Promise<{ ok: true; models: OpenRouterModel[]; fetchedAt: number; stale?: boolean } | { ok: false; reason: string }>;
  providerKeys(): Promise<ProviderKeys>;
  /** Agent CLI sign-ins, models downloaded on this Mac, and the Terminal sign-in hand-off (electron/agent-accounts.ts). */
  agentSessions?(): Promise<import('../../../shared/engineering-profile').AgentHistory>;
  builderReview?(action: import('../../../shared/builder').ReviewAction): Promise<import('../../../shared/builder').ReviewState>;
  agentAccounts?(force?: boolean): Promise<AgentAccount[]>;
  providerUsage?(providerId: string, modelId?: string | null, force?: boolean): Promise<import('../workspaceClient').PlanUsage | null>;
  localModels?(force?: boolean): Promise<LocalRuntime[]>;
  servingModels?(force?: boolean): Promise<import('../../../shared/picker-models').PickerModel[]>;
  agentSignIn?(id: AgentAccount['id'], opts?: { readonly switchAccount?: boolean; readonly email?: string | null }): Promise<{ ok: boolean; reason?: string }>;
  /** VibeCheck over the files a turn changed, on this Mac only (electron/vibecheck.ts). */
  vibecheckScan?(root: string, files: readonly string[]): Promise<VibeScan>;
  /** VibeCheck over the whole project: the Work panel (v4/vibecheck.tsx). */
  readonly vibecheck?: VibecheckBridge;
  /** Jargonaut in the Work panel: worktrees, sessions and storage (electron/jargonaut-care.ts). */
  readonly jargonaut?: {
    scan(root: string): Promise<import('../../../electron/jargonaut-care').CareScan>;
    storage(root: string): Promise<import('../../../electron/jargonaut-care').CareHeavy[]>;
    removeWorktree(root: string, path: string): Promise<{ ok: boolean; reason?: string }>;
    trash(root: string, path: string): Promise<{ ok: boolean; reason?: string }>;
    /** Asks once, then joins finished sessions on their own branch, removes their worktrees and trashes idle build folders. */
    sweep?(root: string): Promise<{ line: string; declined: boolean }>;
    reveal(path: string): Promise<void>;
  };
  setProviderKey(provider: KeyProvider, key: string | null): Promise<ProviderKeys>;
  /** Studio Home's service widgets (electron/feeds/feeds-host.ts). Secrets never come back. */
  feedsCatalog?(): Promise<FeedCatalogEntry[]>;
  feedsConnect?(id: FeedId, values: Record<string, string>): Promise<FeedCatalogEntry[]>;
  feedsDisconnect?(id: FeedId): Promise<FeedCatalogEntry[]>;
  feedsRead?(id: FeedId, options: Partial<FeedOptions>, force?: boolean): Promise<FeedResult>;
  /** The account's Pulse sites (shared/pulse-sites.ts). `view` is null when signed out. */
  pulseSites?(request: PulseRequest): Promise<PulseAnswer>;
  pulseConnect?(site: string): Promise<void>;
  feedsOpen?(id: FeedId, url: string): Promise<void>;
  /** One idea as a post for each network, or a search for each. Writes only; nothing is sent. */
  components?: {
    (op: 'list'): Promise<SavedComponent[]>;
    (op: 'save', what: { readonly url?: string; readonly text?: string; readonly name?: string }): Promise<SavedComponent>;
    (op: 'remove', what: { readonly id: string }): Promise<void>;
    /** Copies saved components (or one) into the open project; the answer is where. */
    (op: 'put', what?: { readonly id: string }): Promise<string>;
    /** The same for an app or a template. */
    (op: 'give', what: { readonly slug: string; readonly kind: string }): Promise<string>;
    (op: 'week'): Promise<WeeklyPicks>;
    /** A picture of a public page as a data address, or null when it cannot be had. */
    (op: 'shot', page: { readonly url: string }): Promise<string | null>;
    /** What the window shows in this box, as a data address. */
    (op: 'picture', box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): Promise<string>;
    (op: 'models'): Promise<ModelInfo[]>;
    (op: 'spaces'): Promise<SpaceInfo[]>;
    (op: 'harnesses'): Promise<HarnessBoard>;
    (op: 'launch', page: { readonly url: string }): Promise<LaunchReport>;
    /** What a site says about the business behind it. */
    (op: 'business', page: { readonly url: string }): Promise<BoostFacts>;
    /** Measures a page and leaves its look in the project. `guest`: the id of the site open in the window. */
    (op: 'match', page: { readonly guest?: number; readonly url?: string }): Promise<{ readonly at: string; readonly look: PageLook }>;
  };
  railway?: {
    (op: 'status'): Promise<RailwayStatus>;
    (op: 'install' | 'login'): Promise<void>;
    (op: 'domains'): Promise<RailwayDomain[]>;
    (op: 'add-domain', want: { readonly domain: string }): Promise<RailwayDomain[]>;
    (op: 'logs'): Promise<string>;
    (op: 'deploy', want: { readonly name: string; readonly workspace: string; readonly database: boolean; readonly settings: readonly string[] }): Promise<RailwaySite>;
  };
  socialWrite?(kind: SocialAsk, prompt: string, networks: readonly SocialNetwork[]): Promise<SocialDrafts>;
  /** Pulse and staging on Home › Social (electron/feeds/social-pulse.ts). `guest`: the id of the site open in the window. */
  socialPulse?: {
    (op: 'start' | 'stop'): Promise<PulseView>;
    (op: 'done', which: { readonly ids: readonly string[] }): Promise<PulseView>;
    (op: 'stage', what: { readonly guest: number; readonly network: DropNetwork; readonly draft: SocialDraft; readonly picture: Picture | null }): Promise<StageResult>;
    (op: 'reply', what: { readonly guest: number; readonly id: string; readonly text: string }): Promise<StageResult>;
    /** Waits for the owner to send a staged reply. False when they went elsewhere instead. */
    (op: 'sent', what: { readonly guest: number; readonly id: string }): Promise<boolean>;
  };
  onSocialPulse?(cb: (view: PulseView) => void): () => void;
  /** Canvas's launch kit. Writes only; nothing is sent. */
  launchKit?(ask: KitAsk): Promise<LaunchKit>;
  /** Studio Home's public feeds and pinned apps (electron/feeds/public-feeds-host.ts). */
  publicFeed?(id: PublicFeedId, force?: boolean): Promise<PublicFeedRead>;
  publicFeedOpen?(url: string): Promise<void>;
  /** Latest's daily briefing as last written, and writing a new one with the person's own agent. */
  briefing?(): Promise<Briefing>;
  briefingWrite?(interests: string): Promise<Briefing>;
  windowColor?(color: string): void;
  working?(count: number): void;
  /** Writes what the window saved for itself (unsent words, settings) to disk now. */
  keepSaved?(): void;
  deskState?(state: import('../../../shared/desk-layer').DeskLayerState | null): void;
  onDeskAct?(cb: (act: import('../../../shared/desk-layer').DeskAct) => void): () => void;
  appsList?(): Promise<PinnedApp[]>;
  appsAdd?(): Promise<PinnedApp[]>;
  appsRemove?(id: string): Promise<PinnedApp[]>;
  appsOpen?(id: string): Promise<void>;
  voiceMicAccess(): Promise<string>;
  cameraAccess?(): Promise<string>;
  /** The demo recorder (demo/DemoRecorderDialog.tsx). */
  readonly demo?: DemoBridge;
  onDemoStop?(fn: () => void): () => void;
  /** Opens a conversation in its own small window (older preloads lack it). */
  popoutConversation?(conversationId: string): Promise<boolean>;
  voiceTranscribe(audio: Uint8Array, mime: string, language?: string, engine?: string): Promise<TranscribeResult>;
  desktopInfo(): Promise<DesktopInfo>;
  creativeMedia?(root: string): Promise<CreativeMedia[]>;
  creativeBrief?(root: string): Promise<CreativeBrief>;
  creativeLoadEdit?(root: string): Promise<unknown>;
  creativeSaveEdit?(root: string, edit: unknown): Promise<boolean>;
  /** Asks the signed-in agent how to change the film. `picture`: a frame of each clip, as a data URL. */
  creativeDirect?(root: string, ask: string, edit: unknown, picture?: string): Promise<FilmAnswer>;
  creativeSaveFile?(root: string, folder: 'recordings' | 'exports' | 'attachments', name: string, bytes: Uint8Array): Promise<string>;
  createModels?(): Promise<Record<CreateKind, readonly CreateModel[]>>;
  /** Dollars for storyboard clips of these lengths (null: not listed), and the lengths the model really makes. */
  createClipPrice?(model: string, seconds: readonly number[]): Promise<{ readonly total: number | null; readonly seconds: readonly number[] }>;
  createBoard?(root: string): Promise<CreateItem[]>;
  createGenerate?(root: string, req: CreateRequest): Promise<CreateItem>;
  createStoryboard?(root: string, ask: FilmRequest): Promise<CreateItem>;
  createDrop?(root: string, prompt: string): Promise<{ id: string; dna: BrandDNA; items: CreateItem[] }>;
  createImport?(root: string, path: string, prompt: string): Promise<CreateItem>;
  createRemove?(root: string, id: string): Promise<boolean>;
  createRestore?(root: string, id: string): Promise<CreateItem | null>;
  createCancel?(root: string, id: string): Promise<boolean>;
  gitBranches?(root: string): Promise<GitBranches>;
  gitSwitch?(root: string, branch: string, create: boolean): Promise<GitBranches>;
  /** Runs a shell command in the open project after the user confirms it natively (the commands widget's Run). */
  runCommand?(command: string, review?: { conversationId: string; turnId: string }): Promise<{ readonly recorded?: boolean; readonly ok: boolean; readonly code: number | null; readonly output: string; readonly durationMs: number; readonly timedOut?: boolean; readonly error?: string }>;
  /** Skimmer asked for a new SkimpCode thread; answer with `agentSessionDone`. `app` is set when it is for an app. */
  onAgentSession?(cb: (ask: { readonly id: string; readonly request: string; readonly app?: { readonly prompt: string; readonly starter?: string } | null }) => void): () => void;
  agentSessionDone?(id: string, ok: boolean, text: string, conversationId?: string): void;
  revealSkimpCode?(): Promise<boolean>;
  relaunchApp?(): Promise<void>;
  sandbox?(op: 'status' | 'update', patch?: Record<string, unknown>): Promise<unknown>;
  /** Whether pages are checked after a turn; pass a value to change it. */
  designCheck?(enabled?: boolean): Promise<boolean>;
  /** `trust` makes a native question appear, which only the user can answer. */
  hooks?(op: 'list' | 'trust' | 'untrust'): Promise<import('../../../shared/lifecycle-hooks.mjs').HooksView>;
  /** Loosening a rule makes a native question appear, which only the user can answer. A no gives back the rules as they were. */
  agentRules?(op: 'get' | 'change' | 'carryOver', payload?: unknown): Promise<import('../../../electron/agent-control').RulesView>;
  onAgentRules?(cb: (view: import('../../../electron/agent-control').RulesView) => void): () => void;
  scopedRules?(op: 'list' | 'match', files?: readonly string[]): Promise<unknown>;
  automations?(op: 'list' | 'runs' | 'upsert' | 'remove' | 'trigger' | 'startWebhook' | 'stopWebhook', payload?: Record<string, unknown>): Promise<unknown>;
  studioView?(view?: StudioView): Promise<StudioView>;
  /** It changed from the menu, the shortcut or another page. */
  onStudioView?(cb: (view: StudioView) => void): () => void;
  nightShift?(op: 'ideas'): Promise<readonly import('../../../shared/night-shift').NightIdea[]>;
  nightShift?(op: 'state' | 'settings' | 'pin' | 'unpin' | 'skip' | 'start' | 'test' | 'stop' | 'open', payload?: Record<string, unknown>): Promise<import('../../../shared/night-shift').NightView>;
  onNightShift?(cb: (view: import('../../../shared/night-shift').NightView) => void): () => void;
  planTakeover?(op: 'state' | 'settings' | 'wait' | 'cancel', payload?: Record<string, unknown>): Promise<import('../../../shared/plan-takeover').TakeoverView>;
  onPlanTakeover?(cb: (view: import('../../../shared/plan-takeover').TakeoverView) => void): () => void;
  remoteCompanion?(op: 'status' | 'start' | 'stop' | 'rotateToken', payload?: Record<string, unknown>): Promise<unknown>;
  takeDeepLinkFix?(): Promise<unknown>;
  onDeepLinkFix?(cb: (req: unknown) => void): () => void;
  onAutomationRun?(cb: (run: unknown) => void): () => void;
  revealStateDir(): Promise<string>;
  pickFolder(from?: string): Promise<string | null>;
  pickFile(from?: string): Promise<{ readonly path: string; readonly root: string; readonly relPath: string } | null>;
  githubStatus(force?: boolean): Promise<GithubStatus>;
  githubRepos(force?: boolean): Promise<{ ok: true; repos: GithubRepo[] } | { ok: false; reason: string }>;
  /** null when the destination dialog was cancelled. */
  githubClone(fullName: string): Promise<{ ok: true; root: string; existed: boolean } | { ok: false; reason: string } | null>;
  smartRouterConfigure(patch: Record<string, unknown>): Promise<unknown>;
  morfMigration?(request: import('../../../shared/morf-migration').MorfRequest): Promise<import('../../../shared/morf-migration').MorfState>;
  /** Marketplace (packages/exo-reflexes/src/absorb-marketplace.mjs): browse, draft SkimpCode versions, install per project. */
  marketplacePreviewDownload?(url: string): Promise<MarketplaceResult<{ skill: DownloadedSkill }>>;
  marketplaceListCatalog?(rescan?: boolean): Promise<MarketplaceCatalog>;
  /** Long-running (model, majority of 3); failures come back as { ok: false, error }. */
  marketplaceConvert?(id: string): Promise<MarketplaceResult<{ listing: MarketplaceListing }>>;
  marketplaceInstall?(project: string, id: string, variant: MarketplaceVariant): Promise<MarketplaceResult<{ installs: MarketplaceInstall[] }>>;
  marketplaceUninstall?(project: string, id: string): Promise<MarketplaceResult<{ installs: MarketplaceInstall[] }>>;
  marketplaceListInstalled?(project: string): Promise<MarketplaceResult<{ installs: MarketplaceInstall[] }>>;
  /** Takes the JSON `absorb-verify.mjs --json` prints. */
  marketplaceImportVerification?(results: unknown, model?: string): Promise<MarketplaceResult<{ imported: { id: string; case: string; verdict: string }[]; skipped: string[] }>>;
  /** Logins for an agent that bills per account; your own login first. */
  agentLogins(agent: string, force?: boolean): Promise<AgentAccountView[]>;
  addAgentAccount(agent: string, label: string, email?: string): Promise<{ account: AgentAccountView; signIn: string }>;
  removeAgentAccount(agent: string, id: string): Promise<void>;
  /** Opens Terminal on the agent's own login flow for this login. */
  signInAgentAccount(agent: string, id: string): Promise<void>;
  /** Saved email identities used to group and one-click connect agent accounts by email. */
  savedAccountEmails?(): Promise<string[]>;
  addAccountEmail?(email: string): Promise<string[]>;
  removeAccountEmail?(email: string): Promise<string[]>;
  connectEmailAccounts?(
    email: string,
    opts?: { readonly providers?: readonly AgentAccount['id'][]; readonly switchSingleSession?: boolean },
  ): Promise<{ ok: boolean; started: AgentAccount['id'][]; skippedActiveElsewhere: AgentAccount['id'][]; reason?: string }>;
}

export interface AgentAccountView {
  readonly id: string;
  readonly label: string;
  readonly dir?: string;
  readonly signIn?: string | null;
  readonly status?: 'ready' | 'out' | 'signed-out';
  readonly outUntil?: number | null;
  /** Tokens it used in the last 5 hours (cached input counted at a tenth). */
  readonly recentTokens?: number;
  readonly signedIn?: boolean;
  readonly email?: string | null;
  readonly targetEmail?: string | null;
  readonly plan?: string | null;
}

/** One line on where a login stands: ready (and how much it used lately), out of usage, or not signed in. */
export function accountLabel(a: AgentAccountView): string {
  if (a.status === 'out') return a.outUntil ? `Out of usage · tries again ~${new Date(a.outUntil).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Out of usage';
  if (a.status === 'signed-out') return 'Not signed in';
  const k = a.recentTokens ?? 0;
  return k ? `Ready · ${k >= 1000 ? `${Math.round(k / 1000)}k` : k} tokens in 5h` : 'Ready';
}

/** The desktop bridge, or null in the browser preview. Older preloads lack the v4 methods. */
export interface GitBranches { readonly current: string; readonly local: readonly string[]; readonly remote: readonly string[]; readonly github: boolean }

export function islxDesktop(): IslxDesktop | null {
  const bridge = (window as unknown as { islx?: Partial<IslxDesktop> }).islx;
  return bridge && typeof bridge.providerKeys === 'function' ? (bridge as IslxDesktop) : null;
}

/* ---------- OpenRouter catalog (one fetch per app session, shared by every picker) ---------- */

export const OPENROUTER_PROVIDER_ORDER = [
  'anthropic',
  'openai',
  'google',
  'x-ai',
  'deepseek',
  'qwen',
  'meta-llama',
  'mistralai',
  'moonshotai',
  'z-ai',
  'nvidia',
  'perplexity',
  'cohere',
  'minimax',
  'amazon',
  'microsoft',
  'liquid',
  'nousresearch',
] as const;

export function openRouterProviderRank(provider: string): number {
  const idx = OPENROUTER_PROVIDER_ORDER.indexOf(provider as (typeof OPENROUTER_PROVIDER_ORDER)[number]);
  return idx === -1 ? OPENROUTER_PROVIDER_ORDER.length : idx;
}

const OPENROUTER_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  google: 'Google',
  'x-ai': 'xAI',
  deepseek: 'DeepSeek',
  qwen: 'Qwen',
  'meta-llama': 'Meta Llama',
  mistralai: 'Mistral',
  moonshotai: 'Moonshot',
  'z-ai': 'Z.ai',
  nvidia: 'NVIDIA',
  perplexity: 'Perplexity',
  cohere: 'Cohere',
  minimax: 'MiniMax',
  amazon: 'Amazon',
  microsoft: 'Microsoft',
  ai21: 'AI21',
  allenai: 'AllenAI',
  'arcee-ai': 'Arcee AI',
  baidu: 'Baidu',
  bytedance: 'ByteDance',
  'bytedance-seed': 'ByteDance',
  deepcogito: 'Deep Cogito',
  eleutherai: 'EleutherAI',
  inception: 'Inception',
  inflection: 'Inflection',
  liquid: 'Liquid AI',
  nousresearch: 'Nous Research',
  openrouter: 'OpenRouter',
  rekaai: 'Reka',
  'stepfun-ai': 'StepFun',
  stepfun: 'StepFun',
  thudm: 'THUDM (GLM)',
  tngtech: 'TNG',
  upstage: 'Upstage',
};

export function formatOpenRouterProvider(slug: string): string {
  const known = OPENROUTER_PROVIDER_LABELS[slug];
  if (known) return known;
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1)))
    .join(' ');
}

export const FALLBACK_OPENROUTER_MODELS: readonly OpenRouterModel[] = [
  { id: 'anthropic/claude-opus-4.6', name: 'Anthropic: Opus 4.6', provider: 'anthropic', context: 1000000, promptUsdPerM: 5, completionUsdPerM: 25, free: false },
  { id: 'anthropic/claude-sonnet-4.6', name: 'Anthropic: Sonnet 4.6', provider: 'anthropic', context: 1000000, promptUsdPerM: 3, completionUsdPerM: 15, free: false },
  { id: 'openai/gpt-5.2', name: 'OpenAI: GPT-5.2', provider: 'openai', context: 400000, promptUsdPerM: 1.75, completionUsdPerM: 14, free: false },
  { id: 'openai/o3-pro', name: 'OpenAI: o3-pro', provider: 'openai', context: 200000, promptUsdPerM: 20, completionUsdPerM: 80, free: false },
  { id: 'google/gemini-2.5-pro', name: 'Google: Gemini 2.5 Pro', provider: 'google', context: 1000000, promptUsdPerM: 1.25, completionUsdPerM: 10, free: false },
  { id: 'x-ai/grok-4', name: 'xAI: Grok 4', provider: 'x-ai', context: 256000, promptUsdPerM: 3, completionUsdPerM: 15, free: false },
  { id: 'deepseek/deepseek-r1', name: 'DeepSeek: R1', provider: 'deepseek', context: 163840, promptUsdPerM: 0.55, completionUsdPerM: 2.19, free: false },
  { id: 'deepseek/deepseek-chat-v3', name: 'DeepSeek: Chat V3', provider: 'deepseek', context: 163840, promptUsdPerM: 0.27, completionUsdPerM: 1.1, free: false },
  { id: 'z-ai/glm-5.3:free', name: 'Z.ai: GLM 5.3 (free)', provider: 'z-ai', context: 1048576, promptUsdPerM: 0, completionUsdPerM: 0, free: true },
  { id: 'qwen/qwen3-235b-a22b', name: 'Qwen: Qwen3 235B A22B', provider: 'qwen', context: 131072, promptUsdPerM: 0.2, completionUsdPerM: 0.6, free: false },
  { id: 'meta-llama/llama-4-maverick', name: 'Meta Llama: Llama 4 Maverick', provider: 'meta-llama', context: 1048576, promptUsdPerM: 0.15, completionUsdPerM: 0.6, free: false },
  { id: 'mistralai/mistral-large-2411', name: 'Mistral: Mistral Large', provider: 'mistralai', context: 131072, promptUsdPerM: 2, completionUsdPerM: 6, free: false },
  { id: 'moonshotai/kimi-k2', name: 'Moonshot: Kimi K2', provider: 'moonshotai', context: 131072, promptUsdPerM: 0.5, completionUsdPerM: 2.4, free: false },
  { id: 'z-ai/glm-4.5', name: 'Z.ai: GLM 4.5', provider: 'z-ai', context: 131072, promptUsdPerM: 0.5, completionUsdPerM: 2, free: false },
  { id: 'nvidia/llama-3.1-nemotron-ultra-253b-v1', name: 'NVIDIA: Nemotron Ultra 253B', provider: 'nvidia', context: 131072, promptUsdPerM: 0.6, completionUsdPerM: 1.8, free: false },
  { id: 'perplexity/sonar-pro', name: 'Perplexity: Sonar Pro', provider: 'perplexity', context: 200000, promptUsdPerM: 3, completionUsdPerM: 15, free: false },
  { id: 'cohere/command-a', name: 'Cohere: Command A', provider: 'cohere', context: 256000, promptUsdPerM: 2.5, completionUsdPerM: 10, free: false },
  { id: 'minimax/minimax-m1', name: 'MiniMax: M1', provider: 'minimax', context: 1000000, promptUsdPerM: 0.4, completionUsdPerM: 2.2, free: false },
  { id: 'amazon/nova-pro-v1', name: 'Amazon: Nova Pro v1', provider: 'amazon', context: 300000, promptUsdPerM: 0.8, completionUsdPerM: 3.2, free: false },
  { id: 'microsoft/phi-4-reasoning-plus', name: 'Microsoft: Phi-4 Reasoning+', provider: 'microsoft', context: 32768, promptUsdPerM: 0.07, completionUsdPerM: 0.35, free: false },
  { id: 'liquid/lfm-7b', name: 'Liquid AI: LFM 7B', provider: 'liquid', context: 32768, promptUsdPerM: 0.01, completionUsdPerM: 0.01, free: false },
  { id: 'nousresearch/hermes-4-70b', name: 'Nous Research: Hermes 4 70B', provider: 'nousresearch', context: 131072, promptUsdPerM: 0.13, completionUsdPerM: 0.4, free: false },
  { id: 'ai21/jamba-large-1.7', name: 'AI21: Jamba Large 1.7', provider: 'ai21', context: 256000, promptUsdPerM: 2, completionUsdPerM: 8, free: false },
  { id: 'allenai/olmo-2-0325-32b-instruct', name: 'AllenAI: OLMo 2 32B', provider: 'allenai', context: 131072, promptUsdPerM: 0.05, completionUsdPerM: 0.2, free: false },
  { id: 'arcee-ai/virtuoso-large', name: 'Arcee AI: Virtuoso Large', provider: 'arcee-ai', context: 131072, promptUsdPerM: 0.75, completionUsdPerM: 1.2, free: false },
  { id: 'deepcogito/cogito-v2-preview-llama-109b-moe', name: 'Deep Cogito: Cogito V2 109B', provider: 'deepcogito', context: 131072, promptUsdPerM: 0.18, completionUsdPerM: 0.59, free: false },
  { id: 'inception/mercury-coder', name: 'Inception: Mercury Coder', provider: 'inception', context: 128000, promptUsdPerM: 0.25, completionUsdPerM: 1, free: false },
  { id: 'inflection/inflection-3-pi', name: 'Inflection: Inflection 3 Pi', provider: 'inflection', context: 8000, promptUsdPerM: 2.5, completionUsdPerM: 10, free: false },
  { id: 'upstage/solar-pro-3', name: 'Upstage: Solar Pro 3', provider: 'upstage', context: 131072, promptUsdPerM: 0.2, completionUsdPerM: 0.6, free: false },
  { id: 'stepfun-ai/step-3', name: 'StepFun: Step 3', provider: 'stepfun-ai', context: 65536, promptUsdPerM: 0.5, completionUsdPerM: 1.5, free: false },
  { id: 'baidu/ernie-4.5-300b-a47b', name: 'Baidu: ERNIE 4.5 300B', provider: 'baidu', context: 123000, promptUsdPerM: 0.28, completionUsdPerM: 1.1, free: false },
  { id: 'bytedance/seed-oss-36b-instruct', name: 'ByteDance: Seed OSS 36B', provider: 'bytedance', context: 131072, promptUsdPerM: 0.1, completionUsdPerM: 0.3, free: false },
];

let catalogPromise: Promise<OpenRouterModel[]> | null = null;

async function fetchCatalog(force: boolean): Promise<OpenRouterModel[]> {
  const desk = islxDesktop();
  if (desk) {
    const res = await desk.openRouterModels(force);
    if (!res.ok) throw new Error(res.reason);
    return res.models;
  }
  // Browser preview: OpenRouter's public model list allows cross-origin reads.
  const res = await fetch('https://openrouter.ai/api/v1/models');
  if (!res.ok) throw new Error(`OpenRouter answered ${res.status}`);
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> };
  const perM = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) * 1_000_000 : null);
  return (body.data ?? [])
    .filter((m): m is Record<string, unknown> & { id: string } => typeof m.id === 'string')
    .map((m) => {
      const pricing = (m.pricing ?? {}) as Record<string, unknown>;
      const promptUsdPerM = perM(pricing.prompt);
      const completionUsdPerM = perM(pricing.completion);
      return {
        id: m.id,
        name: String(m.name ?? m.id),
        provider: m.id.split('/')[0] ?? 'other',
        context: Number(m.context_length) || null,
        promptUsdPerM,
        completionUsdPerM,
        free: m.id.endsWith(':free') || (promptUsdPerM === 0 && completionUsdPerM === 0),
        created: Number(m.created) > 0 ? Number(m.created) * 1000 : null,
        openWeight: m.is_open_weight === true,
        bench: browserBench(m.benchmarks),
      };
    });
}

const browserScore = (v: unknown): number | null => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);
const browserBench = (raw: unknown): OpenRouterModel['bench'] => {
  const b = raw as { artificial_analysis?: Record<string, unknown>; design_arena?: Record<string, unknown>[] } | null;
  const code = (Array.isArray(b?.design_arena) ? b.design_arena : []).find((e) => e?.arena === 'models' && e?.category === 'codecategories');
  const aa = b?.artificial_analysis;
  const domains = ['finance_and_accounting', 'strategy_and_ops', 'legal', 'healthcare_and_medical', 'engineering', 'economics'].map((d) => browserScore(aa?.[`${d}_index`]));
  return b ? { intelligence: browserScore(aa?.intelligence_index), codeElo: browserScore(code?.elo), domains } : null;
};

export function loadOpenRouterCatalog(force = false): Promise<OpenRouterModel[]> {
  if (!catalogPromise || force) {
    catalogPromise = fetchCatalog(force).catch((err: unknown) => {
      catalogPromise = null;
      throw err;
    });
  }
  return catalogPromise;
}

export function useOpenRouterCatalog(enabled: boolean): { models: OpenRouterModel[] | null; error: string | null; reload: () => void } {
  const [models, setModels] = useState<OpenRouterModel[] | null>(() => [...FALLBACK_OPENROUTER_MODELS]);
  const [error, setError] = useState<string | null>(null);
  const [seq, setSeq] = useState(0);
  useEffect(() => {
    if (!enabled) return undefined;
    let live = true;
    setError(null);
    loadOpenRouterCatalog(seq > 0).then(
      (m) => {
        if (live && m.length > 0) setModels(m);
      },
      (err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, seq]);
  return { models, error, reload: () => setSeq((n) => n + 1) };
}

/** "anthropic/claude-sonnet-4.5" → "Claude Sonnet 4.5" (catalog name without the "Provider: " prefix). */
export const shortModelName = (model: OpenRouterModel | undefined, id: string): string =>
  (model?.name ?? id.split('/').pop() ?? id).replace(/^[^:]+:\s*/, '');

export const formatPrice = (m: OpenRouterModel): string =>
  m.free ? 'Free' : m.promptUsdPerM == null ? '—' : `$${m.promptUsdPerM < 1 ? m.promptUsdPerM.toFixed(2) : m.promptUsdPerM.toFixed(1)}/M in`;

/* ---------- SkimpCode account ---------- */
/** This build has none: there is nothing to sign in to, and nothing is locked. */
const NO_ACCOUNT: CloudAccountView = { mode: 'preview', canSignIn: false, signedIn: false };
export const cloudAccount = async (_action: CloudAction): Promise<CloudAccountView> => ({ ...NO_ACCOUNT, error: 'The open-source build has no SkimpCode account.' });
export const useCloudAccount = (): CloudAccountView | null => NO_ACCOUNT;
export const seatOf = (_view: CloudAccountView | null): boolean | null => true;
export const recheckSeat = (): void => undefined;

/** The open project's own dev server (electron/workspace-preview.ts). */
export type RunState = { root: string; phase: string; url: string | null; error: string | null };
type RunBridge = {
  start(root: string): Promise<RunState>; state(root: string): Promise<RunState>; onState(l: (s: unknown) => void): () => void;
  /** Test app (electron/app-test.ts). */
  test?: {
    plan(root: string): Promise<AppTestPlan>;
    /** `command` is the one that was shown. */
    run(root: string, command: string): Promise<AppTestReport>;
    cancel(root: string): Promise<boolean>;
    last(root: string): Promise<AppTestReport | null>;
    onStep(l: (s: { root: string; step: string }) => void): () => void;
  };
};
export const runBridge = () => (window as unknown as { wholestackRepoStudio?: RunBridge }).wholestackRepoStudio ?? null;
/** Who uses this Mac: the name on their account, or what they typed in Settings. */
export const accountOf = (_view: CloudAccountView | null, own = '') =>
  ({ signedIn: false, name: own || 'Local profile', detail: 'On this Mac', initials: initialsOf(own) || 'L', plan: 'Free' });

const initialsOf = (name: string): string => {
  const words = name.trim().split(/\s+/);
  return [words[0], words.length > 1 && words.at(-1)].map((w) => (w ? [...w][0]! : '')).join('').toUpperCase();
};
let macName: Promise<string> | undefined;
export function useAccount(): ReturnType<typeof accountOf> {
  const view = useCloudAccount();
  const { displayName } = usePrefs();
  const [mac, setMac] = useState('');
  useEffect(() => {
    let current = true;
    void (macName ??= islxDesktop()?.desktopInfo?.().then((i) => i.userName ?? '', () => '') ?? Promise.resolve('')).then((n) => { if (current) setMac(n); });
    return () => { current = false; };
  }, []);
  return accountOf(view, displayName.trim() || mac);
}

/* ---------- local preferences (Settings › everything the renderer itself honours) ---------- */

export interface V4Prefs {
  /** What this person is called in the app. Empty: the name on their Mac account. */
  readonly displayName: string;
  readonly sendWith: 'enter' | 'mod-enter';
  readonly voiceEngine: 'auto' | 'local' | 'openai' | 'groq';
  readonly voiceLanguage: string;
  readonly voiceAutoSend: boolean;
  readonly reduceMotion: boolean;
  readonly defaultProvider: string;
  readonly defaultEffort: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  readonly theme: ThemeId;
  /** 'classic' has the sidebar; 'modes' has Home and Command in the title bar and the needs-you pane. */
  readonly layout: 'classic' | 'modes';
  /** The Home tab in Modes. Hiding it never changes the saved widgets. */
  readonly home: 'first' | 'show' | 'hide';
  /** Modes has been this Mac's layout once. Until then it is brought in as the default; after that Classic, if chosen, stays. */
  readonly modesSeen: boolean;
  /** Blueprint has been this Mac's theme once. Until then it takes over from the old default; after that any theme, if chosen, stays. */
  readonly blueprintSeen: boolean;
  /** In Modes, the small window on the desktop with what is running and what needs a decision. */
  readonly deskLayer: boolean;
  /** System notifications when a turn finishes or an approval waits while SkimpCode is in the background. */
  readonly notify: boolean;
  /** Those notifications name the conversation and quote the reply. Off for a screen other people can see. */
  readonly notifyDetails: boolean;
  /** Those notifications make a sound. */
  readonly notifySound: boolean;
}

export const DEFAULT_PREFS: V4Prefs = {
  displayName: '',
  sendWith: 'enter',
  voiceEngine: 'auto',
  voiceLanguage: '',
  voiceAutoSend: false,
  reduceMotion: false,
  defaultProvider: '',
  defaultEffort: 'auto',
  theme: 'blueprint',
  layout: 'modes',
  home: 'first',
  modesSeen: true,
  blueprintSeen: true,
  deskLayer: true,
  notify: true,
  notifyDetails: true,
  notifySound: true,
};

const PREFS_KEY = 'islx.v4.settings';
const listeners = new Set<(p: V4Prefs) => void>();
let prefsCache: V4Prefs | null = null;

export function readPrefs(): V4Prefs {
  if (prefsCache) return prefsCache;
  try {
    const { textScale, ...raw } = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<V4Prefs> & { textScale?: number };
    // "Interface size" is now part of the one text size. Saved without it straight away, so it is only ever added once.
    if (textScale !== undefined) {
      localStorage.setItem(PREFS_KEY, JSON.stringify(raw));
      adoptTextScale(textScale);
    }
    prefsCache = { ...DEFAULT_PREFS, ...raw };
    // Saved before Modes was the default: it moves over once.
    if (!raw.modesSeen) prefsCache = { ...prefsCache, layout: 'modes', modesSeen: true };
    // Saved before Blueprint was the default: the old default theme moves over once; a chosen one is kept.
    if (!raw.blueprintSeen) prefsCache = { ...prefsCache, blueprintSeen: true, theme: raw.theme && raw.theme !== (raw.modesSeen ? 'onyx' : 'pitch') ? raw.theme : DEFAULT_PREFS.theme };
    // Local Verified was removed from the agents; it could not answer a request.
    if (prefsCache.defaultProvider === 'local-intelligent') prefsCache = { ...prefsCache, defaultProvider: '' };
    // A theme that was retired falls back to the default rather than an unchecked picker.
    if (!THEMES.some((t) => t.id === prefsCache!.theme)) prefsCache = { ...prefsCache, theme: DEFAULT_PREFS.theme };
  } catch {
    prefsCache = DEFAULT_PREFS;
  }
  return prefsCache;
}

export function writePrefs(patch: Partial<V4Prefs>): V4Prefs {
  prefsCache = { ...readPrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefsCache));
  } catch {
    /* private mode: keep in memory */
  }
  for (const fn of listeners) fn(prefsCache);
  return prefsCache;
}

export type StudioView = 'window' | 'desktop';

const studioViewBridge = (): Pick<IslxDesktop, 'studioView' | 'onStudioView'> | null => {
  const bridge = (window as unknown as { islx?: Partial<IslxDesktop> }).islx;
  return bridge && typeof bridge.studioView === 'function' ? (bridge as Pick<IslxDesktop, 'studioView' | 'onStudioView'>) : null;
};

/** Whether SkimpCode is a window or this Mac's desktop, and changing it. Null where it can only be a window. */
export function useStudioView(): [StudioView | null, (next: StudioView) => void] {
  const [view, setView] = useState<StudioView | null>(null);
  useEffect(() => {
    const desk = studioViewBridge();
    const isElectron = /Electron/.test(navigator.userAgent);
    if (!desk?.studioView || (isElectron && !/Mac/.test(navigator.platform))) return undefined;
    let active = true;
    void desk.studioView().then((v) => { if (active) setView(v); }, () => undefined);
    const off = desk.onStudioView?.((v) => { if (active) setView(v); });
    return () => { active = false; off?.(); };
  }, []);
  return [view, (next) => void studioViewBridge()?.studioView?.(next).then(setView, () => undefined)];
}

export function resetPrefs(): V4Prefs {
  try {
    localStorage.removeItem(PREFS_KEY);
  } catch {
    /* ignore */
  }
  prefsCache = DEFAULT_PREFS;
  for (const fn of listeners) fn(prefsCache);
  return prefsCache;
}

// Storage events arrive in the other windows, including existing chat popouts.
function syncPrefs(event: StorageEvent) {
  if (event.key !== PREFS_KEY && event.key !== null) return;
  prefsCache = null;
  const next = readPrefs();
  for (const fn of listeners) fn(next);
}

export function usePrefs(): V4Prefs {
  const [prefs, setPrefs] = useState(readPrefs);
  useEffect(() => {
    if (!listeners.size) window.addEventListener('storage', syncPrefs);
    listeners.add(setPrefs);
    return () => {
      listeners.delete(setPrefs);
      if (!listeners.size) window.removeEventListener('storage', syncPrefs);
    };
  }, []);
  return prefs;
}

/** A project file the renderer may show: images, video and audio, by project-relative path. */
export const mediaUrl = (root: string, rel: string) => `islx-media://file/${encodeURIComponent(`${root.replace(/\/$/, '')}/${rel}`)}`;
