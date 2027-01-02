// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { toolPreview } from '../shared/tool-preview';
import type { TurnStepTraceItem } from '../src/workspace-product/workspaceClient';
import { PlanChecklist, StepList, diffStats, groupSteps, latestPlan } from '../src/workspace-product/v4/turn-timeline';

const step = (id: string, label: string, extra: Partial<TurnStepTraceItem> = {}): TurnStepTraceItem => ({
  id, kind: 'tool', label, detail: 'Completed', ok: true, ...extra,
});

async function render(node: React.ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  return { host, done: async () => { await act(() => root.render(null)); host.remove(); vi.unstubAllGlobals(); } };
}

it('builds a trimmed diff for Claude Edit, MultiEdit, edit_file and Write', () => {
  expect(toolPreview('Edit', { old_string: 'a\nb\nc', new_string: 'a\nB\nc' }).diff).toBe('-b\n+B');
  expect(toolPreview('MultiEdit', { edits: [{ old_string: 'x', new_string: 'y' }, { old_string: 'p', new_string: 'q' }] }).diff).toBe('-x\n+y\n@\n-p\n+q');
  expect(toolPreview('edit_file', { edits: [{ target: 'one', replacement: 'two' }] }).diff).toBe('-one\n+two');
  expect(toolPreview('Write', { content: 'l1\nl2' }).diff).toBe('+l1\n+l2');
  expect(toolPreview('Bash', { command: 'ls' })).toEqual({});
});

it('keeps the newest code in view while a long file is written, and still counts every line', () => {
  const content = Array.from({ length: 800 }, (_, i) => `line ${i + 1}`).join('\n');
  const live = toolPreview('Write', { content }, true).diff!;
  expect(live.split('\n').at(-1)).toBe('+line 800');
  expect(live.split('\n').length).toBeLessThanOrEqual(241);
  expect(diffStats(live)).toEqual({ added: 800, removed: 0 });
  const edit = toolPreview('Edit', { old_string: 'a\nb', new_string: content }, true).diff!;
  expect(edit.split('\n').at(-1)).toBe('+line 800');
  expect(diffStats(edit)).toEqual({ added: 800, removed: 2 });
  // Finished steps still start at the top.
  expect(toolPreview('Write', { content }).diff!.split('\n')[0]).toBe('+line 1');
});

it('reads a checklist from TodoWrite and Codex todo items', () => {
  expect(toolPreview('TodoWrite', { todos: [{ content: 'Read', status: 'completed' }, { content: 'Fix', status: 'in_progress' }] }).todos).toEqual([
    { text: 'Read', status: 'completed' },
    { text: 'Fix', status: 'in_progress' },
  ]);
  expect(toolPreview('update_plan', { items: [{ text: 'Ship', completed: false }] }).todos).toEqual([{ text: 'Ship', status: 'pending' }]);
});

it('groups consecutive reads and searches, keeps edits apart, drops plan steps', () => {
  const runs = groupSteps([
    step('1', 'Read(a.ts)'),
    step('2', 'Grep(foo)'),
    step('p', 'TodoWrite()', { todos: [{ text: 'x', status: 'pending' }] }),
    step('3', 'Read(b.ts)'),
    step('4', 'Edit(a.ts)', { diff: '-a\n+b' }),
    step('5', 'Read(c.ts)'),
  ]);
  expect(runs.map((r) => [r.quiet, r.steps.map((s) => s.id)])).toEqual([
    [true, ['1', '2', '3']],
    [false, ['4']],
    [true, ['5']],
  ]);
  expect(latestPlan([step('p', 'TodoWrite()', { todos: [{ text: 'x', status: 'pending' }] })])).toEqual([{ text: 'x', status: 'pending' }]);
});

it('shows live edits as an open red/green diff and quiet work as one line', async () => {
  const { host, done } = await render(
    h(StepList, {
      working: true,
      steps: [step('1', 'Read(a.ts)'), step('2', 'Grep(foo)', { detail: 'Running', ok: undefined }), step('3', 'Edit(a.ts)', { diff: '-old\n+new' })],
    }),
  );
  expect(host.querySelectorAll('[data-testid="quiet-group"]')).toHaveLength(1);
  const edit = host.querySelector('.step-edit') as HTMLDetailsElement;
  expect(edit.open).toBe(true);
  expect([...host.querySelectorAll('.diff-line')].map((l) => l.className)).toEqual(['diff-line del', 'diff-line add']);
  expect(host.querySelector('.diff-stats')?.textContent).toBe('+1 −1');
  await done();
});

it('ticks off the pinned plan', async () => {
  const { host, done } = await render(
    h(PlanChecklist, { working: false, items: [{ text: 'Read', status: 'completed' }, { text: 'Fix', status: 'pending' }] }),
  );
  expect(host.querySelector('header')?.textContent).toContain('1/2');
  expect(host.querySelectorAll('li.completed svg')).toHaveLength(1);
  await done();
});
