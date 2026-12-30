/** Every theme draws its own instruments: the gauge on each agent and the shape of a graph. Same figures, same reading
 *  order (clockwise from the lower left; days left to right); only the drawing changes. Colors live in chart-looks.css. */
import { useId, type CSSProperties, type ReactNode } from 'react';
import type { ThemeId } from '../themes';
import './chart-looks.css';

type P2 = readonly [number, number];
const n = (v: number) => v.toFixed(2);
const poly = (pts: readonly P2[]) => pts.map(([x, y]) => `${n(x)},${n(y)}`).join(' ');
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
/** Steady, uneven-looking number in 0..1 for hand-made shapes. */
const rough = (i: number) => { const v = Math.sin(i * 12.9898 + 4.1) * 43758.5453; return v - Math.floor(v); };

/** A smooth path through points that never overshoots between them. */
export function smooth(pts: readonly P2[]): string {
  if (!pts.length) return '';
  let d = `M${n(pts[0]![0])},${n(pts[0]![1])}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i]!, [x1, y1] = pts[i + 1]!;
    const cx = n((x0 + x1) / 2);
    d += ` C${cx},${n(y0)} ${cx},${n(y1)} ${n(x1)},${n(y1)}`;
  }
  return d;
}
const sharp = (pts: readonly P2[]) => `M${pts.map(([x, y]) => `${n(x)},${n(y)}`).join(' L')}`;
const steps = (pts: readonly P2[]) => pts.map(([x, y], i) => (i ? `H${n((x + pts[i - 1]![0]) / 2)} V${n(y)} H${n(x)}` : `M${n(x)},${n(y)}`)).join(' ');

/** The line a small trend uses, in the theme's hand. */
export const trendLine = (theme: ThemeId, pts: readonly P2[]): string =>
  theme === 'gunmetal' ? steps(pts) : theme === 'blueprint' || theme === 'pitch' || theme === 'ice' ? sharp(pts) : smooth(pts);

/* ---------------- graph ---------------- */

/** These stand one mark on each day, so days sit in the middle of equal slots instead of on both edges. */
export const inColumns = (theme: ThemeId) => theme === 'pitch' || theme === 'onyx' || theme === 'chrome';

/** `pts` in pixels inside a W by H box, zero at the bottom. */
export function Plot({ theme, pts, W, H }: { readonly theme: ThemeId; readonly pts: readonly P2[]; readonly W: number; readonly H: number }) {
  const id = useId().replace(/:/g, '');
  const slot = W / pts.length;
  const under = (line: string) => `${line} L${n(W)},${n(H)} L0,${n(H)} Z`;

  switch (theme) {
    case 'pitch': { // machined segments that fill from the bottom
      const w = Math.min(slot * .66, 40), rows = Math.max(3, Math.floor(H / 9));
      return <>{pts.map(([x, y], c) => {
        const lit = Math.round(((H - y) / H) * rows);
        return range(rows).map((r) => {
          const b = H - r * (H / rows);
          return <polygon key={`${c}.${r}`} className={r >= lit ? 'pl-off' : r === lit - 1 ? 'pl-second' : 'pl-fill'} points={poly([[x - w / 2, b], [x + w / 2, b], [x + w / 2, b - 6], [x - w / 2, b - 6]])} />;
        });
      })}</>;
    }
    case 'classic': { // the camera's histogram, with the red dot over the peak
      const count = Math.max(24, Math.floor(W / 5)), bw = W / count;
      const peak = pts.reduce((a, b) => (b[1] < a[1] ? b : a));
      return <>
        {range(count).map((i) => {
          const at = ((i + .5) / count) * (pts.length - 1), k = Math.floor(at), t = at - k, e = t * t * (3 - 2 * t);
          const y = pts[k]![1] + (pts[Math.min(k + 1, pts.length - 1)]![1] - pts[k]![1]) * e;
          return <rect key={i} className="pl-fill" x={n(i * bw)} y={n(y)} width={n(bw - 1)} height={n(H - y)} style={{ opacity: .38 + .5 * ((H - y) / H) }} />;
        })}
        <circle className="pl-second" cx={peak[0]} cy={Math.max(4, peak[1] - 8)} r="3.5" />
      </>;
    }
    case 'espresso': { // the tide coming in: water under the line, a lip of foam along it
      const line = smooth(pts), deep = smooth(pts.map(([x, y]) => [x, H - (H - y) * .52] as const)), end = pts[pts.length - 1]!;
      return <>
        <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop className="pl-stop" stopOpacity=".5" offset="0" /><stop className="pl-stop" stopOpacity=".16" offset="1" /></linearGradient></defs>
        <path d={under(line)} fill={`url(#${id})`} /><path className="pl-wash" d={under(deep)} />
        <path className="pl-foam" d={line} /><path className="pl-line" d={line} />
        <circle className="pl-second" cx={n(end[0] - 5)} cy={n(end[1])} r="4.5" />
      </>;
    }
    case 'slate': // one line and its echoes, like swell
      return <>{range(4).map((k) => {
        const line = smooth(pts.map(([x, y]) => [x, H - (H - y) * (1 - k * .23)] as const));
        return <g key={k}><path className="pl-wash" d={under(line)} /><path className={k ? 'pl-echo' : 'pl-line'} style={k ? { opacity: .8 - k * .17 } : undefined} d={line} /></g>;
      })}</>;
    case 'gunmetal': { // strip-chart recorder: steps over hazard hatching
      const line = steps(pts), end = pts[pts.length - 1]!;
      return <>
        <defs><pattern id={id} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect className="pl-hatch" width="4" height="9" /></pattern></defs>
        <path d={under(line)} fill={`url(#${id})`} /><path className="pl-line" d={line} />
        <circle className="pl-second" cx={n(end[0] - 5)} cy={n(end[1])} r="4.5" />
      </>;
    }
    case 'onyx': // stones on hairline stems
      return <>{pts.map(([x, y], i) => {
        const k = Math.max(y, 8);
        return <g key={i}><path className="pl-stem" d={`M${n(x)},${n(H)} V${n(k)}`} />
          <polygon className="pl-second" points={poly([[x, k - 8], [x + 6, k], [x, k + 8], [x - 6, k]])} /><polygon className="pl-shine" points={poly([[x, k - 8], [x, k + 8], [x - 6, k]])} /></g>;
      })}</>;
    case 'chrome': { // polished cylinders
      const w = Math.min(slot * .56, 34);
      return <>
        <defs><linearGradient id={id}><stop offset="0" stopColor="#0a3554" /><stop offset=".2" stopColor="#3f8fc0" /><stop offset=".34" stopColor="#e3f3fc" /><stop offset=".5" stopColor="#2d78a8" /><stop offset=".8" stopColor="#0b3f63" /><stop offset="1" stopColor="#4d92bb" /></linearGradient></defs>
        {pts.map(([x, y], i) => {
          const k = Math.min(y, H - 5), e = w * .13;
          return <g key={i}><path d={`M${n(x - w / 2)},${n(k)} V${n(H)} H${n(x + w / 2)} V${n(k)} Z`} fill={`url(#${id})`} /><ellipse className="pl-cap" cx={n(x)} cy={n(k)} rx={n(w / 2)} ry={n(e)} /></g>;
        })}
      </>;
    }
    case 'alabaster': { // a ridge in fog: a fine line, and the hill fading out below it
      const line = smooth(pts), end = pts[pts.length - 1]!;
      return <>
        <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop className="pl-stop" stopOpacity=".34" offset="0" /><stop className="pl-stop" stopOpacity="0" offset="1" /></linearGradient></defs>
        <path d={under(line)} fill={`url(#${id})`} /><path className="pl-line" d={line} />
        <circle className="pl-ring" cx={n(end[0] - 5)} cy={n(end[1])} r="4" />
      </>;
    }
    case 'ice': // cut faces, lit from the left
      return <>{pts.slice(0, -1).map(([x0, y0], i) => {
        const [x1, y1] = pts[i + 1]!, m = x0 + (x1 - x0) * (.35 + .3 * rough(i));
        return <g key={i}><polygon className="pl-face" style={{ opacity: .2 }} points={poly([[x0, y0], [m, H], [x0, H]])} />
          <polygon className="pl-face" style={{ opacity: y1 < y0 ? .34 : .5 }} points={poly([[x0, y0], [x1, y1], [m, H]])} />
          <polygon className="pl-face" style={{ opacity: .68 }} points={poly([[x1, y1], [x1, H], [m, H]])} />
          <path className="pl-edge" d={`M${n(x0)},${n(y0)} L${n(m)},${n(H)} L${n(x1)},${n(y1)}`} /></g>;
      })}<path className="pl-line" d={sharp(pts)} /></>;
    case 'porcelain': { // one loaded brush stroke, ending on a gold dot
      const count = 90, up: P2[] = [], down: P2[] = [], end = pts[pts.length - 1]!;
      for (const i of range(count + 1)) {
        const at = (i / count) * (pts.length - 1), k = Math.min(Math.floor(at), pts.length - 2), t = at - k, e = t * t * (3 - 2 * t);
        const x = (i / count) * W, y = pts[k]![1] + (pts[k + 1]![1] - pts[k]![1]) * e;
        const w = .7 + 2.5 * Math.abs(Math.sin(i * .13 + 1)) * Math.sin(Math.PI * Math.min(1, (i + 6) / count)) + .5 * rough(i);
        up.push([x, y - w]); down.unshift([x, y + w * .7]);
      }
      return <><path className="pl-wash" d={under(smooth(pts))} /><polygon className="pl-fill" points={poly([...up, ...down])} /><circle className="pl-second" cx={n(end[0] - 5)} cy={n(end[1])} r="4.5" /></>;
    }
    default: { // Blueprint: points plotted by hand, each with its drop line
      const line = sharp(pts);
      return <><path className="pl-wash" d={under(line)} />
        <path className="pl-drop" d={pts.map(([x, y]) => `M${n(x)},${n(y)} V${n(H)}`).join(' ')} /><path className="pl-line" d={line} />
        <path className="pl-mark" d={pts.map(([x, y]) => `M${n(x - 4)},${n(y)} h8 M${n(x)},${n(y - 4)} v8`).join(' ')} /></>;
    }
  }
}

/* ---------------- gauge ---------------- */

const at = (deg: number, r: number, cx = 100, cy = 100): P2 => [cx + r * Math.sin((deg * Math.PI) / 180), cy - r * Math.cos((deg * Math.PI) / 180)];
const arc = (a: number, b: number, r: number, cx = 100, cy = 100) => {
  const [p, q] = [at(a, r, cx, cy), at(b, r, cx, cy)];
  return `M${n(p[0])},${n(p[1])} A${r},${r} 0 ${b - a > 180 ? 1 : 0} 1 ${n(q[0])},${n(q[1])}`;
};
const band = (a: number, b: number, r0: number, r1: number) => {
  const [p, q] = [at(b, r0), at(a, r0)], big = b - a > 180 ? 1 : 0;
  return `${arc(a, b, r1)} L${n(p[0])},${n(p[1])} A${r0},${r0} 0 ${big} 0 ${n(q[0])},${n(q[1])} Z`;
};
const START = -135, SWEEP = 270;

/** The outer scale shows the short plan window and the inner line the long one; null means the agent reports none. */
export function Gauge({ theme, short, long, high }: { readonly theme: ThemeId; readonly short: number | null; readonly long: number | null; readonly high: number }) {
  const id = useId().replace(/:/g, '');
  const used = Math.max(0, Math.min(100, short ?? 0)) / 100;
  const end = START + SWEEP * used;
  /** How many of `count` marks are lit: any use at all lights one. */
  const lit = (count: number) => (used > 0 ? Math.max(1, Math.round(used * count)) : 0);
  const spin = (deg: number) => `rotate(${n(deg)} 100 100)`;
  const hand = (shape: ReactNode) => (short === null ? null : <g className="ga-hand" style={{ transform: `rotate(${n(end)}deg)` } as CSSProperties}>{shape}</g>);

  let face: ReactNode;
  switch (theme) {
    case 'pitch': { // machined blocks, a marked top end, a white needle
      const count = 27, step = SWEEP / count, on = lit(count);
      face = <>{range(count).map((i) => {
        const a = START + i * step;
        return <polygon key={i} className={i < on ? 'ga-lit' : i >= count - 5 ? 'ga-redline' : 'ga-off'} points={poly([at(a + 1, 96), at(a + step - 1, 96), at(a + step - 1.2, 82), at(a + 1.2, 82)])} />;
      })}{hand(<polygon className="ga-point" points="98.4,2 101.6,2 100.7,27 99.3,27" />)}</>;
      break;
    }
    case 'classic': { // lens barrel: knurling, stops, and the red index
      const count = 91, on = lit(count);
      face = <>{range(count).map((i) => <path key={i} className={i < on ? 'ga-lit-line' : 'ga-off-line'} strokeWidth="1.5" d={`M100,${i % 15 === 0 ? 9 : 13} V22`} transform={spin(START + (i * SWEEP) / (count - 1))} />)}
        {hand(<polygon className="ga-second" points="94,1 106,1 100,11" />)}</>;
      break;
    }
    case 'espresso': { // a shoreline bent round: sand still dry, water up to a pebble
      const tip = at(end, 88);
      face = <><path className="ga-sand" d={arc(START, -START, 88)} />{used > 0 ? <><path className="ga-foam" d={arc(START, end, 88)} /><path className="ga-water" d={arc(START, end, 88)} /><circle className="ga-pebble" cx={n(tip[0])} cy={n(tip[1])} r="7" /></> : null}</>;
      break;
    }
    case 'slate': { // a slack-to-full crescent: the ring swells as the reading climbs
      const swell = (to: number) => {
        const count = Math.max(4, Math.round((to - START) / 4)), out: P2[] = [], back: P2[] = [];
        for (const i of range(count + 1)) {
          const a = START + ((to - START) * i) / count, w = .8 + 5.4 * ((a - START) / SWEEP);
          out.push(at(a, 88 + w)); back.unshift(at(a, 88 - w));
        }
        return poly([...out, ...back]);
      };
      face = <><polygon className="ga-off" points={swell(-START)} />{used > 0 ? <polygon className="ga-lit" points={swell(end)} /> : null}
        {hand(<path className="ga-point" d="M98.9,1 h2.2 v22 h-2.2 Z" />)}</>;
      break;
    }
    case 'gunmetal': // pressure gauge: a machined channel with a hazard end and a steel pointer
      face = <>
        <defs><pattern id={id} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect className="ga-hazard" width="4" height="8" /></pattern></defs>
        <path className="ga-channel" d={band(START, -START, 80, 95)} /><path d={band(START + SWEEP * .8, -START, 80, 95)} fill={`url(#${id})`} />
        {used > 0 ? <path className="ga-lit" d={band(START, end, 82.5, 92.5)} /> : null}
        {range(11).map((i) => <path key={i} className="ga-off-line" strokeWidth="1.6" d="M100,0 V4" transform={spin(START + i * 27)} />)}
        {hand(<polygon className="ga-point" points="96,1 104,1 101.4,27 98.6,27" />)}
      </>;
      break;
    case 'onyx': // dress watch: hairline markers, a stone at twelve, one leaf hand
      face = <>{range(61).map((i) => (i % 5 ? <circle key={i} className="ga-off" cx="100" cy="8" r=".9" transform={spin(START + i * 4.5)} />
        : i === 30 ? <polygon key={i} className="ga-second" points="100,1 105,9 100,17 95,9" /> : <path key={i} className="ga-mark" d="M100,4 V17" transform={spin(START + i * 4.5)} />))}
        {used > 0 ? <path className="ga-lit-line" strokeWidth="1.4" d={arc(START, end, 78)} /> : null}
        {hand(<path className="ga-second" d="M100,2 C103.5,14 102.5,24 100,34 C97.5,24 96.5,14 100,2 Z" />)}</>;
      break;
    case 'chrome': // a bent, polished tube
      face = <><path className="ga-tube" d={arc(START, -START, 88)} />{used > 0 ? <><path className="ga-tube-lit" d={arc(START, end, 88)} /><path className="ga-tube-low" d={arc(START, end, 84.5)} /></> : null}<path className="ga-tube-shine" d={arc(START + 3, -START - 3, 91.5)} /></>;
      break;
    case 'alabaster': { // beads that come out of the fog as the reading climbs
      const count = 37, on = lit(count);
      face = range(count).map((i) => <circle key={i} className={i < on ? 'ga-bead' : 'ga-bead-off'} cx="100" cy="12" r={n(1.6 + 2.6 * (i / (count - 1)))} transform={spin(START + (i * SWEEP) / (count - 1))} />);
      break;
    }
    case 'ice': { // a crown of frost
      const count = 45, on = lit(count);
      face = range(count).map((i) => {
        const tip = 2 + 11 * rough(i), w = 2.6 + 1.2 * rough(i + 50);
        return <g key={i} className={i < on ? 'ga-shard-lit' : 'ga-shard'} transform={spin(START + (i * SWEEP) / (count - 1))}><polygon points={`100,${n(tip)} ${n(100 + w)},24 100,27`} /><polygon points={`100,${n(tip)} ${n(100 - w)},24 100,27`} /></g>;
      });
      break;
    }
    case 'porcelain': { // one turn of the brush
      const stroke = (to: number, thin: number) => {
        const count = Math.max(6, Math.round((to - START) / 3)), out: P2[] = [], back: P2[] = [];
        for (const i of range(count + 1)) {
          const t = i / count, a = START + (to - START) * t, w = thin * (.35 + .65 * Math.sin(Math.PI * Math.min(1, t * .8 + .16)) + .16 * rough(i));
          out.push(at(a, 88 + w)); back.unshift(at(a, 88 - w * .8));
        }
        return poly([...out, ...back]);
      };
      const tip = at(end, 88);
      face = <><polygon className="ga-off" points={stroke(-START, 5)} />{used > 0 ? <><polygon className="ga-lit" points={stroke(end, 8.5)} /><circle className="ga-second" cx={n(tip[0])} cy={n(tip[1])} r="5.5" /></> : null}</>;
      break;
    }
    default: { // Blueprint: a protractor
      const count = 61, on = lit(count);
      face = range(count).map((i) => <line key={i} x1="100" x2="100" y1="6" y2={i % 15 === 0 ? 22 : 17} transform={spin(START + (i * SWEEP) / (count - 1))} className={i < on ? 'is-lit' : ''} style={{ '--i': i } as CSSProperties} />);
    }
  }

  const round = 2 * Math.PI * 70 * (SWEEP / 360);
  return (
    <svg viewBox="0 0 200 200" aria-hidden="true" data-high={short !== null && short >= high ? '' : undefined}>
      {face}
      {long === null ? null : (
        <g transform="rotate(135 100 100)">
          <circle cx="100" cy="100" r="70" className="mc-arc-track" strokeDasharray={`${round} 999`} />
          <circle cx="100" cy="100" r="70" className="mc-arc" data-high={long >= high ? '' : undefined} strokeDasharray={`${(Math.min(100, long) / 100) * round} 999`} />
        </g>
      )}
    </svg>
  );
}
