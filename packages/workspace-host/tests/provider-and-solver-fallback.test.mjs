import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { normalizeSigningKeyPair } from '../../sdk/src/receipt.mjs';
import { createWorkspaceHost } from '../src/index.mjs';
import { checkEditContracts } from '../src/edit-contracts.mjs';
import { PROVIDER_PROFILES } from '../src/session-manager.mjs';

test('createConversation does not inherit activeModelConfig.modelId across different providers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-conv-provider-'));
  const root = join(dir, 'project');
  mkdirSync(root);
  const host = await createWorkspaceHost({
    workspaceRoot: root,
    stateDir: join(dir, 'state'),
    signingKeyPair: normalizeSigningKeyPair(),
    loadEcosystem: false,
    defaultProviderId: 'claude-code',
    defaultModelId: 'claude-sonnet-5-6',
  });
  t.after(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });
  await host.openProject(root, { waitForReflexes: false });
  await host.configureModel({ providerId: 'claude-code', modelId: 'claude-sonnet-5-6' });

  for (const targetProviderId of ['codex', 'grok', 'cerebras', 'gemini-cli']) {
    const res = await host.handleBridgeCommand({
      type: 'workspace.createConversation',
      payload: { providerId: targetProviderId },
    });
    assert.equal(res.ok, true);
    assert.equal(res.conversation.modelConfig.providerId, targetProviderId);
    assert.notEqual(
      res.conversation.modelConfig.modelId,
      'claude-sonnet-5-6',
      `${targetProviderId} must not inherit claude-code's modelId`,
    );
    assert.equal(res.conversation.modelConfig.modelId, PROVIDER_PROFILES[targetProviderId].defaultModelId);
  }

  // Same provider DOES inherit activeModelConfig.modelId when payload.modelId is omitted.
  await host.configureModel({ providerId: 'claude-code', modelId: 'claude-sonnet-5-6' });
  const sameRes = await host.handleBridgeCommand({
    type: 'workspace.createConversation',
    payload: { providerId: 'claude-code' },
  });
  assert.equal(sameRes.ok, true);
  assert.equal(sameRes.conversation.modelConfig.modelId, 'claude-sonnet-5-6');
});

test('checkEditContracts degrades gracefully instead of hard-blocking edits when external Z3/cvc5 binaries are unavailable and strict proof is off', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'skimp-nosolver-edit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = 'export function double(x: number): number { return x * 2; }';
  const after = 'export function double(x: number): number { return x + x; }';
  writeFileSync(join(root, 'price.ts'), before);
  writeFileSync(
    join(root, 'price.islx.json'),
    JSON.stringify({
      fnName: 'double',
      params: ['x'],
      normativeContract: {
        preconditions: ['input.x >= 0', 'input.x <= 10000'],
        postconditions: ['result.value == input.x * 2'],
      },
      independentTestVectors: [
        { args: [3], expected: 6 },
        { args: [9], expected: 18 },
      ],
    }),
  );

  // Simulate missing external solvers via non-existent Z3_PATH / CVC5_PATH and empty PATH
  const prevZ3 = process.env.Z3_PATH;
  const prevCvc5 = process.env.CVC5_PATH;
  const prevStrict = process.env.ISLX_STRICT_SMT_PROOFS;
  process.env.Z3_PATH = join(root, 'no-such-z3');
  process.env.CVC5_PATH = join(root, 'no-such-cvc5');
  delete process.env.ISLX_STRICT_SMT_PROOFS;
  try {
    const res = await checkEditContracts({
      workspaceRoot: root,
      edits: [{ path: 'price.ts', before, after }],
      solversAvailable: false,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.status, 'BOUNDED_VERIFIED');
    assert.match(res.reason ?? '', /Z3|cvc5|solver/i);

    // Strict mode still refuses when solvers are absent
    const strictRes = await checkEditContracts({
      workspaceRoot: root,
      edits: [{ path: 'price.ts', before, after }],
      solversAvailable: false,
      strictProof: true,
    });
    assert.equal(strictRes.ok, false);
    assert.equal(strictRes.code, 'CONTRACT_PROOF_UNAVAILABLE');
    assert.match(strictRes.reason ?? '', /Z3|cvc5/i);
  } finally {
    if (prevZ3 === undefined) delete process.env.Z3_PATH; else process.env.Z3_PATH = prevZ3;
    if (prevCvc5 === undefined) delete process.env.CVC5_PATH; else process.env.CVC5_PATH = prevCvc5;
    if (prevStrict === undefined) delete process.env.ISLX_STRICT_SMT_PROOFS; else process.env.ISLX_STRICT_SMT_PROOFS = prevStrict;
  }
});
