/**
 * Pillar M3: `PerceptualSliceSentinel` (v2), Boundary `B7` Visual TOCTOU & Prompt-Injection Gate,
 * & Boundary `B8` Multimodal Publication Hygiene (`packages/compounding-multimodal/src/perceptual-sentinel-and-boundaries.mjs`).
 *
 * Extends SkimpCode's `SliceSentinel`, `B1–B6` authority boundaries, and `TieredPublicationPipeline`
 * to multimodal execution without weakening fail-closed guarantees:
 *
 *   1. **`PerceptualSliceSentinel` (`islx.multimodal.perceptual-slice/v1`)**:
 *      Pins fine-grained watched CSS custom properties (`--color-*`, `--space-*`), font-metric digests,
 *      allowed DPR envelopes (`[minDprMilli, maxDprMilli]`), color-space pins, audio sample-rate pins,
 *      and Tier-3 transducer weight digests (`weightsSha256` + `calibrationThresholdMilli`).
 *      Unrelated CSS rules or comments leave the slice intact; shifting a watched design token, DPR
 *      envelope, or model weight fails closed (`PERCEPTUAL_SLICE_DRIFTED`).
 *
 *   2. **Boundary `B7` (Perceptual Pre-Commit Witness & Untrusted Signal Quarantine)**:
 *      Upgrades `electron/workspace-browser-evidence.ts` snapshot anchoring:
 *        - Refuses protected payment/IdP origins (`PROTECTED_PAYMENT_HOSTS`, `PROTECTED_IDP_HOSTS`).
 *        - Quarantines any actuation whose target/action parameters derived from an unverified or
 *          external perceptual signal (`VISUAL_PROMPT_INJECTION_QUARANTINED`).
 *        - Binds staged UI clicks/inputs to `(snapshotId, pageOrigin, targetBoxDevicePx, expectedPatchDHash64,
 *          expectedDomAnchorDigest)` and re-verifies the live `MediaArena` patch immediately before commit,
 *          blocking modal clickjacking / TOCTOU overlays (`VISUAL_WITNESS_DRIFT_REFUSED`).
 *
 *   3. **Boundary `B8` (Multimodal PII, Biometric & EXIF Publication Sanitization)**:
 *      Extends `TieredPublicationPipeline` (`WORKSPACE_LOCAL -> ORG_PRIVATE -> PUBLIC_COMMONS`):
 *        - Rejects raw user captures (screenshots/audio without `proceduralFixtureSeed`), EXIF/GPS/XMP
 *          metadata markers, voiceprint reference clips (`isVoiceReference`), and embedded data-URI
 *          media payloads (`data:image/*`, `data:audio/*`, `data:video/*`).
 *        - Enforces separate publication approver identity (`approverKey !== captureKey`).
 */

import {
  canonicalJson,
  sha256Hex,
} from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import {
  VISIBILITY_TIERS,
  scanCapabilityForPublicationBoundary,
} from '../../compounding-capital/src/publication-pipeline.mjs';
import {
  B7NonceLedger,
  PROTECTED_MULTIMODAL_ORIGINS,
  VISUAL_WITNESS_DOMAIN,
  VISUAL_WITNESS_STAGE_SCHEMA,
  commitWitnessBoundUiActuation,
  stageMultimodalUiActuation,
} from './browser-witness-runtime.mjs';
import { detectEmbeddedMediaMetadata } from './media-arena-and-types.mjs';

export {
  B7NonceLedger,
  PROTECTED_MULTIMODAL_ORIGINS,
  VISUAL_WITNESS_DOMAIN,
  VISUAL_WITNESS_STAGE_SCHEMA,
  commitWitnessBoundUiActuation,
  stageMultimodalUiActuation,
};

export const PERCEPTUAL_SLICE_SCHEMA = 'islx.multimodal.perceptual-slice/v1';
export const MULTIMODAL_PUB_AUTH_DOMAIN = 'IslxMultimodalPublicationAuth.v1\0';

/**
 * Extracts ONLY watched CSS custom properties (`--token: value;`) from CSS text so unrelated
 * stylesheet edits or comments never trigger false invalidation.
 */
export function extractCssTokenSlice(cssText, { watchedTokens = [], watchedPrefixes = [] } = {}) {
  const src = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const declRe = /(--[a-zA-Z0-9_-]+)\s*:\s*([^;{}]+);/g;
  const exactSet = new Set(watchedTokens);
  const extracted = {};

  for (const match of src.matchAll(declRe)) {
    const name = match[1].trim();
    const val = match[2].trim().replace(/\s+/g, ' ');
    const matched =
      (exactSet.size === 0 && watchedPrefixes.length === 0) ||
      exactSet.has(name) ||
      watchedPrefixes.some((pfx) => name.startsWith(pfx));
    if (matched) {
      extracted[name] = val;
    }
  }
  const sortedKeys = Object.keys(extracted).sort();
  const normalized = {};
  for (const k of sortedKeys) normalized[k] = extracted[k];
  return {
    tokens: normalized,
    sliceHash: sha256Hex(canonicalJson(normalized)),
  };
}

/**
 * Captures a fine-grained Perceptual Dependency Slice (`islx.multimodal.perceptual-slice/v1`).
 */
export function capturePerceptualSlice({
  capId,
  cssText = '',
  watchedCssTokens = [],
  watchedCssPrefixes = [],
  fontMetricsDigest = null,
  allowedDprRangeMilli = [1_000, 2_000],
  colorSpacePin = 'srgb',
  audioSampleRatePin = null,
  domAnchorSelectors = [],
  transducerPins = {}, // { [transducerId]: { weightsSha256, preprocessorSha256, calibrationThresholdMilli } }
} = {}) {
  const cssSlice = extractCssTokenSlice(cssText, {
    watchedTokens: watchedCssTokens,
    watchedPrefixes: watchedCssPrefixes,
  });

  const normalizedTransducers = {};
  for (const id of Object.keys(transducerPins || {}).sort()) {
    const p = transducerPins[id];
    normalizedTransducers[id] = {
      weightsSha256: String(p.weightsSha256 || ''),
      preprocessorSha256: String(p.preprocessorSha256 || ''),
      calibrationThresholdMilli: Number(p.calibrationThresholdMilli ?? 0),
    };
  }

  const payload = {
    schema: PERCEPTUAL_SLICE_SCHEMA,
    capId: String(capId || 'unnamed-multimodal-cap'),
    watchedCssTokens: [...watchedCssTokens].sort(),
    watchedCssPrefixes: [...watchedCssPrefixes].sort(),
    cssTokenSliceHash: cssSlice.sliceHash,
    cssTokens: cssSlice.tokens,
    fontMetricsDigest: fontMetricsDigest ? String(fontMetricsDigest) : null,
    allowedDprRangeMilli: [
      Math.trunc(allowedDprRangeMilli[0] ?? 1_000),
      Math.trunc(allowedDprRangeMilli[1] ?? 2_000),
    ],
    colorSpacePin: String(colorSpacePin || 'srgb').toLowerCase(),
    audioSampleRatePin: audioSampleRatePin === null ? null : Math.trunc(audioSampleRatePin),
    domAnchorSelectors: [...domAnchorSelectors].sort(),
    transducerPins: normalizedTransducers,
  };

  return Object.freeze({
    ...payload,
    sliceDigest: sha256Hex(canonicalJson(payload)),
  });
}

/**
 * Evaluates a live multimodal environment against a pinned `PerceptualSlice`.
 * Fails closed on any watched token drift, out-of-envelope DPR, color-space/sample-rate mismatch,
 * missing DOM anchor, or drifted transducer weight pin—while surviving unrelated CSS/code edits.
 */
export function evaluatePerceptualSliceFreshness(pinnedSlice, liveEnv = {}) {
  const drifts = [];

  if (liveEnv.cssText !== undefined) {
    const liveCss = extractCssTokenSlice(liveEnv.cssText, {
      watchedTokens: pinnedSlice.watchedCssTokens,
      watchedPrefixes: pinnedSlice.watchedCssPrefixes,
    });
    if (liveCss.sliceHash !== pinnedSlice.cssTokenSliceHash) {
      drifts.push({
        dimension: 'DESIGN_TOKEN_SLICE',
        expected: pinnedSlice.cssTokens,
        observed: liveCss.tokens,
      });
    }
  }

  if (
    pinnedSlice.fontMetricsDigest !== null &&
    liveEnv.fontMetricsDigest !== undefined &&
    liveEnv.fontMetricsDigest !== pinnedSlice.fontMetricsDigest
  ) {
    drifts.push({
      dimension: 'FONT_METRICS_DRIFT',
      expected: pinnedSlice.fontMetricsDigest,
      observed: liveEnv.fontMetricsDigest,
    });
  }

  if (liveEnv.dprMilli !== undefined) {
    const [minDpr, maxDpr] = pinnedSlice.allowedDprRangeMilli;
    if (liveEnv.dprMilli < minDpr || liveEnv.dprMilli > maxDpr) {
      drifts.push({
        dimension: 'DPR_OUT_OF_ENVELOPE',
        expected: pinnedSlice.allowedDprRangeMilli,
        observed: liveEnv.dprMilli,
      });
    }
  }

  if (
    liveEnv.colorSpace !== undefined &&
    String(liveEnv.colorSpace).toLowerCase() !== pinnedSlice.colorSpacePin
  ) {
    drifts.push({
      dimension: 'COLOR_SPACE_DRIFT',
      expected: pinnedSlice.colorSpacePin,
      observed: String(liveEnv.colorSpace).toLowerCase(),
    });
  }

  if (
    pinnedSlice.audioSampleRatePin !== null &&
    liveEnv.audioSampleRateHz !== undefined &&
    liveEnv.audioSampleRateHz !== pinnedSlice.audioSampleRatePin
  ) {
    drifts.push({
      dimension: 'AUDIO_SAMPLE_RATE_DRIFT',
      expected: pinnedSlice.audioSampleRatePin,
      observed: liveEnv.audioSampleRateHz,
    });
  }

  if (
    pinnedSlice.domAnchorSelectors.length > 0 &&
    Array.isArray(liveEnv.presentDomSelectors)
  ) {
    const present = new Set(liveEnv.presentDomSelectors);
    const missing = pinnedSlice.domAnchorSelectors.filter((sel) => !present.has(sel));
    if (missing.length > 0) {
      drifts.push({
        dimension: 'DOM_ANCHOR_MISSING',
        missingSelectors: missing,
      });
    }
  }

  for (const [id, pin] of Object.entries(pinnedSlice.transducerPins || {})) {
    const livePin = liveEnv.transducerPins?.[id];
    if (!livePin) continue;
    if (
      livePin.weightsSha256 !== pin.weightsSha256 ||
      livePin.preprocessorSha256 !== pin.preprocessorSha256 ||
      Number(livePin.calibrationThresholdMilli) !== pin.calibrationThresholdMilli
    ) {
      drifts.push({
        dimension: 'TRANSDUCER_WEIGHT_OR_CALIBRATION_DRIFT',
        transducerId: id,
        expected: pin,
        observed: livePin,
      });
    }
  }

  if (drifts.length > 0) {
    return {
      ok: false,
      fresh: false,
      code: 'PERCEPTUAL_SLICE_DRIFTED',
      drifts,
      reason: `Perceptual slice "${pinnedSlice.capId}" invalidated by ${drifts.map((d) => d.dimension).join(', ')}.`,
    };
  }

  return {
    ok: true,
    fresh: true,
    code: 'PERCEPTUAL_SLICE_FRESH',
    sliceDigest: pinnedSlice.sliceDigest,
    drifts: [],
  };
}

/**
 * Boundary `B8` — Multimodal PII, Biometric, EXIF & Raw-Capture Publication Gate.
 *
 * Scans both the underlying capability bundle (via `scanCapabilityForPublicationBoundary`) and
 * all attached multimodal fixtures/media references before permitting promotion out of `WORKSPACE_LOCAL`.
 */
export function scanMultimodalCapabilityForPublication({
  bundle,
  attachedMediaRefs = [],
  attachedRawPayloads = [],
  targetTier = VISIBILITY_TIERS.PUBLIC_COMMONS,
  publicationApproverKeys = null,
} = {}) {
  const findings = [];

  if (bundle) {
    const baseScan = scanCapabilityForPublicationBoundary(bundle, { targetTier });
    if (!baseScan.ok) {
      for (const f of baseScan.findings || []) {
        findings.push({ source: 'CORE_PUBLICATION_BOUNDARY', ...f });
      }
    }
  }

  if (targetTier !== VISIBILITY_TIERS.WORKSPACE_LOCAL) {
    if (
      publicationApproverKeys &&
      bundle?.publisherPublicKeyPem &&
      publicationApproverKeys.publicKeyPem === bundle.publisherPublicKeyPem
    ) {
      findings.push({
        source: 'B8_APPROVAL_SEPARATION',
        code: 'SAME_KEY_SELF_APPROVAL_FORBIDDEN',
        reason: 'Multimodal publication requires an independent approver key (`approverKey !== captureKey`).',
      });
    }

    const serializedBundle = bundle ? JSON.stringify(bundle) : '';
    if (/data:(?:image|audio|video)\/[a-z0-9.+-]+;base64,/i.test(serializedBundle)) {
      findings.push({
        source: 'B8_EMBEDDED_MEDIA_PAYLOAD',
        code: 'RAW_DATA_URI_MEDIA_FORBIDDEN',
        reason: 'Embedded base64 image/audio/video data URIs are forbidden outside WORKSPACE_LOCAL.',
      });
    }
    if (/\b(?:TTS_REF_AUDIO|VOICEPRINT|FACE_EMBEDDING|SCREENSHOT_PATH)\b/i.test(serializedBundle)) {
      findings.push({
        source: 'B8_BIOMETRIC_OR_CAPTURE_REF',
        code: 'BIOMETRIC_OR_CAPTURE_REFERENCE_DETECTED',
        reason: 'Bundle references voiceprint, biometric, or raw local screenshot artifacts.',
      });
    }

    for (const ref of attachedMediaRefs) {
      if (!ref) continue;
      if (ref.hasEmbeddedMetadata || (Array.isArray(ref.metadataMarkers) && ref.metadataMarkers.length > 0)) {
        findings.push({
          source: 'B8_MEDIA_METADATA',
          code: 'EXIF_OR_GPS_METADATA_DETECTED',
          mediaSha256: ref.mediaSha256,
          markers: ref.metadataMarkers,
          reason: `Media reference "${ref.mediaSha256}" contains unstripped metadata (${(ref.metadataMarkers || []).join(', ')}).`,
        });
      }
      if (ref.isVoiceReference) {
        findings.push({
          source: 'B8_BIOMETRIC_AUDIO',
          code: 'BIOMETRIC_VOICE_REFERENCE_FORBIDDEN',
          mediaSha256: ref.mediaSha256,
          reason: 'Voice-cloning / speaker biometric reference audio is locked strictly to WORKSPACE_LOCAL.',
        });
      }
      if (targetTier === VISIBILITY_TIERS.PUBLIC_COMMONS && ref.proceduralFixtureSeed === null) {
        findings.push({
          source: 'B8_RAW_USER_CAPTURE',
          code: 'RAW_NON_PROCEDURAL_CAPTURE_FORBIDDEN_IN_PUBLIC_COMMONS',
          mediaSha256: ref.mediaSha256,
          reason:
            'PUBLIC_COMMONS fixtures must be deterministically generated from a `proceduralFixtureSeed`, never raw captured user frames or audio.',
        });
      }
    }

    for (const rawBuf of attachedRawPayloads) {
      const scan = detectEmbeddedMediaMetadata(rawBuf);
      if (scan.hasMetadata) {
        findings.push({
          source: 'B8_RAW_BUFFER_SCAN',
          code: 'EXIF_OR_GPS_METADATA_DETECTED',
          markers: scan.markers,
          reason: `Attached media payload contains unstripped metadata markers: ${scan.markers.join(', ')}.`,
        });
      }
    }
  }

  return {
    ok: findings.length === 0,
    targetTier,
    findings,
  };
}
