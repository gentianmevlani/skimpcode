import { describe, expect, it } from 'vitest';
import { sessionTitle, lastSession, pickUpPrompt, wantsPickUp } from '../src/workspace-product/v4/agent-session';
import type { ConversationThread } from '../src/workspace-product/workspaceClient';

const thread = (title: string, updatedAt: string, turns: Array<[string, string]>, archivedAt: string | null = null) =>
  ({ title, updatedAt, archivedAt, branch: 'feat/x', turns: turns.map(([prompt, assistantText]) => ({ prompt, assistantText })) }) as unknown as ConversationThread;

describe('an agent picking up from the last session', () => {
  it('picks the latest thread with anything in it, never an archived or empty one', () => {
    const conversations = [
      thread('Old', '2026-12-16T10:00:00Z', [['a', 'b']]),
      thread('Landing page', '2026-12-17T20:00:00Z', [['ship the landing', 'Deployed to pages.dev']]),
      thread('Empty', '2026-12-17T23:00:00Z', []),
      thread('Archived', '2026-12-17T23:30:00Z', [['x', 'y']], '2026-12-17T23:31:00Z'),
    ];
    expect(lastSession({ conversations })?.title).toBe('Landing page');
  });

  it('carries how the last thread ended and what the owner asked into the first message', () => {
    const last = thread('Landing page', '2026-12-17T20:00:00Z', [['ship   the landing', 'Deployed to pages.dev']]);
    const prompt = pickUpPrompt(last, 'start a new session in skimpcode and pick up from the last session');
    expect(prompt).toContain('“Landing page” on branch feat/x');
    expect(prompt).toContain('Me: ship the landing\nYou: Deployed to pages.dev');
    expect(prompt).toContain('What I asked my agent: “start a new session in skimpcode');
    expect(pickUpPrompt(undefined, 'start a new session')).toContain('no earlier session');
  });
});

describe('which asks pick up the last session', () => {
  it('resumes only when asked to carry on', () => {
    expect(wantsPickUp('open a new SkimpCode session and pick up where the last one left off')).toBe(true);
    expect(sessionTitle('Pick up: Pick up: Drone')).toBe('Pick up: Drone');
    expect(wantsPickUp('build a coffee pickup page')).toBe(false);
    expect(wantsPickUp('pick-up where we left off')).toBe(true);
    expect(wantsPickUp('carry on with the last thing')).toBe(true);
    expect(wantsPickUp('open a new SkimpCode session and build a landing page for a lofi coffee shop')).toBe(false);
  });
});
