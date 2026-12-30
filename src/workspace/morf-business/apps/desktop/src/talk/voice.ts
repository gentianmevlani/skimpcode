/**
 * Morf's voice, one way in for the interview and the talk. A line with a pre-rendered clip plays it (the actor's cloned
 * voice). A line with no clip, or a clip that cannot play, is spoken by the free voice on this Mac (Kokoro's George),
 * whole sentence by one voice, never mixed within a line. With neither, the line stays on screen as text.
 */
import type { KokoroBridge } from '../lib/kokoro-speech';
import { localSpeaking, speakKokoro, stopKokoro } from '../lib/kokoro-speech';
import { clipForLine } from './clip-bank';
import type { ClipPlayer } from './play-clip';

export interface FreeVoice {
  /** Resolves once the voice took the line ('kokoro'), or 'none' when it could not speak. */
  speak(text: string): Promise<'kokoro' | 'none'>;
  speaking(): boolean;
  stop(): void;
}

/** A line to say: its clip when it has one, and always its words (spoken by the free voice when the clip cannot). */
export type Line = { clip?: string; text: string };

export interface MorfVoice {
  /** Resolves once the line is audible: 'clip', 'free', or 'none' when nothing could say it. */
  say(line: Line): Promise<'clip' | 'free' | 'none'>;
  speaking(): boolean;
  stop(): void;
}

export function createMorfVoice(player: ClipPlayer, free: FreeVoice): MorfVoice {
  const sayFree = async (text: string) => ((await free.speak(text)) === 'kokoro' ? 'free' : 'none') as 'free' | 'none';
  return {
    say: async (line) => {
      free.stop();
      if (!line.clip) { player.stop(); return sayFree(line.text); }
      const clip = line.clip;
      const started = await new Promise<boolean>((resolve) => {
        void player.play(clip, () => resolve(true)).then((ended) => { if (!ended) resolve(false); });
      });
      return started ? 'clip' : sayFree(line.text);
    },
    speaking: () => player.isPlaying() || free.speaking(),
    stop: () => { player.stop(); free.stop(); },
  };
}

/** George on this Mac, through main's Kokoro. */
export function kokoroVoice(bridge: KokoroBridge | null | undefined): FreeVoice {
  return { speak: (text) => speakKokoro(bridge, text), speaking: localSpeaking, stop: stopKokoro };
}

/**
 * The interview's voice: `speak` resolves once the line is audible ('clip' or 'free'), or 'none' so the line stays up to
 * be read; `speaking` holds the next line until this one ends.
 */
export function interviewVoice(voice: MorfVoice): { speak(line: string): Promise<'clip' | 'free' | 'none'>; speaking(): boolean } {
  return {
    speak: (line) => {
      const clip = clipForLine(line);
      return voice.say(clip ? { clip, text: line } : { text: line });
    },
    speaking: voice.speaking,
  };
}
