import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import type { BrowserWindow } from 'electron';
import { AGENT_BROWSER_CHANNELS as channels } from '../src/workspace/morf/apps/desktop/shared/agent-browser';
import { registerWorkspaceBrowser } from '../electron/workspace-browser';

const { handlers, partitions, kept } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => any>(),
  partitions: [] as string[],
  kept: [] as [string, unknown][],
}));

vi.mock('../electron/diagnostics.js', () => ({ record: vi.fn() }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  let serial = 0;
  class Page extends EventEmitter {
    id = ++serial;
    url = '';
    closed = false;
    navigationHistory = { canGoBack: () => false, canGoForward: () => false };
    getURL() { return this.url; }
    getTitle() { return this.url; }
    async loadURL(url: string) { this.url = url; }
    isLoading() { return false; }
    isLoadingMainFrame() { return false; }
    isDestroyed() { return this.closed; }
    setWindowOpenHandler() {}
    setAudioMuted() {}
    close() { this.closed = true; }
  }
  return {
    ipcMain: { handle: (name: string, fn: () => void) => handlers.set(name, fn) },
    session: { fromPartition(name: string) {
      partitions.push(name);
      return Object.assign(new EventEmitter(), {
        cookies: { set: async (cookie: unknown) => { kept.push([name, cookie]); } },
        setPermissionCheckHandler() {}, setPermissionRequestHandler() {},
        webRequest: { onCompleted() {}, onErrorOccurred() {} },
      });
    } },
    WebContentsView: class {
      webContents = new Page();
      visible = false;
      setBounds() {}
      setVisible(on: boolean) { this.visible = on; }
    },
  };
});

it('keeps pages, cookies, tab selection and background agent navigation with their conversation', async () => {
  const views: { visible: boolean; webContents: { closed: boolean } }[] = [];
  const sender = { mainFrame: {}, send: vi.fn() };
  const owner = Object.assign(new EventEmitter(), {
    webContents: sender, isDestroyed: () => false, getContentSize: () => [1200, 800],
    contentView: { addChildView: (view: typeof views[number]) => views.push(view), removeChildView: vi.fn() },
  });
  const browsers = registerWorkspaceBrowser(() => owner as unknown as BrowserWindow);
  const invoke = (name: string, id: string, arg?: unknown) => handlers.get(name)!({ sender, senderFrame: sender.mainFrame }, id, arg);
  const bounds = { x: 0, y: 0, width: 500, height: 600 };
  const first = invoke(channels.show, 'first', bounds);
  const next = invoke(channels.command, 'first', { kind: 'new-tab', input: 'https://first.test/' });
  const second = invoke(channels.show, 'second', bounds);
  expect(second.tabs).toHaveLength(1);
  expect(second.activeId).not.toEqual(first.activeId);
  // Both conversations' active browser views stay visible simultaneously when split open side by side.
  expect(views.map((v) => v.visible)).toEqual([false, true, true]);
  invoke(channels.hide, 'first');
  invoke(channels.bounds, 'first', bounds);
  invoke(channels.command, 'second', { kind: 'close-tab', id: next.activeId });
  expect(views.map((v) => v.visible)).toEqual([false, false, true]);

  await browsers.forConversation('first').agent.open('https://agent.test/');
  expect(sender.send).toHaveBeenLastCalledWith(channels.state, expect.objectContaining({ conversationId: 'first' }));
  expect(views.map((v) => v.visible)).toEqual([false, false, true, false]);
  expect(new Set(partitions).size).toBe(3);
  expect(invoke(channels.show, 'first', bounds).tabs).toHaveLength(3);
  expect(invoke(channels.command, 'first', { kind: 'select-tab', id: next.activeId }).activeId).toBe(next.activeId);
  expect(invoke(channels.show, 'second', bounds)).toMatchObject({ tabs: second.tabs, activeId: second.activeId });
  expect(invoke(channels.show, 'first', bounds).activeId).toBe(next.activeId);
  expect(() => handlers.get(channels.show)!({ sender, senderFrame: {} }, 'first', bounds)).toThrow('main window');
  browsers.dispose('first');
  expect(views.map((v) => v.webContents.closed)).toEqual([true, true, false, true]);
  owner.emit('closed');
  expect(views.every((v) => v.webContents.closed)).toBe(true);
});

it('keeps a sample sign-in with the one conversation it was made for', async () => {
  const owner = Object.assign(new EventEmitter(), { webContents: { mainFrame: {}, send: vi.fn() }, isDestroyed: () => false });
  const browsers = registerWorkspaceBrowser(() => owner as unknown as BrowserWindow);
  await browsers.signIn('app-thread', 'http://127.0.0.1:4000', ['ws_session=a=b; Path=/; HttpOnly', 'bad']);
  await browsers.signIn('other-thread', 'http://127.0.0.1:5000', ['ws_session=c; Path=/']);
  expect(kept.map(([, cookie]) => cookie)).toEqual([
    { url: 'http://127.0.0.1:4000', name: 'ws_session', value: 'a=b', httpOnly: true, sameSite: 'lax' },
    { url: 'http://127.0.0.1:5000', name: 'ws_session', value: 'c', httpOnly: true, sameSite: 'lax' },
  ]);
  expect(kept[0]![0]).not.toBe(kept[1]![0]);
});
