/** Provider usage and estimates have separate provenance. Subscription cost
 * equivalents and rates for local CPU time are never evidence of an invoice. */
import { calculateMeteredInferenceUsd } from './router.mjs';

const validUsd = value => Number.isFinite(value) && value >= 0;
const add = (a, b) => a == null || b == null ? null : a + b;

// Kept by the host for one attempt. Count an adapter call even if it throws,
// and read only terminal usage, never streamed estimates or generated output.
export class InferenceMeter {
  #reported = 0;
  #priced = 0;
  #unknown = 0;

  unknown() { this.#unknown++; }

  async invoke(runner, context, { trusted, local = false }) {
    let report;
    try {
      report = await runner(context);
      return report;
    } catch (error) {
      report = error;
      throw error;
    } finally {
      const cost = trusted ? report?.usage?.costUsd : null;
      if (validUsd(cost)) {
        this.#reported += cost;
        this.#priced++;
      } else if (!(local && report?.modelInvoked === false && report?.tokensUsed === 0 && !report?.usage)) {
        this.unknown();
      }
    }
  }

  get reportedUsd() { return this.#priced ? this.#reported : null; }
  get unknownCalls() { return this.#unknown; }
}

function bucket() {
  return {
    count: 0, tokensUsed: 0, inferenceUsd: 0, reportedInferenceUsd: null, unpricedRuns: 0,
    estimatedInferenceUsd: 0, hostComputeUsd: 0, totalUsd: 0, avgLatencyMs: 0,
  };
}

function accumulate(group, run) {
  group.count++;
  group.tokensUsed += run.tokensUsed;
  group.inferenceUsd = add(group.inferenceUsd, run.inferenceUsd);
  if (run.reportedInferenceUsd !== null) group.reportedInferenceUsd = (group.reportedInferenceUsd ?? 0) + run.reportedInferenceUsd;
  if (run.inferenceUsd === null) group.unpricedRuns++;
  group.estimatedInferenceUsd = add(group.estimatedInferenceUsd, run.estimatedInferenceUsd);
  group.hostComputeUsd = add(group.hostComputeUsd, run.hostComputeUsd);
  group.totalUsd = group.inferenceUsd;
  group.avgLatencyMs += run.latencyMs;
}

export class WorkspaceEconomicsLedger {
  constructor() {
    this.runs = [];
    this.crystallizedCount = 0;
    this.verifiedReceiptsCount = 0;
  }

  recordExecution({
    taskId, tier, status, tokensUsed, latencyMs = 0, hostComputeUsd = null, capabilityId = null,
    receiptVerified = false, verifiedReuse = false, meter = null, inferenceSkipped = false,
  }) {
    const cleanTokens = Number.isSafeInteger(tokensUsed) && tokensUsed >= 0 ? tokensUsed : 0;
    const reuse = verifiedReuse === true && receiptVerified === true && tier === 'zero_token_wasm' &&
      status === 'EXECUTED' && tokensUsed === 0 && Boolean(capabilityId);
    const observed = meter instanceof InferenceMeter;
    const reportedInferenceUsd = observed ? meter.reportedUsd : null;
    const skipped = tokensUsed === 0 && (observed ? !meter.unknownCalls && reportedInferenceUsd === null : inferenceSkipped || reuse);
    const inferenceUsd = skipped ? 0 : observed && !meter.unknownCalls ? reportedInferenceUsd : null;
    const estimatedInferenceUsd = skipped ? 0 : cleanTokens && ['frontier', 'fast_islx'].includes(tier)
      ? calculateMeteredInferenceUsd(tier, cleanTokens) : null;
    const entry = {
      taskId, tier, status, tokensUsed: cleanTokens,
      inferenceUsd, reportedInferenceUsd, estimatedInferenceUsd,
      costBasis: skipped ? 'no-inference' : inferenceUsd === null ? 'unknown' : 'provider-reported',
      // Both compatibility totals count only complete inference reports. Host CPU is modeled separately.
      totalUsd: inferenceUsd,
      hostComputeUsd: validUsd(hostComputeUsd) ? hostComputeUsd : null,
      latencyMs: Number.isFinite(latencyMs) && latencyMs > 0 ? latencyMs : 0,
      capabilityId, receiptVerified: receiptVerified === true,
      verifiedReuse: reuse && skipped,
      recordedAt: new Date().toISOString(),
    };
    this.runs.push(entry);
    if (entry.receiptVerified) this.verifiedReceiptsCount++;
    return entry;
  }

  recordCrystallization() {
    this.crystallizedCount++;
  }

  getSummary() {
    const byTier = { zero_token_wasm: bucket(), fast_islx: bucket(), frontier: bucket() };
    const totals = bucket();
    for (const run of this.runs) {
      accumulate(totals, run);
      accumulate(Object.hasOwn(byTier, run.tier) ? byTier[run.tier] : byTier.fast_islx, run);
    }
    for (const b of Object.values(byTier)) if (b.count) b.avgLatencyMs = Number((b.avgLatencyMs / b.count).toFixed(3));

    const totalRuns = totals.count;
    const zeroTokenHits = this.runs.filter(r => r.verifiedReuse).length;
    return {
      schema: 'islx.workspace-economics/v2',
      fabricatedTokens: false, totalRuns, zeroTokenHits,
      autonomousReuseRate: totalRuns > 0 ? Number((zeroTokenHits / totalRuns).toFixed(4)) : 0,
      crystallizedCount: this.crystallizedCount,
      verifiedReceiptsCount: this.verifiedReceiptsCount,
      totalTokensUsed: totals.tokensUsed, totalInferenceUsd: totals.inferenceUsd,
      reportedInferenceUsd: totals.reportedInferenceUsd, unpricedRuns: totals.unpricedRuns,
      estimatedInferenceUsd: totals.estimatedInferenceUsd, totalHostComputeUsd: totals.hostComputeUsd,
      totalUsd: totals.totalUsd, byTier, recentRuns: this.runs.slice(-20),
    };
  }
}
