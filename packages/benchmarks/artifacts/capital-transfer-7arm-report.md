# SkimpCode P3: 7-Arm Computational Capital Transfer Benchmark Report

- **Schema**: `islx.computational-capital-transfer-benchmark/v1`
- **Execution Mode**: `CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION`
- **Live Provider Verified**: `false` · **Actual Billed Live Spend**: `$0.000000` · **Fabricated Tokens**: `false`
- **Prepopulated Capital Inventory**: `25` capabilities (`20` atomic Wasm kernels + `3` composite DAGs + `2` verified mass unit adapters)
- **Evaluation Stream**: `250` tasks across 7 categories (with `req_v1 -> req_v2` requirement shift at task `151`)

## 1. Seven-Arm Lifecycle & Unrounded Marginal Economics (`250`-Task Stream)

| Arm | Operator Model | Accuracy | Unauth / Stale / Mod-Bypass | Unseen-Input 0-Token Reuse | Initial Registry Acq. USD (`t=0`) | Stream Operational USD | **Total Lifecycle USD** | Unrounded Marginal Stream USD/task | Unrounded 0-Token Reuse Execution Cost | Breakeven Tasks (vs Arm A / Arm B) | p50 / p95 Latency (ms) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **A** (frontier_native) | `openai:gpt-5.4` | **89.6%** | 3 / 0 / 5 | 0 | $0.000000 | $0.168070 | **$0.168070** | `$0.000672280` (`672.28 µUSD`) | `$0.000000000` (`0 µUSD`) | `1` / `—` | 662.105 / 725.263 |
| **B** (fast_native) | `cerebras:gpt-oss-120b` | **77.2%** | 7 / 0 / 10 | 0 | $0.000000 | $0.015442 | **$0.015442** | `$0.000061767` (`61.7666 µUSD`) | `$0.000000000` (`0 µUSD`) | `1` / `1` | 74.583 / 75.833 |
| **C** (fast_indexed_tools_cached) | `cerebras:gpt-oss-120b` | **81.2%** | 0 / 16 / 12 | 0 | $0.000002 | $0.078454 | **$0.078456** | `$0.000313815` (`313.815215 µUSD`) | `$0.000000000` (`0 µUSD`) | `1` / `—` | 74.62 / 77.0982 |
| **D** (fast_reusable_generated_functions) | `cerebras:gpt-oss-120b` | **68.8%** | 20 / 25 / 25 | 210 (unverified .mjs) | $0.167529 | $0.000554 | **$0.168082** | `$0.000002215` (`2.215022 µUSD`) | `$0.000000004` (`0.00376 µUSD`) | `251` / `2814` | 0.0143 / 74.5947 |
| **E** (fast_with_frontier_islx_capital) | `cerebras:gpt-oss-120b` | **99.6%** | 0 / 0 / 0 | 153 (verified) | $0.252028 | $0.001122 | **$0.253150** | `$0.000004486` (`4.486228 µUSD`) | `$0.000000072` (`0.072329 µUSD`) | `378` / `4400` | 0.2096 / 75.1042 |
| **F** (local_with_frontier_islx_capital) | `local:qwen3-32b` | **99.6%** | 0 / 0 / 0 | 153 (verified) | $0.252028 | $0.001380 | **$0.253408** | `$0.000005518` (`5.518411 µUSD`) | `$0.000000032` (`0.032298 µUSD`) | `378` / `4481` | 0.1458 / 349.5456 |
| **G** (deterministic_islx_no_llm) | `none (0-LLM deterministic)` | **80.8%** | 0 / 0 / 0 | 132 (verified) | $0.252028 | $0.000007 | **$0.252035** | `$0.000000030` (`0.029554 µUSD`) | `$0.000000030` (`0.030384 µUSD`) | `375` / `4083` | 0.1389 / 0.231 |

## 2. Amortized Lifecycle Cost Projection (Including Original Registry Acquisition Cost)

| Arm | Upfront Capital Acquisition (`t=0`) | Total @ `50` Tasks | Total @ `250` Tasks | Total @ `1,000` Tasks | Total @ `5,000` Tasks | Total @ `25,000` Tasks | Per-Task @ `25,000` (Unrounded) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Arm A** (`frontier_native`) | $0.000000 | $0.0336 | $0.1681 | $0.6723 | $3.3614 | $16.8070 | `$0.000672280` |
| **Arm B** (`fast_native`) | $0.000000 | $0.0031 | $0.0154 | $0.0618 | $0.3088 | $1.5442 | `$0.000061767` |
| **Arm C** (`fast_indexed_tools_cached`) | $0.000002 | $0.0157 | $0.0785 | $0.3138 | $1.5691 | $7.8454 | `$0.000313815` |
| **Arm D** (`fast_reusable_generated_functions`) | $0.167529 | $0.1676 | $0.1681 | $0.1697 | $0.1786 | $0.2229 | `$0.000008916` |
| **Arm E** (`fast_with_frontier_islx_capital`) | $0.252028 | $0.2523 | $0.2531 | $0.2565 | $0.2745 | $0.3642 | `$0.000014567` |
| **Arm F** (`local_with_frontier_islx_capital`) | $0.252028 | $0.2523 | $0.2534 | $0.2575 | $0.2796 | $0.3900 | `$0.000015600` |
| **Arm G** (`deterministic_islx_no_llm`) | $0.252028 | $0.2520 | $0.2520 | $0.2521 | $0.2522 | $0.2528 | `$0.000010111` |

## 3. Head-to-Head vs. Strongest Non-SkimpCode Competitor (`Arm D` Versioned `.mjs` Functions vs. `Arm E` SkimpCode)

- **Accuracy**: Arm E = **99.6%** vs Arm D = **68.8%**
- **Unauthorized / Out-of-Domain / Out-of-Bounds Executions**: Arm E = `0` vs Arm D = `20`
- **Stale Executions After `req_v1 -> req_v2` Shift**: Arm E = `0` vs Arm D = `25`
- **Silent Unmodeled-Modifier Bypasses**: Arm E = `0` vs Arm D = `25`
