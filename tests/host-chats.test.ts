import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bringChatsOver } from '../electron/host-chats';
import { registerWorkspaceHostIpc } from '../electron/workspace-host-ipc';
import { onSavedDataProblem } from '../shared/saved-data.mjs';

type Command = (sender: unknown, envelope: { type: string; payload: unknown }) => Promise<any>;
const bridge = vi.hoisted(() => new Map<string, Command>());
const keychain = vi.hoisted(() => ({ locked: false }));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (name: string, fn: Command) => bridge.set(name, fn),
    removeHandler: (name: string) => bridge.delete(name),
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => { if (keychain.locked) throw new Error('Keychain refused'); return b.toString(); },
  },
}));
// The old-name Keychain entries must never be asked for from a test.
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>();
  return { ...real, execFileSync: (bin: string, ...rest: any[]) => {
    if (bin === '/usr/bin/security') throw new Error('refused');
    return (real.execFileSync as any)(bin, ...rest);
  } };
});

let dir: string;
let host: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'skimp-chats-'));
  host = join(dir, 'workspace-host');
  mkdirSync(host);
});
afterEach(() => { keychain.locked = false; vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

const turn = (turnId: string, conversationId = 'c') => ({
  turnId, conversationId, prompt: turnId, assistantText: `reply ${turnId}`, lifecycleState: 'COMPLETED',
  assuranceClass: 'STATIC_ANALYSIS', receiptVerified: true, canCrystallize: true, capital: { assuranceClass: 'STATIC_ANALYSIS', receiptVerified: true },
});
const chat = (conversationId: string, turns: string[]) => ({
  conversationId, title: conversationId, updatedAt: '2026-12-01', modelConfig: { providerId: 'codex', modelId: 'auto' }, turns: turns.map((t) => turn(t, conversationId)),
  capitalItems: [{ assuranceClass: 'STATIC_ANALYSIS', receiptVerified: true }], session: { sessionId: `s_${conversationId}`, title: conversationId, messages: [] },
});
const put = (folder: string, conversations: unknown[]) => {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'conversations.json'), JSON.stringify({ conversations }));
};
const chats = () => JSON.parse(readFileSync(join(host, 'conversations.json'), 'utf8')).conversations as any[];

it('brings set-aside chats over once, without touching the folders, newer copies or deleted chats', () => {
  put(host, [chat('now', ['t1']), chat('main', [])]);
  const older = `${host}.unverifiable-1`;
  const newer = `${host}.unverifiable-2`;
  put(older, [chat('main', ['m1']), chat('now', ['t1']), chat('old', ['o1'])]);
  put(newer, [chat('main', ['m1', 'm2']), chat('empty', [])]);
  mkdirSync(join(older, 'recovery-blobs'));
  writeFileSync(join(older, 'recovery-blobs', 'a.blob'), 'x');
  const before = readFileSync(join(older, 'conversations.json'), 'utf8');

  expect(bringChatsOver(host)).toBe(2);
  const all = chats();
  expect(all.map((c) => c.turns.map((t: any) => t.turnId))).toEqual([['t1'], [], ['m1', 'm2'], ['o1']]);
  expect(new Set(all.map((c) => c.conversationId)).size).toBe(4);
  expect(all[0].turns[0].receiptVerified).toBe(true); // the current key's own work is left alone
  for (const c of all.slice(2)) {
    for (const item of [...c.turns, ...c.turns.map((t: any) => t.capital), ...c.capitalItems]) {
      expect(item).toMatchObject({ receiptVerified: false, assuranceClass: 'UNVERIFIED' });
    }
    expect(c.turns.every((t: any) => t.conversationId === c.conversationId)).toBe(true);
  }
  expect(existsSync(join(host, 'recovery-blobs', 'a.blob'))).toBe(true);
  expect(readFileSync(join(older, 'conversations.json'), 'utf8')).toBe(before);

  put(host, all.filter((c) => c.conversationId !== 'old')); // the owner deletes one
  expect(bringChatsOver(host)).toBe(0);
  expect(chats()).toHaveLength(3);
});

it('keeps a damaged chat list aside, and still brings older chats over', () => {
  writeFileSync(join(host, 'conversations.json'), '{broken');
  put(`${host}.unverifiable-1`, [chat('old', ['o1'])]);
  const told: string[] = [];
  onSavedDataProblem((message) => told.push(message));
  expect(bringChatsOver(host)).toBe(1);
  onSavedDataProblem(null);
  expect(chats()).toHaveLength(1);
  const kept = readdirSync(host).find((f) => f.startsWith('conversations.json.damaged-'))!;
  expect(readFileSync(join(host, kept), 'utf8')).toBe('{broken');
  expect(told).toEqual([expect.stringContaining(kept)]);
});

it('says once when chats that were set aside are damaged, and brings the others over', () => {
  const aside = `${host}.unverifiable-2`;
  mkdirSync(aside);
  writeFileSync(join(aside, 'conversations.json'), '{broken');
  put(`${host}.unverifiable-1`, [chat('old', ['o1'])]);
  const told: string[] = [];
  onSavedDataProblem((message) => told.push(message));
  expect(bringChatsOver(host)).toBe(1);
  expect(bringChatsOver(host)).toBe(0); // the next start
  onSavedDataProblem(null);
  const kept = readdirSync(aside).find((f) => f.startsWith('conversations.json.damaged-'))!;
  expect(readFileSync(join(aside, kept), 'utf8')).toBe('{broken');
  expect(told).toEqual([expect.stringContaining(kept)]);
});

it('a refused key asks first: retrying keeps the record, a new record keeps the chats unverified', async () => {
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '0');
  rmSync(host, { recursive: true }); // a first launch
  const root = join(dir, 'repo');
  mkdirSync(root);
  const mainFrame = { url: 'file:///index.html' };
  const webContents = { mainFrame, isDestroyed: () => false, send: vi.fn() };
  const win = { isDestroyed: () => false, webContents } as unknown as import('electron').BrowserWindow;
  const open = async (askKeyRetry?: () => Promise<boolean>, onChatsRestored?: (n: number) => void) => {
    const ipc = registerWorkspaceHostIpc({
      getActiveRepoRoot: () => root, setActiveRepoRoot: () => undefined, engineRepoRoot: process.cwd(), getWindows: () => [win],
      stateDir: dir, askKeyRetry, onChatsRestored,
    });
    const { snapshot } = await bridge.get('islx-workspace:invoke')!({ sender: webContents, senderFrame: mainFrame }, { type: 'workspace.getSnapshot', payload: {} });
    await ipc.close();
    return snapshot;
  };
  await open();
  const key = readFileSync(join(host, 'signing-key.json'), 'utf8');
  put(host, [chat('kept', ['k1'])]);

  keychain.locked = true;
  const asked = vi.fn(async () => { keychain.locked = false; return true; });
  await open(asked);
  expect(asked).toHaveBeenCalledOnce();
  expect(readFileSync(join(host, 'signing-key.json'), 'utf8')).toBe(key);
  expect(readdirSync(dir).filter((n) => n.includes('unverifiable'))).toEqual([]);

  keychain.locked = true;
  const restored = vi.fn();
  const snapshot = await open(async () => { keychain.locked = false; return false; }, restored);
  expect(restored).toHaveBeenCalledWith(1);
  expect(readFileSync(join(host, 'signing-key.json'), 'utf8')).not.toBe(key);
  const aside = readdirSync(dir).filter((n) => n.includes('unverifiable'));
  expect(aside).toHaveLength(1);
  expect(readFileSync(join(dir, aside[0]!, 'signing-key.json'), 'utf8')).toBe(key);
  const kept = chats().find((c) => c.conversationId === 'kept');
  expect(kept.turns[0]).toMatchObject({ assistantText: 'reply k1', receiptVerified: false, assuranceClass: 'UNVERIFIED' });
  expect(JSON.stringify(snapshot)).toContain('kept');
}, 60_000);
