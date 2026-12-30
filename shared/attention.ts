/**
 * What is waiting for a person, as one sorted list. Command's right pane reads it today; the desktop layer will read
 * the same list. Pure on purpose: the shapes below are the few fields it needs from the workspace snapshot.
 */

export interface AttentionInput {
  readonly approvals: readonly {
    readonly approvalId: string;
    readonly title: string;
    readonly conversationId?: string | null;
    readonly createdAt: string;
  }[];
  readonly threads: readonly {
    readonly conversationId: string;
    readonly title: string;
    readonly providerId: string;
    readonly archivedAt?: string | null;
    readonly isWorking: boolean;
    readonly turns: readonly {
      readonly turnId: string;
      readonly lifecycleState: string;
      readonly completedAt: string | null;
      readonly error: string | null;
    }[];
  }[];
  readonly night: {
    readonly run: {
      readonly id: string;
      readonly startedAt: string;
      readonly tasks: readonly { readonly id: string; readonly title: string; readonly status: string; readonly error?: string; readonly summary?: string }[];
    } | null;
    /** Why the last night left nothing behind (nightTrouble). */
    readonly trouble?: { readonly at: string; readonly title: string; readonly detail: string } | null;
  } | null;
  /** Items the person put off. An approval moves to Later, because an agent is stopped on it; the rest go away. */
  readonly dismissed: ReadonlySet<string>;
  readonly now: number;
  readonly agent: (providerId: string) => string;
}

export interface AttentionItem {
  readonly id: string;
  readonly source: 'approval' | 'failed' | 'night';
  readonly title: string;
  readonly detail: string;
  readonly target: { readonly approvalId?: string; readonly conversationId?: string; readonly page?: 'night' };
  /** An agent is stopped until this is answered. */
  readonly urgent: boolean;
  readonly later: boolean;
}

const DAY = 24 * 60 * 60_000;
const firstLine = (text: string): string => {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > 140 ? `${line.slice(0, 140)}…` : line;
};
const time = (iso: string | null): number => Date.parse(iso ?? '') || 0;

export function attention({ approvals, threads, night, dismissed, now, agent }: AttentionInput): AttentionItem[] {
  const from = (id: string | null | undefined) => {
    const thread = threads.find((t) => t.conversationId === id);
    return thread ? `${thread.title || 'Workspace thread'}, by ${agent(thread.providerId)}` : '';
  };

  const waiting = [...new Map(approvals.map((a) => [a.approvalId, a])).values()]
    .sort((a, b) => time(a.createdAt) - time(b.createdAt))
    .map((a): AttentionItem => ({
      id: `approval:${a.approvalId}`,
      source: 'approval',
      title: a.title,
      detail: from(a.conversationId),
      target: { approvalId: a.approvalId, ...(a.conversationId ? { conversationId: a.conversationId } : {}) },
      urgent: true,
      later: dismissed.has(`approval:${a.approvalId}`),
    }));

  const failed = threads
    .flatMap((thread) => {
      const last = thread.turns.at(-1);
      return last && !thread.archivedAt && !thread.isWorking && last.lifecycleState === 'FAILED' && now - time(last.completedAt) < DAY
        ? [{ thread, last }] : [];
    })
    .sort((a, b) => time(b.last.completedAt) - time(a.last.completedAt))
    .map(({ thread, last }): AttentionItem => ({
      id: `failed:${last.turnId}`,
      source: 'failed',
      title: `${thread.title || 'Workspace thread'} stopped`,
      detail: firstLine(last.error ?? '') || `${agent(thread.providerId)} could not finish.`,
      target: { conversationId: thread.conversationId },
      urgent: false,
      later: false,
    }));

  const run = night?.run;
  const nightly = (run && now - time(run.startedAt) < DAY ? run.tasks : [])
    .filter((task) => task.status === 'needs-you')
    .map((task): AttentionItem => ({
      id: `night:${run!.id}:${task.id}`,
      source: 'night',
      title: task.title,
      detail: firstLine(task.error ?? task.summary ?? '') || 'Night Shift needs a decision from you.',
      target: { page: 'night' },
      urgent: false,
      later: false,
    }));

  const trouble = night?.trouble;
  if (trouble && now - time(trouble.at) < DAY) nightly.unshift({
    id: `night:${trouble.at}`, source: 'night', title: trouble.title, detail: firstLine(trouble.detail), target: { page: 'night' }, urgent: false, later: false,
  });

  return [...waiting, ...[...failed, ...nightly].filter((item) => !dismissed.has(item.id))];
}

/**
 * The order to draw cards in. While the pointer or the keyboard is on the pane nothing moves: answered cards keep their
 * place and new ones go to the bottom, so a second click can never land on a different card's button.
 */
export function holdOrder(shown: readonly string[], ids: readonly string[], held: boolean): string[] {
  return held ? [...shown, ...ids.filter((id) => !shown.includes(id))] : [...ids];
}
