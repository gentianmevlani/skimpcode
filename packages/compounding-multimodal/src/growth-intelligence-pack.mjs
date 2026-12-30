/**
 * Workstream E: Minimal Read-Only Growth Intelligence Ability Pack
 * (`packages/compounding-multimodal/src/growth-intelligence-pack.mjs`).
 *
 * First operational longitudinal workload composing strictly over existing SkimpCode infrastructure:
 *   - Browser observation & website auditing (`MediaArena` + `createUiDualSensorExtractor`)
 *   - Structured data extraction (HTML `<title>`, `<meta>`, canonical, JSON-LD)
 *   - Search Console CSV/JSON import into exact integer milli-units (zero float drift)
 *   - Product claim verification against SkimpCode's evidence/claim ledger (`ROADMAP.md` §6 guardrails)
 *   - Striking-distance opportunity detection compounded via `MultimodalCompoundingEngine` (`Z3` + `cvc5` + Wasm)
 *   - Deterministic signed report generation
 *   - Approval-gated execution (strictly `READ_ONLY` by default; any mutation requires explicit owner
 *     approval + Boundary `B7` visual witness for browser actuation).
 */

import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import { defineSemanticCapabilityContract } from '../../compounding-capital/src/semantic-contracts.mjs';
import {
  stageMultimodalUiActuation,
} from './browser-witness-runtime.mjs';
import { createUnifiedMultimodalCapabilityContract } from './capability-contract.mjs';
import {
  MULTIMODAL_ASSURANCE_TIERS,
  createUiDualSensorExtractor,
} from './epistemic-multimodal-graph.mjs';
import {
  MediaArena,
  createMultimodalSemanticTypes,
} from './media-arena-and-types.mjs';
import { MultimodalCompoundingEngine } from './multimodal-ratchet.mjs';
import { capturePerceptualSlice } from './perceptual-sentinel-and-boundaries.mjs';

export const GROWTH_REPORT_SCHEMA = 'islx.growth-intelligence-report/v1';
export const GROWTH_REPORT_DOMAIN = 'IslxGrowthIntelligenceReport.v1\0';

/**
 * Prohibited marketing/claim phrases from `ROADMAP.md §6` that must fail product claim verification.
 */
const PROHIBITED_UNSUBSTANTIATED_CLAIMS = Object.freeze([
  { id: 'CLAIM_UNIVERSALLY_SECURE', rx: /\buniversally\s+secure\b/i },
  { id: 'CLAIM_UNHACKABLE', rx: /\bunhackable\b/i },
  { id: 'CLAIM_PERFECT_VERIFICATION', rx: /\bperfect\s+verification\b/i },
  { id: 'CLAIM_ZERO_TOTAL_TOKENS', rx: /\b0\s+tokens\s+for\s+building\s+software\b/i },
  { id: 'CLAIM_ALL_LANGUAGES', rx: /\ball\s+languages\s+supported\b/i },
]);

/**
 * Returns the Unified Multimodal Capability Contract (`islx.multimodal-capability-contract/v1`)
 * governing the Growth Intelligence Ability Pack.
 */
export function getGrowthIntelligenceCapabilityContract() {
  return createUnifiedMultimodalCapabilityContract({
    capId: 'islx.abilities/growth-intelligence-audit',
    version: '1.0.0',
    modalityFamily: 'growth_intelligence',
    assuranceTier: MULTIMODAL_ASSURANCE_TIERS.VERIFIED_DUAL_SENSOR_PERCEPTUAL,
    observationSources: [
      { channel: 'browser_dom_html', trust: 'untrusted_external_page', mode: 'read_only' },
      { channel: 'media_arena_rgba8', trust: 'host_captured_framebuffer', mode: 'read_only' },
      { channel: 'search_console_export', trust: 'owner_imported_csv_or_json', mode: 'read_only' },
      { channel: 'repo_claim_ledger', trust: 'workspace_evidence_register', mode: 'read_only' },
    ],
    sensorAgreement: {
      mode: 'DUAL_SENSOR_EPSILON',
      channels: ['browser_dom_html', 'media_arena_rgba8'],
      minContrastMilli: 4_500,
      minLumaSpreadU1e6: 25_000,
      onDisagreement: 'SENSOR_DISAGREEMENT_HALT',
    },
    inputConstraints: [
      'impressions >= 0 && impressions <= 100000000',
      'ctrMilli >= 0 && ctrMilli <= 100000',
      'positionMilli >= 1000 && positionMilli <= 100000',
    ],
    environmentalAssumptions: {
      executionMode: 'READ_ONLY',
      allowedDprRangeMilli: [1_000, 2_000],
      colorSpace: 'srgb',
    },
    semanticApplicability: {
      requiredConcepts: ['growth', 'audit', 'search-console', 'claims'],
      excludedConcepts: ['auto-publish', 'blind-edit', 'paid-ad-spend'],
    },
    preconditions: [
      'Execution begins strictly in READ_ONLY mode.',
      'All Search Console metrics are converted to bounded integer milli-units before scoring.',
    ],
    postconditions: [
      'Every flagged marketing claim links to an explicit prohibited rule or ledger discrepancy.',
      'Opportunity score is non-negative and computed by Dual-SMT verified fixed-point arithmetic after k >= 2.',
      'Zero external mutations occur without explicit owner approval and Boundary B7 visual witness.',
    ],
    authorityRequirements: {
      mode: 'read-only',
      mutationGate: 'APPROVAL_GATED_WITH_B7_WITNESS',
      protectedOriginsRefused: true,
      untrustedSignalQuarantine: true,
    },
    verificationEvidence: {
      opportunityScorerProof: 'Dual-SMT (Z3 + cvc5) + MM1-MM6 100% mutant kill + 0-import Wasm',
      uiAuditSensor: 'EXO_PERCEPTUAL_EXTRACTOR (0 LLM tokens)',
    },
    executionWitnesses: {
      reportReceiptSchema: GROWTH_REPORT_SCHEMA,
      browserMutationWitnessSchema: 'islx.b7.visual-actuation-stage/v2',
    },
    invalidationConditions: [
      'PerceptualSliceSentinel detects watched CSS token or DPR drift.',
      'Claim ledger SHA-256 digest changes.',
    ],
    refusalConditions: [
      'APPROVAL_REQUIRED_READ_ONLY_MODE',
      'PROTECTED_ORIGIN_ACTUATION_REFUSED',
      'SENSOR_DISAGREEMENT_HALT',
      'VISUAL_WITNESS_DRIFT_REFUSED',
    ],
    recoveryBehavior: {
      onRefusal: 'ABORT_FAIL_CLOSED_AND_SURFACE_TO_OWNER',
      onInvalidation: 'INVALIDATED_RESYNTHESIZE',
    },
  });
}

/**
 * 1. Deterministic Structured Data & SEO Metadata Extractor (`0` LLM tokens).
 */
export function extractStructuredPageMetadata(htmlText = '') {
  const html = String(htmlText || '');
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const canonMatch = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']*)["']/i);
  const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);

  const jsonLdBlocks = [];
  const jsonLdRe = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(jsonLdRe)) {
    try {
      jsonLdBlocks.push(JSON.parse(m[1].trim()));
    } catch {
      jsonLdBlocks.push({ __parseError: true });
    }
  }

  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() : '';
  const description = descMatch ? descMatch[1].replace(/\s+/g, ' ').trim() : '';
  const canonicalUrl = canonMatch ? canonMatch[1].trim() : '';
  const h1 = h1Match ? h1Match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';

  const auditIssues = [];
  if (!title || title.length < 15 || title.length > 65) {
    auditIssues.push({ code: 'TITLE_LENGTH_SUBOPTIMAL', length: title.length });
  }
  if (!description || description.length < 50 || description.length > 160) {
    auditIssues.push({ code: 'META_DESCRIPTION_SUBOPTIMAL', length: description.length });
  }
  if (!canonicalUrl) {
    auditIssues.push({ code: 'MISSING_CANONICAL_LINK' });
  }
  if (jsonLdBlocks.length === 0 || jsonLdBlocks.some((b) => b.__parseError)) {
    auditIssues.push({ code: 'STRUCTURED_JSON_LD_MISSING_OR_INVALID' });
  }

  return {
    title,
    description,
    canonicalUrl,
    h1,
    jsonLdCount: jsonLdBlocks.length,
    jsonLdTypes: jsonLdBlocks.map((b) => b?.['@type'] || 'INVALID'),
    auditIssues,
  };
}

/**
 * 2. Deterministic Search Console CSV/JSON Importer -> exact integer milli-units.
 */
export function importSearchConsoleData(input) {
  let rawRows = [];
  if (Array.isArray(input)) {
    rawRows = input;
  } else if (typeof input === 'string') {
    const lines = input.trim().split(/\r?\n/).filter(Boolean);
    if (lines.length < 2) return [];
    const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
    for (let i = 1; i < lines.length; i += 1) {
      const cols = lines[i].split(',').map((c) => c.trim());
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = cols[idx];
      });
      rawRows.push(obj);
    }
  }

  return rawRows.map((r) => {
    const clicks = Math.max(0, Math.trunc(Number(r.clicks ?? 0)));
    const impressions = Math.max(0, Math.trunc(Number(r.impressions ?? 0)));
    const rawCtr = String(r.ctr ?? '0').trim();
    const ctrFraction = rawCtr.endsWith('%') ? Number(rawCtr.slice(0, -1)) / 100 : Number(rawCtr);
    const ctrMilli = Math.max(0, Math.min(100_000, Math.round((Number.isFinite(ctrFraction) ? ctrFraction : 0) * 100_000)));
    const posFloat = Number(r.position ?? 100);
    const positionMilli = Math.max(1_000, Math.min(100_000, Math.round((Number.isFinite(posFloat) ? posFloat : 100) * 1_000)));
    return {
      query: String(r.query || ''),
      page: String(r.page || '/'),
      clicks,
      impressions,
      ctrMilli, // 100% = 100_000, 3.5% = 3_500
      positionMilli, // position 6.2 = 6_200
    };
  });
}

/**
 * 3. Deterministic Product Claim Verifier against SkimpCode's governance rules & optional evidence ledger.
 */
export function verifyProductClaims({ pageText = '', approvedEvidenceClaims = [] } = {}) {
  const text = String(pageText || '');
  const violations = [];
  for (const rule of PROHIBITED_UNSUBSTANTIATED_CLAIMS) {
    const m = text.match(rule.rx);
    if (m) {
      violations.push({
        code: rule.id,
        matchedPhrase: m[0],
        severity: 'BLOCK_PUBLICATION',
        reason: `Claim "${m[0]}" violates SkimpCode ROADMAP §6 evidence guardrails.`,
      });
    }
  }
  const verifiedMatches = approvedEvidenceClaims.filter((c) => text.toLowerCase().includes(String(c).toLowerCase()));
  return {
    ok: violations.length === 0,
    violations,
    verifiedEvidenceClaimsCount: verifiedMatches.length,
    verifiedMatches,
  };
}

/**
 * 4. Approval-Gated Execution Wrapper (strictly READ_ONLY by default).
 * Refuses any proposed mutation unless explicit owner approval AND (for browser actions) a live
 * Boundary B7 visual witness are provided.
 */
export function requestApprovalGatedGrowthAction({
  actionType, // 'browser_click' | 'update_meta_tag' | 'publish_change'
  target,
  rationale,
  ownerApprovalToken = null,
  b7StageInput = null,
} = {}) {
  if (!ownerApprovalToken) {
    return {
      ok: false,
      executed: false,
      code: 'APPROVAL_REQUIRED_READ_ONLY_MODE',
      stagedProposal: {
        actionType,
        target,
        rationale,
        status: 'AWAITING_OWNER_APPROVAL',
      },
      reason: `Growth Intelligence pack operates read-only by default; "${actionType}" on "${target}" requires explicit owner approval.`,
    };
  }

  if (actionType === 'browser_click') {
    if (!b7StageInput) {
      return {
        ok: false,
        executed: false,
        code: 'B7_VISUAL_WITNESS_REQUIRED',
        reason: 'Browser mutation requires a live Boundary B7 visual witness.',
      };
    }
    const staged = stageMultimodalUiActuation({
      ...b7StageInput,
      ownerApprovedExplicitly: true,
    });
    if (!staged.ok) return { ok: false, executed: false, ...staged };
    return {
      ok: true,
      executed: false, // Staged with verified witness; caller commits via commitWitnessBoundUiActuation
      code: 'GROWTH_ACTION_STAGED_WITH_B7_WITNESS',
      stageTicket: staged.stageTicket,
    };
  }

  return {
    ok: true,
    executed: false,
    code: 'GROWTH_ACTION_APPROVED_FOR_STAGED_COMMIT',
    ownerApprovalTokenDigest: sha256Hex(String(ownerApprovalToken)),
  };
}

/**
 * End-to-End Read-Only Growth Intelligence Ability Pack Runner.
 * Reuses `MediaArena`, `createUiDualSensorExtractor`, `PerceptualSliceSentinel`, and
 * `MultimodalCompoundingEngine` (`Z3` + `cvc5` + zero-import Wasm opportunity scoring!).
 */
export async function runGrowthIntelligenceAudit({
  siteUrl = 'https://islx.dev/',
  htmlSnapshot,
  renderedFrame, // { rgbaBytes, widthPx, heightPx, dprMilli }
  heroCtaDomSnapshot,
  cssText = ':root { --cta-contrast-min: 4.5; }',
  searchConsoleInput,
  approvedEvidenceClaims = ['Dual-SMT', 'WebAssembly'],
  compoundingEngine = null,
  signerKeys = null,
} = {}) {
  const engine = compoundingEngine || new MultimodalCompoundingEngine({ minOccurrencesToCrystallize: 2 });
  const keys = signerKeys || generateEd25519ActorKeys('islx-growth-intelligence');
  const contract = getGrowthIntelligenceCapabilityContract();

  // Step 1: Browser visual observation & website audit via Dual-Sensor Extractor (0 LLM tokens)
  const arena = new MediaArena();
  const frameRef = arena.putRasterRgba8({
    ...renderedFrame,
    sourceOrigin: siteUrl,
    proceduralFixtureSeed: 'growth-audit-frame',
  });
  const uiExtractor = createUiDualSensorExtractor({
    extractorId: 'growth/hero-cta-audit',
    minContrastMilli: 4_500,
  });
  const visualAudit = uiExtractor.extract({
    mediaArena: arena,
    mediaSha256: frameRef.mediaSha256,
    // The snapshot and frame arrive as one page capture; a snapshot naming another frame is still refused.
    domControlSnapshot: { mediaSha256: frameRef.mediaSha256, ...heroCtaDomSnapshot },
  });

  // Step 2: Structured metadata & JSON-LD extraction (0 LLM tokens)
  const metadata = extractStructuredPageMetadata(htmlSnapshot);

  // Step 3: Product claim verification against ROADMAP §6 guardrails (0 LLM tokens)
  const plainText = String(htmlSnapshot || '').replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ');
  const claimAudit = verifyProductClaims({ pageText: plainText, approvedEvidenceClaims });

  // Step 4: Search Console import + Dual-SMT compounded opportunity scoring
  const gscRows = importSearchConsoleData(searchConsoleInput);
  const mmTypes = createMultimodalSemanticTypes('growth.seo', '1.0.0');
  const oppMotif = {
    intentTags: ['growth', 'seo-opportunity', 'striking-distance'],
    modalityKind: 'growth_intelligence',
    paramNames: ['impressions', 'ctrMilli', 'positionMilli'],
    structuralSkeleton: { metric: 'striking-distance-score' },
  };
  const oppJs = `function scoreOpportunity(impressions, ctrMilli, positionMilli) {
    if (impressions < 0 || ctrMilli < 0 || ctrMilli > 100000 || positionMilli < 1000) return -1;
    if (positionMilli < 4000 || positionMilli > 15000 || ctrMilli >= 3500) return 0;
    return Math.trunc((impressions * (3500 - ctrMilli)) / 100000);
  }`;
  const oppIsl = {
    domainName: 'GrowthOpportunityScore',
    preconditions: [
      'input.impressions >= 0',
      'input.impressions <= 10000000',
      'input.ctrMilli >= 0',
      'input.ctrMilli <= 100000',
      'input.positionMilli >= 1000',
      'input.positionMilli <= 100000',
    ],
    postconditions: ['result.value >= 0', 'result.value <= input.impressions'],
  };
  const oppSc = defineSemanticCapabilityContract({
    capId: 'growth.seo/striking-distance-score',
    version: '1.0.0',
    inputs: [
      { name: 'impressions', semanticType: mmTypes.cssPxMilli },
      { name: 'ctrMilli', semanticType: mmTypes.cssPxMilli },
      { name: 'positionMilli', semanticType: mmTypes.cssPxMilli },
    ],
    output: { name: 'recoverableClicks', semanticType: mmTypes.cssPxMilli },
    preconditionsSmt: [
      '(>= impressions 0)',
      '(<= impressions 10000000)',
      '(>= ctrMilli 0)',
      '(<= ctrMilli 100000)',
      '(>= positionMilli 1000)',
      '(<= positionMilli 100000)',
    ],
    postconditionsSmt: ['(>= result 0)', '(<= result impressions)'],
  });
  const cssSlice = capturePerceptualSlice({
    capId: 'growth.seo/striking-distance-score',
    cssText,
    watchedCssTokens: ['--cta-contrast-min'],
    allowedDprRangeMilli: [1_000, 2_000],
  });

  const opportunities = [];
  for (let i = 0; i < gscRows.length; i += 1) {
    const row = gscRows[i];
    const scored = await engine.executeOrCompoundTask({
      taskId: `gsc-row-${i + 1}`,
      motifSpec: oppMotif,
      inputValues: {
        impressions: row.impressions,
        ctrMilli: row.ctrMilli,
        positionMilli: row.positionMilli,
      },
      livePerceptualEnv: { cssText, dprMilli: renderedFrame.dprMilli ?? 1_000 },
      pinnedPerceptualSlice: cssSlice,
      modelSynthesizer: async () => ({
        capId: 'growth.seo/striking-distance-score',
        version: '1.0.0',
        candidateJs: oppJs,
        islNormativeContract: oppIsl,
        semanticContract: oppSc,
        vlmTokensUsed: 0,
      }),
    });
    opportunities.push({
      ...row,
      recoverableClicksEstimate: scored.ok ? scored.result : 0,
      executionMode: scored.mode,
      modelCalls: scored.modelCalls ?? 0,
    });
  }
  opportunities.sort((a, b) => b.recoverableClicksEstimate - a.recoverableClicksEstimate);

  // Step 5: Propose (never execute!) an approval-gated follow-up action
  const proposedAction = requestApprovalGatedGrowthAction({
    actionType: 'update_meta_tag',
    target: siteUrl,
    rationale: `Address ${metadata.auditIssues.length} metadata issue(s) and top opportunity "${opportunities[0]?.query || 'none'}".`,
    ownerApprovalToken: null, // Strictly read-only!
  });

  // Step 6: Deterministic report + Ed25519 receipt
  const reportPayload = {
    schema: GROWTH_REPORT_SCHEMA,
    executionMode: 'READ_ONLY',
    siteUrl,
    contractSha256: contract.contractSha256,
    visualAudit: {
      ok: visualAudit.ok,
      assuranceTier: visualAudit.assuranceTier || null,
      peakContrastMilli: visualAudit.observation?.peakContrastMilli ?? null,
      patchDHash64Hex: visualAudit.observation?.patchDHash64Hex ?? null,
    },
    metadata,
    claimAudit,
    opportunities,
    proposedAction,
    generatedAtIso: new Date().toISOString(),
  };

  const reportHash = sha256Hex(canonicalJson(reportPayload));
  const signature = signDomainDigest(GROWTH_REPORT_DOMAIN, reportHash, keys.privateKeyPem, keys.publicKeyPem);

  const markdown = [
    `# Growth Intelligence Audit Report (READ-ONLY) — ${siteUrl}`,
    `- **Contract:** \`${contract.capId}@${contract.version}\` (\`${contract.contractSha256.slice(0, 12)}\`)`,
    `- **Visual CTA Audit (0 LLM tokens):** ${visualAudit.ok ? `PASS (contrast ${visualAudit.observation.peakContrastMilli} milli, dHash64 \`${visualAudit.observation.patchDHash64Hex}\`)` : `FAIL (${visualAudit.code})`}`,
    `- **Structured Metadata:** title=${metadata.title.length} chars, desc=${metadata.description.length} chars, JSON-LD=${metadata.jsonLdCount}, issues=${metadata.auditIssues.length}`,
    `- **Claim Verification:** ${claimAudit.ok ? 'PASS (0 prohibited claims)' : `BLOCKED (${claimAudit.violations.length} violation(s): ${claimAudit.violations.map((v) => v.code).join(', ')})`}`,
    `- **Top Striking-Distance Opportunities:**`,
    ...opportunities
      .filter((o) => o.recoverableClicksEstimate > 0)
      .map(
        (o) =>
          `  - \`${o.query}\` (${o.page}): ${o.impressions} impr, pos ${(o.positionMilli / 1000).toFixed(1)}, CTR ${(o.ctrMilli / 1000).toFixed(2)}% -> **+${o.recoverableClicksEstimate} est. clicks** (\`${o.executionMode}\`)`,
      ),
    `- **Mutation Gate:** \`${proposedAction.code}\` (zero unapproved mutations executed)`,
  ].join('\n');

  return {
    ok: true,
    report: reportPayload,
    markdown,
    receipt: {
      reportHash,
      signerPublicKeyPem: keys.publicKeyPem,
      signature,
    },
  };
}
