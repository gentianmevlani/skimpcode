import { useCallback, useEffect, useRef } from 'react';
import type { WorkspaceSnapshot } from '../workspaceClient.js';

export interface AgentNotice {
  readonly key: string;
  readonly kind: 'done' | 'failed' | 'approval';
  /** The conversation it is about; empty for a background agent or several at once. */
  readonly conversationId: string;
  readonly agentId?: string;
  readonly title: string;
  readonly body: string;
}

const turnKey = (c: WorkspaceSnapshot['conversations'][number]): string => `done:${c.conversationId}:${c.turns[c.turns.length - 1]?.turnId ?? ''}`;

/** What changed since the last snapshot that the user should hear about: a turn that finished, or an approval that is waiting. */
export function agentNotices(
  prev: { readonly working: ReadonlySet<string>; readonly approvals: ReadonlySet<string>; readonly told?: ReadonlySet<string> },
  snap: Pick<WorkspaceSnapshot, 'conversations' | 'pendingApprovals'>,
): AgentNotice[] {
  const out: AgentNotice[] = [];
  for (const c of snap.conversations) {
    if (!prev.working.has(c.conversationId) || c.isWorking) continue;
    const last = c.turns[c.turns.length - 1];
    const key = turnKey(c);
    // Between sending and the host taking the turn, nothing is working yet and nothing has finished.
    if (!last || prev.told?.has(key)) continue;
    const failed = last.lifecycleState === 'FAILED';
    const reply = (last.assistantText ?? '').replace(/\s+/g, ' ').trim();
    out.push({
      key,
      kind: failed ? 'failed' : 'done',
      conversationId: c.conversationId,
      title: `${failed ? 'Turn failed' : 'Agent finished'} · ${c.title || 'Conversation'}`,
      body: reply ? reply.slice(0, 140) : failed ? 'Open the conversation to see why.' : 'The turn is done.',
    });
  }
  for (const a of snap.pendingApprovals) {
    if (prev.approvals.has(a.approvalId)) continue;
    const chat = snap.conversations.find(c => c.conversationId === a.conversationId);
    out.push({
      key: `approval:${a.approvalId}`,
      kind: 'approval',
      conversationId: a.conversationId ?? '',
      title: `Approval needed · ${chat?.title || 'Conversation'}`,
      body: a.operation || a.capabilityId,
    });
  }
  return out;
}

/** A background agent that ended by itself. One the owner stopped is not news. */
export function backgroundNotice(a: { readonly id: string; readonly prompt: string; readonly status: string; readonly endedAt?: string; readonly summary?: string; readonly error?: string }): AgentNotice | null {
  if (!a.endedAt || (a.status !== 'done' && a.status !== 'failed')) return null;
  const failed = a.status === 'failed';
  return {
    key: `agent:${a.id}`,
    kind: failed ? 'failed' : 'done',
    conversationId: '',
    agentId: a.id,
    title: `${failed ? 'Agent failed' : 'Agent finished'} · ${a.prompt.split('\n')[0]!.slice(0, 80)}`,
    body: ((failed ? a.error : a.summary) || 'Open Background agents to see what it did.').replace(/\s+/g, ' ').trim().slice(0, 140),
  };
}

/** Three or more that finished together are one notice. A failure or a question always stands alone. */
export function together(list: readonly AgentNotice[]): AgentNotice[] {
  const done = list.filter((n) => n.kind === 'done');
  if (done.length < 3) return [...list];
  const names = done.map((n) => n.title.split(' · ').slice(1).join(' · '));
  return [{ key: `done:${done.map((n) => n.key).join()}`, kind: 'done', conversationId: '', title: `${done.length} agents finished`, body: names.join(', ').slice(0, 140) },
    ...list.filter((n) => n.kind !== 'done')];
}

/** Without names, files or replies, for a screen other people can see. */
export const discreet = (n: AgentNotice): AgentNotice => ({ ...n, title: n.title.split(' · ')[0]!, body: 'Open SkimpCode to see it.' });

/** How long finished turns wait for others that finish at the same moment. */
const GATHER_MS = 1_200;

/**
 * System notifications while the window is in the background: finished turns and agents, and waiting approvals.
 * Clicking one opens what it is about.
 */
export function useAgentNotifications(snap: WorkspaceSnapshot, prefs: { readonly on: boolean; readonly details: boolean; readonly sound: boolean }, open: (notice: AgentNotice) => void): void {
  const seen = useRef<{ working: Set<string>; approvals: Set<string> } | null>(null);
  const now = useRef({ prefs, open });
  now.current = { prefs, open };
  const finished = useRef(new Set<string>());
  const queue = useRef<AgentNotice[]>([]);
  const timer = useRef(0);
  const tell = useCallback((notices: readonly AgentNotice[]) => {
    const away = () => now.current.prefs.on && !document.hasFocus() && typeof Notification !== 'undefined';
    if (!away()) return;
    const show = (n: AgentNotice) => {
      const { title, body } = now.current.prefs.details ? n : discreet(n);
      const note = new Notification(title, { body, tag: n.key, silent: !now.current.prefs.sound });
      note.onclick = () => { window.focus(); now.current.open(n); };
    };
    notices.filter((n) => n.kind !== 'done').forEach(show);
    queue.current.push(...notices.filter((n) => n.kind === 'done'));
    if (!queue.current.length || timer.current) return;
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      const batch = queue.current.splice(0);
      if (away()) together(batch).forEach(show);
    }, GATHER_MS);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const next = {
      working: new Set(snap.conversations.filter(c => c.isWorking).map(c => c.conversationId)),
      approvals: new Set(snap.pendingApprovals.map(a => a.approvalId)),
    };
    const prev = seen.current;
    seen.current = next;
    if (prev) tell(agentNotices({ ...prev, told: finished.current }, snap));
    // Every turn seen at rest is known, so a brief pause at the start of the next one is not news.
    for (const c of snap.conversations) if (!c.isWorking) finished.current.add(turnKey(c));
  }, [snap, tell]);
  useEffect(() => {
    if (!prefs.on) return undefined;
    const told = new Set<string>();
    const desk = (window as unknown as { islx?: { onAgentsChanged?: (fn: (a: Parameters<typeof backgroundNotice>[0]) => void) => () => void } }).islx;
    return desk?.onAgentsChanged?.((a) => {
      const notice = backgroundNotice(a);
      if (!notice || told.has(notice.key)) return;
      told.add(notice.key);
      tell([notice]);
    });
  }, [prefs.on, tell]);
}
