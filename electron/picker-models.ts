import type { DesktopProviderTurnInput, DesktopProviderTurnOutput } from './workspace-host-ipc.js';
import type { PickerModel } from '../shared/picker-models.js';



// Never accept an endpoint, filename or provider credential from the renderer.
const ports = { ollama: 11434, lmstudio: 1234, llamacpp: 8080, mlx: 8081, gpt4all: 4891 };
type Runtime = keyof typeof ports;
const origin = (runtime: Runtime) => 'http://127.0.0.1:' + ports[runtime];
const valid = (s: unknown): s is string => typeof s === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{0,159}$/.test(s)
  && !/(?:-cloud|:cloud)$|embed|rerank/i.test(s);

async function request(runtime: Runtime, path: string, signal: AbortSignal, payload?: object) {
  const res = await fetch(origin(runtime) + path, {
    redirect: 'error', signal, ...(payload && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  if (!res.ok) throw new Error('Local model unavailable. Check the server and loaded model.');
  return res.json();
}

async function runtimeModels(runtime: Runtime, signal: AbortSignal): Promise<PickerModel[]> {
  const ollama = runtime === 'ollama';
  const list = await request(runtime, ollama ? '/api/tags' : '/v1/models', signal);
  const rows = ollama ? list.models : list.data;
  if (!Array.isArray(rows)) return [];
  // A generic web app can also listen on port 8080. Require llama.cpp metadata.
  if (runtime === 'llamacpp' && !rows.some(row => row?.owned_by === 'llamacpp' || row?.owned_by === 'llama.cpp')) return [];
  return rows.flatMap(row => {
    const id = ollama ? row?.name : row?.id;
    if (!valid(id) || row.remote_model || row.remote_host || row.type === 'embedding') return [];
    return [{ provider: runtime, id, label: id }];
  });
}

const SERVING_TTL_MS = 15_000;
let servingCache: { value: PickerModel[]; at: number } | null = null;
let servingInFlight: Promise<PickerModel[]> | null = null;

export function servingModels(opts?: { readonly force?: boolean }): Promise<PickerModel[]> {
  const force = opts?.force === true;
  if (!force && servingCache && Date.now() - servingCache.at < SERVING_TTL_MS) {
    return Promise.resolve(servingCache.value);
  }
  if (!force && servingInFlight) return servingInFlight;
  const task = Promise.all((Object.keys(ports) as Runtime[]).map(runtime =>
    runtimeModels(runtime, AbortSignal.timeout(1500)).catch(() => []))).then((rows) => {
    const value = rows.flat();
    servingCache = { value, at: Date.now() };
    return value;
  }).finally(() => {
    if (servingInFlight === task) servingInFlight = null;
  });
  servingInFlight = task;
  return task;
}

export async function runPickerModel(providerId: string, modelId: string, input: DesktopProviderTurnInput): Promise<DesktopProviderTurnOutput> {
  input.signal?.throwIfAborted();
  let text: string;
  let read = 0, write = 0, prompt = 0, output = 0;
  {
    if (!Object.hasOwn(ports, providerId)) throw new Error('Unsupported runtime.');
    const runtime = providerId as Runtime;
    const signal = AbortSignal.any([AbortSignal.timeout(180000), ...(input.signal ? [input.signal] : [])]);
    const list = await runtimeModels(runtime, AbortSignal.any([signal, AbortSignal.timeout(4000)])).catch((): PickerModel[] => []);
    signal.throwIfAborted();
    if (!list.some(m => m.id === modelId)) throw new Error('Local model unavailable. Start its server and refresh the picker.');
    const messages = [{ role: 'user', content: input.prompt }];
    if (runtime === 'ollama') {
      const info = await request(runtime, '/api/show', signal, { model: modelId });
      if (info.remote_host || info.remote_model || !info.capabilities?.includes('completion')) throw new Error('Choose a local Ollama chat model.');
      const result = await request(runtime, '/api/chat', signal, { model: modelId, messages, stream: false });
      if (!result.done || result.model !== modelId) throw new Error('Unexpected Ollama reply.');
      text = result.message?.content;
      prompt = result.prompt_eval_count ?? 0;
      output = result.eval_count ?? 0;
    } else {
      const result = await request(runtime, '/v1/chat/completions', signal, { model: modelId, messages, stream: false });
      if (result.model && result.model !== modelId) throw new Error('Local server selected a different model.');
      text = result.choices?.[0]?.message?.content;
      prompt = result.usage?.prompt_tokens ?? 0;
      output = result.usage?.completion_tokens ?? 0;
    }
  }
  input.signal?.throwIfAborted();
  if (typeof text !== 'string' || !text.trim()) throw new Error('Model returned no text.');
  if (![prompt, output, read, write].every(n => Number.isSafeInteger(n) && n >= 0)) throw new Error('Invalid usage.');
  const usage = { input: prompt, output, cacheRead: read, cacheWrite: write, calls: 1,
    contextTokens: prompt + read + write, contextWindow: null, costUsd: providerId === 'skimpcode-cloud' ? null : 0 };
  input.onUsage?.(usage);
  input.onDelta?.(text);
  return { providerId, modelId, text, usage, modelInvoked: true, tokensUsed: prompt + read + write + output, cachedTokens: read };
}
