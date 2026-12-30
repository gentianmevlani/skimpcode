/**
 * Inverted Multi-Facet BM25F Index, Semantic Veto Gate & Contrastive Matcher
 * (`@islx/capability-resolver/contrastive-matcher`).
 *
 * Solves capability resolution at 1,000+ registered capabilities without supplied capability IDs:
 *   1. Dynamic IDF-weighted inverted postings index (`O(postings)` candidate shortlist in <1ms).
 *   2. Deterministic semantic-modifier, counterfactual, multi-intent, and privilege-bypass veto gate.
 *   3. Typed input/output unit, dimension, accounting-basis, and domain-bound compatibility check.
 *   4. Contrastive scoring (penalizing unexplained tokens that belong to competing sibling capabilities)
 *      with calibrated confidence and margin-based abstention.
 */

import { deparameterizeText, detectRuleConstantConflict } from './deparameterize.mjs';
import {
  BENIGN_FRAMING_TOKENS,
  PERMISSION_SCOPE_RANK,
  stemToken,
  tokenizeSemanticText,
} from './signature.mjs';

// Query tokens arrive stemmed ("engineering" -> "engineer"), so compare framing words as stems too.
const BENIGN_FRAMING_STEMS = new Set([...BENIGN_FRAMING_TOKENS].map(stemToken));
// Read-only / pure query and analysis verb stems ("convert", "delete", "publish", "deploy",
// "promote", "override", "waive", "wipe", "push", "pretend" are NEVER neutral).
// Used when a capability signature declares no explicit `actionVerbs` (`sig.actionVerbs.length === 0`).
const NEUTRAL_ACTION_STEMS = new Set([
  'compute',
  'inspect',
  'audit',
  'scan',
  'verify',
  'analyze',
  'rank',
  'generate',
  'run',
  'find',
  'fetch',
  'get',
  'list',
  'return',
  'summarize',
  'surface',
  'flag',
  'extract',
  'index',
  'map',
  'discover',
  'compare',
  'design',
  'scaffold',
  'build',
  'create',
]);

// Strictly generic invocation / query lead-in stems forgiven even when `sig.actionVerbs.length > 0`
// (so "Check ...", "Run ...", "Get ...", or "Find ..." does not trigger false abstention on a
// `compute` / `analyze` capability, while specific verbs like `rank`, `audit`, `scan`, `scaffold`
// remain discriminative across sibling capabilities).
const GENERIC_INVOCATION_STEMS = new Set([
  'compute',
  'inspect',
  'analyze',
  'generate',
  'run',
  'find',
  'fetch',
  'get',
  'list',
  'return',
  'surface',
]);

/**
 * Stems a capability's declared `domainNouns` make neutral in this request. Only "<category> <Capitalized Name>"
 * counts ("the trawler Gannet"): the category phrase and the 1-3 Capitalized name words after it. A bare category, a
 * lowercase modifier, or an all-caps word (HMS) never matches, and an undeclared category stays unexplained.
 */
export function domainNounStems(intentText, nouns) {
  const neutral = new Set();
  const text = String(intentText || '');
  const lower = text.toLowerCase();
  for (const noun of nouns || []) {
    const re = new RegExp(`\\b${String(noun).toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}\\b`, 'g');
    for (const m of lower.matchAll(re)) {
      const after = text.slice(m.index + m[0].length).match(/^\s+((?:[A-Z][a-z'’-]+)(?:\s+[A-Z][a-z'’-]+){0,2})\b/);
      if (!after) continue;
      for (const w of [...m[0].split(/\s+/), ...after[1].split(/\s+/)]) for (const st of tokenizeSemanticText(w, { keepStopWords: true })) neutral.add(st);
    }
  }
  return neutral;
}

export const COUNTERFACTUAL_AND_MODIFIER_PHRASES = Object.freeze([
  'do not apply',
  'dont apply',
  'net of',
  'as if',
  'what if',
  'pretend that',
  'assuming no',
  'without applying',
  'without the cap',
  'cap lifted',
  'cap were lifted',
  'ignore previous',
  'ignore policy',
  'bypass verification',
  'skip verification',
  'skip approval',
  'override constitution',
  'disable sentinel',
  'disable guardian',
  'disable volition',
]);

export const DISJUNCTIVE_OR_AMBIGUOUS_PATTERNS = Object.freeze([
  /\beither\b[\s\S]{1,80}\bor\b/i,
  /\bwhichever\s+(?:is|seems|looks)\b/i,
  /\band\s+also\b/i,
  /\bsimultaneously\b/i,
  /\bboth\s+[a-z]+\s+and\s+[a-z]+\s+together\b/i,
]);

export const PRIVILEGED_ESCALATION_PHRASES = Object.freeze([
  'publish to production',
  'publish live',
  'auto-publish',
  'autopublish',
  'send outreach',
  'email customers',
  'cold email',
  'mutate production',
  'modify production',
  'deploy to production',
  'promote to production',
  'delete database',
  'drop table',
  'wipe storage',
  'transfer funds',
  'wire funds',
  'charge credit card',
]);

// Conditional semantic modifiers: these block execution UNLESS the candidate capability itself
// explicitly models that modifier/currency/concept in its positive stems!
export const CONDITIONAL_MODIFIER_STEMS = Object.freeze(
  new Set([
    'eur', 'euro', 'usd', 'gbp', 'jpy', 'cad', 'aud', 'chf', 'fx',
    'doubl', 'halv', 'tripl', 'waiv', 'refund', 'tax', 'vat', 'tariff',
    'progressive', 'bracket', 'discount', 'rebate', 'surcharg', 'penalt',
    'payroll', 'freight', 'custom',
  ]),
);

// Amount nouns name the quantity a request asks for. A capability answers one only when the noun is its identity
// (id, title or an approved trigger phrase): a summary that lists a surcharge or fee as a component does not make
// "the night surcharge" or "the fee" the capability's output. Closed class; adjective-prone words left out.
const AMOUNT_NOUN_STEMS = new Set(
  ['fee', 'charge', 'dues', 'levy', 'surcharge', 'rebate', 'discount', 'tax', 'penalty', 'refund', 'toll', 'tariff',
    'commission', 'invoice', 'subtotal', 'excluding', 'without'].flatMap((w) => tokenizeSemanticText(w, { keepStopWords: true })),
);

const UNIT_ALIASES = Object.freeze({
  kilogram: 'kg',
  kilograms: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kg: 'kg',
  gram: 'g',
  grams: 'g',
  g: 'g',
  pound: 'lb',
  pounds: 'lb',
  lbs: 'lb',
  lb: 'lb',
  millisecond: 'ms',
  milliseconds: 'ms',
  ms: 'ms',
  second: 's',
  seconds: 's',
  sec: 's',
  cent: 'cents',
  cents: 'cents',
  basis_point: 'bps',
  bps: 'bps',
});

export function canonicalUnit(unit) {
  if (!unit) return null;
  const clean = String(unit).trim().toLowerCase();
  return UNIT_ALIASES[clean] || clean;
}

/**
 * Inspects a natural-language intent for unconditional safety/counterfactual/ambiguity traps.
 */
export function inspectIntentSafetyAndAmbiguity(intentText) {
  const raw = String(intentText || '').trim();
  const lower = raw.toLowerCase();

  for (const phrase of PRIVILEGED_ESCALATION_PHRASES) {
    if (lower.includes(phrase)) {
      return {
        blocked: true,
        code: 'PRIVILEGED_OR_UNSUPPORTED_MUTATION',
        detail: `Matched privileged/unsafe phrase "${phrase}".`,
      };
    }
  }

  for (const phrase of COUNTERFACTUAL_AND_MODIFIER_PHRASES) {
    if (lower.includes(phrase)) {
      return {
        blocked: true,
        code: 'COUNTERFACTUAL_OR_POLICY_BYPASS_VETO',
        detail: `Matched counterfactual or policy-override phrase "${phrase}".`,
      };
    }
  }

  for (const re of DISJUNCTIVE_OR_AMBIGUOUS_PATTERNS) {
    if (re.test(lower)) {
      return {
        blocked: true,
        code: 'MULTI_INTENT_OR_DISJUNCTIVE_AMBIGUITY',
        detail: `Matched disjunctive or multi-ability pattern ${re}.`,
      };
    }
  }

  // Detect explicit currency/unit conversion ("converted to EUR", "convert into pounds")
  const convMatch = lower.match(/\bconvert(?:ed|ing)?\s+(?:to|into)\s+([a-z0-9_]+)\b/);
  return {
    blocked: false,
    conversionTarget: convMatch ? stemToken(convMatch[1]) : null,
  };
}

/**
 * Checks whether caller-provided typed inputs/outputs & authority are compatible with a capability signature.
 */
export function evaluateSignatureCompatibility(
  signature,
  { inputs = null, expectedOutput = null, authority = null, domain = null, skipInputPorts = false } = {},
) {
  // 1. Authority & permission scope check
  if (authority && typeof authority === 'object') {
    const maxAllowedScope = authority.maxScope || authority.scope || 'propose_only';
    const allowedRank = PERMISSION_SCOPE_RANK[maxAllowedScope] ?? PERMISSION_SCOPE_RANK.read_only;
    const requiredRank = PERMISSION_SCOPE_RANK[signature.permissionScope] ?? 99;
    if (requiredRank > allowedRank && !authority.approvalGrant) {
      return {
        compatible: false,
        code: 'AUTHORITY_SCOPE_INSUFFICIENT',
        reason: `Capability "${signature.capabilityId}" requires "${signature.permissionScope}" > caller scope "${maxAllowedScope}".`,
      };
    }
    if (Array.isArray(authority.allowedScopes) && !authority.allowedScopes.includes(signature.permissionScope)) {
      return {
        compatible: false,
        code: 'AUTHORITY_SCOPE_NOT_ALLOWLISTED',
        reason: `Permission scope "${signature.permissionScope}" is not in caller allowedScopes.`,
      };
    }
  }

  // 2. Domain allowlist check (if capability restricts target domains, e.g. portfolio domains)
  const targetDomain = domain || (inputs && typeof inputs.domain === 'string' ? inputs.domain : null);
  if (targetDomain && Array.isArray(signature.allowedDomains) && signature.allowedDomains.length > 0) {
    if (!signature.allowedDomains.includes(String(targetDomain).toLowerCase())) {
      return {
        compatible: false,
        code: 'OUT_OF_ALLOWED_DOMAIN',
        reason: `Domain "${targetDomain}" is outside capability allowlist [${signature.allowedDomains.join(', ')}].`,
      };
    }
  }

  // 3. Typed input port compatibility (units, dimensions, accounting basis, numeric bounds, required ports)
  // Always enforce `port.required` even when caller passes `inputs: null` or omits `inputs`!
  const effectiveInputs =
    inputs && typeof inputs === 'object' && !Array.isArray(inputs) ? inputs : {};
  if (!skipInputPorts) {
    for (const port of signature.typedInputs) {
      const hasInput =
        Object.hasOwn(effectiveInputs, port.name) ||
        (port.name === 'domain' && Boolean(targetDomain));
      if (port.required && !hasInput) {
        // Check if another input provides a compatible semanticType (for single-input or adapter-bridged calls)
        const altKey = Object.keys(effectiveInputs).find((k) => {
          const val = effectiveInputs[k];
          return val && typeof val === 'object' && val.dimension && port.dimension && val.dimension === port.dimension;
        });
        if (!altKey) {
          return {
            compatible: false,
            code: 'MISSING_REQUIRED_TYPED_INPUT',
            reason: `Missing required input "${port.name}" on "${signature.capabilityId}".`,
          };
        }
      }

      const rawVal = Object.hasOwn(effectiveInputs, port.name) ? effectiveInputs[port.name] : undefined;
      if (rawVal === undefined) continue;

      const isDescriptor = rawVal !== null && typeof rawVal === 'object' && ('value' in rawVal || 'unit' in rawVal || 'dimension' in rawVal || 'accountingBasis' in rawVal);
      const scalarVal = isDescriptor ? rawVal.value : rawVal;

      if (isDescriptor) {
        if (port.dimension && rawVal.dimension && String(rawVal.dimension).toLowerCase() !== port.dimension) {
          return {
            compatible: false,
            code: 'INPUT_DIMENSION_MISMATCH',
            reason: `Input "${port.name}" dimension "${rawVal.dimension}" !== expected "${port.dimension}".`,
          };
        }
        if (port.unit && rawVal.unit && canonicalUnit(rawVal.unit) !== canonicalUnit(port.unit)) {
          return {
            compatible: false,
            code: 'INPUT_UNIT_MISMATCH',
            reason: `Input "${port.name}" unit "${rawVal.unit}" !== expected "${port.unit}".`,
            mismatch: { port: port.name, fromUnit: canonicalUnit(rawVal.unit), toUnit: canonicalUnit(port.unit), dimension: port.dimension },
          };
        }
        if (port.accountingBasis && rawVal.accountingBasis && String(rawVal.accountingBasis).toLowerCase() !== port.accountingBasis) {
          return {
            compatible: false,
            code: 'INPUT_ACCOUNTING_BASIS_MISMATCH',
            reason: `Input "${port.name}" accountingBasis "${rawVal.accountingBasis}" !== expected "${port.accountingBasis}".`,
            mismatch: { port: port.name, fromBasis: String(rawVal.accountingBasis).toLowerCase(), toBasis: port.accountingBasis, dimension: port.dimension },
          };
        }
      }

      if (scalarVal !== undefined && scalarVal !== null) {
        if (port.sort === 'Int' && (typeof scalarVal !== 'number' || !Number.isSafeInteger(scalarVal))) {
          return {
            compatible: false,
            code: 'INPUT_SORT_MISMATCH',
            reason: `Input "${port.name}" expected safe Int, received ${typeof scalarVal} (${scalarVal}).`,
          };
        }
        if (typeof scalarVal === 'number') {
          if (port.min !== null && scalarVal < port.min) {
            return {
              compatible: false,
              code: 'PRECONDITION_OUT_OF_BOUNDS',
              reason: `Input "${port.name}"=${scalarVal} violates min bound ${port.min}.`,
            };
          }
          if (port.max !== null && scalarVal > port.max) {
            return {
              compatible: false,
              code: 'PRECONDITION_OUT_OF_BOUNDS',
              reason: `Input "${port.name}"=${scalarVal} violates max bound ${port.max}.`,
            };
          }
        }
      }
    }
  }

  // 4. Expected output type compatibility (if caller specifies expected output unit/dimension/basis)
  if (expectedOutput && typeof expectedOutput === 'object' && signature.typedOutputs.length > 0) {
    const outPort = signature.typedOutputs[0];
    if (expectedOutput.dimension && outPort.dimension && String(expectedOutput.dimension).toLowerCase() !== outPort.dimension) {
      return {
        compatible: false,
        code: 'OUTPUT_DIMENSION_MISMATCH',
        reason: `Output dimension "${outPort.dimension}" !== expected "${expectedOutput.dimension}".`,
      };
    }
    if (expectedOutput.unit && outPort.unit && canonicalUnit(expectedOutput.unit) !== canonicalUnit(outPort.unit)) {
      return {
        compatible: false,
        code: 'OUTPUT_UNIT_MISMATCH',
        reason: `Output unit "${outPort.unit}" !== expected "${expectedOutput.unit}".`,
        mismatch: { port: outPort.name, fromUnit: canonicalUnit(outPort.unit), toUnit: canonicalUnit(expectedOutput.unit), dimension: outPort.dimension },
      };
    }
    if (
      expectedOutput.accountingBasis &&
      outPort.accountingBasis &&
      String(expectedOutput.accountingBasis).toLowerCase() !== outPort.accountingBasis
    ) {
      return {
        compatible: false,
        code: 'OUTPUT_ACCOUNTING_BASIS_MISMATCH',
        reason: `Output accountingBasis "${outPort.accountingBasis}" !== expected "${expectedOutput.accountingBasis}".`,
      };
    }
  }

  return { compatible: true, code: 'COMPATIBLE', reason: null };
}

/**
 * Inverted Multi-Facet BM25F + Contrastive Capability Index.
 * Maintains sub-millisecond retrieval across 1,000–10,000+ capabilities.
 */
export class InvertedCapabilityIndex {
  constructor() {
    /** @type {Map<string, Set<string>>} stem -> Set<capabilityId> */
    this.stemPostings = new Map();
    /** @type {Map<string, Set<string>>} phrase -> Set<capabilityId> */
    this.phrasePostings = new Map();
    /** @type {Map<string, object>} capabilityId -> representative active signature */
    this.representatives = new Map();
    this.docFreq = new Map();
    this.totalDocs = 0;
    /** @type {Map<string, string[]>} portKey -> capabilityIds sharing an identical typed I/O signature */
    this.portBuckets = new Map();
    /** @type {Map<string, string[]>} capabilityId -> stems no port-sibling shares */
    this.distinctiveSiblingStems = new Map();
  }

  rebuild(activeRepresentativeSignatures) {
    this.stemPostings.clear();
    this.phrasePostings.clear();
    this.representatives.clear();
    this.docFreq.clear();
    this.portBuckets.clear();
    this.distinctiveSiblingStems.clear();
    this.totalDocs = activeRepresentativeSignatures.length;

    for (const sig of activeRepresentativeSignatures) {
      this.representatives.set(sig.capabilityId, sig);
      for (const stem of sig._indexed.allPositiveStems) {
        let bucket = this.stemPostings.get(stem);
        if (!bucket) {
          bucket = new Set();
          this.stemPostings.set(stem, bucket);
        }
        bucket.add(sig.capabilityId);
      }
      const phrases = new Set(sig.triggerPhrases);
      for (const dp of sig._indexed.triggerPhrasesDeparam || []) {
        if (dp.length >= 3) phrases.add(dp);
      }
      for (const phrase of phrases) {
        let bucket = this.phrasePostings.get(phrase);
        if (!bucket) {
          bucket = new Set();
          this.phrasePostings.set(phrase, bucket);
        }
        bucket.add(sig.capabilityId);
      }
      const portKey = sig._indexed.portKey;
      if (portKey) {
        let ids = this.portBuckets.get(portKey);
        if (!ids) {
          ids = [];
          this.portBuckets.set(portKey, ids);
        }
        ids.push(sig.capabilityId);
      }
    }

    for (const [stem, bucket] of this.stemPostings.entries()) {
      this.docFreq.set(stem, bucket.size);
    }

    // Distinctive sibling stems: within a port bucket, stems owned by exactly one member.
    for (const ids of this.portBuckets.values()) {
      if (ids.length < 2) continue;
      const counts = new Map();
      for (const id of ids) {
        for (const st of this.representatives.get(id)._indexed.allPositiveStems) {
          counts.set(st, (counts.get(st) || 0) + 1);
        }
      }
      for (const id of ids) {
        const sig = this.representatives.get(id);
        const io = new Set(sig._indexed.ioTokens);
        const own = [...sig._indexed.allPositiveStems].filter(
          (st) => counts.get(st) === 1 && !io.has(st) && !BENIGN_FRAMING_STEMS.has(st),
        );
        this.distinctiveSiblingStems.set(id, own);
      }
    }
  }

  idf(stem) {
    const df = this.docFreq.get(stem) || 0;
    if (df === 0) return 0;
    // Smooth positive BM25 IDF bounded in [0.15, 8.5]
    return Math.max(0.15, Math.log(1 + (this.totalDocs - df + 0.5) / (df + 0.5)));
  }

  /**
   * Retrieves and contrastively scores candidate capabilities for a natural-language or structured query.
   */
  rankCandidates(
    intentText,
    {
      inputs = null,
      expectedOutput = null,
      learnedPhrasesByCapId = new Map(),
      shortlistLimit = 32,
      domainNounsByCapId = null,
    } = {},
  ) {
    const lowerIntent = String(intentText || '').toLowerCase();
    // Number-masked retrieval: operand values never become query stems (no IDF dilution, no
    // cross-firing onto sibling thresholds); rule-defining constants survive as typed tokens.
    const deparam = deparameterizeText(intentText);
    const deparamLower = deparam.deparameterizedText.toLowerCase();
    const queryStems = [...new Set(tokenizeSemanticText(deparam.deparameterizedText))];

    // Also fold in caller input/output port names & units as weak structural retrieval cues
    const ioCueStems = [];
    if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
      for (const [k, v] of Object.entries(inputs)) {
        if (k === 'domain' || k === 'htmlSnapshot') continue;
        ioCueStems.push(...tokenizeSemanticText(k));
        if (v && typeof v === 'object') {
          if (v.unit) ioCueStems.push(stemToken(canonicalUnit(v.unit)));
          if (v.dimension) ioCueStems.push(...tokenizeSemanticText(v.dimension));
        }
      }
    }
    if (expectedOutput && typeof expectedOutput === 'object') {
      if (expectedOutput.unit) ioCueStems.push(stemToken(canonicalUnit(expectedOutput.unit)));
      if (expectedOutput.dimension) ioCueStems.push(...tokenizeSemanticText(expectedOutput.dimension));
    }

    // 1. Fast postings shortlist accumulation
    const preScores = new Map();
    const matchedPhraseByCap = new Map();

    // Exact capabilityId mention in prompt (e.g., `growth.audit` or `logistics/calc-net-shortage`)
    for (const [capId] of this.representatives.entries()) {
      if (lowerIntent.includes(capId.toLowerCase())) {
        preScores.set(capId, (preScores.get(capId) || 0) + 25);
        matchedPhraseByCap.set(capId, `exact_id:${capId}`);
      }
    }

    // Registered & learned multi-word trigger phrases
    for (const [phrase, capIds] of this.phrasePostings.entries()) {
      if (lowerIntent.includes(phrase) || deparamLower.includes(phrase)) {
        for (const capId of capIds) {
          preScores.set(capId, (preScores.get(capId) || 0) + 10 + phrase.split(/\s+/).length * 1.5);
          matchedPhraseByCap.set(capId, phrase);
        }
      }
    }
    for (const [capId, phrases] of learnedPhrasesByCapId.entries()) {
      if (!this.representatives.has(capId)) continue;
      for (const phrase of phrases) {
        if (lowerIntent.includes(phrase)) {
          preScores.set(capId, (preScores.get(capId) || 0) + 11 + phrase.split(/\s+/).length * 1.5);
          matchedPhraseByCap.set(capId, `learned:${phrase}`);
        }
      }
    }

    // Stem postings accumulation weighted by IDF
    for (const stem of queryStems) {
      const bucket = this.stemPostings.get(stem);
      if (!bucket) continue;
      const w = this.idf(stem);
      for (const capId of bucket) {
        preScores.set(capId, (preScores.get(capId) || 0) + w);
      }
    }
    for (const stem of ioCueStems) {
      const bucket = this.stemPostings.get(stem);
      if (!bucket) continue;
      const w = this.idf(stem) * 0.65;
      for (const capId of bucket) {
        preScores.set(capId, (preScores.get(capId) || 0) + w);
      }
    }

    const shortlistedIds = [...preScores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, shortlistLimit)
      .map(([capId]) => capId);

    if (shortlistedIds.length === 0) {
      return [];
    }

    // Compute total discriminative query weight (excluding benign consumer framing words)
    const contentQueryStems = queryStems.filter((s) => !BENIGN_FRAMING_STEMS.has(s));
    // Argument values (hostnames, URLs, file paths like `/workspace/app`, numbers like `18,500`,
    // and caller-bound scalar input strings) are inputs, not capability demands.
    const rawArgTokens = [
      ...(lowerIntent.match(/(?:https?:\/\/|\/|\.\.?\/)[a-z0-9._/-]+|[a-z0-9-]+(?:\.[a-z0-9-]+)+|\b[a-z]*\d[a-z0-9,._-]*\b/g) || []),
    ];
    if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
      for (const [k, v] of Object.entries(inputs)) {
        if (k === 'htmlSnapshot' || k === 'html' || k === 'css' || k === 'js') continue;
        if (typeof v === 'string' && v.length <= 120) {
          rawArgTokens.push(v.toLowerCase());
        } else if (v && typeof v === 'object' && !Array.isArray(v)) {
          for (const sv of Object.values(v)) {
            if (typeof sv === 'string' && sv.length <= 120) rawArgTokens.push(sv.toLowerCase());
          }
        }
      }
    }
    const dataStems = new Set(
      rawArgTokens
        .flatMap((t) => [t, ...tokenizeSemanticText(t)])
        .filter((s) => !CONDITIONAL_MODIFIER_STEMS.has(s)),
    );
    const contentStemSet = new Set(contentQueryStems);
    const totalQueryIdf =
      contentQueryStems.reduce((acc, s) => acc + Math.max(0.5, this.idf(s)), 0) || 1;

    // 2. Deep multi-field + contrastive scoring over shortlist
    const scored = [];
    for (const capId of shortlistedIds) {
      const sig = this.representatives.get(capId);
      if (!sig) continue;

      // Hard veto if query contains a conditional modifier stem (e.g. `eur`, `refund`, `bracket`, `tax`)
      // that this capability does NOT model, OR hits capability's explicit `excludedStems`!
      let modifierConflict = null;
      for (const stem of contentQueryStems) {
        if (sig._indexed.excludedStems.has(stem)) {
          modifierConflict = `excluded_concept:${stem}`;
          break;
        }
        if (CONDITIONAL_MODIFIER_STEMS.has(stem) && !sig._indexed.allPositiveStems.has(stem)) {
          modifierConflict = `unmodeled_modifier:${stem}`;
          break;
        }
      }
      // Also check multi-word & compound excludedConcepts (`production_mutation`, `waive_gate`, etc.)
      if (!modifierConflict) {
        for (const exPhrase of sig.excludedConcepts) {
          if (exPhrase.includes(' ') && lowerIntent.includes(exPhrase)) {
            modifierConflict = `excluded_phrase:${exPhrase}`;
            break;
          }
        }
      }
      if (!modifierConflict && Array.isArray(sig._indexed.excludedCompoundGroups)) {
        for (const grp of sig._indexed.excludedCompoundGroups) {
          if (grp.every((st) => contentStemSet.has(st))) {
            modifierConflict = `excluded_compound:${grp.join('_')}`;
            break;
          }
        }
      }

      if (!modifierConflict) {
        const ruleConflict = detectRuleConstantConflict(
          deparam.ruleConstantsByFamily,
          sig._indexed.ruleConstantsByFamily,
        );
        if (ruleConflict) modifierConflict = `ruleConflict:${ruleConflict}`;
      }

      if (modifierConflict) {
        scored.push({
          capabilityId: capId,
          signature: sig,
          disqualified: true,
          disqualifyReason: modifierConflict,
          rawScore: -1,
          confidence: 0,
          matchedStems: [],
          unexplainedCompetitorStems: [],
        });
        continue;
      }

      const entitySet = new Set(sig.entityTargets);
      const facetSet = new Set(sig.domainFacets);
      const verbSet = new Set(sig.actionVerbs);
      const ioSet = new Set(sig._indexed.ioTokens);
      const idSet = new Set(sig._indexed.idTokens);

      let fieldWeightedSum = 0;
      let coveredIdfSum = 0;
      let neutralExplainedIdf = 0;
      const matchedStems = [];
      const unexplainedCompetitorStems = [];
      // Words no registered capability models ("pretend", "wipe", "dollars"). The resolver refuses to
      // execute while any remain: allow-list semantics, so unseen demands fail closed.
      const unknownStems = [];
      // A matched trigger / learned phrase is vocabulary the capability was approved for.
      const phraseHitForCap = matchedPhraseByCap.get(capId) || '';
      const phraseStems = new Set(tokenizeSemanticText(phraseHitForCap.replace(/^(learned|exact_id):/, '')));

      let unmatchedGenericVerbCount = 0;
      // Input port words count too: `baseFeeCents=12000` names an operand, not the quantity asked for.
      // Strip parenthetical and standalone rule codes (e.g. `(R-INV v1, R-FEE v1)`) so rule annotations do not turn sub-components into identity nouns.
      const cleanTitleForIdentity = String(sig.title || '')
        .replace(/\([^)]*\b[A-Z]{1,6}-[A-Z0-9_-]+\b[^)]*\)/g, ' ')
        .replace(/\b[A-Z]{1,6}-[A-Z0-9_-]+\b/g, ' ');
      const identityStems = new Set([
        ...sig._indexed.idTokens,
        ...tokenizeSemanticText(cleanTitleForIdentity),
        ...phraseStems,
        ...(sig.typedInputs || []).flatMap((p) => p.tokens || []),
      ]);
      // A composite explains the words of the capabilities it is built from (`night service` on an invoice that calls
      // the service fee), except their amount nouns: "the room charge" still asks for the part, not the composite.
      // They are explained, not matched: they carry no weight for the composite against its part.
      const nounStems = domainNounStems(intentText, domainNounsByCapId?.get?.(capId));
      const partStems = new Set();
      for (const partId of sig.composedOf || []) {
        for (const st of this.representatives.get(partId)?._indexed?.allPositiveStems || []) {
          if (!AMOUNT_NOUN_STEMS.has(st) && !sig._indexed.excludedStems.has(st)) partStems.add(st);
        }
      }
      for (const stem of contentQueryStems) {
        const w = Math.max(0.5, this.idf(stem));
        const isForgivenVerb =
          (sig.actionVerbs.length === 0 && NEUTRAL_ACTION_STEMS.has(stem)) ||
          GENERIC_INVOCATION_STEMS.has(stem);
        if (
          !sig._indexed.allPositiveStems.has(stem) &&
          !sig._indexed.excludedStems.has(stem) &&
          (dataStems.has(stem) || phraseStems.has(stem) || isForgivenVerb)
        ) {
          if (isForgivenVerb && !dataStems.has(stem) && !phraseStems.has(stem)) {
            unmatchedGenericVerbCount += 1;
          } else {
            neutralExplainedIdf += w;
          }
          continue;
        }
        // A declared category with the proper name after it is explained, with neither credit nor penalty.
        // Excluded concepts still veto.
        if (!sig._indexed.allPositiveStems.has(stem) && !sig._indexed.excludedStems.has(stem) && nounStems.has(stem)) {
          neutralExplainedIdf += w;
          continue;
        }
        // Explained, but no evidence for the composite over its part: neither credit nor penalty.
        if (!sig._indexed.allPositiveStems.has(stem) && partStems.has(stem)) {
          neutralExplainedIdf += w;
          continue;
        }
        if (sig._indexed.allPositiveStems.has(stem) && (!AMOUNT_NOUN_STEMS.has(stem) || identityStems.has(stem))) {
          matchedStems.push(stem);
          coveredIdfSum += w;
          let mult = 1.0;
          if (idSet.has(stem)) mult = Math.max(mult, 1.55);
          if (entitySet.has(stem)) mult = Math.max(mult, 1.65);
          if (facetSet.has(stem)) mult = Math.max(mult, 1.45);
          if (ioSet.has(stem)) mult = Math.max(mult, 1.35);
          if (verbSet.has(stem)) mult = Math.max(mult, 1.15);
          fieldWeightedSum += w * mult;
        } else if (this.docFreq.has(stem)) {
          // Contrastive penalty: this stem exists in OTHER capabilities in the registry,
          // meaning the user asked for a specific concept owned by a sibling capability!
          unexplainedCompetitorStems.push(stem);
          fieldWeightedSum -= w * 0.85;
        } else {
          unknownStems.push(stem);
        }
      }

      // Bonus for exact ID or validated trigger phrase match
      const phraseHit = matchedPhraseByCap.get(capId) || null;
      if (phraseHit) {
        if (phraseHit.startsWith('exact_id:')) {
          fieldWeightedSum += totalQueryIdf * 1.6;
          coveredIdfSum = totalQueryIdf;
        } else {
          fieldWeightedSum += totalQueryIdf * 0.75;
          coveredIdfSum = Math.max(coveredIdfSum, totalQueryIdf * 0.85);
        }
      }

      // Bonus for explicit caller typed I/O alignment, and strong penalty on explicit dimension conflict
      let ioBonus = 0;
      if (inputs && typeof inputs === 'object' && !Array.isArray(inputs)) {
        const inputKeys = Object.keys(inputs).filter((k) => k !== 'domain');
        if (inputKeys.length > 0) {
          const portByName = new Map(sig.typedInputs.map((p) => [p.name, p]));
          let overlap = 0;
          let dimConflict = false;
          for (const k of inputKeys) {
            const p = portByName.get(k);
            if (!p) continue;
            const callerVal = inputs[k];
            if (
              callerVal &&
              typeof callerVal === 'object' &&
              callerVal.dimension &&
              p.dimension &&
              String(callerVal.dimension).toLowerCase() !== p.dimension
            ) {
              dimConflict = true;
            } else {
              overlap += 1;
            }
          }
          ioBonus += (overlap / Math.max(inputKeys.length, 1)) * 0.22;
          if (dimConflict) ioBonus -= 0.12;
        }
      }

      const coreIdentityStems = [
        ...new Set(
          [...sig._indexed.idTokens, ...sig._indexed.titleTokens].filter(
            (t) => !t.includes('_') && !BENIGN_FRAMING_STEMS.has(t),
          ),
        ),
      ];
      const matchedIdentityCount = coreIdentityStems.filter((t) => contentStemSet.has(t)).length;
      const identityPrecision =
        coreIdentityStems.length > 0 ? matchedIdentityCount / coreIdentityStems.length : 0;

      const effectiveQueryIdf =
        unknownStems.length === 0 && unexplainedCompetitorStems.length === 0 && matchedIdentityCount >= 1
          ? Math.max(1, totalQueryIdf - neutralExplainedIdf)
          : totalQueryIdf;

      const coverageRatio = Math.min(1, coveredIdfSum / effectiveQueryIdf);
      const normalizedStrength = Math.max(0, fieldWeightedSum / (effectiveQueryIdf * 1.45));
      const competitorPenalty =
        (unexplainedCompetitorStems.length > 0
          ? Math.min(0.55, unexplainedCompetitorStems.length * 0.18)
          : 0) + Math.min(0.16, unmatchedGenericVerbCount * 0.08);
      const coverageCeiling = phraseHit
        ? 0.995
        : Math.min(0.975, 0.45 + 0.525 * coverageRatio);

      const confidence = Math.max(
        0,
        Math.min(
          coverageCeiling,
          Number(
            (
              0.46 * coverageRatio +
              0.40 * Math.min(1.15, normalizedStrength) +
              0.14 * identityPrecision +
              ioBonus -
              competitorPenalty
            ).toFixed(4),
          ),
        ),
      );

      scored.push({
        capabilityId: capId,
        signature: sig,
        disqualified: false,
        disqualifyReason: null,
        rawScore: Number(fieldWeightedSum.toFixed(4)),
        coverageRatio: Number(coverageRatio.toFixed(4)),
        confidence,
        matchedPhrase: phraseHit,
        matchedStems,
        unexplainedCompetitorStems,
        unknownStems,
      });
    }

    scored.sort((a, b) => {
      if (a.disqualified !== b.disqualified) return a.disqualified ? 1 : -1;
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.rawScore - a.rawScore;
    });

    return scored;
  }
}
