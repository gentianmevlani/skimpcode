/* Runs one shell command the user chose to run from a chat widget (the `commands` widget's Run button).
 *
 * The renderer only asks; the main process shows a native dialog with the exact command and the folder, and runs it
 * only if the user confirms. Output is captured (clipped) and handed back so the user can send it to the agent. */
import {
  wrapSpawnWithSandbox,
  type SandboxBackend,
  type SandboxMode,
} from '../shared/command-sandbox.mjs';
import { runTree, type TreeResult } from '../shared/process-tree.mjs';

export { clipOutput } from '../shared/process-tree.mjs';

export interface RunCommandOptions {
  readonly sandbox?: SandboxMode;
  readonly allowNetwork?: boolean;
  readonly allowLocalhost?: boolean;
  readonly strictSandbox?: boolean;
  readonly extraWritePaths?: readonly string[];
  readonly denyPaths?: readonly string[];
  readonly timeoutMs?: number;
}

export interface RunCommandResult extends TreeResult {
  readonly sandboxed?: boolean;
  readonly sandboxBackend?: SandboxBackend;
}

const TIMEOUT_MS = 10 * 60_000;

/** Runs `command` in the user's login shell in `cwd`, optionally wrapped in an OS-level sandbox (`sandbox-exec` / `bwrap`). */
export async function runShellCommand(
  command: string,
  cwd: string,
  signal?: AbortSignal,
  options?: RunCommandOptions,
): Promise<RunCommandResult> {
  const mode: SandboxMode = options?.sandbox ?? 'off';
  let wrapped;
  try {
    wrapped = wrapSpawnWithSandbox(process.env.SHELL || '/bin/zsh', ['-lc', command], {
      workspaceRoot: cwd,
      cwd,
      mode,
      allowNetwork: options?.allowNetwork ?? true,
      allowLocalhost: options?.allowLocalhost ?? false,
      strict: options?.strictSandbox ?? (mode !== 'off'),
      extraWritePaths: options?.extraWritePaths,
      denyPaths: options?.denyPaths,
    });
  } catch (err) {
    return { ok: false, code: null, output: '', durationMs: 0, error: err instanceof Error ? err.message : String(err), sandboxed: false, sandboxBackend: 'none' };
  }
  const result = await runTree(wrapped.command, wrapped.args, {
    cwd,
    env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    signal,
    timeoutMs: options?.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : TIMEOUT_MS,
  });
  return { ...result, sandboxed: wrapped.sandboxed, sandboxBackend: wrapped.backend };
}
