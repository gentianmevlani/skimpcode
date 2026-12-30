import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { canTryAgain, failoverReason, retryOnProvider, retryProviders, tryAgain } from '../src/workspace-product/v4/limit-failover';
import type { ConversationThread, WorkspaceSnapshot } from '../src/workspace-product/workspaceClient';

const failed = {
  turnId: 'turn', requestId: 'req', prompt: 'build it', providerId: 'claude-code',
  lifecycleState: 'FAILED', completedAt: '2026-01-01', error: 'Usage limit reached on claude-code',
};
const thread = {
  conversationId: 'thread', sessionId: 'logical', providerId: 'claude-code', modelId: 'auto',
  turns: [failed], isWorking: false, pendingQueue: [], activeRequestId: null,
} as unknown as ConversationThread;

function fixture() {
  let current = thread;
  const snapshot = () => ({ conversations: [current] }) as unknown as WorkspaceSnapshot;
  const client = {
    getSnapshot: snapshot,
    refreshFromBridge: vi.fn(async () => snapshot()),
    configureActiveModel: vi.fn(async (providerId: string) => { current = { ...current, providerId }; }),
    sendMessage: vi.fn(async () => null),
  };
  return { client, replace: (patch: Partial<ConversationThread>) => { current = { ...current, ...patch }; } };
}

it('offers explicit alternatives on a completed limit or unavailable failure without acting', () => {
  const { client } = fixture();
  expect(failoverReason(failed.error)).toBe('limit');
  expect(failoverReason('codex exited with status 127: codex: not found')).toBe('unavailable');
  expect(failoverReason('Credit packs need an active Agent SKIM1.0 seat.')).toBe('unavailable');
  expect(failoverReason('TypeError: x is undefined')).toBeNull();
  for (const error of [failed.error, 'Claude is not installed.', 'Provider unavailable']) {
    const options = retryProviders({ ...thread, turns: [{ ...thread.turns[0]!, error }] });
    expect(options.map(o => o.providerId)).toContain('codex');
    expect(options.map(o => o.providerId)).not.toContain('claude-code');
  }
  for (const update of [{ completedAt: null }, { localOnly: true }, { lifecycleState: 'COMPLETED' as const }, { error: 'Unrelated error' }]) {
    expect(retryProviders({ ...thread, turns: [{ ...thread.turns[0]!, ...update }] })).toEqual([]);
  }
  expect(client.configureActiveModel).not.toHaveBeenCalled();
  expect(client.sendMessage).not.toHaveBeenCalled();
});

it('only sends the selected retry once even when two buttons are clicked together', async () => {
  const { client } = fixture();
  await Promise.all([retryOnProvider(client, thread, 'codex'), retryOnProvider(client, thread, 'openrouter')]);
  expect(client.configureActiveModel).toHaveBeenCalledTimes(1);
  expect(client.configureActiveModel).toHaveBeenCalledWith('codex', undefined, 'auto', undefined, 'thread');
  expect(client.sendMessage).toHaveBeenCalledTimes(1);
  expect(client.sendMessage).toHaveBeenCalledWith({ conversationId: 'thread', prompt: failed.prompt,
    retryOf: { turnId: failed.turnId, requestId: failed.requestId, sessionId: thread.sessionId, providerId: 'codex', modelId: 'auto' } });
});

it('rejects stale or busy conversations before configuring any provider', async () => {
  for (const patch of [
    { isWorking: true }, { activeRequestId: 'new' }, { archivedAt: 'today' }, { providerId: 'openrouter' },
    { sessionId: 'other' }, { turns: [{ ...thread.turns[0]!, requestId: 'new' }] },
  ]) {
    const { client, replace } = fixture();
    replace(patch);
    await expect(retryOnProvider(client, thread, 'codex')).rejects.toThrow(/changed/);
    expect(client.configureActiveModel).not.toHaveBeenCalled();
    expect(client.sendMessage).not.toHaveBeenCalled();
  }
});

it('never sends on configuration failure, model mismatch, stale prompt or unknown provider', async () => {
  for (const patch of [{ providerId: 'openrouter' }, { modelId: 'wrong' }, { turns: [{ ...thread.turns[0]!, prompt: 'edited' }] }]) {
    const { client, replace } = fixture();
    client.configureActiveModel.mockImplementation(async providerId => replace({ providerId, ...patch }));
    await expect(retryOnProvider(client, thread, 'codex')).rejects.toThrow(/changed/);
    expect(client.sendMessage).not.toHaveBeenCalled();
  }
  const { client } = fixture();
  await expect(retryOnProvider(client, thread, 'unknown')).rejects.toThrow(/unavailable/);
  client.configureActiveModel.mockRejectedValue(new Error('Cannot switch'));
  await expect(retryOnProvider(client, thread, 'codex')).rejects.toThrow(/Cannot switch/);
  expect(client.configureActiveModel).toHaveBeenCalledTimes(1);
  expect(client.sendMessage).not.toHaveBeenCalled();
});

it('the runner recognises an agent reply that is only a usage-limit notice', async () => {
  const { isUsageLimitNotice } = await import('../shared/agent-runtime/limits.mjs');
  expect(isUsageLimitNotice("You've hit your 5-hour limit · resets 6:50am (America/Denver)")).toBe(true);
  expect(isUsageLimitNotice("You've hit your usage limit. Upgrade to Pro or try again in 3 days.")).toBe(true);
  expect(isUsageLimitNotice('Claude AI usage limit reached|1765380000')).toBe(true);
  expect(isUsageLimitNotice('I added a rate limit to /login; you have hit your target.')).toBe(false);
  expect(isUsageLimitNotice(`Done. ${'x'.repeat(700)} you've hit your limit`)).toBe(false);
});

it("recognises Codex's notice, curly apostrophe and all", async () => {
  const { isUsageLimitNotice } = await import('../shared/agent-runtime/limits.mjs');
  expect(isUsageLimitNotice('You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro) or try again at Dec 11th, 2026 3:16 PM.')).toBe(true);
});

/* ---------- carrying on by itself (electron/plan-takeover.ts), with stand-in plans only ---------- */

const HOUR = 3_600_000;
type Turn = import('../electron/plan-takeover').TakeoverTurn;
const stopped = (over: Partial<Turn> = {}): Turn => ({
  turnId: 't1', prompt: 'build it', providerId: 'claude-code', lifecycleState: 'FAILED', completedAt: new Date(0).toISOString(),
  error: "Usage limit reached on claude-code: You've hit your usage limit. Try again in 5 hours.", ...over,
});

it('tries the same request again after any failure, once, and not while something is going on', async () => {
  const broken = { ...thread, turns: [{ ...failed, error: 'Claude Code: The connection dropped.' }] } as unknown as ConversationThread;
  const { client } = fixture();
  expect(retryProviders(broken)).toEqual([]);
  expect(canTryAgain(broken)).toBe(true);
  await tryAgain(client, broken);
  expect(client.sendMessage).toHaveBeenCalledWith({ prompt: 'build it', conversationId: 'thread',
    retryOf: { turnId: 'turn', requestId: 'req', sessionId: 'logical', providerId: 'claude-code', modelId: 'auto' } });
  await expect(tryAgain(client, { ...broken, isWorking: true } as ConversationThread)).rejects.toThrow('Nothing was sent again');
  expect(client.sendMessage).toHaveBeenCalledOnce();
});

async function takeover(opts: { answers?: Record<string, string>; signedIn?: string[]; usage?: Record<string, number>; dir?: string } = {}) {
  const { PlanTakeover } = await import('../electron/plan-takeover');
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'skimp-takeover-'));
  const clock = { now: 1000 };
  const chat = { turns: [stopped()] as Turn[], projectRoot: '/p' };
  const sent: { provider: string; input: any }[] = [];
  let provider = 'claude-code';
  const host = {
    workspaceRoot: '/p', conversations: new Map([['c', chat]]), busy: false,
    isBusy: () => host.busy, changedFiles: async () => ['src/a.ts'],
    configureModel: async (m: { providerId: string }) => { provider = m.providerId; },
    submitConversationTurn: async (input: any) => {
      sent.push({ provider, input });
      const error = opts.answers?.[provider];
      const turn = stopped({ turnId: `t${chat.turns.length + 1}`, providerId: provider, prompt: input.prompt,
        ...(error ? { error } : { lifecycleState: 'COMPLETED', error: null }), completedAt: new Date(clock.now).toISOString() });
      chat.turns.push(turn);
      if (error) await t.turnFailed('c', turn);
    },
  };
  const deps = {
    stateDir: dir, host: async () => host, signedIn: async () => opts.signedIn ?? ['claude-code', 'codex', 'gemini-cli'],
    usage: async (p: string) => opts.usage?.[p] === undefined ? null
      : { providerId: p, plan: null, observedAt: '', limits: [{ id: 'primary' as const, usedPercent: 100, windowMinutes: 300, resetsAt: new Date(opts.usage[p]!).toISOString() }] },
    logins: () => 1, now: () => clock.now,
  };
  const t = new PlanTakeover(deps);
  onTestFinished(() => { t.dispose(); rmSync(dir, { recursive: true, force: true }); });
  return { t, chat, host, sent, clock, dir, deps, providers: () => sent.map((s) => s.provider), fail: () => t.turnFailed('c', chat.turns.at(-1)!) };
}

it('does nothing until the owner turns it on, and only for a usage limit', async () => {
  const off = await takeover();
  off.t.configure({ order: ['codex'] });
  await off.fail();
  expect(off.sent).toEqual([]);
  expect(off.t.view()).toEqual({ enabled: false, order: ['codex'], stops: {} });

  const on = await takeover();
  on.t.configure({ enabled: true, order: ['codex'] });
  for (const error of ['Not signed in on claude-code: please run /login', 'claude-code is not installed.', 'TypeError: x']) {
    on.chat.turns = [stopped({ error })];
    await on.fail();
  }
  expect(on.sent).toEqual([]);
});

it('keeps to the owner’s order, skips plans that are out or signed out, and never uses one off the list', async () => {
  const a = await takeover({ answers: { 'gemini-cli': 'Usage limit reached on gemini-cli: resets 11:59pm' } });
  a.t.configure({ enabled: true, order: ['gemini-cli', 'codex', 'made-up'] });
  expect(a.t.view().order).toEqual(['gemini-cli', 'codex']);
  await a.fail();
  expect(a.providers()).toEqual(['gemini-cli', 'codex']);

  const b = await takeover({ signedIn: ['codex', 'claude-code'], usage: { codex: 2 * HOUR } });
  b.t.configure({ enabled: true, order: ['gemini-cli', 'codex'] });
  await b.fail();
  expect(b.sent).toEqual([]);
  expect(b.t.view().stops.c).toMatchObject({ plan: 'codex', at: 2 * HOUR + 60_000, waiting: false });

  const c = await takeover();
  c.t.configure({ enabled: true, order: [] });
  await c.fail();
  expect(c.sent).toEqual([]);
});

it('tells the next agent what was asked, what ran and which files changed', async () => {
  const x = await takeover();
  x.chat.turns = [stopped({ turnId: 't0', prompt: 'add a header' }), stopped({ toolCalls: [
    { name: 'Edit', target: 'src/a.ts', ok: true, source: 'provider' }, { name: 'Bash', target: 'npm test', ok: false, source: 'provider' },
  ] })];
  x.t.configure({ enabled: true, order: ['codex'] });
  await x.fail();
  const { prompt, takeover: t, background } = x.sent[0]!.input;
  expect({ prompt, background }).toEqual({ prompt: 'build it', background: true });
  for (const part of ['Claude Code ran out of usage', 'Do not start over', 'add a header', 'Edit src/a.ts', '- src/a.ts']) expect(t.note).toContain(part);
  expect(t.note).not.toContain('npm test');
  expect(t.step).toMatchObject({ name: 'Plan change', target: 'Continuing on Codex, because Claude Code ran out of usage' });
});

it('waits for the first reset when asked, through a restart, and runs once', async () => {
  const x = await takeover({ usage: { codex: 9 * HOUR } });
  x.t.configure({ enabled: true, order: ['codex', 'claude-code'] });
  await x.fail();
  expect(x.t.view().stops.c).toMatchObject({ plan: 'claude-code', at: 5 * HOUR + 60_000, waiting: false });
  x.clock.now = 6 * HOUR;
  await x.t.tick();
  expect(x.sent).toEqual([]); // offered, not taken
  x.clock.now = HOUR;
  x.t.wait('c');
  x.t.dispose();

  const { PlanTakeover } = await import('../electron/plan-takeover');
  const again = new PlanTakeover(x.deps);
  onTestFinished(() => again.dispose());
  expect(again.view().stops.c!.waiting).toBe(true);
  await again.tick();
  expect(x.sent).toEqual([]);
  x.clock.now = 5 * HOUR + 60_000;
  x.host.busy = true;
  await again.tick();
  expect(x.sent).toEqual([]);
  x.host.busy = false;
  await Promise.all([again.tick(), again.tick()]);
  await again.tick();
  expect(x.providers()).toEqual(['claude-code']);
  expect(x.sent[0]!.input.takeover.step.target).toContain('has reset');
  expect(again.view().stops).toEqual({});
});

it('a cancelled, switched-off or overtaken wait never runs', async () => {
  for (const stop of [
    (x: any) => x.t.cancel('c'),
    (x: any) => x.t.configure({ enabled: false }),
    (x: any) => x.chat.turns.push(stopped({ turnId: 'mine', lifecycleState: 'COMPLETED', error: null })),
  ]) {
    const x = await takeover();
    x.t.configure({ enabled: true, order: ['claude-code'] });
    await x.fail();
    x.t.wait('c');
    stop(x);
    x.clock.now = 9 * HOUR;
    await x.t.tick();
    expect(x.sent).toEqual([]);
  }
});

it('sends one turn when the same failure is reported twice', async () => {
  const x = await takeover();
  x.t.configure({ enabled: true, order: ['codex'] });
  const turn = x.chat.turns[0]!;
  await Promise.all([x.t.turnFailed('c', turn), x.t.turnFailed('c', turn)]);
  x.chat.turns = [turn];
  await x.t.turnFailed('c', turn);
  expect(x.providers()).toEqual(['codex']);
});

it('carries a real chat on in the workspace host without taking the owner to it', async () => {
  const { IslxWorkspaceController } = await import('../packages/workspace-host/src/controller.mjs' as string);
  const dir = mkdtempSync(join(tmpdir(), 'skimp-takeover-host-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x']]) execFileSync('git', args, { cwd: repo });
  const seen: { provider: string; prompt: string }[] = [];
  const { PlanTakeover } = await import('../electron/plan-takeover');
  let done!: () => void;
  const finished = new Promise<void>((r) => { done = r; });
  const host = new IslxWorkspaceController({
    workspaceRoot: repo, stateDir: join(dir, 'state'),
    onTurnFailed: (id: string, turn: Turn) => void t.turnFailed(id, turn).then(done),
    providerExecutor: async (input: any) => {
      const provider = input.session.providerId;
      seen.push({ provider, prompt: input.prompt });
      if (provider === 'codex') return { text: 'Finished.', modelInvoked: true, tokensUsed: 1 };
      input.onTool?.({ id: '1', name: 'Write', target: 'b.txt', done: true, ok: true });
      writeFileSync(join(repo, 'b.txt'), 'half done\n');
      throw new Error("claude-code: You've hit your 5-hour limit · resets 11:59pm");
    },
  });
  const t = new PlanTakeover({ stateDir: dir, host: async () => host, signedIn: async () => ['codex'], usage: async () => null, logins: () => 1 });
  onTestFinished(async () => { t.dispose(); await host.close(); rmSync(dir, { recursive: true, force: true }); });
  t.configure({ enabled: true, order: ['codex'] });
  await host.init();
  const { conversation } = await host.handleBridgeCommand({ type: 'workspace.createConversation', payload: { title: 'Mine', providerId: 'claude-code' } });
  const id = conversation.conversationId;
  const sending = host.submitConversationTurn({ conversationId: id, prompt: 'Please write two poems into this repository' });
  await sending;
  host.activeConversationId = 'elsewhere';
  await finished;
  expect(seen.map((s) => s.provider)).toEqual(['claude-code', 'codex']);
  for (const part of ['Please write two poems', 'Write b.txt', 'Files already changed:\n- b.txt']) expect(seen[1]!.prompt).toContain(part);
  expect(seen[1]!.prompt.match(/Please write two poems/g)).toHaveLength(1);
  const turns = host.conversations.get(id).turns;
  expect(turns.map((x: Turn) => x.lifecycleState)).toEqual(['FAILED', 'COMPLETED']);
  expect(turns[1].toolCalls[0]).toMatchObject({ name: 'Plan change', target: expect.stringContaining('Continuing on Codex') });
  const late = await host.handleBridgeCommand({ type: 'workspace.sendMessage', payload: {
    conversationId: id, prompt: turns[0].prompt, retryOf: { turnId: turns[0].turnId, requestId: turns[0].requestId,
      sessionId: conversation.sessionId, providerId: 'codex', modelId: 'auto' },
  } });
  expect(late.code).toBe('STALE_TAKEOVER');
  expect(seen).toHaveLength(2);
  expect(host.activeConversationId).toBe('elsewhere');
}, 60_000);

it('offers a connected local model with its exact tag, only on explicit selection', async () => {
  const { client, replace } = fixture();
  const models = [{ provider: 'ollama' as const, id: 'coder:3b', label: 'coder:3b' }];
  expect(retryProviders(thread, models).find(m => m.providerId === 'ollama')?.modelId).toBe('coder:3b');
  await expect(retryOnProvider(client, thread, 'ollama')).rejects.toThrow('unavailable');
  client.configureActiveModel.mockImplementation(async providerId => replace({ providerId, modelId: 'coder:3b' }));
  await retryOnProvider(client, thread, 'ollama', models);
  expect(client.sendMessage).toHaveBeenCalledTimes(1);
});

it('recognizes dated Codex resets, ignores quoted notices, and handles API quota errors', async () => {
  const { resetTime } = await import('../shared/agent-fallback');
  const { isUsageLimitNotice } = await import('../shared/agent-runtime/limits.mjs');
  expect(resetTime('You’ve hit your usage limit. Try again at Dec 11th, 2026 3:16 PM.', 0))
    .toBe(new Date(2026, 11, 11, 15, 16).getTime());
  for (const text of ['I fixed your usage limit warning.', 'Added a test for “Usage limit reached”.', 'You can now see your usage limit.']) {
    expect(isUsageLimitNotice(text)).toBe(false);
  }
  const x = await takeover({ signedIn: ['openrouter', 'grok', 'cerebras'], answers: { openrouter: 'openrouter HTTP 429' } });
  x.t.configure({ enabled: true, order: ['openrouter', 'cerebras'] });
  await x.fail();
  expect(x.providers()).toEqual(['openrouter', 'cerebras']);
});

it('does not send after a settings change or new user turn during asynchronous model configuration', async () => {
  for (const action of ['disable', 'edit', 'busy']) {
    const x = await takeover();
    x.t.configure({ enabled: true, order: ['codex'] });
    x.host.configureModel = async () => {
      if (action === 'disable') x.t.configure({ enabled: false });
      if (action === 'edit') x.chat.turns.push(stopped({ turnId: 'new' }));
      if (action === 'busy') x.host.busy = true;
    };
    await x.fail();
    expect(x.sent).toHaveLength(0);
  }
});

it('never spins on a provider returning a reset time in the past', async () => {
  const x = await takeover();
  x.clock.now = Date.parse('2026-01-01');
  x.chat.turns = [stopped({ error: 'Claude AI usage limit reached|1600000000', completedAt: new Date(x.clock.now).toISOString() })];
  x.t.configure({ enabled: true, order: ['claude-code', 'codex'] });
  await x.fail();
  expect(x.providers()).toEqual(['codex']);
});

it('allows an explicit same-provider login retry only from the matching profile list', async () => {
  const { client, replace } = fixture();
  const login = { provider: 'claude-code', id: 'login:work', label: 'Work' };
  for (const wrong of [{ ...login, provider: 'codex' }, { ...login, id: 'login:/path' }]) {
    await expect(retryOnProvider(client, thread, wrong.id, [], [wrong])).rejects.toThrow('unavailable');
  }
  client.configureActiveModel.mockImplementation(async providerId => replace({ providerId, modelId: login.id }));
  await retryOnProvider(client, thread, login.id, [], [login]);
  expect(client.configureActiveModel).toHaveBeenCalledExactlyOnceWith('claude-code', undefined, login.id, undefined, 'thread');
  expect(client.sendMessage).toHaveBeenCalledTimes(1);
});

it('resumes a quota-only wait once the expired reading disappears', async () => {
  const x = await takeover({ usage: { 'claude-code': HOUR } });
  x.chat.turns = [stopped({ error: 'Usage limit reached' })];
  x.t.configure({ enabled: true, order: ['claude-code'] });
  await x.fail();
  x.t.wait('c');
  x.clock.now = 2 * HOUR;
  await x.t.tick();
  expect(x.providers()).toEqual(['claude-code']);
});

it('fails over on HTTP 402 credit exhaustion, parses multi-day Antigravity resets accurately, and sanitizes corrupt state', async () => {
  const { resetTime } = await import('../shared/agent-fallback');
  const { agyLimitSpent } = await import('../electron/workspace-host-ipc');
  expect(failoverReason('openrouter HTTP 402')).toBe('limit');
  const x = await takeover({ signedIn: ['openrouter', 'cerebras'], answers: { openrouter: 'openrouter HTTP 402' } });
  x.t.configure({ enabled: true, order: ['openrouter', 'cerebras'] });
  await x.fail();
  expect(x.providers()).toEqual(['openrouter', 'cerebras']);

  // Multi-day Antigravity weekly reset must resolve to the future date, never today's clock time:
  const monday = new Date(2026, 11, 21, 9, 0, 0).getTime(); // Mon Dec 21, 2026 9:00 AM
  const thursday = new Date(2026, 11, 24, 15, 30, 0); // Thu Dec 24, 2026 3:30 PM
  vi.useFakeTimers({ now: monday, toFake: ['Date'] }); // the notice leaves the day out when the reset is today
  const notice = agyLimitSpent({
    providerId: 'gemini-cli',
    plan: null,
    observedAt: new Date(monday).toISOString(),
    limits: [{ id: 'secondary', usedPercent: 100, windowMinutes: 10080, resetsAt: thursday.toISOString() }],
  }, 'gemini-4-neon');
  vi.useRealTimers();
  expect(notice).toBeTruthy();
  expect(resetTime(notice!, monday)).toBe(thursday.getTime());
  expect(resetTime('Usage limit reached: resets 3:30\u202fPM on Thu', monday)).toBe(thursday.getTime());

  // Corrupt stops/carriedOn on disk must not crash PlanTakeover startup or tick():
  const corruptDir = mkdtempSync(join(tmpdir(), 'skimp-takeover-corrupt-'));
  writeFileSync(join(corruptDir, 'plan-takeover.json'), JSON.stringify({
    enabled: true,
    order: ['codex', 'invalid-plan'],
    stops: { bad1: null, bad2: { turnId: 42 }, ok: { turnId: 't1', plan: 'codex', at: 'NaN', waiting: true } },
    carriedOn: [null, 't0', 123],
  }));
  const recovered = await takeover({ dir: corruptDir });
  expect(recovered.t.view()).toEqual({
    enabled: true,
    order: ['codex'],
    stops: { ok: { turnId: 't1', plan: 'codex', at: null, waiting: false } },
  });
  await expect(recovered.t.tick()).resolves.toBeUndefined();
});
