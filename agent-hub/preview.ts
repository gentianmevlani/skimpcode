/**
 * Run the imported application's own dev server from a task worktree, on loopback, and check what
 * it serves. This is the same dev script the repository declares; the hub only chooses the port.
 * The child gets the hub's allowlisted environment, never Jargonaut's keys.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { DetectedApp } from './detect.js';
import { agentEnv } from './runtimes/env.js';
import { searchDirs } from './runtimes/probe.js';
import { confine } from './sandbox.js';

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

export interface PageProbe {
  readonly path: string;
  readonly url: string;
  readonly status: number | null;
  readonly bytes: number;
  readonly title: string | null;
  readonly contains: boolean | null;
  readonly error?: string;
}

export interface PreviewReport {
  readonly started: boolean;
  readonly url: string | null;
  readonly command: readonly string[];
  readonly readyMs: number | null;
  readonly pages: readonly PageProbe[];
  readonly logTail: string;
  readonly reason?: string;
}

export interface PreviewRequest { readonly path: string; readonly expectContains?: string }

async function fetchPage(base: string, req: PreviewRequest): Promise<PageProbe> {
  const url = new URL(req.path, base).toString();
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 60_000); // first hit compiles the route in dev
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: 'manual' });
    const body = await res.text();
    return { path: req.path, url, status: res.status, bytes: body.length, title: /<title[^>]*>([^<]*)<\/title>/i.exec(body)?.[1]?.trim() ?? null, contains: req.expectContains !== undefined ? body.includes(req.expectContains) : null };
  } catch (e) {
    return { path: req.path, url, status: null, bytes: 0, title: null, contains: req.expectContains !== undefined ? false : null, error: (e as Error).message };
  } finally {
    clearTimeout(t);
  }
}

export async function previewApp(worktree: string, app: DetectedApp | null, pages: readonly PreviewRequest[], opts: { ownerRoot: string; readyTimeoutMs?: number; signal?: AbortSignal }): Promise<PreviewReport> {
  const argv = app?.commands.dev;
  if (!app || !argv) return { started: false, url: null, command: [], readyMs: null, pages: [], logTail: '', reason: 'The project declares no dev script to preview.' };
  let port: number;
  try { port = await freePort(); } catch (e) { return { started: false, url: null, command: argv, readyMs: null, pages: [], logTail: '', reason: `No loopback port available: ${(e as Error).message}` }; }
  const base = `http://127.0.0.1:${port}`;
  const started = Date.now();
  let log = '';
  const box = confine(argv, { ...agentEnv(process.env, { extraPath: searchDirs() }), PORT: String(port), HOSTNAME: '127.0.0.1', NEXT_TELEMETRY_DISABLED: '1', BROWSER: 'none', FORCE_COLOR: '0' }, { worktree, ownerRoot: opts.ownerRoot });
  const child = spawn(box.cmd, box.args, {
    cwd: join(worktree, app.appDir),
    env: box.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  const add = (d: Buffer): void => { log = (log + d.toString('utf8')).slice(-4000); };
  child.stdout?.on('data', add);
  child.stderr?.on('data', add);
  let exited = false;
  child.on('close', () => { exited = true; });
  const stop = (): void => {
    try { if (child.pid && process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* gone */ }
  };
  try {
    const deadline = started + (opts.readyTimeoutMs ?? 120_000);
    let ready = false;
    while (Date.now() < deadline && !exited && !opts.signal?.aborted) {
      try {
        const r = await fetch(base, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
        if (r.status < 500 || /Compil|compil/.test(log)) { ready = true; break; }
      } catch { /* not listening yet */ }
      await new Promise((r) => setTimeout(r, 400));
    }
    if (!ready) return { started: false, url: base, command: argv, readyMs: null, pages: [], logTail: log.trim().slice(-800), reason: exited ? 'The dev server exited before answering.' : 'The dev server did not answer in time.' };
    const readyMs = Date.now() - started;
    const probes: PageProbe[] = [];
    for (const p of pages.length ? pages : [{ path: '/' }]) probes.push(await fetchPage(base, p));
    return { started: true, url: base, command: argv, readyMs, pages: probes, logTail: log.trim().slice(-800) };
  } finally {
    stop();
    box.dispose();
  }
}
