import { toCents } from '../format.js';
import { cell, fieldNames, fieldsFor, labelOf, RendererShell, type Row, type WidgetRendererProps } from './parts.js';

/** Bar length is a visual ratio only; every bar carries its formatted value as text. */
function magnitude(v: unknown): number {
  const c = toCents(v);
  if (c !== null) return Number(c < 0n ? -c : c);
  return typeof v === 'number' && Number.isFinite(v) ? Math.abs(v) : 0;
}

// Series are told apart by fill pattern and by their text label, never by color alone.
const SERIES_FILL = ['var(--w-accent, Highlight)', 'transparent'];

export function Bar(props: WidgetRendererProps) {
  const { spec, result, view } = props;
  const fields = fieldsFor(spec, view);
  const [x] = fieldNames(spec, 'x');
  const ys = fieldNames(spec, 'y');
  return (
    <RendererShell {...props}>
      {() => {
        const rows = result.rows as Row[];
        const max = Math.max(1, ...rows.flatMap((r) => ys.map((y) => magnitude(r[y]))));
        return (
          <div>
            <ul aria-label="Legend" style={{ listStyle: 'none', margin: '0 0 0.5rem', padding: 0, display: 'flex', gap: '1rem', fontSize: 'var(--w-text-sm, 0.8125rem)', color: 'var(--w-muted, GrayText)' }}>
              {ys.map((y, si) => (
                <li key={y} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                  <span aria-hidden="true" style={{ display: 'inline-block', width: '0.8rem', height: '0.8rem', background: SERIES_FILL[si % 2], border: '1px solid var(--w-accent, Highlight)' }} />
                  {labelOf(y, fields)}
                </li>
              ))}
            </ul>
            <dl style={{ margin: 0, display: 'grid', gap: '0.6rem' }}>
              {rows.map((row, i) => (
                <div key={x ? String(row[x]) : i}>
                  <dt style={{ fontWeight: 600 }}>{x ? cell(row, x, fields) : ''}</dt>
                  {ys.map((y, si) => (
                    <dd key={y} style={{ margin: '0.2rem 0 0', display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: '0.5rem' }}>
                      <span aria-hidden="true" style={{ display: 'block', height: '0.6rem', border: '1px solid var(--w-accent, Highlight)', borderRadius: 'var(--w-radius-sm, 4px)' }}>
                        <span
                          data-bar=""
                          style={{
                            display: 'block',
                            height: '100%',
                            width: `${((magnitude(row[y]) / max) * 100).toFixed(2)}%`,
                            background: SERIES_FILL[si % 2],
                            transition: 'width var(--w-motion, 0ms) var(--w-ease, ease)',
                          }}
                        />
                      </span>
                      <span data-value="" style={{ fontVariantNumeric: 'tabular-nums', fontSize: 'var(--w-text-sm, 0.8125rem)' }}>
                        {labelOf(y, fields)}: {cell(row, y, fields)}
                      </span>
                    </dd>
                  ))}
                </div>
              ))}
            </dl>
          </div>
        );
      }}
    </RendererShell>
  );
}
