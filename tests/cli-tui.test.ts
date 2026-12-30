import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import {
  AGENT_MODES,
  getTheme,
  stripAnsi,
  THEME_LIST,
  visibleWidth,
} from '../bin/tui/themes.mjs';
import { renderMarkdownLines } from '../bin/tui/markdown.mjs';
import {
  extractLastCodeBlock,
  fuzzyFilter,
  indexWorkspaceFilesAsync,
  pickSmartRoute,
  resolveProviderChoice,
  runLocalGitDiff,
} from '../bin/tui/engine.mjs';
import {
  getRenderCacheStats,
  renderScreen,
  resetRenderCacheStats,
  SLASH_COMMANDS,
} from '../bin/tui/render.mjs';
import {
  createFastInitialState,
  createInitialTuiState,
  parseInputChunk,
} from '../bin/tui/app.mjs';
import { agentReader } from '../shared/agent-runtime/turn.mjs';

// The TUI saves its mode and theme in the home folder. Never read or change this Mac's own settings.
vi.hoisted(() => {
  const { mkdtempSync } = process.getBuiltinModule('node:fs');
  process.env.HOME = mkdtempSync(`${process.getBuiltinModule('node:os').tmpdir()}/skimpcode-tui-`);
});

const REPO_ROOT = join(import.meta.dirname, '..');

describe('SkimpCode OpenCode-grade CLI & TUI', () => {
  it('provides 10 complete 24-bit themes and 4 agent modes', () => {
    expect(THEME_LIST.length).toBeGreaterThanOrEqual(10);
    for (const t of THEME_LIST) {
      expect(t.bg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(t.primary).toMatch(/^#[0-9a-f]{6}$/i);
      expect(t.accent).toMatch(/^#[0-9a-f]{6}$/i);
      expect(t.diffAddBg).toMatch(/^#[0-9a-f]{6}$/i);
      expect(t.diffDelBg).toMatch(/^#[0-9a-f]{6}$/i);
    }
    expect(AGENT_MODES.map((m) => m.id)).toEqual(['build', 'plan', 'review', 'fast']);
  });

  it('boots fast synchronous initial state in milliseconds and paints Frame 1 before hydration', () => {
    const t0 = performance.now();
    const fast = createFastInitialState({ cwd: REPO_ROOT, theme: 'skimp-obsidian', agent: 'build' });
    const frame = renderScreen(fast, 120, 34);
    const elapsed = performance.now() - t0;

    expect(fast.hydrated).toBe(false);
    expect(frame.lines).toHaveLength(34);
    expect(elapsed).toBeLessThan(100);
    for (const line of frame.lines) expect(visibleWidth(line)).toBe(120);
  });

  it('renders Markdown headings, inline code, syntax-highlighted code blocks, and unified diffs cleanly', () => {
    const theme = getTheme('skimp-obsidian');
    const md = [
      '# Summary',
      '',
      'Updated `shared/command-sandbox.mjs` with **Seatbelt** deny rules.',
      '',
      '```ts',
      'export const safe = (x: number) => x + 1; // comment',
      '```',
      '',
      '```diff',
      '@@ -1,2 +1,2 @@',
      '-const oldVal = 1;',
      '+const newVal = 2;',
      '```',
    ].join('\n');

    const lines = renderMarkdownLines(md, 70, theme, theme.bg);
    const plain = lines.map(stripAnsi).join('\n');
    expect(plain).toContain('Summary');
    expect(plain).toContain('shared/command-sandbox.mjs');
    expect(plain).toContain('export const safe');
    expect(plain).toContain('-const oldVal = 1;');
    expect(plain).toContain('+const newVal = 2;');
    expect(lines.join('\n')).toContain('\x1b[38;2;');
    expect(lines.join('\n')).toContain('\x1b[48;2;');
    expect(extractLastCodeBlock(md)).toContain('+const newVal = 2;');
  });

  it('renders exact-geometry Home, Active Session + Tool Timeline + Thinking + Cache + Modals, with O(1) cache hits', async () => {
    const state = await createInitialTuiState({ cwd: REPO_ROOT, theme: 'skimp-obsidian', agent: 'build' });
    const cols = 128;
    const rows = 36;

    const home = renderScreen(state, cols, rows);
    expect(home.lines).toHaveLength(rows);
    expect(home.cursor).not.toBeNull();
    for (const line of home.lines) expect(visibleWidth(line)).toBe(cols);
    const homePlain = home.lines.map(stripAnsi).join('\n');
    expect(homePlain).toContain('▄████');
    expect(homePlain).toContain('Build');

    state.showDetails = true;
    state.showThinking = false;
    state.session.title = 'Fix sandbox isolation';
    state.session.tokensUsed = 4200;
    state.session.cachedTokens = 2800;
    state.session.zeroTokenChecks = 3;
    state.session.messages = [
      { role: 'user', content: 'Review @shared/command-sandbox.mjs', agentMode: 'review', files: ['shared/command-sandbox.mjs'], time: '18:50' },
      {
        role: 'assistant',
        provider: 'codex',
        model: 'gpt-5.4',
        thinking: 'Checked Seatbelt write roots for /tmp workspaces. Verified read-only deny rule.',
        tools: [
          { id: 't1', name: 'Read', target: 'shared/command-sandbox.mjs', done: true, ok: true },
          { id: 't2', name: 'Bash', target: 'pnpm exec vitest run', done: true, ok: true },
        ],
        content: '## Audit Result\n\nAll Seatbelt rules verified:\n\n```diff\n-write allowed\n+write denied\n```',
        elapsedMs: 1400,
        inputTokens: 3000,
        cachedTokens: 2100,
        tokensOut: 120,
        tokPerSec: 86,
        routeReason: 'deep-sub',
        resumedNative: true,
        sandboxBackend: 'seatbelt',
        matchedRules: ['.skimpcode/rules/security.md'],
      },
      { role: 'shell', command: 'echo ok', content: 'ok', ok: true, code: 0, backend: 'seatbelt', sandboxMode: 'workspace-write' },
    ];

    resetRenderCacheStats();
    const active1 = renderScreen(state, cols, rows);
    const active2 = renderScreen(state, cols, rows);
    const cacheStats = getRenderCacheStats();
    expect(cacheStats.misses).toBe(3);
    expect(cacheStats.hits).toBe(3);

    expect(active1.lines).toHaveLength(rows);
    expect(active2.lines).toEqual(active1.lines);
    for (const line of active1.lines) expect(visibleWidth(line)).toBe(cols);
    const activePlain = active1.lines.map(stripAnsi).join('\n');
    expect(activePlain).toContain('CHANGED FILES');
    expect(activePlain).toContain('RECENT CHATS');
    expect(activePlain).toContain('Read');
    expect(activePlain).toContain('86 tok/s');
    expect(activePlain).toContain('70% cached');
    expect(activePlain).toContain('continued the same conversation');
    expect(activePlain).toContain('sandbox: seatbelt');
    expect(activePlain).toContain('▸ Thinking:');

    // Expanded thinking mode
    state.showThinking = true;
    const expanded = renderScreen(state, cols, rows);
    expect(expanded.lines.map(stripAnsi).join('\n')).toContain('▾ Thinking');

    // Theme Picker Modal with Live Preview
    state.modal = { kind: 'themes', index: 1 };
    state.previewThemeId = 'opencode';
    const modalFrame = renderScreen(state, cols, rows);
    expect(modalFrame.cursor).toBeNull();
    expect(modalFrame.lines.map(stripAnsi).join('\n')).toContain('Colors');

    // Leader Key Bar & Reverse History Search
    state.modal = null;
    state.leaderActive = true;
    const leaderFrame = renderScreen(state, cols, rows);
    expect(stripAnsi(leaderFrame.lines[rows - 1])).toContain('Now press');
    expect(stripAnsi(leaderFrame.lines[rows - 1])).toContain('y copy');

    state.leaderActive = false;
    state.historySearch = { query: 'vitest', match: '!pnpm exec vitest run' };
    const searchFrame = renderScreen(state, cols, rows);
    expect(searchFrame.lines.map(stripAnsi).join('\n')).toContain('Find an earlier message');

    // Narrow terminal gracefully hides sidebar
    state.historySearch = null;
    const narrow = renderScreen(state, 72, 22);
    expect(narrow.lines).toHaveLength(22);
    for (const line of narrow.lines) expect(visibleWidth(line)).toBe(72);
  });

  it('parses structured Codex and Claude Code JSONL streams for deltas, tool calls, thinking, resume IDs, and usage', () => {
    const codex = agentReader('codex');
    const claude = agentReader('claude', '/repo');
    expect(codex(JSON.stringify({ type: 'thread.started', thread_id: 'thr_123' }))?.sessionId).toBe('thr_123');
    for (const quote of ["'", '"']) {
      const item = { id: 'cmd_1', type: 'command_execution', command: `/bin/zsh -lc ${quote}pnpm test${quote}` };
      expect(codex(JSON.stringify({ type: 'item.started', item }))?.tools).toEqual([{ id: 'cmd_1', name: 'Bash', target: 'pnpm test', done: false, ok: true }]);
    }
    const codexNote = { type: 'agent_message', text: 'Checking the tests.', phase: 'commentary' };
    expect(codex(JSON.stringify({ type: 'item.completed', item: codexNote }))).toEqual({ note: 'Checking the tests.' });
    expect(codex(JSON.stringify({ type: 'item.started', item: { id: 'i', type: 'tool_call', tool: 'exec' } }))).toBeNull();
    const patch = { id: 'p', type: 'file_change', changes: [{ path: 'a.ts' }, { path: 'b.ts', kind: 'add' }] };
    expect(codex(JSON.stringify({ type: 'item.completed', item: patch }))).toMatchObject({
      edits: ['a.ts', 'b.ts'],
      tools: [{ id: 'p:0', target: 'a.ts', output: 'update a.ts' }, { id: 'p:1', target: 'b.ts', output: 'add b.ts' }],
    });
    // Cached input counts apart from new input, whichever way the agent reports it.
    expect(codex(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 4000, cached_input_tokens: 3000, output_tokens: 250 } })))
      .toMatchObject({ done: true, usage: { input: 1000, cacheRead: 3000, output: 250 } });

    expect(claude(JSON.stringify({ type: 'stream_event', session_id: 'ses_abc', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } })))
      .toEqual({ sessionId: 'ses_abc', delta: 'Hello' });
    const read = claude(JSON.stringify({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/repo/a.ts' } }], usage: { input_tokens: 1000, cache_read_input_tokens: 800, output_tokens: 60 } },
    }));
    expect(read?.tools?.[0]).toMatchObject({ id: 'tu_1', name: 'Read', target: 'a.ts', done: false });
    expect(read?.usage).toMatchObject({ input: 1000, cacheRead: 800, output: 60 });
    expect(claude(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: false }] } }))?.tools)
      .toEqual([{ id: 'tu_1', done: true, ok: true, summary: 'Done' }]);
  });

  it('routes simple queries to fast models and complex edits to deep models via Smart Auto-Route', () => {
    const avail = { codex: true, claude: true, cerebras: true, agy: true, openrouter: false, openai: false, anthropic: false, ollama: true };
    const quick = pickSmartRoute({ prompt: 'what does git rebase do?', agentModeId: 'fast', availability: avail });
    expect(quick.provider).toBe('cerebras');

    const deep = pickSmartRoute({ prompt: 'refactor auth and fix security bugs across the middleware', agentModeId: 'build', availability: avail });
    expect(deep.provider).toBe('codex');
    expect(deep.model).toBe(''); // Codex picks its own default, which depends on the account
    expect(resolveProviderChoice('codex', 'smart').model).toBe('');
  });

  it('parses raw terminal keys, arrows, Ctrl combos, SGR mouse wheel, and bracketed paste', () => {
    expect(parseInputChunk(Buffer.from('\x1b[A\x1b[B\x1b[Z'))).toEqual([
      { type: 'key', name: 'up' },
      { type: 'key', name: 'down' },
      { type: 'key', name: 'shift+tab' },
    ]);
    expect(parseInputChunk(Buffer.from('\x18\x10\x14\x0f\x12\r'))).toEqual([
      { type: 'key', name: 'ctrl+x' },
      { type: 'key', name: 'ctrl+p' },
      { type: 'key', name: 'ctrl+t' },
      { type: 'key', name: 'ctrl+o' },
      { type: 'key', name: 'ctrl+r' },
      { type: 'key', name: 'enter' },
    ]);
    expect(parseInputChunk(Buffer.from('\x1b[<64;20;10M\x1b[<65;20;10M'))).toEqual([
      { type: 'wheel', delta: 3 },
      { type: 'wheel', delta: -3 },
    ]);
    expect(parseInputChunk(Buffer.from('\x1b[200~hello\nworld\x1b[201~'))).toEqual([
      { type: 'paste', text: 'hello\nworld' },
    ]);
  });

  it('indexes workspace files asynchronously via git ls-files and supports /diff and themes --json', async () => {
    const files = await indexWorkspaceFilesAsync(REPO_ROOT, 4000);
    expect(files.length).toBeGreaterThan(20);
    const hits = fuzzyFilter(files, 'skimpcode.mjs');
    expect(hits[0]).toContain('skimpcode.mjs');

    const cmdHits = fuzzyFilter(SLASH_COMMANDS, 'diff', (c) => `${c.cmd} ${c.desc}`);
    expect(cmdHits.some((c) => c.cmd === '/diff')).toBe(true);

    const diffRes = await runLocalGitDiff(REPO_ROOT, 'package.json');
    expect(diffRes.ok).toBe(true);

    const out = execFileSync(process.execPath, [join(REPO_ROOT, 'bin/skimpcode.mjs'), 'themes', '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out);
    expect(parsed.themes.length).toBeGreaterThanOrEqual(10);
    expect(parsed.themes.some((t: { id: string }) => t.id === 'opencode')).toBe(true);
  });
});
