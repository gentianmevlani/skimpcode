/**
 * `@islx/multimodal` — Complete 7-Stage Perception-to-Execution Lifecycle
 * (`Observe -> Interpret -> Resolve -> Authorize -> Execute -> Witness -> Compound`).
 */

export {
  MULTIMODAL_LIFECYCLE_STAGES,
  createMultimodalRuntime,
} from './lifecycle.mjs';

export {
  BrowserEnvironmentAdapter,
  SpatialSceneEnvironmentAdapter,
  normalizeAndEnrichObservation,
} from './adapters.mjs';

export { interpretObservation } from './interpreter.mjs';

export {
  authorizeMultimodalActuation,
  matchProtectedOrigin,
} from './authorizer.mjs';

export {
  emitPostActionWitness,
  verifyWitnessReceipt,
} from './witness.mjs';

export {
  B7NonceLedger,
  MEDIA_REF_SCHEMA,
  MediaArena,
  PROTECTED_MULTIMODAL_ORIGINS,
  VISUAL_WITNESS_DOMAIN,
  VISUAL_WITNESS_STAGE_SCHEMA,
} from './internal/browser-witness-runtime.mjs';
