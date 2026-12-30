import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { claimStateDir, releaseStateDir } from '../electron/state-dir-lock';

it('lets one live process own a state dir and takes over a dead owner', () => {
  const dir = mkdtempSync(join(tmpdir(), 'state-lock-'));
  try {
    expect(claimStateDir(dir)).toEqual({ ok: true });
    expect(claimStateDir(dir)).toEqual({ ok: true }); // same process again
    expect(claimStateDir(dir, 999_999_1)).toEqual({ ok: false, ownerPid: process.pid });

    releaseStateDir(dir, 999_999_1); // not the owner: no-op
    expect(readFileSync(join(dir, 'owner.pid'), 'utf8')).toBe(String(process.pid));

    writeFileSync(join(dir, 'owner.pid'), '999999'); // crashed owner
    expect(claimStateDir(dir, 4242)).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'owner.pid'), 'utf8')).toBe('4242');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
