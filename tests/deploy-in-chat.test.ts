// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { DeployPanel } from '../src/workspace-product/v4/modes/Deploy';
import { asksToDeploy } from '../src/workspace-product/v4/deploy-offer';
import { Composer } from '../src/workspace-product/v4/work';
import type { V4Ctx } from '../src/workspace-product/v4/model';

it('knows when someone wants their app online', () => {
  for (const said of ['deploy this', 'Can you put it online?', 'lets ship it to production', 'how do I host my app', 'publish the site', 'I want this to go live', 'redeploy please']) expect(asksToDeploy(said), said).toBe(true);
  for (const said of ['', 'fix the header', 'Do not deploy it yourself.', "don't deploy yet", 'add a live chat', 'ship the invoice form', 'the host name is wrong']) expect(asksToDeploy(said), said).toBe(false);
});

it('offers to put the project online beside the chat, and says no more once closed', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const current = { conversationId: 'c1', sessionId: 's1', modelConfig: { providerId: 'claude-code', modelId: 'auto' }, turns: [] };
  Object.defineProperty(window, 'islxWorkspace', { configurable: true, value: {
    schema: 'islx.workspace-bridge/v1', onEvent: () => () => {},
    invoke: vi.fn(async ({ type }) => (type === 'workspace.getSnapshot' ? { snapshot: { conversations: [current] } } : { ok: true })),
  } });
  const railway = vi.fn(async () => ({ installed: true, needs: { database: false, settings: [] }, workspaces: [{ id: 'w', name: 'Me' }] }));
  Object.defineProperty(window, 'islx', { configurable: true, value: { providerKeys: async () => ({}), railway } });
  const client = new WorkspaceHostClient();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const openTool = vi.fn();
  const offer = () => host.querySelector('[data-testid="deploy-offer"]');
  try {
    await client.ensureInitialized();
    const snap = client.getSnapshot();
    const ctx = { client, snap: { ...snap, project: { ...snap.project, name: 'shop', repoPath: '/tmp/shop' } }, toast: vi.fn(), draft: vi.fn() } as unknown as V4Ctx;
    await act(async () => root.render(createElement(Composer, { ctx, thread: snap.conversations[0], modeTitle: 'Work', composerDraft: null, openFile: vi.fn(), openTool })));
    const type = (words: string) => act(async () => {
      const box = host.querySelector<HTMLTextAreaElement>('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, words);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await type('fix the header');
    expect(offer()).toBeNull();
    await type('deploy it');
    await act(async () => { offer()!.querySelector<HTMLButtonElement>('[data-testid="deploy-open"]')!.click(); });
    expect(openTool).toHaveBeenCalledWith('deploy');
    expect(offer()).toBeNull();
    await type('ok now deploy it again');
    await act(async () => { offer()!.querySelector<HTMLButtonElement>('[aria-label="Not now"]')!.click(); });
    expect(offer()).toBeNull();
    expect(openTool).toHaveBeenCalledTimes(1);
    // What opens: the same page that used to sit in Tools.
    await act(async () => { root.render(createElement(DeployPanel, { ctx })); });
    expect(host.querySelector('[data-testid="deploy-go"]')?.textContent).toBe('Put it online');
    expect(railway).toHaveBeenCalledTimes(1); // looked, and sent nothing
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.dispose();
    Reflect.deleteProperty(window, 'islxWorkspace');
    Reflect.deleteProperty(window, 'islx');
    vi.unstubAllGlobals();
  }
});
