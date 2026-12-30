import { MAX_TURNS, recentEvents, created } from './function-history.mjs';
import { physicalWorkspaceBinding } from './flow-authority.mjs';

const MAX_PAIRS = 128;

const sessionKey = (host, conv) => host._sha256([conv.conversationId, conv.sessionId]);

function contextHash(host, conv, scope) {
  if (!host.options.reverifySavedOnOpen || !host.stateDir || !conv?.sessionId || conv.archivedAt ||
      conv.projectRoot !== host.workspaceRoot || !(host.liveBindings?.leaseExpiresAtMs > Date.now())) return null;
  if (host.runtime.state.getEntity('retired_observations', sessionKey(host, conv))) return null;
  const checkout = physicalWorkspaceBinding(conv.projectRoot);
  return checkout && host._sha256({
    schema: 'islx.observed-pair/v1', scope, session: conv.sessionId, checkout,
    bindings: { ...host.liveBindings, leaseExpiresAtMs: null },
  });
}

// The signed turn commits to both exact admissions, requests and execution
// receipts. Adjacency alone cannot show that no failed or overlapping request
// broke the observation, even when both executions have valid signatures.
function pairHash(host, pair) {
  return host._sha256(pair.map(({ pin, link, input, output, receipt }) => ({ pin, link, input, output, receipt })));
}

function patternHash(host, pair) {
  return host._sha256([pair[0].link.context, ...pair.map(step => step.pin)]);
}

// Compare with signed creation records, including those missing from the
// snapshot. Losing a later counterexample must not revive an older fit.
// Invalidate only the affected pattern within the retained history window.
function completePatterns(host, conv, events, pairs) {
  const present = new Set(pairs.map(pair => pairHash(host, pair)));
  const incomplete = new Set();
  let turns = 0;
  let markers = 0;
  for (const event of [...events.values()].reverse()) {
    if (event.transitionType !== 'ENTITY_UPSERT') continue;
    const delta = Object.values(event.deltas).find(d => d.entityType === 'turn' && d.action === 'create');
    const op = delta?.ops?.[0];
    if (op?.op !== 'set_root' || op.value.conversationId !== conv.conversationId) continue;
    if (++turns > MAX_TURNS) break;
    const { observedPairHash, observedPatternHash } = op.value;
    if (!observedPairHash) continue;
    if (++markers > MAX_PAIRS) break;
    if (!present.has(observedPairHash)) incomplete.add(observedPatternHash);
  }
  return pairs.filter(pair => !incomplete.has(patternHash(host, pair)));
}

function verifiedStep(host, events, parents, context, conv, turn, input) {
  const receipt = turn?.receipt;
  const core = receipt?.core;
  if (!core || turn.localOnly !== true || turn.receiptVerified !== true || turn.routeTier !== 'zero_token_wasm' ||
      turn.conversationId !== conv.conversationId || turn.status !== 'EXECUTED' || turn.tokensUsed !== 0 ||
      !Number.isSafeInteger(input) || !Number.isSafeInteger(turn.output?.result) ||
      core.assuranceTier !== 'PROVEN_DUAL_SMT_WASM' || core.metrics?.modelInvoked !== false ||
      core.metrics.deterministic !== true || core.metrics.tokensUsed !== 0) return null;

  const { turnId, requestId, capabilityId } = turn;
  const seq = host.runtime.state.getEntity('turn', turnId)?.updatedAtSeq;
  const event = events.get(seq);
  if (event?.transitionType !== 'ENTITY_UPSERT' || !(core.stateEventSeq < seq)) return null;
  const saved = created(host, event, 'turn', turnId);
  if (!saved || ['turnId', 'requestId', 'conversationId', 'prompt', 'capabilityId', 'status', 'lifecycleState', 'tokensUsed']
    .some(field => saved[field] !== turn[field])) return null;

  const execution = events.get(core.stateEventSeq);
  if (execution?.transitionType !== 'islx.capability.executed' || execution.eventHash !== core.stateEventHash) return null;
  const target = Object.values(execution.deltas).find(d => d.entityType === 'execution')?.entityId;
  if (!target || !created(host, execution, 'execution', target)) return null;
  const parent = parents(capabilityId);
  if (!parent) return null;
  const { capability, hash } = parent;
  const check = host.sdkModule.verifyExecutionResult(host.runtime, {
    receipt, capability, ok: true, status: 'EXECUTED', decision: 'RESOLVE_CAPABILITY',
    code: turn.code, reason: core.reason, metrics: core.metrics, output: turn.output, stepOutputs: turn.stepOutputs,
  }, {
    intent: turn.prompt, inputs: { [capability.typedInputs[0].name]: input }, capabilityId,
    authority: { scope: core.authorityScope, maxScope: core.authorityScope }, targetEntity: ['execution', target],
  });
  if (!check.valid) return null;
  return {
    seq, executionSeq: execution.seq, observedPairHash: saved.observedPairHash,
    step: {
      pin: { id: capabilityId, hash }, title: capability.title, input, output: turn.output.result,
      receipt: receipt.receiptId, link: { context, turnId, requestId, receiptHash: receipt.coreSha256 },
    },
  };
}

export class FunctionObservations {
  // The Saved panel supplies inputs separately from the prompt. Persist only
  // the missing first integer in the private snapshot, never on public turns.
  #inputs = new WeakMap();

  snapshot(conv) {
    const inputs = this.#inputs.get(conv);
    return inputs?.size ? { localPairInputs: [...inputs] } : {};
  }

  retire(host, conv) {
    if (!host.stateDir) return true;
    // Only the opaque session key survives deletion. A stale backup of the
    // unsigned snapshot cannot make that session eligible for learning again.
    const id = sessionKey(host, conv);
    const write = host._upsertWorkspaceEntity('retired_observations', id, { retired: true });
    if (!write?.ok || !write.receiptSignature) return false;
    this.#inputs.delete(conv);
    return true;
  }

  load(host, conv, entries) {
    if (!Array.isArray(entries) || host.runtime.state.getEntity('retired_observations', sessionKey(host, conv))) return;
    const inputs = new Map();
    for (const item of entries.slice(-MAX_PAIRS)) {
      if (!Array.isArray(item) || item.length !== 2 || typeof item[0] !== 'string' ||
          item[0].length > 128 || !Number.isSafeInteger(item[1]) || inputs.has(item[0])) return;
      inputs.set(...item);
    }
    if (inputs.size) this.#inputs.set(conv, inputs);
  }

  link(host, conv, scope, turnId, requestId, receipt) {
    const context = contextHash(host, conv, scope);
    return context && { context, turnId, requestId, receiptHash: receipt.coreSha256 };
  }

  record(host, conv, pair) {
    if (!pair) return;
    const [first, second] = pair;
    if (!first.link || first.link.context !== second.link?.context ||
        conv.turns.at(-1)?.turnId !== first.link.turnId) return;
    const observedPairHash = pairHash(host, pair);
    const inputs = this.#inputs.get(conv) ?? new Map();
    inputs.set(second.link.turnId, first.input);
    if (inputs.size > MAX_PAIRS) inputs.delete(inputs.keys().next().value);
    this.#inputs.set(conv, inputs);
    return { observedPairHash, observedPatternHash: patternHash(host, pair) };
  }

  recover(host, conv, scope, validLedger, lookup) {
    const inputs = this.#inputs.get(conv);
    if (!inputs?.size) return [];
    const context = contextHash(host, conv, scope);
    if (!context || !validLedger()) return [];
    const runtime = host.runtime.stateRuntime;
    const events = recentEvents(runtime);
    const cache = new Map();
    const parents = id => {
      if (!cache.has(id)) cache.set(id, lookup(id));
      return cache.get(id);
    };
    const turns = conv.turns.slice(-MAX_TURNS);
    const pairs = [];
    let previousSeq = 0;
    for (let i = 1; i < turns.length; i++) {
      const input = inputs.get(turns[i]?.turnId);
      if (input === undefined) continue;
      const first = verifiedStep(host, events, parents, context, conv, turns[i - 1], input);
      if (!first) continue;
      const second = verifiedStep(host, events, parents, context, conv, turns[i], first.step.output);
      if (!second || first.seq >= second.executionSeq) continue;
      const pair = [first.step, second.step];
      if (second.observedPairHash !== pairHash(host, pair)) continue;
      // Consecutive pairs may share the middle turn. Never replay a pair
      // twice or let a reordered transcript change the fit.
      if (first.seq < previousSeq) return [];
      previousSeq = second.seq;
      pairs.push(pair);
    }
    return pairs.length ? completePatterns(host, conv, events, pairs) : [];
  }
}
