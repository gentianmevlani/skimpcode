/** The demo recorder's dialog. It lives in the shell, not in a page, so changing pages never loses a take. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { DEMO_STOP_SHORTCUT } from '../../../../shared/demo-recorder';
import { islxDesktop } from '../desktop';
import { RecordToolbar } from './RecordToolbar';
import { useDemoRecorder } from './use-demo-recorder';
import './demo.css';

export type AttachVideo = (file: File) => void;
let show: ((attach: AttachVideo) => void) | null = null;
/** Opens the recorder. `attach` gets the finished video when the person adds it to their message. */
export const openDemoRecorder = (attach: AttachVideo): void => show?.(attach);

export function DemoRecorderDialog() {
  const [attach, setAttach] = useState<{ readonly to: AttachVideo } | null>(null);
  useEffect(() => { show = (to) => setAttach({ to }); return () => { show = null; }; }, []);
  return attach ? <Recorder attach={attach.to} close={() => setAttach(null)} /> : null;
}

function Recorder({ attach, close }: { readonly attach: AttachVideo; readonly close: () => void }) {
  const desk = islxDesktop();
  const bridge = useMemo(() => ({ demo: desk?.demo, onSummon: (fn: () => void) => desk?.onDemoStop?.(fn) ?? (() => {}) }), [desk]);
  const plain = useDemoRecorder(bridge);
  const recorder = { ...plain, record: async (...[settings, target]: Parameters<typeof plain.record>) => {
    // macOS asks the first time, before the countdown and not during the take.
    if (settings.narration) await desk?.voiceMicAccess().catch(() => undefined);
    if (settings.camera !== 'off') await desk?.cameraAccess?.().catch(() => undefined);
    return plain.record(settings, target);
  } };
  const { phase } = recorder;
  const box = useRef<HTMLDialogElement>(null);
  // Out of the picture while SkimpCode itself is being filmed.
  const filmed = phase.name === 'recording' && phase.target === 'window';
  useEffect(() => { const el = box.current; if (filmed) el?.close(); else if (el && !el.open) el.showModal(); }, [filmed]);
  const safe = phase.name === 'idle' || phase.name === 'failed';
  return (
    <dialog ref={box} className="demo" data-wide={phase.name === 'editing' || phase.name === 'ready' || undefined} aria-label="Demo recorder" data-testid="demo-recorder"
      onCancel={(e) => { e.preventDefault(); if (safe) close(); }}>
      <RecordToolbar recorder={recorder} stopKeys={DEMO_STOP_SHORTCUT.label} onClose={close} transcribe={desk?.demo?.transcribe}
        onOpenScreenSettings={() => void desk?.demo?.openSettings('screen')} onOpenInputSettings={() => void desk?.demo?.openSettings('input')}
        onAttach={(video, extension) => { attach(new File([video], `demo.${extension}`, { type: video.type })); recorder.reset(); close(); }} />
    </dialog>
  );
}
