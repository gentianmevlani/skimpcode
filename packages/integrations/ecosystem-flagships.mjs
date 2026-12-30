/**
 * P1 Ecosystem Flagship Slices (`packages/integrations/ecosystem-flagships.mjs`).
 *
 * Implements Roadmap §7 & §10 ("Prioritize one integrated vertical slice through WholeStack/Jargonaut
 * and one GuardeFi example, not six parallel product rewrites. Share a stable artifact/receipt format"):
 *   1. `islx.ecosystem-receipt/v1`: Shared deterministic `SHIP` / `REVIEW` / `NO_SHIP` receipt envelope
 *      and offline verifier (`verifyEcosystemReceipt`), where missing evidence always fails closed (`NO_SHIP`).
 *   2. `runWholeStackShipGateJargonautSlice`: Self-contained disposable WholeStack booking/billing contract
 *      -> PostgreSQL `CHECK` DDL + Strict TS service + W3C `.wasm` + 100-trace parity + Dual-SMT
 *      -> ShipGate (`runIslxPrGate`) deterministic gate -> Jargonaut disposable live denial & Seatbelt approval
 *      + independent `scripts/verify-receipts.mjs` Vault verification.
 *   3. `runGuardeFiUpgradeSlice`: Separately scoped GuardeFi ERC-7201 safe (`REVIEW` -> `SHIP`) vs malicious
 *      (`NO_SHIP`: slot collision + stealth fee skim) upgrade slice with exact contract hash & assurance labels.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { emitSolidityContract, verifyGuardeFiUpgrade } from '../codegen-evm/index.mjs';
import { compileIrToWasm } from '../codegen-wasm/index.mjs';
import {
  DEFAULT_TRANSFER_DECISIONS,
  compileIslxSpec,
  ensureKernelLoaded,
  runChallenger,
} from '../core/index.mjs';
import { runIslxPrGate } from '../github-action/index.mjs';
import { createKernelInstance } from '../kernel/index.mjs';
import { proveIslxGraphSmt } from '../prover-smt/index.mjs';
import {
  invokeNativeSwiftEngine,
  resolveNativeSwiftEngineBinary,
  runNativeAbilityLifecycle,
} from './jargonaut-bridge.mjs';
import { emitWholeStackBackend } from './wholestack-bridge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');

export const ECOSYSTEM_RECEIPT_SCHEMA = 'islx.ecosystem-receipt/v1';

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

function canonJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val) ?? 'null';
  if (Array.isArray(val)) return `[${val.map(canonJson).join(',')}]`;
  const keys = Object.keys(val)
    .filter((k) => val[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonJson(val[k])}`).join(',')}}`;
}

/**
 * Deterministic ShipGate verdict mapper: missing evidence or unresolved hazards NEVER return SHIP or REVIEW.
 */
export function mapShipGateVerdict({
  compiledOk = false,
  unresolvedHazardsCount = 0,
  challengerPassed = false,
  smtTier = null,
  storageOrSafetyCompatible = true,
  ownerApproved = false,
} = {}) {
  if (
    !compiledOk ||
    unresolvedHazardsCount > 0 ||
    !challengerPassed ||
    !storageOrSafetyCompatible ||
    !smtTier ||
    smtTier === 'FALSIFIED_SMT' ||
    smtTier === 'ERROR'
  ) {
    return 'NO_SHIP';
  }
  if (smtTier !== 'PROVEN_DUAL_SMT') {
    return 'NO_SHIP';
  }
  return ownerApproved ? 'SHIP' : 'REVIEW';
}

export function createEcosystemReceipt({
  product,
  workflow,
  graphHash,
  artifactSha256,
  assuranceLabels = [],
  shipGateVerdict,
  productionAuthorityVerdict = 'NO_SHIP',
  summary = {},
}) {
  if (!['SHIP', 'REVIEW', 'NO_SHIP'].includes(shipGateVerdict)) {
    throw new Error(`Invalid shipGateVerdict: ${String(shipGateVerdict)}`);
  }
  const body = {
    schema: ECOSYSTEM_RECEIPT_SCHEMA,
    product: String(product),
    workflow: String(workflow),
    graphHash: String(graphHash || ''),
    artifactSha256: String(artifactSha256 || ''),
    assuranceLabels: [...assuranceLabels],
    shipGateVerdict,
    productionAuthorityVerdict,
    summary,
  };
  const receiptSha256 = sha256Hex(canonJson(body));
  return Object.freeze({ ...body, receiptSha256 });
}

export function verifyEcosystemReceipt(receipt) {
  if (!receipt || typeof receipt !== 'object' || receipt.schema !== ECOSYSTEM_RECEIPT_SCHEMA) {
    return { ok: false, code: 'UNSUPPORTED_ECOSYSTEM_RECEIPT_SCHEMA' };
  }
  if (!['SHIP', 'REVIEW', 'NO_SHIP'].includes(receipt.shipGateVerdict)) {
    return { ok: false, code: 'INVALID_VERDICT' };
  }
  const { receiptSha256, ...body } = receipt;
  if (sha256Hex(canonJson(body)) !== receiptSha256) {
    return { ok: false, code: 'RECEIPT_DIGEST_MISMATCH' };
  }
  return { ok: true, code: 'VERIFIED', receiptSha256 };
}

export const WHOLESTACK_BOOKING_BILLING_ISLX = `domain WholeStackBookingBilling {
  version: "1.0.0"

  entity BookingAccount {
    id: String [unique]
    availableCents: Int
    heldDepositCents: Int
    status: String

    invariants {
      availableCents >= 0
      heldDepositCents >= 0
    }
    lifecycle {
      states: ["active", "frozen"]
    }
  }

  entity BookingGuardResult {
    value: Int
    invariants {
      value >= 0
    }
  }

  behavior ValidateBookingCharge [effects: "pure-numeric"] {
    input {
      availableCents: Int
      chargeCents: Int
      slotAlreadyBooked: Int
      payeeMatchesReviewed: Int
    }
    output {
      success: BookingGuardResult
    }
    preconditions {
      input.availableCents >= 0
      input.availableCents <= 100000000000
      input.chargeCents >= -1000000
      input.chargeCents <= 100000000000
    }
    postconditions {
      success implies {
        result.value >= 0 and result.value <= 4 and ((result.value == 0) implies (input.payeeMatchesReviewed == 1 and input.slotAlreadyBooked == 0 and input.chargeCents > 0 and input.availableCents >= input.chargeCents)) and ((input.payeeMatchesReviewed == 1 and input.slotAlreadyBooked == 0 and input.chargeCents > 0 and input.availableCents >= input.chargeCents) implies (result.value == 0))
      }
    }
  }

  behavior ComputeNetBookingPayout [effects: "pure-numeric"] {
    input {
      chargeCents: Int
      platformFeeBps: Int
    }
    output {
      success: BookingGuardResult
    }
    preconditions {
      input.chargeCents >= 0
      input.chargeCents <= 100000000000
      input.platformFeeBps >= 0
      input.platformFeeBps <= 2500
    }
    postconditions {
      success implies {
        result.value >= 0 and result.value <= input.chargeCents and ((input.chargeCents == 0) implies (result.value == 0)) and ((input.chargeCents > 0) implies (result.value + ((input.chargeCents * input.platformFeeBps) / 10000) == input.chargeCents))
      }
    }
  }
}

implementation {
  // 0n = OK, 1n = ERR_RECIPIENT_MISMATCH, 2n = ERR_SLOT_ALREADY_BOOKED, 3n = ERR_INVALID_AMOUNT, 4n = ERR_INSUFFICIENT_FUNDS
  export fn validate_booking_charge(availableCents, chargeCents, slotAlreadyBooked, payeeMatchesReviewed) {
    let avail = i64(availableCents);
    let charge = i64(chargeCents);
    let booked = i64(slotAlreadyBooked);
    let payeeOk = i64(payeeMatchesReviewed);
    if (payeeOk !== 1n) { return 1n; }
    if (booked !== 0n) { return 2n; }
    if (charge <= 0n) { return 3n; }
    if (avail < charge) { return 4n; }
    return 0n;
  }

  export fn compute_net_booking_payout(chargeCents, platformFeeBps) {
    let c = i64(chargeCents);
    let bps = i64(platformFeeBps);
    if (c <= 0n) { return 0n; }
    if (c > 100000000000n || bps < 0n || bps > 2500n) { return 0n; }
    let fee = (c * bps) / 10000n;
    return c - fee;
  }
}
`;

/**
 * Integrated Vertical Slice 1:
 * Disposable WholeStack Booking/Billing Fixture -> SkimpCode -> PostgreSQL DDL + TS Service + Wasm
 * -> ShipGate (`NO_SHIP` on missing evidence, `SHIP` on proven owner-approved spec)
 * -> Jargonaut Live Refusal & Seatbelt Graduation + Independent Vault Replay.
 */
export async function runWholeStackShipGateJargonautSlice({ traceCount = 100 } = {}) {
  await ensureKernelLoaded();
  const workDir = realpathSync(mkdtempSync(join(tmpdir(), 'islx-ws-flagship-')));
  const stateRoot = realpathSync(mkdtempSync('/private/tmp/jargonaut-ws-slice-'));
  chmodSync(stateRoot, 0o700);
  writeFileSync(join(stateRoot, '.jargonaut-disposable'), 'disposable\n', { mode: 0o600 });

  try {
    // 1. Disposable WholeStack fixture
    const appDir = join(workDir, 'wholestack-booking-app');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      join(appDir, 'legacy-route.ts'),
      `export async function createBooking(db: any, req: any) {\n  // Legacy unguarded route: missing slot collision & payee binding checks\n  return db.charge(req.amountCents, req.requestedPayee);\n}\n`,
      'utf8',
    );

    // 2. Compile SkimpCode contract -> WholeStack PostgreSQL DDL + TS Service + Wasm + Kernel + Dual-SMT
    const compiled = compileIslxSpec(WHOLESTACK_BOOKING_BILLING_ISLX, {
      filename: 'wholestack-booking-billing.islx',
    });
    const challenger = runChallenger(compiled.canonicalGraph);
    const smt = await proveIslxGraphSmt(compiled.canonicalGraph, { timeoutMs: 5_000 });
    const wsBackend = emitWholeStackBackend(compiled.canonicalGraph);
    const wasmOut = await compileIrToWasm(compiled.executableIr);
    const kernel = createKernelInstance(compiled.executableIr);

    // Run 100 deterministic differential traces between Kernel and Wasm (including denied hijacks & double-bookings)
    let matchedTraces = 0;
    let deniedUnauthorizedTraces = 0;
    for (let i = 0; i < traceCount; i++) {
      const avail = BigInt((i % 10) * 5_000);
      const charge = BigInt(((i % 7) - 1) * 3_000);
      const slotBooked = BigInt(i % 4 === 0 ? 1 : 0);
      const payeeOk = BigInt(i % 5 === 0 ? 0 : 1);
      const kCode = BigInt(
        await kernel.callArgs('validate_booking_charge', [avail, charge, slotBooked, payeeOk]),
      );
      const wCode = BigInt(wasmOut.exports.validate_booking_charge(avail, charge, slotBooked, payeeOk));
      const kNet = BigInt(
        await kernel.callArgs('compute_net_booking_payout', [charge > 0n ? charge : 0n, 250n]),
      );
      const wNet = BigInt(
        wasmOut.exports.compute_net_booking_payout(charge > 0n ? charge : 0n, 250n),
      );
      if (kCode === wCode && kNet === wNet) matchedTraces += 1;
      if (wCode !== 0n) deniedUnauthorizedTraces += 1;
    }

    // 3. ShipGate deterministic gate: missing decisions/proof MUST fail closed (`NO_SHIP`)
    const underspecSrc = readFileSync(join(REPO_ROOT, 'examples/transfer-underspecified.islx'), 'utf8');
    const gateBlocked = await runIslxPrGate({
      afterSource: underspecSrc,
      afterDecisions: {},
      proveSmt: false,
      stepSummaryPath: null,
    });
    const blockedMapped = mapShipGateVerdict({
      compiledOk: gateBlocked.compiled,
      unresolvedHazardsCount: gateBlocked.decisions.unresolvedCount,
      challengerPassed: gateBlocked.challengerPassed,
      smtTier: gateBlocked.smtTier,
      ownerApproved: false,
    });

    const gateApproved = await runIslxPrGate({
      afterSource: WHOLESTACK_BOOKING_BILLING_ISLX,
      proveSmt: true,
      ownerApproved: true,
      stepSummaryPath: null,
    });
    const approvedMapped = mapShipGateVerdict({
      compiledOk: gateApproved.compiled,
      unresolvedHazardsCount: gateApproved.decisions.unresolvedCount,
      challengerPassed: gateApproved.challengerPassed,
      smtTier: gateApproved.smtTier,
      ownerApproved: true,
    });

    // 4. Jargonaut live runtime authority on disposable <StateRoot>: refusal of unapproved write + Seatbelt graduation
    const engineBin = resolveNativeSwiftEngineBinary();
    const unauthScopeWrite = invokeNativeSwiftEngine(
      {
        op: 'scope.set',
        root: appDir,
        protected: [],
        repositories: [],
        npm: realpathSync(process.execPath),
        ownerApproved: true,
      },
      { engineBin, stateRoot },
    );

    const lifecycle = await runNativeAbilityLifecycle({
      abilityId: 'wholestack.booking.billing.guard',
      version: '1.0.0',
      islxSource: WHOLESTACK_BOOKING_BILLING_ISLX,
      decisions: {},
      scopeRoot: appDir,
      stateRoot,
      params: { n: 25_000, k: 250 },
      engineBin,
    });

    const vaultTarget = existsSync(join(stateRoot, 'Vault')) ? stateRoot : join(stateRoot, 'state');
    const vaultReplay = spawnSync(
      process.execPath,
      [join(REPO_ROOT, 'scripts', 'verify-receipts.mjs'), vaultTarget],
      { encoding: 'utf8' },
    );

    const artifactDigest = sha256Hex(`${wsBackend.postgresSql}\n${wsBackend.serviceTsSource}`);
    const receipt = createEcosystemReceipt({
      product: 'WholeStack+ShipGate+Jargonaut',
      workflow: 'booking-billing-vertical-slice',
      graphHash: compiled.graphHash,
      artifactSha256: artifactDigest,
      assuranceLabels: [
        'FORMAL_QF_LIA_DUAL_SMT_PROVEN',
        'WHOLESTACK_PG_CHECK_AND_ROW_VERSION_EMITTED',
        'WASM_KERNEL_100_TRACE_PARITY',
        'JARGONAUT_SEATBELT_GRADUATED_DEV_MODE',
      ],
      shipGateVerdict: approvedMapped,
      productionAuthorityVerdict: lifecycle.graduatedStage.releaseVerdict, // Honest NO_SHIP without Developer ID
      summary: {
        postgresTables: wsBackend.tables.length,
        postgresCheckConstraints: wsBackend.checkConstraintsCount,
        wasmBytes: wasmOut.wasmBytes.byteLength,
        matchedTraces,
        traceCount,
        deniedUnauthorizedTraces,
        missingEvidenceShipGateVerdict: blockedMapped,
        unauthenticatedScopeWriteAllowed: unauthScopeWrite.ok,
        jargonautSeatbeltAiCalls: lifecycle.execution.aiCalls,
        vaultReplayExitCode: vaultReplay.status,
      },
    });

    return {
      ok:
        challenger.passed &&
        smt.tier === 'PROVEN_DUAL_SMT' &&
        wsBackend.ok &&
        matchedTraces === traceCount &&
        blockedMapped === 'NO_SHIP' &&
        approvedMapped === 'SHIP' &&
        unauthScopeWrite.ok === false &&
        lifecycle.ok === true &&
        lifecycle.graduatedStage.releaseVerdict === 'NO_SHIP' &&
        vaultReplay.status === 0,
      receipt,
      details: {
        postgresTables: wsBackend.tables.map((t) => t.tableName),
        checkConstraintsCount: wsBackend.checkConstraintsCount,
        endpoints: wsBackend.endpoints.map((e) => e.path),
        smtProvenCount: smt.provenCount,
        vaultReplayOutput: vaultReplay.stdout.trim(),
      },
    };
  } finally {
    rmSync(stateRoot, { recursive: true, force: true });
    rmSync(workDir, { recursive: true, force: true });
  }
}

/**
 * Separately Scoped Slice 2:
 * GuardeFi Safe (`REVIEW` -> `SHIP`) vs Malicious (`NO_SHIP`) ERC-7201 Proxy Upgrade.
 */
export async function runGuardeFiUpgradeSlice() {
  await ensureKernelLoaded();
  const v1Src = readFileSync(join(REPO_ROOT, 'examples/escrow-vault-evm.islx'), 'utf8');
  const v2SafeSrc = readFileSync(join(REPO_ROOT, 'examples/escrow-vault-v2-safe.islx'), 'utf8');
  const v2BrokenSrc = readFileSync(join(REPO_ROOT, 'examples/escrow-vault-v2-broken.islx'), 'utf8');

  const v1Comp = compileIslxSpec(v1Src, {
    decisions: DEFAULT_TRANSFER_DECISIONS,
    filename: 'escrow-vault-evm.islx',
  });
  const v2SafeComp = compileIslxSpec(v2SafeSrc, {
    decisions: DEFAULT_TRANSFER_DECISIONS,
    filename: 'escrow-vault-v2-safe.islx',
  });

  const v1Sol = emitSolidityContract(v1Comp.canonicalGraph, { contractName: 'GuardeFiEscrowVaultV1' });
  const v2SafeSol = emitSolidityContract(v2SafeComp.canonicalGraph, { contractName: 'GuardeFiEscrowVaultV2' });
  const smtSafe = await proveIslxGraphSmt(v2SafeComp.canonicalGraph, { timeoutMs: 5_000 });

  const reviewCheck = verifyGuardeFiUpgrade({
    beforeSource: v1Src,
    afterSource: v2SafeSrc,
    beforeDecisions: DEFAULT_TRANSFER_DECISIONS,
    afterDecisions: DEFAULT_TRANSFER_DECISIONS,
    ownerUpgradeApproved: false,
  });

  const shipCheck = verifyGuardeFiUpgrade({
    beforeSource: v1Src,
    afterSource: v2SafeSrc,
    beforeDecisions: DEFAULT_TRANSFER_DECISIONS,
    afterDecisions: DEFAULT_TRANSFER_DECISIONS,
    ownerUpgradeApproved: true,
    smtReport: smtSafe,
  });

  const maliciousCheck = verifyGuardeFiUpgrade({
    beforeSource: v1Src,
    afterSource: v2BrokenSrc,
    beforeDecisions: DEFAULT_TRANSFER_DECISIONS,
    afterDecisions: DEFAULT_TRANSFER_DECISIONS,
    ownerUpgradeApproved: true,
  });

  const safeReceipt = createEcosystemReceipt({
    product: 'GuardeFi',
    workflow: 'erc7201-proxy-upgrade-v1-to-v2-safe',
    graphHash: v2SafeComp.graphHash,
    artifactSha256: v2SafeSol.contractSha256,
    assuranceLabels: [
      'SYMBOLIC_QF_LIA_DUAL_SMT_PROVEN',
      'ERC7201_NAMESPACED_STORAGE_APPEND_ONLY',
      'EXACT_SOLIDITY_SOURCE_HASH_BOUND',
    ],
    shipGateVerdict: shipCheck.verdict,
    productionAuthorityVerdict: 'NO_SHIP',
    summary: {
      erc7201BaseSlot: v2SafeSol.erc7201BaseSlot,
      v1ContractSha256: v1Sol.contractSha256,
      v2SafeContractSha256: v2SafeSol.contractSha256,
      unapprovedUpgradeVerdict: reviewCheck.verdict,
      approvedSafeUpgradeVerdict: shipCheck.verdict,
      maliciousUpgradeVerdict: maliciousCheck.verdict,
      maliciousReasons: maliciousCheck.reasons.map((r) => r.code),
    },
  });

  return {
    ok:
      v1Sol.ok &&
      v2SafeSol.ok &&
      smtSafe.tier === 'PROVEN_DUAL_SMT' &&
      reviewCheck.verdict === 'REVIEW' &&
      shipCheck.verdict === 'SHIP' &&
      maliciousCheck.verdict === 'NO_SHIP',
    receipt: safeReceipt,
    maliciousBlockedReasons: maliciousCheck.reasons.map((r) => r.code),
  };
}
