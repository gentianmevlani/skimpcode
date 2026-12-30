import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeServers, codexServerArgs, loadServers, parseImport, saveServers, sealServers, stdioServers } from '../electron/mcp-servers';
import { claudeMcpArgs, openTurnTools } from '../electron/workspace-host-ipc';

let dir = '';
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'mcp-')); });
afterEach(() => { sealServers(dir, null); rmSync(dir, { recursive: true, force: true }); });

it('says which tool servers did not start, and goes on with the others', async () => {
  const good = join(dir, 'good.mjs');
  writeFileSync(good, `import { createInterface } from 'node:readline';
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method } = JSON.parse(line);
  console.log(JSON.stringify({ id, result: method === 'tools/list' ? { tools: [{ name: 'hello' }] } : {} }));
});`);
  const steps: unknown[] = [];
  const tools = await openTurnTools(null, [
    { name: 'gone', command: join(dir, 'no-such-program') },
    { name: 'good', command: process.execPath, args: [good] },
  ], dir, (step) => steps.push(step));
  expect(tools?.tools.map((t) => t.function.name)).toEqual(['good__hello']);
  tools?.close();
  expect(steps).toEqual([expect.objectContaining({ name: 'Tool server', target: expect.stringContaining('gone did not start'), done: true, ok: false })]);
});

describe('user MCP servers', () => {
  const pasted = JSON.stringify({ mcpServers: {
    gh: { command: 'npx', args: ['-y', 'server-github'], env: { GITHUB_TOKEN: 't' } },
    docs: { url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } },
  } });

  it('imports the common mcpServers block and round-trips through the store', () => {
    const list = parseImport(pasted).map((s) => ({ ...s, enabled: true }));
    saveServers(dir, [...list, { name: 'off', command: 'x', enabled: false }]);
    expect(loadServers(dir).map((s) => s.name)).toEqual(['gh', 'docs', 'off']);
    expect(JSON.parse(readFileSync(join(dir, 'mcp-servers.json'), 'utf8')).mcpServers.gh.command).toBe('npx');
  });

  it('rejects bad names, reserved names, duplicates and missing commands', () => {
    expect(() => parseImport('{"mcpServers":{"Bad Name":{"command":"x"}}}')).toThrow(/Name/);
    expect(() => parseImport('{"mcpServers":{"islx":{"command":"x"}}}')).toThrow(/reserved/);
    expect(() => parseImport('{"mcpServers":{"a":{}}}')).toThrow(/command/);
    expect(() => saveServers(dir, [{ name: 'a', command: 'x' }, { name: 'a', command: 'y' }])).toThrow(/Two servers/);
  });

  it('builds per-lane config for enabled servers only', () => {
    const list = [...parseImport(pasted), { name: 'off', command: 'x', enabled: false, args: [], env: {} }];
    const claude = claudeServers(list);
    expect(Object.keys(claude.config)).toEqual(['gh', 'docs']);
    expect(claude.config.docs).toEqual({ type: 'http', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer x' } });
    const args = claudeMcpArgs({ command: 'node', args: ['islx.mjs'], env: {} }, claude);
    expect(JSON.parse(args[1]!).mcpServers).toHaveProperty('islx');
    expect(args[3]).toBe('mcp__islx,mcp__gh,mcp__docs');
    const codex = codexServerArgs(list).join(' ');
    expect(codex).toContain('mcp_servers.gh.command="npx"');
    expect(codex).toContain('mcp_servers.docs.url="https://mcp.example.com/mcp"');
    expect(codex).not.toContain('mcp_servers.off');
    expect(stdioServers(list).map((s) => s.name)).toEqual(['gh']);
  });
});

describe('keys of tool servers', () => {
  const keychain = { wrap: (s: string) => Buffer.from(s).reverse().toString('base64'), unwrap: (s: string) => Buffer.from(s, 'base64').reverse().toString() };
  const stored = () => readFileSync(join(dir, 'mcp-servers.json'), 'utf8');
  const server = { name: 'stripe', command: 'npx', args: ['--key', 'arg-secret'], env: { API_KEY: 'env-secret' } };

  it('are never in the file as plain text, also not those saved before', () => {
    saveServers(dir, [server]);
    expect(stored()).toContain('env-secret'); // an older version, or a Mac without a Keychain
    sealServers(dir, keychain);
    expect(stored()).not.toMatch(/secret|stripe/);
    expect(loadServers(dir)).toEqual([{ ...server, enabled: true }]);
    saveServers(dir, [...loadServers(dir), { name: 'docs', url: 'https://mcp.example.com/mcp', headers: { Authorization: 'Bearer head-secret' } }]);
    expect(stored()).not.toContain('secret');
    expect(loadServers(dir).map(s => s.headers?.Authorization)).toEqual([undefined, 'Bearer head-secret']);
  });

  it('are not lost when the Keychain cannot open them', () => {
    sealServers(dir, keychain);
    saveServers(dir, [server]);
    const before = stored();
    sealServers(dir, null);
    expect(loadServers(dir)).toEqual([]);
    expect(() => saveServers(dir, [])).toThrow(/Keychain/);
    expect(stored()).toBe(before);
    sealServers(dir, { ...keychain, unwrap: () => { throw new Error('another Keychain'); } });
    expect(loadServers(dir)).toEqual([]);
    const kept = readdirSync(dir).find(name => name.includes('.damaged-'))!;
    expect(readFileSync(join(dir, kept), 'utf8')).toBe(before);
  });
});
