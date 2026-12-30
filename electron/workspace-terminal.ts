import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { EXECUTION_CHANNELS as channels, type ExecutionSessionInfo, type ExecutionSpawnOptions } from '../src/workspace/morf/apps/desktop/shared/execution-api.js';
import { redactSensitiveText } from '../src/workspace/morf/apps/desktop/shared/redaction.js';
import { TerminalRedactor } from './workspace-terminal-redaction.js';

interface TerminalRun {
  readonly child: ChildProcessWithoutNullStreams;
  readonly info: ExecutionSessionInfo;
  readonly owner: WebContents;
}

function terminate(child: ChildProcessWithoutNullStreams, signal: NodeJS.Signals): boolean {
  if (child.pid && child.exitCode === null && child.signalCode === null) {
    try { process.kill(-child.pid, signal); return true; } catch { return child.kill(signal); }
  }
  return false;
}

function terminalOptions(raw: unknown): { id: string; cwd: string; argv: string[] } {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid terminal request.');
  const { kind, command, argv, sessionId, cwd } = raw as Partial<ExecutionSpawnOptions>;
  if (kind !== 'shell' || command !== '/bin/sh' || typeof sessionId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(sessionId)
    || typeof cwd !== 'string' || !isAbsolute(cwd) || /[\u0000-\u001f\u007f]/.test(cwd)
    || !Array.isArray(argv) || argv[0] !== '-c' || ![2, 4].includes(argv.length)
    || argv.some(arg => typeof arg !== 'string' || arg.length > 8_000 || arg.includes('\0'))) {
    throw new Error('Invalid workspace shell command.');
  }
  const folder = realpathSync(cwd);
  if (!statSync(folder).isDirectory()) throw new Error('Select a folder for the terminal.');
  return { id: sessionId, cwd: folder, argv: [...argv] };
}

export function registerWorkspaceTerminal(mainWindow: () => BrowserWindow | null): void {
  const running = new Map<string, TerminalRun>();
  const pending = new Set<string>();
  const watching = new WeakSet<WebContents>();
  const host = (event: IpcMainInvokeEvent) => {
    const win = mainWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('The terminal is available in the main workspace window.');
    }
    return win;
  };
  const owns = (event: IpcMainInvokeEvent, id: unknown) => {
    host(event);
    const run = typeof id === 'string' ? running.get(id) : undefined;
    return run?.owner === event.sender ? run : undefined;
  };

  ipcMain.handle(channels.spawn, async (event, raw: unknown): Promise<ExecutionSessionInfo> => {
    const win = host(event);
    const { id, cwd, argv } = terminalOptions(raw);
    if (pending.has(id) || running.has(id)) throw new Error('This terminal session already exists.');
    if (pending.size + running.size >= 16) throw new Error('Close or stop a terminal command first.');
    pending.add(id);
    try {
      const pathIdentity = statSync(cwd);
      const { response } = await dialog.showMessageBox(win, {
        type: 'warning', message: 'Run this workspace terminal command?',
        detail: `${cwd}\n\n/bin/sh ${argv.map(arg => JSON.stringify(arg)).join(' ')}`,
        buttons: ['Run', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
      });
      if (response !== 0 || win.isDestroyed() || event.sender.isDestroyed()) throw new Error('Terminal command cancelled.');
      const currentPath = statSync(cwd);
      if (currentPath.dev !== pathIdentity.dev || currentPath.ino !== pathIdentity.ino) throw new Error('The workspace folder changed while awaiting approval.');
      const env = Object.fromEntries(Object.entries(process.env).filter(([name, value]) => value !== undefined && /^(PATH|HOME|USER|LOGNAME|LANG|LC_[A-Z_]+|TMPDIR|TZ)$/.test(name)));
      const child = spawn('/bin/sh', argv,
        { cwd, env: { ...env, TERM: 'dumb' }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      const info: ExecutionSessionInfo = {
        id, kind: 'shell', title: redactSensitiveText(argv[1] ?? 'Terminal'), cwd,
        command: '/bin/sh', argv: argv.map(arg => redactSensitiveText(arg)), pid: child.pid ?? null,
        state: 'running', exitCode: null, signal: null, startedAt: new Date().toISOString(), endedAt: null, pty: false,
      };
      const owner = event.sender;
      running.set(id, { child, info, owner });
      if (!watching.has(owner)) {
        watching.add(owner);
        owner.once('destroyed', () => {
          for (const run of running.values()) if (run.owner === owner) terminate(run.child, 'SIGKILL');
        });
      }
      const emit = (channel: string, payload: unknown) => { if (!owner.isDestroyed()) owner.send(channel, payload); };
      const output = (stream: 'stdout' | 'stderr', data: string) => {
        if (data) emit(channels.output, { sessionId: id, stream, data, timestamp: new Date().toISOString() });
      };
      const filters = { stdout: new TerminalRedactor(), stderr: new TerminalRedactor() };
      for (const stream of ['stdout', 'stderr'] as const) child[stream].on('data', (chunk: Buffer) => output(stream, filters[stream].push(chunk)));
      child.stdin.on('error', () => undefined);
      child.once('error', error => output('stderr', `${redactSensitiveText(error.message)}\n`));
      child.once('close', (code, signal) => {
        for (const stream of ['stdout', 'stderr'] as const) output(stream, filters[stream].finish());
        running.delete(id);
        emit(channels.stateChanged, { ...info, state: signal ? 'terminated' : 'exited', exitCode: code, signal, endedAt: new Date().toISOString() });
      });
      return info;
    } finally { pending.delete(id); }
  });
  ipcMain.handle(channels.kill, (event, id, signal: unknown = 'SIGTERM') => {
    const run = owns(event, id);
    return !!run && (signal === 'SIGTERM' || signal === 'SIGINT' || signal === 'SIGKILL') && terminate(run.child, signal);
  });
  ipcMain.handle(channels.write, (event, id, data: unknown) => {
    const run = owns(event, id);
    if (!run || typeof data !== 'string' || data.length > 8_000 || run.child.stdin.destroyed) return false;
    run.child.stdin.write(data);
    return true;
  });
  ipcMain.handle(channels.get, (event, id) => owns(event, id)?.info ?? null);
  ipcMain.handle(channels.list, event => {
    host(event);
    return [...running.values()].filter(run => run.owner === event.sender).map(run => run.info);
  });
}
