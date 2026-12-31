// @vitest-environment happy-dom
/* A running turn always shows what is happening: messages sent meanwhile wait in line, steps appear as the agent
 * starts them, and the latest work and the time stay in view. */
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentTurn } from '../shared/agent-runtime/turn.mjs';
import { WorkspaceHostClient, type TurnStepTraceItem } from '../src/workspace-product/workspaceClient';
import { LiveSteps, SkimWork, TurnActivity } from '../src/workspace-product/v4/turn-timeline';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('a message sent while the agent works', () => {
  function client(isWorking: boolean, supportsLiveMidTurnSteer = false) {
    const c = new WorkspaceHostClient();
    const sent: { type: string; payload: Record<string, unknown> }[] = [];
    const inner = c as unknown as Record<string, unknown> & { mergeRemoteSnapshot(raw: unknown): void };
    inner.ensureInitialized = async () => undefined;
    inner.getBridge = () => ({});
    inner.refreshFromBridge = async () => undefined;
    inner.invokeBridge = async (type: string, payload: Record<string, unknown>) => { sent.push({ type, payload }); return { ok: true, snapshot: {} }; };
    inner.mergeRemoteSnapshot({ conversations: [{ conversationId: 'main', isWorking, supportsLiveMidTurnSteer, turns: [] }] });
    return { c, sent };
  }

  it('waits in line instead of starting a turn that hangs and then fails', async () => {
    const { c, sent } = client(true);
    expect(await c.sendMessage({ prompt: 'Write the files', conversationId: 'main' })).toBeNull();
    expect(sent).toMatchObject([{ type: 'workspace.steerSession', payload: { mode: 'queue', prompt: 'Write the files', conversationId: 'main' } }]);
    expect(c.getSnapshot().conversations[0]!.turns).toHaveLength(0);
  });

  it('steers an agent that can listen while it works, as the message box does', async () => {
    const { c, sent } = client(true, true);
    await c.sendMessage({ prompt: 'Write the files', conversationId: 'main' });
    expect(sent[0]).toMatchObject({ type: 'workspace.steerSession', payload: { mode: 'steer' } });
  });

  it('starts a turn as before when nothing runs, or when it is more than words', async () => {
    const idle = client(false);
    await idle.c.sendMessage({ prompt: 'Write the files', conversationId: 'main' });
    expect(idle.sent[0]!.type).toBe('workspace.sendMessage');
    const save = client(true);
    await save.c.sendMessage({ prompt: 'Save', conversationId: 'main', manualEdit: true, proposedEdits: [{ path: 'a.ts', content: '' }] });
    expect(save.sent[0]!.type).toBe('workspace.sendMessage');
  });

  it('says so when it could not be queued', async () => {
    const { c } = client(true);
    (c as unknown as Record<string, unknown>).invokeBridge = async () => ({ ok: false, reason: 'Restore this conversation before steering it.' });
    await expect(c.sendMessage({ prompt: 'Hi', conversationId: 'main' })).rejects.toThrow('Restore this conversation');
  });
});

describe('a step the agent is still writing', () => {
  const event = (event: object) => JSON.stringify({ type: 'stream_event', event });

  it('is announced at once, then with its file, and counted only when it runs', () => {
    const started: object[] = [];
    const turn = agentTurn({ agent: 'claude', cwd: '/repo', onStart: (s) => started.push(s) });
    turn.line(event({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'e1', name: 'Write' } }));
    turn.line(event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"file_path":"/repo/src/a' } }));
    turn.line(event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '.ts","content":"x' } }));
    turn.line(event({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'yz' } }));
    expect(started).toEqual([
      { id: 'e1', name: 'Write', target: '', done: false, ok: true },
      { id: 'e1', name: 'Write', target: 'src/a.ts', done: false, ok: true },
    ]);
    expect(turn.turn.steps).toBe(0);
  });

  it('keeps a Codex progress note apart from its private reasoning', () => {
    const notes: string[] = [], thoughts: string[] = [];
    const turn = agentTurn({ agent: 'codex', onNote: (n) => notes.push(n), onThinking: (t) => thoughts.push(t) });
    turn.line(JSON.stringify({ type: 'item.completed', item: { id: 'a', type: 'agent_message', phase: 'commentary', text: 'The test fails on dates.' } }));
    turn.line(JSON.stringify({ type: 'item.completed', item: { id: 'b', type: 'reasoning', text: 'private' } }));
    expect([notes, thoughts]).toEqual([['The test fails on dates.'], ['private']]);
  });
});

describe('the chat while the agent works', () => {
  const step = (id: string, label: string, extra: Partial<TurnStepTraceItem> = {}): TurnStepTraceItem => ({ id, kind: 'tool', label, detail: 'Done', ok: true, at: 0, ...extra });
  async function draw(node: React.ReactNode) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('React', React);
    const host = document.createElement('div');
    await act(async () => { createRoot(host).render(node); });
    return host;
  }

  it('lists the latest few steps in plain words, never private thoughts or output', async () => {
    const host = await draw(createElement(LiveSteps, { steps: [
      step('0', 'Read(src/old.ts)'),
      step('1', 'Read(src/cart.ts)', { output: 'secret output' }),
      step('2', 'Thought(secret thought)'),
      step('note_3', 'Thought(Totals ignore the discount.)'),
      step('4', 'Edit(src/total.ts)', { ok: false, detail: 'Failed' }),
      step('5', 'Bash(pnpm test)', { detail: 'Running', ok: undefined }),
    ] }));
    const lines = [...host.querySelectorAll('li')].map((li) => li.textContent);
    expect(lines).toEqual(['Read cart.ts', 'Totals ignore the discount.', 'Edited total.ts · failed', 'Running tests']);
    expect(host.textContent).not.toContain('secret');
    expect(host.querySelector('li:last-child')!.hasAttribute('data-running')).toBe(true);
  });

  it('shows Skim thinking and working in the reply, newest last, without its internal routing', async () => {
    const many = Array.from({ length: 9 }, (_, i) => step(`r${i}`, `Read(src/f${i}.ts)`));
    const host = await draw(createElement(SkimWork, { working: true, steps: [
      step('lane', 'Skimmer(Claude Code)'), step('m', 'Model(Claude Haiku)'), ...many,
      step('e', 'Edit(src/total.ts)', { diff: '-a\n+b' }),
      step('t', 'Thought(The discount is applied twice)', { detail: 'Running', ok: undefined }),
    ] }));
    expect(host.textContent).not.toMatch(/Claude|route/i);
    expect(host.querySelector('.step-thought')!.textContent).toBe('The discount is applied twice');
    expect(host.querySelector('[data-testid="step-diff"]')).not.toBeNull();
    expect(host.textContent).not.toContain('f0.ts');
    await act(async () => { host.querySelector('button')!.click(); });
    expect(host.textContent).toContain('f0.ts');
  });

  it('folds that work into one line, with its edits, when Skim is done', async () => {
    const host = await draw(createElement(SkimWork, { working: false, steps: [
      step('r', 'Read(src/a.ts)', { durationMs: 2000 }), step('e', 'Edit(src/total.ts)', { diff: '-a\n+b' }),
    ] }));
    expect(host.querySelector('.turn-activity summary')!.textContent).toBe('Worked for 2sread 1 file');
    expect(host.querySelector('.diff-stats')!.textContent).toBe('+1 −1');
  });

  it('shows how long a turn has run once it takes a while, outside what a screen reader repeats', async () => {
    const props = { steps: [], working: true, writing: false, stopped: false, expanded: false, toggle: () => {}, panelId: 'p' };
    const fresh = await draw(createElement(TurnActivity, { ...props, since: new Date().toISOString() }));
    expect(fresh.querySelector('.activity-time')).toBeNull();
    const long = await draw(createElement(TurnActivity, { ...props, since: new Date(Date.now() - 75_000).toISOString() }));
    expect(long.querySelector('.activity-time')!.textContent).toBe('1m 15s');
    expect(long.querySelector('[role=status]')!.textContent).toBe('Thinking');
  });
});
