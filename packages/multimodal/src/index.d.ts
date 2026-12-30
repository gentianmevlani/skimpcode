export const MULTIMODAL_LIFECYCLE_STAGES: readonly [
  'Observe',
  'Interpret',
  'Resolve',
  'Authorize',
  'Execute',
  'Witness',
  'Compound',
];

export const MEDIA_REF_SCHEMA: 'islx.media-ref/v1';
export const VISUAL_WITNESS_STAGE_SCHEMA: 'islx.b7.visual-actuation-stage/v2';
export const VISUAL_WITNESS_DOMAIN: string;
export const PROTECTED_MULTIMODAL_ORIGINS: ReadonlySet<string>;

export interface PixelBounds {
  readonly xPx: number;
  readonly yPx: number;
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface CssBox {
  readonly xCssPx: number;
  readonly yCssPx: number;
  readonly widthCssPx: number;
  readonly heightCssPx: number;
}

export interface VisualPatchMetrics {
  readonly dHash64Hex: string;
  readonly patchPixelSha256: string;
  readonly lumaHistogramDigest: string;
  readonly peakContrastMilli: number;
  readonly lumaSpreadU1e6: number;
  readonly minLumaU1e6: number;
  readonly maxLumaU1e6: number;
  readonly meanLumaU1e6: number;
  readonly isVisuallyBlank: boolean;
}

export interface ElementVisibility {
  readonly visible: boolean;
  readonly exposed: boolean;
  readonly opacity: number;
  readonly pointerEvents: string;
  readonly offscreen: boolean;
  readonly occluded: boolean;
  readonly clippedByOverflow: boolean;
  readonly hitTestTopElementMatchesTarget: boolean;
  readonly zIndex: number;
}

export interface NormalizedElement {
  readonly id: string;
  readonly selector: string;
  readonly kind: string;
  readonly tag: string;
  readonly role: string;
  readonly label: string;
  readonly hint: string | null;
  readonly cssBox: CssBox;
  readonly bounds: PixelBounds;
  readonly clampedBounds: PixelBounds;
  readonly spatial3d: {
    readonly position: readonly [number, number, number];
    readonly rotation: readonly [number, number, number];
    readonly scale: readonly [number, number, number];
    readonly distanceFromCamera?: number;
  } | null;
  readonly visualPatch: VisualPatchMetrics;
  readonly wcagContrastMilli: number;
  readonly wcagContrastRatio: number;
  readonly visibility: ElementVisibility;
  readonly frameId: string;
  readonly frameOrigin: string;
  readonly isCrossOriginFrame: boolean;
  readonly isExternalUntrustedOrigin: boolean;
  readonly affordances: readonly string[];
  readonly state: Readonly<Record<string, unknown>>;
  readonly parentId: string | null;
  readonly domAnchorDigest: string;
  readonly controlIdentityDigest: string;
  readonly domStructuralDigest: string;
  readonly eventHandlerDigest: string;
  readonly computedTransformDigest: string;
}

export interface MultimodalObservation {
  readonly observationId: string;
  readonly adapterKind: string;
  readonly capturedAtMs: number;
  readonly pageUrl: string;
  readonly origin: string;
  readonly frameId: string;
  readonly frameOrigin: string;
  readonly isCrossOriginFrame: boolean;
  readonly documentLifecycleId: string;
  readonly navigationSeq: number;
  readonly dprMilli: number;
  readonly viewport: {
    readonly scrollX: number;
    readonly scrollY: number;
    readonly viewportWidth: number;
    readonly viewportHeight: number;
  };
  readonly mediaArena: unknown;
  readonly mediaRef: {
    readonly schema: 'islx.media-ref/v1';
    readonly mediaSha256: string;
    readonly payloadSha256: string;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly dprMilli: number;
    readonly sourceOrigin: string;
  };
  readonly frameStats: {
    readonly schema: 'islx.media-ref/v1';
    readonly mediaSha256: string;
    readonly framePixelSha256: string;
    readonly dHash64Hex: string;
    readonly lumaHistogramDigest: string;
    readonly peakContrastMilli: number;
    readonly lumaSpreadU1e6: number;
  };
  readonly elements: readonly NormalizedElement[];
  readonly structuralState: Readonly<Record<string, unknown>>;
  readonly structuralStateHash: string;
  readonly metadata: Readonly<Record<string, unknown>>;
}

export interface EnvironmentAdapter {
  readonly kind: string;
  observe(context?: Record<string, unknown>): Promise<MultimodalObservation | Record<string, unknown>>;
  execute(action: {
    readonly targetSelector: string;
    readonly actionKind: string;
    readonly params?: Record<string, unknown>;
    readonly stageTicket?: unknown;
    readonly observation?: MultimodalObservation;
  }): Promise<{ readonly ok: boolean; readonly code?: string; readonly reason?: string; readonly [k: string]: unknown }>;
}

export class BrowserEnvironmentAdapter implements EnvironmentAdapter {
  readonly kind: 'browser';
  constructor(options?: Record<string, unknown>);
  setElement(selector: string, patch: Record<string, unknown>): void;
  navigate(newUrl: string, options?: { readonly incrementSeq?: boolean }): void;
  setFrameRgba(rgbaBytes: Uint8Array | null): void;
  observe(context?: Record<string, unknown>): Promise<MultimodalObservation>;
  execute(action: Record<string, unknown>): Promise<{ readonly ok: boolean; readonly code: string; readonly [k: string]: unknown }>;
}

export class SpatialSceneEnvironmentAdapter implements EnvironmentAdapter {
  readonly kind: 'spatial_3d';
  constructor(options?: Record<string, unknown>);
  setEntity(entityIdOrSelector: string, patch: Record<string, unknown>): void;
  observe(context?: Record<string, unknown>): Promise<MultimodalObservation>;
  execute(action: Record<string, unknown>): Promise<{ readonly ok: boolean; readonly code: string; readonly [k: string]: unknown }>;
}

export interface InterpretationResult {
  readonly observationId: string;
  readonly adapterKind: string;
  readonly objects: readonly Record<string, unknown>[];
  readonly relationships: readonly {
    readonly type: string;
    readonly from: string;
    readonly to: string;
    readonly distance?: number;
  }[];
  readonly affordances: readonly {
    readonly selector: string;
    readonly actionKind: string;
    readonly label: string;
    readonly kind: string;
    readonly interactive: boolean;
  }[];
  readonly vlmCalls: number;
  readonly vlmTokensUsed: number;
  readonly source: string;
  readonly targetGrounding: {
    readonly targetSelector: string;
    readonly actionKind: string;
    readonly actionParams: Record<string, unknown>;
    readonly confidence: number;
    readonly expectedPostcondition: unknown;
    readonly groundedBy: string;
  } | null;
  readonly safetyBlocked: { readonly blocked: boolean; readonly code: string; readonly detail: string } | null;
}

export interface WitnessReceipt {
  readonly payload: {
    readonly schema: 'islx.b7.visual-actuation-stage/v2';
    readonly receiptKind: 'multimodal-post-action-witness';
    readonly proofModel: {
      readonly perceptualHashIsCryptographicProof: false;
      readonly cryptographicBindings: readonly string[];
      readonly perceptualFeatures: readonly string[];
    };
    readonly stageTicketHash: string | null;
    readonly nonce: string | null;
    readonly issuedAtMs: number;
    readonly adapterKind: string;
    readonly goal: string;
    readonly capabilityId: string | null;
    readonly actionKind: string;
    readonly targetSelector: string;
    readonly origin: string;
    readonly pageUrl: string;
    readonly pre: Record<string, unknown>;
    readonly post: Record<string, unknown>;
    readonly delta: {
      readonly visualPixelChanged: boolean;
      readonly patchPixelChanged: boolean;
      readonly framePixelChanged: boolean;
      readonly structuralStateChanged: boolean;
      readonly dHashHammingBits: number;
      readonly postconditionVerified: boolean;
      readonly postconditionChecks: readonly { readonly name: string; readonly passed: boolean; readonly detail: string }[];
    };
  };
  readonly receiptHash: string;
  readonly hostPublicKeyPem: string;
  readonly signature: {
    readonly algorithm: 'Ed25519';
    readonly domain: string;
    readonly keyId: string;
    readonly publicKeySpkiBase64: string;
    readonly valueBase64: string;
  };
}

export interface LifecycleRunResult {
  readonly ok: boolean;
  readonly decision: string;
  readonly failedStage?: string;
  readonly code: string;
  readonly reason: string | null;
  readonly adapterKind?: string;
  readonly targetSelector?: string;
  readonly actionKind?: string;
  readonly capabilityId?: string | null;
  readonly vlmCalls: number;
  readonly vlmTokensUsed: number;
  readonly witnessReceipt?: WitnessReceipt;
  readonly stateTransition?: unknown;
  readonly preObservation?: MultimodalObservation;
  readonly postObservation?: MultimodalObservation;
  readonly stages: Readonly<Record<string, unknown>>;
}

export function createMultimodalRuntime(options?: {
  readonly resolver?: unknown;
  readonly stateRuntime?: unknown;
  readonly authorityEngine?: unknown;
  readonly vlmInterpretFn?: ((ctx: {
    readonly observation: MultimodalObservation;
    readonly goal: string;
    readonly deterministicInterpretation: InterpretationResult;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>) | null;
  readonly signingKeys?: unknown;
  readonly nonceLedger?: unknown;
  readonly minInterpretConfidence?: number;
}): {
  observe(adapter: EnvironmentAdapter, context?: Record<string, unknown>): Promise<MultimodalObservation>;
  interpret(observation: MultimodalObservation | Record<string, unknown>, options?: Record<string, unknown>): Promise<InterpretationResult>;
  runLifecycle(input: {
    readonly adapter: EnvironmentAdapter;
    readonly goal?: string;
    readonly capabilityId?: string | null;
    readonly targetSelector?: string | null;
    readonly actionKind?: string | null;
    readonly actionParams?: Record<string, unknown>;
    readonly authority?: Record<string, unknown> | null;
    readonly expectedPostcondition?: unknown;
    readonly preconditions?: ((ctx: Record<string, unknown>) => boolean | { ok: boolean; code?: string; reason?: string } | Promise<boolean | { ok: boolean; code?: string; reason?: string }>) | null;
    readonly compound?: boolean;
    readonly forceCompound?: boolean;
    readonly forceVlm?: boolean;
    readonly allowActionContractFallback?: boolean;
    readonly ownerApprovedExplicitly?: boolean;
    readonly requireNonBlankVisual?: boolean;
    readonly minOpacity?: number;
    readonly nowMs?: number;
  }): Promise<LifecycleRunResult>;
  verifyWitnessReceipt(
    receipt: WitnessReceipt,
    options?: { readonly trustedPublicKeyPem?: string | null; readonly requirePostconditionVerified?: boolean },
  ): { readonly ok: boolean; readonly valid: boolean; readonly code: string; readonly reason?: string; readonly receiptHash?: string };
  getPublicKeyPem(): string;
};

export function verifyWitnessReceipt(
  receipt: WitnessReceipt,
  options?: { readonly trustedPublicKeyPem?: string | null; readonly requirePostconditionVerified?: boolean },
): { readonly ok: boolean; readonly valid: boolean; readonly code: string; readonly reason?: string; readonly receiptHash?: string };

export function normalizeAndEnrichObservation(rawObs: Record<string, unknown>): MultimodalObservation;

export function interpretObservation(
  observation: MultimodalObservation,
  options?: {
    readonly goal?: string | null;
    readonly targetSelector?: string | null;
    readonly actionKind?: string | null;
    readonly actionParams?: Record<string, unknown>;
    readonly vlmInterpretFn?: ((ctx: {
      readonly observation: MultimodalObservation;
      readonly goal: string;
      readonly deterministicInterpretation: InterpretationResult;
    }) => Promise<Record<string, unknown>> | Record<string, unknown>) | null;
    readonly compoundedGrounding?: Record<string, unknown> | null;
    readonly forceVlm?: boolean;
    readonly minDeterministicConfidence?: number;
  },
): Promise<InterpretationResult>;

export function matchProtectedOrigin(rawUrlOrOrigin: string): string | null;

export function authorizeMultimodalActuation(input: {
  readonly observation: MultimodalObservation;
  readonly targetElement: NormalizedElement;
  readonly actionKind: string;
  readonly capability?: Record<string, unknown> | null;
  readonly authority?: Record<string, unknown> | null;
  readonly authorityEngine?: unknown;
  readonly actionDerivedFromUntrustedSignal?: boolean;
  readonly ownerApprovedExplicitly?: boolean;
  readonly preconditions?: ((ctx: Record<string, unknown>) => boolean | { ok: boolean; code?: string; reason?: string } | Promise<boolean | { ok: boolean; code?: string; reason?: string }>) | null;
  readonly minOpacity?: number;
  readonly minTargetPx?: number;
  readonly requireNonBlankVisual?: boolean;
}): Promise<{
  readonly ok: boolean;
  readonly code: string;
  readonly authorityScope?: string;
  readonly protectedOrigin?: string;
  readonly interceptingSelector?: string;
  readonly reason: string | null;
}>;

export function emitPostActionWitness(input: {
  readonly preObservation: MultimodalObservation;
  readonly postObservation: MultimodalObservation;
  readonly targetSelector: string;
  readonly actionKind: string;
  readonly goal: string;
  readonly capabilityId?: string | null;
  readonly authorityScope?: string;
  readonly stageTicket?: unknown;
  readonly expectedPostcondition?: unknown;
  readonly stateRuntime?: unknown;
  readonly signingKeys?: unknown;
  readonly nowMs?: number;
}): Promise<{
  readonly ok: boolean;
  readonly code: string;
  readonly reason: string | null;
  readonly receipt: WitnessReceipt;
  readonly stateTransition: unknown;
}>;

export class B7NonceLedger {
  constructor(options?: { readonly maxEntries?: number });
  hasConsumed(nonce: string): boolean;
  consume(nonce: string, nowMs?: number): { readonly ok: boolean; readonly code?: string; readonly consumedAtMs?: number };
}

export class MediaArena {
  readonly size: number;
  has(mediaSha256: string): boolean;
  getRef(mediaSha256: string): Record<string, unknown> | null;
  putRasterRgba8(input: {
    readonly rgbaBytes: Uint8Array | Buffer;
    readonly widthPx: number;
    readonly heightPx: number;
    readonly dprMilli?: number;
    readonly colorSpace?: string;
    readonly sourceOrigin?: string;
    readonly proceduralFixtureSeed?: string | null;
    readonly rawContainerBytesForMetadataScan?: Uint8Array | Buffer | null;
  }): Record<string, unknown>;
  computeRegionStats(
    mediaSha256: string,
    region?: { readonly xPx?: number; readonly yPx?: number; readonly widthPx?: number | null; readonly heightPx?: number | null },
  ): Record<string, unknown>;
}

