/**
 * The home grid: one layout, 4 columns, every widget a live view read.
 * Presets change only the `--w-*` custom properties on the root — the DOM tree
 * is identical across presets. DOM order = reading order = keyboard order.
 */
import type { CSSProperties } from 'react';
import { resolveParams, useViewResult } from './data.js';
import { orderedPlacements } from './layout.js';
import { tokensToCssVars } from './presets.js';
import { WidgetFrame, WidgetView } from './renderers/index.js';
import type { HomeLayout, UserParams, ViewFetcher, ViewManifest, WidgetCatalog, WidgetSpec, WidgetTokens } from './types.js';

/** Static rules only (no owner content): narrow screens stack, reduced motion stops transitions. */
export const HOME_GRID_CSS = [
  '[data-home-grid] > [data-cell]:focus-visible { outline: 2px solid var(--w-accent, Highlight); outline-offset: 2px; }',
  '@media (max-width: 760px) { [data-home-grid] { grid-template-columns: minmax(0, 1fr) !important; } [data-home-grid] > [data-cell] { grid-column: auto !important; grid-row: auto !important; } }',
  '@media (prefers-reduced-motion: reduce) { [data-home-grid] *, [data-widget] * { transition: none !important; animation: none !important; } }',
].join('\n');

export interface WidgetCardProps {
  spec: WidgetSpec;
  fetcher: ViewFetcher;
  user?: UserParams;
  tokens?: WidgetTokens;
  manifest?: ViewManifest;
}

/** One widget, reading its view. Loading and errors render as text; no number before the view answers. */
export function WidgetCard({ spec, fetcher, user, tokens, manifest }: WidgetCardProps) {
  const params = resolveParams(spec, user);
  const state = useViewResult(spec, params, fetcher);
  const view = manifest?.views.find((v) => v.id === spec.viewId);
  if (state.status === 'ready') return <WidgetView spec={spec} result={state.result} tokens={tokens} view={view} />;
  return (
    <WidgetFrame spec={spec} tokens={tokens}>
      {state.status === 'loading' ? (
        <p data-loading="" aria-live="polite" style={{ margin: 0, color: 'var(--w-muted, GrayText)' }}>
          Loading…
        </p>
      ) : (
        <p data-error="" role="alert" style={{ margin: 0, color: 'var(--w-ink, CanvasText)' }}>
          {state.message}
        </p>
      )}
    </WidgetFrame>
  );
}

export interface HomeGridProps {
  catalog: WidgetCatalog;
  layout: HomeLayout;
  fetcher: ViewFetcher;
  /** Omit to inherit `--w-*` from the host (the desktop maps them to its theme). */
  tokens?: WidgetTokens;
  manifest?: ViewManifest;
  user?: UserParams;
  label?: string;
}

export function HomeGrid({ catalog, layout, fetcher, tokens, manifest, user, label = 'Home' }: HomeGridProps) {
  const placed = orderedPlacements(layout, catalog);
  const root: CSSProperties = {
    ...(tokens ? (tokensToCssVars(tokens) as CSSProperties) : {}),
    display: 'grid',
    gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
    gridAutoRows: 'minmax(9rem, auto)',
    gap: 'var(--w-gap, 1rem)',
    background: 'var(--w-paper, transparent)',
    color: 'var(--w-ink, inherit)',
  };
  return (
    <div data-home-grid="" data-preset={tokens?.presetId ?? layout.preset} role="region" aria-label={label} style={root}>
      <style>{HOME_GRID_CSS}</style>
      {placed.map(({ spec, x, y }) => (
        <div
          key={spec.id}
          data-cell={spec.id}
          tabIndex={0}
          aria-labelledby={`w-${spec.id}-title`}
          style={{ gridColumn: `${x + 1} / span ${spec.size.w}`, gridRow: `${y + 1} / span ${spec.size.h}`, minWidth: 0 }}
        >
          <WidgetCard spec={spec} fetcher={fetcher} user={user} manifest={manifest} />
        </div>
      ))}
    </div>
  );
}
