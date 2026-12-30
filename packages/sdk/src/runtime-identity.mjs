import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = fileURLToPath(new URL('../../../', import.meta.url));
const schema = 'islx.runtime-identity.v1';
const engineFiles = [
  'core/index.mjs',
  'core/graph.mjs',
  'kernel/index.mjs',
  'prover-smt/index.mjs',
  'prover-smt/ir-obligations.mjs',
  'sdk/src/runtime.mjs',
  'sdk/src/sibling-loader.mjs',
  'sdk/src/workspace-registry.mjs',
  'capability-resolver/src/resolver.mjs',
  'state-runtime/src/runtime.mjs',
  'authority/src/index.mjs',
  'authority/src/durable-ledger.mjs',
  'compounding-engine/src/internal/capability-evolution.mjs',
  'compounding-engine/src/internal/private-registry.mjs',
];

function fingerprint(root, files) {
  const hash = createHash('sha256');
  for (const path of files) {
    const content = readFileSync(resolve(root, 'packages', path));
    hash.update(JSON.stringify([path, createHash('sha256').update(content).digest('hex')]));
  }
  return hash.digest('hex');
}

export function getRuntimeIdentity(root = defaultRoot) {
  try {
    const engineSha256 = fingerprint(root, engineFiles);
    const mcpSchemaSha256 = fingerprint(root, ['islx-mcp/src/server.mjs', 'islx-mcp/src/tools.mjs']);
    const sdk = JSON.parse(readFileSync(resolve(root, 'packages/sdk/package.json'), 'utf8'));
    const mcp = JSON.parse(readFileSync(resolve(root, 'packages/islx-mcp/package.json'), 'utf8'));
    return {
      schema,
      compatible: true,
      distributionIdentity: `sha256:${fingerprint(root, [...engineFiles, 'islx-mcp/src/server.mjs', 'islx-mcp/src/tools.mjs'])}`,
      engineSha256,
      sdkVersion: sdk.version,
      mcpVersion: mcp.version,
      mcpSchemaSha256,
      mcpProtocols: ['2025-03-26', '2024-11-05'],
    };
  } catch (error) {
    return { schema, compatible: false, code: 'RUNTIME_COMPONENT_UNAVAILABLE', reason: error.code || 'INVALID_COMPONENT' };
  }
}
