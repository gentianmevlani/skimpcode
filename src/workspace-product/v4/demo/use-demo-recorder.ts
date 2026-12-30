/**
 * The capsule's demo recorder: count down, record, stop, have SkimpCode produce the video, then watch and save it.
 *
 * Main arms one screen source and logs the cursor, clicks and key presses (shared/demo-recorder.ts). This hook records the
 * pixels with getDisplayMedia (and the microphone, when narration is on, and the webcam, when its bubble is on), stops on
 * the Stop button, on the summon shortcut (SkimpCode steps aside during a whole-screen take, so the shortcut is how the owner gets
 * back), or at the length cap. The take then opens in the editor (DemoEditor.tsx): every effect, the trim, cuts, zoom shots
 * and captions can change before Export hands it to render.ts. Nothing is sent anywhere; Save writes one file where the
 * owner picks.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { DEMO_MAX_TAKE_MS, type DemoBridge, type DemoEvent, type DemoTarget, type KeySound } from '../../../../shared/demo-recorder';
import { initialEdit, type DemoEdit } from './edit';
import { DEFAULT_DEMO_SETTINGS, onTakeTimeline, type DemoSettings, type TakeEvent } from './production';
import { produceDemo, type Produced } from './render';

/** A finished take, kept in the page while the owner edits it. */
export interface EditableTake {
  readonly blob: Blob;
  readonly url: string;
  readonly events: readonly TakeEvent[];
  readonly duration: number;
  /** Whether the take has the microphone in it. */
  readonly narration: boolean;
  /** The webcam, recorded beside the take; `offset` is how many seconds after the take it started. */
  readonly camera: { readonly blob: Blob; readonly url: string; readonly offset: number } | null;
  /** The edit as the owner left it, so Back to editing resumes it. */
  readonly edit: DemoEdit;
  readonly settings: DemoSettings;
}

export type DemoPhase =
  | { readonly name: 'idle' }
  | { readonly name: 'countdown'; readonly n: number }
  | { readonly name: 'recording'; readonly startedAt: number; readonly target: DemoTarget }
  | { readonly name: 'editing'; readonly take: EditableTake }
  | { readonly name: 'producing'; readonly progress: number; readonly take: EditableTake }
  | { readonly name: 'ready'; readonly video: Produced; readonly url: string; readonly saved: string | null; readonly take: EditableTake }
  | { readonly name: 'failed'; readonly message: string };

const SETTINGS_KEY = 'islx.demo-recorder';
export function readDemoSettings(): DemoSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null') as Partial<DemoSettings> | null;
    return raw && typeof raw === 'object' ? { ...DEFAULT_DEMO_SETTINGS, ...raw } : DEFAULT_DEMO_SETTINGS;
  } catch { return DEFAULT_DEMO_SETTINGS; }
}
export function writeDemoSettings(s: DemoSettings): void {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* settings last until the page closes */ }
}

/** A key's sound class, from the page's own keydown (window takes without the system-wide log). Never the key itself. */
export function keySound(key: string): KeySound {
  if (key === ' ') return 'space';
  if (key === 'Enter') return 'return';
  if (key === 'Backspace' || key === 'Delete') return 'delete';
  return 'key';
}

const RAW_TYPES = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

interface Take {
  readonly recorder: MediaRecorder;
  readonly streams: MediaStream[];
  readonly chunks: Blob[];
  readonly pageEvents: DemoEvent[];
  readonly startedAt: number;
  readonly done: Promise<void>;
  readonly detach: () => void;
  readonly narration: boolean;
  readonly camera: { readonly recorder: MediaRecorder; readonly chunks: Blob[]; readonly done: Promise<void>; readonly startedAt: number } | null;
}

interface RecordingLease {
  cancelled: boolean;
  starting: boolean;
  stopping: boolean;
  armed: boolean;
  cleanup: Promise<void> | null;
}
/** One producer per renderer, including Work's parallel panes and the global capsule. */
let recordingLease: RecordingLease | null = null;

export function useDemoRecorder(bridge: { demo?: DemoBridge; /** The stop shortcut was pressed. */ onSummon(listener: () => void): () => void }) {
  const [phase, setPhase] = useState<DemoPhase>({ name: 'idle' });
  const [inputsProblem, setInputsProblem] = useState<string | null>(null);
  const take = useRef<Take | null>(null);
  const settingsRef = useRef<DemoSettings>(DEFAULT_DEMO_SETTINGS);
  const abort = useRef<AbortController | null>(null);
  const urlRef = useRef<string | null>(null);
  const takeUrls = useRef<string[]>([]);
  const leaseRef = useRef<RecordingLease | null>(null);
  const mounted = useRef(true);
  const alive = (lease: RecordingLease) => mounted.current && !lease.cancelled && leaseRef.current === lease;
  const release = (lease: RecordingLease) => {
    if (recordingLease === lease) recordingLease = null;
    if (leaseRef.current === lease) leaseRef.current = null;
  };
  const dropVideo = () => { if (urlRef.current) URL.revokeObjectURL(urlRef.current); urlRef.current = null; };
  const dropTake = () => { for (const u of takeUrls.current) URL.revokeObjectURL(u); takeUrls.current = []; };
  const stopTracks = (streams: readonly MediaStream[]) => { for (const stream of streams) for (const track of stream.getTracks()) track.stop(); };
  const cleanupMain = (lease: RecordingLease): Promise<void> => {
    if (lease.cleanup) return lease.cleanup;
    if (!lease.armed || !bridge.demo) return Promise.resolve();
    lease.armed = false;
    lease.cleanup = bridge.demo.stop().catch(() => undefined).then(async () => { await bridge.demo?.produced().catch(() => undefined); });
    return lease.cleanup;
  };

  const stop = useCallback(async () => {
    const t = take.current, lease = leaseRef.current, demo = bridge.demo;
    if (!t || !lease || lease.stopping || !demo) return;
    lease.stopping = true;
    take.current = null;
    t.detach();
    const duration = (Date.now() - t.startedAt) / 1000;
    if (t.recorder.state !== 'inactive') t.recorder.stop();
    if (t.camera && t.camera.recorder.state !== 'inactive') t.camera.recorder.stop();
    await t.done;
    if (t.camera) await t.camera.done;
    stopTracks(t.streams);
    const log = await demo.stop().catch(() => ({ ok: false as const, message: '' }));
    lease.armed = false;
    try {
      if (!alive(lease)) return;
      const raw = new Blob(t.chunks, { type: t.chunks[0]?.type || 'video/webm' });
      if (!raw.size || duration < 0.5) { setPhase({ name: 'failed', message: 'The take was too short to make a video.' }); return; }
      const events = onTakeTimeline([...(log.ok ? log.value.events : []), ...t.pageEvents], t.startedAt, duration);
      dropTake();
      const url = URL.createObjectURL(raw);
      const camBlob = t.camera && t.camera.chunks.length ? new Blob(t.camera.chunks, { type: t.camera.chunks[0]!.type || 'video/webm' }) : null;
      const camUrl = camBlob ? URL.createObjectURL(camBlob) : null;
      takeUrls.current = camUrl ? [url, camUrl] : [url];
      setPhase({ name: 'editing', take: {
        blob: raw, url, events, duration, narration: t.narration,
        camera: camBlob && camUrl ? { blob: camBlob, url: camUrl, offset: (t.camera!.startedAt - t.startedAt) / 1000 } : null,
        edit: initialEdit(events, duration), settings: settingsRef.current,
      } });
    } finally {
      await demo.produced().catch(() => undefined);
      release(lease);
    }
  }, [bridge]);

  const record = useCallback(async (settings: DemoSettings, target: DemoTarget) => {
    const demo = bridge.demo;
    if (!demo || leaseRef.current) return;
    if (recordingLease) { setPhase({ name: 'failed', message: 'A demo is already active in another panel. Stop or cancel it first.' }); return; }
    const lease: RecordingLease = { cancelled: false, starting: true, stopping: false, armed: false, cleanup: null };
    recordingLease = lease; leaseRef.current = lease;
    settingsRef.current = settings;
    writeDemoSettings(settings); dropVideo(); setInputsProblem(null);
    const streams: MediaStream[] = [];
    let handedOff = false;
    try {
      for (const n of [3, 2, 1]) {
        if (!alive(lease)) return;
        setPhase({ name: 'countdown', n });
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
      if (!alive(lease)) return;
      const started = await demo.start({ target });
      if (!started.ok) throw new Error(started.message);
      lease.armed = true;
      if (!alive(lease)) return;
      if (!started.value.inputs) setInputsProblem(started.value.inputsProblem);
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 60 }, audio: false });
      streams.push(screen);
      if (!alive(lease)) return;
      if (settings.narration) {
        try { streams.push(await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })); }
        catch { if (alive(lease)) setInputsProblem('The microphone is off, so this take has no narration.'); }
      }
      let cameraStream: MediaStream | null = null;
      if (settings.camera !== 'off') {
        try { cameraStream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, audio: false }); }
        catch { if (alive(lease)) setInputsProblem('The camera is off, so this take has no webcam bubble.'); }
      }
      if (!alive(lease)) { if (cameraStream) stopTracks([cameraStream]); return; }
      const combined = new MediaStream(streams.flatMap(stream => stream.getTracks()));
      const narration = streams.length > 1;
      if (cameraStream) streams.push(cameraStream);
      const mimeType = RAW_TYPES.find(type => MediaRecorder.isTypeSupported(type));
      const recorder = new MediaRecorder(combined, { ...(mimeType ? { mimeType } : {}), videoBitsPerSecond: 16_000_000 });
      const chunks: Blob[] = [];
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      const done = new Promise<void>(resolve => { recorder.onstop = () => resolve(); });
      const pageEvents: DemoEvent[] = [];
      const listen = target === 'window' && !started.value.inputs;
      const onPointer = (event: PointerEvent) => pageEvents.push({ kind: 'click', t: Date.now(), x: event.clientX / window.innerWidth, y: event.clientY / window.innerHeight, button: event.button === 2 ? 'right' : 'left' });
      const onKey = (event: KeyboardEvent) => { if (!event.repeat) pageEvents.push({ kind: 'key', t: Date.now(), sound: keySound(event.key) }); };
      const startedAt = await new Promise<number>((resolve, reject) => {
        recorder.onstart = () => resolve(Date.now());
        recorder.onerror = () => reject(new Error('The screen recorder could not start.'));
        recorder.start(1000);
      });
      if (!alive(lease)) { if (recorder.state !== 'inactive') recorder.stop(); return; }
      let camera: Take['camera'] = null;
      if (cameraStream) {
        const camType = RAW_TYPES.find(type => MediaRecorder.isTypeSupported(type));
        const camRecorder = new MediaRecorder(cameraStream, { ...(camType ? { mimeType: camType } : {}), videoBitsPerSecond: 4_000_000 });
        const camChunks: Blob[] = [];
        camRecorder.ondataavailable = event => { if (event.data.size) camChunks.push(event.data); };
        const camDone = new Promise<void>(resolve => { camRecorder.onstop = () => resolve(); });
        const camStartedAt = await new Promise<number>(resolve => { camRecorder.onstart = () => resolve(Date.now()); camRecorder.onerror = () => resolve(Date.now()); camRecorder.start(1000); });
        camera = { recorder: camRecorder, chunks: camChunks, done: camDone, startedAt: camStartedAt };
      }
      if (listen) { window.addEventListener('pointerdown', onPointer, true); window.addEventListener('keydown', onKey, true); }
      const ended = () => void stop();
      const screenTrack = streams[0]!.getVideoTracks()[0];
      screenTrack?.addEventListener('ended', ended);
      const cap = setTimeout(ended, DEMO_MAX_TAKE_MS);
      const detach = () => {
        clearTimeout(cap); screenTrack?.removeEventListener('ended', ended);
        if (listen) { window.removeEventListener('pointerdown', onPointer, true); window.removeEventListener('keydown', onKey, true); }
      };
      take.current = { recorder, streams, chunks, pageEvents, startedAt, done, detach, narration, camera };
      handedOff = true;
      setPhase({ name: 'recording', startedAt, target });
      await demo.rolling();
    } catch (error) {
      if (handedOff) {
        const current = take.current; take.current = null;
        if (current) {
          current.detach(); if (current.recorder.state !== 'inactive') current.recorder.stop();
          if (current.camera && current.camera.recorder.state !== 'inactive') current.camera.recorder.stop();
        }
        handedOff = false;
      }
      if (alive(lease)) setPhase({ name: 'failed', message: error instanceof Error && error.name !== 'NotAllowedError' && error.message ? error.message : 'Could not record the screen. Check Screen Recording in System Settings.' });
    } finally {
      lease.starting = false;
      if (!handedOff || lease.cancelled) { stopTracks(streams); await cleanupMain(lease); release(lease); }
    }
  }, [bridge, stop]);

  const cancel = useCallback(() => {
    const lease = leaseRef.current;
    if (!lease) return;
    lease.cancelled = true;
    abort.current?.abort();
    const t = take.current; take.current = null;
    if (t) {
      t.detach(); if (t.recorder.state !== 'inactive') t.recorder.stop();
      if (t.camera && t.camera.recorder.state !== 'inactive') t.camera.recorder.stop();
      stopTracks(t.streams);
    }
    const cleanup = cleanupMain(lease);
    if (!lease.starting && !lease.stopping) void cleanup.then(() => release(lease));
    if (mounted.current) setPhase({ name: 'idle' });
  }, [bridge]);

  useEffect(() => bridge.onSummon(() => { if (take.current) void stop(); }), [bridge, stop]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; cancel(); dropVideo(); dropTake(); };
  }, [cancel]);

  /** Produces the edited take. The take stays, so the owner can go back and change it after watching. */
  const exportVideo = useCallback(async (settings: DemoSettings, edit: DemoEdit, format: 'video' | 'gif' = 'video') => {
    if (phase.name !== 'editing' || !bridge.demo) return;
    const take = { ...phase.take, settings, edit };
    settingsRef.current = settings;
    writeDemoSettings(settings);
    const controller = new AbortController(); abort.current = controller;
    setPhase({ name: 'producing', progress: 0, take });
    try {
      const options = {
        take: take.blob, events: take.events, duration: take.duration, settings, edit, signal: controller.signal,
        camera: take.camera ? { blob: take.camera.blob, offset: take.camera.offset } : null,
        onProgress: (progress: number) => { if (mounted.current && abort.current === controller) setPhase({ name: 'producing', progress, take }); },
      };
      const video = format === 'gif' ? await (await import('./gif')).produceGif(options) : await produceDemo(options);
      if (!mounted.current || abort.current !== controller) return;
      dropVideo();
      const url = URL.createObjectURL(video.blob); urlRef.current = url;
      setPhase({ name: 'ready', video, url, saved: null, take });
    } catch (error) {
      if (mounted.current && abort.current === controller) {
        setPhase({ name: 'editing', take });
        if (!controller.signal.aborted) setInputsProblem(error instanceof Error ? error.message : 'The demo could not be produced.');
      }
    } finally { if (abort.current === controller) abort.current = null; }
  }, [bridge, phase]);

  /** Stops an export in progress and goes back to the editor with nothing lost. */
  const cancelExport = useCallback(() => {
    if (phase.name !== 'producing') return;
    const controller = abort.current; abort.current = null;
    controller?.abort();
    setPhase({ name: 'editing', take: phase.take });
  }, [phase]);

  const backToEdit = useCallback(() => {
    if (phase.name !== 'ready') return;
    dropVideo();
    setPhase({ name: 'editing', take: phase.take });
  }, [phase]);

  const save = useCallback(async () => {
    if (phase.name !== 'ready' || !bridge.demo) return;
    const bytes = new Uint8Array(await phase.video.blob.arrayBuffer());
    const result = await bridge.demo.save(bytes, phase.video.extension).catch(() => ({ ok: false as const, message: 'The video could not be saved.' }));
    if (!mounted.current || urlRef.current !== phase.url) return;
    if (!result.ok) { setInputsProblem(result.message); return; }
    if (result.value) setPhase({ ...phase, saved: result.value });
  }, [bridge, phase]);
  const reset = useCallback(() => { cancel(); dropVideo(); dropTake(); setInputsProblem(null); setPhase({ name: 'idle' }); }, [cancel]);
  return { phase, inputsProblem, record, stop, cancel, save, reset, exportVideo, cancelExport, backToEdit, available: Boolean(bridge.demo) };
}

export type DemoRecorderState = ReturnType<typeof useDemoRecorder>;
