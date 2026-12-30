// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
// Jargonaut: adapted to run without Morf-only IPCs (Openverse, camera hands, MorfAsk/instant-site) when absent on bridge,
// added first-class support for persisted Jargonaut DocumentArtifact cards (window.wholestackCanvas) with Focus DocumentView,
// added scope-safe storage guard and Obsidian dark-mode drawing/export defaults.
/**
 * The Canvas: infinite spatial drawing, diagramming, sticky notes, photos, tabs, inspector, and workspace document cards.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpRight, ChevronDown, Circle, ClipboardCopy, Diamond, Eraser, FileText, Grid2X2, Hand, Highlighter, ImagePlus, Magnet, MousePointer2, PanelRight, Pencil, Pin, Redo2, Slash, Square, StickyNote, Trash2, Triangle, Type, Undo2 } from 'lucide-react';

import type { CanvasArtifact, CanvasEvent, CanvasExportFormat, CanvasKind, CanvasStatus, HubBridge } from '../../shared/hub-api';
import type { DocumentArtifact } from '../../shared/canvas-artifacts';
import { imageFilter, type CanvasImageAdjustments } from '../../shared/canvas-images';
import { formatRelative } from '../lib/format';
import { DocumentView } from '../shell/LivingCanvas';
import { DEFAULT_STYLE, EMPTY_BOARD, carryAdjustments, commit, constrainDrag, loadBoard, newId, objectFromDrag, parseBoard, redo, strokeBounds, strokeNear, translateStroke, undo, type BoardDocument, type BoardHistory, type BoardObject, type Bounds, type CanvasTool, type CardPosition, type DrawingStyle, type ObjectKind, type Pos, type Stroke } from './board-model';
import { alignMany, copyMany, deleteMany, distributeMany, duplicateMany, elementBounds, elementsById, HANDLES, marqueeHits, pasteMany, resizeFrom, selectionBounds, smartSnap, translateMany, type AlignMode, type BoardClipboard, type Guide, type Handle } from './board-select';
import { DrawingObject, DrawingStroke, drawingPng } from './CanvasDrawing';
import { CanvasToolbar } from './CanvasToolbar';
import { CanvasTabs } from './CanvasTabs';
import { addTab, boardKeyFor, claim, closeTab, loadTabs, renameTab, saveTabs, setActiveTab, tabOf, tabsKeyFor, type TabsState } from './canvas-tabs';
import { CanvasInspector } from './CanvasInspector';
import { exportPhoto, importImageAsset } from './image-assets';
import { KineticGrid } from './KineticGrid';
import './canvas.css';
import './canvas-editor.css';

export type { CanvasTool, Stroke } from './board-model';

type Bridge = Pick<
  HubBridge,
  'canvasStatus' | 'canvasList' | 'canvasMake' | 'canvasCancel' | 'canvasDelete' | 'canvasExport' | 'canvasSaveRecording' | 'canvasArtifactUrl' | 'onCanvasEvent'
>;

const hasMorfArtifactBridge = (b?: Partial<Bridge> | null): b is Bridge =>
  Boolean(
    b
    && typeof b.canvasStatus === 'function'
    && typeof b.canvasList === 'function'
    && typeof b.canvasMake === 'function'
    && typeof b.canvasCancel === 'function'
    && typeof b.canvasDelete === 'function'
    && typeof b.canvasExport === 'function'
    && typeof b.canvasArtifactUrl === 'function'
    && typeof b.onCanvasEvent === 'function',
  );

export interface CanvasViewProps {
  /** Optional Morf artifact bridge; when absent (Jargonaut), spatial drawing/tabs/inspector/photos/documents run natively without Morf-only IPCs. */
  bridge?: Partial<Bridge> | null;
  onBuildApp?: (prompt: string) => void;
  /** Canvas as a full workspace page: horizontal floating toolbar, KineticGrid background, and top tabs. */
  page?: boolean;
  /** Where the canvases' tabs are drawn (the header bar). */
  tabsSlot?: HTMLElement | null;
  /** Optional header actions slot. */
  actionsSlot?: HTMLElement | null;
  /** Per-workspace storage scope (e.g. `repo:/path/to/repo`), isolating tabs and boards across repositories. */
  scope?: string | null;
  /** Optional pinned node at the board's top left. */
  pinned?: (tab: string) => PinnedOnBoard | null;
  /** Notified whenever the active tab changes. */
  onTab?: (tab: string) => void;
  /** Jargonaut: persisted workspace DocumentArtifact cards (window.wholestackCanvas) rendered on the spatial board. */
  documents?: readonly DocumentArtifact[];
  /** Jargonaut: id of a document just created in the Canvas so it is claimed on the active tab. */
  claimDocumentId?: string | null;
  /** Jargonaut: toggle pin on a persisted DocumentArtifact. */
  onPinDocument?: (id: string, pinned: boolean) => void;
  /** Jargonaut: close/remove a persisted DocumentArtifact. */
  onDeleteDocument?: (id: string) => void;
  /** Jargonaut: optional external error/problem banner (e.g. from window.wholestackCanvas). */
  externalProblem?: string | null;
  /** Jargonaut: callback exposing current tab/layer/card counts for header status. */
  onStats?: (stats: { readonly layers: number; readonly cards: number; readonly tabs: number }) => void;
}

/** Something the host draws on the board itself, panned and zoomed with it. Clicks and typing in it stay its own. */
export interface PinnedOnBoard {
  readonly node: ReactNode;
  readonly width: number;
}

const KIND_LABEL: Record<CanvasKind, string> = { document: 'Document', logo: 'Logo', slides: 'Slides', video: 'Video', page: 'Page', image: 'Image' };

const EXPORTS: Record<CanvasKind, ReadonlyArray<{ format: CanvasExportFormat; label: string }>> = {
  document: [{ format: 'pdf', label: 'PDF' }, { format: 'png', label: 'PNG' }, { format: 'html', label: 'HTML' }],
  logo: [{ format: 'svg', label: 'SVG' }, { format: 'png', label: 'PNG' }, { format: 'pdf', label: 'PDF' }],
  slides: [{ format: 'pdf', label: 'PDF deck' }, { format: 'png', label: 'PNG (slide 1)' }, { format: 'html', label: 'HTML' }],
  video: [{ format: 'html', label: 'HTML player' }, { format: 'png', label: 'PNG (first frame)' }],
  page: [{ format: 'html', label: 'HTML' }, { format: 'pdf', label: 'PDF' }, { format: 'png', label: 'PNG' }],
  image: [{ format: 'png', label: 'PNG' }, { format: 'html', label: 'HTML' }],
};

/** Display width on the board, by kind; height follows the native aspect. */
const CARD_W: Record<CanvasKind, number> = { document: 300, logo: 380, slides: 420, video: 420, page: 420, image: 420 };
const GAP = 28;
/** Marks board elements on the system clipboard so a paste can tell them from ordinary text. */
const CLIP_MARK = 'morf-canvas-clip:';
interface BoardControls { zoomBy(factor: number): void; reset(): void; fit(): void }

interface Progress {
  readonly chars: number;
  readonly tail: string;
}

interface Camera {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

function initialDrawingStyle(): DrawingStyle {
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.mode === 'dark';
  return { ...DEFAULT_STYLE, color: dark ? '#f5f5f2' : '#292524', width: 3, fontSize: 22 };
}

function exportBackgroundColor(): string {
  if (typeof document === 'undefined') return '#ffffff';
  if (document.documentElement.dataset.mode === 'dark') {
    const stage = getComputedStyle(document.documentElement).getPropertyValue('--stage').trim();
    return stage || '#050505';
  }
  return '#ffffff';
}

export function CanvasView({
  bridge = null,
  page = false,
  tabsSlot = null,
  scope = null,
  pinned,
  onTab,
  documents = [],
  claimDocumentId = null,
  onPinDocument,
  onDeleteDocument,
  externalProblem = null,
  onStats,
}: CanvasViewProps) {
  const artifactBridge = useMemo(() => (hasMorfArtifactBridge(bridge) ? bridge : null), [bridge]);
  const [_status, setStatus] = useState<CanvasStatus | null>(null);
  const [items, setItems] = useState<readonly CanvasArtifact[] | null>(() => (artifactBridge ? null : []));
  const [progress, setProgress] = useState<Readonly<Record<string, Progress>>>({});
  const [versions, setVersions] = useState<Readonly<Record<string, number>>>({});
  const [selected, setSelected] = useState<string | null>(null);
  // Several drawn elements at once (shift-click, marquee, ⌘A); `selected` stays the one the inspector leads with.
  const [selection, setSelection] = useState<readonly string[]>([]);
  // The text or note being typed into on the board itself, if any.
  const [editing, setEditing] = useState<string | null>(null);
  const clipboard = useRef<BoardClipboard | null>(null);
  const boardControls = useRef<BoardControls | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [focusedDocId, setFocusedDocId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'error' | 'info'; text: string } | null>(null);
  const [tool, setTool] = useState<CanvasTool>('select');

  // Tabs: each is its own canvas, with its own board and its own cards (canvas-tabs.ts).
  const [tabs, setTabs] = useState<TabsState>(() => (page ? loadTabs(typeof window !== 'undefined' ? window.localStorage : null, scope) : loadTabs(null)));
  const keyOf = useCallback((id: string) => boardKeyFor(id, scope), [scope]);
  const boardKey = useRef(keyOf(tabs.active));
  // Guard against saving a stale board into a newly-switched scope/tab key before state catches up.
  const loadedKey = useRef(boardKey.current);

  const [history, setHistory] = useState<BoardHistory>(() => {
    let present = EMPTY_BOARD;
    try { present = loadBoard(window.localStorage, boardKey.current); } catch { /* session-only board */ }
    return { past: [], present, future: [] };
  });
  const board = history.present;
  const { strokes, objects, layers, moved } = board;

  const [style, setStyle] = useState<DrawingStyle>(initialDrawingStyle);
  const [collapsed, setCollapsed] = useState(() => readStore<boolean>('wholestack.canvas.toolbar-collapsed', false) === true);
  const [inspectorOpen, setInspectorOpen] = useState(() => !page && typeof window !== 'undefined' && window.innerWidth >= 1100);
  const [grid, setGrid] = useState(true);
  const [snap, setSnap] = useState(false);
  const [saved, setSaved] = useState(true);
  const section = useRef<HTMLElement | null>(null);
  const [importing, setImporting] = useState(false);
  const imageInput = useRef<HTMLInputElement>(null);
  const dockWrap = useRef<HTMLDivElement>(null);
  const insertionPoint = useRef<Pos>({ x: 120, y: 120 });
  const updateCenter = useCallback((position: Pos) => { insertionPoint.current = position; }, []);
  const [placements, setPlacements] = useState<ReadonlyMap<string, Bounds>>(new Map());

  // Jargonaut: reload tabs & board safely if `scope` changes without a host remount.
  const scopeRef = useRef(scope);
  useEffect(() => {
    if (scopeRef.current === scope) return;
    scopeRef.current = scope;
    const nextTabs = page ? loadTabs(window.localStorage, scope) : loadTabs(null);
    const nextKey = boardKeyFor(nextTabs.active, scope);
    boardKey.current = nextKey;
    loadedKey.current = nextKey;
    let present = EMPTY_BOARD;
    try { present = loadBoard(window.localStorage, nextKey); } catch { /* session-only board */ }
    setTabs(nextTabs);
    setHistory({ past: [], present, future: [] });
    setSelected(null);
    setSelection([]);
    setEditing(null);
    setFocused(null);
    setFocusedDocId(null);
  }, [scope, page]);

  // Jargonaut: claim newly created workspace documents on the currently active tab.
  const claimedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!page || !claimDocumentId || claimedRef.current === claimDocumentId) return;
    claimedRef.current = claimDocumentId;
    setTabs((current) => {
      const next = claim(current, claimDocumentId);
      if (next !== current) saveTabs(window.localStorage, next, scope);
      return next;
    });
  }, [claimDocumentId, page, scope]);

  const edit = useCallback((update: (doc: BoardDocument) => BoardDocument) => setHistory(h => commit(h, update(h.present))), []);
  const setStrokes = (next: readonly Stroke[]) => edit(doc => ({ ...doc, strokes: next }));
  const selectElement = useCallback((id: string | null, additive = false) => {
    if (!id) { setSelected(null); setSelection([]); return; }
    setInspectorOpen(true);
    setSelection(current => {
      if (!additive) return [id];
      const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id];
      setSelected(next.at(-1) ?? null); return next;
    });
    if (!additive) setSelected(id);
  }, []);
  const selectMany = useCallback((ids: readonly string[]) => { setSelection(ids); setSelected(ids.at(-1) ?? null); if (ids.length) setInspectorOpen(true); }, []);

  // Only drawn elements take part in group edits; card ids are ignored for group ops.
  const elementSelection = useMemo(() => { const known = elementsById(board); return selection.filter(id => known.has(id)); }, [selection, board]);
  useEffect(() => {
    const known = elementsById(board);
    const hasCard = (id: string) => (items ?? []).some(a => a.id === id) || documents.some(d => d.id === id);
    if (selection.some(id => !known.has(id) && !hasCard(id))) {
      setSelection(current => current.filter(id => known.has(id) || hasCard(id)));
    }
  }, [board, items, documents, selection]);
  useEffect(() => { if (editing && !board.objects.some(o => o.id === editing)) setEditing(null); }, [board, editing]);
  useEffect(() => { if (selected === null) setSelection(current => current.length ? [] : current); }, [selected]);

  // A floating editing sheet (narrow windows) stops above the dock, whatever its height.
  useEffect(() => {
    const wrap = dockWrap.current, root = wrap?.closest<HTMLElement>('.cv');
    if (!wrap || !root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => root.style.setProperty('--cv-dock-h', `${wrap.offsetHeight}px`));
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  // Persist board changes under the active scoped tab key.
  useEffect(() => {
    if (loadedKey.current !== boardKey.current) return;
    try { window.localStorage.setItem(boardKey.current, JSON.stringify(board)); setSaved(true); }
    catch { setSaved(false); }
  }, [board]);

  // Cross-window storage sync for the active board.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key !== boardKey.current || event.newValue === null) return;
      let next: BoardDocument;
      try { next = loadBoard(window.localStorage, boardKey.current); } catch { return; }
      setHistory((h) => commit(h, next));
    };
    window.addEventListener('storage', follow);
    return () => window.removeEventListener('storage', follow);
  }, []);

  // Cross-window storage sync for tabs.
  useEffect(() => {
    if (!page) return undefined;
    const follow = (event: StorageEvent) => {
      if (event.key !== tabsKeyFor(scope) || event.newValue === null) return;
      const next = loadTabs(window.localStorage, scope);
      setTabs(next);
      const nextKey = keyOf(next.active);
      if (nextKey === boardKey.current) return;
      boardKey.current = nextKey;
      loadedKey.current = nextKey;
      let present = EMPTY_BOARD;
      try { present = loadBoard(window.localStorage, nextKey); } catch { /* session-only board */ }
      setHistory({ past: [], present, future: [] });
      setSelected(null); setFocused(null); setFocusedDocId(null);
    };
    window.addEventListener('storage', follow);
    return () => window.removeEventListener('storage', follow);
  }, [page, scope, keyOf]);
  useEffect(() => writeStore('wholestack.canvas.toolbar-collapsed', collapsed), [collapsed]);

  const bump = useCallback((id: string) => setVersions((v) => ({ ...v, [id]: (v[id] ?? 0) + 1 })), []);
  const upsert = useCallback((a: CanvasArtifact) => setItems((list) => [a, ...(list ?? []).filter((x) => x.id !== a.id)]), []);

  // Only subscribe to Morf artifact IPC when the host exposes it.
  useEffect(() => {
    if (!artifactBridge) { setItems([]); return undefined; }
    let live = true;
    void artifactBridge.canvasStatus().then((s) => live && setStatus(s), () => live && setStatus({ available: false, model: '', reason: 'The Canvas did not answer.' }));
    void artifactBridge.canvasList().then((l) => live && setItems(l), () => live && setItems([]));
    const off = artifactBridge.onCanvasEvent((e: CanvasEvent) => {
      if (e.type === 'progress') {
        setProgress((p) => ({ ...p, [e.id]: { chars: e.chars, tail: e.tail } }));
        if (e.title) setItems((list) => list?.map((a) => (a.id === e.id && a.title !== e.title ? { ...a, title: e.title! } : a)) ?? list);
        bump(e.id);
        return;
      }
      upsert(e.artifact);
      bump(e.artifact.id);
      if (e.type !== 'started') setProgress((p) => {
        const { [e.artifact.id]: _gone, ...rest } = p;
        return rest;
      });
      if (e.type === 'failed' && e.artifact.error && e.artifact.error !== 'Stopped.') setNotice({ tone: 'error', text: e.artifact.error });
    });
    return () => { live = false; off(); };
  }, [artifactBridge, bump, upsert]);

  // Visible Morf artifacts + Jargonaut DocumentArtifacts for the active tab.
  const visibleItems = useMemo(
    () => (items === null || !page ? items : items.filter((a) => tabOf(tabs, a.id) === tabs.active)),
    [items, tabs, page],
  );
  const visibleDocs = useMemo(
    () => (!page ? documents : documents.filter((d) => tabOf(tabs, d.id) === tabs.active)),
    [documents, tabs, page],
  );

  useEffect(() => {
    onStats?.({ layers: layers.length, cards: (visibleItems?.length ?? 0) + visibleDocs.length, tabs: tabs.tabs.length });
  }, [onStats, layers.length, visibleItems, visibleDocs.length, tabs.tabs.length]);

  const target = selected ? (visibleItems?.find((a) => a.id === selected) ?? null) : null;
  const targetDoc = selected ? (visibleDocs.find((d) => d.id === selected) ?? null) : null;

  const changeTabs = (next: TabsState) => { saveTabs(window.localStorage, next, scope); setTabs(next); };
  const openTab = (id: string) => {
    const next = setActiveTab(tabs, id);
    if (next === tabs) return;
    const nextKey = keyOf(next.active);
    boardKey.current = nextKey;
    loadedKey.current = nextKey;
    let present = EMPTY_BOARD;
    try { present = loadBoard(window.localStorage, nextKey); } catch { /* session-only board */ }
    setHistory({ past: [], present, future: [] });
    setSelected(null); setFocused(null); setFocusedDocId(null); setProgress({});
    changeTabs(next);
  };
  const newTab = () => {
    const next = addTab(tabs);
    if (next === tabs) return;
    const nextKey = keyOf(next.active);
    boardKey.current = nextKey;
    loadedKey.current = nextKey;
    setHistory({ past: [], present: EMPTY_BOARD, future: [] });
    setSelected(null); setFocused(null); setFocusedDocId(null);
    changeTabs(next);
  };
  const dropTab = (id: string) => {
    const closed = closeTab(tabs, id);
    if (closed === tabs) return;
    const heir = closed.tabs[0]!.id;
    const leaving = [
      ...(items ?? []).filter((a) => tabOf(tabs, a.id) === id).map((a) => a.id),
      ...documents.filter((d) => tabOf(tabs, d.id) === id).map((d) => d.id),
    ];
    let closing = EMPTY_BOARD;
    try { closing = id === tabs.active ? board : loadBoard(window.localStorage, keyOf(id)); } catch { /* nothing to carry */ }
    try { window.localStorage.removeItem(keyOf(id)); } catch { /* tab is gone either way */ }
    if (heir !== closed.active) {
      try { window.localStorage.setItem(keyOf(heir), JSON.stringify(carryAdjustments(closing, loadBoard(window.localStorage, keyOf(heir)), leaving))); } catch { /* carry best-effort */ }
    }
    if (closed.active !== tabs.active) {
      const nextKey = keyOf(closed.active);
      boardKey.current = nextKey;
      loadedKey.current = nextKey;
      let present = EMPTY_BOARD;
      try { present = loadBoard(window.localStorage, nextKey); } catch { /* session-only board */ }
      if (closed.active === heir) present = carryAdjustments(closing, present, leaving);
      setHistory({ past: [], present, future: [] });
      setSelected(null); setFocused(null); setFocusedDocId(null);
    } else if (closed.active === heir) {
      setHistory((h) => ({ ...h, present: carryAdjustments(closing, h.present, leaving) }));
    }
    changeTabs(closed);
  };

  useEffect(() => { onTab?.(tabs.active); }, [onTab, tabs.active]);

  const removeArtifact = async (id: string) => {
    if (artifactBridge) await artifactBridge.canvasDelete(id).catch(() => undefined);
    setItems((list) => list?.filter((a) => a.id !== id) ?? list);
    edit(doc => { const { [id]: _gone, ...rest } = doc.moved; return { ...doc, moved: rest }; });
    if (selected === id) setSelected(null);
    if (focused === id) setFocused(null);
  };

  const removeDocument = (id: string) => {
    onDeleteDocument?.(id);
    edit(doc => { const { [id]: _gone, ...rest } = doc.moved; return { ...doc, moved: rest }; });
    if (selected === id) setSelected(null);
    if (focusedDocId === id) setFocusedDocId(null);
  };

  const exportAs = async (a: CanvasArtifact, format: CanvasExportFormat) => {
    if (!artifactBridge) return;
    const res = await artifactBridge.canvasExport(a.id, format, board.adjustments[a.id]).catch((err: unknown) => ({ ok: false, error: String(err) }));
    if (res.ok && 'path' in res && res.path) setNotice({ tone: 'info', text: `Saved to ${res.path}` });
    else if (res.error) setNotice({ tone: 'error', text: res.error });
  };

  const focusedArtifact = focused ? (items?.find((a) => a.id === focused) ?? null) : null;
  const focusedDoc = focusedDocId ? (documents.find((d) => d.id === focusedDocId) ?? null) : null;
  const updateObject = (id: string, patch: Partial<BoardObject>) => edit(doc => ({ ...doc, objects: doc.objects.map(item => item.id === id && (!item.locked || patch.locked !== undefined) ? { ...item, ...patch } : item) }));
  const updateStroke = (stroke: Stroke) => edit(doc => ({ ...doc, strokes: doc.strokes.map(item => item.id === stroke.id && (!item.locked || stroke.locked === false) ? stroke : item) }));
  const targets = () => (elementSelection.length ? elementSelection : selected && elementsById(board).has(selected) ? [selected] : []);
  const deleteDrawing = () => { const ids = targets(); if (!ids.length) return; edit(doc => deleteMany(doc, ids)); selectElement(null); };
  const duplicateDrawing = () => {
    const ids = targets(); if (!ids.length) return;
    let made: string[] = [];
    edit(doc => { const result = duplicateMany(doc, ids); made = result.ids; return result.doc; });
    if (made.length) selectMany(made);
  };
  const nudge = (dx: number, dy: number) => { const ids = targets(); if (ids.length) edit(doc => translateMany(doc, ids, dx, dy)); };
  const copyDrawing = () => {
    const ids = targets(); if (!ids.length) return;
    const clip = copyMany(board, ids); clipboard.current = clip;
    void navigator.clipboard?.writeText(`${CLIP_MARK}${JSON.stringify(clip)}`).catch(() => undefined);
  };
  const pasteClip = (clip: BoardClipboard) => {
    const checked = parseBoard({ version: 1, objects: clip.objects, strokes: clip.strokes });
    if (!checked.objects.length && !checked.strokes.length) return;
    let made: string[] = [];
    edit(doc => { const result = pasteMany(doc, { version: 1, objects: checked.objects, strokes: checked.strokes }); made = result.ids; return result.doc; });
    if (made.length) { selectMany(made); setTool('select'); }
  };
  const addText = (text: string) => {
    const object = { ...objectFromDrag('text', insertionPoint.current, insertionPoint.current, style), text: text.slice(0, 10000) };
    edit(doc => ({ ...doc, objects: [...doc.objects, object] })); selectElement(object.id); setTool('select');
  };
  const exportBoard = async (copy = false) => {
    try {
      const png = await drawingPng(strokes, objects, layers, exportBackgroundColor());
      if (!png) { setNotice({ tone: 'info', text: 'Draw or place something first; an empty board has nothing to export.' }); return; }
      if (copy) {
        const blob = await (await fetch(png)).blob();
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        setNotice({ tone: 'info', text: 'The board is on your clipboard as a PNG.' });
      } else {
        const link = document.createElement('a');
        link.download = `${tabs.tabs.find(t => t.id === tabs.active)?.name ?? 'Canvas'}.png`;
        link.href = png;
        link.click();
      }
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'The board could not be exported.' });
    }
  };
  const importPhoto = async (file: File) => {
    setImporting(true);
    try {
      const asset = await importImageAsset(file), w = Math.min(440, asset.width);
      const object: BoardObject = { ...objectFromDrag('image', insertionPoint.current, insertionPoint.current, style), imageId: asset.id, text: asset.name, w, h: w * asset.height / asset.width };
      edit(doc => ({ ...doc, objects: [...doc.objects, object] })); selectElement(object.id); setTool('select');
    } catch (error) {
      setNotice({ tone: 'error', text: error instanceof Error ? error.message : 'This photo could not be imported.' });
    } finally {
      setImporting(false);
      if (imageInput.current) imageInput.current.value = '';
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (e.defaultPrevented || el?.closest('[role="dialog"], .cv-focus') || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
      const modifier = e.metaKey || e.ctrlKey, key = e.key.toLowerCase();
      if (modifier && key === 'z') { e.preventDefault(); setHistory(e.shiftKey ? redo : undo); return; }
      if (modifier && key === 'y') { e.preventDefault(); setHistory(redo); return; }
      if (modifier && key === 'd') { e.preventDefault(); duplicateDrawing(); return; }
      if (modifier && key === 'a') { e.preventDefault(); selectMany(layers); return; }
      if (modifier && key === 'c') { if (targets().length) { e.preventDefault(); copyDrawing(); } return; }
      if (modifier && (key === '0' || e.key === '=' || e.key === '+' || e.key === '-')) { e.preventDefault(); if (key === '0') boardControls.current?.reset(); else boardControls.current?.zoomBy(e.key === '-' ? 1 / 1.2 : 1.2); return; }
      if (modifier) return;
      if (e.shiftKey && e.key === '!') { e.preventDefault(); boardControls.current?.fit(); return; }
      if (e.key.startsWith('Arrow')) {
        if (!targets().length) return;
        e.preventDefault(); const step = e.shiftKey ? 10 : 1;
        nudge(e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0, e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0); return;
      }
      if (e.altKey) return;
      if (e.key === 'Delete' || e.key === 'Backspace') { if (targets().length) { e.preventDefault(); deleteDrawing(); } return; }
      if (e.key === 'Enter' && selected && objects.some(o => o.id === selected && (o.kind === 'text' || o.kind === 'note') && !o.locked)) { e.preventDefault(); setEditing(selected); return; }
      const next = TOOLS.find(entry => entry.key.toLowerCase() === key);
      if (next) { e.preventDefault(); setTool(next.id); }
      else if (e.key === 'Escape' && (selected || editing)) { e.preventDefault(); setEditing(null); selectElement(null); }
    };
    const onPaste = (e: ClipboardEvent) => {
      const el = e.target instanceof HTMLElement ? e.target : null;
      if (el?.closest('[role="dialog"], .cv-focus') || (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)))) return;
      const image = Array.from(e.clipboardData?.files ?? []).find(file => file.type.startsWith('image/'));
      if (image) { e.preventDefault(); void importPhoto(image); return; }
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (text.startsWith(CLIP_MARK)) { e.preventDefault(); try { pasteClip(JSON.parse(text.slice(CLIP_MARK.length)) as BoardClipboard); } catch { /* not a board clip */ } return; }
      if (clipboard.current && !text) { e.preventDefault(); pasteClip(clipboard.current); return; }
      if (text.trim()) { e.preventDefault(); addText(text.trim()); }
    };
    window.addEventListener('keydown', onKey); window.addEventListener('paste', onPaste);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('paste', onPaste); };
  }, [selected, selection, objects, strokes, layers, board]);

  const tools = (
    <Tools tool={tool} onTool={setTool} collapsed={collapsed && !page} onCollapse={() => setCollapsed(v => !v)} rail={page}
      canUndo={history.past.length > 0} canRedo={history.future.length > 0} onUndo={() => setHistory(undo)} onRedo={() => setHistory(redo)}
      grid={grid} onGrid={() => setGrid(v => !v)} snap={snap} onSnap={() => setSnap(v => !v)} sidebar={inspectorOpen} onSidebar={() => setInspectorOpen(v => !v)}
      onImport={() => imageInput.current?.click()} importing={importing} />
  );

  const activeNotice = notice ?? (externalProblem ? { tone: 'error' as const, text: externalProblem } : null);
  const message = activeNotice ? (
    <div className={`cv-notice ${activeNotice.tone === 'error' ? 'is-error' : ''}`} role={activeNotice.tone === 'error' ? 'alert' : 'status'}>
      <span>{activeNotice.text}</span>
      {notice ? (
        <button type="button" className="cv-notice__close" aria-label="Dismiss" onClick={() => setNotice(null)}>
          <CloseGlyph />
        </button>
      ) : null}
    </div>
  ) : null;

  const pinnedNow = page && pinned ? pinned(tabs.active) : null;
  const selectedCardId = target?.id ?? targetDoc?.id ?? null;

  return (
    <section ref={section} className={`cv ${page ? 'cv--page' : ''} ${inspectorOpen ? 'has-editor' : ''}`} aria-label="Canvas" onDragOver={event => { if (Array.from(event.dataTransfer.types).includes('Files')) event.preventDefault(); }} onDrop={event => { const image = Array.from(event.dataTransfer.files).find(file => file.type.startsWith('image/')); if (image) { event.preventDefault(); void importPhoto(image); } }}>
      <div className={`cv-workspace ${grid ? 'has-grid' : ''}`}>
        {visibleItems === null ? (
          <div className="cv__loading" aria-live="polite">
            <span className="cv-spinner" aria-hidden="true" /> Opening the Canvas
          </div>
        ) : (
          <Board
            items={visibleItems}
            documents={visibleDocs}
            pinned={pinnedNow}
            kinetic={page && grid}
            bridge={artifactBridge}
            versions={versions}
            progress={progress}
            selected={selected}
            selection={elementSelection}
            editing={editing}
            onEdit={setEditing}
            onText={(id, text) => updateObject(id, { text })}
            onControls={controls => { boardControls.current = controls; }}
            onSelectMany={selectMany}
            tool={tool}
            strokes={strokes}
            objects={objects}
            layers={layers}
            style={style}
            snap={snap}
            moved={moved}
            adjustments={board.adjustments}
            onStrokes={setStrokes}
            onObject={(object) => { edit(doc => ({ ...doc, objects: [...doc.objects, object] })); selectElement(object.id); setTool('select'); if (object.kind === 'text' || object.kind === 'note') setEditing(object.id); }}
            onDrawingMove={(ids, dx, dy) => edit(doc => translateMany(doc, ids, dx, dy))}
            onResize={(id, box) => updateObject(id, box)}
            onMove={(id, pos) => edit(doc => ({ ...doc, moved: { ...doc.moved, [id]: { ...doc.moved[id], ...pos } } }))}
            onLayout={setPlacements}
            onCenter={updateCenter}
            onSelect={selectElement}
            onOpen={setFocused}
            onOpenDoc={setFocusedDocId}
            onStop={(id) => { if (artifactBridge) void artifactBridge.canvasCancel(id); }}
          />
        )}

        <input ref={imageInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" tabIndex={-1} aria-label="Import photo file" onChange={event => { const file = event.target.files?.[0]; if (file) void importPhoto(file); }} />

        {page ? (
          <div className="cv-toolbar">
            <CanvasToolbar
              tools={TOOLS} tool={tool} onTool={setTool}
              canUndo={history.past.length > 0} canRedo={history.future.length > 0} onUndo={() => setHistory(undo)} onRedo={() => setHistory(redo)}
              grid={grid} onGrid={() => setGrid(v => !v)} snap={snap} onSnap={() => setSnap(v => !v)} sidebar={inspectorOpen} onSidebar={() => setInspectorOpen(v => !v)}
              importing={importing} onImport={() => imageInput.current?.click()}
            />
          </div>
        ) : null}

        {page && tabsSlot ? createPortal(<CanvasTabs state={tabs} onSwitch={openTab} onAdd={newTab} onRename={(id, name) => changeTabs(renameTab(tabs, id, name))} onClose={dropTab} />, tabsSlot) : null}

        <div ref={dockWrap} className="cv-dock-wrap">
          {page ? null : tools}
          {message}
        </div>
      </div>

      {inspectorOpen ? (
        <CanvasInspector
          document={board}
          selected={selected}
          selection={elementSelection}
          onAlign={mode => edit(doc => alignMany(doc, elementSelection, mode))}
          onDistribute={axis => edit(doc => distributeMany(doc, elementSelection, axis))}
          onExportBoard={() => void exportBoard(false)}
          onCopyBoard={() => void exportBoard(true)}
          onEdit={setEditing}
          artifact={target}
          docCard={targetDoc}
          artifactRect={selectedCardId ? placements.get(selectedCardId) ?? null : null}
          style={style}
          saved={saved}
          onStyle={patch => setStyle(s => ({ ...s, ...patch }))}
          onObject={updateObject}
          onStroke={updateStroke}
          onArtifact={position => {
            if (selectedCardId) edit(doc => ({ ...doc, moved: { ...doc.moved, [selectedCardId]: { x: position.x, y: position.y, w: position.w } } }));
          }}
          onSelect={selectElement}
          onDuplicate={duplicateDrawing}
          onDelete={deleteDrawing}
          onReorder={(id, direction) => edit(doc => { const order = [...doc.layers], from = order.indexOf(id), to = Math.max(0, Math.min(order.length - 1, from + direction)); if (from < 0 || from === to) return doc; order.splice(from, 1); order.splice(to, 0, id); return { ...doc, layers: order }; })}
          onArtifactAdjustments={adjustments => { if (target) edit(doc => ({ ...doc, adjustments: { ...doc.adjustments, [target.id]: adjustments } })); }}
          onExportPhoto={() => { const object = objects.find(item => item.id === selected); if (object?.imageId) void exportPhoto(object.imageId, object.adjustments).catch(error => setNotice({ tone: 'error', text: String(error) })); }}
          onClose={() => setInspectorOpen(false)}
          onOpenArtifact={() => {
            if (target) setFocused(target.id);
            else if (targetDoc) setFocusedDocId(targetDoc.id);
          }}
          onPinDoc={onPinDocument}
          onDeleteDoc={onDeleteDocument ? removeDocument : undefined}
        />
      ) : null}

      {focusedArtifact && artifactBridge ? (
        <Focus
          artifact={focusedArtifact}
          bridge={artifactBridge}
          version={versions[focusedArtifact.id] ?? 0}
          writing={focusedArtifact.status === 'writing'}
          adjustments={board.adjustments[focusedArtifact.id]}
          onClose={() => setFocused(null)}
          onRevise={() => { setSelected(focusedArtifact.id); setFocused(null); }}
          onExport={(f) => void exportAs(focusedArtifact, f)}
          onDelete={() => void removeArtifact(focusedArtifact.id)}
          onNotice={setNotice}
        />
      ) : null}

      {focusedDoc ? (
        <DocumentFocus
          doc={focusedDoc}
          onClose={() => setFocusedDocId(null)}
          onPin={onPinDocument ? () => onPinDocument(focusedDoc.id, !focusedDoc.pinned) : undefined}
          onDelete={onDeleteDocument ? () => removeDocument(focusedDoc.id) : undefined}
          onCopied={() => setNotice({ tone: 'info', text: `Copied “${focusedDoc.title}” markdown to clipboard.` })}
        />
      ) : null}
    </section>
  );
}

// ── The board ───────────────────────────────────────────────────────────

function layout(
  items: readonly CanvasArtifact[],
  documents: readonly DocumentArtifact[],
  width: number,
  moved: Readonly<Record<string, CardPosition>>,
  left = 0,
): Map<string, Bounds> {
  const colW = 420;
  const cols = Math.max(1, Math.floor((width + GAP) / (colW + GAP)));
  const heights = new Array<number>(cols).fill(0);
  const out = new Map<string, { x: number; y: number; w: number; h: number }>();

  const place = (id: string, w: number, h: number) => {
    const own = moved[id];
    if (own) {
      out.set(id, { x: own.x, y: own.y, w, h });
      return;
    }
    let col = 0;
    for (let i = 1; i < cols; i++) if (heights[i]! < heights[col]!) col = i;
    out.set(id, { x: left + col * (colW + GAP) + (colW - w) / 2, y: heights[col]!, w, h });
    heights[col]! += h + GAP;
  };

  for (const a of items) {
    const w = moved[a.id]?.w ?? Math.min(colW, CARD_W[a.kind]);
    const h = Math.round((w * a.height) / a.width) + 64;
    place(a.id, w, h);
  }
  for (const d of documents) {
    const w = moved[d.id]?.w ?? 360;
    const h = Math.round(w * 0.68);
    place(d.id, w, h);
  }
  return out;
}

function capture(el: Element, id: number): void {
  try {
    el.setPointerCapture(id);
  } catch {
    /* pointer may no longer belong to the board */
  }
}

function Board({ items, documents, pinned = null, kinetic = false, bridge, versions, progress, selected, selection, editing, tool, strokes, objects, layers, style, snap, moved, adjustments, onStrokes, onObject, onDrawingMove, onResize, onMove, onLayout, onCenter, onSelect, onSelectMany, onEdit, onText, onControls, onOpen, onOpenDoc, onStop }: {
  items: readonly CanvasArtifact[];
  documents: readonly DocumentArtifact[];
  pinned?: PinnedOnBoard | null;
  kinetic?: boolean;
  bridge: Bridge | null;
  versions: Readonly<Record<string, number>>;
  progress: Readonly<Record<string, Progress>>;
  selected: string | null;
  selection: readonly string[];
  editing: string | null;
  tool: CanvasTool;
  strokes: readonly Stroke[];
  objects: readonly BoardObject[];
  layers: readonly string[];
  style: DrawingStyle;
  snap: boolean;
  moved: Readonly<Record<string, CardPosition>>;
  adjustments: Readonly<Record<string, CanvasImageAdjustments>>;
  onStrokes: (next: readonly Stroke[]) => void;
  onObject: (object: BoardObject) => void;
  onDrawingMove: (ids: readonly string[], dx: number, dy: number) => void;
  onResize: (id: string, box: Bounds) => void;
  onMove: (id: string, pos: Pos) => void;
  onLayout: (layout: ReadonlyMap<string, Bounds>) => void;
  onCenter: (position: Pos) => void;
  onSelect: (id: string | null, additive?: boolean) => void;
  onSelectMany: (ids: readonly string[]) => void;
  onEdit: (id: string | null) => void;
  onText: (id: string, text: string) => void;
  onControls: (controls: BoardControls) => void;
  onOpen: (id: string) => void;
  onOpenDoc: (id: string) => void;
  onStop: (id: string) => void;
}) {
  const viewRef = useRef<HTMLDivElement>(null);
  const [cam, setCam] = useState<Camera>({ x: 0, y: 0, z: 1 });
  const camRef = useRef(cam); camRef.current = cam;
  const [viewW, setViewW] = useState(1100);
  const [draftStroke, setDraftStroke] = useState<Stroke | null>(null);
  const [draftObject, setDraftObject] = useState<BoardObject | null>(null);
  const [erasePreview, setErasePreview] = useState<readonly Stroke[] | null>(null);
  const [dragPreview, setDragPreview] = useState<{ ids: readonly string[]; dx: number; dy: number } | null>(null);
  const [resizePreview, setResizePreview] = useState<{ id: string } & Bounds | null>(null);
  const [cardPreview, setCardPreview] = useState<{ id: string; x: number; y: number } | null>(null);
  const [marquee, setMarquee] = useState<{ start: Pos; end: Pos } | null>(null);
  const [guides, setGuides] = useState<readonly Guide[]>([]);
  const [panning, setPanning] = useState(false);
  const [spacePan, setSpacePan] = useState(false);
  type Gesture = ({ kind: 'pan'; start: Pos; camera: Camera; changed: boolean }
    | { kind: 'marquee'; start: Pos; end: Pos; changed: boolean }
    | { kind: 'card'; id: string; start: Pos; from: Bounds; to: Pos; changed: boolean }
    | { kind: 'element'; ids: readonly string[]; start: Pos; from: Bounds; dx: number; dy: number; changed: boolean }
    | { kind: 'resize'; id: string; handle: Handle; start: Pos; from: BoardObject; box: Bounds }
    | { kind: 'shape'; object: BoardObject; start: Pos; end: Pos }
    | { kind: 'draw'; stroke: Stroke }
    | { kind: 'erase'; strokes: readonly Stroke[]; changed: boolean }) & { pointer: number };
  const gesture = useRef<Gesture | null>(null);

  useLayoutEffect(() => {
    const el = viewRef.current; if (!el) return;
    const update = () => setViewW(el.clientWidth); update();
    const observer = new ResizeObserver(update); observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && gesture.current) {
        gesture.current = null;
        setDraftStroke(null); setDraftObject(null); setDragPreview(null); setResizePreview(null); setCardPreview(null); setErasePreview(null); setMarquee(null); setGuides([]); setPanning(false);
        event.preventDefault();
        return;
      }
      if (event.code !== 'Space' || (event.target instanceof Element && event.target.closest('input, textarea, select, button, [contenteditable="true"], [role="dialog"], .cv-focus'))) return;
      event.preventDefault(); setSpacePan(true);
    };
    const up = (event: KeyboardEvent) => { if (event.code === 'Space') setSpacePan(false); };
    const blur = () => setSpacePan(false);
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, []);

  const contentW = Math.max(420, Math.min(viewW - 96, 4 * (420 + GAP) - GAP));
  const pinnedW = pinned ? pinned.width + GAP : 0;
  const placed = useMemo(() => layout(items, documents, contentW, moved, pinnedW), [items, documents, contentW, moved, pinnedW]);
  useEffect(() => onLayout(placed), [placed, onLayout]);
  const originX = Math.max(48, (viewW - contentW) / 2), originY = 72;
  const toBoard = (clientX: number, clientY: number): Pos => {
    const rect = viewRef.current!.getBoundingClientRect(), c = camRef.current;
    return { x: (clientX - rect.left - c.x - originX) / c.z, y: (clientY - rect.top - c.y - originY) / c.z };
  };
  useEffect(() => { const el = viewRef.current; if (!el) return; onCenter({ x: (el.clientWidth / 2 - cam.x - originX) / cam.z - 160, y: (Math.max(100, el.clientHeight - 160) / 2 - cam.y - originY) / cam.z - 80 }); }, [cam, viewW, originX, onCenter]);
  const snapValue = (value: number) => snap ? Math.round(value / 20) * 20 : value;
  const snapped = (point: Pos) => ({ x: snapValue(point.x), y: snapValue(point.y) });
  const zoomAt = (factor: number, px: number, py: number) => setCam(c => {
    const z = Math.min(3, Math.max(0.2, c.z * factor)), k = z / c.z;
    return { z, x: px - originX - (px - originX - c.x) * k, y: py - originY - (py - originY - c.y) * k };
  });
  useEffect(() => {
    const el = viewRef.current; if (!el) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) { const rect = el.getBoundingClientRect(); zoomAt(Math.exp(-event.deltaY * 0.0022), event.clientX - rect.left, event.clientY - rect.top); }
      else setCam(c => ({ ...c, x: c.x - event.deltaX, y: c.y - event.deltaY }));
    };
    el.addEventListener('wheel', wheel, { passive: false }); return () => el.removeEventListener('wheel', wheel);
  }, [originX]);

  const byIdAll = useMemo(() => new Map<string, Stroke | BoardObject>([...strokes, ...objects].map(item => [item.id, item])), [strokes, objects]);
  const snapTargets = (moving: ReadonlySet<string>): Bounds[] => [
    ...layers.flatMap(id => { const item = byIdAll.get(id); return item && !moving.has(id) ? [elementBounds(item)] : []; }),
    ...[...placed.entries()].flatMap(([id, box]) => moving.has(id) ? [] : [box]),
  ];
  const eraseAt = (point: Pos, current: readonly Stroke[]) => current.filter(stroke => stroke.locked || !strokeNear(stroke, point, 14 / camRef.current.z));
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (gesture.current || (event.button !== 0 && event.button !== 1)) return;
    const target = event.target as Element;
    if (target.closest('button, .cv-zoom, .cv-inline-edit, .cv-pinned')) return;
    if (editing) onEdit(null);
    const screen = { x: event.clientX, y: event.clientY }, point = toBoard(event.clientX, event.clientY), pointer = event.pointerId;
    event.preventDefault();
    if (event.button === 1 || tool === 'pan' || spacePan) {
      gesture.current = { kind: 'pan', start: screen, camera: camRef.current, changed: false, pointer };
    } else if (tool === 'pen' || tool === 'marker') {
      const stroke: Stroke = { id: newId(), tool, points: [point.x, point.y], color: style.color, width: tool === 'marker' ? Math.max(12, style.width * 4) : style.width };
      gesture.current = { kind: 'draw', stroke, pointer }; setDraftStroke(stroke);
    } else if (tool === 'eraser') {
      const remaining = eraseAt(point, strokes);
      gesture.current = { kind: 'erase', strokes: remaining, changed: remaining.length !== strokes.length, pointer }; setErasePreview(remaining);
    } else if (['rectangle', 'ellipse', 'diamond', 'triangle', 'line', 'arrow', 'text', 'note'].includes(tool)) {
      const start = snapped(point), object = objectFromDrag(tool as ObjectKind, start, start, style);
      if (tool === 'text' || tool === 'note') { onObject(object); return; }
      gesture.current = { kind: 'shape', object, start, end: start, pointer }; setDraftObject(object);
    } else {
      const handleEl = target.closest('[data-resize-object]'), resizeId = handleEl?.getAttribute('data-resize-object');
      const id = target.closest('[data-canvas-object]')?.getAttribute('data-canvas-object') ?? target.closest('[data-canvas-stroke]')?.getAttribute('data-canvas-stroke');
      if (resizeId) {
        const object = objects.find(o => o.id === resizeId); if (!object || object.locked) return;
        gesture.current = { kind: 'resize', id: resizeId, handle: (handleEl?.getAttribute('data-handle') as Handle | null) ?? 'se', start: point, from: object, box: object, pointer };
      } else if (id) {
        const additive = event.shiftKey;
        onSelect(id, additive);
        const object = objects.find(o => o.id === id), stroke = strokes.find(s => s.id === id);
        const box = object ?? (stroke ? strokeBounds(stroke) : null);
        if (!box || object?.locked || stroke?.locked || additive) return;
        const ids = selection.includes(id) ? selection : [id];
        const group = ids.length > 1 ? selectionBounds({ version: 1, strokes, objects, layers, moved, adjustments }, ids) ?? box : box;
        gesture.current = { kind: 'element', ids, start: point, from: group, dx: 0, dy: 0, changed: false, pointer };
      } else {
        const cardId = target.closest('[data-artifact]')?.getAttribute('data-artifact'), box = cardId ? placed.get(cardId) : null;
        if (cardId && box) { onSelect(cardId); gesture.current = { kind: 'card', id: cardId, start: point, from: box, to: box, changed: false, pointer }; }
        else gesture.current = { kind: 'marquee', start: point, end: point, changed: false, pointer };
      }
    }
    capture(event.currentTarget, pointer);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const g = gesture.current; if (!g || g.pointer !== event.pointerId) return;
    const point = toBoard(event.clientX, event.clientY), threshold = 6 / camRef.current.z;
    if (g.kind === 'draw') {
      const points = g.stroke.points, length = points.length;
      if (Math.hypot(points[length - 2]! - point.x, points[length - 1]! - point.y) < 1.5 / camRef.current.z) return;
      g.stroke = { ...g.stroke, points: [...points, point.x, point.y] }; setDraftStroke(g.stroke);
    } else if (g.kind === 'shape') {
      g.end = snapped(event.shiftKey ? constrainDrag(g.object.kind, g.start, point) : point); setDraftObject(objectFromDrag(g.object.kind, g.start, g.end, style, g.object.id));
    } else if (g.kind === 'erase') {
      const remaining = eraseAt(point, g.strokes); g.changed ||= remaining.length !== g.strokes.length; g.strokes = remaining; setErasePreview(remaining);
    } else if (g.kind === 'resize') {
      let box = resizeFrom(g.from, g.handle, point.x - g.start.x, point.y - g.start.y, event.shiftKey);
      if (snap) box = { x: snapValue(box.x), y: snapValue(box.y), w: Math.max(8, snapValue(box.w)), h: Math.max(8, snapValue(box.h)) };
      if (!event.altKey) {
        const fit = smartSnap(box, snapTargets(new Set([g.id])), threshold);
        const movesX = g.handle.includes('e') || g.handle.includes('w'), movesY = g.handle.includes('n') || g.handle.includes('s');
        if (movesX && fit.dx) box = g.handle.includes('w') ? { ...box, x: box.x + fit.dx, w: Math.max(8, box.w - fit.dx) } : { ...box, w: Math.max(8, box.w + fit.dx) };
        if (movesY && fit.dy) box = g.handle.includes('n') ? { ...box, y: box.y + fit.dy, h: Math.max(8, box.h - fit.dy) } : { ...box, h: Math.max(8, box.h + fit.dy) };
        setGuides(fit.guides.filter(guide => (guide.axis === 'x' && movesX) || (guide.axis === 'y' && movesY)));
      } else setGuides([]);
      g.box = box; setResizePreview({ id: g.id, ...box });
    } else if (g.kind === 'pan') {
      const dx = event.clientX - g.start.x, dy = event.clientY - g.start.y;
      if (Math.abs(dx) + Math.abs(dy) > 4) g.changed = true;
      if (g.changed) { setPanning(true); setCam({ ...g.camera, x: g.camera.x + dx, y: g.camera.y + dy }); }
    } else if (g.kind === 'marquee') {
      g.end = point;
      if (Math.hypot(point.x - g.start.x, point.y - g.start.y) > threshold) g.changed = true;
      if (g.changed) setMarquee({ start: g.start, end: g.end });
    } else {
      const dx = point.x - g.start.x, dy = point.y - g.start.y;
      if (Math.abs(dx) + Math.abs(dy) > 4 / camRef.current.z) g.changed = true;
      if (!g.changed) return;
      let x = snapValue(g.from.x + dx), y = snapValue(g.from.y + dy);
      if (!event.altKey) {
        const moving = new Set(g.kind === 'card' ? [g.id] : g.ids);
        const fit = smartSnap({ ...g.from, x, y }, snapTargets(moving), threshold);
        x += fit.dx; y += fit.dy; setGuides(fit.guides);
      } else setGuides([]);
      if (g.kind === 'card') { g.to = { x, y }; setCardPreview({ id: g.id, x, y }); }
      else { g.dx = x - g.from.x; g.dy = y - g.from.y; setDragPreview({ ids: g.ids, dx: g.dx, dy: g.dy }); }
    }
  };
  const finish = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const g = gesture.current; if (!g || g.pointer !== event.pointerId) return;
    gesture.current = null;
    if (!cancelled) {
      if (g.kind === 'draw') onStrokes([...strokes, g.stroke]);
      else if (g.kind === 'shape') {
        const end = Math.hypot(g.end.x - g.start.x, g.end.y - g.start.y) < 4 ? { x: g.start.x + 180, y: g.start.y + (g.object.kind === 'arrow' || g.object.kind === 'line' ? 48 : 120) } : g.end;
        onObject(objectFromDrag(g.object.kind, g.start, end, style, g.object.id));
      } else if (g.kind === 'erase' && g.changed) onStrokes(g.strokes);
      else if (g.kind === 'resize') onResize(g.id, g.box);
      else if (g.kind === 'card' && g.changed) onMove(g.id, g.to);
      else if (g.kind === 'element' && g.changed) onDrawingMove(g.ids, g.dx, g.dy);
      else if (g.kind === 'pan' && !g.changed) onSelect(null);
      else if (g.kind === 'marquee') { if (g.changed) onSelectMany(marqueeHits({ version: 1, strokes, objects, layers, moved, adjustments }, g.start, g.end)); else onSelect(null); }
    }
    setDraftStroke(null); setDraftObject(null); setDragPreview(null); setResizePreview(null); setCardPreview(null); setErasePreview(null); setMarquee(null); setGuides([]); setPanning(false);
    try { event.currentTarget.releasePointerCapture(event.pointerId); } catch { /* pointer already released */ }
  };

  const displayStrokes = (erasePreview ?? strokes).map(stroke => dragPreview?.ids.includes(stroke.id) ? translateStroke(stroke, dragPreview.dx, dragPreview.dy) : stroke);
  const displayObjects = objects.map(object => ({ ...object, ...(dragPreview?.ids.includes(object.id) ? { x: object.x + dragPreview.dx, y: object.y + dragPreview.dy } : {}), ...(resizePreview?.id === object.id ? { x: resizePreview.x, y: resizePreview.y, w: resizePreview.w, h: resizePreview.h } : {}) }));
  const byId = new Map<string, Stroke | BoardObject>([...displayStrokes, ...displayObjects].map(item => [item.id, item]));
  const shown = selection.length ? selection : selected ? [selected] : [];
  const selectedEntries = shown.flatMap(id => { const item = byId.get(id); return item ? [item] : []; });
  const single = selectedEntries.length === 1 ? selectedEntries[0]! : null;
  const groupBox = selectedEntries.length > 1 ? selectionBounds({ version: 1, strokes: displayStrokes, objects: displayObjects, layers, moved, adjustments }, shown) : null;
  const editingObject = editing ? displayObjects.find(o => o.id === editing) ?? null : null;
  const zoomBy = (factor: number) => zoomAt(factor, (viewRef.current?.clientWidth ?? 0) / 2, (viewRef.current?.clientHeight ?? 0) / 2);
  const fit = () => {
    const boxes = [...placed.values(), ...objects, ...strokes.map(strokeBounds)];
    if (!boxes.length) { setCam({ x: 0, y: 0, z: 1 }); return; }
    const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y)), width = Math.max(...boxes.map(b => b.x + b.w)) - x, height = Math.max(...boxes.map(b => b.y + b.h)) - y;
    const availableHeight = Math.max(120, (viewRef.current?.clientHeight ?? 700) - 160);
    const z = Math.max(0.2, Math.min(1.5, (viewW - 96) / Math.max(1, width), availableHeight / Math.max(1, height)));
    setCam({ z, x: (viewW - width * z) / 2 - x * z - originX, y: 72 - y * z - originY });
  };
  useEffect(() => { onControls({ zoomBy, reset: () => setCam({ x: 0, y: 0, z: 1 }), fit }); });
  const hairline = 1 / cam.z, handleSize = 8 / cam.z;
  const handleAt = (box: Bounds, handle: Handle): Pos => ({
    x: handle.includes('w') ? box.x : handle.includes('e') ? box.x + box.w : box.x + box.w / 2,
    y: handle.includes('n') ? box.y : handle.includes('s') ? box.y + box.h : box.y + box.h / 2,
  });

  return <div ref={viewRef} className={`cv-board tool-${spacePan ? 'pan' : tool} ${panning ? 'is-panning' : ''}`} style={{ '--cv-grid-gap': `${20 * cam.z}px`, '--cv-grid-x': `${cam.x + originX - 1}px`, '--cv-grid-y': `${cam.y + originY - 1}px` } as CSSProperties} aria-label="Free canvas board" onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={event => finish(event)} onPointerCancel={event => finish(event, true)} onDoubleClick={event => {
    const id = (event.target as Element).closest('[data-canvas-object]')?.getAttribute('data-canvas-object');
    const object = id ? objects.find(o => o.id === id) : null;
    if (object && (object.kind === 'text' || object.kind === 'note') && !object.locked) { onSelect(object.id); onEdit(object.id); }
    else if (id) onSelect(id);
  }}>
    {kinetic ? <KineticGrid gap={20 * cam.z} x={cam.x + originX} y={cam.y + originY} quiet={tool !== 'select' && tool !== 'pan'} /> : null}
    <div className="cv-board__plane" style={{ transform: `translate3d(${cam.x + originX}px, ${cam.y + originY}px, 0) scale(${cam.z})` }}>
      {pinned ? <div className="cv-pinned" style={{ width: pinned.width }}>{pinned.node}</div> : null}
      {bridge ? items.map(artifact => {
        const box = placed.get(artifact.id); if (!box) return null;
        return <Card key={artifact.id} artifact={artifact} adjustments={adjustments[artifact.id]} bridge={bridge} rect={cardPreview?.id === artifact.id ? { ...box, x: cardPreview.x, y: cardPreview.y } : box} lifted={cardPreview?.id === artifact.id} version={versions[artifact.id] ?? 0} progress={progress[artifact.id] ?? null} selected={selected === artifact.id} onSelect={() => onSelect(artifact.id)} onOpen={() => onOpen(artifact.id)} onStop={() => onStop(artifact.id)} />;
      }) : null}
      {documents.map(doc => {
        const box = placed.get(doc.id); if (!box) return null;
        const lifted = cardPreview?.id === doc.id;
        const rect = lifted ? { ...box, x: cardPreview.x, y: cardPreview.y } : box;
        return <DocumentCard key={doc.id} doc={doc} rect={rect} lifted={lifted} selected={selected === doc.id} onSelect={() => onSelect(doc.id)} onOpen={() => onOpenDoc(doc.id)} />;
      })}
      <svg className="cv-ink" width="1" height="1" aria-label="Canvas drawing">
        {layers.map(id => { const item = byId.get(id); return !item ? null : 'points' in item ? <DrawingStroke key={id} stroke={item} /> : <DrawingObject key={id} object={editing === id ? { ...item, text: '' } : item} />; })}
        {draftStroke ? <DrawingStroke stroke={draftStroke} /> : null}
        {draftObject ? <DrawingObject object={draftObject} /> : null}
        {tool === 'select' && selectedEntries.length ? <g className="cv-selection">
          {selectedEntries.map(entry => { const box = elementBounds(entry); return <rect key={entry.id} x={box.x - 4 * hairline} y={box.y - 4 * hairline} width={box.w + 8 * hairline} height={box.h + 8 * hairline} fill="none" stroke="var(--accent, var(--fg))" strokeWidth={hairline} strokeDasharray={entry.locked ? `${4 * hairline} ${3 * hairline}` : groupBox ? `${2 * hairline} ${2 * hairline}` : undefined} opacity={groupBox ? .55 : 1} />; })}
          {groupBox ? <rect x={groupBox.x - 8 * hairline} y={groupBox.y - 8 * hairline} width={groupBox.w + 16 * hairline} height={groupBox.h + 16 * hairline} fill="none" stroke="var(--accent, var(--fg))" strokeWidth={hairline} /> : null}
          {single && 'kind' in single && !single.locked && !editing ? HANDLES.map(handle => { const at = handleAt(single, handle); return <rect key={handle} data-resize-object={single.id} data-handle={handle} className={`cv-selection__resize cv-selection__resize--${handle}`} x={at.x - handleSize / 2} y={at.y - handleSize / 2} width={handleSize} height={handleSize} fill="var(--plate-solid)" stroke="var(--accent, var(--fg))" strokeWidth={hairline} />; }) : null}
        </g> : null}
        {guides.map((guide, index) => guide.axis === 'x'
          ? <line key={index} className="cv-guide" x1={guide.at} x2={guide.at} y1={guide.from - 24 * hairline} y2={guide.to + 24 * hairline} strokeWidth={hairline} />
          : <line key={index} className="cv-guide" y1={guide.at} y2={guide.at} x1={guide.from - 24 * hairline} x2={guide.to + 24 * hairline} strokeWidth={hairline} />)}
        {marquee ? <rect className="cv-marquee" x={Math.min(marquee.start.x, marquee.end.x)} y={Math.min(marquee.start.y, marquee.end.y)} width={Math.abs(marquee.end.x - marquee.start.x)} height={Math.abs(marquee.end.y - marquee.start.y)} strokeWidth={hairline} /> : null}
      </svg>
      {editingObject ? <InlineText key={editingObject.id} object={editingObject} onText={text => onText(editingObject.id, text)} onDone={() => onEdit(null)} /> : null}
    </div>
    <div className="cv-zoom" role="group" aria-label="Zoom">
      <button type="button" className="cv-zoom__btn" aria-label="Zoom out" onClick={() => zoomBy(1 / 1.2)}>−</button>
      <button type="button" className="cv-zoom__level mono" aria-label="Reset zoom and position" onClick={() => setCam({ x: 0, y: 0, z: 1 })}>{Math.round(cam.z * 100)}%</button>
      <button type="button" className="cv-zoom__btn" aria-label="Zoom in" onClick={() => zoomBy(1.2)}>+</button>
      <button type="button" className="cv-zoom__level" aria-label="Fit canvas" onClick={fit}>Fit</button>
    </div>
  </div>;
}

/** Typing straight on the board: the text sits where the object is, in its size, and lands in the document when done. */
function InlineText({ object, onText, onDone }: { object: BoardObject; onText: (text: string) => void; onDone: () => void }) {
  const [draft, setDraft] = useState(object.text === 'Your text' || object.text === 'Write a note…' ? '' : object.text);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { const el = area.current; if (el) { el.focus(); el.select(); } }, []);
  const commit = () => { const text = draft.trim() ? draft : object.kind === 'note' ? 'Write a note…' : 'Your text'; if (text !== object.text) onText(text); onDone(); };
  const inset = object.kind === 'note' ? 14 : 0;
  return <div className={`cv-inline-edit cv-inline-edit--${object.kind}`} style={{ left: object.x, top: object.y, width: object.w, height: object.h, padding: inset }} onPointerDown={event => event.stopPropagation()}>
    <textarea ref={area} aria-label="Edit text on the canvas" value={draft} style={{ fontSize: object.fontSize, color: object.color, lineHeight: 1.3 }} onChange={event => setDraft(event.target.value.slice(0, 10000))} onBlur={commit} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) { event.preventDefault(); commit(); } }} />
  </div>;
}

/** Jargonaut: persisted Living Canvas DocumentArtifact rendered as a spatial card on the Morf board. */
function DocumentCard({ doc, rect, lifted, selected, onSelect, onOpen }: {
  doc: DocumentArtifact;
  rect: Bounds;
  lifted: boolean;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const excerpt = doc.markdown.replace(/[#>*`]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 320);
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') { e.preventDefault(); onOpen(); }
    else if (e.key === ' ') { e.preventDefault(); onSelect(); }
  };
  return (
    <figure
      className={`cv-card cv-doc-card ${selected ? 'is-selected' : ''} ${lifted ? 'is-lifted' : ''}`}
      data-artifact={doc.id}
      style={{ transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`, width: rect.w }}
      tabIndex={0}
      aria-label={`Note: ${doc.title}`}
      aria-pressed={selected}
      onDoubleClick={onOpen}
      onKeyDown={onKey}
    >
      <div className="cv-card__frame cv-doc-card__frame" style={{ height: Math.max(150, rect.h - 48) }}>
        <div className="cv-doc-card__head">
          <FileText size={13} strokeWidth={1.7} aria-hidden="true" />
          <span className="truncate">{doc.source}</span>
          {doc.pinned ? <Pin size={12} strokeWidth={1.8} className="cv-doc-card__pin" aria-label="Pinned" /> : null}
        </div>
        <h3 className="cv-doc-card__title">{doc.title}</h3>
        <p className="cv-doc-card__body">{excerpt || 'Empty note'}</p>
      </div>
      <figcaption className="cv-card__caption">
        <span className="cv-card__title truncate" title={doc.title}>{doc.title}</span>
        <span className="cv-card__meta">
          <span>{doc.source}</span>
          <span aria-hidden="true">·</span>
          <span>{formatRelative(doc.updatedAt, Date.now())}</span>
        </span>
      </figcaption>
      <button
        type="button"
        className="cv-card__open"
        aria-label={`Open ${doc.title}`}
        onClick={(e) => { e.stopPropagation(); onOpen(); }}
      >
        <ExpandGlyph />
      </button>
    </figure>
  );
}

/** Jargonaut: full-size Markdown focus modal for a persisted DocumentArtifact card. */
function DocumentFocus({ doc, onClose, onPin, onDelete, onCopied }: {
  doc: DocumentArtifact;
  onClose: () => void;
  onPin?: () => void;
  onDelete?: () => void;
  onCopied: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); onClose(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="cv-focus" role="dialog" aria-modal="true" aria-label={doc.title}>
      <header className="cv-focus__bar">
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>← Canvas</button>
        <div className="cv-focus__title">
          <span className="truncate">{doc.title}</span>
          <span className="cv-focus__kind"><FileText size={12} aria-hidden="true" /> {doc.source}</span>
        </div>
        <div className="cv-focus__actions">
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void navigator.clipboard?.writeText(doc.markdown).then(onCopied, () => undefined)}
          >
            <ClipboardCopy size={13} aria-hidden="true" /> Copy markdown
          </button>
          {onPin ? (
            <button type="button" className="btn btn--sm" aria-pressed={doc.pinned} onClick={onPin}>
              <Pin size={13} aria-hidden="true" /> {doc.pinned ? 'Pinned' : 'Pin'}
            </button>
          ) : null}
          {onDelete ? (
            confirmDelete ? (
              <span className="cv-focus__confirm">
                Remove note?
                <button type="button" className="btn btn--sm btn--danger" onClick={onDelete}>Remove</button>
                <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDelete(false)}>Keep</button>
              </span>
            ) : (
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDelete(true)}>
                <Trash2 size={13} aria-hidden="true" /> Remove
              </button>
            )
          ) : null}
        </div>
      </header>
      <div className="cv-focus__stage">
        <div className="cv-focus__sheet cv-focus__doc is-tall">
          <DocumentView item={doc} />
        </div>
      </div>
    </div>
  );
}

function Card({ artifact: a, bridge, rect, lifted, version, progress, selected, onSelect, onOpen, onStop, adjustments }: {
  artifact: CanvasArtifact;
  bridge: Bridge;
  rect: { x: number; y: number; w: number; h: number };
  lifted: boolean;
  version: number;
  progress: Progress | null;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onStop: () => void;
  adjustments?: CanvasImageAdjustments;
}) {
  const writing = a.status === 'writing';
  const scale = rect.w / a.width;
  const frameH = Math.round(rect.w * (a.height / a.width));
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') onOpen();
    else if (e.key === ' ') { e.preventDefault(); onSelect(); }
  };
  return (
    <figure
      className={`cv-card ${selected ? 'is-selected' : ''} ${writing ? 'is-writing' : ''} ${a.status === 'error' ? 'is-error' : ''} ${lifted ? 'is-lifted' : ''}`}
      data-artifact={a.id}
      style={{ transform: `translate3d(${rect.x}px, ${rect.y}px, 0)`, width: rect.w }}
      tabIndex={0}
      aria-label={`${KIND_LABEL[a.kind]}: ${a.title}`}
      aria-pressed={selected}
      onDoubleClick={onOpen}
      onKeyDown={onKey}
    >
      <div className="cv-card__frame" style={{ height: frameH }}>
        {a.status === 'error' ? (
          <div className="cv-card__failed">
            <span>Could not make this artifact.</span>
            <span className="cv-card__failed-why">{a.error}</span>
          </div>
        ) : (
          <ArtifactFrame bridge={bridge} artifact={a} version={version} scale={scale} interactive={false} adjustments={adjustments} />
        )}
        {writing ? <span className="cv-card__sweep" aria-hidden="true" /> : null}
      </div>
      <figcaption className="cv-card__caption">
        <span className="cv-card__title truncate" title={a.title}>{a.title}</span>
        <span className="cv-card__meta">
          <KindGlyph kind={a.kind} />
          {KIND_LABEL[a.kind]}
          {writing ? (
            <><span aria-hidden="true">·</span><span className="cv-card__live">Writing{progress ? ` · ${(progress.chars / 1000).toFixed(1)}k` : '…'}</span></>
          ) : (
            <><span aria-hidden="true">·</span><span>{formatRelative(a.updatedAt, Date.now())}</span>{a.revisions > 0 ? <><span aria-hidden="true">·</span><span>{a.revisions === 1 ? '1 revision' : `${a.revisions} revisions`}</span></> : null}</>
          )}
        </span>
        {writing ? (
          <span className="cv-card__writing">
            <span className="cv-card__tail mono truncate">{progress?.tail || 'Reading the request…'}</span>
            <button type="button" className="cv-card__stop" onClick={(e) => { e.stopPropagation(); onStop(); }}>Stop</button>
          </span>
        ) : null}
      </figcaption>
      {!writing && a.status !== 'error' ? (
        <button type="button" className="cv-card__open" aria-label={`Open ${a.title}`} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
          <ExpandGlyph />
        </button>
      ) : null}
    </figure>
  );
}

function ArtifactFrame({ bridge, artifact, version, scale, interactive, height, frameRef, adjustments }: {
  bridge: Bridge;
  artifact: CanvasArtifact;
  version: number;
  scale: number;
  interactive: boolean;
  height?: number;
  frameRef?: (el: HTMLIFrameElement | null) => void;
  adjustments?: CanvasImageAdjustments;
}) {
  const url = bridge.canvasArtifactUrl(artifact.id, version);
  const [shown, setShown] = useState<{ a: string | null; b: string | null; front: 'a' | 'b' }>({ a: url, b: null, front: 'a' });
  useEffect(() => {
    setShown((s) => {
      const current = s.front === 'a' ? s.a : s.b;
      if (url === current) return s;
      return s.front === 'a' ? { ...s, b: url } : { ...s, a: url };
    });
  }, [url]);
  const loaded = (slot: 'a' | 'b') => setShown((s) => (s.front === slot ? s : { ...s, front: slot }));
  const h = height ?? artifact.height;
  const style: CSSProperties = { width: artifact.width, height: h, transform: `scale(${scale})` };
  return (
    <div className="cv-frame" style={{ width: artifact.width * scale, height: h * scale, filter: adjustments ? imageFilter(adjustments) : undefined }}>
      {(['a', 'b'] as const).map((slot) =>
        shown[slot] ? (
          <iframe
            key={`${slot}:${shown[slot]}`}
            ref={slot === shown.front ? frameRef : undefined}
            className={`cv-frame__doc ${shown.front === slot ? 'is-front' : ''}`}
            src={shown[slot]!}
            title={artifact.title}
            sandbox="allow-scripts"
            tabIndex={interactive ? 0 : -1}
            style={{ ...style, pointerEvents: interactive ? 'auto' : 'none' }}
            onLoad={() => loaded(slot)}
          />
        ) : null,
      )}
      {!shown.a && !shown.b ? <div className="cv-frame__blank" style={style} /> : null}
    </div>
  );
}

function Focus({ artifact: a, bridge, version, writing, onClose, onRevise, onExport, onDelete, onNotice, adjustments }: {
  artifact: CanvasArtifact;
  bridge: Bridge;
  version: number;
  writing: boolean;
  onClose: () => void;
  onRevise: () => void;
  onExport: (format: CanvasExportFormat) => void;
  onDelete: () => void;
  onNotice: (n: { tone: 'error' | 'info'; text: string }) => void;
  adjustments?: CanvasImageAdjustments;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const [box, setBox] = useState({ w: 1000, h: 700 });
  const [video, setVideo] = useState<{ t: number; duration: number; playing: boolean; recording: boolean }>({ t: 0, duration: 0, playing: true, recording: false });
  const [exportOpen, setExportOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const update = () => setBox({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (exportOpen) setExportOpen(false);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, exportOpen]);

  useEffect(() => {
    if (a.kind !== 'video') return undefined;
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const d = (e.data ?? {}) as { zeta?: string; t?: number; duration?: number; data?: ArrayBuffer; error?: string; message?: string };
      if (d.zeta === 'video-time') setVideo((v) => ({ ...v, t: d.t ?? 0, duration: d.duration ?? v.duration }));
      else if (d.zeta === 'video-error') onNotice({ tone: 'error', text: `The video stopped: ${d.message ?? 'a drawing error'}` });
      else if (d.zeta === 'video-recorded') {
        setVideo((v) => ({ ...v, recording: false }));
        if (d.error || !d.data) onNotice({ tone: 'error', text: d.error ?? 'The recording came back empty.' });
        else if (typeof bridge.canvasSaveRecording === 'function')
          void bridge.canvasSaveRecording(a.id, new Uint8Array(d.data)).then((r) => {
            if (r.ok && r.path) onNotice({ tone: 'info', text: `Saved to ${r.path}` });
            else if (r.error) onNotice({ tone: 'error', text: r.error });
          }, () => onNotice({ tone: 'error', text: 'The recording could not be saved.' }));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [a.kind, a.id, bridge, onNotice]);

  const post = (msg: Record<string, unknown>) => frame.current?.contentWindow?.postMessage(msg, '*');
  const tall = a.kind === 'document' || a.kind === 'slides' || a.kind === 'page';
  const scale = tall ? Math.min(box.w / a.width, 1.25) : Math.min(box.w / a.width, box.h / a.height, 1.5);
  const nativeH = tall ? Math.max(a.height, box.h / scale) : a.height;

  return (
    <div className="cv-focus" role="dialog" aria-modal="true" aria-label={a.title}>
      <header className="cv-focus__bar">
        <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>← Canvas</button>
        <div className="cv-focus__title">
          <span className="truncate">{a.title}</span>
          <span className="cv-focus__kind"><KindGlyph kind={a.kind} /> {KIND_LABEL[a.kind]}</span>
        </div>
        <div className="cv-focus__actions">
          {a.kind === 'video' && !writing ? (
            <>
              <button type="button" className="btn btn--sm" onClick={() => { post({ zeta: video.playing ? 'pause' : 'play' }); setVideo((v) => ({ ...v, playing: !v.playing })); }}>
                {video.playing ? 'Pause' : 'Play'}
              </button>
              <span className="cv-focus__time mono" aria-live="off">{fmtTime(video.t)} / {fmtTime(video.duration)}</span>
              <button type="button" className="btn btn--sm" disabled={video.recording} onClick={() => { setVideo((v) => ({ ...v, recording: true, playing: true })); post({ zeta: 'record' }); }}>
                {video.recording ? 'Recording…' : 'Save as video'}
              </button>
            </>
          ) : null}
          <div className="cv-menu-anchor">
            <button type="button" className="btn btn--sm" aria-haspopup="menu" aria-expanded={exportOpen} disabled={writing} onClick={() => setExportOpen((o) => !o)}>Export</button>
            {exportOpen ? (
              <div className="cv-menu" role="menu">
                {EXPORTS[a.kind].map((x) => (
                  <button key={x.format} type="button" role="menuitem" className="cv-menu__item" onClick={() => { setExportOpen(false); onExport(x.format); }}>{x.label}</button>
                ))}
              </div>
            ) : null}
          </div>
          {confirmDelete ? (
            <span className="cv-focus__confirm">
              Delete it?
              <button type="button" className="btn btn--sm btn--danger" onClick={onDelete}>Delete</button>
              <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDelete(false)}>Keep</button>
            </span>
          ) : (
            <button type="button" className="btn btn--sm btn--ghost" onClick={() => setConfirmDelete(true)}>Delete</button>
          )}
          <button type="button" className="btn btn--sm btn--primary" disabled={writing} onClick={onRevise}>Change it</button>
        </div>
      </header>
      <div className="cv-focus__stage" ref={stageRef}>
        <div className={`cv-focus__sheet ${tall ? 'is-tall' : ''}`}>
          <ArtifactFrame bridge={bridge} artifact={a} version={version} adjustments={adjustments} scale={scale} height={nativeH} interactive frameRef={(el) => { frame.current = el; }} />
        </div>
      </div>
      <p className="cv-focus__foot">Asked: <span className="cv-focus__ask">{a.lastRequest}</span></p>
    </div>
  );
}

// ── Glyphs ──────────────────────────────────────────────────────────────

function KindGlyph({ kind }: { kind: CanvasKind }) {
  const common = { width: 12, height: 12, viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, 'aria-hidden': true } as const;
  switch (kind) {
    case 'document':
      return <svg {...common}><path d="M3 1.5h4l2 2v7H3z" /><path d="M4.5 6h3M4.5 8h3" /></svg>;
    case 'logo':
      return <svg {...common}><circle cx="6" cy="6" r="4.2" /><path d="M4 7.6 6 4l2 3.6" /></svg>;
    case 'slides':
      return <svg {...common}><rect x="1.5" y="2.5" width="9" height="6" rx="1" /><path d="M6 8.5v2M4.5 10.5h3" /></svg>;
    case 'video':
      return <svg {...common}><rect x="1.5" y="2.5" width="9" height="7" rx="1.5" /><path d="m5 4.6 2.6 1.4L5 7.4z" fill="currentColor" stroke="none" /></svg>;
    default:
      return <svg {...common}><rect x="1.5" y="1.5" width="9" height="9" rx="1.5" /><path d="M1.5 4h9" /></svg>;
  }
}

function ExpandGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M7 1.5h3.5V5M5 10.5H1.5V7M10.5 1.5 7 5M1.5 10.5 5 7" />
    </svg>
  );
}

function CloseGlyph() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="m2 2 6 6M8 2 2 8" />
    </svg>
  );
}

function fmtTime(s: number): string {
  const v = Math.max(0, Math.round(s * 10) / 10);
  const m = Math.floor(v / 60);
  return `${m}:${(v % 60).toFixed(1).padStart(4, '0')}`;
}

// ── Tools & storage ─────────────────────────────────────────────────────

function readStore<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeStore(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked */
  }
}

const TOOLS = [
  { id: 'select', label: 'Select and move', key: 'V', icon: MousePointer2 },
  { id: 'pan', label: 'Pan', key: 'H', icon: Hand },
  { id: 'pen', label: 'Pen', key: 'P', icon: Pencil },
  { id: 'marker', label: 'Highlighter', key: 'M', icon: Highlighter },
  { id: 'eraser', label: 'Eraser (ink)', key: 'E', icon: Eraser },
  { id: 'rectangle', label: 'Rectangle', key: 'R', icon: Square },
  { id: 'ellipse', label: 'Ellipse', key: 'O', icon: Circle },
  { id: 'diamond', label: 'Diamond', key: 'D', icon: Diamond },
  { id: 'triangle', label: 'Triangle', key: 'Y', icon: Triangle },
  { id: 'line', label: 'Line', key: 'L', icon: Slash },
  { id: 'arrow', label: 'Arrow', key: 'A', icon: ArrowUpRight },
  { id: 'text', label: 'Text', key: 'T', icon: Type },
  { id: 'note', label: 'Sticky note', key: 'N', icon: StickyNote },
] as const;

function Tools({ tool, onTool, collapsed, onCollapse, rail = false, canUndo, canRedo, onUndo, onRedo, grid, onGrid, snap, onSnap, sidebar, onSidebar, onImport, importing }: {
  tool: CanvasTool;
  rail?: boolean;
  onTool: (tool: CanvasTool) => void;
  collapsed: boolean;
  onCollapse: () => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  grid: boolean;
  onGrid: () => void;
  snap: boolean;
  onSnap: () => void;
  sidebar: boolean;
  onSidebar: () => void;
  onImport: () => void;
  importing: boolean;
}) {
  return <div className={`cv-tool-shelf ${rail ? 'cv-tool-shelf--rail' : ''}`}>
    {rail ? null : <div className="cv-tool-shelf__head">
      <button type="button" className="cv-tool-shelf__toggle" aria-label={collapsed ? 'Expand canvas toolbar' : 'Collapse canvas toolbar'} aria-expanded={!collapsed} aria-controls="cv-canvas-tools" onClick={onCollapse}>
        <span>{collapsed ? TOOLS.find(entry => entry.id === tool)?.label ?? 'Tools' : 'Canvas tools'}</span><ChevronDown size={14} />
      </button>
      {collapsed ? <button type="button" className="cv-tool-shelf__edit" aria-label="Toggle editing sidebar" aria-pressed={sidebar} onClick={onSidebar}><PanelRight size={14} />Edit</button> : null}
    </div>}
    <div id="cv-canvas-tools" className="cv-tools" role="toolbar" aria-label="Canvas tools" aria-orientation={rail ? 'vertical' : 'horizontal'} hidden={collapsed}>
      <div className="cv-tools__group">{TOOLS.map(entry => <button key={entry.id} type="button" className={`cv-tools__btn ${tool === entry.id ? 'is-active' : ''}`} aria-pressed={tool === entry.id} aria-label={`${entry.label} (${entry.key})`} title={`${entry.label} · ${entry.key}`} onClick={() => onTool(entry.id)}><entry.icon size={17} strokeWidth={1.6} aria-hidden="true" /></button>)}</div>
      <button type="button" className="cv-tools__btn" aria-label="Import photo" title={importing ? 'Importing photo…' : 'Import photo'} disabled={importing} onClick={onImport}><ImagePlus size={16} aria-hidden="true" /></button>
      <span className="cv-tools__sep" aria-hidden="true" />
      <div className="cv-tools__group"><button type="button" className="cv-tools__btn" aria-label="Undo canvas edit" title="Undo · ⌘/Ctrl Z" disabled={!canUndo} onClick={onUndo}><Undo2 size={16} aria-hidden="true" /></button><button type="button" className="cv-tools__btn" aria-label="Redo canvas edit" title="Redo · ⌘/Ctrl Shift Z" disabled={!canRedo} onClick={onRedo}><Redo2 size={16} aria-hidden="true" /></button></div>
      <span className="cv-tools__sep" aria-hidden="true" />
      <div className="cv-tools__group">
        <button type="button" className={`cv-tools__btn ${grid ? 'is-active' : ''}`} aria-label="Show canvas grid" title="Canvas grid" aria-pressed={grid} onClick={onGrid}><Grid2X2 size={16} aria-hidden="true" /></button>
        <button type="button" className={`cv-tools__btn ${snap ? 'is-active' : ''}`} aria-label="Snap to grid" title="Snap to grid" aria-pressed={snap} onClick={onSnap}><Magnet size={16} aria-hidden="true" /></button>
        <button type="button" className={`cv-tools__btn ${sidebar ? 'is-active' : ''}`} aria-label="Toggle editing sidebar" title="Editing sidebar" aria-pressed={sidebar} onClick={onSidebar}><PanelRight size={16} aria-hidden="true" /></button>
      </div>
    </div>
  </div>;
}
