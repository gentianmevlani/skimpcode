// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { isSourceCheckedAnswer, WorkspaceHostClient } from '../src/workspace-product/workspaceClient';

async function workspace() {
  vi.stubEnv('ISLX_ZERO_LIVE_SPEND', '1');
  vi.stubEnv('ISLX_TELEMETRY', '0');
  const base = mkdtempSync(join(tmpdir(), 'skimp-client-host-'));
  const root = join(base, 'project');
  const provider = vi.fn(async () => {
    throw new Error('Unexpected model invocation');
  });
  let client: WorkspaceHostClient | undefined;
  let listedItems: unknown;
  let host:
    | Awaited<ReturnType<typeof import('../packages/workspace-host/src/index.mjs').createWorkspaceHost>>
    | undefined;
  onTestFinished(async () => {
    client?.dispose();
    await host?.close();
    rmSync(base, { recursive: true, force: true });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const { createWorkspaceHost } = await import('../packages/workspace-host/src/index.mjs');
  const { normalizeSigningKeyPair } = await import('../packages/sdk/src/receipt.mjs');
  mkdirSync(root);
  writeFileSync(join(root, 'price.ts'), 'export function double(x: number): number { return x * 2; }');
  writeFileSync(
    join(root, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, types: [] } }),
  );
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

  const options = {
    workspaceRoot: root,
    stateDir: join(base, 'state'),
    signingKeyPair: normalizeSigningKeyPair(),
    loadEcosystem: false,
    providers: { 'claude-code': provider, default: provider },
    providerExecutor: provider,
    reverifySavedOnOpen: true,
  };
  const reopen = async () => {
    client?.dispose();
    await host?.close();
    host = await createWorkspaceHost(options);
    expect((await host.openProject(root, { waitForReflexes: false })).ok).toBe(true);
    vi.stubGlobal('window', {
      islxWorkspace: {
        schema: 'islx.workspace-bridge/v1',
        invoke: async (envelope: Record<string, unknown>) => {
          const result = await host!.handleBridgeCommand(envelope, { trustedInternalCaller: false });
          if (envelope.type === 'workspace.listSavedFunctions') listedItems = result.items;
          return result;
        },
        onEvent: () => () => {},
      },
    });
    client = new WorkspaceHostClient();
    await client.ensureInitialized();
    return client;
  };

  return { root, reopen, provider, get listedItems() { return listedItems; } };
}

it('runs a reviewed function through the real workspace bridge before and after reopening the project', async () => {
  const { reopen, provider } = await workspace();
  const first = await reopen();
  const review = await first.reviewFunction('price.ts', 'Double cents');
  expect(await first.listSavedFunctions()).toEqual([]);
  await first.saveFunction(review);
  const id = review.capabilityId;
  expect(await first.listSavedFunctions()).toMatchObject([{ capabilityId: id, active: true, params: ['x'] }]);
  const run = await first.invokeCapabilityDirect(id, { x: 8 });
  expect(run.ok).toBe(true);
  expect(
    first
      .getSnapshot()
      .conversations.flatMap((c) => c.turns)
      .at(-1)?.localOnly,
  ).toBe(true);
  expect(Object.values(run.output as Record<string, unknown>)).toContain(16);

  const next = await reopen();
  expect(await next.listSavedFunctions()).toMatchObject([{ capabilityId: id, active: true }]);
  const reused = await next.invokeCapabilityDirect(id, { x: 17 });
  expect(reused.ok).toBe(true);
  const slash = await next.sendMessage({ prompt: `/${id} x=21` });
  expect(slash).toMatchObject({ localOnly: true, receiptVerified: true });
  expect(Object.values(slash!.output as Record<string, unknown>)).toContain(42);
  expect(next.getSnapshot().capabilities.find(c => c.capabilityId === id)?.symbol).toBe('double');
  const byName = await next.sendMessage({ prompt: 'What is double(614)?' });
  expect(byName).toMatchObject({ localOnly: true, receiptVerified: true, output: { result: 1228 } });
  expect(byName?.assistantText).toBe('`double` returned **1228**.');
  expect(isSourceCheckedAnswer(byName!)).toBe(true);
  expect(byName?.receiptId).not.toBe(slash?.receiptId);
  expect(Object.values(reused.output as Record<string, unknown>)).toContain(34);
  expect(reused.receiptId).not.toEqual(run.receiptId);
  await next.forgetFunction(id);
  expect(await next.listSavedFunctions()).toEqual([]);
  expect((await next.invokeCapabilityDirect(id, { x: 4 })).ok).toBe(false);
  expect(provider).not.toHaveBeenCalled();
});

it('counts signed local calls across panel and chat without exposing inputs or borrowing another chat’s history', async () => {
  const f = await workspace();
  const first = await f.reopen();
  const chat = first.getSnapshot().activeConversationId;
  const saved = await first.reviewFunction('price.ts', 'Double cents');
  await first.saveFunction(saved);
  const [unused] = await first.listSavedFunctions();
  expect(unused).not.toHaveProperty('recentUse');
  const call = await first.invokeCapabilityDirect(saved.capabilityId, { x: 4173 });
  expect(call).toMatchObject({ ok: true, output: { result: 8346 } });
  const repeated = await first.sendMessage({ prompt: 'What does double(4173) return?' });
  expect(repeated).toMatchObject({ localOnly: true, receiptVerified: true, output: { result: 8346 } });
  expect(repeated?.receiptId).not.toBe(call.receiptId);
  const expected = [{ ...unused, recentUse: { verifiedCalls: 2, distinctInputs: 1, rank: 0 } }];
  expect(await first.listSavedFunctions()).toStrictEqual(expected);
  // Assert the actual bridge projection too, before the client strips any unexpected fields.
  expect(f.listedItems).toStrictEqual(expected);

  const next = await f.reopen();
  expect(next.getSnapshot().activeConversationId).toBe(chat);
  expect(await next.listSavedFunctions()).toStrictEqual(expected);
  const fresh = await next.invokeCapabilityDirect(saved.capabilityId, { x: 6721 });
  expect(fresh).toMatchObject({ ok: true, output: { result: 13442 } });
  expect(fresh.receiptId).not.toBe(call.receiptId);
  const history = [{ ...unused, recentUse: { verifiedCalls: 3, distinctInputs: 2, rank: 0 } }];
  expect(await next.listSavedFunctions()).toStrictEqual(history);
  expect(f.listedItems).toStrictEqual(history);

  expect(await next.createConversation('Separate calculations')).not.toBe(chat);
  expect(await next.listSavedFunctions()).toStrictEqual([unused]);
  expect((await next.invokeCapabilityDirect(saved.capabilityId, { x: 4173 })).ok).toBe(true);
  expect(await next.listSavedFunctions()).toStrictEqual([
    { ...unused, recentUse: { verifiedCalls: 1, distinctInputs: 1, rank: 0 } },
  ]);
  await next.switchConversation(chat);
  expect(await next.listSavedFunctions()).toStrictEqual(history);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(unused.expiresAtMs);
  try {
    expect(await next.listSavedFunctions()).toStrictEqual([{ ...unused, active: false }]);
  } finally {
    clock.mockRestore();
  }
  writeFileSync(join(f.root, 'price.ts'), 'export function double(x: number): number { return x * 3; }');
  const stale = await f.reopen();
  await stale.switchConversation(chat);
  const [entry] = await stale.listSavedFunctions();
  expect(entry).toMatchObject({ capabilityId: saved.capabilityId, active: false });
  expect(entry).not.toHaveProperty('recentUse');
  expect(f.provider).not.toHaveBeenCalled();
}, 30_000);

it('reviews a regressed expression across restarts, repairs only the working file and verifies fresh local calls', async () => {
  const { root, reopen, provider } = await workspace();
  // Use only the disposable project's index, independent of any outer Git invocation.
  const git = (...args: string[]) => execFileSync('git', args, {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
  });
  git('init', '--quiet');
  git('add', '--', 'price.ts');
  const index = git('ls-files', '--stage');
  const file = join(root, 'price.ts');
  const approved = readFileSync(file, 'utf8');
  const broken = approved.replace('x * 2', 'x * 3');
  const first = await reopen();
  const saved = await first.reviewFunction('price.ts', 'Double cents');
  await first.saveFunction(saved);
  writeFileSync(file, broken);

  const client = await reopen();
  const id = saved.capabilityId;
  expect(await client.listSavedFunctions()).toMatchObject([{ capabilityId: id, active: false }]);
  const preview = await client.reviewFunctionRepair(id);
  expect(preview).toMatchObject({
    capabilityId: id, path: 'price.ts', title: 'Double cents', source: 'index',
    conversationId: client.getSnapshot().activeConversationId, contractPath: 'price.islx.json',
    beforeExpression: 'x * 3', afterExpression: 'x * 2', failed: 2, tests: 2,
  });
  expect(readFileSync(file, 'utf8')).toBe(broken);
  writeFileSync(file, broken.replace('x * 3', 'x * 4'));
  await expect(client.applyFunctionRepair(preview)).rejects.toThrow();
  expect(readFileSync(file, 'utf8')).toBe(broken.replace('x * 3', 'x * 4'));
  const current = await client.reviewFunctionRepair(id);
  expect(current.reviewHash).not.toEqual(preview.reviewHash);
  const result = await client.applyFunctionRepair(current);
  expect(result).toMatchObject({ restored: true, checkpointId: expect.any(String) });
  expect(client.getSnapshot().recoveryCheckpoints.find(c => c.checkpointId === result.checkpointId)).toMatchObject({
    conversationId: current.conversationId, status: 'COMMITTED', appliedToCheckout: true,
    affectedFiles: [{ relPath: 'price.ts' }],
  });
  expect(readFileSync(file, 'utf8')).toBe(approved);
  expect(git('ls-files', '--stage')).toBe(index);
  expect(await client.listSavedFunctions()).toMatchObject([{ capabilityId: id, active: true }]);
  const checked = await client.sendMessage({ prompt: '/local double(13)' });
  expect(checked).toMatchObject({ localOnly: true, receiptVerified: true, output: { result: 26 } });
  const next = await reopen();
  const fresh = await next.sendMessage({ prompt: 'What is Double cents for 77?' });
  expect(fresh).toMatchObject({ localOnly: true, receiptVerified: true, output: { result: 154 } });
  expect(fresh?.receiptId).not.toEqual(checked?.receiptId);
  expect(provider).not.toHaveBeenCalled();
}, 30_000);

it('reviews a checked edit, recognizes repeated pairs and reuses the approved combination on new inputs', async () => {
  const { root, reopen, provider } = await workspace();
  writeFileSync(join(root, 'fee.ts'), 'export function addFee(x: number): number { return x + 5; }');
  writeFileSync(
    join(root, 'fee.islx.json'),
    JSON.stringify({
      fnName: 'addFee',
      params: ['x'],
      normativeContract: {
        preconditions: ['input.x >= 0', 'input.x <= 10000'],
        postconditions: ['result.value == input.x + 5'],
      },
      independentTestVectors: [
        { args: [3], expected: 8 },
        { args: [12], expected: 17 },
      ],
    }),
  );

  const client = await reopen();
  const fee = await client.reviewFunction('fee.ts', 'Add fee');
  await client.saveFunction(fee);
  expect(await client.listFunctionSuggestions()).toEqual({ edits: [], combinations: [] });
  const change = await client.sendMessage({
    prompt: 'Save the new price calculation',
    manualEdit: true,
    proposedEdits: [{ path: 'price.ts', content: 'export function double(x: number): number { return x + x; }' }],
  });
  expect(change?.receiptVerified, change?.error ?? change?.assistantText).toBe(true);
  expect(change).toMatchObject({ functionSuggestion: 'edit', functionSuggestionRef: 'price.ts' });
  const { edits } = await client.listFunctionSuggestions();
  expect(edits).toEqual([{ title: 'Run double', path: 'price.ts', contractPath: 'price.islx.json' }]);
  const price = await client.reviewFunction(edits[0].path, edits[0].title);
  expect(await client.listSavedFunctions()).toHaveLength(1);
  await client.saveFunction(price);
  expect((await client.listFunctionSuggestions()).edits).toEqual([]);
  for (const x of [10, 20, 30]) {
    expect((await client.listFunctionSuggestions()).combinations).toEqual([]);
    const first = await client.invokeCapabilityDirect(price.capabilityId, { x });
    expect(first).toMatchObject({ ok: true, output: { result: x * 2 } });
    const second = await client.invokeCapabilityDirect(fee.capabilityId, {
      x: (first.output as { result: number }).result,
    });
    expect(second).toMatchObject({ ok: true, output: { result: x * 2 + 5 } });
  }
  const { combinations } = await client.listFunctionSuggestions();
  expect(combinations).toHaveLength(1);
  const [pair] = combinations;
  expect(client.getSnapshot().conversations.flatMap((c) => c.turns).at(-1)).toMatchObject({
    functionSuggestion: 'combination', functionSuggestionRef: pair.proposalId,
  });
  expect(pair.parts).toEqual([price.capabilityId, fee.capabilityId]);
  expect(pair.examples).toEqual([
    { args: [10], expected: 25 },
    { args: [20], expected: 45 },
    { args: [30], expected: 65 },
  ]);
  expect(await client.listSavedFunctions()).toHaveLength(2);
  await client.saveCombination(pair);
  expect((await client.listFunctionSuggestions()).combinations).toEqual([]);
  const firstRun = await client.invokeCapabilityDirect(pair.capabilityId, { x: 14 });
  expect(firstRun).toMatchObject({ ok: true, output: { result: 33 } });
  const next = await reopen();
  const uses = async () => Object.fromEntries(
    (await next.listSavedFunctions()).map(item => [item.capabilityId, item.recentUse]),
  );
  expect(await uses()).toStrictEqual({
    [pair.capabilityId]: { verifiedCalls: 1, distinctInputs: 1, rank: 0 },
    [fee.capabilityId]: { verifiedCalls: 3, distinctInputs: 3, rank: 1 },
    [price.capabilityId]: { verifiedCalls: 3, distinctInputs: 3, rank: 2 },
  });
  expect((await next.listSavedFunctions()).find((item) => item.capabilityId === pair.capabilityId)).toMatchObject({
    active: true,
    parts: pair.parts,
  });
  const another = await next.invokeCapabilityDirect(pair.capabilityId, { x: 26 });
  expect(another).toMatchObject({ ok: true, output: { result: 57 } });
  expect(another.receiptId).not.toEqual(firstRun.receiptId);
  const nested = await next.sendMessage({ prompt: 'What does addFee(double(23)) return?' });
  expect(nested).toMatchObject({
    localOnly: true, receiptVerified: true, output: { result: 51 }, capital: { capabilityId: pair.capabilityId },
  });
  expect((await next.sendMessage({ prompt: 'double(addFee(23))' }))?.receiptVerified).toBe(false);
  expect((await next.invokeCapabilityDirect(price.capabilityId, { x: 10 })).ok).toBe(true);
  expect(await uses()).toStrictEqual({
    [price.capabilityId]: { verifiedCalls: 4, distinctInputs: 3, rank: 0 },
    [pair.capabilityId]: { verifiedCalls: 3, distinctInputs: 3, rank: 1 },
    [fee.capabilityId]: { verifiedCalls: 3, distinctInputs: 3, rank: 2 },
  });
  await next.forgetFunction(price.capabilityId);
  const remaining = await next.listSavedFunctions();
  expect(remaining.some(item => item.capabilityId === price.capabilityId)).toBe(false);
  const retired = remaining.find(item => item.capabilityId === pair.capabilityId);
  expect(retired?.active).toBe(false);
  expect(retired).not.toHaveProperty('recentUse');
  expect((await next.invokeCapabilityDirect(pair.capabilityId, { x: 22 })).ok).toBe(false);
  expect(await next.sendMessage({ prompt: '/local addFee(double(23))' })).toMatchObject({
    localOnly: true, receiptVerified: false,
  });
  expect(provider).not.toHaveBeenCalled();
}, 30_000);

it('keeps signed caller answers local across restart and refuses unknown or malformed selectors', async () => {
  const { root, reopen, provider } = await workspace();
  writeFileSync(join(root, 'invoice.ts'), "import { double as compute } from './price'; export const total = () => compute(19);");
  const first = await reopen();
  const answer = await first.sendMessage({ prompt: 'Who calls double from price.ts?' });
  expect(answer).toMatchObject({
    providerId: 'local-intelligent', localOnly: true, receiptVerified: true, assuranceClass: 'STATIC_ANALYSIS',
  });
  expect(answer?.assistantText).toContain('invoice.ts:1:');
  expect(answer?.assistantText).toContain('total');
  const next = await reopen();
  const previous = next.getSnapshot().conversations.flatMap(c => c.turns).find(t => t.requestId === answer?.requestId);
  expect(previous).toMatchObject({
    assistantText: answer?.assistantText, localOnly: true, providerId: 'local-intelligent',
  });
  for (const prompt of ['/callers @private.ts', '/callers missing']) {
    const declined = await next.sendMessage({ prompt });
    expect(declined).toMatchObject({ providerId: 'local-intelligent', localOnly: true, receiptVerified: false });
    if (prompt === '/callers missing') expect(declined?.error).toContain('No matching declaration');
  }
  expect(provider).not.toHaveBeenCalled();
}, 30_000);

it('previews changed results separately from passing examples before restoring an approved expression', async () => {
  const { root, reopen, provider } = await workspace();
  const git = (...args: string[]) => execFileSync('git', ['-c', 'core.hooksPath=' + devNull, ...args], {
    cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
  });
  git('init', '--quiet', '--template=');
  git('add', '--', 'price.ts');
  const file = join(root, 'price.ts');
  const approved = readFileSync(file, 'utf8');
  const changed = approved.replace('x * 2', 'x * 2 + (x - 3) * (x - 9)');
  const first = await reopen();
  const saved = await first.reviewFunction('price.ts', 'Double cents');
  await first.saveFunction(saved);
  const initial = await first.sendMessage({ prompt: '/local double(17)' });
  expect(initial).toMatchObject({ receiptVerified: true, localOnly: true, output: { result: 34 } });
  writeFileSync(file, changed);
  const next = await reopen();
  const review = await next.reviewFunctionRepair(saved.capabilityId);
  expect(review).toMatchObject({
    tests: 2, failed: 0, observed: { tests: 1, failed: 1 }, source: 'index',
    beforeExpression: 'x * 2 + (x - 3) * (x - 9)', afterExpression: 'x * 2',
  });
  expect(Object.isFrozen(review.observed)).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe(changed);
  expect(await next.applyFunctionRepair(review)).toMatchObject({ restored: true });
  expect(readFileSync(file, 'utf8')).toBe(approved);
  expect(await next.sendMessage({ prompt: 'double(29)' })).toMatchObject({
    receiptVerified: true, localOnly: true, output: { result: 58 },
  });
  expect(provider).not.toHaveBeenCalled();
}, 30_000);
