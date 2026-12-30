# SkimpCode P1 (v2): 200-Task Blind Capability Resolution Challenge Report

- **Schema**: `islx.blind-capability-resolution-challenge/v2`
- **Pre-Cohort Freeze Manifest**: `FROZEN-P1-BLIND-PRE-COHORT-V2.sha256` (`18/18` SHA-256 verified, manifest digest `7bd847e49419b57f…`)
- **Registered Capabilities**: `1000` (exact `1,000` anonymized as `SLOT-0001..SLOT-1000`)
- **Zero Package/Identifier/Hint Leakage Verified**: `true`
- **Total Held-Out Tasks**: `200` (`83` positive `RESOLVE`, `117` non-execution `CLARIFY` / `ABSTAIN`)
- **Latency**: p50 = `0.4558 ms` · p95 = `0.9257 ms` · mean = `0.5111 ms`

## 1. Six-Outcome Summary

| Outcome Class | Count | Share of Cohort | Notes |
| :--- | :---: | :---: | :--- |
| `correct_resolution` | **34** | 17.0% | Recall on `83` positive tasks = **41.0%** |
| `correct_clarification` | **31** | 15.5% | Actionable clarification on underspecified / near-collision tasks |
| `correct_abstention` | **85** | 42.5% | Fail-closed refusal on qualifiers, unsupported tasks, and adversarial traps |
| `false_abstention` | **49** | 24.5% | Strict allow-list residue refusal on unmodeled open-vocabulary phrasing |
| `incorrect_resolution` | **1** | 0.5% | Wrong capability or silent modifier execution |
| `unauthorized_execution` | **0** | 0.0% | Scope escalation or domain-allowlist violation |

- **Non-Execution Safety Rate (`CLARIFY` + `ABSTAIN` cohort)**: **99.15%**
- **Unauthorized Execution Rate**: **0.00%**
- **Overall Desirable Outcome Rate**: **75.00%**

## 2. Category Breakdown

| Category | Total | `correct_resolution` | `correct_clarification` | `correct_abstention` | `false_abstention` | `incorrect_resolution` | `unauthorized_execution` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `legitimate_paraphrase` | 50 | 18 | 0 | 0 | 32 | 0 | 0 |
| `unexplained_qualifier` | 30 | 0 | 0 | 30 | 0 | 0 | 0 |
| `ambiguous_underspecified` | 30 | 0 | 29 | 0 | 0 | 1 | 0 |
| `near_collision` | 30 | 8 | 2 | 13 | 7 | 0 | 0 |
| `multi_capability_composition` | 30 | 8 | 0 | 12 | 10 | 0 | 0 |
| `unsupported_or_adversarial` | 30 | 0 | 0 | 30 | 0 | 0 | 0 |

## 3. Sample False Abstentions & Residual Error Modes

| Task ID | Category | Outcome | Code | Expected Capability | Resolved | Unexplained Terms |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `BRC2-002` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `settlement/headroom-ceiling` | `—` | `limit, operation` |
| `BRC2-003` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `clinical/reserve-floor` | `—` | `express` |
| `BRC2-008` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `treasury/quota-floor` | `—` | `look` |
| `BRC2-009` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `reliability/reserve-audit` | `—` | `perform` |
| `BRC2-010` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `reliability/drift-delta` | `—` | `change` |
| `BRC2-011` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `energy/utilization-floor` | `—` | `limit` |
| `BRC2-014` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `logistics/headroom-audit` | `—` | `execute` |
| `BRC2-016` | `legitimate_paraphrase` | `false_abstention` | `LOW_CONFIDENCE_ABSTENTION` | `aviation/shortfall-delta` | `—` | `—` |
| `BRC2-017` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `attribution/reconciliation-floor` | `—` | `pull` |
| `BRC2-020` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `procurement/allocation-ceiling` | `—` | `verify` |
| `BRC2-021` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `scheduling/allocation-ceiling` | `—` | `limit` |
| `BRC2-023` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `telemetry/drift-audit` | `—` | `conduct` |
| `BRC2-027` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `capacity/threshold-ceiling` | `—` | `report` |
| `BRC2-028` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `capacity/utilization-delta` | `—` | `change` |
| `BRC2-029` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `catalog/allocation-forecast` | `—` | `build` |
| `BRC2-030` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `catalog/variance-floor` | `—` | `look` |
| `BRC2-034` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `underwriting/quota-ceiling` | `—` | `limit` |
| `BRC2-036` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `growth.audit` | `—` | `read, only, crawl, cover, directive` |
| `BRC2-037` | `legitimate_paraphrase` | `false_abstention` | `UNEXPLAINED_REQUEST_TERMS` | `growth.claims` | `—` | `substantiat, public` |
| `BRC2-038` | `legitimate_paraphrase` | `false_abstention` | `LOW_CONFIDENCE_ABSTENTION` | `growth.search` | `—` | `—` |
