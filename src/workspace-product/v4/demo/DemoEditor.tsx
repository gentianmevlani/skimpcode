/**
 * The demo editor: what the owner sees between Stop and Export. A live preview draws the take exactly as Export will
 * (render.ts drawScene), a timeline shows the trim, the cuts and the zoom shots, and every effect can change before the
 * video is made. Nothing is uploaded; captions are transcribed on this Mac.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';

import {
  addCut, addShot, captionsFromWords, isKept, keptSpans, MIN_SPAN, nextKept, outputDuration, removeCut, removeShot,
  setCaptionText, setCut, setShot, setTrim, type DemoEdit,
} from './edit';
import { GIF_MAX_SECONDS } from './gif';
import { layoutFor, type CursorStyle, type DemoAspect, type DemoBackground, type DemoCamera, type DemoSettings } from './production';
import { BACKGROUNDS, drawScene, loadMedia, prepareScene } from './render';
import { loadSoundBank, makeSoundBank, scheduleCues, type SoundBank } from './sounds';
import type { DemoRecorderState, EditableTake } from './use-demo-recorder';
import { narrationWav } from './captions';
import type { DemoTranscript } from '../../../../shared/demo-recorder';

const clock = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
const ASPECTS: readonly { value: DemoAspect; label: string; hint: string }[] = [
  { value: 'source', label: 'Original', hint: 'The shape of your screen' },
  { value: 'wide', label: '16:9', hint: 'YouTube, slides, websites' },
  { value: 'tall', label: '9:16', hint: 'Reels, Shorts, TikTok' },
  { value: 'square', label: '1:1', hint: 'Posts on social' },
];
const CURSORS: readonly { value: CursorStyle; label: string }[] = [{ value: 'halo', label: 'Halo' }, { value: 'large', label: 'Large' }, { value: 'system', label: 'As is' }];
const CAMERAS: readonly { value: DemoCamera; label: string }[] = [{ value: 'circle', label: 'Circle' }, { value: 'square', label: 'Square' }, { value: 'off', label: 'Hide' }];
type Tab = 'look' | 'motion' | 'captions';
type Drag = { kind: 'shot' | 'cut' | 'trim-start' | 'trim-end' | 'seek'; index: number; edge: 'move' | 'start' | 'end'; x0: number; start: number; end: number };

export function DemoEditor({ take, recorder, transcribe, onDiscard }: {
  take: EditableTake;
  recorder: DemoRecorderState;
  /** Local transcription of the narration; absent when this build has none. */
  transcribe?: (wav: Uint8Array) => Promise<DemoTranscript>;
  onDiscard: () => void;
}) {
  const [settings, setSettings] = useState<DemoSettings>(() => ({ ...take.settings, camera: take.camera ? (take.settings.camera === 'off' ? 'circle' : take.settings.camera) : 'off' }));
  const [edit, setEdit] = useState<DemoEdit>(take.edit);
  const [t, setT] = useState(take.edit.trimStart);
  const [playing, setPlaying] = useState(false);
  const [selected, setSelected] = useState<{ kind: 'shot' | 'cut' | 'caption'; index: number } | null>(null);
  const [tab, setTab] = useState<Tab>('look');
  const [captionState, setCaptionState] = useState<{ phase: 'idle' | 'working' | 'failed'; message?: string }>({ phase: 'idle' });
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const cam = useRef<HTMLVideoElement | null>(null);
  const bar = useRef<HTMLDivElement | null>(null);
  const raf = useRef(0);
  const audio = useRef<{ ctx: AudioContext; bank: SoundBank } | null>(null);
  const stopCues = useRef<() => void>(() => {});
  const [ready, setReady] = useState(false);
  const drag = useRef<Drag | null>(null);

  const scene = useMemo(() => prepareScene(take.events, take.duration, settings, edit), [take, settings, edit]);
  const sceneRef = useRef(scene); sceneRef.current = scene;
  const editRef = useRef(edit); editRef.current = edit;
  const set = <K extends keyof DemoSettings>(key: K, value: DemoSettings[K]) => setSettings(s => ({ ...s, [key]: value }));

  const draw = useCallback(() => {
    const v = video.current, c = canvas.current;
    if (!v || !c || !v.videoWidth) return;
    const s = sceneRef.current.settings;
    const layout = layoutFor(v.videoWidth, v.videoHeight, s.frame, s);
    if (c.width !== layout.width || c.height !== layout.height) { c.width = layout.width; c.height = layout.height; }
    const g = c.getContext('2d', { alpha: false });
    if (!g) return;
    const time = Math.min(take.duration, v.currentTime);
    const k = cam.current;
    if (k && take.camera && v.paused) { const want = time - take.camera.offset; if (want >= 0 && Math.abs(k.currentTime - want) > 0.05) k.currentTime = want; }
    drawScene(g, v, layout, sceneRef.current, time, k);
  }, [take]);

  // Load the take (and the webcam) once; a MediaRecorder WebM needs one seek to the end before it knows its length.
  useEffect(() => {
    const v = video.current;
    if (!v) return undefined;
    let live = true;
    void (async () => {
      try {
        await loadMedia(v);
        if (cam.current) await loadMedia(cam.current).catch(() => undefined);
        if (!live) return;
        v.currentTime = take.edit.trimStart;
        setReady(true);
      } catch { /* the preview stays blank; Export reports the problem */ }
    })();
    const onSeeked = () => { draw(); };
    v.addEventListener('seeked', onSeeked);
    return () => { live = false; v.removeEventListener('seeked', onSeeked); };
  }, [take, draw]);

  useEffect(() => { if (ready && video.current?.paused) draw(); }, [ready, scene, draw]);

  const pause = useCallback(() => {
    cancelAnimationFrame(raf.current);
    video.current?.pause(); cam.current?.pause();
    stopCues.current(); stopCues.current = () => {};
    setPlaying(false);
  }, []);

  const startCues = useCallback(() => {
    stopCues.current();
    const v = video.current;
    const cues = sceneRef.current.cues;
    if (!v || !cues.length) return;
    if (!audio.current) {
      // The synthesised set plays until the recorded sounds have loaded, then they take over.
      const ctx = new AudioContext();
      const slot = { ctx, bank: makeSoundBank(ctx) };
      audio.current = slot;
      void loadSoundBank(ctx).then((bank) => { slot.bank = bank; });
    }
    const { ctx, bank } = audio.current;
    void ctx.resume().catch(() => undefined);
    const span = keptSpans(editRef.current).find(s => v.currentTime >= s.start - 1e-3 && v.currentTime < s.end);
    if (!span) return;
    stopCues.current = scheduleCues(ctx, bank, cues.filter(c => c.t >= v.currentTime && c.t < span.end), ctx.currentTime - v.currentTime, ctx.destination);
  }, []);

  const loop = useCallback(() => {
    const v = video.current;
    if (!v) return;
    const now = v.currentTime;
    const e = editRef.current;
    if (!isKept(e, now)) {
      const next = nextKept(e, now);
      if (next === null) { pause(); v.currentTime = e.trimEnd; setT(e.trimEnd); return; }
      v.currentTime = next;
      if (cam.current && take.camera) cam.current.currentTime = Math.max(0, next - take.camera.offset);
      startCues();
    }
    const k = cam.current;
    if (k && take.camera) {
      const want = v.currentTime - take.camera.offset;
      if (want >= 0 && k.paused) void k.play().catch(() => undefined);
      if (want >= 0 && Math.abs(k.currentTime - want) > 0.2) k.currentTime = want;
    }
    draw();
    setT(v.currentTime);
    raf.current = requestAnimationFrame(loop);
  }, [draw, pause, startCues, take]);

  const play = useCallback(async () => {
    const v = video.current;
    if (!v) return;
    const e = editRef.current;
    let from = nextKept(e, v.currentTime);
    if (from === null || v.currentTime >= e.trimEnd - 0.05) from = e.trimStart;
    if (Math.abs(from - v.currentTime) > 1e-3) v.currentTime = from;
    try { await v.play(); } catch { return; }
    setPlaying(true);
    startCues();
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(loop);
  }, [loop, startCues]);

  useEffect(() => () => { cancelAnimationFrame(raf.current); stopCues.current(); void audio.current?.ctx.close().catch(() => undefined); }, []);

  const seek = (time: number) => {
    const v = video.current;
    if (!v) return;
    const to = Math.min(take.duration, Math.max(0, time));
    v.currentTime = to; setT(to);
    if (!v.paused) startCues();
  };

  // ── Timeline dragging ──
  const secondsPerPixel = () => take.duration / Math.max(1, bar.current?.getBoundingClientRect().width ?? 1);
  const timeAt = (clientX: number) => {
    const r = bar.current?.getBoundingClientRect();
    if (!r) return 0;
    return Math.min(take.duration, Math.max(0, ((clientX - r.left) / r.width) * take.duration));
  };
  const begin = (e: ReactPointerEvent, d: Omit<Drag, 'x0'>) => {
    e.stopPropagation(); e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    drag.current = { ...d, x0: e.clientX };
    if (d.kind === 'shot' || d.kind === 'cut') setSelected({ kind: d.kind, index: d.index });
    if (d.kind === 'seek') { pause(); seek(timeAt(e.clientX)); }
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'seek') { seek(timeAt(e.clientX)); return; }
    const dt = (e.clientX - d.x0) * secondsPerPixel();
    const start = d.edge === 'end' ? d.start : d.start + dt;
    const end = d.edge === 'start' ? d.end : d.end + dt;
    if (d.kind === 'shot') setEdit(cur => setShot(cur, d.index, { start, end }));
    else if (d.kind === 'cut') setEdit(cur => setCut(cur, d.index, start, end));
    else if (d.kind === 'trim-start') setEdit(cur => setTrim(cur, d.start + dt, cur.trimEnd, take.duration));
    else if (d.kind === 'trim-end') setEdit(cur => setTrim(cur, cur.trimStart, d.end + dt, take.duration));
  };
  const end = () => { drag.current = null; };
  const pct = (s: number) => `${(s / Math.max(0.001, take.duration)) * 100}%`;
  const width = (a: number, b: number) => `${(Math.max(0, b - a) / Math.max(0.001, take.duration)) * 100}%`;

  const zoomHere = () => {
    const next = addShot(edit, t, scene.cursor(t), take.duration);
    if (next === edit) return;
    setEdit(next);
    const index = next.shots.findIndex(s => t >= s.start && t < s.end);
    if (index >= 0) setSelected({ kind: 'shot', index });
  };
  const cutHere = () => {
    const next = addCut(edit, t, 2);
    setEdit(next);
    const index = next.cuts.findIndex(c => t >= c.start - 1e-3 && t < c.end);
    if (index >= 0) setSelected({ kind: 'cut', index });
  };
  const removeSelected = () => {
    if (!selected) return;
    if (selected.kind === 'shot') setEdit(cur => removeShot(cur, selected.index));
    if (selected.kind === 'cut') setEdit(cur => removeCut(cur, selected.index));
    setSelected(null);
  };

  const makeCaptions = async () => {
    if (!transcribe) return;
    setCaptionState({ phase: 'working' });
    try {
      const wav = await narrationWav(take.blob);
      const result = await transcribe(wav);
      if (!result.ok) { setCaptionState({ phase: 'failed', message: result.message }); return; }
      const captions = captionsFromWords(result.value.words);
      if (!captions.length) { setCaptionState({ phase: 'failed', message: 'No speech was heard in the narration.' }); return; }
      setEdit(cur => ({ ...cur, captions }));
      set('captions', true);
      setCaptionState({ phase: 'idle' });
    } catch (error) {
      setCaptionState({ phase: 'failed', message: error instanceof Error ? error.message : 'Captions could not be made.' });
    }
  };

  const length = outputDuration(edit);
  const shot = selected?.kind === 'shot' ? edit.shots[selected.index] : undefined;
  const exporting = recorder.phase.name === 'producing';
  const gifTooLong = length > GIF_MAX_SECONDS;

  return (
    <section className="aw-show aw-rec aw-ed" role="group" aria-label="Edit your demo" tabIndex={-1}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('input, textarea')) return;
        if (e.key === ' ') { e.preventDefault(); if (playing) pause(); else void play(); }
        if ((e.key === 'Backspace' || e.key === 'Delete') && selected && selected.kind !== 'caption') { e.preventDefault(); removeSelected(); }
      }}>
      <p className="aw-show__head">Edit your demo · {clock(length)}</p>
      {recorder.inputsProblem ? <p className="aw-notice" role="status" data-tone="warn"><span>{recorder.inputsProblem}</span></p> : null}
      <div className="aw-ed__stage">
        <canvas ref={canvas} className="aw-ed__preview" aria-label="Preview of the finished video" onClick={() => (playing ? pause() : void play())} />
        <video ref={video} src={take.url} muted={!take.narration} playsInline preload="auto" hidden />
        {take.camera ? <video ref={cam} src={take.camera.url} muted playsInline preload="auto" hidden /> : null}
      </div>

      <div className="aw-ed__transport">
        <button type="button" className="aw-show-btn aw-ed__play" aria-label={playing ? 'Pause' : 'Play'} onClick={() => (playing ? pause() : void play())} disabled={!ready}>
          {playing
            ? <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3" width="3" height="10" rx="0.6" fill="currentColor" /><rect x="9.5" y="3" width="3" height="10" rx="0.6" fill="currentColor" /></svg>
            : <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 3.2v9.6L12.8 8z" fill="currentColor" /></svg>}
        </button>
        <span className="aw-ed__time">{clock(t)} / {clock(take.duration)}</span>
        <span className="aw-ed__spacer" />
        <button type="button" className="aw-show-btn" onClick={zoomHere} title="Add a zoom shot at the playhead">Zoom here</button>
        <button type="button" className="aw-show-btn" onClick={cutHere} title="Remove two seconds from the playhead; drag its edges to change what is removed">Cut here</button>
        <button type="button" className="aw-show-btn" onClick={() => setEdit(cur => setTrim(cur, t, cur.trimEnd, take.duration))} title="The video starts at the playhead">Start here</button>
        <button type="button" className="aw-show-btn" onClick={() => setEdit(cur => setTrim(cur, cur.trimStart, t, take.duration))} title="The video ends at the playhead">End here</button>
      </div>

      <div className="aw-ed__timeline" onPointerMove={move} onPointerUp={end} onPointerCancel={end}>
        <span className="aw-ed__lane-label">Take</span>
        <div className="aw-ed__lane aw-ed__lane--take" ref={bar} role="slider" aria-label="Playhead" aria-valuemin={0} aria-valuemax={take.duration} aria-valuenow={t} aria-valuetext={clock(t)} tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') seek(t + 1 / 30 * (e.shiftKey ? 30 : 3)); if (e.key === 'ArrowLeft') seek(t - 1 / 30 * (e.shiftKey ? 30 : 3)); }}
          onPointerDown={(e) => begin(e, { kind: 'seek', index: -1, edge: 'move', start: 0, end: 0 })}>
          <i className="aw-ed__out" style={{ left: 0, width: pct(edit.trimStart) }} />
          <i className="aw-ed__out" style={{ left: pct(edit.trimEnd), right: 0 }} />
          {edit.cuts.map((c, i) => (
            <i key={`c${i}`} className="aw-ed__cut" data-selected={selected?.kind === 'cut' && selected.index === i || undefined} style={{ left: pct(c.start), width: width(c.start, c.end) }}
              title={`Cut ${clock(c.start)}–${clock(c.end)}. Drag to move, drag an edge to resize, Delete to remove`}
              onPointerDown={(e) => begin(e, { kind: 'cut', index: i, edge: 'move', start: c.start, end: c.end })}>
              <b className="aw-ed__edge" data-edge="start" onPointerDown={(e) => begin(e, { kind: 'cut', index: i, edge: 'start', start: c.start, end: c.end })} />
              <b className="aw-ed__edge" data-edge="end" onPointerDown={(e) => begin(e, { kind: 'cut', index: i, edge: 'end', start: c.start, end: c.end })} />
            </i>
          ))}
          <b className="aw-ed__trim" data-edge="start" style={{ left: pct(edit.trimStart) }} aria-label="Trim start" title="Drag to trim the start"
            onPointerDown={(e) => begin(e, { kind: 'trim-start', index: -1, edge: 'start', start: edit.trimStart, end: edit.trimEnd })} />
          <b className="aw-ed__trim" data-edge="end" style={{ left: pct(edit.trimEnd) }} aria-label="Trim end" title="Drag to trim the end"
            onPointerDown={(e) => begin(e, { kind: 'trim-end', index: -1, edge: 'end', start: edit.trimStart, end: edit.trimEnd })} />
          <i className="aw-ed__head" style={{ left: pct(t) }} />
        </div>
        <span className="aw-ed__lane-label">Zoom</span>
        <div className="aw-ed__lane aw-ed__lane--zoom" data-off={!settings.zoomOnClick || undefined} onPointerDown={(e) => begin(e, { kind: 'seek', index: -1, edge: 'move', start: 0, end: 0 })}>
          {edit.shots.map((s, i) => (
            <i key={`s${i}`} className="aw-ed__shot" data-selected={selected?.kind === 'shot' && selected.index === i || undefined} style={{ left: pct(s.start), width: width(s.start, s.end) }}
              title={`Zoom ${(s.scale ?? settings.zoomScale).toFixed(1)}× from ${clock(s.start)}. Drag to move, drag an edge to resize, Delete to remove`}
              onPointerDown={(e) => begin(e, { kind: 'shot', index: i, edge: 'move', start: s.start, end: s.end })}>
              <span>{(s.scale ?? settings.zoomScale).toFixed(1)}×</span>
              <b className="aw-ed__edge" data-edge="start" onPointerDown={(e) => begin(e, { kind: 'shot', index: i, edge: 'start', start: s.start, end: s.end })} />
              <b className="aw-ed__edge" data-edge="end" onPointerDown={(e) => begin(e, { kind: 'shot', index: i, edge: 'end', start: s.start, end: s.end })} />
            </i>
          ))}
          <i className="aw-ed__head" style={{ left: pct(t) }} />
        </div>
        {settings.captions && edit.captions.length ? <>
          <span className="aw-ed__lane-label">Text</span>
          <div className="aw-ed__lane aw-ed__lane--text" onPointerDown={(e) => begin(e, { kind: 'seek', index: -1, edge: 'move', start: 0, end: 0 })}>
            {edit.captions.map((c, i) => <i key={`t${i}`} className="aw-ed__caption" style={{ left: pct(c.start), width: width(c.start, c.end) }} title={c.text} />)}
            <i className="aw-ed__head" style={{ left: pct(t) }} />
          </div>
        </> : null}
      </div>

      {shot && selected?.kind === 'shot' ? (
        <div className="aw-rec__row aw-ed__selection" role="group" aria-label="Selected zoom shot">
          <span>Shot</span>
          <input type="range" min={1.2} max={3.5} step={0.1} value={shot.scale ?? settings.zoomScale} aria-label="Zoom for this shot"
            onChange={(e) => setEdit(cur => setShot(cur, selected.index, { scale: Number(e.target.value) }))} />
          <span className="aw-rec__value">{(shot.scale ?? settings.zoomScale).toFixed(1)}×</span>
          <button type="button" className="aw-show-btn" onClick={removeSelected}>Remove zoom</button>
        </div>
      ) : null}
      {selected?.kind === 'cut' && edit.cuts[selected.index] ? (
        <div className="aw-rec__row aw-ed__selection" role="group" aria-label="Selected cut">
          <span>Cut</span>
          <span>{clock(edit.cuts[selected.index]!.start)}–{clock(edit.cuts[selected.index]!.end)} is left out</span>
          <span className="aw-ed__spacer" />
          <button type="button" className="aw-show-btn" onClick={removeSelected}>Keep this part</button>
        </div>
      ) : null}

      <div className="aw-act__tabs" role="tablist" aria-label="Editor panels">
        {([['look', 'Look'], ['motion', 'Camera & sound'], ['captions', 'Captions']] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" className="aw-show-btn" aria-selected={tab === id} aria-pressed={tab === id} onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>

      {tab === 'look' ? (
        <div className="aw-ed__panel" role="tabpanel" aria-label="Look">
          <div className="aw-rec__row">
            <span>Shape</span>
            <div className="aw-act__tabs" role="radiogroup" aria-label="Shape">
              {ASPECTS.map(a => <button key={a.value} type="button" role="radio" className="aw-show-btn" title={a.hint} aria-checked={settings.aspect === a.value} aria-pressed={settings.aspect === a.value} onClick={() => set('aspect', a.value)}>{a.label}</button>)}
            </div>
          </div>
          <div className="aw-rec__row">
            <span>Frame</span>
            <button type="button" className="aw-show-btn" aria-pressed={settings.frame} onClick={() => set('frame', !settings.frame)}>{settings.frame ? 'On' : 'Off'}</button>
            {settings.frame ? (
              <div className="aw-ed__swatches" role="radiogroup" aria-label="Background">
                {(Object.keys(BACKGROUNDS) as DemoBackground[]).map(b => (
                  <button key={b} type="button" role="radio" aria-checked={settings.background === b} aria-label={b} title={b[0]!.toUpperCase() + b.slice(1)}
                    className="aw-ed__swatch" style={{ background: `linear-gradient(135deg, ${BACKGROUNDS[b].join(', ')})` }} onClick={() => set('background', b)} />
                ))}
              </div>
            ) : null}
          </div>
          {settings.frame ? <>
            <label className="aw-rec__row"><span>Padding</span>
              <input type="range" min={0} max={0.15} step={0.005} value={settings.padding} onChange={(e) => set('padding', Number(e.target.value))} />
              <span className="aw-rec__value">{Math.round(settings.padding * 100)}%</span></label>
            <label className="aw-rec__row"><span>Corners</span>
              <input type="range" min={0} max={0.05} step={0.002} value={settings.corners} onChange={(e) => set('corners', Number(e.target.value))} />
              <span className="aw-rec__value">{Math.round(settings.corners * 1000)}</span></label>
          </> : null}
          {take.camera ? (
            <div className="aw-rec__row">
              <span>Webcam</span>
              <div className="aw-act__tabs" role="radiogroup" aria-label="Webcam">
                {CAMERAS.map(c => <button key={c.value} type="button" role="radio" className="aw-show-btn" aria-checked={settings.camera === c.value} aria-pressed={settings.camera === c.value} onClick={() => set('camera', c.value)}>{c.label}</button>)}
              </div>
            </div>
          ) : null}
          <div className="aw-rec__row">
            <span>Keys</span>
            <button type="button" className="aw-show-btn" aria-pressed={settings.showKeys} title="Show keyboard shortcuts such as ⌘C on screen. Plain typing is never shown" onClick={() => set('showKeys', !settings.showKeys)}>Show shortcuts</button>
            {settings.showKeys && !take.events.some(e => e.kind === 'key' && e.combo) ? <span className="aw-show__fine">No shortcuts were pressed in this take.</span> : null}
          </div>
        </div>
      ) : null}

      {tab === 'motion' ? (
        <div className="aw-ed__panel" role="tabpanel" aria-label="Camera and sound">
          <div className="aw-rec__toggles" role="group" aria-label="Effects">
            {([['zoomOnClick', 'Zoom'], ['spotlight', 'Spotlight'], ['clickSounds', 'Click sounds'], ['typingSounds', 'Typing sounds']] as const).map(([key, label]) => (
              <button key={key} type="button" className="aw-show-btn" aria-pressed={settings[key]} onClick={() => set(key, !settings[key])}>{label}</button>
            ))}
          </div>
          {settings.zoomOnClick ? (
            <label className="aw-rec__row"><span>Zoom</span>
              <input type="range" min={1.2} max={3} step={0.1} value={settings.zoomScale} onChange={(e) => set('zoomScale', Number(e.target.value))} aria-valuetext={`${settings.zoomScale.toFixed(1)} times`} />
              <span className="aw-rec__value">{settings.zoomScale.toFixed(1)}×</span></label>
          ) : null}
          <div className="aw-rec__row">
            <span>Cursor</span>
            <div className="aw-act__tabs" role="radiogroup" aria-label="Cursor">
              {CURSORS.map(c => <button key={c.value} type="button" role="radio" className="aw-show-btn" aria-checked={settings.cursor === c.value} aria-pressed={settings.cursor === c.value} onClick={() => set('cursor', c.value)}>{c.label}</button>)}
            </div>
          </div>
          <p className="aw-show__fine">{edit.shots.length} zoom {edit.shots.length === 1 ? 'shot' : 'shots'}. Drag a shot to move it, drag its edges to resize it, or press Zoom here to add one.</p>
        </div>
      ) : null}

      {tab === 'captions' ? (
        <div className="aw-ed__panel" role="tabpanel" aria-label="Captions">
          {!take.narration ? <p className="aw-show__fine">This take has no narration. Turn on Narration before recording to get captions.</p>
            : !transcribe ? <p className="aw-show__fine">Captions need the local transcriber, which this build does not have.</p>
              : <>
                <div className="aw-rec__row">
                  <span>Captions</span>
                  <button type="button" className="aw-show-btn" aria-pressed={settings.captions} disabled={!edit.captions.length} onClick={() => set('captions', !settings.captions)}>{settings.captions ? 'Shown' : 'Hidden'}</button>
                  <button type="button" className="aw-show-btn" disabled={captionState.phase === 'working'} onClick={() => void makeCaptions()}>
                    {captionState.phase === 'working' ? 'Transcribing on this Mac…' : edit.captions.length ? 'Transcribe again' : 'Make captions'}
                  </button>
                </div>
                {captionState.phase === 'failed' ? <p className="aw-notice" role="alert" data-tone="warn"><span>{captionState.message}</span></p> : null}
                {edit.captions.length ? (
                  <ol className="aw-ed__captions" aria-label="Caption lines">
                    {edit.captions.map((c, i) => (
                      <li key={`${c.start}-${i}`} data-active={t >= c.start && t < c.end || undefined}>
                        <button type="button" className="aw-ed__caption-time" onClick={() => { pause(); seek(c.start + 0.01); }}>{clock(c.start)}</button>
                        <input defaultValue={c.text} aria-label={`Caption at ${clock(c.start)}`} onBlur={(e) => { if (e.target.value !== c.text) setEdit(cur => setCaptionText(cur, i, e.target.value)); }} />
                      </li>
                    ))}
                  </ol>
                ) : <p className="aw-show__fine">SkimpCode transcribes your narration on this Mac and burns the words into the video. You can fix any line before exporting.</p>}
              </>}
        </div>
      ) : null}

      <div className="aw-show__actions">
        <button type="button" data-primary disabled={exporting || length < MIN_SPAN} onClick={() => { pause(); void recorder.exportVideo(settings, edit, 'video'); }}>Export video</button>
        <button type="button" disabled={exporting || gifTooLong || length < MIN_SPAN} title={gifTooLong ? `A GIF can be at most ${GIF_MAX_SECONDS} seconds` : 'A silent, looping GIF, 800 pixels wide'} onClick={() => { pause(); void recorder.exportVideo(settings, edit, 'gif'); }}>Export GIF</button>
        <button type="button" onClick={() => { pause(); onDiscard(); }}>Discard</button>
      </div>
    </section>
  );
}
