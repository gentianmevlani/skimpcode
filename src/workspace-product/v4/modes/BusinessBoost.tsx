/** Business Boost: after the page check, how ready the site is to win customers and what to do about it (shared/business-boost.ts). */
import { useMemo, useState } from 'react';
import { boostFixPrompt, boostOf, looksLocal, type BoostFacts, type BoostKind } from '../../../../shared/business-boost';
import type { LaunchReport } from '../../../../shared/tools';
import { islxDesktop } from '../desktop';
import { errText, type V4Ctx } from '../model';
import './boost.css';

export function BusinessBoost({ ctx, report }: { readonly ctx: V4Ctx; readonly report: LaunchReport }) {
  const [facts, setFacts] = useState<BoostFacts | null>(null);
  const [kind, setKind] = useState<BoostKind>('online');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const boost = useMemo(() => facts && boostOf(facts, kind, report.problems), [facts, kind, report]);
  const run = async () => {
    const ask = islxDesktop()?.components;
    if (!ask) { setProblem('This works in the SkimpCode app.'); return; }
    setBusy(true); setProblem('');
    try { const found = await ask('business', { url: report.url }); setKind(looksLocal(found) ? 'local' : 'online'); setFacts(found); } catch (e) { setProblem(errText(e)); }
    setBusy(false);
  };
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => ctx.toast(`${what} copied.`), (e) => ctx.toast(errText(e), 'error'));
  if (!facts || !boost) return (
    <div className="bb bb-start">
      <div><h3>Business Boost</h3><p>Reads up to five pages of {report.host}, scores how ready it is to win customers, and writes ads and a 30-day plan from what it says.</p>{problem ? <p className="tl-problem" role="alert">{problem}</p> : null}</div>
      <button type="button" className="hp-btn is-main" data-testid="boost-go" disabled={busy} onClick={() => void run()}>{busy ? 'Reading the site…' : 'Boost it'}</button>
    </div>
  );
  const fixes = boost.checks.filter((c) => c.fix);
  return (
    <div className="bb" data-testid="boost">
      <header>
        <strong className="bb-score" aria-label={`${boost.score} out of 10`}>{boost.score}<small>/10</small></strong>
        <div><h3>{fixes.length ? 'What to fix first' : 'Nothing missing'}</h3><p>From {facts.pages === 1 ? 'one page' : `${facts.pages} pages`} of {facts.host}. It counts only what the site shows, not your sales or reviews.</p></div>
        <div className="seg" role="group" aria-label="Kind of business">
          {([['local', 'Local business'], ['online', 'Online']] as const).map(([id, label]) => <button key={id} type="button" className={kind === id ? 'active' : ''} aria-pressed={kind === id} onClick={() => setKind(id)}>{label}</button>)}
        </div>
      </header>
      {fixes.length ? <ol className="bb-fixes">{fixes.map((c) => <li key={c.id}><b>{c.label}</b><span>{c.fix}</span></li>)}</ol> : null}
      <section className="bb-search" aria-label="Search result">
        <small>{facts.host}</small><b>{boost.search.title}</b><p>{boost.search.description}</p>
        <div className="bb-row">
          <button type="button" className="hp-btn" onClick={() => copy(`${boost.search.title}\n${boost.search.description}`, 'Title and description')}>Copy title and description</button>
          <button type="button" className="hp-btn" onClick={() => copy(`<script type="application/ld+json">\n${boost.search.details}\n</script>`, 'Details for search engines')}>Copy details for search engines</button>
          {fixes.length ? <button type="button" className="hp-btn is-main" data-testid="boost-fix" onClick={() => ctx.draft(boostFixPrompt(facts, boost))}>Ask the agent to fix these</button> : null}
        </div>
      </section>
      <div className="bb-ads">{boost.ads.map((ad) => (
        <article key={ad.name}>
          <small>{ad.name}, 15 seconds</small><h4>{ad.headline}</h4><p>{ad.caption}</p>
          <ol>{ad.script.map((s) => <li key={s.shot}>{s.shot}{s.say ? <q>{s.say}</q> : null}</li>)}</ol>
          <button type="button" className="hp-btn" onClick={() => copy(`${ad.headline}\n\n${ad.caption}\n\n${ad.script.map((s, i) => `${i + 1}. ${s.shot}${s.say ? ` Say: “${s.say}”` : ''}`).join('\n')}`, 'Ad')}>Copy ad</button>
        </article>
      ))}</div>
      <div className="bb-plan">{boost.plan.map((w) => <section key={w.week}><small>Week {w.week}</small><h4>{w.title}</h4><ul>{w.steps.map((s) => <li key={s}>{s}</li>)}</ul></section>)}</div>
    </div>
  );
}
