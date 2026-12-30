/**
 * ExoSkills the workspace host can run (`workspace.runExoSkill`).
 * Source of truth: packages/exo-reflexes/src/exo-skills.mjs — keep ids in step.
 */
export interface ExoSkillEntry {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly icon: string;
  readonly summary: string;
}

export const EXO_SKILLS: readonly ExoSkillEntry[] = [
  {
    id: 'exo.repo_deep_assurance',
    title: 'Deep repository assurance',
    category: 'Engineering',
    icon: 'checkcircle',
    summary: 'Code graph, routes, security scan and release readiness for the open project.',
  },
  {
    id: 'exo.meridian_3d_landing_ship',
    title: 'Meridian 3D landing',
    category: 'Builder',
    icon: 'layout',
    summary: 'Blueprint, scaffold, anti-slop audit, perf budget, visual witness and ship gate.',
  },
  {
    id: 'exo.portfolio_growth_intelligence',
    title: 'Growth intelligence',
    category: 'Growth',
    icon: 'observatory',
    summary: 'Growth audit, search analysis, claims verification and ranked opportunities.',
  },
  {
    id: 'exo.crystallize_verified_hotpath',
    title: 'Crystallize hot path',
    category: 'Capital',
    icon: 'capital',
    summary: 'Lowers a pure JS hot path, verifies it with Dual-SMT + Wasm and binds it into the resolver.',
  },
  {
    id: 'exo.drift_recovery_and_resynthesize',
    title: 'Drift recovery',
    category: 'Governance',
    icon: 'refresh',
    summary: 'Detects Sentinel invalidation, isolates stale capabilities and queues re-synthesis.',
  },
  {
    id: 'exo.witnessed_ui_verification',
    title: 'Witnessed UI verification',
    category: 'Browser',
    icon: 'eye',
    summary: 'Seven-stage perception-to-witness check that records a witnessed state transition.',
  },
  {
    id: 'exo.rea_swarm_crystallize',
    title: 'REA Swarm cleanroom crystallizer',
    category: 'Engineering',
    icon: 'spark',
    summary: 'Dissects binaries and polyglot modules into proven .islx contracts, compiles to Rust/TS/Python/Wasm and crystallizes into the Knowledge Library.',
  },
];
