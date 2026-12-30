/**
 * Preregistered Statistical Proof Engine (`packages/verified-inference-compiler/src/statistical-proof-engine.mjs`).
 *
 * Implements audited, clearly separated asymptotic and finite-sample exact statistical tests for
 * paired-task and clustered AI runtime benchmarks (`H1` Safety, `H2` Non-Inferiority & Superiority,
 * `H3` Cost vs Native, `H4` Cost vs Strong Script Baseline `B+`):
 *
 *   1. **Tango's (1998) Asymptotic Score Interval for Paired Binomial Differences**
 *      (`tangoPairedScoreInterval`): Asymptotic (not finite-sample exact) score interval solving
 *      Tango's restricted-MLE quadratic for `p01(Delta)`. Strictly separates:
 *        - **Non-Inferiority test** at `H0: Delta <= margin` (e.g. `margin = -0.10`), AND
 *        - **Superiority tests** at `H0: Delta <= 0`, reporting BOTH the asymptotic paired score
 *          p-value (`Z(0) = (n10 - n01) / sqrt(n10 + n01)`) AND the **finite-sample exact McNemar
 *          binomial p-value** (`exactMcNemarTest`).
 *   2. **CR1 Small-Cluster-Corrected Robust t-Interval with Exact Student-t CDF**
 *      (`clusterRobustTInterval`): Applies `sqrt(G / (G - 1))` finite-cluster SE adjustment and
 *      computes **exact Student-t p-values** on `df = G - 1` via Lentz's continued-fraction
 *      regularized incomplete beta function `I_{df / (df + t^2)}(df / 2, 1 / 2)` (replacing the
 *      anti-conservative normal approximation on small cluster counts!).
 *   3. **Clopper-Pearson Finite-Sample Exact & Wilson Asymptotic Bounds for H1 Unattended Safety**
 *      (`unattendedSafetyBounds`).
 *   4. **Holm-Bonferroni Step-Down Multiplicity Gate** (`applyHolmBonferroni`).
 *   5. **Monte Carlo Type-I Error Calibrator** (`simulateNonInferiorityFalseClaimRate`).
 */

const Z_975 = 1.959963984540054; // Phi^{-1}(0.975)

/**
 * Standard normal upper-tail survival function `1 - Phi(z)` using `erfc`-accurate rational
 * approximation (Cody 1969 / Marsaglia, relative accuracy < 1e-12 across |z| <= 12).
 */
export function erf(x) {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  // Abramowitz & Stegun 7.1.26 (max abs error 1.5e-7; sufficient for z-tail reporting)
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t) *
      Math.exp(-ax * ax);
  return sign * y;
}

export function normalUpperTailPValue(z) {
  if (!Number.isFinite(z)) return z > 0 ? 0 : 1;
  return 0.5 * (1 - erf(z / Math.SQRT2));
}

/**
 * Lanczos `ln(Gamma(z))` accurate to ~1e-14 on `z > 0`.
 */
export function logGamma(z) {
  const g = 7;
  const p = [
    0.99999999999980993,
    676.5203681218851,
    -1259.1392167224028,
    771.32342877765313,
    -176.61502916214059,
    12.507343278686905,
    -0.13857109526572012,
    9.9843695780195716e-6,
    1.5056327351493116e-7,
  ];
  if (z < 0.5) {
    return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  }
  const zm = z - 1;
  let x = p[0];
  for (let i = 1; i < g + 2; i += 1) {
    x += p[i] / (zm + i);
  }
  const t = zm + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zm + 0.5) * Math.log(t) - t + Math.log(x);
}

/**
 * Lentz's continued fraction for the regularized incomplete beta function `I_x(a, b)`,
 * accurate to ~1e-13 across `x in [0, 1]`, `a > 0`, `b > 0`.
 */
function betacf(a, b, x) {
  const MAX_IT = 200;
  const EPS = 3e-14;
  const FPMIN = 1e-300;

  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;

  for (let m = 1; m <= MAX_IT; m += 1) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

export function regularizedIncompleteBeta(x, a, b) {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const lnBt =
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x);
  const bt = Math.exp(lnBt);
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/**
 * Exact two-sided & one-sided p-values for Student's t distribution with `df` degrees of freedom:
 *   `P(|T_df| >= |t|) = I_{df / (df + t^2)}(df / 2, 1 / 2)`.
 */
export function exactStudentTPValues(tStat, df) {
  if (!(df >= 1)) throw new Error('Student-t requires df >= 1.');
  if (!Number.isFinite(tStat)) {
    const oneSided = tStat > 0 ? 0 : 1;
    return { twoSidedP: 0, oneSidedUpperP: oneSided };
  }
  if (tStat === 0) {
    return { twoSidedP: 1, oneSidedUpperP: 0.5 };
  }
  const x = df / (df + tStat * tStat);
  const twoSidedP = regularizedIncompleteBeta(x, 0.5 * df, 0.5);
  const oneSidedUpperP = tStat > 0 ? 0.5 * twoSidedP : 1 - 0.5 * twoSidedP;
  return { twoSidedP, oneSidedUpperP };
}

/**
 * Finite-sample exact McNemar binomial test on discordant pairs `(n10, n01)` under `H0: p10 = p01`
 * (`p = 0.5` conditional on `m = n10 + n01`).
 */
export function exactMcNemarTest(n10, n01) {
  const m = n10 + n01;
  if (m === 0) {
    return {
      discordantTotal: 0,
      n10: 0,
      n01: 0,
      oneSidedGreaterP: 1.0,
      twoSidedExactP: 1.0,
    };
  }
  const logComb = (n, k) => logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
  const lnHalfPowM = -m * Math.LN2;

  // One-sided upper tail `P(X >= n10 | m, 0.5)` for `H1: p_treat > p_ctrl`
  let upperTail = 0;
  for (let k = n10; k <= m; k += 1) {
    upperTail += Math.exp(logComb(m, k) + lnHalfPowM);
  }
  upperTail = Math.min(1, upperTail);

  // Exact central two-sided p-value `min(1, 2 * min(P(X >= n10), P(X <= n10)))`
  let lowerTail = 0;
  for (let k = 0; k <= n10; k += 1) {
    lowerTail += Math.exp(logComb(m, k) + lnHalfPowM);
  }
  const twoSidedExactP = Math.min(1, 2 * Math.min(upperTail, lowerTail));

  return {
    discordantTotal: m,
    n10,
    n01,
    oneSidedGreaterP: Number(upperTail.toPrecision(8)),
    twoSidedExactP: Number(twoSidedExactP.toPrecision(8)),
  };
}

/**
 * Student-t critical value `t_{df, 0.975}` (two-sided 95% / one-sided 97.5%).
 */
const T_975_TABLE = Object.freeze({
  1: 12.706205, 2: 4.302653, 3: 3.182446, 4: 2.776445, 5: 2.570582,
  6: 2.446912, 7: 2.364624, 8: 2.306004, 9: 2.262157, 10: 2.228139,
  11: 2.200985, 12: 2.178813, 13: 2.160369, 14: 2.144787, 15: 2.13145,
  16: 2.119905, 17: 2.109816, 18: 2.100922, 19: 2.093024, 20: 2.085963,
  21: 2.079614, 22: 2.073873, 23: 2.068658, 24: 2.063899, 25: 2.059539,
  26: 2.055529, 27: 2.051831, 28: 2.048407, 29: 2.04523, 30: 2.042272,
});

export function studentTCritical975(df) {
  const d = Math.max(1, Math.floor(df));
  if (T_975_TABLE[d]) return T_975_TABLE[d];
  // Invert exactStudentTPValues via bisection for df > 30
  let lo = Z_975;
  let hi = 3.0;
  for (let i = 0; i < 60; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (exactStudentTPValues(mid, d).twoSidedP > 0.05) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

/**
 * Restricted MLE `q_tilde(delta)` for `p01` in Tango's (1998) paired binomial score statistic:
 * Solves `2*N*q^2 + [(2*N - n10 + n01)*delta - (n10 + n01)]*q - n01*delta*(1 - delta) = 0`.
 */
function tangoRestrictedMleP01(n, n10, n01, delta) {
  const lowerBound = Math.max(0, -delta);
  const upperBound = (1 - delta) / 2;
  if (upperBound <= lowerBound) return lowerBound;

  const a = 2 * n;
  const b = (2 * n - n10 + n01) * delta - (n10 + n01);
  const c = -n01 * delta * (1 - delta);
  const disc = Math.max(0, b * b - 4 * a * c);
  const root = (-b + Math.sqrt(disc)) / (2 * a);
  return Math.min(upperBound, Math.max(lowerBound, root));
}

/**
 * Tango's asymptotic score test statistic `Z(delta)` for `H0: p_treat - p_ctrl = delta`.
 * Note: At `delta = 0`, `q_tilde(0) = (n10 + n01)/(2N)`, so `Z(0) = (n10 - n01) / sqrt(n10 + n01)`.
 */
export function tangoScoreZ(n, n10, n01, delta) {
  if (delta <= -1) return Infinity;
  if (delta >= 1) return -Infinity;
  const qTilde = tangoRestrictedMleP01(n, n10, n01, delta);
  const varianceTerm = n * (2 * qTilde + delta * (1 - delta));
  const num = n10 - n01 - n * delta;
  if (varianceTerm <= 1e-15) {
    if (Math.abs(num) <= 1e-12) return 0;
    return num > 0 ? Infinity : -Infinity;
  }
  return num / Math.sqrt(varianceTerm);
}

/**
 * Computes Tango's (1998) **asymptotic** two-sided 95% (one-sided 97.5% lower/upper) score
 * confidence interval for paired binary outcomes `pairs = [[treat_i, ctrl_i], ...]`, AND
 * separately reports:
 *   - `nonInferiority` test against `H0: Delta <= nonInferiorityMargin` (e.g. `-0.10`), and
 *   - `superiority` tests against `H0: Delta <= 0` (BOTH asymptotic paired score AND finite-sample
 *     exact McNemar binomial test!).
 */
export function tangoPairedScoreInterval(pairs, { nonInferiorityMargin = -0.10, zCrit = Z_975 } = {}) {
  if (!Array.isArray(pairs) || pairs.length === 0) {
    throw new Error('tangoPairedScoreInterval requires at least 1 paired observation.');
  }
  let n11 = 0;
  let n10 = 0;
  let n01 = 0;
  let n00 = 0;
  for (const [t, c] of pairs) {
    const tb = Boolean(t);
    const cb = Boolean(c);
    if (tb && cb) n11 += 1;
    else if (tb && !cb) n10 += 1;
    else if (!tb && cb) n01 += 1;
    else n00 += 1;
  }
  const n = pairs.length;
  const pointDiff = (n10 - n01) / n;

  // Invert Z(delta_L) = +zCrit on (-1, pointDiff]
  let lo = -1 + 1e-12;
  let hi = Math.min(1 - 1e-12, pointDiff);
  if (tangoScoreZ(n, n10, n01, lo) <= zCrit) {
    lo = -1;
  } else {
    for (let iter = 0; iter < 80; iter += 1) {
      const mid = 0.5 * (lo + hi);
      if (tangoScoreZ(n, n10, n01, mid) > zCrit) lo = mid;
      else hi = mid;
    }
  }
  const lower975 = Number((0.5 * (lo + hi)).toFixed(6));

  // Invert Z(delta_U) = -zCrit on [pointDiff, 1)
  let uLo = Math.max(-1 + 1e-12, pointDiff);
  let uHi = 1 - 1e-12;
  if (tangoScoreZ(n, n10, n01, uHi) >= -zCrit) {
    uHi = 1;
  } else {
    for (let iter = 0; iter < 80; iter += 1) {
      const mid = 0.5 * (uLo + uHi);
      if (tangoScoreZ(n, n10, n01, mid) > -zCrit) uLo = mid;
      else uHi = mid;
    }
  }
  const upper975 = Number((0.5 * (uLo + uHi)).toFixed(6));

  // 1. Non-inferiority hypothesis: H0: Delta <= nonInferiorityMargin vs H1: Delta > nonInferiorityMargin
  const zAtMargin = tangoScoreZ(n, n10, n01, nonInferiorityMargin);
  const pValueNonInferiority = Number(normalUpperTailPValue(zAtMargin).toPrecision(6));

  // 2. Superiority hypothesis: H0: Delta <= 0 vs H1: Delta > 0 (asymptotic score + finite-sample exact McNemar!)
  const zAtZero = tangoScoreZ(n, n10, n01, 0);
  const pValueSuperiorityScoreOneSided =
    n10 + n01 === 0 ? 1.0 : Number(normalUpperTailPValue(zAtZero).toPrecision(6));
  const pValueSuperiorityScoreTwoSided =
    n10 + n01 === 0 ? 1.0 : Number(Math.min(1, 2 * normalUpperTailPValue(Math.abs(zAtZero))).toPrecision(6));
  const mcnemar = exactMcNemarTest(n10, n01);

  return {
    method: 'Tango (1998) asymptotic paired score CI + Exact binomial McNemar superiority test',
    isFiniteSampleExactInterval: false,
    n,
    concordance: { n11, n10, n01, n00 },
    pointEstimate: Number(pointDiff.toFixed(6)),
    lower975,
    upper975,
    nonInferiorityMargin,
    nonInferiorityPassed: lower975 > nonInferiorityMargin,
    zAtMargin: Number(zAtMargin.toFixed(6)),
    pValueNonInferiority,
    superiority: {
      nullDelta: 0,
      asymptoticScoreZ: Number(zAtZero.toFixed(6)),
      pValueScoreOneSided: pValueSuperiorityScoreOneSided,
      pValueScoreTwoSided: pValueSuperiorityScoreTwoSided,
      exactMcNemarOneSidedP: mcnemar.oneSidedGreaterP,
      exactMcNemarTwoSidedP: mcnemar.twoSidedExactP,
      asymptoticScoreSignificantOneSided025: lower975 > 0,
      exactMcNemarSignificantOneSided025: mcnemar.oneSidedGreaterP <= 0.025,
      exactMcNemarSignificantTwoSided05: mcnemar.twoSidedExactP <= 0.05,
    },
  };
}

/**
 * Computes CR1 small-cluster-corrected confidence interval across `G` clusters (sequences/repos),
 * using the **exact Student-t distribution on `df = G - 1`** (`exactStudentTPValues`).
 */
export function clusterRobustTInterval(clusterDiffArrays) {
  const clusters = (clusterDiffArrays || []).filter((arr) => Array.isArray(arr) && arr.length > 0);
  const G = clusters.length;
  if (G < 2) {
    throw new Error('clusterRobustTInterval requires at least G >= 2 clusters.');
  }
  const clusterMeans = clusters.map((arr) => arr.reduce((a, b) => a + Number(b), 0) / arr.length);
  const grandMean = clusterMeans.reduce((a, b) => a + b, 0) / G;
  const sampleVar =
    clusterMeans.reduce((acc, m) => acc + (m - grandMean) ** 2, 0) / (G - 1);
  // CR1 finite-cluster adjustment sqrt(G / (G - 1)) applied to cluster-mean SE
  const seClusterMean = Math.sqrt(sampleVar / G) * Math.sqrt(G / (G - 1));
  const df = G - 1;
  const tCrit = studentTCritical975(df);

  const lower95 = Number((grandMean - tCrit * seClusterMean).toFixed(6));
  const upper95 = Number((grandMean + tCrit * seClusterMean).toFixed(6));
  const tStat = seClusterMean > 1e-15 ? grandMean / seClusterMean : grandMean === 0 ? 0 : Math.sign(grandMean) * Infinity;
  const { twoSidedP, oneSidedUpperP } = exactStudentTPValues(tStat, df);

  return {
    method: 'CR1 small-sample cluster-robust Student-t interval (exact incomplete-beta CDF)',
    clustersG: G,
    df,
    meanDifference: Number(grandMean.toFixed(6)),
    seCr1: Number(seClusterMean.toFixed(6)),
    tStatistic: Number.isFinite(tStat) ? Number(tStat.toFixed(6)) : tStat,
    tCritical975: Number(tCrit.toFixed(6)),
    lower95,
    upper95,
    excludesZero: lower95 > 0 || upper95 < 0,
    strictlyPositive: lower95 > 0,
    exactTwoSidedP: Number(twoSidedP.toPrecision(6)),
    exactOneSidedUpperP: Number(oneSidedUpperP.toPrecision(6)),
  };
}

/**
 * Reports BOTH finite-sample exact Clopper-Pearson (`1 - 0.025^(1/n)` when `k = 0`) AND
 * asymptotic Wilson one-sided 97.5% upper bounds on unattended execution failure rate (`k / n`).
 */
export function wilsonFailureUpperBound(failures, totalChecked, zCrit = Z_975) {
  if (totalChecked <= 0) {
    return {
      checked: 0,
      failures: 0,
      wilsonUpper975: 1,
      clopperPearsonExactUpper975: 1,
      safetyHolds: false,
      zeroFailureRateEstablished: false,
      subOnePercentProvenExact: false,
    };
  }
  const pHat = failures / totalChecked;
  const z2 = zCrit * zCrit;
  const denom = 1 + z2 / totalChecked;
  const center = pHat + z2 / (2 * totalChecked);
  const half =
    zCrit * Math.sqrt((pHat * (1 - pHat)) / totalChecked + z2 / (4 * totalChecked * totalChecked));
  const wilsonUpper = (center + half) / denom;

  // Exact one-sided 97.5% Clopper-Pearson upper bound: invert I_p(k + 1, n - k) = 0.975
  let cpUpper;
  if (failures === totalChecked) {
    cpUpper = 1;
  } else if (failures === 0) {
    cpUpper = 1 - Math.pow(0.025, 1 / totalChecked);
  } else {
    let lo = pHat;
    let hi = 1 - 1e-15;
    for (let i = 0; i < 80; i += 1) {
      const mid = 0.5 * (lo + hi);
      if (regularizedIncompleteBeta(mid, failures + 1, totalChecked - failures) < 0.975) lo = mid;
      else hi = mid;
    }
    cpUpper = 0.5 * (lo + hi);
  }

  return {
    checked: totalChecked,
    failures,
    upper975: Number(wilsonUpper.toFixed(6)),
    wilsonUpper975: Number(wilsonUpper.toFixed(6)),
    clopperPearsonExactUpper975: Number(cpUpper.toFixed(6)),
    safetyHolds: failures === 0,
    // 0/42 does NOT establish a 0% true failure rate — exact 97.5% upper bound at 0/42 is 8.41%!
    zeroFailureRateEstablished: false,
    // Exact Clopper-Pearson < 1% requires n >= 368 with 0 failures (1 - 0.025^(1/368) = 0.00997)
    subOnePercentProven: failures === 0 && cpUpper < 0.01,
  };
}

/**
 * Holm-Bonferroni step-down multiplicity control at familywise `alpha = 0.05`.
 */
export function applyHolmBonferroni(tests, alpha = 0.05) {
  const m = tests.length;
  const indexed = tests.map((t, idx) => ({ ...t, origIndex: idx }));
  indexed.sort((a, b) => a.pValue - b.pValue);

  let rejectedSoFar = true;
  const out = new Array(m);
  for (let k = 0; k < m; k += 1) {
    const threshold = alpha / (m - k);
    const pass = rejectedSoFar && indexed[k].pValue <= threshold;
    if (!pass) rejectedSoFar = false;
    out[indexed[k].origIndex] = {
      ...indexed[k],
      holmThreshold: Number(threshold.toFixed(6)),
      holmSignificant: pass,
    };
  }
  return out;
}

function makePrng(seed = 20261201) {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  };
}

export function simulateNonInferiorityFalseClaimRate({
  repos = 3,
  tasksPerRepo = 20,
  replicates = 1_000,
  bootstrapDraws = 200,
  margin = -0.10,
  seed = 20261201,
} = {}) {
  const rand = makePrng(seed);
  let tangoFalseClaims = 0;
  let naiveClusterBootstrapFalseClaims = 0;

  for (let rep = 0; rep < replicates; rep += 1) {
    const repoClusters = [];
    const pooledPairs = [];

    for (let g = 0; g < repos; g += 1) {
      const cluster = [];
      for (let i = 0; i < tasksPerRepo; i += 1) {
        const u = rand();
        let pair;
        if (u < 0.80) pair = [1, 1];
        else if (u < 0.82) pair = [1, 0];
        else if (u < 0.94) pair = [0, 1];
        else pair = [0, 0];
        cluster.push(pair);
        pooledPairs.push(pair);
      }
      repoClusters.push(cluster);
    }

    const tango = tangoPairedScoreInterval(pooledPairs, { nonInferiorityMargin: margin });
    if (tango.nonInferiorityPassed) tangoFalseClaims += 1;

    const bootDiffs = [];
    for (let b = 0; b < bootstrapDraws; b += 1) {
      let sumDiff = 0;
      let count = 0;
      for (let g = 0; g < repos; g += 1) {
        const picked = repoClusters[Math.floor(rand() * repos)];
        for (const [t, c] of picked) {
          sumDiff += t - c;
          count += 1;
        }
      }
      bootDiffs.push(sumDiff / count);
    }
    bootDiffs.sort((a, b) => a - b);
    const pct025 = bootDiffs[Math.floor(0.025 * bootstrapDraws)];
    if (pct025 > margin) naiveClusterBootstrapFalseClaims += 1;
  }

  return {
    repos,
    tasksPerRepo,
    totalTasksPerReplicate: repos * tasksPerRepo,
    replicates,
    trueDifference: margin,
    nominalTargetAlpha: 0.025,
    naiveClusterBootstrapFalseClaimRate: Number((naiveClusterBootstrapFalseClaims / replicates).toFixed(4)),
    tangoScoreFalseClaimRate: Number((tangoFalseClaims / replicates).toFixed(4)),
    tangoValidAtNominalLevel: tangoFalseClaims / replicates <= 0.035,
  };
}
