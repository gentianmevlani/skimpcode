import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWorkspaceHost, WorkspaceEconomicsLedger } from '../src/index.mjs';
import { InferenceMeter } from '../src/economics.mjs';

async function fixture(t, runner) {
  const dir = mkdtempSync(join(tmpdir(), 'islx-cost-'));
  const workspaceRoot = join(dir, 'repo');
  mkdirSync(workspaceRoot);
  const host = await createWorkspaceHost({
    workspaceRoot, stateDir: join(dir, 'state'), loadEcosystem: false,
    providers: { 'claude-code': runner, fast_islx: runner },
  });
  t.after(async () => { await host.close(); rmSync(dir, { recursive: true, force: true }); });
  await host.openProject(workspaceRoot, { waitForReflexes: false });
  const created = await host.handleBridgeCommand({
    type: 'workspace.createConversation', payload: { title: 'Costs', providerId: 'claude-code', modelId: 'default' },
  });
  const run = (extra = {}) => host.submitConversationTurn({
    conversationId: created.activeConversationId, prompt: 'Document the export settings', ...extra,
  });
  return { run, host, workspaceRoot };
}

const charge = costUsd => ({ text: 'Done', modelInvoked: true, tokensUsed: 50, usage: { input: 40, output: 10, costUsd, calls: 1 } });

test('reported costs include failed calls once, preserve unknown amounts and exclude CPU estimates', async t => {
  let step = 0;
  const { run, host } = await fixture(t, async ({ onUsage }) => {
    onUsage?.(charge(999).usage);
    switch (++step) {
      case 1: return charge(0.125);
      case 2: return { ...charge(0.25), ok: false, reason: 'Failed' };
      case 3: throw Object.assign(new Error('Stopped'), charge(0.5));
      default: throw new Error('Incomplete');
    }
  });
  assert.equal((await run()).ok, true);
  assert.equal((await run()).ok, false);
  assert.equal((await run()).ok, false);
  const priced = host.economics.getSummary();
  assert.equal(priced.totalInferenceUsd, 0.875);
  assert.equal(priced.totalUsd, 0.875);
  assert.equal(priced.unpricedRuns, 0);
  assert.equal(priced.totalTokensUsed, 150);
  assert.notEqual(priced.estimatedInferenceUsd, priced.totalInferenceUsd);
  assert.equal(host.getCapitalSummary().liveSpendUsd, null);
  const failed = await run();
  assert.equal(failed.ok, false);
  assert.equal(failed.turn.usage.costUsd, null);
  const all = host.economics.getSummary();
  assert.equal(all.totalInferenceUsd, null);
  assert.equal(all.totalUsd, null);
  assert.equal(all.reportedInferenceUsd, 0.875);
  assert.equal(all.unpricedRuns, 1);
});

test('external runner claims, nested output fields and absent prices cannot establish zero inference cost', async t => {
  const { run, host } = await fixture(t, async () => ({ text: 'Done', output: charge(20), modelInvoked: false, tokensUsed: 0 }));
  await run({ customRunner: async () => ({ ...charge(0), modelInvoked: false, tokensUsed: 0 }) });
  await run();
  await host.submitTask({ prompt: 'Document the export settings', fallbackModel: async () => ({ ...charge(55), output: 'Done' }) });
  const all = host.economics.getSummary();
  assert.equal(all.totalRuns, 3);
  assert.equal(all.unpricedRuns, 3);
  assert.equal(all.reportedInferenceUsd, null);
  assert.equal(all.totalInferenceUsd, null);
  assert.equal(all.estimatedInferenceUsd, null);
});

test('provider proposals are priced once before owner approval and never charged again on local resumption', async t => {
  let calls = 0;
  const { run, host, workspaceRoot } = await fixture(t, async () => {
    calls++;
    return { ...charge(0.125), proposedDeletions: ['old.txt'] };
  });
  writeFileSync(join(workspaceRoot, 'old.txt'), 'old');
  const result = await run();
  assert.equal(result.status, 'AWAITING_APPROVAL');
  const approved = await host.respondToApproval(result.approvalRequired.approvalId, { approve: true });
  assert.equal(approved.ok, true);
  assert.equal(calls, 1);
  assert.equal(host.economics.getSummary().totalInferenceUsd, 0.125);
  assert.equal(host.economics.getSummary().totalTokensUsed, 50);
  assert.equal(host.economics.runs.at(-1).costBasis, 'no-inference');
});

test('registered task fallback contributes provider-reported amounts on unsuccessful SDK execution', async t => {
  const { host } = await fixture(t, async () => ({ ...charge(0.25), output: 'partial', ok: false }));
  const result = await host.submitTask({ prompt: 'Document the export settings' });
  assert.equal(result.ok, false);
  assert.equal(host.economics.getSummary().totalInferenceUsd, 0.25);
});

test('mixed attempts retain a known subtotal, reject malformed dollars and handle zero without treating it as reuse', async () => {
  const ledger = new WorkspaceEconomicsLedger();
  const entry = { taskId: 't', tier: 'fast_islx', tokensUsed: 1, status: 'EXECUTED' };
  const meter = new InferenceMeter();
  await meter.invoke(async () => charge(0), {}, { trusted: true });
  const zero = ledger.recordExecution({ ...entry, meter });
  assert.equal(zero.inferenceUsd, 0);
  assert.equal(zero.costBasis, 'provider-reported');
  assert.equal(zero.verifiedReuse, false);
  await meter.invoke(async () => charge(0.25), {}, { trusted: true });
  meter.unknown();
  const partial = ledger.recordExecution({ ...entry, meter });
  assert.equal(partial.inferenceUsd, null);
  assert.equal(partial.reportedInferenceUsd, 0.25);
  for (const cost of [null, undefined, NaN, Infinity, -1, '0.25']) {
    const invalid = new InferenceMeter();
    await invalid.invoke(async () => charge(cost), {}, { trusted: true });
    assert.equal(ledger.recordExecution({ ...entry, meter: invalid }).inferenceUsd, null);
  }
  const all = ledger.getSummary();
  assert.equal(all.byTier.fast_islx.inferenceUsd, null);
  assert.equal(all.reportedInferenceUsd, 0.25);
  assert.equal(all.unpricedRuns, 7);
});
