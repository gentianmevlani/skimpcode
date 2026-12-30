import type { IslxWorkspaceController } from '../index.js';
import type { KnowledgeCompiler, KnowledgeExample } from '../../../compounding-engine/src/index.js';

export interface StructuralProject {
  host: IslxWorkspaceController;
  conversationId: string;
  turnId: string;
  suites: string[];
}
export interface StructuralOptions {
  projects: StructuralProject[];
  requirement(): string;
  verificationTokens?: number;
  runSuite(request: { cwd: string; command: string; root: string; tree: string }): SuiteResult | Promise<SuiteResult>;
}
export type SuiteResult =
  | { ok: true; code: 0; passed: number; suiteHash: string }
  | { ok: false; code: number; failedTest?: string; counterexample?: unknown };
export interface Stage {
  id: string;
  signature: string;
  generation: number;
  dependencies: string[];
}
export interface Utility {
  verificationTokens: number;
  resolverTokens: number;
  savedTokens: number;
  reuses: number;
  net: number;
}
export interface StructuralFailure {
  ok: false;
  code: string;
  id?: string;
  boundary?: { constraint: string; counterexample: unknown };
}
export declare function proposeKnowledgeRepair(request: {
  project: StructuralProject;
  path: string;
  symbol: string;
  compiler: KnowledgeCompiler;
  id: string;
  checks: KnowledgeExample[];
  runSuite: StructuralOptions['runSuite'];
}): Promise<StructuralFailure | {
  ok: true;
  tier: 'KNOWLEDGE_REPAIR_TESTED';
  id: string;
  path: string;
  symbol: string;
  text: string;
  edit: { start: number; end: number; before: string; after: string };
  evidence: {
    beforeHash: string;
    afterHash: string;
    checksHash: string;
    passed: number;
    baselineFailures: number;
    tree: string;
    proofHash: string;
    suites: { commandHash: string; passed: number; suiteHash: string }[];
  };
}>;
interface Evidence {
  id: string;
  tier: 'STRUCTURAL_TESTED';
  intent: string;
  preconditions: string[];
}
export interface OperationRole {
  stage: string;
  index: number;
  operation: string;
  local: string;
  project: number;
  path: string;
  symbol: string;
}
export interface PropertyEvidence {
  path: string;
  symbol: string;
  seed: number;
  runs: number;
  rejectedPromises: number;
  exercised?: string[];
  project?: number;
  referenceStage?: string;
  candidatesTested?: number;
  behavior?: {
    runs: number;
    depth: number;
    maxDepth: number;
    rejected: number;
    covered: string[];
    probes: number;
  };
}
export interface TemporalRule {
  kind: 'requires_true' | 'paired_attempt';
  port: number;
  trigger: string;
  action: string;
}
export interface ObservedInvariant extends TemporalRule {
  denied?: number | boolean;
  stage: string;
  contract: string;
  support: {
    project: number;
    runs: number;
    positive: number;
    denied: number;
    rejected: number;
    action: number;
    failureBetween: number;
    distinctKeys: number;
    supported: true;
  }[];
}
export interface InvariantReport {
  status: 'VIOLATION' | 'CONSISTENT' | 'INCONCLUSIVE';
  stage: string;
  checked: number;
  runs: number;
  violations: {
    rule: TemporalRule;
    reason: 'MISSING_SUCCESSFUL_CHECK' | 'REPEATED_ACQUISITION' | 'UNMATCHED_ATTEMPT' | 'MISSING_ATTEMPT';
    exit: 'rejected' | 'returned';
    sample: { args: unknown[]; script: string[] };
    events: { port: number; name: string; args: unknown[]; outcome: 'reject' | 'true' | 'false' | 'return' }[];
  }[];
}
export interface RepairPattern {
  stage: string;
  contract: string;
  port: number;
  trigger: string;
  action: string;
  kind: TemporalRule['kind'];
  denied?: number | boolean;
  operation: 'statement';
  slots: { role: string[]; args: string[] }[];
  fragments: string[];
}
export interface RepairEvidence {
  auditId: string;
  symbol: string;
  beforeHash: string;
  afterHash: string;
  differential: { changed: number; unchanged: number; cleanupRejected: number; witnessReplayed: true };
  steps?: { patternId: string; symbol: string; differential: RepairEvidence['differential'] }[];
  suites: { commandHash: string; passed: number; suiteHash: string }[];
}
interface Extraction {
  repairPatterns: RepairPattern[];
  invariants: ObservedInvariant[];
  vocabulary: OperationRole[];
  signature: string;
  savedTokens: number;
  properties: PropertyEvidence[];
  graph: Stage[];
}
interface Proposal {
  core: string;
  sites: { path: string; symbol: string; project: number; rewritten: string }[];
}
type Admission = StructuralFailure | ({ ok: true } & Omit<Evidence, 'preconditions'> & Extraction);
export type CompositionRequest = (
  | { declaration: string; intent?: never }
  | { intent: string; declaration?: never }
) & {
  suiteHash: string;
  runTarget(request: Parameters<StructuralOptions['runSuite']>[0]): TargetResult | Promise<TargetResult>;
};
type TargetResult = SuiteResult & { suiteHash: string };
interface PlanEvidence {
  suiteHash: string;
  controlFailure: string;
  sourceHash: string;
  stages: string[];
  evidence?: { commandHash: string; passed: number; suiteHash: string };
  boundary?: StructuralFailure['boundary'];
}
export interface StructuralLibrary {
  repair(id: string, request: {
    project: StructuralProject;
    auditId: string;
    runSuite: StructuralOptions['runSuite'];
  }): Promise<StructuralFailure | {
    ok: true;
    tier: 'REPAIR_TESTED';
    patternId: string;
    reused: boolean;
    path: string;
    edit: { start: number; end: number; before: string; after: string };
    text: string;
    evidence: RepairEvidence;
  }>;
  audit(id: string, request: { project: StructuralProject; path: string; symbol: string }): Promise<
    StructuralFailure | (InvariantReport & { ok: boolean; code: InvariantReport['status']; auditId: string })
  >;
  compose(request: CompositionRequest): Promise<StructuralFailure | {
    ok: true;
    tier: 'COMPOSITION_TESTED';
    id: string;
    planId: string;
    files: { 'workflow.ts': string; 'islx-protocol.ts': string };
    stages: string[];
    expanded: number;
    inferred?: {
      declaration: string;
      operations: string[];
      stages: string[];
      expanded: number;
      translations: { term: string; operation: string; stage: string }[];
      binding?: { stage: string; position: number; operation: string; unit: string; value: number };
    };
    evidence: NonNullable<PlanEvidence['evidence']>;
  }>;
  admit(request: { intent: string; preconditions: string[]; symbols?: Record<string, string>[] }): Promise<Admission>;
  discover(): Promise<Admission>;
  resolve(id: string, intent: string): Promise<StructuralFailure | ({ ok: true; signature: string } & Omit<Evidence, 'intent'> & Proposal)>;
  recordReuse(id: string, counts: { savedTokens: number; resolverTokens: number }): Utility;
  revoke(id: string, constraint: string, counterexample: unknown): StructuralFailure;
  revokeStage(id: string, stageId: string, constraint: string, counterexample: unknown): StructuralFailure;
  read(id: string): (Evidence & Partial<Extraction & Proposal> & {
    status: 'active' | 'blocked' | 'demoted';
    utility?: Utility;
    plans?: Record<string, PlanEvidence>;
    repairs?: Record<string, { recipe: RepairPattern | { operation: 'sequence'; components: RepairPattern[] }; checks: Record<string, RepairEvidence> }>;
    audits?: Record<string, InvariantReport & { path: string; symbol: string }>;
    boundary?: StructuralFailure['boundary'];
  }) | null;
}
export declare function createStructuralLibrary(options: StructuralOptions): StructuralLibrary;
