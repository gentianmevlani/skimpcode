// Descriptive evidence only. This module never selects a provider, grants a
// retry or converts a checked publication into proof of functional correctness.
import { physicalWorkspaceBinding } from './flow-authority.mjs';

const schema = 'islx.native-edit-history/v1';
const MAX_TURNS = 256;
const MAX_EVENTS = 4096;
const sessionKey = (host, conv) => host._sha256([conv.conversationId, conv.sessionId]);
const validModel = model => typeof model === 'string' && model !== 'auto' &&
  /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,159}$/.test(model);
const unavailable = () => ({ schema, status: 'unavailable', limited: false, runs: [] });

function context(host, conv, physicalRoot) {
  return host._sha256([schema, host.flywheel.workspaceNamespaceHash, physicalRoot, sessionKey(host, conv)]);
}

// The signed turn already stores the exact native report. Preserve the edit
// attempt's own usage because the turn total can include a second model.
export function nativeEditMarker(host, conv, turn, attempt) {
  if (!attempt) return;
  const { providerId, modelId, physicalRoot, reportHash, inferenceUsd, eligible } = attempt;
  const report = turn.verification?.nativeEdits;
  if (!physicalRoot || physicalRoot !== physicalWorkspaceBinding(host.workspaceRoot) ||
      !conv?.sessionId || conv.projectRoot !== host.workspaceRoot || conv.archivedAt ||
      !report?.checks || !['claude-code', 'codex'].includes(providerId) || !validModel(modelId) ||
      turn.providerId !== providerId || turn.executedModelId !== modelId) return;
  const core = turn.receipt?.core;
  const confirmed = eligible && reportHash === host._sha256(report) && report.unconfirmed === false;
  let outcome = 'unverified';
  if (confirmed && turn.status === 'EXECUTED' && report.ok && report.changed &&
      report.repaired === report.rejected && turn.receiptVerified === true &&
      core?.ok === true && core.code === 'INTERACTIVE_TURN_COMPLETED' && core.status === 'EXECUTED' &&
      core.requestId === turn.requestId && core.turnId === turn.turnId && core.conversationId === conv.conversationId &&
      core.workspaceNamespaceHash === host.flywheel.workspaceNamespaceHash && core.nativeEditsSha256 === reportHash &&
      core.providerId === providerId && core.modelId === modelId && core.tokensUsed === turn.tokensUsed &&
      host._checkLocalReceipt(turn.receipt).valid) {
    outcome = report.rejected ? 'repaired' : 'published';
  } else if (confirmed && turn.status === 'UNVERIFIED' && turn.code === 'REPAIR_LIMIT' &&
      !report.ok && report.code === 'REPAIR_LIMIT' && report.rejected === 3) {
    outcome = 'stopped';
  }
  // Native adapters default to zero if terminal usage never arrived.
  const tokensUsed = Number.isSafeInteger(attempt.tokensUsed) && attempt.tokensUsed > 0 ? attempt.tokensUsed : null;
  return { context: context(host, conv, physicalRoot), providerId, outcome, inferenceUsd, tokensUsed };
}

// Always construct a fresh public row. Neither ledger deltas, prompts, file
// paths nor raw diagnostics belong in the renderer's economics export.
function publicRun(turn, at) {
  const { providerId, outcome, inferenceUsd, tokensUsed } = turn.nativeHistory;
  const { checks, rejected, rejectionCodes, protocol } = turn.nativeEdits;
  const typeRejections = rejectionCodes.filter(code => code === 'NEW_DIAGNOSTICS').length;
  return {
    at, providerId, modelId: turn.executedModelId, protocol, outcome,
    checks, rejected, typeRejections, contractRejections: rejected - typeRejections,
    tokensUsed, inferenceUsd,
  };
}

// Only cache event pointers at a checked ledger head. Every read checks the
// live checkout, conversation, deletion marker and entity against the pointer.
const pointers = new WeakMap();
function recentTurns(runtime) {
  const cached = pointers.get(runtime);
  if (cached?.head === runtime.lastEventHash) return cached;
  const fromSeq = Math.max(1, runtime.seq - MAX_EVENTS + 1);
  const events = runtime.readEvents({ fromSeq });
  if (events.length && events.at(-1).eventHash !== runtime.lastEventHash) throw new Error('Ledger changed');
  const rows = [];
  let limited = fromSeq > 1;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.transitionType === 'STATE_ROLLBACK') { limited = true; break; }
    if (event.transitionType !== 'ENTITY_UPSERT') continue;
    const delta = Object.values(event.deltas).find(d => d.entityType === 'turn');
    if (!delta) continue;
    if (rows.length === MAX_TURNS) { limited = true; break; }
    rows.push({ id: delta.entityId, hash: delta.nextStateHash, seq: event.seq, at: event.timestamp, action: delta.action });
  }
  const result = { head: runtime.lastEventHash, limited, rows };
  pointers.set(runtime, result);
  return result;
}

export function nativeEditHistory(host, ledger) {
  try {
    const runtime = host.runtime.stateRuntime;
    const physicalRoot = physicalWorkspaceBinding(host.workspaceRoot);
    if (!physicalRoot || !ledger?.valid || ledger.signaturesVerified !== ledger.lastSeq ||
        ledger.lastSeq !== runtime.seq || ledger.lastEventHash !== runtime.lastEventHash) return unavailable();
    const { limited, rows } = recentTurns(runtime);
    const runs = [];
    for (const { id, seq, at, hash, action } of rows) {
      if (action !== 'create') continue;
      const entity = host.runtime.state.getEntity('turn', id);
      const turn = entity?.state;
      if (!turn?.nativeHistory || entity.dirty || entity.version !== 1 || entity.updatedAtSeq !== seq ||
          entity.stateHash !== hash || host._sha256(turn) !== hash || turn.turnId !== id) continue;
      const conv = host.conversations.get(turn.conversationId);
      if (!conv?.sessionId || conv.archivedAt || conv.projectRoot !== host.workspaceRoot ||
          host.runtime.state.getEntity('retired_observations', sessionKey(host, conv)) ||
          turn.nativeHistory.context !== context(host, conv, physicalRoot)) continue;
      runs.push(publicRun(turn, at));
    }
    return { schema, status: 'ready', limited, runs };
  } catch {
    return unavailable();
  }
}
