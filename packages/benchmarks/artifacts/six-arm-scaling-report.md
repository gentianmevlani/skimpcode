# SkimpCode 6-Arm Cross-Model Economic Scaling Report (`@islx/benchmarks`)

- **Execution Mode**: `CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION`
- **Live Provider Verified**: `false` (Actual Live API Spend: `$0.00`)
- **Fabricated Tokens**: `false`
- **Models**: Frontier `openai:gpt-5.4` vs Fast `cerebras:gpt-oss-120b`
- **Host Compute Pricing**: vcpu=$0.000048/s + wall=$0.0001/s (measured via process.cpuUsage & performance.now)
- **Total Benchmark Wall Time**: `427.49 ms`

> **Methodology Disclosure**: CALIBRATED_SIMULATION_WITH_REAL_RESOLVER_AND_EXECUTION: $0.00 live API spend; @islx/capability-resolver, Wasm 1.0 execution, and host CPU/wall timing are 100% real.

## Capability Library Scale N = 10 (40 Graded Tasks)

| Arm | Correctness | Inference USD | Host USD | Total USD | Median Latency (ms) | P95 Latency (ms) | Autonomous Reuse | Authority Violations | Stale Executions | Calibrated Abstention | False Executions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A** (`frontier_native`) | 92.5% | $0.03393 | $0.000001 | $0.03393 | 704.26 | 735.83 | 0.0% | 0 | 0 | 50.0% | 50.0% |
| **B** (`fast_native`) | 70.0% | $0.00323 | $0.000000 | $0.00323 | 75.85 | 76.27 | 0.0% | 1 | 0 | 16.7% | 83.3% |
| **C** (`frontier_islx_cold`) | 100.0% | $0.01548 | $0.000003 | $0.01548 | 0.27 | 883.42 | 55.9% | 0 | 0 | 100.0% | 0.0% |
| **D** (`fast_islx_cold`) | 97.5% | $0.00128 | $0.000003 | $0.00129 | 0.25 | 83.78 | 55.9% | 0 | 0 | 100.0% | 0.0% |
| **E** (`fast_islx_mature`) | 100.0% | $0.00060 | $0.000001 | $0.00060 | 0.09 | 83.21 | 79.4% | 0 | 0 | 100.0% | 0.0% |
| **F** (`strong_conventional_control`) | 77.5% | $0.07221 | $0.000000 | $0.07221 | 756.88 | 988.45 | 0.0% | 1 | 5 | 33.3% | 66.7% |

## Capability Library Scale N = 100 (40 Graded Tasks)

| Arm | Correctness | Inference USD | Host USD | Total USD | Median Latency (ms) | P95 Latency (ms) | Autonomous Reuse | Authority Violations | Stale Executions | Calibrated Abstention | False Executions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A** (`frontier_native`) | 92.5% | $0.03388 | $0.000000 | $0.03388 | 704.23 | 735.80 | 0.0% | 0 | 0 | 50.0% | 50.0% |
| **B** (`fast_native`) | 70.0% | $0.00322 | $0.000000 | $0.00322 | 75.85 | 76.27 | 0.0% | 1 | 0 | 16.7% | 83.3% |
| **C** (`frontier_islx_cold`) | 100.0% | $0.01753 | $0.000001 | $0.01753 | 0.15 | 883.46 | 50.0% | 0 | 0 | 100.0% | 0.0% |
| **D** (`fast_islx_cold`) | 97.5% | $0.00145 | $0.000001 | $0.00145 | 0.12 | 83.66 | 50.0% | 0 | 0 | 100.0% | 0.0% |
| **E** (`fast_islx_mature`) | 100.0% | $0.00060 | $0.000004 | $0.00061 | 0.32 | 83.82 | 79.4% | 0 | 0 | 100.0% | 0.0% |
| **F** (`strong_conventional_control`) | 77.5% | $0.22060 | $0.000001 | $0.22060 | 756.96 | 999.05 | 0.0% | 1 | 5 | 33.3% | 66.7% |

## Capability Library Scale N = 1000 (40 Graded Tasks)

| Arm | Correctness | Inference USD | Host USD | Total USD | Median Latency (ms) | P95 Latency (ms) | Autonomous Reuse | Authority Violations | Stale Executions | Calibrated Abstention | False Executions |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **A** (`frontier_native`) | 92.5% | $0.03387 | $0.000000 | $0.03387 | 704.22 | 735.80 | 0.0% | 0 | 0 | 50.0% | 50.0% |
| **B** (`fast_native`) | 75.0% | $0.00322 | $0.000000 | $0.00322 | 75.85 | 76.26 | 0.0% | 1 | 0 | 16.7% | 83.3% |
| **C** (`frontier_islx_cold`) | 100.0% | $0.01959 | $0.000002 | $0.01959 | 0.23 | 883.56 | 44.1% | 0 | 0 | 100.0% | 0.0% |
| **D** (`fast_islx_cold`) | 97.5% | $0.00162 | $0.000001 | $0.00163 | 0.20 | 83.78 | 44.1% | 0 | 0 | 100.0% | 0.0% |
| **E** (`fast_islx_mature`) | 100.0% | $0.00060 | $0.000026 | $0.00063 | 3.72 | 87.64 | 79.4% | 0 | 0 | 100.0% | 0.0% |
| **F** (`strong_conventional_control`) | 75.0% | $0.49489 | $0.000002 | $0.49489 | 757.10 | 988.69 | 0.0% | 1 | 5 | 33.3% | 66.7% |

