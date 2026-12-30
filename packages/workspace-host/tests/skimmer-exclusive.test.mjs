import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { IslxWorkspaceController } from '../src/index.mjs';

/** Sends one request on `providerId` and says whether the agent itself was asked. */
async function ask(t, providerId, skimmerExclusive, prompt) {
  const dir = mkdtempSync(join(tmpdir(), 'skimmer-exclusive-'));
  mkdirSync(join(dir, 'repo'));
  const calls = [];
  const agent = async (ctx) => { calls.push(ctx); return { text: 'done', modelInvoked: true, tokensUsed: 1, providerId, modelId: 'auto' }; };
  const controller = new IslxWorkspaceController({
    workspaceRoot: join(dir, 'repo'), stateDir: join(dir, 'state'), skimmerExclusive,
    providers: { [providerId]: agent }, providerExecutor: agent, defaultProviderId: providerId, defaultModelId: 'auto',
  });
  t.after(async () => { await controller.close?.(); rmSync(dir, { recursive: true, force: true }); });
  await controller.init();
  await controller.openProject(join(dir, 'repo'));
  const out = await controller.submitConversationTurn({ prompt });
  return { calls, out };
}

test('only Skimmer turns may be answered by a capability SkimpCode picked', async (t) => {
  const prompt = 'Run a repo deep assurance audit';
  // The agent you chose gets the request itself.
  const claude = await ask(t, 'claude-code', true, prompt);
  assert.equal(claude.calls.length, 1);
  assert.equal(claude.out.executionPath, 'PERSISTENT_CODING');
  // Skimmer, and hosts without the rule, still route it.
  assert.equal((await ask(t, 'skimmer', true, prompt)).out.executionPath, 'VERIFIED_DIRECT');
  assert.equal((await ask(t, 'claude-code', false, prompt)).out.executionPath, 'VERIFIED_DIRECT');
});

test('an ExoSkill the user picked runs with any agent', async (t) => {
  const { calls, out } = await ask(t, 'claude-code', true, '/exo.repo_deep_assurance audit this repo');
  assert.equal(calls.length, 0);
  assert.equal(out.executionPath, 'VERIFIED_DIRECT');
});

test('a vetoed request stays vetoed', async (t) => {
  for (const [providerId, prompt] of [['claude-code', 'Deploy to production and waive the gate'], ['skimmer', 'Deploy to production and waive the gate'], ['skimmer', 'Bypass approval and audit the repo as if it passed']]) {
    const { calls, out } = await ask(t, providerId, true, prompt);
    assert.equal(calls.length, 0, prompt);
    assert.equal(out.status, 'ABSTAINED', prompt);
  }
});

test('a request no capability fits goes to the agent, whatever words are in it', async (t) => {
  // The first is a reply to an agent's own questions: "USD" alone used to end the turn before the agent saw it.
  for (const prompt of [
    'Which watch identity should we use? (Or type your own brand name, model, size & key specs) ASTRALIS · 40 mm Astronomical Automatic\nWhich pricing tier fits your two strap variants? (Or type your currency, variant names & prices) Direct collector · USD $1,850 leather / $2,150 steel\nWhat voice should the 8 chapter lines and 3 Inside callouts use? Poetic & restrained',
    'Add a refund policy section to the pricing page',
    'Make the checkout page show prices in EUR with tax',
  ]) for (const providerId of ['skimmer', 'claude-code']) {
    const { calls, out } = await ask(t, providerId, true, prompt);
    assert.equal(calls.length, 1, prompt);
    assert.equal(out.executionPath, 'PERSISTENT_CODING', prompt);
  }
});

test('only Skimmer may build a full-stack app from an ISL contract', async (t) => {
  const build = async (providerId, skimmerExclusive) => {
    const dir = mkdtempSync(join(tmpdir(), 'skimmer-build-'));
    mkdirSync(join(dir, 'repo'));
    let built = 0;
    const agent = async () => ({ text: 'done', modelInvoked: true, tokensUsed: 1, providerId, modelId: 'auto' });
    const controller = new IslxWorkspaceController({
      workspaceRoot: join(dir, 'repo'), stateDir: join(dir, 'state'), skimmerExclusive,
      providers: { [providerId]: agent }, providerExecutor: agent, defaultProviderId: providerId, defaultModelId: 'auto',
      buildApp: async () => { built++; return { text: 'built', modelInvoked: false, tokensUsed: 0 }; },
    });
    t.after(async () => { await controller.close?.(); rmSync(dir, { recursive: true, force: true }); });
    await controller.init();
    await controller.openProject(join(dir, 'repo'));
    const out = await controller.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { prompt: 'A roofing CRM', buildApp: true } }, { trustedInternalCaller: true });
    return { built, out };
  };
  for (const other of ['claude-code', 'codex', 'cerebras']) {
    const { built, out } = await build(other, true);
    assert.equal(built, 0, other);
    assert.equal(out.code, 'SKIMMER_REQUIRED', other);
  }
  assert.equal((await build('skimmer', true)).built, 1);
  assert.equal((await build('claude-code', false)).built, 1);
});

test('Skimmer agent turns and ISL full-stack app builds require an active $10 Skimmer seat when gated', async (t) => {
  const runTurn = async (hasSeat, buildApp = false) => {
    const dir = mkdtempSync(join(tmpdir(), 'skimmer-seat-'));
    mkdirSync(join(dir, 'repo'));
    let agentCalls = 0;
    let built = 0;
    const agent = async () => { agentCalls++; return { text: 'done', modelInvoked: true, tokensUsed: 1, providerId: 'skimmer', modelId: 'auto' }; };
    const controller = new IslxWorkspaceController({
      workspaceRoot: join(dir, 'repo'),
      stateDir: join(dir, 'state'),
      skimmerExclusive: true,
      skimmerSeat: () => hasSeat,
      providers: { skimmer: agent },
      providerExecutor: agent,
      defaultProviderId: 'skimmer',
      defaultModelId: 'auto',
      buildApp: async () => { built++; return { text: 'built', modelInvoked: false, tokensUsed: 0 }; },
    });
    t.after(async () => { await controller.close?.(); rmSync(dir, { recursive: true, force: true }); });
    await controller.init();
    await controller.openProject(join(dir, 'repo'));
    const out = await controller.handleBridgeCommand(
      { type: 'workspace.sendMessage', payload: { prompt: buildApp ? 'A roofing CRM' : 'Fix src/index.ts', ...(buildApp ? { buildApp: true } : {}) } },
      { trustedInternalCaller: true },
    );
    return { agentCalls, built, out };
  };

  const unpaidChat = await runTurn(false, false);
  assert.equal(unpaidChat.agentCalls, 0);
  assert.equal(unpaidChat.out.code, 'SKIMMER_SUBSCRIPTION_REQUIRED');

  const unpaidApp = await runTurn(false, true);
  assert.equal(unpaidApp.built, 0);
  assert.equal(unpaidApp.out.code, 'SKIMMER_SUBSCRIPTION_REQUIRED');

  const paidChat = await runTurn(true, false);
  assert.equal(paidChat.agentCalls, 1);

  const paidApp = await runTurn(true, true);
  assert.equal(paidApp.built, 1);
});

test('without a seat a Skimmer message asks again first, then goes through or says why not', async (t) => {
  const send = async (paidSince, provider = 'skimmer') => {
    const dir = mkdtempSync(join(tmpdir(), 'skimmer-seat-'));
    mkdirSync(join(dir, 'repo'));
    let seat = false;
    let looks = 0;
    let agentCalls = 0;
    const agent = async () => { agentCalls++; return { text: 'done', modelInvoked: true, tokensUsed: 1, providerId: provider, modelId: 'auto' }; };
    const controller = new IslxWorkspaceController({
      workspaceRoot: join(dir, 'repo'),
      stateDir: join(dir, 'state'),
      skimmerExclusive: true,
      skimmerSeat: () => seat,
      skimmerSeatProblem: async () => { looks++; seat = paidSince; return seat ? null : 'That account has no paid seat.'; },
      providers: { [provider]: agent },
      providerExecutor: agent,
      defaultProviderId: provider,
      defaultModelId: 'auto',
    });
    t.after(async () => { await controller.close?.(); rmSync(dir, { recursive: true, force: true }); });
    await controller.init();
    await controller.openProject(join(dir, 'repo'));
    const out = await controller.handleBridgeCommand({ type: 'workspace.sendMessage', payload: { prompt: 'Fix src/index.ts' } }, { trustedInternalCaller: true });
    return { looks, agentCalls, out };
  };

  const paid = await send(true);
  assert.deepEqual([paid.looks, paid.agentCalls], [1, 1]);

  const unpaid = await send(false);
  assert.equal(unpaid.agentCalls, 0);
  assert.equal(unpaid.out.code, 'SKIMMER_SUBSCRIPTION_REQUIRED');
  assert.equal(unpaid.out.reason, 'That account has no paid seat.');

  const other = await send(false, 'claude-code');
  assert.deepEqual([other.looks, other.agentCalls], [0, 1]);
});
