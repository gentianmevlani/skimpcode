#!/usr/bin/env node
/**
 * Puts Z3 and cvc5 in the Mac app, so that rules above functions are proven on a Mac that has neither.
 * They are the official releases, which CI proves with too (scripts/ci/install-solvers.sh). A build machine's own copies
 * will not do: Homebrew builds Z3 for the macOS it runs on, and no older one.
 *
 *   node islx-commercial/scripts/stage-solvers.mjs <folder>
 *
 * The downloads stay in ~/.islx-commercial/solvers, so only the first build needs internet.
 * SkimpCode only ships for Apple silicon. For Intel, add an `x64` entry here with the x86_64 releases. For an app that
 * runs on both, put the two of each together with `lipo -create`.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SOLVERS = {
  arm64: {
    z3: {
      url: 'https://github.com/Z3Prover/z3/releases/download/z3-4.16.0/z3-4.16.0-arm64-osx-15.7.3.zip',
      sha256: '41828fa07d5cb77bfaee326e8e6dac074f26329c09c633f9e66012bb917cf8ae',
      licenses: ['*/LICENSE.txt'],
    },
    // Never the `-gpl` release: that one has parts under the GPL in it.
    cvc5: {
      url: 'https://github.com/cvc5/cvc5/releases/download/cvc5-1.3.4/cvc5-macOS-arm64-static.zip',
      sha256: '3840aa53f6ee6fc357415dcfe291d7f5ffec6cfb1ccca6fef64120a0d2be4cb6',
      licenses: ['*/COPYING', '*/licenses/*'],
    },
  },
};

const cache = () => process.env.SKIMPCODE_SOLVER_CACHE ?? join(homedir(), '.islx-commercial', 'solvers');
const archive = ({ sha256 }) => join(cache(), `${sha256}.zip`);
export const solversCached = (arch = process.arch) => Object.values(SOLVERS[arch] ?? {}).every((s) => existsSync(archive(s)));

/** The libraries a program loads that are not part of macOS, and the folders it would look for them in. */
export function outsideLibraries(file) {
  const loads = execFileSync('otool', ['-l', file], { encoding: 'utf8' });
  return [...loads.matchAll(/^\s+(?:name|path) (.+) \(offset \d+\)$/gm)].map((m) => m[1])
    .filter((path) => !/^\/(usr\/lib|System\/Library)\//.test(path));
}

function fetchArchive(solver) {
  const file = archive(solver);
  if (!existsSync(file)) {
    mkdirSync(cache(), { recursive: true });
    const part = `${file}.${process.pid}`;
    try {
      execFileSync('/usr/bin/curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', solver.url, '-o', part], { stdio: 'inherit' });
      renameSync(part, file);
    } finally {
      rmSync(part, { force: true });
    }
  }
  const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (sha256 === solver.sha256) return file;
  rmSync(file);
  throw new Error(`${solver.url} is not the release it should be: its SHA-256 is ${sha256}.`);
}

/** Writes z3, cvc5 and their licenses to `folder`, in the place of what is there. */
export function stageSolvers(folder, arch = process.arch) {
  const solvers = SOLVERS[arch];
  if (!solvers) throw new Error(`There are no solvers for ${arch} in stage-solvers.mjs.`);
  rmSync(folder, { recursive: true, force: true });
  for (const [name, solver] of Object.entries(solvers)) {
    const zip = fetchArchive(solver);
    const licenses = join(folder, 'licenses', name);
    mkdirSync(licenses, { recursive: true });
    execFileSync('/usr/bin/unzip', ['-joq', zip, `*/bin/${name}`, '-d', folder]);
    execFileSync('/usr/bin/unzip', ['-joq', zip, ...solver.licenses, '-d', licenses]);
    const program = join(folder, name);
    chmodSync(program, 0o755);
    const outside = outsideLibraries(program);
    if (outside.length) throw new Error(`${name} needs what a customer's Mac does not have: ${outside.join(', ')}`);
    execFileSync(program, ['--version']);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  if (!process.argv[2]) throw new Error('Name the folder to put them in.');
  stageSolvers(resolve(process.argv[2]));
}
