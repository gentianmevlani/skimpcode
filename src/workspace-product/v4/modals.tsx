import { Fragment, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { WorkspaceStarter } from '../../../shared/workspace-starters';
import { MODES, V4_PAGES, errText, type V4Ctx } from './model';
import { islxDesktop, type GithubRepo, type GithubStatus } from './desktop';
import { startFrom } from './starters';
import { UpgradeButton, useSeatLocked } from './upgrade';
import { Icon, ago, clock, useListNav } from './ui';
import { AbilitiesPanel } from './abilities';
import { PullRequestPanel } from './pull-request';
import { SourceControlPanel } from './source-control';
import { MemoryPanel } from './memory-panel';
import { ModalHead, ViewTabs } from './workspace-views';
import type { SavedTarget } from './saved-functions';
import { FindInFiles } from './semantic-search';

import { requestBusiness } from './pages';
export interface LocalEvent {
  readonly label: string;
  readonly detail: string;
  readonly mode: string;
  readonly time: string;
}

export type V4Modal =
  | { readonly kind: 'command' }
  | { readonly kind: 'abilities'; readonly saved?: SavedTarget }
  | { readonly kind: 'activity'; readonly local: readonly LocalEvent[] }
  | { readonly kind: 'new-workspace'; readonly source?: 'local' | 'github' | 'template' }
  | { readonly kind: 'open-file'; readonly onPick: (path: string) => void }
  | { readonly kind: 'find' }
  | { readonly kind: 'pull-request' }
  | { readonly kind: 'source-control' }
  | { readonly kind: 'memory' }

export function CommandPalette({ ctx, modal }: { readonly ctx: V4Ctx; readonly modal: V4Modal }) {
  const [locked, setLocked] = useState(false);
  const opener = useRef(document.activeElement);
  useEffect(() => () => {
    if (opener.current instanceof HTMLElement && opener.current.isConnected && document.activeElement === document.body) {
      opener.current.focus({ preventScroll: true });
    }
  }, []);
  useEffect(() => setLocked(false), [modal]);
  // Each kind may focus its own first field; otherwise the dialog itself takes the keyboard.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!box.current?.contains(document.activeElement)) box.current?.focus({ preventScroll: true }); }, [modal.kind]);
  const close = () => {
    if (!locked) ctx.modal(null);
  };
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`modal ${modal.kind === 'abilities' ? 'modal-wide' : ''}`} role="dialog" aria-modal="true" ref={box} tabIndex={-1}
        aria-label={modal.kind === 'command' ? 'Command palette' : undefined}
        data-modal-locked={locked || undefined}
        onKeyDown={(event) => {
          if (event.key !== 'Tab' || event.defaultPrevented) return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>(
            'button:enabled, input:enabled, textarea:enabled, select:enabled, a[href], [tabindex="0"]',
          )].filter(el => el.tabIndex >= 0 && el.getClientRects().length);
          const edge = event.shiftKey ? items[0] : items.at(-1);
          if (document.activeElement === edge) {
            event.preventDefault();
            (event.shiftKey ? items.at(-1) : items[0])?.focus();
          }
        }}>
        {modal.kind === 'abilities' ? <AbilitiesPanel ctx={ctx} saved={modal.saved} /> : null}
        {modal.kind === 'command' ? <Commands ctx={ctx} /> : null}
        {modal.kind === 'activity' ? <Activity ctx={ctx} local={modal.local} /> : null}
        {modal.kind === 'new-workspace' ? <NewWorkspace ctx={ctx} initial={modal.source} onBusyChange={setLocked} /> : null}
        {modal.kind === 'open-file' ? <OpenFile ctx={ctx} onPick={modal.onPick} /> : null}
        {modal.kind === 'find' ? <FindInFiles ctx={ctx} /> : null}
        {modal.kind === 'pull-request' ? <PullRequestPanel ctx={ctx} /> : null}
        {modal.kind === 'source-control' ? <SourceControlPanel ctx={ctx} /> : null}
        {modal.kind === 'memory' ? <MemoryPanel ctx={ctx} /> : null}
      </div>
    </div>
  );
}

interface Row {
  readonly title: string;
  readonly detail: string;
  readonly icon: string;
  /** Other words people search for. Never shown. */
  readonly words?: string;
  run(): void;
}

function SearchList({ title, placeholder, rows }: { readonly title: string; readonly placeholder: string; readonly rows: readonly Row[] }) {
  const [q, setQ] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const asked = q.trim().toLowerCase().split(/\s+/);
  const shown = rows.filter((r) => { const text = `${r.title} ${r.detail} ${r.words ?? ''}`.toLowerCase(); return asked.every((word) => text.includes(word)); }).slice(0, 60);
  const nav = useListNav({
    count: shown.length,
    open: true,
    onSelect: (i) => shown[i]?.run(),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    (shown[nav.active] ?? shown[0])?.run();
  };
  return (
    <>
      <h2 className="palette-title">{title}</h2>
      <form className="palette-search" onSubmit={submit}>
        <label className="search-input">
          <Icon name="search" />
          <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); nav.setActive(0); }} onKeyDown={nav.onKeyDown} placeholder={placeholder} aria-label={placeholder}
            role="combobox" aria-expanded aria-controls="palette-results" aria-activedescendant={shown.length ? `palette-row-${nav.active}` : undefined} />
        </label>
      </form>
      <div className="palette-results" id="palette-results" role="listbox" aria-label={title}>
        {shown.length === 0 ? <div className="empty" role="status">{q.trim() ? `Nothing matches “${q.trim()}”.` : 'Nothing to show yet.'}</div> : null}
        {shown.map((r, i) => (
          <button
            key={`${r.title}:${r.detail}`}
            ref={nav.setItemRef(i)}
            type="button"
            role="option"
            id={`palette-row-${i}`}
            aria-selected={i === nav.active}
            className={`modal-row${i === nav.active ? ' highlighted' : ''}`}
            onMouseMove={() => nav.setActive(i)}
            onClick={r.run}
          >
            <Icon name={r.icon} />
            <span className="stretch">
              <strong>{r.title}</strong>
              <br />
              <span className="tiny">{r.detail}</span>
            </span>
            <Icon name="arrowright" />
          </button>
        ))}
      </div>
      <div className="palette-footer" aria-hidden="true">
        <span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span>
        <span><kbd>↵</kbd> Open</span>
        <span><kbd>Esc</kbd> Close</span>
      </div>
    </>
  );
}

function Commands({ ctx }: { readonly ctx: V4Ctx }) {
  const done = (fn: () => void) => () => {
    ctx.modal(null);
    fn();
  };
  const rows: Row[] = [
    ...V4_PAGES.map(([id, title, detail]) => ({ title, detail, icon: id, run: done(() => ctx.go(id)) })),
    { title: 'My Business', detail: 'Customers, jobs and money, kept on this Mac', icon: 'business', run: done(() => { requestBusiness(); ctx.go('workspaces'); }) },
    {
      title: 'New conversation',
      detail: `Start a thread in ${ctx.snap.project.name}`,
      icon: 'plus',
      words: 'chat task message',
      run: done(() => {
        void ctx.client.createConversation('New thread');
        ctx.go('work');
      }),
    },
    { title: 'Open or create a workspace', detail: 'Folder, path or template', words: 'project repository clone import github', icon: 'folder', run: () => ctx.modal({ kind: 'new-workspace' }) },
    { title: 'Open a file', detail: `Search the files in ${ctx.snap.project.name}`, icon: 'file', run: () => ctx.modal({ kind: 'open-file', onPick: (path) => void ctx.openFileIn(ctx.snap.project.repoPath, path) }) },
    { title: 'Search in files', detail: `Find words, or a meaning, inside the files in ${ctx.snap.project.name}`, words: 'find grep text code', icon: 'search', run: () => ctx.modal({ kind: 'find' }) },
    { title: 'Project memory', detail: 'What every agent is told about this project', words: 'rules notes instructions remember', icon: 'file', run: () => ctx.modal({ kind: 'memory' }) },
    { title: 'Abilities', detail: 'Skills, pipelines and reflexes you can run', icon: 'spark', run: () => ctx.modal({ kind: 'abilities' }) },
    ...MODES.filter((m) => m.id !== 'engineering').map((m) => ({ title: m.title, detail: m.detail, icon: m.icon, run: done(() => ctx.openMode(m.id)) })),
    { title: 'Settings', detail: 'Account, plan, models and preferences', words: 'options configuration', icon: 'settings', run: done(() => ctx.openSettings()) },
    { title: 'Models and keys', detail: 'Which agents and models SkimpCode can use', words: 'api provider', icon: 'settings', run: done(() => ctx.openSettings('providers')) },
    { title: 'Appearance', detail: 'Theme, text size and layout', words: 'dark light mode color font', icon: 'palette', run: done(() => ctx.openSettings('appearance')) },
    { title: 'Keyboard shortcuts', detail: 'Every key SkimpCode listens to', words: 'hotkeys keybindings', icon: 'keyboard', run: done(() => ctx.openSettings('shortcuts')) },
    { title: 'Data and privacy', detail: 'What is kept on this Mac, and deleting it', words: 'delete account export storage', icon: 'database', run: done(() => ctx.openSettings('data')) },
  ];
  rows.push({ title: 'Email support', detail: 'support@skimpcode.com', words: 'help contact problem bug feedback', icon: 'external', run: done(() => void window.open('mailto:support@skimpcode.com')) });
  return <SearchList title="Search" placeholder="Search pages and actions" rows={rows} />;
}

function OpenFile({ ctx, onPick }: { readonly ctx: V4Ctx; readonly onPick: (path: string) => void }) {
  useEffect(() => {
    if (ctx.snap.repoFiles.length === 0) void ctx.client.listWorkspaceFiles(true);
  }, [ctx]);
  const rows: Row[] = ctx.snap.repoFiles.map((p) => ({
    title: p.split('/').pop() ?? p,
    detail: p,
    icon: 'file',
    run: () => {
      ctx.modal(null);
      onPick(p);
    },
  }));
  return <SearchList title="Open file" placeholder={`Search ${ctx.snap.repoFiles.length} ${ctx.snap.repoFiles.length === 1 ? 'file' : 'files'} in ${ctx.snap.project.name}`} rows={rows} />;
}

function Activity({ ctx, local }: { readonly ctx: V4Ctx; readonly local: readonly LocalEvent[] }) {
  const events = useMemo(() => {
    const ledger = ctx.snap.timeline.events.map((e) => ({
      label: e.transitionType.replace(/_/g, ' ').toLowerCase(),
      detail: `${e.actor} · ${e.changedEntities.map((c) => `${c.entityType}:${c.entityId}`).slice(0, 2).join(', ')}`,
      mode: `ledger #${e.seq}`,
      time: e.timestamp,
    }));
    return [...local, ...ledger].sort((a, b) => (a.time < b.time ? 1 : -1)).slice(0, 80);
  }, [ctx.snap.timeline.events, local]);
  return (
    <>
      <ModalHead title="Workspace activity" close={() => ctx.modal(null)}>Ledger events from the runtime and local actions from every mode.</ModalHead>
      <div className="activity-history">
        {events.length === 0 ? <div className="empty">Ask for something, edit a file or run an experiment to build history.</div> : null}
        {events.map((e, i) => (
          <div className="list-row" key={`${e.time}:${i}`}>
            <span className="activity-indicator" />
            <div className="stretch">
              <strong>{e.label}</strong>
              <p>{e.detail}</p>
              <span className="tiny dim">
                {e.mode} · {clock(e.time)}
              </span>
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

type Source = 'local' | 'github' | 'template';

function NewWorkspace({
  ctx,
  initial = 'local',
  onBusyChange,
}: {
  readonly ctx: V4Ctx;
  readonly initial?: Source;
  readonly onBusyChange?: (busy: boolean) => void;
}) {
  const desk = islxDesktop();
  const [source, setSource] = useState<Source>(initial);
  const [path, setPath] = useState('');
  const [starters, setStarters] = useState<readonly WorkspaceStarter[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = ctx.snap.project.repoPath;
  const locked = useSeatLocked();

  useEffect(() => {
    onBusyChange?.(busy !== null);
    return () => onBusyChange?.(false);
  }, [busy, onBusyChange]);

  useEffect(() => {
    if (source !== 'template' || starters) return;
    const list = window.islx?.listStarters?.();
    if (!list) {
      setStarters([]);
      return;
    }
    void list.then(
      (rows) => setStarters((rows as readonly WorkspaceStarter[] | undefined) ?? []),
      () => setStarters([]),
    );
  }, [source, starters]);

  const open = async (target: string) => {
    if (!target.trim()) return;
    // Stays open, with what was typed, until the project is open.
    if (await ctx.openProject(target.trim(), () => setError('There is no folder at that path. Check the spelling, or choose the folder instead.'))) ctx.modal(null);
  };
  const run = async (label: string, job: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await job();
    } catch (e) {
      const msg = errText(e);
      setError(msg);
      ctx.toast(msg);
    } finally {
      setBusy(null);
    }
  };

  const chooseFolder = () =>
    run('folder', async () => {
      const picked = await desk?.pickFolder(here);
      if (picked) await open(picked);
    });
  const chooseFile = () =>
    run('file', async () => {
      const picked = await desk?.pickFile(here);
      if (!picked) return;
      ctx.modal(null);
      await ctx.openFileIn(picked.root, picked.relPath);
    });
  const fromStarter = (starter: WorkspaceStarter) => run(starter.slug, async () => { await startFrom(ctx, starter); });

  return (
    <div className="v4-open-ws" data-testid="open-workspace">
      <ModalHead title="Open a workspace" close={() => ctx.modal(null)} locked={busy !== null}>
        A workspace is a project folder. Conversations, changes and evidence stay with it.
      </ModalHead>
      <ViewTabs label="Where the workspace comes from" prefix="open-source" current={source} select={setSource}
        items={[['local', 'This Mac'], ['github', 'GitHub'], ['template', 'Template']]} />

      {source === 'local' ? (
        <>
          <div className="v4-open-choices">
            <button type="button" className="v4-open-choice" onClick={() => void chooseFolder()} disabled={!desk || busy !== null} data-testid="choose-folder-btn">
              <Icon name="folder" />
              <span>
                <b>{busy === 'folder' ? 'Opening…' : 'Choose folder…'}</b>
                <small>Open a project folder or repository</small>
              </span>
            </button>
            <button type="button" className="v4-open-choice" onClick={() => void chooseFile()} disabled={!desk || busy !== null} data-testid="choose-file-btn">
              <Icon name="file" />
              <span>
                <b>{busy === 'file' ? 'Opening…' : 'Open a file…'}</b>
                <small>Opens its project here, and the file in your usual app</small>
              </span>
            </button>
          </div>
          {!desk ? <p className="tiny dim">The folder and file pickers need the desktop app.</p> : null}
          <form
            className="form-field"
            onSubmit={(e) => {
              e.preventDefault();
              void run('path', () => open(path));
            }}
          >
            <span className="field-label">Or enter a path</span>
            <div className="row">
              <input className="stretch" value={path} onChange={(e) => setPath(e.target.value)} placeholder="~/code/project" aria-label="Project path" />
              <button type="submit" className="btn" disabled={busy !== null || !path.trim()}>
                Open
              </button>
            </div>
          </form>
        </>
      ) : null}

      {source === 'github' ? <GithubSource ctx={ctx} /> : null}

      {source === 'template' ? (
        <>
          {starters === null ? <div className="empty">Loading templates…</div> : null}
          {starters?.length === 0 ? <div className="empty">No templates in this build.</div> : null}
          {locked && starters?.length ? <p className="row smalltext" data-testid="templates-locked"><span className="stretch">Templates and ready-made apps come with Agent SKIM1.0. A blank project is free.</span><UpgradeButton toast={ctx.toast} /></p> : null}
          {starters?.map((s, i) => (
            <Fragment key={`${s.kind}-${s.slug}`}>
            {i === 0 || starters[i - 1]!.category !== s.category ? <div className="field-label">{s.category}</div> : null}
            <button type="button" className="modal-row" disabled={busy !== null || (locked && s.kind !== 'blank')} onClick={() => void fromStarter(s)}>
              <Icon name="layout" />
              <span className="stretch">
                <strong>{s.name}</strong>
                <br />
                <span className="tiny">{busy === s.slug ? 'Creating…' : s.tagline}</span>
              </span>
              <Icon name="arrowright" />
            </button>
            </Fragment>
          ))}
        </>
      ) : null}
      {error ? (
        <p className="amber-text smalltext" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** GitHub: connect (saved token or the GitHub CLI sign-in), search your repositories, clone one and open it. */
function GithubSource({ ctx }: { readonly ctx: V4Ctx }) {
  const desk = islxDesktop();
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [repos, setRepos] = useState<readonly GithubRepo[] | null>(null);
  const [q, setQ] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (force = false) => {
    if (!desk) return;
    setError(null);
    const s = await desk.githubStatus(force);
    setStatus(s);
    if (!s.connected) return;
    const r = await desk.githubRepos(force);
    if (r.ok) setRepos(r.repos);
    else setError(r.reason);
  };
  useEffect(() => {
    void load().catch((e: unknown) => setError(errText(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async () => {
    if (!desk || !token.trim()) return;
    setBusy('connect');
    try {
      await desk.setProviderKey('github', token.trim());
      setToken('');
      await load(true);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };
  const clone = async (repo: GithubRepo) => {
    if (!desk) return;
    setBusy(repo.fullName);
    setError(null);
    try {
      const res = await desk.githubClone(repo.fullName);
      if (!res) return;
      if (!res.ok) {
        setError(res.reason);
        return;
      }
      ctx.modal(null);
      await ctx.openProject(res.root);
      ctx.toast(res.existed ? `Opened your existing clone of ${repo.fullName}.` : `Cloned ${repo.fullName} into ${res.root}.`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  if (!desk) return <div className="empty">GitHub needs the desktop app.</div>;
  if (!status) return <div className="empty">Checking GitHub…</div>;

  const needle = q.trim().toLowerCase();
  const shown = (repos ?? []).filter((r) => !needle || `${r.fullName} ${r.description}`.toLowerCase().includes(needle)).slice(0, 80);
  const via = status.source === 'gh-cli' ? 'GitHub CLI' : status.source === 'stored' ? 'saved token' : 'GITHUB_TOKEN';

  return (
    <div className="v4-gh" data-testid="github-source">
      {status.connected ? (
        <>
          <div className="v4-gh-who">
            <Icon name="github" />
            <span className="stretch">
              Signed in as <b>@{status.login}</b> <span className="dim">· {via}</span>
            </span>
            <button type="button" className="icon-btn" title="Refresh repositories" aria-label="Refresh repositories" onClick={() => void load(true)} disabled={busy !== null}>
              <Icon name="refresh" />
            </button>
          </div>
          <div className="search-input">
            <Icon name="search" />
            <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${repos?.length ?? ''} repositories`} aria-label="Search repositories" data-testid="github-search" />
          </div>
          <div className="v4-gh-list" role="list">
            {repos === null ? <div className="empty">Loading repositories…</div> : null}
            {repos !== null && shown.length === 0 ? <div className="empty" role="status">{q.trim() ? `No repositories match “${q.trim()}”.` : 'No repositories in this account yet.'}</div> : null}
            {shown.map((r) => (
              <button key={r.fullName} type="button" role="listitem" className="modal-row" disabled={busy !== null} onClick={() => void clone(r)} data-testid="github-repo">
                <Icon name={r.private ? 'lock' : 'git'} />
                <span className="stretch">
                  <strong>{r.fullName}</strong>
                  {r.archived ? <span className="tag">archived</span> : null}
                  <br />
                  <span className="tiny">{busy === r.fullName ? 'Cloning… large repositories take a while' : r.description || `${r.defaultBranch}${r.pushedAt ? ` · pushed ${ago(r.pushedAt)}` : ''}`}</span>
                </span>
                <Icon name="arrowright" />
              </button>
            ))}
          </div>
          <p className="tiny dim">Picking a repository asks where to clone it, then opens it. An existing clone in that folder is reused.</p>
        </>
      ) : (
        <div className="v4-gh-connect" data-testid="github-connect">
          <b>Connect GitHub</b>
          <p className="muted smalltext">
            {status.reason ??
              'Sign in once with the GitHub CLI (gh auth login) and SkimpCode picks it up, or paste a fine-grained token with read access to your repositories.'}
          </p>
          <div className="row">
            <input className="stretch mono" type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_… or ghp_…" aria-label="GitHub token" />
            <button type="button" className="btn primary" onClick={() => void connect()} disabled={!token.trim() || busy !== null}>
              {busy === 'connect' ? 'Connecting…' : 'Connect'}
            </button>
            <button type="button" className="btn" onClick={() => void load(true)} disabled={busy !== null} title="Check the GitHub CLI sign-in again">
              Retry
            </button>
          </div>
          <p className="tiny dim">The token is encrypted with the macOS Keychain and stays in the main process.</p>
        </div>
      )}
      {error ? (
        <p className="amber-text smalltext" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
