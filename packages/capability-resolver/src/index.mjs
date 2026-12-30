export {
  BENIGN_FRAMING_TOKENS,
  CAPABILITY_SIGNATURE_SCHEMA,
  MODE_WORD_VALUES,
  PERMISSION_SCOPE_RANK,
  VALID_CAPABILITY_STATUSES,
  VALID_EXECUTION_MODES,
  canonicalJson,
  defineCapabilitySignature,
  importAbilityPackManifest,
  importSemanticCapabilityBundle,
  normalizePortDescriptor,
  portNameWords,
  portValueWords,
  sha256Hex,
  stemToken,
  tokenizeSemanticText,
} from './signature.mjs';

export {
  INVALIDATION_AXES,
  compareSemVer,
  evaluateCapabilityFreshness,
  parseSemVer,
  satisfiesSemVerRange,
  selectBestCapabilityVersion,
} from './versioning.mjs';

export {
  CONDITIONAL_MODIFIER_STEMS,
  COUNTERFACTUAL_AND_MODIFIER_PHRASES,
  DISJUNCTIVE_OR_AMBIGUOUS_PATTERNS,
  InvertedCapabilityIndex,
  PRIVILEGED_ESCALATION_PHRASES,
  canonicalUnit,
  evaluateSignatureCompatibility,
  inspectIntentSafetyAndAmbiguity,
} from './contrastive-matcher.mjs';

export {
  buildDependencyExecutionPlan,
  findVerifiedAdapterBridge,
} from './dependency-planner.mjs';

export {
  CapabilityResolutionEngine,
  RESOLUTION_RECEIPT_SCHEMA,
  createCapabilityResolver,
} from './resolver.mjs';

export {
  deparameterizeText,
  detectRuleConstantConflict,
  groupRuleConstantsByFamily,
  knownQuantityUnit,
  normalizeQuantityUnit,
} from './deparameterize.mjs';

export {
  bindParametersToSignature,
  checkInstitutionalRuleFreshness,
  evaluatePreconditionClause,
  validateExecutionEligibility,
} from './eligibility-validator.mjs';
