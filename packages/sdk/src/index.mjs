/**
 * `@islx/sdk` — Stable Production Developer SDK (`apiVersion: '1.0.0'`).
 *
 * Unified entrypoint for integrating SkimpCode capability resolution, contract-gated
 * incremental state, Ed25519 authority containment, 7-stage multimodal witness,
 * and autonomous compounding without coupling to internal research plumbing.
 */

export {
  CAPITAL_PASSPORT_SCHEMA,
  buildCapitalPassport,
  formatCapitalPassportMarkdown,
  signCapitalPassport,
  verifyCapitalPassport,
  writeWorkspaceCapitalPassport,
} from './capital-passport.mjs';

export {
  COMMONS_CAPABILITY_SCHEMA,
  COMPOUNDING_EVENT_SCHEMA,
  COMPOUNDING_SCORECARD_SCHEMA,
  CompoundingTelemetryLedger,
  DEFAULT_ENVELOPE_TTL_MS,
  DEFAULT_TELEMETRY_ENDPOINT,
  KEY_ROTATION_CERT_SCHEMA,
  MAX_CLOCK_SKEW_MS,
  MAX_COMMONS_ENVELOPE_BYTES,
  MAX_SCORECARD_BUNDLE_BYTES,
  classifyWorkspaceOrigin,
  computeCompoundingScorecard,
  createKeyRotationCertificate,
  extractCapabilityNamespace,
  hasVerifiedStepAssurance,
  isAutoDiscoveryEnabled,
  isExperimentalCommonsEnabled,
  isExternalTelemetryEnabled,
  isTelemetryOptedOut,
  readTelemetryOptInConfig,
  resolveTelemetryEndpoint,
  scanCapabilityCodeSafety,
  scanCommonsHygiene,
  signCommonsCapabilityPackage,
  signCompoundingScorecard,
  validateCommonsSpecification,
  validateScorecardInvariants,
  verifyAndInstallCommonsCapability,
  verifyCommonsCapabilityPackage,
  verifyCompoundingScorecard,
  verifyKeyRotationCertificate,
  writeTelemetryOptInConfig,
} from './compounding-telemetry.mjs';

export {
  EXECUTION_RECEIPT_SCHEMA,
  ISLX_SDK_API_VERSION,
  MAX_STORED_OUTPUT_CHARS,
  boundedOutput,
  boundedOutputAsync,
  canonicalJson,
  digestExecution,
  digestJson,
  normalizeSigningKeyPair,
  sha256Hex,
  signExecutionReceipt,
  verifyExecutionReceipt,
  verifyExecutionResult,
} from './receipt.mjs';

export {
  ISLX,
  IslxRuntime,
  createIslxRuntime,
} from './runtime.mjs';

export {
  SIBLING_ENTRYPOINTS,
  loadAndBindSubsystems,
} from './sibling-loader.mjs';

export { getRuntimeIdentity } from './runtime-identity.mjs';
