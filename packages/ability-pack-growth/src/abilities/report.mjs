/**
 * Ability: `growth.report` (v1.0.0)
 *
 * Deterministic evidence-backed JSON + Markdown report generator with sealed receipts
 * and snapshot diffing. Optional inference stage (`modelInvokeFn`) for executive summary.
 */
import { sha256Hex } from '../pack-schema.mjs';

export const ABILITY_ID = 'growth.report';
export const ABILITY_VERSION = '1.0.0';

function computeSnapshotDiff(currentResults, priorSnapshot) {
  if (!priorSnapshot || !Array.isArray(priorSnapshot.domains)) {
    return { hasPrior: false, resolvedFindings: [], newFindings: [] };
  }
  const priorIds = new Set();
  for (const d of priorSnapshot.domains) {
    for (const o of d.opportunities?.opportunities || []) {
      priorIds.add(o.evidenceId);
    }
  }
  const currentIds = new Set();
  for (const d of currentResults) {
    for (const o of d.opportunities?.opportunities || []) {
      currentIds.add(o.evidenceId);
    }
  }
  return {
    hasPrior: true,
    priorGeneratedAt: priorSnapshot.generatedAt || null,
    newFindings: [...currentIds].filter((id) => !priorIds.has(id)).sort(),
    resolvedFindings: [...priorIds].filter((id) => !currentIds.has(id)).sort(),
  };
}

export async function runGrowthReport({
  portfolioResults = [],
  receipts = [],
  priorSnapshot = null,
  generatedAt = new Date().toISOString(),
  modelInvokeFn = null,
} = {}) {
  const start = Date.now();
  const diff = computeSnapshotDiff(portfolioResults, priorSnapshot);

  const totalTokens = receipts.reduce((sum, r) => sum + Number(r.tokensUsed || 0), 0);
  const totalInferenceCalls = receipts.reduce((sum, r) => sum + Number(r.inferenceCalls || 0), 0);
  const cacheHits = receipts.filter((r) => r.cacheHit).length;

  let executiveSummary = null;
  let tokensUsed = 0;
  let inferenceCalls = 0;

  if (typeof modelInvokeFn === 'function' && portfolioResults.length > 0) {
    const compact = portfolioResults.map((d) => ({
      domain: d.domain,
      httpStatus: d.audit?.status,
      findingCount: d.audit?.findings?.length ?? 0,
      claimViolations: d.claims?.violations?.length ?? 0,
      topOpportunities: (d.opportunities?.topActions || []).slice(0, 3).map((o) => ({
        evidenceId: o.evidenceId,
        title: o.title,
        score: o.priorityScore,
      })),
    }));
    const prompt = `Write a concise 4-bullet executive growth summary based strictly on these verified findings (cite domains and counts, do not fabricate metrics):\n${JSON.stringify(compact)}`;
    const res = await modelInvokeFn(prompt, { stage: 'executive_summary_synthesis', maxTokens: 350 });
    executiveSummary = res?.text ?? res;
    tokensUsed += Number(res?.tokensUsed || 0);
    inferenceCalls += 1;
  }

  const lines = [
    '# SkimpCode Growth Intelligence Report',
    '',
    `- **Generated**: ${generatedAt}`,
    `- **Domains audited**: ${portfolioResults.map((d) => d.domain).join(', ')}`,
    `- **Total LLM tokens used**: ${totalTokens + tokensUsed} (${totalInferenceCalls + inferenceCalls} inference calls, ${cacheHits} deterministic cache hits)`,
    `- **Sealed receipts**: ${receipts.length}`,
    '',
  ];

  if (executiveSummary) {
    lines.push('## Executive Summary', '', String(executiveSummary), '');
  }

  lines.push(
    '## Portfolio Scorecard',
    '',
    '| Domain | HTTP | Title | robots.txt | sitemap.xml | llms.txt | JSON-LD | Claim Violations | Opportunities |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  );

  for (const d of portfolioResults) {
    const a = d.audit;
    const c = d.claims;
    const o = d.opportunities;
    lines.push(
      `| ${d.domain} | ${a?.status ?? 'N/A'} | ${a?.metadata?.title ? 'Yes' : 'No'} | ${a?.crawlerAccess?.robotsTxtPresent ? 'Yes' : 'No'} | ${a?.crawlerAccess?.sitemapPresent ? 'Yes' : 'No'} | ${a?.crawlerAccess?.llmsTxtPresent ? 'Yes' : 'No'} | ${(a?.metadata?.jsonLdTypes?.length || 0) > 0 ? a.metadata.jsonLdTypes.join(', ') : 'No'} | ${c?.violations?.length ?? 0} | ${o?.totalOpportunities ?? 0} |`,
    );
  }
  lines.push('');

  if (diff.hasPrior) {
    lines.push(
      '## Delta vs. Prior Snapshot',
      '',
      `- **New findings**: ${diff.newFindings.length}`,
      `- **Resolved findings**: ${diff.resolvedFindings.length}`,
      '',
    );
  }

  lines.push('## Top Prioritized Opportunities (Approval-Gated)', '');
  for (const d of portfolioResults) {
    lines.push(`### ${d.domain}`, '');
    const top = d.opportunities?.topActions || [];
    if (top.length === 0) {
      lines.push('- No open opportunities detected.', '');
      continue;
    }
    for (const item of top) {
      lines.push(
        `- **[${item.severity.toUpperCase()} · score ${item.priorityScore}]** ${item.title} — ${item.rationale} (\`${item.evidenceId}\`, approval: \`${item.requiresApproval ? 'required' : 'none'}\`)`,
      );
    }
    lines.push('');
  }

  const markdown = lines.join('\n');
  const jsonReport = {
    schema: 'islx.growth-report/v1',
    generatedAt,
    totals: {
      domains: portfolioResults.length,
      tokensUsed: totalTokens + tokensUsed,
      inferenceCalls: totalInferenceCalls + inferenceCalls,
      cacheHits,
      receiptCount: receipts.length,
    },
    diff,
    executiveSummary,
    domains: portfolioResults,
    receipts,
  };

  const output = {
    jsonReport,
    markdown,
    diff,
    receipts,
    tokensUsed,
    inferenceCalls,
    durationMs: Date.now() - start,
  };

  return {
    ...output,
    evidenceHash: sha256Hex(output),
  };
}
