/**
 * Read-Only Process Isolation Harness (`packages/ability-pack-growth/src/sandbox.mjs`).
 *
 * Uses Node.js built-in permission model (`--experimental-permission`) to execute
 * untrusted or third-party pack inspection/execution code with:
 *   - explicit read-only filesystem allowlist (`--allow-fs-read=...`)
 *   - zero filesystem write permissions
 *   - zero child-process execution privileges
 *   - zero worker-thread escape privileges
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export function runInReadOnlyNodeSandbox({
  scriptCode,
  allowedReadPaths = [],
  timeoutMs = 5000,
  env = {},
} = {}) {
  const readList = allowedReadPaths.map((p) => resolve(p));
  const args = ['--experimental-permission'];
  if (readList.length > 0) {
    args.push(`--allow-fs-read=${readList.join(',')}`);
  }
  args.push('--input-type=module', '-e', String(scriptCode || ''));

  const res = spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: {
      PATH: process.env.PATH || '',
      ...env,
    },
  });

  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  return {
    ok: res.status === 0,
    exitCode: res.status,
    stdout: (res.stdout || '').trim(),
    stderr: (res.stderr || '').trim(),
    accessDenied: /ERR_ACCESS_DENIED/i.test(combined),
  };
}
