/** The Drop Zone: one image, link, code snippet or thought in, a card for each site out, staged in that site's own post box. */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { SOCIAL_SITES } from '../../../../shared/feeds/social-sites';
import { DROP_NETWORKS, PICTURE_MAX, PICTURE_TYPES, plainDrafts, postLength, stageProblem, type DropNetwork, type Picture, type StageResult } from '../../../../shared/social-pulse';
import { POST_LIMIT, type SocialDraft } from '../../../../shared/social-write';
import { islxDesktop } from '../desktop';
import { errText } from '../model';
import { knownProjects } from '../projects';
import { SiteMark } from './social-mark';
import { useKept } from './use-kept';

const PROGRESS_ANGLES = [
  ['shipped', 'What I shipped'],
  ['behind', 'Behind the scenes'],
  ['lesson', 'Engineering lesson'],
  ['teaser', 'Launch teaser'],
] as const;

type Drafts = Partial<Record<DropNetwork, SocialDraft>>;

const STAGE_SAID: Readonly<Record<StageResult, string>> = {
  staged: 'In the post box. Look it over and post it there.',
  'no-box': 'The post box could not be filled. Copy the text and paste it there.',
  'not-empty': 'That box already has words in it, so nothing was changed.',
  'no-picture': 'The text is in. Add the picture there yourself.',
  'signed-out': 'Sign in on its tab, then stage again.',
};
const said = (n: DropNetwork, r: StageResult) => (n === 'discord' && r === 'no-box' ? 'Open the channel you want in Discord, then stage again.' : STAGE_SAID[r]);
const HINT: Readonly<Partial<Record<DropNetwork, string>>> = {
  reddit: 'Pick the community there, and a flair if it asks for one.',
  discord: 'Goes in the channel that is open on the Discord tab.',
};

const readPicture = (file: File) => new Promise<Picture>((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok({ name: file.name || 'picture', type: file.type, data: String(r.result).split(',')[1] ?? '' });
  r.onerror = () => no(new Error('That picture could not be read.'));
  r.readAsDataURL(file);
});

export function DropZone({ bring }: { bring(site: DropNetwork): Promise<number> }) {
  const [kept, setKept] = useKept<{ idea: string; drafts: Drafts }>('islx.v4.social.drop', { idea: '', drafts: {} });
  // Agents and files answer later; they must add to what is there by then.
  const latest = useRef(kept);
  const put = (next: Partial<typeof kept>) => { latest.current = { ...latest.current, ...next }; setKept(latest.current); };
  const [picture, setPicture] = useState<Picture | null>(null);
  const [pictureIdea, setPictureIdea] = useState('');
  const [projectScope, setProjectScope] = useState('all');
  const [angle, setAngle] = useState<(typeof PROGRESS_ANGLES)[number][0]>('shipped');
  const [note, setNote] = useState('');
  const [over, setOver] = useState(false);
  const [adapting, setAdapting] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [staging, setStaging] = useState<DropNetwork | null>(null);
  const [status, setStatus] = useState<Partial<Record<DropNetwork, string>>>({});
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const projects = useMemo(() => knownProjects().slice(0, 8), []);
  const { idea, drafts } = kept;
  const cards = DROP_NETWORKS.filter((n) => drafts[n]);

  const generateFromProjects = async () => {
    if (generating || adapting || staging !== null) return;
    const write = islxDesktop()?.socialWrite;
    if (!write) return setNote('Project post generation works in the SkimpCode desktop app.');
    setNote('');
    setPictureIdea('');
    setStatus({});
    setGenerating(true);
    try {
      const selectedPaths = projectScope === 'all'
        ? projects.slice(0, 4).map((p) => p.repoPath)
        : [projectScope];
      const angleLabel = PROGRESS_ANGLES.find(([id]) => id === angle)?.[1] ?? 'What I shipped';
      const payload = JSON.stringify({ angle: angleLabel, paths: selectedPaths });
      const res = await write('progress', payload, DROP_NETWORKS);
      const made = res?.drafts ?? {};
      const next: Drafts = {};
      for (const n of DROP_NETWORKS) {
        if (made[n]?.text) next[n] = made[n]!;
      }
      if (!Object.keys(next).length) throw new Error('No posts came back. Try again.');
      put({ drafts: next });
      if (res?.picture) setPictureIdea(res.picture);
      setNote(`Drafted from recent commits${projectScope === 'all' ? ' across your projects' : ''}. Edit anything before staging.`);
    } catch (e) {
      setNote(errText(e));
    } finally {
      setGenerating(false);
    }
  };

  const add = (text: string) => put({ idea: [latest.current.idea.trim(), text.trim()].filter(Boolean).join('\n') });
  const takeFile = async (file: File) => {
    setNote('');
    try {
      if (file.type.startsWith('image/')) {
        if (!(PICTURE_TYPES as readonly string[]).includes(file.type) || file.size > PICTURE_MAX) throw new Error('Use a PNG, JPEG, GIF or WebP under 8 MB.');
        setPicture(await readPicture(file));
        return;
      }
      const text = file.size <= 20_000 ? await file.text() : '';
      if (!text || text.includes('\0')) throw new Error('Drop a picture, or a text or code file under 20 KB.');
      add(`\`\`\`${/\.(\w{1,8})$/.exec(file.name)?.[1] ?? ''}\n${text.trimEnd()}\n\`\`\``);
    } catch (e) { setNote(errText(e)); }
  };
  const drop = (e: DragEvent) => {
    e.preventDefault(); setOver(false);
    const file = e.dataTransfer.files[0];
    if (file) return void takeFile(file);
    const text = e.dataTransfer.getData('text/uri-list').split('\n').find((l) => l && !l.startsWith('#')) || e.dataTransfer.getData('text/plain');
    if (text) add(text);
  };

  const adapt = async () => {
    if (adapting || (!idea.trim() && !picture)) return;
    setNote(''); setStatus({});
    const plain = plainDrafts(idea);
    // A picture alone has no words to adapt.
    if (!idea.trim()) return put({ drafts: plain });
    setAdapting(true);
    try {
      const write = islxDesktop()?.socialWrite;
      if (!write) throw new Error('Adapting works in the SkimpCode app.');
      const { drafts: made } = await write('adapt', idea, DROP_NETWORKS);
      const missed = DROP_NETWORKS.filter((n) => !made[n]?.text);
      put({ drafts: Object.fromEntries(DROP_NETWORKS.map((n) => [n, missed.includes(n) ? plain[n] : { ...made[n]!, ...(n === 'reddit' ? { title: made[n]!.title || plain.reddit.title } : {}) }])) });
      if (missed.length) setNote(`${missed.map((n) => SOCIAL_SITES[n].name).join(' and ')} came back empty, so your own words are there.`);
    } catch (e) {
      put({ drafts: plain });
      setNote(`Not adapted: ${errText(e)} Your own words are on each card.`);
    } finally { setAdapting(false); }
  };

  const stage = async (list: readonly DropNetwork[]) => {
    const pulse = islxDesktop()?.socialPulse;
    if (!pulse) return setNote('Staging works in the SkimpCode app.');
    for (const n of list) {
      const draft = latest.current.drafts[n];
      if (!draft || !alive.current || stageProblem(n, draft, Boolean(picture))) continue;
      setStaging(n); setStatus((s) => ({ ...s, [n]: `Opening ${SOCIAL_SITES[n].name}…` }));
      let result: string;
      try { result = said(n, await pulse('stage', { guest: await bring(n), network: n, draft, picture })); } catch (e) { result = errText(e); }
      setStatus((s) => ({ ...s, [n]: result }));
    }
    setStaging(null);
  };
  const edit = (n: DropNetwork, change: Partial<SocialDraft>) => { put({ drafts: { ...drafts, [n]: { ...drafts[n]!, ...change } } }); setStatus((s) => ({ ...s, [n]: undefined })); };
  const ready = cards.filter((n) => !stageProblem(n, drafts[n]!, Boolean(picture)));

  return (
    <section className="hp-card dz" aria-label="Drop Zone" data-testid="social-drop-zone" data-over={over || undefined}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); }} onDrop={drop}>
      <div className="dz-ask">
        <textarea rows={1} value={idea} aria-label="What to post" placeholder="Drop a picture, link or code here, or type a thought to post everywhere" onChange={(e) => put({ idea: e.target.value })}
          onPaste={(e) => { const file = e.clipboardData.files[0]; if (file) { e.preventDefault(); void takeFile(file); } }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void adapt(); } }} />
        <span className="dz-to" role="img" aria-label={`Writes for ${DROP_NETWORKS.map((n) => SOCIAL_SITES[n].name).join(', ')}`}>{DROP_NETWORKS.map((n) => <SiteMark key={n} id={n} />)}</span>
        {cards.length || idea || picture ? <button type="button" className="mc-quiet" disabled={adapting || generating || staging !== null} onClick={() => { put({ idea: '', drafts: {} }); setPicture(null); setPictureIdea(''); setStatus({}); setNote(''); }}>Clear</button> : null}
        <button type="button" className="hp-btn is-main" disabled={adapting || generating || staging !== null || (!idea.trim() && !picture)} onClick={() => void adapt()}>{adapting ? 'Adapting…' : 'Adapt'}</button>
      </div>
      <div className="dz-projects" data-testid="social-from-projects">
        <span className="dz-projects__label">Auto-draft from project progress</span>
        <select aria-label="Projects to write about" value={projectScope} disabled={generating || adapting} onChange={(e) => setProjectScope(e.target.value)}>
          <option value="all">Recent projects ({projects.length || 'active'})</option>
          {projects.map((p) => <option key={p.repoPath} value={p.repoPath}>{p.name}</option>)}
        </select>
        <select aria-label="Post angle" value={angle} disabled={generating || adapting} onChange={(e) => setAngle(e.target.value as (typeof PROGRESS_ANGLES)[number][0])}>
          {PROGRESS_ANGLES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <button
          type="button"
          className="hp-btn"
          data-testid="social-generate-progress"
          disabled={generating || adapting || staging !== null}
          onClick={() => void generateFromProjects()}
        >
          {generating ? 'Reading commits…' : 'Generate next posts'}
        </button>
      </div>
      {picture ? <div className="dz-picture"><img src={`data:${picture.type};base64,${picture.data}`} alt="" />{picture.name}<button type="button" className="mc-quiet" onClick={() => setPicture(null)}>Remove</button></div> : null}
      {pictureIdea ? <p className="dz-note" role="status">Visual idea: {pictureIdea}</p> : null}
      {note ? <p className="dz-note" role="status">{note}</p> : null}
      {cards.length ? <>
        <ul className="dz-cards">
          {cards.map((n) => {
            const d = drafts[n]!, name = SOCIAL_SITES[n].name, problem = stageProblem(n, d, Boolean(picture));
            const hint = n === 'reddit' && picture ? `${HINT.reddit} Picture posts carry only the title.` : HINT[n];
            return (
              <li key={n}>
                <h3><SiteMark id={n} />{name}{n === 'x' || problem ? <small>{postLength(n, d.text)} / {POST_LIMIT[n]}</small> : null}</h3>
                {n === 'reddit' ? <input value={d.title ?? ''} aria-label="Reddit title" placeholder="Title" onChange={(e) => edit(n, { title: e.target.value })} /> : null}
                <textarea value={d.text} aria-label={`${name} post`} onChange={(e) => edit(n, { text: e.target.value })} />
                <p role="status">{status[n] ?? problem ?? hint}</p>
                <footer>
                  <button type="button" className="hp-btn" disabled={staging !== null || Boolean(problem)} onClick={() => void stage([n])}>{staging === n ? 'Staging…' : 'Stage'}</button>
                  <button type="button" className="mc-quiet" onClick={() => void navigator.clipboard.writeText(n === 'reddit' ? `${d.title ?? ''}\n\n${d.text}`.trim() : d.text)}>Copy</button>
                </footer>
              </li>
            );
          })}
        </ul>
        <div className="dz-foot"><button type="button" className="hp-btn is-main" disabled={staging !== null || !ready.length} onClick={() => void stage(ready)}>Stage all</button></div>
      </> : null}
    </section>
  );
}
