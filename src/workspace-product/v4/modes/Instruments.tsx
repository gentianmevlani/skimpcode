/** Working instruments: Tools' launch check, and the dashboard's map of models and ranking of harnesses. */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { HarnessBoard, LaunchReport, ModelInfo } from '../../../../shared/tools';
import { islxDesktop } from '../desktop';
import { errText, type V4Ctx } from '../model';
import { BusinessBoost } from './BusinessBoost';

const desktop = () => islxDesktop()?.components;
const NOT_HERE = 'This works in the SkimpCode app.';
const seconds = (ms: number) => (ms < 995 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const dollars = (n: number) => `$${n < 0.1 ? n.toFixed(3) : n < 100 ? n.toFixed(2) : n.toFixed(0)}`;
const tokens = (n: number) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`);

export function LaunchCheck({ ctx }: { readonly ctx: V4Ctx }) {
  const [address, setAddress] = useState('');
  const [report, setReport] = useState<LaunchReport | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { void islxDesktop()?.railway?.('status')?.then((s) => { const url = s?.site?.state === 'live' ? s.site.url : undefined; if (url) setAddress((a) => a || url.replace('https://', '')); }, () => undefined); }, []);
  const run = async (e: FormEvent) => {
    e.preventDefault();
    const ask = desktop();
    if (!ask) { setProblem(NOT_HERE); return; }
    setBusy(true); setProblem('');
    try { setReport(await ask('launch', { url: address })); } catch (err) { setProblem(errText(err)); }
    setBusy(false);
  };
  return (
    <section className="hp-card tl-stagecard tl-launch" aria-label="Launch check" data-busy={busy || undefined}>
      <div className="tl-devices" aria-hidden="true">
        <figure className="tl-browser"><i /><i /><i /><span>{report?.host ?? (address || 'yourapp.com')}</span><div>{report ? <img src={report.desktop} alt="" /> : <Blank />}</div></figure>
        <figure className="tl-phone"><div>{report ? <img src={report.phone} alt="" /> : <Blank />}</div></figure>
      </div>
      <div className="tl-panel">
        <h2>{report ? (report.problems.length ? `${report.problems.length} ${report.problems.length === 1 ? 'thing' : 'things'} to fix before you share it` : 'Ready to share') : 'See your page the way a stranger will'}</h2>
        <form onSubmit={(e) => void run(e)}>
          <input value={address} aria-label="Your page" placeholder="yourapp.com" onChange={(e) => setAddress(e.target.value)} />
          <button type="submit" className="hp-btn is-main" data-testid="launch-go" disabled={busy || !address.trim()}>{busy ? 'Opening it…' : 'Check it'}</button>
        </form>
        {problem ? <p className="tl-problem" role="alert">{problem}</p> : null}
        {report ? (
          <>
            <dl><div><dt>First view</dt><dd>{report.firstMs ? seconds(report.firstMs) : 'unknown'}</dd></div><div><dt>Downloaded</dt><dd>{(report.bytes / 1e6).toFixed(1)} MB</dd></div><div><dt>Requests</dt><dd>{report.requests}</dd></div></dl>
            {report.problems.length ? <ul>{report.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
            <div className="tl-card">{report.picture ? <img src={report.picture} alt="Its share picture" /> : <span>No share picture</span>}<div><small>{report.host}</small><strong>{report.title || 'No title'}</strong><p>{report.description || 'No description'}</p></div></div>
            {report.problems.length ? <button type="button" className="hp-btn" onClick={() => ctx.draft(`I checked ${report.url} the way a stranger would see it, and found:\n${report.problems.map((p) => `- ${p}`).join('\n')}\n\nFix these in this project. If a share picture is missing, make one at 1200 by 630 that fits the design.`)}>Ask the agent to fix these</button> : null}
          </>
        ) : <p>Its first view on a computer and a phone, the card people see when you share it, and what is missing.</p>}
      </div>
      {report ? <BusinessBoost key={report.url} ctx={ctx} report={report} /> : null}
    </section>
  );
}
const Blank = () => <svg viewBox="0 0 100 62" preserveAspectRatio="xMidYMin slice"><path d="M8 9h12M66 9h26M8 26h50M8 33h38M8 42h16M8 58h26M38 58h26M68 58h24" /></svg>;

const W = 1000, H = 420, PAD = { l: 52, r: 24, t: 24, b: 34 };
export function ModelMap({ ctx }: { readonly ctx: V4Ctx }) {
  const [all, setAll] = useState<readonly ModelInfo[] | null>(null);
  const [problem, setProblem] = useState('');
  const [maker, setMaker] = useState('');
  const [over, setOver] = useState<ModelInfo | null>(null);
  const [picked, setPicked] = useState<ModelInfo | null>(null);
  const load = () => { setProblem(''); const ask = desktop(); if (ask) void ask('models').then(setAll, (e) => setProblem(errText(e))); else setProblem(NOT_HERE); };
  useEffect(load, []);
  const map = useMemo(() => {
    if (!all?.length) return null;
    // Older ones are rarely the right pick for something new.
    const to = Math.max(...all.map((m) => m.at)), from = to - 540 * 86_400_000, dots = all.filter((m) => m.at >= from).sort((a, b) => b.context - a.context);
    const low = Math.log10(0.02), high = Math.log10(Math.max(60, ...dots.map((m) => m.output)) * 1.2);
    const x = (at: number) => PAD.l + ((at - from) / (to - from)) * (W - PAD.l - PAD.r), y = (usd: number) => H - PAD.b - ((Math.log10(Math.max(0.02, usd)) - low) / (high - low)) * (H - PAD.t - PAD.b);
    const months = Array.from({ length: 7 }, (_, i) => { const d = new Date(to); d.setDate(1); d.setMonth(d.getMonth() - (6 - i) * 3 + 1); return d; }).filter((d) => d.getTime() > from && d.getTime() < to);
    const count = new Map<string, number>();
    for (const m of dots) count.set(m.maker, (count.get(m.maker) ?? 0) + 1);
    return { dots, x, y, months, makers: [...count].sort((a, b) => b[1] - a[1]).slice(0, 9).map(([name]) => name), prices: [0.1, 1, 10, 100].filter((p) => Math.log10(p) < high) };
  }, [all]);
  const show = over ?? picked ?? map?.dots.reduce((a, b) => (b.at > a.at ? b : a)) ?? null;
  return (
    <section className="hp-card tl-stagecard tl-models" aria-label="Models by price">
      <div className="tl-plot">
        <header><h2>Every model worth a look, by price and age</h2>{map ? <div role="group" aria-label="Maker">{map.makers.map((m) => <button key={m} type="button" aria-pressed={maker === m} onClick={() => setMaker(maker === m ? '' : m)}>{m}</button>)}</div> : null}</header>
        {map ? (
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${map.dots.length} models. Lower is cheaper, further right is newer, bigger reads more at once.`}>
            {map.prices.map((p) => <g key={p}><path d={`M${PAD.l} ${map.y(p)}H${W - PAD.r}`} /><text x={PAD.l - 10} y={map.y(p) + 4} textAnchor="end">${p}</text></g>)}
            {map.months.map((d) => <text key={d.getTime()} x={map.x(d.getTime())} y={H - 10} textAnchor="middle">{d.toLocaleDateString(undefined, { month: 'short', year: '2-digit' })}</text>)}
            {map.dots.map((m) => <circle key={m.id} cx={map.x(m.at)} cy={map.y(m.output)} r={3 + Math.sqrt(m.context / 1e6) * 6.5} data-off={(maker && m.maker !== maker) || undefined} data-on={show?.id === m.id || undefined} onPointerEnter={() => setOver(m)} onPointerLeave={() => setOver(null)} onClick={() => setPicked(m)} />)}
          </svg>
        ) : <p className="hp-none" role="status">{problem ? <>{problem} <button type="button" onClick={load}>Try again</button></> : 'Reading today’s prices…'}</p>}
      </div>
      <div className="tl-panel">{show ? (
        <>
          <small>{show.maker}</small><h2>{show.name}</h2>
          <dl><div><dt>Reads, per million</dt><dd>{dollars(show.input)}</dd></div><div><dt>Writes, per million</dt><dd>{dollars(show.output)}</dd></div><div><dt>At once</dt><dd>{tokens(show.context)} tokens</dd></div></dl>
          <p>{[show.sees ? 'Sees pictures' : 'Text only', show.tools ? 'uses tools' : 'no tools'].join(', ')}. A thousand chats of about a page each way cost {dollars(show.input + show.output)}.</p>
          <button type="button" className="hp-btn is-main" data-testid="use-model" onClick={() => ctx.draft(`Use ${show.name} from ${show.maker} (OpenRouter id "${show.id}") in this project. Check its current documentation first. Keep the key on the server, stream the answer, and put the model name in one setting so it is easy to change.`)}>Use this model</button>
          <small>Prices from OpenRouter. Height is the writing price, right is newer, bigger reads more at once.</small>
        </>
      ) : null}</div>
    </section>
  );
}

const FIRST_HARNESSES = 10;
/** Coding harnesses by the share of tasks they solved, each running the same open models. */
export function Harnesses() {
  const [board, setBoard] = useState<HarnessBoard | null>(null);
  const [problem, setProblem] = useState('');
  const [all, setAll] = useState(false);
  const load = () => { setProblem(''); const ask = desktop(); if (ask) void ask('harnesses').then(setBoard, (e) => setProblem(errText(e))); else setProblem(NOT_HERE); };
  useEffect(load, []);
  const end = Math.max(...(board?.items ?? []).map((h) => h.high), 0.01);
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  return (
    <section className="hp-card tl-wall tl-harnesses" aria-label="Harness leaderboard">
      <header>
        <h2>Harness leaderboard</h2><p>{board ? `Same open models for every harness: ${board.models.join(', ')}` : 'Coding agents on the same models'}</p>
        {board ? <a className="mc-quiet" href={board.url} target="_blank" rel="noreferrer">See all on Hugging Face</a> : null}
      </header>
      {board ? (
        <>
          <table>
            <thead><tr><th scope="col">Rank</th><th scope="col">Harness</th><th scope="col" colSpan={2}>Tasks solved</th><th scope="col">Cost a task</th><th scope="col">Time a task</th></tr></thead>
            <tbody>{(all ? board.items : board.items.slice(0, FIRST_HARNESSES)).map((h) => (
              <tr key={h.id} title={`${h.name} solved ${pct(h.solved)}, and would land between ${pct(h.low)} and ${pct(h.high)} 95 times in 100`}>
                <td>{h.rank}</td>
                <th scope="row"><span>{h.logo ? <img src={h.logo} alt="" draggable={false} /> : <i aria-hidden="true">{h.name[0]}</i>}<strong>{h.name}</strong><small>{h.maker}</small></span></th>
                <td className="tl-solved"><span aria-hidden="true"><i style={{ width: `${(h.solved / end) * 100}%` }} /><b style={{ left: `${(h.low / end) * 100}%`, width: `${((h.high - h.low) / end) * 100}%` }} /></span></td>
                <td>{pct(h.solved)}</td><td>{dollars(h.cost)}</td><td>{Math.round(h.minutes)} min</td>
              </tr>
            ))}</tbody>
          </table>
          <footer>
            <small>Harnesses too close to call share a rank. The thin line is the likely range.</small>
            {board.items.length > FIRST_HARNESSES ? <button type="button" className="hp-btn" data-testid="all-harnesses" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${board.items.length}`}</button> : null}
          </footer>
        </>
      ) : <p className="hp-none" role="status">{problem ? <>{problem} <button type="button" onClick={load}>Try again</button></> : 'Reading the latest results…'}</p>}
    </section>
  );
}
