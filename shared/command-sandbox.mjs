/**
 * OS-level command sandboxing (`sandbox-exec` Seatbelt on macOS, `bwrap` Bubblewrap on Linux).
 *
 * Pure Node ESM so both Electron main-process modules and `bin/skimpcode.mjs` can enforce
 * kernel-level filesystem and network isolation without extra dependencies.
 */
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import os from 'node:os';
import { join, resolve } from 'node:path';

export const SANDBOX_MODES = Object.freeze(['off', 'read-only', 'workspace-write']);

export const DEFAULT_DENIED_HOME_SUBPATHS = Object.freeze([
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.config/gh',
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  '.islx-commercial',
  'Library/Keychains',
  'Library/Cookies',
  'Library/Application Support/1Password',
  'Library/Application Support/Bitwarden',
  'Library/Application Support/Google/Chrome',
]);

export class SandboxUnavailableError extends Error {
  constructor(message, backend = 'none') {
    super(message);
    this.name = 'SandboxUnavailableError';
    this.code = 'SANDBOX_UNAVAILABLE';
    this.backend = backend;
  }
}

function safeRealpath(target) {
  try {
    return realpathSync(target);
  } catch {
    return resolve(target);
  }
}

function assertSafePath(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Invalid sandbox ${label}: must be a non-empty path.`);
  }
  if (/[\x00\r\n]/.test(value)) {
    throw new Error(`Invalid sandbox ${label}: contains control characters.`);
  }
  return resolve(value);
}

function escapeSbpl(str) {
  return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function collectPathVariants(paths) {
  const out = new Set();
  for (const raw of paths) {
    if (typeof raw !== 'string' || !raw.trim() || /[\x00\r\n]/.test(raw)) continue;
    const abs = resolve(raw);
    out.add(abs);
    out.add(safeRealpath(abs));
  }
  return [...out];
}

/**
 * Detects the best available OS sandbox binary without spawning any process.
 */
export function detectSandboxBackend(platform = process.platform, hasFile = existsSync) {
  if (platform === 'darwin') {
    if (hasFile('/usr/bin/sandbox-exec')) {
      return { available: true, backend: 'seatbelt', binary: '/usr/bin/sandbox-exec' };
    }
    return { available: false, backend: 'none', binary: null, reason: '/usr/bin/sandbox-exec not found.' };
  }
  if (platform === 'linux') {
    for (const candidate of ['/usr/bin/bwrap', '/bin/bwrap', '/usr/local/bin/bwrap']) {
      if (hasFile(candidate)) {
        return { available: true, backend: 'bubblewrap', binary: candidate };
      }
    }
    return {
      available: false,
      backend: 'none',
      binary: null,
      reason: 'bubblewrap (bwrap) not installed. Install `bubblewrap` to enable OS command sandboxing.',
    };
  }
  return {
    available: false,
    backend: 'none',
    binary: null,
    reason: `No native OS sandbox backend is implemented for platform "${platform}".`,
  };
}

export function resolveDeniedPaths({ homeDir = os.homedir(), denyPaths = [], allowPaths = [] } = {}) {
  const allowed = new Set(collectPathVariants(allowPaths));
  const raw = [
    ...DEFAULT_DENIED_HOME_SUBPATHS.map((rel) => join(homeDir, rel)),
    ...(Array.isArray(denyPaths) ? denyPaths : []),
  ];
  return collectPathVariants(raw).filter((p) => !allowed.has(p));
}

/**
 * Generates a macOS Seatbelt (SBPL) profile enforcing filesystem write scoping,
 * sensitive-credential read/write denial, `.git/hooks` write protection, and optional IP network block.
 */
export function buildSeatbeltProfile({
  workspaceRoot,
  mode = 'workspace-write',
  allowNetwork = false,
  allowLocalhost = false,
  allowTmpWrite = true,
  extraWritePaths = [],
  statePaths = [],
  readOnlyPaths = [],
  denyPaths = [],
  allowPaths = [],
  allowPty = false,
  homeDir = os.homedir(),
} = {}) {
  if (mode !== 'read-only' && mode !== 'workspace-write') {
    throw new Error(`Unsupported sandbox mode "${mode}" for Seatbelt profile.`);
  }
  const wsAbs = assertSafePath(workspaceRoot, 'workspaceRoot');
  const wsVariants = collectPathVariants([wsAbs]);
  const writeRoots = [];

  if (allowTmpWrite) {
    writeRoots.push(...collectPathVariants([os.tmpdir(), '/tmp', '/private/tmp', '/private/var/folders']));
  }
  if (mode === 'workspace-write') {
    writeRoots.push(...wsVariants);
    writeRoots.push(...collectPathVariants(extraWritePaths));
  }

  // An agent CLI's own state (login, transcripts) stays writable even when the workspace is read-only.
  writeRoots.push(...collectPathVariants(statePaths));

  const uniqueWriteRoots = [...new Set(writeRoots)].filter((p) => p !== '/');
  const denied = resolveDeniedPaths({ homeDir, denyPaths, allowPaths });

  const lines = [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$") (regex #"^/dev/fd/[0-9]+$"))',
  ];

  // An agent CLI that runs its shell in a terminal of its own may open one, and use only terminals opened in here:
  // macOS marks those with the pty extension, so the owner's other terminal windows stay out of reach.
  if (allowPty) {
    lines.push('(allow file-read* file-write* file-ioctl (literal "/dev/ptmx"))');
    lines.push('(deny file-read* file-write* (regex #"^/dev/ttys[0-9]+$"))');
    lines.push('(allow file-read* file-write* file-ioctl (require-all (regex #"^/dev/ttys[0-9]+$") (extension "com.apple.sandbox.pty")))');
  }

  for (const dir of uniqueWriteRoots) {
    const esc = escapeSbpl(dir);
    lines.push(`(allow file-write* (literal "${esc}") (subpath "${esc}"))`);
  }

  // In read-only mode, explicitly block writes to the workspace even if it lives under /tmp or /var/folders.
  if (mode === 'read-only') {
    for (const ws of wsVariants) {
      const wsEsc = escapeSbpl(ws);
      lines.push(`(deny file-write* (literal "${wsEsc}") (subpath "${wsEsc}"))`);
    }
  }

  // Files inside writable state folders that must stay read-only (an agent's own settings, hooks and add-ons).
  for (const target of collectPathVariants(readOnlyPaths)) {
    const esc = escapeSbpl(target);
    lines.push(`(deny file-write* (literal "${esc}") (subpath "${esc}"))`);
  }

  // Never allow sandboxed commands to write into `.git/hooks` (prevents hook planting).
  for (const ws of wsVariants) {
    const hooksEsc = escapeSbpl(join(ws, '.git', 'hooks'));
    lines.push(`(deny file-write* (literal "${hooksEsc}") (subpath "${hooksEsc}"))`);
  }

  // Deny reads and writes to sensitive credential locations even if a caller added a parent path.
  for (const target of denied) {
    const esc = escapeSbpl(target);
    lines.push(`(deny file-read* file-write* (literal "${esc}") (subpath "${esc}"))`);
  }

  if (!allowNetwork) {
    lines.push('(deny network-inbound)');
    lines.push('(deny network-outbound (remote ip))');
    if (allowLocalhost) {
      // The only host name a profile takes besides `*`. It covers 127.0.0.1 and ::1.
      lines.push('(allow network-inbound (local ip "localhost:*"))');
      // A program outside would do what it is told without a sandbox: Docker through its socket, or an app that `open` starts.
      lines.push('(deny network-outbound lsopen appleevent-send)');
      lines.push('(allow network-outbound (remote ip "localhost:*"))');
      for (const dir of uniqueWriteRoots) lines.push(`(allow network-inbound (subpath "${escapeSbpl(dir)}"))`);
      for (const own of [...wsVariants, ...collectPathVariants(extraWritePaths)]) lines.push(`(allow network-outbound (subpath "${escapeSbpl(own)}"))`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Builds Linux `bwrap` (Bubblewrap) arguments enforcing namespace & bind-mount isolation.
 */
export function buildBubblewrapArgs(command, args = [], {
  workspaceRoot,
  cwd = workspaceRoot,
  mode = 'workspace-write',
  allowNetwork = false,
  allowTmpWrite = true,
  extraWritePaths = [],
  statePaths = [],
  readOnlyPaths = [],
  denyPaths = [],
  allowPaths = [],
  homeDir = os.homedir(),
  statFn = lstatSync,
} = {}) {
  if (mode !== 'read-only' && mode !== 'workspace-write') {
    throw new Error(`Unsupported sandbox mode "${mode}" for Bubblewrap.`);
  }
  const wsReal = safeRealpath(assertSafePath(workspaceRoot, 'workspaceRoot'));
  const cwdReal = safeRealpath(assertSafePath(cwd, 'cwd'));
  const bwrap = [
    '--unshare-pid',
    '--die-with-parent',
    '--new-session',
  ];
  if (!allowNetwork) bwrap.push('--unshare-net');

  bwrap.push('--ro-bind', '/', '/');
  bwrap.push('--dev', '/dev', '--proc', '/proc');
  if (allowTmpWrite) bwrap.push('--tmpfs', '/tmp');

  if (mode === 'workspace-write') {
    bwrap.push('--bind', wsReal, wsReal);
    for (const extra of collectPathVariants(extraWritePaths)) {
      if (extra !== '/') bwrap.push('--bind-try', extra, extra);
    }
    const hooksDir = join(wsReal, '.git', 'hooks');
    bwrap.push('--ro-bind-try', hooksDir, hooksDir);
  } else {
    // Re-bind workspace read-only in case it resides inside /tmp (which received --tmpfs above).
    bwrap.push('--ro-bind', wsReal, wsReal);
  }

  for (const state of collectPathVariants(statePaths)) {
    if (state !== '/') bwrap.push('--bind-try', state, state);
  }
  for (const target of collectPathVariants(readOnlyPaths)) {
    if (target !== '/') bwrap.push('--ro-bind-try', target, target);
  }

  const denied = new Set(resolveDeniedPaths({ homeDir, denyPaths, allowPaths }));
  for (const target of denied) {
    let st = null;
    try { st = statFn(target); } catch { st = null; }
    if (!st) continue;
    if (st.isDirectory()) {
      bwrap.push('--tmpfs', target);
    } else {
      bwrap.push('--ro-bind', '/dev/null', target);
    }
  }

  bwrap.push('--chdir', cwdReal, '--', command, ...args);
  return bwrap;
}

/** What Antigravity's CLI needs in the sandbox, for the terminal and the desktop app. */
export function agySandboxAccess(homeDir = os.homedir()) {
  const at = (...paths) => paths.map((p) => join(homeDir, p));
  return {
    statePaths: at('.gemini', '.antigravity'),
    allowPty: true, // it runs every command in a terminal of its own
    allowPaths: at('Library/Keychains'),
    // Antigravity approves its own commands inside the sandbox, so they must not rewrite its settings, trust list or add-ons.
    readOnlyPaths: at(
      '.gemini/settings.json', '.gemini/trustedFolders.json', '.gemini/GEMINI.md', '.gemini/extensions', '.gemini/skills',
      '.gemini/config/config.json', '.gemini/config/hooks.json', '.gemini/config/mcp_config.json', '.gemini/config/plugins', '.gemini/config/skills',
      '.gemini/antigravity-cli/settings.json',
      '.antigravity/argv.json', '.antigravity/extensions',
    ),
  };
}

/**
 * Wraps `(command, args)` in the active OS sandbox according to `options`.
 * Fails closed with `SandboxUnavailableError` when `strict` is true (default) and no backend exists.
 */
export function wrapSpawnWithSandbox(command, args = [], options = {}) {
  const mode = options.mode ?? 'workspace-write';
  const allowNetwork = options.allowNetwork === true;
  const strict = options.strict !== false;

  if (mode === 'off') {
    return { command, args: [...args], sandboxed: false, backend: 'none', mode: 'off', networkAllowed: true };
  }
  if (mode !== 'read-only' && mode !== 'workspace-write') {
    throw new Error(`Invalid sandbox mode "${mode}". Expected off, read-only, or workspace-write.`);
  }

  const detected = options.detected ?? detectSandboxBackend(options.platform, options.hasFile);
  if (!detected.available || !detected.binary) {
    const reason = detected.reason || 'OS sandbox backend unavailable.';
    if (strict) throw new SandboxUnavailableError(reason, detected.backend);
    return { command, args: [...args], sandboxed: false, backend: 'none', mode, networkAllowed: true, reason };
  }

  if (detected.backend === 'seatbelt') {
    const profile = buildSeatbeltProfile({ ...options, mode, allowNetwork });
    return {
      command: detected.binary,
      args: ['-p', profile, '--', command, ...args],
      sandboxed: true,
      backend: 'seatbelt',
      mode,
      networkAllowed: allowNetwork,
      profile,
    };
  }

  const bwrapArgs = buildBubblewrapArgs(command, args, { ...options, mode, allowNetwork });
  return {
    command: detected.binary,
    args: bwrapArgs,
    sandboxed: true,
    backend: 'bubblewrap',
    mode,
    networkAllowed: allowNetwork,
  };
}
