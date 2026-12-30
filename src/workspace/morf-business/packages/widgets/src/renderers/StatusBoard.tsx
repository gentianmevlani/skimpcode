import { cell, fieldNames, fieldsFor, RendererShell, StatusBadge, type Row, type WidgetRendererProps } from './parts.js';

/** One tile per status: the status as text, its count beside it. */
export function StatusBoard(props: WidgetRendererProps) {
  const { spec, result, view } = props;
  const fields = fieldsFor(spec, view);
  const [status] = fieldNames(spec, 'status');
  const [value] = fieldNames(spec, 'value');
  return (
    <RendererShell {...props}>
      {() => (
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(7rem, 1fr))', gap: 'calc(var(--w-gap, 1rem) * 0.5)' }}>
          {(result.rows as Row[]).map((row, i) => (
            <li
              key={status ? String(row[status]) : i}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', padding: '0.5rem', border: '1px solid var(--w-line, currentColor)', borderRadius: 'var(--w-radius-sm, 6px)' }}
            >
              {status && <StatusBadge value={row[status]} />}
              {value && (
                <span data-value="" style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>
                  {cell(row, value, fields)}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </RendererShell>
  );
}
