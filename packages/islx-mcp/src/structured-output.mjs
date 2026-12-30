/**
 * Structured Result Contract & Miss-Tax Elimination Helpers (`@islx/mcp/structured-output`).
 *
 * Implements P4.1 Stage 06:
 *   - `TARIFF_ANSWER_JSON_SCHEMA` + `parseStructuredAnswer` eliminate `last_int()` prose-scraping
 *     collisions (such as the 4 Haiku trailing-prose failures in P4 v2).
 *   - `buildTier2FallbackEnvelope` embeds pre-computed routing diagnostics, active catalog ports,
 *     lifecycle state, and live `registry.json` rule versions so Tier-2 fallback sessions never issue
 *     redundant `islx_run({ request })` discovery calls.
 *   - `countRedundantRoutingCalls` measures redundant discovery calls on Tier-2 fallback transcripts.
 */

export const TARIFF_ANSWER_JSON_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    answer: { type: 'integer' },
    unit: { type: 'string' },
  },
  required: ['answer', 'unit'],
  additionalProperties: false,
});

/**
 * Parses and strictly validates a structured tariff result (`{"answer": <safe-integer>, "unit": "..."}`).
 * Rejects free-form prose rather than scraping trailing integers.
 */
export function parseStructuredAnswer(payload) {
  if (payload === null || payload === undefined) {
    return { ok: false, code: 'UNSTRUCTURED_OUTPUT_REJECTED', answer: null, reason: 'Empty output payload.' };
  }

  let obj = null;
  if (typeof payload === 'object') {
    if (payload.structured_output && typeof payload.structured_output === 'object') {
      obj = payload.structured_output;
    } else if (Object.hasOwn(payload, 'answer')) {
      obj = payload;
    } else if (typeof payload.result === 'string') {
      return parseStructuredAnswer(payload.result);
    }
  } else if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
      return {
        ok: false,
        code: 'UNSTRUCTURED_OUTPUT_REJECTED',
        answer: null,
        reason: 'Output must be a JSON object matching TARIFF_ANSWER_JSON_SCHEMA, not prose.',
      };
    }
    try {
      obj = JSON.parse(trimmed);
    } catch (err) {
      return {
        ok: false,
        code: 'UNSTRUCTURED_OUTPUT_REJECTED',
        answer: null,
        reason: `Invalid JSON output: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, code: 'UNSTRUCTURED_OUTPUT_REJECTED', answer: null, reason: 'Output is not a JSON object.' };
  }
  const keys = Object.keys(obj);
  if (keys.some((k) => k !== 'answer' && k !== 'unit')) {
    return { ok: false, code: 'UNSTRUCTURED_OUTPUT_REJECTED', answer: null, reason: 'Unexpected extra keys in structured output.' };
  }
  if (typeof obj.answer !== 'number' || !Number.isSafeInteger(obj.answer)) {
    return { ok: false, code: 'UNSTRUCTURED_OUTPUT_REJECTED', answer: null, reason: 'Field "answer" must be a safe integer.' };
  }
  if (typeof obj.unit !== 'string' || !obj.unit.trim()) {
    return { ok: false, code: 'UNSTRUCTURED_OUTPUT_REJECTED', answer: null, reason: 'Field "unit" must be a non-empty string.' };
  }

  return { ok: true, code: 'STRUCTURED_ANSWER_VALID', answer: obj.answer, unit: obj.unit.trim() };
}

/**
 * Builds a compact pre-computed context envelope for Tier-2 fallback sessions so the model
 * never wastes a turn calling `islx_run({ request })` to rediscover why routing abstained.
 */
export function buildTier2FallbackEnvelope({ request, routeOutcome, lifecycle, ruleVersions = null } = {}) {
  const activeCapabilities = (lifecycle?.active || []).map((a) => ({
    capId: a.capId,
    version: a.version,
    title: a.title,
    ownRuleIds: a.ownRuleIds,
  }));
  const staleCapabilities = (lifecycle?.staleQueue || []).map((s) => ({
    capId: s.capId,
    version: s.version,
    ownRuleIds: s.ownRuleIds,
    staleRules: (s.staleRules || []).map((r) => ({ ruleId: r.ruleId, pinned: r.pinned, live: r.live, sources: r.sources })),
    storedSource: s.storedSource,
    normativeContract: s.normativeContract,
  }));
  const quarantinedCapabilities = (lifecycle?.quarantined || []).map((q) => ({
    capId: q.capId,
    reason: q.quarantineReason,
  }));

  return {
    schema: 'islx.tier2-fallback-envelope/v1',
    request,
    precomputedRouting: {
      routed: Boolean(routeOutcome?.routed),
      tier: routeOutcome?.tier || 'tier2_fallback',
      code: routeOutcome?.code || null,
      reason: routeOutcome?.reason || null,
      tier1Code: routeOutcome?.tier1Code || null,
      skipRequestOnlyIslxRun: true,
    },
    ...(ruleVersions ? { liveRuleVersions: ruleVersions } : {}),
    lifecycleSummary: {
      healthy: Boolean(lifecycle?.healthy),
      activeCapabilities,
      staleCapabilities,
      quarantinedCapabilities,
    },
  };
}

/**
 * Counts redundant `islx_run` calls inside a Tier-2 fallback session that omit `capabilityId`
 * despite pre-session routing already having completed.
 */
export function countRedundantRoutingCalls(toolCalls = []) {
  let redundant = 0;
  for (const call of toolCalls || []) {
    const name = String(call?.name || '');
    if (name === 'islx_run' || name.endsWith('__islx_run')) {
      const input = call?.input;
      if (input && typeof input === 'object' && !input.capabilityId) {
        redundant += 1;
      }
    }
  }
  return redundant;
}
