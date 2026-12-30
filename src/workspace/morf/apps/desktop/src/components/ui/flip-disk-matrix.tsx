// @ts-nocheck
/**
 * Flip-disk matrix (owner, 2026-11-09: "for the main card, add these clocks in", ported from the pasted shadcn component;
 * its Tailwind classes moved to flip-disk-matrix.css). A 31 by 11 board of discs, each dark on one face and lit on the other,
 * that flip over to draw the time in a 5 by 7 pixel font. The same board can also show a short text, a wave or noise; the
 * top card shows the time and leaves the mode buttons off.
 */
import { memo, useCallback, useEffect, useState } from 'react';

import './flip-disk-matrix.css';

// Minimal 5x7 font definition.
const GLYPHS: Record<string, readonly number[]> = {
  '0': [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
  '1': [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  '2': [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
  '3': [0b01110, 0b10001, 0b00001, 0b00110, 0b00001, 0b10001, 0b01110],
  '4': [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
  '5': [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
  '6': [0b00110, 0b01000, 0b10000, 0b11110, 0b10001, 0b10001, 0b01110],
  '7': [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
  '8': [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
  '9': [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00010, 0b01100],
  ':': [0b00000, 0b00100, 0b00000, 0b00000, 0b00000, 0b00100, 0b00000],
  ' ': [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b00000],
  A: [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  B: [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
  C: [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
  D: [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
  E: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
  F: [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
  G: [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
  H: [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
  I: [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
  J: [0b00011, 0b00001, 0b00001, 0b00001, 0b10001, 0b10001, 0b01110],
  K: [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
  L: [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
  M: [0b10001, 0b11011, 0b10101, 0b10001, 0b10001, 0b10001, 0b10001],
  N: [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
  O: [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  P: [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
  Q: [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b01110, 0b00001],
  R: [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
  S: [0b01110, 0b10001, 0b10000, 0b01110, 0b00001, 0b10001, 0b01110],
  T: [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
  U: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
  V: [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
  W: [0b10001, 0b10001, 0b10001, 0b10101, 0b10101, 0b11011, 0b10001],
  X: [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
  Y: [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
  Z: [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
};

function glyphBitmap(text: string, cols: number, rows: number): boolean[][] {
  const grid = Array.from({ length: rows }, () => Array<boolean>(cols).fill(false));
  const chars = text.toUpperCase().split('');
  const gw = 5;
  const gh = 7;
  const totalW = chars.length * (gw + 1) - 1;

  let ox = Math.max(0, Math.floor((cols - totalW) / 2));
  const oy = Math.max(0, Math.floor((rows - gh) / 2));

  for (const c of chars) {
    const bits = GLYPHS[c] ?? GLYPHS['']!;
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        if (oy + y < rows && ox + x < cols) grid[oy + y]![ox + x] = !!(bits[y]! & (1 << (gw - 1 - x)));
      }
    }
    ox += gw + 1;
  }
  return grid;
}

// Memoized disc: only flips when its own face changes.
const Disk = memo(function Disk({ on }: { on: boolean }) {
  return (
    <div className="fdm__disk">
      <div className="fdm__flip" data-on={on || undefined}>
        <div className="fdm__face fdm__face--off" />
        <div className="fdm__face fdm__face--on" />
      </div>
    </div>
  );
});

type Mode = 'time' | 'wave' | 'text' | 'noise';
const MODES = ['time', 'text', 'wave', 'noise'] as const;

const COLS = 31;
const ROWS = 11;

export function FlipDiskMatrix({ mode: initialMode = 'time', controls = false, text: shown }: { mode?: Mode; controls?: boolean; text?: string }) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [text, setText] = useState(shown ?? 'FLIP');
  // A card can say what the disks show (a crew count): they flip to it whenever it changes.
  useEffect(() => { if (shown !== undefined) setText(shown); }, [shown]);
  const [bits, setBits] = useState<boolean[][]>(() => Array.from({ length: ROWS }, () => Array<boolean>(COLS).fill(false)));

  useEffect(() => setMode(initialMode), [initialMode]);

  const computeTarget = useCallback(
    (t: number): boolean[][] => {
      if (mode === 'text' || mode === 'time') {
        const display = mode === 'time' ? new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false }) : text;
        return glyphBitmap(display, COLS, ROWS);
      }
      if (mode === 'wave') {
        return Array.from({ length: ROWS }, (_, y) => Array.from({ length: COLS }, (_, x) => Math.sin(x * 0.2 + t * 3) * Math.cos(y * 0.3 + t * 2) > 0.2));
      }
      // Noise pattern.
      return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => Math.random() > 0.6));
    },
    [mode, text],
  );

  useEffect(() => {
    let raf = 0;
    let last = -Infinity;
    const interval = mode === 'wave' ? 150 : mode === 'noise' ? 250 : 1000;

    const loop = (now: number) => {
      if (!document.hidden && now - last > interval) {
        last = now;
        const next = computeTarget(now / 1000);
        setBits((prev) => {
          let changed = false;
          const merged = prev.map((row, y) =>
            row.map((cell, x) => {
              if (cell !== next[y]![x]) changed = true;
              return next[y]![x]!;
            }),
          );
          return changed ? merged : prev;
        });
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [computeTarget, mode]);

  return (
    <div className="fdm">
      {controls ? (
        <div className="fdm__modes" role="group" aria-label="Board mode">
          {MODES.map((m) => (
            <button key={m} type="button" className="fdm__mode" aria-pressed={mode === m} onClick={() => setMode(m)}>
              {m}
            </button>
          ))}
        </div>
      ) : null}

      {controls && mode === 'text' ? (
        <div className="fdm__text">
          <input
            type="text"
            value={text}
            maxLength={4}
            placeholder="TYPE (MAX 4)"
            aria-label="Text on the board"
            // Only letters the 5x7 font has: A-Z, 0-9, colon and space.
            onChange={(e) => setText(e.target.value.toUpperCase().replace(/[^A-Z0-9: ]/g, ''))}
          />
          <span>ONLY A-Z, 0-9, COLON & SPACE (MAX 4)</span>
        </div>
      ) : null}

      <div className="fdm__board" role="img" aria-label="Flip-disk display">
        <div className="fdm__bezel">
          <div className="fdm__grid" style={{ gridTemplateColumns: `repeat(${COLS}, minmax(0, 1fr))` }}>
            {bits.map((row, y) => row.map((on, x) => <Disk key={`${x}-${y}`} on={on} />))}
          </div>
        </div>
      </div>
    </div>
  );
}

export default FlipDiskMatrix;
