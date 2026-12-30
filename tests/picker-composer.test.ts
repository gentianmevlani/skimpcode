// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { Composer } from '../src/workspace-product/v4/work';
import type { V4Ctx } from '../src/workspace-product/v4/model';


it('gates Claude Fable models by plan and extra-usage status, and supports keyboard nav', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const runCase = async (agent: Record<string, unknown>) => {
    const current = { conversationId: 'c1', sessionId: 's1', modelConfig: { providerId: 'claude-code', modelId: 'auto' }, turns: [] };
    Object.defineProperty(window, 'islxWorkspace', {
      configurable: true,
      value: {
        schema: 'islx.workspace-bridge/v1',
        invoke: vi.fn(async ({ type }) => (type === 'workspace.getSnapshot' ? { snapshot: { conversations: [current] } } : { ok: true })),
        onEvent: () => () => {},
      },
    });
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        providerKeys: async () => ({}),
        agentAccounts: async () => [agent],
        localModels: async () => [],
        servingModels: async () => [],
      },
    });
    const client = new WorkspaceHostClient();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await client.ensureInitialized();
      const snap = client.getSnapshot();
      const ctx = { client, snap, toast: vi.fn(), openSettings: vi.fn() } as unknown as V4Ctx;
      await act(async () => root.render(createElement(Composer, {
        ctx, thread: snap.conversations[0], modeTitle: 'Workspace', composerDraft: null, openFile: vi.fn(),
      })));
      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Model"]')!;
      await act(async () => trigger.click());
      const rows = [...host.querySelectorAll<HTMLButtonElement>('button[role="option"]')];
      const fable = rows.find((r) => r.textContent?.includes('Fable 5.2'))!;
      const sonnet = rows.find((r) => r.textContent?.includes('Sonnet 5.6'))!;
      const result = { fableDisabled: fable.disabled, fableText: fable.textContent ?? '', sonnetDisabled: sonnet.disabled };
      if (fable.disabled) {
        // Auto -> Opus 5.6 -> Sonnet 5.6 -> skips disabled Fable 5.2 -> Haiku 5.5
        for (let i = 0; i < 3; i++) {
          await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown' })); });
        }
        const highlighted = host.querySelector<HTMLButtonElement>('button[role="option"][data-highlighted="true"]');
        expect(highlighted?.textContent).toContain('Haiku 5.5');
      }
      return result;
    } finally {
      await act(async () => root.unmount());
      host.remove();
      client.dispose();
      Reflect.deleteProperty(window, 'islxWorkspace');
      Reflect.deleteProperty(window, 'islx');
    }
  };
  try {
    expect(await runCase({ id: 'claude-code', signedIn: true, installed: true, plan: 'pro', extraUsage: false, method: 'claude.ai' }))
      .toMatchObject({ fableDisabled: true, sonnetDisabled: false });
    const proExtra = await runCase({ id: 'claude-code', signedIn: true, installed: true, plan: 'pro', extraUsage: true, method: 'claude.ai' });
    expect(proExtra.fableDisabled).toBe(false);
    expect(proExtra.fableText).toContain('extra usage');
    expect((await runCase({ id: 'claude-code', signedIn: true, installed: true, plan: 'max', extraUsage: false, method: 'claude.ai' })).fableDisabled).toBe(false);
    expect((await runCase({ id: 'claude-code', signedIn: true, installed: true, plan: 'pro', extraUsage: false, method: 'apiKey' })).fableDisabled).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps the composer mounted as the initial project and its branch become available', async () => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('islx', {
    providerKeys: async () => ({}), gitSwitch: vi.fn(),
    gitBranches: async () => ({ current: 'main', local: ['main', 'feature'], remote: [] }),
  });
  const client = new WorkspaceHostClient();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const render = async (repoPath: string) => {
    const snap = client.getSnapshot();
    const ctx = { client, snap: { ...snap, project: { ...snap.project, repoPath } }, toast: vi.fn() } as unknown as V4Ctx;
    await act(async () => root.render(createElement(Composer, {
      ctx, thread: snap.conversations[0], modeTitle: 'Work', composerDraft: null, openFile: vi.fn(),
    })));
  };
  try {
    await render('.');
    const area = host.querySelector('textarea');
    await render('/tmp/project');
    expect(host.querySelector('textarea')).toBe(area);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="branch-picker"]')!.click());
    expect(host.querySelector('.branch-pop')?.textContent).toContain('feature');
    await render('.');
    expect(host.querySelector('.branch-pop')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    client.dispose();
    vi.unstubAllGlobals();
  }
});

