import { spawn, type SpawnOptions } from 'node:child_process';
import { existsSync as fsExistsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export interface EditorChildLike {
  once(event: 'spawn' | 'error', listener: (...args: unknown[]) => void): unknown;
  unref?: () => void;
}

/**
 * Launches `targetPath` (supporting optional `:line` / `:line:col` suffix or explicit `line` number via `--goto`)
 * in `cursor` -> `code` -> `shell.openPath`, attaching `'error'` and awaiting `'spawn'` so missing binaries never
 * emit an uncaught `ENOENT` crash in the Electron main process.
 */
export async function openInExternalEditor(
  targetPath: unknown,
  lineArg: unknown,
  opts: {
    readonly activeRepoRoot: string;
    readonly spawnFn?: (command: string, args: readonly string[], options: SpawnOptions) => EditorChildLike;
    readonly openPath: (path: string) => Promise<string>;
    readonly existsSync?: (path: string) => boolean;
  },
): Promise<{ readonly ok: true; readonly openedWith: string }> {
  const checkExists = opts.existsSync ?? fsExistsSync;
  const raw = typeof targetPath === 'string' && targetPath.startsWith('/') ? targetPath : opts.activeRepoRoot;
  let filePath = raw;
  let lineNum: number | null =
    typeof lineArg === 'number' && Number.isInteger(lineArg) && lineArg > 0 ? lineArg : null;
  let colNum: number | null = null;

  const lineMatch = /^(\/.+):(\d+)(?::(\d+))?$/.exec(raw);
  if (lineMatch && !checkExists(raw)) {
    filePath = lineMatch[1]!;
    if (lineNum === null) lineNum = Number(lineMatch[2]);
    if (lineMatch[3]) colNum = Number(lineMatch[3]);
  }

  const gotoArg = lineNum ? (colNum ? `${filePath}:${lineNum}:${colNum}` : `${filePath}:${lineNum}`) : null;
  const spawnFn = opts.spawnFn ?? ((cmd, args, options) => spawn(cmd, args, options));

  for (const bin of ['cursor', 'code']) {
    const args = gotoArg ? ['--goto', gotoArg] : [filePath];
    const launched = await new Promise<boolean>((done) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        done(ok);
      };
      try {
        const child = spawnFn(bin, args, { detached: true, stdio: 'ignore' });
        child.once('error', () => finish(false));
        child.once('spawn', () => {
          child.unref?.();
          finish(true);
        });
      } catch {
        finish(false);
      }
    });
    if (launched) return { ok: true, openedWith: bin };
  }

  await opts.openPath(filePath);
  return { ok: true, openedWith: 'finder' };
}

/**
 * Resolves the WholeStack Core root directory consistently with `shared/isl/fullstack-compile.mjs`:
 * `SKIMPCODE_ISL_CORE` -> `JARGONAUT_WHOLESTACK_ROOT` -> sibling `../wholestack-core` -> `~/dev/wholestack-core`.
 */
export function resolveWholestackRoot(opts: {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly engineRepoRoot: string;
  readonly homeDir: string;
  readonly existsSync?: (path: string) => boolean;
}): string {
  const env = opts.env ?? process.env;
  const checkExists = opts.existsSync ?? fsExistsSync;
  const islCore = env.SKIMPCODE_ISL_CORE?.trim();
  if (islCore) return islCore;
  const legacyRoot = env.JARGONAUT_WHOLESTACK_ROOT?.trim();
  if (legacyRoot) return legacyRoot;
  const sibling = resolve(opts.engineRepoRoot, '../wholestack-core');
  if (checkExists(sibling)) return sibling;
  return join(opts.homeDir, 'dev/wholestack-core');
}
