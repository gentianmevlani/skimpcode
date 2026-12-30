import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { FilePlus2, FolderGit2, Layers, X } from 'lucide-react';
import { MAX_DOCUMENT, MAX_TITLE, type DocumentArtifact } from './morf/apps/desktop/shared/canvas-artifacts';
import { useCanvas } from './morf/apps/desktop/src/shell/LivingCanvas';
import { CanvasApp, type CanvasAppProps } from './morf/apps/desktop/src/canvas/CanvasApp';
import './workspace-morf-canvas.css';

export interface WorkspaceMorfCanvasProps {
  readonly root: string | null;
}

interface BoardStats {
  readonly layers: number;
  readonly cards: number;
  readonly tabs: number;
}

const basename = (path: string): string => path.split('/').filter(Boolean).pop() ?? path;

/**
 * Mounts the full Morf spatial Canvas (multi-tab boards, KineticGrid, 13 drawing/diagram tools,
 * inline text & sticky notes, marquee/multi-select, smart guides, 8-handle resize, IndexedDB photo
 * import & non-destructive filters, inspector, PNG export/copy) scoped per repository, and bridges
 * Jargonaut's persisted workspace notes (`window.wholestackCanvas`) as spatial cards on the board.
 */
export function WorkspaceMorfCanvas({ root }: WorkspaceMorfCanvasProps) {
  const scope = root ? `repo:${root}` : 'workspace:scratch';
  const canvasKey = root ? `repo:${root}` : null;
  const { state, problem, apply } = useCanvas(canvasKey);

  const [composingNote, setComposingNote] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);
  const [claimDocId, setClaimDocId] = useState<string | null>(null);
  const [stats, setStats] = useState<BoardStats>({ layers: 0, cards: 0, tabs: 1 });

  // Reset transient note composer state whenever the open repository changes.
  useEffect(() => {
    setComposingNote(false);
    setSavingNote(false);
    setNoteError(null);
    setClaimDocId(null);
  }, [scope]);

  // Close the note modal on Escape so keyboard workflows stay predictable.
  useEffect(() => {
    if (!composingNote) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setComposingNote(false);
        setNoteError(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [composingNote]);

  const documents: readonly DocumentArtifact[] = useMemo(
    () => (state?.artifacts.filter((item): item is DocumentArtifact => item.kind === 'document') ?? []),
    [state],
  );

  // Only pass Morf's artifact-generation bridge if the Electron host exposes those IPC methods.
  const optionalBridge = useMemo<CanvasAppProps['bridge']>(() => {
    if (typeof window === 'undefined') return null;
    const hub = (window as { volitionHub?: any }).volitionHub;
    if (
      hub
      && typeof hub.canvasStatus === 'function'
      && typeof hub.canvasList === 'function'
      && typeof hub.canvasMake === 'function'
      && typeof hub.onCanvasEvent === 'function'
    ) {
      return hub as unknown as CanvasAppProps['bridge'];
    }
    return null;
  }, []);

  const handlePinDocument = useCallback((id: string, pinned: boolean) => {
    void apply({ type: 'pin', id, pinned }).then(
      (result) => { if (!result.ok) setNoteError(result.reason); },
      (error: unknown) => setNoteError(error instanceof Error ? error.message : String(error)),
    );
  }, [apply]);

  const handleDeleteDocument = useCallback((id: string) => {
    void apply({ type: 'close', id }).then(
      (result) => { if (!result.ok) setNoteError(result.reason); },
      (error: unknown) => setNoteError(error instanceof Error ? error.message : String(error)),
    );
  }, [apply]);

  const handleCreateNote = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const title = String(fields.get('title') ?? '').trim();
    const markdown = String(fields.get('markdown') ?? '').trim();
    if (!title || !markdown || savingNote) return;
    setSavingNote(true);
    setNoteError(null);
    try {
      const reply = await apply({
        type: 'open',
        input: { kind: 'document', title, markdown, source: 'Your note' },
      });
      if (reply.ok) {
        if (reply.state.activeId) setClaimDocId(reply.state.activeId);
        setComposingNote(false);
      } else {
        setNoteError(reply.reason);
      }
    } catch (error) {
      setNoteError(error instanceof Error ? error.message : String(error));
    } finally {
      setSavingNote(false);
    }
  };

  const scopeLabel = root ? basename(root) : 'Scratchpad';
  const countSummary = [
    stats.layers > 0 ? `${stats.layers} ${stats.layers === 1 ? 'layer' : 'layers'}` : null,
    stats.cards > 0 ? `${stats.cards} ${stats.cards === 1 ? 'note' : 'notes'}` : null,
  ].filter(Boolean).join(' · ');

  const leading = (
    <div className="jw-mcanvas__scope" title={root ?? 'Scratchpad canvas (open a repository to attach persisted markdown notes)'}>
      <span className="jw-mcanvas__badge">
        <FolderGit2 size={13} strokeWidth={1.7} aria-hidden="true" />
        <span className="truncate">{scopeLabel}</span>
      </span>
      {countSummary ? (
        <span className="jw-mcanvas__count mono">
          <Layers size={11} strokeWidth={1.7} aria-hidden="true" />
          {countSummary}
        </span>
      ) : null}
    </div>
  );

  const actions = (
    <div className="jw-mcanvas__head-actions">
      <button
        type="button"
        className="jw-mcanvas__action"
        disabled={!state || !root}
        title={root ? 'Add a persisted markdown note card to this canvas' : 'Open a repository to save markdown note cards'}
        onClick={() => { setNoteError(null); setComposingNote(true); }}
      >
        <FilePlus2 size={13} strokeWidth={1.8} aria-hidden="true" />
        <span>New note</span>
      </button>
    </div>
  );

  return (
    <div className="jw-mcanvas" data-scope={scope}>
      <CanvasApp
        key={scope}
        embedded
        scope={scope}
        bridge={optionalBridge}
        leading={leading}
        actions={actions}
        documents={documents}
        claimDocumentId={claimDocId}
        onPinDocument={state ? handlePinDocument : undefined}
        onDeleteDocument={state ? handleDeleteDocument : undefined}
        externalProblem={problem ?? (!composingNote ? noteError : null)}
        onStats={setStats}
      />

      {composingNote ? (
        <div
          className="jw-mcanvas__modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="New canvas note"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget && !savingNote) {
              setComposingNote(false);
              setNoteError(null);
            }
          }}
        >
          <form className="jw-mcanvas__note-sheet" onSubmit={(event) => void handleCreateNote(event)}>
            <header className="jw-mcanvas__note-head">
              <div>
                <span className="jw-mcanvas__note-eyebrow">{scopeLabel}</span>
                <h2>New markdown note card</h2>
              </div>
              <button
                type="button"
                className="jw-mcanvas__icon-btn"
                aria-label="Close note composer"
                disabled={savingNote}
                onClick={() => { setComposingNote(false); setNoteError(null); }}
              >
                <X size={15} />
              </button>
            </header>
            {noteError ? <p className="jw-mcanvas__note-error" role="alert">{noteError}</p> : null}
            <label className="jw-mcanvas__field">
              <span>Title</span>
              <input name="title" maxLength={MAX_TITLE} placeholder="Architecture sketch, checklist, notes…" required autoFocus />
            </label>
            <label className="jw-mcanvas__field">
              <span>Markdown</span>
              <textarea name="markdown" maxLength={MAX_DOCUMENT} rows={7} placeholder="Write markdown notes — saved for this repository and placed as a card on your board." required />
            </label>
            <footer className="jw-mcanvas__note-foot">
              <button type="button" className="btn btn--ghost btn--sm" disabled={savingNote} onClick={() => { setComposingNote(false); setNoteError(null); }}>
                Cancel
              </button>
              <button type="submit" className="btn btn--primary btn--sm" disabled={savingNote}>
                {savingNote ? 'Saving…' : 'Add card to board'}
              </button>
            </footer>
          </form>
        </div>
      ) : null}
    </div>
  );
}
