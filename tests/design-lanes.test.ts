/** The design rules and check on the real lanes, with stand-in agent CLIs that write a bad page and then a clean one. */
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopProviderTurnInput } from '../electron/workspace-host-ipc';

vi.mock('electron', () => ({ ipcMain: { handle: () => undefined }, safeStorage: {} }));

const PAGE = (body: string) => `export default function Page() {\n  return (\n    <main>\n      ${body}\n    </main>\n  );\n}\n`;
const BAD = PAGE('<h1>Unleash your invoices</h1>');
const GOOD = PAGE('<h1>Invoices due this week</h1>');

let tmp: string, root: string, stateDir: string, log: string;
beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'design-lanes-')));
  root = join(tmp, 'project'); stateDir = join(tmp, 'state'); log = join(tmp, 'prompts.json');
  mkdirSync(join(root, 'app'), { recursive: true }); mkdirSync(stateDir);
  writeFileSync(join(root, 'package.json'), '{"name":"p","dependencies":{"react":"19.0.0","next":"16.0.0","tailwindcss":"4.0.0"}}');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd: root });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'start');
  vi.stubEnv('CODEX_HOME', join(tmp, 'no-codex-home'));
  vi.stubEnv('ISLX_ACCOUNTS_FILE', join(tmp, 'accounts.json'));
  vi.stubEnv('ISLX_ENABLE_LIVE_PROVIDER_EXEC', '1');
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(tmp, { recursive: true, force: true }); });

const prompts = () => existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as string) : [];
/** Runs once per prompt: a bad page first, then the clean one. */
const TURN = `const fs = require('node:fs');
function turn(text, dir) {
  fs.appendFileSync(${'LOG'}, JSON.stringify(text) + '\\n');
  const n = fs.readFileSync(${'LOG'}, 'utf8').trim().split('\\n').length;
  fs.mkdirSync(dir + '/app', { recursive: true });
  fs.writeFileSync(dir + '/app/page.tsx', n === 1 ? ${JSON.stringify(BAD)} : ${JSON.stringify(GOOD)});
}
`;
function cli(name: string, body: string): string {
  const bin = join(tmp, name);
  writeFileSync(bin, `#!/usr/bin/env node\n${TURN.replaceAll('LOG', JSON.stringify(log))}${body}`);
  chmodSync(bin, 0o755);
  return bin;
}
const lanes = {
  'claude-code': () => vi.stubEnv('ISLX_CLAUDE_BIN', cli('claude', `
const idle = setTimeout(() => process.exit(0), 5000);
const say = (o) => console.log(JSON.stringify(o));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  idle.refresh();
  const message = JSON.parse(line).message;
  if (!message) return;
  turn(typeof message.content === 'string' ? message.content : message.content.map((c) => c.text || '').join(''), process.cwd());
  say({ type: 'assistant', session_id: 's-1', message: { content: [{ type: 'tool_use', id: 'w' + Date.now(), name: 'Write', input: { file_path: process.cwd() + '/app/page.tsx' } }] } });
  say({ type: 'result', subtype: 'success', result: 'done', session_id: 's-1', usage: { input_tokens: 10, output_tokens: 5 } });
});`)),
  codex: () => vi.stubEnv('ISLX_CODEX_BIN', cli('codex', `
if (process.argv[2] !== 'exec') process.exit(0);
turn(process.argv.join(' '), process.cwd());
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'thread.started', thread_id: 't-1' });
say({ type: 'item.completed', item: { id: 'f1', type: 'file_change', status: 'completed', changes: [{ path: process.cwd() + '/app/page.tsx', kind: 'update' }] } });
say({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'done' } });
say({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } });`)),
};

it.each(['claude-code', 'codex'] as const)('%s gets the rules once, and only what fails goes back', async (lane) => {
  lanes[lane]();
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const steps: { name?: string; summary?: string; done?: boolean }[] = [];
  const session = { checkoutPath: root, providerId: lane, modelId: lane === 'codex' ? 'gpt-6.2-sol' : 'claude-opus-5-5', conversationId: `c-${lane}` };
  const out = await createDesktopProviderRouter({ getActiveRepoRoot: () => root, stateDir })[lane]({
    prompt: 'design a landing page for the invoices app', session, onTool: (s: object) => steps.push(s),
  } as unknown as DesktopProviderTurnInput);
  const sent = prompts();
  expect(sent).toHaveLength(2);
  expect(sent[0]).toContain('## Design rules');
  expect(sent[1]).toContain('app/page.tsx:4');
  expect(sent[1]).toContain('Unleash');
  expect(steps.filter((s) => s.name === 'Design check' && s.done).map((s) => s.summary)).toEqual([expect.stringMatching(/sent back$/), 'All fixed, page not fully measured']);
  expect(readFileSync(join(root, 'app/page.tsx'), 'utf8')).toBe(GOOD);
  expect(out.text).not.toContain('Design check:');
});

it('checks a background agent the same way, before its work is committed', async () => {
  const { startAgent } = await import('../electron/background-agents');
  const bin = cli('bg-claude', `turn(process.argv[3], process.cwd());
console.log(JSON.stringify({ type: 'result', result: process.argv[3].includes('SkimpCode checked') ? 'Fixed the heading.' : 'Built the page.' }));`);
  const ended = await new Promise<import('../electron/background-agents').BackgroundAgent>((done, fail) => {
    startAgent(stateDir, root, 'design a landing page for the invoices app', 'claude', (a) => { if (a.endedAt) done(a); }, bin, undefined, { sandboxMode: 'off' }).catch(fail);
  });
  expect(ended).toMatchObject({ status: 'done', summary: 'Built the page.' });
  expect(prompts()).toHaveLength(2);
  expect(prompts()[0]).toContain('## Design rules');
  expect(execFileSync('git', ['show', `${ended.branch}:app/page.tsx`], { cwd: root, encoding: 'utf8' })).toBe(GOOD);
  expect(ended.activity.join('\n')).toMatch(/Design check: .*sent back\nDesign check: All fixed/);
});

it('puts the rules into the request for the cloud lane, which sends nothing else', async () => {
  const seen: string[] = [];
  vi.doMock('../electron/picker-models', async (real) => ({ ...(await real<object>()), runPickerModel: async (_p: string, _m: string, input: { request?: string }) => { seen.push(input.request ?? ''); return { text: 'ok', tokensUsed: 1, cachedTokens: 0, modelInvoked: true }; } }));
  vi.resetModules();
  const { createDesktopProviderRouter } = await import('../electron/workspace-host-ipc');
  const router = createDesktopProviderRouter({ getActiveRepoRoot: () => root, stateDir }) as unknown as Record<string, (i: DesktopProviderTurnInput) => Promise<unknown>>;
  await router['skimpcode-cloud']!({ prompt: 'Earlier: private\n\ndesign a landing page', request: 'design a landing page', session: { checkoutPath: root, providerId: 'skimpcode-cloud', modelId: 'glm-5.3', conversationId: 'c-cloud' } } as unknown as DesktopProviderTurnInput);
  expect(seen).toHaveLength(1);
  expect(seen[0]).toMatch(/^design a landing page\n\n## Design rules/);
  expect(seen[0]).not.toContain('private');
  vi.doUnmock('../electron/picker-models');
});
