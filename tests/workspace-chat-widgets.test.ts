// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { MotionGlobalConfig } from 'motion';
import { expect, it, vi } from 'vitest';
import { hostedTools } from '../electron/hosted-tools';
import { chartToTable, markdownTable, niceTicks, parseFigure, tableToChart, toTsv } from '../src/workspace-product/v4/chat-data';
import { ChatWidget, offerChoices } from '../src/workspace-product/v4/chat-widgets';
import type { V4Ctx } from '../src/workspace-product/v4/model';

it('reads figures the way agents write them, and leaves words alone', () => {
  expect(parseFigure('1,204')?.n).toBe(1204);
  expect(parseFigure('-38%')?.n).toBe(-38);
  // One unit family: 1.4s and 210ms have to land on the same axis.
  expect(parseFigure('1.4s')!.n / parseFigure('210ms')!.n).toBeCloseTo(1400 / 210);
  for (const words of ['', '—', 'orders', '2026-12-22', 'v3.2.1']) expect(parseFigure(words)).toBeNull();
});

it('lifts a markdown table out of a reply, turns it into a chart and back', () => {
  const lines = ['Before', '| Route | p95 | Status |', '|---|---:|---|', '| `a\\|b` | 1.4s | Slow |', '| /users | 88ms | Passed |', '', 'After'];
  const found = markdownTable(lines, 1)!;
  expect(found.next).toBe(5);
  expect(found.table.rows).toHaveLength(2);
  expect(found.table.rows[0]![0]).toContain('a|b');
  const chart = tableToChart(found.table)!;
  expect(chart.series.map((s) => s.name)).toEqual(['p95']);
  expect(chartToTable(chart).rows).toHaveLength(2);
  expect(markdownTable(['a | b', 'plain text'], 0)).toBeNull();
});

it('copies cells a spreadsheet will not run, and always covers the data with ticks', () => {
  expect(toTsv({ columns: ['a'], rows: [['=1+1']] })).not.toMatch(/(^|\n|\t)=/);
  for (const [lo, hi] of [[0, 7400], [-3, 12], [0, 0.21], [5, 5]] as const) {
    const ticks = niceTicks(lo, hi);
    expect(ticks[0]).toBeLessThanOrEqual(lo);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(hi);
  }
});

it('a choice answers in its own thread, and shows the answer afterwards', async () => {
  MotionGlobalConfig.skipAnimations = true;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const sendMessage = vi.fn().mockResolvedValue(undefined);
  const ctx = { client: { sendMessage }, toast: vi.fn() } as unknown as V4Ctx;
  const raw = JSON.stringify({ type: 'choices', question: 'Which fix?', options: ['Add an index', { label: 'Cache', detail: 'Faster' }] });
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => { root.render(createElement(ChatWidget, { raw, streaming: false, ctx, conversationId: 'conv_side' })); });
    await act(async () => { (host.querySelectorAll('.cw-choice')[1] as HTMLButtonElement).click(); });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]![0]).toMatchObject({ conversationId: 'conv_side' });
    expect(sendMessage.mock.calls[0]![0].prompt).toContain('Cache');

    await act(async () => { root.render(createElement(ChatWidget, { raw, streaming: false, ctx, conversationId: 'conv_side', reply: 'Cache' })); });
    expect(host.querySelector('.cw-choice')).toBeNull();
    expect(host.querySelector('.cw-settled')?.textContent).toContain('Cache');
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('one answer, and only one, stands out as the recommended one', async () => {
  MotionGlobalConfig.skipAnimations = true;
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  const ctx = { client: { sendMessage: vi.fn() }, toast: vi.fn() } as unknown as V4Ctx;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const shown = async (options: unknown[], more = {}) => {
    const raw = JSON.stringify({ type: 'choices', question: 'Which fix?', options, ...more });
    await act(async () => { root.render(createElement(ChatWidget, { key: raw, raw, streaming: false, ctx })); });
    return [...host.querySelectorAll('.cw-choice')].map((b) => [b.querySelector('b')!.textContent, b.classList.contains('is-pick'), b.textContent!.includes('Recommended')]);
  };
  try {
    // The recommended answer comes first, whatever order the agent wrote them in.
    expect(await shown(['Add an index', { label: 'Cache', pick: true }])).toEqual([['Cache', true, true], ['Add an index', false, false]]);
    // Two marked: the first one counts. None marked: agents are told to put theirs first.
    expect(await shown([{ label: 'A', pick: true }, { label: 'B', pick: true }])).toEqual([['A', true, true], ['B', false, false]]);
    expect(await shown(['A', 'B'])).toEqual([['A', true, true], ['B', false, false]]);
    // A pick-any question may recommend several, or none.
    expect(await shown(['A', 'B'], { multi: true })).toEqual([['A', false, false], ['B', false, false]]);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
    vi.unstubAllGlobals();
  }
});

it('an offer written as plain text still gets two answers to click', () => {
  const options = (text: string) => (JSON.parse(offerChoices(text) ?? '{"options":[]}') as { options: { label: string; pick?: boolean }[] }).options;
  const two = options('Fixed the login page.\n\nWant me to add a test for it too?');
  expect(two.map((o) => o.label)).toEqual(['Yes, add a test for it too.', 'No, leave it.']);
  expect(two.filter((o) => o.pick)).toHaveLength(1);
  expect(options('Done. Would you like me to open a pull request?')).toHaveLength(2);
  expect(options(`Want me to ${'check every page and '.repeat(6)}report back?`)[0]!.label).toBe('Yes, go ahead.');
  // Not a yes-or-no offer, not at the end, or already a card: left alone.
  for (const text of ['Want me to use Postgres or SQLite?', 'Should I delete the old table?', 'Want me to stop? I went on.', 'All done.', '',
    'Want me to go on?\n```widget\n{"type":"choices","question":"Go on?","options":["Yes","No"]}\n```', '```\nWant me to go on?\n```']) expect(offerChoices(text)).toBeNull();
});

it('a request to test the app gives SKIM1.0 its test tool on the first call', () => {
  const tools = ['islx_resolve', 'islx_execute', 'islx_test_app', 'islx_create', 'islx_vibecheck_audit', 'islx_multimodal_witness']
    .map((name) => ({ type: 'function' as const, function: { name, description: '', parameters: {} } }));
  const names = (ask: string) => hostedTools(tools as never, ask).list(false).map((t) => t.function.name);
  expect(names('Fix the parser')).not.toContain('islx_test_app');
  // What the button's own test sends when something broke.
  expect(names('Fix what the app test found, at the cause, then run islx_test_app again to confirm.')).toContain('islx_test_app');
});
