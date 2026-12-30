import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ptyBridge } from './terminal-registry';
import { BackgroundAgents } from './background-agents';
import { COMMAND_TOOL, splitLabel } from './tool-activity';
import { failureSpan } from './composer-helpers';
import type { ConversationThread } from '../workspaceClient';
import { DiffReview, composeReviewed, toReviewHunks, type Verdict } from './diff-review';
import { errText, type V4Ctx } from './model';
import { Icon, Tag, ago, short } from './ui';

// xterm needs a browser; loading it on first use keeps it out of the node test environment and the first paint.
const XtermPane = lazy(() => import('./xterm-pane').then((m) => ({ default: m.XtermPane })));

type TermTab = 'terminal' | 'agent' | 'problems' | 'output';

interface TermLine {
  readonly k: 'cmd' | 'out' | 'ok' | 'err' | 'dim';
  readonly t: string;
}

type ExecBridge = {
  spawn(r: unknown): Promise<{ id: string }>;
  kill(id: string): Promise<void>;
  onOutput(l: (p: unknown) => void): () => void;
  onStateChanged(l: (p: unknown) => void): () => void;
};

const execBridge = () => (window as unknown as { wholestackExecution?: ExecBridge }).wholestackExecution ?? null;
const fileName = (p: string): string => p.split('/').pop() ?? p;

// Derive the Agent tab from its owning thread, including turns that finished while it was hidden.
function agentCommands(thread?: ConversationThread) {
  const lines: TermLine[] = [];
  let running = false;
  const turns = thread?.turns ?? [];
  for (let i = turns.length - 1; i >= 0 && lines.length < 180; i--) {
    const turn = turns[i]!;
    for (let j = turn.steps.length - 1; j >= 0 && lines.length < 180; j--) {
      const step = turn.steps[j]!;
      if (step.kind !== 'tool') continue;
      const { name, target } = splitLabel(step.label);
      if (!COMMAND_TOOL.test(name)) continue;
      const pending = step.detail === 'Running' && step.ok === undefined;
      const live = pending && !turn.completedAt && thread?.isWorking && i === turns.length - 1;
      if (live) running = true;
      const detail = step.detail && !['Done', 'Completed', 'Running'].includes(step.detail) ? step.detail : '';
      const result = step.output || detail || (live ? '' : pending ? 'Stopped' : step.ok === false ? 'Command failed' : '✓ Completed');
      const available = 180 - lines.length - 1;
      const output = result && available > 0 ? result.split('\n').slice(-available) : [];
      lines.unshift({ k: 'cmd', t: target || 'Command' }, ...output.map((t): TermLine => ({
        k: step.ok === false ? 'err' : /^✓|passed|no type errors/i.test(t) ? 'ok' : 'out', t,
      })));
    }
  }
  if (!lines.length) lines.push({ k: 'dim', t: 'Commands the agent runs show up here, live.' });
  return { lines, running };
}

export { BackgroundAgents };

/* ---------------- Thread Terminal ---------------- */

// Keep mounted when hidden so shell output and processes stay alive across tool and thread switches.
export function ThreadTerminal({
  ctx,
  conversationId,
  visible,
  isPrimaryThread,
  onClose,
}: {
  readonly ctx: V4Ctx;
  readonly conversationId: string;
  readonly visible: boolean;
  readonly isPrimaryThread: boolean;
  readonly onClose: () => void;
}) {
  const { snap } = ctx;
  const thread = snap.conversations.find((c) => c.conversationId === conversationId);
  const cwd = thread?.checkoutPath || (snap.project.repoPath && snap.project.repoPath !== '.' ? snap.project.repoPath : null);
  const branch = thread?.branch || snap.project.branch;
  const project = snap.project.name;
  const [tab, setTab] = useState<TermTab>('terminal');
  const [shells, setShells] = useState(['zsh-1']);
  const [active, setActiveState] = useState('zsh-1');
  const [split, setSplit] = useState<string | null>(null);
  const shellSeq = useRef(1);
  const agentRef = useRef<HTMLDivElement>(null);

  const { lines, running } = useMemo(
    () => (tab === 'agent' && visible ? agentCommands(thread) : { lines: [] as TermLine[], running: false }),
    [tab, visible, thread],
  );

  const setActive = (id: string) => {
    if (id === split) setSplit(null);
    setActiveState(id);
    setTab('terminal');
  };

  const addShell = () => {
    const id = `zsh-${++shellSeq.current}`;
    setShells((prev) => [...prev, id]);
    return id;
  };

  const closeShell = (id: string) => {
    if (shells.length === 1) return;
    const next = shells.filter((s) => s !== id);
    setShells(next);
    if (split === id || (active === id && split)) setSplit(null);
    if (active === id) setActive(split && split !== id ? split : next[0]!);
  };

  const toggleSplit = () => {
    if (split) return setSplit(null);
    const other = shells.find((s) => s !== active) ?? addShell();
    setSplit(other);
    setTab('terminal');
  };

  useEffect(() => {
    if (visible && tab === 'agent') agentRef.current?.scrollTo(0, agentRef.current.scrollHeight);
  }, [lines, tab, visible]);

  const problems = snap.latestVibecheckReport?.securityFindings ?? [];
  const label = (id: string) => `Terminal ${id.split('-')[1]}`;
  const hasPty = Boolean(ptyBridge() && cwd);

  return (
    <div className="eng-terminal" data-testid="dock-terminal" hidden={!visible}>
      <div className="eng-terminal-head">
        <div className="eng-terminal-tabs">
          {shells.map((id) => (
            <span key={id} className={`eng-term-tab ${tab === 'terminal' && (active === id || split === id) ? 'active' : ''}`}>
              <button type="button" onClick={() => setActive(id)} data-testid={`term-tab-${id}`}>
                <Icon name="terminal" /> {label(id)}
              </button>
              {shells.length > 1 ? (
                <button type="button" className="eng-term-tab-x" aria-label={`Close ${label(id)}`} onClick={() => closeShell(id)}>
                  <Icon name="x" />
                </button>
              ) : null}
            </span>
          ))}
          <button type="button" className="eng-term-add" aria-label="New terminal" title="New terminal" data-testid="term-add" onClick={() => setActive(addShell())}>
            <Icon name="plus" />
          </button>
          <span className="eng-term-sep" />
          <button type="button" className={tab === 'agent' ? 'active' : ''} onClick={() => setTab('agent')} data-testid="term-tab-agent" title="Commands the agent runs, live">
            Agent
            {running ? <span className="v4-spin eng-term-spin" /> : null}
          </button>
          <button type="button" className={tab === 'problems' ? 'active' : ''} onClick={() => setTab('problems')}>
            Problems{problems.length ? ` (${problems.length})` : ''}
          </button>
          <button type="button" className={tab === 'output' ? 'active' : ''} onClick={() => setTab('output')}>
            Output
          </button>
        </div>
        <div className="eng-terminal-actions">
          <button type="button" className={`icon-btn ${split ? 'on' : ''}`} aria-label={split ? 'Unsplit terminal' : 'Split terminal'} title={split ? 'Unsplit' : 'Split terminal'} data-testid="term-split" onClick={toggleSplit}>
            <Icon name="sidebar" />
          </button>
          <button type="button" className="icon-btn" aria-label="Close terminal" title="Close terminal (⌘J)" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
      </div>

      <div className={`eng-term-panes ${split ? 'split' : ''}`} hidden={tab !== 'terminal'}>
        {shells.map((id) => (
          hasPty ? (
            <Suspense key={id} fallback={null}>
              <XtermPane
                id={`${conversationId}:${id}`}
                cwd={cwd!}
                primary={isPrimaryThread && id === active}
                visible={visible && tab === 'terminal' && (id === active || id === split)}
              />
            </Suspense>
          ) : (
            <ShellPane
              key={id}
              id={id}
              primary={id === active}
              visible={visible && tab === 'terminal' && (id === active || id === split)}
              project={project}
              branch={branch}
              cwd={cwd}
              allPaths={snap.repoFiles}
              onSendFailure={ctx.draft}
            />
          )
        ))}
      </div>

      {tab === 'agent' ? (
        <div ref={agentRef} className="eng-terminal-body" data-testid="agent-terminal">
          {lines.map((l, i) => (
            <div key={i} className={`eng-term-line is-${l.k}`}>
              {l.k === 'cmd' ? (
                <>
                  <span className="eng-term-agent">agent</span> <span className="eng-term-arrow">❯</span> {l.t}
                </>
              ) : (
                l.t || ' '
              )}
            </div>
          ))}
        </div>
      ) : null}

      {tab === 'problems' ? (
        <div className="eng-terminal-body">
          {problems.length === 0 ? (
            <div className="eng-term-line is-ok">✓ No security or static problems detected.</div>
          ) : (
            problems.map((p, i) => (
              <div key={i} className="eng-term-line is-err">
                [{p.severity}] {p.ruleId} · {p.path} — {p.message}
              </div>
            ))
          )}
        </div>
      ) : null}

      {tab === 'output' ? (
        <div className="eng-terminal-body">
          <div className="eng-term-line is-dim">SkimpCode Workspace Host · {cwd ?? 'preview checkout'}</div>
          <div className="eng-term-line is-out">Branch: {branch} · {snap.repoFiles.length} tracked files</div>
        </div>
      ) : null}
    </div>
  );
}

/** One fallback shell (used when the native PTY bridge is absent, e.g. browser preview or tests). */
function ShellPane({
  id,
  visible,
  primary,
  project,
  branch,
  cwd,
  allPaths,
  onSendFailure,
}: {
  readonly id: string;
  readonly visible: boolean;
  readonly primary: boolean;
  readonly project: string;
  readonly branch: string;
  readonly cwd: string | null;
  readonly allPaths: readonly string[];
  readonly onSendFailure?: (text: string) => void;
}) {
  const [lines, setLinesState] = useState<TermLine[]>(() => [{ k: 'dim', t: `${project} · ${branch}` }]);
  const setLines = useCallback((f: (prev: TermLine[]) => TermLine[]) => {
    setLinesState((prev) => f(prev).slice(-240));
  }, []);
  const [input, setInput] = useState('');
  const [runId, setRunId] = useState<string | null>(null);
  const runRef = useRef<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const bridge = useMemo(execBridge, []);

  useEffect(() => {
    if (!bridge) return;
    const off1 = bridge.onOutput((p) => {
      const chunk = p as { sessionId?: string; data?: string };
      if (!chunk.sessionId || chunk.sessionId !== runRef.current) return;
      const data = String(chunk.data ?? '');
      if (!data) return;
      const chunkLines = data.replace(/\r/g, '').split('\n').filter((l, i, arr) => l.length > 0 || i < arr.length - 1);
      setLines((prev) => [...prev, ...chunkLines.map((t) => ({ k: (/✓|passed/i.test(t) ? 'ok' : /error|failed/i.test(t) ? 'err' : 'out') as TermLine['k'], t }))]);
    });
    const off2 = bridge.onStateChanged((p) => {
      const s = p as { id?: string; state: string; exitCode: number | null };
      if (!s.id || s.id !== runRef.current || s.state === 'running') return;
      runRef.current = null;
      setRunId(null);
      setLines((prev) => [...prev, { k: s.exitCode === 0 ? 'dim' : 'err', t: `[exit ${s.exitCode ?? s.state}]` }]);
    });
    return () => {
      off1();
      off2();
      if (runRef.current) void bridge.kill(runRef.current).catch(() => undefined);
      runRef.current = null;
    };
  }, [bridge, setLines]);

  useEffect(() => {
    if (visible) bodyRef.current?.scrollTo(0, bodyRef.current.scrollHeight);
  }, [lines, visible]);

  const runCommand = async (raw: string) => {
    const cmd = raw.trim();
    if (!cmd) return;
    setInput('');
    if (cmd === 'clear') {
      setLines(() => []);
      return;
    }
    setLines((prev) => [...prev, { k: 'cmd', t: cmd }]);

    if (bridge && cwd) {
      const sid = `shell_${crypto.randomUUID()}`;
      runRef.current = sid;
      setRunId(sid);
      try {
        await bridge.spawn({ sessionId: sid, kind: 'shell', command: '/bin/sh', argv: ['-c', cmd], cwd });
        if (runRef.current !== sid) void bridge.kill(sid).catch(() => undefined);
      } catch (e) {
        runRef.current = null;
        setRunId(null);
        setLines((prev) => [...prev, { k: 'err', t: errText(e) }]);
      }
      return;
    }

    const [head, ...args] = cmd.split(/\s+/);
    const out: TermLine[] = [];
    if (head === 'help') {
      out.push({ k: 'out', t: 'ls · git status · npm run <dev|test|typecheck|build> · echo <text> · clear' });
    } else if (head === 'ls') {
      const top = [...new Set(allPaths.map((p) => p.split('/')[0]!))].sort();
      out.push({ k: 'out', t: top.join('   ') || '(empty)' });
    } else if (head === 'git' && args[0] === 'status') {
      out.push({ k: 'out', t: `On branch ${branch}` });
    } else if (head === 'echo') {
      out.push({ k: 'out', t: args.join(' ') });
    } else {
      out.push({ k: 'err', t: `command not found in preview shell: ${head} (try "help")` });
    }
    setLines((prev) => [...prev, ...out]);
  };

  return (
    <div ref={bodyRef} hidden={!visible} style={{ order: primary ? 0 : 1 }} className="eng-terminal-body" data-testid={`shell-${id}`} onClick={() => inputRef.current?.focus()}>
      {lines.map((l, i) => (
        <div key={i} className={`eng-term-line is-${l.k}`}>
          {l.k === 'cmd' ? (
            <>
              <span className="eng-term-cwd">~/{project}</span> <span className="eng-term-branch">{branch}</span> <span className="eng-term-arrow">❯</span> {l.t}
            </>
          ) : (
            l.t || ' '
          )}
          {onSendFailure && l.k === 'err' && /^\[exit [1-9]/.test(l.t) ? (
            <button
              type="button"
              className="eng-term-send"
              title="Put the failing part of this output into the chat box"
              onClick={(e) => {
                e.stopPropagation();
                let c = i - 1;
                while (c >= 0 && lines[c]!.k !== 'cmd') c--;
                const span = failureSpan(lines.slice(c + 1, i).map((x) => x.t));
                const cmd = c >= 0 ? lines[c]!.t : 'the command';
                onSendFailure(`\`${cmd}\` failed (${l.t.slice(1, -1)}). Fix it.\n\n~~~\n${span.log}\n~~~${span.omitted ? `\n(${span.omitted} other lines left out)` : ''}\n`);
              }}
            >
              Send failure to chat
            </button>
          ) : null}
        </div>
      ))}
      <form
        className="term-in eng-term-form"
        onSubmit={(e) => {
          e.preventDefault();
          void runCommand(input);
        }}
      >
        <span className="eng-term-cwd">~/{project}</span>
        <span className="eng-term-branch">{branch}</span>
        <span className="eng-term-arrow">❯</span>
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={runId ? 'Running…' : 'Run a command'}
          aria-label="Terminal command"
          spellCheck={false}
          autoComplete="off"
          disabled={Boolean(runId)}
        />
        {runId && bridge ? (
          <button type="button" className="btn small" onClick={() => void bridge.kill(runId)}>
            Stop
          </button>
        ) : null}
      </form>
    </div>
  );
}

/* ---------------- Changes ---------------- */

export function ChangesPane({
  ctx,
  focusCheckpoint,
  openExternalFile,
}: {
  readonly ctx: V4Ctx;
  readonly focusCheckpoint?: { readonly nonce: number; readonly id: string; readonly file?: string } | null;
  readonly openExternalFile: (p: string) => void;
}) {
  const { client, snap } = ctx;
  const checkpoints = useMemo(
    () => snap.recoveryCheckpoints.filter((c) => c.affectedFiles.length > 0),
    [snap.recoveryCheckpoints],
  );
  const [selected, setSelected] = useState<string | null>(focusCheckpoint?.id ?? null);
  const [file, setFile] = useState<string | null>(focusCheckpoint?.file ?? null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!focusCheckpoint) return;
    setSelected(focusCheckpoint.id);
    setFile(focusCheckpoint.file ?? null);
  }, [focusCheckpoint?.nonce, focusCheckpoint?.id, focusCheckpoint?.file]);

  const key = selected ?? checkpoints[0]?.checkpointId ?? null;
  const ckpt = checkpoints.find((c) => c.checkpointId === key) ?? checkpoints[0];

  const save = async (path: string, content: string) => {
    try {
      const turn = await client.sendMessage({
        conversationId: snap.activeConversationId,
        prompt: `Apply reviewed changes to ${path}`,
        proposedEdits: [{ path, content }],
        manualEdit: true,
      });
      const after = await client.readWorkspaceFile(path);
      if (after.ok && after.content === content) {
        ctx.toast(`Saved ${fileName(path)} with a checkpoint.`);
      } else if (turn?.approvalId) {
        ctx.toast(`Saving ${fileName(path)} needs approval. Review it in Permissions.`);
      } else {
        ctx.toast(`Could not save: ${turn?.error ?? 'the host did not apply the edit'}`, 'error');
      }
    } catch (e) {
      ctx.toast(`Could not save: ${errText(e)}`, 'error');
    }
  };

  if (!ckpt) {
    return (
      <div className="changes-empty" data-testid="dock-changes">
        <div className="detail-icon">
          <Icon name="git" />
        </div>
        <h2>No changes yet</h2>
        <p>Changes the agent applies in this thread show up here with a diff and an undo.</p>
        <button type="button" className="btn" onClick={() => ctx.draft('Make a small, safe improvement to this project and explain it')}>
          <Icon name="spark" />
          Ask for a change
        </button>
      </div>
    );
  }

  const fileDiff = ckpt.affectedFiles.find((f) => f.relPath === file) ?? ckpt.affectedFiles[0]!;
  const undo = async () => {
    setBusy(true);
    const r = await client.executeRollback(ckpt.checkpointId).catch((e: unknown) => ({ ok: false, reason: errText(e) }));
    setBusy(false);
    ctx.toast(r.ok ? 'Change undone. Files restored.' : `Undo blocked: ${r.reason ?? 'conflict'}`, r.ok ? 'ok' : 'error');
  };

  const keepOf = (v: Record<string, Verdict>) => (i: number) => v[`${fileDiff.relPath}:${i}`] === 'accepted';

  return (
    <div className="engineering-surface" data-testid="dock-changes">
      <div className="change-filebar">
        {checkpoints.slice(0, 12).map((c) => (
          <button
            key={c.checkpointId}
            type="button"
            className={`tag ${ckpt.checkpointId === c.checkpointId ? 'accent' : ''}`}
            onClick={() => {
              setSelected(c.checkpointId);
              setFile(null);
            }}
            title={c.summary}
          >
            {c.status === 'ROLLED_BACK' ? <Icon name="refresh" /> : <Icon name="git" />}
            {c.affectedFiles.length === 1 ? fileName(c.affectedFiles[0]!.relPath) : `${c.affectedFiles.length} files`} · {ago(c.createdAt)}
          </button>
        ))}
      </div>
      {ckpt.affectedFiles.length > 1 ? (
        <div className="change-filebar v4-subbar">
          {ckpt.affectedFiles.map((f) => (
            <button key={f.relPath} type="button" className={`tag ${f.relPath === fileDiff.relPath ? 'accent' : ''}`} onClick={() => setFile(f.relPath)}>
              {fileName(f.relPath)}
            </button>
          ))}
        </div>
      ) : null}
      <div className="dr-host">
        <DiffReview
          key={`${ckpt.checkpointId}:${fileDiff.relPath}`}
          title={ckpt.summary || 'Agent change'}
          file={fileDiff.relPath}
          hunks={toReviewHunks(fileDiff)}
          onOpen={() => openExternalFile(fileDiff.relPath)}
          applyLabel={(kept, total) =>
            kept === total
              ? 'Keep all changes'
              : kept === 0
                ? 'Revert all'
                : `Keep ${kept}, revert ${total - kept}`
          }
          doneLabel="Review applied"
          onApply={async (v) => {
            const keep = keepOf(v);
            const kept = fileDiff.hunks.filter((_, i) => keep(i)).length;
            if (kept === fileDiff.hunks.length) {
              ctx.toast(`Kept every change in ${fileName(fileDiff.relPath)}.`);
              return;
            }
            if (kept === 0 && ckpt.affectedFiles.length === 1 && ckpt.appliedToCheckout && ckpt.status !== 'ROLLED_BACK') {
              await undo();
              return;
            }
            const cur = await client.readWorkspaceFile(fileDiff.relPath);
            if (!cur.ok) {
              ctx.toast(`Could not read ${fileDiff.relPath}: ${cur.error ?? 'unreadable'}`, 'error');
              throw new Error('unreadable');
            }
            await save(fileDiff.relPath, composeReviewed(cur.content, fileDiff.hunks, keep, 'new'));
          }}
        />
        <div className="dr-meta">
          <Tag tone={ckpt.status === 'ROLLED_BACK' || ckpt.status === 'AWAITING_APPROVAL' ? 'amber' : 'green'}>{ckpt.status.replace(/_/g, ' ').toLowerCase()}</Tag>
          <span className="dr-meta-text">
            {ckpt.summary} · checkpoint {short(ckpt.checkpointId, 5)}
            {ckpt.recoveryLimitations.length ? ` · ${ckpt.recoveryLimitations[0]}` : ''}
          </span>
          {ckpt.status === 'AWAITING_APPROVAL' ? (
            <button type="button" className="btn small" onClick={() => ctx.go('authority')}>
              Review in Authority
            </button>
          ) : null}
          <button type="button" className="btn small danger" data-testid="changes-undo-btn" disabled={busy || ckpt.status === 'ROLLED_BACK' || !ckpt.appliedToCheckout} onClick={() => void undo()}>
            <Icon name="refresh" />
            Undo whole change
          </button>
        </div>
      </div>
    </div>
  );
}
