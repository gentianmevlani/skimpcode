// @vitest-environment happy-dom
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WorkspaceHostClient } from '../src/workspace-product/workspaceClient';
import type { V4Ctx } from '../src/workspace-product/v4/model';
import { ObservatoryPage } from '../src/workspace-product/v4/observatory';
import * as ui from '../src/workspace-product/v4/ui';

vi.mock('../src/workspace-product/v4/embeds', () => ({ CodeAtlas3D: () => null }));
vi.mock('../src/workspace-product/v4/work', () => ({ ApprovalCard: () => null }));

const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const sample = {
  at: ago(2), providerId: 'codex', modelId: 'gpt-5.4', protocol: 'apply_patch', outcome: 'published',
  checks: 1, rejected: 0, typeRejections: 0, contractRejections: 0, tokensUsed: 12, inferenceUsd: 0,
};
const history = { schema: 'islx.native-edit-history/v1', status: 'ready', limited: false, runs: [sample] };
const economics = (editHistory: unknown) => ({ schema: 'islx.workspace-economics/v2', editHistory });
function merge(client: WorkspaceHostClient, data: object) {
  (client as unknown as { mergeRemoteSnapshot(data: object): void }).mergeRemoteSnapshot(data);
  return client.getSnapshot().economics.editHistory;
}

it('drops extra fields, rejects a bad batch and cannot reuse history from an earlier project', async () => {
  const client = new WorkspaceHostClient();
  onTestFinished(() => client.dispose());
  const report = economics({ ...history, paths: ['private'], runs: [{ ...sample, prompt: 'secret' }] });
  expect(merge(client, { economics: report })).toEqual(history);
  expect(merge(client, { project: { repoPath: '/new' } })).toBeUndefined();
  for (const invalid of [
    { providerId: 'other' }, { at: 'bad' }, { protocol: 'Read' }, { modelId: 'a b' }, { modelId: 'auto' }, { checks: 0 },
    { outcome: 'repaired' }, { outcome: 'stopped' }, { rejected: 1 }, { typeRejections: 1 },
    { tokensUsed: -1 }, { tokensUsed: 1.2 }, { inferenceUsd: Infinity }, { inferenceUsd: '0' },
  ]) {
    const malformed = { ...history, runs: [sample, { ...sample, ...invalid }] };
    expect(merge(client, { economics: economics(malformed) })).toMatchObject({ status: 'unavailable', runs: [] });
  }
  for (const invalid of [{ status: 'unavailable' }, { runs: Array(257).fill(sample) }, { schema: 'old' }]) {
    expect(merge(client, { economics: economics({ ...history, ...invalid }) })).toMatchObject({ status: 'unavailable', runs: [] });
  }
  expect(merge(client, { economics: { ...report, schema: 'islx.workspace-economics/v1' } })).toBeUndefined();
  expect(merge(client, { economics: report })).toEqual(history);
  await client.openProject('/standalone');
  expect(client.getSnapshot().economics.editHistory).toBeUndefined();
});

async function mount(editHistory: object, tasks: object[] = [], totals: object = {}) {
  vi.stubGlobal('React', React);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new WorkspaceHostClient();
  merge(client, { project: { name: 'PRIVATE-PROJECT' }, economics: { ...economics(editHistory), ...totals }, tasks });
  const el = document.body.appendChild(document.createElement('div'));
  const root = createRoot(el);
  const download = vi.spyOn(ui, 'downloadText').mockImplementation(() => {});
  onTestFinished(async () => {
    await act(async () => root.unmount());
    el.remove();
    download.mockRestore();
    client.dispose();
    vi.unstubAllGlobals();
  });
  const ctx = { client, snap: client.getSnapshot() } as V4Ctx;
  await act(async () => root.render(createElement(ObservatoryPage, { ctx, embedded: true })));
  const panel = el.querySelector('[aria-label="Native edit outcomes"]')!;
  const click = async (text: string) => {
    const button = Array.from(el.querySelectorAll('button')).find(b => b.textContent?.trim() === text)!;
    await act(async () => button.click());
  };
  const rows = () => Array.from(panel.querySelectorAll('tbody tr'), row => Array.from(row.querySelectorAll('td'), cell => cell.textContent));
  return { panel, click, rows, download };
}

it('counts each edit turn once by model and tool, including failures and missing prices', async () => {
  const { panel, rows } = await mount({ ...history, limited: true, runs: [
    sample,
    { ...sample, outcome: 'repaired', checks: 2, typeRejections: 1, rejected: 1, inferenceUsd: 0.03 },
    { ...sample, outcome: 'stopped', checks: 3, typeRejections: 1, contractRejections: 2, rejected: 3, inferenceUsd: null },
    { ...sample, outcome: 'unverified', tokensUsed: null },
    { ...sample, providerId: 'claude-code', protocol: 'edit' },
    { ...sample, providerId: 'claude-code', protocol: 'write', inferenceUsd: 0.0000003 },
    { ...sample, modelId: 'other', inferenceUsd: 0.03 }, { ...sample, modelId: 'other', inferenceUsd: 0.02 },
  ] });
  expect(rows()).toEqual([
    ['4', '1', '1', '1', '1', 'Unknown', 'Unknown'],
    ['2', '2', '0', '0', '0', '24', '$0.05'],
    ['1', '1', '0', '0', '0', '12', '$0'],
    ['1', '1', '0', '0', '0', '12', '<$0.000001'],
  ]);
  expect(panel.querySelectorAll('th[scope="row"]')).toHaveLength(4);
  for (const text of ['Codex · apply_patch', 'Claude Code · Edit', 'Claude Code · Write', 'TypeScript 2', 'Contract 2', 'Up to 256']) {
    expect(panel.textContent).toContain(text);
  }
});

it('filters displayed and exported edit history together, including when ordinary tasks are absent', async () => {
  const { panel, click, rows, download } = await mount({ ...history, runs: [
    { ...sample, prompt: 'private' }, { ...sample, at: ago(20) }, { ...sample, at: ago(80) },
    { ...sample, at: ago(100) }, { ...sample, at: ago(-1) },
  ] });
  expect(rows()[0][0]).toBe('2');
  await click('90d');
  expect(rows()[0][0]).toBe('3');
  await click('7d');
  expect(rows()[0][0]).toBe('1');
  expect(panel.textContent).toContain('1 turn');
  await click('Export metrics');
  const metrics = JSON.parse(download.mock.calls[0][1]);
  expect(metrics.range).toBe('7d');
  expect(metrics.nativeEdits.groups).toMatchObject([{ turns: 1, modelId: sample.modelId, published: 1, inferenceUsd: 0 }]);
  expect(metrics.tasksByRoute).toEqual([]);
});

it('exports grouped metrics without project names, exact times, task IDs, prompts or nested receipt data', async () => {
  const task = {
    createdAt: sample.at, taskId: 'PRIVATE-ID', prompt: 'PRIVATE-PROMPT', routeReason: 'PRIVATE-REASON',
    output: { value: 'PRIVATE-OUTPUT' }, domain: 'PRIVATE-DOMAIN', approvalId: 'PRIVATE-APPROVAL',
    status: 'BLOCKED', blockedPaths: ['PRIVATE-PATH'], routeTier: 'PRIVATE-TIER', executionPath: 'PRIVATE-EXECUTION',
    receipt: { core: { permission: 'PRIVATE-PERMISSION' } }, receiptId: 'PRIVATE-RECEIPT', receiptHash: 'PRIVATE-HASH',
    capabilityId: 'PRIVATE-CAPABILITY', decision: 'PRIVATE-DECISION', candidateJs: 'PRIVATE-CODE',
  };
  const { download, click } = await mount({
    ...history, limited: true, runs: [
      { ...sample, files: ['PRIVATE-FILE'], inferenceUsd: 0.04 },
      { ...sample, outcome: 'stopped', checks: 3, rejected: 3, typeRejections: 1, contractRejections: 2, inferenceUsd: null, tokensUsed: null },
      { ...sample, modelId: 'other', protocol: 'mixed' },
    ],
  }, [task, { ...task, routeTier: { id: 'PRIVATE-OBJECT' } }, { ...task, createdAt: ago(31) }], {
    unpricedRuns: 1, totalInferenceUsd: 2, reportedInferenceUsd: 0.07, byTier: { frontier: { count: 'PRIVATE-COUNT' } },
  });
  await click('Export metrics');
  const [filename, json] = download.mock.calls[0];
  expect(filename).toBe('skimpcode-run-metrics-30d.json');
  expect(json).not.toContain('PRIVATE');
  expect(json).not.toContain(sample.at);
  const metrics = JSON.parse(json);
  expect(metrics.schema).toBe('skimpcode.run-metrics/v1');
  expect(metrics.tasksByRoute).toEqual([{ route: 'none', outcome: 'blocked', turns: 2, modelFreeReuse: 0 }]);
  expect(metrics.sessionEconomics).toMatchObject({ unpricedRuns: 1, totalInferenceUsd: null, reportedInferenceUsd: 0.07 });
  expect(metrics.nativeEdits).toMatchObject({ status: 'ready', limited: true, groups: [
    { turns: 2, providerId: 'codex', modelId: sample.modelId, protocol: 'apply_patch', published: 1, stopped: 1, rejected: 3,
      typeRejections: 1, contractRejections: 2, tokensUsed: null, unpricedTurns: 1, reportedInferenceUsd: 0.04, inferenceUsd: null },
    { turns: 1, modelId: 'other', protocol: 'mixed', inferenceUsd: 0, unpricedTurns: 0 },
  ] });
});

it('keeps unverifiable history distinct from a period without edits', async () => {
  const { panel } = await mount({ ...history, status: 'unavailable' });
  expect(panel.textContent).toContain('could not be verified');
  expect(panel.querySelector('table')).toBeNull();
  expect(panel.textContent).not.toContain('0 turns');
});
