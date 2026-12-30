/**
 * A ViewFetcher backed by the local PGlite store: it calls the emitted
 * `view_<id>(p_tenant_id, ...)` function and shapes the result the way the kit
 * expects (`assertViewResult`). This is the desktop's local counterpart to the
 * generated app's HTTP fetcher — same `ViewFetcher` contract, no network.
 */
import type { ViewFetcher, ViewResult } from '../../../../packages/widgets/src/index';

import type { LocalStore } from './local-store';
import { ViewFetchError, viewArgs } from './view-args';

/** PGlite returns `numeric`/bigint columns as bigint; the kit's renderers assume JS numbers (cents). */
function normalizeRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) {
    const value = row[key];
    if (typeof value === 'bigint' && !Number.isSafeInteger(Number(value))) throw new Error('A view total exceeds supported integer precision.');
    out[key] = typeof value === 'bigint' ? Number(value) : value;
  }
  return out;
}

export function createLocalViewFetcher(store: LocalStore): ViewFetcher {
  const byId = new Map(store.manifest.views.map((v) => [v.id, v]));
  return async ({ viewId, params }): Promise<ViewResult> => {
    const view = byId.get(viewId);
    if (!view) throw new ViewFetchError(`unknown view "${viewId}"`, viewId);
    const args = viewArgs(view, store.tenantId, params);
    const placeholders = args.map((_, i) => `$${i + 1}`).join(', ');
    let rows: Record<string, unknown>[];
    try {
      rows = (await store.query<Record<string, unknown>>(`SELECT * FROM view_${viewId}(${placeholders})`, args)).map(normalizeRow);
    } catch (error) {
      throw new ViewFetchError(`view "${viewId}" failed: ${(error as Error).message}`, viewId);
    }
    return {
      viewId,
      rows,
      asOf: new Date().toISOString(),
      provenance: {
        contractHash: store.contractHash || 'sha256:local',
        sqlHash: store.sqlHashes[viewId] || 'sha256:local',
        tenantId: store.tenantId,
        params,
      },
    } as ViewResult;
  };
}
