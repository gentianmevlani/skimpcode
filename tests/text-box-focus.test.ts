import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

const { parse } = createRequire(realpathSync('node_modules/vite') + '/package.json')('postcss');
const files = ['src', 'islx-commercial'].flatMap(dir => readdirSync(dir, { recursive: true, encoding: 'utf8' }).map(name => dir + '/' + name))
  .filter(file => file.endsWith('.css') && !/node_modules|showcase|tw\.generated/.test(file));
/** A text box, or the frame drawn around one. */
const TEXT_BOX = /(?:input|textarea|text-?area|field|search|composer|who|editor-new-name|cv-editor__text|sd-box|cv-dock|cx-bar|access-bar|is-skimmer|mc-pad form)(?:\))?:focus|:is\([^)]*(?:input|textarea)[^)]*\):focus/;

it('draws nothing around a text box when it is clicked', () => {
  const lit: string[] = [];
  for (const file of files) parse(readFileSync(file, 'utf8')).walkRules((rule: any) => {
    if (!rule.selector.includes(':focus')) return;
    let selector = rule.selector;
    for (let up = rule.parent; up?.selector; up = up.parent) selector = selector.includes('&') ? selector.replaceAll('&', up.selector) : up.selector + ' ' + selector;
    if (!TEXT_BOX.test(selector.replace(/\s+/g, ' '))) return;
    for (const d of rule.nodes) if (d.type === 'decl' && /^(?:border(?!-radius)|box-shadow)/.test(d.prop) && !/^(?:none|0)$/.test(d.value)) lit.push(`${file}:${rule.source.start.line} ${d.prop}`);
  });
  expect(lit).toEqual([]);
  // Outlines are all taken off in one place, for text boxes only.
  expect(readFileSync('src/styles/app.css', 'utf8')).toMatch(/:is\(textarea, .*input:not\(\[type='checkbox'\].*:focus \{ outline: none !important; \}/);
});
