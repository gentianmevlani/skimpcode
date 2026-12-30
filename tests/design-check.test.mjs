// Opens the fixture pages in the user's own Chrome through the same function the command uses.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mayGo, mutateJson, runDesignCheck } from '../electron/design-check.mjs';
import { createSourceFinder, extractAstSliceFromLoc, readChanged } from '../electron/design-source.mjs';

const fixtures = fileURLToPath(new URL('./fixtures/design-check', import.meta.url));
const command = fileURLToPath(new URL('../electron/design-check.mjs', import.meta.url));
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'design check '))); // with spaces, as in many real paths
after(() => rmSync(scratch, { recursive: true, force: true }));

let runs = 0;
async function check(t, options) {
  const bundle = await runDesignCheck({ root: fixtures, out: join(scratch, `out-${++runs}`), ...options });
  if (bundle.code === 'NO_BROWSER' && process.env.CI !== 'true') { t.skip('Install Google Chrome or set CHROMIUM_PATH'); return null; }
  return bundle;
}
const list = (bundle) => bundle.violations.map((v) => `${v.severity} ${v.ruleId} ${v.sourceLoc ?? '-'} ${v.message}`).join('\n');

test('a sound page ships, also with patterns that look like mistakes', async (t) => {
  const bundle = await check(t, { target: 'good.html' });
  if (!bundle) return;
  assert.equal(bundle.verdict, 'SHIP', list(bundle) + bundle.incomplete);
  assert.deepEqual(bundle.violations, []);
  assert.equal(bundle.chaos.dataSource, 'none');
  assert.equal(bundle.metrics.passesRun, 5);
  assert.equal(bundle.metrics.passesSkipped, 6);
  assert.match(bundle.fingerprint, /^header>nav \| main>/);
  for (const shot of ['desktop', 'mobile', 'states']) assert.ok(statSync(bundle.screenshots[shot]).size > 2000, shot);
  assert.equal(readFileSync(bundle.screenshots.states).readUInt16BE(0), 0xffd8, 'JPEG');
});

test('a bad page names the right element for each blocker', async (t) => {
  const bundle = await check(t, { target: 'bad.html' });
  if (!bundle) return;
  assert.equal(bundle.verdict, 'NO_SHIP');
  const page = readFileSync(join(fixtures, 'bad.html'), 'utf8').split('\n');
  for (const [rule, id] of Object.entries({
    HORIZONTAL_OVERFLOW: 'wide', TEXT_CLIP_OVERFLOW: 'cut', LOW_CONTRAST: 'faint', AX_MISSING_NAME: 'nameless', FOCUS_INVISIBLE: 'unseen',
    DIALOG_ESCAPE_TRAP: 'box', CONTENT_STAYS_HIDDEN: 'ghost', TOUCH_TARGET_TOO_SMALL: 'tiny',
  })) {
    const found = bundle.violations.filter((v) => v.ruleId === rule && v.severity === 'blocker');
    assert.ok(found.some((v) => v.selector.includes(`#${id}`)), `${rule} on #${id}\n${list(bundle)}`);
    const at = found.find((v) => v.selector.includes(`#${id}`));
    assert.ok(page[at.sourceLoc.split(':')[1] - 1].includes(`id="${id}"`), `${rule} at ${at.sourceLoc}`);
    assert.ok(at.fix && at.mine && at.astSlice.jsxSnippet.includes(`id="${id}"`));
  }
  assert.ok(bundle.violations.some((v) => v.ruleId === 'CLS_BUDGET_EXCEEDED' && /jumps by 240px/.test(v.message)), list(bundle));
  assert.ok(bundle.metrics.maxCls > 0.01);
  assert.ok(bundle.violations.some((v) => v.ruleId === 'CONSOLE_OR_ASSET_ERROR' && v.message.includes('/no-such-picture.png')));
  assert.ok(bundle.violations.some((v) => v.ruleId === 'CONSOLE_OR_ASSET_ERROR' && v.message.includes('The harbour map is missing')));
  const wide = bundle.violations.filter((v) => v.ruleId === 'HORIZONTAL_OVERFLOW');
  assert.equal(wide.length, 1, 'one finding for all widths');
  assert.match(wide[0].message, /320, 360, 390, 768, 820, 1024, 1280, 1440, 1920 and 2560px/);
  const severities = bundle.violations.map((v) => v.severity);
  assert.deepEqual(severities, [...severities].sort(), 'blockers first');
});

test('text over pictures, text over text, and controls under something', async (t) => {
  const bundle = await check(t, { target: 'layers.html' });
  if (!bundle) return;
  const blockers = bundle.violations.filter((v) => v.severity === 'blocker').map((v) => `${v.ruleId} ${v.selector.match(/#[\w-]+/)?.[0]}`).sort();
  assert.deepEqual(blockers, ['CONTROL_COVERED #blocked', 'LOW_CONTRAST #lost', 'LOW_CONTRAST #washed', 'TEXT_COLLISION #snug', 'TEXT_COLLISION #upper'], list(bundle));
  assert.ok(bundle.violations.every((v) => v.fix && v.sourceLoc), list(bundle));
});

test('layers that are meant that way are left alone', async (t) => {
  const bundle = await check(t, { target: 'layers-good.html' });
  if (!bundle) return;
  assert.deepEqual(bundle.violations.filter((v) => v.severity === 'blocker' || /COLLISION|COVERED/.test(v.ruleId)), [], list(bundle));
});

test('the dark theme is measured too, whether the system or a button turns it on', async (t) => {
  for (const target of ['theme.html', 'toggle.html']) {
    const bundle = await check(t, { target });
    if (!bundle) return;
    assert.deepEqual(bundle.violations.map((v) => [v.ruleId, v.selector.includes('#dim'), v.viewport]), [['LOW_CONTRAST', true, 'desktop-1440-dark']], `${target}\n${list(bundle)}`);
    assert.match(bundle.violations[0].message, /In the dark theme/);
    assert.equal(bundle.themes, 2);
  }
});

test('colours that follow the scroll are not a theme, and are only judged as they are', async (t) => {
  const bundle = await check(t, { target: 'scroll-colours.html' });
  if (!bundle) return;
  assert.equal(bundle.themes, 1);
  assert.deepEqual(bundle.violations.filter((v) => v.ruleId === 'LOW_CONTRAST'), [], list(bundle));
});

test('a page wider than the phone is still measured there to the end', async (t) => {
  const bundle = await check(t, { target: 'wide-phone.html' });
  if (!bundle) return;
  assert.deepEqual(bundle.incomplete, []);
  assert.ok(bundle.violations.some((v) => v.ruleId === 'HORIZONTAL_OVERFLOW'), list(bundle));
});

test('focus that Tab cannot leave is a trap', async (t) => {
  const bundle = await check(t, { target: 'trap.html', changed: { fresh: false, files: [{ path: 'src/Other.tsx', status: 'A', lines: [[1, 9]] }] } });
  if (!bundle) return;
  assert.deepEqual(bundle.violations.filter((v) => v.severity === 'blocker').map((v) => [v.ruleId, v.selector]), [['FOCUS_TRAP', 'button#stuck']]);
  assert.equal(bundle.violations[0].mine, false, 'the page was like this before');
  assert.equal(bundle.changedSeen, false);
});

test('hostile data is tried, and nothing is ever written', async (t) => {
  const asked = [];
  const items = [{ id: 'a1', customer: 'Mara Lindqvist', status: 'paid' }, { id: 'b2', customer: 'Tobias Okafor', status: 'open' }];
  const server = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    if (req.url === '/broken') { res.writeHead(500, { 'content-type': 'text/html' }); return res.end('<h1>Out of order</h1>'); }
    if (req.url === '/away') { res.writeHead(302, { location: 'https://example.com/' }); return res.end(); }
    res.setHeader('content-type', req.url === '/api/orders' ? 'application/json' : 'text/html');
    res.end(req.url === '/api/orders' ? JSON.stringify({ items, total: 2 }) : readFileSync(join(fixtures, 'orders.html')));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://localhost:${server.address().port}`;

  const bundle = await check(t, { target: `${origin}/` });
  if (!bundle) return;
  assert.equal(bundle.chaos.dataSource, 'network');
  assert.equal(bundle.metrics.passesRun, 11, bundle.incomplete.join());
  assert.deepEqual(asked.filter((a) => !/^GET/.test(a)), [], 'the POST never left the browser');
  assert.ok(!bundle.violations.some((v) => /track/.test(v.message)), 'and is not held against the page');
  const of = (rule) => bundle.violations.filter((v) => v.ruleId === rule);
  assert.equal(of('CHAOS_ERROR_UNHANDLED')[0]?.chaosMode, 'network_jitter_500', list(bundle));
  assert.match(of('CHAOS_ERROR_UNHANDLED')[0].message, /Loading orders/);
  assert.match(of('CHAOS_DOM_STALL_UNVIRTUALIZED')[0]?.message ?? '', /With 1,200 rows/);
  assert.equal(of('HORIZONTAL_OVERFLOW')[0]?.chaosMode, 'extreme_strings', list(bundle));

  const broken = await check(t, { target: `${origin}/broken` });
  assert.deepEqual(broken.violations.map((v) => v.ruleId), ['PAGE_DID_NOT_LOAD']);
  assert.match(broken.violations[0].message, /500.*Out of order/);
  assert.equal((await check(t, { target: `${origin}/away` })).code, 'LOAD_FAILED');
});

test('mutated JSON keeps its shape', () => {
  const data = { items: [{ id: 'a1', name: 'Mara', status: 'open', avatar: 'https://x.test/a.png', created: '2026-01-02', price: '$14.20', color: '#fff', lines: [{ sku: 'k', label: 'Rope' }] }], total: 1, tags: ['Fresh fish'], page: { title: 'Orders' } };
  assert.deepEqual(mutateJson(data, 'zero_items'), { items: [], total: 0, tags: ['Fresh fish'], page: { title: 'Orders' } });
  const long = mutateJson(data, 'extreme_strings');
  const { name, avatar, lines, ...same } = long.items[0];
  assert.deepEqual(same, { id: 'a1', status: 'open', created: '2026-01-02', price: '$14.20', color: '#fff' });
  assert.ok(/Mara .{60}/.test(name) && /Rope .{60}/.test(lines[0].label) && /fish .{60}/.test(long.tags[0]) && /Orders .{60}/.test(long.page.title));
  assert.match(avatar, /missing/);
  const many = mutateJson(data, 'high_cardinality');
  assert.equal(many.items.length, 1200);
  assert.equal(new Set(many.items.map((i) => i.id)).size, 1200);
  assert.equal(many.total, 1200);
  assert.equal(mutateJson({ rows: [{ id: 1 }], hasMore: true }, 'high_cardinality').rows.length, 1, 'a server with pages sends one page');
  assert.deepEqual(mutateJson([{ id: 1 }], 'zero_items'), []);
  assert.deepEqual(data.items.length, 1, 'the original is untouched');
});

test('only reading is allowed out', () => {
  assert.ok(mayGo('GET') && mayGo('HEAD') && mayGo('OPTIONS'));
  assert.ok(mayGo('POST', JSON.stringify({ query: '# all\nquery Orders { orders { id } }' })));
  assert.ok(mayGo('POST', JSON.stringify([{ query: '{ me { id } }' }])));
  for (const query of ['mutation { pay }', ' subscription { x }', 'query A { a } mutation B { b }', 'shoes']) assert.ok(!mayGo('POST', JSON.stringify({ query })), query);
  assert.ok(!mayGo('POST', '{"a":1}') && !mayGo('POST', null) && !mayGo('DELETE', '{"query":"{ a }"}') && !mayGo('PUT'));
});

test('only this computer and only this project are opened', async () => {
  const run = (...args) => new Promise((done) => execFile(process.execPath, [command, ...args, '--out', join(scratch, 'refused')], (err, stdout) => done({ exit: err?.code ?? 0, bundle: JSON.parse(stdout) })));
  for (const args of [['https://example.com'], ['http://localhost.example.com'], ['http://localhost:9', '--routes', '//example.com/x'], ['../../design-check.test.mjs', '--root', fixtures], ['ftp://localhost/x']]) {
    const { exit, bundle } = await run(...args);
    assert.deepEqual([exit, bundle.code, bundle.verdict], [2, 'NOT_LOCAL', 'NO_SHIP'], args.join(' '));
  }
});

test('a source location never leads out of the project', async () => {
  const root = join(scratch, 'my project');
  mkdirSync(join(root, 'src'), { recursive: true });
  mkdirSync(join(root, 'node_modules/kit'), { recursive: true });
  mkdirSync(join(root, '.private'), { recursive: true });
  const code = 'const lower = 1;\nexport function Page() {\n  const list = () => (\n    <ul>\n      <li>One</li>\n    </ul>\n  );\n  return list();\n}\n';
  for (const file of ['src/Page.tsx', 'node_modules/kit/a.tsx', '.private/a.tsx', 'src/notes.txt', '../secret.tsx']) writeFileSync(join(root, file), code);
  writeFileSync(join(root, 'src/huge.tsx'), `${code}//${'x'.repeat(1024 * 1024)}`);
  symlinkSync(join(scratch, 'secret.tsx'), join(root, 'src/link.tsx'));
  symlinkSync(join(root, 'node_modules/kit/a.tsx'), join(root, 'src/kit.tsx'));
  const slice = await extractAstSliceFromLoc('src/Page.tsx:5:7', root);
  assert.equal(slice.ownerComponent, 'Page', 'not the plain variable around it');
  assert.deepEqual([slice.sliceStartLine, slice.sliceEndLine], [4, 6]);
  assert.match(slice.jsxSnippet, /^ {3}4 \| {5}<ul>/);
  for (const loc of ['../secret.tsx:1:1', join(scratch, 'secret.tsx:1:1'), 'src/link.tsx:1:1', 'src/kit.tsx:1:1', 'node_modules/kit/a.tsx:1:1', '.private/a.tsx:1:1', 'src/notes.txt:1:1', 'src/huge.tsx:1:1', 'src/Page.tsx:99:1', 'src/Page.tsx:0:1', 'src:1:1', '', null, 'nonsense']) {
    assert.equal(await extractAstSliceFromLoc(loc, root), null, String(loc));
  }
  const finder = createSourceFinder({ root });
  assert.equal(await finder.locate({ loc: '../secret.tsx:1:1', up: [] }), null);
  assert.deepEqual(await finder.locate({ loc: 'src/Page.tsx:5:7', up: [] }), { file: 'src/Page.tsx', line: 5, col: 7 });
});

test('changed style rules are found by their selectors', () => {
  const root = join(scratch, 'styles');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'a.css'), '.one { color: red; }\n.two, a:hover > .three::before {\n  color: blue;\n}\n@media (min-width: 9px) {\n  .four { &.five { top: 0; }\n  }\n}\n@keyframes rise { from { opacity: 0 } }\n.six { animation: rise 1s; }\n@theme { --c: red; }\n');
  const at = (...lines) => createSourceFinder({ root, changed: readChanged({ fresh: false, files: [{ path: 'a.css', status: 'M', lines }] }) }).selectors;
  assert.deepEqual(at([1, 1]), ['.one']);
  assert.deepEqual(at([3, 3]), ['.two', 'a > .three']);
  assert.deepEqual(at([6, 6]), ['.four.five']);
  assert.deepEqual(at([9, 9]), ['.six']);
  assert.deepEqual(at([11, 11]), ['*']);
});

test('React without stamps: file, line, component, and whose problem it is', async (t) => {
  const { createServer: createVite } = await import('vite');
  const { default: react } = await import('@vitejs/plugin-react');
  const root = join(fixtures, 'react-app');
  const vite = await createVite({ root, configFile: false, plugins: [react()], cacheDir: join(scratch, 'vite'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'silent' });
  await vite.listen();
  t.after(() => vite.close());
  const target = vite.resolvedUrls.local[0];
  const faint = (bundle, name) => bundle.violations.find((v) => v.ruleId === 'LOW_CONTRAST' && v.selector.includes(name));

  const css = await check(t, { target, root, changed: { fresh: false, files: [{ path: 'src/app.css', status: 'M', lines: [[3, 3]] }, { path: 'src/Card.tsx', status: 'M', lines: [[3, 3]] }] } });
  if (!css) return;
  assert.equal(faint(css, 'lede')?.sourceLoc, 'src/App.tsx:9:7', list(css));
  assert.equal(faint(css, 'berth')?.sourceLoc, 'src/Card.tsx:9:7');
  assert.equal(faint(css, 'berth').ownerComponent, 'Card');
  assert.match(faint(css, 'berth').message, /2 more like it/);
  assert.equal(faint(css, 'lede').mine, true, 'its rule was changed');
  assert.equal(faint(css, 'berth').mine, false, 'only another line of the file was changed');
  assert.equal(css.changedSeen, true);
  assert.deepEqual(css.sourcesSeen.filter((f) => f.endsWith('.tsx')).sort(), ['src/App.tsx', 'src/Card.tsx', 'src/main.tsx']);

  const jsx = await check(t, { target, root, changed: { fresh: false, files: [{ path: 'src/Card.tsx', status: 'M', lines: [[9, 9]] }] } });
  assert.equal(faint(jsx, 'berth').mine, true);
  assert.equal(faint(jsx, 'lede').mine, false);
});

test('a build error is quoted with its file', async (t) => {
  const { createServer: createVite } = await import('vite');
  const root = join(scratch, 'broken-app');
  cpSync(join(fixtures, 'react-app'), root, { recursive: true });
  writeFileSync(join(root, 'src/main.tsx'), 'export {};\nconst = 1;\n');
  const vite = await createVite({ root, configFile: false, cacheDir: join(scratch, 'vite2'), server: { port: 0, host: '127.0.0.1' }, logLevel: 'silent', optimizeDeps: { noDiscovery: true } });
  await vite.listen();
  t.after(() => vite.close());
  const bundle = await check(t, { target: vite.resolvedUrls.local[0], root, changed: { fresh: false, files: [] } });
  if (!bundle) return;
  assert.deepEqual(bundle.violations.map((v) => [v.ruleId, v.sourceLoc, v.mine]), [['BUILD_ERROR_OVERLAY', 'src/main.tsx:2:7', true]], list(bundle));
  assert.match(bundle.violations[0].message, /Expected identifier/);
  assert.ok(existsSync(join(scratch, `out-${runs}`, 'ui-proof-bundle.json')));
});
