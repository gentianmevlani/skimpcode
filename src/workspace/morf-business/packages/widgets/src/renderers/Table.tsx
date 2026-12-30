import { cell, fieldsFor, labelOf, RendererShell, StatusBadge, titleId, type Row, type WidgetRendererProps } from './parts.js';

export function Table(props: WidgetRendererProps) {
  const { spec, result, view } = props;
  const fields = fieldsFor(spec, view);
  const th = { textAlign: 'left', padding: '0.4rem 0.5rem', borderBottom: '1px solid var(--w-line, currentColor)', color: 'var(--w-muted, GrayText)', fontWeight: 600, fontSize: 'var(--w-text-sm, 0.8125rem)' } as const;
  const td = { padding: '0.4rem 0.5rem', borderBottom: '1px solid var(--w-line, currentColor)', verticalAlign: 'top' } as const;
  const numeric = (name: string) => {
    const t = fields.get(name)?.type;
    return t === 'Money' || t === 'Int' || t === 'Decimal';
  };
  return (
    <RendererShell {...props}>
      {() => (
        <table aria-labelledby={titleId(spec)} style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>
              {spec.fields.map((f) => (
                <th key={f.name} scope="col" style={{ ...th, textAlign: numeric(f.name) ? 'right' : 'left' }}>
                  {labelOf(f.name, fields)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(result.rows as Row[]).map((row, i) => (
              <tr key={typeof row.id === 'string' || typeof row.id === 'number' ? String(row.id) : i}>
                {spec.fields.map((f) => (
                  <td
                    key={f.name}
                    style={{ ...td, textAlign: numeric(f.name) ? 'right' : 'left', fontVariantNumeric: numeric(f.name) ? 'tabular-nums' : undefined }}
                  >
                    {f.role === 'status' ? <StatusBadge value={row[f.name]} /> : cell(row, f.name, fields)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </RendererShell>
  );
}
