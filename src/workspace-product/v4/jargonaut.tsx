/* Housekeeping (internally Jargonaut): the open project's worktrees, what each agent session left behind with its pull
 * request, and the build folders taking up disk. Removing anything asks in a native dialog first (electron/jargonaut-care.ts). */
import { GitBranch, GitMerge, FolderGit2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CareHeavy, CareScan, CareWorktree } from '../../../electron/jargonaut-care';
import { islxDesktop } from './desktop';
import { errText, type V4Ctx } from './model';
import { ago, Btn } from './ui';
import { Empty, ViewHeader, ViewTabs } from './workspace-views';
import './vibecheck.css';
import './jargonaut.css';

const VIEWS = [
  ['worktrees', 'Worktrees'],
  ['sessions', 'Sessions'],
  ['storage', 'Storage'],
] as const;
type View = (typeof VIEWS)[number][0];

const bridge = () => islxDesktop()?.jargonaut ?? null;
const size = (kb: number) => (kb >= 1024 * 1024 ? `${(kb / 1024 / 1024).toFixed(1)} GB` : kb >= 1024 ? `${Math.round(kb / 1024)} MB` : `${kb} KB`);
const short = (root: string, path: string) => (path === root ? 'Main checkout' : path.startsWith(root + '/') ? path.slice(root.length + 1) : path);
const changes = (w: CareWorktree) => w.staged + w.unstaged + w.untracked;
const whenAgo = (iso: string) => {
  const t = ago(iso);
  return !t ? '' : t === 'now' ? 'just now' : `${t} ago`;
};

export function JargonautPane({ ctx }: { readonly ctx: V4Ctx }) {
  const root = ctx.snap.project.repoPath;
  const care = bridge();
  const [view, setView] = useState<View>('worktrees');
  const [scan, setScan] = useState<CareScan | null>(null);
  const [heavy, setHeavy] = useState<CareHeavy[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [sizing, setSizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sweeping, setSweeping] = useState(false);
  const [swept, setSwept] = useState<string | null>(null);
  const [pendingPath, setPendingPath] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const scanSeq = useRef(0);
  const storageSeq = useRef(0);
  const sweepSeq = useRef(0);
  const rootRef = useRef(root);
  rootRef.current = root;

  const notGitRepo = Boolean(error && /not a git repository/i.test(error));

  const refresh = useCallback(() => {
    if (!care || !root || root === '.') return;
    const id = ++scanSeq.current;
    setBusy(true);
    setError(null);
    care.scan(root).then(
      (res) => { if (scanSeq.current === id) setScan(res); },
      (e: unknown) => { if (scanSeq.current === id) setError(errText(e)); },
    ).finally(() => { if (scanSeq.current === id) setBusy(false); });
  }, [care, root]);

  const measure = useCallback(() => {
    if (!care || !root || root === '.') return;
    const id = ++storageSeq.current;
    setSizing(true);
    setStorageError(null);
    care.storage(root).then(
      (res) => { if (storageSeq.current === id) setHeavy(res); },
      (e: unknown) => { if (storageSeq.current === id) setStorageError(errText(e)); },
    ).finally(() => { if (storageSeq.current === id) setSizing(false); });
  }, [care, root]);

  useEffect(() => {
    scanSeq.current += 1;
    storageSeq.current += 1;
    sweepSeq.current += 1;
    setScan(null);
    setHeavy(null);
    setError(null);
    setStorageError(null);
    setSwept(null);
    pendingRef.current = null;
    setPendingPath(null);
    setSizing(false);
    setSweeping(false);
  }, [root]);

  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => {
    if (view === 'storage' && !heavy && !sizing && storageError === null && !notGitRepo) measure();
  }, [view, heavy, sizing, storageError, notGitRepo, measure]);

  if (!care) return <Empty icon="folder" title="Housekeeping runs in the desktop app">Open SkimpCode to review worktrees, sessions and disk usage.</Empty>;
  if (!root || root === '.') return <Empty icon="folder" title="Open a project first">Housekeeping shows its worktrees, sessions and disk usage.</Empty>;

  const reveal = (p: string) => void care.reveal(p).catch((e: unknown) => ctx.toast(errText(e), 'error'));
  const act = (path: string, run: () => Promise<{ ok: boolean; reason?: string }>, done: string, after: () => void) => {
    if (pendingRef.current) return;
    const startedRoot = root;
    pendingRef.current = path;
    setPendingPath(path);
    void run().then(
      (r) => {
        if (rootRef.current !== startedRoot) return;
        if (r.ok) { ctx.toast(done); after(); } else if (r.reason) ctx.toast(r.reason, 'error');
      },
      (e: unknown) => { if (rootRef.current === startedRoot) ctx.toast(errText(e), 'error'); },
    ).finally(() => {
      if (pendingRef.current === path) pendingRef.current = null;
      setPendingPath((cur) => (cur === path ? null : cur));
    });
  };
  const sweep = () => {
    if (!care.sweep) return;
    const id = ++sweepSeq.current;
    setSweeping(true);
    setSwept(null);
    care.sweep(root).then((r) => {
      if (sweepSeq.current !== id || r.declined) return;
      setSwept(r.line);
      refresh();
      measure();
    }, (e: unknown) => {
      if (sweepSeq.current === id) ctx.toast(errText(e), 'error');
    }).finally(() => {
      if (sweepSeq.current === id) setSweeping(false);
    });
  };
  const trees = scan?.worktrees ?? [];
  const removable = trees.filter((w) => !w.main && w.merged && changes(w) === 0);
  const prFor = (branch: string | null) => (branch ? scan?.prs?.find((p) => p.branch === branch) ?? null : null);

  return (
    <div className="v4-surface vc jg" data-testid="jargonaut">
      <ViewHeader title="Housekeeping" project={ctx.snap.project.name} actions={<>
        <Btn disabled={busy || sizing} onClick={() => { refresh(); if ((view === 'storage' || heavy) && !notGitRepo) measure(); }} testId="jargonaut-refresh" icon="reset">Refresh</Btn>
      </>}>
        <p className="vc-status" role="status">
          {busy ? <><span className="vc-spin" aria-hidden="true" />Reading git…</> : scan ? (
            <>
              <b>{trees.length} worktree{trees.length === 1 ? '' : 's'}</b>
              <span>{trees.filter((w) => changes(w) > 0).length} with changes</span>
              {removable.length ? <span className="vc-good">{removable.length} ready to clean up</span> : null}
            </>
          ) : notGitRepo ? <span>Not a Git project</span> : error ? <span>Could not read project</span> : <span>Not read yet</span>}
        </p>
      </ViewHeader>
      <ViewTabs label="Housekeeping views" prefix="jargonaut" items={VIEWS} current={view} select={setView} />
      {care.sweep ? (
        <div className="jg-sweep">
          <p role="status">{sweeping ? <><span className="vc-spin" aria-hidden="true" />Checking what is safe to sweep…</> : swept ?? 'Joins finished sessions on one branch, removes their worktrees, and moves unused build folders to the Trash. Anything unsaved or in use stays.'}</p>
          <Btn cls="primary" disabled={sweeping || busy || Boolean(error)} onClick={sweep} testId="jargonaut-sweep">Auto sweep</Btn>
        </div>
      ) : null}
      {notGitRepo ? (
        <p className="vc-alert" role="alert"><b>This folder doesn’t use Git yet.</b> Housekeeping tracks Git branches, extra workspace folders, and build caches. Nothing is broken — ask your agent to initialize Git when you’re ready.</p>
      ) : error ? (
        <p className="vc-alert" role="alert"><b>Could not read this project.</b> {error}</p>
      ) : null}

      {storageError !== null && view === 'storage' && !notGitRepo && <p className="vc-alert" role="alert">Could not measure storage. {storageError} Use Refresh to retry.</p>}
      <div className="vc-body" role="tabpanel" aria-label={VIEWS.find(([id]) => id === view)?.[1]}>
        {view === 'worktrees' ? (
          <ul className="jg-list">
            {trees.map((w) => {
              const n = changes(w);
              const canRemove = !w.main && w.merged && n === 0;
              return (
                <li key={w.path} className="jg-row">
                  <div className="jg-tree">
                    {w.main ? <FolderGit2 aria-hidden="true" /> : w.merged ? <GitMerge aria-hidden="true" /> : <GitBranch aria-hidden="true" />}
                    <div className="jg-main">
                      <b>{short(scan!.root, w.path)}</b>
                      {(w.branch !== short(scan!.root, w.path) || w.lastCommit) && (
                        <span className="jg-sub">{[w.branch !== short(scan!.root, w.path) && (w.branch ?? `detached at ${w.head}`), w.lastCommit && `Last commit ${whenAgo(w.lastCommit)}`].filter(Boolean).join(' · ')}</span>
                      )}
                    </div>
                  </div>
                  <div className="jg-tags">
                    {w.main ? null : w.merged ? <span className="tag green">merged into {scan!.base}</span> : <span className="tag amber">not merged</span>}
                    {n ? <span className="tag amber">{n} {n === 1 ? 'change' : 'changes'}</span> : <span className="jg-clean">Clean</span>}
                  </div>
                  <div className="jg-actions">
                    <Btn cls="small" onClick={() => reveal(w.path)} title="Show in Finder">Reveal</Btn>
                    {w.main ? null : (
                      <Btn cls="small" disabled={!canRemove || Boolean(pendingPath)} title={canRemove ? 'Remove this extra workspace folder safely — your branch stays' : n ? 'Commit or discard unsaved changes before removing' : `Merge into ${scan!.base} before removing so no work is lost`}
                        onClick={() => act(w.path, () => care.removeWorktree(root, w.path), `Removed ${short(scan!.root, w.path)}`, refresh)}>Remove</Btn>
                    )}
                  </div>
                </li>
              );
            })}
            {scan && trees.length === 1 ? <li className="jg-empty">Only the main checkout. Agent worktrees show up here.</li> : null}
          </ul>
        ) : null}

        {view === 'sessions' ? (
          <>
            {scan?.prNote ? <p className="jg-note">{scan.prNote}</p> : null}
            <ul className="jg-list">
              {trees.map((w) => {
                const pr = prFor(w.branch);
                return (
                  <li key={w.path} className="jg-row jg-session">
                    <div className="jg-main">
                      <b>{w.branch ?? short(scan!.root, w.path)}</b>
                      <span className="jg-sub">{w.lastSubject ?? 'No commits'}{w.lastCommit ? ` · ${whenAgo(w.lastCommit)}` : ''}</span>
                      <span className="jg-sub">{w.staged} staged · {w.unstaged} unstaged · {w.untracked} untracked</span>
                    </div>
                    <div className="jg-tags">
                      {pr ? (
                        <>
                          <a className="tag" href={pr.url} target="_blank" rel="noreferrer">#{pr.number} {pr.state.toLowerCase()}</a>
                          {pr.review ? <span className={`tag ${pr.review === 'APPROVED' ? 'green' : 'amber'}`}>{pr.review.replace(/_/g, ' ').toLowerCase()}</span> : null}
                          {pr.checks ? <span className={`tag ${pr.checks === 'passing' ? 'green' : pr.checks === 'failing' ? 'accent' : 'amber'}`}>checks {pr.checks}</span> : null}
                        </>
                      ) : w.main ? null : <span className="tag">no pull request</span>}
                    </div>
                    {w.files.length ? (
                      <details className="jg-files">
                        <summary>{w.files.length}{w.files.length >= 40 ? '+' : ''} changed file{w.files.length === 1 ? '' : 's'}</summary>
                        <pre>{w.files.join('\n')}</pre>
                      </details>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}

        {view === 'storage' ? (
          sizing && !heavy ? <p className="jg-note"><span className="vc-spin" aria-hidden="true" />Measuring build and dependency folders…</p> : (
            <>
              {heavy?.length ? <p className="jg-note">{size(heavy.reduce((t, h) => t + h.kb, 0))} in build and dependency folders. Each comes back with your next install or build.</p> : null}
              <ul className="jg-list">
                {(heavy ?? []).map((h) => (
                  <li key={h.path} className="jg-row">
                    <div className="jg-main">
                      <b>{short(scan?.root ?? root, h.path)}</b>
                      <span className="jg-sub">{h.kind} in {short(scan?.root ?? root, h.worktree)}</span>
                    </div>
                    <div className="jg-tags"><span className="tag">{size(h.kb)}</span></div>
                    <div className="jg-actions">
                      <Btn cls="small" onClick={() => reveal(h.path)}>Reveal</Btn>
                      <Btn cls="small" disabled={Boolean(pendingPath)} onClick={() => act(h.path, () => care.trash(root, h.path), `Moved ${h.kind} to the Trash`, measure)}>Move to Trash</Btn>
                    </div>
                  </li>
                ))}
                {heavy && !heavy.length ? <li className="jg-empty">No build or dependency folders found.</li> : null}
              </ul>
            </>
          )
        ) : null}
      </div>
    </div>
  );
}
