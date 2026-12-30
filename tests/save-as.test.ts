import { expect, it, vi } from 'vitest';
import { saveAs } from '../electron/save-as';

const denied = () => Object.assign(new Error("EACCES: permission denied, open '/locked/a.md'"), { code: 'EACCES' });

it('keeps the text and asks for another place when the first cannot be written', async () => {
  const places = ['/locked/a.md', '/desk/a.md'];
  const write = vi.fn((file: string) => { if (file.startsWith('/locked')) throw denied(); });
  const sorry = vi.fn(async (_message: string, _detail: string) => true);
  expect(await saveAs('report', { pick: async () => places.shift() ?? null, sorry, write })).toBe('/desk/a.md');
  expect(write).toHaveBeenLastCalledWith('/desk/a.md', 'report');
  expect(sorry).toHaveBeenCalledOnce();
  expect(sorry.mock.calls[0]![0]).toBe('“a.md” was not saved');
  // Plain words, no error code.
  expect(sorry.mock.calls[0]![1]).toBe('You are not allowed to save in that folder. Your report is still here: choose another place.');
});

it('says a full disk is full, and stops when told to', async () => {
  const sorry = vi.fn(async (_message: string, _detail: string) => false);
  const write = () => { throw Object.assign(new Error('x'), { code: 'ENOSPC' }); };
  expect(await saveAs('r', { pick: async () => '/a/b.md', sorry, write })).toBeNull();
  expect(sorry.mock.calls[0]![1]).toMatch(/^This disk is full\./);
});

it('does nothing when no place is chosen', async () => {
  const write = vi.fn();
  expect(await saveAs('r', { pick: async () => null, sorry: async () => true, write })).toBeNull();
  expect(write).not.toHaveBeenCalled();
});
