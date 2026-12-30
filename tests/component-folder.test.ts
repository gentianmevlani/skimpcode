import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it } from 'vitest';
import { createComponentFolder } from '../electron/component-folder';

let dir: string;
let asked: string[];
let pages: Record<string, { status?: number; body: string | Uint8Array }>;
const folder = () => createComponentFolder({
  dir: join(dir, 'components'),
  fetch: async (_site, url) => {
    asked.push(url);
    const hit = pages[url];
    return new Response((hit?.body ?? 'Just a moment...') as BodyInit, { status: hit ? hit.status ?? 200 : 403 });
  },
});
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'components-')); asked = []; pages = {}; });
const read = (id: string, file: string) => readFileSync(join(dir, 'components', id, file), 'utf8');

it('keeps a CodePen pen as its own source, whichever view was dropped', async () => {
  const pen = 'https://codepen.io/ana/pen/abcDEF';
  pages = { [`${pen}.html`]: { body: '<b>hi</b>' }, [`${pen}.css`]: { body: 'b{color:red}' }, [`${pen}.js`]: { body: '' } };
  const saved = await folder().save({ url: 'https://codepen.io/ana/full/abcDEF?editors=1', name: 'Red words' });
  expect(saved).toMatchObject({ id: 'codepen-red-words', name: 'Red words', site: 'codepen', files: ['index.html', 'style.css'] });
  expect(read(saved.id, 'style.css')).toBe('b{color:red}');
});

it('keeps a 21st.dev component with its files, and never writes outside its folder', async () => {
  pages = { 'https://21st.dev/r/ana/glow-button': { body: JSON.stringify({ name: 'glow-button', dependencies: ['motion'], files: [{ path: '../../../evil/glow-button.tsx', content: 'export {}' }] }) } };
  const saved = await folder().save({ url: 'https://21st.dev/@ana/components/glow-button' });
  expect(saved.files).toEqual(['glow-button.tsx']);
  expect(read(saved.id, 'glow-button.tsx')).toBe('export {}');
  expect(JSON.parse(read(saved.id, 'source.json'))).toMatchObject({ dependencies: ['motion'], url: 'https://21st.dev/@ana/components/glow-button' });
  expect(existsSync(join(dir, 'evil'))).toBe(false);
});

it('keeps the link and says so when a site wants a sign-in first', async () => {
  const saved = await folder().save({ url: 'https://21st.dev/@ana/components/glow-button' });
  expect(saved.files).toEqual([]);
  expect(saved.note).toMatch(/sign in to 21st\.dev/i);
});

it('keeps the code repository a Codrops article links to', async () => {
  const src = join(dir, 'repo-main'); mkdirSync(src); writeFileSync(join(src, 'index.js'), 'draw()');
  execFileSync('tar', ['-czf', join(dir, 'repo.tgz'), '-C', dir, 'repo-main']);
  const article = 'https://tympanus.net/codrops/2026/12/03/ink/';
  pages = {
    [article]: { body: '<title>Ink Shader &amp; More | Codrops</title><a href="https://github.com/mrdoob/three.js">three</a><a href="https://github.com/ana/Codrops-Ink">Code</a>' },
    'https://codeload.github.com/ana/Codrops-Ink/tar.gz/HEAD': { body: readFileSync(join(dir, 'repo.tgz')) },
  };
  const saved = await folder().save({ url: article });
  expect(saved.name).toBe('Ink Shader & More');
  expect(read(saved.id, 'code/index.js')).toBe('draw()');
});

it('keeps dropped code, and refuses pages from anywhere else', async () => {
  const saved = await folder().save({ text: 'export const Dock = () => null', name: 'Dock' });
  expect(saved.files).toEqual(['code.txt']);
  await expect(folder().save({ url: 'https://example.com/x' })).rejects.toThrow(/sites on this page/);
  await expect(folder().save({ url: 'http://codepen.io/ana/pen/abc' })).rejects.toThrow();
  expect(asked).toEqual([]);
});

it('puts the folder in a project where neither git nor the build picks it up', async () => {
  const f = folder();
  await f.save({ text: '<b>a</b>', name: 'Dock' });
  await f.save({ text: '<b>b</b>', name: 'Dock' });
  expect(f.list()).toHaveLength(2);
  const root = join(dir, 'project'); mkdirSync(root);
  expect(f.put(root)).toBe('.skimpcode/components');
  const put = join(root, '.skimpcode/components');
  expect(readFileSync(join(put, '.gitignore'), 'utf8').trim()).toBe('*');
  expect(readdirSync(put).filter((n) => !n.startsWith('.') && n !== 'README.md')).toHaveLength(2);
});

it('puts a single component in a project when only one is asked for', async () => {
  const f = folder();
  const { id } = await f.save({ text: '<b>a</b>', name: 'Dock' });
  await f.save({ text: '<b>b</b>', name: 'Globe' });
  const root = join(dir, 'project'); mkdirSync(root);
  expect(f.put(root, id)).toBe(`.skimpcode/components/${id}`);
  expect(readdirSync(join(root, '.skimpcode/components')).filter((n) => !n.startsWith('.') && n !== 'README.md')).toEqual([id]);
  expect(() => f.put(root, '../keep')).toThrow();
});

it('only removes what is in the folder', async () => {
  const f = folder();
  const { id } = await f.save({ text: 'a', name: 'Dock' });
  writeFileSync(join(dir, 'keep'), 'x');
  expect(() => f.pathOf('../keep')).toThrow();
  expect(existsSync(f.pathOf(id))).toBe(true);
});

it('keeps a React Bits component by its page address', async () => {
  pages = { 'https://reactbits.dev/r/NeonText-TS-CSS.json': { body: JSON.stringify({ files: [{ path: 'NeonText.css', content: 'a{}' }, { path: 'NeonText.tsx', content: 'export {}' }] }) } };
  expect(await folder().save({ url: 'https://reactbits.dev/text-animations/neon-text', name: 'x' })).toMatchObject({ name: 'Neon Text', files: ['NeonText.css', 'NeonText.tsx'] });
  pages = { 'https://reactbits.dev/r/AgentGate-TS-CSS.json': { body: JSON.stringify({ files: [{ path: 'AgentGate.tsx', content: 'export {}' }] }) } };
  expect(await folder().save({ url: 'https://reactbits.dev/micro/agent-gate', name: 'x' })).toMatchObject({ files: ['AgentGate.tsx'] });
});
