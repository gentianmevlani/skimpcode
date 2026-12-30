// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { isLocalFunctionPrompt, isPrivateFunctionDraft, WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { Composer } from '../src/workspace-product/v4/work';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { readDraft, readPromptHistory } from '../src/workspace-product/v4/composer-helpers';

it('previews caller lookup locally and abstains without a workspace host', async () => {
  const client = new WorkspaceHostClient();
  try {
    const invalid = '/callers x=1 @private.ts';
    for (const prompt of ['Who calls double?', '/callers src/price.ts#double', invalid]) {
      expect(client.resolveIntentPreview(prompt)).toMatchObject(prompt === invalid
        ? { ok: false, decision: 'ABSTAIN', code: 'INVALID_CALLER_QUERY' }
        : { ok: true, decision: 'LOCAL_INSPECTION', code: 'ts-callers' });
      const turn = await client.sendMessage({ prompt, proposedEdits: [{ path: 'example.txt', content: 'ignored' }] });
      expect(turn).toMatchObject({ lifecycleState: 'ABSTAINED', localOnly: true, fileRefs: [], checkpoint: null });
      expect(client.getSnapshot().conversations[0].title).not.toContain(prompt);
    }
    expect(client.getSnapshot().repoFiles).not.toContain('example.txt');
  } finally { client.dispose(); }
});

it('keeps a title question private when the workspace host is unavailable', async () => {
  const client = new WorkspaceHostClient();
  const prompt = 'What is Double cents for 41?';
  try {
    expect(client.resolveIntentPreview(prompt)).toMatchObject({ ok: false, code: 'LOCAL_VERIFICATION_REQUIRED' });
    const turn = await client.sendMessage({ prompt });
    expect(turn).toMatchObject({ lifecycleState: 'ABSTAINED', localOnly: true, receiptVerified: false });
    expect(client.getSnapshot().conversations[0].title).not.toContain(prompt);
    const mixed = await client.sendMessage({ prompt, proposedEdits: [{ path: 'example.txt', content: 'ignored' }] });
    expect(mixed).toMatchObject({ lifecycleState: 'ABSTAINED', checkpoint: null });
    expect(client.getSnapshot().repoFiles).not.toContain('example.txt');
  } finally { client.dispose(); }
});

it('keeps local drafts and replies outside Enhance, steering and shared prompt history', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const id = 'workspace.double.1234';
  const title = 'Double cents';
  const conversationId = 'conv_main';
  const projectRoot = '/projects/shop';
  const check = 'is my .env missing anything?';
  const turns = [
    { requestId: 'old-check', prompt: check, assistantText: 'Private report' },
    { requestId: 'legacy', prompt: title + ' x=7', assistantText: '14' },
    { requestId: 'local', prompt: 'Private alias', assistantText: 'Private result', localOnly: true },
    { requestId: 'title-question', prompt: 'What is Double cents for 3?', assistantText: 'Private result 6' },
    { requestId: 'remote', prompt: 'Public', assistantText: 'Public reply' },
    { requestId: 'inactive-title', prompt: 'Calculate Old price for 19', assistantText: 'Private result 38' },
    { requestId: 'callers', prompt: 'Who calls double from src/price.ts?', assistantText: 'Private callers' },
  ];
  const invoke = vi.fn(async ({ type }: { type: string; payload: { prompt?: string; inputs?: Record<string, number> } }) => {
    if (type === 'workspace.getSnapshot') return { snapshot: {
      project: { rootPath: projectRoot },
      activeConversationId: conversationId,
      capabilities: [{ capabilityId: id, key: '@islx/workspace-local:old-key', title, symbol: 'double', typedInputs: [{ name: 'cents' }] }],
      conversations: [
        { conversationId, projectRoot, turns, providerId: 'claude-code' },
        { conversationId: 'pane', projectRoot, providerId: 'claude-code' },
        { conversationId: 'other', projectRoot: '/projects/other', providerId: 'claude-code' },
      ],
    } };
    if (type === 'workspace.enhancePrompt') return { ok: true, text: 'Revised' };
    return { ok: true };
  });
  Object.defineProperty(window, 'islxWorkspace', { value: { schema: 'islx.workspace-bridge/v1', invoke, onEvent: () => () => {} }, configurable: true });
  const client = new WorkspaceHostClient();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await client.ensureInitialized();
    const snap = client.getSnapshot();
    const thread = snap.conversations[0]!;
    expect(thread.turns[0]?.localOnly).toBe(true);
    expect(thread.turns[1]?.localOnly).toBe(true);
    expect(thread.turns[2]?.localOnly).toBe(true);
    expect(thread.turns[3]?.localOnly).toBe(true);
    expect(thread.turns[6]?.localOnly).toBe(true);
    expect(client.resolveIntentPreview(check)).toMatchObject({ ok: true, decision: 'LOCAL_INSPECTION', code: 'env-doctor' });
    expect(client.resolveIntentPreview('What is double(71)?')).toMatchObject({ ok: false, code: 'LOCAL_VERIFICATION_REQUIRED' });
    for (const prompt of ['What is DOUBLE CENTS for 71?', 'Calculate Double cents for cents=42', '/local Missing entry for 7',
      'What is Double cents for unknown?', 'Calculate Double cents then Unapproved fee for 3']) {
      expect(isLocalFunctionPrompt(prompt, snap.capabilities)).toBe(true);
      expect(client.resolveIntentPreview(prompt)).toMatchObject({ ok: false, code: 'LOCAL_VERIFICATION_REQUIRED', capability: null });
    }
    for (const prompt of ['What is this for?', 'What is progress for today?', 'Explain Double cents for 17']) {
      expect(isLocalFunctionPrompt(prompt, snap.capabilities)).toBe(false);
      expect(isPrivateFunctionDraft(prompt, snap.capabilities)).toBe(false);
    }
    expect(isPrivateFunctionDraft('What is Double cents for 41?', [])).toBe(true);
    expect(isLocalFunctionPrompt('What is Double cents for 41?', [])).toBe(false);
    expect(client.resolveIntentPreview('Evaluate Old price for 42')).toMatchObject({ ok: false, code: 'LOCAL_VERIFICATION_REQUIRED' });
    for (const mode of ['steer', 'interrupt'] as const) {
      await expect(client.steerActiveSession(mode, 'Evaluate Old price for 42')).rejects.toThrow();
    }
    const ctx = { client, snap, toast: vi.fn() } as unknown as V4Ctx;
    await act(async () => root.render(createElement(Composer, {
      ctx, thread, modeTitle: 'Work', composerDraft: null, openFile: vi.fn(),
    })));
    const field = host.querySelector('textarea')!;
    const enter = async (value: string) => act(async () => {
      field.focus();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
      field.setSelectionRange(value.length, value.length);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const enhance = () => host.querySelector<HTMLButtonElement>('[data-testid="enhance-prompt-btn"]');
    await enter('Explain /caller');
    expect(host.querySelector('[role=option]')).toBeNull();
    await enter('/caller');
    const callers = host.querySelector<HTMLButtonElement>('[role=option]')!;
    expect(callers.textContent).toContain('src/price.ts#double');
    await act(async () => callers.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(field.value).toBe('/callers ');
    expect(readDraft(conversationId)).toBe('');
    expect(enhance()).toBeNull();
    for (const prefix of ['f', 'fr', 'fro', 'from', 'from src/']) {
      await enter('Who calls double ' + prefix);
      expect(readDraft(conversationId)).toBe('');
      expect(enhance()).toBeNull();
    }
    for (const prompt of ['Who calls double from src/price.ts?', '/callers src/example.com.ts#double', '/callers x=42 @private.ts']) {
      await enter(prompt);
      expect(readDraft(conversationId)).toBe('');
      expect(enhance()).toBeNull();
      await expect(client.enhancePrompt(prompt, { providerId: 'claude-code', modelId: 'auto' })).rejects.toThrow();
      for (const mode of ['queue', 'steer', 'interrupt'] as const) {
        await expect(client.steerActiveSession(mode, prompt)).rejects.toThrow();
      }
      const optimistic = vi.fn();
      const unsubscribe = client.subscribe(() => {
        const pending = client.getSnapshot().conversations[0].turns.at(-1);
        if (pending?.prompt === prompt && pending.lifecycleState === 'RESOLVING') optimistic(pending);
      });
      await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })));
      unsubscribe();
      expect(optimistic).toHaveBeenCalledWith(expect.objectContaining({ providerId: 'local-intelligent', localOnly: true }));
      expect(readPromptHistory()).toEqual([]);
      const sent = invoke.mock.calls.map(([req]) => req).filter(req => req.type === 'workspace.sendMessage').at(-1);
      expect(sent?.payload).toMatchObject({ prompt, fileRefs: [] });
      expect(sent?.payload.inputs).toBeUndefined();
    }
    await enter('inactiveFn(781)');
    expect(readDraft(conversationId)).toBe('');
    expect(enhance()).toBeNull();
    await expect(client.enhancePrompt('inactiveFn(781)', { providerId: 'claude-code', modelId: 'auto' })).rejects.toThrow();
    await enter('Explain /workspace.d');
    expect(host.querySelector('[role=option]')).toBeNull();
    await enter('/workspace.d');
    const option = host.querySelector<HTMLButtonElement>('[role=option]')!;
    expect(option.textContent).toContain('/' + id);
    expect(option.textContent).toContain('cents=');
    await act(async () => option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(field.value).toBe('/' + id + ' ');
    for (const prompt of ['double(302)', 'What is double(301)?', 'DOUBLE(707)', 'outer(double(909))',
      'What is Double cents for 302?', 'Evaluate Double cents for cents=-12', '/local Missing entry for 777',
      'Calculate Double cents for 12 then edit a file', 'What is Old price for 19?',
      'What is Old price for19?', 'Calculate Old price for $19', 'What is Old price for "19"?', 'Evaluate Old price for: 19',
      'double(1 + 2)', '/local unknown(917)', 'is my .env missing anything?', '/ability env-doctor bad=1', 'what dependencies changed?', 'are any secrets exposed?', '/' + id + ' cents=7', 'Explain /workspace.stale cents=7', 'DOUBLE cents cents:7', title + ' {"cents":7}']) {
      await enter(prompt);
      expect(enhance()).toBeNull();
      expect(readDraft(conversationId)).toBe('');
      await expect(client.enhancePrompt(prompt, { providerId: 'claude-code', modelId: 'auto' })).rejects.toThrow();
      await expect(client.steerActiveSession('queue', prompt)).rejects.toThrow();
    }
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })));
    expect(readPromptHistory()).toEqual([]);
    await enter('What is Double cents for 91?');
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })));
    expect(readPromptHistory()).toEqual([]);
    // Only the host still knows an inactive or revoked title.
    const response = { ...thread.turns[4]!, lifecycleState: 'COMPLETED' as const };
    const send = vi.spyOn(client, 'sendMessage')
      .mockResolvedValueOnce({ ...response, localOnly: true })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...response, localOnly: false });
    for (const prompt of ['Expired formula x=731', 'No host response', 'Public message']) {
      await enter(prompt);
      await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true })));
    }
    expect(readPromptHistory()).toEqual(['Public message']);
    send.mockRestore();
    await enter('Explain this function');
    await act(async () => enhance()!.click());
    const model = { providerId: 'claude-code', modelId: 'auto' };
    for (const stale of ['other', 'closed']) {
      await expect(client.enhancePrompt('Private draft', { ...model, conversationId: stale })).rejects.toThrow();
    }
    await client.enhancePrompt('Another pane', {
      ...model, conversationId: 'pane', recent: turns.filter(t => t.requestId !== 'remote')
        .map(t => ({ prompt: t.prompt, reply: t.assistantText, localOnly: t.localOnly })),
    });
    const calls = invoke.mock.calls.map(([req]) => req);
    expect(calls.filter((req) => req.type === 'workspace.steerSession')).toHaveLength(0);
    expect(calls.filter((req) => req.type === 'workspace.enhancePrompt')).toMatchObject([{
      payload: { projectRoot, conversationId, prompt: 'Explain this function', recent: [{ prompt: 'Public', reply: 'Public reply' }] },
    }, {
      payload: { projectRoot, conversationId: 'pane', prompt: 'Another pane', recent: [] },
    }]);
    const named = 'Calculate Byte offset for row=3 and col=5';
    await client.sendMessage({ prompt: named });
    await client.sendMessage({ prompt: named, inputs: { row: 4 } });
    const questions = invoke.mock.calls.map(([req]) => req)
      .filter(req => req.type === 'workspace.sendMessage' && req.payload.prompt === named);
    expect(questions).toHaveLength(2);
    expect(questions[0].payload.inputs).toBeUndefined();
    expect(questions[1].payload.inputs).toEqual({ row: 4 });
    await client.sendMessage({ prompt: 'Double cents cents=17' });
    expect(invoke.mock.calls.map(([req]) => req).filter(req => req.type === 'workspace.sendMessage').at(-1))
      .toMatchObject({ payload: { prompt: 'Double cents cents=17', inputs: { cents: 17 } } });
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem('islx:prompt-history');
    host.remove();
    client.dispose();
    Reflect.deleteProperty(window, 'islxWorkspace');
    vi.unstubAllGlobals();
  }
});
