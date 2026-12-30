import { MAX_TURNS, recentEvents, created } from './function-history.mjs';
import { parseFunctionCall, parseTitleQuestion } from './function-calls.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';

const MAX_OBSERVATIONS = 16;
const actor = host => host.defaultAuthority?.actor || 'workspace-user';

// Only use integers already present in the private chat. Do not retain new
// values for panel calls or try to reverse input hashes after a restart.
function argumentsFor(prompt, saved, params) {
  const call = parseFunctionCall(prompt);
  if (call?.args && call.names.length === 1 && call.names[0] === saved.symbol &&
      call.args.length === params.length) return call.args;
  const question = parseTitleQuestion(prompt);
  if (question?.args == null || question.title.toLowerCase() !== saved.title.toLowerCase()) return;
  if (typeof question.args === 'number') return params.length === 1 ? [question.args] : undefined;
  if (Object.keys(question.args).length === params.length && params.every(p => Object.hasOwn(question.args, p)))
    return params.map(p => question.args[p]);
}

function context(host, conv, saved) {
  if (!conv?.sessionId || conv.archivedAt || conv.conversationId !== host.activeConversationId ||
      host.conversations.get(conv.conversationId) !== conv || conv.projectRoot !== host.workspaceRoot ||
      host.sessionManager.sessions.get(conv.conversationId)?.sessionId !== conv.sessionId ||
      saved?.namespace !== '@islx/workspace-local' || saved.permissionScope !== 'pure' || saved.revoked ||
      saved.sourceTaskId || !saved.symbol || saved.workspaceNamespaceHash !== host.flywheel.workspaceNamespaceHash ||
      !(saved.environmentalBindings?.leaseExpiresAtMs > Date.now())) return;
  const session = host._sha256([conv.conversationId, conv.sessionId]);
  if (host.runtime.state.getEntity('retired_observations', session)) return;
  const root = physicalWorkspaceBinding(host.workspaceRoot);
  if (!root) return;
  return host._sha256(['islx.repair-observation/v1', session, root, actor(host), saved,
    { ...host.liveBindings, leaseExpiresAtMs: null }]);
}

function marker(host, scope, inputs, receipt) {
  return host._sha256([scope, inputs, receipt.coreSha256]);
}

// Called only after the host verified a clean local execution. The marker is
// part of the signed turn entity, never an assertion supplied by a renderer.
export function repairObservationMarker(host, conv, cap, inputs, receipt, prompt) {
  try {
    const entity = host.runtime.state.getEntity('capability', cap.capabilityId);
    const saved = entity?.state;
    const scope = context(host, conv, saved);
    if (!scope || entity.dirty || saved.key !== cap.key || saved.version !== cap.version ||
        saved.wasmSha256 !== cap.artifactDigests?.wasmSha256 || receipt.core.inputHash !== host._sha256(inputs)) return;
    const params = cap.typedInputs.map(p => p.name);
    const args = argumentsFor(prompt, saved, params);
    if (!args || !args.every((x, i) => inputs[params[i]] === x) || Object.keys(inputs).length !== params.length) return;
    return marker(host, scope, inputs, receipt);
  } catch {
    // Recording history must never change the outcome of a successful call.
  }
}

function verify(host, events, scope, saved, pin, admissionSeq, event, turn) {
  const { receipt, output, prompt, turnId, capabilityId } = turn;
  const core = receipt?.core;
  if (!core || !turn.localOnly || turn.status !== 'EXECUTED' || turn.lifecycleState !== 'COMPLETED' ||
      turn.receiptVerified !== true || turn.routeTier !== 'zero_token_wasm' || turn.tokensUsed !== 0 ||
      turn.executionPath !== 'VERIFIED_DIRECT' || turn.assuranceClass !== 'FORMALLY_PROVEN' ||
      turn.capabilityKey !== saved.key || turn.capabilityVersion !== saved.version || turn.wasmSha256 !== saved.wasmSha256 ||
      output?.ok !== true || output.runtime !== 'wasm' || output.key !== saved.key || !Number.isSafeInteger(output.result) ||
      core.executionMode !== 'deterministic' || core.assuranceTier !== 'PROVEN_DUAL_SMT_WASM' ||
      core.metrics?.modelInvoked !== false || core.metrics.deterministic !== true || core.metrics.tokensUsed !== 0 ||
      !(admissionSeq < core.stateEventSeq && core.stateEventSeq < event.seq)) return;

  const record = created(host, event, 'turn', turnId);
  const args = argumentsFor(prompt, saved, pin.params);
  if (!record || !args || event.actor !== actor(host) ||
      ['turnId', 'requestId', 'conversationId', 'prompt', 'capabilityId', 'status', 'lifecycleState',
        'executionPath', 'assuranceClass', 'tokensUsed'].some(k => record[k] !== turn[k])) return;
  const inputs = Object.fromEntries(pin.params.map((name, i) => [name, args[i]]));
  if (record.repairObservationHash !== marker(host, scope, inputs, receipt)) return;
  const execution = events.get(core.stateEventSeq);
  if (execution?.transitionType !== 'islx.capability.executed' || execution.eventHash !== core.stateEventHash ||
      execution.actor !== actor(host) || execution.authorityScope !== 'pure' ||
      execution.assuranceTier !== 'PROVEN_DUAL_SMT_WASM') return;
  const target = Object.values(execution.deltas).find(d => d.entityType === 'execution')?.entityId;
  if (!target || !created(host, execution, 'execution', target)) return;

  // The original source is regressed, so the live resolver may no longer
  // contain the function. Bind to the original signed admission instead.
  const checked = host.sdkModule.verifyExecutionResult(host.runtime, {
    receipt, capability: saved, ok: true, status: 'EXECUTED', decision: 'RESOLVE_CAPABILITY',
    code: turn.code, reason: core.reason, metrics: core.metrics, output, stepOutputs: turn.stepOutputs,
  }, { intent: prompt, inputs, capabilityId, targetEntity: ['execution', target],
    authority: { scope: 'pure', maxScope: 'pure' } });
  if (checked.valid) return { args, expected: output.result, receiptId: receipt.receiptId };
}

// Recover in signed order. A missing, reordered or substituted marked turn in
// the retained window disables the historical evidence, never the sidecar.
export function repairObservations(host, conv, saved, pin) {
  try {
    const scope = context(host, conv, saved);
    if (!scope || pin.workspace !== physicalWorkspaceBinding(host.workspaceRoot) || pin.symbol !== saved.symbol) return [];
    const { state, stateRuntime: runtime } = host.runtime;
    const ledger = state.verifyLedger();
    if (!ledger.valid || ledger.signaturesVerified !== ledger.lastSeq || ledger.lastSeq !== runtime.seq ||
        ledger.lastEventHash !== runtime.lastEventHash) return [];
    const entity = state.getEntity('capability', saved.capabilityId);
    if (!entity || entity.dirty || entity.stateHash !== host._sha256(saved)) return [];
    const seq = entity.updatedAtSeq;
    const [admission] = runtime.readEvents({ fromSeq: seq, toSeq: seq });
    if (admission?.transitionType !== 'islx.workspace.capability_admitted' || admission.actor !== 'workspace-host' ||
        admission.metadata.admissionHash !== entity.stateHash ||
        host._sha256(admission.metadata.replay?.fileBinding) !== host._sha256(pin)) return [];

    const events = recentEvents(runtime, seq);
    const turns = conv.turns.slice(-MAX_TURNS);
    let position = turns.length;
    let scanned = 0;
    const records = new Map();
    for (const event of [...events.values()].reverse()) {
      if (event.transitionType !== 'ENTITY_UPSERT') continue;
      const delta = Object.values(event.deltas).find(d => d.entityType === 'turn' && d.action === 'create');
      const signed = delta?.ops?.[0]?.value;
      if (signed?.conversationId !== conv.conversationId) continue;
      if (++scanned > MAX_TURNS) break;
      if (signed.capabilityId !== saved.capabilityId || !signed.repairObservationHash) continue;
      const index = turns.findIndex(t => t.turnId === delta.entityId);
      if (index < 0 || index >= position || index !== turns.findLastIndex(t => t.turnId === delta.entityId)) return [];
      position = index;
      const observation = verify(host, events, scope, saved, pin, seq, event, turns[index]);
      if (!observation) return [];
      const key = observation.args.join(',');
      if (!records.has(key)) records.set(key, observation);
      if (records.size >= MAX_OBSERVATIONS) break;
    }
    return [...records.values()];
  } catch {
    return [];
  }
}
