export interface MediaRef {
  readonly schema: string;
  readonly modality: 'raster_rgba8' | 'audio_pcm16';
  readonly payloadSha256: string;
  readonly byteLength: number;
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly dprMilli?: number;
  readonly colorSpace?: string;
  readonly sampleRateHz?: number;
  readonly channels?: number;
  readonly frameCount?: number;
  readonly durationFlicks?: number;
  readonly sourceOrigin: string;
  readonly proceduralFixtureSeed: string | null;
  readonly hasEmbeddedMetadata?: boolean;
  readonly metadataMarkers?: readonly string[];
  readonly isVoiceReference?: boolean;
  readonly mediaSha256: string;
}

export interface RegionStatsResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly region?: { readonly xPx: number; readonly yPx: number; readonly widthPx: number; readonly heightPx: number };
  readonly pixelCount?: number;
  readonly minLumaU1e6?: number;
  readonly maxLumaU1e6?: number;
  readonly meanLumaU1e6?: number;
  readonly lumaSpreadU1e6?: number;
  readonly peakContrastMilli?: number;
  readonly isVisuallyBlank?: boolean;
  readonly dHash64Hex?: string;
}

export class MediaArena {
  readonly size: number;
  has(mediaSha256: string): boolean;
  getRef(mediaSha256: string): MediaRef | null;
  putRasterRgba8(input: {
    readonly rgbaBytes: Uint8Array | Buffer;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly dprMilli?: number;
    readonly colorSpace?: string;
    readonly sourceOrigin?: string;
    readonly proceduralFixtureSeed?: string | null;
    readonly rawContainerBytesForMetadataScan?: Uint8Array | Buffer | null;
  }): MediaRef;
  computeRegionStats(
    mediaSha256: string,
    region?: { readonly xPx?: number; readonly yPx?: number; readonly widthPx?: number | null; readonly heightPx?: number | null },
  ): RegionStatsResult;
}

export interface UiControlCssBox {
  readonly xCssPx: number;
  readonly yCssPx: number;
  readonly widthCssPx: number;
  readonly heightCssPx: number;
}

export interface UiDualSensorObservation {
  readonly selector: string;
  readonly cssXMilli: number;
  readonly cssYMilli: number;
  readonly cssWidthMilli: number;
  readonly cssHeightMilli: number;
  readonly centerCssXMilli: number;
  readonly centerCssYMilli: number;
  readonly dprMilli: number;
  readonly deviceXMilli: number;
  readonly deviceYMilli: number;
  readonly deviceWidthMilli: number;
  readonly deviceHeightMilli: number;
  readonly peakContrastMilli: number;
  readonly lumaSpreadU1e6: number;
  readonly patchDHash64Hex: string;
  readonly domAnchorDigest: string;
}

export interface UiDualSensorExtractResult {
  readonly ok: boolean;
  readonly code?: string;
  readonly subcode?: string;
  readonly reason?: string;
  readonly assuranceTier?: string;
  readonly llmTokensUsed?: number;
  readonly untrustedExternalSignal?: boolean;
  readonly observation?: UiDualSensorObservation;
}

export function createUiDualSensorExtractor(options: {
  readonly extractorId: string;
  readonly version?: string;
  readonly minLumaSpreadU1e6?: number;
  readonly minContrastMilli?: number;
  readonly minTapTargetCssPx?: number;
  readonly maxReferenceDHashHamming?: number | null;
}): {
  readonly kind: 'EXO_PERCEPTUAL_EXTRACTOR';
  readonly extractorId: string;
  readonly version: string;
  readonly assuranceTier: string;
  extract(input: {
    readonly mediaArena: MediaArena;
    readonly mediaSha256: string;
    readonly domControlSnapshot: {
      readonly selector: string;
      readonly tag?: string;
      readonly role?: string;
      readonly hint?: string | null;
      readonly visible: boolean;
      readonly exposed: boolean;
      readonly cssBox: UiControlCssBox;
      readonly isExternalUntrustedOrigin?: boolean;
    };
    readonly referencePatchDHash64?: string | null;
  }): UiDualSensorExtractResult;
};

export interface B7StageTicket {
  readonly payload: {
    readonly schema: string;
    readonly snapshotId: string;
    readonly pageUrl: string;
    readonly actionKind: string;
    readonly targetSelector: string;
    readonly targetBoxDevicePx: {
      readonly xPx: number;
      readonly yPx: number;
      readonly widthPx: number;
      readonly heightPx: number;
    };
    readonly domAnchorDigest: string;
    readonly expectedPatchDHash64: string;
    readonly stagedMediaSha256: string;
    readonly maxCommitHammingBits: number;
    readonly stagedAtIso: string;
  };
  readonly stageHash: string;
  readonly hostPublicKeyPem: string;
  readonly signature: string;
}

export function stageMultimodalUiActuation(input: {
  readonly snapshotId: string;
  readonly pageUrl: string;
  readonly actionKind?: string;
  readonly targetSelector: string;
  readonly targetBoxDevicePx: {
    readonly xPx: number;
    readonly yPx: number;
    readonly widthPx: number;
    readonly heightPx: number;
  };
  readonly domAnchorDigest: string;
  readonly mediaArena: MediaArena;
  readonly stagedMediaSha256: string;
  readonly actionDerivedFromUntrustedSignal?: boolean;
  readonly ownerApprovedExplicitly?: boolean;
  readonly maxCommitHammingBits?: number;
}): {
  readonly ok: boolean;
  readonly code?: string;
  readonly reason?: string;
  readonly stageTicket?: B7StageTicket;
};

export function commitWitnessBoundUiActuation<T = { readonly executed: boolean }>(input: {
  readonly stageTicket: B7StageTicket;
  readonly livePageUrl: string;
  readonly liveDomAnchorDigest: string;
  readonly mediaArena: MediaArena;
  readonly liveMediaSha256: string;
  readonly actuateFn?: (payload: B7StageTicket['payload']) => T;
}): {
  readonly ok: boolean;
  readonly code: string;
  readonly subcode?: string;
  readonly reason?: string;
  readonly hammingDistance?: number;
  readonly stageHash?: string;
  readonly actuationResult?: T;
};

export function renderSyntheticUiFrame(input?: {
  readonly widthPx?: number;
  readonly heightPx?: number;
  readonly dprMilli?: number;
  readonly bgRgb?: readonly [number, number, number];
  readonly rects?: ReadonlyArray<{
    readonly xPx: number;
    readonly yPx: number;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly fillRgb?: readonly [number, number, number];
    readonly glyphRgb?: readonly [number, number, number];
    readonly borderRgb?: readonly [number, number, number];
    readonly hasGlyphBand?: boolean;
  }>;
}): {
  readonly rgbaBytes: Uint8Array;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly dprMilli: number;
};
