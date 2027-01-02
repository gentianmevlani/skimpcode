import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NightShift, type NightAgentRequest } from '../electron/night-shift';
import { PlanTakeover, takeoverNote, type TakeoverTurn } from '../electron/plan-takeover';
import { SmartRouterStore } from '../electron/smart-router-store';
import { availableTakeoverApis, availableTakeoverLocals, createDesktopProviderRouter } from '../electron/workspace-host-ipc';
import { resetTime, usageLimit } from '../shared/agent-fallback';
import { DEFAULT_TAKEOVER_ORDER, TAKEOVER_PLANS } from '../shared/plan-takeover';

vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined, removeHandler: () => undefined },
  safeStorage: { isEncryptionAvailable: () => false },
  app: undefined,
}));

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function sse(frames: object[]): Response {
  const body = frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

describe('universal agent handoff after running out of tokens', () => {
  it('includes Agent SKIM1.0, Gemini API, and local Ollama in TAKEOVER_PLANS alongside subscriptions and API backups', () => {
    const ids = TAKEOVER_PLANS.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        'skimmer',
        'claude-code',
        'codex',
        'gemini-cli',
        'google',
        'openrouter',
        'cerebras',
        'grok',
        'ollama',
      ]),
    );
  });

  it('recognizes all provider token/quota exhaustion formats and ISO reset timestamps', () => {
    const samples = [
      'SkimpCode Cloud paused. Check the remaining allowance or try a smaller request. No overages.',
      'SkimpCode Cloud · Agent SKIM1.0 Fast HTTP 429: Monthly token allowance reached. Resets at 2026-12-28T02:30:00Z.',
      'OpenAI error: usage_limit_reached — You have exhausted your ChatGPT plan quota.',
      'Error code: billing_hard_limit_reached',
      'Claude Code stopped: Exceeded max budget ($5.00)',
      'Anthropic error: out of extra usage credits for this billing period',
      'OpenRouter HTTP 429: Rate limit exceeded: free-models-per-day.',
      'Gemini API: token quota exhausted for model gemini-2.5-pro',
    ];
    for (const msg of samples) {
      expect(usageLimit(msg).limited, msg).toBe(true);
    }

    const now = Date.parse('2026-12-26T18:00:00Z');
    expect(
      resetTime(
        'SkimpCode Cloud · Agent SKIM1.0 Fast HTTP 429: Monthly token allowance reached. Resets at 2026-12-28T02:30:00Z.',
        now,
      ),
    ).toBe(Date.parse('2026-12-28T02:30:00Z'));
  });

  it('detects Gemini API under spending policy and probes local tool-capable Ollama models for zero-cost reserve takeover', async () => {
    const stateDir = realpathSync(mkdtempSync(join(tmpdir(), 'handoff-api-state-')));
    dirs.push(stateDir);
    vi.stubEnv('GEMINI_API_KEY', 'AIza-test-gemini');
    vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test');

    const store = new SmartRouterStore(() => stateDir);
    store.configure({ mode: 'smart-auto', zeroApiSpend: true, allowEnvKeyOptIn: true });
    // Under $0 API Lock, metered Gemini API stays off while free OpenRouter remains eligible
    expect(availableTakeoverApis(stateDir, ['google', 'openrouter'])).toEqual(['openrouter']);

    store.configure({ zeroApiSpend: false });
    expect(availableTakeoverApis(stateDir, ['google', 'openrouter'])).toEqual(['openrouter', 'google']);

    const mockFetch = vi.fn(async (url: string) => {
      if (String(url).endsWith('/api/tags')) {
        return new Response(
          JSON.stringify({
            models: [{ name: 'qwen2.5-coder:7b', capabilities: ['completion', 'tools'] }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    });
    expect(await availableTakeoverLocals(['ollama'], mockFetch as unknown as typeof fetch)).toEqual(['ollama']);
    expect(await availableTakeoverLocals(['codex'], mockFetch as unknown as typeof fetch)).toEqual([]);
  });


  it('continues on a second ready login of the same provider when the first login runs out mid-turn, before falling back to other plans', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-multilogin-'));
    dirs.push(dir);
    let readyClaudeLogins = 1; // Login 1 just failed, Login 2 is still ready!
    let provider = 'claude-code';
    const sent: { provider: string; note: string; target: string }[] = [];

    const firstStopped: TakeoverTurn = {
      turnId: 't1',
      prompt: 'finish refactoring auth',
      providerId: 'claude-code',
      modelId: 'claude-sonnet-5-6', // resolved from modelConfig.modelId === 'auto'
      lifecycleState: 'FAILED',
      completedAt: new Date(1_000).toISOString(),
      error: "Usage limit reached on claude-code: You've hit your 5-hour limit · resets 11:59pm",
      toolCalls: [{ name: 'Edit', target: 'src/auth.ts', ok: true, source: 'provider' }],
    };

    const chat = {
      modelConfig: { providerId: 'claude-code', modelId: 'auto' },
      turns: [firstStopped] as TakeoverTurn[],
      projectRoot: '/repo',
    };

    const host = {
      workspaceRoot: '/repo',
      conversations: new Map([['c1', chat]]),
      isBusy: () => false,
      changedFiles: async () => ['src/auth.ts'],
      configureModel: async (m: { providerId: string; modelId: string }) => {
        provider = m.providerId;
        chat.modelConfig = { providerId: m.providerId, modelId: m.modelId };
      },
      submitConversationTurn: async (input: any) => {
        sent.push({ provider, note: input.takeover.note, target: input.takeover.step.target });
        if (provider === 'claude-code') {
          // Simulate Login 2 also running out mid-turn!
          readyClaudeLogins = 0;
          const secondStopped: TakeoverTurn = {
            turnId: 't2',
            prompt: input.prompt,
            providerId: 'claude-code',
            modelId: 'claude-sonnet-5-6',
            lifecycleState: 'FAILED',
            completedAt: new Date(2_000).toISOString(),
            error: "Usage limit reached on claude-code: You've hit your 5-hour limit · resets 11:59pm",
            toolCalls: [{ name: 'Edit', target: 'src/session.ts', ok: true, source: 'provider' }],
          };
          chat.turns.push(secondStopped);
          await takeover.turnFailed('c1', secondStopped);
          return;
        }
        chat.turns.push({
          turnId: 't3',
          prompt: input.prompt,
          providerId: provider,
          lifecycleState: 'COMPLETED',
          completedAt: new Date(3_000).toISOString(),
          error: null,
        });
      },
    };

    const takeover = new PlanTakeover({
      stateDir: dir,
      host: async () => host,
      signedIn: async () => ['claude-code', 'codex'],
      usage: async () => null,
      logins: (p) => (p === 'claude-code' ? 2 : 1),
      readyLogins: (p) => (p === 'claude-code' ? readyClaudeLogins : 1),
      now: () => 2_000,
    });
    try {
      takeover.configure({ enabled: true, order: ['claude-code', 'codex'] });
      await takeover.turnFailed('c1', firstStopped);

      // 1st takeover went to claude-code (Login 2), 2nd takeover went to codex once readyClaudeLogins === 0!
      expect(sent.map((s) => s.provider)).toEqual(['claude-code', 'codex']);
      expect(sent[0]!.note).toContain('Edit src/auth.ts');
      expect(sent[1]!.note).toContain('Edit src/session.ts');
    } finally {
      takeover.dispose();
    }
  });

  it('preserves checklist todos, fallback edited paths, and partial notes in takeoverNote, and injects handoff context on manual cross-agent retryOf', async () => {
    const note = takeoverNote(
      [
        {
          turnId: 't1',
          prompt: 'Implement CSV export and tests',
          providerId: 'skimmer',
          lifecycleState: 'FAILED',
          completedAt: new Date().toISOString(),
          assistantText: 'Implemented RFC 4180 escaping in csv.ts; still need to wire routes.ts.',
          error: 'SkimpCode Cloud paused. Check the remaining allowance or try a smaller request. No overages.',
          toolCalls: [
            {
              name: 'Plan',
              target: '',
              ok: true,
              source: 'provider',
              todos: [
                { text: 'Write CSV serializer', status: 'completed' },
                { text: 'Wire /export route', status: 'in_progress' },
                { text: 'Add unit tests', status: 'pending' },
              ],
            } as any,
            { name: 'edit_file', target: 'src/csv.ts', ok: true, source: 'provider' },
          ],
        } as any,
      ],
      [], // even outside a git repo where changedFiles() is empty!
    );

    expect(note).toContain('Agent SKIM1.0 ran out of usage');
    expect(note).toContain('src/csv.ts');
    expect(note).toContain('[completed] Write CSV serializer');
    expect(note).toContain('[in_progress] Wire /export route');
    expect(note).toContain('Implemented RFC 4180 escaping in csv.ts');

    // Verify manual cross-provider `retryOf` in IslxWorkspaceController also injects the handoff note!
    const { IslxWorkspaceController } = await import('../packages/workspace-host/src/controller.mjs' as string);
    const dir = mkdtempSync(join(tmpdir(), 'handoff-manual-retry-'));
    dirs.push(dir);
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    writeFileSync(join(repo, 'a.txt'), 'v1\n');
    for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']]) {
      execFileSync('git', args, { cwd: repo });
    }

    const promptsSeen: { provider: string; prompt: string; resumeId: string | null }[] = [];
    const host = new IslxWorkspaceController({
      workspaceRoot: repo,
      stateDir: join(dir, 'state'),
      providerExecutor: async (input: any) => {
        const provider = input.session.providerId;
        promptsSeen.push({ provider, prompt: input.prompt, resumeId: input.session.providerSessionId ?? null });
        if (provider === 'claude-code') {
          input.onDelta?.('Updated b.txt with initial scaffold before hitting cap.');
          input.onTool?.({ id: 'step_1', name: 'Write', target: 'b.txt', done: true, ok: true });
          writeFileSync(join(repo, 'b.txt'), 'partial scaffold\n');
          throw new Error("claude-code: You've hit your 5-hour limit · resets 11:59pm");
        }
        return { text: 'Completed seamlessly on backup agent.', modelInvoked: true, tokensUsed: 42 };
      },
    });

    try {
      await host.init();
      const { conversation } = await host.handleBridgeCommand({
        type: 'workspace.createConversation',
        payload: { title: 'Manual Handoff', providerId: 'claude-code', modelId: 'auto' },
      });
      const convId = conversation.conversationId;
      await host.submitConversationTurn({ conversationId: convId, prompt: 'Create b.txt and c.txt for the feature' });

      const failed = host.conversations.get(convId).turns[0];
      expect(failed.lifecycleState).toBe('FAILED');

      // User switches provider to `codex` and clicks manual Retry (`retryOf`, WITHOUT `takeover`)
      await host.configureModel({ conversationId: convId, providerId: 'codex', modelId: 'auto' });
      const retried = await host.handleBridgeCommand({
        type: 'workspace.sendMessage',
        payload: {
          conversationId: convId,
          prompt: failed.prompt,
          retryOf: {
            turnId: failed.turnId,
            requestId: failed.requestId,
            sessionId: host.sessionManager.sessions.get(convId).sessionId,
            providerId: 'codex',
            modelId: 'auto',
          },
        },
      });

      expect(retried.ok).toBe(true);
      expect(promptsSeen).toHaveLength(2);
      expect(promptsSeen[1]!.provider).toBe('codex');
      expect(promptsSeen[1]!.resumeId).toBeNull();
      expect(promptsSeen[1]!.prompt).toContain('Do not start over');
      expect(promptsSeen[1]!.prompt).toContain('Write b.txt');
      expect(promptsSeen[1]!.prompt).toContain('b.txt');
      expect(promptsSeen[1]!.prompt).toContain('Updated b.txt with initial scaffold');
    } finally {
      await host.close();
    }
  }, 60_000);

  it('writes .night/HANDOFF.md and briefs the next provider when a Night Shift agent hits a usage limit mid-task', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'handoff-night-'));
    dirs.push(dir);
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'app.ts'), 'export const v = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: repo });
    execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: repo });

    const seenByCodex: string[] = [];
    let handoffSnapshot = '';
    const night = new NightShift({
      stateDir: join(dir, 'state'),
      outDir: join(dir, 'nights'),
      projects: () => [repo],
      plan: async () => null,
      keepAwake: () => () => undefined,
      notify: () => undefined,
      onChange: () => undefined,
      providers: () => ['claude', 'codex'],
      pollMs: 5,
      runAgent: async (r: NightAgentRequest) => {
        if (r.provider === 'claude') {
          writeFileSync(join(r.dir, '.night', 'SPEC.md'), '# Spec\nUpdate app.ts to v = 2.\n');
          writeFileSync(join(r.dir, 'app.ts'), 'export const v = 2; // partial\n');
          return {
            ok: false,
            limited: true,
            resetsAt: Date.now() + 3_600_000,
            summary: 'Wrote SPEC.md and started editing app.ts before hitting limit.',
            error: "You've hit your 5-hour limit",
          };
        }
        seenByCodex.push(r.prompt);
        const handoffPath = join(r.dir, '.night', 'HANDOFF.md');
        if (existsSync(handoffPath)) handoffSnapshot = readFileSync(handoffPath, 'utf8');
        writeFileSync(join(r.dir, '.night', 'DONE.md'), '# Done\nCompleted app.ts and verified.\n');
        return { ok: true, summary: 'Finished app.ts cleanly after handoff.' };
      },
    });

    try {
      night.update({ findIdeas: false });
      night.pin({ text: 'Update app.ts to export v = 2', kind: 'fix', repo });
      night.start(new Date());
      await night.ended();
      expect(seenByCodex.length).toBeGreaterThanOrEqual(1);
      expect(seenByCodex[0]).toContain('HANDOFF.md');
      expect(handoffSnapshot).toContain('Claude Code');
      expect(handoffSnapshot).toContain('app.ts');
      expect(handoffSnapshot).toContain('Wrote SPEC.md and started editing app.ts');
    } finally {
      night.dispose();
    }
  });

  it('exports DEFAULT_TAKEOVER_ORDER chaining subscriptions, Token Pass, fast and free APIs, metered APIs, and local Ollama reserve', () => {
    expect(DEFAULT_TAKEOVER_ORDER).toEqual([
      'skimmer',
      'claude-code',
      'codex',
      'gemini-cli',
      'tokenpass',
      'openrouter',
      'groq',
      'fireworks',
      'cerebras',
      'together',
      'deepseek',
      'google',
      'openai',
      'anthropic',
      'grok',
      'ollama',
    ]);
  });

});
