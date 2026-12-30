/** The video editor's two sides: what can go in the film, and the settings of what is chosen. */
import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { Diamond, Film, Music, SkipBack, SkipForward, Type } from 'lucide-react';
import {
  ARRIVALS, BLENDS, CLIP_MOVES, EASES, FILM_SHAPES, FONTS, LOOKS, LOOPS, SHAPES, TITLE_BLOCKS, TRANSITIONS, clipLen, movedTo, pickTake, placeAt, toggleKey,
  type Clip, type CreativeEdit, type FilmShape, type Layer, type Sound,
} from '../../../shared/film-edit';
import { usable } from './create-models';
import { mediaUrl, type CreateModel, type CreativeMedia, type ProviderKeys } from './desktop';
import { useFilmTime, type FilmPlayer } from './film-player';
import { clock, type Commit } from './timeline';
import { ComposerSelect, Icon } from './ui';

/* ---------------- Controls ---------------- */

function Slide({ label, value, min, max, step = 1, unit = '', rest, onChange }: {
  readonly label: string; readonly value: number; readonly min: number; readonly max: number; readonly step?: number; readonly unit?: string;
  /** Where a double click puts it. */
  readonly rest?: number; readonly onChange: (v: number) => void;
}) {
  const shown = step < 1 ? value.toFixed(step < 0.1 ? 2 : 1) : String(Math.round(value));
  return (
    <label className="ph-slider"><span>{label}<em>{shown}{unit}</em></span>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label} onChange={(e) => onChange(Number(e.target.value))} onDoubleClick={() => { if (rest !== undefined) onChange(rest); }} />
    </label>
  );
}
type Option = { readonly id: string; readonly label: string };
const Pick = ({ label, value, options, onChange }: { readonly label: string; readonly value: string; readonly options: readonly Option[]; readonly onChange: (v: string) => void }) => (
  <label className="fp-pick"><span>{label}</span><select value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>{options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
);
const Toggles = ({ label, items }: { readonly label: string; readonly items: readonly { readonly label: ReactNode; readonly title: string; readonly on: boolean; readonly press: () => void }[] }) => (
  <div className="fp-chips" role="group" aria-label={label}>{items.map((i) => <button key={i.title} type="button" title={i.title} aria-label={i.title} aria-pressed={i.on} onClick={i.press}>{i.label}</button>)}</div>
);
const Color = ({ label, value, onChange }: { readonly label: string; readonly value: string; readonly onChange: (v: string) => void }) => (
  <label className="fp-pick"><span>{label}</span><input type="color" className="mo-color" value={value.slice(0, 7)} aria-label={label} onChange={(e) => onChange(e.target.value)} /></label>
);
const Part = ({ title, extra, children }: { readonly title: string; readonly extra?: ReactNode; readonly children: ReactNode }) => <section className="fp-part"><header><b>{title}</b>{extra}</header>{children}</section>;
const fileName = (path: string | undefined) => path?.split('/').pop() ?? '';

/* ---------------- Left: what can go in ---------------- */

export type DockTab = 'media' | 'titles' | 'sound';
export function Dock({ root, media, recording, captioning, models, keys, accent, onAdd, onOver, onFiles, onRefresh, onRecord, onBlock, onShape, onCaptions, onSound }: {
  readonly root: string; readonly media: readonly CreativeMedia[]; readonly recording: boolean;
  /** What the caption writer is doing, while it is. */
  readonly captioning: string | null;
  readonly models: { readonly song: readonly CreateModel[]; readonly voice: readonly CreateModel[] }; readonly keys: ProviderKeys | null; readonly accent: string;
  readonly onAdd: (m: CreativeMedia) => void; /** Lays it over the film at the playhead. */ readonly onOver: (m: CreativeMedia) => void;
  readonly onFiles: (files: readonly File[]) => void; readonly onRefresh: () => void; readonly onRecord: () => void;
  readonly onBlock: (id: string) => void; readonly onShape: (shape: NonNullable<Layer['shape']>) => void; readonly onCaptions: () => void;
  readonly onSound: (ask: { readonly kind: 'song' | 'voice'; readonly prompt: string; readonly model: string; readonly voice?: string; readonly seconds?: number }) => Promise<boolean>;
}) {
  const [tab, setTab] = useState<DockTab>('media');
  const [kind, setKind] = useState<'all' | CreativeMedia['kind']>('all');
  const upload = useRef<HTMLInputElement>(null);
  const shown = media.filter((m) => (tab === 'sound' ? m.kind === 'audio' : kind === 'all' || m.kind === kind));
  const list = (
    <div className="cr-bin-list">
      {shown.length ? null : <p className="tiny dim cr-bin-none">{tab === 'sound' ? 'No music or voices in this project yet.' : 'Nothing here yet. Drop files on the timeline, or describe a shot.'}</p>}
      {shown.map((m) => (
        <div key={m.path} className="fp-media" draggable onDragStart={(e) => e.dataTransfer.setData('text/islx-media', JSON.stringify(m))}>
          <button type="button" className="cr-media" title={`Add ${m.path}`} onClick={() => onAdd(m)}>
            <span className="cr-thumb">{m.kind === 'image' ? <img src={mediaUrl(root, m.path)} alt="" loading="lazy" /> : m.kind === 'video' ? <video src={`${mediaUrl(root, m.path)}#t=0.5`} preload="metadata" muted /> : <Icon name="music" />}</span>
            <span className="cr-media-name"><b>{fileName(m.path)}</b></span>
          </button>
          {m.kind === 'audio' ? null : <button type="button" className="fp-over" title="Lay over the film at the playhead" onClick={() => onOver(m)}>Over</button>}
        </div>
      ))}
    </div>
  );
  return (
    <aside className="fe-dock" data-testid="film-dock">
      <div className="seg" role="tablist" aria-label="Add to the film">
        {([['media', 'Media', Film], ['titles', 'Titles', Type], ['sound', 'Sound', Music]] as const).map(([id, label, I]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => setTab(id)} data-testid={`dock-${id}`}><I size={12} />{label}</button>)}
      </div>
      {tab === 'media' ? <>
        <div className="fp-row">
          <button type="button" className="btn small" onClick={() => upload.current?.click()}><Icon name="plus" />Add files</button>
          <button type="button" className={`btn small cr-record ${recording ? 'live' : ''}`} onClick={onRecord}><span className="cr-rec-dot" />{recording ? 'Stop' : 'Record screen'}</button>
          <button type="button" className="icon-btn" title="Look for new files" aria-label="Look for new files" onClick={onRefresh}><Icon name="refresh" /></button>
        </div>
        <input ref={upload} type="file" multiple accept="video/*,image/*,audio/*" hidden data-testid="film-upload" onChange={(e) => { const files = [...e.target.files ?? []]; e.target.value = ''; if (files.length) onFiles(files); }} />
        <Toggles label="Show" items={([['all', 'All'], ['video', 'Clips'], ['image', 'Pictures'], ['audio', 'Sound']] as const).map(([id, label]) => ({ label, title: label, on: kind === id, press: () => setKind(id) }))} />
        {list}
      </> : tab === 'titles' ? (
        <div className="fe-scroll">
          <Part title="Titles"><div className="fp-blocks">{TITLE_BLOCKS.map((b) => <button key={b.id} type="button" onClick={() => onBlock(b.id)} data-testid={`title-${b.id}`}><BlockFace id={b.id} accent={accent} /><small>{b.label}</small></button>)}</div></Part>
          <Part title="Shapes"><div className="fp-chips">{SHAPES.map((s) => <button key={s.id} type="button" onClick={() => onShape(s.id)}>{s.label}</button>)}</div></Part>
          <Part title="Captions">
            <p className="tiny dim">Listens to the film and writes what is said, where it is said.</p>
            <button type="button" className="btn small" disabled={captioning !== null} onClick={onCaptions} data-testid="film-captions">{captioning ?? 'Write captions'}</button>
          </Part>
        </div>
      ) : <><SoundMaker models={models} keys={keys} onSound={onSound} />{list}</>}
    </aside>
  );
}

/** Blocks that take a corner of the frame are shown from closer by. */
const CLOSE: Readonly<Record<string, string>> = { lower: '4 58 57 32', caption: '46 60 68 38', badge: '98 -4 64 36' };
/** A small picture of a title block, from its own layers. */
function BlockFace({ id, accent }: { readonly id: string; readonly accent: string }) {
  const layers = TITLE_BLOCKS.find((b) => b.id === id)!.make({ at: 0, seconds: 4, accent, film: 4 });
  return (
    <svg viewBox={CLOSE[id] ?? '0 0 160 90'} aria-hidden="true">
      {layers.map((l, i) => {
        const x = l.x * 160, y = l.y * 90, turn = `rotate(${l.turn} ${x} ${y})`;
        if (l.kind === 'shape') { const w = Math.max(1.5, l.w! * 160), h = Math.max(1.5, l.h! * 90); return <rect key={i} x={x - w / 2} y={y - h / 2} width={w} height={h} rx={l.shape === 'round' ? h * 0.28 : 0} fill={l.color} transform={turn} />; }
        const size = Math.max(5, l.size! * 90), text = l.caps ? l.text!.toUpperCase() : l.text!;
        return <text key={i} x={x} y={y} dominantBaseline="central" textAnchor={l.align === 'left' ? 'start' : 'middle'} fill={l.color} transform={turn}
          style={{ font: `${l.italic ? 'italic ' : ''}${l.bold ? 700 : 400} ${size}px ${FONTS.find((f) => f.id === (l.font ?? 'sans'))!.css}` }} {...(text.length * size * 0.55 > 150 ? { textLength: 148, lengthAdjust: 'spacingAndGlyphs' as const } : {})}>{text}</text>;
      })}
    </svg>
  );
}

function SoundMaker({ models, keys, onSound }: { readonly models: { readonly song: readonly CreateModel[]; readonly voice: readonly CreateModel[] }; readonly keys: ProviderKeys | null; readonly onSound: Parameters<typeof Dock>[0]['onSound'] }) {
  const [kind, setKind] = useState<'song' | 'voice'>('song');
  const [words, setWords] = useState('');
  const [picked, setPicked] = useState('');
  const [voice, setVoice] = useState('');
  const [seconds, setSeconds] = useState('30');
  const [busy, setBusy] = useState(false);
  const list = models[kind], model = list.find((m) => m.id === picked) ?? list.find((m) => usable(m, keys)) ?? list[0];
  const make = async () => {
    if (!model || !words.trim()) return;
    setBusy(true);
    const said = model.voices?.includes(voice) ? voice : model.voices?.[0];
    if (await onSound({ kind, prompt: words.trim(), model: model.id, ...(kind === 'song' ? { seconds: Number(seconds) } : said ? { voice: said } : {}) })) setWords('');
    setBusy(false);
  };
  return (
    <div className="fp-maker">
      <Toggles label="What to make" items={[{ label: 'Music', title: 'Music', on: kind === 'song', press: () => setKind('song') }, { label: 'Voice-over', title: 'Voice-over', on: kind === 'voice', press: () => setKind('voice') }]} />
      <textarea rows={3} value={words} aria-label={kind === 'song' ? 'What should the music be like?' : 'What should the voice say?'} placeholder={kind === 'song' ? 'Calm piano, slow and warm' : 'What should the voice say?'} onChange={(e) => setWords(e.target.value)} data-testid="sound-prompt" />
      <div className="fp-row">
        <ComposerSelect ariaLabel="Made by" title="Made by" value={model?.id ?? ''} options={list.map((m) => ({ id: m.id, label: m.label, detail: usable(m, keys) ? undefined : 'Key needed', disabled: !usable(m, keys) }))} onChange={setPicked} />
        {kind === 'song' ? <ComposerSelect ariaLabel="Length" title="Length" value={seconds} options={['15', '30', '60', '120'].map((s) => ({ id: s, label: `${s}s` }))} onChange={setSeconds} />
          : model?.voices?.length ? <ComposerSelect ariaLabel="Voice" title="Voice" value={model.voices.includes(voice) ? voice : model.voices[0]!} options={model.voices.map((v) => ({ id: v, label: v.replace(/:MAI-Voice-[\d.]+$/, '') }))} onChange={setVoice} /> : null}
        <button type="button" className="btn small primary" disabled={busy || !words.trim() || !model || !usable(model, keys)} onClick={() => void make()} data-testid="sound-make">Make</button>
      </div>
    </div>
  );
}

/* ---------------- Right: settings ---------------- */

export type ClipTab = 'clip' | 'look' | 'turn';
export function Inspector({ root, edit, shape, player, selected, tab, words, commit, onTab, onDetach, onToast }: {
  readonly root: string; readonly edit: CreativeEdit; /** The film's shape, its own or its first clip's. */ readonly shape: FilmShape; readonly player: FilmPlayer; readonly selected: string | null;
  readonly tab: ClipTab; readonly onTab: (t: ClipTab) => void; readonly words: RefObject<HTMLTextAreaElement | null>; readonly commit: Commit;
  readonly onDetach: (clip: Clip) => void; readonly onToast: (text: string) => void;
}) {
  const clip = edit.clips.find((c) => c.id === selected), layer = edit.layers.find((l) => l.id === selected), sound = edit.sounds.find((s) => s.id === selected);
  return (
    <aside className="fe-side" data-testid="film-inspector">
      {clip ? <ClipPanel {...{ root, edit, clip, tab, onTab, commit, onDetach, onToast }} /> : layer ? <LayerPanel key={layer.id} {...{ edit, layer, player, words, commit }} /> : sound ? <SoundPanel {...{ sound, commit }} /> : (
        <div className="fe-scroll">
          <Part title="Film">
            <Toggles label="Shape" items={(Object.keys(FILM_SHAPES) as FilmShape[]).map((s) => ({ label: s, title: s, on: shape === s, press: () => commit((e) => ({ ...e, shape: s })) }))} />
            <Color label="Background" value={edit.background ?? '#000000'} onChange={(background) => commit((e) => ({ ...e, background }), 'film.background')} />
          </Part>
          <p className="tiny dim">Choose a clip, title or sound to change it. Drag titles right on the picture.</p>
        </div>
      )}
    </aside>
  );
}

const SPEEDS = [0.5, 1, 1.5, 2, 4];
function ClipPanel({ root, edit, clip, tab, onTab, commit, onDetach, onToast }: Pick<Parameters<typeof Inspector>[0], 'root' | 'edit' | 'tab' | 'onTab' | 'commit' | 'onDetach' | 'onToast'> & { readonly clip: Clip }) {
  const n = edit.clips.indexOf(clip);
  const set = (to: Partial<Clip>, key?: string) => commit((e) => ({ ...e, clips: e.clips.map((c) => (c.id === clip.id ? { ...c, ...to } : c)) }), key && `${clip.id}.${key}`);
  const adjust = (name: keyof NonNullable<Clip['adjust']>, v: number) => set({ adjust: { ...clip.adjust, [name]: v } }, name);
  const everywhere = (to: Partial<Clip>, what: string) => { commit((e) => ({ ...e, clips: e.clips.map((c) => ({ ...c, ...to })) })); onToast(`${what} is on every clip now.`); };
  return <>
    <div className="seg" role="tablist" aria-label="Clip settings">{([['clip', 'Clip'], ['look', 'Look'], ['turn', 'Transition']] as const).map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id} className={tab === id ? 'active' : ''} onClick={() => onTab(id)} data-testid={`clip-${id}`}>{label}</button>)}</div>
    <div className="fe-scroll">
      {tab === 'clip' ? <>
        {(clip.takes?.length ?? 0) > 1 ? <Part title="Takes"><div className="fp-takes">{clip.takes!.map((t, i) => <button key={t.path} type="button" aria-pressed={t.path === clip.path} aria-label={`Take ${i + 1}`} onClick={() => commit((e) => pickTake(e, clip.id, t.path))} data-testid="clip-take">{t.kind === 'image' ? <img src={mediaUrl(root, t.path)} alt="" /> : <video src={`${mediaUrl(root, t.path)}#t=0.5`} muted preload="metadata" />}<small>{i + 1}</small></button>)}</div></Part> : null}
        <Part title={`Shot ${n + 1}`} extra={<span className="tiny dim">{clock(clipLen(clip))}</span>}>
          {clip.kind === 'video' ? <>
            <Toggles label="Speed" items={SPEEDS.map((s) => ({ label: `${s}×`, title: `${s}× speed`, on: (clip.speed ?? 1) === s, press: () => set({ speed: s }) }))} />
            <Slide label="Speed" value={clip.speed ?? 1} min={0.25} max={4} step={0.05} unit="×" rest={1} onChange={(speed) => set({ speed }, 'speed')} />
            <Slide label="Volume" value={clip.muted ? 0 : Math.round((clip.volume ?? 1) * 100)} min={0} max={200} unit="%" rest={100} onChange={(v) => set({ volume: v / 100, muted: undefined }, 'volume')} />
            <div className="fp-row"><button type="button" className="btn small" aria-pressed={Boolean(clip.muted)} onClick={() => set({ muted: clip.muted ? undefined : true })}>{clip.muted ? 'Unmute' : 'Mute'}</button>
              <button type="button" className="btn small" disabled={(clip.speed ?? 1) !== 1 || Boolean(clip.muted)} title={(clip.speed ?? 1) !== 1 ? 'Works at normal speed' : 'Puts this clip’s sound on its own track'} onClick={() => onDetach(clip)}>Detach sound</button></div>
          </> : <Slide label="Length" value={clip.end - clip.start} min={0.5} max={20} step={0.1} unit="s" rest={3} onChange={(v) => set({ end: clip.start + v }, 'end')} />}
        </Part>
        <Part title="Framing">
          <Toggles label="Fit" items={[{ label: 'Whole picture', title: 'Whole picture', on: clip.fit !== 'fill', press: () => set({ fit: undefined }) }, { label: 'Fill the frame', title: 'Fill the frame', on: clip.fit === 'fill', press: () => set({ fit: 'fill' }) }, { label: 'Flip', title: 'Flip', on: Boolean(clip.flip), press: () => set({ flip: clip.flip ? undefined : true }) }]} />
          <Slide label="Zoom" value={clip.zoom ?? 1} min={1} max={5} step={0.05} unit="×" rest={1} onChange={(zoom) => set({ zoom }, 'zoom')} />
          <Slide label="Left or right" value={(clip.x ?? 0) * 100} min={-100} max={100} rest={0} onChange={(v) => set({ x: v / 100 }, 'x')} />
          <Slide label="Up or down" value={(clip.y ?? 0) * 100} min={-100} max={100} rest={0} onChange={(v) => set({ y: v / 100 }, 'y')} />
          <Pick label="Slow move" value={clip.move ?? 'none'} options={CLIP_MOVES} onChange={(move) => set({ move: move as Clip['move'] })} />
        </Part>
      </> : tab === 'look' ? <>
        <Part title="Look" extra={<button type="button" className="v4-link" onClick={() => set({ filter: 'none', adjust: undefined })}>Reset</button>}>
          <div className="cr-filter-grid">{LOOKS.map((f) => <button key={f.id} type="button" className={`cr-filter-card ${(clip.filter ?? 'none') === f.id ? 'active' : ''}`} aria-pressed={(clip.filter ?? 'none') === f.id} onClick={() => set({ filter: f.id })}><span className="cr-filter-swatch" style={{ background: f.swatch }} /><small>{f.label}</small></button>)}</div>
        </Part>
        <Part title="Adjust">
          {([['brightness', 'Brightness', 50, 150, 100], ['contrast', 'Contrast', 50, 150, 100], ['saturate', 'Color', 0, 200, 100], ['warmth', 'Warmth', 0, 60, 0], ['blur', 'Blur', 0, 30, 0], ['vignette', 'Dark edges', 0, 100, 0]] as const).map(([k, label, min, max, rest]) => <Slide key={k} label={label} value={clip.adjust?.[k] ?? rest} min={min} max={max} rest={rest} onChange={(v) => adjust(k, v)} />)}
          {edit.clips.length > 1 ? <button type="button" className="btn small" onClick={() => everywhere({ filter: clip.filter, adjust: clip.adjust }, 'This look')}>Use on every clip</button> : null}
        </Part>
      </> : (
        <Part title={n ? `Into shot ${n + 1}` : 'Transition'}>
          {n ? <>
            <div className="cr-trans-grid">{TRANSITIONS.map((t) => <button key={t.id} type="button" className={`cr-trans-card ${(clip.transition ?? 'none') === t.id ? 'active' : ''}`} aria-pressed={(clip.transition ?? 'none') === t.id} onClick={() => set({ transition: t.id })} data-testid={`turn-${t.id}`}><b>{t.label}</b><small>{t.hint}</small></button>)}</div>
            {(clip.transition ?? 'none') !== 'none' ? <Slide label="Length" value={clip.transitionDuration ?? 0.5} min={0.1} max={3} step={0.1} unit="s" rest={0.5} onChange={(v) => set({ transitionDuration: v }, 'transitionDuration')} /> : null}
            {edit.clips.length > 2 ? <button type="button" className="btn small" onClick={() => everywhere({ transition: clip.transition, transitionDuration: clip.transitionDuration }, 'This transition')}>Use between all clips</button> : null}
          </> : <p className="tiny dim">The first shot has nothing before it. Choose a later one.</p>}
        </Part>
      )}
    </div>
  </>;
}

function LayerPanel({ edit, layer: l, player, words, commit }: { readonly edit: CreativeEdit; readonly layer: Layer; readonly player: FilmPlayer; readonly words: RefObject<HTMLTextAreaElement | null>; readonly commit: Commit }) {
  const t = useFilmTime(player) - l.at;
  const change = (fn: (l: Layer) => Layer, key?: string) => commit((e) => ({ ...e, layers: e.layers.map((x) => (x.id === l.id ? fn(x) : x)) }), key && `${l.id}.${key}`);
  const set = (to: Partial<Layer>, key?: string) => change((x) => ({ ...x, ...to }), key);
  const place = placeAt(l, t), keys = l.keys ?? [], here = keys.find((k) => Math.abs(k.at - t) < 0.05);
  const put = (name: 'x' | 'y' | 'scale' | 'turn' | 'opacity', v: number) => change((x) => movedTo(x, player.time - x.at, { [name]: v }), name);
  const go = (at: number | undefined) => { if (at !== undefined) { player.pause(); player.seek(l.at + at); } };
  const arrivals = ARRIVALS.filter((a) => l.kind === 'text' || !('words' in a));
  const captions = l.caption ? edit.layers.filter((x) => x.caption).length : 0;
  return (
    <div className="fe-scroll">
      {l.kind === 'text' ? (
        <Part title={l.caption ? 'Caption' : 'Words'}>
          <textarea ref={words} rows={2} value={l.text ?? ''} aria-label="Words" onChange={(e) => set({ text: e.target.value }, 'text')} data-testid="layer-words" />
          <Pick label="Font" value={l.font ?? 'sans'} options={FONTS} onChange={(font) => set({ font: font as Layer['font'] })} />
          <Slide label="Size" value={Math.round((l.size ?? 0.1) * 100)} min={2} max={50} rest={10} onChange={(v) => set({ size: v / 100 }, 'size')} />
          <Toggles label="Style" items={[
            { label: <b>B</b>, title: 'Bold', on: Boolean(l.bold), press: () => set({ bold: l.bold ? undefined : true }) }, { label: <i>I</i>, title: 'Italic', on: Boolean(l.italic), press: () => set({ italic: l.italic ? undefined : true }) },
            { label: 'AA', title: 'All capitals', on: Boolean(l.caps), press: () => set({ caps: l.caps ? undefined : true }) }, { label: 'Shadow', title: 'Shadow', on: Boolean(l.shadow), press: () => set({ shadow: l.shadow ? undefined : true }) },
            { label: 'Outline', title: 'Outline', on: Boolean(l.outline), press: () => set({ outline: l.outline ? undefined : true }) }, { label: 'Box', title: 'Box behind the words', on: Boolean(l.backing), press: () => set({ backing: l.backing ? undefined : '#000000b3' }) },
          ]} />
          <Toggles label="Line up" items={(['left', 'center', 'right'] as const).map((a) => ({ label: a[0]!.toUpperCase() + a.slice(1), title: `Line up ${a}`, on: (l.align ?? 'center') === a, press: () => set({ align: a === 'center' ? undefined : a }) }))} />
          <Color label="Color" value={l.color ?? '#ffffff'} onChange={(color) => set({ color }, 'color')} />
          {l.backing ? <Color label="Box color" value={l.backing} onChange={(c) => set({ backing: `${c}${l.backing!.slice(7)}` }, 'backing')} /> : null}
          {captions > 1 ? <button type="button" className="btn small" onClick={() => { const { font, size, bold, italic, caps, shadow, outline, backing, color, align, x, y, in: come, out } = l; commit((e) => ({ ...e, layers: e.layers.map((o) => (o.caption ? { ...o, font, size, bold, italic, caps, shadow, outline, backing, color, align, x, y, in: come, out } : o)) })); }}>Style all {captions} captions like this</button> : null}
        </Part>
      ) : l.kind === 'shape' ? (
        <Part title="Shape">
          <Pick label="Kind" value={l.shape ?? 'box'} options={SHAPES} onChange={(shape) => set({ shape: shape as Layer['shape'] })} />
          <Color label="Color" value={l.color ?? '#ffffff'} onChange={(color) => set({ color }, 'color')} />
          {l.shape === 'box' || l.shape === 'round' ? <Slide label="Round corners" value={Math.round((l.round ?? (l.shape === 'round' ? 0.28 : 0)) * 200)} min={0} max={100} rest={0} onChange={(v) => set({ round: v / 200 }, 'round')} /> : null}
        </Part>
      ) : (
        <Part title={l.kind === 'video' ? 'Video over the film' : 'Picture over the film'}>
          <Slide label="Round corners" value={Math.round((l.round ?? 0) * 200)} min={0} max={100} rest={0} onChange={(v) => set({ round: v / 200 }, 'round')} />
          {l.kind === 'video' ? <Slide label="Volume" value={Math.round((l.volume ?? 0) * 100)} min={0} max={200} unit="%" rest={0} onChange={(v) => set({ volume: v / 100 }, 'volume')} /> : null}
        </Part>
      )}
      <Part title="Movement">
        <Pick label="Comes in" value={l.in ?? 'none'} options={arrivals} onChange={(v) => set({ in: v as Layer['in'] })} />
        {(l.in ?? 'none') !== 'none' ? <Slide label="Takes" value={l.inFor ?? 0.6} min={0.1} max={5} step={0.1} unit="s" rest={0.6} onChange={(v) => set({ inFor: v }, 'inFor')} /> : null}
        <Pick label="Goes out" value={l.out ?? 'none'} options={arrivals} onChange={(v) => set({ out: v as Layer['out'] })} />
        {(l.out ?? 'none') !== 'none' ? <Slide label="Takes" value={l.outFor ?? 0.5} min={0.1} max={5} step={0.1} unit="s" rest={0.5} onChange={(v) => set({ outFor: v }, 'outFor')} /> : null}
        <Pick label="Meanwhile" value={l.loop ?? 'none'} options={LOOPS} onChange={(v) => set({ loop: v as Layer['loop'] })} />
      </Part>
      <Part title="Place" extra={<span className="fp-keys">
        <button type="button" className="icon-btn" aria-label="Keyframe before" title="Keyframe before" disabled={!keys.some((k) => k.at < t - 0.05)} onClick={() => go(keys.findLast((k) => k.at < t - 0.05)?.at)}><SkipBack size={12} /></button>
        <button type="button" className="icon-btn" aria-pressed={Boolean(here)} aria-label="Keyframe" title={here ? 'Remove this keyframe' : 'Keyframe here: move the playhead, move the layer, and it travels between them'} disabled={t < 0 || t > l.seconds} onClick={() => change((x) => toggleKey(x, player.time - x.at))} data-testid="layer-key"><Diamond size={12} fill={here ? 'currentColor' : 'none'} /></button>
        <button type="button" className="icon-btn" aria-label="Keyframe after" title="Keyframe after" disabled={!keys.some((k) => k.at > t + 0.05)} onClick={() => go(keys.find((k) => k.at > t + 0.05)?.at)}><SkipForward size={12} /></button>
      </span>}>
        <Slide label="Across" value={place.x * 100} min={-20} max={120} rest={50} unit="%" onChange={(v) => put('x', v / 100)} />
        <Slide label="Down" value={place.y * 100} min={-20} max={120} rest={50} unit="%" onChange={(v) => put('y', v / 100)} />
        <Slide label="Size" value={place.scale * 100} min={5} max={400} rest={100} unit="%" onChange={(v) => put('scale', v / 100)} />
        <Slide label="Turn" value={place.turn} min={-180} max={180} rest={0} unit="°" onChange={(v) => put('turn', v)} />
        <Slide label="Solid" value={place.opacity * 100} min={0} max={100} rest={100} unit="%" onChange={(v) => put('opacity', v / 100)} />
        {here && here !== keys.at(-1) ? <Pick label="To the next" value={here.ease ?? 'smooth'} options={EASES} onChange={(ease) => set({ keys: keys.map((k) => (k === here ? { ...k, ease: ease as typeof k.ease } : k)) })} /> : null}
        <Pick label="Mix" value={l.blend ?? 'normal'} options={BLENDS} onChange={(v) => set({ blend: v as Layer['blend'] })} />
      </Part>
    </div>
  );
}

function SoundPanel({ sound: s, commit }: { readonly sound: Sound; readonly commit: Commit }) {
  const set = (to: Partial<Sound>, key?: string) => commit((e) => ({ ...e, sounds: e.sounds.map((x) => (x.id === s.id ? { ...x, ...to } : x)) }), key && `${s.id}.${key}`);
  const long = s.end - s.start;
  return (
    <div className="fe-scroll">
      <Part title="Sound" extra={<span className="tiny dim">{clock(long)}</span>}>
        <p className="tiny dim fp-file">{fileName(s.path)}</p>
        <Slide label="Volume" value={s.muted ? 0 : Math.round(s.volume * 100)} min={0} max={200} unit="%" rest={100} onChange={(v) => set({ volume: v / 100, muted: undefined }, 'volume')} />
        <Slide label="Fade in" value={s.fadeIn ?? 0} min={0} max={Math.max(1, Math.min(10, long))} step={0.1} unit="s" rest={0} onChange={(v) => set({ fadeIn: v || undefined }, 'fadeIn')} />
        <Slide label="Fade out" value={s.fadeOut ?? 0} min={0} max={Math.max(1, Math.min(10, long))} step={0.1} unit="s" rest={0} onChange={(v) => set({ fadeOut: v || undefined }, 'fadeOut')} />
        <Toggles label="Sound" items={[{ label: 'Repeat to the end', title: 'Repeat to the end', on: Boolean(s.loop), press: () => set({ loop: s.loop ? undefined : true }) }, { label: 'Mute', title: 'Mute', on: Boolean(s.muted), press: () => set({ muted: s.muted ? undefined : true }) }]} />
      </Part>
    </div>
  );
}
