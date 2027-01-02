/* Home's top card, Insights strip, and model board: what each signed-in account has done, owned intelligence, and open-weight models.
 * Measured numbers only: everything here comes from verified turns, admitted capabilities, configured keys or OpenRouter's catalog. */
import { TAKEOVER_STEP } from '../../../../shared/plan-takeover';
import {
  ASSURANCE_CLASSES,
  isSourceCheckedAnswer,
  isVerifiedReuseTurn,
  WORKSPACE_MODEL_OPTIONS,
  type ConversationThread,
  type ConversationTurn,
  type PlanUsage,
  type TurnSavings,
  type WorkspaceCapability,
} from '../../workspaceClient';
import type { AgentAccount, OpenRouterModel, ProviderKeys } from '../desktop';

/** Runs that never reach a model account (SkimpCode's own deterministic answers). */
const LOCAL_PROVIDERS = new Set(['local-intelligent', 'local-deterministic']);
const TAKEOVER_PREFIX = `${TAKEOVER_STEP}(`;
const ACCOUNT_SWITCH_PREFIX = 'Account(Switched to ';

export function isRejectedTurn(turn: Partial<ConversationTurn>): boolean {
  if (turn.receiptVerified === false || Boolean(turn.error)) return true;
  if (turn.lifecycleState !== undefined && turn.lifecycleState !== 'COMPLETED') return true;
  return false;
}

/** Returns savings only when the turn completed without error and matches its verification requirements. */
export function verifiedTurnSavings(turn: Partial<ConversationTurn>): TurnSavings | null {
  if (isRejectedTurn(turn)) return null;
  const s = turn.savings;
  if (!s || typeof s !== 'object' || !Number.isSafeInteger(s.tokens) || s.tokens <= 0) return null;
  const hasEvidenceFields = turn.lifecycleState !== undefined || turn.receiptVerified !== undefined;
  if (hasEvidenceFields && (turn.lifecycleState !== 'COMPLETED' || turn.receiptVerified !== true)) return null;
  if (s.reason === 'islx-answered') {
    if (hasEvidenceFields && !isVerifiedReuseTurn(turn as ConversationTurn)) return null;
    if (!hasEvidenceFields && turn.capital !== undefined && turn.capital !== null && (turn.capital.meteredTokens ?? 0) !== 0) {
      return null;
    }
    return s;
  }
  if (s.reason === 'fresh-thread') {
    if (turn.localOnly || (hasEvidenceFields && isVerifiedReuseTurn(turn as ConversationTurn))) return null;
    if (turn.capital !== undefined && turn.capital !== null && (turn.capital.meteredTokens ?? 0) <= 0) return null;
    return s;
  }
  return null;
}

function isLocalExecutionTurn(turn: ConversationTurn, providerId: string): boolean {
  return (
    LOCAL_PROVIDERS.has(providerId) ||
    turn.localOnly === true ||
    isVerifiedReuseTurn(turn) ||
    Boolean(turn.inspection) ||
    verifiedTurnSavings(turn)?.reason === 'islx-answered'
  );
}

const isOwnedWorkspaceCapability = (c: WorkspaceCapability): boolean =>
  c.packId === 'workspace-crystallized' || c.capabilityId.startsWith('workspace.');

/** API keys that pay for model calls, by the providerId turns use when one exists. */
export const KEY_ACCOUNTS: readonly { readonly key: keyof ProviderKeys; readonly id: string; readonly label: string }[] = [
  { key: 'openrouter', id: 'openrouter', label: 'OpenRouter' },
  { key: 'cerebras', id: 'cerebras', label: 'Cerebras' },
  { key: 'xai', id: 'grok', label: 'xAI (Grok)' },
  { key: 'anthropic', id: 'anthropic', label: 'Anthropic API' },
  { key: 'openai', id: 'openai', label: 'OpenAI API' },
  { key: 'google', id: 'google', label: 'Google AI' },
  { key: 'groq', id: 'groq', label: 'Groq' },
];

export interface AccountUsage {
  readonly id: string;
  readonly label: string;
  /** 'subscription' runs on the user's plan through a CLI; 'key' bills an API key. */
  readonly kind: 'subscription' | 'key';
  readonly keyConfigured: boolean;
  readonly turns: number;
  readonly tokens: number;
  readonly saved: number;
  readonly lastUsed: string | null;
  readonly topModel: string | null;
  readonly plan: PlanUsage | null;
  /** From the CLI's own auth status, when it reports one (null: not asked / not a CLI). */
  readonly signedIn: boolean | null;
  readonly email: string | null;
  readonly authPlan: string | null;
}

export interface UsageInsights {
  readonly tokensUsed: number;
  readonly tokensSaved: number;
  /** Verified tokens saved by answering locally at 0 model tokens (`islx-answered`). */
  readonly localReuseTokensSaved: number;
  /** Verified tokens saved by bounded fresh-thread handoffs (`fresh-thread`). */
  readonly freshThreadTokensSaved: number;
  /** saved / (used + saved): the share of the would-be bill SkimpCode kept. */
  readonly savedShare: number | null;
  /** (used + saved) / used over the last 7 days. */
  readonly weekMultiplier: number | null;
  readonly cacheShare: number | null;
  readonly topModel: { readonly id: string; readonly share: number } | null;
  readonly turnsThisWeek: number;
  readonly turnsLastWeek: number;
  readonly avgTokensPerTurn: number | null;
  readonly answeredLocally: number;
  /** Formally proven ISL/ISLX workspace functions currently active in this project. */
  readonly provenFunctionsOwned: number;
  /** All active workspace-owned verified capabilities (proven functions and combinations). */
  readonly verifiedCapabilitiesOwned: number;
  /** Completed zero-token capability reuse runs verified by signed receipt. */
  readonly verifiedReuseRuns: number;
  /** Completed formally proven Wasm answers also checked against the reviewed source AST at run time. */
  readonly sourceCheckedAnswers: number;
  /** Distinct signed execution receipts among source-checked local answers. */
  readonly distinctSourceCheckedReceipts: number;
  /** Distinct non-local provider threads across which owned capabilities answered at 0 model tokens. */
  readonly providersProtectedAcross: number;
  /** Completed turns rescued automatically by rotating to another signed-in login on the same provider. */
  readonly accountRotations: number;
  /** Completed turns rescued automatically by handing over to another allowed provider plan. */
  readonly providerTakeovers: number;
  /** Completed turns rescued seamlessly by login rotation and/or provider plan takeover. */
  readonly seamlessRescues: number;
}

const labelOf = (providerId: string): string =>
  WORKSPACE_MODEL_OPTIONS.find((m) => m.providerId === providerId)?.label ?? KEY_ACCOUNTS.find((k) => k.id === providerId)?.label ?? providerId;

const isSubscription = (providerId: string): boolean =>
  WORKSPACE_MODEL_OPTIONS.find((m) => m.providerId === providerId)?.billingMode === 'subscription-cli';

const top = (counts: ReadonlyMap<string, number>): string | null => {
  let best: string | null = null;
  for (const [k, v] of counts) if (best === null || v > counts.get(best)!) best = k;
  return best;
};

/** Every account that has run a turn, is signed in to its CLI, or has a key stored; busiest first. */
export function accountsFrom(threads: readonly ConversationThread[], keys: ProviderKeys | null, agents: readonly AgentAccount[] = []): AccountUsage[] {
  const acc = new Map<string, { turns: number; tokens: number; saved: number; lastUsed: string | null; models: Map<string, number>; plan: PlanUsage | null }>();
  for (const c of threads) for (const t of c.turns) {
    const id = t.providerId ?? c.providerId;
    if (!id || isLocalExecutionTurn(t, id)) continue;
    const a = acc.get(id) ?? { turns: 0, tokens: 0, saved: 0, lastUsed: null, models: new Map(), plan: null };
    a.turns += 1;
    a.tokens += t.capital?.meteredTokens ?? 0;
    a.saved += verifiedTurnSavings(t)?.tokens ?? 0;
    if (!a.lastUsed || t.createdAt > a.lastUsed) a.lastUsed = t.createdAt;
    const model = t.capital?.executedModelId || c.modelId;
    if (model && !isRejectedTurn(t)) a.models.set(model, (a.models.get(model) ?? 0) + 1);
    if (t.planUsage && t.planUsage.providerId === id && (!a.plan || t.planUsage.observedAt > a.plan.observedAt)) a.plan = t.planUsage;
    acc.set(id, a);
  }
  const rows: AccountUsage[] = [...acc].map(([id, a]) => ({
    id,
    label: labelOf(id),
    kind: isSubscription(id) ? 'subscription' : 'key',
    keyConfigured: Boolean(KEY_ACCOUNTS.find((k) => k.id === id && (keys?.[k.key] as { configured?: boolean } | undefined)?.configured)),
    turns: a.turns,
    tokens: a.tokens,
    saved: a.saved,
    lastUsed: a.lastUsed,
    topModel: top(a.models),
    plan: a.plan,
    signedIn: null,
    email: null,
    authPlan: null,
  }));
  const blank = { turns: 0, tokens: 0, saved: 0, lastUsed: null, topModel: null, plan: null, signedIn: null, email: null, authPlan: null };
  for (const k of KEY_ACCOUNTS) {
    if (!(keys?.[k.key] as { configured?: boolean } | undefined)?.configured || acc.has(k.id)) continue;
    rows.push({ ...blank, id: k.id, label: k.label, kind: 'key', keyConfigured: true });
  }
  for (const g of agents) {
    const i = rows.findIndex((r) => r.id === g.id);
    const auth = { signedIn: g.signedIn, email: g.email, authPlan: g.plan ?? g.method };
    if (i >= 0) rows[i] = { ...rows[i]!, ...auth };
    else if (g.signedIn) rows.push({ ...blank, ...auth, id: g.id, label: g.label, kind: g.method === 'API key' ? 'key' : 'subscription', keyConfigured: false });
  }
  return rows.sort((a, b) => b.turns - a.turns || a.label.localeCompare(b.label));
}

export function insightsFrom(
  threads: readonly ConversationThread[],
  now = Date.now(),
  capabilities: readonly WorkspaceCapability[] = [],
): UsageInsights {
  const WEEK = 7 * 864e5;
  let used = 0, saved = 0, localSaved = 0, freshSaved = 0, cached = 0;
  let weekUsed = 0, weekSaved = 0, thisWeek = 0, lastWeek = 0, metered = 0, local = 0;
  let verifiedReuseRuns = 0, sourceCheckedAnswers = 0;
  let accountRotations = 0, providerTakeovers = 0, seamlessRescues = 0;
  const sourceCheckedReceipts = new Set<string>();
  const protectedProviders = new Set<string>();
  const models = new Map<string, number>();

  for (const c of threads) for (const t of c.turns) {
    const id = t.providerId ?? c.providerId;
    const rejected = isRejectedTurn(t);
    const age = now - Date.parse(t.createdAt);
    if (age < WEEK) thisWeek += 1;
    else if (age < 2 * WEEK) lastWeek += 1;
    const tokens = t.capital?.meteredTokens ?? 0;
    const verifiedSaving = verifiedTurnSavings(t);
    const s = verifiedSaving?.tokens ?? 0;
    used += tokens;
    saved += s;
    if (verifiedSaving?.reason === 'islx-answered') localSaved += s;
    else if (verifiedSaving?.reason === 'fresh-thread') freshSaved += s;
    cached += t.capital?.cachedTokens ?? 0;
    if (age < WEEK) { weekUsed += tokens; weekSaved += s; }

    if (isVerifiedReuseTurn(t)) {
      verifiedReuseRuns += 1;
      if (id && !LOCAL_PROVIDERS.has(id)) protectedProviders.add(id);
    }
    if (isSourceCheckedAnswer(t)) {
      sourceCheckedAnswers += 1;
      if (t.receiptId) sourceCheckedReceipts.add(t.receiptId);
    }
    if (!rejected && t.completedAt !== null) {
      const steps = t.steps ?? [];
      const switchedAccount = steps.some((step) => step.label.startsWith(ACCOUNT_SWITCH_PREFIX));
      const changedPlan = steps.some((step) => step.label.startsWith(TAKEOVER_PREFIX));
      if (switchedAccount) accountRotations += 1;
      if (changedPlan) providerTakeovers += 1;
      if (switchedAccount || changedPlan) seamlessRescues += 1;
    }

    if (isLocalExecutionTurn(t, id)) {
      if (!rejected) local += 1;
      continue;
    }
    if (tokens > 0) metered += 1;
    const model = t.capital?.executedModelId || c.modelId;
    if (model && !rejected) models.set(model, (models.get(model) ?? 0) + 1);
  }

  const ownedCaps = new Map<string, WorkspaceCapability>();
  for (const cap of capabilities) {
    if (isOwnedWorkspaceCapability(cap) && cap.assuranceClass !== ASSURANCE_CLASSES.UNVERIFIED) {
      ownedCaps.set(cap.capabilityId, cap);
    }
  }
  let provenFunctionsOwned = 0;
  for (const cap of ownedCaps.values()) {
    if (cap.assuranceClass === ASSURANCE_CLASSES.FORMALLY_PROVEN) provenFunctionsOwned += 1;
  }

  const best = top(models);
  const modelTurns = [...models.values()].reduce((x, y) => x + y, 0);
  return {
    tokensUsed: used,
    tokensSaved: saved,
    localReuseTokensSaved: localSaved,
    freshThreadTokensSaved: freshSaved,
    savedShare: used + saved > 0 && saved > 0 ? saved / (used + saved) : null,
    weekMultiplier: weekUsed > 0 && weekSaved > 0 ? (weekUsed + weekSaved) / weekUsed : null,
    cacheShare: used > 0 && cached > 0 ? cached / used : null,
    topModel: best && modelTurns > 0 ? { id: best, share: models.get(best)! / modelTurns } : null,
    turnsThisWeek: thisWeek,
    turnsLastWeek: lastWeek,
    avgTokensPerTurn: metered > 0 ? Math.round(used / metered) : null,
    answeredLocally: local,
    provenFunctionsOwned,
    verifiedCapabilitiesOwned: ownedCaps.size,
    verifiedReuseRuns,
    sourceCheckedAnswers,
    distinctSourceCheckedReceipts: sourceCheckedReceipts.size,
    providersProtectedAcross: protectedProviders.size,
    accountRotations,
    providerTakeovers,
    seamlessRescues,
  };
}

export type ModelSort = 'new' | 'smart';

/** One entry per model: the plain one where it is sold, not its :free / :tee / :batch variants. */
export function uniqueModels(models: readonly OpenRouterModel[]): OpenRouterModel[] {
  const byBase = new Map<string, OpenRouterModel>();
  for (const m of models) {
    const base = m.id.split(':')[0]!, seen = byBase.get(base);
    if (!seen || (seen.id.includes(':') && !m.id.includes(':'))) byBase.set(base, m);
  }
  return [...byBase.values()];
}

/**
 * Models from the catalog, one per model, sorted for Home's model widgets.
 * `frontier` is the closed models that carry an intelligence score, which keeps out image and embedding models.
 */
export function rankModels(models: readonly OpenRouterModel[], sort: ModelSort, weights: 'open' | 'frontier' = 'open'): OpenRouterModel[] {
  const list = uniqueModels(models.filter((m) => (weights === 'open' ? m.openWeight : !m.openWeight && m.bench?.intelligence != null)));
  const key = (m: OpenRouterModel): number => (sort === 'new' ? (m.created ?? 0) : (m.bench?.intelligence ?? -1));
  return list.filter((m) => sort === 'new' || key(m) >= 0).sort((a, b) => key(b) - key(a) || (b.created ?? 0) - (a.created ?? 0));
}
