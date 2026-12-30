/** Match the business bridge limit using serialized UTF-8 bytes, including escaping and optional context. */
export function businessAgentContextFits(value: unknown): boolean {
  try {
    const encoded = JSON.stringify(value);
    return typeof encoded === 'string' && new TextEncoder().encode(encoded).byteLength <= 100_000;
  } catch { return false; }
}
