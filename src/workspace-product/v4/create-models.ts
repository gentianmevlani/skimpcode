/** Which generators can run, and the lengths they take. Shared by Canvas's prompt box and the video editor's. */
import { MOTION_MODEL, MOTION_SECONDS } from '../../../shared/motion';
import type { CreateModel, ProviderKeys } from './desktop';

export const PROVIDER: Readonly<Record<CreateModel['provider'], string>> = { google: 'Google AI', higgsfield: 'Higgsfield', elevenlabs: 'ElevenLabs', openrouter: 'OpenRouter', xai: 'xAI (Grok)', codex: 'ChatGPT plan' };
/** A model can run now: it needs no paid key (ChatGPT plan through Codex), or its key (or, for a `via` model, OpenRouter's) is saved. */
export const usable = (m: CreateModel, keys: ProviderKeys | null) => m.provider === 'codex'
  || Boolean((keys?.[m.provider]?.configured || (m.via && keys?.openrouter.configured)) && !keys.zeroApiSpend && !keys.subscriptionsOnly);
/** Why a video model cannot make a storyboard's clips now, or '' when it can. They start from a picture, which goes through OpenRouter. */
export const canFilm = (m: CreateModel, keys: ProviderKeys | null): string => (!m.frames ? 'Takes no start picture'
  : m.provider === 'codex' ? ''
  : !keys?.openrouter.configured ? 'OpenRouter key needed'
  : keys.zeroApiSpend || keys.subscriptionsOnly ? 'Paid generators are off' : '');
export const clipLengths = (id?: string): readonly number[] => id === MOTION_MODEL ? MOTION_SECONDS : id?.startsWith('bytedance/seedance') ? [5, 10, 15, 30] : /grok-imagine|hailuo/.test(id ?? '') ? [5, 10, 15] : [5, 10];
export const VIDEO_ASPECTS = ['16:9', '9:16', '1:1'];

/** A request that came from outside, waiting for Canvas to be on screen. */
let asked = '';
export const CANVAS_ASKED = 'islx-canvas-asked';
export const askCanvas = (prompt: string): void => { asked = prompt; window.dispatchEvent(new Event(CANVAS_ASKED)); };
export const takeCanvasAsk = (): string => { const now = asked; asked = ''; return now; };
