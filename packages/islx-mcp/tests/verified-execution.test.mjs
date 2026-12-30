import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ISLX, signExecutionReceipt, normalizeSigningKeyPair } from '../../sdk/src/index.mjs';
import { callMcpTool, createMcpRuntimeContext } from '../src/tools.mjs';

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'islx-mcp-check-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const runtime = await ISLX.create({ workspaceRoot: root, stateDir: join(root, 'state'), loadEcosystem: false });
  const ctx = await createMcpRuntimeContext({ runtime, workspaceRoot: root });
  runtime.capabilities.register({ capabilityId: 'math.double', assuranceTier: 'CONTRACT_VERIFIED',
    invokeFn: ({ value }) => ({ result: value * 2 }) });
  const run = () => callMcpTool('islx_execute', { capabilityId: 'math.double', inputs: { value: 12 } }, ctx);
  return { ctx, runtime, run };
}

test('MCP checks the signed result before returning output or recording follow-up signals', async t => {
  const { ctx, runtime, run } = await fixture(t);
  const good = (await run()).structuredContent;
  assert.equal(good.ok, true, good.reason);
  assert.equal(good.output.result, 24);
  assert.equal(ctx._recentExecutions.length, 1);
  const original = runtime.execute.bind(runtime);
  for (const mutate of [
    r => ({ ...r, receipt: null }),
    r => ({ ...r, receipt: signExecutionReceipt(r.receipt.core, normalizeSigningKeyPair()) }),
    r => ({ ...r, receipt: good.receipt }),
    r => ({ ...r, output: { result: 25 } }),
    r => ({ ...r, stepOutputs: { result: 42 } }),
    r => ({ ...r, metrics: { ...r.metrics, tokensUsed: 12 } }),
  ]) {
    runtime.execute = async request => mutate(await original(request));
    const res = await run();
    assert.equal(res.isError, true);
    assert.equal(res.structuredContent.status, 'UNVERIFIED');
    assert.equal(res.structuredContent.output, null);
    assert.equal(ctx._recentExecutions.length, 1);
  }
});

test('MCP verification alone cannot record a confirmed commit', async t => {
  const { ctx, runtime, run } = await fixture(t);
  const { receipt } = (await run()).structuredContent;
  const result = await callMcpTool('islx_verify_receipt', { receipt }, ctx);
  assert.equal(result.structuredContent.valid, true);
  assert.equal(runtime.telemetry.getEvents().some(e => e.signal === 'CONFIRMED_COMMIT'), false);
});

test('MCP pins identical calls to different targets and rejects replay of an entire earlier result', async t => {
  const { ctx, runtime, run } = await fixture(t);
  const execute = runtime.execute.bind(runtime);
  let previous;
  runtime.execute = async request => (previous = await execute(request));
  const first = (await run()).structuredContent;
  const second = (await run()).structuredContent;
  assert.equal(first.verifiedReuse, true);
  assert.equal(second.verifiedReuse, true);
  assert.notEqual(first.receipt.core.stateTargetHash, second.receipt.core.stateTargetHash);
  runtime.execute = async () => previous;
  const replay = await run();
  assert.equal(replay.isError, true);
  assert.equal(replay.structuredContent.code, 'RECEIPT_BINDING_MISMATCH');
  assert.equal(ctx._recentExecutions.length, 2);
});

test('an explicit capability miss with a successful provider fallback earns no MCP reuse credit', async t => {
  const { ctx, runtime } = await fixture(t);
  runtime.providers = () => ({ output: 'draft', tokensUsed: 5 });
  const result = await callMcpTool('islx_execute', { capabilityId: 'math.missing' }, ctx);
  assert.equal(result.structuredContent.ok, true);
  assert.equal(result.structuredContent.status, 'EXECUTED_WITH_PROVIDER_FALLBACK');
  assert.equal(result.structuredContent.receiptVerification.valid, true);
  assert.equal(result.structuredContent.verifiedReuse, false);
  assert.equal(result.structuredContent.metrics.tokensUsed, 5);
  assert.deepEqual(ctx._recentExecutions, []);
});
