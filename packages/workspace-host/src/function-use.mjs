// Read-only evidence for ordering Saved. A historical call cannot authorize
// another execution or replace the current admission and file checks.
import { physicalWorkspaceBinding } from './flow-authority.mjs';
import { MAX_TURNS, recentEvents, created } from './function-history.mjs';

const actor = host => host.defaultAuthority?.actor || 'workspace-user';

function context(host, conv, scope) {
  if (!conv?.sessionId || conv.archivedAt || conv.projectRoot !== host.workspaceRoot ||
      host.activeConversationId !== conv.conversationId || host.conversations.get(conv.conversationId) !== conv ||
      host.sessionManager.sessions.get(conv.conversationId)?.sessionId !== conv.sessionId ||
      !(host.liveBindings?.leaseExpiresAtMs > Date.now())) return;
  const session = host._sha256([conv.conversationId, conv.sessionId]);
  if (host.runtime.state.getEntity('retired_observations', session)) return;
  const checkout = physicalWorkspaceBinding(host.workspaceRoot);
  return checkout && host._sha256(['islx.saved-use/v1', session, checkout, scope,
    { ...host.liveBindings, leaseExpiresAtMs: null }]);
}

function marker(host, binding, hash, turnId, requestId, receipt) {
  return host._sha256([binding, hash, turnId, requestId, receipt.coreSha256]);
}

// Only the successful direct execution path can set this signed turn field.
// The host has just verified the receipt against the actual typed arguments.
// Reopening the panel needs neither those arguments nor a copy of the output.
export function savedUseMarker(host, conv, scope, live, turnId, requestId, receipt) {
  try {
    if (!live?.fileBinding && !live?.pins) return;
    const binding = context(host, conv, scope);
    if (binding) return marker(host, binding, live.hash, turnId, requestId, receipt);
  } catch {
    // Optional history must never change an execution result.
  }
}

function verifiedInput(host, binding, events, event, turn, admission) {
  const { turnId, requestId, capabilityId, prompt, output, receipt } = turn;
  const core = receipt?.core;
  const saved = admission?.state;
  if (!core || !saved || admission.dirty || saved.revoked || saved.capabilityId !== capabilityId ||
      saved.permissionScope !== 'pure' || saved.namespace !== '@islx/workspace-local' ||
      saved.workspaceNamespaceHash !== host.flywheel.workspaceNamespaceHash ||
      !(admission.updatedAtSeq < core.stateEventSeq && core.stateEventSeq < event.seq) ||
      !turn.localOnly || turn.receiptVerified !== true || turn.status !== 'EXECUTED' ||
      turn.lifecycleState !== 'COMPLETED' || turn.executionPath !== 'VERIFIED_DIRECT' ||
      turn.routeTier !== 'zero_token_wasm' || turn.tokensUsed !== 0 || turn.executedModelId !== null ||
      turn.assuranceClass !== 'FORMALLY_PROVEN' || turn.wasmSha256 !== saved.wasmSha256 ||
      turn.capabilityKey !== saved.key || turn.capabilityVersion !== saved.version ||
      output?.ok !== true || output.runtime !== 'wasm' || output.key !== saved.key || !Number.isSafeInteger(output.result)) return;

  const record = created(host, event, 'turn', turnId);
  if (!record || event.actor !== actor(host) ||
      ['turnId', 'requestId', 'conversationId', 'prompt', 'status', 'capabilityId', 'lifecycleState',
        'executionPath', 'assuranceClass', 'tokensUsed'].some(key => record[key] !== turn[key]) ||
      record.savedUseHash !== marker(host, binding, admission.stateHash, turnId, requestId, receipt)) return;

  const check = host._checkLocalReceipt(receipt);
  if (!check.valid || check.coreSha256 !== receipt.coreSha256 || core.ok !== true || core.code !== turn.code ||
      core.capabilityId !== capabilityId || core.capabilityVersion !== saved.version || core.key !== saved.key ||
      core.status !== 'EXECUTED' || core.decision !== 'RESOLVE_CAPABILITY' || core.authorityScope !== 'pure' ||
      core.executionMode !== 'deterministic' || core.assuranceTier !== 'PROVEN_DUAL_SMT_WASM' ||
      core.metrics?.modelInvoked !== false || core.metrics.deterministic !== true || core.metrics.tokensUsed !== 0 ||
      core.intentHash !== host._sha256(prompt) || core.outputHash !== host._sha256(output) ||
      core.resultHash !== host._sha256({ output, stepOutputs: turn.stepOutputs ?? null })) return;

  const execution = events.get(core.stateEventSeq);
  if (execution?.transitionType !== 'islx.capability.executed' || execution.eventHash !== core.stateEventHash ||
      execution.actor !== actor(host) || execution.authorityScope !== 'pure' ||
      execution.assuranceTier !== core.assuranceTier) return;
  const target = Object.values(execution.deltas).find(d => d.entityType === 'execution')?.entityId;
  if (!target || core.stateTargetHash !== host._sha256(['execution', target])) return;
  const state = created(host, execution, 'execution', target);
  if (state?.executionId !== core.executionId || state.version !== saved.version ||
      state.capabilityId !== capabilityId || state.inputHash !== core.inputHash ||
      state.outputHash !== core.outputHash || state.status !== core.status || state.decision !== core.decision) return;
  return core.inputHash;
}

// Read signed creation order after the controller verified the ledger. The
// transcript supplies the receipts, never the ordering or the counters.
// Incomplete evidence hides the ranking without hiding usable functions.
export function withRecentUse(host, items, scope) {
  try {
    const conv = host.conversations.get(host.activeConversationId);
    const active = new Set(items.filter(item => item.active && (item.path || item.parts)).map(item => item.capabilityId));
    if (!active.size || !conv?.turns.length) return items;
    const binding = context(host, conv, scope);
    if (!binding) return items;
    const events = recentEvents(host.runtime.stateRuntime);
    const turns = conv.turns.slice(-MAX_TURNS);
    const positions = new Map(turns.map((t, i) => [t.turnId, i]));
    if (positions.size !== turns.length) return items;
    const uses = new Map();
    const seen = new Set();
    let position = turns.length;
    let scanned = 0;
    for (const event of [...events.values()].reverse()) {
      if (event.transitionType !== 'ENTITY_UPSERT') continue;
      const delta = Object.values(event.deltas).find(d => d.entityType === 'turn' && d.action === 'create');
      const signed = delta?.ops?.[0]?.value;
      if (signed?.conversationId !== conv.conversationId) continue;
      if (++scanned > MAX_TURNS) break;
      const id = signed.capabilityId;
      if (!signed.savedUseHash || !active.has(id)) continue;
      const index = positions.get(delta.entityId);
      if (index === undefined || index >= position) return items;
      position = index;
      const turn = turns[index];
      if (!uses.has(id)) uses.set(id, {
        admission: host.runtime.state.getEntity('capability', id), inputs: new Set(), calls: 0, rank: uses.size,
      });
      const use = uses.get(id);
      const input = verifiedInput(host, binding, events, event, turn, use.admission);
      if (!input || seen.has(turn.receipt.receiptId)) return items;
      seen.add(turn.receipt.receiptId);
      use.inputs.add(input);
      use.calls++;
    }
    return items.map(item => {
      const use = uses.get(item.capabilityId);
      return use ? { ...item, recentUse: {
        verifiedCalls: use.calls, distinctInputs: use.inputs.size, rank: use.rank,
      } } : item;
    });
  } catch {
    return items;
  }
}
