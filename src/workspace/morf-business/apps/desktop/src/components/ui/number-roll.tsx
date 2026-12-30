/**
 * NumberRoll — a figure whose digits roll, odometer style, when the value
 * changes. It appears once with a short fade; it never counts up from zero.
 *
 * Each digit is a 0–9 strip in a clipped column moved with a CSS transform,
 * so a change costs one React render and the rest runs on the compositor.
 * Columns are keyed by place value (ones, tens…), so only digits that change
 * move. Screen readers get the formatted text once; the strips are hidden.
 */
import type { CSSProperties } from 'react';

import './number-roll.css';

const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

export function NumberRoll({ value, format = (n) => Math.round(n).toLocaleString(), className = '' }: { value: number; format?: (n: number) => string; className?: string }) {
  const text = format(value);
  const chars = [...text];
  return (
    <span className={`nroll ${className}`}>
      <span className="sr-only">{text}</span>
      <span className="nroll__track" aria-hidden="true">
        {chars.map((ch, i) => {
          const place = chars.length - 1 - i;
          const style = { ['--place' as string]: place } as CSSProperties;
          if (ch >= '0' && ch <= '9') {
            return (
              <span key={`d${place}`} className="nroll__col" style={style}>
                <span className="nroll__strip" style={{ transform: `translateY(${-Number(ch) * 10}%)` }}>
                  {DIGITS.map((d) => (
                    <span key={d}>{d}</span>
                  ))}
                </span>
              </span>
            );
          }
          return (
            <span key={`s${place}${ch}`} className="nroll__sym" style={style}>
              {ch}
            </span>
          );
        })}
      </span>
    </span>
  );
}
