import { useMemo } from 'react';
import type { Markets, Quote } from '../../../../shared/feeds/home-feeds';
import { shortModelName, useOpenRouterCatalog, type OpenRouterModel } from '../desktop';
import { bridge, Chart, money, useFeed } from '../home/PublicFeedWidgets';
import { rankModels } from '../home/usage-insights';

const ROWS = 6;

function Ranking({ title, models, best, empty }: { title: string; models: readonly OpenRouterModel[]; best: number; empty: string }) {
  return (
    <section>
      <header><h2>{title}</h2><p title="Artificial Analysis intelligence index, 0 to 100. Both lists are drawn to the same scale.">Intelligence index</p></header>
      {models.length ? (
        <ol className="mc-rank">
          {models.map((m) => {
            const score = m.bench!.intelligence!;
            return (
              <li key={m.id} title={`${m.name}${m.promptUsdPerM === null ? '' : `\n$${m.promptUsdPerM.toFixed(2)} in, $${(m.completionUsdPerM ?? 0).toFixed(2)} out per million tokens`}`}>
                <span>{shortModelName(m, m.id)}</span>
                <i aria-hidden="true"><b style={{ width: `${(score / best) * 100}%` }} /></i>
                <strong>{Math.round(score)}</strong>
              </li>
            );
          })}
        </ol>
      ) : <p className="mc-none">{empty}</p>}
    </section>
  );
}

function QuoteLine({ q }: { q: Quote }) {
  const change = q.changePct;
  return (
    <li title={`${q.name}, ${q.kind === 'crypto' ? 'last 7 days' : 'today'}`}>
      <b>{q.symbol}</b>
      <Chart series={q.series} mode="line" label={`${q.name} ${q.kind === 'crypto' ? 'last 7 days' : 'today'}`} />
      <strong>{money(q.price)}</strong>
      <span>{change === null ? '–' : `${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(2)}%`}</span>
    </li>
  );
}

/** The world outside: the best frontier and open-weight models on one scale, and a short list of prices. */
export function Outlook() {
  const { models, error } = useOpenRouterCatalog(true);
  const [frontier, open] = useMemo(() => (['frontier', 'open'] as const).map((w) => rankModels(models ?? [], 'smart', w).slice(0, ROWS)), [models]) as [OpenRouterModel[], OpenRouterModel[]];
  const best = Math.max(1, ...[...frontier, ...open].map((m) => m.bench?.intelligence ?? 0));
  const empty = error ? 'Scores could not be reached.' : 'Waiting for scores…';
  const feeds = bridge();
  const markets = useFeed<Markets>(feeds ? (force) => feeds.markets(force) : null, 'markets', 60_000);
  // Half and half, and either kind fills in when the other has nothing to show.
  const { crypto = [], stocks = [] } = markets.value ?? {};
  const coins = crypto.slice(0, Math.max(ROWS / 2, ROWS - stocks.length));
  const quotes = [...coins, ...stocks.slice(0, ROWS - coins.length)];
  return (
    <div className="mc-outlook" data-testid="mission-outlook">
      <Ranking title="Frontier models" models={frontier} best={best} empty={empty} />
      <Ranking title="Open-weight models" models={open} best={best} empty={empty} />
      <section>
        <header><h2>Markets</h2><p title="Crypto from CoinGecko: 7-day line, 24-hour change. Stocks are delayed: today's line and change.">Crypto 24h, stocks today</p></header>
        {quotes.length ? <ul className="mc-quotes">{quotes.map((q) => <QuoteLine key={`${q.kind}${q.symbol}`} q={q} />)}</ul>
          : markets.error ? <p className="mc-none">{markets.error} <button type="button" className="mc-quiet" onClick={markets.refresh}>Try again</button></p>
          : <p className="mc-none">{markets.loading ? 'Reading prices…' : 'No prices right now.'}</p>}
      </section>
    </div>
  );
}
