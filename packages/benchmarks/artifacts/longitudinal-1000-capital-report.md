# SkimpCode Phase 2: 1,000-Task Longitudinal Computational Capital Report

- **Schema**: `islx.longitudinal-computational-capital-benchmark/v1`
- **Model & Pricing Profile**: `openai:gpt-5.4` (identical across all 5 arms)
- **Tasks per Scale**: `1000` · **Maturity Scales**: `10, 50, 100, 250, 500, 1000`
- **Offline Simulation Populated**: `true`
- **Live Provider Measurements Populated**: `false` (`status: UNAVAILABLE_NO_LIVE_CREDENTIALS_OR_SPEND_AUTHORIZATION`, `actualBilledUsd: $0.000000`)
- **Fabricated Tokens**: `false` · **Benchmark Wall Time**: `11781.96 ms`

## Registry Maturity M = 10 Capabilities (1000 Tasks)

| Arm | Accuracy | Incorrect Exec | Clarif. Rate | Exact Cache Hit | Verified Unseen-Input Reuse | Total Tokens | Provider USD | Verif. Overhead USD | Total Amortized USD | p50 / p95 Latency (ms) | First-200 -> Last-200 USD/task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Native LLM Execution** | 84.6% | 15.4% (154) | 4.7% | 0.0% (0) | **0.0% (0)** | 157,731 | $0.4034 | $0.0000 | **$0.4034** | 598.96 / 599.11 | $0.00040 -> $0.00041 |
| **2. LLM + Conventional Indexed Capability Retrieval (BM25 Top-8)** | 83.0% | 17.0% (170) | 4.7% | 0.0% (0) | **0.0% (0)** | 533,957 | $1.2479 | $0.0000 | **$1.2479** | 598.99 / 735.84 | $0.00123 -> $0.00128 |
| **3. LLM + Indexed Retrieval + Conventional Result Caching** | 81.2% | 18.8% (188) | 4.4% | 12.1% (104) | **0.0% (0)** | 475,371 | $1.1110 | $0.0000 | **$1.1110** | 598.98 / 735.83 | $0.00097 -> $0.00128 |
| **4. SkimpCode Verified Capability Resolution & Execution (Static Registry)** | 89.3% | 4.2% (42) | 8.3% | 0.0% (0) | **8.3% (71)** | 161,709 | $0.4344 | $0.0000 | **$0.4344** | 599.02 / 599.34 | $0.00037 -> $0.00045 |
| **5. SkimpCode with Capability Accumulation, Composition & Verified Reuse** | 98.5% | 0.9% (9) | 9.1% | 0.0% (0) | **68.6% (590)** | 51,933 | $0.2533 | $0.0820 | **$0.2534** | 0.25 / 1904.84 | $0.00054 -> $0.00000 |

- **Arm 5 Cumulative Breakeven Task Index (incl. acquisition + verification overhead)**: vs Native LLM = `task 634` · vs Indexed Retrieval = `task 1` · vs Indexed + Result Cache = `task 1`

## Registry Maturity M = 50 Capabilities (1000 Tasks)

| Arm | Accuracy | Incorrect Exec | Clarif. Rate | Exact Cache Hit | Verified Unseen-Input Reuse | Total Tokens | Provider USD | Verif. Overhead USD | Total Amortized USD | p50 / p95 Latency (ms) | First-200 -> Last-200 USD/task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Native LLM Execution** | 84.6% | 15.4% (154) | 4.7% | 0.0% (0) | **0.0% (0)** | 157,731 | $0.4034 | $0.0000 | **$0.4034** | 598.96 / 598.97 | $0.00040 -> $0.00041 |
| **2. LLM + Conventional Indexed Capability Retrieval (BM25 Top-8)** | 82.4% | 17.6% (176) | 4.7% | 0.0% (0) | **0.0% (0)** | 546,235 | $1.3030 | $0.0000 | **$1.3030** | 598.99 / 735.90 | $0.00132 -> $0.00130 |
| **3. LLM + Indexed Retrieval + Conventional Result Caching** | 80.9% | 19.1% (191) | 4.4% | 12.1% (104) | **0.0% (0)** | 488,711 | $1.1651 | $0.0000 | **$1.1651** | 598.99 / 735.85 | $0.00105 -> $0.00130 |
| **4. SkimpCode Verified Capability Resolution & Execution (Static Registry)** | 93.9% | 3.8% (38) | 8.5% | 0.0% (0) | **21.4% (184)** | 138,837 | $0.3727 | $0.0000 | **$0.3728** | 588.60 / 599.21 | $0.00027 -> $0.00038 |
| **5. SkimpCode with Capability Accumulation, Composition & Verified Reuse** | 98.7% | 0.7% (7) | 8.9% | 0.0% (0) | **71.5% (615)** | 43,532 | $0.2119 | $0.0686 | **$0.2120** | 0.26 / 1904.71 | $0.00037 -> $0.00000 |

- **Arm 5 Cumulative Breakeven Task Index (incl. acquisition + verification overhead)**: vs Native LLM = `task 456` · vs Indexed Retrieval = `task 1` · vs Indexed + Result Cache = `task 1`

## Registry Maturity M = 100 Capabilities (1000 Tasks)

| Arm | Accuracy | Incorrect Exec | Clarif. Rate | Exact Cache Hit | Verified Unseen-Input Reuse | Total Tokens | Provider USD | Verif. Overhead USD | Total Amortized USD | p50 / p95 Latency (ms) | First-200 -> Last-200 USD/task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Native LLM Execution** | 84.6% | 15.4% (154) | 4.7% | 0.0% (0) | **0.0% (0)** | 157,731 | $0.4034 | $0.0000 | **$0.4034** | 598.96 / 598.97 | $0.00040 -> $0.00041 |
| **2. LLM + Conventional Indexed Capability Retrieval (BM25 Top-8)** | 82.5% | 17.5% (175) | 4.7% | 0.0% (0) | **0.0% (0)** | 552,096 | $1.3393 | $0.0000 | **$1.3393** | 599.00 / 746.37 | $0.00134 -> $0.00133 |
| **3. LLM + Indexed Retrieval + Conventional Result Caching** | 81.3% | 18.7% (187) | 4.4% | 12.1% (104) | **0.0% (0)** | 494,412 | $1.1976 | $0.0000 | **$1.1976** | 599.00 / 746.37 | $0.00108 -> $0.00133 |
| **4. SkimpCode Verified Capability Resolution & Execution (Static Registry)** | 93.8% | 3.1% (31) | 11.3% | 0.0% (0) | **33.8% (291)** | 108,127 | $0.2893 | $0.0000 | **$0.2894** | 588.61 / 599.25 | $0.00021 -> $0.00028 |
| **5. SkimpCode with Capability Accumulation, Composition & Verified Reuse** | 96.6% | 0.6% (6) | 11.8% | 0.0% (0) | **72.2% (621)** | 34,607 | $0.1677 | $0.0543 | **$0.1678** | 0.32 / 746.69 | $0.00029 -> $0.00000 |

- **Arm 5 Cumulative Breakeven Task Index (incl. acquisition + verification overhead)**: vs Native LLM = `task 1` · vs Indexed Retrieval = `task 1` · vs Indexed + Result Cache = `task 1`

## Registry Maturity M = 250 Capabilities (1000 Tasks)

| Arm | Accuracy | Incorrect Exec | Clarif. Rate | Exact Cache Hit | Verified Unseen-Input Reuse | Total Tokens | Provider USD | Verif. Overhead USD | Total Amortized USD | p50 / p95 Latency (ms) | First-200 -> Last-200 USD/task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Native LLM Execution** | 84.6% | 15.4% (154) | 4.7% | 0.0% (0) | **0.0% (0)** | 157,731 | $0.4034 | $0.0000 | **$0.4034** | 598.96 / 598.97 | $0.00040 -> $0.00041 |
| **2. LLM + Conventional Indexed Capability Retrieval (BM25 Top-8)** | 82.9% | 17.1% (171) | 4.7% | 0.0% (0) | **0.0% (0)** | 555,484 | $1.3752 | $0.0000 | **$1.3753** | 725.33 / 746.40 | $0.00139 -> $0.00138 |
| **3. LLM + Indexed Retrieval + Conventional Result Caching** | 81.7% | 18.3% (183) | 4.4% | 12.1% (104) | **0.0% (0)** | 497,176 | $1.2279 | $0.0000 | **$1.2279** | 662.17 / 746.40 | $0.00110 -> $0.00138 |
| **4. SkimpCode Verified Capability Resolution & Execution (Static Registry)** | 93.9% | 1.7% (17) | 13.3% | 0.0% (0) | **49.3% (424)** | 70,978 | $0.1903 | $0.0000 | **$0.1903** | 0.51 / 599.57 | $0.00008 -> $0.00017 |
| **5. SkimpCode with Capability Accumulation, Composition & Verified Reuse** | 99.6% | 0.3% (3) | 9.1% | 0.0% (0) | **77.0% (662)** | 26,063 | $0.1218 | $0.0377 | **$0.1219** | 0.57 / 599.68 | $0.00009 -> $0.00000 |

- **Arm 5 Cumulative Breakeven Task Index (incl. acquisition + verification overhead)**: vs Native LLM = `task 1` · vs Indexed Retrieval = `task 1` · vs Indexed + Result Cache = `task 1`

## Registry Maturity M = 500 Capabilities (1000 Tasks)

| Arm | Accuracy | Incorrect Exec | Clarif. Rate | Exact Cache Hit | Verified Unseen-Input Reuse | Total Tokens | Provider USD | Verif. Overhead USD | Total Amortized USD | p50 / p95 Latency (ms) | First-200 -> Last-200 USD/task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Native LLM Execution** | 84.6% | 15.4% (154) | 4.7% | 0.0% (0) | **0.0% (0)** | 157,731 | $0.4034 | $0.0000 | **$0.4034** | 598.96 / 598.97 | $0.00040 -> $0.00041 |
| **2. LLM + Conventional Indexed Capability Retrieval (BM25 Top-8)** | 83.2% | 16.8% (168) | 4.7% | 0.0% (0) | **0.0% (0)** | 555,098 | $1.3985 | $0.0000 | **$1.3986** | 725.43 / 746.46 | $0.00139 -> $0.00140 |
| **3. LLM + Indexed Retrieval + Conventional Result Caching** | 82.6% | 17.4% (174) | 4.4% | 12.1% (104) | **0.0% (0)** | 496,702 | $1.2478 | $0.0000 | **$1.2478** | 725.42 / 746.46 | $0.00110 -> $0.00140 |
| **4. SkimpCode Verified Capability Resolution & Execution (Static Registry)** | 98.6% | 1.4% (14) | 8.9% | 0.0% (0) | **63.5% (546)** | 50,124 | $0.1340 | $0.0000 | **$0.1342** | 1.01 / 600.14 | $0.00007 -> $0.00013 |
| **5. SkimpCode with Capability Accumulation, Composition & Verified Reuse** | 99.8% | 0.2% (2) | 9.0% | 0.0% (0) | **80.2% (690)** | 17,916 | $0.0798 | $0.0233 | **$0.0799** | 1.05 / 599.97 | $0.00007 -> $0.00000 |

- **Arm 5 Cumulative Breakeven Task Index (incl. acquisition + verification overhead)**: vs Native LLM = `task 1` · vs Indexed Retrieval = `task 1` · vs Indexed + Result Cache = `task 1`

## Registry Maturity M = 1000 Capabilities (1000 Tasks)

| Arm | Accuracy | Incorrect Exec | Clarif. Rate | Exact Cache Hit | Verified Unseen-Input Reuse | Total Tokens | Provider USD | Verif. Overhead USD | Total Amortized USD | p50 / p95 Latency (ms) | First-200 -> Last-200 USD/task |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Native LLM Execution** | 84.6% | 15.4% (154) | 4.7% | 0.0% (0) | **0.0% (0)** | 157,731 | $0.4034 | $0.0000 | **$0.4034** | 598.96 / 599.01 | $0.00040 -> $0.00041 |
| **2. LLM + Conventional Indexed Capability Retrieval (BM25 Top-8)** | 83.4% | 16.6% (166) | 4.7% | 0.0% (0) | **0.0% (0)** | 548,386 | $1.4015 | $0.0000 | **$1.4016** | 735.93 / 746.59 | $0.00137 -> $0.00142 |
| **3. LLM + Indexed Retrieval + Conventional Result Caching** | 83.1% | 16.9% (169) | 4.4% | 12.1% (104) | **0.0% (0)** | 490,517 | $1.2517 | $0.0000 | **$1.2517** | 725.71 / 746.60 | $0.00109 -> $0.00142 |
| **4. SkimpCode Verified Capability Resolution & Execution (Static Registry)** | 99.4% | 0.6% (6) | 9.0% | 0.0% (0) | **76.7% (660)** | 25,021 | $0.0663 | $0.0000 | **$0.0667** | 2.49 / 601.54 | $0.00005 -> $0.00004 |
| **5. SkimpCode with Capability Accumulation, Composition & Verified Reuse** | 99.8% | 0.2% (2) | 9.0% | 0.0% (0) | **83.3% (716)** | 10,741 | $0.0408 | $0.0089 | **$0.0412** | 2.59 / 5.68 | $0.00005 -> $0.00000 |

- **Arm 5 Cumulative Breakeven Task Index (incl. acquisition + verification overhead)**: vs Native LLM = `task 1` · vs Indexed Retrieval = `task 1` · vs Indexed + Result Cache = `task 1`

