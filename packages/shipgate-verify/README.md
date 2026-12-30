# `@shipgate/verify` — Zero-Custody Dual-SMT & WebAssembly Merge Gate

Zero-egress mathematical verification across all 5 ShipGate / SkimpCode horizons:
proves `@requires` / `@ensures` and stateful contracts with **Z3 4.16.0 + cvc5 1.3.4**, runs sub-millisecond Ed25519-signed `.shipgate/packs/*.wasm` Next.js / Stripe / Drizzle hazard guards (`0` ambient host imports), blocks silent rule weakenings unless signed by a macOS Touch ID owner-amendment receipt (`.shipgate/approvals.json`), routes routine turns through 2-try **Verified Compute Arbitrage**, and emits offline-auditable **SOC 2 / PCI-DSS v4.0 / SOX ITGC** compliance proof receipts.

- **30s 1080p 60fps 4-Act Demo Video:** [`shipgate-v1.1.0-4act-demo-60fps.mp4`](https://github.com/gentianmevlani/shipgate-verify/releases/download/v1.1.0/shipgate-v1.1.0-4act-demo-60fps.mp4)
- **Live Self-Verifying Dogfood Compliance Receipt:** [`examples/dogfood-compliance-receipt.json`](./examples/dogfood-compliance-receipt.json)

## 10-Line Zero-Custody GitHub Actions Merge Gate (`.github/workflows/shipgate.yml`)

Runs 100% inside your own GitHub Actions `ubuntu-latest` (`Linux-x86_64`) or macOS `arm64` runner — zero source code ever leaves your repository:

```yaml
name: ShipGate
on: [pull_request]
permissions:
  contents: read
jobs:
  shipgate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: gentianmevlani/shipgate-verify@v1
        with: { base-ref: "origin/${{ github.base_ref }}", head-ref: HEAD }
```

## CLI Usage

```bash
# 1. Initialize .shipgate/trust-root.json + sub-3ms Ed25519-signed .wasm hazard packs
npx @shipgate/verify init

# 2. One-click scan: skip 90% glue code, draft & Dual-SMT-prove critical 5-10% rules, and lock them
npx @shipgate/verify bootstrap --lock

# 3. Run the zero-custody merge gate locally or in CI
npx @shipgate/verify gate --base origin/main --head HEAD

# 4. Cryptographically union two-branch merge conflicts in .shipgate/approvals.json
npx @shipgate/verify resolve-approvals --write

# 5. Audit a regulated compliance receipt offline
npx @shipgate/verify audit-receipt .shipgate/compliance-receipt.json
```

## Free-to-Build, Pay-to-Ship Tiers (Zero Token or Credit Metering)

| Tier | Scope | Included Capabilities |
| --- | --- | --- |
| **Free / Open Source** | Local CLI & Public GitHub Repos | 5-10% critical-path rule bootstrapper (`bootstrap --lock`), sub-3ms signed `.shipgate/packs/*.wasm` Next.js / Stripe / Drizzle hazard guards, Dual-SMT (`Z3` + `cvc5`) `@requires` / `@ensures` prover, and public-repo GitHub Action (`gentianmevlani/shipgate-verify@v1`). |
| **Team & Regulated Gate** | Flat Monthly per Repo or Flat Outcome Tier | Private-repo Zero-Custody CI Merge Gate, macOS SkimpCode Touch ID multi-owner `.shipgate/approvals.json` policy enforcement (bound over `commitTreeHash \|\| specHash \|\| packVersionDigest`), 2-try Verified Compute Arbitrage routing, and automated `shipgate.compliance-receipt.v1` exports (**SOC 2 CC8.1/CC6.1**, **PCI-DSS v4.0 6.3.2/6.4.1**, **SOX ITGC-CHG-01**). |

## The Five Horizons

| Horizon | Module | Capability |
| --- | --- | --- |
| **Horizon 1** | `src/horizon1-stateful.mjs` | Dual-SMT (`Z3` + `cvc5`) webhook/ledger idempotency & auth-to-mutation transition proofs, cross-file TypeScript API & multi-tenant Authority Diff Prover, and headless Chromium multi-viewport UI + Backend co-verification. |
| **Horizon 2** | `src/horizon2-ci-gate.mjs`, `src/wasm-hazard-packs.mjs`, `src/owner-amendments.mjs` | Zero-custody CLI & GitHub Action (`action.yml`), checksum-pinned Linux `x86_64` & macOS `arm64` solver installer, 0-import sub-3ms Ed25519-signed `.shipgate/packs/*.wasm` Next.js / Stripe / Drizzle guards, and macOS Touch ID `.shipgate/approvals.json` receipts. |
| **Horizon 3** | `src/horizon3-arbitrage.mjs` | Verified Compute Arbitrage: routes contracted tasks to fast low-cost models first, feeds Z3 + cvc5 counterexamples for up to 2 tries, and escalates to frontier models only on unresolved counterexamples. |
| **Horizon 4** | `src/horizon4-regulated.mjs` | Tamper-evident Ed25519 Proof & Compliance Receipts (`shipgate.compliance-receipt.v1`) mapped to SOC 2 (`CC8.1`, `CC6.1`), PCI-DSS (`6.3.2`, `6.4.1`), and SOX ITGC (`ITGC-CHG-01`), with standalone offline auditing. |
| **Horizon 5** | `src/horizon5-ceiling.mjs` | Respects formal-methods laws of physics: skips Z3 on CSS/copy/JSX/SDK glue (`classifyCriticalPathScope`) and drafts `@requires` / `@ensures` contracts automatically from `dead-ends.json` bugs and one-click scans (`bootstrapRepoCriticalRules`). |
