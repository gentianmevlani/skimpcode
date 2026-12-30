/**
 * Talking to My business (owner, 2026-10-28): hold to talk (the orb, the mic, or Right Option), let go, and what was heard is
 * asked at once, with no Ask button in between. Morf stops speaking the moment the owner starts. The words show while they
 * are heard. Drives a MicButton (hold + ownsHold), which owns the engines, the permission and cancel-on-unmount.
 */
import { useCallback, useRef, useState } from "react";

import type { HubBridge } from "../../../shared/hub-api";
import { stopKokoro } from "../../lib/kokoro-speech";
import type { DictationState } from "../../lib/voice-dictation";
import type { OrbState } from "../../lib/zeta-orb-math";

/** `onSpeakStart`: the mic opened; whatever Morf is playing should stop (his clips, beside Kokoro). */
export function useVoiceAsk(bridge: Pick<HubBridge, "voiceMicAccess"> | undefined, onAsk: (text: string) => void, onSpeakStart?: () => void) {
  const [heard, setHeard] = useState("");
  const [state, setState] = useState<DictationState>("idle");
  const [error, setError] = useState<string | null>(null);
  // Written here, not only at render: the on-device engine reports its words and "idle" in the same tick.
  const textRef = useRef("");
  const stateRef = useRef<DictationState>("idle");
  const askRef = useRef(onAsk);
  askRef.current = onAsk;
  const startRef = useRef(onSpeakStart);
  startRef.current = onSpeakStart;

  const onText = useCallback((delta: string) => {
    const next = textRef.current ? `${textRef.current} ${delta.trim()}` : delta.trim();
    textRef.current = next;
    setHeard(next);
  }, []);
  const onState = useCallback((s: DictationState, err: string | null) => {
    const prev = stateRef.current;
    stateRef.current = s;
    setState(s);
    setError(err);
    if (prev === "idle" && s !== "idle") {
      stopKokoro();
      startRef.current?.();
      textRef.current = "";
      setHeard("");
    }
    if (prev !== "idle" && s === "idle") {
      const said = textRef.current.trim();
      textRef.current = "";
      setHeard("");
      if (said) askRef.current(said);
    }
  }, []);
  /** The system microphone permission, asked before the mic opens; a refusal is said under the orb. */
  const beforeStart = useCallback(async () => {
    try {
      const access = await bridge?.voiceMicAccess();
      if (access === "denied" || access === "restricted") {
        setError("Microphone access is off for SkimpCode. Turn it on in System Settings › Privacy & Security › Microphone.");
        return false;
      }
    } catch {
      /* main could not say: opening the mic will */
    }
    return true;
  }, [bridge]);

  const orb: OrbState = state === "listening" ? "listening" : state === "connecting" ? "connecting" : state === "transcribing" ? "thinking" : "idle";
  return { heard, state, error, orb, onText, onState, beforeStart };
}
