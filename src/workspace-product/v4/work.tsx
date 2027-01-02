import { Activity, Fragment, lazy, memo, Suspense, useCallback, useEffect, useId, useMemo, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type CSSProperties, type DragEvent as ReactDragEvent, type HTMLAttributes } from 'react';
import { expandSlashCommand } from './slash-expand';
import { XrayChip, XrayPanel } from './cost-xray';
import { focusComposer } from './focus-composer';
import { LockButton, LockPanel, ScopeGuardNotice, lockSummary } from './scope-lock';
import { InspectionAnswer } from './code-inspection';
import { ReviewButton, TurnReview } from './turn-review';
import { SavedReviewLink } from './saved-functions';
import { canTryAgain, failoverReason, retryLogins, retryOnProvider, retryProviders, tryAgain } from './limit-failover';
import { DeployOffer } from './deploy-offer';
import { PlanChangeLine, TakeoverNotice } from './plan-takeover';
import { MAX_PANES, PANE_DRAG_TYPE, PANE_MIN, addPane, closePane, dropOnPane, paneGrid, settlePanes } from './chat-panes';
import { Archive, ArchiveRestore, Brain, ChevronRight, GitBranch, GitPullRequest, Globe, LibraryBig, Loader2, PanelLeft, PanelLeftClose, PanelLeftOpen, Square, SquarePen, Terminal } from 'lucide-react';
import {
  ASSURANCE_CLASS_LABELS,
  capabilitySlashToken,
  isLocalFunctionPrompt,
  isPrivateFunctionDraft,
  WORKSPACE_MODEL_OPTIONS,
  type ConversationThread,
  type ConversationTurn,
  type ReasoningEffort,
} from '../workspaceClient';
import { markdownTable } from './chat-data';
import { ChatTable, ChatWidget, WIDGET_FENCES, offerChoices, splitFences } from './chat-widgets';
import { ChangedFiles } from './changed-files';
import { codeTokens } from './code-tokens';
import { SkimWork, TurnActivity, PlanChecklist, SkimmerPulseStrip, StepList, foldNarration, formatSubSecond, latestPlan, segmentTurn } from './turn-timeline';
import { ProofStrip } from './turn-proof';
import { ConcurrentEditsNotice, OfflineNotice } from './concurrent-edits';
import { PlanMeter, TurnBenefit, TurnUsage } from './usage-meter';
import { LightningBorder } from './lightning-border';
import { usePickerModels } from './use-picker-models';
import { pickerOptions } from '../../../shared/picker-models';
import { MicButton, OpenRouterModelPicker, PlanModeButton, UltraCodeButton } from './composer-tools';
import { TestAppButton } from './test-app';
import { CreativeSurface } from './creative';
import { useKept } from './modes/use-kept';
import { openDemoRecorder } from './demo/DemoRecorderDialog';
import { cloudAccount, islxDesktop, readPrefs, recheckSeat, runBridge, seatOf, useCloudAccount, usePrefs, type AgentAccount, type GitBranches, type RunState } from './desktop';
import { startUpgrade, UpgradeButton } from './upgrade';
import { BackgroundAgents, ChangesPane, ThreadTerminal } from './engineering';
import { MODES, errText, skippedText, type ModeId, type V4Ctx } from './model';
import { sameButWords, useLatest, useRecentFirst } from './stream-render';
import { DEFAULT_RAIL_FILTERS, conversationFiles, conversationMarkdown, conversationTranscript, filterThreads, groupThreads, knownProjects, projectOf, railFiltersActive, threadBusy, threadsInProject, type RailFilters } from './projects';
import type { HubBridge, WorktreeInfo } from '../../workspace/morf/apps/desktop/shared/hub-api';
import { PROVIDER_LOGOS } from './provider-logos';
import { Skimmer } from '../../../islx-commercial/ui/Skimmer';
import { localCheckId } from '../../../shared/local-workspace-checks';
import { nextSuggestion } from '../../../shared/next-suggestion';
import { EXO_SKILLS } from './skills';
import { ComposerSelect, CopyButton, Icon, Tag, ago, clock, downloadText, short, showComposerMenu, useDismiss, useListNav, type ComposerSelectOption } from './ui';
import { allowPrefixLabel, parseShellRisk } from './shell-risk';
import { memoryApi, memoryNote } from './memory-panel';
import { attachMentions, foldersOf, mentionOptions, wantsMention } from './mentions';
import { terminalSnapshot } from './terminal-registry';

type SemanticHit = { path: string; start: number; end: number; text: string };
/** Top chunks for @codebase; [] when there is no index or the bridge is missing. */
const codebaseHits = (prompt: string): Promise<SemanticHit[]> => {
  const sem = (window as unknown as { islx?: { semantic?: (op: 'search', q: string) => Promise<SemanticHit[] | null> } }).islx?.semantic;
  return sem ? sem('search', prompt.replace(/@codebase\b/g, '').trim()).then(h => (h ?? []).slice(0, 8), () => []) : Promise.resolve([]);
};
import { draftFrom, readDraft, readPromptHistory, rememberPrompt, saveDraft, smartPaste } from './composer-helpers';
import { agentPhase, stepLine } from './tool-activity';
import { MoreMenu, ToolDock, canPickElements, answeringAppUrl, isAppBuildOrRunPrompt, isAppWaiting, onBrowserTerminalToggle, requestAppPreview, requestAppStage, requestElementPick, useAgentBrowserReveal, useAppPreviewReveal, useAppStageReveal, usePickReveal, type ToolId } from './tools';

/* ---------------- Resizable layout ---------------- */

interface Layout {
  readonly rail: boolean;
  readonly railW: number;
  readonly convW: number;
}
/** Modes keeps pane sizes of its own, so trying it never moves Classic's. */
const inModes = (): boolean => readPrefs().layout === 'modes';
const layoutStore = (): string => (inModes() ? 'islx.v4.layout.modes' : 'islx.v4.layout');
const defaultLayout = (): Layout => ({ rail: true, railW: inModes() ? 300 : 232, convW: 430 });
const ARTIFACT_MIN = 380;
const PANES_FULL = `${MAX_PANES} conversations are open. Close one to open another.`;

function readLayout(): Layout {
  try {
    const { rail, railW, convW } = { ...defaultLayout(), ...JSON.parse(localStorage.getItem(layoutStore()) ?? '{}') };
    return { rail, railW, convW };
  } catch {
    return defaultLayout();
  }
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function readPanes(key: string): readonly string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function saveLayout(layout: Layout) {
  try {
    localStorage.setItem(layoutStore(), JSON.stringify(layout));
  } catch {
    // layout persistence is best effort
  }
}

function Splitter({
  label,
  value,
  onDrag,
  onReset,
  onEnd,
}: {
  readonly label: string;
  readonly value: number;
  readonly onDrag: (next: number) => void;
  readonly onReset: () => void;
  readonly onEnd?: () => void;
}) {
  // A drag can remove its own separator. Always release the resize cursor on unmount.
  const dragCleanup = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => dragCleanup.current?.(), []);
  const start = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const w0 = value;
    const move = (ev: PointerEvent) => onDrag(w0 + ev.clientX - x0);
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopPropagation();
      onDrag(w0);
      up();
    };
    const up = () => {
      window.removeEventListener('keydown', escape, true);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      el.removeEventListener('lostpointercapture', up);
      document.documentElement.classList.remove('v4-resizing');
      dragCleanup.current = null;
      onEnd?.();
    };
    dragCleanup.current = up;
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('lostpointercapture', up);
    window.addEventListener('keydown', escape, true);
    document.documentElement.classList.add('v4-resizing');
  };
  const key = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      onDrag(value + (e.key === 'ArrowLeft' ? -24 : 24));
      onEnd?.();
    }
  };
  return (
    <div
      className="v4-split"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onPointerDown={start}
      onDoubleClick={onReset}
      onKeyDown={key}
    />
  );
}

/* ---------------- Work page ---------------- */

interface ThreadPanel {
  readonly open: boolean;
  readonly full: boolean;
  /** Full-workspace App Stage: the running app fills the entire workspace with the prompt box docked at the bottom. */
  readonly appStage?: boolean;
  readonly stageUrl?: string | null;
  readonly mode: ModeId;
  readonly tool: ToolId | null;
  /** True once this thread's terminal has been opened, keeping its shell mounted while hidden. */
  readonly terminal: boolean;
  readonly change?: { nonce: number; id: string; file?: string };
  readonly ratio?: number;
}

const Library = lazy(() => import('./modes/Library').then((m) => ({ default: m.Library })));
const DeployPanel = lazy(() => import('./modes/Deploy').then((m) => ({ default: m.DeployPanel })));
const closedPanel: ThreadPanel = { open: false, full: false, mode: 'engineering', tool: 'terminal', terminal: false };
type UpdatePanel = (id: string, patch: Partial<ThreadPanel>) => void;

function toolPanel(tool: ToolId): Partial<ThreadPanel> {
  return tool === 'terminal'
    ? { open: true, mode: 'engineering', tool: 'terminal', terminal: true }
    : { open: true, mode: 'engineering', tool };
}

export function WorkPage({
  ctx,
  modeRequest,
  composerDraft,
  fileRequest,
  visible,
  railFooter,
}: {
  readonly ctx: V4Ctx;
  /** Modes: what sits under the conversation list (Theme and Settings, which Classic keeps in its sidebar). */
  readonly railFooter?: ReactNode;
  readonly modeRequest: { readonly mode: ModeId; readonly tool?: 'agents' } | null;
  readonly composerDraft: { readonly nonce: number; readonly text: string; readonly conversationId: string } | null;
  /** A file to show in the editor (relative to `root`), e.g. after "Open a file". */
  readonly fileRequest: { readonly nonce: number; readonly path: string; readonly root: string; readonly line?: number } | null;
  readonly visible: boolean;
}) {
  const { client, snap } = ctx;
  const [layout, setLayout] = useState<Layout>(readLayout);
  const layoutMode = usePrefs().layout;
  useLayoutEffect(() => setLayout(readLayout()), [layoutMode]);
  const [width, setWidth] = useState(1200);
  const activeId = snap.activeConversationId;
  const [panels, setPanels] = useState(() => new Map<string, ThreadPanel>());
  const panel = panels.get(activeId) ?? closedPanel;
  const updatePanel = useCallback<UpdatePanel>((id, patch) => {
    setPanels((prev) => new Map(prev).set(id, { ...(prev.get(id) ?? closedPanel), ...patch }));
  }, []);
  const dismissedStageUrls = useRef(new Map<string, string>());
  const enterAppStage = useCallback((id: string, url?: string | null, force = false) => {
    const cleanUrl = url?.trim() || null;
    if (!force && cleanUrl && dismissedStageUrls.current.get(id) === cleanUrl) return;
    if (force) dismissedStageUrls.current.delete(id);
    updatePanel(id, {
      open: true,
      full: true,
      appStage: true,
      mode: 'engineering',
      tool: 'browser',
      ...(cleanUrl ? { stageUrl: cleanUrl } : {}),
    });
  }, [updatePanel]);
  const exitAppStage = useCallback((id: string, currentUrl?: string | null, keepOpen = true) => {
    if (currentUrl) dismissedStageUrls.current.set(id, currentUrl);
    updatePanel(id, keepOpen ? { open: true, full: false, appStage: false } : { open: false, full: false, appStage: false });
  }, [updatePanel]);
  const revealBrowser = (id: string) => updatePanel(id, toolPanel('browser'));
  useAgentBrowserReveal(revealBrowser);
  usePickReveal(revealBrowser);
  useAppPreviewReveal(revealBrowser);
  useAppStageReveal((id, url) => enterAppStage(id, url));

  useEffect(() => {
    if (!panels.size) return;
    const live = new Set(snap.conversations.map((c) => c.conversationId));
    if ([...panels.keys()].some((id) => !live.has(id))) {
      setPanels((prev) => new Map([...prev].filter(([id]) => live.has(id))));
    }
  }, [snap.conversations, panels]);

  /** The Library covers the conversations; whatever brings one of them forward closes it. */
  const [library, setLibrary] = useState(false);
  useEffect(() => setLibrary(false), [activeId, composerDraft, fileRequest, modeRequest]);

  const workRef = useRef<HTMLDivElement>(null);
  const intendedThread = useRef<string | null>(null);
  const creatingThread = useRef(false);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const persistLayout = useCallback(() => saveLayout(layoutRef.current), []);

  useLayoutEffect(() => {
    const el = workRef.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth) setWidth(el.clientWidth); };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, [visible]);

  // Keep the active thread inside the open project: switching projects lands on that project's latest thread.
  const root = snap.project.repoPath;
  useEffect(() => {
    // Before the host's own state arrives, the project and its threads are placeholders: acting on them created
    // a stray "New thread" (several, as each one re-ran this) on every launch.
    if (!root || snap.streamEpoch === 'ep_local_init') return;
    const inProject = threadsInProject(snap, root);
    const wanted = intendedThread.current && inProject.find((c) => c.conversationId === intendedThread.current);
    if (wanted) {
      intendedThread.current = null;
      if (snap.activeConversationId !== wanted.conversationId) void client.switchConversation(wanted.conversationId);
      return;
    }
    const active = snap.conversations.find((c) => c.conversationId === snap.activeConversationId);
    if (active && projectOf(active, root) === root) return;
    const latest = inProject.find((thread) => !thread.archivedAt);
    if (latest) void client.switchConversation(latest.conversationId);
    else if (snap.conversations.length > 0 && !creatingThread.current) {
      creatingThread.current = true;
      void newThread(client).finally(() => {
        creatingThread.current = false;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [root, snap.conversations.length, snap.streamEpoch]);

  // Chat panes (up to six), remembered per project. The focused pane is the active conversation.
  const panesKey = `islx.v4.panes.${root}`;
  // Read synchronously (and again when the project changes) so the first render already has the saved layout.
  const [saved, setSaved] = useState(() => ({ key: panesKey, ids: readPanes(panesKey) }));
  const savedPanes = saved.key === panesKey ? saved.ids : readPanes(panesKey);
  const focusSlot = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [dropSlot, setDropSlot] = useState<number | 'add' | null>(null);
  const liveIds = useMemo(
    () => new Set(threadsInProject(snap, root).filter((c) => !c.archivedAt || c.conversationId === snap.activeConversationId).map((c) => c.conversationId)),
    [snap, root],
  );
  // A pane being closed stays active until the host has switched; without this it would take over its neighbour's slot.
  const closing = useRef<string | null>(null);
  const panes = useMemo(
    () => settlePanes(savedPanes, snap.activeConversationId === closing.current ? null : snap.activeConversationId, liveIds, focusSlot.current),
    [savedPanes, snap.activeConversationId, liveIds],
  );
  const savePanes = useCallback(
    (next: readonly string[]) => {
      setSaved({ key: panesKey, ids: next });
      try {
        localStorage.setItem(panesKey, JSON.stringify(next));
      } catch {
        // pane layout persistence is best effort
      }
    },
    [panesKey],
  );
  // Persist only when the active conversation changes (picked in the list, a new chat, another project), not on
  // every render: closing the focused pane switches focus asynchronously, and saving the in-between render would
  // put the closing conversation back.
  useEffect(() => {
    const active = snap.activeConversationId;
    closing.current = null;
    if (active && liveIds.has(active) && (savedPanes.length > MAX_PANES || !savedPanes.includes(active))) {
      savePanes(panes);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snap.activeConversationId]);
  const focusPane = useCallback(
    (id: string) => {
      focusSlot.current = Math.max(0, panes.indexOf(id));
      if (snap.activeConversationId !== id) void client.switchConversation(id).catch((error) => ctx.toast(errText(error)));
    },
    [panes, snap.activeConversationId, client, ctx],
  );
  const splitting = useRef(false);
  /** A new conversation beside the others, on the same model as `from`. */
  const split = useCallback(async (from: ConversationThread | undefined) => {
    if (splitting.current) return;
    if (panes.length >= MAX_PANES) { ctx.toast(PANES_FULL); return; }
    splitting.current = true;
    try {
      const id = await client.createConversation('New thread', from ? {
        providerId: from.providerId,
        modelId: from.modelId,
        reasoningEffort: from.reasoningEffort ?? null,
        fastMode: from.fastMode,
      } : undefined);
      focusSlot.current = panes.length;
      savePanes(addPane(panes, id));
    } catch (error) {
      ctx.toast(errText(error), 'error');
    } finally {
      splitting.current = false;
    }
  }, [panes, client, ctx, savePanes]);
  /** An existing conversation in a pane of its own (⌘-click in the list); one already on screen just takes focus. */
  const openBeside = (id: string) => {
    if (!panes.includes(id)) {
      if (panes.length >= MAX_PANES) { ctx.toast(PANES_FULL); return; }
      focusSlot.current = panes.length;
      savePanes(addPane(panes, id));
      if (snap.activeConversationId !== id) void client.switchConversation(id).catch((error) => ctx.toast(errText(error), 'error'));
      return;
    }
    focusPane(id);
  };
  // Show the "new pane" drop zone only while a conversation is being dragged.
  useEffect(() => {
    const start = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes(PANE_DRAG_TYPE)) setDragging(true);
    };
    const end = () => {
      setDragging(false);
      setDropSlot(null);
    };
    document.addEventListener('dragstart', start);
    document.addEventListener('dragend', end);
    document.addEventListener('drop', end);
    return () => {
      document.removeEventListener('dragstart', start);
      document.removeEventListener('dragend', end);
      document.removeEventListener('drop', end);
    };
  }, []);
  const dropTarget = (slot: number | 'add') => ({
    onDragOver: (e: ReactDragEvent) => {
      if (!e.dataTransfer.types.includes(PANE_DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (dropSlot !== slot) setDropSlot(slot);
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropSlot((s) => (s === slot ? null : s));
    },
    onDrop: (e: ReactDragEvent) => {
      const id = e.dataTransfer.getData(PANE_DRAG_TYPE);
      setDropSlot(null);
      setDragging(false);
      if (!id || !liveIds.has(id)) return;
      e.preventDefault();
      const next = slot === 'add' ? addPane(panes, id) : dropOnPane(panes, id, slot);
      focusSlot.current = next.indexOf(id);
      savePanes(next);
      if (snap.activeConversationId !== id) void client.switchConversation(id).catch((error) => ctx.toast(errText(error)));
    },
  });

  const openExternalFile = useCallback((relPath: string, folder = root, line?: number) => {
    const clean = relPath.trim().replace(/^\/+/, '');
    if (!clean) return;
    if (!folder || folder === '.') {
      ctx.toast('Open this project in the desktop app to launch files in your editor.');
      return;
    }
    const lineNum = typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined;
    const openInEditor = (window as unknown as { islx?: { openInEditor?: (target: string) => Promise<unknown> } }).islx?.openInEditor;
    if (openInEditor) {
      const abs = `${folder.replace(/\/+$/, '')}/${clean}`;
      const target = lineNum ? `${abs}:${lineNum}` : abs;
      void openInEditor(target).catch((e) => ctx.toast(`Could not open ${baseName(clean)}: ${errText(e)}`, 'error'));
      return;
    }
    const hub = (window as unknown as {
      volitionHub?: { atlasOpenFile?: (r: string, f: string) => Promise<string>; atlasRevealFile?: (r: string, f: string) => Promise<void> };
    }).volitionHub;
    if (hub?.atlasOpenFile) {
      void hub.atlasOpenFile(folder, clean).catch((e) => ctx.toast(`Could not open ${baseName(clean)}: ${errText(e)}`, 'error'));
    } else if (hub?.atlasRevealFile) {
      void hub.atlasRevealFile(folder, clean).catch((e) => ctx.toast(`Could not reveal ${baseName(clean)}: ${errText(e)}`, 'error'));
    } else {
      ctx.toast(`No external editor bridge available for ${baseName(clean)}.`);
    }
  }, [root, ctx]);

  const openFileForThread = useCallback((id: string, relPath: string, folder = root, line?: number) => {
    const clean = relPath.trim().replace(/^\.\//, '');
    const lineNum = typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined;
    if (!lineNum) {
      const ckpt = snap.recoveryCheckpoints.find(
        (c) => c.conversationId === id && c.affectedFiles.some((f) => f.relPath === clean),
      );
      if (ckpt) {
        updatePanel(id, { open: true, mode: 'engineering', tool: 'changes', change: { nonce: Date.now(), id: ckpt.checkpointId, file: clean } });
        return;
      }
    }
    openExternalFile(clean, folder, lineNum);
  }, [root, snap.recoveryCheckpoints, updatePanel, openExternalFile]);

  // Shell requests are one-shot. Changing focus must never replay a file or draft in a second thread.
  const handledFile = useRef<typeof fileRequest>(null);
  useEffect(() => {
    if (!fileRequest || fileRequest === handledFile.current || fileRequest.root !== root || !liveIds.has(activeId)) return;
    handledFile.current = fileRequest;
    openFileForThread(activeId, fileRequest.path, fileRequest.root, fileRequest.line);
  }, [activeId, fileRequest, root, liveIds, openFileForThread]);
  useEffect(() => {
    if (modeRequest) {
      if (modeRequest.mode === 'engineering') updatePanel(activeId, toolPanel(modeRequest.tool ?? 'terminal'));
      else updatePanel(activeId, { mode: modeRequest.mode, open: true, tool: null });
    }
  }, [modeRequest]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (composerDraft && panel.full && !panel.appStage) updatePanel(activeId, { full: false });
  }, [composerDraft]); // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-promote into Full-Workspace App Stage (app fills viewport + bottom prompt box) the moment a runnable app answers.
  useEffect(() => {
    const r = runBridge();
    if (!r || !root || root === '.') return undefined;
    const handleState = (raw: unknown) => {
      const s = raw as RunState | null;
      if (!s || s.root !== root) return;
      if (s.phase === 'running' && s.url) {
        const targetId = client.getSnapshot().activeConversationId;
        if (targetId) enterAppStage(targetId, s.url);
      }
    };
    if (typeof r.state === 'function') {
      void r.state(root).then(handleState, () => undefined);
    }
    return typeof r.onState === 'function' ? r.onState(handleState) : undefined;
  }, [root, client, enterAppStage]);

  // When a turn finishes building/updating a runnable web app, automatically launch or stage its live preview.
  const prevWorkingTurns = useRef(new Map<string, string>());
  useEffect(() => {
    for (const conv of snap.conversations) {
      const last = conv.turns.at(-1);
      const id = conv.conversationId;
      if (!last) continue;
      if (conv.isWorking) {
        prevWorkingTurns.current.set(id, last.turnId);
        continue;
      }
      if (prevWorkingTurns.current.get(id) !== last.turnId) continue;
      prevWorkingTurns.current.delete(id);
      if (last.error || last.lifecycleState === 'FAILED' || last.lifecycleState === 'CANCELLED') continue;
      const changed = Boolean(
        last.checkpoint?.affectedFiles.length ||
        last.steps.some((s) => s.diff || /^(?:write|edit|multi_?edit|create|apply_patch)/i.test(s.label)),
      );
      const wantsApp = isAppWaiting(id) || isAppBuildOrRunPrompt(last.prompt);
      const r = runBridge();
      const convRoot = projectOf(conv, root);
      const checkAndStage = async () => {
        const liveUrl = await answeringAppUrl(last, changed);
        if (liveUrl) {
          enterAppStage(id, liveUrl);
          return;
        }
        if (!changed || !r || !convRoot || convRoot === '.') return;
        if (typeof r.state === 'function') {
          const cur = await r.state(convRoot);
          if (cur?.phase === 'running' && cur.url) {
            enterAppStage(id, cur.url);
            return;
          }
        }
        if (!wantsApp || typeof r.prepare !== 'function') return;
        const prepared = await r.prepare(convRoot);
        if (prepared?.plan?.mode === 'web') {
          const started = await r.start(convRoot);
          if (started?.phase === 'running' && started.url) {
            enterAppStage(id, started.url);
          }
        }
      };
      void checkAndStage().catch(() => undefined);
    }
  }, [snap.conversations, root, enterAppStage]);
  useEffect(() => {
    const reset = () => {
      setLayout(readLayout());
      setPanels((prev) => new Map([...prev].map(([id, p]) => [id, { ...p, open: false, full: false, ratio: undefined }])));
    };
    window.addEventListener('islx-v4-layout-reset', reset);
    return () => window.removeEventListener('islx-v4-layout-reset', reset);
  }, []);
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'g') { e.preventDefault(); ctx.modal({ kind: 'source-control' }); return; }
      if (e.altKey || e.shiftKey || e.repeat) return;
      if (e.metaKey && !e.ctrlKey && e.code === 'Backslash' && !document.querySelector('dialog[open], .modal-backdrop')) {
        e.preventDefault();
        void split(snap.conversations.find((c) => c.conversationId === activeId));
        return;
      }
      if (!(e.ctrlKey && e.code === 'Backquote') && !((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j')) return;
      e.preventDefault();
      if (panel.open && panel.mode === 'engineering' && panel.tool === 'terminal') updatePanel(activeId, { open: false, full: false });
      else updatePanel(activeId, toolPanel('terminal'));
    };
    const off = onBrowserTerminalToggle((id) => {
      updatePanel(id, toolPanel('terminal'));
    });
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); off?.(); };
  }, [visible, activeId, panel, updatePanel, ctx, split, snap.conversations]);

  const pickThread = useLatest(async (thread: ConversationThread, beside: boolean) => {
    setLibrary(false);
    const threadRoot = projectOf(thread, root);
    if (beside && liveIds.has(thread.conversationId)) { openBeside(thread.conversationId); return; }
    if (threadRoot !== root) {
      intendedThread.current = thread.conversationId;
      await ctx.openProject(threadRoot);
    } else {
      await client.switchConversation(thread.conversationId);
    }
  });
  // Nothing under the list changes while the workspace is on screen.
  const footer = useMemo(() => railFooter, [visible]); // eslint-disable-line react-hooks/exhaustive-deps

  // Every visible thread keeps its own side panel right beside it; keep all previously opened panels mounted
  // under stable slot keys so running terminals and browsers survive pane swaps and thread switches.
  const visiblePanes = panes.length ? panes : [snap.activeConversationId];
  const singlePane = visiblePanes.length === 1;
  const grid = paneGrid(visiblePanes.length, width - (layout.rail ? layout.railW + 1 : 0));
  const colWeights = Array.from({ length: grid.cols }, (_, col) =>
    visiblePanes.some((id, i) => {
      const st = panels.get(id);
      return grid.spots[i]?.col === col && st?.open && !st.full;
    }) ? 1.75 : 1);
  const colMin = grid.cols > 2 ? PANE_MIN : 0;
  const totalWeight = colWeights.reduce((a, b) => a + b, 0);
  const openSplitsInRow = colWeights.filter((w) => w > 1).length;
  const singleCompact = singlePane && width < 300 + ARTIFACT_MIN;
  const singleFull = singlePane && panel.open && (panel.full || singleCompact);
  const minWidthForRail = layout.railW + (singlePane
    ? (panel.open ? 300 + ARTIFACT_MIN : 320)
    : grid.cols * PANE_MIN + openSplitsInRow * 240);
  const anyPanelOpen = visiblePanes.some((id) => panels.get(id)?.open);
  const browserDocked = visiblePanes.some((id) => { const p = panels.get(id); return p?.open && p.mode === 'engineering' && p.tool === 'browser'; });
  useLayoutEffect(() => { workRef.current?.closest('.v4')?.toggleAttribute('data-browser-docked', browserDocked); }, [browserDocked]);
  const rail = layout.rail && !singleFull && (!anyPanelOpen || width >= minWidthForRail);
  const railW = rail ? layout.railW : 0;
  const availW = Math.max(320, width - (rail ? railW + 1 : 0));
  const cols = rail ? `${railW}px 1px minmax(0,1fr)` : 'minmax(0,1fr)';
  const mountedIds = useMemo(
    () => [...new Set([...visiblePanes, ...panels.keys()])].sort(),
    [visiblePanes, panels],
  );
  const paneCols = colWeights.map((w) => `minmax(${colMin}px, ${w}fr)`).join(' ');
  const layoutKey = `${width}:${rail ? railW : 0}:${singlePane ? layout.convW : 0}:${visiblePanes.map((id) => {
    const st = panels.get(id);
    return `${id}=${st?.open ? (st.appStage ? 's' : st.full ? 'f' : (st.ratio ?? 0.48).toFixed(3)) : '0'}`;
  }).join(',')}`;

  return (
    <div className={`work v4-work ${anyPanelOpen ? '' : 'pane-closed'}`} ref={workRef} style={{ gridTemplateColumns: cols }}>
      {rail ? (
        <>
          <ProjectRail
            ctx={ctx}
            footer={footer}
            shown={singlePane ? undefined : visiblePanes}
            library={library}
            showLibrary={setLibrary}
            onPickThread={pickThread}
          />
          <Splitter
            label="Resize conversation list"
            value={layout.railW}
            onDrag={(w) => setLayout((l) => ({ ...l, rail: w > 100, railW: w > 100 ? clamp(w, 180, 420) : layout.railW }))}
            onReset={() => {
              const next = { ...layoutRef.current, railW: defaultLayout().railW };
              setLayout(next);
              saveLayout(next);
            }}
            onEnd={persistLayout}
          />
        </>
      ) : null}
      <div
        className={`chat-panes n${visiblePanes.length}${dragging ? ' dragging' : ''}`}
        style={{
          gridTemplateColumns: `${paneCols}${dragging && panes.length < MAX_PANES ? ' 56px' : ''}`,
          gridTemplateRows: `repeat(${grid.rows}, minmax(0, 1fr))`,
        }}
        data-testid="chat-panes"
        inert={library}
      >
        {mountedIds.map((id) => {
          const slotIdx = visiblePanes.indexOf(id);
          const inPanes = slotIdx >= 0;
          const state = panels.get(id) ?? closedPanel;
          const spot = grid.spots[slotIdx] ?? { col: 0, row: 0, span: 1 };
          const slotW = inPanes ? Math.max(colMin, (availW * colWeights[spot.col]!) / totalWeight) : availW;
          const slotMinChat = singlePane ? 300 : 230;
          const slotMinArt = singlePane ? ARTIFACT_MIN : 240;
          const slotCompact = slotW < slotMinChat + slotMinArt;
          const slotFull = state.open && (state.full || slotCompact);
          const chatMax = Math.max(slotMinChat, slotW - slotMinArt);
          const chatW = singlePane
            ? clamp(layout.convW, slotMinChat, chatMax)
            : clamp((state.ratio ?? 0.48) * slotW, slotMinChat, chatMax);
          const slotCols = !state.open || slotFull
            ? 'minmax(0,1fr)'
            : singlePane
              ? `${chatW}px 1px minmax(0,1fr)`
              : `minmax(0,${chatW}fr) 1px minmax(0,${Math.max(slotMinArt, slotW - chatW)}fr)`;
          const togglePane = () => {
            if (state.open) {
              updatePanel(id, { open: false, full: false });
            } else {
              const nextTool = state.tool ?? 'terminal';
              updatePanel(id, { open: true, full: false, tool: nextTool, terminal: state.terminal || nextTool === 'terminal' });
            }
          };
          return (
            <div
              key={id}
              className={`chat-pane-slot${state.open && !slotFull ? ' has-panel' : ''}${spot.span < grid.rows ? ' is-short' : ''}`}
              data-conversation={id}
              hidden={!inPanes}
              style={inPanes ? { gridColumn: spot.col + 1, gridRow: `${spot.row + 1} / span ${spot.span}`, gridTemplateColumns: slotCols } : undefined}
            >
              {inPanes ? (
                <Conversation
                  ctx={ctx}
                  mode={state.mode}
                  composerDraft={id === composerDraft?.conversationId ? composerDraft : null}
                  railOpen={rail}
                  toggleRail={() => {
                    if (!rail && width < minWidthForRail) {
                      for (const pid of visiblePanes) updatePanel(pid, { open: false, full: false });
                    }
                    const next = { ...layoutRef.current, rail: !rail };
                    setLayout(next);
                    saveLayout(next);
                  }}
                  paneOpen={state.open}
                  togglePane={togglePane}
                  openTool={(tool) => updatePanel(id, toolPanel(tool))}
                  openFile={(path, line) => openFileForThread(id, path, root, line)}
                  showChange={(checkpointId) => updatePanel(id, { mode: 'engineering', open: true, tool: 'changes', change: { nonce: Date.now(), id: checkpointId } })}
                  conversationId={id}
                  hidden={slotFull}
                  split={() => void split(snap.conversations.find((c) => c.conversationId === id))}
                  pane={
                    visiblePanes.length > 1 || dragging
                      ? {
                          count: visiblePanes.length,
                          first: slotIdx === 0,
                          last: slotIdx === visiblePanes.length - 1,
                          focused: id === snap.activeConversationId,
                          dropTarget: dropSlot === slotIdx,
                          onFocus: () => focusPane(id),
                          onClose: () => {
                            const next = closePane(panes, id);
                            const active = client.getSnapshot().activeConversationId;
                            // Closing the pane in use hands focus to the one that takes its place.
                            const heir = id === active ? next[Math.min(slotIdx, next.length - 1)] : active;
                            focusSlot.current = Math.max(0, next.indexOf(heir ?? ''));
                            if (heir && heir !== active) {
                              closing.current = id;
                              void client.switchConversation(heir).catch((error) => { closing.current = null; ctx.toast(errText(error), 'error'); });
                            }
                            savePanes(next);
                          },
                          dropProps: dropTarget(slotIdx),
                        }
                      : undefined
                  }
                />
              ) : null}
              {inPanes && state.open && !slotFull ? (
                <Splitter
                  label="Resize conversation"
                  value={chatW}
                  onDrag={(w) => {
                    if (w < 112) updatePanel(id, { full: true });
                    else if (slotW - w < 112) updatePanel(id, { open: false });
                    else if (singlePane) setLayout((l) => ({ ...l, convW: clamp(w, slotMinChat, chatMax) }));
                    else updatePanel(id, { ratio: clamp(w / slotW, 0.25, 0.75) });
                  }}
                  onReset={() => {
                    if (singlePane) {
                      const next = { ...layoutRef.current, convW: defaultLayout().convW };
                      setLayout(next);
                      saveLayout(next);
                    } else {
                      updatePanel(id, { ratio: 0.48 });
                    }
                  }}
                  onEnd={singlePane ? persistLayout : undefined}
                />
              ) : null}
              {panels.has(id) ? (
                <Artifact
                  ctx={ctx}
                  id={id}
                  panel={state}
                  updatePanel={updatePanel}
                  focusPane={focusPane}
                  visible={visible && inPanes && state.open && !library}
                  compact={slotCompact}
                  isPrimaryThread={id === activeId}
                  openExternalFile={openExternalFile}
                  openFile={(path, line) => openFileForThread(id, path, root, line)}
                  composerDraft={id === composerDraft?.conversationId ? composerDraft : null}
                  onEnterStage={(url) => enterAppStage(id, url, true)}
                  onExitStage={(keepOpen) => exitAppStage(id, state.stageUrl, keepOpen)}
                  layoutKey={layoutKey}
                />
              ) : null}
            </div>
          );
        })}
        {dragging && panes.length < MAX_PANES ? (
          <div className={`chat-pane-add${dropSlot === 'add' ? ' over' : ''}`} style={{ gridRow: `1 / span ${grid.rows}`, gridColumn: grid.cols + 1 }} {...dropTarget('add')} data-testid="pane-add-zone">
            <Icon name="plus" />
            <span>New pane</span>
          </div>
        ) : null}
      </div>
      {library ? <Suspense fallback={null}><Library ctx={ctx} close={() => setLibrary(false)} /></Suspense> : null}
    </div>
  );
}

/* ---------------- Project conversations rail ---------------- */

export const providerLabel = (providerId: string): string => [...WORKSPACE_MODEL_OPTIONS, ...pickerOptions].find((m) => m.providerId === providerId)?.label
  // Not an agent: the id on answers SkimpCode works out on this machine without a model.
  ?? (/^local-(?:intelligent|deterministic)$/.test(providerId) ? 'Local check' : providerId);
const baseName = (p: string): string => p.split(/[\\/]/).filter(Boolean).pop() ?? p;

/** The folder a project is in, with the home folder shortened. */
const folderOf = (p: string): string => p.replace(/[\\/][^\\/]*[\\/]?$/, '').replace(/^\/Users\/[^/]+/, '~');
/** Switches the open project or worktree, at the top of the conversation list. */
export function ProjectSelect({ ctx, withOpen = false }: { readonly ctx: V4Ctx; readonly withOpen?: boolean }) {
  const { snap } = ctx;
  const root = snap.project.repoPath;
  const [trees, setTrees] = useState<readonly WorktreeInfo[]>([]);
  const [opening, setOpening] = useState(false);
  const live = snap.bridgeMode === 'electron-live';
  useEffect(() => {
    setTrees([]);
    const hub = (window as { volitionHub?: Partial<HubBridge> }).volitionHub;
    if (!live || !root || root === '.' || !hub?.listWorktrees) return;
    let current = true;
    void hub.listWorktrees(root).then((worktrees) => {
      if (current) setTrees(worktrees.filter((tree) => !tree.prunable));
    }, () => undefined);
    return () => { current = false; };
  }, [live, root]);

  const worktrees = trees.filter((tree) => tree.path !== root);
  const projects = knownProjects().filter((project) => project.repoPath !== root && !worktrees.some((tree) => tree.path === project.repoPath));

  return (
    <div className="v4-project-pick">
      <ComposerSelect
        ariaLabel="Switch project or worktree"
        title={root}
        value={root}
        disabled={opening}
        options={[
          { id: root, label: snap.project.name },
          // Several checkouts can share a name; the folder tells them apart.
          ...projects.map((project) => ({ id: project.repoPath, label: project.name.trim() || baseName(project.repoPath), detail: folderOf(project.repoPath), group: 'Recent projects' })),
          ...worktrees.map((tree) => ({ id: tree.path, label: tree.branch || tree.name, group: 'Git worktrees' })),
        ]}
        footer={withOpen ? <button type="button" className="v4-model-row v4-csel-manage" onClick={() => ctx.modal({ kind: 'new-workspace' })}>
          <Icon name="folder" /><span className="stretch"><b>Open or create a project…</b></span>
        </button> : undefined}
        onChange={(path) => {
          setOpening(true);
          void ctx.openProject(path).finally(() => setOpening(false));
        }}
      />
    </div>
  );
}

/** Where a conversation stands, for the list in Modes. */
function threadStatus(c: ConversationThread, waiting: boolean): string {
  if (waiting) return 'Waiting for your OK';
  if (c.isWorking) return agentPhase(c.activePhaseLabel ?? '') ?? (c.activePhaseLabel?.replace(/\bskimmer\//g, `${providerLabel('skimmer')}/`) || 'Working');
  if (threadBusy(c)) return 'Queued';
  const last = c.turns.at(-1);
  if (!last) return 'Not started';
  return last.lifecycleState === 'FAILED' ? 'Stopped with an error' : last.lifecycleState === 'CANCELLED' ? 'Stopped by you' : 'Finished';
}

const ProjectRail = memo(function ProjectRail({
  ctx,
  onPickThread,
  shown,
  footer,
  library,
  showLibrary,
}: {
  readonly ctx: V4Ctx;
  readonly footer?: ReactNode;
  readonly library: boolean;
  readonly showLibrary: (open: boolean) => void;
  /** The conversations on screen, when there is more than one. */
  readonly shown?: readonly string[];
  /** `beside` opens it in a pane of its own instead of the focused one. */
  readonly onPickThread: (c: ConversationThread, beside: boolean) => Promise<void>;
}) {
  const { snap, client } = ctx;
  const [filters, setFilters] = useState<RailFilters>(DEFAULT_RAIL_FILTERS);
  const [menuAt, setMenuAt] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  useDismiss(filterOpen, filterRef, () => setFilterOpen(false));
  const [q, setQ] = useState('');
  const [folded, setFolded] = useKept<string[]>('skimpcode.rail.folded', ['Older']);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  /** When the trash was armed: a confirming click sooner than this is the tail of a double-click, not a decision. */
  const armedAt = useRef(0);
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!confirmDelete) return;
    const t = setTimeout(() => setConfirmDelete(null), 3000);
    return () => clearTimeout(t);
  }, [confirmDelete]);
  const root = snap.project.repoPath;

  const base = filterThreads(snap.conversations, filters, new Date(), root);
  const filtered = railFiltersActive(filters);
  const folders = [...new Set(snap.conversations.map((c) => projectOf(c, root)))].sort((a, b) => baseName(a).localeCompare(baseName(b)));
  const scope = filters.folder === null ? filters.scope : null;
  const needle = q.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const modes = usePrefs().layout === 'modes';
  const waiting = new Set(snap.pendingApprovals.map((a) => a.conversationId));
  const running = (c: ConversationThread) => threadBusy(c) || waiting.has(c.conversationId);
  // Modes lists what is running first, in every project: that is what Command is for. Ordered by when each started,
  // not by its last update, so rows hold still while agents stream.
  const since = (c: ConversationThread) => c.activeStartedAt ?? c.updatedAt;
  const pool = !modes ? base : [
    ...(filtered ? base : snap.conversations.filter((c) => !c.archivedAt)).filter(running)
      .sort((a, b) => Number(waiting.has(b.conversationId)) - Number(waiting.has(a.conversationId)) || since(b).localeCompare(since(a))),
    ...base.filter((c) => !running(c)),
  ];
  const list = pool.filter((thread) => (!needle || matches(thread.title) || matches(baseName(projectOf(thread, root))) ||
      thread.turns.some((turn) => matches(turn.prompt) || matches(turn.assistantText) || turn.fileRefs.some(matches))));

  const groups = groupThreads(list, waiting, new Date());
  /** A search looks everywhere, and the only group there is stays open. */
  const isFolded = (name: string) => !needle && groups.length > 1 && folded.includes(name);

  const startThread = () => {
    showLibrary(false);
    setFilters((f) => ({ ...f, status: 'active', folder: null }));
    setQ('');
    void newThread(client).then(modes ? focusComposer : undefined).catch((error) => ctx.toast(errText(error)));
  };

  return (
    <section className="v4-rail" aria-label="Project conversations">
      <div className="v4-rail-tools">
        {modes ? <>
          <ProjectSelect ctx={ctx} withOpen />
          <button type="button" className="v4-rail-row v4-new-task" data-testid="new-thread-btn" aria-keyshortcuts="Meta+n Control+n" onClick={startThread}>
            <SquarePen aria-hidden="true" />New task<kbd aria-hidden="true">⌘N</kbd>
          </button>
          <button type="button" className="v4-rail-row" data-testid="library-btn" aria-pressed={library} onClick={() => showLibrary(!library)}>
            <LibraryBig aria-hidden="true" />Library
          </button>
        </> : (
        <div className="v4-project-row">
          <ProjectSelect ctx={ctx} />
          <button type="button" className="icon-btn" title="New conversation" aria-label="New conversation" data-testid="new-thread-btn" onClick={startThread}>
            <Icon name="plus" />
          </button>
          <button
            type="button"
            className="icon-btn"
            title="Open or create a project"
            aria-label="Open or create a project"
            onClick={() => ctx.modal({ kind: 'new-workspace' })}
          ><Icon name="folder" /></button>
          <button type="button" className="icon-btn" title="Library" aria-label="Library" aria-pressed={library} onClick={() => showLibrary(!library)}><LibraryBig size={15} aria-hidden="true" /></button>
        </div>
        )}
        <div className="v4-rail-search-row">
          <label className="search-input">
            <Icon name="search" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search conversations" aria-label="Search conversations" />
          </label>
          <div
            className="v4-rail-filter"
            ref={filterRef}
          >
            <button
              type="button"
              className={`icon-btn ${filterOpen ? 'active' : ''}`}
              title="Filter conversations"
              aria-label="Filter conversations"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((v) => !v)}
            >
              <Icon name="filter" />
              {filtered ? <i className="v4-rail-filter-dot" aria-hidden="true" /> : null}
            </button>
        <div className="v4-rail-filters" hidden={!filterOpen}>
          <div className="seg" role="group" aria-label="Conversation scope">
            <button type="button" aria-pressed={scope === 'project'} className={scope === 'project' ? 'active' : ''} title="This project" onClick={() => setFilters((f) => ({ ...f, scope: 'project', folder: null }))}>
              Project
            </button>
            <button type="button" aria-pressed={scope === 'all'} className={scope === 'all' ? 'active' : ''} title="All projects" onClick={() => setFilters((f) => ({ ...f, scope: 'all', folder: null }))}>
              All
            </button>
          </div>
          <div className="seg" role="group" aria-label="Conversation status">
            <button type="button" aria-pressed={filters.status === 'active'} className={filters.status === 'active' ? 'active' : ''} onClick={() => setFilters((f) => ({ ...f, status: 'active' }))}>Active</button>
            <button type="button" aria-pressed={filters.status === 'working'} className={filters.status === 'working' ? 'active' : ''} onClick={() => setFilters((f) => ({ ...f, status: 'working' }))}>Working</button>
            <button type="button" aria-pressed={filters.status === 'archived'} className={filters.status === 'archived' ? 'active' : ''} onClick={() => setFilters((f) => ({ ...f, status: 'archived' }))}>Archived</button>
          </div>
          <div className="seg" role="group" aria-label="Conversation date">
            {([['any', 'Any'], ['today', 'Today'], ['7d', '7d'], ['30d', '30d']] as const).map(([date, label]) => (
              <button key={date} type="button" aria-pressed={filters.date === date} className={filters.date === date ? 'active' : ''} onClick={() => setFilters((f) => ({ ...f, date }))}>{label}</button>
            ))}
          </div>
          {filtered ? <button type="button" className="v4-rail-filters-clear" onClick={() => setFilters(DEFAULT_RAIL_FILTERS)}>Clear filters</button> : null}
        </div>
          </div>
        </div>
      </div>
      <div ref={listRef} className="v4-rail-list" tabIndex={-1} onContextMenu={(e) => { e.preventDefault(); setMenuAt({ x: e.clientX, y: e.clientY }); }}>
        {list.length === 0 ? <p className="v4-rail-empty">{needle ? `No conversation matches “${needle}”.` : filtered ? 'No conversations match these filters.' : 'No active conversations.'}</p> : null}
        {groups.map(([group, threads]) => (
          <Fragment key={group}>
          <button type="button" className="v4-rail-group" aria-expanded={!isFolded(group)} onClick={() => setFolded(folded.includes(group) ? folded.filter((g) => g !== group) : [...folded, group])}>
            <ChevronRight aria-hidden="true" />{group}<small>{threads.length}</small>
          </button>
          <div role="list" aria-label={group}>
        {threads.map((c) => {
          const active = c.conversationId === snap.activeConversationId;
          if (isFolded(group) && !active) return null;
          const threadRoot = projectOf(c, root);
          const busy = threadBusy(c);
          const confirming = confirmDelete === c.conversationId;
          const status = threadStatus(c, waiting.has(c.conversationId));
          return (
            <div
              key={c.conversationId}
              role="listitem"
              data-testid="thread-item"
              className={`v4-thread ${active && !library ? 'active' : shown?.includes(c.conversationId) ? 'shown' : ''}`}
              aria-current={active ? 'true' : undefined}
              draggable={threadRoot === root}
              onDragStart={threadRoot === root ? (e) => startConversationDrag(e, c.conversationId) : undefined}
            >
              <button
                type="button"
                className="v4-thread-main"
                title={`${c.title || 'Workspace thread'}\n${providerLabel(c.providerId)} · ${status}${threadRoot === root ? '\n⌘-click or drag to open it beside the others' : ''}`}
                onClick={(e) => void onPickThread(c, e.metaKey).catch((error) => ctx.toast(errText(error)))}
              >
                {waiting.has(c.conversationId) ? <span className="dot" data-waiting /> : c.isWorking ? <span className="dot pulse" /> : null}
                <span className="v4-thread-title">{c.title || 'Workspace thread'}</span>
                {threadRoot !== root ? <span className="v4-thread-project">{baseName(threadRoot)}</span> : null}
                {status === 'Stopped with an error' ? <span className="v4-thread-failed">Error</span> : null}
                <time dateTime={c.updatedAt}>{ago(c.updatedAt)}</time>
              </button>
              <button
                type="button"
                className={`v4-thread-delete ${confirming ? 'confirm' : ''}`}
                aria-label={confirming ? 'Confirm delete conversation' : 'Delete conversation'}
                title={busy ? 'Finish or cancel pending work before deleting.' : confirming ? 'Click again to delete permanently' : 'Delete conversation'}
                disabled={busy || deleting === c.conversationId}
                onMouseLeave={() => confirming && setConfirmDelete(null)}
                onBlur={() => confirming && setConfirmDelete(null)}
                onClick={(e) => {
                  if (!confirming) { armedAt.current = performance.now(); setConfirmDelete(c.conversationId); return; }
                  if (performance.now() - armedAt.current < 400) return;
                  const keyboard = e.currentTarget.matches(':focus-visible');
                  const index = [...listRef.current?.querySelectorAll('.v4-thread-delete') ?? []].indexOf(e.currentTarget);
                  setConfirmDelete(null);
                  setDeleting(c.conversationId);
                  void client.deleteConversation(c.conversationId)
                    .then(() => {
                      ctx.toast('Conversation deleted');
                      // Its unsent words go too, once the message box has let go of them.
                      window.setTimeout(saveDraft, 500, c.conversationId, '');
                      // The focused row is gone: keep a keyboard user in the list, on the row that took its place.
                      const land = () => {
                        const rows = listRef.current?.querySelectorAll<HTMLElement>('.v4-thread-main') ?? [];
                        (rows[Math.min(index, rows.length - 1)] ?? document.querySelector<HTMLElement>('[data-testid="new-thread-btn"]'))?.focus();
                      };
                      if (keyboard) requestAnimationFrame(land);
                      // Deleting the last one brings a fresh row a moment later, which can take the focus away again.
                      if (keyboard) window.setTimeout(() => { if (document.activeElement === document.body) land(); }, 400);
                    }, (error) => ctx.toast(errText(error)))
                    .finally(() => setDeleting(null));
                }}
              >
                {confirming ? 'Delete?' : <Icon name="trash" />}
              </button>
            </div>
          );
        })}
          </div>
          </Fragment>
        ))}
      </div>
      {footer ? <div className="v4-rail-foot">{footer}</div> : null}
      {menuAt ? <RailFilterMenu at={menuAt} filters={filters} folders={folders} root={root} onChange={setFilters} onClose={() => setMenuAt(null)} /> : null}
    </section>
  );
}, (a, b) => sameButWords(a.ctx.snap, b.ctx.snap) && a.library === b.library && a.footer === b.footer &&
  a.onPickThread === b.onPickThread && a.showLibrary === b.showLibrary && a.shown?.join() === b.shown?.join());

/** Right-click menu over the conversation list: the same filters as the filter popover, as radio items. */
function RailFilterMenu({ at, filters, folders, root, onChange, onClose }: {
  readonly at: { readonly x: number; readonly y: number };
  readonly filters: RailFilters;
  readonly folders: readonly string[];
  readonly root: string;
  readonly onChange: (f: RailFilters) => void;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ x: Math.max(4, Math.min(at.x, window.innerWidth - r.width - 4)), y: Math.max(4, Math.min(at.y, window.innerHeight - r.height - 4)) });
    (el.querySelector<HTMLElement>('[aria-checked="true"]') ?? el.querySelector<HTMLElement>('button'))?.focus();
  }, [at]);
  const opener = useRef(document.activeElement as HTMLElement | null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onDown = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close.current(); };
    const onLeave = () => close.current();
    window.addEventListener('mousedown', onDown);
    window.addEventListener('scroll', onDown, true);
    window.addEventListener('blur', onLeave);
    window.addEventListener('resize', onLeave);
    const back = opener.current;
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('scroll', onDown, true);
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('resize', onLeave);
      // The right-clicked row may have been filtered out; fall back to the first row, then the list.
      if (back?.isConnected) back.focus();
      else document.querySelector<HTMLElement>('.v4-rail-list [data-testid="thread-item"] button, .v4-rail-list')?.focus();
    };
  }, []);
  const section = (label: string, items: readonly (readonly [string, boolean, Partial<RailFilters>, string?])[]) => (
    <div role="group" aria-label={label}>
      <div className="v4-rail-menu-label" aria-hidden="true">{label}</div>
      {items.map(([name, checked, patch, title]) => (
        <button key={name + (title ?? '')} type="button" role="menuitemradio" aria-checked={checked} title={title} onClick={() => { onChange({ ...filters, ...patch }); onClose(); }}>
          <span className="more-pop-label">{name}</span>{checked ? <Icon name="check" /> : null}
        </button>
      ))}
    </div>
  );
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); onClose(); return; }
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? -1 : null;
    if (next === null || items.length === 0) return;
    e.preventDefault();
    items[(next + items.length) % items.length]?.focus();
  };
  const { date, status, scope, folder } = filters;
  return (
    <div ref={ref} className="more-pop v4-rail-menu" role="menu" tabIndex={-1} aria-label="Filter conversations" style={{ left: pos.x, top: pos.y }} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {section('Date', [['Any time', date === 'any', { date: 'any' }], ['Today', date === 'today', { date: 'today' }], ['Last 7 days', date === '7d', { date: '7d' }], ['Last 30 days', date === '30d', { date: '30d' }]])}
      <hr />
      {section('Status', [['Active', status === 'active', { status: 'active' }], ['Working', status === 'working', { status: 'working' }], ['Archived', status === 'archived', { status: 'archived' }]])}
      <hr />
      {section('Folder', [
        ['This project', folder === null && scope === 'project', { scope: 'project', folder: null }],
        ['All projects', folder === null && scope === 'all', { scope: 'all', folder: null }],
        ...folders.filter((path) => path !== root).map((path, _, rest) => {
          const dup = rest.some((other) => other !== path && baseName(other) === baseName(path));
          const parent = baseName(path.slice(0, -baseName(path).length).replace(/[\\/]+$/, ''));
          return [dup && parent ? `${parent}/${baseName(path)}` : baseName(path), folder === path, { scope: 'all', folder: path }, path] as const;
        }),
      ])}
      {railFiltersActive(filters) ? <>
        <hr />
        <button type="button" role="menuitem" onClick={() => { onChange(DEFAULT_RAIL_FILTERS); onClose(); }}>Clear filters</button>
      </> : null}
    </div>
  );
}

/* ---------------- Conversation ---------------- */

interface PaneControls {
  readonly count: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly focused: boolean;
  readonly dropTarget: boolean;
  readonly onFocus: () => void;
  readonly onClose: () => void;
  readonly dropProps: Pick<HTMLAttributes<HTMLElement>, 'onDragOver' | 'onDragLeave' | 'onDrop'>;
}

function startConversationDrag(e: ReactDragEvent, conversationId: string) {
  e.dataTransfer.setData(PANE_DRAG_TYPE, conversationId);
  e.dataTransfer.setData('text/plain', conversationId);
  e.dataTransfer.effectAllowed = 'move';
}

/** Branch chip in the composer: pick a local or remote branch, or create one from the current HEAD. */
function BranchPicker({ ctx }: { readonly ctx: V4Ctx }) {
  const desk = islxDesktop();
  const root = ctx.snap.project.repoPath && ctx.snap.project.repoPath !== '.' ? ctx.snap.project.repoPath : null;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [data, setData] = useState<GitBranches | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useDismiss(open, ref, () => setOpen(false));

  useEffect(() => {
    setData(null);
    setQuery('');
    setOpen(false);
  }, [root]);

  useEffect(() => {
    if (!open || !root || !desk?.gitBranches) return;
    let current = true;
    void desk.gitBranches(root).then(
      (branches) => { if (current) setData(branches); },
      (err: unknown) => {
        if (!current) return;
        setOpen(false);
        ctx.toast(`Branches unavailable: ${errText(err)}`, 'error');
        triggerRef.current?.focus();
      },
    );
    return () => { current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, root]);
  const go = async (branch: string, create: boolean) => {
    if (!root || !desk?.gitSwitch || busy) return;
    setBusy(true);
    try {
      setData(await desk.gitSwitch(root, branch, create));
      await ctx.client.openProject(root);
      ctx.toast(create ? `Created and switched to ${branch}.` : `Switched to ${branch}.`);
      setOpen(false);
      setQuery('');
      requestAnimationFrame(() => triggerRef.current?.focus());
    } catch (err) {
      ctx.toast(`Could not switch: ${errText(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };
  const q = query.trim();
  const match = (b: string) => b.toLowerCase().includes(q.toLowerCase());
  const local = (data?.local ?? []).filter(match);
  const remote = (data?.remote ?? []).filter(match).slice(0, 40);
  const exists = data ? [...data.local, ...data.remote].includes(q) : true;
  const current = data?.current ?? ctx.snap.project.branch;
  const items: { readonly name: string; readonly create: boolean; readonly remote?: boolean; readonly disabled?: boolean }[] = [
    ...local.map((b) => ({ name: b, create: false, disabled: b === current })),
    ...remote.map((b) => ({ name: b, create: false, remote: true })),
    ...(q && !exists ? [{ name: q, create: true }] : []),
  ];
  const branchNav = useListNav({
    count: items.length,
    open,
    isDisabled: (i) => busy || Boolean(items[i]?.disabled),
    onSelect: (i) => {
      const item = items[i];
      if (item && !busy && !item.disabled) void go(item.name, item.create);
    },
    onClose: () => {
      setOpen(false);
      requestAnimationFrame(() => triggerRef.current?.focus());
    },
  });

  if (!root || !desk?.gitSwitch) {
    // Outside the desktop app the branch can't be switched, but it still says where the work lands.
    const branch = ctx.snap.project.branch;
    return branch ? (
      <span className="tag branch-chip static" title={`Branch ${branch}`}>
        <Icon name="git" />
        <span className="branch-label">{branch}</span>
      </span>
    ) : null;
  }

  return (
    <div className="v4-pop-anchor branch-picker" ref={ref}>
      <button ref={triggerRef} type="button" className={`tag branch-chip ${open ? 'active' : ''}`} title="Choose or create a branch" aria-label={`Branch ${current}`} aria-expanded={open} data-testid="branch-picker" onClick={() => setOpen((v) => !v)}>
        <Icon name="git" />
        <span className="branch-label">{current}</span>
      </button>
      {open ? (
        <div ref={showComposerMenu} className="v4-pop branch-pop" role="dialog" aria-label="Branches">
          <input
            className="branch-search"
            autoFocus
            value={query}
            placeholder="Find or create a branch…"
            aria-label="Find or create a branch"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={branchNav.onKeyDown}
          />
          {local.length ? <div className="v4-pop-label">Local</div> : null}
          {local.map((b, i) => (
            <button
              key={b}
              ref={branchNav.setItemRef(i)}
              type="button"
              className={`v4-pop-row ${b === current ? 'current' : ''}${branchNav.active === i ? ' highlighted' : ''}`}
              disabled={busy || b === current}
              onMouseMove={() => { if (b !== current) branchNav.setActive(i); }}
              onClick={() => void go(b, false)}
            >
              <Icon name={b === current ? 'check' : 'git'} />
              <span className="stretch"><b>{b}</b></span>
            </button>
          ))}
          {remote.length ? <div className="v4-pop-label">{data?.github ? 'GitHub' : 'Remote'}</div> : null}
          {remote.map((b, ri) => {
            const i = local.length + ri;
            return (
              <button
                key={b}
                ref={branchNav.setItemRef(i)}
                type="button"
                className={`v4-pop-row${branchNav.active === i ? ' highlighted' : ''}`}
                disabled={busy}
                onMouseMove={() => branchNav.setActive(i)}
                onClick={() => void go(b, false)}
              >
                <Icon name="git" />
                <span className="stretch"><b>{b}</b><small>Checks out a tracking branch</small></span>
              </button>
            );
          })}
          {q && !exists ? (
            <button
              ref={branchNav.setItemRef(local.length + remote.length)}
              type="button"
              className={`v4-pop-row${branchNav.active === local.length + remote.length ? ' highlighted' : ''}`}
              disabled={busy}
              onMouseMove={() => branchNav.setActive(local.length + remote.length)}
              onClick={() => void go(q, true)}
            >
              <Icon name="plus" />
              <span className="stretch"><b>Create branch {q}</b><small>From {current}{data?.github ? ' · push later to open a pull request' : ''}</small></span>
            </button>
          ) : null}
          {!data ? <div className="v4-pop-label">Loading branches…</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** New thread with provider/effort defaults from Settings › Composer applied in a single RPC. */
export async function newThread(client: V4Ctx['client']): Promise<void> {
  const { defaultProvider, defaultEffort } = readPrefs();
  if (!defaultProvider && defaultEffort === 'auto') {
    await client.createConversation('New thread');
    return;
  }
  const providerId = defaultProvider || client.getSnapshot().activeModelConfig.providerId;
  const modelId = defaultProvider === 'openrouter' ? (await islxDesktop()?.providerKeys())?.openrouterDefaultModel : undefined;
  await client.createConversation('New thread', {
    providerId, modelId,
    ...(defaultEffort !== 'auto' ? { reasoningEffort: defaultEffort } : {}),
  });
}

const EFFORT_LABEL: Readonly<Record<ReasoningEffort | 'auto', string>> = {
  auto: 'Auto effort', minimal: 'Minimal effort', low: 'Low effort', medium: 'Medium effort', high: 'High effort',
  xhigh: 'Extra high effort', max: 'Max effort', ultra: 'Ultracode',
};
/** Each agent's own effort levels, as its CLI or API accepts them (see electron/workspace-host-ipc.ts). Auto sends none. */
const PROVIDER_EFFORTS: Readonly<Record<string, readonly (ReasoningEffort | 'auto')[]>> = {
  'claude-code': ['auto', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  // Skimmer has one mode at one level; the host runs it that way whatever a thread saved.
  skimmer: ['max'],
  codex: ['auto', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gemini-cli': ['auto', 'low', 'medium', 'high', 'xhigh'],
  cerebras: ['auto', 'low', 'medium', 'high'],
  grok: ['auto', 'low', 'medium', 'high'],
  openrouter: ['auto', 'low', 'medium', 'high'],
};

/** Effort levels accepted by `providerId` for `modelId` (e.g. Antigravity Neon/Hydrogen up to xhigh, Carbon/Claude up to high, Orchestrator fixed). */
export function providerEffortsFor(providerId: string, modelId?: string | null): readonly (ReasoningEffort | 'auto')[] {
  if (providerId === 'gemini-cli') {
    const model = modelId?.trim() ?? '';
    if (/orchestrator/i.test(model)) return ['auto'];
    if (/(?:carbon|claude)/i.test(model)) return ['auto', 'low', 'medium', 'high'];
    return PROVIDER_EFFORTS['gemini-cli']!;
  }
  return PROVIDER_EFFORTS[providerId] ?? ['auto'];
}
/** 2026 model catalogs per provider. */
const PROVIDER_MODELS: Readonly<Record<string, readonly { readonly id: string; readonly label: string }[]>> = {
  'claude-code': [
    { id: 'auto', label: 'Auto (by task)' },
    { id: 'claude-opus-5-6', label: 'Opus 5.6' },
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
    { id: 'claude-fable-5-1', label: 'Fable 5.1' },
    { id: 'claude-opus-5', label: 'Opus 5' },
    { id: 'claude-sonnet-5', label: 'Sonnet 5' },
    { id: 'claude-fable-5', label: 'Fable 5' },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
  ],
  codex: [
    { id: 'auto', label: 'Auto (by task)' },
    { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
    { id: 'gpt-6-luna', label: 'GPT-6-Luna' },
    { id: 'gpt-6-astra', label: 'GPT-6-Astra' },
    { id: 'gpt-6-sol', label: 'GPT-6-Sol' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6-Luna' },
  ],
  'gemini-cli': [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen' },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
    { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    { id: 'gemini-pro-orchestrator-argon', label: 'Orchestrator (Argon)' },
  ],
  skimmer: [
    { id: 'auto', label: 'Auto' },
  ],
  'bloody-skimmer': [
    { id: 'auto', label: 'Auto · Blood' },
  ],
  tokenpass: [
    { id: 'zai/glm-5.3', label: 'GLM 5.3 · goes furthest' },
    { id: 'zai/glm-5.4', label: 'GLM 5.4' },
    { id: 'deepseek/deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash' },
    { id: 'moonshotai/kimi-k3', label: 'Kimi K3' },
    { id: 'moonshotai/kimi-k3.1-pro', label: 'Kimi K3.1 Pro' },
    { id: 'amazon/ergo-1.0', label: 'Amazon Ergo 1.0' },
    { id: 'zai/glm-5.3-flash', label: 'GLM 5.3 Flash' },
  ],
  groq: [
    { id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile' },
    { id: 'moonshotai/kimi-k2-instruct', label: 'Kimi K2 Instruct' },
    { id: 'qwen/qwen3-32b', label: 'Qwen 3 32B' },
    { id: 'openai/gpt-oss-120b', label: 'GPT-OSS 120B' },
    { id: 'meta-llama/llama-4-maverick-17b-128e-instruct', label: 'Llama 4 Maverick' },
  ],
  fireworks: [
    { id: 'accounts/fireworks/models/deepseek-v3p1', label: 'DeepSeek V3.1' },
    { id: 'accounts/fireworks/models/kimi-k2-instruct', label: 'Kimi K2 Instruct' },
    { id: 'accounts/fireworks/models/qwen3-coder-480b-a35b-instruct', label: 'Qwen 3 Coder 480B' },
    { id: 'accounts/fireworks/models/glm-4p5', label: 'GLM 4.5' },
    { id: 'accounts/fireworks/models/llama-v3p3-70b-instruct', label: 'Llama 3.3 70B' },
  ],
  together: [
    { id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', label: 'Llama 3.3 70B Turbo' },
    { id: 'deepseek-ai/DeepSeek-V3.1', label: 'DeepSeek V3.1' },
    { id: 'Qwen/Qwen3-Coder-480B-A35B-Instruct-FP8', label: 'Qwen 3 Coder 480B' },
    { id: 'moonshotai/Kimi-K2-Instruct', label: 'Kimi K2 Instruct' },
  ],
  deepseek: [
    { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner (R1)' },
  ],
  openai: [
    { id: 'gpt-5.2', label: 'GPT-5.2' },
    { id: 'gpt-5.2-mini', label: 'GPT-5.2 Mini' },
    { id: 'o3', label: 'o3' },
    { id: 'gpt-4.1', label: 'GPT-4.1' },
  ],
  anthropic: [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
  ],
  google: [
    { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
    { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
  ],
  // xAI key, else OpenRouter as x-ai/<id> (electron/workspace-host-ipc.ts hostedRoute).
  grok: [
    { id: 'grok-4.7', label: 'Grok 4.7' },
    { id: 'grok-4.6', label: 'Grok 4.6' },
    { id: 'grok-4.5', label: 'Grok 4.5' },
    { id: 'grok-4.3', label: 'Grok 4.3 · 1M context' },
  ],
  cerebras: [
    { id: 'gpt-oss-120b', label: 'GPT-OSS 120B' },
    { id: 'qwen-3.8-27b', label: 'Qwen 3.8 27B' },
  ],
};

/** The account's own live list when the CLI gave one (new models appear, retired ones go), else the built-in catalog. */
function useProviderModels(providerId: string, live?: readonly { readonly id: string; readonly label: string }[]): readonly { readonly id: string; readonly label: string }[] {
  return useMemo(() => {
    const builtIn = PROVIDER_MODELS[providerId] ?? [];
    const rows = live?.length ? [...builtIn.filter((m) => m.id === 'auto'), ...live] : builtIn;
    if (!['claude-code', 'codex', 'gemini-cli'].includes(providerId)) return rows;
    return [...rows.filter(m => m.id !== 'default'), { id: 'default', label: 'CLI default' }];
  }, [providerId, live]);
}

const capPlan = (s: string) => (s === 'prolite' ? 'Pro Lite' : s.charAt(0).toUpperCase() + s.slice(1));

function isClaudeOverageModel(id: string, label: string, overageModels?: readonly string[]): boolean {
  if (/\b(?:fable|mythos)\b/i.test(id) || /\b(?:fable|mythos)\b/i.test(label)) return true;
  if (!overageModels?.length) return false;
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const nid = norm(id);
  const nlabel = norm(label);
  return overageModels.some((entry) => {
    const ne = norm(entry);
    return ne.length > 0 && (nid === ne || nlabel === ne || nid.includes(ne));
  });
}

function claudeModelGate(
  model: { readonly id: string; readonly label: string },
  agent: AgentAccount | undefined,
): { readonly disabled?: boolean; readonly faded?: boolean; readonly detail?: string; readonly badge?: string } | null {
  if (!agent?.signedIn || !isClaudeOverageModel(model.id, model.label, agent.overageModels)) return null;
  if (agent.method && /api/i.test(agent.method)) return null;
  const plan = agent.plan?.trim().toLowerCase() ?? '';
  if (!plan || !/^(?:free|pro|plus|starter)$/.test(plan)) return null;
  if (agent.extraUsage === true) return { detail: `Not in ${plan === 'pro' ? 'Pro' : 'your plan'} · uses extra usage`, badge: 'Extra', faded: true };
  return { disabled: true, detail: 'Max plan or extra usage', badge: 'Max' };
}
/** Agents with a fast mode: Claude Code's fastMode, Codex's fast service tier. */
const FAST_PROVIDERS = new Set(['claude-code', 'codex']);
/** Ultracode is effort 'ultra': Claude Code's `--effort ultracode`, Codex's "ultra" reasoning. */
const ULTRACODE_PROVIDERS = new Set(['claude-code', 'codex']);
/** The effort each conversation had before Ultracode went on, so turning it off restores it. */
const effortBeforeUltra = new Map<string, ReasoningEffort | null>();
const WORKING = new Set(['RECEIVED', 'RESOLVING', 'AUTHORITY_EVALUATION', 'EXECUTING', 'VERIFYING']);

function Conversation({
  ctx,
  mode,
  composerDraft,
  railOpen,
  toggleRail,
  paneOpen,
  togglePane,
  openTool,
  openFile,
  showChange,
  conversationId,
  pane,
  split,
  popout,
  hidden,
}: {
  readonly ctx: V4Ctx;
  readonly mode: ModeId;
  readonly composerDraft: { readonly nonce: number; readonly text: string } | null;
  readonly railOpen: boolean;
  readonly toggleRail: () => void;
  readonly paneOpen: boolean;
  readonly togglePane: () => void;
  readonly openTool?: (tool: ToolId) => void;
  readonly openFile: (path: string, line?: number) => void;
  readonly showChange: (checkpointId: string) => void;
  /** The conversation this pane shows; defaults to the active one. */
  readonly conversationId?: string;
  /** Set when Work shows more than one chat pane. */
  readonly pane?: PaneControls;
  /** Opens a new conversation in a pane beside this one. */
  readonly split?: () => void;
  /** Shown alone in its own window: no list, panes or side pane, and never falls back to another conversation. */
  readonly popout?: boolean;
  readonly hidden?: boolean;
}) {
  const { client, snap } = ctx;
  const id = conversationId ?? snap.activeConversationId;
  const thread = snap.conversations.find((c) => c.conversationId === id) ?? (popout ? undefined : snap.conversations[0]);
  const popOut = !popout && thread ? islxDesktop()?.popoutConversation : undefined;
  const filesId = useId();
  const threadRef = useRef<HTMLDivElement>(null);
  const turns = thread?.turns ?? [];
  const firstShown = useRecentFirst(id, turns.length);
  const activeProvider = thread?.providerId ?? snap.activeModelConfig.providerId;
  const inviting = !turns.length && !thread?.archivedAt && (activeProvider === 'skimmer' || activeProvider === 'bloody-skimmer');
  const invitingBloody = activeProvider === 'bloody-skimmer';
  const queue = thread?.pendingQueue ?? [];
  const [filesOpen, setFilesOpen] = useState(false);
  const [xrayOpen, setXrayOpen] = useState(false);
  const [lockOpen, setLockOpen] = useState(false);
  const [changingArchive, setChangingArchive] = useState(false);
  const lastTurn = turns[turns.length - 1];
  const lastText = lastTurn?.assistantText;
  const lastSteps = lastTurn?.steps;

  // Follow the stream until the reader scrolls up; a pill brings them back (useStreamScroll).
  const live = useStreamScroll(threadRef, [turns.length, lastText, lastSteps, lastTurn?.completedAt, queue.length], thread?.conversationId, firstShown);

  const modeTitle = MODES.find((m) => m.id === mode)?.title ?? 'Workspace';
  const showFile = useLatest(openFile);
  const showTool = useLatest((tool: ToolId) => openTool?.(tool));
  // Closing a pane must not pull focus into it first.
  const focusPane = pane && ((e: { readonly target: EventTarget }) => {
    if (!(e.target as Element).closest('[data-testid="close-pane"]')) pane.onFocus();
  });
  const files = useMemo(
    () => (filesOpen && thread ? conversationFiles(thread) : new Map<string, string | null>()),
    [filesOpen, thread],
  );
  const repoFilesSet = useMemo(() => new Set(snap.repoFiles), [snap.repoFiles]);
  const canArchive = !thread || !threadBusy(thread);
  const suggestion = !popout && thread && !thread.archivedAt && canArchive &&
    thread.conversationId === snap.activeConversationId && projectOf(thread, snap.project.repoPath) === snap.project.repoPath
    ? turns.findLast((turn) => turn.functionSuggestion && turn.functionSuggestionRef && !turn.error && turn.checkpoint?.status !== 'ROLLED_BACK')
    : undefined;
  const setArchived = async (archived: boolean) => {
    if (!thread) return;
    setChangingArchive(true);
    try {
      await client.setConversationArchived(thread.conversationId, archived);
      ctx.toast(archived ? 'Conversation archived.' : 'Conversation restored.');
    } catch (error) {
      ctx.toast(errText(error));
    } finally {
      setChangingArchive(false);
    }
  };

  return (
    <section
      className={`conversation${inviting ? ' is-inviting' : ''}${pane ? ` in-pane${pane.focused ? ' focused' : ''}${pane.dropTarget ? ' drop-target' : ''}` : ''}`}
      aria-label="Workspace conversation"
      hidden={hidden}
      onPointerDownCapture={focusPane}
      onFocusCapture={focusPane}
      {...pane?.dropProps}
    >
      <div className="work-title">
        {!popout && (!pane || pane.first) ? (
          <button type="button" className={`icon-btn ${railOpen ? 'active' : ''}`} title={railOpen ? 'Hide conversations' : 'Show conversations'} aria-label="Toggle conversation list" aria-pressed={railOpen} onClick={toggleRail}>
            <PanelLeft size={16} aria-hidden="true" />
          </button>
        ) : null}
        <div
          className={`stretch${pane ? ' pane-grip' : ''}`}
          draggable={pane ? true : undefined}
          title={pane ? 'Drag onto another pane to swap places' : undefined}
          onDragStart={pane && thread ? (e) => startConversationDrag(e, thread.conversationId) : undefined}
        >
          <strong title={thread?.title || snap.project.name}>{thread?.title || snap.project.name}</strong>
          {thread?.archivedAt || queue.length ? <small>{thread?.archivedAt ? 'Archived' : `${queue.length} queued`}</small> : null}
        </div>
        <XrayChip thread={thread} open={xrayOpen} onToggle={() => setXrayOpen((o) => !o)} />
        {/* A set scope lock stays in sight; otherwise the lock lives in the menu with the other rarely used actions. */}
        {thread && lockSummary(thread.locks) ? <LockButton thread={thread} open={lockOpen} onToggle={() => setLockOpen((o) => !o)} /> : null}
        {railOpen || pane || popout ? null : (
          <button type="button" className="icon-btn" title="New conversation" aria-label="New conversation" onClick={() => void newThread(client).catch((error) => ctx.toast(errText(error)))}>
            <Icon name="plus" />
          </button>
        )}
        <ThreadMenu>
          {openTool ? <>
            <button type="button" role="menuitem" onClick={() => openTool('browser')}><Globe size={15} /> Open browser</button>
            <button type="button" role="menuitem" onClick={() => openTool('terminal')}><Terminal size={15} /> Open terminal <kbd>⌘J</kbd></button>
            <button type="button" role="menuitem" data-testid="open-memory" onClick={() => ctx.modal({ kind: 'memory' })}><Brain size={15} /> Project memory…</button>
            <button type="button" role="menuitem" data-testid="open-source-control" onClick={() => ctx.modal({ kind: 'source-control' })}><GitBranch size={15} /> Source control… <kbd>⌃⇧G</kbd></button>
            <button type="button" role="menuitem" data-testid="open-pull-request" onClick={() => ctx.modal({ kind: 'pull-request' })}><GitPullRequest size={15} /> Pull request…</button>
            <hr />
          </> : null}
          {thread ? <>
            <button type="button" role="menuitem" aria-controls={filesId} onClick={() => setFilesOpen((open) => !open)}>
              <Icon name="paperclip" /> {filesOpen ? 'Hide conversation files' : 'Conversation files'}
            </button>
            <button type="button" role="menuitem" aria-controls="v4-scope-lock" onClick={() => setLockOpen((o) => !o)}>
              <Icon name="lock" /> Scope lock
            </button>
            <button type="button" role="menuitem" onClick={() => void navigator.clipboard.writeText(conversationMarkdown(thread, providerLabel)).then(() => ctx.toast('Conversation copied.'), () => ctx.toast('Could not copy the conversation.'))}>
              <Icon name="copy" /> Copy conversation
            </button>
            <button
              type="button"
              role="menuitem"
              title={thread.archivedAt || canArchive ? undefined : 'Finish or cancel pending work before archiving'}
              disabled={changingArchive || (!thread.archivedAt && !canArchive)}
              onClick={() => void setArchived(!thread.archivedAt)}
            >{thread.archivedAt ? <ArchiveRestore size={14} /> : <Archive size={14} />} {thread.archivedAt ? 'Restore conversation' : 'Archive conversation'}</button>
          </> : null}
          {split && (!pane || pane.count < MAX_PANES) ? (
            <button type="button" role="menuitem" data-testid="split-pane" onClick={split}><Icon name="layout" /> Split view <kbd>⌘\</kbd></button>
          ) : null}
          {popOut && thread ? (
            <button type="button" role="menuitem" data-testid="popout-conversation" onClick={() => void popOut(thread.conversationId).catch((error) => ctx.toast(errText(error)))}>
              <Icon name="external" /> Open in new window
            </button>
          ) : null}
        </ThreadMenu>
        {pane ? (
          <button type="button" className="icon-btn" title="Close this pane (the conversation stays in the list)" aria-label="Close pane" data-testid="close-pane" onClick={pane.onClose}>
            <Icon name="x" />
          </button>
        ) : null}
        {popout ? null : <button
          type="button"
          className={`icon-btn v4-pane-toggle ${paneOpen ? 'active' : ''}`}
          title={paneOpen ? 'Hide the side pane' : 'Show the side pane'}
          aria-label="Toggle side pane"
          aria-pressed={paneOpen}
          data-testid="pane-toggle"
          onClick={togglePane}
        >
          <Icon name="sidebar" />
        </button>}
      </div>
      {lockOpen && thread ? <LockPanel client={client} thread={thread} files={snap.repoFiles} repoPath={snap.project.repoPath} isGitRepo={(snap.project as { isGitRepo?: boolean }).isGitRepo} toast={ctx.toast} /> : null}
      {xrayOpen && thread ? (
        <XrayPanel
          thread={thread}
          providerLabel={providerLabel}
          onFresh={popout || pane ? undefined : () => void newThread(client).then(() => setXrayOpen(false)).catch((error) => ctx.toast(errText(error)))}
        />
      ) : null}
      {thread ? <section id={filesId} className="v4-conversation-files" aria-label="Conversation files" hidden={!filesOpen}>
        <div className="v4-conversation-files-head">
          <strong>Conversation files <span>{files.size}</span></strong>
          <button type="button" className="v4-link" onClick={() => {
            const stem = thread.title.replace(/[^a-z0-9_-]+/gi, '-').replace(/^-|-$/g, '').slice(0, 64) || 'conversation';
            downloadText(`${stem}.json`, conversationTranscript(thread));
          }}><Icon name="download" /> Export transcript</button>
        </div>
        {files.size ? <ul>{[...files].map(([path, checkpointId]) => (
          <li key={path}>
            <button type="button" className="v4-link v4-conversation-file" onClick={() => openFile(path)} title={path}>
              <Icon name="file" /><span>{path}</span>
            </button>
            {checkpointId ? <button type="button" className="v4-link" aria-label={`Review changes to ${path}`} onClick={() => showChange(checkpointId)}>
              <Icon name="git" /> Review
            </button> : null}
          </li>
        ))}</ul> : <p>Files referenced or changed in this conversation will appear here.</p>}
      </section> : null}
      <TurnEnd thread={thread} />
      <div className="thread" ref={threadRef}>
        {turns.length === 0 && !thread?.archivedAt ? (
          <div className="thread-welcome">
            {inviting ? (
              <div className={`skimmer-hero${invitingBloody ? ' is-bloody' : ''}`} role="img" aria-label={invitingBloody ? 'Bloody SKIM1.0' : 'Agent SKIM1.0'}>
                <Skimmer variant={invitingBloody ? 'bloody' : 'default'} mood="idle" />
              </div>
            ) : (
              <span className="assistant-avatar">
                <ProviderMark providerId={thread?.providerId ?? snap.activeModelConfig.providerId} />
              </span>
            )}
            <h2>What are we building?</h2>
          </div>
        ) : (
          <div className="thread-date">
            {new Date(thread?.createdAt ?? Date.now()).toLocaleDateString([], { month: 'long', day: 'numeric' })}
          </div>
        )}
        {turns.map((t, i) => i < firstShown ? null : (
          <TurnView
            key={t.turnId}
            ctx={ctx}
            turn={t}
            thread={thread!}
            repoFiles={repoFilesSet}
            openFile={showFile}
            showChange={showChange}
            continuation={turns[i - 1]?.prompt === t.prompt && t.steps.some(step => step.label.startsWith('Plan change('))}
            handedOff={t.lifecycleState === 'FAILED' && !t.assistantText.trim() && turns[i + 1]?.prompt === t.prompt && turns[i + 1]!.steps.some(step => step.label.startsWith('Plan change('))}
            latest={i === turns.length - 1}
            reply={turns[i + 1]?.prompt}
            suggest={t === suggestion}
          />
        ))}
        {queue.map((q, i) => (
          <div key={q.queueId} className="message message-user queued" data-testid="queued-message">
            <div className="bubble user" title={clock(q.queuedAt)}>
              <div>{q.prompt}</div>
              <div className="queued-foot">
                <span>{i === 0 ? 'Queued · sends when this turn ends' : `Queued · ${i + 1} in line`}</span>
                <button
                  type="button"
                  className="v4-link"
                  title="Stop the running turn and send this now"
                  onClick={() => void client.steerActiveSession('unqueue', '', q.queueId, thread?.conversationId).then(() => client.steerActiveSession('interrupt', q.prompt, '', thread?.conversationId))}
                >
                  Send now
                </button>
                <button type="button" className="v4-link" onClick={() => void client.steerActiveSession('unqueue', '', q.queueId, thread?.conversationId)}>
                  Remove
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {live.away && (turns.length || queue.length) ? (
        // Outside the scroll box, so the pill never adds scroll height of its own. An empty thread has nothing to jump to.
        <div className="v4-jump-anchor">
          <button type="button" className="v4-jump-live" onClick={live.jump}>
            <Icon name="down" /> {thread && threadBusy(thread) ? 'Jump to live output' : 'Jump to latest'}{live.unread ? ` · ${live.unread} new ${live.unread === 1 ? 'line' : 'lines'}` : ''}
          </button>
        </div>
      ) : null}
      {thread?.archivedAt ? (
        <div className="v4-archived-footer">
          <Archive size={15} /> Archived conversation
          <button type="button" className="v4-link" disabled={changingArchive} onClick={() => void setArchived(false)}>Restore</button>
        </div>
      ) : <ThreadComposer ctx={ctx} thread={thread} modeTitle={modeTitle} composerDraft={composerDraft} openFile={showFile} openTool={openTool && showTool} popout={popout} />}
    </section>
  );
}

// Native popovers escape the scroll and clipping boundaries of narrow split panes.
function ThreadMenu({ children }: { readonly children: ReactNode }) {
  const id = useId();
  return (
    <>
      <button type="button" className="icon-btn" title="Conversation actions" aria-label="Conversation actions" aria-haspopup="menu" data-testid="thread-menu" popoverTarget={id}>
        <Icon name="dots" />
      </button>
      <div className="conversation-actions" id={id} role="menu" popover="auto"
        onClick={(e) => { if ((e.target as Element).closest('button')) e.currentTarget.hidePopover(); }}>
        {children}
      </div>
    </>
  );
}

/** The thread's provider mark stays still beside a finished reply. */
function ProviderMark({ providerId, working = false }: { readonly providerId: string; /** Thinking: the mark moves in its own way while light runs along its outline. */ readonly working?: boolean }) {
  if (providerId === 'skimmer') {
    if (!working) return <span className="provider-mark skimmer-mark" role="img" aria-label="Agent SKIM1.0"><Skimmer face still mood="idle" /></span>;
    return (
      <span className="provider-mark skimmer-mark" data-thinking role="img" aria-label="Agent SKIM1.0">
        <Skimmer face mood="working" />
      </span>
    );
  }
  if (providerId === 'bloody-skimmer') {
    return (
      <span className="provider-mark skimmer-mark bloody-skimmer-mark" data-thinking={working || undefined} role="img" aria-label="Bloody SKIM1.0">
        <Skimmer variant="bloody" face still={!working} mood={working ? 'working' : 'idle'} />
      </span>
    );
  }
  const logo = PROVIDER_LOGOS[providerId];
  if (!logo) return <span className="provider-mark is-letter" role="img" aria-label={providerLabel(providerId)}>{providerLabel(providerId).charAt(0)}</span>;
  const paths = logo.paths.map((d) => <path key={d.slice(0, 24)} d={d} />);
  if (!working) return <svg className="provider-mark" data-provider={providerId} viewBox="0 0 24 24" fill={logo.color} fillRule="evenodd" role="img" aria-label={providerLabel(providerId)}>{paths}</svg>;
  // Boxes, not shapes inside one drawing: only those move without asking the page to paint again every frame.
  return (
    <span className="provider-mark" data-provider={providerId} data-thinking role="img" aria-label={providerLabel(providerId)}>
      <span className="mark-body">
        <svg className="mark-shape" viewBox="0 0 24 24" fill={logo.color} fillRule="evenodd" aria-hidden="true">{paths}</svg>
        <span className="mark-light" aria-hidden="true"><span className="mark-trace"><svg viewBox="0 0 24 24">{paths}</svg></span></span>
      </span>
    </span>
  );
}

export const Prose = memo(function Prose({
  text,
  files,
  openFile,
  ctx,
  streaming = false,
  showChanges,
  conversationId,
  reply,
}: {
  readonly text: string;
  readonly files: ReadonlySet<string>;
  readonly openFile: (p: string) => void;
  readonly ctx?: V4Ctx;
  readonly streaming?: boolean;
  readonly showChanges?: () => void;
  readonly conversationId?: string;
  /** The user's next message, which answers any question this reply asked. */
  readonly reply?: string;
}) {
  const blocks = useMemo(() => splitFences(text), [text]);
  return (
    <>
      {blocks.map((b, i) =>
        b.kind === 'code' ? (
          WIDGET_FENCES.has(b.lang) && ctx ? (
            <ChatWidget key={`w${i}`} raw={b.body} streaming={streaming && b.open} ctx={ctx} openFile={openFile} showChanges={showChanges}
              conversationId={conversationId} reply={reply} inline={(t) => inlineMarkdown(t, files, openFile)} />
          ) : (
            <CodeBlock key={i} code={b.body.replace(/\n$/, '')} lang={b.lang} />
          )
        ) : (
          b.body.split(BLANK_LINES).map((text, k, all) => (
            <Markdown key={`${i}:${k}`} text={text} files={files} openFile={openFile} streaming={streaming && i === blocks.length - 1 && k === all.length - 1} />
          ))
        ),
      )}
    </>
  );
}, (prev, next) =>
  prev.text === next.text &&
  prev.files === next.files &&
  prev.streaming === next.streaming &&
  prev.conversationId === next.conversationId &&
  prev.reply === next.reply &&
  prev.openFile === next.openFile);

/** A blank line ends whatever came before it, so each part between them stands alone. */
const BLANK_LINES = /\n(?:[^\S\n]*\n)+/;

/** One part of a reply. A finished one is never read again while the rest is still being written. */
const Markdown = memo(function Markdown({ text, files, openFile, streaming }: {
  readonly text: string;
  readonly files: ReadonlySet<string>;
  readonly openFile: (p: string) => void;
  readonly streaming: boolean;
}) {
  return <>{markdownBlocks(text, 'm', files, openFile, streaming)}</>;
});

/** A code block in a reply, with a copy button for commands the user is asked to run. */
const CodeBlock = memo(function CodeBlock({ code, lang }: { readonly code: string; readonly lang?: string }) {
  return (
    <div className="v4-code-wrap">
      <pre className="v4-code" data-lang={lang || undefined}>{lang === 'diff' ? code.split(/(?<=\n)/).map((line, i) => {
        const kind = /^(\+(?!\+\+ )|-(?!-- ))/.exec(line)?.[0];
        return kind ? <span key={i} className={kind === '+' ? 'add' : 'del'}>{line}</span> : line;
      }) : codeTokens(code, lang).map((t, i) => (t.kind ? <span key={i} className={`syn-${t.kind}`}>{t.text}</span> : t.text))}</pre>
      <CopyButton className="v4-code-copy" label="Copy code" text={() => code} />
    </div>
  );
});

const MD_LIST = /^\s*(?:[-*+]|\d+[.)])\s+/;
const MD_HEAD = /^#{1,6}\s+(.+?)\s*#*$/;

/** The markdown agents write: headings, lists, tables, bold, links. Text nodes only, never HTML. */
export function markdownBlocks(body: string, key: string, files: ReadonlySet<string>, openFile: (p: string) => void, streaming = false): ReactNode[] {
  const nodes: ReactNode[] = [];
  let lines: string[] = [];
  let items: string[] = [];
  let ordered = false;
  let start = 1;
  const flushText = () => {
    if (lines.length) nodes.push(<p key={`${key}:${nodes.length}`}>{inlineMarkdown(lines.join('\n'), files, openFile)}</p>);
    lines = [];
  };
  const flushList = () => {
    const List = ordered ? 'ol' : 'ul';
    if (items.length)
      nodes.push(
        <List key={`${key}:${nodes.length}`} className="v4-md-list" start={ordered && start !== 1 ? start : undefined}>
          {items.map((it, k) => (
            <li key={k}>{inlineMarkdown(it, files, openFile)}</li>
          ))}
        </List>,
      );
    items = [];
  };
  const source = body.split('\n');
  for (let at = 0; at < source.length; at++) {
    const line = source[at]!;
    const head = line.match(MD_HEAD);
    const grid = markdownTable(source, at);
    if (grid) {
      flushText();
      flushList();
      nodes.push(<ChatTable key={`${key}:${nodes.length}`} table={grid.table} live={streaming && grid.next >= source.length} inline={(t) => inlineMarkdown(t, files, openFile)} />);
      at = grid.next - 1;
    } else if (!line.trim()) {
      flushText();
      flushList();
    } else if (head) {
      flushText();
      flushList();
      nodes.push(<p key={`${key}:${nodes.length}`} className="v4-md-h">{inlineMarkdown(head[1]!, files, openFile)}</p>);
    } else if (MD_LIST.test(line)) {
      flushText();
      if (!items.length) { start = parseInt(line, 10); ordered = !Number.isNaN(start); }
      items.push(line.replace(MD_LIST, ''));
    } else if (items.length && /^\s{2,}\S/.test(line)) {
      items[items.length - 1] += ` ${line.trim()}`;
    } else {
      flushList();
      lines.push(line);
    }
  }
  flushText();
  flushList();
  return nodes;
}

function inlineMarkdown(text: string, files: ReadonlySet<string>, openFile: (p: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^\s)]+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const idx = m.index ?? 0;
    out.push(<Fragment key={`t${last}`}>{withPills(text.slice(last, idx), files, openFile)}</Fragment>);
    out.push(
      m[1] !== undefined ? (
        <strong key={`b${idx}`}>{withPills(m[1], files, openFile)}</strong>
      ) : m[3] !== undefined && !/^https?:\/\//.test(m[3]) ? (
        // Agents link files by local path ([`math.mjs`](/abs/math.mjs:2)): show the label, which becomes a file pill.
        <Fragment key={`l${idx}`}>{withPills(m[2]!, files, openFile)}</Fragment>
      ) : (
        <a key={`a${idx}`} href={m[3] ?? m[4]} target="_blank" rel="noreferrer" title={m[3] ?? m[4]}>
          {m[2] ?? m[4]}
        </a>
      ),
    );
    last = idx + m[0].length;
  }
  out.push(<Fragment key={`t${last}`}>{withPills(text.slice(last), files, openFile)}</Fragment>);
  return out;
}

function withPills(text: string, files: ReadonlySet<string>, openFile: (p: string) => void): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /`([^`\n]+)`|@?([\w./-]+\.[a-zA-Z0-9]{1,6})\b/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const candidate = (m[1] ?? m[2] ?? '').replace(/^@/, '');
    const idx = m.index ?? 0;
    if (files.has(candidate)) {
      out.push(text.slice(last, idx));
      out.push(
        <button key={idx} type="button" className="v4-file-pill" onClick={() => openFile(candidate)} title={`Open ${candidate}`}>
          <Icon name="file" />
          {candidate.split('/').pop()}
        </button>,
      );
      last = idx + m[0].length;
    } else if (m[1]) {
      out.push(text.slice(last, idx));
      out.push(<code key={idx}>{m[1]}</code>);
      last = idx + m[0].length;
    }
  }
  out.push(text.slice(last));
  return out;
}

function RetryActions({ ctx, thread, turn, provider }: {
  ctx: V4Ctx; thread: ConversationThread; turn: ConversationTurn; provider: string;
}) {
  const [retrying, setRetrying] = useState<string | null>(null);
  const { models, profiles, refresh } = usePickerModels();
  useEffect(() => { refresh(true); }, [refresh, turn.turnId]);
  const choices = [
    ...retryLogins(thread, profiles).map(a => ({ providerId: a.provider, id: a.id, label: a.label, pin: true })),
    ...retryProviders(thread, models).map(p => ({ ...p, pin: false })),
  ];
  return (
    <div className="limit-switch" data-testid="limit-switch">
      <span id={`retry-warning-${turn.turnId}`}>Retry switches this chat and shares your prompt and recent history. Cloud receives only your prompt. Local chat and single-turn models may lack editing tools. API charges may apply.</span>
      {choices.map(({ providerId, id, label, pin }) => (
        <button
          key={id}
          type="button"
          className="btn small"
          disabled={retrying !== null}
          aria-describedby={`retry-warning-${turn.turnId}`}
          onClick={async () => {
            setRetrying(id);
            try {
              await retryOnProvider(ctx.client, thread, id, models, profiles);
            } catch (err) {
              ctx.toast(errText(err));
            } finally {
              setRetrying(null);
            }
          }}
        >
          <ProviderMark providerId={providerId} /> {retrying === id ? 'Retrying with' : pin ? 'Retry and pin' : 'Retry with'} {label}
        </button>
      ))}
      {failoverReason(turn.error) === 'limit' && MULTI_LOGIN.has(provider) && islxDesktop() ? (
        <button type="button" className="btn small" data-testid="limit-sign-in" disabled={retrying !== null} onClick={() => void signInAnother(ctx, provider)}>
          <ProviderMark providerId={provider} /> Sign in to another {providerLabel(provider)} account
        </button>
      ) : null}
    </div>
  );
}

const TurnView = memo(function TurnView({
  ctx,
  turn,
  thread,
  repoFiles,
  openFile,
  showChange,
  latest = false,
  reply,
  continuation = false,
  handedOff = false,
  suggest = false,
}: {
  readonly ctx: V4Ctx;
  readonly turn: ConversationTurn;
  readonly thread: ConversationThread;
  readonly repoFiles: ReadonlySet<string>;
  readonly openFile: (p: string, line?: number) => void;
  readonly showChange: (id: string) => void;
  readonly latest?: boolean;
  /** The user's next message in this chat. */
  readonly reply?: string;
  readonly continuation?: boolean;
  /** True when this turn hit a usage limit and the very next turn seamlessly took over with the same prompt. */
  readonly handedOff?: boolean;
  readonly suggest?: boolean;
}) {
  const { client, snap } = ctx;
  const files = repoFiles;
  const isLiveWorking = WORKING.has(turn.lifecycleState) && !turn.completedAt;
  const approval = turn.approvalId ? snap.pendingApprovals.find((a) => a.approvalId === turn.approvalId) : undefined;
  const ckpt = turn.checkpoint;
  const [verify, setVerify] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const local = turn.localOnly || isLocalFunctionPrompt(turn.prompt, snap.capabilities);
  const callerLookup = local && localCheckId(turn.prompt) === 'ts-callers';
  const provider = turn.providerId ?? (callerLookup ? 'local-intelligent' : thread.providerId);
  const providers = latest && !local ? retryProviders(thread) : [];

  const route = turn.capital?.label ?? (turn.executionPath ? turn.executionPath.replace(/_/g, ' ').toLowerCase() : null);
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const toggle = useCallback(() => setExpanded(value => !value), []);
  const activity = useMemo(() => turn.steps.filter(s => s.kind !== 'route' && !s.todos), [turn.steps]);
  const segments = useMemo(() => foldNarration(segmentTurn(turn.assistantText, activity)), [turn.assistantText, activity]);
  const lastSteps = segments.findLastIndex((seg) => seg.kind === 'steps');
  const offer = useMemo(() => (latest && turn.completedAt && !turn.error && !turn.inspection ? offerChoices(turn.assistantText) : null),
    [latest, turn.completedAt, turn.error, turn.inspection, turn.assistantText]);
  const skimmer = provider === 'skimmer' || provider === 'bloody-skimmer';
  const bloody = provider === 'bloody-skimmer';
  const working = isLiveWorking && !approval && !turn.clarification && !turn.error;
  // Scope is already listed as clickable file chips. Keep raw failures and output inspectable.
  const transcript = expanded ? segments.flatMap(seg => seg.kind === 'steps' ? seg.steps : [])
    .filter(step => !skimmer || !step.ok || step.output || !/^Skimmer · Files\(.+\)$/.test(step.label)) : [];
  const plan = useMemo(() => latestPlan(turn.steps), [turn.steps]);
  // A turn that changed files ends in one line that opens to files, checks and receipt. Otherwise checks and receipt stand alone.
  const card = Boolean(ckpt && ckpt.affectedFiles.length > 0);
  const lesson = ckpt?.status === 'ROLLED_BACK' ? undefined : turn.repairLesson;
  const proof = <ProofStrip steps={turn.steps} openFile={openFile} turnId={turn.turnId} root={ctx.snap.project.repoPath} latest={latest} files={!card} openVibe={() => ctx.go('vibecheck')} />;
  // While an agent works, its one line sits where the reply is growing. Skim shows its own steps there, so its line stays on top.
  const atEnd = working && !skimmer;
  const activityLine = turn.inspection ? null : (
    <TurnActivity steps={activity} working={working} stopped={turn.lifecycleState === 'CANCELLED'}
      writing={Boolean(turn.assistantText) && segments.at(-1)?.kind === 'text'}
      expanded={expanded} panelId={panelId} toggle={toggle} since={turn.createdAt} />
  );
  const activityPanel = (
    <div className="activity-panel" id={panelId} hidden={!expanded}>
      {expanded && <>
        <StepList steps={transcript} working={working} flat />
        {turn.completedAt && turn.totalWallMs > 0 && <small>Elapsed {formatSubSecond(turn.totalWallMs)}</small>}
      </>}
    </div>
  );
  const savedLink = suggest ? <SavedReviewLink ctx={ctx} turn={turn} /> : null;
  const receiptLine =
    turn.completedAt && (turn.receiptId || turn.executionPath) ? (
      <div className="turn-meta">
        <details className="turn-receipt">
          <summary title={provider === 'skimmer' ? 'Execution receipt' : (route ?? 'Execution receipt')}>
            <Icon name="shield" />
            {turn.inspection ? 'Checked locally' : ASSURANCE_CLASS_LABELS[turn.assuranceClass] ?? turn.assuranceClass}
            {lesson && <span> · {lesson.status === 'promoted' ? 'Repair learned' :
              lesson.status === 'reproduced' ? 'Repair reused' : 'Repair suggested'}</span>}
            <ChevronRight className="step-chevron" size={13} aria-hidden="true" />
          </summary>
          <div className="turn-usage">
            <span>{turn.totalWallMs < 1000 ? `${turn.totalWallMs.toFixed(1)} ms` : `${(turn.totalWallMs / 1000).toFixed(1)} s`}</span>
            <TurnUsage turn={turn} />
            {turn.inspection && <span>0 model tokens · TypeScript</span>}
            {lesson && <span>
              SkimpCode verified {lesson.tests} examples
              {lesson.status === 'promoted'
                ? ` · ${lesson.failedBefore} failed before repair`
                : <span title={lesson.sourceReceipt}> · source receipt {short(lesson.sourceReceipt, 10)}</span>}
            </span>}
            {turn.receiptHash ? <span className="mono">· receipt {short(turn.receiptHash, 6)}</span> : null}
            {turn.receiptId || turn.receipt ? (
              <button
                type="button"
                className="v4-link"
                data-testid="receipt-verify-result"
                onClick={() =>
                  void client.verifyExecutionReceipt(turn.receipt, turn.receiptId).then((r) => setVerify(r.valid ? 'Signature valid' : `Invalid: ${r.reason ?? r.code}`))
                }
              >
                {verify ?? (turn.receiptVerified ? 'Signed' : 'Check signature')}
              </button>
            ) : null}
          </div>
        </details>
        <TurnBenefit turn={turn} />
        {card ? null : savedLink}
      </div>
    ) : null;

  // Seamless failover: when a usage limit silently handed off to the next turn, render only the user bubble
  // here so the backup agent's reply immediately follows as one uninterrupted exchange.
  if (handedOff) {
    return continuation ? null : (
      <div className="message message-user" data-role="user">
        <CopyButton className="v4-prompt-copy" label="Copy prompt" text={() => turn.prompt} />
        <div className="bubble user" title={clock(turn.createdAt)}>
          <div>{withPills(turn.prompt, files, openFile)}</div>
        </div>
      </div>
    );
  }

  return (
    <>
      {!continuation && <div className="message message-user" data-role="user">
        <CopyButton className="v4-prompt-copy" label="Copy prompt" text={() => turn.prompt} />
        <div className="bubble user" title={clock(turn.createdAt)}>
          <div>{withPills(turn.prompt, files, openFile)}</div>
        </div>
      </div>}
      <div className="message message-assistant" data-role="assistant" data-skimmer={skimmer || undefined} data-bloody={bloody || undefined} data-working={working || undefined}>
        <div className="message-head">
          <span className="assistant-avatar" style={working ? { '--mark': PROVIDER_LOGOS[provider]?.color } as CSSProperties : undefined}>
            <ProviderMark providerId={provider} working={working} />
          </span>
          <strong>{providerLabel(provider)}</strong>
          {atEnd ? null : activityLine}
          {turn.completedAt ? <small>{clock(turn.completedAt)}</small> : null}
          {turn.completedAt && turn.assistantText.trim() ? (
            <CopyButton className="v4-reply-copy" label="Copy reply" text={() => turn.assistantText.trim()} />
          ) : null}
        </div>
        <div className="bubble">
          {skimmer && <SkimmerPulseStrip steps={turn.steps} working={working} openFile={openFile} bloody={bloody} since={turn.createdAt} />}
          {atEnd ? null : activityPanel}
          <PlanChangeLine turn={turn} />
          {plan ? <PlanChecklist items={plan} working={isLiveWorking} /> : null}
          {turn.inspection ? <InspectionAnswer inspection={turn.inspection} openFile={openFile} /> : segments.map((seg, i) =>
            seg.kind === 'steps' ? (
              // Everyone else's steps stay in the panel and the live lines below.
              skimmer && !expanded ? <SkimWork key={seg.key} steps={seg.steps} working={working && i === lastSteps} bloody={bloody} /> : null
            ) : (
              <div key={seg.key} className="reply-prose">
                <Prose
                  text={seg.text}
                  files={files}
                  openFile={openFile}
                  ctx={ctx}
                  streaming={isLiveWorking && i === segments.length - 1}
                  conversationId={thread.conversationId}
                  reply={reply}
                  showChanges={() => {
                    const c = turn.checkpoint;
                    if (c) showChange(c.checkpointId);
                  }}
                />
              </div>
            ),
          )}
          {atEnd ? <div className="live-line">{activityLine}{activityPanel}</div> : null}
          {offer ? <ChatWidget raw={offer} streaming={false} ctx={ctx} conversationId={thread.conversationId} /> : null}
          {!isLiveWorking && !card ? proof : null}
          {turn.error ? <div className="turn-error" role="alert"><Icon name="warning" /><span>{errText(turn.error)}</span></div> : null}
          {latest && turn.error ? <TakeoverNotice ctx={ctx} conversationId={thread.conversationId} turnId={turn.turnId} /> : null}
          {providers.length > 0 ? (
            <RetryActions ctx={ctx} thread={thread} turn={turn} provider={provider} />
          ) : latest && canTryAgain(thread) ? (
            <div className="limit-switch" data-testid="try-again">
              <button type="button" className="btn small" onClick={() => void tryAgain(client, thread).catch((err) => ctx.toast(errText(err), 'error'))}>Try again</button>
              <button type="button" className="btn small" onClick={() => ctx.draft(turn.prompt)}>Edit and send</button>
            </div>
          ) : null}

          {turn.clarification && local && !callerLookup && <p>{turn.clarification.question} Supply the inputs in Abilities.</p>}
          {turn.clarification && !local ? (
            <div className="receipt v4-clarify">
              <div className="title">{turn.clarification.question}</div>
              {turn.clarification.missingFields.length > 0 ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const pairs = turn.clarification!.missingFields.map((f) => {
                      const v = (answers[f] ?? '').trim();
                      return `${f}=${/\s/.test(v) ? JSON.stringify(v) : v}`;
                    });
                    void client.sendMessage({ prompt: `${turn.prompt.trim()} ${pairs.join(' ')}`, conversationId: thread.conversationId });
                  }}
                >
                  {turn.clarification.missingFields.map((f) => (
                    <label key={f} className="v4-field">
                      <span>{f}</span>
                      <input value={answers[f] ?? ''} onChange={(e) => setAnswers((a) => ({ ...a, [f]: e.target.value }))} />
                    </label>
                  ))}
                  <button type="submit" className="btn small primary">
                    Continue
                  </button>
                </form>
              ) : (
                <div className="row wrap" style={{ marginTop: 8 }}>
                  {turn.clarification.suggestedReplies.map((r) => (
                    <button key={r} type="button" className="btn small" onClick={() => void client.sendMessage({ prompt: r, conversationId: thread.conversationId })}>
                      {r}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {approval ? <ApprovalCard ctx={ctx} approvalId={approval.approvalId} /> : null}

          {card && ckpt ? (
            <ChangedFiles
              ckpt={ckpt}
              steps={turn.steps}
              turnId={turn.turnId}
              live={isLiveWorking}
              proof={isLiveWorking ? null : proof}
              receipt={receiptLine ?? <span>Checkpoint {short(ckpt.checkpointId, 5)}</span>}
              openFile={openFile}
              review={() => showChange(ckpt.checkpointId)}
              undo={() => void client.executeRollback(ckpt.checkpointId).then((r) => ctx.toast(r.ok ? 'Change undone. Files restored.' : `Undo blocked: ${r.reason ?? 'conflict'}`))}
            />
          ) : null}
          {card && receiptLine && savedLink ? <div className="turn-meta">{savedLink}</div> : null}

          <ScopeGuardNotice guard={turn.scopeGuard} openFile={openFile} />
          <ReviewButton turn={turn} open={reviewOpen} onToggle={() => setReviewOpen((o) => !o)} />
          {reviewOpen && turn.review ? (
            <TurnReview client={client} conversationId={thread.conversationId} turn={turn} openFile={openFile} toast={ctx.toast} />
          ) : null}
          {card ? null : receiptLine}
        </div>
      </div>
    </>
  );
}, (prev, next) =>
  prev.turn === next.turn &&
  prev.latest === next.latest &&
  prev.suggest === next.suggest &&
  prev.repoFiles === next.repoFiles &&
  prev.thread.providerId === next.thread.providerId &&
  prev.thread.conversationId === next.thread.conversationId &&
  prev.ctx.snap.pendingApprovals === next.ctx.snap.pendingApprovals &&
  prev.ctx.snap.capabilities === next.ctx.snap.capabilities);

export function ApprovalCard({ ctx, approvalId }: { readonly ctx: V4Ctx; readonly approvalId: string }) {
  const a = ctx.snap.pendingApprovals.find((x) => x.approvalId === approvalId);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  if (!a) return null;
  const shell = a.operation === 'shell.exec' && a.affectedResource ? parseShellRisk(a.affectedResource) : null;
  // The host offers a session grant only for one plain command, and it covers that command's prefix only.
  const prefix = shell && a.supportsScopedGrant && shell.risk !== 'critical' ? allowPrefixLabel(a.affectedResource!) : null;
  const decide = async (approve: boolean, scope: 'single_use' | 'session_scoped' = 'single_use', keyboard = false) => {
    setBusy(true);
    setProblem('');
    const res = await ctx.client.respondToApproval(a.approvalId, { approve, grantScopeMode: scope, inputSource: keyboard ? 'keyboard' : 'pointer', deliberateFocus: true })
      .catch((error): { ok: boolean; reason?: string } => ({ ok: false, reason: errText(error) }));
    setBusy(false);
    if (!res.ok) setProblem(res.reason ?? 'It was rejected.');
    ctx.toast(res.ok ? (approve ? (scope === 'session_scoped' ? `Approved. "${prefix}" runs without asking for this session.` : 'Approved. Execution resumed.') : 'Denied. Nothing was changed.') : `Not applied: ${res.reason ?? 'rejected'}`);
  };
  return (
    <article
      className="approval v4-approval"
      data-testid="approval-card"
      onKeyDown={(e) => {
        // Enter on the card approves once; Cmd/Ctrl+Shift+Enter allows the prefix. Buttons keep their own Enter.
        if (e.key !== 'Enter' || busy || (e.target as HTMLElement).closest('button, input, textarea')) return;
        const mod = e.metaKey || e.ctrlKey;
        if (mod && e.shiftKey && prefix) { e.preventDefault(); void decide(true, 'session_scoped', true); }
        else if (!mod && !e.shiftKey) { e.preventDefault(); void decide(true, 'single_use', true); }
      }}
      tabIndex={-1}
    >
      <div className="row between">
        <h3>{a.title}</h3>
        <Tag tone={shell?.risk === 'critical' ? 'accent' : 'amber'}>{shell?.risk === 'critical' ? 'High risk' : 'Awaiting review'}</Tag>
      </div>
      <div className="row wrap tiny muted">
        <Icon name="cpu" />
        {a.operation ?? a.capabilityKey}
        <span className="dim">·</span>
        <Tag>{a.requiredScope}</Tag>
      </div>
      {shell ? (
        <ol className="v4-cmd" aria-label="Command, part by part">
          {shell.segments.map((g, i) => (
            <li key={i} className={`v4-cmd-seg risk-${g.risk}`}>
              {g.op ? <span className="v4-cmd-op">{g.op}</span> : null}
              <code>
                <b>{g.binary}</b>
                {g.args.length ? ` ${g.args.join(' ')}` : ''}
              </code>
              {g.reasons.map((r) => (
                <span key={r} className="v4-cmd-why">{r}</span>
              ))}
            </li>
          ))}
        </ol>
      ) : (
        <>
          <p>{a.reason ?? a.behavioralSummary}</p>
          {a.affectedResource ? <div className="mono dim">Target: {a.affectedResource}</div> : null}
        </>
      )}
      {a.taintedOriginWarning ? <p className="amber-text smalltext">{a.taintedOriginWarning}</p> : null}
      {problem ? <p className="v4-approval-problem" role="alert">Not applied: {problem}</p> : null}
      <div className="actions">
        <button type="button" className="btn small" data-testid="approval-approve-btn" disabled={busy} title="Approve once (Enter)" onClick={() => void decide(true)}>
          <Icon name="check" />
          Approve once
        </button>
        {prefix ? (
          <button type="button" className="btn small" disabled={busy} title="Allow this command prefix for the rest of the session (⌘⇧Enter)" onClick={() => void decide(true, 'session_scoped')}>
            Allow <code>{prefix}</code> this session
          </button>
        ) : null}
        <button type="button" className="btn small danger" disabled={busy} onClick={() => void decide(false)}>
          <Icon name="x" />
          Deny
        </button>
      </div>
    </article>
  );
}

/* ---------------- Composer ---------------- */

/** Composer dropdown: same warm-graphite button and popover as the OpenRouter model picker (no native OS menu).
 *  A visually hidden native <select> keeps the value/disabled state for automation and form semantics. */
type EnhancePhase = 'idle' | 'enhancing' | 'enhanced';

interface PromptSlashSkill {
  readonly id: string;
  readonly token: string;
  readonly title: string;
  readonly summary: string;
}

const PROMPT_SLASH_SKILLS: readonly PromptSlashSkill[] = [
  ...EXO_SKILLS.map((s) => ({
    id: s.id,
    token: `/${s.id}`,
    title: s.title,
    summary: s.summary,
  })),
  {
    id: 'callers',
    token: '/callers',
    title: 'Find TypeScript callers',
    summary: 'Search locally by symbol or path, e.g. double or src/price.ts#double',
  },
  {
    id: 'definition', token: '/definition', title: 'Find a definition',
    summary: 'Locate a top-level TypeScript declaration locally',
  },
  {
    id: 'references', token: '/references', title: 'Find references',
    summary: 'Show resolved TypeScript uses, including aliases and callbacks',
  },
  {
    id: 'affected-tests', token: '/affected-tests', title: 'Find related tests',
    summary: 'Find TypeScript tests that directly reference a symbol',
  },
  {
    id: 'deep-research',
    token: '/deep-research',
    title: 'Deep Research',
    summary: 'Trace files, call graphs, and invariants before proposing edits',
  },
  {
    id: 'code-review',
    token: '/code-review',
    title: 'Code Review',
    summary: 'Audit diffs for bugs, edge cases, type safety, and regressions',
  },
  {
    id: 'live-widgets',
    token: '/widgets',
    title: 'Live Widgets',
    summary: 'Render interactive metric, chart, table, and plan widgets inline',
  },
];

/** First row of the "/" menu: opens the panel with every skill, pipeline, reflex and plugin. */
const ABILITIES_ROW: PromptSlashSkill = {
  id: 'abilities', token: '/abilities', title: 'Browse all abilities',
  summary: 'Search and use skills, pipelines, reflexes and plugins',
};

async function enhanceWorkspacePrompt(
  rawPrompt: string,
  context: {
    readonly projectName: string;
    readonly modeTitle: string;
    readonly repoFiles: readonly string[];
  },
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  const trimmed = rawPrompt.trim();
  const existingRefs = Array.from(trimmed.matchAll(/@([^\s]+)/g), (m) => m[1]);
  const words = Array.from(
    new Set(
      trimmed
        .toLowerCase()
        .replace(/[^a-z0-9_./-]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !/^(this|that|with|from|into|make|please|could|would|should|have|what|when|where)$/.test(w)),
    ),
  );

  const matchedFiles =
    existingRefs.length > 0
      ? []
      : context.repoFiles
          .map((file) => {
            const lower = file.toLowerCase();
            const base = lower.split('/').pop() ?? lower;
            let score = 0;
            for (const w of words) {
              if (base.includes(w)) score += 3;
              else if (lower.includes(w)) score += 1;
            }
            return { file, score };
          })
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 2)
          .map((x) => `@${x.file}`);

  const fileClause =
    matchedFiles.length > 0
      ? ` Focus on ${matchedFiles.join(' and ')} in ${context.projectName || 'the active workspace'}.`
      : context.projectName
        ? ` Scope the work to ${context.projectName} (${context.modeTitle} mode).`
        : '';

  const core = /[.?!]$/.test(trimmed) ? trimmed : `${trimmed}.`;

  if (/\b(fix|bug|error|broken|crash|issue|fail|regression|drift)\b/i.test(trimmed)) {
    return `${core}${fileClause} Trace the root cause before editing, apply a minimal type-safe patch that preserves surrounding behavior and existing tests, and verify with typecheck plus concrete edge-case checks.`;
  }
  if (/\b(ui|ux|style|css|design|layout|look|color|button|card|page|widget|animat|modal|popover)\b/i.test(trimmed)) {
    return `${core}${fileClause} Keep the warm-graphite palette, soft rounded corners, keyboard accessibility, and responsive layout intact; include clean loading/empty states and verify there are zero console or TypeScript errors.`;
  }
  if (/\b(refactor|clean|extract|simplify|split|typing|types|perf|optimi[sz]e)\b/i.test(trimmed)) {
    return `${core}${fileClause} Preserve external API contracts and runtime behavior, tighten TypeScript types without unsafe casts, and confirm all downstream callers and verification checks continue to pass.`;
  }
  if (/\b(widgets?|dashboard|chart|graph|visuali[sz]e|kanban|board|status|plan|compare)\b/i.test(trimmed)) {
    return `${core}${fileClause} Summarize the key findings clearly and render interactive inline conversation widgets (metrics, charts, comparison, or step plan) backed by real workspace telemetry.`;
  }
  return `${core}${fileClause} State any key assumptions upfront, implement the change cleanly following existing codebase conventions and type safety, and summarize what changed along with verification results.`;
}

function repairTurn(thread: ConversationThread | undefined, snap: V4Ctx['snap']) {
  const last = thread?.turns.at(-1);
  if (!thread || thread.archivedAt || thread.isWorking || thread.activeRequestId || thread.pendingQueue.length ||
      last?.code !== 'REPAIR_LIMIT' || last.lifecycleState !== 'FAILED' || !last.completedAt ||
      last.providerId !== thread.providerId || last.localOnly || !last.prompt.trim() ||
      isLocalFunctionPrompt(last.prompt, snap.capabilities)) return null;
  return last;
}

const BLOODY_SKIMMER_STARTERS = [
  ['code', 'Inspect effects', 'What effects and fails does main have in this Blood project?'],
  ['checkcircle', 'Repair & verify Blood', 'Check this Blood project, repair any compiler or effect issues, and verify all tests pass.'],
  ['git', 'Review Blood changes', 'Review my uncommitted Blood changes for ownership, linear resource handling, and missing tests.'],
] as const;

const SKIMMER_STARTERS = [
  ['code', 'Explore project', 'Walk me through this project. Start with the entry points and explain how to run it locally.'],
  ['git', 'Review changes', 'Review my uncommitted changes for bugs and missing tests. Show file and line references. Leave the files unchanged.'],
  ['checkcircle', 'Find test gaps', 'Find the highest-risk untested paths in this project and suggest focused tests for them.'],
] as const;

export function Composer({
  ctx,
  thread,
  modeTitle,
  composerDraft,
  openFile,
  openTool,
  newThread = false,
  popout = false,
}: {
  readonly ctx: V4Ctx;
  readonly thread: ConversationThread | undefined;
  readonly modeTitle: string;
  readonly composerDraft: { readonly nonce: number; readonly text: string } | null;
  readonly openFile: (p: string) => void;
  readonly openTool?: (tool: ToolId) => void;
  /** Each send from Home starts a new thread and opens Work. */
  readonly newThread?: boolean;
  /** A popped-out conversation has no dialogs, so "/" offers only the skills themselves. */
  readonly popout?: boolean;
}) {
  const { client, snap } = ctx;
  const draftId = newThread ? `home:${snap.project.repoPath}` : thread?.conversationId;
  const [text, setText] = useState(() => readDraft(draftId));
  const kept = useMemo(() => ({ text: readDraft(draftId), from: draftFrom(draftId) }), [draftId]);
  const [starting, setStarting] = useState(false);
  // The Full-stack app badge: the next prompt describes an app to build in a new project.
  const [buildApp, setBuildApp] = useState(false);
  const seatLocked = seatOf(useCloudAccount()) === false;
  const pickBuildApp = () => {
    setMenu(false);
    setBuildApp(true);
    requestAnimationFrame(() => area.current?.focus());
  };
  const localDraft = useMemo(() => isPrivateFunctionDraft(text, snap.capabilities), [text, snap.capabilities]);
  const [menu, setMenu] = useState(false);
  // Each conversation keeps its own unsent draft, so switching threads or quitting never loses one.
  const draftFor = useRef(draftId);
  const textNow = useRef(text);
  textNow.current = localDraft ? '' : text;
  useEffect(() => {
    const next = draftId;
    if (next === draftFor.current) return;
    saveDraft(draftFor.current, textNow.current);
    draftFor.current = next;
    setText(composerDraft ? composerDraft.text : readDraft(next));
  }, [draftId]);
  useEffect(() => {
    const id = draftFor.current;
    const val = localDraft ? '' : text;
    if (!val) {
      saveDraft(id, '');
      return undefined;
    }
    const timer = window.setTimeout(() => saveDraft(id, val), 250);
    return () => window.clearTimeout(timer);
  }, [text, localDraft]);
  useEffect(() => () => saveDraft(draftFor.current, textNow.current), []);
  // Up/Down in the composer walk sent prompts, like a shell; -1 is the live draft.
  const hist = useRef<{ i: number; live: string; list: string[] }>({ i: -1, live: '', list: [] });
  const shiftHeld = useRef(false);
  const [enhancePhase, setEnhancePhase] = useState<EnhancePhase>('idle');
  const [pillMounted, setPillMounted] = useState(false);
  const [pillExiting, setPillExiting] = useState(false);
  const [slashMatch, setSlashMatch] = useState<{ start: number; end: number; query: string; file: boolean } | null>(null);
  // The user's own prompt files (.claude/commands, .skimpcode/commands, ~/.claude/commands), read again whenever the / menu opens.
  const [userCommands, setUserCommands] = useState<readonly { name: string; description: string; argumentHint: string; body: string; source: 'project' | 'user' }[]>([]);
  const slashOpening = Boolean(slashMatch && !slashMatch.file);
  useEffect(() => {
    let live = true;
    void window.islx?.slashCommands?.().then(list => { if (live) setUserCommands(list ?? []); }).catch(() => undefined);
    return () => { live = false; };
  }, [snap.project.repoPath, slashOpening]);
  // Plan mode lives in the main process per conversation; a new thread keeps it here until it exists.
  const [planOn, setPlanOn] = useState(false);
  useEffect(() => {
    if (!thread?.conversationId) return;
    let live = true;
    void window.islx?.planMode?.(thread.conversationId).then(on => { if (live) setPlanOn(Boolean(on)); }).catch(() => undefined);
    return () => { live = false; };
  }, [thread?.conversationId]);
  const togglePlan = () => {
    const next = !planOn;
    setPlanOn(next);
    if (thread?.conversationId) void window.islx?.planMode?.(thread.conversationId, next);
  };
  const approvePlan = async () => {
    if (!thread?.conversationId) return;
    await window.islx?.planMode?.(thread.conversationId, false);
    setPlanOn(false);
    await submit(undefined, 'The plan is approved. Implement it now, step by step, and verify it as planned.');
  };
  const [slashIdx, setSlashIdx] = useState(0);

  const formRef = useRef<HTMLFormElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const preEnhanceText = useRef('');
  const flipFrom = useRef<number | null>(null);
  const abortEnhanceRef = useRef<AbortController | null>(null);

  const working = Boolean(thread?.isWorking);
  const prefs = usePrefs();
  // Home has no conversation yet. Keep its picks local until Send creates one.
  const [selection, setSelection] = useState<{
    providerId: string; modelId: string; effort: ReasoningEffort | null; fast: boolean;
  } | null>(null);
  const defaultModel = WORKSPACE_MODEL_OPTIONS.find(m => m.providerId === prefs.defaultProvider) ?? snap.activeModelConfig;
  const picker = usePickerModels();
  const homeModel = selection ?? (prefs.defaultProvider === 'openrouter' && picker.openrouterDefaultModel
    ? { ...defaultModel, modelId: picker.openrouterDefaultModel } : defaultModel);
  const ownProvider = newThread ? homeModel.providerId : thread?.providerId ?? snap.activeModelConfig.providerId;
  // Full-stack apps are Agent SKIM1.0's alone. The box's own agent comes back when the badge goes.
  const providerId = buildApp ? 'skimmer' : ownProvider;
  const dynamic = pickerOptions.find(p => p.id === providerId);
  const option = dynamic ?? WORKSPACE_MODEL_OPTIONS.find((m) => m.providerId === providerId) ?? snap.activeModelConfig;
  const choose = (provider: string, model?: string) => {
    let nextEffort: ReasoningEffort | null | undefined = provider === providerId ? undefined : null;
    if (provider === providerId && model && effort !== 'auto') {
      const nextEfforts = providerEffortsFor(provider, model);
      if (!nextEfforts.includes(effort)) {
        nextEffort = nextEfforts.length <= 1
          ? null
          : (effort === 'xhigh' || effort === 'max' || effort === 'ultra') && nextEfforts.includes('high')
            ? 'high'
            : null;
      }
    }
    const preferred = provider === 'openrouter' && provider !== providerId ? picker.openrouterDefaultModel : undefined;
    void configure(provider, nextEffort, model ?? preferred,
      provider === providerId ? undefined : false).catch(err => ctx.toast(errText(err)));
  };
  const accountDetail = (id: string) => {
    if (id === 'skimmer') return picker.skimmerActive ? 'Active seat' : 'Paid seat';
    if (id === 'bloody-skimmer') return picker.skimmerActive ? 'Active seat · Blood' : 'Paid seat · Blood';
    const agent = picker.agents.find(a => a.id === id);
    if (agent) {
      if (!agent.installed) return 'CLI not installed';
      if (!agent.signedIn) return 'Not signed in';
      const planLabel = agent.plan ? capPlan(agent.plan) : agent.method ?? 'Signed in';
      if (id === 'claude-code' && agent.plan && /^pro$/i.test(agent.plan) && agent.extraUsage === true) {
        return `${planLabel} · Extra usage`;
      }
      return planLabel;
    }
    const keyMap: Readonly<Record<string, string>> = {
      tokenpass: 'tokenpass',
      groq: 'groq',
      fireworks: 'fireworks',
      cerebras: 'cerebras',
      together: 'together',
      deepseek: 'deepseek',
      openrouter: 'openrouter',
      openai: 'openai',
      anthropic: 'anthropic',
      google: 'google',
      grok: 'xai',
    };
    const keyId = keyMap[id];
    if (keyId && keyId in picker.configuredKeys) {
      if (id === 'grok' && !picker.configuredKeys.xai && picker.configuredKeys.openrouter) return 'Via OpenRouter';
      return picker.configuredKeys[keyId] ? 'Ready · key saved' : 'Add key';
    }
    return undefined;
  };
  const claudeAgent = picker.agents.find((a) => a.id === 'claude-code');
  const modelId = providerId !== ownProvider ? 'auto' : newThread ? homeModel.modelId : thread?.modelId ?? snap.activeModelConfig.modelId;
  const providerModels = useProviderModels(providerId, picker.agents.find((a) => a.id === providerId)?.models);
  const legacyIds = new Set(['claude-sonnet-4-5', 'gpt-5.4', 'gemini-2.5-pro']);
  const models: ComposerSelectOption[] = dynamic
    ? picker.models.filter(m => m.provider === providerId)
    : [
        ...(providerModels.length ? providerModels : [{ id: modelId, label: modelId === 'unavailable' ? 'No active model' : modelId }]).map((m): ComposerSelectOption => {
          const gate = providerId === 'claude-code' ? claudeModelGate(m, claudeAgent) : null;
          return gate ? { ...m, ...gate } : m;
        }),
        ...picker.profiles.filter(p => p.provider === providerId),
      ];
  const currentModelEntry = models.find(m => m.id === modelId);
  const firstEnabledModel = models.find(m => !m.disabled) ?? models[0];
  const effectiveModelId = providerId === 'openrouter' || dynamic || modelId.startsWith('login:')
    ? modelId
    : (!legacyIds.has(modelId) && currentModelEntry && (!newThread || selection !== null || !currentModelEntry.disabled))
      ? modelId
      : (firstEnabledModel?.id ?? option.modelId);
  const enhanceProvider = providerId === 'claude-code' ? 'Claude Code (Haiku)'
    : providerId === 'skimmer' ? 'Agent SKIM1.0'
    : providerId === 'bloody-skimmer' ? 'Bloody SKIM1.0'
    : ['openrouter', 'cerebras', 'grok', 'groq', 'fireworks', 'tokenpass', 'together', 'deepseek', 'openai', 'anthropic', 'google'].includes(providerId) ? providerLabel(providerId) : null;
  useEffect(() => {
    setEnhancePhase('idle');
    preEnhanceText.current = '';
    return () => abortEnhanceRef.current?.abort();
  }, [thread?.conversationId, providerId, modelId]);

  const efforts = providerEffortsFor(providerId, effectiveModelId);
  const defaultEffort = efforts.includes(prefs.defaultEffort) ? prefs.defaultEffort : 'auto';
  const effort = newThread ? (selection ? selection.effort ?? 'auto' : defaultEffort) : thread?.reasoningEffort ?? 'auto';
  const effortOk = efforts.length > 1;
  const fastOk = FAST_PROVIDERS.has(providerId);
  const fast = newThread ? selection?.fast === true : thread?.fastMode === true;
  const configure = async (id: string, nextEffort?: ReasoningEffort | null, nextModel?: string, nextFast?: boolean) => {
    if (!newThread) return client.configureActiveModel(id, nextEffort, nextModel, nextFast, thread?.conversationId);
    const next = [...WORKSPACE_MODEL_OPTIONS, ...pickerOptions].find(m => m.id === id);
    if (!next) return;
    const changed = next.providerId !== providerId;
    if (changed) effortBeforeUltra.delete(draftId ?? '');
    setSelection({
      providerId: next.providerId,
      modelId: nextModel ?? (changed ? next.modelId : modelId),
      effort: nextEffort === undefined ? (effort === 'auto' ? null : effort) : nextEffort,
      fast: nextFast ?? fast,
    });
  };
  const [effortPending, setEffortPending] = useState(false);
  /** One path for the effort select and the Ultracode toggle, so both keep the restore value in step. */
  const setEffort = (next: ReasoningEffort | null) => {
    const key = draftId ?? '';
    const prev = effortBeforeUltra.get(key);
    if (next === 'ultra' && effort !== 'ultra') effortBeforeUltra.set(key, effort === 'auto' ? null : effort);
    setEffortPending(true);
    void configure(option.id, next)
      .then(
        () => { if (next !== 'ultra') effortBeforeUltra.delete(key); },
        (err) => {
          if (prev === undefined) effortBeforeUltra.delete(key); else effortBeforeUltra.set(key, prev);
          ctx.toast(`Effort not changed: ${errText(err)}`);
        },
      )
      .finally(() => setEffortPending(false));
  };
  const pickModel = (next: string) => {
    const [target, id] = next.split('|');
    if (id && target !== 'offline') choose(target, id);
    else if (!id) choose(option.id, next);
  };
  // Next-message suggestion (from the older workspace): shown as the placeholder after a reply; Tab takes it, Esc hides it.
  const lastTurn = thread?.turns[thread.turns.length - 1];
  const [hiddenFor, setHiddenFor] = useState<string | null>(null);
  const suggestion = !text && !working && lastTurn && !lastTurn.localOnly && hiddenFor !== lastTurn.turnId ? nextSuggestion(lastTurn.assistantText) : null;

  const hasText = text.trim().length > 0;
  const enhancing = enhancePhase === 'enhancing';
  const showPill = hasText && !enhancing && !localDraft;
  const repair = repairTurn(thread, snap);
  const restorePrompt = async () => {
    if (!thread || !repair || text) return;
    try {
      const fresh = await client.refreshFromBridge();
      const current = fresh.conversations.find(c => c.conversationId === thread.conversationId);
      const last = repairTurn(current, fresh);
      if (!area.current || area.current.value || draftFor.current !== thread.conversationId) return;
      if (!current || fresh.project.repoPath !== snap.project.repoPath || fresh.project.projectId !== snap.project.projectId ||
          current.projectRoot !== thread.projectRoot || current.checkoutPath !== thread.checkoutPath ||
          current.sessionId !== thread.sessionId || current.providerId !== providerId || current.modelId !== modelId ||
          last?.turnId !== repair.turnId || last.requestId !== repair.requestId || last.prompt !== repair.prompt) {
        ctx.toast('The conversation changed. Review the latest turn before retrying.');
        return;
      }
      hist.current.i = -1;
      setText(last.prompt);
      area.current.focus();
    } catch (err) {
      ctx.toast(`Could not restore the prompt. ${errText(err)}`);
    }
  };

  useEffect(() => {
    if (showPill) {
      setPillMounted(true);
      setPillExiting(false);
      return;
    }
    if (!pillMounted) return;
    if (enhancing) {
      setPillMounted(false);
      setPillExiting(false);
      return;
    }
    setPillExiting(true);
    const t = window.setTimeout(() => {
      setPillMounted(false);
      setPillExiting(false);
    }, 180);
    return () => window.clearTimeout(t);
  }, [showPill, enhancing, pillMounted]);

  useEffect(() => () => abortEnhanceRef.current?.abort(), []);

  // Smooth FLIP height transition on .composer when Enhance Prompt or Revert resizes the text.
  useLayoutEffect(() => {
    const el = formRef.current;
    const from = flipFrom.current;
    if (!el || from === null) return;
    const ta = area.current;
    if (ta) {
      if (enhancePhase === 'enhanced') {
        ta.style.height = 'auto';
        ta.style.height = `${Math.min(180, Math.max(60, ta.scrollHeight))}px`;
      } else {
        ta.style.height = '';
      }
    }
    flipFrom.current = null;
    const to = el.offsetHeight;
    if (Math.abs(from - to) < 2 || prefs.reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    el.style.height = `${from}px`;
    el.style.overflow = 'hidden';
    void el.offsetHeight;
    el.style.transition = 'height 200ms cubic-bezier(0.22, 1, 0.36, 1)';
    el.style.height = `${to}px`;
    const clear = () => {
      el.style.height = '';
      el.style.overflow = '';
      el.style.transition = '';
      el.removeEventListener('transitionend', clear);
    };
    el.addEventListener('transitionend', clear);
  }, [text, enhancePhase, prefs.reduceMotion]);

  const runEnhance = async () => {
    const raw = text.trim();
    if (!raw || enhancing || localDraft) return;
    preEnhanceText.current = text;
    setSlashMatch(null);
    setEnhancePhase('enhancing');
    const ctrl = new AbortController();
    abortEnhanceRef.current = ctrl;
    try {
      // Unsupported providers and browser previews use the local template.
      const words = raw.toLowerCase().split(/[^a-z0-9_.-]+/).filter((w) => w.length >= 4);
      const related = snap.repoFiles.filter((f) => words.some((w) => f.toLowerCase().includes(w)));
      const byModel = enhanceProvider && await client.enhancePrompt(raw, {
        providerId, modelId, conversationId: thread?.conversationId,
        projectName: snap.project.name,
        mode: modeTitle,
        files: [...related, ...snap.repoFiles.filter((f) => !related.includes(f))].slice(0, 150),
        recent: (thread?.turns ?? []).slice(-3)
          .filter((t) => t.requestId !== thread?.activeRequestId && !t.localOnly && !isLocalFunctionPrompt(t.prompt, snap.capabilities))
          .map((t) => ({ prompt: t.prompt, reply: t.assistantText })),
      });
      const improved =
        byModel ??
        (await enhanceWorkspacePrompt(
          raw,
          {
            projectName: snap.project.name,
            modeTitle,
            repoFiles: snap.repoFiles,
          },
          ctrl.signal,
        ));
      if (ctrl.signal.aborted) return;
      flipFrom.current = formRef.current?.offsetHeight ?? null;
      setText(improved);
      setEnhancePhase('enhanced');
      requestAnimationFrame(() => area.current?.focus());
    } catch (err) {
      if (ctrl.signal.aborted || (err as { name?: string })?.name === 'AbortError') return;
      setEnhancePhase('idle');
      ctx.toast(`Could not enhance prompt: ${errText(err)}`);
    } finally {
      if (abortEnhanceRef.current === ctrl) abortEnhanceRef.current = null;
    }
  };

  const revertEnhance = () => {
    abortEnhanceRef.current?.abort();
    abortEnhanceRef.current = null;
    flipFrom.current = formRef.current?.offsetHeight ?? null;
    setText(preEnhanceText.current);
    setEnhancePhase('idle');
    requestAnimationFrame(() => area.current?.focus());
  };

  const slashSkills = useMemo<readonly PromptSlashSkill[]>(
    () => [
      ...userCommands.map((c) => ({
        id: `cmd:${c.name}`,
        token: `/${c.name}`,
        title: `/${c.name}${c.argumentHint ? ` ${c.argumentHint}` : ''}`,
        summary: `${c.source === 'project' ? 'Project command' : 'Your command'} · ${c.description}`,
      })),
      ...PROMPT_SLASH_SKILLS.filter((s) => !userCommands.some((c) => `/${c.name}` === s.token)),
      ...ctx.snap.capabilities.map((c) => {
        const local = c.capabilityId.startsWith('workspace.');
        const inputs = local && c.typedInputs?.map((input) => `${input.name}=…`).join(' ');
        return {
          id: c.capabilityId,
          token: capabilitySlashToken(c),
          title: c.title || c.capabilityId,
          summary: local ? `Saved function · ${inputs || c.summary}` : `Verified skill · ${c.summary}`,
        };
      }),
    ],
    [ctx.snap.capabilities, userCommands],
  );
  const repoFolders = useMemo(() => foldersOf(snap.repoFiles), [snap.repoFiles]);
  const atPromptStart = slashMatch && !text.slice(0, slashMatch.start).trim();
  const matchedSlashSkills = slashMatch?.file
    ? mentionOptions(snap.repoFiles, repoFolders, slashMatch.query)
    : slashMatch
    ? slashSkills.filter(
        (s) => (atPromptStart || (!['callers','references','definition','affected-tests'].includes(s.id) && !s.id.startsWith('workspace.') && !s.id.startsWith('cmd:'))) &&
          (s.id.toLowerCase().includes(slashMatch.query) || s.title.toLowerCase().includes(slashMatch.query)),
      )
    : [];
  // "/" on its own leads with the full Abilities panel; a typed name keeps its own matches first.
  const filteredSlashSkills = popout || !atPromptStart || slashMatch.file ? matchedSlashSkills
    : !slashMatch.query ? [ABILITIES_ROW, ...matchedSlashSkills]
    : 'abilities'.startsWith(slashMatch.query) ? [...matchedSlashSkills, ABILITIES_ROW] : matchedSlashSkills;
  const slashOpen = Boolean(slashMatch && filteredSlashSkills.length > 0 && !enhancing);

  const detectSlash = (val: string, caret: number | null) => {
    if (caret === null || document.activeElement !== area.current) {
      setSlashMatch(null);
      return;
    }
    const before = val.slice(0, caret);
    const m = before.match(/(?:^|\s)(\/[a-z0-9_.:-]*|@[a-z0-9_./-]*)$/i);
    if (!m) {
      setSlashMatch(null);
      return;
    }
    const token = m[1];
    if (!token) {
      setSlashMatch(null);
      return;
    }
    const start = caret - token.length;
    if (token.startsWith('@') && (snap.repoFiles.includes(token.slice(1)) || token === '@diff' || token === '@terminal' || token === '@codebase')) {
      setSlashMatch(null);
      return;
    }
    setSlashMatch({ start, end: caret, query: token.slice(1).toLowerCase(), file: token.startsWith('@') });
    setSlashIdx(0);
  };

  const pendingCaret = useRef<{ readonly text: string; readonly pos: number } | null>(null);
  useLayoutEffect(() => {
    const caret = pendingCaret.current;
    if (!caret) return;
    pendingCaret.current = null;
    const el = area.current;
    if (!el || el.value !== caret.text) return;
    el.focus();
    el.setSelectionRange(caret.pos, caret.pos);
  }, [text]);

  const pickSlashSkill = (skill: PromptSlashSkill) => {
    if (!slashMatch) return;
    const before = text.slice(0, slashMatch.start);
    const after = text.slice(slashMatch.end);
    if (skill === ABILITIES_ROW) {
      setText(`${before}${after}`);
      setSlashMatch(null);
      ctx.modal({ kind: 'abilities' });
      return;
    }
    const inserted = `${skill.token} `;
    const next = `${before}${inserted}${after.replace(/^\s+/, '')}`;
    pendingCaret.current = { text: next, pos: before.length + inserted.length };
    setText(next);
    setSlashMatch(null);
    if (enhancePhase !== 'idle') setEnhancePhase('idle');
  };

  useEffect(() => {
    if (!composerDraft) return;
    setText(composerDraft.text);
    setEnhancePhase('idle');
    setSlashMatch(null);
    requestAnimationFrame(() => area.current?.focus());
  }, [composerDraft]);

  useDismiss(menu, menuRef, () => setMenu(false));

  const [skimmerFlash, setSkimmerFlash] = useState(0);
  const isBloody = providerId === 'bloody-skimmer';
  const isSkimmer = providerId === 'skimmer' || isBloody;
  // A thread in its own worktree tests that checkout, not the project's.
  const testRoot = thread?.checkoutPath || (snap.project.repoPath && snap.project.repoPath !== '.' ? snap.project.repoPath : null);
  /** Sends what a test found. Words already in the box are not sent or lost: the findings join them there. */
  const fixTested = (prompt: string) => {
    if (!text.trim()) { void submit(undefined, prompt); return; }
    setText(`${prompt}\n\n${text.trim()}`);
    requestAnimationFrame(() => area.current?.focus());
  };
  const startApp = async (_prompt: string) => { setBuildApp(false); ctx.toast('Building full-stack apps is not in the open-source build.'); };
  /** Stops the running turn. Messages that were waiting behind it do not run; their words come back to the box. */
  const stop = async () => {
    const waiting = (thread?.pendingQueue ?? []).map((q) => q.prompt.trim()).filter(Boolean);
    try {
      await client.steerActiveSession('cancel', '', '', thread?.conversationId);
    } catch (err) { ctx.toast(`Not stopped: ${errText(err)}`, 'error'); return; }
    if (!waiting.length) return;
    setText((typed) => [...waiting, typed.trim()].filter(Boolean).join('\n\n'));
    ctx.toast(waiting.length === 1 ? 'Stopped. Your waiting message is back in the box.' : `Stopped. Your ${waiting.length} waiting messages are back in the box.`);
  };
  const submit = async (e?: FormEvent, override?: string) => {
    e?.preventDefault();
    if (enhancing || starting) return;
    const prompt = (override ?? text).trim();
    if (!prompt) {
      if (working) await stop();
      return;
    }
    if (buildApp && override === undefined) { await startApp(prompt); return; }
    if (isSkimmer) setSkimmerFlash((n) => n + 1);
    const note = memoryNote(prompt);
    if (note && memoryApi()) {
      try {
        await memoryApi()!('add', note);
        setText('');
        ctx.toast('Saved to project memory.');
      } catch (err) { ctx.toast(`Not remembered: ${errText(err)}`); }
      return;
    }
    setSlashMatch(null);
    setEnhancePhase('idle');
    if (area.current) area.current.style.height = '';
    if (newThread) setStarting(true);
    else setText('');
    hist.current.i = -1;
    try {
      if (working) {
        await client.steerActiveSession(thread?.supportsLiveMidTurnSteer ? 'steer' : 'queue', prompt, '', thread?.conversationId);
        ctx.toast(thread?.supportsLiveMidTurnSteer ? 'Steering the running turn.' : 'Queued for after the current turn.');
      } else {
        let conversationId = thread?.conversationId;
        if (newThread) {
          conversationId = await client.createConversation('New thread', {
            providerId: option.id,
            modelId: effectiveModelId,
            reasoningEffort: effort === 'auto' ? null : effort,
            fastMode: fast,
          });
          if (!conversationId || conversationId === snap.activeConversationId) throw new Error('Could not start a new conversation.');
          if (planOn) await window.islx?.planMode?.(conversationId, true);
          if (effort === 'ultra') effortBeforeUltra.set(conversationId, effortBeforeUltra.get(draftId ?? '') ?? null);
          effortBeforeUltra.delete(draftId ?? '');
          // Home can unmount in this same batch, before setText commits.
          // Its cleanup must not write the submitted prompt back into storage.
          textNow.current = '';
          saveDraft(draftId, '');
          setText('');
          ctx.go('work');
        }
        // A user command (/name args) goes out as the prompt its file holds.
        const want = wantsMention(prompt);
        const repo = snap.project.repoPath && snap.project.repoPath !== '.' ? snap.project.repoPath : null;
        const hub = (window as { volitionHub?: Partial<HubBridge> }).volitionHub;
        const diff = want.diff && repo && hub?.gitDiff ? await hub.gitDiff(repo).then(d => d.rawDiff, () => null) : null;
        const withMentions = attachMentions(expandSlashCommand(prompt, userCommands) ?? prompt, {
          ...(want.diff ? { diff: diff ?? '' } : {}),
          ...(want.terminal ? { terminal: terminalSnapshot() ?? '' } : {}),
          ...(want.codebase ? { codebase: await codebaseHits(prompt) } : {}),
        });
        const turn = await client.sendMessage({ prompt: withMentions, conversationId });
        // Inactive and revoked titles can be absent from the renderer snapshot.
        // Wait for the host's classification before updating shared history.
        if (turn?.localOnly === false && turn.lifecycleState === 'COMPLETED' &&
            !isLocalFunctionPrompt(prompt, snap.capabilities)) rememberPrompt(prompt);
      }
    } catch (err) {
      if (newThread && !isPrivateFunctionDraft(prompt, snap.capabilities) && !readDraft(draftId)) saveDraft(draftId, prompt);
      if (draftFor.current === draftId) setText((current) => current || prompt);
      ctx.toast(`Not sent: ${errText(err)}`, 'error');
    } finally {
      if (newThread) setStarting(false);
    }
  };

  // Dictated words land where the caret is (or at the end), or go straight out with Settings › Voice › Auto-send.
  const insertDictation = (spoken: string) => {
    const el = area.current;
    const at = el && document.activeElement === el ? el.selectionStart : text.length;
    const before = text.slice(0, at);
    const after = text.slice(at);
    const next = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${spoken}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
    if (prefs.voiceAutoSend && !working) {
      void submit(undefined, next);
      return;
    }
    setText(next);
    requestAnimationFrame(() => area.current?.focus());
  };

  // Pictures and media: copied into the project (.islx/creative/attachments) and referenced with @path.
  const mediaInput = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const attachMedia = async (files: ArrayLike<File> | null) => {
    const desk = islxDesktop();
    const root = ctx.snap.project.repoPath && ctx.snap.project.repoPath !== '.' ? ctx.snap.project.repoPath : null;
    if (!files?.length) return;
    if (!desk?.creativeSaveFile || !root) { ctx.toast('Open a project in the desktop app to attach media.'); return; }
    const refs: string[] = [];
    const skipped: string[] = [];
    for (const f of Array.from(files)) {
      const safe = f.name.replace(/[^\w.-]+/g, '-').slice(-60);
      try {
        refs.push(`@${await desk.creativeSaveFile(root, 'attachments', `${Date.now()}-${safe}`, new Uint8Array(await f.arrayBuffer()))}`);
      } catch (err) { skipped.push(`${f.name} (${errText(err)})`); }
    }
    if (skipped.length) ctx.toast(skippedText(refs.length, skipped), 'error');
    if (refs.length) setText((t) => `${t}${t && !t.endsWith(' ') ? ' ' : ''}${refs.join(' ')} `);
    requestAnimationFrame(() => area.current?.focus());
  };

  // Resize grip at the top right: dragging up makes the prompt box taller.
  const startResize = (e: ReactPointerEvent) => {
    const el = area.current;
    if (!el) return;
    e.preventDefault();
    const y0 = e.clientY, h0 = el.offsetHeight;
    const move = (ev: PointerEvent) => { el.style.height = `${Math.min(window.innerHeight * 0.6, Math.max(44, h0 + (y0 - ev.clientY)))}px`; };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  };

  // Every @file in the draft, shown as a removable chip above the box.
  const contextRefs = useMemo(
    () => (text.includes('@') ? [...new Set([...text.matchAll(/(?:^|\s)@([\w./-]+[\w-])/g)].map((m) => m[1]!))] : []),
    [text],
  );
  const dropRef = (ref: string) => {
    setText((t) => t.replace(new RegExp(`(^|\\s)@${ref.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?::\\d+)?(?=\\s|$) ?`, 'g'), '$1'));
    requestAnimationFrame(() => area.current?.focus());
  };

  return (
    <div className="composer-wrap">
      <OfflineNotice />
      {text && text === kept.text && kept.from ? <p className="v4-draft-from">Unsent words from {kept.from}</p> : null}
      <ConcurrentEditsNotice thread={thread} all={snap.conversations} openFile={openFile} />
      {repair && !enhancing && (!text || text === repair.prompt) ? (
        <div className="limit-switch">
          {!text ? (
            <button type="button" className="btn small" onClick={restorePrompt}>Restore prompt</button>
          ) : null}
          <span>Review and send to retry with {option.label}. {modelId === 'auto'
            ? 'If signed checks confirm the failures, Auto may move up one model with the same provider.'
            : 'Your selected model stays pinned.'}</span>
        </div>
      ) : null}
      {contextRefs.length ? (
        <div className="v4-context-chips" aria-label="Attached context">
          {contextRefs.map((ref) => (
            <span key={ref} className="v4-context-chip" title={ref}>
              <Icon name="file" />
              <button type="button" className="v4-context-chip-name" onClick={() => openFile(ref)}>{ref.split('/').pop()}</button>
              <button type="button" className="v4-context-chip-x" aria-label={`Remove ${ref}`} onClick={() => dropRef(ref)}>
                <Icon name="x" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {planOn && thread && !working && lastTurn?.lifecycleState === 'COMPLETED' && lastTurn.assistantText.trim() ? (
        <div className="v4-plan-bar" role="status" data-testid="plan-ready">
          <span className="v4-plan-bar-label"><b>Plan ready.</b> Nothing has been changed yet.</span>
          <button type="button" className="btn small" onClick={() => area.current?.focus()}>Keep planning</button>
          <button type="button" className="btn small primary" data-testid="plan-approve" onClick={() => void approvePlan().catch(err => ctx.toast(errText(err)))}>Approve &amp; build</button>
        </div>
      ) : null}
      {openTool && snap.project.repoPath && snap.project.repoPath !== '.' ? <DeployOffer key={thread?.conversationId} words={text || lastTurn?.prompt || ''} project={snap.project.name || 'this project'} open={() => openTool('deploy')} /> : null}
      <form
        ref={formRef}
        className={`composer${isSkimmer ? ' is-skimmer' : ''}`}
        aria-busy={starting || undefined}
        inert={starting || undefined}
        data-enhancing={enhancing || undefined}
        data-provider={providerId}
        onSubmit={(e) => void submit(e)}
        data-over={over || undefined}
        onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setOver(true); } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }}
        onDrop={(e) => { setOver(false); if (!e.dataTransfer.files.length) return; e.preventDefault(); void attachMedia(e.dataTransfer.files); }}
      >
        {over ? <div className="composer-drop" role="status">Drop to attach. The project gets its own copy.</div> : null}
        {isSkimmer ? <LightningBorder amplitude={3.5} speed={1} glow={12} thickness={1} flashKey={skimmerFlash} /> : null}
        <span className="composer-grip" role="separator" aria-label="Resize prompt box" title="Drag to resize · double-click to reset" onPointerDown={startResize} onDoubleClick={() => { if (area.current) area.current.style.height = ''; }} />
        {slashOpen ? (
          <div ref={showComposerMenu} className="v4-slash-menu" role="listbox" aria-label={slashMatch?.file ? 'Project files' : 'Abilities'} data-testid="slash-skills-menu">
            <div className="v4-pop-label">{slashMatch?.file ? 'Mention a file, folder, @diff, @terminal or @codebase' : 'Abilities'} · type to filter</div>
            {filteredSlashSkills.map((sk, idx) => (
              <button
                key={sk.id}
                type="button"
                role="option"
                aria-selected={idx === slashIdx}
                className={`v4-slash-row ${idx === slashIdx ? 'active' : ''}`}
                onMouseMove={() => setSlashIdx(idx)}
                onMouseDown={(ev) => {
                  ev.preventDefault();
                  pickSlashSkill(sk);
                }}
              >
                <span className="v4-slash-token">{slashMatch?.file ? (sk.id === 'diff' || sk.id === 'terminal' ? sk.token : sk.id.endsWith('/') ? '@dir' : '@') : sk.token}</span>
                <span className="v4-slash-copy">
                  <b>{sk.title}</b>
                  <small>{sk.summary}</small>
                </span>
              </button>
            ))}
          </div>
        ) : null}
        <div className="v4-editor-wrap">
          <textarea
            ref={area}
            data-testid="singularity-composer"
            aria-label="Describe your intent"
            onFocus={() => { if (!repair && !localDraft) client.prewarm(providerId); }}
            readOnly={enhancing || starting}
            placeholder={buildApp ? 'Describe the app: a sales CRM for a roofing company' : working ? 'Steer or queue a follow-up · Esc to stop' : suggestion ? `${suggestion}  (Tab to use)` : 'Ask anything — @ files, / abilities'}
            value={text}
            onChange={(e) => {
              const next = e.target.value;
              hist.current.i = -1;
              setText(next);
              if (enhancePhase !== 'idle') setEnhancePhase('idle');
              detectSlash(next, e.target.selectionStart);
            }}
            onBlur={() => setSlashMatch(null)}
            onKeyUp={(e) => { shiftHeld.current = e.shiftKey; }}
            onPaste={(e) => {
              // A pasted screenshot or copied file is saved under attachments and mentioned by path.
              if (!enhancing && e.clipboardData.files.length) {
                e.preventDefault();
                void attachMedia(e.clipboardData.files);
                return;
              }
              // A pasted stack trace becomes its error line plus @file:line references; Shift+paste keeps it raw.
              if (shiftHeld.current || enhancing) return;
              const smart = smartPaste(e.clipboardData.getData('text/plain'), snap.project.repoPath);
              if (!smart) return;
              e.preventDefault();
              const el = e.currentTarget;
              const at = el.selectionStart;
              const next = `${text.slice(0, at)}${smart}${text.slice(el.selectionEnd)}`;
              setText(next);
              requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + smart.length, at + smart.length); });
            }}
            onKeyDown={(e) => {
              shiftHeld.current = e.shiftKey;
              if (buildApp && !text && e.key === 'Backspace') setBuildApp(false);
              if (enhancing) {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  revertEnhance();
                }
                return;
              }
              if (slashOpen) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSlashIdx((i) => (i + 1) % filteredSlashSkills.length);
                  return;
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSlashIdx((i) => (i - 1 + filteredSlashSkills.length) % filteredSlashSkills.length);
                  return;
                }
                if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey)) {
                  const chosen = filteredSlashSkills[slashIdx];
                  if (chosen) {
                    e.preventDefault();
                    pickSlashSkill(chosen);
                    return;
                  }
                }
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setSlashMatch(null);
                  return;
                }
              }
              // Shell-style history: Up in an empty box starts it; while an unedited entry shows, Up/Down keep walking
              // (a multi-line entry needs the caret at its start or end, so arrows still move within it).
              if (!slashOpen && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                const h = hist.current;
                const el = e.currentTarget;
                const oneLine = !text.includes('\n');
                if (e.key === 'ArrowUp' && (text === '' || (h.i >= 0 && (oneLine || el.selectionEnd === 0)))) {
                  if (h.i < 0) { h.list = readPromptHistory(); h.live = text; }
                  if (h.i + 1 < h.list.length) {
                    e.preventDefault();
                    h.i += 1;
                    setText(h.list[h.i]!);
                    requestAnimationFrame(() => el.setSelectionRange(0, 0));
                  }
                  return;
                }
                if (e.key === 'ArrowDown' && h.i >= 0 && (oneLine || el.selectionStart === text.length)) {
                  e.preventDefault();
                  h.i -= 1;
                  const next = h.i < 0 ? h.live : h.list[h.i]!;
                  setText(next);
                  requestAnimationFrame(() => el.setSelectionRange(next.length, next.length));
                  return;
                }
              }
              // As in Claude Code: Esc (or Cmd/Ctrl+Backspace) interrupts the running turn and keeps what you were typing.
              if (working && (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Backspace'))) {
                e.preventDefault();
                void stop();
                return;
              }
              const mod = e.metaKey || e.ctrlKey;
              if (suggestion && e.key === 'Tab' && !e.shiftKey) {
                e.preventDefault();
                setText(suggestion);
                return;
              }
              if (suggestion && e.key === 'Escape') {
                setHiddenFor(lastTurn!.turnId);
                return;
              }
              const sends = prefs.sendWith === 'mod-enter' ? mod : !e.shiftKey && !mod;
              if (e.key === 'Enter' && sends && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {enhancing ? (
            <div className="v4-enhancing-overlay" aria-live="polite">
              <span className="v4-enhancing-shimmer">{text}</span>
            </div>
          ) : null}
        </div>
        <div className="row v4-composer-row">
          <div className="v4-pop-anchor v4-composer-tools" ref={menuRef}>
            <button type="button" className={`icon-btn ${menu ? 'active' : ''}`} title="Add media or build an app" aria-label="Add media or build an app" aria-expanded={menu} onClick={() => { recheckSeat(); setMenu((v) => !v); }}>
              <Icon name="plus" />
            </button>
            {buildApp ? (
              <span className="v4-context-chip" data-testid="app-badge">
                <Icon name="layout" />
                Full-stack app
                <button type="button" className="v4-context-chip-x" aria-label="Remove Full-stack app" onClick={() => { setBuildApp(false); area.current?.focus(); }}>
                  <Icon name="x" />
                </button>
              </span>
            ) : null}
            <input ref={mediaInput} type="file" accept="image/*,video/*,audio/*" multiple hidden onChange={(e) => { void attachMedia(e.target.files); e.target.value = ''; }} />
            {menu ? (
              <div ref={showComposerMenu} className="v4-pop" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="v4-pop-row"
                  onClick={() => {
                    setMenu(false);
                    mediaInput.current?.click();
                  }}
                >
                  <Icon name="image" />
                  <span className="stretch">
                    <b>Attach pictures or media</b>
                    <small>Copied into the project and referenced with @path</small>
                  </span>
                </button>
                {isSkimmer && islxDesktop()?.demo ? seatLocked ? (
                  <div className="v4-pop-row locked" data-testid="record-demo">
                    <Icon name="film" />
                    <span className="stretch">
                      <b>Record a demo</b>
                      <small>Film your screen, with zooms and sounds added for you</small>
                    </span>
                    <UpgradeButton role="menuitem" toast={ctx.toast} />
                  </div>
                ) : <button type="button" role="menuitem" className="v4-pop-row" data-testid="record-demo" onClick={() => { setMenu(false); openDemoRecorder((file) => void attachMedia([file])); }}>
                  <Icon name="film" />
                  <span className="stretch">
                    <b>Record a demo</b>
                    <small>Film your screen, with zooms and sounds added for you</small>
                  </span>
                </button> : null}
              </div>
            ) : null}
          </div>
          <div className="composer-models">
            <ComposerSelect
              testId="model-select"
              ariaLabel="Provider"
              title={buildApp ? `${option.label} builds full-stack apps` : `${option.label} · provider for this conversation`}
              disabled={buildApp}
              value={option.id}
              face={
                <>
                  <span className="v4-csel-face"><ProviderMark providerId={providerId} /></span>
                  <span className="composer-provider-name">{option.label}</span>
                </>
              }
              onOpen={picker.refresh}
              options={[
                ...WORKSPACE_MODEL_OPTIONS.map(m => ({
                  id: m.id,
                  label: m.label,
                  lead: <ProviderMark providerId={m.providerId} />,
                  detail: accountDetail(m.id),
                  ...((m.id === 'skimmer' || m.id === 'bloody-skimmer') && seatLocked && { onUpgrade: () => startUpgrade(ctx.toast) }),
                })),
                ...picker.providers.filter(p => p.id !== 'cursor').map(p => ({
                  id: p.id,
                  label: p.label,
                  lead: <ProviderMark providerId={p.id} />,
                  detail: accountDetail(p.id) ?? (p.billingMode === 'local-model' ? 'Local chat' : 'Connected · single-turn'),
                })),
              ]}
              footer={
                <button type="button" className="v4-model-row v4-csel-manage" onClick={() => ctx.openSettings?.('providers')}>
                  <Icon name="settings" />
                  <span className="stretch"><b>Manage accounts & keys…</b></span>
                </button>
              }
              onChange={val => choose(val, picker.models.find(m => m.provider === val)?.id)}
            />
            {buildApp || (isSkimmer && models.length === 1 && effectiveModelId === 'auto') ? null : providerId === 'openrouter' ? (
              <OpenRouterModelPicker modelId={modelId} onPick={id => choose('openrouter', id)} onOpen={picker.refresh} />
            ) : (
              <ComposerSelect
                testId="provider-model-select"
                ariaLabel="Model"
                title={`Model for ${option.label}`}
                value={effectiveModelId}
                onOpen={picker.refresh}
                options={[
                  ...((dynamic || modelId.startsWith('login:')) && !models.some(m => m.id === modelId)
                    ? [{ id: modelId, label: modelId === 'unavailable' ? 'No active model' : modelId.replace(/^login:/, 'Profile ') + ' · unavailable', disabled: true }]
                    : []),
                  ...models.map(m => m.id === 'auto' ? { ...m, short: 'Auto' } : m),
                  // Only this provider's models; the Provider menu changes provider.
                  ...picker.offline.filter(m => m.id.startsWith(`offline|${providerId}|`)),
                ]}
                onChange={pickModel}
              />
            )}
            {effortOk && !buildApp ? (() => {
              const currentEffort = efforts.includes(effort) ? effort : efforts[0]!;
              return (
                <ComposerSelect
                  testId="effort-select"
                  ariaLabel="Effort level"
                  title={`Thinking effort: ${EFFORT_LABEL[currentEffort]}`}
                  value={currentEffort}
                  face={
                    <>
                      <span className="v4-csel-face"><Icon name="sliders" /></span>
                      {currentEffort === 'auto' ? null : <span>{currentEffort === 'ultra' ? 'Ultra' : EFFORT_LABEL[currentEffort].replace(/ effort$/, '')}</span>}
                    </>
                  }
                  disabled={effortPending}
                  options={efforts.map((x) => ({ id: x, label: EFFORT_LABEL[x], short: x === 'ultra' ? 'Ultra' : x === 'auto' ? 'Auto' : EFFORT_LABEL[x].replace(/ effort$/, '') }))}
                  onChange={(val) => setEffort(val === 'auto' ? null : (val as ReasoningEffort))}
                />
              );
            })() : null}
            {buildApp ? null : <PlanModeButton active={planOn} onToggle={togglePlan} />}
            {isSkimmer && seatLocked ? <UpgradeButton toast={ctx.toast} title={`${providerId === 'bloody-skimmer' ? 'Bloody SKIM1.0' : 'Agent SKIM1.0'} needs a paid seat and your own Claude Code, Codex or Antigravity subscription or Vercel Token Pass. Opens the secure Stripe checkout in your browser`} />
              : isSkimmer && !buildApp ? <TestAppButton root={testRoot} onFix={fixTested} /> : null}
            {/* Off, Ultracode lives in the Effort menu; the toggle shows only while it is on. */}
            {ULTRACODE_PROVIDERS.has(providerId) && effort === 'ultra' ? (
              <UltraCodeButton
                providerId={providerId}
                active={effort === 'ultra'}
                pending={effortPending}
                working={working}
                onToggle={() => setEffort(effort === 'ultra' ? (effortBeforeUltra.get(draftId ?? '') ?? null) : 'ultra')}
              />
            ) : null}
            {fastOk && !buildApp ? (
              <button
                type="button"
                className={`icon-btn fast-toggle ${fast ? 'active' : ''}`}
                title={fast ? 'Fast mode on: quicker output, higher cost' : 'Fast mode off'}
                aria-label="Fast mode"
                aria-pressed={fast}
                data-testid="fast-toggle"
                onClick={() => void configure(option.id, undefined, undefined, !fast).catch(err => ctx.toast(errText(err)))}
              >
                <Icon name="bolt" />
              </button>
            ) : null}
          </div>
          <span className="stretch" />
          {enhancing ? (
            <button
              type="button"
              className="icon-btn v4-enhance-spinner"
              data-testid="enhance-spinner"
              aria-label="Enhancing prompt (click to cancel)"
              title="Enhancing prompt… Click to cancel"
              onClick={revertEnhance}
            >
              <Loader2 size={13} className="v4-enhance-spin" />
            </button>
          ) : pillMounted && !localDraft ? (
            <button
              type="button"
              data-testid="enhance-prompt-btn"
              data-phase={enhancePhase}
              className={`v4-enhance-pill${pillExiting ? ' is-exiting' : ''}${enhancePhase === 'enhanced' ? ' is-revert' : ''}`}
              title={enhancePhase === 'enhanced' ? 'Restore original prompt' : enhanceProvider
                ? `Rewrite with ${enhanceProvider} using your draft, project filenames and recent conversation`
                : 'Rewrite locally with workspace context'}
              onClick={enhancePhase === 'enhanced' ? revertEnhance : () => void runEnhance()}
            >
              {enhancePhase === 'enhanced' ? 'Revert' : 'Enhance'}
            </button>
          ) : null}
          <MicButton
            onText={insertDictation}
            onError={ctx.toast}
            onNeedsKey={() => {
              ctx.toast('Dictation needs an OpenAI or Groq key. Add one in Settings › Voice.');
              ctx.openSettings('voice');
            }}
          />
          <button
            className={`send ${working && !text.trim() ? 'stop' : !text.trim() ? 'idle' : ''}`}
            type="submit"
            disabled={enhancing || starting || (!working && !hasText)}
            aria-label={working && !text.trim() ? 'Stop' : 'Send'}
            data-testid="singularity-send-btn"
            title={
              enhancing
                ? 'Enhancing prompt…'
                : working && !text.trim()
                  ? 'Stop the running turn'
                  : working
                    ? (thread?.supportsLiveMidTurnSteer ? 'Steer running turn' : 'Queue follow-up')
                    : prefs.sendWith === 'mod-enter'
                      ? 'Send (⌘Enter). Enter starts a new line'
                      : 'Send (Enter). Shift Enter starts a new line'
            }
          >
            {working && !text.trim() ? <Square aria-hidden="true" size={12} fill="currentColor" /> : <Icon name="arrowup" />}
          </button>
        </div>
      </form>
      <div className="v4-composer-context">
        <span className="v4-composer-folder" title={snap.project.repoPath || snap.project.name}>
          <Icon name="folder" />
          <span>{snap.project.name}</span>
        </span>
        <BranchPicker ctx={ctx} />
        <PlanMeter
          threads={snap.conversations}
          thread={thread}
          providerId={providerId}
          modelId={effectiveModelId}
          label={providerLabel(providerId)}
        />
      </div>
      {isSkimmer && !newThread && !thread?.turns.length && !working && !buildApp && (
        <div className={`skimmer-starters${isBloody ? ' is-bloody' : ''}`} style={text ? { visibility: 'hidden' } : undefined} role="group" aria-label="Start a draft">
          {(isBloody ? BLOODY_SKIMMER_STARTERS : SKIMMER_STARTERS).map(([icon, label, prompt]) => (
            <button type="button" key={label} title={prompt} onClick={() => {
              setText(prompt);
              area.current?.focus();
            }}>
              <Icon name={icon} />{label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** The message box under a conversation: it holds still while the reply above it is being written. */
const ThreadComposer = memo(Composer, (a, b) => sameButWords(a.ctx.snap, b.ctx.snap) && a.thread?.conversationId === b.thread?.conversationId &&
  a.modeTitle === b.modeTitle && a.composerDraft === b.composerDraft && a.openFile === b.openFile && a.openTool === b.openTool && a.popout === b.popout);

/* ---------------- Artifact pane ---------------- */


const Artifact = memo(function Artifact({
  ctx: workspace, id, panel, updatePanel, focusPane, visible, compact, isPrimaryThread, openExternalFile, openFile, composerDraft, onEnterStage, onExitStage, layoutKey,
}: {
  readonly ctx: V4Ctx;
  readonly id: string;
  readonly panel: ThreadPanel;
  readonly updatePanel: UpdatePanel;
  readonly focusPane: (id: string) => void;
  readonly visible: boolean;
  readonly compact: boolean;
  readonly isPrimaryThread: boolean;
  readonly openExternalFile: (path: string) => void;
  readonly openFile: (path: string, line?: number) => void;
  readonly composerDraft: { readonly nonce: number; readonly text: string } | null;
  readonly onEnterStage: (url?: string | null) => void;
  readonly onExitStage: (keepOpen?: boolean) => void;
  readonly layoutKey: string;
}) {
  const last = useRef<V4Ctx['snap'] | null>(null);
  if (visible) last.current = workspace.snap;
  const snap = last.current;
  if (!snap) return null;
  const { mode } = panel;
  const activeTool: ToolId = panel.tool ?? 'terminal';
  const full = panel.full || compact;
  const spec = MODES.find((m) => m.id === mode) ?? MODES[0]!;
  const setMode = (next: ModeId) => updatePanel(id, next === 'engineering' ? toolPanel(activeTool) : { mode: next, tool: null, appStage: false });
  const openTool = (next: ToolId) => updatePanel(id, { ...toolPanel(next), ...(next !== 'browser' ? { appStage: false } : {}) });
  const closePanel = () => onExitStage(false);
  const checkpoints = snap.recoveryCheckpoints.filter((c) => c.conversationId === id);
  const awaiting = checkpoints.filter((c) => c.status === 'AWAITING_APPROVAL').length;
  const ctx = {
    ...workspace,
    snap: {
      ...snap,
      activeConversationId: id,
      recoveryCheckpoints: checkpoints,
    },
  };
  const showBrowser = mode === 'engineering' && activeTool === 'browser';
  const showTerminal = mode === 'engineering' && activeTool === 'terminal';
  const showChanges = mode === 'engineering' && activeTool === 'changes';
  const showAgents = mode === 'engineering' && activeTool === 'agents';
  const showDeploy = mode === 'engineering' && activeTool === 'deploy';
  const keepTerminalMounted = panel.terminal || showTerminal;
  const inAppStage = Boolean(visible && showBrowser && full && panel.appStage);
  const thread = snap.conversations.find((c) => c.conversationId === id);
  const lastTurn = thread?.turns.at(-1);
  const stageWorking = Boolean(thread?.isWorking);
  const stageProvider = lastTurn?.providerId ?? thread?.providerId ?? snap.activeModelConfig.providerId;
  const stageActiveStep = stageWorking && lastTurn ? lastTurn.steps.findLast((s) => s.detail === 'Running' && s.ok === undefined) : undefined;
  const stageStatusLine = stageActiveStep
    ? stepLine(stageActiveStep, true)
    : stageWorking
      ? `${providerLabel(stageProvider)} is coding…`
      : '';
  const toggleChat = () => {
    if (inAppStage) { onExitStage(true); return; }
    updatePanel(id, compact ? { open: false, full: false, appStage: false } : { full: !panel.full, appStage: false });
  };
  const chatLabel = inAppStage ? 'Back to chat & build stream' : full ? 'Show conversation' : 'Hide conversation';

  return (
    <section
      className={`artifact ${showBrowser && visible ? 'tool-open' : ''}${inAppStage ? ' is-app-stage' : ''}`}
      aria-label={inAppStage ? 'Live app workspace' : `${spec.title} panel`}
      hidden={!visible}
      data-conversation={id}
      data-app-stage={inAppStage || undefined}
      data-testid={inAppStage ? 'app-stage' : undefined}
    >
      {visible ? (
        <div className={`mode-switcher${inAppStage ? ' is-stage' : ''}`} role="toolbar" aria-label="Workspace tools">
          <button
            type="button"
            className={inAppStage ? 'btn small app-stage-chat-btn' : 'icon-btn'}
            onClick={toggleChat}
            title={chatLabel}
            aria-label={chatLabel}
            aria-expanded={!full}
            data-testid={inAppStage ? 'stage-exit-chat' : 'chat-toggle'}
          >
            {full ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={16} />}
            {inAppStage ? <span>Chat</span> : null}
          </button>
          <div className="surface-tabs" role="tablist" aria-label="Thread tools">
            <button
              type="button"
              role="tab"
              aria-selected={showTerminal}
              className={`surface-tab ${showTerminal ? 'selected' : ''}`}
              title="Terminal (⌘J)"
              data-testid="tool-terminal"
              onClick={() => openTool('terminal')}
            >
              <Icon name="terminal" />
              <span>Terminal</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showBrowser}
              className={`surface-tab ${showBrowser ? 'selected' : ''}`}
              title="Browser"
              data-testid="tool-browser"
              onClick={() => openTool('browser')}
            >
              <Icon name="commons" />
              <span>Browser</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={showChanges}
              className={`surface-tab ${showChanges ? 'selected' : ''}`}
              title="Agent changes and diffs"
              data-testid="eng-tab-changes"
              onClick={() => openTool('changes')}
            >
              <Icon name="git" />
              <span>Changes</span>
              {awaiting > 0 ? <span className="change-count">{awaiting}</span> : null}
            </button>
            {showAgents ? (
              <button type="button" role="tab" aria-selected className="surface-tab selected" data-testid="eng-tab-agents" onClick={() => openTool('agents')}>
                <Icon name="cpu" />
                <span>Agents</span>
              </button>
            ) : null}
            {showDeploy ? (
              <button type="button" role="tab" aria-selected className="surface-tab selected" data-testid="eng-tab-deploy">
                <Icon name="server" />
                <span>Put it online</span>
              </button>
            ) : null}
            {mode !== 'engineering' ? (
              <button type="button" role="tab" aria-selected className="surface-tab selected" data-testid={`mode-${mode}`} onClick={() => setMode(mode)}>
                <Icon name={spec.icon} />
                <span>{spec.title}</span>
              </button>
            ) : null}
          </div>
          <span className="stretch" />
          <button type="button" className="icon-btn" title="Select browser element" aria-label="Select browser element" data-testid="pick-element"
            onClick={() => {
              // The picked element lands in the active conversation, so this pane takes focus first.
              if (canPickElements()) { focusPane(id); requestElementPick(id); }
              else ctx.toast('Picking elements needs the SkimpCode desktop app.');
            }}>
            <Icon name="pointer" />
          </button>
          <MoreMenu ctx={ctx} onOpen={openTool} mode={mode} onMode={setMode} tool={panel.tool} />
          <button type="button" className="icon-btn" onClick={closePanel} title="Close panel" aria-label="Close panel" data-testid="panel-close">
            <Icon name="x" />
          </button>
        </div>
      ) : null}
      {showBrowser ? (
        <Activity mode={visible ? 'visible' : 'hidden'}>
          <ToolDock
            ctx={ctx}
            tool="browser"
            onClose={closePanel}
            hideHead
            layoutKey={`${layoutKey}:${inAppStage ? (stageWorking ? 'sw' : 's') : 'p'}`}
            stageMode={inAppStage}
            stageUrl={panel.stageUrl}
            onToggleStage={() => (inAppStage ? onExitStage(true) : onEnterStage(panel.stageUrl))}
            onReadyUrl={(readyUrl) => {
              if (!panel.appStage) requestAppStage(id, readyUrl);
            }}
          />
        </Activity>
      ) : null}
      {inAppStage ? (
        <div className="app-stage-dock" data-testid="app-stage-dock">
          {stageWorking && stageStatusLine ? (
            <div className={`app-stage-ticker${stageProvider === 'bloody-skimmer' ? ' is-bloody' : ''}`} role="status" data-testid="app-stage-ticker">
              <span className="app-stage-ticker-avatar">
                <ProviderMark providerId={stageProvider} working />
              </span>
              <span className="app-stage-ticker-line">{stageStatusLine}</span>
              <button type="button" className="btn small" onClick={() => onExitStage(true)}>
                Show live build
              </button>
            </div>
          ) : null}
          <ThreadComposer
            ctx={ctx}
            thread={thread}
            modeTitle="Live App"
            composerDraft={composerDraft}
            openFile={(p) => openFile(p)}
            openTool={openTool}
          />
        </div>
      ) : null}
      <div className="surface-shell" role="tabpanel" aria-label={spec.title}>
        {keepTerminalMounted ? (
          <ThreadTerminal
            ctx={ctx}
            conversationId={id}
            visible={visible && showTerminal}
            isPrimaryThread={isPrimaryThread}
            onClose={closePanel}
          />
        ) : null}
        {visible && showChanges ? (
          <div className="v4-surface">
            <ChangesPane ctx={ctx} focusCheckpoint={panel.change ?? null} openExternalFile={openExternalFile} />
          </div>
        ) : null}
        {visible && showAgents ? (
          <div className="v4-surface v4-agents-surface">
            <BackgroundAgents />
          </div>
        ) : null}
        {visible && showDeploy ? (
          <div className="v4-surface">
            <Suspense fallback={null}><DeployPanel key={snap.project.repoPath} ctx={ctx} /></Suspense>
          </div>
        ) : null}
        <Activity mode={visible && mode !== 'engineering' ? 'visible' : 'hidden'}>
          {mode === 'creative' ? <CreativeSurface ctx={ctx} /> : null}
        </Activity>
      </div>
    </section>
  );
// Ignore unrelated streams and project changes while hidden. Local shell state remains live.
}, (prev, next) => !prev.visible && !next.visible);

/** Tells a screen reader, once, that the open conversation's turn ended and how. */
function TurnEnd({ thread }: { readonly thread: ConversationThread | undefined }) {
  const [said, setSaid] = useState('');
  const before = useRef({ id: thread?.conversationId, working: false });
  const working = Boolean(thread?.isWorking);
  useEffect(() => {
    const was = before.current;
    before.current = { id: thread?.conversationId, working };
    const last = thread?.turns[thread.turns.length - 1];
    if (working || was.id !== thread?.conversationId) setSaid('');
    else if (was.working) setSaid(last?.lifecycleState === 'FAILED' ? `The turn failed. ${last.error ?? ''}`.trim().slice(0, 200) : 'The turn is done.');
  }, [thread?.conversationId, working]); // eslint-disable-line react-hooks/exhaustive-deps
  return <p className="sr-only" role="status">{said}</p>;
}

/**
 * Stick a scroll box to the bottom while content streams in, and let go the moment the reader scrolls up
 * (any upward wheel, or 20px of upward scroll). Back within 32px of the bottom, or `jump()`, re-sticks.
 * `deps` change on every chunk; `resetKey` (the conversation) re-sticks on switch; `above` counts the older
 * messages still to be drawn, whose arrival must not move the reader.
 */
export function useStreamScroll(ref: RefObject<HTMLElement | null>, deps: readonly unknown[], resetKey?: string, above = 0) {
  const stuck = useRef(true);
  const last = useRef(0);

  const [away, setAway] = useState(false);
  // How tall it was when the reader let go: what is below that is new to them.
  const heldAt = useRef(0);
  const [unread, setUnread] = useState(0);
  const setStuck = (v: boolean) => { stuck.current = v; setAway(!v); setUnread(0); heldAt.current = ref.current?.scrollHeight ?? 0; };
  const scrollRaf = useRef<number | null>(null);
  const toBottom = () => {
    const el = ref.current;
    if (!el || el.firstElementChild?.classList.contains('thread-welcome')) return;
    el.scrollTop = el.scrollHeight;
    last.current = el.scrollTop;
  };
  const scheduleBottom = () => {
    if (scrollRaf.current !== null) return;
    scrollRaf.current = requestAnimationFrame(() => {
      scrollRaf.current = null;
      if (stuck.current) {
        if (ref.current?.contains(document.activeElement) &&
            document.activeElement?.closest('.activity-line[aria-expanded=true], .activity-panel')) {
          if (ref.current.scrollHeight - ref.current.scrollTop - ref.current.clientHeight > 32) setStuck(false);
          return;
        }
        toBottom();
      }
    });
  };
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.target instanceof Element && e.target.closest('.activity-panel')) return;
      if (e.deltaY < 0 && stuck.current && el.scrollHeight > el.clientHeight) setStuck(false);
    };
    const onScroll = () => {
      const up = last.current - el.scrollTop;
      const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      // At the bottom stays stuck, including when the content shrank and the browser pulled the scroll up with it.
      if (fromBottom <= 32) { if (!stuck.current && up <= 0) setStuck(true); }
      else if (up >= 20 && stuck.current) setStuck(false);
      last.current = el.scrollTop;
    };
    el.addEventListener('wheel', onWheel, { passive: true });
    el.addEventListener('scroll', onScroll, { passive: true });
    // Resizing the split, reopening chat and wrapping the composer can all move the last line.
    const observer = new ResizeObserver(() => {
      if (!el.clientHeight) return;
      if (stuck.current) toBottom();
      else if (el.scrollHeight <= el.clientHeight) setStuck(true);
    });
    observer.observe(el);
    return () => {
      if (scrollRaf.current !== null) { cancelAnimationFrame(scrollRaf.current); scrollRaf.current = null; }
      observer.disconnect();
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('scroll', onScroll);
    };
  }, [ref]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { setStuck(true); toBottom(); }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (stuck.current) toBottom(); }, [above]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (stuck.current) { scheduleBottom(); return; }
    const el = ref.current;
    // ponytail: counts by height, so opening a panel meanwhile counts too. Count the text itself if that ever misleads.
    if (el) setUnread(Math.max(0, Math.round((el.scrollHeight - heldAt.current) / (parseFloat(getComputedStyle(el).lineHeight) || 20))));
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  return { away, unread, jump: () => { setStuck(true); toBottom(); } };
}

/** One conversation in its own small window (`?surface=popout`): the chat and its composer, nothing else. */
export function PopoutConversation({ ctx, conversationId }: { readonly ctx: V4Ctx; readonly conversationId: string }) {
  const thread = ctx.snap.conversations.find((c) => c.conversationId === conversationId);
  useEffect(() => {
    document.title = thread ? `${thread.title || 'Conversation'} · SkimpCode` : 'SkimpCode';
  }, [thread]);
  const elsewhere = useCallback(() => ctx.toast('Open files and changes from the main SkimpCode window.'), [ctx]);
  if (!thread) return <div className="v4-popout-empty">{ctx.snap.conversations.length ? 'This conversation is no longer available.' : 'Loading…'}</div>;
  return (
    <Conversation
      ctx={ctx}
      mode="engineering"
      composerDraft={null}
      railOpen={false}
      toggleRail={elsewhere}
      paneOpen={false}
      togglePane={elsewhere}
      openFile={elsewhere}
      showChange={elsewhere}
      conversationId={conversationId}
      popout
    />
  );
}

/** Agents SkimpCode can keep several logins for; when one runs out, the next signed-in login takes the turn. */
const MULTI_LOGIN = new Set(['claude-code', 'codex']);

/** Opens Terminal on a fresh login (reusing one added earlier but never signed in). */
async function signInAnother(ctx: V4Ctx, agent: string) {
  const desk = islxDesktop();
  if (!desk) return;
  try {
    const spare = (await desk.agentLogins(agent)).find((a) => a.id !== 'default' && a.status === 'signed-out');
    const id = spare?.id ?? (await desk.addAgentAccount(agent, '')).account.id;
    await desk.signInAgentAccount(agent, id);
    window.dispatchEvent(new Event('islx:provider-settings-changed'));
    ctx.toast(`Finish signing in in Terminal, then choose Retry and pin for that login.`);
  } catch (err) {
    ctx.toast(`Could not open sign-in: ${errText(err)}`);
  }
}
