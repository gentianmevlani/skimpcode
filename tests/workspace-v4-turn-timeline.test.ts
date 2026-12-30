// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { TurnStepTraceItem } from '../src/workspace-product/workspaceClient';
import { ProgressSummary, SkimmerPulseStrip, StepList, WorkingLine, foldNarration, groupSteps, segmentTurn, skimmerLayers } from '../src/workspace-product/v4/turn-timeline';
import { markdownBlocks } from '../src/workspace-product/v4/work';

const step = (id: string, at: number | undefined, extra: Partial<TurnStepTraceItem> = {}): TurnStepTraceItem => ({
  id, kind: 'tool', label: `Bash(echo ${id})`, detail: 'Completed', ok: true, at, ...extra,
});

async function render(node: React.ReactNode): Promise<{ host: HTMLElement; done: () => Promise<void> }> {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React); // this config compiles v4 JSX to React.createElement
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => { root.render(node); });
  return { host, done: async () => { await act(() => root.render(null)); host.remove(); vi.unstubAllGlobals(); } };
}

it('puts each step between the paragraphs it ran between; steps without a place go first', () => {
  const text = 'Looking.\n\nTests fail.\n\nFixed.';
  const segs = segmentTurn(text, [step('b', 10), step('old', undefined), step('c', 23), step('a', 10)]);
  expect(segs.map((s) => (s.kind === 'text' ? s.text.trim() : s.steps.map((x) => x.id).join(',')))).toEqual([
    'old', 'Looking.', 'b,a', 'Tests fail.', 'c', 'Fixed.',
  ]);
});

it('explains progress from the visible plan, status and public update only', async () => {
  const steps = [
    step('plan', 0, { todos: [{ text: 'Find the launcher', status: 'in_progress' }] }),
    step('t', 0, { label: 'Thought(hidden)', output: 'hidden' }),
    step('s', 0, { label: 'Bash(/bin/zsh -lc "rg hidden")', output: 'hidden' }),
  ];
  const { host, done } = await render(createElement(ProgressSummary, { steps, text: 'Checking the window.' }));
  try {
    expect(host.textContent).toContain('Find the launcher');
    expect(host.textContent).toContain('Checking the window.');
    expect(host.textContent).toContain('Searching files · Done');
    expect(host.textContent).not.toContain('hidden');
  } finally { await done(); }
});

it('never shows the host route decision as a step', () => {
  const steps = [step('r', 0, { kind: 'route', label: 'Route: HYBRID_EXECUTION' }), step('a', 0)];
  expect(groupSteps(steps).flatMap((r) => r.steps.map((s) => s.id))).toEqual(['a']);
});

it('never cuts a code block in two', () => {
  const text = 'Run:\n```sh\nnpm test\n```\nThen look.';
  const segs = segmentTurn(text, [step('x', text.indexOf('npm'))]);
  expect(segs[0]).toMatchObject({ kind: 'text', text: 'Run:\n```sh\nnpm test\n```' });
  expect(segs[1]).toMatchObject({ kind: 'steps' });
});

it('shows every step, its output on click, and which one is running or failed', async () => {
  const steps = [
    step('ok', 0, { output: 'all good' }),
    step('bad', 0, { ok: false, detail: 'Exit 1', output: '1 failing' }),
    step('live', 0, { detail: 'Running', ok: undefined }),
    step('t', 0, { label: 'Thought(Checking the tests first.)', output: 'Checking the tests first. Then the build.' }),
  ];
  const { host, done } = await render(createElement(StepList, { steps, working: true }));
  try {
    const rows = [...host.querySelectorAll('[data-testid="turn-step"]')];
    expect(rows.map((r) => r.className)).toEqual(['step done', 'step failed', 'step running', 'step done thought']);
    expect(rows[0]!.querySelector('pre')!.textContent).toBe('all good');
    expect(rows[1]!.querySelector('.step-meta')!.textContent).toBe('Exit 1');
    expect(rows[2]!.querySelector('details')).toBeNull();
    expect(rows[3]!.querySelector('.step-thought')!.textContent).toBe('Checking the tests first.');
  } finally {
    await done();
  }
});

it('folds a finished turn into one line that says what the agent did', async () => {
  const steps = [
    step('r1', 0, { label: 'Read(src/a.ts)', durationMs: 1200 }),
    step('r2', 0, { label: 'Read(src/b.ts)', durationMs: 800 }),
    step('b', 0, { durationMs: 9000 }),
    step('x', 0, { ok: false, detail: 'Exit 1', label: 'Bash(npm test)' }),
  ];
  const { host, done } = await render(createElement(StepList, { steps, working: false }));
  try {
    const fold = host.querySelector('[data-testid="turn-activity"]') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('.turn-activity-head')!.textContent).toBe('Worked for 11s');
    expect(fold.querySelector('.turn-activity-detail')!.textContent).toBe('read 2 files · ran 2 commands · 1 failed');
    expect(fold.querySelectorAll('[data-testid="turn-step"]').length).toBe(4);
  } finally {
    await done();
  }
});

it('calls a turn that only thought what it was', async () => {
  const { host, done } = await render(createElement(StepList, { steps: [step('t', 0, { label: 'Thought(Plan)', durationMs: 3000 })], working: false }));
  try {
    expect(host.querySelector('.turn-activity-head')!.textContent).toBe('Thought for 3s');
  } finally {
    await done();
  }
});

it('renders the markdown agents write, as text', async () => {
  const md = '## Result\nIt **works** now, see [the docs](https://example.com/d).\n- one\n- two <b>x</b>\n\n1. first';
  const { host, done } = await render(createElement(() => createElement(React.Fragment, null, markdownBlocks(md, 'k', new Set(), () => undefined))));
  try {
    expect(host.querySelector('.v4-md-h')!.textContent).toBe('Result');
    expect(host.querySelector('strong')!.textContent).toBe('works');
    expect(host.querySelector('a')!.getAttribute('href')).toBe('https://example.com/d');
    expect([...host.querySelectorAll('ul li')].map((l) => l.textContent)).toEqual(['one', 'two <b>x</b>']);
    expect(host.querySelector('ol li')!.textContent).toBe('first');
    expect(host.querySelector('b')).toBeNull();
  } finally {
    await done();
  }
});


const shape = (segs: ReturnType<typeof foldNarration>) =>
  segs.map((s) => (s.kind === 'text' ? s.text.trim() : s.steps.map((x) => x.label).join(',')));

it('folds "Let me check" lines between steps into those steps, and keeps the answer', () => {
  const text = 'Let me check the grader.\n\nNow the tests.\n\nThe grader was off by one; fixed and 12 tests pass.';
  const segs = foldNarration(segmentTurn(text, [step('a', 26), step('b', 42)]));
  expect(shape(segs)).toEqual([
    'Thought(Let me check the grader.),Bash(echo a),Thought(Now the tests.),Bash(echo b)',
    'The grader was off by one; fixed and 12 tests pass.',
  ]);
  // Folded lines read as quiet work, so they join the "Exploring…" group rather than standing alone.
  expect(groupSteps((segs[0] as { steps: TurnStepTraceItem[] }).steps)[0]!.quiet).toBe(true);
});

it('keeps real content between steps: code, lists, long paragraphs', () => {
  const code = 'Run this:\n```sh\nnpm test\n```';
  const list = '- parser.ts\n- lexer.ts';
  const long = `The failure comes from ${'the cache key '.repeat(20)}.`;
  const text = `${code}\n\n${list}\n\n${long}\n\nDone.`;
  const steps = [step('a', code.length + 1), step('b', code.length + list.length + 3), step('c', text.length - 6)];
  expect(foldNarration(segmentTurn(text, steps)).filter((s) => s.kind === 'text')).toHaveLength(4);
});

it('never folds the last paragraph, even when a step comes after it', () => {
  const text = 'All 12 tests pass.';
  const segs = foldNarration(segmentTurn(text, [step('a', 0), step('b', text.length)]));
  expect(shape(segs)).toEqual(['Bash(echo a)', 'All 12 tests pass.', 'Bash(echo b)']);
});

it.each(['Bash', 'exec_command'])('describes %s in plain language while keeping command and output inspectable', async (tool) => {
  const steps = [
    step('bad', 0, { ok: false, output: 'bad config', detail: 'Exit 1' }),
    step('test', 0, { label: `${tool}(pnpm test)`, detail: 'Running', ok: undefined }),
  ];
  const { host, done } = await render(createElement(StepList, { steps, working: true }));
  try {
    const group = host.querySelector('details')!;
    expect(group.open).toBe(false);
    expect(group.querySelector('summary')?.textContent).toContain('Running tests');
    expect(group.querySelector('summary')?.textContent).toContain('1 failed');
    expect(group.textContent).not.toContain(tool);
    expect(group.querySelector('.step.running')?.textContent).toContain('pnpm test');
    expect(group.querySelector('.step.failed pre')?.textContent).toBe('bad config');
  } finally { await done(); }
});

it('renders Skimmer instant scope pills, ISL layer cascade, and never shows model or provider names', async () => {
  const opened: string[] = [];
  const steps: TurnStepTraceItem[] = [
    step('lane', 0, { label: 'Skimmer(Claude Code)', detail: 'Deep coding lane' }),
    step('files', 0, { label: 'Skimmer · Files(src/orders/totals.mjs, test/desk.test.mjs)', detail: 'Found on this computer · 0 tokens', durationMs: 58 }),
    step('contract', 0, {
      label: 'Skimmer · Contract(app.isl)',
      detail: 'Updated 5 files · 0 tokens',
      durationMs: 420,
      output: ['db/schema.sql', 'lib/db/schema.ts', 'app/actions/cancel_order.ts', 'app/api/commands/cancel_order/route.ts', 'app/orders/[id]/page.tsx'].join('\n'),
    }),
    step('verify', 0, { label: 'Skimmer · Verify(2 files)', detail: 'Checked 2 files · targeted tests passed · 0 blocking issues', durationMs: 210 }),
  ];
  expect(skimmerLayers(steps[2]!.output!.split('\n'))).toEqual([
    { name: 'Schema', count: 2 },
    { name: 'Actions', count: 1 },
    { name: 'API', count: 1 },
    { name: 'Pages', count: 1 },
  ]);
  const { host, done } = await render(createElement(SkimmerPulseStrip, {
    steps, working: false, openFile: (p: string) => opened.push(p),
  }));
  try {
    expect(host.textContent).toContain('Located 2');
    expect(host.textContent).toContain('58 ms · 0 tok');
    expect(host.textContent).toContain('Compiled 5 files');
    expect(host.textContent).toContain('420 ms · 0 tokens');
    expect(host.textContent).toContain('Schema 2');
    expect(host.textContent).toContain('Verified');
    expect(host.textContent).toContain('210 ms · 0 tok');
    expect(host.textContent).not.toMatch(/Claude|Haiku|Sonnet|Opus|Codex|Cerebras|Antigravity/i);
    const chip = host.querySelector('.skimmer-file-chip') as HTMLButtonElement;
    await act(async () => { chip.click(); });
    expect(opened).toEqual(['src/orders/totals.mjs']);
  } finally { await done(); }
});

it('hides the ticking stopwatch during the first 6s when quietClock is enabled', async () => {
  const freshSince = new Date(Date.now() - 2000).toISOString();
  const { host, done } = await render(createElement(WorkingLine, { since: freshSince, quietClock: true }));
  try {
    expect(host.querySelector('.step-meta')).toBeNull();
  } finally { await done(); }
});

it('keeps multiple code fences intact when streamed steps land inside them', () => {
  const code = ['```js', 'one()', '```', 'Next', '```js', 'two()', '```'].join('\n');
  const parts = segmentTurn(code, [step('a', 7), step('b', 9), step('c', code.indexOf('two'))]);
  expect(parts.map(p => p.kind === 'steps' ? p.steps.map(s => s.id) : p.text)).toEqual([
    '```js\none()\n```', ['a', 'b'], '\nNext\n```js\ntwo()\n```', ['c'],
  ]);
});

it('expands file scope without claiming failed edits or interrupted checks succeeded', async () => {
  const steps = [
    step('files', 0, { label: 'Skimmer · Files(a, b, c, d, e, f)' }),
    step('edit', 0, { label: 'Edit(a)', ok: false }),
    step('verify', 0, { label: 'Skimmer · Verify(1 file)', detail: 'Running', ok: undefined }),
  ];
  const { host, done } = await render(createElement(SkimmerPulseStrip, { steps, working: false }));
  try {
    expect(host.textContent).toContain('Check stopped');
    expect(host.textContent).not.toMatch(/Verified|Verifying|edit|Ready/i);
    const more = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    expect(more.textContent).toBe('+1 more');
    await act(async () => more.click());
    expect(host.querySelectorAll('.skimmer-file-chip')).toHaveLength(6);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    await act(async () => more.click());
    expect(host.querySelectorAll('.skimmer-file-chip')).toHaveLength(5);
  } finally { await done(); }
});

it('does not invent milestones on a read-only turn', async () => {
  const { host, done } = await render(createElement(SkimmerPulseStrip, {
    steps: [step('read', 0, { label: 'Read(index.ts)' })], working: false,
  }));
  try { expect(host.textContent).toBe(''); } finally { await done(); }
});

it('formats Skimmer native tool names into clean human labels in expanded transcripts', async () => {
  const steps: TurnStepTraceItem[] = [
    step('r', 0, { label: 'read_file(src/work.tsx)' }),
    step('g', 0, { label: 'grep(pilot-access-bar)' }),
    step('f', 0, { label: 'glob(src/**/*.css)' }),
    step('e', 0, { label: 'edit_file(src/conversation.css)', diff: '-color: #fff;\n+color: var(--text);' }),
    step('p', 0, { label: 'update_plan(Verify dark and light themes)' }),
    step('lane', 0, { label: 'Skimmer(Claude Code)' }),
    step('v', 0, { label: 'Skimmer · Verify(2 files)' }),
    step('a', 0, { label: 'Skimmer · Local AST(answer)' }),
  ];
  const { host, done } = await render(createElement(StepList, { steps, working: false, flat: true }));
  try {
    const names = [...host.querySelectorAll('.step-name')].map((n) => n.textContent);
    expect(names).toEqual(['Read', 'Search', 'Find files', 'Edit', 'Update plan', 'Preparing route', 'Verifying edits', 'Resolving locally (0 tokens)']);
  } finally { await done(); }
});
