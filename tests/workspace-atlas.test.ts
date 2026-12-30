import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkspaceAtlas, type AtlasFileInspection } from '../electron/workspace-atlas';
import type { AtlasArchaeology, AtlasData, AtlasFog, AtlasRoute, AtlasTimeline } from '../src/workspace/morf/apps/desktop/shared/code-atlas';
import {
  aggregateActivity,
  buildFileIndex,
  filePositions,
  fogByModule,
  impactShape,
  modulePositions,
  parseRouteQuery,
  resolveFile,
  routeShape,
  timelineHeat,
} from '../src/workspace/morf/apps/desktop/src/components/code-atlas/layout';
import { webglAvailable } from '../src/workspace/morf/apps/desktop/src/components/code-atlas/scene';

const tempDirs: string[] = [];
// VibeCheck is optional (SkimpCode ships without it): the map's engine tests need it, the fallback test needs it absent.
const hasVibeCheck = await import('@wholestack/vibecheck').then(() => true, error => {
  if (existsSync(join(process.cwd(), 'vendor', '@wholestack', 'vibecheck', 'index.mjs'))) throw error;
  return false;
});

function createSampleRepo(): { root: string; outsideFile: string } {
  const base = mkdtempSync(join(tmpdir(), 'jargonaut-atlas-'));
  tempDirs.push(base);
  const root = join(base, 'repo');
  const outsideFile = join(base, 'outside.ts');
  writeFileSync(outsideFile, 'export const leaked = true;\n');

  mkdirSync(join(root, 'src', 'core'), { recursive: true });
  mkdirSync(join(root, 'src', 'ui'), { recursive: true });
  writeFileSync(
    join(root, 'package.json'),
    JSON.stringify({ name: 'atlas-fixture', type: 'module', main: 'src/index.ts' }, null, 2),
  );
  writeFileSync(
    join(root, 'src', 'core', 'math.ts'),
    [
      'export function computeOrbit(radius: number, angle: number): number {',
      '  return radius * Math.cos(angle);',
      '}',
      '',
      'export const ORBIT_SCALE = 1.5;',
      ...Array.from({ length: 140 }, (_, i) => `export const pad_${i} = ${i};`),
    ].join('\n') + '\n',
  );
  writeFileSync(
    join(root, 'src', 'ui', 'panel.ts'),
    [
      "import { computeOrbit, ORBIT_SCALE } from '../core/math';",
      '',
      'export function renderPanel(angle: number): string {',
      '  return `pos=${computeOrbit(ORBIT_SCALE, angle)}`;',
      '}',
    ].join('\n') + '\n',
  );
  writeFileSync(
    join(root, 'src', 'index.ts'),
    [
      "import { renderPanel } from './ui/panel';",
      '',
      'export function boot(): string {',
      '  return renderPanel(0.5);',
      '}',
    ].join('\n') + '\n',
  );
  writeFileSync(join(root, '.env'), 'API_KEY=super-secret-value\n');
  symlinkSync(outsideFile, join(root, 'src', 'escape.ts'));

  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Atlas Test',
    GIT_AUTHOR_EMAIL: 'atlas@example.com',
    GIT_COMMITTER_NAME: 'Atlas Test',
    GIT_COMMITTER_EMAIL: 'atlas@example.com',
  };
  execFileSync('git', ['init', '-b', 'main'], { cwd: root, env, stdio: 'ignore' });
  execFileSync('git', ['add', 'package.json', 'src/core/math.ts', 'src/ui/panel.ts', 'src/index.ts'], { cwd: root, env, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'Initial atlas fixture'], { cwd: root, env, stdio: 'ignore' });

  return { root: realpathSync(root), outsideFile: realpathSync(outsideFile) };
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('WorkspaceAtlas without VibeCheck', () => {
  it.runIf(!hasVibeCheck)('reports the code map unavailable instead of crashing', async () => {
    const { root } = createSampleRepo();
    await expect(new WorkspaceAtlas().query(root, 'data')).rejects.toThrow('The code map needs @wholestack/vibecheck');
  });
});

describe.runIf(hasVibeCheck)('WorkspaceAtlas 3D code graph queries', () => {
  it('builds 3D atlas data, supports search, impact, route, fog, timeline, history, and file inspection', async () => {
    const { root } = createSampleRepo();
    const atlas = new WorkspaceAtlas();

    const data = (await atlas.query(root, 'data', false)) as AtlasData;
    expect(data.projectName).toBe('repo');
    expect(data.modules.length).toBeGreaterThan(0);
    expect(data.totalFiles).toBeGreaterThanOrEqual(3);
    expect(data.totalSymbols).toBeGreaterThanOrEqual(3);

    const hits = (await atlas.query(root, 'search', 'computeOrbit')) as readonly { symbolId: string; name: string; file: string; line: number }[];
    expect(hits.some((h) => h.name === 'computeOrbit' && h.file === 'src/core/math.ts')).toBe(true);

    const impact = (await atlas.query(root, 'impact', { file: 'src/core/math.ts' })) as { found: boolean; total: number; files: string[] };
    expect(impact.found).toBe(true);
    expect(impact.files).toContain('src/ui/panel.ts');

    const route = (await atlas.query(root, 'route', 'src/index.ts', 'src/core/math.ts')) as AtlasRoute;
    expect(route.found).toBe(true);
    expect(route.steps.length).toBeGreaterThanOrEqual(2);

    const fog = (await atlas.query(root, 'fog')) as AtlasFog;
    expect(fog.files.length).toBeGreaterThanOrEqual(3);

    const timeline = (await atlas.query(root, 'timeline')) as AtlasTimeline;
    expect(timeline.ok).toBe(true);
    expect(timeline.commits.length).toBeGreaterThanOrEqual(1);
    expect(timeline.commits[0]?.subject).toBe('Initial atlas fixture');

    const symbolId = hits.find((h) => h.name === 'computeOrbit')!.symbolId;
    const history = (await atlas.query(root, 'history', symbolId)) as AtlasArchaeology;
    expect(history.ok).toBe(true);

    const panelFile = (await atlas.query(root, 'file', 'src/ui/panel.ts')) as AtlasFileInspection;
    expect(panelFile.file).toBe('src/ui/panel.ts');
    expect(panelFile.redacted).toBe(false);
    expect(panelFile.preview).toContain('renderPanel');
    expect(panelFile.imports).toContain('src/core/math.ts');
    expect(panelFile.importedBy).toContain('src/index.ts');
    expect(panelFile.symbols.some((s) => s.name === 'renderPanel')).toBe(true);

    const mathFile = (await atlas.query(root, 'file', 'src/core/math.ts', 120)) as AtlasFileInspection;
    expect(mathFile.truncated).toBe(true);
    expect(mathFile.focusLine).toBe(120);
    expect(mathFile.startLine).toBeGreaterThan(1);
    expect(mathFile.preview).toContain('pad_110');
  });

  it('enforces strict path and secret containment for revealPath and file inspection', async () => {
    const { root } = createSampleRepo();
    const atlas = new WorkspaceAtlas();

    const revealed = await atlas.revealPath(root, 'src/index.ts');
    expect(revealed).toBe(join(root, 'src/index.ts'));

    await expect(atlas.revealPath(root, '.env')).rejects.toThrow();
    await expect(atlas.revealPath(root, '../outside.ts')).rejects.toThrow();
    await expect(atlas.revealPath(root, '/etc/passwd')).rejects.toThrow();
    await expect(atlas.revealPath(root, 'src/escape.ts')).rejects.toThrow();
    await expect(atlas.query(root, 'file', '.env')).rejects.toThrow();
    await expect(atlas.query(root, 'file', '../outside.ts')).rejects.toThrow();
    await expect(atlas.query(root, 'file', 'src/escape.ts')).rejects.toThrow();
    await expect(atlas.query(root, 'unknown-op')).rejects.toThrow('Unknown map query.');
  });
});

describe('CodeAtlas 3D layout & headless WebGL helpers', () => {
  it('computes deterministic 3D layouts, overlays, and safe headless WebGL check', () => {
    expect(webglAvailable()).toBe(false);
    expect(modulePositions(4)).toHaveLength(4);
    expect(filePositions(5, [0, 0, 0], 2)).toHaveLength(5);

    const data: AtlasData = {
      projectName: 'demo',
      modules: [
        { id: 'core', name: 'core', color: '#ff7a1a', files: ['src/core/a.ts'], symbols: 5, lines: 80, dependencies: [], tags: [], complexity: 20, description: '' },
        { id: 'ui', name: 'ui', color: '#38bdf8', files: ['src/ui/b.ts'], symbols: 3, lines: 50, dependencies: ['core'], tags: [], complexity: 15, description: '' },
      ],
      edges: [{ from: 'ui', to: 'core', weight: 2 }],
      fileEdges: [{ from: 'src/ui/b.ts', to: 'src/core/a.ts' }],
      totalFiles: 2,
      totalSymbols: 8,
      omittedFiles: 0,
    };

    const index = buildFileIndex(data);
    expect(resolveFile(index, '/abs/repo/src/core/a.ts')).toBe('src/core/a.ts');
    expect(parseRouteQuery('a.ts -> b.ts')).toEqual({ from: 'a.ts', to: 'b.ts' });

    const impact = impactShape(index, { impacted: [{ file: 'src/ui/b.ts', depth: 1, risk: 'WILL_BREAK' }], files: ['src/ui/b.ts'] }, 'src/core/a.ts');
    expect(impact.originModule).toBe('core');
    expect(impact.moduleRisk.get('ui')).toBe(85);

    const route = routeShape(index, {
      modules: ['ui', 'core'],
      steps: [
        { id: 's1', name: 'b', kind: 'function', file: 'src/ui/b.ts', line: 1, via: 'start' },
        { id: 's2', name: 'a', kind: 'function', file: 'src/core/a.ts', line: 1, via: 'imports' },
      ],
    });
    expect(route.moduleIds.has('ui')).toBe(true);
    expect(route.moduleIds.has('core')).toBe(true);

    const fog = fogByModule(index, { files: [{ file: 'src/core/a.ts', darkness: 0.2, reasons: [] }], summary: { dark: 0, dim: 0, lit: 1 } });
    expect(fog.get('core')?.visibility).toBe(80);

    const heat = timelineHeat(index, [{ sha: 'abc1234', date: '2026-11-26T00:00:00Z', author: 'dev', subject: 'edit', files: ['src/core/a.ts'] }], 0);
    expect(heat.get('core')).toBe(100);

    const marks = aggregateActivity(index, [{ file: 'src/ui/b.ts', at: 1000, verdict: 'ask' }], 2000);
    expect(marks.modules.get('ui')?.verdict).toBe('ask');
  });
});
