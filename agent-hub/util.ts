/**
 * Process, git and hashing helpers shared by every module in the hub. Nothing here knows about
 * agents or projects. Child processes get an explicit environment; the caller decides what a
 * child may see (agents never inherit Jargonaut's keys, see runtimes/env.ts).
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

export interface RunOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
  readonly timeoutMs?: number;
  /** Output kept per stream; the tail wins because failures print last. */
  readonly maxBytes?: number;
  /** Called for each stdout/stderr chunk as it arrives. */
  readonly onData?: (stream: 'stdout' | 'stderr', chunk: string) => void;
  readonly signal?: AbortSignal;
  /** Stop subprocesses left running in the command's group when its leader exits. */
  readonly stopChildrenOnExit?: boolean;
}

export interface RunResult {
  readonly code: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly ms: number;
}

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;

function tail(buf: string, add: string, max: number): string {
  const next = buf + add;
  return next.length > max ? next.slice(next.length - max) : next;
}

/** Run a process in its own group so a timeout or cancel stops its children too. */
export function run(cmd: string, args: readonly string[], opts: RunOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const max = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(cmd, [...args], {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(cmd),
      });
    } catch (e) {
      resolve({ code: null, signal: null, stdout: '', stderr: String((e as Error).message), timedOut: false, aborted: false, ms: 0 });
      return;
    }
    const killGroup = (): void => {
      try {
        if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* already gone */ }
    };
    const timer = opts.timeoutMs ? setTimeout(() => { timedOut = true; killGroup(); }, opts.timeoutMs) : null;
    const onAbort = (): void => { aborted = true; killGroup(); };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => { stdout = tail(stdout, d, max); opts.onData?.('stdout', d); });
    child.stderr?.on('data', (d: string) => { stderr = tail(stderr, d, max); opts.onData?.('stderr', d); });
    child.stdin?.on('error', () => { /* child exited before reading its input */ });
    child.on('error', (e) => { stderr = tail(stderr, String(e.message), max); });
    if (opts.stopChildrenOnExit) child.once('exit', killGroup);
    child.on('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, signal, stdout, stderr, timedOut, aborted, ms: Date.now() - started });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

/** Environment for git: never prompt, never take optional locks (reading must not write). */
export function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', LC_ALL: 'C' };
}

export async function git(cwd: string, args: readonly string[], input?: string, extra?: Partial<RunOptions>): Promise<RunResult> {
  return run('git', args, { cwd, env: gitEnv(), ...(input !== undefined ? { input } : {}), timeoutMs: 120_000, ...extra });
}

/** `git`, but a non-zero exit throws with the stderr. */
export async function gitOk(cwd: string, args: readonly string[], input?: string): Promise<string> {
  const r = await git(cwd, args, input);
  if (r.code !== 0) throw new Error(`git ${args.slice(0, 3).join(' ')} failed: ${r.stderr.trim().slice(0, 400) || `exit ${r.code}`}`);
  return r.stdout;
}

export function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/** JSON with sorted keys, so equal values hash equally wherever they were built. */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}

export function hashOf(value: unknown): string {
  return sha256(stableStringify(value));
}

/** Strip credentials from a remote URL before it is stored or shown. */
export function redactRemote(url: string): string {
  try {
    const u = new URL(url);
    if (u.username || u.password) { u.username = ''; u.password = ''; }
    return u.toString();
  } catch {
    return url.replace(/\/\/[^@/\s]+@/, '//');
  }
}

export function shortId(prefix: string, seed: string): string {
  return `${prefix}_${sha256(seed).slice(0, 12)}`;
}
