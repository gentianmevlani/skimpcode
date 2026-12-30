/**
 * Canvas › Launch kit: one launch laid out the way people will meet it (shared/launch-kit.ts writes the words). A poster, posts
 * and ads inside each network's own shape, the emails in an inbox, and the list for the day. Every word is edited where it
 * stands. Nothing is sent.
 */
import { useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { AD_IDS, AD_NETWORKS, adLink, daysTo, kitText, riskyWords, type AdNetwork, type KitAd, type LaunchKit } from '../../../shared/launch-kit';
import { SOCIAL_SITES, type SocialNetwork } from '../../../shared/feeds/social-sites';
import { POST_LIMIT } from '../../../shared/social-write';
import { islxDesktop, mediaUrl } from './desktop';
import { errText, type V4Ctx } from './model';
import { Icon } from './ui';
import './launch-kit.css';

interface Saved {
  readonly about: string; readonly url: string; readonly kit: LaunchKit | null;
  /** The board picture every post and ad shows (project-relative). */
  readonly picture?: string;
  /** Launch day, YYYY-MM-DD. */
  readonly day?: string;
  /** Ticked lines of the checklist. */
  readonly done?: readonly string[];
}
const NOTHING: Saved = { about: '', url: '', kit: null };
const read = (key: string): Saved => { try { return { ...NOTHING, ...JSON.parse(localStorage.getItem(key) ?? '{}') as Partial<Saved> }; } catch { return NOTHING; } };
const hostOf = (url: string) => { const full = /^https?:/i.test(url) ? url : `https://${url}`; return url.trim() && URL.canParse(full) ? new URL(full).host.replace(/^www\./, '') : ''; };

/** Words that look like the finished thing and can be changed in place. Says so when they run long or could be refused. */
function Words({ label, value, max, className = '', onChange }: { readonly label: string; readonly value: string; readonly max?: number; readonly className?: string; readonly onChange: (text: string) => void }) {
  const risky = riskyWords(value), over = max !== undefined && value.length > max;
  return (
    <span className={`lk-words ${className}`}>
      <textarea rows={1} aria-label={label} value={value} aria-invalid={over || undefined} onChange={(e) => onChange(e.target.value)} />
      {over ? <small role="note">{value.length - max} too long. It takes {max}.</small> : null}
      {risky.length ? <small role="note">Check {risky.map((w) => `“${w}”`).join(', ')}. Claims like this get refused unless you can prove them.</small> : null}
    </span>
  );
}

/** Who and what every frame shows. */
interface Look { readonly name: string; readonly host: string; readonly picture: string | null; readonly headline: string }
const Face = ({ look }: { readonly look: Look }) => <i className="lk-face" aria-hidden="true">{look.name.charAt(0).toUpperCase()}</i>;
const Picture = ({ look, shape }: { readonly look: Look; readonly shape: string }) => (
  <div className="lk-picture" style={{ aspectRatio: shape.replace(':', ' / ') } as CSSProperties}>{look.picture ? <img src={look.picture} alt="" /> : <b aria-hidden="true">{look.headline}</b>}</div>
);

function Post({ id, look, text, onChange }: { readonly id: SocialNetwork; readonly look: Look; readonly text: string; readonly onChange: (text: string) => void }) {
  const words = <Words label={`${SOCIAL_SITES[id].name} post`} value={text} max={POST_LIMIT[id]} onChange={onChange} />;
  const who = <header><Face look={look} /><span><b>{look.name}</b><small>{id === 'reddit' ? 'Posted by you' : id === 'linkedin' ? 'Now' : look.host || 'Now'}</small></span></header>;
  if (id === 'instagram') return <article className="lk-net" data-net={id}>{who}<Picture look={look} shape="4:5" />{words}</article>;
  return <article className="lk-net" data-net={id}>{who}{words}{id === 'reddit' ? null : <Picture look={look} shape="16:9" />}</article>;
}

function Ad({ id, look, ad, set }: { readonly id: AdNetwork; readonly look: Look; readonly ad: KitAd; readonly set: (next: Partial<KitAd>) => void }) {
  const { name, limits, aspect } = AD_NETWORKS[id];
  const part = (key: keyof KitAd, className: string) => <Words label={`${name} ${key}`} className={className} value={ad[key]} max={limits[key]} onChange={(v) => set({ [key]: v })} />;
  if (id === 'google') return <article className="lk-net" data-net="google"><header><Face look={look} /><span><b>{look.name}</b><small>{look.host || 'yourapp.com'}</small></span><em>Sponsored</em></header>{part('headline', 'is-title')}{part('text', '')}{part('description', '')}</article>;
  if (id === 'tiktok') return <article className="lk-net" data-net="tiktok"><Picture look={look} shape={aspect} /><div className="lk-over"><b>{look.name}</b>{part('text', '')}<div className="lk-cta">{part('headline', 'is-title')}</div>{part('description', 'is-quiet')}<small>Sponsored</small></div></article>;
  return (
    <article className="lk-net" data-net={id}>
      <header><Face look={look} /><span><b>{look.name}</b><small>{id === 'reddit' ? 'Promoted' : 'Sponsored'}</small></span></header>
      {part('text', '')}<Picture look={look} shape={aspect} />
      <footer><span><small>{look.host}</small>{part('headline', 'is-title')}{part('description', 'is-quiet')}</span><i>Learn more</i></footer>
    </article>
  );
}

const Tile = ({ name, wide, actions, children }: { readonly name: string; readonly wide?: boolean; readonly actions: ReactNode; readonly children: ReactNode }) => (
  <div className="lk-tile" data-wide={wide || undefined}><div className="lk-bar"><h4>{name}</h4>{actions}</div>{children}</div>
);

export function LaunchKitView({ ctx, root, pictures, onPicture }: { readonly ctx: V4Ctx; readonly root: string; /** Finished pictures on the board, newest first (project-relative). */ readonly pictures: readonly string[]; /** Starts a picture on the board. */ readonly onPicture: (prompt: string, aspect: string) => void }) {
  const key = `islx.launch-kit.${root}`;
  const [saved, setSaved] = useState<Saved>(() => read(key));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [letter, setLetter] = useState(0);
  const { about, url, kit, day = '', done = [] } = saved;
  const change = (next: (was: Saved) => Saved) => setSaved((was) => { const now = next(was); try { localStorage.setItem(key, JSON.stringify(now)); } catch { /* kept until the page closes */ } return now; });
  const keep = (next: Partial<Saved>) => change((was) => ({ ...was, ...next }));
  const edit = (next: (kit: LaunchKit) => Partial<LaunchKit>) => change((was) => (was.kit ? { ...was, kit: { ...was.kit, ...next(was.kit) } } : was));
  const copy = (text: string, what: string) => void navigator.clipboard.writeText(text).then(() => ctx.toast(`${what} copied.`), (e) => ctx.toast(errText(e), 'error'));
  const Copy = (text: string, what: string) => <button type="button" className="btn small ghost" aria-label={`Copy ${what}`} onClick={() => copy(text, what)}><Icon name="copy" />Copy</button>;
  const write = async (e: FormEvent) => {
    e.preventDefault();
    const ask = islxDesktop()?.launchKit;
    if (!ask) { setProblem('This works in the SkimpCode app.'); return; }
    setBusy(true); setProblem('');
    try { const made = await ask({ about, url }); keep({ kit: made, done: [] }); setLetter(0); } catch (err) { setProblem(errText(err)); }
    setBusy(false);
  };

  const host = hostOf(url), project = root.split('/').filter(Boolean).at(-1) ?? 'You';
  const name = host ? host.split('.')[0]!.replace(/^./, (c) => c.toUpperCase()) : project;
  const chosen = saved.picture && pictures.includes(saved.picture) ? saved.picture : null;
  const look: Look = { name, host, picture: chosen ? mediaUrl(root, chosen) : null, headline: kit?.headline || about.trim() || 'Your launch' };
  const left = daysTo(day, new Date());

  const brief = (
    <form className="lk-brief" onSubmit={(e) => void write(e)}>
      <textarea value={about} rows={3} aria-label="What you are launching" placeholder="What are you launching, and who is it for?" onChange={(e) => keep({ about: e.target.value })} />
      <input value={url} aria-label="Its address" placeholder="yourapp.com" onChange={(e) => keep({ url: e.target.value })} />
      <button type="submit" className="btn primary" data-testid="launch-kit-go" disabled={busy || !about.trim()}>{busy ? 'Writing your kit…' : kit ? 'Write it again' : 'Make my launch kit'}</button>
      {kit ? <small>This replaces the words below, with your changes to them.</small> : null}
      {problem ? <p role="alert">{problem}</p> : null}
    </form>
  );

  if (!kit) return (
    <div className="lk" data-testid="launch-kit" data-busy={busy || undefined}>
      <section className="lk-start">
        <div><h2>Launch it everywhere at once</h2><p>Say what it is. You get a launch poster, posts, ads for five networks, a set of emails and a launch-day list, all in your words and ready to change.</p>{brief}</div>
        <div className="lk-fan" aria-hidden="true">
          <article className="lk-net" data-net="tiktok"><Picture look={look} shape="9:16" /></article>
          <article className="lk-net" data-net="google"><header><Face look={look} /><span><b>{name}</b><small>{host || 'yourapp.com'}</small></span><em>Sponsored</em></header><u /><u /></article>
          <article className="lk-net" data-net="linkedin"><header><Face look={look} /><span><b>{name}</b><small>Now</small></span></header><u /><u /><Picture look={look} shape="16:9" /></article>
        </div>
      </section>
    </div>
  );

  const mail = kit.emails[letter] ?? kit.emails[0];
  const setMail = (next: Partial<LaunchKit['emails'][number]>) => edit((k) => ({ emails: k.emails.map((m) => (m === mail ? { ...m, ...next } : m)) }));
  return (
    <div className="lk" data-testid="launch-kit" data-busy={busy || undefined}>
      <section className="lk-poster" data-picture={look.picture ? '' : undefined} aria-label="Launch poster">
        {look.picture ? <img src={look.picture} alt="" /> : null}
        <div className="lk-top"><b>{host || name}</b>
          <label>{left === null ? 'Launch day' : left > 1 ? `${left} days to go` : left === 1 ? 'Tomorrow' : left === 0 ? 'Today' : 'Launched'}<input type="date" value={day} aria-label="Launch day" onChange={(e) => keep({ day: e.target.value })} /></label></div>
        <Words label="Headline" className="is-headline" value={kit.headline} onChange={(headline) => edit(() => ({ headline }))} />
        <Words label="Tagline" className="is-tagline" value={kit.tagline} onChange={(tagline) => edit(() => ({ tagline }))} />
      </section>

      <div className="lk-tools">
        <div className="lk-shots" role="group" aria-label="The picture in your kit">
          {pictures.slice(0, 10).map((p, i) => <button key={p} type="button" aria-pressed={p === chosen} aria-label={`Picture ${i + 1}`} onClick={() => keep({ picture: p === chosen ? undefined : p })}><img src={mediaUrl(root, p)} alt="" loading="lazy" /></button>)}
          {kit.picture ? <button type="button" className="btn small" onClick={() => onPicture(kit.picture, '4:5')}><Icon name="image" />{pictures.length ? 'Make a new picture' : 'Make the launch picture'}</button> : null}
        </div>
        <button type="button" className="btn small" onClick={() => copy(kitText(kit, url), 'Launch kit')}><Icon name="copy" />Copy everything</button>
        <details><summary className="btn small ghost">Change the brief</summary>{brief}</details>
      </div>

      <section aria-label="Posts"><h3>Posts</h3><div className="lk-wall">{(Object.entries(kit.posts) as [SocialNetwork, string][]).map(([id, text]) => (
        <Tile key={id} name={SOCIAL_SITES[id].name} actions={Copy(text, `${SOCIAL_SITES[id].name} post`)}>
          <Post id={id} look={look} text={text} onChange={(t) => edit((k) => ({ posts: { ...k.posts, [id]: t } }))} />
        </Tile>
      ))}</div></section>

      <section aria-label="Ads"><h3>Ads</h3><div className="lk-wall">{AD_IDS.flatMap((id) => {
        const ad = kit.ads[id];
        if (!ad) return [];
        const link = adLink(url, id, 'launch');
        return [<Tile key={id} name={AD_NETWORKS[id].name} actions={<>
          {link ? <button type="button" className="btn small ghost" title={link} aria-label={`Copy ${AD_NETWORKS[id].name} tracking link`} onClick={() => copy(link, 'Tracking link')}><Icon name="link" />Link</button> : null}
          {Copy([ad.headline, ad.text, ad.description, link].filter(Boolean).join('\n'), `${AD_NETWORKS[id].name} ad`)}</>}>
          <Ad id={id} look={look} ad={ad} set={(next) => edit((k) => ({ ads: { ...k.ads, [id]: { ...k.ads[id]!, ...next } } }))} />
        </Tile>];
      })}</div></section>

      {mail ? <section aria-label="Emails"><h3>Emails</h3><div className="lk-mail">
        <nav aria-label="Emails">{kit.emails.map((m, i) => <button key={i} type="button" aria-current={m === mail || undefined} onClick={() => setLetter(i)}><small>{m.when || `Email ${i + 1}`}</small><b>{m.subject}</b><span>{m.body}</span></button>)}</nav>
        <article><header><Face look={look} /><span><b>{name}</b><small>to your list</small></span>{Copy(`${mail.subject}\n\n${mail.body}`, 'email')}</header>
          <Words label="Subject" className="is-title" value={mail.subject} onChange={(subject) => setMail({ subject })} /><Words label="Email" value={mail.body} onChange={(body) => setMail({ body })} /></article>
      </div></section> : null}

      {kit.checklist.length ? <section aria-label="Before you launch"><h3>Before you launch<small>{kit.checklist.filter((c) => done.includes(c)).length} of {kit.checklist.length} done</small></h3>
        <ul className="lk-list">{kit.checklist.map((c) => <li key={c}><label><input type="checkbox" checked={done.includes(c)} onChange={(e) => keep({ done: e.target.checked ? [...done, c] : done.filter((d) => d !== c) })} /><span>{c}</span></label></li>)}</ul></section> : null}
    </div>
  );
}
