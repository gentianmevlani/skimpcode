import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AbstractionObserver } from '../src/abstraction.mjs';

function fixture() {
  const observer = new AbstractionObserver();
  let receipt = 0;
  function pair(x, y, { scope = 'local', gap = false, hash = 'original', offset = 0, receipts = [++receipt, ++receipt] } = {}) {
    const first = observer.begin(scope, scope);
    observer.observe(first, { receipt: receipts[0], pin: { id: 'a', hash }, title: 'A', input: x, output: x * 2 });
    if (gap) observer.begin(scope, scope);
    const second = observer.begin(scope, scope);
    return observer.observe(second, {
      receipt: receipts[1], pin: { id: 'b', hash: 'b' }, title: 'B', input: x * 2 + offset, output: y,
    });
  }
  return { observer, pair };
}

test('distinct linked examples must share scope and exact admissions', () => {
  const { observer, pair } = fixture();
  assert.equal(pair(0, -5), null);
  assert.equal(pair(1, -3), null);
  assert.equal(pair(2, -1, { gap: true }), null);
  assert.equal(pair(2, -1, { hash: 'replaced' }), null);
  assert.equal(pair(2, -1, { offset: 1 }), null);
  const proposal = pair(2, -1);
  assert.deepEqual(proposal.normativeContract.postconditions, ['result.value == input.x * 2 - 5']);
  assert.equal(observer.get(proposal.proposalId, 'other'), null);
  assert.equal(pair(3, 1, { scope: 'other' }), null);
  assert.equal(observer.get(proposal.proposalId, 'local'), null);
  assert.equal(pair(3, 1), null);
});

test('contradictory observations withdraw pending suggestions and fractional slopes abstain', () => {
  const { observer, pair } = fixture();
  pair(1, 3);
  pair(2, 5);
  const proposal = pair(3, 7);
  assert.ok(observer.get(proposal.proposalId, 'local'));
  assert.equal(pair(4, 100), null);
  assert.equal(observer.get(proposal.proposalId, 'local'), null);
  const fractional = fixture();
  fractional.pair(0, 0);
  fractional.pair(2, 1);
  assert.equal(fractional.pair(4, 2), null);
});

test('receipts must be present and distinct both within and across observed pairs', () => {
  const { observer, pair } = fixture();
  const receipts = [['a1', 'b1'], ['a2', 'b2'], ['a3', 'b3']];
  pair(10, 25, { receipts: receipts[0] });
  pair(20, 45, { receipts: receipts[1] });
  for (const reused of [['a3', 'a3'], ['a1', 'new'], ['new', 'b2'], ['b1', 'a2'], ['', 'b3'], ['a3', null]]) {
    assert.equal(pair(30, 65, { receipts: reused }), null);
    assert.deepEqual(observer.list('local'), []);
  }
  const proposal = pair(30, 65, { receipts: receipts[2] });
  const accepted = observer.get(proposal.proposalId, 'local');
  assert.deepEqual(accepted.receiptPairs, receipts);
  assert.equal(proposal.receiptPairs, undefined);
  assert.deepEqual(accepted.proposal.independentTestVectors, [
    { args: [10], expected: 25 }, { args: [20], expected: 45 }, { args: [30], expected: 65 },
  ]);
});

test('same input adds no evidence and a conflicting result withdraws its pending review', () => {
  const { observer, pair } = fixture();
  pair(10, 25);
  pair(20, 45);
  assert.equal(pair(10, 25), null);
  assert.deepEqual(observer.list('local'), []);
  const proposal = pair(30, 65);
  const before = observer.get(proposal.proposalId, 'local');
  assert.equal(pair(20, 45), null);
  assert.deepEqual(observer.list('local'), [before]);
  assert.equal(pair(20, 46), null);
  assert.equal(observer.get(proposal.proposalId, 'local'), null);
  assert.deepEqual(observer.list('local'), []);
  assert.equal(pair(40, 85), null);
});

test('new bounds and evicted evidence replace pending reviews without changing the parent identity', () => {
  const { observer, pair } = fixture();
  const run = x => pair(x, x * 2 + 5, { receipts: ['a' + x, 'b' + x] });
  run(10);
  run(20);
  const prior = run(30);
  const wider = run(100);
  assert.ok(wider);
  assert.equal(wider.capabilityId, prior.capabilityId);
  assert.equal(observer.get(prior.proposalId, 'local'), null);
  assert.deepEqual(wider.normativeContract.preconditions, ['input.x >= 10', 'input.x <= 100']);
  // Dropping the oldest point changes the evidence even when both endpoints
  // are retained. Later, the previous maximum leaves the window as well.
  for (const x of [5, 40, 50, 60]) run(x);
  const refreshed = run(70);
  assert.ok(refreshed);
  assert.equal(observer.get(wider.proposalId, 'local'), null);
  const { proposal, receiptPairs } = observer.get(refreshed.proposalId, 'local');
  const retained = [20, 30, 100, 5, 40, 50, 60, 70];
  assert.deepEqual(proposal.normativeContract.preconditions, ['input.x >= 5', 'input.x <= 100']);
  assert.deepEqual(proposal.independentTestVectors, retained.map(x => ({ args: [x], expected: x * 2 + 5 })));
  assert.deepEqual(receiptPairs, retained.map(x => ['a' + x, 'b' + x]));
  for (const x of [80, 90]) run(x);
  const narrower = run(95);
  assert.deepEqual(narrower.normativeContract.preconditions, ['input.x >= 5', 'input.x <= 95']);
  assert.equal(observer.get(refreshed.proposalId, 'local'), null);
});

test('review listings are isolated copies for the original scope only', () => {
  const { observer, pair } = fixture();
  pair(10, 25);
  pair(20, 45);
  const { proposalId } = pair(30, 65);
  const original = observer.get(proposalId, 'local');
  assert.deepEqual(observer.list('other'), []);
  const [listing] = observer.list('local');
  listing.pins.reverse();
  listing.receiptPairs[0][1] = 'replacement';
  listing.proposal.independentTestVectors[0].args[0] = 0;
  assert.deepEqual(observer.get(proposalId, 'local'), original);
  assert.deepEqual(observer.list('local'), [original]);
  observer.begin('other', 'local');
  assert.deepEqual(observer.list('local'), []);
  assert.deepEqual(observer.list('other'), []);
  assert.equal(observer.get(proposalId, 'local'), null);
});

test('quadratic discovery handles irregular spacing, negative terms and shuffled inputs', () => {
  const { pair } = fixture();
  const run = x => pair(x, 3 * x * x - 2 * x - 7);
  for (const x of [15, -4, 10]) assert.equal(run(x), null);
  const result = run(2);
  assert.deepEqual(result.normativeContract, {
    preconditions: ['input.x >= -4', 'input.x <= 15'],
    postconditions: ['result.value == input.x * input.x * 3 - 2 * input.x - 7'],
  });
  assert.equal(run(3), null);
});

test('conditional discovery needs adjacent boundary observations and withdraws the old linear review', () => {
  const { observer, pair } = fixture();
  const run = x => pair(x, x <= 10 ? x * 2 : x + 3);
  run(1);
  run(4);
  const linear = run(10);
  for (const x of [20, 15, 12]) assert.equal(run(x), null);
  assert.equal(observer.get(linear.proposalId, 'local'), null);
  const branch = run(11);
  assert.deepEqual(branch.normativeContract.postconditions, [
    '(input.x <= 10) implies (result.value == input.x * 2 + 0)',
    '(input.x > 10) implies (result.value == input.x * 1 + 3)',
  ]);
  assert.equal(observer.get(branch.proposalId, 'local').receiptPairs.length, 7);
  assert.equal(observer.get(linear.proposalId, 'local'), null);
});

test('fractional quadratic coefficients, cubic samples and ambiguous cuts abstain', () => {
  for (const fn of [x => x * (x + 1) / 2, x => x ** 3]) {
    const { pair } = fixture();
    for (const x of [1, 2, 3, 4, 5, 6]) assert.equal(pair(x, fn(x)), null);
  }
  const { pair, observer } = fixture();
  for (const x of [-3, -2, -1, 0, 1, 2, 3]) pair(x, Math.abs(x));
  assert.deepEqual(observer.list('local'), []);
});
