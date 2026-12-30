import { useState } from 'react';
import { CheckCircle2, Clock, RotateCcw, ShieldCheck, Undo2 } from 'lucide-react';
import type { TimelineEvent, WorkspaceHostClient, WorkspaceSnapshot } from './workspaceClient';

export function TimelineSurface({
  client,
  snapshot,
}: {
  readonly client: WorkspaceHostClient;
  readonly snapshot: WorkspaceSnapshot;
}) {
  const [selectedSeq, setSelectedSeq] = useState<number | null>(snapshot.timeline.events[0]?.seq ?? null);
  const [eventFilter, setEventFilter] = useState<'all' | 'reflex_skill' | 'approvals_tasks'>('all');
  const [replayReport, setReplayReport] = useState<{
    readonly matched: boolean;
    readonly replayedRootStateHash: string;
    readonly liveRootStateHash: string;
    readonly eventsReplayed: number;
  } | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const filteredEvents = snapshot.timeline.events.filter((ev) => {
    if (eventFilter === 'reflex_skill') {
      return (
        ev.transitionType.startsWith('REFLEX_') ||
        ev.transitionType.startsWith('EXO_SKILL') ||
        ev.transitionType.startsWith('VIBECHECK') ||
        ev.transitionType.startsWith('MERIDIAN')
      );
    }
    if (eventFilter === 'approvals_tasks') {
      return (
        ev.transitionType.includes('APPROVAL') ||
        ev.transitionType.startsWith('TASK_') ||
        ev.transitionType.startsWith('CAPABILITY_') ||
        ev.transitionType.includes('CHECKPOINT')
      );
    }
    return true;
  });

  const selectedEvent: TimelineEvent | null =
    filteredEvents.find((e) => e.seq === selectedSeq) ?? filteredEvents[0] ?? null;

  const handleReplay = async () => {
    const res = await client.replayTimeline();
    setReplayReport(res);
    setStatusNote(
      res.matched
        ? `Deterministic replay verified across ${res.eventsReplayed} transition(s): rootStateHash matched (${res.replayedRootStateHash.slice(0, 14)}...).`
        : 'Replay root hash drift detected.',
    );
  };

  const handleSeqRollback = async (seq: number) => {
    const res = await client.rollbackWorkspace(seq);
    setReplayReport(null);
    setStatusNote(`Rolled back workspace state to seq #${res.targetSeq} (root ${res.rootStateHash.slice(0, 14)}...).`);
  };

  const handleCheckpointRollback = async (checkpointId: string) => {
    const res = await client.executeRollback(checkpointId);
    if (res.ok) {
      setStatusNote(
        `Undid checkpoint ${checkpointId} cleanly · rollback receipt ${res.rollback?.receiptId ?? 'sealed'}.`,
      );
    } else {
      setStatusNote(`Rollback halted: ${res.reason ?? 'conflicting edits detected'}.`);
    }
  };

  const handleRedo = async (rollbackId: string) => {
    const res = await client.redoRecovery(rollbackId);
    setStatusNote(res.ok ? `Reapplied rollback ${rollbackId}.` : (res.reason ?? 'Redo unavailable.'));
  };

  return (
    <div className="islx-ws-page">
      <header className="page-head">
        <div>
          <h1>Timeline</h1>
        </div>
        <div className="page-head__actions">
          <button type="button" className="islx-stage-btn is-ember" onClick={() => void handleReplay()}>
            <ShieldCheck size={12} strokeWidth={1.75} aria-hidden="true" /> Replay check
          </button>
        </div>
      </header>

      {statusNote ? <p className="notice">{statusNote}</p> : null}

      <div className="kpis islx-ws-tabular">
        <div className="plate kpi">
          <div className="kpi__value">#{snapshot.timeline.seq}</div>
          <div className="kpi__label">State Sequence</div>
          <div className="kpi__hint">{snapshot.timeline.events.length} hash-chained transitions</div>
        </div>
        <div className="plate kpi">
          <div className="kpi__value">{snapshot.recoveryCheckpoints.length}</div>
          <div className="kpi__label">File Checkpoints</div>
          <div className="kpi__hint">{snapshot.rollbackHistory.length} rollback receipt(s)</div>
        </div>
        <div className="plate kpi">
          <div className="kpi__value">{snapshot.timeline.ledgerValid ? 'VALID' : 'TAMPERED'}</div>
          <div className="kpi__label">Ledger Chain</div>
          <div className="kpi__hint">SHA-256 + Ed25519</div>
        </div>
        <div className="plate kpi">
          <div className="kpi__value">{replayReport ? (replayReport.matched ? 'EXACT' : 'DRIFT') : 'READY'}</div>
          <div className="kpi__label">Replay Proof</div>
          <div className="kpi__hint islx-ws-mono">{snapshot.timeline.rootStateHash.slice(0, 14)}...</div>
        </div>
      </div>

      {/* Transactional Checkpoints & Rollback / Redo Ledger */}
      <div className="grid grid--2">
        <section className="plate" aria-label="Transactional file checkpoints">
          <div className="plate__head">
            <h2>Checkpoints ({snapshot.recoveryCheckpoints.length})</h2>
          </div>
          {snapshot.recoveryCheckpoints.length === 0 ? (
            <div className="islx-inspector-empty">
              No checkpoints yet. Edits in Stage create them automatically.
            </div>
          ) : (
            <div className="islx-ws-queue islx-ws-tabular">
              {snapshot.recoveryCheckpoints.map((ckpt) => (
                <div key={ckpt.checkpointId} className="islx-ws-queue-item">
                  <div>
                    <div className="islx-ws-mono" style={{ fontWeight: 600 }}>
                      {ckpt.checkpointId} · {ckpt.status}
                    </div>
                    <div className="islx-ws-muted" style={{ fontSize: 12 }}>
                      {ckpt.summary} ({ckpt.affectedFiles.map((f) => `${f.relPath} +${f.additions}/-${f.deletions}`).join(', ')})
                    </div>
                  </div>
                  {ckpt.status === 'COMMITTED' ? (
                    <button
                      type="button"
                      className="islx-ws-mini-btn"
                      onClick={() => void handleCheckpointRollback(ckpt.checkpointId)}
                    >
                      <Undo2 size={11} strokeWidth={1.7} aria-hidden="true" /> Undo
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="plate" aria-label="Rollback and redo receipts">
          <div className="plate__head">
            <h2>Rollbacks ({snapshot.rollbackHistory.length})</h2>
          </div>
          {snapshot.rollbackHistory.length === 0 ? (
            <div className="islx-inspector-empty">
              No rollbacks yet.
            </div>
          ) : (
            <div className="islx-ws-queue islx-ws-tabular">
              {snapshot.rollbackHistory.map((rb) => (
                <div key={rb.rollbackId} className="islx-ws-queue-item">
                  <div>
                    <div className="islx-ws-mono" style={{ fontWeight: 600 }}>
                      {rb.rollbackId} · {rb.receiptId ?? 'sealed'}
                    </div>
                    <div className="islx-ws-muted" style={{ fontSize: 12 }}>
                      Restored {rb.restoredFiles.map((f) => f.relPath).join(', ')}
                      {rb.preservedUserEdits ? ' · 3-way user edits preserved' : ''}
                      {rb.nonReversibleExternalEffects.length > 0
                        ? ` · Non-reversible external effects: ${rb.nonReversibleExternalEffects.join(', ')}`
                        : ''}
                    </div>
                  </div>
                  {!rb.redone ? (
                    <button
                      type="button"
                      className="islx-ws-mini-btn"
                      onClick={() => void handleRedo(rb.rollbackId)}
                    >
                      <RotateCcw size={11} strokeWidth={1.7} aria-hidden="true" /> Redo
                    </button>
                  ) : (
                    <span className="islx-ws-pill">Redone</span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="split">
        <section className="plate plate--flush" aria-label="Hash-chained transitions">
          <div className="plate__head" style={{ padding: '14px 16px 0' }}>
            <h2>
              <Clock size={13} strokeWidth={1.7} aria-hidden="true" /> Transitions
            </h2>
            <div className="islx-stage-seg" role="group" aria-label="Filter transitions">
              <button type="button" aria-pressed={eventFilter === 'all'} onClick={() => setEventFilter('all')}>
                All
              </button>
              <button
                type="button"
                aria-pressed={eventFilter === 'reflex_skill'}
                onClick={() => setEventFilter('reflex_skill')}
              >
                Reflex &amp; Skills
              </button>
              <button
                type="button"
                aria-pressed={eventFilter === 'approvals_tasks'}
                onClick={() => setEventFilter('approvals_tasks')}
              >
                Tasks &amp; Approvals
              </button>
            </div>
          </div>
          <div className="islx-ws-event-list islx-ws-tabular">
            {filteredEvents.length === 0 ? (
              <div className="islx-inspector-empty" style={{ margin: 16 }}>
                No transitions match the active filter.
              </div>
            ) : (
              filteredEvents.map((ev) => (
                <button
                  key={ev.seq}
                  type="button"
                  className="journal-item"
                  aria-current={selectedEvent?.seq === ev.seq ? 'true' : undefined}
                  onClick={() => setSelectedSeq(ev.seq)}
                >
                  <div className="row" style={{ justifyContent: 'space-between', width: '100%' }}>
                    <strong className="islx-ws-mono">
                      #{ev.seq} · {ev.transitionType}
                    </strong>
                    <span className="chip">{ev.assuranceTier}</span>
                  </div>
                  <span className="islx-ws-mono islx-ws-muted" style={{ fontSize: 11 }}>
                    {ev.changedEntities.map((c) => `${c.entityType}:${c.entityId} (v${c.toVersion ?? 0})`).join(', ')}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>

        <section className="plate" aria-label="Transition delta inspector">
          {selectedEvent ? (
            <div className="stack islx-ws-tabular">
              <div className="plate__head">
                <h2>
                  Event #{selectedEvent.seq} · {selectedEvent.transitionType}
                </h2>
                <button
                  type="button"
                  className="islx-ws-mini-btn"
                  onClick={() => void handleSeqRollback(selectedEvent.seq)}
                >
                  <RotateCcw size={11} strokeWidth={1.7} aria-hidden="true" /> Restore to #{selectedEvent.seq}
                </button>
              </div>

              <dl className="kv">
                <dt>Actor / Scope</dt>
                <dd className="islx-ws-mono">
                  {selectedEvent.actor} · {selectedEvent.authorityScope}
                </dd>
                <dt>Event Hash</dt>
                <dd className="islx-ws-mono">{selectedEvent.eventHash}</dd>
                <dt>Prev Hash</dt>
                <dd className="islx-ws-mono">{selectedEvent.prevEventHash}</dd>
                <dt>Root State Hash</dt>
                <dd className="islx-ws-mono">{selectedEvent.rootStateHash}</dd>
                <dt>Ed25519 Receipt</dt>
                <dd className="islx-ws-mono">
                  <CheckCircle2 size={12} strokeWidth={1.7} aria-hidden="true" /> {selectedEvent.receiptSignature}
                </dd>
              </dl>

              <div>
                <h3 style={{ fontSize: 12, margin: '8px 0 6px' }}>Changed-Only Entity Deltas</h3>
                <pre className="islx-stage-output selectable">{JSON.stringify(selectedEvent.deltas, null, 2)}</pre>
              </div>
            </div>
          ) : (
            <div className="islx-inspector-empty">Select a state transition to inspect its delta and hashes.</div>
          )}
        </section>
      </div>

      <section className="plate plate--flush">
        <div className="plate__head" style={{ padding: '14px 16px 0' }}>
          <h2>Entities ({snapshot.timeline.entities.length})</h2>
        </div>
        <table className="table islx-ws-tabular">
          <thead>
            <tr>
              <th>Type</th>
              <th>Entity ID</th>
              <th>Version</th>
              <th>Updated Seq</th>
              <th>Assurance</th>
              <th>State Hash</th>
            </tr>
          </thead>
          <tbody>
            {snapshot.timeline.entities.map((ent) => (
              <tr key={`${ent.entityType}:${ent.entityId}`}>
                <td className="islx-ws-mono">{ent.entityType}</td>
                <td className="islx-ws-mono">{ent.entityId}</td>
                <td className="islx-ws-mono">v{ent.version}</td>
                <td className="islx-ws-mono">#{ent.updatedAtSeq}</td>
                <td>
                  <span className="chip">{ent.assuranceTier}</span>
                </td>
                <td className="islx-ws-mono islx-ws-muted">{ent.stateHash.slice(0, 16)}...</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
