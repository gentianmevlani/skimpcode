import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localModels } from '../electron/agent-accounts';

describe('localModels', () => {
  it('reads Ollama manifests, LM Studio folders and the Hugging Face cache', () => {
    const home = mkdtempSync(join(tmpdir(), 'skimp-home-'));
    const tag = join(home, '.ollama/models/manifests/registry.ollama.ai/library/qwen2.5-coder');
    mkdirSync(tag, { recursive: true });
    writeFileSync(join(tag, '3b'), JSON.stringify({ layers: [{ size: 1000 }, { size: 24 }] }));
    const lm = join(home, '.lmstudio/models/lmstudio-community/gemma');
    mkdirSync(lm, { recursive: true });
    writeFileSync(join(lm, 'w.gguf'), 'x'.repeat(10));
    const hf = join(home, '.cache/huggingface/hub/models--org--name/blobs');
    mkdirSync(hf, { recursive: true });
    writeFileSync(join(hf, 'b'), 'x'.repeat(5));
    const env = { ...process.env };
    delete process.env.OLLAMA_MODELS; delete process.env.HF_HUB_CACHE; delete process.env.HF_HOME;
    try {
      expect(localModels(home)).toEqual([
        { id: 'ollama', label: 'Ollama', models: [{ name: 'qwen2.5-coder:3b', bytes: 1024 }] },
        { id: 'lmstudio', label: 'LM Studio', models: [{ name: 'lmstudio-community/gemma', bytes: 10 }] },
        { id: 'huggingface', label: 'Hugging Face', models: [{ name: 'org/name', bytes: 5 }] },
      ]);
      expect(localModels(mkdtempSync(join(tmpdir(), 'skimp-empty-')))).toEqual([]);
    } finally {
      Object.assign(process.env, env);
    }
  });
});

it('keeps partial downloads, empty folders and linked directories out of the inventory', async () => {
  const { symlinkSync, rmSync } = await import('node:fs');
  const home = mkdtempSync(join(tmpdir(), 'skimp-models-'));
  try {
    const weights = join(home, 'Models', 'coding');
    mkdirSync(weights, { recursive: true });
    writeFileSync(join(weights, 'config.json'), '{}');
    writeFileSync(join(weights, 'part.safetensors'), '123');
    writeFileSync(join(weights, 'coder.gguf'), '4567');
    writeFileSync(join(weights, 'more.gguf.partial'), '5');
    symlinkSync(weights, join(home, 'Models', 'linked'));
    const models = localModels(home).filter(r => ['gguf', 'mlx'].includes(r.id));
    expect(models.map(r => r.models)).toEqual([[{ name: 'coding/coder.gguf', bytes: 4 }], [{ name: 'coding', bytes: 3 }]]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

it('returns only recognized login methods and never echoes CLI output', async () => {
  const { accountStatus, agyLoginInfo } = await import('../electron/agent-accounts');
  expect(accountStatus('codex', 'Logged in using an API key - masked')).toBe('API key');
  expect(accountStatus('codex', 'Logged in using ChatGPT')).toBe('ChatGPT');
  expect(accountStatus('cursor', '✓ Logged in as person@example.test')).toBe('Cursor login');
  expect(accountStatus('opencode', 'OpenCode Go api')).toBe('Go credential');
  expect(accountStatus('gemini-cli', 'Signed in as name@example.test (Google OAuth).')).toBe('Google OAuth');
  expect(agyLoginInfo('Signed in as name@example.test (Google OAuth).')).toEqual({ method: 'Google OAuth', email: 'name@example.test' });
  expect(agyLoginInfo('Signed in as org@corp.test (Enterprise SSO).')).toEqual({ method: 'Enterprise SSO', email: 'org@corp.test' });
  expect(agyLoginInfo('Not signed in.')).toEqual({ method: null, email: null });
  expect(accountStatus('gemini-cli', 'Not signed in.')).toBeNull();
  expect(accountStatus('codex', 'Logged in using unknown-secret')).toBeNull();
});

it('parses agy usage --json into per-model-family PlanUsage limits', async () => {
  const { parseAgyUsage } = await import('../electron/agent-accounts');
  const sample = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            buckets: [
              { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.28, reset_time: '2026-12-22T13:28:42Z' },
              { id: 'gemini-5h', window: '5h', remaining_fraction: 0.34, reset_time: '2026-12-17T02:56:57Z' },
            ],
          },
          {
            name: 'Claude and GPT models',
            buckets: [
              { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.9 },
              { id: '3p-5h', window: '5h', remaining_fraction: 1 },
            ],
          },
        ],
      },
    },
  });
  const gemini = parseAgyUsage(sample, 'gemini-4-neon', '2026-12-16T23:00:00Z');
  expect(gemini).toEqual({
    providerId: 'gemini-cli',
    plan: null,
    observedAt: '2026-12-16T23:00:00Z',
    limits: [
      { id: 'primary', usedPercent: 66, windowMinutes: 300, resetsAt: '2026-12-17T02:56:57Z' },
      { id: 'secondary', usedPercent: 72, windowMinutes: 10080, resetsAt: '2026-12-22T13:28:42Z' },
    ],
  });
  const thirdParty = parseAgyUsage(sample, 'claude-opus-5-5', '2026-12-16T23:00:00Z');
  expect(thirdParty?.limits.map((l) => [l.id, l.usedPercent])).toEqual([['primary', 0], ['secondary', 10]]);
});

it('reads Claude extra usage and overage models from config and caches localModelsAsync', async () => {
  const { rmSync } = await import('node:fs');
  const { agentAccounts, binaries, invalidateAgentAccountsCache, localModelsAsync, readClaudePlanExtras } = await import('../electron/agent-accounts');
  const { vi } = await import('vitest');
  const dir = mkdtempSync(join(tmpdir(), 'skimp-claude-cfg-'));
  const cfg = join(dir, '.claude.json');
  writeFileSync(cfg, JSON.stringify({
    oauthAccount: { hasExtraUsageEnabled: false },
    cachedGrowthBookFeatures: { tengu_usage_overage_included_models: ['Fable 5.2', 'Mythos 5.2'] },
  }));
  const tag = join(dir, '.ollama/models/manifests/registry.ollama.ai/library/llama');
  mkdirSync(tag, { recursive: true });
  writeFileSync(join(tag, '8b'), JSON.stringify({ layers: [{ size: 512 }] }));
  const prevOllama = process.env.OLLAMA_MODELS;
  const prevHf = process.env.HF_HOME;
  const prevHub = process.env.HF_HUB_CACHE;
  delete process.env.OLLAMA_MODELS;
  delete process.env.HF_HOME;
  delete process.env.HF_HUB_CACHE;
  const spies = (['codex', 'gemini-cli', 'cursor', 'opencode'] as const).map((k) => vi.spyOn(binaries, k).mockReturnValue(null));
  const prevClaude = process.env.ISLX_CLAUDE_BIN;
  process.env.ISLX_CLAUDE_BIN = '';
  try {
    expect(await readClaudePlanExtras(cfg)).toEqual({ extraUsage: false, overageModels: ['Fable 5.2', 'Mythos 5.2'] });
    expect(await readClaudePlanExtras(join(dir, 'missing.json'))).toEqual({ extraUsage: null, overageModels: [] });
    const first = await localModelsAsync(dir);
    expect(first).toEqual([{ id: 'ollama', label: 'Ollama', models: [{ name: 'llama:8b', bytes: 512 }] }]);
    // Cached within TTL even if file changes until force=true.
    writeFileSync(join(tag, '70b'), JSON.stringify({ layers: [{ size: 1024 }] }));
    expect(await localModelsAsync(dir)).toEqual(first);
    expect((await localModelsAsync(dir, { force: true }))[0]?.models).toHaveLength(2);
    invalidateAgentAccountsCache();
    const accts = await agentAccounts();
    expect(accts.find((a) => a.id === 'cursor')?.label).toBe('Cursor');
  } finally {
    spies.forEach((s) => s.mockRestore());
    if (prevClaude === undefined) delete process.env.ISLX_CLAUDE_BIN; else process.env.ISLX_CLAUDE_BIN = prevClaude;
    if (prevOllama === undefined) delete process.env.OLLAMA_MODELS; else process.env.OLLAMA_MODELS = prevOllama;
    if (prevHf === undefined) delete process.env.HF_HOME; else process.env.HF_HOME = prevHf;
    if (prevHub === undefined) delete process.env.HF_HUB_CACHE; else process.env.HF_HUB_CACHE = prevHub;
    rmSync(dir, { recursive: true, force: true });
  }
});

it('detects Antigravity sign-in variants, switches via logout+login, and refreshes email/models/usage', async () => {
  const { chmodSync, rmSync } = await import('node:fs');
  const {
    agentAccounts,
    agyLoginInfo,
    binaries,
    cachedAgyUsage,
    cursorEmail,
    invalidateAgentAccountsCache,
    readAgyUsage,
    signInCliCommand,
  } = await import('../electron/agent-accounts');
  const { vi } = await import('vitest');

  expect(agyLoginInfo('✓ Signed in as dev@example.test (Google Workspace).')).toEqual({ method: 'Google Workspace', email: 'dev@example.test' });
  expect(agyLoginInfo('Signed in as solo@example.test.')).toEqual({ method: 'Antigravity login', email: 'solo@example.test' });
  expect(agyLoginInfo('Signed in via Application Default Credentials.')).toEqual({ method: 'Google Cloud', email: null });
  expect(agyLoginInfo('Signed in with GEMINI_API_KEY.')).toEqual({ method: 'API key', email: null });
  expect(agyLoginInfo('Not signed in. Run agy login.')).toEqual({ method: null, email: null });
  expect(cursorEmail('✓ Logged in as support@example.test')).toBe('support@example.test');
  expect(cursorEmail('Not logged in')).toBeNull();
  expect(signInCliCommand('gemini-cli', '/usr/local/bin/agy', { switchAccount: false })).toBe("'/usr/local/bin/agy' login");
  expect(signInCliCommand('gemini-cli', '/usr/local/bin/agy', { switchAccount: true })).toBe("'/usr/local/bin/agy' logout; '/usr/local/bin/agy' login");

  const dir = mkdtempSync(join(tmpdir(), 'skimp-agy-switch-'));
  const agy = join(dir, 'agy');
  const cursor = join(dir, 'cursor-agent');
  const state = join(dir, 'who.txt');
  writeFileSync(state, 'first@example.test');
  writeFileSync(agy, `#!/bin/sh
WHO="$(cat "${state}")"
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "Signed in as $WHO (Google OAuth)."
  exit 0
fi
if [ "$1" = "models" ]; then
  if [ "$WHO" = "second@example.test" ]; then
    printf "gemini-4-neon-high\\tGemini Neon (High)\\ngemini-4-hydrogen-low\\tGemini Hydrogen (Low)\\n"
  else
    printf "gemini-4-neon-high\\tGemini Neon (High)\\n"
  fi
  exit 0
fi
if [ "$1" = "usage" ]; then
  printf '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.2}]}]}}}\\n'
  exit 0
fi
`);
  writeFileSync(cursor, `#!/bin/sh
echo "✓ Logged in as editor@example.test"
`);
  chmodSync(agy, 0o755);
  chmodSync(cursor, 0o755);

  const sCodex = vi.spyOn(binaries, 'codex').mockReturnValue(null);
  const sClaude = vi.spyOn(binaries, 'claude-code').mockReturnValue(null);
  const sOpenCode = vi.spyOn(binaries, 'opencode').mockReturnValue(null);
  const sAgy = vi.spyOn(binaries, 'gemini-cli').mockReturnValue(agy);
  const sCursor = vi.spyOn(binaries, 'cursor').mockReturnValue(cursor);
  try {
    invalidateAgentAccountsCache();
    const first = await agentAccounts({ force: true });
    expect(first.find((a) => a.id === 'gemini-cli')).toMatchObject({
      installed: true,
      signedIn: true,
      email: 'first@example.test',
      method: 'Google OAuth',
      models: [{ id: 'gemini-4-neon', label: 'Gemini Neon' }],
    });
    expect(first.find((a) => a.id === 'cursor')).toMatchObject({
      installed: true,
      signedIn: true,
      email: 'editor@example.test',
    });

    // Populate usage cache under the first Antigravity account.
    expect((await readAgyUsage('gemini-4-neon', { force: true }))?.limits[0]?.usedPercent).toBe(80);
    expect(cachedAgyUsage('gemini-4-neon')).not.toBeNull();

    // Switch Antigravity account and force-refresh; new email + models appear and stale usage cache clears.
    writeFileSync(state, 'second@example.test');
    const second = await agentAccounts({ force: true });
    expect(second.find((a) => a.id === 'gemini-cli')).toMatchObject({
      installed: true,
      signedIn: true,
      email: 'second@example.test',
      models: [
        { id: 'gemini-4-neon', label: 'Gemini Neon' },
        { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen' },
      ],
    });
    expect(cachedAgyUsage('gemini-4-neon')).toBeNull();
  } finally {
    invalidateAgentAccountsCache();
    sCodex.mockRestore();
    sClaude.mockRestore();
    sOpenCode.mockRestore();
    sAgy.mockRestore();
    sCursor.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('probes extra profile emails, groups accounts by email, and plans parallel vs single-session logins', async () => {
  const { chmodSync, rmSync } = await import('node:fs');
  const { binaries, invalidateAgentAccountsCache, planEmailConnect, probeAgentLogins } = await import('../electron/agent-accounts');
  const { addAccount, addSavedEmail, listSavedEmails, removeSavedEmail } = await import('../electron/agent-logins');
  const { buildEmailBundles } = await import('../src/workspace-product/v4/home/hero-board');
  const { vi } = await import('vitest');

  const dir = mkdtempSync(join(tmpdir(), 'skimp-email-hub-'));
  const file = join(dir, 'agent-accounts.json');
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  const agy = join(dir, 'agy');
  const cursor = join(dir, 'cursor-agent');

  // Primary Claude is alpha@example.test; second profile is beta@example.test; third profile is unsigned.
  const signedExtra = addAccount('claude-code', 'Account 2', file);
  const unsignedExtra = addAccount('claude-code', 'Account 3', file);

  writeFileSync(claude, `#!/bin/sh
if [ "$CLAUDE_CONFIG_DIR" = "${signedExtra.account.dir}" ]; then
  echo '{"loggedIn":true,"email":"beta@example.test","subscriptionType":"max","authMethod":"claude.ai"}'
elif [ -n "$CLAUDE_CONFIG_DIR" ]; then
  echo '{"loggedIn":false}'
else
  echo '{"loggedIn":true,"email":"alpha@example.test","subscriptionType":"pro","authMethod":"claude.ai"}'
fi
`);
  writeFileSync(codex, `#!/bin/sh
echo "Not logged in"
`);
  writeFileSync(agy, `#!/bin/sh
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "Signed in as beta@example.test (Google OAuth)."
  exit 0
fi
echo ""
`);
  writeFileSync(cursor, `#!/bin/sh
echo "✓ Logged in as gamma@example.test"
`);
  for (const b of [claude, codex, agy, cursor]) chmodSync(b, 0o755);

  const prevClaudeBin = process.env.ISLX_CLAUDE_BIN;
  process.env.ISLX_CLAUDE_BIN = claude;
  const sClaude = vi.spyOn(binaries, 'claude-code').mockReturnValue(claude);
  const sCodex = vi.spyOn(binaries, 'codex').mockReturnValue(codex);
  const sAgy = vi.spyOn(binaries, 'gemini-cli').mockReturnValue(agy);
  const sCursor = vi.spyOn(binaries, 'cursor').mockReturnValue(cursor);
  const sOpenCode = vi.spyOn(binaries, 'opencode').mockReturnValue(null);

  try {
    invalidateAgentAccountsCache();
    expect(addSavedEmail('Delta@Example.test', file)).toEqual(['delta@example.test']);
    expect(listSavedEmails(file)).toEqual(['delta@example.test']);

    const claudeRows = await probeAgentLogins('claude-code', { force: true, file });
    expect(claudeRows.map((r) => ({ label: r.label, email: r.email, status: r.status, plan: r.plan }))).toEqual([
      { label: 'Your login', email: 'alpha@example.test', status: 'ready', plan: 'pro' },
      { label: 'Account 2', email: 'beta@example.test', status: 'ready', plan: 'max' },
      { label: 'Account 3', email: null, status: 'signed-out', plan: null },
    ]);
    expect(unsignedExtra.account.id).toBe(claudeRows[2]?.id);

    // Plan connecting delta@example.test: primary Claude is busy on alpha, so it creates a parallel CLAUDE_CONFIG_DIR
    // with --email 'delta@example.test'; primary Codex is signed out so it connects primary; Antigravity & Cursor are
    // active on other emails so they are skipped unless switchSingleSession is true.
    const plan = await planEmailConnect('delta@example.test', { file, switchSingleSession: false });
    expect(plan.steps.map((s) => s.agent)).toEqual(['claude-code', 'codex']);
    expect(plan.steps[0]?.command).toContain('CLAUDE_CONFIG_DIR=');
    expect(plan.steps[0]?.command).toContain("auth login --email 'delta@example.test'");
    expect(plan.steps[1]?.command).toBe(`'${codex}' login`);
    expect(plan.skippedActiveElsewhere).toEqual(['gemini-cli', 'cursor']);

    // Explicitly switching Antigravity to alpha@example.test runs logout; login.
    const switchPlan = await planEmailConnect('alpha@example.test', {
      file,
      providers: ['gemini-cli'],
      switchSingleSession: true,
    });
    expect(switchPlan.steps).toEqual([
      { agent: 'gemini-cli', label: 'Antigravity', command: `'${agy}' logout; '${agy}' login` },
    ]);

    const { agentAccounts } = await import('../electron/agent-accounts');
    const accts = await agentAccounts({ force: true });
    const refreshedClaude = await probeAgentLogins('claude-code', { force: true, file });
    const refreshedCodex = await probeAgentLogins('codex', { force: true, file });
    const bundles = buildEmailBundles(accts, { 'claude-code': refreshedClaude, codex: refreshedCodex }, listSavedEmails(file));

    const betaBundle = bundles.find((b) => b.email === 'beta@example.test');
    expect(betaBundle?.connectedCount).toBe(2); // Claude Account 2 (Max) + Antigravity
    expect(betaBundle?.slots.find((s) => s.id === 'claude-code')).toMatchObject({ state: 'connected', detail: 'Connected · Max' });
    expect(betaBundle?.slots.find((s) => s.id === 'gemini-cli')).toMatchObject({ state: 'connected', detail: 'Connected · Google OAuth' });
    expect(betaBundle?.slots.find((s) => s.id === 'cursor')).toMatchObject({ state: 'active-elsewhere', detail: 'Active: gamma@example.test' });

    removeSavedEmail('delta@example.test', file);
    expect(listSavedEmails(file)).not.toContain('delta@example.test');
  } finally {
    invalidateAgentAccountsCache();
    if (prevClaudeBin === undefined) delete process.env.ISLX_CLAUDE_BIN; else process.env.ISLX_CLAUDE_BIN = prevClaudeBin;
    sClaude.mockRestore();
    sCodex.mockRestore();
    sAgy.mockRestore();
    sCursor.mockRestore();
    sOpenCode.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('shows an Antigravity reading for ten minutes without starting agy again, unless a turn has just refreshed it', async () => {
  const { chmodSync, readFileSync, rmSync } = await import('node:fs');
  const { AGY_USAGE_DISPLAY_MS, binaries, invalidateAgentAccountsCache, providerPlanUsage } = await import('../electron/agent-accounts');
  const { vi } = await import('vitest');
  const dir = mkdtempSync(join(tmpdir(), 'skimp-agy-often-'));
  const [agy, runs, left] = [join(dir, 'agy'), join(dir, 'runs'), join(dir, 'left')];
  writeFileSync(runs, '');
  writeFileSync(left, '0.8');
  writeFileSync(agy, `#!/bin/sh
echo x >> "${runs}"
printf '{"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":%s}]}]}}}' "$(cat "${left}")"
`);
  chmodSync(agy, 0o755);
  const bin = vi.spyOn(binaries, 'gemini-cli').mockReturnValue(agy);
  const clock = vi.spyOn(Date, 'now');
  const started = () => readFileSync(runs, 'utf8').length / 2;
  const used = async (opts: Parameters<typeof providerPlanUsage>[2]) => (await providerPlanUsage('gemini-cli', 'gemini-4-neon', opts))?.limits[0]?.usedPercent;
  const shown = { maxAgeMs: AGY_USAGE_DISPLAY_MS };
  try {
    invalidateAgentAccountsCache();
    const t0 = 2_000_000_000_000;
    clock.mockReturnValue(t0);
    expect(await used(shown)).toBe(20);
    for (let minute = 1; minute <= 9; minute++) {
      clock.mockReturnValue(t0 + minute * 60_000);
      expect(await used(shown)).toBe(20);
    }
    expect(started()).toBe(1);
    // The reading after a turn is under way: the gauge waits for it instead of showing the old one.
    writeFileSync(left, '0.5');
    const afterTurn = used({ force: true });
    expect(await used(shown)).toBe(50);
    await afterTurn;
    expect(started()).toBe(2);
    // Whoever decides something by the reading still gets a fresh one.
    clock.mockReturnValue(t0 + 10 * 60_000);
    await used({});
    expect(started()).toBe(3);
  } finally {
    invalidateAgentAccountsCache();
    clock.mockRestore();
    bin.mockRestore();
    rmSync(dir, { recursive: true, force: true });
  }
});
