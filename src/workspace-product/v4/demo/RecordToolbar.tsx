/**
 * The demo recorder's toolbar. Pick what SkimpCode adds (zoom on click, cursor, spotlight, frame, click
 * and typing sounds, narration), record the screen or SkimpCode itself, and it produces the finished video to watch and save.
 * Nothing is uploaded; the take and the video stay in this window until Save writes one file.
 */
import { useEffect, useRef, useState } from 'react';

import type { DemoTarget, DemoTranscript } from '../../../../shared/demo-recorder';
import type { CursorStyle, DemoSettings } from './production';
import { readDemoSettings, type DemoRecorderState } from './use-demo-recorder';
import { DemoEditor } from './DemoEditor';

const TOGGLES: readonly { key: keyof DemoSettings; label: string; hint: string }[] = [
  { key: 'zoomOnClick', label: 'Zoom on click', hint: 'The camera moves in on each click and follows what you do, then eases back out' },
  { key: 'clickSounds', label: 'Click sounds', hint: 'A soft click under every mouse click' },
  { key: 'typingSounds', label: 'Typing sounds', hint: 'Keyboard sounds while you type. Which keys you pressed is never recorded' },
  { key: 'spotlight', label: 'Spotlight', hint: 'Dim everything but the area around the cursor' },
  { key: 'frame', label: 'Frame', hint: 'Rounded screen on a wallpaper, with a shadow' },
  { key: 'narration', label: 'Narration', hint: 'Record your voice from the microphone. SkimpCode can turn it into captions' },
  { key: 'showKeys', label: 'Shortcuts', hint: 'Show keyboard shortcuts such as ⌘C on screen. Plain typing is never shown or recorded' },
];
const CURSORS: readonly { value: CursorStyle; label: string }[] = [{ value: 'halo', label: 'Halo' }, { value: 'large', label: 'Large' }, { value: 'system', label: 'As is' }];
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function RecordToolbar({ recorder, stopKeys, onOpenScreenSettings, onOpenInputSettings, onClose, transcribe, onAttach }: {
  recorder: DemoRecorderState;
  /** Local captions for the editor (bridge.demo.transcribe). */
  transcribe?: (wav: Uint8Array) => Promise<DemoTranscript>;
  /** The summon shortcut in words ("⌥ Space"), which also stops a whole-screen take. */
  stopKeys: string | null;
  onOpenScreenSettings: () => void;
  onOpenInputSettings: () => void;
  onClose: () => void;
  /** Puts the finished video in the message being written. */
  onAttach?: (video: Blob, extension: string) => void;
}) {
  const [settings, setSettings] = useState<DemoSettings>(readDemoSettings);
  const [target, setTarget] = useState<DemoTarget>('screen');
  const [now, setNow] = useState(() => Date.now());
  const root = useRef<HTMLElement | null>(null);
  const { phase } = recorder;

  useEffect(() => { root.current?.focus(); }, []);
  useEffect(() => {
    if (phase.name !== 'recording') return;
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [phase.name]);

  const set = <K extends keyof DemoSettings>(key: K, value: DemoSettings[K]) => setSettings((s) => ({ ...s, [key]: value }));
  const inputsNotice = recorder.inputsProblem ? (
    <p className="aw-notice" role="status" data-tone="warn">
      <span>{recorder.inputsProblem}</span>
      {/Input Monitoring/.test(recorder.inputsProblem) ? <button type="button" onClick={onOpenInputSettings}>Open System Settings</button> : null}
    </p>
  ) : null;

  if (phase.name === 'countdown') {
    return (
      <section className="aw-show aw-rec" role="group" aria-label="Recording starts" ref={root} tabIndex={-1}>
        <p className="aw-show__head">Recording in</p>
        <p className="aw-rec__count" aria-live="assertive">{phase.n}</p>
        <p className="aw-show__fine">{target === 'screen' ? 'SkimpCode steps aside when recording starts.' : 'This closes when recording starts.'}</p>
        <div className="aw-show__actions"><button type="button" onClick={recorder.cancel}>Cancel</button></div>
      </section>
    );
  }

  if (phase.name === 'recording') {
    return (
      <section className="aw-show aw-rec" role="group" aria-label="Recording a demo" ref={root} tabIndex={-1}>
        <p className="aw-show__head"><i className="aw-rec__dot" aria-hidden="true" />Recording · {clock(Math.max(0, now - phase.startedAt) / 1000)}</p>
        {stopKeys ? <p className="aw-show__fine">Press {stopKeys} anywhere to stop.</p> : null}
        {inputsNotice}
        <div className="aw-show__actions"><button type="button" data-primary onClick={() => void recorder.stop()}>Stop</button></div>
      </section>
    );
  }

  if (phase.name === 'editing') {
    return <DemoEditor key={phase.take.url} take={phase.take} recorder={recorder} {...(transcribe ? { transcribe } : {})} onDiscard={() => { recorder.reset(); onClose(); }} />;
  }

  if (phase.name === 'producing') {
    return (
      <section className="aw-show aw-rec" role="group" aria-label="SkimpCode is producing the demo" aria-busy="true" ref={root} tabIndex={-1}>
        <p className="aw-show__head">Producing</p>
        <p className="aw-show__summary">SkimpCode is adding {describe(phase.take.settings)}.</p>
        <progress className="aw-rec__progress" max={1} value={phase.progress} aria-label="Producing progress" />
        <div className="aw-show__actions"><button type="button" onClick={recorder.cancelExport}>Back to editing</button></div>
      </section>
    );
  }

  if (phase.name === 'ready') {
    return (
      <section className="aw-show aw-rec" role="group" aria-label="Your demo" ref={root} tabIndex={-1}>
        <p className="aw-show__head">Your demo</p>
        {phase.video.extension === 'gif'
          ? <img className="aw-show__shot aw-rec__video" src={phase.url} alt="The exported GIF" width={phase.video.width} height={phase.video.height} />
          : <video className="aw-show__shot aw-rec__video" src={phase.url} controls playsInline width={phase.video.width} height={phase.video.height} />}
        {recorder.inputsProblem ? <p className="aw-notice" role="status" data-tone="warn"><span>{recorder.inputsProblem}</span></p> : null}
        {phase.saved ? <p className="aw-notice" role="status" data-tone="info"><span>Saved to {phase.saved}</span></p>
          : <p className="aw-show__fine">Only on this Mac until you save it.</p>}
        <div className="aw-show__actions">
          <button type="button" data-primary onClick={() => void recorder.save()}>{phase.saved ? 'Save a copy' : phase.video.extension === 'gif' ? 'Save GIF' : 'Save video'}</button>
          {onAttach ? <button type="button" onClick={() => onAttach(phase.video.blob, phase.video.extension)}>Add to message</button> : null}
          <button type="button" onClick={recorder.backToEdit}>Back to editing</button>
          <button type="button" onClick={recorder.reset}>Record another</button>
          <button type="button" onClick={() => { recorder.reset(); onClose(); }}>Discard</button>
        </div>
      </section>
    );
  }

  return (
    <section className="aw-show aw-rec" role="group" aria-label="Record a demo" ref={root} tabIndex={-1}>
      <p className="aw-show__head">Record a demo</p>
      <p className="aw-show__summary">Do the walkthrough yourself. SkimpCode adds the camera moves, cursor and sounds, and you can change any of it before you export.</p>
      {phase.name === 'failed' ? (
        <p className="aw-notice" role="alert" data-tone="warn">
          <span>{phase.message}</span>
          {/Screen Recording/.test(phase.message) ? <button type="button" onClick={onOpenScreenSettings}>Open System Settings</button> : null}
          <button type="button" onClick={recorder.reset}>Dismiss</button>
        </p>
      ) : null}
      {inputsNotice}
      <div className="aw-act__tabs" role="group" aria-label="What to record">
        <button type="button" className="aw-show-btn" aria-pressed={target === 'screen'} onClick={() => setTarget('screen')}>Whole screen</button>
        <button type="button" className="aw-show-btn" aria-pressed={target === 'window'} onClick={() => setTarget('window')}>SkimpCode</button>
      </div>
      <div className="aw-rec__toggles" role="group" aria-label="What SkimpCode adds">
        {TOGGLES.map((t) => (
          <button key={t.key} type="button" className="aw-show-btn" aria-pressed={Boolean(settings[t.key])} title={t.hint} onClick={() => set(t.key, !settings[t.key] as never)}>{t.label}</button>
        ))}
      </div>
      <div className="aw-rec__row">
        <span>Cursor</span>
        <div className="aw-act__tabs" role="radiogroup" aria-label="Cursor">
          {CURSORS.map((c) => <button key={c.value} type="button" role="radio" className="aw-show-btn" aria-checked={settings.cursor === c.value} aria-pressed={settings.cursor === c.value} onClick={() => set('cursor', c.value)}>{c.label}</button>)}
        </div>
      </div>
      <div className="aw-rec__row">
        <span>Webcam</span>
        <div className="aw-act__tabs" role="radiogroup" aria-label="Webcam">
          {([['off', 'Off'], ['circle', 'Circle'], ['square', 'Square']] as const).map(([value, label]) => (
            <button key={value} type="button" role="radio" className="aw-show-btn" aria-checked={settings.camera === value} aria-pressed={settings.camera === value}
              title={value === 'off' ? 'No webcam' : 'Record your webcam beside the screen and show it as a bubble. It stays on this Mac'} onClick={() => set('camera', value)}>{label}</button>
          ))}
        </div>
      </div>
      {settings.zoomOnClick ? (
        <label className="aw-rec__row">
          <span>Zoom</span>
          <input type="range" min={1.2} max={3} step={0.1} value={settings.zoomScale} onChange={(e) => set('zoomScale', Number(e.target.value))} aria-valuetext={`${settings.zoomScale.toFixed(1)} times`} />
          <span className="aw-rec__value">{settings.zoomScale.toFixed(1)}×</span>
        </label>
      ) : null}
      <div className="aw-show__actions">
        <button type="button" data-primary className="aw-rec__go" onClick={() => void recorder.record(settings, target)}><i className="aw-rec__dot" aria-hidden="true" />Record</button>
        <button type="button" onClick={onClose}>Close</button>
      </div>
    </section>
  );
}

function describe(s: DemoSettings): string {
  const parts = [
    s.zoomOnClick && 'zoom on click',
    s.cursor === 'halo' && 'a cursor halo', s.cursor === 'large' && 'a large cursor',
    s.spotlight && 'a spotlight', s.frame && 'the frame',
    s.clickSounds && 'click sounds', s.typingSounds && 'typing sounds',
  ].filter(Boolean) as string[];
  if (!parts.length) return 'the finishing touches';
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
