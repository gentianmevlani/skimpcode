import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { registerWorkspaceHostIpc } from '../electron/workspace-host-ipc';
import { verifyExecutionReceipt } from '../packages/sdk/src/receipt.mjs';

type Command = (sender: unknown, envelope: { type: string; payload: unknown }) => Promise<any>;
const bridge = vi.hoisted(() => new Map<string, Command>());
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, fn: Command) => bridge.set(name, fn),
    removeHandler: (name: string) => bridge.delete(name),
  },
  safeStorage: { isEncryptionAvailable: () => false },
}));

function trustedBridge() {
  const mainFrame = { url: 'file:///index.html' };
  const webContents = { mainFrame, isDestroyed: () => false, send: vi.fn() };
  const win = { isDestroyed: () => false, webContents } as unknown as import('electron').BrowserWindow;
  const senderEvent = { sender: webContents, senderFrame: mainFrame };
  const invoke = (type: string, payload: unknown = {}) =>
    bridge.get('islx-workspace:invoke')!(senderEvent, { type, payload });
  return { getWindows: () => [win], webContents, invoke };
}

it('runs an admitted function through the desktop bridge without dispatching a provider or a title request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-local-bridge-'));
  let root = join(dir, 'one');
  const other = join(dir, 'two');
  mkdirSync(root);
  mkdirSync(other);
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '0');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-logins'));
  vi.stubEnv('ANTHROPIC_API_KEY', 'unused-test-key');
  const requests = vi.fn(async () => { throw new Error('No network in local execution'); });
  vi.stubGlobal('fetch', requests);
  const { getWindows, webContents, invoke } = trustedBridge();
  const start = () => registerWorkspaceHostIpc({
    getActiveRepoRoot: () => root, setActiveRepoRoot: next => { root = next; },
    engineRepoRoot: process.cwd(), getWindows, stateDir: join(dir, 'state'),
  });
  const candidate = {
    title: 'Double cents', capabilityId: 'workspace.double',
    candidateJs: 'function double(cents) { return cents * 2; }',
    normativeContract: {
      preconditions: ['input.cents >= 0', 'input.cents <= 10000'],
      postconditions: ['result.value == input.cents * 2'],
    },
    independentTestVectors: [{ args: [7], expected: 14 }, { args: [11], expected: 22 }],
  };
  let ipc = start();
  const stop = async () => {
    await ipc.close();
  };
  try {
    const rawInvoke = bridge.get('islx-workspace:invoke')!;
    await expect(rawInvoke({}, { type: 'workspace.getSnapshot', payload: {} })).rejects.toMatchObject({ code: 'IPC_UNTRUSTED_WINDOW' });
    await expect(rawInvoke({ sender: webContents, senderFrame: { url: 'file:///sub.html' } }, { type: 'workspace.getSnapshot', payload: {} })).rejects.toMatchObject({ code: 'IPC_UNTRUSTED_FRAME' });
    const admission = await invoke('workspace.admitCapability', candidate);
    expect(admission.admitted, admission.reason).toBe(true);
    await invoke('workspace.createConversation', { title: 'New thread', providerId: 'local-intelligent' });
    const before = (await invoke('workspace.getSnapshot')).snapshot;
    const run = (n: number) => invoke('workspace.sendMessage', {
      conversationId: before.activeConversationId, prompt: candidate.title,
      capabilityId: candidate.capabilityId, expectedCapabilityId: candidate.capabilityId, inputs: { cents: n },
    });
    for (const n of [14, 22]) {
      const execution = await run(n);
      expect(execution, execution.reason).toMatchObject({
        ok: true, receiptVerified: true, metrics: { modelInvoked: false, tokensUsed: 0 },
      });
      expect(Object.values(execution.output)).toContain(n * 2);
    }
    const after = (await invoke('workspace.getSnapshot')).snapshot;
    expect(after.economics.zeroTokenHits - before.economics.zeroTokenHits).toBe(2);
    expect(after.economics.totalInferenceUsd).toBe(0);
    expect(after.economics.unpricedRuns).toBe(0);
    expect(after.timeline.ledgerValid).toBe(true);
    expect(requests).not.toHaveBeenCalled();
    const unmatched = await invoke('workspace.sendMessage', {
      conversationId: before.activeConversationId, prompt: 'Document theme configuration',
    });
    expect(unmatched).toMatchObject({
      ok: false, code: 'UNEXPLAINED_REQUEST_TERMS', status: 'CLARIFICATION_REQUIRED',
      lifecycle: { state: 'CLARIFICATION_REQUIRED' },
    });
    expect(unmatched.receipt).toBeUndefined();
    const original = root;
    await invoke('workspace.openProject', { repoPath: other });
    expect((await run(1)).ok).toBe(false);
    await invoke('workspace.openProject', { repoPath: original });
    await stop();
    ipc = start();
    const restored = (await invoke('workspace.getSnapshot')).snapshot;
    expect(restored.timeline.ledgerValid).toBe(true);
    expect(restored.timeline.seq).toBeGreaterThanOrEqual(after.timeline.seq);
    expect(restored.releaseGate.dualSmtVerifiedContracts).toBe(0);
    expect((await run(1)).ok).toBe(false);
    expect(requests).not.toHaveBeenCalled();
  } finally {
    try { await stop(); } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      rmSync(dir, { force: true, recursive: true });
    }
  }
}, 30_000);

function desktopFunctionFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-desktop-restore-'));
  const root = join(dir, 'project');
  const source = 'export function double(x: number): number { return x * 2; }';
  const request = { path: 'price.ts', title: 'Double cents' };
  const dispatch = vi.fn(async () => { throw new Error('Unexpected local-to-model dispatch'); });
  const network = vi.fn(async () => { throw new Error('Unexpected network request'); });
  const titleWriter = vi.fn(async (_prompt: string) => 'Public title');
  const { getWindows, invoke } = trustedBridge();
  let ipc: ReturnType<typeof registerWorkspaceHostIpc> | undefined;
  type Host = {
    close(): Promise<void>;
    providers: Record<string, typeof dispatch>;
    sessionManager: { providerExecutor: typeof dispatch; titleWriter: typeof titleWriter };
    submitConversationTurn(input: Record<string, unknown>): Promise<{ ok: boolean; code?: string }>;
  };
  const stop = async () => {
    if (!ipc) return;
    const current = ipc;
    ipc = undefined;
    await current.close();
  };
  const restart = async ({ resume = false } = {}) => {
    await stop();
    ipc = registerWorkspaceHostIpc({
      getActiveRepoRoot: () => root, setActiveRepoRoot: () => {},
      engineRepoRoot: process.cwd(), getWindows, stateDir: join(dir, 'state'),
    });
    const host = await ipc.getController() as unknown as Host;
    for (const name of Object.keys(host.providers)) host.providers[name] = dispatch;
    host.sessionManager.providerExecutor = dispatch;
    host.sessionManager.titleWriter = titleWriter;
    if (resume) return (await invoke('workspace.getSnapshot')).snapshot;
    const created = await invoke('workspace.createConversation', { title: 'New thread', providerId: 'claude-code' });
    expect(created.ok, created.reason).toBe(true);
    expect(created.conversation.modelConfig.providerId).toBe('claude-code');
    const { snapshot } = await invoke('workspace.getSnapshot');
    expect(snapshot.activeConversationId).toBe(created.conversation.conversationId);
    return snapshot;
  };
  const run = async (conversationId: string, prompt: string, expected: number) => {
    const result = await invoke('workspace.sendMessage', { conversationId, prompt });
    expect(result, result.reason).toMatchObject({
      ok: true, receiptVerified: true, turn: { localOnly: true }, metrics: { modelInvoked: false, tokensUsed: 0 },
    });
    expect(Object.values(result.output)).toContain(expected);
    return result.receipt;
  };
  onTestFinished(async () => {
    try { await stop(); } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      rmSync(dir, { force: true, recursive: true });
    }
  });
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '0');
  vi.stubEnv('ISLX_ZERO_LIVE_SPEND', '1');
  vi.stubEnv('ISLX_TELEMETRY', '0');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-logins'));
  vi.stubGlobal('fetch', network);
  mkdirSync(root);
  writeFileSync(join(root, request.path), source);
  writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { strict: true, skipLibCheck: true, types: [] },
  }));
  writeFileSync(join(root, 'price.islx.json'), JSON.stringify({
    fnName: 'double', params: ['x'],
    normativeContract: {
      preconditions: ['input.x >= 0', 'input.x <= 10000'], postconditions: ['result.value == input.x * 2'],
    },
    independentTestVectors: [{ args: [3], expected: 6 }, { args: [9], expected: 18 }],
  }));
  const controller = async () => await ipc!.getController() as unknown as Host;
  return { root, request, source, invoke, restart, run, dispatch, network, titleWriter, controller };
}

it('keeps saved title questions, refusals and answers local through desktop preview, restart and handoff', async () => {
  const { request, invoke, restart, run, dispatch, network, titleWriter, controller } = desktopFunctionFixture();
  const { activeConversationId: conversationId } = await restart();
  const { review } = await invoke('workspace.reviewFunction', request);
  const saved = await invoke('workspace.saveFunction', { ...request, reviewHash: review.reviewHash });
  expect(saved.ok, saved.reason).toBe(true);
  const { capabilityId } = saved;
  const ask = 'What is Double cents for 7543?';
  const preview = async (prompt: string) => (await invoke('workspace.resolvePreview', { prompt })).preview;
  const refuse = async (prompt: string) => {
    expect(await invoke('workspace.enhancePrompt', { prompt })).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
    const result = await invoke('workspace.sendMessage', { conversationId, prompt });
    expect(result, prompt).toMatchObject({ ok: false, turn: { localOnly: true } });
    expect(result.receiptVerified).toBeFalsy();
    expect(result.output == null).toBe(true);
  };
  expect(await preview(ask)).toMatchObject({ decision: 'RESOLVE_CAPABILITY', capability: { capabilityId } });
  expect(await preview('Evaluate Double cents for 10001')).toMatchObject({
    decision: 'ABSTAIN', code: 'OUT_OF_VERIFIED_DOMAIN', capability: null,
  });
  expect((await invoke('workspace.getSnapshot')).snapshot.economics.zeroTokenHits).toBe(0);
  const first = await run(conversationId, ask, 15086);
  expect(first.core.capabilityId).toBe(capabilityId);
  expect(verifyExecutionReceipt(first).valid).toBe(true);
  for (const mode of ['steer', 'queue', 'interrupt']) {
    expect(await invoke('workspace.steerSession', { conversationId, prompt: ask, mode }))
      .toMatchObject({ ok: false, code: 'LOCAL_FUNCTION_REQUIRES_TURN' });
  }
  for (const prompt of ['Calculate Double cents for 7111 + 2', 'Evaluate Double cents for 10001', '/local Unknown title for 7821']) {
    await refuse(prompt);
  }
  const reopened = await restart({ resume: true });
  expect(reopened.activeConversationId).toBe(conversationId);
  const second = await run(conversationId, 'Calculate DOUBLE CENTS for 8167', 16334);
  expect(second.core.capabilityId).toBe(capabilityId);
  expect(verifyExecutionReceipt(second, { expectedPublicKeyPem: first.signer.publicKeyPem }).valid).toBe(true);
  const { items } = await invoke('workspace.listSavedFunctions');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(items[0].expiresAtMs + 1);
  try {
    expect(await preview(ask)).toMatchObject({ decision: 'ABSTAIN', capability: null });
    await refuse('Evaluate Double cents for 9241');
  } finally {
    clock.mockRestore();
  }
  expect(await invoke('workspace.forgetFunction', { capabilityId })).toMatchObject({ ok: true });
  await restart({ resume: true });
  await refuse('What is Double cents for 8321?');
  await refuse('What is Double cents for8321?');
  await refuse('Calculate Double  cents for 8321');
  await refuse('Calculate Double\ncents for 8321');
  expect(titleWriter).not.toHaveBeenCalled();
  const next = vi.fn(async (_context: unknown) => ({ text: 'Public response', modelInvoked: false, tokensUsed: 0 }));
  const publicTurn = await (await controller()).submitConversationTurn({
    conversationId, prompt: 'Explain this project layout', customRunner: next,
  });
  expect(publicTurn.ok, publicTurn.code).toBe(true);
  expect(next).toHaveBeenCalledTimes(1);
  const { prompt, freshPrompt, session } = next.mock.calls[0]![0] as {
    prompt: string; freshPrompt: string;
    session: { title: string; messages: { text: string }[]; pendingQueue: { prompt: string }[] };
  };
  const context = JSON.stringify([
    prompt, freshPrompt, session.title, session.messages.map(m => m.text), session.pendingQueue.map(m => m.prompt),
  ]);
  expect(context).toContain('Explain this project layout');
  expect(context).not.toMatch(/double cents|7543|15086|7111|10001|7821|8167|16334|9241|8321/i);
  expect(dispatch).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
}, 30_000);

it('restores reviewed functions with the original desktop signer and verifies new agent-mode receipts offline', async () => {
  const { root, request, source, invoke, restart, run, dispatch, network } = desktopFunctionFixture();
  const initial = await restart();
  const reviewed = await invoke('workspace.reviewFunction', request);
  expect(reviewed.ok, reviewed.reason).toBe(true);
  const { capabilityId, reviewHash } = reviewed.review;
  expect(await invoke('workspace.saveFunction', { ...request, reviewHash })).toMatchObject({ ok: true, capabilityId });
  expect(reviewed.review.symbol).toBe('double');
  for (const prompt of [request.title + ' x=13', '/' + capabilityId + ' x=117', '/workspace.unknown x=999',
    'What is double(931)?', 'double(1 + 2)', '/local noSuchFunction(439)']) {
    expect(await invoke('workspace.enhancePrompt', { prompt })).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
  }
  const first = await run(initial.activeConversationId, request.title + ' x=13', 26);
  expect(verifyExecutionReceipt(first).valid).toBe(true);
  const restored = await restart();
  expect(restored.timeline.ledgerValid).toBe(true);
  expect(await invoke('workspace.listSavedFunctions')).toMatchObject({ items: [{ capabilityId, active: true }] });
  const second = await run(restored.activeConversationId, '/' + capabilityId + ' x=117', 234);
  expect(second.receiptId).not.toBe(first.receiptId);
  expect(verifyExecutionReceipt(second, { expectedPublicKeyPem: first.signer.publicKeyPem }).valid).toBe(true);
  const symbolCall = await run(restored.activeConversationId, 'What does double(583) return?', 1166);
  expect(symbolCall.core.capabilityId).toBe(capabilityId);
  expect(verifyExecutionReceipt(symbolCall, { expectedPublicKeyPem: first.signer.publicKeyPem }).valid).toBe(true);
  expect(restored.capabilityItems.find((item: { capabilityId: string }) => item.capabilityId === capabilityId).symbol).toBe('double');

  writeFileSync(join(root, request.path), source.replace('* 2', '* 3'));
  const stale = await restart();
  expect(await invoke('workspace.listSavedFunctions')).toMatchObject({ items: [{ capabilityId, active: false }] });
  const local = 'What is double(2013)?';
  expect(await invoke('workspace.enhancePrompt', { prompt: local })).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
  // The stale name lies beyond the maximum length of the model-facing prompt.
  const long = 'unknown(123' + ' '.repeat(8100) + 'double(7))';
  expect(await invoke('workspace.enhancePrompt', { prompt: long })).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
  const staleCall = await invoke('workspace.sendMessage', { conversationId: stale.activeConversationId, prompt: local });
  expect(staleCall).toMatchObject({ ok: false, turn: { localOnly: true } });
  const staleTitle = await invoke('workspace.sendMessage', {
    conversationId: stale.activeConversationId, prompt: 'What is Double cents for 2013?',
  });
  expect(staleTitle).toMatchObject({ ok: false, turn: { localOnly: true } });
  expect(staleTitle.receiptVerified).toBeFalsy();
  const denied = await invoke('workspace.sendMessage', {
    conversationId: stale.activeConversationId, prompt: '/' + capabilityId + ' x=71',
  });
  expect(denied.ok).toBe(false);
  expect(denied.receiptVerified).toBeFalsy();
  expect(dispatch).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
}, 30_000);

it('restores a local combination in the active desktop thread with a fresh review and turn link', async () => {
  const { root, request, invoke, restart, run, dispatch, network } = desktopFunctionFixture();
  const fee = { path: 'fee.ts', title: 'Add fixed fee' };
  writeFileSync(join(root, fee.path), 'export function addFee(x: number): number { return x + 5; }');
  writeFileSync(join(root, 'fee.islx.json'), JSON.stringify({
    fnName: 'addFee', params: ['x'],
    normativeContract: {
      preconditions: ['input.x >= 0', 'input.x <= 10000'], postconditions: ['result.value == input.x + 5'],
    },
    independentTestVectors: [{ args: [3], expected: 8 }, { args: [9], expected: 14 }],
  }));
  const { activeConversationId: id } = await restart();
  for (const item of [request, fee]) {
    const { review } = await invoke('workspace.reviewFunction', item);
    const saved = await invoke('workspace.saveFunction', { ...item, reviewHash: review.reviewHash });
    expect(saved.ok, saved.reason).toBe(true);
  }
  const review = async () => {
    const { combinations } = await invoke('workspace.listFunctionSuggestions');
    expect(combinations).toHaveLength(1);
    return combinations[0];
  };
  for (const x of [7, 20, 100]) {
    await run(id, `double(${x})`, x * 2);
    await run(id, `addFee(${x * 2})`, x * 2 + 5);
  }
  const prior = await review();
  const question = 'Calculate Double cents then Add fixed fee for 17';
  expect((await invoke('workspace.resolvePreview', { prompt: question })).preview)
    .toMatchObject({ decision: 'ABSTAIN', capability: null });
  expect(await invoke('workspace.enhancePrompt', { prompt: question })).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
  const snapshot = await restart({ resume: true });
  expect(snapshot.activeConversationId).toBe(id);
  const fresh = await review();
  expect(fresh.examples).toEqual(prior.examples);
  expect(fresh.proposalId).not.toBe(prior.proposalId);
  expect(fresh.reviewHash).not.toBe(prior.reviewHash);
  const thread = snapshot.conversations.find((c: { conversationId: string }) => c.conversationId === id);
  expect(thread.turns.at(-1)).toMatchObject({
    functionSuggestion: 'combination', functionSuggestionRef: fresh.proposalId,
  });
  expect(JSON.stringify(thread)).not.toMatch(/localPairInputs|observedPairHash|observedPatternHash/);
  const save = ({ proposalId, reviewHash }: { proposalId: string; reviewHash: string }) =>
    invoke('workspace.saveCombination', { proposalId, reviewHash });
  expect(await save(prior)).toMatchObject({ ok: false, code: 'REVIEW_CHANGED' });
  expect(await save(fresh)).toMatchObject({ ok: true, capabilityId: fresh.capabilityId });
  const receipt = await run(id, 'addFee(double(41))', 87);
  expect(receipt.core.capabilityId).toBe(fresh.capabilityId);
  expect(verifyExecutionReceipt(receipt).valid).toBe(true);
  const preview = await invoke('workspace.resolvePreview', { prompt: question });
  expect(preview.preview).toMatchObject({ decision: 'RESOLVE_CAPABILITY', capability: { capabilityId: fresh.capabilityId } });
  const byTitle = await run(id, question, 39);
  expect(byTitle.core.capabilityId).toBe(fresh.capabilityId);
  await restart({ resume: true });
  const renewed = await run(id, 'What is Double cents then Add fixed fee for 33?', 71);
  expect(renewed.core.capabilityId).toBe(fresh.capabilityId);
  expect(verifyExecutionReceipt(renewed, { expectedPublicKeyPem: receipt.signer.publicKeyPem }).valid).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
}, 30_000);

it('keeps native reports, refusals and malformed check arguments out of agent context across restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'skimp-private-check-'));
  const root = join(dir, 'project');
  mkdirSync(root);
  writeFileSync(join(root, '.env.example'), 'SAMPLE_FIXTURE_FIELD=\n');
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '0');
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'no-logins'));
  const network = vi.fn(async () => { throw new Error('Unexpected network request'); });
  const dispatch = vi.fn(async () => { throw new Error('Unexpected provider call'); });
  vi.stubGlobal('fetch', network);
  type Host = {
    providers: Record<string, typeof dispatch>;
    sessionManager: { providerExecutor: typeof dispatch };
    submitConversationTurn(input: Record<string, unknown>): Promise<{ ok: boolean; code?: string }>;
    close(): Promise<void>;
  };
  const { getWindows, invoke } = trustedBridge();
  const start = () => registerWorkspaceHostIpc({
    getActiveRepoRoot: () => root, setActiveRepoRoot: () => {},
    engineRepoRoot: process.cwd(), getWindows, stateDir: join(dir, 'state'),
  });
  let ipc = start();
  const open = async () => {
    const host = await ipc.getController() as unknown as Host;
    for (const name of Object.keys(host.providers)) host.providers[name] = dispatch;
    host.sessionManager.providerExecutor = dispatch;
    return host;
  };
  let host = await open();
  try {
    const created = await invoke('workspace.createConversation', { providerId: 'claude-code', modelId: 'auto' });
    const { conversationId } = created.conversation;
    const prompt = 'is my .env missing anything?';
    const send = (text: string, extra = {}) => invoke('workspace.sendMessage', { conversationId, prompt: text, ...extra });
    const promptEvents: unknown[] = [];
    const controller = await ipc.getController();
    controller.eventStream?.subscribe((event) => {
      const envelope = event as { type: string; payload: { prompt?: string } };
      if (envelope.type === 'request_lifecycle' && envelope.payload?.prompt) promptEvents.push(envelope.payload);
    });
    const report = await send(prompt);
    expect(promptEvents).toMatchObject([{ prompt, localOnly: true }]);
    expect(report, report.reason).toMatchObject({
      ok: true, receiptVerified: true, assuranceClass: 'UNVERIFIED',
      turn: { localOnly: true, executedModelId: null, providerId: 'local-intelligent' },
      receipt: { core: { localCheck: 'env-doctor', modelInvoked: false, tokensUsed: 0 } },
      metrics: { modelInvoked: false, tokensUsed: 0, modelId: null },
    });
    expect(report.text).toContain('SAMPLE_FIXTURE_FIELD');
    const bad = await send('/ability env-doctor PRIVATE_ARGUMENT');
    expect(bad).toMatchObject({ ok: false, status: 'UNVERIFIED', code: 'LOCAL_CHECK_UNAVAILABLE', turn: { localOnly: true } });
    expect(bad.receipt).toBeUndefined();
    const mixed = await send(prompt, { proposedEdits: [{ path: 'mixed.ts', content: 'export const x = 2;' }] });
    expect(mixed).toMatchObject({ ok: false, code: 'CONFLICTING_REQUEST', turn: { localOnly: true } });
    expect(existsSync(join(root, 'mixed.ts'))).toBe(false);
    const denied = await host.submitConversationTurn({ conversationId, prompt, authorityScope: 'pure' });
    expect(denied).toMatchObject({ ok: false, code: 'AUTHORITY_SCOPE_NOT_ALLOWLISTED' });
    expect(await invoke('workspace.steerSession', { conversationId, prompt, mode: 'queue' }))
      .toMatchObject({ ok: false, code: 'LOCAL_FUNCTION_REQUIRES_TURN' });
    const { snapshot } = await invoke('workspace.getSnapshot');
    expect(snapshot.economics).toMatchObject({ unpricedRuns: 0, zeroTokenHits: 0, totalInferenceUsd: 0 });
    expect(snapshot.timeline.ledgerValid).toBe(true);

    const enhance = (projectRoot: string, id: string, text = 'Describe layout') => invoke('workspace.enhancePrompt', {
      projectRoot, conversationId: id, prompt: text, providerId: 'claude-code', modelId: 'auto',
    });
    expect(await enhance(root, conversationId, prompt)).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
    expect(await enhance(join(dir, 'other'), conversationId)).toMatchObject({ ok: false, code: 'WORKSPACE_CHANGED' });
    expect(await enhance(root, 'missing-thread')).toMatchObject({ ok: false, code: 'WORKSPACE_CHANGED' });
    expect(await enhance(root, conversationId)).toMatchObject({ ok: false, code: 'NO_MODEL' });

    await ipc.close();
    // Simulate a transcript written by an older client that never marked
    // local reports and retained a remote resume ID from that session.
    const file = join(dir, 'state', 'workspace-host', 'conversations.json');
    const transcript = JSON.parse(readFileSync(file, 'utf8'));
    const old = transcript.conversations.find((c: { conversationId: string }) => c.conversationId === conversationId);
    old.session.providerSessionId = 'obsolete-resume-id';
    for (const turn of old.turns) delete turn.localOnly;
    for (const message of old.session.messages) message.localOnly = false;
    writeFileSync(file, JSON.stringify(transcript));
    ipc = start();
    host = await open();
    const next = vi.fn(async (_context: unknown) => ({ text: 'Public response', modelInvoked: false, tokensUsed: 0 }));
    const result = await host.submitConversationTurn({ conversationId, prompt: 'Explain this project layout', customRunner: next });
    expect(result.ok, result.code).toBe(true);
    expect(next).toHaveBeenCalledTimes(1);
    const context = JSON.stringify(next.mock.calls[0]?.[0]);
    expect(context).toContain('Explain this project layout');
    expect(context).not.toMatch(/obsolete-resume-id|SAMPLE_FIXTURE_FIELD|PRIVATE_ARGUMENT|missing anything|env-doctor|Local check unavailable/);
    const publicTurn = { prompt: 'Explain this project layout', reply: 'Public response' };
    const reopened = await ipc.getController();
    const history = (recent: (typeof publicTurn & { localOnly?: boolean })[]) =>
      reopened.enhancementHistory(root, conversationId, recent);
    expect(history([publicTurn, { prompt: 'Decoy', reply: report.text }, { prompt, reply: report.text }])).toEqual([publicTurn]);
    expect(history([{ ...publicTurn, localOnly: true }])).toEqual([]);
    expect(dispatch).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  } finally {
    await ipc.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);

it('answers direct caller questions locally in a Claude thread and refreshes the signed report after disk changes', async () => {
  const { root, invoke, restart, dispatch, network, titleWriter } = desktopFunctionFixture();
  const usage = "import { double as twice } from './price';\nexport const charge = () => twice(3);\n";
  writeFileSync(join(root, 'bill.ts'), usage);
  const before = await restart();
  const conversationId = before.activeConversationId;
  const ask = 'Who calls double from price.ts?';
  const send = (prompt: string) => invoke('workspace.sendMessage', { conversationId, prompt });
  expect((await invoke('workspace.resolvePreview', { prompt: ask })).preview).toMatchObject({
    decision: 'LOCAL_INSPECTION', code: 'ts-callers', capability: null,
  });
  expect(await invoke('workspace.enhancePrompt', { prompt: ask })).toMatchObject({ ok: false, code: 'LOCAL_FUNCTION' });
  const first = await send(ask);
  expect(first, first.reason).toMatchObject({
    ok: true, receiptVerified: true, assuranceClass: 'STATIC_ANALYSIS',
    turn: { localOnly: true, providerId: 'local-intelligent', localCheck: 'ts-callers', modelId: null },
    metrics: { modelInvoked: false, tokensUsed: 0 },
    verification: { callers: { calls: [{ path: 'bill.ts', line: 2, column: 29, caller: 'charge' }], total: 1 } },
    receipt: { core: { localCheck: 'ts-callers', modelInvoked: false } },
  });
  expect(verifyExecutionReceipt(first.receipt).valid).toBe(true);
  expect(first.text).toContain('bill.ts:2:29');
  expect(first.text).not.toContain('twice(3)');
  writeFileSync(join(root, 'bill.ts'), usage + 'twice(5);\n');
  const next = await send('/callers price.ts#double');
  expect(next, next.reason).toMatchObject({ ok: true, verification: { callers: { total: 2 } } });
  expect(next.receipt.core.projectSnapshotSha256).not.toBe(first.receipt.core.projectSnapshotSha256);
  for (const prompt of ['/callers ../secret.ts#double', '/callers nonexistent', 'Who calls double from unknown.ts?']) {
    const refusal = await send(prompt);
    expect(refusal, prompt).toMatchObject({ ok: false, turn: { localOnly: true } });
    expect(refusal.receipt).toBeUndefined();
  }
  const after = (await invoke('workspace.getSnapshot')).snapshot;
  expect(after.economics.zeroTokenHits).toBe(before.economics.zeroTokenHits);
  expect(after.economics.totalInferenceUsd).toBe(0);
  expect(dispatch).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  expect(titleWriter).not.toHaveBeenCalled();
}, 30_000);
