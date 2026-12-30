import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopProviderRouter, formatHostedHttpError } from '../electron/workspace-host-ipc';
import { SmartRouterStore } from '../electron/smart-router-store';
import { resetTime, usageLimit } from '../shared/agent-fallback';

vi.mock('../electron/agent-accounts', async (original) => {
  const mod = await original<typeof import('../electron/agent-accounts')>();
  return { ...mod, binaries: { ...mod.binaries, codex: () => process.env.ISLX_CODEX_BIN || null } };
});

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, removeHandler: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  app: undefined,
}));

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sse(frames: object[]): Response {
  const body = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

describe('hosted coding tools routing and HTTP 429/402 diagnostics for PlanTakeover', () => {

  it('includes parsed error body and Retry-After reset hint on HTTP 429 and 402 for PlanTakeover', async () => {
    const res429 = new Response(
      JSON.stringify({ error: { message: 'Rate limit exceeded for org' } }),
      { status: 429, headers: { 'retry-after': '180' } },
    );
    const msg429 = await formatHostedHttpError('Cerebras', res429);
    expect(msg429).toContain('HTTP 429');
    expect(msg429).toContain('Rate limit exceeded for org');
    expect(usageLimit(msg429).limited).toBe(true);
    const now = Date.UTC(2026, 11, 25, 12, 0, 0);
    const resetAt = resetTime(msg429, now);
    expect(resetAt).toBe(now + 180_000);

    const res402 = new Response(
      JSON.stringify({ error: { message: 'Insufficient credits' } }),
      { status: 402 },
    );
    const msg402 = await formatHostedHttpError('OpenRouter', res402);
    expect(msg402).toContain('HTTP 402');
    expect(msg402).toContain('Insufficient credits');
    expect(usageLimit(msg402).limited).toBe(true);
  });
});
