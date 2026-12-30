import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ISLX } from '../src/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const tempStateDir = mkdtempSync(join(tmpdir(), 'islx-sdk-quickstart-'));

try {
  const runtime = await ISLX.create({
    workspaceRoot: REPO_ROOT,
    stateDir: tempStateDir,
    authority: { scope: 'read_only', actor: 'quickstart-agent' },
  });

  // 1. Register an official Ability Pack with deterministic handlers
  runtime.capabilities.registerPack(
    resolve(REPO_ROOT, 'packages/ability-pack-growth/manifest.json'),
    {
      handlers: {
        'growth.audit': ({ domain }) => ({
          status: 200,
          domain,
          brokenLinks: [],
          findings: ['robots.txt ok', 'llms.txt ok'],
          evidenceHash: `ev_audit_${domain}`,
        }),
        'growth.search': ({ domain }) => ({
          domain,
          summary: { clicks: 1420, impressions: 18500 },
          ctrOpportunities: [{ page: '/pricing', ctr: 0.018 }],
          evidenceHash: `ev_search_${domain}`,
        }),
        'growth.claims': ({ domain }) => ({
          domain,
          ledgerValid: true,
          verifiedClaimCount: 11,
          violations: [],
          evidenceHash: `ev_claims_${domain}`,
        }),
        'growth.opportunities': ({ domain, auditResult, searchResult, claimsResult }) => ({
          domain,
          opportunities: [
            {
              id: 'opp-pricing-ctr',
              cites: [auditResult.evidenceHash, searchResult.evidenceHash, claimsResult.evidenceHash],
              impact: 'high',
            },
          ],
          topActions: ['Tighten /pricing title tag'],
          approvalRequiredActions: [],
          evidenceHash: `ev_opp_${domain}`,
        }),
      },
    },
  );

  // 2. Execute a multi-stage DAG pipeline unassisted (0 model tokens)
  const result = await runtime.execute({
    intent: 'Prioritize growth opportunities for islx.dev using audit, search, and claims evidence',
    inputs: { domain: 'islx.dev' },
    authority: { scope: 'read_only' },
  });

  // 3. Verify the Ed25519 receipt completely offline
  const proof = ISLX.verifyReceipt(result.receipt);
  const replay = runtime.state.replay();

  console.log(JSON.stringify({
    apiVersion: runtime.apiVersion,
    subsystems: runtime.subsystems,
    ok: result.ok,
    decision: result.decision,
    tokensUsed: result.metrics.tokensUsed,
    pipelineSteps: result.receipt.core.pipelineSteps,
    receiptValid: proof.valid,
    receiptCode: proof.code,
    stateReplayOk: replay.ok,
    output: result.output,
  }, null, 2));
} finally {
  rmSync(tempStateDir, { recursive: true, force: true });
}
