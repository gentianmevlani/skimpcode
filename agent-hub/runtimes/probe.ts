import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { run } from '../util.js';
import { agentEnv } from './env.js';

/** Where CLIs usually live when the desktop app was launched without a login shell's PATH. */
export function searchDirs(base: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = (base.PATH ?? '').split(delimiter).filter(Boolean);
  const home = base.HOME ?? base.USERPROFILE ?? homedir();
  if (process.platform === 'win32') {
    const appData = base.APPDATA ?? join(home, 'AppData', 'Roaming');
    const localAppData = base.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
    dirs.push(
      join(appData, 'npm'),
      join(localAppData, 'Programs', 'claude-code'),
      join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      join(home, '.local', 'bin'),
      join(home, '.bun', 'bin'),
    );
  } else {
    dirs.push(join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.npm-global', 'bin'), join(home, '.bun', 'bin'));
  }
  const fnm = join(home, '.local', 'share', 'fnm', 'node-versions');
  try {
    for (const v of readdirSync(fnm).sort().reverse()) dirs.push(join(fnm, v, 'installation', 'bin'));
  } catch { /* no fnm */ }
  return [...new Set(dirs)];
}

export function findExecutable(name: string, base: NodeJS.ProcessEnv = process.env): string | null {
  const suffixes = process.platform === 'win32' && !/\.(exe|cmd|bat)$/i.test(name)
    ? ['.cmd', '.exe', '.bat', '']
    : [''];
  for (const d of searchDirs(base)) {
    for (const ext of suffixes) {
      const p = join(d, `${name}${ext}`);
      try {
        if (statSync(p).isFile()) {
          if (process.platform !== 'win32') accessSync(p, constants.X_OK);
          return p;
        }
      } catch { /* next */ }
    }
  }
  return null;
}

export async function cliVersion(bin: string, cwd: string, args: readonly string[] = ['--version']): Promise<string | null> {
  const r = await run(bin, args, { cwd, env: agentEnv(process.env, { extraPath: searchDirs() }), timeoutMs: 15_000 });
  const line = `${r.stdout}\n${r.stderr}`.split('\n').map((l) => l.trim()).find((l) => /\d+\.\d+/.test(l) && !/error|warning/i.test(l));
  return line ? line.slice(0, 80) : null;
}
