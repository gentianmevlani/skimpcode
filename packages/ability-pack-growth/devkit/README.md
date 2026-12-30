# SkimpCode Ability Pack Developer Kit (V1 Minimal)

This directory contains the minimal developer kit for authoring, validating, packaging, installing, upgrading, rolling back, inspecting, and revoking `islx.ability-pack/v1` packs using the existing CLI (`packages/ability-pack-growth/bin/growth-pack.mjs`) without duplicate infrastructure.

## Included Assets

- **Canonical JSON Schema**: [`ability-pack.v1.schema.json`](./ability-pack.v1.schema.json)
- **Reference Pack**: `packages/ability-pack-growth/` ([`manifest.json`](../manifest.json))
- **Contract Template**: [`pack.template.isl`](./pack.template.isl)
- **Validator & Receipt / Security Primitives**: [`../src/pack-schema.mjs`](../src/pack-schema.mjs), [`../src/security.mjs`](../src/security.mjs)
- **Test Harness & Adversarial Suite**: [`../tests/growth-pack.test.mjs`](../tests/growth-pack.test.mjs), [`../tests/enforcement-and-security.test.mjs`](../tests/enforcement-and-security.test.mjs)

## Lifecycle CLI Commands

All commands run via `node packages/ability-pack-growth/bin/growth-pack.mjs <command>` (or `islx-growth <command>`):

```bash
# 1. Scaffold a new minimal Ability Pack from the V1 template
node packages/ability-pack-growth/bin/growth-pack.mjs init --dir /tmp/my-pack --id my-pack --namespace @acme/my-pack

# 2. Validate manifest + .isl contract digest
node packages/ability-pack-growth/bin/growth-pack.mjs validate --manifest packages/ability-pack-growth/manifest.json

# 3. Inspect declared permissions, approval gates, and token budgets
node packages/ability-pack-growth/bin/growth-pack.mjs permissions --manifest packages/ability-pack-growth/manifest.json

# 4. Run pack unit & adversarial test suites
node packages/ability-pack-growth/bin/growth-pack.mjs test

# 5. Package into a tamper-evident bundle with per-file SHA-256 lock + optional Ed25519 signature
node packages/ability-pack-growth/bin/growth-pack.mjs package --pack-dir packages/ability-pack-growth --out /tmp/growth-pack-bundle.json

# 6. Install into an isolated versioned pack root (verifies digests before switching current pointer)
node packages/ability-pack-growth/bin/growth-pack.mjs install --bundle /tmp/growth-pack-bundle.json --root /tmp/islx-packs

# 7. Inspect an installed pack or verify an execution receipt
node packages/ability-pack-growth/bin/growth-pack.mjs inspect --root /tmp/islx-packs --pack-id growth-intelligence
node packages/ability-pack-growth/bin/growth-pack.mjs inspect-receipt --file artifacts/growth-sprint1-report.json

# 8. Upgrade & Rollback (installs vNext alongside vPrev; rollback flips current pointer atomically)
node packages/ability-pack-growth/bin/growth-pack.mjs rollback --root /tmp/islx-packs --pack-id growth-intelligence --to 1.0.0

# 9. Revoke a pack or ability locally
node packages/ability-pack-growth/bin/growth-pack.mjs revoke --root /tmp/islx-packs --pack-id growth-intelligence --reason "security-advisory"
```

## Integration with Existing `bin/islx.mjs`

Rather than building a parallel CLI binary, future consolidation routes `islx pack <subcommand>` in `bin/islx.mjs` directly to the shared handlers exported from `@ship-gate/ability-pack-growth`.
