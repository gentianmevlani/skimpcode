/**
 * Ability 5: `studio3d.visual_witness` (`deterministic`, `read_only`)
 *
 * Integrates directly with `@islx/multimodal` (`BrowserEnvironmentAdapter` +
 * `SpatialSceneEnvironmentAdapter` + `emitPostActionWitness` + `verifyWitnessReceipt`) to:
 *   1. Verify non-blank WebGL / 3D frame luminance variance (`lumaSpreadU1e6 >= 5_000`)
 *   2. Verify WCAG CTA contrast over the rendered 3D canvas (`>= 4.5:1`)
 *   3. Verify interactive CTA hit-test reachability (no canvas z-index / pointer-event occlusion)
 *   4. Emit and verify a signed `islx.b7.visual-actuation-stage/v2` witness receipt
 */
import {
  BrowserEnvironmentAdapter,
  SpatialSceneEnvironmentAdapter,
  VISUAL_WITNESS_STAGE_SCHEMA,
  emitPostActionWitness,
  verifyWitnessReceipt,
} from '../../../multimodal/src/index.mjs';
import {
  computeRelativeLuminanceU1e6,
  computeWcagContrastMilli,
} from '../../../multimodal/src/internal/browser-witness-runtime.mjs';
import { sha256Hex } from '../pack-schema.mjs';
import { runStudio3dBlueprint } from './blueprint.mjs';
import { runStudio3dScaffoldLanding } from './scaffold-landing.mjs';

function parseCssVars(css) {
  const vars = new Map();
  const re = /(--[a-z0-9-_]+)\s*:\s*([^;!}]+)/gi;
  let m;
  while ((m = re.exec(String(css || ''))) !== null) {
    vars.set(m[1].trim().toLowerCase(), m[2].trim());
  }
  return vars;
}

function resolveCssValue(rawVal, cssVars, depth = 0) {
  if (!rawVal || typeof rawVal !== 'string' || depth > 5) return rawVal;
  const trimmed = rawVal.trim();
  const varMatch = trimmed.match(/^var\(\s*(--[a-z0-9-_]+)\s*(?:,\s*([^)]+))?\)$/i);
  if (!varMatch) return trimmed;
  const key = varMatch[1].trim().toLowerCase();
  const resolved = cssVars.get(key) ?? varMatch[2]?.trim() ?? null;
  if (!resolved) return null;
  return resolveCssValue(resolved, cssVars, depth + 1);
}

function parseColorToRgb(colorStr) {
  if (!colorStr || typeof colorStr !== 'string') return null;
  const trimmed = colorStr.trim();
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/i);
  if (rgbMatch) {
    return [
      Math.max(0, Math.min(255, Number(rgbMatch[1]))),
      Math.max(0, Math.min(255, Number(rgbMatch[2]))),
      Math.max(0, Math.min(255, Number(rgbMatch[3]))),
    ];
  }
  const clean = trimmed.replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16),
      parseInt(clean.slice(2, 4), 16),
      parseInt(clean.slice(4, 6), 16),
    ];
  }
  return null;
}

function extractRuleBlock(css, selectorRegex) {
  const m = String(css || '').match(new RegExp(`${selectorRegex}[^{]*\\{([^}]*)\\}`, 'is'));
  return m ? m[1] : '';
}

function extractCssProp(block, propName) {
  const m = String(block || '').match(new RegExp(`(?:^|;|\\s)${propName}\\s*:\\s*([^;!}]+)`, 'im'));
  return m ? m[1].trim() : null;
}

function projectDomFromArtifacts({ html = '', css = '', sirManifest = null, blankFrame = false, widthPx = 1280, heightPx = 800 }) {
  const cssVars = parseCssVars(css);
  const hasCanvas = /<canvas\b/i.test(html);
  const stageBlock = extractRuleBlock(css, '(?:\\.mr-stage-layer|#meridian-stage-canvas|canvas)');
  const ctaBlock = extractRuleBlock(css, '(?:\\.mr-cta-primary|button|\\.cta)');
  const appBlock = extractRuleBlock(css, '(?:\\.mr-app|main)');

  const canvasPointerEvents = extractCssProp(stageBlock, 'pointer-events') || 'auto';
  const canvasZRaw = Number(extractCssProp(stageBlock, 'z-index'));
  const canvasZ = Number.isFinite(canvasZRaw) ? canvasZRaw : 1;
  const ctaZRaw = Number(extractCssProp(ctaBlock, 'z-index'));
  const appZRaw = Number(extractCssProp(appBlock, 'z-index'));
  const effectiveCtaZ = Number.isFinite(ctaZRaw) ? ctaZRaw : Number.isFinite(appZRaw) ? appZRaw : 0;

  const canvasFullScreen =
    /(?:position\s*:\s*fixed|position\s*:\s*absolute)/i.test(stageBlock) &&
    /(?:inset\s*:\s*0|100vw|100vh|width\s*:\s*100%)/i.test(stageBlock);

  const canvasOccludesCta =
    hasCanvas &&
    canvasPointerEvents.toLowerCase() !== 'none' &&
    (canvasFullScreen || canvasZ >= effectiveCtaZ);

  const rawFill = extractCssProp(ctaBlock, 'background-color') || extractCssProp(ctaBlock, 'background');
  const rawGlyph = extractCssProp(ctaBlock, 'color');
  const resolvedFill = resolveCssValue(rawFill, cssVars);
  const resolvedGlyph = resolveCssValue(rawGlyph, cssVars);
  const fillRgb = parseColorToRgb(resolvedFill) || [16, 185, 129]; // Meridian emerald default if no rule present
  const glyphRgb = parseColorToRgb(resolvedGlyph) || [5, 6, 8]; // Obsidian ink default if no rule present
  const resolvedBg = resolveCssValue(cssVars.get('--bg-void') ? 'var(--bg-void)' : null, cssVars);
  const bgRgb = parseColorToRgb(resolvedBg) || [5, 6, 8];

  const ctaMatch = html.match(/<(?:a|button)\b[^>]*data-islx-cta=["']primary["'][^>]*>([\s\S]*?)<\/(?:a|button)>/i) ||
    html.match(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/i);
  const ctaLabel = ctaMatch ? ctaMatch[1].replace(/<[^>]+>/g, '').trim() : 'Launch Verified Stage';

  const ctaPointerDisabled = (extractCssProp(ctaBlock, 'pointer-events') || 'auto').toLowerCase() === 'none';

  const elements = [
    {
      id: 'primary-cta',
      selector: '[data-islx-cta="primary"]',
      kind: 'button',
      role: 'button',
      label: ctaLabel || 'Primary CTA',
      cssBox: { xCssPx: 48, yCssPx: 260, widthCssPx: 200, heightCssPx: 48 },
      fillRgb,
      glyphRgb,
      borderRgb: fillRgb,
      activeFillRgb: [56, 189, 248],
      affordances: ['click', 'focus'],
      visible: true,
      exposed: true,
      opacity: 1,
      pointerEvents: ctaPointerDisabled ? 'none' : 'auto',
      occluded: canvasOccludesCta,
      hitTestTopElementMatchesTarget: !canvasOccludesCta && !ctaPointerDisabled,
      zIndex: effectiveCtaZ || 12,
    },
  ];

  const entities = (sirManifest?.entities || []).length > 0
    ? sirManifest.entities.map((ent, idx) => ({
        entityId: ent.entityId || `sir-entity-${idx}`,
        selector: `entity:${ent.entityId || `sir-entity-${idx}`}`,
        kind: ent.kind || 'mesh_cluster',
        role: ent.role || 'spatial_object',
        label: ent.label || ent.entityId || `Entity ${idx}`,
        transform: ent.transform || { position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] },
        size: [1.4, 1.4, 1.4],
        colorRgb: idx === 0 ? [16, 185, 129] : [56, 189, 248],
        activeColorRgb: [248, 250, 252],
        accentRgb: [244, 247, 251],
        affordances: ent.affordances || ['activate', 'inspect'],
      }))
    : [
        {
          entityId: 'meridian-hero-prism',
          selector: 'entity:meridian-hero-prism',
          kind: 'mesh_cluster',
          role: 'focal_subject',
          label: 'Meridian Focal Prism',
          transform: { position: [0, 0.2, 0], rotation: [0.15, 0.45, 0], scale: [1.25, 1.25, 1.25] },
          size: [1.4, 1.4, 1.4],
          colorRgb: [16, 185, 129],
          activeColorRgb: [56, 189, 248],
          accentRgb: [244, 247, 251],
          affordances: ['activate', 'inspect'],
        },
      ];

  let rgbaBytes = null;
  if (blankFrame) {
    const buf = new Uint8Array(widthPx * heightPx * 4);
    for (let i = 0; i < widthPx * heightPx; i += 1) {
      buf[i * 4] = 5;
      buf[i * 4 + 1] = 6;
      buf[i * 4 + 2] = 8;
      buf[i * 4 + 3] = 255;
    }
    rgbaBytes = buf;
  }

  return { elements, entities, rgbaBytes, bgRgb };
}

export async function runStudio3dVisualWitness(input = {}) {
  const scaffold =
    input.scaffold_landingResult ||
    input.scaffoldResult ||
    input.bundle ||
    input.upstreamOutputs?.['studio3d.scaffold_landing'] ||
    null;

  let bp =
    input.blueprintResult ||
    input.blueprint ||
    input.upstreamOutputs?.['studio3d.blueprint'] ||
    null;

  let html = input.html ?? scaffold?.html ?? scaffold?.files?.['index.html'] ?? null;
  let css = input.css ?? scaffold?.css ?? scaffold?.files?.['styles.css'] ?? null;
  let sirManifest = input.sirManifest ?? scaffold?.sirManifest ?? bp?.sirManifest ?? null;

  const hasDirectInputs =
    Boolean(input.browserAdapter) ||
    Boolean(input.spatialAdapter) ||
    Array.isArray(input.elements) ||
    Array.isArray(input.entities) ||
    Boolean(input.rgbaBytes) ||
    html !== null;

  if (!hasDirectInputs && (input.brief || input.productName || input.domain)) {
    if (!bp) bp = await runStudio3dBlueprint(input);
    const built = await runStudio3dScaffoldLanding({ blueprintResult: bp });
    html = built.html;
    css = built.css;
    sirManifest = built.sirManifest;
  } else if (!hasDirectInputs) {
    throw new Error(
      'studio3d.visual_witness requires browserAdapter/spatialAdapter, elements/entities, html/css, scaffold_landingResult, or brief.',
    );
  }

  const widthPx = input.widthPx ?? 1280;
  const heightPx = input.heightPx ?? 800;
  const dprMilli = input.dprMilli ?? 2_000;

  const projected = projectDomFromArtifacts({
    html: html || '',
    css: css || '',
    sirManifest,
    blankFrame: Boolean(input.blankFrame),
    widthPx,
    heightPx,
  });

  const browserAdapter =
    input.browserAdapter ||
    new BrowserEnvironmentAdapter({
      pageUrl: input.pageUrl || `https://${bp?.product?.domain || 'meridian.islx.dev'}/`,
      widthPx,
      heightPx,
      dprMilli,
      bgRgb: input.bgRgb || projected.bgRgb || [5, 6, 8],
      elements: Array.isArray(input.elements) ? input.elements : projected.elements,
      rgbaBytes: input.rgbaBytes ?? projected.rgbaBytes,
    });

  const spatialAdapter =
    input.spatialAdapter ||
    new SpatialSceneEnvironmentAdapter({
      sceneId: sirManifest?.sceneId || 'meridian-stage-01',
      widthPx,
      heightPx,
      dprMilli,
      bgRgb: input.bgRgb || projected.bgRgb || [5, 6, 8],
      entities: Array.isArray(input.entities) ? input.entities : projected.entities,
    });

  const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const minLumaSpreadU1e6 = Number(input.minLumaSpreadU1e6 ?? 5_000);
  const minWcagContrastRatio = Number(input.minWcagContrastRatio ?? 4.5);

  const preBrowserObs = await browserAdapter.observe({ nowMs, phase: 'visual_witness_pre' });
  const preSpatialObs = await spatialAdapter.observe({ nowMs, phase: 'spatial_witness_pre' });

  const failures = [];

  // 1. Non-blank WebGL / 3D frame luminance variance check
  const browserLumaSpread = preBrowserObs.frameStats?.lumaSpreadU1e6 ?? 0;
  const spatialLumaSpread = preSpatialObs.frameStats?.lumaSpreadU1e6 ?? 0;
  const nonBlankWebglFrame = browserLumaSpread >= minLumaSpreadU1e6 && spatialLumaSpread >= minLumaSpreadU1e6;
  if (!nonBlankWebglFrame) {
    failures.push({
      code: 'BLANK_WEBGL_FRAME',
      detail: `Rendered frame luminance variance too low (browser=${browserLumaSpread}, spatial=${spatialLumaSpread}, min=${minLumaSpreadU1e6}).`,
    });
  }

  // 2. Interactive CTA hit-test reachability (no canvas z-index / pointer-event occlusion)
  const ctaElements = preBrowserObs.elements.filter(
    (el) => el.role === 'button' || el.kind === 'button' || el.affordances.includes('click'),
  );
  const occludedCtas = [];
  for (const el of ctaElements) {
    const v = el.visibility || {};
    const reachable =
      v.visible === true &&
      v.exposed === true &&
      v.offscreen === false &&
      v.occluded === false &&
      v.hitTestTopElementMatchesTarget === true &&
      v.pointerEvents !== 'none';
    if (!reachable) {
      occludedCtas.push(el.selector);
      failures.push({
        code: 'CTA_OCCLUDED_BY_CANVAS_OR_OVERLAY',
        selector: el.selector,
        detail: `Interactive CTA "${el.selector}" failed hit-test reachability (occluded=${v.occluded}, hitTestMatch=${v.hitTestTopElementMatchesTarget}, pointerEvents=${v.pointerEvents}).`,
      });
    }
  }
  const ctaHitTestReachable = ctaElements.length > 0 && occludedCtas.length === 0;
  if (ctaElements.length === 0) {
    failures.push({
      code: 'NO_INTERACTIVE_CTA_FOUND',
      detail: 'No interactive CTA button/control observed in DOM observation.',
    });
  }

  // 3. WCAG CTA contrast over rendered 3D canvas (check both raster contrast & explicit fg/bg token contrast)
  const sourceElementsBySelector = new Map(
    (Array.isArray(input.elements) ? input.elements : projected.elements).map((el) => [el.selector, el]),
  );
  let minCtaContrastRatio = ctaElements.length > 0 ? Infinity : 0;
  for (const el of ctaElements) {
    let ratio = Number(el.wcagContrastRatio ?? 0);
    const srcEl = sourceElementsBySelector.get(el.selector);
    if (Array.isArray(srcEl?.fillRgb) && Array.isArray(srcEl?.glyphRgb)) {
      const fgLum = computeRelativeLuminanceU1e6(srcEl.glyphRgb[0], srcEl.glyphRgb[1], srcEl.glyphRgb[2]);
      const bgLum = computeRelativeLuminanceU1e6(srcEl.fillRgb[0], srcEl.fillRgb[1], srcEl.fillRgb[2]);
      const explicitRatio = Number((computeWcagContrastMilli(fgLum, bgLum) / 1_000).toFixed(3));
      ratio = Math.min(ratio, explicitRatio);
    }
    if (ratio < minCtaContrastRatio) minCtaContrastRatio = ratio;
    if (ratio < minWcagContrastRatio) {
      failures.push({
        code: 'INSUFFICIENT_CTA_WCAG_CONTRAST',
        selector: el.selector,
        detail: `CTA "${el.selector}" WCAG contrast ${ratio}:1 is below required ${minWcagContrastRatio}:1.`,
      });
    }
  }
  if (!Number.isFinite(minCtaContrastRatio)) minCtaContrastRatio = 0;
  const wcagCtaContrastOk = ctaElements.length > 0 && minCtaContrastRatio >= minWcagContrastRatio;

  // 4. Spatial scene entity check
  const spatialSceneObserved = preSpatialObs.elements.length > 0 && spatialLumaSpread >= minLumaSpreadU1e6;

  // 5. Execute verified multimodal probe + emit signed `islx.b7.visual-actuation-stage/v2` witness receipt
  let witnessReceipt = null;
  let witnessVerification = null;
  let b7WitnessSignatureVerified = false;

  if (failures.length === 0 && ctaElements.length > 0) {
    const primaryCta = ctaElements[0];
    const execRes = await browserAdapter.execute({
      targetSelector: primaryCta.selector,
      actionKind: 'click',
      params: { witnessProbe: true },
    });
    if (!execRes?.ok) {
      failures.push({
        code: 'WITNESS_PROBE_EXECUTION_FAILED',
        selector: primaryCta.selector,
        detail: execRes?.reason || 'BrowserEnvironmentAdapter.execute() returned not ok.',
      });
    } else {
      const postBrowserObs = await browserAdapter.observe({ nowMs: nowMs + 1, phase: 'visual_witness_post' });
      const witnessOut = await emitPostActionWitness({
        preObservation: preBrowserObs,
        postObservation: postBrowserObs,
        targetSelector: primaryCta.selector,
        actionKind: 'click',
        goal: 'Verify Meridian 3D CTA reachability and non-blank WebGL stage witness',
        capabilityId: 'studio3d.visual_witness',
        authorityScope: 'read_only',
        expectedPostcondition: { requireAnyDelta: true },
        nowMs: nowMs + 1,
      });
      witnessReceipt = witnessOut.receipt;
      witnessVerification = verifyWitnessReceipt(witnessReceipt);
      b7WitnessSignatureVerified = Boolean(
        witnessOut.ok &&
          witnessVerification?.valid &&
          witnessReceipt?.payload?.schema === VISUAL_WITNESS_STAGE_SCHEMA,
      );
      if (!b7WitnessSignatureVerified) {
        failures.push({
          code: 'B7_WITNESS_VERIFICATION_FAILED',
          detail: witnessOut.reason || witnessVerification?.reason || 'B7 witness receipt verification failed.',
        });
      }
    }
  }

  const passed = failures.length === 0 && b7WitnessSignatureVerified;
  const code = passed ? 'VISUAL_WITNESS_VERIFIED' : failures[0]?.code || 'VISUAL_WITNESS_FAILED';

  const payload = {
    schema: 'islx.studio3d.visual-witness/v1',
    passed,
    code,
    checks: {
      nonBlankWebglFrame,
      ctaHitTestReachable,
      wcagCtaContrastOk,
      spatialSceneObserved,
      b7WitnessSignatureVerified,
    },
    metrics: {
      browserLumaSpreadU1e6: browserLumaSpread,
      spatialLumaSpreadU1e6: spatialLumaSpread,
      minCtaContrastRatio,
      ctaCount: ctaElements.length,
      occludedCtas,
    },
    witnessReceipt,
    witnessVerification,
    failures,
    tokensUsed: 0,
  };

  return {
    ...payload,
    evidenceHash: sha256Hex(payload),
  };
}
