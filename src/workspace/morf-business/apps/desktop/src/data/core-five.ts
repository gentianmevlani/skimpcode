/**
 * The narrowed Morf: ONE screen, FIVE widgets, TWO features.
 *
 * These are the five universal bricks a service business actually runs on. Each
 * is a real widget from the contractor-os kit (same viewIds, same ISL views, same
 * renderers) — we did not invent new schema, we narrowed the catalog to the five
 * the owner approved and laid them out as one dashboard.
 *
 *   Feature 1 (ask)   — resolveMorph against this catalog; a question morphs the
 *                       matching widget into view from the local store.
 *   Feature 2 (write) — extractWrite + Volition-gated local writer; a change is
 *                       shown as a receipt and correctable.
 *
 * The full 17-widget contractorOsCatalog stays untouched in packages/widgets for
 * the generated-app path; this is the desktop's focused subset.
 */
import { contractorOsCatalog, DEFAULT_PRESET_ID } from '../../../../packages/widgets/src/index';
import type { HomeLayout, WidgetCatalog, WidgetSpec } from '../../../../packages/widgets/src/index';

/** The five sections of the single screen, in sidebar order. */
export type CoreSection = 'overview' | 'schedule' | 'customers' | 'estimates' | 'invoices' | 'money';

/** widgetId for each section's focused view; 'overview' shows the whole grid. */
export const CORE_FIVE_WIDGET_IDS = [
  'jobs_today',
  'customers_directory',
  'estimates_by_status',
  'unpaid_pay_apps',
  'revenue_this_month',
] as const;

export const CORE_SECTION_WIDGET: Readonly<Record<Exclude<CoreSection, 'overview'>, (typeof CORE_FIVE_WIDGET_IDS)[number]>> = {
  schedule: 'jobs_today',
  customers: 'customers_directory',
  estimates: 'estimates_by_status',
  invoices: 'unpaid_pay_apps',
  money: 'revenue_this_month',
};

export const CORE_SECTION_LABEL: Readonly<Record<CoreSection, string>> = {
  overview: 'Overview',
  schedule: 'Schedule',
  customers: 'Customers',
  estimates: 'Estimates',
  invoices: 'Invoices',
  money: 'Money',
};

function spec(id: (typeof CORE_FIVE_WIDGET_IDS)[number]): WidgetSpec {
  const found = contractorOsCatalog.widgets.find((w) => w.id === id);
  if (!found) throw new Error(`core-five: widget "${id}" is missing from the contractor-os kit`);
  if (id === 'revenue_this_month') return { ...found, title: 'Legacy billed work this month', emptyState: 'No legacy billed work in this range.' };
  if (id === 'unpaid_pay_apps') return { ...found, title: 'Legacy billing records not marked paid', emptyState: 'No legacy billing records without a paid status in this view. Review issued invoice balances in Invoices.' };
  return found;
}

/** The same five views and renderers, with local labels that distinguish legacy billing from actual funds. */
export const coreFiveCatalog: WidgetCatalog = Object.freeze({
  blueprintId: contractorOsCatalog.blueprintId,
  widgets: Object.freeze(CORE_FIVE_WIDGET_IDS.map(spec)) as unknown as WidgetSpec[],
});

/**
 * One dashboard. 4 columns; the money stat and today's schedule lead, the three
 * record tables below. Every one of the five is placed exactly once, so the kit's
 * validateLayout holds for this catalog.
 */
export const CORE_FIVE_LAYOUT: HomeLayout = Object.freeze({
  preset: DEFAULT_PRESET_ID,
  columns: 4 as const,
  placements: Object.freeze([
    { widgetId: 'revenue_this_month', x: 0, y: 0 },
    { widgetId: 'jobs_today', x: 1, y: 0 },
    { widgetId: 'customers_directory', x: 0, y: 2 },
    { widgetId: 'estimates_by_status', x: 2, y: 2 },
    { widgetId: 'unpaid_pay_apps', x: 0, y: 4 },
  ]) as HomeLayout['placements'],
}) as HomeLayout;
