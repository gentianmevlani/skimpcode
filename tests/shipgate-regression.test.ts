import { expect, it } from 'vitest';
import type { ShipgateReport } from '../agent-hub/contracts';
import { shipgateHolds, shipgateIntroduced } from '../agent-hub/shipgate-gate';

function report(claim: string, overrides: Partial<ShipgateReport> = {}): ShipgateReport {
  return {
    status: 'ran', decision: claim ? 'BLOCKED' : 'CLEAR', coverage: 'repository-gates-only',
    requirementsEvaluated: 0, gates: ['imports'], reasons: [], note: '',
    evidence: [{ id: 'imports', result: claim ? 'fail' : 'pass', claim: claim || 'Imports resolved' }],
    ...overrides,
  };
}

it('detects replacement findings even when totals stay level or fall', () => {
  const baseline = report('2 phantom import(s): a.ts:x, b.ts:y');
  for (const claim of ['2 phantom import(s): a.ts:x, c.ts:z', '1 phantom import(s): c.ts:z', '2 phantom import(s): a.ts:x, a.ts:x']) {
    expect(shipgateHolds(baseline, report(claim))).toBe(false);
    expect(shipgateIntroduced(baseline, report(claim))).toEqual(['imports: ' + claim]);
  }
  expect(shipgateHolds(baseline, report('1 phantom import(s): b.ts:y'))).toBe(true);
  expect(shipgateHolds(baseline, baseline)).toBe(true);
  expect(shipgateHolds(baseline, report(''))).toBe(true);
});

it('refuses a contradictory, absent or incomplete scan even if labeled clear', () => {
  for (const after of [report('', { status: 'unavailable' }), report('', { coverage: 'none' }),
    report('', { evidence: [] }), report('broken', { decision: 'CLEAR' }),
    report('', { evidence: [{ id: 'imports', result: 'unknown', claim: 'unknown' }] })]) {
    expect(shipgateHolds(null, after)).toBe(false);
  }
});

it('does not grant baseline exceptions to inconclusive or missing gates', () => {
  const baseline = report('1 failure');
  expect(shipgateHolds(baseline, report('1 failure', {
    evidence: [{ id: 'imports', result: 'unknown', claim: '1 failure' }],
  }))).toBe(false);
  expect(shipgateHolds(baseline, report('', {
    evidence: [{ id: 'different', result: 'pass', claim: 'ok' }],
  }))).toBe(false);
});
