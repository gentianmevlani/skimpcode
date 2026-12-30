/**
 * Studio Home's widgets brought over from Morf: Calculator, Calendar, Spotify (morf/.../SpotifyWidget.tsx), and the
 * pinned apps row (the public feeds are public-widgets.tsx). Feeds and apps need the desktop app: in a plain browser they say so.
 */
import { usePreview, WidgetPreview } from './WidgetPreview';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { islxDesktop } from '../desktop';
import { errText } from '../model';
import { CALC_START, press, type CalcState } from './calculator-logic';
import type { WidgetSize } from './draggable-widget-grid';
import type { PinnedApp } from '../../../../shared/feeds/public-feeds';
import './calculator.css';
import { BrandMark } from './feed-native';

function Head({ title, brand, children }: { title: string; brand?: string; children?: ReactNode }) {
  return (
    <header className="hw__head">
      <h2>{brand ? <BrandMark brand={brand} /> : null}{title}</h2>
      {children}
    </header>
  );
}

/* ---------------- Calculator ---------------- */

const KEYS: readonly { key: string; kind: 'fn' | 'num' | 'op'; wide?: boolean }[] = [
  { key: 'AC', kind: 'fn' }, { key: '±', kind: 'fn' }, { key: '%', kind: 'fn' }, { key: '÷', kind: 'op' },
  { key: '7', kind: 'num' }, { key: '8', kind: 'num' }, { key: '9', kind: 'num' }, { key: '×', kind: 'op' },
  { key: '4', kind: 'num' }, { key: '5', kind: 'num' }, { key: '6', kind: 'num' }, { key: '−', kind: 'op' },
  { key: '1', kind: 'num' }, { key: '2', kind: 'num' }, { key: '3', kind: 'num' }, { key: '+', kind: 'op' },
  { key: '0', kind: 'num', wide: true }, { key: '.', kind: 'num' }, { key: '=', kind: 'op' },
];
const KEY_LABELS: Record<string, string> = { AC: 'All clear', '±': 'Change sign', '%': 'Percent', '÷': 'Divide', '×': 'Multiply', '−': 'Subtract', '+': 'Add', '=': 'Equals', '.': 'Decimal point' };
const TYPED: Record<string, string> = { '/': '÷', '*': '×', x: '×', '-': '−', Enter: '=', Escape: 'AC', Backspace: 'AC', c: 'AC' };

export function CalculatorWidget() {
  const [state, setState] = useState<CalcState>(CALC_START);
  if (usePreview()) return <WidgetPreview value={state.display} detail={state.expr || 'Calculate'} />;
  const hit = (key: string) => setState((s) => press(s, key));
  return (
    <section
      className="calc"
      aria-label="Calculator"
      tabIndex={0}
      onKeyDown={(e) => {
        const key = TYPED[e.key] ?? e.key;
        if (KEYS.some((k) => k.key === key)) { e.preventDefault(); hit(key); }
      }}
    >
      <div className="calc__screen" aria-live="polite" aria-atomic="true">
        <p className="calc__expr">{state.expr || ' '}</p>
        <output className="calc__display">{state.display}</output>
      </div>
      <div className="calc__keys">
        {KEYS.map(({ key, kind, wide }) => (
          <button key={key} type="button" className={`calc__key calc__key--${kind}${wide ? ' calc__key--wide' : ''}`} aria-label={KEY_LABELS[key] ?? key} aria-pressed={kind === 'op' && key !== '=' ? state.op === key && state.fresh : undefined} onClick={() => hit(key)}>
            {key}
          </button>
        ))}
      </div>
    </section>
  );
}

/* ---------------- Calendar ---------------- */

export function CalendarWidget({ size }: { size: WidgetSize }) {
  const today = new Date();
  const [offset, setOffset] = useState(0);
  const first = new Date(today.getFullYear(), today.getMonth() + offset, 1);
  if (usePreview()) return <WidgetPreview
    value={offset ? first.toLocaleDateString([], { month: 'short', year: 'numeric' }) : today.toLocaleDateString([], { month: 'short', day: 'numeric' })}
    detail={offset ? 'View month' : today.toLocaleDateString([], { weekday: 'long' })} />;
  const lead = (first.getDay() + 6) % 7; // Monday first
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const cells = Array.from({ length: Math.ceil((lead + days) / 7) * 7 }, (_, i) => i - lead + 1);
  const isToday = (d: number) => offset === 0 && d === today.getDate();
  return (
    <section className="hw hw-cal" data-size={size}>
      <Head title={first.toLocaleDateString([], { month: 'long', year: 'numeric' })}>
        <button type="button" className="hw__action" aria-label="Previous month" onClick={() => setOffset((o) => o - 1)}>‹</button>
        {offset ? <button type="button" className="hw__action" onClick={() => setOffset(0)}>Today</button> : null}
        <button type="button" className="hw__action" aria-label="Next month" onClick={() => setOffset((o) => o + 1)}>›</button>
      </Head>
      <div className="hw-cal__grid" role="grid" aria-label={first.toLocaleDateString([], { month: 'long', year: 'numeric' })}>
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <span key={`h${i}`} className="hw-cal__dow" aria-hidden="true">{d}</span>)}
        {cells.map((d, i) => (
          <span key={i} role="gridcell" className={`hw-cal__day${d < 1 || d > days ? ' is-out' : ''}${d >= 1 && d <= days && isToday(d) ? ' is-today' : ''}`} aria-current={d >= 1 && d <= days && isToday(d) ? 'date' : undefined}>
            {d >= 1 && d <= days ? d : ''}
          </span>
        ))}
      </div>
    </section>
  );
}

/* ---------------- Apps pinned from this computer ---------------- */

let appsCache: PinnedApp[] | null = null;
const appsListeners = new Set<() => void>();
const publishApps = (next: PinnedApp[]) => { appsCache = next; appsListeners.forEach((l) => l()); };
const subscribeApps = (l: () => void) => { appsListeners.add(l); return () => appsListeners.delete(l); };

/** Customize › Add an app: the native picker in main; resolves to how many apps are pinned now. */
export async function addApps(): Promise<number> {
  const desk = islxDesktop();
  if (!desk?.appsAdd) throw new Error('Adding apps needs the SkimpCode desktop app.');
  const next = await desk.appsAdd();
  publishApps(next);
  return next.length;
}

/** One icon per app; hover an icon for its remove button (the board makes widget bodies inert while arranging). */
export function AppsWidget() {
  const desk = islxDesktop();
  const apps = useSyncExternalStore(subscribeApps, () => appsCache);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (appsCache === null) void desk?.appsList?.().then(publishApps, () => publishApps([]));
  }, []);
  if (usePreview()) return <WidgetPreview value={apps?.[0]?.name ?? 'Add apps'} detail={apps?.length ? apps.length + ' pinned' : undefined}
    mark={apps?.[0]?.icon ? <img src={apps[0].icon} alt="" /> : undefined} text />;
  if (!desk?.appsList) return <section className="hw"><Head title="Apps" /><p className="home-muted">Needs the SkimpCode desktop app.</p></section>;
  const run = (p: Promise<unknown>) => void p.then(() => setError(null), (e: unknown) => setError(errText(e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
  return (
    <section className="hw hw-apps">
      <ul className="hw-apps__grid">
        {(apps ?? []).map((a) => (
          <li key={a.id}>
            <button type="button" className="hw-apps__app" title={`Open ${a.name}`} onClick={() => run(desk.appsOpen!(a.id))}>
              {a.icon ? <img src={a.icon} alt="" /> : <span className="hw-apps__blank" aria-hidden="true">{a.name.slice(0, 1)}</span>}
              <small>{a.name}</small>
            </button>
            <button type="button" className="hw-apps__x" aria-label={`Remove ${a.name}`} title={`Remove ${a.name}`} onClick={() => run(desk.appsRemove!(a.id).then(publishApps))}>×</button>
          </li>
        ))}
        <li>
          <button type="button" className="hw-apps__app hw-apps__add" title="Add an app" onClick={() => run(addApps())}>
            <span className="hw-apps__blank" aria-hidden="true">+</span>
            <small>Add</small>
          </button>
        </li>
      </ul>
      {error ? <p className="hw-amber">{error}</p> : null}
    </section>
  );
}
