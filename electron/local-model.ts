const OLLAMA = 'http://127.0.0.1:11434';

/**
 * A model Ollama serves on this Mac that can use tools, for the Ollama agent: the one named, or the first.
 * Null when there is none or Ollama is not running. Agent SKIM1.0 never uses it (electron/skim-logins.ts).
 */
export async function localModel(name: string | null = null, load: typeof fetch = fetch) {
  try {
    const res = await load(`${OLLAMA}/api/tags`, { redirect: 'error', signal: AbortSignal.timeout(1500) });
    const rows: unknown = res.ok ? ((await res.json()) as { models?: unknown }).models : null;
    if (!Array.isArray(rows)) return null;
    // Remote models would leave this Mac, so they need the user's own choice.
    const model = rows.find((m) => typeof m?.name === 'string' && (!name || m.name === name)
      && m.capabilities?.includes?.('tools') && !m.remote_model && !m.remote_host);
    return model
      ? { kind: 'openai-compatible' as const, label: `Ollama · ${model.name}`, modelId: model.name as string, endpoint: `${OLLAMA}/v1/chat/completions`, contextWindow: 32_768 }
      : null;
  } catch {
    return null; // Ollama is not running
  }
}
