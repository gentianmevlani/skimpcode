# `@islx/ability-pack-vibecheck`

Hardened SkimpCode Ability Pack (`islx.ability-pack/v1`) wrapping the vendored `@wholestack/vibecheck` code-graph and static analysis engines alongside deterministic route, IPC, and schema analyzers into **6 zero-token capabilities** with Ed25519-authenticated `islx.ability-receipt/v1` receipts and `@islx/capability-resolver` structured signatures.

## Capabilities (`0` LLM Tokens · Deterministic)

| Capability ID | Mode | Scope | Dependencies | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `vibecheck.code_graph` | `deterministic` | `read_only` | `—` | Indexes modules, imports, unresolved local imports, exported symbols, test files, and content fingerprint (skipping `node_modules`, `.git`, `dist*`). |
| `vibecheck.architecture_routes` | `deterministic` | `read_only` | `—` | Extracts Next.js App/Pages routes, Express/HTTP handlers, Electron IPC channels, and Prisma/Drizzle/SQL models with `confirmed` / `inferred` provenance and file+line evidence. |
| `vibecheck.security_scan` | `deterministic` | `read_only` | `—` | Runs VibeCheck static security, secret-leak, unsafe-eval/shell, auth-bypass, and reliability rules ranked by severity. |
| `vibecheck.impact_radius` | `deterministic` | `read_only` | `—` | Computes transitive reverse-import blast radius, affected routes/IPC surfaces, and required test files from `changedPaths` or `symbolName`. |
| `vibecheck.regression_delta` | `deterministic` | `read_only` | `code_graph`, `security_scan` | Compares baseline vs. candidate snapshots to flag introduced defects, broken symbol contracts, newly unresolved imports, and unverified high-blast-radius changes. |
| `vibecheck.release_readiness` | `deterministic` | `propose_only` | `code_graph`, `architecture_routes`, `security_scan`, `regression_delta` | Executes the topological assurance DAG and emits a sealed `SHIP` / `NO_SHIP` verdict, prioritized remediation plan, and Ed25519 receipt. |

## Usage

```js
import { SkimpCode } from '@islx/sdk';
import {
  createVibecheckAbilityPack,
  exportVibecheckResolverSignatures,
  registerVibecheckPack,
  verifyAbilityReceipt,
} from '@islx/ability-pack-vibecheck';

// 1. Standalone pack usage
const pack = createVibecheckAbilityPack({ repoRoot: '/path/to/repo' });
const pipeline = await pack.runPipeline();
console.log(pipeline.releaseReadiness.verdict); // 'SHIP' | 'NO_SHIP'

// 2. Integrated @islx/sdk DAG resolution & execution
const runtime = await ISLX.create({
  workspaceRoot: '/path/to/repo',
  authority: { scope: 'propose_only' },
});
registerVibecheckPack(runtime);

const res = await runtime.execute({
  intent: 'evaluate repository release readiness',
  inputs: { repoRoot: '/path/to/repo' },
});
console.log(res.output.verdict, res.metrics.tokensUsed); // 'SHIP', 0
```

## Verification

```bash
node --test packages/ability-pack-vibecheck/tests/vibecheck-pack.test.mjs
```
