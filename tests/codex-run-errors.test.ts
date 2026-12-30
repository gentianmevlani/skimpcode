import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: class {} }));
import { claudeRun, codexRun } from '../electron/creative-subscription';

const saved = process.env.ISLX_CODEX_BIN;
afterEach(() => {
  if (saved === undefined) delete process.env.ISLX_CODEX_BIN;
  else process.env.ISLX_CODEX_BIN = saved;
});

/** Codex repeats the whole prompt on stderr before it fails, so the words of the prompt must not decide what went wrong. */
const fails = async (prompt: string, error: string) => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-errors-'));
  const bin = join(dir, 'codex');
  writeFileSync(bin, `#!/bin/sh\nfor last; do :; done\nprintf 'user\\n%s\\n' "$last" >&2\nprintf '%s\\n' ${JSON.stringify(error)} >&2\nexit 1\n`, { mode: 0o755 });
  process.env.ISLX_CODEX_BIN = bin;
  return codexRun(dir, prompt, new AbortController().signal).then(() => 'no error', (err: Error) => err.message);
};

it('names the real reason Codex failed, whatever the prompt says', async () => {
  const prompt = 'Never buy, delete or sign in unless the task asks for it. Mind the rate limit.';
  expect(await fails(prompt, "ERROR: You've hit your usage limit. Try again at 1:17 PM.")).toContain('usage limit');
  expect(await fails(prompt, 'ERROR: unexpected status 401 Unauthorized')).toBe('Codex: Sign in to Codex (ChatGPT) first.');
  expect(await fails(prompt, 'ERROR: stream disconnected')).toContain('stream disconnected');
});

it('leaves no copy of a Claude question in the session history', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-run-'));
  const bin = join(dir, 'claude');
  writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${join(dir, 'args')}'\necho fine\n`, { mode: 0o755 });
  vi.stubEnv('ISLX_CLAUDE_BIN', bin);
  try { expect(await claudeRun(dir, 'a question', new AbortController().signal)).toBe('fine'); } finally { vi.unstubAllEnvs(); }
  expect(readFileSync(join(dir, 'args'), 'utf8').split('\n')).toContain('--no-session-persistence');
});
