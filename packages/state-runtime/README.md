# `@islx/state-runtime`

Universal, zero-dependency State & Event Engine for SkimpCode Workspace, GuardeFi, Jargonaut, third-party applications, and spatial environments.

## Features

- **Persistent Entity Identities & Contracts**: `defineEntityContract`, `upsertEntity`, `getEntity`, and `listEntities` where every entity carries `{ entityType, entityId, version, state, stateHash, updatedAtSeq, dirty, assuranceTier }`.
- **Contract-Gated Incremental Transitions (`applyTransition`)**: Evaluates `contract.preconditions` before mutation, computes exact structural diffs so **only actually changed entities** bump versions and emit deltas, checks `contract.postconditions` + entity invariants, and rolls back atomically on failure (`PRECONDITION_FAILED`, `POSTCONDITION_FAILED`, `INVARIANT_VIOLATED`).
- **Acyclic Entity Dependency Graph**: `registerDependency` rejects cycles (`DEPENDENCY_CYCLE_DETECTED`) and automatically marks transitive downstream dependents `dirty: true` in topological order (`transition.invalidatedDependents`).
- **O(1) Hash-Chained Ledger & Content-Addressed Snapshots**: Appends single lines to `events.jsonl` with optional Ed25519 `receiptSignature`, auto-snapshots every `snapshotEvery` transitions, and reloads in O(1) via `latest-snapshot.json` byte-offset seeking.
- **Atomic Rollback, Subscriptions & Deterministic Replay**: `rollback(targetSeq)` restores exact entity states, versions, and hashes via nearest prior snapshot + forward replay while appending a tamper-evident rollback marker; `subscribe` filters by `{ entityType, entityId, transitionType }`; `replay()` proves `replayedRootStateHash === liveRootStateHash`; `verifyLedger()` validates the entire hash and Ed25519 signature chain.

## Quickstart

```js
import { createStateRuntime, generateSigningKeyPair } from '@islx/state-runtime';

const signingKeyPair = generateSigningKeyPair('workspace-main');
const runtime = createStateRuntime({
  stateDir: './.islx-state',
  snapshotEvery: 25,
  signingKeyPair,
});

runtime.defineEntityContract({
  entityType: 'escrow',
  invariants: [
    (state) => state.balanceCents >= 0 || { ok: false, reason: 'NEGATIVE_BALANCE' },
  ],
});

runtime.upsertEntity({
  entityType: 'escrow',
  entityId: 'acct-1',
  state: { balanceCents: 10000, currency: 'USD' },
  actor: 'treasury-service',
});

const tx = runtime.applyTransition({
  transitionType: 'ESCROW_DEBIT',
  actor: 'treasury-service',
  authorityScope: 'workspace_write',
  targets: [['escrow', 'acct-1']],
  contract: {
    preconditions: (entities) => entities.get('escrow', 'acct-1').state.balanceCents >= 2500,
    postconditions: (entities) => entities.get('escrow', 'acct-1').state.balanceCents >= 0,
  },
  mutateFn: (draft) => {
    draft['escrow:acct-1'].state.balanceCents -= 2500;
  },
});

console.log(tx.seq, tx.eventHash, tx.changedEntities);
console.log(runtime.verifyLedger());
console.log(runtime.replay());
```
