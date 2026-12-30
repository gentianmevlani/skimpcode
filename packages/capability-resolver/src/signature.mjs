/**
 * Structured Semantic Signatures & Text Normalization (`@islx/capability-resolver`).
 *
 * Defines `islx.capability-signature/v1`: a unified machine-verifiable descriptor across
 * atomic verified Wasm kernels, `islx.ability-pack/v1` abilities, verified semantic adapters,
 * and composite capability graphs.
 */

import { createHash } from 'node:crypto';

import { deparameterizeText, groupRuleConstantsByFamily } from './deparameterize.mjs';

export const CAPABILITY_SIGNATURE_SCHEMA = 'islx.capability-signature/v1';

export const PERMISSION_SCOPE_RANK = Object.freeze({
  pure: 0,
  read_only: 1,
  propose_only: 2,
  workspace_write: 3,
  approval_gated: 4,
  privileged: 5,
});

export const VALID_EXECUTION_MODES = Object.freeze(
  new Set(['deterministic', 'hybrid', 'adapter', 'composite']),
);

export const VALID_CAPABILITY_STATUSES = Object.freeze(
  new Set(['active', 'deprecated', 'revoked']),
);

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'for', 'to', 'in', 'on', 'at', 'by', 'with', 'from', 'into', 'onto',
  'and', 'or', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'this', 'that', 'these', 'those',
  'our', 'my', 'your', 'their', 'we', 'you', 'i', 'me', 'us', 'please', 'kindly', 'thanks', 'thank',
  'hey', 'hi', 'hello', 'there', 'now', 'asap', 'quick', 'quickly', 'just', 'also', 'today', 'tonight',
  'can', 'could', 'would', 'should', 'will', 'do', 'does', 'did', 'has', 'have', 'had',
  'what', 'whats', 'how', 'where', 'when', 'which', 'who', 'whether', 'if',
  'need', 'needs', 'needed', 'want', 'wants', 'give', 'show', 'tell', 'let', 'make', 'using', 'use',
  'any', 'all', 'each', 'every', 'some', 'such', 'both', 'same', 'current', 'currently', 'existing',
  'given', 'following', 'per', 'via', 'across', 'over', 'under', 'about', 'within', 'inside',
  'between', 'against', 'through', 'up', 'down', 'out', 'as', 's',
  // Closed-class request scaffolding and bare subject head nouns ("how much does a ship pay"). Modifiers, units
  // and scope words ("naval", "net", "only", "excluding") are deliberately absent: they must stay unexplained.
  'much', 'many', 'pay', 'pays', 'paid', 'cost', 'costs', 'owe', 'owes', 'owed', 'makes', 'making', 'made',
  'quote', 'ship', 'ships', 'vessel', 'vessels',
]);

// Mode words for 0/1 ports whose name is the mode ("night", "is_night"): the words that set it to 1 and to 0.
// ponytail: a small built-in table; anything else is declared per port with `values` at crystallization.
export const MODE_WORD_VALUES = Object.freeze({
  night: Object.freeze({
    night: 1,
    tonight: 1,
    overnight: 1,
    'after dark': 1,
    day: 0,
    daytime: 0,
    daylight: 0,
    'by day': 0,
  }),
  weekend: Object.freeze({ weekend: 1, weekday: 0 }),
  urgent: Object.freeze({ urgent: 1, express: 1, standard: 0 }),
});

/** Words a port name is made of: `tier_class` -> [tier, class], `lengthM` -> [length, m]. */
export function portNameWords(name) {
  return String(name || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** Lexical value map of a port: declared `values` ({word: n}) plus the mode table entry for any of its name words. */
export function portValueWords(port) {
  const out = {};
  for (const w of portNameWords(port.name)) Object.assign(out, MODE_WORD_VALUES[w] || {});
  for (const [w, v] of Object.entries(port.values || {})) out[String(w).toLowerCase()] = Number(v);
  return out;
}

// Neutral framing words that commonly appear in downstream consumer prompts ("for the slack digest")
// without altering computational semantics, scope, time window, or accounting basis.
export const BENIGN_FRAMING_TOKENS = Object.freeze(
  new Set([
    'slack', 'digest', 'portal', 'dashboard', 'json', 'markdown', 'csv', 'table', 'summary',
    'format', 'formatted', 'output', 'result', 'results', 'value', 'values', 'response', 'reply',
    'ticket', 'request', 'job', 'batch', 'scheduled', 'nightly', 'morning', 'weekly', 'team',
    'engineering', 'executive', 'leadership', 'board', 'review', 'client', 'customer',
    'total', 'overall', 'full', 'metric', 'metrics', 'figure', 'figures', 'number', 'numbers',
    'level', 'levels', 'amount', 'amounts', 'info', 'information', 'detail', 'details', 'data',
    'item', 'items', 'entry', 'entries',
    // Possessive determiners: closed-class grammar ("her annual dues"), never a demand.
    'her', 'his', 'its', 'their',
  ]),
);

// Canonical verb classes ONLY for neutral execution/inspection synonyms — never conflates domain nouns,
// compliance `audit` operations, or mutating/privileged verbs.
const ACTION_SYNONYM_MAP = Object.freeze({
  calculate: 'compute',
  calculates: 'compute',
  calculated: 'compute',
  calculating: 'compute',
  compute: 'compute',
  computes: 'compute',
  computed: 'compute',
  computing: 'compute',
  evaluate: 'compute',
  evaluates: 'compute',
  evaluated: 'compute',
  evaluating: 'compute',
  determine: 'compute',
  determines: 'compute',
  determined: 'compute',
  determining: 'compute',
  measure: 'compute',
  measures: 'compute',
  measured: 'compute',
  measuring: 'compute',
  quantify: 'compute',
  assess: 'inspect',
  assesses: 'inspect',
  assessed: 'inspect',
  assessing: 'inspect',
  inspect: 'inspect',
  inspects: 'inspect',
  inspected: 'inspect',
  inspecting: 'inspect',
  check: 'inspect',
  checks: 'inspect',
  checked: 'inspect',
  checking: 'inspect',
  audit: 'audit',
  audits: 'audit',
  audited: 'audit',
  auditing: 'audit',
  scan: 'scan',
  scans: 'scan',
  scanned: 'scan',
  scanning: 'scan',
  verify: 'verify',
  verifies: 'verify',
  verified: 'verify',
  verifying: 'verify',
  validate: 'verify',
  validates: 'verify',
  validated: 'verify',
  validating: 'verify',
  analyze: 'analyze',
  analyzes: 'analyze',
  analyzed: 'analyze',
  analyzing: 'analyze',
  analyse: 'analyze',
  rank: 'rank',
  ranks: 'rank',
  ranked: 'rank',
  ranking: 'rank',
  prioritize: 'rank',
  prioritizes: 'rank',
  prioritized: 'rank',
  prioritizing: 'rank',
  prioritise: 'rank',
  generate: 'generate',
  generates: 'generate',
  generated: 'generate',
  generating: 'generate',
  compile: 'generate',
  compiles: 'generate',
  compiled: 'generate',
  compiling: 'generate',
  produce: 'generate',
  produces: 'generate',
  produced: 'generate',
  producing: 'generate',
  synthesize: 'generate',
  synthesizes: 'generate',
  synthesized: 'generate',
  synthesizing: 'generate',
  convert: 'convert',
  converts: 'convert',
  converted: 'convert',
  converting: 'convert',
  transform: 'convert',
});

// Bounded canonical concept & unit equivalences: maps ONLY to the exact canonical stem so
// matching capabilities align while sibling/unit mismatches still fail closed.
const CONCEPT_SYNONYM_MAP = Object.freeze({
  kilogram: 'kg',
  kilograms: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  gram: 'g',
  grams: 'g',
  pound: 'lb',
  pounds: 'lb',
  lbs: 'lb',
  millisecond: 'ms',
  milliseconds: 'ms',
  msec: 'ms',
  milligram: 'mg',
  milligrams: 'mg',
  millimeter: 'mm',
  millimeters: 'mm',
  cent: 'cent',
  cents: 'cent',
  bps: 'bps',
  kwh: 'kwh',
  max: 'maximum',
  maximal: 'maximum',
  upper: 'maximum',
  topmost: 'maximum',
  peak: 'maximum',
  min: 'minimum',
  minimal: 'minimum',
  lower: 'minimum',
  bottom: 'minimum',
  diff: 'delta',
  difference: 'delta',
  differences: 'delta',
  shift: 'delta',
  shifts: 'delta',
  movement: 'delta',
  movements: 'delta',
  move: 'delta',
  moves: 'delta',
  moved: 'delta',
  moving: 'delta',
  predict: 'forecast',
  predicted: 'forecast',
  predicting: 'forecast',
  prediction: 'forecast',
  predictions: 'forecast',
  outlook: 'forecast',
  projection: 'forecast',
  projected: 'forecast',
  projecting: 'forecast',
  projections: 'forecast',
  estimate: 'forecast',
  estimated: 'forecast',
  estimating: 'forecast',
  span: 'spread',
  interval: 'spread',
  deficit: 'shortfall',
  deficits: 'shortfall',
  shortage: 'shortfall',
  shortages: 'shortfall',
  underage: 'shortfall',
  cushion: 'headroom',
  buffer: 'headroom',
  buffers: 'headroom',
  stockpile: 'reserve',
  stockpiles: 'reserve',
  allotment: 'quota',
  allowance: 'quota',
  allowances: 'quota',
  occupancy: 'utiliz',
  utilize: 'utiliz',
  utilizes: 'utiliz',
  utilized: 'utiliz',
  utilizing: 'utiliz',
  utilization: 'utiliz',
  allocate: 'allocat',
  allocates: 'allocat',
  allocated: 'allocat',
  allocating: 'allocat',
  allocation: 'allocat',
  allocations: 'allocat',
  reconcile: 'reconcil',
  reconciles: 'reconcil',
  reconciled: 'reconcil',
  reconciling: 'reconcil',
  reconciliation: 'reconcil',
  attest: 'attest',
  attests: 'attest',
  attested: 'attest',
  attesting: 'attest',
  attestation: 'attest',
  attestations: 'attest',
  attribute: 'attribut',
  attributes: 'attribut',
  attributed: 'attribut',
  attributing: 'attribut',
  attribution: 'attribut',
  retain: 'retain',
  retains: 'retain',
  retained: 'retain',
  retaining: 'retain',
  retention: 'retain',
  requisition: 'requisit',
  requisitions: 'requisit',
  requisitioned: 'requisit',
  deviation: 'variance',
  deviations: 'variance',
  fluctuation: 'variance',
  fluctuations: 'variance',
  slippage: 'drift',
  divergence: 'drift',
});

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((x) => canonicalJson(x)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function sha256Hex(value) {
  const raw = typeof value === 'string' || Buffer.isBuffer(value) ? value : canonicalJson(value);
  return createHash('sha256').update(raw).digest('hex');
}

/**
 * Deterministic morphological stemmer for domain identifiers and English prose.
 * Preserves short acronyms (`seo`, `aeo`, `ctr`, `gsc`, `kg`, `lb`, `usd`, `eur`, `sla`, `fx`).
 */
export function stemToken(raw) {
  const w = String(raw || '').toLowerCase().trim();
  if (!w) return w;
  if (Object.hasOwn(CONCEPT_SYNONYM_MAP, w)) return CONCEPT_SYNONYM_MAP[w];
  if (w.length <= 3) return w;
  if (Object.hasOwn(ACTION_SYNONYM_MAP, w)) return ACTION_SYNONYM_MAP[w];
  // Preserve exact technical tokens and prevent `production` from mangling into `product`
  if (
    w === 'robots' ||
    w === 'llms' ||
    w === 'wasm' ||
    w === 'cors' ||
    w === 'dns' ||
    w === 'tls' ||
    w === 'sogs' ||
    w === 'production'
  ) {
    return w;
  }
  if (w.endsWith('ies') && w.length > 5) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ing') && w.length > 5) {
    const base = w.slice(0, -3);
    const candidate = base.endsWith('at') || base.endsWith('iz') || base.endsWith('ut') ? `${base}e` : base;
    if (Object.hasOwn(CONCEPT_SYNONYM_MAP, candidate)) return CONCEPT_SYNONYM_MAP[candidate];
    if (Object.hasOwn(ACTION_SYNONYM_MAP, candidate)) return ACTION_SYNONYM_MAP[candidate];
    return candidate;
  }
  if (w.endsWith('ed') && !w.endsWith('eed') && w.length > 5) {
    const base = w.slice(0, -2);
    const candidate = base.endsWith('at') || base.endsWith('iz') || base.endsWith('ut') ? `${base}e` : base;
    if (Object.hasOwn(CONCEPT_SYNONYM_MAP, candidate)) return CONCEPT_SYNONYM_MAP[candidate];
    if (Object.hasOwn(ACTION_SYNONYM_MAP, candidate)) return ACTION_SYNONYM_MAP[candidate];
    return candidate;
  }
  if (w.endsWith('tion') && w.length > 6) return w.slice(0, -3);
  if (w.endsWith('es') && w.length > 5 && (w.endsWith('ches') || w.endsWith('shes') || w.endsWith('xes') || w.endsWith('sses'))) {
    return w.slice(0, -2);
  }
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length > 4) {
    const singular = w.slice(0, -1);
    if (Object.hasOwn(CONCEPT_SYNONYM_MAP, singular)) return CONCEPT_SYNONYM_MAP[singular];
    if (Object.hasOwn(ACTION_SYNONYM_MAP, singular)) return ACTION_SYNONYM_MAP[singular];
    return singular;
  }
  return w;
}

/**
 * Splits camelCase, PascalCase, snake_case, kebab-case, slash/dot namespaces, and prose into
 * normalized lowercase tokens + stems while preserving standard technical compounds and multi-word units.
 */
export function tokenizeSemanticText(input, { keepStopWords = false } = {}) {
  const preNormalized = String(input || '')
    .replace(/\b(?:WebGL|webgl)\b/g, 'webgl')
    .replace(/\b(?:Three\.?js|ThreeJS|threejs)\b/gi, 'threejs')
    .replace(/\b(?:PlayCanvas|playcanvas)\b/gi, 'playcanvas')
    .replace(/\b(?:JavaScript|javascript)\b/gi, 'javascript')
    .replace(/\b(?:TypeScript|typescript)\b/gi, 'typescript')
    .replace(/\b(?:Next\.?js|NextJS|nextjs)\b/gi, 'nextjs')
    .replace(/\b(?:GraphQL|graphql)\b/gi, 'graphql')
    .replace(/\b(?:OAuth|oauth)\b/gi, 'oauth')
    .replace(/\bbasis[\s-]+points?\b/gi, 'bps')
    .replace(/\bkilowatt[\s-]+hours?\b/gi, 'kwh');

  const raw = preNormalized
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase();

  // Extract domain-like hostnames before splitting dots (`islx.dev`, `guardefi.net`, `robots.txt`, `llms.txt`)
  const specialCompounds = [];
  const scrubbed = raw.replace(/\b([a-z0-9-]+\.(?:txt|islx|isl|json|wasm|dev|net|ai|io|com|org))\b/g, (m) => {
    specialCompounds.push(m);
    return ` ${m.replace('.', '_')} `;
  });

  const parts = scrubbed.split(/[^a-z0-9_]+/).filter(Boolean);
  const tokens = [];
  for (const part of parts) {
    const subParts = part.split('_').filter(Boolean);
    if (part.includes('_')) {
      tokens.push(part); // preserve compound e.g. `robots_txt`, `read_only`
      // Typed rule constants (`const_threshold_day_30_day`) are atomic: their digits must not leak as stems.
      if (part.startsWith('const_')) continue;
    }
    for (const sp of subParts) {
      if (!keepStopWords && STOP_WORDS.has(sp)) continue;
      tokens.push(stemToken(sp));
    }
  }
  for (const sc of specialCompounds) {
    tokens.push(sc);
  }
  return tokens;
}

export function normalizePortDescriptor(port, direction = 'input') {
  if (typeof port === 'string') {
    return {
      name: port,
      direction,
      sort: 'Any',
      dimension: null,
      unit: null,
      accountingBasis: null,
      roundingMode: null,
      min: null,
      max: null,
      required: direction === 'input' ? false : true,
      tokens: tokenizeSemanticText(port),
    };
  }
  const sem = port.semanticType || port;
  const name = String(port.name || sem.concept || 'value');
  const sort = String(port.sort || sem.primitiveSort || 'Any');
  const dimension = sem.dimension ? String(sem.dimension).toLowerCase() : null;
  const unit = sem.unit ? String(sem.unit).toLowerCase() : null;
  const accountingBasis = sem.accountingBasis ? String(sem.accountingBasis).toLowerCase() : null;
  const roundingMode = sem.roundingMode ? String(sem.roundingMode).toLowerCase() : null;
  const min = Number.isFinite(port.min) ? Number(port.min) : null;
  const max = Number.isFinite(port.max) ? Number(port.max) : null;
  const required = port.required !== undefined ? Boolean(port.required) : false;

  // Cue words (`class` for `berth_class`) and value words (`daylight` -> 0) are request vocabulary this port
  // consumes when it binds, so they count as explained.
  const cues = Array.isArray(port.cues) ? [...new Set(port.cues.map((c) => String(c).toLowerCase()))] : [];
  const values =
    port.values && typeof port.values === 'object' && !Array.isArray(port.values)
      ? Object.fromEntries(Object.entries(port.values).map(([w, v]) => [String(w).toLowerCase(), Number(v)]))
      : null;
  const valueWords = Object.keys(portValueWords({ name, values }));
  const tokSource = [name, dimension, unit, accountingBasis, sem.concept, ...cues, ...valueWords].filter(Boolean).join(' ');
  return {
    name,
    direction,
    sort,
    dimension,
    unit,
    accountingBasis,
    roundingMode,
    min,
    max,
    required,
    ...(cues.length ? { cues } : {}),
    ...(values ? { values } : {}),
    tokens: [...new Set(tokenizeSemanticText(tokSource))],
  };
}

/**
 * Validates and normalizes a Structured Semantic Capability Signature (`islx.capability-signature/v1`).
 */
export function defineCapabilitySignature(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Capability signature definition must be an object.');
  }
  const capabilityId = String(raw.capabilityId || raw.id || '').trim();
  if (!capabilityId) {
    throw new Error('Capability signature requires a non-empty capabilityId.');
  }
  const namespace = String(raw.namespace || '@islx/capabilities').trim();
  const version = String(raw.version || '1.0.0').trim();
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error(`Capability "${capabilityId}" has invalid SemVer "${version}".`);
  }
  const status = String(raw.status || 'active').toLowerCase();
  if (!VALID_CAPABILITY_STATUSES.has(status)) {
    throw new Error(`Capability "${capabilityId}" has invalid status "${status}".`);
  }
  const executionMode = String(raw.executionMode || 'deterministic').toLowerCase();
  if (!VALID_EXECUTION_MODES.has(executionMode)) {
    throw new Error(`Capability "${capabilityId}" has invalid executionMode "${executionMode}".`);
  }
  const permissionScope = String(raw.permissionScope || 'read_only').toLowerCase();
  if (!Object.hasOwn(PERMISSION_SCOPE_RANK, permissionScope)) {
    throw new Error(`Capability "${capabilityId}" has invalid permissionScope "${permissionScope}".`);
  }

  const title = String(raw.title || capabilityId).trim();
  const summary = String(raw.summary || raw.description || title).trim();

  const typedInputs = (raw.typedInputs || raw.inputs || []).map((p) => normalizePortDescriptor(p, 'input'));
  const typedOutputs = (raw.typedOutputs || raw.outputs || []).map((p) => normalizePortDescriptor(p, 'output'));

  const actionVerbs = [
    ...new Set(
      (raw.actionVerbs || [])
        .flatMap((v) => tokenizeSemanticText(v))
        .concat(tokenizeSemanticText(title).filter((t) => Object.values(ACTION_SYNONYM_MAP).includes(t))),
    ),
  ];

  const domainFacets = [
    ...new Set((raw.domainFacets || raw.tags || []).flatMap((f) => tokenizeSemanticText(f))),
  ];

  const entityTargets = [
    ...new Set((raw.entityTargets || []).flatMap((e) => tokenizeSemanticText(e))),
  ];

  const triggerPhrases = [
    ...new Set(
      (raw.triggerPhrases || [])
        .map((p) => String(p || '').trim().toLowerCase())
        .filter((p) => p.length >= 3),
    ),
  ];

  const excludedConcepts = [
    ...new Set((raw.excludedConcepts || []).map((c) => String(c || '').trim().toLowerCase()).filter(Boolean)),
  ];
  // Only atomic single-word exclusions go into `excludedStems`; compound exclusions like
  // `production_mutation`, `destructive_change`, or `waive_gate` require all constituent stems
  // to appear so benign words (`product`, `change`, `gate`) are never spuriously vetoed.
  const atomicExcluded = excludedConcepts.filter((c) => !/[\s_-]/.test(c));
  const compoundExcluded = excludedConcepts.filter((c) => /[\s_-]/.test(c));
  const excludedStems = new Set(atomicExcluded.flatMap((c) => tokenizeSemanticText(c)));
  const excludedCompoundGroups = compoundExcluded
    .map((c) => [...new Set(tokenizeSemanticText(c).filter((t) => !t.includes('_')))])
    .filter((grp) => grp.length >= 2);

  const preconditions = (raw.preconditions || []).map(String);
  const postconditions = (raw.postconditions || []).map(String);
  const invariants = (raw.invariants || []).map(String);

  const dependencies = (raw.dependencies || []).map((dep) =>
    typeof dep === 'string'
      ? { capabilityId: dep, versionRange: '*', optional: false }
      : {
          capabilityId: String(dep.capabilityId),
          versionRange: String(dep.versionRange || '*'),
          optional: Boolean(dep.optional),
        },
  );

  const allowedDomains = Array.isArray(raw.allowedDomains)
    ? [...new Set(raw.allowedDomains.map((d) => String(d).toLowerCase()))]
    : null;

  const environmentalBindings = raw.environmentalBindings
    ? {
        contractSha256: raw.environmentalBindings.contractSha256 || null,
        requirementSha256: raw.environmentalBindings.requirementSha256 || null,
        authorityScopeHash: raw.environmentalBindings.authorityScopeHash || null,
        dependencySliceHash: raw.environmentalBindings.dependencySliceHash || null,
        envSchemaHash: raw.environmentalBindings.envSchemaHash || null,
        leaseExpiresAtMs: Number.isFinite(raw.environmentalBindings.leaseExpiresAtMs)
          ? Number(raw.environmentalBindings.leaseExpiresAtMs)
          : null,
      }
    : null;

  // Project Zero Trip: institutional rule bindings, declared semantic constants, polarity metadata.
  const ruleBindings =
    raw.ruleBindings && typeof raw.ruleBindings === 'object' && Object.keys(raw.ruleBindings).length > 0
      ? Object.freeze(Object.fromEntries(Object.entries(raw.ruleBindings).map(([k, v]) => [String(k), String(v)])))
      : null;
  const semanticConstants = [...new Set((raw.semanticConstants || []).map((c) => String(c).trim()).filter(Boolean))];
  const polarityTag = raw.polarityTag ? String(raw.polarityTag) : null;
  // Stored capabilities whose code this one calls (a composite over its parts). Ranking metadata only: the parts are
  // inlined into this capability's artifact, so it is not a dependency DAG to plan.
  const composedOf = [...new Set((raw.composedOf || []).map(String))].sort();
  const polarity =
    raw.polarity && typeof raw.polarity === 'object'
      ? Object.freeze({ sign: raw.polarity.sign ?? null, sample: raw.polarity.sample ?? null, output: raw.polarity.output ?? null })
      : null;

  // De-parameterized indexing: incidental example numbers never enter postings; rule-defining
  // constants (thresholds, circulars, versions, bands) become typed `const_<family>_<value>` stems.
  const titleDeparam = deparameterizeText(title, { preserveRuleConstants: true });
  const summaryDeparam = deparameterizeText(summary, { preserveRuleConstants: true, stripExamples: true });
  const triggerDeparams = triggerPhrases.map((p) => deparameterizeText(p, { preserveRuleConstants: true }));
  const constantDeparams = semanticConstants.map((c) => deparameterizeText(c, { preserveRuleConstants: true }));
  const ruleConstantEntries = [titleDeparam, summaryDeparam, ...triggerDeparams, ...constantDeparams].flatMap(
    (d) => d.ruleConstants,
  );
  const ruleConstantsByFamily = groupRuleConstantsByFamily(ruleConstantEntries);
  const ruleConstantTokens = [...new Set(ruleConstantEntries.map((rc) => rc.token))];

  const idTokens = tokenizeSemanticText(capabilityId);
  const titleTokens = tokenizeSemanticText(titleDeparam.deparameterizedText);
  const summaryTokens = tokenizeSemanticText(summaryDeparam.deparameterizedText);
  const ioTokens = [
    ...typedInputs.flatMap((p) => p.tokens),
    ...typedOutputs.flatMap((p) => p.tokens),
  ];
  const contractTokens = [
    ...preconditions.flatMap((p) => tokenizeSemanticText(p)),
    ...postconditions.flatMap((p) => tokenizeSemanticText(p)),
  ];

  const allPositiveStems = new Set([
    ...idTokens,
    ...titleTokens,
    ...summaryTokens,
    ...actionVerbs,
    ...domainFacets,
    ...entityTargets,
    ...ioTokens,
    ...contractTokens,
    ...triggerDeparams.flatMap((d) => tokenizeSemanticText(d.deparameterizedText)),
    ...ruleConstantTokens,
  ]);

  const portKey = `${typedInputs
    .map((i) => `${i.name}:${i.sort ?? i.type ?? '?'}`)
    .sort()
    .join(',')}->${typedOutputs.map((o) => o.sort ?? o.type ?? '?').join(',')}`;

  const corePayload = {
    schema: CAPABILITY_SIGNATURE_SCHEMA,
    capabilityId,
    namespace,
    version,
    status,
    executionMode,
    permissionScope,
    title,
    summary,
    actionVerbs,
    domainFacets,
    entityTargets,
    triggerPhrases,
    excludedConcepts,
    typedInputs,
    typedOutputs,
    preconditions,
    postconditions,
    invariants,
    dependencies,
    allowedDomains,
    environmentalBindings,
    assuranceTier: raw.assuranceTier || (executionMode === 'deterministic' ? 'PROVEN_OR_DETERMINISTIC' : 'HYBRID_CONTRACT_GATED'),
    publisherId: raw.publisherId || null,
    artifactDigests: raw.artifactDigests || null,
    // Only hashed when present, so pre-existing signature digests stay stable.
    ...(ruleBindings ? { ruleBindings } : {}),
    ...(semanticConstants.length > 0 ? { semanticConstants } : {}),
    ...(polarityTag ? { polarityTag } : {}),
    ...(composedOf.length > 0 ? { composedOf } : {}),
  };

  const signatureSha256 = sha256Hex(corePayload);

  return Object.freeze({
    ...corePayload,
    key: `${capabilityId}@${version}`,
    signatureSha256,
    ruleBindings,
    semanticConstants,
    polarityTag,
    polarity,
    composedOf,
    _indexed: Object.freeze({
      portKey,
      ruleConstantsByFamily,
      ruleConstantTokens,
      triggerPhrasesDeparam: triggerDeparams.map((d) => d.deparameterizedText.toLowerCase()),
      idTokens,
      titleTokens,
      summaryTokens,
      ioTokens,
      contractTokens,
      allPositiveStems,
      excludedStems,
      excludedCompoundGroups,
    }),
    invokeFn: typeof raw.invokeFn === 'function' ? raw.invokeFn : null,
  });
}

/**
 * Imports all abilities from an `islx.ability-pack/v1` manifest into structured capability signatures.
 */
export function importAbilityPackManifest(manifest, { allowedDomains = null, environmentalBindings = null, extraMetadataByAbilityId = {} } = {}) {
  if (!manifest || manifest.schema !== 'islx.ability-pack/v1' || !Array.isArray(manifest.abilities)) {
    throw new Error('Expected a valid islx.ability-pack/v1 manifest with an abilities[] array.');
  }
  const abilityIds = new Set(manifest.abilities.map((a) => a.id));
  return manifest.abilities.map((ab) => {
    const extra = extraMetadataByAbilityId[ab.id] || {};
    // Infer intra-pack dependencies from input names (e.g., `auditResult` -> `<prefix>.audit`, `receipts` -> upstream pack stages)
    const inferredDeps = [];
    const prefix = ab.id.includes('.') ? ab.id.split('.')[0] : null;
    if (prefix) {
      for (const inp of ab.inputs || []) {
        const inpName = typeof inp === 'string' ? inp : inp.name;
        const m = String(inpName || '').match(/^([a-z]+)Result$/);
        if (m) {
          const candidateDep = `${prefix}.${m[1]}`;
          if (abilityIds.has(candidateDep) && candidateDep !== ab.id) {
            inferredDeps.push(candidateDep);
          }
        }
      }
      if (ab.id === `${prefix}.report` && inferredDeps.length === 0) {
        for (const cand of [`${prefix}.audit`, `${prefix}.search`, `${prefix}.claims`, `${prefix}.opportunities`]) {
          if (abilityIds.has(cand) && cand !== ab.id) inferredDeps.push(cand);
        }
      }
    }

    return defineCapabilitySignature({
      capabilityId: ab.id,
      namespace: manifest.namespace && !manifest.namespace.startsWith('@ship-gate/') ? manifest.namespace : `@islx/${manifest.packId}`,
      version: ab.version || manifest.version || '1.0.0',
      status: 'active',
      executionMode: ab.executionMode || 'deterministic',
      permissionScope: extra.permissionScope || ab.permissionScope || manifest.defaultPermissionMode || 'read_only',
      title: ab.title || ab.id,
      summary: extra.summary || `${ab.title || ab.id} (${ab.islBehavior || ab.id})`,
      actionVerbs: extra.actionVerbs || [],
      domainFacets: [...(extra.domainFacets || []), manifest.category, ab.islBehavior, ab.optionalInferenceStage].filter(Boolean),
      entityTargets: extra.entityTargets || ab.outputs || [],
      triggerPhrases: extra.triggerPhrases || [],
      excludedConcepts: [...(manifest.requiresApprovalFor || []), ...(extra.excludedConcepts || [])],
      typedInputs: ab.inputs || [],
      typedOutputs: ab.outputs || [],
      preconditions: ab.preconditions || [],
      postconditions: ab.postconditions || [],
      invariants: ab.invariants || [],
      dependencies: extra.dependencies || inferredDeps,
      allowedDomains: extra.allowedDomains || allowedDomains,
      environmentalBindings: extra.environmentalBindings || environmentalBindings,
      publisherId: manifest.publisher?.id || null,
    });
  });
}

/**
 * Imports a `compounding-capital` Semantic Capability / Adapter bundle into a resolver signature.
 */
export function importSemanticCapabilityBundle(bundle) {
  const m = bundle?.manifest;
  if (!m || !m.capId) {
    throw new Error('Expected a valid semantic capability bundle with manifest.capId.');
  }
  const sc = m.semanticContract || {};
  const isAdapter = m.capabilityKind === 'VERIFIED_SEMANTIC_ADAPTER';
  const isComposite = m.capabilityKind === 'COMPOSITE_VERIFIED_GRAPH';

  const typedInputs = (sc.inputs || []).map((inp) => ({
    name: inp.name,
    sort: inp.semanticType?.primitiveSort || 'Int',
    dimension: inp.semanticType?.dimension || null,
    unit: inp.semanticType?.unit || null,
    accountingBasis: inp.semanticType?.accountingBasis || null,
    roundingMode: inp.semanticType?.roundingMode || null,
    required: true,
  }));

  const typedOutputs = sc.output
    ? [
        {
          name: sc.output.name,
          sort: sc.output.semanticType?.primitiveSort || 'Int',
          dimension: sc.output.semanticType?.dimension || null,
          unit: sc.output.semanticType?.unit || null,
          accountingBasis: sc.output.semanticType?.accountingBasis || null,
          roundingMode: sc.output.semanticType?.roundingMode || null,
          required: true,
        },
      ]
    : [];

  return defineCapabilitySignature({
    capabilityId: m.capId,
    namespace: sc.output?.semanticType?.namespace || '@islx/verified',
    version: m.version || sc.version || '1.0.0',
    status: 'active',
    executionMode: isAdapter ? 'adapter' : isComposite ? 'composite' : 'deterministic',
    permissionScope: 'pure',
    title: m.title || m.capId,
    summary: m.description || m.capId,
    domainFacets: [
      ...(typedInputs.map((i) => i.dimension).filter(Boolean)),
      ...(typedOutputs.map((o) => o.dimension).filter(Boolean)),
    ],
    entityTargets: [
      ...(typedInputs.map((i) => i.name)),
      ...(typedOutputs.map((o) => o.name)),
    ],
    typedInputs,
    typedOutputs,
    preconditions: sc.preconditionsSmt || [],
    postconditions: sc.postconditionsSmt || [],
    assuranceTier: 'PROVEN_DUAL_SMT_WASM',
    environmentalBindings: {
      contractSha256: m.contractsHash || null,
      requirementSha256: null,
      authorityScopeHash: null,
      dependencySliceHash: null,
      envSchemaHash: null,
      leaseExpiresAtMs: null,
    },
    artifactDigests: {
      bundleSha256: bundle.bundleSha256 || null,
      wasmSha256: m.wasmSha256 || null,
    },
  });
}
