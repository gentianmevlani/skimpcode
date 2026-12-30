/**
 * Ability: `growth.search` (v1.0.0)
 *
 * Deterministic Search Console opportunity analysis (0 LLM tokens) with an optional,
 * budget-bounded inference stage (`modelInvokeFn`) for buyer-intent clustering.
 */
import { sha256Hex } from '../pack-schema.mjs';

export const ABILITY_ID = 'growth.search';
export const ABILITY_VERSION = '1.0.0';

// Industry-standard baseline organic CTR curve by average position (1..10+)
const EXPECTED_CTR_BY_POS = [
  0.28, // pos 1
  0.15, // pos 2
  0.10, // pos 3
  0.07, // pos 4
  0.055, // pos 5
  0.045, // pos 6
  0.036, // pos 7
  0.030, // pos 8
  0.025, // pos 9
  0.020, // pos 10
];

export function expectedCtrForPosition(position) {
  const pos = Math.max(1, Math.round(Number(position) || 10));
  if (pos <= EXPECTED_CTR_BY_POS.length) {
    return EXPECTED_CTR_BY_POS[pos - 1];
  }
  return Math.max(0.005, 0.02 * (10 / pos));
}

export function parseGscCsv(csvText) {
  const lines = String(csvText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const header = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idx = (names) => header.findIndex((h) => names.includes(h));
  const qIdx = idx(['query', 'top queries', 'keyword']);
  const pIdx = idx(['page', 'url', 'top pages']);
  const cIdx = idx(['clicks']);
  const iIdx = idx(['impressions']);
  const ctrIdx = idx(['ctr']);
  const posIdx = idx(['position', 'avg position']);

  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
    const clicks = Number(cols[cIdx] ?? 0);
    const impressions = Number(cols[iIdx] ?? 0);
    const rawCtr = cols[ctrIdx];
    const ctr = rawCtr
      ? rawCtr.endsWith('%')
        ? Number(rawCtr.slice(0, -1)) / 100
        : Number(rawCtr)
      : impressions > 0
        ? clicks / impressions
        : 0;
    const position = Number(cols[posIdx] ?? 10);
    rows.push({
      query: qIdx >= 0 ? cols[qIdx] : '',
      page: pIdx >= 0 ? cols[pIdx] : '',
      clicks,
      impressions,
      ctr,
      position,
    });
  }
  return rows;
}

export async function runGrowthSearch({
  domain = '',
  gscRows = [],
  gscCsv = null,
  minImpressions = 100,
  modelInvokeFn = null,
} = {}) {
  const start = Date.now();
  const rows = Array.isArray(gscRows) && gscRows.length > 0
    ? gscRows
    : gscCsv
      ? parseGscCsv(gscCsv)
      : [];

  let totalClicks = 0;
  let totalImpressions = 0;
  let weightedPosSum = 0;

  const ctrOpportunities = [];
  const strikingDistance = [];
  const pagesByQuery = new Map();

  for (const raw of rows) {
    const query = String(raw.query || '').trim();
    const page = String(raw.page || '').trim();
    const clicks = Number(raw.clicks || 0);
    const impressions = Number(raw.impressions || 0);
    const position = Number(raw.position || 0);
    const ctr = Number.isFinite(raw.ctr)
      ? Number(raw.ctr)
      : impressions > 0
        ? clicks / impressions
        : 0;

    totalClicks += clicks;
    totalImpressions += impressions;
    weightedPosSum += position * impressions;

    if (query && page) {
      if (!pagesByQuery.has(query)) pagesByQuery.set(query, new Set());
      pagesByQuery.get(query).add(page);
    }

    if (impressions < minImpressions) continue;

    const expectedCtr = expectedCtrForPosition(position);
    const ctrGap = Number((expectedCtr - ctr).toFixed(4));
    const estimatedClickUpside = Math.max(0, Math.round(impressions * ctrGap));

    // High-impression, underperforming CTR opportunity
    if (position <= 10 && ctrGap >= 0.015 && estimatedClickUpside >= 5) {
      ctrOpportunities.push({
        evidenceId: `search:${domain}:ctr:${sha256Hex(`${query}|${page}`).slice(0, 10)}`,
        query,
        page,
        impressions,
        clicks,
        ctr: Number(ctr.toFixed(4)),
        expectedCtr: Number(expectedCtr.toFixed(4)),
        ctrGap,
        position: Number(position.toFixed(2)),
        estimatedClickUpside,
      });
    }

    // Striking-distance queries (positions 4..20 with meaningful impressions)
    if (position >= 4 && position <= 20) {
      const targetCtr = expectedCtrForPosition(3);
      const top3Upside = Math.max(0, Math.round(impressions * (targetCtr - ctr)));
      strikingDistance.push({
        evidenceId: `search:${domain}:strike:${sha256Hex(`${query}|${page}`).slice(0, 10)}`,
        query,
        page,
        impressions,
        clicks,
        ctr: Number(ctr.toFixed(4)),
        position: Number(position.toFixed(2)),
        estimatedTop3Upside: top3Upside,
      });
    }
  }

  ctrOpportunities.sort((a, b) => b.estimatedClickUpside - a.estimatedClickUpside);
  strikingDistance.sort((a, b) => b.estimatedTop3Upside - a.estimatedTop3Upside);

  const cannibalization = [];
  for (const [query, pages] of pagesByQuery.entries()) {
    if (pages.size > 1) {
      cannibalization.push({
        evidenceId: `search:${domain}:cannib:${sha256Hex(query).slice(0, 10)}`,
        query,
        competingPages: [...pages].sort(),
      });
    }
  }

  let intentClusters = null;
  let tokensUsed = 0;
  let inferenceCalls = 0;

  if (typeof modelInvokeFn === 'function' && rows.length > 0) {
    const topQueries = [...new Set(rows.slice(0, 25).map((r) => r.query).filter(Boolean))];
    if (topQueries.length > 0) {
      const prompt = `Group these search queries for ${domain} by buyer intent (informational, commercial, transactional, navigational) and return concise JSON:\n${JSON.stringify(topQueries)}`;
      const res = await modelInvokeFn(prompt, { stage: 'buyer_intent_clustering', maxTokens: 400 });
      intentClusters = res?.text ?? res;
      tokensUsed += Number(res?.tokensUsed || 0);
      inferenceCalls += 1;
    }
  }

  const output = {
    domain,
    rowCount: rows.length,
    summary: {
      totalClicks,
      totalImpressions,
      avgCtr: totalImpressions > 0 ? Number((totalClicks / totalImpressions).toFixed(4)) : 0,
      weightedAvgPosition: totalImpressions > 0 ? Number((weightedPosSum / totalImpressions).toFixed(2)) : 0,
      ctrOpportunityCount: ctrOpportunities.length,
      strikingDistanceCount: strikingDistance.length,
      cannibalizationCount: cannibalization.length,
    },
    ctrOpportunities: ctrOpportunities.slice(0, 20),
    strikingDistance: strikingDistance.slice(0, 20),
    cannibalization: cannibalization.slice(0, 20),
    intentClusters,
    tokensUsed,
    inferenceCalls,
    durationMs: Date.now() - start,
  };

  return {
    ...output,
    evidenceHash: sha256Hex(output),
  };
}
