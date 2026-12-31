/* Intent-ordered review of one turn's changes, for any agent (see packages/workspace-host/src/turn-review.mjs):
 * interface changes first, and implementation stays locked until they are approved; files that import one another
 * read together, dependencies first; and checks re-run by the app itself, each bound to the exact code it ran on. */
import { useCallback, useEffect, useState } from 'react';
import type { ConversationTurn, ReviewRole, TurnReceipt, TurnReviewDetail, TurnReviewFile, WorkspaceHostClient } from '../workspaceClient';
import { DiffReview, composeReviewed, toReviewHunks } from './diff-review';
import { islxDesktop } from './desktop';
import { turnProof } from './turn-proof';
import { Icon, Tag } from './ui';

const ROLE_LABEL: Readonly<Record<ReviewRole, string>> = { interface: 'Interface', implementation: 'Implementation', test: 'Tests', docs: 'Docs' };
const ROLE_TONE: Readonly<Record<ReviewRole, string>> = { interface: 'amber', implementation: '', test: 'green', docs: '' };
const STATUS: Readonly<Record<string, string>> = { A: 'new', M: '', D: 'deleted' };

const approvedKey = (turnId: string, after: string) => `islx.v4.review.${turnId}.${after}`;
const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Commands worth re-running: the agent's own checks first (to confirm its claims), then the usual test command. */
export function verifyCommands(turn: Pick<ConversationTurn, 'steps'>): string[] {
  const agent = (turnProof(turn.steps ?? [])?.checks ?? []).map((c) => c.command).filter((c): c is string => Boolean(c));
  return [...new Set([...agent, 'npm test'])].slice(0, 4);
}

// The host verifies the signature and turn binding. Older records may have neither.
function hasAttestation(r: TurnReceipt): boolean {
  const { attestation } = r;
  return !r.unverified && typeof attestation?.signatureBase64 === 'string' && !!attestation.signatureBase64 &&
    /^[a-f0-9]{64}$/.test(attestation.core?.reviewHash ?? '');
}

type ReviewSnapshot = Pick<TurnReviewDetail, 'after' | 'overlapped'> | TurnReviewDetail;

function snapshotWarning(r: TurnReceipt, review: ReviewSnapshot) {
  if (!r.matchesTurn || !r.tree || r.tree !== review.after) return 'Snapshot mismatch';
  if (review.overlapped) return 'Overlapping turns';
  if ('current' in review) {
    if (!review.treeNow) return 'Current snapshot unavailable';
    if (!review.current || review.treeNow !== review.after) return 'Files changed since this turn';
  }
  return null;
}

export function receiptSummary(r: TurnReceipt, review?: ReviewSnapshot) {
  if (!hasAttestation(r)) return { text: 'Unverified receipt', caution: true };
  const status = r.timedOut ? 'Timed out' : Number.isInteger(r.exitCode) ? `Exit ${r.exitCode}` : 'No exit status';
  const warning = review && snapshotWarning(r, review);
  return {
    text: [status, fmtMs(r.durationMs), warning].filter(Boolean).join(' · '),
    caution: Boolean(warning || r.timedOut || !r.passed || r.exitCode !== 0),
  };
}

export function ReviewButton({ turn, open, onToggle }: { readonly turn: ConversationTurn; readonly open: boolean; readonly onToggle: () => void }) {
  if (!turn.review || !turn.completedAt) return null;
  const receipts = turn.receipts ?? [];
  const last = receipts[receipts.length - 1];
  const summary = last && receiptSummary(last, turn.review);
  return (
    <button type="button" className={`v4-review-btn${open ? ' active' : ''}`} aria-expanded={open} data-testid="turn-review" onClick={onToggle}>
      <Icon name="git" />
      Review {turn.review.files} {turn.review.files === 1 ? 'file' : 'files'}
      {summary ? <span className={summary.caution ? 'warn' : undefined}>· {summary.text}</span> : null}
    </button>
  );
}

export function TurnReview({
  client,
  conversationId,
  turn,
  openFile,
  toast,
}: {
  readonly client: WorkspaceHostClient;
  readonly conversationId: string;
  readonly turn: ConversationTurn;
  readonly openFile: (p: string) => void;
  readonly toast: (m: string) => void;
}) {
  const [detail, setDetail] = useState<TurnReviewDetail | null | 'loading'>('loading');
  const [openPath, setOpenPath] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);
  const load = useCallback(async () => {
    const d = await client.getTurnReview(conversationId, turn.turnId).catch(() => null);
    setDetail(d);
    if (d) setApproved(localStorage.getItem(approvedKey(turn.turnId, d.after)) === '1');
  }, [client, conversationId, turn.turnId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (detail === 'loading') return <div className="v4-review muted">Loading the change set…</div>;
  if (!detail) return <div className="v4-review muted">This turn's change set is not available.</div>;

  const byPath = new Map(detail.files.map((f) => [f.path, f]));
  const iface = detail.files.filter((f) => f.role === 'interface');
  const gated = iface.length > 0 && !approved;
  const approve = () => {
    localStorage.setItem(approvedKey(turn.turnId, detail.after), '1');
    setApproved(true);
  };

  return (
    <section className="v4-review" aria-label="Review this turn's changes" data-testid="turn-review-panel">
      <header>
        <strong>
          {detail.files.length} {detail.files.length === 1 ? 'file' : 'files'} · {detail.groups.length} {detail.groups.length === 1 ? 'group' : 'groups'}
        </strong>
        <small>Interface first, then the code that depends on it. Files that import each other are grouped, dependencies first.</small>
        {!detail.current ? <Tag tone="amber">changed since this turn</Tag> : null}
      </header>
      {detail.overlapped ? (
        <p className="v4-review-note warn">
          <Icon name="warning" /> Another chat's agent ran at the same time, so some of these changes may be its own.
        </p>
      ) : null}

      {gated ? (
        <div className="v4-review-gate">
          <Icon name="lock" />
          <span>
            {iface.length === 1 ? 'This turn changes an interface' : `This turn changes ${iface.length} interfaces`} other code depends on. Review{' '}
            {iface.length === 1 ? 'it' : 'them'} first to unlock the remaining files.
          </span>
          <button type="button" className="btn small" data-testid="approve-interface" onClick={approve}>
            Approve interface
          </button>
        </div>
      ) : null}

      <ol className="v4-review-groups">
        {detail.groups.map((group, gi) => (
          <li key={group.join('|')}>
            <span className="v4-review-group-n">{gi + 1}</span>
            <ul>
              {group.map((path) => {
                const f = byPath.get(path);
                if (!f) return null;
                const locked = gated && f.role !== 'interface';
                return (
                  <FileRow
                    key={path}
                    file={f}
                    locked={locked}
                    open={openPath === path && !locked}
                    onToggle={() => setOpenPath((p) => (p === path ? null : path))}
                    openFile={openFile}
                    canEdit={detail.current}
                    client={client}
                    toast={toast}
                    onChanged={load}
                  />
                );
              })}
            </ul>
          </li>
        ))}
      </ol>

      <Receipts client={client} conversationId={conversationId} turn={turn} detail={detail} toast={toast} onRecorded={load} />
    </section>
  );
}

function FileRow({
  file,
  locked,
  open,
  onToggle,
  openFile,
  canEdit,
  client,
  toast,
  onChanged,
}: {
  readonly file: TurnReviewFile;
  readonly locked: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly openFile: (p: string) => void;
  readonly canEdit: boolean;
  readonly client: WorkspaceHostClient;
  readonly toast: (m: string) => void;
  readonly onChanged: () => void;
}) {
  const d = file.diff;
  return (
    <li className={`v4-review-file${locked ? ' locked' : ''}`}>
      <button type="button" className="v4-review-file-row" disabled={locked || file.binary} aria-expanded={open} onClick={onToggle}>
        <Tag tone={ROLE_TONE[file.role]}>{ROLE_LABEL[file.role]}</Tag>
        <code>{file.path}</code>
        {STATUS[file.status] ? <small>{STATUS[file.status]}</small> : null}
        {d ? (
          <small className="mono">
            <span className="add">+{d.additions}</span> <span className="del">−{d.deletions}</span>
          </small>
        ) : (
          <small>binary</small>
        )}
        {file.dependsOn.length ? <small className="v4-review-deps">uses {file.dependsOn.map((p) => p.split('/').pop()).join(', ')}</small> : null}
        {locked ? <Icon name="lock" /> : null}
      </button>
      {open && d ? (
        <div className="dr-host">
          <DiffReview
            title={ROLE_LABEL[file.role]}
            file={file.path}
            hunks={toReviewHunks(d)}
            onOpen={() => openFile(file.path)}
            applyLabel={(kept, total) => (kept === total ? 'Keep all' : kept === 0 ? 'Revert all' : `Keep ${kept}, revert ${total - kept}`)}
            doneLabel="Review applied"
            // Hunk revert rewrites the file as it is now; only offered for edits to files that still exist and have not moved on.
            onApply={
              canEdit && file.status === 'M'
                ? async (v) => {
                    const keep = (i: number) => v[`${file.path}:${i}`] === 'accepted';
                    if (d.hunks.every((_, i) => keep(i))) return;
                    const cur = await client.readWorkspaceFile(file.path);
                    if (!cur.ok) {
                      toast(`Could not read ${file.path}.`);
                      throw new Error('unreadable');
                    }
                    await client.sendMessage({
                      prompt: `Save ${file.path} from review`,
                      proposedEdits: [{ path: file.path, content: composeReviewed(cur.content, d.hunks, keep, 'new') }],
                      manualEdit: true,
                    });
                    toast(`Reverted the rejected changes in ${file.path.split('/').pop()}.`);
                    onChanged();
                  }
                : undefined
            }
          />
        </div>
      ) : null}
    </li>
  );
}

function CheckRecord({ receipt, detail }: { receipt: TurnReceipt; detail: TurnReviewDetail }) {
  const [show, setShow] = useState(false);
  const { text, caution } = receiptSummary(receipt, detail);
  return (
    <li className={caution ? 'fail' : undefined}>
      <Icon name={caution ? 'warning' : 'terminal'} />
      <span>{text}</span>
      {/^[a-f0-9]{64}$/.test(receipt.sha256) ? <small>{receipt.sha256.slice(0, 8)}</small> : null}
      <button type="button" className="v4-link" aria-expanded={show} onClick={() => setShow(!show)}>
        {show ? 'Hide command and output' : 'Show command and output'}
      </button>
      {show ? (
        <div style={{ minWidth: 0, flexBasis: '100%' }}>
          <code style={{ overflowWrap: 'anywhere' }}>{receipt.command}</code>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 200, overflow: 'auto' }}>
            {typeof receipt.outputTail === 'string' && receipt.outputTail ? receipt.outputTail.slice(-4000) : 'No output recorded.'}
          </pre>
        </div>
      ) : null}
    </li>
  );
}

function Receipts({
  client,
  conversationId,
  turn,
  detail,
  toast,
  onRecorded,
}: {
  readonly client: WorkspaceHostClient;
  readonly conversationId: string;
  readonly turn: ConversationTurn;
  readonly detail: TurnReviewDetail;
  readonly toast: (m: string) => void;
  readonly onRecorded: () => void;
}) {
  const popout = new URLSearchParams(window.location.search).get('surface') === 'popout';
  const desk = popout ? null : islxDesktop();
  const options = verifyCommands(turn);
  const [command, setCommand] = useState(options[0] ?? 'npm test');
  const [running, setRunning] = useState(false);
  const run = async () => {
    if (!desk?.runCommand || running || !command.trim()) return;
    setRunning(true);
    try {
      const r = await desk.runCommand(command.trim(), { conversationId, turnId: turn.turnId });
      if (!r.recorded) {
        toast(r.error === 'Review command cancelled.' ? r.error : 'No receipt was confirmed. Check the project before running again.');
        return;
      }
      await client.refreshFromBridge();
      onRecorded();
    } catch {
      toast('Could not confirm the check result. Review the project before running again.');
    } finally {
      setRunning(false);
    }
  };
  return (
    <div className="v4-review-receipts">
      <strong>Command receipts</strong>
      <small>SkimpCode records the process exit status and compares Git snapshots. Exit 0 does not prove the code is correct.</small>
      {detail.receipts.length ? (
        <ul>
          {detail.receipts.map((r, i) => (
            <CheckRecord key={`${r.sha256 || r.command}:${r.at}:${i}`} receipt={r} detail={detail} />
          ))}
        </ul>
      ) : null}
      {desk?.runCommand ? (
        <>
          <small>Confirm the exact command and folder in the desktop dialog before it runs.</small>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run();
            }}
          >
            <input list={`v4-verify-${turn.turnId}`} value={command} disabled={running} aria-label="Check to run" onChange={(e) => setCommand(e.target.value)} />
            <datalist id={`v4-verify-${turn.turnId}`}>
              {options.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
            <button type="submit" className="btn small" disabled={running || !command.trim()} data-testid="verify-turn">
              <Icon name="play" />
              {running ? 'Waiting for result…' : 'Run check'}
            </button>
          </form>
        </>
      ) : (
        <small>Run checks in the main SkimpCode desktop window.</small>
      )}
    </div>
  );
}
