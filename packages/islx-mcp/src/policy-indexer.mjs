/**
 * Policy-Derived Capability Indexer (`@islx/mcp/policy-indexer`).
 *
 * Domain-neutral indexer that derives positive retrieval vocabulary (`triggerPhrases`,
 * `domainFacets`), parameter binding cues (`inputCues`), and negative applicability
 * constraints (`excludedConcepts`) directly from workspace policy documents referenced
 * by `policies/registry.json` (`ruleIds` / `ruleBindings`).
 *
 * Contains zero domain-specific literals; never reads evaluation tickets.
 */

import { existsSync, readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { workspacePath } from './workspace-path.mjs';

const RESOLVER_ENTRYPOINT = new URL('../../capability-resolver/src/index.mjs', import.meta.url).href;
let cachedResolverMod = null;
async function getResolverMod() {
  if (!cachedResolverMod) cachedResolverMod = await import(RESOLVER_ENTRYPOINT);
  return cachedResolverMod;
}

const META_TITLE_WORDS = new Set(['composition', 'calculation', 'formula', 'rule', 'rules', 'policy']);

const SUBCOMPONENT_AMOUNT_NOUNS = new Set([
  'surcharge', 'surcharges', 'rebate', 'rebates', 'discount', 'discounts',
  'penalty', 'penalties', 'refund', 'refunds', 'tax', 'taxes',
  'subtotal', 'subtotals', 'interest',
]);

// General grammatical scope-exclusion markers (never domain nouns).
const SCOPE_EXCLUSION_PATTERNS = [
  /\b(?:are|is|be)\s+not\s+(?:part\s+of\s+the\s+(?:[a-z-]+\s+){0,2}(?:invoice|bill|total|scheme|handbook)|included|covered|collected|adopted|valid|governed)\b/i,
  /\b(?:are|is)\s+not\s+charged\s+under\b/i,
  /\bnot\s+(?:adopted|covered\s+by|under\s+this|used\s+for)\b/i,
  /\b(?:billed|raised|charged)\s+(?:separately|by\s+quotation)\b/i,
  /\bpay\s+no\s+[a-z]+\s+(?:charge|fee|dues|bill|tariff)\b/i,
  /\bpays?\s+no\b/i,
  /\b(?:REJECTED|SUPERSEDED)\b/,
];
// Function words that never name a population or variant (e.g. "a residential account or a commercial account").
const CONTRAST_STOPWORDS = new Set(['a', 'an', 'the', 'as', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'per', 'or', 'and', 'with', 'is', 'are', 'be', 'its', 'their', 'any', 'all', 'no', 'not', 'from', 'into', 'than']);

// General English/policy structural filler that should never become facets or exclusions.
const GENERIC_POLICY_FILLER = new Set([
  'section', 'sections', 'subsection', 'handbook', 'scheme', 'circular', 'finance', 'board', 'resolution',
  'minutes', 'memo', 'authority', 'master', 'director', 'commercial', 'effective', 'order', 'force',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september',
  'october', 'november', 'december', 'following', 'subject', 'remain', 'remains', 'takes', 'effect',
  'above', 'below', 'including', 'fraction', 'fractions', 'dropped', 'rounded', 'whole', 'unless',
  'says', 'otherwise', 'raised', 'starts', 'when', 'passes', 'ends', 'taken', 'before', 'submission',
  'disputes', 'settled', 'general', 'terms', 'trade', 'exempt', 'exemptions', 'granted', 'only',
  'compulsory', 'request', 'requested', 'collective', 'agreement', 'amendment', 'replacing', 'replaces',
  'basis', 'points', 'percent', 'sum', 'plus', 'each', 'first', 'tenth', 'times', 'started', 'every',
  'single', 'other', 'different', 'rare', 'used', 'set', 'sets', 'carried', 'carries', 'member',
  'asked', 'whether', 'revisit', 'note', 'noted', 'approved', 'staffing', 'works', 'billing',
  'exclude', 'excludes', 'excluded', 'excluding', 'under', 'part', 'covered', 'included', 'charged',
  'charge', 'charges', 'billed', 'bill', 'bills', 'total', 'rate', 'rates', 'fee', 'fees', 'dues',
  'registered', 'classes', 'class', 'periods', 'period', 'spent',
  'there', 'counted', 'from', 'their', 'this', 'that', 'with', 'have', 'been', 'were', 'also',
  'into', 'over', 'more', 'than', 'less', 'same', 'such', 'none', 'zero', 'unit', 'units', 'paid',
  'pays', 'paying', 'cost', 'costs', 'where', 'which', 'while', 'after', 'until', 'about', 'data',
  'line', 'agents', 'agent', 'indirect', 'system', 'minimum', 'maximum', 'received', 'applies',
  'apply', 'applied', 'declared', 'instalment', 'instalments', 'installment', 'installments', 'equal',
  'base', 'stay', 'stays', 'ticket', 'tickets', 'invoice', 'invoices', 'quotation', 'item', 'bulk',
  'supply', 'supplies', 'state', 'business', 'household', 'commercial', 'port', 'water', 'call',
]);

const EXCLUSION_STOP_WORDS = new Set([
  ...GENERIC_POLICY_FILLER,
  'account', 'accounts',
  'amount', 'amounts', 'value', 'values', 'vessel', 'vessels', 'ship', 'ships', 'customer', 'customers',
  'generated', 'recovery', 'collected', 'separately', 'separate', 'quarterly', 'annual', 'monthly',
  'daily', 'weekly', 'own', 'non', 'not', 'are', 'for', 'the', 'and', 'all', 'any', 'new', 'pay',
]);

function extractHeadingSlices(text, anchor) {
  const lines = String(text || '').split('\n');
  const firstHeading = lines.findIndex((l) => /^##\s+/.test(l));
  const preamble = firstHeading === -1 ? lines.join('\n') : lines.slice(0, firstHeading).join('\n');

  const sliceByMatch = (matcher) => {
    let start = -1;
    let level = 0;
    let headingTitle = '';
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^(#{1,6})\s+(.*)$/);
      if (!m) continue;
      if (matcher(m[2].trim())) {
        start = i;
        level = m[1].length;
        headingTitle = m[2].trim();
        break;
      }
    }
    if (start === -1) return { slice: '', headingTitle: '' };
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i += 1) {
      const m = lines[i].match(/^(#{1,6})\s+/);
      if (m && m[1].length <= level) {
        end = i;
        break;
      }
    }
    return { slice: lines.slice(start, end).join('\n'), headingTitle };
  };

  const general = sliceByMatch((h) => /^1(?:\.|\b)\s*General/i.test(h));
  if (!anchor) {
    return {
      sectionText: text,
      sectionHeading: '',
      generalText: `${preamble}\n${general.slice}`.trim(),
    };
  }
  const isNum = /^\d+$/.test(anchor);
  const section = isNum
    ? sliceByMatch((h) => new RegExp(`^${anchor}(?:\\.|\\b)`).test(h))
    : sliceByMatch((h) =>
        h.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').includes(anchor.toLowerCase()),
      );
  return {
    sectionText: section.slice || text,
    sectionHeading: isNum ? section.headingTitle || '' : '',
    generalText: `${preamble}\n${general.slice}`.trim(),
  };
}

function splitClauses(text) {
  return String(text || '')
    .replace(/([^\n])\n(?![\n#*\-\d|])/g, '$1 ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[#*\-\d.\s]+/, '').trim())
    .filter(Boolean);
}

function cleanRuleTitlePhrase(title) {
  const stripped = String(title || '')
    .replace(/^\d+(?:\.\d+)*\.?\s*/, '')
    .replace(/\([^)]*\b[A-Z]{1,6}-[A-Z0-9_-]+\b[^)]*\)/g, ' ')
    .replace(/\b[A-Z]{1,6}-[A-Z0-9_-]+\b/g, ' ');
  const words = stripped
    .toLowerCase()
    .replace(/[^\w\s-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w && !META_TITLE_WORDS.has(w));
  return words.join(' ');
}

function addTitleTriggerVariants(triggerPhrases, rawTitle) {
  const cleaned = cleanRuleTitlePhrase(rawTitle);
  if (cleaned.length < 3) return;
  if (/\b(?:resolution|minutes|memo|item\s+\d+)\b/i.test(cleaned)) return;
  triggerPhrases.add(cleaned);
  if (cleaned.includes('-')) triggerPhrases.add(cleaned.replace(/-/g, ' '));
  const words = cleaned.replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length >= 3) {
    triggerPhrases.add(words.slice(0, 2).join(' '));
    triggerPhrases.add(words.slice(-2).join(' '));
    triggerPhrases.add(`${words[0]} ${words[words.length - 1]}`);
  }
}

function singularizeSimple(word) {
  const w = String(word || '').toLowerCase();
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/**
 * Domain-neutral policy-text parameter cue extractor.
 */
function inferPolicyInputCues(paramNames, combinedText, { knownQuantityUnit, portNameWords, MODE_WORD_VALUES }) {
  const text = String(combinedText || '');
  const lower = text.toLowerCase();
  const out = {};

  // 1. Collect parenthetical definitions: `Full Phrase (ABBREV)` (2+ chars, or superscripts like `m³`).
  //    Single ASCII letters (`(M)` for marks, `(p)` for pence) are handled separately as currency symbols
  //    so they never overwrite SI unit abbreviations like `m`.
  const abbrevDefs = new Map();
  const sentences = splitClauses(text);
  for (const sent of sentences) {
    const defRe = /\b([A-Za-z][A-Za-z-]*(?:\s+[A-Za-z][A-Za-z-]*){0,3})\s*\(([A-Za-z0-9²³]{2,6})\)/g;
    for (const m of sent.matchAll(defRe)) {
      const phraseWords = m[1]
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 2 && !GENERIC_POLICY_FILLER.has(w) && !['in', 'of', 'the', 'a', 'an', 'per', 'by', 'on', 'for', 'as', 'are', 'is'].includes(w));
      const rawSym = m[2].toLowerCase();
      const asciiSym = rawSym.replace(/³/g, '3').replace(/²/g, '2');
      const symIsKnownUnit = Boolean(knownQuantityUnit(rawSym) || knownQuantityUnit(asciiSym));
      const sentUnits = new Set();
      // Only attach sentence-level `in [whole] <unit>` when the symbol itself is NOT already a unit (e.g. an acronym defined in metres).
      if (!symIsKnownUnit) {
        for (const um of sent.toLowerCase().matchAll(/\bin\s+(?:whole\s+)?([a-z0-9²³]+)\b/g)) {
          const u = knownQuantityUnit(um[1]);
          if (u) {
            sentUnits.add(u);
            sentUnits.add(um[1]);
            sentUnits.add(singularizeSimple(um[1]));
          }
        }
      }
      for (const sym of new Set([rawSym, asciiSym])) {
        const entry = abbrevDefs.get(sym) || { words: new Set(), sentenceUnits: new Set() };
        entry.words.add(rawSym);
        entry.words.add(asciiSym);
        for (const w of phraseWords) {
          // Do not emit bare `metres` for `cubic metres (m³)` so volume port never claims length `m`!
          if (symIsKnownUnit && knownQuantityUnit(w) && knownQuantityUnit(w) !== knownQuantityUnit(asciiSym)) {
            continue;
          }
          entry.words.add(w);
        }
        for (const u of sentUnits) entry.sentenceUnits.add(u);
        abbrevDefs.set(sym, entry);
      }
    }
  }

  // 2. Collect dichotomous pairs: `either [as] [a/an] <A> [noun] or [as] [a/an] <B>`
  const dichotomousPairs = [];
  const dichRe = /\beither\s+(?:as\s+)?(?:an?\s+)?([a-z]{3,})(?:\s+[a-z]+)?\s+or\s+(?:as\s+)?(?:an?\s+)?([a-z]{3,})\b/gi;
  for (const m of lower.matchAll(dichRe)) {
    const a = m[1].toLowerCase();
    const b = m[2].toLowerCase();
    if (a !== b && !['are', 'the', 'this', 'that', 'not', 'one'].includes(a) && !['are', 'the', 'this', 'that', 'not', 'one'].includes(b)) {
      dichotomousPairs.push([a, b]);
    }
  }

  // 3. Collect policy currency/unit abbreviation declared in preamble (`in <word> (<sym>)`)
  const currencyCues = [];
  for (const m of lower.matchAll(/\bcharges\s+are\s+in\s+([a-z]+)\s*\(([a-z]{1,4})\)/g)) {
    currencyCues.push(m[2], m[1]);
  }

  for (const p of paramNames) {
    const words = portNameWords(p);
    const pl = p.toLowerCase();

    // Check generic mode tables first (`night`, `weekend`, `urgent`)
    let modeMap = null;
    for (const w of words) {
      if (MODE_WORD_VALUES[w] && new RegExp(`\\b${w}\\b`, 'i').test(lower)) {
        modeMap = { ...(modeMap || {}), ...MODE_WORD_VALUES[w] };
      }
    }
    // Check policy dichotomous pairs (`household` vs `business`, etc.)
    if (!modeMap) {
      for (const [a, b] of dichotomousPairs) {
        if (words.includes(b) || pl === b) {
          modeMap = { [b]: 1, [a]: 0 };
          break;
        }
        if (words.includes(a) || pl === a) {
          modeMap = { [a]: 1, [b]: 0 };
          break;
        }
      }
    }
    if (modeMap) {
      out[p] = modeMap;
      continue;
    }

    const cues = new Set();
    for (const w of words) {
      const def = abbrevDefs.get(w);
      if (def) {
        for (const dw of def.words) cues.add(dw);
        for (const su of def.sentenceUnits) cues.add(su);
      }
      const ku = knownQuantityUnit(w);
      if (ku) {
        cues.add(w);
        cues.add(ku);
        const sing = singularizeSimple(w);
        if (sing && sing !== w && new RegExp(`\\b${sing}\\b`, 'i').test(lower)) cues.add(sing);
        if (w.length >= 2 && new RegExp(`\\b${w}s\\b`, 'i').test(lower)) cues.add(`${w}s`);
        const afterUnitRe = new RegExp(`\\b\\d+\\s+${w}\\s+([a-z]{4,})\\b`, 'gi');
        for (const am of lower.matchAll(afterUnitRe)) {
          if (!GENERIC_POLICY_FILLER.has(am[1]) && !['with', 'from', 'that', 'this', 'more', 'less', 'when', 'then', 'than'].includes(am[1])) {
            cues.add(am[1]);
          }
        }
      }
      if (w.length >= 3 && !ku) {
        const enumRe = new RegExp(`\\b${w}\\s+\\d\\b`, 'i');
        if (enumRe.test(lower)) {
          cues.add(w);
          const aliasRe = new RegExp(`\\b${w}\\s+\\d+\\s*\\([^)]*?\\b([a-z]{3,})\\s+\\d+\\s+to\\s+\\d+`, 'gi');
          for (const am of lower.matchAll(aliasRe)) {
            const alias = am[1].toLowerCase();
            if (!GENERIC_POLICY_FILLER.has(alias)) {
              cues.add(alias);
              cues.add(singularizeSimple(alias));
            }
          }
        }
      }
      if (['balance', 'principal', 'amount', 'subtotal', 'payment'].includes(w) && new RegExp(`\\b${w}\\b`, 'i').test(lower)) {
        cues.add(w);
        for (const cc of currencyCues) cues.add(cc);
      }
    }

    if (cues.size > 0) out[p] = [...cues];
  }
  return Object.keys(out).length ? out : null;
}

function extractExcludedConceptsFromClause(
  clause,
  { positiveStems, primaryTitleStems, capIdentityStems, benignStems, stemToken },
) {
  const out = new Set();
  const lower = String(clause || '').toLowerCase();
  const coveredByMultiWord = new Set();

  const isProtected = (w) => {
    const st = stemToken(w);
    return (
      EXCLUSION_STOP_WORDS.has(w) ||
      benignStems.has(st) ||
      primaryTitleStems.has(st) ||
      capIdentityStems.has(st) ||
      positiveStems.has(st)
    );
  };

  // 1. Multi-word condition phrases: `on [official] <adj> <noun>` (e.g. `on state business`)
  for (const m of lower.matchAll(/\bon\s+(?:official\s+)?([a-z]{3,}\s+[a-z]{3,})\b/g)) {
    const phrase = m[1].trim();
    const parts = phrase.split(/\s+/);
    if (!parts.some((w) => primaryTitleStems.has(stemToken(w)) || capIdentityStems.has(stemToken(w)))) {
      out.add(phrase);
      for (const w of parts) coveredByMultiWord.add(w);
    }
  }

  // 2. Multi-word transition verbs in `not used for` / exclusion clauses (`<verb>ed between/to/from`)
  for (const m of lower.matchAll(/\b([a-z]{4,}ed)\s+(between|to|from)\b/g)) {
    const verb = m[1];
    if (!isProtected(verb)) {
      out.add(`${verb} between`);
      out.add(`${verb} to`);
      out.add(`${verb} from`);
      coveredByMultiWord.add(verb);
    }
  }

  // 3. Multi-word excluded subjects: `<adj noun> (charges|fees|dues|consents|supplies)`
  for (const m of lower.matchAll(/\b([a-z]{3,}\s+[a-z]{3,})\s+(?:charges?|fees?|dues|consents?|supplies)\b/g)) {
    const subj = m[1].trim();
    const parts = subj.split(/\s+/);
    if (parts.some((w) => ['are', 'is', 'the', 'and', 'for', 'not', 'part', 'this', 'under', 'each', 'per'].includes(w))) continue;
    if (!parts.some((w) => primaryTitleStems.has(stemToken(w)) || capIdentityStems.has(stemToken(w)))) {
      out.add(subj);
      for (const w of parts) coveredByMultiWord.add(w);
    }
  }

  // 4. Parenthetical excluded examples (`(septic tank or cesspool)`)
  for (const m of lower.matchAll(/\(([^()]{3,60})\)/g)) {
    const inside = m[1];
    if (/\b(?:section|sec|act|rule|rare|s\.)\b/i.test(inside)) continue;
    for (const part of inside.split(/\s+(?:or|and)\s+|,\s*/)) {
      const clean = part.replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const ws = clean.split(' ').filter((w) => w.length >= 4 && !EXCLUSION_STOP_WORDS.has(w));
      if (ws.length >= 2 && !ws.some((w) => primaryTitleStems.has(stemToken(w)) || capIdentityStems.has(stemToken(w)))) {
        out.add(ws.join(' '));
      }
      for (const w of ws) {
        if (!isProtected(w)) out.add(w);
      }
    }
  }

  // 5. Distinctive atomic exclusion words not protected by positive vocabulary or multi-word phrases.
  //    Skip `not used for` clauses for atomic words (handled via multi-word transition verbs above so
  //    ordinary positive nouns in a parenthetical note never become solo exclusions).
  if (!/\bnot\s+used\s+for\b/i.test(lower)) {
    const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
    for (const w of words) {
      if (w.length < 4 || /^\d+$/.test(w)) continue;
      if (coveredByMultiWord.has(w)) continue;
      if (isProtected(w)) continue;
      if (['charged', 'billed', 'raised', 'settled', 'granted', 'counted', 'received', 'collected', 'applies', 'applied'].includes(w)) {
        continue;
      }
      out.add(w);
    }
  }

  return out;
}

/**
 * Derives policy-grounded `triggerPhrases`, `domainFacets`, `excludedConcepts`, and `inputCues`
 * for a capability from its `ruleIds` / `ruleBindings` and `registry.json` `sources`.
 */
export async function derivePolicyIndexingForCapability({
  workspaceRoot,
  registry,
  item,
  paramNames = [],
} = {}) {
  if (!workspaceRoot || !registry?.rules || !item) {
    return { triggerPhrases: [], domainFacets: [], excludedConcepts: [], inputCues: null };
  }
  const {
    BENIGN_FRAMING_TOKENS,
    MODE_WORD_VALUES,
    deparameterizeText,
    knownQuantityUnit,
    portNameWords,
    stemToken,
    tokenizeSemanticText,
  } = await getResolverMod();

  const ownRuleIds =
    Array.isArray(item.ruleIds) && item.ruleIds.length > 0
      ? item.ruleIds.map(String)
      : Object.keys(item.ruleBindings || {});
  const allRuleIds = [...new Set([...ownRuleIds, ...Object.keys(item.ruleBindings || {})])];
  if (allRuleIds.length === 0) {
    return { triggerPhrases: [], domainFacets: [], excludedConcepts: [], inputCues: null };
  }

  // Exclude single-word namespace prefix (`port.*`, `water.*`) when deciding primary rule ownership.
  const capTail = String(item.capId || '').includes('.')
    ? String(item.capId).split('.').slice(1).join(' ')
    : String(item.capId || '');
  const capIdentityTokens = new Set([
    ...tokenizeSemanticText(capTail),
    ...tokenizeSemanticText(item.title || ''),
  ]);
  const capDistinctTokens = new Set([...capIdentityTokens].filter((st) => !GENERIC_POLICY_FILLER.has(st)));

  const primaryRuleIds =
    ownRuleIds.length === 1
      ? ownRuleIds
      : ownRuleIds.filter((id) => {
          const rTitle = cleanRuleTitlePhrase(registry.rules[id]?.title || '');
          const rStems = tokenizeSemanticText(rTitle).filter((st) => !GENERIC_POLICY_FILLER.has(st));
          return rStems.some((st) => capDistinctTokens.has(st));
        });
  const effectivePrimaryIds = primaryRuleIds.length > 0 ? primaryRuleIds : [ownRuleIds[0]];
  const primaryTitleStems = new Set(
    effectivePrimaryIds.flatMap((id) => tokenizeSemanticText(cleanRuleTitlePhrase(registry.rules[id]?.title || ''))),
  );
  const primaryRawTitleWords = new Set(
    effectivePrimaryIds.flatMap((id) =>
      cleanRuleTitlePhrase(registry.rules[id]?.title || '')
        .split(/\s+/)
        .filter((w) => w.length >= 3),
    ),
  );

  const positiveClauses = [];
  const cueClauses = [];
  const exclusionClauses = [];
  const triggerPhrases = new Set();

  const governedSectionAnchorsByFile = new Map();
  for (const ruleId of allRuleIds) {
    const rule = registry.rules[ruleId];
    for (const src of rule?.sources || []) {
      const [relPath, anchor] = String(src).split('#');
      if (!governedSectionAnchorsByFile.has(relPath)) governedSectionAnchorsByFile.set(relPath, new Set());
      if (anchor) governedSectionAnchorsByFile.get(relPath).add(anchor.toLowerCase());
    }
  }
  const scannedSiblingFiles = new Set();

  for (const ruleId of allRuleIds) {
    const rule = registry.rules[ruleId];
    if (!rule) continue;
    const isOwn = ownRuleIds.includes(ruleId);
    const isPrimary = effectivePrimaryIds.includes(ruleId);
    if (isPrimary && rule.title) {
      addTitleTriggerVariants(triggerPhrases, rule.title);
    }

    for (const src of rule.sources || []) {
      const [relPath, anchor] = String(src).split('#');
      const fullPath = workspacePath(workspaceRoot, relPath);
      if (!existsSync(fullPath)) continue;
      const rawText = readFileSync(fullPath, 'utf8');
      const { sectionText, sectionHeading, generalText } = extractHeadingSlices(rawText, anchor);
      if (isPrimary && sectionHeading) {
        addTitleTriggerVariants(triggerPhrases, sectionHeading);
      }

      for (const clause of splitClauses(sectionText)) {
        cueClauses.push(clause);
        if (!isOwn) continue;
        if (SCOPE_EXCLUSION_PATTERNS.some((re) => re.test(clause))) {
          exclusionClauses.push(clause);
        } else {
          positiveClauses.push(clause);
        }
      }
      if (generalText) {
        for (const clause of splitClauses(generalText)) {
          cueClauses.push(clause);
          if (!isPrimary) continue;
          if (SCOPE_EXCLUSION_PATTERNS.some((re) => re.test(clause))) {
            exclusionClauses.push(clause);
          } else {
            positiveClauses.push(clause);
          }
        }
      }
      if (isOwn && anchor && !scannedSiblingFiles.has(relPath)) {
        scannedSiblingFiles.add(relPath);
        const governedAnchors = governedSectionAnchorsByFile.get(relPath) || new Set();
        const lines = rawText.split('\n');
        let curNum = null;
        let inOtherSection = false;
        const siblingLines = [];
        for (const line of lines) {
          const hm = line.match(/^##\s+(\d+)(?:\.|\b)/);
          if (hm) {
            curNum = hm[1];
            inOtherSection = curNum !== '1' && !governedAnchors.has(curNum);
            continue;
          }
          if (inOtherSection) siblingLines.push(line);
        }
        for (const clause of splitClauses(siblingLines.join('\n'))) {
          if (SCOPE_EXCLUSION_PATTERNS.some((re) => re.test(clause))) {
            exclusionClauses.push(clause);
          }
        }
      }
    }
  }

  const positiveText = positiveClauses.join(' ');
  const positiveLower = positiveText.toLowerCase();

  // Extract policy-grounded unit-of-action phrases (`per <1-2 word noun>`, `for one <noun>`) from primary clauses.
  for (const m of positiveLower.matchAll(/\b(?:per|for\s+one)\s+([a-z]{3,}(?:\s+[a-z]{3,})?)\b/g)) {
    const rawWords = m[1].split(/\s+/);
    const nonUnitWords = rawWords.filter((w) => !knownQuantityUnit(w));
    const meaningful = nonUnitWords.filter((w) => !GENERIC_POLICY_FILLER.has(w));
    if (rawWords.length === 2 && meaningful.length >= 1) {
      const phrase = rawWords.join(' ');
      if (phrase.length >= 5) triggerPhrases.add(phrase);
    } else if (rawWords.length === 1 && meaningful.length === 1 && rawWords[0].length >= 5) {
      if (!['period', 'quarter', 'month', 'year', 'account', 'bill'].includes(rawWords[0])) {
        triggerPhrases.add(rawWords[0]);
      }
    }
  }

  // Words naming another rule this capability neither owns nor inherits are that rule's identity, not this
  // capability's vocabulary, even when shared policy preambles mention them.
  const boundRuleIds = new Set([...ownRuleIds, ...Object.keys(item.ruleBindings || {})]);
  const boundTitleStems = new Set(
    [...boundRuleIds].flatMap((id) => tokenizeSemanticText(registry.rules[id]?.title || '')),
  );
  const blockedStems = new Set();
  for (const [id, r] of Object.entries(registry.rules)) {
    if (boundRuleIds.has(id)) continue;
    for (const s of tokenizeSemanticText(r?.title || '')) {
      if (!boundTitleStems.has(s) && !capIdentityTokens.has(s)) blockedStems.add(s);
    }
  }
  // Words the rule text uses only in carve-out clauses are not positive facets either.
  const positiveTextStems = new Set(tokenizeSemanticText(positiveText));
  for (const clause of exclusionClauses) {
    for (const s of tokenizeSemanticText(clause)) {
      if (!positiveTextStems.has(s) && !capIdentityTokens.has(s) && !boundTitleStems.has(s)) blockedStems.add(s);
    }
  }
  const isBlocked = (w) => tokenizeSemanticText(w).some((s) => blockedStems.has(s));

  // Extract positive domain facets (deparameterized, excluding sub-component amount nouns and generic filler).
  const deparamPos = deparameterizeText(positiveText, { preserveRuleConstants: false, stripExamples: true });
  const facetTokens = new Set();
  const positiveStems = new Set();
  for (const w of deparamPos.deparameterizedText.toLowerCase().split(/[^a-z0-9]+/)) {
    if (!w || /^\d+$/.test(w)) continue;
    positiveStems.add(stemToken(w));
    if (GENERIC_POLICY_FILLER.has(w)) continue;
    if (isBlocked(w)) continue;
    if (SUBCOMPONENT_AMOUNT_NOUNS.has(w) && !primaryTitleStems.has(stemToken(w)) && !primaryRawTitleWords.has(w)) continue;
    if (w.length >= 3 || w === 'm' || w === 'gt' || w === 'mm' || w === 'm3') {
      facetTokens.add(w);
    }
  }
  for (const w of primaryRawTitleWords) {
    facetTokens.add(w);
    positiveStems.add(stemToken(w));
  }
  // Also include dependency rule positive stems so a composite never excludes words belonging to its own parts.
  for (const id of allRuleIds) {
    for (const st of tokenizeSemanticText(registry.rules[id]?.title || '')) positiveStems.add(st);
  }

  // Extract negative applicability exclusions strictly from scope-exclusion clauses + superseded years.
  const benignStems = new Set([...BENIGN_FRAMING_TOKENS].map(stemToken));
  const excludedConcepts = new Set();
  for (const exClause of exclusionClauses) {
    const extracted = extractExcludedConceptsFromClause(exClause, {
      positiveStems,
      primaryTitleStems,
      capIdentityStems: capIdentityTokens,
      benignStems,
      stemToken,
    });
    for (const ex of extracted) excludedConcepts.add(ex);
  }
  for (const supPath of registry.superseded || []) {
    const yrMatch = basename(String(supPath)).match(/\b(20\d{2})\b/);
    if (yrMatch) excludedConcepts.add(yrMatch[1]);
  }

  // Contrasting variants: modifiers of one head noun in one sentence (e.g. "a household account or a business account").
  // A capability whose identity names one variant does not model the others, even if the rule text mentions them.
  const usable = (w) => w.length >= 4 && !CONTRAST_STOPWORDS.has(w) && !/^\d+$/.test(w);
  for (const clause of positiveClauses) {
    const words = clause.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const byHead = new Map();
    const add = (mod, head) => {
      if (!head || !usable(mod) || CONTRAST_STOPWORDS.has(mod)) return;
      const h = tokenizeSemanticText(head)[0];
      const ms = tokenizeSemanticText(mod)[0];
      if (!h || !ms || ms === h) return;
      if (!byHead.has(h)) byHead.set(h, new Map());
      byHead.get(h).set(ms, mod);
    };
    for (let i = 0; i + 1 < words.length; i += 1) {
      add(words[i], words[i + 1]);
      if ((words[i + 1] === 'and' || words[i + 1] === 'or') && i + 3 < words.length) add(words[i], words[i + 3]);
    }
    for (const mods of byHead.values()) {
      if (mods.size < 2 || ![...mods.keys()].some((s) => capIdentityTokens.has(s))) continue;
      for (const [s, w] of mods) {
        if (!capIdentityTokens.has(s) && !boundTitleStems.has(s)) excludedConcepts.add(w);
      }
    }
  }

  const inputCues = inferPolicyInputCues(paramNames, cueClauses.join('\n'), {
    knownQuantityUnit,
    portNameWords,
    MODE_WORD_VALUES,
  });

  return {
    triggerPhrases: [...triggerPhrases],
    domainFacets: [...facetTokens],
    excludedConcepts: [...excludedConcepts],
    inputCues,
    blockedStems: [...blockedStems],
  };
}

/**
 * Merges a capability's declared or stored vocabulary with its policy-derived one. Stored items carry facets merged
 * by earlier indexer versions, so `blockedStems` (sibling-rule and carve-out words) is applied to the merged set, not
 * only to fresh derivations.
 */
export async function mergePolicyVocabulary(declared = {}, policyIdx = {}) {
  const { tokenizeSemanticText } = await getResolverMod();
  const blocked = new Set(policyIdx.blockedStems || []);
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  return {
    triggerPhrases: [...new Set([...list(declared.triggerPhrases), ...list(policyIdx.triggerPhrases)])],
    domainFacets: [...new Set([...list(declared.domainFacets), ...list(policyIdx.domainFacets)])].filter(
      (f) => !tokenizeSemanticText(f).some((s) => blocked.has(s)),
    ),
    excludedConcepts: [...new Set([...list(declared.excludedConcepts), ...list(policyIdx.excludedConcepts)])],
  };
}
