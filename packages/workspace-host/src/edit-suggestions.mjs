// Retain only metadata from actual proof results. Even a verified ISLX
// program is ineligible without tests of the corresponding JS expression.
const sha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const count = (value) => Number.isSafeInteger(value) && value > 0;
const visiblePath = (value) => typeof value === 'string' && !/[\u202a-\u202e\u2066-\u2069]/.test(value);

function compactProof(proof) {
  if (!proof) return null;
  const {
    path,
    contract,
    sourceHash,
    contractHash,
    tier,
    scope,
    obligations,
    independentTests,
    expressionParityTests,
    wasmHash,
  } = proof;
  if (
    !visiblePath(path) ||
    path.length > 320 ||
    !/\.[cm]?[jt]s$/i.test(path) ||
    !visiblePath(contract) ||
    !/\.(islx|contract)\.json$/i.test(contract) ||
    !sha(sourceHash) ||
    !sha(contractHash) ||
    !sha(wasmHash) ||
    tier !== 'PROVEN_DUAL_SMT' ||
    scope !== 'ISLX_PROGRAM_IR' ||
    !count(obligations) ||
    !count(independentTests) ||
    independentTests < 2 ||
    !count(expressionParityTests) ||
    expressionParityTests < independentTests
  )
    return null;
  return {
    path,
    contract,
    sourceHash,
    contractHash,
    tier,
    scope,
    obligations,
    independentTests,
    expressionParityTests,
    wasmHash,
  };
}

export function verifiedEditProofs(result, status) {
  if (
    result?.ok !== true ||
    result.status !== status ||
    result.language !== 'NO_NEW_ERRORS' ||
    result.contracts !== 'VERIFIED' ||
    !Array.isArray(result.evidence)
  )
    return [];
  return result.evidence.map(compactProof).filter(Boolean);
}

function changed(target, proof) {
  return (
    target &&
    (target.beforeSha256 === null || sha(target.beforeSha256)) &&
    target.beforeSha256 !== target.afterSha256 &&
    target.afterSha256 === proof.sourceHash
  );
}

export function publicationProofs(turn) {
  if (
    turn?.ok !== true ||
    turn.status !== 'EXECUTED' ||
    turn.taintedContext ||
    turn.verification?.status === 'ISSUES_DETECTED'
  )
    return [];
  const { verification, checkpoint } = turn;
  const proofs = [];
  if (
    verification?.status === 'STATIC_CHECKS_PASSED' &&
    checkpoint?.status === 'COMMITTED' &&
    checkpoint.appliedToCheckout === true &&
    Array.isArray(checkpoint.affectedFiles)
  ) {
    for (const proof of verifiedEditProofs(verification.precheck, 'APPLIED')) {
      const file = checkpoint.affectedFiles.find((f) => f?.relPath === proof.path);
      if (file?.existedAfter === true && changed(file, proof)) proofs.push(proof);
    }
  }
  const native = verification?.nativeEdits;
  if (
    native?.ok === true &&
    native.unconfirmed === false &&
    native.changed === true &&
    Array.isArray(native.proofs) &&
    Array.isArray(native.targets)
  ) {
    for (const proof of native.proofs.map(compactProof).filter(Boolean)) {
      if (
        changed(
          native.targets.find((target) => target?.path === proof.path),
          proof,
        )
      )
        proofs.push(proof);
    }
  }
  return proofs;
}
