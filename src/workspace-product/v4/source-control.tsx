import { Fragment, useCallback, useEffect, useState } from 'react';
import { errText, type V4Ctx } from './model';
import { ago } from './ui';
import { ModalHead, ViewTabs } from './workspace-views';

interface GitChange { readonly path: string; readonly oldPath?: string; readonly index: string; readonly worktree: string; readonly untracked: boolean; readonly conflicted: boolean }
interface GitState {
  readonly branch: string; readonly detached: boolean; readonly upstream: string | null; readonly ahead: number; readonly behind: number;
  readonly hasRemote: boolean; readonly changes: readonly GitChange[]; readonly stashes: number;
  readonly operation: 'merge' | 'rebase' | 'cherry-pick' | 'revert' | null;
}
interface GitCommit { readonly hash: string; readonly short: string; readonly subject: string; readonly author: string; readonly date: string; readonly refs: string }
interface GitStash { readonly index: number; readonly message: string; readonly date: string }

type Tab = 'changes' | 'history' | 'stashes';
const api = () => (window as unknown as { islx?: { git?: (op: string, payload?: Record<string, unknown>) => Promise<unknown> } }).islx?.git;
const call = async <T,>(op: string, payload?: Record<string, unknown>): Promise<T> => {
  const git = api();
  if (!git) throw new Error('Source control needs the SkimpCode desktop app.');
  return git(op, payload) as Promise<T>;
};

const LABEL: Record<string, string> = { M: 'M', A: 'A', D: 'D', R: 'R', T: 'T', U: '!', '?': 'U' };
const isStaged = (c: GitChange) => !c.conflicted && !c.untracked && c.index !== '.';
const isUnstaged = (c: GitChange) => !c.conflicted && (c.untracked || c.worktree !== '.');

/** Splits a one-file patch into its hunks (same rule as electron/git-flow.ts splitHunks). */
const hunksOf = (patch: string) => { const at = patch.search(/^@@ /m); return at < 0 ? [] : patch.slice(at).split(/^(?=@@ )/m); };

const LOCAL_ONLY = 'This project is only on this Mac. Add a remote first.';

/** Source control: stage files or hunks, commit with a written-for-you message, sync, history, stashes and conflicts. */
export function SourceControlPanel({ ctx }: { readonly ctx: V4Ctx }) {
  const [state, setState] = useState<GitState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [tab, setTab] = useState<Tab>('changes');
  const [message, setMessage] = useState('');
  const [amend, setAmend] = useState(false);
  const [open, setOpen] = useState<{ path: string; staged: boolean; patch: string } | null>(null);
  const [history, setHistory] = useState<readonly GitCommit[]>([]);
  const [shown, setShown] = useState<{ hash: string; text: string } | null>(null);
  const [stashes, setStashes] = useState<readonly GitStash[]>([]);
  const [stashMsg, setStashMsg] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await call<GitState>('state');
      setState(s);
      setError(null);
      return s;
    } catch (err) {
      setError(errText(err));
      return null;
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (tab === 'history') void call<GitCommit[]>('log', { limit: 100 }).then(setHistory, (e: unknown) => setError(errText(e)));
    if (tab === 'stashes') void call<GitStash[]>('stashes').then(setStashes, (e: unknown) => setError(errText(e)));
  }, [tab, state]);

  /** Runs one action, refreshes, and reopens the open diff only if that file still exists on the same side. */
  const act = async (label: string, op: string, payload?: Record<string, unknown>, done?: string) => {
    setBusy(label);
    setConfirmDiscard(null);
    try {
      const out = await call<unknown>(op, payload);
      if (out === false) return out;
      if (done) ctx.toast(done);
      const fresh = await refresh();
      if (open) {
        const stillOnSide = fresh?.changes.some((c) => c.path === open.path && (open.staged ? isStaged(c) : isUnstaged(c)));
        if (stillOnSide) {
          const patch = await call<string>('diff', { path: open.path, staged: open.staged });
          setOpen(patch ? { ...open, patch } : null);
        } else {
          setOpen(null);
        }
      }
      return out;
    } catch (err) {
      ctx.toast(`${label} failed: ${errText(err)}`);
      return undefined;
    } finally {
      setBusy('');
    }
  };

  const showDiff = async (path: string, staged: boolean) => {
    if (open?.path === path && open.staged === staged) { setOpen(null); return; }
    try { setOpen({ path, staged, patch: await call<string>('diff', { path, staged }) }); } catch (err) { ctx.toast(errText(err)); }
  };

  const generate = async () => {
    setBusy('message');
    try { setMessage(await call<string>('message') || message); } catch (err) { ctx.toast(`No message: ${errText(err)}`); } finally { setBusy(''); }
  };

  const changes = state?.changes ?? [];
  const staged = changes.filter(isStaged);
  const unstaged = changes.filter(isUnstaged);
  const conflicted = changes.filter((c) => c.conflicted);
  const commitAll = staged.length === 0;
  const canCommit = !busy && Boolean(message.trim()) && (changes.length > 0 || amend) && conflicted.length === 0;
  const canCommitAndPush = canCommit && Boolean(state?.hasRemote) && !state?.detached;

  const doCommit = async (andPush: boolean) => {
    if (andPush ? !canCommitAndPush : !canCommit) return;
    const out = await act('Commit', 'commit', { message, amend, all: commitAll }, amend ? 'Commit amended.' : 'Committed.');
    if (out === undefined) return;
    setMessage('');
    setAmend(false);
    setOpen(null);
    if (andPush) await act('Push', 'push', {}, 'Pushed.');
  };

  const resolveWithAgent = () => {
    ctx.draft(`Resolve the ${state?.operation ?? 'merge'} conflicts in:\n${conflicted.map((c) => `- ${c.path}`).join('\n')}\n\nKeep both sides' intent, remove the conflict markers, run the tests, then stage the files (git add). Do not commit or continue the ${state?.operation ?? 'merge'}; I will.`);
    ctx.modal(null);
  };

  const diffView = () => open ? (
    <div className="v4-scm-diff" data-testid="scm-diff">
                <div className="v4-scm-group-head"><span>{open.path} · {open.staged ? 'staged' : 'unstaged'}</span><button type="button" className="btn tiny" onClick={() => setOpen(null)}>Close</button></div>
                {hunksOf(open.patch).length ? hunksOf(open.patch).map((h, i) => (
                  <div key={`${i}:${h.slice(0, 40)}`} className="v4-scm-hunk">
                    <div className="v4-scm-hunk-head">
                      <code>{h.split('\n')[0]}</code>
                      {!changes.find((c) => c.path === open.path)?.untracked ? (
                        <button type="button" className="btn tiny" disabled={Boolean(busy)} onClick={() => void act(open.staged ? 'Unstage' : 'Stage', 'hunk', { patch: open.patch, index: i, reverse: open.staged })}>
                          {open.staged ? 'Unstage hunk' : 'Stage hunk'}
                        </button>
                      ) : null}
                    </div>
                    <pre>{h.split('\n').slice(1).map((line, j) => (
                      <span key={j} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : ''}>{line}{'\n'}</span>
                    ))}</pre>
                  </div>
                )) : <pre className="muted">{open.patch.trim() || 'No textual changes (binary or mode change).'}</pre>}
              </div>
  ) : null;

  const row = (c: GitChange, side: 'staged' | 'unstaged') => {
    const code = side === 'staged' ? c.index : c.untracked ? '?' : c.worktree;
    const active = open?.path === c.path && open.staged === (side === 'staged');
    return (
      <Fragment key={`${side}:${c.path}`}>
      <div className={`v4-scm-row ${active ? 'active' : ''}`}>
        <button type="button" className="v4-scm-file" onClick={() => void showDiff(c.path, side === 'staged')} title={c.oldPath ? `${c.oldPath} → ${c.path}` : c.path}>
          <span className={`v4-scm-code is-${code === '?' ? 'U' : code}`}>{LABEL[code] ?? code}</span>
          <b>{c.path.split('/').pop()}</b>
          <small>{c.path.includes('/') ? c.path.slice(0, c.path.lastIndexOf('/')) : ''}</small>
        </button>
        {side === 'unstaged' ? (
          <>
            {confirmDiscard === c.path ? (
              <>
                <button type="button" className="btn tiny" title="Cancel discard" aria-label={`Cancel discard ${c.path}`} disabled={Boolean(busy)} onClick={() => setConfirmDiscard(null)}>Cancel</button>
                <button type="button" className="btn tiny" title="Permanently discard changes" aria-label={`Confirm discard ${c.path}`} disabled={Boolean(busy)} onClick={() => void act('Discard', 'discard', { paths: [c.path] }, 'Discarded.')}>Discard?</button>
              </>
            ) : (
              <button type="button" className="icon-btn" title="Discard changes" aria-label={`Discard ${c.path}`} disabled={Boolean(busy)} onClick={() => setConfirmDiscard(c.path)}>↺</button>
            )}
            <button type="button" className="icon-btn" title="Stage" aria-label={`Stage ${c.path}`} disabled={Boolean(busy)} onClick={() => void act('Stage', 'stage', { paths: [c.path] })}>+</button>
          </>
        ) : (
          <button type="button" className="icon-btn" title="Unstage" aria-label={`Unstage ${c.path}`} disabled={Boolean(busy)} onClick={() => void act('Unstage', 'unstage', { paths: [c.path] })}>−</button>
        )}
      </div>
      {active ? diffView() : null}
      </Fragment>
    );
  };

  return (
    <div className="v4-scm" data-testid="source-control-panel">
      <ModalHead title="Source control" close={() => ctx.modal(null)} actions={<>
        <button type="button" className="btn small" disabled={Boolean(busy) || !state?.hasRemote} title={state && !state.hasRemote ? LOCAL_ONLY : undefined} onClick={() => void act('Fetch', 'fetch', {}, 'Fetched.')}>{busy === 'Fetch' ? 'Fetching…' : 'Fetch'}</button>
        <button type="button" className="btn small" disabled={Boolean(busy) || !state?.upstream} onClick={() => void act('Pull', 'pull', { mode: 'ff-only' }, 'Pulled.')} title={!state || state.upstream ? 'Fast-forward only' : state.hasRemote ? 'Push this branch first, so there is something to pull' : LOCAL_ONLY}>{busy === 'Pull' ? 'Pulling…' : `Pull${state?.behind ? ` ↓${state.behind}` : ''}`}</button>
        {state && state.ahead && state.behind ? (
          <button type="button" className="btn small" disabled={Boolean(busy)} onClick={() => void act('Pull', 'pull', { mode: 'rebase' }, 'Rebased onto upstream.')}>Pull --rebase</button>
        ) : null}
        <button type="button" className="btn small primary" disabled={Boolean(busy) || !state?.hasRemote || state.detached} onClick={(e) => void act('Push', 'push', { force: e.altKey }, 'Pushed.')} title={!state || (state.hasRemote && !state.detached) ? '⌥-click to force-push with lease' : state.hasRemote ? 'Switch to a branch first' : LOCAL_ONLY}>
          {busy === 'Push' ? 'Pushing…' : `Push${state?.ahead ? ` ↑${state.ahead}` : ''}`}
        </button>
        <button type="button" className="btn small" disabled={Boolean(busy)} onClick={() => void refresh()}>Refresh</button>
      </>}>
        {state ? (
          <span data-testid="scm-branch">
            {state.detached ? 'Detached HEAD' : state.branch}
            {state.upstream ? ` → ${state.upstream}` : state.hasRemote ? ' · not pushed yet' : ' · no remote'}
            {state.ahead ? ` · ↑${state.ahead}` : ''}{state.behind ? ` · ↓${state.behind}` : ''}
          </span>
        ) : null}
      </ModalHead>

      {error ? <p className="v4-pr-error">{error}</p> : null}

      {state?.operation ? (
        <div className="v4-scm-op" data-testid="scm-operation">
          <b>{state.operation[0]!.toUpperCase() + state.operation.slice(1)} in progress</b>
          <span className="muted">{conflicted.length ? `${conflicted.length} conflicted file${conflicted.length === 1 ? '' : 's'}` : 'No conflicts left'}</span>
          <div className="row v4-pr-actions">
            {conflicted.length ? <button type="button" className="btn small" onClick={resolveWithAgent}>Resolve with agent</button> : null}
            <button type="button" className="btn small" disabled={Boolean(busy) || conflicted.length > 0} onClick={() => void act('Continue', 'continue', {}, `${state.operation} continued.`)}>Continue</button>
            <button type="button" className="btn small" disabled={Boolean(busy)} onClick={() => void act('Abort', 'abort', {}, 'Aborted.')}>Abort</button>
          </div>
          {conflicted.map((c) => (
            <div key={c.path} className="v4-scm-row">
              <span className="v4-scm-file"><span className="v4-scm-code is-U">!</span><b>{c.path}</b></span>
              <button type="button" className="icon-btn" title="Mark resolved (stage)" onClick={() => void act('Stage', 'stage', { paths: [c.path] })}>✓</button>
            </div>
          ))}
        </div>
      ) : null}

      <ViewTabs label="Source control" prefix="scm-tab" current={tab} select={setTab} items={[
        ['changes', `Changes${changes.length ? ` (${changes.length})` : ''}`],
        ['history', 'History'],
        ['stashes', `Stashes${state?.stashes ? ` (${state.stashes})` : ''}`],
      ]} />

      {tab === 'changes' ? (
        <>
          <form className="v4-pr-form v4-scm-commit" onSubmit={(e) => { e.preventDefault(); void doCommit(false); }}>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              rows={3}
              placeholder={commitAll ? 'Commit message (commits all changes)' : `Commit message (${staged.length} staged)`}
              data-testid="scm-message"
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void doCommit(false); } }}
            />
            <div className="row v4-pr-actions">
              <label className="v4-pr-check"><input type="checkbox" checked={amend} onChange={(e) => setAmend(e.target.checked)} /> Amend last commit</label>
              <button type="button" className="btn small" disabled={Boolean(busy) || !changes.length} onClick={() => void generate()} data-testid="scm-generate">{busy === 'message' ? 'Writing…' : 'Write message'}</button>
              <button type="submit" className="btn small primary" disabled={!canCommit} data-testid="scm-commit">
                {commitAll && !amend ? 'Commit all' : amend ? 'Amend' : 'Commit'} <kbd>⌘↵</kbd>
              </button>
              <button
                type="button"
                className="btn small"
                disabled={!canCommitAndPush}
                title={
                  conflicted.length > 0
                    ? 'Resolve conflicts before committing'
                    : state?.detached
                      ? 'Switch to a branch first'
                      : state && !state.hasRemote
                        ? LOCAL_ONLY
                        : undefined
                }
                onClick={() => void doCommit(true)}
              >
                Commit &amp; push
              </button>
            </div>
          </form>

          {staged.length ? (
            <div className="v4-scm-group">
              <div className="v4-scm-group-head"><span>Staged {staged.length}</span><button type="button" className="btn tiny" disabled={Boolean(busy)} onClick={() => void act('Unstage', 'unstageAll')}>Unstage all</button></div>
              {staged.map((c) => row(c, 'staged'))}
            </div>
          ) : null}
          {unstaged.length ? (
            <div className="v4-scm-group">
              <div className="v4-scm-group-head"><span>Changes {unstaged.length}</span><button type="button" className="btn tiny" disabled={Boolean(busy)} onClick={() => void act('Stage', 'stageAll')}>Stage all</button></div>
              {unstaged.map((c) => row(c, 'unstaged'))}
            </div>
          ) : null}
          {state && !changes.length ? <p className="muted">Working tree clean.</p> : null}

        </>
      ) : null}

      {tab === 'history' ? (
        <div className="v4-scm-group" data-testid="scm-history">
          {history.map((c) => (
            <div key={c.hash}>
              <button type="button" className={`v4-scm-commit-row ${shown?.hash === c.hash ? 'active' : ''}`} onClick={() => {
                if (shown?.hash === c.hash) { setShown(null); return; }
                void call<string>('show', { hash: c.hash }).then((text) => setShown({ hash: c.hash, text }), (e: unknown) => ctx.toast(errText(e)));
              }}>
                <code>{c.short}</code>
                <b>{c.subject}</b>
                {c.refs ? <span className="tag">{c.refs.replace(/HEAD -> /, '')}</span> : null}
                <small className="muted">{c.author} · {ago(c.date)}</small>
              </button>
              {shown?.hash === c.hash ? <pre className="v4-scm-show">{shown.text}</pre> : null}
            </div>
          ))}
          {!history.length ? <p className="muted">No commits yet.</p> : null}
        </div>
      ) : null}

      {tab === 'stashes' ? (
        <div className="v4-scm-group" data-testid="scm-stashes">
          <form className="row v4-pr-actions" onSubmit={(e) => { e.preventDefault(); void act('Stash', 'stash', { message: stashMsg }, 'Stashed.').then(() => setStashMsg('')); }}>
            <input className="v4-input" value={stashMsg} onChange={(e) => setStashMsg(e.target.value)} placeholder="Stash message (optional)" aria-label="Stash message" />
            <button type="submit" className="btn small" disabled={Boolean(busy) || !changes.length}>Stash changes</button>
          </form>
          {stashes.map((s) => (
            <div key={s.index} className="v4-scm-row">
              <span className="v4-scm-file"><code>stash@{'{'}{s.index}{'}'}</code><b>{s.message}</b><small>{s.date ? ago(s.date) : ''}</small></span>
              <button type="button" className="btn tiny" disabled={Boolean(busy)} onClick={() => void act('Apply', 'stashApply', { index: s.index }, 'Stash applied.')}>Apply</button>
              <button type="button" className="btn tiny" disabled={Boolean(busy)} onClick={() => void act('Pop', 'stashPop', { index: s.index }, 'Stash popped.')}>Pop</button>
              <button type="button" className="btn tiny" disabled={Boolean(busy)} onClick={() => void act('Drop', 'stashDrop', { index: s.index }, 'Stash deleted.')}>Drop</button>
            </div>
          ))}
          {!stashes.length ? <p className="muted">No stashes.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
