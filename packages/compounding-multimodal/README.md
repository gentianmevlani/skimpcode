# Multimodal compounding intelligence

This private workspace package feeds measurements from images and audio into SkimpCode computational graphs. Its first application is visual QA. A DOM hit test locates a control, an independent RGBA capture measures its pixels, and a compiled Wasm adapter converts its CSS width into physical pixels. The signed execution receipt keeps the observation’s assurance level when a verified kernel consumes it.

## Run

Run the package tests from the repository root with dependencies, Z3 and cvc5 installed.

```sh
npm --prefix packages/compounding-multimodal test
```

Run the offline browser example with Node 22 and an installed Chrome browser. Set `ISLX_CHROMIUM_EXECUTABLE` to use another local Chromium executable.

```sh
node --experimental-strip-types packages/compounding-multimodal/examples/browser-qa.mjs
```

## Evidence boundaries

| Component | What it checks |
| --- | --- |
| `MediaArena` | Copies RGBA8 or little-endian PCM16 into host memory. References bind content, format and metadata. Crops have an exact SHA-256 and a perceptual hash. |
| `verifyVisualLayout` | Z3 and cvc5 check containment, separation and a specified luminance-pair threshold for the supplied measurements. The browser extractor separately reports the brightest-to-darkest ratio in a crop. |
| `stageVisualWitness` | Rechecks a trusted host’s capture once. Target identity, page, box, device scale and exact patch must match. Desktop actuation and owner approval belong to the host. |
| `verifyTimelinePartition` | Checks ordered segments for gaps, overlaps and total duration in flicks. Frame/sample conversions reject drift and overflow. PCM metrics measure sample peak, RMS and silence. LUFS and true-peak ports accept readings from a separate meter. |
| `signPublicationWitness` | An independent approver can sign the number of checked and passing targets at a specified visibility. Raw media stays workspace-local. |

## Composing observations

A perceptual binding maps graph root names to typed fields, for example `{ width: 'cssWidthMilli', scale: 'dprMilli' }`. The workflow checks the source and destination types, binds concrete values to the graph proof and records the source digest, field mapping, output digest and weakest assurance tier. Verify the receipt against the host’s pinned public key when consuming it outside the process. Perceptual data can feed read-only computation. It carries no authority to perform effects.

Tier 1 covers dual-SMT symbolic graphs. Tier 2 covers agreement between host-provided independent sensors. Tier 3 wraps a trusted local inference function. Tier 4 denotes unverified synthesis and blocks autonomous execution. An invalid graph or a failed observation produces a refusal.

Tier 3 takes a byte input, weights, preprocessor and a calibration profile. Before invocation it checks the pinned SHA-256 of each artifact and matches the profile’s weights, preprocessor and threshold. The host supplies the runtime and establishes calibration on held-out data. Output sorts, confidence threshold and declared invariants are checked on every invocation. The tests exercise this contract with a fixture callback. A production model and longitudinal cost or accuracy benchmark are later work.
