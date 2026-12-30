import { cell, fieldNames, fieldsFor, RendererShell, type Row, type WidgetRendererProps } from './parts.js';

/** One figure. Reads the first row the view returns; it never adds rows up. */
export function Stat(props: WidgetRendererProps) {
  const { spec, result, view } = props;
  const fields = fieldsFor(spec, view);
  const [valueField] = fieldNames(spec, 'value');
  const labels = fieldNames(spec, 'label');
  return (
    <RendererShell {...props}>
      {() => {
        const row = result.rows[0] as Row;
        return (
          <div>
            <p
              data-value=""
              style={{
                margin: 0,
                fontFamily: 'var(--w-font-display, inherit)',
                fontSize: 'var(--w-text-figure, 1.75rem)',
                fontWeight: 700,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {valueField ? cell(row, valueField, fields) : '—'}
            </p>
            {labels.map((name) => (
              <p key={name} style={{ margin: 0, color: 'var(--w-muted, GrayText)', fontSize: 'var(--w-text-sm, 0.8125rem)' }}>
                {cell(row, name, fields)}
              </p>
            ))}
          </div>
        );
      }}
    </RendererShell>
  );
}
