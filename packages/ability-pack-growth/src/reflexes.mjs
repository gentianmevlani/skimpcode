/**
 * Growth Intelligence Reflexes Engine (`packages/ability-pack-growth/src/reflexes.mjs`).
 *
 * Subscribes to SkimpCode lifecycle events (e.g. `islx-commercial/runtime/event-bus.ts`),
 * runs read-only Growth Abilities autonomously within an explicit budget, and routes
 * any mutating or approval-gated reflex to a Volition approval proposal.
 *
 * Security invariant: Reflexes CANNOT bypass pack authority, revocation, budget,
 * or approval-grant checks.
 */
import { sha256Hex } from './pack-schema.mjs';

/**
 * @param {{ pack?: any, manifest?: any, tokenBudgetPerRun?: number, emitEvent?: any }} [opts]
 */
export function createGrowthReflexController({
  pack = null,
  manifest = null,
  tokenBudgetPerRun = 2000,
  emitEvent = null,
} = {}) {
  const reflexByTopic = new Map();
  for (const r of manifest.reflexes || []) {
    reflexByTopic.set(r.triggerTopic, r);
  }

  const protectedActions = new Set(manifest.requiresApprovalFor || []);
  const history = [];

  async function handleEvent(event) {
    const topic = event?.topic;
    const reflex = reflexByTopic.get(topic);
    if (!reflex) {
      return { matched: false, topic };
    }

    // Reflexes cannot bypass authority restrictions: refuse any attempt to request a mutating action directly
    const requestedAction = event?.payload?.requestedAction || 'read';
    if (requestedAction !== 'read' || protectedActions.has(requestedAction)) {
      const refusal = {
        matched: true,
        refused: true,
        code: 'REFLEX_AUTHORITY_BYPASS_BLOCKED',
        reflexId: reflex.id,
        triggerTopic: topic,
        requestedAction,
        reason: `Reflex ${reflex.id} cannot autonomously execute protected action "${requestedAction}". Route through executeApprovalGatedAction with a signed ApprovalGrant.`,
      };
      history.push(refusal);
      if (typeof emitEvent === 'function') {
        emitEvent({
          role: 'guardian',
          topic: 'growth.reflex.refused',
          summary: refusal.reason,
          payload: refusal,
        });
      }
      return refusal;
    }

    // Reflexes cannot bypass pack/ability revocation or staleness
    if (pack.revocationRegistry) {
      for (const abilityId of reflex.abilities || []) {
        const revCheck = pack.revocationRegistry.check({ packId: manifest.packId, abilityId });
        if (!revCheck.ok) {
          const refusal = {
            matched: true,
            refused: true,
            code: revCheck.code,
            reflexId: reflex.id,
            triggerTopic: topic,
            abilityId,
            reason: `Reflex ${reflex.id} blocked because ${abilityId} is ${revCheck.code}`,
          };
          history.push(refusal);
          return refusal;
        }
      }
    }

    const domain = event?.payload?.domain || 'islx.dev';
    const startedAt = new Date().toISOString();

    // Read-only evidence collection runs strictly through pack.runPipeline (which enforces contracts & budgets)
    const result = await pack.runPipeline({
      domains: [domain],
      gscRowsByDomain: event?.payload?.gscRows ? { [domain]: event.payload.gscRows } : {},
      htmlSnapshotsByDomain: event?.payload?.htmlSnapshot ? { [domain]: event.payload.htmlSnapshot } : {},
      robotsSnapshotsByDomain: event?.payload?.robotsSnapshot ? { [domain]: event.payload.robotsSnapshot } : {},
      sitemapPresentByDomain:
        event?.payload?.sitemapPresentSnapshot !== undefined
          ? { [domain]: event.payload.sitemapPresentSnapshot }
          : {},
      llmsTxtSnapshotsByDomain: event?.payload?.llmsTxtSnapshot ? { [domain]: event.payload.llmsTxtSnapshot } : {},
      claimLedgerPath: event?.payload?.claimLedgerPath ?? null,
      tokenBudget: Math.min(tokenBudgetPerRun, Number(event?.payload?.tokenBudget ?? tokenBudgetPerRun)),
    });

    const record = {
      reflexId: reflex.id,
      triggerTopic: topic,
      domain,
      startedAt,
      autonomous: Boolean(reflex.autonomous),
      requiresApproval: Boolean(reflex.requiresApproval),
      approvalStatus: reflex.requiresApproval ? 'PENDING_OWNER_APPROVAL' : 'AUTO_EXECUTED_READ_ONLY',
      approvalReason: reflex.approvalReason || null,
      tokensUsed: result.report.jsonReport.totals.tokensUsed,
      reportEvidenceHash: result.report.evidenceHash,
      proposalHash: sha256Hex({ reflexId: reflex.id, domain, reportHash: result.report.evidenceHash }),
    };

    history.push(record);

    if (typeof emitEvent === 'function') {
      emitEvent({
        role: reflex.requiresApproval ? 'volition' : 'sentinel',
        topic: reflex.requiresApproval ? 'volition.approval_required' : 'growth.reflex.completed',
        summary: `${reflex.id} processed ${topic} for ${domain} (${record.approvalStatus})`,
        payload: record,
      });
    }

    return { matched: true, refused: false, record, result };
  }

  function attachToEventBus(subscribeFn) {
    if (typeof subscribeFn !== 'function') {
      throw new Error('attachToEventBus requires a subscribe(fn) function');
    }
    return subscribeFn((event) => {
      if (reflexByTopic.has(event?.topic)) {
        void handleEvent(event);
      }
    });
  }

  return {
    listReflexes: () => [...reflexByTopic.values()],
    handleEvent,
    attachToEventBus,
    getHistory: () => [...history],
  };
}
