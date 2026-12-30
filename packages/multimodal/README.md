# `@islx/multimodal`

Complete 7-stage Perception-to-Execution Lifecycle (`Observe -> Interpret -> Resolve -> Authorize -> Execute -> Witness -> Compound`) for Browser DOM/RGBA surfaces and 3D Spatial Environments.

## Architecture

Both `BrowserEnvironmentAdapter` (in-memory & live DOM/RGBA frames) and `SpatialSceneEnvironmentAdapter` (3D entity transforms & camera projections) normalize into a single `Observation` contract consumed by one intelligence, authorization, witness, and compounding layer:

1. **Observe**: Captures structured DOM/scene state + `islx.media-ref/v1`, `dHash64`, `patchPixelSha256`, 16-bin luminance histogram digest, WCAG contrast, and `structuralStateHash`.
2. **Interpret**: Extracts interactive objects, spatial/DOM bounds, structural/geometric relationships, and action affordances via deterministic scene/DOM interpretation, invoking an optional `vlmInterpretFn` hook only for novel/ambiguous scenes when no compounded capability matches.
3. **Resolve**: Queries `@islx/capability-resolver` to match the goal + affordances to a verified capability or action contract, abstaining fail-closed on low confidence, ambiguity, or modifier/policy-bypass traps.
4. **Authorize**: Enforces `PROTECTED_MULTIMODAL_ORIGINS` (Stripe, PayPal, Adyen, Google/Microsoft/Apple OAuth, Auth0, Okta), cross-origin iframe rejection, hit-test occlusion & clickjacking guards (`opacity`, `pointerEvents`, offscreen/clipped bounds, z-index overlay geometry), untrusted visual signal quarantine, permission scopes, and preconditions.
5. **Execute**: Stages and commits a Boundary `B7` actuation ticket (`B7NonceLedger` replay protection) and dispatches through `EnvironmentAdapter.execute()`.
6. **Witness**: Independently re-observes the post-action environment, verifies visual + structural postcondition deltas (pairing `patchPixelSha256` + `structuralStateHash`, never treating `dHash64` alone as cryptographic proof), emits a signed `islx.b7.visual-actuation-stage/v2` witness receipt, and optionally records the transition into `stateRuntime`.
7. **Compound**: Crystallizes verified novel perception-to-action transitions as reusable capability signatures + verified trigger rules into `@islx/capability-resolver` so future runs resolve in `<1ms` with `0` VLM calls.

## Usage

```js
import {
  BrowserEnvironmentAdapter,
  SpatialSceneEnvironmentAdapter,
  createMultimodalRuntime,
} from '@islx/multimodal';
import { createCapabilityResolver } from '@islx/capability-resolver';

const resolver = createCapabilityResolver();
const runtime = createMultimodalRuntime({ resolver });

const browser = new BrowserEnvironmentAdapter({
  pageUrl: 'https://app.islx.local/orders',
  elements: [
    {
      selector: '#approve-batch',
      tag: 'button',
      label: 'Approve Batch',
      cssBox: { xCssPx: 40, yCssPx: 60, widthCssPx: 140, heightCssPx: 44 },
      affordances: ['click'],
    },
  ],
});

const result = await runtime.runLifecycle({
  adapter: browser,
  goal: 'click approve batch',
});
```

## Verification

```bash
node --test ~/Desktop/islx/packages/multimodal/tests/multimodal.test.mjs
```
