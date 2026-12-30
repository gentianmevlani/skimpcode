import { describe, expect, it } from 'vitest';
import { readOpenRouterStream } from './openrouter.js';

function sse(parts: string[]): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) {
      for (const p of parts) c.enqueue(enc.encode(p));
      c.close();
    },
  });
}

const line = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;

describe('readOpenRouterStream', () => {
  it('streams text deltas and joins them, even when a line is split across chunks', async () => {
    const deltas: string[] = [];
    const full = line({ id: 'gen-1', choices: [{ delta: { content: 'Hel' } }] }) + line({ choices: [{ delta: { content: 'lo' } }] });
    const res = await readOpenRouterStream(
      sse([': OPENROUTER PROCESSING\n\n', full.slice(0, 30), full.slice(30), line({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } }), 'data: [DONE]\n\n']),
      (t) => deltas.push(t),
    );
    expect(deltas).toEqual(['Hel', 'lo']);
    expect(res.id).toBe('gen-1');
    expect(res.choices?.[0]?.message?.content).toBe('Hello');
    expect(res.choices?.[0]?.message?.tool_calls).toBeUndefined();
    expect(res.usage).toEqual({ prompt_tokens: 5, completion_tokens: 2 });
  });

  it('assembles parallel tool calls from indexed fragments', async () => {
    const res = await readOpenRouterStream(
      sse([
        line({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'a', function: { name: 'read_file', arguments: '{"pa' } }] } }] }),
        line({ choices: [{ delta: { tool_calls: [{ index: 1, id: 'b', function: { name: 'list_files', arguments: '{}' } }] } }] }),
        line({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":"x"}' } }] } }] }),
        'data: [DONE]\n\n',
      ]),
      () => {},
    );
    expect(res.choices?.[0]?.message?.tool_calls).toEqual([
      { id: 'a', type: 'function', function: { name: 'read_file', arguments: '{"path":"x"}' } },
      { id: 'b', type: 'function', function: { name: 'list_files', arguments: '{}' } },
    ]);
  });

  it('throws on a mid-stream error and returns no choices for an empty stream', async () => {
    await expect(readOpenRouterStream(sse([line({ error: { message: 'rate limited' } })]), () => {})).rejects.toThrow('rate limited');
    expect((await readOpenRouterStream(sse(['data: [DONE]\n\n']), () => {})).choices).toEqual([]);
  });
});
