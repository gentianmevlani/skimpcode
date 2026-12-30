#!/usr/bin/env node

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { HARNESS_TOOL_NAMES, SERVER_INFO, startStdioMcpServer } from '../src/server.mjs';
import { MCP_TOOLSETS, parseMcpToolsets } from '../src/tools.mjs';

const args = process.argv.slice(2);

if (args.includes('--version') || args.includes('-V')) {
  process.stdout.write(`${SERVER_INFO.name} ${SERVER_INFO.version}\n`);
  process.exit(0);
}

if (args.includes('--help') || args.includes('-h')) {
  process.stdout.write(
    [
      `${SERVER_INFO.name} v${SERVER_INFO.version} — Dual-framed stdio MCP server for @islx/sdk`,
      '',
      'Usage: islx-mcp [--workspace <dir>] [--state-dir <dir>] [--toolsets <names>] [--rule-registry <file>] [--lessons <file>] [--harness] [--version] [--help]',
      '',
      `  --toolsets       Add opt-in tool groups (also ISLX_MCP_TOOLSETS). compiler: ${MCP_TOOLSETS.compiler.join(', ')}.`,
      '  --harness        Expose only islx_run, islx_resolve, islx_execute, islx_crystallize_js (also ISLX_MCP_HARNESS=1).',
      '  --rule-registry  Rule registry JSON ({ rules: { ID: { version, sources } } }); default <workspace>/policies/registry.json.',
      '  --lessons        Cross-project lessons ledger (also ISLX_LESSONS): declines recovered in one project are shown in later ones.',
      '',
      'Supports both newline-delimited JSON-RPC 2.0 and Content-Length framed messages.',
    ].join('\n') + '\n',
  );
  process.exit(0);
}

function readFlag(name) {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] && !args[idx + 1].startsWith('--')) {
    return args[idx + 1];
  }
  const eq = args.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : null;
}

const workspaceRoot = readFlag('--workspace') || process.env.ISLX_WORKSPACE_ROOT || process.cwd();
const stateDirRaw = readFlag('--state-dir') || process.env.ISLX_STATE_DIR || null;
let toolsets;
try {
  toolsets = parseMcpToolsets(readFlag('--toolsets') || process.env.ISLX_MCP_TOOLSETS || '');
} catch (err) {
  process.stderr.write(`islx-mcp: ${err.message}\n`);
  process.exit(2);
}

const server = startStdioMcpServer({
  workspaceRoot: resolve(workspaceRoot),
  stateDir: stateDirRaw ? resolve(stateDirRaw) : null,
  // No .islx/ workspace and no --state-dir: keep capabilities per user instead of losing them on exit.
  fallbackStateDir: join(homedir(), '.islx', 'mcp'),
  toolNames: args.includes('--harness') || process.env.ISLX_MCP_HARNESS === '1' ? HARNESS_TOOL_NAMES : null,
  ruleRegistry: readFlag('--rule-registry'),
  lessonsPath: readFlag('--lessons') || process.env.ISLX_LESSONS || null,
  toolsets,
});

await server.done;
