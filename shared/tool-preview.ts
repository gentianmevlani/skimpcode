/**
 * What an agent's tool call is about to change, read from its input:
 * a line diff for edits and writes, the checklist for plan tools.
 * Pure and provider-agnostic, so every adapter can attach it to the step it reports.
 */

import { newestLines } from './agent-runtime/turn.mjs';

export type PlanItemStatus = 'pending' | 'in_progress' | 'completed';
export interface PlanItem {
  readonly text: string;
  readonly status: PlanItemStatus;
}
export interface ToolPreview {
  /** Lines starting with "-" (removed), "+" (added) or "@" (hunk break). */
  readonly diff?: string;
  readonly todos?: readonly PlanItem[];
}

const MAX_DIFF_LINES = 240;

const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function hunk(before: string, after: string): string[] {
  const a = before.split('\n');
  const b = after.split('\n');
  // Trim the lines both sides share at the ends, so only the change shows.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return [...a.slice(head, a.length - tail).map((l) => `-${l}`), ...b.slice(head, b.length - tail).map((l) => `+${l}`)];
}

function clip(lines: string[]): string | undefined {
  if (!lines.length) return undefined;
  if (lines.length <= MAX_DIFF_LINES) return lines.join('\n');
  return [...lines.slice(0, MAX_DIFF_LINES), `@ ${lines.length - MAX_DIFF_LINES} more lines`].join('\n');
}

function editPairs(i: Record<string, unknown>): [string, string][] {
  const list = Array.isArray(i.edits) ? (i.edits as Record<string, unknown>[]) : [i];
  const pairs: [string, string][] = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const before = str(e.old_string) ?? str(e.oldString) ?? str(e.target) ?? str(e.old_str);
    const after = str(e.new_string) ?? str(e.newString) ?? str(e.replacement) ?? str(e.new_str);
    if (before !== null && after !== null) pairs.push([before, after]);
  }
  return pairs;
}

function normalizeStatus(v: unknown, completed?: unknown): PlanItemStatus {
  if (completed === true || v === 'completed' || v === 'done') return 'completed';
  if (v === 'in_progress' || v === 'active') return 'in_progress';
  return 'pending';
}

/** `live`: the input is still being written. */
export function toolPreview(name: string, input: unknown, live = false): ToolPreview {
  const shorten = live ? newestLines : clip;
  if (!input || typeof input !== 'object') return {};
  const i = input as Record<string, unknown>;
  const n = name.toLowerCase();

  if (Array.isArray(i.todos) || n === 'todowrite' || n === 'update_plan') {
    const raw = (Array.isArray(i.todos) ? i.todos : Array.isArray(i.items) ? i.items : Array.isArray(i.plan) ? i.plan : []) as Record<string, unknown>[];
    const todos = raw
      .map((t) => ({ text: str(t?.content) ?? str(t?.text) ?? str(t?.step) ?? '', status: normalizeStatus(t?.status, t?.completed) }))
      .filter((t) => t.text);
    return todos.length ? { todos } : {};
  }

  if (/edit|patch|replace/.test(n)) {
    const pairs = editPairs(i);
    const lines: string[] = [];
    pairs.forEach(([a, b], idx) => {
      if (idx) lines.push('@');
      lines.push(...hunk(a, b));
    });
    return { diff: shorten(lines) };
  }

  if (/write|create/.test(n)) {
    const content = str(i.content) ?? str(i.contents) ?? str(i.file_text);
    return content === null ? {} : { diff: shorten(content.split('\n').map((l) => `+${l}`)) };
  }

  return {};
}
