# `@islx/authority`

Consolidated SkimpCode authority boundaries, containment, and execution guards with zero external npm dependencies (Node.js `>=20.20.2` stdlib only).

## Modules & Capabilities

1. **Durable Append-Only Security Ledger (`src/durable-ledger.mjs`)**
   - Hash-chained (`prevHash -> entryHash`) JSONL store flushed via `fsyncSync` (`0o600`).
   - Ed25519 single-use approval grants (`issueApprovalGrant`, `verifyAndConsumeGrant`) enforcing trusted issuer keys, revocation checks, TTL expiration, replay nonce rejection across restarts, and scope/capability/target bindings.
   - Persistent key, pack, ability, and capability revocations (`revokeCapabilityOrKey`, `isRevoked`).
   - Fail-closed integrity verification (`verifyLedgerIntegrity`) on tampered, truncated, or malformed log lines.

2. **Process Sandbox Runner (`src/sandbox-runner.mjs`)**
   - Executes untrusted deterministic / Ability Pack modules in a child `node` process using `--permission` / `--experimental-permission` (`--allow-fs-read` scoped strictly to approved paths, with writes, `child_process`, `worker_threads`, and native addons denied).
   - Adds macOS `sandbox-exec` (Seatbelt) kernel confinement when available (denying network egress, filesystem writes, process forks, and `.env*` / `~/.ssh` / `~/.aws` / `~/.gnupg` reads).
   - Strips parent `process.env` secrets and enforces hard `timeoutMs` and `maxOutputBytes` limits.

3. **TOCTOU-Free Pinned-IP HTTP Egress (`src/pinned-egress.mjs`)**
   - Validates schemes, `allowedDomains`, hostnames, and resolves DNS once per hop.
   - Rejects loopback, RFC 1918, link-local, CGNAT, cloud metadata (`169.254.169.254`), unique-local (`fc00::/7`), link-local (`fe80::/10`), and IPv4-mapped (`::ffff:127.0.0.1`) addresses.
   - Pins the validated IP in `http.request` / `https.request` custom `lookup` so DNS rebinding is impossible, and re-validates every 3xx redirect fail-closed.

4. **6-Axis Sentinel & Volition Test Guard (`src/sentinel-volition.mjs`)**
   - Computes and verifies 6-axis workspace bindings: `contractSha256`, `requirementSha256`, `authorityScopeHash`, `dependencySliceHash`, `envSchemaHash`, and `leaseExpiresAtMs`.
   - Enforces workspace root containment (including symlink escape checks) and blocks/quarantines agent edits to `*.test.*`, `tests/**`, `FROZEN-*`, `.env*`, and `permissions.json`.

## Usage

```js
import { createAuthorityEngine } from '@islx/authority';

const authority = createAuthorityEngine({
  ledgerDir: '/tmp/islx-authority',
  workspaceRoot: process.cwd(),
  allowedDomains: ['api.example.com'],
});

const grant = authority.issueApprovalGrant({
  capabilityId: 'billing.refund',
  scope: 'approval_gated',
  ttlMs: 60_000,
});

const verified = authority.verifyAndConsumeGrant(grant, {
  capabilityId: 'billing.refund',
  requiredScope: 'approval_gated',
});
```

## Testing

```bash
node --test tests/authority.test.mjs
```
