/**
 * Pillar M1: Content-Addressed `MediaArena` & Fixed-Point Multimodal Semantic Type Library
 * (`packages/compounding-multimodal/src/media-arena-and-types.mjs`).
 *
 * Host-side binary storage and bounded scalar inputs for integer kernels.
 *
 *   1. Exact Flick-Time Arithmetic (`1 flick = 1 / 705,600,000 s`), dividing every standard
 *      video frame rate (24, 25, 30, 48, 50, 60, 90, 120 Hz) and audio sample rate
 *      (8k, 16k, 22.05k, 24k, 32k, 44.1k, 48k, 88.2k, 96k, 192k Hz) into exact integers.
 *   2. Exact Integer IEC 61966-2-1 sRGB -> Linear Luminance LUT (`0..255 -> 0..1,000,000`) and
 *      WCAG 2.1 contrast ratio in milli-units (`[1000..21000]`), keeping photometric laws inside
 *      decidable `QF_LIA` for Dual-SMT (`Z3` + `cvc5`).
 *   3. Decentralized Multimodal Semantic Types (`createMultimodalSemanticTypes`) built atop
 *      `defineSemanticType` so unit/scale mismatches (e.g. `css_px_milli` vs `device_px_milli` on
 *      2x Retina displays, or `us` vs `flicks`) fail closed (`SEMANTIC_UNIT_MISMATCH`) unless
 *      bridged by a Dual-SMT-proven zero-import WebAssembly adapter (`compileVerifiedRetinaDprAdapter`).
 *   4. Read-only MediaArena stores RGBA8 frames and PCM16 audio outside Wasm memory.
 *      It measures rectangular regions, hashes their bytes and luminance gradients,
 *      and records common embedded metadata markers.
 */

import { createHash } from 'node:crypto';
import { canonicalJson, sha256Hex } from '../../../islx-agent-runtime/src/crypto-canon.mjs';
import {
  I64_SAFE_MAX,
  compileVerifiedSemanticAdapter,
  defineSemanticType,
} from '../../compounding-capital/src/semantic-contracts.mjs';

export const MEDIA_REF_SCHEMA = 'islx.media-ref/v1';

/**
 * 1 second = 705,600,000 flicks.
 */
export const FLICKS_PER_SECOND = 705_600_000;
export const FLICKS_PER_MILLISECOND = 705_600;

export const SUPPORTED_EXACT_FPS = new Set([24, 25, 30, 48, 50, 60, 90, 100, 120, 144, 240]);
export const SUPPORTED_EXACT_SAMPLE_RATES = new Set([
  8_000, 11_025, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000, 88_200, 96_000, 176_400, 192_000,
]);

/**
 * sRGB transfer function rounded to nearest linear-light micro-unit. Pinned entries
 * keep decoding independent of the host's floating-point power implementation.
 */
export const SRGB_TO_LINEAR_U1E6 = Object.freeze([
  0, 304, 607, 911, 1214, 1518, 1821, 2125, 2428, 2732, 3035, 3347, 3677, 4025, 4391, 4777,
  5182, 5605, 6049, 6512, 6995, 7499, 8023, 8568, 9134, 9721, 10330, 10960, 11612, 12286, 12983, 13702,
  14444, 15209, 15996, 16807, 17642, 18500, 19382, 20289, 21219, 22174, 23153, 24158, 25187, 26241, 27321, 28426,
  29557, 30713, 31896, 33105, 34340, 35601, 36889, 38204, 39546, 40915, 42311, 43735, 45186, 46665, 48172, 49707,
  51269, 52861, 54480, 56128, 57805, 59511, 61246, 63010, 64803, 66626, 68478, 70360, 72272, 74214, 76185, 78187,
  80220, 82283, 84376, 86500, 88656, 90842, 93059, 95307, 97587, 99899, 102242, 104616, 107023, 109462, 111932, 114435,
  116971, 119538, 122139, 124772, 127438, 130136, 132868, 135633, 138432, 141263, 144128, 147027, 149960, 152926, 155926, 158961,
  162029, 165132, 168269, 171441, 174647, 177888, 181164, 184475, 187821, 191202, 194618, 198069, 201556, 205079, 208637, 212231,
  215861, 219526, 223228, 226966, 230740, 234551, 238398, 242281, 246201, 250158, 254152, 258183, 262251, 266356, 270498, 274677,
  278894, 283149, 287441, 291771, 296138, 300544, 304987, 309469, 313989, 318547, 323143, 327778, 332452, 337164, 341914, 346704,
  351533, 356400, 361307, 366253, 371238, 376262, 381326, 386429, 391572, 396755, 401978, 407240, 412543, 417885, 423268, 428690,
  434154, 439657, 445201, 450786, 456411, 462077, 467784, 473531, 479320, 485150, 491021, 496933, 502886, 508881, 514918, 520996,
  527115, 533276, 539479, 545724, 552011, 558340, 564712, 571125, 577580, 584078, 590619, 597202, 603827, 610496, 617207, 623960,
  630757, 637597, 644480, 651406, 658375, 665387, 672443, 679542, 686685, 693872, 701102, 708376, 715694, 723055, 730461, 737910,
  745404, 752942, 760525, 768151, 775822, 783538, 791298, 799103, 806952, 814847, 822786, 830770, 838799, 846873, 854993, 863157,
  871367, 879622, 887923, 896269, 904661, 913099, 921582, 930111, 938686, 947307, 955973, 964686, 973445, 982251, 991102, 1000000,
]);

function inRange(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function ticksToFlicks(count, rateNumerator, rateDenominator) {
  if (!inRange(count, 0, I64_SAFE_MAX) || !inRange(rateNumerator, 1, I64_SAFE_MAX) ||
      !inRange(rateDenominator, 1, I64_SAFE_MAX)) {
    throw new RangeError('Expected nonnegative integer tick count and positive integer rate.');
  }
  const period = BigInt(FLICKS_PER_SECOND) * BigInt(rateDenominator);
  const rate = BigInt(rateNumerator);
  if (period % rate !== 0n) throw new RangeError('Tick period is not an exact integer number of flicks.');
  const duration = BigInt(count) * (period / rate);
  if (duration > BigInt(I64_SAFE_MAX)) throw new RangeError('Flick duration exceeds the semantic type bound.');
  return Number(duration);
}

/** Accepts integer fps or an exact rational frame rate such as 30000/1001. */
export function framesToFlicks(frameCount, fpsNumerator, fpsDenominator = 1) {
  return ticksToFlicks(frameCount, fpsNumerator, fpsDenominator);
}

export function audioSamplesToFlicks(sampleCount, sampleRateHz) {
  return ticksToFlicks(sampleCount, sampleRateHz, 1);
}

export function millisecondsToFlicks(ms) {
  return ticksToFlicks(ms, 1_000, 1);
}

/** Checks that ordered half-open scene intervals cover exactly [0, durationFlicks). */
export function verifyTimelinePartition(segments, durationFlicks) {
  if (!Array.isArray(segments) || !inRange(durationFlicks, 0, I64_SAFE_MAX)) {
    return { ok: false, code: 'INVALID_TIMELINE' };
  }
  let cursor = 0;
  for (const [index, segment] of segments.entries()) {
    const start = segment?.startFlicks;
    const end = segment?.endFlicks;
    if (!inRange(start, 0, I64_SAFE_MAX) || !inRange(end, 0, I64_SAFE_MAX) || start >= end) {
      return { ok: false, code: 'INVALID_SEGMENT', index };
    }
    if (start !== cursor) return { ok: false, code: start < cursor ? 'TIMELINE_OVERLAP' : 'TIMELINE_GAP', index };
    cursor = end;
  }
  return cursor === durationFlicks ? { ok: true } : { ok: false, code: 'DURATION_MISMATCH' };
}

/** Convert browser evidence on the normalized micro-unit grid without clamping or rescaling invalid input. */
export function viewportU1e6(value) {
  const scaled = Math.round(value * 1_000_000);
  if (!inRange(scaled, 0, 1_000_000) || scaled / 1_000_000 !== value) {
    throw new RangeError('Expected normalized viewport coordinate on the [0, 1] micro-unit grid.');
  }
  return scaled;
}

/**
 * Computes quantized relative luminance in [0, 1,000,000] using integer sRGB lookup values.
 */
export function computeRelativeLuminanceU1e6(r8, g8, b8) {
  if (!inRange(r8, 0, 255) || !inRange(g8, 0, 255) || !inRange(b8, 0, 255)) {
    throw new RangeError('Expected integer sRGB channels in [0, 255].');
  }
  const r = SRGB_TO_LINEAR_U1E6[r8], g = SRGB_TO_LINEAR_U1E6[g8], b = SRGB_TO_LINEAR_U1E6[b8];
  return Math.trunc((2126 * r + 7152 * g + 722 * b) / 10_000);
}

/**
 * Computes WCAG 2.1 contrast ratio scaled by `1000` (`4.5:1 -> 4500`, `21:1 -> 21000`, `1:1 -> 1000`).
 */
export function computeWcagContrastMilli(lumAU1e6, lumBU1e6) {
  if (!inRange(lumAU1e6, 0, 1_000_000) || !inRange(lumBU1e6, 0, 1_000_000)) {
    throw new RangeError('Expected integer relative luminance in [0, 1000000].');
  }
  const lighter = Math.max(lumAU1e6, lumBU1e6);
  const darker = Math.min(lumAU1e6, lumBU1e6);
  return Math.trunc(((lighter + 50_000) * 1_000) / (darker + 50_000));
}

/**
 * Computes exact 64-bit Hamming distance between two 16-hex-char `dHash64` perceptual digests.
 */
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

/**
 * Flags common EXIF, XMP, GPS, and PNG text markers. Absence never clears a capture for publication.
 */
export function detectEmbeddedMediaMetadata(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Metadata scan requires raw bytes.');
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const markers = [];
  if (buf.includes('Exif\0\0') || buf.includes('eXIf')) markers.push('EXIF_HEADER');
  if (buf.includes('http://ns.adobe.com/xap/1.0/')) markers.push('XMP_PACKET');
  if (buf.includes('GPSInfo') || buf.includes('GPSLatitude')) markers.push('GPS_COORDINATES');
  if (buf.includes('tEXt') || buf.includes('iTXt') || buf.includes('zTXt')) markers.push('PNG_TEXT_CHUNK');
  return {
    hasMetadata: markers.length > 0,
    markers,
  };
}

/**
 * Creates a decentralized suite of Multimodal Semantic Types under any publisher `namespace`
 * (`islx.semantic-type/v1`), ready for Dual-SMT refinement & edge compatibility proofs.
 */
export function createMultimodalSemanticTypes(namespace = 'islx.multimodal', version = '1.0.0') {
  const types = {
    viewportCoordU1e6: defineSemanticType({
      namespace,
      concept: 'viewport-coord-u1e6',
      version,
      primitiveSort: 'Int',
      dimension: 'viewport_coord',
      unit: 'u1e6',
      accountingBasis: 'normalized_viewport',
      precisionScale: 1_000_000,
      roundingMode: 'trunc_zero',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 1000000)'],
      description: 'Normalized [0, 1] viewport coordinate scaled by 1,000,000',
    }),
    cssPxMilli: defineSemanticType({
      namespace,
      concept: 'css-px-milli',
      version,
      primitiveSort: 'Int',
      dimension: 'screen_length',
      unit: 'css_px_milli',
      accountingBasis: 'css_layout_space',
      precisionScale: 1_000,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 100000000)'],
      description: 'CSS layout pixel coordinate or length in milli-pixels (1px = 1000)',
    }),
    physicalDevicePxMilli: defineSemanticType({
      namespace,
      concept: 'device-px-milli',
      version,
      primitiveSort: 'Int',
      dimension: 'screen_length',
      unit: 'device_px_milli',
      accountingBasis: 'framebuffer_device_space',
      precisionScale: 1_000,
      roundingMode: 'trunc_zero',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 400000000)'],
      description: 'Physical framebuffer pixel coordinate or length in milli-pixels after DPR scaling',
    }),
    dprMilli: defineSemanticType({
      namespace,
      concept: 'display-dpr-milli',
      version,
      primitiveSort: 'Int',
      dimension: 'display_density',
      unit: 'dpr_milli',
      accountingBasis: 'exact',
      precisionScale: 1_000,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 500)', '(<= val 8000)'],
      description: 'Device pixel ratio scaled by 1,000 (1x = 1000, 2x Retina = 2000, 3x = 3000)',
    }),
    relativeLuminanceU1e6: defineSemanticType({
      namespace,
      concept: 'relative-luminance-u1e6',
      version,
      primitiveSort: 'Int',
      dimension: 'photometric_luminance',
      unit: 'u1e6',
      accountingBasis: 'wcag_bt709_linear',
      precisionScale: 1_000_000,
      roundingMode: 'trunc_zero',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 1000000)'],
      description: 'WCAG 2.1 linear relative luminance in [0, 1,000,000]',
    }),
    contrastRatioMilli: defineSemanticType({
      namespace,
      concept: 'wcag-contrast-milli',
      version,
      primitiveSort: 'Int',
      dimension: 'wcag_contrast',
      unit: 'ratio_milli',
      accountingBasis: 'wcag21_luminance_ratio',
      precisionScale: 1_000,
      roundingMode: 'trunc_zero',
      domainInvariantsSmt: ['(>= val 1000)', '(<= val 21000)'],
      description: 'WCAG 2.1 contrast ratio scaled by 1,000 (4.5:1 = 4500)',
    }),
    mediaTimeFlicks: defineSemanticType({
      namespace,
      concept: 'media-time-flicks',
      version,
      primitiveSort: 'Int',
      dimension: 'media_time',
      unit: 'flicks',
      accountingBasis: 'sample_exact_timeline',
      precisionScale: FLICKS_PER_SECOND,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 0)', `(<= val ${I64_SAFE_MAX})`],
      description: 'Exact temporal ticks in flicks (1s = 705,600,000 flicks)',
    }),
    mediaTimeMilliseconds: defineSemanticType({
      namespace,
      concept: 'media-time-ms',
      version,
      primitiveSort: 'Int',
      dimension: 'media_time',
      unit: 'ms',
      accountingBasis: 'wall_clock_timeline',
      precisionScale: 1_000,
      roundingMode: 'exact',
      domainInvariantsSmt: ['(>= val 0)', '(<= val 864000000)'],
      description: 'Media duration or timestamp in integer milliseconds',
    }),
    audioLoudnessMilliLufs: defineSemanticType({
      namespace,
      concept: 'audio-loudness-milli-lufs',
      version,
      primitiveSort: 'Int',
      dimension: 'audio_loudness',
      unit: 'milli_lufs',
      accountingBasis: 'ebu_r128_integrated',
      precisionScale: 1_000,
      roundingMode: 'trunc_zero',
      domainInvariantsSmt: ['(>= val (- 70000))', '(<= val 0)'],
      description: 'Integrated loudness in milli-LUFS (-16.0 LUFS = -16000)',
    }),
    audioTruePeakMilliDbtp: defineSemanticType({
      namespace,
      concept: 'audio-peak-milli-dbtp',
      version,
      primitiveSort: 'Int',
      dimension: 'audio_true_peak',
      unit: 'milli_dbtp',
      accountingBasis: 'itu_bs1770_peak',
      precisionScale: 1_000,
      roundingMode: 'trunc_zero',
      domainInvariantsSmt: ['(>= val (- 90000))', '(<= val 6000)'],
      description: 'Audio peak level in milli-dBTP (-1.5 dBTP = -1500)',
    }),
  };
  for (const type of Object.values(types)) Object.freeze(type.domainInvariantsSmt);
  return Object.freeze(types);
}

/** Flatten an AABB into scalar input ports for defineSemanticCapabilityContract. */
export function createBoxPorts(pixelType) {
  if (pixelType?.schema !== 'islx.semantic-type/v1' || pixelType.primitiveSort !== 'Int' ||
      pixelType.dimension !== 'screen_length' || !['css_px_milli', 'device_px_milli'].includes(pixelType.unit)) {
    throw new TypeError('Box coordinates require a millipixel semantic type.');
  }
  return ['x0', 'y0', 'x1', 'y1'].map(name => ({ name, semanticType: pixelType }));
}

export const BOX_PRECONDITIONS_SMT = Object.freeze(['(<= x0 x1)', '(<= y0 y1)']);

/**
 * Compiles a Dual-SMT-proven (`Z3` + `cvc5`), zero-import WebAssembly semantic adapter bridging
 * CSS layout pixels (`css_px_milli`) to physical Retina framebuffer pixels (`device_px_milli`).
 */
export async function compileVerifiedRetinaDprAdapter({
  adapterId = 'islx.multimodal/css-to-device-px-adapter',
  version = '1.0.0',
  cssPxType,
  dprType,
  devicePxType,
  publisherId = 'islx-multimodal-core',
  publisherKeys = null,
} = {}) {
  return compileVerifiedSemanticAdapter({
    adapterId,
    version,
    inputs: [
      { name: 'cssPxMilli', semanticType: cssPxType },
      { name: 'dprMilli', semanticType: dprType },
    ],
    output: {
      name: 'devicePxMilli',
      semanticType: devicePxType,
      guaranteedFreshnessMs: 5_000,
    },
    preconditionsSmt: [
      '(>= cssPxMilli 0)',
      '(<= cssPxMilli 50000000)',
      '(>= dprMilli 500)',
      '(<= dprMilli 8000)',
    ],
    postconditionsSmt: [
      '(= result (div (* cssPxMilli dprMilli) 1000))',
      '(>= result 0)',
      '(<= result 400000000)',
    ],
    candidateJs: `function cssToDevicePxMilli(cssPxMilli, dprMilli) {
      if (cssPxMilli < 0 || cssPxMilli > 50000000) return 0;
      if (dprMilli < 500 || dprMilli > 8000) return 0;
      return Math.trunc((cssPxMilli * dprMilli) / 1000);
    }`,
    islNormativeContract: {
      domainName: 'CssToDevicePxAdapter',
      preconditions: [
        'input.cssPxMilli >= 0',
        'input.cssPxMilli <= 50000000',
        'input.dprMilli >= 500',
        'input.dprMilli <= 8000',
      ],
      postconditions: [
        'result.value == ((input.cssPxMilli * input.dprMilli) / 1000)',
        'result.value >= 0',
        'result.value <= 400000000',
      ],
    },
    publisherId,
    publisherKeys,
  });
}

/**
 * Compiles a Dual-SMT-proven (`Z3` + `cvc5`), zero-import WebAssembly semantic adapter bridging
 * integer milliseconds (`ms`) to sample-exact `flicks` (`ms * 705_600`).
 */
export async function compileVerifiedMsToFlicksAdapter({
  adapterId = 'islx.multimodal/ms-to-flicks-adapter',
  version = '1.0.0',
  msType,
  flicksType,
  publisherId = 'islx-multimodal-core',
  publisherKeys = null,
} = {}) {
  return compileVerifiedSemanticAdapter({
    adapterId,
    version,
    inputs: [{ name: 'durationMs', semanticType: msType }],
    output: {
      name: 'durationFlicks',
      semanticType: flicksType,
      guaranteedFreshnessMs: 5_000,
    },
    preconditionsSmt: ['(>= durationMs 0)', '(<= durationMs 864000000)'],
    postconditionsSmt: [
      `(= result (* durationMs ${FLICKS_PER_MILLISECOND}))`,
      '(>= result 0)',
    ],
    candidateJs: `function msToFlicks(durationMs) {
      if (durationMs < 0 || durationMs > 864000000) return 0;
      return durationMs * 705600;
    }`,
    islNormativeContract: {
      domainName: 'MsToFlicksAdapter',
      preconditions: ['input.durationMs >= 0', 'input.durationMs <= 864000000'],
      postconditions: ['result.value == (input.durationMs * 705600)', 'result.value >= 0'],
    },
    publisherId,
    publisherKeys,
  });
}

/**
 * Content-Addressed Read-Only `MediaArena`.
 *
 * Holds raw RGBA8 pixel buffers and signed 16-bit PCM audio streams
 * in host memory keyed by SHA-256 so zero-import WebAssembly kernels operate strictly over compact
 * integer coordinates, luminance summaries, perceptual hashes, and flick timestamps.
 */
export class MediaArena {
  #blobs = new Map();

  get size() {
    return this.#blobs.size;
  }

  has(mediaSha256) {
    return this.#blobs.has(mediaSha256);
  }

  getRef(mediaSha256) {
    return this.#blobs.get(mediaSha256)?.ref || null;
  }

  #store(metadata, bytes) {
    const { sourceOrigin, proceduralFixtureSeed } = metadata;
    if (typeof sourceOrigin !== 'string' || !sourceOrigin) throw new TypeError('sourceOrigin must be a non-empty string.');
    if (proceduralFixtureSeed !== null && typeof proceduralFixtureSeed !== 'string' && !Number.isSafeInteger(proceduralFixtureSeed)) {
      throw new TypeError('proceduralFixtureSeed must be a string or safe integer.');
    }
    const descriptor = {
      schema: MEDIA_REF_SCHEMA,
      ...metadata,
      byteLength: bytes.length,
      payloadSha256: createHash('sha256').update(bytes).digest('hex'),
      publicationScope: 'WORKSPACE_LOCAL',
      publicationCleared: false,
    };
    const mediaSha256 = sha256Hex(canonicalJson(descriptor));
    const existing = this.#blobs.get(mediaSha256);
    if (existing) return existing.ref;
    const ref = Object.freeze({ ...descriptor, mediaSha256 });
    this.#blobs.set(mediaSha256, { ref, bytes });
    return ref;
  }

  /**
   * Registers an immutable RGBA8 framebuffer (`widthPx * heightPx * 4` bytes).
   */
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
    if (!Number.isSafeInteger(widthPx) || widthPx <= 0 || !Number.isSafeInteger(heightPx) || heightPx <= 0) {
      throw new RangeError(`putRasterRgba8 requires positive integer dimensions (got ${widthPx}x${heightPx}).`);
    }
    if (!Number.isSafeInteger(dprMilli) || dprMilli < 500 || dprMilli > 8000) throw new RangeError('dprMilli must be within [500, 8000].');
    if (typeof colorSpace !== 'string' || colorSpace.toLowerCase() !== 'srgb') throw new RangeError('Only sRGB framebuffers support luminance measurement.');
    if (!(rgbaBytes instanceof Uint8Array || rgbaBytes instanceof Uint8ClampedArray || rgbaBytes instanceof ArrayBuffer)) {
      throw new TypeError('RGBA8 data must be a byte array or ArrayBuffer.');
    }
    const expectedLen = widthPx * heightPx * 4;
    const raw = rgbaBytes instanceof ArrayBuffer ? new Uint8Array(rgbaBytes) : rgbaBytes;
    if (raw.length !== expectedLen) {
      throw new RangeError(`RGBA8 buffer byte length (${raw.length}) !== width*height*4 (${expectedLen}).`);
    }
    const copy = new Uint8Array(raw.length);
    copy.set(raw);

    const metaScan = rawContainerBytesForMetadataScan
      ? detectEmbeddedMediaMetadata(rawContainerBytesForMetadataScan)
      : { hasMetadata: false, markers: [] };

    return this.#store({
      modality: 'raster_rgba8',
      widthPx,
      heightPx,
      dprMilli,
      colorSpace: 'srgb',
      sourceOrigin,
      proceduralFixtureSeed: proceduralFixtureSeed ?? null,
      hasEmbeddedMetadata: metaScan.hasMetadata,
      metadataMarkers: Object.freeze(metaScan.markers),
    }, copy);
  }

  /**
   * Registers a signed 16-bit little-endian PCM audio buffer (`Int16Array` or raw bytes).
   */
  putAudioPcm16({
    pcm16Samples,
    sampleRateHz = 48_000,
    channels = 1,
    sourceOrigin = 'workspace-local',
    proceduralFixtureSeed = null,
    isVoiceReference = false,
  }) {
    if (!SUPPORTED_EXACT_SAMPLE_RATES.has(sampleRateHz)) {
      throw new RangeError(`Unsupported sampleRateHz=${sampleRateHz} for exact flicks conversion.`);
    }
    if (!Number.isSafeInteger(channels) || channels < 1 || channels > 8) {
      throw new RangeError(`Invalid audio channel count: ${channels}.`);
    }
    if (!(pcm16Samples instanceof Int16Array || pcm16Samples instanceof Uint8Array)) {
      throw new TypeError('PCM16 requires signed 16-bit samples or little-endian bytes.');
    }
    if (pcm16Samples.byteLength === 0 || pcm16Samples.byteLength % (2 * channels) !== 0) {
      throw new RangeError('PCM16 requires complete, nonempty interleaved frames.');
    }
    const byteCopy = new Uint8Array(pcm16Samples.byteLength);
    if (pcm16Samples instanceof Int16Array) {
      const view = new DataView(byteCopy.buffer);
      for (let i = 0; i < pcm16Samples.length; i += 1) view.setInt16(i * 2, pcm16Samples[i], true);
    } else {
      byteCopy.set(pcm16Samples);
    }

    const frameCount = byteCopy.length / (2 * channels);
    const durationFlicks = audioSamplesToFlicks(frameCount, sampleRateHz);

    return this.#store({
      modality: 'audio_pcm16',
      sampleRateHz,
      channels,
      frameCount,
      durationFlicks,
      sourceOrigin,
      proceduralFixtureSeed: proceduralFixtureSeed ?? null,
      isVoiceReference: Boolean(isVoiceReference),
    }, byteCopy);
  }

  /**
   * Deterministic zero-float spatial region analysis + 64-bit Difference Perceptual Hash (`dHash64`).
   *
   * Evaluates pixel luminance distribution, foreground/background bimodal contrast, and a 9x8 box-averaged
   * horizontal gradient perceptual hash over `[xPx, yPx, widthPx, heightPx]` in device pixels.
   */
  computeRegionStats(mediaSha256, { xPx = 0, yPx = 0, widthPx = null, heightPx = null } = {}) {
    const entry = this.#blobs.get(mediaSha256);
    if (!entry || entry.ref.modality !== 'raster_rgba8') {
      throw new Error(`MediaArena: raster_rgba8 entry "${mediaSha256}" not found.`);
    }
    const { ref, bytes } = entry;
    const rx = xPx;
    const ry = yPx;
    const rw = widthPx === null ? ref.widthPx - rx : widthPx;
    const rh = heightPx === null ? ref.heightPx - ry : heightPx;

    if (![rx, ry, rw, rh].every(Number.isSafeInteger) || rx < 0 || ry < 0 ||
      rw <= 0 || rh <= 0 || rw > ref.widthPx - rx || rh > ref.heightPx - ry) {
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
    // A 16-bin luminance histogram catches patches a 64-bit dHash collides on (uniform brightness shifts).
    const lumaBins = new Int32Array(16);
    const patchHash = createHash('sha256');

    for (let y = ry; y < ry + rh; y += 1) {
      const rowOffset = y * ref.widthPx * 4;
      patchHash.update(bytes.subarray(rowOffset + rx * 4, rowOffset + (rx + rw) * 4));
      for (let x = rx; x < rx + rw; x += 1) {
        const idx = rowOffset + x * 4;
        if (bytes[idx + 3] !== 255) {
          return { ok: false, code: 'MEDIA_REGION_UNCOMPOSITED', reason: 'Visible contrast requires an opaque composited frame.' };
        }
        const lum = computeRelativeLuminanceU1e6(bytes[idx], bytes[idx + 1], bytes[idx + 2]);
        if (lum < minLumaU1e6) minLumaU1e6 = lum;
        if (lum > maxLumaU1e6) maxLumaU1e6 = lum;
        sumLuma += BigInt(lum);
        lumaBins[Math.min(15, Math.trunc((lum * 16) / 1_000_001))] += 1;
      }
    }

    const meanLumaU1e6 = Number(sumLuma / BigInt(pixelCount));
    const lumaSpreadU1e6 = maxLumaU1e6 - minLumaU1e6;
    const peakContrastMilli = computeWcagContrastMilli(maxLumaU1e6, minLumaU1e6);

    // Compute 9x8 integer box-sampled grid for 64-bit horizontal gradient dHash64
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
        const left = grid[gy * 9 + gx];
        const right = grid[gy * 9 + gx + 1];
        hashBits = (hashBits << 1n) | (left > right ? 1n : 0n);
      }
    }
    const dHash64Hex = hashBits.toString(16).padStart(16, '0');
    const patchSha256 = patchHash.digest('hex');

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
      dHash64Hex,
      patchSha256,
      // The name browser-witness-runtime.mjs reads.
      patchPixelSha256: patchSha256,
      lumaHistogramDigest: sha256Hex(canonicalJson(Array.from(lumaBins))),
    };
  }

  /**
   * Measure PCM sample peak, integer RMS, and silence bounds. LUFS and inter-sample peak need a separate meter.
   */
  computeAudioStats(mediaSha256, { silenceThresholdAbs = 64 } = {}) {
    const entry = this.#blobs.get(mediaSha256);
    if (!entry || entry.ref.modality !== 'audio_pcm16') {
      throw new Error(`MediaArena: audio_pcm16 entry "${mediaSha256}" not found.`);
    }
    if (!Number.isSafeInteger(silenceThresholdAbs) || silenceThresholdAbs < 0 || silenceThresholdAbs > 32768) {
      throw new RangeError('silenceThresholdAbs must be an integer within [0, 32768].');
    }
    const { ref, bytes } = entry;
    const samples = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const totalSamples = bytes.length / 2;
    let sumSq = 0n;
    let peakAbs = 0;
    let leadingSilentFrames = 0;
    let trailingSilentFrames = 0;
    let seenNonSilent = false;

    const ch = ref.channels;
    for (let f = 0; f < ref.frameCount; f += 1) {
      let frameMax = 0;
      for (let c = 0; c < ch; c += 1) {
        const s = Math.abs(samples.getInt16((f * ch + c) * 2, true));
        if (s > frameMax) frameMax = s;
        if (s > peakAbs) peakAbs = s;
        sumSq += BigInt(s) * BigInt(s);
      }
      if (frameMax <= silenceThresholdAbs) {
        if (!seenNonSilent) leadingSilentFrames += 1;
        trailingSilentFrames += 1;
      } else {
        seenNonSilent = true;
        trailingSilentFrames = 0;
      }
    }

    // Integer square root via Newton's method on BigInt for RMS amplitude
    const meanSq = sumSq / BigInt(totalSamples);
    let rms = 0n;
    if (meanSq > 0n) {
      let x0 = meanSq;
      let x1 = (x0 + meanSq / x0) >> 1n;
      while (x1 < x0) {
        x0 = x1;
        x1 = (x0 + meanSq / x0) >> 1n;
      }
      rms = x0;
    }

    return {
      ok: true,
      durationFlicks: ref.durationFlicks,
      frameCount: ref.frameCount,
      sampleRateHz: ref.sampleRateHz,
      channels: ref.channels,
      rmsAmplitude: Number(rms),
      peakAmplitude: peakAbs,
      leadingSilenceFlicks: audioSamplesToFlicks(leadingSilentFrames, ref.sampleRateHz),
      trailingSilenceFlicks: audioSamplesToFlicks(trailingSilentFrames, ref.sampleRateHz),
      isCompletelySilent: !seenNonSilent,
    };
  }
}

/**
 * Deterministic procedural synthetic framebuffer generator for clean-room tests & `PUBLIC_COMMONS`
 * capability fixtures (producing exact seeded UI cards, buttons, contrast pairs, and occluding modals).
 */
export function renderSyntheticUiFrame({
  widthPx = 400,
  heightPx = 300,
  dprMilli = 1_000,
  bgRgb = [248, 250, 252],
  rects = [], // [{ xPx, yPx, widthPx, heightPx, fillRgb, borderRgb, checkerPattern }]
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
        // Deterministic interior label stripe/glyph simulation so non-blank controls carry spatial gradient + contrast
        const inLabelBand =
          r.hasGlyphBand !== false &&
          y >= y0 + Math.trunc((y1 - y0) * 0.35) &&
          y < y0 + Math.trunc((y1 - y0) * 0.65) &&
          x >= x0 + Math.trunc((x1 - x0) * 0.2) &&
          x < x0 + Math.trunc((x1 - x0) * 0.8) &&
          ((x + y) % 3 === 0);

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
