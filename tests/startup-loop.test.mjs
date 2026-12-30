import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { build } from 'esbuild';

// The kernel loads with a top-level await. In a bundle, two files that import each other and both sit behind that
// await wait for each other forever, and the desktop app never opens a window.
for (const core of ['packages/core', 'packages/compounding-engine/src/internal/packages/core']) {
  test(`${core} finishes loading once it is bundled`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'startup-loop-'));
    try {
      const outfile = join(dir, 'main.mjs');
      await build({
        stdin: { contents: "import './trust-root.mjs'; await import('./index.mjs'); console.log('loaded');", resolveDir: join(import.meta.dirname, '..', core) },
        bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
        banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      });
      const run = spawnSync(process.execPath, [outfile], { encoding: 'utf8', timeout: 20_000 });
      assert.match(run.stdout, /loaded/, run.stderr);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
