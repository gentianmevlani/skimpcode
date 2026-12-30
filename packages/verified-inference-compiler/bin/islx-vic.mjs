#!/usr/bin/env node
/**
 * `islx-vic` — Verified Inference Compiler CLI
 * (`packages/verified-inference-compiler/bin/islx-vic.mjs`).
 *
 * Commands:
 *   - `islx-vic mcp [--workspace <dir>] [--registry <dir>] [--model-family claude-code|codex]`
 *   - `islx-vic client-config --client claude-code|codex [--registry <dir>]`
 *   - `islx-vic status [--workspace <dir>] [--registry <dir>]`
 *   - `islx-vic verify-exo`
 *   - `islx-vic serve-registry [--registry <dir>] [--port 4520]`
 */

import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVerifiedInferenceCompiler, verifyExoFreezeIntegrity } from '../src/index.mjs';
import { startVicMcpStdioServer } from '../mcp/server.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI_ENTRY = resolve(HERE, 'islx-vic.mjs');

function parseFlags(argv) {
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return flags;
}

export function buildCrossModelClientConfig({
  client = 'claude-code',
  workspaceRoot = process.cwd(),
  registryDir = join(homedir(), '.islx-vic-registry'),
} = {}) {
  const absWorkspace = resolve(workspaceRoot);
  const absRegistry = resolve(registryDir);
  const nodeBin = process.execPath;

  if (client === 'codex') {
    return {
      client: 'codex',
      format: 'toml',
      configSnippet: [
        '[mcp_servers.islx_vic]',
        `command = ${JSON.stringify(nodeBin)}`,
        `args = [${JSON.stringify(CLI_ENTRY)}, "mcp", "--workspace", ${JSON.stringify(absWorkspace)}, "--registry", ${JSON.stringify(absRegistry)}, "--model-family", "codex"]`,
      ].join('\n'),
    };
  }

  return {
    client: 'claude-code',
    format: 'json',
    configSnippet: JSON.stringify(
      {
        mcpServers: {
          'islx-vic': {
            command: nodeBin,
            args: [
              CLI_ENTRY,
              'mcp',
              '--workspace',
              absWorkspace,
              '--registry',
              absRegistry,
              '--model-family',
              'claude-code',
            ],
          },
        },
      },
      null,
      2,
    ),
  };
}

async function main() {
  const [subcommand = 'status', ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const workspaceRoot = resolve(String(flags.workspace || process.cwd()));
  const registryDir = resolve(String(flags.registry || join(homedir(), '.islx-vic-registry')));

  if (subcommand === 'mcp') {
    startVicMcpStdioServer({
      workspaceRoot,
      registryDir,
      defaultModelFamily: String(flags['model-family'] || 'claude-code'),
    });
    return;
  }

  if (subcommand === 'client-config') {
    const out = buildCrossModelClientConfig({
      client: String(flags.client || 'claude-code'),
      workspaceRoot,
      registryDir,
    });
    process.stdout.write(out.configSnippet + '\n');
    return;
  }

  if (subcommand === 'verify-exo') {
    const exo = verifyExoFreezeIntegrity();
    process.stdout.write(JSON.stringify(exo, null, 2) + '\n');
    process.exitCode = exo.ok ? 0 : 1;
    return;
  }

  if (subcommand === 'serve-registry') {
    const port = Number(flags.port || 4520);
    const vic = createVerifiedInferenceCompiler({ workspaceRoot, registryDir });
    const server = vic.createHttpRegistryServer();
    server.listen(port, '127.0.0.1', () => {
      process.stdout.write(
        JSON.stringify({
          ok: true,
          listening: `http://127.0.0.1:${port}`,
          registryDir,
        }) + '\n',
      );
    });
    return;
  }

  if (subcommand === 'status') {
    const vic = createVerifiedInferenceCompiler({ workspaceRoot, registryDir });
    process.stdout.write(
      JSON.stringify(
        {
          ok: true,
          workspaceRoot: vic.workspaceRoot,
          registryDir: vic.registry.registryDir,
          exoFreeze: verifyExoFreezeIntegrity(),
          capabilities: vic.registry.listCapabilities(),
          netEconomics: vic.ledger.summary(),
        },
        null,
        2,
      ) + '\n',
    );
    return;
  }

  process.stderr.write(`Unknown subcommand "${subcommand}". Expected mcp | client-config | status | verify-exo | serve-registry\n`);
  process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
