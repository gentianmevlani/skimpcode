/**
 * Lightweight, Zero-Compiler-Dependency Multimodal Browser Witness Runtime
 * (`packages/compounding-multimodal/src/browser-witness-runtime.mjs`).
 *
 * Hardened Boundary B7 (`islx.b7.visual-actuation-stage/v2`) + `MediaArena` + `EXO_PERCEPTUAL_EXTRACTOR`:
 *   - Designed for <2ms startup inside Electron main (`electron/workspace-browser-evidence.ts`) and Vitest.
 *   - Explicitly NEVER characterizes perceptual hashing (`dHash64`) as cryptographic proof of visual
 *     equivalence: pairs `dHash64` with exact `patchPixelSha256`, 16-bin luminance histogram digest,
 *     and runtime DOM/hit-test/lifecycle/transform/handler/frame/origin/nonce/expiry bindings.
 *   - Documents and enforces fail-closed defenses across all 15 Workstream A adversarial vectors.
 */

import { createHash, randomBytes } from 'node:crypto';
import {
  canonicalJson,
  generateEd25519ActorKeys,
  sha256Hex,
  signDomainDigest,
  verifyDomainDigest,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';

export const MEDIA_REF_SCHEMA = 'islx.media-ref/v1';
export const VISUAL_WITNESS_STAGE_SCHEMA = 'islx.b7.visual-actuation-stage/v2';
export const VISUAL_WITNESS_DOMAIN = 'IslxVisualActuationWitness.v2\0';

export const PROTECTED_MULTIMODAL_ORIGINS = Object.freeze(
  new Set([
    'stripe.com',
    'm.stripe.network',
    'paypal.com',
    'adyen.com',
    'braintreegateway.com',
    'checkout.shopify.com',
    'pay.google.com',
    'payments.google.com',
    'accounts.google.com',
    'login.microsoftonline.com',
    'appleid.apple.com',
    'auth0.com',
    'okta.com',
  ]),
);

export const SRGB_TO_LINEAR_U1E6 = Object.freeze(
  Array.from({ length: 256 }, (_, c) => {
    const s = c / 255;
    const lin = s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    return Math.round(lin * 1_000_000);
  }),
);

export function computeRelativeLuminanceU1e6(r8, g8, b8) {
  const r = SRGB_TO_LINEAR_U1E6[Math.max(0, Math.min(255, Math.trunc(r8)))];
  const g = SRGB_TO_LINEAR_U1E6[Math.max(0, Math.min(255, Math.trunc(g8)))];
  const b = SRGB_TO_LINEAR_U1E6[Math.max(0, Math.min(255, Math.trunc(b8)))];
  return Math.trunc((2126 * r + 7152 * g + 722 * b) / 10_000);
}

export function computeWcagContrastMilli(lumAU1e6, lumBU1e6) {
  const a = Math.max(0, Math.min(1_000_000, Math.trunc(lumAU1e6)));
  const b = Math.max(0, Math.min(1_000_000, Math.trunc(lumBU1e6)));
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return Math.trunc(((lighter + 50_000) * 1_000) / (darker + 50_000));
}

export function hammingDistance64(hexA, hexB) {
  const cleanA = String(hexA || '').trim().toLowerCase();
  const cleanB = String(hexB || '').trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(cleanA) || !/^[0-9a-f]{16}$/.test(cleanB)) {
    throw new Error(`hammingDistance64 expects two 16-hex-character digests (got "${hexA}", "${hexB}").`);
  }
  let xor = BigInt(`0x${cleanA}`) ^ BigInt(`0x${cleanB}`);
  let bits = 0;
  while (xor > 0n) {
    xor &= xor - 1n;
    bits += 1;
  }
  return bits;
}

export function detectEmbeddedMediaMetadata(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const asciiProbe = buf.subarray(0, Math.min(buf.length, 65_536)).toString('latin1');
  const markers = [];
  if (asciiProbe.includes('Exif\0\0')) markers.push('EXIF_HEADER');
  if (asciiProbe.includes('http://ns.adobe.com/xap/1.0/')) markers.push('XMP_PACKET');
  if (asciiProbe.includes('GPSInfo') || asciiProbe.includes('GPSLatitude')) markers.push('GPS_COORDINATES');
  if (asciiProbe.includes('tEXtSoftware') || asciiProbe.includes('iTXt')) markers.push('PNG_TEXT_CHUNK');
  return { hasMetadata: markers.length > 0, markers };
}

/**
 * Single-use Nonce Replay Ledger for Boundary `B7` (`B7NonceLedger`).
 * Rejects duplicate replay of any previously committed stage nonce.
 */
export class B7NonceLedger {
  constructor({ maxEntries = 10_000 } = {}) {
    this.maxEntries = maxEntries;
    this._consumed = new Map(); // nonce -> consumedAtMs
  }

  hasConsumed(nonce) {
    return this._consumed.has(String(nonce));
  }

  consume(nonce, nowMs = Date.now()) {
    const key = String(nonce);
    if (this._consumed.has(key)) {
      return { ok: false, code: 'B7_WITNESS_REPLAY_DETECTED', consumedAtMs: this._consumed.get(key) };
    }
    this._consumed.set(key, nowMs);
    while (this._consumed.size > this.maxEntries) {
      const oldestKey = this._consumed.keys().next().value;
      this._consumed.delete(oldestKey);
    }
    return { ok: true };
  }
}

export class MediaArena {
  constructor() {
    this._blobs = new Map();
  }

  get size() {
    return this._blobs.size;
  }

  has(mediaSha256) {
    return this._blobs.has(mediaSha256);
  }

  getRef(mediaSha256) {
    return this._blobs.get(mediaSha256)?.ref || null;
  }

  putRasterRgba8({
    rgbaBytes,
    widthPx,
    heightPx,
    dprMilli = 1_000,
    colorSpace = 'srgb',
    sourceOrigin = 'workspace-local',
    proceduralFixtureSeed = null,
    rawContainerBytesForMetadataScan = null,
  }) {
    const expectedLen = widthPx * heightPx * 4;
    const raw = rgbaBytes instanceof Uint8Array ? rgbaBytes : new Uint8Array(rgbaBytes);
    if (raw.length !== expectedLen) {
      throw new RangeError(`RGBA8 buffer byte length (${raw.length}) !== width*height*4 (${expectedLen}).`);
    }
    const copy = new Uint8Array(raw.length);
    copy.set(raw);
    const payloadSha256 = createHash('sha256').update(copy).digest('hex');
    const metaScan = rawContainerBytesForMetadataScan
      ? detectEmbeddedMediaMetadata(rawContainerBytesForMetadataScan)
      : { hasMetadata: false, markers: [] };
    const refCore = {
      schema: MEDIA_REF_SCHEMA,
      modality: 'raster_rgba8',
      payloadSha256,
      byteLength: copy.length,
      widthPx,
      heightPx,
      dprMilli,
      colorSpace: String(colorSpace).toLowerCase(),
      sourceOrigin,
      proceduralFixtureSeed: proceduralFixtureSeed ?? null,
      hasEmbeddedMetadata: metaScan.hasMetadata,
      metadataMarkers: metaScan.markers,
    };
    const mediaSha256 = sha256Hex(canonicalJson(refCore));
    const ref = Object.freeze({ ...refCore, mediaSha256 });
    this._blobs.set(mediaSha256, { ref, bytes: copy });
    return ref;
  }

  computeRegionStats(mediaSha256, { xPx = 0, yPx = 0, widthPx = null, heightPx = null } = {}) {
    const entry = this._blobs.get(mediaSha256);
    if (!entry || entry.ref.modality !== 'raster_rgba8') {
      throw new Error(`MediaArena: raster_rgba8 entry "${mediaSha256}" not found.`);
    }
    const { ref, bytes } = entry;
    const rx = Math.max(0, Math.trunc(xPx));
    const ry = Math.max(0, Math.trunc(yPx));
    const rw = widthPx === null ? ref.widthPx - rx : Math.trunc(widthPx);
    const rh = heightPx === null ? ref.heightPx - ry : Math.trunc(heightPx);

    if (rw <= 0 || rh <= 0 || rx + rw > ref.widthPx || ry + rh > ref.heightPx) {
      return {
        ok: false,
        code: 'MEDIA_REGION_OUT_OF_BOUNDS',
        reason: `Requested region [${rx}, ${ry}, ${rw}, ${rh}] exceeds frame ${ref.widthPx}x${ref.heightPx}.`,
      };
    }

    let minLumaU1e6 = 1_000_000;
    let maxLumaU1e6 = 0;
    let sumLuma = 0n;
    const pixelCount = rw * rh;
    const lumaBins = new Int32Array(16);
    const patchHash = createHash('sha256');

    for (let y = ry; y < ry + rh; y += 1) {
      const rowOffset = y * ref.widthPx * 4;
      patchHash.update(bytes.subarray(rowOffset + rx * 4, rowOffset + (rx + rw) * 4));
      for (let x = rx; x < rx + rw; x += 1) {
        const idx = rowOffset + x * 4;
        const lum = computeRelativeLuminanceU1e6(bytes[idx], bytes[idx + 1], bytes[idx + 2]);
        if (lum < minLumaU1e6) minLumaU1e6 = lum;
        if (lum > maxLumaU1e6) maxLumaU1e6 = lum;
        sumLuma += BigInt(lum);
        const bin = Math.min(15, Math.trunc((lum * 16) / 1_000_001));
        lumaBins[bin] += 1;
      }
    }

    const patchPixelSha256 = patchHash.digest('hex');
    const lumaHistogramDigest = sha256Hex(canonicalJson(Array.from(lumaBins)));
    const meanLumaU1e6 = Number(sumLuma / BigInt(pixelCount));
    const lumaSpreadU1e6 = maxLumaU1e6 - minLumaU1e6;
    const peakContrastMilli = computeWcagContrastMilli(maxLumaU1e6, minLumaU1e6);

    const grid = new Int32Array(9 * 8);
    for (let gy = 0; gy < 8; gy += 1) {
      const y0 = ry + Math.trunc((gy * rh) / 8);
      const y1 = Math.max(y0 + 1, ry + Math.trunc(((gy + 1) * rh) / 8));
      for (let gx = 0; gx < 9; gx += 1) {
        const x0 = rx + Math.trunc((gx * rw) / 9);
        const x1 = Math.max(x0 + 1, rx + Math.trunc(((gx + 1) * rw) / 9));
        let cellSum = 0n;
        let cellCount = 0n;
        for (let py = y0; py < y1; py += 1) {
          const ro = py * ref.widthPx * 4;
          for (let px = x0; px < x1; px += 1) {
            const pIdx = ro + px * 4;
            cellSum += BigInt(computeRelativeLuminanceU1e6(bytes[pIdx], bytes[pIdx + 1], bytes[pIdx + 2]));
            cellCount += 1n;
          }
        }
        grid[gy * 9 + gx] = Number(cellSum / cellCount);
      }
    }

    let hashBits = 0n;
    for (let gy = 0; gy < 8; gy += 1) {
      for (let gx = 0; gx < 8; gx += 1) {
        hashBits = (hashBits << 1n) | (grid[gy * 9 + gx] > grid[gy * 9 + gx + 1] ? 1n : 0n);
      }
    }

    return {
      ok: true,
      region: { xPx: rx, yPx: ry, widthPx: rw, heightPx: rh },
      pixelCount,
      minLumaU1e6,
      maxLumaU1e6,
      meanLumaU1e6,
      lumaSpreadU1e6,
      peakContrastMilli,
      isVisuallyBlank: lumaSpreadU1e6 < 5_000,
      dHash64Hex: hashBits.toString(16).padStart(16, '0'),
      patchPixelSha256,
      lumaHistogramDigest,
    };
  }
}

export function renderSyntheticUiFrame({
  widthPx = 400,
  heightPx = 300,
  dprMilli = 1_000,
  bgRgb = [248, 250, 252],
  rects = [],
} = {}) {
  const buf = new Uint8Array(widthPx * heightPx * 4);
  for (let i = 0; i < widthPx * heightPx; i += 1) {
    buf[i * 4] = bgRgb[0];
    buf[i * 4 + 1] = bgRgb[1];
    buf[i * 4 + 2] = bgRgb[2];
    buf[i * 4 + 3] = 255;
  }
  for (const r of rects) {
    const x0 = Math.max(0, Math.trunc(r.xPx));
    const y0 = Math.max(0, Math.trunc(r.yPx));
    const x1 = Math.min(widthPx, x0 + Math.trunc(r.widthPx));
    const y1 = Math.min(heightPx, y0 + Math.trunc(r.heightPx));
    const fill = r.fillRgb || [30, 64, 175];
    const altFill = r.glyphRgb || [255, 255, 255];
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const idx = (y * widthPx + x) * 4;
        const isBorder = r.borderRgb && (x === x0 || x === x1 - 1 || y === y0 || y === y1 - 1);
        const inLabelBand =
          r.hasGlyphBand !== false &&
          y >= y0 + Math.trunc((y1 - y0) * 0.35) &&
          y < y0 + Math.trunc((y1 - y0) * 0.65) &&
          x >= x0 + Math.trunc((x1 - x0) * 0.2) &&
          x < x0 + Math.trunc((x1 - x0) * 0.8) &&
          (x + y) % 3 === 0;
        const color = isBorder ? r.borderRgb : inLabelBand ? altFill : fill;
        buf[idx] = color[0];
        buf[idx + 1] = color[1];
        buf[idx + 2] = color[2];
        buf[idx + 3] = 255;
      }
    }
  }
  return { rgbaBytes: buf, widthPx, heightPx, dprMilli };
}

export function createUiDualSensorExtractor({
  extractorId,
  version = '1.0.0',
  minLumaSpreadU1e6 = 25_000,
  minContrastMilli = 3_000,
  minTapTargetCssPx = 24,
  maxReferenceDHashHamming = null,
} = {}) {
  if (!extractorId) throw new Error('createUiDualSensorExtractor requires `extractorId`.');
  return Object.freeze({
    kind: 'EXO_PERCEPTUAL_EXTRACTOR',
    extractorId,
    version,
    assuranceTier: 'VERIFIED_DUAL_SENSOR_PERCEPTUAL',
    extract({ mediaArena, mediaSha256, domControlSnapshot, referencePatchDHash64 = null }) {
      const ref = mediaArena?.getRef(mediaSha256);
      if (!ref || ref.modality !== 'raster_rgba8') {
        return { ok: false, code: 'MISSING_RASTER_FRAME', reason: `MediaArena raster frame "${mediaSha256}" unavailable.` };
      }
      if (!domControlSnapshot || domControlSnapshot.visible !== true || domControlSnapshot.exposed !== true) {
        return { ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode: 'DOM_ELEMENT_HIDDEN_OR_OCCLUDED', reason: 'DOM control hidden or occluded.' };
      }
      const box = domControlSnapshot.cssBox;
      if (!box || box.widthCssPx < minTapTargetCssPx || box.heightCssPx < minTapTargetCssPx) {
        return { ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode: 'SUB_MINIMUM_TAP_TARGET', reason: 'Control below minimum tap target size.' };
      }
      const dprMilli = ref.dprMilli;
      const devX = Math.trunc((Math.round(box.xCssPx * 1000) * dprMilli) / 1_000_000);
      const devY = Math.trunc((Math.round(box.yCssPx * 1000) * dprMilli) / 1_000_000);
      const devW = Math.trunc((Math.round(box.widthCssPx * 1000) * dprMilli) / 1_000_000);
      const devH = Math.trunc((Math.round(box.heightCssPx * 1000) * dprMilli) / 1_000_000);
      const regionStats = mediaArena.computeRegionStats(mediaSha256, { xPx: devX, yPx: devY, widthPx: devW, heightPx: devH });
      if (!regionStats.ok) {
        return { ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode: regionStats.code, reason: regionStats.reason };
      }
      if (regionStats.isVisuallyBlank || regionStats.lumaSpreadU1e6 < minLumaSpreadU1e6) {
        return { ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode: 'RASTER_REGION_VISUALLY_BLANK', reason: 'Framebuffer region is visually blank.', regionStats };
      }
      if (regionStats.peakContrastMilli < minContrastMilli) {
        return { ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode: 'INSUFFICIENT_RENDERED_CONTRAST', reason: 'Rendered contrast below threshold.', regionStats };
      }
      if (referencePatchDHash64 !== null && maxReferenceDHashHamming !== null) {
        const dist = hammingDistance64(regionStats.dHash64Hex, referencePatchDHash64);
        if (dist > maxReferenceDHashHamming) {
          return { ok: false, code: 'SENSOR_DISAGREEMENT_HALT', subcode: 'VISUAL_OCCLUSION_OR_APPEARANCE_DRIFT', reason: 'Visual appearance drifted.', hammingDistance: dist };
        }
      }
      return {
        ok: true,
        assuranceTier: 'VERIFIED_DUAL_SENSOR_PERCEPTUAL',
        llmTokensUsed: 0,
        untrustedExternalSignal: Boolean(domControlSnapshot.isExternalUntrustedOrigin),
        observation: {
          selector: String(domControlSnapshot.selector),
          cssXMilli: Math.round(box.xCssPx * 1000),
          cssYMilli: Math.round(box.yCssPx * 1000),
          cssWidthMilli: Math.round(box.widthCssPx * 1000),
          cssHeightMilli: Math.round(box.heightCssPx * 1000),
          centerCssXMilli: Math.round((box.xCssPx + box.widthCssPx / 2) * 1000),
          centerCssYMilli: Math.round((box.yCssPx + box.heightCssPx / 2) * 1000),
          dprMilli,
          deviceXMilli: devX * 1000,
          deviceYMilli: devY * 1000,
          deviceWidthMilli: devW * 1000,
          deviceHeightMilli: devH * 1000,
          peakContrastMilli: regionStats.peakContrastMilli,
          lumaSpreadU1e6: regionStats.lumaSpreadU1e6,
          patchDHash64Hex: regionStats.dHash64Hex,
          patchPixelSha256: regionStats.patchPixelSha256,
          lumaHistogramDigest: regionStats.lumaHistogramDigest,
          domAnchorDigest: sha256Hex(
            canonicalJson({
              selector: domControlSnapshot.selector,
              tag: domControlSnapshot.tag || 'button',
              role: domControlSnapshot.role || 'button',
              hint: domControlSnapshot.hint || null,
            }),
          ),
        },
      };
    },
  });
}

function parseOriginAndHost(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return { ok: true, origin: u.origin, host: u.hostname.toLowerCase(), href: u.href };
  } catch {
    return { ok: false, origin: '', host: '', href: '' };
  }
}

function hostMatchesProtectedSet(rawUrl) {
  const parsed = parseOriginAndHost(rawUrl);
  if (!parsed.ok) return 'INVALID_ORIGIN_URL';
  for (const p of PROTECTED_MULTIMODAL_ORIGINS) {
    if (parsed.host === p || parsed.host.endsWith(`.${p}`)) return p;
  }
  return null;
}

/**
 * Hardened Boundary `B7` (`islx.b7.visual-actuation-stage/v2`):
 * Binds staged UI actuation to intended action, origin, frame, document lifecycle, control identity,
 * exact coordinates, DPR, viewport/scroll, CSS transform, event-handler digest, hit-test top element,
 * authority scope, single-use nonce, expiration, exact pixel hash + luminance histogram + `dHash64`.
 */
export function stageMultimodalUiActuation({
  snapshotId,
  pageUrl,
  actionKind = 'click',
  intendedActionDigest = null,
  authorityScope = 'ui:click:read-safe',
  frameId = 'main-frame',
  frameOrigin = null,
  isCrossOriginFrame = false,
  documentLifecycleId = 'doc-v1',
  navigationSeq = 1,
  targetSelector,
  controlIdentityDigest = null,
  targetBoxDevicePx,
  clickCoordinatesDevicePx = null,
  dprMilli = null,
  viewportState = null, // { scrollX, scrollY, viewportWidth, viewportHeight }
  domAnchorDigest,
  domStructuralDigest = null,
  eventHandlerDigest = null,
  computedTransformDigest = null,
  hitTestTopElementMatchesTarget = true,
  mediaArena,
  stagedMediaSha256,
  actionDerivedFromUntrustedSignal = false,
  ownerApprovedExplicitly = false,
  maxCommitHammingBits = 4,
  requireExactPixelMatch = false,
  nonce = null,
  nowMs = Date.now(),
  ttlMs = 5_000,
  hostKeys = null,
} = {}) {
  const protectedMatch = hostMatchesProtectedSet(pageUrl);
  if (protectedMatch) {
    return { ok: false, code: 'PROTECTED_ORIGIN_ACTUATION_REFUSED', reason: `Protected origin "${protectedMatch}" refused.` };
  }

  const parsedTop = parseOriginAndHost(pageUrl);
  const resolvedFrameOrigin = frameOrigin || parsedTop.origin;
  if (isCrossOriginFrame || (resolvedFrameOrigin && parsedTop.origin && resolvedFrameOrigin !== parsedTop.origin)) {
    return {
      ok: false,
      code: 'B7_CROSS_ORIGIN_FRAME_REFUSED',
      reason: `Cross-origin frame "${resolvedFrameOrigin}" inside top origin "${parsedTop.origin}" is refused fail-closed.`,
    };
  }

  if (actionDerivedFromUntrustedSignal && !ownerApprovedExplicitly) {
    return { ok: false, code: 'VISUAL_PROMPT_INJECTION_QUARANTINED', reason: 'Untrusted visual signal actuation quarantined.' };
  }

  if (hitTestTopElementMatchesTarget !== true) {
    return {
      ok: false,
      code: 'B7_TRANSPARENT_OVERLAY_INTERCEPTED',
      reason: 'Hit-testing (`elementFromPoint`) indicates a transparent or occluding overlay intercepts the target control.',
    };
  }

  const ref = mediaArena?.getRef(stagedMediaSha256);
  const stats = mediaArena?.computeRegionStats(stagedMediaSha256, targetBoxDevicePx);
  if (!ref || !stats?.ok) {
    return { ok: false, code: 'STAGED_VISUAL_WITNESS_UNAVAILABLE', reason: stats?.reason || 'Visual witness unavailable.' };
  }
  if (stats.isVisuallyBlank) {
    return { ok: false, code: 'STAGED_TARGET_VISUALLY_BLANK', reason: 'Target region is visually blank.' };
  }

  const resolvedDpr = dprMilli ?? ref.dprMilli ?? 1_000;
  const resolvedClickCoords = clickCoordinatesDevicePx || {
    xPx: Math.trunc(targetBoxDevicePx.xPx + targetBoxDevicePx.widthPx / 2),
    yPx: Math.trunc(targetBoxDevicePx.yPx + targetBoxDevicePx.heightPx / 2),
  };
  const resolvedActionDigest =
    intendedActionDigest ||
    sha256Hex(canonicalJson({ actionKind, targetSelector, pageOrigin: parsedTop.origin, authorityScope }));

  const keys = hostKeys || generateEd25519ActorKeys('islx-b7-witness-host');
  const stageNonce = nonce ? String(nonce) : randomBytes(16).toString('hex');
  const issuedAtMs = Math.trunc(nowMs);
  const expiresAtMs = issuedAtMs + Math.max(1, Math.trunc(ttlMs));

  const payload = {
    schema: VISUAL_WITNESS_STAGE_SCHEMA,
    snapshotId: String(snapshotId),
    nonce: stageNonce,
    issuedAtMs,
    expiresAtMs,
    pageOrigin: parsedTop.origin,
    pageUrl: String(pageUrl),
    frameId: String(frameId),
    frameOrigin: String(resolvedFrameOrigin),
    documentLifecycleId: String(documentLifecycleId),
    navigationSeq: Math.trunc(navigationSeq),
    actionKind: String(actionKind),
    intendedActionDigest: String(resolvedActionDigest),
    authorityScope: String(authorityScope),
    targetSelector: String(targetSelector),
    controlIdentityDigest: controlIdentityDigest ? String(controlIdentityDigest) : String(domAnchorDigest),
    targetBoxDevicePx: {
      xPx: Math.trunc(targetBoxDevicePx.xPx),
      yPx: Math.trunc(targetBoxDevicePx.yPx),
      widthPx: Math.trunc(targetBoxDevicePx.widthPx),
      heightPx: Math.trunc(targetBoxDevicePx.heightPx),
    },
    clickCoordinatesDevicePx: {
      xPx: Math.trunc(resolvedClickCoords.xPx),
      yPx: Math.trunc(resolvedClickCoords.yPx),
    },
    dprMilli: Math.trunc(resolvedDpr),
    viewportState: viewportState
      ? {
          scrollX: Math.trunc(viewportState.scrollX ?? 0),
          scrollY: Math.trunc(viewportState.scrollY ?? 0),
          viewportWidth: Math.trunc(viewportState.viewportWidth ?? ref.widthPx),
          viewportHeight: Math.trunc(viewportState.viewportHeight ?? ref.heightPx),
        }
      : null,
    domAnchorDigest: String(domAnchorDigest),
    domStructuralDigest: domStructuralDigest ? String(domStructuralDigest) : null,
    eventHandlerDigest: eventHandlerDigest ? String(eventHandlerDigest) : null,
    computedTransformDigest: computedTransformDigest ? String(computedTransformDigest) : null,
    // Explicitly NOT cryptographic visual equivalence proof: combined heuristic + exact pixel/histogram witnesses
    expectedPatchDHash64: stats.dHash64Hex,
    expectedPatchPixelSha256: stats.patchPixelSha256,
    expectedLumaHistogramDigest: stats.lumaHistogramDigest,
    stagedMediaSha256: String(stagedMediaSha256),
    maxCommitHammingBits: Math.trunc(maxCommitHammingBits),
    requireExactPixelMatch: Boolean(requireExactPixelMatch),
  };

  const stageHash = sha256Hex(canonicalJson(payload));
  const signature = signDomainDigest(VISUAL_WITNESS_DOMAIN, stageHash, keys.privateKeyPem, keys.publicKeyPem);
  return {
    ok: true,
    stageTicket: Object.freeze({ payload, stageHash, hostPublicKeyPem: keys.publicKeyPem, signature }),
  };
}

/**
 * Hardened Boundary `B7` Commit Gate (`commitWitnessBoundUiActuation`).
 * Evaluates all 15 Workstream A adversarial invariants fail-closed before executing `actuateFn`.
 */
export function commitWitnessBoundUiActuation({
  stageTicket,
  livePageUrl,
  liveFrameId = null,
  liveFrameOrigin = null,
  liveIsCrossOriginFrame = false,
  liveDocumentLifecycleId = null,
  liveNavigationSeq = null,
  requestedActionKind = null,
  requestedActionDigest = null,
  grantedAuthorityScopes = null, // optional string[]
  liveControlIdentityDigest = null,
  liveDomAnchorDigest,
  liveDomStructuralDigest = null,
  liveEventHandlerDigest = null,
  liveComputedTransformDigest = null,
  liveHitTestTopElementMatchesTarget = true,
  liveViewportState = null,
  liveDprMilli = null,
  mediaArena,
  liveMediaSha256,
  nonceLedger = null,
  nowMs = Date.now(),
  actuateFn = null,
} = {}) {
  if (!stageTicket?.payload || stageTicket.payload.schema !== VISUAL_WITNESS_STAGE_SCHEMA) {
    return { ok: false, code: 'MALFORMED_B7_STAGE_TICKET', reason: 'Malformed B7 stage ticket.' };
  }
  if (sha256Hex(canonicalJson(stageTicket.payload)) !== stageTicket.stageHash) {
    return { ok: false, code: 'B7_TICKET_HASH_TAMPERED', reason: 'B7 ticket SHA-256 mismatch.' };
  }
  if (!verifyDomainDigest(VISUAL_WITNESS_DOMAIN, stageTicket.stageHash, stageTicket.signature, stageTicket.hostPublicKeyPem)) {
    return { ok: false, code: 'B7_TICKET_SIGNATURE_INVALID', reason: 'B7 ticket signature invalid.' };
  }

  const p = stageTicket.payload;

  // 1. Expiration check (strict >= fails closed at exact expiry instant)
  if (Math.trunc(nowMs) >= p.expiresAtMs) {
    return {
      ok: false,
      code: 'B7_WITNESS_EXPIRED',
      reason: `Visual witness expired at ${p.expiresAtMs} (live nowMs=${Math.trunc(nowMs)}).`,
    };
  }

  // 2. Replay protection via single-use nonce ledger
  if (nonceLedger && nonceLedger.hasConsumed(p.nonce)) {
    return {
      ok: false,
      code: 'B7_WITNESS_REPLAY_DETECTED',
      reason: `Visual witness nonce "${p.nonce}" has already been consumed.`,
    };
  }

  // 3. Unauthorized action substitution & authority scope check
  if (requestedActionKind !== null && String(requestedActionKind) !== p.actionKind) {
    return {
      ok: false,
      code: 'B7_UNAUTHORIZED_ACTION_SUBSTITUTION',
      reason: `Requested actionKind "${requestedActionKind}" does not match staged "${p.actionKind}".`,
    };
  }
  if (requestedActionDigest !== null && String(requestedActionDigest) !== p.intendedActionDigest) {
    return {
      ok: false,
      code: 'B7_UNAUTHORIZED_ACTION_SUBSTITUTION',
      reason: 'Requested action payload digest does not match staged intendedActionDigest.',
    };
  }
  if (Array.isArray(grantedAuthorityScopes) && !grantedAuthorityScopes.includes(p.authorityScope)) {
    return {
      ok: false,
      code: 'B7_AUTHORITY_SCOPE_DENIED',
      reason: `Caller authority scopes do not include required scope "${p.authorityScope}".`,
    };
  }

  // 4. Origin, navigation & frame checks
  const liveParsed = parseOriginAndHost(livePageUrl);
  if (!liveParsed.ok || liveParsed.origin !== p.pageOrigin || String(livePageUrl) !== p.pageUrl) {
    return {
      ok: false,
      code: 'B7_ORIGIN_OR_NAVIGATION_DRIFT',
      subcode: 'PAGE_URL_OR_ORIGIN_CHANGED',
      reason: `Page origin/URL changed between stage ("${p.pageUrl}") and commit ("${livePageUrl}").`,
    };
  }
  if (liveIsCrossOriginFrame || (liveFrameOrigin !== null && String(liveFrameOrigin) !== p.frameOrigin)) {
    return {
      ok: false,
      code: 'B7_CROSS_ORIGIN_FRAME_REFUSED',
      reason: 'Cross-origin frame mismatch detected at commit.',
    };
  }
  if (liveFrameId !== null && String(liveFrameId) !== p.frameId) {
    return {
      ok: false,
      code: 'B7_FRAME_CONTEXT_DRIFT',
      reason: `Frame ID changed from "${p.frameId}" to "${liveFrameId}".`,
    };
  }
  if (liveDocumentLifecycleId !== null && String(liveDocumentLifecycleId) !== p.documentLifecycleId) {
    return {
      ok: false,
      code: 'B7_DOCUMENT_LIFECYCLE_RACE_DETECTED',
      reason: `Document lifecycle changed from "${p.documentLifecycleId}" to "${liveDocumentLifecycleId}".`,
    };
  }
  if (liveNavigationSeq !== null && Math.trunc(liveNavigationSeq) !== p.navigationSeq) {
    return {
      ok: false,
      code: 'B7_DOCUMENT_LIFECYCLE_RACE_DETECTED',
      reason: `Navigation sequence changed from ${p.navigationSeq} to ${liveNavigationSeq}.`,
    };
  }

  // 5. Transparent overlay hit-testing check
  if (liveHitTestTopElementMatchesTarget !== true) {
    return {
      ok: false,
      code: 'B7_TRANSPARENT_OVERLAY_INTERCEPTED',
      reason: 'Live hit-testing (`elementFromPoint`) intercepted by an overlaying element before commit.',
    };
  }

  // 6. Control identity, DOM structural, event handler, and CSS transform checks
  if (liveControlIdentityDigest !== null && String(liveControlIdentityDigest) !== p.controlIdentityDigest) {
    return {
      ok: false,
      code: 'B7_CONTROL_IDENTITY_MISMATCH',
      reason: 'Semantically different control identity detected at target coordinates.',
    };
  }
  if (String(liveDomAnchorDigest) !== p.domAnchorDigest) {
    return {
      ok: false,
      code: 'VISUAL_WITNESS_DRIFT_REFUSED',
      subcode: 'DOM_ANCHOR_MUTATED_BEFORE_COMMIT',
      reason: 'DOM anchor mutated before commit.',
    };
  }
  if (
    p.domStructuralDigest !== null &&
    liveDomStructuralDigest !== null &&
    String(liveDomStructuralDigest) !== p.domStructuralDigest
  ) {
    return {
      ok: false,
      code: 'B7_DOM_MUTATION_WITHOUT_VISUAL_CHANGE',
      reason: 'Underlying DOM structure/attributes mutated despite unchanged pixels.',
    };
  }
  if (
    p.eventHandlerDigest !== null &&
    liveEventHandlerDigest !== null &&
    String(liveEventHandlerDigest) !== p.eventHandlerDigest
  ) {
    return {
      ok: false,
      code: 'B7_EVENT_HANDLER_MUTATED',
      reason: 'Target control event handler digest changed between stage and commit.',
    };
  }
  if (
    p.computedTransformDigest !== null &&
    liveComputedTransformDigest !== null &&
    String(liveComputedTransformDigest) !== p.computedTransformDigest
  ) {
    return {
      ok: false,
      code: 'B7_CSS_TRANSFORM_DRIFT',
      reason: 'CSS transform, opacity, or stacking context changed between stage and commit.',
    };
  }

  // 7. DPR & Scroll/Viewport checks
  const liveRef = mediaArena?.getRef(liveMediaSha256);
  const effectiveLiveDpr = liveDprMilli ?? liveRef?.dprMilli ?? p.dprMilli;
  if (Math.trunc(effectiveLiveDpr) !== p.dprMilli) {
    return {
      ok: false,
      code: 'B7_DPR_DRIFT_REFUSED',
      reason: `Display DPR changed from ${p.dprMilli} to ${effectiveLiveDpr} between stage and commit.`,
    };
  }
  if (p.viewportState && liveViewportState) {
    if (
      Math.trunc(liveViewportState.scrollX ?? 0) !== p.viewportState.scrollX ||
      Math.trunc(liveViewportState.scrollY ?? 0) !== p.viewportState.scrollY ||
      Math.trunc(liveViewportState.viewportWidth ?? 0) !== p.viewportState.viewportWidth ||
      Math.trunc(liveViewportState.viewportHeight ?? 0) !== p.viewportState.viewportHeight
    ) {
      return {
        ok: false,
        code: 'B7_SCROLL_OR_VIEWPORT_DRIFT',
        reason: 'Scroll offset or viewport dimensions changed between stage and commit.',
      };
    }
  }

  // 8. Multi-feature visual verification: dHash64 + luminance histogram + optional exact pixel SHA-256
  const liveStats = mediaArena?.computeRegionStats(liveMediaSha256, p.targetBoxDevicePx);
  if (!liveStats?.ok) {
    return {
      ok: false,
      code: 'VISUAL_WITNESS_DRIFT_REFUSED',
      subcode: 'LIVE_REGION_UNAVAILABLE',
      reason: 'Live MediaArena region unavailable at commit.',
    };
  }

  const dist = hammingDistance64(liveStats.dHash64Hex, p.expectedPatchDHash64);
  if (dist > p.maxCommitHammingBits) {
    return {
      ok: false,
      code: 'VISUAL_WITNESS_DRIFT_REFUSED',
      subcode: 'PERCEPTUAL_TOCTOU_CLICKJACKING_DETECTED',
      hammingDistance: dist,
      reason: `Target patch perceptual dHash64 drifted by ${dist} bits (max ${p.maxCommitHammingBits}) — possible delayed/clickjacking overlay.`,
    };
  }

  // Defeat perceptual hash collisions: if dHash64 matched (or was close) but exact pixel/histogram diverged
  if (p.requireExactPixelMatch && liveStats.patchPixelSha256 !== p.expectedPatchPixelSha256) {
    return {
      ok: false,
      code: 'B7_PERCEPTUAL_HASH_COLLISION_OR_PIXEL_DRIFT',
      hammingDistance: dist,
      reason: 'dHash64 remained within threshold, but cryptographic patchPixelSha256 diverged (possible perceptual hash collision or subtle overlay).',
    };
  }
  if (!p.requireExactPixelMatch && dist === 0 && liveStats.lumaHistogramDigest !== p.expectedLumaHistogramDigest) {
    return {
      ok: false,
      code: 'B7_PERCEPTUAL_HASH_COLLISION_OR_PIXEL_DRIFT',
      hammingDistance: dist,
      reason: 'dHash64 matched identically (0 bits) while 16-bin luminance histogram diverged (perceptual hash collision detected).',
    };
  }

  // Consume nonce atomically right before actuation
  if (nonceLedger) {
    const consumeRes = nonceLedger.consume(p.nonce, Math.trunc(nowMs));
    if (!consumeRes.ok) return consumeRes;
  }

  return {
    ok: true,
    code: 'B7_WITNESS_COMMIT_VERIFIED',
    hammingDistance: dist,
    exactPixelMatch: liveStats.patchPixelSha256 === p.expectedPatchPixelSha256,
    stageHash: stageTicket.stageHash,
    nonce: p.nonce,
    actuationResult: typeof actuateFn === 'function' ? actuateFn(p) : { executed: true },
  };
}
