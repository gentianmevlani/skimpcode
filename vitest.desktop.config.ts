import { configDefaults, defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pkg = (rel: string) => fileURLToPath(new URL(`./${rel}`, import.meta.url));
const vendor = (name: string) => fileURLToPath(new URL(`./vendor/@wholestack/${name}/index.mjs`, import.meta.url));
const warmTurns = 'tests/workspace-warm-claude.test.ts';

export default defineConfig({
  resolve: {
    alias: [
      { find: '@skimpcode/my-business-host', replacement: pkg('src/workspace/morf-business/host.ts') },
      { find: /^@skimpcode\/my-business$/, replacement: pkg('src/workspace/morf-business/mount.tsx') },
      { find: '@wholestack/vibecheck', replacement: vendor('vibecheck') },
      { find: '@wholestack/volition-core', replacement: vendor('volition-core') },
    ],
  },
  test: {
    // Measure process reuse before starting compiler- and browser-heavy
    // suites. Both groups inherit the isolated accounts and vendor aliases.
    projects: [
      {
        extends: true,
        test: { name: 'warm-turns', include: [warmTurns], sequence: { groupOrder: 0 } },
      },
      {
        extends: true,
        test: {
          name: 'desktop',
          include: ['agent-hub/**/*.test.ts', 'tests/*.test.ts'],
          exclude: [...configDefaults.exclude, '**/.claude/**', warmTurns],
          sequence: { groupOrder: 1 },
        },
      },
    ],
    testTimeout: 30_000,
    environmentOptions: { happyDOM: { settings: { disableIframePageLoading: true } } },
    onConsoleLog(log, type) {
      if (type === 'stderr' && log.includes('Iframe page loading is disabled.')) return false;
    },
    // Agent turns in tests must never use, or record usage/state against, the logins or ISLX memory on this Mac.
    env: {
      ISLX_ACCOUNTS_FILE: join(tmpdir(), `islx-test-accounts-${process.pid}`, 'agent-accounts.json'),
      SKIMPCODE_ISLX_STATE_DIR: join(tmpdir(), `islx-test-engines-${process.pid}`),
    },
  },
});
