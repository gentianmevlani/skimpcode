// A `:has()` on the page itself makes the browser search every element again after each keystroke and each word of a
// reply. On `html`, `body`, `:root`, `#root`, `.v4` or `.conversation` it may only look at direct children.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..');
// These sheets load only in small windows of their own, or on the page they style.
const APART = /(desk-layer|desktop-home|billing)\.css$/;
const sheets = ['src', 'islx-commercial/ui'].flatMap((dir) => readdirSync(join(root, dir), { recursive: true })
  .filter((f) => f.endsWith('.css') && !f.includes('node_modules') && !APART.test(f)).map((f) => join(dir, f)));

test('no style rule searches the whole page', () => {
  const found = sheets.flatMap((file) => [...readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/(?:^|[\s,}>])((?:html|body|:root|#root|\.v4|\.conversation)(?:\[[^\]]*\]|:not\([^)]*\))*:has\((?!\s*>)[^{]*)/g)]
    .map((m) => `${file}: ${m[1].trim()}`));
  assert.deepEqual(found, []);
});

test('what moves for as long as an agent works is drawn by the graphics chip', () => {
  const css = ['conversation.css', 'v4-live.css', 'v4.css'].map((f) => readFileSync(join(root, 'src/workspace-product/v4', f), 'utf8')).join('\n');
  const frames = [...css.matchAll(/@keyframes\s+(mark-[\w-]+|v4-thinking-[\w-]+|pulse)\s*\{((?:[^{}]*\{[^{}]*\})*)/g)];
  assert.ok(frames.length > 8);
  const slow = frames.flatMap(([, name, body]) => [...body.matchAll(/([\w-]+)\s*:/g)].map(([, prop]) => `${name}: ${prop}`)).filter((x) => !/: (transform|opacity)$/.test(x));
  assert.deepEqual(slow, []);
});
