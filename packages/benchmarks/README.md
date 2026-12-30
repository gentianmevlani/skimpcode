# `@islx/benchmarks`

Definitive **6-Arm Cross-Model Economic Scaling Harness** for SkimpCode across capability library scales `N ∈ {10, 100, 1000}` using the real `@islx/capability-resolver`, real W3C WebAssembly 1.0 execution, and explicit host CPU/wall pricing (`process.cpuUsage()` + `performance.now()`).

## Six Arms Evaluated

| Arm | Key | Architecture |
| --- | --- | --- |
| **A** | `frontier_native` | Frontier model native (no SkimpCode) |
| **B** | `fast_native` | Fast, inexpensive model native (no SkimpCode) |
| **C** | `frontier_islx_cold` | Frontier model + SkimpCode (cold -> accumulating) |
| **D** | `fast_islx_cold` | Fast, inexpensive model + SkimpCode (cold -> accumulating) |
| **E** | `fast_islx_mature` | Fast, inexpensive model + mature accumulated SkimpCode library (`N` capabilities, strictly unassisted resolution) |
| **F** | `strong_conventional_control` | Strong conventional tool-use + unverified `.mjs` script registry + prompt caching control |

## Execution Modes & Spend Safety

- **Default Mode (`CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION`)**: `$0.00` live API spend, `fabricatedTokens: false`. Uses real `@islx/capability-resolver`, real compiled WebAssembly 1.0 kernels, real host CPU/wall measurements, and deterministic BPE token accounting over actual prompt strings.
- **Live Provider Mode (`--live`)**: Supports OpenAI, Anthropic, Google Gemini, Cerebras, and local OpenAI-compatible servers. Strictly fail-closed unless BOTH `ISLX_BENCH_LIVE_APPROVED=1` AND `--authorize-live-usd <amount>` are provided, enforced by `createBudgetCircuitBreaker`.

## Usage

```bash
# Run rehearsal & generate artifacts/six-arm-scaling-report.{json,md} ($0.00 live spend)
node packages/benchmarks/bin/run-6arm-benchmark.mjs

# Run unit & scaling verification tests
node --test packages/benchmarks/tests/benchmarks.test.mjs
```
