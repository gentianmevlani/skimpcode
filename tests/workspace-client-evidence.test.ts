// @vitest-environment happy-dom
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceHostClient, type WorkspaceSnapshot } from '../src/workspace-product/workspaceClient';
import { ObservatoryPage } from '../src/workspace-product/v4/observatory';
import { ConnectedAgentsMatrix } from '../src/workspace-product/v4/pages';
import type { V4Ctx } from '../src/workspace-product/v4/model';

vi.mock('../src/workspace-product/v4/embeds', () => ({ CodeAtlas3D: () => null }));
vi.mock('../src/workspace-product/v4/work', () => ({ ApprovalCard: () => null }));
afterEach(() => vi.unstubAllGlobals());

const receipt = { receiptId: 'rcpt_1', coreSha256: 'a'.repeat(64) };
const direct = {
  lifecycleState: 'COMPLETED', status: 'EXECUTED', executionPath: 'VERIFIED_DIRECT', routeTier: 'zero_token_wasm',
  assuranceClass: 'BOUNDED_VERIFICATION', capabilityId: 'math.double', tokensUsed: 0, receipt, receiptVerified: true,
  capital: { kind: 'reused_verified_capability' }, output: { result: 20 },
};
function snapshot(raw: Record<string, unknown>): WorkspaceSnapshot {
  const client = new WorkspaceHostClient();
  (client as unknown as { mergeRemoteSnapshot(raw: Record<string, unknown>): void }).mergeRemoteSnapshot(raw);
  return client.getSnapshot();
}
function turn(overrides: Record<string, unknown>) {
  return snapshot({ conversations: [{ conversationId: 'main', turns: [{ ...direct, ...overrides }] }] }).conversations[0]!.turns[0]!;
}

it('requires an explicit verified receipt and successful direct execution before showing reuse', () => {
  for (const overrides of [
    { lifecycleState: 'FAILED', status: 'UNVERIFIED', receiptVerified: false },
    { status: 'FAILED' }, { receiptVerified: undefined }, { receiptVerified: 'false' },
    { receipt: null }, { receiptId: 'conflict' }, { tokensUsed: undefined }, { tokensUsed: 1 },
    { assuranceClass: 'UNVERIFIED' }, { lifecycleState: 'AWAITING_APPROVAL' },
  ]) {
    const result = turn(overrides);
    expect(result.capital, JSON.stringify(overrides)).toBeNull();
    expect(result.assistantText).not.toContain('Executed verified');
  }
  expect(turn({ receiptVerified: undefined }).receiptVerified).toBe(false);
  expect(turn({ receiptVerified: 'false' }).receiptVerified).toBe(false);
});

it('distinguishes Wasm artifacts from other verified capabilities', () => {
  const ordinary = turn({ provenance: { artifactSha256: 'a'.repeat(64) } });
  expect(ordinary.capital?.label).toContain('Reused verified capability');
  expect(ordinary.capital?.wasmSha256).toBeNull();
  expect(ordinary.capital?.capabilityVersion).toBeNull();
  expect(ordinary.capital?.label).not.toContain('0.4 ms');
  const wasm = turn({ capital: { kind: 'verified_wasm_zero_token', wasmSha256: 'b'.repeat(64) } });
  expect(wasm.capital?.label).toContain('Verified Wasm');
});

it('reports receipt failures separately and counts only confirmed zero-token reuse on charts', () => {
  const tasks = [
    {}, { status: 'FAILED' }, { status: 'BLOCKED' }, { status: 'UNVERIFIED' },
    { status: 'ABSTAINED', decision: 'ABSTAIN' }, { tokensUsed: undefined },
    { assuranceClass: 'UNVERIFIED' }, { verifiedReuse: undefined }, { receiptVerified: false }, { tokensUsed: 100 },
  ].map((fields, i) => ({ ...direct, receiptId: receipt.receiptId, verifiedReuse: true, taskId: 'run' + i,
    createdAt: new Date().toISOString(), latencyMs: 10, ...fields }));
  const snap = snapshot({ tasks });
  vi.stubGlobal('React', React);
  const html = renderToStaticMarkup(React.createElement(ObservatoryPage, { ctx: { snap, client: new WorkspaceHostClient() } as V4Ctx, embedded: true }));
  const doc = document.createElement('div');
  doc.innerHTML = html;
  const chart = doc.querySelector('[aria-label="How requests were routed and how they ended"]');
  for (const outcome of ['Failed', 'Blocked', 'Unverified', 'Abstained']) expect(chart?.textContent).toContain(outcome);
  expect(doc.textContent).toContain('10% model-free');
  // Hooks are examples to copy: nothing may claim that another agent is held to the rules.
  const hooks = renderToStaticMarkup(React.createElement(ConnectedAgentsMatrix, { ctx: { snap, client: new WorkspaceHostClient() } as V4Ctx }));
  expect(hooks).toContain('SkimpCode cannot tell yet whether they are installed');
  expect(hooks).not.toMatch(/Enforce All Agents|enforced/i);
});

it('opens standalone preview without seeded tasks, claims, or fake signatures', async () => {
  const client = new WorkspaceHostClient();
  await client.ensureInitialized();
  expect(client.getSnapshot()).toMatchObject({
    capabilities: [], tasks: [], latestVibecheckReport: null, timeline: { events: [], ledgerValid: false },
    economics: { totalRuns: 0, zeroTokenHits: 0, verifiedReceiptsCount: 0 },
  });
  for (const payload of [null, receipt]) {
    expect(await client.verifyExecutionReceipt(payload, receipt.receiptId)).toMatchObject({ valid: false, ok: false });
  }
  expect(client.getConnectedAgentsState()).toMatchObject({ enforcedCount: 0, totalHeartbeats: 0 });
  await expect(client.enforceAgentChannel('all')).rejects.toThrow(/unavailable/);
  await expect(client.runAgentCanarySuite()).rejects.toThrow(/checks/);
  expect(await client.replayTimeline()).toMatchObject({ matched: false, ok: false, eventsReplayed: 0 });
  expect(await client.invokeCapabilityDirect('unknown')).toMatchObject({ ok: false, receiptId: '' });
  const pureEvaluator = vi.fn(() => 0);
  expect(await client.crystallizeFromTask({ capabilityId: 'test', title: 'test', candidateJs: '() => 0', pureEvaluator })).toMatchObject({ ok: false });
  expect(pureEvaluator).not.toHaveBeenCalled();
  expect(await client.runVibecheckRepoAssurance()).toBeNull();
  expect(await client.runWitnessedPreviewCheck({ url: 'http://localhost', goal: 'Click', targetSelector: '#test' }))
    .toMatchObject({ ok: false, decision: 'ABSTAIN', receiptHash: '' });
  await expect(client.runExoSkill('exo.repo_deep_assurance')).rejects.toThrow(/host/i);
  const result = await client.sendMessage({ prompt: 'Show test status' });
  expect(result).toMatchObject({ lifecycleState: 'ABSTAINED', canCrystallize: false, receiptVerified: false, capital: null });
  expect(client.getSnapshot().economics).toMatchObject({ zeroTokenHits: 0, verifiedReceiptsCount: 0 });
});

it('keeps preview editor and rollback available without claiming static checks or a signed receipt', async () => {
  const client = new WorkspaceHostClient();
  const turn = await client.sendMessage({ prompt: 'Save scratch.ts', proposedEdits: [{ path: 'scratch.ts', content: 'const x = 1;' }], manualEdit: true });
  expect(turn).toMatchObject({ lifecycleState: 'COMPLETED', assuranceClass: 'UNVERIFIED', receiptVerified: false, receipt: null });
  expect(turn?.checkpoint?.appliedToCheckout).toBe(false);
  expect(turn?.steps.some(s => s.kind === 'verification' && s.ok)).toBe(false);
  const rollback = await client.executeRollback(turn!.checkpoint!.checkpointId);
  expect(rollback).toMatchObject({ ok: true, rollback: { receipt: null, receiptId: null } });
  expect((await client.readWorkspaceFile('scratch.ts')).ok).toBe(false);
  await client.redoRecovery(rollback.rollback!.rollbackId);
  expect((await client.readWorkspaceFile('scratch.ts')).content).toBe('const x = 1;');
  expect(client.getSnapshot().economics.verifiedReceiptsCount).toBe(0);
});

it('keeps protected preview writes behind approval without awarding verified reuse', async () => {
  const client = new WorkspaceHostClient();
  const path = 'tests/approval.test.ts';
  const turn = await client.sendMessage({ prompt: 'Save preview', proposedEdits: [{ path, content: 'const example = 1;' }], manualEdit: true });
  expect(turn?.lifecycleState).toBe('AWAITING_APPROVAL');
  expect((await client.readWorkspaceFile(path)).ok).toBe(false);
  await client.respondToApproval(turn!.approvalId!, { approve: true, inputSource: 'pointer', deliberateFocus: true });
  expect((await client.readWorkspaceFile(path)).content).toBe('const example = 1;');
  expect(client.getSnapshot().tasks[0]).toMatchObject({ receiptVerified: false, assuranceClass: 'UNVERIFIED' });
});

it('keeps direct calls bound to the selected capability and forwards contract evidence', async () => {
  const selected = { capabilityId: 'math.double', title: 'Double cents', version: '1.0.0' };
  const payloads: Record<string, unknown>[] = [];
  let fail = false;
  const invoke = vi.fn(async ({ type, payload, requestId }) => {
    if (type === 'workspace.getSnapshot') return { snapshot: { capabilities: [selected] } };
    if (type === 'workspace.sendMessage') {
      payloads.push(payload);
      const result = fail ? { ...direct, status: 'FAILED', lifecycleState: 'FAILED' } : direct;
      return { ok: !fail, snapshot: { tasks: [{ ...direct, taskId: 'unrelated' }], conversations: [{ conversationId: 'conv_main', turns: [{ ...result, requestId }] }] } };
    }
    if (type === 'workspace.admitCapability') {
      payloads.push(payload);
      return { ok: true, admitted: true, capability: selected };
    }
    return { ok: true };
  });
  vi.stubGlobal('window', { islxWorkspace: { schema: 'islx.workspace-bridge/v1', onEvent: () => () => {}, invoke } });
  const client = new WorkspaceHostClient();
  expect(await client.invokeCapabilityDirect('missing')).toMatchObject({ ok: false });
  expect(await client.invokeCapabilityDirect(selected.capabilityId)).toMatchObject({ ok: true, receiptId: receipt.receiptId });
  expect(payloads[0]).toMatchObject({ capabilityId: selected.capabilityId, expectedCapabilityId: selected.capabilityId });
  fail = true;
  expect(await client.invokeCapabilityDirect(selected.capabilityId)).toMatchObject({ ok: false, receiptId: '' });
  const failedTask = await client.submitTask({ prompt: 'Double cents' });
  expect(failedTask.taskId).not.toBe('unrelated');
  expect(failedTask.status).toBe('FAILED');
  const candidateJs = 'function double(cents) { return cents * 2; }';
  for (const normativeContract of [undefined, null, '   ', {}]) {
    expect(await client.crystallizeFromTask({ ...selected, candidateJs, normativeContract }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/independent contract/i) });
  }
  expect(invoke.mock.calls.some(([request]) => request.type === 'workspace.admitCapability')).toBe(false);
  const evidence = {
    normativeContract: { preconditions: ['input.cents >= 0', 'input.cents <= 10000'], postconditions: ['result.value == input.cents * 2'] },
    independentTestVectors: [{ args: [2], expected: 4 }, { inputs: { cents: 14 }, expectedOutput: 28 }],
  };
  expect(await client.crystallizeFromTask({ ...selected, candidateJs, ...evidence })).toMatchObject({ ok: true });
  expect(payloads.at(-1)).toMatchObject(evidence);
  expect((await client.verifyExecutionReceipt(receipt)).valid).toBe(false);
  client.dispose();
});
