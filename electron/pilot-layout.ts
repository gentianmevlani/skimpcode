import { BrowserWindow, dialog, ipcMain, screen } from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { signedInPlans } from './agent-accounts.js';
import { claudeBinary } from './creative-subscription.js';
import { createSession } from '../packages/pilot-fix/session.mjs';

type LayoutSession = ReturnType<typeof createSession>;

// Only this trusted viewer gets the bridge. The chosen document is never loaded into Electron.
export function registerPilotLayout(directory: string, getKey: () => string | null) {
  const viewer = join(directory, 'index.html');
  const url = pathToFileURL(viewer).href;
  const sessions = new Map<BrowserWindow, LayoutSession>();
  ipcMain.handle('islx:layout-request', (event, request) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    const session = win && sessions.get(win);
    if (!session || event.senderFrame !== event.sender.mainFrame || event.sender.getURL() !== url) {
      throw Error('Open a Pilot layout preview first.');
    }
    return session.request(request);
  });

  async function open() {
    const choice = await dialog.showOpenDialog({
      title: 'Point to Fix · Choose a static page', properties: ['openFile'],
      filters: [{ name: 'HTML', extensions: ['html', 'htm'] }],
    });
    if (choice.canceled || !choice.filePaths[0]) return;
    const key = getKey();
    const claudeBin = !key ? claudeBinary() : null;
    const signedIn = claudeBin ? await signedInPlans(['claude-code']).catch(() => []) : [];
    const provider = key ? 'anthropic' : claudeBin && signedIn.includes('claude-code') ? 'claude' : 'ollama';
    const session = createSession(choice.filePaths[0], {
      provider,
      getKey,
      ...(provider === 'claude' && claudeBin ? { claudeBin } : {}),
    });
    const win = new BrowserWindow({
      title: 'Point to Fix', width: 1240, height: 950, minWidth: 810, minHeight: 640,
      backgroundColor: '#f4f5f8', show: false,
      webPreferences: { preload: join(directory, 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true },
    });
    sessions.set(win, session);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    win.webContents.once('render-process-gone', () => { if (!win.isDestroyed()) win.destroy(); });
    win.once('closed', () => { sessions.delete(win); session.close(); });
    try {
      await win.loadFile(viewer);
      if (!win.isDestroyed()) win.show();
    } catch (error) {
      if (!win.isDestroyed()) win.destroy();
      throw error;
    }
  }

  function point() {
    const win = BrowserWindow.getFocusedWindow();
    if (!win || !sessions.has(win) || win.webContents.getURL() !== url) return false;
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    if (p.x < b.x || p.y < b.y || p.x >= b.x + b.width || p.y >= b.y + b.height) return false;
    win.webContents.send('islx:layout-fix');
    return true;
  }

  return { open, point };
}
