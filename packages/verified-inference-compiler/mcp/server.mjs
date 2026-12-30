#!/usr/bin/env node
/**
 * Verified Inference Compiler Cross-Model MCP Server
 * (`packages/verified-inference-compiler/mcp/server.mjs`).
 *
 * Dual-framed (`NDJSON` + `Content-Length`) JSON-RPC 2.0 stdio server (`2025-03-26` & `2024-11-05`)
 * enabling Claude Code, Codex CLI, Cursor, and Antigravity to share one Verified Capability Registry:
 *   - Capabilities compiled from a Claude Code trajectory execute at 0 inference tokens inside Codex CLI
 *     (and vice versa), governed by SliceSentinel, Jargonaut Seatbelt/Volition, ISLX Dual-SMT, and Exo v3.
 */

import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createVerifiedInferenceCompiler } from '../src/index.mjs';

export const VIC_MCP_TOOLS = Object.freeze([
  {
    name: 'vic_route_and_execute',
    description:
      'Autonomously select and execute a verified capability (Exo Procedural Query, Staged Repo Ability, or Dual-SMT Pure Kernel) at 0 inference tokens if fresh; otherwise return NOVEL_REASONING or INVALIDATED_RESYNTHESIZE.',
    inputSchema: {
      type: 'object',
      properties: {
        objective: { type: 'string', description: 'Natural-language coding or repo-inspection task.' },
        modelFamily: { type: 'string', description: 'Caller model family (e.g. claude-code, codex).' },
        targetWorkspaceRoot: { type: 'string', description: 'Optional target repository path.' },
        callArgs: { type: 'array', items: { type: 'number' }, description: 'Optional integer scalar args.' },
        userParams: { type: 'object', description: 'Optional structured parameters.' },
        runtime: { type: 'string', enum: ['wasm', 'python3'] },
      },
      required: ['objective'],
    },
  },
  {
    name: 'vic_compile_exo_query',
    description:
      'Compile and dual-engine verify (JS kernel + Python oracle) a 0-token Exo Procedural Query capability over repository files.',
    inputSchema: {
      type: 'object',
      properties: {
        capId: { type: 'string' },
        version: { type: 'string' },
        mode: { type: 'string', enum: ['structured-batch', 'multi-file-orchestrate'] },
        namedQueries: { type: 'object' },
        unwrapSingleKey: { type: 'boolean' },
        filesSelector: { type: 'object' },
        primarySpec: { type: 'object' },
        independentCheckSpec: { type: 'object' },
        outputInvariants: { type: 'object' },
        semanticMeta: { type: 'object' },
        sliceSpec: { type: 'object' },
        originModelFamily: { type: 'string' },
      },
      required: ['capId'],
    },
  },
  {
    name: 'vic_compile_staged_ability',
    description:
      'Compile, static-guard, 8-fault adversary rehearse, and publish a Jargonaut Seatbelt/Volition Staged Repository Ability.',
    inputSchema: {
      type: 'object',
      properties: {
        capId: { type: 'string' },
        version: { type: 'string' },
        title: { type: 'string' },
        summary: { type: 'string' },
        abilityCode: { type: 'string' },
        islContract: { type: 'string' },
        exoQueries: { type: 'object' },
        rehearsalFixture: { type: 'object' },
        semanticMeta: { type: 'object' },
        sliceSpec: { type: 'object' },
        originModelFamily: { type: 'string' },
      },
      required: ['capId', 'abilityCode', 'rehearsalFixture'],
    },
  },
  {
    name: 'vic_compile_pure_kernel',
    description:
      'Compile, Challenger-check, Dual-SMT prove (Z3 + cvc5), 160-vector fuzz, and publish a Wasm + Python 3 Pure Computational Kernel.',
    inputSchema: {
      type: 'object',
      properties: {
        capId: { type: 'string' },
        version: { type: 'string' },
        agentJsCode: { type: 'string' },
        normativeContract: { type: 'string' },
        semanticMeta: { type: 'object' },
        sliceSpec: { type: 'object' },
        originModelFamily: { type: 'string' },
      },
      required: ['capId', 'agentJsCode', 'normativeContract'],
    },
  },
  {
    name: 'vic_sentinel_verify',
    description:
      'Verify a capability’s fine-grained Semantic Dependency Slice (contract, watched packages, env keys, Exo invariants) against a target repository.',
    inputSchema: {
      type: 'object',
      properties: {
        key: { type: 'string' },
        targetWorkspaceRoot: { type: 'string' },
      },
      required: ['key'],
    },
  },
  {
    name: 'vic_registry_status',
    description:
      'Return all active/revoked capabilities across Exo, Staged Forge, and Pure Kernels plus the Net Inference Economics Ledger.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
]);

export function createVicMcpDispatcher({
  workspaceRoot = process.cwd(),
  registryDir = join(homedir(), '.islx-vic-registry'),
  defaultModelFamily = 'claude-code',
} = {}) {
  const vic = createVerifiedInferenceCompiler({
    workspaceRoot: resolve(workspaceRoot),
    registryDir: resolve(registryDir),
  });

  async function handleJsonRpc(req) {
    if (!req || typeof req !== 'object') {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const hasId = Object.prototype.hasOwnProperty.call(req, 'id');
    if (!hasId || String(req.method || '').startsWith('notifications/')) return null;

    const id = req.id;
    if (req.method === 'ping') return { jsonrpc: '2.0', id, result: {} };
    if (req.method === 'initialize') {
      const ver = req.params?.protocolVersion === '2025-03-26' ? '2025-03-26' : '2024-11-05';
      return {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: ver,
          capabilities: { tools: {} },
          serverInfo: {
            name: 'islx-verified-inference-compiler',
            version: '1.0.0',
          },
        },
      };
    }
    if (req.method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: VIC_MCP_TOOLS } };
    if (req.method === 'resources/list') return { jsonrpc: '2.0', id, result: { resources: [] } };
    if (req.method === 'prompts/list') return { jsonrpc: '2.0', id, result: { prompts: [] } };

    if (req.method === 'tools/call') {
      const name = String(req.params?.name || '');
      const args = req.params?.arguments || {};
      let out;
      let isError = false;

      try {
        switch (name) {
          case 'vic_route_and_execute':
            out = await vic.compileOrExecute({
              objective: args.objective || '',
              modelFamily: args.modelFamily || defaultModelFamily,
              targetWorkspaceRoot: args.targetWorkspaceRoot || vic.workspaceRoot,
              callArgs: args.callArgs ?? null,
              userParams: args.userParams ?? null,
              runtime: args.runtime || 'wasm',
            });
            break;
          case 'vic_compile_exo_query':
            out = await vic.compileExoQuery({
              ...args,
              originModelFamily: args.originModelFamily || defaultModelFamily,
            });
            isError = !out.ok;
            break;
          case 'vic_compile_staged_ability':
            out = await vic.compileStagedAbility({
              ...args,
              originModelFamily: args.originModelFamily || defaultModelFamily,
            });
            isError = !out.ok;
            break;
          case 'vic_compile_pure_kernel':
            out = await vic.compilePureKernel({
              ...args,
              originModelFamily: args.originModelFamily || defaultModelFamily,
            });
            isError = !out.ok;
            break;
          case 'vic_sentinel_verify': {
            const rec = vic.registry.records.get(args.key);
            if (!rec) {
              out = { ok: false, code: 'NOT_FOUND', reason: `Capability "${args.key}" not found.` };
              isError = true;
            } else {
              const targetRoot = args.targetWorkspaceRoot
                ? resolve(args.targetWorkspaceRoot)
                : vic.workspaceRoot;
              out = await vic.sentinel.verifyCapabilityFreshness(rec, {
                targetWorkspaceRoot: targetRoot,
                liveConstitutionDigest: vic.boundaries.constitution.digest,
                checkCrossRepo: targetRoot !== rec.manifest.originWorkspaceRoot,
              });
            }
            break;
          }
          case 'vic_registry_status':
            out = {
              workspaceRoot: vic.workspaceRoot,
              registryDir: vic.registry.registryDir,
              capabilities: vic.registry.listCapabilities(),
              netEconomics: vic.ledger.summary(),
            };
            break;
          default:
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32601, message: `Unknown tool: ${name}` },
            };
        }
      } catch (err) {
        out = { ok: false, error: err instanceof Error ? err.message : String(err) };
        isError = true;
      }

      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
          isError,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found: ${req.method}` },
    };
  }

  return { vic, handleJsonRpc };
}

/**
 * Starts the dual-framed (`NDJSON` + `Content-Length`) stdio server.
 */
export function startVicMcpStdioServer(opts = {}) {
  const { handleJsonRpc } = createVicMcpDispatcher(opts);
  let buf = Buffer.alloc(0);
  let framingMode = 'ndjson';

  const sendReply = (msg) => {
    if (!msg) return;
    const json = JSON.stringify(msg);
    if (framingMode === 'content-length') {
      process.stdout.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  process.stdin.on('data', async (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length > 0) {
      const head = buf.subarray(0, Math.min(buf.length, 64)).toString('utf8');
      if (/^Content-Length:/i.test(head)) {
        framingMode = 'content-length';
        const sepIdx = buf.indexOf('\r\n\r\n');
        if (sepIdx === -1) break;
        const headerStr = buf.subarray(0, sepIdx).toString('utf8');
        const m = headerStr.match(/Content-Length:\s*(\d+)/i);
        if (!m) {
          buf = buf.subarray(sepIdx + 4);
          continue;
        }
        const bodyLen = Number(m[1]);
        const totalNeeded = sepIdx + 4 + bodyLen;
        if (buf.length < totalNeeded) break;
        const rawBody = buf.subarray(sepIdx + 4, totalNeeded).toString('utf8');
        buf = buf.subarray(totalNeeded);
        try {
          const reply = await handleJsonRpc(JSON.parse(rawBody));
          sendReply(reply);
        } catch {
          sendReply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
      } else {
        const nlIdx = buf.indexOf('\n');
        if (nlIdx === -1) break;
        const line = buf.subarray(0, nlIdx).toString('utf8').trim();
        buf = buf.subarray(nlIdx + 1);
        if (!line) continue;
        framingMode = 'ndjson';
        try {
          const reply = await handleJsonRpc(JSON.parse(line));
          sendReply(reply);
        } catch {
          sendReply({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
        }
      }
    }
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startVicMcpStdioServer();
}
