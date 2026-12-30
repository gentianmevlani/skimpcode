/**
 * Horizon 4: Regulated & High-Consequence Autonomous Software.
 *
 * Emits and independently verifies tamper-evident Ed25519 Proof & Compliance Receipts
 * (`shipgate.compliance-receipt.v1`) for regulated verticals (fintech, healthcare, defense,
 * payments, critical infrastructure), mapping Dual-SMT proofs, sub-3ms Wasm hazard guards,
 * cross-file authority diffs, and biometric Touch ID owner amendments directly onto:
 *   - SOC 2 Type II (`CC8.1` Change Management, `CC6.1` Logical Access, `CC7.1` System Operations)
 *   - PCI-DSS v4.0 (`6.3.2` Software Integrity, `6.4.1` Public-Facing App Protection, `6.5.1` Change Control)
 *   - Financial / SOX ITGC (`ITGC-CHG-01` Dual-Oracle Proof + Biometric Human Segregation of Duties)
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  derivePublicKeyPemFromPrivate,
  sha256Hex,
  signDomainPayload,
  verifyDomainAttestation,
} from './crypto-utils.mjs';

export const COMPLIANCE_RECEIPT_SCHEMA = 'shipgate.compliance-receipt.v1';
const COMPLIANCE_RECEIPT_DOMAIN = 'ShipGateComplianceReceipt.v1\0';

const VERTICAL_CONTROLS = Object.freeze({
  'fintech-payments': {
    soc2: ['CC8.1', 'CC6.1', 'CC7.1'],
    pciDss: ['6.3.2', '6.4.1', '6.5.1'],
    financialControls: ['ITGC-CHG-01', 'SOX-404-DUAL-ORACLE'],
  },
  healthcare: {
    soc2: ['CC8.1', 'CC6.1'],
    pciDss: ['6.3.2', '6.5.1'],
    hipaaSecurity: ['164.312(a)(1)', '164.312(c)(1)'],
    financialControls: ['ITGC-CHG-01'],
  },
  defense: {
    soc2: ['CC8.1', 'CC6.1', 'CC7.1'],
    pciDss: ['6.3.2'],
    nist80053: ['CM-3', 'SI-7', 'AC-6'],
    financialControls: ['ITGC-CHG-01'],
  },
});

/**
 * Mint a tamper-evident Ed25519 compliance proof receipt from a passing `runShipGateCiMergeGate` report.
 */
export function issueComplianceProofReceipt({
  repoRoot = process.cwd(),
  gateReport,
  privateKeyPem,
  publicKeyPem = null,
  vertical = 'fintech-payments',
  issuedAt = new Date().toISOString(),
}) {
  if (!gateReport || gateReport.ok !== true || gateReport.verdict !== 'PASS') {
    throw new Error('Cannot issue a regulated compliance receipt for a failing or incomplete merge gate.');
  }
  if (!gateReport.solvers?.z3Available || !gateReport.solvers?.cvc5Available) {
    throw new Error('Regulated compliance receipts require dual independent SMT solvers (both Z3 and cvc5).');
  }
  if (!privateKeyPem) {
    throw new Error('issueComplianceProofReceipt requires an Ed25519 `privateKeyPem`.');
  }

  const root = resolve(repoRoot);
  const attestedFiles = (gateReport.ChangedFiles || [])
    .filter((f) => f.afterSha256 !== null)
    .map((f) => {
      const diskPath = join(root, f.path);
      const sha256 = existsSync(diskPath) ? sha256Hex(readFileSync(diskPath)) : f.afterSha256;
      return { path: f.path, sha256 };
    });

  const controls = VERTICAL_CONTROLS[vertical] || VERTICAL_CONTROLS['fintech-payments'];

  const payload = {
    vertical,
    issuedAt,
    verdict: gateReport.verdict,
    git: {
      baseRef: gateReport.baseRef,
      headRef: gateReport.headRef,
      baseSha: gateReport.baseSha,
      headSha: gateReport.headSha,
    },
    solvers: {
      dualQuorumRequired: true,
      z3Version: gateReport.solvers.z3Version,
      cvc5Version: gateReport.solvers.cvc5Version,
      gateElapsedMs: gateReport.elapsedMs,
      withinInteractiveTwoSecondBudget: gateReport.elapsedMs <= 2000,
    },
    files: attestedFiles,
    proofSummary: {
      provenRulesCount: gateReport.provenRules.length,
      brokenRulesCount: gateReport.brokenRules.length,
      unapprovedWeakeningsCount: gateReport.unapprovedWeakenings.length,
      wasmPacksLoaded: gateReport.wasmHazards.packsLoaded,
      wasmFindingsCount: gateReport.wasmHazards.findings.length,
      authorityDiffVerdict: gateReport.authorityDiff.verdict,
    },
    coverage: gateReport.coverage || null,
    ownerAmendments: (gateReport.verifiedAmendments || []).map((a) => ({
      path: a.path,
      functionName: a.functionName,
      weakerKey: a.weakerKey,
      approvedBy: a.approvedBy,
      approvedAt: a.approvedAt,
      signerFingerprint: a.signerFingerprint,
    })),
    controls,
  };

  const resolvedPub = publicKeyPem || derivePublicKeyPemFromPrivate(privateKeyPem);
  const attestation = signDomainPayload(COMPLIANCE_RECEIPT_DOMAIN, payload, privateKeyPem, resolvedPub);

  return {
    schema: COMPLIANCE_RECEIPT_SCHEMA,
    payload,
    attestation,
  };
}

/**
 * Standalone Offline Compliance Auditor for `shipgate.compliance-receipt.v1`.
 * Detects any payload mutation, unpinned signer key, missing dual-solver quorum, or post-proof file drift on disk.
 */
export function verifyComplianceProofReceipt(
  receipt,
  { trustRoot = null, repoRoot = null, requireDiskMatch = true } = {},
) {
  const reasons = [];
  if (!receipt || receipt.schema !== COMPLIANCE_RECEIPT_SCHEMA || !receipt.payload || !receipt.attestation) {
    return {
      valid: false,
      isPinned: false,
      fingerprint: null,
      reasons: [`INVALID_SCHEMA: expected ${COMPLIANCE_RECEIPT_SCHEMA}`],
    };
  }

  const cryptoCheck = verifyDomainAttestation(
    COMPLIANCE_RECEIPT_DOMAIN,
    receipt.payload,
    receipt.attestation,
    trustRoot,
  );
  reasons.push(...cryptoCheck.reasons);

  const p = receipt.payload;
  if (p.verdict !== 'PASS') {
    reasons.push(`NON_PASSING_VERDICT: receipt verdict is "${p.verdict}"`);
  }
  if (!p.solvers?.z3Version || !p.solvers?.cvc5Version || p.solvers?.dualQuorumRequired !== true) {
    reasons.push('MISSING_DUAL_SOLVER_ATTESTATION: both Z3 and cvc5 versions are required');
  }
  if (
    p.proofSummary?.brokenRulesCount !== 0 ||
    p.proofSummary?.unapprovedWeakeningsCount !== 0 ||
    p.proofSummary?.wasmFindingsCount !== 0
  ) {
    reasons.push('UNRESOLVED_PROOF_FINDINGS: receipt records non-zero broken rules, weakenings, or Wasm hazards');
  }

  if (repoRoot && requireDiskMatch && Array.isArray(p.files)) {
    const root = resolve(repoRoot);
    for (const f of p.files) {
      const abs = join(root, f.path);
      if (!existsSync(abs)) {
        reasons.push(`FILE_HASH_DRIFT [${f.path}]: attested file is missing on disk`);
        continue;
      }
      const actualSha = sha256Hex(readFileSync(abs));
      if (actualSha !== f.sha256) {
        reasons.push(`FILE_HASH_DRIFT [${f.path}]: expected ${f.sha256}, computed ${actualSha}`);
      }
    }
  }

  return {
    valid: reasons.length === 0,
    isPinned: cryptoCheck.isPinned,
    fingerprint: cryptoCheck.fingerprint,
    controls: p.controls || null,
    reasons,
  };
}
