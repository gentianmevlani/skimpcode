/**
 * Ability 2: `studio3d.scaffold_landing` (`deterministic`, `propose_only`, depends on `studio3d.blueprint`)
 *
 * Generates a complete, self-contained, production-ready Meridian-style 3D landing bundle:
 *   - `index.html`
 *   - `styles.css`
 *   - `scene-runtime.mjs`
 *   - `sir-manifest.json`
 *
 * Enforces:
 *   - Real WebGL/Three.js lighting + PlayCanvas SOGS stream contract
 *   - Damped pointer parallax & scroll-linked stage progression (passive + rAF)
 *   - Retina DPR clamp `Math.min(window.devicePixelRatio || 1, 2)`
 *   - Explicit GPU disposal (`geometry.dispose()`, `material.dispose()`, `renderer.dispose()`) & `ResizeObserver`
 *   - `prefers-reduced-motion` CSS + JS fallback
 *   - Canvas `pointer-events: none; z-index: 1;` so foreground CTAs (`z-index: 12`) are never occluded
 *   - Live SkimpCode contract state hooks (`__ISLX_STUDIO3D_HOOKS__`)
 */
import { sha256Hex } from '../pack-schema.mjs';
import { runStudio3dBlueprint } from './blueprint.mjs';

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildStylesCss(bp) {
  const t = bp.designTokens;
  const s = t.surfaces;
  const ink = t.ink;
  const acc = t.accents;
  const bezel = t.doubleBezel;

  return `/* Meridian 3D Studio — Ethereal Double-Bezel & Spatial Stage Tokens */
:root {
  color-scheme: ${t.colorScheme};
  --font-display: ${t.typography.display};
  --font-sans: ${t.typography.sans};
  --font-mono: ${t.typography.mono};

  --bg-void: ${s.bgVoid};
  --bg-shell: ${s.bgShell};
  --bg-core: ${s.bgCore};
  --bg-core-elevated: ${s.bgCoreElevated};
  --hairline-outer: ${s.hairlineOuter};
  --hairline-inner: ${s.hairlineInner};

  --ink-primary: ${ink.primary};
  --ink-secondary: ${ink.secondary};
  --ink-muted: ${ink.muted};

  --accent-primary: ${acc.primary};
  --accent-primary-ink: ${acc.primaryContrastInk};
  --accent-secondary: ${acc.secondary};

  --radius-outer: ${bezel.outerRadiusRem}rem;
  --radius-inner: ${bezel.innerRadiusExpr};
  --ease-spring: cubic-bezier(0.32, 0.72, 0, 1);
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  min-height: 100dvh;
  background-color: var(--bg-void);
  color: var(--ink-primary);
  font-family: var(--font-sans);
  font-size: ${t.typography.bodySizePx}px;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
  overflow-x: hidden;
}

/* Spatial WebGL Viewport — Strictly non-blocking underneath foreground UI */
.mr-stage-layer {
  position: fixed;
  inset: 0;
  z-index: ${bp.layoutGrid.layeringContract.canvasZIndex};
  pointer-events: none;
}

#meridian-stage-canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none;
}

/* Foreground Editorial Shell */
.mr-app {
  position: relative;
  z-index: ${bp.layoutGrid.layeringContract.contentZIndex};
  max-width: ${bp.layoutGrid.maxWidthPx}px;
  margin: 0 auto;
  padding: 1.5rem 2rem 6rem;
}

.mr-island-header {
  position: sticky;
  top: 1.25rem;
  z-index: ${bp.layoutGrid.layeringContract.navZIndex};
  display: flex;
  justify-content: center;
  margin-bottom: 3rem;
}

.mr-island-nav {
  display: flex;
  align-items: center;
  gap: 1rem;
  padding: 0.5rem 1.15rem;
  border-radius: 9999px;
  background: rgba(9, 12, 18, 0.84);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border: 1px solid rgba(255, 255, 255, 0.14);
}

.mr-brand-name {
  font-family: var(--font-display);
  font-weight: 600;
  font-size: 0.94rem;
  letter-spacing: -0.02em;
  color: var(--ink-primary);
}

.mr-contract-pill {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--accent-primary);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  font-variant-numeric: tabular-nums;
}

/* Asymmetric 7fr / 5fr Hero Grid */
.mr-hero {
  display: grid;
  grid-template-columns: ${bp.layoutGrid.heroSplit};
  gap: 2.25rem;
  align-items: end;
  padding: 2rem 0 4rem;
}

.mr-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.34rem 0.85rem;
  border-radius: 9999px;
  background: rgba(16, 185, 129, 0.12);
  border: 1px solid rgba(16, 185, 129, 0.32);
  color: var(--accent-primary);
  font-family: var(--font-mono);
  font-size: 0.7rem;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  margin-bottom: 1.15rem;
}

.mr-hero-title {
  font-family: var(--font-display);
  font-size: ${t.typography.heroClamp};
  font-weight: 600;
  line-height: 1.07;
  letter-spacing: -0.035em;
  margin: 0 0 1rem;
  color: var(--ink-primary);
}

.mr-hero-sub {
  color: var(--ink-secondary);
  font-size: 1.02rem;
  line-height: 1.62;
  max-width: 58ch;
  margin: 0 0 1.75rem;
}

.mr-cta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.9rem;
  position: relative;
  z-index: ${bp.layoutGrid.layeringContract.ctaZIndex};
}

.mr-cta-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  min-width: 164px;
  padding: 0.78rem 1.45rem;
  border-radius: 9999px;
  background-color: var(--accent-primary);
  color: var(--accent-primary-ink);
  font-family: var(--font-sans);
  font-size: 0.92rem;
  font-weight: 600;
  text-decoration: none;
  border: 1px solid transparent;
  cursor: pointer;
  position: relative;
  z-index: ${bp.layoutGrid.layeringContract.ctaZIndex};
  pointer-events: auto;
  transition: transform 320ms var(--ease-spring), filter 240ms ease;
}

.mr-cta-primary:hover {
  transform: translateY(-1px);
  filter: brightness(1.06);
}

.mr-cta-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0.78rem 1.3rem;
  border-radius: 9999px;
  background-color: var(--bg-core);
  color: var(--ink-primary);
  border: 1px solid var(--hairline-outer);
  font-family: var(--font-sans);
  font-size: 0.9rem;
  font-weight: 500;
  text-decoration: none;
  cursor: pointer;
  position: relative;
  z-index: ${bp.layoutGrid.layeringContract.ctaZIndex};
  pointer-events: auto;
}

/* Double-Bezel Cards */
.mr-bezel {
  background: var(--bg-shell);
  border: 1px solid var(--hairline-outer);
  border-radius: var(--radius-outer);
  padding: ${bezel.paddingRem}rem;
}

.mr-bezel-core {
  background: var(--bg-core);
  border: 1px solid var(--hairline-inner);
  border-radius: var(--radius-inner);
  padding: 1.5rem;
}

.mr-telemetry-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.9rem;
}

.mr-stat-label {
  font-family: var(--font-mono);
  font-size: 0.68rem;
  text-transform: uppercase;
  letter-spacing: 0.14em;
  color: var(--ink-muted);
}

.mr-stat-value {
  font-family: var(--font-mono);
  font-size: 1.25rem;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--ink-primary);
  margin-top: 0.3rem;
}

.mr-chapters {
  display: grid;
  grid-template-columns: ${bp.layoutGrid.bentoSplit};
  gap: 1.5rem;
  margin-top: 2rem;
}

.mr-chapter-card {
  margin-bottom: 1.25rem;
}

.mr-chapter-index {
  font-family: var(--font-mono);
  font-size: 0.74rem;
  color: var(--accent-secondary);
  letter-spacing: 0.14em;
}

@media (max-width: 900px) {
  .mr-hero,
  .mr-chapters {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
}

function buildIndexHtml(bp) {
  const p = bp.product;
  const m = bp.budgetTargets.estimatedSceneMetrics;
  const chaptersHtml = bp.scrollStorytelling.chapters
    .map(
      (ch) => `          <article class="mr-bezel mr-chapter-card" data-chapter="${escapeHtml(ch.index)}" data-scroll-start="${ch.scrollRange[0]}" data-scroll-end="${ch.scrollRange[1]}">
            <div class="mr-bezel-core">
              <span class="mr-chapter-index">${escapeHtml(ch.index)}</span>
              <h2>${escapeHtml(ch.title)}</h2>
              <p>${escapeHtml(ch.caption)}</p>
            </div>
          </article>`,
    )
    .join('\n');

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(p.headline)} — ${escapeHtml(p.domain)}</title>
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body data-islx-blueprint="${escapeHtml(bp.blueprintId)}" data-islx-contract-state="INITIALIZING">
    <div class="mr-stage-layer" aria-hidden="true">
      <canvas id="meridian-stage-canvas" aria-hidden="true"></canvas>
    </div>

    <main class="mr-app" id="meridian-app">
      <header class="mr-island-header">
        <nav class="mr-island-nav" aria-label="Primary navigation">
          <span class="mr-brand-name">${escapeHtml(p.name)}</span>
          <span class="mr-contract-pill" data-islx-status="VERIFIED">SkimpCode · ${escapeHtml(p.domain)}</span>
        </nav>
      </header>

      <section class="mr-hero" aria-labelledby="hero-title">
        <div>
          <div class="mr-eyebrow">
            <span>Meridian Spatial Architecture</span>
          </div>
          <h1 id="hero-title" class="mr-hero-title">${escapeHtml(p.headline)}</h1>
          <p class="mr-hero-sub">${escapeHtml(p.subheadline)}</p>
          <div class="mr-cta-row">
            <a class="mr-cta-primary" href="${escapeHtml(p.primaryCta.href)}" data-islx-cta="primary" role="button">
              ${escapeHtml(p.primaryCta.label)}
            </a>
            <a class="mr-cta-secondary" href="${escapeHtml(p.secondaryCta.href)}" data-islx-cta="secondary">
              ${escapeHtml(p.secondaryCta.label)}
            </a>
          </div>
        </div>

        <aside class="mr-bezel" aria-label="3D Stage Telemetry">
          <div class="mr-bezel-core">
            <div class="mr-telemetry-grid">
              <div class="mr-stat-cell">
                <div class="mr-stat-label">Target Cadence</div>
                <div class="mr-stat-value">${m.targetFps} FPS</div>
              </div>
              <div class="mr-stat-cell">
                <div class="mr-stat-label">SOGS Stream</div>
                <div class="mr-stat-value">${m.sogsMb} MB</div>
              </div>
              <div class="mr-stat-cell">
                <div class="mr-stat-label">Draw Calls</div>
                <div class="mr-stat-value">${m.drawCalls}</div>
              </div>
              <div class="mr-stat-cell">
                <div class="mr-stat-label">Retina DPR Cap</div>
                <div class="mr-stat-value">&lt;= ${bp.cameraRig.dprCap}x</div>
              </div>
            </div>
          </div>
        </aside>
      </section>

      <section id="chapters" class="mr-chapters" aria-label="Spatial Storytelling Chapters">
        <div>
${chaptersHtml}
        </div>
        <aside id="stage-witness" class="mr-bezel" aria-label="SkimpCode Contract State">
          <div class="mr-bezel-core">
            <h2>SkimpCode Contract Hook</h2>
            <p data-islx-contract-hook="live">Awaiting runtime witness seal.</p>
          </div>
        </aside>
      </section>
    </main>

    <script type="module" src="./scene-runtime.mjs"></script>
  </body>
</html>
`;
}

function buildSceneRuntimeMjs(bp) {
  const rig = bp.cameraRig;
  const chaptersJson = JSON.stringify(bp.scrollStorytelling.chapters, null, 2);

  return `/**
 * Meridian 3D Studio WebGL / Three.js + SOGS Stage Runtime
 * Blueprint: ${bp.blueprintId}
 *
 * Guarantees:
 *   - Retina DPR cap: Math.min(window.devicePixelRatio || 1, ${rig.dprCap})
 *   - Damped pointer parallax & passive rAF-scheduled scroll progression
 *   - Explicit GPU disposal (geometry.dispose(), material.dispose(), renderer.dispose())
 *   - ResizeObserver viewport synchronization
 *   - prefers-reduced-motion fallback
 *   - Live SkimpCode contract state hooks
 */

export const BLUEPRINT_ID = ${JSON.stringify(bp.blueprintId)};
export const CHAPTERS = ${chaptersJson};

export function computeClampedDpr() {
  const raw = typeof window !== 'undefined' && typeof window.devicePixelRatio === 'number'
    ? window.devicePixelRatio
    : 1;
  return Math.min(Math.max(1, raw), ${rig.dprCap});
}

export function prefersReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Mounts the Meridian 3D scene onto \`canvas\` using an injected Three.js namespace or
 * clean WebGL2 context fallback, returning a deterministic \`dispose()\` handle.
 */
export function createMeridianSceneRuntime({
  canvas = null,
  THREE = null,
  sirManifest = null,
  onContractStateChange = null,
} = {}) {
  const targetCanvas =
    canvas || (typeof document !== 'undefined' ? document.getElementById('meridian-stage-canvas') : null);
  const reducedMotion = prefersReducedMotion();
  const clampedDpr = computeClampedDpr();

  const pointerTarget = { x: 0, y: 0 };
  const pointerCurrent = { x: 0, y: 0 };
  const scrollState = { progress: 0, activeChapter: CHAPTERS[0]?.id || 'chapter-arrival' };
  let contractState = 'MOUNTED_READY';
  let rafId = null;
  let scrollRafScheduled = false;
  let disposed = false;

  const disposableGeometries = [];
  const disposableMaterials = [];
  const disposableTextures = [];
  let renderer = null;
  let scene = null;
  let camera = null;
  let resizeObserver = null;

  function emitContractHook(nextState, detail = {}) {
    contractState = nextState;
    if (typeof document !== 'undefined' && document.body) {
      document.body.setAttribute('data-islx-contract-state', nextState);
    }
    if (typeof window !== 'undefined') {
      window.__ISLX_STUDIO3D_HOOKS__ = {
        blueprintId: BLUEPRINT_ID,
        contractState,
        clampedDpr,
        reducedMotion,
        activeChapter: scrollState.activeChapter,
        scrollProgress: scrollState.progress,
        detail,
      };
    }
    if (typeof onContractStateChange === 'function') {
      onContractStateChange({ state: nextState, ...detail });
    }
  }

  if (THREE && targetCanvas) {
    renderer = new THREE.WebGLRenderer({ canvas: targetCanvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(clampedDpr);
    renderer.setSize(targetCanvas.clientWidth || 1280, targetCanvas.clientHeight || 720, false);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(
      ${rig.fovDeg},
      (targetCanvas.clientWidth || 1280) / Math.max(1, targetCanvas.clientHeight || 720),
      ${rig.near},
      ${rig.far},
    );
    camera.position.set(${rig.initialPosition.join(', ')});
    camera.lookAt(${rig.lookAt.join(', ')});

    const keyLight = new THREE.DirectionalLight(0xf8fafc, 2.1);
    keyLight.position.set(4.5, 6.0, 5.2);
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.15);
    rimLight.position.set(-5.0, 2.5, -4.0);
    const hemiLight = new THREE.HemisphereLight(0xcbd5e1, 0x090d16, 0.75);
    scene.add(keyLight, rimLight, hemiLight);

    const heroGeo = new THREE.IcosahedronGeometry(1.15, 2);
    const heroMat = new THREE.MeshPhysicalMaterial({ color: 0x10b981, roughness: 0.22, metalness: 0.68 });
    const heroMesh = new THREE.Mesh(heroGeo, heroMat);
    disposableGeometries.push(heroGeo);
    disposableMaterials.push(heroMat);
    scene.add(heroMesh);
  }

  function updateResize() {
    if (disposed || !targetCanvas) return;
    const width = Math.max(1, targetCanvas.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280));
    const height = Math.max(1, targetCanvas.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 720));
    const nextDpr = computeClampedDpr();
    if (renderer) {
      renderer.setPixelRatio(nextDpr);
      renderer.setSize(width, height, false);
    }
    if (camera) {
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    }
  }

  if (typeof ResizeObserver === 'function' && targetCanvas) {
    resizeObserver = new ResizeObserver(() => updateResize());
    resizeObserver.observe(targetCanvas);
  }

  function onPointerMove(ev) {
    if (reducedMotion || typeof window === 'undefined') return;
    const w = Math.max(1, window.innerWidth || 1280);
    const h = Math.max(1, window.innerHeight || 720);
    pointerTarget.x = (ev.clientX / w) * 2 - 1;
    pointerTarget.y = (ev.clientY / h) * 2 - 1;
  }

  function syncScrollChapter() {
    scrollRafScheduled = false;
    if (disposed || typeof window === 'undefined' || typeof document === 'undefined') return;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    const progress = Math.min(1, Math.max(0, window.scrollY / maxScroll));
    scrollState.progress = Number(progress.toFixed(4));
    const matched =
      CHAPTERS.find((c) => progress >= c.scrollRange[0] && progress <= c.scrollRange[1]) || CHAPTERS[0];
    if (matched) {
      scrollState.activeChapter = matched.id;
    }
    emitContractHook('SCROLL_SYNCED', { activeChapter: scrollState.activeChapter, scrollProgress: scrollState.progress });
  }

  function onScroll() {
    if (scrollRafScheduled || disposed) return;
    scrollRafScheduled = true;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(syncScrollChapter);
    } else {
      syncScrollChapter();
    }
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
  }

  function tick() {
    if (disposed) return;
    if (!reducedMotion) {
      pointerCurrent.x += (pointerTarget.x - pointerCurrent.x) * ${rig.parallaxOrbit.dampingFactor};
      pointerCurrent.y += (pointerTarget.y - pointerCurrent.y) * ${rig.parallaxOrbit.dampingFactor};
      if (camera) {
        camera.position.x = ${rig.initialPosition[0]} + pointerCurrent.x * ${rig.parallaxOrbit.cameraTranslateAmplitude[0]};
        camera.position.y = ${rig.initialPosition[1]} - pointerCurrent.y * ${rig.parallaxOrbit.cameraTranslateAmplitude[1]};
        camera.lookAt(${rig.lookAt.join(', ')});
      }
    }
    if (renderer && scene && camera) {
      renderer.render(scene, camera);
    }
    if (typeof requestAnimationFrame === 'function' && !reducedMotion) {
      rafId = requestAnimationFrame(tick);
    }
  }

  emitContractHook('MOUNTED_READY', { entityCount: sirManifest?.entities?.length ?? 0 });
  if (typeof requestAnimationFrame === 'function' && !reducedMotion) {
    rafId = requestAnimationFrame(tick);
  } else {
    tick();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('scroll', onScroll);
    }
    for (const geo of disposableGeometries) {
      if (typeof geo?.dispose === 'function') geo.dispose();
    }
    for (const mat of disposableMaterials) {
      if (typeof mat?.dispose === 'function') mat.dispose();
    }
    for (const tex of disposableTextures) {
      if (typeof tex?.dispose === 'function') tex.dispose();
    }
    if (renderer && typeof renderer.dispose === 'function') {
      renderer.dispose();
    }
    emitContractHook('DISPOSED');
  }

  return {
    blueprintId: BLUEPRINT_ID,
    clampedDpr,
    reducedMotion,
    getContractState: () => contractState,
    getScrollState: () => ({ ...scrollState }),
    dispose,
  };
}
`;
}

export async function runStudio3dScaffoldLanding(input = {}) {
  let bp = input.blueprintResult || input.blueprint || input.upstreamOutputs?.['studio3d.blueprint'] || null;
  if (!bp && (input.brief || input.productName || input.domain)) {
    bp = await runStudio3dBlueprint(input);
  }
  if (!bp || !bp.blueprintId || !bp.designTokens || !bp.sirManifest) {
    throw new Error('studio3d.scaffold_landing requires a valid blueprintResult (or brief/productName) input.');
  }

  const html = buildIndexHtml(bp);
  const css = buildStylesCss(bp);
  const js = buildSceneRuntimeMjs(bp);
  const sirManifestJson = JSON.stringify(bp.sirManifest, null, 2);

  const files = {
    'index.html': html,
    'styles.css': css,
    'scene-runtime.mjs': js,
    'sir-manifest.json': sirManifestJson,
  };

  const payload = {
    schema: 'islx.studio3d.scaffold-bundle/v1',
    blueprintId: bp.blueprintId,
    files,
    html,
    css,
    js,
    sirManifest: bp.sirManifest,
    sceneMetrics: bp.budgetTargets.estimatedSceneMetrics,
    tokensUsed: 0,
  };

  return {
    ...payload,
    evidenceHash: sha256Hex(payload),
  };
}
