/**
 * OpenRouter Universal Model Coding Runtime (`agent-hub/runtimes/openrouter.ts`).
 *
 * Lets the owner run virtually ANY model available on OpenRouter (`vendor/model[:variant]`,
 * including `:free` endpoints when running at $0 API spend) inside an isolated Git worktree
 * with every file read and write live-mediated by `input.governor.authorize(...)`.
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { ChatModel } from '../../shared/agent-chat.js';
import { lineChange } from '../../packages/workspace-host/src/line-change.mjs';
import { toolDeltas } from '../../shared/tool-delta.js';
import type { GateRequest } from '../governance.js';
import { emptyUsage, type AgentRuntime, type RunInput, type RunOutcome, type RuntimeStatus } from './types.js';

export const OPENROUTER_MODEL_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,159}$/;

export function isValidOpenRouterModelId(modelId: unknown): modelId is string {
  return typeof modelId === 'string' && OPENROUTER_MODEL_ID_RE.test(modelId) && !modelId.includes('..') && !modelId.startsWith('/');
}

export function isFreeOpenRouterModel(modelId: string | undefined): boolean {
  return typeof modelId === 'string' && /:free$/i.test(modelId.trim());
}

/** Built-in curated catalog shown immediately before or without a live network fetch. */
export const DEFAULT_OPENROUTER_MODELS: readonly ChatModel[] = [
  { id: 'qwen/qwen3-coder:free', name: 'Qwen3 Coder · Free ($0)', efforts: ['low', 'medium', 'high'], defaultEffort: 'low', isDefault: true },
  { id: 'deepseek/deepseek-chat-v3-0324:free', name: 'DeepSeek V3 · Free ($0)', efforts: ['low', 'medium', 'high'], defaultEffort: 'low', isDefault: false },
  { id: 'meta-llama/llama-4-maverick:free', name: 'Llama 4 Maverick · Free ($0)', efforts: ['low', 'medium'], defaultEffort: 'low', isDefault: false },
  { id: 'google/gemini-2.5-pro-exp-03-25:free', name: 'Gemini 2.5 Pro Exp · Free ($0)', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'anthropic/claude-sonnet-4.5', name: 'Claude Sonnet 4.5 (OpenRouter)', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'openai/gpt-5.4', name: 'OpenAI GPT-5.4 (OpenRouter)', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'x-ai/grok-4', name: 'xAI Grok 4 (OpenRouter)', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'moonshotai/kimi-k3.1-pro', name: 'Moonshot Kimi K3.1 Pro', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'z-ai/glm-5.3', name: 'Z.ai GLM 5.3', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'deepseek/deepseek-r1', name: 'DeepSeek R1', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'qwen/qwen3-235b-a22b', name: 'Qwen3 235B A22B', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium', isDefault: false },
  { id: 'mistralai/codestral-2508', name: 'Mistral Codestral', efforts: ['low', 'medium'], defaultEffort: 'low', isDefault: false },
];

export interface OpenRouterRuntimeOptions {
  readonly getApiKey?: () => Promise<string | null> | string | null;
  readonly isDisabledByPolicy?: (model?: string) => { disabled: boolean; reason?: string };
  readonly getDefaultModel?: () => string;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  readonly maxTurns?: number;
  /** Explicit one-file, one-edit jobs only. The caller decides scope, never the model. */
  readonly finishAfterEdit?: { path: string; confirm?: boolean; recover?: boolean; incremental?: boolean };
  /** Force the entire tool sequence, optionally selecting a repair from the library. */
  readonly singleEdit?: { path: string; confirm?: boolean; library?: boolean };
}

interface RawOpenRouterModel {
  id?: string;
  name?: string;
  context_length?: number;
  supported_parameters?: string[];
  pricing?: { prompt?: string; completion?: string };
}

let catalogCache: { at: number; models: ChatModel[] } | null = null;

/**
 * Fetches OpenRouter's live public model catalog (`GET /api/v1/models`, 300+ models) and merges
 * any user-saved custom model slugs so virtually any model on OpenRouter can be picked or typed.
 */
export async function discoverOpenRouterCatalog(opts: {
  readonly apiKey?: string | null;
  readonly customModels?: readonly string[];
  readonly defaultModel?: string;
  readonly refresh?: boolean;
  readonly fetchImpl?: typeof fetch;
} = {}): Promise<ChatModel[]> {
  const now = Date.now();
  const doFetch = opts.fetchImpl ?? fetch;
  let baseModels: ChatModel[] = [...DEFAULT_OPENROUTER_MODELS];

  if (!catalogCache || now - catalogCache.at >= (opts.refresh ? 2_000 : 120_000)) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6_500);
    try {
      const headers: Record<string, string> = {};
      if (opts.apiKey) headers.authorization = `Bearer ${opts.apiKey}`;
      const res = await doFetch('https://openrouter.ai/api/v1/models', { headers, signal: ctl.signal });
      if (res.ok) {
        const json = (await res.json()) as { data?: RawOpenRouterModel[] };
        const rows = Array.isArray(json.data) ? json.data : [];
        const parsed: ChatModel[] = [];
        const seen = new Set<string>();
        for (const row of rows) {
          if (!isValidOpenRouterModelId(row.id) || seen.has(row.id)) continue;
          seen.add(row.id);
          const free = isFreeOpenRouterModel(row.id) || (row.pricing?.prompt === '0' && row.pricing?.completion === '0');
          const pIn = Number(row.pricing?.prompt ?? NaN);
          const pOut = Number(row.pricing?.completion ?? NaN);
          const priceSuffix = free
            ? ' · Free ($0)'
            : Number.isFinite(pIn) && Number.isFinite(pOut) && pIn >= 0 && pOut >= 0
              ? ` · $${(pIn * 1e6).toFixed(2)}/$${(pOut * 1e6).toFixed(2)}`
              : '';
          const cleanTitle = (row.name ?? row.id).replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
          parsed.push({
            id: row.id,
            name: `${cleanTitle}${priceSuffix}`.slice(0, 100),
            efforts: ['low', 'medium', 'high'],
            defaultEffort: 'medium',
            isDefault: false,
          });
        }
        if (parsed.length > 0) {
          // Sort `:free` and flagship coding vendors first for fast browsing while keeping all models selectable
          parsed.sort((a, b) => {
            const aFree = isFreeOpenRouterModel(a.id) ? 0 : 1;
            const bFree = isFreeOpenRouterModel(b.id) ? 0 : 1;
            if (aFree !== bFree) return aFree - bFree;
            return a.id.localeCompare(b.id);
          });
          catalogCache = { at: now, models: parsed };
        }
      }
    } catch {
      /* offline or blocked: fall back to curated DEFAULT_OPENROUTER_MODELS */
    } finally {
      clearTimeout(timer);
    }
  }

  if (catalogCache) baseModels = [...catalogCache.models];

  const merged = new Map<string, ChatModel>();
  const preferredDefault = opts.defaultModel && isValidOpenRouterModelId(opts.defaultModel)
    ? opts.defaultModel
    : baseModels[0]?.id ?? 'qwen/qwen3-coder:free';

  for (const custom of opts.customModels ?? []) {
    if (!isValidOpenRouterModelId(custom)) continue;
    merged.set(custom, {
      id: custom,
      name: `${custom}${isFreeOpenRouterModel(custom) ? ' · Free ($0)' : ' · Custom'}`,
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      isDefault: custom === preferredDefault,
    });
  }
  for (const m of baseModels) {
    if (!merged.has(m.id)) {
      merged.set(m.id, { ...m, isDefault: m.id === preferredDefault });
    }
  }
  return [...merged.values()];
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'dist-desktop', 'dist-islx', '.next', 'target', 'coverage']);
const MAX_READ_BYTES = 64_000;
const MAX_WRITE_BYTES = 256_000;
const MAX_TURNS = 32;
const MAX_BATCH_TOOLS = 8;
const MAX_RUN_TOOLS = 24;
const MAX_EDIT_FAILURES = 3; // Initial proposal and at most two repairs per file.
const MAX_PENDING_POLLS = 16;

// Only wait for a read-only warmup this run started. Never leave a queued
// write behind when the caller times out or revokes the task.
function waitForWarmup(tasks: Set<Promise<unknown>>, signal: AbortSignal, limitMs: number): Promise<boolean> {
  if (signal.aborted || limitMs <= 0) return Promise.resolve(false);
  const deadline = performance.now() + limitMs;
  return new Promise(resolve => {
    const finish = (ready: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      resolve(ready);
    };
    const stop = () => finish(false);
    const timer = setTimeout(stop, Math.min(limitMs, 2_147_483_647));
    signal.addEventListener('abort', stop, { once: true });
    void Promise.allSettled(tasks).then(() => finish(performance.now() < deadline));
  });
}

function canonicalWorktreePath(worktreeReal: string, relPath: string): string | null {
  if (!relPath || relPath.includes('\0')) return null;
  const candidate = resolve(worktreeReal, relPath);
  const tail: string[] = [];
  let cur = candidate;
  while (!existsSync(cur) && dirname(cur) !== cur) {
    tail.unshift(basename(cur));
    cur = dirname(cur);
  }
  let resolved: string;
  try {
    resolved = join(realpathSync(cur), ...tail);
  } catch {
    return null;
  }
  if (resolved !== worktreeReal && !resolved.startsWith(`${worktreeReal}${sep}`)) return null;
  if (relative(worktreeReal, resolved).split(sep).includes('.git')) return null;
  return resolved;
}

function listWorktreeFiles(worktreeReal: string, start: string, canRead: (path: string) => boolean, limit = 160): string[] {
  const results: string[] = [];
  const walk = (dir: string) => {
    if (results.length >= limit) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (results.length >= limit) break;
      if (SKIP_DIRS.has(entry.name) || /^\.skimp-[0-9a-f-]+\.tmp$/i.test(entry.name)) continue;
      const full = join(dir, entry.name);
      try { if (lstatSync(full).isSymbolicLink()) continue; } catch { continue; }
      if (!canRead(full)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) results.push(relative(worktreeReal, full));
    }
  };
  walk(start);
  return results;
}

/**
 * Apply exact-text edits in order, all or nothing. Each target must occur exactly once in the text as it stands when
 * that edit runs. Returns the new text, or the first error (with the edit's index) and nothing applied.
 */
export function applyEdits(text: string, edits: readonly unknown[]): string | { error: string } {
  if (edits.length === 0) return { error: 'edits must be non-empty.' };
  let out = text;
  for (const [i, raw] of edits.entries()) {
    const e = (raw ?? {}) as { target?: unknown; replacement?: unknown };
    const target = typeof e.target === 'string' ? e.target : '';
    const replacement = typeof e.replacement === 'string' ? e.replacement : '';
    if (!target) return { error: `Edit ${i}: target must be non-empty.` };
    if (typeof e.replacement !== 'string') return { error: `Edit ${i}: replacement must be a string.` };
    const at = out.indexOf(target);
    if (at === -1) return { error: `Edit ${i}: exact target was not found. Re-read the file before editing.` };
    if (out.indexOf(target, at + 1) !== -1) return { error: `Edit ${i}: target occurs more than once. Include more surrounding lines.` };
    out = out.slice(0, at) + replacement + out.slice(at + target.length);
  }
  return out;
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List repository files relative to the workspace root.',
      parameters: { type: 'object', properties: { directory: { type: 'string' } }, required: ['directory'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Search for a literal substring across workspace text files.',
      parameters: { type: 'object', properties: { query: { type: 'string' }, directory: { type: 'string' } }, required: ['query', 'directory'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read workspace text. Set full to bypass repeat-read deltas.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, full: { type: 'boolean' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace exact text in an existing workspace file. Pass edits for several replacements, applied all-or-nothing. Each target must occur exactly once.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          target: { type: 'string' },
          replacement: { type: 'string' },
          edits: {
            type: 'array',
            items: {
              type: 'object',
              properties: { target: { type: 'string' }, replacement: { type: 'string' } },
              required: ['target', 'replacement'],
            },
          },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'apply_patch',
      description: 'Apply a coordinated multi-file patch. Wrap in *** Begin Patch and *** End Patch. Use *** Add File: path with +lines, *** Delete File: path, or *** Update File: path with optional *** Move to: path then @@ hunks with exact space-prefixed context, -old and +new lines.',
      parameters: { type: 'object', properties: { patch: { type: 'string' } }, required: ['patch'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create or overwrite a UTF-8 file inside the workspace.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
] as const;

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: readonly { id: string; type: 'function'; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

interface OpenRouterResponse {
  id?: string;
  model?: string;
  choices?: readonly {
    finish_reason?: string | null;
    error?: unknown;
    message?: {
      content?: string | null;
      tool_calls?: readonly { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    };
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    cost?: number;
  };
}

type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type ToolResult = { ok: boolean; error?: string; [key: string]: unknown };
type WorkspaceEdit = { path: string; before: string | null; after: string | null };
type Diagnostic = { path: string; line: number; column: number; code: number; message: string };

const workspaceHost = () => import(/* @vite-ignore */ new URL('../../packages/workspace-host/src/edit-precheck.mjs', import.meta.url).href);
const mutates = (name: string) => name === 'edit_file' || name === 'write_file' || name === 'apply_patch';

/**
 * Reads an OpenRouter SSE stream into the same shape as a non-streamed response.
 * Text pieces go to `onDelta` as they arrive; `onChunk` fires on every line so callers can reset an idle timer.
 */
export async function readOpenRouterStream(
  stream: ReadableStream<Uint8Array>,
  onDelta: (text: string) => void,
  onChunk: () => void = () => {},
): Promise<OpenRouterResponse> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let id: string | undefined;
  let usage: OpenRouterResponse['usage'];
  let sawChoice = false;
  let finished = false;
  let finishReason: string | null | undefined;
  const calls: ToolCall[] = [];

  const handle = (line: string): void => {
    if (!line.startsWith('data:')) return; // SSE comments such as ": OPENROUTER PROCESSING"
    const data = line.slice(5).trim();
    if (data === '[DONE]') { finished = true; return; }
    if (!data) return;
    if (finished) throw new Error('OpenRouter sent data after the end of its stream.');
    let chunk: {
      id?: string;
      error?: { message?: string };
      usage?: OpenRouterResponse['usage'];
      choices?: { finish_reason?: string | null; error?: unknown; delta?: { content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
    };
    try { chunk = JSON.parse(data); } catch { throw new Error('Malformed OpenRouter stream event.'); }
    if (chunk.choices?.some(c => c.error || (c.finish_reason && !['stop', 'tool_calls'].includes(c.finish_reason)))) {
      throw new Error('OpenRouter stream ended without a complete answer.');
    }
    if (chunk.error) throw new Error(`OpenRouter stream error: ${chunk.error.message ?? 'unknown'}`);
    if (chunk.id) id = chunk.id;
    if (chunk.usage) usage = chunk.usage;
    if (chunk.choices?.[0]?.finish_reason) finishReason = chunk.choices[0].finish_reason;
    const delta = chunk.choices?.[0]?.delta;
    if (chunk.choices?.length) sawChoice = true;
    if (!delta) return;
    if (delta.content) {
      content += delta.content;
      onDelta(delta.content);
    }
    for (const piece of delta.tool_calls ?? []) {
      const i = piece.index ?? calls.length;
      if (!Number.isSafeInteger(i) || i < 0 || i >= MAX_BATCH_TOOLS)
        throw new Error('OpenRouter returned an invalid or oversized tool batch.');
      const call = (calls[i] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
      if (piece.id && call.id && piece.id !== call.id) throw new Error('Conflicting OpenRouter tool IDs.');
      if (piece.id) call.id = piece.id;
      if (piece.function?.name) call.function.name += piece.function.name;
      if (piece.function?.arguments) call.function.arguments += piece.function.arguments;
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    onChunk();
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      handle(buffer.slice(0, nl).replace(/\r$/, ''));
      buffer = buffer.slice(nl + 1);
    }
  }
  handle((buffer + decoder.decode()).trim());
  if (!finished) throw new Error('Incomplete OpenRouter stream.');

  for (const call of calls) if (!call) throw new Error('Incomplete OpenRouter tool batch.');
  return {
    id,
    usage,
    choices: sawChoice ? [{ finish_reason: finishReason, message: { content, ...(calls.length ? { tool_calls: calls } : {}) } }] : [],
  };
}

export function openRouterRuntime(options: OpenRouterRuntimeOptions = {}): AgentRuntime {
  const baseUrl = (options.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
  const doFetch = options.fetchImpl ?? fetch;
  const requestedTurns = options.maxTurns ?? 12;
  const maxTurns = Number.isSafeInteger(requestedTurns) ? Math.min(requestedTurns, MAX_TURNS) : 0;

  return {
    id: 'openrouter',
    async probe(): Promise<RuntimeStatus> {
      const base = {
        id: 'openrouter',
        name: 'OpenRouter',
        vendor: 'OpenRouter',
        kind: 'acp' as const,
        governance: 'mediated' as const,
        version: 'v1',
        auth: {
          method: 'api-key-env' as const,
          detail: 'Uses your encrypted OpenRouter key in ISLX Studio (supports 300+ models including :free endpoints).',
        },
        features: {
          streaming: true,
          sessionResume: false,
          reportsUsage: true,
          reportsCost: false,
          cancel: true,
          mediatedPermissions: true,
        },
      };
      const defaultModel = options.getDefaultModel?.() ?? 'qwen/qwen3-coder:free';
      const policy = options.isDisabledByPolicy?.(defaultModel);
      if (policy?.disabled) {
        return {
          ...base,
          state: 'needs-auth',
          detail: policy.reason ?? '$0 API Lock is active — pick a `:free` OpenRouter model or unlock paid APIs.',
          models: [],
          executable: false,
        };
      }
      const key = (await options.getApiKey?.())?.trim() || null;
      if (!key) {
        return {
          ...base,
          state: 'needs-auth',
          detail: 'Add an OpenRouter API key in Smart Router (free account works for `:free` models) to run any OpenRouter model.',
          models: [],
          executable: false,
        };
      }
      return {
        ...base,
        state: 'ready',
        detail: 'Connected to OpenRouter universal catalog (Volition-mediated workspace tools).',
        models: DEFAULT_OPENROUTER_MODELS.map((m) => m.id),
        executable: true,
      };
    },

    async run(input: RunInput): Promise<RunOutcome> {
      const started = Date.now();
      const selectedModel = isValidOpenRouterModelId(input.model)
        ? input.model
        : options.getDefaultModel?.() ?? 'qwen/qwen3-coder:free';

      const policy = options.isDisabledByPolicy?.(selectedModel);
      if (policy?.disabled) {
        return {
          ok: false,
          stopReason: 'refused',
          finalMessage: null,
          usage: emptyUsage(0),
          sessionId: null,
          model: selectedModel,
          commandsObserved: [],
          error: policy.reason ?? '$0 API Lock blocked paid OpenRouter model; select a `:free` model or unlock paid APIs.',
        };
      }

      const key = (await options.getApiKey?.())?.trim() || null;
      if (!key) {
        return {
          ok: false,
          stopReason: 'error',
          finalMessage: null,
          usage: emptyUsage(0),
          sessionId: null,
          model: selectedModel,
          commandsObserved: [],
          error: 'OpenRouter API key is not configured (401 unauthorized).',
        };
      }

      const worktreeReal = realpathSync(input.worktree);
      const effort = input.reasoningEffort && ['low', 'medium', 'high'].includes(input.reasoningEffort)
        ? input.reasoningEffort
        : undefined;

      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: [
            'You are a software engineering agent running inside an isolated ISLX Studio Git worktree.',
            'Inspect files with list_files / search_files / read_file before editing. Use edit_file, write_file, or a single apply_patch for coordinated changes.',
            'Only APPLIED edits reached disk. Fix newly reported errors and re-read stale files. Report any unresolved failure.',
            'Deltas refer to an earlier full tool call. Replace deleteLines starting at firstLine (1-based) with insertLines. Each diagnostic line is one JSON record.',
            'Never read or modify .env or secret files.',
            'Request every independent read or search in one turn as parallel tool calls; group all edits to a file into one edit_file call.',
            'Write no prose on turns that call tools. Speak only when the task is done and checked, or when you need a decision from the user.',
            'Start the final reply with the outcome. Do not retell the steps, retries or dead ends.',
          ].join(' '),
        },
        { role: 'user', content: input.prompt },
      ];

      let totalInput = 0;
      let totalOutput = 0;
      let totalCached = 0;
      let totalCostUsd = 0;
      // A partial amount can never stand in for the full cost of a multi-round run.
      let attempts = 0;
      let priced = 0;
      let counted = 0;
      let cacheReported = 0;
      const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
      let finalMessage: string | null = null;
      let lastResponseId: string | null = null;

      const buildUsage = (): RunOutcome['usage'] =>
        counted || priced
          ? {
              inputTokens: counted === attempts ? totalInput : null,
              outputTokens: counted === attempts ? totalOutput : null,
              cachedTokens: cacheReported === attempts ? totalCached : null,
              costUsd: priced === attempts ? totalCostUsd : null,
              costBasis: priced === attempts ? 'provider-reported' : 'none',
              wallMs: Date.now() - started,
              reported: true,
            }
          : emptyUsage(Date.now() - started);

      const { maxUsd, maxTokens, maxWallMs, maxIdleMs = 60_000 } = input.budget;
      const stop = (stopReason: RunOutcome['stopReason'], error: string): RunOutcome => ({
        ok: false, stopReason, error, finalMessage, usage: buildUsage(), sessionId: lastResponseId,
        model: selectedModel, commandsObserved: [],
      });
      if (!Number.isFinite(maxWallMs) || maxWallMs <= 0 || !Number.isFinite(maxIdleMs) || maxIdleMs < 0)
        return stop('timeout', 'Invalid or expired time budget.');
      if (maxTurns < 1 || (maxTokens !== undefined && (!count(maxTokens) || maxTokens === 0)) ||
          (maxUsd !== undefined && (!Number.isFinite(maxUsd) || maxUsd < 0 || (maxUsd === 0 && !isFreeOpenRouterModel(selectedModel)))))
        return stop('budget', 'Invalid or exhausted OpenRouter budget.');
      if (maxUsd !== undefined && baseUrl !== 'https://openrouter.ai/api/v1')
        return stop('budget', 'Cannot enforce OpenRouter pricing on a custom endpoint.');

      // Start the project baseline while the first model request is in flight.
      // A warmup never has permission to publish edits.
      const host = workspaceHost().catch(() => null);
      // Several reads can await the initial baseline. A later read may return
      // PENDING while an earlier one is still opening an imported source.
      const warming = new Set<Promise<unknown>>();
      const trackWarmup = (task: Promise<unknown>) => {
        warming.add(task);
        const done = () => warming.delete(task);
        void task.then(done, done);
      };
      trackWarmup(host.then(api => api?.warmWorkspace(worktreeReal)));
      const active = () => !input.signal.aborted && Date.now() - started < input.budget.maxWallMs;
      const canRead = (target: string) => input.governor.authorize({ capability: 'filesystem.read', target }).allowed;
      const requireAccess = (request: GateRequest) => {
        const gate = input.governor.authorize(request);
        if (!gate.allowed) {
          input.onEvent({ type: 'denied', detail: [gate.code, request.capability, relative(worktreeReal, request.target)].join(' ') });
          throw Object.assign(new Error(`Denied by Volition (${gate.code}): ${gate.reason}`), { code: 'AUTHORITY_DENIED' });
        }
      };
      const targetFor = (path: string) => {
        const full = canonicalWorktreePath(worktreeReal, path);
        if (!full || full !== resolve(worktreeReal, path)) {
          throw Object.assign(new Error('Invalid or redirected workspace path.'), { code: 'UNSAFE_PATH' });
        }
        return full;
      };

      let delta = toolDeltas();
      const job = options.singleEdit;
      const finish = options.finishAfterEdit;
      if (finish && job) return stop('error', 'Choose one edit workflow.');
      // Keep receipts private to this run. Re-read under current authority before
      // treating any replay as a no-op, including insertions that retain their anchor.
      const digest = (text: string) => createHash('sha256').update(text).digest('hex');
      const receipts = new Map<string, { request: string; version: string; repeats: number }>();
      let confirmed = false;
      const workflow = job ? ['read_file', 'edit_file', ...(job.confirm ? ['read_file'] : [])] : [];
      let stage = 0;
      let snapshot: string | null = null;
      let applied: string | null = null;
      const finishing = () => finish && applied !== null && (!finish.confirm || confirmed);
      let proposals: { lesson: string; target: string; replacement: string; line: number; scope: string }[] = [];
      // Offer local suggestions once. A declined or rejected proposal falls
      // back to a complete read and an exact edit within the original budget.
      const recovery = finish?.recover ? finish : undefined;
      let useLibrary = !!recovery;
      const recoveryStep = () => applied !== null
        ? (finishing() ? undefined : 'read_file')
        : snapshot === null ? 'read_file' : 'edit_file';
      const toolsAtStage = () => {
        if (finishing()) return [];
        if (finish && !recovery && applied !== null) return TOOLS.filter(t => t.function.name === 'read_file');
        const scoped = job ?? recovery;
        if (!scoped) return TOOLS;
        const next = recovery ? recoveryStep() : workflow[stage];
        if (!next) return [];
        const path = { type: 'string', enum: [scoped.path] };
        const proposal = { type: 'string', enum: [...proposals.map((_, i) => String(i + 1)), 'skip'] };
        const parameters = next === 'read_file' ? { path } : proposals.length ? { path, proposal } :
          { path, target: { type: 'string' }, replacement: { type: 'string' } };
        return [{ type: 'function', function: {
          name: next,
          description: next === 'read_file' ? 'Read the requested file.' : proposals.length ?
            'Choose a numbered change matching the request. Use skip if none solves it.' :
            'Replace one unique exact substring in the file.',
          parameters: { type: 'object', properties: parameters, required: Object.keys(parameters), additionalProperties: false },
        } }];
      };
      const executeTool = async (name: string, rawArgs: string, paths: Set<string>, id: string): Promise<ToolResult> => {
        let args: Record<string, unknown>;
        try { args = JSON.parse(rawArgs || '{}'); }
        catch { return { ok: false, error: 'Invalid JSON tool arguments.' }; }
        if (!args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, error: 'Expected tool arguments.' };
        if (recovery && name !== recoveryStep())
          return { ok: false, code: 'EDIT_SCOPE', error: 'Unexpected recovery step.' };
        if (finish && (args.path !== finish.path || (name !== 'read_file' && name !== 'edit_file') ||
            (applied !== null && name !== 'read_file')))
          return { ok: false, code: 'EDIT_SCOPE', error: 'Unexpected operation for scoped edit.' };
        if (job && (name !== workflow[stage] || args.path !== job.path))
          return { ok: false, error: 'Unexpected single-edit operation or file.' };

        const api = await host;
        if (!api) return { ok: false, error: 'Workspace checks unavailable.' };
        if (!active()) return { ok: false, error: 'Task stopped.' };
        const read = (path: string): string | null => {
          requireAccess({ capability: 'filesystem.read', target: targetFor(path) });
          return api.readEditText(worktreeReal, path);
        };

        if (name === 'list_files' || name === 'search_files') {
          const dir = typeof args.directory === 'string' && args.directory ? args.directory : '.';
          const target = targetFor(dir);
          requireAccess({ capability: 'filesystem.read', target });
          if (name === 'list_files') {
            input.onEvent({ type: 'tool', name, detail: dir });
            return { ok: true, files: listWorktreeFiles(worktreeReal, target, canRead) };
          }

          const query = typeof args.query === 'string' ? args.query.slice(0, 200) : '';
          if (!query) return { ok: false, error: 'Provide a non-empty query.' };
          const matches: { path: string; line: number; text: string }[] = [];
          for (const rel of listWorktreeFiles(worktreeReal, target, canRead, 120)) {
            if (matches.length >= 40) break;
            try {
              if (lstatSync(targetFor(rel)).size > MAX_READ_BYTES) continue;
              const lines = api.readEditText(worktreeReal, rel)?.split('\n') ?? [];
              for (let i = 0; i < lines.length && matches.length < 40; i++) {
                if (lines[i].includes(query)) matches.push({ path: rel, line: i + 1, text: lines[i].slice(0, 200) });
              }
            } catch { /* Skip unsafe, unreadable or non-text entries. */ }
          }
          input.onEvent({ type: 'tool', name, detail: `${query} (${matches.length} hits)` });
          return { ok: true, matches };
        }

        const path = typeof args.path === 'string' ? args.path : '';
        if (name === 'read_file') {
          const content = read(path);
          if (content === null) return { ok: false, error: `File not found: ${path}` };
          if (finish && applied === null) snapshot = content;
          if (finish && applied !== null) {
            if (content !== applied) return { ok: false, code: 'EDIT_SCOPE', error: 'File changed after edit.' };
            confirmed = true;
          }
          if ((job || recovery) && content.length > MAX_READ_BYTES) return { ok: false, error: 'Single edit requires a complete read.' };
          if (job && stage && content !== applied) return { ok: false, error: 'File changed after edit.' };
          if (/\.[cm]?[jt]sx?$/i.test(path)) trackWarmup(api.warmWorkspace(worktreeReal, [path]));
          input.onEvent({ type: 'tool', name, detail: path });
          // The initial suggestion view has no full-file delta base. Once
          // exact readback succeeds, send only the confirmed changed lines.
          if (recovery?.incremental && confirmed && snapshot !== null) {
            const change = lineChange(snapshot, content);
            const receipt = { ok: true, path, confirmed: true, partial: true, change };
            if (JSON.stringify(receipt).length < content.length) return receipt;
          }
          if ((job && !stage) || (useLibrary && applied === null)) {
            snapshot = content;
            useLibrary = false;
            if (job?.library !== false) proposals = api.repairChoices(path, content, input.prompt, worktreeReal);
            if (proposals.length) return { ok: true, path, partial: true,
              proposals: proposals.map((p, i) => ({ proposal: String(i + 1), ...p })) };
          }
          if (content.length > MAX_READ_BYTES)
            return { ok: true, path, content: content.slice(0, MAX_READ_BYTES), truncated: true };
          const view = delta('file:' + path, id, content, args.full === true || (!!recovery && applied === null));
          return view === content ? { ok: true, path, content } : { ok: true, path, contentDelta: JSON.parse(view) };
        }

        if (!mutates(name)) return { ok: false, error: `Unknown tool "${name}".` };
        let edits: WorkspaceEdit[];
        let request: string | undefined;
        const summary: Record<string, unknown> = {};
        if (name === 'apply_patch') {
          if (typeof args.patch !== 'string' || Buffer.byteLength(args.patch) > MAX_WRITE_BYTES) {
            return { ok: false, error: 'Expected a text patch within the write limit.' };
          }
          edits = api.parseWorkspacePatch(args.patch, read);
          summary.paths = edits.map(edit => edit.path);
        } else {
          const before = read(path);
          summary.path = path;
          if (name === 'edit_file') {
            if (before === null) return { ok: false, error: `File not found: ${path}` };
            if ((job || (finish && snapshot !== null)) && before !== snapshot) return { ok: false, error: 'File changed after reading.' };
            const selected = proposals.find((_, i) => args.proposal === String(i + 1));
            if (recovery && proposals.length && args.proposal === 'skip') {
              proposals = [];
              snapshot = null;
              return { ok: true, status: 'SKIPPED', changed: false, next: 'Read the full file and propose an exact edit.' };
            }
            if ((job || recovery) && proposals.length && !selected) return { ok: false, error: 'No matching repair selected.' };
            const changes = job || recovery ? [selected ?? args] : Array.isArray(args.edits) ? args.edits : [args];
            if (!job && !finish) {
              request = digest(JSON.stringify(changes.map(change => [change?.target, change?.replacement])));
              const receipt = receipts.get(path);
              if (receipt && receipt.request === request && receipt.version === digest(before)) {
                if (++receipt.repeats > 1)
                  return { ok: false, code: 'REPEAT_LIMIT', error: 'Repeated identical edit without progress.' };
                return { ok: true, path, status: 'ALREADY_APPLIED', changed: false };
              }
            }
            const after = applyEdits(before, changes);
            if ((job || finish) && after === before) return { ok: false, error: 'Edit would not change the file.' };
            if (selected) summary.lesson = selected.lesson;
            if (typeof after !== 'string') {
              // Only a well-formed replacement with a stale or ambiguous anchor is repairable.
              if (changes.length && changes.every(change => typeof change?.target === 'string' && change.target &&
                  typeof change.replacement === 'string')) {
                paths.add(targetFor(path));
                return { ok: false, status: 'STALE', code: 'STALE', error: after.error };
              }
              return { ok: false, error: after.error };
            }
            edits = [{ path, before, after }];
            summary.edits = changes.length;
          } else {
            if (typeof args.content !== 'string') return { ok: false, error: 'Expected text content.' };
            edits = [{ path, before, after: args.content }];
          }
        }

        if (edits.some(edit => edit.after !== null && Buffer.byteLength(edit.after) > MAX_WRITE_BYTES)) {
          return { ok: false, error: 'Edited file exceeds maximum size.' };
        }
        const authorizeEdits = (recheck: boolean) => {
          for (const edit of edits) {
            const target = targetFor(edit.path);
            if (recheck) requireAccess({ capability: 'filesystem.read', target });
            requireAccess(edit.after === null
              ? { capability: 'filesystem.delete', target }
              : { capability: 'filesystem.write', target, content: edit.after });
          }
          return active();
        };
        if (!authorizeEdits(false)) return { ok: false, error: 'Task stopped.' };
        // Parsing can visit some paths before it fails. Only a complete, authorized
        // proposal has repair targets. No-op writes cannot discharge a failure.
        for (const edit of edits) if (edit.before !== edit.after) paths.add(targetFor(edit.path));
        const apply = () => api.applyWorkspaceEdits({
          workspaceRoot: worktreeReal, edits, signal: input.signal, checkAuthority: () => authorizeEdits(true),
        });
        // Worker warmup is not a model repair. Poll only the same transaction,
        // with the original file versions and fresh permissions on each check.
        let result = await apply();
        for (let poll = 0; result.status === 'PENDING' && poll < MAX_PENDING_POLLS && active(); poll++) {
          const left = maxWallMs - (Date.now() - started);
          if (poll === 0 && warming.size && result.code === 'DIAGNOSTICS_PENDING') {
            if (!(await waitForWarmup(warming, input.signal, Math.min(maxIdleMs || left, left)))) {
              return { ok: false, code: 'WARMUP_TIMEOUT', error: 'Workspace diagnostics did not finish warming up.' };
            }
          } else {
            await wait(Math.min(75, left), undefined, { signal: input.signal });
          }
          if (!active() || !authorizeEdits(true)) return { ok: false, error: 'Task stopped.' };
          result = await apply();
        }
        const { status, code } = result;
        if (!result.ok || status !== 'APPLIED') {
          const diagnostics: Diagnostic[] = [];
          for (const item of result.diagnostics as Diagnostic[]) {
            const target = canonicalWorktreePath(worktreeReal, item.path);
            if (!target || !canRead(target)) continue;
            const { path, line, column, code, message } = item;
            diagnostics.push({ path, line, column, code, message: message.slice(0, 280) });
            if (diagnostics.length === 5) break;
          }
          const failure = { ok: false, status, code, error: result.reason };
          if (!diagnostics.length) return failure;
          const lines = diagnostics.map(item => JSON.stringify(item)).join('\n');
          const view = delta('diagnostics:' + JSON.stringify([...paths].sort()), id, lines);
          return view === lines ? { ...failure, diagnostics } : { ...failure, diagnosticsDelta: JSON.parse(view) };
        }

        input.onEvent({ type: 'tool', name, detail: edits.map(edit => edit.path).join(', ').slice(0, 320) });
        for (const edit of edits) {
          if (edit.before === edit.after) continue;
          receipts.delete(edit.path);
          if (request && edit.after !== null)
            receipts.set(edit.path, { request, version: digest(edit.after), repeats: 0 });
        }
        if (job || finish) applied = edits[0].after;
        return { ok: true, ...summary, status, language: result.language, contracts: result.contracts, functionalCorrectness: result.functionalCorrectness };
      };

      // A multi-file failure requires one coordinated repair covering every
      // affected file. Adding other targets never buys more retries.
      let unresolved: { paths: string[]; error: string }[] = [];
      const failures = new Map<string, number>();
      let toolCount = 0;
      const earlierIds = new Set<string>();
      let lastToolError: string | undefined;
      for (let turn = 0; turn < maxTurns; turn++) {
        if (input.signal.aborted) {
          return { ok: false, stopReason: 'cancelled', finalMessage, usage: buildUsage(), sessionId: lastResponseId, model: selectedModel, commandsObserved: [] };
        }
        const elapsed = Date.now() - started;
        if (elapsed >= input.budget.maxWallMs) {
          return { ok: false, stopReason: 'timeout', finalMessage, usage: buildUsage(), sessionId: lastResponseId, model: selectedModel, commandsObserved: [], error: `OpenRouter timed out after ${input.budget.maxWallMs}ms` };
        }

        // Reserve uncached input again each round, including tool schemas/results.
        // UTF-8 bytes are a conservative estimate, not provider-reported tokens.
        const bounded = maxTokens !== undefined || maxUsd !== undefined;
        const tools = toolsAtStage();
        const toolChoice = (job || recovery) && tools.length ? { tool_choice: { type: 'function', function: { name: tools[0].function.name } } } : {};
        const promptReserve = bounded ? Buffer.byteLength(JSON.stringify({ messages, tools, ...toolChoice })) : 0;
        const outputLimit = maxTokens === undefined ? 4096 : maxTokens - totalInput - totalOutput - promptReserve;
        if (outputLimit < 1 || (maxUsd !== undefined && attempts && totalCostUsd >= maxUsd && maxUsd !== 0))
          return stop('budget', 'Insufficient budget for another OpenRouter call.');
        // OpenRouter max_price uses USD per million tokens. Exclude per-request
        // charges. Do not rely on previous cache discounts or a model suffix.
        const price = maxUsd === undefined ? null : isFreeOpenRouterModel(selectedModel) ? 0
          : Math.floor((maxUsd - totalCostUsd) * 1e12 / (promptReserve + outputLimit)) / 1e6;
        if (price !== null && !Number.isFinite(price)) return stop('budget', 'Invalid price ceiling.');
        const requestBody = JSON.stringify({
          model: selectedModel,
          messages,
          ...(tools.length ? { tools, ...toolChoice } : {}),
          stream: true,
          stream_options: { include_usage: true },
          ...(bounded ? { max_tokens: outputLimit } : {}),
          ...(price !== null ? { provider: { max_price: { prompt: price, completion: price, request: 0 } } } : {}),
          ...(effort ? { reasoning: { effort } } : {}),
        });
        if (!active()) return stop(input.signal.aborted ? 'cancelled' : 'timeout', 'OpenRouter stopped before dispatch.');

        const ctl = new AbortController();
        const onAbort = () => ctl.abort();
        input.signal.addEventListener('abort', onAbort, { once: true });
        // Idle timeout: re-armed on every streamed chunk, so long but live answers are not cut off.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const armIdle = () => {
          clearTimeout(timer);
          const left = input.budget.maxWallMs - (Date.now() - started);
          timer = setTimeout(() => ctl.abort(), Math.max(0, Math.min(2_147_483_647, maxIdleMs || left, left)));
        };
        armIdle();

        let response: Response;
        let body: OpenRouterResponse;
        try {
          attempts++;
          response = await doFetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            redirect: 'error',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${key}`,
              'http-referer': 'https://islx.dev',
              'x-title': 'ISLX Studio',
            },
            body: requestBody,
            signal: ctl.signal,
          });

          if (input.signal.aborted) return stop('cancelled', 'OpenRouter call cancelled.');
          if (ctl.signal.aborted || !active()) return stop('timeout', 'OpenRouter call timed out.');
          if (!response.ok) {
            let errBody = '';
            try { errBody = (await response.text()).slice(0, 320); } catch { errBody = ''; }
            return {
              ok: false,
              stopReason: response.status === 402 ? 'budget' : 'error',
              finalMessage,
              usage: buildUsage(),
              sessionId: lastResponseId,
              model: selectedModel,
              commandsObserved: [],
              error: `OpenRouter HTTP ${response.status}: ${errBody || response.statusText}`,
            };
          }

          const streamed = response.body && (response.headers.get('content-type') ?? '').includes('text/event-stream');
          if (streamed) {
            body = await readOpenRouterStream(response.body!, (text) => input.onEvent({ type: 'delta', text }), armIdle);
          } else {
            try { body = (await response.json()) as OpenRouterResponse; }
            catch (err) {
              if (ctl.signal.aborted || !active()) throw err;
              return stop('error', 'OpenRouter returned invalid JSON.');
            }
          }
        } catch (err) {
          if (input.signal.aborted) {
            return { ok: false, stopReason: 'cancelled', finalMessage, usage: buildUsage(), sessionId: lastResponseId, model: selectedModel, commandsObserved: [] };
          }
          if (ctl.signal.aborted || !active()) return stop('timeout', 'OpenRouter call timed out.');
          return { ok: false, stopReason: 'error', finalMessage, usage: buildUsage(), sessionId: lastResponseId, model: selectedModel, commandsObserved: [], error: `OpenRouter network failure: ${(err as Error).message}` };
        } finally {
          clearTimeout(timer);
          input.signal.removeEventListener('abort', onAbort);
        }

        if (input.signal.aborted) return stop('cancelled', 'OpenRouter call cancelled.');
        if (ctl.signal.aborted || !active()) return stop('timeout', 'OpenRouter call timed out.');
        if (body?.id) lastResponseId = body.id;
        const usage = body?.usage;
        const prompt = usage?.prompt_tokens;
        const completion = usage?.completion_tokens;
        const cached = usage?.prompt_tokens_details?.cached_tokens;
        if (count(prompt) && count(completion) && count(totalInput + totalOutput + prompt + completion)) {
          counted++;
          totalInput += prompt;
          totalOutput += completion;
          if (count(cached) && cached <= prompt) {
            cacheReported++;
            totalCached += cached;
          }
        }
        if (typeof usage?.cost === 'number' && Number.isFinite(totalCostUsd + usage.cost) && usage.cost >= 0) {
          priced++;
          totalCostUsd += usage.cost;
        }
        if (maxUsd !== undefined && (priced !== attempts || totalCostUsd > maxUsd))
          return stop('budget', 'OpenRouter cost is unknown or exceeds the authorized limit.');
        if (maxTokens !== undefined && (counted !== attempts || totalInput + totalOutput > maxTokens))
          return stop('budget', 'OpenRouter token count is unknown or exceeds the authorized limit.');

        const choice = body?.choices?.[0];
        if (choice?.error || (choice?.finish_reason && !['stop', 'tool_calls'].includes(choice.finish_reason)))
          return stop('error', 'OpenRouter returned an incomplete answer.');
        const msg = choice?.message;
        if (!msg) {
          return { ok: false, stopReason: 'error', finalMessage, usage: buildUsage(), sessionId: lastResponseId, model: selectedModel, commandsObserved: [], error: 'OpenRouter returned no completion choices.' };
        }

        const toolCalls = msg.tool_calls ?? [];
        if (finish && (toolCalls.length > 1 || (finishing() ? toolCalls.length !== 0 : !toolCalls.length)))
          return stop('error', 'Incomplete or unexpected scoped edit sequence.');
        if (job && toolCalls.length !== (stage < workflow.length ? 1 : 0))
          return stop('error', 'Unexpected number of calls for single edit.');
        if (!Array.isArray(toolCalls) || (choice.finish_reason === 'tool_calls' && !toolCalls.length))
          return stop('error', 'OpenRouter returned an invalid tool batch.');
        if (toolCalls.length > MAX_BATCH_TOOLS || toolCount + toolCalls.length > MAX_RUN_TOOLS)
          return stop('budget', 'OpenRouter exceeded the tool call budget.');
        const ids = new Set<string>();
        for (const call of toolCalls) {
          if (typeof call?.id !== 'string' || !call.id.trim() || ids.has(call.id) || call.type !== 'function' ||
              !TOOLS.some(t => t.function.name === call.function?.name) || typeof call.function?.arguments !== 'string')
            return stop('error', 'OpenRouter returned a malformed or duplicate tool call.');
          // Some providers start numbering at zero on every round. Keep
          // accepting those responses but never create ambiguous references.
          if (earlierIds.has(call.id)) delta = (_key, _id, text) => text;
          ids.add(call.id);
          earlierIds.add(call.id);
        }
        toolCount += toolCalls.length;
        const text = typeof msg.content === 'string' && msg.content.trim() ? msg.content.trim() : null;
        if (!toolCalls.length && unresolved.length) return stop('error', unresolved[0].error);
        if (!toolCalls.length && (finish || job) && applied !== null) {
          const path = (finish ?? job)!.path;
          try {
            requireAccess({ capability: 'filesystem.read', target: targetFor(path) });
            if ((await host)?.readEditText(worktreeReal, path) !== applied)
              return stop('error', 'File changed after edit.');
          } catch {
            return stop('error', 'Cannot verify final file.');
          }
          if (!active()) return stop(input.signal.aborted ? 'cancelled' : 'timeout', 'Stopped during readback.');
        }
        if (text) {
          finalMessage = text;
          input.onEvent({ type: 'message', text });
        }

        if (!toolCalls.length) {
          if (!text) return stop('error', 'OpenRouter returned an empty answer.');
          return {
            ok: true,
            stopReason: 'completed',
            finalMessage,
            usage: buildUsage(),
            sessionId: lastResponseId,
            model: selectedModel,
            commandsObserved: [],
          };
        }

        messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: toolCalls });
        for (const call of toolCalls) {
          const { name, arguments: args } = call.function;
          const paths = new Set<string>();
          let result: ToolResult;
          try {
            result = await executeTool(name, args, paths, call.id);
          } catch (cause) {
            const error = cause as NodeJS.ErrnoException;
            const safe = error.code && !error.syscall;
            result = { ok: false, code: error.code, error: safe ? error.message.slice(0, 400) : 'Workspace tool failed.' };
          }
          if (!active()) {
            return {
              ok: false, stopReason: input.signal.aborted ? 'cancelled' : 'timeout',
              finalMessage, usage: buildUsage(), sessionId: lastResponseId, model: selectedModel, commandsObserved: [],
            };
          }
          lastToolError = result.ok ? undefined : result.error || `${name} failed.`;
          if (job) {
            if (lastToolError) return stop('error', lastToolError);
            stage++;
          }
          if (result.code === 'REPEAT_LIMIT') return stop('budget', lastToolError!);
          if (result.code === 'EDIT_SCOPE' || (finish && !result.ok && name === 'read_file')) return stop('error', lastToolError!);
          if (result.code === 'WARMUP_TIMEOUT') return stop('timeout', lastToolError ?? 'Workspace warmup timed out.');
          if (result.code === 'AUTHORITY_DENIED' || result.code === 'UNSAFE_PATH')
            return stop('error', lastToolError ?? 'Workspace access denied.');
          if (mutates(name)) {
            if (lastToolError) {
              if (!paths.size || (result.status !== 'REJECTED' && result.status !== 'STALE'))
                return stop('error', lastToolError);
              for (const path of paths) {
                const count = (failures.get(path) ?? 0) + 1;
                failures.set(path, count);
                if (count >= MAX_EDIT_FAILURES) return stop('budget', `Edit repair limit reached. ${lastToolError}`);
              }
              if (recovery) {
                proposals = [];
                snapshot = null;
              }
              unresolved.push({ paths: [...paths], error: lastToolError });
            } else {
              unresolved = unresolved.filter(failure => !failure.paths.every(path => paths.has(path)));
            }
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
      }

      return {
        ok: false,
        stopReason: 'budget',
        finalMessage,
        error: unresolved[0]?.error ?? lastToolError ?? 'OpenRouter exhausted its tool turns before completion.',
        usage: buildUsage(),
        sessionId: lastResponseId,
        model: selectedModel,
        commandsObserved: [],
      };
    },
  };
}
