/**
 * Intelligent 5-Path Execution Router (`@islx/workspace-host/src/router.mjs`).
 *
 * Consolidates deterministic routing strictly around `@islx/capability-resolver`
 * (zero competing capability registries) across the five canonical execution paths:
 *
 *   - Path A (`VERIFIED_DIRECT`): Single verified capability at 0 live model tokens
 *   - Path B (`VERIFIED_COMPOSITION`): Topological capability DAG (`RESOLVE_PIPELINE`)
 *   - Path C (`HYBRID_EXECUTION`): Verified capability sub-step + model synthesis for unresolved reasoning
 *   - Path D (`PERSISTENT_CODING`): Warm interactive coding session (or isolated background worker)
 *   - Path E (`CLARIFICATION_OR_ABSTENTION`): Ambiguous intent, missing required inputs, or policy veto
 */

import { performance } from 'node:perf_hooks';
import { EXECUTION_PATHS } from './contracts.mjs';

export const MODEL_TIERS = Object.freeze({
  zero_token_wasm: Object.freeze({
    id: 'zero_token_wasm',
    label: '0-Token Verified Capability',
    usdPer1MTokens: 0,
    typicalLatencyMs: 0.8,
  }),
  fast_islx: Object.freeze({
    id: 'fast_islx',
    label: 'Fast Model + SkimpCode',
    usdPer1MTokens: 0.6,
    typicalLatencyMs: 90,
  }),
  frontier: Object.freeze({
    id: 'frontier',
    label: 'Frontier Coding Agent',
    usdPer1MTokens: 9.0,
    typicalLatencyMs: 750,
  }),
});

const FRONTIER_SYNTHESIS_PATTERN =
  /\b(architect|architecture|refactor|multi[- ]file|migrate|migration|redesign|build\s+(?:a|an|new)|implement\s+(?:a|an|new)|debug\s+race|distributed|consensus|security\s+audit|authentication\s+flow)\b/i;

const FAST_HYBRID_PATTERN =
  /\b(format|parse|extract|summarize|classify|validate|lint|check|transform|convert|audit|compute|calculate|inspect|generate\s+test|explain|compare)\b/i;

const CODING_CONVERSATION_PATTERN =
  /\b(fix|bug|failing\s+test|edit|update|change|implement|refactor|add\s+a\s+feature|explain\s+how|how\s+does\s+this\s+repo|repository|codebase|file|function|class|component|landing\s+page|diff|revert|undo|restore|rollback|test\s+suite)\b|(?:^|\s)@[a-zA-Z0-9_./-]+/i;

const BROWSER_WITNESS_PATTERN =
  /\b(browser\s+interaction|verify\s+(?:that\s+)?(?:this\s+|the\s+)?browser|witnessed?\s+preview|visual\s+witness|check\s+preview\s+url|click\s+#[a-zA-Z0-9_-]+)\b/i;

const UNDO_INTENT_PATTERN =
  /^\s*(?:please\s+)?(?:undo|revert|roll\s*back|restore)\b[\s\S]*?(?:last|latest|previous|message|messages\s+ago|changes?\s+you\s+made|checkpoint|seq\s*#?\d+)?/i;

const CLARIFICATION_ABSTAIN_CODES = new Set([
  'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
  'AMBIGUOUS_CONTRASTIVE_MARGIN',
  'SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT',
  'MISSING_REQUIRED_TYPED_INPUT',
  'INPUT_UNIT_MISMATCH',
  'OUTPUT_UNIT_MISMATCH',
  'INPUT_ACCOUNTING_BASIS_MISMATCH',
  'INPUT_DIMENSION_MISMATCH',
  'OUTPUT_DIMENSION_MISMATCH',
  'INPUT_SORT_MISMATCH',
  'ARITY_MISMATCH',
  'PRECONDITION_OUT_OF_BOUNDS',
  'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
  'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
  'CAPABILITY_REVOKED',
  'ALL_VERSIONS_REVOKED',
  'OUT_OF_ALLOWED_DOMAIN',
  'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
]);

/**
 * Estimate inference cost from a generic tier rate. This is not a provider bill.
 */
export function calculateMeteredInferenceUsd(tier, tokensUsed) {
  const tokens = Number(tokensUsed || 0);
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  const spec = MODEL_TIERS[tier] || MODEL_TIERS.fast_islx;
  return Number(((tokens / 1_000_000) * spec.usdPer1MTokens).toFixed(6));
}

/**
 * Extracts structured `@file` references, inline `key=value` / `key: value` pairs,
 * inline JSON objects, URLs, and domains from a natural-language user message so users
 * NEVER need to open a raw JSON form to invoke a verified capability!
 */
export function extractStructuredIntentContext(rawPrompt = '') {
  const text = String(rawPrompt || '').trim();
  const fileRefs = [];
  for (const m of text.matchAll(/(?:^|\s)@([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]+|[a-zA-Z0-9_./-]+\/)/g)) {
    if (m[1] && !fileRefs.includes(m[1])) fileRefs.push(m[1]);
  }

  let extractedInputs = {};
  let cleanedIntent = text;
  const repeatedInputs=[];

  // 1. Extract trailing or fenced JSON object if user pasted structured data
  const jsonBlockMatch = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i) || text.match(/(\{[^{}]*"[a-zA-Z0-9_]+"[^{}]*\})\s*$/);
  if (jsonBlockMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonBlockMatch[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        extractedInputs = { ...extractedInputs, ...parsed };
        cleanedIntent = cleanedIntent.replace(jsonBlockMatch[0], ' ').trim();
      }
    } catch {
      // Ignore non-JSON braces in prose/code
    }
  }

  // 2. Extract inline `paramName=123`, `paramName="str"`, or `paramName: val` bindings
  const kvRegex =
    /\b([a-zA-Z][a-zA-Z0-9_]{0,40})\s*(?:=|:)\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:-?\d+(?:\.\d+)?|true|false|[a-zA-Z0-9._-]+)\b)/g;
  for (const match of cleanedIntent.matchAll(kvRegex)) {
    const key = match[1];
    const rawVal = match[2];
    if (key === 'http' || key === 'https' || key === 'file') continue;
    let val = rawVal;
    if (/^-?\d+(?:\.\d+)?$/.test(rawVal)) {
      val = Number(rawVal);
    } else if (rawVal === 'true' || rawVal === 'false') {
      val = rawVal === 'true';
    } else if ((rawVal.startsWith('"') && rawVal.endsWith('"')) || (rawVal.startsWith("'") && rawVal.endsWith("'"))) {
      val = rawVal.slice(1, -1);
    }
    if (extractedInputs[key] === undefined) {
      extractedInputs[key] = val;
    } else repeatedInputs.push(key);
    // Strip the literal value assignment so numeric/string literals do not become unexplained stems in strict resolver!
    cleanedIntent = cleanedIntent.replace(match[0], key);
  }

  // 3. Extract URL or bare domain when present
  const urlMatch = text.match(/\bhttps?:\/\/[^\s)'"`]+/i);
  const url = urlMatch ? urlMatch[0] : null;
  const domainMatch = text.match(/\b([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:dev|io|ai|com|net|org|app|local))\b/i);
  const domain = domainMatch ? domainMatch[1].toLowerCase() : null;
  if (domain && extractedInputs.domain === undefined) {
    extractedInputs.domain = domain;
  }

  // 4. Detect conversational undo/rollback intent ("Undo the changes you made 3 messages ago")
  let undoTurnsBack = null;
  if (UNDO_INTENT_PATTERN.test(text) && /\b(undo|revert|roll\s*back|restore)\b/i.test(text) && /\b(change|changes|edit|edits|message|messages|turn|turns|last|latest|previous|checkpoint)\b/i.test(text)) {
    const numWords = { one: 1, two: 2, three: 3, four: 4, five: 5 };
    const digitMatch = text.match(/\b(\d+)\s+(?:messages?|turns?|steps?)\s+ago\b/i);
    const wordMatch = text.match(/\b(one|two|three|four|five)\s+(?:messages?|turns?|steps?)\s+ago\b/i);
    if (digitMatch) undoTurnsBack = Math.max(1, Number(digitMatch[1]));
    else if (wordMatch) undoTurnsBack = numWords[wordMatch[1].toLowerCase()] || 1;
    else undoTurnsBack = 1;
  }

  // 5. Detect background / parallel / isolated request signals
  const wantsBackgroundIsolation =
    /\b(in\s+the\s+background|background\s+(?:agent|worker|task)|isolated\s+worktree|parallel\s+(?:agent|implementation|work)|compete|swarm)\b/i.test(
      text,
    );

  cleanedIntent = cleanedIntent.replace(/\s+/g, ' ').trim();

  return {
    rawPrompt: text,
    repeatedInputs,
    cleanedIntent: cleanedIntent || text,
    fileRefs,
    extractedInputs: Object.keys(extractedInputs).length > 0 ? extractedInputs : null,
    url,
    domain,
    undoTurnsBack,
    wantsBackgroundIsolation,
    wantsBrowserWitness: BROWSER_WITNESS_PATTERN.test(text) || Boolean(url && /\b(verify|witness|check|inspect)\b/i.test(text)),
  };
}

/**
 * Classifies a workspace task prompt when capability resolution abstains or invalidates.
 * Preserved for 100% backward compatibility with existing callers & tests.
 */
export function classifyTaskRoute({
  prompt = '',
  preferredModelTier = 'auto',
  resolutionDecision = 'ABSTAIN',
  resolutionCode = 'NO_CANDIDATE_MATCH',
} = {}) {
  if (resolutionDecision === 'RESOLVE_CAPABILITY' || resolutionDecision === 'RESOLVE_PIPELINE') {
    return {
      tier: 'zero_token_wasm',
      reason: 'Matched verified SkimpCode capability signature above confidence & contrastive margin.',
      worktreeRecommended: false,
    };
  }

  if (preferredModelTier === 'frontier' || preferredModelTier === 'fast_islx') {
    return {
      tier: preferredModelTier,
      reason: `Explicitly routed to ${MODEL_TIERS[preferredModelTier].label} by caller preference.`,
      worktreeRecommended: preferredModelTier === 'frontier',
    };
  }

  const text = String(prompt || '').trim();
  if (resolutionDecision === 'INVALIDATED_RESYNTHESIZE') {
    return {
      tier: 'fast_islx',
      reason: `Capability invalidated (${resolutionCode}); Fast Model + SkimpCode re-synthesis selected.`,
      worktreeRecommended: false,
    };
  }

  if (FRONTIER_SYNTHESIS_PATTERN.test(text) || text.length > 260) {
    return {
      tier: 'frontier',
      reason: 'Complex multi-file synthesis or architectural intent routed to Frontier model.',
      worktreeRecommended: true,
    };
  }

  if (FAST_HYBRID_PATTERN.test(text) || text.length > 0) {
    return {
      tier: 'fast_islx',
      reason: 'Structured or routine hybrid task routed to Fast Model + SkimpCode.',
      worktreeRecommended: false,
    };
  }

  return {
    tier: 'fast_islx',
    reason: 'Default Fast Model + SkimpCode route.',
    worktreeRecommended: false,
  };
}

/**
 * Deterministic 5-Path Intelligent Execution Router over `@islx/capability-resolver`.
 *
 * Critical invariant: A formally verified capability is NEVER executed merely because
 * it is semantically nearby. Ambiguous intents, close contrastive ties, missing required
 * inputs, or safety/policy traps route to `CLARIFICATION_OR_ABSTENTION` (Path E) rather
 * than false execution!
 */
export function routeUnifiedExecution({
  resolver,
  prompt = '',
  capabilityId = null,
  versionRange = '*',
  explicitInputs = null,
  expectedOutput = null,
  authority = null,
  domain = null,
  preferredModelTier = 'auto',
  executionModeOverride = null,
  bindingIssue = null,
  strictLocal = false,
  nowMs = Date.now(),
}) {
  const t0 = performance.now();
  const context = extractStructuredIntentContext(prompt);
  // The host parsed the complete saved-function syntax. A function id such as
  // workspace.dev must not add an inferred web domain or another argument.
  if (strictLocal) {
    context.extractedInputs = null;
    context.domain = null;
    context.repeatedInputs = [];
  }
  const mergedInputs =
    explicitInputs && context.extractedInputs
      ? { ...context.extractedInputs, ...explicitInputs }
      : explicitInputs || context.extractedInputs || null;

  const conflicting = Object.entries(context.extractedInputs ?? {}).some(([key,value]) =>
    explicitInputs && Object.hasOwn(explicitInputs,key) && JSON.stringify(explicitInputs[key]) !== JSON.stringify(value));
  if (bindingIssue || (capabilityId && (conflicting || context.repeatedInputs.length))) {
    const {code,reason} = bindingIssue || {code:'CONFLICTING_INPUTS',reason:'Provide one value for each local function input.'};
    return {
      executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION, routeTier:null, sessionMode:'interactive',
      requiresElevatedApproval:false, resolution:{ok:false,decision:'ABSTAIN',code,reason},
      mergedInputs, context, clarification:{code,question:reason,missingFields:[],candidates:[]},
      lookupMs:0, routingTotalMs: Number((performance.now()-t0).toFixed(4)),
    };
  }
  const lookupStart = performance.now();
  let resolution = resolver.resolve({
    intent: capabilityId ? prompt : context.cleanedIntent,
    capabilityId,
    versionRange,
    inputs: mergedInputs,
    expectedOutput,
    authority,
    domain: domain || null,
    nowMs,
  });

  // If raw prompt differed from cleanedIntent and cleanedIntent abstained on phrasing, check raw prompt only if safe
  if (
    !capabilityId &&
    !resolution.ok &&
    context.cleanedIntent !== context.rawPrompt &&
    !CLARIFICATION_ABSTAIN_CODES.has(resolution.code)
  ) {
    const rawProbe = resolver.resolve({
      intent: context.rawPrompt,
      inputs: mergedInputs,
      expectedOutput,
      authority,
      domain: domain || null,
      nowMs,
    });
    if (rawProbe.ok || CLARIFICATION_ABSTAIN_CODES.has(rawProbe.code)) {
      resolution = rawProbe;
    }
  }
  const lookupMs = Number((performance.now() - lookupStart).toFixed(4));

  // Probe elevated scope strictly to detect when an inline Flow Mode approval card should be queued
  let requiresElevatedApproval = false;
  if (
    (resolution.code === 'AUTHORITY_SCOPE_INSUFFICIENT' ||
      resolution.code === 'TRANSITIVE_AUTHORITY_SCOPE_INSUFFICIENT') &&
    !authority?.approvalGrant
  ) {
    const elevated = resolver.resolve({
      intent: capabilityId ? prompt : context.cleanedIntent,
      capabilityId,
      versionRange,
      inputs: mergedInputs,
      expectedOutput,
      authority: { ...(authority || {}), scope: 'privileged', maxScope: 'privileged' },
      domain: domain || null,
      nowMs,
    });
    if (elevated.decision === 'RESOLVE_CAPABILITY' || elevated.decision === 'RESOLVE_PIPELINE') {
      resolution = elevated;
      requiresElevatedApproval = true;
    }
  }

  // Path A: Single verified capability direct execution
  if (resolution.decision === 'RESOLVE_CAPABILITY' && resolution.capability) {
    // Check if required typed inputs are missing when capability declares required inputs
    const missingRequired = (resolution.capability.typedInputs || [])
      .filter((inp) => inp.required && (!mergedInputs || mergedInputs[inp.name] === undefined))
      .map((inp) => inp.name);

    if (missingRequired.length > 0) {
      return {
        executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
        routeTier: null,
        sessionMode: 'interactive',
        requiresElevatedApproval: false,
        resolution,
        mergedInputs,
        context,
        clarification: {
          code: 'MISSING_REQUIRED_INPUTS',
          question: `To run "${resolution.capability.title}" safely, please provide: ${missingRequired.join(', ')}.`,
          missingFields: missingRequired,
          candidates: [resolution.capability.capabilityId],
        },
        lookupMs,
        routingTotalMs: Number((performance.now() - t0).toFixed(4)),
      };
    }

    return {
      executionPath: EXECUTION_PATHS.VERIFIED_DIRECT,
      routeTier: 'zero_token_wasm',
      sessionMode: 'interactive',
      requiresElevatedApproval,
      resolution,
      mergedInputs,
      context,
      clarification: null,
      lookupMs,
      routingTotalMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  // Path B: Verified multi-capability DAG composition
  if (resolution.decision === 'RESOLVE_PIPELINE' && resolution.capability) {
    return {
      executionPath: EXECUTION_PATHS.VERIFIED_COMPOSITION,
      routeTier: 'zero_token_wasm',
      sessionMode: 'interactive',
      requiresElevatedApproval,
      resolution,
      mergedInputs,
      context,
      clarification: null,
      lookupMs,
      routingTotalMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  // Path E: Explicit safety veto, disjunctive multi-intent ambiguity, contrastive tie, or unit/bounds mismatch
  if (capabilityId || CLARIFICATION_ABSTAIN_CODES.has(resolution.code)) {
    const nearCandidates = (resolution.nearMisses || []).map((n) => n.capabilityId).filter(Boolean);
    let question = resolution.reason || 'Could you clarify the exact operation and inputs you want to execute?';
    let missingFields = [];
    if (resolution.code === 'AMBIGUOUS_CONTRASTIVE_MARGIN' && nearCandidates.length >= 2) {
      question = `Your request matches multiple capabilities closely (${nearCandidates.slice(0, 2).join(' vs. ')}). Which one should SkimpCode run?`;
    } else if (resolution.code === 'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY') {
      question = 'This request combines multiple or conditional actions. Should SkimpCode execute them step-by-step or focus on one specific target?';
    } else if (resolution.code === 'MISSING_REQUIRED_TYPED_INPUT') {
      question = resolution.reason;
      const candSig = nearCandidates[0] ? resolver?.byCapabilityId?.get(nearCandidates[0])?.[0] : null;
      if (candSig && Array.isArray(candSig.typedInputs)) {
        missingFields = candSig.typedInputs
          .filter((inp) => inp.required && (!mergedInputs || mergedInputs[inp.name] === undefined))
          .map((inp) => inp.name);
      }
    }

    return {
      executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
      routeTier: null,
      sessionMode: 'interactive',
      requiresElevatedApproval: false,
      resolution,
      mergedInputs,
      context,
      clarification: {
        code: resolution.code,
        question,
        missingFields,
        candidates: nearCandidates,
      },
      lookupMs,
      routingTotalMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  const tierRoute = classifyTaskRoute({
    prompt: context.rawPrompt,
    preferredModelTier,
    resolutionDecision: resolution.decision,
    resolutionCode: resolution.code,
  });

  const sessionMode =
    executionModeOverride === 'isolated' || context.wantsBackgroundIsolation ? 'isolated' : 'interactive';

  // Path C: Hybrid Execution — when part of the request involves browser witness or combining a near-matched
  // deterministic sub-computation (e.g. UNEXPLAINED_REQUEST_TERMS where a verified capability handles the math/scan
  // and a model handles the narrative explanation/comparison)
  if (
    context.wantsBrowserWitness ||
    (resolution.code === 'UNEXPLAINED_REQUEST_TERMS' &&
      resolution.confidence >= 0.55 &&
      /\b(explain|summarize|compare|report|why)\b/i.test(context.rawPrompt))
  ) {
    return {
      executionPath: EXECUTION_PATHS.HYBRID_EXECUTION,
      routeTier: tierRoute.tier,
      routeReason: 'Hybrid execution: reuses deterministic SkimpCode verification/capability evidence and delegates only unresolved reasoning.',
      sessionMode,
      requiresElevatedApproval: false,
      resolution,
      mergedInputs,
      context,
      clarification: null,
      lookupMs,
      routingTotalMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  // Semantic near-match trap guard: if resolver partially matched a capability signature (`UNEXPLAINED_REQUEST_TERMS`)
  // without repository/coding cues or narrative synthesis intent (e.g., "compute payroll tax" when only
  // "compute sales tax" is registered), fail closed into Path E clarification rather than false execution!
  if (
    resolution.code === 'UNEXPLAINED_REQUEST_TERMS' &&
    resolution.confidence >= 0.35 &&
    !CODING_CONVERSATION_PATTERN.test(context.rawPrompt) &&
    context.fileRefs.length === 0 &&
    context.undoTurnsBack === null
  ) {
    const nearCandidates = (resolution.nearMisses || []).map((n) => n.capabilityId).filter(Boolean);
    return {
      executionPath: EXECUTION_PATHS.CLARIFICATION_OR_ABSTENTION,
      routeTier: null,
      sessionMode: 'interactive',
      requiresElevatedApproval: false,
      resolution,
      mergedInputs,
      context,
      clarification: {
        code: resolution.code,
        question: resolution.reason || 'Your request closely resembles a verified capability with unmodeled terms; please clarify.',
        missingFields: [],
        candidates: nearCandidates,
      },
      lookupMs,
      routingTotalMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  // Path D: Persistent Coding & Conversational Execution (codebase questions, multi-file edits, debugging, undo)
  if (CODING_CONVERSATION_PATTERN.test(context.rawPrompt) || context.fileRefs.length > 0 || context.undoTurnsBack !== null) {
    return {
      executionPath: EXECUTION_PATHS.PERSISTENT_CODING,
      routeTier: tierRoute.tier,
      routeReason: tierRoute.reason,
      sessionMode,
      requiresElevatedApproval: false,
      resolution,
      mergedInputs,
      context,
      clarification: null,
      lookupMs,
      routingTotalMs: Number((performance.now() - t0).toFixed(4)),
    };
  }

  // Remaining open-ended reasoning requests -> Hybrid / Model-assisted execution with full capability discovery catalog
  return {
    executionPath: EXECUTION_PATHS.HYBRID_EXECUTION,
    routeTier: tierRoute.tier,
    routeReason: tierRoute.reason,
    sessionMode,
    requiresElevatedApproval: false,
    resolution,
    mergedInputs,
    context,
    clarification: null,
    lookupMs,
    routingTotalMs: Number((performance.now() - t0).toFixed(4)),
  };
}
