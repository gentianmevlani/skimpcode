import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import { createComponentFolder } from '../electron/component-folder';

let dir: string;
const folder = () => createComponentFolder(join(dir, 'components'));
/** As the app left them on disk while Home › Tools had a folder for components. */
const kept = (id: string, name: string, savedAt: number) => {
  mkdirSync(join(dir, 'components', id), { recursive: true });
  writeFileSync(join(dir, 'components', id, 'code.txt'), `<b>${name}</b>`);
  writeFileSync(join(dir, 'components', id, 'source.json'), JSON.stringify({ name, site: null, savedAt }));
};
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'components-')); });

it('still lists what was saved, newest first', () => {
  expect(folder().list()).toEqual([]);
  kept('dock', 'Dock', 1); kept('globe', 'Globe', 2);
  expect(folder().list().map((c) => [c.id, c.name, c.files])).toEqual([['globe', 'Globe', ['code.txt']], ['dock', 'Dock', ['code.txt']]]);
});

it('puts one in a project where neither git nor the build picks it up', () => {
  kept('dock', 'Dock', 1); kept('globe', 'Globe', 2);
  const root = join(dir, 'project'); mkdirSync(root);
  expect(folder().put(root, 'dock')).toBe('.skimpcode/components/dock');
  const put = join(root, '.skimpcode/components');
  expect(readFileSync(join(put, '.gitignore'), 'utf8').trim()).toBe('*');
  expect(readdirSync(put).filter((n) => !n.startsWith('.') && n !== 'README.md')).toEqual(['dock']);
  expect(readFileSync(join(put, 'README.md'), 'utf8')).toContain('Dock');
  expect(() => folder().put(root, '../keep')).toThrow();
});

it('only reaches what is in the folder', () => {
  kept('dock', 'Dock', 1);
  writeFileSync(join(dir, 'keep'), 'x');
  expect(() => folder().pathOf('../keep')).toThrow();
  expect(existsSync(folder().pathOf('dock'))).toBe(true);
});
