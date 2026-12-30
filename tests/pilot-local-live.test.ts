import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));

const { acpBrain, agyAcpModelId, warmClaudeBrain } = await import('../electron/pilot-local-live');

/** A fake child process whose stdout replies to each stdin line via `reply`. */
function fakeChild(reply: (line: string, out: (text: string) => void) => void) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null as number | null,
    kill: vi.fn(() => { child.exitCode = 0; child.emit('close'); }) });
  let buf = '';
  child.stdin.on('data', (b: Buffer) => { buf += b.toString(); let nl; while ((nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); reply(line, (t) => child.stdout.write(t + '\n')); } });
  return child;
}

describe('subscription models that see the screen', () => {
  it('keeps one Claude process for a whole request', async () => {
    const children: ReturnType<typeof fakeChild>[] = [];
    const spawnFn = vi.fn(() => {
      const c = fakeChild((line, out) => {
        const msg = JSON.parse(line);
        expect(msg.message.content[0]).toMatchObject({ type: 'image', source: { media_type: 'image/jpeg', data: 'AAA' } });
        out(JSON.stringify({ type: 'result', result: 'answer ' + children.length }));
      });
      children.push(c);
      return c as never;
    });
    const brain = warmClaudeBrain('/tmp/x', spawnFn, '/bin/claude');
    const sig = new AbortController().signal;
    expect(await brain('AAA', 'one', sig)).toBe('answer 1');
    expect(await brain('AAA', 'two', sig)).toBe('answer 1');
    expect(spawnFn).toHaveBeenCalledTimes(1);
    brain.reset!();
    expect(await brain('AAA', 'three', sig)).toBe('answer 2');
    expect(spawnFn).toHaveBeenCalledTimes(2);
    brain.close!();
  });

  it('talks ACP to Antigravity, sends the frame as an image, and allows no tools', async () => {
    const sent: { method?: string; params?: { prompt?: unknown[] }; result?: unknown; error?: unknown }[] = [];
    const spawnFn = vi.fn(() => fakeChild((line, out) => {
      const msg = JSON.parse(line);
      sent.push(msg);
      if (msg.method === 'initialize') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } }));
      if (msg.method === 'session/new') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }));
      if (msg.method === 'session/prompt') {
        out(JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: {} }));
        out(JSON.stringify({ jsonrpc: '2.0', id: 98, method: 'fs/read_text_file', params: {} }));
        out(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"say":' } } } }));
        out(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '"hi","done":true}' } } } }));
        out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
      }
    }) as never);
    const brain = acpBrain('/bin/agy', ['acp'], '/tmp/x', 'Antigravity', spawnFn);
    expect(await brain('BBB', 'look', new AbortController().signal)).toBe('{"say":"hi","done":true}');
    const prompt = sent.find((m) => m.method === 'session/prompt')!;
    expect(prompt.params!.prompt![0]).toEqual({ type: 'image', mimeType: 'image/jpeg', data: 'BBB' });
    expect(sent).toContainEqual(expect.objectContaining({ id: 99, result: { outcome: { outcome: 'cancelled' } } }));
    expect(sent).toContainEqual(expect.objectContaining({ id: 98, error: expect.anything() }));
    brain.close!();
  });

  it('starts Antigravity ahead of the first prompt when warmed, once, and the prompt uses that process', async () => {
    const sent: string[] = [];
    const spawnFn = vi.fn(() => fakeChild((line, out) => {
      const msg = JSON.parse(line);
      sent.push(msg.method);
      if (msg.method === 'initialize') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } }));
      if (msg.method === 'session/new') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's1' } }));
      if (msg.method === 'session/prompt') {
        out(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } } }));
        out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
      }
    }) as never);
    const brain = acpBrain('/bin/agy', ['acp'], '/tmp/x', 'Antigravity', spawnFn);
    brain.warm!();
    brain.warm!();
    expect(spawnFn).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['initialize']);
    expect(await brain('AAA', 'go', new AbortController().signal)).toBe('ok');
    expect(spawnFn).toHaveBeenCalledTimes(1);
    brain.close!();
    expect(() => acpBrain(null, ['acp'], '/tmp/x', 'Antigravity', spawnFn).warm!()).not.toThrow();
  });

  it('selects Gemini 4 Neon via ACP session/set_model with configured effort', async () => {
    expect(agyAcpModelId(undefined, 'medium')).toBe('gemini-4-neon-medium');
    expect(agyAcpModelId('gemini-4-neon', 'high')).toBe('gemini-4-neon-high');
    expect(agyAcpModelId('gemini-4-carbon', 'xhigh')).toBe('gemini-4-carbon-high');
    expect(agyAcpModelId('gemini-pro-orchestrator-neon', 'high')).toBe('gemini-pro-orchestrator-neon');

    const sent: { method?: string; params?: Record<string, unknown> }[] = [];
    const spawnFn = vi.fn(() => fakeChild((line, out) => {
      const msg = JSON.parse(line);
      sent.push(msg);
      if (msg.method === 'initialize') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } }));
      if (msg.method === 'session/new') {
        out(JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            sessionId: 's-neon',
            models: {
              currentModelId: 'gemini-4-carbon-low',
              availableModels: [{ modelId: 'gemini-4-neon-medium' }, { modelId: 'gemini-4-carbon-low' }],
            },
          },
        }));
      }
      if (msg.method === 'session/set_model') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
      if (msg.method === 'session/prompt') {
        out(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"say":"ok","done":true}' } } } }));
        out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
      }
    }) as never);
    const brain = acpBrain('/bin/agy', ['acp'], '/tmp/x', 'Antigravity', spawnFn, 'gemini-4-neon-medium');
    expect(await brain('BBB', 'click', new AbortController().signal)).toBe('{"say":"ok","done":true}');
    expect(sent).toContainEqual(expect.objectContaining({
      method: 'session/set_model',
      params: { sessionId: 's-neon', modelId: 'gemini-4-neon-medium' },
    }));
    brain.close!();
  });

  it('surfaces a streamed Antigravity credit warning for failover without misreading quoted screen text', async () => {
    const warning = 'Your AI credits balance is too low to continue.';
    let chunks = ['\n⚠ Your AI credits ', 'balance is too low to continue.\n'];
    const spawnFn = vi.fn(() => fakeChild((line, out) => {
      const { method, id } = JSON.parse(line);
      if (method === 'initialize') out(JSON.stringify({ id, result: { agentCapabilities: { promptCapabilities: { image: true } } } }));
      if (method === 'session/new') out(JSON.stringify({ id, result: { sessionId: 's1' } }));
      if (method === 'session/prompt') {
        for (const text of chunks) {
          out(JSON.stringify({ method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } }));
        }
        out(JSON.stringify({ id, result: { stopReason: 'end_turn' } }));
      }
    }) as never);
    const brain = acpBrain('/bin/agy', ['acp'], '/tmp/x', 'Antigravity', spawnFn);
    const signal = new AbortController().signal;
    try {
      await expect(brain('BBB', 'look', signal)).rejects.toThrow(warning);
      chunks = ['\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. ', 'Resets in 49h39m49s.\n'];
      await expect(brain('BBB', 'look', signal)).rejects.toThrow(/quota reached.*49h39m49s/);
      chunks = [JSON.stringify({ status: 'done', summary: warning })];
      await expect(brain('BBB', 'read the warning', signal)).resolves.toBe(chunks[0]);
    } finally {
      brain.close!();
    }
  });

  it('passes --no-session-persistence and sends earlier changed frames oldest-first to warmClaudeBrain and acpBrain, cleaning up ephemeral ACP sessions', async () => {
    const claudeCalls: Array<{ args: readonly string[]; images: string[] }> = [];
    const claudeSpawn = vi.fn((_bin: string, args: readonly string[]) => fakeChild((line, out) => {
      const msg = JSON.parse(line);
      const images = msg.message.content.filter((c: { type: string }) => c.type === 'image').map((c: { source: { data: string } }) => c.source.data);
      claudeCalls.push({ args, images });
      out(JSON.stringify({ type: 'result', result: 'ok' }));
    }) as never);
    const cb = warmClaudeBrain('/tmp/x', claudeSpawn, '/bin/claude');
    expect(await cb('NEW', 'look', new AbortController().signal, ['OLD1', 'OLD2'])).toBe('ok');
    expect(claudeCalls[0]!.args).toContain('--no-session-persistence');
    expect(claudeCalls[0]!.images).toEqual(['OLD1', 'OLD2', 'NEW']);
    cb.close!();

    const cleaned: string[] = [];
    const acpImages: string[][] = [];
    let sessionCount = 0;
    const acpSpawn = vi.fn(() => fakeChild((line, out) => {
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } }));
      if (msg.method === 'session/new') out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { sessionId: `sess-${++sessionCount}` } }));
      if (msg.method === 'session/prompt') {
        acpImages.push(msg.params.prompt.filter((p: { type: string }) => p.type === 'image').map((p: { data: string }) => p.data));
        out(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '{"say":"ok","done":true}' } } } }));
        out(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }));
      }
    }) as never);
    const ab = acpBrain('/bin/agy', ['acp'], '/tmp/x', 'Antigravity', acpSpawn, null, (id) => cleaned.push(id));
    expect(await ab('F3', 'look', new AbortController().signal, ['F1', 'F2'])).toBe('{"say":"ok","done":true}');
    expect(acpImages).toEqual([['F1', 'F2', 'F3']]);
    ab.reset!();
    expect(cleaned).toEqual(['sess-1']);
    expect(await ab('F4', 'again', new AbortController().signal)).toBe('{"say":"ok","done":true}');
    ab.close!();
    expect(cleaned).toEqual(['sess-1', 'sess-2']);
  });

});
