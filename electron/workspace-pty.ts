import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent, type WebContents } from 'electron';

/**
 * A real terminal: an interactive login shell on a pseudo-terminal, so `vim`, `htop`, prompts, colours and
 * Ctrl-C behave as in Terminal.app. Python's pty module opens the terminal (macOS ships python3 with the
 * developer tools), so no native Node module has to be rebuilt for Electron. Window size changes go to the
 * helper on fd 3 as "rows cols" lines.
 */
export const PTY_HELPER = String.raw`
import os, pty, sys, select, fcntl, termios, struct, signal
shell = os.environ.get('SKIMPCODE_SHELL') or '/bin/zsh'
pid, fd = pty.fork()
if pid == 0:
    os.execvp(shell, [shell, '-il'])
watch = [fd, 0, 3]
buf = b''
def put(d):
    while d:
        n = os.write(1, d)
        d = d[n:]
while True:
    try:
        r, _, _ = select.select(watch, [], [])
    except InterruptedError:
        continue
    if fd in r:
        try:
            d = os.read(fd, 65536)
        except OSError:
            break
        if not d:
            break
        put(d)
    if 0 in r:
        d = os.read(0, 65536)
        if not d:
            os.kill(pid, signal.SIGHUP)
            break
        os.write(fd, d)
    if 3 in r:
        d = os.read(3, 1024)
        if not d:
            watch.remove(3)
            continue
        buf += d
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            try:
                rows, cols = [max(1, min(1000, int(x))) for x in line.split()]
            except ValueError:
                continue
            fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
            os.kill(pid, signal.SIGWINCH)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else 0)
`;

export const PTY_CHANNELS = {
  open: 'workspace-pty:open',
  write: 'workspace-pty:write',
  resize: 'workspace-pty:resize',
  close: 'workspace-pty:close',
  data: 'workspace-pty:data',
  exit: 'workspace-pty:exit',
} as const;

const PYTHONS = ['/usr/bin/python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3'];

export function pythonForPty(candidates = PYTHONS): string | null {
  return candidates.find(p => existsSync(p)) ?? null;
}

/** Login-shell environment without the app's own variables (Electron, API keys it was started with). */
export function ptyEnv(source: NodeJS.ProcessEnv, shell: string): NodeJS.ProcessEnv {
  const keep = Object.entries(source).filter(([k, v]) => v !== undefined && /^(PATH|HOME|USER|LOGNAME|LANG|LC_[A-Z_]+|TMPDIR|TZ|SSH_AUTH_SOCK)$/.test(k));
  return { ...Object.fromEntries(keep), TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'SkimpCode', SKIMPCODE_SHELL: shell };
}

export function registerWorkspacePty(mainWindow: () => BrowserWindow | null, opts: { python?: () => string | null } = {}): void {
  const shells = new Map<string, { child: ChildProcess; owner: WebContents }>();
  const watching = new WeakSet<WebContents>();
  // One yes per project folder for the app's lifetime: a shell is the user's own, not the agent's.
  const approved = new Set<string>();
  const host = (event: IpcMainInvokeEvent) => {
    const win = mainWindow();
    if (!win || win.isDestroyed() || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('The terminal is available in the main workspace window.');
    }
    return win;
  };
  const owned = (event: IpcMainInvokeEvent, id: unknown) => {
    host(event);
    const s = typeof id === 'string' ? shells.get(id) : undefined;
    return s && s.owner === event.sender ? s : undefined;
  };

  ipcMain.handle(PTY_CHANNELS.open, async (event, rawCwd: unknown, rawCols: unknown, rawRows: unknown) => {
    const win = host(event);
    const cwd = typeof rawCwd === 'string' && rawCwd.startsWith('/') ? rawCwd : '';
    if (!cwd || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error('Open a project folder first.');
    if (shells.size >= 12) throw new Error('Close a terminal tab first.');
    const python = (opts.python ?? pythonForPty)();
    if (!python) throw new Error('The terminal needs python3. Install the Xcode command line tools: xcode-select --install');
    if (!approved.has(cwd)) {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', message: 'Open an interactive shell in this folder?',
        detail: `${cwd}\n\nCommands you type run as you, like in Terminal.`,
        buttons: ['Open shell', 'Cancel'], defaultId: 0, cancelId: 1, noLink: true,
      });
      if (response !== 0 || win.isDestroyed()) throw new Error('Terminal not opened.');
      approved.add(cwd);
    }
    const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
    const child = spawn(python, ['-u', '-c', PTY_HELPER], { cwd, env: ptyEnv(process.env, shell), stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    const id = `pty_${randomUUID()}`;
    const owner = event.sender;
    shells.set(id, { child, owner });
    if (!watching.has(owner)) {
      watching.add(owner);
      owner.once('destroyed', () => { for (const [k, s] of shells) if (s.owner === owner) { s.child.kill('SIGHUP'); shells.delete(k); } });
    }
    const send = (channel: string, payload: unknown) => { if (!owner.isDestroyed()) owner.send(channel, payload); };
    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (data: string) => send(PTY_CHANNELS.data, { id, data }));
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (data: string) => send(PTY_CHANNELS.data, { id, data }));
    child.stdin!.on('error', () => undefined);
    (child.stdio[3] as NodeJS.WritableStream | null)?.on('error', () => undefined);
    child.once('exit', (code) => { shells.delete(id); send(PTY_CHANNELS.exit, { id, code }); });
    resize(child, rawCols, rawRows);
    return { id, shell };
  });
  ipcMain.handle(PTY_CHANNELS.write, (event, id: unknown, data: unknown) => {
    const s = owned(event, id);
    if (!s || typeof data !== 'string' || data.length > 64_000 || !s.child.stdin || s.child.stdin.destroyed) return false;
    s.child.stdin.write(data);
    return true;
  });
  ipcMain.handle(PTY_CHANNELS.resize, (event, id: unknown, cols: unknown, rows: unknown) => {
    const s = owned(event, id);
    return s ? resize(s.child, cols, rows) : false;
  });
  ipcMain.handle(PTY_CHANNELS.close, (event, id: unknown) => {
    const s = owned(event, id);
    if (!s) return false;
    s.child.stdin?.end();
    s.child.kill('SIGHUP');
    shells.delete(id as string);
    return true;
  });
}

function resize(child: ChildProcess, cols: unknown, rows: unknown): boolean {
  const c = Number(cols), r = Number(rows);
  const ctl = child.stdio[3] as NodeJS.WritableStream | null;
  if (!ctl || !Number.isInteger(c) || !Number.isInteger(r) || c < 2 || r < 2) return false;
  ctl.write(`${Math.min(r, 1000)} ${Math.min(c, 1000)}\n`);
  return true;
}
