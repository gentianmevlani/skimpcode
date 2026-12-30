/* Two conversations editing the same files at once overwrite each other's work. This finds, for the open
 * conversation, the other conversations in the same project that are working right now, and the files both have
 * changed recently, from the edits the app actually saw (turnProof). */
import type { ConversationThread } from '../workspaceClient';
import { useSyncExternalStore } from 'react';
import { turnProof } from './turn-proof';

export interface SharedFile {
  readonly file: string;
  readonly otherTitle: string;
  /** When the other conversation last changed it. */
  readonly at: string;
}

export interface ConcurrentEdits {
  /** Other conversations in this project with a turn running now. */
  readonly working: readonly string[];
  /** Files this conversation and another both changed within the window. */
  readonly shared: readonly SharedFile[];
}

const WINDOW_MS = 30 * 60_000;

function recentEdits(thread: ConversationThread, now: number, windowMs: number): Map<string, string> {
  const out = new Map<string, string>();
  for (const turn of thread.turns) {
    const at = turn.completedAt ?? turn.createdAt;
    if (now - (Date.parse(at) || 0) > windowMs) continue;
    for (const file of turnProof(turn.steps)?.changedFiles ?? []) {
      const prev = out.get(file);
      if (!prev || prev < at) out.set(file, at);
    }
  }
  return out;
}

export function concurrentEdits(active: ConversationThread, all: readonly ConversationThread[], now = Date.now(), windowMs = WINDOW_MS): ConcurrentEdits {
  const sameProject = all.filter((t) => t.conversationId !== active.conversationId && !t.archivedAt && (t.projectRoot ?? null) === (active.projectRoot ?? null));
  const working = sameProject.filter((t) => t.activeRequestId).map((t) => t.title);
  const mine = recentEdits(active, now, windowMs);
  const shared: SharedFile[] = [];
  if (mine.size) {
    for (const other of sameProject) {
      for (const [file, at] of recentEdits(other, now, windowMs)) {
        if (mine.has(file) && !shared.some((s) => s.file === file)) shared.push({ file, otherTitle: other.title, at });
      }
    }
  }
  return { working, shared };
}

const ago = (iso: string, now: number): string => {
  const m = Math.max(0, Math.round((now - (Date.parse(iso) || now)) / 60_000));
  return m < 1 ? 'just now' : `${m}m ago`;
};

const watchOnline = (changed: () => void) => {
  window.addEventListener('online', changed);
  window.addEventListener('offline', changed);
  return () => { window.removeEventListener('online', changed); window.removeEventListener('offline', changed); };
};

/** The same quiet line, while this Mac has no connection. */
export function OfflineNotice() {
  if (useSyncExternalStore(watchOnline, () => navigator.onLine)) return null;
  return (
    <div className="v4-concurrent" role="status" data-testid="offline">
      <span>This Mac is offline. What you type and your projects are saved here. Agents that need the internet can answer once it is back.</span>
    </div>
  );
}

/** A quiet line above the composer when another conversation is working here or touched the same files. */
export function ConcurrentEditsNotice({ thread, all, openFile }: { readonly thread: ConversationThread | undefined; readonly all: readonly ConversationThread[]; readonly openFile?: (p: string) => void }) {
  if (!thread) return null;
  const now = Date.now();
  const { working, shared } = concurrentEdits(thread, all, now);
  if (!working.length && !shared.length) return null;
  const names = (list: readonly string[]) => list.map((t) => `“${t}”`).join(', ');
  return (
    <div className="v4-concurrent" role="status" data-testid="concurrent-edits">
      {working.length ? (
        <span>
          {working.length === 1 ? 'Another conversation is' : `${working.length} other conversations are`} working in this project now: {names(working)}.
          {shared.length ? '' : ' Edits to the same files can overwrite each other.'}
        </span>
      ) : null}
      {shared.length ? (
        <span>
          Also changed by another conversation:{' '}
          {shared.slice(0, 4).map((s, i) => (
            <span key={s.file}>
              {i ? ', ' : ''}
              <button type="button" className="v4-link" onClick={() => openFile?.(s.file)} title={`${s.file} · “${s.otherTitle}”, ${ago(s.at, now)}`}>
                {s.file.split('/').pop()}
              </button>
            </span>
          ))}
          {shared.length > 4 ? ` and ${shared.length - 4} more` : ''}. Check before committing.
        </span>
      ) : null}
    </div>
  );
}
