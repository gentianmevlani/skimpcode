// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
/**
 * The atlas scene: VibeCheck WikiCode's three.js Atlas, as an imperative class the
 * React component drives with props. Same space: stars, a grid floor, modules as
 * glowing spheres on a squashed Fibonacci sphere sized by symbol count, faint
 * dependency edges, sprite labels, orbit controls with a slow auto-rotate, hover
 * and click to drill into a module's files. Overlays (blast radius, GPS route,
 * fog, time travel) and live agent activity are applied as visual state.
 *
 * Performance: one shared geometry per primitive, edges as LineSegments, file
 * nodes as one InstancedMesh, a fixed halo pool for activity, no allocation in the
 * frame loop, 30 fps while only ambient motion runs, render-on-demand when still,
 * and the loop stops while the canvas is hidden.
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';

import type { AtlasData, AtlasModule } from '../../../shared/code-atlas';
import {
  activityStrength,
  ACTIVITY_COLORS,
  centroid,
  fileShellRadius,
  filePositions,
  FOG_NOT_ASSESSED,
  fogColor,
  fogOpacity,
  fogVisibility,
  heatColor,
  jitter,
  moduleRadius,
  modulePositions,
  moduleSpread,
  normalisePath,
  resolveFile,
  riskColor,
  riskScoreColor,
  seededRandom,
  type ActivityMarks,
  type FileIndex,
  type ImpactShape,
  type ModuleFog,
} from './layout';
import { ARC_SEGMENTS, arcControl, bezier, dotTexture, labelTexture, nebulaTexture, polarFloor, rimMaterial, type RimMaterial } from './fx';

export type AtlasHit =
  | { readonly kind: 'module'; readonly moduleId: string }
  | { readonly kind: 'file'; readonly file: string; readonly moduleId: string };

export type AtlasOverlay =
  | { readonly kind: 'none' }
  | { readonly kind: 'impact'; readonly shape: ImpactShape }
  | {
      readonly kind: 'route';
      /** Modules the route passes through (resolved ids). */
      readonly moduleIds: ReadonlySet<string>;
      /** One entry per step, in order: the drawn file it sits in (or null) and its module (or null). */
      readonly steps: readonly { readonly file: string | null; readonly moduleId: string | null }[];
    }
  | { readonly kind: 'fog'; readonly modules: ReadonlyMap<string, ModuleFog>; readonly files: ReadonlyMap<string, number> }
  | { readonly kind: 'timeline'; readonly heat: ReadonlyMap<string, number>; readonly touched: ReadonlySet<string> };

export interface AtlasSceneOptions {
  readonly reducedMotion: boolean;
  /** Repository galaxies use equal-sized stars until a project is opened and mapped. */
  readonly nodeRadius?: number;
  /** Repository stars can show checkout counts without implying a code scan. */
  readonly nodeSubtitle?: (module: AtlasModule) => string;
  readonly onHover: (hit: AtlasHit | null, clientX: number, clientY: number) => void;
  readonly onPick: (hit: AtlasHit) => void;
  readonly onContextLost: () => void;
}

// Jargonaut: Obsidian #050505 clear colour and Ember #ff7a1a selection beacon.
const BG = 0x050505;
const EMBER = 0xff7a1a;
const MAX_FLOW = 600;
const MAX_SATELLITES = 900;
const MAX_FILE_LABELS = 28;
const HALO_POOL = 64;
const MAX_LABELS = 200;

interface ModuleNode {
  readonly id: string;
  readonly module: AtlasModule;
  readonly i: number;
  readonly base: THREE.Vector3;
  readonly size: number;
  readonly baseColor: THREE.Color;
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshPhysicalMaterial>;
  /** Fresnel halo just outside the sphere. */
  readonly glow: THREE.Mesh<THREE.SphereGeometry, RimMaterial>;
  /** Bright inner core (blooms). */
  readonly core: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  /** Tilted orbit ring; its satellites stand for the module's files. */
  readonly ring: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  readonly ringRadius: number;
  readonly ringU: THREE.Vector3;
  readonly ringV: THREE.Vector3;
  readonly label: THREE.Sprite | null;
  readonly labelBaseY: number;
  role: 'origin' | 'affected' | null;
  risk: number;
}

interface Halo {
  readonly mesh: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  at: number;
  kind: 'module' | 'file';
  key: string;
  size: number;
}

/** True when this browser can give us a WebGL context at all. */
export function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch {
    return false;
  }
}

function disposeMaterial(m: THREE.Material | THREE.Material[]): void {
  for (const mat of Array.isArray(m) ? m : [m]) {
    const map = (mat as THREE.MeshBasicMaterial).map;
    if (map) map.dispose();
    mat.dispose();
  }
}

export class AtlasScene {
  private readonly host: HTMLElement;
  private readonly opts: AtlasSceneOptions;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly pLight: THREE.PointLight;
  private readonly grid: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly dust: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private readonly nebula: THREE.Sprite[] = [];
  private readonly dotTex = dotTexture();
  private readonly nebulaTex = nebulaTexture();
  // Jargonaut: optional post-processing & environment map so quirky/headless GPUs degrade gracefully.
  private readonly composer: EffectComposer | null = null;
  private readonly bloom: UnrealBloomPass | null = null;
  private readonly envMap: THREE.Texture | null = null;
  private useComposer = false;
  private autoRotateEnabled = true;
  private selectedTarget: AtlasHit | null = null;
  private readonly selectionHalo: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private readonly selectionRing: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;

  // Dependency arcs: per edge, its start, control and end point, and the flow along it.
  private arcA: THREE.Vector3[] = [];
  private arcC: THREE.Vector3[] = [];
  private arcB: THREE.Vector3[] = [];
  private flow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | null = null;
  private flowEdge = new Uint16Array(0);
  private flowPhase = new Float32Array(0);
  private flowSpeed = new Float32Array(0);
  // Satellites: one per file (capped), orbiting their module's ring.
  private sats: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial> | null = null;
  private satNode: ModuleNode[] = [];
  private satPhase = new Float32Array(0);
  private satSpeed = new Float32Array(0);
  // Drill-down extras.
  private shell: THREE.LineSegments<THREE.WireframeGeometry, THREE.LineBasicMaterial> | null = null;
  private fileLabels: THREE.Sprite[] = [];

  // Shared geometry.
  private readonly sphereGeo = new THREE.SphereGeometry(1, 32, 32);
  private readonly lowSphereGeo = new THREE.SphereGeometry(1, 16, 16);
  private readonly fileGeo = new THREE.OctahedronGeometry(1, 0);
  private readonly ringGeo = new THREE.RingGeometry(0.92, 1, 64);
  private readonly orbitGeo = new THREE.RingGeometry(0.988, 1, 160);

  private readonly world = new THREE.Group();
  private readonly overlayGroup = new THREE.Group();
  private readonly drillGroup = new THREE.Group();

  private data: AtlasData | null = null;
  private index: FileIndex | null = null;
  private nodes: ModuleNode[] = [];
  private nodeById = new Map<string, ModuleNode>();
  private moduleMeshes: THREE.Object3D[] = [];
  private edges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null;
  private overlayLines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null;
  private overlayObjects: THREE.Mesh[] = [];
  private shock: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial> | null = null;
  private shockRadius = 0;
  private particle: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null = null;
  private trail: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial> | null = null;
  private routePoints: THREE.Vector3[] = [];
  private routeProgress = 0;

  // Drill-down.
  private drilled: ModuleNode | null = null;
  private files: THREE.InstancedMesh<THREE.OctahedronGeometry, THREE.MeshPhysicalMaterial> | null = null;
  private fileList: string[] = [];
  private filePos: THREE.Vector3[] = [];
  private fileIdx = new Map<string, number>();
  private fileEdges: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> | null = null;

  private overlay: AtlasOverlay = { kind: 'none' };
  private activity: ActivityMarks = { modules: new Map(), files: new Map() };
  private readonly halos: Halo[] = [];
  private haloCount = 0;

  // Loop and interaction state.
  private reducedMotion: boolean;
  private raf = 0;
  private running = false;
  private visible = true;
  private onScreen = true;
  private dirty = true;
  private lastRender = 0;
  private dragging = false;
  private lastInteraction = 0;
  private time = 0;
  private width = 1;
  private height = 1;
  private spreadK = 1;
  private readonly home = new THREE.Vector3(0, 3, 8);
  private readonly homeTarget = new THREE.Vector3();
  private tween: { t: number } | null = null;
  private readonly tweenFromPos = new THREE.Vector3();
  private readonly tweenToPos = new THREE.Vector3();
  private readonly tweenFromTarget = new THREE.Vector3();
  private readonly tweenToTarget = new THREE.Vector3();

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly hits: THREE.Intersection[] = [];
  private hoverPending = false;
  private hoverX = 0;
  private hoverY = 0;
  private hoverKey = '';
  private downX = 0;
  private downY = 0;
  private readonly tmpColor = new THREE.Color();
  private readonly tmpColor2 = new THREE.Color();
  private readonly tmpMatrix = new THREE.Matrix4();
  private readonly tmpVec = new THREE.Vector3();

  private readonly resizeObserver: ResizeObserver;
  private readonly intersectionObserver: IntersectionObserver | null;

  constructor(host: HTMLElement, opts: AtlasSceneOptions) {
    this.host = host;
    this.opts = opts;
    this.reducedMotion = opts.reducedMotion;

    // Jargonaut: pre-check WebGL before constructing Three.js renderer so headless fallback never throws late.
    if (!webglAvailable()) throw new Error('WebGL context unavailable');

    // Throws when WebGL is unavailable; the component falls back to the list view.
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    if (!this.renderer.getContext()) {
      this.renderer.dispose();
      throw new Error('WebGL context unavailable');
    }
    const canvas = this.renderer.domElement;
    try {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      this.renderer.outputColorSpace = THREE.SRGBColorSpace;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 0.98;
      this.renderer.setClearColor(BG, 1);
      canvas.className = 'atlas-canvas';
      canvas.setAttribute('aria-hidden', 'true');
      host.appendChild(canvas);

      this.scene.background = new THREE.Color(BG);
      this.scene.fog = new THREE.FogExp2(BG, 0.055);
      // A studio environment, prefiltered once, gives the glass spheres real reflections.
      try {
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        this.envMap = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        pmrem.dispose();
        this.scene.environment = this.envMap;
        this.scene.environmentIntensity = 0.34;
      } catch {
        this.envMap = null;
      }

      this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
      this.camera.position.copy(this.home);

      // Bloom: only what is bright (cores, halos, flow, activity) glows. Fall back to direct render if unsupported.
      try {
        this.composer = new EffectComposer(this.renderer);
        this.composer.addPass(new RenderPass(this.scene, this.camera));
        this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.58, 0.48, 0.64);
        this.composer.addPass(this.bloom);
        this.composer.addPass(new OutputPass());
        this.useComposer = true;
      } catch {
        this.composer = null;
        this.bloom = null;
        this.useComposer = false;
      }

      this.controls = new OrbitControls(this.camera, canvas);
      this.controls.enableDamping = true;
      this.controls.dampingFactor = 0.05;
      this.controls.minDistance = 2;
      this.controls.maxDistance = 30;
      this.controls.autoRotate = !this.reducedMotion;
      this.controls.autoRotateSpeed = 0.3;
      this.controls.addEventListener('start', this.onControlStart);
      this.controls.addEventListener('end', this.onControlEnd);
      this.controls.addEventListener('change', this.onControlChange);

      // Jargonaut: Obsidian + Ember lighting (warm key, ember core light, subtle warm rim).
      this.scene.add(new THREE.AmbientLight(0x2a2726, 0.58));
      const dLight = new THREE.DirectionalLight(0xfff4eb, 0.85);
      dLight.position.set(5, 10, 5);
      this.scene.add(dLight);
      const rim = new THREE.DirectionalLight(EMBER, 0.52);
      rim.position.set(-6, -4, -8);
      this.scene.add(rim);
      this.pLight = new THREE.PointLight(EMBER, 2.4, 32, 1.6);
      this.pLight.position.set(0, 2, 0);
      this.scene.add(this.pLight);

      // Stars in two layers (seeded so the sky is the same on every mount): far
      // pinpoints in cool and warm whites, and nearer dust that drifts with parallax.
      const rand = seededRandom(0xa71a5);
      const starGeo = new THREE.BufferGeometry();
      const starPos = new Float32Array(2600 * 3);
      const starCol = new Float32Array(2600 * 3);
      const tints = [new THREE.Color('#ffffff'), new THREE.Color('#f5efe6'), new THREE.Color('#ffd3b0'), new THREE.Color('#cbd5e1')];
      for (let i = 0; i < 2600; i++) {
        // On a shell, so stars never sit inside the map.
        const u = rand() * 2 - 1;
        const th = rand() * Math.PI * 2;
        const r = 45 + rand() * 40;
        const sq = Math.sqrt(1 - u * u);
        starPos.set([r * sq * Math.cos(th), r * u, r * sq * Math.sin(th)], i * 3);
        const t = tints[Math.floor(rand() * tints.length)]!;
        const b = 0.35 + rand() * 0.65;
        starCol.set([t.r * b, t.g * b, t.b * b], i * 3);
      }
      starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
      starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3));
      this.stars = new THREE.Points(
        starGeo,
        new THREE.PointsMaterial({ size: 0.55, map: this.dotTex, vertexColors: true, transparent: true, opacity: 0.9, fog: false, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      this.scene.add(this.stars);

      const dustGeo = new THREE.BufferGeometry();
      const dustPos = new Float32Array(700 * 3);
      for (let i = 0; i < dustPos.length; i += 3) {
        dustPos[i] = (rand() - 0.5) * 34;
        dustPos[i + 1] = (rand() - 0.5) * 14;
        dustPos[i + 2] = (rand() - 0.5) * 34;
      }
      dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPos, 3));
      this.dust = new THREE.Points(
        dustGeo,
        new THREE.PointsMaterial({ color: 0xd99b72, size: 0.06, map: this.dotTex, transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      this.scene.add(this.dust);

      // Jargonaut: Obsidian + Ember cosmic nebula whispers behind the graph.
      const clouds: [number, number, number, string, number][] = [
        [-18, 6, -34, '#7c2d12', 46],
        [22, -4, -30, '#1e293b', 42],
        [4, 14, -42, '#9a3412', 34],
        [-26, -8, 18, '#0f172a', 44],
      ];
      for (const [x, y, z, color, size] of clouds) {
        const sp = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: this.nebulaTex, color, transparent: true, opacity: 0.22, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }),
        );
        sp.position.set(x, y, z);
        sp.scale.set(size, size, 1);
        this.nebula.push(sp);
        this.scene.add(sp);
      }

      this.grid = polarFloor(10, 10, 36);
      this.grid.position.y = -2;
      this.scene.add(this.grid);

      this.scene.add(this.world, this.overlayGroup, this.drillGroup);

      // Jargonaut: Ember selection beacon for the currently inspected module or file crystal.
      this.selectionHalo = new THREE.Mesh(
        this.lowSphereGeo,
        new THREE.MeshBasicMaterial({
          color: EMBER,
          transparent: true,
          opacity: 0.28,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      this.selectionHalo.visible = false;
      this.selectionHalo.renderOrder = 3;
      this.scene.add(this.selectionHalo);

      this.selectionRing = new THREE.Mesh(
        this.ringGeo,
        new THREE.MeshBasicMaterial({
          color: EMBER,
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      this.selectionRing.visible = false;
      this.selectionRing.renderOrder = 4;
      this.scene.add(this.selectionRing);

      // Halo pool for live agent activity.
      for (let i = 0; i < HALO_POOL; i++) {
        const mesh = new THREE.Mesh(
          this.lowSphereGeo,
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        );
        mesh.visible = false;
        mesh.renderOrder = 2;
        this.scene.add(mesh);
        this.halos.push({ mesh, at: 0, kind: 'module', key: '', size: 0 });
      }

      canvas.addEventListener('pointermove', this.onPointerMove);
      canvas.addEventListener('pointerleave', this.onPointerLeave);
      canvas.addEventListener('pointerdown', this.onPointerDown);
      canvas.addEventListener('pointerup', this.onPointerUp);
      canvas.addEventListener('webglcontextlost', this.onContextLost);
      document.addEventListener('visibilitychange', this.onVisibility);

      this.resizeObserver = new ResizeObserver(this.onResize);
      this.resizeObserver.observe(host);
      this.intersectionObserver =
        typeof IntersectionObserver === 'function'
          ? new IntersectionObserver((entries) => {
              const e = entries[entries.length - 1];
              this.onScreen = e ? e.isIntersecting : true;
              this.updateRunning();
            })
          : null;
      this.intersectionObserver?.observe(host);
      this.onResize();
      this.updateRunning();
    } catch (err) {
      canvas.remove();
      this.renderer.dispose();
      throw err;
    }
  }

  /* ------------------------------------------------------------ public API */

  setData(data: AtlasData | null, index: FileIndex): void {
    const sameProject = this.data && data && this.data.projectName === data.projectName;
    this.clearDrill();
    this.clearModules();
    this.selectedTarget = null;
    this.selectionHalo.visible = false;
    this.selectionRing.visible = false;
    this.data = data;
    this.index = index;
    if (data) this.buildModules(data);
    if (!sameProject) this.resetCamera(false);
    this.applyOverlay();
    this.dirty = true;
  }

  setOverlay(overlay: AtlasOverlay): void {
    const prev = this.overlay.kind;
    this.overlay = overlay;
    this.applyOverlay();
    if (overlay.kind === 'impact' && prev !== 'impact') this.focusImpact();
    if (overlay.kind === 'route') this.focusRoute();
    if (overlay.kind === 'none' && (prev === 'impact' || prev === 'route') && !this.drilled) this.resetCamera(true);
    this.dirty = true;
  }

  setActivity(marks: ActivityMarks): void {
    this.activity = marks;
    this.assignHalos();
    this.dirty = true;
  }

  /** Fly into a module and show its files, or back out to the overview with null. */
  drill(moduleId: string | null): void {
    const node = moduleId ? (this.nodeById.get(moduleId) ?? null) : null;
    if (node === this.drilled) return;
    this.clearDrill();
    if (node) {
      this.drilled = node;
      this.buildFiles(node);
      const radius = fileShellRadius(node.size, node.module.files.length);
      const dir = this.tmpVec.copy(node.base).sub(this.camera.position).normalize();
      const dist = Math.max(3, radius * 3.2);
      this.flyTo(node.base.clone().sub(dir.multiplyScalar(dist)), node.base);
    } else {
      this.resetCamera(true);
    }
    this.applyOverlay();
    this.assignHalos();
    this.updateSelectionBeacon(this.time);
    this.dirty = true;
  }

  resetView(): void {
    this.resetCamera(true);
  }

  /** Dolly toward (factor < 1) or away from (factor > 1) the orbit target. */
  zoomBy(factor: number): void {
    const target = this.controls.target;
    const offset = this.tmpVec.copy(this.camera.position).sub(target);
    const len = Math.max(this.controls.minDistance, Math.min(this.controls.maxDistance, offset.length() * factor));
    offset.setLength(len);
    this.lastInteraction = performance.now();
    this.flyTo(target.clone().add(offset), target.clone());
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    this.updateAutoRotate();
    if (reduced && this.shock) this.shock.visible = false;
    this.dirty = true;
  }

  // Jargonaut: allow pausing/resuming orbit auto-rotation from the 3D HUD.
  setAutoRotate(enabled: boolean): void {
    this.autoRotateEnabled = enabled;
    this.updateAutoRotate();
    this.dirty = true;
  }

  // Jargonaut: highlight the currently inspected module sphere or file crystal with an Ember beacon.
  setSelected(target: AtlasHit | null): void {
    this.selectedTarget = target;
    this.updateSelectionBeacon(this.time);
    this.dirty = true;
  }

  dispose(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointermove', this.onPointerMove);
    canvas.removeEventListener('pointerleave', this.onPointerLeave);
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('webglcontextlost', this.onContextLost);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.resizeObserver.disconnect();
    this.intersectionObserver?.disconnect();
    this.controls.removeEventListener('start', this.onControlStart);
    this.controls.removeEventListener('end', this.onControlEnd);
    this.controls.removeEventListener('change', this.onControlChange);
    this.controls.dispose();
    this.clearDrill();
    this.clearOverlayObjects();
    this.clearModules();
    this.selectionHalo.material.dispose();
    this.selectionRing.material.dispose();
    for (const h of this.halos) h.mesh.material.dispose();
    this.stars.geometry.dispose();
    this.stars.material.dispose();
    this.dust.geometry.dispose();
    this.dust.material.dispose();
    for (const n of this.nebula) n.material.dispose();
    this.dotTex.dispose();
    this.nebulaTex.dispose();
    this.envMap?.dispose();
    this.bloom?.dispose();
    this.composer?.dispose();
    this.grid.geometry.dispose();
    disposeMaterial(this.grid.material);
    this.sphereGeo.dispose();
    this.lowSphereGeo.dispose();
    this.fileGeo.dispose();
    this.ringGeo.dispose();
    this.orbitGeo.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    canvas.remove();
  }

  /* ------------------------------------------------------------- building */

  private buildModules(data: AtlasData): void {
    const mods = data.modules;
    if (!mods.length) return;
    const positions = modulePositions(mods.length);
    const spread = moduleSpread(mods.length);
    const k = Math.max(1, spread / 4);
    this.spreadK = k;
    const maxSym = Math.max(1, ...mods.map((m) => m.symbols));
    const labelScale = Math.min(2.5, Math.max(1, k * 0.55));
    const rand = seededRandom(0x5a7e11);

    // Scale the space to the cloud so 150 modules read like 10 did upstream.
    (this.scene.fog as THREE.FogExp2).density = 0.06 / k;
    this.camera.far = Math.max(200, 60 * k);
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = Math.max(30, 12 * k);
    this.stars.scale.setScalar(Math.max(1, k * 0.8));
    this.dust.scale.setScalar(Math.max(1, k * 0.9));
    for (const n of this.nebula) n.position.setLength(Math.max(n.position.length(), 40 * k));
    this.grid.scale.setScalar(k);
    this.grid.position.y = -2 * Math.max(1, k * 0.75);

    mods.forEach((m, i) => {
      const p = positions[i]!;
      const base = new THREE.Vector3(p[0], p[1], p[2]);
      const size = this.opts.nodeRadius ?? moduleRadius(m.symbols, maxSym);
      const baseColor = new THREE.Color(m.color);
      // Glass shell: clearcoat over a tinted body that lets the core show through.
      const mesh = new THREE.Mesh(
        this.sphereGeo,
        new THREE.MeshPhysicalMaterial({
          color: baseColor,
          emissive: baseColor,
          emissiveIntensity: 0.3,
          roughness: 0.3,
          metalness: 0.1,
          clearcoat: 1,
          clearcoatRoughness: 0.08,
          iridescence: 0.35,
          iridescenceIOR: 1.4,
          transparent: true,
          opacity: 0.9,
        }),
      );
      mesh.position.copy(base);
      mesh.scale.setScalar(size);
      mesh.userData.moduleId = m.id;
      mesh.renderOrder = 1;

      const core = new THREE.Mesh(
        this.lowSphereGeo,
        new THREE.MeshBasicMaterial({ color: baseColor.clone().lerp(new THREE.Color(1, 1, 1), 0.25), transparent: true, opacity: 0.6, depthWrite: false, fog: false }),
      );
      core.position.copy(base);
      core.scale.setScalar(size * 0.32);

      const glow = new THREE.Mesh(this.lowSphereGeo, rimMaterial(baseColor, 0.6));
      glow.position.copy(base);
      glow.scale.setScalar(size * 1.28);
      glow.renderOrder = 2;

      // Orbit ring, tilted per module; complexity sets how far it sits out.
      const ringRadius = size * (1.55 + (m.complexity / 100) * 0.6);
      const tilt = new THREE.Euler((rand() - 0.5) * 1.1 + Math.PI / 2, (rand() - 0.5) * 0.6, (rand() - 0.5) * 1.1);
      const q = new THREE.Quaternion().setFromEuler(tilt);
      const ring = new THREE.Mesh(
        this.orbitGeo,
        new THREE.MeshBasicMaterial({ color: baseColor, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      ring.position.copy(base);
      ring.quaternion.copy(q);
      ring.scale.setScalar(ringRadius);
      const ringU = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
      const ringV = new THREE.Vector3(0, 1, 0).applyQuaternion(q);

      let label: THREE.Sprite | null = null;
      const labelBaseY = -(Math.max(size, ringRadius * 0.62) + 0.5 * labelScale);
      if (i < MAX_LABELS) {
        const sub = this.opts.nodeSubtitle?.(m) ?? `${m.files.length} files · ${m.symbols} sym`;
        label = new THREE.Sprite(
          new THREE.SpriteMaterial({ map: labelTexture(m.name, sub, m.color), transparent: true, opacity: 0.7, depthWrite: false, fog: false }),
        );
        label.position.set(base.x, base.y + labelBaseY, base.z);
        label.scale.set(2.5 * labelScale, 0.703 * labelScale, 1);
        label.renderOrder = 3;
        this.world.add(label);
      }
      this.world.add(mesh, core, glow, ring);
      const node: ModuleNode = { id: m.id, module: m, i, base, size, baseColor, mesh, glow, core, ring, ringRadius, ringU, ringV, label, labelBaseY, role: null, risk: 0 };
      this.nodes.push(node);
      this.nodeById.set(m.id, node);
      if (!this.nodeById.has(m.name)) this.nodeById.set(m.name, node);
      this.moduleMeshes.push(mesh);
    });

    // Satellites: a dot per file on its module's orbit (capped overall).
    const perModule = Math.max(1, Math.floor(MAX_SATELLITES / mods.length));
    const satNodes: ModuleNode[] = [];
    for (const n of this.nodes) for (let j = 0; j < Math.min(n.module.files.length, perModule, 14); j++) satNodes.push(n);
    if (satNodes.length) {
      this.satNode = satNodes;
      this.satPhase = new Float32Array(satNodes.length);
      this.satSpeed = new Float32Array(satNodes.length);
      const pos = new Float32Array(satNodes.length * 3);
      const col = new Float32Array(satNodes.length * 3);
      const white = new THREE.Color(1, 1, 1);
      satNodes.forEach((n, j) => {
        this.satPhase[j] = rand() * Math.PI * 2;
        this.satSpeed[j] = (0.12 + rand() * 0.25) / Math.sqrt(n.ringRadius);
        const c = n.baseColor.clone().lerp(white, 0.5);
        col.set([c.r, c.g, c.b], j * 3);
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      this.sats = new THREE.Points(
        geo,
        new THREE.PointsMaterial({ size: 0.11, map: this.dotTex, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      this.placeSatellites(0);
      this.world.add(this.sats);
    }

    // Dependency arcs: curved, coloured from importer to imported, brightness by weight.
    const centre = new THREE.Vector3(...centroid(positions));
    const pairs: [ModuleNode, ModuleNode, number][] = [];
    let maxW = 1;
    for (const e of data.edges) {
      const a = this.nodeById.get(e.from);
      const b = this.nodeById.get(e.to);
      if (!a || !b || a === b) continue;
      pairs.push([a, b, e.weight]);
      maxW = Math.max(maxW, e.weight);
    }
    if (pairs.length) {
      const pos = new Float32Array(pairs.length * ARC_SEGMENTS * 6);
      const col = new Float32Array(pairs.length * ARC_SEGMENTS * 6);
      const p0 = new THREE.Vector3();
      const p1 = new THREE.Vector3();
      const c = new THREE.Color();
      this.arcA = [];
      this.arcB = [];
      this.arcC = [];
      pairs.forEach(([a, b, w], i) => {
        const ctrl = arcControl(a.base, b.base, centre, new THREE.Vector3());
        this.arcA.push(a.base);
        this.arcB.push(b.base);
        this.arcC.push(ctrl);
        const g = 0.55 + 0.45 * Math.min(1, w / maxW);
        for (let s = 0; s < ARC_SEGMENTS; s++) {
          const t0 = s / ARC_SEGMENTS;
          const t1 = (s + 1) / ARC_SEGMENTS;
          bezier(a.base, ctrl, b.base, t0, p0);
          bezier(a.base, ctrl, b.base, t1, p1);
          const o = (i * ARC_SEGMENTS + s) * 6;
          pos.set([p0.x, p0.y, p0.z, p1.x, p1.y, p1.z], o);
          // Brighter mid-arc, fading into each sphere.
          const lift0 = Math.sin(Math.PI * t0) * 0.6 + 0.4;
          const lift1 = Math.sin(Math.PI * t1) * 0.6 + 0.4;
          c.copy(a.baseColor).lerp(b.baseColor, t0).multiplyScalar(g * lift0);
          col.set([c.r, c.g, c.b], o);
          c.copy(a.baseColor).lerp(b.baseColor, t1).multiplyScalar(g * lift1);
          col.set([c.r, c.g, c.b], o + 3);
        }
      });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      this.edges = new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.3, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      this.world.add(this.edges);

      // Flow: particles running importer → imported, more on heavier edges.
      const owners: number[] = [];
      pairs.forEach(([, , w], i) => {
        const count = 1 + Math.round(2 * Math.min(1, w / maxW));
        for (let j = 0; j < count && owners.length < MAX_FLOW; j++) owners.push(i);
      });
      this.flowEdge = Uint16Array.from(owners);
      this.flowPhase = new Float32Array(owners.length);
      this.flowSpeed = new Float32Array(owners.length);
      const fpos = new Float32Array(owners.length * 3);
      const fcol = new Float32Array(owners.length * 3);
      owners.forEach((ei, j) => {
        this.flowPhase[j] = rand();
        this.flowSpeed[j] = 0.12 + rand() * 0.1;
        const [a, b] = pairs[ei]!;
        c.copy(a.baseColor).lerp(b.baseColor, 0.5).lerp(new THREE.Color(1, 1, 1), 0.45);
        fcol.set([c.r, c.g, c.b], j * 3);
      });
      const fgeo = new THREE.BufferGeometry();
      fgeo.setAttribute('position', new THREE.BufferAttribute(fpos, 3));
      fgeo.setAttribute('color', new THREE.BufferAttribute(fcol, 3));
      this.flow = new THREE.Points(
        fgeo,
        new THREE.PointsMaterial({ size: 0.18, map: this.dotTex, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending }),
      );
      this.placeFlow(0);
      this.world.add(this.flow);
    }

    const c = centroid(positions);
    this.homeTarget.set(c[0], c[1], c[2]);
    this.home.set(c[0], c[1] + 3 * k, c[2] + 8 * k);
  }

  /** Satellites at time t (seconds) along their module's orbit. */
  private placeSatellites(t: number): void {
    if (!this.sats) return;
    const attr = this.sats.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    for (let j = 0; j < this.satNode.length; j++) {
      const n = this.satNode[j]!;
      const a = this.satPhase[j]! + t * this.satSpeed[j]!;
      const r = n.ringRadius;
      const ca = Math.cos(a) * r;
      const sa = Math.sin(a) * r;
      const p = n.mesh.position;
      arr[j * 3] = p.x + n.ringU.x * ca + n.ringV.x * sa;
      arr[j * 3 + 1] = p.y + n.ringU.y * ca + n.ringV.y * sa;
      arr[j * 3 + 2] = p.z + n.ringU.z * ca + n.ringV.z * sa;
    }
    attr.needsUpdate = true;
  }

  /** Flow particles at time t (seconds) along their arcs. */
  private placeFlow(t: number): void {
    if (!this.flow) return;
    const attr = this.flow.geometry.getAttribute('position') as THREE.BufferAttribute;
    const arr = attr.array as Float32Array;
    const v = this.tmpVec;
    for (let j = 0; j < this.flowEdge.length; j++) {
      const e = this.flowEdge[j]!;
      const u = (this.flowPhase[j]! + t * this.flowSpeed[j]!) % 1;
      bezier(this.arcA[e]!, this.arcC[e]!, this.arcB[e]!, u, v);
      arr[j * 3] = v.x;
      arr[j * 3 + 1] = v.y;
      arr[j * 3 + 2] = v.z;
    }
    attr.needsUpdate = true;
  }

  private clearModules(): void {
    for (const n of this.nodes) {
      n.mesh.material.dispose();
      n.glow.material.dispose();
      n.core.material.dispose();
      n.ring.material.dispose();
      if (n.label) disposeMaterial(n.label.material);
    }
    this.world.clear();
    if (this.edges) {
      this.edges.geometry.dispose();
      this.edges.material.dispose();
      this.edges = null;
    }
    if (this.flow) {
      this.flow.geometry.dispose();
      this.flow.material.dispose();
      this.flow = null;
    }
    if (this.sats) {
      this.sats.geometry.dispose();
      this.sats.material.dispose();
      this.sats = null;
    }
    this.arcA = [];
    this.arcB = [];
    this.arcC = [];
    this.satNode = [];
    this.nodes = [];
    this.nodeById = new Map();
    this.moduleMeshes = [];
    this.clearOverlayObjects();
  }

  private buildFiles(node: ModuleNode): void {
    const files = node.module.files.map(normalisePath);
    this.fileList = files;
    const radius = fileShellRadius(node.size, files.length);
    this.filePos = filePositions(files.length, [node.base.x, node.base.y, node.base.z], radius).map(
      (p) => new THREE.Vector3(p[0], p[1], p[2]),
    );
    this.fileIdx = new Map(files.map((f, i) => [f, i]));
    if (!files.length) return;

    const nodeSize = Math.max(0.045, Math.min(0.11, 0.6 / Math.sqrt(files.length)));
    // Faceted crystals: each catches the environment differently as the camera moves.
    const mesh = new THREE.InstancedMesh(
      this.fileGeo,
      new THREE.MeshPhysicalMaterial({ color: 0xffffff, emissive: 0x1a1a2e, emissiveIntensity: 0.5, roughness: 0.15, metalness: 0.3, clearcoat: 1, flatShading: true }),
      files.length,
    );
    const rot = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    const rand = seededRandom(files.length * 7919 + node.i);
    for (let i = 0; i < files.length; i++) {
      rot.setFromEuler(new THREE.Euler(rand() * Math.PI, rand() * Math.PI, 0));
      // The most-connected files come first and draw a little larger.
      const sz = nodeSize * (1.35 - 0.5 * (i / Math.max(1, files.length - 1)));
      scl.set(sz, sz * 1.3, sz);
      this.tmpMatrix.compose(this.filePos[i]!, rot, scl);
      mesh.setMatrixAt(i, this.tmpMatrix);
      mesh.setColorAt(i, node.baseColor);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    this.files = mesh;
    this.drillGroup.add(mesh);

    // A geodesic shell the files sit on.
    this.shell = new THREE.LineSegments(
      new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(radius, 2)),
      new THREE.LineBasicMaterial({ color: node.baseColor, transparent: true, opacity: 0.09, depthWrite: false, blending: THREE.AdditiveBlending }),
    );
    this.shell.position.copy(node.base);
    this.drillGroup.add(this.shell);

    // Names on the most-connected files.
    const labelSize = Math.max(0.5, Math.min(0.9, radius * 0.45));
    for (let i = 0; i < Math.min(files.length, MAX_FILE_LABELS); i++) {
      const f = files[i]!;
      const name = f.split('/').pop() || f;
      const dir = f.split('/').slice(-2, -1)[0] ?? null;
      const sp = new THREE.Sprite(
        new THREE.SpriteMaterial({ map: labelTexture(name, dir, node.module.color), transparent: true, opacity: 0.85, depthWrite: false, fog: false }),
      );
      const p = this.filePos[i]!;
      sp.position.set(p.x, p.y - nodeSize * 2.2, p.z);
      sp.scale.set(labelSize, labelSize * 0.28, 1);
      sp.renderOrder = 3;
      this.fileLabels.push(sp);
      this.drillGroup.add(sp);
    }

    // File edges: inside the module in its colour, out to other modules faintly.
    const seg: number[] = [];
    const col: number[] = [];
    const inC = node.baseColor;
    const index = this.index;
    for (const e of this.data?.fileEdges ?? []) {
      const a = this.fileIdx.get(normalisePath(e.from));
      const b = this.fileIdx.get(normalisePath(e.to));
      if (a !== undefined && b !== undefined) {
        const pa = this.filePos[a]!;
        const pb = this.filePos[b]!;
        seg.push(pa.x, pa.y, pa.z, pb.x, pb.y, pb.z);
        col.push(inC.r, inC.g, inC.b, inC.r, inC.g, inC.b);
      } else if (index && (a !== undefined || b !== undefined)) {
        const inside = a !== undefined ? a : b!;
        const otherFile = resolveFile(index, a !== undefined ? e.to : e.from);
        const other = otherFile ? this.nodeById.get(index.moduleOf.get(otherFile) ?? '') : undefined;
        if (!other || other === node) continue;
        const pa = this.filePos[inside]!;
        seg.push(pa.x, pa.y, pa.z, other.base.x, other.base.y, other.base.z);
        col.push(0.35, 0.35, 0.42, 0.12, 0.12, 0.16);
      }
    }
    if (seg.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      this.fileEdges = new THREE.LineSegments(
        geo,
        new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.45,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      );
      this.drillGroup.add(this.fileEdges);
    }
  }

  private clearDrill(): void {
    if (this.files) {
      this.files.material.dispose();
      this.files.dispose();
      this.files = null;
    }
    if (this.fileEdges) {
      this.fileEdges.geometry.dispose();
      this.fileEdges.material.dispose();
      this.fileEdges = null;
    }
    if (this.shell) {
      this.shell.geometry.dispose();
      this.shell.material.dispose();
      this.shell = null;
    }
    for (const l of this.fileLabels) disposeMaterial(l.material);
    this.fileLabels = [];
    this.drillGroup.clear();
    this.drilled = null;
    this.fileList = [];
    this.filePos = [];
    this.fileIdx = new Map();
  }

  /* -------------------------------------------------------------- overlays */

  private clearOverlayObjects(): void {
    for (const o of this.overlayObjects) disposeMaterial(o.material);
    this.overlayObjects = [];
    if (this.overlayLines) {
      this.overlayLines.geometry.dispose();
      this.overlayLines.material.dispose();
      this.overlayLines = null;
    }
    this.overlayGroup.clear();
    this.shock = null;
    this.particle = null;
    this.trail = null;
    this.routePoints = [];
  }

  private setOverlayLines(seg: number[], col: number[], opacity: number): void {
    if (!seg.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(seg, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.overlayLines = new THREE.LineSegments(
      geo,
      new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity, depthWrite: false }),
    );
    this.overlayGroup.add(this.overlayLines);
  }

  private addOverlayMesh<T extends THREE.Mesh>(m: T): T {
    this.overlayObjects.push(m);
    this.overlayGroup.add(m);
    return m;
  }

  /** Recompute every module's and file's look from the active overlay. */
  private applyOverlay(): void {
    this.clearOverlayObjects();
    const ov = this.overlay;
    const c = this.tmpColor;
    let edgeOpacity = 0.08;

    for (const n of this.nodes) {
      let color: THREE.Color | string = n.baseColor;
      let emissive = 0.3;
      let opacity = 0.9;
      let glowColor: THREE.Color | string = n.baseColor;
      let glow = 0.06;
      let label = 0.7;
      n.role = null;
      n.risk = 0;

      if (ov.kind === 'impact') {
        edgeOpacity = 0.02;
        const risk = ov.shape.moduleRisk.get(n.id);
        if (n.id === ov.shape.originModule) {
          color = glowColor = '#ff2222';
          emissive = 0.8;
          opacity = 1;
          glow = 0.15;
          label = 1;
          n.role = 'origin';
        } else if (risk !== undefined) {
          color = glowColor = riskScoreColor(risk);
          emissive = 0.5;
          opacity = 0.95;
          glow = 0.1;
          label = 1;
          n.role = 'affected';
          n.risk = risk;
        } else {
          opacity = 0.08;
          emissive = 0;
          glow = 0.01;
          label = 0.1;
        }
      } else if (ov.kind === 'route') {
        edgeOpacity = 0.02;
        if (ov.moduleIds.has(n.id)) {
          opacity = 1;
          emissive = 0.4;
          label = 1;
        } else {
          opacity = 0.06;
          emissive = 0;
          glow = 0.01;
          label = 0.1;
        }
      } else if (ov.kind === 'fog') {
        const f = ov.modules.get(n.id);
        if (f) {
          color = glowColor = fogColor(f.visibility);
          emissive = (f.visibility / 100) * 0.6;
          opacity = fogOpacity(f.visibility);
          glow = opacity * 0.08;
          label = 0.2 + (f.visibility / 100) * 0.8;
        } else {
          // The fog report covers none of this module's files (config, data): not
          // assessed. Grey, never lit, and not drawn as dark either.
          color = glowColor = FOG_NOT_ASSESSED;
          emissive = 0;
          opacity = 0.25;
          glow = 0.01;
          label = 0.35;
        }
      } else if (ov.kind === 'timeline') {
        const h = ov.heat.get(n.id) ?? 0;
        color = glowColor = heatColor(h);
        emissive = 0.2 + (h / 100) * 0.5;
        opacity = 0.3 + (h / 100) * 0.7;
        glow = opacity * 0.08;
        label = 0.35 + (h / 100) * 0.65;
      }

      if (this.drilled) {
        if (this.drilled === n) opacity = Math.min(opacity, 0.35);
        else label *= 0.5;
      }

      n.mesh.material.color.set(color);
      n.mesh.material.emissive.set(color);
      n.mesh.material.emissiveIntensity = emissive;
      n.mesh.material.opacity = opacity;
      n.mesh.material.depthWrite = opacity > 0.5;
      n.mesh.userData.emissive = emissive;
      // Halo, core and ring follow the same state, scaled for their shaders.
      n.glow.material.uniforms.uColor.value.set(glowColor);
      n.glow.material.uniforms.uIntensity.value = glow * 7;
      n.core.material.color.set(glowColor).lerp(this.tmpColor2.setRGB(1, 1, 1), 0.25);
      n.core.material.opacity = opacity > 0.5 ? 0.6 * opacity : opacity * 0.4;
      n.ring.material.color.set(glowColor);
      n.ring.material.opacity = Math.min(0.45, opacity * 0.36);
      if (n.label) n.label.material.opacity = label;
    }
    // Base edge opacity is upstream's 0.08; arcs are additive gradients, so scale it.
    if (this.edges) this.edges.material.opacity = Math.min(1, edgeOpacity * 7);
    if (this.flow) this.flow.material.opacity = edgeOpacity >= 0.08 ? 0.9 : 0.12;
    if (this.sats) this.sats.material.opacity = ov.kind === 'none' ? 0.95 : 0.35;

    // Overlay geometry.
    if (ov.kind === 'impact') this.buildImpactOverlay(ov.shape);
    if (ov.kind === 'route') this.buildRouteOverlay(ov);

    // File nodes in the drill-down.
    if (this.files && this.drilled) {
      const base = this.drilled.baseColor;
      for (let i = 0; i < this.fileList.length; i++) {
        const f = this.fileList[i]!;
        c.copy(base).lerp(this.tmpColor2.setRGB(1, 1, 1), 0.25);
        if (ov.kind === 'impact') {
          const d = ov.shape.fileDepth.get(f);
          if (!d) c.copy(base).multiplyScalar(0.12);
          else if (d.depth === 0) c.set('#ff2222');
          else c.set(riskColor(d.risk, d.depth));
        } else if (ov.kind === 'route') {
          if (ov.steps.some((s) => s.file === f)) c.set('#22d3ee');
          else c.copy(base).multiplyScalar(0.3);
        } else if (ov.kind === 'fog') {
          const d = ov.files.get(f);
          if (d === undefined) c.set(FOG_NOT_ASSESSED).multiplyScalar(0.6);
          else {
            const vis = fogVisibility(d);
            c.set(fogColor(vis)).multiplyScalar(0.25 + 0.75 * (vis / 100));
          }
        } else if (ov.kind === 'timeline') {
          if (ov.touched.has(f)) c.set('#ef4444');
          else c.copy(base).multiplyScalar(0.35);
        }
        this.files.setColorAt(i, c);
      }
      if (this.files.instanceColor) this.files.instanceColor.needsUpdate = true;
    }
    this.updateAutoRotate();
    this.dirty = true;
  }

  private buildImpactOverlay(shape: ImpactShape): void {
    const seg: number[] = [];
    const col: number[] = [];
    const c = this.tmpColor;
    const affected = (id: string) => id === shape.originModule || shape.moduleRisk.has(id);
    for (const e of this.data?.edges ?? []) {
      const a = this.nodeById.get(e.from);
      const b = this.nodeById.get(e.to);
      if (!a || !b || a === b || !affected(a.id) || !affected(b.id)) continue;
      c.set(riskScoreColor(Math.max(shape.moduleRisk.get(a.id) ?? 0, shape.moduleRisk.get(b.id) ?? 0)));
      seg.push(a.base.x, a.base.y, a.base.z, b.base.x, b.base.y, b.base.z);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
    // No dependency edge between them: draw the blast out from the origin instead.
    const origin = shape.originModule ? this.nodeById.get(shape.originModule) : undefined;
    if (!seg.length && origin) {
      for (const [id, risk] of shape.moduleRisk) {
        const n = this.nodeById.get(id);
        if (!n || n === origin) continue;
        c.set(riskScoreColor(risk));
        seg.push(origin.base.x, origin.base.y, origin.base.z, n.base.x, n.base.y, n.base.z);
        col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
    }
    this.setOverlayLines(seg, col, 0.4);

    if (origin) {
      const ring = this.addOverlayMesh(
        new THREE.Mesh(
          this.ringGeo,
          new THREE.MeshBasicMaterial({ color: 0xff2222, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }),
        ),
      );
      ring.position.copy(origin.base);
      ring.rotation.x = -Math.PI / 2;
      this.shockRadius = 0.1;
      ring.scale.setScalar(this.shockRadius);
      ring.visible = !this.reducedMotion;
      this.shock = ring;
    }
  }

  private routeStepPosition(step: { file: string | null; moduleId: string | null }, i: number, count: number): THREE.Vector3 {
    if (step.file && this.drilled) {
      const fi = this.fileIdx.get(step.file);
      if (fi !== undefined) return this.filePos[fi]!.clone();
    }
    const n = step.moduleId ? this.nodeById.get(step.moduleId) : undefined;
    if (n) {
      const j = jitter(i);
      return new THREE.Vector3(n.base.x + j[0], n.base.y + j[1], n.base.z + j[2]);
    }
    const t = i / Math.max(count - 1, 1);
    return new THREE.Vector3(t * 6 - 3, 0, 0);
  }

  private buildRouteOverlay(ov: Extract<AtlasOverlay, { kind: 'route' }>): void {
    const pts = ov.steps.map((s, i) => this.routeStepPosition(s, i, ov.steps.length));
    this.routePoints = pts;
    const seg: number[] = [];
    const col: number[] = [];
    const cy = this.tmpColor.set('#22d3ee');
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      seg.push(a.x, a.y, a.z, b.x, b.y, b.z);
      col.push(cy.r, cy.g, cy.b, cy.r, cy.g, cy.b);
    }
    this.setOverlayLines(seg, col, 0.6);

    pts.forEach((p, i) => {
      const start = i === 0;
      const end = i === pts.length - 1;
      const color = start ? 0x22d3ee : end ? 0xa78bfa : 0x7dd3fc;
      const size = start || end ? 0.15 : 0.08;
      const marker = this.addOverlayMesh(
        new THREE.Mesh(this.lowSphereGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 })),
      );
      marker.position.copy(p);
      marker.scale.setScalar(size);
      if (start || end) {
        const ring = this.addOverlayMesh(
          new THREE.Mesh(
            this.ringGeo,
            new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false }),
          ),
        );
        ring.position.copy(p);
        ring.scale.setScalar(size + 0.12);
        ring.lookAt(this.camera.position);
      }
    });

    if (pts.length >= 2) {
      this.particle = this.addOverlayMesh(
        new THREE.Mesh(this.lowSphereGeo, new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 1 })),
      );
      this.particle.scale.setScalar(0.06);
      this.particle.position.copy(pts[0]!);
      this.trail = this.addOverlayMesh(
        new THREE.Mesh(
          this.lowSphereGeo,
          new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.15, depthWrite: false }),
        ),
      );
      this.trail.scale.setScalar(0.18);
      this.trail.position.copy(pts[0]!);
      this.particle.visible = this.trail.visible = !this.reducedMotion;
    }
    this.routeProgress = 0;
  }

  private focusImpact(): void {
    if (this.overlay.kind !== 'impact' || this.drilled) return;
    const id = this.overlay.shape.originModule;
    const n = id ? this.nodeById.get(id) : undefined;
    if (!n) return;
    this.flyTo(new THREE.Vector3(n.base.x, n.base.y + 5, n.base.z + 6), n.base);
  }

  private focusRoute(): void {
    if (!this.routePoints.length || this.drilled) return;
    const c = new THREE.Vector3();
    for (const p of this.routePoints) c.add(p);
    c.divideScalar(this.routePoints.length);
    this.flyTo(new THREE.Vector3(c.x, c.y + 4, c.z + 5), c);
  }

  /* -------------------------------------------------------------- activity */

  private assignHalos(): void {
    let i = 0;
    const byRecency = (a: [string, { at: number }], b: [string, { at: number }]) => b[1].at - a[1].at;
    for (const [id, mark] of [...this.activity.modules].sort(byRecency)) {
      if (i >= HALO_POOL) break;
      const n = this.nodeById.get(id);
      if (!n) continue;
      const h = this.halos[i++]!;
      h.kind = 'module';
      h.key = id;
      h.at = mark.at;
      h.size = n.size * 1.35;
      h.mesh.material.color.set(ACTIVITY_COLORS[mark.verdict]);
      h.mesh.position.copy(n.mesh.position);
    }
    if (this.drilled) {
      for (const [file, mark] of [...this.activity.files].sort(byRecency)) {
        if (i >= HALO_POOL) break;
        const fi = this.fileIdx.get(file);
        if (fi === undefined) continue;
        const h = this.halos[i++]!;
        h.kind = 'file';
        h.key = file;
        h.at = mark.at;
        h.size = 0.16;
        h.mesh.material.color.set(ACTIVITY_COLORS[mark.verdict]);
        h.mesh.position.copy(this.filePos[fi]!);
      }
    }
    this.haloCount = i;
    for (let j = i; j < HALO_POOL; j++) this.halos[j]!.mesh.visible = false;
  }

  /** Whether any halo is still glowing (so the loop keeps rendering its fade). */
  private updateHalos(now: number): boolean {
    let live = false;
    const wall = Date.now();
    for (let i = 0; i < this.haloCount; i++) {
      const h = this.halos[i]!;
      const s = activityStrength(h.at, wall);
      if (s <= 0) {
        h.mesh.visible = false;
        continue;
      }
      live = true;
      const p = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(now / 1000 * 4 + i * 0.7);
      h.mesh.visible = true;
      h.mesh.scale.setScalar(h.size * (1.25 + 0.4 * p * s));
      h.mesh.material.opacity = s * (0.22 + 0.33 * p);
      if (h.kind === 'module') {
        const n = this.nodeById.get(h.key);
        if (n) h.mesh.position.copy(n.mesh.position);
      }
    }
    return live;
  }

  /* ---------------------------------------------------------------- camera */

  private flyTo(pos: THREE.Vector3, target: THREE.Vector3): void {
    if (this.reducedMotion) {
      this.camera.position.copy(pos);
      this.controls.target.copy(target);
      this.controls.update();
      this.tween = null;
      this.dirty = true;
      return;
    }
    this.tweenFromPos.copy(this.camera.position);
    this.tweenFromTarget.copy(this.controls.target);
    this.tweenToPos.copy(pos);
    this.tweenToTarget.copy(target);
    this.tween = { t: 0 };
    this.dirty = true;
  }

  private resetCamera(animate: boolean): void {
    if (animate) this.flyTo(this.home.clone(), this.homeTarget.clone());
    else {
      this.camera.position.copy(this.home);
      this.controls.target.copy(this.homeTarget);
      this.controls.update();
      this.tween = null;
    }
    this.updateAutoRotate();
    this.dirty = true;
  }

  private updateAutoRotate(): void {
    const k = this.overlay.kind;
    // Jargonaut: respect user auto-rotate toggle.
    this.controls.autoRotate = this.autoRotateEnabled && !this.reducedMotion && !this.drilled && k !== 'impact' && k !== 'route';
  }

  // Jargonaut: snap and pulse the Ember selection beacon onto the inspected node or file crystal.
  private updateSelectionBeacon(t: number): void {
    const target = this.selectedTarget;
    if (!target) {
      this.selectionHalo.visible = false;
      this.selectionRing.visible = false;
      return;
    }
    const pulse = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(t * 3.2);
    if (target.kind === 'file' && this.drilled && this.drilled.id === target.moduleId) {
      const fi = this.fileIdx.get(normalisePath(target.file));
      if (fi !== undefined && this.filePos[fi]) {
        const pos = this.filePos[fi]!;
        this.selectionHalo.position.copy(pos);
        this.selectionHalo.scale.setScalar(0.16 + 0.05 * pulse);
        this.selectionHalo.material.opacity = 0.24 + 0.2 * pulse;
        this.selectionHalo.visible = true;

        this.selectionRing.position.copy(pos);
        this.selectionRing.scale.setScalar(0.24 + 0.06 * pulse);
        this.selectionRing.material.opacity = 0.65 + 0.25 * pulse;
        this.selectionRing.lookAt(this.camera.position);
        this.selectionRing.visible = true;
        return;
      }
    }
    const node = this.nodeById.get(target.moduleId);
    if (node) {
      this.selectionHalo.position.copy(node.mesh.position);
      this.selectionHalo.scale.setScalar(node.size * (1.36 + 0.08 * pulse));
      this.selectionHalo.material.opacity = this.drilled === node ? 0.14 : 0.2 + 0.12 * pulse;
      this.selectionHalo.visible = true;

      this.selectionRing.position.copy(node.mesh.position);
      this.selectionRing.scale.setScalar(node.size * (1.52 + 0.08 * pulse));
      this.selectionRing.material.opacity = this.drilled === node ? 0.35 : 0.6 + 0.25 * pulse;
      this.selectionRing.lookAt(this.camera.position);
      this.selectionRing.visible = true;
      return;
    }
    this.selectionHalo.visible = false;
    this.selectionRing.visible = false;
  }

  /* ------------------------------------------------------------------ loop */

  private updateRunning(): void {
    const should = this.visible && this.onScreen;
    if (should && !this.running) {
      this.running = true;
      this.dirty = true;
      this.lastRender = performance.now();
      this.raf = requestAnimationFrame(this.tick);
    } else if (!should && this.running) {
      this.running = false;
      cancelAnimationFrame(this.raf);
    }
  }

  private readonly tick = (now: number): void => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.tick);

    if (this.hoverPending) {
      this.hoverPending = false;
      this.processHover();
    }

    const interacting = this.dragging || now - this.lastInteraction < 2500 || this.tween !== null;
    const shockLive = this.shock !== null && this.shock.visible;
    const haloLive = this.haloCount > 0;
    const ambient =
      this.controls.autoRotate ||
      (!this.reducedMotion && (this.nodes.length > 0 || this.particle !== null)) ||
      shockLive;
    // Full rate while the user (or a camera flight) moves; 30 fps for ambient
    // motion; 2 fps to finish activity fades under reduced motion; else on demand.
    const interval = interacting || shockLive ? 0 : ambient ? 1000 / 30 : haloLive ? 500 : Infinity;
    if (!this.dirty && now - this.lastRender < interval) return;
    if (this.width < 2 || this.height < 2) return;

    const dt = Math.min(0.1, Math.max(0, (now - this.lastRender) / 1000));
    this.lastRender = now;
    this.time += dt;
    const t = this.time;

    if (this.tween) {
      this.tween.t = Math.min(1, this.tween.t + dt / 0.85);
      const x = this.tween.t;
      const ease = x < 0.5 ? 2 * x * x : -1 + (4 - 2 * x) * x;
      this.camera.position.lerpVectors(this.tweenFromPos, this.tweenToPos, ease);
      this.controls.target.lerpVectors(this.tweenFromTarget, this.tweenToTarget, ease);
      if (this.tween.t >= 1) this.tween = null;
    }
    this.controls.update(dt);

    if (!this.reducedMotion) {
      // Gentle float, as upstream; files stay put so edges stay attached.
      for (const n of this.nodes) {
        const dy = Math.sin(t * 0.5 + n.i) * 0.04;
        n.mesh.position.y = n.base.y + dy;
        n.glow.position.y = n.base.y + dy;
        n.core.position.y = n.base.y + dy;
        n.ring.position.y = n.base.y + dy;
        if (n.label) n.label.position.y = n.base.y + n.labelBaseY + dy;
        if (n.role === 'origin') n.mesh.material.emissiveIntensity = 0.5 + Math.sin(t * 3) * 0.3;
        else if (n.role === 'affected') n.mesh.material.emissiveIntensity = 0.3 + Math.sin(t * 2 + n.risk * 0.1) * 0.15;
      }
      this.pLight.intensity = 3 + Math.sin(t * 0.8) * 0.6;
      this.placeSatellites(t);
      this.placeFlow(t);
      this.dust.rotation.y = t * 0.012;
      for (const n of this.nebula) n.material.rotation = t * 0.01;
    }

    if (this.shock && this.shock.visible) {
      this.shockRadius += dt * 1.8;
      const max = 12 * Math.max(1, this.spreadK * 0.5);
      if (this.shockRadius > max) this.shock.visible = false;
      else {
        this.shock.scale.setScalar(this.shockRadius);
        this.shock.material.opacity = Math.max(0, 0.6 * (1 - this.shockRadius / max));
      }
    }

    if (this.particle && this.trail && this.routePoints.length >= 2 && !this.reducedMotion) {
      this.routeProgress += dt * 0.18;
      if (this.routeProgress > 1) this.routeProgress = 0;
      const segs = this.routePoints.length - 1;
      const g = this.routeProgress * segs;
      const si = Math.min(Math.floor(g), segs - 1);
      this.particle.position.lerpVectors(this.routePoints[si]!, this.routePoints[si + 1]!, g - si);
      this.trail.position.copy(this.particle.position);
      this.particle.material.opacity = 0.8 + Math.sin(t * 8) * 0.2;
      this.trail.material.opacity = 0.1 + Math.sin(t * 4) * 0.05;
    }

    const live = this.updateHalos(now);
    if (!live && this.haloCount > 0) this.haloCount = 0;

    // Jargonaut: keep selection beacon synced and degrade gracefully if WebGL postprocessing or rendering fails.
    this.updateSelectionBeacon(t);
    try {
      if (this.useComposer && this.composer) {
        this.composer.render(dt);
      } else {
        this.renderer.render(this.scene, this.camera);
      }
    } catch {
      if (this.useComposer) {
        this.useComposer = false;
        try {
          this.renderer.render(this.scene, this.camera);
        } catch {
          this.running = false;
          cancelAnimationFrame(this.raf);
          this.opts.onContextLost();
          return;
        }
      } else {
        this.running = false;
        cancelAnimationFrame(this.raf);
        this.opts.onContextLost();
        return;
      }
    }
    this.dirty = false;
  };

  /* ---------------------------------------------------------- interaction */

  private pick(clientX: number, clientY: number): AtlasHit | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, this.camera);
    if (this.files && this.drilled) {
      this.hits.length = 0;
      this.raycaster.intersectObject(this.files, false, this.hits);
      const id = this.hits[0]?.instanceId;
      if (id !== undefined && this.fileList[id]) return { kind: 'file', file: this.fileList[id]!, moduleId: this.drilled.id };
    }
    this.hits.length = 0;
    this.raycaster.intersectObjects(this.moduleMeshes, false, this.hits);
    const obj = this.hits[0]?.object;
    const id = obj?.userData.moduleId as string | undefined;
    return id ? { kind: 'module', moduleId: id } : null;
  }

  private processHover(): void {
    const hit = this.pick(this.hoverX, this.hoverY);
    const key = hit ? (hit.kind === 'file' ? `f:${hit.file}` : `m:${hit.moduleId}`) : '';
    this.renderer.domElement.style.cursor = hit ? 'pointer' : this.dragging ? 'grabbing' : 'grab';
    if (key !== this.hoverKey || hit) this.opts.onHover(hit, this.hoverX, this.hoverY);
    this.hoverKey = key;
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    this.hoverX = e.clientX;
    this.hoverY = e.clientY;
    this.hoverPending = true;
    if (!this.running) this.processHover();
  };

  private readonly onPointerLeave = (): void => {
    this.hoverPending = false;
    if (this.hoverKey) this.opts.onHover(null, 0, 0);
    this.hoverKey = '';
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    this.downX = e.clientX;
    this.downY = e.clientY;
  };

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    if (Math.hypot(e.clientX - this.downX, e.clientY - this.downY) > 5) return;
    const hit = this.pick(e.clientX, e.clientY);
    if (hit) this.opts.onPick(hit);
  };

  private readonly onControlStart = (): void => {
    this.dragging = true;
    this.tween = null;
  };

  private readonly onControlEnd = (): void => {
    this.dragging = false;
    this.lastInteraction = performance.now();
  };

  private readonly onControlChange = (): void => {
    if (this.dragging) this.dirty = true;
  };

  private readonly onResize = (): void => {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w < 2 || h < 2) {
      this.width = w;
      this.height = h;
      return;
    }
    this.width = w;
    this.height = h;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.composer?.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.composer?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.dirty = true;
  };

  private readonly onVisibility = (): void => {
    this.visible = !document.hidden;
    this.updateRunning();
  };

  private readonly onContextLost = (e: Event): void => {
    e.preventDefault();
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.opts.onContextLost();
  };
}
