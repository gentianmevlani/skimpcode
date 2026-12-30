/**
 * contractor-os widget catalog — the 12 frozen v1 widgets (superprompt table).
 * Each widget is a view over the contract: exactly one viewId, no formulas.
 * Money math lives in the views (ProjectFigures for budget_vs_actual).
 */
import type { ViewField, WidgetCatalog, WidgetSpec } from '../types.js';

export const CONTRACTOR_OS_BLUEPRINT_ID = 'contractor-os';

const widgets: WidgetSpec[] = [
  {
    id: 'jobs_today',
    title: 'Jobs today',
    kind: 'list',
    viewId: 'schedule_tasks_in_range',
    defaultParams: { range: 'today' },
    paramBindings: [{ param: 'range', from: 'user-range' }],
    fields: [
      { name: 'name', role: 'label' },
      { name: 'project_name', role: 'meta' },
      { name: 'finish_date', role: 'meta' },
      { name: 'percent_complete', role: 'value' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'Nothing is scheduled for today.',
    tags: ['jobs', 'schedule', 'today', 'tasks', 'crew', 'work', 'calendar'],
  },
  {
    id: 'revenue_this_month',
    title: 'Revenue this month',
    kind: 'stat',
    viewId: 'billed_by_month',
    defaultParams: { range: 'month' },
    paramBindings: [{ param: 'range', from: 'user-range' }],
    fields: [
      { name: 'billed', role: 'value' },
      { name: 'month', role: 'label' },
    ],
    size: { w: 1, h: 1 },
    emptyState: 'No pay applications billed this month yet.',
    tags: ['sales', 'revenue', 'billed', 'billing', 'invoiced', 'money', 'month', 'income'],
  },
  {
    id: 'collected_this_month',
    title: 'Collected this month',
    kind: 'stat',
    viewId: 'collected_by_month',
    defaultParams: { range: 'month' },
    paramBindings: [{ param: 'range', from: 'user-range' }],
    fields: [
      { name: 'collected', role: 'value' },
      { name: 'month', role: 'label' },
    ],
    size: { w: 1, h: 1 },
    emptyState: 'No payments collected this month yet.',
    tags: ['collected', 'payments', 'paid', 'cash', 'received', 'money', 'month', 'deposits'],
  },
  {
    id: 'unpaid_pay_apps',
    title: 'Unpaid pay apps',
    kind: 'table',
    viewId: 'pay_apps_outstanding',
    defaultParams: {},
    paramBindings: [],
    fields: [
      { name: 'application_number', role: 'label' },
      { name: 'project_name', role: 'meta' },
      { name: 'period_end_date', role: 'meta' },
      { name: 'amount_due', role: 'value' },
      { name: 'status', role: 'status' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'Every pay application is paid.',
    tags: ['unpaid', 'outstanding', 'owed', 'receivables', 'invoices', 'pay apps', 'money', 'overdue'],
  },
  {
    id: 'change_orders_pending',
    title: 'Change orders pending',
    kind: 'table',
    viewId: 'change_orders_by_status',
    defaultParams: { status: 'submitted' },
    paramBindings: [{ param: 'status', from: 'fixed' }],
    fields: [
      { name: 'title', role: 'label' },
      { name: 'project_name', role: 'meta' },
      { name: 'amount', role: 'value' },
      { name: 'schedule_days', role: 'meta' },
      { name: 'status', role: 'status' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No change orders are waiting on a decision.',
    tags: ['change orders', 'changes', 'pending', 'submitted', 'approval', 'scope', 'money'],
  },
  {
    id: 'open_rfis',
    title: 'Open RFIs',
    kind: 'table',
    viewId: 'rfis_by_status',
    defaultParams: { status: 'open' },
    paramBindings: [{ param: 'status', from: 'fixed' }],
    fields: [
      { name: 'subject', role: 'label' },
      { name: 'project_name', role: 'meta' },
      { name: 'due_date', role: 'meta' },
      { name: 'status', role: 'status' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No open RFIs.',
    tags: ['rfis', 'rfi', 'questions', 'open', 'requests for information', 'design'],
  },
  {
    id: 'projects_by_status',
    title: 'Projects by status',
    kind: 'status-board',
    viewId: 'project_status_counts',
    defaultParams: {},
    paramBindings: [],
    fields: [
      { name: 'status', role: 'status' },
      { name: 'project_count', role: 'value' },
    ],
    size: { w: 1, h: 1 },
    emptyState: 'No projects yet.',
    tags: ['projects', 'status', 'pipeline', 'active', 'overview'],
  },
  {
    id: 'budget_vs_actual',
    title: 'Budget vs actual',
    kind: 'bar',
    viewId: 'project_figures',
    defaultParams: {},
    paramBindings: [{ param: 'project', from: 'user-project' }],
    fields: [
      { name: 'name', role: 'x' },
      { name: 'budget', role: 'y' },
      { name: 'cost_to_date', role: 'y' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No project budgets recorded yet.',
    tags: ['budget', 'actual', 'cost', 'costs', 'spend', 'job cost', 'over budget', 'variance', 'money'],
  },
  {
    id: 'bids_due_this_week',
    title: 'Bids due this week',
    kind: 'list',
    viewId: 'bids_due_in_range',
    defaultParams: { range: 'week' },
    paramBindings: [{ param: 'range', from: 'user-range' }],
    fields: [
      { name: 'title', role: 'label' },
      { name: 'client_name', role: 'meta' },
      { name: 'due_date', role: 'meta' },
      { name: 'bid_amount', role: 'value' },
    ],
    size: { w: 2, h: 1 },
    emptyState: 'No bids are due this week.',
    tags: ['bids', 'bidding', 'estimates', 'proposals', 'due', 'week', 'deadlines', 'tender'],
  },
  {
    id: 'insurance_expiring',
    title: 'Insurance expiring',
    kind: 'list',
    viewId: 'subcontractor_insurance_expiring',
    defaultParams: { range: 'next_30d' },
    paramBindings: [{ param: 'range', from: 'fixed' }],
    fields: [
      { name: 'company_name', role: 'label' },
      { name: 'trade', role: 'meta' },
      { name: 'insurance_expiry_date', role: 'meta' },
    ],
    size: { w: 2, h: 1 },
    emptyState: 'No subcontractor insurance expires in the next 30 days.',
    tags: ['insurance', 'expiring', 'coi', 'certificates', 'subcontractors', 'subs', 'compliance'],
  },
  {
    id: 'punch_open',
    title: 'Open punch items',
    kind: 'stat',
    viewId: 'punch_items_open_count',
    defaultParams: {},
    paramBindings: [{ param: 'project', from: 'user-project' }],
    fields: [{ name: 'open_count', role: 'value' }],
    size: { w: 1, h: 1 },
    emptyState: 'No open punch items.',
    tags: ['punch', 'punch list', 'punch items', 'closeout', 'open', 'deficiencies'],
  },
  {
    id: 'latest_daily_log',
    title: 'Latest daily logs',
    kind: 'list',
    viewId: 'daily_logs_recent',
    defaultParams: { limit: 5 },
    paramBindings: [{ param: 'limit', from: 'fixed' }],
    fields: [
      { name: 'summary_of_work', role: 'label' },
      { name: 'project_name', role: 'meta' },
      { name: 'log_date', role: 'meta' },
      { name: 'crew_count', role: 'value' },
    ],
    size: { w: 4, h: 1 },
    emptyState: 'No daily logs recorded yet.',
    tags: ['daily log', 'daily logs', 'logs', 'site', 'diary', 'field', 'crew', 'weather', 'recent'],
  },
  {
    id: 'estimates_by_status',
    title: 'Estimates',
    kind: 'table',
    viewId: 'estimates_by_status',
    defaultParams: { status: 'submitted' },
    paramBindings: [{ param: 'status', from: 'fixed' }],
    fields: [
      { name: 'title', role: 'label' },
      { name: 'client_name', role: 'meta' },
      { name: 'due_date', role: 'meta' },
      { name: 'bid_amount', role: 'value' },
      { name: 'status', role: 'status' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No estimates in this stage.',
    tags: ['estimates', 'estimate', 'bids', 'bid', 'quotes', 'quote', 'proposals', 'proposal', 'pipeline', 'won', 'lost', 'money'],
  },
  {
    id: 'customers_directory',
    title: 'Customers',
    kind: 'list',
    viewId: 'customers_directory',
    defaultParams: { limit: 50 },
    paramBindings: [{ param: 'limit', from: 'fixed' }],
    fields: [
      { name: 'name', role: 'label' },
      { name: 'contact_name', role: 'meta' },
      { name: 'phone_number', role: 'meta' },
      { name: 'email_address', role: 'meta' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No customers yet.',
    tags: ['customers', 'customer', 'clients', 'client', 'contacts', 'contact', 'people', 'directory', 'accounts'],
  },
  {
    id: 'payroll_by_period',
    title: 'Payroll',
    kind: 'table',
    viewId: 'payroll_by_period',
    defaultParams: { limit: 50 },
    paramBindings: [{ param: 'limit', from: 'fixed' }],
    fields: [
      { name: 'worker_name', role: 'label' },
      { name: 'period_end_date', role: 'meta' },
      { name: 'hours', role: 'meta' },
      { name: 'gross_pay', role: 'value' },
      { name: 'status', role: 'status' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No payroll recorded yet.',
    tags: ['payroll', 'pay', 'wages', 'paycheck', 'crew', 'hours', 'timesheet', 'labor', 'money'],
  },
  {
    id: 'materials_on_hand',
    title: 'Materials',
    kind: 'table',
    viewId: 'materials_on_hand',
    defaultParams: { limit: 50 },
    paramBindings: [{ param: 'limit', from: 'fixed' }],
    fields: [
      { name: 'name', role: 'label' },
      { name: 'sku', role: 'meta' },
      { name: 'unit', role: 'meta' },
      { name: 'quantity_on_hand', role: 'value' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No materials in stock yet.',
    tags: ['materials', 'material', 'inventory', 'stock', 'supplies', 'on hand', 'warehouse', 'parts'],
  },
  {
    id: 'price_book',
    title: 'Price book',
    kind: 'list',
    viewId: 'price_book',
    defaultParams: { limit: 50 },
    paramBindings: [{ param: 'limit', from: 'fixed' }],
    fields: [
      { name: 'name', role: 'label' },
      { name: 'category', role: 'meta' },
      { name: 'unit', role: 'meta' },
      { name: 'unit_price', role: 'value' },
    ],
    size: { w: 2, h: 2 },
    emptyState: 'No price items yet.',
    tags: ['price book', 'prices', 'pricing', 'items', 'item', 'menu', 'catalog', 'services', 'rate card', 'line items'],
  },
];

export const contractorOsCatalog: WidgetCatalog = deepFreeze({
  blueprintId: CONTRACTOR_OS_BLUEPRINT_ID,
  widgets,
});

/**
 * The view fields each widget expects, by viewId — the shape Lane 1's emitted
 * ViewManifest must match (handoff lane-3-needs-lane-1.md). Renderers prefer the
 * real manifest entry; this is only the fallback so a Money field is never
 * shown as a raw integer when the manifest is not at hand.
 */
export const CONTRACTOR_OS_VIEW_FIELDS: Readonly<Record<string, readonly ViewField[]>> = deepFreeze({
  schedule_tasks_in_range: [
    { name: 'name', type: 'String', label: 'Task' },
    { name: 'project_name', type: 'String', label: 'Project' },
    { name: 'start_date', type: 'Date', label: 'Start' },
    { name: 'finish_date', type: 'Date', label: 'Finish' },
    { name: 'percent_complete', type: 'Int', unit: 'percent', label: 'Complete' },
  ],
  billed_by_month: [
    { name: 'month', type: 'Date', label: 'Month' },
    { name: 'billed', type: 'Money', unit: 'cents', label: 'Billed' },
  ],
  collected_by_month: [
    { name: 'month', type: 'Date', label: 'Month' },
    { name: 'collected', type: 'Money', unit: 'cents', label: 'Collected' },
  ],
  pay_apps_outstanding: [
    { name: 'application_number', type: 'String', label: 'Pay app' },
    { name: 'project_name', type: 'String', label: 'Project' },
    { name: 'period_end_date', type: 'Date', label: 'Period end' },
    { name: 'amount_due', type: 'Money', unit: 'cents', label: 'Amount due' },
    { name: 'status', type: 'Status', label: 'Status' },
  ],
  change_orders_by_status: [
    { name: 'title', type: 'String', label: 'Change order' },
    { name: 'project_name', type: 'String', label: 'Project' },
    { name: 'amount', type: 'Money', unit: 'cents', label: 'Amount' },
    { name: 'schedule_days', type: 'Int', unit: 'days', label: 'Schedule impact' },
    { name: 'status', type: 'Status', label: 'Status' },
  ],
  rfis_by_status: [
    { name: 'subject', type: 'String', label: 'RFI' },
    { name: 'project_name', type: 'String', label: 'Project' },
    { name: 'due_date', type: 'Date', label: 'Due' },
    { name: 'status', type: 'Status', label: 'Status' },
  ],
  project_status_counts: [
    { name: 'status', type: 'Status', label: 'Status' },
    { name: 'project_count', type: 'Int', label: 'Projects' },
  ],
  project_figures: [
    { name: 'name', type: 'String', label: 'Project' },
    { name: 'budget', type: 'Money', unit: 'cents', label: 'Budget' },
    { name: 'cost_to_date', type: 'Money', unit: 'cents', label: 'Cost to date' },
  ],
  bids_due_in_range: [
    { name: 'title', type: 'String', label: 'Bid' },
    { name: 'client_name', type: 'String', label: 'Client' },
    { name: 'due_date', type: 'Date', label: 'Due' },
    { name: 'bid_amount', type: 'Money', unit: 'cents', label: 'Amount' },
  ],
  subcontractor_insurance_expiring: [
    { name: 'company_name', type: 'String', label: 'Subcontractor' },
    { name: 'trade', type: 'String', label: 'Trade' },
    { name: 'insurance_expiry_date', type: 'Date', label: 'Expires' },
  ],
  punch_items_open_count: [{ name: 'open_count', type: 'Int', label: 'Open items' }],
  daily_logs_recent: [
    { name: 'log_date', type: 'Date', label: 'Date' },
    { name: 'project_name', type: 'String', label: 'Project' },
    { name: 'summary_of_work', type: 'String', label: 'Work' },
    { name: 'crew_count', type: 'Int', label: 'Crew' },
  ],
  estimates_by_status: [
    { name: 'title', type: 'String', label: 'Estimate' },
    { name: 'client_name', type: 'String', label: 'Customer' },
    { name: 'bid_amount', type: 'Money', unit: 'cents', label: 'Amount' },
    { name: 'estimated_cost', type: 'Money', unit: 'cents', label: 'Est. cost' },
    { name: 'due_date', type: 'Date', label: 'Due' },
    { name: 'status', type: 'Status', label: 'Status' },
  ],
  customers_directory: [
    { name: 'name', type: 'String', label: 'Customer' },
    { name: 'contact_name', type: 'String', label: 'Contact' },
    { name: 'email_address', type: 'String', label: 'Email' },
    { name: 'phone_number', type: 'String', label: 'Phone' },
  ],
  payroll_by_period: [
    { name: 'worker_name', type: 'String', label: 'Worker' },
    { name: 'period_end_date', type: 'Date', label: 'Period end' },
    { name: 'hours', type: 'Decimal', label: 'Hours' },
    { name: 'gross_pay', type: 'Money', unit: 'cents', label: 'Gross pay' },
    { name: 'status', type: 'Status', label: 'Status' },
  ],
  materials_on_hand: [
    { name: 'name', type: 'String', label: 'Material' },
    { name: 'sku', type: 'String', label: 'SKU' },
    { name: 'unit', type: 'String', label: 'Unit' },
    { name: 'quantity_on_hand', type: 'Decimal', label: 'On hand' },
    { name: 'unit_cost', type: 'Money', unit: 'cents', label: 'Unit cost' },
  ],
  price_book: [
    { name: 'name', type: 'String', label: 'Item' },
    { name: 'category', type: 'String', label: 'Category' },
    { name: 'unit', type: 'String', label: 'Unit' },
    { name: 'unit_price', type: 'Money', unit: 'cents', label: 'Unit price' },
  ],
});

export function getWidget(catalog: WidgetCatalog, widgetId: string): WidgetSpec | undefined {
  return catalog.widgets.find((w) => w.id === widgetId);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}
