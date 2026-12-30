# `@islx/compounding-engine`

Autonomous JS Lowering & Safe Compounding Reuse Engine for SkimpCode.

## Overview

`@islx/compounding-engine` bridges structured JS lowering (`js-lowering.mjs`), formal Dual-SMT proof & multi-target compilation (`auto-discovery.mjs`), economic promotion gating (`economic-optimizer.mjs`), signed artifact storage (`private-registry.mjs`), and semantic resolution + 6-axis invalidation (`@islx/capability-resolver`).

## API

```js
import { createCapabilityResolver } from '@islx/capability-resolver';
import { createCompoundingEngine } from '@islx/compounding-engine';

const resolver = createCapabilityResolver();
const engine = createCompoundingEngine({
  resolver,
  registryDir: '/path/to/registry',
  minHorizonRuns: 3,
});
```

### Exported Methods

- **`evaluatePromotionEconomics(options)`** — Evaluates purity (`NON_DETERMINISTIC_SIDE_EFFECTS`), horizon threshold (`minHorizonRuns`), and measured lifecycle cost-benefit (`evaluateForgeEconomics`) before committing to formal verification.
- **`captureAndPromoteJs(options)`** — Parses, economically gates, structurally lowers (including point-free `[a, b, c].every(Number.isInteger)` guards and exact `BigInt` integer arithmetic), formally proves via Dual-SMT (Z3 + cvc5), validates Wasm/ESM/Python targets, publishes signed artifacts into `PrivateCapabilityRegistry`, and registers a 6-axis environmentally bound `islx.capability-signature/v1` entry in `@islx/capability-resolver`.
- **`resolveOrSynthesize(request)`** — Resolves natural-language paraphrases, typed input objects, structured function calls, and tuple batches through `@islx/capability-resolver`. Executes verified Wasm at **0 LLM tokens** when fresh, fails closed (`ABSTAIN`) on safety/modifier/arity mismatches, and returns `INVALIDATED_RESYNTHESIZE` (or triggers v2 synthesis & promotion via `synthesizeFn`) whenever any of the 6 environmental axes (`contractSha256`, `requirementSha256`, `authorityScopeHash`, `dependencySliceHash`, `envSchemaHash`, `leaseExpiresAtMs`) shifts.

## Project Genesis knowledge compiler

`createKnowledgeCompiler` is an opt-in, host-only research API for typed
program synthesis. It interprets pure data transformations. It has no shell,
filesystem, network, model or workspace-edit instruction. A verified program
can become a new instruction, including a mapped operation over collections.
The compiler never installs a program into the production resolver.

```js
import { createKnowledgeCompiler } from '@islx/compounding-engine';

// Trusted host supplies an Ed25519 PEM key pair and a live authority check.
const compiler = createKnowledgeCompiler({ scope, currentScope, publicKey, privateKey });
const proposal = compiler.solve({
  input: 'text', output: 'text', guided: true, simpleFirst: true, mode: 'all',
  training: [{ input: ' X ', output: 'x' }, { input: ' Y ', output: 'y' }],
});
if (proposal.ok) {
  const { id } = proposal.program;
  const checked = compiler.verify(id, [
    { input: ' Z ', output: 'z' }, { input: ' A ', output: 'a' },
  ]);
  if (checked.ok) {
    const snapshot = compiler.checkpoint();
    // Pin snapshot.head separately in trusted, rollback-resistant host state.
    const reader = createKnowledgeCompiler({
      scope, currentScope, publicKey, snapshot, expectedHead: snapshot.head,
    });
    console.log(reader.execute(id, ' Hello ').output);
  }
}
```

Use plain JSON data from a trusted host. A scope must identify the permitted
project group, requirements and runtime revision. The host must change its
live scope or invalidate sessions when permissions or requirements change.
Only the current pending proposal can be verified. Supply at least two
distinct inputs for training and two more for validation. The caller owns
the oracle and independence of examples. Passing examples is finite test
evidence. Programs of one step use an existing instruction and are never
added again. The `program.id` of a one-step proposal is not an executable
library entry. Inspect `checkpoint().body.entries` for admitted IDs.

`revoke(id)` disables the entry and its descendants in the current compiler.
Publish the new signed checkpoint and pin its head before restoring other
instances. Existing instances cannot detect concurrent updates on their
own. Never trust a head or key provided by the same untrusted party as a
snapshot. Keep revoked entries for audit. No key material is written by
this module.

Search accepts `static`, `exact`, `all` and `selected` modes. The default
`selected` policy uses a bounded Levin-style heap for typed expressions.
New macros enter immediately with mass 1 / (1 + compressed AST nodes).
A verified new downstream program doubles the mass up to 1 in that task
type. Replays, repeated evidence and revoked children earn no extra bit.
A soft capacity scales total probationary mass for each compatible type.
A stop symbol and all compatible steps share the probability mass.
Priority is negative log2 path probability plus log2 instruction count.
Without guidance the default schedule is `cost`. With `guided: true`
the default is `balanced`. It alternates two best-first queues, one by
cost and one by example agreement then cost. They share typed states
and spend each attempt only once. The optional `estimated` comparison
adds one bit per unmet observation to frontier cost, fractional for
partial overlap. These bounded schedules have no universal optimality
guarantee. Event and snapshot table searches use their own bounded
constraint enumeration. See the
[public measurements](../../benchmarks/genesis/README.md) for comparisons.

### Learn state updates from histories

Use `input: 'stream'` and `output: 'history'`. Each input is a table
`[initialState, event1, event2, ...]` with at least one event. Each output
is a table `[state1, state2, ...]` of exactly one resulting list per event.
A list contains at most 128 strings. Training covers at most 512 transitions
and each input table has at most 128 rows.

```js
const proposal = compiler.solve({
  input: 'stream', output: 'history', mode: 'all', guided: true, simpleFirst: true,
  training: [
    { input: [['a'], ['b','b'], ['a']], output: [['a','b'], ['a','b']] },
    { input: [['z'], ['c'], []], output: [['z','c'], ['z','c']] },
  ],
});
if (proposal.ok) {
  const { id } = proposal.program;
  const verdict = compiler.verify(id, [
    { input: [['x'], ['x','y']], output: [['x','y']] },
    { input: [[], ['b','a'], ['b']], output: [['b','a'], ['b','a']] },
  ]);
  if (verdict.ok) console.log(compiler.execute(id, [['b'], ['a'], ['b']]).output);
}
```

The search considers append, prepend and replacement, followed by a
synthesized list transformation. It uses observed preceding states during
training. Validation and execution start from the supplied initial state
and feed the actual output into the next step. A recurrence is a distinct
signed program even with a one-instruction body. The caller owns state
between executions. The compiler never writes to a live store.

For an admitted recurrence, call
`compiler.analyzeHistories(id, trainingPairs, checkPairs)` with two disjoint
sets of 2–64 triples `[initialState, eventA, eventB]`. Reversing a pair
does not make it independent. The analyzer compares the final states of all
14 nonempty event sequences of length at most three. It reports candidate
equalities that survive checking, rejected candidates and the first
zero-based witness index for each rejection. Race witnesses identify which
last writers would produce a final state outside both serial outcomes if
both read the old state. These observations authorize no retries, event
reordering or concurrent writes. They do not prove universal identities.

### Compile observations into guarded prefix rewrites

`solve({ input: 'events', output: 'observations', training })` accepts
ordered event tuples `[tag]`, `[tag, key]` or `[tag, key, integer]`.
Provide one observable list after each event. A surviving keyed event
projects to its key, or to a key and integer pair. Tags are opaque and
must have fixed arity. The search supports up to six tags. For the
existing stream interface, set `normalization: true` to try the same
rule search before ordinary recurrence synthesis using the same budget.
The initial list and incoming items get distinct positional tags.

The learner assigns root and pair actions on demand. It checks each
observed prefix and backtracks on contradictions. Actions can preserve
the pair, keep either side, erase both, commute distinct keys under
acyclic rank constraints, or synthesize an integer payload. Equal-tag
swaps follow a fixed lexical key order. This can represent a canonical
sorted set. It does not cover arbitrary insertion-order semantics.
Unobserved event pairs cause abstention except for the identity mapping
of an initial stream list.

The runtime processes the next event against a normalized prefix. A swap
finishes the incoming event before reinserting the displaced neighbour.
Every application consumes a deterministic tick. The runtime, admission
and emitted stream transforms enforce a 65,536-tick limit per input.
The aggregate search and verification budgets still apply.

A prior `pair` to `integer` task can promote a tested numeric expression.
An event fold can call that expression for a same-key reduction. Its ID
is part of the signed dependency graph. Revocation disables the fold
transitively. Tests cover a learned two-step expression, addition,
overwrite, nullary stack and reset events, toggle, set and multiset.
This finite grammar does not cover arbitrary value expressions or CAS.

For approved normalized stream programs, `emitTransform` generates a
TypeScript body through the compiler API. The [workspace host](../workspace-host/README.md)
binds it to a signed turn and checks both versions. No automatic edits
or permissions follow from a successful proposal.

### Distinguish competing rewrite tables

Supply a synchronous `oracle(input)` that returns the complete reference
history. It receives a copy of a generated input only when two defined
predictions disagree. Probes are ordered by atomic length from two to
four, with lexical key representatives and integer payloads 2 and −3.
Stream probes group initial keys and split updates into singleton batches.
This finite domain cannot distinguish every possible integer function.
Multiple survivors without a separating probe, missing or inconsistent
answers, or incomplete enumeration cause abstention. The query ceiling
is 32. The caller owns reference cost and must keep scoring data private.
Witness hashes and lengths accompany successful proposals. Admission
rejects reuse of a probe as a verification case. Stored stream evidence
also excludes those inputs from later AST checks.

Competing signed tables go through the same test. With stream normalization
enabled, learning modes also challenge a matching prior with each single
pair-action change under the same root and guard set. Exact mode restricts
replay to admitted tables. No general uniqueness claim follows from a fit.

### Compose two stateful reducers

Use `input: 'transactions'` and `output: 'observations'` for the bounded
snapshot grammar. It expects one tag of arity three, one of arity two and
three nullary tags, counting the tag itself. The engine searches for a
routing and compatible tables over data and snapshot references. It can
reuse two verified event folds, infer either missing component, or infer
both from scratch. Linked parents remain revocable. See the
[transaction study](../../benchmarks/genesis/transactions/README.md) for
the supplied combinator, examples, ablations and budget crossover.
