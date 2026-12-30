/**
 * Time warp: one press anywhere on the desktop rewinds the screen and opens Replay. The button only asks for a warp; the
 * desktop canvas plays it (TimeWarp.tsx) and asks Morf the question once the screen has "gone back".
 */
import { createStore } from '../widget-runtime/registry';

/** `n` counts presses, so pressing again while one plays starts a new one. */
export const timeWarp = createStore<{ readonly n: number }>({ n: 0 });
export const startTimeWarp = (): void => timeWarp.set({ n: timeWarp.get().n + 1 });

/** What a warp asks: last night's best change when one held up, else the year without the worst jobs. */
export const WARP_FALLBACK_QUESTION = 'what if I dropped my 3 worst jobs';
