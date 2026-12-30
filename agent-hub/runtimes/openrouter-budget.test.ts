import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openRouterRuntime } from './openrouter.js';
import type { Budget } from './types.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const tool = { tool_calls: [{ id: 't', type: 'function', function: { name: 'list_files', arguments: '{}' } }] };
const tokens = { prompt_tokens: 18, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 4 } };
const priced = { ...tokens, cost: 0.002 };
function fixture(maxTurns?: number) {
  const root = mkdtempSync(join(tmpdir(), 'skimp-limits-'));
  roots.push(root);
  const bodies: Record<string, any>[] = [];
  const executed: string[] = [];
  const run = (usage: unknown[], budget: Partial<Budget> = {}, model = 'vendor/paid') => {
    const runtime = openRouterRuntime({
      maxTurns,
      getApiKey: () => 'offline',
      fetchImpl: async (_, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        const item = usage.shift();
        if (item instanceof Error) throw item;
        if (item instanceof Response) return item;
        if (item === 'stall') return new Promise<Response>((_, reject) =>
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
        return Response.json({ choices: [{ message: usage.length ? tool : { content: 'Done.' } }], usage: item });
      },
    });
    return runtime.run({
      worktree: root, prompt: 'Inspect', model,
      governor: {
        authorize: request => ({ request, allowed: true, status: 'GRANTED', code: 'TEST', reason: 'Fixture', proposalHash: null }),
        approve: () => false, proposedTests: [], contractHash: undefined,
      },
      signal: new AbortController().signal, budget: { maxWallMs: 10_000, ...budget },
      onEvent: event => { if (event.type === 'tool') executed.push(event.name); },
    });
  };
  return { run, bodies, executed };
}

describe('OpenRouter metering', () => {
  it.each([null, undefined, -1, '0.02'])('keeps incomplete cost unknown (%j)', async cost => {
    for (const usage of [[{ ...tokens, cost }, priced], [priced, { ...tokens, cost }]]) {
      expect((await fixture().run(usage)).usage).toMatchObject({
        inputTokens: 36, outputTokens: 4, cachedTokens: 8, costUsd: null, costBasis: 'none',
      });
    }
  });
  it('sums provider costs including zero and leaves missing token data unknown', async () => {
    expect((await fixture().run([priced, { cost: 0 }])).usage).toMatchObject({
      costUsd: 0.002, costBasis: 'provider-reported', inputTokens: null, outputTokens: null, cachedTokens: null,
    });
    expect((await fixture().run([priced, priced])).usage.costUsd).toBe(0.004);
  });
  it('never treats a partial or interrupted second request as fully billed', async () => {
    for (const bad of [new Error('offline'), new Response('bad', { status: 503 }),
      new Response('data: {"choices":[{"delta":{"content":"start"}}]}\n', { headers: { 'content-type': 'text/event-stream' } })]) {
      const r = await fixture().run([priced, bad]);
      expect(r.ok).toBe(false);
      expect(r.usage.costUsd).toBeNull();
      expect(r.usage.inputTokens).toBeNull();
    }
  });
  it('stops before dispatch on invalid or exhausted limits', async () => {
    for (const b of [{ maxTokens: 3 }, { maxUsd: 0 }, { maxUsd: NaN }, { maxWallMs: 0 }]) {
      const { run, bodies } = fixture();
      expect((await run([priced], b)).ok).toBe(false);
      expect(bodies).toHaveLength(0);
    }
  });
  it('rejects nonpositive, fractional and nonfinite turn limits and enforces a finite cap', async () => {
    for (const limit of [0, -1, 0.5, NaN, Infinity, Number.MAX_VALUE]) {
      const { run, bodies } = fixture(limit);
      expect((await run([priced])).stopReason).toBe('budget');
      expect(bodies).toHaveLength(0);
    }
    const { run, bodies } = fixture(1);
    const outcome = await run([priced, priced]);
    expect(outcome).toMatchObject({ ok: false, stopReason: 'budget', usage: { costUsd: 0.002 } });
    expect(bodies).toHaveLength(1);
  });
  it('checks each full batch against both tool limits before execution and keeps reported charges', async () => {
    const batch = (n: number) => Response.json({
      choices: [{ message: { tool_calls: Array.from({ length: n }, (_, i) => ({ ...tool.tool_calls[0], id: String(i) })) } }],
      usage: priced,
    });
    for (const sizes of [[9], [8, 8, 7, 2]]) {
      const { run, executed, bodies } = fixture();
      const outcome = await run([...sizes.map(batch), priced]);
      expect(outcome).toMatchObject({ ok: false, stopReason: 'budget', usage: {
        costUsd: 0.002 * sizes.length, inputTokens: 18 * sizes.length, outputTokens: 2 * sizes.length,
      } });
      expect(executed).toHaveLength(sizes.slice(0, -1).reduce((a, b) => a + b, 0));
      expect(bodies).toHaveLength(sizes.length);
    }
    const accepted = fixture();
    expect((await accepted.run([batch(8), batch(8), batch(8), priced])).ok).toBe(true);
    expect(accepted.executed).toHaveLength(24);
  });
  it('rejects malformed and duplicate calls before executing any tool in the batch', async () => {
    for (const tool_calls of [[...tool.tool_calls, null], [...tool.tool_calls, ...tool.tool_calls], {}]) {
      const { run, executed } = fixture();
      const r = await run([Response.json({ choices: [{ message: { content: 'Done.', tool_calls } }], usage: priced })]);
      expect(r).toMatchObject({ ok: false, stopReason: 'error', usage: { costUsd: 0.002 } });
      expect(executed).toHaveLength(0);
    }
  });
  it('bounds streamed tool indexes before allocating or executing a sparse batch', async () => {
    for (const index of [1, 8, -1, 1.5, 4_294_967_294]) {
      const { run, executed } = fixture();
      const event = { choices: [{ delta: { tool_calls: [{ ...tool.tool_calls[0], index }] } }] };
      const r = await run([new Response(`data: ${JSON.stringify(event)}\n\ndata: [DONE]\n\n`, {
        headers: { 'content-type': 'text/event-stream' },
      })]);
      expect(r).toMatchObject({ ok: false, usage: { costUsd: null } });
      expect(executed).toHaveLength(0);
    }
  });
  it('reserves fresh input and reduces output and per-token ceilings each round', async () => {
    const { run, bodies } = fixture();
    expect((await run([priced, priced], { maxTokens: 20_000, maxUsd: 0.01 })).ok).toBe(true);
    expect(bodies).toHaveLength(2);
    for (const [i, b] of bodies.entries()) {
      const bytes = Buffer.byteLength(JSON.stringify({ messages: b.messages, tools: b.tools }));
      expect(b.max_tokens + bytes).toBe(20_000 - i * 20);
      const { prompt, completion, request } = b.provider.max_price;
      expect(request).toBe(0);
      expect((bytes * prompt + b.max_tokens * completion) / 1e6).toBeLessThanOrEqual(0.01 - i * 0.002);
    }
  });
  it('requires a matching meter before a constrained follow-up', async () => {
    for (const [first, budget] of [[tokens, { maxUsd: 1 }], [{ cost: 1 }, { maxTokens: 20_000 }], [priced, { maxUsd: 0.002 }]] as const) {
      const { run, bodies } = fixture();
      expect((await run([first, priced], budget)).stopReason).toBe('budget');
      expect(bodies).toHaveLength(1);
    }
  });
  it('limits free model routing to zero prices and honors short wall deadlines', async () => {
    const { run, bodies } = fixture();
    expect((await run([{ ...tokens, cost: 0 }], { maxUsd: 0 }, 'vendor/free:free')).ok).toBe(true);
    expect(bodies[0].provider.max_price).toEqual({ prompt: 0, completion: 0, request: 0 });
    expect((await run(['stall'], { maxWallMs: 40, maxIdleMs: 0 })).stopReason).toBe('timeout');
  });
});
