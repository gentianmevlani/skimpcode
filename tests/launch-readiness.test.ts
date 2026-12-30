import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain build script
import { copyRuntime, minifyTree } from '../islx-commercial/scripts/minify-shipped.mjs';

describe('shipped code', () => {
  it('leaves comments, types, tests and maps behind and still runs', () => {
    const root = mkdtempSync(join(tmpdir(), 'skimpcode-ship-'));
    const from = join(root, 'pkg');
    mkdirSync(join(from, 'tests'), { recursive: true });
    writeFileSync(join(from, 'index.mjs'), '// private note\n/*! @license MIT */\nconst hiddenName = 20;\nexport const total = (n) => n + hiddenName;\n');
    for (const name of ['index.d.ts', 'index.mjs.map', 'README.md', 'tests/a.test.mjs']) writeFileSync(join(from, name), 'x');
    writeFileSync(join(from, 'manifest.json'), '{}');
    const to = join(root, 'out');
    copyRuntime(from, to);
    expect(minifyTree(to)).toBe(1);
    expect(readdirSync(to).sort()).toEqual(['index.mjs', 'manifest.json']);
    const code = readFileSync(join(to, 'index.mjs'), 'utf8');
    expect(code).not.toMatch(/private note|hiddenName/);
    expect(code).toContain('@license MIT');
    const script = "import('./index.mjs').then((m) => console.log(m.total(1)))";
    expect(execFileSync(process.execPath, ['-e', script], { cwd: to, encoding: 'utf8' }).trim()).toBe('21');
  });
});
