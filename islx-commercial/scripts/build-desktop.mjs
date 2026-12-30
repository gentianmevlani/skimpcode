#!/usr/bin/env node
/**
 * Builds the Unified SkimpCode + Jargonaut Desktop (`dist-desktop/`) for `pnpm run desktop`
 * without modifying frozen RC1 `islx/` (`dist-islx/`).
 */
import { buildNative } from './build-native.mjs';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';
import react from '@vitejs/plugin-react';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const commRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(commRoot, '..');
const outDir = process.env.ISLX_DESKTOP_DIST
  ? resolve(process.env.ISLX_DESKTOP_DIST)
  : join(repoRoot, 'dist-desktop');
const vendor = (name) => join(repoRoot, 'vendor', '@wholestack', name, 'index.mjs');
// VibeCheck and Volition core are optional: bundled when vendor/ has them, otherwise left to the app's guarded import.
const optionalVendor = ['vibecheck', 'volition-core'];
const vendored = optionalVendor.filter((name) => existsSync(vendor(name)));

const businessAliases = {
  // My Business's halves outside the page; typechecked through their .d.ts (see mount.d.ts).
  '@skimpcode/my-business-host': join(repoRoot, 'src/workspace/morf-business/host.ts'),
  '@skimpcode/my-business-bridges': join(repoRoot, 'src/workspace/morf-business/bridges.ts'),
};

const nodeCommon = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  logLevel: 'warning',
  external: ['electron', 'playwright-core', 'fsevents', 'better-sqlite3', 'kokoro-js', '@huggingface/transformers', '@electric-sql/pglite', ...optionalVendor.filter((name) => !vendored.includes(name)).map((name) => `@wholestack/${name}`)],
  alias: {
    ...businessAliases,
    ...Object.fromEntries(vendored.map((name) => [`@wholestack/${name}`, vendor(name)])),
  },
  absWorkingDir: repoRoot,
};

const esmBanner =
  "import { createRequire as __islxReq } from 'node:module'; import { fileURLToPath as __islxUrl } from 'node:url'; import { dirname as __islxDir } from 'node:path'; const require = __islxReq(import.meta.url); const __filename = __islxUrl(import.meta.url); const __dirname = __islxDir(__filename);";

// 1. Unified Electron Main Process (ESM for Electron 44+, supporting top-level await in packages/core)
await build({
  ...nodeCommon,
  format: 'esm',
  minify: true,
  banner: { js: esmBanner },
  entryPoints: [join(commRoot, 'surfaces', 'desktop-main.ts')],
  outfile: join(outDir, 'electron', 'main.mjs'),
});
// The browser check of a page runs in its own process, beside main.mjs (electron/design-loop.ts).
await build({
  ...nodeCommon,
  external: [...nodeCommon.external, 'typescript'],
  format: 'esm',
  minify: true,
  banner: { js: esmBanner },
  entryPoints: [join(repoRoot, 'electron', 'design-check.mjs')],
  outfile: join(outDir, 'electron', 'design-check.mjs'),
});
await cp(join(repoRoot, 'packages/pilot-fix/view'), join(outDir, 'electron/pilot-layout'), { recursive: true });
// Runtime folders read beside main.mjs. The open-source export leaves site-showcases out.
for (const dir of ['workspace-landings', 'workspace-apps', 'site-taste', 'site-showcases', 'design-starter', 'eomd']) {
  if (existsSync(join(repoRoot, 'electron', dir))) await cp(join(repoRoot, 'electron', dir), join(outDir, 'electron', dir), { recursive: true, filter: (file) => !/[\\/](?:node_modules|dist)$/.test(file) });
}

await buildNative({ repoRoot, outDir, build });

// 2. Unified Sandboxed Preload (imports ONLY electron at runtime)
await build({
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['electron'],
  alias: businessAliases,
  logLevel: 'warning',
  entryPoints: [join(commRoot, 'surfaces', 'desktop-preload.ts')],
  outfile: join(outDir, 'electron', 'preload.cjs'),
});

// 3. Unified Renderer (Agent Workspace + Jargonaut Areas + SkimpCode Studio + Living Wallpaper)
await viteBuild({
  root: join(commRoot, 'ui'),
  base: './',
  plugins: [react()],
  // My Business's database engine (src/workspace/morf-business/.../business-store.worker.ts) loads PGlite's split chunks.
  worker: { format: 'es' },
  resolve: {
    alias: [
      // My Business (Morf's business workspace); typechecked through mount.d.ts, see that file.
      { find: /^@skimpcode\/my-business$/, replacement: join(repoRoot, 'src/workspace/morf-business/mount.tsx') },
      ...(existsSync(join(repoRoot, 'vendor/@wholestack/vibecheck/reality-types.mjs'))
        ? [
            {
              find: '@wholestack/vibecheck/reality-types',
              replacement: join(repoRoot, 'vendor/@wholestack/vibecheck/reality-types.mjs'),
            },
          ]
        : [
            {
              find: '@wholestack/vibecheck/reality-types',
              replacement: join(repoRoot, 'src/workspace/morf-business/packages/vibecheck/src/reality/types.ts'),
            },
          ]),
      {
        find: /^pele$/,
        replacement: 'pele/core',
      },
    ],
  },
  logLevel: 'warn',
  build: {
    outDir: join(outDir, 'renderer'),
    emptyOutDir: true,
  },
});

console.log(`built Unified SkimpCode + Jargonaut Desktop -> ${outDir}`);
