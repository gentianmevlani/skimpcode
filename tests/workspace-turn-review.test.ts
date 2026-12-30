// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { ReviewButton, TurnReview, receiptSummary, verifyCommands } from '../src/workspace-product/v4/turn-review';
import type { ConversationTurn, TurnReceipt, TurnReviewDetail, WorkspaceHostClient } from '../src/workspace-product/workspaceClient';

it("re-runs the agent's own checks first, then npm test", () => {
  const steps = [{ id: '1', kind: 'tool', label: 'Bash(npx vitest run src)', detail: '', ok: true, output: '3 passed' }] as const;
  expect(verifyCommands({ steps })).toEqual(['npx vitest run src', 'npm test']);
  expect(verifyCommands({ steps: [] })).toEqual(['npm test']);
});

const check = {
  command: 'npm test -- private', exitCode: 0, passed: true, durationMs: 2300,
  outputTail: 'Private details <img src="private"> 40 passed', tree: 't', matchesTurn: true, at: '', sha256: 'a'.repeat(64),
  attestation: { signatureBase64: 'example', core: { reviewHash: 'b'.repeat(64) } },
};
const review: TurnReviewDetail = {
  groups: [], files: [], after: 't', treeNow: 't', current: true, overlapped: false, receipts: [check],
};

it('reports only the process exit and snapshot status regardless of output claims', () => {
  expect(receiptSummary(check, review)).toEqual({ text: 'Exit 0 · 2.3 s', caution: false });
  expect(receiptSummary({ ...check, exitCode: 1, passed: false }, review)).toEqual({ text: 'Exit 1 · 2.3 s', caution: true });
  expect(receiptSummary({ ...check, timedOut: true }, review)).toEqual({ text: 'Timed out · 2.3 s', caution: true });
  expect(receiptSummary({ ...check, exitCode: null }, review)).toEqual({ text: 'No exit status · 2.3 s', caution: true });
});

it.each([
  [{ unverified: true }, {}, 'Unverified receipt'],
  [{ attestation: undefined }, {}, 'Unverified receipt'],
  [{ matchesTurn: false }, {}, 'Snapshot mismatch'],
  [{ tree: 'other' }, {}, 'Snapshot mismatch'],
  [{}, { current: false }, 'Files changed since this turn'],
  [{}, { treeNow: 'other' }, 'Files changed since this turn'],
  [{}, { treeNow: null }, 'Current snapshot unavailable'],
  [{}, { overlapped: true }, 'Overlapping turns'],
] as const)('distinguishes ineligible receipts %o %o', (receipt, snapshot, label) => {
  const result = receiptSummary({ ...check, ...receipt }, { ...review, ...snapshot });
  expect(result.caution).toBe(true);
  expect(result.text).toContain(label);
});

async function mount(receipts: readonly TurnReceipt[]) {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const runCommand = vi.fn();
  Object.defineProperty(window, 'islx', { value: { providerKeys: vi.fn(), runCommand }, configurable: true });
  const getTurnReview = vi.fn().mockResolvedValue({ ...review, receipts });
  const refreshFromBridge = vi.fn();
  const toast = vi.fn();
  const client = { getTurnReview, refreshFromBridge } as unknown as WorkspaceHostClient;
  const turn = {
    turnId: 'turn', completedAt: 'today', review: { after: 't', files: 1 }, receipts, steps: [],
  } as unknown as ConversationTurn;
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, 'islx');
    vi.unstubAllGlobals();
  });
  await act(async () => root.render(createElement(React.Fragment, null,
    createElement(ReviewButton, { turn, open: true, onToggle: vi.fn() }),
    createElement(TurnReview, { turn, conversationId: 'thread', client, openFile: vi.fn(), toast }),
  )));
  return { host, runCommand, getTurnReview, refreshFromBridge, toast };
}

it('reveals command output only on request and keeps it out of tooltips', async () => {
  const { host, runCommand } = await mount([check]);
  expect(host.innerHTML).not.toContain('private');
  expect(host.querySelector('.ok')).toBeNull();
  expect(host.textContent).toContain('Exit 0 does not prove the code is correct');
  const show = host.querySelector<HTMLButtonElement>('.v4-review-receipts li button')!;
  await act(async () => show.click());
  expect(show.getAttribute('aria-expanded')).toBe('true');
  expect(host.textContent).toContain(check.command);
  expect(host.textContent).toContain(check.outputTail);
  expect(host.querySelector('img, [title]')).toBeNull();
  await act(async () => show.click());
  expect(host.innerHTML).not.toContain('private');
  expect(runCommand).not.toHaveBeenCalled();
});

it('keeps checks read-only in a conversation popout', async () => {
  const query = vi.spyOn(window.location, 'search', 'get').mockReturnValue('?surface=popout');
  onTestFinished(() => query.mockRestore());
  const { host, runCommand } = await mount([check]);
  expect(host.textContent).toContain('main SkimpCode desktop window');
  expect(host.querySelector('[data-testid="verify-turn"]')).toBeNull();
  expect(runCommand).not.toHaveBeenCalled();
});

it('requests only an explicit review run and reloads host evidence after recording', async () => {
  const { host, runCommand, getTurnReview, refreshFromBridge, toast } = await mount([]);
  const run = host.querySelector<HTMLButtonElement>('[data-testid="verify-turn"]')!;
  expect(runCommand).not.toHaveBeenCalled();
  runCommand.mockResolvedValueOnce({ recorded: false, error: 'Review command cancelled.' })
    .mockResolvedValueOnce({ recorded: false, error: 'Private details' })
    .mockResolvedValueOnce({ recorded: true, output: 'Private details' });
  await act(async () => run.click());
  expect(toast).toHaveBeenCalledWith('Review command cancelled.');
  await act(async () => run.click());
  expect(JSON.stringify(toast.mock.calls)).not.toContain('Private details');
  expect(refreshFromBridge).not.toHaveBeenCalled();
  getTurnReview.mockResolvedValueOnce(review);
  await act(async () => run.click());
  expect(runCommand).toHaveBeenCalledTimes(3);
  expect(runCommand).toHaveBeenLastCalledWith('npm test', { conversationId: 'thread', turnId: 'turn' });
  expect(refreshFromBridge).toHaveBeenCalledTimes(1);
  expect(getTurnReview).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain('Exit 0 · 2.3 s');
  expect(host.innerHTML).not.toContain('Private details');
});
