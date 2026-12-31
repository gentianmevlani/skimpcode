// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspaceHostClient, type WorkspaceStreamEventEnvelope } from '../src/workspace-product/workspaceClient';
import { TokenCount } from '../src/workspace-product/v4/usage-meter';

let seq = 0;
const ev = (type: string, payload: Record<string, unknown>, requestId: string | null = 'req_q'): WorkspaceStreamEventEnvelope =>
  ({ contractVersion: 'v1', epoch: 'e', seq: ++seq, eventId: `ev${seq}`, type, requestId, conversationId: 'conv_main', payload }) as unknown as WorkspaceStreamEventEnvelope;

it('keeps the queue current, names a host-started turn, and shows steps that finish as they start', () => {
  const client = new WorkspaceHostClient();
  const apply = (batch: WorkspaceStreamEventEnvelope[]) => (client as unknown as { applyStreamBatch(b: WorkspaceStreamEventEnvelope[]): void }).applyStreamBatch(batch);
  const conv = () => client.getSnapshot().conversations.find((c) => c.conversationId === 'conv_main')!;
  const item = { queueId: 'q_1', prompt: 'Then fix it.', queuedAt: '2026-12-07T00:00:00Z' };

  apply([ev('session_updated', { action: 'queued', session: { pendingQueue: [item] } }, null)]);
  expect(conv().pendingQueue).toEqual([item]);

  apply([
    ev('session_updated', { action: 'dequeued', session: { pendingQueue: [] } }, null),
    ev('request_lifecycle', { state: 'RESOLVING', prompt: 'Then fix it.' }),
    ev('model_output', { delta: 'Looking.\n\n' }),
    ev('tool_completion', { toolId: 'th_1', toolName: 'Thought', target: 'Read the test first.', at: 10, ok: true, output: 'Read the test first. Then fix.' }),
    ev('tool_activity', { toolId: 'cmd_1', toolName: 'Bash', target: 'npm test', at: 10 }),
    ev('tool_completion', { toolId: 'cmd_1', ok: false, summary: 'Exit 1', output: '1 failing', durationMs: 1200 }),
    ev('tool_completion', { toolId: 'unknown', ok: true }),
  ]);
  const turn = conv().turns.find((t) => t.requestId === 'req_q')!;
  expect(conv().pendingQueue).toEqual([]);
  expect(turn.prompt).toBe('Then fix it.');
  expect(turn.steps.map(({ id, label, at, ok, detail, output }) => ({ id, label, at, ok, detail, output }))).toEqual([
    { id: 'th_1', label: 'Thought(Read the test first.)', at: 10, ok: true, detail: 'Done', output: 'Read the test first. Then fix.' },
    { id: 'cmd_1', label: 'Bash(npm test)', at: 10, ok: false, detail: 'Exit 1', output: '1 failing' },
  ]);
});

it('renames a finished step when the host corrects it', () => {
  const client = new WorkspaceHostClient();
  const apply = (batch: WorkspaceStreamEventEnvelope[]) => (client as unknown as { applyStreamBatch(b: WorkspaceStreamEventEnvelope[]): void }).applyStreamBatch(batch);
  apply([
    ev('request_lifecycle', { state: 'RESOLVING', prompt: 'Add a spinner.' }),
    ev('tool_completion', { toolId: 'm_1', toolName: 'Model', target: 'GPT-6.1 Terra · ordinary edit', at: 0, ok: true }),
    ev('tool_completion', { toolId: 'm_1', toolName: 'Model', target: 'GPT-6-Luna · corrected', at: 0, ok: true }),
  ]);
  const turn = client.getSnapshot().conversations.find((c) => c.conversationId === 'conv_main')!.turns.find((t) => t.requestId === 'req_q')!;
  expect(turn.steps.map((s) => s.label)).toEqual(['Model(GPT-6-Luna · corrected)']);
});

it('keeps one step for a thought that grows, and gives it its final words', () => {
  const client = new WorkspaceHostClient();
  const apply = (batch: WorkspaceStreamEventEnvelope[]) => (client as unknown as { applyStreamBatch(b: WorkspaceStreamEventEnvelope[]): void }).applyStreamBatch(batch);
  const steps = () => client.getSnapshot().conversations.find((c) => c.conversationId === 'conv_main')!.turns.find((t) => t.requestId === 'req_q')!.steps;
  apply([
    ev('request_lifecycle', { state: 'RESOLVING', prompt: 'Add a spinner.' }),
    ev('tool_activity', { toolId: 'th', toolName: 'Thought', target: 'The spinner', at: 0 }),
    ev('tool_activity', { toolId: 'th', toolName: 'Thought', target: 'The spinner goes (I think) in', at: 0 }),
  ]);
  expect(steps()).toMatchObject([{ label: 'Thought(The spinner goes (I think) in)', detail: 'Running' }]);
  apply([ev('tool_completion', { toolId: 'th', toolName: 'Thought', target: 'The spinner goes in the button.', at: 0, ok: true })]);
  expect(steps()).toMatchObject([{ label: 'Thought(The spinner goes in the button.)', ok: true }]);
});

it("carries a turn's cached tokens to its footer as a share", async () => {
  type Norm = { normalizeTurn(t: Record<string, unknown>, c: string, a: Map<string, never>, b: Map<string, never>, p: never[]): { capital: { meteredTokens: number; cachedTokens?: number } | null } };
  const turn = (new WorkspaceHostClient() as unknown as Norm).normalizeTurn(
    { requestId: 'req_1', lifecycleState: 'COMPLETED', executionPath: 'PERSISTENT_CODING', tokensUsed: 1848333, cachedTokens: 1803008, capital: { kind: 'model_assisted', tokensUsed: 1848333, cachedTokens: 1803008 } },
    'conv_main', new Map(), new Map(), [],
  );
  expect(turn.capital).toMatchObject({ meteredTokens: 1848333, cachedTokens: 1803008 });

  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(TokenCount, { metered: 1848333, cached: 1803008 })); });
    expect(host.textContent).toBe('· 1,848,333 tokens · 98% cached');
    await act(async () => { root.render(createElement(TokenCount, { metered: 1200, cached: 0 })); });
    expect(host.textContent).toBe('· 1,200 tokens');
  } finally {
    await act(() => root.render(null));
    host.remove();
    vi.unstubAllGlobals();
  }
});
