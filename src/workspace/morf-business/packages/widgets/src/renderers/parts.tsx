import type { CSSProperties, ReactNode } from 'react';
import { CONTRACTOR_OS_VIEW_FIELDS } from '../catalog/contractor-os.js';
import { formatAsOf, formatValue, statusLabel, viewLabel } from '../format.js';
import { tokensToCssVars } from '../presets.js';
import type { ViewField, ViewManifestEntry, ViewResult, WidgetSpec, WidgetTokens } from '../types.js';

/** Every renderer takes exactly this. `view` (the manifest entry) supplies field types and labels. */
export interface WidgetRendererProps {
  spec: WidgetSpec;
  result: ViewResult;
  tokens?: WidgetTokens;
  view?: ViewManifestEntry;
}

export type Row = Record<string, unknown>;

export function fieldsFor(spec: WidgetSpec, view?: ViewManifestEntry): Map<string, ViewField> {
  const list = view?.fields ?? CONTRACTOR_OS_VIEW_FIELDS[spec.viewId] ?? [];
  return new Map(list.map((f) => [f.name, f]));
}

export function fieldNames(spec: WidgetSpec, role: WidgetSpec['fields'][number]['role']): string[] {
  return spec.fields.filter((f) => f.role === role).map((f) => f.name);
}

export function cell(row: Row, name: string, fields: Map<string, ViewField>): string {
  const currency = typeof row.currency === 'string' ? row.currency : undefined;
  return formatValue(row[name], fields.get(name), currency);
}

export function labelOf(name: string, fields: Map<string, ViewField>): string {
  return fields.get(name)?.label ?? statusLabel(name);
}

export const titleId = (spec: WidgetSpec) => `w-${spec.id}-title`;

export function hasProvenance(result: ViewResult): boolean {
  const p = result?.provenance;
  return Boolean(p && p.contractHash && p.sqlHash && result.asOf);
}

const s = {
  frame: {
    boxSizing: 'border-box',
    display: 'flex',
    flexDirection: 'column',
    gap: 'calc(var(--w-gap, 1rem) * 0.6)',
    height: '100%',
    minWidth: 0,
    padding: 'var(--w-pad, 1.25rem)',
    background: 'var(--w-card, Canvas)',
    color: 'var(--w-ink, CanvasText)',
    border: '1px solid var(--w-line, currentColor)',
    borderRadius: 'var(--w-radius, 12px)',
    fontFamily: 'var(--w-font-body, system-ui, sans-serif)',
    fontSize: 'var(--w-text, 1rem)',
  },
  title: {
    margin: 0,
    fontFamily: 'var(--w-font-display, inherit)',
    fontSize: 'var(--w-text, 1rem)',
    fontWeight: 600,
  },
  body: { flex: '1 1 auto', minHeight: 0, overflow: 'auto' },
  footer: { margin: 0, color: 'var(--w-muted, GrayText)', fontSize: 'var(--w-text-sm, 0.8125rem)' },
  empty: { margin: 0, color: 'var(--w-muted, GrayText)' },
  badge: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '0.35em',
    padding: '0.1em 0.55em',
    border: '1px solid var(--w-line, currentColor)',
    borderRadius: 'var(--w-radius-sm, 6px)',
    fontSize: 'var(--w-text-sm, 0.8125rem)',
    whiteSpace: 'nowrap',
  },
} satisfies Record<string, CSSProperties>;
export const styles = s;

/** The card around every widget: heading, body, provenance footer. */
export function WidgetFrame({
  spec,
  tokens,
  footer,
  children,
}: {
  spec: WidgetSpec;
  tokens?: WidgetTokens;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const style = tokens ? { ...s.frame, ...(tokensToCssVars(tokens) as CSSProperties) } : s.frame;
  return (
    <section data-widget={spec.id} data-kind={spec.kind} aria-labelledby={titleId(spec)} style={style}>
      <h2 id={titleId(spec)} style={s.title}>
        {spec.title}
      </h2>
      <div data-widget-body="" style={s.body}>
        {children}
      </div>
      {footer}
    </section>
  );
}

/** "from Billed by month · as of 2026-11-01 14:05 UTC" — visible text, not a tooltip. */
export function ProvenanceFooter({ spec, result, view }: { spec: WidgetSpec; result: ViewResult; view?: ViewManifestEntry }) {
  return (
    <p
      data-provenance=""
      data-view-id={result.viewId}
      data-contract-hash={result.provenance.contractHash}
      data-sql-hash={result.provenance.sqlHash}
      style={s.footer}
    >
      from {viewLabel(view?.id ?? spec.viewId)} · as of {formatAsOf(result.asOf)}
    </p>
  );
}

export function EmptyState({ spec }: { spec: WidgetSpec }) {
  return (
    <p data-empty="" style={s.empty}>
      {spec.emptyState}
    </p>
  );
}

export function Withheld({ message }: { message: string }) {
  return (
    <p data-error="" role="alert" style={s.empty}>
      {message}
    </p>
  );
}

const DONE = /^(paid|approved|complete|completed|closed|answered|done|active|won)$/;
const ALERT = /^(overdue|rejected|late|expired|declined|failed|blocked)$/;

/** Status is text first; the glyph is a redundant shape cue, never the only signal. */
export function StatusBadge({ value }: { value: unknown }) {
  const key = String(value ?? '').toLowerCase();
  const glyph = DONE.test(key) ? '●' : ALERT.test(key) ? '▲' : '◐';
  return (
    <span data-status={key} style={s.badge}>
      <span aria-hidden="true">{glyph}</span>
      {statusLabel(value)}
    </span>
  );
}

/**
 * Shared shell for every kind: provenance gate, empty state, footer. A result
 * without provenance renders no numbers at all.
 */
export function RendererShell({
  spec,
  result,
  tokens,
  view,
  children,
}: WidgetRendererProps & { children: () => ReactNode }) {
  if (!hasProvenance(result)) {
    return (
      <WidgetFrame spec={spec} tokens={tokens}>
        <Withheld message="Figures withheld: this result has no provenance." />
      </WidgetFrame>
    );
  }
  return (
    <WidgetFrame spec={spec} tokens={tokens} footer={<ProvenanceFooter spec={spec} result={result} view={view} />}>
      {result.rows.length === 0 ? <EmptyState spec={spec} /> : children()}
    </WidgetFrame>
  );
}
