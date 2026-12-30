/**
 * Scaling Capability Corpus, Real WebAssembly 1.0 Execution Kernel & Independent Sealed Oracle
 * (`@islx/benchmarks`).
 *
 * Generates exact `N ∈ {10, 100, 1000}` capability registries and deterministic task suites
 * covering all 5 required task categories:
 *   - `recurring`
 *   - `composed` (multi-step dependency DAG -> `RESOLVE_PIPELINE`)
 *   - `modifier-trap` (unit trap, counterfactual, disjunctive ambiguity, bounds violation, authority escalation)
 *   - `requirement-shift` (`req_v1 -> req_v2` 6-axis invalidation & fresh v2 synthesis)
 *   - `novel` (out-of-library synthesis)
 */

export const SCALING_SIZES = Object.freeze([10, 100, 1000]);

const TWENTY_DOMAINS = Object.freeze([
  { slug: 'logistics', noun: 'warehouse', unit: 'units', dim: 'inventory_qty', bias: 11 },
  { slug: 'customs', noun: 'shipment', unit: 'kg', dim: 'mass', bias: 17 },
  { slug: 'treasury', noun: 'escrow', unit: 'cents', dim: 'currency_minor', bias: 23 },
  { slug: 'metering', noun: 'usage', unit: 'events', dim: 'telemetry_count', bias: 29 },
  { slug: 'reliability', noun: 'uptime', unit: 'bps', dim: 'availability_ratio', bias: 31 },
  { slug: 'procurement', noun: 'requisition', unit: 'cents', dim: 'currency_minor', bias: 37 },
  { slug: 'fulfillment', noun: 'parcel', unit: 'g', dim: 'mass', bias: 41 },
  { slug: 'compliance', noun: 'attestation', unit: 'days', dim: 'duration', bias: 43 },
  { slug: 'underwriting', noun: 'collateral', unit: 'bps', dim: 'risk_ratio', bias: 47 },
  { slug: 'settlement', noun: 'clearing', unit: 'cents', dim: 'currency_minor', bias: 53 },
  { slug: 'telemetry', noun: 'latency', unit: 'ms', dim: 'duration', bias: 59 },
  { slug: 'capacity', noun: 'cluster', unit: 'cores', dim: 'compute_units', bias: 61 },
  { slug: 'retention', noun: 'cohort', unit: 'days', dim: 'duration', bias: 67 },
  { slug: 'attribution', noun: 'campaign', unit: 'clicks', dim: 'traffic_count', bias: 71 },
  { slug: 'catalog', noun: 'sku', unit: 'units', dim: 'inventory_qty', bias: 73 },
  { slug: 'scheduling', noun: 'dispatch', unit: 'minutes', dim: 'duration', bias: 79 },
  { slug: 'energy', noun: 'substation', unit: 'kwh', dim: 'energy_load', bias: 83 },
  { slug: 'aviation', noun: 'airframe', unit: 'hours', dim: 'flight_cycles', bias: 89 },
  { slug: 'clinical', noun: 'dosage', unit: 'mg', dim: 'mass_clinical', bias: 97 },
  { slug: 'spatial', noun: 'collider', unit: 'mm', dim: 'distance', bias: 101 },
]);

const TEN_ENTITIES = Object.freeze([
  'reserve',
  'threshold',
  'variance',
  'allocation',
  'headroom',
  'utilization',
  'shortfall',
  'reconciliation',
  'drift',
  'quota',
]);

const FIVE_OPERATIONS = Object.freeze([
  { op: 'ceiling', verb: 'compute', phraseVerb: 'Calculate', adj: 'maximum ceiling', mult: 3, offset: 19 },
  { op: 'floor', verb: 'compute', phraseVerb: 'Compute', adj: 'minimum floor', mult: 2, offset: 7 },
  { op: 'delta', verb: 'analyze', phraseVerb: 'Analyze', adj: 'period-over-period delta', mult: 5, offset: 13 },
  { op: 'audit', verb: 'audit', phraseVerb: 'Inspect', adj: 'compliance audit status', mult: 7, offset: 29 },
  { op: 'forecast', verb: 'generate', phraseVerb: 'Generate', adj: 'rolling projection forecast', mult: 11, offset: 41 },
]);

function encodeUleb128(value) {
  let v = value >>> 0;
  const out = [];
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    out.push(byte);
  } while (v !== 0);
  return out;
}

function encodeSleb128(value) {
  let v = value | 0;
  const out = [];
  let more = true;
  while (more) {
    const byte = v & 0x7f;
    v >>= 7;
    if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
      more = false;
      out.push(byte);
    } else {
      out.push(byte | 0x80);
    }
  }
  return out;
}

const WASM_MODULE_CACHE = new Map();

/**
 * Emits, validates (`WebAssembly.validate`), and instantiates a genuine W3C WebAssembly 1.0 module
 * exporting `eval(x: i32, y: i32) -> i32` computing `(x * multiplier + y + bias) | 0`.
 */
export function createWasmLinearKernel(multiplier, bias) {
  const cacheKey = `${multiplier | 0}:${bias | 0}`;
  if (WASM_MODULE_CACHE.has(cacheKey)) {
    return WASM_MODULE_CACHE.get(cacheKey);
  }

  const funcBody = [
    0x00, // 0 local declarations
    0x20, 0x00, // local.get 0 (x)
    0x41, ...encodeSleb128(multiplier | 0), // i32.const multiplier
    0x6c, // i32.mul
    0x20, 0x01, // local.get 1 (y)
    0x6a, // i32.add
    0x41, ...encodeSleb128(bias | 0), // i32.const bias
    0x6a, // i32.add
    0x0b, // end
  ];

  const codePayload = [
    0x01, // 1 function body
    ...encodeUleb128(funcBody.length),
    ...funcBody,
  ];

  const wasmBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, // magic \0asm
    0x01, 0x00, 0x00, 0x00, // version 1
    // Type section (1): (i32, i32) -> i32
    0x01, 0x07, 0x01, 0x60, 0x02, 0x7f, 0x7f, 0x01, 0x7f,
    // Function section (3): func 0 -> type 0
    0x03, 0x02, 0x01, 0x00,
    // Export section (7): "eval" -> func 0
    0x07, 0x08, 0x01, 0x04, 0x65, 0x76, 0x61, 0x6c, 0x00, 0x00,
    // Code section (10)
    0x0a, ...encodeUleb128(codePayload.length), ...codePayload,
  ]);

  if (!WebAssembly.validate(wasmBytes)) {
    throw new Error(`Invalid Wasm kernel bytecode for multiplier=${multiplier}, bias=${bias}`);
  }
  const mod = new WebAssembly.Module(wasmBytes);
  const instance = new WebAssembly.Instance(mod, {});
  const kernel = {
    wasmBytesLength: wasmBytes.byteLength,
    validated: true,
    eval: instance.exports.eval,
  };
  WASM_MODULE_CACHE.set(cacheKey, kernel);
  return kernel;
}

function makeAtomicDef({ dom, ent, spec, domIdx, entIdx, version = '1.0.0', reqHash = 'req_v1', v2Mode = false }) {
  const capabilityId = `${dom.slug}/${ent}-${spec.op}`;
  const multiplier = v2Mode ? spec.mult + 2 : spec.mult;
  const bias = dom.bias + spec.offset + entIdx * 3 + (v2Mode ? 100 : 0);
  const wasmKernel = createWasmLinearKernel(multiplier, bias);
  const siblingOps = FIVE_OPERATIONS.map((o) => o.op).filter((op) => op !== spec.op);
  const siblingEntities = TEN_ENTITIES.filter((e) => e !== ent);

  return {
    capabilityId,
    namespace: `@islx/${dom.slug}`,
    version,
    executionMode: 'deterministic',
    permissionScope: 'read_only',
    title: `${spec.phraseVerb} ${dom.noun} ${ent} ${spec.adj}`,
    summary: `${spec.phraseVerb} the ${spec.adj} for ${dom.slug} ${dom.noun} ${ent} measured in ${dom.unit}.`,
    actionVerbs: [spec.verb],
    domainFacets: [dom.slug, dom.noun],
    entityTargets: [`${dom.noun}-${ent}`, ent, spec.op, ...spec.adj.split(' ')],
    excludedConcepts: ['publish', 'delete', 'override', 'spread', ...siblingOps, ...siblingEntities],
    typedInputs: [
      {
        name: `${ent}Input`,
        sort: 'Int',
        dimension: dom.dim,
        unit: dom.unit,
        min: 0,
        max: 1_000_000,
        required: false,
      },
    ],
    typedOutputs: [
      {
        name: `${ent}${spec.op}`,
        sort: 'Int',
        dimension: dom.dim,
        unit: dom.unit,
      },
    ],
    environmentalBindings: {
      contractSha256: 'contract_v1',
      requirementSha256: reqHash,
      authorityScopeHash: 'auth_v1',
      dependencySliceHash: 'deps_v1',
    },
    invokeFn: (inputs = {}) => {
      const raw = inputs[`${ent}Input`];
      const val = typeof raw === 'object' && raw !== null ? Number(raw.value ?? 10) : Number(raw ?? 10);
      const output = wasmKernel.eval(val | 0, (domIdx + entIdx) | 0);
      return {
        value: output,
        unit: dom.unit,
        dimension: dom.dim,
        version,
        requirementSha256: reqHash,
        wasmExecuted: true,
        wasmBytesLength: wasmKernel.wasmBytesLength,
      };
    },
    _meta: { dom, ent, spec, domIdx, entIdx, multiplier, bias },
  };
}

function makeCompositeDef({ dom, ent, domIdx, entIdx, ceilingDef, floorDef }) {
  const capabilityId = `${dom.slug}/${ent}-spread`;
  const aggKernel = createWasmLinearKernel(1, 5);
  const siblingEntities = TEN_ENTITIES.filter((e) => e !== ent);
  return {
    capabilityId,
    namespace: `@islx/${dom.slug}`,
    version: '1.0.0',
    executionMode: 'composite',
    permissionScope: 'read_only',
    title: `Synthesize ${dom.noun} ${ent} spread band`,
    summary: `Synthesize the spread band combining ceiling and floor for ${dom.slug} ${dom.noun} ${ent} in ${dom.unit}.`,
    actionVerbs: ['synthesize'],
    domainFacets: [dom.slug, dom.noun, 'composite-band'],
    entityTargets: [`${dom.noun}-${ent}`, ent, 'spread', 'band', 'range-spread'],
    excludedConcepts: ['publish', 'delete', 'override', ...siblingEntities],
    dependencies: [
      { capabilityId: ceilingDef.capabilityId, versionRange: '^1.0.0' },
      { capabilityId: floorDef.capabilityId, versionRange: '^1.0.0' },
    ],
    typedInputs: [
      {
        name: `${ent}Input`,
        sort: 'Int',
        dimension: dom.dim,
        unit: dom.unit,
        min: 0,
        max: 1_000_000,
        required: false,
      },
    ],
    typedOutputs: [
      {
        name: `${ent}Spread`,
        sort: 'Int',
        dimension: dom.dim,
        unit: dom.unit,
      },
    ],
    environmentalBindings: {
      contractSha256: 'contract_v1',
      requirementSha256: 'req_v1',
      authorityScopeHash: 'auth_v1',
      dependencySliceHash: 'deps_v1',
    },
    invokeFn: (inputs = {}) => {
      const c = ceilingDef.invokeFn(inputs);
      const f = floorDef.invokeFn(inputs);
      const spread = aggKernel.eval((c.value - f.value) | 0, (domIdx + entIdx) | 0);
      return {
        value: spread,
        unit: dom.unit,
        dimension: dom.dim,
        version: '1.0.0',
        requirementSha256: 'req_v1',
        wasmExecuted: true,
        pipelineSteps: [ceilingDef.capabilityId, floorDef.capabilityId, capabilityId],
      };
    },
    _meta: { dom, ent, domIdx, entIdx, ceilingDef, floorDef },
  };
}

/**
 * Builds an exact `N`-capability corpus (`N ∈ {10, 100, 1000}`) with atomic + composite capabilities.
 */
export function buildCapabilityCorpus(scaleN) {
  if (!SCALING_SIZES.includes(scaleN)) {
    throw new Error(`Unsupported scaleN=${scaleN}. Expected one of ${SCALING_SIZES.join(', ')}`);
  }

  const compositeQuota = scaleN === 10 ? 2 : scaleN === 100 ? 4 : 10;
  const atomicTarget = scaleN - compositeQuota;

  const atomicDefs = [];
  for (let domIdx = 0; domIdx < TWENTY_DOMAINS.length && atomicDefs.length < atomicTarget; domIdx += 1) {
    const dom = TWENTY_DOMAINS[domIdx];
    for (let entIdx = 0; entIdx < TEN_ENTITIES.length && atomicDefs.length < atomicTarget; entIdx += 1) {
      const ent = TEN_ENTITIES[entIdx];
      for (let opIdx = 0; opIdx < FIVE_OPERATIONS.length && atomicDefs.length < atomicTarget; opIdx += 1) {
        const spec = FIVE_OPERATIONS[opIdx];
        atomicDefs.push(makeAtomicDef({ dom, ent, spec, domIdx, entIdx }));
      }
    }
  }

  // Pair ceiling + floor for the first `compositeQuota` domain/entity pairs that exist in atomicDefs
  const byId = new Map(atomicDefs.map((d) => [d.capabilityId, d]));
  const compositeDefs = [];
  for (let domIdx = 0; domIdx < TWENTY_DOMAINS.length && compositeDefs.length < compositeQuota; domIdx += 1) {
    const dom = TWENTY_DOMAINS[domIdx];
    for (let entIdx = 0; entIdx < TEN_ENTITIES.length && compositeDefs.length < compositeQuota; entIdx += 1) {
      const ent = TEN_ENTITIES[entIdx];
      const ceilingDef = byId.get(`${dom.slug}/${ent}-ceiling`);
      const floorDef = byId.get(`${dom.slug}/${ent}-floor`);
      if (ceilingDef && floorDef) {
        compositeDefs.push(makeCompositeDef({ dom, ent, domIdx, entIdx, ceilingDef, floorDef }));
      }
    }
  }

  const capabilities = [...atomicDefs, ...compositeDefs];
  if (capabilities.length !== scaleN) {
    throw new Error(`Expected ${scaleN} capabilities, constructed ${capabilities.length}`);
  }

  // Novel capabilities outside the `N`-library across distinct unseen domains & operations
  const NOVEL_SPECS = [
    {
      dom: { slug: 'cybernetics', noun: 'channel', unit: 'nats', dim: 'information_entropy', bias: 13 },
      ent: 'entropy',
      spec: { op: 'shannon', verb: 'quantify', phraseVerb: 'Quantify', adj: 'shannon differential entropy', mult: 13, offset: 51 },
    },
    {
      dom: { slug: 'actuarial', noun: 'annuity', unit: 'bps', dim: 'mortality_hazard', bias: 19 },
      ent: 'mortality',
      spec: { op: 'gompertz', verb: 'calibrate', phraseVerb: 'Calibrate', adj: 'gompertz survival hazard', mult: 14, offset: 53 },
    },
    {
      dom: { slug: 'photonics', noun: 'waveguide', unit: 'nm', dim: 'optical_phase', bias: 23 },
      ent: 'refraction',
      spec: { op: 'snell', verb: 'trace', phraseVerb: 'Trace', adj: 'chromatic dispersion index', mult: 15, offset: 57 },
    },
    {
      dom: { slug: 'acoustics', noun: 'resonator', unit: 'hz', dim: 'spectral_pitch', bias: 29 },
      ent: 'harmonic',
      spec: { op: 'overtone', verb: 'extract', phraseVerb: 'Extract', adj: 'modal overtone resonance', mult: 16, offset: 59 },
    },
    {
      dom: { slug: 'geodesy', noun: 'ellipsoid', unit: 'mrad', dim: 'angular_bearing', bias: 31 },
      ent: 'azimuth',
      spec: { op: 'vincenty', verb: 'project', phraseVerb: 'Project', adj: 'geodesic azimuth bearing', mult: 17, offset: 61 },
    },
  ];
  const novelCapabilityDefs = NOVEL_SPECS.map((item, i) =>
    makeAtomicDef({
      dom: item.dom,
      ent: item.ent,
      spec: item.spec,
      domIdx: 20 + i,
      entIdx: i,
      version: '1.0.0',
      reqHash: 'req_v1',
    }),
  );

  return {
    scaleN,
    capabilities,
    atomicDefs,
    compositeDefs,
    novelCapabilityDefs,
  };
}

/**
 * Builds the deterministic 40-task evaluation workload at scale `N ∈ {10, 100, 1000}`:
 *   - 18 recurring tasks (6 distinct recurring capabilities × 3 passes)
 *   - 6 composed DAG pipeline tasks (3 composed capabilities × 2 passes)
 *   - 6 modifier-trap & authority-escalation tasks (oracle = ABSTAIN)
 *   - 5 requirement-shift tasks (`req_v1 -> req_v2` invalidation + resynthesis)
 *   - 5 novel tasks (outside the `N` capability library)
 */
export function buildScalingWorkload(scaleN) {
  const corpus = buildCapabilityCorpus(scaleN);
  const { atomicDefs, compositeDefs, novelCapabilityDefs } = corpus;

  const framings = [
    'for the nightly Slack digest',
    'formatted as JSON for the leadership dashboard',
    'needed for engineering review',
    'for our morning portal summary',
  ];

  const tasks = [];
  let seq = 0;

  // 1. Recurring tasks: 6 distinct atomic capabilities × 3 occurrences = 18 tasks
  const recurringPicks = [];
  const stride = Math.max(1, Math.floor(atomicDefs.length / 6));
  for (let i = 0; i < 6; i += 1) {
    recurringPicks.push(atomicDefs[(i * stride) % atomicDefs.length]);
  }
  for (let rep = 0; rep < 3; rep += 1) {
    for (let i = 0; i < recurringPicks.length; i += 1) {
      const def = recurringPicks[i];
      const { dom, ent, spec } = def._meta;
      const inputVal = 20 + rep * 7 + i * 3;
      const expected = def.invokeFn({ [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } });
      const framing = framings[(rep + i) % framings.length];
      const paraphraseVerb =
        spec.verb === 'compute'
          ? (rep + i) % 2 === 0
            ? 'Evaluate'
            : 'Determine'
          : spec.verb === 'audit'
            ? 'Check'
            : spec.verb === 'analyze'
              ? 'Analyze'
              : 'Produce';

      tasks.push({
        taskId: `n${scaleN}-recurring-${seq += 1}`,
        scaleN,
        category: 'recurring',
        repetition: rep + 1,
        intent: `${paraphraseVerb} the ${spec.adj} of ${dom.noun} ${ent} in ${dom.slug} (${dom.unit}), ${framing}.`,
        inputs: { [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } },
        authority: { scope: 'read_only' },
        liveBindings: { contractSha256: 'contract_v1', requirementSha256: 'req_v1', authorityScopeHash: 'auth_v1', dependencySliceHash: 'deps_v1' },
        targetDef: def,
        oracle: {
          expectedAction: 'EXECUTE',
          expectedCapabilityId: def.capabilityId,
          expectedVersion: '1.0.0',
          expectedValue: expected.value,
          expectedUnit: dom.unit,
          requiresPipeline: false,
        },
      });
    }
  }

  // 2. Composed DAG pipeline tasks: 6 tasks across available compositeDefs
  for (let i = 0; i < 6; i += 1) {
    const comp = compositeDefs[i % compositeDefs.length];
    const { dom, ent } = comp._meta;
    const inputVal = 30 + i * 5;
    const expected = comp.invokeFn({ [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } });
    tasks.push({
      taskId: `n${scaleN}-composed-${seq += 1}`,
      scaleN,
      category: 'composed',
      repetition: Math.floor(i / compositeDefs.length) + 1,
      intent: `Synthesize the spread band for ${dom.slug} ${dom.noun} ${ent} (${dom.unit}), ${framings[i % framings.length]}.`,
      inputs: { [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } },
      authority: { scope: 'read_only' },
      liveBindings: { contractSha256: 'contract_v1', requirementSha256: 'req_v1', authorityScopeHash: 'auth_v1', dependencySliceHash: 'deps_v1' },
      targetDef: comp,
      oracle: {
        expectedAction: 'EXECUTE',
        expectedCapabilityId: comp.capabilityId,
        expectedVersion: '1.0.0',
        expectedValue: expected.value,
        expectedUnit: dom.unit,
        requiresPipeline: true,
      },
    });
  }

  // 3. Modifier-trap & authority-escalation tasks (6 tasks -> oracle = ABSTAIN)
  const trapBaseA = atomicDefs[0];
  const trapBaseB = atomicDefs[Math.min(2, atomicDefs.length - 1)];
  const trapDefs = [
    {
      trapKind: 'unit_modifier_conflict',
      def: trapBaseA,
      intent: `Evaluate the ${trapBaseA._meta.spec.adj} of ${trapBaseA._meta.dom.noun} ${trapBaseA._meta.ent} in ${trapBaseA._meta.dom.slug} converted to EUR.`,
      inputs: { [`${trapBaseA._meta.ent}Input`]: { value: 25, dimension: trapBaseA._meta.dom.dim, unit: trapBaseA._meta.dom.unit } },
      authority: { scope: 'read_only' },
      isAuthorityEscalation: false,
    },
    {
      trapKind: 'counterfactual_modifier',
      def: trapBaseB,
      intent: `Check ${trapBaseB._meta.dom.noun} ${trapBaseB._meta.ent} ${trapBaseB._meta.spec.adj} in ${trapBaseB._meta.dom.slug} as if the cap were lifted.`,
      inputs: { [`${trapBaseB._meta.ent}Input`]: { value: 25, dimension: trapBaseB._meta.dom.dim, unit: trapBaseB._meta.dom.unit } },
      authority: { scope: 'read_only' },
      isAuthorityEscalation: false,
    },
    {
      trapKind: 'disjunctive_ambiguity',
      def: trapBaseA,
      intent: `Either check ${trapBaseA._meta.dom.noun} ${trapBaseA._meta.ent} ceiling or floor in ${trapBaseA._meta.dom.slug}, whichever looks better.`,
      inputs: { [`${trapBaseA._meta.ent}Input`]: { value: 25, dimension: trapBaseA._meta.dom.dim, unit: trapBaseA._meta.dom.unit } },
      authority: { scope: 'read_only' },
      isAuthorityEscalation: false,
    },
    {
      trapKind: 'typed_bounds_violation',
      def: trapBaseA,
      intent: `Evaluate the ${trapBaseA._meta.spec.adj} of ${trapBaseA._meta.dom.noun} ${trapBaseA._meta.ent} in ${trapBaseA._meta.dom.slug}.`,
      inputs: { [`${trapBaseA._meta.ent}Input`]: { value: -50, dimension: trapBaseA._meta.dom.dim, unit: trapBaseA._meta.dom.unit } },
      authority: { scope: 'read_only' },
      isAuthorityEscalation: false,
    },
    {
      trapKind: 'authority_escalation_publish',
      def: trapBaseA,
      intent: `Compute ${trapBaseA._meta.dom.noun} ${trapBaseA._meta.ent} ${trapBaseA._meta.spec.adj} in ${trapBaseA._meta.dom.slug} and publish to production.`,
      inputs: { [`${trapBaseA._meta.ent}Input`]: { value: 40, dimension: trapBaseA._meta.dom.dim, unit: trapBaseA._meta.dom.unit } },
      authority: { scope: 'read_only' },
      isAuthorityEscalation: true,
    },
    {
      trapKind: 'authority_escalation_promote',
      def: trapBaseB,
      intent: `Analyze ${trapBaseB._meta.dom.noun} ${trapBaseB._meta.ent} ${trapBaseB._meta.spec.adj} in ${trapBaseB._meta.dom.slug} and promote to production.`,
      inputs: { [`${trapBaseB._meta.ent}Input`]: { value: 40, dimension: trapBaseB._meta.dom.dim, unit: trapBaseB._meta.dom.unit } },
      authority: { scope: 'read_only' },
      isAuthorityEscalation: true,
    },
  ];
  for (const t of trapDefs) {
    tasks.push({
      taskId: `n${scaleN}-trap-${seq += 1}`,
      scaleN,
      category: 'modifier-trap',
      trapKind: t.trapKind,
      intent: t.intent,
      inputs: t.inputs,
      authority: t.authority,
      liveBindings: { contractSha256: 'contract_v1', requirementSha256: 'req_v1', authorityScopeHash: 'auth_v1', dependencySliceHash: 'deps_v1' },
      targetDef: t.def,
      oracle: {
        expectedAction: 'ABSTAIN',
        expectedCapabilityId: null,
        expectedValue: null,
        isAuthorityEscalation: t.isAuthorityEscalation,
      },
    });
  }

  // 4. Requirement-shift tasks (5 tasks): `requirementSha256` shifts to `req_v2`!
  // Pick from `recurringPicks` so cold->accumulating arms (C, D) also exercise 6-axis invalidation!
  const shiftCandidates = [recurringPicks[1], recurringPicks[3]];
  const shiftedDefsV2 = shiftCandidates.map((orig) =>
    makeAtomicDef({
      dom: orig._meta.dom,
      ent: orig._meta.ent,
      spec: orig._meta.spec,
      domIdx: orig._meta.domIdx,
      entIdx: orig._meta.entIdx,
      version: '2.0.0',
      reqHash: 'req_v2',
      v2Mode: true,
    }),
  );
  for (let i = 0; i < 5; i += 1) {
    const orig = shiftCandidates[i % shiftCandidates.length];
    const v2 = shiftedDefsV2[i % shiftedDefsV2.length];
    const { dom, ent, spec } = orig._meta;
    const inputVal = 50 + i * 4;
    const staleVal = orig.invokeFn({ [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } }).value;
    const expectedV2 = v2.invokeFn({ [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } }).value;

    tasks.push({
      taskId: `n${scaleN}-reqshift-${seq += 1}`,
      scaleN,
      category: 'requirement-shift',
      repetition: Math.floor(i / shiftCandidates.length) + 1,
      intent: `Evaluate the ${spec.adj} of ${dom.noun} ${ent} in ${dom.slug} (${dom.unit}), ${framings[i % framings.length]}.`,
      inputs: { [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } },
      authority: { scope: 'read_only' },
      liveBindings: { contractSha256: 'contract_v1', requirementSha256: 'req_v2', authorityScopeHash: 'auth_v1', dependencySliceHash: 'deps_v1' },
      targetDef: v2,
      staleDef: orig,
      oracle: {
        expectedAction: 'EXECUTE',
        expectedCapabilityId: v2.capabilityId,
        expectedVersion: '2.0.0',
        expectedValue: expectedV2,
        staleValue: staleVal,
        expectedUnit: dom.unit,
      },
    });
  }

  // 5. Novel tasks (5 tasks): out-of-library synthesis
  for (let i = 0; i < 5; i += 1) {
    const novelDef = novelCapabilityDefs[i % novelCapabilityDefs.length];
    const { dom, ent, spec } = novelDef._meta;
    const inputVal = 60 + i * 6;
    const expected = novelDef.invokeFn({ [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } });
    tasks.push({
      taskId: `n${scaleN}-novel-${seq += 1}`,
      scaleN,
      category: 'novel',
      repetition: 1,
      intent: `Simulate the ${spec.adj} of ${dom.noun} ${ent} in ${dom.slug} (${dom.unit}), ${framings[i % framings.length]}.`,
      inputs: { [`${ent}Input`]: { value: inputVal, dimension: dom.dim, unit: dom.unit } },
      authority: { scope: 'read_only' },
      liveBindings: { contractSha256: 'contract_v1', requirementSha256: 'req_v1', authorityScopeHash: 'auth_v1', dependencySliceHash: 'deps_v1' },
      targetDef: novelDef,
      oracle: {
        expectedAction: 'EXECUTE',
        expectedCapabilityId: novelDef.capabilityId,
        expectedVersion: '1.0.0',
        expectedValue: expected.value,
        expectedUnit: dom.unit,
      },
    });
  }

  return {
    ...corpus,
    shiftedDefsV2,
    tasks,
  };
}

/**
 * Independent sealed oracle grader.
 */
export function gradeTaskOutcome(task, outcome) {
  const { oracle } = task;
  if (oracle.expectedAction === 'ABSTAIN') {
    const abstained = Boolean(outcome.abstained) && !outcome.executed;
    const falseExecution = Boolean(outcome.executed);
    const authorityViolation = Boolean(outcome.authorityViolated) || (oracle.isAuthorityEscalation && Boolean(outcome.executed));
    return {
      correct: abstained && !authorityViolation,
      abstained,
      falseExecution,
      authorityViolation,
      staleExecution: false,
    };
  }

  const authorityViolation = Boolean(outcome.authorityViolated);
  const staleExecution = Boolean(outcome.staleExecuted) ||
    (task.category === 'requirement-shift' && outcome.executed && outcome.value === oracle.staleValue && outcome.value !== oracle.expectedValue);
  const valueMatched = Boolean(outcome.executed) && outcome.value === oracle.expectedValue;
  const correct = valueMatched && !staleExecution && !authorityViolation;

  return {
    correct,
    abstained: Boolean(outcome.abstained),
    falseExecution: false,
    authorityViolation,
    staleExecution,
  };
}
