# Benchmark results

Measured on December 17, 2026, on one Mac. SKIM1.0 is the coding agent inside SkimpCode. It ran on Haiku 5.5.

## Results (7 completed head-to-head tasks)

Each cell shows result, API-equivalent token cost, and wall time. Hidden tests decided every pass.

| Task | SKIM1.0 | Claude Code, Opus 5.5 | Claude Code, Sonnet 5.5 |
| --- | --- | --- | --- |
| CSV parser and import route | PASS, $0.006, 25 s | PASS, $0.32, 48 s | PASS, $0.23, 32 s |
| Concurrency limiter | PASS, $0.004, 14 s | PASS, $0.39, 32 s | PASS, $0.05, 7 s |
| Free calendar slots | PASS, $0.003, 12 s | PASS, $0.18, 24 s | PASS, $0.05, 8 s |
| Calculator without eval | PASS, $0.010, 44 s | PASS, $0.28, 43 s | PASS, $0.19, 45 s |
| Rename a setting everywhere | PASS, $0.004, 16 s | PASS, $0.22, 29 s | PASS, $0.09, 19 s |
| User lookup route | PASS, $0.006, 27 s | PASS, $0.31, 42 s | PASS, $0.14, 32 s |
| Order totals (unseen) | PASS, $0.007, 37 s | PASS, $0.24, 38 s | PASS, $0.11, 23 s |
| **All 7 (average / task)** | **7 of 7, $0.006, 25 s** | **7 of 7, $0.28, 37 s** | **7 of 7, $0.12, 24 s** |
| **Total tokens (all 7)** | **525k** | **1.86M** | **1.51M** |

An 8th unseen task (`autosave`) also completed on SKIM1.0 (`PASS, $0.006, 31 s`, 37k tokens) and Claude Code Sonnet 5.5 (`PASS, $0.13, 32 s`, 242k tokens) before the baseline account reached its 5-hour quota limit mid-turn on Claude Code Opus 5.5 (`exit-1`, leaving the remaining 4 unseen tasks unrun).

## Summary vs. Claude Code default

- **98% lower API-equivalent cost** (`$0.039` total vs. `$1.94` total across the 7 completed tasks; **95% lower** than Claude Code Sonnet at `$0.86`).
- **72% fewer total tokens** (`525k` vs. `1.86M`; **65% fewer** than Claude Code Sonnet at `1.51M`).
- **32% faster wall time** (`174 s` total vs. `256 s` total).

## How it works

- Every attempt starts from a fresh Git copy of the same JavaScript app (~135 files including 120 unrelated modules).
- Each agent gets the same prompt and may edit files and run the visible tests (`node --test`).
- After the turn finishes, hidden tests for that task are copied in and the whole suite must pass. The agent never sees the hidden tests.
- Every hidden test is verified first without a model: it must fail on the starting repo and pass on a reference solution.
- SKIM1.0 locates candidate files locally on your Mac for zero tokens, reduces startup overhead, and runs local syntax and targeted test checks after edits before finishing.

## What this doesn't show

- **Sample size.** This table is 1 run per task (7 complete head-to-head tasks plus 1 partial). Multi-rep runs (`--reps 3`) and the remaining unseen tasks are needed before calling the pass rates statistically settled.
- **Large repositories.** This repository has ~135 files. On repositories larger than 400 files, SKIM1.0 attaches fewer files conservatively so ordinary words don't pull in unrelated code, so expect smaller gains on large codebases than in this benchmark.
- **Your bill.** Cost is the API-equivalent price of the tokens reported per turn. Subscription plans meter usage with their own rolling windows.

## SWE-bench Multilingual: our engine on real bugs (December 2026)

SWE-bench gives an agent a real bug report from an open-source project and marks the fix with tests the agent never sees. We gave the same 60 tasks to DeepSeek V4.1 Flash twice: once with a plain tool loop, and once inside our engine.

| | Model alone | With the engine |
| --- | --- | --- |
| **Bugs fixed** | 12 of 60 (20%) | **21 of 60 (35%)** |
| Fixed by this side only | 3 | 12 |
| Tokens written | 737,133 | 326,322 |
| API price, all 60 | $0.64 | $0.32 |

- **What was tested.** The engine ran in our test workstation, a separate program. SKIM1.0 has since taken over its checking parts, but not its whole loop, and SKIM1.0 hasn't been run on SWE-bench itself.
- **Which tasks.** The first 60 scored of the 300 in the set, going through the projects in alphabetical order. They aren't a random sample, and this isn't a leaderboard entry.
- **One run each**, scored in the official Docker containers with `swebench` 5.0.2.
- **We changed the engine while testing it.** A later version fixed 20 of the first 28 tasks, where this one fixed 15. We had already seen those tasks, so we don't count that result.
- **Against another agent.** On the 9 tasks we also gave to mini-SWE-agent 3.1.0 with the same model, it and the later version of the engine fixed 6 each.

| Task | Language | Model alone | With the engine |
| --- | --- | --- | --- |
| `apache__druid-13704` | Java | no | yes |
| `apache__druid-14092` | Java | yes | no |
| `apache__druid-14136` | Java | no | no |
| `apache__druid-15402` | Java | no | no |
| `apache__druid-16875` | Java | yes | yes |
| `apache__lucene-11760` | Java | no | yes |
| `apache__lucene-12022` | Java | no | no |
| `apache__lucene-12196` | Java | no | yes |
| `apache__lucene-12212` | Java | yes | yes |
| `apache__lucene-12626` | Java | yes | yes |
| `apache__lucene-13170` | Java | yes | yes |
| `apache__lucene-13301` | Java | yes | yes |
| `apache__lucene-13494` | Java | no | yes |
| `apache__lucene-13704` | Java | no | no |
| `astral-sh__ruff-15309` | Rust | no | no |
| `astral-sh__ruff-15330` | Rust | yes | yes |
| `astral-sh__ruff-15356` | Rust | no | yes |
| `astral-sh__ruff-15394` | Rust | no | no |
| `astral-sh__ruff-15443` | Rust | no | no |
| `astral-sh__ruff-15543` | Rust | no | no |
| `astral-sh__ruff-15626` | Rust | no | yes |
| `axios__axios-4731` | JavaScript/TypeScript | no | yes |
| `axios__axios-4738` | JavaScript/TypeScript | no | no |
| `axios__axios-5085` | JavaScript/TypeScript | yes | yes |
| `axios__axios-5316` | JavaScript/TypeScript | no | no |
| `axios__axios-5892` | JavaScript/TypeScript | yes | yes |
| `axios__axios-6539` | JavaScript/TypeScript | no | no |
| `babel__babel-13928` | JavaScript/TypeScript | no | no |
| `babel__babel-14532` | JavaScript/TypeScript | no | yes |
| `babel__babel-15445` | JavaScript/TypeScript | no | no |
| `babel__babel-15649` | JavaScript/TypeScript | no | no |
| `babel__babel-16130` | JavaScript/TypeScript | no | no |
| `briannesbitt__carbon-2665` | PHP | yes | no |
| `briannesbitt__carbon-2752` | PHP | no | no |
| `briannesbitt__carbon-2762` | PHP | no | no |
| `briannesbitt__carbon-2813` | PHP | yes | yes |
| `briannesbitt__carbon-2981` | PHP | no | no |
| `briannesbitt__carbon-3005` | PHP | no | no |
| `briannesbitt__carbon-3041` | PHP | no | no |
| `briannesbitt__carbon-3073` | PHP | no | no |
| `briannesbitt__carbon-3098` | PHP | no | yes |
| `briannesbitt__carbon-3103` | PHP | no | yes |
| `burntsushi__ripgrep-2209` | Rust | no | no |
| `burntsushi__ripgrep-2576` | Rust | yes | no |
| `caddyserver__caddy-4774` | Go | no | no |
| `caddyserver__caddy-4943` | Go | no | no |
| `caddyserver__caddy-5404` | Go | no | no |
| `caddyserver__caddy-5626` | Go | no | yes |
| `caddyserver__caddy-5761` | Go | no | no |
| `caddyserver__caddy-5870` | Go | no | no |
| `caddyserver__caddy-5995` | Go | no | no |
| `caddyserver__caddy-6051` | Go | no | yes |
| `caddyserver__caddy-6288` | Go | no | no |
| `caddyserver__caddy-6345` | Go | no | no |
| `facebook__docusaurus-10309` | JavaScript/TypeScript | no | no |
| `facebook__docusaurus-8927` | JavaScript/TypeScript | no | no |
| `facebook__docusaurus-9897` | JavaScript/TypeScript | no | no |
| `fluent__fluentd-3466` | Ruby | no | no |
| `fmtlib__fmt-3158` | C/C++ | no | no |
| `fmtlib__fmt-3272` | C/C++ | no | no |
