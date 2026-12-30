import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { IslxWorkspaceController } from '../src/controller.mjs';

test('a folder that is not there is refused, and the open project stays open', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'open-project-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = process.env.HOME;
  process.env.HOME = dir;
  t.after(() => { process.env.HOME = home; });
  const here = join(dir, 'here');
  mkdirSync(here);
  writeFileSync(join(dir, 'a-file'), '');
  const host = new IslxWorkspaceController({ workspaceRoot: here, stateDir: join(dir, 'state') });
  t.after(() => host.close());
  await host.openProject(here);
  for (const gone of [join(dir, 'moved'), join(dir, 'a-file'), '~/no-such-folder-of-mine-5510']) {
    const opened = await host.openProject(gone);
    assert.equal(opened.ok, false, gone);
    assert.equal(opened.code, 'PROJECT_NOT_FOUND', gone);
    assert.match(opened.reason, /not there/);
    assert.equal(host.workspaceRoot, here);
  }
  assert.equal(existsSync(join(dir, 'moved')), false);
  // The dialog suggests ~/code/project, so ~ is the home folder.
  mkdirSync(join(dir, 'code'));
  assert.notEqual((await host.openProject('~/code')).ok, false);
  assert.equal(host.workspaceRoot, join(dir, 'code'));
});

// It read and hashed every file on the main thread: 4.5 s without a click or a timer for a 12,937 file project.
test('opening a project does not index its files unless the owner turned that on', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'open-project-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [one, two] = ['one', 'two'].map((name) => {
    const root = join(dir, name);
    mkdirSync(root);
    writeFileSync(join(root, 'a.mjs'), 'export const a = 1;\n');
    return root;
  });
  const host = new IslxWorkspaceController({ workspaceRoot: one, stateDir: join(dir, 'state') });
  t.after(() => host.close());
  const indexed = (opened) => opened.reflexExecutions.filter((e) => e.targetCapabilityOrSkillId === 'vibecheck.code_graph');
  assert.deepEqual(indexed(await host.openProject(one)), []);
  await host.listReflexesAndToggle({ reflexId: 'reflex.on_repo_open_vibecheck', enabled: true });
  const [run] = indexed(await host.openProject(two));
  assert.equal(run?.ok, true);
  assert.deepEqual(run.output.fingerprint.fileCount, 1);
});
