import { describe, expect, it } from 'vitest';
import { applyEdits } from './openrouter.js';

describe('applyEdits', () => {
  it('applies edits in order', () => {
    expect(applyEdits('a b c', [{ target: 'a', replacement: 'x' }, { target: 'x b', replacement: 'y' }])).toBe('y c');
  });
  it('keeps the old single-edit shape working', () => {
    expect(applyEdits('one two', [{ target: 'two', replacement: '$&2' }])).toBe('one $&2');
  });
  it('returns an error and nothing else when any edit fails', () => {
    expect(applyEdits('a b', [{ target: 'a', replacement: 'x' }, { target: 'zz', replacement: 'y' }])).toEqual({
      error: 'Edit 1: exact target was not found. Re-read the file before editing.',
    });
  });
  it('rejects ambiguous and empty targets', () => {
    expect(applyEdits('a a', [{ target: 'a', replacement: 'x' }])).toMatchObject({ error: expect.stringContaining('more than once') });
    expect(applyEdits('a', [{ target: '', replacement: 'x' }])).toMatchObject({ error: expect.stringContaining('non-empty') });
    expect(applyEdits('a', [])).toEqual({ error: 'edits must be non-empty.' });
  });
});
