// The design lint: what it must catch, and what looks alike and must stay silent. A false blocker costs an unwanted edit.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isUiFile, lintDesign, readDesignSystem } from '../electron/design-starter/scripts/design-lint.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'design-lint-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

let made = 0;
function project(files) {
  const root = join(scratch, `p${made++}`);
  mkdirSync(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const TOKENS = ':root { --surface-0: #101014; --surface-1: #18181d; --text-1: #f4f4f5; --text-2: #a1a1aa; --accent: #d97706; --line: #2a2a31; }';
const react = { 'package.json': '{"dependencies":{"react":"19.0.0","tailwindcss":"4.0.0","lucide-react":"1.0.0"}}', 'src/tokens.css': TOKENS };
const SYSTEM = readDesignSystem(project(react));
const plain = readDesignSystem(project({ 'package.json': '{"dependencies":{"react":"19.0.0"}}' }));

const lint = (path, after, { before = null, system = SYSTEM } = {}) => lintDesign({ files: [{ path, before, after }], system });
const jsx = (body, top = '') => `${top}\nexport function Berths() {\n  return (\n    ${body}\n  );\n}\n`;
const has = (found, rule) => found.filter((v) => v.ruleId === rule);
const longIcon = `<svg viewBox="0 0 24 24" width="24" height="24">${'\n<path d="M4 12h16" />'.repeat(12)}\n</svg>`;
const LOAD = "const { data = [] } = useQuery({ queryKey: ['b'], queryFn: load });";
const list = (head, body) => `import { useQuery } from '@tanstack/react-query';\nexport function Berths() {\n  ${head}\n  ${body}\n}\n`;

/** rule, severity, [file, text that must be found], [file, text that must stay silent]... */
const RULES = [
  ['raw-color', 'blocker', ['src/A.tsx', jsx('<p style={{ color: "#a1a1aa" }}>Berth 4</p>')],
    ['src/A.tsx', jsx('<p style={{ color: "var(--text-2)" }}>Berth 4</p>')], ['src/a.css', '.card { --glow: #ff8800; }'], ['src/a.css', '.x { mask: linear-gradient(#000, transparent); }'],
    ['src/a.css', '/* #ff8800 */ .x { color: var(--accent, #d97706); }'], ['src/BrandLogo.tsx', jsx('<svg viewBox="0 0 24 24"><path fill="#ea4335" d="M1 1h2" /></svg>')]],
  ['arbitrary-value', 'blocker', ['src/A.tsx', jsx('<div className="flex w-[347px]">Berth 4</div>')],
    ['src/A.tsx', jsx('<div className="w-[calc(100%-2rem)] border-[1px] grid-cols-[1fr_auto] max-h-[80vh]">Berth 4</div>')], ['src/components/ui/a.tsx', jsx('<div className="w-[347px]">Berth 4</div>')]],
  ['inline-svg', 'blocker', ['src/A.tsx', jsx(longIcon)], ['src/A.tsx', jsx('<svg viewBox="0 0 24 24"><path d="M4 12h16" /></svg>')], ['src/TideChart.tsx', jsx(longIcon)]],
  ['unsized-img', 'blocker', ['src/A.tsx', jsx('<main><img src="/quay.webp" alt="The quay" /></main>')],
    ['src/A.tsx', jsx('<main><img src="/quay.webp" alt="The quay" width={800} height={400} /></main>')], ['src/A.tsx', jsx('<main><img src="/quay.webp" alt="The quay" className="aspect-video w-full" /></main>')],
    ['src/A.tsx', jsx('<main><img src="/quay.webp" alt="The quay" {...rest} /></main>')], ['src/A.tsx', jsx('<main><img src="/quay.webp" alt="The quay" className="quay-photo" /></main>')]],
  ['img-alt', 'blocker', ['src/A.tsx', jsx('<img src="/quay.webp" width={8} height={4} />')], ['src/A.tsx', jsx('<img src="/quay.webp" alt="" width={8} height={4} />')], ['src/A.tsx', jsx('<img {...photo} />')]],
  ['icon-button-name', 'blocker', ['src/A.tsx', jsx('<button type="button"><X /></button>', "import { X } from 'lucide-react';")],
    ['src/A.tsx', jsx('<button type="button" aria-label="Close"><X /></button>', "import { X } from 'lucide-react';")], ['src/A.tsx', jsx('<button type="button"><X /> Close</button>', "import { X } from 'lucide-react';")],
    ['src/A.tsx', jsx('<button type="button"><X /><span className="sr-only">Close</span></button>', "import { X } from 'lucide-react';")], ['src/A.tsx', jsx('<button type="button">{children}</button>')]],
  ['no-focus-style', 'blocker', ['src/a.css', 'button { outline: none; }'], ['src/a.css', 'button { outline: none; } button:focus-visible { box-shadow: 0 0 0 2px var(--accent); }'], ['src/a.css', '[tabindex="-1"] { outline: none; }']],
  ['missing-state', 'blocker', ['src/A.tsx', list(LOAD, 'return <ul>{data.map((b) => <li key={b.id}>{b.name}</li>)}</ul>;')],
    ['src/A.tsx', list("const { data = [], isPending, error } = useQuery({ queryKey: ['b'], queryFn: load });", 'if (isPending) return <p>Loading berths</p>;\n  if (error) return <p>That failed. Try again.</p>;\n  if (!data.length) return <p>No berths yet.</p>;\n  return <ul>{data.map((b) => <li key={b.id}>{b.name}</li>)}</ul>;')],
    ['src/A.tsx', list(LOAD, 'return <Rows rows={data} />;')], ['src/A.tsx', list("const data = ['a', 'b'];", 'return <ul>{data.map((b) => <li key={b}>{b}</li>)}</ul>;')]],
  ['banned-copy', 'blocker', ['src/A.tsx', jsx('<h1>Seamlessly unleash your fleet</h1>')],
    ['src/A.tsx', jsx('<h1>Lift out on Tuesday at 14:20</h1>', "const seamless = true; // unleash")], ['src/A.tsx', jsx('<a href="https://acme.dev/unleash">Harbour rules</a>')], ['src/A.tsx', jsx('<code>unleash --next-gen</code>')]],
  ['placeholder-image', 'warning', ['src/A.tsx', jsx('<img src="https://picsum.photos/800/400" alt="The quay" width={800} height={400} />')], ['src/A.tsx', jsx('<img src="/media/quay.webp" alt="The quay" width={800} height={400} />')]],
  ['icon-card-grid', 'warning', ['src/A.tsx', jsx(`<div className="grid grid-cols-3">${'<div><Anchor /><h3>Lifts</h3><p>Up to 40 t.</p></div>'.repeat(3)}</div>`, "import { Anchor } from 'lucide-react';")],
    ['src/A.tsx', jsx(`<div className="grid grid-cols-3">${'<div><h3>Lifts</h3><p>Up to 40 t.</p></div>'.repeat(3)}</div>`)]],
  ['layout-transition', 'warning', ['src/a.css', '.drawer { transition: height 200ms; }'], ['src/a.css', '.drawer { transition: transform 200ms, opacity 200ms; }']],
  ['fixed-width', 'warning', ['src/a.css', '.panel { width: 620px; }'], ['src/a.css', '.panel { width: 620px; max-width: 100%; }'], ['src/a.css', '.panel { width: 320px; }'], ['src/a.css', '@media (min-width: 900px) { .panel { width: 620px; } }']],
  ['motion-no-reduce', 'warning', ['src/a.css', '@keyframes drift { to { transform: translateX(9px); } } .boat { animation: drift 3s infinite; }'],
    ['src/a.css', '@keyframes drift { to { transform: translateX(9px); } } .boat { animation: drift 3s infinite; } @media (prefers-reduced-motion: reduce) { * { animation: none; } }'], ['src/a.css', '@keyframes spin { to { transform: rotate(1turn); } } .spinner { animation: spin 1s infinite; }']],
];

for (const [rule, severity, [path, bad], ...good] of RULES) {
  test(`${rule}: found, and not cried wolf`, async () => {
    const found = has(await lint(path, bad), rule);
    assert.equal(found.length >= 1, true, `${rule} missed:\n${bad}`);
    assert.equal(found[0].severity, severity);
    assert.match(found[0].sourceLoc, new RegExp(`^${path.replace('.', '\\.')}:\\d+:\\d+$`));
    assert.ok(found[0].message && found[0].fix);
    for (const [file, text] of good) assert.deepEqual(has(await lint(file, text), rule), [], `false alarm in ${file}:\n${text}`);
    // A comment on the line above silences any rule.
    const line = Number(found[0].sourceLoc.split(':')[1]);
    const lines = bad.split('\n');
    lines.splice(line - 1, 0, '/* design-check-ignore */');
    if (path.endsWith('.css')) assert.deepEqual(has(await lint(path, lines.join('\n')), rule), []);
  });
}

test('a raw colour names the token that matches it', async () => {
  const [found] = has(await lint('src/A.tsx', jsx('<p style={{ color: "#a1a1aa" }}>Berth 4</p>')), 'raw-color');
  assert.match(found.fix, /var\(--text-2\), which is the same colour/);
  assert.equal(found.ownerComponent, 'Berths');
});

test('a comment on the same line silences it too', async () => {
  assert.deepEqual(await lint('src/A.tsx', jsx('<p style={{ color: "#a1a1aa" }}>Berth 4</p> {/* design-check-ignore: the brand\'s own grey */}')), []);
});

test('missing-state: rows from a plain fetch, however the setter is handed over', async () => {
  const page = (load, body) => `export function Berths() {\n  const [rows, setRows] = useState([]);\n  const [failed, setFailed] = useState(false);\n  useEffect(() => { ${load} }, []);\n  ${body}\n}\n`;
  const rows = 'return <ul>{rows.map((r) => <li key={r.id}>{r.name}</li>)}</ul>;';
  for (const load of ["fetch('/b').then((r) => r.json()).then(setRows);", "fetch('/b').then((r) => r.json()).then((d) => setRows(d));"]) assert.match(has(await lint('src/A.tsx', page(load, rows)), 'missing-state')[0]?.message ?? '', /no loading, empty or error state/);
  const handled = page("fetch('/b').then((r) => r.json()).then(setRows).catch(() => setFailed(true));", `if (failed) return <p>That failed. Try again.</p>;\n  if (!rows.length) return <p>Loading berths</p>;\n  ${rows}`);
  assert.deepEqual(has(await lint('src/A.tsx', handled), 'missing-state'), []);
});

test('no-tokens: many colours and nothing named', async () => {
  const many = Array.from({ length: 9 }, (_, i) => `.c${i} { color: #${i}a${i}b${i}c; }`).join('\n');
  assert.equal(has(await lint('src/a.css', many, { system: plain }), 'no-tokens').length, 1);
  assert.deepEqual(has(await lint('src/a.css', many), 'no-tokens'), []);
});

test('only what this change added counts', async () => {
  const old = jsx('<h1>Unleash your fleet</h1>');
  assert.deepEqual(await lint('src/A.tsx', `\n\n${old.replace('    <h1>', '        <h1>')}`, { before: old }), [], 'moved or indented again');
  const moved = await lintDesign({ system: SYSTEM, files: [{ path: 'src/A.tsx', before: old, after: jsx('<h1>Lifts</h1>') }, { path: 'src/B.tsx', before: null, after: old }] });
  assert.deepEqual(has(moved, 'banned-copy'), [], 'moved to another file');
  assert.equal(has(await lint('src/A.tsx', old, { before: jsx('<h1>Lifts</h1>') }), 'banned-copy').length, 1);
});

test('house style: what a file already does three times is only a warning', async () => {
  const row = (n) => `.r${n} { color: #${n}${n}ff${n}${n}; }`;
  const before = [1, 2, 3].map(row).join('\n');
  assert.deepEqual(has(await lint('src/a.css', `${before}\n${row(4)}`, { before }), 'raw-color').map((v) => v.severity), ['warning']);
});

test('broken files never throw', async () => {
  for (const [path, text] of [['src/A.tsx', 'export function A() { return <div className="w-[347px'], ['src/a.css', '.x { color: #fff; .y {'], ['a.html', '<main><img src="x"'], ['src/A.vue', '<template><div :class="{'], ['src/A.tsx', '']]) assert.ok(Array.isArray(await lint(path, text)));
});

test('which files count', () => {
  for (const path of ['src/A.tsx', 'index.html', 'src/a.scss', 'app/page.js', 'src/A.vue', 'src/App.js']) assert.equal(isUiFile(path), true, path);
  for (const path of ['src/a.ts', 'src/A.test.tsx', 'src/A.stories.tsx', 'dist/index.html', 'node_modules/x/a.css', 'server/routes.js', 'vendor/a.css', '.next/page.html']) assert.equal(isUiFile(path), false, path);
});

test('readDesignSystem: Next, Vite, HTML, an empty folder and a monorepo', () => {
  const next = readDesignSystem(project({ 'package.json': '{"scripts":{"dev":"next dev"},"dependencies":{"next":"16.0.0","react":"19.0.0"}}', 'app/globals.css': `@import "tailwindcss";\n${TOKENS}`, 'components/ui/button.tsx': 'export const Button = () => <button />;' }));
  assert.deepEqual([next.framework, next.tailwind, next.tokenFiles, next.componentDir, next.components], ['next', true, ['app/globals.css'], 'components/ui', ['Button']]);
  assert.deepEqual([SYSTEM.framework, SYSTEM.tailwind, SYSTEM.icons, SYSTEM.tokens.length, SYSTEM.web, SYSTEM.empty], ['react', true, 'lucide-react', 6, true, false]);
  const html = readDesignSystem(project({ 'index.html': '<html data-look="editorial"><body>Hi</body></html>' }));
  assert.deepEqual([html.framework, html.look, html.web], ['html', 'editorial', true]);
  const empty = readDesignSystem(project({ 'README.md': '# Soon', '.gitignore': 'x' }));
  assert.deepEqual([empty.empty, empty.web, empty.framework], [true, false, null]);
  const mono = readDesignSystem(project({ 'package.json': '{"private":true}', 'apps/web/package.json': '{"dependencies":{"vue":"3.0.0"}}', 'apps/web/src/a.css': TOKENS }));
  assert.deepEqual([mono.framework, mono.tokenFiles], ['vue', ['apps/web/src/a.css']]);
  assert.equal(readDesignSystem(join(scratch, 'not-there')).web, false);
});

test('the command stops a build, also without TypeScript', () => {
  const root = project({ ...react, 'src/A.tsx': jsx('<img src="/quay.webp" width={8} height={4} />'), 'src/a.css': 'button { outline: none; }' });
  mkdirSync(join(root, 'scripts'));
  cpSync(fileURLToPath(new URL('../electron/design-starter/scripts/design-lint.mjs', import.meta.url)), join(root, 'scripts/design-lint.mjs'));
  const run = (...args) => spawnSync(process.execPath, ['scripts/design-lint.mjs', ...args], { cwd: root, encoding: 'utf8' });
  const all = run();
  assert.equal(all.status, 1);
  assert.match(all.stdout, /src\/a\.css:1 {2}"button" hides the focus outline/);
  assert.match(all.stderr, /TypeScript is not installed/);
  assert.ok(JSON.parse(run('--json').stdout).every((v) => v.ruleId && v.sourceLoc));
  writeFileSync(join(root, 'src/a.css'), 'button:focus-visible { outline: 2px solid var(--accent); }');
  assert.equal(run().status, 0);
  assert.equal(run('nowhere').status, 2);
});
