import { pickerOptions, type PickerModel } from '../../../shared/picker-models';
import { usageLimit } from '../../../shared/agent-fallback';
import { WORKSPACE_MODEL_OPTIONS, type ConversationThread, type WorkspaceHostClient } from '../workspaceClient';

const LIMIT_RE = /usage limit|rate.?limit|quota|credit balance|\b429\b|overloaded|limit reached|hit your .*limit/i;
const UNAVAILABLE_RE = /not installed|not found|ENOENT|api key|not logged in|not signed in|not configured|unauthori[sz]ed|unavailable|not available|requires an active .*subscription|(?:skimmer|skim1\.0) seat|\b401\b/i;

export const failoverReason = (error: string | null | undefined): 'limit' | 'unavailable' | null =>
  !error ? null : usageLimit(error).limited || LIMIT_RE.test(error) ? 'limit' : UNAVAILABLE_RE.test(error) ? 'unavailable' : null;

/** The latest turn, when it failed and nothing else is going on in the conversation. */
function lastFailed(thread: ConversationThread) {
  const last = thread.turns.at(-1);
  return thread.archivedAt || thread.isWorking || thread.activeRequestId || thread.pendingQueue.length ||
      !last?.completedAt || last.localOnly || last.lifecycleState !== 'FAILED' || !last.prompt.trim() ? null : last;
}

function failedTurn(thread: ConversationThread) {
  const last = lastFailed(thread);
  return last && failoverReason(last.error) ? last : null;
}

export const canTryAgain = (thread: ConversationThread): boolean => lastFailed(thread) !== null;

/** The same request to the same model. The host refuses it when the conversation has moved on or another window already did it. */
export async function tryAgain(client: Pick<WorkspaceHostClient, 'sendMessage'>, thread: ConversationThread): Promise<void> {
  const failed = lastFailed(thread);
  if (!failed) throw new Error('The conversation changed. Nothing was sent again.');
  await client.sendMessage({ prompt: failed.prompt, conversationId: thread.conversationId, retryOf: {
    turnId: failed.turnId, requestId: failed.requestId!, sessionId: thread.sessionId, providerId: thread.providerId, modelId: thread.modelId,
  } });
}

/** Listing choices must never configure a provider or start a request. */
export function retryProviders(thread: ConversationThread, models: readonly PickerModel[] = []) {
  const last = failedTurn(thread);
  if (!last || (last.providerId && last.providerId !== thread.providerId)) return [];
  const standard = WORKSPACE_MODEL_OPTIONS.filter(option => option.providerId !== thread.providerId);
  const connected = pickerOptions.flatMap(option => {
    const model = models.find(m => m.provider === option.id && m.id && m.id !== 'unavailable');
    return model && option.providerId !== thread.providerId
      ? [{ ...option, modelId: model.id, label: `${option.label} · ${model.label}` }] : [];
  });
  return [...standard, ...connected];
}

export type RetryLogin = { provider: string; id: string; label: string };

export function retryLogins(thread: ConversationThread, logins: readonly RetryLogin[]) {
  const failed = failedTurn(thread);
  if (!failed || (failed.providerId && failed.providerId !== thread.providerId) ||
      !['claude-code', 'codex'].includes(thread.providerId)) return [];
  return logins.filter(login => login.provider === thread.providerId &&
    /^login:[a-z0-9_-]+$/i.test(login.id) && login.id !== thread.modelId);
}

type RetryClient = Pick<WorkspaceHostClient, 'getSnapshot' | 'refreshFromBridge' | 'configureActiveModel' | 'sendMessage'>;
const pending = new Set<string>();

/** Called only from the selected provider's retry button. Never fall through to another provider. */
export async function retryOnProvider(
  client: RetryClient, thread: ConversationThread, choice: string,
  models: readonly PickerModel[] = [], logins: readonly RetryLogin[] = [],
): Promise<void> {
  const login = retryLogins(thread, logins).find(item => item.id === choice);
  const selected = login ? { providerId: login.provider, modelId: login.id }
    : retryProviders(thread, models).find(option => option.providerId === choice);
  const failed = failedTurn(thread);
  if (!failed || !selected) throw new Error('Retry is unavailable for this turn or provider.');
  const { conversationId } = thread;
  const key = `skimpcode.retry.${conversationId}.${failed.requestId || failed.turnId}`;
  if (pending.has(key)) return;
  pending.add(key);
  const check = (provider: string, model: string) => {
    const current = client.getSnapshot().conversations.find(c => c.conversationId === conversationId);
    const last = current && failedTurn(current);
    if (!current || !last || current.sessionId !== thread.sessionId || current.projectRoot !== thread.projectRoot ||
        current.checkoutPath !== thread.checkoutPath || last.requestId !== failed.requestId || last.turnId !== failed.turnId ||
        last.prompt !== failed.prompt || last.completedAt !== failed.completedAt || last.error !== failed.error ||
        current.providerId !== provider || current.modelId !== model) {
      throw new Error('The conversation or provider changed. Retry cancelled.');
    }
  };
  const retry = async () => {
    // The same conversation can be open in another pane or window.
    await client.refreshFromBridge();
    check(thread.providerId, thread.modelId);
    await client.configureActiveModel(selected.providerId, undefined, selected.modelId, undefined, conversationId);
    // configureActiveModel refreshes the host snapshot. Confirm the thread itself,
    // since the global picker can optimistically show the requested provider.
    check(selected.providerId, selected.modelId);
    await client.sendMessage({ prompt: failed.prompt, conversationId, retryOf: {
      turnId: failed.turnId, requestId: failed.requestId, sessionId: thread.sessionId,
      providerId: selected.providerId, modelId: selected.modelId,
    } });
  };
  try {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      await navigator.locks.request(key, { ifAvailable: true }, async lock => { if (lock) await retry(); });
    } else {
      await retry();
    }
  } finally {
    pending.delete(key);
  }
}
