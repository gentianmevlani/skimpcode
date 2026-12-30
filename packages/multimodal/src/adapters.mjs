/**
 * Unified Environment Adapters for `@islx/multimodal` (`src/adapters.mjs`).
 *
 * Exposes a single observation/execution surface consumed identically by all 7 lifecycle
 * stages (`Observe -> Interpret -> Resolve -> Authorize -> Execute -> Witness -> Compound`):
 *   - `BrowserEnvironmentAdapter` (in-memory & live DOM/RGBA frame adapter)
 *   - `SpatialSceneEnvironmentAdapter` (3D entity-transform/affordance adapter)
 */

import {
  MEDIA_REF_SCHEMA,
  MediaArena,
  computeRelativeLuminanceU1e6,
  computeWcagContrastMilli,
  renderSyntheticUiFrame,
} from './internal/browser-witness-runtime.mjs';
import { canonicalJson, sha256Hex } from './internal/crypto-canon.mjs';

function parseUrlSafe(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    return { ok: true, origin: u.origin, host: u.hostname.toLowerCase(), href: u.href };
  } catch {
    return { ok: false, origin: 'null', host: '', href: String(rawUrl || '') };
  }
}

function clampRectToFrame(rect, frameWidth, frameHeight) {
  const xPx = Math.trunc(rect.xPx ?? 0);
  const yPx = Math.trunc(rect.yPx ?? 0);
  const widthPx = Math.trunc(rect.widthPx ?? 0);
  const heightPx = Math.trunc(rect.heightPx ?? 0);
  const cx0 = Math.max(0, xPx);
  const cy0 = Math.max(0, yPx);
  const cx1 = Math.min(frameWidth, xPx + widthPx);
  const cy1 = Math.min(frameHeight, yPx + heightPx);
  const cw = Math.max(0, cx1 - cx0);
  const ch = Math.max(0, cy1 - cy0);
  const completelyOutside = cw <= 0 || ch <= 0;
  const partiallyClipped = xPx < 0 || yPx < 0 || xPx + widthPx > frameWidth || yPx + heightPx > frameHeight;
  return {
    raw: { xPx, yPx, widthPx, heightPx },
    clamped: { xPx: cx0, yPx: cy0, widthPx: cw, heightPx: ch },
    completelyOutside,
    partiallyClipped,
  };
}

/**
 * Normalizes any raw adapter observation into the canonical multimodal `Observation`
 * containing `islx.media-ref/v1`, `dHash64`, `patchPixelSha256`, WCAG contrast, and `structuralStateHash`.
 */
export function normalizeAndEnrichObservation(rawObs) {
  if (!rawObs || typeof rawObs !== 'object') {
    throw new Error('EnvironmentAdapter.observe() must return an observation object.');
  }

  const widthPx = Math.max(1, Math.trunc(rawObs.widthPx || rawObs.mediaRef?.widthPx || 400));
  const heightPx = Math.max(1, Math.trunc(rawObs.heightPx || rawObs.mediaRef?.heightPx || 300));
  const dprMilli = Math.max(250, Math.trunc(rawObs.dprMilli || rawObs.mediaRef?.dprMilli || 1_000));
  const pageUrl = String(rawObs.pageUrl || rawObs.sceneUrl || 'https://app.islx.local/');
  const parsedUrl = parseUrlSafe(pageUrl);
  const origin = String(rawObs.origin || (parsedUrl.ok && parsedUrl.origin !== 'null' ? parsedUrl.origin : 'workspace-local'));

  const mediaArena = rawObs.mediaArena instanceof MediaArena ? rawObs.mediaArena : new MediaArena();
  let mediaRef = rawObs.mediaRef || null;

  if (!mediaRef || !mediaArena.has(mediaRef.mediaSha256)) {
    const rgbaBytes = rawObs.rgbaBytes;
    if (!rgbaBytes) {
      throw new Error('Observation missing both registered `mediaRef` and `rgbaBytes`.');
    }
    mediaRef = mediaArena.putRasterRgba8({
      rgbaBytes,
      widthPx,
      heightPx,
      dprMilli,
      colorSpace: rawObs.colorSpace || 'srgb',
      sourceOrigin: origin,
      proceduralFixtureSeed: rawObs.proceduralFixtureSeed ?? null,
    });
  }

  const frameStats = mediaArena.computeRegionStats(mediaRef.mediaSha256, {
    xPx: 0,
    yPx: 0,
    widthPx: mediaRef.widthPx,
    heightPx: mediaRef.heightPx,
  });

  const viewport = {
    scrollX: Math.trunc(rawObs.viewport?.scrollX ?? 0),
    scrollY: Math.trunc(rawObs.viewport?.scrollY ?? 0),
    viewportWidth: Math.trunc(rawObs.viewport?.viewportWidth ?? Math.round((widthPx * 1000) / dprMilli)),
    viewportHeight: Math.trunc(rawObs.viewport?.viewportHeight ?? Math.round((heightPx * 1000) / dprMilli)),
  };

  const rawElements = Array.isArray(rawObs.elements) ? rawObs.elements : [];
  const elements = rawElements.map((el, index) => {
    const selector = String(el.selector || el.id || el.entityId || `element-${index}`);
    const cssBox = el.cssBox || {
      xCssPx: Number(((el.bounds?.xPx ?? 0) * 1000) / dprMilli),
      yCssPx: Number(((el.bounds?.yPx ?? 0) * 1000) / dprMilli),
      widthCssPx: Number(((el.bounds?.widthPx ?? 0) * 1000) / dprMilli),
      heightCssPx: Number(((el.bounds?.heightPx ?? 0) * 1000) / dprMilli),
    };
    const rawBounds = el.bounds || {
      xPx: Math.trunc((Math.round(cssBox.xCssPx * 1000) * dprMilli) / 1_000_000),
      yPx: Math.trunc((Math.round(cssBox.yCssPx * 1000) * dprMilli) / 1_000_000),
      widthPx: Math.trunc((Math.round(cssBox.widthCssPx * 1000) * dprMilli) / 1_000_000),
      heightPx: Math.trunc((Math.round(cssBox.heightCssPx * 1000) * dprMilli) / 1_000_000),
    };

    const rectCheck = clampRectToFrame(rawBounds, mediaRef.widthPx, mediaRef.heightPx);
    let visualPatch = null;
    if (!rectCheck.completelyOutside && rectCheck.clamped.widthPx >= 1 && rectCheck.clamped.heightPx >= 1) {
      const stats = mediaArena.computeRegionStats(mediaRef.mediaSha256, rectCheck.clamped);
      if (stats.ok) {
        visualPatch = {
          dHash64Hex: stats.dHash64Hex,
          patchPixelSha256: stats.patchPixelSha256,
          lumaHistogramDigest: stats.lumaHistogramDigest,
          peakContrastMilli: stats.peakContrastMilli,
          lumaSpreadU1e6: stats.lumaSpreadU1e6,
          minLumaU1e6: stats.minLumaU1e6,
          maxLumaU1e6: stats.maxLumaU1e6,
          meanLumaU1e6: stats.meanLumaU1e6,
          isVisuallyBlank: stats.isVisuallyBlank,
        };
      }
    }
    if (!visualPatch) {
      visualPatch = {
        dHash64Hex: '0000000000000000',
        patchPixelSha256: sha256Hex(`empty:${selector}`),
        lumaHistogramDigest: sha256Hex('[]'),
        peakContrastMilli: 1_000,
        lumaSpreadU1e6: 0,
        minLumaU1e6: 0,
        maxLumaU1e6: 0,
        meanLumaU1e6: 0,
        isVisuallyBlank: true,
      };
    }

    // Also compute explicit fg/bg WCAG contrast if color hints exist and exceed patch spread
    let wcagContrastMilli = visualPatch.peakContrastMilli;
    if (Array.isArray(el.fillRgb) && Array.isArray(el.glyphRgb)) {
      const fgLum = computeRelativeLuminanceU1e6(el.glyphRgb[0], el.glyphRgb[1], el.glyphRgb[2]);
      const bgLum = computeRelativeLuminanceU1e6(el.fillRgb[0], el.fillRgb[1], el.fillRgb[2]);
      const explicitContrast = computeWcagContrastMilli(fgLum, bgLum);
      if (explicitContrast > wcagContrastMilli) {
        wcagContrastMilli = explicitContrast;
      }
    }

    const visIn = el.visibility || {};
    const opacity = Number(el.opacity ?? visIn.opacity ?? 1);
    const pointerEvents = String(el.pointerEvents ?? visIn.pointerEvents ?? 'auto').toLowerCase();
    const visible = Boolean(el.visible ?? visIn.visible ?? true);
    const exposed = Boolean(el.exposed ?? visIn.exposed ?? true);
    const offscreen = Boolean(el.offscreen ?? visIn.offscreen ?? rectCheck.completelyOutside);
    const occluded = Boolean(el.occluded ?? visIn.occluded ?? false);
    const clippedByOverflow = Boolean(el.clippedByOverflow ?? visIn.clippedByOverflow ?? rectCheck.partiallyClipped);
    const hitTestTopElementMatchesTarget =
      el.hitTestTopElementMatchesTarget ?? visIn.hitTestTopElementMatchesTarget ?? !occluded;

    const domAnchorDigest =
      el.domAnchorDigest ||
      sha256Hex(
        canonicalJson({
          selector,
          tag: el.tag || el.kind || 'element',
          role: el.role || el.kind || 'interactive',
          label: el.label || '',
        }),
      );

    const stateClone = el.state ? structuredClone(el.state) : {};
    const domStructuralDigest =
      el.domStructuralDigest ||
      sha256Hex(
        canonicalJson({
          selector,
          kind: el.kind || el.tag || 'element',
          role: el.role || 'interactive',
          label: el.label || '',
          state: stateClone,
          spatial3d: el.transform || el.spatial3d || null,
          affordances: el.affordances || [],
        }),
      );

    const computedTransformDigest =
      el.computedTransformDigest ||
      sha256Hex(
        canonicalJson({
          bounds: rectCheck.raw,
          opacity,
          pointerEvents,
          zIndex: el.zIndex ?? 0,
          spatial3d: el.transform || el.spatial3d || null,
        }),
      );

    return {
      id: String(el.id || el.entityId || selector),
      selector,
      kind: String(el.kind || el.tag || 'element'),
      tag: String(el.tag || el.kind || 'element'),
      role: String(el.role || el.kind || 'interactive'),
      label: String(el.label || ''),
      hint: el.hint ? String(el.hint) : null,
      cssBox: structuredClone(cssBox),
      bounds: rectCheck.raw,
      clampedBounds: rectCheck.clamped,
      spatial3d: (el.spatial3d || el.transform) ? structuredClone(el.spatial3d || el.transform) : null,
      visualPatch,
      wcagContrastMilli,
      wcagContrastRatio: Number((wcagContrastMilli / 1_000).toFixed(3)),
      visibility: {
        visible,
        exposed,
        opacity,
        pointerEvents,
        offscreen,
        occluded,
        clippedByOverflow,
        hitTestTopElementMatchesTarget: Boolean(hitTestTopElementMatchesTarget),
        zIndex: Number(el.zIndex ?? visIn.zIndex ?? 0),
      },
      frameId: String(el.frameId || rawObs.frameId || 'main-frame'),
      frameOrigin: el.frameOrigin ? String(el.frameOrigin) : String(rawObs.frameOrigin || origin),
      isCrossOriginFrame: Boolean(el.isCrossOriginFrame ?? rawObs.isCrossOriginFrame ?? false),
      isExternalUntrustedOrigin: Boolean(el.isExternalUntrustedOrigin ?? false),
      affordances: Array.isArray(el.affordances) ? [...el.affordances] : ['click'],
      state: stateClone,
      parentId: el.parentId ? String(el.parentId) : null,
      domAnchorDigest,
      controlIdentityDigest: el.controlIdentityDigest || domAnchorDigest,
      domStructuralDigest,
      eventHandlerDigest: el.eventHandlerDigest || sha256Hex(canonicalJson(el.affordances || ['click'])),
      computedTransformDigest,
    };
  });

  const structuralState = rawObs.structuralState ?? {
    adapterKind: String(rawObs.adapterKind || 'custom'),
    pageUrl,
    origin,
    frameId: String(rawObs.frameId || 'main-frame'),
    documentLifecycleId: String(rawObs.documentLifecycleId || 'doc-v1'),
    navigationSeq: Math.trunc(rawObs.navigationSeq ?? 1),
    viewport,
    elements: elements.map((e) => ({
      selector: e.selector,
      kind: e.kind,
      role: e.role,
      label: e.label,
      bounds: e.bounds,
      spatial3d: e.spatial3d,
      state: e.state,
      visibility: e.visibility,
      affordances: e.affordances,
    })),
  };

  const structuralStateHash = rawObs.structuralStateHash || sha256Hex(canonicalJson(structuralState));

  return {
    observationId: String(rawObs.observationId || `obs-${sha256Hex(canonicalJson({ structuralStateHash, mediaSha256: mediaRef.mediaSha256, ts: rawObs.capturedAtMs || 0 })).slice(0, 16)}`),
    adapterKind: String(rawObs.adapterKind || 'custom'),
    capturedAtMs: Math.trunc(rawObs.capturedAtMs ?? Date.now()),
    pageUrl,
    origin,
    frameId: String(rawObs.frameId || 'main-frame'),
    frameOrigin: String(rawObs.frameOrigin || origin),
    isCrossOriginFrame: Boolean(rawObs.isCrossOriginFrame ?? false),
    documentLifecycleId: String(rawObs.documentLifecycleId || 'doc-v1'),
    navigationSeq: Math.trunc(rawObs.navigationSeq ?? 1),
    dprMilli,
    viewport,
    mediaArena,
    mediaRef,
    frameStats: {
      schema: MEDIA_REF_SCHEMA,
      mediaSha256: mediaRef.mediaSha256,
      framePixelSha256: frameStats.patchPixelSha256,
      dHash64Hex: frameStats.dHash64Hex,
      lumaHistogramDigest: frameStats.lumaHistogramDigest,
      peakContrastMilli: frameStats.peakContrastMilli,
      lumaSpreadU1e6: frameStats.lumaSpreadU1e6,
    },
    elements,
    structuralState,
    structuralStateHash,
    metadata: rawObs.metadata ? { ...rawObs.metadata } : {},
  };
}

/**
 * Browser DOM + RGBA Frame Adapter (`BrowserEnvironmentAdapter`).
 *
 * Operates identically in two modes:
 *   1. In-memory DOM/RGBA simulation (synthesizes deterministic RGBA8 frames via `renderSyntheticUiFrame`
 *      or accepts custom `rgbaBytes`, mutating state/pixels on actuation).
 *   2. Live DOM/RGBA bridge (`liveBridge: { observe(), execute(action) }`) for Chromium/Electron/Playwright.
 */
export class BrowserEnvironmentAdapter {
  constructor({
    pageUrl = 'https://app.islx.local/workspace',
    frameId = 'main-frame',
    frameOrigin = null,
    isCrossOriginFrame = false,
    documentLifecycleId = 'doc-v1',
    navigationSeq = 1,
    widthPx = 640,
    heightPx = 400,
    dprMilli = 1_000,
    bgRgb = [248, 250, 252],
    viewport = null,
    elements = [],
    rgbaBytes = null,
    proceduralFixtureSeed = 'browser-in-memory-v1',
    liveBridge = null,
    onAction = null,
  } = {}) {
    this.kind = 'browser';
    this.pageUrl = String(pageUrl);
    const parsed = parseUrlSafe(this.pageUrl);
    this.origin = parsed.ok && parsed.origin !== 'null' ? parsed.origin : 'workspace-local';
    this.frameId = String(frameId);
    this.frameOrigin = frameOrigin ? String(frameOrigin) : this.origin;
    this.isCrossOriginFrame = Boolean(isCrossOriginFrame);
    this.documentLifecycleId = String(documentLifecycleId);
    this.navigationSeq = Math.trunc(navigationSeq);
    this.widthPx = Math.trunc(widthPx);
    this.heightPx = Math.trunc(heightPx);
    this.dprMilli = Math.trunc(dprMilli);
    this.bgRgb = [...bgRgb];
    this.viewport = viewport || {
      scrollX: 0,
      scrollY: 0,
      viewportWidth: Math.round((this.widthPx * 1000) / this.dprMilli),
      viewportHeight: Math.round((this.heightPx * 1000) / this.dprMilli),
    };
    this.proceduralFixtureSeed = proceduralFixtureSeed;
    this.liveBridge = liveBridge;
    this.onAction = onAction;
    this._customRgbaBytes = rgbaBytes ? new Uint8Array(rgbaBytes) : null;
    this._obsSeq = 0;

    this._elements = (elements || []).map((el) => this._cloneElement(el));
  }

  _cloneElement(el) {
    return {
      ...el,
      cssBox: el.cssBox ? { ...el.cssBox } : { xCssPx: 20, yCssPx: 20, widthCssPx: 120, heightCssPx: 40 },
      fillRgb: el.fillRgb ? [...el.fillRgb] : [30, 64, 175],
      glyphRgb: el.glyphRgb ? [...el.glyphRgb] : [255, 255, 255],
      borderRgb: el.borderRgb ? [...el.borderRgb] : [15, 23, 42],
      activeFillRgb: el.activeFillRgb ? [...el.activeFillRgb] : [22, 163, 74],
      affordances: Array.isArray(el.affordances) ? [...el.affordances] : ['click'],
      state: el.state ? structuredClone(el.state) : {},
      visible: el.visible ?? true,
      exposed: el.exposed ?? true,
      opacity: el.opacity ?? 1,
      pointerEvents: el.pointerEvents ?? 'auto',
      offscreen: el.offscreen ?? false,
      occluded: el.occluded ?? false,
      clippedByOverflow: el.clippedByOverflow ?? false,
      hitTestTopElementMatchesTarget: el.hitTestTopElementMatchesTarget ?? true,
      zIndex: el.zIndex ?? 1,
    };
  }

  setElement(selector, patch) {
    const idx = this._elements.findIndex((e) => e.selector === selector || e.id === selector);
    if (idx === -1) {
      this._elements.push(this._cloneElement({ selector, ...patch }));
      return;
    }
    this._elements[idx] = {
      ...this._elements[idx],
      ...patch,
      state: patch.state ? { ...this._elements[idx].state, ...patch.state } : this._elements[idx].state,
      cssBox: patch.cssBox ? { ...this._elements[idx].cssBox, ...patch.cssBox } : this._elements[idx].cssBox,
    };
  }

  navigate(newUrl, { incrementSeq = true } = {}) {
    this.pageUrl = String(newUrl);
    const parsed = parseUrlSafe(this.pageUrl);
    this.origin = parsed.ok && parsed.origin !== 'null' ? parsed.origin : 'workspace-local';
    this.frameOrigin = this.origin;
    if (incrementSeq) {
      this.navigationSeq += 1;
      this.documentLifecycleId = `doc-v${this.navigationSeq}`;
    }
  }

  setFrameRgba(rgbaBytes) {
    this._customRgbaBytes = rgbaBytes ? new Uint8Array(rgbaBytes) : null;
  }

  _renderInMemoryFrame() {
    if (this._customRgbaBytes) {
      return {
        rgbaBytes: new Uint8Array(this._customRgbaBytes),
        widthPx: this.widthPx,
        heightPx: this.heightPx,
        dprMilli: this.dprMilli,
      };
    }

    const sorted = [...this._elements].sort((a, b) => (a.zIndex ?? 0) - (b.zIndex ?? 0));
    const rects = [];
    for (const el of sorted) {
      if (el.visible === false || (el.opacity ?? 1) <= 0.02) continue;
      const box = el.cssBox;
      const xPx = Math.trunc((Math.round(box.xCssPx * 1000) * this.dprMilli) / 1_000_000);
      const yPx = Math.trunc((Math.round(box.yCssPx * 1000) * this.dprMilli) / 1_000_000);
      const widthPx = Math.trunc((Math.round(box.widthCssPx * 1000) * this.dprMilli) / 1_000_000);
      const heightPx = Math.trunc((Math.round(box.heightCssPx * 1000) * this.dprMilli) / 1_000_000);
      if (widthPx <= 0 || heightPx <= 0) continue;

      const isActive = Boolean(el.state?.clicked || el.state?.checked || el.state?.active || el.state?.value);
      rects.push({
        xPx,
        yPx,
        widthPx,
        heightPx,
        fillRgb: isActive ? el.activeFillRgb : el.fillRgb,
        glyphRgb: el.glyphRgb,
        borderRgb: el.borderRgb,
        hasGlyphBand: el.hasGlyphBand !== false,
      });
    }

    return renderSyntheticUiFrame({
      widthPx: this.widthPx,
      heightPx: this.heightPx,
      dprMilli: this.dprMilli,
      bgRgb: this.bgRgb,
      rects,
    });
  }

  async observe(context = {}) {
    if (this.liveBridge && typeof this.liveBridge.observe === 'function') {
      const liveObs = await this.liveBridge.observe(context);
      return normalizeAndEnrichObservation({
        adapterKind: 'browser',
        ...liveObs,
      });
    }

    this._obsSeq += 1;
    const frame = this._renderInMemoryFrame();
    const mediaArena = new MediaArena();
    const mediaRef = mediaArena.putRasterRgba8({
      rgbaBytes: frame.rgbaBytes,
      widthPx: frame.widthPx,
      heightPx: frame.heightPx,
      dprMilli: frame.dprMilli,
      colorSpace: 'srgb',
      sourceOrigin: this.origin,
      proceduralFixtureSeed: this.proceduralFixtureSeed,
    });

    return normalizeAndEnrichObservation({
      observationId: `browser-obs-${this._obsSeq}-${mediaRef.mediaSha256.slice(0, 8)}`,
      adapterKind: 'browser',
      capturedAtMs: context.nowMs ?? Date.now(),
      pageUrl: this.pageUrl,
      origin: this.origin,
      frameId: this.frameId,
      frameOrigin: this.frameOrigin,
      isCrossOriginFrame: this.isCrossOriginFrame,
      documentLifecycleId: this.documentLifecycleId,
      navigationSeq: this.navigationSeq,
      widthPx: this.widthPx,
      heightPx: this.heightPx,
      dprMilli: this.dprMilli,
      viewport: this.viewport,
      mediaArena,
      mediaRef,
      elements: this._elements,
      metadata: { obsSeq: this._obsSeq },
    });
  }

  async execute(action) {
    if (this.liveBridge && typeof this.liveBridge.execute === 'function') {
      return await this.liveBridge.execute(action);
    }

    const { targetSelector, actionKind = 'click', params = {} } = action || {};
    const target = this._elements.find((e) => e.selector === targetSelector || e.id === targetSelector);
    if (!target) {
      return { ok: false, code: 'EXECUTION_TARGET_NOT_FOUND', reason: `Target "${targetSelector}" not found in DOM.` };
    }

    const prevState = structuredClone(target.state);
    if (actionKind === 'click' || actionKind === 'submit') {
      target.state.clicked = true;
      target.state.clickCount = (target.state.clickCount || 0) + 1;
      target.state.lastAction = actionKind;
    } else if (actionKind === 'toggle') {
      target.state.checked = !target.state.checked;
      target.state.active = !target.state.active;
      target.state.lastAction = actionKind;
    } else if (actionKind === 'type' || actionKind === 'fill') {
      target.state.value = String(params.value ?? params.text ?? '');
      target.state.lastAction = actionKind;
    } else if (actionKind === 'focus') {
      target.state.focused = true;
      target.state.lastAction = actionKind;
    } else {
      target.state[actionKind] = true;
      target.state.lastAction = actionKind;
    }

    if (typeof target.onAction === 'function') {
      await target.onAction({ target, actionKind, params, adapter: this });
    }
    if (typeof this.onAction === 'function') {
      await this.onAction({ target, actionKind, params, adapter: this });
    }

    return {
      ok: true,
      code: 'BROWSER_ACTION_EXECUTED',
      targetSelector: target.selector,
      actionKind,
      prevState,
      nextState: structuredClone(target.state),
    };
  }
}

/**
 * 3D Spatial Scene Adapter (`SpatialSceneEnvironmentAdapter`).
 *
 * Projects 3D world entities + camera transforms into the exact same normalized `Observation`
 * schema (`islx.media-ref/v1`, `dHash64`, `patchPixelSha256`, WCAG contrast, bounds, affordances)
 * so the 7-stage perception-to-execution lifecycle operates identically over 3D scenes with zero
 * intelligence-layer changes.
 */
export class SpatialSceneEnvironmentAdapter {
  constructor({
    sceneId = 'spatial-lab-01',
    sceneUrl = null,
    origin = null,
    widthPx = 640,
    heightPx = 400,
    dprMilli = 1_000,
    bgRgb = [15, 23, 42],
    camera = null,
    entities = [],
    proceduralFixtureSeed = 'spatial-scene-v1',
    onAction = null,
  } = {}) {
    this.kind = 'spatial_3d';
    this.sceneId = String(sceneId);
    this.pageUrl = String(sceneUrl || `https://spatial.islx.local/scenes/${this.sceneId}`);
    const parsed = parseUrlSafe(this.pageUrl);
    this.origin = origin ? String(origin) : (parsed.ok && parsed.origin !== 'null' ? parsed.origin : 'workspace-local');
    this.widthPx = Math.trunc(widthPx);
    this.heightPx = Math.trunc(heightPx);
    this.dprMilli = Math.trunc(dprMilli);
    this.bgRgb = [...bgRgb];
    this.camera = {
      position: [0, 1.5, 8],
      lookAt: [0, 0, 0],
      focalLengthPx: 420,
      ...(camera || {}),
    };
    this.proceduralFixtureSeed = proceduralFixtureSeed;
    this.onAction = onAction;
    this._obsSeq = 0;
    this._sceneEpoch = 1;
    this._entities = (entities || []).map((ent) => this._cloneEntity(ent));
  }

  _cloneEntity(ent) {
    const id = String(ent.entityId || ent.id || ent.selector || 'entity');
    const transform = ent.transform || {};
    return {
      ...ent,
      entityId: id,
      id,
      selector: String(ent.selector || `entity:${id}`),
      kind: String(ent.kind || 'prop'),
      role: String(ent.role || ent.kind || 'spatial_object'),
      label: String(ent.label || id),
      transform: {
        position: [...(transform.position || [0, 0, 0])],
        rotation: [...(transform.rotation || [0, 0, 0])],
        scale: [...(transform.scale || [1, 1, 1])],
      },
      size: [...(ent.size || [1.2, 1.2, 1.2])],
      colorRgb: [...(ent.colorRgb || [59, 130, 246])],
      activeColorRgb: [...(ent.activeColorRgb || [16, 185, 129])],
      accentRgb: [...(ent.accentRgb || [248, 250, 252])],
      borderRgb: [...(ent.borderRgb || [226, 232, 240])],
      affordances: Array.isArray(ent.affordances) ? [...ent.affordances] : ['activate', 'inspect'],
      state: ent.state ? structuredClone(ent.state) : { active: false },
      visible: ent.visible ?? true,
      exposed: ent.exposed ?? true,
      opacity: ent.opacity ?? 1,
      pointerEvents: ent.pointerEvents ?? 'auto',
      occluded: ent.occluded ?? false,
      hitTestTopElementMatchesTarget: ent.hitTestTopElementMatchesTarget ?? true,
    };
  }

  setEntity(entityIdOrSelector, patch) {
    const idx = this._entities.findIndex(
      (e) => e.entityId === entityIdOrSelector || e.selector === entityIdOrSelector,
    );
    if (idx === -1) {
      this._entities.push(this._cloneEntity({ entityId: entityIdOrSelector, ...patch }));
      return;
    }
    const prev = this._entities[idx];
    this._entities[idx] = {
      ...prev,
      ...patch,
      transform: patch.transform
        ? {
            position: [...(patch.transform.position || prev.transform.position)],
            rotation: [...(patch.transform.rotation || prev.transform.rotation)],
            scale: [...(patch.transform.scale || prev.transform.scale)],
          }
        : prev.transform,
      state: patch.state ? { ...prev.state, ...patch.state } : prev.state,
    };
  }

  _projectEntity(ent) {
    const [cx, cy, cz] = this.camera.position;
    const [lx, ly, lz] = this.camera.lookAt;
    const [ex, ey, ez] = ent.transform.position;
    const [sx, sy] = ent.transform.scale;
    const [wWorld, hWorld] = ent.size;

    // Simple camera-relative coordinates (camera looks along -Z toward lookAt)
    const dirZ = cz - lz >= 0 ? 1 : -1;
    const dx = ex - (cx + (lx - cx) * 0.25);
    const dy = ey - (cy + (ly - cy) * 0.25);
    const depth = Math.max(0.25, (cz - ez) * dirZ);
    const behindCamera = (cz - ez) * dirZ <= 0.1;

    const f = this.camera.focalLengthPx;
    const projW = Math.max(8, Math.round(((wWorld * sx) / depth) * f));
    const projH = Math.max(8, Math.round(((hWorld * sy) / depth) * f));
    const centerX = Math.round(this.widthPx / 2 + (dx / depth) * f);
    const centerY = Math.round(this.heightPx / 2 - (dy / depth) * f);
    const xPx = Math.round(centerX - projW / 2);
    const yPx = Math.round(centerY - projH / 2);

    const outOfFrustum =
      behindCamera || xPx + projW <= 0 || yPx + projH <= 0 || xPx >= this.widthPx || yPx >= this.heightPx;

    return {
      depth,
      behindCamera,
      outOfFrustum,
      bounds: { xPx, yPx, widthPx: projW, heightPx: projH },
    };
  }

  async observe(context = {}) {
    this._obsSeq += 1;
    const projectedList = this._entities.map((ent) => {
      const proj = this._projectEntity(ent);
      const isActive = Boolean(ent.state?.active || ent.state?.open || ent.state?.engaged || ent.state?.grabbed);
      const fillRgb = isActive ? ent.activeColorRgb : ent.colorRgb;
      return {
        ent,
        proj,
        fillRgb,
      };
    });

    // Painter's algorithm (farther depth rendered first)
    const renderOrder = [...projectedList].sort((a, b) => b.proj.depth - a.proj.depth);
    const rects = [];
    for (const item of renderOrder) {
      if (item.ent.visible === false || item.proj.outOfFrustum || (item.ent.opacity ?? 1) <= 0.02) continue;
      rects.push({
        xPx: item.proj.bounds.xPx,
        yPx: item.proj.bounds.yPx,
        widthPx: item.proj.bounds.widthPx,
        heightPx: item.proj.bounds.heightPx,
        fillRgb: item.fillRgb,
        glyphRgb: item.ent.accentRgb,
        borderRgb: item.ent.borderRgb,
        hasGlyphBand: true,
      });
    }

    const frame = renderSyntheticUiFrame({
      widthPx: this.widthPx,
      heightPx: this.heightPx,
      dprMilli: this.dprMilli,
      bgRgb: this.bgRgb,
      rects,
    });

    const mediaArena = new MediaArena();
    const mediaRef = mediaArena.putRasterRgba8({
      rgbaBytes: frame.rgbaBytes,
      widthPx: frame.widthPx,
      heightPx: frame.heightPx,
      dprMilli: frame.dprMilli,
      colorSpace: 'srgb',
      sourceOrigin: this.origin,
      proceduralFixtureSeed: this.proceduralFixtureSeed,
    });

    const elements = projectedList.map(({ ent, proj, fillRgb }) => ({
      id: ent.entityId,
      selector: ent.selector,
      kind: ent.kind,
      tag: ent.kind,
      role: ent.role,
      label: ent.label,
      bounds: proj.bounds,
      cssBox: {
        xCssPx: (proj.bounds.xPx * 1000) / this.dprMilli,
        yCssPx: (proj.bounds.yPx * 1000) / this.dprMilli,
        widthCssPx: (proj.bounds.widthPx * 1000) / this.dprMilli,
        heightCssPx: (proj.bounds.heightPx * 1000) / this.dprMilli,
      },
      transform: ent.transform,
      spatial3d: {
        position: [...ent.transform.position],
        rotation: [...ent.transform.rotation],
        scale: [...ent.transform.scale],
        distanceFromCamera: Number(proj.depth.toFixed(4)),
      },
      fillRgb,
      glyphRgb: ent.accentRgb,
      affordances: ent.affordances,
      state: ent.state,
      parentId: ent.parentId || null,
      visible: ent.visible,
      exposed: ent.exposed,
      opacity: ent.opacity,
      pointerEvents: ent.pointerEvents,
      offscreen: ent.offscreen ?? proj.outOfFrustum,
      occluded: ent.occluded,
      hitTestTopElementMatchesTarget: ent.hitTestTopElementMatchesTarget,
      frameOrigin: ent.frameOrigin || this.origin,
      isCrossOriginFrame: Boolean(ent.isCrossOriginFrame),
      isExternalUntrustedOrigin: Boolean(ent.isExternalUntrustedOrigin),
      zIndex: Math.round(1000 - proj.depth * 10),
    }));

    return normalizeAndEnrichObservation({
      observationId: `spatial-obs-${this._obsSeq}-${mediaRef.mediaSha256.slice(0, 8)}`,
      adapterKind: 'spatial_3d',
      capturedAtMs: context.nowMs ?? Date.now(),
      pageUrl: this.pageUrl,
      origin: this.origin,
      frameId: `scene-${this.sceneId}`,
      frameOrigin: this.origin,
      isCrossOriginFrame: false,
      documentLifecycleId: `scene-epoch-${this._sceneEpoch}`,
      navigationSeq: this._sceneEpoch,
      widthPx: this.widthPx,
      heightPx: this.heightPx,
      dprMilli: this.dprMilli,
      viewport: {
        scrollX: 0,
        scrollY: 0,
        viewportWidth: this.widthPx,
        viewportHeight: this.heightPx,
      },
      mediaArena,
      mediaRef,
      elements,
      metadata: { sceneId: this.sceneId, camera: this.camera, obsSeq: this._obsSeq },
    });
  }

  async execute(action) {
    const { targetSelector, actionKind = 'activate', params = {} } = action || {};
    const ent = this._entities.find(
      (e) => e.selector === targetSelector || e.entityId === targetSelector || e.id === targetSelector,
    );
    if (!ent) {
      return {
        ok: false,
        code: 'SPATIAL_ENTITY_NOT_FOUND',
        reason: `3D entity "${targetSelector}" not found in scene "${this.sceneId}".`,
      };
    }

    const prevState = structuredClone(ent.state);
    const prevTransform = structuredClone(ent.transform);

    if (actionKind === 'activate' || actionKind === 'click') {
      ent.state.active = true;
      ent.state.activatedCount = (ent.state.activatedCount || 0) + 1;
      ent.state.lastAction = actionKind;
    } else if (actionKind === 'toggle') {
      ent.state.active = !ent.state.active;
      ent.state.lastAction = actionKind;
    } else if (actionKind === 'open') {
      ent.state.open = true;
      ent.state.active = true;
      ent.transform.rotation[1] = Number((ent.transform.rotation[1] + Math.PI / 2).toFixed(4));
      ent.state.lastAction = actionKind;
    } else if (actionKind === 'move' || actionKind === 'translate') {
      const delta = params.delta || [0.5, 0, 0];
      if (Array.isArray(params.position)) {
        ent.transform.position = [...params.position];
      } else {
        ent.transform.position = [
          ent.transform.position[0] + (delta[0] ?? 0),
          ent.transform.position[1] + (delta[1] ?? 0),
          ent.transform.position[2] + (delta[2] ?? 0),
        ];
      }
      ent.state.moved = true;
      ent.state.lastAction = actionKind;
    } else if (actionKind === 'rotate') {
      const delta = params.delta || [0, 0.7854, 0];
      ent.transform.rotation = [
        ent.transform.rotation[0] + (delta[0] ?? 0),
        ent.transform.rotation[1] + (delta[1] ?? 0),
        ent.transform.rotation[2] + (delta[2] ?? 0),
      ];
      ent.state.rotated = true;
      ent.state.lastAction = actionKind;
    } else if (actionKind === 'grab') {
      ent.state.grabbed = true;
      ent.state.active = true;
      ent.state.lastAction = actionKind;
    } else {
      ent.state[actionKind] = true;
      ent.state.lastAction = actionKind;
    }

    if (typeof ent.onAction === 'function') {
      await ent.onAction({ entity: ent, actionKind, params, adapter: this });
    }
    if (typeof this.onAction === 'function') {
      await this.onAction({ entity: ent, actionKind, params, adapter: this });
    }

    return {
      ok: true,
      code: 'SPATIAL_ACTION_EXECUTED',
      targetSelector: ent.selector,
      actionKind,
      prevState,
      nextState: structuredClone(ent.state),
      prevTransform,
      nextTransform: structuredClone(ent.transform),
    };
  }
}
