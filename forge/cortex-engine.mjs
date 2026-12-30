/**
 * Disposable Jargonaut Engine Client (`jargonaut engine` JSON RPC).
 *
 * Drives the real compiled Swift `jargonaut` engine against an isolated disposable
 * `/private/tmp/jargonaut-alpha-ui-*` state root so Cortex (`awareness.refresh`,
 * `scan.run`, `briefing`), Volition staged transactions (`tx.plan`, `tx.stage`,
 * `tx.publish`, `tx.rollback`), dependency `recovery.restore`, and `vault.verify`
 * execute for real without touching the developer's live Jargonaut state or any
 * files owned by active release sessions.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');
export const ENGINE_BIN = [
  process.env.JARGONAUT_ENGINE,
  path.join(HERE, '../jargonaut'),
  path.join(REPO_ROOT, 'engine/.build/debug/jargonaut'),
].find((p) => p && fs.existsSync(p)) ?? path.join(REPO_ROOT, 'engine/.build/debug/jargonaut');
export const WHOLESTACK_ROOT = process.env.JARGONAUT_WHOLESTACK_ROOT ?? '~/dev/wholestack-core';
export const EXO_ROOT = process.env.JARGONAUT_EXO_ROOT ?? '~/dev/reflexes';
const PINNED_NODE = fs.realpathSync(process.execPath);

export function createDisposableEngineState() {
  const stateRoot = fs.realpathSync(fs.mkdtempSync('/private/tmp/jargonaut-alpha-ui-'));
  fs.chmodSync(stateRoot, 0o700);
  fs.writeFileSync(path.join(stateRoot, '.jargonaut-disposable'), '');
  return {
    stateRoot,
    cleanup() {
      fs.rmSync(stateRoot, { recursive: true, force: true });
    },
  };
}

export function callJargonautEngine(stateRoot, op, args = {}, ownerApproved = false) {
  if (!stateRoot.startsWith('/private/tmp/jargonaut-alpha-ui-')) {
    throw new Error('Forge Wave 0 refuses to call jargonaut engine outside a disposable /private/tmp/jargonaut-alpha-ui-* root.');
  }
  const payload = JSON.stringify({ ...args, op, ownerApproved: Boolean(ownerApproved) });
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: process.env.HOME ?? '/var/empty',
    LC_ALL: 'C',
    JARGONAUT_STATE_ROOT: stateRoot,
    JARGONAUT_WHOLESTACK_ROOT: WHOLESTACK_ROOT,
    JARGONAUT_TRANSACTION_GATE: path.join(REPO_ROOT, 'engine/scripts/transactions/gate.mjs'),
    JARGONAUT_SHADOW_GATE: path.join(REPO_ROOT, 'engine/scripts/shadow-alpha/gate.mjs'),
    JARGONAUT_ABILITY_REGISTRY: path.join(REPO_ROOT, 'engine/scripts/verified-abilities/registry.json'),
    JARGONAUT_EXO_ROOT: EXO_ROOT,
    JARGONAUT_TRANSACTION_NODE: PINNED_NODE,
  };
  const proc = spawnSync(ENGINE_BIN, ['engine'], {
    input: payload,
    env,
    encoding: 'utf8',
    timeout: 90_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  let parsed = null;
  try {
    parsed = JSON.parse(proc.stdout);
  } catch {
    return { ok: false, error: (proc.stderr || proc.stdout || 'Invalid engine JSON response').trim() };
  }
  return parsed;
}

export function resolveNpmPaths() {
  const npmBin = execFileSync('/bin/sh', ['-c', 'command -v npm'], { encoding: 'utf8' }).trim();
  return {
    node: PINNED_NODE,
    npmReal: fs.realpathSync(npmBin),
    npmLauncher: path.join(path.dirname(PINNED_NODE), 'npm'),
  };
}
