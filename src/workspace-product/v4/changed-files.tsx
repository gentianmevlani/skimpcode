/* The files a turn changed, in one quiet line under the reply. The list, checks, receipt and Undo open from it.
 * Whatever needs the person's attention is said on the line, so a closed line never hides a problem. */
import { useId, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { CheckpointSummary, TurnStepTraceItem } from '../workspaceClient';
import { proofWords, turnProof, useCodeCheckWord, type ProofWord } from './turn-proof';

const SHOWN = 6;

export function ChangedFiles({ ckpt, steps, turnId, live, proof, receipt, openFile, review, undo }: {
  readonly ckpt: CheckpointSummary;
  readonly steps: readonly TurnStepTraceItem[];
  readonly turnId: string;
  /** The agent is still working, so nothing is proved yet. */
  readonly live: boolean;
  readonly proof: ReactNode;
  readonly receipt: ReactNode;
  readonly openFile: (path: string) => void;
  readonly review: () => void;
  readonly undo: () => void;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const codeCheck = useCodeCheckWord(turnId);
  const files = ckpt.affectedFiles;
  const sum = (side: 'additions' | 'deletions') => files.reduce((total, f) => total + f[side], 0);
  const undone = ckpt.status === 'ROLLED_BACK';
  const state: ProofWord | null = undone ? { text: 'Undone', status: 'stale' }
    : ckpt.appliedToCheckout ? null : { text: ckpt.status.toLowerCase().replaceAll('_', ' '), status: 'stale' };
  const words = [state, ...(live || undone ? [] : [...proofWords(turnProof(steps)), codeCheck])].filter((w) => w !== null);
  return (
    <div className="changed-files" data-testid="verified-change-card">
      <div className="changed-line">
        <button type="button" className="changed-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          <ChevronRight size={14} aria-hidden="true" />
          <span>{files.length} {files.length === 1 ? 'file' : 'files'} changed</span>
          <span className="diff-stats"><b className="add">+{sum('additions')}</b><b className="del">−{sum('deletions')}</b></span>
          {words.map((w) => <span key={w.text} className="changed-word" data-status={w.status}>{w.text}</span>)}
        </button>
        <button type="button" className="changed-review" onClick={review}>Review</button>
      </div>
      {/* Stays mounted while closed, so Code Check still runs and can speak up on the line. */}
      <div className="changed-panel" id={panelId} hidden={!open}>
        <ul>
          {files.slice(0, SHOWN).map((f) => (
            <li key={f.relPath}>
              <button type="button" className="v4-link" onClick={() => openFile(f.relPath)}>{f.relPath}</button>
              <span className="diff-stats"><b className="add">+{f.additions}</b><b className="del">−{f.deletions}</b></span>
            </li>
          ))}
          {files.length > SHOWN ? <li><button type="button" className="v4-link" onClick={review}>{files.length - SHOWN} more</button></li> : null}
        </ul>
        {proof}
        <div className="changed-foot">
          {receipt}
          {!undone && ckpt.appliedToCheckout ? <button type="button" className="btn small" data-testid="undo-turn-btn" onClick={undo}>Undo</button> : null}
        </div>
      </div>
    </div>
  );
}
