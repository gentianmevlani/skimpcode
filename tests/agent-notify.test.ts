import { describe, expect, it } from 'vitest';
import { agentNotices, backgroundNotice, discreet, together } from '../src/workspace-product/v4/agent-notify';

const chat = (id: string, isWorking: boolean, text = 'All tests pass.', state = 'COMPLETED') => ({
  conversationId: id, title: `Chat ${id}`, isWorking,
  turns: [{ turnId: `t-${id}`, assistantText: text, lifecycleState: state }],
}) as never;

describe('agentNotices', () => {
  it('reports a turn that stopped working, and only that one', () => {
    const out = agentNotices(
      { working: new Set(['a', 'b']), approvals: new Set() },
      { conversations: [chat('a', false), chat('b', true), chat('c', false)], pendingApprovals: [] },
    );
    expect(out.map(n => n.conversationId)).toEqual(['a']);
    expect(out[0]!.title).toBe('Agent finished · Chat a');
    expect(out[0]!.body).toBe('All tests pass.');
  });

  it('stays quiet when nothing has finished yet, and says each finished turn once', () => {
    const fresh = { ...(chat('a', false) as object), turns: [] } as never;
    expect(agentNotices({ working: new Set(['a']), approvals: new Set() }, { conversations: [fresh], pendingApprovals: [] })).toEqual([]);
    expect(agentNotices({ working: new Set(['a']), approvals: new Set(), told: new Set(['done:a:t-a']) },
      { conversations: [chat('a', false)], pendingApprovals: [] })).toEqual([]);
  });

  it('says a failed turn failed', () => {
    const out = agentNotices({ working: new Set(['a']), approvals: new Set() },
      { conversations: [chat('a', false, '', 'FAILED')], pendingApprovals: [] });
    expect(out[0]!.title).toMatch(/^Turn failed/);
  });

  it('reports each new approval once', () => {
    const approval = { approvalId: 'p1', taskId: 'x', conversationId: 'a', capabilityId: 'shell', operation: 'rm -rf build' } as never;
    const snap = { conversations: [chat('a', true)], pendingApprovals: [approval] };
    expect(agentNotices({ working: new Set(['a']), approvals: new Set() }, snap).map(n => n.body)).toEqual(['rm -rf build']);
    expect(agentNotices({ working: new Set(['a']), approvals: new Set(['p1']) }, snap)).toEqual([]);
  });
});

const done = (n: number) => ({ key: `d${n}`, kind: 'done' as const, conversationId: `c${n}`, title: `Agent finished · Chat ${n}`, body: 'ok' });

describe('several at once', () => {
  it('puts three or more finished turns in one notice and leaves what needs you on its own', () => {
    const failed = { ...done(9), key: 'f', kind: 'failed' as const, title: 'Turn failed · Chat 9' };
    const out = together([done(1), failed, done(2), done(3)]);
    expect(out.map((n) => n.title)).toEqual(['3 agents finished', 'Turn failed · Chat 9']);
    expect(out[0]!.body).toBe('Chat 1, Chat 2, Chat 3');
    expect(out[0]!.conversationId).toBe('');
    expect(together([done(1), done(2)])).toHaveLength(2);
  });

  it('can keep names and replies off a locked screen', () => {
    expect(discreet(done(1))).toMatchObject({ title: 'Agent finished', body: 'Open SkimpCode to see it.', conversationId: 'c1' });
  });

  it('speaks up for a background agent that ended by itself, not one the owner stopped', () => {
    const a = { id: 'x', prompt: 'Fix the footer\nand more', status: 'done', endedAt: 'now', summary: 'Footer fixed.' } as never;
    expect(backgroundNotice(a)).toMatchObject({ kind: 'done', title: 'Agent finished · Fix the footer', body: 'Footer fixed.' });
    expect(backgroundNotice({ ...(a as object), status: 'failed', error: 'No space left.' } as never)).toMatchObject({ kind: 'failed', body: 'No space left.' });
    expect(backgroundNotice({ ...(a as object), status: 'stopped' } as never)).toBeNull();
    expect(backgroundNotice({ ...(a as object), endedAt: undefined, status: 'running' } as never)).toBeNull();
  });
});
