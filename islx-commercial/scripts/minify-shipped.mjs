/**
 * Copies runtime code into the app without readable source: comments, types, tests, docs and source maps stay behind,
 * and every script is minified in place so dynamic imports keep their paths.
 * This raises the effort of reading the code. It is not secrecy: anything that must stay private belongs on a server.
 */
import { cpSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { transformSync } from 'esbuild';

const SKIP_DIRS = new Set(['tests', 'node_modules']);
const SKIP_FILES = /(\.map|\.d\.ts|\.d\.mts|\.tsx?|\.test\.[cm]?js|^README\.md|^tsconfig\.json)$/i;

/** Copies one file or folder, leaving out what the running app never loads. */
export function copyRuntime(from, to) {
  cpSync(from, to, {
    recursive: true,
    filter: (path) => path === from || !(statSync(path).isDirectory() ? SKIP_DIRS.has(basename(path)) : SKIP_FILES.test(basename(path))),
  });
}

/** Minifies one script in place. License comments stay. */
export function minifyFile(path) {
  const { code } = transformSync(readFileSync(path, 'utf8'), {
    loader: 'js', minify: true, legalComments: 'inline', target: 'node20', platform: 'node', sourcefile: path,
  });
  writeFileSync(path, code);
}

/** Minifies every script under `dir`. Returns how many files it rewrote. */
export function minifyTree(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') count += minifyTree(path);
    } else if (/\.[cm]?js$/.test(entry.name)) {
      minifyFile(path);
      count += 1;
    }
  }
  return count;
}
