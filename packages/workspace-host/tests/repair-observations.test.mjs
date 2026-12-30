import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';
import { repairObservations } from '../src/repair-observations.mjs';

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-repair-observations-'));
  const workspaceRoot = join(dir, 'project');
  mkdirSync(workspaceRoot);
  const write = (name, text) => writeFileSync(join(workspaceRoot, name), text);
  const request = { path: 'pixels.ts', title: 'Pixel offset' };
  const source = 'export function offset(row: number, col: number): number { return row * 100 + col; }';
  write(request.path, source);
  write('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, types: [] } }));
  write('pixels.islx.json', JSON.stringify({
    fnName: 'offset', params: ['row', 'col'],
    normativeContract: {
      preconditions: ['input.row >= 0', 'input.row <= 99', 'input.col >= 0', 'input.col <= 99'],
      postconditions: ['result.value == input.row * 100 + input.col'],
    },
    independentTestVectors: [{ args: [1, 3], expected: 103 }, { args: [4, 5], expected: 405 }],
  }));
  const provider = t.mock.fn(async () => { throw new Error('No provider expected'); });
  const options = {
    workspaceRoot, stateDir: join(dir, 'state'), signingKeyPair: normalizeSigningKeyPair(),
    loadEcosystem: false, reverifySavedOnOpen: true, providerExecutor: provider,
    providers: { default: provider, 'claude-code': provider },
  };
  let host;
  t.after(async () => {
    await host?.close();
    rmSync(dir, { recursive: true, force: true });
    assert.equal(provider.mock.callCount(), 0);
  });
  async function open() {
    await host?.close();
    host = await createWorkspaceHost(options);
    const result = await host.openProject(workspaceRoot, { waitForReflexes: false });
    assert.equal(result.ok, true, result.reason);
  }
  await open();
  const send = (op, payload) => host.handleBridgeCommand({ type: 'workspace.' + op, payload });
  const preview = await send('reviewFunction', request);
  assert.equal(preview.ok, true, preview.reason);
  const approved = await send('saveFunction', { ...request, reviewHash: preview.review.reviewHash });
  assert.equal(approved.ok, true, approved.reason);
  const { capabilityId } = approved;
  const entity = host.runtime.state.getEntity('capability', capabilityId);
  const [event] = host.runtime.stateRuntime.readEvents({ fromSeq: entity.updatedAtSeq, toSeq: entity.updatedAtSeq });
  const pin = event.metadata.replay.fileBinding;
  await send('createConversation', { providerId: 'claude-code' });
  const conversationId = host.activeConversationId;
  const call = async (prompt, other) => {
    const result = await send('sendMessage', { conversationId, prompt, ...other });
    assert.equal(result.receiptVerified, true, result.reason);
    assert.equal(result.turn.repairObservationHash, undefined);
    return result.receipt.receiptId;
  };
  const thread = () => host.conversations.get(conversationId);
  return {
    get host() { return host; }, thread, send, call, capabilityId,
    records: (saved = entity.state, binding = pin) => repairObservations(host, thread(), saved, binding),
    pin, saved: entity.state,
    async regressAndReopen() {
      write(request.path, source.replace('100', '99'));
      await open();
      assert.equal(host.runtime.resolver.byCapabilityId.has(capabilityId), false);
      const snapshot = JSON.parse(readFileSync(join(options.stateDir, 'conversations.json'), 'utf8'));
      assert.ok(!JSON.stringify(snapshot).includes('repairObservationHash'));
    },
  };
}

test('repair examples survive reopening a regressed project and preserve signed parameter order', async t => {
  const f = await fixture(t);
  await f.call('/local offset(2, 7)');
  const reverse = await f.call('What does offset(7, 2) return?');
  const latest = await f.call('What is Pixel offset for col=7 and row=2?');
  await f.call('Pixel offset', { capabilityId: f.capabilityId, inputs: { row: 8, col: 4 } });
  const expected = [
    { args: [2, 7], expected: 207, receiptId: latest },
    { args: [7, 2], expected: 702, receiptId: reverse },
  ];
  assert.deepEqual(f.records(), expected);
  await f.regressAndReopen();
  assert.deepEqual(f.records(), expected);
  assert.deepEqual(f.records({ ...f.saved, wasmSha256: '0'.repeat(64) }), []);
  assert.deepEqual(f.records(f.saved, { ...f.pin, params: ['col', 'row'] }), []);
  const conv = f.thread();
  conv.archivedAt = new Date().toISOString();
  assert.deepEqual(f.records(), []);
  conv.archivedAt = null;
  await f.send('createConversation', { providerId: 'claude-code' });
  assert.deepEqual(f.records(), []);
});

test('edited or missing snapshot data, changed signer and replaced ledger turns cannot justify a repair', async t => {
  const f = await fixture(t);
  await f.call('offset(2, 7)');
  await f.call('offset(2, 7)');
  await f.regressAndReopen();
  const conv = f.thread();
  const original = structuredClone(conv.turns);
  for (const mutate of [
    turns => { turns[0].prompt = 'offset(7, 2)'; },
    turns => { turns[0].output.result++; },
    turns => { turns[0].receipt.signatureBase64 = 'invalid'; },
    turns => { turns[0].receipt = turns[1].receipt; },
    turns => { turns[0].receipt.signer.publicKeyPem = normalizeSigningKeyPair().publicKeyPem; },
    turns => { turns[0].requestId = turns[1].requestId; },
    turns => { turns[0].receiptVerified = false; },
    turns => turns.reverse(),
    turns => turns.pop(),
    turns => turns.push(turns[0]),
  ]) {
    conv.turns = structuredClone(original);
    mutate(conv.turns);
    assert.deepEqual(f.records(), [], String(mutate));
  }
  conv.turns = original;
  const session = f.host.sessionManager.sessions.get(conv.conversationId);
  const id = conv.sessionId;
  conv.sessionId = session.sessionId = 'substituted';
  assert.deepEqual(f.records(), []);
  conv.sessionId = session.sessionId = id;
  assert.equal(f.records().length, 1);
  const turnId = original[0].turnId;
  const { state } = f.host.runtime.state.getEntity('turn', turnId);
  assert.match(state.repairObservationHash, /^[a-f0-9]{64}$/);
  f.host._upsertWorkspaceEntity('turn', turnId, { ...state, latencyMs: state.latencyMs + 1 });
  assert.deepEqual(f.records(), []);
});

test('repair observations retain only the newest 16 distinct inputs and honor retirement', async t => {
  const f = await fixture(t);
  for (let i = 0; i < 18; i++) await f.call('/local offset(' + i + ', 1)');
  assert.deepEqual(f.records().map(r => r.args), Array.from({ length: 16 }, (_, i) => [17 - i, 1]));
  const conv = f.thread();
  f.host._upsertWorkspaceEntity('retired_observations', f.host._sha256([conv.conversationId, conv.sessionId]), { retired: true });
  assert.deepEqual(f.records(), []);
});
