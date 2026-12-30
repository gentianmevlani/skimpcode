import { cell, fieldNames, fieldsFor, RendererShell, StatusBadge, type Row, type WidgetRendererProps } from './parts.js';

export function List(props: WidgetRendererProps) {
  const { spec, result, view } = props;
  const fields = fieldsFor(spec, view);
  const [label] = fieldNames(spec, 'label');
  const metas = fieldNames(spec, 'meta');
  const [value] = fieldNames(spec, 'value');
  const [status] = fieldNames(spec, 'status');
  return (
    <RendererShell {...props}>
      {() => (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 'calc(var(--w-gap, 1rem) * 0.5)' }}>
          {(result.rows as Row[]).map((row, i) => (
            <li
              key={typeof row.id === 'string' || typeof row.id === 'number' ? String(row.id) : i}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: '0.75rem',
                paddingBottom: 'calc(var(--w-gap, 1rem) * 0.5)',
                borderBottom: '1px solid var(--w-line, currentColor)',
              }}
            >
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', fontWeight: 600 }}>{label ? cell(row, label, fields) : ''}</span>
                {metas.length > 0 && (
                  <span style={{ display: 'block', color: 'var(--w-muted, GrayText)', fontSize: 'var(--w-text-sm, 0.8125rem)' }}>
                    {metas.map((m) => cell(row, m, fields)).join(' · ')}
                  </span>
                )}
              </span>
              <span style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                {value && <span data-value="">{cell(row, value, fields)}</span>}
                {status && <StatusBadge value={row[status]} />}
              </span>
            </li>
          ))}
        </ul>
      )}
    </RendererShell>
  );
}
