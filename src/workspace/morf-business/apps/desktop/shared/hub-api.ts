import type { AppAccess, CheckoutPlanId, FirstRunMark, PlanTier } from './app-access.js';
import type { ErrorProjectBridge } from './error-project.js';
import type { DemoBridge } from './demo-recorder.js';
import type { CollabBridge } from './collab-api.js';
import type { CanvasImageAdjustments } from './canvas-images.js';
import type { ProjectMap } from './project-map.js';
import type { AtlasArchaeology, AtlasData, AtlasFog, AtlasRoute, AtlasTimeline } from './code-atlas.js';
import type { GitAtlasSnapshot } from './git-atlas.js';
import { AUTHORIZE_EFFECTS_CHANNEL, type AuthorizeEffectsRequest } from './intent-transactions.js';
import { SCENE_COMMIT_CHANNEL, SCENE_GET_CHANNEL, type SceneCommitResult, type SceneGetResult } from './spatial-scene.js';
import { SCULPT_CHANNELS, type SculptCommand, type SculptResult, type SculptTarget } from './sculpt.js';
import { VIBECHECK_CONNECT_CHANNELS, type VibecheckConnectBridge } from './vibecheck-connect.js';
import { VIBECHECK_HEAL_CHANNELS, type VibecheckHealBridge } from './vibecheck-heal.js';
import { REPO_SAFETY_CHANNELS, type RepoSafetyBridge } from './repo-safety.js';
import type { CheckpointTaskBridge } from './checkpoint-tasks.js';
import type { MissionBridge } from './zeta-mission.js';
import type { GitAtlasActionsBridge } from './git-atlas-actions.js';
import { VIBECHECK_REPO_TOOLS_CHANNELS, type VibecheckRepoToolsBridge } from './vibecheck-repo-tools.js';
/**
 * The contract between the Morf main process and its renderer.
 *
 * The preload script exposes an object of type `HubBridge` as
 * `window.volitionHub`. Everything here is plain data (structured-clone safe),
 * so the renderer never touches Node, the filesystem, or the IPC socket.
 *
 * Source of truth for every value is the repo's own `.volition/` directory
 * (rules.json, log.jsonl, ledger.jsonl, state.json, taint.json) plus the live
 * socket the guard broadcasts on. The hub never invents a verdict: rule edits
 * are compiled by `@wholestack/volition-contract` before they are written, and
 * "test a command" runs the same classify → kernel path as the guard.
 */

import type { AccountPage, AccountReadPath } from './account-api.js';
import type { AgencyBridge } from './agency-api.js';
import type { BusinessBridge } from './business-api.js';
import type { AdaptiveBridge } from './adaptive-api.js';
import type { ZetaPowersBridge } from './zeta-powers-api.js';
import type { MediaAccess } from './system-settings.js';
import type { CouncilBridge } from './council-api.js';
import type { JobsBridge } from './job-api.js';
import type { SoftwareImportBridge } from './software-import-api.js';
import type { ProjectPassport } from './passport.js';
import type { Ledger } from './obligation-ledger.js';
import type { DoorPage, DoorPath } from './doors.js';
import type { SoftwareSupplySelection, SupplyEvent, SupplyItemOpen } from './supply-use.js';

export type Verdict = 'allow' | 'ask' | 'deny';

/** Agents Volition can guard today (they expose a pre-tool hook). */
export type AgentId = 'claude-code' | 'cursor';

export type RuleMode = 'allow' | 'ask' | 'block';

export interface ToolCallView {
  readonly kind: 'shell' | 'read' | 'write' | 'other';
  readonly command?: string;
  readonly path?: string;
  readonly name?: string;
  readonly cwd?: string;
}

export interface ActionOutcome {
  readonly action: string;
  readonly status: string;
  readonly code?: string | null;
}

/** Files under a watched checkout changed on disk (an agent editing, or the owner). Paths are relative to the root. */
export interface FileChangeEvent {
  readonly root: string;
  readonly paths: readonly string[];
  /** IANA time of the change batch. */
  readonly at: string;
}

/** One decision, either from the guard (live or from log.jsonl) or made by the owner in the hub. */
export interface LiveEvent {
  /** Optional host-supplied identity; absent on older guard versions. */
  readonly sessionId?: string;
  readonly agentInstanceId?: string;
  readonly toolCallId?: string;
  readonly id: string;
  readonly timestamp: string;
  readonly agent: string;
  readonly root: string;
  readonly repoName: string;
  readonly verdict: Verdict;
  readonly message: string;
  readonly call: ToolCallView | null;
  readonly actions: readonly ActionOutcome[];
  /** 'guard' = the kernel's verdict; 'owner' = an approval decision made in the hub. */
  readonly source: 'guard' | 'owner';
}

/** An escalation waiting for the owner. The guard is blocked on it until `deadline`. */
export interface PendingApproval {
  readonly id: string;
  readonly receivedAt: string;
  /** After this the guard stops waiting and falls back to the agent's own permission prompt. */
  readonly deadline: string;
  readonly agent: string;
  readonly root: string;
  readonly repoName: string;
  readonly action: string;
  /** Plain-English label for `action`, e.g. "push to protected branches". */
  readonly actionLabel: string;
  /** The command or path the agent tried. */
  readonly detail: string;
  /** The guard's explanation ("Volition: needs your approval — ..."). */
  readonly reason: string;
}

export interface RuleRow {
  readonly action: string;
  readonly label: string;
  readonly description: string;
  readonly mode: RuleMode;
  /** For a conditional ask, when it asks, e.g. "pushing to main / master". */
  readonly condition?: string;
  /** The hub will not loosen this row (it protects Volition itself). */
  readonly locked?: boolean;
  readonly lockedReason?: string;
  /** Synthetic actions the guard raises itself (circuit breaker, perception taint). */
  readonly system?: boolean;
}

export interface RulesView {
  readonly ok: boolean;
  readonly error?: string;
  readonly contractHash?: string;
  readonly rows: readonly RuleRow[];
}

export interface BreakerView {
  readonly tripped: boolean;
  readonly trippedUntil?: string;
  readonly tripReason?: string;
  readonly mutationsLastMinute: number;
  readonly maxMutationsPerMinute: number;
  readonly consecutiveDenials: number;
  readonly maxConsecutiveDenials: number;
  readonly sensitiveTouchesLastMinute: number;
  readonly maxSensitiveTouchesPerMinute: number;
}

export interface TaintView {
  readonly isTainted: boolean;
  readonly source?: string;
  readonly taintedAt?: string;
  readonly expiresAt?: string;
}

export interface LedgerView {
  readonly valid: boolean;
  readonly totalEntries: number;
  readonly integrityMode: 'hmac-sha256' | 'sha256-chain';
  readonly genesisHash?: string;
  readonly tipHash?: string;
  /** Zero-based index of the first entry that fails verification. */
  readonly brokenIndex?: number;
  readonly error?: string;
}

export interface LedgerEntryView {
  readonly index: number;
  readonly timestamp: string;
  readonly hash: string;
  readonly prevHash: string;
  readonly agent: string;
  readonly event: string;
  readonly verdict: Verdict;
  readonly message: string;
  readonly call: ToolCallView | null;
  readonly contractHash: string | null;
  readonly actions: readonly ActionOutcome[];
}

export interface LedgerPage {
  /** Newest first. */
  readonly entries: readonly LedgerEntryView[];
  readonly total: number;
  readonly offset: number;
}

export interface AgentWiring {
  readonly id: AgentId;
  readonly label: string;
  /** The repo's hook config calls the Volition guard for this agent. */
  readonly wired: boolean;
  /** Where the wiring lives, e.g. ".claude/settings.json". */
  readonly configFile: string;
}

export interface DecisionCounts {
  readonly allow: number;
  readonly ask: number;
  readonly deny: number;
}

/** Where a watched root sits in git. Roots sharing `repoRoot` are one repository. */
export interface GitPlacement {
  /** The repository's main checkout; the sidebar groups by this. */
  readonly repoRoot: string;
  readonly repoName: string;
  /** Top of the checkout holding the root (the worktree folder). */
  readonly checkout: string;
  /** null = detached HEAD. */
  readonly branch: string | null;
  /** The main checkout, not a linked `git worktree`. */
  readonly isMainCheckout: boolean;
}

/** One checkout from `git worktree list`, main first. */
export interface WorktreeInfo {
  readonly path: string;
  /** Folder name, e.g. `.wt-h5-telemetry`. */
  readonly name: string;
  /** null = detached HEAD. */
  readonly branch: string | null;
  readonly head: string;
  readonly isMain: boolean;
  /** The folder is gone; `git worktree prune` would drop it. */
  readonly prunable: boolean;
  /** The hub watches this checkout. */
  readonly listed: boolean;
  readonly guarded: boolean;
  /** When the guard last logged a decision here (an agent acted in this checkout). */
  readonly lastAgentActivity?: string;
}

export interface RepoSummary {
  readonly root: string;
  readonly name: string;
  /** null when the root is not in a git checkout. */
  readonly git: GitPlacement | null;
  /** `.volition/rules.json` exists. */
  readonly guarded: boolean;
  readonly rulesOk: boolean;
  readonly rulesError?: string;
  readonly agents: readonly AgentWiring[];
  readonly taint: TaintView;
  readonly breaker: BreakerView;
  readonly ledger: LedgerView;
  /** Decisions in log.jsonl over the last 24 hours. */
  readonly last24h: DecisionCounts;
  readonly lastActivity?: string;
  /** The agent behind the most recent decision here. */
  readonly lastAgent?: string;
}

export interface RepoDetail extends RepoSummary {
  readonly rules: RulesView;
  /** Most recent decisions from log.jsonl, newest first. */
  readonly recent: readonly LiveEvent[];
}

/**
 * Touch ID before an approval leaves the hub. 'on' with Touch ID unavailable
 * refuses approvals (it never falls open); 'unavailable' means this machine
 * has never been able to prompt, so approvals are not gated.
 */
export type PresenceState = 'on' | 'off' | 'unavailable';

/** Who holds the HTML-overlay flag: the Studio overlay view stays hidden while any owner does. My business holds it while open. */
export type OverlayOwner = 'settings' | 'zeta' | 'business' | 'tasks';

export interface ZetaShortcutState {
  /** What the owner chose (an Electron accelerator); null: off. */
  readonly setting: string | null;
  /** The accelerator registered right now; null when off, taken by another app, or unusable. */
  readonly accelerator: string | null;
  /** Why a chosen shortcut is not registered. */
  readonly problem: 'taken' | 'invalid' | null;
}

export interface HubStatus {
  readonly version: string;
  readonly socketPath: string;
  readonly listening: boolean;
  /** Why the socket is not listening (e.g. another hub owns it). */
  readonly error?: string;
  /** Escalations are sent to the hub for a decision (otherwise the agent's own prompt asks). */
  readonly approvalsRouting: boolean;
  readonly keyFile: string;
  readonly presence: PresenceState;
}

export interface CheckResult {
  readonly verdict: Verdict;
  readonly message: string;
  readonly actions: ReadonlyArray<{
    readonly action: string;
    readonly verdict: Verdict;
    readonly args: Readonly<Record<string, string | boolean>>;
    readonly code: string | null;
  }>;
}

/**
 * `volition` is the native hub (home). `wholestack` is the Studio overlay: the
 * real web app in a WebContentsView below the top bar, opened per action.
 */
export type WorkspaceMode = 'volition' | 'wholestack';

/**
 * The owner signs in to their Morf account once. The session cookie lives
 * in the persisted web partition, so Studio never asks again; `checking` is the
 * probe at launch, `signed-out` shows the web sign-in page in the overlay.
 */
/** `locked`: a valid session exists, but Touch ID has not unlocked this launch (or the Mac locked since). */
/** One repository the signed-in GitHub CLI account can see. */
export interface GitHubRepoListing {
  readonly nameWithOwner: string;
  readonly description: string | null;
  readonly isPrivate: boolean;
  /** ISO time of the last push. */
  readonly updatedAt: string;
}

export type GitHubRepoList =
  | { readonly ok: true; readonly repos: readonly GitHubRepoListing[] }
  | { readonly ok: false; readonly reason: string };

export type AuthStatus = 'checking' | 'signed-out' | 'locked' | 'signed-in';

export interface AuthUser {
  readonly id: string;
  readonly email?: string;
  readonly name?: string;
}

export interface AuthState {
  readonly status: AuthStatus;
  readonly user: AuthUser | null;
  /** The web origin the overlay loads (WHOLESTACK_ORIGIN or the default). */
  readonly origin: string;
  /** Why the probe could not decide (offline, bad origin). Shown on the gate. */
  readonly error?: string;
  /** Whether the full launch gate is required (WHOLESTACK_REQUIRE_SIGN_IN=1). */
  readonly requireSignIn?: boolean;
}

/** Where the Studio overlay opens. */
export type StudioTarget =
  | { readonly kind: 'new' }
  | { readonly kind: 'import'; readonly owner: string; readonly name: string }
  /** A page on the web origin, by path: checkout, the dashboard, a Studio project. Main validates the path. */
  | { readonly kind: 'path'; readonly path: string }
  /** The create flow with the owner's typed brief already in it (`/?start=1&idea=`). */
  | { readonly kind: 'idea'; readonly idea: string }
  | StudioFamilyTarget;

/**
 * Start from a shelf entry: the web Studio opens that family's interview
 * instead of a blank prompt. Maps to `/studio?family=<id>&subcategory=<id>`,
 * the handoff apps/web/app/studio/page.tsx + studio-screen.tsx accept
 * (`parseStudioFamilyHandoff`); unknown ids are dropped there.
 */
export interface StudioFamilyTarget {
  readonly kind: 'family';
  readonly familyId: string;
  readonly subcategoryId?: string;
}

export interface GitHubOrigin {
  readonly owner: string;
  readonly name: string;
  /** The remote URL as git reports it. */
  readonly url: string;
}

/** One finished CLI run (volition init, shipgate init). */
export interface ToolRun {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The command that ran, for the owner's eyes. */
  readonly command: string;
}

/** A line of stdout/stderr streamed while a tool runs. */
export interface ToolOutput {
  readonly root: string;
  readonly tool: 'volition-init' | 'shipgate-scan' | 'shipgate-init' | 'zeta-agent' | 'vibecheck-connect' | 'vibecheck-truthpack' | 'vibecheck-roast' | 'vibecheck-reality' | 'vibecheck-reality-run' | 'vibecheck-surgeon' | `zeta-${ZetaCommandName}`;
  readonly stream: 'stdout' | 'stderr';
  readonly text: string;
  /** zeta-agent: which room's run this is (agentRoomLane), so parallel runs in one repository stream apart. */
  readonly lane?: string;
}

export interface ShipgateFinding {
  readonly file: string;
  readonly line: number | null;
}

export interface ShipgateEvidence {
  readonly id: string;
  readonly result: 'pass' | 'fail' | string;
  readonly claim: string;
  /** `file:line` pairs pulled out of a failing claim. */
  readonly findings: readonly ShipgateFinding[];
}

/** `shipgate scan --json` rendered natively. Advisory only: it never says SHIP. */
export interface ShipgateScanResult {
  readonly ok: boolean;
  /** CLEAR / BLOCKED / UNVERIFIED from the CLI, or 'ERROR' when it did not run. */
  readonly decision: string;
  readonly root: string;
  readonly fileCount: number;
  readonly gates: readonly string[];
  readonly evidence: readonly ShipgateEvidence[];
  readonly reasons: readonly string[];
  readonly note?: string;
  readonly error?: string;
  readonly exitCode: number;
  readonly ranAt: string;
  /** `.shipgate.json` exists in the repo root. */
  readonly initialized: boolean;
  readonly command: string;
}

export type VibecheckSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

export interface VibecheckFinding {
  readonly engine: string;
  readonly ruleId: string | null;
  readonly severity: VibecheckSeverity;
  /** Repo-relative, `/`-separated. */
  readonly file: string;
  readonly line: number;
  readonly message: string;
  readonly evidence: string;
  readonly suggestion: string | null;
  readonly confidence: number;
  /** Stable across line shifts: engine, rule, file and evidence. */
  readonly fingerprint: string;
  /** Not in the previous full check of this repo. False when there is no previous check. */
  readonly isNew: boolean;
}

/** A code-health metric over the findings. Never a ship decision: ShipGate decides that. */
export interface VibecheckHealth {
  readonly score: number;
  readonly grade: 'A' | 'B' | 'C' | 'D' | 'F';
  readonly dimensions: readonly { readonly key: string; readonly label: string; readonly score: number; readonly findings: number }[];
  readonly reducers: readonly { readonly label: string; readonly count: number; readonly penalty: number }[];
}

/**
 * "Check a repo": VibeCheck's static engines over a hub repository.
 * Static observations only. A finding can flag a problem; no result here
 * proves the code works or stands in for ShipGate's runtime evidence.
 */
export interface VibecheckResult {
  readonly ok: boolean;
  readonly root: string;
  readonly ranAt: string;
  readonly durationMs: number;
  readonly filesScanned: number;
  /** Over the size limit, so not read. */
  readonly filesSkipped: number;
  readonly engines: readonly string[];
  /** Engines that failed to start or threw on a file. Those reported nothing, which is not "clean". */
  readonly failures: readonly { readonly engine: string; readonly file?: string; readonly message: string }[];
  /** Counts over every finding, including any not carried in `findings`. */
  readonly bySeverity: Readonly<Record<VibecheckSeverity, number>>;
  readonly byEngine: Readonly<Record<string, number>>;
  /** Most severe first, capped; `truncated` says how many were left out. */
  readonly findings: readonly VibecheckFinding[];
  readonly truncated: number;
  /** Whether npm registry lookups were on (package names left the machine). */
  readonly registryLookups: boolean;
  /** Dropped by `vibecheck-ignore` comments or `.vibecheck/ignore`, as of the last full check. */
  readonly suppressed: number;
  readonly health: VibecheckHealth | null;
  /** 'changed': the last run re-read only changed files and merged them into the last full check. */
  readonly scope: 'full' | 'changed';
  /** Files the last changed-files run re-read. */
  readonly changedFiles: number;
  readonly newCount: number;
  /** When the full check that `isNew` compares against ran; null on a repo's first check. */
  readonly baselineAt: string | null;
  readonly error?: string;
}

export interface VibecheckScanOptions {
  /** Let the phantom-dependency engine ask the npm registry whether imports exist. Off by default. */
  readonly registryLookups?: boolean;
  /** 'changed': only files git reports as changed or untracked, merged into the last full check. Default 'full'. */
  readonly scope?: 'full' | 'changed';
}

export interface VibecheckIgnoreEntry {
  /** Repo-relative path or pattern. */
  readonly path: string;
  /** Limit the ignore to one rule; omit to ignore every rule for the path. */
  readonly rule?: string;
}

export type VibecheckExportFormat = 'sarif' | 'markdown' | 'json';

/** Code map (VibeCheck codegraph): what the repo's files and symbols are, and what reaches them. */
export interface CodeMapSummary {
  readonly files: number;
  readonly symbols: number;
  readonly edges: Readonly<Record<string, number>>;
  readonly reachable: { readonly files: number; readonly symbols: number };
  readonly roots: readonly { readonly id: string; readonly kind: string; readonly file: string }[];
  readonly rootCount: number;
  /** Not reachable from any entry point the map found. */
  readonly unreachableFiles: readonly { readonly path: string; readonly confidence?: number }[];
  readonly unreachableCount: number;
  readonly unreachableSymbols: readonly { readonly id: string; readonly name: string; readonly kind: string; readonly file: string; readonly line: number }[];
  readonly unreachableSymbolCount: number;
  /** Reachability could not be decided (dynamic imports, unresolved paths). Unknown is not dead. */
  readonly unknownCount: number;
  readonly moduleCount: number;
  readonly flowCount: number;
  readonly modules: readonly { readonly id: string; readonly label: string; readonly size: number; readonly files: readonly string[] }[];
  readonly flows: readonly {
    readonly id: string;
    readonly name: string;
    readonly entry: string;
    readonly steps: readonly { readonly symbolId: string; readonly name: string; readonly file: string; readonly line: number }[];
    readonly stepCount: number;
  }[];
  readonly errors: readonly { readonly file: string; readonly message: string }[];
  readonly errorCount: number;
  readonly buildDurationMs: number;
  readonly generatedAt: string;
}

export interface CodeMapHit {
  readonly symbolId: string;
  readonly name: string;
  readonly kind: string;
  readonly file: string;
  readonly line: number;
  readonly exported: boolean;
  readonly score: number;
}

export interface CodeMapImpact {
  readonly target: { readonly file?: string; readonly symbolId?: string };
  readonly direction: 'upstream' | 'downstream' | 'both';
  /** False when the target names no file or symbol in the map. */
  readonly found: boolean;
  readonly fileCount: number;
  readonly impacted: readonly { readonly symbolId: string; readonly name: string; readonly kind: string; readonly file: string; readonly line: number; readonly depth: number; readonly risk: string }[];
  readonly total: number;
  readonly byRisk: Readonly<Record<string, number>>;
  readonly files: readonly string[];
}

/** Context engine over the code map: how the repo is built, where it churns, its architecture rules. */
export interface RepoContextReport {
  /** Codebase DNA as computed by the engine; rendered field by field. */
  readonly dna: Readonly<Record<string, unknown>>;
  readonly temporal:
    | {
        readonly ok: true;
        readonly hotspots: readonly { readonly file: string; readonly commits: number; readonly churn: number; readonly authors: number; readonly lastChanged: string; readonly score: number }[];
        readonly coupling: readonly { readonly a: string; readonly b: string; readonly together: number; readonly strength: number }[];
        readonly owners: readonly { readonly file: string; readonly owner: string; readonly share: number }[];
        readonly window: { readonly days: number; readonly commits: number };
      }
    | { readonly ok: false; readonly reason: string };
  readonly architecture: {
    readonly rulesFile: string | null;
    readonly layers: readonly { readonly name: string; readonly files: number }[];
    readonly violations: readonly { readonly rule: string; readonly severity: string; readonly file: string; readonly line?: number; readonly message: string }[];
    readonly checked: boolean;
  };
  /** Markdown context for AI agents working in this repo. */
  readonly contextDocument: string;
  readonly failures: readonly { readonly part: string; readonly message: string }[];
}

export interface CodeMapResult {
  readonly root: string;
  readonly summary: CodeMapSummary;
  readonly context: RepoContextReport | null;
  /** Why the context engine produced nothing, when it failed outright. */
  readonly contextError: string | null;
  readonly builtAt: string;
  readonly graphMs: number;
  readonly durationMs: number;
}

export interface CodeMapFile {
  readonly file: string;
  readonly neighbors: {
    readonly imports: readonly string[];
    readonly importedBy: readonly string[];
    readonly symbols: readonly { readonly id: string; readonly name: string; readonly kind: string; readonly line: number; readonly exported: boolean }[];
  };
  /** The context engine's explanation of the file, rendered field by field. */
  readonly explanation: Readonly<Record<string, unknown>>;
  /** Markdown to hand an AI agent before it edits this file. */
  readonly agentContext: string;
}

/**
 * Studio API bridge. The renderer never talks to trymorf.com itself (its CSP
 * is `connect-src 'self'`): the main process fetches `/api/studio/*` on the
 * configured origin from the persisted web partition, so the owner's session
 * cookie — or the `ws_guest` cookie intake mints — travels with every call.
 */
export type StudioMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface StudioRequest {
  readonly method: StudioMethod;
  /** Path + query on the web origin. Must start with `/api/studio/`. */
  readonly path: string;
  /** JSON body (structured-clone safe). Ignored for GET. */
  readonly body?: unknown;
  /**
   * Where the build runs. Omitted means the native compiler on this machine.
   * `remote` is the hosted Studio API, and its errors stay its errors.
   */
  readonly engine?: 'native' | 'remote';
}

export interface StudioResponse {
  /** HTTP status; 0 when the origin could not be reached. */
  readonly status: number;
  readonly ok: boolean;
  /**
   * The parsed JSON body, the raw text when the answer was not JSON, or
   * `{ ok: false, code: 'NETWORK', message }` when nothing came back — the same
   * transport failure shape the web Studio clients produce.
   */
  readonly body: unknown;
}

/** One server-sent event from an open Studio stream (a build's `/stream`). */
export interface StudioStreamEvent {
  readonly id: string;
  /** The SSE `event:` name (`message` when the server sent none). */
  readonly event: string;
  /** The SSE `data:` lines joined with `\n` — JSON for build streams, parsed by the caller. */
  readonly data: string;
  readonly lastEventId?: string;
}

/** The stream closed: the server ended it, the renderer closed it, or it never opened (`error`). */
export interface StudioStreamEnd {
  readonly id: string;
  /** HTTP status of the stream response; 0 when the origin could not be reached. */
  readonly status: number;
  readonly error?: string;
}

/**
 * Where the native Studio canvas wants the live preview drawn, in CSS pixels
 * of the renderer's viewport (what `getBoundingClientRect` reports). The main
 * process hosts the generated app in its own partitioned WebContentsView at
 * these bounds: the renderer cannot iframe `/api/studio/preview/<slug>/`
 * (its CSP is `default-src 'self'`, and the preview needs the partition's
 * cookies), so it only ever says *where*, never *what*.
 */
export interface PreviewRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Validated page subpaths the Build preview switch can navigate to inside the same slug. */
export type PreviewPagePath = '' | 'login' | 'dashboard';

/** Where Morf's agent runtime web app is served, and whether it answered. */
/**
 * How much of the agent runtime UI the embedded view shows. `full` is the whole
 * runtime (its own agent list included); `conversation` hides the runtime's agent
 * list, for places where the desktop already lists the agents (the Chat sidebar).
 */
export type AgentsWebChrome = 'full' | 'conversation';

export interface AgentsWebStatus {
  readonly origin: string;
  readonly reachable: boolean;
  /**
   * `native`: the desktop's own agents, every one running on the ISL agent harness (default).
   * `remote`: the agent runtime web app (WHOLESTACK_AGENT_RUNTIME=remote). Missing = remote.
   */
  readonly mode?: 'native' | 'remote';
}

/**
 * Supported agent subscription and model providers. 'openai-compatible' is Cerebras / any
 * open-weight host speaking the OpenAI chat-completions API (base URL + model + key); it is the default.
 */
export type ZetaAgentProvider = 'openai-compatible' | 'claude' | 'codex' | 'devin' | 'droid' | 'google';
export type ZetaAgentAuthType = 'subscription' | 'api-key';

/**
 * Nonsecret identity of the connection an explicit room task was authorized to use. An
 * open-weight room runs one listed model (shared/open-weight-models.ts) on the owner's OpenRouter key.
 */
export type AgentTaskConnection =
  | { readonly provider: ZetaAgentProvider; readonly authType: ZetaAgentAuthType; readonly connectedAt: string; readonly model?: string; readonly reasoningEffort?: string }
  | { readonly provider: 'openrouter'; readonly authType: 'api-key'; readonly connectedAt: string; readonly model: string };

/** The agent rooms a task can name: a provider connection, or an open-weight model on OpenRouter. */
export type AgentRoomProvider = ZetaAgentProvider | 'openrouter';

/** The model the agent talks to (no key: keys live in the OS keychain via safeStorage). */
export interface ZetaAgentModelSettings {
  readonly provider: 'openai-compatible' | 'openai' | 'anthropic' | 'gemini';
  readonly model: string;
  readonly baseUrl?: string;
  /** NAME of the env var the key is exposed under to the agent runtime (never the key). */
  readonly apiKeyEnv: string;
}

/** Configure the OpenAI-compatible (Cerebras / open-weight) provider. Omitted fields keep their current value. */
export interface ZetaOpenAICompatibleInput {
  readonly baseUrl?: string;
  readonly model?: string;
  readonly apiKeyEnv?: string;
  /** Stored only in the OS keychain (Electron safeStorage); never written to disk in plaintext. */
  readonly apiKey?: string;
}

export interface ZetaAgentConnection {
  /** The shared Home/Create composer choice, selected and checked in main. */
  readonly selectedAgentId?: import('./agent-connections.js').AgentChoiceId;
  readonly connected: boolean;
  readonly provider: ZetaAgentProvider | null;
  readonly authType: ZetaAgentAuthType | null;
  readonly accountLabel: string | null;
  readonly connectedAt: string | null;
  readonly autoConnectAvailable?: {
    readonly claude: boolean;
    readonly codex: boolean;
    readonly google: boolean;
    readonly openaiCompatible?: boolean;
  };
  /**
   * What the owner's own CLIs said this launch (LOCK-A1-SUB-CLI-01). `signed-in` comes from the
   * CLI's status command, never from a folder existing. No path, account or email is included.
   */
  readonly subscriptions?: Readonly<Record<'claude' | 'codex', { readonly state: 'signed-in' | 'signed-out' | 'not-installed' | 'unknown'; readonly version: string | null }> & Partial<Record<'devin' | 'droid', { readonly state: 'signed-in' | 'signed-out' | 'not-installed' | 'unknown'; readonly version: string | null }>>>;
  /** Resolved model settings for the selected provider. */
  readonly model?: ZetaAgentModelSettings;
  /** Set when API keys could not be moved into / read from the OS keychain. Never contains a key. */
  readonly keyStorageError?: string | null;
  /** Claude only: whether connecting put the Morf plugin into the owner's own Claude Code. */
  readonly claudePlugin?: ClaudePluginStatus;
  /**
   * Which agent rooms can run now, each on its own connection: Claude, Codex, Devin, and Droid stay
   * connected, and the open-weight rooms need an OpenRouter key.
   */
  readonly rooms?: Readonly<Record<'claude' | 'codex' | 'openrouter', boolean> & Partial<Record<'devin' | 'droid' | 'google', boolean>>>;
}

/**
 * The Morf plugin in the owner's own Claude Code (electron/claude-plugin-install.ts). A Claude
 * subscription runs Morf there; the app never uses the subscription's credentials itself.
 */
export interface ClaudePluginStatus {
  readonly installed: boolean;
  readonly message: string;
}

export interface ZetaAgentRunRequest {
  readonly root: string;
  readonly prompt: string;
  /** Conversation context only; imported messages never grant tools or permissions. */
  readonly history?: readonly { readonly role: 'user' | 'bot'; readonly text: string }[];
  readonly provider?: AgentRoomProvider;
  /** Selected provider model; OpenRouter remains restricted to OPEN_WEIGHT_MODELS. */
  readonly model?: string;
  readonly reasoningEffort?: string;
  /**
   * Hold a verified change for the owner to apply or reject (the side-by-side room, where they pick
   * between agents) instead of writing it once ShipGate says SHIP.
   */
  readonly hold?: boolean;
  readonly role?: string;
  /** The screen the owner is on (a product id); main turns it into the same focus note chat gets. */
  readonly focus?: string | null;
  /** The open Studio project, by id: its facts join the note when the run works in its folder. */
  readonly project?: string | null;
  /** A mission's worker: its own lane, so several of one provider can run at once. */
  readonly worker?: string;
}

/** A zeta-agent run, plus the change card of the reply when it changed something. */
export interface ZetaAgentRun extends ToolRun {
  readonly usage?: AgentTurnUsage;
  readonly change?: AgentChange;
  /** Volition stopped the turn for want of the owner's grant. */
  readonly approval?: AgentApproval;
  /** The native agent whose thread holds the change card: agentsWebDecide applies or rejects it there. */
  readonly thread?: string;
}

/** One sentence of Kokoro audio for a zetaLocalSpeak id, or that id's end. */
export type ZetaLocalVoiceMessage =
  | { readonly id: number; readonly index: number; readonly pcm: Float32Array; readonly sampleRate: number }
  | { readonly id: number; readonly end: true; readonly ok: boolean };

/** Realtime voice availability, as the main process sees it. */
export type ZetaVoiceStatus = { readonly available: true; readonly model: string; readonly reason?: undefined } | { readonly available: false; readonly reason: string; readonly model?: undefined };

/** The answer to a voice SDP offer. */
export type ZetaVoiceAnswer = { readonly ok: true; readonly sdp: string } | { readonly ok: false; readonly message: string };

/**
 * Whose account the `zeta` / `wholestack` CLIs the desktop launches act as.
 * `desktop`: the desktop's sign-in, handed to the CLI store (electron/cli-session.ts).
 * `cli`: the owner's own `zeta login`, WHOLESTACK_TOKEN, or config key; left alone.
 * `account` is the desktop account's email (or name, or id) for `desktop`, else null.
 */
export interface CliSessionStatus {
  readonly signedIn: boolean;
  readonly account: string | null;
  readonly source: 'desktop' | 'cli' | 'none';
}

/** What the Canvas can make. `page` is the catch-all. */
export type CanvasKind = 'document' | 'logo' | 'slides' | 'video' | 'page' | 'image';
export type CanvasExportFormat = 'html' | 'pdf' | 'png' | 'svg';

/** One thing Morf made on the Canvas. The document itself is served at zeta-artifact://a/<id>. */
export interface CanvasArtifact {
  readonly id: string;
  readonly kind: CanvasKind;
  readonly title: string;
  /** The first request. */
  readonly prompt: string;
  /** The most recent request (the revision, when there was one). */
  readonly lastRequest: string;
  readonly status: 'writing' | 'ready' | 'error';
  readonly error: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revisions: number;
  /** Native size the document is drawn at. */
  readonly width: number;
  readonly height: number;
}

export interface CanvasMakeRequest {
  readonly prompt: string;
  /** Force a kind; otherwise Morf reads it from the words. */
  readonly kind?: CanvasKind;
  /** Revise this artifact instead of making a new one. */
  readonly reviseId?: string;
  /** The owner's sketch from the board, as a PNG data URL. */
  readonly sketch?: string;
}

export type CanvasEvent =
  | { readonly type: 'started'; readonly artifact: CanvasArtifact }
  | { readonly type: 'progress'; readonly id: string; readonly chars: number; readonly tail: string; readonly title: string | null }
  | { readonly type: 'done'; readonly artifact: CanvasArtifact }
  | { readonly type: 'failed'; readonly artifact: CanvasArtifact };

export interface CanvasStatus {
  readonly available: boolean;
  readonly model: string;
  readonly imageAvailable?: boolean;
  readonly imageModel?: string;
  readonly imageReason?: string | null;
  readonly reason: string | null;
}

export interface CanvasSaveResult {
  readonly ok: boolean;
  readonly path?: string;
  readonly error?: string;
}

/** A pre-made agent the runtime can add. */
export interface AgentsWebTemplate {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly tagline: string;
}

/** One agent in the runtime, as the Chat sidebar lists it. */
/** One message of an agent's runtime thread, flattened to text for the desktop's transcript. */
/**
 * A side chat's identity for one send: its messages are tagged with `id`, its history is `context` (the turns
 * it was forked with) plus its own messages, and the agent's other conversations never see them.
 */
export interface AgentsWebSideChat {
  readonly id: string;
  readonly context?: readonly { readonly role: 'user' | 'bot'; readonly text: string }[];
}

/** A native agent's reply while it streams. Display only: the finished reply arrives as a message. */
export interface AgentsWebDraft {
  readonly text: string;
  /** The side chat it belongs to; absent for the agent's main conversation. */
  readonly conversationId?: string;
}

export interface AgentsWebMessage {
  readonly id: string;
  readonly seq: number;
  readonly role: 'user' | 'bot' | 'system';
  readonly text: string;
  readonly createdAt: string;
  /** Native agents: the app change this turn made, with the ShipGate verification it ran. */
  readonly change?: AgentChange;
  /** Native agents: what this turn cost and how long it took, from the provider's own usage counts. */
  readonly usage?: AgentTurnUsage;
  /** Native agents: grants Volition refused this turn for want of the owner's approval. */
  readonly approval?: AgentApproval;
  /** Native agents: a failure the running app reported, posted without being asked. */
  readonly alert?: AgentAlert;
  /** The project conversation this message belongs to (the dock's per-project thread on Morf's thread). */
  readonly projectId?: string;
  /** The side chat this message belongs to (set by the desktop's fork; absent for the agent's main conversations). */
  readonly conversationId?: string;
  /** Where the message came from when not the native chat: the dock, Council, or the hosted agents view. */
  readonly source?: 'dock' | 'council' | 'agents-web' | 'studio';
  /** Dock: the task this line reports on (observed pipeline events carry it). */
  readonly taskId?: string;
}

/**
 * Something broke in a repository's running app, in the app's own words: the dev server stopped
 * (app_failed) or logged a server error (server_error). The evidence lines are verbatim log output.
 * open: waiting for the owner. fixing: the owner asked Morf to fix it (a normal turn).
 */
export interface AgentAlert {
  readonly id: string;
  readonly kind: 'app_failed' | 'server_error';
  readonly root: string;
  readonly source: string;
  readonly summary: string;
  readonly evidence: readonly string[];
  /** The last change applied on this repository shortly before, for timing only (not a cause). */
  readonly afterChange?: { readonly id: string; readonly appliedAt: string };
  readonly state: 'open' | 'fixing' | 'dismissed';
}

/** One model's share of a turn. Tokens are the provider's reported usage, never an estimate. */
export interface AgentModelUsage {
  readonly provider: string;
  readonly model: string;
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens?: number;
  /** Included in outputTokens, never added a second time to billed output. */
  readonly reasoningTokens?: number;
  readonly failedCalls?: number;
  /** Of the failed calls, those the provider rejected before doing work (429, 503); they cost nothing. */
  readonly rejectedCalls?: number;
  readonly usageComplete?: boolean;
  readonly baseUrl?: string;
  /** Known subtotal; a failed/unreported request still makes the total usd unknown. */
  readonly reportedUsd?: number | null;
  /** Wall time spent waiting on this model. */
  readonly ms: number;
  /** USD at the published list price; null when Morf has no checked price for this model. */
  readonly usd: number | null;
}

export interface AgentTurnUsage {
  readonly models: readonly AgentModelUsage[];
  readonly toolCalls: number;
  /** Wall time inside harness tools (ISL, Volition, ShipGate, VibeCheck). */
  readonly toolMs: number;
  readonly totalMs: number;
  /** Sum over models; null when any model in the turn is unpriced. */
  readonly usd: number | null;
  /** Conversation bytes the loop built vs. bytes sent after compaction, summed over model calls. */
  readonly context?: { readonly rawBytes: number; readonly sentBytes: number };
}

/** One grant Volition needs from the owner, exactly as Volition will check it. */
export interface AgentApprovalNeed {
  /** The exact AuthorityContext capability, e.g. schema:field.add:Invoice.revenue. */
  readonly grant: string;
  /** The gated effect kind, e.g. schema.field.add. */
  readonly kind: string;
  /** Volition's own reason for the deny. */
  readonly reason: string;
}

/**
 * pending: waiting for the owner. approved: the owner confirmed (Touch ID when available) and the
 * agent continued with exactly these grants for one turn. declined: nothing granted.
 */
export type AgentApprovalState = 'pending' | 'approved' | 'declined';

export interface AgentApproval {
  readonly id: string;
  readonly state: AgentApprovalState;
  readonly needs: readonly AgentApprovalNeed[];
  /** The project the change was for. */
  readonly root: string | null;
  readonly requestedAt: string;
  readonly decidedAt?: string;
  readonly note?: string;
  /** An explicit room keeps its provider and billing connection when approved or reopened. */
  readonly connection?: AgentTaskConnection;
  /** Side-chat continuation retains its inherited context and message identity. */
  readonly conversation?: AgentsWebSideChat;
}

/**
 * What ShipGate said about a change: the verification record the harness actually received in
 * this turn, never a summary the model wrote. Evidence items keep ShipGate's own kind and result.
 */
export interface AgentReceipt {
  readonly decision: string;
  readonly mode: 'incremental' | 'release';
  readonly reasons: readonly string[];
  readonly evidence: readonly { readonly kind: string; readonly claim: string; readonly result: 'pass' | 'fail' | 'inconclusive' }[];
  readonly failures: readonly { readonly check: string; readonly why: string; readonly fix: string }[];
  readonly artifactHash?: string;
  readonly verdictHash?: string;
}

/** One ISL delta (isl.propose_delta) or extension (extension.propose) the agent staged. */
export interface AgentChangeDelta {
  readonly operation: string;
  readonly target: string;
  /** The structured changes, as compact JSON. */
  readonly changes: string;
  readonly acceptance: readonly string[];
}

export interface AgentChangeFile {
  /** Project-relative disk path. */
  readonly path: string;
  readonly change: 'added' | 'modified' | 'deleted';
  readonly added: number;
  readonly removed: number;
  /** Unified diff, capped; absent for generated evidence files. */
  readonly diff?: string;
  /** Compiler output kept as ShipGate evidence (.wholestack/harness/generated), not the app's source. */
  readonly generated?: boolean;
}

/**
 * pending: ShipGate SHIP, held for the owner (nothing is on disk yet).
 * applied / rejected: the owner decided.
 * stale: the project changed on disk after verification; nothing was written.
 * expired: the held change was lost (Morf closed); nothing was written.
 * unverified: the agent staged a change that never got a SHIP; nothing was written.
 */
export type AgentChangeState = 'pending' | 'applied' | 'rejected' | 'stale' | 'expired' | 'unverified';

export interface AgentChange {
  readonly id: string;
  readonly state: AgentChangeState;
  readonly deltas: readonly AgentChangeDelta[];
  readonly files: readonly AgentChangeFile[];
  /** The last ShipGate verification of the turn; null when ShipGate never ran on it. */
  readonly receipt: AgentReceipt | null;
  readonly note?: string;
  readonly decidedAt?: string;
}

export interface AgentsWebAgent {
  /** Native agents: approvals waiting for the owner. */
  readonly pendingApprovals?: number;
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly status: string;
  readonly preview: string;
  readonly updatedAt: string;
}

/** Scan › Connect (truthpack, agent preset, context, ignore, commit hook) lives in shared/vibecheck-connect.ts. */
export interface HubBridge extends MissionBridge, VibecheckConnectBridge, VibecheckHealBridge, RepoSafetyBridge, CheckpointTaskBridge, GitAtlasActionsBridge, VibecheckRepoToolsBridge, CollabBridge, ErrorProjectBridge {
  readonly jobs: JobsBridge;
  /** Studio › Import existing software (shared/software-import-api.ts). */
  readonly softwareImport: SoftwareImportBridge;
  readonly agency: AgencyBridge;
  /** Launch: brand kit, launch kit, legal, domain and Operate for a Studio project (shared/business-api.ts). */
  readonly business: BusinessBridge;
  /** Adaptive Workspace: saved specs and tenant-scoped data (shared/adaptive-api.ts). */
  readonly adaptive: AdaptiveBridge;
  /** Morf's outward powers: propose, owner approves, run (shared/zeta-powers-api.ts). */
  readonly zetaPowers: ZetaPowersBridge;
  /** Morf's demo recorder: screen source, input log and save (shared/demo-recorder.ts). Absent outside the desktop app. */
  readonly demo?: DemoBridge;
  /** Read-only, bounded snapshot of a listed checkout. */
  getProjectMap(root: string): Promise<ProjectMap>;
  getStatus(): Promise<HubStatus>;
  setApprovalsRouting(on: boolean): Promise<HubStatus>;
  /** Turning Touch ID off prompts for Touch ID; the status says whether it changed. */
  setPresenceRequired(on: boolean): Promise<HubStatus>;

  /** Which surface fills the window: the Volition hub, or the Studio overlay. */
  getWorkspace(): Promise<WorkspaceMode>;
  setWorkspace(mode: WorkspaceMode): Promise<WorkspaceMode>;
  /** Opens Studio in the overlay (new project, or the GitHub import flow prefilled). */
  openStudio(target: StudioTarget): Promise<WorkspaceMode>;
  /**
   * An HTML overlay (Settings, the Morf HUD) is open: the Studio overlay view, which draws above all
   * HTML, hides until every owner has closed. `owner` defaults to 'settings'. Optional so fakes and older bridges still type-check.
   */
  setOverlayOpen?(open: boolean, owner?: OverlayOwner): Promise<void>;
  /** The summon-Morf shortcut as saved, and whether it is registered right now. */
  getZetaShortcut(): Promise<ZetaShortcutState>;
  /** Save a new summon-Morf shortcut (null: off) and register it now. Rejects when it is not a usable shortcut. */
  setZetaShortcut(accelerator: string | null): Promise<ZetaShortcutState>;

  getAuthState(): Promise<AuthState>;
  /** Sign in with email + password credentials or trigger the web sign-in flow. */
  signIn(credentials?: { email: string; password: string }): Promise<{ ok: boolean; error?: string; auth: AuthState }>;
  /** Opens the web sign-in page in the overlay. */
  /** Opens sign-in in the browser; `signUp` opens the site's sign-up page instead (the first screen's Create account). */
  openSignIn(options?: { readonly signUp?: boolean }): Promise<void>;
  /** Re-probe the session (the gate's "I signed in" / retry). */
  recheckAuth(): Promise<AuthState>;
  /** First run on a Mac: onboarding on the desktop is over, so main swaps the clear window for the app window. */
  finishDesktopStage(): Promise<void>;
  /** Settings › Morf › Run the setup again: main forgets the desktop stage is done and reopens Morf, setup first. */
  runSetupAgain?(): Promise<void>;
  /** Clears the web partition (cookies, storage) and shows the sign-in page again. */
  signOut(): Promise<AuthState>;
  /** Touch ID prompt; a match moves `locked` to `signed-in`. */
  unlock(): Promise<AuthState>;
  /** Creates a project- or account-bound checkout intent for embedded payment. */
  createCheckoutIntent(params: { product: string; projectSlug?: string | null }): Promise<unknown>;

  /** The repo's GitHub origin, or null when it has none (local-only repos). */
  getGitHubOrigin(root: string): Promise<GitHubOrigin | null>;
  /** Runs `volition init --dir <root>` and rescans the repo. */
  volitionInit(root: string): Promise<ToolRun>;
  /** Removes Volition's agent hooks. Rules stay. The checkout shows as unguarded. */
  volitionUnguard(root: string): Promise<ToolRun>;
  /** Runs `shipgate scan --json <root>`; the result is cached per repo. */
  shipgateScan(root: string): Promise<ShipgateScanResult>;
  /** Runs `shipgate init --dir <root>`. */
  shipgateInit(root: string): Promise<ToolRun>;
  /** The last scan for this repo in this hub session, if any. */
  getShipgateResult(root: string): Promise<ShipgateScanResult | null>;
  /** Check a repo: VibeCheck's static engines over the tree, off the main thread. Cached per repo. */
  vibecheckScan(root: string, options?: VibecheckScanOptions): Promise<VibecheckResult>;
  /** The last check for this repo in this hub session, if any. */
  getVibecheckResult(root: string): Promise<VibecheckResult | null>;
  /** Writes an entry to the repo's `.vibecheck/ignore`, re-checks that file, and returns the updated result. */
  vibecheckIgnore(root: string, entry: VibecheckIgnoreEntry): Promise<VibecheckResult>;
  /** Saves the last check as SARIF or Markdown where the owner picks. Null when cancelled. */
  vibecheckExport(root: string, format: VibecheckExportFormat): Promise<string | null>;
  /** Opens a repo file in its default app. The path must stay inside the repo. */
  vibecheckOpenFile(root: string, file: string): Promise<void>;
  /** Turn watch mode on or off (omit `on` to read it). Watching re-checks changed files after edits settle. */
  vibecheckWatch(root: string, on?: boolean): Promise<boolean>;
  /** Results produced by watch mode. */
  onVibecheckResult(listener: (result: VibecheckResult) => void): () => void;
  /** Builds (or rebuilds) the repo's code map and context report. Nothing is written into the repo. */
  codeMapBuild(root: string): Promise<CodeMapResult>;
  /** The last map built this session, if any. */
  codeMapLast(root: string): Promise<CodeMapResult | null>;
  codeMapSearch(root: string, query: string): Promise<readonly CodeMapHit[]>;
  /** Blast radius: what depends on a file or symbol (upstream), or what it depends on (downstream). */
  codeMapImpact(root: string, target: { file?: string; symbolId?: string }, direction?: 'upstream' | 'downstream' | 'both'): Promise<CodeMapImpact>;
  codeMapFile(root: string, file: string): Promise<CodeMapFile>;
  /** Saves the repo's agent context document where the owner picks. Null when cancelled. */
  codeMapSaveContext(root: string): Promise<string | null>;
  /** 3D atlas data from the repo's code map (built first if needed). */
  atlasData(root: string): Promise<AtlasData>;
  atlasRoute(root: string, from: string, to: string): Promise<AtlasRoute>;
  atlasFog(root: string): Promise<AtlasFog>;
  atlasTimeline(root: string): Promise<AtlasTimeline>;
  atlasArchaeology(root: string, target: string): Promise<AtlasArchaeology>;
  /** Obligation ledger: contract clauses joined to ShipGate evidence for this repo. */
  getObligations(root: string): Promise<Ledger>;

  listRepos(): Promise<RepoSummary[]>;
  getRepo(root: string): Promise<RepoDetail | null>;
  /** Opens a folder picker; resolves null if cancelled. */
  addRepo(): Promise<RepoSummary | null>;
  /** Import a bounded ZIP through the native file picker; never installs or runs it. */
  addProjectZip(): Promise<RepoSummary | null>;
  /** Repositories the GitHub CLI (gh) account can see on this Mac. */
  listGitHubRepos(): Promise<GitHubRepoList>;
  /** Asks where to put it, clones owner/name (or a GitHub URL), and adds the clone. Null if cancelled. */
  addGitHubRepo(locator: string): Promise<RepoSummary | null>;
  removeRepo(root: string): Promise<void>;
  revealRepo(root: string): Promise<void>;
  /** One passport per project: the watched checkouts grouped by repository, with scans, agents, and the owner's links. */
  listPassports(): Promise<ProjectPassport[]>;
  /** Opens an http(s) URL in the system browser. */
  openExternal(url: string): Promise<void>;
  /** Every checkout of the repository `root` belongs to (`git worktree list`). */
  listWorktrees(root: string): Promise<WorktreeInfo[]>;
  /** Map › Git Atlas: a read-only, provenance-tagged snapshot of the repository `root` belongs to. */
  gitAtlasSnapshot(root: string): Promise<GitAtlasSnapshot>;
  /** Starts watching a worktree of an already-watched repository. */
  watchWorktree(root: string, worktreePath: string): Promise<RepoSummary | null>;

  setRuleMode(root: string, action: string, mode: RuleMode): Promise<RulesView>;
  checkCommand(root: string, command: string): Promise<CheckResult>;
  clearTaint(root: string): Promise<void>;
  resetBreaker(root: string): Promise<void>;

  verifyLedger(root: string): Promise<LedgerView>;
  getLedger(root: string, offset: number, limit: number): Promise<LedgerPage>;

  listApprovals(): Promise<PendingApproval[]>;
  /**
   * False if the request already ended. Rejects (and leaves the request
   * waiting) when presence is on and Touch ID did not confirm an approval.
   */
  resolveApproval(id: string, approved: boolean, reason?: string): Promise<boolean>;

  /** One JSON call to `/api/studio/*` on the web origin, with the partition's cookies. Never rejects on HTTP errors. */
  studioRequest(request: StudioRequest): Promise<StudioResponse>;
  /**
   * The review card's explicit "Authorize schema/workflow change" gesture for one pending
   * table transaction: exactly its gated effect ids. Main decides (Volition); the renderer
   * never mints a grant, and Apply never calls this.
   */
  authorizeIntentEffects(request: AuthorizeEffectsRequest): Promise<unknown>;
  /** Opens an SSE stream at `path`; events arrive on `onStudioStream` tagged with the returned id until `onStudioStreamEnd`. */
  studioStreamOpen(path: string): Promise<string>;
  studioStreamClose(id: string): Promise<void>;

  /**
   * Shows the generated app at `/api/studio/preview/<slug>/` on the web origin
   * in a partitioned view over the renderer at `rect`. One preview at a time:
   * a second call with another slug navigates the same view.
   */
  studioPreviewShow(slug: string, rect: PreviewRect, page?: PreviewPagePath): Promise<void>;
  /** The canvas moved or resized the frame. Cheap; may be called every animation frame. */
  studioPreviewBounds(rect: PreviewRect): Promise<void>;
  /** Hides the preview view (the canvas left the screen, or the owner went back to the hub). */
  studioPreviewHide(): Promise<void>;
  /** Read compiler-declared app objects and hit-test the owner's pointers in the native preview. */
  studioPreviewObjects(points: readonly import('./preview-objects').PreviewPointer[], feedback?: import('./preview-objects').PreviewEditFeedback | null): Promise<import('./preview-objects').PreviewObjectsSnapshot | null>;
  /** Work's click-to-edit: waits for the owner's click in the preview; null when it is hidden, changed or the pick is cancelled. */
  studioPreviewPick(): Promise<import('./preview-objects').PreviewPickedElement | null>;
  studioPreviewPickCancel(): Promise<void>;
  /** Reversible presentation only; absent on older desktop builds and browser previews. */
  readonly voicePreview?: import('./voice-preview').VoicePreviewBridge;
  /** Read the project's saved Spatial Workstation arrangement, or null when it has never been arranged. */
  spatialSceneGet(projectId: string): Promise<SceneGetResult>;
  /**
   * Commit typed scene operations. Main validates the payload and asks Volition
   * before anything is written; a refusal changes nothing on disk.
   */
  spatialSceneCommit(request: { projectId: string; operations: readonly import('./spatial-scene').SceneOperation[]; origin: 'pointer' | 'hand' | 'voice' | 'system' }): Promise<SceneCommitResult>;
  /** Live Sculpt: start a warm draft preview for a project (one at a time). */
  sculptStart(projectId: string): Promise<SculptResult>;
  /** Apply one typed edit to the draft; resolves when the live app has caught up. */
  sculptCommand(request: { projectId: string; target: SculptTarget; command: SculptCommand }): Promise<SculptResult>;
  sculptUndo(projectId: string): Promise<SculptResult>;
  sculptRedo(projectId: string): Promise<SculptResult>;
  sculptState(projectId: string): Promise<SculptResult>;
  sculptStop(projectId: string): Promise<SculptResult>;

  /** Whether the main process can place a realtime voice call (it holds the key; the renderer never does). */
  /** Probes the agent runtime web app (`AGENT_RUNTIME_WEB_URL`, default http://localhost:5173). */
  agentsWebStatus(): Promise<AgentsWebStatus>;
  /**
   * Shows the agent runtime web app in its own partitioned view over the renderer at `rect`.
   * `chrome` defaults to `full`; `conversation` hides the runtime's own agent list.
   */
  agentsWebShow(rect: PreviewRect, chrome?: AgentsWebChrome): Promise<void>;
  /** The Agents frame moved or resized. Cheap; may be called every animation frame. */
  agentsWebBounds(rect: PreviewRect): Promise<void>;
  /** Hides the agents view (the tab closed, or something must draw above it). */
  agentsWebHide(): Promise<void>;
  /** Shows a door (the Shop's storefront) in the signed-in web session, over the renderer at `rect`. */
  doorShow(rect: PreviewRect, path?: DoorPath): Promise<void>;
  /** The door's frame moved or resized. Cheap; may be called every animation frame. */
  doorBounds(rect: PreviewRect): Promise<void>;
  /** Hides the door view (the door closed, or something must draw above it). */
  doorHide(): Promise<void>;
  /** Each page a door lands on, so the desktop can offer to build the app shown there. */
  onDoorPage(listener: (page: DoorPage) => void): () => void;
  /** Opens a Software.Supply item's original source in Studio. The result arrives through onSupplyEvent. */
  supplyUse(selection: SoftwareSupplySelection): Promise<void>;
  onSupplyEvent(listener: (event: SupplyEvent) => void): () => void;
  /** Prepares and registers a bundled Software.Supply item for Studio. */
  supplyOpenItem(item: SupplyItemOpen): Promise<RepoSummary>;
  /** An address on the no-network preview origin for a Software.Supply page, or null where the bridge has none (srcdoc then). */
  supplyPreview(html: string): Promise<string | null>;
  /** Copies source from Marketplace, including when the desktop canvas is inactive. */
  copyMarketplaceSource?(source: string): Promise<void>;
  /** The runtime's agents, read through the embedded view's own signed-in session. */
  agentsWebAgents(): Promise<AgentsWebAgent[]>;
  /**
   * Show one agent's conversation in the embedded view. With `fromSeq`, the
   * messages before it are hidden (a desktop conversation that started there).
   */
  agentsWebOpen(botId: string, fromSeq?: number | null): Promise<void>;
  /** Latest message seq in the agent's runtime thread, or -1 when it is empty. */
  agentsWebHeadSeq(botId: string): Promise<number>;
  /** The reply the agent is writing right now, as far as it has streamed; null when none. Optional on older builds. */
  agentsWebDraft?(botId: string): Promise<AgentsWebDraft | null>;
  /** The agent's messages with fromSeq <= seq < toSeq (toSeq null = up to now), oldest first. */
  agentsWebTranscript(botId: string, fromSeq: number, toSeq: number | null): Promise<AgentsWebMessage[]>;
  /** Pre-made agents the runtime can add. */
  agentsWebTemplates(): Promise<AgentsWebTemplate[]>;
  /** Add an agent from a template; resolves with its id. */
  agentsWebCreate(templateId: string): Promise<{ id: string }>;
  /**
   * Native agents only: send a message. Starts one ISL-harness turn on `root` (a listed repo or
   * null) or, with `project`, on that saved Studio project's folder (main resolves the id; a path
   * is never taken from the renderer); `fromSeq` is where the open conversation started. Resolves
   * with the user message's seq once recorded; the reply and the harness steps arrive in the transcript.
   */
  /** `focus`: the destination the owner is on (a ProductId); main tells the agent where they are. */
  agentsWebSend(botId: string, text: string, options?: { root?: string | null; project?: string | null; fromSeq?: number | null; focus?: string | null; conversation?: AgentsWebSideChat; /** What SkimpCode knows about the business from its tools on this Mac (src/brief/business-brief.ts). */ brief?: string }): Promise<{ seq: number }>;
  /**
   * Native agents only: the owner applies or rejects a held change (AgentChange state 'pending').
   * Apply writes it only if the project on disk still matches what ShipGate verified.
   */
  agentsWebDecide(botId: string, changeId: string, decision: 'apply' | 'reject'): Promise<AgentsWebMessage>;
  /**
   * Native agents only: the owner answers an approval request. Approve asks for Touch ID when it is
   * available, then runs one more turn whose Volition scope holds exactly the requested grants.
   */
  agentsWebApprove(botId: string, approvalId: string, decision: 'approve' | 'decline'): Promise<AgentsWebMessage>;
  /**
   * Native agents only: act on an alert. 'fix' starts a Morf turn on the alert's repository with
   * its evidence (resolves with that message's seq); 'dismiss' closes it (seq null).
   */
  agentsWebAlert(botId: string, alertId: string, action: 'fix' | 'dismiss'): Promise<{ seq: number | null }>;
  /** Canvas: whether Morf can make things (a model key in the main process). */
  canvasStatus(): Promise<CanvasStatus>;
  canvasList(): Promise<CanvasArtifact[]>;
  /** Start making or revising; resolves at once, progress arrives on onCanvasEvent. */
  canvasMake(request: CanvasMakeRequest): Promise<CanvasArtifact>;
  canvasCancel(id: string): Promise<void>;
  canvasDelete(id: string): Promise<void>;
  canvasExport(id: string, format: CanvasExportFormat, adjustments?: CanvasImageAdjustments): Promise<CanvasSaveResult>;
  /** Save a recorded video artifact (WebM bytes from the player). */
  canvasSaveRecording(id: string, data: Uint8Array): Promise<CanvasSaveResult>;
  /** URL the artifact frame loads; null in the browser preview (no protocol there). */
  canvasArtifactUrl(id: string, version: number): string | null;
  onCanvasEvent(listener: (event: CanvasEvent) => void): () => void;

  /** Morf Agent provider connection and run */
  agentChat?(request: import('./agent-chat.js').AgentChatRequest): Promise<import('./agent-chat.js').AgentChatResponse>;
  getZetaAgentConnection(): Promise<ZetaAgentConnection>;
  selectZetaAgent(id: import('./agent-connections.js').AgentChoiceId): Promise<ZetaAgentConnection>;
  connectZetaSubscription(provider: ZetaAgentProvider): Promise<ZetaAgentConnection>;
  /** Runs the plan's own browser sign-in (codex login / claude auth login), then connects it. Optional on older builds. */
  signInZetaSubscription?(provider: ZetaAgentProvider): Promise<ZetaAgentConnection>;
  setZetaApiKey(provider: ZetaAgentProvider, apiKey: string): Promise<ZetaAgentConnection>;
  configureZetaOpenAICompatible(input: ZetaOpenAICompatibleInput): Promise<ZetaAgentConnection>;
  disconnectZetaAgent(): Promise<ZetaAgentConnection>;
  runZetaAgent(request: ZetaAgentRunRequest): Promise<ZetaAgentRun>;
  /** Morf Live: activation measured in the owner's PostHog and traced to their code (shared/live-api.ts). */
  live?: import('./live-api').LiveBridge;
  /** One prompt to two to four rooms at once (shared/multi-model-turn.ts); every answer's writes stay held. Optional on older builds. */
  runMultiModelTurn?(request: import('./multi-model-turn.js').MultiModelRunRequest): Promise<import('./multi-model-turn.js').MultiModelTurn>;
  /** Stop a running comparison by the turn id the renderer chose; false when it was not running. */
  cancelMultiModelTurn?(turnId: string): Promise<boolean>;

  zetaVoiceStatus(): Promise<ZetaVoiceStatus>;
  /** Optional on older builds and browser previews. Always local; the owner reviews the transcript. */
  readonly systemAudio?: import('./system-audio-api.js').SystemAudioBridge;
  readonly voiceGuidance?: import('./voice-guidance-api.js').VoiceGuidanceBridge;
  /** Relays the renderer's WebRTC SDP offer to the realtime API and returns the answer. Never rejects. */
  /** `profile` 'setup': the first-run setup guide's call (its own instructions); omitted: Studio's Morf. */
  zetaVoiceConnect(offerSdp: string, profile?: 'setup'): Promise<ZetaVoiceAnswer>;
  /** Which hosted listeners are set up: GPT-Live (an OpenAI key) and Deepgram (its key). */
  /** Which hosted listeners have a key: GPT-Live (OpenAI), Deepgram, and ElevenLabs (the same key Morf's ElevenLabs voice uses). */
  voiceListeners(): Promise<{ gptLive: boolean; deepgram: boolean; elevenlabs?: boolean }>;
  /** Deepgram dictation through main (the key never reaches a page): PCM in, words out on onVoiceDictation. */
  voiceDictationStart(): Promise<{ ok: true; id: number } | { ok: false; message: string }>;
  voiceDictationAudio(id: number, pcm16: ArrayBuffer): void;
  voiceDictationFinish(id: number): void;
  onVoiceDictation(listener: (event: { id: number } & VoiceDictationEvent) => void): () => void;
  /** Hold-to-talk: Right Option going down and up in any Morf view, Studio included. */
  onVoiceHold(listener: (hold: { down: boolean }) => void): () => void;
  /**
   * Morf's summon shortcut (Option-Space by default) going down and up, as the main process saw it. A global
   * shortcut never reaches the page as a key event, so this is how the onboarding's keys light up; `needs`
   * names a macOS permission the native key helper is still missing, so the page can say so.
   */
  onZetaShortcutHeld(listener: (press: ZetaShortcutPress) => void): () => void;
  /** Type dictated words into the box that had focus when the key went down. */
  voiceInsertText(text: string): void;
  /**
   * The microphone's system permission, for the surfaces that open the mic. On macOS an undecided status
   * is asked here, once, so the owner sees the real prompt (getUserMedia alone fails silently); elsewhere
   * 'unknown', and getUserMedia decides.
   */
  voiceMicAccess(): Promise<MediaAccess>;
  /**
   * Morf's voice with no network and no key: Kokoro-82M on this Mac (zeta-neural-voice.ts). Each sentence arrives as PCM on
   * onZetaLocalVoice, then { end }. `installing`: the one-time model download has started; nothing is spoken this time.
   */
  zetaLocalSpeak(text: string): Promise<{ ok: true; id: number } | { ok: false; installing?: boolean }>;
  onZetaLocalVoice(listener: (message: ZetaLocalVoiceMessage) => void): () => void;
  /** Open System Settings › Privacy › Microphone (macOS; nothing elsewhere). */
  voiceOpenMicSettings(): Promise<void>;

  /** Morf Council: agent seats read and answered through the main process. */
  readonly council: CouncilBridge;

  /** Each returns an unsubscribe function. */
  onEvent(listener: (event: LiveEvent) => void): () => void;
  onApprovals(listener: (pending: PendingApproval[]) => void): () => void;
  /** A repo's `.volition/` changed on disk (rules, log, ledger, breaker, taint). */
  onRepoChanged(listener: (root: string) => void): () => void;
  onStatus(listener: (status: HubStatus) => void): () => void;
  onAuthChanged(listener: (state: AuthState) => void): () => void;
  /** The main process pushes the workspace it is showing (the Back control, a sign-out). */
  onWorkspaceChanged(listener: (mode: WorkspaceMode) => void): () => void;
  /** ⌘B pressed while an embedded view (the chat pane) had focus: fold or unfold the left panel. */
  onSidebarToggle?(listener: () => void): () => void;
  onToolOutput(listener: (output: ToolOutput) => void): () => void;
  onStudioStream(listener: (event: StudioStreamEvent) => void): () => void;
  onStudioStreamEnd(listener: (end: StudioStreamEnd) => void): () => void;


  /** Account view: one GET to an allowlisted account route (shared/account-api.ts), with the partition's cookies. Never rejects on HTTP errors. */
  accountRequest(path: AccountReadPath): Promise<StudioResponse>;
  /** Opens an Account page (billing, pricing) of the web app in the Morf overlay. */
  openAccountPage(page: AccountPage): Promise<WorkspaceMode>;
  /** True only on the owner's unpackaged checkout with WHOLESTACK_OWNER_PASS=1 (electron/owner-pass.ts). */
  getOwnerPass?(): Promise<boolean>;
  /** What this Morf may do now (shared/app-access.ts). Main decides; a surface without these stays closed. */
  getAppAccess?(): Promise<AppAccess>;
  onAppAccessChanged?(listener: (access: AppAccess) => void): () => void;
  /** Asks the server again (the wall's "I've paid, check again"). */
  recheckAppAccess?(): Promise<AppAccess>;
  /** The walkthrough marks its build, then its end. */
  markFirstRun?(mark: FirstRunMark): Promise<AppAccess>;
  /** Opens the pricing page for that tier in the browser. */
  openCheckout?(tier: CheckoutPlanId): Promise<void>;
  /** The `zeta` commands the hub can run natively, with their gate and the CLI's own one-line help. */
  zetaCommands(): Promise<ZetaCommandInfo[]>;
  /**
   * Runs an allowlisted `zeta <command> ...args` in `root` (argv, no shell);
   * output streams on `onToolOutput` as `zeta-<command>`. Rejects commands or
   * flags outside the allowlist. A non-zero exit resolves with ok: false.
   */
  zetaRun(root: string, command: string, args: string[]): Promise<ToolRun>;

  /** Inspects Git diff in repo checkout. */
  gitDiff(root: string, options?: { staged?: boolean }): Promise<GitDiffSummary>;
  /** Stages every change in the checkout and commits it with `message` (the owner's own action). */
  gitCommit(root: string, message: string): Promise<GitPublishResult>;
  /** Pushes the current branch to origin, setting the upstream on its first push. */
  gitPush(root: string): Promise<GitPublishResult>;
  /** Pushes if needed, then opens GitHub's compare page for a pull request against the default branch. */
  gitPullRequest(root: string): Promise<GitPublishResult>;
  /** Agent Orchestrator status: queues, locks, logical agents, and throughput metrics */
  agentOrchestratorStatus(): Promise<import('./orchestrator-api').AgentOrchestratorStatus>;
  /** Active and recent multi-agent plans */
  agentOrchestratorPlans(): Promise<readonly import('./orchestrator-api').CoordinatedPlan[]>;
  /** Dispatches a coordinated multi-agent plan with single-writer locks and dependency execution */
  agentOrchestratorDispatch(request: import('./orchestrator-api').CoordinatedPlanRequest): Promise<import('./orchestrator-api').CoordinatedPlan>;
  /** Cancels an active coordinated plan */
  agentOrchestratorCancel(planId: string): Promise<boolean>;
}

/** IPC channel names shared by main and preload. */
export type VoiceDictationEvent =
  | { type: 'open' }
  | { type: 'text'; text: string; final: boolean }
  | { type: 'error'; message: string }
  | { type: 'closed' };

/** One press of Morf's summon shortcut as the main process saw it (HubBridge.onZetaShortcutHeld). */
export interface ZetaShortcutPress {
  readonly down: boolean;
  /** A macOS permission the native key helper still lacks, so the press stopped at the shortcut. */
  readonly needs?: 'input-monitoring';
}

export const HUB_CHANNELS = {
  matchErrorProject: 'hub:match-error-project',
  startErrorFix: 'hub:start-error-fix',
  getStatus: 'hub:get-status',
  setApprovalsRouting: 'hub:set-approvals-routing',
  setPresenceRequired: 'hub:set-presence-required',
  getWorkspace: 'hub:get-workspace',
  setWorkspace: 'hub:set-workspace',
  openStudio: 'hub:open-studio',
  setOverlayOpen: 'hub:set-overlay-open',
  getZetaShortcut: 'hub:get-zeta-shortcut',
  setZetaShortcut: 'hub:set-zeta-shortcut',
  getAuthState: 'hub:get-auth-state',
  signIn: 'hub:sign-in',
  openSignIn: 'hub:open-sign-in',
  recheckAuth: 'hub:recheck-auth',
  desktopStageDone: 'hub:desktop-stage-done',
  runSetupAgain: 'hub:run-setup-again',
  signOut: 'hub:sign-out',
  createCheckoutIntent: 'hub:create-checkout-intent',
  getGitHubOrigin: 'hub:get-github-origin',
  volitionInit: 'hub:volition-init',
  volitionUnguard: 'hub:volition-unguard',
  shipgateScan: 'hub:shipgate-scan',
  shipgateInit: 'hub:shipgate-init',
  getShipgateResult: 'hub:get-shipgate-result',
  vibecheckScan: 'hub:vibecheck-scan',
  getVibecheckResult: 'hub:get-vibecheck-result',
  vibecheckIgnore: 'hub:vibecheck-ignore',
  vibecheckExport: 'hub:vibecheck-export',
  vibecheckOpenFile: 'hub:vibecheck-open-file',
  vibecheckWatch: 'hub:vibecheck-watch',
  vibecheckResult: 'hub:vibecheck-result',
  ...VIBECHECK_CONNECT_CHANNELS,
  ...VIBECHECK_HEAL_CHANNELS,
  ...REPO_SAFETY_CHANNELS,
  ...VIBECHECK_REPO_TOOLS_CHANNELS,
  codeMapBuild: 'hub:code-map-build',
  codeMapLast: 'hub:code-map-last',
  codeMapSearch: 'hub:code-map-search',
  codeMapImpact: 'hub:code-map-impact',
  codeMapFile: 'hub:code-map-file',
  codeMapSaveContext: 'hub:code-map-save-context',
  atlasData: 'hub:atlas-data',
  atlasRoute: 'hub:atlas-route',
  atlasFog: 'hub:atlas-fog',
  atlasTimeline: 'hub:atlas-timeline',
  atlasArchaeology: 'hub:atlas-archaeology',
  getObligations: 'hub:get-obligations',
  unlock: 'hub:unlock',
  authChanged: 'hub:auth-changed',
  workspaceChanged: 'hub:workspace-changed',
  sidebarToggle: 'hub:sidebar-toggle',
  toolOutput: 'hub:tool-output',
  listRepos: 'hub:list-repos',
  getRepo: 'hub:get-repo',
  addRepo: 'hub:add-repo',
  addProjectZip: 'hub:add-project-zip',
  listGitHubRepos: 'hub:list-github-repos',
  addGitHubRepo: 'hub:add-github-repo',
  removeRepo: 'hub:remove-repo',
  revealRepo: 'hub:reveal-repo',
  listPassports: 'hub:list-passports',
  openExternal: 'hub:open-external',
  listWorktrees: 'hub:list-worktrees',
  gitAtlasSnapshot: 'hub:git-atlas-snapshot',
  watchWorktree: 'hub:watch-worktree',
  setRuleMode: 'hub:set-rule-mode',
  checkCommand: 'hub:check-command',
  clearTaint: 'hub:clear-taint',
  resetBreaker: 'hub:reset-breaker',
  verifyLedger: 'hub:verify-ledger',
  getLedger: 'hub:get-ledger',
  listApprovals: 'hub:list-approvals',
  resolveApproval: 'hub:resolve-approval',
  studioRequest: 'studio:request',
  /** Review card "Authorize schema/workflow change": main mints per-transaction Volition grants (native-studio authorizeIntentEffects). */
  authorizeIntentEffects: AUTHORIZE_EFFECTS_CHANNEL,
  studioStreamOpen: 'studio:stream-open',
  studioStreamClose: 'studio:stream-close',
  studioStreamEvent: 'studio:stream-event',
  studioStreamEnd: 'studio:stream-end',
  studioPreviewShow: 'studio:preview-show',
  studioPreviewBounds: 'studio:preview-bounds',
  studioPreviewHide: 'studio:preview-hide',
  studioPreviewObjects: 'studio:preview-objects',
  studioPreviewPick: 'studio:preview-pick',
  studioPreviewPickCancel: 'studio:preview-pick-cancel',
  /** The editable Spatial Workstation scene. Main is the only writer; both are Volition-gated. */
  spatialSceneGet: SCENE_GET_CHANNEL,
  spatialSceneCommit: SCENE_COMMIT_CHANNEL,
  sculptStart: SCULPT_CHANNELS.start,
  sculptCommand: SCULPT_CHANNELS.command,
  sculptUndo: SCULPT_CHANNELS.undo,
  sculptRedo: SCULPT_CHANNELS.redo,
  sculptState: SCULPT_CHANNELS.state,
  sculptStop: SCULPT_CHANNELS.stop,
  agentsWebStatus: 'agents-web:status',
  agentsWebShow: 'agents-web:show',
  agentsWebBounds: 'agents-web:bounds',
  agentsWebHide: 'agents-web:hide',
  doorShow: 'door:show',
  doorBounds: 'door:bounds',
  doorHide: 'door:hide',
  shopPage: 'door:page',
  agentsWebAgents: 'agents-web:agents',
  agentsWebOpen: 'agents-web:open',
  agentsWebTemplates: 'agents-web:templates',
  agentsWebCreate: 'agents-web:create',
  agentsWebHeadSeq: 'agents-web:head-seq',
  agentsWebDraft: 'agents-web:draft',
  agentsWebTranscript: 'agents-web:transcript',
  agentsWebSend: 'agents-web:send',
  agentsWebDecide: 'agents-web:decide',
  agentsWebAlert: 'agents-web:alert',
  agentsWebApprove: 'agents-web:approve',
  collabRequest: 'collab:request',
  collabAuth: 'collab:auth',
  collabEvent: 'collab:event',
  supplyUse: 'supply:use',
  supplyEvent: 'supply:event',
  supplyOpenItem: 'supply:open-item',
  supplyPreview: 'supply:preview',
  copyMarketplaceSource: 'marketplace:copy-source',
  canvasStatus: 'canvas:status',
  canvasList: 'canvas:list',
  canvasMake: 'canvas:make',
  canvasCancel: 'canvas:cancel',
  canvasDelete: 'canvas:delete',
  canvasExport: 'canvas:export',
  canvasSaveRecording: 'canvas:save-recording',
  canvasEvent: 'canvas:event',
  zetaVoiceStatus: 'zeta-voice:status',
  zetaVoiceConnect: 'zeta-voice:connect',
  voiceListeners: 'voice:listeners',
  voiceDictationStart: 'voice:dictation-start',
  voiceDictationAudio: 'voice:dictation-audio',
  voiceDictationFinish: 'voice:dictation-finish',
  voiceDictation: 'voice:dictation',
  voiceHold: 'voice:hold',
  zetaShortcutHeld: 'zeta:shortcut-held',
  voiceInsertText: 'voice:insert-text',
  voiceMicAccess: 'voice:mic-access',
  zetaLocalSpeak: 'zeta-voice:local-speak',
  zetaLocalVoice: 'zeta-voice:local-voice',
  event: 'hub:event',
  approvals: 'hub:approvals',
  repoChanged: 'hub:repo-changed',
  filesChanged: 'hub:files-changed',
  status: 'hub:status',
  zetaCommands: 'zeta:commands',
  zetaRun: 'zeta:run',
  agentChat: 'agent-chat:request',
  zetaAgentStatus: 'zeta-agent:status',
  zetaAgentSelect: 'zeta-agent:select',
  zetaAgentConnectSubscription: 'zeta-agent:connect-subscription',
  zetaAgentSignInSubscription: 'zeta-agent:sign-in-subscription',
  zetaAgentSetApiKey: 'zeta-agent:set-api-key',
  zetaAgentConfigureOpenAICompatible: 'zeta-agent:configure-openai-compatible',
  zetaAgentDisconnect: 'zeta-agent:disconnect',
  zetaAgentRun: 'zeta-agent:run',
  gitDiff: 'hub:git-diff',
  gitCommit: 'hub:git-commit',
  gitPush: 'hub:git-push',
  gitPullRequest: 'hub:git-pull-request',
  accountRequest: 'account:request',
  openAccountPage: 'account:open-page',
  getOwnerPass: 'account:owner-pass',
  appAccess: 'account:app-access',
  appAccessChanged: 'account:app-access-changed',
  recheckAppAccess: 'account:app-access-recheck',
  markFirstRun: 'account:first-run-mark',
  openCheckout: 'account:open-checkout',
  agentOrchestratorStatus: 'agent-orchestrator:status',
  agentOrchestratorPlans: 'agent-orchestrator:plans',
  agentOrchestratorDispatch: 'agent-orchestrator:dispatch',
  agentOrchestratorCancel: 'agent-orchestrator:cancel',
  zetaMissionList: 'zeta-mission:list',
  zetaMissionStart: 'zeta-mission:start',
  zetaMissionStop: 'zeta-mission:stop',
  zetaMissionTell: 'zeta-mission:tell',
  zetaMissionAnswer: 'zeta-mission:answer',
  zetaMissionResume: 'zeta-mission:resume',
  zetaMissionChanged: 'zeta-mission:changed',
} as const;

/** The `zeta` commands the desktop runs (a subset of .vibecheck/truthpack/cli-commands.json). */
export type ZetaCommandName = 'status' | 'whoami' | 'projects' | 'plan' | 'spec' | 'build' | 'boot' | 'preview' | 'doctor' | 'deploy';

/** The router's gate for a command, as the truthpack names it. */
export type ZetaGate = 'ungated' | 'build_free' | 'paid_delivery';

export interface ZetaCommandInfo {
  readonly name: ZetaCommandName;
  readonly gate: ZetaGate;
  /** The blurb from `zeta --help`. */
  readonly description: string;
  readonly usage: string;
  /** Whether the command takes positionals (an idea, a buildId). */
  readonly args: 'none' | 'required';
  /** Flags the command accepts (without `--`), besides --json and --help. */
  readonly flags: readonly string[];
}

export interface GitFileDiff {
  readonly path: string;
  readonly oldPath?: string;
  readonly status: 'added' | 'modified' | 'deleted' | 'renamed';
  readonly additions: number;
  readonly deletions: number;
  readonly patch: string;
}

export interface GitDiffSummary {
  readonly root: string;
  readonly branch: string;
  readonly clean: boolean;
  readonly totalAdditions: number;
  readonly totalDeletions: number;
  readonly files: readonly GitFileDiff[];
  readonly rawDiff: string;
  readonly diffHash: string;
}

export interface GitStatusSummary {
  readonly root: string;
  readonly branch: string;
  readonly clean: boolean;
  readonly modified: readonly string[];
  readonly untracked: readonly string[];
  readonly staged: readonly string[];
}

/** One commit, push or pull-request attempt from the Changes tab, as a sentence the owner can read. */
export interface GitPublishResult {
  readonly ok: boolean;
  readonly branch: string;
  readonly message: string;
  /** The new commit, short, after a successful commit. */
  readonly sha?: string;
  /** The pull request page that was opened. */
  readonly url?: string;
}

export interface BoundedChangeRequest {
  readonly id?: string;
  readonly agent?: string;
  readonly title: string;
  readonly description: string;
  readonly targetFile: string;
  readonly content: string;
  readonly action: 'write_file' | 'patch_file' | 'add_invariant' | 'configure_routine';
  readonly forceEscalation?: boolean;
}

export interface BoundedChangeResult {
  readonly status: 'applied' | 'escalation_pending' | 'rejected';
  readonly approvalId?: string;
  readonly file: string;
  readonly diffHash?: string;
  readonly message: string;
}

export interface DurableRecordInput {
  readonly agent: string;
  readonly task: string;
  readonly approval?: {
    readonly id: string;
    readonly action: string;
    readonly approvedAt: string;
    readonly approver: string;
  };
  readonly diffSummary: {
    readonly diffHash: string;
    readonly filesChanged: readonly string[];
    readonly totalAdditions: number;
    readonly totalDeletions: number;
  };
  readonly shipgate?: {
    readonly verdict: 'SHIP' | 'NO_SHIP' | 'ADVISORY';
    readonly passedChecks: number;
    readonly totalChecks: number;
    readonly attestationHash: string;
  };
  readonly ledgerTip?: string;
}

export interface DurableResultRecord extends DurableRecordInput {
  readonly id: string;
  readonly timestamp: string;
  readonly root: string;
  readonly repoName: string;
  readonly recordSeal: string;
}

export interface ExternalEffectReceipt {
  readonly effectId: string;
  readonly type: 'webhook_dispatch' | 'email_dispatch' | 'calendar_sync';
  readonly target: string;
  readonly status: number;
  readonly payloadSummary: string;
  readonly confirmedAt: string;
  readonly receiptHash: string;
}

export interface BusinessRoutineSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly schedule: string;
  readonly authorityBoundary: string;
  readonly lastRunAt?: string;
  readonly lastStatus?: 'success' | 'escalated' | 'failed';
  readonly totalRuns: number;
  readonly failureMemoryCount: number;
}

export interface BusinessRoutineExecutionResult {
  readonly routineId: string;
  readonly name: string;
  readonly status: 'success' | 'escalated' | 'failed';
  readonly executedAt: string;
  readonly externalEffects: readonly ExternalEffectReceipt[];
  readonly recordsProcessed: number;
  readonly outcomeSummary: string;
  readonly failureMemory: {
    readonly retries: number;
    readonly deadLetterCount: number;
    readonly lastFailure?: string | null;
  };
  readonly ledgerEntryHash: string;
}

export interface ProductReadinessItem {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly status: 'ready' | 'pending' | 'blocked';
  readonly evidence?: string;
}

export interface SalesFact {
  readonly id: string;
  readonly claim: string;
  readonly proofSource: string;
  readonly verifiedAt: string;
}

export interface CampaignDraft {
  readonly id: string;
  readonly title: string;
  readonly channel: string;
  readonly copy: string;
  readonly factsReferenced: readonly string[];
}

export interface DealRow {
  readonly id: string;
  readonly customer: string;
  readonly product: string;
  readonly tier: string;
  readonly amount: number;
  readonly settledAt: string;
  readonly stripePaymentId: string;
  readonly entitlementStatus: 'active' | 'provisioning' | 'expired';
  readonly commission: number;
}

export interface SellerDeskData {
  readonly readinessScore: number;
  readonly readinessItems: readonly ProductReadinessItem[];
  readonly salesFacts: readonly SalesFact[];
  readonly campaigns: readonly CampaignDraft[];
  readonly deals: readonly DealRow[];
  readonly totalSettledRevenue: number;
  readonly totalCommission: number;
}

export interface IslRequirementRow {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly status: 'satisfied' | 'pending' | 'violated';
  readonly description: string;
  readonly boundClause?: string;
}

export interface IslClauseRow {
  readonly id: string;
  readonly name: string;
  readonly kind: 'invariant' | 'lifecycle_restriction' | 'action' | 'gate';
  readonly statement: string;
  readonly sourceFile: string;
  readonly lineRange: string;
}

export interface SourceFinding {
  readonly id: string;
  readonly severity: 'info' | 'warning' | 'error';
  readonly clauseId: string;
  readonly filePath: string;
  readonly lineNumber: number;
  readonly message: string;
}

export interface IslContractSummary {
  readonly root: string;
  readonly repoName: string;
  readonly contractFound: boolean;
  readonly contractModifiedAt: string | null;
  readonly lastProofAt: string | null;
  readonly proofFreshness: 'fresh' | 'stale' | 'unproven';
  readonly requirements: readonly IslRequirementRow[];
  readonly clauses: readonly IslClauseRow[];
  readonly findings: readonly SourceFinding[];
}

export interface LandingProofItem {
  readonly label: string;
  readonly value: string;
}

export interface LandingProposal {
  readonly id: string;
  readonly topology: string;
  readonly headline: string;
  readonly subheadline: string;
  readonly ctaText: string;
  readonly proofBand: readonly LandingProofItem[];
  readonly accentNote: string;
}

export interface LandingProposalResult {
  readonly success: boolean;
  readonly proposalId: string;
  readonly filePath: string;
  readonly previewSlug: string;
  readonly message: string;
}

export * from './orchestrator-api.js';

/** The Studio path a mic take goes to for ElevenLabs transcription; main answers it with the owner's ElevenLabs key. */
export const ELEVENLABS_TRANSCRIBE_PATH = '/api/studio/voice/transcribe';
