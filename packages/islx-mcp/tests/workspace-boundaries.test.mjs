import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { callMcpTool, clearCapabilityQuarantine, createMcpRuntimeContext, handleMcpRequest,
  markCapabilityQuarantined, routeBeforeModel } from '../src/index.mjs';

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'islx-workspaces-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const a = join(root, 'a');
  const b = join(root, 'b');
  const base = join(root, 'state');
  mkdirSync(a);
  mkdirSync(b);
  return { a, b, base };
}

const double = {
  capId: 'local.double',
  agentJsCode: 'function double(cents) { return cents * 2; }',
  normativeContract: {
    preconditions: ['input.cents >= 0', 'input.cents <= 1000000'],
    postconditions: ['result.value == input.cents * 2'],
  },
};

for (const field of ['fallbackStateDir', 'stateDir']) {
  test(`MCP separates signers, capabilities and execution records with a shared ${field}`, async t => {
    const { a, b, base } = fixture(t);
    const open = workspaceRoot => createMcpRuntimeContext({ workspaceRoot, [field]: base });
    const first = await open(a);
    const scoped = join(base, 'workspaces', createHash('sha256').update(a).digest('hex'));
    assert.equal(first.runtime.stateDir, scoped);
    const promotion = (await callMcpTool('islx_crystallize_js', double, first)).structuredContent;
    assert.equal(promotion.promoted, true, promotion.reason);
    const invoke = async ctx => (await callMcpTool('islx_execute', {
      capabilityId: double.capId, inputs: { cents: 7 },
    }, ctx)).structuredContent;
    const result = await invoke(first);
    assert.equal(result.verifiedReuse, true, result.reason);
    const other = await open(b);
    assert.notEqual(other.runtime.signingKeyPair.keyId, first.runtime.signingKeyPair.keyId);
    assert.notEqual(other.crystallizedDir, first.crystallizedDir);
    assert.equal((await invoke(other)).ok, false);
    assert.equal((await callMcpTool('islx_verify_receipt', { receipt: result.receipt }, other)).structuredContent.valid, false);
    if (field === 'stateDir') {
      copyFileSync(join(first.crystallizedDir, 'crystallized.json'), join(other.crystallizedDir, 'crystallized.json'));
      const copied = await open(b);
      assert.equal(copied.runtime.resolver.byCapabilityId.has(double.capId), false);
      assert.equal((await invoke(copied)).code, 'INVALID_WORKSPACE_PROOF');
      assert.equal(markCapabilityQuarantined(first, double.capId).ok, true);
      assert.equal((await invoke(first)).code, 'CAPABILITY_QUARANTINED');
      assert.equal(clearCapabilityQuarantine(first, double.capId).ok, true);
    }
    // The desktop already passed a scoped path. A symlink to the same checkout
    // should use it unchanged, including after an MCP process restart.
    const alias = join(b, 'alias');
    symlinkSync(a, alias, 'dir');
    const reopened = await createMcpRuntimeContext({ workspaceRoot: alias, stateDir: scoped });
    assert.equal(reopened.runtime.stateDir, scoped);
    assert.equal(reopened.runtime.signingKeyPair.keyId, first.runtime.signingKeyPair.keyId);
    assert.equal((await invoke(reopened)).verifiedReuse, true);
  });
}

test('MCP refuses foreign roots, traversals, symlinks and mismatched injected runtimes before execution', async t => {
  const { a, b, base } = fixture(t);
  const ctx = await createMcpRuntimeContext({ workspaceRoot: a, stateDir: base });
  symlinkSync(b, join(a, 'foreign'), 'dir');
  await assert.rejects(createMcpRuntimeContext({ workspaceRoot: b, runtime: ctx.runtime }), /another workspace/);
  for (const [tool, args] of [
    ['islx_vibecheck_audit', { repoRoot: b }],
    ['islx_exo_skill_run', { skillIdOrIntent: 'exo.repo_deep_assurance', inputs: { rootDir: '../b' } }],
    ['islx_exo_skill_run', { skillIdOrIntent: 'exo.drift_recovery_and_resynthesize', inputs: { workspaceRoot: b } }],
    ['islx_execute', { capabilityId: 'vibecheck.code_graph', inputs: { repoRoot: 'foreign' } }],
    ['islx_run', { capabilityId: 'growth.claims', inputs: { claimLedgerPath: 'foreign/missing.json' } }],
    ['islx_page_compile', { specPath: join(b, 'spec.json') }],
  ]) {
    const res = await callMcpTool(tool, args, ctx);
    assert.equal(res.isError, true, tool);
    assert.equal(res.structuredContent.code, 'PATH_OUTSIDE_WORKSPACE');
    assert.equal(res.structuredContent.verifiedReuse, false);
  }
  const nested = join(a, 'nested');
  mkdirSync(nested);
  ctx.runtime.capabilities.register({ capabilityId: 'local.root', assuranceTier: 'CONTRACT_VERIFIED',
    invokeFn: ({ repoRoot }) => ({ repoRoot }) });
  const inside = await callMcpTool('islx_execute', { capabilityId: 'local.root', inputs: { repoRoot: 'nested' } }, ctx);
  assert.equal(inside.structuredContent.output.repoRoot, nested);
  ctx.runtime.workspaceRoot = b;
  assert.equal((await callMcpTool('islx_status', {}, ctx)).structuredContent.code, 'WORKSPACE_CHANGED');
  assert.equal((await routeBeforeModel('double 2', { ctx })).code, 'WORKSPACE_CHANGED');
});

test('config discovery stops at a checkout and refuses a symlink to another workspace', async t => {
  const { a, b, base } = fixture(t);
  const child = join(a, 'nested');
  mkdirSync(child);
  mkdirSync(join(child, '.git'));
  mkdirSync(join(a, '.islx'));
  writeFileSync(join(a, '.islx/config.json'), '{}');
  const runtime = await createMcpRuntimeContext({ workspaceRoot: child, fallbackStateDir: base });
  assert.equal(runtime.workspaceRoot, child);
  assert.equal(runtime.islxDir, null);
  symlinkSync(join(a, '.islx'), join(b, '.islx'), 'dir');
  await assert.rejects(createMcpRuntimeContext({ workspaceRoot: b }), /outside the MCP workspace/);
});

test('MCP callers cannot self-authorize a write or bypass a disabled admission tool through Exo', async t => {
  const { a, base } = fixture(t);
  const ctx = await createMcpRuntimeContext({ workspaceRoot: a, stateDir: base });
  let called = false;
  ctx.runtime.capabilities.register({
    capabilityId: 'local.write', permissionScope: 'workspace_write', assuranceTier: 'CONTRACT_VERIFIED',
    invokeFn: () => { called = true; return { ok: true }; },
  });
  for (const name of ['islx_resolve', 'islx_run', 'islx_execute']) {
    const res = await callMcpTool(name, { capabilityId: 'local.write', scope: 'privileged' }, ctx);
    assert.equal(res.structuredContent.ok, false, name);
  }
  assert.equal(called, false);
  const tools = { ctx, toolNames: ['islx_exo_skill_run', 'islx_execute'] };
  const init = await handleMcpRequest({ jsonrpc: '2.0', id: 0, method: 'initialize' }, tools);
  assert.match(init.result.instructions, /islx_execute/);
  assert.doesNotMatch(init.result.instructions, /islx_run|islx_crystallize_js|islx_resolve/);
  const reply = await handleMcpRequest({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'islx_exo_skill_run', arguments: { skillIdOrIntent: 'exo.crystallize_verified_hotpath', inputs: double } },
  }, tools);
  assert.match(reply.error.message, /admission is disabled/);
  assert.equal(ctx.runtime.resolver.byCapabilityId.has(double.capId), false);
});

test('a missing proof or deleted registry cannot authorize the in-memory function or restore it after restart', async t => {
  const { a, base } = fixture(t);
  const open = () => createMcpRuntimeContext({ workspaceRoot: a, stateDir: base });
  const ctx = await open();
  const run = async target => (await callMcpTool('islx_execute', {
    capabilityId: double.capId, inputs: { cents: 11 },
  }, target)).structuredContent;
  const saved = (await callMcpTool('islx_crystallize_js', double, ctx)).structuredContent;
  assert.equal(saved.persisted, true, saved.reason);
  const path = join(ctx.crystallizedDir, 'crystallized.json');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  delete data.items[0].proofReceipt;
  writeFileSync(path, JSON.stringify(data));
  const stripped = await run(ctx);
  assert.equal(stripped.code, 'INVALID_WORKSPACE_PROOF');
  assert.equal(stripped.verifiedReuse, false);
  const reopened = await open();
  assert.equal(reopened.runtime.resolver.byCapabilityId.has(double.capId), false);
  assert.equal((await run(reopened)).code, 'INVALID_WORKSPACE_PROOF');
  rmSync(path);
  assert.equal((await run(ctx)).code, 'INVALID_WORKSPACE_PROOF');
});

test('replacing a valid signed implementation invalidates a different session’s loaded code', async t => {
  const { a, base } = fixture(t);
  const open = () => createMcpRuntimeContext({ workspaceRoot: a, stateDir: base });
  const first = await open();
  const save = async (ctx, args) => {
    const saved = (await callMcpTool('islx_crystallize_js', args, ctx)).structuredContent;
    assert.equal(saved.persisted, true, saved.reason);
  };
  await save(first, double);
  const second = await open();
  await save(second, {
    ...double, agentJsCode: 'function double(cents) { return cents + cents; }',
  });
  const invoke = async ctx => (await callMcpTool('islx_execute', {
    capabilityId: double.capId, inputs: { cents: 7 },
  }, ctx)).structuredContent;
  assert.equal((await invoke(first)).code, 'INVALID_WORKSPACE_PROOF');
  assert.equal((await invoke(second)).verifiedReuse, true);
});
