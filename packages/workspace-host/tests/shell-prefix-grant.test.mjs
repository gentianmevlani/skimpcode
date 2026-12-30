import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FlowAuthorityCoordinator, shellAllowPrefix } from '../src/flow-authority.mjs';

test('shellAllowPrefix: only a single plain command from a known runner gets a prefix', () => {
  assert.equal(shellAllowPrefix('pnpm test --filter auth'), 'pnpm test');
  assert.equal(shellAllowPrefix('cargo check'), 'cargo check');
  assert.equal(shellAllowPrefix('npm run build'), 'npm run build');
  assert.equal(shellAllowPrefix('npm run'), null);
  for (const bad of ['pnpm test && rm -rf .cache', 'pnpm test | sh', 'pnpm test > out', 'pnpm test $(whoami)', 'pnpm add left-pad',
    'git push', 'curl https://x', 'python -c 1', 'pnpm --version', 'bash script.sh', '']) {
    assert.equal(shellAllowPrefix(bad), null, bad);
  }
});

test('allowing a shell prefix for the session covers that prefix only', () => {
  let n = 0;
  const authorityEngine = { issueApprovalGrant: () => ({ grantId: `g${++n}` }), isRevoked: () => false };
  const flow = new FlowAuthorityCoordinator({ workspaceRoot: process.cwd(), authorityEngine });
  const ask = (cmd) => flow.evaluateBoundary({ operation: 'shell.exec', targetResource: cmd, requiredScope: 'workspace_write' });

  const first = ask('pnpm test --filter auth');
  assert.equal(first.status, 'APPROVAL_REQUIRED');
  assert.equal(first.approvalCard.supportsScopedGrant, true);
  assert.equal(flow.resolveApprovalCard(first.approvalCard.approvalId, { approve: true, grantScopeMode: 'session_scoped' }).ok, true);

  assert.equal(ask('pnpm test').allowed, true);
  assert.equal(ask('pnpm test --filter other').allowed, true);
  assert.equal(ask('pnpm lint').allowed, false, 'other subcommand');
  assert.equal(ask('pnpm test && pnpm publish').allowed, false, 'chain never rides a grant');
  assert.equal(ask('pnpm test && echo hi').approvalCard?.supportsScopedGrant ?? false, false);
});
