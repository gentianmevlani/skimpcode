/** Motion graphics in the video editor: a recipe playing live, and the card that changes it. */
import { useEffect, useRef, useState } from 'react';
import {
  GEN, MOTION_ASPECTS, MOTION_PALETTES, MOTION_STYLES, motionLengths, motionSeconds, motionWords, readMotion, restyle, setMotionWord, styleOf, toCart, withSeconds, type MotionRecipe,
} from '../../../shared/motion';
import { ComposerSelect } from './ui';
import './canvas.css';

const SIZE: Readonly<Record<string, readonly [number, number]>> = { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [1080, 1080] };
export const lessMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
let fonts: Promise<unknown> | undefined;
/** The engine draws letters once and keeps them, so its fonts come first. Without them it falls back to the Mac's own. */
const ready = () => (fonts ??= Promise.all(['GenDisplay', 'GenArmy'].map((f) => document.fonts.load(`800 20px ${f}`))).catch(() => undefined));

/** Plays a recipe over and over. Paused, it holds the moment it was at, and shows changes there. */
export function MotionView({ recipe, playing, scale = 1 }: { readonly recipe: MotionRecipe; readonly playing: boolean; /** Of the clip's own size. */ readonly scale?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<ReturnType<typeof GEN.stage> | null>(null);
  const now = useRef({ recipe, at: motionSeconds(recipe) * (playing ? 0 : 0.85) });
  now.current.recipe = recipe;
  const [w, h] = SIZE[recipe.aspect]!;
  useEffect(() => {
    let here = true;
    void ready().then(() => {
      if (!here) return;
      const { recipe: r, at } = now.current;
      // Between words it cannot play, and the engine would show a sample word of its own: the last picture stays.
      if (stage.current && !readMotion(r)) return;
      if (stage.current) stage.current.setCart(toCart(r), true); else stage.current = GEN.stage(canvas.current, toCart(r));
      now.current.at = Math.min(at, motionSeconds(r) - 0.01);
      stage.current.renderAt(now.current.at * r.speed);
    });
    return () => { here = false; };
  }, [recipe]);
  useEffect(() => {
    if (!playing) return undefined;
    let last = performance.now();
    const tick = (time: number) => {
      const { recipe: r, at } = now.current;
      now.current.at = (at + Math.min(0.25, (time - last) / 1000)) % motionSeconds(r);
      last = time;
      stage.current?.advanceTo(now.current.at * r.speed);
      raf = requestAnimationFrame(tick);
    };
    let raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing]);
  return <canvas ref={canvas} className="mo-view" width={w * scale} height={h * scale} role="img" aria-label={motionWords(recipe).map((t) => t.text).join(', ') || 'Motion graphics'} />;
}

const SPEEDS = [{ id: '0.5', label: 'Half speed' }, { id: '1', label: 'Normal speed' }, { id: '1.5', label: 'Fast' }, { id: '2', label: 'Double speed' }];
const COLORS = [['bg', 'Background'], ['ink', 'Main'], ['accent', 'Accent']] as const;
/** Two recipes that play the same. */
export const sameMotion = (a: MotionRecipe, b: MotionRecipe) => JSON.stringify(readMotion(a)) === JSON.stringify(readMotion(b));

export function MotionCard({ n, recipe, changed, busy, onChange, onSave, onClose }: {
  /** Its place in the film. Missing for a clip that is not in it yet. */
  readonly n?: number;
  readonly recipe: MotionRecipe;
  /** It differs from the clip in the film. */
  readonly changed: boolean;
  readonly busy: boolean;
  readonly onChange: (recipe: MotionRecipe) => void; readonly onSave: () => void; readonly onClose: () => void;
}) {
  const words = motionWords(recipe);
  const plays = Boolean(readMotion(recipe));
  const named = MOTION_PALETTES.find((p) => p.bg === recipe.palette.bg && p.ink === recipe.palette.ink && p.accent === recipe.palette.accent)?.name;
  return (
    <div className="sd-box sd-card" data-testid="motion-card">
      <header><b>{n ? `Shot ${n}` : 'New motion clip'}</b><button type="button" className="btn small" onClick={onClose}>{n ? 'Done' : 'Cancel'}</button></header>
      {words.length ? (
        <div className="mo-words" role="group" aria-label="Words">
          {words.map((t) => <input key={t.path.join()} type="text" value={t.text} maxLength={120} aria-label="Words" title="Use / to start a new line" onChange={(e) => onChange(setMotionWord(recipe, t.path, e.target.value))} data-testid="motion-word" />)}
        </div>
      ) : null}
      <div className="sd-opts">
        {recipe.shots.map((shot, i) => (
          <ComposerSelect key={i} ariaLabel={recipe.shots.length > 1 ? `Style of part ${i + 1}` : 'Style'} title={recipe.shots.length > 1 ? `Style of part ${i + 1}` : 'Style'} value={styleOf(shot)} testId="motion-style"
            options={MOTION_STYLES.map((s) => ({ id: s.id, label: s.label }))}
            onChange={(style) => onChange({ ...recipe, shots: recipe.shots.map((s, k) => (k === i ? restyle(s, style, motionWords({ shots: [s] }).map((t) => t.text)) : s)) })} />
        ))}
        <ComposerSelect ariaLabel="Colors" title="Colors" value={named ?? ''} options={[...(named ? [] : [{ id: '', label: 'Own colors' }]), ...MOTION_PALETTES.map((p) => ({ id: p.name, label: p.name }))]}
          onChange={(name) => { const { name: _, ...palette } = MOTION_PALETTES.find((p) => p.name === name) ?? { name, ...recipe.palette }; onChange({ ...recipe, palette }); }} />
        {COLORS.map(([key, label]) => <input key={key} type="color" className="mo-color" value={recipe.palette[key]} aria-label={`${label} color`} title={`${label} color`} onChange={(e) => onChange({ ...recipe, palette: { ...recipe.palette, [key]: e.target.value } })} />)}
        <ComposerSelect ariaLabel="Speed" title="Speed" value={String(recipe.speed)} options={SPEEDS.some((s) => s.id === String(recipe.speed)) ? SPEEDS : [{ id: String(recipe.speed), label: `${recipe.speed}×` }, ...SPEEDS]} onChange={(v) => onChange({ ...recipe, speed: Number(v) })} />
        <ComposerSelect ariaLabel="Length" title="Length" value={String(motionSeconds(recipe))} options={motionLengths(recipe).map((s) => ({ id: String(s), label: `${s}s` }))} onChange={(v) => onChange(withSeconds(recipe, Number(v)))} />
        <ComposerSelect ariaLabel="Shape" title="Shape" value={recipe.aspect} options={MOTION_ASPECTS.map((a) => ({ id: a, label: a }))} onChange={(aspect) => onChange({ ...recipe, aspect })} />
        <span className="sd-gap" />
        {!plays ? <small role="status">Add some words first</small> : n && changed && !busy ? <small role="status">Not in the film yet</small> : null}
        <button type="button" className="btn small primary" disabled={busy || !plays || !changed} onClick={onSave} data-testid="motion-save">{n ? 'Update clip' : 'Add to film'}</button>
      </div>
    </div>
  );
}
