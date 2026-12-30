# `@islx/workspace-host`

SkimpCode owns editing, review and permissions. This host connects those interactions to ISLX execution, proof and local state.

## Execution and evidence

- `openProject(repoPath, options)` registers a project baseline and its contracts. Registration records an observation. A contract needs proof before it counts toward verification. The renderer can select a path. Trusted host callers can register packs. Project switches return `WORKSPACE_BUSY` while a conversation turn holds the current repository.
- `submitTask(request)` resolves locally, requests approval where required and can use a configured model on a miss. Only a successful deterministic result with authenticated assurance, zero model calls and zero tokens can earn `verifiedReuse`. A fresh execution target binds the receipt to this call. The host confirms the task record before publishing success or queuing a candidate.
- `submitConversationTurn(input)` verifies direct and hybrid steps. A provider failure preserves reported usage, rolls back checkpointed edits and cannot seed a capability. Host-executed review commands have separate receipts bound to the turn, project and tree. A process exit status is evidence only for that invocation.
- `crystallizeFromTask(request)` uses the same checks as `admitCapability(request)`. A task reference requires a matching workspace and recorded candidate. The supported deterministic subset needs a normative contract, independent vectors, both SMT solvers and a checked Wasm artifact. Arbitrary JavaScript handlers cannot be promoted. See [executable admission cases](tests/admission-evidence.test.mjs).
- A signed admission binds source, publisher, manifest, Wasm, permissions and workspace. Reopening a state directory with the same signing key preserves that evidence. The host requires fresh verification to activate an artifact. Revoked records remain ineligible.
- `runWitnessedPreviewCheck(request)` requires a host-bound adapter and witness verification. It abstains without a live adapter. `getGovernanceAndEconomics()` returns recorded usage and tier-based estimates. These estimates cannot establish actual provider charges or release eligibility.
- `getStateTimeline()`, `rollbackWorkspace(targetSeq)` and `replayTimeline()` expose state history. ShipGate remains responsible for release decisions.

## Reuse after restart

For a confirmed provider task with a supported pure function, pass `persistForReuse: true` to
`crystallizeFromTask` along with its contract and independent test vectors. This stores routing
fields, contract, examples and probes in local signed event metadata. Use non-sensitive examples.
Source stays in the original task. Existing admissions without this metadata require fresh admission.

```js
// Use the same workspace root, state directory and signing key in the new host.
const opened = await nextHost.openProject(root, { reverifyCapabilities: ['workspace.double'] });
if (opened.reverified[0]?.restored) {
  await nextHost.submitTask({ prompt: 'Compute double cents', inputs: { cents: 731 } });
}
```

Call `await nextHost.reverifyCapability(id)` to retry after opening. Each requested function
runs through proof, differential checks, independent examples and routing probes before activation.
The original signed manifest, workspace bindings, source task and lease must still match. A shorter
project lease blocks restoration. A longer lease never extends the original expiry. A successful
check emits `capability_reverified` and leaves the original publication and acquisition count intact.
The host checks its configured bindings, which do not cover arbitrary repository edits.

## From a checked edit to a saved function

The host retains compact evidence for eligible, confirmed edits in the signed turn state.
`workspace.listFunctionSuggestions` rechecks that evidence and current files before
returning names and paths. The renderer must call `workspace.reviewFunction` and
`workspace.saveFunction` to approve a revision. See [Saved functions](../../docs/saved-functions.md)
for the supported language subset and limits.

## Function calls from chat

[Call parsing](src/function-calls.mjs) recognizes value questions and decimal literals without evaluating JavaScript. [Binding](src/saved-functions.mjs) maps the exact signed function name to manifest parameters in order. Nested calls must resolve to a saved composition whose ordered parent IDs match both declarations. The host applies the same resolver, authority, integrity and receipt checks used for a pinned invocation. `workspace.resolvePreview` checks the verified domain without instantiating Wasm. The `/local` prefix reserves a request for local handling even if the name is unknown. See [usage and limits](../../docs/saved-functions.md#call-a-saved-function-in-chat).

## Autonomous abstraction

The host watches consecutive, verified, pure single-integer executions in `submitTask` or
`submitConversationTurn`. Each first output must equal the next input. The host tries
these rules in order, with exact integer coefficients and distinct starting values.

| Rule | Minimum observations | Example |
| --- | --- | --- |
| Linear | 3 | Double a quantity and add a fixed fee |
| Quadratic | 4 | Calculate RGBA bytes for a square texture as `4 * x * x` |
| Two linear branches | 3 per branch | Add a four-byte prefix and use a one- or three-byte length field |

For a branch, the host needs observations on adjacent integers across the cutoff and
exactly one eligible split. Every retained example must fit. A contradiction withdraws
the pending suggestion. A different rule requires a new review. The proposed range
runs from the smallest to the largest input used for that review. Matching numbers can be coincidental.
Review the intended meaning, range and examples before accepting a suggestion.

The completing in-process call returns an optional `abstractionProposal`. No model, solver or registry
write is needed to infer the rule. For example, repeated doubling followed by adding five
can suggest `2 * x + 5` without a supplied composition goal. After review, call
`await host.acceptAbstraction(proposal.proposalId)` on the same host. The host reads its
own copy, checks the pinned admissions, tests both execution orders and requires a fresh
proof over the entire proposed interval. The examples are discovery evidence. Independent
evaluation requires separate inputs. A failed proof leaves the rule unregistered.

Observations are local to the current project, conversation, actor, authority scope, domain
and call path. A change of context clears the observer. It holds up to 64 ordered pairs
and eight recent examples per pair in memory. Acceptance saves the examples, receipt ID pairs and contract
in the signed local admission event. Normal task and turn records retain their existing
lifetimes. After restart, reverify the parents followed by the accepted capability.

With a persistent signer, state directory and `reverifySavedOnOpen`, the default
conversation scope can accumulate completed local pairs across visits. The
[recovery code](src/function-observations.mjs) keeps the first integer per pair and
the second turn ID in the private conversation file. A signed turn binds the exact
receipts, admissions, inputs, outputs, checkout, scope and session. Task observations,
custom scopes and unfinished pairs remain transient.

Recovery considers at most 128 pairs, 256 conversation turns and 4,096 recent ledger
events. Ledger validation and the current event reader still scan the full ledger.
Reopening verifies both execution targets and signatures against the current parents.
A missing signed observation in that window suppresses the affected pattern. A
rollback clears the observer. Deleting the conversation records an opaque session
identifier so restoring an old conversation file cannot revive its suggestions.
Restoring evidence always generates a fresh proposal ID and review hash. No review
is executed automatically.

The desktop bridge returns a review hint on the eligible turn. It omits the raw proposal
from `workspace.sendMessage`. Use `workspace.listFunctionSuggestions` in the current
conversation to review examples, parts, preconditions and postconditions. Only
`proposalId` and `reviewHash` are accepted by `workspace.saveCombination`. Switching
conversations or losing the original observer while verification runs invalidates
approval. Earlier examples cannot be promoted by replaying a review in another scope.

## Discover and reuse nested computations

After admitting pure, single-integer functions with `persistForReuse: true`, give the host
a goal. For example, if one function doubles cents and another adds five cents, the host can
choose which functions to use and in what order.

```js
const learned = await host.composeCapabilities({
  capabilityId: 'workspace.checkout',
  title: 'Calculate checkout total',
  normativeContract: {
    preconditions: ['input.x >= 0', 'input.x <= 5000'],
    postconditions: ['result.value == input.x * 2 + 5'],
  },
  independentTestVectors: [{ args: [10], expected: 25 }, { args: [25], expected: 55 }],
});
if (learned.admitted) {
  await host.submitTask({ prompt: 'Calculate checkout total', inputs: { x: 731 } });
}
```

The host probes ordered pairs of distinct active functions and verified compositions with local Wasm.
Automatic search accepts up to 12 candidates. For larger inventories, pass
`parts: ['workspace.double', 'workspace.fee']` to restrict search to those two functions.
Zero or multiple matches stop admission. The examples guide selection, so they cannot serve
as independent evaluation of the selected order. Both solvers must prove the supplied contract
and intermediate preconditions before publication. The contract determines what is guaranteed.

The signed event retains the contract, examples, probes and ordered admission hashes.
Use non-sensitive test data. On restart, reverify both parents before the composed capability,
for example with `reverifyCapabilities: ['workspace.double', 'workspace.fee', 'workspace.checkout']`.
Each successful composition becomes a candidate for the next call to `composeCapabilities`.
For example, combining checkout with an increment gives `2x + 6`. Combining checkout with
that new function gives `4x + 16`. Each level needs its own contract and examples. Its
input range must keep all intermediate calls inside their verified domains.

Reverify in dependency order, starting with original functions and ending with the final
composition. Host execution checks every ancestor against its pinned admission. A revoked
or changed ancestor blocks all descendants. Shared helpers compile once and run wherever
called. To bound expansion, the host allows up to 64 original function calls per composition,
including repeated uses of shared branches. Cycles are rejected.
See the [end-to-end test](tests/admission-evidence.test.mjs).

## Usage

```js
import { createWorkspaceHost } from '@islx/workspace-host';

const host = await createWorkspaceHost({
  workspaceRoot: process.cwd(),
  stateDir: './.islx-state',
});

await host.openProject(process.cwd(), {
  abilityPacks: ['./packages/ability-pack-growth/manifest.json'],
});

const result = await host.submitTask({
  prompt: 'Run website discovery audit on islx.dev',
  inputs: { domain: 'islx.dev' },
});
```

## Experimental structural TypeScript proposals

Trusted Node hosts can import `createStructuralLibrary` from
`@islx/workspace-host/structural`. This opt-in API uses the repository's
TypeScript and fast-check dependencies. It never registers a runnable skill or
writes a patch into a source workspace. The existing algebraic verifier remains
separate. See [the synthetic study](../../benchmarks/protocol-study/README.md).

```js
const library = createStructuralLibrary({
  projects: [{ host, conversationId, turnId, suites: ['node suite.cjs'] }],
  requirement: () => policy.revision,
  runSuite: trustedRunner,
  verificationTokens: measuredVerificationTokens,
});
const candidate = await library.discover();
if (candidate.ok) {
  const patch = await library.resolve(candidate.id, candidate.intent);
  if (patch.ok) review(patch.core, patch.sites);
}
```

Use one explicitly trusted project set. The first host stores signed records
including shared source, wrappers and failure examples. Only combine projects
that may share this data. Each selected turn must have matching signed suite
receipts and a current Git tree. The caller supplies a nonempty revision string,
all required suites and an independently protected runner. The runner gets
`{cwd, command, root, tree}` per suite, with snapshot TypeScript in `cwd/src`
and CommonJS output in `cwd/out`. Run the same protected tests on each copy.
Return `{ok:true, code:0, passed, suiteHash}` with positive count and lowercase
SHA-256 of the suite. Never trust project scripts, generated tests or model
reports as the runner. Isolate execution externally for untrusted code.
Node permissions, timeouts and syntax checks alone do not provide a sandbox.

Discovery matches two or more changed modules containing exported functions.
It follows awaited calls by symbol identity in dependency order. It first
looks for matching structure after local renaming, branch normalization and
substitution of string or numeric literals. Standalone functions with different
bodies can also enter the behavioral comparison below. A literal that varies
across structurally matched sites becomes a typed parameter,
threaded through callers. For single-function modules, `admit({intent,
preconditions})` allows a supplied description. Extraction must save TypeScript
syntax tokens at each site and overall with the shared implementation counted
once. Copying it into every repository can eliminate that storage saving.

Admission checks strict compilation, bounded syntax and injected async ports,
replays original and rewritten suites, then compares return values, exceptions
and ordered port traces with generated inputs and injected rejections. It
assumes ordinary data and trusted port implementations. Ambient globals, heap
writes, direct clients and recursive call graphs are outside this subset.
`STRUCTURAL_TESTED` is observed test evidence. It cannot prove equivalence,
concurrency safety, durable locks or business invariants.

Use `read(id)` to inspect evidence and `resolve(id, intent)` to request a
proposal by known ID. Recheck proposed adapters in the target repository.
Revision or tree drift blocks resolution. `revokeStage(id, stageId, constraint,
counterexample)` records affected descendants and blocks the whole shared
module. `revoke(id, constraint, counterexample)` blocks a complete unit.
Negative results apply to the same bound trees and revision. Store sanitized
counterexamples only. `recordReuse(id, {savedTokens, resolverTokens})` takes
trusted model measurements. After three or more uses, cumulative savings less
resolution and upfront verification tokens must be positive to remain active.
Syntax savings alone give no model savings credit.

### Compose a new workflow

After `discover()`, the same trusted host can request a new implementation
from its current project set. Supply either an existing TypeScript declaration
or a short English request, plus an independently maintained test suite. The
planner chooses the stages, call order and argument mapping.

```js
const result = await library.compose({
  declaration: existingDeclaration,
  suiteHash: protectedSuiteSha256,
  runTarget: runProtectedWorkflowTests,
});
if (result.ok) review(result.files['workflow.ts'], result.files['islx-protocol.ts']);
```

The declaration must be a single `export declare function` returning a Promise
with data inputs and one inline asynchronous port. The planner indexes
standalone exports by input type. It excludes internal helpers and callers
from existing graphs. Each step takes the previous result, the port when
needed and uniquely typed additional arguments from the target. An extracted
literal parameter can take a target input. All inputs must be consumed, and
the declared port methods must match the selected methods by name and type.
An operation appearing in a branch does not guarantee it runs on every path.
Search stops at a complete chain, never repeats a stage, and abstains on
ambiguity or after 2,048 expansions. Types must match after compiler printing.

The target runner gets disposable snapshots with `out/workflow.js` and
`out/islx-protocol.js`. It must first report an assertion failure against a
throwing stub and then pass the same suite against the generated implementation.
Use `{ok:false, code:1, failedTest, suiteHash}` for assertion failures only.
Report infrastructure errors separately. Passing requires
`{ok:true, code:0, passed, suiteHash}`. The trusted runner must compute the
hash from the protected suite. Keep test inputs synthetic or sanitized.

The signed parent stores source and suite hashes, selected stages, the control
failure and the test result. Repeating a successful request reruns checks.
An assertion failure blocks that composition for the same suite and parent.
Revoking the parent blocks all its proposals. A returned patch is a snapshot,
so recheck it before applying. No generated code runs in production here.

`COMPOSITION_TESTED` identifies a new proposal with target tests. Its individual
stages previously passed differential property checks. The whole workflow has
no original reference implementation, so the target suite defines its observed
behavior. The planner supports linear chains. Branching between stages, joins
and concurrent scheduling remain outside its scope.

### Infer a workflow signature from a request

```js
const result = await library.compose({
  intent: 'Load the queue, send items with a pause for 81 ms and publish a receipt.',
  suiteHash: protectedSuiteSha256,
  runTarget: runProtectedWorkflowTests,
});
if (result.ok) {
  console.log(result.inferred.declaration, result.inferred.operations);
  review(result.files['workflow.ts'], result.files['islx-protocol.ts']);
}
```

The host infers an exported `workflow(input, ...options, port)` from the
current signed graph. No model call is needed. This mode supports standalone
stages with one primary data input and explicit ports. It requires every
effectful method to appear exactly once by its reference name or an observed
local name from the same graph. A stage can
call its methods conditionally or repeatedly. Mentioning `pause` selects a
stage that can pause. The stage itself determines when it does so.

Use short English sentences with single-word operation names and nouns from
shared input names, port parameters and result fields. Lists describe an
unordered set. Use `then` to require an order between stages. The planner
rejects unsupported qualifiers, negations, repeated operations and ambiguous
chains. It checks the inferred route again through the typed planner.
Each search has a separate budget of 2,048 expansions.

One integer duration such as `pause for 81 ms` can fill an extracted numeric
parameter used exactly once as the direct argument of that method, provided
the port declares a single `ms: number` parameter. The caller supplies other
extracted values as positional options. The inferred signature, ordered
operation names and optional binding appear under `result.inferred`. These
details describe the proposal. The independent tests still need to check
policy, units, failure behavior and the actual order of effects. The signed
record binds the generated source and suite without storing raw prompt text.

### Discover operation names across repositories

For a trusted project set, `discover()` uses the first changed module as the
reference vocabulary. Standalone stages can appear in different declaration
orders. Within a stage, the compiler tracks which parameter receives each
call. The matcher compares the normalized body, method arguments and results,
branch conditions and repeated call sites. When justifying a rename, it permits
different numeric literals directly supplied to a port method. It retains
parameter names to distinguish units. Matching abstains on unresolved stage ties,
indistinguishable method types within one port and conflicting method roles.
Graphs containing calls between stages still require their original alignment.

For each match, the generated wrapper forwards calls to the original port
with its original receiver. The cost of the wrapper and its types counts
toward compression. Both the reference and renamed operations must run during
differential checks. The host signs the learned `vocabulary` only after all
source suites, property checks and authority checks pass. Each entry records
the reference stage and operation, local spelling, parameter index, project
index, path and export. Project and parameter indexes start at zero.

```js
const discovery = await library.discover();
if (discovery.ok) console.table(discovery.vocabulary);
const proposal = await library.compose({
  intent: 'Fetch the queue, dispatch items with a wait for 81 ms and emit a receipt.',
  suiteHash: protectedSuiteSha256,
  runTarget: runProtectedWorkflowTests,
});
if (proposal.ok) console.table(proposal.inferred.translations);
```

Translations apply only to the matching stage in this signed project set.
The proposal exposes the reference port interface. Inspect
`inferred.operations` and `inferred.translations` before applying it. Equivalent
wordings reuse the same plan key when generated source, suite and core match.
Changing vocabulary cannot clear an existing failed plan or restore revoked
authority. New wordings still run target tests.

Structural similarity is evidence of how a callback is used. Two callbacks
can have identical types and control flow while performing different business
actions. Synthetic port traces cannot establish how a real service behaves.
No global synonym is installed, no authority is added, and no external effect
runs automatically. Use independent target tests that check the intended
business action.

### Compare different implementations by behavior

When structural matching fails or ties on independent functions, `discover()`
can compare candidates with the same data arguments, result and uniquely
matched port signatures. Calls between stages still require structural
alignment. For different bodies, only a single direct numeric argument to
the corresponding port call can supply a site-specific literal. The matcher
never pairs unrelated constants by their position in two programs.

For competing candidates, the matcher tries up to 32 comparisons per
extraction. It keeps a unique survivor and abstains on a tie. A comparison
timeout or budget error aborts selection. The final rewritten implementation
must compile, reduce syntax tokens, pass the original suites and pass
differential checks. Search and admission use distinct random seeds.

The additional behavioral check builds inputs around literals in both
implementations. It varies one input at a time, including string lengths up
to 1,024 and array lengths up to 128. For each input it observes the next
port call and replays both programs with alternative replies. It branches
on true, false and rejection for booleans, and on a fixture value or rejection
for other port results. It varies up to six consecutive replies. Calls beyond
that prefix still appear in the trace with default replies. Every declared
method must be reached within a varied prefix. Each comparison allows 256
boundary inputs and 4,096 schedule runs.

Inspect `properties[].behavior` for measured schedule counts, depth and
covered methods. `runs` there counts paired executions, including prefixes
that may yield the same outcome. The outer `properties[].runs` counts the
ordinary property checks separately. On a behavioral mismatch, the boundary
records the synthetic arguments, scripted replies and both observed results
and call traces. Existing signed negative boundaries remain in force.

This is bounded observational evidence. Unseen inputs, different responses
after the tested prefix, timing, concurrency and effects inside real services
can still distinguish the implementations. The assurance tier remains
`STRUCTURAL_TESTED`. The host proposes changes for review only.

### Learn and audit temporal rules

During `discover()`, the host tries two families of hypotheses on the
original checked implementations. It enumerates method pairs from the typed
port and keeps only rules supported by all aligned sites across at least
two different physical workspaces. The implementation supplies the rule
templates. Port names and pairings come from the programs.

- `requires_true` means the latest observed trigger on this port must have
  returned true before the action is called. The rule is local to one
  function invocation. It does not check identity or ownership of a resource.
- `paired_attempt` means a true trigger opens one obligation for its string
  or numeric key. A later action with the same key consumes it. An unmatched
  action, a second acquisition while pending, or an outstanding obligation
  at normal or exceptional exit breaks the rule. An attempted cleanup that
  rejects still counts as an attempt.

Each site must exercise a true, false and rejected trigger and the action.
For a keyed rule it must also exercise at least two keys and attempt cleanup
after another port call rejects. The runner uses three synthetic inputs and
varies up to six consecutive port outcomes. Counts include shared prefixes.
Rules are omitted when typed interfaces differ, support is insufficient or
a stage exceeds the 64-hypothesis limit. A single contradictory observation
eliminates a hypothesis. The signed record stores the surviving rules and
per-site support under `invariants`.

To audit a separate project, supply a trusted host and an executed turn
with signed suite receipts for its current tree. Select the changed TypeScript
module and export. The host checks the original function with simulated
ports and fresh input keys. A unique match by printed parameter types,
result type and async mode is required.

```js
const report = await library.audit(discovery.id, {
  project: { host: otherHost, conversationId, turnId, suites: ['node suite.cjs'] },
  path: 'workflow.ts',
  symbol: 'outboxGuard',
});
if ('violations' in report) console.log(report.status, report.violations);
```

`CONSISTENT` means all transferred rules had support in this bounded run.
`VIOLATION` provides witnesses with the input, scripted replies, ordered
events and exit mode. `INCONCLUSIVE` means at least one rule lacked coverage
and no violation was observed. Only `CONSISTENT` returns `ok: true`.
Check the failure code separately for absent rules, stale evidence and
other errors. The signed parent stores reports under `audits[auditId]`.
Only combine projects permitted to share evidence, including arguments
or constants present in witness traces.

Audits do not edit the target, grant execution authority or automatically
revoke the reference graph. The host checks active authority for new audits.
Historical reports describe one snapshot. A learned correlation may be
incidental or deliberately changed by another project. Review the witness
against the target's actual requirements. This check cannot establish
cross-request idempotency, concurrent safety or successful external cleanup.

### Compose repair proposals from a signed audit

Trusted Node hosts can request a reviewable edit for a held-out project.

```js
const report = await library.audit(id, { project, path: 'workflow.ts', symbol: 'outboxGuard' });
if ('auditId' in report && report.code === 'VIOLATION') {
  const proposal = await library.repair(id, {
    project, auditId: report.auditId, runSuite: protectedTargetRunner,
  });
  if (proposal.ok) console.log(proposal.path, proposal.edit, proposal.evidence);
}
```

Discovery abstracts a checked statement over ordered awaited calls.
Each slot records the receiver and operation or dependency stage plus
argument positions. At least two project bindings must agree on the
control flow and slots. The target supplies the call expressions. The
matcher rejects ambiguous regions, free names, embedded comments, changed
arguments and conflicting denial results. The current subset replaces
straight-line calls and a temporary returned directly after those calls.

Two observed rule families govern permissible behavior changes.

- A denied boolean check may terminate the entry point with the integer
  or boolean result observed consistently across references. Every
  suppressed event must belong to the guarded operations in the audit.
- An outstanding acquisition may gain one same-key cleanup attempt on
  failure. If cleanup rejects too, JavaScript propagates the second error.
  Review this policy before applying the edit. The evidence counts these
  cases in `differential.cleanupRejected`.

The planner fixes guards first and allows up to four steps. Every step
recompiles the module, replays its counterexamples, compares fresh
entry-point traces and must strictly reduce the set of violations.
Final checks cover the public workflow and edited helpers. A sequence
returns one whole-file edit against the original source. Its
`evidence.steps` lists component IDs and individual comparisons. Counts
sum across intermediate snapshots and can include repeated paths.

A retained sequence is indexed by normalized module shapes, entry stage
and observed violations. It can supply its own statement recipes on
matching targets. Reuse still requires the signed parent and active
reference projects. Legacy cleanup-only templates lack effect slots and
cannot drive this planner.

Use an independent protected runner with the same suite on both disposable
snapshots. Suite digests and pass counts must match. The host rechecks
authority and snapshot freshness before retaining the recipe and checks
under `repairs[patternId]`. Reuse repeats verification on every target.
`REPAIR_TESTED` returns proposed file text and a half-open edit range in
UTF-16 code units. Check the original file against `evidence.beforeHash`
before applying. The library never writes the target or grants approval.

### Genesis TypeScript repair proposals

Trusted Node hosts can submit an admitted normalized stream reducer through
the structural entry point.

```js
import { proposeKnowledgeRepair } from '@islx/workspace-host/structural';

const result = await proposeKnowledgeRepair({
  project, path: 'roster.ts', symbol: 'update', compiler, id,
  checks: independentExamples, runSuite: protectedTargetRunner,
});
if (result.ok) console.log(result.edit, result.evidence);
```

Supply a host-controlled compiler with a live authority scope. The first
adapter handles a single exported synchronous TypeScript function taking
and returning `string[][]`. It accepts a restricted return expression,
rejects ambient references and refuses to discard comments. The compiler
builds a new body with TypeScript AST nodes. A child process replays the
transpiled JavaScript before and after the edit. Check inputs must be
absent from the original training and admission sets. At least one
original output must fail and all candidate outputs must pass.

The host checks signed turn and suite receipts, strict compilation, the
changed path, disposable suite replays, digest and count stability, the
tree and live authority. It rechecks program availability before returning
`KNOWLEDGE_REPAIR_TESTED`. The caller receives a proposed edit, never a
workspace write. A previously exported source file cannot be revoked
remotely. Review requirements and recheck the tree before applying any
proposal. The tests use synthetic repositories and no live model calls.
