/** The video editor's timeline: layers on top, the film in the middle, sounds below. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as Press, type ReactNode } from 'react';
import { ArrowLeftRight, Copy, Eye, EyeOff, Link2, Lock, Magnet, Maximize2, Redo2, Scissors, Undo2, Unlock, Volume2, VolumeX, ZoomIn, ZoomOut } from 'lucide-react';
import { TRANSITIONS, clipAt, clipBegins, clipLen, filmLength, freeRow, snapTo, splitAt, tidy, trimAt, type Clip, type CreativeEdit, type Layer, type RowState, type Sound } from '../../../shared/film-edit';
import { mediaUrl, type CreateItem, type CreativeMedia } from './desktop';
import { useFilmTime, type FilmPlayer } from './film-player';
import { shotStrip, type Making } from './scenes';
import { Icon } from './ui';

export const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}.${Math.floor((Math.max(0, s) % 1) * 10)}`;
export const newId = () => Math.random().toString(36).slice(2, 10);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
/** Follows the pointer until it is let go. */
export function drag(e: Press, move: (dx: number, dy: number, ev: PointerEvent) => void, up?: (moved: boolean) => void) {
  if (e.button !== 0) return;
  e.preventDefault(); e.stopPropagation();
  const { clientX, clientY } = e;
  let far = false;
  const go = (ev: PointerEvent) => { const dx = ev.clientX - clientX, dy = ev.clientY - clientY; if (!far && Math.hypot(dx, dy) < 4) return; far = true; move(dx, dy, ev); };
  const end = () => { window.removeEventListener('pointermove', go); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); up?.(far); };
  window.addEventListener('pointermove', go); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
}

/* ---------------- What is in a file ---------------- */

const EVERY = 1, TALL = 54;
const strips = new Map<string, readonly string[]>();
let queue: Promise<unknown> = Promise.resolve();
/** One small picture a second (fewer in long files), read one file at a time so that playing stays smooth. */
function readStrip(url: string): Promise<readonly string[]> {
  const job = queue.then(async () => {
    const v = document.createElement('video');
    try {
      v.crossOrigin = 'anonymous'; v.muted = true; v.preload = 'auto'; v.src = url;
      const when = (event: string) => new Promise<void>((done, fail) => { const t = setTimeout(() => fail(new Error('slow')), 8000); v.addEventListener(event, () => { clearTimeout(t); done(); }, { once: true }); v.addEventListener('error', () => { clearTimeout(t); fail(new Error('broken')); }, { once: true }); });
      await when('loadeddata');
      const canvas = document.createElement('canvas'), long = Number.isFinite(v.duration) ? v.duration : 5, step = Math.max(EVERY, long / 60);
      canvas.height = TALL; canvas.width = Math.round((TALL * v.videoWidth) / v.videoHeight);
      const out: string[] = [];
      for (let t = 0; t < long; t += step) {
        const there = when('seeked'); v.currentTime = Math.min(t + 0.05, long - 0.02); await there;
        canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height);
        out.push(canvas.toDataURL('image/jpeg', 0.6));
      }
      return out;
    } finally { v.removeAttribute('src'); v.load(); }
  });
  queue = job.catch(() => undefined);
  return job;
}
export function useStrip(url: string | null): readonly string[] {
  const [strip, setStrip] = useState<readonly string[]>(url ? strips.get(url) ?? [] : []);
  useEffect(() => {
    if (!url) return undefined;
    const had = strips.get(url);
    if (had) { setStrip(had); return undefined; }
    let here = true;
    void readStrip(url).then((s) => { strips.set(url, s); if (here) setStrip(s); }, () => undefined);
    return () => { here = false; };
  }, [url]);
  return strip;
}
const waves = new Map<string, Promise<{ readonly peaks: Float32Array; readonly seconds: number }>>();
const PEAKS = 50;
/** The loudest moment of each fiftieth of a second. */
export const readWave = (url: string) => {
  let found = waves.get(url);
  if (!found) waves.set(url, found = (async () => {
    const audio = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await (await fetch(url)).arrayBuffer());
    const data = audio.getChannelData(0), each = Math.floor(audio.sampleRate / PEAKS), peaks = new Float32Array(Math.ceil(data.length / each));
    for (let i = 0; i < data.length; i += 1) { const v = Math.abs(data[i]!), k = Math.floor(i / each); if (v > peaks[k]!) peaks[k] = v; }
    return { peaks, seconds: audio.duration };
  })());
  return found;
};
function Wave({ url, sound, px, seconds }: { readonly url: string; readonly sound: Sound; readonly px: number; readonly seconds: number }) {
  const [wave, setWave] = useState<Float32Array | null>(null);
  useEffect(() => { let here = true; void readWave(url).then((w) => { if (here) setWave(w.peaks); }, () => undefined); return () => { here = false; }; }, [url]);
  const width = Math.min(6000, Math.round(seconds * px));
  if (!wave || width < 4) return null;
  const long = sound.end - sound.start;
  let path = '';
  for (let x = 0; x < width; x += 2) {
    const t = x / px, from = Math.floor((sound.start + (sound.loop ? t % long : t)) * PEAKS), to = Math.max(from + 1, Math.floor(from + (2 / px) * PEAKS));
    let top = 0;
    for (let i = from; i < to; i += 1) top = Math.max(top, wave[i] ?? 0);
    path += `M${x} ${12 - top * 11}V${12 + top * 11 + 0.5}`;
  }
  return <svg className="ft-wave" width={width} height={24} viewBox={`0 0 ${width} 24`} preserveAspectRatio="none" aria-hidden="true"><path d={path} /></svg>;
}
function ClipFace({ root, clip, px }: { readonly root: string; readonly clip: Clip; readonly px: number }) {
  const url = mediaUrl(root, clip.path);
  const strip = useStrip(clip.kind === 'video' ? url : null);
  if (clip.kind === 'image') return <span className="ft-face" style={{ backgroundImage: `url("${url}")` }} />;
  const wide = 86, n = Math.min(80, Math.ceil((clipLen(clip) * px) / wide)), step = Math.max(EVERY, (clip.sourceDuration ?? clip.end) / 60);
  return <span className="ft-face">{strip.length ? Array.from({ length: n }, (_, i) => { const t = clip.start + ((i + 0.5) * wide * (clip.speed ?? 1)) / px; return <img key={i} src={strip[clamp(Math.floor(Math.min(t, clip.end) / step), 0, strip.length - 1)]} alt="" draggable={false} style={{ width: wide }} />; }) : null}</span>;
}

/* ---------------- The timeline ---------------- */

const HEAD = 104, ZOOM = [6, 320] as const;
const kindName = { text: 'Words', shape: 'Shape', picture: 'Picture', video: 'Video' } as const;
export type Commit = (change: (e: CreativeEdit) => CreativeEdit, key?: string) => void;

export function Timeline({ root, edit, player, selected, jobs, busy, linked, history, commit, onLinked, onSelect, onUndo, onRedo, onDuplicate, onRemove, onTransition, onDrop, onExtend, onRetry, onDismiss }: {
  readonly root: string; readonly edit: CreativeEdit; readonly player: FilmPlayer; readonly selected: string | null; readonly jobs: Readonly<Record<string, CreateItem>>; readonly busy: boolean;
  /** Layers and sounds go along with the clip they are on. */
  readonly linked: boolean; readonly onLinked: (on: boolean) => void;
  readonly history: { readonly undo: boolean; readonly redo: boolean };
  /** Changes with the same key are one step back. */
  readonly commit: Commit;
  readonly onSelect: (id: string | null, seek?: number) => void; readonly onUndo: () => void; readonly onRedo: () => void;
  readonly onDuplicate: () => void; readonly onRemove: (id: string) => void; readonly onTransition: (id: string) => void;
  readonly onDrop: (what: CreativeMedia | readonly File[], at: number, over: 'film' | 'layer') => void;
  readonly onExtend: (clip: Clip) => void; readonly onRetry: (making: Making, clip?: Clip) => void; readonly onDismiss: (id: string) => void;
}) {
  const { clips, layers, sounds } = edit;
  const [px, setPx] = useState(60);
  const [snap, setSnap] = useState(true);
  const [guide, setGuide] = useState<number | null>(null);
  /** Where a clip that is being dragged would go. */
  const [gap, setGap] = useState<{ readonly id: string; readonly to: number; readonly dx: number } | null>(null);
  const [over, setOver] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const total = filmLength(edit), begins = clipBegins(clips);
  const tiles = shotStrip(edit), waiting = tiles.filter((t) => !t.clip);
  const soundTiles = (edit.making ?? []).filter((m) => m.sound);
  const layerRows = Math.max(0, ...layers.map((l) => l.row + 1)), soundRows = Math.max(0, ...sounds.map((s) => s.row + 1));
  const width = Math.max(600, Math.ceil((total + 4) * px));
  const locked = (row: string) => Boolean(edit.rows?.[row]?.locked);
  const setRow = (row: string, to: RowState) => commit((e) => ({ ...e, rows: { ...e.rows, [row]: { ...e.rows?.[row], ...to } } }));

  /** Zooms and keeps the moment at `x` (from the left of the lanes) where it is. */
  const keep = useRef<{ readonly t: number; readonly x: number } | null>(null);
  const zoom = useCallback((by: number, x?: number) => setPx((old) => {
    const box = scroll.current, next = clamp(old * by, ...ZOOM);
    if (box) { const at = x ?? clamp(player.time * old - box.scrollLeft, 0, box.clientWidth - HEAD); keep.current = { t: (box.scrollLeft + at) / old, x: at }; }
    return next;
  }), [player]);
  useLayoutEffect(() => { if (keep.current && scroll.current) scroll.current.scrollLeft = keep.current.t * px - keep.current.x; keep.current = null; }, [px]);
  useEffect(() => {
    const box = scroll.current;
    if (!box) return undefined;
    const wheel = (e: WheelEvent) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoom(Math.exp(-e.deltaY / 120), e.clientX - box.getBoundingClientRect().left - HEAD); };
    box.addEventListener('wheel', wheel, { passive: false });
    return () => box.removeEventListener('wheel', wheel);
  }, [zoom]);
  const fitAll = () => { if (scroll.current && total) { setPx(clamp((scroll.current.clientWidth - HEAD - 24) / total, ...ZOOM)); scroll.current.scrollLeft = 0; } };
  const timeAt = (clientX: number) => { const box = scroll.current!; return Math.max(0, (clientX - box.getBoundingClientRect().left - HEAD + box.scrollLeft) / px); };
  const scrub = (e: Press) => {
    if (e.button !== 0) return;
    player.pause(); player.seek(timeAt(e.clientX));
    drag(e, (_x, _y, ev) => player.seek(timeAt(ev.clientX)));
  };

  /** Edges to catch on, without those of what is moving. */
  const edges = (but: ReadonlySet<string>) => [0, player.time, ...begins, ...(clips.length ? [begins.at(-1)! + clipLen(clips.at(-1)!)] : []),
    ...layers.filter((l) => !but.has(l.id)).flatMap((l) => [l.at, l.at + l.seconds]), ...sounds.filter((s) => !but.has(s.id) && !s.loop).flatMap((s) => [s.at, s.at + s.end - s.start])];
  const caught = (t: number, points: readonly number[], ev: PointerEvent) => { const to = snap && !ev.altKey ? snapTo(t, points, 7 / px) : t; setGuide(to !== t || points.includes(t) ? to : null); return tidy(to); };

  const moveItem = (e: Press, item: Layer | Sound) => {
    const layer = 'seconds' in item, key = `#${newId()}`, row = `${layer ? 'L' : 'S'}${item.row}`;
    onSelect(item.id);
    if (locked(row)) { e.stopPropagation(); return; }
    const together = new Set(layer && item.group ? layers.filter((l) => l.group === item.group).map((l) => l.id) : [item.id]);
    const points = edges(together), long = layer ? item.seconds : item.end - item.start, first = Math.min(...(layer ? layers : [item]).filter((l) => together.has(l.id)).map((l) => l.at));
    const max = layer ? layerRows : soundRows;
    drag(e, (dx, dy, ev) => {
      const want = item.at + dx / px, start = caught(want, points, ev), end = caught(want + long, points, ev) - long;
      const at = Math.abs(start - want) <= Math.abs(end - want) && start !== want ? start : end !== want ? end : tidy(want);
      const by = Math.max(-first, at - item.at), rows = Math.round(dy / 28) * (layer ? -1 : 1);
      const shift = <T extends Layer | Sound>(x: T): T => (together.has(x.id) ? { ...x, at: tidy(x.at + by), row: together.size > 1 ? x.row : clamp(x.row + rows, 0, max) } : x);
      commit((f) => (layer ? { ...f, layers: f.layers.map(shift) } : { ...f, sounds: f.sounds.map(shift) }), key);
    }, (moved) => {
      setGuide(null);
      // Two things in one row at one time would hide each other: the moved one finds a row with room.
      if (moved && together.size === 1) commit((f) => {
        const all: readonly (Layer | Sound)[] = layer ? f.layers : f.sounds, me = all.find((x) => x.id === item.id);
        if (!me) return f;
        const others = all.filter((x) => x.id !== item.id), clear = freeRow(others.filter((x) => x.row === me.row).map((x) => ({ ...x, row: 0 })), me.at, long) === 0;
        if (clear) return f;
        const to = freeRow(others, me.at, long);
        return layer ? { ...f, layers: f.layers.map((x) => (x.id === me.id ? { ...x, row: to } : x)) } : { ...f, sounds: f.sounds.map((x) => (x.id === me.id ? { ...x, row: to } : x)) };
      }, key);
    });
  };
  const sizeItem = (e: Press, item: Layer | Sound, side: 'l' | 'r') => {
    const layer = 'seconds' in item, key = `#${newId()}`;
    onSelect(item.id);
    if (locked(`${layer ? 'L' : 'S'}${item.row}`)) { e.stopPropagation(); return; }
    const points = edges(new Set([item.id])), long = layer ? item.seconds : item.end - item.start;
    drag(e, (dx, _dy, ev) => {
      const t = caught(side === 'l' ? item.at + dx / px : item.at + long + dx / px, points, ev);
      commit((f) => {
        if (layer) return { ...f, layers: f.layers.map((l) => {
          if (l.id !== item.id) return l;
          if (side === 'r') return { ...item, seconds: tidy(Math.max(0.1, t - item.at)) };
          const by = clamp(t - item.at, item.kind === 'video' ? -Math.min(item.at, item.start ?? 0) : -item.at, item.seconds - 0.1);
          return { ...item, at: tidy(item.at + by), seconds: tidy(item.seconds - by), ...(item.kind === 'video' ? { start: tidy((item.start ?? 0) + by) } : {}), ...(item.keys ? { keys: item.keys.map((k) => ({ ...k, at: tidy(k.at - by) })) } : {}) };
        }) };
        return { ...f, sounds: f.sounds.map((s) => {
          if (s.id !== item.id) return s;
          if (side === 'r') return { ...item, end: tidy(clamp(item.start + t - item.at, item.start + 0.1, item.sourceDuration ?? 3600)) };
          const by = clamp(t - item.at, -Math.min(item.at, item.start), long - 0.1);
          return { ...item, at: tidy(item.at + by), start: tidy(item.start + by) };
        }) };
      }, key);
    }, () => setGuide(null));
  };
  const trimClip = (e: Press, clip: Clip, side: 'l' | 'r') => {
    onSelect(clip.id);
    if (locked('film')) { e.stopPropagation(); return; }
    const key = `#${newId()}`, speed = clip.speed ?? 1, begin = begins[clips.indexOf(clip)]!, points = edges(new Set()).filter((p) => p !== begin + clipLen(clip));
    drag(e, (dx, _dy, ev) => {
      if (side === 'l') { const start = tidy(clamp(clip.start + (dx / px) * speed, 0, clip.end - 0.1 * speed)); commit((f) => ({ ...f, clips: f.clips.map((c) => (c.id === clip.id ? { ...c, start } : c)) }), key); return; }
      const t = caught(begin + clipLen(clip) + dx / px, points, ev), end = tidy(clamp(clip.start + (t - begin) * speed, clip.start + 0.1 * speed, clip.kind === 'video' ? clip.sourceDuration ?? 3600 : 600));
      commit((f) => ({ ...f, clips: f.clips.map((c) => (c.id === clip.id ? { ...c, end } : c)) }), key);
    }, () => setGuide(null));
  };
  const moveClip = (e: Press, clip: Clip) => {
    const from = clips.indexOf(clip);
    let to = from;
    const t = timeAt(e.clientX);
    drag(e, (dx, _dy, ev) => {
      if (locked('film')) return;
      const at = timeAt(ev.clientX);
      to = begins.filter((b, i) => i !== from && b + clipLen(clips[i]!) / 2 < at).length;
      setGap({ id: clip.id, to, dx });
    }, (moved) => {
      setGap(null);
      if (!moved) { onSelect(clip.id, t); return; }
      onSelect(clip.id);
      if (to !== from) commit((f) => { const rest = f.clips.filter((c) => c.id !== clip.id); return { ...f, clips: [...rest.slice(0, to), f.clips.find((c) => c.id === clip.id)!, ...rest.slice(to)] }; });
    });
  };

  const drop = (e: React.DragEvent, where: 'film' | 'layer') => {
    e.preventDefault(); e.stopPropagation(); setOver(false);
    const raw = e.dataTransfer.getData('text/islx-media'), at = timeAt(e.clientX);
    if (raw) onDrop(JSON.parse(raw) as CreativeMedia, at, where); else if (e.dataTransfer.files.length) onDrop([...e.dataTransfer.files], at, where);
  };
  const accepts = (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/islx-media') || e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true); } };

  const step = [0.5, 1, 2, 5, 10, 30, 60].find((s) => s * px >= 58) ?? 120;
  const row = (id: string, name: string, className: string, body: ReactNode, sound = false, extra?: { onDrop?: (e: React.DragEvent) => void }) => {
    const state = edit.rows?.[id] ?? {}, Off = sound ? VolumeX : EyeOff, On = sound ? Volume2 : Eye;
    return (
      <div key={id} className={`ft-row ${className}`} data-off={state.off || undefined} data-locked={state.locked || undefined} onDragOver={accepts} onDrop={extra?.onDrop ?? ((e) => drop(e, 'layer'))}>
        <div className="ft-head">
          <span>{name}</span>
          <button type="button" aria-pressed={Boolean(state.off)} aria-label={`${state.off ? 'Turn on' : 'Turn off'} ${name}`} title={sound ? (state.off ? 'Unmute' : 'Mute') : state.off ? 'Show' : 'Hide'} onClick={() => setRow(id, { off: !state.off })}>{state.off ? <Off size={12} /> : <On size={12} />}</button>
          <button type="button" aria-pressed={Boolean(state.locked)} aria-label={`${state.locked ? 'Unlock' : 'Lock'} ${name}`} title={state.locked ? 'Unlock' : 'Lock'} onClick={() => setRow(id, { locked: !state.locked })}>{state.locked ? <Lock size={12} /> : <Unlock size={12} />}</button>
        </div>
        <div className="ft-lane" onPointerDown={(e) => { if (e.target === e.currentTarget) { onSelect(null); scrub(e); } }}>{body}</div>
      </div>
    );
  };
  const spot = (at: number, seconds: number): CSSProperties => ({ left: at * px, width: Math.max(6, seconds * px) });
  const handles = (item: Layer | Sound) => <><i className="ft-grip l" onPointerDown={(e) => sizeItem(e, item, 'l')} /><i className="ft-grip r" onPointerDown={(e) => sizeItem(e, item, 'r')} /></>;
  const any = clips.length + layers.length + sounds.length > 0;
  let from = 0;

  return (
    <div className="ft" data-testid="film-timeline" data-over={over || undefined} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}>
      <TimelineBar {...{ player, edit, selected, history, commit, onUndo, onRedo, onDuplicate, onRemove, snap, linked, onLinked, onSelect }} onSnap={() => setSnap((s) => !s)} onZoom={zoom} onFit={fitAll} />
      <div className="ft-scroll" ref={scroll}>
        <div className="ft-inner" style={{ width: width + HEAD }}>
          <div className="ft-ruler" onPointerDown={scrub} title="Click or drag to move the playhead" data-testid="film-ruler">
            <div className="ft-head" />
            {Array.from({ length: Math.ceil(width / px / step) }, (_, n) => <span key={n} style={{ left: HEAD + n * step * px }}>{clock(n * step).replace(/\.0$/, '')}</span>)}
          </div>
          {Array.from({ length: layerRows }, (_, i) => layerRows - 1 - i).map((r) => row(`L${r}`, `Layer ${r + 1}`, 'layer', layers.filter((l) => l.row === r).map((l) => (
            <div key={l.id} role="button" tabIndex={0} className="ft-item" data-kind={l.caption ? 'caption' : l.kind} data-on={selected === l.id || undefined} style={spot(l.at, l.seconds)} data-id={l.id} title={l.text ?? l.path?.split('/').pop() ?? kindName[l.kind]}
              onPointerDown={(e) => moveItem(e, l)} onKeyDown={(e) => { if (e.key === 'Enter') onSelect(l.id); }}>
              <span>{l.text?.replaceAll('\n', ' ') || l.path?.split('/').pop() || kindName[l.kind]}</span>
              {l.keys?.map((k, i) => (k.at >= 0 && k.at <= l.seconds ? <b key={i} className="ft-key" style={{ left: k.at * px }} /> : null))}
              {handles(l)}
            </div>
          ))))}
          {waiting.length ? (
            <div className="ft-row making"><div className="ft-head"><span>Being made</span></div><div className="ft-lane">
              {waiting.map((t) => {
                const m = t.making!, i = tiles.indexOf(t), before = tiles.slice(0, i).findLast((x) => x.clip), at = before ? (begins[clips.findIndex((c) => c.id === before.id)]! + clipLen(before.clip!)) * px : 0;
                const left = Math.max(at, from), job = jobs[t.id], failed = job?.status === 'failed', takes = m.takes ? edit.making!.filter((o) => o.takes === m.takes).length : 1;
                from = left + 172;
                return (
                  <div key={t.id} className="ft-making" data-failed={failed || undefined} style={{ left }} title={m.prompt} data-testid="shot-making">
                    <p role={failed ? 'alert' : 'status'}>{failed ? job.error ?? 'This shot failed.' : job?.film ? 'Planning the film…' : `${job?.kind === 'image' ? 'Drawing' : 'Making'} shot ${i + 1}${takes > 1 ? `, ${takes} takes` : ''}…`}</p>
                    {failed ? <button type="button" onClick={() => onRetry(m)}>Retry</button> : null}
                    {failed || job?.film || job?.kind === 'image' || job?.model === 'eomd-motion' ? <button type="button" aria-label={failed ? 'Dismiss' : 'Stop'} title={failed ? 'Dismiss' : 'Stop'} onClick={() => onDismiss(t.id)}><Icon name="x" /></button> : null}
                  </div>
                );
              })}
            </div></div>
          ) : null}
          {row('film', 'Film', 'film', <>
            {clips.length ? null : <p className="ft-none">{any ? 'Shots you make or add go here.' : 'Describe a shot above, or drag clips, pictures and music here.'}</p>}
            {clips.map((c, i) => {
              const tile = tiles.find((t) => t.id === c.id), m = tile?.making, job = m ? jobs[m.id] : undefined, wide = clipLen(c) * px;
              const turn = i > 0 && (c.transition ?? 'none') !== 'none';
              return (
                <div key={c.id} role="button" tabIndex={0} aria-label={`Shot ${i + 1}`} className="ft-clip" data-id={c.id} data-on={selected === c.id || undefined} data-drag={gap?.id === c.id || undefined}
                  style={{ ...spot(begins[i]!, clipLen(c)), ...(gap?.id === c.id ? { transform: `translateX(${gap.dx}px)` } : {}) }} title={`${c.path.split('/').pop()} · ${clock(clipLen(c))}`}
                  onPointerDown={(e) => moveClip(e, c)} onKeyDown={(e) => { if (e.key === 'Enter') onSelect(c.id, begins[i]! + 0.001); }}>
                  <ClipFace root={root} clip={c} px={px} />
                  <small>{i + 1}{c.plan && c.kind === 'image' ? ` · Picture ${c.plan.seconds}s` : ''}{c.speed && c.speed !== 1 ? ` · ${c.speed}×` : ''}{c.muted ? ' · muted' : ''}{(c.takes?.length ?? 0) > 1 ? ` · ${c.takes!.length} takes` : ''}</small>
                  {m ? (
                    <div className="ft-over" onPointerDown={(e) => e.stopPropagation()}>
                      <p role={job?.status === 'failed' ? 'alert' : 'status'}>{job?.status === 'failed' ? job.error ?? 'This shot failed.' : job?.kind === 'image' ? 'Redrawing…' : 'Making the clip…'}</p>
                      {job?.status === 'failed' ? <><button type="button" disabled={busy} onClick={() => onRetry(m, c)}>Retry</button><button type="button" aria-label="Dismiss" title="Keep what is here" onClick={() => onDismiss(m.id)}><Icon name="x" /></button></> : null}
                    </div>
                  ) : wide > 110 && !(c.plan && c.kind === 'image') ? <button type="button" className="ft-extend" disabled={busy} title="Make the shot that comes next, starting from this one's last picture" onPointerDown={(e) => e.stopPropagation()} onClick={() => onExtend(c)}>Extend</button> : null}
                  <i className="ft-grip l" onPointerDown={(e) => trimClip(e, c, 'l')} /><i className="ft-grip r" onPointerDown={(e) => trimClip(e, c, 'r')} />
                  {i > 0 ? <button type="button" className="ft-turn" data-on={turn || undefined} title={turn ? TRANSITIONS.find((t) => t.id === c.transition)?.label : 'Add a transition'} aria-label={`Transition into shot ${i + 1}`} onPointerDown={(e) => e.stopPropagation()} onClick={() => onTransition(c.id)}><ArrowLeftRight size={10} /></button> : null}
                </div>
              );
            })}
            {gap ? <i className="ft-gap" style={{ left: (() => { const rest = clips.filter((c) => c.id !== gap.id); const at = rest[gap.to]; return at ? begins[clips.indexOf(at)]! * px : (begins.at(-1)! + clipLen(clips.at(-1)!)) * px; })() }} /> : null}
          </>, false, { onDrop: (e) => drop(e, 'film') })}
          {Array.from({ length: Math.max(soundRows, 1) }, (_, r) => row(`S${r}`, `Sound ${r + 1}`, 'sound', <>
            {!sounds.length && !soundTiles.length ? <p className="ft-none">Music and voices go here.</p> : null}
            {sounds.filter((s) => s.row === r).map((s) => {
              const long = s.loop ? Math.max(0.5, total - s.at) : s.end - s.start;
              return (
                <div key={s.id} role="button" tabIndex={0} className="ft-item" data-kind="sound" data-on={selected === s.id || undefined} data-muted={s.muted || undefined} style={spot(s.at, long)} data-id={s.id} title={s.path.split('/').pop()}
                  onPointerDown={(e) => moveItem(e, s)} onKeyDown={(e) => { if (e.key === 'Enter') onSelect(s.id); }}>
                  <Wave url={mediaUrl(root, s.path)} sound={s} px={px} seconds={long} />
                  <span>{s.path.split('/').pop()}{s.loop ? ' · repeats' : ''}</span>
                  {s.fadeIn ? <em className="ft-fade l" style={{ width: s.fadeIn * px }} /> : null}{s.fadeOut ? <em className="ft-fade r" style={{ width: s.fadeOut * px }} /> : null}
                  {s.loop ? null : handles(s)}
                </div>
              );
            })}
            {r === 0 ? soundTiles.map((m) => { const job = jobs[m.id], failed = job?.status === 'failed'; return (
              <div key={m.id} className="ft-making" data-failed={failed || undefined} style={{ left: m.sound!.at * px }} title={m.prompt}>
                <p role={failed ? 'alert' : 'status'}>{failed ? job.error ?? 'This sound failed.' : job?.kind === 'voice' ? 'Speaking…' : 'Making the song…'}</p>
                {failed ? <button type="button" onClick={() => onRetry(m)}>Retry</button> : null}
                <button type="button" aria-label={failed ? 'Dismiss' : 'Stop'} title={failed ? 'Dismiss' : 'Stop'} onClick={() => onDismiss(m.id)}><Icon name="x" /></button>
              </div>
            ); }) : null}
          </>, true))}
          {guide !== null ? <i className="ft-guide" style={{ left: HEAD + guide * px }} /> : null}
          {any ? <Playhead player={player} px={px} scroll={scroll} /> : null}
        </div>
      </div>
    </div>
  );
}

function Playhead({ player, px, scroll }: { readonly player: FilmPlayer; readonly px: number; readonly scroll: React.RefObject<HTMLDivElement | null> }) {
  const t = useFilmTime(player);
  useEffect(() => {
    const box = scroll.current;
    if (!box || !player.playing) return;
    const x = t * px - box.scrollLeft;
    if (x > box.clientWidth - HEAD - 30 || x < 0) box.scrollLeft = Math.max(0, t * px - 40);
  }, [t, px, player, scroll]);
  return <i className="ft-playhead" style={{ left: HEAD + t * px }} data-testid="film-playhead" />;
}

function TimelineBar({ player, edit, selected, history, commit, onUndo, onRedo, onDuplicate, onRemove, onSelect, snap, linked, onLinked, onSnap, onZoom, onFit }: {
  readonly player: FilmPlayer; readonly edit: CreativeEdit; readonly selected: string | null; readonly history: { readonly undo: boolean; readonly redo: boolean }; readonly commit: Commit;
  readonly onUndo: () => void; readonly onRedo: () => void; readonly onDuplicate: () => void; readonly onRemove: (id: string) => void; readonly onSelect: (id: string | null) => void;
  readonly snap: boolean; readonly linked: boolean; readonly onLinked: (on: boolean) => void; readonly onSnap: () => void; readonly onZoom: (by: number) => void; readonly onFit: () => void;
}) {
  const t = useFilmTime(player);
  const canCut = splitAt(edit, t, selected, () => 'x') !== edit;
  const split = () => { const id = newId(); commit((e) => splitAt(e, player.time, selected, () => id)); onSelect(id); };
  return (
    <div className="ft-bar" role="toolbar" aria-label="Timeline">
      <button type="button" className="icon-btn" disabled={!history.undo} onClick={onUndo} title="Undo (⌘Z)" aria-label="Undo"><Undo2 size={14} /></button>
      <button type="button" className="icon-btn" disabled={!history.redo} onClick={onRedo} title="Redo (⌘⇧Z)" aria-label="Redo"><Redo2 size={14} /></button>
      <i />
      <button type="button" className="btn small" disabled={!canCut} onClick={split} title="Split at the playhead (S)" data-testid="video-split-btn"><Scissors size={13} />Split</button>
      <button type="button" className="btn small ghost" disabled={!canCut} onClick={() => { commit((e) => trimAt(e, player.time, selected, 'start')); const here = clipAt(edit.clips, t); if (here && !edit.layers.some((l) => l.id === selected) && !edit.sounds.some((s) => s.id === selected)) player.seek(here.begin); }} title="Drop everything before the playhead ([)">Trim start</button>
      <button type="button" className="btn small ghost" disabled={!canCut} onClick={() => commit((e) => trimAt(e, player.time, selected, 'end'))} title="Drop everything after the playhead (])">Trim end</button>
      <i />
      <button type="button" className="icon-btn" disabled={!selected} onClick={onDuplicate} title="Duplicate (⌘D)" aria-label="Duplicate"><Copy size={13} /></button>
      <button type="button" className="icon-btn" disabled={!selected} onClick={() => selected && onRemove(selected)} title="Delete (⌫)" aria-label="Delete"><Icon name="trash" /></button>
      <span className="ft-space" />
      <button type="button" className="icon-btn" aria-pressed={snap} onClick={onSnap} title="Snap to edges (hold Option to skip)" aria-label="Snap to edges"><Magnet size={14} /></button>
      <button type="button" className="icon-btn" aria-pressed={linked} onClick={() => onLinked(!linked)} title="Titles and sounds move with their clip" aria-label="Titles and sounds move with their clip"><Link2 size={14} /></button>
      <i />
      <button type="button" className="icon-btn" title="Zoom out" aria-label="Zoom out" onClick={() => onZoom(1 / 1.3)}><ZoomOut size={14} /></button>
      <button type="button" className="icon-btn" title="Zoom in" aria-label="Zoom in" onClick={() => onZoom(1.3)}><ZoomIn size={14} /></button>
      <button type="button" className="icon-btn" title="Show the whole film" aria-label="Show the whole film" onClick={onFit}><Maximize2 size={13} /></button>
    </div>
  );
}
