/** Plays Morf's pre-rendered clips, one at a time. Never synthesises speech: no clip means the line stays as text. */
import { voiceClip } from '../onboarding/pages';

export interface ClipPlayer {
  /** True when the clip played to its end; false when it could not load or play, or was stopped. `onStart` fires once it is audible. */
  play(id: string, onStart?: () => void): Promise<boolean>;
  stop(): void;
  isPlaying(): boolean;
}

const warned = new Set<string>();

export function createClipPlayer(makeAudio: (src: string) => HTMLAudioElement = (src) => new Audio(src)): ClipPlayer {
  let current: { audio: HTMLAudioElement; finish(ok: boolean): void } | null = null;

  const stop = () => {
    const playing = current;
    current = null;
    if (!playing) return;
    playing.audio.pause();
    playing.finish(false);
  };

  const play = (id: string, onStart?: () => void) => {
    stop();
    return new Promise<boolean>((resolve) => {
      const audio = makeAudio(voiceClip(id));
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        if (current?.audio === audio) current = null;
        resolve(ok);
      };
      current = { audio, finish };
      audio.addEventListener('ended', () => finish(true), { once: true });
      audio.addEventListener('error', () => {
        if (!warned.has(id)) { warned.add(id); console.warn(`SkimpCode has no clip ${id}; showing the line as text.`); }
        finish(false);
      }, { once: true });
      audio.play().then(() => { if (!settled) onStart?.(); }, () => finish(false));
    });
  };

  return { play, stop, isPlaying: () => current !== null };
}
