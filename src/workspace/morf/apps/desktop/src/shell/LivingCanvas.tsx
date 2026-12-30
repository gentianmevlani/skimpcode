// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT); type-checked in Morf, not here.
/**
 * The Living Canvas in Work's stage: the running app plus whatever else was opened beside the conversation,
 * as tabs that survive switching views and restarting (shared/canvas-artifacts.ts, kept by main).
 *
 * - App: the project's running app (WorkPreview), always the first tab.
 * - Insight: a business question answered as a view of the project's records. Its spec is kept; its rows are
 *   read fresh each time through the same AdaptiveSession as My business, from the project's own running app
 *   or the labeled sample data, and the bar above it says which and when.
 * - Document: a reply opened from the conversation ("Open in Canvas"), kept as the text it was written in.
 */
import { createContext, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode } from 'react';
import { Markdown } from '@lobehub/ui';

import type { AdaptiveBridge } from '../../shared/adaptive-api';
import type { CanvasOp, CanvasResult, CanvasState, DocumentArtifact, InsightArtifact } from '../../shared/canvas-artifacts';
import { COMPONENT_RENDERERS, variantFor } from '../components/adaptive/registry-components';
import { stageLayout } from '../components/adaptive/scene';
import { AdaptiveSession } from '../lib/adaptive-session';
import '../components/adaptive/adaptive.css';

/** Opens a reply as a Canvas document; null while no workspace is open or Canvas is unavailable. */
export const CanvasOpen = createContext<((doc: { readonly title: string; readonly markdown: string }) => Promise<void>) | null>(null);
/** Native preview views must step aside when a document or insight covers the app. */
export const CanvasAppVisible = createContext(true);

/** One workspace's canvas from main, kept current by its change broadcasts. */
export function useCanvas(key: string | null): { state: CanvasState | null; problem: string | null; apply: (op: CanvasOp) => Promise<CanvasResult> } {
  const bridge = typeof window === 'undefined' ? undefined : window.wholestackCanvas;
  const [state, setState] = useState<CanvasState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const scope = useMemo(() => ({ live: true }), [bridge, key]);
  useEffect(() => {
    scope.live = true;
    setState(null);
    setProblem(null);
    if (!bridge || !key) return undefined;
    void bridge.state(key).then((r) => scope.live && (r.ok ? setState(r.state) : setProblem(r.reason)), () => scope.live && setProblem('The Canvas could not be read.'));
    const off = bridge.onChanged((next) => { if (scope.live && next.key === key) setState(next); });
    return () => { scope.live = false; off(); };
  }, [bridge, key, scope]);
  const apply = useCallback(async (op: CanvasOp): Promise<CanvasResult> => {
    if (!bridge || !key) return { ok: false, reason: 'The Canvas needs the desktop app and an open project.' };
    let r: CanvasResult;
    try { r = await bridge.apply(key, op); }
    catch { r = { ok: false, reason: 'The Canvas could not be saved. Try again.' }; }
    if (scope.live) {
      if (r.ok) { setState(r.state); setProblem(null); }
      else setProblem(r.reason);
    }
    return r;
  }, [bridge, key, scope]);
  return { state: state?.key === key ? state : null, problem, apply };
}

export interface LivingCanvasProps {
  readonly canvasKey: string | null;
  readonly app: ReactNode;
  readonly appTitle: string;
  readonly adaptive: AdaptiveBridge | null;
  readonly projectName: string;
}

export function LivingCanvas({ canvasKey, app, appTitle, adaptive, projectName }: LivingCanvasProps) {
  const { state, problem, apply } = useCanvas(canvasKey);
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState('');
  useEffect(() => { setAsking(false); setQuestion(''); }, [canvasKey]);
  const items = state?.artifacts.filter((a) => a.kind !== 'app') ?? [];
  const appItem = state?.artifacts.find((a) => a.kind === 'app') ?? null;
  const active = state?.artifacts.find((a) => a.id === state.activeId) ?? null;
  const showApp = !active || active.kind === 'app';
  const projectData = Boolean(canvasKey?.startsWith('project:') && adaptive);
  const tabs = Boolean(state && (items.length > 0 || asking));
  const ask = (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (!q) return;
    void apply({ type: 'open', input: { kind: 'insight', title: q, question: q, workspace: null } }).then((r) => {
      if (r.ok) { setAsking(false); setQuestion(''); }
    });
  };
  return (
    <div className="lc">
      {tabs && state ? <div className="lc-tabs" role="tablist" aria-label="Canvas">
        <button type="button" role="tab" aria-selected={showApp} className={`lc-tab${showApp ? ' is-on' : ''}`} onClick={() => void (appItem ? apply({ type: 'focus', id: appItem.id }) : apply({ type: 'open', input: { kind: 'app', title: appTitle } }))}>
          <span className="lc-tab__title">{appTitle}</span>
        </button>
        {items.map((a) => (
          <div key={a.id} className={`lc-tab${a.id === state.activeId ? ' is-on' : ''}`}>
            <button type="button" role="tab" aria-selected={a.id === state.activeId} className="lc-tab__title" title={a.title} onClick={() => void apply({ type: 'focus', id: a.id })}>
              <span className="lc-tab__kind">{a.kind === 'insight' ? 'Insight' : 'Doc'}</span>{a.title}
            </button>
            <button type="button" className="lc-tab__icon" aria-pressed={a.pinned} aria-label={a.pinned ? `Unpin ${a.title}` : `Pin ${a.title}`} title={a.pinned ? 'Pinned: stays when the Canvas is full' : 'Pin'} onClick={() => void apply({ type: 'pin', id: a.id, pinned: !a.pinned })}>
              <svg width={11} height={11} viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l-1 6 4 4H6l4-4zM12 13v8" fill={a.pinned ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={1.6} /></svg>
            </button>
            <button type="button" className="lc-tab__icon" aria-label={`Close ${a.title}`} title="Close" onClick={() => void apply({ type: 'close', id: a.id })}>
              <svg width={11} height={11} viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth={1.8} /></svg>
            </button>
          </div>
        ))}
        {projectData ? <button type="button" className="lc-tab lc-tab--add" onClick={() => setAsking(true)} title="Ask about your business; the answer opens here">+ Insight</button> : null}
      </div> : state ? <CanvasBar onAsk={projectData ? () => setAsking(true) : null} /> : null}
      {asking ? (
        <form className="lc-ask" onSubmit={ask}>
          <input autoFocus maxLength={600} aria-label="Ask about your business" placeholder="Ask about your business, e.g. customers who haven't paid" value={question} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setAsking(false)} />
          <button type="submit" disabled={!question.trim()}>Show</button>
          <button type="button" onClick={() => setAsking(false)}>Cancel</button>
        </form>
      ) : null}
      {problem ? <p className="lc-problem" role="alert">{problem}</p> : null}
      <div className="lc-body">
        {/* The app stays mounted behind other tabs, so its preview never restarts on a tab switch. */}
        <div className="lc-pane" hidden={!showApp}><CanvasAppVisible.Provider value={showApp}>{app}</CanvasAppVisible.Provider></div>
        {active?.kind === 'insight' && adaptive && canvasKey?.startsWith('project:') ? (
          <InsightView key={active.id} item={active} adaptive={adaptive} projectId={canvasKey.slice('project:'.length)} projectName={projectName} onSpec={(workspace) => void apply({ type: 'insight', id: active.id, question: active.question, workspace })} />
        ) : null}
        {active?.kind === 'insight' && !projectData ? <p className="lc-note" role="status">Business data is unavailable for this workspace. Reconnect the project's data source to reopen this insight.</p> : null}
        {active?.kind === 'document' ? <DocumentView item={active} /> : null}
      </div>
    </div>
  );
}

function CanvasBar({ onAsk }: { onAsk: (() => void) | null }) {
  if (!onAsk) return null;
  return <div className="lc-tabs lc-tabs--quiet"><button type="button" className="lc-tab lc-tab--add" onClick={onAsk} title="Ask about your business; the answer opens here">+ Insight</button></div>;
}

export function InsightView({ item, adaptive, projectId, projectName, onSpec }: { item: InsightArtifact; adaptive: AdaptiveBridge; projectId: string; projectName: string; onSpec: (ws: NonNullable<InsightArtifact['workspace']>) => void }) {
  const session = useMemo(() => new AdaptiveSession(adaptive, projectId), [adaptive, projectId]);
  session.projectName = projectName;
  const s = useSyncExternalStore(session.subscribe, () => session.state);
  const [readAt, setReadAt] = useState<Date | null>(null);
  const [readProblem, setReadProblem] = useState<string | null>(null);
  useEffect(() => {
    const pending = item.workspace ? session.reopen(item.workspace) : item.question ? session.submit(item.question) : null;
    void pending?.catch(() => setReadProblem('The business data could not be read. Reopen this insight to try again.'));
    // Opened once per tab (the session is per tab); a follow-up question is a new insight.
  }, [session]);
  // The rows changed: note when, and keep the spec Jargonaut arranged (never the rows) the first time there is one.
  useEffect(() => { if (Object.keys(s.rows).length > 0) setReadAt(new Date()); }, [s.rows]);
  const kept = useRef(false);
  useEffect(() => {
    if (!s.workspace || item.workspace || kept.current) return;
    kept.current = true;
    onSpec(s.workspace);
  }, [s.workspace, item.workspace, onSpec]);
  const ws = s.workspace;
  const now = new Date();
  const disconnected = s.caps?.dataKind === 'fixture' && !window.__volitionMock;
  const source = disconnected ? 'Business data disconnected' : !s.caps ? 'Reading…' : s.caps.dataKind === 'app' ? `Live from ${projectName || 'your app'}` : 'Sample data · not your business’s records';
  return (
    <div className="lc-pane lc-insight">
      <div className="lc-prov" role="status">
        <span className={`lc-prov__dot${s.caps?.dataKind === 'app' ? ' is-live' : ''}`} aria-hidden="true" />
        <span>{source}</span>
        {readAt ? <span className="lc-prov__time">read {readAt.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</span> : null}
        {item.question ? <span className="lc-prov__q" title="What was asked">“{item.question}”</span> : null}
        <button type="button" className="lc-prov__refresh" disabled={!ws} onClick={() => {
          setReadProblem(null);
          void session.refresh().catch(() => setReadProblem('The business data could not be refreshed. Try again.'));
        }}>Refresh</button>
      </div>
      {readProblem ? <p className="lc-problem" role="alert">{readProblem}</p> : null}
      {disconnected ? <p className="lc-note" role="status">Connect this project's business data to see current records. Sample numbers are available in the demo preview.</p> : null}
      {s.message ? <p className="lc-note">{s.message}</p> : null}
      {Object.entries(s.errors).map(([entity, why]) => <p key={entity} className="lc-problem" role="alert">{entity}: {why}</p>)}
      {ws && !disconnected ? (
        <div className="aw-grid lc-grid">
          {stageLayout(ws).sections.map(({ component: comp, row, col, span }) => {
            const { rows, error } = session.rowsFor(comp.id);
            const Render = COMPONENT_RENDERERS[comp.type];
            return (
              <section key={comp.id} className="aw-section" data-type={comp.type} style={{ gridRow: row, gridColumn: `${col} / span ${span}` }}>
                <header className="aw-section__head"><h3>{comp.title}</h3></header>
                <div className="aw-body">
                  {error ? <p className="aw-error" role="alert">{error}</p> : s.caps ? Render({
                    comp, rows, caps: s.caps, now, detailRow: null, variant: variantFor(span), related: s.rows, selectedId: null,
                    onSelect: (id) => session.select(comp.id, id),
                    // A business change still goes to the owner's approvals (Volition), never straight through.
                    onMove: (entity, id, op, value) => void session.mutate(entity, id, op, value),
                  }) : null}
                </div>
              </section>
            );
          })}
        </div>
      ) : s.status === 'idle' && !s.message ? <p className="lc-note">Nothing to show for that question yet.</p> : null}
    </div>
  );
}

export function DocumentView({ item }: { item: DocumentArtifact }) {
  return (
    <article className="lc-pane lc-doc">
      <p className="lc-doc__from">From {item.source} · {new Date(item.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</p>
      <Markdown className="lc-doc__text" allowHtml={false} enableHtmlPreview={false} enableMermaid={false} enableLatex={false} enableImageGallery={false} fullFeaturedCodeBlock={false} animated={false} components={{ img: ({ alt }) => <span>{alt || 'Image'}</span> }}>{item.markdown}</Markdown>
    </article>
  );
}

/** For the Canvas's tab titles: a reply's first line, without markdown marks. */
export function documentTitle(markdown: string): string {
  const line = markdown.split('\n').map((l) => l.replace(/^[#>*\-\s`]+/, '').trim()).find(Boolean) ?? 'Note';
  return line.length > 60 ? `${line.slice(0, 59).trimEnd()}…` : line;
}

