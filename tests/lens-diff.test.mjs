import test from 'node:test';
import assert from 'node:assert/strict';

import {
  renderLensMarkdown,
  renderLensHtml,
  computeBehavioralDiff,
  verifyLineageChain,
  computeLineageNodeHash,
  sha256Hex,
} from '../packages/lens/index.mjs';

function makeSampleLineage() {
  const step1 = {
    step: 1,
    kind: 'intent',
    summary: 'Locked initial transfer intent',
    parentHash: null,
  };
  step1.nodeHash = computeLineageNodeHash(step1);

  const step2 = {
    step: 2,
    kind: 'decisions',
    summary: 'Resolved concurrency and indeterminate-submit hazards',
    parentHash: step1.nodeHash,
  };
  step2.nodeHash = computeLineageNodeHash(step2);

  const step3 = {
    step: 3,
    kind: 'realization-swap',
    summary: 'Verified Rust realization with 1000-seed equivalence',
    parentHash: step2.nodeHash,
  };
  step3.nodeHash = computeLineageNodeHash(step3);

  return [step1, step2, step3];
}

function makeSampleGraph({ overrides = {} } = {}) {
  const base = {
    normative: {
      intent: 'Safe conserved transfer engine with owner authority and idempotent settlement',
      intentHash: sha256Hex('intent-v1'),
      decisions: {
        'scarcity-contention': 'first-atomic-reservation-wins',
        'indeterminate-external-effect': 'reconcile-before-retry',
        'late-or-duplicate-webhook': 'idempotent-monotonic-settlement',
      },
      decisionApprovals: {
        'scarcity-contention': { origin: 'owner-signed', approved: true },
        'indeterminate-external-effect': { origin: 'owner-signed', approved: true },
        'late-or-duplicate-webhook': { origin: 'owner-signed', approved: true },
      },
      safetyAxioms: [
        'owner-authority',
        'reviewed-recipient-binding',
        'nonnegative-balances',
        'conserve-available-plus-reserved',
      ],
      contracts: [
        'all a in Account: a.available >= 0',
        'sum(Account.available) + sum(Account.reserved) == old(sum(Account.available) + sum(Account.reserved))',
      ],
      contractsHash: sha256Hex('contracts-v1'),
      unresolvedHazards: [],
    },
    semantic: {
      domain: 'TransferEngine',
      version: '1.0.0',
      entities: ['Account', 'Transfer'],
      effects: ['reserve', 'submit', 'lookup', 'settle', 'webhook'],
      stateTransitions: ['reserved -> completed', 'reserved -> unknown', 'unknown -> completed'],
      capabilities: ['ledger', 'webhooks'],
    },
    lineage: makeSampleLineage(),
    ...overrides,
  };
  base.graphHash = base.graphHash ?? sha256Hex({ normative: base.normative, semantic: base.semantic });
  return base;
}

test('renderLensMarkdown and renderLensHtml are 100% deterministic (byte-identical) and zero-LLM honest', () => {
  const graph = makeSampleGraph();
  const evidence = {
    totalSeeds: 1000,
    passedAll: true,
    observationalEquivalencePassed: true,
    replayDeterminismPassed: true,
    perRealization: {
      'stateful-js': { passed: 1000, failed: 0 },
      'eventsourced-js': { passed: 1000, failed: 0 },
      rust: { passed: 1000, failed: 0 },
    },
    eventCounts: { webhookInFlight: 112, webhookDuplicate: 94, webhookPostCrash: 81 },
    defectiveRejections: { total: 6, rejected: 6 },
    releaseStatus: 'NO_SHIP',
  };
  const challenger = {
    passed: true,
    loopholesFound: [],
    mutationKillRate: 1,
    proposals: [],
  };

  const md1 = renderLensMarkdown(graph, evidence, challenger);
  const md2 = renderLensMarkdown(graph, evidence, challenger);
  assert.equal(md1, md2);
  assert.match(md1, /NO_SHIP|DEVELOPMENT ONLY/);
  assert.match(md1, /01\s*[·.]\s*Normative/i);
  assert.match(md1, /02\s*[·.]\s*Semantic/i);
  assert.match(md1, /03\s*[·.]\s*Realization/i);
  assert.match(md1, /04\s*[·.]\s*Evidence/i);
  assert.match(md1, /Limitations|Unresolved/i);

  const diff = computeBehavioralDiff(graph, graph, {
    realizationSwapInfo: { from: 'stateful-js', to: 'rust' },
    equivalenceEvidence: { observationalEquivalencePassed: true },
  });

  const html1 = renderLensHtml(graph, evidence, challenger, diff);
  const html2 = renderLensHtml(graph, evidence, challenger, diff);
  assert.equal(html1, html2);
  assert.ok(html1.includes('<!DOCTYPE html>') || html1.includes('<html'));
  assert.ok(!html1.includes('<script src="http'), 'HTML must be self-contained without external scripts');
});

test('renderLensHtml escapes untrusted XSS payloads in intent or summary', () => {
  const maliciousGraph = makeSampleGraph({
    overrides: {
      normative: {
        ...makeSampleGraph().normative,
        intent: '<script>alert("xss")</script>',
      },
    },
  });
  const html = renderLensHtml(maliciousGraph);
  assert.ok(!html.includes('<script>alert("xss")</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
});

test('computeBehavioralDiff distinguishes JS->Rust implementation swap from normative drift and safety violations', () => {
  const before = makeSampleGraph();
  const sameGraph = makeSampleGraph();

  // 1. Valid JS -> Rust implementation-only replacement
  const implDiff = computeBehavioralDiff(before, sameGraph, {
    realizationSwapInfo: { from: 'stateful-js', to: 'rust' },
    equivalenceEvidence: { observationalEquivalencePassed: true },
  });
  assert.equal(implDiff.isImplementationOnlyReplacement, true);
  assert.equal(implDiff.riskClassification, 'implementation-only');
  assert.equal(implDiff.normativeDecisionsChanged.length, 0);
  assert.equal(implDiff.contractsChanged.totalChanged, 0);
  assert.equal(implDiff.effectsAndTransitionsChanged.totalChanged, 0);

  // Without observational equivalence proof, implementation swap must NOT certify as implementation-only
  const unverifiedSwap = computeBehavioralDiff(before, sameGraph, {
    realizationSwapInfo: { from: 'stateful-js', to: 'rust' },
    equivalenceEvidence: { observationalEquivalencePassed: false },
  });
  assert.equal(unverifiedSwap.isImplementationOnlyReplacement, false);

  // 2. Approved policy change (tightened / signed decision change)
  const approvedAfter = makeSampleGraph();
  approvedAfter.normative.decisions['referential-lifecycle-deletion'] = 'block-while-pending';
  approvedAfter.normative.decisionApprovals['referential-lifecycle-deletion'] = {
    origin: 'owner-signed',
    approved: true,
  };
  approvedAfter.graphHash = sha256Hex({
    normative: approvedAfter.normative,
    semantic: approvedAfter.semantic,
  });

  const policyDiff = computeBehavioralDiff(before, approvedAfter);
  assert.equal(policyDiff.isImplementationOnlyReplacement, false);
  assert.equal(policyDiff.riskClassification, 'approved-policy-change');
  assert.ok(policyDiff.normativeDecisionsChanged.length > 0);

  // 3. Unapproved normative drift (decision mutated without owner approval)
  const unapprovedAfter = makeSampleGraph();
  unapprovedAfter.normative.decisions['scarcity-contention'] = 'optimistic-abort-on-conflict';
  unapprovedAfter.normative.decisionApprovals['scarcity-contention'] = {
    origin: 'fixture',
    approved: false,
  };
  unapprovedAfter.graphHash = sha256Hex({
    normative: unapprovedAfter.normative,
    semantic: unapprovedAfter.semantic,
  });

  const driftDiff = computeBehavioralDiff(before, unapprovedAfter);
  assert.equal(driftDiff.isImplementationOnlyReplacement, false);
  assert.equal(driftDiff.riskClassification, 'unapproved-normative-drift');

  // 4. Safety axiom violation
  const unsafeAfter = makeSampleGraph();
  unsafeAfter.normative.safetyAxioms = unsafeAfter.normative.safetyAxioms.filter(
    (a) => a !== 'owner-authority',
  );
  unsafeAfter.graphHash = sha256Hex({
    normative: unsafeAfter.normative,
    semantic: unsafeAfter.semantic,
  });

  const unsafeDiff = computeBehavioralDiff(before, unsafeAfter);
  assert.equal(unsafeDiff.isImplementationOnlyReplacement, false);
  assert.equal(unsafeDiff.riskClassification, 'safety-axiom-violation');
});

test('verifyLineageChain validates valid SHA-256 chain and flags tampering or broken ancestry', () => {
  const validChain = makeSampleLineage();
  const ok = verifyLineageChain(validChain);
  assert.equal(ok.valid, true);
  assert.equal(ok.length, 3);
  assert.equal(ok.brokenLinks.length, 0);

  // Tamper parentHash on step 3
  const brokenParent = structuredClone(validChain);
  brokenParent[2].parentHash = 'f'.repeat(64);
  const resBrokenParent = verifyLineageChain(brokenParent);
  assert.equal(resBrokenParent.valid, false);
  assert.ok(resBrokenParent.brokenLinks.length > 0 || resBrokenParent.errors.length > 0);

  // Tamper summary without updating nodeHash (unsealed entry tampering)
  const tamperedSummary = structuredClone(validChain);
  tamperedSummary[1].summary = 'Maliciously rewritten decision summary';
  const resTamperedSummary = verifyLineageChain(tamperedSummary);
  assert.equal(resTamperedSummary.valid, false);
  assert.ok(
    resTamperedSummary.brokenLinks.some((b) => b.code === 'NODE_HASH_TAMPERED') ||
    resTamperedSummary.errors.some((e) => /NODE_HASH_TAMPERED/i.test(String(e))),
  );

  // Tamper summary without updating nodeHash or invalid hex digest
  const invalidDigest = structuredClone(validChain);
  invalidDigest[1].nodeHash = 'not-a-valid-sha256';
  const resInvalidDigest = verifyLineageChain(invalidDigest);
  assert.equal(resInvalidDigest.valid, false);
});

test('computeBehavioralDiff catches silent contract deletion and wildcard permission tampering without patch approval', () => {
  const before = makeSampleGraph();
  before.normative.contracts = [
    { id: 'c1', expression: 'input.amount > 0', safetyAxiomId: null },
    { id: 'c2', expression: 'input.actor == input.sender', safetyAxiomId: 'owner-authority' },
  ];
  before.semantic.entities = [
    { name: 'Account', permissions: { update: ['owner'], delete: ['owner'] } },
  ];
  before.graphHash = sha256Hex({ normative: before.normative, semantic: before.semantic });

  // Deleting non-safety contract without patch approval -> unapproved-normative-drift
  const deletedNonSafety = structuredClone(before);
  deletedNonSafety.normative.contracts = [before.normative.contracts[1]];
  deletedNonSafety.graphHash = sha256Hex({ normative: deletedNonSafety.normative, semantic: deletedNonSafety.semantic });
  const nonSafetyDiff = computeBehavioralDiff(before, deletedNonSafety);
  assert.equal(nonSafetyDiff.riskClassification, 'unapproved-normative-drift');

  // Weakening permissions to wildcard 'anyone' -> safety-axiom-violation
  const wildcardPerm = structuredClone(before);
  wildcardPerm.semantic.entities = [
    { name: 'Account', permissions: { update: ['anyone'], delete: ['owner'] } },
  ];
  wildcardPerm.graphHash = sha256Hex({ normative: wildcardPerm.normative, semantic: wildcardPerm.semantic });
  const permDiff = computeBehavioralDiff(before, wildcardPerm);
  assert.equal(permDiff.riskClassification, 'safety-axiom-violation');
});
