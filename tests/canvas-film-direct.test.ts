import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { registerCreativeStudio } from '../electron/creative-studio';

const handlers = vi.hoisted(() => new Map<string, Function>());
const agent = vi.hoisted(() => ({ answer: '', asked: [] as { prompt: string; images: readonly string[] }[] }));
vi.mock('electron', () => ({
  ipcMain: { removeHandler: vi.fn(), handle: (name: string, fn: Function) => handlers.set(name, fn) },
  session: { defaultSession: { setDisplayMediaRequestHandler: vi.fn() } },
  protocol: { handle: vi.fn() }, BrowserWindow: class {}, net: {},
}));
vi.mock('../electron/creative-subscription', () => ({
  askSignedInAgent: async (prompt: string, accept: (text: string) => unknown, _ms: number, images: readonly string[]) => {
    agent.asked.push({ prompt, images });
    const found = accept(agent.answer);
    if (!found) throw new Error('Your agents did not answer. Try again in a minute.');
    return found;
  },
}));

let root: string;
const direct = (...args: unknown[]) => handlers.get('islx:creativeDirect')!(null, root, ...args) as Promise<unknown>;
const edit = { version: 1, clips: [{ id: 'a', path: 'private/folder/dog.mp4', kind: 'video', start: 0, end: 4 }] };
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'direct-')); agent.asked = []; agent.answer = '{"say":"Slowed it.","changes":[{"do":"clip","id":"a","set":{"speed":0.5}}]}'; registerCreativeStudio({ key: () => null }); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('asks the signed-in agent about the film and gives back its changes', async () => {
  const picture = 'data:image/jpeg;base64,AAAA';
  expect(await direct('make it slower', edit, picture)).toMatchObject({ say: 'Slowed it.', changes: [{ do: 'clip', id: 'a' }] });
  expect(agent.asked[0]!.prompt).toContain('make it slower');
  expect(agent.asked[0]!.prompt).toContain('dog.mp4');
  expect(agent.asked[0]!.prompt).not.toContain('private/folder');
  expect(agent.asked[0]!.images).toEqual([picture]);
});
it('sends no picture that is not one, and asks nothing without words', async () => {
  await direct('make it slower', edit, 'file:///etc/passwd');
  expect(agent.asked[0]!.images).toEqual([]);
  await expect((async () => direct('  ', edit))()).rejects.toThrow('Say what to change');
  expect(agent.asked).toHaveLength(1);
});
