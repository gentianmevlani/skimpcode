import type { ConversationThread, WorkspaceSnapshot } from '../workspaceClient';

export interface KnownProject {
  readonly repoPath: string;
  readonly name: string;
  readonly branch: string;
  readonly lastOpened: string;
  /** Taken off the list by the owner. Kept so that its conversations do not bring it back; opening it again does. */
  readonly removed?: true;
}

const KEY = 'islx.v4.projects';

function savedProjects(): KnownProject[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw as KnownProject[]).filter((p) => typeof p?.repoPath === 'string' && p.repoPath !== '.') : [];
  } catch {
    return [];
  }
}

export const knownProjects = (): KnownProject[] => savedProjects().filter((p) => !p.removed);
export const removedProjects = (): ReadonlySet<string> => new Set(savedProjects().filter((p) => p.removed).map((p) => p.repoPath));

/** Records the open project so Workspaces can list everything opened on this machine. */
export function rememberProject(project: WorkspaceSnapshot['project']): void {
  if (!project.repoPath || project.repoPath === '.') return;
  const rest = savedProjects().filter((p) => p.repoPath !== project.repoPath);
  const next: KnownProject = { repoPath: project.repoPath, name: project.name, branch: project.branch, lastOpened: new Date().toISOString() };
  try {
    localStorage.setItem(KEY, JSON.stringify([next, ...rest].slice(0, 24)));
  } catch {
    // storage full or disabled: the list is a convenience only
  }
}

export function forgetProject(repoPath: string): void {
  try {
    const old = savedProjects().find((p) => p.repoPath === repoPath) ?? { repoPath, name: '', branch: '', lastOpened: '' };
    localStorage.setItem(KEY, JSON.stringify([...savedProjects().filter((p) => p.repoPath !== repoPath), { ...old, removed: true }]));
  } catch {
    // ignore
  }
}

/** Threads started before project tagging existed have no root; they belong to whatever is open. */
export const projectOf = (c: ConversationThread, openRoot: string): string => c.projectRoot || openRoot;

export function threadsInProject(snap: WorkspaceSnapshot, root = snap.project.repoPath): ConversationThread[] {
  return snap.conversations
    .filter((c) => projectOf(c, snap.project.repoPath) === root)
    .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0));
}

export function conversationFiles(thread: ConversationThread): ReadonlyMap<string, string | null> {
  const files = new Map<string, string | null>();
  for (const turn of thread.turns) {
    for (const ref of turn.fileRefs) {
      const path = ref.replace(/^@/, '');
      if (path && !files.has(path)) files.set(path, null);
    }
    const checkpoint = turn.checkpoint;
    if (checkpoint) {
      for (const change of checkpoint.affectedFiles) files.set(change.relPath, checkpoint.checkpointId);
    }
  }
  return files;
}

/** The conversation as plain markdown, for pasting elsewhere: each prompt and reply under who said it. */
export function conversationMarkdown(thread: ConversationThread, providerName: (providerId: string) => string): string {
  const parts = [`# ${thread.title}`];
  for (const turn of thread.turns) {
    parts.push(`## You\n\n${turn.prompt.trim()}`);
    const reply = turn.assistantText.trim();
    if (reply) parts.push(`## ${providerName(turn.providerId ?? thread.providerId)}\n\n${reply}`);
  }
  return `${parts.join('\n\n')}\n`;
}

export function conversationTranscript(thread: ConversationThread): string {
  return JSON.stringify({
    schema: 'islx.conversation-transcript/v1',
    title: thread.title,
    projectRoot: thread.projectRoot,
    conversationId: thread.conversationId,
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt ?? null,
    files: [...conversationFiles(thread)].map(([path, checkpointId]) => ({ path, checkpointId })),
    turns: thread.turns.map((turn) => ({
      prompt: turn.prompt,
      response: turn.assistantText,
      provider: turn.providerId ?? thread.providerId,
      status: turn.lifecycleState,
      createdAt: turn.createdAt,
      completedAt: turn.completedAt,
    })),
  }, null, 2) + '\n';
}

const IN_FLIGHT = ['RECEIVED', 'RESOLVING', 'AUTHORITY_EVALUATION', 'AWAITING_APPROVAL', 'EXECUTING', 'VERIFYING'];
/** A thread that is running or has queued work can't be archived or deleted. */
export const threadBusy = (c: ConversationThread): boolean =>
  c.isWorking || c.pendingQueue.length > 0 || c.turns.some((turn) => IN_FLIGHT.includes(turn.lifecycleState));

/** The rail in the order a person looks for things. Each group keeps the list's own order, and an empty one is left out. */
export function groupThreads(list: readonly ConversationThread[], waiting: ReadonlySet<string | null | undefined>, now: Date): (readonly [string, readonly ConversationThread[]])[] {
  const day = (back: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - back).getTime();
  const nameOf = (c: ConversationThread) => {
    if (waiting.has(c.conversationId)) return 'Needs you';
    if (threadBusy(c)) return 'Working';
    const at = Date.parse(c.updatedAt);
    return at >= day(0) ? 'Today' : at >= day(1) ? 'Yesterday' : at >= day(6) ? 'Last 7 days' : 'Older';
  };
  return ['Needs you', 'Working', 'Today', 'Yesterday', 'Last 7 days', 'Older']
    .map((name) => [name, list.filter((c) => nameOf(c) === name)] as const).filter(([, of]) => of.length);
}

export interface RailFilters {
  /** 'project' = threads of the open project; 'all' = every project, or only `folder` when set. */
  readonly scope: 'project' | 'all';
  readonly folder: string | null;
  readonly status: 'active' | 'working' | 'archived';
  readonly date: 'any' | 'today' | '7d' | '30d';
}
export const DEFAULT_RAIL_FILTERS: RailFilters = { scope: 'project', folder: null, status: 'active', date: 'any' };
export const railFiltersActive = (f: RailFilters): boolean =>
  f.scope !== 'project' || f.folder !== null || f.status !== 'active' || f.date !== 'any';

const DAY = 86_400_000;
/** The rail's list, newest first: scope or folder, status and last-updated window (local midnight for Today). */
export function filterThreads(threads: readonly ConversationThread[], f: RailFilters, now: Date, root: string): ConversationThread[] {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const since = f.date === 'today' ? midnight : f.date === '7d' ? now.getTime() - 7 * DAY : f.date === '30d' ? now.getTime() - 30 * DAY : -Infinity;
  return threads
    .filter((c) => {
      const folder = projectOf(c, root);
      if (f.folder !== null ? folder !== f.folder : f.scope === 'project' && folder !== root) return false;
      if (f.status === 'archived' ? !c.archivedAt : c.archivedAt || (f.status === 'working' && !c.isWorking)) return false;
      return Date.parse(c.updatedAt) >= since;
    })
    .sort((a, b) => (b.updatedAt > a.updatedAt ? 1 : b.updatedAt < a.updatedAt ? -1 : 0));
}
