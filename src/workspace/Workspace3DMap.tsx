import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import {
  AlertTriangle,
  ChevronDown,
  FileDiff,
  FolderGit2,
  GitBranch,
  LoaderCircle,
  Orbit,
  RefreshCw,
} from 'lucide-react';
import type {
  AtlasArchaeology,
  AtlasData,
  AtlasFog,
  AtlasRoute,
  AtlasTimeline,
} from './morf/apps/desktop/shared/code-atlas';
import type { CodeMapHit, CodeMapImpact, HubBridge } from './morf/apps/desktop/shared/hub-api';
import type { AtlasFileInspection } from './morf/apps/desktop/src/components/CodeAtlas';
import { errorMessage } from './morf/apps/desktop/src/lib/format';
import './workspace-3d-map.css';

const CodeAtlas = lazy(async () => ({
  default: (await import('./morf/apps/desktop/src/components/CodeAtlas')).CodeAtlas,
}));

const NO_ACTIVITY: readonly [] = [];

type WorktreeRow = Awaited<ReturnType<HubBridge['listWorktrees']>>[number];
type GitDiffSummary = Awaited<ReturnType<HubBridge['gitDiff']>>;

interface AtlasReplies {
  readonly data: AtlasData;
  readonly search: readonly CodeMapHit[];
  readonly impact: CodeMapImpact;
  readonly route: AtlasRoute;
  readonly fog: AtlasFog;
  readonly timeline: AtlasTimeline;
  readonly history: AtlasArchaeology;
  readonly file: AtlasFileInspection;
}

type AtlasBridge = HubBridge & {
  atlasQuery?<K extends keyof AtlasReplies>(
    root: string,
    op: K,
    a?: unknown,
    b?: unknown,
  ): Promise<AtlasReplies[K]>;
  atlasRevealFile?(root: string, file: string): Promise<void>;
};

export interface Workspace3DMapProps {
  readonly bridge: HubBridge;
  readonly root: string;
  readonly onOpen: (root: string) => void;
}

interface BoundaryProps {
  readonly resetKey: string;
  readonly data: AtlasData | null;
  readonly onOpenFile: (file: string) => void;
  readonly onRetry: () => void;
  readonly children: ReactNode;
}

interface BoundaryState {
  readonly error: Error | null;
}

/**
 * Isolates WebGL / Three.js rendering crashes so the workspace never goes blank
 * in headless or GPU-constrained environments.
 */
class AtlasErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Error is rendered in the fallback UI; avoid spamming unhandled exceptions.
  }

  override componentDidUpdate(prevProps: BoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  override render(): ReactNode {
    if (!this.state.error) return this.props.children;
    const { data, onOpenFile, onRetry } = this.props;
    return (
      <div className="jw-3dmap__fallback" role="alert">
        <div className="jw-3dmap__fallback-head">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>3D Space Map renderer unavailable</strong>
            <p>{errorMessage(this.state.error)}</p>
          </div>
          <button
            type="button"
            className="btn btn--primary btn--sm"
            onClick={() => {
              this.setState({ error: null });
              onRetry();
            }}
          >
            Retry 3D view
          </button>
        </div>
        {data && data.modules.length > 0 ? (
          <div className="jw-3dmap__fallback-list" aria-label="Modules fallback index">
            {data.modules.map((mod) => (
              <details key={mod.id} className="jw-3dmap__fallback-mod">
                <summary>
                  <span className="jw-3dmap__swatch" style={{ background: mod.color }} aria-hidden="true" />
                  <strong>{mod.name}</strong>
                  <span className="jw-3dmap__fallback-meta">
                    {mod.files.length} files · {mod.symbols} symbols
                  </span>
                </summary>
                <ul>
                  {mod.files.slice(0, 40).map((file) => (
                    <li key={file}>
                      <button type="button" onClick={() => onOpenFile(file)}>
                        <code>{file}</code>
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            ))}
          </div>
        ) : null}
      </div>
    );
  }
}

export function Workspace3DMap({ bridge, root, onOpen }: Workspace3DMapProps) {
  const atlas = bridge as AtlasBridge;
  const [data, setData] = useState<AtlasData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [trees, setTrees] = useState<readonly WorktreeRow[] | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [treesOpen, setTreesOpen] = useState(false);

  const [diff, setDiff] = useState<GitDiffSummary | null>(null);
  const [diffOpen, setDiffOpen] = useState(false);
  const [focusReq, setFocusReq] = useState<{ readonly file: string; readonly line?: number; readonly seq: number } | null>(null);

  const [retrySeq, setRetrySeq] = useState(0);
  const treesAnchor = useRef<HTMLDivElement | null>(null);
  const diffAnchor = useRef<HTMLDivElement | null>(null);
  const loadSeq = useRef(0);

  const queryAtlas = useCallback(
    async <K extends keyof AtlasReplies>(op: K, a?: unknown, b?: unknown): Promise<AtlasReplies[K]> => {
      if (typeof atlas.atlasQuery !== 'function') {
        throw new Error('The 3D Space Map bridge is unavailable in this window.');
      }
      return atlas.atlasQuery(root, op, a, b);
    },
    [atlas, root],
  );

  const loadMap = useCallback(
    async (refresh: boolean) => {
      const id = ++loadSeq.current;
      setLoading(true);
      setError(null);
      try {
        const next = await queryAtlas('data', refresh);
        if (id === loadSeq.current) setData(next);
      } catch (err) {
        if (id === loadSeq.current) setError(errorMessage(err));
      } finally {
        if (id === loadSeq.current) setLoading(false);
      }
    },
    [queryAtlas],
  );

  const loadWorktrees = useCallback(async () => {
    setTreeLoading(true);
    setTreeError(null);
    try {
      const rows = await bridge.listWorktrees(root);
      setTrees(rows);
    } catch (err) {
      setTreeError(errorMessage(err));
    } finally {
      setTreeLoading(false);
    }
  }, [bridge, root]);

  const loadDiff = useCallback(async () => {
    try {
      const result = await bridge.gitDiff(root);
      setDiff(result);
    } catch {
      setDiff(null);
    }
  }, [bridge, root]);

  useEffect(() => {
    setData(null);
    setNotice(null);
    setTreesOpen(false);
    setDiffOpen(false);
    void loadMap(false);
    void loadWorktrees();
    void loadDiff();
  }, [root, loadMap, loadWorktrees, loadDiff]);

  useEffect(() => {
    if (!treesOpen && !diffOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (treesOpen && !treesAnchor.current?.contains(target)) setTreesOpen(false);
      if (diffOpen && !diffAnchor.current?.contains(target)) setDiffOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTreesOpen(false);
        setDiffOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [treesOpen, diffOpen]);

  const revealFile = useCallback(
    (file: string) => {
      setNotice(null);
      if (typeof atlas.atlasRevealFile !== 'function') {
        setNotice('Revealing files is unavailable in this window.');
        return;
      }
      void atlas.atlasRevealFile(root, file).catch((err) => setNotice(errorMessage(err)));
    },
    [atlas, root],
  );

  const dirtyFiles = useMemo(() => {
    const out = new Set<string>();
    for (const file of diff?.files ?? []) out.add(file.path);
    return out;
  }, [diff]);

  const activeTree = useMemo(
    () => trees?.find((tree) => tree.path === root) ?? null,
    [trees, root],
  );
  const activeBranch = activeTree?.branch ?? diff?.branch ?? activeTree?.name ?? null;

  const rebuildAll = () => {
    void loadMap(true);
    void loadWorktrees();
    void loadDiff();
  };

  const jumpToFile = (file: string, line?: number) => {
    setDiffOpen(false);
    setFocusReq((prev) => ({ file, line, seq: (prev?.seq ?? 0) + 1 }));
  };

  const onSearchSymbols = useCallback((query: string) => queryAtlas('search', query), [queryAtlas]);
  const onImpact = useCallback((target: { file?: string; symbolId?: string }) => queryAtlas('impact', target), [queryAtlas]);
  const onRoute = useCallback((from: string, to: string) => queryAtlas('route', from, to), [queryAtlas]);
  const onFog = useCallback(() => queryAtlas('fog'), [queryAtlas]);
  const onTimeline = useCallback(() => queryAtlas('timeline'), [queryAtlas]);
  const onArchaeology = useCallback((target: string) => queryAtlas('history', target), [queryAtlas]);
  const onInspectFile = useCallback((file: string, line?: number) => queryAtlas('file', file, line), [queryAtlas]);

  return (
    <section className="jw-3dmap" aria-label="3D Space Map">
      <header className="jw-3dmap__bar">
        <div className="jw-3dmap__title-group">
          <span className="jw-3dmap__beacon" aria-hidden="true">
            <Orbit size={15} />
          </span>
          <div className="jw-3dmap__headline">
            <h2>3D Space Map</h2>
            <div className="jw-3dmap__stats">
              {data ? (
                <>
                  <span><b>{data.modules.length}</b> modules</span>
                  <span><b>{data.totalFiles.toLocaleString('en-US')}</b> files</span>
                  <span><b>{data.totalSymbols.toLocaleString('en-US')}</b> symbols</span>
                  <span><b>{data.edges.length}</b> links</span>
                </>
              ) : (
                <span>{loading ? 'Indexing repository graph…' : 'Repository graph unavailable'}</span>
              )}
            </div>
          </div>
        </div>

        <div className="jw-3dmap__controls">
          {diff && diff.files.length > 0 ? (
            <div className="jw-3dmap__anchor" ref={diffAnchor}>
              <button
                type="button"
                className={`jw-3dmap__pill jw-3dmap__pill--ember${diffOpen ? ' is-open' : ''}`}
                aria-expanded={diffOpen}
                aria-haspopup="menu"
                title="Jump to uncommitted working-tree files on the 3D map"
                onClick={() => {
                  setTreesOpen(false);
                  setDiffOpen((open) => !open);
                }}
              >
                <FileDiff size={13} aria-hidden="true" />
                <span>{diff.files.length} changed</span>
                <ChevronDown size={12} aria-hidden="true" />
              </button>
              {diffOpen ? (
                <div className="jw-3dmap__popover" role="menu" aria-label="Working tree changes">
                  <div className="jw-3dmap__popover-head">
                    <span>Working tree · +{diff.totalAdditions} −{diff.totalDeletions}</span>
                    <button type="button" className="jw-3dmap__popover-refresh" onClick={() => void loadDiff()}>
                      Refresh
                    </button>
                  </div>
                  <ul className="jw-3dmap__popover-list">
                    {diff.files.slice(0, 40).map((file) => (
                      <li key={file.path}>
                        <button
                          type="button"
                          role="menuitem"
                          className="jw-3dmap__popover-item"
                          onClick={() => jumpToFile(file.path)}
                        >
                          <span className="jw-3dmap__popover-primary mono">{file.path}</span>
                          <span className="jw-3dmap__popover-meta mono">
                            +{file.additions} −{file.deletions}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="jw-3dmap__anchor" ref={treesAnchor}>
            <button
              type="button"
              className={`jw-3dmap__pill${treesOpen ? ' is-open' : ''}`}
              aria-expanded={treesOpen}
              aria-haspopup="menu"
              title="Switch Git worktree"
              onClick={() => {
                setDiffOpen(false);
                setTreesOpen((open) => {
                  if (!open) void loadWorktrees();
                  return !open;
                });
              }}
            >
              <GitBranch size={13} aria-hidden="true" />
              <span className="jw-3dmap__branch mono">{activeBranch ?? 'Worktrees'}</span>
              {trees && trees.length > 0 ? (
                <span className="jw-3dmap__count">{trees.length}</span>
              ) : null}
              <ChevronDown size={12} aria-hidden="true" />
            </button>
            {treesOpen ? (
              <div className="jw-3dmap__popover jw-3dmap__popover--trees" role="menu" aria-label="Git worktrees">
                <div className="jw-3dmap__popover-head">
                  <span>
                    <FolderGit2 size={13} aria-hidden="true" /> Git worktrees
                  </span>
                  <button
                    type="button"
                    className="jw-3dmap__popover-refresh"
                    disabled={treeLoading}
                    onClick={() => void loadWorktrees()}
                  >
                    {treeLoading ? 'Reading…' : 'Refresh'}
                  </button>
                </div>
                {treeError ? (
                  <p className="jw-3dmap__popover-error" role="alert">{treeError}</p>
                ) : !trees ? (
                  <p className="jw-3dmap__popover-note" role="status">Reading worktrees…</p>
                ) : !trees.length ? (
                  <p className="jw-3dmap__popover-note">No Git worktrees found for this folder.</p>
                ) : (
                  <ul className="jw-3dmap__popover-list">
                    {trees.map((tree) => {
                      const current = tree.path === root;
                      return (
                        <li key={tree.path}>
                          <button
                            type="button"
                            role="menuitem"
                            className={`jw-3dmap__popover-item${current ? ' is-current' : ''}`}
                            disabled={current || tree.prunable}
                            onClick={() => {
                              setTreesOpen(false);
                              onOpen(tree.path);
                            }}
                          >
                            <span className="jw-3dmap__tree-top">
                              <strong>{tree.branch ?? tree.name}</strong>
                              <span className="jw-3dmap__tree-tags">
                                {current ? <span className="jw-3dmap__tag jw-3dmap__tag--ember">Active</span> : null}
                                {tree.isMain ? <span className="jw-3dmap__tag">Main</span> : null}
                                {tree.prunable ? <span className="jw-3dmap__tag">Prunable</span> : null}
                              </span>
                            </span>
                            <code className="jw-3dmap__tree-path">{tree.path}</code>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            className="jw-3dmap__pill jw-3dmap__pill--action"
            disabled={loading}
            onClick={rebuildAll}
            title="Rebuild the 3D code graph and refresh worktrees"
          >
            <RefreshCw size={13} className={loading ? 'jw-3dmap__spin' : undefined} aria-hidden="true" />
            <span>{loading ? 'Mapping…' : 'Rebuild'}</span>
          </button>
        </div>
      </header>

      {notice ? (
        <div className="jw-3dmap__alert" role="alert">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      ) : null}

      <div className="jw-3dmap__body">
        <AtlasErrorBoundary
          resetKey={`${root}:${retrySeq}`}
          data={data}
          onOpenFile={revealFile}
          onRetry={() => {
            setRetrySeq((n) => n + 1);
            void loadMap(false);
          }}
        >
          <div className="atlas-map">
            <Suspense
              fallback={
                <div className="jw-3dmap__loading" role="status">
                  <LoaderCircle size={18} className="jw-3dmap__spin" aria-hidden="true" />
                  <span>Loading 3D Space Map…</span>
                </div>
              }
            >
              <CodeAtlas
                data={data}
                loading={loading}
                error={error}
                activity={NO_ACTIVITY}
                dirtyFiles={dirtyFiles}
                focusFileRequest={focusReq}
                onOpenFile={revealFile}
                onInspectFile={onInspectFile}
                onSearchSymbols={onSearchSymbols}
                onImpact={onImpact}
                onRoute={onRoute}
                onFog={onFog}
                onTimeline={onTimeline}
                onArchaeology={onArchaeology}
              />
            </Suspense>
          </div>
        </AtlasErrorBoundary>
      </div>
    </section>
  );
}
