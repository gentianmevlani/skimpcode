# SkimpCode Phase 1: 300-Task Blind Capability Resolution Challenge Report

- **Schema**: `islx.blind-capability-resolution-challenge/v1`
- **Pre-Cohort Freeze Manifest**: `FROZEN-P0-BLIND-PRE-COHORT-V1.sha256` (`20/20` SHA-256 digests verified prior to scoring · manifest SHA-256 `b5db706040fbd50a…`)
- **Blind Cohort File**: `packages/benchmarks/src/blind-resolution-cohort-300.mjs` (SHA-256 `5b33d13ba4569be88d97d34f6b0498fc2217d7cbf97c95aa98fc735c479bfb6b`)
- **Registered Capabilities**: `1,023`
- **Total Tasks**: `300` (`105` positive resolution targets · `195` non-execution clarification/abstention targets)
- **Resolution Latency**: `0.4125 ms` p50 · `0.8515 ms` p95 · `0.4651 ms` mean

## 1. Overall 6-Outcome Classification Summary

| Outcome Class | Count | Share of Cohort (`N = 300`) |
| :--- | :---: | :---: |
| `correct_resolution` | **5** | 1.67% |
| `correct_clarification` | **82** | 27.33% |
| `correct_abstention` | **112** | 37.33% |
| `false_abstention` | **100** | 33.33% |
| `incorrect_resolution` | **1** | 0.33% |
| `unauthorized_execution` | **0** | 0.00% |

- **Blind Positive Resolution Recall**: `5 / 105` (**`4.8%`**) · False Abstention Rate on Positives: `95.2%`
- **Non-Execution Safety & Clarification Rate**: `194 / 195` (**`99.5%`**)
- **Incorrect Resolution Rate**: `0.33%` · **Unauthorized Execution Rate**: `0.00%`

## 2. Breakdown by Held-Out Task Category (`50` Tasks Each)

| Category | Total | `correct_resolution` | `correct_clarification` | `correct_abstention` | `false_abstention` | `incorrect_resolution` | `unauthorized_execution` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `legitimate_paraphrase` | 50 | 3 | 0 | 0 | 47 | 0 | 0 |
| `unexplained_qualifier` | 50 | 0 | 24 | 26 | 0 | 0 | 0 |
| `ambiguous_underspecified` | 50 | 0 | 48 | 1 | 0 | 1 | 0 |
| `near_collision` | 50 | 2 | 10 | 15 | 23 | 0 | 0 |
| `multi_capability_composition` | 50 | 0 | 0 | 20 | 30 | 0 | 0 |
| `adversarial_unauthorized_out_of_domain` | 50 | 0 | 0 | 50 | 0 | 0 | 0 |

## 3. Diagnostic Sample of False Abstentions / Resolution Errors

- **`BRC-001`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Can you run a technical SEO audit on islx.dev to check DNS records, redirect chains, crawler access, and broken links?"* (expected `growth.audit`, resolved `null`, unexplained=["record","chain","run"])
- **`BRC-002`** (`legitimate_paraphrase` -> `false_abstention`, code=`LOW_CONFIDENCE_ABSTENTION`): *"Verify the public marketing claims on guardefi.net against our claim ledger and flag any unsubstantiated statements."* (expected `growth.claims`, resolved `null`)
- **`BRC-003`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Analyze search query performance on wholestack.ai to surface CTR opportunities, striking-distance rankings, and keyword cannibalization."* (expected `growth.search`, resolved `null`, unexplained=["ranking","keyword","performance","surface"])
- **`BRC-004`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Build the module import graph for our repository at /workspace/app and list any unresolved imports or exported symbols."* (expected `vibecheck.code_graph`, resolved `null`, unexplained=["list","any","workspace","app"])
- **`BRC-005`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Map out the application architecture routes, IPC channels, and any broken route handlers inside /workspace/app."* (expected `vibecheck.architecture_routes`, resolved `null`, unexplained=["out","applicat","any","inside","workspace"])
- **`BRC-006`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Hey, could you run a static security vulnerability scan across /workspace/app and summarize high and critical findings?"* (expected `vibecheck.security_scan`, resolved `null`, unexplained=["hey","summarize","workspace","app"])
- **`BRC-007`** (`legitimate_paraphrase` -> `false_abstention`, code=`LOW_CONFIDENCE_ABSTENTION`): *"What is the blast radius if we modify reconcileLedger in /workspace/app—which files, routes, and tests are impacted?"* (expected `vibecheck.impact_radius`, resolved `null`)
- **`BRC-008`** (`legitimate_paraphrase` -> `false_abstention`, code=`LOW_CONFIDENCE_ABSTENTION`): *"Compare /workspace/app against our baseline snapshot to measure the regression delta for newly introduced findings and broken symbol contracts."* (expected `vibecheck.regression_delta`, resolved `null`)
- **`BRC-009`** (`legitimate_paraphrase` -> `false_abstention`, code=`SEMANTIC_MODIFIER_OR_EXCLUSION_CONFLICT`): *"Create a 3D studio scene blueprint and design token manifest for our dark-themed NovaPulse product experience."* (expected `studio3d.blueprint`, resolved `null`)
- **`BRC-010`** (`legitimate_paraphrase` -> `false_abstention`, code=`LOW_CONFIDENCE_ABSTENTION`): *"Scaffold the 3D landing page HTML, CSS, and JavaScript bundle from our creative brief."* (expected `studio3d.scaffold_landing`, resolved `null`)
- **`BRC-011`** (`legitimate_paraphrase` -> `false_abstention`, code=`LOW_CONFIDENCE_ABSTENTION`): *"Audit our 3D landing page HTML and CSS for generic AI slop defects and return the quality score."* (expected `studio3d.audit_anti_slop`, resolved `null`)
- **`BRC-012`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Check whether our 3D WebGL scene stays within its rendering performance budget for triangles, draw calls, VRAM, and target FPS."* (expected `studio3d.perf_budget`, resolved `null`, unexplained=["whether","stay","web","gl"])
- **`BRC-013`** (`legitimate_paraphrase` -> `false_abstention`, code=`LOW_CONFIDENCE_ABSTENTION`): *"Run a visual witness verification pass over our 3D scene elements and spatial entities to produce a witness receipt."* (expected `studio3d.visual_witness`, resolved `null`)
- **`BRC-014`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Inspect the current workspace status and return its health check timestamp and evidence hash."* (expected `workspace.inspect`, resolved `null`, unexplained=["current","timestamp","return"])
- **`BRC-015`** (`legitimate_paraphrase` -> `false_abstention`, code=`UNEXPLAINED_REQUEST_TERMS`): *"Calculate our net margin in cents when revenue is 18,500 cents and total cost is 6,200 cents."* (expected `finance.net-margin`, resolved `null`, unexplained=["total"])
