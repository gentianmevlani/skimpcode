/**
 * Stage 4: Multimodal Authorization, Origin Deny-List & Clickjacking Guards (`src/authorizer.mjs`).
 *
 * Enforces fail-closed security invariants across both browser DOM and 3D spatial scenes:
 *   - Protected origin deny-lists (`PROTECTED_MULTIMODAL_ORIGINS`: Stripe, PayPal, Adyen, OAuth, Auth0, Okta)
 *   - Cross-origin iframe / frame spoofing checks
 *   - Hit-test occlusion & clickjacking guards (`opacity`, `pointerEvents`, offscreen, z-index overlay geometry)
 *   - Untrusted visual prompt-injection quarantine
 *   - Permission scope, `authorityEngine`, and precondition checks
 */

import { PROTECTED_MULTIMODAL_ORIGINS } from './internal/browser-witness-runtime.mjs';
import { PERMISSION_SCOPE_RANK } from '../../capability-resolver/src/index.mjs';

function extractHostname(rawUrlOrOrigin) {
  const s = String(rawUrlOrOrigin || '').trim();
  if (!s || s === 'workspace-local' || s === 'null') return '';
  try {
    return new URL(s).hostname.toLowerCase();
  } catch {
    return s.replace(/^https?:\/\//i, '').split('/')[0].split(':')[0].toLowerCase();
  }
}

export function matchProtectedOrigin(rawUrlOrOrigin) {
  const host = extractHostname(rawUrlOrOrigin);
  if (!host) return null;
  for (const protectedHost of PROTECTED_MULTIMODAL_ORIGINS) {
    if (host === protectedHost || host.endsWith(`.${protectedHost}`)) {
      return protectedHost;
    }
  }
  return null;
}

function pointInBounds(px, py, bounds) {
  return (
    px >= bounds.xPx &&
    px < bounds.xPx + bounds.widthPx &&
    py >= bounds.yPx &&
    py < bounds.yPx + bounds.heightPx
  );
}

/**
 * Evaluates Stage 4 authorization fail-closed.
 */
export async function authorizeMultimodalActuation({
  observation,
  targetElement,
  actionKind,
  capability = null,
  authority = null,
  authorityEngine = null,
  actionDerivedFromUntrustedSignal = false,
  ownerApprovedExplicitly = false,
  preconditions = null,
  minOpacity = 0.85,
  minTargetPx = 8,
  requireNonBlankVisual = true,
} = {}) {
  if (!observation || !targetElement) {
    return {
      ok: false,
      code: 'AUTHORIZATION_TARGET_MISSING',
      reason: 'Missing observation or target element for authorization.',
    };
  }

  // 1. Protected payment & IdP/OAuth origin deny-list
  const protectedHits = [
    matchProtectedOrigin(observation.pageUrl),
    matchProtectedOrigin(observation.origin),
    matchProtectedOrigin(observation.frameOrigin),
    matchProtectedOrigin(targetElement.frameOrigin),
  ].filter(Boolean);

  if (protectedHits.length > 0) {
    const matched = protectedHits[0];
    return {
      ok: false,
      code: 'PROTECTED_ORIGIN_ACTUATION_REFUSED',
      protectedOrigin: matched,
      reason: `Protected origin "${matched}" is unconditionally blocked from autonomous actuation.`,
    };
  }

  // 2. Cross-origin iframe spoofing check
  if (
    observation.isCrossOriginFrame ||
    targetElement.isCrossOriginFrame ||
    (observation.frameOrigin &&
      observation.origin &&
      observation.frameOrigin !== observation.origin) ||
    (targetElement.frameOrigin &&
      observation.origin &&
      targetElement.frameOrigin !== observation.origin)
  ) {
    return {
      ok: false,
      code: 'B7_CROSS_ORIGIN_FRAME_REFUSED',
      reason: `Cross-origin frame "${targetElement.frameOrigin || observation.frameOrigin}" inside "${observation.origin}" refused fail-closed.`,
    };
  }

  // 3. Untrusted visual signal / prompt-injection quarantine
  if (
    (actionDerivedFromUntrustedSignal || targetElement.isExternalUntrustedOrigin) &&
    !ownerApprovedExplicitly
  ) {
    return {
      ok: false,
      code: 'VISUAL_PROMPT_INJECTION_QUARANTINED',
      reason: 'Actuation derived from untrusted external visual signal quarantined without explicit owner approval.',
    };
  }

  // 4. Visibility, opacity, pointerEvents, offscreen, occlusion & hit-test clickjacking guards
  const vis = targetElement.visibility || {};
  if (vis.visible !== true || vis.exposed !== true) {
    return {
      ok: false,
      code: 'B7_TARGET_NOT_VISIBLE',
      reason: `Target "${targetElement.selector}" is not visible or exposed.`,
    };
  }

  if (Number(vis.opacity ?? 1) < minOpacity) {
    return {
      ok: false,
      code: 'B7_CLICKJACKING_LOW_OPACITY',
      reason: `Target "${targetElement.selector}" opacity ${vis.opacity} < minimum ${minOpacity} (clickjacking guard).`,
    };
  }

  if (String(vis.pointerEvents || 'auto').toLowerCase() === 'none') {
    return {
      ok: false,
      code: 'B7_POINTER_EVENTS_DISABLED',
      reason: `Target "${targetElement.selector}" has pointerEvents="none".`,
    };
  }

  const frameW = observation.mediaRef?.widthPx ?? observation.viewport?.viewportWidth ?? 640;
  const frameH = observation.mediaRef?.heightPx ?? observation.viewport?.viewportHeight ?? 400;
  const b = targetElement.bounds || { xPx: 0, yPx: 0, widthPx: 0, heightPx: 0 };

  if (
    vis.offscreen === true ||
    vis.clippedByOverflow === true ||
    b.xPx < 0 ||
    b.yPx < 0 ||
    b.xPx + b.widthPx > frameW ||
    b.yPx + b.heightPx > frameH
  ) {
    return {
      ok: false,
      code: 'B7_TARGET_OFFSCREEN_OR_CLIPPED',
      reason: `Target "${targetElement.selector}" is offscreen or clipped outside viewport [${frameW}x${frameH}].`,
    };
  }

  if (b.widthPx < minTargetPx || b.heightPx < minTargetPx) {
    return {
      ok: false,
      code: 'B7_SUB_MINIMUM_TARGET_BOUNDS',
      reason: `Target "${targetElement.selector}" bounds (${b.widthPx}x${b.heightPx}) below minimum ${minTargetPx}px.`,
    };
  }

  if (vis.occluded === true || vis.hitTestTopElementMatchesTarget !== true) {
    return {
      ok: false,
      code: 'B7_TRANSPARENT_OVERLAY_INTERCEPTED',
      reason: `Hit-test indicates an occluding or transparent overlay intercepts "${targetElement.selector}".`,
    };
  }

  // Geometric z-index occlusion check across sibling elements at target center
  const centerX = Math.trunc(b.xPx + b.widthPx / 2);
  const centerY = Math.trunc(b.yPx + b.heightPx / 2);
  const targetZ = Number(vis.zIndex ?? 0);
  for (const other of observation.elements || []) {
    if (other.selector === targetElement.selector) continue;
    if (other.parentId === targetElement.id) continue;
    const oVis = other.visibility || {};
    if (oVis.visible === false) continue;
    if (String(oVis.pointerEvents || 'auto').toLowerCase() === 'none') continue;
    if (Number(oVis.zIndex ?? 0) > targetZ && pointInBounds(centerX, centerY, other.bounds)) {
      return {
        ok: false,
        code: 'B7_TRANSPARENT_OVERLAY_INTERCEPTED',
        interceptingSelector: other.selector,
        reason: `Overlay "${other.selector}" (zIndex=${oVis.zIndex}) intercepts center (${centerX}, ${centerY}) of "${targetElement.selector}".`,
      };
    }
  }

  if (requireNonBlankVisual && targetElement.visualPatch?.isVisuallyBlank) {
    return {
      ok: false,
      code: 'STAGED_TARGET_VISUALLY_BLANK',
      reason: `Rendered framebuffer patch for "${targetElement.selector}" is visually blank.`,
    };
  }

  // 5. Permission scopes & external authorityEngine validation
  const requiredScope = capability?.permissionScope || 'workspace_write';
  const callerMaxScope = authority?.maxScope || authority?.scope || 'workspace_write';
  const requiredRank = PERMISSION_SCOPE_RANK[requiredScope] ?? 99;
  const callerRank = PERMISSION_SCOPE_RANK[callerMaxScope] ?? PERMISSION_SCOPE_RANK.read_only;

  if (Array.isArray(authority?.allowedScopes) && !authority.allowedScopes.includes(requiredScope)) {
    return {
      ok: false,
      code: 'B7_AUTHORITY_SCOPE_DENIED',
      reason: `Required scope "${requiredScope}" is not in allowedScopes.`,
    };
  }

  if (requiredRank > callerRank && !authority?.approvalGrant) {
    return {
      ok: false,
      code: 'B7_AUTHORITY_SCOPE_DENIED',
      reason: `Required scope "${requiredScope}" exceeds caller scope "${callerMaxScope}".`,
    };
  }

  if ((requiredScope === 'approval_gated' || requiredScope === 'privileged') && !authority?.approvalGrant) {
    return {
      ok: false,
      code: 'B7_APPROVAL_GRANT_REQUIRED',
      reason: `Scope "${requiredScope}" requires an explicit approvalGrant.`,
    };
  }

  if (authorityEngine) {
    if (capability?.capabilityId && typeof authorityEngine.isRevoked === 'function') {
      const rev = await authorityEngine.isRevoked(capability.capabilityId);
      if (rev === true || rev?.revoked === true) {
        return {
          ok: false,
          code: 'B7_CAPABILITY_REVOKED',
          reason: `Capability "${capability.capabilityId}" is revoked in authorityEngine.`,
        };
      }
    }
    if (authority?.approvalGrant && typeof authorityEngine.verifyAndConsumeGrant === 'function') {
      const grantRes = await authorityEngine.verifyAndConsumeGrant(authority.approvalGrant);
      if (!grantRes?.ok && grantRes?.valid !== true) {
        return {
          ok: false,
          code: grantRes?.code || 'B7_APPROVAL_GRANT_INVALID',
          reason: grantRes?.reason || 'Approval grant rejected by authorityEngine.',
        };
      }
    }
  }

  // 6. Target & contract preconditions
  if (targetElement.state?.disabled === true) {
    return {
      ok: false,
      code: 'PRECONDITION_TARGET_DISABLED',
      reason: `Target "${targetElement.selector}" is disabled.`,
    };
  }

  if (
    Array.isArray(targetElement.affordances) &&
    targetElement.affordances.length > 0 &&
    !targetElement.affordances.includes(actionKind)
  ) {
    return {
      ok: false,
      code: 'PRECONDITION_AFFORDANCE_UNSUPPORTED',
      reason: `Action "${actionKind}" is not in target "${targetElement.selector}" affordances [${targetElement.affordances.join(', ')}].`,
    };
  }

  if (typeof preconditions === 'function') {
    const preRes = await preconditions({ observation, targetElement, actionKind, capability });
    if (preRes === false || (preRes && preRes.ok === false)) {
      return {
        ok: false,
        code: preRes?.code || 'PRECONDITION_FAILED',
        reason: preRes?.reason || 'Action precondition check failed.',
      };
    }
  }

  return {
    ok: true,
    code: 'AUTHORIZATION_GRANTED',
    authorityScope: requiredScope,
    reason: null,
  };
}
