/**
 * Plan mode, per conversation: the agent reads and researches but changes nothing, and answers with a plan.
 * Claude Code runs in its own `plan` permission mode and Codex in a read-only sandbox, so the rule is
 * enforced by the agent, not only asked for. Lives in the main process for the app's lifetime.
 */
const planned = new Set<string>();

export const PLAN_PROTOCOL = [
  'PLAN MODE is on for this turn.',
  'Read files, search and run read-only commands as needed, but do not edit, create or delete any file and do not run commands that change state.',
  'Reply with a concrete implementation plan as a numbered list: what changes in which files, how you will verify it, and any open questions.',
  'Stop after the plan. The user will approve it before you build.',
].join(' ');

export function setPlanMode(conversationId: string, on: boolean): boolean {
  if (!conversationId) return false;
  if (on) planned.add(conversationId); else planned.delete(conversationId);
  return on;
}

export function isPlanMode(conversationId: string | null | undefined): boolean {
  return Boolean(conversationId && planned.has(conversationId));
}
