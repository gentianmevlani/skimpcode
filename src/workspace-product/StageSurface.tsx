import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronRight,
  Eye,
  FileCode2,
  FileDiff,
  Lock,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Square,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import {
  ASSURANCE_CLASS_LABELS,
  assuranceToneClass,
  type ApprovalGrantScopeMode,
  type CheckpointSummary,
  type ConversationTurn,
  type PendingApprovalItem,
  type ReceiptVerifyResponse,
  type RollbackPreviewReport,
  type StructuredDiffLine,
  type StructuredFileDiff,
  type WorkspaceHostClient,
  type WorkspaceSnapshot,
} from './workspaceClient';
import { Questionnaire, StageTrace, clarificationQuestions, clarificationReply, isTurnWorking } from './StageAgent';
import { CodeView, FileExplorer } from './StageFiles';

export type ContextualInspectorTabId = 'diff' | 'receipt' | 'file' | 'witness';

export interface StageInspectorOpenRequest {
  readonly nonce: number;
  readonly tab: ContextualInspectorTabId;
  readonly filePath?: string;
  readonly line?: number;
  readonly checkpointId?: string;
  readonly turnId?: string;
  /** From the topbar Files button: close the pane if it already shows this tab. */
  readonly toggle?: boolean;
}

interface QuickIntentItem {
  readonly title: string;
  readonly description: string;
  readonly prompt: string;
}

const NATURAL_QUICK_INTENTS: readonly QuickIntentItem[] = [
  {
    title: 'SLA credit',
    description: 'Runs verified integer billing capability with cryptographic receipt',
    prompt: 'Compute deterministic SLA credit monthlyCents=50000 downtimeMinutes=90',
  },
  {
    title: 'Edit a file',
    description: 'Applies scoped live-checkout edit with transactional checkpoint',
    prompt: 'Update @README.md with a concise note on Flow Mode checkpoints',
  },
  {
    title: 'Explain the codebase',
    description: 'Reads repository modules directly without cold git worktrees',
    prompt: 'Explain how capability resolution and recovery checkpoints coordinate in this repo',
  },
  {
    title: 'Check the preview',
    description: 'Executes 7-stage B7 witness check against local preview surface',
    prompt: 'Verify browser preview http://127.0.0.1:4173/dashboard selector=#root',
  },
  {
    title: 'Audit discovery',
    description: 'Evaluates canonical metadata and structured schema invariants',
    prompt: 'Run website discovery audit on islx.dev',
  },
  {
    title: 'Undo last change',
    description: 'Reverts latest checkpoint while preserving unrelated edits',
    prompt: 'Undo the changes from the previous turn',
  },
];

interface SplitDiffPair {
  readonly leftLine: number | null;
  readonly leftText: string;
  readonly leftType: 'context' | 'del' | 'empty';
  readonly rightLine: number | null;
  readonly rightText: string;
  readonly rightType: 'context' | 'add' | 'empty';
}

function buildSideBySidePairs(lines: readonly StructuredDiffLine[]): SplitDiffPair[] {
  const pairs: SplitDiffPair[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i]!;
    if (cur.type === 'context') {
      pairs.push({
        leftLine: cur.oldLine,
        leftText: cur.text,
        leftType: 'context',
        rightLine: cur.newLine,
        rightText: cur.text,
        rightType: 'context',
      });
      i += 1;
      continue;
    }

    const dels: StructuredDiffLine[] = [];
    const adds: StructuredDiffLine[] = [];
    while (i < lines.length && lines[i]!.type === 'del') {
      dels.push(lines[i]!);
      i += 1;
    }
    while (i < lines.length && lines[i]!.type === 'add') {
      adds.push(lines[i]!);
      i += 1;
    }
    const maxLen = Math.max(dels.length, adds.length);
    for (let k = 0; k < maxLen; k += 1) {
      const d = dels[k];
      const a = adds[k];
      pairs.push({
        leftLine: d ? d.oldLine : null,
        leftText: d ? d.text : '',
        leftType: d ? 'del' : 'empty',
        rightLine: a ? a.newLine : null,
        rightText: a ? a.text : '',
        rightType: a ? 'add' : 'empty',
      });
    }
  }
  return pairs;
}

const INSPECTOR_TABS: readonly { readonly id: ContextualInspectorTabId; readonly label: string }[] = [
  { id: 'diff', label: 'Diff' },
  { id: 'receipt', label: 'Receipt' },
  { id: 'file', label: 'Files' },
  { id: 'witness', label: 'Witness' },
];


type ReadoutValue = string | number | boolean | null;

/** Deterministic capability outputs are usually flat records; those read better as a readout grid than as JSON. */
function isFlatReadout(value: unknown): value is Record<string, ReadoutValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const entries = Object.values(value);
  return (
    entries.length > 0 &&
    entries.length <= 16 &&
    entries.every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))
  );
}

/**
 * Tokenizes assistant text so `path/to/file.ext`, `path/to/file.ext:12`, and
 * markdown `[label](file:///...#L10)` links render as interactive `file:line` pills.
 */
function renderProseWithFilePills(
  text: string,
  repoFiles: readonly string[],
  onOpenFile: (relPath: string, line?: number) => void,
) {
  const knownSet = new Set(repoFiles);
  const parts: Array<
    | { readonly kind: 'text'; readonly value: string }
    | { readonly kind: 'file'; readonly relPath: string; readonly line?: number; readonly label: string }
  > = [];

  const tokenRx =
    /\[([^\]]+)\]\(file:\/\/[^)#]+(?:#L(\d+)(?:-L\d+)?)?\)|`([a-zA-Z0-9_./-]+\.[a-zA-Z0-9]{1,8})(?::(\d+))?`|\b([a-zA-Z0-9_./-]+\/[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8})(?::(\d+))?\b/g;

  let lastIdx = 0;
  for (const m of text.matchAll(tokenRx)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      parts.push({ kind: 'text', value: text.slice(lastIdx, idx) });
    }
    if (m[1]) {
      const label = m[1];
      const line = m[2] ? Number(m[2]) : undefined;
      parts.push({
        kind: 'file',
        relPath: label.replace(/^@/, ''),
        line,
        label: line ? `${label}:${line}` : label,
      });
    } else if (m[3]) {
      const rel = m[3];
      const line = m[4] ? Number(m[4]) : undefined;
      if (rel.includes('/') || knownSet.has(rel) || /\.(ts|tsx|mjs|js|md|json|css|isl)$/i.test(rel)) {
        parts.push({
          kind: 'file',
          relPath: rel,
          line,
          label: line ? `${rel}:${line}` : rel,
        });
      } else {
        parts.push({ kind: 'text', value: m[0] });
      }
    } else if (m[5]) {
      const rel = m[5];
      const line = m[6] ? Number(m[6]) : undefined;
      parts.push({
        kind: 'file',
        relPath: rel,
        line,
        label: line ? `${rel}:${line}` : rel,
      });
    }
    lastIdx = idx + m[0].length;
  }
  if (lastIdx < text.length) {
    parts.push({ kind: 'text', value: text.slice(lastIdx) });
  }

  return parts.map((part, idx) => {
    if (part.kind === 'file') {
      return (
        <button
          key={`fp_${idx}_${part.label}`}
          type="button"
          data-testid="file-pill"
          className="islx-stage-file-pill islx-ws-tabular"
          onClick={() => onOpenFile(part.relPath, part.line)}
        >
          <FileCode2 size={11} strokeWidth={1.7} aria-hidden="true" />
          {part.label}
        </button>
      );
    }
    return <span key={`tx_${idx}`}>{part.value}</span>;
  });
}

export function StageSurface({
  client,
  snapshot,
  inspectorRequest = null,
  composerFocusRequest = null,
  composerDraftRequest = null,
}: {
  readonly client: WorkspaceHostClient;
  readonly snapshot: WorkspaceSnapshot;
  readonly inspectorRequest?: StageInspectorOpenRequest | null;
  /** Nonce bumped by the shell's Cmd/Ctrl+K: focus the composer. */
  readonly composerFocusRequest?: number | null;
  /** A drafted first ask (e.g. after starting a template): fills the composer, the owner sends it. */
  readonly composerDraftRequest?: { readonly nonce: number; readonly text: string } | null;
}) {
  const [composerText, setComposerText] = useState('');
  const [pinnedChips, setPinnedChips] = useState<string[]>([]);
  const [promptHistory, setPromptHistory] = useState<string[]>([]);
  const [historyCursor, setHistoryCursor] = useState<number>(-1);
  const [submitting, setSubmitting] = useState(false);
  const [feedbackBanner, setFeedbackBanner] = useState<{
    readonly tone: 'ok' | 'warn' | 'bad';
    readonly text: string;
    readonly redoRollbackId?: string;
  } | null>(null);

  // @file autocomplete state
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [mentionAnchor, setMentionAnchor] = useState<number>(0);
  const [mentionIndex, setMentionIndex] = useState<number>(0);

  // Power-user optional Advanced popover (closed by default; zero Stage form clutter!)
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [executionMode, setExecutionMode] = useState<'interactive' | 'isolated'>('interactive');
  const [tierHint, setTierHint] = useState<'auto' | 'fast_islx' | 'frontier'>('auto');
  const [inlineBindingsText, setInlineBindingsText] = useState('');

  // Per-turn collapsed disclosures
  const [answeredClarifications, setAnsweredClarifications] = useState<Readonly<Record<string, true>>>({});
  const [expandedCapitalTurnIds, setExpandedCapitalTurnIds] = useState<Record<string, boolean>>({});
  const [crystallizeTurn, setCrystallizeTurn] = useState<ConversationTurn | null>(null);
  const [crystallizeCapId, setCrystallizeCapId] = useState('');
  const [crystallizeCode, setCrystallizeCode] = useState('');
  const [crystallizeError, setCrystallizeError] = useState<string | null>(null);

  // On-demand Right Contextual Inspector (`0px` / unmounted when closed!)
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<ContextualInspectorTabId>('diff');
  const [inspectedTurnId, setInspectedTurnId] = useState<string | null>(null);
  const [inspectedCheckpointId, setInspectedCheckpointId] = useState<string | null>(null);
  const [inspectedFilePath, setInspectedFilePath] = useState<string | null>(null);
  const [inspectedFileLine, setInspectedFileLine] = useState<number | undefined>(undefined);
  const [inspectedFileContent, setInspectedFileContent] = useState<string>('');
  const [inspectedFileLoading, setInspectedFileLoading] = useState(false);
  const [rollbackPreview, setRollbackPreview] = useState<RollbackPreviewReport | null>(null);
  const [receiptVerifyResult, setReceiptVerifyResult] = useState<ReceiptVerifyResponse | null>(null);
  const [verifyingReceipt, setVerifyingReceipt] = useState(false);

  // Browser Witness tab controls inside Contextual Inspector
  const [witnessUrl, setWitnessUrl] = useState('http://127.0.0.1:4173/dashboard');
  const [witnessSelector, setWitnessSelector] = useState('#root');
  const [witnessGoal, setWitnessGoal] = useState('Verify primary workspace action');

  // Elapsed timer for active execution
  const [elapsedSec, setElapsedSec] = useState(0);

  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const threadEndRef = useRef<HTMLDivElement | null>(null);

  const activeThread = useMemo(
    () =>
      snapshot.conversations.find((c) => c.conversationId === snapshot.activeConversationId) ??
      snapshot.conversations[0],
    [snapshot.activeConversationId, snapshot.conversations],
  );

  const turns = activeThread?.turns ?? [];

  // Explorer status letters: committed checkpoints mark files, rollbacks clear them.
  const changedFiles = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of turns) {
      const c = t.checkpoint;
      if (!c) continue;
      for (const f of c.affectedFiles) {
        if (c.status === 'ROLLED_BACK') map.delete(f.relPath);
        else if (c.status === 'COMMITTED') map.set(f.relPath, f.status === 'added' ? 'A' : f.status === 'deleted' ? 'D' : 'M');
      }
    }
    return map;
  }, [turns]);
  const lastTurn = turns[turns.length - 1] ?? null;
  const pendingApprovals = snapshot.pendingApprovals;

  // Live elapsed timer while turn is working
  useEffect(() => {
    if (!activeThread?.isWorking) {
      setElapsedSec(0);
      return;
    }
    const startMs = activeThread.activeStartedAt ? Date.parse(activeThread.activeStartedAt) : Date.now();
    const tick = () => {
      setElapsedSec(Math.max(0, Number(((Date.now() - startMs) / 1000).toFixed(1))));
    };
    tick();
    const id = setInterval(tick, 100);
    return () => clearInterval(id);
  }, [activeThread?.activeStartedAt, activeThread?.isWorking]);

  // Keep latest turn, inline approval cards, and checkpoint cards fully visible above composer dock
  useEffect(() => {
    const scrollToBottom = () => {
      const container = scrollContainerRef.current;
      if (container) {
        container.scrollTop = container.scrollHeight;
      }
    };
    scrollToBottom();
    const raf = requestAnimationFrame(scrollToBottom);
    return () => cancelAnimationFrame(raf);
  }, [
    turns.length,
    pendingApprovals.length,
    lastTurn?.lifecycleState,
    // Clarifications can land in a later update than the lifecycle change: bring the questions into view.
    Boolean(lastTurn?.clarification),
    lastTurn?.approvalId,
    lastTurn?.checkpoint?.status,
    feedbackBanner?.text,
  ]);

  // Handle file inspect requests triggered from Left Navigator
  useEffect(() => {
    if (!inspectorRequest) return;
    if (inspectorRequest.toggle && inspectorOpen && inspectorTab === inspectorRequest.tab) {
      setInspectorOpen(false);
      return;
    }
    setInspectorOpen(true);
    setInspectorTab(inspectorRequest.tab);
    if (inspectorRequest.checkpointId) {
      setInspectedCheckpointId(inspectorRequest.checkpointId);
    }
    if (inspectorRequest.turnId) {
      setInspectedTurnId(inspectorRequest.turnId);
    }
    if (inspectorRequest.filePath) {
      setInspectedFilePath(inspectorRequest.filePath);
      setInspectedFileLine(inspectorRequest.line);
    }
  }, [inspectorRequest]);

  useEffect(() => {
    if (composerFocusRequest) composerRef.current?.focus();
  }, [composerFocusRequest]);

  useEffect(() => {
    if (!composerDraftRequest) return;
    setComposerText(composerDraftRequest.text);
    composerRef.current?.focus();
  }, [composerDraftRequest]);

  // Load workspace file contents when File tab opens
  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== 'file' || !inspectedFilePath) return;
    let cancelled = false;
    setInspectedFileLoading(true);
    void client.readWorkspaceFile(inspectedFilePath).then((res) => {
      if (cancelled) return;
      setInspectedFileLoading(false);
      setInspectedFileContent(res.ok ? res.content : `// ${res.error ?? 'Unable to read file'}`);
    });
    return () => {
      cancelled = true;
    };
  }, [client, inspectedFilePath, inspectorOpen, inspectorTab]);

  // Load rollback preview when Split Diff tab opens on a checkpoint
  const activeInspectedCheckpoint: CheckpointSummary | null = useMemo(() => {
    if (inspectedCheckpointId) {
      const fromSnap = snapshot.recoveryCheckpoints.find((c) => c.checkpointId === inspectedCheckpointId);
      if (fromSnap) return fromSnap;
      const fromTurn = turns.find((t) => t.checkpoint?.checkpointId === inspectedCheckpointId)?.checkpoint;
      if (fromTurn) return fromTurn;
    }
    const latestWithCkpt = [...turns].reverse().find((t) => t.checkpoint)?.checkpoint;
    return latestWithCkpt ?? snapshot.recoveryCheckpoints[0] ?? null;
  }, [inspectedCheckpointId, snapshot.recoveryCheckpoints, turns]);

  useEffect(() => {
    if (!inspectorOpen || inspectorTab !== 'diff' || !activeInspectedCheckpoint) {
      setRollbackPreview(null);
      return;
    }
    if (
      activeInspectedCheckpoint.status === 'ROLLED_BACK' ||
      activeInspectedCheckpoint.status === 'AWAITING_APPROVAL'
    ) {
      setRollbackPreview(null);
      return;
    }
    let cancelled = false;
    void client.previewRollback(activeInspectedCheckpoint.checkpointId).then((preview) => {
      if (!cancelled) setRollbackPreview(preview);
    });
    return () => {
      cancelled = true;
    };
  }, [activeInspectedCheckpoint, client, inspectorOpen, inspectorTab]);

  // Escape peels back one layer per press: Advanced popover, then the inspector, then it denies the
  // first pending inline approval. Deny is the fail-closed action; Escape never approves anything.
  useEffect(() => {
    const onWinKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || mentionQuery !== null) return;
      if (advancedOpen) {
        e.preventDefault();
        setAdvancedOpen(false);
        return;
      }
      if (inspectorOpen) {
        e.preventDefault();
        setInspectorOpen(false);
        composerRef.current?.focus();
        return;
      }
      const firstPending = pendingApprovals[0];
      if (firstPending) {
        e.preventDefault();
        void client.respondToApproval(firstPending.approvalId, {
          approve: false,
          inputSource: 'keyboard',
          deliberateFocus: true,
        });
      }
    };
    window.addEventListener('keydown', onWinKeyDown);
    return () => window.removeEventListener('keydown', onWinKeyDown);
  }, [advancedOpen, client, inspectorOpen, mentionQuery, pendingApprovals]);

  // Filtered `@file` autocomplete candidates
  const mentionSuggestions = useMemo(() => {
    if (mentionQuery === null) return [];
    const q = mentionQuery.toLowerCase();
    return snapshot.repoFiles
      .filter((f) => (q ? f.toLowerCase().includes(q) : true))
      .slice(0, 8);
  }, [mentionQuery, snapshot.repoFiles]);

  const updateMentionFromValue = (val: string, caret: number) => {
    const uptoCaret = val.slice(0, caret);
    const match = uptoCaret.match(/(?:^|\s)@([a-zA-Z0-9_./-]*)$/);
    if (match) {
      setMentionQuery(match[1] ?? '');
      setMentionAnchor(caret - (match[1]?.length ?? 0) - 1);
      setMentionIndex(0);
    } else {
      setMentionQuery(null);
    }
  };

  const applyMentionSelection = (relPath: string) => {
    const el = composerRef.current;
    const caret = el?.selectionEnd ?? composerText.length;
    const before = composerText.slice(0, mentionAnchor);
    const after = composerText.slice(caret);
    const next = `${before}@${relPath} ${after.replace(/^\s+/, '')}`;
    setComposerText(next);
    setMentionQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
    });
  };

  const parseOptionalInlineBindings = (): Record<string, unknown> | null => {
    const raw = inlineBindingsText.trim();
    if (!raw) return null;
    const out: Record<string, unknown> = {};
    for (const pair of raw.split(/\s+/)) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const k = pair.slice(0, eq).trim();
      const v = pair.slice(eq + 1).trim();
      if (!k || !v) continue;
      out[k] = /^-?\d+(?:\.\d+)?$/.test(v) ? Number(v) : v.replace(/^["']|["']$/g, '');
    }
    return Object.keys(out).length > 0 ? out : null;
  };

  const submitCurrentPrompt = useCallback(
    async (overridePrompt?: string) => {
      const baseText = (overridePrompt ?? composerText).trim();
      const chipPrefix =
        overridePrompt === undefined && pinnedChips.length > 0
          ? `${pinnedChips.map((p) => `@${p.replace(/^@/, '')}`).join(' ')} `
          : '';
      const finalPrompt = `${chipPrefix}${baseText}`.trim();
      if (!finalPrompt || submitting) return;

      if (overridePrompt === undefined) {
        setPromptHistory((prev) => [baseText, ...prev.filter((p) => p !== baseText)].slice(0, 40));
        setHistoryCursor(-1);
        setComposerText('');
        setPinnedChips([]);
        setMentionQuery(null);
      }

      setSubmitting(true);
      setFeedbackBanner(null);
      try {
        await client.sendMessage({
          prompt: finalPrompt,
          conversationId: activeThread?.conversationId,
          executionMode,
          preferredModelTier: tierHint,
          inputs: parseOptionalInlineBindings(),
        });
      } finally {
        setSubmitting(false);
      }
    },
    [activeThread?.conversationId, client, composerText, executionMode, inlineBindingsText, pinnedChips, submitting, tierHint],
  );

  const handleComposerKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    // 1. Navigate `@file` autocomplete menu when open
    if (mentionQuery !== null && mentionSuggestions.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setMentionIndex((idx) => (idx + 1) % mentionSuggestions.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setMentionIndex((idx) => (idx - 1 + mentionSuggestions.length) % mentionSuggestions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        const chosen = mentionSuggestions[mentionIndex] ?? mentionSuggestions[0];
        if (chosen) applyMentionSelection(chosen);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setMentionQuery(null);
        return;
      }
    }

    // 2. CRITICAL SAFETY INVARIANT: Pressing Enter in composer submits composer ONLY — NEVER approves an approval card!
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!composerText.trim() && pinnedChips.length === 0) {
        return;
      }
      if (activeThread?.isWorking) {
        const text = composerText.trim();
        setComposerText('');
        void client.steerActiveSession('queue', text);
        return;
      }
      void submitCurrentPrompt();
      return;
    }

    // 3. Prompt history recall at start/end of textarea
    if (e.key === 'ArrowUp' && promptHistory.length > 0) {
      const el = e.currentTarget;
      if (el.selectionStart === 0 && el.selectionEnd === 0) {
        e.preventDefault();
        const nextIdx = Math.min(promptHistory.length - 1, historyCursor + 1);
        setHistoryCursor(nextIdx);
        setComposerText(promptHistory[nextIdx] ?? '');
      }
      return;
    }
    if (e.key === 'ArrowDown' && historyCursor >= 0) {
      const el = e.currentTarget;
      if (el.selectionEnd === composerText.length) {
        e.preventDefault();
        const nextIdx = historyCursor - 1;
        setHistoryCursor(nextIdx);
        setComposerText(nextIdx >= 0 ? (promptHistory[nextIdx] ?? '') : '');
      }
    }
  };

  const handleComposerDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const droppedFiles = Array.from(e.dataTransfer.files ?? []);
    const nextChips: string[] = [];
    for (const f of droppedFiles) {
      const maybePath = (f as File & { path?: string }).path ?? f.name;
      if (maybePath) nextChips.push(maybePath);
    }
    const textData = e.dataTransfer.getData('text/plain').trim();
    if (nextChips.length === 0 && textData && !textData.includes('\n') && textData.length < 180) {
      nextChips.push(textData.replace(/^@/, ''));
    }
    if (nextChips.length > 0) {
      setPinnedChips((prev) => [...new Set([...prev, ...nextChips])]);
    }
  };

  const handleInspectorTabKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const idx = INSPECTOR_TABS.findIndex((t) => t.id === inspectorTab);
    const last = INSPECTOR_TABS.length - 1;
    const nextIdx =
      e.key === 'ArrowRight' ? (idx + 1) % INSPECTOR_TABS.length
      : e.key === 'ArrowLeft' ? (idx - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : -1;
    if (nextIdx < 0) return;
    e.preventDefault();
    const next = INSPECTOR_TABS[nextIdx]!;
    setInspectorTab(next.id);
    e.currentTarget.querySelector<HTMLButtonElement>(`[data-tab="${next.id}"]`)?.focus();
  };

  const handleOpenDiffInspector = (turn: ConversationTurn) => {
    setInspectedTurnId(turn.turnId);
    if (turn.checkpoint) {
      setInspectedCheckpointId(turn.checkpoint.checkpointId);
    }
    setInspectorTab('diff');
    setInspectorOpen(true);
  };

  const handleOpenReceiptInspector = (turn: ConversationTurn) => {
    setInspectedTurnId(turn.turnId);
    setReceiptVerifyResult(null);
    setInspectorTab('receipt');
    setInspectorOpen(true);
  };

  const insertMention = (relPath: string) => {
    setComposerText((prev) => {
      const prefix = prev.trim().length > 0 && !prev.endsWith(' ') ? `${prev} ` : prev;
      return `${prefix}@${relPath} `;
    });
    composerRef.current?.focus();
  };

  const handleOpenFileOrDiff = (relPath: string, line?: number, turn?: ConversationTurn) => {
    if (turn?.checkpoint?.affectedFiles.some((f) => f.relPath === relPath)) {
      handleOpenDiffInspector(turn);
      return;
    }
    setInspectedFilePath(relPath);
    setInspectedFileLine(line);
    setInspectorTab('file');
    setInspectorOpen(true);
  };

  const handleUndoCheckpoint = async (checkpointId: string) => {
    setFeedbackBanner(null);
    const preview = await client.previewRollback(checkpointId);
    setRollbackPreview(preview);
    if (!preview.canRollback || preview.hasConflicts) {
      setInspectedCheckpointId(checkpointId);
      setInspectorTab('diff');
      setInspectorOpen(true);
      setFeedbackBanner({
        tone: 'bad',
        text: preview.reason ?? 'Rollback paused to protect overlapping user modifications. Inspect conflict details in Split Diff.',
      });
      return;
    }
    const res = await client.executeRollback(checkpointId);
    if (!res.ok) {
      setFeedbackBanner({
        tone: 'bad',
        text: res.reason ?? 'Rollback failed.',
      });
      return;
    }
    const restoredCount = res.rollback?.restoredFiles.length ?? preview.reversibleLocalMutations;
    setFeedbackBanner({
      tone: 'ok',
      text: `Restored ${restoredCount} file${restoredCount === 1 ? '' : 's'} cleanly${
        res.rollback?.preservedUserEdits ? ' (3-way reverse merge preserved concurrent user edits)' : ''
      } · receipt ${res.rollback?.receiptId ?? 'sealed'}.`,
      redoRollbackId: res.rollback?.rollbackId,
    });
  };

  const handleRedoRollback = async (rollbackId: string) => {
    const res = await client.redoRecovery(rollbackId);
    if (res.ok) {
      setFeedbackBanner({ tone: 'ok', text: 'Reapplied rolled-back changes cleanly.' });
    } else {
      setFeedbackBanner({ tone: 'warn', text: res.reason ?? 'Redo unavailable.' });
    }
  };

  const handleApprovalAction = async (
    card: PendingApprovalItem,
    approve: boolean,
    scopeMode: ApprovalGrantScopeMode,
    inputSource: 'keyboard' | 'pointer',
    deliberateFocus: boolean,
  ) => {
    const res = await client.respondToApproval(card.approvalId, {
      approve,
      grantScopeMode: scopeMode,
      inputSource,
      deliberateFocus,
    });
    if (!res.ok && res.reason) {
      setFeedbackBanner({ tone: 'warn', text: res.reason });
    }
  };

  const activeInspectedTurn: ConversationTurn | null = useMemo(() => {
    if (inspectedTurnId) {
      const found = turns.find((t) => t.turnId === inspectedTurnId || t.requestId === inspectedTurnId);
      if (found) return found;
    }
    return [...turns].reverse().find((t) => t.receipt || t.receiptId || t.capital) ?? turns[turns.length - 1] ?? null;
  }, [inspectedTurnId, turns]);

  const handleVerifyReceiptClick = async () => {
    if (!activeInspectedTurn) return;
    setVerifyingReceipt(true);
    try {
      const res = await client.verifyExecutionReceipt(
        activeInspectedTurn.receipt ?? activeInspectedTurn.capital?.receipt ?? null,
        activeInspectedTurn.receiptId ?? activeInspectedTurn.capital?.receiptId ?? null,
      );
      setReceiptVerifyResult(res);
    } finally {
      setVerifyingReceipt(false);
    }
  };

  const handleRunInspectorWitness = async (e: FormEvent) => {
    e.preventDefault();
    await client.runWitnessedPreviewCheck({
      url: witnessUrl,
      goal: witnessGoal,
      targetSelector: witnessSelector,
    });
  };

  const handleCrystallizeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!crystallizeTurn) return;
    setCrystallizeError(null);
    const res = await client.crystallizeFromTask({
      taskId: crystallizeTurn.requestId,
      capabilityId: crystallizeCapId,
      title: crystallizeTurn.prompt,
      candidateJs: crystallizeCode,
    });
    if (!res.ok) {
      setCrystallizeError(res.error ?? 'Admission gate rejected candidate.');
      return;
    }
    setCrystallizeTurn(null);
    setFeedbackBanner({
      tone: 'ok',
      text: `Admitted reusable capability ${res.capability?.key ?? crystallizeCapId} into @islx/capability-resolver.`,
    });
  };

  // Unlinked pending approvals (if host emitted an approval without an attached turn yet)
  const turnLinkedApprovalIds = new Set(turns.map((t) => t.approvalId).filter(Boolean));
  const standaloneApprovals = pendingApprovals.filter(
    (a) => !turnLinkedApprovalIds.has(a.approvalId) && !turns.some((t) => t.requestId === a.requestId),
  );

  const renderApprovalCard = (card: PendingApprovalItem) => {
    const onApprovePointer = (e: ReactMouseEvent<HTMLButtonElement>, scopeMode: ApprovalGrantScopeMode) => {
      // Distinguish real pointer clicks (detail > 0) and programmatic DOM .click() calls from unfocused Enter
      const isPointerOrAutomation = e.detail > 0 || document.activeElement === e.currentTarget || document.activeElement === document.body;
      void handleApprovalAction(card, true, scopeMode, 'pointer', isPointerOrAutomation);
    };

    const onApproveKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, scopeMode: ApprovalGrantScopeMode) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        const deliberatelyFocused =
          typeof document !== 'undefined' && document.activeElement === e.currentTarget;
        void handleApprovalAction(card, true, scopeMode, 'keyboard', deliberatelyFocused);
      }
    };

    return (
      <div
        key={card.approvalId}
        className="islx-stage-approval"
        data-testid="approval-card"
        role="region"
        aria-label="Inline authority approval request"
      >
        <div className="islx-stage-approval__head">
          <span className="islx-stage-approval__badge">
            <Lock size={12} strokeWidth={1.75} aria-hidden="true" />
            Approval needed
          </span>
          <span className="islx-ws-mono islx-ws-muted islx-ws-tabular">
            {card.operation ?? 'operation'} · {card.requiredScope}
          </span>
        </div>

        <div className="islx-stage-approval__target islx-ws-mono">{card.affectedResource ?? card.capabilityKey}</div>
        <p className="islx-stage-approval__reason">{card.reason ?? card.behavioralSummary}</p>

        {card.consequences ? (
          <div className="islx-stage-approval__consequence">{card.consequences}</div>
        ) : null}

        {card.taintedOriginWarning ? (
          <div className="islx-stage-approval__taint">
            <AlertTriangle size={12} strokeWidth={1.75} aria-hidden="true" />
            <span>{card.taintedOriginWarning}</span>
          </div>
        ) : null}

        <div className="islx-stage-approval__actions">
          <button
            type="button"
            className="islx-stage-btn is-ember"
            data-testid="approval-approve-btn"
            onClick={(e) => onApprovePointer(e, 'single_use')}
            onKeyDown={(e) => onApproveKeyDown(e, 'single_use')}
          >
            <Check size={12} strokeWidth={1.9} aria-hidden="true" />
            Approve once
          </button>

          <button
            type="button"
            className="islx-stage-btn"
            data-testid="approval-approve-turn-btn"
            onClick={(e) => onApprovePointer(e, 'turn_scoped')}
            onKeyDown={(e) => onApproveKeyDown(e, 'turn_scoped')}
          >
            Approve for turn
          </button>

          {card.supportsScopedGrant !== false ? (
            <button
              type="button"
              className="islx-stage-btn"
              data-testid="approval-approve-session-btn"
              onClick={(e) => onApprovePointer(e, 'session_scoped')}
              onKeyDown={(e) => onApproveKeyDown(e, 'session_scoped')}
            >
              Approve for session
            </button>
          ) : null}

          <button
            type="button"
            className="islx-stage-btn is-ghost"
            data-testid="approval-deny-btn"
            onClick={() => void handleApprovalAction(card, false, 'single_use', 'pointer', true)}
          >
            Deny <kbd className="islx-kbd">Esc</kbd>
          </button>
        </div>

        {card.proposalHash ? (
          <div className="islx-stage-approval__foot islx-ws-mono islx-ws-tabular">
            sha256:{card.proposalHash.slice(0, 16)}
          </div>
        ) : null}
      </div>
    );
  };

  const latestWitness = snapshot.witnessHistory[0] ?? null;

  return (
    <div className={`islx-stage-layout ${inspectorOpen ? 'has-inspector' : ''}`}>
      {/* Dominant Central Conversational Execution Column */}
      <section className="islx-stage-center" aria-label="Conversational execution thread">
        <div ref={scrollContainerRef} className="islx-stage-scroll">
          <div className="islx-stage-column">
            {feedbackBanner ? (
              <div className={`islx-stage-banner is-${feedbackBanner.tone}`} role="status">
                <span>{feedbackBanner.text}</span>
                <div className="islx-stage-banner__actions">
                  {feedbackBanner.redoRollbackId ? (
                    <button
                      type="button"
                      className="islx-ws-mini-btn"
                      onClick={() => void handleRedoRollback(feedbackBanner.redoRollbackId!)}
                    >
                      <RotateCcw size={11} strokeWidth={1.7} aria-hidden="true" /> Redo
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="islx-ws-icon-btn"
                    aria-label="Dismiss notification"
                    onClick={() => setFeedbackBanner(null)}
                  >
                    <X size={12} strokeWidth={1.7} />
                  </button>
                </div>
              </div>
            ) : null}

            {turns.length === 0 && standaloneApprovals.length === 0 ? (
              <div className="islx-stage-empty">
                <h1 className="islx-stage-empty__title">What do you need?</h1>
                <div className="islx-stage-intents">
                  {NATURAL_QUICK_INTENTS.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      className="islx-stage-intent-row"
                      title={item.description}
                      onClick={() => {
                        void submitCurrentPrompt(item.prompt);
                      }}
                    >
                      {item.title}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="islx-stage-intent-row"
                    onClick={() => {
                      setInspectorTab('witness');
                      setInspectorOpen(true);
                    }}
                  >
                    Browser witness
                  </button>
                </div>
              </div>
            ) : (
              <div className="islx-stage-turns" role="log" aria-label="Conversation">
                {turns.map((turn) => {
                  const working = isTurnWorking(turn);
                  const clarQuestions = turn.clarification ? clarificationQuestions(turn.clarification) : null;
                  // The questionnaire carries the host's question; don't print it twice.
                  const proseIsQuestion = Boolean(
                    clarQuestions?.some((q) => q.title.trim() === turn.assistantText.trim()),
                  );
                  const capitalExpanded = Boolean(expandedCapitalTurnIds[turn.turnId]);
                  const linkedApproval = pendingApprovals.find(
                    (a) => a.approvalId === turn.approvalId || a.requestId === turn.requestId,
                  );
                  const ckpt = turn.checkpoint;
                  const hasModifiedFiles = Boolean(ckpt && ckpt.affectedFiles.length > 0);
                  const totalAdditions = ckpt?.affectedFiles.reduce((s, f) => s + f.additions, 0) ?? 0;
                  const totalDeletions = ckpt?.affectedFiles.reduce((s, f) => s + f.deletions, 0) ?? 0;

                  return (
                    <article key={turn.turnId} className="islx-stage-turn" data-lifecycle={turn.lifecycleState}>
                      {/* User Prompt Bubble */}
                      <div className="islx-stage-turn__user">
                        <div className="islx-stage-turn__prompt selectable">{turn.prompt}</div>
                      </div>

                      {/* Assistant Execution & Response Body */}
                      <div className="islx-stage-turn__assistant">
                        {/* Step trace: shimmer while working, step count + wall time once settled */}
                        {working || turn.steps.length > 0 || turn.executionPath ? <StageTrace turn={turn} /> : null}

                        {/* Assistant Prose with Clickable file:line Pills */}
                        {turn.assistantText && !proseIsQuestion ? (
                          <div className="islx-stage-turn__prose selectable">
                            {renderProseWithFilePills(
                              turn.output !== null && turn.output !== undefined && !turn.witness
                                ? turn.assistantText
                                    .replace(/```(?:json)?[\s\S]*?```/gi, '')
                                    .replace(/:\s*$/, '.')
                                    .trim()
                                : turn.assistantText,
                              snapshot.repoFiles,
                              (rel, line) => handleOpenFileOrDiff(rel, line, turn),
                            )}
                          </div>
                        ) : null}

                        {/* Deterministic Structured Output */}
                        {turn.output !== null && turn.output !== undefined && !turn.witness ? (
                          isFlatReadout(turn.output) ? (
                            <dl className="islx-stage-readout selectable islx-ws-tabular" aria-label="Deterministic output">
                              {Object.entries(turn.output).map(([field, value]) => (
                                <div
                                  key={field}
                                  // ponytail: length heuristic for wide values (ids, keys); measure text if outputs get exotic
                                  className={`islx-stage-readout__cell ${String(value).length > 14 ? 'is-wide' : ''}`}
                                >
                                  <dt>{field}</dt>
                                  <dd className="islx-ws-mono">{value === null ? 'null' : String(value)}</dd>
                                </div>
                              ))}
                            </dl>
                          ) : (
                            <pre className="islx-stage-output selectable islx-ws-tabular">
                              {typeof turn.output === 'string' ? turn.output : JSON.stringify(turn.output, null, 2)}
                            </pre>
                          )
                        ) : null}

                        {/* Error Banner if Failed */}
                        {turn.error ? (
                          <div className="islx-stage-error">
                            <ShieldAlert size={13} strokeWidth={1.7} aria-hidden="true" />
                            <span>{turn.error}</span>
                          </div>
                        ) : null}

                        {/* Inline Flow Mode Approval Card */}
                        {linkedApproval ? renderApprovalCard(linkedApproval) : null}

                        {/* Path E: clarifying questions (nothing has run yet) */}
                        {turn.clarification && clarQuestions ? (
                          <Questionnaire
                            data-testid="clarification-card"
                            title="Before I run this"
                            hint={turn.clarification.code}
                            questions={clarQuestions}
                            submitted={Boolean(answeredClarifications[turn.turnId])}
                            onSubmit={(answers) => {
                              const clarification = turn.clarification;
                              if (!clarification) return;
                              const reply = clarificationReply(turn.prompt, clarification, clarQuestions, answers);
                              if (!reply) return;
                              setAnsweredClarifications((prev) => ({ ...prev, [turn.turnId]: true }));
                              void submitCurrentPrompt(reply);
                            }}
                          />
                        ) : null}

                        {/* Verified Change Card */}
                        {ckpt && (hasModifiedFiles || ckpt.status === 'AWAITING_APPROVAL') ? (
                          <div className="islx-stage-change-card" data-testid="verified-change-card">
                            <div className="islx-stage-change-card__head">
                              <div className="islx-stage-change-card__statuses">
                                <span
                                  className={`islx-stage-status-pill ${
                                    ckpt.status === 'ROLLED_BACK'
                                      ? 'is-muted'
                                      : ckpt.status === 'AWAITING_APPROVAL' || turn.lifecycleState === 'AWAITING_APPROVAL'
                                        ? 'is-awaiting'
                                        : 'is-applied'
                                  }`}
                                >
                                  {ckpt.status === 'ROLLED_BACK'
                                    ? 'Rolled back'
                                    : ckpt.status === 'AWAITING_APPROVAL' || turn.lifecycleState === 'AWAITING_APPROVAL'
                                      ? 'Awaiting approval'
                                      : ckpt.appliedToCheckout
                                        ? 'Changes applied'
                                        : 'Staged in worktree'}
                                </span>

                                <span
                                  className={`islx-stage-assurance-pill ${assuranceToneClass(turn.assuranceClass)}`}
                                >
                                  <ShieldCheck size={11} strokeWidth={1.75} aria-hidden="true" />
                                  {ASSURANCE_CLASS_LABELS[turn.assuranceClass]}
                                </span>
                              </div>

                              <span className="islx-stage-diff-stat islx-ws-mono islx-ws-tabular">
                                <span className="is-add">+{totalAdditions}</span>
                                <span className="is-del">-{totalDeletions}</span>
                              </span>
                            </div>

                            <div className="islx-stage-change-card__files">
                              {ckpt.affectedFiles.map((f) => {
                                const firstLine = f.hunks[0]?.newStart ?? 1;
                                return (
                                  <div key={f.relPath} className="islx-stage-change-file">
                                    <button
                                      type="button"
                                      className="islx-stage-file-pill islx-ws-tabular"
                                      onClick={() => handleOpenDiffInspector(turn)}
                                    >
                                      <FileCode2 size={11} strokeWidth={1.7} aria-hidden="true" />
                                      {f.relPath}:{firstLine}
                                    </button>
                                    <span className="islx-stage-change-file__counts islx-ws-mono islx-ws-tabular">
                                      <span className="is-add">+{f.additions}</span>{' '}
                                      <span className="is-del">-{f.deletions}</span>
                                    </span>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="islx-stage-change-card__actions">
                              <button
                                type="button"
                                className="islx-stage-btn"
                                data-testid="inspect-diff-btn"
                                onClick={() => handleOpenDiffInspector(turn)}
                              >
                                <FileDiff size={12} strokeWidth={1.7} aria-hidden="true" />
                                View diff
                              </button>

                              {ckpt.status === 'COMMITTED' ? (
                                <button
                                  type="button"
                                  className="islx-stage-btn"
                                  data-testid="undo-turn-btn"
                                  onClick={() => void handleUndoCheckpoint(ckpt.checkpointId)}
                                >
                                  <Undo2 size={12} strokeWidth={1.7} aria-hidden="true" />
                                  Undo
                                </button>
                              ) : ckpt.status === 'ROLLED_BACK' && ckpt.rollbackId ? (
                                <button
                                  type="button"
                                  className="islx-stage-btn"
                                  onClick={() => void handleRedoRollback(ckpt.rollbackId!)}
                                >
                                  <RotateCcw size={12} strokeWidth={1.7} aria-hidden="true" />
                                  Redo
                                </button>
                              ) : null}
                            </div>
                          </div>
                        ) : null}

                        {/* Honest Computational Capital Indicator */}
                        {turn.capital ? (
                          <div className="islx-stage-capital-wrap">
                            <div className="islx-stage-capital-bar">
                              <button
                                type="button"
                                className={`islx-stage-capital-pill islx-ws-tabular ${
                                  turn.capital.meteredTokens === 0 ? 'is-zero-tok' : ''
                                }`}
                                data-testid="capital-indicator"
                                title={[turn.capital.label, turn.capital.secondaryLabel].filter(Boolean).join(' · ')}
                                aria-expanded={capitalExpanded}
                                onClick={() =>
                                  setExpandedCapitalTurnIds((prev) => ({
                                    ...prev,
                                    [turn.turnId]: !prev[turn.turnId],
                                  }))
                                }
                              >
                                <Zap size={11} strokeWidth={1.8} aria-hidden="true" />
                                <span>{turn.capital.label}</span>
                                {turn.capital.secondaryLabel ? (
                                  <span className="islx-stage-capital-pill__sub">
                                    · {turn.capital.secondaryLabel}
                                  </span>
                                ) : null}
                              </button>

                              <span
                                className={`islx-stage-assurance-pill ${assuranceToneClass(turn.assuranceClass)}`}
                              >
                                {ASSURANCE_CLASS_LABELS[turn.assuranceClass]}
                              </span>

                              {turn.receiptId || turn.receipt ? (
                                <button
                                  type="button"
                                  className="islx-ws-mini-btn"
                                  data-testid="inspect-receipt-btn"
                                  onClick={() => handleOpenReceiptInspector(turn)}
                                >
                                  Receipt
                                </button>
                              ) : null}

                              {turn.witness ? (
                                <button
                                  type="button"
                                  className="islx-ws-mini-btn"
                                  onClick={() => {
                                    setInspectorTab('witness');
                                    setInspectorOpen(true);
                                  }}
                                >
                                  <Eye size={11} strokeWidth={1.7} aria-hidden="true" /> Witness
                                </button>
                              ) : null}
                            </div>

                            {capitalExpanded ? (
                              <div className="islx-stage-capital-details islx-ws-tabular">
                                <dl className="islx-stage-kv">
                                  <dt>Capability</dt>
                                  <dd className="islx-ws-mono">
                                    {turn.capital.capabilityId
                                      ? `${turn.capital.capabilityId}@${turn.capital.capabilityVersion ?? '1.0.0'}`
                                      : 'session-synthesis'}
                                  </dd>
                                  <dt>Artifact / Wasm SHA-256</dt>
                                  <dd className="islx-ws-mono">
                                    {turn.capital.wasmSha256 ?? turn.capital.artifactSha256 ?? 'n/a'}
                                  </dd>
                                  <dt>Ed25519 Receipt</dt>
                                  <dd className="islx-ws-mono">
                                    {turn.capital.receiptId
                                      ? `${turn.capital.receiptId} (${turn.capital.receiptVerified ? 'verified' : 'unverified'})`
                                      : 'none'}
                                  </dd>
                                  <dt>Timing Decomposition</dt>
                                  <dd className="islx-ws-mono">
                                    lookup {turn.capital.lookupMs.toFixed(2)} ms · exec{' '}
                                    {turn.capital.executionMs.toFixed(2)} ms · total{' '}
                                    {turn.capital.totalWallMs.toFixed(2)} ms
                                  </dd>
                                  <dt>Token Accounting</dt>
                                  <dd className="islx-ws-mono">
                                    metered: {turn.capital.meteredTokens} · avoided est:{' '}
                                    {turn.capital.avoidedTokensEstimate} · fabricatedTokens: false
                                  </dd>
                                  {turn.capital.originModelId ? (
                                    <>
                                      <dt>Lineage</dt>
                                      <dd className="islx-ws-mono">
                                        origin {turn.capital.originModelId}
                                        {turn.capital.executedModelId
                                          ? ` -> active ${turn.capital.executedModelId}`
                                          : ''}
                                      </dd>
                                    </>
                                  ) : null}
                                </dl>
                                {(turn.receiptId || turn.receipt) ? (
                                  <div style={{ marginTop: 8 }}>
                                    <button
                                      type="button"
                                      className="islx-stage-btn"
                                      onClick={() => handleOpenReceiptInspector(turn)}
                                    >
                                      Open receipt
                                    </button>
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        {/* Optional Crystallize Trigger for Repetitive Pure Synthesis */}
                        {turn.canCrystallize ? (
                          <div className="islx-stage-turn__foot">
                            <button
                              type="button"
                              className="islx-ws-mini-btn"
                              onClick={() => {
                                setCrystallizeTurn(turn);
                                setCrystallizeCapId(
                                  `workspace.calc_${turn.requestId.replace(/[^a-zA-Z0-9_]/g, '').slice(-8)}`,
                                );
                                setCrystallizeCode(
                                  turn.candidateJs ??
                                    '({ amountCents = 100000, bps = 25 }) => ({ feeCents: Math.floor((Number(amountCents) * Number(bps)) / 10000) })',
                                );
                                setCrystallizeError(null);
                              }}
                            >
                              <Sparkles size={11} strokeWidth={1.7} aria-hidden="true" /> Admit as capability
                            </button>
                          </div>
                        ) : null}
                      </div>
                    </article>
                  );
                })}

                {/* Any unlinked pending inline approval cards */}
                {standaloneApprovals.map((appr) => renderApprovalCard(appr))}
              </div>
            )}

            {/* Inline 12-Step Capability Crystallization Drawer (only when user clicks Promote) */}
            {crystallizeTurn ? (
              <form className="islx-stage-crystallize" onSubmit={(e) => void handleCrystallizeSubmit(e)}>
                <div className="islx-stage-crystallize__head">
                  <strong>Admit a capability</strong>
                  <button
                    type="button"
                    className="islx-ws-icon-btn"
                    aria-label="Close"
                    onClick={() => setCrystallizeTurn(null)}
                  >
                    <X size={13} strokeWidth={1.7} aria-hidden="true" />
                  </button>
                </div>
                <div className="islx-stage-crystallize__grid">
                  <label className="islx-ws-gov-field">
                    <span className="islx-ws-gov-label">Capability ID</span>
                    <input
                      type="text"
                      className="islx-ws-field-input islx-ws-mono"
                      value={crystallizeCapId}
                      onChange={(e) => setCrystallizeCapId(e.target.value)}
                    />
                  </label>
                  <label className="islx-ws-gov-field">
                    <span className="islx-ws-gov-label">Function</span>
                    <input
                      type="text"
                      className="islx-ws-field-input islx-ws-mono"
                      value={crystallizeCode}
                      onChange={(e) => setCrystallizeCode(e.target.value)}
                    />
                  </label>
                </div>
                {crystallizeError ? <div className="islx-stage-error">{crystallizeError}</div> : null}
                <div className="islx-stage-change-card__actions">
                  <button type="submit" className="islx-stage-btn is-ember">
                    <Zap size={12} strokeWidth={1.75} aria-hidden="true" /> Verify and admit
                  </button>
                  <button type="button" className="islx-stage-btn is-ghost" onClick={() => setCrystallizeTurn(null)}>
                    Cancel
                  </button>
                </div>
              </form>
            ) : null}

            <div ref={threadEndRef} />
          </div>
        </div>

        {/* Keyboard-First Docked Multiline Composer */}
        <div
          className="islx-stage-composer-dock"
          onDragOver={(e) => e.preventDefault()}
          onDrop={handleComposerDrop}
        >
          <div className="islx-stage-composer-shell">
            {/* Live Active Turn Status & Mid-Turn Steering Bar */}
            {activeThread?.isWorking ? (
              <div className="islx-stage-live-bar islx-ws-tabular" role="status">
                <div className="islx-stage-live-bar__info">
                  <span className="islx-ws-live-dot" />
                  <strong>{activeThread.activePhaseLabel ?? 'EXECUTING'}</strong>
                  <span className="islx-ws-muted">{elapsedSec.toFixed(1)}s</span>
                  {activeThread.pendingQueue.length > 0 ? (
                    <span className="islx-ws-pill">{activeThread.pendingQueue.length} queued</span>
                  ) : null}
                </div>
                <div className="islx-stage-live-bar__controls">
                  <button
                    type="button"
                    className="islx-ws-mini-btn"
                    data-testid="steer-queue-btn"
                    disabled={!composerText.trim()}
                    onClick={() => {
                      const text = composerText.trim();
                      setComposerText('');
                      void client.steerActiveSession('queue', text);
                    }}
                  >
                    Queue
                  </button>
                  <button
                    type="button"
                    className="islx-ws-mini-btn"
                    data-testid="steer-steer-btn"
                    disabled={!composerText.trim()}
                    onClick={() => {
                      const text = composerText.trim();
                      setComposerText('');
                      void client.steerActiveSession('steer', text);
                    }}
                  >
                    Steer
                  </button>
                  <button
                    type="button"
                    className="islx-ws-mini-btn"
                    data-testid="steer-interrupt-btn"
                    disabled={!composerText.trim()}
                    onClick={() => {
                      const text = composerText.trim();
                      setComposerText('');
                      void client.steerActiveSession('interrupt', text);
                    }}
                  >
                    Interrupt
                  </button>
                  <button
                    type="button"
                    className="islx-ws-mini-btn is-danger"
                    data-testid="steer-cancel-btn"
                    onClick={() => void client.steerActiveSession('cancel')}
                  >
                    <Square size={10} strokeWidth={2} aria-hidden="true" /> Cancel
                  </button>
                </div>
              </div>
            ) : null}

            {/* @file Autocomplete Popover */}
            {mentionQuery !== null && mentionSuggestions.length > 0 ? (
              <div
                id="islx-mention-list"
                className="islx-stage-mention-menu"
                role="listbox"
                aria-label="Repository file suggestions"
              >
                {mentionSuggestions.map((relPath, idx) => (
                  <button
                    key={relPath}
                    id={`islx-mention-${idx}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    // Keep the keyboard-highlighted row visible inside the scrolling menu.
                    ref={idx === mentionIndex ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                    aria-selected={idx === mentionIndex}
                    className={`islx-stage-mention-item islx-ws-mono ${idx === mentionIndex ? 'is-active' : ''}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applyMentionSelection(relPath);
                    }}
                  >
                    <FileCode2 size={12} strokeWidth={1.7} aria-hidden="true" />
                    <span>{relPath}</span>
                  </button>
                ))}
              </div>
            ) : null}

            {/* Pinned Drag-and-Drop / Context File Chips */}
            {pinnedChips.length > 0 ? (
              <div className="islx-stage-chips-row">
                {pinnedChips.map((chip) => (
                  <span key={chip} className="islx-stage-context-chip islx-ws-mono">
                    @{chip}
                    <button
                      type="button"
                      aria-label={`Remove ${chip}`}
                      onClick={() => setPinnedChips((prev) => prev.filter((c) => c !== chip))}
                    >
                      <X size={10} strokeWidth={1.8} />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            {/* Optional Power-User Advanced Disclosure Popover (Closed by Default!) */}
            {advancedOpen ? (
              <div className="islx-stage-advanced-popover" role="region" aria-label="Advanced execution options">
                <div className="islx-stage-advanced-row">
                  <span className="islx-ws-gov-label">Checkout Isolation</span>
                  <div className="islx-stage-seg">
                    <button
                      type="button"
                      aria-pressed={executionMode === 'interactive'}
                      onClick={() => setExecutionMode('interactive')}
                    >
                      Interactive checkout
                    </button>
                    <button
                      type="button"
                      aria-pressed={executionMode === 'isolated'}
                      onClick={() => setExecutionMode('isolated')}
                    >
                      Isolated worktree
                    </button>
                  </div>
                </div>
                <div className="islx-stage-advanced-row">
                  <span className="islx-ws-gov-label">Routing Hint</span>
                  <div className="islx-stage-seg">
                    <button
                      type="button"
                      aria-pressed={tierHint === 'auto'}
                      onClick={() => setTierHint('auto')}
                    >
                      Auto
                    </button>
                    <button
                      type="button"
                      aria-pressed={tierHint === 'fast_islx'}
                      onClick={() => setTierHint('fast_islx')}
                    >
                      Fast + SkimpCode
                    </button>
                    <button
                      type="button"
                      aria-pressed={tierHint === 'frontier'}
                      onClick={() => setTierHint('frontier')}
                    >
                      Frontier
                    </button>
                  </div>
                </div>
                <div className="islx-stage-advanced-row">
                  <span className="islx-ws-gov-label">Key=Value Bindings</span>
                  <input
                    type="text"
                    className="islx-ws-field-input islx-ws-mono"
                    placeholder="e.g. monthlyCents=50000 downtimeMinutes=90"
                    value={inlineBindingsText}
                    onChange={(e) => setInlineBindingsText(e.target.value)}
                  />
                </div>
              </div>
            ) : null}

            {/* Clean Single Multiline Textarea */}
            <textarea
              ref={composerRef}
              rows={2}
              data-testid="singularity-composer"
              className="islx-stage-composer-textarea"
              placeholder="Ask anything, @ to add a file"
              aria-label="Workspace conversational composer"
              aria-autocomplete="list"
              aria-controls={mentionQuery !== null && mentionSuggestions.length > 0 ? 'islx-mention-list' : undefined}
              aria-activedescendant={
                mentionQuery !== null && mentionSuggestions.length > 0 ? `islx-mention-${mentionIndex}` : undefined
              }
              value={composerText}
              onChange={(e) => {
                setComposerText(e.target.value);
                updateMentionFromValue(e.target.value, e.target.selectionEnd ?? e.target.value.length);
              }}
              onKeyDown={handleComposerKeyDown}
            />

            <div className="islx-stage-composer-bar">
              <div className="islx-stage-composer-bar__left">
                <button
                  type="button"
                  className={`islx-ws-icon-btn ${advancedOpen ? 'is-active' : ''}`}
                  data-testid="advanced-disclosure-btn"
                  aria-expanded={advancedOpen}
                  aria-label="Advanced options"
                  title="Advanced options"
                  onClick={() => setAdvancedOpen((v) => !v)}
                >
                  <SlidersHorizontal size={15} strokeWidth={1.6} aria-hidden="true" />
                </button>
              </div>

              <div className="islx-stage-composer-bar__right">
                <button
                  type="button"
                  data-testid="singularity-send-btn"
                  className="islx-stage-send-btn"
                  aria-label="Send"
                  title="Send"
                  disabled={submitting || (!composerText.trim() && pinnedChips.length === 0)}
                  onClick={() => void submitCurrentPrompt()}
                >
                  <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* On-Demand Right Contextual Inspector (`0px` / Unmounted When Closed!) */}
      {inspectorOpen ? (
        <aside
          className="islx-stage-inspector"
          data-testid="contextual-inspector"
          data-tab={inspectorTab}
          aria-label="Contextual artifact inspector"
        >
          <header className="islx-stage-inspector__head">
            <div
              className="islx-stage-inspector__tabs"
              role="tablist"
              aria-label="Inspector views"
              onKeyDown={handleInspectorTabKeyDown}
            >
              {INSPECTOR_TABS.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  id={`islx-inspector-tab-${tab.id}`}
                  data-tab={tab.id}
                  aria-selected={inspectorTab === tab.id}
                  tabIndex={inspectorTab === tab.id ? 0 : -1}
                  className={inspectorTab === tab.id ? 'is-active' : ''}
                  onClick={() => setInspectorTab(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="islx-ws-icon-btn"
              data-testid="inspector-close-btn"
              title="Close inspector"
              aria-label="Close inspector"
              onClick={() => setInspectorOpen(false)}
            >
              <X size={14} strokeWidth={1.75} />
            </button>
          </header>

          <div
            className="islx-stage-inspector__body"
            role="tabpanel"
            aria-labelledby={`islx-inspector-tab-${inspectorTab}`}
          >
            {/* TAB 1: Side-by-Side Split Diff + Conflict-Aware Rollback */}
            {inspectorTab === 'diff' ? (
              activeInspectedCheckpoint ? (
                <div className="islx-inspector-section">
                  <div className="islx-inspector-card">
                    <div className="islx-inspector-card__row">
                      <strong className="islx-ws-mono">{activeInspectedCheckpoint.checkpointId}</strong>
                      <span className="islx-ws-pill">{activeInspectedCheckpoint.status}</span>
                    </div>
                    <div className="islx-ws-muted" style={{ fontSize: 12 }}>
                      {activeInspectedCheckpoint.summary}
                    </div>

                    {rollbackPreview ? (
                      <div className="islx-inspector-preview">
                        <div className="islx-ws-mono" style={{ fontSize: 11 }}>
                          Rollback check:{' '}
                          {rollbackPreview.hasConflicts
                            ? 'CONFLICT DETECTED (user edits protected)'
                            : 'CLEAN RESTORE READY'}
                        </div>
                        {rollbackPreview.fileImpacts.map((imp) => (
                          <div key={imp.relPath} className="islx-inspector-preview__item islx-ws-mono">
                            <span>{imp.relPath}</span>
                            <span>{imp.status}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    {activeInspectedCheckpoint.status === 'COMMITTED' ? (
                      <button
                        type="button"
                        className="islx-stage-btn"
                        data-testid="inspector-rollback-btn"
                        disabled={Boolean(rollbackPreview && !rollbackPreview.canRollback)}
                        onClick={() => void handleUndoCheckpoint(activeInspectedCheckpoint.checkpointId)}
                      >
                        <Undo2 size={12} strokeWidth={1.7} aria-hidden="true" />
                        Roll back
                      </button>
                    ) : null}
                  </div>

                  {activeInspectedCheckpoint.affectedFiles.map((fileDiff: StructuredFileDiff) => (
                    <div key={fileDiff.relPath} className="islx-split-diff">
                      <div className="islx-split-diff__head islx-ws-mono islx-ws-tabular">
                        <span>{fileDiff.relPath}</span>
                        <span>
                          <span className="is-add">+{fileDiff.additions}</span>{' '}
                          <span className="is-del">-{fileDiff.deletions}</span>
                        </span>
                      </div>

                      {fileDiff.hunks.length > 0 ? (
                        fileDiff.hunks.map((hunk, hIdx) => {
                          const pairs = buildSideBySidePairs(hunk.lines);
                          return (
                            <div key={`${fileDiff.relPath}_h_${hIdx}`} className="islx-split-diff__hunk">
                              <div className="islx-split-diff__hunk-hdr islx-ws-mono">{hunk.header}</div>
                              <table className="islx-split-diff__table islx-ws-mono islx-ws-tabular">
                                <tbody>
                                  {pairs.map((pair, pIdx) => (
                                    <tr key={pIdx}>
                                      <td className={`islx-diff-ln is-${pair.leftType}`}>
                                        {pair.leftLine ?? ''}
                                      </td>
                                      <td className={`islx-diff-code is-${pair.leftType} selectable`}>
                                        {pair.leftText}
                                      </td>
                                      <td className={`islx-diff-ln is-${pair.rightType}`}>
                                        {pair.rightLine ?? ''}
                                      </td>
                                      <td className={`islx-diff-code is-${pair.rightType} selectable`}>
                                        {pair.rightText}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          );
                        })
                      ) : (
                        <pre className="islx-stage-output selectable">{fileDiff.unifiedDiff || 'No line changes'}</pre>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="islx-inspector-empty">Select a change to see its diff.</div>
              )
            ) : null}

            {/* TAB 2: Cryptographic Proof & Ed25519 Receipt Verification */}
            {inspectorTab === 'receipt' ? (
              activeInspectedTurn ? (
                <div className="islx-inspector-section">
                  <div className="islx-inspector-card">
                    <div className="islx-inspector-card__row">
                      <strong>Receipt</strong>
                      <span className={`islx-stage-assurance-pill ${assuranceToneClass(activeInspectedTurn.assuranceClass)}`}>
                        {ASSURANCE_CLASS_LABELS[activeInspectedTurn.assuranceClass]}
                      </span>
                    </div>

                    <dl className="islx-stage-kv islx-ws-tabular">
                      <dt>Receipt ID</dt>
                      <dd className="islx-ws-mono">
                        {activeInspectedTurn.receiptId ?? activeInspectedTurn.capital?.receiptId ?? 'none'}
                      </dd>
                      <dt>Payload SHA-256</dt>
                      <dd className="islx-ws-mono">
                        {activeInspectedTurn.receiptHash ?? activeInspectedTurn.capital?.receiptHash ?? 'n/a'}
                      </dd>
                      <dt>Wasm / Artifact Digest</dt>
                      <dd className="islx-ws-mono">
                        {activeInspectedTurn.capital?.wasmSha256 ??
                          activeInspectedTurn.capital?.artifactSha256 ??
                          'n/a'}
                      </dd>
                      <dt>Capability</dt>
                      <dd className="islx-ws-mono">
                        {activeInspectedTurn.capital?.capabilityId
                          ? `${activeInspectedTurn.capital.capabilityId}@${activeInspectedTurn.capital.capabilityVersion ?? '1.0.0'}`
                          : 'n/a'}
                      </dd>
                    </dl>

                    <button
                      type="button"
                      className="islx-stage-btn is-ember"
                      data-testid="verify-receipt-btn"
                      disabled={verifyingReceipt}
                      onClick={() => void handleVerifyReceiptClick()}
                    >
                      <ShieldCheck size={12} strokeWidth={1.8} aria-hidden="true" />
                      {verifyingReceipt ? 'Verifying…' : 'Verify'}
                    </button>

                    {receiptVerifyResult ? (
                      <div
                        className={`islx-receipt-verdict ${receiptVerifyResult.valid ? 'is-valid' : 'is-invalid'}`}
                        data-testid="receipt-verify-result"
                      >
                        <div className="islx-receipt-verdict__head">
                          {receiptVerifyResult.valid ? (
                            <CheckCircle2 size={13} strokeWidth={1.8} aria-hidden="true" />
                          ) : (
                            <ShieldAlert size={13} strokeWidth={1.8} aria-hidden="true" />
                          )}
                          <strong>
                            {receiptVerifyResult.valid ? 'Cryptographic Receipt Verified' : 'Receipt Verification Failed'}
                          </strong>
                        </div>
                        <div className="islx-ws-mono" style={{ fontSize: 11 }}>
                          {receiptVerifyResult.code} · {receiptVerifyResult.signatureAlgorithm}
                        </div>
                        {receiptVerifyResult.reason ? (
                          <div className="islx-ws-muted" style={{ fontSize: 11.5 }}>
                            {receiptVerifyResult.reason}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {activeInspectedTurn.receipt ? (
                    <details className="islx-inspector-raw">
                      <summary>Raw JSON</summary>
                      <pre className="islx-stage-output is-wrap selectable">
                        {JSON.stringify(activeInspectedTurn.receipt, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </div>
              ) : (
                <div className="islx-inspector-empty">Select a verified turn to see its receipt.</div>
              )
            ) : null}

            {/* TAB 3: Live Workspace File Viewer */}
            {inspectorTab === 'file' ? (
              <div className="islx-files">
                <div className="islx-files__view">
                  {inspectedFilePath ? (
                    <>
                      <div className="islx-files__bar">
                        <span className="islx-files__crumb" title={inspectedFilePath}>
                          {inspectedFilePath.split('/').map((seg, i, all) =>
                            i === all.length - 1 ? (
                              <strong key={i}>
                                {seg}
                                {inspectedFileLine ? `:${inspectedFileLine}` : ''}
                              </strong>
                            ) : (
                              <span key={i}>{seg} / </span>
                            ),
                          )}
                        </span>
                        <button type="button" className="islx-ws-mini-btn" onClick={() => insertMention(inspectedFilePath)}>
                          Mention
                        </button>
                      </div>
                      {inspectedFileLoading ? (
                        <div className="islx-files__empty">Reading…</div>
                      ) : (
                        <CodeView path={inspectedFilePath} content={inspectedFileContent} targetLine={inspectedFileLine} />
                      )}
                    </>
                  ) : (
                    <div className="islx-files__empty">Pick a file.</div>
                  )}
                </div>
                <FileExplorer
                  title={snapshot.project.name}
                  files={snapshot.repoFiles}
                  activePath={inspectedFilePath}
                  changes={changedFiles}
                  onOpen={(path) => {
                    setInspectedFilePath(path);
                    setInspectedFileLine(undefined);
                  }}
                  onMention={insertMention}
                />
              </div>
            ) : null}

            {/* TAB 4: B7 Browser Witness */}
            {inspectorTab === 'witness' ? (
              <div className="islx-inspector-section">
                <form className="islx-inspector-card" onSubmit={(e) => void handleRunInspectorWitness(e)}>
                  <strong>Browser witness</strong>
                  <label className="islx-inspector-field">
                    <span>Target URL</span>
                    <input
                      type="text"
                      className="islx-ws-field-input islx-ws-mono"
                      value={witnessUrl}
                      onChange={(e) => setWitnessUrl(e.target.value)}
                      aria-label="Witness target URL"
                    />
                  </label>
                  <label className="islx-inspector-field">
                    <span>Selector</span>
                    <input
                      type="text"
                      className="islx-ws-field-input islx-ws-mono"
                      value={witnessSelector}
                      onChange={(e) => setWitnessSelector(e.target.value)}
                      aria-label="DOM target selector"
                    />
                  </label>
                  <label className="islx-inspector-field">
                    <span>Verification goal</span>
                    <input
                      type="text"
                      className="islx-ws-field-input"
                      value={witnessGoal}
                      onChange={(e) => setWitnessGoal(e.target.value)}
                      aria-label="Witness verification goal"
                    />
                  </label>
                  <button type="submit" className="islx-stage-btn is-ember islx-inspector-submit">
                    <Activity size={12} strokeWidth={1.7} aria-hidden="true" /> Run
                  </button>
                </form>

                {latestWitness ? (
                  <div className="islx-inspector-card">
                    <div className="islx-inspector-card__row">
                      <span className="islx-ws-mono">{latestWitness.code}</span>
                      <span className="islx-ws-pill islx-ws-tabular">
                        VLM tokens: {latestWitness.vlmTokensUsed}
                      </span>
                    </div>
                    <dl className="islx-stage-kv islx-ws-tabular">
                      <dt>URL</dt>
                      <dd className="islx-ws-mono">{latestWitness.url}</dd>
                      <dt>DOM State SHA-256</dt>
                      <dd className="islx-ws-mono">{latestWitness.structuralStateHash.slice(0, 24)}...</dd>
                      <dt>Pixel Patch SHA-256</dt>
                      <dd className="islx-ws-mono">{latestWitness.patchPixelSha256.slice(0, 24)}...</dd>
                      <dt>Receipt SHA-256</dt>
                      <dd className="islx-ws-mono">{latestWitness.receiptHash.slice(0, 24)}...</dd>
                    </dl>
                    <ol className="islx-witness-stages">
                      {latestWitness.stages.map((st) => (
                        <li key={st.stage} className={st.ok ? 'is-ok' : 'is-fail'}>
                          <strong>{st.stage}</strong>
                          <span>{st.detail}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : (
                  <div className="islx-inspector-empty">
                    Run a check to capture signed DOM and pixel evidence.
                  </div>
                )}
              </div>
            ) : null}
          </div>
        </aside>
      ) : null}
    </div>
  );
}
