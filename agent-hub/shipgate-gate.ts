/**
 * Compare repository scan evidence for the local patch review. ShipGate remains
 * the release authority. This module also runs in the renderer.
 */
import type { ShipgateReport } from './contracts.js';

type Evidence = ShipgateReport['evidence'][number];

function countedClaim(claim: string) {
  const match = /^(\d+) ([^:]+): (.+)$/.exec(claim);
  if (!match) return null;
  const items = match[3]!.split(', ');
  return { count: Number(match[1]), label: match[2], items };
}

function existingFailure(before: Evidence | undefined, after: Evidence): boolean {
  if (before?.result !== 'fail' || after.result !== 'fail' || !after.claim.trim()) return false;
  if (before.claim === after.claim) return true;
  const prior = countedClaim(before.claim);
  const next = countedClaim(after.claim);
  if (!prior || !next || prior.label !== next.label || next.count > prior.count) return false;
  // The producer clips long claims. Never infer a subset from counts alone.
  if (before.claim.length >= 200 || after.claim.length >= 200 ||
      prior.items.length !== prior.count || next.items.length !== next.count) return false;
  for (const item of next.items) {
    const index = prior.items.indexOf(item);
    if (index === -1) return false;
    prior.items.splice(index, 1);
  }
  return true;
}

export function shipgateIntroduced(baseline: ShipgateReport | null, after: ShipgateReport): string[] {
  const before = new Map((baseline?.evidence ?? []).map(e => [e.id, e]));
  return after.evidence
    .filter(e => e.result !== 'pass' && !existingFailure(before.get(e.id), e))
    .map(e => `${e.id}: ${e.claim}`);
}

function ranScan(report: ShipgateReport): boolean {
  return report.status === 'ran' && report.coverage === 'repository-gates-only' &&
    report.evidence.length > 0 && report.evidence.every(e => e.id && e.claim.trim()) &&
    new Set(report.evidence.map(e => e.id)).size === report.evidence.length;
}

/** A pre-existing blocker remains a limitation on a patch, never a clean scan. */
export function shipgateHolds(baseline: ShipgateReport | null, after: ShipgateReport): boolean {
  if (!ranScan(after)) return false;
  if (baseline && ranScan(baseline)) {
    const covered = new Set(after.evidence.map(e => e.id));
    if (baseline.evidence.some(e => !covered.has(e.id))) return false;
  }
  if (after.decision === 'CLEAR') return after.evidence.every(e => e.result === 'pass');
  return after.decision === 'BLOCKED' && baseline?.decision === 'BLOCKED' && ranScan(baseline)
    && after.evidence.some(e => e.result === 'fail') && shipgateIntroduced(baseline, after).length === 0;
}
