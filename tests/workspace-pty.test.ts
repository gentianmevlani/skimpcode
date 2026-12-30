import { spawn } from 'node:child_process';
import os from 'node:os';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ dialog: {}, ipcMain: { handle: () => undefined } }));
const { PTY_HELPER, ptyEnv, pythonForPty } = await import('../electron/workspace-pty');

const python = pythonForPty();

describe.skipIf(!python)('PTY helper', () => {
  it('runs an interactive shell on a real terminal and honours resizes', async () => {
    const child = spawn(python!, ['-u', '-c', PTY_HELPER], {
      cwd: os.tmpdir(), env: ptyEnv(process.env, '/bin/sh'), stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout!.on('data', (d: Buffer) => { out += d.toString(); });
    const ctl = child.stdio[3] as NodeJS.WritableStream;
    ctl.write('33 101\n');
    await new Promise(r => setTimeout(r, 300));
    child.stdin!.write('[ -t 0 ] && echo IS_TTY; stty size; echo TERM=$TERM; exit 3\n');
    const code = await new Promise<number | null>(r => child.once('exit', r));
    expect(out).toContain('IS_TTY');
    expect(out).toContain('33 101');
    expect(out).toContain('TERM=xterm-256color');
    expect(code).toBe(3);
  }, 15_000);

  it('drops the app environment but keeps PATH and HOME', () => {
    const env = ptyEnv({ PATH: '/bin', HOME: '/h', ANTHROPIC_API_KEY: 'secret', ELECTRON_RUN_AS_NODE: '1' }, '/bin/zsh');
    expect(env).toMatchObject({ PATH: '/bin', HOME: '/h', TERM: 'xterm-256color', SKIMPCODE_SHELL: '/bin/zsh' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
  });
});
