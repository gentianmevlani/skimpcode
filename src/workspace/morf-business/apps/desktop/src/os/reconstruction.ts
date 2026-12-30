/**
 * Phase 4: Persistent Business Reconstruction Graph.
 *
 * Connects customers, projects, invoices, payments, expenses, communications, obligations,
 * subscriptions, change orders, and business policies inside one tenant-scoped canonical graph
 * without requiring customers to migrate away from their existing software.
 *
 * Guarantees:
 * - Preserves source system, source ID, source timestamps, provenance, and sync status.
 * - Repeated imports of identical records are 100% idempotent (zero duplicate entities/edges).
 * - Conflicting incoming records NEVER silently overwrite authoritative or owner-confirmed state;
 *   conflicts are persisted durably in `morf_os_conflicts` for explicit review.
 * - Strictly separates `observed` relationships (explicit IDs/foreign keys) from `inferred`
 *   relationships (cross-source deterministic linkage with confidence & evidence).
 */
import { majorToCents } from '../data/money';
import { canonicalJson, deterministicId, ensureOsSchema, inOsTx, sha256Hex, type OsSql, type OsStore } from './schema';

export type BusinessEntityKind =
  | 'customer'
  | 'project'
  | 'invoice'
  | 'payment'
  | 'expense'
  | 'communication'
  | 'obligation'
  | 'policy'
  | 'subscription'
  | 'change_order';

export type SourceSystem =
  | 'quickbooks'
  | 'stripe'
  | 'shopify'
  | 'square'
  | 'spreadsheet'
  | 'email'
  | 'sms'
  | 'calendar'
  | 'bank'
  | 'manual'
  | 'morf_local';

export type AuthorityRank =
  | 'owner_confirmed'
  | 'accounting'
  | 'payment_processor'
  | 'crm'
  | 'spreadsheet'
  | 'communication'
  | 'unknown';

export type SyncStatus = 'synced' | 'stale' | 'conflict' | 'pending_review';
export type RelationshipKind = 'observed' | 'inferred';

export interface SourceProvenance {
  readonly sourceSystem: SourceSystem;
  readonly sourceId: string;
  readonly importedFrom?: string;
  readonly fileHash?: string;
  readonly rowNumber?: number;
  readonly externalUrl?: string;
  readonly excerpt?: string;
  readonly capturedAt?: string;
}

export interface IncomingEntity {
  readonly kind: BusinessEntityKind;
  /** Optional explicit business key across systems (e.g. normalized invoice number or email). */
  readonly canonicalKey?: string;
  readonly sourceSystem: SourceSystem;
  readonly sourceId: string;
  readonly sourceTimestamp: string;
  readonly authorityRank?: AuthorityRank;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly provenance?: Partial<SourceProvenance>;
}

export interface IncomingRelationship {
  readonly fromSourceSystem: SourceSystem;
  readonly fromKind: BusinessEntityKind;
  readonly fromSourceId: string;
  readonly toSourceSystem: SourceSystem;
  readonly toKind: BusinessEntityKind;
  readonly toSourceId: string;
  readonly relationType: string;
  readonly relationshipKind: RelationshipKind;
  readonly confidence?: number;
  readonly evidence?: Readonly<Record<string, unknown>>;
}

export interface IngestionBatch {
  readonly sourceSystem: SourceSystem;
  readonly batchLabel?: string;
  readonly entities: readonly IncomingEntity[];
  readonly relationships?: readonly IncomingRelationship[];
  readonly inferCrossSourceLinks?: boolean;
}

export interface GraphEntity {
  readonly id: string;
  readonly organizationId: string;
  readonly kind: BusinessEntityKind;
  readonly canonicalKey: string;
  readonly sourceSystem: SourceSystem;
  readonly sourceId: string;
  readonly sourceTimestamp: string;
  readonly importedAt: string;
  readonly authorityRank: AuthorityRank;
  readonly syncStatus: SyncStatus;
  readonly contentHash: string;
  readonly version: number;
  readonly payload: Record<string, unknown>;
  readonly provenance: SourceProvenance;
}

export interface GraphRelationship {
  readonly id: string;
  readonly fromEntityId: string;
  readonly toEntityId: string;
  readonly relationType: string;
  readonly relationshipKind: RelationshipKind;
  readonly confidence: number;
  readonly evidence: Record<string, unknown>;
  readonly sourceSystem: SourceSystem;
}

export interface GraphConflict {
  readonly id: string;
  readonly entityId: string;
  readonly entityKind: BusinessEntityKind;
  readonly field: string;
  readonly authoritativeValue: unknown;
  readonly authoritativeSource: string;
  readonly incomingValue: unknown;
  readonly incomingSource: string;
  readonly incomingSourceId: string;
  readonly incomingProvenance: Record<string, unknown>;
  readonly status: 'open' | 'resolved_keep_existing' | 'resolved_accept_incoming';
  readonly detectedAt: string;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
}

export interface SyncRunSummary {
  readonly runId: string;
  readonly sourceSystem: SourceSystem;
  readonly added: number;
  readonly updated: number;
  readonly unchanged: number;
  readonly conflicts: number;
  readonly observedRelationships: number;
  readonly inferredRelationships: number;
}

export interface BusinessGraph {
  readonly tenantId: string;
  readonly entities: readonly GraphEntity[];
  readonly relationships: readonly GraphRelationship[];
  readonly conflicts: readonly GraphConflict[];
  readonly countsByKind: Readonly<Record<BusinessEntityKind, number>>;
  readonly syncSources: readonly { sourceSystem: string; lastSyncedAt: string; status: string }[];
  readonly supportedSources: readonly SourceSystem[];
  readonly unsupportedLimitations: readonly string[];
}

const AUTHORITY_ORDER: Readonly<Record<AuthorityRank, number>> = {
  owner_confirmed: 6,
  accounting: 5,
  payment_processor: 4,
  crm: 3,
  spreadsheet: 2,
  communication: 1,
  unknown: 0,
};

const DEFAULT_AUTHORITY: Readonly<Record<SourceSystem, AuthorityRank>> = {
  manual: 'owner_confirmed',
  morf_local: 'owner_confirmed',
  quickbooks: 'accounting',
  stripe: 'payment_processor',
  square: 'payment_processor',
  bank: 'payment_processor',
  shopify: 'crm',
  spreadsheet: 'spreadsheet',
  email: 'communication',
  sms: 'communication',
  calendar: 'communication',
};

/** Protected fields whose silent overwrite is strictly refused when an entity already exists. */
const PROTECTED_CONFLICT_FIELDS = new Set([
  'amountCents',
  'totalCents',
  'contractValueCents',
  'outstandingCents',
  'status',
  'email',
  'dueDate',
  'invoiceNumber',
  'customerId',
  'customerName',
  'vendor',
  'currency',
  'accepted',
  'approvedCeilingCents',
]);

export const SUPPORTED_RECONSTRUCTION_SOURCES: readonly SourceSystem[] = [
  'quickbooks',
  'stripe',
  'shopify',
  'square',
  'spreadsheet',
  'email',
  'sms',
  'calendar',
  'bank',
  'manual',
  'morf_local',
];

export const RECONSTRUCTION_LIMITATIONS: readonly string[] = [
  'Live unattended background OAuth sync for email/calendar requires an explicitly authorized host integration; CSV/JSON/local exports and connected app snapshots are read-only until you confirm changes.',
  'Conflicting financial records across sources are never silently overwritten; they remain flagged in the conflict queue until an authorized owner resolves them.',
  'Inferred cross-source links (matched by email, customer name, or exact amount) are marked inferred and never automatically promoted to observed system-of-record links.',
];

const norm = (value: unknown): string => (typeof value === 'string' ? value.trim().toLowerCase().replace(/\s+/g, ' ') : '');
const parseJson = <T>(value: T | string): T => (typeof value === 'string' ? (JSON.parse(value) as T) : value);
const toIso = (value: Date | string): string => (value instanceof Date ? value.toISOString() : new Date(value).toISOString());

function defaultCanonicalKey(entity: IncomingEntity): string {
  if (entity.canonicalKey?.trim()) return entity.canonicalKey.trim().toLowerCase();
  const p = entity.payload;
  switch (entity.kind) {
    case 'customer': {
      const email = norm(p.email);
      if (email) return `customer:email:${email}`;
      const name = norm(p.name);
      if (name) return `customer:name:${name}`;
      break;
    }
    case 'invoice': {
      const num = norm(p.invoiceNumber ?? p.number);
      if (num) return `invoice:number:${num}`;
      break;
    }
    case 'project': {
      const jobNum = norm(p.jobNumber);
      if (jobNum) return `project:job:${jobNum}`;
      const name = norm(p.name);
      if (name) return `project:name:${name}`;
      break;
    }
    case 'payment': {
      const ref = norm(p.transactionRef ?? p.chargeId);
      if (ref) return `payment:ref:${ref}`;
      break;
    }
    case 'subscription': {
      const vendor = norm(p.vendor);
      const plan = norm(p.plan ?? 'default');
      if (vendor) return `subscription:${vendor}:${plan}`;
      break;
    }
    default:
      break;
  }
  return `${entity.kind}:${entity.sourceSystem}:${entity.sourceId}`;
}

async function recordConflict(
  tx: OsSql,
  input: {
    entityId: string;
    entityKind: BusinessEntityKind;
    field: string;
    authoritativeValue: unknown;
    authoritativeSource: string;
    incomingValue: unknown;
    incomingSource: SourceSystem;
    incomingSourceId: string;
    incomingProvenance: SourceProvenance;
  },
): Promise<boolean> {
  const id = await deterministicId(
    'cnf',
    tx.tenantId,
    input.entityId,
    input.field,
    input.incomingSource,
    input.incomingSourceId,
  );
  const rows = await tx.query<{ id: string }>(
    `INSERT INTO morf_os_conflicts (
      id, organization_id, entity_id, entity_kind, field,
      authoritative_value, authoritative_source, incoming_value,
      incoming_source, incoming_source_id, incoming_provenance, status
    ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, $9, $10, $11::jsonb, 'open')
    ON CONFLICT (organization_id, entity_id, field, incoming_source, incoming_source_id) DO NOTHING
    RETURNING id`,
    [
      id,
      tx.tenantId,
      input.entityId,
      input.entityKind,
      input.field,
      JSON.stringify(input.authoritativeValue ?? null),
      input.authoritativeSource,
      JSON.stringify(input.incomingValue ?? null),
      input.incomingSource,
      input.incomingSourceId,
      JSON.stringify(input.incomingProvenance),
    ],
  );
  await tx.query(
    `UPDATE morf_os_entities SET sync_status = 'conflict' WHERE organization_id = $1 AND id = $2`,
    [tx.tenantId, input.entityId],
  );
  return rows.length > 0;
}

async function upsertRelationship(
  tx: OsSql,
  input: {
    fromEntityId: string;
    toEntityId: string;
    relationType: string;
    relationshipKind: RelationshipKind;
    confidence: number;
    evidence: Record<string, unknown>;
    sourceSystem: SourceSystem;
  },
): Promise<boolean> {
  const id = await deterministicId(
    'rel',
    tx.tenantId,
    input.fromEntityId,
    input.toEntityId,
    input.relationType,
    input.relationshipKind,
  );
  const rows = await tx.query<{ id: string }>(
    `INSERT INTO morf_os_relationships (
      id, organization_id, from_entity_id, to_entity_id, relation_type,
      relationship_kind, confidence, evidence_json, source_system
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)
    ON CONFLICT (organization_id, from_entity_id, to_entity_id, relation_type, relationship_kind) DO NOTHING
    RETURNING id`,
    [
      id,
      tx.tenantId,
      input.fromEntityId,
      input.toEntityId,
      input.relationType,
      input.relationshipKind,
      input.confidence,
      JSON.stringify(input.evidence),
      input.sourceSystem,
    ],
  );
  return rows.length > 0;
}

/**
 * Ingest a batch of source entities & explicit relationships into the canonical business graph.
 * Strictly tenant-scoped, idempotent on replay, and non-destructive on conflicts.
 */
export async function ingestBusinessSnapshot(store: OsStore, batch: IngestionBatch): Promise<SyncRunSummary> {
  await ensureOsSchema(store);
  const batchHash = await sha256Hex(canonicalJson(batch));
  const runId = await deterministicId('sync', store.tenantId, batch.sourceSystem, batchHash, Date.now());

  return inOsTx(store, async (tx) => {
    let added = 0;
    let updated = 0;
    let unchanged = 0;
    let conflicts = 0;
    let observedRelationships = 0;
    let inferredRelationships = 0;

    const entityIdBySourceKey = new Map<string, string>();
    const existingRows = await tx.query<{
      id: string;
      kind: BusinessEntityKind;
      canonical_key: string;
      source_system: SourceSystem;
      source_id: string;
      source_timestamp: Date | string;
      authority_rank: AuthorityRank;
      sync_status: SyncStatus;
      content_hash: string;
      version: number;
      payload_json: Record<string, unknown> | string;
    }>(
      `SELECT id, kind, canonical_key, source_system, source_id, source_timestamp, authority_rank, sync_status, content_hash, version, payload_json
         FROM morf_os_entities WHERE organization_id = $1`,
      [tx.tenantId],
    );

    const bySource = new Map<string, (typeof existingRows)[number]>();
    const byCanonical = new Map<string, (typeof existingRows)[number]>();
    for (const row of existingRows) {
      bySource.set(`${row.source_system}:${row.kind}:${row.source_id}`, row);
      byCanonical.set(`${row.kind}:${row.canonical_key}`, row);
      entityIdBySourceKey.set(`${row.source_system}:${row.kind}:${row.source_id}`, row.id);
    }

    for (const item of batch.entities) {
      const authorityRank = item.authorityRank ?? DEFAULT_AUTHORITY[item.sourceSystem] ?? 'unknown';
      const canonicalKey = defaultCanonicalKey(item);
      const provenance: SourceProvenance = {
        sourceSystem: item.sourceSystem,
        sourceId: item.sourceId,
        importedFrom: item.provenance?.importedFrom ?? batch.batchLabel,
        fileHash: item.provenance?.fileHash,
        rowNumber: item.provenance?.rowNumber,
        externalUrl: item.provenance?.externalUrl,
        excerpt: item.provenance?.excerpt,
        capturedAt: item.provenance?.capturedAt ?? item.sourceTimestamp,
      };
      const contentHash = await sha256Hex(canonicalJson({
        kind: item.kind,
        canonicalKey,
        payload: item.payload,
        sourceTimestamp: item.sourceTimestamp,
      }));
      const sourceKey = `${item.sourceSystem}:${item.kind}:${item.sourceId}`;
      const existingSameSource = bySource.get(sourceKey);

      if (existingSameSource) {
        entityIdBySourceKey.set(sourceKey, existingSameSource.id);
        if (existingSameSource.content_hash === contentHash) {
          unchanged += 1;
          continue;
        }
        // Same source ID returned mutated fields: check protected fields against existing state.
        const prevPayload = parseJson<Record<string, unknown>>(existingSameSource.payload_json);
        const existingAuth = AUTHORITY_ORDER[existingSameSource.authority_rank] ?? 0;
        const incomingAuth = AUTHORITY_ORDER[authorityRank] ?? 0;
        let fieldConflicts = 0;

        for (const field of PROTECTED_CONFLICT_FIELDS) {
          if (field in prevPayload && field in item.payload && canonicalJson(prevPayload[field]) !== canonicalJson(item.payload[field])) {
            // Never silently overwrite owner_confirmed or equal/higher authority protected financial fields.
            if (existingSameSource.authority_rank === 'owner_confirmed' || incomingAuth <= existingAuth) {
              const inserted = await recordConflict(tx, {
                entityId: existingSameSource.id,
                entityKind: item.kind,
                field,
                authoritativeValue: prevPayload[field],
                authoritativeSource: existingSameSource.source_system,
                incomingValue: item.payload[field],
                incomingSource: item.sourceSystem,
                incomingSourceId: item.sourceId,
                incomingProvenance: provenance,
              });
              if (inserted) conflicts += 1;
              fieldConflicts += 1;
            }
          }
        }

        if (fieldConflicts > 0) {
          continue;
        }

        // Non-conflicting update (additive fields or strictly higher-authority non-owner update).
        const merged = { ...prevPayload, ...item.payload };
        const mergedHash = await sha256Hex(canonicalJson({
          kind: item.kind,
          canonicalKey,
          payload: merged,
          sourceTimestamp: item.sourceTimestamp,
        }));
        await tx.query(
          `UPDATE morf_os_entities
              SET payload_json = $3::jsonb, content_hash = $4, source_timestamp = $5::timestamptz,
                  authority_rank = $6, version = version + 1, provenance_json = $7::jsonb
            WHERE organization_id = $1 AND id = $2`,
          [tx.tenantId, existingSameSource.id, JSON.stringify(merged), mergedHash, item.sourceTimestamp, authorityRank, JSON.stringify(provenance)],
        );
        existingSameSource.payload_json = merged;
        existingSameSource.content_hash = mergedHash;
        updated += 1;
        continue;
      }

      // Check cross-source entity collision on canonical key (e.g. Stripe vs QuickBooks on same invoice number).
      const crossMatch = byCanonical.get(`${item.kind}:${canonicalKey}`);
      if (crossMatch && crossMatch.source_system !== item.sourceSystem) {
        const prevPayload = parseJson<Record<string, unknown>>(crossMatch.payload_json);
        let foundDiscrepancy = false;
        for (const field of PROTECTED_CONFLICT_FIELDS) {
          if (field in prevPayload && field in item.payload && canonicalJson(prevPayload[field]) !== canonicalJson(item.payload[field])) {
            const inserted = await recordConflict(tx, {
              entityId: crossMatch.id,
              entityKind: item.kind,
              field,
              authoritativeValue: prevPayload[field],
              authoritativeSource: crossMatch.source_system,
              incomingValue: item.payload[field],
              incomingSource: item.sourceSystem,
              incomingSourceId: item.sourceId,
              incomingProvenance: provenance,
            });
            if (inserted) conflicts += 1;
            foundDiscrepancy = true;
          }
        }
        // Still record the secondary source entity separately so full source provenance is preserved,
        // and link it via an inferred `corresponds_to` relationship.
        const secondaryId = await deterministicId('ent', tx.tenantId, item.sourceSystem, item.kind, item.sourceId);
        await tx.query(
          `INSERT INTO morf_os_entities (
            id, organization_id, kind, canonical_key, source_system, source_id,
            source_timestamp, authority_rank, sync_status, content_hash, payload_json, provenance_json
          ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, $9, $10, $11::jsonb, $12::jsonb)
          ON CONFLICT (organization_id, source_system, kind, source_id) DO NOTHING`,
          [
            secondaryId,
            tx.tenantId,
            item.kind,
            canonicalKey,
            item.sourceSystem,
            item.sourceId,
            item.sourceTimestamp,
            authorityRank,
            foundDiscrepancy ? 'conflict' : 'synced',
            contentHash,
            JSON.stringify(item.payload),
            JSON.stringify(provenance),
          ],
        );
        entityIdBySourceKey.set(sourceKey, secondaryId);
        const linked = await upsertRelationship(tx, {
          fromEntityId: secondaryId,
          toEntityId: crossMatch.id,
          relationType: 'corresponds_to',
          relationshipKind: 'inferred',
          confidence: foundDiscrepancy ? 0.65 : 0.9,
          evidence: { canonicalKey, discrepancyDetected: foundDiscrepancy },
          sourceSystem: item.sourceSystem,
        });
        if (linked) inferredRelationships += 1;
        added += 1;
        continue;
      }

      const id = await deterministicId('ent', tx.tenantId, item.sourceSystem, item.kind, item.sourceId);
      await tx.query(
        `INSERT INTO morf_os_entities (
          id, organization_id, kind, canonical_key, source_system, source_id,
          source_timestamp, authority_rank, sync_status, content_hash, payload_json, provenance_json
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8, 'synced', $9, $10::jsonb, $11::jsonb)
        ON CONFLICT (organization_id, source_system, kind, source_id) DO NOTHING`,
        [
          id,
          tx.tenantId,
          item.kind,
          canonicalKey,
          item.sourceSystem,
          item.sourceId,
          item.sourceTimestamp,
          authorityRank,
          contentHash,
          JSON.stringify(item.payload),
          JSON.stringify(provenance),
        ],
      );
      const insertedRow = {
        id,
        kind: item.kind,
        canonical_key: canonicalKey,
        source_system: item.sourceSystem,
        source_id: item.sourceId,
        source_timestamp: item.sourceTimestamp,
        authority_rank: authorityRank,
        sync_status: 'synced' as SyncStatus,
        content_hash: contentHash,
        version: 1,
        payload_json: { ...item.payload },
      };
      bySource.set(sourceKey, insertedRow);
      if (!byCanonical.has(`${item.kind}:${canonicalKey}`)) byCanonical.set(`${item.kind}:${canonicalKey}`, insertedRow);
      entityIdBySourceKey.set(sourceKey, id);
      added += 1;
    }

    // Explicit relationships (observed or caller-declared inferred)
    for (const rel of batch.relationships ?? []) {
      const fromId = entityIdBySourceKey.get(`${rel.fromSourceSystem}:${rel.fromKind}:${rel.fromSourceId}`);
      const toId = entityIdBySourceKey.get(`${rel.toSourceSystem}:${rel.toKind}:${rel.toSourceId}`);
      if (!fromId || !toId) continue;
      const created = await upsertRelationship(tx, {
        fromEntityId: fromId,
        toEntityId: toId,
        relationType: rel.relationType,
        relationshipKind: rel.relationshipKind,
        confidence: rel.confidence ?? (rel.relationshipKind === 'observed' ? 1.0 : 0.75),
        evidence: { ...(rel.evidence ?? {}) },
        sourceSystem: batch.sourceSystem,
      });
      if (created) {
        if (rel.relationshipKind === 'observed') observedRelationships += 1;
        else inferredRelationships += 1;
      }
    }

    // Deterministic cross-source link inference (never overwrites observed links)
    if (batch.inferCrossSourceLinks !== false) {
      inferredRelationships += await inferDeterministicRelationships(tx);
    }

    await tx.query(
      `INSERT INTO morf_os_sync_runs (
        id, organization_id, source_system, batch_hash, status,
        added_count, updated_count, unchanged_count, conflict_count, metadata_json
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        runId,
        tx.tenantId,
        batch.sourceSystem,
        batchHash,
        conflicts > 0 ? 'completed_with_conflicts' : 'completed',
        added,
        updated,
        unchanged,
        conflicts,
        JSON.stringify({ batchLabel: batch.batchLabel ?? null, observedRelationships, inferredRelationships }),
      ],
    );

    return {
      runId,
      sourceSystem: batch.sourceSystem,
      added,
      updated,
      unchanged,
      conflicts,
      observedRelationships,
      inferredRelationships,
    };
  });
}

async function inferDeterministicRelationships(tx: OsSql): Promise<number> {
  const rows = await tx.query<{
    id: string;
    kind: BusinessEntityKind;
    source_system: SourceSystem;
    source_id: string;
    payload_json: Record<string, unknown> | string;
  }>(`SELECT id, kind, source_system, source_id, payload_json FROM morf_os_entities WHERE organization_id = $1`, [tx.tenantId]);

  const entities = rows.map((r) => ({ ...r, payload: parseJson<Record<string, unknown>>(r.payload_json) }));
  const customersByEmail = new Map<string, typeof entities[number]>();
  const customersByName = new Map<string, typeof entities[number]>();
  const projectsBySourceId = new Map<string, typeof entities[number]>();
  const invoicesByNumber = new Map<string, typeof entities[number]>();

  for (const e of entities) {
    if (e.kind === 'customer') {
      const email = norm(e.payload.email);
      if (email) customersByEmail.set(email, e);
      const name = norm(e.payload.name);
      if (name) customersByName.set(name, e);
    } else if (e.kind === 'project') {
      projectsBySourceId.set(e.source_id, e);
      if (typeof e.payload.jobNumber === 'string' && e.payload.jobNumber.trim()) {
        projectsBySourceId.set(e.payload.jobNumber.trim(), e);
      }
    } else if (e.kind === 'invoice') {
      const num = norm(e.payload.invoiceNumber ?? e.payload.number);
      if (num) invoicesByNumber.set(num, e);
    }
  }

  let createdCount = 0;
  for (const e of entities) {
    if (e.kind === 'invoice' || e.kind === 'project' || e.kind === 'payment' || e.kind === 'communication' || e.kind === 'obligation') {
      const email = norm(e.payload.customerEmail ?? e.payload.fromEmail ?? e.payload.email);
      const name = norm(e.payload.customerName);
      const matchedCustomer = (email ? customersByEmail.get(email) : undefined) ?? (name ? customersByName.get(name) : undefined);
      if (matchedCustomer && matchedCustomer.id !== e.id) {
        const created = await upsertRelationship(tx, {
          fromEntityId: e.id,
          toEntityId: matchedCustomer.id,
          relationType: 'belongs_to_customer',
          relationshipKind: 'inferred',
          confidence: email ? 0.92 : 0.78,
          evidence: email ? { matchedBy: 'email', email } : { matchedBy: 'customerName', name },
          sourceSystem: e.source_system,
        });
        if (created) createdCount += 1;
      }
    }

    if (e.kind === 'invoice' || e.kind === 'change_order' || e.kind === 'communication' || e.kind === 'obligation') {
      const projRef = typeof e.payload.projectSourceId === 'string'
        ? e.payload.projectSourceId.trim()
        : typeof e.payload.jobNumber === 'string'
          ? e.payload.jobNumber.trim()
          : '';
      const matchedProject = projRef ? projectsBySourceId.get(projRef) : undefined;
      if (matchedProject && matchedProject.id !== e.id) {
        const created = await upsertRelationship(tx, {
          fromEntityId: e.id,
          toEntityId: matchedProject.id,
          relationType: 'for_project',
          relationshipKind: 'inferred',
          confidence: 0.9,
          evidence: { matchedBy: 'projectRef', projRef },
          sourceSystem: e.source_system,
        });
        if (created) createdCount += 1;
      }
    }

    if (e.kind === 'payment') {
      const invNum = norm(e.payload.invoiceNumber);
      const matchedInvoice = invNum ? invoicesByNumber.get(invNum) : undefined;
      if (matchedInvoice) {
        const created = await upsertRelationship(tx, {
          fromEntityId: e.id,
          toEntityId: matchedInvoice.id,
          relationType: 'candidate_payment_for',
          relationshipKind: 'inferred',
          confidence: 0.88,
          evidence: { matchedBy: 'invoiceNumber', invoiceNumber: invNum },
          sourceSystem: e.source_system,
        });
        if (created) createdCount += 1;
      }
    }
  }
  return createdCount;
}

/**
 * Bridge Morf's existing local contractor-os PGlite tables into the canonical business graph.
 * Safe to run repeatedly (idempotent).
 */
export async function ingestFromLocalStore(store: OsStore): Promise<SyncRunSummary> {
  await ensureOsSchema(store);
  const tenant = store.tenantId;
  const nowIso = new Date().toISOString();

  const [clients, projects, payApps, changeOrders, expenses, salesOrders] = await Promise.all([
    store.query<{ id: string; name: string; email_address: string | null }>('SELECT id::text AS id, name, email_address FROM clients WHERE organization_id = $1', [tenant]),
    store.query<{ id: string; name: string; job_number: string; status: string; contract_value: string | number | null; client_id: string | null; currency: string | null }>('SELECT id::text AS id, name, job_number, status, contract_value, client_id::text AS client_id, currency FROM projects WHERE organization_id = $1', [tenant]),
    store.query<{ id: string; project_id: string | null; application_number: string | null; period_end_date: string | null; status: string; amount_due: string | number | null; currency: string | null }>('SELECT id::text AS id, project_id::text AS project_id, application_number, period_end_date::text AS period_end_date, status, amount_due, currency FROM pay_applications WHERE organization_id = $1', [tenant]),
    store.query<{ id: string; project_id: string | null; title: string; amount: string | number | null; currency: string | null; status: string }>('SELECT id::text AS id, project_id::text AS project_id, title, amount, currency, status FROM change_orders WHERE organization_id = $1', [tenant]),
    store.query<{ id: string; vendor_name: string; amount: string | number | null; spent_date: string | null; currency: string | null }>('SELECT id::text AS id, vendor_name, amount, spent_date::text AS spent_date, currency FROM expenses WHERE organization_id = $1', [tenant]),
    store.query<{ id: string; channel: string | null; total_amount: string | number | null; currency: string | null; status: string | null; order_date: string | null }>('SELECT id::text AS id, channel, total_amount, currency, status, order_date::text AS order_date FROM sales_orders WHERE organization_id = $1', [tenant]),
  ]);

  const safeCents = (value: string | number | null): number | null => {
    if (value === null) return null;
    try { return majorToCents(value); } catch { return null; }
  };

  const entities: IncomingEntity[] = [];
  const relationships: IncomingRelationship[] = [];

  for (const c of clients) {
    entities.push({
      kind: 'customer',
      sourceSystem: 'morf_local',
      sourceId: c.id,
      sourceTimestamp: nowIso,
      authorityRank: 'owner_confirmed',
      payload: { name: c.name, email: c.email_address ?? null },
    });
  }
  for (const p of projects) {
    entities.push({
      kind: 'project',
      sourceSystem: 'morf_local',
      sourceId: p.id,
      sourceTimestamp: nowIso,
      authorityRank: 'owner_confirmed',
      payload: {
        name: p.name,
        jobNumber: p.job_number,
        status: p.status,
        contractValueCents: safeCents(p.contract_value),
        currency: p.currency ?? 'USD',
        customerSourceId: p.client_id,
      },
    });
    if (p.client_id) {
      relationships.push({
        fromSourceSystem: 'morf_local', fromKind: 'project', fromSourceId: p.id,
        toSourceSystem: 'morf_local', toKind: 'customer', toSourceId: p.client_id,
        relationType: 'billed_to', relationshipKind: 'observed', confidence: 1,
      });
    }
  }
  for (const inv of payApps) {
    const dueCents = safeCents(inv.amount_due);
    entities.push({
      kind: 'invoice',
      sourceSystem: 'morf_local',
      sourceId: inv.id,
      sourceTimestamp: inv.period_end_date ? new Date(inv.period_end_date).toISOString() : nowIso,
      authorityRank: 'owner_confirmed',
      payload: {
        invoiceNumber: inv.application_number ?? `PA-${inv.id.slice(0, 8)}`,
        status: inv.status,
        totalCents: dueCents,
        // The reporting period is evidence of neither an invoice due date nor an unsettled balance.
        periodEndDate: inv.period_end_date,
        projectSourceId: inv.project_id,
        currency: inv.currency ?? 'USD',
      },
    });
    if (inv.project_id) {
      relationships.push({
        fromSourceSystem: 'morf_local', fromKind: 'invoice', fromSourceId: inv.id,
        toSourceSystem: 'morf_local', toKind: 'project', toSourceId: inv.project_id,
        relationType: 'for_project', relationshipKind: 'observed', confidence: 1,
      });
    }
  }
  for (const co of changeOrders) {
    entities.push({
      kind: 'change_order',
      sourceSystem: 'morf_local',
      sourceId: co.id,
      sourceTimestamp: nowIso,
      authorityRank: 'owner_confirmed',
      payload: {
        title: co.title,
        amountCents: safeCents(co.amount),
        currency: co.currency ?? 'USD',
        status: co.status,
        customerAccepted: co.status === 'approved',
        projectSourceId: co.project_id,
      },
    });
    if (co.project_id) {
      relationships.push({
        fromSourceSystem: 'morf_local', fromKind: 'change_order', fromSourceId: co.id,
        toSourceSystem: 'morf_local', toKind: 'project', toSourceId: co.project_id,
        relationType: 'modifies', relationshipKind: 'observed', confidence: 1,
      });
    }
  }
  for (const ex of expenses) {
    entities.push({
      kind: 'expense',
      sourceSystem: 'morf_local',
      sourceId: ex.id,
      sourceTimestamp: ex.spent_date ? new Date(ex.spent_date).toISOString() : nowIso,
      authorityRank: 'owner_confirmed',
      payload: {
        vendor: ex.vendor_name,
        amountCents: safeCents(ex.amount),
        expenseDate: ex.spent_date ?? null,
        currency: ex.currency ?? 'USD',
      },
    });
  }
  for (const so of salesOrders) {
    if (so.channel === 'stripe' && so.status === 'paid') {
      const amountCents = safeCents(so.total_amount);
      entities.push({
        kind: 'payment',
        sourceSystem: 'stripe',
        sourceId: so.id,
        sourceTimestamp: so.order_date ? new Date(so.order_date).toISOString() : nowIso,
        authorityRank: 'payment_processor',
        payload: {
          amountCents,
          unallocatedCents: amountCents,
          status: 'settled',
          currency: so.currency ?? 'USD',
          receivedDate: so.order_date ?? null,
        },
      });
    }
  }

  return ingestBusinessSnapshot(store, {
    sourceSystem: 'morf_local',
    batchLabel: 'local-store-bridge',
    entities,
    relationships,
    inferCrossSourceLinks: true,
  });
}

export async function resolveGraphConflict(
  store: OsStore,
  input: { conflictId: string; resolution: 'keep_existing' | 'accept_incoming'; resolvedBy: string },
): Promise<GraphConflict> {
  await ensureOsSchema(store);
  return inOsTx(store, async (tx) => {
    const [conflict] = await tx.query<{
      id: string;
      entity_id: string;
      entity_kind: BusinessEntityKind;
      field: string;
      authoritative_value: unknown;
      authoritative_source: string;
      incoming_value: unknown;
      incoming_source: string;
      incoming_source_id: string;
      incoming_provenance: Record<string, unknown> | string;
      status: string;
      detected_at: Date | string;
    }>(
      `SELECT id, entity_id, entity_kind, field, authoritative_value, authoritative_source,
              incoming_value, incoming_source, incoming_source_id, incoming_provenance, status, detected_at
         FROM morf_os_conflicts WHERE organization_id = $1 AND id = $2`,
      [tx.tenantId, input.conflictId],
    );
    if (!conflict) throw new Error(`Conflict ${input.conflictId} not found in tenant ${tx.tenantId}.`);
    if (conflict.status !== 'open') throw new Error(`Conflict ${input.conflictId} is already resolved (${conflict.status}).`);

    const nextStatus = input.resolution === 'accept_incoming' ? 'resolved_accept_incoming' : 'resolved_keep_existing';
    const resolvedAt = new Date().toISOString();

    if (input.resolution === 'accept_incoming') {
      const [entity] = await tx.query<{ payload_json: Record<string, unknown> | string; canonical_key: string; kind: string; source_timestamp: Date | string }>(
        `SELECT payload_json, canonical_key, kind, source_timestamp FROM morf_os_entities WHERE organization_id = $1 AND id = $2`,
        [tx.tenantId, conflict.entity_id],
      );
      if (entity) {
        const updatedPayload = { ...parseJson<Record<string, unknown>>(entity.payload_json), [conflict.field]: parseJson(conflict.incoming_value) };
        const nextHash = await sha256Hex(canonicalJson({
          kind: entity.kind,
          canonicalKey: entity.canonical_key,
          payload: updatedPayload,
          sourceTimestamp: toIso(entity.source_timestamp),
        }));
        await tx.query(
          `UPDATE morf_os_entities SET payload_json = $3::jsonb, content_hash = $4, authority_rank = 'owner_confirmed', version = version + 1
            WHERE organization_id = $1 AND id = $2`,
          [tx.tenantId, conflict.entity_id, JSON.stringify(updatedPayload), nextHash],
        );
      }
    }

    await tx.query(
      `UPDATE morf_os_conflicts SET status = $3, resolved_at = $4::timestamptz, resolved_by = $5
        WHERE organization_id = $1 AND id = $2`,
      [tx.tenantId, conflict.id, nextStatus, resolvedAt, input.resolvedBy],
    );

    const remaining = await tx.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM morf_os_conflicts WHERE organization_id = $1 AND entity_id = $2 AND status = 'open'`,
      [tx.tenantId, conflict.entity_id],
    );
    if ((remaining[0]?.count ?? 0) === 0) {
      await tx.query(
        `UPDATE morf_os_entities SET sync_status = 'synced' WHERE organization_id = $1 AND id = $2`,
        [tx.tenantId, conflict.entity_id],
      );
    }

    return {
      id: conflict.id,
      entityId: conflict.entity_id,
      entityKind: conflict.entity_kind,
      field: conflict.field,
      authoritativeValue: parseJson(conflict.authoritative_value),
      authoritativeSource: conflict.authoritative_source,
      incomingValue: parseJson(conflict.incoming_value),
      incomingSource: conflict.incoming_source,
      incomingSourceId: conflict.incoming_source_id,
      incomingProvenance: parseJson<Record<string, unknown>>(conflict.incoming_provenance),
      status: nextStatus,
      detectedAt: toIso(conflict.detected_at),
      resolvedAt,
      resolvedBy: input.resolvedBy,
    };
  });
}

export async function readBusinessGraph(store: OsSql): Promise<BusinessGraph> {
  await ensureOsSchema(store);
  const [entityRows, relRows, conflictRows, syncRows] = await Promise.all([
    store.query<{
      id: string;
      organization_id: string;
      kind: BusinessEntityKind;
      canonical_key: string;
      source_system: SourceSystem;
      source_id: string;
      source_timestamp: Date | string;
      imported_at: Date | string;
      authority_rank: AuthorityRank;
      sync_status: SyncStatus;
      content_hash: string;
      version: number;
      payload_json: Record<string, unknown> | string;
      provenance_json: SourceProvenance | string;
    }>(`SELECT * FROM morf_os_entities WHERE organization_id = $1 ORDER BY kind, source_timestamp, id`, [store.tenantId]),
    store.query<{
      id: string;
      from_entity_id: string;
      to_entity_id: string;
      relation_type: string;
      relationship_kind: RelationshipKind;
      confidence: number;
      evidence_json: Record<string, unknown> | string;
      source_system: SourceSystem;
    }>(`SELECT * FROM morf_os_relationships WHERE organization_id = $1 ORDER BY id`, [store.tenantId]),
    store.query<{
      id: string;
      entity_id: string;
      entity_kind: BusinessEntityKind;
      field: string;
      authoritative_value: unknown;
      authoritative_source: string;
      incoming_value: unknown;
      incoming_source: string;
      incoming_source_id: string;
      incoming_provenance: Record<string, unknown> | string;
      status: 'open' | 'resolved_keep_existing' | 'resolved_accept_incoming';
      detected_at: Date | string;
      resolved_at: Date | string | null;
      resolved_by: string | null;
    }>(`SELECT * FROM morf_os_conflicts WHERE organization_id = $1 ORDER BY detected_at, id`, [store.tenantId]),
    store.query<{ source_system: string; finished_at: Date | string; status: string }>(
      `SELECT DISTINCT ON (source_system) source_system, finished_at, status
         FROM morf_os_sync_runs WHERE organization_id = $1
        ORDER BY source_system, finished_at DESC`,
      [store.tenantId],
    ),
  ]);

  const countsByKind: Record<BusinessEntityKind, number> = {
    customer: 0, project: 0, invoice: 0, payment: 0, expense: 0,
    communication: 0, obligation: 0, policy: 0, subscription: 0, change_order: 0,
  };

  const entities: GraphEntity[] = entityRows.map((row) => {
    countsByKind[row.kind] = (countsByKind[row.kind] ?? 0) + 1;
    return {
      id: row.id,
      organizationId: row.organization_id,
      kind: row.kind,
      canonicalKey: row.canonical_key,
      sourceSystem: row.source_system,
      sourceId: row.source_id,
      sourceTimestamp: toIso(row.source_timestamp),
      importedAt: toIso(row.imported_at),
      authorityRank: row.authority_rank,
      syncStatus: row.sync_status,
      contentHash: row.content_hash,
      version: Number(row.version),
      payload: parseJson<Record<string, unknown>>(row.payload_json),
      provenance: parseJson<SourceProvenance>(row.provenance_json),
    };
  });

  const relationships: GraphRelationship[] = relRows.map((row) => ({
    id: row.id,
    fromEntityId: row.from_entity_id,
    toEntityId: row.to_entity_id,
    relationType: row.relation_type,
    relationshipKind: row.relationship_kind,
    confidence: Number(row.confidence),
    evidence: parseJson<Record<string, unknown>>(row.evidence_json),
    sourceSystem: row.source_system,
  }));

  const conflicts: GraphConflict[] = conflictRows.map((row) => ({
    id: row.id,
    entityId: row.entity_id,
    entityKind: row.entity_kind,
    field: row.field,
    authoritativeValue: parseJson(row.authoritative_value),
    authoritativeSource: row.authoritative_source,
    incomingValue: parseJson(row.incoming_value),
    incomingSource: row.incoming_source,
    incomingSourceId: row.incoming_source_id,
    incomingProvenance: parseJson<Record<string, unknown>>(row.incoming_provenance),
    status: row.status,
    detectedAt: toIso(row.detected_at),
    resolvedAt: row.resolved_at ? toIso(row.resolved_at) : null,
    resolvedBy: row.resolved_by,
  }));

  return {
    tenantId: store.tenantId,
    entities,
    relationships,
    conflicts,
    countsByKind,
    syncSources: syncRows.map((r) => ({ sourceSystem: r.source_system, lastSyncedAt: toIso(r.finished_at), status: r.status })),
    supportedSources: SUPPORTED_RECONSTRUCTION_SOURCES,
    unsupportedLimitations: RECONSTRUCTION_LIMITATIONS,
  };
}
