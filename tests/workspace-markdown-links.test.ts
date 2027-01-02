import { expect, it } from 'vitest';

it('renders an agent file link as its file pill, without the raw [..](/path) text', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const React = await import('react');
  (globalThis as { React?: unknown }).React = React; // the test transform compiles JSX to React.createElement
  const { markdownBlocks } = await import('../src/workspace-product/v4/work');
  const html = (body: string) =>
    renderToStaticMarkup(React.createElement(React.Fragment, null, ...markdownBlocks(body, 'k', new Set(['math.mjs']), () => {})));

  const local = html('Added `multiply` to [`math.mjs`](/private/tmp/fixture-app/math.mjs:2). Done.');
  expect(local).toContain('v4-file-pill');
  expect(local).not.toContain('/private/tmp');
  expect(local).not.toMatch(/\[|\]\(/);

  const web = html('See [the docs](https://example.com/a) and [x](javascript:alert(1)).');
  expect(web).toContain('href="https://example.com/a"');
  expect(web).not.toContain('javascript:');
});

it('keeps counting when numbered steps have a blank line between them', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const React = await import('react');
  (globalThis as { React?: unknown }).React = React;
  const { markdownBlocks } = await import('../src/workspace-product/v4/work');
  const html = renderToStaticMarkup(React.createElement(React.Fragment, null, ...markdownBlocks('1. Install\n\n2. Run\n3. Check\n\n- A dot', 'k', new Set(), () => {})));
  expect(html.match(/<ol[^>]*>/g)).toEqual(['<ol class="v4-md-list">', '<ol class="v4-md-list" start="2">']);
  expect(html).toContain('<ul class="v4-md-list">');
});

it('names a code block after its language, and tells added lines from removed ones in a diff', async () => {
  const { renderToStaticMarkup } = await import('react-dom/server');
  const React = await import('react');
  (globalThis as { React?: unknown }).React = React;
  const { Prose } = await import('../src/workspace-product/v4/work');
  const html = (text: string) => renderToStaticMarkup(React.createElement(Prose, { text, files: new Set<string>(), openFile: () => {} }));

  expect(html('```ts\nconst a = 1;\n```')).toContain(
    '<pre class="v4-code" data-lang="ts"><span class="syn-k">const</span> a = <span class="syn-n">1</span>;</pre>');
  expect(html('```\nplain\n```')).toContain('<pre class="v4-code">plain</pre>');
  expect(html('```diff\n--- a/x\n+++ b/x\n same\n-old\n+new\n```')).toContain(
    '--- a/x\n+++ b/x\n same\n<span class="del">-old\n</span><span class="add">+new</span></pre>');
});
