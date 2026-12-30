/**
 * Creative mode: the video editor and a Landing Director that work on the open project.
 *
 * Video: shots are described and made, or brought in, and cut on a timeline with layers of words, shapes, pictures and
 * videos over them and sounds under them (shared/film-edit.ts). Edits autosave to `.islx/creative/edit.json` and render to `.islx/creative/exports/`.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Maximize, Repeat, SkipBack } from 'lucide-react';
import {
  EMPTY_EDIT, TITLE_BLOCKS, applyChanges, clipAt, clipBegins, clipLen, filmLength, follow, freeRow, landSound, readEdit, splitAt, tidy, trimAt, type Clip, type CreativeEdit, type FilmShape, type Layer,
} from '../../../shared/film-edit';
import { islxDesktop, mediaUrl, type CreateItem, type CreateModel, type CreativeBrief, type CreativeMedia, type ProviderKeys } from './desktop';
import { errText, type V4Ctx } from './model';
import { writeCaptions } from './film-captions';
import { Dock, Inspector, type ClipTab } from './film-panels';
import { FilmPlayer, contactSheet, exportFormat, frameSize, renderFilm, savePicture, shapeOfFile, useFilmPlaying, useFilmTime } from './film-player';
import { Stage } from './film-stage';
import { GenVeil } from './generating';
import { dismissShot, expandFilm, landShot, matchFor, shotStrip } from './scenes';
import { ShotDesk, type DeskHandle } from './shots';
import { MotionView, lessMotion, sameMotion } from './motion';
import { readMotion, type MotionRecipe } from '../../../shared/motion';
import { Timeline, clock, newId } from './timeline';
import { Icon } from './ui';
import './film.css';

type LandingBrief = NonNullable<CreativeEdit['landing']>;
const IMAGE_SECONDS = 3;
const TONES = ['Confident', 'Friendly', 'Technical', 'Premium', 'Playful'] as const;

// MediaRecorder WebMs can have no duration header. Seeking beyond the last
// cluster makes Chromium read the actual end instead of guessing five seconds.
function mediaLength(src: string, kind: 'video' | 'audio'): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement(kind);
    const finish = (duration?: number) => {
      clearTimeout(timer);
      video.onloadedmetadata = video.ondurationchange = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      if (duration) resolve(duration);
      else reject(new Error('Could not read how long this file is. Check the file and try again.'));
    };
    const timer = setTimeout(() => finish(), 15000);
    video.preload = 'metadata';
    video.onerror = () => finish();
    const ready = () => {
      if (Number.isFinite(video.duration) && video.duration > 0) finish(video.duration);
    };
    video.onloadedmetadata = () => {
      if (video.duration === Infinity) {
        video.ondurationchange = ready;
        video.currentTime = 1e7;
      } else ready();
    };
    video.src = src;
  });
}

export function CreativeSurface({ ctx, only, initialVideo, initialMotion }: { readonly ctx: V4Ctx; readonly only?: 'video'; readonly initialVideo?: string; /** A motion clip to start from. */ readonly initialMotion?: MotionRecipe }) {
  const desk = islxDesktop();
  const root = ctx.snap.project.repoPath && ctx.snap.project.repoPath !== '.' ? ctx.snap.project.repoPath : null;
  const [tab, setTab] = useState<'video' | 'landing'>('video');
  const [edit, setEdit] = useState<CreativeEdit>(EMPTY_EDIT);
  const [loadedRoot, setLoadedRoot] = useState<string | null>(null);
  const saved = useRef<CreativeEdit>(EMPTY_EDIT);
  const toast = useRef(ctx.toast);
  toast.current = ctx.toast;

  useEffect(() => {
    let current = true;
    setLoadedRoot(null);
    if (!root) return;
    const apply = (value: CreativeEdit) => {
      if (!current) return;
      saved.current = value;
      setEdit(value);
      setLoadedRoot(root);
    };
    if (desk?.creativeLoadEdit) {
      void desk.creativeLoadEdit(root).then(raw => apply(readEdit(raw)), () => apply(EMPTY_EDIT));
    } else apply(EMPTY_EDIT);
    return () => { current = false; };
  }, [root, desk]);

  // Save actual changes only. Flush pending edits when leaving the editor,
  // and never write the previous project's timeline to a newly opened root.
  const pendingSave = useRef<(() => void) | null>(null);
  useEffect(() => {
    pendingSave.current = null;
    if (!root || loadedRoot !== root || !desk?.creativeSaveEdit || edit === saved.current) return;
    const save = () => {
      pendingSave.current = null;
      saved.current = edit;
      void desk.creativeSaveEdit!(root, edit).catch(e => toast.current(`Edit not saved: ${errText(e)}`, 'error'));
    };
    pendingSave.current = save;
    // A shot being made may cost money: it is written down before anything can close the page.
    const timer = setTimeout(save, edit.making === saved.current.making ? 600 : 0);
    return () => clearTimeout(timer);
  }, [edit, loadedRoot, root, desk]);
  useEffect(() => () => { pendingSave.current?.(); }, [root]);

  if (!desk?.creativeMedia) {
    return <div className="cr-empty"><Icon name="image" /><b>Creative runs in the SkimpCode desktop app</b><span>It reads and writes the open project's files.</span></div>;
  }
  if (!root) {
    return <div className="cr-empty"><Icon name="folder" /><b>Open a project to start</b><span>Creative works on the project's media and writes into its repository.</span></div>;
  }
  if (loadedRoot !== root) return <div className="cr-empty" role="status">Loading edit…</div>;
  return (
    <section className="cr">
      {only ? null : <header className="cr-head">
        <div className="seg" role="tablist" aria-label="Creative tool">
          <button type="button" role="tab" aria-selected={tab === 'video'} className={tab === 'video' ? 'active' : ''} onClick={() => setTab('video')}>Video</button>
          <button type="button" role="tab" aria-selected={tab === 'landing'} className={tab === 'landing' ? 'active' : ''} onClick={() => setTab('landing')}>Landing page</button>
        </div>
        <span className="tiny dim mono">.islx/creative/edit.json</span>
      </header>}
      {tab === 'video' || only
        ? <VideoEditor key={root} initialVideo={initialVideo} initialMotion={initialMotion} ctx={ctx} root={root} edit={edit} setEdit={setEdit} />
        : <LandingDirector ctx={ctx} root={root} brief={edit.landing} setBrief={(landing) => setEdit((e) => ({ ...e, landing }))} />}
    </section>
  );
}

/* ---------------- Video editor ---------------- */

const SIZES = [{ id: '720', label: '720p' }, { id: '1080', label: '1080p' }, { id: '2160', label: '4K' }] as const;
const MEDIA_FILE = /\.(mp4|mov|webm|m4v|png|jpe?g|gif|webp|svg|avif|mp3|wav|m4a|ogg|aac)$/i;

function Timecode({ player, edit }: { readonly player: FilmPlayer; readonly edit: CreativeEdit }) {
  return <span className="mono tiny cr-timecode" data-testid="film-time">{clock(useFilmTime(player))} <em>/ {clock(filmLength(edit))}</em></span>;
}

function VideoEditor({ ctx, root, edit, setEdit, initialVideo, initialMotion }: {
  readonly initialVideo?: string; readonly initialMotion?: MotionRecipe;
  readonly ctx: V4Ctx; readonly root: string; readonly edit: CreativeEdit; readonly setEdit: (f: (e: CreativeEdit) => CreativeEdit) => void;
}) {
  const desk = islxDesktop()!;
  const [media, setMedia] = useState<CreativeMedia[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<ClipTab>('clip');
  const [jobs, setJobs] = useState<Readonly<Record<string, CreateItem>>>({});
  /** The motion clip whose card is open: one in the film by its id, or a new one. */
  const [motion, setMotion] = useState<string | null>(initialMotion ? 'new' : null);
  /** Changes to motion clips that are not in the film yet, by clip. */
  const [drafts, setDrafts] = useState<Readonly<Record<string, MotionRecipe>>>(initialMotion ? { new: initialMotion } : {});
  const [live, setLive] = useState(() => !lessMotion());
  const [recording, setRecording] = useState<MediaRecorder | null>(null);
  const [exporting, setExporting] = useState<{ readonly at: number; readonly stop: AbortController } | null>(null);
  const [short, setShort] = useState(() => localStorage.getItem('islx.film.size') ?? '1080');
  const [linked, setLinked] = useState(true);
  const [repeat, setRepeat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [captioning, setCaptioning] = useState<string | null>(null);
  /** What the agent said it did. */
  const [said, setSaid] = useState<string | null>(null);
  const [sounds, setSounds] = useState<{ readonly song: readonly CreateModel[]; readonly voice: readonly CreateModel[] }>({ song: [], voice: [] });
  const [keys, setKeys] = useState<ProviderKeys | null>(null);
  const box = useRef<HTMLDivElement>(null), words = useRef<HTMLTextAreaElement>(null), shotDesk = useRef<DeskHandle>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const [player] = useState(() => new FilmPlayer(root));
  useEffect(() => { player.load(edit); }, [player, edit]);
  useEffect(() => () => player.close(), [player]);
  const playing = useFilmPlaying(player);
  useEffect(() => player.hold(selected), [player, selected]);

  /* Changes. `now` is the newest edit, also between two changes made before the page has drawn. */
  const now = useRef(edit);
  now.current = edit;
  const history = useRef<{ past: CreativeEdit[]; future: CreativeEdit[]; key?: string }>({ past: [], future: [] });
  const put = useCallback((next: CreativeEdit) => { now.current = next; setEdit(() => next); }, [setEdit]);
  /** For what is not a step back: shots being made, lengths found out. */
  const quiet = useCallback((fn: (e: CreativeEdit) => CreativeEdit) => put(fn(now.current)), [put]);
  /** `loose`: layers and sounds stay where the change puts them. */
  const commit = useCallback((fn: (e: CreativeEdit) => CreativeEdit, key?: string, loose = !linked) => {
    const h = history.current, before = now.current, same = key !== undefined && h.key === key;
    let next = fn(before);
    if (next === before) return;
    // A drag is many small changes. Layers follow from where they were when it began, so none drifts from its clip.
    const from = same ? h.past.at(-1)! : before;
    if (!loose && next.clips !== before.clips) next = follow(from, same ? { ...next, layers: from.layers, sounds: from.sounds } : next);
    if (!same) h.past = [...h.past.slice(-79), before];
    h.future = []; h.key = key;
    put(next);
  }, [put, linked]);
  const step = useCallback((from: 'past' | 'future', to: 'past' | 'future') => {
    const h = history.current, next = h[from].pop();
    if (!next) return;
    h[to].push(now.current); h.key = undefined;
    // Undo is for the cut. A shot being made is not undone, and one that landed is not made twice.
    put({ ...next, making: now.current.making });
  }, [put]);
  const undo = useCallback(() => step('past', 'future'), [step]), redo = useCallback(() => step('future', 'past'), [step]);

  const refresh = useCallback(() => { void desk.creativeMedia!(root).then(setMedia, (e) => ctx.toast(errText(e))); }, [desk, root, ctx]);
  useEffect(refresh, [refresh]);
  useEffect(() => { void Promise.all([desk.createModels?.(), desk.providerKeys?.()]).then(([m, k]) => { if (m) setSounds({ song: m.song ?? [], voice: m.voice ?? [] }); setKeys(k ?? null); }, () => undefined); }, [desk]);

  const { clips } = edit;
  const [found, setFound] = useState<FilmShape>('16:9');
  const first = clips[0];
  useEffect(() => { let here = true; void shapeOfFile(root, first).then((s) => { if (here) setFound(s); }); return () => { here = false; }; }, [root, first?.path]);
  const shape = edit.shape ?? found, size = frameSize(shape, 720);
  const recipe = motion ? drafts[motion] ?? clips.find((c) => c.id === motion)?.motion : undefined, saved = clips.find((c) => c.id === motion)?.motion;
  /** A motion clip that is being changed plays by itself over the film until it is put in. */
  const moving = recipe && (!saved || !sameMotion(recipe, saved)) ? recipe : undefined;

  const select = (id: string | null, seek?: number) => {
    setSelected(id);
    setMotion(clips.find((c) => c.id === id)?.motion ? id : null);
    if (seek !== undefined) { player.pause(); player.seek(seek); }
  };

  /* Putting things in. */
  const clipOf = async (path: string, kind: Clip['kind']): Promise<Clip> => {
    // A motion clip can be changed wherever it was added from.
    const own = kind === 'video' ? readMotion((await desk.createBoard?.(root).catch((): CreateItem[] => []))?.find((i) => i.path === path)?.motion) : null;
    const length = kind === 'video' ? tidy(await mediaLength(mediaUrl(root, path), 'video')) : IMAGE_SECONDS;
    return { id: newId(), path, kind, start: 0, end: length, ...(kind === 'video' ? { sourceDuration: length } : {}), ...(own ? { motion: own } : {}) };
  };
  const addClip = async (m: Pick<CreativeMedia, 'path' | 'kind'>, to: { readonly at?: number; readonly over?: boolean; readonly signal?: AbortSignal } = {}) => {
    try {
      const id = newId(), at = tidy(to.at ?? player.time);
      if (m.kind === 'audio') {
        const end = tidy(await mediaLength(mediaUrl(root, m.path), 'audio'));
        commit((e) => ({ ...e, sounds: [...e.sounds, { id, path: m.path, row: freeRow(e.sounds, at, end), at, start: 0, end, sourceDuration: end, volume: 1 }] }));
      } else if (to.over) {
        const seconds = m.kind === 'video' ? tidy(await mediaLength(mediaUrl(root, m.path), 'video')) : 4;
        commit((e) => ({ ...e, layers: [...e.layers, { id, kind: m.kind === 'video' ? 'video' : 'picture', path: m.path, w: 0.4, row: freeRow(e.layers, at, seconds), at, seconds, x: 0.5, y: 0.5, scale: 1, turn: 0, opacity: 1 }] }));
      } else {
        const clip = { ...await clipOf(m.path, m.kind), id };
        if (to.signal?.aborted) return;
        commit((e) => {
          const begins = clipBegins(e.clips), i = to.at === undefined ? e.clips.length : begins.filter((b, n) => b + clipLen(e.clips[n]!) / 2 < to.at!).length;
          return { ...e, clips: [...e.clips.slice(0, i), clip, ...e.clips.slice(i)] };
        });
      }
      if (alive.current) setSelected(id);
    } catch (e) { if (!to.signal?.aborted) ctx.toast(errText(e), 'error'); }
  };
  const bring = async (files: readonly File[], to: { readonly at?: number; readonly over?: boolean } = {}) => {
    for (const f of files) {
      const ext = MEDIA_FILE.exec(f.name)?.[0].toLowerCase();
      if (!ext) { ctx.toast(`${f.name} is not a video, picture or sound this editor can open.`, 'error'); continue; }
      try {
        const name = f.name.slice(0, -ext.length).replace(/[^\w-]+/g, '-').slice(0, 40) || 'file';
        const path = await desk.creativeSaveFile!(root, 'attachments', `${name}-${newId()}${ext}`, new Uint8Array(await f.arrayBuffer()));
        await addClip({ path, kind: /^\.(mp4|mov|webm|m4v)$/.test(ext) ? 'video' : /^\.(mp3|wav|m4a|ogg|aac)$/.test(ext) ? 'audio' : 'image' }, to);
      } catch (e) { ctx.toast(errText(e), 'error'); }
    }
    refresh();
  };
  const accent = '#1bbfe3';
  const addLayers = (made: readonly Omit<Layer, 'id' | 'row'>[]) => {
    const group = made.length > 1 ? newId() : undefined, layers: Layer[] = [];
    commit((e) => {
      layers.length = 0;
      for (const l of made) layers.push({ ...l, id: newId(), row: freeRow([...e.layers, ...layers], l.at, l.seconds), ...(group ? { group } : {}) });
      return { ...e, layers: [...e.layers, ...layers] };
    });
    // The words, to type over at once.
    setMotion(null);
    setSelected((layers.find((l) => l.kind === 'text') ?? layers[0])?.id ?? null);
  };
  const spot = () => {
    const length = filmLength(now.current);
    // At the very end there is nothing to see it over, so it goes on the last seconds.
    const at = tidy(length && player.time > length - 0.3 ? Math.max(0, length - 4) : player.time);
    return { at, seconds: tidy(length ? Math.max(1, Math.min(4, length - at)) : 4), accent, film: length };
  };

  // Old films kept music without its length.
  const measured = useRef(new Set<string>());
  useEffect(() => {
    for (const s of edit.sounds) {
      if (s.sourceDuration || measured.current.has(s.id)) continue;
      measured.current.add(s.id);
      void mediaLength(mediaUrl(root, s.path), 'audio').then((n) => quiet((e) => ({ ...e, sounds: e.sounds.map((x) => (x.id === s.id ? { ...x, sourceDuration: tidy(n), end: Math.min(x.end, tidy(n)) } : x)) })), () => undefined);
    }
  }, [edit.sounds, root, quiet]);

  /* Shots and sounds being made: they are saved with the edit, so one that finishes while this page is closed lands on the next visit. */
  const waiting = (edit.making ?? []).map((m) => m.id).join();
  const landing = useRef(new Set<string>());
  useEffect(() => {
    if (!waiting || !desk.createBoard) return undefined;
    let here = true;
    const look = async () => {
      const board = await desk.createBoard!(root).catch(() => null);
      if (!here || !board) return;
      setJobs(Object.fromEntries(board.map((i) => [i.id, i])));
      for (const id of waiting.split(',')) {
        const item = board.find((i) => i.id === id), m = now.current.making?.find((x) => x.id === id);
        if (!item) quiet((e) => dismissShot(e, id));
        else if (item.film && item.status === 'done') {
          // The plan is in: one tile per picture. The planning item has done its job.
          const shots = board.filter((i) => item.film!.shots.includes(i.id)).sort((a, b) => item.film!.shots.indexOf(a.id) - item.film!.shots.indexOf(b.id)).map((i) => ({ id: i.id, prompt: i.shot?.picture ?? i.prompt }));
          quiet((e) => (shots.length ? expandFilm(e, id, shots) : dismissShot(e, id)));
          void desk.createRemove?.(root, id).catch(() => undefined);
        } else if (item.status === 'failed' && m?.takes && now.current.clips.some((c) => c.takesOf === m.takes)) {
          // Its shot is in the film already, so there is no tile to say it on.
          ctx.toast(`One take was not made: ${item.error ?? 'it failed.'}`, 'error');
          quiet((e) => dismissShot(e, id));
        } else if (item.status === 'done' && item.path && !landing.current.has(id)) {
          landing.current.add(id);
          const picture = item.kind === 'image', path = item.path;
          void (m?.sound
            ? mediaLength(mediaUrl(root, path), 'audio').then((seconds) => { commit((e) => landSound(e, id, { path, seconds })); })
            : clipOf(path, picture ? 'image' : 'video').then((clip) => {
              commit((e) => landShot(e, id, { ...clip, id, ...(item.shot ? { plan: item.shot } : {}), ...(picture && item.shot ? { end: item.shot.seconds } : {}) }));
              if (!item.shot && !m?.replaces && now.current.clips.some((c) => c.id === id)) setSelected(id);
            })
          ).then(refresh, (err) => { ctx.toast(errText(err), 'error'); quiet((e) => dismissShot(e, id)); }).finally(() => landing.current.delete(id));
        }
      }
    };
    void look();
    const timer = setInterval(() => void look(), 2500);
    return () => { here = false; clearInterval(timer); };
  }, [waiting, root, desk]);
  const retryShot = async (id: string) => {
    const old = jobs[id];
    if (!old) return;
    try {
      const { kind, prompt, model, aspect, seconds, start, end, same, shot, voice, motion: recipe } = old;
      const match = same && shot ? matchFor(edit.clips, shot.film, id) : undefined;
      const references = old.references ?? (match ? [match] : []);
      const item = old.film ? await desk.createStoryboard!(root, { idea: prompt, seconds: seconds ?? 30, model: old.film.pictures, references, ...(aspect ? { aspect } : {}) })
        : await desk.createGenerate!(root, { kind, prompt, model, ...(aspect ? { aspect } : {}), ...(seconds ? { seconds } : {}), ...(voice ? { voice } : {}), ...(start ? { start } : {}), ...(end ? { end } : {}), ...(references.length ? { references } : {}), ...(same ? { same } : {}), ...(shot ? { shot } : {}), ...(recipe ? { motion: recipe } : {}) });
      // The new shot takes the old one's place, and what follows the old one follows it.
      quiet((e) => ({ ...e, making: (e.making ?? []).map((m) => (m.id === id ? { ...m, id: item.id } : m.after === id ? { ...m, after: item.id } : m)) }));
      void desk.createRemove?.(root, id).catch(() => undefined);
    } catch (e) { ctx.toast(errText(e), 'error'); }
  };
  const dismiss = (id: string) => {
    const sound = now.current.making?.find((m) => m.id === id)?.sound;
    quiet((e) => dismissShot(e, id));
    // A planning item is not on My board, and a picture or sound still being made is no longer wanted.
    if (jobs[id]?.film || jobs[id]?.status === 'running' || sound) void desk.createRemove?.(root, id).catch(() => undefined);
  };

  // Opening a board card focuses an existing clip, or adds it once after
  // the saved timeline has loaded. Undo must be able to remove it again.
  useEffect(() => {
    if (!initialVideo) return undefined;
    const stop = new AbortController(), index = clips.findIndex((c) => c.path === initialVideo);
    player.load(edit);
    player.seek(index >= 0 ? clipBegins(clips)[index]! + 0.001 : filmLength(edit));
    if (index >= 0) setSelected(clips[index]!.id); else void addClip({ path: initialVideo, kind: 'video' }, { signal: stop.signal });
    return () => stop.abort();
  }, [initialVideo]);

  const remove = (id: string) => {
    commit((e) => ({ ...e, clips: e.clips.some((c) => c.id === id) ? e.clips.filter((c) => c.id !== id) : e.clips, layers: e.layers.filter((l) => l.id !== id), sounds: e.sounds.filter((s) => s.id !== id) }));
    if (selected === id) select(null);
  };
  const duplicate = () => {
    const id = newId();
    commit((e) => {
      const layer = e.layers.find((l) => l.id === selected), sound = e.sounds.find((s) => s.id === selected), i = e.clips.findIndex((c) => c.id === selected);
      if (layer) { const at = tidy(layer.at + layer.seconds); return { ...e, layers: [...e.layers, { ...layer, id, at, group: undefined, row: freeRow(e.layers, at, layer.seconds) }] }; }
      if (sound) { const at = tidy(sound.at + sound.end - sound.start); return { ...e, sounds: [...e.sounds, { ...sound, id, at, row: freeRow(e.sounds, at, sound.end - sound.start) }] }; }
      return i < 0 ? e : { ...e, clips: [...e.clips.slice(0, i + 1), { ...e.clips[i]!, id }, ...e.clips.slice(i + 1)] };
    });
    if (selected) setSelected(id);
  };
  const split = () => { const id = newId(); commit((e) => splitAt(e, player.time, selected, () => id)); if (history.current.past.at(-1) !== edit) return; setSelected(id); };

  // Keyboard shortcuts while not typing in an input.
  const press = useRef<(e: KeyboardEvent) => void>(() => undefined);
  press.current = (e) => {
    const on = document.activeElement;
    const range = on instanceof HTMLInputElement && on.type === 'range';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(on?.tagName ?? '') && !(range && !/^(Arrow|Home|End|Page)/.test(e.key))) return;
    // A focused button keeps Space for itself, and an open window keeps every key.
    if (on?.closest('dialog') || (e.code === 'Space' && on?.tagName === 'BUTTON') || exporting) return;
    const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
    const nudge = (by: number) => { player.pause(); player.seek(player.time + by * (e.shiftKey ? 1 : 1 / 30)); };
    const done = ((): boolean => {
      if (e.code === 'Space') { if (moving) setLive((p) => !p); else if (playing) player.pause(); else player.play(); return true; }
      if (mod && k === 'z') { if (e.shiftKey) redo(); else undo(); return true; }
      if (mod && k === 'd' && selected) { duplicate(); return true; }
      if (mod || e.altKey) return false;
      if (k === 's') { split(); return true; }
      if (k === '[') { const here = selected && clips.every((c) => c.id !== selected) ? null : clipAt(clips, player.time); commit((f) => trimAt(f, player.time, selected, 'start')); if (here) player.seek(here.begin); return true; }
      if (k === ']') { commit((f) => trimAt(f, player.time, selected, 'end')); return true; }
      if (e.key === 'ArrowLeft') { nudge(-1); return true; }
      if (e.key === 'ArrowRight') { nudge(1); return true; }
      if (e.key === 'Home') { player.seek(0); return true; }
      if (e.key === 'End') { player.seek(filmLength(edit)); return true; }
      if (e.key === 'Escape' && selected) { select(null); return true; }
      if ((e.key === 'Backspace' || e.key === 'Delete') && selected) { remove(selected); return true; }
      return false;
    })();
    if (done) e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => press.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const record = async () => {
    if (recording) { if (recording.state !== 'inactive') recording.stop(); return; }
    let stream: MediaStream | undefined;
    try {
      const capture = stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false });
      const rec = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp9' });
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        capture.getTracks().forEach((t) => t.stop());
        setRecording(null);
        const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
        try {
          const rel = await desk.creativeSaveFile!(root, 'recordings', `recording-${Date.now()}.webm`, bytes);
          ctx.toast(`Recording saved to ${rel}`);
          refresh();
          await addClip({ path: rel, kind: 'video' });
        } catch (e) { ctx.toast(`Recording not saved: ${errText(e)}`); }
      };
      stream.getVideoTracks()[0]?.addEventListener('ended', () => { if (rec.state !== 'inactive') rec.stop(); });
      rec.start(1000);
      setRecording(rec);
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      if ((e as Error)?.name !== 'NotAllowedError') ctx.toast(`Recording failed: ${errText(e)}`);
    }
  };
  useEffect(() => () => {
    if (!recording) return;
    if (recording.state !== 'inactive') recording.stop();
    recording.stream.getTracks().forEach(t => t.stop());
  }, [recording]);

  const stopExport = useRef<AbortController | null>(null);
  useEffect(() => () => stopExport.current?.abort(), []);
  const exportFilm = async () => {
    if (exporting || !filmLength(edit)) return;
    const stop = stopExport.current = new AbortController();
    player.pause(); setExporting({ at: 0, stop });
    try {
      const bytes = await renderFilm(root, edit, shape, Number(short), (at) => setExporting({ at, stop }), stop.signal);
      const rel = await desk.creativeSaveFile!(root, 'exports', `film-${Date.now()}.${exportFormat().ext}`, bytes);
      ctx.toast(`Exported to ${rel}`);
      refresh();
    } catch (e) { if (!stop.signal.aborted) ctx.toast(`Export failed: ${errText(e)}`, 'error'); }
    setExporting(null);
  };
  const saveFrame = async () => {
    try {
      const canvas = Object.assign(document.createElement('canvas'), { width: size[0], height: size[1] });
      const from = box.current!.querySelector<HTMLCanvasElement>('[data-testid="film-canvas"]')!;
      canvas.getContext('2d')!.drawImage(from, 0, 0);
      ctx.toast(`Picture saved to ${await savePicture(root, canvas)}`);
      refresh();
    } catch (e) { ctx.toast(errText(e), 'error'); }
  };

  const captions = async () => {
    setCaptioning('Listening…');
    try {
      const made = await writeCaptions(root, now.current, newId, setCaptioning);
      commit((e) => ({ ...e, layers: [...e.layers.filter((l) => !l.caption), ...made] }));
      if (alive.current) select(made[0]!.id);
    } catch (e) { ctx.toast(errText(e), 'error'); }
    setCaptioning(null);
  };
  const change = async (ask: string): Promise<{ readonly ok: boolean; readonly shot?: string }> => {
    if (!desk.creativeDirect) return { ok: false };
    setSaid(null);
    try {
      const answer = await desk.creativeDirect(root, ask, now.current, await contactSheet(root, now.current.clips));
      let done = 0;
      // It places things by the film's own times, so nothing is moved after it.
      if (answer.changes.length) commit((e) => { const made = applyChanges(e, answer.changes, newId); done = made.done; return made.edit; }, undefined, true);
      setSaid(answer.changes.length && !done ? 'Nothing changed. Try saying it another way.' : answer.say);
      return { ok: true, ...(answer.shot ? { shot: answer.shot } : {}) };
    } catch (e) { ctx.toast(errText(e), 'error'); return { ok: false }; }
  };

  const any = filmLength(edit) > 0;
  return (
    <div className="fe" data-testid="video-editor" ref={box}>
      <Dock root={root} media={media} recording={recording !== null} captioning={captioning} models={sounds} keys={keys} accent={accent}
        onAdd={(m) => void addClip(m)} onOver={(m) => void addClip(m, { over: true })} onFiles={(f) => void bring(f)} onRefresh={refresh} onRecord={() => void record()}
        onBlock={(id) => addLayers(TITLE_BLOCKS.find((b) => b.id === id)!.make(spot()))}
        onShape={(s) => { const { at, seconds } = spot(); addLayers([{ kind: 'shape', shape: s, w: s === 'line' ? 0.4 : 0.25, h: s === 'line' ? 0.006 : 0.25 * (size[0] / size[1]), at, seconds, x: 0.5, y: 0.5, scale: 1, turn: 0, opacity: 1, color: accent, in: 'fade', out: 'fade' }]); }}
        onCaptions={() => void captions()}
        onSound={async (ask) => {
          try {
            const item = await desk.createGenerate!(root, ask);
            // Music goes under the whole film; a voice starts where the playhead is.
            quiet((e) => ({ ...e, making: [...(e.making ?? []), { id: item.id, prompt: item.prompt, sound: { at: ask.kind === 'song' ? 0 : tidy(player.time) } }] }));
            return true;
          } catch (e) { ctx.toast(errText(e), 'error'); return false; }
        }} />

      <div className="fe-main">
        <Stage edit={edit} player={player} size={size} selected={selected} commit={commit} onSelect={select} onWords={() => { words.current?.focus(); words.current?.select(); }}>
          {any || moving ? null : <div className="cr-screen-empty"><Icon name="play" /><span>Describe your first shot below, or drop files on the timeline.</span></div>}
          {moving ? <MotionView recipe={moving} playing={live && !exporting} /> : null}
          <GenVeil running={exporting !== null} progress={exporting?.at ?? 1} noun="video" working="Rendering your film. It plays once from start to end, so keep this window in sight." />
        </Stage>
        <div className="cr-transport">
          {moving ? <>
            <button type="button" className="icon-btn" aria-label={live ? 'Pause' : 'Play'} title="Play / Pause (Space)" onClick={() => setLive((p) => !p)}><Icon name={live ? 'pause' : 'play'} /></button>
            <span className="tiny dim">Live preview of this clip</span>
          </> : <>
            <button type="button" className="icon-btn" title="To the start (Home)" aria-label="To the start" disabled={!any} onClick={() => player.seek(0)}><SkipBack size={14} /></button>
            <button type="button" className="icon-btn" aria-label={playing ? 'Pause' : 'Play'} title="Play / Pause (Space)" disabled={!any} onClick={() => (playing ? player.pause() : player.play())} data-testid="film-play"><Icon name={playing ? 'pause' : 'play'} /></button>
            <button type="button" className="icon-btn" aria-pressed={repeat} aria-label="Repeat" title="Repeat" onClick={() => { player.loop = !repeat; setRepeat(!repeat); }}><Repeat size={14} /></button>
            <Timecode player={player} edit={edit} />
          </>}
          <span className="ft-space" />
          <button type="button" className="icon-btn" title="Save this frame as a picture" aria-label="Save this frame as a picture" disabled={!any} onClick={() => void saveFrame()} data-testid="film-frame-save"><Camera size={14} /></button>
          <button type="button" className="icon-btn" title="Full screen" aria-label="Full screen" disabled={!any} onClick={() => void box.current?.querySelector('.fs')?.requestFullscreen()}><Maximize size={14} /></button>
          <select className="fe-size" value={short} aria-label="Export size" title="Export size" disabled={exporting !== null} onChange={(e) => { setShort(e.target.value); localStorage.setItem('islx.film.size', e.target.value); }}>{SIZES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          {exporting ? <button type="button" className="btn small" onClick={() => exporting.stop.abort()}>Stop · {Math.round(exporting.at * 100)}%</button>
            : <button type="button" className="btn small primary" disabled={!any} onClick={() => void exportFilm()} data-testid="film-export"><Icon name="download" />Export {exportFormat().label}</button>}
        </div>
        {said ? <p className="fe-said" role="status" data-testid="film-said"><span>{said}</span><button type="button" className="btn small" disabled={!history.current.past.length} onClick={() => { undo(); setSaid(null); }}>Undo</button><button type="button" className="icon-btn" aria-label="Close" onClick={() => setSaid(null)}><Icon name="x" /></button></p> : null}
        <ShotDesk
          ctx={ctx} root={root} handle={shotDesk} tiles={shotStrip(edit)} jobs={jobs} media={media} selected={selected} busy={busy} onBusy={setBusy} onSelect={select}
          motion={motion && recipe ? { id: motion, recipe } : null} onMotion={setMotion}
          onDraft={(id, recipe) => setDrafts(({ [id]: _, ...rest }) => (recipe ? { ...rest, [id]: recipe } : rest))}
          onMade={(items, after, replaces) => {
            // Asked again after it failed: the failed one goes.
            const failed = replaces && now.current.making?.find((m) => m.replaces === replaces);
            if (failed) void desk.createRemove?.(root, failed.id).catch(() => undefined);
            const takes = items.length > 1 ? { takes: items[0]!.id } : {};
            quiet((e) => ({ ...e, making: [...(e.making ?? []).filter((m) => !replaces || m.replaces !== replaces), ...items.map((item) => ({ id: item.id, prompt: item.prompt, ...(after ? { after } : {}), ...(replaces ? { replaces } : {}), ...takes }))] }));
          }}
          onPlan={(id, to) => quiet((e) => ({ ...e, clips: e.clips.map((c) => (c.id === id && c.plan ? { ...c, plan: { ...c.plan, ...to }, ...(to.seconds && c.kind === 'image' ? { end: to.seconds } : {}) } : c)) }))}
          onPicture={(id) => commit((e) => ({ ...e, clips: e.clips.map((c) => (c.id === id && c.plan && c.still ? { ...c, path: c.still, kind: 'image' as const, start: 0, end: c.plan.seconds, sourceDuration: undefined, still: undefined } : c)) }))}
          onChange={change} onMedia={refresh}
        />
      </div>

      <Inspector {...{ root, edit, shape, player, selected, tab, words, commit }} onTab={setTab} onToast={(t) => ctx.toast(t)}
        onDetach={(clip) => commit((e) => {
          const at = clipBegins(e.clips)[e.clips.findIndex((c) => c.id === clip.id)]!;
          return { ...e, clips: e.clips.map((c) => (c.id === clip.id ? { ...c, muted: true } : c)), sounds: [...e.sounds, { id: newId(), path: clip.path, row: freeRow(e.sounds, at, clip.end - clip.start), at, start: clip.start, end: clip.end, sourceDuration: clip.sourceDuration, volume: clip.volume ?? 1 }] };
        })} />

      <Timeline
        root={root} edit={edit} player={player} selected={selected} jobs={jobs} busy={busy} linked={linked} onLinked={setLinked} commit={commit}
        history={{ undo: history.current.past.length > 0, redo: history.current.future.length > 0 }} onUndo={undo} onRedo={redo}
        onSelect={select} onDuplicate={duplicate} onRemove={remove} onTransition={(id) => { select(id); setTab('turn'); }}
        onDrop={(what, at, over) => void ('path' in what ? addClip(what, { at, over: over === 'layer' }) : bring(what, { at, over: over === 'layer' }))}
        onExtend={(clip) => shotDesk.current?.extend(clip)} onDismiss={dismiss}
        onRetry={(m, clip) => { const job = jobs[m.id]; if (clip && job) shotDesk.current?.retry(job, clip); else void retryShot(m.id); }}
      />
    </div>
  );
}

/* ---------------- Landing Director ---------------- */

function LandingDirector({ ctx, root, brief: saved, setBrief }: {
  readonly ctx: V4Ctx; readonly root: string; readonly brief: LandingBrief | undefined; readonly setBrief: (b: LandingBrief) => void;
}) {
  const desk = islxDesktop()!;
  const [project, setProject] = useState<CreativeBrief | null>(null);
  const [step, setStep] = useState<'brief' | 'directions' | 'building'>('brief');
  const [note, setNote] = useState('');
  useEffect(() => { void desk.creativeBrief!(root).then(setProject, () => setProject(null)); }, [desk, root]);

  const brief: LandingBrief = saved ?? {
    product: project?.name ?? '', what: project?.description ?? '', audience: '', cta: '', tone: 'Confident',
    where: '',
  };
  const set = (p: Partial<LandingBrief>) => setBrief({ ...brief, ...p });
  const ready = brief.product.trim() && brief.what.trim();
  const summary = [
    `Product: ${brief.product}`, `What it does: ${brief.what}`,
    brief.audience && `Audience: ${brief.audience}`, brief.cta && `Primary action: ${brief.cta}`, `Tone: ${brief.tone}`,
    `Framework: ${project?.framework ?? 'unknown'}`,
  ].filter(Boolean).join('\n');

  const send = async (prompt: string, next: typeof step) => {
    try {
      await ctx.client.sendMessage({ prompt });
      setStep(next);
      ctx.toast('Sent to the workspace agent. Follow it in the conversation.');
    } catch (e) { ctx.toast(`Could not reach the agent: ${errText(e)}`); }
  };
  const askDirections = () => void send(
    `Landing Director. Read this repository (README, existing pages, components, styles and brand assets) and propose TWO distinct landing page directions for it. Do not write any files yet.\n\n${summary}\n\nFor each direction, labelled "Direction A" and "Direction B", give: a one-line concept, the headline and subheadline, the section order, the visual treatment (type, color, imagery, motion) grounded in what this project already uses, and the call to action.${note.trim() ? `\n\nAlso consider: ${note.trim()}` : ''}`,
    'directions',
  );
  const build = (which: 'A' | 'B') => void send(
    `Build Direction ${which} as a real landing page in this repository.\n\n${summary}\n\n${brief.where.trim() ? `Put it at: ${brief.where.trim()}.` : `Put it where this ${project?.framework ?? ''} project keeps its pages (for example the home route) without breaking existing routes.`} Reuse the project's existing components, styles and assets; do not add new dependencies unless the project clearly needs them. Make it responsive and accessible, use real copy (no lorem ipsum), and finish by telling me which files you changed and how to view the page.${note.trim() ? `\n\nNotes: ${note.trim()}` : ''}`,
    'building',
  );

  return (
    <div className="cr-landing">
      <div className="cr-landing-main">
        <ol className="cr-steps">
          <li className={step === 'brief' ? 'on' : 'done'}>Brief</li>
          <li className={step === 'directions' ? 'on' : step === 'building' ? 'done' : ''}>Two directions</li>
          <li className={step === 'building' ? 'on' : ''}>Written into the repo</li>
        </ol>
        <div className="cr-form">
          <label className="cr-field"><span>Product</span><input type="text" value={brief.product} onChange={(e) => set({ product: e.target.value })} /></label>
          <label className="cr-field"><span>What it does</span><textarea rows={3} value={brief.what} onChange={(e) => set({ what: e.target.value })} /></label>
          <div className="cr-row">
            <label className="cr-field"><span>Who it's for</span><input type="text" value={brief.audience} placeholder="e.g. indie founders shipping fast" onChange={(e) => set({ audience: e.target.value })} /></label>
            <label className="cr-field"><span>Main action</span><input type="text" value={brief.cta} placeholder="e.g. Start free trial" onChange={(e) => set({ cta: e.target.value })} /></label>
          </div>
          <div className="cr-field"><span>Tone</span>
            <div className="cr-chips">{TONES.map((t) => <button key={t} type="button" className={`welcome-chip ${brief.tone === t ? 'active' : ''}`} onClick={() => set({ tone: t })}>{t}</button>)}</div>
          </div>
          <label className="cr-field"><span>Where in the repo</span><input type="text" value={brief.where} placeholder={`Let the agent choose (${project?.framework ?? 'detected framework'})`} onChange={(e) => set({ where: e.target.value })} /></label>
          <label className="cr-field"><span>Notes for the agent</span><input type="text" value={note} placeholder="Optional: references, sections to include, things to avoid" onChange={(e) => setNote(e.target.value)} /></label>
        </div>
        <div className="cr-landing-actions">
          {step === 'brief' ? (
            <button type="button" className="btn primary" disabled={!ready} onClick={askDirections}><Icon name="spark" />Get two directions</button>
          ) : (
            <>
              <button type="button" className="btn primary" onClick={() => build('A')}>Build Direction A</button>
              <button type="button" className="btn primary" onClick={() => build('B')}>Build Direction B</button>
              <button type="button" className="btn" onClick={askDirections}>New directions</button>
            </>
          )}
        </div>
      </div>
      <aside className="cr-landing-side">
        <b>From this project</b>
        <div className="kv"><span>Name</span><span>{project?.name ?? '…'}</span></div>
        <div className="kv"><span>Framework</span><span>{project?.framework ?? '…'}</span></div>
        <p className="tiny muted">The workspace agent reads the repo, proposes two directions in the conversation, then writes the one you pick as real files. Review them in Engineering › Changes.</p>
      </aside>
    </div>
  );
}
