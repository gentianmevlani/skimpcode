# `@islx/ability-pack-3d-studio`

Meridian-Grade 3D Landing, WebGL/Three.js, PlayCanvas SOGS Gaussian-Splat, Anti-Slop Visual Engineering, Performance Budgeting, and Multimodal B7 Visual Witness Ability Pack for SkimpCode (`islx.ability-pack/v1`).

## Capabilities

1. **`studio3d.blueprint`** (`deterministic`, `read_only`)
   Compiles a product/domain brief into a Meridian-Grade 3D Landing Blueprint & Design Token Specification (asymmetric editorial grid, calibrated dark/light tokens banning generic AI purple-blue gradients, Three.js + PlayCanvas SOGS camera rig with damped pointer parallax, Lenis/GSAP scroll-storytelling chapters, `islx.sir/v1` spatial entity slots, Retina DPR <= 2 cap, and `prefers-reduced-motion` contract).
2. **`studio3d.scaffold_landing`** (`deterministic`, `propose_only`, depends on `studio3d.blueprint`)
   Generates a self-contained landing bundle (`index.html`, `styles.css`, `scene-runtime.mjs`, `sir-manifest.json`) with Three.js lighting, damped pointer parallax, passive rAF-scheduled scroll progression, explicit GPU `.dispose()` & `ResizeObserver` cleanup, `prefers-reduced-motion` fallback, non-blocking canvas layering (`pointer-events: none`), and live SkimpCode contract hooks.
3. **`studio3d.audit_anti_slop`** (`deterministic`, `read_only`)
   Evaluates 13 concrete static HTML/CSS/JS quality & anti-slop checks: cliché AI gradients, cliché LLM copy, missing Retina DPR clamp, GPU memory leaks (missing `.dispose()` / `ResizeObserver`), unthrottled scroll handlers, CTA pointer-event traps, missing `prefers-reduced-motion`, typography/contrast defects, and accessible landmarks.
4. **`studio3d.perf_budget`** (`deterministic`, `read_only`)
   Evaluates 3D scene & SOGS splat budgets (triangles, splats, `<= 80 MB` SOGS stream ceiling, draw calls, texture VRAM MB, shader passes, `60 FPS` / `16.67ms` frame budget) with typed unit invariants.
5. **`studio3d.visual_witness`** (`deterministic`, `read_only`)
   Integrates directly with `@islx/multimodal` (`BrowserEnvironmentAdapter` + `SpatialSceneEnvironmentAdapter`) to verify non-blank WebGL frame luminance variance, WCAG CTA contrast (`>= 4.5:1`), interactive CTA hit-test reachability without canvas z-index occlusion, and emits a signed `islx.b7.visual-actuation-stage/v2` witness receipt.
6. **`studio3d.ship_gate`** (`deterministic`, `propose_only`, topological DAG)
   Aggregates `studio3d.blueprint`, `studio3d.audit_anti_slop`, `studio3d.perf_budget`, and `studio3d.visual_witness` into a sealed `MERIDIAN_READY` or `BLOCKED_SLOP_OR_BUDGET` release receipt.

## Usage

```js
import { SkimpCode } from '../sdk/src/index.mjs';
import { registerStudio3dPack } from '@islx/ability-pack-3d-studio';

const runtime = await ISLX.create({ authority: { scope: 'propose_only' } });
registerStudio3dPack(runtime);

const result = await runtime.execute({
  capabilityId: 'studio3d.ship_gate',
  inputs: { brief: { productName: 'Meridian Treasury', domain: 'meridian.islx.dev' } },
  authority: { scope: 'propose_only' },
});
```

## Verification

```sh
node --test packages/ability-pack-3d-studio/tests/studio-3d-pack.test.mjs
```
