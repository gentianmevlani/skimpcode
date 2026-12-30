/**
 * The one home layout (per-customer layout is step 5). A 4-column grid; every
 * catalog widget placed once; DOM and focus order = reading order (row, then column).
 */
import type { HomeLayout, WidgetCatalog, WidgetSpec } from './types.js';
import { DEFAULT_PRESET_ID } from './preset-ids.js';

export const CONTRACTOR_OS_HOME_LAYOUT: HomeLayout = Object.freeze({
  preset: DEFAULT_PRESET_ID,
  columns: 4 as const,
  placements: Object.freeze([
    { widgetId: 'revenue_this_month', x: 0, y: 0 },
    { widgetId: 'jobs_today', x: 1, y: 0 },
    { widgetId: 'collected_this_month', x: 3, y: 0 },
    { widgetId: 'punch_open', x: 0, y: 1 },
    { widgetId: 'projects_by_status', x: 3, y: 1 },
    { widgetId: 'unpaid_pay_apps', x: 0, y: 2 },
    { widgetId: 'budget_vs_actual', x: 2, y: 2 },
    { widgetId: 'change_orders_pending', x: 0, y: 4 },
    { widgetId: 'open_rfis', x: 2, y: 4 },
    { widgetId: 'bids_due_this_week', x: 0, y: 6 },
    { widgetId: 'insurance_expiring', x: 2, y: 6 },
    { widgetId: 'latest_daily_log', x: 0, y: 7 },
    { widgetId: 'estimates_by_status', x: 0, y: 8 },
    { widgetId: 'customers_directory', x: 2, y: 8 },
    { widgetId: 'payroll_by_period', x: 0, y: 10 },
    { widgetId: 'materials_on_hand', x: 2, y: 10 },
    { widgetId: 'price_book', x: 0, y: 12 },
  ]) as HomeLayout['placements'],
}) as HomeLayout;

export interface PlacedWidget {
  spec: WidgetSpec;
  x: number;
  y: number;
}

/** Placements resolved against the catalog, in reading order (y, then x). */
export function orderedPlacements(layout: HomeLayout, catalog: WidgetCatalog): PlacedWidget[] {
  const byId = new Map(catalog.widgets.map((w) => [w.id, w]));
  const placed: PlacedWidget[] = [];
  for (const p of layout.placements) {
    const spec = byId.get(p.widgetId);
    if (spec) placed.push({ spec, x: p.x, y: p.y });
  }
  return placed.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** Every problem with a layout: unknown ids, duplicates, off-grid, overlaps, missing widgets. */
export function validateLayout(layout: HomeLayout, catalog: WidgetCatalog): string[] {
  const problems: string[] = [];
  const byId = new Map(catalog.widgets.map((w) => [w.id, w]));
  const seen = new Set<string>();
  const cells = new Map<string, string>();
  if (layout.columns !== 4) problems.push(`columns must be 4, got ${String(layout.columns)}`);
  for (const p of layout.placements) {
    const spec = byId.get(p.widgetId);
    if (!spec) {
      problems.push(`unknown widget "${p.widgetId}"`);
      continue;
    }
    if (seen.has(p.widgetId)) problems.push(`"${p.widgetId}" placed twice`);
    seen.add(p.widgetId);
    if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || p.x < 0 || p.y < 0) {
      problems.push(`"${p.widgetId}" has an invalid position`);
      continue;
    }
    if (p.x + spec.size.w > layout.columns) problems.push(`"${p.widgetId}" overflows the ${layout.columns}-column grid`);
    for (let dx = 0; dx < spec.size.w; dx++) {
      for (let dy = 0; dy < spec.size.h; dy++) {
        const key = `${p.x + dx},${p.y + dy}`;
        const other = cells.get(key);
        if (other) problems.push(`"${p.widgetId}" overlaps "${other}" at ${key}`);
        else cells.set(key, p.widgetId);
      }
    }
  }
  for (const w of catalog.widgets) if (!seen.has(w.id)) problems.push(`"${w.id}" is not placed`);
  return problems;
}
