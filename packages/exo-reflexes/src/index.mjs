/**
 * `@islx/exo-reflexes` — Exo Procedural Skills, State-Driven Reflex Runtime &
 * Unified First-Party Capability Ecosystem (`src/index.mjs`).
 */

export {
  BUILTIN_EXO_SKILLS,
  EXO_SKILL_RECEIPT_SCHEMA,
  EXO_SKILL_SCHEMA,
  createExoSkillEngine,
  defineExoSkill,
  toExoCapabilitySignature,
  verifyWorkspaceFacts,
} from './exo-skills.mjs';

export {
  BUILTIN_WORKSPACE_REFLEXES,
  REFLEX_APPROVAL_SCHEMA,
  REFLEX_EXECUTION_SCHEMA,
  REFLEX_RULE_SCHEMA,
  createReflexRuntime,
  defineReflexRule,
} from './reflex-runtime.mjs';

export {
  DEFAULT_PACKAGES_ROOT,
  ECOSYSTEM_INVENTORY_SCHEMA,
  loadFirstPartyEcosystem,
  resolveFirstPartyPackPaths,
} from './ecosystem-hub.mjs';
