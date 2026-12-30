// @ts-nocheck
/**
 * The clock in Home's top bar: local time, date and zone, ticking on its own. It is part of the
 * hero rather than a widget, so every Home has it and nobody has to add it. The owner picks digital,
 * analog or big digital, with or without seconds, sets the digits' typeface, and can hide the date.
 */
import { useEffect, useState } from 'react';

import type { AnalogFace, ClockFace, ClockStyle } from '../../lib/hero-style';
import { FlipDiskMatrix } from '../ui/flip-disk-matrix';
import { FlipClock } from './FlipClock';
import { LensClock } from './LensClock';

function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer = 0;
    const tick = () => {
      if (!document.hidden) setNow(new Date());
      // Land just after the next whole second so the display never skips one.
      timer = window.setTimeout(tick, 1000 - (Date.now() % 1000) + 5);
    };
    tick();
    const wake = () => !document.hidden && setNow(new Date());
    document.addEventListener('visibilitychange', wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
    };
  }, []);
  return now;
}

const ZONE = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, ' ');
  } catch {
    return '';
  }
})();

/** The lens clock's box in the top card: big enough for its numerals to read, small enough to leave the greeting room. */
const LENS_SIZE = 240;

const NUMERALS = ['12', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11'];

/** The analog dial, drawn in the theme's inks (hero-card.css): the top card's, and the desktop Clock's Analog face. */
export function Analog({ now, seconds, face }: { now: Date; seconds: boolean; face: AnalogFace }) {
  const s = now.getSeconds();
  const m = now.getMinutes() + s / 60;
  const h = (now.getHours() % 12) + m / 60;
  const hand = (deg: number, len: number, cls: string) => (
    <line x1="50" y1="50" x2={50 + len * Math.sin((deg * Math.PI) / 180)} y2={50 - len * Math.cos((deg * Math.PI) / 180)} className={cls} />
  );
  const at = (i: number, r: number) => ({ x: 50 + r * Math.sin((i * 30 * Math.PI) / 180), y: 50 - r * Math.cos((i * 30 * Math.PI) / 180) });
  const hours = Array.from({ length: 12 }, (_, i) => i);
  return (
    <svg viewBox="0 0 100 100" className={`home-clock__face home-clock__face--${face}`} aria-hidden="true">
      {face === 'minimal' || face === 'dots' ? null : <circle cx="50" cy="50" r="47" className="home-clock__rim" />}
      {face === 'ring' && seconds ? (
        // The seconds sweep round the rim as an arc.
        <circle cx="50" cy="50" r="47" pathLength={60} className="home-clock__sweep" style={{ strokeDasharray: `${s + 1} 61` }} transform="rotate(-90 50 50)" />
      ) : null}
      {face === 'classic' || face === 'bold'
        ? hours.map((i) => {
            const a = at(i, i % 3 === 0 ? 36 : 40);
            const b = at(i, 44);
            return <line key={i} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={i % 3 === 0 ? 'home-clock__tick is-major' : 'home-clock__tick'} />;
          })
        : null}
      {face === 'dots' || face === 'minimal'
        ? hours.map((i) => {
            const p = at(i, 42);
            const major = i % 3 === 0;
            return face === 'minimal' && !major ? null : <circle key={i} cx={p.x} cy={p.y} r={major ? 2.2 : 1.3} className={major ? 'home-clock__dot is-major' : 'home-clock__dot'} />;
          })
        : null}
      {face === 'numerals' || face === 'ring'
        ? hours.map((i) => {
            const p = at(i, face === 'ring' ? 35 : 37);
            return face === 'ring' && i % 3 !== 0 ? null : (
              <text key={i} x={p.x} y={p.y} className="home-clock__num" textAnchor="middle" dominantBaseline="central">
                {NUMERALS[i]}
              </text>
            );
          })
        : null}
      {hand(h * 30, face === 'bold' ? 22 : 24, 'home-clock__hand is-hour')}
      {hand(m * 6, face === 'bold' ? 32 : 34, 'home-clock__hand is-minute')}
      {seconds && face !== 'ring' ? hand(s * 6, 38, 'home-clock__hand is-second') : null}
      <circle cx="50" cy="50" r={face === 'bold' ? 3.6 : 2.6} className="home-clock__pin" />
    </svg>
  );
}

export function HeroClock({ style = 'digital', face = 'extruded', analogFace = 'classic', seconds = true, showDate = true }: { style?: ClockStyle; face?: ClockFace; analogFace?: AnalogFace; seconds?: boolean; showDate?: boolean }) {
  const now = useNow();
  if (style === 'off' && !showDate) return null;
  const parts = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).formatToParts(now);
  const time = parts.filter((p) => p.type !== 'dayPeriod').map((p) => p.value).join('').trim();
  const period = parts.find((p) => p.type === 'dayPeriod')?.value;
  const date = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  const dateLine = showDate ? (
    <span className="home-clock__date">
      {date}
      {ZONE ? ` · ${ZONE}` : ''}
    </span>
  ) : null;
  if (style === 'off') return <div className="home-clock">{dateLine}</div>;
  return (
    <div className={`home-clock home-clock--${style} home-clock--face-${face}`} role="timer" aria-label={`${time} ${period ?? ''}, ${date}`}>
      {style === 'analog' ? (
        <Analog now={now} seconds={seconds} face={analogFace} />
      ) : style === 'lens' ? (
        <LensClock className="home-clock__lens" size={LENS_SIZE} showDate={false} label={`${time} ${period ?? ''}`.trim()} />
      ) : style === 'flip' ? (
        <FlipClock now={now} seconds={seconds} />
      ) : style === 'disk' ? (
        <div className="home-clock__disks"><FlipDiskMatrix /></div>
      ) : (
        <span className="home-clock__time">
          {/* Extruded 3D digits: the base carries the depth, the face (::after, from data-text) the lit gradient. */}
          <span className="home-clock__digits" data-text={time}>
            {/* LCD: every segment of an 8 sits unlit behind the lit digits. */}
            {face === 'lcd' ? <span className="home-clock__ghost" aria-hidden="true">{time.replace(/\d/g, '8')}</span> : null}
            {time}
          </span>
          {style === 'big' && seconds ? <span className="home-clock__secs">{String(now.getSeconds()).padStart(2, '0')}</span> : null}
          {period ? <small>{period}</small> : null}
          {style === 'digital' && seconds ? <i className="home-clock__sec" aria-hidden="true" style={{ ['--s' as string]: now.getSeconds() }} /> : null}
        </span>
      )}
      {dateLine}
    </div>
  );
}
