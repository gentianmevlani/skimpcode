import { realpathSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { BrowserWindow, IpcMainInvokeEvent, MessageBoxOptions } from 'electron';
import { approvalSummary, type AgentApprovals } from './agent-approvals.js';
import type { WorkspaceControllerLike } from './workspace-host-ipc.js';
import type { RunCommandResult } from './workspace-run-command.js';
import { redactSensitiveText } from '../src/workspace/morf/apps/desktop/shared/redaction.js';

interface ReviewHost {
  studioPage: string;
  getStudioWindow(): BrowserWindow | null;
  getActiveRepoRoot(): string;
  getController(): Promise<Pick<WorkspaceControllerLike, 'workspaceRoot' | 'handleBridgeCommand'>>;
  confirm(win: BrowserWindow, options: MessageBoxOptions): Promise<{ response: number }>;
  approvals: Pick<AgentApprovals, 'record'>;
  run(command: string, cwd: string): Promise<RunCommandResult>;
}

type ReviewResult = RunCommandResult & { readonly recorded?: boolean };
const reject = (error: string): ReviewResult => ({ ok: false, code: null, output: '', durationMs: 0, error });
const hidden = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

// Shell quoting can span multiple words. Once a credential flag is found,
// withhold the rest of that line instead of guessing where its value ends.
function redactReviewText(text: string): string {
  return redactSensitiveText(text.replace(
    /((?:^|\s)--?[\w.-]*(?:token|secret|password|credential|api[_-]?key)[\w.-]*(?:[ \t]*=[ \t]*|[ \t]+))[^\r\n]*/gim,
    '$1[REDACTED]',
  ));
}

function folderIdentity(root: string) {
  const path = realpathSync.native(root);
  const stat = statSync(path, { bigint: true });
  if (!stat.isDirectory()) throw new Error('Invalid project folder.');
  return { path, dev: stat.dev, ino: stat.ino };
}

/** A single native decision covers one command for one review in this physical project. */
export async function runReviewCommand(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>,
  command: string,
  review: unknown,
  host: ReviewHost,
): Promise<ReviewResult> {
  if (!review || typeof review !== 'object' || Object.keys(review).some(k => k !== 'conversationId' && k !== 'turnId')) {
    return reject('Invalid review request.');
  }
  const { conversationId, turnId } = review as Record<string, unknown>;
  if (typeof conversationId !== 'string' || !conversationId || typeof turnId !== 'string' || !turnId) {
    return reject('Select a turn to review.');
  }
  if (!command || command.length > 2000 || hidden.test(command)) return reject('Enter one visible command line.');

  let started = false;
  let closed = false;
  try {
    const win = host.getStudioWindow();
    const frame = event.senderFrame;
    if (!win || !frame) return reject('Review checks require the main SkimpCode window.');
    const currentWindow = () => {
      if (host.getStudioWindow() !== win || win.isDestroyed() || event.sender !== win.webContents ||
          event.sender.isDestroyed() || event.senderFrame !== frame || frame.detached || frame !== win.webContents.mainFrame) return false;
      const url = new URL(frame.url);
      return url.protocol === 'file:' && fileURLToPath(url) === host.studioPage && url.searchParams.get('surface') === 'studio';
    };
    if (!currentWindow()) return reject('Review checks require the main SkimpCode window.');
    const root = host.getActiveRepoRoot();
    const folder = folderIdentity(root);
    if (hidden.test(folder.path)) return reject('The project path cannot be displayed safely.');
    const current = () => {
      if (!currentWindow() || host.getActiveRepoRoot() !== root) return false;
      const now = folderIdentity(root);
      return now.path === folder.path && now.dev === folder.dev && now.ino === folder.ino;
    };
    const { response } = await host.confirm(win, {
      type: 'warning', message: 'Run this review command once?',
      detail: `Project folder\n${folder.path}\n\nCommand\n${command}\n\nYour shell can run project code and change files. SkimpCode saves the exit status and previews of the command and output locally. Exit status alone cannot verify tests.`,
      buttons: ['Run once', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
    });
    await host.approvals.record({
      tool: 'Run', by: 'user', decision: response === 0 ? 'allowed' : 'denied',
      summary: approvalSummary('Run', { command: redactReviewText(command) }),
    });
    if (response !== 0) return reject('Review command cancelled.');
    const changed = 'The review window or project changed. Open the review again.';
    if (!current()) return reject(changed);
    const controller = await host.getController();
    const bound = () => controller.workspaceRoot === root && current();
    if (!bound()) return reject(changed);

    let result: RunCommandResult | undefined;
    const recorded = await controller.handleBridgeCommand({
      type: 'workspace.recordTurnReceipt', payload: { conversationId, turnId, command },
    }, {
      redactReviewText,
      // The host snapshots the tree asynchronously before it calls us. Recheck at spawn.
      runReviewCommand: async (approvedCommand, cwd) => {
        if (closed || started || approvedCommand !== command || cwd !== root || !bound()) throw new Error(changed);
        started = true;
        result = await host.run(command, folder.path);
        if (!bound()) throw new Error(changed);
        return result;
      },
    });
    if (!recorded.ok && started) return reject('The command ran, but its receipt could not be confirmed. Check the project before running again.');
    if (!recorded.ok || !result || !bound()) return reject('Could not confirm this review command receipt.');
    return {
      ...result, recorded: true, output: redactReviewText(result.output),
      ...(result.error ? { error: redactReviewText(result.error) } : {}),
    };
  } catch {
    return reject(started ? 'The command started, but its receipt could not be confirmed.' : 'The review command could not start.');
  } finally {
    closed = true;
  }
}
