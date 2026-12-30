import { describe, expect, it } from 'vitest';
import { attention, holdOrder, type AttentionInput } from '../shared/attention';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const thread = (id: string, over: Partial<AttentionInput['threads'][number]> = {}) => ({
  conversationId: id, title: `Thread ${id}`, providerId: 'codex', archivedAt: null, isWorking: false, turns: [], ...over,
});
const failed = (id: string, minutesAgo: number, error = 'Ran out of tokens') => ({
  turnId: id, lifecycleState: 'FAILED', completedAt: at(minutesAgo), error,
});
const run = (over: Partial<AttentionInput>) => attention({
  approvals: [], threads: [], night: null, dismissed: new Set(), now: NOW, agent: (id) => (id === 'codex' ? 'Codex' : id), ...over,
});

describe('attention', () => {
  it('is empty when nothing is waiting', () => {
    expect(run({ threads: [thread('a')] })).toEqual([]);
  });

  it('puts approvals first, longest wait on top, then failures, newest on top', () => {
    const items = run({
      approvals: [
        { approvalId: 'new', title: 'Push', conversationId: 'a', createdAt: at(1) },
        { approvalId: 'old', title: 'Install', conversationId: 'b', createdAt: at(30) },
      ],
      threads: [thread('a'), thread('b'), thread('c', { turns: [failed('t1', 50)] }), thread('d', { turns: [failed('t2', 5)] })],
    });
    expect(items.map((i) => i.id)).toEqual(['approval:old', 'approval:new', 'failed:t2', 'failed:t1']);
    expect(items.map((i) => i.urgent)).toEqual([true, true, false, false]);
    expect(items[0]!.detail).toBe('Thread b, by Codex');
  });

  it('lists an approval once, even when the host reports it twice', () => {
    const a = { approvalId: 'x', title: 'Push', conversationId: 'a', createdAt: at(1) };
    expect(run({ approvals: [a, a] })).toHaveLength(1);
  });

  it('skips failures that are old, archived, retried, or running again', () => {
    expect(run({ threads: [
      thread('old', { turns: [failed('t1', 60 * 25)] }),
      thread('gone', { archivedAt: at(1), turns: [failed('t2', 5)] }),
      thread('retried', { turns: [failed('t3', 5), { turnId: 't4', lifecycleState: 'COMPLETED', completedAt: at(1), error: null }] }),
      thread('running', { isWorking: true, turns: [failed('t5', 5)] }),
    ] })).toEqual([]);
  });

  it('keeps a dismissed failure away, but never drops a waiting approval', () => {
    const items = run({
      approvals: [{ approvalId: 'x', title: 'Push', conversationId: 'a', createdAt: at(1) }],
      threads: [thread('a', { turns: [failed('t1', 5)] })],
      dismissed: new Set(['approval:x', 'failed:t1']),
    });
    expect(items).toEqual([expect.objectContaining({ id: 'approval:x', later: true })]);
  });

  it('shows only the first line of an error, cut to a readable length', () => {
    const [item] = run({ threads: [thread('a', { turns: [failed('t1', 5, `${'x'.repeat(300)}\nat stack`)] })] });
    expect(item!.detail.length).toBeLessThanOrEqual(141);
    expect(item!.detail).not.toContain('stack');
  });

  it('brings up a night that did not happen, for a day', () => {
    const trouble = (minutes: number) => ({ run: null, trouble: { at: at(minutes), title: 'Night Shift did not start', detail: 'Your Mac was asleep at 23:30.' } });
    expect(run({ night: trouble(300) })).toEqual([expect.objectContaining({ source: 'night', title: 'Night Shift did not start', detail: 'Your Mac was asleep at 23:30.' })]);
    expect(run({ night: trouble(60 * 25) })).toEqual([]);
  });

  it('brings up Night Shift tasks that need a decision', () => {
    const night = { run: { id: 'n1', startedAt: at(300), tasks: [
      { id: 'k1', title: 'Fix the deck test', status: 'needs-you', error: 'Which layout?' },
      { id: 'k2', title: 'Done one', status: 'done' },
    ] } };
    expect(run({ night })).toEqual([expect.objectContaining({ id: 'night:n1:k1', title: 'Fix the deck test', detail: 'Which layout?', target: { page: 'night' } })]);
  });
});

describe('holdOrder', () => {
  it('follows the list when nobody is on the pane', () => {
    expect(holdOrder(['a', 'b'], ['c', 'b'], false)).toEqual(['c', 'b']);
  });
  it('keeps answered cards in place, so the next button cannot slide under a second click', () => {
    expect(holdOrder(['a', 'b'], ['b'], true)).toEqual(['a', 'b']);
  });
  it('adds newcomers below while someone is on the pane, even urgent ones', () => {
    expect(holdOrder(['a', 'f'], ['new', 'a', 'f'], true)).toEqual(['a', 'f', 'new']);
  });
});
