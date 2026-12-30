/** Time Warp: the last 12 months again with one rule changed, worked out from the owner's real records on this Mac. */
import { useEffect, useState, type FormEvent } from 'react';

import { ReplayView } from './apps/desktop/src/answers/components/ReplayView';
import { useLocalStore, useStoreRevision } from './apps/desktop/src/data/StoreProvider';
import { runReplay } from './apps/desktop/src/replay/engine';
import { readFollowed, ruleDoing, startFollowing, stopFollowing } from './apps/desktop/src/replay/followed';
import { latestNight, nightLine, runNightAndKeep } from './apps/desktop/src/replay/night';
import { TimeWarp } from './apps/desktop/src/replay/TimeWarp';
import type { FollowedRule, NightRun, ReplayData, ReplayRule } from './apps/desktop/src/replay/types';
import { startTimeWarp } from './apps/desktop/src/replay/warp';

interface Choice { readonly id: ReplayRule['id']; readonly label: string; readonly unit: string; readonly start: number; readonly max: number; rule(n: number): ReplayRule }
const CHOICES: readonly Choice[] = [
  { id: 'raise_prices', label: 'Raised prices', unit: 'percent', start: 5, max: 100, rule: (n) => ({ id: 'raise_prices', percent: n, lose: 0.05 }) },
  { id: 'drop_worst_jobs', label: 'Skipped my worst jobs', unit: 'jobs', start: 3, max: 20, rule: (n) => ({ id: 'drop_worst_jobs', count: n }) },
  { id: 'deposits', label: 'Took deposits', unit: 'percent up front', start: 25, max: 100, rule: (n) => ({ id: 'deposits', percent: n }) },
  { id: 'drop_slow_items', label: 'Dropped slow items', unit: 'items', start: 3, max: 20, rule: (n) => ({ id: 'drop_slow_items', count: n }) },
  { id: 'no_show_deposits', label: 'Charged for no-shows', unit: 'percent of the price', start: 25, max: 100, rule: (n) => ({ id: 'no_show_deposits', percent: n }) },
  { id: 'close_slow_day', label: 'Closed on slow days', unit: 'days a week', start: 1, max: 6, rule: (n) => ({ id: 'close_slow_day', count: n, lose: 0.5 }) },
];
const said = (e: unknown): string => (e instanceof Error && e.message ? e.message : 'That could not be worked out from your records.');

export function TimeWarpPage({ say }: { say(line: string): void }) {
  const store = useLocalStore();
  const revision = useStoreRevision();
  const [choice, setChoice] = useState(CHOICES[0]!);
  const [n, setN] = useState(CHOICES[0]!.start);
  const [busy, setBusy] = useState<'replay' | 'all' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ReplayData | null>(null);
  const [night, setNight] = useState<NightRun | null>(null);
  const [followed, setFollowed] = useState<readonly FollowedRule[]>([]);

  useEffect(() => {
    if (!store) return undefined;
    let live = true;
    void Promise.all([readFollowed(store), latestNight(store)]).then(([f, last]) => { if (live) { setFollowed(f); setNight(last); } }, () => undefined);
    return () => { live = false; };
  }, [store, revision]);

  const replay = async (e: FormEvent) => {
    e.preventDefault();
    if (!store || busy) return;
    setBusy('replay'); setError(null); setData(null);
    try {
      const next = await runReplay(store, choice.rule(n));
      startTimeWarp();
      setData(next);
    } catch (cause) { setError(said(cause)); } finally { setBusy(null); }
  };
  const tryAll = async () => {
    if (!store || busy) return;
    setBusy('all'); setError(null);
    try { setNight(await runNightAndKeep(store)); } catch (cause) { setError(said(cause)); } finally { setBusy(null); }
  };
  const start = async (of: ReplayData, approve: (summary: string) => Promise<boolean>) => {
    if (!store) return;
    const rule = await startFollowing(store, of, new Date(), approve);
    if (rule) { setFollowed(await readFollowed(store)); say(`Following: ${rule.title}.`); }
  };
  const following = followed.filter((f) => f.status === 'following');

  return (
    <div className="biz-page">
      <TimeWarp onArrive={() => undefined} />
      <header className="biz-head"><h1>Time Warp</h1><p>Your last 12 months again, with one thing changed.</p></header>
      <form className="biz-warp" onSubmit={(e) => void replay(e)}>
        <span>What if I had</span>
        <select aria-label="What to change" value={choice.id} onChange={(e) => { const next = CHOICES.find((c) => c.id === e.target.value)!; setChoice(next); setN(next.start); }}>
          {CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label.toLowerCase()}</option>)}
        </select>
        <input type="number" aria-label={choice.unit} min={1} max={choice.max} required value={n || ''} onChange={(e) => setN(Math.min(choice.max, Math.max(0, Math.round(Number(e.target.value)))))} />
        <span>{choice.unit}</span>
        <button type="submit" className="biz-btn is-main" disabled={!store || !n || busy !== null}>{busy === 'replay' ? 'Rewinding…' : 'Rewind'}</button>
      </form>
      {error ? <p className="biz-quiet" role="alert">{error}</p> : null}
      {data ? <div className="biz-card biz-replay"><ReplayView key={`${data.title}:${n}`} data={data} run onStart={start} /></div> : null}
      <section className="biz-card" aria-labelledby="biz-try">
        <header><h2 id="biz-try">Try every rule</h2><button type="button" className="biz-btn" disabled={!store || busy !== null} onClick={() => void tryAll()}>{busy === 'all' ? 'Trying…' : 'Try them all'}</button></header>
        <p className="biz-quiet">{night ? nightLine(night) : 'Runs each change against your records and keeps the ones that would have held up.'}</p>
      </section>
      {following.length ? (
        <section className="biz-card" aria-labelledby="biz-follow">
          <header><h2 id="biz-follow">Following</h2></header>
          <ul className="biz-rows">{following.map((f) => (
            <li key={f.id}><span><strong>{f.title}</strong><small>{ruleDoing(f.rule)}</small></span>
              <button type="button" className="biz-btn" onClick={() => { if (store) void stopFollowing(store, f.id).then(() => readFollowed(store)).then(setFollowed); }}>Stop</button></li>
          ))}</ul>
        </section>
      ) : null}
    </div>
  );
}
