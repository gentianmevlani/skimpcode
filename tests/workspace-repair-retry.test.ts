// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { Composer } from '../src/workspace-product/v4/work';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { readPromptHistory } from '../src/workspace-product/v4/composer-helpers';

const failed = {
  turnId: 'failed', requestId: 'request', providerId: 'codex', prompt: 'Fix @main.ts\n  Keep formatting.',
  code: 'REPAIR_LIMIT', status: 'UNVERIFIED', lifecycleState: 'FAILED', completedAt: '2026-01-01',
};
const conversationId = 'repair';
const thread = { conversationId, sessionId: 'session', modelConfig: { providerId: 'codex', modelId: 'auto' }, turns: [failed] };

async function mount(patch = {}) {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let current = { ...thread, ...patch };
  const invoke = vi.fn(async ({ type }) => type === 'workspace.getSnapshot'
    ? { snapshot: { conversations: [current] } } : { ok: true });
  Object.defineProperty(window, 'islxWorkspace', {
    value: { schema: 'islx.workspace-bridge/v1', invoke, onEvent: () => () => {} }, configurable: true,
  });
  const client = new WorkspaceHostClient();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    client.dispose();
    Reflect.deleteProperty(window, 'islxWorkspace');
    sessionStorage.clear();
    localStorage.clear();
    vi.unstubAllGlobals();
  });
  await client.ensureInitialized();
  const snap = client.getSnapshot();
  const ctx = { client, snap, toast: vi.fn() } as unknown as V4Ctx;
  await act(async () => root.render(createElement(Composer, {
    ctx, thread: snap.conversations[0], modeTitle: 'Work', composerDraft: null, openFile: vi.fn(),
  })));
  invoke.mockClear();
  return {
    host, client, invoke, field: host.querySelector('textarea')!,
    restore: () => host.querySelector<HTMLButtonElement>('.limit-switch button'),
    change: (patch: object) => { current = { ...current, ...patch }; },
  };
}

it('restores the exact failed prompt and waits for a separate user send, even with Auto', async () => {
  const { host, client, field, restore, invoke } = await mount();
  expect(host.textContent).toContain('Auto may move up one model with the same provider');
  await act(async () => restore()!.click());
  expect(field.value).toBe(failed.prompt);
  expect(restore()).toBeNull();
  expect(readPromptHistory()).toEqual([]);
  expect(invoke.mock.calls.map(([req]) => req.type)).toEqual(['workspace.getSnapshot']);
  const send = vi.spyOn(client, 'sendMessage').mockResolvedValue(null);
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })); });
  expect(send).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledWith({ conversationId, prompt: failed.prompt });
});

it('keeps a pinned model pinned and shows no escalation hint', async () => {
  const { host, restore } = await mount({ modelConfig: { ...thread.modelConfig, modelId: 'gpt-5.4' } });
  expect(restore()).toBeTruthy();
  expect(host.textContent).toContain('stays pinned');
});

it('preserves a draft typed while the snapshot refresh is pending', async () => {
  const { client, field, restore } = await mount();
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(client, 'refreshFromBridge').mockImplementationOnce(async () => {
    await pending;
    return client.getSnapshot();
  });
  await act(async () => restore()!.click());
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'My new draft');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => release());
  expect(field.value).toBe('My new draft');
  expect(restore()).toBeNull();
});

it.each([
  { code: 'PROVIDER_FAILED', assistantText: 'REPAIR_LIMIT' }, { localOnly: true }, { completedAt: null },
  { lifecycleState: 'COMPLETED' }, { providerId: 'claude-code' }, { prompt: '/workspace.private x=1' },
])('ignores ineligible turns %o', async patch => {
  const { restore } = await mount({ turns: [{ ...failed, ...patch }] });
  expect(restore()).toBeNull();
});

it.each([
  { isWorking: true }, { pendingQueue: [{ prompt: 'later' }] }, { providerId: 'claude-code' },
  { checkoutPath: '/other' }, { modelId: 'gpt-5.4' },
  { sessionId: 'different' }, { turns: [{ ...failed, requestId: 'new' }] }, { turns: [{ ...failed, prompt: 'changed' }] },
])('rechecks the snapshot before restoring when the chat changed %o', async patch => {
  const { field, restore, change, invoke } = await mount();
  change(patch);
  await act(async () => restore()!.click());
  expect(field.value).toBe('');
  expect(invoke.mock.calls.map(([req]) => req.type)).toEqual(['workspace.getSnapshot']);
});
