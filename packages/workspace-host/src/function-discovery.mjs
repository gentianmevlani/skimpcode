import { currentFunctionSuggestions } from './saved-functions.mjs';

// Suggestions never authorize execution. The host still reviews the current
// files and runs the entire admission pipeline when the user chooses Save.
export function recentEditSuggestions(host) {
  const { stateRuntime } = host.runtime;
  const turns = stateRuntime.listEntities({ entityType: 'turn', includeState: false })
    .filter(entity => !entity.dirty)
    .sort((a, b) => b.updatedAtSeq - a.updatedAtSeq);
  const candidates = [];
  for (const { entityId } of turns.slice(0, 256)) {
    const turn = stateRuntime.getEntity('turn', entityId)?.state;
    const receipt = turn?.editReceipt;
    const edits = turn?.editedFunctions;
    if (turn?.status !== 'EXECUTED' || !Array.isArray(edits) || !edits.length ||
        !receipt || !host._checkLocalReceipt(receipt).valid) continue;
    const core = receipt.core;
    if (core.ok !== true || core.code !== 'INTERACTIVE_TURN_COMPLETED' || core.status !== 'EXECUTED' ||
        core.workspaceNamespaceHash !== host.flywheel.workspaceNamespaceHash ||
        core.turnId !== entityId || core.requestId !== turn.requestId || core.conversationId !== turn.conversationId ||
        core.editedFunctionsSha256 !== host._sha256(edits)) continue;
    candidates.push(...edits);
    if (candidates.length >= 64) break;
  }
  return currentFunctionSuggestions(host, candidates.slice(0, 64));
}

export function combinationReview(host, pending, scope) {
  const { proposal, pins, receiptPairs } = pending;
  const { proposalId, capabilityId, title, parts, normativeContract, independentTestVectors } = proposal;
  const review = {
    proposalId, capabilityId, title, parts,
    preconditions: normativeContract.preconditions,
    postconditions: normativeContract.postconditions,
    examples: independentTestVectors,
  };
  return { ...review, reviewHash: host._sha256({ scope, pins, receiptPairs, review }) };
}
