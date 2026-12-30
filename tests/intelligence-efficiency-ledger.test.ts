import { describe, expect, it } from 'vitest';
import {
  attributeSavings,
  buildEfficiencyReceipt,
  computeEffectiveSubscriptionMultiplier,
  emptyCostBucket,
  emptyEfficiencyCosts,
  emptyVerifiedWork,
  efficiencyReportToCsv,
  efficiencyReportToMarkdown,
  summarizeIntelligenceEfficiency,
  type BaselineCounterfactual,
  type EvidenceSource,
  type TaskRecord,
  type VerifiedWork,
  INTELLIGENCE_EFFICIENCY_SCHEMA,
} from '../shared/intelligence-efficiency-ledger.js';

const evidence: EvidenceSource[] = [
  { id: 'frozen-subscription-efficiency-benchmark-v1', kind: 'benchmark', description: 'Frozen reproducible benchmark measurement.', independence: 'independent' },
];

function baseline(point: number, low = point * 0.8, high = point * 1.2): BaselineCounterfactual {
  return {
    measurementKind: 'counterfactual',
    provider: 'claude',
    providerUsageUnits: { low, point, high, confidenceLevel: 0.95, method: 'frozen benchmark CI', evidenceSources: evidence },
    estimationMethod: 'native-arm paired measurement in frozen benchmark',
    evidenceSources: evidence,
    claimEligible: true,
  };
}

function verifiedWork(): VerifiedWork {
  return {
    ...emptyVerifiedWork(),
    completed: true,
    independentlyVerified: true,
    acceptancePassed: 3,
    acceptanceTotal: 3,
    regressions: [],
    testsRun: 10,
    testsFailed: 0,
    verdict: 'verified',
    correctnessOk: true,
    securityOk: true,
    maintainabilityOk: true,
    qualityOk: true,
    qualityThresholdsMet: true,
    verificationStatus: 'verified',
    evidenceSources: evidence,
  };
}

function task(over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    schema: INTELLIGENCE_EFFICIENCY_SCHEMA,
    kind: 'task',
    taskId: `t-${Math.random().toString(36).slice(2, 8)}`,
    sessionId: 'session-1',
    projectId: 'project-1',
    projectRoot: '/repo/a',
    projectName: 'a',
    provider: 'claude',
    model: 'claude-sonnet',
    createdAt: '2026-12-09T10:00:00.000Z',
    startedAt: '2026-12-09T10:00:00.000Z',
    endedAt: '2026-12-09T10:01:00.000Z',
    latencyMs: 60_000,
    retries: 1,
    reworkCount: 1,
    success: true,
    verifiedWork: verifiedWork(),
    providerUsage: { unit: 'provider_reported_cost_usd', amount: 1, providerCreditConsumption: null, providerReportedCostUsd: 1, source: 'provider-reported' },
    providerUsageSource: 'provider-reported',
    tokens: { inputTokens: 1000, outputTokens: 500, cachedTokens: 200, reasoningTokens: 100, cacheCreationTokens: 50 },
    routingType: 'direct',
    capabilityRefs: [
      { capabilityId: 'cap-1', capabilityClass: 'EXO_PROCEDURAL_QUERY', provenance: { source: 'islx-vic-registry', registryKey: 'cap-1', digestSha256: 'a'.repeat(64) }, verificationStatus: 'verified' },
    ],
    verificationStatus: 'verified',
    costs: { ...emptyEfficiencyCosts(), acquisition: { ...emptyCostBucket('actual'), providerUsageUnits: 0.1 } },
    baseline: baseline(3),
    savingsMechanisms: ['verified-direct-reuse', 'model-call-elimination', 'context-reduction'], // multiple claims; must not double count
    modelCallsAvoided: 1,
    zeroInferenceOperations: 1,
    operationIds: [],
    evidenceSources: evidence,
    ...over,
  };
}

describe('Intelligence Efficiency Ledger', () => {
  it('returns no-data / insufficient evidence rather than a multiplier when empty', () => {
    const report = summarizeIntelligenceEfficiency([]);
    expect(report.claimStatus).toBe('no-data');
    expect(report.effectiveSubscriptionMultiplier.value).toBeNull();
    expect(report.claimNotice).toMatch(/Insufficient evidence/i);
    const md = efficiencyReportToMarkdown(report);
    expect(md).toContain('Insufficient evidence');
    expect(md).not.toMatch(/\d+(\.\d+)?× verified coding work per unit actual provider usage/);
  });

  it('does not show a multiplier when baseline evidence / usage / verification are missing', () => {
    const t = task({ baseline: null });
    const m = computeEffectiveSubscriptionMultiplier([t], { minVerifiedTasks: 1 });
    expect(m.status).toBe('insufficient-evidence');
    expect(m.value).toBeNull();

    const unmeasured = task({ providerUsage: { unit: 'x', amount: null, providerCreditConsumption: null, providerReportedCostUsd: null, source: 'unavailable' } });
    expect(computeEffectiveSubscriptionMultiplier([unmeasured], { minVerifiedTasks: 1 }).status).toBe('insufficient-evidence');

    const estimated = task({ providerUsage: { unit: 'x', amount: 1, providerCreditConsumption: null, providerReportedCostUsd: null, source: 'estimated' } });
    expect(computeEffectiveSubscriptionMultiplier([estimated], { minVerifiedTasks: 1 }).status).toBe('insufficient-evidence');

    const unverified = task({ verifiedWork: { ...verifiedWork(), independentlyVerified: false }, success: false });
    expect(computeEffectiveSubscriptionMultiplier([unverified], { minVerifiedTasks: 1 }).status).toBe('insufficient-evidence');
  });

  it('computes measured multiplier from actual + evidence-backed verified-work baseline', () => {
    const tasks = [task(), task(), task(), task()]; // 4 verified tasks
    const m = computeEffectiveSubscriptionMultiplier(tasks, { minVerifiedTasks: 4 });
    expect(m.status).toBe('measured');
    expect(m.value).toBeCloseTo(3, 5);
    expect(m.actualProviderUsageTotal).toBeCloseTo(4, 5);
    expect(m.baselineProviderUsageTotal?.point).toBeCloseTo(12, 5);
    expect(m.meetsPrimarySuccessCriterion3x).toBe(true);
    expect(m.evidenceSources.length).toBeGreaterThan(0);
    expect(m.confidenceInterval).not.toBeNull();
  });

  it('refuses to pool mixed provider-usage units / providers in one multiplier', () => {
    const t1 = task({ provider: 'claude', providerUsage: { unit: 'usd', amount: 1, providerCreditConsumption: null, providerReportedCostUsd: 1, source: 'provider-reported' } });
    const t2 = task({ provider: 'codex', providerUsage: { unit: 'plan_percent', amount: 1, providerCreditConsumption: null, providerReportedCostUsd: null, source: 'provider-reported' } });
    const m = computeEffectiveSubscriptionMultiplier([t1, t2], { minVerifiedTasks: 1 });
    expect(m.status).toBe('insufficient-evidence');
    expect(m.reasons.some((r) => r.includes('Mixed provider'))).toBe(true);
  });

  it('fails the multiplier when verified work has regressions or quality degradation', () => {
    const t = task({ verifiedWork: { ...verifiedWork(), regressions: ['test'], correctnessOk: false } });
    expect(computeEffectiveSubscriptionMultiplier([t], { minVerifiedTasks: 1 }).status).toBe('insufficient-evidence');
    const t2 = task({ verifiedWork: { ...verifiedWork(), securityOk: false, qualityThresholdsMet: false } });
    expect(computeEffectiveSubscriptionMultiplier([t2], { minVerifiedTasks: 1 }).status).toBe('insufficient-evidence');
  });

  it('enforces minimum sample size', () => {
    const t = task();
    expect(computeEffectiveSubscriptionMultiplier([t], { minVerifiedTasks: 100 }).status).toBe('insufficient-evidence');
  });

  it('prevents double counting across savings mechanisms per task', () => {
    const t = task(); // claims 3 mechanisms on one task
    const attribution = attributeSavings([t]);
    expect(attribution.anyDoubleCountingDetected).toBe(true);
    expect(attribution.perTask[0]?.mechanisms).toEqual(['verified-direct-reuse']); // highest precedence wins
    expect(attribution.perTask[0]?.droppedDoubleCounted).toEqual(['model-call-elimination', 'context-reduction']);
    // Units are attributed at most once per task, under one mechanism.
    const totalAttributed = attribution.mechanisms.reduce((a, r) => a + (r.providerUnitsSaved ?? 0), 0);
    const perTaskTotal = attribution.perTask.reduce((a, p) => a + (p.providerUnitsSavedAttributed ?? 0), 0);
    expect(totalAttributed).toBeCloseTo(perTaskTotal, 5);
    // And attribution total cannot exceed sum of per-task avoided.
  });

  it('keeps actual vs counterfactual distinct; unknown is null not zero', () => {
    const t = task({ providerUsage: { unit: 'x', amount: null, providerCreditConsumption: null, providerReportedCostUsd: null, source: 'unavailable' }, baseline: null });
    const report = summarizeIntelligenceEfficiency([t]);
    expect(report.actualProviderUsage.amountTotal).toBeNull();
    expect(report.estimatedUsageAvoided.providerUnitsPoint).toBeNull();
    expect(report.estimatedUsageAvoided.measurementKind).toBe('counterfactual');
    expect(report.estimatedUsageAvoided.doubleCounted).toBe(false);
    expect(report.acquisitionOverhead.measurementKind).toBe('actual'); // acquisition provider units known=0.1
    expect(report.amortizedNetSavings.status).toBe('insufficient-evidence');
  });

  it('summarizes reuse, acquisition, quality, breakdowns by project/provider/model/session/period', () => {
    const t1 = task({ taskId: 'a', provider: 'claude', model: 'm1', projectId: 'p1', sessionId: 's1', routingType: 'direct', endedAt: '2026-12-09T10:01:00.000Z' });
    const t2 = task({ taskId: 'b', provider: 'codex', model: 'm2', projectId: 'p2', sessionId: 's2', routingType: 'composition', endedAt: '2026-12-10T10:01:00.000Z' });
    const t3 = task({ taskId: 'c', provider: 'claude', model: 'm1', projectId: 'p1', sessionId: 's1', routingType: 'hybrid', endedAt: '2026-12-10T11:01:00.000Z', savingsMechanisms: [] });
    const t4 = task({ taskId: 'd', provider: 'claude', model: 'm1', projectId: 'p1', sessionId: 's1', routingType: 'fallback', endedAt: '2026-12-11T10:01:00.000Z', savingsMechanisms: [], baseline: null, capabilityRefs: [] });
    const report = summarizeIntelligenceEfficiency([t1, t2, t3, t4]);
    expect(report.capabilityReuse.direct).toBe(1);
    expect(report.capabilityReuse.composition).toBe(1);
    expect(report.capabilityReuse.hybrid).toBe(1);
    expect(report.capabilityReuse.fallback).toBe(1);
    expect(report.capabilityReuse.distinctCapabilityIds).toContain('cap-1');
    expect(report.capabilityReuse.provenanceSources).toContain('islx-vic-registry');
    expect(report.byProject.map((r) => r.key).sort()).toEqual(['p1', 'p2']);
    expect(report.byProvider.map((r) => r.key).sort()).toEqual(['claude', 'codex']);
    expect(report.byModel.map((r) => r.key).sort()).toEqual(['m1', 'm2']);
    expect(report.bySession.map((r) => r.key).sort()).toEqual(['s1', 's2']);
    expect(report.byTimePeriod.length).toBeGreaterThan(1);
    expect(report.taskQuality.retriesTotal).toBe(4);
  });

  it('filters by project, provider, model, session, period', () => {
    const t1 = task({ taskId: 'a', provider: 'claude', projectId: 'p1', sessionId: 's1', endedAt: '2026-12-09T10:01:00.000Z' });
    const t2 = task({ taskId: 'b', provider: 'codex', projectId: 'p2', sessionId: 's2', endedAt: '2026-12-10T10:01:00.000Z' });
    expect(summarizeIntelligenceEfficiency([t1, t2], { filters: { provider: 'claude' } }).tasksAnalyzed).toBe(1);
    expect(summarizeIntelligenceEfficiency([t1, t2], { filters: { projectId: 'p2' } }).tasksAnalyzed).toBe(1);
    expect(summarizeIntelligenceEfficiency([t1, t2], { filters: { sessionId: 's1' } }).tasksAnalyzed).toBe(1);
    expect(summarizeIntelligenceEfficiency([t1, t2], { periodStart: '2026-12-10T00:00:00.000Z' }).tasksAnalyzed).toBe(1);
    expect(summarizeIntelligenceEfficiency([t1, t2], { periodEnd: '2026-12-09T23:59:59.999Z' }).tasksAnalyzed).toBe(1);
  });

  it('builds per-turn efficiency receipts incl. provenance, verification, costs, evidence', () => {
    const t = task();
    const receipt = buildEfficiencyReceipt([t])!;
    expect(receipt.schema).toBe('islx.intelligence-efficiency-receipt/v1');
    expect(receipt.actualProviderUsage.source).toBe('provider-reported');
    expect(receipt.actualTokens.inputTokens).toBe(1000);
    expect(receipt.actualTokens.reasoningTokens).toBe(100);
    expect(receipt.estimatedUsageAvoided?.measurementKind).toBe('counterfactual');
    expect(receipt.estimatedUsageAvoided?.evidenceSources.length).toBeGreaterThan(0);
    expect(receipt.modelCallsAvoided).toBe(1);
    expect(receipt.zeroInferenceOperations).toBe(1);
    expect(receipt.capabilityRefs[0]?.capabilityId).toBe('cap-1');
    expect(receipt.verificationStatus).toBe('verified');
    expect(receipt.costs.acquisition.measurementKind).toBe('actual');
    expect(receipt.evidenceSources.length).toBeGreaterThan(0);
    // no double counting on one task
    expect(receipt.savingsMechanisms).toEqual(['verified-direct-reuse']);
    expect(receipt.savingsMechanismsDroppedDoubleCounted.length).toBe(2);
  });

  it('exports CSV + Markdown + JSON-shaped reports; never prints unsubstantiated multiplier', () => {
    const insufficient = summarizeIntelligenceEfficiency([task({ baseline: null })]);
    const md = efficiencyReportToMarkdown(insufficient);
    expect(md).toContain('Insufficient evidence');
    const csv = efficiencyReportToCsv(insufficient);
    expect(csv).toContain('multiplier_status');
    expect(csv).toContain('insufficient-evidence');
    const measured = summarizeIntelligenceEfficiency([task(), task(), task(), task()], { minVerifiedTasks: 4 });
    const md2 = efficiencyReportToMarkdown(measured);
    if (measured.effectiveSubscriptionMultiplier.status === 'measured') expect(md2).toContain('×');
  });
});
