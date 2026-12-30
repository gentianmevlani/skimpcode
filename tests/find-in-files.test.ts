import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findInFiles, parseHits } from '../electron/find-in-files';

describe('find in files', () => {
  it('parses rg/git grep lines and caps per file', () => {
    const out = Array.from({ length: 30 }, (_, i) => `./src/a.ts:${i + 1}:const Foo = ${i}`).join('\n') + '\nb.ts:3:foo()';
    const hits = parseHits(out, 'foo');
    expect(hits.filter(h => h.path === 'src/a.ts')).toHaveLength(20);
    expect(hits.at(-1)).toEqual({ path: 'b.ts', line: 3, text: 'foo()', idx: 0 });
  });
  it('searches a real folder', async () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'fif-'));
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'x.ts'), 'one\nconst needleValue = 1;\n');
    const hits = await findInFiles(dir, 'NEEDLEvalue');
    expect(hits).toEqual([{ path: 'src/x.ts', line: 2, text: 'const needleValue = 1;', idx: 6 }]);
  });
  it('searches a folder without git when ripgrep is not installed', async () => {
    const dir = mkdtempSync(join(os.tmpdir(), 'fif-'));
    writeFileSync(join(dir, 'x.ts'), 'const needleValue = 1;\n');
    expect(await findInFiles(dir, 'needle', null)).toEqual([{ path: 'x.ts', line: 1, text: 'const needleValue = 1;', idx: 6 }]);
    expect(await findInFiles(dir, 'absent', null)).toEqual([]);
  });
});
