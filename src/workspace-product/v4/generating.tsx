/**
 * The "generating" look for anything slow (a photo, video, song, document, an export): a blur veil over the
 * media whose edge sweeps down as work progresses, and a shimmering status line. When the work finishes the
 * veil sweeps off and fades, revealing the result.
 *
 * Generators report no progress, so without `progress` it is estimated from the start time: it eases toward 95%
 * over the expected duration and never claims to be done until `running` goes false.
 */
import { useEffect, useRef, useState, type CSSProperties } from 'react';

const STARTING_MS = 3000;
const SWEEP_MS = 900;
const FADE_MS = 600;

export function GenVeil({ running, noun, startedAt, estimateMs = 30_000, progress, working }: {
  readonly running: boolean;
  /** What is being made, for the status line: "image", "video"… */
  readonly noun: string;
  readonly startedAt?: number;
  readonly estimateMs?: number;
  /** Real progress 0..1, when the work reports it. */
  readonly progress?: number;
  /** Replaces "Creating <noun>. May take a moment." */
  readonly working?: string;
}) {
  // Only something seen running gets the reveal: a card that was already done when it mounted shows no veil.
  const [active, setActive] = useState(running);
  const [p, setP] = useState(0);
  const [phase, setPhase] = useState<'starting' | 'generating' | 'completed'>('starting');
  const pRef = useRef(0);
  pRef.current = p;
  const start = useRef(startedAt ?? Date.now());

  useEffect(() => { if (running) setActive(true); }, [running]);

  useEffect(() => {
    if (!active) return undefined;
    let raf = 0;
    if (running) {
      const tick = () => {
        const t = Date.now() - start.current;
        if (progress !== undefined) { setPhase('generating'); setP(Math.min(100, progress * 100)); }
        else if (t < STARTING_MS) setPhase('starting');
        else { setPhase('generating'); setP(95 * (1 - Math.exp(-(t - STARTING_MS) / (estimateMs / 2.5)))); }
        raf = requestAnimationFrame(tick);
      };
      tick();
      return () => cancelAnimationFrame(raf);
    }
    // Finished: sweep from wherever it is to the bottom, then fade out and unmount.
    setPhase('completed');
    const from = pRef.current; const t0 = performance.now();
    const sweep = () => {
      const k = Math.min(1, (performance.now() - t0) / SWEEP_MS);
      setP(from + (100 - from) * (1 - (1 - k) ** 3));
      if (k < 1) raf = requestAnimationFrame(sweep);
    };
    sweep();
    const done = setTimeout(() => setActive(false), SWEEP_MS + FADE_MS);
    return () => { cancelAnimationFrame(raf); clearTimeout(done); };
  }, [active, running, progress, estimateMs]);

  if (!active) return null;
  const mask = p === 0
    ? 'linear-gradient(to bottom, black -5%, black 100%)'
    : `linear-gradient(to bottom, transparent ${p - 5}%, transparent ${p}%, black ${p + 5}%)`;
  const Noun = noun.charAt(0).toUpperCase() + noun.slice(1);
  return (
    <div className={`gen-veil ${phase}`} aria-live="polite">
      <div className="gen-blur" style={{ clipPath: `polygon(0 ${p}%, 100% ${p}%, 100% 100%, 0 100%)`, maskImage: mask, WebkitMaskImage: mask } as CSSProperties} />
      <span className="gen-text">
        {phase === 'starting' ? 'Getting started.' : phase === 'generating' ? working ?? `Creating ${noun}. May take a moment.` : `${Noun} created.`}
      </span>
    </div>
  );
}
