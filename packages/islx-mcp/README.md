<p align="center">
  <a href="https://islx.dev">
    <img alt="SkimpCode" src="https://islx.dev/logo.png" width="260">
  </a>
</p>

<h1 align="center">@islx/mcp</h1>

<p align="center">
  <strong>Give your AI coding agent 0-token verified execution, math-proved JS-to-Wasm crystallization, and cryptographic guardrails.</strong><br>
  Zero-dependency, dual-framed Model Context Protocol (MCP) server for Claude Code, Cursor, Codex, Windsurf, Claude Desktop, and Antigravity.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@islx/mcp"><img src="https://img.shields.io/npm/v/@islx/mcp?label=%40islx%2Fmcp&color=cb3837" alt="@islx/mcp" height="20"></a>&nbsp;<a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20.20.2-339933" alt="Node.js >=20.20.2" height="20"></a>&nbsp;<a href="https://github.com/Ship-Gate/islx"><img src="https://img.shields.io/badge/dependencies-0-2ea44f" alt="0 Dependencies" height="20"></a>&nbsp;<a href="https://github.com/Ship-Gate/islx/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0%20%2F%20Elastic--2.0-blue" alt="License" height="20"></a>
</p>

<p align="center">
  <a href="https://github.com/Ship-Gate/islx"><strong>GitHub</strong></a> ·
  <a href="https://islx.dev"><strong>Website</strong></a> ·
  <a href="https://islx.dev/play"><strong>Browser Playground</strong></a> ·
  <a href="https://www.npmjs.com/package/@islx/cli"><strong>@islx/cli</strong></a>
</p>

---

## Why Connect `@islx/mcp` to Your Agent?

Most MCP servers only wrap external APIs. **`@islx/mcp`** gives coding agents a **verified local execution and memory layer** powered by `@islx/sdk` so solved work compounds instead of evaporating at the end of every chat:

- **Run verified capabilities at 0 model tokens** (`islx_resolve`, `islx_execute`) instead of re-prompting the LLM to recompute deterministic logic
- **Crystallize pure JavaScript into Dual-SMT-proved WebAssembly** (`islx_crystallize_js`) and register it for instant reuse
- **Track contract-gated, hash-chained state** with bit-exact deterministic replay (`islx_state_query`, `islx_state_transition`, `islx_state_replay`)
- **Enforce fail-closed authority & offline Ed25519 receipts** (`islx_authority_gate`, `islx_verify_receipt`)
- **Zero external npm dependencies** (`"dependencies": {}`), Node.js `>= 20.20.2`

---

## 30-Second Setup

### Claude Code

```bash
claude mcp add islx -- npx -y @islx/mcp --toolsets compiler
```

`--toolsets compiler` adds the contract tools (check, prove, build, absorb); see [Opt-In Compiler Tools](#opt-in-compiler-tools---toolsets-compiler). Leave it off to keep the default 21. `islx mcp config --client <name>` prints this setup for any client below.

### Cursor (`.cursor/mcp.json`), Claude Desktop, Windsurf, or Antigravity

```json
{
  "mcpServers": {
    "islx": {
      "command": "npx",
      "args": ["-y", "@islx/mcp", "--toolsets", "compiler"]
    }
  }
}
```

### OpenAI Codex (`.codex/config.toml`)

```toml
[mcp_servers.islx]
command = "npx"
args = ["-y", "@islx/mcp", "--toolsets", "compiler"]
```

### Standalone stdio execution

```bash
npx -y @islx/mcp
```

Auto-detects **both** newline-delimited JSON-RPC 2.0 (`2024-11-05` / `2025-03-26`) **and** `Content-Length` framed messages, replying in the matching framing per message.

---

## Where Capabilities Persist

The MCP server keeps capabilities, state, and the Ed25519 signing key together across restarts. It uses `--state-dir <dir>` or `ISLX_STATE_DIR` when supplied. Otherwise it uses the nearest initialized `.islx/` workspace, falling back to `~/.islx/mcp`.

Explicit and fallback state directories store each checkout under `workspaces/<sha256>`, keyed by the canonical absolute workspace path. A symlink to the same checkout shares that checkout's history. A moved checkout starts a fresh namespace. The server leaves legacy shared state untouched and does not import it into a workspace automatically.

On restart the server checks each local signature and re-runs verification before restoring a saved function. Removing a proof, deleting its record or replacing it in another session blocks direct execution against the old in-memory function. Unsigned records require explicit verification. An experimental Commons pull only authorizes the independently verified package for the current session. It never creates a local proof signature.

Repository and file arguments must resolve inside the active workspace. Execution requests can narrow the configured scope. Operations above it require a valid owner grant. A tool allowlist that excludes `islx_crystallize_js` also blocks code admission through Exo.

---

## 22 MCP Tools

### Execution & Crystallization

| Tool | What It Does |
| :--- | :--- |
| `islx_status` | Live runtime status across all 6 bound subsystems, capability count, state sequence/root hash, and 6-axis Sentinel health |
| `islx_resolve` | Resolves natural-language intent or `capabilityId` without side effects; returns confidence margin, topological DAG waves, and resolution hash |
| `islx_execute` | Resolves, authorizes, and executes a capability or DAG pipeline at **0 model tokens**, recording a state transition and Ed25519 `islx.execution-receipt/v1` |
| `islx_register_pack` | Registers an `islx.ability-pack/v1` manifest from a local JSON file or inline object |
| `islx_crystallize_js` | Lowers a deterministic JS function (`every(Number.isInteger)` and `BigInt` supported), proves it with Dual-SMT + differential vectors, compiles to Wasm, and registers it for 0-token reuse |

### Hash-Chained State Runtime

| Tool | What It Does |
| :--- | :--- |
| `islx_state_query` | Queries live entities, hash-chained event timeline, and ledger integrity |
| `islx_state_transition` | Applies a contract-gated state transition, returning changed-only structural diffs, updated `rootStateHash`, and a signed event receipt |
| `islx_state_replay` | Replays state transitions in an isolated runtime instance and verifies bit-exact `rootStateHash` equality |

### Authority, Receipts & Benchmarking

| Tool | What It Does |
| :--- | :--- |
| `islx_authority_gate` | Checks single-use Ed25519 grants, 6-axis Sentinel bindings, Volition protected paths, and ledger integrity, and records revocations |
| `islx_verify_receipt` | Offline cryptographic verification of Ed25519 `islx.execution-receipt/v1` and multimodal visual witness receipts |
| `islx_compounding_report` | Computes the 5-pillar privacy-preserving Computational Knowledge Scorecard (external sharing OFF by default) |
| `islx_benchmark_6arm` | Runs the 6-Arm (`A–F`) comparative scaling harness with real capability resolution and WebAssembly 1.0 execution |

### Multimodal, Browser & Procedural Automation

| Tool | What It Does |
| :--- | :--- |
| `islx_multimodal_witness` | Runs the 7-stage perception-to-execution lifecycle (`Observe → Interpret → Resolve → Authorize → Execute → Witness → Compound`) and emits a signed visual witness receipt |
| `islx_browser` | Drives the supervised SkimpCode app browser (`open`, `read`, `click`, `scroll`) with explicit user approval on actions |
| `islx_create` | Generates media with the SkimpCode app's generators (image, logo, video, song, or HTML document) and saves it under `.islx/creative/create/` |
| `islx_exo_skill_run` | Lists or runs multi-step Exo Procedural Skills (`islx.exo-skill/v1`) at 0 model tokens with workspace grounding |
| `islx_reflexes_status` | Inspects state-driven reflex rules, execution history, suppressed triggers, and queued approvals |

### Built-In Assurance Packs & Opt-In Commons

| Tool | What It Does |
| :--- | :--- |
| `islx_check` | Has the SkimpCode app run the project's own checks on a copy, with and without the agent's changes, once the user allowed that for the project. For Agent SKIM1.0 only, it first proves the `@requires` and `@ensures` rules above changed functions, or answers with whole numbers that break one. A function that had rules before the change is held to those, until the user agrees to weaker ones in a dialog and with Touch ID or the login password. Without Z3 and cvc5 the answer is `not-proven`, with how many inputs were tried |
| `islx_vibecheck_audit` | 0-token repository assurance: code graph, architecture routes, security scan, and `SHIP`/`NO_SHIP` release readiness |
| `islx_studio3d_meridian` | 0-token Meridian 3D Studio pipeline (blueprint, scaffold, 13-check anti-slop audit, 60 FPS perf budget, visual witness, ship gate) |
| `islx_commons_sync` | Experimental capability Commons sync (**disabled by default** unless explicitly opted in; pulls require independent local Dual-SMT/Wasm verification) |
| `islx_page_compile` | Verifies a PageKernel ISL page/slide spec against the sealed contract (grid, type scale, WCAG AA contrast, nav integrity, filler copy, 1280×720 fit) and compiles it to HTML5/CSS plus ordered `draw_ops` at 0 tokens |

### Opt-In Compiler Tools (`--toolsets compiler`)

Off by default, since each listed tool's schema is sent on every model call (about 1,200 tokens for these four). Turn them on with `--toolsets compiler` or `ISLX_MCP_TOOLSETS=compiler`; configs printed by `islx mcp config` include it. File paths are confined to the `--workspace` folder.

| Tool | What It Does |
| :--- | :--- |
| `islx_compile_decisions` | Checks an `.islx` spec and lists the decisions it still needs from you (the MCP form of `islx check`) |
| `islx_prove_smt` | Proves each function meets its `requires`/`ensures` with Z3 and cvc5, or returns the counterexample input (`islx prove`; needs both solvers on `PATH`) |
| `islx_build_targets` | Compiles an executable spec to Rust, TypeScript, Python, or Wasm at 0 tokens (`islx build`) |
| `islx_absorb_legacy` | Finds defects in existing `.ts`, `.js`, `.py`, or `.rs` code and drafts an `.islx` contract (`islx absorb`) |

---

## 7 Live Resources & 4 Guided Prompts

### Resources

| URI | Description |
| :--- | :--- |
| `islx://runtime/status` | Live runtime subsystem & Sentinel status |
| `islx://capabilities/catalog` | Registered typed capabilities, invariants, and freshness |
| `islx://state/timeline` | Hash-chained state event timeline |
| `islx://authority/sentinel` | 6-axis Sentinel bindings and drift status |
| `islx://spec/compact-grammar` | Compact `.islx` language grammar reference for agents |
| `islx://ecosystem/packs` | First-party ecosystem ability packs |
| `islx://reflexes/active` | Active state-driven reflexes |

### Prompts

- `islx-execute-verified` — Resolve and execute an intent with explicit permission scope and receipt verification
- `islx-crystallize-function` — Lower and Dual-SMT-prove a deterministic JS function into reusable Wasm
- `islx-witness-ui` — Run a verified multimodal UI or 3D actuation goal with signed visual witness
- `islx-audit-state-replay` — Replay a state sequence range and verify bit-exact root-hash integrity

---

## Security & Privacy Defaults

- **Read-only & offline-first by default:** Experimental Commons sync and external telemetry sharing are **off by default** unless explicitly enabled (`ISLX_EXPERIMENTAL_COMMONS=1` / explicit opt-in)
- **No silent privilege escalation:** Owner approval grants are never minted by MCP tool calls — they are issued explicitly via the local [`@islx/cli`](https://www.npmjs.com/package/@islx/cli)
- **Zero third-party runtime dependencies:** Ships with `"dependencies": {}` to minimize supply-chain surface

---

## Learn More

- **Source & Benchmarks (Star us on GitHub!):** [github.com/Ship-Gate/islx](https://github.com/Ship-Gate/islx)
- **Flagship CLI & Compiler:** [`@islx/cli`](https://www.npmjs.com/package/@islx/cli)
- **Website & Thesis:** [islx.dev](https://islx.dev)
- **Zero-Install Playground:** [islx.dev/play](https://islx.dev/play)

Author: SkimpCode · [islx.dev](https://islx.dev)
