/**
 * The time warp on screen: the owner's LightSpeed shader (src/visuals/light-speed) fills the screen, Replay opens behind
 * it, and it fades away. Pointer-transparent, about 2.2 s; with reduced motion only the words show. `onArrive` fires
 * once, mid-way, so Morf's answer morphs in while the warp clears.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactElement } from 'react';
import { createPortal } from 'react-dom';

import { LightSpeed } from '../visuals/light-speed';
import { timeWarp } from './warp';
import './time-warp.css';

const LENGTH_MS = 2_200;
const ARRIVE_MS = 1_100;

export function TimeWarp({ onArrive }: { onArrive: () => void }): ReactElement | null {
  const { n } = useSyncExternalStore(timeWarp.subscribe, timeWarp.get, timeWarp.get);
  const [playing, setPlaying] = useState(0);
  const arrive = useRef(onArrive);
  arrive.current = onArrive;
  const seen = useRef(n);

  useEffect(() => {
    if (n === seen.current) return undefined;
    seen.current = n;
    setPlaying(n);
    const there = window.setTimeout(() => arrive.current(), ARRIVE_MS);
    const done = window.setTimeout(() => setPlaying(0), LENGTH_MS);
    return () => { window.clearTimeout(there); window.clearTimeout(done); };
  }, [n]);

  if (!playing || typeof document === 'undefined') return null;
  // On the page itself, above every layer and window card: a layer's own transform must not hold it in.
  return createPortal(
    <div key={playing} className="time-warp" role="status" aria-live="polite">
      <div className="time-warp__light">
        <LightSpeed className="tw:relative tw:w-screen tw:h-screen tw:bg-black tw:overflow-hidden" />
      </div>
      <p className="time-warp__words">Rewinding your last 12 months…</p>
    </div>,
    document.body,
  );
}
