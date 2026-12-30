// Banzai is an app of its own now. SkimpCode's desktop app ships none of it: no window, no setting, no word.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const at = (path) => join(root, path);

/** My Business carries Morf's canvas, whose own names for a floating bar are not this app's notch. */
const BUSINESS = /^src\/workspace\/morf/;

/** One desktop entry point as it ships, without comments. */
async function bundle(entry, platform) {
  const result = await build({
    entryPoints: [at(entry)], absWorkingDir: root, bundle: true, write: false, metafile: true, minifyWhitespace: true,
    legalComments: 'none', logLevel: 'silent', platform, format: 'esm', target: 'es2023', outdir: 'out', jsx: 'automatic',
    packages: 'external',
    alias: {
      '@skimpcode/my-business-bridges': at('src/workspace/morf-business/bridges.ts'),
    },
    external: ['@skimpcode/my-business', '@skimpcode/my-business-host', '*.woff2', '*.woff', '*.ttf'],
    loader: Object.fromEntries(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.mp4', '.webm', '.mp3', '.wav', '.glb', '.avif', '.gif', '.riv'].map((ext) => [ext, 'empty'])),
    plugins: [{ name: 'vite-queries', setup(b) {
      b.onResolve({ filter: /\?(?:url|raw|worker|inline|worker&.*)$/ }, (a) => ({ path: a.path, external: true }));
    } }],
  });
  return { text: result.outputFiles.map((f) => f.text).join('\n').replaceAll('data-zeta-anchor=notch', ''), files: Object.keys(result.metafile.inputs) };
}

for (const [entry, platform] of [
  ['islx-commercial/surfaces/desktop-main.ts', 'node'],
  ['islx-commercial/surfaces/desktop-preload.ts', 'node'],
  ['islx-commercial/ui/main.tsx', 'browser'],
]) {
  test(`${entry} ships no Banzai and no notch`, async () => {
    const { text, files } = await bundle(entry, platform);
    const near = (word) => [...text.matchAll(word)].map((m) => text.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\s+/g, ' '));
    assert.deepEqual(files.filter((f) => !BUSINESS.test(f) && /banzai|skydive|hands-on|computer-agent|notch/i.test(f)), []);
    assert.deepEqual(near(/Banzai/g), []);
    assert.deepEqual(near(/\bnotch\b/gi), []);
  });
}
