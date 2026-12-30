# `@islx/sdk`

Stable Production Developer SDK for the SkimpCode runtime (`apiVersion: '1.0.0'`).

`@islx/sdk` lets applications, agents, and platforms (including SkimpCode Workspace, GuardeFi, and Executable Reality) integrate SkimpCode through one clean surface without coupling to internal compiler or research plumbing.

## Quick Start

```js
import { SkimpCode } from '@islx/sdk';

const runtime = await ISLX.create({
  workspaceRoot: process.cwd(),
  stateDir: './.islx-state',
  authority: { scope: 'read_only', actor: 'app-worker' },
});

runtime.capabilities.register({
  capabilityId: 'finance.invoice_tax',
  version: '1.0.0',
  executionMode: 'deterministic',
  permissionScope: 'pure',
  title: 'Compute invoice tax',
  summary: 'Computes deterministic tax in minor currency units.',
  domainFacets: ['finance', 'invoice', 'tax'],
  entityTargets: ['invoice', 'tax'],
  typedInputs: [{ name: 'subtotalCents', sort: 'Int', unit: 'cents', required: true }],
  typedOutputs: [{ name: 'taxCents', sort: 'Int', unit: 'cents' }],
  invokeFn: ({ subtotalCents }) => ({
    taxCents: Math.round(Number(subtotalCents) * 0.08),
  }),
});

const result = await runtime.execute({
  intent: 'Compute invoice tax in cents',
  inputs: { subtotalCents: 25000 },
  authority: { scope: 'read_only' },
});

const evidence = result.receipt;
const verified = ISLX.verifyReceipt(evidence);
// verified.valid === true, result.metrics.tokensUsed === 0
```

## Architecture & Bound Subsystems

`ISLX.create(options)` binds the SkimpCode platform subsystems (from sibling `@islx/*` packages on disk or injected overrides):

- `@islx/capability-resolver`: Sub-millisecond inverted semantic + structural capability matching, typed I/O compatibility, adapter chaining, topological DAG planning, SemVer selection, and 6-axis invalidation.
- `@islx/state-runtime`: Persistent entity identities, contract-gated incremental transitions, dependency invalidation, snapshots, rollback, subscriptions, and deterministic replay.
- `@islx/authority`: Hash-chained Ed25519 single-use approval grants, key/capability revocations, 6-axis sentinel checks, Volition protected-path guards, pinned-IP egress, and sandboxed pack execution.
- `@islx/multimodal`: 7-stage `Observe -> Interpret -> Resolve -> Authorize -> Execute -> Witness -> Compound` lifecycle across DOM and 3D spatial adapters.
- `@islx/compounding-engine`: Deterministic JS lowering, equivalence proof promotion, and zero-token compounding reuse.
- `@islx/exo-reflexes`: First-party ecosystem loader (`Growth`, `VibeCheck`, `3D Studio`), 6 Exo procedural skills, and 6 event-driven state reflexes.

Inspect `runtime.subsystems` to see how each subsystem was bound (`'bound-package'`, `'injected'`, `'standalone-fallback'`, or `'unavailable'`).

### First-Party Ecosystem Bootstrap (`v1.1.0`)

```js
const runtime = await ISLX.create({
  workspaceRoot: process.cwd(),
  stateDir: './.islx-state',
  loadEcosystem: true,
});

const inventory = runtime.ecosystem.getInventory();
const skillResult = await runtime.skills.run('exo.repo_deep_assurance');
const activeReflexes = runtime.reflexes.list();
```

## API Reference (`apiVersion: '1.0.0'`, `@islx/sdk` `1.1.0`)

### Factory & Static Helpers

- `ISLX.create(options)` / `createIslxRuntime(options)` -> `Promise<IslxRuntime>` (pass `loadEcosystem: true` to auto-install all first-party packs, Exo skills, and reflexes)
- `ISLX.verifyReceipt(receipt, { expectedPublicKeyPem?, trustedPublicKeys? })` -> `ReceiptVerificationResult`

### `runtime.execute(request)`

Executes a single capability, dependency DAG pipeline, or optional provider fallback:

1. Pre-checks capability revocation, Ed25519 approval grants, and Sentinel workspace bindings.
2. Resolves `intent` / `capabilityId` via `@islx/capability-resolver` (`RESOLVE_CAPABILITY`, `RESOLVE_PIPELINE`, `INVALIDATED_RESYNTHESIZE`, or `ABSTAIN`).
3. Enforces transitive permission scopes and single-use cryptographic approval grants.
4. Executes deterministic single steps or topological pipeline waves at `0` model tokens, or invokes configured `providers` on non-blocked `ABSTAIN` / `INVALIDATED_RESYNTHESIZE` (never fabricating tokens) and optionally crystallizes pure JS via `@islx/compounding-engine`.
5. Records every accepted execution in `@islx/state-runtime` and returns `{ ok, status, decision, code, reason, capability, output, stepOutputs, receipt, metrics }` with an offline-verifiable Ed25519 `islx.execution-receipt/v1`.

### Sub-APIs

- `runtime.capabilities`: `{ register, registerPack, resolve, revoke, learnTriggerRule, list, size }`
- `runtime.state`: `{ upsertEntity, getEntity, listEntities, applyTransition, snapshot, rollback, replay, subscribe, verifyLedger }`
- `runtime.multimodal`: `{ executeGoal, observe, interpret, verifyWitnessReceipt }`
- `runtime.authority`: `{ issueGrant, verifyGrant, revoke, checkSentinel, checkVolitionPaths, pinnedFetch, runSandboxedPackStep, verifyLedgerIntegrity }`
- `runtime.ecosystem`: `{ loadFirstParty, getInventory, verifyWorkspaceFacts, resolvePackPaths }`
- `runtime.skills`: `{ register, get, list, run, verifyFacts, history, getEngine }`
- `runtime.reflexes`: `{ register, get, list, enable, disable, toggle, start, stop, isSubscribed, handleEvent, waitForIdle, executions, suppressed, pendingApprovals, approvals, approve, getEngine }`
- `runtime.verifyReceipt(receipt, opts)`

## Running Quickstart & Tests

```bash
node packages/sdk/examples/quickstart.mjs
node --test packages/sdk/tests/sdk.test.mjs
```
