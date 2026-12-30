import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEvent } from '../electron/background-agents';
import { nightCommand } from '../electron/night-shift';
import { wrapSpawnWithSandbox } from '../shared/command-sandbox.mjs';

describe('Night Shift on an Antigravity plan', () => {
  it('never uses the shared server, keeps the keychain shut, and refuses the step that needs its tools off', () => {
    const { args } = nightCommand('antigravity', '/bin/agy', { dir: '/private/tmp/w', prompt: 'p' });
    const line = args.join('\n');
    expect(args).toContain('--no-server');
    for (const closed of ['Library/Keychains', '.gemini/config/mcp_config.json', '.gemini/antigravity-browser-profile'])
      expect(line).toMatch(new RegExp(`deny file-read\\* file-write\\* \\(literal "[^"]*${closed.replace(/[.]/g, '\\.')}"`));
    expect(() => nightCommand('antigravity', '/bin/agy', { dir: '/w', prompt: 'p', readOnly: true })).toThrow();
  });

  it('reads its stream', () => {
    const tool = { event: 'step_update', step_update: { step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command', tool_info: { parameters: { CommandLine: 'npm test' } } } };
    expect(parseEvent(JSON.stringify(tool), 'antigravity')).toEqual({ activity: 'run_command npm test' });
    expect(parseEvent(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: 'done\n' } }), 'antigravity')).toEqual({ summary: 'done' });
    expect(parseEvent(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'RESOURCE_EXHAUSTED' } }), 'antigravity')).toEqual({ failed: 'RESOURCE_EXHAUSTED' });
  });

  it.runIf(process.platform === 'darwin')('opens a terminal of its own in the sandbox only when allowed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pty-'));
    try {
      const open = (allowPty: boolean) => {
        const w = wrapSpawnWithSandbox('/usr/bin/python3', ['-I', '-c', 'import pty,os; m,s=pty.openpty(); os.write(s,b"ok"); print(os.read(m,2))'], { workspaceRoot: dir, cwd: dir, allowPty });
        return spawnSync(w.command, w.args, { cwd: dir, encoding: 'utf8' }).status;
      };
      expect([open(true), open(false)]).toEqual([0, 1]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
