// @ts-nocheck — vendored from Morf (see SOURCE-COMMIT).
/**
 * Visual primitives for the atlas scene: a fresnel rim shader for module halos,
 * a polar floor, nebula and soft-dot sprite textures, two-line labels, and the
 * curved dependency arcs with the particles that flow along them. Everything is
 * built once per data set; nothing here allocates per frame.
 */
import * as THREE from 'three';

/* --------------------------------------------------------------- rim halo */

const RIM_VERTEX = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }
`;

const RIM_FRAGMENT = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uPower;
  varying vec3 vNormal;
  varying vec3 vView;
  void main() {
    float f = 1.0 - abs(dot(normalize(vNormal), normalize(vView)));
    float rim = pow(f, uPower);
    gl_FragColor = vec4(uColor * rim * uIntensity, rim * uIntensity);
  }
`;

export type RimMaterial = THREE.ShaderMaterial & {
  uniforms: { uColor: { value: THREE.Color }; uIntensity: { value: number }; uPower: { value: number } };
};

/** An additive fresnel shell: bright at the silhouette, clear through the middle. */
export function rimMaterial(color: THREE.ColorRepresentation, intensity: number, power = 2.6): RimMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uIntensity: { value: intensity }, uPower: { value: power } },
    vertexShader: RIM_VERTEX,
    fragmentShader: RIM_FRAGMENT,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
  }) as RimMaterial;
}

/* --------------------------------------------------------------- textures */

/** A soft round dot (stars, satellites, flow particles). */
export function dotTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.25, 'rgba(255,255,255,0.85)');
    g.addColorStop(0.6, 'rgba(255,255,255,0.18)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A wide, very soft cloud for the nebula behind the map. */
export function nebulaTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, 'rgba(255,255,255,0.55)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.18)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.04)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 256, 256);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * A two-line label: the name, and a small stat line under it. Drawn at 2x so it
 * stays crisp when the camera comes close.
 */
export function labelTexture(title: string, sub: string | null, accent: string): THREE.CanvasTexture {
  const W = 512;
  const H = 144;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const fit = (text: string, max: number): string => {
      let t = text;
      while (t.length > 1 && ctx.measureText(t).width > max) t = t.slice(0, -1);
      return t === text ? t : `${t.slice(0, -1)}…`;
    };
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 10;
    // Jargonaut: prefer bundled Google Sans Flex and Google Sans Code for 3D sprite labels.
    ctx.font = '600 46px "Google Sans Flex", -apple-system, "SF Pro Display", system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.96)';
    ctx.fillText(fit(title, W - 40), W / 2, 60);
    if (sub) {
      ctx.font = '500 26px "Google Sans Code", "SF Mono", ui-monospace, Menlo, monospace';
      ctx.fillStyle = 'rgba(255,255,255,0.56)';
      const s = fit(sub.toUpperCase(), W - 80);
      // A small accent tick before the stat line.
      const w = ctx.measureText(s).width;
      ctx.fillText(s, W / 2 + 10, 104);
      ctx.shadowBlur = 0;
      ctx.fillStyle = accent;
      ctx.beginPath();
      ctx.arc(W / 2 - w / 2 - 8, 95, 5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/* ------------------------------------------------------------------ floor */

/** Concentric rings and spokes that fade toward the rim, with finer minor rings. */
export function polarFloor(radius = 10, rings = 10, spokes = 36): THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial> {
  const pos: number[] = [];
  const col: number[] = [];
  // Jargonaut: Obsidian + Ember polar floor (warm ember core fading into quiet obsidian-slate).
  const coreTint = new THREE.Color('#ff7a1a');
  const rimTint = new THREE.Color('#6b7280');
  const tmpTint = new THREE.Color();
  const push = (x: number, z: number, a: number) => {
    const dist = Math.min(1, Math.hypot(x, z) / Math.max(0.001, radius));
    tmpTint.copy(coreTint).lerp(rimTint, Math.pow(dist, 0.75));
    pos.push(x, 0, z);
    col.push(tmpTint.r * a, tmpTint.g * a, tmpTint.b * a);
  };
  const seg = 128;
  for (let r = 1; r <= rings * 2; r++) {
    const rr = (r / (rings * 2)) * radius;
    const major = r % 2 === 0;
    const a = (major ? 0.32 : 0.12) * (1 - (rr / radius) * 0.85);
    for (let i = 0; i < seg; i++) {
      const t0 = (i / seg) * Math.PI * 2;
      const t1 = ((i + 1) / seg) * Math.PI * 2;
      push(Math.cos(t0) * rr, Math.sin(t0) * rr, a);
      push(Math.cos(t1) * rr, Math.sin(t1) * rr, a);
    }
  }
  for (let s = 0; s < spokes; s++) {
    const t = (s / spokes) * Math.PI * 2;
    const major = s % 3 === 0;
    const inner = radius * (major ? 0.1 : 0.3);
    const steps = 8;
    for (let k = 0; k < steps; k++) {
      const r0 = inner + ((radius - inner) * k) / steps;
      const r1 = inner + ((radius - inner) * (k + 1)) / steps;
      const a0 = (major ? 0.22 : 0.08) * (1 - r0 / radius);
      const a1 = (major ? 0.22 : 0.08) * (1 - r1 / radius);
      push(Math.cos(t) * r0, Math.sin(t) * r0, a0);
      push(Math.cos(t) * r1, Math.sin(t) * r1, a1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return new THREE.LineSegments(
    geo,
    new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 1, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
}

/* ------------------------------------------------------------------- arcs */

export const ARC_SEGMENTS = 24;

/** The control point that lifts an arc between two modules up and away from the cloud's centre. */
export function arcControl(a: THREE.Vector3, b: THREE.Vector3, centre: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  out.addVectors(a, b).multiplyScalar(0.5);
  const d = a.distanceTo(b);
  const away = out.clone().sub(centre);
  if (away.lengthSq() < 1e-6) away.set(0, 1, 0);
  away.normalize();
  out.addScaledVector(away, d * 0.18);
  out.y += d * 0.22;
  return out;
}

/** Point on the quadratic Bézier a → c → b at t, written into `out`. */
export function bezier(a: THREE.Vector3, c: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const u = 1 - t;
  out.set(
    u * u * a.x + 2 * u * t * c.x + t * t * b.x,
    u * u * a.y + 2 * u * t * c.y + t * t * b.y,
    u * u * a.z + 2 * u * t * c.z + t * t * b.z,
  );
  return out;
}
