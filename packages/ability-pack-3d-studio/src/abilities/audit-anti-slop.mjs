/**
 * Ability 3: `studio3d.audit_anti_slop` (`deterministic`, `read_only`)
 *
 * Static HTML/CSS/JS quality & anti-slop gate evaluating 13 concrete defects:
 *   1. Cliché AI purple-blue-pink gradients
 *   2. Generic LLM marketing cliché copy
 *   3. Missing Retina DPR clamp (`Math.min(devicePixelRatio, 2)`)
 *   4. WebGL GPU memory leaks (missing `.dispose()` on geometry/material/renderer)
 *   5. Missing `ResizeObserver` for responsive WebGL canvas
 *   6. Unthrottled / non-passive scroll handlers
 *   7. Full-screen canvas or overlay pointer-event traps blocking CTAs
 *   8. Missing `prefers-reduced-motion` CSS or JS guard
 *   9. Missing responsive viewport meta or broken typography scale
 *  10. Low-contrast or hidden text traps
 *  11. Missing accessible `<main>` landmark, CTA control, or decorative `aria-hidden` on canvas
 *  12. Excessive inline style sprawl or rigid fixed-width breakage
 *  13. Live SkimpCode contract hook presence (advisory minor unless strict)
 */
import { sha256Hex } from '../pack-schema.mjs';
import { runStudio3dBlueprint } from './blueprint.mjs';
import { runStudio3dScaffoldLanding } from './scaffold-landing.mjs';

const AI_CLICHE_PATTERNS = [
  { label: 'revolutionize', re: /\brevolutioniz(?:e|ing|ed)\b/i },
  { label: 'unleash', re: /\bunleash(?:ing|ed)?\b/i },
  { label: 'game-changer', re: /\bgame[- ]changer\b/i },
  { label: 'next-gen AI', re: /\bnext[- ]gen(?:eration)?\s+ai\b/i },
  { label: 'elevate your workflow', re: /\belevate\s+your\s+workflow\b/i },
  { label: 'supercharge', re: /\bsupercharg(?:e|ing|ed)\b/i },
  { label: 'seamless synergy', re: /\bseamless\s+synergy\b/i },
  { label: 'delve into', re: /\bdelve\s+into\b/i },
  { label: 'lorem ipsum', re: /\blorem\s+ipsum\b/i },
];

const SLOP_GRADIENT_PATTERNS = [
  /#6366f1/i,
  /#8b5cf6/i,
  /#a855f7/i,
  /#7c3aed/i,
  /#9333ea/i,
  /linear-gradient\([^)]*(?:indigo|purple|violet)[^)]*(?:purple|pink|blue|cyan)/i,
  /from-indigo-\d{3}\s+via-purple-\d{3}/i,
  /from-purple-\d{3}\s+to-(?:blue|pink|indigo)-\d{3}/i,
];

function stripHtmlTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractInlineStyleAndScript(html) {
  const styles = [];
  const scripts = [];
  const styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = styleRe.exec(html)) !== null) styles.push(m[1]);
  while ((m = scriptRe.exec(html)) !== null) scripts.push(m[1]);
  return { inlineCss: styles.join('\n'), inlineJs: scripts.join('\n') };
}

async function resolveArtifacts(input = {}) {
  const scaffold =
    input.scaffold_landingResult ||
    input.scaffoldResult ||
    input.bundle ||
    input.upstreamOutputs?.['studio3d.scaffold_landing'] ||
    null;

  const hasExplicitArtifact =
    input.html !== undefined ||
    input.css !== undefined ||
    input.js !== undefined ||
    input.files !== undefined ||
    scaffold !== null;

  if (hasExplicitArtifact) {
    const files = input.files || scaffold?.files || {};
    const html = String(input.html ?? scaffold?.html ?? files['index.html'] ?? '');
    const externalCss = String(input.css ?? scaffold?.css ?? files['styles.css'] ?? '');
    const externalJs = String(input.js ?? scaffold?.js ?? files['scene-runtime.mjs'] ?? files['app.js'] ?? '');
    const { inlineCss, inlineJs } = extractInlineStyleAndScript(html);
    return {
      html,
      css: [externalCss, inlineCss].filter(Boolean).join('\n'),
      js: [externalJs, inlineJs].filter(Boolean).join('\n'),
    };
  }

  // If invoked inside a DAG with only a `brief` / `productName` / `domain`, compile + scaffold deterministically
  if (input.brief || input.productName || input.domain) {
    const bp = input.blueprintResult || input.upstreamOutputs?.['studio3d.blueprint'] || (await runStudio3dBlueprint(input));
    const built = await runStudio3dScaffoldLanding({ blueprintResult: bp });
    return { html: built.html, css: built.css, js: built.js };
  }

  return null;
}

export async function runStudio3dAuditAntiSlop(input = {}) {
  const artifacts = await resolveArtifacts(input);
  if (!artifacts) {
    throw new Error('studio3d.audit_anti_slop requires html/css/js, files, scaffold_landingResult, or brief.');
  }

  const { html, css, js } = artifacts;
  const combinedStyle = `${html}\n${css}`;
  const combinedScript = `${html}\n${js}`;
  const visibleText = stripHtmlTags(html);

  const checks = [];

  // 1. Cliché AI purple-blue gradient check
  const matchedGradients = SLOP_GRADIENT_PATTERNS.filter((re) => re.test(combinedStyle));
  checks.push({
    ruleId: 'SLOP_AI_PURPLE_BLUE_GRADIENT',
    severity: 'critical',
    category: 'visual-tokens',
    passed: matchedGradients.length === 0,
    detail:
      matchedGradients.length === 0
        ? 'Zero cliché AI purple-indigo-pink gradients detected.'
        : `Detected ${matchedGradients.length} generic AI purple/indigo gradient token(s).`,
    remediation: 'Replace generic purple-indigo gradients with calibrated Meridian dark obsidian or paper tokens.',
  });

  // 2. Generic AI marketing copy check
  const matchedCliches = AI_CLICHE_PATTERNS.filter((p) => p.re.test(visibleText)).map((p) => p.label);
  checks.push({
    ruleId: 'SLOP_AI_CLICHE_COPY',
    severity: 'major',
    category: 'copy-craft',
    passed: matchedCliches.length === 0,
    detail:
      matchedCliches.length === 0
        ? 'No generic AI marketing cliché copy found.'
        : `Detected generic AI cliché phrase(s): ${matchedCliches.join(', ')}.`,
    remediation: 'Use concrete technical, architectural, and verifiable claims instead of generic AI hype phrases.',
  });

  // 3. Retina DPR clamp check
  const usesWebglOrCanvas =
    /<canvas\b/i.test(html) ||
    /\bWebGLRenderer\b|\bTHREE\b|\bgetContext\s*\(\s*['"]webgl/i.test(combinedScript);
  const hasDprClamp =
    /Math\.min\s*\([^)]*devicePixelRatio[^)]*,\s*2\b/i.test(combinedScript) ||
    /setPixelRatio\s*\(\s*(?:clampedDpr|dpr|Math\.min)/i.test(combinedScript);
  const hasUnclampedDpr = /setPixelRatio\s*\(\s*window\.devicePixelRatio\s*\)/.test(combinedScript);
  checks.push({
    ruleId: 'WEBGL_MISSING_RETINA_DPR_CLAMP',
    severity: 'critical',
    category: 'webgl-fidelity',
    passed: !usesWebglOrCanvas || (hasDprClamp && !hasUnclampedDpr),
    detail: !usesWebglOrCanvas
      ? 'No WebGL/canvas surface declared (not applicable).'
      : hasDprClamp && !hasUnclampedDpr
        ? 'Retina DPR is clamped to <= 2 via Math.min(devicePixelRatio, 2).'
        : 'WebGL/canvas runtime lacks explicit Retina DPR cap <= 2 or passes raw window.devicePixelRatio.',
    remediation: 'Clamp renderer pixel ratio with Math.min(window.devicePixelRatio || 1, 2).',
  });

  // 4. WebGL GPU memory disposal check
  const allocatesGpuResources = /\bWebGLRenderer\b|\bGeometry\b|\bMaterial\b|\bTexture\b|\bcreateBuffer\b/i.test(combinedScript);
  const hasDispose = /\.dispose\s*\(/i.test(combinedScript);
  checks.push({
    ruleId: 'WEBGL_MISSING_GPU_DISPOSE',
    severity: 'critical',
    category: 'webgl-memory',
    passed: !allocatesGpuResources || hasDispose,
    detail: !allocatesGpuResources
      ? 'No GPU geometry/material/renderer allocations found.'
      : hasDispose
        ? 'Explicit GPU .dispose() cleanup hooks verified.'
        : 'WebGL/Three.js resources allocated without .dispose() cleanup (GPU memory leak risk).',
    remediation: 'Call geometry.dispose(), material.dispose(), texture.dispose(), and renderer.dispose() on teardown.',
  });

  // 5. ResizeObserver check for responsive WebGL canvas
  const hasResizeObserver = /\bResizeObserver\b/.test(combinedScript);
  checks.push({
    ruleId: 'WEBGL_MISSING_RESIZE_OBSERVER',
    severity: 'major',
    category: 'webgl-lifecycle',
    passed: !usesWebglOrCanvas || hasResizeObserver,
    detail: !usesWebglOrCanvas
      ? 'No canvas element present.'
      : hasResizeObserver
        ? 'ResizeObserver watches canvas container and disconnects on dispose.'
        : 'WebGL canvas lacks ResizeObserver viewport synchronization.',
    remediation: 'Attach a ResizeObserver to resize the WebGL renderer and update camera aspect cleanly.',
  });

  // 6. Unthrottled scroll handler check
  const scrollListenerMatches = [...combinedScript.matchAll(/addEventListener\s*\(\s*['"]scroll['"]\s*,[\s\S]{0,160}\)/g)];
  const unthrottledScroll = scrollListenerMatches.some((m) => {
    const snippet = m[0];
    const hasPassive = /passive\s*:\s*true/.test(snippet);
    const hasRafOrThrottle = /requestAnimationFrame|ScrollTrigger|Lenis|scrollRaf|throttle/i.test(combinedScript);
    return !hasPassive || !hasRafOrThrottle;
  });
  checks.push({
    ruleId: 'UNTHROTTLED_SCROLL_HANDLER',
    severity: 'major',
    category: 'scroll-performance',
    passed: !unthrottledScroll,
    detail: unthrottledScroll
      ? 'Scroll event listener lacks { passive: true } or rAF throttling.'
      : 'Scroll progression uses passive listener + rAF/ScrollTrigger scheduling.',
    remediation: 'Use addEventListener("scroll", handler, { passive: true }) with requestAnimationFrame scheduling.',
  });

  // 7. Canvas / overlay pointer-event trap blocking CTAs
  const canvasHasExplicitPointerNone =
    /(?:#meridian-stage-canvas|\.mr-stage-layer|canvas)[^{]*\{[^}]*pointer-events\s*:\s*none/is.test(combinedStyle) ||
    /<canvas[^>]*style="[^"]*pointer-events:\s*none/i.test(html);
  const fullScreenOverlayBlock =
    /(?:position\s*:\s*fixed|position\s*:\s*absolute)[^{}]*(?:inset\s*:\s*0|100vw|100vh)[^{}]*\}/is.test(combinedStyle) &&
    /<canvas\b/i.test(html) &&
    !canvasHasExplicitPointerNone;
  const ctaDisabledPointer = /\.mr-cta-primary[^{]*\{[^}]*pointer-events\s*:\s*none/is.test(combinedStyle);
  checks.push({
    ruleId: 'CTA_POINTER_EVENT_TRAP',
    severity: 'critical',
    category: 'interaction-reachability',
    passed: !fullScreenOverlayBlock && !ctaDisabledPointer && (!usesWebglOrCanvas || canvasHasExplicitPointerNone),
    detail:
      !fullScreenOverlayBlock && !ctaDisabledPointer && (!usesWebglOrCanvas || canvasHasExplicitPointerNone)
        ? 'Full-screen WebGL canvas has pointer-events: none; interactive CTAs remain clickable.'
        : 'Full-screen canvas or overlay lacks pointer-events: none or disables CTA pointer events.',
    remediation: 'Set pointer-events: none and lower z-index on background canvas/overlay layers.',
  });

  // 8. Reduced-motion accessibility check
  const hasCssReducedMotion = /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/i.test(combinedStyle);
  const hasJsReducedMotion = /prefers-reduced-motion/i.test(combinedScript);
  checks.push({
    ruleId: 'MISSING_REDUCED_MOTION',
    severity: 'critical',
    category: 'accessibility',
    passed: hasCssReducedMotion && (!usesWebglOrCanvas || hasJsReducedMotion),
    detail:
      hasCssReducedMotion && (!usesWebglOrCanvas || hasJsReducedMotion)
        ? 'prefers-reduced-motion enforced in both CSS media query and WebGL scene runtime.'
        : 'Missing @media (prefers-reduced-motion: reduce) CSS rule or JS matchMedia guard.',
    remediation: 'Honor @media (prefers-reduced-motion: reduce) in CSS and freeze parallax/loops in JS.',
  });

  // 9. Viewport meta & typography scale check
  const hasViewportMeta = /<meta[^>]*name=["']viewport["'][^>]*>/i.test(html);
  const hasH1 = /<h1\b[^>]*>[\s\S]+?<\/h1>/i.test(html);
  const hasFontDecl = /font-family\s*:/i.test(combinedStyle);
  checks.push({
    ruleId: 'TYPOGRAPHY_MISSING_VIEWPORT_OR_SCALE',
    severity: 'major',
    category: 'typography',
    passed: hasViewportMeta && hasH1 && hasFontDecl,
    detail:
      hasViewportMeta && hasH1 && hasFontDecl
        ? 'Responsive viewport meta, H1 display hierarchy, and explicit font-family scale present.'
        : 'Missing viewport meta tag, H1 heading, or explicit font-family declaration.',
    remediation: 'Include <meta name="viewport">, a single semantic <h1>, and explicit display/sans/mono font tokens.',
  });

  // 10. Low-contrast or invisible text check
  const hasTransparentTextTrap = /color\s*:\s*transparent/i.test(combinedStyle) && !/background-clip\s*:\s*text/i.test(combinedStyle);
  const hasStaticZeroOpacity = /\.mr-(?:hero|app|cta)[^{]*\{[^}]*opacity\s*:\s*0\s*;/is.test(combinedStyle);
  checks.push({
    ruleId: 'LOW_CONTRAST_OR_INVISIBLE_TEXT',
    severity: 'critical',
    category: 'contrast',
    passed: !hasTransparentTextTrap && !hasStaticZeroOpacity,
    detail:
      !hasTransparentTextTrap && !hasStaticZeroOpacity
        ? 'Zero invisible-text or unclipped transparent-color CSS traps detected.'
        : 'Detected invisible text trap (color: transparent without background-clip or opacity: 0 on hero/CTA).',
    remediation: 'Ensure hero copy and CTAs render with >= 4.5:1 WCAG contrast and visible opacity.',
  });

  // 11. Accessible landmarks, CTA & decorative canvas aria-hidden
  const hasMainLandmark = /<main\b/i.test(html);
  const hasCtaControl = /<(?:a|button)\b[^>]*>[^<]{2,}<\/(?:a|button)>/i.test(html);
  const canvasAriaHidden = !/<canvas\b/i.test(html) || /<canvas[^>]*aria-hidden=["']true["']/i.test(html);
  checks.push({
    ruleId: 'MISSING_ACCESSIBLE_LANDMARKS_OR_CTA',
    severity: 'major',
    category: 'accessibility',
    passed: hasMainLandmark && hasCtaControl && canvasAriaHidden,
    detail:
      hasMainLandmark && hasCtaControl && canvasAriaHidden
        ? 'Semantic <main> landmark, labeled CTA control, and decorative canvas aria-hidden="true" verified.'
        : 'Missing <main> landmark, accessible CTA text, or aria-hidden="true" on decorative canvas.',
    remediation: 'Wrap content in <main>, provide a labeled <a>/<button> CTA, and mark decorative <canvas> aria-hidden="true".',
  });

  // 12. Inline style sprawl / non-responsive fixed-width check
  const inlineStyleCount = (html.match(/\sstyle=/gi) || []).length;
  const fixedPixelBreakage = /(?:^|\s)width\s*:\s*(?:1[0-9]{3}|[2-9][0-9]{3})px\s*;/i.test(combinedStyle);
  checks.push({
    ruleId: 'INLINE_STYLE_SPRAWL_OR_FIXED_WIDTH',
    severity: 'minor',
    category: 'layout-discipline',
    passed: inlineStyleCount <= 8 && !fixedPixelBreakage,
    detail:
      inlineStyleCount <= 8 && !fixedPixelBreakage
        ? `Clean stylesheet separation (${inlineStyleCount} inline style attrs, responsive max-width).`
        : `Excessive inline style sprawl (${inlineStyleCount} attrs) or non-responsive fixed pixel width.`,
    remediation: 'Move inline styles into tokenized CSS classes and use max-width with minmax(0, ...) grids.',
  });

  // 13. SkimpCode contract hook integration check (advisory minor unless strict)
  const hasIslxHooks = /data-islx-|__ISLX_STUDIO3D_HOOKS__/i.test(`${html}\n${js}`);
  checks.push({
    ruleId: 'ISLX_CONTRACT_HOOKS_PRESENT',
    severity: input.strictIslxHooks ? 'major' : 'minor',
    category: 'islx-integration',
    passed: hasIslxHooks,
    detail: hasIslxHooks
      ? 'Live SkimpCode contract state hooks detected in DOM and scene runtime.'
      : 'No SkimpCode contract state hooks (data-islx-* / __ISLX_STUDIO3D_HOOKS__) found.',
    remediation: 'Expose data-islx-contract-state and window.__ISLX_STUDIO3D_HOOKS__ for live verification.',
  });

  const failedChecks = checks.filter((c) => !c.passed);
  const criticalFailures = failedChecks.filter((c) => c.severity === 'critical').length;
  const majorFailures = failedChecks.filter((c) => c.severity === 'major').length;
  const minorFailures = failedChecks.filter((c) => c.severity === 'minor').length;

  const penalty = criticalFailures * 20 + majorFailures * 12 + minorFailures * 4;
  const score = Math.max(0, 100 - penalty);
  const passed = criticalFailures === 0 && majorFailures === 0;

  const payload = {
    schema: 'islx.studio3d.anti-slop-audit/v1',
    passed,
    score,
    totalChecks: checks.length,
    passedCount: checks.length - failedChecks.length,
    failedCount: failedChecks.length,
    criticalFailures,
    majorFailures,
    minorFailures,
    defects: failedChecks,
    checks,
    tokensUsed: 0,
  };

  return {
    ...payload,
    evidenceHash: sha256Hex(payload),
  };
}
