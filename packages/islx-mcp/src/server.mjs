/**
 * Dual-Framed Zero-Dependency Stdio MCP Server (`@islx/mcp/server`).
 *
 * Auto-detects BOTH:
 *   1. Newline-delimited JSON-RPC 2.0 (`2024-11-05` / `2025-03-26`)
 *   2. `Content-Length` framed JSON-RPC 2.0 messages (`Content-Length: N\r\n\r\n`)
 *
 * Replies in the matching wire framing per message and keeps `stdout` strictly
 * reserved for JSON-RPC 2.0 frames (routing any logs to `stderr`).
 */

import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import {
  MCP_TOOL_DEFINITIONS,
  callMcpTool,
  createMcpRuntimeContext,
  hasMcpTool,
  loadMcpToolsets,
} from './tools.mjs';
import { readLedger, renderLessons } from './lessons.mjs';
import {
  MCP_PROMPTS,
  MCP_RESOURCES,
  getMcpPrompt,
  readMcpResource,
} from './resources-and-prompts.mjs';

export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['2025-03-26', '2024-11-05']);
export const DEFAULT_PROTOCOL_VERSION = '2025-03-26';

export const SERVER_INFO = Object.freeze({
  name: 'islx-mcp',
  version: '1.0.0',
  apiVersion: '1.0.0',
});

function instructionsFor(allowed) {
  const has = name => !allowed || allowed.has(name);
  const lines = ['SkimpCode keeps reusable capabilities in this workspace.'];
  if (has('islx_run')) {
    lines.push('For deterministic calculations, conversions or validations, first call islx_run with the original request. Retry with a capabilityId and inputs only for an exact match.');
  } else if (has('islx_execute')) {
    lines.push(has('islx_resolve')
      ? 'Use islx_resolve to find a matching capability and islx_execute to run it.'
      : 'Use islx_execute for a matching deterministic capability.');
  }
  if (has('islx_run') || has('islx_execute')) {
    lines.push('Claim zero-model-token execution only when verifiedReuse is true. Model calls that requested the tool still count.');
  }
  if (has('islx_crystallize_js')) {
    lines.push('For recurring integer calculations, submit a pure function to islx_crystallize_js with capId, agentJsCode and a normativeContract containing preconditions and postconditions derived from the requirement. Exclude I/O, time, randomness and secrets.');
  }
  return lines.join('\n');
}

export const SERVER_INSTRUCTIONS = instructionsFor(null);

export const SERVER_CAPABILITIES = Object.freeze({
  tools: { listChanged: false },
  resources: { subscribe: false, listChanged: false },
  prompts: { listChanged: false },
});

function jsonRpcResult(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function jsonRpcError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id, error: err };
}

export function encodeResponse(payload, framing = 'ndjson') {
  const json = JSON.stringify(payload);
  if (framing === 'lsp') {
    const byteLength = Buffer.byteLength(json, 'utf8');
    return `Content-Length: ${byteLength}\r\n\r\n${json}`;
  }
  return `${json}\n`;
}

function skipLeadingWhitespace(buf) {
  let offset = 0;
  while (
    offset < buf.length &&
    (buf[offset] === 0x0d || buf[offset] === 0x0a || buf[offset] === 0x20 || buf[offset] === 0x09)
  ) {
    offset += 1;
  }
  return offset > 0 ? buf.subarray(offset) : buf;
}

export function drainFramedMessages(buffer, { flushRemainder = false, maxFrameBytes = 4 * 1024 * 1024 } = {}) {
  const frames = [];
  let buf = buffer;

  while (buf.length > 0) {
    buf = skipLeadingWhitespace(buf);
    if (buf.length === 0) break;

    const firstByte = buf[0];
    const looksLikeJson = firstByte === 0x7b /* { */ || firstByte === 0x5b /* [ */;
    const headPreview = buf.subarray(0, Math.min(buf.length, 64)).toString('ascii');
    const isLspHeaderStart = /^(?:content-length|content-type)\s*:/i.test(headPreview);

    // Wait if a partial LSP header line hasn't even received its colon/newline yet
    if (!looksLikeJson && !isLspHeaderStart && buf.indexOf(0x0a) === -1 && /^(?:c|co|con|cont|conte|conten|content)/i.test(headPreview)) {
      break;
    }

    if (isLspHeaderStart) {
      const crlfIdx = buf.indexOf('\r\n\r\n');
      const lfIdx = buf.indexOf('\n\n');
      let headerEnd = -1;
      let sepLen = 0;
      if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx < lfIdx)) {
        headerEnd = crlfIdx;
        sepLen = 4;
      } else if (lfIdx !== -1) {
        headerEnd = lfIdx;
        sepLen = 2;
      }
      if (headerEnd === -1) {
        if (buf.length > 16 * 1024) {
          throw new Error('Malformed LSP header block: header exceeds 16KB');
        }
        break;
      }

      const headerStr = buf.subarray(0, headerEnd).toString('ascii');
      const match = /(?:^|\r?\n)content-length\s*:\s*(\d+)/i.exec(headerStr);
      if (!match) {
        throw new Error(`Malformed Content-Length header: ${headerStr}`);
      }
      const contentLength = Number.parseInt(match[1], 10);
      if (contentLength > maxFrameBytes) {
        throw new Error(`Invalid Request: frame exceeds maximum size (${maxFrameBytes} bytes)`);
      }
      const bodyStart = headerEnd + sepLen;
      const bodyEnd = bodyStart + contentLength;
      if (buf.length < bodyEnd) break;

      const rawText = buf.subarray(bodyStart, bodyEnd).toString('utf8');
      frames.push({ framing: 'lsp', rawText });
      buf = buf.subarray(bodyEnd);
      continue;
    }

    const nlIdx = buf.indexOf(0x0a);
    if (nlIdx !== -1) {
      const rawLine = buf.subarray(0, nlIdx).toString('utf8').replace(/\r$/, '').trim();
      buf = buf.subarray(nlIdx + 1);
      if (rawLine.length > 0) {
        frames.push({ framing: 'ndjson', rawText: rawLine });
      }
      continue;
    }

    if (flushRemainder) {
      const rem = buf.toString('utf8').trim();
      buf = Buffer.alloc(0);
      if (rem.length > 0) {
        frames.push({ framing: 'ndjson', rawText: rem });
      }
    }
    break;
  }

  return { frames, remaining: buf };
}

// Slim tool surface for agent harness use: every tool definition costs context tokens on every turn.
export const HARNESS_TOOL_NAMES = Object.freeze(['islx_run', 'islx_resolve', 'islx_execute', 'islx_crystallize_js']);

export async function handleMcpRequest(
  request,
  { ctx = null, callTimeoutMs = 60_000, toolExecutor = callMcpTool, toolNames = null, extraTools = null } = {},
) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return jsonRpcError(null, -32600, 'Invalid Request: expected JSON-RPC 2.0 object');
  }

  const hasId = Object.prototype.hasOwnProperty.call(request, 'id');
  const id = hasId ? request.id : null;

  if (request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
    return hasId ? jsonRpcError(id, -32600, 'Invalid Request: jsonrpc must be "2.0" and method must be a string') : null;
  }

  const method = request.method;
  const params = request.params && typeof request.params === 'object' ? request.params : {};
  // Advertise the same permissions in initialization, discovery and dispatch.
  const only = process.env.ISLX_MCP_TOOLS ? new Set(process.env.ISLX_MCP_TOOLS.split(',').map((t) => t.trim())) : null;
  const allowedTools = toolNames
    ? new Set(only ? toolNames.filter((t) => only.has(t)) : toolNames)
    : only;

  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL_VERSION;
    const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
      ? requested
      : DEFAULT_PROTOCOL_VERSION;
    return hasId
      ? jsonRpcResult(id, {
          protocolVersion,
          capabilities: SERVER_CAPABILITIES,
          serverInfo: SERVER_INFO,
          instructions: instructionsFor(allowedTools),
        })
      : null;
  }

  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'ping') {
    return hasId ? jsonRpcResult(id, {}) : null;
  }

  if (method === 'tools/list') {
    let tools = [...MCP_TOOL_DEFINITIONS, ...(extraTools?.definitions ?? [])].filter((t) => !allowedTools || allowedTools.has(t.name));
    const lessons = ctx?.lessonsPath ? renderLessons(readLedger(ctx.lessonsPath)) : '';
    if (lessons) tools = tools.map((t) => (t.name === 'islx_crystallize_js' ? { ...t, description: `${t.description}\n\n${lessons}` } : t));
    return hasId ? jsonRpcResult(id, { tools }) : null;
  }

  if (method === 'tools/call') {
    const toolName = typeof params.name === 'string' ? params.name : '';
    const extra = Boolean(toolName && extraTools?.has(toolName));
    if (!toolName || !(extra || hasMcpTool(toolName)) || (allowedTools && !allowedTools.has(toolName))) {
      return hasId ? jsonRpcError(id, -32602, `Unknown tool: ${toolName}`) : null;
    }
    const toolArgs = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    // Exo's hotpath and drift skills can also promote code. Apply the same
    // admission limit when a skill is addressed indirectly by intent.
    if (allowedTools && !allowedTools.has('islx_crystallize_js') &&
        ['islx_exo_skill_run', 'islx_execute', 'islx_run'].includes(toolName) &&
        (toolArgs.inputs?.agentJsCode || toolArgs.inputs?.jsSource)) {
      return hasId ? jsonRpcError(id, -32602, 'Capability admission is disabled in this MCP session.') : null;
    }
    let timer;
    try {
      const result = await Promise.race([
        extra ? extraTools.call(toolName, toolArgs) : toolExecutor(toolName, toolArgs, ctx),
        new Promise((_, reject) => {
          // A permission prompt waits on the user (up to 10 minutes, see approveTool), not on the tool.
          const limit = toolName === 'islx_approve' ? Math.max(callTimeoutMs, 11 * 60_000) : callTimeoutMs;
          timer = setTimeout(() => reject(new Error(`Tool "${toolName}" timed out after ${limit}ms`)), limit);
        }),
      ]);
      return hasId ? jsonRpcResult(id, result) : null;
    } catch (err) {
      return hasId
        ? jsonRpcError(id, -32603, err instanceof Error ? err.message : String(err))
        : null;
    } finally {
      clearTimeout(timer);
    }
  }

  if (method === 'resources/list') {
    return hasId ? jsonRpcResult(id, { resources: MCP_RESOURCES }) : null;
  }

  if (method === 'resources/read') {
    const uri = typeof params.uri === 'string' ? params.uri : '';
    if (!uri) {
      return hasId ? jsonRpcError(id, -32602, 'Invalid params: uri is required') : null;
    }
    try {
      const content = await readMcpResource(uri, ctx);
      if (!content) {
        return hasId ? jsonRpcError(id, -32002, `Resource not found: ${uri}`) : null;
      }
      return hasId ? jsonRpcResult(id, { contents: [content] }) : null;
    } catch (err) {
      return hasId ? jsonRpcError(id, -32603, err instanceof Error ? err.message : String(err)) : null;
    }
  }

  if (method === 'prompts/list') {
    return hasId ? jsonRpcResult(id, { prompts: MCP_PROMPTS }) : null;
  }

  if (method === 'prompts/get') {
    const name = typeof params.name === 'string' ? params.name : '';
    if (!name) {
      return hasId ? jsonRpcError(id, -32602, 'Invalid params: prompt name is required') : null;
    }
    const prompt = getMcpPrompt(name, params.arguments || {});
    if (!prompt) {
      return hasId ? jsonRpcError(id, -32602, `Prompt not found: ${name}`) : null;
    }
    return hasId ? jsonRpcResult(id, prompt) : null;
  }

  return hasId ? jsonRpcError(id, -32601, `Method not found: ${method}`) : null;
}

export function createIslxMcpServer(options = {}) {
  let ctxPromise = null;
  let extraPromise = null;
  const getCtx = () => {
    if (!ctxPromise) {
      ctxPromise = createMcpRuntimeContext(options);
    }
    return ctxPromise;
  };

  return {
    serverInfo: SERVER_INFO,
    capabilities: SERVER_CAPABILITIES,
    supportedProtocolVersions: SUPPORTED_PROTOCOL_VERSIONS,
    tools: MCP_TOOL_DEFINITIONS,
    resources: MCP_RESOURCES,
    prompts: MCP_PROMPTS,
    async handleRequest(request) {
      const ctx = await getCtx();
      extraPromise ??= loadMcpToolsets(options.toolsets, { workspaceRoot: options.workspaceRoot });
      return handleMcpRequest(request, {
        ctx,
        callTimeoutMs: options.callTimeoutMs,
        toolNames: options.toolNames,
        extraTools: await extraPromise,
      });
    },
    startStdio(stdioOpts = {}) {
      return startStdioMcpServer({ ...options, ...stdioOpts });
    },
  };
}

export function startStdioMcpServer({
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  redirectConsoleLog = true,
  callTimeoutMs = 60_000,
  maxFrameBytes = 4 * 1024 * 1024,
  workspaceRoot = null,
  stateDir = null,
  fallbackStateDir = null,
  signingKeyPair = null,
  runtime = null,
  toolExecutor = callMcpTool,
  toolNames = null,
  ruleRegistry = null,
  lessonsPath = null,
  toolsets = [],
} = {}) {
  const originalConsoleLog = console.log;
  let extraPromise = null;
  if (redirectConsoleLog) {
    console.log = (...args) => {
      stderr.write(`${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
    };
  }

  workspaceRoot ??= runtime?.workspaceRoot ?? process.cwd();
  let ctxPromise = null;
  const getCtx = () => {
    if (!ctxPromise) {
      ctxPromise = createMcpRuntimeContext({ workspaceRoot, stateDir, fallbackStateDir, signingKeyPair, runtime, ruleRegistry, lessonsPath });
    }
    return ctxPromise;
  };

  let buffer = Buffer.alloc(0);
  let lastFraming = 'ndjson';
  const inFlight = new Set();
  const cancelledIds = new Set();
  let ended = false;
  let closed = false;
  let resolveDone;
  const donePromise = new Promise((res) => {
    resolveDone = res;
  });

  function safeWrite(chunk) {
    if (closed || (ended && stdout.writableEnded)) return;
    try {
      stdout.write(chunk);
    } catch (err) {
      stderr.write(`[islx-mcp] stdout write error: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  function maybeClose() {
    if (!closed && ended && inFlight.size === 0) {
      closed = true;
      if (redirectConsoleLog) {
        console.log = originalConsoleLog;
      }
      resolveDone();
    }
  }

  function dispatchFrame({ framing, rawText }) {
    lastFraming = framing;
    if (Buffer.byteLength(rawText, 'utf8') > maxFrameBytes) {
      safeWrite(
        encodeResponse(
          jsonRpcError(null, -32600, `Invalid Request: frame exceeds maximum size (${maxFrameBytes} bytes)`),
          framing,
        ),
      );
      return;
    }

    const task = (async () => {
      let parsed;
      try {
        parsed = JSON.parse(rawText);
      } catch (err) {
        safeWrite(
          encodeResponse(
            jsonRpcError(null, -32700, `Parse error: ${err instanceof Error ? err.message : String(err)}`),
            framing,
          ),
        );
        return;
      }

      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.method === 'notifications/cancelled' &&
        parsed.params?.requestId !== undefined
      ) {
        cancelledIds.add(parsed.params.requestId);
        return;
      }

      const reqId =
        parsed && typeof parsed === 'object' && Object.prototype.hasOwnProperty.call(parsed, 'id')
          ? parsed.id
          : undefined;

      try {
        const ctx = await getCtx();
        extraPromise ??= loadMcpToolsets(toolsets, { workspaceRoot }).then(async (base) => {
          return base;
        });
        const extraTools = await extraPromise;
        const response = await handleMcpRequest(parsed, { ctx, callTimeoutMs, toolExecutor, toolNames, extraTools });
        if (reqId !== undefined && cancelledIds.has(reqId)) {
          cancelledIds.delete(reqId);
          return;
        }
        if (response !== null && response !== undefined) {
          safeWrite(encodeResponse(response, framing));
        }
      } catch (err) {
        stderr.write(`[islx-mcp] internal error: ${err instanceof Error ? err.stack || err.message : String(err)}\n`);
        if (reqId !== null && reqId !== undefined && !cancelledIds.has(reqId)) {
          safeWrite(
            encodeResponse(
              jsonRpcError(reqId, -32603, err instanceof Error ? err.message : String(err)),
              framing,
            ),
          );
        }
      }
    })();

    inFlight.add(task);
    task.finally(() => {
      inFlight.delete(task);
      maybeClose();
    });
  }

  function processBuffer(flushRemainder = false) {
    try {
      const { frames, remaining } = drainFramedMessages(buffer, { flushRemainder, maxFrameBytes });
      buffer = remaining;
      for (const frame of frames) {
        dispatchFrame(frame);
      }
    } catch (err) {
      stderr.write(`[islx-mcp] framing error: ${err instanceof Error ? err.message : String(err)}\n`);
      buffer = Buffer.alloc(0);
      safeWrite(
        encodeResponse(
          jsonRpcError(null, -32700, err instanceof Error ? err.message : String(err)),
          lastFraming,
        ),
      );
    }
  }

  const onData = (chunk) => {
    const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    buffer = Buffer.concat([buffer, bufChunk]);
    processBuffer(false);
  };

  const onEnd = () => {
    processBuffer(true);
    ended = true;
    maybeClose();
  };

  const onError = (err) => {
    stderr.write(`[islx-mcp] stdin error: ${err instanceof Error ? err.message : String(err)}\n`);
    ended = true;
    maybeClose();
  };

  stdin.on('data', onData);
  stdin.on('end', onEnd);
  stdin.on('error', onError);
  if (typeof stdin.resume === 'function') {
    stdin.resume();
  }

  return {
    done: donePromise,
    stop() {
      stdin.off('data', onData);
      stdin.off('end', onEnd);
      stdin.off('error', onError);
      ended = true;
      maybeClose();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  startStdioMcpServer();
}
