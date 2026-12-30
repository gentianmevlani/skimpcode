// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
// Jargonaut: removed Morf-only AppWidget/CanvasCollab dependencies; added `embedded`, `scope`, `leading`, `actions`, and persisted DocumentArtifact forwarding for Agent Workspace.
/**
 * The Canvas shell: top frosted header holding the canvases' tabs and workspace actions, with the full spatial board below.
 */
import { useState, type ReactNode } from 'react';

import type { DocumentArtifact } from '../../shared/canvas-artifacts';
import { CanvasView, type CanvasViewProps } from './CanvasView';
import './canvas-app.css';

export interface CanvasAppProps {
  readonly bridge?: CanvasViewProps['bridge'];
  readonly embedded?: boolean;
  readonly scope?: string | null;
  readonly leading?: ReactNode;
  readonly actions?: ReactNode;
  readonly documents?: readonly DocumentArtifact[];
  readonly claimDocumentId?: string | null;
  readonly onPinDocument?: (id: string, pinned: boolean) => void;
  readonly onDeleteDocument?: (id: string) => void;
  readonly externalProblem?: string | null;
  readonly onStats?: CanvasViewProps['onStats'];
  readonly onClose?: () => void;
}

export function CanvasApp({
  bridge = null,
  embedded = false,
  scope = null,
  leading = null,
  actions = null,
  documents = [],
  claimDocumentId = null,
  onPinDocument,
  onDeleteDocument,
  externalProblem = null,
  onStats,
  onClose,
}: CanvasAppProps) {
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  return (
    <section className={`mcanvas${embedded ? ' mcanvas--embedded' : ''}`} aria-label="Canvas">
      <header className="mcanvas__head">
        <h1 className="sr-only">Canvas</h1>
        <div className="mcanvas__leading">{leading}</div>
        <div className="mcanvas__tabs" ref={setTabsSlot} />
        <div className="mcanvas__actions">
          <div className="mcanvas__isl" ref={setActionsSlot} />
          {actions}
          {onClose ? (
            <button type="button" className="mcanvas__close" aria-label="Close Canvas" onClick={onClose}>×</button>
          ) : null}
        </div>
      </header>
      <div className="mcanvas__board">
        <CanvasView
          bridge={bridge}
          page
          scope={scope}
          tabsSlot={tabsSlot}
          actionsSlot={actionsSlot}
          documents={documents}
          claimDocumentId={claimDocumentId}
          onPinDocument={onPinDocument}
          onDeleteDocument={onDeleteDocument}
          externalProblem={externalProblem}
          onStats={onStats}
        />
      </div>
    </section>
  );
}
