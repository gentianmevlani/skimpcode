import { expect, it } from 'vitest';
import { hostedTools } from '../electron/hosted-tools';
import { toolDeltas } from '../shared/tool-delta';

const tools = [
  'resolve',
  'execute',
  'browser',
  'app',
  'computer',
  'vibecheck_audit',
  'exo_skill_run',
  'create',
  'multimodal_witness',
].map((name) => ({
  type: 'function' as const,
  function: { name: 'islx_' + name, parameters: { type: 'object' } },
}));
it('loads UI and audit tools early, avoids dead ends and keeps discovery scoped to one turn', () => {
  const names = (request: string) =>
    hostedTools(tools, request)
      .list(false)
      .map((t) => t.function.name);
  expect(names('review the responsive UI')).toEqual(
    expect.arrayContaining(['islx_browser', 'islx_app', 'islx_vibecheck_audit', 'islx_exo_skill_run']),
  );
  expect(names('end-to-end')).toHaveLength(tools.length);
  const catalog = hostedTools(tools, 'write a parser');
  expect(catalog.list(false)).toHaveLength(3);
  for (const bad of [null, [], ['islx_resolve'], ['islx_create', 'islx_create'], ['islx_crystallize_js']])
    expect(catalog.validate(bad)).toBe(false);
  expect(catalog.validate(['islx_create'])).toBe(true);
  catalog.load(['islx_create']);
  expect(catalog.list(false)).toHaveLength(4);
  expect(catalog.list(true)).toEqual(tools);
  expect(names('write a parser')).not.toContain('islx_create');
  expect(hostedTools(tools.slice(0, 3), 'write a parser').list(false)).toEqual(tools.slice(0, 3));
});

it('reconstructs every delta against a full same-turn original, including UTF-8 and final newlines', () => {
  const delta = toolDeltas();
  const text = Array.from({ length: 120 }, (_, i) => 'const sample' + i + ' = "λ";\r\n').join('');
  expect(delta('src', 'a', text)).toBe(text);
  const changed = [
    text.slice(0, -1),
    text.replace('sample14', '改'),
    text + 'appended',
    'header\n' + text,
    text.replace('const sample9 = "λ";\r\n', ''),
  ];
  for (const [i, value] of changed.entries()) {
    const compact = delta('src', 'change' + i, value);
    expect(compact.length).toBeLessThan(value.length / 10);
    const d = JSON.parse(compact);
    expect(d.baseToolCall).toBe('a');
    const lines = text.split('\n');
    lines.splice(d.firstLine - 1, d.deleteLines, ...d.insertLines);
    expect(lines.join('\n')).toBe(value);
  }
  expect(delta('other', 'b', text)).toBe(text);
  expect(delta('src', 'c', text, true)).toBe(text);
  expect(JSON.parse(delta('src', 'd', text))).toEqual({ unchangedFromToolCall: 'c' });
  expect(toolDeltas()('src', 'e', text)).toBe(text);
});
