/**
 * Capability SemVer Resolution, Revocation & 6-Axis Environmental Invalidation
 * (`@islx/capability-resolver/versioning`).
 */

export function parseSemVer(version) {
  const m = String(version || '').trim().match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] || null,
  };
}

export function compareSemVer(a, b) {
  const pa = parseSemVer(a);
  const pb = parseSemVer(b);
  if (!pa || !pb) return String(a).localeCompare(String(b));
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (!pa.prerelease && pb.prerelease) return 1;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (pa.prerelease && pb.prerelease) return pa.prerelease.localeCompare(pb.prerelease);
  return 0;
}

/**
 * Evaluates SemVer range constraints (`*`, `1.x`, `^1.2.0`, `~1.2.0`, `>=1.0.0 <2.0.0`, or exact `1.2.3`).
 */
export function satisfiesSemVerRange(version, range = '*') {
  const cleanRange = String(range || '*').trim();
  if (!cleanRange || cleanRange === '*' || cleanRange === 'latest') return true;

  const pv = parseSemVer(version);
  if (!pv) return false;

  // Compound space-separated comparators e.g. `>=1.1.0 <2.0.0`
  if (cleanRange.includes(' ') && (cleanRange.includes('>') || cleanRange.includes('<'))) {
    return cleanRange
      .split(/\s+/)
      .filter(Boolean)
      .every((part) => satisfiesSemVerRange(version, part));
  }

  if (cleanRange.startsWith('^')) {
    const base = parseSemVer(cleanRange.slice(1));
    if (!base) return false;
    if (compareSemVer(version, cleanRange.slice(1)) < 0) return false;
    if (base.major > 0) return pv.major === base.major;
    if (base.minor > 0) return pv.major === 0 && pv.minor === base.minor;
    return pv.major === 0 && pv.minor === 0 && pv.patch === base.patch;
  }

  if (cleanRange.startsWith('~')) {
    const base = parseSemVer(cleanRange.slice(1));
    if (!base) return false;
    if (compareSemVer(version, cleanRange.slice(1)) < 0) return false;
    return pv.major === base.major && pv.minor === base.minor;
  }

  if (cleanRange.startsWith('>=')) return compareSemVer(version, cleanRange.slice(2).trim()) >= 0;
  if (cleanRange.startsWith('<=')) return compareSemVer(version, cleanRange.slice(2).trim()) <= 0;
  if (cleanRange.startsWith('>')) return compareSemVer(version, cleanRange.slice(1).trim()) > 0;
  if (cleanRange.startsWith('<')) return compareSemVer(version, cleanRange.slice(1).trim()) < 0;

  const xMatch = cleanRange.match(/^(\d+)\.(?:x|\*)$/i);
  if (xMatch) return pv.major === Number(xMatch[1]);

  return compareSemVer(version, cleanRange) === 0;
}

export const INVALIDATION_AXES = Object.freeze([
  'contractSha256',
  'requirementSha256',
  'authorityScopeHash',
  'dependencySliceHash',
  'envSchemaHash',
]);

/**
 * Evaluates 6-axis freshness & revocation status for a single capability version against
 * live workspace bindings and active revocation tombstones.
 */
export function evaluateCapabilityFreshness(signature, { liveBindings = null, revokedKeys = new Set(), nowMs = Date.now() } = {}) {
  if (signature.status === 'revoked' || revokedKeys.has(signature.key) || revokedKeys.has(signature.capabilityId)) {
    return {
      fresh: false,
      code: 'CAPABILITY_REVOKED',
      invalidatedAxes: ['revocation'],
    };
  }

  const capBindings = signature.environmentalBindings;
  if (!capBindings) {
    return { fresh: true, code: 'FRESH_UNPINNED', invalidatedAxes: [] };
  }

  const invalidatedAxes = [];

  if (Number.isFinite(capBindings.leaseExpiresAtMs) && nowMs > capBindings.leaseExpiresAtMs) {
    invalidatedAxes.push('leaseExpired');
  }

  if (liveBindings && typeof liveBindings === 'object') {
    for (const axis of INVALIDATION_AXES) {
      if (capBindings[axis] && liveBindings[axis] && capBindings[axis] !== liveBindings[axis]) {
        invalidatedAxes.push(axis);
      }
    }
  }

  if (invalidatedAxes.length > 0) {
    return {
      fresh: false,
      code: invalidatedAxes.includes('leaseExpired') ? 'CAPABILITY_LEASE_EXPIRED' : 'CAPABILITY_STALE_BINDING_MISMATCH',
      invalidatedAxes,
    };
  }

  return {
    fresh: true,
    code: 'FRESH_VERIFIED',
    invalidatedAxes: [],
  };
}

/**
 * Selects the best SemVer candidate for a `capabilityId` given version range, deprecation policy,
 * revocation set, and live environmental bindings.
 */
export function selectBestCapabilityVersion(
  versions,
  {
    versionRange = '*',
    allowDeprecated = false,
    liveBindings = null,
    revokedKeys = new Set(),
    nowMs = Date.now(),
  } = {},
) {
  const matchingRange = versions
    .filter((sig) => satisfiesSemVerRange(sig.version, versionRange))
    .sort((a, b) => compareSemVer(b.version, a.version));

  if (matchingRange.length === 0) {
    return {
      selected: null,
      status: 'NO_MATCHING_VERSION',
      diagnostics: [],
    };
  }

  const diagnostics = [];
  for (const sig of matchingRange) {
    if (sig.status === 'deprecated' && !allowDeprecated) {
      diagnostics.push({ key: sig.key, code: 'CAPABILITY_DEPRECATED', invalidatedAxes: [] });
      continue;
    }
    const check = evaluateCapabilityFreshness(sig, { liveBindings, revokedKeys, nowMs });
    if (check.fresh) {
      return {
        selected: sig,
        status: 'SELECTED_FRESH',
        diagnostics,
      };
    }
    diagnostics.push({ key: sig.key, code: check.code, invalidatedAxes: check.invalidatedAxes });
  }

  const allRevoked = diagnostics.length > 0 && diagnostics.every((d) => d.code === 'CAPABILITY_REVOKED');
  const hasStale = diagnostics.some(
    (d) => d.code === 'CAPABILITY_STALE_BINDING_MISMATCH' || d.code === 'CAPABILITY_LEASE_EXPIRED',
  );

  return {
    selected: null,
    status: allRevoked ? 'ALL_VERSIONS_REVOKED' : hasStale ? 'INVALIDATED_RESYNTHESIZE' : 'NO_ELIGIBLE_VERSION',
    diagnostics,
  };
}
