/**
 * The user's own MCP servers (Settings → MCP servers), kept in the app's state dir as mcp-servers.json, encrypted
 * with the Keychain where there is one, in the same `mcpServers` shape Claude Code, Cursor and Codex use. Enabled servers are handed to
 * every agent lane; their tools run without a per-call prompt, which the settings page says.
 */
import { join } from 'node:path';
import { readSaved, writeSaved } from '../shared/saved-data.mjs';
import type { KeyProtector } from './smart-router-store.js';

export interface McpServer {
  readonly name: string;
  readonly enabled: boolean;
  /** stdio servers */
  readonly command?: string;
  readonly args?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  /** streamable-HTTP servers */
  readonly url?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** Names our own lanes already use. */
const RESERVED = new Set(['islx', 'skimpcode']);
const file = (stateDir: string) => join(stateDir, 'mcp-servers.json');

const strMap = (v: unknown, what: string): Record<string, string> => {
  if (v === undefined) return {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${what} must be an object of strings.`);
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== 'string' || !/^[A-Za-z_][\w-]*$/.test(k)) throw new Error(`${what}: ${k} must be a string.`);
    out[k] = val;
  }
  return out;
};

export function validateServer(raw: unknown): McpServer {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const name = typeof r.name === 'string' ? r.name.trim().toLowerCase() : '';
  if (!NAME.test(name)) throw new Error('Name: lowercase letters, digits, - or _, up to 40 characters.');
  if (RESERVED.has(name)) throw new Error(`"${name}" is reserved.`);
  const enabled = r.enabled !== false;
  if (typeof r.url === 'string' && r.url.trim()) {
    const url = r.url.trim();
    if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error('URL must start with http:// or https://.');
    return { name, enabled, url, headers: strMap(r.headers, 'Headers') };
  }
  const command = typeof r.command === 'string' ? r.command.trim() : '';
  if (!command || /[\u0000-\u001f]/.test(command)) throw new Error('Give a command (e.g. npx) or a URL.');
  if (r.args !== undefined && (!Array.isArray(r.args) || r.args.some((a) => typeof a !== 'string'))) throw new Error('Args must be a list of strings.');
  return { name, enabled, command, args: (r.args as string[] | undefined) ?? [], env: strMap(r.env, 'Env') };
}

type Entries = Record<string, Record<string, unknown>>;
let keychain: KeyProtector | null = null;
const write = (stateDir: string, mcpServers: Entries) =>
  writeSaved(file(stateDir), keychain ? { sealed: keychain.wrap(JSON.stringify(mcpServers)) } : { mcpServers });

/** What is saved, or null when it is sealed and there is no Keychain to open it. */
function read(stateDir: string): { entries: Entries; plain: boolean } | null {
  let entries: Entries = {};
  // Opened while it is checked: a file this Keychain cannot open is moved aside and reported, like a damaged one.
  const raw = readSaved<{ mcpServers?: Entries; sealed?: string }>(file(stateDir), 'tool servers', (v) => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const { sealed, mcpServers } = v as { sealed?: string; mcpServers?: Entries };
    if (sealed === undefined) entries = mcpServers ?? {};
    else if (keychain) entries = JSON.parse(keychain.unwrap(sealed)) as Entries;
    return true;
  });
  return raw?.sealed !== undefined && !keychain ? null : { entries, plain: !!raw?.mcpServers };
}

/** Keeps the servers encrypted from here on, because their settings hold tokens. Seals what an older version left as plain text. */
export function sealServers(stateDir: string, protector: KeyProtector | null): void {
  keychain = protector;
  const saved = protector && read(stateDir);
  if (saved && saved.plain) write(stateDir, saved.entries);
}

export function loadServers(stateDir: string): McpServer[] {
  return Object.entries(read(stateDir)?.entries ?? {}).flatMap(([name, s]) => {
    try { return [validateServer({ ...s, name })]; } catch { return []; }
  });
}

export function saveServers(stateDir: string, servers: unknown): McpServer[] {
  if (!Array.isArray(servers)) throw new Error('Expected a list of servers.');
  const list = servers.map(validateServer);
  const names = new Set<string>();
  for (const s of list) { if (names.has(s.name)) throw new Error(`Two servers are named ${s.name}.`); names.add(s.name); }
  if (!read(stateDir)) throw new Error('Your Keychain is not available, so nothing was saved over your tool servers.');
  write(stateDir, Object.fromEntries(list.map(({ name, ...rest }) => [name, rest])));
  return list;
}

/** Parses a pasted `{"mcpServers": {...}}` block (Claude Desktop / Cursor format) into servers. */
export function parseImport(text: unknown): McpServer[] {
  if (typeof text !== 'string') throw new Error('Paste a JSON block.');
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('That is not valid JSON.'); }
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const map = (obj.mcpServers ?? obj.servers ?? obj) as Record<string, unknown>;
  return Object.entries(map).map(([name, s]) => validateServer({ ...(s as object), name }));
}

const enabledOf = (servers: readonly McpServer[]) => servers.filter((s) => s.enabled);

/** Claude Code `--mcp-config` entries (merged with SkimpCode's own) and the matching `--allowedTools` names. */
export function claudeServers(servers: readonly McpServer[]): { config: Record<string, unknown>; allowed: string[] } {
  const on = enabledOf(servers);
  return {
    config: Object.fromEntries(on.map((s) => [s.name, s.url
      ? { type: 'http', url: s.url, ...(s.headers && Object.keys(s.headers).length ? { headers: s.headers } : {}) }
      : { command: s.command, args: s.args ?? [], env: s.env ?? {} }])),
    allowed: on.map((s) => `mcp__${s.name}`),
  };
}

/** Codex `-c` overrides (TOML strings and arrays read like JSON). */
export function codexServerArgs(servers: readonly McpServer[]): string[] {
  return enabledOf(servers).flatMap((s) => {
    const key = `mcp_servers.${s.name}`;
    const base = s.url
      ? ['-c', `${key}.url=${JSON.stringify(s.url)}`, ...(s.headers && Object.keys(s.headers).length
        ? ['-c', `${key}.http_headers={${Object.entries(s.headers).map(([k, v]) => `${JSON.stringify(k)}=${JSON.stringify(v)}`).join(', ')}}`] : [])]
      : ['-c', `${key}.command=${JSON.stringify(s.command)}`, '-c', `${key}.args=${JSON.stringify(s.args ?? [])}`,
        ...(s.env && Object.keys(s.env).length ? ['-c', `${key}.env={${Object.entries(s.env).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ')}}`] : [])];
    return [...base, '-c', `${key}.default_tools_approval_mode="approve"`];
  });
}

/** Stdio servers only: the HTTP APIs' tool loop speaks MCP over stdio. */
export const stdioServers = (servers: readonly McpServer[]) =>
  enabledOf(servers).filter((s): s is McpServer & { command: string } => Boolean(s.command));
