import type { KeyObject } from 'node:crypto';

export type AssuranceTier =
  | 'UNVERIFIED'
  | 'OBSERVED'
  | 'CONTRACT_VERIFIED'
  | 'WITNESS_VERIFIED'
  | 'SMT_PROVED'
  | (string & {});

export declare const ASSURANCE_TIERS: readonly [
  'UNVERIFIED',
  'OBSERVED',
  'CONTRACT_VERIFIED',
  'WITNESS_VERIFIED',
  'SMT_PROVED',
];

export declare const GENESIS_HASH: string;
export declare const STATE_EVENT_RECEIPT_SCHEMA: 'islx.state-event-receipt/v1';
export declare const SNAPSHOT_SCHEMA: 'islx.state-snapshot/v1';
export declare const SNAPSHOT_POINTER_SCHEMA: 'islx.state-snapshot-pointer/v1';

export type EntityRefTuple = readonly [entityType: string, entityId: string];

export interface EntityRef {
  readonly entityType: string;
  readonly entityId: string;
  readonly key: string;
}

export interface SigningKeyPair {
  readonly keyId?: string;
  readonly publicKeyPem?: string | null;
  readonly privateKeyPem?: string | null;
  readonly publicKey?: string | KeyObject | null;
  readonly privateKey?: string | KeyObject | null;
}

export interface NormalizedSigningKeyPair {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string | null;
}

export interface EventReceiptSignature {
  readonly schema: 'islx.state-event-receipt/v1';
  readonly algorithm: 'ed25519';
  readonly keyId: string;
  readonly payloadSha256: string;
  readonly signatureBase64: string;
}

export interface SignatureVerificationResult {
  readonly valid: boolean;
  readonly reason: string | null;
}

export interface EntityRecord<TState = Record<string, unknown>> {
  readonly entityType: string;
  readonly entityId: string;
  readonly version: number;
  readonly state: TState;
  readonly stateHash: string;
  readonly updatedAtSeq: number;
  readonly dirty: boolean;
  readonly assuranceTier: AssuranceTier;
}

export interface EntityCollectionView extends Record<string, EntityRecord | null> {
  get(entityTypeOrKey: string, entityId?: string): EntityRecord | null;
  has(entityTypeOrKey: string, entityId?: string): boolean;
  byType(entityType: string): EntityRecord[];
  list(): EntityRecord[];
}

export type CheckOutcome = boolean | { readonly ok: boolean; readonly reason?: string } | void;

export type EntityCheckFn<TState = Record<string, unknown>> = (
  state: TState,
  entity: EntityRecord<TState>,
) => CheckOutcome;

export interface NamedEntityCheck<TState = Record<string, unknown>> {
  readonly name?: string;
  readonly check?: EntityCheckFn<TState>;
  readonly predicate?: EntityCheckFn<TState>;
  readonly message?: string;
}

export interface DefineEntityContractOptions<TState = Record<string, unknown>> {
  readonly entityType: string;
  readonly invariants?: readonly (EntityCheckFn<TState> | NamedEntityCheck<TState>)[];
  readonly validateFn?: EntityCheckFn<TState> | null;
}

export interface EntityContractSummary {
  readonly entityType: string;
  readonly invariantCount: number;
  readonly hasValidateFn: boolean;
}

export type TransitionCheckFn = (
  entities: EntityCollectionView,
  context?: {
    readonly currentEntities?: EntityCollectionView;
    readonly changedEntities?: readonly ChangedEntitySummary[];
    readonly deltas?: Readonly<Record<string, EntityDelta>>;
  },
) => CheckOutcome;

export interface NamedTransitionCheck {
  readonly name?: string;
  readonly check?: TransitionCheckFn;
  readonly predicate?: TransitionCheckFn;
  readonly message?: string;
}

export interface TransitionContract {
  readonly preconditions?: TransitionCheckFn | readonly (TransitionCheckFn | NamedTransitionCheck)[];
  readonly postconditions?: TransitionCheckFn | readonly (TransitionCheckFn | NamedTransitionCheck)[];
}

export interface StructuralDiffOp {
  readonly op: 'set_root' | 'delete_root' | 'add' | 'remove' | 'replace' | 'array_push' | 'array_truncate';
  readonly path: string;
  readonly keyPath: readonly (string | number)[];
  readonly prevValue?: unknown;
  readonly value?: unknown;
  readonly prevLength?: number;
  readonly nextLength?: number;
  readonly removedValues?: readonly unknown[];
}

export interface StructuralDiffResult {
  readonly changed: boolean;
  readonly ops: readonly StructuralDiffOp[];
}

export interface EntityDelta {
  readonly action: 'create' | 'update' | 'refresh' | 'delete' | 'restore' | 'remove';
  readonly entityType: string;
  readonly entityId: string;
  readonly fromVersion: number;
  readonly toVersion: number | null;
  readonly prevStateHash?: string | null;
  readonly nextStateHash?: string | null;
  readonly prevUpdatedAtSeq?: number;
  readonly nextUpdatedAtSeq?: number;
  readonly prevDirty?: boolean;
  readonly nextDirty?: boolean;
  readonly prevAssuranceTier?: AssuranceTier | null;
  readonly nextAssuranceTier?: AssuranceTier;
  readonly ops?: readonly StructuralDiffOp[];
  readonly restoredEntity?: EntityRecord;
}

export interface ChangedEntitySummary {
  readonly entityType: string;
  readonly entityId: string;
  readonly key: string;
  readonly action: EntityDelta['action'];
  readonly fromVersion: number;
  readonly toVersion: number | null;
  readonly stateHash: string | null;
}

export interface StateEvent {
  readonly seq: number;
  readonly prevEventHash: string;
  readonly eventHash: string;
  readonly timestamp: string;
  readonly transitionType: string;
  readonly actor: string;
  readonly authorityScope: string;
  readonly assuranceTier: AssuranceTier;
  readonly changedEntities: readonly ChangedEntitySummary[];
  readonly deltas: Readonly<Record<string, EntityDelta>>;
  readonly invalidatedDependents: readonly EntityRef[];
  readonly rootStateHash: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly receiptSignature: EventReceiptSignature | null;
}

export interface MutationContext {
  readonly targets: readonly EntityRefTuple[];
  get(entityType: string, entityId: string): EntityRecord | null;
  setState(entityType: string, entityId: string, newState: unknown): void;
  upsert(entityType: string, entityId: string, newState: unknown): void;
  deleteEntity(entityType: string, entityId: string): void;
}

export interface ApplyTransitionOptions {
  readonly transitionType: string;
  readonly actor?: string;
  readonly authorityScope?: string;
  readonly contract?: TransitionContract | null;
  readonly assuranceTier?: AssuranceTier;
  readonly targets?: readonly (EntityRefTuple | { readonly entityType: string; readonly entityId: string })[] | EntityRefTuple;
  readonly mutateFn: (
    draftEntities: EntityCollectionView,
    ctx: MutationContext,
  ) => Record<string, unknown> | void;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ApplyTransitionSuccess extends StateEvent {
  readonly ok: true;
  readonly autoSnapshot: SnapshotResult | null;
  readonly entities: EntityCollectionView;
}

export interface TransitionFailure {
  readonly ok: false;
  readonly errorCode:
    | 'PRECONDITION_FAILED'
    | 'POSTCONDITION_FAILED'
    | 'INVARIANT_VIOLATED'
    | 'MUTATION_ERROR'
    | 'ASYNC_MUTATE_NOT_SUPPORTED';
  readonly failedCheck: string | null;
  readonly reason: string;
  readonly rolledBack: true;
  readonly entityType?: string;
  readonly entityId?: string;
}

export type ApplyTransitionResult = ApplyTransitionSuccess | TransitionFailure;

export interface UpsertEntityOptions<TState = Record<string, unknown>> {
  readonly entityType: string;
  readonly entityId: string;
  readonly state: TState;
  readonly actor?: string;
  readonly authorityScope?: string;
  readonly assuranceTier?: AssuranceTier;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface UpsertEntitySuccess<TState = Record<string, unknown>> {
  readonly ok: true;
  readonly changed: boolean;
  readonly entity: EntityRecord<TState>;
  readonly seq: number;
  readonly prevEventHash?: string;
  readonly eventHash?: string;
  readonly receiptSignature?: EventReceiptSignature | null;
  readonly changedEntities?: readonly ChangedEntitySummary[];
  readonly deltas?: Readonly<Record<string, EntityDelta>>;
  readonly invalidatedDependents: readonly EntityRef[];
  readonly rootStateHash?: string;
}

export type UpsertEntityResult<TState = Record<string, unknown>> =
  | UpsertEntitySuccess<TState>
  | TransitionFailure;

export interface RegisterDependencyOptions {
  readonly fromEntity: EntityRefTuple | { readonly entityType: string; readonly entityId: string };
  readonly toEntity: EntityRefTuple | { readonly entityType: string; readonly entityId: string };
}

export interface RegisterDependencyResult {
  readonly added: boolean;
  readonly fromKey: string;
  readonly toKey: string;
  readonly fromEntity: EntityRefTuple;
  readonly toEntity: EntityRefTuple;
}

export interface SnapshotResult {
  readonly schema: 'islx.state-snapshot/v1';
  readonly snapshotHash: string;
  readonly seq: number;
  readonly lastEventHash: string;
  readonly rootStateHash: string;
  readonly entityCount: number;
  readonly eventsFileByteOffset: number;
  readonly path: string | null;
  readonly createdAt: string;
}

export interface RollbackSuccess {
  readonly ok: true;
  readonly seq: number;
  readonly targetSeq: number;
  readonly restoredFromSnapshotSeq: number | null;
  readonly prevEventHash: string;
  readonly eventHash: string;
  readonly receiptSignature: EventReceiptSignature | null;
  readonly rootStateHash: string;
  readonly changedEntities: readonly ChangedEntitySummary[];
  readonly autoSnapshot: SnapshotResult | null;
}

export interface RollbackFailure {
  readonly ok: false;
  readonly errorCode: string;
  readonly reason: string;
}

export type RollbackResult = RollbackSuccess | RollbackFailure;

export interface SubscriptionFilter {
  readonly entityType?: string;
  readonly entityId?: string;
  readonly transitionType?: string | readonly string[];
  readonly includeInvalidated?: boolean;
}

export interface ReplayOptions {
  readonly fromSeq?: number;
  readonly toSeq?: number;
}

export interface ReplayResult {
  readonly ok: true;
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly snapshotUsedSeq: number | null;
  readonly eventsReplayed: number;
  readonly replayedRootStateHash: string;
  readonly liveRootStateHash: string;
  readonly matched: boolean;
  readonly entities: readonly EntityRecord[];
}

export interface VerifyLedgerOptions {
  readonly publicKeyPem?: string | KeyObject | null;
  readonly requireSignatures?: boolean;
}

export interface VerifyLedgerResult {
  readonly valid: boolean;
  readonly errorCode: string | null;
  readonly failedAtSeq: number | null;
  readonly reason: string | null;
  readonly eventCount: number;
  readonly lastSeq: number;
  readonly lastEventHash: string;
  readonly signaturesVerified: number;
}

export interface ReloadInfo {
  readonly loadedFromSnapshotSeq: number | null;
  readonly skippedBytes: number;
  readonly tailBytesRead: number;
  readonly tailEventsReplayed: number;
}

export interface StateRuntimeOptions {
  readonly stateDir?: string | null;
  readonly snapshotEvery?: number;
  readonly signingKeyPair?: SigningKeyPair | null;
}

export declare class UniversalStateRuntime {
  constructor(options?: StateRuntimeOptions);
  readonly stateDir: string | null;
  readonly snapshotEvery: number;
  readonly seq: number;
  readonly lastEventHash: string;
  readonly publicKeyPem: string | null;
  readonly reloadInfo: ReloadInfo;

  getRootStateHash(): string;
  defineEntityContract<TState = Record<string, unknown>>(
    options: DefineEntityContractOptions<TState>,
  ): EntityContractSummary;
  upsertEntity<TState = Record<string, unknown>>(
    options: UpsertEntityOptions<TState>,
  ): UpsertEntityResult<TState>;
  getEntity<TState = Record<string, unknown>>(
    entityType: string,
    entityId: string,
  ): EntityRecord<TState> | null;
  listEntities(options?: {
    readonly entityType?: string | null;
    readonly dirtyOnly?: boolean;
  }): EntityRecord[];
  registerDependency(options: RegisterDependencyOptions): RegisterDependencyResult;
  applyTransition(options: ApplyTransitionOptions): ApplyTransitionResult;
  snapshot(): SnapshotResult;
  rollback(
    targetSeq: number,
    options?: {
      readonly actor?: string;
      readonly authorityScope?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    },
  ): RollbackResult;
  subscribe(filter: SubscriptionFilter | ((event: StateEvent) => void), callback?: (event: StateEvent) => void): () => void;
  replay(options?: ReplayOptions): ReplayResult;
  verifyLedger(options?: VerifyLedgerOptions): VerifyLedgerResult;
  readEvents(options?: ReplayOptions): StateEvent[];
}

export declare function createStateRuntime(options?: StateRuntimeOptions): UniversalStateRuntime;
export declare function canonicalJson(value: unknown): string;
export declare function sha256Hex(value: unknown): string;
export declare function cloneJsonValue<T>(value: T): T;
export declare function deepEqual(a: unknown, b: unknown): boolean;
export declare function generateSigningKeyPair(keyId?: string): Required<Pick<NormalizedSigningKeyPair, 'keyId' | 'publicKeyPem' | 'privateKeyPem'>>;
export declare function normalizeKeyPair(signingKeyPair: SigningKeyPair | null | undefined): NormalizedSigningKeyPair | null;
export declare function buildEventReceiptPayload(event: StateEvent): Record<string, unknown>;
export declare function signEventReceipt(event: Omit<StateEvent, 'receiptSignature'>, keyPair: SigningKeyPair): EventReceiptSignature;
export declare function verifyReceiptSignature(event: StateEvent, publicKeyPem: string | KeyObject): SignatureVerificationResult;
export declare function computeStructuralDiff(before: unknown, after: unknown): StructuralDiffResult;
export declare function applyStructuralDiff<T = unknown>(before: unknown, ops: readonly StructuralDiffOp[]): T;
export declare function parseEntityRef(ref: EntityRefTuple | { readonly entityType: string; readonly entityId: string }, label?: string): EntityRef;
export declare function splitEntityKey(key: string): EntityRef;
export declare function computeSnapshotHash(snapshotCore: Record<string, unknown>): string;
export declare function computeEventHash(eventCore: Record<string, unknown>): string;
export declare function verifyEventRecord(
  event: StateEvent,
  expectedSeq: number,
  expectedPrevHash: string,
  options?: VerifyLedgerOptions,
): { readonly valid: boolean; readonly errorCode: string | null; readonly reason: string | null };

export declare class EntityDependencyGraph {
  clear(): void;
  clone(): EntityDependencyGraph;
  hasEdge(fromKey: string, toKey: string): boolean;
  isReachable(startKey: string, targetKey: string): boolean;
  addEdgeByKeys(fromKey: string, toKey: string): { readonly added: boolean; readonly fromKey: string; readonly toKey: string };
  registerDependency(options: RegisterDependencyOptions): RegisterDependencyResult;
  getTopologicalDependents(sourceKeys: readonly string[], excludeKeys?: ReadonlySet<string>): EntityRef[];
  listEdges(): [string, string][];
  loadEdges(edges?: readonly [string, string][]): void;
}

export declare class DiskStateLedger {
  constructor(stateDir: string);
  readonly stateDir: string;
  readonly eventsPath: string;
  readonly snapshotsDir: string;
  getEventsFileSize(): number;
  assertCurrentSize(expectedBytes: number, fd?: number | null): void;
  appendEvent(event: StateEvent, expectedBytes?: number): number;
  writeSnapshot(snapshot: Record<string, unknown>): {
    readonly fileName: string;
    readonly snapshotPath: string;
    readonly pointer: Record<string, unknown>;
  };
  loadLatestSnapshot(): {
    readonly pointer: Record<string, unknown>;
    readonly snapshot: Record<string, unknown>;
  } | null;
  findNearestSnapshot(targetSeq: number): Record<string, unknown> | null;
  readEventsFromOffset(
    startByteOffset?: number,
    options?: { readonly maxSeq?: number },
  ): {
    readonly events: StateEvent[];
    readonly totalBytes: number;
    readonly skippedBytes: number;
    readonly tailBytesRead: number;
  };
}
