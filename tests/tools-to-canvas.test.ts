// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { toCanvas } from '../src/workspace-product/v4/modes/to-canvas';

const ctx = (repoPath: string) => ({ snap: { project: { repoPath } } }) as unknown as V4Ctx;
const components = vi.fn(), creativeSaveFile = vi.fn(), createImport = vi.fn(), createBoard = vi.fn();
beforeEach(() => {
  for (const f of [components, creativeSaveFile, createImport, createBoard]) f.mockReset();
  components.mockResolvedValue(`data:image/jpeg;base64,${btoa('page')}`);
  creativeSaveFile.mockResolvedValue('.islx/creative/exports/component-1.jpg');
  createBoard.mockResolvedValue([]);
  (window as unknown as { islx: unknown }).islx = { providerKeys: vi.fn(), components, creativeSaveFile, createImport, createBoard };
});
const pick = { name: 'Neon Text', url: 'https://reactbits.dev/text-animations/neon-text' };

it('puts a card with the page’s picture on the open project’s board', async () => {
  expect(await toCanvas(ctx('/work/shop'), pick)).toBe(true);
  const [root, folder, name, bytes] = creativeSaveFile.mock.calls[0]!;
  expect([root, folder]).toEqual(['/work/shop', 'exports']);
  expect(name).toMatch(/^component-\w+\.jpg$/);
  expect(new TextDecoder().decode(bytes)).toBe('page');
  expect(createImport).toHaveBeenCalledWith('/work/shop', '.islx/creative/exports/component-1.jpg', 'Neon Text\nhttps://reactbits.dev/text-animations/neon-text');
});

it('does not add it a second time when it is used after it was saved', async () => {
  createBoard.mockResolvedValue([{ id: '1', prompt: 'Neon Text\nhttps://reactbits.dev/text-animations/neon-text' }]);
  expect(await toCanvas(ctx('/work/shop'), pick, true)).toBe(true);
  expect(createImport).not.toHaveBeenCalled();
});

it('has no board to add to without a project', async () => {
  for (const none of ['', '.']) expect(await toCanvas(ctx(none), pick)).toBe(false);
  expect(creativeSaveFile).not.toHaveBeenCalled();
});
