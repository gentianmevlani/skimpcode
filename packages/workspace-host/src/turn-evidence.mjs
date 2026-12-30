// Bind the display and accounting fields to the turn in the signed ledger.
// The execution receipt alone has no conversation ID for deterministic calls.
export function turnEvidenceHash(host, conv, turn) {
  return host._sha256(['islx.turn-evidence/v1', conv.projectRoot, conv.conversationId, conv.sessionId,
    turn.conversationId, turn.turnId, turn.requestId, turn.prompt, turn.assistantText,
    turn.status, turn.lifecycleState, turn.executionPath, turn.routeTier, turn.assuranceClass,
    turn.capabilityId, turn.capabilityKey, turn.capabilityVersion, turn.wasmSha256,
    turn.providerId, turn.modelId, turn.executedModelId, turn.localOnly, turn.output, turn.stepOutputs,
    turn.updatedAt, turn.tokensUsed, turn.fabricatedTokens, turn.savings, turn.avoidedTokensEstimate,
    turn.capital, turn.sourceChecked, turn.receipt?.coreSha256]);
}

// Call once after ledger verification. Reading each turn separately would
// rescan the event file for every answer. Never use this as permission to run.
export function signedTurnHashes(runtime) {
  const hashes = new Map();
  for (const event of runtime.readEvents()) {
    for (const delta of Object.values(event.deltas ?? {})) {
      if (delta.entityType !== 'turn') continue;
      hashes.set(delta.entityId, { seq: event.seq, hash: delta.nextStateHash });
    }
  }
  return hashes;
}

export function restoreTurnEvidence(host, conv, turn, hashes) {
  try {
    const expected = hashes.get(turn.turnId);
    if (!expected || turn.receiptVerified !== true || turn.lifecycleState !== 'COMPLETED') return false;
    const entity = host.runtime.state.getEntity('turn', turn.turnId);
    return !!entity && !entity.dirty && entity.updatedAtSeq === expected.seq && entity.stateHash === expected.hash &&
      host._sha256(entity.state) === expected.hash && entity.state.turnEvidenceHash === turnEvidenceHash(host, conv, turn) &&
      host._checkLocalReceipt(turn.receipt).valid === true;
  } catch {
    return false;
  }
}
