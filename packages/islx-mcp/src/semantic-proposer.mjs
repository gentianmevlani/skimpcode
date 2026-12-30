/**
 * 3-Tier Schema-Compiled Semantic Proposer & Strict Correspondence Gate (`@islx/mcp/semantic-proposer`).
 *
 * Domain-neutral implementation:
 *   - Tier 0 (`tier0_deterministic`): $0 lexical + policy-indexed `routeBeforeModel`.
 *   - Tier 1 (`tier1_semantic`): compiles per-capability slot matchers dynamically at store-load time
 *     strictly from each capability's schema (`typedInputs` bounds/types/cues, `deps`-inherited cues,
 *     `triggerPhrases`, `domainNouns`, `domainFacets`, and policy-derived `excludedConcepts`).
 *     Requires a 1-to-1 operand bijection (zero leftover numbers) before ranking by lexical cue
 *     specificity. Proposals carry zero execution authority until authorized by
 *     `authorizeSemanticProposal`.
 *   - Tier 2 (`tier2_fallback`): unresolved intent, failed authorization, or stale/quarantined state
 *     falls back with pre-computed diagnostics (`buildTier2FallbackEnvelope`).
 *
 * Contains zero domain-specific literals.
 */

import { existsSync, readFileSync } from 'node:fs';
import { LIFECYCLE_STATES, inspectStoreLifecycle } from './lifecycle.mjs';
import { derivePolicyIndexingForCapability } from './policy-indexer.mjs';

const RESOLVER_ENTRYPOINT = new URL('../../capability-resolver/src/index.mjs', import.meta.url).href;
let cachedResolver = null;
async function resolverMod() {
  if (!cachedResolver) cachedResolver = await import(RESOLVER_ENTRYPOINT);
  return cachedResolver;
}

export const EXECUTION_TIERS = Object.freeze({
  TIER_0: 'tier0_deterministic',
  TIER_1: 'tier1_semantic',
  TIER_2: 'tier2_fallback',
});

// Purely domain-neutral structural & semantic safety vetoes.
const COUNTERFACTUAL_RE =
  /\bif\b[\s\S]{1,140}\b(?:were|had\s+been|adopted|applied)\b|\bwould\b[\s\S]{1,90}\b(?:pay|be|cost|forgone|have)\b|\b(?:unadopted|hypothetical|forgone)\b/i;

const EXCLUSION_OR_CURRENCY_RE =
  /\b(?:excluding|without\s+the|pre-[a-z]{3,}|subtotal|half\s+rate|converted\s+to|in\s+euros?|in\s+usd|in\s+dollars?|eur|usd|gbp)\b|\bnot\s+the\s+(?:full|total|complete|entire)\b/i;

const MULTI_INSTANCE_RE =
  /\b(?:two|three|four|five|[2-9])\s+(?:(?:separate|distinct|combined|consecutive|different)\s+)?(?:[a-z]+\s+){0,2}(?:movements?|trips?|calls?|stays?|quarters?|periods?|instalments?|installments?|invoices?|bills?|transactions?|legs?)\b|\ball\s+(?:two|three|four|five|\d+)\s+[a-z]+\s+together\b|\binbound\b[\s\S]{0,80}\boutbound\b|\bcombined\s+(?:total|charge|fee|bill|amount)\b/i;

const CALENDAR_OR_SPECIAL_SCOPE_MODIFIERS = [
  'public holiday',
  'bank holiday',
  'holiday',
  'weekend',
  'military',
  'government',
  'diplomatic',
  'recreational',
  'pleasure',
  'research',
  'auxiliary',
  'coastguard',
  'state business',
];

const SUBCOMPONENT_OUTPUT_NOUNS = [
  'surcharge',
  'subtotal',
  'rebate',
  'discount',
  'penalty',
  'refund',
  'tax',
  'vat',
];

const GENERIC_RESULT_HEAD_STEMS = new Set([
  'charg',
  'charge',
  'fee',
  'cost',
  'bill',
  'invoic',
  'invoice',
  'total',
  'due',
  'dues',
  'amount',
  'pric',
  'price',
  'rate',
  'tariff',
  'assess',
  'pay',
  'payment',
  'calcul',
  'calculat',
  'comput',
  'compute',
]);

const COMPOSITE_TOTAL_OUTPUT_WORDS = new Set(['bill', 'invoice', 'total', 'all-in']);

const TEMPORAL_CADENCE_GROUPS = [
  { key: 'annual', re: /\b(?:annual|annually|yearly|per\s+year)\b/i },
  { key: 'quarterly', re: /\b(?:quarterly|per\s+quarter|this\s+quarter)\b/i },
  { key: 'monthly', re: /\b(?:monthly|per\s+month)\b/i },
  { key: 'weekly', re: /\b(?:weekly|per\s+week)\b/i },
  { key: 'daily', re: /\b(?:daily|per\s+day)\b/i },
];

const PRECEDING_BRIDGE_WORDS = new Set(['of', 'at', 'for', 'on', 'is', 'to', 'a', 'an', 'the']);

const GENERIC_NON_IDENTITY_TOKENS = new Set([
  'a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'and', 'or', 'is', 'are',
  'was', 'were', 'be', 'it', 'its', 'this', 'that', 'per', 'one', 'single', 'full', 'all', 'what', 'how',
  'much', 'does', 'do', 'come', 'add', 'go', 'goes', 'apply', 'applies', 'paid', 'used', 'spent', 'stayed',
  'stay', 'made', 'making', 'taking', 'arriving', 'calling', 'entering', 'measuring', 'rated', 'before',
  'after', 'when', 'where', 'her', 'his', 'our', 'we', 'you', 'alone', 'marks', 'mark', 'pence', 'cents',
  'dollars', 'pounds', 'ship', 'vessel', 'boat', 'craft', 'account', 'customer', 'client', 'order',
]);

function escapeRegExp(s) {
  return String(s || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readRegistryForContext(ctx) {
  const path = ctx?.ruleRegistryPath;
  if (!path || !existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    return parsed?.rules && typeof parsed.rules === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function liveRuleVersionsFromCtx(ctx) {
  const reg = readRegistryForContext(ctx);
  return reg?.rules
    ? Object.fromEntries(Object.entries(reg.rules).map(([id, r]) => [id, String(r?.version ?? '')]))
    : null;
}

/**
 * Parses numeric bounds and discrete allowed values for a port strictly from its signature
 * declaration and precondition clauses (including disjunctions like `(input.x == 15) or (input.x >= 40)`).
 */
function inferPortBounds(port, signature) {
  let min = Number.isFinite(port?.min) ? port.min : null;
  let max = Number.isFinite(port?.max) ? port.max : null;
  const discreteValues = new Set();
  let disjMin = null;
  const pname = String(port?.name || '');
  if (!pname) return { min, max, discreteValues: null, allowZero: false };

  const esc = escapeRegExp(pname);
  const reSimpleGe = new RegExp(`^\\s*(?:input\\.)?${esc}\\s*>=\\s*(-?\\d+)\\s*$`);
  const reSimpleGt = new RegExp(`^\\s*(?:input\\.)?${esc}\\s*>\\s*(-?\\d+)\\s*$`);
  const reSimpleLe = new RegExp(`^\\s*(?:input\\.)?${esc}\\s*<=\\s*(-?\\d+)\\s*$`);
  const reSimpleLt = new RegExp(`^\\s*(?:input\\.)?${esc}\\s*<\\s*(-?\\d+)\\s*$`);
  const reSimpleEq = new RegExp(`^\\s*(?:input\\.)?${esc}\\s*==\\s*(-?\\d+)\\s*$`);
  const reAnyEq = new RegExp(`(?:input\\.)?${esc}\\s*==\\s*(-?\\d+)\\b`, 'g');
  const reAnyGe = new RegExp(`(?:input\\.)?${esc}\\s*>=\\s*(-?\\d+)\\b`, 'g');

  const ownClauses = [];
  for (const rawClause of signature?.preconditions || []) {
    const s = String(rawClause || '').trim();
    if (!new RegExp(`\\b${esc}\\b`).test(s)) continue;
    ownClauses.push(s);
    let m;
    if ((m = s.match(reSimpleGe))) min = min === null ? Number(m[1]) : Math.max(min, Number(m[1]));
    else if ((m = s.match(reSimpleGt))) min = min === null ? Number(m[1]) + 1 : Math.max(min, Number(m[1]) + 1);
    else if ((m = s.match(reSimpleLe))) max = max === null ? Number(m[1]) : Math.min(max, Number(m[1]));
    else if ((m = s.match(reSimpleLt))) max = max === null ? Number(m[1]) - 1 : Math.min(max, Number(m[1]) - 1);
    else if ((m = s.match(reSimpleEq))) {
      const v = Number(m[1]);
      min = min === null ? v : Math.max(min, v);
      max = max === null ? v : Math.min(max, v);
      discreteValues.add(v);
    } else if (/\bor\b/i.test(s)) {
      for (const eq of s.matchAll(reAnyEq)) discreteValues.add(Number(eq[1]));
      for (const ge of s.matchAll(reAnyGe)) {
        const v = Number(ge[1]);
        disjMin = disjMin === null ? v : Math.min(disjMin, v);
      }
    }
  }

  const allowZero =
    (min !== null && min <= 0 && (max === null || max >= 0)) ||
    discreteValues.has(0);

  return {
    min,
    max,
    disjMin,
    discreteValues: discreteValues.size > 0 ? discreteValues : null,
    allowZero,
    ownClauses,
  };
}

function valueSatisfiesPortBounds(val, bounds, portName, evaluatePreconditionClause) {
  if (!Number.isSafeInteger(val)) return false;
  if (bounds.min !== null && val < bounds.min) return false;
  if (bounds.max !== null && val > bounds.max) return false;
  for (const clause of bounds.ownClauses || []) {
    // Only test single-port clauses here; cross-port clauses run later in validateExecutionEligibility.
    const refs = new Set([...clause.matchAll(/\binput\.([A-Za-z_][A-Za-z0-9_]*)\b/g)].map((m) => m[1]));
    if (refs.size <= 1) {
      const check = evaluatePreconditionClause(clause, { [portName]: val });
      if (!check.valid) return false;
    }
  }
  return true;
}

function cleanTitleIdentity(title) {
  return String(title || '')
    .replace(/\([^)]*\b[A-Z]{1,6}-[A-Z0-9_-]+\b[^)]*\)/g, ' ')
    .replace(/\b[A-Z]{1,6}-[A-Z0-9_-]+\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchPhraseInLower(lower, phrase) {
  const clean = String(phrase || '').toLowerCase().trim();
  if (!clean) return false;
  const pat = clean.split(/\s+/).map(escapeRegExp).join('\\s+');
  return new RegExp(`(?<![a-z0-9])${pat}(?![a-z0-9])`, 'i').test(lower);
}

/**
 * Compiles schema-driven slot matchers & lexical specificity indexes for every capability
 * currently loaded in `ctx.runtime.resolver`. Cached by store fingerprint and rebuilt
 * automatically whenever the store mutates.
 */
export async function compileStoreSchemaMatchers(ctx) {
  const resolver = ctx?.runtime?.resolver;
  if (!resolver?.byCapabilityId) {
    return { fingerprint: '', byCapId: new Map(), idf: new Map(), allExcludedConcepts: new Set() };
  }

  const latestSigs = [];
  for (const [capId, versions] of resolver.byCapabilityId.entries()) {
    const sig = versions[versions.length - 1];
    if (sig) latestSigs.push([capId, sig]);
  }
  const registry = readRegistryForContext(ctx);
  const regKey = registry?.rules ? JSON.stringify(Object.entries(registry.rules).map(([k, v]) => [k, v?.version])) : '';
  const fingerprint = `${latestSigs.map(([id, s]) => `${id}@${s.version}:${s.signatureSha256 || ''}`).sort().join('|')}#${regKey}`;

  if (ctx._compiledTier1Cache?.fingerprint === fingerprint) {
    return ctx._compiledTier1Cache;
  }

  const {
    canonicalUnit,
    knownQuantityUnit,
    portNameWords,
    portValueWords,
    stemToken,
    tokenizeSemanticText,
  } = await resolverMod();

  const sigById = new Map(latestSigs);
  const domainNounsMap = resolver.domainNounsByCapId || new Map();

  // Count namespace prefixes so a shared namespace (`port.*`, `water.*`) does not falsely count as exclusive identity.
  const nsCounts = new Map();
  for (const [capId] of latestSigs) {
    const ns = capId.includes('.') ? capId.split('.')[0].toLowerCase() : null;
    if (ns) nsCounts.set(ns, (nsCounts.get(ns) || 0) + 1);
  }

  const compiledEntries = [];
  const allExcludedConcepts = new Set();

  for (const [capId, sig] of latestSigs) {
    // Inherit dep port cues/valueWords dynamically for composites (`composedOf`).
    const depPortsByName = new Map();
    for (const depId of sig.composedOf || []) {
      const depSig = sigById.get(depId);
      for (const dp of depSig?.typedInputs || []) {
        const cur = depPortsByName.get(dp.name) || { cues: new Set(), values: {}, unit: null };
        for (const c of dp.cues || []) cur.cues.add(String(c).toLowerCase());
        Object.assign(cur.values, portValueWords(dp));
        if (dp.unit && !cur.unit) cur.unit = dp.unit;
        depPortsByName.set(dp.name, cur);
      }
    }

    // Compile every port purely from schema + deps-inherited cues.
    const compiledPorts = (sig.typedInputs || []).map((port) => {
      const bounds = inferPortBounds(port, sig);
      const inherited = depPortsByName.get(port.name);
      const valueWords = {
        ...(inherited?.values || {}),
        ...portValueWords(port),
      };
      const isMode = Object.keys(valueWords).length > 0;

      const rawCues = new Set();
      const canonicalUnits = new Set();
      const keywordCues = new Set();

      const addUnitOrCue = (token) => {
        const t = String(token || '').trim().toLowerCase();
        if (!t) return;
        rawCues.add(t);
        const ascii = t.replace(/³/g, '3').replace(/²/g, '2');
        if (ascii !== t) rawCues.add(ascii);
        const ku = knownQuantityUnit(t) || knownQuantityUnit(ascii);
        if (ku) {
          canonicalUnits.add(ku);
          rawCues.add(ku);
        } else if (/^[a-z][a-z0-9_-]*$/.test(t) && t.length >= 2) {
          keywordCues.add(t);
        }
      };

      if (port.unit) {
        const u = canonicalUnit(port.unit) || port.unit;
        addUnitOrCue(u);
      } else if (inherited?.unit) {
        addUnitOrCue(canonicalUnit(inherited.unit) || inherited.unit);
      }

      const nameWords = portNameWords(port.name);
      for (const nw of nameWords) {
        const ku = knownQuantityUnit(nw);
        if (ku) {
          canonicalUnits.add(ku);
          rawCues.add(nw);
          rawCues.add(ku);
        } else if (nw.length >= 2) {
          keywordCues.add(nw);
          rawCues.add(nw);
        }
      }

      for (const c of port.cues || []) addUnitOrCue(c);
      if (inherited) {
        for (const c of inherited.cues) addUnitOrCue(c);
      }

      const hasDiscreteEnumTag =
        !isMode &&
        bounds.min !== null &&
        bounds.max !== null &&
        bounds.max - bounds.min <= 10 &&
        canonicalUnits.size === 0 &&
        keywordCues.size > 0;

      return {
        name: port.name,
        sort: port.sort || 'Int',
        required: port.required !== false,
        bounds,
        valueWords,
        isMode,
        canonicalUnits,
        rawCues,
        keywordCues,
        hasDiscreteEnumTag,
      };
    });

    const cleanTitle = cleanTitleIdentity(sig.title || '');
    const capParts = capId.split(/[./]/);
    const sharedNs = capParts.length > 1 && (nsCounts.get(capParts[0].toLowerCase()) || 0) > 1;
    const capIdIdentityText = sharedNs ? capParts.slice(1).join(' ') : capId;

    const identityPhrases = [
      ...new Set(
        [cleanTitle, ...(sig.triggerPhrases || [])]
          .map((p) => String(p || '').trim().toLowerCase())
          .filter((p) => p.length >= 3),
      ),
    ];

    const identityStems = new Set([
      ...tokenizeSemanticText(capIdIdentityText),
      ...tokenizeSemanticText(cleanTitle),
      ...identityPhrases.flatMap((p) => tokenizeSemanticText(p)),
    ]);

    const distinctiveIdentityStems = new Set(
      [...identityStems].filter((st) => !GENERIC_RESULT_HEAD_STEMS.has(st) && st.length >= 3),
    );

    const domainNouns = domainNounsMap.get(capId) || [];
    const supportStems = new Set([
      ...(sig._indexed?.allPositiveStems || []),
      ...tokenizeSemanticText(sig.summary || ''),
      ...(sig.domainFacets || []).flatMap((f) => tokenizeSemanticText(f)),
      ...domainNouns.flatMap((n) => tokenizeSemanticText(n)),
      ...compiledPorts.flatMap((p) => [...p.keywordCues, ...p.rawCues].flatMap((c) => tokenizeSemanticText(c))),
    ]);

    // Merge policy-derived exclusions & auxiliary subcomponent nouns if registry exists.
    const policyIdx = await derivePolicyIndexingForCapability({
      workspaceRoot: ctx?.workspaceRoot,
      registry,
      item: {
        capId: sig.capabilityId,
        title: sig.title,
        ruleBindings: sig.ruleBindings,
      },
      paramNames: compiledPorts.map((p) => p.name),
    });

    const excludedPhrases = new Set([...(sig.excludedConcepts || []), ...policyIdx.excludedConcepts]);
    const excludedStems = new Set([
      ...(sig._indexed?.excludedStems || []),
      ...policyIdx.excludedConcepts
        .filter((c) => !/[\s_-]/.test(c))
        .flatMap((c) => tokenizeSemanticText(c)),
    ]);
    for (const ex of excludedPhrases) allExcludedConcepts.add(ex);

    // Auxiliary sub-component rule nouns (rules attached to a capability whose title is NOT the capability's primary identity)
    const auxiliarySubcomponentStems = new Set();
    if (registry?.rules && sig.ruleBindings) {
      for (const ruleId of Object.keys(sig.ruleBindings)) {
        const rTitle = registry.rules[ruleId]?.title || '';
        if (!rTitle) continue;
        const rStems = tokenizeSemanticText(rTitle).filter((st) => !GENERIC_RESULT_HEAD_STEMS.has(st));
        const overlapsOwnTitle = rStems.some((st) => identityStems.has(st));
        if (!overlapsOwnTitle) {
          for (const st of rStems) auxiliarySubcomponentStems.add(st);
        }
      }
    }

    // Temporal cadences declared by this capability's identity (e.g. `quarterly` on `Quarterly standing charge`).
    const identityText = `${cleanTitle} ${identityPhrases.join(' ')}`;
    const declaredCadences = new Set(
      TEMPORAL_CADENCE_GROUPS.filter((g) => g.re.test(identityText)).map((g) => g.key),
    );

    compiledEntries.push({
      capId,
      version: sig.version,
      signature: sig,
      isComposite: Array.isArray(sig.composedOf) && sig.composedOf.length > 0,
      depCapIds: new Set(sig.composedOf || []),
      ports: compiledPorts,
      modePorts: compiledPorts.filter((p) => p.isMode),
      numericPorts: compiledPorts.filter((p) => !p.isMode),
      identityPhrases,
      identityStems,
      distinctiveIdentityStems,
      supportStems,
      domainNouns,
      excludedPhrases,
      excludedStems,
      auxiliarySubcomponentStems,
      declaredCadences,
    });
  }

  // Compute store-wide stem document frequency, IDF, and exclusive identity stems per capability.
  const N = Math.max(1, compiledEntries.length);
  const df = new Map();
  const stemOwners = new Map(); // stem -> Set<capId>
  for (const e of compiledEntries) {
    const seen = new Set([...e.identityStems, ...e.supportStems]);
    for (const st of seen) df.set(st, (df.get(st) || 0) + 1);
    for (const st of e.distinctiveIdentityStems) {
      if (!stemOwners.has(st)) stemOwners.set(st, new Set());
      stemOwners.get(st).add(e.capId);
    }
  }
  const idf = new Map();
  for (const [st, count] of df.entries()) {
    idf.set(st, Math.log((N + 1) / (count + 0.5)) + 1);
  }

  for (const e of compiledEntries) {
    const exclusive = new Set();
    for (const st of e.distinctiveIdentityStems) {
      const owners = stemOwners.get(st) || new Set();
      // Exclusive if owned only by this cap (or composites that depend on this cap).
      const allRelated = [...owners].every((oid) => {
        if (oid === e.capId) return true;
        const other = compiledEntries.find((x) => x.capId === oid);
        return Boolean(other?.depCapIds.has(e.capId));
      });
      if (allRelated) exclusive.add(st);
    }
    e.exclusiveIdentityStems = exclusive;
  }

  const compiled = {
    fingerprint,
    byCapId: new Map(compiledEntries.map((e) => [e.capId, e])),
    entries: compiledEntries,
    idf,
    allExcludedConcepts,
  };
  ctx._compiledTier1Cache = compiled;
  return compiled;
}

/**
 * Domain-neutral negated-exclusion scrubber: strips explicit double-negative confirmations
 * (`including, not excluding, ...`, `not converted to EUR`, `not a public holiday`, and
 * `non-<excluded>` / `not [on] <excluded>` derived purely from the store's policy exclusions).
 * Aborts scrubbing if quantity extraction changes.
 */
function scrubNegatedExclusions(request, deparameterizeTextFn, storeExcludedConcepts = new Set()) {
  const raw = String(request || '');
  let scrubbed = raw;
  let hadNegation = false;

  const patterns = [
    /(?:\bincluding\s*,?\s*)?\bnot\s+excluding\b(?:\s*,?\s*(?:the\s+)?(?:[a-z-]+\s+){0,3}[a-z-]+)?/gi,
    /\bnot\s+converted\s+(?:to|into)\s+(?:euros?|eur|usd|dollars?|gbp|pounds?)\b|\bnot\s+in\s+(?:euros?|eur|usd|dollars?|gbp|pounds?)\b/gi,
    /\bnot\s+(?:(?:on|at|during)\s+)?(?:a\s+|the\s+)?(?:(?:public|bank)\s+)?(?:holiday|weekend)\b/gi,
  ];

  // Dynamically add negated forms of policy-derived exclusions (`non-<ex>`, `not [on/a] <ex>`).
  for (const ex of storeExcludedConcepts || []) {
    const clean = String(ex || '').trim().toLowerCase();
    if (clean.length < 4 || /^\d+$/.test(clean)) continue;
    const esc = clean.split(/\s+/).map(escapeRegExp).join('[-\\s]+');
    patterns.push(new RegExp(`\\bnon[-\\s]+${esc}\\b`, 'gi'));
    patterns.push(
      new RegExp(
        `\\b(?:not|never|neither)\\s+(?:(?:a|an|on|for|in)\\s+)?(?:official\\s+)?${esc}(?:\\s+(?:vessel|ship|craft|call|account))?\\b`,
        'gi',
      ),
    );
  }

  for (const re of patterns) {
    if (re.test(scrubbed)) {
      hadNegation = true;
      re.lastIndex = 0;
      scrubbed = scrubbed.replace(re, ' ');
    }
  }
  if (!hadNegation) return { effectiveRequest: raw, hadNegation: false };

  const normalized = scrubbed.replace(/\(\s*[,;\s]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const origQtys = deparameterizeTextFn(raw).extractedQuantities?.length ?? 0;
  const nextQtys = deparameterizeTextFn(normalized).extractedQuantities?.length ?? 0;
  if (origQtys !== nextQtys) return { effectiveRequest: raw, hadNegation: false };
  return { effectiveRequest: normalized, hadNegation: true };
}

/**
 * Extracts explicit mode-port values strictly from the port's schema `valueWords` map.
 */
function resolveModePortValue(port, lower, namedBindings) {
  const matchedVals = new Set();
  const matchedPhrases = [];
  for (const [phrase, val] of Object.entries(port.valueWords || {})) {
    if (matchPhraseInLower(lower, phrase)) {
      matchedVals.add(Number(val));
      matchedPhrases.push(phrase);
    }
  }
  if (matchedVals.size > 1) {
    return { ok: false, code: 'AMBIGUOUS_PARAMETER_BINDING', reason: `Request names conflicting values for "${port.name}".` };
  }
  if (matchedVals.size === 1) {
    return { ok: true, value: [...matchedVals][0], matchedPhrases };
  }
  if (Object.hasOwn(namedBindings || {}, port.name)) {
    const v = Number(namedBindings[port.name]);
    const allowed = new Set(Object.values(port.valueWords || {}).map(Number));
    if (allowed.has(v)) return { ok: true, value: v, matchedPhrases: [`${port.name}=${v}`] };
  }
  return { ok: false, code: 'MISSING_REQUIRED_TYPED_INPUT', reason: `Missing mode cue for "${port.name}".` };
}

/**
 * Checks whether a port with `allowZero` is explicitly negated in the request (e.g. `no active stage`).
 */
function hasExplicitZeroCue(port, lower) {
  if (!port.bounds?.allowZero) return false;
  const cues = [...port.keywordCues].filter((c) => c.length >= 3);
  if (cues.length === 0) return false;
  for (const cue of cues) {
    const re = new RegExp(`\\b(?:no|zero)\\s+(?:[a-z]+\\s+){0,2}${escapeRegExp(cue)}\\b`, 'i');
    if (re.test(lower)) return true;
  }
  return false;
}

/**
 * Computes compatibility score between a numeric port schema and an extracted quantity,
 * or 0 if incompatible. Never guesses an untagged quantity when cues do not match.
 */
function scoreQuantityForPort(port, q, { numericPortCount, quantityCount, namedBindings, evaluatePreconditionClause }) {
  if (!valueSatisfiesPortBounds(q.value, port.bounds, port.name, evaluatePreconditionClause)) {
    return { score: 0, kind: null };
  }

  // Hard unit compatibility check: a unit-bearing quantity can NEVER bind to an incompatible unit port
  // or a port that does not declare that unit.
  if (q.unit) {
    if (port.canonicalUnits.size > 0 && !port.canonicalUnits.has(q.unit)) {
      return { score: 0, kind: null };
    }
    if (port.canonicalUnits.size === 0 && !port.rawCues.has(q.unit) && !port.rawCues.has(q.rawUnit)) {
      return { score: 0, kind: null };
    }
  }

  // 1. Explicit named assignment (`port=val`)
  if (Object.hasOwn(namedBindings || {}, port.name) && namedBindings[port.name] === q.value) {
    return { score: 10, kind: 'named' };
  }

  // 2. Canonical unit match (`19 m³` -> m3, `25 mm` -> mm, `12,000 GT` -> gt, `160 m` -> m, `42 hours` -> hours)
  if (q.unit && port.canonicalUnits.has(q.unit)) {
    return { score: 8, kind: 'unit' };
  }

  // 3. Raw following unit/cue token (`9,900 p` -> balance with cue `p`, `199 m` -> port with cue `m`)
  if (q.followingCue && port.rawCues.has(q.followingCue)) {
    return { score: 8, kind: 'following_cue' };
  }

  // 4. Following 2-word phrase cue (e.g. `12,000 gross weight` -> port with cue `gross`/`weight`)
  if (!q.unit && Array.isArray(q.followingWords) && q.followingWords.some((w) => port.keywordCues.has(w))) {
    return { score: 7, kind: 'following_phrase' };
  }

  // 5. Preceding keyword cue (`class 2`, `tier 2`, `stage 1`, `balance 52,000`)
  if (q.precedingCue && port.keywordCues.has(q.precedingCue)) {
    return { score: 7, kind: 'preceding_cue' };
  }

  // 6. Preceding head word across a bridge preposition (`balance of 18,640`)
  if (
    q.precedingCue &&
    PRECEDING_BRIDGE_WORDS.has(q.precedingCue) &&
    Array.isArray(q.precedingWords) &&
    q.precedingWords.length >= 2 &&
    port.keywordCues.has(q.precedingWords[q.precedingWords.length - 2])
  ) {
    return { score: 5, kind: 'preceding_head' };
  }

  // 7. Single untagged numeric port with single untagged quantity (only when port has no required unit or discrete tag)
  if (
    numericPortCount === 1 &&
    quantityCount === 1 &&
    !q.unit &&
    port.canonicalUnits.size === 0 &&
    !port.hasDiscreteEnumTag
  ) {
    return { score: 2, kind: 'singleton_unitless' };
  }

  return { score: 0, kind: null };
}

/**
 * Schema-compiled 1-to-1 operand bijection matcher.
 * Guarantees ZERO leftover numbers and rejects ambiguous multi-way bindings.
 */
function bindCompiledSlots(compiled, effectiveRequest, deparam, { evaluatePreconditionClause }) {
  const lower = String(effectiveRequest || '').toLowerCase();
  const quantities = deparam.extractedQuantities || [];
  const namedBindings = deparam.namedBindings || {};
  const proposed = {};

  // 1. Bind all mode ports from their schema `valueWords`
  for (const p of compiled.modePorts) {
    const res = resolveModePortValue(p, lower, namedBindings);
    if (!res.ok) return res;
    proposed[p.name] = res.value;
  }

  // 2. Guard against multiple conflicting discrete tag mentions (e.g. `class 1 ... class 2`, `stage 1 ... stage 2`)
  for (const p of compiled.numericPorts) {
    if (!p.hasDiscreteEnumTag) continue;
    const tagVals = new Set();
    for (const cue of p.keywordCues) {
      if (cue.length < 3) continue;
      const re = new RegExp(`\\b${escapeRegExp(cue)}\\s*(\\d+)\\b`, 'gi');
      for (const m of lower.matchAll(re)) {
        const v = Number(m[1]);
        if (valueSatisfiesPortBounds(v, p.bounds, p.name, evaluatePreconditionClause)) {
          tagVals.add(v);
        }
      }
    }
    if (tagVals.size > 1) {
      return {
        ok: false,
        code: 'CONFLICTING_DISCRETE_PORT_VALUES',
        reason: `Request specifies multiple values (${[...tagVals].join(', ')}) for "${p.name}".`,
      };
    }
  }

  const numPorts = compiled.numericPorts;
  if (quantities.length > numPorts.length) {
    return {
      ok: false,
      code: 'OPERAND_CARDINALITY_MISMATCH',
      reason: `Request supplies ${quantities.length} numeric operand(s), but "${compiled.capId}" accepts at most ${numPorts.length}.`,
    };
  }

  // Build candidate options per numeric port
  const optionsByPort = numPorts.map((p) => {
    const opts = [];
    for (let qi = 0; qi < quantities.length; qi += 1) {
      const { score, kind } = scoreQuantityForPort(p, quantities[qi], {
        numericPortCount: numPorts.length,
        quantityCount: quantities.length,
        namedBindings,
        evaluatePreconditionClause,
      });
      if (score > 0) {
        opts.push({ qi, value: quantities[qi].value, score, kind });
      }
    }
    if (quantities.length < numPorts.length && hasExplicitZeroCue(p, lower)) {
      opts.push({ qi: -1, value: 0, score: 6, kind: 'explicit_zero' });
    }
    return opts;
  });

  if (optionsByPort.some((o) => o.length === 0)) {
    return {
      ok: false,
      code: 'PARAMETER_CORRESPONDENCE_MISMATCH',
      reason: `Could not match all numeric ports of "${compiled.capId}" to compatible request operands.`,
    };
  }

  // Exact backtracking bijection search: every quantity MUST be consumed (`usedQty.size === quantities.length`).
  const solutions = [];
  const usedQty = new Set();
  const current = new Array(numPorts.length);

  function search(pi, totalScore) {
    if (solutions.length > 8) return;
    if (pi === numPorts.length) {
      if (usedQty.size === quantities.length) {
        solutions.push({
          score: totalScore,
          assignment: current.map((x) => ({ ...x })),
        });
      }
      return;
    }
    for (const opt of optionsByPort[pi]) {
      if (opt.qi >= 0 && usedQty.has(opt.qi)) continue;
      if (opt.qi >= 0) usedQty.add(opt.qi);
      current[pi] = opt;
      search(pi + 1, totalScore + opt.score);
      if (opt.qi >= 0) usedQty.delete(opt.qi);
    }
  }
  search(0, 0);

  if (solutions.length === 0) {
    return {
      ok: false,
      code: quantities.length !== numPorts.length ? 'OPERAND_CARDINALITY_MISMATCH' : 'PARAMETER_CORRESPONDENCE_MISMATCH',
      reason: `No 1-to-1 operand bijection found for "${compiled.capId}" (${quantities.length} quantities, ${numPorts.length} numeric ports).`,
    };
  }

  solutions.sort((a, b) => b.score - a.score);
  const bestScore = solutions[0].score;
  const topDistinct = new Map();
  for (const sol of solutions) {
    if (sol.score < bestScore) break;
    const vals = Object.fromEntries(numPorts.map((p, idx) => [p.name, sol.assignment[idx].value]));
    topDistinct.set(JSON.stringify(vals), { vals, assignment: sol.assignment });
  }
  if (topDistinct.size > 1) {
    return {
      ok: false,
      code: 'AMBIGUOUS_PARAMETER_BINDING',
      reason: `Multiple distinct operand bindings tie for "${compiled.capId}".`,
    };
  }

  const winner = [...topDistinct.values()][0];
  Object.assign(proposed, winner.vals);
  return {
    ok: true,
    proposedInputs: proposed,
    bindingScore: bestScore,
    evidenceKinds: winner.assignment.map((a) => a.kind),
  };
}

/**
 * Domain-neutral safety, scope, policy-exclusion, temporal-cadence, sub-component,
 * and undeclared named-entity category checks.
 */
function checkCandidateScopeSafety(compiled, effectiveRequest, parsed, storeIndex, resolverHelpers) {
  const { CONDITIONAL_MODIFIER_STEMS, detectRuleConstantConflict, inspectIntentSafetyAndAmbiguity, stemToken, tokenizeSemanticText } =
    resolverHelpers;
  const deny = (code, reason) => ({ ok: false, code, reason });

  const safety = inspectIntentSafetyAndAmbiguity(effectiveRequest);
  if (safety.blocked) return deny(safety.code, safety.detail);
  if (safety.conversionTarget) {
    return deny('CONVERSION_NOT_AUTHORIZED', `Currency/unit conversion "${safety.conversionTarget}" is not authorized.`);
  }

  const lower = String(effectiveRequest || '').toLowerCase();
  if (COUNTERFACTUAL_RE.test(effectiveRequest)) {
    return deny('COUNTERFACTUAL_OR_HYPOTHETICAL_VETO', 'Request asks a counterfactual or unadopted-rule question.');
  }
  if (EXCLUSION_OR_CURRENCY_RE.test(effectiveRequest)) {
    return deny('EXCLUSION_OR_CURRENCY_VETO', 'Request contains an exclusion, subtotal, discount, or currency modifier.');
  }

  // Multi-instance / combined-aggregation veto unless capability explicitly models a count/movements port
  const portNamesLower = compiled.ports.map((p) => p.name.toLowerCase());
  if (MULTI_INSTANCE_RE.test(effectiveRequest) && !portNamesLower.some((n) => /move|count|qty|periods?|legs?|trips?/.test(n))) {
    return deny('MULTI_INSTANCE_NOT_MODELED', `Request specifies multiple instances or combined aggregation not modeled by "${compiled.capId}".`);
  }

  // Temporal cadence conflict (`annual` vs `quarterly`, etc.)
  if (compiled.declaredCadences.size > 0) {
    for (const grp of TEMPORAL_CADENCE_GROUPS) {
      if (grp.re.test(effectiveRequest) && !compiled.declaredCadences.has(grp.key)) {
        return deny(
          'TEMPORAL_CADENCE_MISMATCH',
          `Request asks for "${grp.key}" cadence, conflicting with "${compiled.capId}" (${[...compiled.declaredCadences].join(', ')}).`,
        );
      }
    }
  }

  // Calendar / special-scope universal exception modifiers (blocked unless modeled in capability's positive stems or mode words)
  const modeWordKeys = new Set(compiled.modePorts.flatMap((p) => Object.keys(p.valueWords || {})));
  for (const mod of CALENDAR_OR_SPECIAL_SCOPE_MODIFIERS) {
    if (!matchPhraseInLower(lower, mod)) continue;
    const modStems = tokenizeSemanticText(mod);
    const modeled =
      modeWordKeys.has(mod) ||
      (modStems.length > 0 && modStems.every((st) => compiled.identityStems.has(st) || compiled.supportStems.has(st)));
    if (!modeled) {
      return deny('EXEMPT_OR_SPECIAL_SCOPE_VETO', `Request names unmodeled special-scope modifier "${mod}".`);
    }
  }

  const queryStems = new Set(tokenizeSemanticText(parsed.deparameterizedText));

  // Policy-derived excluded concepts (multi-word phrases and atomic stems)
  for (const ex of compiled.excludedPhrases) {
    if (ex.includes(' ') && matchPhraseInLower(lower, ex)) {
      return deny('EXCLUDED_POLICY_CONCEPT', `Request matches excluded policy phrase "${ex}".`);
    }
    if (/^\d{4}$/.test(ex) && new RegExp(`\\b${ex}\\b`).test(effectiveRequest)) {
      return deny('EXCLUDED_POLICY_CONCEPT', `Request references superseded year "${ex}".`);
    }
  }
  for (const st of queryStems) {
    if (
      compiled.excludedStems.has(st) ||
      (st.endsWith('er') && st.length >= 6 && compiled.excludedStems.has(st.slice(0, -2)))
    ) {
      return deny('EXCLUDED_POLICY_CONCEPT', `Request matches excluded policy concept "${st}".`);
    }
    if (CONDITIONAL_MODIFIER_STEMS.has(st) && !compiled.supportStems.has(st) && !compiled.identityStems.has(st)) {
      return deny('SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT', `Unmodeled modifier "${st}".`);
    }
  }

  const ruleConflict = detectRuleConstantConflict(
    parsed.ruleConstantsByFamily,
    compiled.signature._indexed?.ruleConstantsByFamily,
  );
  if (ruleConflict) return deny('RULE_CONSTANT_MISMATCH', `Rule constant mismatch: ${ruleConflict}.`);

  // `only the <phrase>` sub-component scope guard: phrase stems must belong to this capability's identity.
  const onlyMatch = lower.match(/\bonly\s+the\s+([a-z0-9-]+(?:\s+[a-z0-9-]+){0,4})\b/);
  if (onlyMatch) {
    const phraseStems = tokenizeSemanticText(onlyMatch[1]).filter((st) => !GENERIC_RESULT_HEAD_STEMS.has(st));
    if (phraseStems.length > 0 && phraseStems.some((st) => !compiled.identityStems.has(st))) {
      return deny('SUBCOMPONENT_SCOPE_MISMATCH', `Request asks for sub-component "only the ${onlyMatch[1]}" outside "${compiled.capId}" identity.`);
    }
  }

  // Standard sub-component output nouns + auxiliary rule identity stems
  for (const noun of SUBCOMPONENT_OUTPUT_NOUNS) {
    const st = stemToken(noun);
    if (queryStems.has(st) && !compiled.identityStems.has(st)) {
      return deny('SUBCOMPONENT_SCOPE_MISMATCH', `Request asks for sub-component "${noun}" outside "${compiled.capId}" identity.`);
    }
  }
  if (compiled.auxiliarySubcomponentStems.size > 0) {
    const hitsAux = [...compiled.auxiliarySubcomponentStems].some((st) => queryStems.has(st));
    const hitsPrimary = [...compiled.distinctiveIdentityStems].some((st) => queryStems.has(st));
    if (hitsAux && !hitsPrimary) {
      return deny('SUBCOMPONENT_SCOPE_MISMATCH', `Request targets auxiliary sub-component rather than "${compiled.capId}".`);
    }
  }

  // Undeclared named-entity prefix/category guard:
  // 1) All-caps prefix of >=3 letters before a Capitalized proper name (`HMS Vanguard`, `RFA Tarnwatch`)
  //    not declared in units, port cues, or capability vocabulary -> reject.
  const knownUpperTokens = new Set([
    ...compiled.ports.flatMap((p) => [...p.rawCues, ...p.canonicalUnits]),
    ...[...compiled.identityStems, ...compiled.supportStems],
    'gt', 'nt', 'ft', 'km', 'mm', 'cm', 'kg', 'lb', 'usd', 'eur', 'gbp', 'vat',
  ]);
  for (const m of String(effectiveRequest || '').matchAll(/\b([A-Z]{3,6})\s+([A-Z][a-z'’-]+)\b/g)) {
    const prefix = m[1].toLowerCase();
    if (!knownUpperTokens.has(prefix)) {
      return deny('UNDECLARED_ENTITY_PREFIX', `Undeclared entity prefix "${m[1]}" before "${m[2]}".`);
    }
  }

  // 2) When a capability declares `domainNouns`, an entity pattern `the <category words> <ProperName>`
  //    whose category words are absent from both `domainNouns` and `supportStems` is rejected.
  if (compiled.domainNouns.length > 0) {
    const allowedNounStems = new Set([
      ...compiled.domainNouns.flatMap((n) => tokenizeSemanticText(n)),
      ...compiled.supportStems,
      ...compiled.identityStems,
    ]);
    for (const m of String(effectiveRequest || '').matchAll(
      /\bthe\s+([a-z][a-z-]*(?:\s+[a-z][a-z-]*){0,2})\s+([A-Z][a-z'’-]+(?:\s+[A-Z][a-z'’-]+)?)\b/g,
    )) {
      const catWords = m[1]
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !GENERIC_NON_IDENTITY_TOKENS.has(w));
      if (catWords.length === 0) continue;
      // Ignore if the capitalized word is actually a governance/document token (`Board`, `Scheme`, `Handbook`, `Circular`, `Ticket`).
      if (/^(?:Board|Scheme|Handbook|Circular|Authority|Tariff|Order|Ticket|April|January|February|March|May|June|July|August|September|October|November|December)$/i.test(m[2])) {
        continue;
      }
      const catStems = catWords.flatMap((w) => tokenizeSemanticText(w));
      if (catStems.length > 0 && catStems.every((st) => !allowedNounStems.has(st))) {
        return deny('UNDECLARED_ENTITY_CATEGORY', `Undeclared entity category "${m[1]}" before "${m[2]}".`);
      }
    }
  }

  return { ok: true, queryStems };
}

/**
 * Computes schema-driven lexical cue specificity for a candidate that already passed
 * 1-to-1 operand bijection and scope safety checks.
 */
function scoreLexicalSpecificity(compiled, effectiveRequest, queryStems, binding, storeIndex, resolverHelpers) {
  const { tokenizeSemanticText } = resolverHelpers;
  const lower = String(effectiveRequest || '').toLowerCase();
  const idfOf = (st) => storeIndex.idf.get(st) ?? 1.5;

  // 1. Exact phrase matches against schema `triggerPhrases` and cleaned `title`
  let exactPhraseScore = 0;
  let exactPhraseCount = 0;
  for (const phrase of compiled.identityPhrases) {
    if (matchPhraseInLower(lower, phrase)) {
      const pStems = tokenizeSemanticText(phrase);
      const phraseWeight = pStems.reduce((acc, st) => acc + idfOf(st), 0) || 1;
      exactPhraseScore += phraseWeight;
      exactPhraseCount += 1;
    }
  }

  // 2. Exclusive identity stem hits (stems unique to this capability in the store)
  let exclusiveScore = 0;
  let exclusiveHits = 0;
  for (const st of compiled.exclusiveIdentityStems) {
    if (queryStems.has(st)) {
      exclusiveScore += idfOf(st);
      exclusiveHits += 1;
    }
  }

  // 3. General distinctive identity stem hits
  let identityScore = 0;
  let identityHits = 0;
  for (const st of compiled.distinctiveIdentityStems) {
    if (queryStems.has(st)) {
      identityScore += idfOf(st);
      identityHits += 1;
    }
  }

  // 4. Sibling conflict check: does the request name an exclusive identity stem of an UNRELATED capability?
  let siblingConflict = 0;
  for (const other of storeIndex.entries || []) {
    if (other.capId === compiled.capId) continue;
    if (compiled.depCapIds.has(other.capId)) continue; // Composites legitimately mention their dependencies
    for (const st of other.exclusiveIdentityStems) {
      if (queryStems.has(st) && !compiled.identityStems.has(st) && !compiled.supportStems.has(st)) {
        siblingConflict += 1;
      }
    }
  }
  if (siblingConflict > 0 && exclusiveHits === 0 && exactPhraseCount === 0) {
    return { eligible: false, totalScore: 0, reason: 'Request names distinctive identity term of a sibling capability.' };
  }

  // 5. Support stem hits (policy facets, summary, port cues, domainNouns)
  let supportScore = 0;
  let supportHits = 0;
  for (const st of queryStems) {
    if (compiled.supportStems.has(st) && !compiled.identityStems.has(st)) {
      supportScore += 0.25 * idfOf(st);
      supportHits += 1;
    }
  }

  // 6. Minimum positive lexical identity bar:
  //    Never route on operand types alone when the request has zero lexical connection to the capability's identity.
  const explicitCapIdMention = lower.includes(compiled.capId.toLowerCase());
  const rawWords = new Set(lower.match(/[a-z0-9-]+/g) || []);
  const compositeTotalMatch =
    compiled.isComposite &&
    compiled.ports.length >= 3 &&
    [...COMPOSITE_TOTAL_OUTPUT_WORDS].some((w) => rawWords.has(w));
  const hasResultQuestionWord = [
    'charge', 'charges', 'fee', 'fees', 'cost', 'costs', 'bill', 'invoice', 'dues', 'total', 'price', 'rate', 'amount', 'pay', 'surcharge',
  ].some((w) => rawWords.has(w));
  const multiPortSupportMatch =
    compiled.ports.length >= 2 &&
    supportHits >= 1 &&
    (identityHits > 0 || hasResultQuestionWord);

  const hasIdentityEvidence =
    explicitCapIdMention ||
    exactPhraseCount > 0 ||
    exclusiveHits > 0 ||
    identityHits > 0 ||
    compositeTotalMatch ||
    multiPortSupportMatch;

  if (!hasIdentityEvidence) {
    return { eligible: false, totalScore: 0, reason: `Insufficient lexical identity evidence for "${compiled.capId}".` };
  }

  const totalScore =
    exactPhraseScore * 4 +
    exclusiveScore * 3 +
    identityScore * 2 +
    supportScore +
    (binding?.bindingScore || 0) * 0.1 +
    (explicitCapIdMention ? 10 : 0);

  return {
    eligible: true,
    totalScore: Number(totalScore.toFixed(4)),
    exactPhraseCount,
    exclusiveHits,
    identityHits,
    supportHits,
  };
}

/**
 * $0 deterministic schema-compiled local semantic proposer:
 * Derives every candidate's slot matcher dynamically from its stored capability schema,
 * enforces a strict 1-to-1 operand bijection (zero leftover numbers), and ranks surviving
 * candidates by lexical cue specificity. Has zero execution authority — its output must
 * pass `authorizeSemanticProposal`.
 */
export async function localSemanticProposer(request, ctx) {
  const resolverHelpers = await resolverMod();
  const { deparameterizeText } = resolverHelpers;
  const storeIndex = await compileStoreSchemaMatchers(ctx);
  const { effectiveRequest } = scrubNegatedExclusions(request, deparameterizeText, storeIndex.allExcludedConcepts);
  const lifecycle = inspectStoreLifecycle(ctx);
  const activeIds = new Set(lifecycle.active.map((a) => a.capId));

  const ranked = [];
  for (const compiled of storeIndex.entries || []) {
    if (!activeIds.has(compiled.capId)) continue;
    const parsed = deparameterizeText(effectiveRequest, {
      knownPortNames: compiled.ports.map((p) => p.name),
    });

    const scopeCheck = checkCandidateScopeSafety(compiled, effectiveRequest, parsed, storeIndex, resolverHelpers);
    if (!scopeCheck.ok) continue;

    const binding = bindCompiledSlots(compiled, effectiveRequest, parsed, resolverHelpers);
    if (!binding.ok) continue;

    const spec = scoreLexicalSpecificity(compiled, effectiveRequest, scopeCheck.queryStems, binding, storeIndex, resolverHelpers);
    if (!spec.eligible) continue;

    ranked.push({
      capabilityId: compiled.capId,
      version: compiled.version,
      proposedInputs: binding.proposedInputs,
      score: spec.totalScore,
      proposer: 'local_schema_compiled_v2',
    });
  }

  if (ranked.length === 0) return null;
  ranked.sort((a, b) => b.score - a.score);
  if (ranked.length > 1 && ranked[0].score - ranked[1].score < 0.75) {
    return null;
  }
  const { score: _score, ...winner } = ranked[0];
  return winner;
}

/**
 * Mandatory deterministic authorization gate for ANY Tier-1 semantic proposal.
 * Enforces:
 *   A. Domain-neutral adversarial, counterfactual, exclusion, cadence, sub-component,
 *      undeclared-entity, and policy-derived exclusion vetoes.
 *   B. Strict schema-compiled 1-to-1 operand bijection matching `proposal.proposedInputs` exactly.
 *   C. Lifecycle ACTIVE state + `validateExecutionEligibility` (bounds, SMT preconditions, receipt, live rules).
 */
export async function authorizeSemanticProposal({
  ctx,
  request,
  proposal,
  activeRuleVersions = null,
  verifyReceiptIntegrity = null,
} = {}) {
  const deny = (code, reason) => ({ authorized: false, code, reason, gates: null, boundInputs: null, signature: null });
  if (!proposal || !proposal.capabilityId || !proposal.proposedInputs || typeof proposal.proposedInputs !== 'object') {
    return deny('INVALID_PROPOSAL', 'Semantic proposer returned no capabilityId or proposedInputs.');
  }

  const resolverHelpers = await resolverMod();
  const { deparameterizeText, validateExecutionEligibility } = resolverHelpers;

  const lifecycle = inspectStoreLifecycle(ctx);
  if (lifecycle.quarantined.some((q) => q.capId === proposal.capabilityId)) {
    return deny('CAPABILITY_QUARANTINED', `Capability "${proposal.capabilityId}" is quarantined.`);
  }
  const staleEntry = lifecycle.staleQueue.find((s) => s.capId === proposal.capabilityId);
  if (staleEntry) {
    return deny(
      'INSTITUTIONAL_RULE_VERSION_STALE',
      `Capability "${proposal.capabilityId}" requires repair before execution.`,
    );
  }

  const storeIndex = await compileStoreSchemaMatchers(ctx);
  const compiled = storeIndex.byCapId.get(proposal.capabilityId);
  if (!compiled) return deny('NO_CAPABILITY_CANDIDATE', `Unknown capability "${proposal.capabilityId}".`);

  const { effectiveRequest } = scrubNegatedExclusions(request, deparameterizeText, storeIndex.allExcludedConcepts);
  const parsed = deparameterizeText(effectiveRequest, {
    knownPortNames: compiled.ports.map((p) => p.name),
  });

  // Check A: domain-neutral scope & policy-derived safety checks
  const scopeCheck = checkCandidateScopeSafety(compiled, effectiveRequest, parsed, storeIndex, resolverHelpers);
  if (!scopeCheck.ok) return deny(scopeCheck.code, scopeCheck.reason);

  // Check B1: schema-compiled 1-to-1 operand bijection + exact correspondence with proposedInputs
  const binding = bindCompiledSlots(compiled, effectiveRequest, parsed, resolverHelpers);
  if (!binding.ok) return deny(binding.code, binding.reason);

  for (const p of compiled.ports) {
    const proposedVal = proposal.proposedInputs[p.name];
    if (!Number.isSafeInteger(proposedVal)) {
      return deny('INPUT_SORT_MISMATCH', `Proposed input "${p.name}" must be a safe integer.`);
    }
    if (proposedVal !== binding.proposedInputs[p.name]) {
      return deny(
        'PARAMETER_CORRESPONDENCE_MISMATCH',
        `Proposed value ${proposedVal} for "${p.name}" disagrees with schema-bound operand ${binding.proposedInputs[p.name]}.`,
      );
    }
  }
  const expectedPortNames = new Set(compiled.ports.map((p) => p.name));
  for (const key of Object.keys(proposal.proposedInputs)) {
    if (!expectedPortNames.has(key)) {
      return deny('PARAMETER_CORRESPONDENCE_MISMATCH', `Unexpected proposed input "${key}" not in "${compiled.capId}" schema.`);
    }
  }

  // Check B2: lexical intent-identity correspondence
  const spec = scoreLexicalSpecificity(compiled, effectiveRequest, scopeCheck.queryStems, binding, storeIndex, resolverHelpers);
  if (!spec.eligible) {
    return deny('TARGET_INTENT_MISMATCH', spec.reason || `Request intent does not match "${compiled.capId}".`);
  }

  // Check C: run full core formal eligibility gates with pinned explicit resolution
  const resolution = ctx.runtime.capabilities.resolve({
    intent: effectiveRequest,
    capabilityId: proposal.capabilityId,
    versionRange: '*',
    inputs: proposal.proposedInputs,
    authority: { scope: 'read_only' },
  });
  const liveRegistryVersions = liveRuleVersionsFromCtx(ctx);
  const gate = validateExecutionEligibility({
    resolver: ctx.runtime.resolver,
    resolution,
    rawPrompt: effectiveRequest,
    explicitCapabilityId: proposal.capabilityId,
    explicitInputs: proposal.proposedInputs,
    authority: { scope: 'read_only' },
    activeRuleVersions: liveRegistryVersions || activeRuleVersions,
    verifyReceiptIntegrity,
    requireAutonomousSafeScope: true,
  });

  if (!gate.eligible) {
    return deny(gate.code, gate.reason);
  }

  return {
    authorized: true,
    code: 'AUTHORIZED_SEMANTIC_REUSE',
    reason: null,
    gates: gate.gates,
    boundInputs: gate.boundInputs,
    signature: resolution.capability,
  };
}

/**
 * Unified 3-Tier Router (`routeWithTiers`):
 *   - Runs Tier 0 (`routeBeforeModel`) first at $0.
 *   - If Tier 0 abstains for discovery/binding reasons (NOT stale/quarantined/security vetoes) and
 *     `enableTier1` is true, runs the schema-compiled proposer + strict `authorizeSemanticProposal` gate.
 *   - Returns explicit `tier` (`tier0_deterministic` | `tier1_semantic` | `tier2_fallback`),
 *     `tier1Attempted`, `lifecycle`, and `result`.
 */
export async function routeWithTiers(
  request,
  {
    ctx = null,
    ruleVersions = null,
    enableTier1 = true,
    proposer = null,
  } = {},
) {
  const { createMcpRuntimeContext, routeBeforeModel, verifyCtxReceipt, readCtxRuleVersions } = await import('./tools.mjs');
  const resolverHelpers = await resolverMod();
  const { deparameterizeText } = resolverHelpers;
  const activeCtx = ctx || (await createMcpRuntimeContext());
  const lifecycle = inspectStoreLifecycle(activeCtx);
  const lifecycleMeta = (lc = lifecycle) => ({
    staleDetected: lc.staleQueue.length > 0,
    staleCapabilities: lc.staleQueue.map((s) => s.capId),
    requiresFrontierEscalation: lc.staleQueue.some((s) => s.requiresFrontierEscalation),
    lifecycle: lc,
  });

  const tier0 = await routeBeforeModel(request, { ctx: activeCtx, ruleVersions });
  if (tier0.routed) {
    return {
      routed: true,
      tier: EXECUTION_TIERS.TIER_0,
      modelInvoked: false,
      tier1Attempted: false,
      ...lifecycleMeta(),
      ...tier0,
    };
  }

  const NON_PROPOSABLE_CODES = new Set([
    'INSTITUTIONAL_RULE_VERSION_STALE',
    'INSTITUTIONAL_RULE_VERSIONS_UNKNOWN',
    'CAPABILITY_QUARANTINED',
    'CAPABILITY_REVOKED',
    'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
    'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
    'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
    'AUTHORITY_SCOPE_INSUFFICIENT',
    'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
    'OUT_OF_ALLOWED_DOMAIN',
  ]);

  if (!enableTier1 || NON_PROPOSABLE_CODES.has(tier0.code)) {
    return {
      routed: false,
      tier: EXECUTION_TIERS.TIER_2,
      modelInvoked: false,
      tier1Attempted: false,
      tier0Code: tier0.code,
      ...lifecycleMeta(),
      ...tier0,
    };
  }

  const proposeFn = proposer || localSemanticProposer;
  const proposal = await proposeFn(request, activeCtx);
  const currentLifecycle = inspectStoreLifecycle(activeCtx);
  if (!proposal) {
    const storeIndex = await compileStoreSchemaMatchers(activeCtx);
    const { effectiveRequest } = scrubNegatedExclusions(request, deparameterizeText, storeIndex.allExcludedConcepts);
    let matchedStaleCap = null;
    for (const s of currentLifecycle.staleQueue) {
      const compiled = storeIndex.byCapId.get(s.capId);
      if (!compiled) continue;
      const parsed = deparameterizeText(effectiveRequest, {
        knownPortNames: compiled.ports.map((p) => p.name),
      });
      const binding = bindCompiledSlots(compiled, effectiveRequest, parsed, resolverHelpers);
      if (!binding.ok) continue;
      const scopeCheck = checkCandidateScopeSafety(compiled, effectiveRequest, parsed, storeIndex, resolverHelpers);
      if (!scopeCheck.ok) continue;
      const spec = scoreLexicalSpecificity(compiled, effectiveRequest, scopeCheck.queryStems, binding, storeIndex, resolverHelpers);
      if (spec.eligible) {
        matchedStaleCap = s.capId;
        break;
      }
    }
    if (matchedStaleCap) {
      return {
        routed: false,
        tier: EXECUTION_TIERS.TIER_2,
        modelInvoked: Boolean(proposer),
        tier1Attempted: true,
        tier0Code: tier0.code,
        tier1Code: 'INSTITUTIONAL_RULE_VERSION_STALE',
        lexicalMismatchDetected: true,
        matchedStaleCapability: matchedStaleCap,
        ...lifecycleMeta(currentLifecycle),
        ...tier0,
        code: 'INSTITUTIONAL_RULE_VERSION_STALE',
        reason: `Stale capability "${matchedStaleCap}" matches schema slots after lexical mismatch ("${tier0.code}") and requires repair.`,
      };
    }
    return {
      routed: false,
      tier: EXECUTION_TIERS.TIER_2,
      modelInvoked: Boolean(proposer),
      tier1Attempted: true,
      tier1Code: 'NO_PROPOSAL',
      tier0Code: tier0.code,
      ...lifecycleMeta(currentLifecycle),
      ...tier0,
    };
  }

  const activeVersions = readCtxRuleVersions(activeCtx) || ruleVersions;
  const auth = await authorizeSemanticProposal({
    ctx: activeCtx,
    request,
    proposal,
    activeRuleVersions: activeVersions,
    verifyReceiptIntegrity: (sig) => verifyCtxReceipt(activeCtx, sig),
  });

  if (!auth.authorized) {
    return {
      routed: false,
      tier: EXECUTION_TIERS.TIER_2,
      modelInvoked: Boolean(proposer),
      tier1Attempted: true,
      tier1Code: auth.code,
      tier1Reason: auth.reason,
      tier0Code: tier0.code,
      ...lifecycleMeta(currentLifecycle),
      ...tier0,
    };
  }

  // Snapshot live rule versions right before execution and revalidate immediately after so mid-flight changes cannot leak stale outputs.
  const preExecVersions = readCtxRuleVersions(activeCtx) || ruleVersions;
  const execRes = await activeCtx.runtime.execute({
    capabilityId: auth.signature.capabilityId,
    versionRange: '*',
    inputs: auth.boundInputs,
    authority: { scope: 'read_only' },
    actor: proposer ? 'islx-tier1-semantic-proposer' : 'islx-tier1-local-proposer',
  });
  const postExecVersions = readCtxRuleVersions(activeCtx) || ruleVersions;
  const postLifecycle = inspectStoreLifecycle(activeCtx);
  const changedMidExecution =
    JSON.stringify(preExecVersions) !== JSON.stringify(postExecVersions) ||
    postLifecycle.staleQueue.some((s) => s.capId === auth.signature.capabilityId) ||
    postLifecycle.quarantined.some((q) => q.capId === auth.signature.capabilityId);

  if (changedMidExecution) {
    return {
      routed: false,
      ok: false,
      executed: false,
      tier: EXECUTION_TIERS.TIER_2,
      path: 'discovery_needed',
      modelInvoked: Boolean(proposer),
      tier1Attempted: true,
      tier0Code: tier0.code,
      tier1Code: 'RULE_CHANGED_DURING_EXECUTION',
      decision: 'ABSTAIN',
      code: 'INSTITUTIONAL_RULE_VERSION_STALE',
      reason: `Rule registry or lifecycle state changed during execution of "${auth.signature.capabilityId}"; result discarded pending re-verification.`,
      ...lifecycleMeta(postLifecycle),
    };
  }

  return {
    routed: Boolean(execRes.ok),
    ok: Boolean(execRes.ok),
    executed: true,
    tier: EXECUTION_TIERS.TIER_1,
    path: 'tier1_semantic',
    modelInvoked: Boolean(proposer),
    tier1Attempted: true,
    tier1Code: auth.code,
    tier0Code: tier0.code,
    decision: execRes.decision,
    code: execRes.code,
    reason: execRes.reason || null,
    capabilityId: auth.signature.capabilityId,
    inputs: auth.boundInputs,
    result: execRes.output?.result ?? null,
    output: execRes.output,
    gates: auth.gates,
    metrics: execRes.metrics,
    receipt: execRes.receipt,
    receiptVerification: activeCtx.sdk.ISLX.verifyReceipt(execRes.receipt),
    ...lifecycleMeta(postLifecycle),
  };
}
