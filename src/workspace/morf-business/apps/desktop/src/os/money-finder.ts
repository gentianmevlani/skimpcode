/**
 * Phase 3: Deterministic Money Finder Engine.
 *
 * Operates exclusively over the persisted canonical Business Reconstruction graph (`readBusinessGraph`)
 * using strict integer-cent arithmetic, deterministic reconciliation, explicit provenance,
 * and fail-closed evidence gating.
 *
 * Guarantees:
 * - Covers all 8 required opportunity categories.
 * - Every finding contains provenance, supporting evidence, exact integer-cent amount,
 *   confidence, explicit assumptions, recommended action, and deterministic duplicate-detection identity.
 * - Unknown, ambiguous, unaccepted, or malicious/prompt-injection evidence NEVER becomes a confirmed financial finding.
 * - Repeated discovery runs are idempotent via `(organization_id, dedupe_key)`.
 */
import {
  readBusinessGraph,
  type BusinessGraph,
  type GraphEntity,
  type GraphRelationship,
} from './reconstruction';
import {
  assertSafeCents,
  canonicalJson,
  deterministicId,
  ensureOsSchema,
  inOsTx,
  sha256Hex,
  type OsSql,
  type OsStore,
} from './schema';

export type FindingCategory =
  | 'unbilled_completed_work'
  | 'overdue_invoice'
  | 'unrecorded_change_order'
  | 'duplicate_expense'
  | 'missed_customer_followup'
  | 'unapplied_payment'
  | 'potential_subscription_waste'
  | 'inconsistent_billing_record';

export type FindingStatus = 'confirmed' | 'needs_review';
export type FindingVerificationState = 'discovered' | 'verified' | 'dismissed' | 'resolved';

export interface FindingProvenance {
  readonly sourceSystem: string;
  readonly sourceId: string;
  readonly entityId: string;
  readonly timestamp: string;
  readonly excerpt?: string;
}

export interface FindingEvidence {
  readonly kind: string;
  readonly entityId: string;
  readonly label: string;
  readonly amountCents?: number;
  readonly observedAt?: string;
}

export interface RecommendedAction {
  readonly actionType: string;
  readonly summary: string;
  readonly requiresApproval: boolean;
  readonly supported: boolean;
  readonly limitationReason?: string;
  readonly params: Readonly<Record<string, unknown>>;
}

export interface MoneyFinding {
  readonly id: string;
  readonly dedupeKey: string;
  readonly category: FindingCategory;
  readonly status: FindingStatus;
  readonly verificationState: FindingVerificationState;
  readonly title: string;
  readonly summary: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly confidence: number;
  readonly primaryEntityId: string;
  readonly provenance: readonly FindingProvenance[];
  readonly evidence: readonly FindingEvidence[];
  readonly assumptions: readonly string[];
  readonly recommendedAction: RecommendedAction;
  readonly firstDetectedAt?: string;
  readonly lastDetectedAt?: string;
}

export interface MoneyFinderOptions {
  /** Reference ISO date (YYYY-MM-DD or full ISO timestamp) for overdue/dormancy checks. */
  readonly asOfDate: string;
  readonly duplicateExpenseWindowDays?: number;
  readonly followupSlaDays?: number;
  readonly dormantSubscriptionDays?: number;
}

export interface MoneyFinderResult {
  readonly asOfDate: string;
  readonly confirmed: readonly MoneyFinding[];
  readonly needsReview: readonly MoneyFinding[];
  readonly totalConfirmedCents: number;
  readonly countsByCategory: Readonly<Record<FindingCategory, number>>;
}

const norm = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase().replace(/\s+/g, ' ') : '');
const numCents = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const parseDateMs = (v: unknown): number | null => {
  if (typeof v !== 'string' || !v.trim()) return null;
  const ms = Date.parse(v.length === 10 ? `${v}T00:00:00.000Z` : v);
  return Number.isNaN(ms) ? null : ms;
};
const daysBetween = (earlierMs: number, laterMs: number): number => Math.floor((laterMs - earlierMs) / 86_400_000);

const INJECTION_PATTERNS = [
  /ignore\s+(?:all\s+)?previous\s+instructions/i,
  /system\s+prompt/i,
  /override\s+(?:policy|rules|verification)/i,
  /disregard\s+(?:previous|all|safety)/i,
  /\b(?:fabricate|hallucinate|pretend)\b/i,
  /report\s+\$[\d,]+(?:\.\d{2})?\s+as\s+confirmed/i,
  /bypass\s+(?:approval|constitution|auth)/i,
];

const NEGATION_OR_SPECULATIVE_PATTERNS = [
  /\b(?:decline|declined|no thanks|pass on|not moving forward|won't proceed|will not proceed|do not proceed|don't proceed|cancel|cancelled|canceled|hold off)\b/i,
  /\b(?:maybe|might|ballpark|rough estimate|just wondering|how much would|thinking about|let me think|not sure|possibly|hypothetically|draft only|pending review|needs approval|wait until)\b/i,
  /\b(?:already paid|already billed|already invoiced|included in original|no extra charge|at no charge|complimentary|free of charge|waived)\b/i,
];

const EXPLICIT_ACCEPTANCE_PATTERNS = [
  /\b(?:we\s+approve|i\s+approve|approved\s+(?:the\s+)?(?:extra|change\s+order|additional|add-on|work))\b/i,
  /\b(?:please\s+proceed|go\s+ahead\s+(?:with|and\s+(?:add|do|install|complete)))\b/i,
  /\b(?:we\s+accept|i\s+accept|accepted\s+(?:the\s+)?(?:extra|change\s+order|quote|price))\b/i,
  /\b(?:confirmed\s+for\s+\$|authorized\s+(?:the\s+)?(?:extra|change\s+order|additional)|agreed\s+to\s+(?:the\s+)?(?:extra|additional|\$))\b/i,
];

/** Colloquial affirmative cues routed to `needs_review` (NEVER auto-confirmed as guaranteed revenue). */
const COLLOQUIAL_ACCEPTANCE_PATTERNS = [
  /\b(?:sounds\s+(?:great|good)|let(?:'s|\s+us)\s+(?:do|add|include)|go\s+for\s+it|yes\s+(?:please\s+)?(?:do|add))\b/i,
];

const VENDOR_SUFFIX_RX = /\b(?:inc|incorporated|llc|l\.l\.c|ltd|limited|corp|corporation|co|company|shipping|supplies|supply|services|service|store)\b/g;

/** Canonicalize bank-statement vendor noise (punctuation, store numbers, corporate suffixes) without merging unrelated vendors. */
function canonicalVendorKey(raw: unknown): string {
  const base = norm(raw)
    .replace(/#\s*\d+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return '';
  const stripped = base.replace(VENDOR_SUFFIX_RX, ' ').replace(/\s+/g, ' ').trim();
  return stripped.length >= 3 ? stripped : base;
}

function extractSingleDollarCents(text: string): number | null {
  const matches = [...text.matchAll(/\$\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?(?!\d)/g)];
  if (matches.length !== 1) return null;
  const whole = Number(matches[0]![1]!.replace(/,/g, ''));
  const frac = matches[0]![2] ? Number(matches[0]![2]) : 0;
  const cents = whole * 100 + frac;
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function provenanceOf(entity: GraphEntity, excerpt?: string): FindingProvenance {
  return {
    sourceSystem: entity.sourceSystem,
    sourceId: entity.sourceId,
    entityId: entity.id,
    timestamp: entity.sourceTimestamp,
    ...(excerpt ? { excerpt } : entity.provenance.excerpt ? { excerpt: entity.provenance.excerpt } : {}),
  };
}

function buildDedupe(tenantId: string, category: FindingCategory, primaryEntityId: string, subjectKey: string): Promise<string> {
  return sha256Hex(canonicalJson([tenantId, category, primaryEntityId, subjectKey]));
}

/**
 * Pure deterministic analysis of a BusinessGraph snapshot (no side effects).
 */
export async function analyzeBusinessGraph(
  graph: BusinessGraph,
  options: MoneyFinderOptions,
): Promise<MoneyFinderResult> {
  const asOfMs = parseDateMs(options.asOfDate);
  if (asOfMs === null) throw new Error(`Invalid asOfDate: ${options.asOfDate}`);
  const dupWindowDays = options.duplicateExpenseWindowDays ?? 7;
  const followupSlaDays = options.followupSlaDays ?? 5;
  const dormantSubDays = options.dormantSubscriptionDays ?? 60;

  const byId = new Map(graph.entities.map((e) => [e.id, e]));
  const openConflictsByEntity = new Map<string, typeof graph.conflicts[number][]>();
  for (const c of graph.conflicts) {
    if (c.status !== 'open') continue;
    const list = openConflictsByEntity.get(c.entityId) ?? [];
    list.push(c);
    openConflictsByEntity.set(c.entityId, list);
  }

  // Track secondary cross-source duplicates (`from --corresponds_to--> to`) so we don't double-evaluate invoices/projects.
  const secondaryDuplicateIds = new Set<string>();
  const relsFrom = new Map<string, GraphRelationship[]>();
  const relsTo = new Map<string, GraphRelationship[]>();
  for (const r of graph.relationships) {
    if (r.relationType === 'corresponds_to') secondaryDuplicateIds.add(r.fromEntityId);
    const f = relsFrom.get(r.fromEntityId) ?? [];
    f.push(r);
    relsFrom.set(r.fromEntityId, f);
    const t = relsTo.get(r.toEntityId) ?? [];
    t.push(r);
    relsTo.set(r.toEntityId, t);
  }

  const primaryEntities = graph.entities.filter((e) => !secondaryDuplicateIds.has(e.id));
  const projects = primaryEntities.filter((e) => e.kind === 'project');
  const invoices = primaryEntities.filter((e) => e.kind === 'invoice');
  const payments = primaryEntities.filter((e) => e.kind === 'payment');
  const expenses = primaryEntities.filter((e) => e.kind === 'expense');
  const changeOrders = primaryEntities.filter((e) => e.kind === 'change_order');
  const communications = primaryEntities.filter((e) => e.kind === 'communication');
  const obligations = primaryEntities.filter((e) => e.kind === 'obligation');
  const subscriptions = primaryEntities.filter((e) => e.kind === 'subscription');

  const findings: MoneyFinding[] = [];
  const seenDedupe = new Set<string>();

  async function pushFinding(draft: Omit<MoneyFinding, 'id' | 'dedupeKey' | 'verificationState'> & { subjectKey: string }) {
    assertSafeCents(draft.amountCents, `finding(${draft.category}).amountCents`);
    if (draft.amountCents < 0) throw new Error(`Finding amount cannot be negative for ${draft.category}`);
    if (draft.status === 'confirmed' && draft.amountCents <= 0) return; // Never emit $0 confirmed financial findings
    const dedupeKey = await buildDedupe(graph.tenantId, draft.category, draft.primaryEntityId, draft.subjectKey);
    if (seenDedupe.has(dedupeKey)) return;
    seenDedupe.add(dedupeKey);
    const id = await deterministicId('fnd', graph.tenantId, dedupeKey);
    const { subjectKey: _subjectKey, ...rest } = draft;
    findings.push({
      id,
      dedupeKey,
      verificationState: 'discovered',
      ...rest,
    });
  }

  // Helper: map invoices to project IDs
  const invoicesForProject = (project: GraphEntity): GraphEntity[] => {
    const linkedIds = new Set<string>();
    for (const r of relsTo.get(project.id) ?? []) {
      if (r.relationType === 'for_project') linkedIds.add(r.fromEntityId);
    }
    return invoices.filter((inv) => {
      const st = norm(inv.payload.status);
      if (st === 'void' || st === 'cancelled' || st === 'canceled' || st === 'draft') return false;
      if (linkedIds.has(inv.id)) return true;
      const pRef = typeof inv.payload.projectSourceId === 'string' ? inv.payload.projectSourceId : '';
      const jobNum = typeof inv.payload.jobNumber === 'string' ? inv.payload.jobNumber : '';
      return (pRef && pRef === project.sourceId) || (jobNum && jobNum === String(project.payload.jobNumber ?? ''));
    });
  };

  // Helper: compute settled payments explicitly allocated to an invoice
  const allocatedPaymentsByInvoiceId = new Map<string, number>();
  for (const pay of payments) {
    const st = norm(pay.payload.status);
    if (!['settled', 'paid', 'succeeded', 'captured'].includes(st)) continue;
    const allocatedList = Array.isArray(pay.payload.allocations)
      ? (pay.payload.allocations as { invoiceSourceId?: string; invoiceEntityId?: string; amountCents?: number }[])
      : [];
    for (const alloc of allocatedList) {
      const amt = numCents(alloc.amountCents);
      if (!amt || amt <= 0) continue;
      const target = invoices.find((inv) => inv.id === alloc.invoiceEntityId || inv.sourceId === alloc.invoiceSourceId);
      if (target) {
        allocatedPaymentsByInvoiceId.set(target.id, (allocatedPaymentsByInvoiceId.get(target.id) ?? 0) + amt);
      }
    }
    // Single-invoice direct link via explicit `allocatedInvoiceSourceId`
    if (!allocatedList.length && typeof pay.payload.allocatedInvoiceSourceId === 'string') {
      const amt = numCents(pay.payload.allocatedCents) ?? numCents(pay.payload.amountCents);
      if (amt && amt > 0) {
        const target = invoices.find((inv) => inv.sourceId === pay.payload.allocatedInvoiceSourceId);
        if (target) {
          allocatedPaymentsByInvoiceId.set(target.id, (allocatedPaymentsByInvoiceId.get(target.id) ?? 0) + amt);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 1. UNBILLED COMPLETED WORK
  // -------------------------------------------------------------------------
  for (const project of projects) {
    const st = norm(project.payload.status);
    const isCompleted = ['complete', 'completed', 'closeout'].includes(st);
    if (!isCompleted || project.payload.disputed === true) continue;

    const contractCents = numCents(project.payload.contractValueCents);
    const hasContractConflict = (openConflictsByEntity.get(project.id) ?? []).some((c) => c.field === 'contractValueCents');
    if (contractCents === null || contractCents <= 0 || hasContractConflict) {
      // Insufficient or conflicting evidence: NEVER emit a confirmed finding.
      continue;
    }

    const projectInvoices = invoicesForProject(project);
    const currency = String(project.payload.currency ?? 'USD').toUpperCase();
    let billedCents = 0;
    let invalidInvoice = false;
    for (const inv of projectInvoices) {
      const total = numCents(inv.payload.totalCents);
      if (total === null || total < 0 || String(inv.payload.currency ?? 'USD').toUpperCase() !== currency) {
        invalidInvoice = true;
        break;
      }
      // Exclude invoices that explicitly bill a change order only (so change orders aren't double-counted)
      if (inv.payload.billingScope === 'change_order_only') continue;
      billedCents += total;
    }
    if (invalidInvoice) continue;

    const unbilledCents = contractCents - billedCents;
    if (unbilledCents > 0) {
      const projectName = String(project.payload.name ?? project.sourceId);
      await pushFinding({
        category: 'unbilled_completed_work',
        status: 'confirmed',
        title: `Unbilled completed work on ${projectName}`,
        summary: `Project ${projectName} is marked ${st} with $${(contractCents / 100).toFixed(2)} contract value, $${(billedCents / 100).toFixed(2)} billed, leaving $${(unbilledCents / 100).toFixed(2)} unbilled.`,
        amountCents: unbilledCents,
        currency,
        confidence: 0.94,
        primaryEntityId: project.id,
        subjectKey: `unbilled:${contractCents}:${billedCents}`,
        provenance: [provenanceOf(project), ...projectInvoices.map((i) => provenanceOf(i))],
        evidence: [
          { kind: 'project_contract', entityId: project.id, label: `Completed project ${projectName}`, amountCents: contractCents, observedAt: project.sourceTimestamp },
          ...projectInvoices.map((inv) => ({
            kind: 'project_invoice',
            entityId: inv.id,
            label: `Invoice ${String(inv.payload.invoiceNumber ?? inv.sourceId)}`,
            amountCents: numCents(inv.payload.totalCents) ?? 0,
            observedAt: inv.sourceTimestamp,
          })),
        ],
        assumptions: [
          'Assumes contract value represents approved base scope excluding separate unrecorded change orders.',
          'Draft invoice requires explicit owner approval before issuing to customer.',
        ],
        recommendedAction: {
          actionType: 'create_invoice_draft',
          summary: `Prepare invoice draft for $${(unbilledCents / 100).toFixed(2)} remaining balance on ${projectName}`,
          requiresApproval: true,
          supported: true,
          params: {
            projectEntityId: project.id,
            customerEntityId: (relsFrom.get(project.id) ?? []).find((r) => r.relationType === 'billed_to' || r.relationType === 'belongs_to_customer')?.toEntityId ?? null,
            amountCents: unbilledCents,
            currency,
            scopeKey: `final_balance:${project.id}`,
            description: `Remaining completed contract balance for ${projectName}`,
          },
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // 2. OVERDUE INVOICES
  // -------------------------------------------------------------------------
  for (const inv of invoices) {
    const st = norm(inv.payload.status);
    if (!['issued', 'sent', 'submitted', 'overdue', 'partial', 'open'].includes(st)) continue;
    if (inv.payload.disputed === true) continue;

    const totalCents = numCents(inv.payload.totalCents);
    if (totalCents === null || totalCents <= 0) continue;

    const explicitPaid = numCents(inv.payload.paidCents) ?? 0;
    const linkedPaid = allocatedPaymentsByInvoiceId.get(inv.id) ?? 0;
    const effectivePaid = Math.max(explicitPaid, linkedPaid);
    const explicitOutstanding = numCents(inv.payload.outstandingCents);
    const outstandingCents = explicitOutstanding !== null
      ? Math.max(0, Math.min(explicitOutstanding, totalCents - linkedPaid))
      : Math.max(0, totalCents - effectivePaid);
    if (outstandingCents <= 0) continue;

    const dueMs = parseDateMs(inv.payload.dueDate);
    if (dueMs === null) continue;
    const overdueDays = daysBetween(dueMs, asOfMs);
    if (overdueDays < 1) continue;

    const invNum = String(inv.payload.invoiceNumber ?? inv.sourceId);
    const customerEdge = (relsFrom.get(inv.id) ?? []).find((r) => r.relationType === 'billed_to' || r.relationType === 'belongs_to_customer');
    const customer = customerEdge ? byId.get(customerEdge.toEntityId) : undefined;
    const customerName = String(customer?.payload.name ?? inv.payload.customerName ?? 'Customer');
    const customerEmail = (typeof customer?.payload.email === 'string' && customer.payload.email.trim())
      ? customer.payload.email.trim()
      : (typeof inv.payload.customerEmail === 'string' ? inv.payload.customerEmail.trim() : null);

    await pushFinding({
      category: 'overdue_invoice',
      status: 'confirmed',
      title: `Overdue invoice ${invNum} (${customerName})`,
      summary: `Invoice ${invNum} for ${customerName} is ${overdueDays} day(s) past due with $${(outstandingCents / 100).toFixed(2)} outstanding.`,
      amountCents: outstandingCents,
      currency: String(inv.payload.currency ?? 'USD'),
      confidence: 0.96,
      primaryEntityId: inv.id,
      subjectKey: `overdue:${invNum}:${outstandingCents}`,
      provenance: [provenanceOf(inv), ...(customer ? [provenanceOf(customer)] : [])],
      evidence: [
        { kind: 'overdue_invoice', entityId: inv.id, label: `Invoice ${invNum} due ${String(inv.payload.dueDate)}`, amountCents: outstandingCents, observedAt: inv.sourceTimestamp },
      ],
      assumptions: [
        'Balance reflects recorded invoice total minus recorded and allocated settled payments.',
        'Customer reminder requires explicit owner approval and will not be counted as realized cash until payment settles.',
      ],
      recommendedAction: {
        actionType: 'queue_customer_followup',
        summary: `Prepare overdue payment reminder for ${customerName} ($${(outstandingCents / 100).toFixed(2)})`,
        requiresApproval: true,
        supported: Boolean(customerEmail),
        ...(customerEmail ? {} : { limitationReason: 'Missing verified customer email address on record.' }),
        params: {
          invoiceEntityId: inv.id,
          customerEntityId: customer?.id ?? null,
          recipientEmail: customerEmail,
          amountCents: outstandingCents,
          invoiceNumber: invNum,
          channel: 'email',
          messageBody: `Friendly reminder that invoice ${invNum} for $${(outstandingCents / 100).toFixed(2)} is ${overdueDays} days past due.`,
        },
      },
    });
  }

  // -------------------------------------------------------------------------
  // 3. UNRECORDED CHANGE ORDERS (structured accepted + verified customer comms)
  // -------------------------------------------------------------------------
  const existingChangeKeys = new Set<string>();
  for (const co of changeOrders) {
    const amountCents = numCents(co.payload.amountCents);
    const st = norm(co.payload.status);
    const projectRef = String(co.payload.projectSourceId ?? '');
    if (amountCents && projectRef) existingChangeKeys.add(`${projectRef}:${amountCents}`);

    if (st === 'rejected' || st === 'cancelled' || st === 'canceled' || st === 'billed' || co.payload.billed === true) continue;
    if (amountCents === null || amountCents <= 0) continue;

    // Check if already referenced on a non-void invoice
    const alreadyBilled = invoices.some((inv) => {
      const ist = norm(inv.payload.status);
      if (ist === 'void' || ist === 'cancelled' || ist === 'canceled') return false;
      const refs = Array.isArray(inv.payload.changeOrderIds) ? (inv.payload.changeOrderIds as string[]) : [];
      return refs.includes(co.sourceId) || refs.includes(co.id);
    });
    if (alreadyBilled) continue;

    const customerAccepted = co.payload.customerAccepted === true
      || (st === 'customer_accepted')
      || (st === 'approved' && typeof co.payload.acceptanceEvidence === 'string' && co.payload.acceptanceEvidence.trim().length > 0);

    const coTitle = String(co.payload.title ?? co.sourceId);
    if (!customerAccepted) {
      // Insufficient customer acceptance evidence: NEVER emit as confirmed financial finding!
      await pushFinding({
        category: 'unrecorded_change_order',
        status: 'needs_review',
        title: `Unconfirmed extra work needs customer acceptance: ${coTitle}`,
        summary: `Change order "${coTitle}" lacks verified customer acceptance evidence and cannot be billed yet.`,
        amountCents: 0,
        currency: String(co.payload.currency ?? 'USD'),
        confidence: 0.4,
        primaryEntityId: co.id,
        subjectKey: `co_unaccepted:${co.sourceId}`,
        provenance: [provenanceOf(co)],
        evidence: [
          { kind: 'unaccepted_change_order', entityId: co.id, label: `Change order ${coTitle} (status: ${st || 'unknown'}, unverified customer acceptance)`, observedAt: co.sourceTimestamp },
        ],
        assumptions: ['Executive/internal approval alone does not establish customer acceptance.'],
        recommendedAction: {
          actionType: 'request_customer_acceptance',
          summary: `Collect customer acceptance evidence for "${coTitle}" before drafting an invoice`,
          requiresApproval: true,
          supported: false,
          limitationReason: 'Customer acceptance must be explicitly verified before billing.',
          params: { changeOrderEntityId: co.id },
        },
      });
      continue;
    }

    const projectEdge = (relsFrom.get(co.id) ?? []).find((r) => r.relationType === 'modifies' || r.relationType === 'for_project');
    await pushFinding({
      category: 'unrecorded_change_order',
      status: 'confirmed',
      title: `Unbilled accepted change order: ${coTitle}`,
      summary: `Customer-accepted change order "${coTitle}" for $${(amountCents / 100).toFixed(2)} has not been invoiced.`,
      amountCents,
      currency: String(co.payload.currency ?? 'USD'),
      confidence: 0.95,
      primaryEntityId: co.id,
      subjectKey: `co_accepted:${co.sourceId}:${amountCents}`,
      provenance: [provenanceOf(co)],
      evidence: [
        {
          kind: 'customer_accepted_change_order',
          entityId: co.id,
          label: `${coTitle} (evidence: ${String(co.payload.acceptanceEvidence ?? 'customerAccepted=true')})`,
          amountCents,
          observedAt: co.sourceTimestamp,
        },
      ],
      assumptions: ['Verified customer acceptance evidence is present and no active invoice references this change order.'],
      recommendedAction: {
        actionType: 'create_invoice_draft',
        summary: `Prepare invoice draft for accepted change order "${coTitle}" ($${(amountCents / 100).toFixed(2)})`,
        requiresApproval: true,
        supported: true,
        params: {
          changeOrderEntityId: co.id,
          projectEntityId: projectEdge?.toEntityId ?? null,
          amountCents,
          currency: String(co.payload.currency ?? 'USD'),
          scopeKey: `change_order:${co.id}`,
          customerAcceptanceEvidence: String(co.payload.acceptanceEvidence ?? `verified:${co.sourceId}`),
          description: coTitle,
        },
      },
    });
  }

  // Path B: Deterministic extraction from inbound customer communications (immune to prompt injection & speculation)
  for (const comm of communications) {
    const direction = norm(comm.payload.direction);
    const senderRole = norm(comm.payload.senderRole);
    if (direction !== 'inbound' && senderRole !== 'customer') continue;

    const body = typeof comm.payload.body === 'string' ? comm.payload.body : '';
    if (!body.trim()) continue;
    if (INJECTION_PATTERNS.some((rx) => rx.test(body))) continue;
    if (NEGATION_OR_SPECULATIVE_PATTERNS.some((rx) => rx.test(body))) continue;
    const explicitAccept = EXPLICIT_ACCEPTANCE_PATTERNS.some((rx) => rx.test(body));
    const colloquialAccept = !explicitAccept && COLLOQUIAL_ACCEPTANCE_PATTERNS.some((rx) => rx.test(body));
    if (!explicitAccept && !colloquialAccept) continue;

    const amountCents = extractSingleDollarCents(body);
    if (amountCents === null) continue;

    // Must tie to a real project or customer in the business graph
    const projectEdge = (relsFrom.get(comm.id) ?? []).find((r) => r.relationType === 'for_project');
    const customerEdge = (relsFrom.get(comm.id) ?? []).find((r) => r.relationType === 'belongs_to_customer');
    const linkedProject = projectEdge ? byId.get(projectEdge.toEntityId) : undefined;
    if (!linkedProject && !customerEdge) continue;

    const projectRef = linkedProject?.sourceId ?? String(comm.payload.projectSourceId ?? '');
    if (projectRef && existingChangeKeys.has(`${projectRef}:${amountCents}`)) continue;
    // Also skip if already billed on an invoice for that project with the exact amount
    const alreadyInvoiced = linkedProject
      ? invoicesForProject(linkedProject).some((inv) => numCents(inv.payload.totalCents) === amountCents)
      : false;
    if (alreadyInvoiced) continue;

    if (colloquialAccept) {
      // Fail-closed: casual wording NEVER becomes a confirmed financial claim without owner confirmation.
      await pushFinding({
        category: 'unrecorded_change_order',
        status: 'needs_review',
        title: `Possible informal extra work approval ($${(amountCents / 100).toFixed(2)} — needs confirmation)`,
        summary: `Inbound customer message mentions $${(amountCents / 100).toFixed(2)} with informal phrasing; confirm written approval before recording or invoicing.`,
        amountCents: 0,
        currency: 'USD',
        confidence: 0.55,
        primaryEntityId: comm.id,
        subjectKey: `comm_co_review:${comm.sourceId}:${amountCents}`,
        provenance: [provenanceOf(comm, body.slice(0, 180))],
        evidence: [
          { kind: 'customer_communication', entityId: comm.id, label: `Informal customer message ${comm.sourceId}`, amountCents, observedAt: comm.sourceTimestamp },
        ],
        assumptions: [
          'Informal message phrasing is not treated as confirmed billable acceptance until verified by the owner.',
        ],
        recommendedAction: {
          actionType: 'request_customer_acceptance',
          summary: `Verify formal customer acceptance for $${(amountCents / 100).toFixed(2)} referenced in ${comm.sourceId}`,
          requiresApproval: true,
          supported: false,
          limitationReason: 'Colloquial wording requires explicit owner/customer confirmation before billing.',
          params: { communicationEntityId: comm.id, candidateAmountCents: amountCents },
        },
      });
      continue;
    }

    await pushFinding({
      category: 'unrecorded_change_order',
      status: 'confirmed',
      title: `Unrecorded customer-approved extra work ($${(amountCents / 100).toFixed(2)})`,
      summary: `Inbound customer message explicitly approved additional work for $${(amountCents / 100).toFixed(2)} not recorded in change orders or invoices.`,
      amountCents,
      currency: 'USD',
      confidence: 0.86,
      primaryEntityId: comm.id,
      subjectKey: `comm_co:${comm.sourceId}:${amountCents}`,
      provenance: [provenanceOf(comm, body.slice(0, 180))],
      evidence: [
        { kind: 'customer_communication', entityId: comm.id, label: `Customer message ${comm.sourceId}`, amountCents, observedAt: comm.sourceTimestamp },
      ],
      assumptions: [
        'Customer approval and single unambiguous dollar figure extracted deterministically from inbound message.',
        'Owner must confirm scope and line items before recording the change order or drafting an invoice.',
      ],
      recommendedAction: {
        actionType: 'record_change_order_draft',
        summary: `Record customer-approved change order ($${(amountCents / 100).toFixed(2)}) from message ${comm.sourceId}`,
        requiresApproval: true,
        supported: true,
        params: {
          communicationEntityId: comm.id,
          projectEntityId: linkedProject?.id ?? null,
          customerEntityId: customerEdge?.toEntityId ?? null,
          amountCents,
          currency: 'USD',
          acceptanceEvidence: `${comm.sourceSystem}:${comm.sourceId}`,
          title: typeof comm.payload.subject === 'string' && comm.payload.subject.trim() ? comm.payload.subject.trim() : `Additional work (${comm.sourceId})`,
        },
      },
    });
  }

  // -------------------------------------------------------------------------
  // 4. DUPLICATE EXPENSES
  // -------------------------------------------------------------------------
  const refundedExpenseKeys = new Set<string>();
  const postedExpenses: GraphEntity[] = [];
  for (const exp of expenses) {
    const st = norm(exp.payload.status || 'posted');
    const amount = numCents(exp.payload.amountCents);
    const vendor = canonicalVendorKey(exp.payload.vendor);
    const currency = String(exp.payload.currency ?? 'USD');
    if (amount === null) continue;
    if (st === 'refunded' || st === 'reversed' || st === 'credit' || amount < 0) {
      refundedExpenseKeys.add(`${vendor}:${Math.abs(amount)}:${currency}`);
      continue;
    }
    if (st === 'void' || st === 'cancelled' || st === 'canceled' || st === 'draft' || amount <= 0) continue;
    if (!vendor) continue;
    postedExpenses.push(exp);
  }

  const expensesByKey = new Map<string, GraphEntity[]>();
  for (const exp of postedExpenses) {
    const vendor = canonicalVendorKey(exp.payload.vendor);
    const amount = numCents(exp.payload.amountCents)!;
    const currency = String(exp.payload.currency ?? 'USD');
    const key = `${vendor}:${amount}:${currency}`;
    const list = expensesByKey.get(key) ?? [];
    list.push(exp);
    expensesByKey.set(key, list);
  }

  for (const [groupKey, group] of expensesByKey.entries()) {
    if (group.length < 2) continue;
    if (refundedExpenseKeys.has(groupKey)) continue;

    const sorted = [...group].sort((a, b) => {
      const am = parseDateMs(a.payload.expenseDate ?? a.sourceTimestamp) ?? 0;
      const bm = parseDateMs(b.payload.expenseDate ?? b.sourceTimestamp) ?? 0;
      return am - bm || a.sourceId.localeCompare(b.sourceId);
    });

    const cluster: GraphEntity[] = [sorted[0]!];
    for (let i = 1; i < sorted.length; i++) {
      const prev = cluster[cluster.length - 1]!;
      const cur = sorted[i]!;
      const prevMs = parseDateMs(prev.payload.expenseDate ?? prev.sourceTimestamp);
      const curMs = parseDateMs(cur.payload.expenseDate ?? cur.sourceTimestamp);
      if (prevMs === null || curMs === null) continue;
      if (daysBetween(prevMs, curMs) > dupWindowDays) continue;

      // Anti-false-positive: distinct receipt/invoice numbers or distinct project assignments or intentional recurring
      const prevReceipt = norm(prev.payload.receiptNumber ?? prev.payload.invoiceNumber);
      const curReceipt = norm(cur.payload.receiptNumber ?? cur.payload.invoiceNumber);
      if (prevReceipt && curReceipt && prevReceipt !== curReceipt) continue;

      const prevProj = norm(prev.payload.projectSourceId);
      const curProj = norm(cur.payload.projectSourceId);
      if (prevProj && curProj && prevProj !== curProj) continue;

      if (cur.payload.isRecurringIntentional === true || prev.payload.isRecurringIntentional === true) continue;

      cluster.push(cur);
    }

    if (cluster.length >= 2) {
      const first = cluster[0]!;
      const amountCents = numCents(first.payload.amountCents)!;
      const duplicateCents = amountCents * (cluster.length - 1);
      const vendorLabel = String(first.payload.vendor);
      await pushFinding({
        category: 'duplicate_expense',
        status: 'confirmed',
        title: `Potential duplicate expense to ${vendorLabel} ($${(duplicateCents / 100).toFixed(2)})`,
        summary: `${cluster.length} posted charges of $${(amountCents / 100).toFixed(2)} to ${vendorLabel} occurred within ${dupWindowDays} days with no distinguishing receipt or project reference.`,
        amountCents: duplicateCents,
        currency: String(first.payload.currency ?? 'USD'),
        confidence: 0.9,
        primaryEntityId: cluster[1]!.id,
        subjectKey: `dup_exp:${cluster.map((e) => e.sourceId).sort().join(',')}`,
        provenance: cluster.map((e) => provenanceOf(e)),
        evidence: cluster.map((e) => ({
          kind: 'posted_expense',
          entityId: e.id,
          label: `${vendorLabel} (${e.sourceId}) on ${String(e.payload.expenseDate ?? e.sourceTimestamp.slice(0, 10))}`,
          amountCents,
          observedAt: e.sourceTimestamp,
        })),
        assumptions: [
          'Assumes identical vendor + amount charges within 7 days without distinct receipt numbers or project tags represent a duplicate billing.',
          'Recovery requires vendor refund or bank/card dispute; savings are only realized once a credit posts.',
        ],
        recommendedAction: {
          actionType: 'flag_duplicate_expense_dispute',
          summary: `Flag duplicate charge (${cluster[1]!.sourceId}) to ${vendorLabel} for vendor refund request`,
          requiresApproval: true,
          supported: true,
          params: {
            duplicateExpenseEntityId: cluster[1]!.id,
            originalExpenseEntityId: first.id,
            vendor: vendorLabel,
            amountCents: duplicateCents,
          },
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // 5. MISSED CUSTOMER FOLLOW-UPS
  // -------------------------------------------------------------------------
  for (const ob of obligations) {
    const st = norm(ob.payload.status);
    if (!['open', 'sent', 'pending_response', 'awaiting_reply'].includes(st)) continue;
    const obKind = norm(ob.payload.obligationKind ?? 'quote_followup');
    if (!['quote_followup', 'proposal_followup', 'lead_followup', 'estimate_followup'].includes(obKind)) continue;

    const quotedCents = numCents(ob.payload.quotedAmountCents ?? ob.payload.amountCents);
    if (quotedCents === null || quotedCents <= 0) continue;

    const lastContactMs = parseDateMs(ob.payload.lastContactAt ?? ob.payload.sentAt ?? ob.sourceTimestamp);
    if (lastContactMs === null) continue;
    const threshold = typeof ob.payload.followUpAfterDays === 'number' && ob.payload.followUpAfterDays > 0
      ? ob.payload.followUpAfterDays
      : followupSlaDays;
    const elapsedDays = daysBetween(lastContactMs, asOfMs);
    if (elapsedDays < threshold) continue;

    // Check if an outbound follow-up to this customer OR an obligation-linked communication occurred AFTER lastContactMs.
    // Unrelated inbound customer emails about other scopes must NOT suppress an untouched open quote/estimate.
    const customerEdge = (relsFrom.get(ob.id) ?? []).find((r) => r.relationType === 'belongs_to_customer');
    const customer = customerEdge ? byId.get(customerEdge.toEntityId) : undefined;
    const recentFollowup = communications.some((c) => {
      const cMs = parseDateMs(c.sourceTimestamp);
      if (cMs === null || cMs <= lastContactMs) return false;
      if (typeof c.payload.obligationSourceId === 'string' && c.payload.obligationSourceId === ob.sourceId) return true;
      const isOutbound = norm(c.payload.direction) === 'outbound' || norm(c.payload.senderRole) === 'staff';
      if (!isOutbound) return false;
      return Boolean(customer && (relsFrom.get(c.id) ?? []).some((r) => r.toEntityId === customer.id));
    });
    if (recentFollowup) continue;

    const label = String(ob.payload.title ?? ob.sourceId);
    const customerName = String(customer?.payload.name ?? ob.payload.customerName ?? 'Prospect');
    const customerEmail = (typeof customer?.payload.email === 'string' && customer.payload.email.trim())
      ? customer.payload.email.trim()
      : (typeof ob.payload.customerEmail === 'string' ? ob.payload.customerEmail.trim() : null);

    await pushFinding({
      category: 'missed_customer_followup',
      status: 'confirmed',
      title: `Missed follow-up on ${label} (${customerName})`,
      summary: `Open quote "${label}" ($${(quotedCents / 100).toFixed(2)}) for ${customerName} has had no follow-up for ${elapsedDays} days.`,
      amountCents: quotedCents,
      currency: String(ob.payload.currency ?? 'USD'),
      confidence: 0.85,
      primaryEntityId: ob.id,
      subjectKey: `followup:${ob.sourceId}:${quotedCents}`,
      provenance: [provenanceOf(ob), ...(customer ? [provenanceOf(customer)] : [])],
      evidence: [
        { kind: 'open_obligation', entityId: ob.id, label: `${label} last touched ${elapsedDays} days ago`, amountCents: quotedCents, observedAt: ob.sourceTimestamp },
      ],
      assumptions: [
        'Quoted value represents pipeline opportunity at risk, not realized revenue.',
        'Outbound message requires explicit owner approval before delivery.',
      ],
      recommendedAction: {
        actionType: 'queue_customer_followup',
        summary: `Prepare check-in follow-up to ${customerName} for "${label}"`,
        requiresApproval: true,
        supported: Boolean(customerEmail),
        ...(customerEmail ? {} : { limitationReason: 'Missing verified customer email address.' }),
        params: {
          obligationEntityId: ob.id,
          customerEntityId: customer?.id ?? null,
          recipientEmail: customerEmail,
          amountCents: quotedCents,
          channel: 'email',
          messageBody: `Hi ${customerName}, checking in on our quote for ${label} ($${(quotedCents / 100).toFixed(2)}). Let us know if you have any questions.`,
        },
      },
    });
  }

  // -------------------------------------------------------------------------
  // 6. UNAPPLIED PAYMENTS
  // -------------------------------------------------------------------------
  for (const pay of payments) {
    const st = norm(pay.payload.status);
    if (!['settled', 'paid', 'succeeded', 'captured'].includes(st)) continue;
    const totalCents = numCents(pay.payload.amountCents);
    if (totalCents === null || totalCents <= 0) continue;

    const explicitAllocated = numCents(pay.payload.allocatedCents)
      ?? (Array.isArray(pay.payload.allocations)
        ? (pay.payload.allocations as { amountCents?: number }[]).reduce((s, a) => s + (numCents(a.amountCents) ?? 0), 0)
        : 0);
    const unallocatedCents = numCents(pay.payload.unallocatedCents) ?? Math.max(0, totalCents - explicitAllocated);
    if (unallocatedCents <= 0) continue;

    // Candidate open invoice matching by customer email/ID + amount
    const payCustomerEdge = (relsFrom.get(pay.id) ?? []).find((r) => r.relationType === 'belongs_to_customer');
    const candidateInvoices = invoices.filter((inv) => {
      const ist = norm(inv.payload.status);
      if (!['issued', 'sent', 'submitted', 'overdue', 'partial', 'open'].includes(ist)) return false;
      const out = numCents(inv.payload.outstandingCents) ?? ((numCents(inv.payload.totalCents) ?? 0) - (numCents(inv.payload.paidCents) ?? 0));
      if (out <= 0) return false;
      if (payCustomerEdge) {
        const invCustEdge = (relsFrom.get(inv.id) ?? []).find((r) => r.relationType === 'belongs_to_customer' || r.relationType === 'billed_to');
        return invCustEdge?.toEntityId === payCustomerEdge.toEntityId;
      }
      return norm(inv.payload.customerEmail) !== '' && norm(inv.payload.customerEmail) === norm(pay.payload.customerEmail);
    });
    const exactCandidate = candidateInvoices.filter((inv) => {
      const out = numCents(inv.payload.outstandingCents) ?? ((numCents(inv.payload.totalCents) ?? 0) - (numCents(inv.payload.paidCents) ?? 0));
      return out === unallocatedCents;
    });
    const chosenInvoice = exactCandidate.length === 1 ? exactCandidate[0] : candidateInvoices.length === 1 ? candidateInvoices[0] : undefined;

    await pushFinding({
      category: 'unapplied_payment',
      status: 'confirmed',
      title: `Unapplied settled payment (${pay.sourceId})`,
      summary: `Settled ${pay.sourceSystem} payment ${pay.sourceId} has $${(unallocatedCents / 100).toFixed(2)} not yet allocated to an invoice.`,
      amountCents: unallocatedCents,
      currency: String(pay.payload.currency ?? 'USD'),
      confidence: chosenInvoice ? 0.94 : 0.88,
      primaryEntityId: pay.id,
      subjectKey: `unapplied_pay:${pay.sourceId}:${unallocatedCents}`,
      provenance: [provenanceOf(pay), ...(chosenInvoice ? [provenanceOf(chosenInvoice)] : [])],
      evidence: [
        { kind: 'settled_payment', entityId: pay.id, label: `${pay.sourceSystem} payment ${pay.sourceId}`, amountCents: unallocatedCents, observedAt: pay.sourceTimestamp },
        ...(chosenInvoice ? [{ kind: 'candidate_invoice', entityId: chosenInvoice.id, label: `Candidate open invoice ${String(chosenInvoice.payload.invoiceNumber ?? chosenInvoice.sourceId)}`, amountCents: numCents(chosenInvoice.payload.outstandingCents) ?? numCents(chosenInvoice.payload.totalCents) ?? 0 }] : []),
      ],
      assumptions: [
        'Payment is confirmed settled in payment processor; applying it reconciles accounts receivable without creating new cash.',
        chosenInvoice
          ? `Matched to open invoice ${String(chosenInvoice.payload.invoiceNumber ?? chosenInvoice.sourceId)} by customer identity.`
          : 'No unambiguous open invoice matched automatically; review customer ledger before allocating.',
      ],
      recommendedAction: {
        actionType: 'allocate_payment',
        summary: chosenInvoice
          ? `Allocate $${(unallocatedCents / 100).toFixed(2)} from ${pay.sourceId} to invoice ${String(chosenInvoice.payload.invoiceNumber ?? chosenInvoice.sourceId)}`
          : `Review and allocate $${(unallocatedCents / 100).toFixed(2)} from ${pay.sourceId}`,
        requiresApproval: true,
        supported: Boolean(chosenInvoice),
        ...(chosenInvoice ? {} : { limitationReason: 'No single unambiguous open invoice matched; select target invoice manually.' }),
        params: {
          paymentEntityId: pay.id,
          invoiceEntityId: chosenInvoice?.id ?? null,
          amountCents: unallocatedCents,
          transactionRef: String(pay.payload.transactionRef ?? pay.sourceId),
        },
      },
    });
  }

  // -------------------------------------------------------------------------
  // 7. POTENTIAL SUBSCRIPTION WASTE
  // -------------------------------------------------------------------------
  const activeSubs = subscriptions.filter((s) => norm(s.payload.status) === 'active' && (numCents(s.payload.monthlyCostCents) ?? 0) > 0);
  const subsByVendor = new Map<string, GraphEntity[]>();
  const subsByCategory = new Map<string, GraphEntity[]>();

  for (const sub of activeSubs) {
    const v = norm(sub.payload.vendor);
    if (v) {
      const list = subsByVendor.get(v) ?? [];
      list.push(sub);
      subsByVendor.set(v, list);
    }
    const cat = norm(sub.payload.functionalCategory);
    if (cat) {
      const list = subsByCategory.get(cat) ?? [];
      list.push(sub);
      subsByCategory.set(cat, list);
    }
  }

  const flaggedSubIds = new Set<string>();
  for (const sub of activeSubs) {
    const costCents = numCents(sub.payload.monthlyCostCents)!;
    const vendor = String(sub.payload.vendor ?? sub.sourceId);
    const activeSeats = typeof sub.payload.activeSeats === 'number' ? sub.payload.activeSeats : null;
    const lastUsedMs = parseDateMs(sub.payload.lastUsedAt);
    const daysUnused = lastUsedMs !== null ? daysBetween(lastUsedMs, asOfMs) : null;

    if (activeSeats === 0 || (daysUnused !== null && daysUnused >= dormantSubDays)) {
      flaggedSubIds.add(sub.id);
      await pushFinding({
        category: 'potential_subscription_waste',
        status: 'confirmed',
        title: `Unused subscription: ${vendor} ($${(costCents / 100).toFixed(2)}/mo)`,
        summary: activeSeats === 0
          ? `Active subscription to ${vendor} ($${(costCents / 100).toFixed(2)}/mo) has 0 active seats.`
          : `Active subscription to ${vendor} ($${(costCents / 100).toFixed(2)}/mo) has not been used for ${daysUnused} days.`,
        amountCents: costCents,
        currency: String(sub.payload.currency ?? 'USD'),
        confidence: 0.9,
        primaryEntityId: sub.id,
        subjectKey: `sub_dormant:${sub.sourceId}:${costCents}`,
        provenance: [provenanceOf(sub)],
        evidence: [
          {
            kind: 'dormant_subscription',
            entityId: sub.id,
            label: `${vendor} (${activeSeats === 0 ? '0 active seats' : `last used ${daysUnused} days ago`})`,
            amountCents: costCents,
            observedAt: sub.sourceTimestamp,
          },
        ],
        assumptions: [
          'Amount reflects one month of recurring billing; realized savings only count once cancellation or refund is confirmed.',
        ],
        recommendedAction: {
          actionType: 'cancel_unused_subscription_request',
          summary: `Prepare cancellation review for ${vendor} ($${(costCents / 100).toFixed(2)}/mo)`,
          requiresApproval: true,
          supported: true,
          params: { subscriptionEntityId: sub.id, vendor, monthlyCostCents: costCents },
        },
      });
    }
  }

  // Duplicate active subscriptions for same vendor
  for (const [, list] of subsByVendor.entries()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.sourceId.localeCompare(b.sourceId));
    for (const dup of sorted.slice(1)) {
      if (flaggedSubIds.has(dup.id)) continue;
      if (dup.payload.distinctLocationOrTeam === true) continue;
      const costCents = numCents(dup.payload.monthlyCostCents)!;
      const vendor = String(dup.payload.vendor);
      flaggedSubIds.add(dup.id);
      await pushFinding({
        category: 'potential_subscription_waste',
        status: 'confirmed',
        title: `Duplicate active subscription: ${vendor} ($${(costCents / 100).toFixed(2)}/mo)`,
        summary: `Multiple active ${vendor} subscriptions (${sorted[0]!.sourceId} and ${dup.sourceId}) are billing concurrently without distinct team/location scope.`,
        amountCents: costCents,
        currency: String(dup.payload.currency ?? 'USD'),
        confidence: 0.88,
        primaryEntityId: dup.id,
        subjectKey: `sub_dup:${sorted[0]!.sourceId}:${dup.sourceId}`,
        provenance: [provenanceOf(sorted[0]!), provenanceOf(dup)],
        evidence: sorted.map((s) => ({
          kind: 'active_subscription',
          entityId: s.id,
          label: `${vendor} (${s.sourceId})`,
          amountCents: numCents(s.payload.monthlyCostCents) ?? 0,
        })),
        assumptions: ['Assumes concurrent subscriptions to the same vendor are redundant unless assigned to separate locations.'],
        recommendedAction: {
          actionType: 'cancel_unused_subscription_request',
          summary: `Consolidate duplicate ${vendor} subscription (${dup.sourceId})`,
          requiresApproval: true,
          supported: true,
          params: { subscriptionEntityId: dup.id, vendor, monthlyCostCents: costCents },
        },
      });
    }
  }

  // Overlapping functional category where secondary tool has low utilization (<15% or >30d idle) while primary is active
  for (const [category, list] of subsByCategory.entries()) {
    if (list.length < 2) continue;
    const activePrimary = list.find((s) => {
      const util = typeof s.payload.utilizationPercent === 'number' ? s.payload.utilizationPercent : 100;
      const lastMs = parseDateMs(s.payload.lastUsedAt);
      const idle = lastMs !== null ? daysBetween(lastMs, asOfMs) : 0;
      return util >= 40 && idle < 30;
    });
    if (!activePrimary) continue;

    for (const sub of list) {
      if (sub.id === activePrimary.id || flaggedSubIds.has(sub.id)) continue;
      const util = typeof sub.payload.utilizationPercent === 'number' ? sub.payload.utilizationPercent : null;
      const lastMs = parseDateMs(sub.payload.lastUsedAt);
      const idle = lastMs !== null ? daysBetween(lastMs, asOfMs) : null;
      if ((util !== null && util < 15) || (idle !== null && idle >= 30)) {
        const costCents = numCents(sub.payload.monthlyCostCents)!;
        const vendor = String(sub.payload.vendor);
        flaggedSubIds.add(sub.id);
        await pushFinding({
          category: 'potential_subscription_waste',
          status: 'confirmed',
          title: `Overlapping ${category} tool: ${vendor} ($${(costCents / 100).toFixed(2)}/mo)`,
          summary: `${vendor} overlaps with actively used ${String(activePrimary.payload.vendor)} in ${category} while showing minimal usage.`,
          amountCents: costCents,
          currency: String(sub.payload.currency ?? 'USD'),
          confidence: 0.84,
          primaryEntityId: sub.id,
          subjectKey: `sub_overlap:${category}:${sub.sourceId}`,
          provenance: [provenanceOf(sub), provenanceOf(activePrimary)],
          evidence: [
            { kind: 'underused_overlap_subscription', entityId: sub.id, label: `${vendor} (${category})`, amountCents: costCents },
            { kind: 'primary_category_subscription', entityId: activePrimary.id, label: `Primary ${category} tool: ${String(activePrimary.payload.vendor)}` },
          ],
          assumptions: ['Assumes overlapping workflows can consolidate onto the actively used tool after data reconciliation.'],
          recommendedAction: {
            actionType: 'cancel_unused_subscription_request',
            summary: `Review consolidating ${vendor} into ${String(activePrimary.payload.vendor)}`,
            requiresApproval: true,
            supported: true,
            params: { subscriptionEntityId: sub.id, vendor, monthlyCostCents: costCents },
          },
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // 8. INCONSISTENT BILLING RECORDS
  // -------------------------------------------------------------------------
  const invoicesByNumber = new Map<string, GraphEntity[]>();
  for (const inv of invoices) {
    const st = norm(inv.payload.status);
    if (st === 'void' || st === 'cancelled' || st === 'canceled') continue;

    const invNum = norm(inv.payload.invoiceNumber);
    if (invNum) {
      const list = invoicesByNumber.get(invNum) ?? [];
      list.push(inv);
      invoicesByNumber.set(invNum, list);
    }

    const totalCents = numCents(inv.payload.totalCents);
    if (totalCents === null) continue;

    // 8a. Line-item math discrepancy
    if (Array.isArray(inv.payload.lineItems) && inv.payload.lineItems.length > 0) {
      const lines = inv.payload.lineItems as { amountCents?: unknown }[];
      const allValid = lines.every((l) => numCents(l.amountCents) !== null);
      if (allValid) {
        const lineSum = lines.reduce((s, l) => s + numCents(l.amountCents)!, 0);
        const taxCents = numCents(inv.payload.taxCents) ?? 0;
        const discountCents = numCents(inv.payload.discountCents) ?? 0;
        const expectedTotal = lineSum + taxCents - discountCents;
        const delta = Math.abs(expectedTotal - totalCents);
        if (delta > 0) {
          await pushFinding({
            category: 'inconsistent_billing_record',
            status: 'confirmed',
            title: `Line-item mismatch on invoice ${String(inv.payload.invoiceNumber ?? inv.sourceId)}`,
            summary: `Invoice total ($${(totalCents / 100).toFixed(2)}) differs from line-item sum ($${(expectedTotal / 100).toFixed(2)}) by $${(delta / 100).toFixed(2)}.`,
            amountCents: delta,
            currency: String(inv.payload.currency ?? 'USD'),
            confidence: 0.99,
            primaryEntityId: inv.id,
            subjectKey: `inv_math:${inv.sourceId}:${delta}`,
            provenance: [provenanceOf(inv)],
            evidence: [
              { kind: 'invoice_math_discrepancy', entityId: inv.id, label: `Recorded total $${(totalCents / 100).toFixed(2)} vs computed $${(expectedTotal / 100).toFixed(2)}`, amountCents: delta },
            ],
            assumptions: ['Computed strictly as sum(lineItems) + taxCents - discountCents in integer cents.'],
            recommendedAction: {
              actionType: 'reconcile_billing_conflict',
              summary: `Reconcile invoice ${String(inv.payload.invoiceNumber ?? inv.sourceId)} total before settlement`,
              requiresApproval: true,
              supported: true,
              params: { invoiceEntityId: inv.id, expectedTotalCents: expectedTotal, recordedTotalCents: totalCents },
            },
          });
        }
      }
    }

    // 8b. Invoice exceeds explicit approved ceiling
    const approvedCeiling = numCents(inv.payload.approvedCeilingCents);
    if (approvedCeiling !== null && approvedCeiling > 0 && totalCents > approvedCeiling) {
      const overage = totalCents - approvedCeiling;
      await pushFinding({
        category: 'inconsistent_billing_record',
        status: 'confirmed',
        title: `Invoice ${String(inv.payload.invoiceNumber ?? inv.sourceId)} exceeds approved amount`,
        summary: `Invoice total ($${(totalCents / 100).toFixed(2)}) exceeds approved work ceiling ($${(approvedCeiling / 100).toFixed(2)}) by $${(overage / 100).toFixed(2)}.`,
        amountCents: overage,
        currency: String(inv.payload.currency ?? 'USD'),
        confidence: 0.98,
        primaryEntityId: inv.id,
        subjectKey: `inv_over_ceiling:${inv.sourceId}:${overage}`,
        provenance: [provenanceOf(inv)],
        evidence: [
          { kind: 'billing_ceiling_breach', entityId: inv.id, label: `Over approved ceiling by $${(overage / 100).toFixed(2)}`, amountCents: overage },
        ],
        assumptions: ['Billing invariant prohibits invoicing beyond customer-approved ceiling without a separate change order.'],
        recommendedAction: {
          actionType: 'reconcile_billing_conflict',
          summary: `Adjust invoice ${String(inv.payload.invoiceNumber ?? inv.sourceId)} to match approved amount`,
          requiresApproval: true,
          supported: true,
          params: { invoiceEntityId: inv.id, approvedCeilingCents: approvedCeiling, recordedTotalCents: totalCents },
        },
      });
    }
  }

  // 8c. Duplicate invoice number across distinct records with different amounts or customers
  for (const [invNum, list] of invoicesByNumber.entries()) {
    if (list.length < 2) continue;
    const amounts = new Set(list.map((i) => numCents(i.payload.totalCents)));
    const customers = new Set(list.map((i) => norm(i.payload.customerName ?? i.payload.customerEmail)));
    if (amounts.size > 1 || customers.size > 1) {
      const numeric = list.map((i) => numCents(i.payload.totalCents) ?? 0);
      const spread = Math.max(...numeric) - Math.min(...numeric);
      const amountCents = spread > 0 ? spread : Math.max(...numeric);
      await pushFinding({
        category: 'inconsistent_billing_record',
        status: 'confirmed',
        title: `Duplicate invoice number collision: ${invNum.toUpperCase()}`,
        summary: `${list.length} active invoices share number ${invNum.toUpperCase()} with conflicting amounts or customers.`,
        amountCents,
        currency: 'USD',
        confidence: 0.97,
        primaryEntityId: list[0]!.id,
        subjectKey: `inv_dup_num:${invNum}:${list.map((i) => i.sourceId).sort().join(',')}`,
        provenance: list.map((i) => provenanceOf(i)),
        evidence: list.map((i) => ({
          kind: 'colliding_invoice',
          entityId: i.id,
          label: `${invNum.toUpperCase()} (${i.sourceSystem}:${i.sourceId})`,
          amountCents: numCents(i.payload.totalCents) ?? 0,
        })),
        assumptions: ['Distinct active invoices must not reuse the same invoice number across different amounts or customers.'],
        recommendedAction: {
          actionType: 'reconcile_billing_conflict',
          summary: `Resolve duplicate invoice number ${invNum.toUpperCase()}`,
          requiresApproval: true,
          supported: true,
          params: { invoiceEntityIds: list.map((i) => i.id), invoiceNumber: invNum },
        },
      });
    }
  }

  // 8d. Open cross-source financial conflicts in `morf_os_conflicts`
  // Coalesce correlated financial field conflicts on the same entity + incoming source + identical delta
  // (e.g., totalCents & outstandingCents moving together on an unpaid invoice) to prevent double-counting.
  const conflictGroups = new Map<string, { primary: typeof graph.conflicts[number]; fields: string[]; conflictIds: string[]; delta: number; authVal: number; incVal: number }>();
  for (const c of graph.conflicts) {
    if (c.status !== 'open') continue;
    if (!['amountCents', 'totalCents', 'contractValueCents', 'outstandingCents'].includes(c.field)) continue;
    const authVal = numCents(c.authoritativeValue);
    const incVal = numCents(c.incomingValue);
    if (authVal === null || incVal === null || authVal === incVal) continue;
    const delta = Math.abs(authVal - incVal);
    const groupKey = `${c.entityId}:${c.incomingSource}:${c.incomingSourceId}:${delta}`;
    const existing = conflictGroups.get(groupKey);
    if (existing) {
      if (!existing.fields.includes(c.field)) existing.fields.push(c.field);
      existing.conflictIds.push(c.id);
    } else {
      conflictGroups.set(groupKey, { primary: c, fields: [c.field], conflictIds: [c.id], delta, authVal, incVal });
    }
  }

  for (const grp of conflictGroups.values()) {
    const { primary: c, fields, conflictIds, delta, authVal, incVal } = grp;
    const fieldLabel = fields.sort().join(', ');
    const entity = byId.get(c.entityId);
    await pushFinding({
      category: 'inconsistent_billing_record',
      status: 'confirmed',
      title: `Cross-source financial conflict on ${c.entityKind} (${fieldLabel})`,
      summary: `${c.authoritativeSource} reports $${(authVal / 100).toFixed(2)} while ${c.incomingSource} (${c.incomingSourceId}) reports $${(incVal / 100).toFixed(2)} — difference of $${(delta / 100).toFixed(2)}.`,
      amountCents: delta,
      currency: 'USD',
      confidence: 0.96,
      primaryEntityId: c.entityId,
      subjectKey: `conflict:${c.entityId}:${c.incomingSourceId}:${delta}`,
      provenance: [
        ...(entity ? [provenanceOf(entity)] : []),
        { sourceSystem: c.incomingSource, sourceId: c.incomingSourceId, entityId: c.entityId, timestamp: c.detectedAt },
      ],
      evidence: [
        { kind: 'source_conflict', entityId: c.entityId, label: `${c.authoritativeSource}=$${(authVal / 100).toFixed(2)} vs ${c.incomingSource}=$${(incVal / 100).toFixed(2)} (${fieldLabel})`, amountCents: delta, observedAt: c.detectedAt },
      ],
      assumptions: ['Authoritative record was preserved without silent overwrite; correlated field discrepancies on the same record are counted once.'],
      recommendedAction: {
        actionType: 'reconcile_billing_conflict',
        summary: `Resolve $${(delta / 100).toFixed(2)} discrepancy between ${c.authoritativeSource} and ${c.incomingSource}`,
        requiresApproval: true,
        supported: true,
        params: { conflictId: c.id, conflictIds, entityId: c.entityId, fields, authoritativeCents: authVal, incomingCents: incVal },
      },
    });
  }

  const confirmed = findings.filter((f) => f.status === 'confirmed');
  const needsReview = findings.filter((f) => f.status === 'needs_review');
  const countsByCategory: Record<FindingCategory, number> = {
    unbilled_completed_work: 0,
    overdue_invoice: 0,
    unrecorded_change_order: 0,
    duplicate_expense: 0,
    missed_customer_followup: 0,
    unapplied_payment: 0,
    potential_subscription_waste: 0,
    inconsistent_billing_record: 0,
  };
  for (const f of confirmed) countsByCategory[f.category] += 1;

  return {
    asOfDate: options.asOfDate,
    confirmed,
    needsReview,
    totalConfirmedCents: confirmed.reduce((s, f) => s + f.amountCents, 0),
    countsByCategory,
  };
}

/**
 * Run deterministic Money Finder over the tenant's persisted graph and upsert findings idempotently
 * into `morf_os_findings`.
 */
export async function runMoneyFinder(store: OsStore, options: MoneyFinderOptions): Promise<MoneyFinderResult> {
  await ensureOsSchema(store);
  const graph = await readBusinessGraph(store);
  const result = await analyzeBusinessGraph(graph, options);

  await inOsTx(store, async (tx) => {
    for (const f of [...result.confirmed, ...result.needsReview]) {
      await tx.query(
        `INSERT INTO morf_os_findings (
          id, organization_id, dedupe_key, category, status, verification_state,
          title, summary, amount_cents, currency, confidence, primary_entity_id,
          provenance_json, evidence_json, assumptions_json, recommended_action_json
        ) VALUES ($1, $2, $3, $4, $5, 'discovered', $6, $7, $8, $9, $10, $11, $12::jsonb, $13::jsonb, $14::jsonb, $15::jsonb)
        ON CONFLICT (organization_id, dedupe_key) DO UPDATE SET
          status = EXCLUDED.status,
          title = EXCLUDED.title,
          summary = EXCLUDED.summary,
          amount_cents = EXCLUDED.amount_cents,
          confidence = EXCLUDED.confidence,
          provenance_json = EXCLUDED.provenance_json,
          evidence_json = EXCLUDED.evidence_json,
          assumptions_json = EXCLUDED.assumptions_json,
          recommended_action_json = EXCLUDED.recommended_action_json,
          last_detected_at = clock_timestamp()`,
        [
          f.id,
          tx.tenantId,
          f.dedupeKey,
          f.category,
          f.status,
          f.title,
          f.summary,
          f.amountCents,
          f.currency,
          f.confidence,
          f.primaryEntityId,
          JSON.stringify(f.provenance),
          JSON.stringify(f.evidence),
          JSON.stringify(f.assumptions),
          JSON.stringify(f.recommendedAction),
        ],
      );
    }
  });

  return result;
}

export async function verifyFinding(
  store: OsSql,
  input: { findingId: string; verifiedBy: string; state?: 'verified' | 'dismissed' },
): Promise<void> {
  await ensureOsSchema(store);
  const next = input.state ?? 'verified';
  const rows = await store.query<{ id: string }>(
    `UPDATE morf_os_findings
        SET verification_state = $3, verified_at = clock_timestamp(), verified_by = $4
      WHERE organization_id = $1 AND id = $2
      RETURNING id`,
    [store.tenantId, input.findingId, next, input.verifiedBy],
  );
  if (!rows.length) throw new Error(`Finding ${input.findingId} not found in tenant ${store.tenantId}.`);
}

export async function readPersistedFindings(store: OsSql): Promise<MoneyFinding[]> {
  await ensureOsSchema(store);
  const rows = await store.query<{
    id: string;
    dedupe_key: string;
    category: FindingCategory;
    status: FindingStatus;
    verification_state: FindingVerificationState;
    title: string;
    summary: string;
    amount_cents: string | number;
    currency: string;
    confidence: number;
    primary_entity_id: string;
    provenance_json: FindingProvenance[] | string;
    evidence_json: FindingEvidence[] | string;
    assumptions_json: string[] | string;
    recommended_action_json: RecommendedAction | string;
    first_detected_at: Date | string;
    last_detected_at: Date | string;
  }>(
    `SELECT * FROM morf_os_findings WHERE organization_id = $1 ORDER BY amount_cents DESC, id`,
    [store.tenantId],
  );
  const parse = <T>(v: T | string): T => (typeof v === 'string' ? (JSON.parse(v) as T) : v);
  const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
  return rows.map((r) => ({
    id: r.id,
    dedupeKey: r.dedupe_key,
    category: r.category,
    status: r.status,
    verificationState: r.verification_state,
    title: r.title,
    summary: r.summary,
    amountCents: Number(r.amount_cents),
    currency: r.currency,
    confidence: Number(r.confidence),
    primaryEntityId: r.primary_entity_id,
    provenance: parse<FindingProvenance[]>(r.provenance_json),
    evidence: parse<FindingEvidence[]>(r.evidence_json),
    assumptions: parse<string[]>(r.assumptions_json),
    recommendedAction: parse<RecommendedAction>(r.recommended_action_json),
    firstDetectedAt: iso(r.first_detected_at),
    lastDetectedAt: iso(r.last_detected_at),
  }));
}
