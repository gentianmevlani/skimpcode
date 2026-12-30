/** The video editor's prompt box: makes the next shot, a whole film, motion graphics, or changes the film as asked. */
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { Clip } from '../../../shared/film-edit';
import { PROVIDER, VIDEO_ASPECTS, canFilm, clipLengths, usable } from './create-models';
import { islxDesktop, mediaUrl, type CreateItem, type CreateModel, type CreativeMedia, type ProviderKeys } from './desktop';
import { errText, type V4Ctx } from './model';
import { CAMERA_MOVES, FILM_SECONDS, shotPicture, type CameraMove, type ShotPlan } from '../../../shared/storyboard';
import { FilmBar, ShotCard } from './film';
import { frameOf, savePicture } from './film-player';
import { MotionCard, sameMotion } from './motion';
import { MOTION_ASPECTS, MOTION_MODEL, MOTION_SECONDS, motionWords, type MotionRecipe } from '../../../shared/motion';
import { cameraPrompt, matchFor, type StripTile } from './scenes';
import { ComposerSelect, Icon } from './ui';
import './canvas.css';

const PICTURE = /\.(png|jpe?g|webp)$/i;
type Slot = 'start' | 'end' | 'reference';

/** The picture a clip ends on, saved in the project. */
const lastPicture = async (root: string, clip: Clip): Promise<string> => (clip.kind === 'image' ? clip.path : savePicture(root, await frameOf(root, clip, Math.max(clip.start, clip.end - 0.05))));

/** What the timeline asks of the box. */
export interface DeskHandle { readonly extend: (clip: Clip) => void; readonly retry: (job: CreateItem, clip: Clip) => void }

export function ShotDesk({ ctx, root, handle, tiles, jobs, media, selected, motion, busy, onBusy, onSelect, onMotion, onDraft, onMade, onPlan, onPicture, onChange, onMedia }: {
  readonly ctx: V4Ctx; readonly root: string;
  readonly tiles: readonly StripTile<Clip>[]; readonly jobs: Readonly<Record<string, CreateItem>>; readonly media: readonly CreativeMedia[];
  readonly handle: Ref<DeskHandle>; readonly busy: boolean; readonly onBusy: (busy: boolean) => void;
  readonly selected: string | null; readonly onSelect: (id: string | null) => void;
  /** The motion clip being changed ('new' before it is in the film), as it is now. */
  readonly motion: { readonly id: string; readonly recipe: MotionRecipe } | null; readonly onMotion: (id: string | null) => void;
  /** Keeps a change that is not in the film yet, or drops it. */
  readonly onDraft: (id: string, recipe: MotionRecipe | null) => void;
  /** Shots were started: takes of one shot, when more than one. They follow `after`, or take the place of the clip `replaces`. */
  readonly onMade: (items: readonly CreateItem[], after: string | undefined, replaces?: string) => void;
  /** Words or settings of a storyboard shot changed. */
  readonly onPlan: (id: string, change: Partial<ShotPlan>) => void;
  /** Puts a storyboard clip's picture back in its place. */
  readonly onPicture: (id: string) => void;
  /** Changes the film the way the words say. The answer may bring words for a new shot. */
  readonly onChange: (ask: string) => Promise<{ readonly ok: boolean; readonly shot?: string }>;
  readonly onMedia: () => void;
}) {
  const desk = islxDesktop()!;
  const [models, setModels] = useState<readonly CreateModel[]>([]);
  const [keys, setKeys] = useState<ProviderKeys | null>(null);
  const [prompt, setPrompt] = useState('');
  const [start, setStart] = useState<string | null>(null);
  const [end, setEnd] = useState<string | null>(null);
  const [references, setReferences] = useState<readonly string[]>([]);
  const [camera, setCamera] = useState<CameraMove>('none');
  const [model, setModel] = useState('');
  const [aspect, setAspect] = useState('16:9');
  const [seconds, setSeconds] = useState(5);
  const setBusy = onBusy;
  const [takes, setTakes] = useState(1);
  const [picking, setPicking] = useState<Slot | null>(null);
  /** The clip being extended. Without one, a new shot goes last. */
  const [extending, setExtending] = useState<string | null>(null);
  /** The box asks for one shot, a whole film as pictures, motion graphics, or a change to the film there is. */
  const [mode, setMode] = useState<'shot' | 'film' | 'motion' | 'change'>('shot');
  const whole = mode === 'film', moves = mode === 'motion', change = mode === 'change';
  const [filmLength, setFilmLength] = useState(30);
  const [motionLength, setMotionLength] = useState(5);
  const [painters, setPainters] = useState<readonly CreateModel[]>([]);
  const [painter, setPainter] = useState('codex-image');
  const box = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLDialogElement>(null);
  const upload = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void Promise.all([desk.createModels!(), desk.providerKeys()]).then(([all, saved]) => { setModels(all.video.filter((m) => m.id !== MOTION_MODEL)); setPainters(all.image); setKeys(saved); }, (e) => ctx.toast(errText(e), 'error'));
  }, [desk]);
  useEffect(() => { if (picking) { onMedia(); picker.current?.showModal(); } }, [picking]);
  useEffect(() => { if (extending && !tiles.some((t) => t.id === extending)) { setExtending(null); setStart(null); } }, [tiles, extending]);

  const chosen = models.find((m) => m.id === model) ?? models.find((m) => usable(m, keys)) ?? models[0];
  const lengths = clipLengths(chosen?.id);
  const length = lengths.includes(seconds) ? seconds : lengths[0]!;
  const framed = Boolean(start || end);
  const noStart = !chosen?.frames ? `${chosen?.label ?? 'This model'} takes no start picture` : references.length ? 'Remove the references to use start and end pictures' : '';
  const noEnd = noStart || (chosen?.frames !== 2 ? `${chosen?.label} takes no end picture` : '');

  // Storyboard shots: pictures waiting to become clips, and what makes the clips.
  const planned = tiles.flatMap((t) => (t.clip?.plan ? [t.clip] : []));
  const working = (id: string) => { const m = tiles.find((t) => t.id === id)?.making; return Boolean(m && jobs[m.id]?.status !== 'failed'); };
  const stills = planned.filter((c) => c.kind === 'image' && !working(c.id));
  const drawing = tiles.filter((t) => t.making && jobs[t.making.id]?.status === 'running' && jobs[t.making.id]?.kind === 'image').length;
  const filmer = (chosen && !canFilm(chosen, keys) ? chosen : undefined) ?? models.find((m) => !canFilm(m, keys));
  const card = planned.find((c) => c.id === selected);
  const before = (id: string) => { const at = tiles.findIndex((t) => t.id === id); return at > 0 ? tiles[at - 1]!.id : undefined; };
  const film = async (clips: readonly Clip[]) => {
    if (!filmer || busy) return;
    setBusy(true);
    try {
      for (const clip of clips) {
        const plan = clip.plan!;
        onMade([await desk.createGenerate!(root, {
          kind: 'video', prompt: cameraPrompt(plan.action, plan.camera), model: filmer.id, aspect: plan.aspect, seconds: plan.seconds, start: clip.still ?? clip.path, shot: plan,
        })], before(clip.id), clip.id);
      }
    } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
  };
  const redraw = async (clip: Clip) => {
    const plan = clip.plan!;
    const match = matchFor(planned, plan.film, clip.id);
    setBusy(true);
    try {
      onMade([await desk.createGenerate!(root, { kind: 'image', prompt: shotPicture(plan), model: painter, aspect: plan.aspect, shot: plan, ...(match ? { same: true, references: [match] } : {}) })], before(clip.id), clip.id);
    } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
  };

  const extend = async (clip: Clip) => {
    setBusy(true); onSelect(null); onMotion(null); setMode('shot');
    try {
      const picture = await lastPicture(root, clip);
      setReferences([]); setEnd(null); setStart(picture); setExtending(clip.id);
      setTimeout(() => box.current?.focus());
    } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
  };
  const fresh = () => { onSelect(null); onMotion(null); setTimeout(() => box.current?.focus()); };
  /** The clip a motion card changes, or none for a new one. */
  const moved = motion ? tiles.find((t) => t.id === motion.id)?.clip : undefined;
  const record = async (recipe: MotionRecipe, clip?: Clip) => {
    setBusy(true);
    try {
      const said = motionWords(recipe).map((w) => w.text).join(', ');
      onMade([await desk.createGenerate!(root, { kind: 'video', model: MOTION_MODEL, prompt: said || 'Motion graphics', motion: recipe })], clip ? before(clip.id) : tiles.at(-1)?.id, clip?.id);
      if (!clip) { onDraft('new', null); onMotion(null); }
    } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
  };
  const make = async () => {
    const text = prompt.trim();
    if (!text || (!chosen && !moves && !change) || busy) { box.current?.focus(); return; }
    if (change) {
      setBusy(true);
      const { ok, shot } = await onChange(text);
      setBusy(false);
      // It would add a shot: making one can cost money, so its words only wait in the box.
      if (shot) { setMode('shot'); setPrompt(shot); } else if (ok) setPrompt('');
      return;
    }
    if (moves) {
      setBusy(true);
      try {
        onMade([await desk.createGenerate!(root, { kind: 'video', model: MOTION_MODEL, prompt: text, aspect, seconds: motionLength })], tiles.at(-1)?.id);
        setPrompt('');
      } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
      return;
    }
    if (whole) {
      setBusy(true);
      try {
        onMade([await desk.createStoryboard!(root, { idea: text, seconds: filmLength, aspect, model: painter, ...(references.length ? { references } : {}) })], tiles.at(-1)?.id);
        setPrompt(''); setReferences([]);
      } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
      return;
    }
    if (!usable(chosen, keys)) {
      ctx.toast(keys?.zeroApiSpend || keys?.subscriptionsOnly ? 'Paid generators are turned off in Models & keys.' : `Add a ${PROVIDER[chosen.provider]} key${chosen.via ? ' or an OpenRouter key' : ''} first.`, 'error');
      ctx.openSettings('providers');
      return;
    }
    setBusy(true);
    try {
      const items: CreateItem[] = [];
      try {
        for (let n = 0; n < takes; n += 1) items.push(await desk.createGenerate!(root, {
          kind: 'video', prompt: cameraPrompt(text, camera), model: chosen.id, aspect, seconds: length,
          ...(start ? { start } : {}), ...(end ? { end } : {}), ...(references.length ? { references } : {}),
        }));
        // Takes that did start are on their way, whatever happened to the next one.
      } finally { if (items.length) onMade(items, extending ?? tiles.at(-1)?.id); }
      setPrompt(''); setStart(null); setEnd(null); setExtending(null);
    } catch (e) { ctx.toast(errText(e), 'error'); } finally { setBusy(false); }
  };
  const place = (path: string, slot = picking) => {
    if (slot === 'start') { setStart(path); setExtending(null); }
    else if (slot === 'end') setEnd(path);
    else if (slot === 'reference') setReferences((list) => list.includes(path) ? list : [...list, path].slice(0, 6));
    picker.current?.close();
  };
  const bring = async (file: File) => {
    try {
      const ext = /\.(png|jpe?g|webp)$/i.exec(file.name)?.[0].toLowerCase();
      if (!ext) throw new Error('Choose a PNG, JPEG or WebP picture.');
      place(await desk.creativeSaveFile!(root, 'attachments', `picture-${Date.now()}${ext}`, new Uint8Array(await file.arrayBuffer())));
    } catch (e) { ctx.toast(errText(e), 'error'); }
  };
  const choices = media.filter((m) => m.kind === 'image' && PICTURE.test(m.path));
  useImperativeHandle(handle, () => ({
    extend: (clip) => void extend(clip),
    retry: (job, clip) => void (job.motion ? record(job.motion, clip) : job.kind === 'image' ? redraw(clip) : film([clip])),
  }));

  return (
    <div className="sd" data-testid="shot-desk">
      {stills.length ? <FilmBar stills={stills} waiting={drawing} models={models} keys={keys} model={filmer} busy={busy} onModel={setModel} onMake={() => void film(stills)} /> : null}

      {motion ? (
        <MotionCard key={motion.id} recipe={motion.recipe} changed={!moved?.motion || !sameMotion(motion.recipe, moved.motion)} busy={busy || working(motion.id)} {...(moved ? { n: tiles.findIndex((t) => t.id === moved.id) + 1 } : {})}
          onChange={(recipe) => onDraft(motion.id, recipe)} onSave={() => void record(motion.recipe, moved)} onClose={fresh} />
      ) : card ? (
        <ShotCard key={`${card.id} ${card.path}`} n={tiles.findIndex((t) => t.id === card.id) + 1} plan={card.plan!} made={card.kind === 'video'} busy={busy || working(card.id)} model={filmer}
          onPlan={(change) => onPlan(card.id, change)} onRedraw={() => void redraw(card)} onMake={() => void film([card])} onPicture={() => onPicture(card.id)} onClose={fresh} />
      ) : <div className="sd-box">
        <div className="sd-pics">
          <div className="sd-mode" role="group" aria-label="What to make">
            <button type="button" aria-pressed={mode === 'shot'} onClick={() => setMode('shot')}>One shot</button>
            <button type="button" aria-pressed={whole} onClick={() => { setMode('film'); setStart(null); setEnd(null); setExtending(null); box.current?.focus(); }} data-testid="whole-film">Whole film</button>
            <button type="button" aria-pressed={moves} title="Moving words, shapes and patterns, drawn on this Mac" onClick={() => { setMode('motion'); setExtending(null); box.current?.focus(); }} data-testid="motion-mode">Motion</button>
            <button type="button" aria-pressed={change} title="Say what to change: cut, slow down, add a title" onClick={() => { setMode('change'); setExtending(null); box.current?.focus(); }} data-testid="change-mode">Change the film</button>
          </div>
          {whole || moves || change ? null : <><Pic root={root} label={extending ? 'Continues from here' : 'Start picture'} path={start} why={noStart} onPick={() => setPicking('start')} onClear={() => { setStart(null); setExtending(null); }} />
          <Pic root={root} label="End picture" path={end} why={noEnd} onPick={() => setPicking('end')} onClear={() => setEnd(null)} /></>}
          {moves || change ? null : references.map((r) => <Pic key={r} root={root} label="Reference" path={r} why="" onPick={() => undefined} onClear={() => setReferences((l) => l.filter((x) => x !== r))} />)}
          {!moves && !change && references.length < 6 ? <Pic root={root} label="References" path={null} why={framed ? 'Remove the start and end pictures to use references' : ''} onPick={() => setPicking('reference')} onClear={() => undefined} /> : null}
        </div>
        <textarea ref={box} rows={2} value={prompt} aria-label={change ? 'What should change?' : whole ? 'What is the film about?' : moves ? 'What should it say or show?' : 'What happens in this shot?'} placeholder={change ? 'What should change? Like: make shot 2 slower and put “Open Monday” at the end.' : whole ? 'What is the film about? You see it as pictures first.' : moves ? 'What should it say or show? Like: our sale ends Friday, bold and loud.' : extending ? 'What happens next?' : 'What happens in this shot?'} data-testid="shot-prompt"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void make(); } }} />
        <div className="sd-opts">
          {change ? <small className="sd-note">{busy ? 'Your signed-in agent is working on it…' : 'Done by your signed-in agent. You can undo it.'}</small> : whole ? (
            <ComposerSelect ariaLabel="Pictures by" title="Pictures by" value={painter}
              options={painters.map((m) => ({ id: m.id, label: m.label, detail: m.provider === 'codex' ? 'No charge per picture' : usable(m, keys) ? 'Paid' : 'Key needed', disabled: !usable(m, keys) }))} onChange={setPainter} />
          ) : moves ? null : <><ComposerSelect ariaLabel="Camera" title="Camera move" value={camera} options={CAMERA_MOVES.map((m) => ({ id: m.id, label: m.id === 'none' ? 'Any camera move' : m.label, short: m.label }))} onChange={(v) => setCamera(v as CameraMove)} />
          <ComposerSelect ariaLabel="Model" title={chosen ? `Model · ${chosen.label}` : 'Model'} value={chosen?.id ?? ''}
            options={models.map((m) => ({ id: m.id, label: m.label, detail: usable(m, keys) ? undefined : 'Key needed' }))}
            onChange={(id) => { const next = models.find((m) => m.id === id); setModel(id); if (!next?.frames) { setStart(null); setExtending(null); } if (next?.frames !== 2) setEnd(null); }} /></>}
          {change ? null : <><ComposerSelect ariaLabel="Shape" title="Shape" value={aspect} options={(moves ? MOTION_ASPECTS : VIDEO_ASPECTS).map((a) => ({ id: a, label: a }))} onChange={setAspect} />
          {whole
            ? <ComposerSelect ariaLabel="Film length" title="Film length" value={String(filmLength)} options={FILM_SECONDS.map((s) => ({ id: String(s), label: `${s}s` }))} onChange={(v) => setFilmLength(Number(v))} />
            : moves ? <ComposerSelect ariaLabel="Length" title="Length" value={String(motionLength)} options={MOTION_SECONDS.map((s) => ({ id: String(s), label: `${s}s` }))} onChange={(v) => setMotionLength(Number(v))} />
            : <ComposerSelect ariaLabel="Length" title="Length" value={String(length)} options={lengths.map((s) => ({ id: String(s), label: `${s}s` }))} onChange={(v) => setSeconds(Number(v))} />}
          {mode === 'shot' ? <ComposerSelect testId="shot-takes" ariaLabel="Takes" title="Takes: versions of this shot to choose from" value={String(takes)} options={[1, 2, 3, 4].map((n) => ({ id: String(n), label: n === 1 ? '1 take' : `${n} takes`, ...(n > 1 && chosen && chosen.provider !== 'codex' ? { detail: `Costs ${n}×` } : {}) }))} onChange={(v) => setTakes(Number(v))} /> : null}</>}
          <button type="button" className="send" aria-label={change ? 'Change the film' : whole ? 'Plan this film' : moves ? 'Make this clip' : 'Make this shot'} title={change ? 'Change the film (Enter)' : whole ? 'Plan this film (Enter)' : moves ? 'Make this clip, no charge (Enter)' : 'Make this shot (Enter)'} disabled={busy || !prompt.trim() || (!chosen && !moves && !change)} onClick={() => void make()} data-testid="shot-make"><Icon name="arrowup" /></button>
        </div>
      </div>}

      <dialog ref={picker} className="sd-picker" aria-label="Choose a picture" onClose={() => setPicking(null)} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }}>
        <div>
          <header>
            <h2>Choose a picture</h2>
            <button type="button" className="btn small" onClick={() => upload.current?.click()}>From this Mac</button>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => picker.current?.close()}><Icon name="x" /></button>
          </header>
          <input ref={upload} type="file" accept="image/png,image/jpeg,image/webp" hidden data-testid="shot-upload" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void bring(f); }} />
          {choices.length ? (
            <ul>{choices.map((m) => (
              <li key={m.path}><button type="button" title={m.path} onClick={() => place(m.path)}>
                <img src={mediaUrl(root, m.path)} alt="" loading="lazy" />
                <span>{m.path.split('/').pop()}</span>
              </button></li>
            ))}</ul>
          ) : <p>This project has no pictures yet.</p>}
        </div>
      </dialog>
    </div>
  );
}

function Pic({ root, label, path, why, onPick, onClear }: { readonly root: string; readonly label: string; readonly path: string | null; readonly why: string; readonly onPick: () => void; readonly onClear: () => void }) {
  if (path) return <span className="sd-pic has"><img src={mediaUrl(root, path)} alt="" /><span>{label}</span><button type="button" aria-label={`Remove ${label.toLowerCase()}`} onClick={onClear}><Icon name="x" /></button></span>;
  return <button type="button" className="sd-pic" disabled={Boolean(why)} title={why || undefined} onClick={onPick}><Icon name="image" /><span>{label}</span></button>;
}
