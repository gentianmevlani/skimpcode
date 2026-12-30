import type { IntentOperation } from '../../contracts/src/canvas/intent-operation.js';
import type { PointingResolution } from './grounding.js';
import type { IntentEffect, PresentationPreview, TablePatch } from '../../isl-core/src/native/index.js';

export type { IntentEffect, PresentationPreview, TablePatch };

/** Typed metadata only: paths and executable code never come from the renderer. */
export interface IntentTransactionTarget {
  readonly id: string;
  readonly islRef: string;
  readonly label: string;
  readonly sourceRevision: string;
  readonly documentId: string;
  readonly nodeId: number;
}

/**
 * The standardized change request a transaction answers, when the caller knows it.
 *
 * Measurement metadata only: it names the task for Time and Cost to Verified Change, so two arms
 * of a comparison can be held to the same task set. It grants nothing and changes no patch, and
 * the transaction authority refuses it when it is malformed. Absent, the transaction id stands in.
 */
const TASK_ID = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/;

export function validTaskId(value: unknown): value is string {
  return typeof value === 'string' && TASK_ID.test(value);
}

export type IntentTransactionRequest =
  | { readonly project: string; readonly action: 'read' }
  | { readonly project: string; readonly action: 'propose'; readonly target: IntentTransactionTarget; readonly label: string; readonly evidence: PointingResolution; readonly taskId?: string }
  | { readonly project: string; readonly action: 'apply' | 'cancel' | 'undo'; readonly transactionId: string }
  /** Data-connected table: one semantic patch (move / add_field / bind_event) per proposal. */
  | { readonly project: string; readonly action: 'propose-table'; readonly target: IntentTransactionTarget; readonly patch: TablePatch; readonly evidence: PointingResolution; readonly taskId?: string }
  /** Keep the project's live-sculpt draft: main reads the draft itself; the renderer names only the project. */
  | { readonly project: string; readonly action: 'propose-sculpt'; readonly taskId?: string };

/**
 * A reviewed table patch. `effects` are derived from the exact source diff (never
 * from the request) and re-derived at Apply/Undo. 'presentation' needs no grant
 * and gets an optimistic preview; 'gated' (schema/workflow) effects change nothing
 * until Volition authorizes them, then compile.
 */
export interface TableTransaction {
  readonly id: string;
  readonly kind: 'table';
  readonly status: 'proposed' | 'applied' | 'cancelled' | 'undone';
  readonly patch: TablePatch;
  readonly target: IntentTransactionTarget;
  readonly lane: 'presentation' | 'gated';
  /** Apply-phase effects; each id = effectIdFor(transaction id, 'apply', effect). */
  readonly effects: readonly IntentEffect[];
  /** Undo-phase effects (the reverse diff), present once applied; ids use phase 'undo'. */
  readonly undoEffects?: readonly IntentEffect[];
  readonly preview: PresentationPreview | null;
  readonly baseRevision: string;
  readonly resultRevision?: string;
  readonly evidence: PointingResolution;
  readonly createdAt: string;
}

/** One sculpt edit a keep carries, for review: what changed and on which field. */
export interface SculptKeepEdit { readonly kind: string; readonly field: string }

/**
 * Keeping a live-sculpt draft: the whole draft diff against the accepted source,
 * reviewed as one change. Effects are derived from that exact diff in main and
 * re-derived at Apply/Undo, with the same lanes and gate as a table change.
 */
export interface SculptTransaction {
  readonly id: string;
  readonly kind: 'sculpt';
  readonly status: 'proposed' | 'applied' | 'cancelled' | 'undone';
  readonly edits: readonly SculptKeepEdit[];
  readonly lane: 'presentation' | 'gated';
  readonly effects: readonly IntentEffect[];
  readonly undoEffects?: readonly IntentEffect[];
  readonly baseRevision: string;
  readonly resultRevision?: string;
  readonly createdAt: string;
}

export interface TableTransactionOutcome {
  readonly table: TableTransaction | null;
  readonly tables: readonly TableTransaction[];
  readonly sculpt?: SculptTransaction | null;
  readonly sculpts?: readonly SculptTransaction[];
  /** The Volition decision for this Apply/Undo, when one was requested. */
  readonly authorization?: { readonly status: string; readonly code: string };
  /** Incremental compile after an authorized change (paths relative to the compile dir). */
  readonly compiled?: { readonly affected: readonly string[]; readonly written: readonly string[]; readonly deleted: readonly string[] };
}

export interface IntentTransaction {
  readonly id: string;
  readonly status: 'proposed' | 'applied' | 'cancelled' | 'undone';
  readonly operation: IntentOperation;
  readonly target: IntentTransactionTarget;
  readonly beforeLabel: string;
  readonly afterLabel: string;
  readonly baseRevision: string;
  readonly resultRevision?: string;
  readonly evidence: PointingResolution;
  readonly createdAt: string;
}

export type IntentTransactionResult =
  | { readonly ok: true; readonly backend: 'native'; readonly sourceRevision: string; readonly transaction: IntentTransaction | null; readonly transactions: readonly IntentTransaction[]; readonly needsBuild: boolean; readonly preview?: { readonly applied: boolean; readonly reason?: string } } & Partial<TableTransactionOutcome>
  | { readonly ok: false; readonly code: string; readonly message: string };

/** Presentation capabilities (no grant); every other effect kind is gated by Volition. */
export const PRESENTATION_EFFECT_KINDS: ReadonlySet<string> = new Set(['isl.component.move', 'isl.component.layout', 'design.surface', 'isl.form-field.label', 'isl.form-field.update', 'isl.component.add', 'isl.component.remove', 'isl.screen.navigation']);
export const isGatedEffect = (effect: Pick<IntentEffect, 'capabilityId'>): boolean => !PRESENTATION_EFFECT_KINDS.has(effect.capabilityId);

/** IPC channel for the review card's explicit "Authorize schema/workflow change" gesture (main handler: Volition MCP). */
export const AUTHORIZE_EFFECTS_CHANNEL = 'intent:authorize-effects';
export interface AuthorizeEffectsRequest {
  readonly transactionId: string;
  /** Exactly the pending phase's gated effect ids, in derived order. */
  readonly effectIds: readonly string[];
}

/** The gated effects awaiting authorization for a table or sculpt transaction: Apply when proposed, Undo when applied. */
export function pendingAuthorization(tx: TableTransaction | SculptTransaction): { readonly transactionId: string; readonly phase: 'apply' | 'undo'; readonly effects: readonly IntentEffect[] } | null {
  const phase = tx.status === 'proposed' ? 'apply' : tx.status === 'applied' ? 'undo' : null;
  if (!phase) return null;
  const effects = (phase === 'apply' ? tx.effects : tx.undoEffects ?? []).filter(isGatedEffect);
  return effects.length ? { transactionId: tx.id, phase, effects } : null;
}
