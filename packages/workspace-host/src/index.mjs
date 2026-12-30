/**
 * `@islx/workspace-host` — Flagship SkimpCode Unified Workspace Host Controller & Runtime Primitives.
 */

export {
  IslxWorkspaceController,
  createWorkspaceHost,
} from './controller.mjs';

export {
  WorkspaceEconomicsLedger,
} from './economics.mjs';

export {
  ALLOWED_LIFECYCLE_TRANSITIONS,
  ASSURANCE_CLASSES,
  EXECUTION_PATHS,
  LEGACY_BRIDGE_MIGRATION_MANIFEST,
  REQUEST_LIFECYCLE_STATES,
  RequestLifecycleTracker,
  WORKSPACE_BRIDGE_SCHEMA,
  WORKSPACE_COMMAND_TYPES,
  WORKSPACE_CONTRACT_VERSION,
  mapInternalAssuranceToClass,
  validateWorkspaceCommand,
} from './contracts.mjs';

export {
  WORKSPACE_STREAM_EVENT_TYPES,
  WorkspaceEventStream,
  WorkspaceStreamReceiver,
} from './event-stream.mjs';

export {
  MODEL_TIERS,
  calculateMeteredInferenceUsd,
  classifyTaskRoute,
  extractStructuredIntentContext,
  routeUnifiedExecution,
} from './router.mjs';

export {
  FLOW_MODES,
  FlowAuthorityCoordinator,
  inspectUntrustedContentForInjection,
  resolveContainedWorkspacePath,
} from './flow-authority.mjs';

export {
  ROLLBACK_RECEIPT_SCHEMA,
  TransactionalRecoveryEngine,
  attemptThreeWayReverseMerge,
  computeStructuredFileDiff,
} from './transactional-recovery.mjs';

export {
  CompoundingFlywheelEngine,
} from './compounding-flywheel.mjs';

export {
  PROVIDER_PROFILES,
  PersistentSessionManager,
  WorkspaceMutationCoordinator,
  runIncrementalStaticCheckOnFiles,
} from './session-manager.mjs';

export {
  applyWorkspaceEdits, closeWorkspace, createEditPrecheck, findWorkspaceCallers, parseWorkspacePatch,
  precheckWorkspaceEdits, readEditText, warmWorkspace,
} from './edit-precheck.mjs';
