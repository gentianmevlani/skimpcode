/**
 * Process Sandbox Runner (`@islx/authority/sandbox-runner`).
 *
 * Executes untrusted deterministic / Ability Pack steps in an isolated child
 * `node` subprocess combining:
 *   1. Node's permission model (`--experimental-permission` on Node 20.x,
 *      `--permission` on Node >=22.13 / >=23.5) with `--allow-fs-read` scoped
 *      strictly to approved pack/input paths and NO write, child_process,
 *      worker_thread, or native-addon permissions.
 *   2. macOS `sandbox-exec` (Seatbelt) profile generation when available,
 *      denying network egress, filesystem writes, process forks, and reads of
 *      `.env*`, `~/.ssh`, `~/.aws`, and `~/.gnupg`.
 *   3. Stripped environment (zero inherited secrets from parent `process.env`),
 *      strict `timeoutMs`, and hard `maxOutputBytes` enforcement.
 */

import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, resolve } from 'node:path';

export const SEATBELT_BIN = '/usr/bin/sandbox-exec';

const SENSITIVE_PATH_PATTERNS = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/i,
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /(?:^|\/)\.aws(?:\/|$)/i,
  /(?:^|\/)\.gnupg(?:\/|$)/i,
  /(?:^|\/)\.npmrc$/i,
  /(?:^|\/)\.netrc$/i,
  /(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
];

const SANDBOX_RESULT_MARKER = '__ISLX_SANDBOX_RESULT__:';

export function getNodePermissionFlag(nodeVersion = process.versions.node) {
  const [majorStr, minorStr] = String(nodeVersion || '20.20.2').split('.');
  const major = Number(majorStr);
  const minor = Number(minorStr);
  if (major >= 24 || (major === 23 && minor >= 5) || (major === 22 && minor >= 13)) {
    return '--permission';
  }
  return '--experimental-permission';
}

export function isSensitivePath(targetPath) {
  const normalized = String(targetPath || '').replace(/\\/g, '/');
  return SENSITIVE_PATH_PATTERNS.some((re) => re.test(normalized));
}

function escapeSeatbeltString(str) {
  return String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Builds a macOS Seatbelt (`sandbox-exec`) profile denying network, fs writes,
 * process forks, and sensitive credential reads (`.env*`, `~/.ssh`, `~/.aws`, `~/.gnupg`).
 */
export function buildSeatbeltProfile({ homeDir = homedir(), extraDeniedSubpaths = [] } = {}) {
  const home = escapeSeatbeltString(resolve(homeDir));
  const deniedSubpaths = [
    `${home}/.ssh`,
    `${home}/.aws`,
    `${home}/.gnupg`,
    ...extraDeniedSubpaths.map((p) => escapeSeatbeltString(resolve(p))),
  ];

  const subpathRules = deniedSubpaths
    .map((p) => `(deny file-read* (subpath "${p}"))`)
    .join('\n');

  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-write*)',
    '(deny process-fork)',
    '(deny file-read* (regex #"/(^|.*/)\\.env(\\.[^/]*)?$"))',
    subpathRules,
  ].join('\n');
}

export function isSeatbeltAvailable() {
  return process.platform === 'darwin' && existsSync(SEATBELT_BIN);
}

const CHILD_BOOTSTRAP = `
import { pathToFileURL } from 'node:url';
const [entrySpec, exportName, isInlineCode] = process.argv.slice(1);
let rawIn = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { rawIn += c; });
process.stdin.on('end', async () => {
  try {
    const input = rawIn ? JSON.parse(rawIn) : {};
    const spec = isInlineCode === '1'
      ? 'data:text/javascript;base64,' + Buffer.from(entrySpec, 'utf8').toString('base64')
      : pathToFileURL(entrySpec).href;
    const mod = await import(spec);
    const fn =
      (exportName && typeof mod[exportName] === 'function' && mod[exportName]) ||
      (typeof mod.default === 'function' && mod.default) ||
      (typeof mod.run === 'function' && mod.run) ||
      (typeof mod.execute === 'function' && mod.execute) ||
      null;
    const result = fn ? await fn(input) : (mod.default !== undefined ? mod.default : null);
    process.stdout.write('\\n${SANDBOX_RESULT_MARKER}' + JSON.stringify({ ok: true, result }) + '\\n');
  } catch (err) {
    const msg = err && err.stack ? err.stack : String(err);
    const code = err && err.code ? err.code : 'SANDBOX_EXEC_ERROR';
    process.stderr.write(JSON.stringify({ ok: false, code, message: String(err && err.message ? err.message : err), detail: msg }) + '\\n');
    process.exitCode = 1;
  }
});
`;

/**
 * Executes an untrusted deterministic / Ability Pack step in an isolated child
 * Node process with strict FS-read scoping, zero write/child/worker/network
 * privileges, stripped environment, and hard timeout + output caps.
 */
export async function runSandboxedPackStep({
  entryPath = null,
  moduleCode = null,
  exportName = 'default',
  input = {},
  allowedReadPaths = [],
  timeoutMs = 5_000,
  maxOutputBytes = 256 * 1024,
  useSeatbelt = true,
  env = {},
  nodeExecPath = process.execPath,
} = {}) {
  const startedAt = Date.now();

  if (!entryPath && !moduleCode) {
    return {
      ok: false,
      code: 'SANDBOX_INVALID_TARGET',
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      result: null,
      durationMs: 0,
      sandboxMode: 'none',
      reason: 'Either entryPath or moduleCode must be provided.',
    };
  }

  const rawResolvedEntry = entryPath ? resolve(entryPath) : null;
  const resolvedEntry =
    rawResolvedEntry && existsSync(rawResolvedEntry) ? realpathSync(rawResolvedEntry) : rawResolvedEntry;
  if (resolvedEntry && (isSensitivePath(resolvedEntry) || isSensitivePath(rawResolvedEntry))) {
    return {
      ok: false,
      code: 'SANDBOX_FORBIDDEN_READ_PATH',
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      result: null,
      durationMs: Date.now() - startedAt,
      sandboxMode: 'none',
      reason: `Refusing to load sensitive entry path: ${basename(resolvedEntry)}`,
    };
  }

  const sanitizedReads = [];
  const candidateReads = resolvedEntry ? [resolvedEntry, ...allowedReadPaths] : [...allowedReadPaths];
  for (const rawPath of candidateReads) {
    if (!rawPath) continue;
    const abs = resolve(String(rawPath));
    const real = existsSync(abs) ? realpathSync(abs) : abs;
    if (isSensitivePath(abs) || isSensitivePath(real)) {
      return {
        ok: false,
        code: 'SANDBOX_FORBIDDEN_READ_PATH',
        exitCode: null,
        signal: null,
        stdout: '',
        stderr: '',
        result: null,
        durationMs: Date.now() - startedAt,
        sandboxMode: 'none',
        reason: `Sensitive path forbidden in allowedReadPaths: ${abs}`,
      };
    }
    for (const p of [real, abs]) {
      if (!sanitizedReads.includes(p)) {
        sanitizedReads.push(p);
      }
    }
  }

  const permFlag = getNodePermissionFlag();
  const nodeArgs = ['--no-warnings', permFlag];
  for (const readPath of sanitizedReads) {
    nodeArgs.push(`--allow-fs-read=${readPath}`);
  }
  nodeArgs.push(
    '--input-type=module',
    '-e',
    CHILD_BOOTSTRAP,
    resolvedEntry || String(moduleCode),
    String(exportName || 'default'),
    resolvedEntry ? '0' : '1',
  );

  const seatbeltActive = Boolean(useSeatbelt && isSeatbeltAvailable());
  const seatbeltProfile = seatbeltActive ? buildSeatbeltProfile() : null;
  const cmd = seatbeltActive ? SEATBELT_BIN : nodeExecPath;
  const args = seatbeltActive ? ['-p', seatbeltProfile, nodeExecPath, ...nodeArgs] : nodeArgs;

  // Strip parent process.env secrets completely; only keep explicitly allowed minimal vars
  const safeEnv = { NODE_NO_WARNINGS: '1' };
  for (const [k, v] of Object.entries(env || {})) {
    if (/secret|token|key|password|credential|aws_/i.test(k)) continue;
    safeEnv[k] = String(v);
  }

  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: safeEnv,
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let totalBytes = 0;
    let outputExceeded = false;
    let timedOut = false;
    let settled = false;

    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        ...payload,
        durationMs: Date.now() - startedAt,
        sandboxMode: seatbeltActive ? 'node-permission+macos-seatbelt' : 'node-permission',
      });
    };

    const killChild = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }, 50).unref();
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);
    timer.unref();

    const handleChunk = (target, chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > maxOutputBytes) {
        if (!outputExceeded) {
          outputExceeded = true;
          killChild();
        }
        return;
      }
      target.push(chunk);
    };

    child.stdout.on('data', (chunk) => handleChunk(stdoutChunks, chunk));
    child.stderr.on('data', (chunk) => handleChunk(stderrChunks, chunk));

    child.on('error', (err) => {
      finish({
        ok: false,
        code: 'SANDBOX_SPAWN_ERROR',
        exitCode: null,
        signal: null,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        result: null,
        reason: err instanceof Error ? err.message : String(err),
      });
    });

    child.on('close', (exitCode, signal) => {
      const rawStdout = Buffer.concat(stdoutChunks).toString('utf8');
      const rawStderr = Buffer.concat(stderrChunks).toString('utf8');

      if (timedOut) {
        finish({
          ok: false,
          code: 'SANDBOX_TIMEOUT',
          exitCode,
          signal,
          stdout: rawStdout,
          stderr: rawStderr,
          result: null,
          reason: `Sandboxed step exceeded timeout of ${timeoutMs}ms`,
        });
        return;
      }

      if (outputExceeded) {
        finish({
          ok: false,
          code: 'SANDBOX_OUTPUT_EXCEEDED',
          exitCode,
          signal,
          stdout: rawStdout,
          stderr: rawStderr,
          result: null,
          reason: `Sandboxed step exceeded maxOutputBytes (${maxOutputBytes} bytes)`,
        });
        return;
      }

      // Extract structured marker from stdout
      const markerIdx = rawStdout.lastIndexOf(SANDBOX_RESULT_MARKER);
      if (exitCode === 0 && markerIdx !== -1) {
        const jsonPart = rawStdout.slice(markerIdx + SANDBOX_RESULT_MARKER.length).trim();
        const cleanStdout = rawStdout.slice(0, markerIdx).replace(/\n$/, '');
        try {
          const parsed = JSON.parse(jsonPart);
          finish({
            ok: true,
            code: 'SANDBOX_EXEC_OK',
            exitCode,
            signal,
            stdout: cleanStdout,
            stderr: rawStderr,
            result: parsed.result ?? null,
            reason: null,
          });
          return;
        } catch {
          // fall through to parse error
        }
      }

      let errCode = 'SANDBOX_EXEC_FAILED';
      let reason = rawStderr.trim() || `Sandboxed child exited with code ${exitCode}`;
      if (
        rawStderr.includes('ERR_ACCESS_DENIED') ||
        rawStderr.includes('EPERM') ||
        rawStderr.includes('Operation not permitted') ||
        rawStderr.includes('Access to this API has been restricted')
      ) {
        errCode = 'SANDBOX_PERMISSION_DENIED';
      }

      finish({
        ok: false,
        code: errCode,
        exitCode,
        signal,
        stdout: rawStdout,
        stderr: rawStderr,
        result: null,
        reason,
      });
    });

    child.stdin.on('error', () => {
      // ignore EPIPE if child exits early
    });
    child.stdin.end(JSON.stringify(input ?? {}));
  });
}
