// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { usePickerModels } from '../src/workspace-product/v4/use-picker-models';
import { useAbilities } from '../src/workspace-product/v4/abilities';
import { InspectionAnswer } from '../src/workspace-product/v4/code-inspection';
import { WorkPage } from '../src/workspace-product/v4/work';
import type { V4Ctx } from '../src/workspace-product/v4/model';

afterEach(() => {
  Reflect.deleteProperty(window, 'islx');
  Reflect.deleteProperty(window, 'islxWorkspace');
  Reflect.deleteProperty(window, 'volitionHub');
  vi.unstubAllGlobals();
});

describe('providerKeys guards in usePickerModels and useAbilities', () => {
  it('survives missing, undefined-returning, and rejecting providerKeys bridges without throwing', async () => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    for (const bridge of [
      {},
      { providerKeys: () => undefined },
      { providerKeys: () => Promise.reject(new Error('IPC rejected')) },
    ]) {
      Object.defineProperty(window, 'islx', { configurable: true, value: bridge });
      const host = document.body.appendChild(document.createElement('div'));
      const root = createRoot(host);
      const Probe = () => {
        const picker = usePickerModels();
        const abilities = useAbilities({
          snap: { capabilities: [], reflexes: [] },
        } as unknown as V4Ctx);
        return createElement('div', { 'data-count': String(picker.models.length + abilities.length) });
      };
      try {
        await act(async () => {
          root.render(createElement(Probe));
          await Promise.resolve();
        });
        expect(Number(host.firstElementChild?.getAttribute('data-count'))).toBeGreaterThan(0);
      } finally {
        await act(async () => root.unmount());
        host.remove();
      }
    }
  });
});

describe('openFile line forwarding to islx:open-editor', () => {
  it('forwards (path, line) from InspectionAnswer through WorkPage openFileForThread to window.islx.openInEditor', async () => {
    vi.stubGlobal('React', React);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

    const openInEditor = vi.fn(async () => ({ ok: true, openedWith: 'code' }));
    const atlasOpenFile = vi.fn(async () => '');
    Object.defineProperty(window, 'islx', {
      configurable: true,
      value: {
        providerKeys: async () => ({}),
        openInEditor,
      },
    });
    Object.defineProperty(window, 'volitionHub', {
      configurable: true,
      value: { atlasOpenFile },
    });

    const callersReport = {
      symbol: 'double',
      mode: 'definition' as const,
      declaration: { path: 'src/price.ts', line: 42, column: 7 },
      calls: [],
      files: 0,
      total: 0,
      truncated: false,
    };
    const snapshotHash = 'b'.repeat(64);
    const invoke = vi.fn(async ({ type }) =>
      type === 'workspace.getSnapshot'
        ? {
            snapshot: {
              bridgeMode: 'electron-live',
              project: { name: 'demo', repoPath: '/repo', isGitRepo: true },
              conversations: [
                {
                  conversationId: 'conv_main',
                  sessionId: 'ses_1',
                  title: 'Main',
                  modelConfig: { providerId: 'codex', modelId: 'auto' },
                  turns: [
                    {
                      turnId: 'turn_1',
                      requestId: 'req_1',
                      prompt: '/definition double',
                      assistantText: '',
                      localOnly: true,
                      tokensUsed: 0,
                      status: 'EXECUTED',
                      lifecycleState: 'COMPLETED',
                      completedAt: '2026-12-25T00:00:00Z',
                      receiptVerified: true,
                      receipt: {
                        receiptId: 'rcpt_1',
                        coreSha256: 'a'.repeat(64),
                        core: {
                          localCheck: 'ts-callers',
                          modelInvoked: false,
                          callerReportSha256: 'c'.repeat(64),
                          baselineErrors: 0,
                          projectSnapshotSha256: snapshotHash,
                        },
                      },
                      verification: {
                        status: 'CALLERS',
                        callers: callersReport,
                        baselineErrors: 0,
                        snapshotHash,
                      },
                      steps: [],
                    },
                  ],
                },
              ],
            },
          }
        : { ok: true },
    );
    Object.defineProperty(window, 'islxWorkspace', {
      configurable: true,
      value: { schema: 'islx.workspace-bridge/v1', invoke, onEvent: () => () => {} },
    });

    const client = new WorkspaceHostClient();
    await client.ensureInitialized();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      const ctx: V4Ctx = {
        client,
        snap: client.getSnapshot(),
        toast: vi.fn(),
        modal: vi.fn(),
        draft: vi.fn(),
        openSettings: vi.fn(),
        openProject: vi.fn(async () => true),
        openFileIn: vi.fn(),
        page: 'work',
        setPage: vi.fn(),
      } as unknown as V4Ctx;
      await act(async () => {
        root.render(createElement(WorkPage, { ctx, visible: true }));
      });
      const btn = host.querySelector<HTMLButtonElement>('.inspection-file');
      expect(btn).not.toBeNull();
      await act(async () => {
        btn!.click();
      });
      expect(openInEditor).toHaveBeenCalledWith('/repo/src/price.ts:42');
    } finally {
      await act(async () => root.unmount());
      host.remove();
      client.dispose();
    }
  });
});
