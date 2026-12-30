import { useEffect } from 'react';
import type { ConversationThread, WorkspaceHostClient, WorkspaceSnapshot } from '../workspaceClient';
import { islxDesktop, readPrefs } from './desktop';
import { requestAppPreview } from './tools';

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/** The thread an agent picks up from: the one touched last that has anything in it. */
export function lastSession(snap: Pick<WorkspaceSnapshot, 'conversations'>): ConversationThread | undefined {
  return [...snap.conversations]
    .filter((c) => !c.archivedAt && c.turns.some((t) => t.prompt.trim() || t.assistantText.trim()))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/** The first message of the new thread: how the last one ended, so the coding agent carries on from there. */
export function pickUpPrompt(last: ConversationThread | undefined, request: string): string {
  if (!last) return `${request}\n\nThere is no earlier session in SkimpCode yet. Look at the open project and ask me what to work on.`;
  const story = last.turns
    .filter((t) => t.prompt.trim() || t.assistantText.trim())
    .slice(-4)
    .map((t) => `Me: ${clip(t.prompt, 600)}\nYou: ${clip(t.assistantText, 1200) || '(no answer)'}`)
    .join('\n\n');
  return [
    `Pick up where we left off in the session “${last.title}”${last.branch ? ` on branch ${last.branch}` : ''}.`,
    `How it ended:\n\n${story}`,
    `What I asked my agent: “${clip(request, 300)}”`,
    'Check where the project stands now, tell me in a few lines what is done and what is left, then carry on until the work is finished and checked. Do not stop after one step or ask me what to do next: stop early only for a decision that is really mine.',
  ].join('\n\n');
}

export const sessionTitle = (title: string): string => `Pick up: ${clip(title.replace(/^(?:pick up:\s*)+/i, ''), 60)}`;

export const wantsPickUp = (request: string): boolean => /\bpick(?:s|ing)?[\s-]+up\b|\bleft[\s-]+off\b|carry on|where (?:we|i|you) (?:were|stopped)/i.test(request);

export const startAgentApp = async (..._app: readonly unknown[]): Promise<string> => { throw new Error('Building full-stack apps is not in the open-source build.'); };

/** Lets Skimmer open a SkimpCode thread here, where it shows and streams like any other. */
export function useAgentSessions(client: WorkspaceHostClient, enabled: boolean, show: () => void): void {
  useEffect(() => {
    const desk = islxDesktop();
    if (!enabled || !desk?.onAgentSession) return;
    return desk.onAgentSession(({ id, request, app }) => {
      void (async () => {
        try {
          if (app) {
            const conversationId = await startAgentApp(client, app, show);
            desk.agentSessionDone?.(id, true, app.starter ? app.prompt.replace(/^Open (.*)\.$/, 'Opened $1.') : 'Started building the app.', conversationId);
            return;
          }
          // "Pick up where we left off" carries on the last thread; any other ask starts fresh with that ask.
          const resume = wantsPickUp(request);
          const last = resume ? lastSession(client.getSnapshot()) : undefined;
          // The default model from Settings › Composer wins over the last session's, which may be out of usage.
          const { defaultProvider } = readPrefs();
          const model = defaultProvider && defaultProvider !== last?.providerId
            ? { providerId: defaultProvider }
            : last ? { providerId: last.providerId, modelId: last.modelId, reasoningEffort: last.reasoningEffort ?? null, fastMode: last.fastMode } : undefined;
          const conversationId = await client.createConversation(last ? sessionTitle(last.title) : resume ? 'New thread' : clip(request, 60), model);
          show();
          // The turn runs for minutes; the agent's job was to start it.
          void client.sendMessage({ prompt: resume ? pickUpPrompt(last, request) : request, conversationId }).catch(() => undefined);
          desk.agentSessionDone?.(id, true, last ? `Started a new session that picks up from “${clip(last.title, 60)}”.` : 'Started a new session.', conversationId);
        } catch (error) {
          desk.agentSessionDone?.(id, false, error instanceof Error ? error.message : String(error));
        }
      })();
    });
  }, [client, enabled, show]);
}
