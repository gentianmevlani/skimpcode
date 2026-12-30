import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const { handle, freePort } = vi.hoisted(() => ({ handle: vi.fn(), freePort: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle } }));
vi.mock('../agent-hub/preview.js', () => ({ freePort }));

import { registerWorkspacePreview } from '../electron/workspace-preview';

it('publishes a retryable failure if the local preview port cannot open', async () => {
  const root = mkdtempSync(join(tmpdir(), 'islx-preview-'));
  try {
    writeFileSync(join(root, 'dev.sh'), '#!/bin/sh\n# Framework: Test site (web)\n');
    const sender = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() };
    const win = { webContents: sender, isDestroyed: () => false };
    registerWorkspacePreview(() => win as unknown as Electron.BrowserWindow);
    const start = handle.mock.calls.find(([name]) => name === 'workspace:appStart')?.[1];
    const event = { sender, senderFrame: sender.mainFrame };
    const rejection = new Error('listen EPERM: operation not permitted');
    freePort.mockRejectedValue(rejection);

    const result = await start(event, root);
    expect(result).toMatchObject({
      phase: 'failed',
      url: null,
      slug: null,
      plan: { scriptRelPath: 'dev.sh' },
      error: expect.stringContaining(rejection.message),
    });
    expect(sender.send).toHaveBeenLastCalledWith('workspace:app-state', result);
    await start(event, root);
    expect(freePort).toHaveBeenCalledTimes(2);

    const beforeListeners = process.listenerCount('exit');
    for (let i = 0; i < 15; i++) {
      registerWorkspacePreview(() => win as unknown as Electron.BrowserWindow);
    }
    expect(process.listenerCount('exit')).toBe(beforeListeners);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
