/**
 * AI tab completion: the code at the cursor goes to the fastest model a saved key allows
 * (Cerebras, then OpenAI, then Claude Haiku) and the insertion comes back as ghost text.
 */
export interface CompleteInput { readonly path: string; readonly prefix: string; readonly suffix: string }
export interface CompleteKeys { readonly cerebras?: string | null; readonly openai?: string | null; readonly anthropic?: string | null }

const SYSTEM = 'You are a code completion engine. Given the code before and after the cursor, reply with ONLY the text to insert at the cursor: no explanation, no Markdown fences, no repeat of the code around it. Complete the current statement or a few lines at most. If nothing fits, reply with nothing.';

export function completionPrompt(input: CompleteInput): string {
  const prefix = input.prefix.slice(-4000);
  const suffix = input.suffix.slice(0, 1500);
  return `File: ${input.path}\n<before_cursor>\n${prefix}</before_cursor>\n<after_cursor>\n${suffix}\n</after_cursor>\nInsert at the cursor:`;
}

/** What the model said, made safe to drop in: fences gone, an echo of the line before the cursor gone, at most 8 lines. */
export function cleanCompletion(raw: string, prefix: string, suffix: string): string {
  let text = raw.replace(/^```[\w-]*\n?/, '').replace(/\n?```\s*$/, '');
  const lineStart = prefix.slice(prefix.lastIndexOf('\n') + 1);
  if (lineStart.trim() && text.startsWith(lineStart)) text = text.slice(lineStart.length);
  text = text.split('\n').slice(0, 8).join('\n').replace(/\s+$/, '');
  // Text the editor already has after the cursor is not offered again.
  const after = suffix.split('\n')[0]!.trim();
  if (after && text.endsWith(after)) text = text.slice(0, -after.length).replace(/\s+$/, '');
  return text;
}

export async function requestCompletion(input: CompleteInput, keys: CompleteKeys, signal?: AbortSignal): Promise<string> {
  const prompt = completionPrompt(input);
  const timeout = AbortSignal.timeout(6000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let raw = '';
  if (keys.cerebras || keys.openai) {
    const cerebras = Boolean(keys.cerebras);
    const res = await fetch(cerebras ? 'https://api.cerebras.ai/v1/chat/completions' : 'https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cerebras ? keys.cerebras : keys.openai}` },
      body: JSON.stringify({
        model: cerebras ? 'gpt-oss-120b' : 'gpt-4o-mini',
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: prompt }],
        max_tokens: cerebras ? 400 : 160, temperature: 0.1,
        ...(cerebras ? { reasoning_effort: 'low' } : {}),
      }),
      signal: sig,
    });
    if (!res.ok) throw new Error(`Completion failed (${res.status}).`);
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    raw = body.choices?.[0]?.message?.content ?? '';
  } else if (keys.anthropic) {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': keys.anthropic, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 160, system: SYSTEM, messages: [{ role: 'user', content: prompt }] }),
      signal: sig,
    });
    if (!res.ok) throw new Error(`Completion failed (${res.status}).`);
    const body = (await res.json()) as { content?: { type: string; text?: string }[] };
    raw = body.content?.find(c => c.type === 'text')?.text ?? '';
  } else {
    return '';
  }
  return cleanCompletion(raw, input.prefix, input.suffix);
}
