/**
 * Shared task classifier and provider preview. Estimates use local reference
 * rates. The host owns verification, dispatch and per-attempt accounting.
 */

/** Renderer event that opens the Smart Router bar (Cerebras key, mode, $0 lock). */
export const SMART_ROUTER_OPEN_EVENT = 'jargonaut:smart-router-open';

export type SmartRoutingMode = 'smart-auto' | 'fast-first' | 'subscriptions-only' | 'pinned';
export type ComplexityLevel = 'L1' | 'L2' | 'L3' | 'L4';
export type SmartTargetLane = 'cerebras' | 'frontier' | 'openrouter';
export type ReasoningEffortLevel = 'low' | 'medium' | 'high';
export type FrontierSubscriptionKey = 'codex' | 'claude' | 'google' | 'grok';
export type WorkspaceAgentKey = FrontierSubscriptionKey | 'cerebras' | 'openrouter';

/** Verified work can be answered locally or need only a small amount of unresolved model reasoning. */
export type VerifiedCapabilityMatch = 'none' | 'direct' | 'composition' | 'hybrid';

export interface ModelRateSpec {
  readonly id: string;
  readonly label: string;
  readonly inputPer1MUsd: number;
  readonly cachedInputPer1MUsd: number;
  readonly outputPer1MUsd: number;
  readonly tokensPerSecond: number;
  readonly baseOverheadMs: number;
}

/**
 * Reference rates for preview estimates only. Actual charges require usage receipts.
 */
export const SMART_ROUTER_RATES: Readonly<Record<'cerebrasFast' | 'cerebrasCompact' | 'frontierStandard', ModelRateSpec>> = {
  cerebrasFast: {
    id: 'gpt-oss-120b',
    label: 'Cerebras gpt-oss-120b',
    inputPer1MUsd: 0.35,
    cachedInputPer1MUsd: 0.35,
    outputPer1MUsd: 0.75,
    tokensPerSecond: 3000,
    baseOverheadMs: 320,
  },
  cerebrasCompact: {
    id: 'qwen-3.8-27b',
    label: 'Cerebras qwen-3.8-27b',
    inputPer1MUsd: 0.25,
    cachedInputPer1MUsd: 0.25,
    outputPer1MUsd: 0.60,
    tokensPerSecond: 2600,
    baseOverheadMs: 280,
  },
  frontierStandard: {
    id: 'gpt-5.4',
    label: 'Frontier Reference (GPT-5.4 / Claude)',
    inputPer1MUsd: 2.50,
    cachedInputPer1MUsd: 0.25,
    outputPer1MUsd: 15.00,
    tokensPerSecond: 95,
    baseOverheadMs: 2400,
  },
} as const;

export interface SmartRoutingSignal {
  readonly id: string;
  readonly weight: number;
  readonly detail: string;
}

export interface SmartTaskClassification {
  readonly cleanedPrompt: string;
  readonly explicitOverride: SmartTargetLane | null;
  readonly complexity: ComplexityLevel;
  readonly riskTier: 'fast' | 'verified' | 'critical';
  readonly score: number;
  readonly idealLane: SmartTargetLane;
  readonly recommendedEffort: ReasoningEffortLevel;
  readonly escalateOnVerificationFailure: boolean;
  readonly referencedPaths: readonly string[];
  readonly hasIslxContractSignal: boolean;
  readonly signals: readonly SmartRoutingSignal[];
  readonly summary: string;
  readonly elapsedMs: number;
}

export interface ConnectedWorkspaceProviders {
  readonly cerebras: boolean;
  readonly openrouter?: boolean;
  readonly codex: boolean;
  readonly claude: boolean;
  readonly google: boolean;
  readonly grok?: boolean;
  /** Epoch ms until which Cerebras is temporarily bypassed after a 402/429/auth failure. */
  readonly cerebrasCooldownUntilMs?: number | null;
}

export interface SmartRouterConfig {
  readonly mode: SmartRoutingMode;
  /**
   * When true, blocks all paid/metered API calls (`cerebras` and paid `openrouter` models) and routes
   * exclusively across the 4 main subscription CLIs (`codex`, `claude`, `google`, `grok` — plus `:free` OpenRouter models).
   */
  readonly zeroApiSpend: boolean;
  readonly cerebrasModel: string;
  readonly openrouterDefaultModel?: string;
  /** What Agent SKIM1.0 runs on with a Vercel Token Pass (shared/token-pass.ts). */
  readonly tokenPassModel?: string;
  readonly preferredFrontier: 'auto' | FrontierSubscriptionKey;
  /** Optional cheaper model per provider for turns backed by verified reusable capabilities. */
  readonly verifiedCapabilityModels?: Partial<Record<FrontierSubscriptionKey, string>>;
}

export const DEFAULT_SMART_ROUTER_CONFIG: SmartRouterConfig = {
  mode: 'smart-auto',
  zeroApiSpend: false,
  cerebrasModel: 'gpt-oss-120b',
  openrouterDefaultModel: 'z-ai/glm-5.3:free',
  preferredFrontier: 'auto',
};

export interface SmartSavingsEstimate {
  readonly estimatedInputTokens: number;
  readonly estimatedOutputTokens: number;
  readonly cerebrasUsd: number;
  readonly frontierUsd: number;
  readonly savedUsd: number;
  readonly cerebrasMs: number;
  readonly frontierMs: number;
  readonly savedMs: number;
  /** Estimated output/thinking tokens avoided when routing L1/L2 on `low` effort in subscription mode. */
  readonly subscriptionTokensSaved: number;
}

export interface SmartRouteDecision {
  /** A null selection blocks dispatch when no authorized target is available. */
  readonly selectedProvider: WorkspaceAgentKey | null;
  readonly selectedLane: SmartTargetLane | null;
  readonly fallbackFrontierProvider: FrontierSubscriptionKey | null;
  readonly model?: string;
  readonly reasoningEffort: ReasoningEffortLevel;
  readonly escalateOnFailure: boolean;
  readonly bypassedCerebrasReason: string | null;
  readonly verifiedCapabilityMatch?: VerifiedCapabilityMatch;
  readonly classification: SmartTaskClassification;
  readonly savings: SmartSavingsEstimate;
  readonly badgeLabel: string;
  readonly explanation: string;
}

export interface SmartRouterLedgerEntry {
  readonly at: string;
  readonly promptPreview: string;
  readonly complexity: ComplexityLevel;
  readonly initialProvider: WorkspaceAgentKey;
  readonly finalProvider: WorkspaceAgentKey;
  readonly escalated: boolean;
  readonly escalationReason?: string | null;
  readonly savedUsd: number;
  readonly savedMs: number;
  readonly actualWallMs: number;
}

export interface SmartRouterStateSnapshot {
  readonly config: SmartRouterConfig;
  readonly cerebrasKeyConfigured: boolean;
  readonly cerebrasKeySource: 'keychain' | 'env-opt-in' | 'none';
  readonly openrouterKeyConfigured: boolean;
  readonly openrouterKeySource: 'keychain' | 'env-opt-in' | 'none';
  readonly openrouterCustomModels: readonly string[];
  readonly cerebrasCooldownUntilMs: number | null;
  readonly totals: {
    readonly routedTurns: number;
    readonly cerebrasTurns: number;
    readonly frontierTurns: number;
    readonly escalationsToFrontier: number;
    readonly zeroTokenAbilityHits: number;
    readonly savedUsd: number;
    readonly savedMs: number;
    readonly subscriptionTokensSaved: number;
  };
  readonly recentDecisions: readonly SmartRouterLedgerEntry[];
}

const EXPLICIT_FAST_PREFIX = /^(?:\[Execution Mode:[^\]\r\n]+\]\s*)?(?:\/(?:cerebras|fast)(?:\s+|$)|@cerebras(?:\s+|$)|\[tier:\s*fast\]\s*)/i;
const EXPLICIT_FRONTIER_PREFIX = /^(?:\[Execution Mode:[^\]\r\n]+\]\s*)?(?:\/(?:frontier|deep)(?:\s+|$)|@frontier(?:\s+|$)|\[tier:\s*frontier\]\s*)/i;
const EXPLICIT_FAST_PHRASE = /\b(?:use cerebras|run on cerebras|fast[- ]tier only)\b/i;
const EXPLICIT_FRONTIER_PHRASE = /\b(?:use frontier|run on frontier|use (?:claude|codex) directly|deep architectural review)\b/i;

const CRITICAL_SECURITY_OR_MONEY_RE =
  /\b(?:auth|authentication|authorize|oauth|oidc|jwt|rbac|session\s+token|password|passkey|keychain|safeStorage|secret|credential|api[-_ ]?key|payment|billing|stripe|checkout|escrow|treasury|ledger|wallet|wire\s+transfer|royalty\s+settlement|fx\s+settlement|drop\s+table|alter\s+table|schema\s+migration|database\s+migration|ed25519|signature\s+verification|self[-_ ]?escalation|permission\s+gate|volition\s+rule|constitution)\b/i;

const CRITICAL_PATH_RE =
  /(?:^|\/)(?:\.volition\/|engine\/Sources\/|migrations?\/|FROZEN-[^/\s]+|\.env(?:\.[a-z0-9_-]+)?|auth[-_a-z0-9]*\.[cm]?[jt]sx?|security[-_a-z0-9]*\.[cm]?[jt]sx?|capability-evolution\.mjs|risk-router\.mjs)/i;

const DEEP_SYSTEMS_RE =
  /\b(?:smt|z3|cvc5|prover|ir-obligations|formal\s+proof|unsat|counterexample|wasm\s+binary|bytecode|compiler\s+lowering|multi-target\s+codegen|race\s+condition|deadlock|mutex|atomics|linearizability|consensus|distributed\s+transaction|state\s+machine\s+invariant|memory\s+leak|heap\s+snapshot)\b/i;

// Amendment A1 Lesson (H07): uncontracted wire-format / canonical parsers & adversarial sanitizers
// frequently trip fast models unless paired with an `.islx` contract or explicit probe suite.
const ADVERSARIAL_PARSER_RE =
  /\b(?:wire\s+format|canonical\s+(?:integer|json|decimal|encoding)|cursor\s+codec|sql\s+injection|sqli|xss|path\s+traversal|symlink\s+escape|deserializ|binary\s+parser|ieee[- ]?754|overflow\s+bound|malformed\s+input)\b/i;

const CROSS_CUTTING_SCOPE_RE =
  /\b(?:refactor\s+across|across\s+(?:all|every|the\s+entire)|all\s+callers|(?:entire|whole)\s+(?:codebase|repo|repository|workspace|project)|end-to-end\s+refactor|root[- ]cause|architectural\s+redesign|multi-file|every\s+package)\b/i;

const FAST_UI_DOCS_QA_RE =
  /\b(?:css|style|styling|padding|margin|spacing|border|shadow|color|colour|font|typography|badge|pill|tooltip|icon|button\s+(?:label|text|style)|readme|changelog|comment|typo|spelling|copywriting|placeholder|rename\s+variable|format|lint|explain\s+(?:how|what|why)|what\s+does|where\s+is|summarize|list\s+the)\b/i;

const PURE_FAST_EXT_RE = /\.(?:css|scss|less|md|mdx|txt|svg|json|ya?ml)$/i;
// A security-boundary bug is never a docs tweak, even when its example paths are .txt or .json files.
const SECURITY_BOUNDARY_RE = /\b(?:symlinks?|path\s+traversal|sandbox|escap(?:e|es|ed|ing)|outside\s+the\s+(?:workspace|repo|project)|containment|injection|privilege)\b/i;
const ISLX_SIGNAL_RE = /\.islx\b|\bdomain\s+[A-Z][A-Za-z0-9_]*\s*\{|\brequires\b[\s\S]{0,120}\bensures\b/i;
const PATH_TOKEN_RE = /(?:^|[\s`'"])((?:[a-zA-Z0-9_.-]+\/)*\.env(?:\.[a-zA-Z0-9_-]+)?|(?:[a-zA-Z0-9_.-]+\/)*FROZEN-[a-zA-Z0-9_.-]+|(?:[a-zA-Z0-9_.-]+\/)+[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8}|[a-zA-Z0-9_.-]+\.(?:tsx?|jsx?|mjs|cjs|css|md|islx|swift|rs|py|json))(?:$|[\s`'",.:;)])/g;

export function extractReferencedPaths(text: string): string[] {
  const seen = new Set<string>();
  const sample = text.slice(0, 12_000);
  for (const match of sample.matchAll(PATH_TOKEN_RE)) {
    const candidate = match[1]?.trim();
    if (!candidate || candidate.startsWith('http://') || candidate.startsWith('https://')) continue;
    seen.add(candidate);
    if (seen.size >= 24) break;
  }
  return [...seen];
}

function tokenProfileForComplexity(level: ComplexityLevel): { inputTokens: number; outputTokens: number } {
  switch (level) {
    case 'L1':
      return { inputTokens: 900, outputTokens: 420 };
    case 'L2':
      return { inputTokens: 1850, outputTokens: 920 };
    case 'L3':
      return { inputTokens: 3600, outputTokens: 1850 };
    case 'L4':
      return { inputTokens: 5200, outputTokens: 2900 };
  }
}

export function computeRateUsd(rate: ModelRateSpec, inputTokens: number, outputTokens: number, cachedTokens = 0): number {
  const uncached = Math.max(0, inputTokens - cachedTokens);
  return (
    (uncached * rate.inputPer1MUsd +
      Math.max(0, cachedTokens) * rate.cachedInputPer1MUsd +
      Math.max(0, outputTokens) * rate.outputPer1MUsd) /
    1_000_000
  );
}

export function estimateRouteSavings(opts: {
  readonly complexity: ComplexityLevel;
  readonly selectedLane: SmartTargetLane;
  readonly reasoningEffort: ReasoningEffortLevel;
  readonly zeroApiSpend: boolean;
  readonly cerebrasModel?: string;
  readonly actualInputTokens?: number | null;
  readonly actualOutputTokens?: number | null;
  readonly actualCachedTokens?: number | null;
}): SmartSavingsEstimate {
  const base = tokenProfileForComplexity(opts.complexity);
  const inputTokens = typeof opts.actualInputTokens === 'number' && opts.actualInputTokens > 0 ? opts.actualInputTokens : base.inputTokens;
  const outputTokens = typeof opts.actualOutputTokens === 'number' && opts.actualOutputTokens > 0 ? opts.actualOutputTokens : base.outputTokens;
  const cachedTokens = typeof opts.actualCachedTokens === 'number' && opts.actualCachedTokens >= 0 ? opts.actualCachedTokens : 0;

  const cerebrasRate = opts.cerebrasModel === 'qwen-3.8-27b' ? SMART_ROUTER_RATES.cerebrasCompact : SMART_ROUTER_RATES.cerebrasFast;
  const frontierRate = SMART_ROUTER_RATES.frontierStandard;

  const cerebrasUsd = round6(computeRateUsd(cerebrasRate, inputTokens, outputTokens, cachedTokens));
  // Frontier models with default/medium reasoning typically emit ~1.6x tokens on the same coding turn.
  const frontierEquivOut = Math.round(outputTokens * 1.6);
  const frontierUsd = round6(computeRateUsd(frontierRate, inputTokens, frontierEquivOut, cachedTokens));

  const cerebrasMs = Math.round(cerebrasRate.baseOverheadMs + (outputTokens / cerebrasRate.tokensPerSecond) * 1000);
  const frontierMs = Math.round(frontierRate.baseOverheadMs + (frontierEquivOut / frontierRate.tokensPerSecond) * 1000);

  if (opts.selectedLane === 'cerebras') {
    return {
      estimatedInputTokens: inputTokens,
      estimatedOutputTokens: outputTokens,
      cerebrasUsd,
      frontierUsd,
      savedUsd: round6(Math.max(0, frontierUsd - cerebrasUsd)),
      cerebrasMs,
      frontierMs,
      savedMs: Math.max(0, frontierMs - cerebrasMs),
      subscriptionTokensSaved: 0,
    };
  }

  // When running on Frontier Subscription CLI with smart `low` effort on L1/L2 tasks:
  // metered API savings are $0 (honest accounting!), while reduced thinking effort still saves time & quota tokens.
  const lowEffortBonus = opts.reasoningEffort === 'low' && (opts.complexity === 'L1' || opts.complexity === 'L2');
  const subscriptionTokensSaved = lowEffortBonus ? Math.round(outputTokens * 0.55) : 0;
  const effortSavedMs = lowEffortBonus ? Math.round((subscriptionTokensSaved / frontierRate.tokensPerSecond) * 1000) : 0;

  return {
    estimatedInputTokens: inputTokens,
    estimatedOutputTokens: outputTokens,
    cerebrasUsd,
    frontierUsd,
    savedUsd: 0,
    cerebrasMs,
    frontierMs,
    savedMs: effortSavedMs,
    subscriptionTokensSaved,
  };
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

/**
 * Deterministically classifies a prompt + workspace context in <1ms.
 */
export function classifyTaskForSmartRouting(input: {
  readonly prompt: string;
  readonly touchedPaths?: readonly string[];
  readonly hasIslxSpec?: boolean;
  readonly historyTurns?: number;
}): SmartTaskClassification {
  const t0 = performance.now();
  const raw = input.prompt ?? '';
  const modePrefix = raw.match(/^\[Execution Mode:[^\]\r\n]+\]\s*/)?.[0] ?? '';

  let explicitOverride: SmartTargetLane | null = null;
  let cleanedPrompt = raw;
  if (EXPLICIT_FAST_PREFIX.test(raw)) {
    explicitOverride = 'cerebras';
    cleanedPrompt = modePrefix + raw.replace(EXPLICIT_FAST_PREFIX, '');
  } else if (EXPLICIT_FRONTIER_PREFIX.test(raw)) {
    explicitOverride = 'frontier';
    cleanedPrompt = modePrefix + raw.replace(EXPLICIT_FRONTIER_PREFIX, '');
  } else if (EXPLICIT_FAST_PHRASE.test(raw)) {
    explicitOverride = 'cerebras';
  } else if (EXPLICIT_FRONTIER_PHRASE.test(raw)) {
    explicitOverride = 'frontier';
  }
  if (!cleanedPrompt.trim()) cleanedPrompt = raw;

  const extractedPaths = extractReferencedPaths(cleanedPrompt);
  const allPaths = [...new Set([...(input.touchedPaths ?? []), ...extractedPaths])];
  const combined = `${cleanedPrompt} ${allPaths.join(' ')}`;
  const hasIslxContractSignal = Boolean(input.hasIslxSpec) || ISLX_SIGNAL_RE.test(combined);

  const signals: SmartRoutingSignal[] = [];
  let score = 10; // Baseline: single-file ordinary code edit (L2)

  // Dimension 1: Critical security, auth, financial, or authority boundaries
  if (CRITICAL_SECURITY_OR_MONEY_RE.test(combined)) {
    score += 50;
    signals.push({ id: 'critical-domain', weight: 50, detail: 'Touches auth, secrets, billing, crypto, or authority rules' });
  }
  if (allPaths.some((p) => CRITICAL_PATH_RE.test(p))) {
    score += 45;
    signals.push({ id: 'protected-path', weight: 45, detail: 'References protected authority, migration, or frozen path' });
  }

  // Dimension 2: Formal SMT prover, compiler internals, concurrency, distributed state
  if (DEEP_SYSTEMS_RE.test(combined)) {
    score += 35;
    signals.push({ id: 'deep-systems', weight: 35, detail: 'Involves SMT prover, compiler lowering, or concurrency invariants' });
  }

  // Dimension 3: Adversarial / wire-format parser edge cases (A1 H07 lesson)
  if (ADVERSARIAL_PARSER_RE.test(combined)) {
    if (hasIslxContractSignal) {
      score += 5;
      signals.push({ id: 'contracted-parser', weight: 5, detail: 'Parser/boundary task guarded by SkimpCode contract' });
    } else {
      score += 26;
      signals.push({ id: 'uncontracted-parser', weight: 26, detail: 'Uncontracted wire/parser/injection surface benefits from Frontier' });
    }
  } else if (hasIslxContractSignal && score < 50) {
    score -= 8;
    signals.push({ id: 'islx-contract-shield', weight: -8, detail: 'SkimpCode contract enables verified fast-tier execution' });
  }

  // Dimension 4: Scope breadth and context size
  if (allPaths.length >= 4) {
    score += 24;
    signals.push({ id: 'multi-file-scope', weight: 24, detail: `${allPaths.length} files referenced across workspace` });
  } else if (allPaths.length >= 2) {
    score += 8;
    signals.push({ id: 'coupled-files', weight: 8, detail: `${allPaths.length} files referenced` });
  }
  if (CROSS_CUTTING_SCOPE_RE.test(cleanedPrompt)) {
    score += 22;
    signals.push({ id: 'cross-cutting-refactor', weight: 22, detail: 'Repo-wide refactor or root-cause investigation' });
  }
  if (cleanedPrompt.length > 3500 || (input.historyTurns ?? 0) >= 8) {
    score += 14;
    signals.push({ id: 'heavy-context', weight: 14, detail: 'Large context or deep multi-turn thread' });
  }

  // Dimension 5: Fast-tier sweet spot (UI, CSS, docs, copy, read-only Q&A, isolated tweaks)
  // Tasks already elevated to L3/L4 by security, parser, deep-systems, or multi-file signals must never be demoted here.
  const hasSecurityBoundary = SECURITY_BOUNDARY_RE.test(cleanedPrompt);
  const elevatedBeforeFast = score >= 25;
  const onlyFastFiles = allPaths.length > 0 && allPaths.every((p) => PURE_FAST_EXT_RE.test(p));
  if (onlyFastFiles && !elevatedBeforeFast && !hasSecurityBoundary) {
    score -= 22;
    signals.push({ id: 'static-or-style-files', weight: -22, detail: 'Restricted to styling, docs, or config files' });
  }
  if (FAST_UI_DOCS_QA_RE.test(cleanedPrompt) && !elevatedBeforeFast && !hasSecurityBoundary) {
    score -= 18;
    signals.push({ id: 'fast-ui-docs-qa', weight: -18, detail: 'UI polish, documentation, or quick explanation' });
  }
  if (cleanedPrompt.length <= 280 && allPaths.length <= 1 && !elevatedBeforeFast && score < 25) {
    score -= 8;
    signals.push({ id: 'compact-focused-ask', weight: -8, detail: 'Focused single-concern prompt' });
  }

  const complexity: ComplexityLevel =
    score >= 55 ? 'L4' : score >= 25 ? 'L3' : score > 0 ? 'L2' : 'L1';

  const riskTier: 'fast' | 'verified' | 'critical' =
    complexity === 'L4' ? 'critical' : complexity === 'L1' ? 'fast' : 'verified';

  const idealLane: SmartTargetLane =
    explicitOverride ?? (score >= 25 ? 'frontier' : 'cerebras');

  const recommendedEffort: ReasoningEffortLevel =
    complexity === 'L1' ? 'low' : complexity === 'L4' ? 'high' : 'medium';

  const topReason = signals[0]?.detail ?? (idealLane === 'cerebras' ? 'Bounded single-module task' : 'Multi-step reasoning task');
  const summary = explicitOverride
    ? `Explicit ${explicitOverride === 'cerebras' ? 'Cerebras fast-tier' : 'Frontier'} override (${complexity})`
    : `${complexity} (${riskTier}): ${topReason}`;

  return {
    cleanedPrompt,
    explicitOverride,
    complexity,
    riskTier,
    score,
    idealLane,
    recommendedEffort,
    escalateOnVerificationFailure: false,
    referencedPaths: allPaths,
    hasIslxContractSignal,
    signals,
    summary,
    elapsedMs: Math.round((performance.now() - t0) * 1000) / 1000,
  };
}

function isFrontierSubscription(key: WorkspaceAgentKey): key is FrontierSubscriptionKey {
  return key === 'codex' || key === 'claude' || key === 'google' || key === 'grok';
}

/**
 * Picks the best connected Frontier subscription (`codex`, `claude`, `google`, `grok`),
 * preferring mediated governance (`claude` / `google` / `grok`) on L4 critical tasks when available,
 * and respecting any owner preference.
 */
export function selectBestFrontierProvider(
  providers: ConnectedWorkspaceProviders,
  preferred: SmartRouterConfig['preferredFrontier'],
  complexity: ComplexityLevel,
  fallbackRoom?: WorkspaceAgentKey,
): FrontierSubscriptionKey | null {
  const ready: Record<FrontierSubscriptionKey, boolean> = {
    codex: providers.codex,
    claude: providers.claude,
    google: providers.google,
    grok: Boolean(providers.grok),
  };
  if (preferred !== 'auto' && ready[preferred]) return preferred;
  if (fallbackRoom && isFrontierSubscription(fallbackRoom) && ready[fallbackRoom]) {
    if (complexity !== 'L4' || fallbackRoom === 'claude' || fallbackRoom === 'google' || fallbackRoom === 'grok') {
      return fallbackRoom;
    }
  }
  const order: readonly FrontierSubscriptionKey[] =
    complexity === 'L4' ? ['claude', 'codex', 'google', 'grok'] : ['codex', 'claude', 'google', 'grok'];
  return order.find((k) => ready[k]) ?? null;
}

/**
 * Resolves the concrete execution target (`cerebras`, `openrouter`, or one of the 4 main
 * subscriptions `codex` / `claude` / `google` / `grok`), model, reasoning effort, fallback, and savings.
 */
export function decideSmartModelRoute(opts: {
  readonly prompt: string;
  readonly currentRoom: WorkspaceAgentKey;
  readonly userSelection?: { readonly model?: string; readonly reasoningEffort?: string };
  readonly config: SmartRouterConfig;
  readonly providers: ConnectedWorkspaceProviders;
  readonly touchedPaths?: readonly string[];
  readonly hasIslxSpec?: boolean;
  readonly historyTurns?: number;
  readonly verifiedCapabilityMatch?: VerifiedCapabilityMatch;
  readonly nowMs?: number;
}): SmartRouteDecision {
  const nowMs = opts.nowMs ?? Date.now();
  const verifiedCapabilityMatch = opts.verifiedCapabilityMatch ?? 'none';
  const classification = classifyTaskForSmartRouting({
    prompt: opts.prompt,
    touchedPaths: opts.touchedPaths,
    hasIslxSpec: opts.hasIslxSpec,
    historyTurns: opts.historyTurns,
  });

  const frontierFallback = selectBestFrontierProvider(
    opts.providers,
    opts.config.preferredFrontier,
    classification.complexity,
    opts.currentRoom,
  );

  // A selected model pins its provider. Do not interpret a prompt override,
  // missing key or spending lock as permission to send the task elsewhere.
  const selectedModel = opts.userSelection?.model?.trim();
  const explicitModel = selectedModel && selectedModel !== 'auto' ? selectedModel : undefined;
  const pinned = opts.config.mode === 'pinned' || Boolean(explicitModel);
  const blocked = (reason: string): SmartRouteDecision => ({
    selectedProvider: null, selectedLane: null, fallbackFrontierProvider: null,
    reasoningEffort: classification.recommendedEffort, escalateOnFailure: false,
    bypassedCerebrasReason: opts.currentRoom === 'cerebras' ? reason : null,
    classification, badgeLabel: 'Blocked', explanation: reason,
    savings: {
      estimatedInputTokens: 0, estimatedOutputTokens: 0, cerebrasUsd: 0, frontierUsd: 0,
      savedUsd: 0, cerebrasMs: 0, frontierMs: 0, savedMs: 0, subscriptionTokensSaved: 0,
    },
  });
  const inCooldown = typeof opts.providers.cerebrasCooldownUntilMs === 'number' && opts.providers.cerebrasCooldownUntilMs > nowMs;
  const subscriptionsOnly = opts.config.zeroApiSpend || opts.config.mode === 'subscriptions-only';
  if (opts.currentRoom === 'openrouter' && (pinned || !classification.explicitOverride)) {
    const orModel = explicitModel || opts.config.openrouterDefaultModel?.trim() || 'z-ai/glm-5.3:free';
    const isFree = /:free$/i.test(orModel);
    const effort = (opts.userSelection?.reasoningEffort as ReasoningEffortLevel | undefined) ?? classification.recommendedEffort;
    const lockedOut = subscriptionsOnly && !isFree;
    if (opts.providers.openrouter && !lockedOut) {
      const savings = estimateRouteSavings({
        complexity: classification.complexity,
        selectedLane: 'openrouter',
        reasoningEffort: effort,
        zeroApiSpend: isFree,
      });
      return {
        selectedProvider: 'openrouter',
        selectedLane: 'openrouter',
        fallbackFrontierProvider: null,
        model: orModel,
        reasoningEffort: effort,
        escalateOnFailure: false,
        bypassedCerebrasReason: null,
        classification,
        savings,
        badgeLabel: `OpenRouter · ${orModel} (${classification.complexity})`,
        explanation: `Running universal OpenRouter model ${orModel} (${isFree ? '$0 free endpoint' : 'metered OpenRouter'}) with ${effort} thinking.`,
      };
    }
    return blocked(lockedOut ? 'API spending is disabled for this OpenRouter model.' : 'OpenRouter is unavailable.');
  }

  if (
    (opts.currentRoom === 'cerebras' && (pinned || classification.explicitOverride !== 'frontier')) ||
    (!pinned && classification.explicitOverride === 'cerebras')
  ) {
    if (subscriptionsOnly) return blocked('API spending is disabled for Cerebras.');
    if (!opts.providers.cerebras || inCooldown) return blocked('Cerebras is unavailable.');
  }

  if (pinned) {
    if (!opts.providers[opts.currentRoom]) return blocked('The selected provider is unavailable.');
    const selectedLane: SmartTargetLane =
      opts.currentRoom === 'cerebras' ? 'cerebras' : opts.currentRoom === 'openrouter' ? 'openrouter' : 'frontier';
    const effort = (opts.userSelection?.reasoningEffort as ReasoningEffortLevel | undefined) ?? classification.recommendedEffort;
    const savings = estimateRouteSavings({
      complexity: classification.complexity,
      selectedLane,
      reasoningEffort: effort,
      zeroApiSpend: opts.config.zeroApiSpend,
      cerebrasModel: opts.config.cerebrasModel,
    });
    return {
      selectedProvider: opts.currentRoom,
      selectedLane,
      fallbackFrontierProvider: null,
      ...(explicitModel ? { model: explicitModel } : selectedLane === 'cerebras' ? { model: opts.config.cerebrasModel } : {}),
      reasoningEffort: effort,
      escalateOnFailure: false,
      bypassedCerebrasReason: null,
      ...(verifiedCapabilityMatch !== 'none' && { verifiedCapabilityMatch }),
      classification,
      savings,
      badgeLabel: `Pinned · ${opts.currentRoom}`,
      explanation: `Pinned to ${opts.currentRoom} with ${effort} thinking.`,
    };
  }

  // 2. Determine desired lane under active policy (`smart-auto`, `fast-first`, `subscriptions-only`)
  const verifiedCapabilityRouteActive =
    verifiedCapabilityMatch !== 'none' &&
    classification.explicitOverride !== 'cerebras' &&
    classification.explicitOverride !== 'frontier';
  const wantsCerebras =
    classification.explicitOverride === 'cerebras' ||
    (!verifiedCapabilityRouteActive &&
      classification.explicitOverride !== 'frontier' &&
      opts.config.mode !== 'subscriptions-only' &&
      (opts.config.mode === 'fast-first'
        ? classification.complexity !== 'L4'
        : classification.idealLane === 'cerebras'));

  let bypassedCerebrasReason: string | null = null;
  let useCerebras = false;

  if (wantsCerebras) {
    if (opts.config.zeroApiSpend || opts.config.mode === 'subscriptions-only') {
      bypassedCerebrasReason = '$0 API Lock is active (routing to local subscription CLI with fast effort)';
    } else if (!opts.providers.cerebras) {
      bypassedCerebrasReason = 'Cerebras key not connected yet (using connected Frontier subscription)';
    } else if (inCooldown) {
      bypassedCerebrasReason = 'Cerebras is in quota/credit cooldown (using connected Frontier subscription)';
    } else {
      useCerebras = true;
    }
  }

  if (useCerebras) {
    const cerebrasEffort: ReasoningEffortLevel = classification.complexity === 'L1' ? 'low' : 'medium';
    const savings = estimateRouteSavings({
      complexity: classification.complexity,
      selectedLane: 'cerebras',
      reasoningEffort: cerebrasEffort,
      zeroApiSpend: false,
      cerebrasModel: opts.config.cerebrasModel,
    });
    return {
      selectedProvider: 'cerebras',
      selectedLane: 'cerebras',
      fallbackFrontierProvider: null,
      model: opts.config.cerebrasModel,
      reasoningEffort: cerebrasEffort,
      escalateOnFailure: false,
      bypassedCerebrasReason: null,
      classification,
      savings,
      badgeLabel: `Fast · Cerebras ${opts.config.cerebrasModel} (${classification.complexity})`,
      explanation: `Routed to Cerebras ${opts.config.cerebrasModel} (${classification.summary}).`,
    };
  }

  // 3. Frontier subscription route (`codex`, `claude`, `google`, `grok`)
  if (!frontierFallback) return blocked('No available subscription provider.');
  const chosenFrontier = frontierFallback;
  // Save subscription time & tokens on L1/L2 tasks by lowering reasoning effort when falling back to Frontier!
  const frontierEffort: ReasoningEffortLevel =
    classification.complexity === 'L1'
      ? 'low'
      : classification.complexity === 'L2'
        ? 'low'
        : classification.complexity === 'L3'
          ? 'medium'
          : 'high';

  const preserveUserModel =
    chosenFrontier === opts.currentRoom && opts.userSelection?.model ? opts.userSelection.model : undefined;
  const effectiveEffort =
    chosenFrontier === opts.currentRoom && opts.userSelection?.reasoningEffort
      ? (opts.userSelection.reasoningEffort as ReasoningEffortLevel)
      : frontierEffort;

  if (verifiedCapabilityRouteActive) {
    const verifiedCapabilityModel = opts.config.verifiedCapabilityModels?.[chosenFrontier];
    // The user's explicit pick wins; the verified-route model and low effort are only defaults.
    const selectedModel = preserveUserModel || verifiedCapabilityModel;
    const verifiedEffort: ReasoningEffortLevel =
      chosenFrontier === opts.currentRoom && opts.userSelection?.reasoningEffort
        ? (opts.userSelection.reasoningEffort as ReasoningEffortLevel)
        : 'low';
    const savings = {
      ...estimateRouteSavings({
        complexity: classification.complexity,
        selectedLane: 'frontier',
        reasoningEffort: verifiedEffort,
        zeroApiSpend: opts.config.zeroApiSpend || opts.config.mode === 'subscriptions-only',
        cerebrasModel: opts.config.cerebrasModel,
      }),
      // No savings are booked without metered before/after evidence.
      savedUsd: 0,
      savedMs: 0,
      subscriptionTokensSaved: 0,
    };
    const matchLabel =
      verifiedCapabilityMatch === 'direct'
        ? 'verified direct match'
        : verifiedCapabilityMatch === 'composition'
          ? 'verified composition'
          : 'verified capability + unresolved reasoning';
    return {
      selectedProvider: chosenFrontier,
      selectedLane: 'frontier',
      fallbackFrontierProvider: null,
      ...(selectedModel ? { model: selectedModel } : {}),
      reasoningEffort: verifiedEffort,
      escalateOnFailure: false,
      bypassedCerebrasReason: null,
      verifiedCapabilityMatch,
      classification,
      savings,
      badgeLabel: `Verified · ${chosenFrontier} (${matchLabel})`,
      explanation:
        `Routed to ${chosenFrontier} with ${verifiedEffort} thinking because ${matchLabel}; ` +
        `reuse only fresh verified artifacts and keep unresolved reasoning separate.${selectedModel ? ` Model: ${selectedModel}.` : ''}`,
    };
  }

  const savings = estimateRouteSavings({
    complexity: classification.complexity,
    selectedLane: 'frontier',
    reasoningEffort: effectiveEffort,
    zeroApiSpend: opts.config.zeroApiSpend || opts.config.mode === 'subscriptions-only',
    cerebrasModel: opts.config.cerebrasModel,
  });

  const badgeLabel = bypassedCerebrasReason
    ? `Subscription · ${chosenFrontier} (${classification.complexity} · ${effectiveEffort})`
    : `Frontier · ${chosenFrontier} (${classification.complexity})`;

  const explanation = bypassedCerebrasReason
    ? `${bypassedCerebrasReason}. Running on ${chosenFrontier} with ${effectiveEffort} thinking to save time and quota.`
    : `Routed directly to Frontier (${chosenFrontier}) for ${classification.summary}.`;

  return {
    selectedProvider: chosenFrontier,
    selectedLane: 'frontier',
    fallbackFrontierProvider: null,
    ...(preserveUserModel ? { model: preserveUserModel } : {}),
    reasoningEffort: effectiveEffort,
    escalateOnFailure: false,
    bypassedCerebrasReason,
    classification,
    savings,
    badgeLabel,
    explanation,
  };
}
