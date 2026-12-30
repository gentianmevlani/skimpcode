/**
 * De-parameterized (Number-Masked) Retrieval & Rule-Constant Tokenizer
 * (`@islx/capability-resolver/deparameterize`).
 *
 * Separates two fundamentally different roles numbers play in institutional requests:
 *   1. Rule-defining semantic constants, thresholds, versions, and governance identifiers
 *      (e.g., `Circular 2026/02`, `AMEND-2026-09`, `ARB-2025-19`, `Band 3`, `Tier 2`,
 *      `30-day`, `10-cent`, `6-hour`, `v2.0.0`, `i64`, `3d`) — PRESERVED and indexed with
 *      typed constant families so conflicting sibling rules are deterministically disqualified.
 *   2. Parameter operand values (e.g., `34,250 GT`, `500,000 cents`, `overdue by 45 days`,
 *      `gt=2026`, `balanceAfter(2500000, 60000, 12)`) — MASKED into typed placeholders and
 *      extracted as structured candidate bindings so arbitrary parameter values never dilute
 *      IDF coverage or cross-fire onto sibling capabilities whose thresholds match an operand.
 */

const TECHNICAL_ALPHANUMERIC_TOKENS = new Set([
  '2d',
  '3d',
  'i32',
  'i64',
  'u32',
  'u64',
  'f32',
  'f64',
  'sha1',
  'sha256',
  'sha384',
  'sha512',
  'md5',
  'ed25519',
  'erc20',
  'erc721',
  'erc7201',
  'utf8',
  'utf16',
  'base64',
  'http2',
  'http3',
  'iso8601',
  'p50',
  'p90',
  'p95',
  'p99',
  'a11y',
  'i18n',
  'l10n',
  'l1',
  'l2',
  'l3',
  'l4',
  'gen0',
  'gen1',
  'gen2',
  'gen3',
  'gen4',
  'gen5',
  'gen6',
  'x86',
  'arm64',
  'wasm32',
]);

const UNIT_CANON_MAP = Object.freeze({
  gt: 'gt',
  gross_ton: 'gt',
  gross_tons: 'gt',
  ton: 'tons',
  tons: 'tons',
  tonne: 'tons',
  tonnes: 'tons',
  cent: 'cents',
  cents: 'cents',
  usd_cents: 'cents_usd',
  cents_usd: 'cents_usd',
  eur_cents: 'cents_eur',
  cents_eur: 'cents_eur',
  bps: 'bps',
  bp: 'bps',
  basis_point: 'bps',
  basis_points: 'bps',
  day: 'days',
  days: 'days',
  hour: 'hours',
  hours: 'hours',
  hr: 'hours',
  hrs: 'hours',
  minute: 'minutes',
  minutes: 'minutes',
  min: 'minutes',
  mins: 'minutes',
  second: 'seconds',
  seconds: 'seconds',
  sec: 'seconds',
  secs: 'seconds',
  ms: 'ms',
  millisecond: 'ms',
  milliseconds: 'ms',
  month: 'months',
  months: 'months',
  year: 'years',
  years: 'years',
  kg: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  g: 'g',
  gram: 'g',
  grams: 'g',
  lb: 'lb',
  lbs: 'lb',
  pound: 'lb',
  pounds: 'lb',
  move: 'moves',
  moves: 'moves',
  unit: 'units',
  units: 'units',
  reading: 'readings',
  readings: 'readings',
  item: 'items',
  items: 'items',
  call: 'calls',
  calls: 'calls',
  step: 'steps',
  steps: 'steps',
  percent: 'pct',
  pct: 'pct',
  m: 'm',
  metre: 'm',
  metres: 'm',
  meter: 'm',
  meters: 'm',
  mm: 'mm',
  cm: 'cm',
  km: 'km',
  ft: 'ft',
  foot: 'ft',
  feet: 'ft',
  'm³': 'm3',
  m3: 'm3',
  cubic_metre: 'm3',
  cubic_metres: 'm3',
  l: 'l',
  litre: 'l',
  litres: 'l',
  liter: 'l',
  liters: 'l',
  ml: 'ml',
  nt: 'nt',
  net_ton: 'nt',
  net_tons: 'nt',
});

const GOVERNANCE_FAMILY_MAP = Object.freeze({
  circular: 'circular',
  amendment: 'amendment',
  amend: 'amendment',
  arb: 'arbitration',
  arbitration: 'arbitration',
  decision: 'arbitration',
  exc: 'exception',
  exception: 'exception',
  policy: 'policy',
  tariff: 'tariff',
  draft: 'draft',
  rule: 'rule',
  section: 'section',
  sec: 'section',
  clause: 'clause',
  article: 'article',
  schedule: 'schedule',
  band: 'band',
  tier: 'tier',
  bracket: 'bracket',
  epoch: 'epoch',
  revision: 'revision',
  rev: 'revision',
  version: 'version',
});

function parseNumericLiteral(raw) {
  const cleaned = String(raw || '').replace(/,/g, '').trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function sanitizeConstDesignator(raw) {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/** The canonical unit for a known unit word (`metres` -> `m`), or null when the word is not a unit. */
export function knownQuantityUnit(rawUnit) {
  if (!rawUnit) return null;
  return UNIT_CANON_MAP[String(rawUnit).trim().toLowerCase().replace(/[\s-]+/g, '_')] || null;
}

export function normalizeQuantityUnit(rawUnit) {
  if (!rawUnit) return null;
  const key = String(rawUnit).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return UNIT_CANON_MAP[key] || key;
}

/**
 * Extracts rule-defining constants, masks operand numbers into typed placeholders,
 * and collects deterministic candidate parameter bindings from natural-language or
 * structured invocation strings.
 */
export function deparameterizeText(
  rawText,
  { knownPortNames = [], preserveRuleConstants = true, stripExamples = false } = {},
) {
  let working = String(rawText || '');
  const portSet = new Set((knownPortNames || []).map((p) => String(p).toLowerCase()));
  const namedBindings = {};
  const extractedQuantities = [];
  const ruleConstants = [];
  const ruleConstantMap = new Map(); // token -> { family, value, token }
  let callInvocation = null;
  const identifiers = [];

  // 0. Ticket / reference identifiers (`Ticket 4471:`, `Ref #12`, `#4471`) are labels, never operands.
  working = working.replace(
    /\b(ticket|ref|reference|req)\b\s*(?:no\.?|number)?\s*[:#-]?\s*(\d+)\b|#(\d+)\b/gi,
    (_full, word, num, hashNum) => {
      identifiers.push(Number(num ?? hashNum));
      return word ? ` ${word.toLowerCase()} ` : ' ';
    },
  );

  const recordRuleConstant = (family, rawDesignator) => {
    const val = sanitizeConstDesignator(rawDesignator);
    if (!val) return null;
    const token = `const_${family}_${val}`;
    if (!ruleConstantMap.has(token)) {
      const entry = { family, value: val, token };
      ruleConstantMap.set(token, entry);
      ruleConstants.push(entry);
    }
    return token;
  };

  // Optional: strip parenthetical / trailing worked numeric examples when indexing capability summaries
  // e.g. "(e.g. x=50 -> 100)" or "Example: n=12 -> 24"
  if (stripExamples) {
    working = working
      .replace(/\(\s*(?:e\.g\.|i\.e\.|for example\b|example\b)[^)]*\)/gi, ' ')
      .replace(/(?:\be\.g\.|\bfor example\b|\bexample\b)\s*:\s*[^.;\n]+/gi, ' ');
  }

  // 1. Extract fenced or trailing JSON object bindings: `{"gt": 34250, "moves": 2}`
  const jsonMatch =
    working.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i) ||
    working.match(/(\{[^{}]*"[A-Za-z_][A-Za-z0-9_]*"\s*:[^{}]*\})\s*$/);
  if (jsonMatch?.[1]) {
    try {
      const parsed = JSON.parse(jsonMatch[1]);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const injectedKeys = [];
        for (const [k, v] of Object.entries(parsed)) {
          namedBindings[k] = v;
          injectedKeys.push(k);
        }
        working = working.replace(jsonMatch[0], ` ${injectedKeys.join(' ')} `);
      }
    } catch {
      // Non-JSON braces; leave intact
    }
  }

  // 2. Detect direct function-call syntax: `balanceAfter(2500000, 60000, 12)` or `harbour.tonnage_dues(34250)`
  const callMatch = working.match(
    /\b([A-Za-z_][A-Za-z0-9_./-]*)\s*\(\s*(-?\d[\d,]*(?:\.\d+)?(?:\s*,\s*-?\d[\d,]*(?:\.\d+)?)*)\s*\)/,
  );
  if (callMatch) {
    const fnName = callMatch[1];
    const rawArgs = callMatch[2]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    // Distinguish comma-separated args vs a single thousand-grouped number like `dues(34,250)` only when explicit:
    // In JS call syntax `fn(2500000, 60000, 12)`, commas separate positional arguments.
    const parsedArgs = rawArgs.map((a) => Number(a));
    if (parsedArgs.every((n) => Number.isFinite(n))) {
      callInvocation = { fnName, args: parsedArgs };
      parsedArgs.forEach((val, idx) => {
        extractedQuantities.push({
          value: val,
          raw: rawArgs[idx],
          unit: null,
          precedingCue: fnName,
          index: idx,
          fromCallSyntax: true,
        });
      });
      working = working.replace(callMatch[0], ` ${fnName} `);
    }
  }

  // 3. Extract explicit `key = 123` / `key: -45` numeric parameter assignments BEFORE rule constants
  // so `band=3` or `party=2` binds as a parameter rather than a governance constant.
  working = working.replace(
    /\b([A-Za-z_][A-Za-z0-9_]{0,40})\s*(=|:)\s*(-?\d{1,3}(?:,\d{3})+|-?\d+)(?:\.(\d+))?\b/g,
    (full, key, sep, intPart, fracPart, offset, str) => {
      const lowerKey = key.toLowerCase();
      if (lowerKey === 'http' || lowerKey === 'https' || lowerKey === 'file' || lowerKey === 'urn') {
        return full;
      }
      // `total: 12,000 GT` is a label before a quantity, not an assignment: leave it to the unit scan (step 5a),
      // unless the label is one of the capability's ports.
      const nextWord = /^\s*([A-Za-z]+)/.exec(str.slice(offset + full.length))?.[1];
      if (sep === ':' && !portSet.has(lowerKey) && knownQuantityUnit(nextWord)) {
        return full;
      }
      // If `sep === ':'` and `key` is a governance word (`Circular: 2026`, `Version: 2`), let Step 4 handle it
      if (sep === ':' && Object.hasOwn(GOVERNANCE_FAMILY_MAP, lowerKey) && !portSet.has(lowerKey)) {
        return full;
      }
      const numStr = fracPart !== undefined ? `${intPart}.${fracPart}` : intPart;
      const val = parseNumericLiteral(numStr);
      if (val === null) return full;
      if (!Object.hasOwn(namedBindings, key)) {
        namedBindings[key] = val;
      }
      return ` ${key} `;
    },
  );

  // 4. Preserve semantic constants, governance/policy identifiers, versions, and hyphenated rule thresholds
  if (preserveRuleConstants) {
    // 4a. Code-style hyphenated governance IDs: `AMEND-2026-02`, `ARB-2025-19`, `EXC-2026-04`, `DRAFT-2025-09`, `TARIFF-2023`
    working = working.replace(
      /\b(AMEND|ARB|EXC|DRAFT|TARIFF|CIRCULAR|POLICY|RULE|SEC|EPOCH|REV)-(\d{1,4}(?:[-/]\d{1,4})?)\b/gi,
      (full, prefix, code) => {
        const fam = GOVERNANCE_FAMILY_MAP[prefix.toLowerCase()] || prefix.toLowerCase();
        const tok = recordRuleConstant(fam, code);
        return ` ${prefix.toLowerCase()} ${tok} `;
      },
    );

    // 4b. Prose governance designators: `Circular 2026/02`, `Amendment 2026-09`, `Schedule A`, `Band 3`, `Tier 2`, `Epoch 1`, `Section 12`
    working = working.replace(
      /\b(circular|amendment|amend|arbitration|arb|decision|exception|exc|policy|rule|section|sec|clause|article|schedule|band|tier|bracket|epoch|revision|rev|version)\s+#?([0-9]{1,4}(?:[./-][0-9A-Za-z]{1,4})*|[A-D]\b)/gi,
      (full, word, designator) => {
        const lowerWord = word.toLowerCase();
        // If `word` is an explicit port name on the target capability (e.g. `party` or `tier`), don't lock as rule constant
        if (portSet.has(lowerWord) && /^\d+$/.test(designator)) {
          const val = parseNumericLiteral(designator);
          if (val !== null && !Object.hasOwn(namedBindings, lowerWord)) {
            namedBindings[lowerWord] = val;
          }
          return ` ${lowerWord} `;
        }
        const fam = GOVERNANCE_FAMILY_MAP[lowerWord] || lowerWord;
        const tok = recordRuleConstant(fam, designator);
        return ` ${lowerWord} ${tok} `;
      },
    );

    // 4c. Explicit `v1`, `v2`, `v1.0.0`, `v2.1` version tokens
    working = working.replace(/\bv(\d+(?:\.\d+){0,2})\b/gi, (_full, ver) => {
      const major = ver.split('.')[0];
      const tok = recordRuleConstant('version', `v${major}`);
      return ` v${major} ${tok} `;
    });

    // 4d. Hyphenated singular-unit adjectival thresholds & quanta: `30-day`, `45-day`, `10-cent`, `6-hour`, `24-hour`, `4-party`, `64-bit`
    working = working.replace(
      /\b(\d+)-(day|hour|hr|minute|min|second|sec|month|year|cent|bps|bp|ton|tonne|gt|kg|lb|party|step|bit|way|tier|band|stage|wave)\b/gi,
      (_full, num, unitRaw) => {
        const unit = unitRaw.toLowerCase();
        const fam = `threshold_${unit}`;
        const tok = recordRuleConstant(fam, `${num}_${unit}`);
        return ` ${tok} ${unit} `;
      },
    );
  }

  // 5. Extract `between X and Y [unit]` / `from [hour] X to [hour] Y` range cues & general operand quantities
  // Normalize multi-word units (`basis points`, `gross tons`, `cubic metres`) ahead of quantity scan
  working = working
    .replace(/\bbasis[\s-]+points?\b/gi, 'bps')
    .replace(/\bgross[\s-]+tons?\b/gi, 'gt')
    .replace(/\bnet[\s-]+tons?\b/gi, 'nt')
    .replace(/\bcubic[\s-]+met(?:re|er)s?\b/gi, 'm3');

  // 5a. Quantity + unit (`34,250 GT`, `500,000 cents`, `45 days`, `18 hours`, `250 bps`, `19 m³`, `25 mm`)
  const unitKeysPattern = Object.keys(UNIT_CANON_MAP)
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const qtyWithUnitRe = new RegExp(
    `(?:^|[^A-Za-z0-9_])(-?\\d{1,3}(?:,\\d{3})+|-?\\d+)(?:\\.(\\d+))?\\s*(${unitKeysPattern})(?![A-Za-z0-9_²³])`,
    'gi',
  );
  working = working.replace(qtyWithUnitRe, (full, intPart, fracPart, rawUnit, offset, str) => {
    const leadChar = full[0] && !/[-\d]/.test(full[0]) ? full[0] : '';
    const numStr = fracPart !== undefined ? `${intPart}.${fracPart}` : intPart;
    const val = parseNumericLiteral(numStr);
    const canonU = normalizeQuantityUnit(rawUnit);
    if (val !== null) {
      const before = str.slice(Math.max(0, offset - 40), offset + leadChar.length).trim();
      const prevWords = before.toLowerCase().match(/[a-z_]+/g) || [];
      const precedingCue = prevWords[prevWords.length - 1] || null;
      const precedingWords = prevWords.slice(-2);
      const after = str.slice(offset + full.length, offset + full.length + 40).trim();
      const afterWords = after.toLowerCase().match(/[a-z0-9_²³]+/g) || [];
      extractedQuantities.push({
        value: val,
        raw: numStr,
        unit: canonU,
        rawUnit: rawUnit.toLowerCase(),
        precedingCue,
        precedingWords,
        followingCue: rawUnit.toLowerCase(),
        followingWords: [rawUnit.toLowerCase(), ...afterWords.slice(0, 2)],
        index: offset,
      });
    }
    // Keep the canonical unit word in the deparameterized text so dimensional cues match,
    // while completely removing the numeric digits!
    return `${leadChar} ${rawUnit} `;
  });

  // 5b. Mask remaining standalone numeric literals (preserving technical tokens like `3d`, `i64`, `sha256`, and `const_*`)
  working = working.replace(
    /\b([A-Za-z_]*\d[A-Za-z0-9,._-]*|-?\d{1,3}(?:,\d{3})+|-?\d+(?:\.\d+)?)\b/g,
    (tok, _g1, offset, str) => {
      const lower = tok.toLowerCase();
      if (lower.startsWith('const_') || TECHNICAL_ALPHANUMERIC_TOKENS.has(lower)) {
        return tok;
      }
      if (/^v\d+$/.test(lower)) {
        return tok;
      }
      // Hostnames / file names like `islx.dev`, `v1.0.0`, `04-circular`
      if (/[a-z]/i.test(tok) && !/^-?\d[\d,]*(?:\.\d+)?$/.test(tok)) {
        return tok;
      }
      const val = parseNumericLiteral(tok);
      if (val !== null) {
        const before = str.slice(Math.max(0, offset - 40), offset).trim();
        const prevWords = before.toLowerCase().match(/[a-z_]+/g) || [];
        const precedingCue = prevWords[prevWords.length - 1] || null;
        const precedingWords = prevWords.slice(-2);
        const after = str.slice(offset + tok.length, offset + tok.length + 40);
        const immFollow = after.match(/^\s*([A-Za-z][A-Za-z0-9_²³-]*)/);
        const followingCue = immFollow ? immFollow[1].toLowerCase() : null;
        const followingWords = (after.toLowerCase().match(/[a-z][a-z0-9_²³-]*/g) || []).slice(0, 2);
        // Check if preceding word is a known port name (`party 2`, `k 3`, `nor 12`, `done 84`)
        if (precedingCue && portSet.has(precedingCue) && !Object.hasOwn(namedBindings, precedingCue)) {
          namedBindings[precedingCue] = val;
        }
        extractedQuantities.push({
          value: val,
          raw: tok,
          unit: null,
          rawUnit: null,
          precedingCue,
          precedingWords,
          followingCue,
          followingWords,
          index: offset,
        });
        return ' ';
      }
      return tok;
    },
  );

  // Sort extractedQuantities in reading order when not from call syntax
  extractedQuantities.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));

  const deparameterizedText = working.replace(/\s+/g, ' ').trim();

  return {
    rawText: String(rawText || ''),
    deparameterizedText,
    namedBindings,
    extractedQuantities,
    identifiers,
    ruleConstants,
    ruleConstantsByFamily: groupRuleConstantsByFamily(ruleConstants),
    callInvocation,
  };
}

export function groupRuleConstantsByFamily(ruleConstants = []) {
  const byFamily = new Map();
  for (const rc of ruleConstants) {
    if (!rc || !rc.family || !rc.token) continue;
    let set = byFamily.get(rc.family);
    if (!set) {
      set = new Set();
      byFamily.set(rc.family, set);
    }
    set.add(rc.token);
  }
  return byFamily;
}

/**
 * Checks whether a query's explicit rule-defining constants conflict with a candidate signature's
 * rule-defining constants within the same constant family (e.g., `const_threshold_day_30_day`
 * vs `const_threshold_day_45_day`, or `const_circular_2026_02` vs `const_circular_2025_01`).
 */
export function detectRuleConstantConflict(queryConstantsByFamily, sigConstantsByFamily) {
  if (!queryConstantsByFamily || !sigConstantsByFamily) return null;
  for (const [family, queryTokens] of queryConstantsByFamily.entries()) {
    const sigTokens = sigConstantsByFamily.get(family);
    if (!sigTokens || sigTokens.size === 0) continue;
    let anyOverlap = false;
    for (const qt of queryTokens) {
      if (sigTokens.has(qt)) {
        anyOverlap = true;
        break;
      }
    }
    if (!anyOverlap) {
      return `rule_constant_mismatch:${family}(${[...queryTokens].join(',')}!=${[...sigTokens].join(',')})`;
    }
  }
  return null;
}
