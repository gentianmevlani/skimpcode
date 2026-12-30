import { lineChange } from '../packages/workspace-host/src/line-change.mjs';

// One turn only. Each delta points to a full, still-present tool message.
// Never apply deltas to the UI, verification inputs, errors or authorization checks.
export function toolDeltas() {
  const originals = new Map<string, { id: string; text: string }>();
  return (key: string, id: string, text: string, forceFull = false): string => {
    if (text.length < 256 || text.length > 100_000) return text;
    const old = originals.get(key);
    if (old && !forceFull) {
      const delta =
        old.text === text
          ? { unchangedFromToolCall: old.id }
          : { baseToolCall: old.id, ...lineChange(old.text, text) };
      const compact = JSON.stringify(delta);
      if (compact.length + 80 < text.length) return compact;
    }
    if (originals.size < 32 || old) originals.set(key, { id, text });
    return text;
  };
}
