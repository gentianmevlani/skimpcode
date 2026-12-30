// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';

import type { AtlasArchaeology, AtlasData, AtlasFog, AtlasModule, AtlasRoute, AtlasTimeline } from '../../shared/code-atlas';
import type { CodeMapHit, CodeMapImpact } from '../../shared/hub-api';
import { usePrefersReducedMotion } from '../hooks/useNow';
import { errorMessage, formatRelative, pluralize, shortHash } from '../lib/format';
import { fromFile, selectionStore, useSelection } from '../lib/selection';
import {
  ACTIVITY_COLORS,
  FOG_COLORS,
  FOG_NOT_ASSESSED,
  RISK_COLORS,
  activityStrength,
  aggregateActivity,
  baseName,
  buildFileIndex,
  fogByFile,
  fogByModule,
  fogColor,
  fogVisibility,
  heatColor,
  impactShape,
  parseRouteQuery,
  resolveFile,
  riskBand,
  routeShape,
  shortPath,
  sortCommits,
  timelineHeat,
  timelineSummary,
  touchedFiles,
  type ActivityMark,
  type FileIndex,
  type RiskBand,
  type Verdict,
} from './code-atlas/layout';
import { AtlasScene, webglAvailable, type AtlasHit, type AtlasOverlay } from './code-atlas/scene';
import { LoaderCircle } from 'lucide-react';

// Jargonaut: animated spinner using lucide-react.
const Spinner = ({ label = 'Loading' }) => <LoaderCircle className="code-atlas__spin" size={15} role="status" aria-label={label} />;
import '../styles/code-atlas.css';

export type AtlasMode = 'explore' | 'impact' | 'route' | 'fog' | 'timeline';

const MODES: readonly { readonly id: AtlasMode; readonly label: string; readonly hint: string }[] = [
  { id: 'explore', label: 'Explore', hint: 'Modules sized by symbols, linked by what they import' },
  { id: 'impact', label: 'Blast radius', hint: 'What depends on a symbol or file' },
  { id: 'route', label: 'Route', hint: 'The shortest dependency path between two points' },
  { id: 'fog', label: 'Fog', hint: 'Code no entry point, test or recent change reaches' },
  { id: 'timeline', label: 'Time travel', hint: 'Where recent commits landed' },
];

const BAND_LABEL: Record<RiskBand, string> = {
  critical: 'Will break',
  high: 'Likely affected',
  medium: 'May need testing',
  low: 'Low',
  safe: 'Safe',
};

const FOG_REASON: Record<AtlasFog['files'][number]['reasons'][number], string> = {
  unreachable: 'no entry point reaches it',
  unknown: 'reachability unknown',
  untested: 'no test touches it',
  'unchanged-long': 'unchanged for a long time',
  'parse-error': 'could not be parsed',
};

const FOG_LEGEND: readonly { readonly label: string; readonly color: string }[] = [
  { label: 'Lit', color: FOG_COLORS.bright },
  { label: 'Partial', color: FOG_COLORS.partial },
  { label: 'Dark', color: FOG_COLORS.dark },
  { label: 'Not assessed', color: FOG_NOT_ASSESSED },
];

const VERDICT_WORD: Record<Verdict, string> = { allow: 'allowed', ask: 'asked', deny: 'denied' };

type Selection =
  | { readonly kind: 'module'; readonly moduleId: string }
  | { readonly kind: 'file'; readonly file: string; readonly moduleId: string | null }
  | null;

interface Load<T> {
  readonly busy: boolean;
  readonly data: T | null;
  readonly error: string | null;
}

/** One async slot: the latest request wins, and an older reply never overwrites a newer one. */
function useLoad<T>() {
  const [state, setState] = useState<Load<T>>({ busy: false, data: null, error: null });
  const seq = useRef(0);
  const run = useCallback(async (fn: () => Promise<T>) => {
    const id = ++seq.current;
    setState((s) => ({ busy: true, data: s.data, error: null }));
    try {
      const data = await fn();
      if (id === seq.current) setState({ busy: false, data, error: null });
    } catch (err) {
      if (id === seq.current) setState({ busy: false, data: null, error: errorMessage(err) });
    }
  }, []);
  const reset = useCallback(() => {
    seq.current++;
    setState({ busy: false, data: null, error: null });
  }, []);
  return [state, run, reset] as const;
}

interface ImpactRun {
  readonly result: CodeMapImpact;
  readonly originFile: string | null;
  readonly label: string;
  /** Set when the origin is a symbol, so its history can be asked for. */
  readonly symbolId: string | null;
}

// Jargonaut: file inspection payload returned by WorkspaceAtlas ('file' query) for inline preview & neighbor jump.
export interface AtlasFileInspection {
  readonly file: string;
  readonly language: string;
  readonly size: number;
  readonly lineCount: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly focusLine: number | null;
  readonly truncated: boolean;
  readonly redacted: boolean;
  readonly preview: string | null;
  readonly imports: readonly string[];
  readonly importedBy: readonly string[];
  readonly symbols: readonly {
    readonly id: string;
    readonly name: string;
    readonly kind: string;
    readonly line: number;
    readonly exported: boolean;
  }[];
}

export interface CodeAtlasProps {
  readonly data: AtlasData | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly activity: readonly { readonly file: string; readonly at: number; readonly verdict: Verdict }[];
  readonly onOpenFile: (file: string) => void;
  readonly onSearchSymbols: (query: string) => Promise<readonly CodeMapHit[]>;
  readonly onImpact: (target: { file?: string; symbolId?: string }) => Promise<CodeMapImpact>;
  readonly onRoute: (from: string, to: string) => Promise<AtlasRoute>;
  readonly onFog: () => Promise<AtlasFog>;
  readonly onTimeline: () => Promise<AtlasTimeline>;
  readonly onArchaeology: (target: string) => Promise<AtlasArchaeology>;
  // Jargonaut: interactive file source preview, working-tree highlight badges, and external file jump requests.
  readonly onInspectFile?: (file: string, line?: number) => Promise<AtlasFileInspection>;
  readonly dirtyFiles?: ReadonlySet<string>;
  readonly focusFileRequest?: { readonly file: string; readonly line?: number; readonly seq: number } | null;
}

/**
 * The repository as a 3D atlas (VibeCheck WikiCode's Atlas): modules as spheres,
 * dependencies as edges, a module's files on click, and four lenses over it —
 * blast radius, route, fog and time travel — plus live agent activity. A list
 * view carries the same content for keyboards, screen readers and machines
 * without WebGL.
 */
export function CodeAtlas({
  data,
  loading,
  error,
  activity,
  onOpenFile,
  onSearchSymbols,
  onImpact,
  onRoute,
  onFog,
  onTimeline,
  onArchaeology,
  onInspectFile,
  dirtyFiles,
  focusFileRequest,
}: CodeAtlasProps) {
  const reducedMotion = usePrefersReducedMotion();
  const index = useMemo(() => buildFileIndex(data), [data]);
  const moduleById = useMemo(() => new Map((data?.modules ?? []).map((m) => [m.id, m])), [data]);

  const [mode, setMode] = useState<AtlasMode>('explore');
  // Jargonaut: detect WebGL upfront so headless environments land immediately on the accessible list view.
  const [gl, setGl] = useState<'ok' | 'unavailable' | 'lost'>(() => (webglAvailable() ? 'ok' : 'unavailable'));
  const [view, setView] = useState<'3d' | 'list'>(() => (webglAvailable() ? '3d' : 'list'));
  const [autoRotate, setAutoRotate] = useState(true);
  const [drilled, setDrilled] = useState<string | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [focusLine, setFocusLine] = useState<number | null>(null);
  const [hover, setHover] = useState<{ readonly hit: AtlasHit; readonly x: number; readonly y: number } | null>(null);

  const [query, setQuery] = useState('');
  const [jumpQuery, setJumpQuery] = useState('');
  const [jumpHits, runJumpHits, resetJumpHits] = useLoad<readonly CodeMapHit[]>();
  const [hits, runHits, resetHits] = useLoad<readonly CodeMapHit[]>();
  const [impact, runImpact, resetImpact] = useLoad<ImpactRun>();
  const [routeFrom, setRouteFrom] = useState('');
  const [routeTo, setRouteTo] = useState('');
  const [route, runRoute, resetRoute] = useLoad<AtlasRoute>();
  const [fog, runFog, resetFog] = useLoad<AtlasFog>();
  const [timeline, runTimeline, resetTimeline] = useLoad<AtlasTimeline>();
  const [timeIdx, setTimeIdx] = useState<number | null>(null);
  const [history, runHistory, resetHistory] = useLoad<AtlasArchaeology>();
  const [fileInspection, runFileInspection, resetFileInspection] = useLoad<AtlasFileInspection>();

  // A rebuilt map is a new graph: every answer computed on the old one is stale.
  useEffect(() => {
    resetHits();
    resetJumpHits();
    resetImpact();
    resetRoute();
    resetFog();
    resetTimeline();
    resetHistory();
    resetFileInspection();
    setTimeIdx(null);
    setFocusLine(null);
    setHover(null);
    setDrilled((d) => (d && data?.modules.some((m) => m.id === d) ? d : null));
    setSelection(null);
  }, [data, resetHits, resetJumpHits, resetImpact, resetRoute, resetFog, resetTimeline, resetHistory, resetFileInspection]);

  // Fog and time travel load when their lens is first opened (and after a rebuild).
  useEffect(() => {
    if (!data) return;
    if (mode === 'fog' && !fog.data && !fog.busy && !fog.error) void runFog(onFog);
    if (mode === 'timeline' && !timeline.data && !timeline.busy && !timeline.error) void runTimeline(onTimeline);
  }, [data, mode, fog, timeline, runFog, runTimeline, onFog, onTimeline]);

  // Symbol search for the blast radius, debounced.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      resetHits();
      return;
    }
    const id = window.setTimeout(() => void runHits(() => onSearchSymbols(q)), 220);
    return () => window.clearTimeout(id);
  }, [query, runHits, resetHits, onSearchSymbols]);

  // Jargonaut: symbol search for Explore quick-jump, debounced.
  useEffect(() => {
    const q = jumpQuery.trim();
    if (mode !== 'explore' || q.length < 2) {
      resetJumpHits();
      return;
    }
    const id = window.setTimeout(() => void runJumpHits(() => onSearchSymbols(q)), 220);
    return () => window.clearTimeout(id);
  }, [mode, jumpQuery, runJumpHits, resetJumpHits, onSearchSymbols]);

  // Jargonaut: load file source preview, symbols, and import neighbors when a file is selected.
  useEffect(() => {
    if (!onInspectFile || selection?.kind !== 'file') {
      resetFileInspection();
      return;
    }
    const targetFile = selection.file;
    const targetLine = focusLine ?? undefined;
    void runFileInspection(() => onInspectFile(targetFile, targetLine));
  }, [onInspectFile, selection, focusLine, runFileInspection, resetFileInspection]);

  const commits = useMemo(() => (timeline.data?.ok ? sortCommits(timeline.data.commits) : []), [timeline.data]);
  const idx = commits.length ? Math.min(commits.length - 1, Math.max(0, timeIdx ?? commits.length - 1)) : -1;
  const fogModules = useMemo(() => (fog.data ? fogByModule(index, fog.data) : null), [index, fog.data]);
  const fogFiles = useMemo(() => (fog.data ? fogByFile(index, fog.data) : null), [index, fog.data]);
  const routeOnMap = useMemo(() => (route.data?.found ? routeShape(index, route.data) : null), [index, route.data]);
  const impactOnMap = useMemo(
    () => (impact.data?.result.found ? impactShape(index, impact.data.result, impact.data.originFile) : null),
    [index, impact.data],
  );
  const heat = useMemo(() => (idx >= 0 ? timelineHeat(index, commits, idx) : null), [index, commits, idx]);
  const touched = useMemo(() => (idx >= 0 ? touchedFiles(index, commits[idx]!.files) : null), [index, commits, idx]);

  const overlay = useMemo<AtlasOverlay>(() => {
    if (mode === 'impact' && impactOnMap) return { kind: 'impact', shape: impactOnMap };
    if (mode === 'route' && routeOnMap) return { kind: 'route', moduleIds: routeOnMap.moduleIds, steps: routeOnMap.steps };
    if (mode === 'fog' && fogModules && fogFiles) return { kind: 'fog', modules: fogModules, files: fogFiles };
    if (mode === 'timeline' && heat && touched) return { kind: 'timeline', heat, touched };
    return { kind: 'none' };
  }, [mode, impactOnMap, routeOnMap, fogModules, fogFiles, heat, touched]);

  const marks = useMemo(() => aggregateActivity(index, activity, Date.now()), [index, activity]);

  /* ---------------------------------------------------------------- scene */

  // The host div mounts only once there is data to draw and the 3D view is on.
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const attachHost = useCallback((el: HTMLDivElement | null) => {
    hostRef.current = el;
    setHost(el);
  }, []);
  const [scene, setScene] = useState<AtlasScene | null>(null);
  const reducedRef = useRef(reducedMotion);
  useEffect(() => {
    reducedRef.current = reducedMotion;
  }, [reducedMotion]);

  const onHover = useCallback((hit: AtlasHit | null, clientX: number, clientY: number) => {
    const rect = hostRef.current?.getBoundingClientRect();
    if (!hit || !rect) {
      setHover(null);
      return;
    }
    setHover({ hit, x: clientX - rect.left, y: clientY - rect.top });
  }, []);

  const onPick = useCallback((hit: AtlasHit) => {
    setFocusLine(null);
    if (hit.kind === 'module') {
      setDrilled(hit.moduleId);
      setSelection({ kind: 'module', moduleId: hit.moduleId });
    } else {
      setSelection({ kind: 'file', file: hit.file, moduleId: hit.moduleId });
    }
  }, []);

  const onContextLost = useCallback(() => {
    setGl('lost');
    setView('list');
    setHover(null);
  }, []);

  const show3d = view === '3d' && gl === 'ok';
  useEffect(() => {
    if (!host) return;
    let next: AtlasScene;
    try {
      next = new AtlasScene(host, { reducedMotion: reducedRef.current, onHover, onPick, onContextLost });
    } catch {
      setGl('unavailable');
      setView('list');
      return;
    }
    setScene(next);
    return () => {
      next.dispose();
      setScene(null);
    };
  }, [host, onHover, onPick, onContextLost]);

  // Data first: it rebuilds the modules, then drill, lens and activity land on them.
  useEffect(() => {
    if (!scene) return;
    scene.setData(data, index);
  }, [scene, data, index]);
  useEffect(() => {
    scene?.drill(drilled);
  }, [scene, data, drilled]);
  useEffect(() => {
    scene?.setOverlay(overlay);
  }, [scene, data, overlay]);
  useEffect(() => {
    scene?.setActivity(marks);
  }, [scene, data, drilled, marks]);
  useEffect(() => {
    scene?.setReducedMotion(reducedMotion);
  }, [scene, reducedMotion]);
  // Jargonaut: keep auto-rotate toggle and Ember 3D selection beacon synced with React state.
  useEffect(() => {
    scene?.setAutoRotate(autoRotate);
  }, [scene, autoRotate]);
  useEffect(() => {
    if (!scene) return;
    if (!selection) scene.setSelected(null);
    else if (selection.kind === 'module') scene.setSelected({ kind: 'module', moduleId: selection.moduleId });
    else if (selection.moduleId) scene.setSelected({ kind: 'file', file: selection.file, moduleId: selection.moduleId });
    else scene.setSelected(null);
  }, [scene, data, drilled, selection]);

  /* -------------------------------------------------------------- actions */

  const focusFile = useCallback(
    (raw: string, line?: number) => {
      const file = resolveFile(index, raw);
      const moduleId = file ? (index.moduleOf.get(file) ?? null) : null;
      if (moduleId) setDrilled(moduleId);
      setFocusLine(typeof line === 'number' && line >= 1 ? line : null);
      setSelection({ kind: 'file', file: file ?? raw, moduleId });
    },
    [index],
  );

  // Jargonaut: allow host (e.g. working-tree diff drawer) to fly the 3D map straight to a file.
  const handledFocusSeq = useRef(0);
  useEffect(() => {
    if (!focusFileRequest || !data || focusFileRequest.seq === handledFocusSeq.current) return;
    handledFocusSeq.current = focusFileRequest.seq;
    focusFile(focusFileRequest.file, focusFileRequest.line);
  }, [focusFileRequest, data, focusFile]);

  const focusModule = useCallback((moduleId: string) => {
    setFocusLine(null);
    setDrilled(moduleId);
    setSelection({ kind: 'module', moduleId });
  }, []);

  const toOverview = useCallback(() => {
    setFocusLine(null);
    setDrilled(null);
    setSelection(null);
    scene?.resetView();
  }, [scene]);

  // The app-wide selection, both ways. A file picked here is published; a file or finding picked
  // anywhere else (Scan, Build) is found on the map. What came in is not sent back out, so a finding
  // stays a finding.
  const shared = useSelection();
  const adopted = useRef<string | null>(null);
  useEffect(() => {
    const file = shared?.path;
    if (!file || shared.origin === 'map' || !data) return;
    adopted.current = resolveFile(index, file) ?? file;
    focusFile(file);
  }, [shared, data, index, focusFile]);
  useEffect(() => {
    if (selection?.kind !== 'file') return;
    if (adopted.current === selection.file) {
      adopted.current = null;
      return;
    }
    selectionStore.set(fromFile(selection.file, 'map'));
  }, [selection]);

  const blastFrom = useCallback(
    (target: { file: string } | { symbolId: string; file: string; name: string }) => {
      setMode('impact');
      resetHistory();
      const label = 'symbolId' in target ? target.name : shortPath(target.file, 3);
      const symbolId = 'symbolId' in target ? target.symbolId : null;
      void runImpact(async () => ({
        result: await onImpact(symbolId ? { symbolId } : { file: target.file }),
        originFile: target.file,
        label,
        symbolId,
      }));
    },
    [onImpact, runImpact, resetHistory],
  );

  const askHistory = useCallback(
    (symbolId: string) => {
      void runHistory(() => onArchaeology(symbolId));
    },
    [onArchaeology, runHistory],
  );

  const submitRoute = (e: FormEvent) => {
    e.preventDefault();
    let from = routeFrom.trim();
    let to = routeTo.trim();
    if (from && !to) {
      const parsed = parseRouteQuery(from);
      if (parsed) {
        from = parsed.from;
        to = parsed.to;
        setRouteFrom(from);
        setRouteTo(to);
      }
    }
    if (!from || !to) return;
    void runRoute(() => onRoute(from, to));
  };

  const routeEnd = (end: 'from' | 'to', file: string) => {
    setMode('route');
    if (end === 'from') setRouteFrom(file);
    else setRouteTo(file);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Escape') return;
    const target = e.target as HTMLElement;
    if (target.tagName === 'INPUT') return;
    if (selection?.kind === 'file' && drilled) setSelection({ kind: 'module', moduleId: drilled });
    else if (drilled || selection) toOverview();
  };

  /* --------------------------------------------------------------- render */

  if (error && !data) {
    return (
      <div className="banner banner--error code-atlas__state" role="alert">
        <span className="banner__text">Could not map this repository: {error}</span>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="code-atlas__state" role="status">
        {loading ? <Spinner label="Mapping" /> : null}
        <span className="muted">{loading ? 'Reading every file and symbol, and what imports and calls what…' : 'No map yet.'}</span>
      </div>
    );
  }
  if (!data.modules.length) {
    return (
      <div className="code-atlas__state" role="status">
        <span className="muted">The code map found no source files it can parse, so there is nothing to draw.</span>
      </div>
    );
  }

  const drilledModule = drilled ? moduleById.get(drilled) : undefined;
  const modeHint = MODES.find((m) => m.id === mode)?.hint ?? '';

  return (
    <div className="code-atlas" onKeyDown={onKeyDown}>
      <div className="code-atlas__main">
        <div className="code-atlas__bar">
          <div className="code-atlas__modes" role="radiogroup" aria-label="Atlas lens">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={mode === m.id}
                title={m.hint}
                className={`code-atlas__mode${mode === m.id ? ' is-selected' : ''}`}
                onClick={() => setMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
          <div className="code-atlas__views" role="radiogroup" aria-label="Drawing">
            <button
              type="button"
              role="radio"
              aria-checked={view === '3d'}
              className={`code-atlas__mode${view === '3d' ? ' is-selected' : ''}`}
              disabled={gl === 'unavailable'}
              title={gl === 'unavailable' ? 'WebGL is not available here' : 'Draw the atlas in 3D'}
              onClick={() => {
                if (gl === 'lost') setGl('ok');
                setView('3d');
              }}
            >
              3D
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={view === 'list'}
              className={`code-atlas__mode${view === 'list' ? ' is-selected' : ''}`}
              onClick={() => setView('list')}
            >
              List
            </button>
          </div>
        </div>

        <nav className="code-atlas__crumbs" aria-label="Atlas position">
          <button type="button" className={`code-atlas__crumb${drilledModule ? '' : ' is-current'}`} onClick={toOverview}>
            {data.projectName}
          </button>
          {drilledModule ? (
            <button type="button" className="code-atlas__crumb is-current" onClick={() => focusModule(drilledModule.id)}>
              {drilledModule.name}
            </button>
          ) : null}
          <span className="code-atlas__hint">{modeHint}</span>
        </nav>

        {gl === 'lost' ? (
          <div className="banner banner--info" role="status">
            <span className="banner__text">The 3D view lost its graphics context, so the atlas is shown as a list. Choose 3D to try again.</span>
          </div>
        ) : null}
        {gl === 'unavailable' ? (
          <div className="banner banner--info" role="status">
            <span className="banner__text">WebGL is not available here, so the atlas is shown as a list.</span>
          </div>
        ) : null}

        {show3d ? (
          <div className="code-atlas__frame">
            <div className="code-atlas__stage" onPointerLeave={() => setHover(null)}>
              <div ref={attachHost} className="code-atlas__host" />
              <div className="code-atlas__vignette" aria-hidden="true" />
              <span className="code-atlas__corner code-atlas__corner--tl" aria-hidden="true" />
              <span className="code-atlas__corner code-atlas__corner--tr" aria-hidden="true" />
              <span className="code-atlas__corner code-atlas__corner--bl" aria-hidden="true" />
              <span className="code-atlas__corner code-atlas__corner--br" aria-hidden="true" />
              <div className="code-atlas__hud" aria-hidden="true">
                <span className="code-atlas__eyebrow">
                  <span className="code-atlas__pulse" />
                  {MODES.find((m) => m.id === mode)?.label ?? 'Explore'} · {data.projectName}
                </span>
                <strong className="code-atlas__title">{drilledModule ? drilledModule.name : 'Code atlas'}</strong>
                <span className="code-atlas__stats">
                  {drilledModule ? (
                    <>
                      <span>
                        <b>{drilledModule.files.length}</b> files
                      </span>
                      <span>
                        <b>{drilledModule.symbols}</b> symbols
                      </span>
                      <span>
                        <b>{drilledModule.complexity}</b> complexity
                      </span>
                    </>
                  ) : (
                    <>
                      <span>
                        <b>{data.modules.length}</b> modules
                      </span>
                      <span>
                        <b>{data.totalFiles.toLocaleString('en-US')}</b> files
                      </span>
                      <span>
                        <b>{data.totalSymbols.toLocaleString('en-US')}</b> symbols
                      </span>
                      <span>
                        <b>{data.edges.length}</b> links
                      </span>
                    </>
                  )}
                </span>
              </div>
              {hover ? (
                <div className="code-atlas__tip" style={{ transform: `translate3d(${hover.x + 16}px, ${hover.y + 16}px, 0)`, ['--tip-accent' as string]: moduleById.get(hover.hit.moduleId)?.color ?? '#ffffff' }} role="presentation">
                  <HoverCard hit={hover.hit} moduleById={moduleById} overlay={overlay} marks={marks} />
                </div>
              ) : null}
              <Legend mode={mode} overlay={overlay} activeAgents={marks.files.size} />
              <div className="code-atlas__zoom">
                <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => scene?.zoomBy(0.75)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M8 3.5v9M3.5 8h9" />
                  </svg>
                </button>
                <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => scene?.zoomBy(1.33)}>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.5 8h9" />
                  </svg>
                </button>
                <button
                  type="button"
                  aria-label={autoRotate ? 'Pause orbit rotation' : 'Resume orbit rotation'}
                  aria-pressed={autoRotate}
                  title={autoRotate ? 'Pause orbit rotation' : 'Resume orbit rotation'}
                  className={autoRotate ? 'is-active' : undefined}
                  onClick={() => setAutoRotate((v) => !v)}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    {autoRotate ? <path d="M5.5 4v8M10.5 4v8" /> : <path d="M5.5 3.5 12 8l-6.5 4.5z" />}
                  </svg>
                </button>
                <button type="button" aria-label="Reset view" title="Reset view" onClick={toOverview}>
                  <svg viewBox="0 0 16 16" aria-hidden="true">
                    <path d="M3.2 8a4.8 4.8 0 1 0 1.4-3.4M3.2 3v2.4h2.4" />
                  </svg>
                </button>
              </div>
              <span className="code-atlas__help">Drag to orbit · scroll to zoom · click a module · Esc to back out</span>
            </div>
          </div>
        ) : (
          <AtlasList
            data={data}
            index={index}
            overlay={overlay}
            marks={marks}
            drilled={drilled}
            selection={selection}
            onModule={focusModule}
            onFile={focusFile}
          />
        )}
      </div>

      <aside className="code-atlas__panel" aria-label="Atlas details">
        {/* Jargonaut: surface the inspected file or module card at the top in Explore mode so 3D picks respond immediately. */}
        {mode === 'explore' && selection?.kind === 'file' ? (
          <FileCard
            file={selection.file}
            module={selection.moduleId ? (moduleById.get(selection.moduleId) ?? null) : null}
            drawn={index.moduleOf.has(selection.file)}
            dirty={!!dirtyFiles?.has(selection.file)}
            inspection={fileInspection}
            fog={fog.data?.files.find((f) => resolveFile(index, f.file) === selection.file) ?? null}
            fogLoaded={!!fog.data}
            touches={commits.filter((c) => touchedFiles(index, c.files).has(selection.file)).length}
            timelineLoaded={commits.length > 0}
            mark={marks.files.get(selection.file) ?? null}
            onOpen={() => onOpenFile(selection.file)}
            onBlast={() => blastFrom({ file: selection.file })}
            onBlastSymbol={(sym) => blastFrom({ symbolId: sym.id, file: selection.file, name: sym.name })}
            onHistory={askHistory}
            onRoute={(end) => routeEnd(end, selection.file)}
            onModule={focusModule}
            onFile={focusFile}
            onJumpLine={(line) => setFocusLine(line)}
            onClose={() => {
              setFocusLine(null);
              if (drilled) setSelection({ kind: 'module', moduleId: drilled });
              else setSelection(null);
            }}
          />
        ) : null}
        {mode === 'explore' && selection?.kind === 'module' && moduleById.get(selection.moduleId) ? (
          <ModuleCard
            module={moduleById.get(selection.moduleId)!}
            data={data}
            moduleById={moduleById}
            fog={fogModules?.get(selection.moduleId) ?? null}
            fogLoaded={!!fogModules}
            mark={marks.modules.get(selection.moduleId) ?? null}
            onModule={focusModule}
            onFile={focusFile}
            onBack={toOverview}
          />
        ) : null}

        {mode === 'explore' ? (
          <ExplorePanel
            data={data}
            index={index}
            marks={marks}
            dirtyFiles={dirtyFiles}
            jumpQuery={jumpQuery}
            onJumpQuery={setJumpQuery}
            jumpHits={jumpHits}
            onFile={focusFile}
            onModule={focusModule}
          />
        ) : null}
        {mode === 'impact' ? (
          <ImpactPanel
            query={query}
            onQuery={setQuery}
            hits={hits}
            impact={impact}
            onPickHit={(h) => blastFrom({ symbolId: h.symbolId, file: h.file, name: h.name })}
            onFile={focusFile}
            onHistory={askHistory}
            onClear={() => {
              resetImpact();
              resetHistory();
            }}
          />
        ) : null}
        {mode === 'route' ? (
          <RoutePanel
            from={routeFrom}
            to={routeTo}
            onFrom={setRouteFrom}
            onTo={setRouteTo}
            onSubmit={submitRoute}
            route={route}
            drawn={routeOnMap}
            onFile={focusFile}
            onHistory={askHistory}
            onClear={resetRoute}
          />
        ) : null}
        {mode === 'fog' ? <FogPanel fog={fog} drawnFiles={index.moduleOf.size} assessed={fogFiles?.size ?? 0} onFile={focusFile} onRetry={() => void runFog(onFog)} /> : null}
        {mode === 'timeline' ? (
          <TimelinePanel
            timeline={timeline}
            commits={commits}
            idx={idx}
            onIdx={setTimeIdx}
            index={index}
            moduleById={moduleById}
            onModule={focusModule}
            onRetry={() => void runTimeline(onTimeline)}
          />
        ) : null}

        {history.busy || history.data || history.error ? <HistoryCard history={history} onClose={resetHistory} onFile={focusFile} /> : null}

        {mode !== 'explore' && selection?.kind === 'module' && moduleById.get(selection.moduleId) ? (
          <ModuleCard
            module={moduleById.get(selection.moduleId)!}
            data={data}
            moduleById={moduleById}
            fog={fogModules?.get(selection.moduleId) ?? null}
            fogLoaded={!!fogModules}
            mark={marks.modules.get(selection.moduleId) ?? null}
            onModule={focusModule}
            onFile={focusFile}
            onBack={toOverview}
          />
        ) : null}
        {mode !== 'explore' && selection?.kind === 'file' ? (
          <FileCard
            file={selection.file}
            module={selection.moduleId ? (moduleById.get(selection.moduleId) ?? null) : null}
            drawn={index.moduleOf.has(selection.file)}
            dirty={!!dirtyFiles?.has(selection.file)}
            inspection={fileInspection}
            fog={fog.data?.files.find((f) => resolveFile(index, f.file) === selection.file) ?? null}
            fogLoaded={!!fog.data}
            touches={commits.filter((c) => touchedFiles(index, c.files).has(selection.file)).length}
            timelineLoaded={commits.length > 0}
            mark={marks.files.get(selection.file) ?? null}
            onOpen={() => onOpenFile(selection.file)}
            onBlast={() => blastFrom({ file: selection.file })}
            onBlastSymbol={(sym) => blastFrom({ symbolId: sym.id, file: selection.file, name: sym.name })}
            onHistory={askHistory}
            onRoute={(end) => routeEnd(end, selection.file)}
            onModule={focusModule}
            onFile={focusFile}
            onJumpLine={(line) => setFocusLine(line)}
            onClose={() => {
              setFocusLine(null);
              if (drilled) setSelection({ kind: 'module', moduleId: drilled });
              else setSelection(null);
            }}
          />
        ) : null}
      </aside>
    </div>
  );
}

/* ------------------------------------------------------------------- pieces */

function Swatch({ color }: { color: string }) {
  return <span className="code-atlas__swatch" style={{ background: color }} aria-hidden="true" />;
}

function ago(at: number): string {
  return formatRelative(new Date(at).toISOString(), Date.now());
}

function overlayNote(overlay: AtlasOverlay, hit: AtlasHit): string | null {
  if (overlay.kind === 'impact') {
    if (hit.kind === 'file') {
      const d = overlay.shape.fileDepth.get(hit.file);
      if (!d) return 'Outside the blast radius';
      return d.depth === 0 ? 'Origin of the blast' : `${BAND_LABEL[riskBand(d.risk, d.depth)]} · depth ${d.depth}`;
    }
    if (hit.moduleId === overlay.shape.originModule) return 'Origin of the blast';
    const r = overlay.shape.moduleRisk.get(hit.moduleId);
    return r === undefined ? 'Outside the blast radius' : `Worst risk ${r}/100`;
  }
  if (overlay.kind === 'route') {
    if (hit.kind === 'file') return overlay.steps.some((s) => s.file === hit.file) ? 'On the route' : 'Off the route';
    return overlay.moduleIds.has(hit.moduleId) ? 'On the route' : 'Off the route';
  }
  if (overlay.kind === 'fog') {
    if (hit.kind === 'file') {
      const d = overlay.files.get(hit.file);
      return d === undefined ? 'Not assessed' : `Visibility ${fogVisibility(d)}%`;
    }
    const f = overlay.modules.get(hit.moduleId);
    return f ? `Visibility ${f.visibility}% over ${pluralize(f.files, 'file')}` : 'Not assessed';
  }
  if (overlay.kind === 'timeline') {
    if (hit.kind === 'file') return overlay.touched.has(hit.file) ? 'Changed in this commit' : 'Not in this commit';
    return `Heat ${overlay.heat.get(hit.moduleId) ?? 0}/100`;
  }
  return null;
}

function HoverCard({
  hit,
  moduleById,
  overlay,
  marks,
}: {
  hit: AtlasHit;
  moduleById: ReadonlyMap<string, AtlasModule>;
  overlay: AtlasOverlay;
  marks: { readonly modules: ReadonlyMap<string, ActivityMark>; readonly files: ReadonlyMap<string, ActivityMark> };
}) {
  const m = moduleById.get(hit.moduleId);
  const note = overlayNote(overlay, hit);
  const mark = hit.kind === 'file' ? marks.files.get(hit.file) : marks.modules.get(hit.moduleId);
  const live = mark && activityStrength(mark.at, Date.now()) > 0 ? mark : null;
  return (
    <>
      <strong className={hit.kind === 'file' ? 'mono' : undefined}>{hit.kind === 'file' ? shortPath(hit.file, 3) : (m?.name ?? hit.moduleId)}</strong>
      {hit.kind === 'module' && m ? (
        <span>
          {pluralize(m.files.length, 'file')} · {pluralize(m.symbols, 'symbol')} · complexity {m.complexity}
        </span>
      ) : (
        <span>in {m?.name ?? hit.moduleId}</span>
      )}
      {note ? <span>{note}</span> : null}
      {live ? (
        <span>
          <Swatch color={ACTIVITY_COLORS[live.verdict]} /> Agent call {VERDICT_WORD[live.verdict]} {ago(live.at)}
        </span>
      ) : null}
    </>
  );
}

function Legend({ mode, overlay, activeAgents }: { mode: AtlasMode; overlay: AtlasOverlay; activeAgents: number }) {
  let items: { label: string; color: string }[] = [];
  if (mode === 'impact' && overlay.kind === 'impact') {
    items = [{ label: 'Origin', color: '#ff2222' }, ...(['critical', 'high', 'medium', 'low'] as const).map((b) => ({ label: BAND_LABEL[b], color: RISK_COLORS[b] }))];
  } else if (mode === 'fog' && overlay.kind === 'fog') {
    items = [...FOG_LEGEND];
  } else if (mode === 'timeline' && overlay.kind === 'timeline') {
    items = [
      { label: 'Cold', color: heatColor(0) },
      { label: 'Warm', color: heatColor(45) },
      { label: 'Hot', color: heatColor(90) },
    ];
  } else if (mode === 'route' && overlay.kind === 'route') {
    items = [{ label: 'Route', color: '#22d3ee' }];
  }
  if (!items.length && !activeAgents) return null;
  return (
    <div className="code-atlas__legend" aria-hidden="true">
      {items.map((i) => (
        <span key={i.label}>
          <Swatch color={i.color} />
          {i.label}
        </span>
      ))}
      {activeAgents ? (
        <span>
          <Swatch color={ACTIVITY_COLORS.allow} />
          <Swatch color={ACTIVITY_COLORS.ask} />
          <Swatch color={ACTIVITY_COLORS.deny} />
          Agents on {pluralize(activeAgents, 'file')}
        </span>
      ) : null}
    </div>
  );
}

function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="code-atlas__section">
      <header className="code-atlas__section-head">
        <h3>{title}</h3>
        {actions}
      </header>
      {children}
    </section>
  );
}

function FileButton({ file, detail, color, onFile }: { file: string; detail?: ReactNode; color?: string; onFile: (file: string) => void }) {
  return (
    <button type="button" className="code-atlas__row" onClick={() => onFile(file)} title={file}>
      {color ? <Swatch color={color} /> : null}
      <span className="mono truncate">{shortPath(file, 3)}</span>
      {detail ? <span className="code-atlas__row-detail">{detail}</span> : null}
    </button>
  );
}

function StatTiles({ items }: { items: readonly { label: string; value: string | number; hint?: string }[] }) {
  return (
    <dl className="code-atlas__tiles">
      {items.map((i) => (
        <div key={i.label} className="code-atlas__tile" title={i.hint}>
          <dt>{i.label}</dt>
          <dd>{typeof i.value === 'number' ? i.value.toLocaleString('en-US') : i.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ExplorePanel({
  data,
  index,
  marks,
  dirtyFiles,
  jumpQuery,
  onJumpQuery,
  jumpHits,
  onFile,
  onModule,
}: {
  data: AtlasData;
  index: FileIndex;
  marks: { readonly files: ReadonlyMap<string, ActivityMark> };
  dirtyFiles?: ReadonlySet<string>;
  jumpQuery: string;
  onJumpQuery: (q: string) => void;
  jumpHits: Load<readonly CodeMapHit[]>;
  onFile: (file: string, line?: number) => void;
  onModule: (id: string) => void;
}) {
  const recent = [...marks.files.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, 12);
  const biggest = [...data.modules].sort((a, b) => b.symbols - a.symbols).slice(0, 8);
  const top = Math.max(1, biggest[0]?.symbols ?? 1);
  // Jargonaut: instant module + file quick jump alongside debounced symbol search.
  const needle = jumpQuery.trim().toLowerCase();
  const matchedModules = useMemo(() => {
    if (!needle) return [];
    return data.modules
      .filter((m) => m.name.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle))
      .slice(0, 6);
  }, [data.modules, needle]);
  const matchedFiles = useMemo(() => {
    if (!needle) return [];
    const out: string[] = [];
    for (const file of index.moduleOf.keys()) {
      if (file.toLowerCase().includes(needle)) {
        out.push(file);
        if (out.length >= 10) break;
      }
    }
    return out;
  }, [index, needle]);
  const drawnDirty = useMemo(() => {
    if (!dirtyFiles?.size) return [];
    const out: string[] = [];
    for (const raw of dirtyFiles) {
      const resolved = resolveFile(index, raw);
      if (resolved) out.push(resolved);
    }
    return out.slice(0, 12);
  }, [dirtyFiles, index]);

  return (
    <>
      <Section
        title="Jump to node"
        actions={
          needle ? (
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onJumpQuery('')}>
              Clear
            </button>
          ) : undefined
        }
      >
        <input
          className="input input--sm code-atlas__input"
          type="search"
          placeholder="Filter modules, files, or symbols…"
          aria-label="Jump to module, file, or symbol"
          value={jumpQuery}
          onChange={(e) => onJumpQuery(e.target.value)}
        />
        {needle ? (
          <>
            {matchedModules.length > 0 ? (
              <>
                <h4 className="code-atlas__subhead">Modules</h4>
                <div className="code-atlas__rows">
                  {matchedModules.map((m) => (
                    <button key={m.id} type="button" className="code-atlas__row" onClick={() => onModule(m.id)}>
                      <Swatch color={m.color} />
                      <span className="truncate">{m.name}</span>
                      <span className="code-atlas__row-detail">{pluralize(m.files.length, 'file')}</span>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {matchedFiles.length > 0 ? (
              <>
                <h4 className="code-atlas__subhead">Files</h4>
                <div className="code-atlas__rows">
                  {matchedFiles.map((f) => (
                    <FileButton key={f} file={f} color={dirtyFiles?.has(f) ? '#ff7a1a' : undefined} onFile={onFile} />
                  ))}
                </div>
              </>
            ) : null}
            {jumpHits.busy ? <p className="code-atlas__note">Searching symbols…</p> : null}
            {jumpHits.data && jumpHits.data.length > 0 ? (
              <>
                <h4 className="code-atlas__subhead">Symbols</h4>
                <div className="code-atlas__rows">
                  {jumpHits.data.slice(0, 8).map((h) => (
                    <button key={h.symbolId} type="button" className="code-atlas__row" onClick={() => onFile(h.file, h.line)} title={`${h.file}:${h.line}`}>
                      <span className="truncate">
                        <strong>{h.name}</strong> <span className="muted">{h.kind}</span>
                      </span>
                      <span className="code-atlas__row-detail mono">
                        {baseName(h.file)}:{h.line}
                      </span>
                    </button>
                  ))}
                </div>
              </>
            ) : null}
            {!matchedModules.length && !matchedFiles.length && !jumpHits.busy && (!jumpHits.data || !jumpHits.data.length) ? (
              <p className="code-atlas__note">No module, file, or symbol matches “{jumpQuery.trim()}”.</p>
            ) : null}
          </>
        ) : null}
      </Section>
      {drawnDirty.length > 0 ? (
        <Section title={`Modified in working tree (${drawnDirty.length})`}>
          <div className="code-atlas__rows">
            {drawnDirty.map((file) => (
              <FileButton key={file} file={file} color="#ff7a1a" detail="modified" onFile={onFile} />
            ))}
          </div>
        </Section>
      ) : null}
      <Section title="Overview">
        <StatTiles
          items={[
            { label: 'Modules', value: data.modules.length },
            { label: 'Links', value: data.edges.length, hint: 'Module-to-module imports and calls' },
            { label: 'Files', value: data.totalFiles, hint: data.omittedFiles ? `${data.omittedFiles} not drawn` : undefined },
            { label: 'Symbols', value: data.totalSymbols },
          ]}
        />
        <p className="code-atlas__note">
          Each sphere is a module: files that import each other more than the rest. Size follows its symbols, the ring&rsquo;s satellites are its files, and light flows along
          each arc from importer to imported.
        </p>
      </Section>
      <Section title="Largest modules">
        <div className="code-atlas__bars">
          {biggest.map((m) => (
            <button key={m.id} type="button" className="code-atlas__bar-row" onClick={() => onModule(m.id)}>
              <span className="code-atlas__bar-name">
                <Swatch color={m.color} />
                {m.name}
              </span>
              <span className="code-atlas__bar-value mono">{m.symbols}</span>
              <span className="code-atlas__bar-track" aria-hidden="true">
                <span className="code-atlas__bar-fill" style={{ transform: `scaleX(${m.symbols / top})`, background: m.color }} />
              </span>
            </button>
          ))}
        </div>
      </Section>
      <Section title="Agent activity">
        {recent.length ? (
          <div className="code-atlas__rows">
            {recent.map(([file, mark]) => (
              <FileButton key={file} file={file} color={ACTIVITY_COLORS[mark.verdict]} detail={`${VERDICT_WORD[mark.verdict]} ${ago(mark.at)}`} onFile={onFile} />
            ))}
          </div>
        ) : (
          <p className="code-atlas__note">No agent has touched a drawn file in the last two minutes. Calls light their file and module here as they happen.</p>
        )}
      </Section>
    </>
  );
}

function ImpactPanel({
  query,
  onQuery,
  hits,
  impact,
  onPickHit,
  onFile,
  onHistory,
  onClear,
}: {
  query: string;
  onQuery: (q: string) => void;
  hits: Load<readonly CodeMapHit[]>;
  impact: Load<ImpactRun>;
  onPickHit: (hit: CodeMapHit) => void;
  onFile: (file: string) => void;
  onHistory: (symbolId: string) => void;
  onClear: () => void;
}) {
  const run = impact.data;
  const rows = run ? [...run.result.impacted].sort((a, b) => a.depth - b.depth || a.name.localeCompare(b.name)) : [];
  return (
    <>
      <Section title="Blast radius">
        <input
          className="input input--sm code-atlas__input"
          type="search"
          placeholder="Search a symbol…"
          aria-label="Search a symbol for its blast radius"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
        {hits.busy ? <p className="code-atlas__note">Searching…</p> : null}
        {hits.error ? <p className="code-atlas__error">{hits.error}</p> : null}
        {hits.data && !hits.busy ? (
          hits.data.length ? (
            <div className="code-atlas__rows">
              {hits.data.slice(0, 12).map((h) => (
                <button key={h.symbolId} type="button" className="code-atlas__row" onClick={() => onPickHit(h)} title={`${h.file}:${h.line}`}>
                  <span className="truncate">
                    <strong>{h.name}</strong> <span className="muted">{h.kind}</span>
                  </span>
                  <span className="code-atlas__row-detail mono">
                    {baseName(h.file)}:{h.line}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <p className="code-atlas__note">No symbol matches “{query.trim()}”.</p>
          )
        ) : null}
        {!query.trim() && !run ? <p className="code-atlas__note">Pick a symbol, or open a file and choose Blast radius, to see what depends on it.</p> : null}
      </Section>

      {impact.busy ? (
        <p className="code-atlas__note" role="status">
          <Spinner label="Tracing" /> Tracing dependents…
        </p>
      ) : null}
      {impact.error ? <p className="code-atlas__error">{impact.error}</p> : null}
      {run && !impact.busy ? (
        <Section
          title={`From ${run.label}`}
          actions={
            <span className="code-atlas__actions">
              {run.symbolId ? (
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => onHistory(run.symbolId!)}>
                  History
                </button>
              ) : null}
              <button type="button" className="btn btn--ghost btn--sm" onClick={onClear}>
                Clear
              </button>
            </span>
          }
        >
          {!run.result.found ? (
            <p className="code-atlas__note">That target is not in the map, so nothing can be traced from it.</p>
          ) : run.result.total === 0 ? (
            <p className="code-atlas__note">Nothing in the map depends on it.</p>
          ) : (
            <>
              <p className="code-atlas__note">
                {pluralize(run.result.total, 'dependent')} across {pluralize(run.result.fileCount, 'file')}.
              </p>
              <div className="code-atlas__chips">
                {Object.entries(run.result.byRisk)
                  .filter(([, n]) => n > 0)
                  .map(([risk, n]) => {
                    const band = riskBand(risk, 1);
                    return (
                      <span key={risk} className="code-atlas__chip">
                        <Swatch color={RISK_COLORS[band]} />
                        {BAND_LABEL[band]} {n}
                      </span>
                    );
                  })}
              </div>
              <div className="code-atlas__rows">
                {rows.slice(0, 40).map((n) => (
                  <FileButton
                    key={`${n.symbolId}:${n.depth}`}
                    file={n.file}
                    color={RISK_COLORS[riskBand(n.risk, n.depth)]}
                    detail={
                      <>
                        {n.name} · d{n.depth}
                      </>
                    }
                    onFile={onFile}
                  />
                ))}
              </div>
              {rows.length > 40 ? <p className="code-atlas__note">{pluralize(rows.length - 40, 'more dependent')} not listed.</p> : null}
            </>
          )}
        </Section>
      ) : null}
    </>
  );
}

function RoutePanel({
  from,
  to,
  onFrom,
  onTo,
  onSubmit,
  route,
  drawn,
  onFile,
  onHistory,
  onClear,
}: {
  from: string;
  to: string;
  onFrom: (v: string) => void;
  onTo: (v: string) => void;
  onSubmit: (e: FormEvent) => void;
  route: Load<AtlasRoute>;
  drawn: { readonly steps: readonly { readonly file: string | null }[] } | null;
  onFile: (file: string) => void;
  onHistory: (symbolId: string) => void;
  onClear: () => void;
}) {
  const r = route.data;
  const offMap = drawn ? drawn.steps.filter((s) => !s.file).length : 0;
  return (
    <>
      <Section title="Route">
        <form className="code-atlas__route" onSubmit={onSubmit}>
          <input className="input input--sm" placeholder="From: symbol or file" aria-label="Route from" value={from} onChange={(e) => onFrom(e.target.value)} />
          <input className="input input--sm" placeholder="To: symbol or file" aria-label="Route to" value={to} onChange={(e) => onTo(e.target.value)} />
          <button type="submit" className="btn btn--secondary btn--sm" disabled={route.busy || !from.trim()}>
            {route.busy ? <Spinner label="Routing" /> : null}
            Find route
          </button>
        </form>
        <p className="code-atlas__note">The shortest chain of imports and calls from one to the other. Names are matched loosely; the route shows what each end matched.</p>
      </Section>
      {route.error ? <p className="code-atlas__error">{route.error}</p> : null}
      {r && !route.busy ? (
        <Section
          title={r.found ? `${pluralize(r.steps.length, 'step')}` : 'No route'}
          actions={
            <button type="button" className="btn btn--ghost btn--sm" onClick={onClear}>
              Clear
            </button>
          }
        >
          {!r.found ? (
            <p className="code-atlas__note">
              {r.from.kind === 'unknown'
                ? `Nothing in the map matches “${r.from.name}”.`
                : r.to.kind === 'unknown'
                  ? `Nothing in the map matches “${r.to.name}”.`
                  : `No chain of imports or calls leads from ${r.from.name} to ${r.to.name}.`}
            </p>
          ) : (
            <>
              <ol className="code-atlas__steps">
                {r.steps.map((s, i) => (
                  <li key={`${s.id}:${i}`}>
                    <button type="button" className="code-atlas__row" onClick={() => onFile(s.file)} title={`${s.file}:${s.line}`}>
                      <span className="truncate">
                        <strong>{s.name}</strong> <span className="muted">{i === 0 ? 'start' : `via ${s.via}`}</span>
                      </span>
                      <span className="code-atlas__row-detail mono">
                        {baseName(s.file)}:{s.line}
                      </span>
                    </button>
                    {s.kind !== 'file' && s.kind !== 'unknown' ? (
                      <button type="button" className="btn btn--ghost btn--sm code-atlas__step-history" onClick={() => onHistory(s.id)} aria-label={`History of ${s.name}`}>
                        History
                      </button>
                    ) : null}
                  </li>
                ))}
              </ol>
              {r.modules.length ? <p className="code-atlas__note">Through {r.modules.join(' → ')}.</p> : null}
              {offMap ? <p className="code-atlas__note">{pluralize(offMap, 'step')} sit in files not drawn on the atlas.</p> : null}
            </>
          )}
        </Section>
      ) : null}
    </>
  );
}

function FogPanel({
  fog,
  drawnFiles,
  assessed,
  onFile,
  onRetry,
}: {
  fog: Load<AtlasFog>;
  drawnFiles: number;
  assessed: number;
  onFile: (file: string) => void;
  onRetry: () => void;
}) {
  if (fog.busy && !fog.data) {
    return (
      <p className="code-atlas__note" role="status">
        <Spinner label="Reading" /> Reading reachability, tests and history…
      </p>
    );
  }
  if (fog.error) {
    return (
      <Section
        title="Fog"
        actions={
          <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>
            Retry
          </button>
        }
      >
        <p className="code-atlas__error">{fog.error}</p>
      </Section>
    );
  }
  if (!fog.data) return null;
  const darkest = [...fog.data.files].filter((f) => f.darkness > 0).sort((a, b) => b.darkness - a.darkness || a.file.localeCompare(b.file)).slice(0, 20);
  const notAssessed = Math.max(0, drawnFiles - assessed);
  const { dark, dim, lit } = fog.data.summary;
  return (
    <>
      <Section title="Fog">
        <p className="code-atlas__note">Light is evidence: an entry point that reaches the file, a test that touches it, a recent change. Dark code has none of these.</p>
        <div className="code-atlas__chips">
          <span className="code-atlas__chip">
            <Swatch color={FOG_COLORS.bright} />
            Lit {lit}
          </span>
          <span className="code-atlas__chip">
            <Swatch color={FOG_COLORS.partial} />
            Dim {dim}
          </span>
          <span className="code-atlas__chip">
            <Swatch color={FOG_COLORS.dark} />
            Dark {dark}
          </span>
          {notAssessed ? (
            <span className="code-atlas__chip" title="Drawn files the fog report has no entry for, such as JSON or YAML. Missing evidence is not shown as light.">
              <Swatch color={FOG_NOT_ASSESSED} />
              Not assessed {notAssessed}
            </span>
          ) : null}
        </div>
      </Section>
      <Section title="Darkest files">
        {darkest.length ? (
          <div className="code-atlas__rows">
            {darkest.map((f) => (
              <FileButton
                key={f.file}
                file={f.file}
                color={fogColor(fogVisibility(f.darkness))}
                detail={f.reasons.map((r) => FOG_REASON[r]).join(', ') || `${fogVisibility(f.darkness)}% visible`}
                onFile={onFile}
              />
            ))}
          </div>
        ) : (
          <p className="code-atlas__note">Every assessed file is lit.</p>
        )}
      </Section>
    </>
  );
}

function TimelinePanel({
  timeline,
  commits,
  idx,
  onIdx,
  index,
  moduleById,
  onModule,
  onRetry,
}: {
  timeline: Load<AtlasTimeline>;
  commits: readonly AtlasTimeline['commits'][number][];
  idx: number;
  onIdx: (i: number) => void;
  index: FileIndex;
  moduleById: ReadonlyMap<string, AtlasModule>;
  onModule: (id: string) => void;
  onRetry: () => void;
}) {
  const summary = useMemo(() => timelineSummary(index, commits), [index, commits]);
  if (timeline.busy && !timeline.data) {
    return (
      <p className="code-atlas__note" role="status">
        <Spinner label="Reading" /> Reading git history…
      </p>
    );
  }
  if (timeline.error || (timeline.data && !timeline.data.ok)) {
    return (
      <Section
        title="Time travel"
        actions={
          <button type="button" className="btn btn--ghost btn--sm" onClick={onRetry}>
            Retry
          </button>
        }
      >
        <p className="code-atlas__error">{timeline.error ?? timeline.data?.reason ?? 'Git history is not available for this repository.'}</p>
      </Section>
    );
  }
  if (!timeline.data) return null;
  if (!commits.length) {
    return (
      <Section title="Time travel">
        <p className="code-atlas__note">No commits to replay.</p>
      </Section>
    );
  }
  const c = commits[idx]!;
  return (
    <>
      <Section title="Time travel">
        <input
          type="range"
          className="code-atlas__scrub"
          min={0}
          max={commits.length - 1}
          step={1}
          value={idx}
          aria-label="Commit"
          aria-valuetext={`${c.subject}, ${idx + 1} of ${commits.length}`}
          onChange={(e) => onIdx(Number(e.target.value))}
        />
        <div className="code-atlas__scrub-ends">
          <span>{formatRelative(commits[0]!.date, Date.now()) || commits[0]!.date}</span>
          <span>
            {idx + 1} / {commits.length}
          </span>
          <span>{formatRelative(commits[commits.length - 1]!.date, Date.now()) || 'now'}</span>
        </div>
        <div className="code-atlas__commit">
          <strong>{c.subject}</strong>
          <span className="muted">
            <span className="mono">{shortHash(c.sha, 7)}</span> · {c.author} · {formatRelative(c.date, Date.now()) || c.date} · {pluralize(c.files.length, 'file')}
          </span>
        </div>
        <p className="code-atlas__note">Heat is this commit and the ones before it, fading with age. Inside a module, files this commit changed show red.</p>
      </Section>
      <Section title="Hotspots">
        <div className="code-atlas__rows">
          {summary.hotspots.slice(0, 6).map((h) => (
            <button key={h.moduleId} type="button" className="code-atlas__row" onClick={() => onModule(h.moduleId)}>
              <Swatch color={heatColor(h.score)} />
              <span className="truncate">{moduleById.get(h.moduleId)?.name ?? h.moduleId}</span>
              <span className="code-atlas__row-detail">{pluralize(h.touches, 'change')}</span>
            </button>
          ))}
        </div>
        {summary.cold.length ? <p className="code-atlas__note">{pluralize(summary.cold.length, 'module')} untouched in these {pluralize(commits.length, 'commit')}.</p> : null}
      </Section>
    </>
  );
}

function HistoryCard({ history, onClose, onFile }: { history: Load<AtlasArchaeology>; onClose: () => void; onFile: (file: string) => void }) {
  const h = history.data;
  return (
    <Section
      title={h?.symbol ? `History of ${h.symbol.name}` : 'History'}
      actions={
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
          Close
        </button>
      }
    >
      {history.busy ? (
        <p className="code-atlas__note" role="status">
          <Spinner label="Digging" /> Reading this symbol’s line history…
        </p>
      ) : history.error ? (
        <p className="code-atlas__error">{history.error}</p>
      ) : h && !h.ok ? (
        <p className="code-atlas__error">{h.reason ?? 'No history for this symbol.'}</p>
      ) : h ? (
        <>
          {h.symbol ? <FileButton file={h.symbol.file} detail={`line ${h.symbol.line}`} onFile={onFile} /> : null}
          {h.introduced ? (
            <p className="code-atlas__note">
              Introduced {formatRelative(h.introduced.date, Date.now()) || h.introduced.date} by {h.introduced.author} in <span className="mono">{shortHash(h.introduced.sha, 7)}</span>: {h.introduced.subject}
            </p>
          ) : null}
          {h.changes.length ? (
            <ol className="code-atlas__changes">
              {h.changes.slice(0, 12).map((ch) => (
                <li key={ch.sha}>
                  <span className="mono">{shortHash(ch.sha, 7)}</span> <span className="truncate">{ch.subject}</span>
                  <span className="code-atlas__row-detail">
                    <span className="code-atlas__add">+{ch.added}</span> <span className="code-atlas__del">−{ch.removed}</span>
                  </span>
                </li>
              ))}
            </ol>
          ) : null}
          {h.authors.length ? <p className="code-atlas__note">By {h.authors.map((a) => `${a.author} (${a.commits})`).join(', ')}.</p> : null}
        </>
      ) : null}
    </Section>
  );
}

function ModuleCard({
  module: m,
  data,
  moduleById,
  fog,
  fogLoaded,
  mark,
  onModule,
  onFile,
  onBack,
}: {
  module: AtlasModule;
  data: AtlasData;
  moduleById: ReadonlyMap<string, AtlasModule>;
  fog: { readonly visibility: number; readonly files: number } | null;
  fogLoaded: boolean;
  mark: ActivityMark | null;
  onModule: (id: string) => void;
  onFile: (file: string) => void;
  onBack: () => void;
}) {
  const dependents = useMemo(() => [...new Set(data.edges.filter((e) => e.to === m.id && e.from !== m.id).map((e) => e.from))], [data.edges, m.id]);
  return (
    <Section
      title={m.name}
      actions={
        <button type="button" className="btn btn--ghost btn--sm" onClick={onBack}>
          Overview
        </button>
      }
    >
      {m.description ? <p className="code-atlas__note">{m.description}</p> : null}
      <StatTiles
        items={[
          { label: 'Files', value: m.files.length, hint: 'Drawn in this module' },
          { label: 'Symbols', value: m.symbols },
          { label: 'Lines', value: m.lines },
          { label: 'Links', value: m.dependencies.length + dependents.length, hint: 'Modules it uses plus modules that use it' },
        ]}
      />
      <div className="code-atlas__meter" title="Symbols per file and fan-in/out, 0–100">
        <span className="code-atlas__meter-label">Complexity</span>
        <span className="code-atlas__meter-track" aria-hidden="true">
          <span className="code-atlas__meter-fill" style={{ transform: `scaleX(${Math.max(0.02, m.complexity / 100)})`, background: m.color }} />
        </span>
        <span className="code-atlas__meter-value mono">{m.complexity}</span>
      </div>
      {fogLoaded ? <p className="code-atlas__note">{fog ? `Fog: ${fog.visibility}% visible over ${pluralize(fog.files, 'assessed file')}.` : 'Fog: not assessed.'}</p> : null}
      {mark && activityStrength(mark.at, Date.now()) > 0 ? (
        <p className="code-atlas__note">
          <Swatch color={ACTIVITY_COLORS[mark.verdict]} /> Agent call {VERDICT_WORD[mark.verdict]} {ago(mark.at)}.
        </p>
      ) : null}
      {m.tags.length ? (
        <div className="code-atlas__chips">
          {m.tags.map((t) => (
            <span key={t} className="code-atlas__chip">
              {t}
            </span>
          ))}
        </div>
      ) : null}
      <ModuleLinks label="Depends on" ids={m.dependencies} moduleById={moduleById} onModule={onModule} />
      <ModuleLinks label="Used by" ids={dependents} moduleById={moduleById} onModule={onModule} />
      <h4 className="code-atlas__subhead">Files</h4>
      <div className="code-atlas__rows">
        {m.files.slice(0, 60).map((f) => (
          <FileButton key={f} file={f} onFile={onFile} />
        ))}
      </div>
      {m.files.length > 60 ? <p className="code-atlas__note">{pluralize(m.files.length - 60, 'more file')} in this module.</p> : null}
    </Section>
  );
}

function ModuleLinks({ label, ids, moduleById, onModule }: { label: string; ids: readonly string[]; moduleById: ReadonlyMap<string, AtlasModule>; onModule: (id: string) => void }) {
  const known = ids.filter((id) => moduleById.has(id));
  if (!known.length) return null;
  return (
    <div className="code-atlas__links">
      <span className="code-atlas__links-label">{label}</span>
      {known.map((id) => {
        const dep = moduleById.get(id)!;
        return (
          <button key={id} type="button" className="code-atlas__chip code-atlas__chip--link" onClick={() => onModule(id)}>
            <Swatch color={dep.color} />
            {dep.name}
          </button>
        );
      })}
    </div>
  );
}

function FileCard({
  file,
  module: m,
  drawn,
  dirty,
  inspection,
  fog,
  fogLoaded,
  touches,
  timelineLoaded,
  mark,
  onOpen,
  onBlast,
  onBlastSymbol,
  onHistory,
  onRoute,
  onModule,
  onFile,
  onJumpLine,
  onClose,
}: {
  file: string;
  module: AtlasModule | null;
  drawn: boolean;
  dirty?: boolean;
  inspection?: Load<AtlasFileInspection>;
  fog: AtlasFog['files'][number] | null;
  fogLoaded: boolean;
  touches: number;
  timelineLoaded: boolean;
  mark: ActivityMark | null;
  onOpen: () => void;
  onBlast: () => void;
  onBlastSymbol?: (sym: { readonly id: string; readonly name: string; readonly line: number }) => void;
  onHistory?: (symbolId: string) => void;
  onRoute: (end: 'from' | 'to') => void;
  onModule: (id: string) => void;
  onFile?: (file: string, line?: number) => void;
  onJumpLine?: (line: number) => void;
  onClose?: () => void;
}) {
  // Jargonaut: inline source preview, neighbor jump, symbol jump, and copy-path feedback.
  const [previewOpen, setPreviewOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const detail = inspection?.data?.file === file ? inspection.data : null;
  const previewLines = useMemo(() => (detail?.preview ? detail.preview.split('\n') : []), [detail]);

  const copyPath = () => {
    void navigator.clipboard?.writeText(file).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  };

  return (
    <Section
      title={baseName(file)}
      actions={
        onClose ? (
          <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>
            Close
          </button>
        ) : undefined
      }
    >
      <p className="code-atlas__note mono code-atlas__path">{file}</p>
      <div className="code-atlas__chips">
        {m ? (
          <button type="button" className="code-atlas__chip code-atlas__chip--link" onClick={() => onModule(m.id)}>
            <Swatch color={m.color} />
            {m.name}
          </button>
        ) : null}
        {dirty ? (
          <span className="code-atlas__chip code-atlas__chip--ember">
            <Swatch color="#ff7a1a" />
            Modified
          </span>
        ) : null}
        {detail ? (
          <>
            <span className="code-atlas__chip mono">{detail.language}</span>
            {detail.lineCount > 0 ? <span className="code-atlas__chip mono">{detail.lineCount} lines</span> : null}
            {detail.symbols.length > 0 ? <span className="code-atlas__chip mono">{pluralize(detail.symbols.length, 'symbol')}</span> : null}
          </>
        ) : null}
      </div>
      {!drawn ? <p className="code-atlas__note">Not drawn on the atlas (left out to keep it legible).</p> : null}
      {fogLoaded ? (
        <p className="code-atlas__note">
          {fog
            ? `Fog: ${fogVisibility(fog.darkness)}% visible${fog.reasons.length ? ` — ${fog.reasons.map((r) => FOG_REASON[r]).join(', ')}` : ''}.`
            : 'Fog: not assessed (the code graph does not parse this file).'}
        </p>
      ) : null}
      {timelineLoaded ? <p className="code-atlas__note">{touches ? `Changed in ${pluralize(touches, 'recent commit')}.` : 'Not changed in the recent commits.'}</p> : null}
      {mark && activityStrength(mark.at, Date.now()) > 0 ? (
        <p className="code-atlas__note">
          <Swatch color={ACTIVITY_COLORS[mark.verdict]} /> Agent call {VERDICT_WORD[mark.verdict]} {ago(mark.at)}.
        </p>
      ) : null}
      <div className="code-atlas__actions">
        <button type="button" className="btn btn--primary btn--sm" onClick={onOpen}>
          Reveal in Finder
        </button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={copyPath}>
          {copied ? 'Copied' : 'Copy path'}
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={onBlast}>
          Blast radius
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => onRoute('from')}>
          Route from
        </button>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => onRoute('to')}>
          Route to
        </button>
      </div>

      {inspection?.busy && !detail ? (
        <p className="code-atlas__note" role="status">
          <Spinner label="Inspecting file" /> Loading source preview &amp; neighbors…
        </p>
      ) : null}
      {inspection?.error ? <p className="code-atlas__error">{inspection.error}</p> : null}

      {detail ? (
        <>
          {detail.redacted ? (
            <p className="code-atlas__note">Source preview withheld for a sensitive path.</p>
          ) : detail.preview !== null ? (
            <div className="code-atlas__preview-box">
              <div className="code-atlas__preview-head">
                <button type="button" className="code-atlas__preview-toggle" aria-expanded={previewOpen} onClick={() => setPreviewOpen((v) => !v)}>
                  {previewOpen ? 'Hide preview' : 'Show preview'}
                </button>
                <span className="code-atlas__preview-meta mono">
                  L{detail.startLine}–{detail.endLine}
                  {detail.truncated ? ` of ${detail.lineCount}` : ''}
                </span>
              </div>
              {previewOpen ? (
                <pre className="code-atlas__code" aria-label={`Source preview of ${file}`}>
                  <code>
                    {previewLines.map((lineText, idx) => {
                      const lineNo = detail.startLine + idx;
                      const focused = detail.focusLine === lineNo;
                      return (
                        <span key={lineNo} className={`code-atlas__code-line${focused ? ' is-focused' : ''}`}>
                          <span className="code-atlas__code-num">{lineNo}</span>
                          <span className="code-atlas__code-text">{lineText || ' '}</span>
                        </span>
                      );
                    })}
                  </code>
                </pre>
              ) : null}
            </div>
          ) : null}

          {detail.symbols.length > 0 ? (
            <>
              <h4 className="code-atlas__subhead">Symbols ({detail.symbols.length})</h4>
              <div className="code-atlas__rows">
                {detail.symbols.slice(0, 18).map((sym) => (
                  <div key={sym.id} className="code-atlas__sym-row">
                    <button
                      type="button"
                      className="code-atlas__row"
                      onClick={() => onJumpLine?.(sym.line)}
                      title={`Jump preview to line ${sym.line}`}
                    >
                      <span className="truncate">
                        <strong>{sym.name}</strong> <span className="muted">{sym.kind}</span>
                      </span>
                      <span className="code-atlas__row-detail mono">:{sym.line}</span>
                    </button>
                    {onBlastSymbol ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm code-atlas__step-history"
                        title={`Blast radius for ${sym.name}`}
                        onClick={() => onBlastSymbol(sym)}
                      >
                        Blast
                      </button>
                    ) : null}
                    {onHistory ? (
                      <button
                        type="button"
                        className="btn btn--ghost btn--sm code-atlas__step-history"
                        title={`Git line history for ${sym.name}`}
                        onClick={() => onHistory(sym.id)}
                      >
                        Log
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          ) : null}

          {detail.imports.length > 0 && onFile ? (
            <>
              <h4 className="code-atlas__subhead">Imports ({detail.imports.length})</h4>
              <div className="code-atlas__rows">
                {detail.imports.slice(0, 12).map((dep) => (
                  <FileButton key={dep} file={dep} onFile={onFile} />
                ))}
              </div>
            </>
          ) : null}

          {detail.importedBy.length > 0 && onFile ? (
            <>
              <h4 className="code-atlas__subhead">Imported by ({detail.importedBy.length})</h4>
              <div className="code-atlas__rows">
                {detail.importedBy.slice(0, 12).map((dep) => (
                  <FileButton key={dep} file={dep} onFile={onFile} />
                ))}
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </Section>
  );
}

/** The atlas as a list: same modules, files, lenses and activity, without WebGL. */
function AtlasList({
  data,
  index,
  overlay,
  marks,
  drilled,
  selection,
  onModule,
  onFile,
}: {
  data: AtlasData;
  index: FileIndex;
  overlay: AtlasOverlay;
  marks: { readonly modules: ReadonlyMap<string, ActivityMark>; readonly files: ReadonlyMap<string, ActivityMark> };
  drilled: string | null;
  selection: Selection;
  onModule: (id: string) => void;
  onFile: (file: string) => void;
}) {
  const now = Date.now();
  return (
    <div className="code-atlas__list" role="list" aria-label={`Modules of ${data.projectName}`}>
      {data.modules.map((m) => {
        const open = drilled === m.id;
        const note = overlayNote(overlay, { kind: 'module', moduleId: m.id });
        const mark = marks.modules.get(m.id);
        const live = mark && activityStrength(mark.at, now) > 0 ? mark : null;
        return (
          <div key={m.id} role="listitem" className={`code-atlas__list-item${open ? ' is-open' : ''}`}>
            <button type="button" className="code-atlas__list-head" aria-expanded={open} onClick={() => onModule(m.id)}>
              <Swatch color={m.color} />
              <strong>{m.name}</strong>
              <span className="muted">
                {pluralize(m.files.length, 'file')} · {pluralize(m.symbols, 'symbol')}
              </span>
              {note ? <span className="code-atlas__row-detail">{note}</span> : null}
              {live ? <Swatch color={ACTIVITY_COLORS[live.verdict]} /> : null}
            </button>
            {open ? (
              <div className="code-atlas__rows">
                {m.files.map((f) => {
                  const fileNote = overlayNote(overlay, { kind: 'file', file: f, moduleId: m.id });
                  const fm = marks.files.get(f);
                  const fileLive = fm && activityStrength(fm.at, now) > 0 ? fm : null;
                  const current = selection?.kind === 'file' && selection.file === f;
                  return (
                    <FileButton
                      key={f}
                      file={f}
                      color={fileLive ? ACTIVITY_COLORS[fileLive.verdict] : undefined}
                      detail={current ? 'selected' : (fileNote ?? undefined)}
                      onFile={onFile}
                    />
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
      {index.moduleOf.size < data.totalFiles ? (
        <p className="code-atlas__note">
          {pluralize(index.moduleOf.size, 'file')} of {data.totalFiles} drawn.
        </p>
      ) : null}
    </div>
  );
}
