/* A turn as it happened: the agent's paragraphs with its tool steps between them, every step shown,
 * each step's output a click away. */
import { memo, useEffect, useRef, useState } from 'react';
import type { PlanItem, TurnStepTraceItem } from '../workspaceClient';
import { Check, ChevronRight, CircleAlert, FilePenLine, FileText, GitBranch, Globe, Layers, ListChecks, Radar, RotateCcw, Search, ShieldCheck, SquareChevronRight, Wrench, Zap } from 'lucide-react';
import { ThinkingShimmer } from './agent-activity';
import { COMMAND_TOOL, agentPhase, splitLabel, stepAction, stepLine } from './tool-activity';

export type TurnSegment =
  | { readonly kind: 'text'; readonly key: string; readonly text: string }
  | { readonly kind: 'steps'; readonly key: string; readonly steps: readonly TurnStepTraceItem[] };

/** Splits the reply where the agent's steps ran. Steps without a position (older turns) come first. */
export function segmentTurn(text: string, steps: readonly TurnStepTraceItem[]): TurnSegment[] {
  if (!steps.length) return text.trim() ? [{ kind: 'text', key: 't0', text }] : [];
  const ordered = steps
    .map((s, i) => ({ s, i, at: Math.min(Math.max(0, s.at ?? 0), text.length) }))
    .sort((a, b) => a.at - b.at || a.i - b.i);
  const out: TurnSegment[] = [];
  let pos = 0;
  let group: TurnStepTraceItem[] = [];
  const pushText = (end: number) => {
    const chunk = text.slice(pos, end);
    if (chunk.trim()) out.push({ kind: 'text', key: `t${pos}`, text: chunk });
    pos = end;
  };
  // Step offsets are sorted. Walk code fences once per streamed update, instead
  // of scanning the entire text prefix again for every tool call.
  const fences = text.matchAll(/^```/gm);
  let fence = fences.next();
  let inside = false;
  for (const { s, at } of ordered) {
    while (!fence.done && fence.value.index + 3 <= at) {
      inside = !inside;
      fence = fences.next();
    }
    let cut = at;
    if (inside) {
      const end = fence.done ? -1 : text.indexOf('\n', fence.value.index + 3);
      cut = end === -1 ? text.length : end;
    }
    if (cut > pos) {
      if (group.length) out.push({ kind: 'steps', key: `s${group[0]!.id}`, steps: group });
      group = [];
      pushText(cut);
    }
    group.push(s);
  }
  if (group.length) out.push({ kind: 'steps', key: `s${group[0]!.id}`, steps: group });
  pushText(text.length);
  return out;
}

/** What an agent says before it acts: "Let me check the grader.", "Now the tests." */
const OPENER = /^(?:(?:ok(?:ay)?|alright|great|good|perfect|now|next|first|then|and|so)\b[,.!: ]*)*(?:(let me|let['’]s|i['’]ll|i will|i['’]m going to|i need to)\b|(checking|looking|reading|running|searching|opening|exploring)\b|(?:now|next|then),? (?:for |to |on to )?the [\w -]+$)/i;
/** A reason makes it a decision, and a result makes it a finding. Both belong in the reply. */
const REASON = /\b(?:because|since|so that|instead|otherwise|rather than)\b/i;
const RESULT = /\d|\b(?:shows?|showed|finds?|found|means|is|are|was|were|has|have|fails?|failed|pass(?:es|ed)?|breaks?|broke)\b/i;

/** Only an announcement of the next step, sentence by sentence. When unsure it is not, so the words stay in the reply. */
export function isNarration(text: string): boolean {
  const t = text.trim();
  if (!t || t.length > 280 || /\n\s*\n/.test(t) || /```|^\s*(#|\||>|[-*+]\s|\d+[.)]\s)/m.test(t)) return false;
  return t.split(/(?<=[.!?:])\s+/).every((sentence) => {
    const opener = OPENER.exec(sentence.replace(/[.!?:…]+$/, ''));
    return opener !== null && !REASON.test(sentence) && !(opener[2] && RESULT.test(sentence));
  });
}

/** Narration between steps ("Let me check X") moves into the steps that follow as a thought, so the reply reads as its
 * result. The last paragraph never moves: it is the answer when the turn is done, and the live line while it runs.
 * Codex sends what it says along the way as a step of its own (`note_`); unless that is narration too, it joins the reply. */
export function foldNarration(segments: readonly TurnSegment[]): TurnSegment[] {
  let lastText = -1;
  segments.forEach((s, i) => { if (s.kind === 'text') lastText = i; });
  const out: TurnSegment[] = [];
  const addSteps = (key: string, steps: readonly TurnStepTraceItem[]) => {
    const last = out[out.length - 1];
    if (last?.kind === 'steps') out[out.length - 1] = { ...last, steps: [...last.steps, ...steps] };
    else out.push({ kind: 'steps', key, steps });
  };
  segments.forEach((seg, i) => {
    if (seg.kind === 'text') {
      if (i === lastText || segments[i + 1]?.kind !== 'steps' || !isNarration(seg.text)) return void out.push(seg);
      // A step is shown as plain words, so the marks around them go.
      return addSteps(seg.key, [{ id: `note_${seg.key}`, kind: 'tool', label: `Thought(${seg.text.trim().replace(/\*\*|`/g, '')})`, detail: 'Done', ok: true }]);
    }
    for (const step of seg.steps) {
      const said = step.id.startsWith('note_') ? splitLabel(step.label).target : '';
      if (said && !isNarration(said)) out.push({ kind: 'text', key: step.id, text: said });
      else addSteps(`s${step.id}`, [step]);
    }
  });
  return out;
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
}

/** Crisp timing for Skimmer's local zero-token beats: shows real milliseconds when under a second. */
export function formatSubSecond(ms: number): string {
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  return formatElapsed(ms);
}

const CONTRACT_LAYERS: readonly (readonly [string, RegExp])[] = [
  ['Schema', /^(?:generated\/)?(?:db\/|lib\/db\/|drizzle\/)/],
  ['Actions', /^(?:generated\/)?(?:app\/actions\/|lib\/(?:commands|effects|authority)\/)/],
  ['API', /^(?:generated\/)?(?:app\/api\/|lib\/api\/)/],
  ['Pages', /^(?:generated\/)?(?:app\/(?!actions\/|api\/)|components\/)/],
  ['Tests', /^(?:generated\/)?test\//],
];

/** Groups compiled contract paths into architecture layers for the cascade card. */
export function skimmerLayers(paths: readonly string[]): readonly { readonly name: string; readonly count: number }[] {
  const counts = new Map<string, number>();
  for (const path of paths) {
    const clean = path.trim();
    if (!clean || clean.startsWith('.wholestack/') || clean.startsWith('generated/.wholestack/')) continue;
    const hit = CONTRACT_LAYERS.find(([, re]) => re.test(clean))?.[0];
    if (hit) counts.set(hit, (counts.get(hit) ?? 0) + 1);
  }
  return CONTRACT_LAYERS.flatMap(([name]) => {
    const count = counts.get(name) ?? 0;
    return count ? [{ name, count }] : [];
  });
}

/** "+12 −3" for a diff. */
export function diffStats(diff: string): { readonly added: number; readonly removed: number } {
  let added = 0;
  let removed = 0;
  // A long live diff starts with the count of the lines above it (newestLines, shared/agent-runtime/turn.mjs).
  const earlier = /^@ \+(\d+) -(\d+) earlier lines/.exec(diff);
  if (earlier) { added = Number(earlier[1]); removed = Number(earlier[2]); }
  for (const line of diff.split('\n')) {
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

/** The change an edit makes, red and green, as it lands — auto-scrolling to newest lines while streaming live. */
export function DiffView({ diff, live = false }: { readonly diff: string; readonly live?: boolean }) {
  const preRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (!live || !preRef.current) return;
    preRef.current.scrollTop = preRef.current.scrollHeight;
  }, [diff, live]);
  return (
    <pre ref={preRef} className={`step-diff${live ? ' is-live' : ''}`} data-testid="step-diff">
      {diff.split('\n').map((line, i) => {
        const sign = line[0];
        const cls = sign === '+' ? 'add' : sign === '-' ? 'del' : 'gap';
        return (
          <span key={i} className={`diff-line ${cls}`}>
            {cls === 'gap' ? (line.slice(1).trim() || '⋯') : line.slice(1) || ' '}
            {'\n'}
          </span>
        );
      })}
      {live ? <span className="diff-live-caret" aria-hidden="true">▍</span> : null}
    </pre>
  );
}

const StepRow = memo(function StepRow({
  step,
  working,
  preview = true,
  blazing = false,
}: {
  readonly step: TurnStepTraceItem;
  readonly working: boolean;
  readonly preview?: boolean;
  readonly blazing?: boolean;
}) {
  const running = step.detail === 'Running' && step.ok === undefined;
  const state = step.ok === false ? 'failed' : running && working ? 'running' : running ? 'stopped' : 'done';
  const { name, target } = step.kind === 'tool' ? splitLabel(step.label) : { name: step.label, target: '' };
  const thought = name === 'Thought';
  const skimmerPhase = /^skimmer(?:\s*·\s*.+)?$/i.test(name);
  const bloodPhase = /^blood(?:\s*·\s*.+)?$/i.test(name);
  // Files and Contract targets are workspace paths only — never a model or provider name.
  const skimmerSafeTarget = /^skimmer\s*·\s*(?:files|contract)$/i.test(name);
  const command = COMMAND_TOOL.test(name);
  const label = command ? (state === 'running' ? 'Running' : state === 'done' ? 'Ran' : 'Command')
    : name === 'tool_call' ? 'Tool call'
    : name === 'read_file' ? 'Read'
    : name === 'edit_file' ? 'Edit'
    : name === 'multi_edit' ? 'Multi-edit'
    : name === 'write_file' ? 'Write'
    : name === 'list_dir' ? 'List'
    : name === 'grep' ? 'Search'
    : name === 'glob' ? 'Find files'
    : name === 'update_plan' ? 'Update plan'
    : name === 'git_inspect' ? 'Git inspect'
    : name === 'rollback_edits' ? 'Rollback edits'
    : name === 'symbol_lookup' ? 'Symbol lookup'
    : name === 'islx_load_tools' ? 'Prepare tools'
    : name === 'islx_resolve' ? 'Check saved functions'
    : name === 'islx_execute' ? 'Run verified function'
    : name === 'islx_check' ? 'Check the work'
    : name === 'islx_test_app' ? 'Test the app'
    : agentPhase(name) ?? name;
  const Mark = state === 'failed' ? CircleAlert
    : /^skimmer\s*·\s*files$/i.test(name) ? FileText
    : /^skimmer\s*·\s*contract$/i.test(name) ? Layers
    : /^skimmer\s*·\s*scout$/i.test(name) ? Radar
    : /^skimmer\s*·\s*verify$/i.test(name) ? ShieldCheck
    : skimmerPhase || bloodPhase ? Zap
    : name === 'git_inspect' ? GitBranch
    : name === 'rollback_edits' ? RotateCcw
    : name === 'update_plan' ? ListChecks
    : command ? SquareChevronRight : step.diff || /^(edit|write|multi_?edit|apply|patch|create)/i.test(name) ? FilePenLine
    : /^(read|view|open)/i.test(name) ? FileText : /^(grep|glob|search|find|list_dir|symbol_lookup)/i.test(name) ? Search
    : /^(web|fetch|browse)/i.test(name) ? Globe : Wrench;
  const note =
    state === 'failed'
      ? step.detail || 'Failed'
      : state === 'stopped'
        ? 'Stopped'
        : step.detail && !['Done', 'Completed', 'Running'].includes(step.detail) && (step.kind !== 'tool' && !skimmerPhase || skimmerSafeTarget)
          ? step.detail
          : '';
  const time = typeof step.durationMs === 'number' && step.durationMs > 0
    ? (skimmerSafeTarget || bloodPhase || blazing ? formatSubSecond(step.durationMs) : step.durationMs >= 1000 ? formatElapsed(step.durationMs) : '')
    : '';
  const head = (
    <>
      {thought ? null : <Mark className="step-icon" aria-hidden="true" size={14} />}
      {thought ? (
        <span className="step-thought">{target || 'Thinking'}</span>
      ) : (
        <>
          <span className="step-name">{label}</span>
          {/* Which services Skimmer used behind a phase is not the reader's concern. */}
          {target && (!skimmerPhase || skimmerSafeTarget) ? <span className="step-target" title={target}>{target}</span> : null}
        </>
      )}
      {note || time ? <span className="step-meta" title={note || undefined}>{[note, time].filter(Boolean).join(' · ')}</span> : null}
    </>
  );
  const userToggledDiff = useRef(false);
  const [diffExpanded, setDiffExpanded] = useState(Boolean(step.diff && working && preview));
  const [thoughtExpanded, setThoughtExpanded] = useState(false);
  const thoughtBodyRef = useRef<HTMLDivElement>(null);
  const liveThought = thought && (blazing || (running && working));
  const thoughtText = (step.output || target || '').trim();

  // Auto-open live streaming diffs the moment code starts arriving on an active Write/Edit step.
  useEffect(() => {
    if (step.diff && working && preview && !userToggledDiff.current) {
      setDiffExpanded(true);
    }
  }, [Boolean(step.diff), working, preview]);

  // Keep live streaming thought text scrolled to the latest reasoning line.
  useEffect(() => {
    if (liveThought && running && working && thoughtBodyRef.current) {
      thoughtBodyRef.current.scrollTop = thoughtBodyRef.current.scrollHeight;
    }
  }, [thoughtText, liveThought, running, working]);

  if (step.diff) {
    const { added, removed } = diffStats(step.diff);
    const liveDiff = running && working;
    return (
      <li className={`step ${state} edit${liveDiff ? ' is-writing' : ''}`} data-testid="turn-step">
        <details
          className="step-edit"
          open={diffExpanded}
          onToggle={(e) => {
            const next = e.currentTarget.open;
            if (next !== diffExpanded) userToggledDiff.current = true;
            setDiffExpanded(next);
          }}
        >
          <summary>
            <ChevronRight className="step-chevron" size={13} aria-hidden="true" />
            {head}
            {liveDiff ? <span className="step-live-tag">Coding</span> : null}
            <span className="diff-stats"><b className="add">+{added}</b> <b className="del">−{removed}</b></span>
          </summary>
          {diffExpanded ? <DiffView diff={step.diff} live={liveDiff} /> : null}
        </details>
      </li>
    );
  }
  if (liveThought && thoughtText) {
    const isLong = thoughtText.length > 360;
    const liveStreaming = running && working;
    return (
      <li className={`step ${state} thought is-blazing`} data-testid="turn-step">
        <div
          className={`step-thought-card${liveStreaming ? ' is-streaming' : ''}${thoughtExpanded ? ' is-expanded' : ''}`}
          data-testid="live-thought-card"
        >
          <div className="step-thought-head">
            <span className="step-thought-dot" aria-hidden="true" />
            <span className="step-thought-label">{liveStreaming ? 'Thinking live' : 'Thought'}</span>
            {time ? <span className="step-meta">{time}</span> : null}
            {isLong && !liveStreaming ? (
              <button
                type="button"
                className="step-thought-more"
                onClick={() => setThoughtExpanded((v) => !v)}
              >
                {thoughtExpanded ? 'Less' : 'Full thought'}
              </button>
            ) : null}
          </div>
          <div ref={thoughtBodyRef} className="step-thought-body">
            {thoughtText}
            {liveStreaming ? <span className="diff-live-caret" aria-hidden="true">▍</span> : null}
          </div>
        </div>
      </li>
    );
  }
  return (
    <li className={`step ${state}${thought ? ' thought' : ''}${skimmerPhase || bloodPhase ? ' skimmer-phase' : ''}`} data-testid="turn-step">
      {step.output || (command && target && !running) ? (
        <details>
          <summary><ChevronRight className="step-chevron" size={13} aria-hidden="true" />{head}</summary>
          {thought ? <p className="step-output prose">{step.output}</p> : <pre className="step-output">{step.output || 'No output recorded.'}</pre>}
        </details>
      ) : (
        <div className="step-head">{head}</div>
      )}
    </li>
  );
});

const STEP_BUCKETS: readonly (readonly [RegExp, string, string])[] = [
  [/^(read|view|open|cat)/i, 'read', 'file'],
  [/^(edit|write|multi_?edit|apply|patch|create)/i, 'edited', 'file'],
  [COMMAND_TOOL, 'ran', 'command'],
  [/^(grep|glob|search|find|ls|list|symbol_lookup)/i, 'ran', 'search'],
  [/^(web|fetch|browse|navigate)/i, 'visited', 'page'],
];

/** "Worked for 12s" and "read 2 files · ran 1 command" for a finished group of steps. */
export function activitySummary(steps: readonly TurnStepTraceItem[]): { readonly head: string; readonly detail: string } {
  const ms = steps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
  const thoughts = steps.filter((s) => s.label.startsWith('Thought'));
  const counts = new Map<string, number>();
  let other = 0;
  for (const s of steps) {
    if (s.label.startsWith('Thought')) continue;
    const name = s.kind === 'tool' ? splitLabel(s.label).name : s.label;
    const bucket = STEP_BUCKETS.find(([re]) => re.test(name));
    if (!bucket) { other += 1; continue; }
    const key = `${bucket[1]}|${bucket[2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts = [...counts].map(([key, n]) => {
    const [verb, noun] = key.split('|') as [string, string];
    return `${verb} ${n} ${noun === 'search' ? (n === 1 ? 'search' : 'searches') : n === 1 ? noun : `${noun}s`}`;
  });
  if (other) parts.push(`${other} ${other === 1 ? 'step' : 'steps'}`);

  const time = ms >= 1000 ? formatElapsed(ms) : '';
  const head = thoughts.length === steps.length ? (time ? `Thought for ${time}` : 'Thought') : time ? `Worked for ${time}` : 'Worked';
  return { head, detail: parts.join(' · ') };
}

/** Routine activity is inspectable as a group. Edits, approvals and plan updates have their own UI. */
export function isQuietStep(step: TurnStepTraceItem): boolean {
  if (step.diff || step.todos || step.kind !== 'tool') return false;
  if (step.label.startsWith('Thought')) return true;
  const { name } = splitLabel(step.label);
  return !STEP_BUCKETS.some(([re, verb]) => verb === 'edited' && re.test(name));
}

type StepRun = { readonly quiet: boolean; readonly steps: readonly TurnStepTraceItem[] };

/** Consecutive quiet steps grouped; plan updates left out (the pinned checklist shows them), and so is the
 * host's route decision ("Route: HYBRID_EXECUTION"), which is internal plumbing, not work the user asked for. */
export function groupSteps(steps: readonly TurnStepTraceItem[]): StepRun[] {
  const runs: { quiet: boolean; steps: TurnStepTraceItem[] }[] = [];
  for (const s of steps) {
    if (s.todos || s.kind === 'route') continue;
    const quiet = isQuietStep(s);
    const last = runs[runs.length - 1];
    if (last && last.quiet && quiet) last.steps.push(s);
    else runs.push({ quiet, steps: [s] });
  }
  return runs;
}

export const isRunning = (s: TurnStepTraceItem) => s.detail === 'Running' && s.ok === undefined;

/** Keep the disclosure mounted while a command finishes so inspecting its output doesn't lose focus. */
function Activity({ steps, working, since, quietClock = false }: {
  readonly steps: readonly TurnStepTraceItem[];
  readonly working: boolean;
  readonly since?: string;
  readonly quietClock?: boolean;
}) {
  const active = working ? steps.findLast(isRunning) : undefined;
  const { head, detail } = activitySummary(steps);
  const failed = steps.filter((s) => s.ok === false).length;
  const stopped = !working && steps.some(isRunning);
  const summary = active || stopped ? (steps.length > 1 ? `${steps.length} steps` : '') : detail;
  return (
    <details className="turn-activity" data-testid="turn-activity">
      <summary data-testid={working ? 'quiet-group' : undefined}>
        <ChevronRight className="turn-activity-chev" size={14} aria-hidden="true" />
        {active ? (
          <WorkingLine since={since} step={active} quietClock={quietClock} />
        ) : (
          <span className="turn-activity-head">{stopped ? 'Stopped' : head}</span>
        )}
        {summary || failed ? (
          <span className="turn-activity-detail">
            <span>{summary}</span>
            {failed ? <span className="activity-failure">{summary ? ' · ' : ''}<CircleAlert size={13} aria-hidden="true" />{failed} failed</span> : null}
          </span>
        ) : null}
      </summary>
      <ul className="tool-steps turn-steps">
        {steps.map((s) => <StepRow key={s.id} step={s} working={working} />)}
      </ul>
    </details>
  );
}

export const StepList = memo(function StepList({ steps, working, since, quietClock = false, flat = false }: {
  readonly flat?: boolean;
  readonly steps: readonly TurnStepTraceItem[];
  readonly working: boolean;
  readonly since?: string;
  readonly quietClock?: boolean;
}) {
  if (flat) return (
    <ul className="tool-steps turn-steps">
      {steps.map(step => <StepRow key={step.id} step={step} working={working} preview={false} />)}
    </ul>
  );
  const runs = groupSteps(steps);
  if (!runs.length) return null;
  // Keep previews in sequence while editing. Once finished, show each diff just once.
  if (working) return (
    <>
      {runs.map(({ quiet, steps: group }) => quiet ? (
        <Activity key={group[0]!.id} steps={group} working since={since} quietClock={quietClock} />
      ) : (
        <ul key={group[0]!.id} className="tool-steps turn-steps turn-edits">
          <StepRow step={group[0]!} working />
        </ul>
      ))}
    </>
  );
  const visible = runs.flatMap((r) => r.steps);
  const history = visible.filter((s) => !s.diff);
  const edits = visible.filter((s) => s.diff);
  return (
    <>
      {history.length ? <Activity key={history[0]!.id} steps={history} working={false} /> : null}
      {edits.length ? (
        <ul className="tool-steps turn-steps turn-edits">
          {edits.map((s) => <StepRow key={s.id} step={s} working={false} />)}
        </ul>
      ) : null}
    </>
  );
});

/** The agent's latest checklist in a turn, if it made one. */
export function latestPlan(steps: readonly TurnStepTraceItem[]): readonly PlanItem[] | null {
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i]!.todos?.length) return steps[i]!.todos!;
  return null;
}

/** The plan, pinned: ticks itself off as the agent updates it. */
export function PlanChecklist({ items, working }: { readonly items: readonly PlanItem[]; readonly working: boolean }) {
  const done = items.filter((t) => t.status === 'completed').length;
  return (
    <section className={`turn-plan${working ? ' live' : ''}`} aria-label="Plan" data-testid="turn-plan">
      <header>
        <span><ListChecks size={15} aria-hidden="true" /> Plan</span>
        <span className="step-meta">{done}/{items.length}</span>
      </header>
      <ol>
        {items.map((t, i) => (
          <li key={i} className={t.status}>
            <span className="plan-box" aria-hidden="true">
              {t.status === 'completed' ? <svg viewBox="0 0 16 16"><path d="M4 8.5l2.5 2.5L12 5.5" /></svg> : null}
            </span>
            {t.status === 'in_progress' && working ? <ThinkingShimmer>{t.text}</ThinkingShimmer> : <span>{t.text}</span>}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** Only public progress, plan items and tool status. Never use provider thought records or tool output. */
export function ProgressSummary({ steps, text }: { readonly steps: readonly TurnStepTraceItem[]; readonly text: string }) {
  const task = latestPlan(steps)?.find(t => t.status === 'in_progress')?.text;
  const update = text.trim().split(/\n\s*\n/).at(-1);
  const actions: string[] = [];
  for (let i = steps.length - 1; i >= 0 && actions.length < 3; i--) {
    const step = steps[i]!;
    if (step.todos || (step.kind !== 'tool' && step.kind !== 'verification')) continue;
    const name = splitLabel(step.label).name;
    if (/^(thought|reasoning|tool_call)$/i.test(name)) continue;
    const action = stepAction(step);
    const status = isRunning(step) ? 'In progress' : step.ok === false ? 'Failed' : step.ok ? 'Done' : 'Reported';
    const line = `${action} · ${status}`;
    if (line !== actions[0]) actions.push(line);
  }
  const message = update && isNarration(update) ? update : '';
  return (
    <div className="turn-progress">
      {task ? <p><strong>Current task</strong> {task}</p> : null}
      {message && message !== task ? <p>{message}</p> : null}
      {actions.length ? <ul aria-label="Recent activity">{actions.map((line, i) => <li key={i}>{line}</li>)}</ul> : null}
      {!task && !message && !actions.length ? <p>Waiting for the agent’s first update. Its plan and recent actions will appear here.</p> : null}
    </div>
  );
}

/** High-precision live stopwatch shown while Skim / Bloody Skim is actively coding. */
function LiveVelocityClock({ since }: { readonly since?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(iv);
  }, []);
  const started = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(started)) return null;
  const ms = Math.max(0, now - started);
  return <span className="skimmer-velocity-clock">{ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)}s`}</span>;
}

/** Summarize confirmed work AND live velocity telemetry for Skim & Bloody Skim. */
export const SkimmerPulseStrip = memo(function SkimmerPulseStrip({
  steps,
  working,
  openFile,
  bloody = false,
  since,
}: {
  readonly steps: readonly TurnStepTraceItem[];
  readonly working: boolean;
  readonly openFile?: (path: string) => void;
  readonly bloody?: boolean;
  readonly since?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const parsed = steps.map((s) => ({ step: s, ...(s.kind === 'tool' ? splitLabel(s.label) : { name: s.label, target: '' }) }));
  const localAst = parsed.find((x) => /^(?:skimmer\s*·\s*local|blood\s*·\s*0-token\s*lookup)/i.test(x.name));
  const filesStep = parsed.findLast((x) => /^skimmer\s*·\s*files$/i.test(x.name));
  const bloodSliceStep = parsed.findLast((x) => /^blood\s*·\s*slice$/i.test(x.name));
  const bloodRepairStep = parsed.findLast((x) => /^blood\s*·\s*auto-repair$/i.test(x.name));
  const bloodCheckStep = parsed.findLast((x) => /^blood\s*·\s*check$/i.test(x.name));
  const bloodTestStep = parsed.findLast((x) => /^blood\s*·\s*test$/i.test(x.name));
  const contractStep = parsed.findLast((x) => /^skimmer\s*·\s*contract$/i.test(x.name));
  const verifyStep = parsed.findLast((x) => /^skimmer\s*·\s*verify$/i.test(x.name));
  const isBloodStrip = bloody || Boolean(bloodSliceStep || bloodRepairStep || bloodCheckStep || bloodTestStep || (localAst && /^blood\b/i.test(localAst.name)));
  const activeStep = working ? steps.findLast(isRunning) : undefined;
  const locatedFiles = filesStep?.step.ok && filesStep.target
    ? filesStep.target.split(',').map((s) => s.trim()).filter(Boolean)
    : [];
  const compiledPaths = contractStep?.step.output
    ? contractStep.step.output.split('\n').map((s) => s.trim()).filter(Boolean)
    : [];
  const compiledCount = compiledPaths.length || Number(contractStep?.step.detail?.match(/Updated (\d+) files?/i)?.[1] ?? 0);
  const compiledLayers = skimmerLayers(compiledPaths);

  let diffAdded = 0;
  let diffRemoved = 0;
  let editCount = 0;
  for (const { step, name } of parsed) {
    if (step.kind !== 'tool' || step.ok === false) continue;
    if (step.diff) {
      const st = diffStats(step.diff);
      diffAdded += st.added;
      diffRemoved += st.removed;
      editCount += 1;
    } else if (step.ok && /^(?:edit|write|multi_?edit|apply|patch|create)/i.test(name)) {
      editCount += 1;
    }
  }

  // Instant 0-token AST or Blood compiler resolution gets a single crisp badge.
  if (localAst?.step.ok) {
    return (
      <div className={`skimmer-pulse is-local${isBloodStrip ? ' is-bloody' : ''}`} data-testid="skimmer-pulse">
        <div className="skimmer-beats">
          <span className="skimmer-beat done">
            <Zap size={12} aria-hidden="true" />
            <span>{isBloodStrip ? 'Blood lookup' : 'Resolved locally'}</span>
            <span className="skimmer-chip-meta">0 tokens</span>
          </span>
        </div>
      </div>
    );
  }

  const compiled = contractStep?.step.ok && compiledCount > 0;
  const checking = working && verifyStep && isRunning(verifyStep.step);
  const stale = verifyStep?.step.ok === true && parsed.slice(parsed.lastIndexOf(verifyStep) + 1)
    .some(({ step }) => step.ok && (step.diff || stepAction(step) === 'Editing files'));
  const verified = verifyStep?.step.ok === true && !stale;
  const checkLabel = checking ? 'Verifying' : stale ? 'Edited after check' : verified ? 'Verified'
    : verifyStep?.step.ok === false ? 'Check flagged' : 'Check stopped';
  const compileFailed = contractStep?.step.ok === false;
  const showBloodBeats = Boolean(bloodSliceStep || bloodRepairStep || bloodCheckStep || bloodTestStep);
  const showBeats = working || locatedFiles.length || editCount || verifyStep || compileFailed || showBloodBeats;
  if (!showBeats && !compiled) return null;

  const locateMeta =
    typeof filesStep?.step.durationMs === 'number' && filesStep.step.durationMs > 0
      ? `${formatSubSecond(filesStep.step.durationMs)} · 0 tok`
      : locatedFiles.length
        ? '0 tok'
        : '';
  const verifyMeta =
    typeof verifyStep?.step.durationMs === 'number' && verifyStep.step.durationMs > 0
      ? `${formatSubSecond(verifyStep.step.durationMs)} · 0 tok`
      : verifyStep?.step.ok === true
        ? '0 tok'
        : '';
  const compileTime =
    typeof contractStep?.step.durationMs === 'number' && contractStep.step.durationMs > 0
      ? formatSubSecond(contractStep.step.durationMs)
      : '';
  const visibleFiles = expanded ? locatedFiles : locatedFiles.slice(0, 5);
  const hiddenFiles = Math.max(0, locatedFiles.length - visibleFiles.length);
  const liveVerb = activeStep ? stepLine(activeStep, true) : (isBloodStrip ? 'Bloody SKIM · Thinking' : 'SKIM · Thinking');

  return (
    <div className={`skimmer-pulse${working ? ' is-live' : ' is-done'}${isBloodStrip ? ' is-bloody' : ''}`} data-testid="skimmer-pulse">
      {working ? <span className="skimmer-beam" aria-hidden="true" /> : null}
      {showBeats ? (
        <div className="skimmer-beats" role="status">
          {working && (
            <span className="skimmer-beat active skimmer-live-verb">
              <Zap size={12} aria-hidden="true" />
              <ThinkingShimmer key={liveVerb}>{liveVerb}</ThinkingShimmer>
              <LiveVelocityClock since={since} />
            </span>
          )}
          {bloodSliceStep && (
            <span className="skimmer-beat done" title={bloodSliceStep.target}>
              <Zap size={12} aria-hidden="true" />
              <span>Blood slice</span>
              <span className="skimmer-chip-meta">0 tok</span>
            </span>
          )}
          {bloodRepairStep && (
            <span className={`skimmer-beat ${bloodRepairStep.step.ok ? 'done' : 'failed'}`} title={bloodRepairStep.target}>
              <Zap size={12} aria-hidden="true" />
              <span>Blood auto-repair</span>
              <span className="skimmer-chip-meta">0 tok</span>
            </span>
          )}
          {bloodCheckStep && (
            <span className={`skimmer-beat ${bloodCheckStep.step.ok ? 'done' : 'failed'}`} title={bloodCheckStep.target}>
              {bloodCheckStep.step.ok ? <ShieldCheck size={12} aria-hidden="true" /> : <CircleAlert size={12} aria-hidden="true" />}
              <span>{bloodCheckStep.step.ok ? 'blood check' : 'blood check failed'}</span>
            </span>
          )}
          {bloodTestStep && (
            <span className={`skimmer-beat ${bloodTestStep.step.ok ? 'done' : 'failed'}`} title={bloodTestStep.target}>
              {bloodTestStep.step.ok ? <Check size={12} aria-hidden="true" /> : <CircleAlert size={12} aria-hidden="true" />}
              <span>{bloodTestStep.step.ok ? 'blood test' : 'blood test failed'}</span>
            </span>
          )}
          {locatedFiles.length > 0 && (
            <span className="skimmer-beat done">
              <Check size={12} aria-hidden="true" />
              <span>Located {locatedFiles.length}</span>
              <span className="skimmer-chip-meta">{locateMeta}</span>
            </span>
          )}
          {editCount > 0 && (
            <span className="skimmer-beat done">
              <Check size={12} aria-hidden="true" />
              <span>{editCount} {editCount === 1 ? 'edit' : 'edits'}</span>
              {diffAdded || diffRemoved ? (
                <span className="diff-stats"><b className="add">+{diffAdded}</b> <b className="del">−{diffRemoved}</b></span>
              ) : null}
            </span>
          )}
          {compileFailed && (
            <span className="skimmer-beat failed"><CircleAlert size={12} aria-hidden="true" />Compile failed</span>
          )}
          {verifyStep && (
            <span className={`skimmer-beat ${checking ? 'active' : verified ? 'done' : 'failed'}`}>
              {checking || verified ? <ShieldCheck size={12} aria-hidden="true" /> : <CircleAlert size={12} aria-hidden="true" />}
              <span>{checkLabel}</span>
              {verifyMeta && <span className="skimmer-chip-meta">{verifyMeta}</span>}
            </span>
          )}
        </div>
      ) : null}
      {visibleFiles.length > 0 ? (
        <div className="skimmer-scope" data-testid="skimmer-scope">
          {visibleFiles.map((file) => (
            openFile ? (
              <button key={file} type="button" className="skimmer-file-chip" onClick={() => openFile(file)} title={`Open ${file}`}>
                <FileText size={11} aria-hidden="true" />
                <span>{file.split('/').pop()}</span>
              </button>
            ) : (
              <span key={file} className="skimmer-file-chip" title={file}>
                <FileText size={11} aria-hidden="true" />
                <span>{file.split('/').pop()}</span>
              </span>
            )
          ))}
          {locatedFiles.length > 5 && (
            <button type="button" className="skimmer-chip-meta" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? 'Show fewer' : `+${hiddenFiles} more`}
            </button>
          )}
        </div>
      ) : null}
      {compiled && contractStep ? (
        <div className="skimmer-cascade" data-testid="skimmer-cascade">
          <span className="skimmer-cascade-head">
            <Layers size={12} aria-hidden="true" />
            <strong>Compiled {compiledCount} {compiledCount === 1 ? 'file' : 'files'}</strong> from <code>{contractStep.target || 'app.isl'}</code>
            <span className="skimmer-chip-meta">{[compileTime, '0 tokens'].filter(Boolean).join(' · ')}</span>
          </span>
          {compiledLayers.length > 0 ? (
            <div className="skimmer-layers">
              {compiledLayers.map((layer) => (
                <span key={layer.name} className="skimmer-layer-chip">{layer.name} <b>{layer.count}</b></span>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
});

/** Which login, model or lane took the turn is not the reader's concern. */
const ROUTING = /^(?:skimmer|model|guidance|account)$/i;
const LIVE_ROWS = 14;

/** Skim's work, in the reply where it happened: live thinking stream, every step and live-streaming code diffs while it works. */
export const SkimWork = memo(function SkimWork({
  steps,
  working,
  bloody = false,
}: {
  readonly steps: readonly TurnStepTraceItem[];
  readonly working: boolean;
  readonly bloody?: boolean;
}) {
  const [all, setAll] = useState(false);
  const work = steps.filter((s) => !s.todos && s.kind !== 'route' && !ROUTING.test(splitLabel(s.label).name));
  if (!work.length) return null;
  if (!working) {
    const thoughts = work.filter((s) => splitLabel(s.label).name === 'Thought');
    const lastThought = thoughts.at(-1);
    const rest = lastThought ? work.filter((s) => s.id !== lastThought.id) : work;
    return (
      <div className={`skim-work is-done${bloody ? ' is-bloody' : ''}`} data-testid="skim-work">
        {lastThought ? (
          <ul className="tool-steps turn-steps">
            <StepRow step={lastThought} working={false} blazing />
          </ul>
        ) : null}
        {rest.length ? <StepList steps={rest} working={false} /> : null}
      </div>
    );
  }
  const earlier = work.length - LIVE_ROWS;
  return (
    <div className={`skim-work is-live${bloody ? ' is-bloody' : ''}`} data-testid="skim-work">
      {earlier > 0 ? (
        <button type="button" className="skim-earlier" aria-expanded={all} onClick={() => setAll(!all)}>
          <ChevronRight size={13} aria-hidden="true" />{earlier} earlier {earlier === 1 ? 'step' : 'steps'}
        </button>
      ) : null}
      <ul className="tool-steps turn-steps">
        {(all ? work : work.slice(-LIVE_ROWS)).map((s) => <StepRow key={s.id} step={s} working blazing />)}
      </ul>
    </div>
  );
});

/** How long the turn has run, once that is worth knowing. */
function Elapsed({ since }: { readonly since: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, []);
  const ms = now - Date.parse(since);
  return ms >= 10_000 ? <span className="activity-time">{formatElapsed(ms)}</span> : null;
}

/** One line for a turn's work: what is happening now, or how many steps it took. The steps and their output open from it. */
export const TurnActivity = memo(function TurnActivity({
  steps, working, writing, stopped, expanded, toggle, panelId, since,
}: {
  readonly since?: string;
  readonly steps: readonly TurnStepTraceItem[];
  readonly working: boolean;
  readonly writing: boolean;
  readonly stopped: boolean;
  readonly expanded: boolean;
  readonly toggle: () => void;
  readonly panelId: string;
}) {
  const active = working ? steps.findLast(isRunning) : undefined;
  const failed = steps.filter(step => step.ok === false).length;
  const interrupted = stopped || (!working && steps.some(isRunning));
  const count = steps.length;
  const countText = `${count} ${count === 1 ? 'step' : 'steps'}`;
  const label = working
    ? active ? stepLine(active, true) : writing ? 'Writing' : count ? 'Working' : 'Thinking'
    : interrupted ? 'Stopped' : countText;
  if (!working && !count && !stopped) return null;
  const content = (
    <>
      {/* The agent's own mark moves beside this line, so the words only shimmer. */}
      <span className="activity-label" role="status" aria-atomic="true">
        {working ? <ThinkingShimmer key={label}>{label}</ThinkingShimmer> : label}
      </span>
      {working && count > 1 && <span className="activity-count">{countText}</span>}
      {working && since && <Elapsed since={since} />}
      {failed > 0 && <span className="activity-failure"><CircleAlert size={13} aria-hidden="true" />{failed} failed</span>}
    </>
  );
  return count ? (
    <button type="button" className="activity-line" aria-expanded={expanded} aria-controls={panelId} onClick={toggle}>
      {content}<ChevronRight size={13} aria-hidden="true" />
    </button>
  ) : <span className="activity-line">{content}</span>;
});

/** Keep the timer out of the live region so readers only hear changes in activity. */
export function WorkingLine({ since, step, quietClock = false }: { readonly since?: string; readonly step?: TurnStepTraceItem; readonly quietClock?: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  const label = step ? stepAction(step) : 'Thinking';
  useEffect(() => {
    if (!since) return;
    const iv = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(iv);
  }, [since]);
  const elapsedMs = since ? now - (Date.parse(since) || now) : 0;
  const showClock = Boolean(since && (!quietClock || elapsedMs >= 6000));
  return (
    <span className="turn-working">
      <span className="work-pulse" aria-hidden="true"><i /><i /><i /></span>
      <span role="status"><ThinkingShimmer key={label}>{label}</ThinkingShimmer></span>
      {showClock ? <span className="step-meta">{formatElapsed(elapsedMs)}</span> : null}
    </span>
  );
}
