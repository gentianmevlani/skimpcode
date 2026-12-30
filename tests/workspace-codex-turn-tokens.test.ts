import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const dirs: string[] = [];
// Never read the real ~/.codex in tests.
beforeEach(() => { vi.stubEnv('CODEX_HOME', join(tmpdir(), 'islx-test-no-codex-home')); });
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

it('charges a resumed Codex turn what it added, not the thread running total', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'islx-codex-tokens-'));
  dirs.push(dir);
  // Stand-in codex: like `codex exec resume`, it reports the thread's running total.
  const bin = join(dir, 'codex');
  writeFileSync(
    bin,
    `#!/bin/sh
if [ "$2" = "resume" ]; then total=5553638; cached=5292800; else total=3705305; cached=3489792; fi
echo '{"type":"thread.started","thread_id":"thread-1"}'
echo '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"ok"}}'
echo "{\\"type\\":\\"turn.completed\\",\\"usage\\":{\\"input_tokens\\":$((total - 1000)),\\"cached_input_tokens\\":$cached,\\"output_tokens\\":1000}}"
`,
  );
  chmodSync(bin, 0o755);
  vi.stubEnv('ISLX_CODEX_BIN', bin);
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const { codex } = createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir });

  const first = await codex({ prompt: 'audit', session: { checkoutPath: dir, providerId: 'codex', modelId: 'gpt-6.2-sol' } });
  expect(first.tokensUsed).toBe(3705305);
  expect(first.cachedTokens).toBe(3489792);
  expect(first.providerUsage).toMatchObject({ sessionId: 'thread-1', total: 3705305, cached: 3489792 });

  const second = await codex({
    prompt: 'where did that number come from?',
    session: { checkoutPath: dir, providerId: 'codex', modelId: 'gpt-6.2-sol', providerSessionId: 'thread-1', providerUsage: first.providerUsage },
  });
  expect(second.tokensUsed).toBe(5553638 - 3705305);
  expect(second.cachedTokens).toBe(5292800 - 3489792);
  expect(second.providerUsage).toMatchObject({ sessionId: 'thread-1', total: 5553638, cached: 5292800 });
});

it('counts Claude Code tokens the same way: cached reads included and reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'islx-claude-tokens-'));
  dirs.push(dir);
  const bin = join(dir, 'claude');
  writeFileSync(
    bin,
    `#!/bin/sh
echo '{"type":"system","subtype":"init","session_id":"s-1"}'
echo '{"type":"result","result":"ok","session_id":"s-1","usage":{"input_tokens":120,"cache_read_input_tokens":90000,"cache_creation_input_tokens":3000,"output_tokens":880}}'
`,
  );
  chmodSync(bin, 0o755);
  vi.stubEnv('ISLX_CLAUDE_BIN', bin);
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const out = await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir })['claude-code']({
    prompt: 'hi',
    session: { checkoutPath: dir, providerId: 'claude-code', modelId: 'claude-sonnet-4-5' },
  });
  expect(out.tokensUsed).toBe(120 + 90000 + 3000 + 880);
  expect(out.cachedTokens).toBe(90000);
});

it.each([false, true])('reads each Codex call and plan limit from the selected login (alternate=%s)', async alternate => {
  const dir = mkdtempSync(join(tmpdir(), 'islx-codex-plan-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'home/sessions'), { recursive: true });
  const bin = join(dir, 'codex');
  // Stand-in codex that, like the real one, logs each call and the plan limits to its rollout.
  writeFileSync(
    bin,
    `#!/bin/sh
log="$CODEX_HOME/sessions/rollout-2026-12-07T14-16-40-thread-9.jsonl"
for ctx in 51000 60000; do
  ts=$(node -e 'console.log(new Date().toISOString())')
  echo "{\\"timestamp\\":\\"$ts\\",\\"type\\":\\"event_msg\\",\\"payload\\":{\\"type\\":\\"token_count\\",\\"info\\":{\\"last_token_usage\\":{\\"input_tokens\\":$ctx}},\\"rate_limits\\":{\\"plan_type\\":\\"plus\\",\\"primary\\":{\\"used_percent\\":84,\\"window_minutes\\":300,\\"resets_at\\":1796690240}}}}" >> "$log"
done
echo '{"type":"thread.started","thread_id":"thread-9"}'
echo '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"ok"}}'
echo '{"type":"turn.completed","usage":{"input_tokens":111000,"cached_input_tokens":90000,"output_tokens":500}}'
`,
  );
  chmodSync(bin, 0o755);
  vi.stubEnv('ISLX_CODEX_BIN', bin);
  vi.stubEnv('CODEX_HOME', join(dir, alternate ? 'primary' : 'home'));
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(dir, 'accounts.json'));
  if (alternate) writeFileSync(join(dir, 'accounts.json'), JSON.stringify({ codex: [{ id: 'work', label: 'Work', dir: join(dir, 'home') }] }));
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const out = await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir }).codex({
    prompt: 'go',
    session: { checkoutPath: dir, providerId: 'codex', modelId: alternate ? 'login:work' : 'gpt-6.2-sol' },
  });
  if (alternate) {
    expect(out.planUsage?.accountId).toBe('work');
    const { providerPlanUsage } = await import('../electron/agent-accounts');
    expect(await providerPlanUsage('codex', 'login:work')).toMatchObject({ accountId: 'work', plan: 'plus' });
    expect(await providerPlanUsage('codex', 'login:missing')).toBeNull();
  }
  expect(out.calls).toEqual([51000, 60000]);
  expect(out.providerUsage).toMatchObject({ sessionId: 'thread-9', lastContext: 60000 });
  expect(out.planUsage?.limits[0]).toMatchObject({ id: 'primary', usedPercent: 84 });
});

it('shows a Codex patch that touches two files as one Edit step per file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'islx-codex-files-'));
  dirs.push(dir);
  const bin = join(dir, 'codex');
  writeFileSync(
    bin,
    `#!/bin/sh
echo '{"type":"thread.started","thread_id":"thread-2"}'
echo '{"type":"item.completed","item":{"id":"p1","type":"file_change","status":"completed","changes":[{"path":"/r/math.mjs","kind":"update"},{"path":"/r/math.test.mjs","kind":"update"}]}}'
echo '{"type":"item.completed","item":{"id":"m1","type":"agent_message","text":"ok"}}'
echo '{"type":"turn.completed"}'
`,
  );
  chmodSync(bin, 0o755);
  vi.stubEnv('ISLX_CODEX_BIN', bin);
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const steps: { id: string; name: string; target: string }[] = [];
  await createDesktopProviderRouter({ getActiveRepoRoot: () => dir, stateDir: dir }).codex({
    prompt: 'go',
    session: { checkoutPath: dir, providerId: 'codex', modelId: 'gpt-6.2-sol' },
    onTool: (t) => steps.push({ id: t.id, name: t.name, target: t.target }),
  });
  expect(steps.filter((s) => s.name === 'Edit').map((s) => [s.id, s.target])).toEqual([
    ['p1:0', '/r/math.mjs'],
    ['p1:1', '/r/math.test.mjs'],
  ]);
});
