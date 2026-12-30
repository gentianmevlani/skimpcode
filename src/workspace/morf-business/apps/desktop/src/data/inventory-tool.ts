import type { LocalStore } from './store-plan';
import type { WriteAuthorizer } from './local-writer';
import { extrasHash } from './extras-rules';
import { centsToMajor, majorToCents } from './money';

type Sql = Pick<LocalStore, 'query'>;
type Row = Record<string, unknown> & { id: string };
const LIMIT = 2_000_000_000;
const movementKinds: Readonly<Record<string, string | undefined>> = { 'receive-stock': 'receipt', 'release-reservation': 'release', 'return-stock': 'return', 'count-stock': 'count' };
const movementOperations: Readonly<Record<string, string | undefined>> = { receipt: 'receive-stock', release: 'release-reservation', return: 'return-stock', count: 'count-stock' };
const clean = (value: unknown, max = 500): string => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\p{Cc}\p{Cf}]/u.test(value)) throw new Error('A valid inventory value or evidence reference is required.');
  return value.trim();
};
export function inventoryQuantity(value: unknown, zero = false): number {
  if (typeof value !== 'string') throw new Error('Enter an exact quantity with at most three decimal places.');
  const match = /^(\d+)(?:\.(\d{1,3}))?$/.exec(value.trim());
  if (!match || match[1]!.length > 10) throw new Error('Enter an exact quantity with at most three decimal places.');
  const amount = Number(BigInt(match[1]!) * 1000n + BigInt((match[2] ?? '').padEnd(3, '0')));
  if (!Number.isSafeInteger(amount) || amount > LIMIT || amount < (zero ? 0 : 1)) throw new Error('Quantity must be positive and no greater than 2,000,000 units.');
  return amount;
}
export function formatInventoryQuantity(value: number): string {
  if (!Number.isSafeInteger(value)) throw new Error('The inventory quantity is imprecise.');
  const magnitude = Math.abs(value);
  return `${value < 0 ? '-' : ''}${Math.floor(magnitude / 1000)}${magnitude % 1000 ? `.${String(magnitude % 1000).padStart(3, '0').replace(/0+$/, '')}` : ''}`;
}
const millis = (value: unknown, signed = false): number => {
  if (typeof value !== 'number' || !Number.isInteger(value) || Math.abs(value) > LIMIT || !signed && value <= 0) throw new Error('A saved inventory quantity is invalid.');
  return value;
};
const savedQuantity = (value: unknown): number => inventoryQuantity(typeof value === 'number' || typeof value === 'string' ? String(value) : '', true);
const instant = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(value) ? value : new Date(String(value)).toISOString();
export interface InventoryReservationItem {
  id: string; materialId: string; projectId: string; job: string; quantity: string; remaining: string; consumed: string; released: string; fingerprint: string; evidenceReference: string;
}
export interface InventoryConsumptionItem {
  id: string; reservationId: string; materialId: string; job: string; quantity: string; returnable: string; fingerprint: string; evidenceReference: string;
}
export interface InventoryItem {
  id: string; name: string; sku: string; unit: string; tracked: boolean; onHand: string | null; reserved: string; available: string | null;
  reorderPoint: string | null; needsReorder: boolean; unitCostCents: number | null; currency: string; fingerprint: string; reason: string | null;
}
export interface InventoryState {
  kept: boolean; checkedAt: string; items: InventoryItem[]; jobs: { id: string; name: string; number: string }[];
  reservations: InventoryReservationItem[]; consumptions: InventoryConsumptionItem[];
  history: { id: string; materialId: string; material: string; kind: string; quantity: string; evidenceReference: string; recordedAt: string }[];
}
interface Ledger {
  materials: Row[]; bases: Row[]; reservations: Row[]; consumptions: Row[]; movements: Row[]; jobs: Row[]; workspaces: Row[]; receipts: Row[];
}

/** Shared deterministic inventory operations. No model, ordering service or payment effect. */
export function createInventoryTool(store: LocalStore, authorize: WriteAuthorizer) {
  const tenant = store.tenantId;
  async function ledger(tx: Sql): Promise<Ledger> {
    const materials = await tx.query<Row>('SELECT * FROM materials WHERE organization_id = $1 ORDER BY name, id', [tenant]);
    const bases = await tx.query<Row>(`SELECT *, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_order FROM inventory_stock_basises WHERE organization_id = $1 ORDER BY recorded_at, id`, [tenant]);
    const reservations = await tx.query<Row>(`SELECT *, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_order FROM inventory_reservations WHERE organization_id = $1 ORDER BY recorded_at, id`, [tenant]);
    const consumptions = await tx.query<Row>(`SELECT *, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_order FROM inventory_consumptions WHERE organization_id = $1 ORDER BY recorded_at, id`, [tenant]);
    const movements = await tx.query<Row>(`SELECT *, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_order FROM inventory_movements WHERE organization_id = $1 ORDER BY recorded_at, id`, [tenant]);
    const jobs = await tx.query<Row>('SELECT id, name, job_number FROM projects WHERE organization_id = $1 ORDER BY name, id', [tenant]);
    const workspaces = await tx.query<Row>(`SELECT *, to_char(kept_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_order FROM inventory_workspaces WHERE organization_id = $1 ORDER BY kept_at, id`, [tenant]);
    const receipts = await tx.query<Row>('SELECT * FROM inventory_operation_receipts WHERE organization_id = $1 ORDER BY recorded_at, id', [tenant]);
    return { materials, bases, reservations, consumptions, movements, jobs, workspaces, receipts };
  }
  const receiptError = () => new Error('A saved inventory receipt does not match its original stock history. Review the business records before continuing.');
  function receiptPayload(receipt: Row): string {
    if (clean(receipt.request_key, 120) !== receipt.request_key) throw receiptError();
    const parts = typeof receipt.payload_hash === 'string' ? /^v1:([a-f0-9]{64}):([a-f0-9]{64})$/.exec(receipt.payload_hash) : null;
    if (!parts) throw receiptError();
    return parts[1]!;
  }
  async function resultHistoryHash(rows: Ledger, operation: unknown, key: unknown, payloadHash: string, resultId: unknown): Promise<string> {
    let meaning: unknown[];
    const basisMeaning = (basis: Row) => [basis.id, basis.material_id, basis.quantity_millis, basis.unit_label, basis.evidence_reference, basis.observed_quantity, basis.recorded_order];
    if (operation === 'keep-tool') {
      const workspace = rows.workspaces.find((row) => row.id === resultId && row.slug === 'inventory');
      if (!workspace) throw receiptError();
      clean(workspace.contract_hash, 200);
      meaning = [workspace.id, workspace.slug, workspace.contract_hash, workspace.recorded_order];
    } else if (operation === 'create-material' || operation === 'adopt-stock') {
      const basis = rows.bases.find((row) => operation === 'create-material' ? row.material_id === resultId : row.id === resultId);
      if (!basis || !rows.materials.some((row) => row.id === basis.material_id)) throw receiptError();
      // Names, prices and the current stock projection may change; the original opening evidence cannot.
      meaning = basisMeaning(basis);
    } else if (operation === 'reserve-stock') {
      const reservation = rows.reservations.find((row) => row.id === resultId);
      if (!reservation) throw receiptError();
      meaning = [reservation.id, reservation.reference_key, reservation.content_hash, reservation.material_id, reservation.project_id, reservation.quantity_millis, reservation.evidence_reference, reservation.recorded_order];
    } else if (operation === 'consume-reservation') {
      const consumption = rows.consumptions.find((row) => row.id === resultId);
      if (!consumption) throw receiptError();
      meaning = [consumption.id, consumption.reference_key, consumption.content_hash, consumption.reservation_id, consumption.quantity_millis, consumption.evidence_reference, consumption.recorded_order];
    } else {
      const kind = movementKinds[String(operation)];
      const movement = rows.movements.find((row) => row.id === resultId && row.kind === kind);
      if (!kind || !movement) throw receiptError();
      meaning = [movement.id, movement.reference_key, movement.content_hash, movement.material_id, movement.reservation_id, movement.consumption_id, movement.kind, movement.quantity_millis, movement.counted_quantity_millis, movement.evidence_reference, movement.observed_quantity, movement.recorded_order];
    }
    return extrasHash(JSON.stringify(['inventory-operation-receipt-v1', tenant, key, operation, payloadHash, resultId, meaning]));
  }
  async function validateReceipts(rows: Ledger): Promise<void> {
    const results = new Set<string>();
    for (const receipt of rows.receipts) {
      const payloadHash = receiptPayload(receipt);
      const historyHash = await resultHistoryHash(rows, receipt.operation, receipt.request_key, payloadHash, receipt.result_id);
      if (receipt.payload_hash !== `v1:${payloadHash}:${historyHash}`) throw receiptError();
      results.add(`${receipt.operation}:${receipt.result_id}`);
    }
    // Every immutable source must retain the operation that established it, including after restore.
    if (rows.bases.some((row) => !results.has(`create-material:${row.material_id}`) && !results.has(`adopt-stock:${row.id}`))
      || rows.reservations.some((row) => !results.has(`reserve-stock:${row.id}`))
      || rows.consumptions.some((row) => !results.has(`consume-reservation:${row.id}`))
      || rows.workspaces.some((row) => !results.has(`keep-tool:${row.id}`))
      || rows.movements.some((row) => !results.has(`${movementOperations[String(row.kind)]}:${row.id}`))) throw receiptError();
  }
  async function snapshotRows(rows: Ledger): Promise<InventoryState> {
    const materialMap = new Map(rows.materials.map((row) => [row.id, row]));
    const basisMap = new Map(rows.bases.map((row) => [String(row.material_id), row]));
    const reservationMap = new Map(rows.reservations.map((row) => [row.id, row]));
    const consumptionMap = new Map(rows.consumptions.map((row) => [row.id, row]));
    const jobMap = new Map(rows.jobs.map((row) => [row.id, row]));
    if (basisMap.size !== rows.bases.length) throw new Error('Inventory has conflicting opening counts. Review its history.');
    for (const basis of rows.bases) {
      if (!materialMap.has(String(basis.material_id)) || millis(basis.quantity_millis, true) < 0 || !clean(basis.unit_label, 80) || !clean(basis.evidence_reference)) throw new Error('An inventory opening count has an unresolved identity.');
    }
    for (const reservation of rows.reservations) {
      if (!basisMap.has(String(reservation.material_id)) || !jobMap.has(String(reservation.project_id))) throw new Error('An inventory reservation references stock or a job outside this business.');
      millis(reservation.quantity_millis); clean(reservation.evidence_reference);
      if (reservation.reference_key !== await extrasHash(JSON.stringify(['reserve', reservation.material_id, reservation.project_id, reservation.evidence_reference])) || reservation.content_hash !== await extrasHash(JSON.stringify([reservation.material_id, reservation.project_id, reservation.quantity_millis, reservation.evidence_reference]))) throw new Error('A saved reservation failed its stock evidence check.');
    }
    for (const consumption of rows.consumptions) {
      if (!reservationMap.has(String(consumption.reservation_id))) throw new Error('Consumed stock references an unavailable reservation.');
      millis(consumption.quantity_millis); clean(consumption.evidence_reference);
      if (consumption.reference_key !== await extrasHash(JSON.stringify(['consume', consumption.reservation_id, consumption.evidence_reference])) || consumption.content_hash !== await extrasHash(JSON.stringify([consumption.reservation_id, consumption.quantity_millis, consumption.evidence_reference]))) throw new Error('A saved stock consumption failed its evidence check.');
    }
    for (const movement of rows.movements) {
      if (!basisMap.has(String(movement.material_id))) throw new Error('A stock movement references unavailable material.');
      clean(movement.evidence_reference);
      if (!['receipt', 'release', 'return', 'count'].includes(String(movement.kind))) throw new Error('A stock movement has an unsupported meaning.');
      millis(movement.quantity_millis, movement.kind === 'count');
      const reservation = movement.reservation_id ? reservationMap.get(String(movement.reservation_id)) : null;
      const consumption = movement.consumption_id ? consumptionMap.get(String(movement.consumption_id)) : null;
      if (movement.kind === 'release' ? !reservation || reservation.material_id !== movement.material_id || !!consumption : !!reservation) throw new Error('A stock release has an unresolved reservation.');
      if (movement.kind === 'return' ? !consumption || reservationMap.get(String(consumption.reservation_id))?.material_id !== movement.material_id : !!consumption) throw new Error('A stock return has an unresolved original consumption.');
      if (movement.kind === 'count' ? millis(movement.counted_quantity_millis, true) < 0 : movement.counted_quantity_millis !== null) throw new Error('A recorded stock count is invalid.');
      const subject = movement.kind === 'release' ? movement.reservation_id : movement.kind === 'return' ? movement.consumption_id : movement.material_id;
      const content = movement.kind === 'count' ? [movement.material_id, movement.counted_quantity_millis, movement.evidence_reference, movement.quantity_millis, movement.observed_quantity]
        : [subject, movement.quantity_millis, movement.evidence_reference];
      if (movement.reference_key !== await extrasHash(JSON.stringify([movement.kind, subject, movement.evidence_reference])) || movement.content_hash !== await extrasHash(JSON.stringify(content))) throw new Error('A saved inventory movement failed its evidence check.');
    }
    await validateReceipts(rows);
    const items: InventoryItem[] = [];
    for (const material of rows.materials) {
      const basis = basisMap.get(material.id);
      const reservations = rows.reservations.filter((row) => row.material_id === material.id);
      const consumptions = rows.consumptions.filter((row) => reservationMap.get(String(row.reservation_id))?.material_id === material.id);
      const movements = rows.movements.filter((row) => row.material_id === material.id);
      let reserved = 0, onHand: number | null = null, reason: string | null = null;
      if (basis) {
        for (const reservation of reservations) {
          const consumed = consumptions.filter((row) => row.reservation_id === reservation.id).reduce((sum, row) => sum + millis(row.quantity_millis), 0);
          const released = movements.filter((row) => row.kind === 'release' && row.reservation_id === reservation.id).reduce((sum, row) => sum + millis(row.quantity_millis), 0);
          const remaining = millis(reservation.quantity_millis) - consumed - released;
          if (remaining < 0) throw new Error('A reservation was consumed or released more than once. Review its inventory history.');
          reserved += remaining;
        }
        onHand = millis(basis.quantity_millis, true) + movements.reduce((sum, row) => sum + (row.kind === 'release' ? 0 : millis(row.quantity_millis, row.kind === 'count')), 0) - consumptions.reduce((sum, row) => sum + millis(row.quantity_millis), 0);
        if (!Number.isSafeInteger(onHand) || onHand < reserved || onHand > LIMIT || reserved > LIMIT) throw new Error('The inventory ledger has an invalid or overallocated balance.');
        if (String(material.unit ?? '') !== basis.unit_label) reason = 'The declared unit changed. Restore its original unit or review a unit conversion before using this stock.';
        else { try { if (savedQuantity(material.quantity_on_hand) !== onHand) reason = 'The shared stock count changed outside its inventory history. Record an evidenced physical recount.'; } catch { reason = 'The shared stock count needs an evidenced physical recount.'; } }
      } else { try { onHand = savedQuantity(material.quantity_on_hand); } catch { onHand = null; } reason = 'Establish an evidenced opening count and unit before reserving or moving this stock.'; }
      let cost: number | null = null, reorder: number | null = null;
      if (material.unit_cost !== null) { try { cost = majorToCents(material.unit_cost); } catch { cost = null; } }
      if (material.reorder_point !== null) { try { reorder = savedQuantity(material.reorder_point); } catch { reorder = null; } }
      // Bind the actual stock meaning, not driver object property order or unrelated catalog columns.
      const ordered = (values: unknown[][]) => values.sort((left, right) => String(left[0]).localeCompare(String(right[0])));
      const fingerprint = await extrasHash(JSON.stringify([
        [material.id, material.name, material.sku, material.unit, material.quantity_on_hand, material.unit_cost, material.currency, material.reorder_point],
        basis ? [basis.id, basis.quantity_millis, basis.unit_label, basis.evidence_reference, basis.observed_quantity] : null,
        ordered(reservations.map((row) => [row.id, row.project_id, row.quantity_millis, row.evidence_reference])),
        ordered(consumptions.map((row) => [row.id, row.reservation_id, row.quantity_millis, row.evidence_reference])),
        ordered(movements.map((row) => [row.id, row.kind, row.reservation_id, row.consumption_id, row.quantity_millis, row.counted_quantity_millis, row.evidence_reference, row.observed_quantity])),
      ]));
      items.push({ id: material.id, name: String(material.name), sku: String(material.sku ?? ''), unit: String(material.unit ?? ''), tracked: !!basis,
        onHand: onHand === null ? null : formatInventoryQuantity(onHand), reserved: formatInventoryQuantity(reserved), available: basis && onHand !== null ? formatInventoryQuantity(onHand - reserved) : null,
        reorderPoint: reorder === null ? null : formatInventoryQuantity(reorder), needsReorder: !!basis && !reason && reorder !== null && onHand! - reserved <= reorder,
        unitCostCents: cost, currency: String(material.currency ?? 'USD'), fingerprint, reason });
    }
    const reservations: InventoryReservationItem[] = rows.reservations.map((row) => {
      const consumed = rows.consumptions.filter((item) => item.reservation_id === row.id).reduce((sum, item) => sum + millis(item.quantity_millis), 0);
      const released = rows.movements.filter((item) => item.kind === 'release' && item.reservation_id === row.id).reduce((sum, item) => sum + millis(item.quantity_millis), 0);
      return { id: row.id, materialId: String(row.material_id), projectId: String(row.project_id), job: String(jobMap.get(String(row.project_id))!.name), quantity: formatInventoryQuantity(millis(row.quantity_millis)), consumed: formatInventoryQuantity(consumed), released: formatInventoryQuantity(released), remaining: formatInventoryQuantity(millis(row.quantity_millis) - consumed - released), evidenceReference: String(row.evidence_reference), fingerprint: items.find((item) => item.id === row.material_id)!.fingerprint };
    });
    const consumptions: InventoryConsumptionItem[] = rows.consumptions.map((row) => {
      const reservation = reservationMap.get(String(row.reservation_id))!;
      const returned = rows.movements.filter((item) => item.kind === 'return' && item.consumption_id === row.id).reduce((sum, item) => sum + millis(item.quantity_millis), 0);
      if (returned > millis(row.quantity_millis)) throw new Error('More stock was returned than the original consumption.');
      return { id: row.id, reservationId: reservation.id, materialId: String(reservation.material_id), job: String(jobMap.get(String(reservation.project_id))!.name), quantity: formatInventoryQuantity(millis(row.quantity_millis)), returnable: formatInventoryQuantity(millis(row.quantity_millis) - returned), fingerprint: items.find((item) => item.id === reservation.material_id)!.fingerprint, evidenceReference: String(row.evidence_reference) };
    });
    const events: Row[] = [...rows.bases.map((row): Row => ({ ...row, kind: 'opening-count' })), ...rows.reservations.map((row): Row => ({ ...row, kind: 'reserve' })), ...rows.movements, ...rows.consumptions.map((row): Row => ({ ...row, material_id: reservationMap.get(String(row.reservation_id))!.material_id, kind: 'consume' }))];
    const history = events.map((row) => ({
      id: row.id, materialId: String(row.material_id), material: String(materialMap.get(String(row.material_id))!.name), kind: String(row.kind), quantity: formatInventoryQuantity(Number(row.quantity_millis)), evidenceReference: String(row.evidence_reference), recordedAt: instant(row.recorded_order ?? row.recorded_at),
    })).sort((a, b) => b.recordedAt.localeCompare(a.recordedAt) || b.id.localeCompare(a.id));
    const kept = rows.workspaces.some((row) => row.slug === 'inventory');
    return { kept, checkedAt: new Date().toISOString(), items, jobs: rows.jobs.map((row) => ({ id: row.id, name: String(row.name), number: String(row.job_number) })), reservations, consumptions, history };
  }
  const snapshot = async (tx: Sql) => snapshotRows(await ledger(tx));
  async function write(operation: string, requestId: string, values: Record<string, unknown>, perform: (tx: Sql) => Promise<string>): Promise<string> {
    const key = clean(requestId, 120), payloadHash = await extrasHash(JSON.stringify([operation, values]));
    const verdict = await authorize({ entity: 'InventoryOperation', op: 'insert', values: { operation, requestKey: key, ...values } }, { tenantId: tenant });
    if (!verdict.allowed) throw new Error(verdict.reason ?? 'This inventory operation was denied.');
    if (!store.transaction) throw new Error('Inventory operations require an atomic business store.');
    return store.transaction(async (tx) => {
      const [prior] = await tx.query<Row>('SELECT * FROM inventory_operation_receipts WHERE organization_id = $1 AND request_key = $2', [tenant, key]);
      if (prior) {
        if (prior.operation !== operation || receiptPayload(prior) !== payloadHash) throw new Error('This request ID belongs to another inventory operation or payload.');
        await snapshot(tx);
        return String(prior.result_id);
      }
      const id = await perform(tx);
      const rows = await ledger(tx), receiptId = crypto.randomUUID();
      const binding = `v1:${payloadHash}:${await resultHistoryHash(rows, operation, key, payloadHash, id)}`;
      rows.receipts.push({ id: receiptId, request_key: key, operation, payload_hash: binding, result_id: id, organization_id: tenant });
      await snapshotRows(rows);
      await tx.query('INSERT INTO inventory_operation_receipts (id, request_key, operation, payload_hash, result_id, recorded_at, organization_id) VALUES ($1, $2, $3, $4, $5, clock_timestamp(), $6)', [receiptId, key, operation, binding, id, tenant]);
      return id;
    });
  }
  async function item(tx: Sql, materialId: string, expected?: string, allowReview = false) {
    const state = await snapshot(tx), found = state.items.find((row) => row.id === materialId);
    if (!found) throw new Error('This material is not available in this business.');
    if (expected && found.fingerprint !== expected) throw new Error('This stock changed. Review its current records before continuing.');
    if (!allowReview && found.reason) throw new Error(found.reason);
    return { state, found };
  }
  async function project(tx: Sql, projectId: string) {
    if (!(await tx.query('SELECT id FROM projects WHERE id = $1 AND organization_id = $2', [projectId, tenant])).length) throw new Error('This job is not available in this business.');
  }
  async function projectStock(tx: Sql, materialId: string, quantity: number) {
    await tx.query('UPDATE materials SET quantity_on_hand = $1 WHERE id = $2 AND organization_id = $3', [formatInventoryQuantity(quantity), materialId, tenant]);
  }
  const read = () => store.transaction ? store.transaction(snapshot) : snapshot(store);
  function keep(requestId: string) {
    return write('keep-tool', requestId, {}, async (tx) => {
      const [prior] = await tx.query<{ id: string }>('SELECT id FROM inventory_workspaces WHERE organization_id = $1 AND slug = $2', [tenant, 'inventory']);
      return prior?.id ?? (await tx.query<{ id: string }>('INSERT INTO inventory_workspaces (id, slug, contract_hash, kept_at, organization_id) VALUES (gen_random_uuid(), $1, $2, clock_timestamp(), $3) RETURNING id', ['inventory', store.contractHash, tenant]))[0]!.id;
    });
  }
  function createMaterial(input: { name: string; sku?: string; unit: string; openingQuantity: string; evidenceReference: string; unitCostCents?: number }, requestId: string) {
    const name = clean(input.name, 200), sku = input.sku?.trim() ? clean(input.sku, 100) : null, unit = clean(input.unit, 80), quantity = inventoryQuantity(input.openingQuantity, true), evidence = clean(input.evidenceReference);
    const cost = input.unitCostCents === undefined ? null : centsToMajor(input.unitCostCents);
    if (input.unitCostCents !== undefined && input.unitCostCents < 0) throw new Error('Unit cost must not be negative.');
    return write('create-material', requestId, { name, sku, unit, quantity, evidence, cost }, async (tx) => {
      if (sku && (await tx.query('SELECT id FROM materials WHERE organization_id = $1 AND lower(sku) = lower($2)', [tenant, sku])).length) throw new Error('This SKU already exists. Open that material instead.');
      const material = (await tx.query<{ id: string }>('INSERT INTO materials (id, name, sku, unit, quantity_on_hand, unit_cost, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6) RETURNING id', [name, sku, unit, formatInventoryQuantity(quantity), cost, tenant]))[0]!;
      await tx.query('INSERT INTO inventory_stock_basises (id, material_id, quantity_millis, unit_label, evidence_reference, observed_quantity, recorded_at, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, NULL, clock_timestamp(), $5)', [material.id, quantity, unit, evidence, tenant]);
      return material.id;
    });
  }
  function adoptStock(materialId: string, input: { quantity: string; unit: string; evidenceReference: string }, requestId: string, expected?: string) {
    const quantity = inventoryQuantity(input.quantity, true), unit = clean(input.unit, 80), evidence = clean(input.evidenceReference);
    return write('adopt-stock', requestId, { materialId, quantity, unit, evidence, expected }, async (tx) => {
      const { found } = await item(tx, materialId, expected, true);
      if (found.tracked) throw new Error('This material already has an opening count. Record a physical recount instead.');
      if (found.unit && found.unit !== unit) throw new Error('The existing material uses a different unit. Review its meaning before establishing stock.');
      const [before] = await tx.query<Row>('SELECT quantity_on_hand FROM materials WHERE id = $1 AND organization_id = $2', [materialId, tenant]);
      const basis = (await tx.query<{ id: string }>('INSERT INTO inventory_stock_basises (id, material_id, quantity_millis, unit_label, evidence_reference, observed_quantity, recorded_at, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, clock_timestamp(), $6) RETURNING id', [materialId, quantity, unit, evidence, before!.quantity_on_hand === null ? null : String(before!.quantity_on_hand), tenant]))[0]!;
      await tx.query('UPDATE materials SET quantity_on_hand = $1, unit = $2 WHERE id = $3 AND organization_id = $4', [formatInventoryQuantity(quantity), unit, materialId, tenant]);
      return basis.id;
    });
  }
  async function priorSource(tx: Sql, kind: 'movement' | 'reservation' | 'consumption', key: string, hash: string) {
    const sql = { movement: 'SELECT id, content_hash FROM inventory_movements WHERE organization_id = $1 AND reference_key = $2', reservation: 'SELECT id, content_hash FROM inventory_reservations WHERE organization_id = $1 AND reference_key = $2', consumption: 'SELECT id, content_hash FROM inventory_consumptions WHERE organization_id = $1 AND reference_key = $2' }[kind];
    const [prior] = await tx.query<{ id: string; content_hash: string }>(sql, [tenant, key]);
    if (prior && prior.content_hash !== hash) throw new Error('This stock evidence reference already belongs to a different quantity or operation.');
    return prior?.id;
  }
  function receiveStock(materialId: string, input: { quantity: string; evidenceReference: string }, requestId: string, expected?: string) {
    const quantity = inventoryQuantity(input.quantity), evidence = clean(input.evidenceReference);
    return write('receive-stock', requestId, { materialId, quantity, evidence, expected }, async (tx) => {
      const key = await extrasHash(JSON.stringify(['receipt', materialId, evidence])), hash = await extrasHash(JSON.stringify([materialId, quantity, evidence]));
      const prior = await priorSource(tx, 'movement', key, hash); if (prior) return prior;
      const { found } = await item(tx, materialId, expected), next = inventoryQuantity(found.onHand!, true) + quantity;
      if (next > LIMIT) throw new Error('The received stock exceeds the supported quantity limit.');
      const movement = (await tx.query<{ id: string }>('INSERT INTO inventory_movements (id, reference_key, content_hash, material_id, kind, quantity_millis, evidence_reference, recorded_at, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, clock_timestamp(), $7) RETURNING id', [key, hash, materialId, 'receipt', quantity, evidence, tenant]))[0]!;
      await projectStock(tx, materialId, next); return movement.id;
    });
  }
  function reserveStock(materialId: string, input: { projectId: string; quantity: string; evidenceReference: string }, requestId: string, expected?: string) {
    const projectId = clean(input.projectId, 100), quantity = inventoryQuantity(input.quantity), evidence = clean(input.evidenceReference);
    return write('reserve-stock', requestId, { materialId, projectId, quantity, evidence, expected }, async (tx) => {
      const key = await extrasHash(JSON.stringify(['reserve', materialId, projectId, evidence])), hash = await extrasHash(JSON.stringify([materialId, projectId, quantity, evidence]));
      const prior = await priorSource(tx, 'reservation', key, hash); if (prior) return prior;
      const { found } = await item(tx, materialId, expected); await project(tx, projectId);
      if (quantity > inventoryQuantity(found.available!, true)) throw new Error('This reservation exceeds available stock.');
      return (await tx.query<{ id: string }>('INSERT INTO inventory_reservations (id, reference_key, content_hash, material_id, project_id, quantity_millis, evidence_reference, recorded_at, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, clock_timestamp(), $7) RETURNING id', [key, hash, materialId, projectId, quantity, evidence, tenant]))[0]!.id;
    });
  }
  async function appendMovement(tx: Sql, value: { key: string; hash: string; materialId: string; kind: string; quantity: number; reference: string; reservationId?: string; consumptionId?: string; counted?: number; observed?: string | null }) {
    return (await tx.query<{ id: string }>('INSERT INTO inventory_movements (id, reference_key, content_hash, material_id, reservation_id, consumption_id, kind, quantity_millis, counted_quantity_millis, evidence_reference, observed_quantity, recorded_at, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, clock_timestamp(), $11) RETURNING id', [value.key, value.hash, value.materialId, value.reservationId ?? null, value.consumptionId ?? null, value.kind, value.quantity, value.counted ?? null, value.reference, value.observed ?? null, tenant]))[0]!.id;
  }
  function consumeReservation(reservationId: string, input: { quantity: string; evidenceReference: string }, requestId: string, expected?: string) {
    const quantity = inventoryQuantity(input.quantity), evidence = clean(input.evidenceReference);
    return write('consume-reservation', requestId, { reservationId, quantity, evidence, expected }, async (tx) => {
      const key = await extrasHash(JSON.stringify(['consume', reservationId, evidence])), hash = await extrasHash(JSON.stringify([reservationId, quantity, evidence]));
      const prior = await priorSource(tx, 'consumption', key, hash); if (prior) return prior;
      const state = await snapshot(tx), reservation = state.reservations.find((row) => row.id === reservationId);
      if (!reservation) throw new Error('This stock reservation is not available in this business.');
      const { found } = await item(tx, reservation.materialId, expected);
      if (quantity > inventoryQuantity(reservation.remaining, true)) throw new Error('Consumption exceeds the remaining reservation.');
      const consumption = (await tx.query<{ id: string }>('INSERT INTO inventory_consumptions (id, reference_key, content_hash, reservation_id, quantity_millis, evidence_reference, recorded_at, organization_id) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, clock_timestamp(), $6) RETURNING id', [key, hash, reservationId, quantity, evidence, tenant]))[0]!;
      await projectStock(tx, reservation.materialId, inventoryQuantity(found.onHand!, true) - quantity); return consumption.id;
    });
  }
  function releaseReservation(reservationId: string, input: { quantity: string; evidenceReference: string }, requestId: string, expected?: string) {
    const quantity = inventoryQuantity(input.quantity), evidence = clean(input.evidenceReference);
    return write('release-reservation', requestId, { reservationId, quantity, evidence, expected }, async (tx) => {
      const key = await extrasHash(JSON.stringify(['release', reservationId, evidence])), hash = await extrasHash(JSON.stringify([reservationId, quantity, evidence]));
      const prior = await priorSource(tx, 'movement', key, hash); if (prior) return prior;
      const state = await snapshot(tx), reservation = state.reservations.find((row) => row.id === reservationId);
      if (!reservation) throw new Error('This stock reservation is not available in this business.');
      await item(tx, reservation.materialId, expected);
      if (quantity > inventoryQuantity(reservation.remaining, true)) throw new Error('Release exceeds the remaining reservation.');
      return appendMovement(tx, { key, hash, materialId: reservation.materialId, reservationId, kind: 'release', quantity, reference: evidence });
    });
  }
  function returnStock(consumptionId: string, input: { quantity: string; evidenceReference: string }, requestId: string, expected?: string) {
    const quantity = inventoryQuantity(input.quantity), evidence = clean(input.evidenceReference);
    return write('return-stock', requestId, { consumptionId, quantity, evidence, expected }, async (tx) => {
      const key = await extrasHash(JSON.stringify(['return', consumptionId, evidence])), hash = await extrasHash(JSON.stringify([consumptionId, quantity, evidence]));
      const prior = await priorSource(tx, 'movement', key, hash); if (prior) return prior;
      const state = await snapshot(tx), consumption = state.consumptions.find((row) => row.id === consumptionId);
      if (!consumption) throw new Error('The original stock consumption is not available in this business.');
      const { found } = await item(tx, consumption.materialId, expected);
      if (quantity > inventoryQuantity(consumption.returnable, true)) throw new Error('The return exceeds its original consumption after previous returns.');
      const next = inventoryQuantity(found.onHand!, true) + quantity;
      if (next > LIMIT) throw new Error('The return exceeds the supported stock quantity limit.');
      const id = await appendMovement(tx, { key, hash, materialId: consumption.materialId, consumptionId, kind: 'return', quantity, reference: evidence });
      await projectStock(tx, consumption.materialId, next); return id;
    });
  }
  function countStock(materialId: string, input: { quantity: string; evidenceReference: string }, requestId: string, expected?: string) {
    const quantity = inventoryQuantity(input.quantity, true), evidence = clean(input.evidenceReference);
    return write('count-stock', requestId, { materialId, quantity, evidence, expected }, async (tx) => {
      const key = await extrasHash(JSON.stringify(['count', materialId, evidence]));
      const [prior] = await tx.query<Row>('SELECT * FROM inventory_movements WHERE organization_id = $1 AND reference_key = $2', [tenant, key]);
      if (prior) {
        const priorHash = await extrasHash(JSON.stringify([materialId, quantity, evidence, prior.quantity_millis, prior.observed_quantity]));
        if (prior.content_hash !== priorHash || prior.counted_quantity_millis !== quantity) throw new Error('This stock evidence reference already belongs to a different quantity or operation.');
        return prior.id;
      }
      const { found } = await item(tx, materialId, expected, true);
      if (!found.tracked || found.onHand === null) throw new Error('Establish the opening count before recording a later physical recount.');
      if (found.reason?.startsWith('The declared unit changed')) throw new Error(found.reason);
      if (quantity < inventoryQuantity(found.reserved, true)) throw new Error('A physical count cannot be less than stock already reserved. Resolve the reservations first.');
      const [before] = await tx.query<Row>('SELECT quantity_on_hand FROM materials WHERE id = $1 AND organization_id = $2', [materialId, tenant]);
      const delta = quantity - inventoryQuantity(found.onHand, true), observed = before!.quantity_on_hand === null ? null : String(before!.quantity_on_hand);
      const hash = await extrasHash(JSON.stringify([materialId, quantity, evidence, delta, observed]));
      const id = await appendMovement(tx, { key, hash, materialId, kind: 'count', quantity: delta, counted: quantity, reference: evidence, observed });
      await projectStock(tx, materialId, quantity); return id;
    });
  }
  async function validateIntegrity() {
    const state = await read();
    if (state.items.some((row) => row.tracked && row.reason)) throw new Error('Saved inventory does not reconcile with its shared Material records. Review its physical counts and units.');
  }
  return { read, validateIntegrity, keep, createMaterial, adoptStock, receiveStock, reserveStock, consumeReservation, releaseReservation, returnStock, countStock };
}
export type InventoryTool = ReturnType<typeof createInventoryTool>;
