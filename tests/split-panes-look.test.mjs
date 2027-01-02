// Flaws found by photographing split view in all eleven themes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const css = (file) => readFileSync(join(import.meta.dirname, '../src/workspace-product/v4', file), 'utf8');

test('theme pictures stay out of the chat, where they would run behind the words', () => {
  assert.doesNotMatch(css('signatures.css'), /\.conversation(?![\w-])[^{\n]*\{ background: [^}]*var\(--(?:seam|material)\)/);
  assert.match(css('themes.css'), /^\.v4 \.conversation \{ background: var\(--t-canvas\); \}$/m);
});

test('a page that failed says so in a colour every theme can show', () => {
  assert.match(css('v4-live.css'), /\.v4 \.empty strong\{color:var\(--text\)\}/);
});

test('a terminal tab keeps its name on one line, and the notice in a stacked pane does too', () => {
  assert.match(css('v4-live.css'), /\.v4 \.eng-terminal-tabs button\{[^}]*white-space:nowrap/);
  assert.match(css('v4-live.css'), /\.v4 \.chat-pane-slot\.is-short \.v4-concurrent:not\(:hover,:focus-within\)>span\{[^}]*text-overflow:ellipsis/);
});
