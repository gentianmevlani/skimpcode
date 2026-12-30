/**
 * The mic on every prompt box and chat composer: press to dictate, press again to stop. GPT-Live
 * (an OpenAI key) streams words as they are heard, Deepgram (its key) is next, then ElevenLabs (the key
 * Morf's ElevenLabs voice uses) transcribes the take when it stops, and with none of them Morf Reflex
 * transcribes it on this Mac. The first press asks macOS for the microphone. Nothing is sent until the
 * owner sends it. Outside the desktop app the button says why instead of pretending.
 *
 * `hold` adds push-to-talk (pointer down starts; letting go after a real hold stops; a short tap
 * leaves it on, as a toggle). `ownsHold` also answers Right Option holds while mounted, so a surface
 * with its own dictation is the only chain that hears them (lib/voice-hold.ts). Space and Enter
 * always toggle, through the button's own click. Unmounting abandons the take (cancel, never stop),
 * so closing a surface mid-sentence never delivers or runs what was half said.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { createDictation, LocalDictation, type Dictation, type DictationState } from '../lib/voice-dictation';
import { claimVoiceHold } from '../lib/voice-hold';
import { circleWords } from '../lib/circle-ask';
import './mic-button.css';

/** What the mic's engines call on main: the hub bridge, or a stand-in in the harness and tests. */
export type DictationBridge = Parameters<typeof createDictation>[0];
const MIC_OFF = 'Microphone access is off for SkimpCode. Turn it on in System Settings › Privacy & Security › Microphone.';

/**
 * Chromium alone never raises macOS's microphone prompt for an app that was never asked: getUserMedia just fails. Every mic
 * asks main first (voiceMicAccess), so the owner sees the real prompt. A main that cannot say lets the mic try.
 */
async function systemMicAllowed(hub: { voiceMicAccess?: () => Promise<string> } | undefined): Promise<boolean> {
  try {
    const access = await hub?.voiceMicAccess?.();
    return access !== 'denied' && access !== 'restricted';
  } catch {
    return true;
  }
}
/** A press held at least this long is push-to-talk; a shorter one is a tap that toggles. */
export const HOLD_MS = 250;
/** The click a press produces follows its release at once; later than this it is something else (a screen reader's bare click, say). */
const CLICK_AFTER_UP_MS = 400;

export function MicButton({ onText, onState: onStateChange, disabled = false, size = 'md', className = '', bridge, hold = false, ownsHold = false, localOnly = false, beforeStart }: { onText: (delta: string) => void; /** Told every state change, with the error when there is one (the HUD reads its mic state from here). */ onState?: (state: DictationState, error: string | null) => void; disabled?: boolean; size?: 'sm' | 'md' | 'lg'; className?: string; /** The hub bridge; window.volitionHub when omitted. */ bridge?: DictationBridge; /** Push-to-talk on pointer down / up, besides the tap toggle. */ hold?: boolean; /** Take Right Option holds while mounted (the capsule's own dictation, not HoldToTalk's insert path). */ ownsHold?: boolean; localOnly?: boolean; /** Asked before every start (the system microphone permission); false means do not start. */ beforeStart?: () => Promise<boolean> }) {
  const [state, setState] = useState<DictationState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const textRef = useRef(onText);
  textRef.current = onText;
  const stateRef = useRef(onStateChange);
  stateRef.current = onStateChange;
  const gateRef = useRef(beforeStart);
  gateRef.current = beforeStart;
  const dictation = useRef<Dictation | null>(null);
  /** The start the owner asked for and has not withdrawn: a permission check that ends after stop, cancel or unmount starts nothing. */
  const intent = useRef<number | null>(null);
  const intents = useRef(0);
  const pressedAt = useRef<number | null>(null);
  /** When a press the pointer handlers took was released: the click right behind it must not toggle again. A button that went busy at release gets no click, so this expires rather than waiting for one. */
  const pointerUpAt = useRef(0);

  useEffect(() => {
    const hub = bridge ?? window.volitionHub;
    if (!hub) {
      setUnavailable('Voice needs the desktop app.');
      return undefined;
    }
    let live = true;
    // After unmount an engine can still report (a late transcription, a closing socket): none of it reaches the page.
    const onState = (s: DictationState, e: string | null) => {
      if (!live) return;
      if (s === 'idle' || s === 'error') intent.current = null;
      setState(s);
      setError(e);
      stateRef.current?.(s, e);
      if (s === 'idle' || s === 'error') circleWords.settled();
    };
    const onDelta = (d: string) => {
      if (live && (localOnly || !circleWords.take(d))) textRef.current(d);
    };
    // GPT-Live, then Deepgram, then Morf Reflex on this Mac: whatever is set up answers the press.
    if (localOnly) dictation.current = new LocalDictation(hub, onDelta, onState);
    else void createDictation(hub, onDelta, onState).then((d) => {
      if (live) dictation.current = d;
    });
    return () => {
      live = false;
      intent.current = null;
      dictation.current?.cancel();
      dictation.current = null;
    };
  }, [bridge, localOnly]);

  const begin = useCallback(async () => {
    const d = dictation.current;
    if (!d) return;
    const mine = ++intents.current;
    intent.current = mine;
    const gate = gateRef.current;
    const ok = gate ? await gate().catch(() => false) : await systemMicAllowed((bridge ?? window.volitionHub) as { voiceMicAccess?: () => Promise<string> } | undefined);
    if (intent.current !== mine || dictation.current !== d) return;
    if (latest.current.blocked) { intent.current = null; return; } // the surface went busy (a call started) while the permission check ran
    if (!ok) {
      intent.current = null;
      // A surface with its own gate says why itself; the default gate says it on the button.
      if (!gate) {
        setState('error');
        setError(MIC_OFF);
        stateRef.current?.('error', MIC_OFF);
      }
      return;
    }
    void d.start();
  }, [bridge]);
  const end = useCallback(() => {
    intent.current = null;
    dictation.current?.stop();
  }, []);

  const on = state === 'listening' || state === 'connecting';
  const blocked = disabled || Boolean(unavailable) || state === 'transcribing';
  const latest = useRef({ on, blocked });
  latest.current = { on, blocked };

  useEffect(() => {
    if (!ownsHold) return undefined;
    let heldHere = false;
    return claimVoiceHold((down) => {
      if (down) {
        // The hold is this surface's even when it cannot listen (on a call, mid-transcription): nothing else may type it.
        if (latest.current.blocked || latest.current.on || intent.current !== null) return;
        heldHere = true;
        void begin();
      } else if (heldHere) {
        heldHere = false;
        end();
      }
    });
  }, [ownsHold, begin, end]);

  const label = unavailable
    ? `Voice: ${unavailable}`
    : state === 'error'
      ? `Voice: ${(error ?? 'failed').replace(/\.$/, '')}. Press to try again.`
      : state === 'transcribing'
        ? 'Writing down what you said…'
        : on
          ? 'Stop dictating'
          : hold
            ? 'Dictate with your voice. Hold to talk, or press to start and stop'
            : 'Dictate with your voice';
  return (
    <button
      type="button"
      className={`mic-btn mic-btn--${size} ${on ? 'is-on' : ''} ${state === 'connecting' || state === 'transcribing' ? 'is-connecting' : ''} ${state === 'error' ? 'is-error' : ''} ${className}`}
      aria-label={label}
      aria-pressed={on}
      title={label}
      disabled={blocked}
      onPointerDown={(e) => {
        if (!hold || latest.current.on || intent.current !== null || e.button > 0) return;
        pressedAt.current = Date.now();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* no capture: the release may land elsewhere, and the click guard below still holds */
        }
        void begin();
      }}
      onPointerUp={() => {
        const at = pressedAt.current;
        pressedAt.current = null;
        if (at === null) return;
        const now = Date.now();
        pointerUpAt.current = now;
        // Held long enough to be push-to-talk: letting go ends the take. A shorter press is a tap and leaves it on.
        if (now - at >= HOLD_MS) end();
      }}
      onPointerCancel={() => {
        // No click follows a cancelled press, and an open mic nobody asked for is worse than a dropped tap.
        const was = pressedAt.current !== null;
        pressedAt.current = null;
        pointerUpAt.current = 0;
        if (was) end();
      }}
      onKeyDown={() => {
        pointerUpAt.current = 0;
      }}
      onClick={() => {
        const released = pointerUpAt.current;
        pointerUpAt.current = 0;
        if (released && Date.now() - released < CLICK_AFTER_UP_MS) return;
        if (latest.current.on || intent.current !== null) end();
        else void begin();
      }}
    >
      <span className="mic-btn__rings" aria-hidden="true" />
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <rect x="5.5" y="1.75" width="5" height="8.5" rx="2.5" />
        <path d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2" />
      </svg>
    </button>
  );
}
