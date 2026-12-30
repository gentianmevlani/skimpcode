import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageSolvers } from './stage-solvers.mjs';

/** Each helper's source in electron/native, and the name of its program. */
const HELPERS = [
  // Clicks and key sounds for a demo take, never which key (electron/demo-recorder.ts).
  ['demo-input.swift', 'islx-demo-input'],
  // Speech to text on macOS 26+ (electron/pilot-local-live.ts).
  ['speech-to-text.swift', 'islx-speech-to-text'],
  // Words on the screen, for schedules that wait for some (electron/screen-words.ts).
  ['screen-words.swift', 'islx-screen-words'],
  // Touch ID or the login password (electron/owner-touch.ts). macOS shows the name of the file in its question.
  ['owner-check.swift', 'SkimpCode'],
];

/** The workers and Swift programs beside main.mjs, the same for packaged and development builds. */
export async function buildNative({ repoRoot, outDir, build }) {
  await mkdir(join(outDir, 'electron'), { recursive: true });
  // VibeCheck's checks (electron/vibecheck.ts). Without vendor/ the app says this build does not include them.
  const vibecheck = join(repoRoot, 'vendor/@wholestack/vibecheck/index.mjs');
  if (existsSync(vibecheck)) {
    await build({
      entryPoints: [join(repoRoot, 'electron/vibecheck-worker.ts')],
      outfile: join(outDir, 'electron/vibecheck-worker.cjs'),
      bundle: true, platform: 'node', target: 'node20', format: 'cjs', minify: true,
      alias: { '@wholestack/vibecheck': vibecheck },
    });
  }
  if (process.platform !== 'darwin') return;

  const nativeOut = join(outDir, 'electron', 'native');
  // A build over an older one must not keep programs this app no longer has.
  await rm(nativeOut, { recursive: true, force: true });
  await mkdir(nativeOut, { recursive: true });
  const cache = await mkdtemp(join(tmpdir(), 'islx-swift-'));
  try {
    for (const [source, name] of HELPERS) {
      const slices = ['arm64', 'x86_64'].map((arch) => {
        const dst = join(cache, `${name}-${arch}`);
        execFileSync('/usr/bin/swiftc', ['-O', '-target', `${arch}-apple-macos13.0`, '-module-cache-path', join(cache, 'm'), join(repoRoot, 'electron', 'native', source), '-o', dst], { stdio: 'inherit' });
        return dst;
      });
      execFileSync('/usr/bin/lipo', ['-create', ...slices, '-output', join(nativeOut, name)]);
    }
  } catch (error) {
    throw new Error(`Mac helper not built: ${error.message}`);
  } finally {
    await rm(cache, { recursive: true, force: true });
  }

  // Z3 and cvc5, for proofs (packages/prover-smt/solvers.mjs). Without them a build still works; the packager wants them.
  try {
    stageSolvers(join(nativeOut, 'solvers'));
  } catch (error) {
    console.warn(`Solvers not staged, so this build proves only with installed ones: ${error.message}`);
  }
}
