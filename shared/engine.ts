// The renderer-facing contract for the Jargonaut engine (Swift `jargonaut engine`) and owner approvals.
import type { Answer, TimelineEvent } from './answers.js';

export type EngineOp =
  | 'state' | 'scope.set' | 'awareness.latest' | 'awareness.refresh' | 'briefing' | 'capabilities'
  | 'tx.list' | 'tx.plan' | 'tx.stage' | 'tx.publish' | 'tx.rollback' | 'tx.recover' | 'tx.discard'
  | 'recovery.list' | 'recovery.restore' | 'scan.run' | 'scan.history' | 'ledger'
  | 'shadow.list' | 'shadow.prepare' | 'shadow.run' | 'shadow.capture' | 'shadow.stage' | 'shadow.publish'
  | 'shadow.rollback' | 'shadow.recover' | 'shadow.discard' | 'shadow.log' | 'cleanup.preview'
  | 'forge.submit' | 'forge.verify' | 'forge.register' | 'forge.run' | 'forge.generation' | 'forge.workspace' | 'ability.run'
  | 'forge.stage' | 'forge.publications' | 'forge.preview' | 'forge.publish' | 'forge.rollback' | 'forge.recover' | 'forge.discard';

/** Operations that change files or durable state. Main asks the owner natively before each one. */
export const APPROVAL_OPS: ReadonlySet<EngineOp> = new Set(['scope.set', 'tx.stage', 'tx.publish', 'tx.rollback', 'tx.discard', 'recovery.restore',
  'shadow.run', 'shadow.stage', 'shadow.publish', 'shadow.rollback', 'shadow.recover', 'shadow.discard', 'forge.register',
  'forge.publish', 'forge.rollback', 'forge.recover', 'forge.discard']);

export interface EngineResult<T = unknown> { readonly ok: boolean; readonly result?: T; readonly error?: string }

export interface TxRecord {
  readonly id: string; readonly ability: 'organize' | 'quarantine' | 'archive'; readonly risk: string;
  readonly phase: 'planned' | 'staging' | 'verified' | 'publishing' | 'published' | 'rollingBack' | 'rolledBack' | 'discarded' | 'review' | 'refused';
  readonly source: string; readonly destination: string; readonly scope: string; readonly binding: string;
  readonly plannedBytes: number; readonly stagedBytes: number | null; readonly stageDigest: string | null;
  readonly stageApproval: string | null; readonly verification: string | null; readonly publicationApproval: string | null;
  readonly rollbackApproval: string | null; readonly note: string | null; readonly updated: string | null;
}

export interface Recommendation {
  readonly id: string; readonly kind: string; readonly subject: string; readonly title: string;
  readonly evidence: readonly string[]; readonly action: string; readonly area: string; readonly stageAbility: string | null;
  readonly inferred: readonly string[]; readonly risks: readonly string[];
  readonly priority: { readonly urgency: string; readonly impact: string; readonly confidence: string; readonly score: number };
}

/** The engine's own record of a forged ability. `invalid` is why it cannot be used right now, if anything. */
export interface AbilityRecord {
  readonly id: string; readonly version: string; readonly title: string; readonly summary: string;
  readonly artifactSha256: string; readonly risk: string; readonly primitives: readonly string[];
  readonly stage: 'discovered' | 'generated' | 'contracted' | 'sandboxed' | 'challenged' | 'verified' | 'authorized' | 'graduated';
  readonly history: readonly { readonly stage: string; readonly at: string; readonly note: string }[];
  readonly verification?: { readonly passed: boolean; readonly decision: string; readonly at: string;
    readonly checks: readonly { readonly id: string; readonly passed: boolean; readonly detail: string }[] };
  readonly authorization?: { readonly authority: string; readonly at: string };
  readonly fixtureSha256?: string; readonly installedPath?: string; readonly invalid?: string;
  readonly parameters?: readonly { readonly name: string; readonly type: 'string' | 'integer' | 'number' | 'boolean';
    readonly description: string; readonly defaultValue?: string }[];
  readonly generation?: { readonly modelCalls: number; readonly elapsedMs: number; readonly generatorMs: number; readonly independence?: string };
}

/** The only write contract the workspace can run in a private staging folder. */
export function canStageAbility(record: { risk?: unknown; primitives?: unknown; fixtureSha256?: unknown }): boolean {
  return record.risk === 'reversible' && Array.isArray(record.primitives) && record.primitives.length === 1
    && record.primitives[0] === 'stage_write' && typeof record.fixtureSha256 === 'string' && record.fixtureSha256.length > 0;
}

/** The engine's log of an artifact's runs. */
export interface AbilityRuns { readonly runs: number; readonly failed: number; readonly totalMs: number; readonly lastAt?: string }
/** One run of a learned ability: what it reported, from inside the sandbox, with no model involved. */
export interface AbilityRunResult {
  readonly id: string; readonly artifactSha256: string; readonly reportSha256: string;
  readonly report: Record<string, unknown>; readonly elapsedMs: number; readonly scope: string; readonly aiCalls: number; readonly at: string;
}

export interface AbilityPublication {
  readonly id: string; readonly abilityTitle: string; readonly artifactSha256: string; readonly workspace: string;
  readonly phase: 'verified' | 'publishing' | 'published' | 'rollingBack' | 'rolledBack' | 'discarded' | 'review';
  readonly stageDigest: string; readonly verification: string; readonly note: string | null;
  readonly changes: readonly { readonly path: string; readonly kind: 'directory' | 'added' | 'modified' }[];
  readonly report?: Record<string, unknown>; readonly elapsedMs: number; readonly aiCalls: number;
}

/** What came of one request to create an ability. `record` is present once the engine has the candidate. */
export interface ForgeOutcome {
  readonly ok: boolean; readonly status: string; readonly reason?: string;
  readonly independence?: string;
  readonly calls?: readonly { readonly role: string; readonly runtime: string; readonly model: string | null; readonly ms: number }[];
  readonly record?: AbilityRecord;
}

export interface JargonautBridge {
  /** Create an ability from a sentence. `sameVendor` lets one vendor write both the ability and its test. */
  forge(request: string, sameVendor: boolean): Promise<ForgeOutcome>;
  engine<T = unknown>(op: EngineOp, args?: Record<string, unknown>): Promise<EngineResult<T>>;
  pick(kind: 'file' | 'folder', title: string): Promise<string | null>;
  reveal(path: string): Promise<void>;
  answers(): Promise<Answer[]>;
  timeline(): Promise<{ events: TimelineEvent[]; problems: string[] }>;
  resumeSession(provider: 'claude' | 'codex', id: string, cwd: string | null): Promise<{ ok: boolean; message: string }>;
}

declare global { interface Window { jargonaut?: JargonautBridge } }
