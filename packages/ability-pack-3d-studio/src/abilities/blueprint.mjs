/**
 * Ability 1: `studio3d.blueprint` (`deterministic`, `read_only`)
 *
 * Compiles a domain/product brief into a structured Meridian-Grade 3D Landing
 * Blueprint & Design Token Specification:
 *   - Asymmetric editorial grid (`7fr / 5fr` hero, `7.6fr / 4.4fr` bento)
 *   - Calibrated obsidian-dark / paper-light surface & accent tokens (banning AI purple-blue gradients)
 *   - Three.js / PlayCanvas SOGS Gaussian-splat camera rig + damped mouse parallax orbit
 *   - Lenis/GSAP scroll-scrubbed storytelling chapters
 *   - SIR (`Spatial Intermediate Representation`) entity slots
 *   - Retina DPR cap (`Math.min(devicePixelRatio, 2)`) & `prefers-reduced-motion` contract
 */
import { canonicalJson, sha256Hex } from '../pack-schema.mjs';

const SLOP_ACCENT_HEXES = new Set([
  '#6366f1',
  '#8b5cf6',
  '#a855f7',
  '#7c3aed',
  '#9333ea',
  '#4f46e5',
  '#c084fc',
  '#ec4899',
]);

function normalizeBrief(input = {}) {
  const rawBrief = input.brief;
  if (typeof rawBrief === 'string') {
    const trimmed = rawBrief.trim();
    return {
      productName: input.productName || trimmed.split(/[-—:|]/)[0].trim() || 'Meridian Spatial Stage',
      domain: input.domain || 'meridian.islx.dev',
      tagline: trimmed,
      ctaLabel: input.ctaLabel || 'Inspect Live Stage',
      ctaHref: input.ctaHref || '#stage-witness',
      secondaryCtaLabel: input.secondaryCtaLabel || 'Read Architecture',
      secondaryCtaHref: input.secondaryCtaHref || '#chapters',
      themeMode: input.themeMode || 'obsidian-dark',
      accentColor: input.accentColor || null,
      splatUrl: input.splatUrl || '/assets/meridian-stage.sogs',
      targetFps: input.targetFps ?? 60,
      chapters: Array.isArray(input.chapters) ? input.chapters : null,
    };
  }
  const obj = rawBrief && typeof rawBrief === 'object' ? rawBrief : {};
  return {
    productName: String(
      obj.productName || input.productName || obj.title || obj.name || obj.domain || input.domain || 'Meridian Spatial Stage',
    ).trim(),
    domain: String(obj.domain || input.domain || 'meridian.islx.dev').trim().toLowerCase(),
    tagline: String(
      obj.tagline ||
        obj.summary ||
        input.tagline ||
        'Deterministic WebGL spatial architecture with cryptographic witness guarantees.',
    ).trim(),
    ctaLabel: String(obj.ctaLabel || input.ctaLabel || 'Launch Verified Stage').trim(),
    ctaHref: String(obj.ctaHref || input.ctaHref || '#stage-witness').trim(),
    secondaryCtaLabel: String(obj.secondaryCtaLabel || input.secondaryCtaLabel || 'Inspect Spec').trim(),
    secondaryCtaHref: String(obj.secondaryCtaHref || input.secondaryCtaHref || '#chapters').trim(),
    themeMode: obj.themeMode || input.themeMode || 'obsidian-dark',
    accentColor: obj.accentColor || input.accentColor || null,
    splatUrl: String(obj.splatUrl || input.splatUrl || '/assets/meridian-stage.sogs').trim(),
    targetFps: Number(obj.targetFps ?? input.targetFps ?? 60),
    chapters: Array.isArray(obj.chapters) ? obj.chapters : Array.isArray(input.chapters) ? input.chapters : null,
  };
}

function calibrateAccentColor(requestedAccent, fallback) {
  if (!requestedAccent || typeof requestedAccent !== 'string') return fallback;
  const clean = requestedAccent.trim().toLowerCase();
  if (SLOP_ACCENT_HEXES.has(clean)) {
    return fallback;
  }
  if (/^#[0-9a-f]{6}$/i.test(clean)) {
    return clean;
  }
  return fallback;
}

function srgbRelativeLuminance(hex) {
  const clean = hex.replace(/^#/, '');
  const r8 = parseInt(clean.slice(0, 2), 16);
  const g8 = parseInt(clean.slice(2, 4), 16);
  const b8 = parseInt(clean.slice(4, 6), 16);
  const toLin = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLin(r8) + 0.7152 * toLin(g8) + 0.0722 * toLin(b8);
}

function choosePrimaryContrastInk(accentHex, isLight) {
  const lum = srgbRelativeLuminance(accentHex);
  const contrastWithWhite = 1.05 / (lum + 0.05);
  const contrastWithObsidian = (lum + 0.05) / (srgbRelativeLuminance('#050608') + 0.05);
  if (isLight) {
    return contrastWithWhite >= contrastWithObsidian ? '#ffffff' : '#050608';
  }
  return contrastWithObsidian >= contrastWithWhite ? '#050608' : '#ffffff';
}

export async function runStudio3dBlueprint(input = {}) {
  const brief = normalizeBrief(input);
  const isLight = brief.themeMode === 'paper-light';
  const accentPrimary = calibrateAccentColor(brief.accentColor, isLight ? '#047857' : '#10b981');
  const primaryContrastInk = choosePrimaryContrastInk(accentPrimary, isLight);
  const accentSecondary = isLight ? '#0369a1' : '#38bdf8';

  const blueprintSeed = canonicalJson({
    productName: brief.productName,
    domain: brief.domain,
    themeMode: brief.themeMode,
    accentPrimary,
  });
  const blueprintId = `bp_${sha256Hex(blueprintSeed).slice(0, 16)}`;

  const designTokens = {
    themeMode: isLight ? 'paper-light' : 'obsidian-dark',
    colorScheme: isLight ? 'light' : 'dark',
    surfaces: isLight
      ? {
          bgVoid: '#f6f4ef',
          bgShell: 'rgba(15, 23, 42, 0.035)',
          bgCore: '#ffffff',
          bgCoreElevated: '#faf9f5',
          hairlineOuter: 'rgba(15, 23, 42, 0.11)',
          hairlineInner: 'rgba(15, 23, 42, 0.08)',
        }
      : {
          bgVoid: '#050608',
          bgShell: 'rgba(255, 255, 255, 0.032)',
          bgCore: '#0a0d13',
          bgCoreElevated: '#0f141d',
          hairlineOuter: 'rgba(255, 255, 255, 0.085)',
          hairlineInner: 'rgba(255, 255, 255, 0.065)',
        },
    ink: isLight
      ? {
          primary: '#0f172a',
          secondary: '#334155',
          muted: '#64748b',
        }
      : {
          primary: '#f4f7fb',
          secondary: '#9aa7bd',
          muted: '#6b7a94',
        },
    accents: {
      primary: accentPrimary,
      primaryContrastInk,
      secondary: accentSecondary,
      amber: '#f59e0b',
    },
    typography: {
      display: "'Plus Jakarta Sans', 'Geist', -apple-system, BlinkMacSystemFont, sans-serif",
      sans: "'Geist', 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, sans-serif",
      mono: "'Geist Mono', ui-monospace, SFMono-Regular, Menlo, monospace",
      tabularNums: true,
      heroClamp: 'clamp(2.25rem, 4vw, 3.6rem)',
      bodySizePx: 16,
    },
    doubleBezel: {
      outerRadiusRem: 1.75,
      innerRadiusExpr: 'calc(1.75rem - 0.375rem)',
      paddingRem: 0.375,
    },
    contrastTargets: {
      ctaMinWcagRatio: 4.5,
      bodyMinWcagRatio: 4.5,
      largeTextMinWcagRatio: 3.0,
    },
    bannedSlopTokens: [
      '#6366f1',
      '#8b5cf6',
      '#a855f7',
      '#7c3aed',
      'linear-gradient(135deg, #6366f1, #8b5cf6)',
      'neon-purple-blue-glow',
    ],
  };

  const layoutGrid = {
    pattern: 'meridian-asymmetric-editorial',
    columns: 12,
    maxWidthPx: 1380,
    heroSplit: 'minmax(0, 7fr) minmax(0, 5fr)',
    bentoSplit: 'minmax(0, 7.6fr) minmax(0, 4.4fr)',
    layeringContract: {
      canvasZIndex: 1,
      canvasPointerEvents: 'none',
      contentZIndex: 10,
      ctaZIndex: 12,
      navZIndex: 30,
    },
  };

  const cameraRig = {
    renderer: 'threejs-webgl2',
    sogsExtension: 'playcanvas-sogs-v2',
    dprCap: 2,
    dprExpression: 'Math.min(window.devicePixelRatio || 1, 2)',
    fovDeg: 38,
    near: 0.1,
    far: 120,
    initialPosition: [0, 1.35, 6.2],
    lookAt: [0, 0.15, 0],
    parallaxOrbit: {
      enabled: true,
      dampingFactor: 0.065,
      maxAzimuthRad: 0.18,
      maxPolarRad: 0.11,
      cameraTranslateAmplitude: [0.32, 0.18],
      pointerSource: 'window',
    },
    lightingRig: [
      { id: 'key-directional', kind: 'DirectionalLight', color: '#f8fafc', intensity: 2.1, position: [4.5, 6.0, 5.2] },
      { id: 'rim-cyan', kind: 'DirectionalLight', color: accentSecondary, intensity: 1.15, position: [-5.0, 2.5, -4.0] },
      { id: 'ambient-hemisphere', kind: 'HemisphereLight', skyColor: '#cbd5e1', groundColor: '#090d16', intensity: 0.75 },
    ],
    sogsStream: {
      format: 'playcanvas-sogs-v2',
      url: brief.splatUrl,
      maxCompressedMb: 64,
      progressiveLod: true,
      shDegree: 2,
    },
  };

  const defaultChapters = [
    {
      index: '01',
      id: 'chapter-arrival',
      title: 'Sovereign Stage Arrival',
      caption: 'Damped perspective parallax locks focal geometry to an asymmetric editorial frame.',
      scrollRange: [0.0, 0.25],
      cameraKeyframe: { position: [0, 1.35, 6.2], lookAt: [0, 0.15, 0] },
    },
    {
      index: '02',
      id: 'chapter-architecture',
      title: 'Spatial Geometry & SOGS Core',
      caption: 'Compressed PlayCanvas SOGS Gaussian-splat volume streams progressively under 80 MB.',
      scrollRange: [0.25, 0.55],
      cameraKeyframe: { position: [1.65, 1.05, 5.1], lookAt: [0, 0.1, 0] },
    },
    {
      index: '03',
      id: 'chapter-proof',
      title: 'Deterministic Telemetry & Witness',
      caption: 'Every frame obeys Retina DPR <= 2, explicit GPU disposal, and WCAG CTA reachability.',
      scrollRange: [0.55, 0.8],
      cameraKeyframe: { position: [-1.45, 1.65, 4.9], lookAt: [0, 0.2, 0] },
    },
    {
      index: '04',
      id: 'chapter-release',
      title: 'Cryptographic Ship Gate',
      caption: 'Sealed release verification pairs pixel-hash witness evidence with 60 FPS budgets.',
      scrollRange: [0.8, 1.0],
      cameraKeyframe: { position: [0, 1.1, 5.5], lookAt: [0, 0.15, 0] },
    },
  ];

  const scrollStorytelling = {
    engine: 'lenis-gsap-scrolltrigger-compatible',
    passiveListenerRequired: true,
    rafScheduled: true,
    scrubSmoothing: 0.08,
    chapters: brief.chapters || defaultChapters,
    reducedMotionContract: {
      mediaQuery: '(prefers-reduced-motion: reduce)',
      disableParallax: true,
      disableContinuousSpin: true,
      instantScrollReveal: true,
      staticHeroCameraPose: [0, 1.35, 6.2],
    },
  };

  const sirManifest = {
    schema: 'islx.sir/v1',
    sceneId: `meridian-scene-${blueprintId}`,
    coordinateSystem: 'right-handed-y-up',
    units: 'meters',
    camera: {
      position: cameraRig.initialPosition,
      lookAt: cameraRig.lookAt,
      fovDeg: cameraRig.fovDeg,
    },
    entities: [
      {
        entityId: 'meridian-hero-prism',
        kind: 'mesh_cluster',
        role: 'focal_subject',
        label: `${brief.productName} Focal Prism`,
        transform: { position: [0, 0.2, 0], rotation: [0.15, 0.45, 0], scale: [1.25, 1.25, 1.25] },
        geometry: { type: 'IcosahedronGeometry', radius: 1.15, detail: 2, triangles: 320 },
        material: { type: 'MeshPhysicalMaterial', color: accentPrimary, roughness: 0.22, metalness: 0.68 },
        affordances: ['inspect', 'focus'],
      },
      {
        entityId: 'meridian-sogs-volume',
        kind: 'gaussian_splat_sogs',
        role: 'atmospheric_volume',
        label: 'PlayCanvas SOGS Ambient Field',
        transform: { position: [0, 0.1, -0.8], rotation: [0, 0, 0], scale: [1, 1, 1] },
        sogs: { url: brief.splatUrl, splatCount: 680_000, compressedMb: 42.5, shDegree: 2 },
        affordances: ['inspect'],
      },
      {
        entityId: 'meridian-orbital-ring',
        kind: 'wireframe_ring',
        role: 'telemetry_anchor',
        label: 'Conservation Telemetry Ring',
        transform: { position: [0, 0.2, 0], rotation: [1.2, 0.2, 0], scale: [1.8, 1.8, 1.8] },
        geometry: { type: 'TorusGeometry', radius: 1.65, tube: 0.018, radialSegments: 16, tubularSegments: 96, triangles: 3072 },
        material: { type: 'MeshStandardMaterial', color: accentSecondary, roughness: 0.35, metalness: 0.8 },
        affordances: ['inspect'],
      },
    ],
  };

  const budgetTargets = {
    maxTriangles: 300_000,
    maxSplats: 2_000_000,
    maxSogsMb: 80,
    maxDrawCalls: 100,
    maxTextureVramMb: 160,
    maxShaderPasses: 4,
    targetFps: Math.max(30, Math.min(240, Math.trunc(brief.targetFps || 60))),
    frameBudgetMs: Number((1000 / Math.max(30, Math.min(240, Math.trunc(brief.targetFps || 60)))).toFixed(2)),
    estimatedSceneMetrics: {
      triangles: 48_500,
      splatCount: 680_000,
      sogsMb: 42.5,
      drawCalls: 28,
      textureVramMb: 48,
      shaderPasses: 2,
      targetFps: Math.max(30, Math.min(240, Math.trunc(brief.targetFps || 60))),
    },
  };

  const payload = {
    schema: 'islx.studio3d.blueprint/v1',
    blueprintId,
    product: {
      name: brief.productName,
      domain: brief.domain,
      tagline: brief.tagline,
      headline: `${brief.productName}: Proof-Carrying 3D Stage`,
      subheadline: brief.tagline,
      primaryCta: {
        label: brief.ctaLabel,
        href: brief.ctaHref,
        role: 'primary',
      },
      secondaryCta: {
        label: brief.secondaryCtaLabel,
        href: brief.secondaryCtaHref,
        role: 'secondary',
      },
    },
    layoutGrid,
    designTokens,
    cameraRig,
    scrollStorytelling,
    sirManifest,
    budgetTargets,
    tokensUsed: 0,
  };

  return {
    ...payload,
    evidenceHash: sha256Hex(payload),
  };
}
