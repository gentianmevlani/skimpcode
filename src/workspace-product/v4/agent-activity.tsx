import { ChevronDown, Globe, Search, Sparkles, Terminal, Wrench } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Children,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

export type AgentActivityStatus = 'working' | 'complete';
export type AgentStepStatus = 'running' | 'complete' | 'error';
export type AgentTraceKind = 'thinking' | 'message' | 'tool' | 'search';
export type AgentActivityContentType = 'step' | 'text' | 'tool' | 'search' | 'trace' | 'mixed';

export interface AgentSearchResult {
  readonly title: string;
  readonly url?: string;
}

export interface AgentActivityStep {
  readonly id: string;
  readonly type: 'step';
  readonly label: string;
  readonly detail?: string;
  readonly status?: AgentStepStatus;
  readonly durationMs?: number;
}

export interface AgentActivityText {
  readonly id: string;
  readonly type: 'text';
  readonly text: string;
}

export interface AgentActivityTool {
  readonly id: string;
  readonly type: 'tool';
  readonly name: string;
  readonly target?: string;
  readonly label?: string;
  readonly detail?: string;
  readonly status?: AgentStepStatus;
  readonly durationMs?: number;
}

export interface AgentActivitySearch {
  readonly id: string;
  readonly type: 'search';
  readonly query: string;
  readonly results?: readonly AgentSearchResult[];
  readonly status?: AgentStepStatus;
}

export interface AgentActivityTrace {
  readonly id: string;
  readonly type: 'trace';
  readonly kind: AgentTraceKind;
  readonly label: string;
  readonly detail?: string;
  readonly status?: AgentStepStatus;
  readonly durationMs?: number;
}

export type AgentActivityItem =
  | AgentActivityStep
  | AgentActivityText
  | AgentActivityTool
  | AgentActivitySearch
  | AgentActivityTrace;

export interface AgentActivityProps {
  readonly items: readonly AgentActivityItem[];
  readonly contentType?: AgentActivityContentType;
  readonly status?: AgentActivityStatus;
  readonly duration?: number;
  readonly open?: boolean;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly collapseOnComplete?: boolean;
  readonly activeLabel?: string;
  readonly summary?: ReactNode;
  readonly renderWorkingStatus?: (ctx: { readonly label: string; readonly duration: number }) => ReactNode;
  readonly renderCompletedStatus?: (ctx: { readonly summary: ReactNode; readonly duration: number }) => ReactNode;
  readonly maxHeight?: number;
  readonly className?: string;
  readonly contentClassName?: string;
}

const EASE_OUT = [0.22, 1, 0.36, 1] as const;
const SPRING_LAYOUT = { type: 'spring', stiffness: 420, damping: 36, mass: 0.8 } as const;
const SPRING_SWAP = { type: 'spring', stiffness: 500, damping: 34 } as const;
const SPRING_DISCLOSURE = { type: 'spring', stiffness: 360, damping: 34, mass: 0.9 } as const;

function cx(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

function formatDuration(duration: number): string {
  const seconds = Math.max(0, Math.round(duration));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder === 0 ? `${minutes}m` : `${minutes}m ${remainder}s`;
}

function formatMs(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null;
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Smooth sweeping shimmer over live thinking / tool status text (beui.dev AgentActivity style). */
export function ThinkingShimmer({
  children,
  className,
}: {
  /** Words only: the light passing over them is a second copy. */
  readonly children: string | readonly string[];
  readonly className?: string;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <span className={cx('v4-shimmer', reduce && 'is-static', className)}>
      {children}
      {reduce ? null : <span className="v4-shimmer-light" data-text={Children.toArray(children).join('')} aria-hidden="true" />}
    </span>
  );
}

function AgentDisclosure({
  id,
  role,
  'aria-labelledby': ariaLabelledBy,
  open,
  openHeight,
  children,
}: {
  readonly id: string;
  readonly role?: string;
  readonly 'aria-labelledby'?: string;
  readonly open: boolean;
  readonly openHeight: number;
  readonly children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.div
      id={id}
      role={role}
      aria-labelledby={ariaLabelledBy}
      aria-hidden={!open}
      className="v4-activity-disclosure"
      initial={false}
      animate={{ height: open ? openHeight : 0, opacity: open ? 1 : 0 }}
      transition={reduce ? { duration: 0 } : SPRING_DISCLOSURE}
    >
      {children}
    </motion.div>
  );
}

function ActivityRow({ item }: { readonly item: AgentActivityItem }) {
  if (item.type === 'text') {
    return <div className="v4-activity-row is-text">{item.text}</div>;
  }

  if (item.type === 'tool') {
    const status = item.status ?? 'complete';
    const labelText = item.label ?? `${item.name}${item.target ? ` ${item.target}` : ''}`.trim();
    const ms = formatMs(item.durationMs);
    const isBash = /^bash|shell|terminal|exec/i.test(item.name);
    return (
      <div className={cx('v4-activity-row is-tool', status === 'running' && 'running', status === 'error' && 'failed')}>
        <span className="tool-dot" aria-hidden="true" />
        {isBash ? <Terminal className="v4-activity-icon" size={12} strokeWidth={1.75} aria-hidden="true" /> : <Wrench className="v4-activity-icon" size={12} strokeWidth={1.75} aria-hidden="true" />}
        <span className="tool-label">{labelText}</span>
        {ms ? <span className="v4-activity-ms">{ms}</span> : null}
      </div>
    );
  }

  if (item.type === 'search') {
    const status = item.status ?? 'complete';
    return (
      <div className={cx('v4-activity-row is-search', status === 'running' && 'running', status === 'error' && 'failed')}>
        <Search className="v4-activity-icon" size={12} strokeWidth={1.75} aria-hidden="true" />
        <span className="v4-activity-main">{item.query}</span>
        {item.results?.length ? (
          <span className="v4-activity-ms">
            <Globe size={11} strokeWidth={1.7} aria-hidden="true" /> {item.results.length}
          </span>
        ) : null}
      </div>
    );
  }

  if (item.type === 'trace') {
    const status = item.status ?? 'complete';
    const ms = formatMs(item.durationMs);
    return (
      <div className={cx('v4-activity-row is-trace', status === 'running' && 'running', status === 'error' && 'failed')}>
        <Sparkles className="v4-activity-icon" size={12} strokeWidth={1.75} aria-hidden="true" />
        <span className="v4-activity-main">{item.label}</span>
        {item.detail ? <span className="v4-activity-detail">{item.detail}</span> : null}
        {ms ? <span className="v4-activity-ms">{ms}</span> : null}
      </div>
    );
  }

  const status = item.status ?? 'complete';
  const ms = formatMs(item.durationMs);
  return (
    <div className={cx('v4-activity-row is-step', status === 'running' && 'running', status === 'error' && 'failed')}>
      <span className="tool-dot" aria-hidden="true" />
      <span className="v4-activity-main">{item.label}</span>
      {item.detail ? <span className="v4-activity-detail">{item.detail}</span> : null}
      {ms ? <span className="v4-activity-ms">{ms}</span> : null}
    </div>
  );
}

function useControllableOpen({
  open,
  defaultOpen,
  onOpenChange,
}: {
  readonly open?: boolean;
  readonly defaultOpen: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const controlled = open !== undefined;
  const currentOpen = open ?? internalOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (!controlled) setInternalOpen(next);
      onOpenChange?.(next);
    },
    [controlled, onOpenChange],
  );

  return [currentOpen, setOpen] as const;
}

function getContentType(items: readonly AgentActivityItem[]): AgentActivityContentType {
  const first = items[0]?.type;
  return first && items.every((item) => item.type === first) ? first : 'mixed';
}

function getActiveLabel(type: AgentActivityContentType): string {
  if (type === 'search') return 'Searching the web…';
  if (type === 'tool') return 'Running tools…';
  if (type === 'trace') return 'Working through the run…';
  if (type === 'mixed') return 'Working through it…';
  return 'Thinking…';
}

function getSummary(type: AgentActivityContentType, items: readonly AgentActivityItem[], duration: number): ReactNode {
  if (type === 'step' || type === 'text') {
    return (
      <>
        Thought for <span className="v4-tabular">{formatDuration(duration)}</span>
      </>
    );
  }
  if (type === 'search') return 'Searched the web';
  if (type === 'tool') {
    return `Ran ${items.length} ${items.length === 1 ? 'tool' : 'tools'}`;
  }
  if (type === 'trace') {
    const messages = items.filter((item) => item.type === 'trace' && (item.kind === 'thinking' || item.kind === 'message')).length;
    const tools = items.length - messages;
    return `${tools} ${tools === 1 ? 'tool call' : 'tool calls'}, ${messages} ${messages === 1 ? 'message' : 'messages'}`;
  }
  return `Completed ${items.length} ${items.length === 1 ? 'step' : 'steps'}`;
}

export function AgentActivity({
  items,
  contentType: initialContentType,
  status = 'working',
  duration = 0,
  open,
  defaultOpen = false,
  onOpenChange,
  collapseOnComplete = true,
  activeLabel,
  summary,
  renderWorkingStatus,
  renderCompletedStatus,
  maxHeight = 208,
  className,
  contentClassName,
}: AgentActivityProps) {
  const reduce = useReducedMotion() ?? false;
  const baseId = useId();
  const triggerId = `${baseId}-trigger`;
  const contentId = `${baseId}-content`;
  const contentRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const previousStatus = useRef(status);
  const [contentHeight, setContentHeight] = useState(0);
  const [currentOpen, setOpen] = useControllableOpen({ open, defaultOpen, onOpenChange });
  const working = status === 'working';
  const expanded = (working && items.length > 0) || (!working && currentOpen);
  const contentType = items.length ? getContentType(items) : (initialContentType ?? 'step');
  const cappedHeight = Math.min(contentHeight, Math.max(0, maxHeight));
  const viewportHeight = working ? Math.min(Math.max(0, maxHeight), contentHeight) : cappedHeight;
  const capped = contentHeight > maxHeight;
  const streamOffset = working ? Math.min(0, viewportHeight - contentHeight) : 0;

  useLayoutEffect(() => {
    const node = contentRef.current;
    if (!node) return;
    const measure = () => setContentHeight(node.offsetHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [items.length]);

  useEffect(() => {
    if (previousStatus.current === 'working' && status === 'complete') {
      setOpen(!collapseOnComplete);
    }
    previousStatus.current = status;
  }, [collapseOnComplete, setOpen, status]);

  const toggle = () => {
    const next = !currentOpen;
    setOpen(next);
    if (next) requestAnimationFrame(() => viewportRef.current?.scrollTo({ top: 0 }));
  };

  const liveLabel = activeLabel ?? getActiveLabel(contentType);
  const completedSummary = summary ?? getSummary(contentType, items, duration);
  const maskImage = capped
    ? working
      ? 'linear-gradient(to bottom, transparent, black 12px)'
      : 'linear-gradient(to bottom, transparent, black 12px, black calc(100% - 12px), transparent)'
    : undefined;

  return (
    <div
      data-state={working ? 'working' : expanded ? 'open' : 'closed'}
      data-content={contentType}
      aria-busy={working}
      className={cx('v4-activity', className)}
    >
      {working ? (
        <div id={triggerId} role="status" className="v4-activity-working">
          {renderWorkingStatus ? renderWorkingStatus({ label: liveLabel, duration }) : <ThinkingShimmer>{liveLabel}</ThinkingShimmer>}
        </div>
      ) : (
        <button
          id={triggerId}
          type="button"
          aria-expanded={expanded}
          aria-controls={contentId}
          onClick={toggle}
          className="v4-activity-trigger"
          disabled={items.length === 0}
        >
          <span className="v4-activity-summary">
            {renderCompletedStatus ? renderCompletedStatus({ summary: completedSummary, duration }) : completedSummary}
          </span>
          {items.length > 0 ? (
            <motion.span
              aria-hidden="true"
              animate={{ rotate: expanded ? 180 : 0 }}
              transition={reduce ? { duration: 0 } : SPRING_SWAP}
              className="v4-activity-chevron"
            >
              <ChevronDown size={14} strokeWidth={1.75} />
            </motion.span>
          ) : null}
        </button>
      )}

      {items.length > 0 ? (
        <AgentDisclosure
          id={contentId}
          role="region"
          aria-labelledby={triggerId}
          open={expanded}
          openHeight={viewportHeight}
        >
          <div
            ref={viewportRef}
            className={cx('v4-activity-viewport', capped && expanded && !working && 'is-scrollable')}
            style={{
              height: viewportHeight,
              maskImage,
              WebkitMaskImage: maskImage,
            }}
          >
            <motion.div
              ref={contentRef}
              role="list"
              initial={false}
              animate={{ y: streamOffset }}
              transition={reduce ? { duration: 0 } : SPRING_LAYOUT}
              className={cx('v4-activity-list', contentClassName)}
            >
              <AnimatePresence mode="popLayout">
                {items.map((item) => (
                  <motion.div
                    layout="position"
                    layoutDependency={items.length}
                    key={item.id}
                    role="listitem"
                    initial={reduce ? { opacity: 1 } : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={reduce ? { opacity: 0 } : { opacity: 0, y: -3 }}
                    transition={
                      reduce
                        ? { duration: 0 }
                        : {
                            opacity: { duration: 0.18, ease: EASE_OUT },
                            y: SPRING_LAYOUT,
                            layout: SPRING_LAYOUT,
                          }
                    }
                  >
                    <ActivityRow item={item} />
                  </motion.div>
                ))}
              </AnimatePresence>
            </motion.div>
          </div>
        </AgentDisclosure>
      ) : null}
    </div>
  );
}

export default AgentActivity;
