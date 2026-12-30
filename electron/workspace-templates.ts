// What a new project can start from. This build has the blank project (electron/design-starter); the ready-made apps and
// pages come with the SkimpCode app.
import { execFile } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { WorkspaceStarter, WorkspaceStarterResult } from '../shared/workspace-starters.js';

const STARTER = fileURLToPath(new URL('./design-starter', import.meta.url));
const LIBRARY = '.skimpcode/library';
const BLANK: WorkspaceStarter = {
  slug: 'clean-start', name: 'Clean start', tagline: 'React, tokens and accessible parts with every state in place. The design check already passes.',
  category: 'Blank project', kind: 'blank', source: true,
};
const DRAFT = 'Read AGENTS.md. Replace the sample page with this, using the tokens and parts that are here: ';

export const workspaceStarters = (_wholestack?: string): WorkspaceStarter[] => (existsSync(join(STARTER, 'package.json')) ? [BLANK] : []);

function starter(slug: unknown, kind: unknown): WorkspaceStarter {
  const found = workspaceStarters().find((s) => s.slug === slug && s.kind === kind);
  if (!found) throw new Error('That template is not available.');
  return found;
}

const git = (cwd: string, args: string[]) => new Promise<boolean>((done) => execFile('git', args, { cwd }, (error) => done(!error)));
const fill = (target: string) => cpSync(STARTER, target, {
  recursive: true, force: false,
  filter: (file) => !['node_modules', 'dist', '.DS_Store'].includes(basename(file)) && !lstatSync(file).isSymbolicLink(),
});

function reserveFolder(parent: string, slug: string): string {
  if (!statSync(parent).isDirectory()) throw new Error('Choose an existing folder.');
  for (let n = 1; n < 100; n += 1) {
    const dir = join(parent, n === 1 ? slug : `${slug}-${n}`);
    try { mkdirSync(dir); return dir; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  throw new Error('Choose another folder: too many copies of this template are already there.');
}

/** Copies a starter into a Git repository of its own. */
export async function createWorkspaceStarter(_wholestack: string | undefined, slug: unknown, kind: unknown, parent: string): Promise<WorkspaceStarterResult> {
  const { slug: name } = starter(slug, kind);
  const root = reserveFolder(parent, name);
  try {
    fill(root);
    const message = 'Start from the Clean start template';
    // Keep the user's Git identity when configured.
    const saved = await git(root, ['init', '--template=', '-q', '-b', 'main']) && await git(root, ['add', '-A'])
      && (await git(root, ['commit', '-q', '-m', message])
        || await git(root, ['-c', 'user.name=SkimpCode', '-c', 'user.email=templates@skimpcode.invalid', 'commit', '-q', '-m', message]));
    if (!saved) throw new Error('Git could not prepare the new project.');
    return { root, draft: DRAFT };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

/** Puts a starter inside the open project, where an agent can copy from it. */
export function putStarter(_wholestack: string | undefined, slug: unknown, kind: unknown, root: string): string {
  const { slug: name, kind: sort } = starter(slug, kind);
  const at = `${LIBRARY}/${sort}-${name}`, target = join(root, at);
  if (existsSync(target)) return at;
  mkdirSync(target, { recursive: true });
  try { fill(target); } catch (error) { rmSync(target, { recursive: true, force: true }); throw error; }
  writeFileSync(join(root, LIBRARY, '.gitignore'), '*\n');
  return at;
}

/** The pages Tools shows are not in this build. */
export const landingFile = (_path: string): string | null => null;
export const landingShown = (_file: string | null): string | null => null;
