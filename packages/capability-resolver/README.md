# `@islx/capability-resolver`

Dedicated Capability Resolution Engine for SkimpCode.

## Core Capabilities

- **Structured Semantic Signatures (`islx.capability-signature/v1`)**: Normalizes atomic verified `.wasm` kernels, `islx.ability-pack/v1` abilities, verified semantic adapters, and composite graphs with typed inputs/outputs (`sort`, `dimension`, `unit`, `accountingBasis`, `roundingMode`, numeric bounds), preconditions/postconditions, permission scopes, and 6-axis environmental bindings.
- **Sub-Millisecond Inverted Multi-Facet Retrieval**: Dynamic IDF-weighted postings index scaling cleanly to `1,000–10,000+` registered capabilities without supplied capability IDs.
- **Contrastive Matching & Calibrated Abstention**: Penalizes unexplained sibling-competitor stems, blocks counterfactual/modifier traps and unauthorized escalations, and fails closed (`ABSTAIN`) with diagnostic codes when confidence or contrastive margin over the runner-up is insufficient.
- **Dependency DAG & Verified Semantic Adapter Planning**: Computes topological parallel execution waves, transitive permission scopes, and verified 1–2 hop unit/basis adapter chains (`Post_u => Pre_v`).
- **SemVer & 6-Axis Invalidation**: Selects the highest fresh, non-revoked SemVer version matching a range and returns `INVALIDATED_RESYNTHESIZE` (never silent stale execution) when workspace contracts or requirements shift.
- **Governed Autonomous Rule Learning**: Promotes Ed25519-signed routing aliases only when scope-safe, collision-free, and `0`-false-execution verified against negative regression probes.

## Quickstart

```js
import { createCapabilityResolver } from '@islx/capability-resolver';

const resolver = createCapabilityResolver();
resolver.register({
  capabilityId: 'logistics/calc-net-shortage',
  namespace: '@islx/logistics',
  version: '1.2.0',
  executionMode: 'deterministic',
  permissionScope: 'pure',
  title: 'Calculate Net Inventory Shortage',
  actionVerbs: ['calculate', 'compute'],
  domainFacets: ['inventory', 'shortage', 'allocation'],
  entityTargets: ['net-shortage', 'safety-stock', 'demand'],
  typedInputs: [
    { name: 'demandUnits', sort: 'Int', dimension: 'inventory_qty', unit: 'units', min: 0, required: true },
  ],
  typedOutputs: [
    { name: 'shortageUnits', sort: 'Int', dimension: 'inventory_qty', unit: 'units' },
  ],
});

const result = resolver.resolve({
  intent: 'Compute net inventory shortage from demand and safety stock',
  inputs: { demandUnits: { value: 250, dimension: 'inventory_qty', unit: 'units' } },
  authority: { scope: 'read_only' },
});
```
