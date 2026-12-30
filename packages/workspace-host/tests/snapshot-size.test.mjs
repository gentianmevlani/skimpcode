import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { IslxWorkspaceController } from '../src/index.mjs';

// The snapshot crosses Electron IPC on every refresh (each new conversation, each switch). It shipped the whole
// snapshot twice and the repo-open vibecheck reflex's code graph twice more: 28 MB per new conversation.
test('getSnapshot sends the snapshot once, and reflex executions without their output payloads', async () => {
  const repo = join(import.meta.dirname, '..', '..', '..');
  const host = new IslxWorkspaceController({ workspaceRoot: repo, stateDir: mkdtempSync(join(tmpdir(), 'ws-snap-')) });
  await host.init();
  await host.openProject(repo);
  const res = await host.handleBridgeCommand({ type: 'workspace.getSnapshot', requestId: 'r1', payload: {} }, { trustedInternalCaller: true });
  assert.ok(res.snapshot);
  assert.equal(res.conversations, undefined, 'no top-level copy of the snapshot');
  for (const ex of [...res.snapshot.reflexHistory, ...(res.snapshot.reflexes?.executions ?? [])]) {
    assert.ok(Object.values(ex).every((v) => v === null || typeof v !== 'object'), 'summary fields only');
  }
  assert.ok(JSON.stringify(res).length < 4_000_000, `snapshot is ${(JSON.stringify(res).length / 1e6).toFixed(1)} MB`);
  await host.close();
});

test('a repository check does not send its code graph to the window', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'ws-vibe-'));
  writeFileSync(join(root, 'a.mjs'), 'export const a = 1;\n');
  const host = new IslxWorkspaceController({ workspaceRoot: root, stateDir: mkdtempSync(join(tmpdir(), 'ws-vibe-state-')) });
  t.after(() => host.close());
  await host.openProject(root);
  const ran = await host.handleBridgeCommand({ type: 'workspace.runVibecheck', requestId: 'r1', payload: {} }, { trustedInternalCaller: true });
  assert.equal(ran.ok, true);
  assert.equal(host.latestVibecheckReport.codeGraph.files.length, 1);
  const { snapshot } = await host.handleBridgeCommand({ type: 'workspace.getSnapshot', requestId: 'r2', payload: {} }, { trustedInternalCaller: true });
  for (const report of [ran, snapshot.latestVibecheckReport]) {
    assert.equal(report.verdict, host.latestVibecheckReport.verdict);
    assert.deepEqual(report.securityScan, host.latestVibecheckReport.securityScan);
    assert.equal(report.codeGraph, undefined);
    assert.equal(report.skillResult, undefined);
  }
});
