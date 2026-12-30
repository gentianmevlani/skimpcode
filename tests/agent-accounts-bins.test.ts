import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
const { versionManagerBins } = await import('../electron/creative-subscription');

describe('CLI lookup under Node version managers', () => {
  it('finds npm globals in fnm and nvm installs, newest Node first', () => {
    const home = mkdtempSync(join(tmpdir(), 'bins-'));
    for (const v of ['v20.9.0', 'v20.20.2', 'v9.1.0']) mkdirSync(join(home, '.local/share/fnm/node-versions', v, 'installation/bin'), { recursive: true });
    mkdirSync(join(home, '.nvm/versions/node/v22.1.0/bin'), { recursive: true });
    writeFileSync(join(home, '.local/share/fnm/node-versions/v20.20.2/installation/bin/opencode'), '');
    const dirs = versionManagerBins(home);
    const fnm = dirs.filter((d) => d.includes('fnm/node-versions'));
    expect(fnm.map((d) => d.split('/').at(-3))).toEqual(['v20.20.2', 'v20.9.0', 'v9.1.0']);
    expect(dirs).toContain(join(home, '.nvm/versions/node/v22.1.0/bin'));
  });
});
