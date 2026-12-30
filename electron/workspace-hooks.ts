/** The hooks that apply in the open project, and the question that lets the project run its own commands. */
import { basename } from 'node:path';
import {
  inspectUserHooks, inspectWorkspaceHooks, runLifecycleHooks, setWorkspaceHookTrust,
  type HooksView, type RunLifecycleHooksOptions,
} from '../shared/lifecycle-hooks.mjs';
import type { ToolApprover } from './workspace-browser-bridge.js';

/** Shows a native question. A window can only make it appear: the answer comes from the user. */
export type AskUser = (question: {
  readonly type: 'warning';
  readonly message: string;
  readonly detail: string;
  readonly buttons: string[];
  readonly defaultId: number;
  readonly cancelId: number;
  readonly noLink: true;
}) => Promise<{ readonly response: number }>;

export const hooksView = (root: string): HooksView => ({ root, user: inspectUserHooks(), project: inspectWorkspaceHooks(root) });

/** Characters of commands in one question, so that it fits on a small screen with its buttons in view. */
const PART = 1_200;
let asking = false;

/** Asks the user whether a project may run its own commands, showing every one of them, and remembers a yes. */
export async function trustWorkspaceHooks(root: string, ask: AskUser): Promise<HooksView> {
  if (asking) throw new Error('SkimpCode is already asking about these commands.');
  const found = inspectWorkspaceHooks(root);
  if (found.problems.length) throw new Error(found.problems.join('\n'));
  if (found.trusted) return hooksView(root);
  const text = found.commands.map((c) => `${c.name} (${c.source})\n${c.command}`).join('\n\n');
  const parts = text.match(new RegExp(`[^]{1,${PART}}`, 'gu')) ?? [];
  asking = true;
  try {
    for (const [i, part] of parts.entries()) {
      const last = i === parts.length - 1;
      const { response } = await ask({
        type: 'warning',
        message: `Let ${basename(root)} run its own commands?${parts.length > 1 ? ` (${i + 1} of ${parts.length})` : ''}`,
        detail: `${i ? '' : 'They come from files in the project and can do anything you can do on this computer. Allow them only if you trust who wrote them.\n\n'}${part}`,
        buttons: [!last ? 'Next' : found.count === 1 ? 'Allow' : `Allow all ${found.count}`, 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (response !== 0) return hooksView(root);
    }
  } finally {
    asking = false;
  }
  setWorkspaceHookTrust(root, found);
  return hooksView(root);
}

/** The hooks before a tool the user is asked about. Claude Code already ran the ones in .claude/ for its own tools. */
export const beforeToolHooks = ({ tool, input, fromClaude }: Parameters<ToolApprover>[0], summary: string, options: RunLifecycleHooksOptions) =>
  runLifecycleHooks('PreToolUse', { toolName: tool, toolInput: input, summary }, { ...options, includeClaude: !fromClaude });
