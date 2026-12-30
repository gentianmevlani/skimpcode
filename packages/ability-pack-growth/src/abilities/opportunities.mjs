/**
 * Ability: `growth.opportunities` (v1.0.0)
 *
 * Deterministic impact x effort x confidence prioritization & deduplication across
 * `growth.audit`, `growth.search`, and `growth.claims`. Every opportunity cites an
 * explicit `evidenceId`, and every production-mutating action is flagged `requiresApproval: true`.
 * Optional bounded inference stage (`modelInvokeFn`) generates copy/positioning proposals.
 */
import { sha256Hex } from '../pack-schema.mjs';

export const ABILITY_ID = 'growth.opportunities';
export const ABILITY_VERSION = '1.0.0';

const SEVERITY_WEIGHT = {
  critical: 95,
  high: 75,
  medium: 50,
  low: 25,
};

const CATEGORY_EFFORT = {
  claims: 2, // fast copy fix
  seo: 2,
  ai_discovery: 3,
  crawl: 2,
  indexing: 2,
  linking: 3,
  distribution: 2,
  technical: 4,
  search_ctr: 2,
  search_striking: 4,
  search_cannibalization: 5,
};

function computePriorityScore(impact, effort, confidence = 0.9) {
  return Number(((impact * confidence) / Math.max(1, effort)).toFixed(2));
}

export async function runGrowthOpportunities({
  domain = '',
  auditResult = null,
  searchResult = null,
  claimsResult = null,
  modelInvokeFn = null,
} = {}) {
  const start = Date.now();
  const rawOpps = [];

  // 1. Claims violations (highest trust / legal / brand priority)
  for (const v of claimsResult?.violations || []) {
    const impact = SEVERITY_WEIGHT[v.severity] ?? 80;
    const effort = CATEGORY_EFFORT.claims;
    rawOpps.push({
      id: `opp:${sha256Hex(v.evidenceId).slice(0, 10)}`,
      domain,
      sourceAbility: 'growth.claims',
      evidenceId: v.evidenceId,
      category: 'claims',
      severity: v.severity,
      title: `Remediate claim violation: ${v.code}`,
      rationale: v.detail,
      impact,
      effort,
      confidence: 1.0,
      priorityScore: computePriorityScore(impact, effort, 1.0),
      requiresApproval: true,
      actionType: 'production_mutation',
    });
  }

  // 2. Technical / SEO / AI-discovery audit findings
  for (const f of auditResult?.findings || []) {
    const impact = SEVERITY_WEIGHT[f.severity] ?? 40;
    const effort = CATEGORY_EFFORT[f.category] ?? 3;
    rawOpps.push({
      id: `opp:${sha256Hex(f.evidenceId).slice(0, 10)}`,
      domain,
      sourceAbility: 'growth.audit',
      evidenceId: f.evidenceId,
      category: f.category,
      severity: f.severity,
      title: f.title,
      rationale: f.detail,
      impact,
      effort,
      confidence: 0.95,
      priorityScore: computePriorityScore(impact, effort, 0.95),
      requiresApproval: Boolean(f.requiresApproval ?? true),
      actionType: f.permissionAction || 'production_mutation',
    });
  }

  // 3. Search Console CTR gaps
  for (const opp of (searchResult?.ctrOpportunities || []).slice(0, 10)) {
    const impact = Math.min(95, 45 + Math.round(Math.log10(Math.max(10, opp.estimatedClickUpside)) * 20));
    const effort = CATEGORY_EFFORT.search_ctr;
    rawOpps.push({
      id: `opp:${sha256Hex(opp.evidenceId).slice(0, 10)}`,
      domain,
      sourceAbility: 'growth.search',
      evidenceId: opp.evidenceId,
      category: 'search_ctr',
      severity: opp.estimatedClickUpside >= 50 ? 'high' : 'medium',
      title: `Improve CTR for "${opp.query}" (+${opp.estimatedClickUpside} est. clicks)`,
      rationale: `Pos ${opp.position}, actual CTR ${(opp.ctr * 100).toFixed(1)}% vs expected ${(opp.expectedCtr * 100).toFixed(1)}% on ${opp.page}.`,
      impact,
      effort,
      confidence: 0.85,
      priorityScore: computePriorityScore(impact, effort, 0.85),
      requiresApproval: true,
      actionType: 'publish',
    });
  }

  // 4. Striking-distance search opportunities
  for (const sd of (searchResult?.strikingDistance || []).slice(0, 5)) {
    const impact = Math.min(85, 35 + Math.round(Math.log10(Math.max(10, sd.estimatedTop3Upside)) * 18));
    const effort = CATEGORY_EFFORT.search_striking;
    rawOpps.push({
      id: `opp:${sha256Hex(sd.evidenceId).slice(0, 10)}`,
      domain,
      sourceAbility: 'growth.search',
      evidenceId: sd.evidenceId,
      category: 'search_striking',
      severity: 'medium',
      title: `Push striking-distance query "${sd.query}" into top 3 (+${sd.estimatedTop3Upside} est. clicks)`,
      rationale: `Currently pos ${sd.position} with ${sd.impressions} impressions on ${sd.page}.`,
      impact,
      effort,
      confidence: 0.75,
      priorityScore: computePriorityScore(impact, effort, 0.75),
      requiresApproval: true,
      actionType: 'publish',
    });
  }

  // 5. Cannibalization
  for (const c of (searchResult?.cannibalization || []).slice(0, 5)) {
    const impact = 60;
    const effort = CATEGORY_EFFORT.search_cannibalization;
    rawOpps.push({
      id: `opp:${sha256Hex(c.evidenceId).slice(0, 10)}`,
      domain,
      sourceAbility: 'growth.search',
      evidenceId: c.evidenceId,
      category: 'search_cannibalization',
      severity: 'medium',
      title: `Resolve keyword cannibalization for "${c.query}"`,
      rationale: `Competing URLs: ${c.competingPages.join(', ')}`,
      impact,
      effort,
      confidence: 0.85,
      priorityScore: computePriorityScore(impact, effort, 0.85),
      requiresApproval: true,
      actionType: 'production_mutation',
    });
  }

  // Deduplicate by evidenceId and sort deterministically by priorityScore desc, then id asc
  const deduped = new Map();
  for (const item of rawOpps) {
    if (!deduped.has(item.evidenceId)) {
      deduped.set(item.evidenceId, item);
    }
  }
  const opportunities = [...deduped.values()].sort(
    (a, b) => b.priorityScore - a.priorityScore || a.id.localeCompare(b.id),
  );

  let copyProposals = null;
  let tokensUsed = 0;
  let inferenceCalls = 0;

  if (typeof modelInvokeFn === 'function' && opportunities.length > 0) {
    const top5 = opportunities.slice(0, 5).map((o) => ({
      evidenceId: o.evidenceId,
      title: o.title,
      rationale: o.rationale,
    }));
    const prompt = `Draft concise, evidence-grounded copy/technical remediation proposals for the top growth opportunities on ${domain}. Cite each evidenceId and never invent metrics:\n${JSON.stringify(top5)}`;
    const res = await modelInvokeFn(prompt, { stage: 'positioning_and_copy_proposals', maxTokens: 500 });
    copyProposals = res?.text ?? res;
    tokensUsed += Number(res?.tokensUsed || 0);
    inferenceCalls += 1;
  }

  const output = {
    domain,
    totalOpportunities: opportunities.length,
    opportunities,
    topActions: opportunities.slice(0, 5),
    approvalRequiredActions: opportunities.filter((o) => o.requiresApproval),
    copyProposals,
    tokensUsed,
    inferenceCalls,
    durationMs: Date.now() - start,
  };

  return {
    ...output,
    evidenceHash: sha256Hex(output),
  };
}
