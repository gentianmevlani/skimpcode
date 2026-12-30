import { expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => [] as string[]);
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Contents extends EventEmitter {
    setAudioMuted() {} setWindowOpenHandler() {} insertCSS = async () => '';
    enableDeviceEmulation() { calls.push('phone'); }
    async loadURL() { calls.push('open'); this.emit('did-navigate'); }
  }
  class BrowserWindow { webContents = new Contents(); loadURL = () => this.webContents.loadURL(); isDestroyed = () => false; destroy() {} }
  const ses = { setUserAgent() {}, getUserAgent: () => 'Chrome', setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {} };
  return { BrowserWindow, session: { fromPartition: () => ses }, webContents: {}, shell: {}, app: { getName: () => 'x', userAgentFallback: '' } };
});

// Electron itself crashes, and the app with it, when a window that has no page yet is told to act like a phone.
it('acts like a phone only once the page is in', async () => {
  const { withPage } = await import('../electron/feeds/social-sites');
  await withPage({ url: 'linear.app', phone: true }, async () => undefined);
  expect(calls).toEqual(['open', 'phone']);
});
