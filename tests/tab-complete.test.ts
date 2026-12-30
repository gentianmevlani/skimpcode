import { describe, expect, it } from 'vitest';
import { cleanCompletion, completionPrompt } from '../electron/tab-complete';

describe('tab completion', () => {
  it('strips fences, an echoed line start and text already after the cursor', () => {
    expect(cleanCompletion('```ts\nreturn a + b;\n```', 'function add(a, b) {\n  ', '\n}')).toBe('return a + b;');
    expect(cleanCompletion('const total = items.length;', 'const total = ', '')).toBe('items.length;');
    expect(cleanCompletion('sum(a, b));', 'console.log(', ');')).toBe('sum(a, b)');
  });
  it('caps a long answer at 8 lines and sends bounded context', () => {
    expect(cleanCompletion(Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n'), '', '').split('\n')).toHaveLength(8);
    const p = completionPrompt({ path: 'a.ts', prefix: 'x'.repeat(10_000), suffix: 'y'.repeat(10_000) });
    expect(p.length).toBeLessThan(6000);
  });
});
