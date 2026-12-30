import { describe, expect, it, vi } from 'vitest';
import { DemoRecorder } from '../electron/demo-recorder';
import { isNarrationWav, timedWords } from '../electron/demo-transcribe';
import { encodeWav } from '../src/workspace-product/v4/demo/captions';
import { KEY_SAMPLES, loadSoundBank, variantFor } from '../src/workspace-product/v4/demo/sounds';

it('routes a hidden take back to its owning recorder, and refuses another window consuming it', async () => {
  const actions: string[] = [];
  const recorder = new DemoRecorder({
    screenSource: async () => ({ bounds: { x: 0, y: 0, width: 100, height: 100 }, source: { id: 'screen:1' } }),
    windowSource: async () => null,
    cursor: () => ({ x: 0, y: 0 }),
    launchInput: () => { throw new Error('No system input in this test'); },
    hide: (owner: number) => { actions.push(`hide:${owner}`); },
    show: (owner: number) => { actions.push(`show:${owner}`); },
    summon: (owner: number) => { actions.push(`summon:${owner}`); },
  });
  try {
    expect((await recorder.start(2, 'screen')).ok).toBe(true);
    expect(recorder.answer(1)).toBeNull();
    expect(recorder.answer(2)).toEqual({ id: 'screen:1' });
    expect(recorder.answer(2)).toBeNull();
    recorder.rolling(2);
    expect(recorder.summon?.()).toBe(true);
    expect(recorder.stop(1).ok).toBe(false);
    expect(recorder.stop(2).ok).toBe(true);
    expect(actions).toEqual(['hide:2', 'summon:2', 'show:2']);
    expect(recorder.summon?.()).toBe(false);
  } finally { recorder.abandon(2); }
});

it('keeps a shortcut name from the input helper and drops anything that is not one', async () => {
  const { EventEmitter } = await import('node:events');
  const { PassThrough } = await import('node:stream');
  const stdout = new PassThrough(), stderr = new PassThrough();
  const helper = Object.assign(new EventEmitter(), { stdout, stderr, stdin: new PassThrough(), kill: () => true });
  const recorder = new DemoRecorder({
    screenSource: async () => ({ bounds: { x: 0, y: 0, width: 100, height: 100 }, source: { id: 'screen:1' } }),
    windowSource: async () => null,
    cursor: () => ({ x: 0, y: 0 }),
    launchInput: () => helper as never,
    hide: () => {}, show: () => {}, summon: () => {},
  });
  try {
    const started = recorder.start(3, 'screen');
    stderr.write('ready\n');
    expect((await started).ok).toBe(true);
    stdout.write([
      { k: 'key', t: 1, s: 'key', c: '⌘⇧K' },
      { k: 'key', t: 2, s: 'key', c: 'hello' },
      { k: 'key', t: 3, s: 'key', c: '⇧A' },
      { k: 'key', t: 4, s: 'key' },
    ].map(e => JSON.stringify(e)).join('\n') + '\n');
    await new Promise(resolve => setTimeout(resolve, 10));
    const log = recorder.stop(3);
    expect(log.ok && log.value.events.filter(e => e.kind === 'key')).toEqual([
      { kind: 'key', t: 1, sound: 'key', combo: '⌘⇧K' },
      { kind: 'key', t: 2, sound: 'key' },
      { kind: 'key', t: 3, sound: 'key' },
      { kind: 'key', t: 4, sound: 'key' },
    ]);
  } finally { recorder.abandon(3); }
});

describe("the owner's sounds", () => {
  it('lays the recorded taps under typing and the recorded click under clicks, the bigger keys lower', async () => {
    const ctx = { decodeAudioData: vi.fn(async (wav: ArrayBuffer) => ({ length: wav.byteLength, head: String.fromCharCode(...new Uint8Array(wav).slice(0, 4)) }) as unknown as AudioBuffer) } as unknown as BaseAudioContext;
    const bank = await loadSoundBank(ctx);
    expect(bank.key).toHaveLength(KEY_SAMPLES);
    expect(bank.click).toHaveLength(1);
    for (const sound of [...bank.key, ...bank.click]) expect(sound).toMatchObject({ head: 'RIFF' });
    expect(bank.rate?.space).toBeLessThan(1);
    expect(bank.rate?.return).toBeLessThan(bank.rate?.space ?? 1);
    expect(bank.rate?.key).toBeUndefined();
  });

  it('walks every variant a sound has, and never steps past the last', () => {
    expect(new Set(Array.from({ length: 64 }, (_, i) => variantFor(i, KEY_SAMPLES))).size).toBe(KEY_SAMPLES);
    expect(variantFor(5, 1)).toBe(0);
  });
});

describe('captions', () => {
  it('takes only the narration the page makes, and reads the speech helper\'s timed words', () => {
    expect(isNarrationWav(encodeWav(new Float32Array(16_000)))).toBe(true);
    expect(isNarrationWav(encodeWav(new Float32Array(16_000), 44_100))).toBe(false);
    expect(isNarrationWav('RIFF')).toBe(false);
    expect(timedWords('[{"startSec":0.5,"endSec":0.8,"text":"Open"},{"startSec":"x","endSec":1,"text":"no"},{"startSec":0.8,"endSec":1.3,"text":"settings."}]'))
      .toEqual([{ text: 'Open', start: 0.5, end: 0.8 }, { text: 'settings.', start: 0.8, end: 1.3 }]);
  });
});
