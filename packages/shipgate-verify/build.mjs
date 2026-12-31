#!/usr/bin/env node
/**
 * Builds the standalone publishable `@shipgate/verify` package in `dist/shipgate-verify`:
 *   - Copies required runtime modules and minifies every JS/MJS file (no comments or readable internal source).
 *   - Scrubs any developer-machine path literals and fails closed if `/Users/` appears anywhere in the bundle.
 *   - Emits `package.json`, `action.yml`, `README.md`, `NOTICE.md`, and `scripts/torture-test-approvals.sh`
 *     so the output folder serves BOTH as the npm package (`@shipgate/verify`) AND the public composite
 *     GitHub Action repository (`uses: gentianmevlani/shipgate-verify@v1`).
 */
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyRuntime, minifyTree } from '../../islx-commercial/scripts/minify-shipped.mjs';

const pkgDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(pkgDir, '../..');
const out = join(root, 'dist/shipgate-verify');

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'bin'), { recursive: true });

const REQUIRED_SIBLING_TREES = [
  'packages/shipgate-verify/bin',
  'packages/shipgate-verify/src',
  'packages/core',
  'packages/kernel',
  'packages/forge',
  'packages/prover-smt',
  'packages/codegen-wasm',
  'packages/workspace-host/src/rule-prover.mjs',
  'packages/workspace-host/src/rule-encode.mjs',
  'packages/compounding-engine/src/internal',
  'packages/crux-engine/src/structured-ts-compiler.mjs',
  'packages/crux-engine/src/candidate-compiler.mjs',
];

for (const rel of REQUIRED_SIBLING_TREES) {
  const src = join(root, rel);
  if (!existsSync(src)) throw new Error(`Missing required source for @shipgate/verify package: ${rel}`);
  copyRuntime(src, join(out, rel));
}
rmSync(join(out, 'packages/compounding-engine/src/internal/packages'), { recursive: true, force: true });

// Scrub machine-local fallback path in `isl-bridge.mjs` before minification
const islBridgeOut = join(out, 'packages/core/isl-bridge.mjs');
if (existsSync(islBridgeOut)) {
  const cleaned = readFileSync(islBridgeOut, 'utf8').replace(
    /\/Users\/[^\s'"]+/g,
    '/nonexistent/isl-core/index.js',
  );
  writeFileSync(islBridgeOut, cleaned, 'utf8');
}

// Minify all shipped runtime scripts
minifyTree(join(out, 'packages'));

writeFileSync(
  join(out, 'bin/shipgate-verify.mjs'),
  "#!/usr/bin/env node\nimport '../packages/shipgate-verify/bin/shipgate-verify.mjs';\n",
  { encoding: 'utf8', mode: 0o755 },
);
chmodSync(join(out, 'bin/shipgate-verify.mjs'), 0o755);
writeFileSync(
  join(out, 'index.mjs'),
  "export * from './packages/shipgate-verify/src/index.mjs';\n",
  'utf8',
);

const srcPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const tsVersion = rootPkg.devDependencies?.typescript || '^5.8.0';

const publishManifest = {
  name: '@shipgate/verify',
  version: '1.1.0',
  description: srcPkg.description,
  type: 'module',
  license: 'SEE LICENSE IN LICENSE.md',
  bin: {
    'shipgate-verify': './bin/shipgate-verify.mjs',
    verify: './bin/shipgate-verify.mjs',
  },
  exports: {
    '.': './index.mjs',
  },
  files: ['bin', 'index.mjs', 'packages', 'action.yml', 'README.md', 'LICENSE.md', 'NOTICE.md'],
  dependencies: {
    typescript: tsVersion,
  },
  optionalDependencies: {
    'playwright-core': rootPkg.devDependencies?.['playwright-core'] || '^1.52.0',
  },
  engines: {
    node: '>=20.20.2',
  },
  os: ['darwin', 'linux'],
  keywords: ['shipgate', 'formal-verification', 'smt', 'z3', 'cvc5', 'wasm', 'github-action', 'ci-gate'],
};

writeFileSync(join(out, 'package.json'), `${JSON.stringify(publishManifest, null, 2)}\n`, 'utf8');

// Composite GitHub Action: ensure `typescript` is installed once inside action_path if running from raw git checkout
const rawAction = readFileSync(join(pkgDir, 'action.yml'), 'utf8');
const standaloneAction = rawAction.replace(
  '  steps:\n',
  [
    '  steps:',
    '    - name: Ensure TypeScript AST parser in action runtime',
    '      shell: bash',
    '      run: |',
    '        if [ ! -d "${{ github.action_path }}/node_modules/typescript" ]; then',
    '          npm install --prefix "${{ github.action_path }}" --no-save --no-audit --no-fund typescript@5.9.3 >/dev/null',
    '        fi',
    '',
  ].join('\n'),
);
writeFileSync(join(out, 'action.yml'), standaloneAction, 'utf8');
cpSync(join(pkgDir, 'README.md'), join(out, 'README.md'));
cpSync(join(root, 'islx-commercial/EULA.md'), join(out, 'LICENSE.md'));
cpSync(join(root, 'NOTICE.md'), join(out, 'NOTICE.md'));
if (existsSync(join(pkgDir, 'examples/dogfood-compliance-receipt.json'))) {
  mkdirSync(join(out, 'examples'), { recursive: true });
  cpSync(join(pkgDir, 'examples/dogfood-compliance-receipt.json'), join(out, 'examples/dogfood-compliance-receipt.json'));
}

// Include standalone torture-test script & Linux x86_64 ubuntu-latest CI workflow for the public Action repo
mkdirSync(join(out, 'scripts'), { recursive: true });
const tortureSh = readFileSync(join(root, 'scripts/ci/torture-test-approvals.sh'), 'utf8')
  .replace('REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"', 'REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"')
  .replace('CLI="$REPO_ROOT/packages/shipgate-verify/bin/shipgate-verify.mjs"', 'CLI="$REPO_ROOT/bin/shipgate-verify.mjs"');
writeFileSync(join(out, 'scripts/torture-test-approvals.sh'), tortureSh, { encoding: 'utf8', mode: 0o755 });
chmodSync(join(out, 'scripts/torture-test-approvals.sh'), 0o755);

mkdirSync(join(out, '.github/workflows'), { recursive: true });
writeFileSync(
  join(out, '.github/workflows/ci.yml'),
  [
    'name: Verify Linux x86_64 Solvers & Torture-Test Approvals',
    'on:',
    '  push:',
    '    branches: [main]',
    '  pull_request:',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  linux-x64-gate:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: "22"',
    '      - run: npm install --no-audit --no-fund',
    '      - name: Install checksum-pinned Linux x86_64 Z3 4.16.0 and cvc5 1.3.4',
    '        run: node ./bin/shipgate-verify.mjs install-solvers --export-github-env',
    '      - name: Run approvals.json torture suite on real GitHub ubuntu-latest (Linux x86_64)',
    '        run: bash ./scripts/torture-test-approvals.sh',
    '',
  ].join('\n'),
  'utf8',
);

// Fail-closed leak audit: ensure zero `/Users/` paths or private keys exist anywhere in `dist/shipgate-verify`
function assertCleanTree(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      assertCleanTree(full);
    } else if (entry.isFile()) {
      const content = readFileSync(full, 'utf8');
      if (/\/Users\/[A-Za-z0-9_-]+/.test(content)) {
        throw new Error(`Path leak detected in ${full}`);
      }
      if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(content) && !full.endsWith('static-check.mjs')) {
        throw new Error(`Private key pattern detected in ${full}`);
      }
    }
  }
}
assertCleanTree(out);

console.log(`Built minified, leak-checked @shipgate/verify@${publishManifest.version} -> ${out}`);
