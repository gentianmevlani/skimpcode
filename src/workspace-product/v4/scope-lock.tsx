/* Scope locks: what a conversation's agent may change, and what the guard put back after a turn. */
import { useEffect, useMemo, useState } from 'react';
import type { ConversationLocks, ConversationThread, ScopeGuardResult, WorkspaceHostClient } from '../workspaceClient';
import { islxDesktop } from './desktop';
import { errText } from './model';
import { Icon } from './ui';

const NO_LOCKS: ConversationLocks = { scope: [], protectTests: false };

export const lockSummary = (locks: ConversationLocks | null | undefined): string | null => {
  if (!locks || (!locks.scope.length && !locks.protectTests)) return null;
  return [locks.scope.length ? `only ${locks.scope.join(', ')}` : null, locks.protectTests ? 'tests protected' : null].filter(Boolean).join(' · ');
};

/** Folders (every level) and files in the project, for the "only allow changes in" picker. */
export function scopeOptions(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const f of files) {
    const parts = f.split('/');
    for (let i = 1; i < parts.length; i += 1) dirs.add(parts.slice(0, i).join('/'));
  }
  return [...[...dirs].sort(), ...files];
}

export function LockButton({ thread, open, onToggle }: { readonly thread: ConversationThread | undefined; readonly open: boolean; readonly onToggle: () => void }) {
  const summary = lockSummary(thread?.locks);
  return (
    <button
      type="button"
      className={`icon-btn${open || summary ? ' active' : ''}${summary ? ' v4-locked' : ''}`}
      title={summary ? `Scope lock: ${summary}` : 'Scope lock: limit what the agent may change'}
      aria-label="Scope lock"
      aria-expanded={open}
      aria-controls="v4-scope-lock"
      data-testid="scope-lock"
      onClick={onToggle}
    >
      <Icon name="lock" />
    </button>
  );
}

export function LockPanel({
  client,
  thread,
  files,
  repoPath,
  isGitRepo: isGitRepoProp,
  toast,
}: {
  readonly client: WorkspaceHostClient;
  readonly thread: ConversationThread;
  readonly files: readonly string[];
  readonly repoPath?: string;
  readonly isGitRepo?: boolean;
  readonly toast: (message: string) => void;
}) {
  const locks = thread.locks ?? NO_LOCKS;
  const [draft, setDraft] = useState('');
  const [detectedGitRepo, setDetectedGitRepo] = useState<boolean | null>(null);
  useEffect(() => {
    if (typeof isGitRepoProp === 'boolean') {
      setDetectedGitRepo(isGitRepoProp);
      return;
    }
    const desk = islxDesktop();
    if (!repoPath || repoPath === '.' || !desk?.gitBranches) {
      setDetectedGitRepo(true);
      return;
    }
    let cancelled = false;
    void desk.gitBranches(repoPath).then(
      () => { if (!cancelled) setDetectedGitRepo(true); },
      () => { if (!cancelled) setDetectedGitRepo(false); },
    );
    return () => { cancelled = true; };
  }, [isGitRepoProp, repoPath]);
  const isGitRepo = typeof isGitRepoProp === 'boolean' ? isGitRepoProp : (detectedGitRepo ?? true);
  const options = useMemo(() => scopeOptions(files), [files]);
  const listId = `v4-scope-options-${thread.conversationId}`;
  const save = (next: ConversationLocks) => {
    if (!isGitRepo) return;
    void client.setConversationLocks(thread.conversationId, next).catch((e) => toast(errText(e)));
  };
  const add = () => {
    if (!isGitRepo) return;
    const path = draft.trim().replace(/^\.?\/+/, '').replace(/\/+$/, '');
    if (!path || locks.scope.includes(path)) return setDraft('');
    save({ ...locks, scope: [...locks.scope, path] });
    setDraft('');
  };
  return (
    <section id="v4-scope-lock" className="v4-scope-lock" aria-label="Scope lock" data-testid="scope-lock-panel">
      {!isGitRepo ? (
        <p className="v4-scope-foot" role="status">
          This folder is not a git repository yet. Initialize git (<code>git init</code>) to enforce scope locks after turns.
        </p>
      ) : null}
      <label className="v4-scope-check">
        <input type="checkbox" disabled={!isGitRepo} checked={locks.protectTests} onChange={(e) => save({ ...locks, protectTests: e.target.checked })} />
        <span>
          <strong>Protect existing tests</strong>
          <small>The agent may add tests, but edits to existing test files are put back. Fix the code, not the test.</small>
        </span>
      </label>
      <div className="v4-scope-paths">
        <strong>Only allow changes in</strong>
        <small>{locks.scope.length ? 'Changes anywhere else are put back after each turn.' : 'Anywhere in the project. Add a folder or file to limit it.'}</small>
        {locks.scope.length ? (
          <ul>
            {locks.scope.map((p) => (
              <li key={p}>
                <code>{p}</code>
                <button type="button" className="icon-btn" disabled={!isGitRepo} aria-label={`Remove ${p}`} title="Remove" onClick={() => save({ ...locks, scope: locks.scope.filter((x) => x !== p) })}>
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <input
            list={listId}
            value={draft}
            disabled={!isGitRepo}
            placeholder="src/payments"
            aria-label="Folder or file the agent may change"
            onChange={(e) => setDraft(e.target.value)}
            onFocus={() => {
              if (!files.length) void client.listWorkspaceFiles(true);
            }}
          />
          <datalist id={listId}>
            {options.slice(0, 400).map((o) => (
              <option key={o} value={o} />
            ))}
          </datalist>
          <button type="submit" className="btn small" disabled={!isGitRepo || !draft.trim()}>
            Add
          </button>
        </form>
      </div>
      <p className="v4-scope-foot">Checked after every turn against a snapshot taken before it, for any agent. Needs the project to be a git repository.</p>
    </section>
  );
}

const REASON = { 'outside-scope': 'outside the lock', 'test-file': 'existing test' } as const;
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Under a turn: what the guard put back, and any sign the tests were weakened. */
export function ScopeGuardNotice({ guard, openFile }: { readonly guard: ScopeGuardResult | null | undefined; readonly openFile: (path: string) => void }) {
  if (!guard) return null;
  const { reverted, failed, notReverted, signals } = guard;
  if (!reverted.length && !failed.length && !notReverted.length && !signals.length) return null;
  const file = (path: string) => (
    <button type="button" className="v4-link mono" onClick={() => openFile(path)}>
      {path}
    </button>
  );
  return (
    <div className="v4-scope-notice" data-testid="scope-guard-notice" role="status">
      {reverted.length ? (
        <div>
          <Icon name="lock" />
          <span>
            Scope lock put back {plural(reverted.length, 'change')}:{' '}
            {reverted.map((r, i) => (
              <span key={r.path}>
                {i ? ', ' : ''}
                {file(r.path)} <small>({r.status === 'A' ? 'new file removed' : REASON[r.reason]})</small>
              </span>
            ))}
          </span>
        </div>
      ) : null}
      {signals.length ? (
        <div className="warn">
          <Icon name="warning" />
          <span>
            Tests may have been weakened:{' '}
            {signals.map((s, i) => (
              <span key={`${s.path}-${s.kind}`}>
                {i ? ', ' : ''}
                {file(s.path)} <small>({s.detail.toLowerCase()})</small>
              </span>
            ))}
            . Turn on “Protect existing tests” to have these put back.
          </span>
        </div>
      ) : null}
      {notReverted.length ? (
        <div className="warn">
          <Icon name="warning" />
          <span>
            Left in place because another chat was running at the same time: {notReverted.map((r) => r.path).join(', ')}.
          </span>
        </div>
      ) : null}
      {failed.length ? (
        <div className="warn">
          <Icon name="warning" />
          <span>Could not put back: {failed.map((r) => `${r.path} (${r.error})`).join(', ')}.</span>
        </div>
      ) : null}
    </div>
  );
}
