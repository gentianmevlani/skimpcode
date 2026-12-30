// @vitest-environment happy-dom
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import { AssuranceEconomicsSurface } from '../src/workspace-product/AssuranceEconomicsSurface';

afterEach(() => vi.unstubAllGlobals());

function render(economics: Record<string, unknown>) {
  const client = new WorkspaceHostClient();
  (client as unknown as { mergeRemoteSnapshot(data: unknown): void }).mergeRemoteSnapshot({
    economics, capitalSummary: { liveSpendUsd: 9999 },
  });
  vi.stubGlobal('React', React);
  const snapshot = client.getSnapshot();
  const html = renderToStaticMarkup(React.createElement(AssuranceEconomicsSurface, { client, snapshot }));
  return { economics: snapshot.economics, html };
}

it('v1 tier totals and unverified spend fields stay estimates after normalization', () => {
  const { economics, html } = render({
    schema: 'islx.workspace-economics/v1', totalInferenceUsd: 4.5, totalUsd: 5, totalRuns: 3,
    byTier: { frontier: { count: 3, inferenceUsd: 4.5 } },
  });
  expect(economics.totalInferenceUsd).toBeNull();
  expect(economics.liveSpendUsd).toBeNull();
  expect(economics.estimatedInferenceUsd).toBe(4.5);
  expect(economics.byTier.frontier.inferenceUsd).toBeNull();
  expect(html).toContain('Cost unknown');
  expect(html).toContain('$4.500000 tier estimate');
  expect(html).not.toContain('live spend');
});

it('unknown prices cannot become zero during rendering, while an explicit zero is preserved', () => {
  const base = { schema: 'islx.workspace-economics/v2', totalRuns: 2, unpricedRuns: 0, totalInferenceUsd: 0 };
  const { economics, html } = render({ ...base, unpricedRuns: 1, reportedInferenceUsd: 0.2 });
  expect(economics.totalInferenceUsd).toBeNull();
  expect(html).toContain('1 unpriced');
  expect(html).toContain('$0.200000 reported so far');
  expect(render(base).economics.totalInferenceUsd).toBe(0);
  expect(render(base).html).toContain('$0 inference cost');
  for (const bad of ['0', null, undefined, -1, Infinity, NaN]) {
    expect(render({ ...base, totalInferenceUsd: bad }).economics.totalInferenceUsd).toBeNull();
  }
});
