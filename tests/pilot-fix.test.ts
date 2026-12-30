import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const electronState = vi.hoisted(() => ({
  openDialogResult: { canceled: false, filePaths: [''] },
  sessions: [] as { file: string; opts: Record<string, unknown> }[],
  signedInPlans: vi.fn<(_allowed: readonly string[]) => Promise<string[]>>(async () => []),
  claudeBin: null as string | null,
}));

vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  dialog: { showOpenDialog: vi.fn(async () => electronState.openDialogResult) },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  BrowserWindow: class {
    webContents = {
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      getURL: () => '',
      send: vi.fn(),
    };
    once = vi.fn();
    loadFile = vi.fn(async () => undefined);
    isDestroyed = () => false;
    show = vi.fn();
    destroy = vi.fn();
    static fromWebContents = vi.fn();
    static getFocusedWindow = vi.fn();
  },
}));

vi.mock('../electron/agent-accounts.js', () => ({
  signedInPlans: (allowed: readonly string[]) => electronState.signedInPlans(allowed),
}));

vi.mock('../electron/creative-subscription.js', () => ({
  claudeBinary: () => electronState.claudeBin,
}));

vi.mock('../packages/pilot-fix/session.mjs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../packages/pilot-fix/session.mjs')>();
  return {
    ...actual,
    createSession: (file: string, opts: Record<string, unknown>) => {
      electronState.sessions.push({ file, opts });
      return { request: vi.fn(), close: vi.fn() };
    },
  };
});

import { registerPilotLayout } from '../electron/pilot-layout';
import { prove } from '../packages/pilot-fix/geometry.mjs';
import { capture } from '../packages/pilot-fix/provider.mjs';
import { launchChrome } from '../packages/pilot-fix/session.mjs';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'pilot-fix-unit-'));
  electronState.sessions = [];
  electronState.signedInPlans.mockReset();
  electronState.signedInPlans.mockResolvedValue([]);
  electronState.claudeBin = null;
  const html = join(dir, 'page.html');
  writeFileSync(html, '<!doctype html><head></head><body><p>Hello</p></body>');
  electronState.openDialogResult = { canceled: false, filePaths: [html] };
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Pilot Point-to-Fix provider selection and runtime diagnostics', () => {
  it('selects provider "claude" with resolved claudeBinary when signed into Claude CLI without a metered Anthropic key', async () => {
    electronState.claudeBin = '/custom/bin/claude';
    electronState.signedInPlans.mockResolvedValue(['claude-code']);

    const pilot = registerPilotLayout(dir, () => null);
    await pilot.open();

    expect(electronState.sessions).toHaveLength(1);
    expect(electronState.sessions[0]!.opts).toMatchObject({
      provider: 'claude',
      claudeBin: '/custom/bin/claude',
    });
  });

  it('prefers metered anthropic when an API key is active, and falls back to ollama when neither key nor signed-in Claude CLI exists', async () => {
    electronState.claudeBin = '/custom/bin/claude';
    electronState.signedInPlans.mockResolvedValue(['claude-code']);

    const withKey = registerPilotLayout(dir, () => 'sk-ant-metered');
    await withKey.open();
    expect(electronState.sessions[0]!.opts.provider).toBe('anthropic');

    electronState.sessions = [];
    electronState.signedInPlans.mockResolvedValue([]);
    const noLogin = registerPilotLayout(dir, () => null);
    await noLogin.open();
    expect(electronState.sessions[0]!.opts.provider).toBe('ollama');
  });

  it('executes the resolved claudeBin path in provider.mjs instead of bare "claude" on PATH', async () => {
    const fakeClaude = join(dir, 'claude-custom');
    const packet = JSON.stringify({
      is_error: false,
      num_turns: 1,
      result: JSON.stringify({ trigger: 'collision', op: 'nav.wrap' }),
      usage: { input_tokens: 42, output_tokens: 12 },
      modelUsage: { 'claude-opus-5-6': {} },
    });
    writeFileSync(fakeClaude, `#!/bin/sh\nprintf '%s' '${packet}'\n`);
    chmodSync(fakeClaude, 0o755);

    const prevPath = process.env.PATH;
    process.env.PATH = '/usr/bin:/bin';
    try {
      const out = await capture(
        'claude',
        { failures: ['collision'], operations: ['nav.wrap'] },
        new AbortController().signal,
        () => null,
        { claudeBin: fakeClaude },
      );
      expect(out.proposal).toEqual({ trigger: 'collision', op: 'nav.wrap' });
      expect(out.usage.total).toBe(54);
    } finally {
      process.env.PATH = prevPath;
    }
  });

  it('surfaces a clear human message when Z3 or cvc5 is missing', async () => {
    const box = { x: 0, y: 0, r: 90_000, b: 20_000, clip: [], peers: [] };
    const facts = { width: 375, scrollWidth: 375, boxes: [box] };
    await expect(
      prove(facts, async () => ({
        z3: { status: 'unavailable', error: 'z3 binary not found' },
        cvc5: { status: 'unsat', error: null },
      })),
    ).rejects.toThrow(/Install Z3.*brew install z3/i);

    await expect(
      prove(facts, async () => ({
        z3: { status: 'unavailable', error: 'z3 binary not found' },
        cvc5: { status: 'unavailable', error: 'cvc5 binary not found' },
      })),
    ).rejects.toThrow(/Z3 and cvc5/i);
  });

  it('surfaces a clear human message when Google Chrome is unavailable', async () => {
    const prev = process.env.ISLX_CHROMIUM_EXECUTABLE;
    process.env.ISLX_CHROMIUM_EXECUTABLE = join(dir, 'missing-chrome-binary');
    try {
      await expect(launchChrome()).rejects.toThrow(/Install Google Chrome.*ISLX_CHROMIUM_EXECUTABLE/i);
    } finally {
      if (prev === undefined) delete process.env.ISLX_CHROMIUM_EXECUTABLE;
      else process.env.ISLX_CHROMIUM_EXECUTABLE = prev;
    }
  });
});
