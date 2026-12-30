import { toCents } from '../format.js';
import { cell, fieldNames, fieldsFor, labelOf, RendererShell, type Row, type WidgetRendererProps } from './parts.js';

function numeric(v: unknown): number {
  const c = toCents(v);
  if (c !== null) return Number(c);
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/** A decorative line plus the same points as readable text. */
export function Line(props: WidgetRendererProps) {
  const { spec, result, view } = props;
  const fields = fieldsFor(spec, view);
  const [x] = fieldNames(spec, 'x');
  const [y] = fieldNames(spec, 'y');
  return (
    <RendererShell {...props}>
      {() => {
        const rows = result.rows as Row[];
        const values = rows.map((r) => (y ? numeric(r[y]) : 0));
        const min = Math.min(0, ...values);
        const span = Math.max(1, Math.max(...values) - min);
        const step = rows.length > 1 ? 100 / (rows.length - 1) : 0;
        const points = values.map((v, i) => `${(i * step).toFixed(2)},${(40 - ((v - min) / span) * 40).toFixed(2)}`).join(' ');
        return (
          <div>
            <svg aria-hidden="true" viewBox="0 0 100 40" preserveAspectRatio="none" style={{ display: 'block', width: '100%', height: '4rem' }}>
              <polyline points={points} fill="none" stroke="var(--w-accent, Highlight)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
            </svg>
            <ol style={{ listStyle: 'none', margin: '0.5rem 0 0', padding: 0, display: 'grid', gap: '0.2rem', fontSize: 'var(--w-text-sm, 0.8125rem)' }}>
              {rows.map((row, i) => (
                <li key={x ? String(row[x]) : i} style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>{x ? cell(row, x, fields) : ''}</span>
                  <span data-value="" style={{ fontVariantNumeric: 'tabular-nums' }}>
                    {y ? `${labelOf(y, fields)}: ${cell(row, y, fields)}` : ''}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        );
      }}
    </RendererShell>
  );
}
