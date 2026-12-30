import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GateRequest, Governor } from '../governance.js';
import type { AgentEvent } from './types.js';
import { openRouterRuntime } from './openrouter.js';

const workspaceHost = () => import(/* @vite-ignore */ new URL('../../packages/workspace-host/src/edit-precheck.mjs', import.meta.url).href);
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  const host = await workspaceHost();
  for (const root of roots.splice(0)) {
    await host.closeWorkspace(root);
    rmSync(root, { recursive: true, force: true });
  }
});

const call = (name: string, args: object) => ({ type: 'function', function: { name, arguments: JSON.stringify(args) } });
type Call = ReturnType<typeof call>;
const write = (path: string, content: string) => call('write_file', { path, content });
const edit = (path: string, target: string, replacement: string) => call('edit_file', { path, target, replacement });
const patch = (...lines: string[]) => call('apply_patch', { patch: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });

function fixture(allowed = (_: GateRequest) => true, budget: { maxWallMs: number; maxIdleMs?: number } = { maxWallMs: 20_000 }) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'skimp-openrouter-')));
  roots.push(root);
  const requests: GateRequest[] = [];
  const events: AgentEvent[] = [];
  const signal = new AbortController();
  const governor = {
    authorize(request: GateRequest) {
      requests.push(request);
      return { allowed: allowed(request), code: 'TEST_GATE', reason: 'Test scope' };
    },
  } as Governor;
  const put = (path: string, text: string) => writeFileSync(join(root, path), text);
  const read = (path: string) => readFileSync(join(root, path), 'utf8');
  const exists = (path: string) => existsSync(join(root, path));

  // Exercise the real runtime, disk checks, and language worker. Only the
  // completion transport and the policy decision are deterministic test doubles.
  const run = async (turns: Call[][], maxTurns = turns.length + 1, restartIds = false,
    single?: { path: string; prompt: string; confirm?: boolean; library?: boolean; afterRead?: () => void },
    finishAfterEdit?: { path: string; confirm?: boolean; recover?: boolean; incremental?: boolean; prompt?: string }, beforeAnswer?: () => void) => {
    let turn = 0;
    const results: { status?: string; content?: string; files?: string[]; matches?: unknown[] }[] = [];
    let tools: string[] = [];
    const runtime = openRouterRuntime({
      singleEdit: single,
      finishAfterEdit,
      maxTurns,
      getApiKey: () => 'offline',
      fetchImpl: async (_, init) => {
        const body = JSON.parse(String(init!.body));
        tools = (body.tools ?? []).map(t => t.function.name);
        if (single && turn === 1) single.afterRead?.();
        const replies = body.messages.filter(m => m.role === 'tool');
        results.push(...replies.slice(results.length).map(m => JSON.parse(m.content)));
        const calls = turns[turn++];
        if (!calls) beforeAnswer?.();
        const message = calls
          ? { tool_calls: calls.map((c, i) => ({ ...c, id: `${restartIds ? 0 : results.length}-${i}` })) }
          : { content: 'Done.' };
        return Response.json({ choices: [{ message }] });
      },
    });
    const outcome = await runtime.run({
      worktree: root, prompt: single?.prompt ?? finishAfterEdit?.prompt ?? 'Update files', governor, signal: signal.signal,
      budget, onEvent: event => events.push(event),
    });
    return { outcome, results, tools, requestsSent: turn };
  };
  return { root, run, put, read, exists, signal, requests, events };
}

// Hold only baseline messages. All diagnostics still come from the
// actual workspace worker, and the host still owns cancellation and disk I/O.
function onWarmup(hold: (deliver: () => void, index: number) => void) {
  const send = Worker.prototype.postMessage;
  const checks: string[] = [];
  vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: Worker, message, transfer) {
    if (message?.op !== 'check') return send.call(this, message, transfer);
    checks.push(message.edits.length ? 'edit' : 'warm');
    if (!message.edits.length) return hold(() => send.call(this, message, transfer), checks.length);
    send.call(this, message, transfer);
  });
  return checks;
}

describe('Edit completion and replay protection', () => {
  const path = 'notes.txt';
  const read = call('read_file', { path });
  const insert = edit(path, 'abc', 'abc!');
  const replace = edit(path, 'abc', 'def');

  it('acknowledges exact replays without writing again, even when the anchor remains', async () => {
    for (const change of [insert, replace]) {
      const f = fixture();
      f.put(path, 'abc');
      const r = await f.run([[change], [read], [change]]);
      expect(r.outcome.ok).toBe(true);
      expect(r.results[2]).toMatchObject({ ok: true, status: 'ALREADY_APPLIED', changed: false });
      expect(f.read(path)).toBe(change === insert ? 'abc!' : 'def');
      expect(f.events.filter(e => e.type === 'tool' && e.name === 'edit_file')).toHaveLength(1);
    }
  });

  it('bounds a replay loop and retains the last applied version', async () => {
    const f = fixture();
    f.put(path, 'abc');
    const r = await f.run([[insert], [insert], [insert], [write(path, 'too late')]]);
    expect(r.outcome.stopReason).toBe('budget');
    expect(r.requestsSent).toBe(3);
    expect(f.read(path)).toBe('abc!');
  });

  it('never clears a different failed replacement with a duplicate', async () => {
    const f = fixture();
    f.put(path, 'abc');
    const r = await f.run([[replace], [edit(path, 'abc', 'xyz')], [replace]]);
    expect(r.outcome.ok).toBe(false);
    expect(r.results.map(x => x.status)).toEqual(['APPLIED', 'STALE', 'ALREADY_APPLIED']);
  });

  it('invalidates a receipt on intervening writes', async () => {
    const f = fixture();
    f.put(path, 'abc');
    const r = await f.run([[replace], [write(path, 'abc')], [replace]]);
    expect(r.results.map(x => x.status)).toEqual(['APPLIED', 'APPLIED', 'APPLIED']);
    expect(f.read(path)).toBe('def');
  });

  it('allows stale repair then requires requested confirmation and disables further tools', async () => {
    const f = fixture();
    f.put(path, 'abc');
    const r = await f.run([[read], [edit(path, 'old', 'new')], [replace], [read]],
      5, false, undefined, { path, confirm: true });
    expect(r.outcome.ok).toBe(true);
    expect(r.tools).toEqual([]);
    expect(f.read(path)).toBe('def');
  });

  it('refuses premature completion, extra edits, and changed final files', async () => {
    const f = fixture();
    f.put(path, 'abc');
    const run = (turns: Call[][], hook?: () => void) =>
      f.run(turns, 5, false, undefined, { path }, hook);
    expect((await run([[read]])).outcome.ok).toBe(false);
    expect((await run([[read], [insert], [insert]])).outcome.ok).toBe(false);
    expect(f.read(path)).toBe('abc!');
    const r = await run([[read], [replace]], () => f.put(path, 'external'));
    expect(r.outcome.error).toMatch(/changed/);
    expect(f.read(path)).toBe('external');
  });
});

describe('Scoped recovery', () => {
  const path = 'price.ts';
  const source = 'export const price = (n: number) => n * 20;\n';
  const options = { path, recover: true, prompt: 'Compute a ratio by dividing the value.' };
  const read = call('read_file', { path });
  const choose = (proposal: string) => call('edit_file', { path, proposal });
  const exact = edit(path, 'n * 20', 'n / 20');

  it('applies a chosen local repair through the normal write gate and confirms', async () => {
    const f = fixture();
    f.put(path, source);
    const r = await f.run([[read], [choose('1')], [read]], 4, false, undefined, { ...options, confirm: true });
    expect(r.results[1]).toMatchObject({ status: 'APPLIED', lesson: 'ratio' });
    expect(r.results[2].content).toBe(source.replace('*', '/'));
    expect(r.outcome.ok).toBe(true);
    expect(r.tools).toEqual([]);
  });

  it('returns only confirmed changed lines and still checks the full file at completion', async () => {
    const f = fixture();
    const original = source + '// unrelated source'.repeat(60) + '\n';
    const config = { ...options, incremental: true, confirm: true };
    for (const race of [false, true]) {
      f.put(path, original);
      const r = await f.run([[read], [choose('1')], [read]], 4, false, undefined, config,
        () => { if (race) f.put(path, 'external'); });
      expect(r.results[2]).toMatchObject({
        partial: true, confirmed: true,
        change: { firstLine: 1, deleteLines: 1, insertLines: [source.trim().replace('*', '/')] },
      });
      expect(r.results[2].content).toBeUndefined();
      expect(r.outcome.ok).toBe(!race);
      if (race) expect(r.outcome.error).toMatch(/changed/);
    }
  });

  it('falls back to a full authorized read after skip without counting skip as a write', async () => {
    const f = fixture();
    f.put(path, source);
    const r = await f.run([[read], [choose('skip')], [read], [exact]], 5, false, undefined, options);
    expect(r.outcome.ok).toBe(true);
    expect(r.results[1]).toMatchObject({ status: 'SKIPPED', changed: false });
    expect(r.results[2].content).toBe(source);
    expect(f.events.filter(e => e.type === 'tool' && e.name === 'edit_file')).toHaveLength(1);
    expect(f.read(path)).toBe(source.replace('*', '/'));
  });

  it('recovers stale anchors and compiler rejections without a second suggestion loop', async () => {
    for (const bad of [edit(path, 'missing', 'x'), edit(path, 'n * 20', 'unknownName')]) {
      const f = fixture();
      f.put(path, source);
      const r = await f.run([[read], [bad], [read], [exact]], 5, false, undefined, { path, recover: true });
      expect(r.outcome.ok, r.outcome.error).toBe(true);
      expect(['STALE', 'REJECTED']).toContain(r.results[1].status);
      expect(r.results[2].content).toBe(source);
      expect(r.results[3].status).toBe('APPLIED');
    }
  });

  it('cannot skip the read, invent a selection, bypass authority or extend the call budget', async () => {
    const f = fixture(r => r.capability !== 'filesystem.write');
    f.put(path, source);
    for (const turns of [[[exact]], [[read], [choose('9')]], [[read], [choose('1')]], [[read], [exact]]]) {
      const r = await f.run(turns, 4, false, undefined, options);
      expect(r.outcome.ok).toBe(false);
    }
    const limited = await f.run([[read], [choose('skip')], [read], [exact]], 2, false, undefined, options);
    expect(limited.outcome.stopReason).toBe('budget');
    expect(limited.requestsSent).toBe(2);
    expect(f.read(path)).toBe(source);
  });
});

describe('Single edit with repair examples', () => {
  const path = 'price.ts';
  const source = 'export const price = (n: number) => n * 20;\n';
  const request = { path, prompt: 'Compute a ratio by dividing the value.' };
  const read = call('read_file', { path });
  const select = call('edit_file', { path, proposal: '1' });
  it('binds a proposed change to an authorized read and confirms it on disk', async () => {
    const f = fixture();
    f.put(path, source);
    const result = await f.run([[read], [select], [read]], 4, false, { ...request, confirm: true });
    expect(result.outcome.ok).toBe(true);
    expect(result.results[0]).toMatchObject({ partial: true, proposals: [{ lesson: 'ratio' }] });
    expect(result.results[1]).toMatchObject({ status: 'APPLIED', lesson: 'ratio' });
    expect(result.results[2].content).toBe(source.replace('*', '/'));
    expect(f.read(path)).toBe(source.replace('*', '/'));
    expect(result.tools).toEqual([]);
  });
  it('rejects stale snapshots even if the original expression still exists', async () => {
    const f = fixture();
    f.put(path, source);
    const { outcome } = await f.run([[read], [select]], 3, false, {
      ...request, afterRead: () => f.put(path, source + '// new'),
    });
    expect(outcome.error).toMatch(/changed/);
    expect(f.read(path)).toBe(source + '// new');
  });
  it('retains the write authorization check', async () => {
    const f = fixture(r => r.capability !== 'filesystem.write');
    f.put(path, source);
    const { outcome } = await f.run([[read], [select]], 3, false, request);
    expect(outcome.ok).toBe(false);
    expect(f.read(path)).toBe(source);
  });
  for (const [reason, batch] of [
    ['skip', [call('edit_file', { path, proposal: 'skip' })]],
    ['invalid ID', [call('edit_file', { path, proposal: '9' })]],
    ['different path', [call('edit_file', { path: 'other.ts', proposal: '1' })]],
    ['freeform substitution', [edit(path, '20', '0')]],
    ['multiple calls', [select, select]],
  ] as const) it('declines ' + reason, async () => {
    const f = fixture();
    f.put(path, source);
    const { outcome } = await f.run([[read], [...batch]], 3, false, request);
    expect(outcome.ok).toBe(false);
    expect(f.read(path)).toBe(source);
  });
  it('falls back to the normal exact edit when no lesson matches', async () => {
    const f = fixture();
    f.put(path, source);
    const result = await f.run([[read], [edit(path, 'price', 'amount')]], 3, false, { path, prompt: 'Rename price to amount' });
    expect(result.outcome.ok).toBe(true);
    expect(f.read(path)).toBe(source.replace('price', 'amount'));
  });
});

describe('OpenRouter workspace prechecks', () => {
  it('sends the full result when provider call IDs repeat across rounds', async () => {
    const f=fixture();
    const text='repeated text\n'.repeat(60);
    f.put('sample.txt',text);
    const read=call('read_file',{path:'sample.txt'});
    const {results,outcome}=await f.run([[read],[read]],3,true);
    expect(outcome.ok).toBe(true);
    expect(results.map(r=>r.content)).toEqual([text,text]);
  });
  it('sends changed lines only after a fresh authorized read, with a full text escape hatch', async () => {
    const f = fixture();
    const path = 'repeat.txt';
    const text = Array.from({ length: 90 }, (_, i) => 'original line ' + i + '.').join('\n');
    f.put(path, text);
    const read = call('read_file', { path });
    const { outcome, results } = await f.run([[read], [read], [edit(path, 'original line 8.', 'revised.')], [read], [call('read_file', {path, full: true})]]);
    expect(outcome.ok).toBe(true);
    expect(results[1]).toMatchObject({contentDelta:{unchangedFromToolCall:'0-0'}});
    expect(results[3]).toMatchObject({contentDelta:{baseToolCall:'0-0', firstLine:9, deleteLines:1, insertLines:['revised.']}});
    expect(results[4].content).toBe(f.read(path));
    expect(f.read(path)).toContain('revised.');
  });
  it('awaits each edit, rechecks exact permissions and returns compact tool results', async () => {
    const f = fixture();
    const { outcome, results, tools } = await f.run([[
      write('src/a.txt', 'first'), edit('src/a.txt', 'first', 'second'),
      patch('*** Update File: src/a.txt', '*** Move to: b.txt', '@@', '-second', '+third'),
      call('read_file', { path: 'b.txt' }),
    ]]);
    expect(tools).toContain('apply_patch');
    expect(outcome.ok).toBe(true);
    expect(results.map(r => r.status)).toEqual(['APPLIED', 'APPLIED', 'APPLIED', undefined]);
    expect(results[3].content).toBe('third');
    expect(f.read('b.txt')).toBe('third');
    expect(f.exists('src/a.txt')).toBe(false);
    expect(f.requests.filter(r => r.capability === 'filesystem.write').map(r => r.content))
      .toEqual(['first', 'first', 'second', 'second', 'third', 'third']);
    expect(f.requests.filter(r => r.capability === 'filesystem.delete')).toHaveLength(2);
  });

  it('a denied read or delete prevents the entire patch, including new files', async () => {
    for (const capability of ['filesystem.read', 'filesystem.delete']) {
      const f = fixture(r => !r.target.endsWith('/private.txt') || r.capability !== capability);
      f.put('private.txt', 'keep');
      const { outcome, requestsSent } = await f.run([[
        patch('*** Add File: public.txt', '+first', '*** Delete File: private.txt'),
      ]]);
      expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining('TEST_GATE') });
      expect(requestsSent).toBe(1);
      expect(f.events.some(e => e.type === 'denied')).toBe(true);
      expect(f.read('private.txt')).toBe('keep');
      expect(f.exists('public.txt')).toBe(false);
      if (capability === 'filesystem.read') {
        const { results } = await f.run([[
          call('list_files', { directory: '.' }), call('search_files', { directory: '.', query: 'keep' }),
        ]]);
        expect(results[0].files).toEqual([]);
        expect(results[1].matches).toEqual([]);
        expect(f.requests.some(r => r.capability === 'filesystem.delete')).toBe(false);
      }
    }
  });

  it('lost write authority at commit leaves all original bytes intact', async () => {
    let writes = 0;
    const f = fixture(r => r.capability !== 'filesystem.write' || ++writes === 1);
    f.put('a.txt', 'before');
    const { requestsSent, outcome } = await f.run([[edit('a.txt', 'before', 'after')]]);
    expect(outcome).toMatchObject({ ok: false, error: expect.stringContaining('TEST_GATE') });
    expect(requestsSent).toBe(1);
    expect(f.read('a.txt')).toBe('before');
  });

  it('stops at the first denial even if a retry at the same path would later be allowed', async () => {
    let writes = 0;
    const f = fixture(r => r.capability !== 'filesystem.write' || ++writes > 1);
    const retry = write('blocked.txt', 'retry');
    const { requestsSent, outcome } = await f.run([[write('blocked.txt', 'denied'), retry, write('other.txt', 'allowed')], [retry]]);
    expect(outcome).toMatchObject({ ok: false, stopReason: 'error' });
    expect(requestsSent).toBe(1);
    expect(writes).toBe(1);
    expect(f.exists('blocked.txt')).toBe(false);
    expect(f.exists('other.txt')).toBe(false);
  });

  it('cannot clear a malformed, partially parsed, protected or unverified write with later writes', async () => {
    for (const bad of [
      { type: 'function', function: { name: 'write_file', arguments: '{' } },
      call('write_file', { path: 'notes.txt' }), call('edit_file', { path: 'notes.txt', target: 'keep' }),
      patch('*** Add File: notes2.txt', '+valid', '*** Add File: another.txt', 'invalid'),
      patch('*** Add File: ../escape', '+oops'), write('.git/config', 'no'), write('package.json', '{}'),
    ]) {
      const f = fixture();
      f.put('notes.txt', 'keep');
      const { outcome, requestsSent } = await f.run([[bad, write('notes2.txt', 'replace')], [write('notes.txt', 'replace')]]);
      expect(outcome).toMatchObject({ ok: false, stopReason: 'error' });
      expect(requestsSent).toBe(1);
      expect(f.read('notes.txt')).toBe('keep');
      for (const file of ['notes2.txt', 'another.txt', '.git', 'package.json']) expect(f.exists(file)).toBe(false);
    }
  });

  it('allows a bounded stale-anchor repair only when the applied edit changes the failed file', async () => {
    const f = fixture();
    f.put('notes.txt', 'keep');
    const bad = edit('notes.txt', 'stale', 'replace');
    const { outcome } = await f.run([[bad], [write('other.txt', 'allowed'), write('notes.txt', 'keep')]]);
    expect(outcome).toMatchObject({ ok: false, stopReason: 'error', finalMessage: null });
    expect(f.read('other.txt')).toBe('allowed');
    const exhausted = await f.run([[bad], [bad], [bad], [write('notes.txt', 'too late')]]);
    expect(exhausted.outcome).toMatchObject({ ok: false, stopReason: 'budget' });
    expect(exhausted.requestsSent).toBe(3);
    expect(f.read('notes.txt')).toBe('keep');
    const repaired = await f.run([[bad], [bad], [edit('notes.txt', 'keep', 'fixed')]]);
    expect(repaired.outcome.ok).toBe(true);
    expect(f.read('notes.txt')).toBe('fixed');
  });

  it('cancellation during authorization prevents publication and remaining tools', async () => {
    const f = fixture(r => {
      if (r.capability === 'filesystem.write') f.signal.abort();
      return true;
    });
    const { outcome } = await f.run([[write('a.txt', 'one'), write('b.txt', 'two')]]);
    expect(outcome).toMatchObject({ ok: false, stopReason: 'cancelled' });
    expect(f.exists('a.txt')).toBe(false);
    expect(f.requests.some(r => r.target.endsWith('/b.txt'))).toBe(false);
  });

  it('waits for a slow initial baseline without spending a model repair or replacing the worker', async () => {
    const f = fixture();
    f.put('tsconfig.json', '{"compilerOptions":{"strict":true,"types":[],"skipLibCheck":true}}');
    f.put('a.ts', 'export const n = 1;');
    let timer: ReturnType<typeof setTimeout> | undefined;
    const checks = onWarmup(deliver => { timer = setTimeout(deliver, 1_500); });
    try {
      const { outcome, requestsSent, results } = await f.run([[write('a.ts', 'export const n = 2;')]]);
      expect(outcome.ok, outcome.error).toBe(true);
      expect(requestsSent).toBe(2);
      expect(results.map(r => r.status)).toEqual(['APPLIED']);
      expect(checks).toEqual(['warm', 'edit']);
      expect(f.read('a.ts')).toBe('export const n = 2;');
    } finally {
      clearTimeout(timer);
    }
  }, 15_000);

  it('keeps waiting for an active file warmup when another read returns pending', async () => {
    let start: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const checks = onWarmup((deliver, index) => {
      if (index === 1) start = deliver;
      else timer = setTimeout(deliver, 1_500);
    });
    const f = fixture(request => {
      if (request.capability === 'filesystem.write' && start) {
        queueMicrotask(start);
        start = undefined;
      }
      return true;
    });
    f.put('tsconfig.json', '{"compilerOptions":{"types":[],"skipLibCheck":true}}');
    f.put('a.ts', 'export const n = 1;');
    f.put('b.ts', 'export const x = 1;');
    try {
      const { outcome, requestsSent } = await f.run([[
        call('read_file', { path: 'a.ts' }), call('read_file', { path: 'b.ts' }), write('a.ts', 'export const n = 2;'),
      ]]);
      expect(outcome.ok, outcome.error).toBe(true);
      expect(requestsSent).toBe(2);
      expect(checks).toEqual(['warm', 'warm', 'edit']);
      expect(f.read('a.ts')).toBe('export const n = 2;');
    } finally {
      clearTimeout(timer);
    }
  }, 15_000);

  it.each(['cancel', 'idle', 'wall'])('stops during baseline on %s without submitting an edit', async mode => {
    const f = fixture(undefined, { maxWallMs: mode === 'wall' ? 250 : 10_000, maxIdleMs: mode === 'idle' ? 250 : 0 });
    f.put('tsconfig.json', '{}');
    f.put('a.ts', 'export const n = 1;');
    const checks = onWarmup(() => {
      if (mode === 'cancel') setTimeout(() => f.signal.abort(), 40);
    });
    const { outcome, requestsSent } = await f.run([[write('a.ts', 'export const n = 2;')]]);
    expect(outcome).toMatchObject({ ok: false, stopReason: mode === 'cancel' ? 'cancelled' : 'timeout' });
    expect(requestsSent).toBe(1);
    expect(checks).toEqual(['warm']);
    expect(f.read('a.ts')).toBe('export const n = 1;');
  });

  it('rechecks write authority after waiting for the baseline', async () => {
    let resume: () => void;
    let writes = 0;
    const checks = onWarmup(deliver => { resume = deliver; });
    const f = fixture(request => {
      if (request.capability !== 'filesystem.write') return true;
      if (++writes > 1) return false;
      queueMicrotask(() => resume());
      return true;
    });
    f.put('tsconfig.json', '{"compilerOptions":{"types":[],"skipLibCheck":true}}');
    f.put('a.ts', 'export const n = 1;');
    const { outcome, requestsSent } = await f.run([[write('a.ts', 'export const n = 2;')]]);
    expect(outcome).toMatchObject({ ok: false, stopReason: 'error', error: expect.stringContaining('TEST_GATE') });
    expect(requestsSent).toBe(1);
    expect(writes).toBe(2);
    expect(checks).toEqual(['warm']);
    expect(f.read('a.ts')).toBe('export const n = 1;');
  });

  it('keeps a rejected coordinated patch unresolved across independent successful rewrites', async () => {
    const f = fixture();
    f.put('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true } }));
    f.put('a.ts', 'export const n: number = 1;\n');
    f.put('b.txt', 'original\n');
    const proposal = patch('*** Update File: a.ts', '@@', '-export const n: number = 1;', "+export const n: number = 'two';",
      '*** Update File: b.txt', '@@', '-original', '+updated');
    const { outcome, results } = await f.run([
      [proposal], [write('a.ts', 'export const n: number = 2;\n')], [write('b.txt', 'updated\n')],
    ]);
    expect(results.map(r => r.status), outcome.error).toEqual(['REJECTED', 'APPLIED', 'APPLIED']);
    expect(outcome).toMatchObject({ ok: false, stopReason: 'error', finalMessage: null });
    expect(f.events.some(event => event.type === 'message')).toBe(false);
  });

  it('keeps rejection status and authorized diagnostic evidence across repeat failures', async () => {
    const f=fixture();
    const before='export const n = 1;';
    f.put('tsconfig.json',JSON.stringify({compilerOptions:{types:[],strict:true,skipLibCheck:true}}));
    f.put('api.ts',before);
    for (let i=0;i<5;i++) f.put('client'+i+'.ts',"import {n} from './api'; export const x: number = n;");
    const bad=edit('api.ts',before,"export const n = 'one';");
    const fix=edit('api.ts',before,'export const n = 2;');
    const {results,outcome} = await f.run([[bad],[bad],[fix]]);
    expect(results[0]).toMatchObject({status:'REJECTED',diagnostics:expect.any(Array)});
    expect(results[1]).toMatchObject({ok:false,status:'REJECTED',code:'NEW_DIAGNOSTICS',diagnosticsDelta:{unchangedFromToolCall:'0-0'}});
    expect(results[2]).toMatchObject({status:'APPLIED'});
    expect(outcome.ok).toBe(true);
  });

  it('reports only new cross-file diagnostics and accepts a coordinated repair', async () => {
    const f = fixture();
    const before = 'export const n = 1;';
    const after = "export const n = 'one';";
    const client = "import {n} from './api'; export const x: number = n;";
    f.put('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, skipLibCheck: true, target: 'ES2022' } }));
    f.put('api.ts', before + '\n');
    f.put('client.ts', client + '\n');
    f.put('old.ts', 'const preexisting: string = 1;\n');
    const host = await workspaceHost();
    const warm = await host.warmWorkspace(f.root);
    expect(warm).toMatchObject({ status: 'READY', baselineErrors: 1 });

    const bad = edit('api.ts', before, after);
    const fix = patch('*** Update File: api.ts', '@@', '-' + before, '+' + after,
      '*** Update File: client.ts', '@@', '-' + client, '+' + client.replace('number', 'string'));
    const { results, outcome, requestsSent } = await f.run([[bad], [call('read_file', { path: 'api.ts' })], [fix]]);
    expect(requestsSent).toBe(4);
    const [failure, unchanged, success] = results;
    expect(unchanged.content).toBe(before + '\n');
    expect(failure).toMatchObject({ ok: false, code: 'NEW_DIAGNOSTICS', diagnostics: [{ path: 'client.ts', code: 2322 }] });
    expect(failure).not.toHaveProperty('view');
    expect(success).toMatchObject({ ok: true, status: 'APPLIED', language: 'NO_NEW_ERRORS', functionalCorrectness: 'UNVERIFIED' });
    expect(outcome.ok).toBe(true);
    expect(f.read('api.ts')).toBe(after + '\n');
    expect(f.read('client.ts')).toContain('x: string');
  });
});
