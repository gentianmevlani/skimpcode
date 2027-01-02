/**
 * Website Roast (Home › Tools › Roast): paste any landing page URL and get a detailed,
 * evidence-backed scorecard covering AI Slop, SEO, Performance, Uniqueness, Brand, and Landing Clarity.
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  roastFixPrompt,
  roastOf,
  roastShareText,
  type RoastCategoryId,
  type RoastFacts,
  type RoastGrade,
} from '../../../../shared/site-roast';
import { islxDesktop } from '../desktop';
import { errText, type V4Ctx } from '../model';
import './roast.css';

type FilterId = 'all' | 'slop' | RoastCategoryId;

const seconds = (ms: number) => (ms < 995 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
const toneFor = (score: number): 'good' | 'warn' | 'bad' => (score >= 76 ? 'good' : score >= 52 ? 'warn' : 'bad');
const slopTone = (slop: number): 'good' | 'warn' | 'bad' => (slop <= 22 ? 'good' : slop <= 48 ? 'warn' : 'bad');
const gradeTone = (g: RoastGrade): 'good' | 'warn' | 'bad' => (g === 'S' || g === 'A' || g === 'B' ? 'good' : g === 'C' ? 'warn' : 'bad');

const Blank = () => (
  <svg viewBox="0 0 100 62" preserveAspectRatio="xMidYMin slice">
    <path d="M8 9h12M66 9h26M8 26h50M8 33h38M8 42h16M8 58h26M38 58h26M68 58h24" />
  </svg>
);

export function SiteRoast({ ctx, initialUrl = '' }: { readonly ctx: V4Ctx; readonly initialUrl?: string }) {
  const [address, setAddress] = useState(initialUrl);
  const [facts, setFacts] = useState<RoastFacts | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [filter, setFilter] = useState<FilterId>('all');

  useEffect(() => {
    if (initialUrl) return;
    void islxDesktop()?.railway?.('status')?.then(
      (s) => {
        const url = s?.site?.state === 'live' ? s.site.url : undefined;
        if (url) setAddress((a) => a || url.replace(/^https?:\/\//, ''));
      },
      () => undefined,
    );
  }, [initialUrl]);

  const roast = useMemo(() => (facts ? roastOf(facts) : null), [facts]);

  const run = async (e?: FormEvent) => {
    e?.preventDefault();
    const target = address.trim();
    if (!target || busy) return;
    const ask = islxDesktop()?.components;
    if (!ask) {
      setProblem('Site Roast runs in the SkimpCode desktop app.');
      return;
    }
    setBusy(true);
    setProblem('');
    try {
      const next = await ask('roast', { url: target });
      setFacts(next);
      setFilter('all');
    } catch (err) {
      setProblem(errText(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = (text: string, what: string) =>
    void navigator.clipboard.writeText(text).then(
      () => ctx.toast(`${what} copied.`),
      (err) => ctx.toast(errText(err), 'error'),
    );

  const primaryFont = (raw: string) => raw.split(',')[0]?.replace(/["']/g, '').trim() || 'System';

  return (
    <section className="hp-card tl-stagecard rs" aria-label="Website Roast" data-testid="site-roast" data-busy={busy || undefined}>
      <div className="rs-hero">
        <div className="rs-hero__copy">
          <span className="rs-eyebrow">Landing Page Roast</span>
          <h2>{roast ? roast.headline : 'Drop your URL for a brutal, measured landing page roast'}</h2>
          <p>
            {roast
              ? roast.summary
              : 'Opens your live desktop and mobile page, measures real speed, DOM weight, SEO tags, typography, contrast, and catches AI slop phrases and generic SaaS templates.'}
          </p>
          <form className="rs-form" onSubmit={(e) => void run(e)}>
            <input
              value={address}
              aria-label="Website URL"
              placeholder="yourapp.com"
              onChange={(e) => setAddress(e.target.value)}
            />
            <button type="submit" className="hp-btn is-main" data-testid="roast-go" disabled={busy || !address.trim()}>
              {busy ? 'Roasting site…' : facts ? 'Roast again' : 'Roast it'}
            </button>
          </form>
          {problem ? <p className="tl-problem" role="alert">{problem}</p> : null}
        </div>

        {busy || facts ? (
          <div className="tl-devices rs-devices" aria-hidden="true">
            <figure className="tl-browser">
              <i /><i /><i />
              <span>{facts?.host ?? (address || 'yourapp.com')}</span>
              <div>{facts?.desktop ? <img src={facts.desktop} alt="" /> : <Blank />}</div>
            </figure>
            <figure className="tl-phone">
              <div>{facts?.phone ? <img src={facts.phone} alt="" /> : <Blank />}</div>
            </figure>
          </div>
        ) : null}
      </div>

      {facts && roast ? (
        <div className="rs-report" data-testid="roast-report">
          <div className="rs-scoreband">
            <div className="rs-overall" data-tone={gradeTone(roast.grade)}>
              <span className="rs-overall__grade" data-testid="roast-grade">{roast.grade}</span>
              <div>
                <strong data-testid="roast-overall">{roast.overall}<small>/100</small></strong>
                <span>Overall Landing Rating</span>
              </div>
            </div>

            <div className="rs-slop-card" data-tone={slopTone(roast.aiSlopScore)} data-testid="roast-slop">
              <header>
                <span>AI Slop Index</span>
                <small>Lower is cleaner</small>
              </header>
              <div className="rs-slop-card__num">
                <strong>{roast.aiSlopScore}<small>%</small></strong>
                <em>{roast.aiSlopVerdict}</em>
              </div>
              <div className="rs-meter" aria-hidden="true">
                <i style={{ width: `${Math.max(4, roast.aiSlopScore)}%` }} />
              </div>
            </div>

            <dl className="rs-telemetry">
              <div><dt>First paint</dt><dd>{facts.firstMs ? seconds(facts.firstMs) : '–'}</dd></div>
              <div><dt>Weight</dt><dd>{(facts.bytes / 1e6).toFixed(2)} MB</dd></div>
              <div><dt>Requests</dt><dd>{facts.requests}</dd></div>
              <div><dt>DOM nodes</dt><dd>{facts.domNodes.toLocaleString()}</dd></div>
              <div><dt>Contrast</dt><dd>{facts.contrastRatio ? `${facts.contrastRatio.toFixed(1)}:1` : '–'}</dd></div>
              <div><dt>Mobile</dt><dd>{facts.mobileOverflowPx > 2 ? `+${facts.mobileOverflowPx}px overflow` : 'Clean fit'}</dd></div>
            </dl>
          </div>

          <div className="rs-pillars" role="list" aria-label="Rating breakdown">
            {roast.categories.map((cat) => (
              <button
                key={cat.id}
                type="button"
                role="listitem"
                className="rs-pillar"
                data-tone={toneFor(cat.score)}
                data-testid={`roast-cat-${cat.id}`}
                aria-pressed={filter === cat.id}
                onClick={() => setFilter(filter === cat.id ? 'all' : cat.id)}
              >
                <header>
                  <span>{cat.label}</span>
                  <b>{cat.grade}</b>
                </header>
                <strong>{cat.score}<small>/100</small></strong>
                <div className="rs-meter" aria-hidden="true"><i style={{ width: `${Math.max(4, cat.score)}%` }} /></div>
                <p>{cat.verdict}</p>
              </button>
            ))}
          </div>

          {roast.slopCaught.length > 0 ? (
            <section className="rs-slop-list" aria-label="AI slop signals caught" data-testid="roast-slop-hits">
              <header>
                <h3>AI Slop Caught ({roast.slopCaught.length})</h3>
                <p>Exact copy clichés, visual templates, and fake-proof signals detected on {facts.host}</p>
              </header>
              <ul>
                {roast.slopCaught.map((hit) => (
                  <li key={hit.id}>
                    <span className="rs-tag">{hit.kind}</span>
                    <div>
                      <strong>{hit.label}</strong>
                      <p>{hit.evidence}</p>
                    </div>
                    <small>+{hit.weight} slop</small>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="rs-burns" aria-label="The Roast" data-testid="roast-burns">
            <header>
              <h3>The Roast</h3>
              <div className="rs-burns__acts">
                <button
                  type="button"
                  className="hp-btn"
                  data-testid="roast-copy"
                  onClick={() => copy(roastShareText(facts, roast), 'Roast scorecard')}
                >
                  Copy scorecard
                </button>
                <button
                  type="button"
                  className="hp-btn is-main"
                  data-testid="roast-fix"
                  onClick={() => ctx.draft(roastFixPrompt(facts, roast))}
                >
                  Ask the agent to fix this
                </button>
              </div>
            </header>
            <ol>
              {roast.burns.map((burn) => (
                <li key={burn.id} data-sev={burn.severity}>
                  <span className="rs-sev">{burn.severity === 'brutal' ? 'Burn' : burn.severity === 'mid' ? 'Needs work' : 'Respect'}</span>
                  <div>
                    <small>{burn.area}</small>
                    <strong>{burn.title}</strong>
                    <p>{burn.detail}</p>
                    {burn.fix ? <p className="rs-fix">Fix: {burn.fix}</p> : null}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          <section className="rs-audit" aria-label="Detailed checks">
            <header>
              <h3>Detailed Audit</h3>
              <div className="mc-switch" role="group" aria-label="Filter audit checks">
                <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All</button>
                {roast.categories.map((c) => (
                  <button key={c.id} type="button" aria-pressed={filter === c.id} onClick={() => setFilter(c.id)}>
                    {c.label}
                  </button>
                ))}
              </div>
            </header>
            <div className="rs-audit-grid">
              {roast.categories
                .filter((c) => filter === 'all' || filter === 'slop' || c.id === filter)
                .map((cat) => (
                  <article key={cat.id} className="rs-audit-card">
                    <header>
                      <h4>{cat.label}</h4>
                      <span data-tone={toneFor(cat.score)}>{cat.score}/100 · {cat.grade}</span>
                    </header>
                    <ul>
                      {cat.checks.map((ck) => (
                        <li key={ck.id} data-status={ck.status}>
                          <i aria-hidden="true" />
                          <div>
                            <strong>{ck.label}</strong>
                            <span>{ck.evidence}</span>
                            {ck.fix ? <small>Fix: {ck.fix}</small> : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </article>
                ))}
            </div>
          </section>

          <div className="rs-bottom">
            <section className="rs-identity" aria-label="Brand DNA snapshot">
              <h3>Brand &amp; Typography DNA</h3>
              <dl>
                <div><dt>Heading font</dt><dd>{primaryFont(facts.headingFont)} ({facts.h1FontSizePx || '–'}px)</dd></div>
                <div><dt>Body font</dt><dd>{primaryFont(facts.bodyFont)} ({facts.bodyFontSizePx}px)</dd></div>
                <div><dt>Fonts loaded</dt><dd>{facts.fontFamilies.slice(0, 4).join(', ') || 'System'}</dd></div>
                <div>
                  <dt>Palette</dt>
                  <dd className="rs-swatches">
                    {[facts.bgColor, facts.textColor, ...facts.accentColors].filter(Boolean).slice(0, 7).map((hex) => (
                      <span key={hex} className="rs-swatch" title={hex}>
                        <i style={{ background: hex }} />{hex}
                      </span>
                    ))}
                  </dd>
                </div>
              </dl>
            </section>

            <section className="rs-search" aria-label="Search & social preview">
              <h3>Search &amp; Share Preview</h3>
              <div className="tl-card">
                {facts.sharePicture ? <img src={facts.sharePicture} alt="Open Graph share preview" /> : <span>No share picture</span>}
                <div>
                  <small>{facts.host}</small>
                  <strong>{roast.search.title}</strong>
                  <p>{roast.search.description}</p>
                </div>
              </div>
              <div className="rs-search__acts">
                <button
                  type="button"
                  className="hp-btn"
                  onClick={() => copy(`<title>${roast.search.title}</title>\n<meta name="description" content="${roast.search.description}">`, 'Title and description tags')}
                >
                  Copy meta tags
                </button>
                <button
                  type="button"
                  className="hp-btn"
                  onClick={() => copy(`<script type="application/ld+json">\n${roast.search.jsonLd}\n</script>`, 'JSON-LD schema')}
                >
                  Copy JSON-LD
                </button>
              </div>
            </section>
          </div>
        </div>
      ) : null}
    </section>
  );
}
