// @ts-nocheck
/**
 * A slowly turning sphere of linked, pulsing nodes with a soft glow behind it (owner, 2026-10-26: the pasted shadcn
 * component's background, ported). The pasted version was an iframe that loaded three.js, Tailwind and fonts from public
 * CDNs and then hid everything but the canvas; here the same scene runs straight on the app's own `three`, so nothing is
 * fetched at runtime. Pauses off screen and in hidden tabs; draws one still frame under reduced motion.
 */
import { useEffect, useRef, type CSSProperties } from 'react';
import {
  AdditiveBlending,
  BufferGeometry,
  Float32BufferAttribute,
  Fog,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  SphereGeometry,
  WebGLRenderer,
} from 'three';

import './topology-field.css';

type EffectMode = 'light' | 'dark';

export type TopologyFieldProps = {
  mode?: EffectMode;
  hue?: number;
  saturation?: number;
  brightness?: number;
  className?: string;
  style?: CSSProperties;
};

export const TOPOLOGY_FIELD_DEFAULTS = {
  mode: 'dark',
  hue: 0,
  saturation: 1,
  brightness: 1,
} as const;

const NODES = 120;
const LINK_DISTANCE = 0.45;

const clamp = (value: number, minimum: number, maximum: number) => Math.min(maximum, Math.max(minimum, value));

export default function TopologyField({
  mode = TOPOLOGY_FIELD_DEFAULTS.mode,
  hue = TOPOLOGY_FIELD_DEFAULTS.hue,
  saturation = TOPOLOGY_FIELD_DEFAULTS.saturation,
  brightness = TOPOLOGY_FIELD_DEFAULTS.brightness,
  className,
  style,
}: TopologyFieldProps) {
  const box = useRef<HTMLDivElement>(null);
  const glow = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = box.current;
    const glowEl = glow.current;
    const paper = canvas.current;
    if (!el || !glowEl || !paper) return undefined;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas: paper, alpha: true, antialias: true });
    } catch {
      return undefined; // no WebGL: the card keeps its plain wall
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    const scene = new Scene();
    scene.fog = new Fog(0x0a0a0a, 300, 950);
    const camera = new PerspectiveCamera(60, 1, 1, 2000);
    camera.position.z = 650;
    const group = new Group();
    scene.add(group);

    // Nodes on a sphere, spaced by the golden spiral.
    const nodeGeo = new SphereGeometry(1, 16, 16);
    const nodes: Mesh<SphereGeometry, MeshBasicMaterial>[] = [];
    const pulse: { base: number; speed: number; offset: number }[] = [];
    for (let i = 0; i < NODES; i++) {
      const phi = Math.acos(-1 + (2 * i) / NODES);
      const theta = Math.sqrt(NODES * Math.PI) * phi;
      const mesh = new Mesh(nodeGeo, new MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9 }));
      mesh.position.set(Math.cos(theta) * Math.sin(phi), Math.sin(theta) * Math.sin(phi), Math.cos(phi));
      pulse.push({ base: Math.random() * 1.5 + 1, speed: Math.random() * 0.02 + 0.015, offset: Math.random() * Math.PI * 2 });
      group.add(mesh);
      nodes.push(mesh);
    }

    // A line between every pair of near neighbours, brighter the closer they are.
    const linePos: number[] = [];
    const lineColors: number[] = [];
    for (let i = 0; i < NODES; i++) {
      for (let j = i + 1; j < NODES; j++) {
        const dist = nodes[i]!.position.distanceTo(nodes[j]!.position);
        if (dist >= LINK_DISTANCE) continue;
        const a = nodes[i]!.position;
        const b = nodes[j]!.position;
        linePos.push(a.x, a.y, a.z, b.x, b.y, b.z);
        const alpha = (1 - dist / LINK_DISTANCE) * 0.8;
        lineColors.push(alpha, alpha, alpha, alpha, alpha, alpha);
      }
    }
    const lineGeo = new BufferGeometry();
    lineGeo.setAttribute('position', new Float32BufferAttribute(linePos, 3));
    lineGeo.setAttribute('color', new Float32BufferAttribute(lineColors, 3));
    const lineMat = new LineBasicMaterial({ vertexColors: true, transparent: true, blending: AdditiveBlending, depthWrite: false, opacity: 0.65 });
    group.add(new LineSegments(lineGeo, lineMat));

    let width = 1;
    let height = 1;
    const resize = () => {
      width = Math.max(1, el.clientWidth);
      height = Math.max(1, el.clientHeight);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      const wide = width > 768;
      const R = wide ? 380 : 200;
      group.scale.set(R, R, R);
      const centerX = wide ? width * 0.2 : 0;
      const centerY = wide ? -height * 0.05 : -height * 0.2;
      group.position.set(centerX, centerY, 0);
      glowEl.style.left = `${width / 2 + centerX}px`;
      glowEl.style.top = `${height / 2 - centerY}px`;
      glowEl.style.width = `${R * 2.8}px`;
      glowEl.style.height = `${R * 2.8}px`;
    };

    let time = 0;
    let raf = 0;
    let onScreen = true;
    let disposed = false;
    const frame = () => {
      group.rotation.y = time * 0.0018;
      group.rotation.x = 0.2;
      group.rotation.z = time * 0.0006;
      for (let i = 0; i < nodes.length; i++) {
        const p = pulse[i]!;
        const beat = (Math.sin(time * p.speed + p.offset) + 1) / 2;
        const scale = (p.base + beat * 1.8) / group.scale.x;
        nodes[i]!.scale.set(scale, scale, scale);
        nodes[i]!.material.opacity = 0.4 + beat * 0.6;
      }
      renderer.render(scene, camera);
    };
    const loop = () => {
      raf = 0;
      if (disposed || !onScreen || document.hidden) return;
      time += 1;
      frame();
      raf = requestAnimationFrame(loop);
    };
    const wake = () => {
      if (!raf && !reduced) raf = requestAnimationFrame(loop);
    };

    const ro = new ResizeObserver(() => {
      resize();
      if (reduced) frame();
    });
    ro.observe(el);
    const io = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      wake();
    });
    io.observe(el);
    const onVisibility = () => wake();
    document.addEventListener('visibilitychange', onVisibility);

    resize();
    if (reduced) {
      time = 240;
      frame();
    } else {
      wake();
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      nodeGeo.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      for (const n of nodes) n.material.dispose();
      renderer.dispose();
    };
  }, []);

  const safeHue = clamp(hue, -180, 180);
  const safeSaturation = clamp(saturation, 0, 2);
  const safeBrightness = clamp(brightness, 0.35, 1.65);
  const filter = safeHue === 0 && safeSaturation === 1 && safeBrightness === 1 ? undefined : `hue-rotate(${safeHue}deg) saturate(${safeSaturation}) brightness(${safeBrightness})`;

  return (
    <div ref={box} aria-hidden data-mode={mode === 'light' ? 'light' : 'dark'} data-slot="topology-field" className={className ? `topology-field ${className}` : 'topology-field'} style={{ filter, ...style }}>
      <div ref={glow} className="topology-field__glow" />
      <canvas ref={canvas} className="topology-field__canvas" />
    </div>
  );
}

export { TopologyField };
