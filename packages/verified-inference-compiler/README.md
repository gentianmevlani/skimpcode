# `@ship-gate/verified-inference-compiler`

> **Thesis:** Today's AI agents accumulate context. Tomorrow's AI agents accumulate **verified executable intelligence**, progressively eliminating the need to spend model inference on problems they have already solved.

`@ship-gate/verified-inference-compiler` unifies the five core WholeStack/ISLX subsystems into a single model-agnostic runtime (`Claude Code`, `Codex CLI`, or any custom SDK):

| Subsystem | Role in the Verified Inference Compiler | Module |
| :--- | :--- | :--- |
| **Forge** | Compiles recurring trajectories into `EXO_PROCEDURAL_QUERY`, `STAGED_REPO_ABILITY`, and `PURE_COMPUTATIONAL_KERNEL` capabilities when net-ROI positive. | `src/staged-forge-bridge.mjs`, `src/unified-economics.mjs` |
| **ISLX** | Proves behavioral contracts via Challenger + Dual-SMT (`Z3` + `cvc5`), ISL invariants, WholeStack ShipGate proof bundles, and Exo dual-engine checks. | `src/index.mjs`, `packages/prover-smt/` |
| **Jargonaut** | Enforces execution authority (`sandbox-exec` Seatbelt with stripped API keys, Authenticated Host XPC + Ed25519 grants, Volition staged writes & protected-test quarantine, LIFO rollback). | `src/staged-forge-bridge.mjs`, `forge/` |
| **Exo** | Replaces repeated multi-file LLM repository exploration with `0`-token dual-engine (`kernel.js` + Python `oracle.py` / `orchestrate`) procedural queries. | `src/exo-compiler.mjs` |
| **Sentinel** | Tracks fine-grained **Semantic Dependency Slices** (contract digest, watched package versions, `.env` key slices, and Exo structural invariants) so unrelated commits keep reuse intact while true drift fails closed (`0` stale runs). | `src/slice-sentinel.mjs` |

## Cross-Model Setup (`Claude Code` + `Codex` Sharing One Registry)

```bash
# Generate MCP configuration for Claude Code
node packages/verified-inference-compiler/bin/islx-vic.mjs client-config --client claude-code --registry ~/.islx-vic-registry

# Generate MCP configuration for Codex CLI (pointing to the exact same registry!)
node packages/verified-inference-compiler/bin/islx-vic.mjs client-config --client codex --registry ~/.islx-vic-registry

# Verify frozen Exo v3 kernel & oracle SHA-256 digests
node packages/verified-inference-compiler/bin/islx-vic.mjs verify-exo
```
