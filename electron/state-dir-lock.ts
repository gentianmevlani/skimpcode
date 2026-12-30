/**
 * One SkimpCode process may write a state dir: its ledger refuses a writer whose view is stale.
 * Chromium's single-instance lock lives in userData, so `--user-data-dir` (or a dev build beside the
 * packaged app) gets past it while still sharing the same state dir. This lock is on the state dir itself.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
};

/** Claims `stateDir` for this process; returns the other owner's pid when a live process holds it. */
export function claimStateDir(stateDir: string, pid = process.pid): { ok: true } | { ok: false; ownerPid: number } {
  const lock = join(stateDir, 'owner.pid');
  mkdirSync(stateDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      writeFileSync(lock, String(pid), { flag: 'wx', mode: 0o600 });
      process.once('exit', () => releaseStateDir(stateDir, pid));
      return { ok: true };
    } catch {
      let owner = 0;
      try {
        owner = Number.parseInt(readFileSync(lock, 'utf8'), 10);
      } catch {
        continue;
      }
      if (owner === pid) return { ok: true };
      // ponytail: pid liveness only; a crashed owner's pid reused by another process blocks launch until owner.pid is deleted.
      if (owner > 0 && alive(owner)) return { ok: false, ownerPid: owner };
      rmSync(lock, { force: true });
    }
  }
  return { ok: false, ownerPid: 0 };
}

export function releaseStateDir(stateDir: string, pid = process.pid): void {
  const lock = join(stateDir, 'owner.pid');
  try {
    if (readFileSync(lock, 'utf8') === String(pid)) rmSync(lock, { force: true });
  } catch {
    // Already gone
  }
}
