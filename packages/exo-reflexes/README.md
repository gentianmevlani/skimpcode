# `@islx/exo-reflexes`

**Exo Procedural Skills (`islx.exo-skill/v1`), Event-Driven State Reflex Runtime (`islx.reflex-rule/v1`), and Unified First-Party Capability Ecosystem Installer (`islx.ecosystem-inventory/v1`).**

Zero external npm dependencies (`node:*` stdlib + `@islx/*` sibling packages).

---

## Core Components

### 1. Exo Procedural Skill Engine (`createExoSkillEngine`)

Defines structured multi-step procedural workflows with:
- Declarative schema (`islx.exo-skill/v1`): `skillId`, `version`, `title`, `summary`, `domainFacets`, `triggerIntents`, `preconditions`, `steps[]` (capability/intent/inline step + input wiring + conditional branching + fallbacks), `postconditions`, and `maxPermissionScope`.
- **Dual-Fact Workspace Grounding (`verifyWorkspaceFacts`)**: Validates `requirements.lock.json` file checksums & pinned hashes alongside 6-axis Sentinel bindings (`@islx/authority`) before running procedural steps.
- **Resolver Registration**: Registers every Exo Skill into `@islx/capability-resolver` so natural-language intents resolve directly to composite Exo Skills as well as atomic/pack abilities.

**6 Built-in First-Party Exo Procedural Skills:**
1. `exo.repo_deep_assurance` — `vibecheck.code_graph` -> `vibecheck.architecture_routes` -> `vibecheck.security_scan` -> `vibecheck.release_readiness`
2. `exo.meridian_3d_landing_ship` — `studio3d.blueprint` -> `studio3d.scaffold_landing` -> `studio3d.audit_anti_slop` -> `studio3d.perf_budget` -> `studio3d.visual_witness` -> `studio3d.ship_gate`
3. `exo.portfolio_growth_intelligence` — `growth.audit` -> `growth.search` -> `growth.claims` -> `growth.opportunities` -> `growth.report`
4. `exo.crystallize_verified_hotpath` — Captures pure JS -> lowers & Dual-SMT/Wasm verifies via `@islx/compounding-engine` -> registers & verifies in `@islx/capability-resolver`
5. `exo.drift_recovery_and_resynthesize` — Detects 6-axis Sentinel invalidation -> isolates stale capabilities -> queues v2 re-synthesis in `@islx/state-runtime`
6. `exo.witnessed_ui_verification` — Runs 7-stage `@islx/multimodal` perception-to-witness check & records `exo.witnessed_ui.verified` state transition

### 2. Event-Driven State Reflex Runtime (`createReflexRuntime`)

Subscribes directly to `@islx/state-runtime` entity transitions (`runtime.state.subscribe(...)`):
- **Storm & Loop Safety**: Enforces `(reflexId, sourceEventHash)` idempotency, `metadata.reflexDepth` cascade limits (`maxCascadeDepth: 2` by default), self-recursion guards, and configurable `cooldownMs` windows.
- **Strict Authority Containment**: `pure`, `read_only`, and `propose_only` reflexes execute autonomously at `0` LLM tokens and emit `REFLEX_EXECUTION` receipts in `@islx/state-runtime`. Any reflex targeting an `approval_gated` or `privileged` capability NEVER executes autonomously — it emits a `REFLEX_APPROVAL_QUEUED` state entity without bypassing `@islx/authority`.

**6 Built-in Workspace Reflexes:**
1. `reflex.on_repo_open_vibecheck` (`repo`/`workspace` -> `vibecheck.code_graph`)
2. `reflex.on_file_diff_impact_and_security` (`file_diff` -> `exo.repo_deep_assurance`)
3. `reflex.on_3d_scene_change_anti_slop` (`scene_3d` -> `studio3d.audit_anti_slop`)
4. `reflex.on_preview_mount_visual_witness` (`preview` -> `exo.witnessed_ui_verification`)
5. `reflex.on_sentinel_drift_invalidate` (`sentinel` -> `exo.drift_recovery_and_resynthesize`)
6. `reflex.on_release_tag_require_approval` (`release_tag` -> `ops.release_publish` queued as `REFLEX_APPROVAL_QUEUED`)

### 3. Unified First-Party Ecosystem Installer (`loadFirstPartyEcosystem`)

Discovers and installs all 4 first-party packs & engines into an `@islx/sdk` runtime instance:
- `ability-pack-growth` (5 abilities)
- `@islx/ability-pack-vibecheck` (6 abilities)
- `@islx/ability-pack-3d-studio` (6 abilities)
- `@islx/exo-reflexes` (6 Exo Skills + 6 State Reflexes + `ops.release_publish` gate)

## Usage

```js
import { SkimpCode } from '../sdk/src/index.mjs';
import { loadFirstPartyEcosystem } from './src/index.mjs';

const runtime = await ISLX.create({ workspaceRoot: process.cwd() });
const inventory = await loadFirstPartyEcosystem(runtime);
console.log(inventory.counts);
```
