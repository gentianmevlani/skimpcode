/**
 * The file to copy from. What it shows:
 *  - The headline is the answer, not a slogan. It changes when you use the page.
 *  - The product fills the first screen: one large working thing, set wide, with the words in uneven columns above it.
 *  - Space is tight inside a group (gap-2, gap-3) and generous between groups (gap-10, py-section).
 *  - Colour, size, radius and shadow come from tokens only, so all three looks work without a change here.
 *  - Every control has hover, pressed, focus and disabled states, 44px targets and words for a screen reader.
 *  - Movement is transform and opacity. A phone gets its own order and its own sizes, not a squeezed desktop.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/Button';
import { clock, crossings, DAY, MARGIN, metres, TURNS, waterAt } from '@/data/tide';
import { Minus, Plus } from '@/icons';
import { cx } from '@/cx';

const SHALLOWEST = 0.5;
const DEEPEST = 2.9;

export function ReferenceHero({ action }: { action: ReactNode }) {
  const [draught, setDraught] = useState(1.9);
  const [minute, setMinute] = useState(18 * 60 + 20);
  const needed = draught + MARGIN;
  const open = crossings(needed);
  const next = open.find((window) => window.to >= minute) ?? open.at(-1);
  const change = (by: number) => setDraught((now) => Math.min(DEEPEST, Math.max(SHALLOWEST, Math.round((now + by) * 10) / 10)));

  return (
    <section aria-labelledby="hero-title" className="pt-10 lg:pt-16">
      <div className="mx-auto grid max-w-page gap-x-6 gap-y-8 px-gutter lg:grid-cols-12 lg:items-end">
        <h1 id="hero-title" className="text-display lg:col-span-8">
          {next ? `Clear water from ${clock(next.from)} to ${clock(next.to)}.` : `Too shallow today for ${metres(draught)}.`}
        </h1>
        <div className="grid gap-6 sm:grid-cols-2 sm:items-end lg:col-span-4 lg:grid-cols-1">
          <p className="max-w-lead text-2">
            The sill at the dock mouth holds the harbour in at low tide. To cross it a boat needs its draught and {MARGIN * 100}{'\u00a0'}cm more.
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-4">
            <div role="group" aria-label="Your draught" className="flex items-center gap-3">
              <Button tone="quiet" aria-label="Less draught" className="px-3" disabled={draught <= SHALLOWEST} onClick={() => change(-0.1)}><Minus aria-hidden className="size-4" /></Button>
              <output aria-live="polite" className="min-w-16 text-center">
                <span className="block text-small text-3">Draught</span>
                <span className="block text-lead font-semibold">{metres(draught)}</span>
              </output>
              <Button tone="quiet" aria-label="More draught" className="px-3" disabled={draught >= DEEPEST} onClick={() => change(0.1)}><Plus aria-hidden className="size-4" /></Button>
            </div>
            {action}
          </div>
        </div>
      </div>
      <TideChart minute={minute} onMinute={setMinute} needed={needed} open={open} />
    </section>
  );
}

const TOP = 4.3; // room above the highest water for the reading
const FLOOR = -1.1;
const across = (minute: number) => (minute / DAY) * 100;
const down = (height: number) => ((TOP - height) / (TOP - FLOOR)) * 100;
/** The surface of the water, a point every ten minutes, then along the bottom and back. */
const SURFACE = Array.from({ length: DAY / 10 + 1 }, (_, i) => `${across(i * 10).toFixed(2)}% ${down(waterAt(i * 10)).toFixed(2)}%`);
const WATER = `polygon(${SURFACE.join()}, 100% 100%, 0 100%)`;

interface TideChartProps {
  minute: number;
  onMinute: (minute: number) => void;
  needed: number;
  open: { from: number; to: number }[];
}

function TideChart({ minute, onMinute, needed, open }: TideChartProps) {
  const water = waterAt(minute);
  const spare = water - needed;
  const depth = water > 0 ? `${metres(water)} over the sill` : 'The sill is dry';
  const verdict = spare >= 0 ? `${metres(spare)} to spare` : `${metres(-spare)} short for you`;
  const shut = [0, ...open.flatMap(({ from, to }) => [from, to]), DAY]; // pairs: from, to

  return (
    <figure className="band mt-8 lg:mt-12">
      <div className="chart relative h-chart overflow-hidden">
        <div className="picture absolute inset-0" style={{ clipPath: WATER }}>
          <img src="/media/open-water.webp" width={1600} height={800} alt="" />
        </div>
        {/* Paler wherever the boat cannot cross */}
        {shut.map((from, i) => i % 2 === 0 && (
          <div key={i} className="chart-shut absolute inset-0 origin-left" style={{ transform: `translateX(${across(from)}%) scaleX(${across(shut[i + 1]! - from) / 100})` }} />
        ))}
        <Level at={0} label="Sill" />
        <Level at={needed} label={`You need ${metres(needed)}`} strong />

        <input
          type="range" min={0} max={DAY - 1} step={5} value={minute}
          onChange={(event) => onMinute(Number(event.target.value))}
          aria-label="Time of day" aria-valuetext={`${clock(minute)}. ${depth}, ${verdict}.`}
          className="slider-cover peer absolute inset-0 z-10 size-full"
        />
        <div aria-hidden className="group pointer-events-none absolute inset-0 peer-focus-visible:[&_.handle]:outline-2" style={{ transform: `translateX(${across(minute)}%)` }}>
          <p className={cx('level-label absolute top-3 ml-px px-5 whitespace-nowrap lg:top-5', minute > DAY / 2 && '-translate-x-full text-right')}>
            <span className="block text-lead font-semibold">{clock(minute)}</span>
            <span className="block text-small">{depth}</span>
            <span className={cx('block text-small font-semibold', spare >= 0 ? 'text-success' : 'text-danger')}>{verdict}</span>
          </p>
          <div className="absolute inset-y-0 left-0 w-px bg-ink" />
          <div className="absolute inset-0" style={{ transform: `translateY(${down(water)}%)` }}>
            <span className={cx('handle absolute size-6 -translate-1/2 rounded-full outline-offset-3 outline-accent', spare >= 0 ? 'bg-accent' : 'bg-ink')} />
          </div>
        </div>
      </div>
      <figcaption className="relative h-16 text-small text-2">
        {TURNS.filter((turn) => turn.minute >= 0 && turn.minute < DAY).map((turn) => (
          <span key={turn.minute} className={cx('absolute top-3 whitespace-nowrap', turn.minute < 60 ? 'px-3' : '-translate-x-1/2 text-center')} style={{ left: `${across(turn.minute)}%` }}>
            <span className="font-semibold text-1">{clock(turn.minute)}</span><br />{turn.name}<span className="max-sm:hidden"> water</span>
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

/** A height drawn across the chart, with its name sitting on the line. */
function Level({ at, label, strong }: { at: number; label: string; strong?: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-0 transition-transform duration-base ease-enter" style={{ transform: `translateY(${down(at)}%)` }}>
      <div className={cx('absolute inset-x-0 top-0 h-px', strong ? 'bg-accent' : 'bg-ink opacity-40')} />
      <span className={cx('level-label absolute left-3 -translate-y-1/2 px-2 text-small', strong && 'font-semibold text-accent')}>{label}</span>
    </div>
  );
}
